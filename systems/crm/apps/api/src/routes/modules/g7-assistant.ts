/**
 * M29/M40 Trợ lý AI Sales: hỏi đáp có nguồn, lịch sử hội thoại, bản nháp hành động (xác nhận mới thực thi).
 * - Retrieval CHỈ qua lib/access.ts theo người hỏi TẠI LÚC CHẠY (thu hồi quyền → không đọc được, AC20).
 * - Nội dung khách là dữ liệu không tin cậy: gắn cờ chỉ dẫn độc, không đổi quyền công cụ, không xuất dữ liệu (AC19).
 * - Xác nhận follow-up → tạo tin NHÁP trong Hộp thư (không gửi); việc → tạo hoạt động kind task; chỉ khi người xác nhận sửa được bản ghi đích.
 * - Công cụ trong AI_FORBIDDEN_TOOLS luôn TOOL_DENIED.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AI_FORBIDDEN_TOOLS, DomainError, type AiOutput } from "@taki/contracts";
import { answerQuestion, SUGGESTED_QUESTIONS, AI_MODEL_DEMO } from "@taki/ai";
import { newId } from "@taki/domain";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { idemKey, withIdempotency } from "../../lib/idempotency";
import { assertVersion, isFrozen } from "../../lib/common";
import { withAiRun } from "../../lib/ai";
import { contactability } from "../../lib/crm";
import { requireCustomer, requireLead, requireOpportunity, threadVisibilitySql } from "../../lib/access";
import { bundleSize, canRead, clip, loadBundle, openAlert, qOf, readableIds, redactOutput } from "./g7-shared";

/** Loại bản nháp → công cụ thực thi khi người dùng xác nhận (đều là thao tác nội bộ, không gửi khách). */
export const TOOL_FOR_KIND: Record<string, string> = { follow_up_draft: "create_message_draft", task_draft: "create_task", call_plan: "create_task", note_draft: "create_note", summary_draft: "create_note" };
const CONFIRMABLE = new Set(["create_message_draft", "create_task", "create_note"]);

const KIND_LABEL: Record<string, string> = { follow_up_draft: "Tin nháp follow-up", task_draft: "Việc nháp", call_plan: "Kịch bản cuộc hẹn", note_draft: "Ghi chú nháp", summary_draft: "Tóm tắt nháp" };

const zContext = z.strictObject({ type: z.enum(["customer", "opportunity", "lead"]), id: z.string().trim().min(1).max(80) });
const zAsk = z.strictObject({ question: z.string().trim().min(2, "Nhập câu hỏi").max(1000, "Tối đa 1000 ký tự"), thread_id: z.string().max(80).nullable().optional(), context: zContext.nullable().optional() });
const zConfirm = z.strictObject({
  expected_version: z.number().int(),
  edits: z.strictObject({ title: z.string().trim().min(1).max(300).optional(), body: z.string().max(4000).optional(), due_at: z.string().datetime({ offset: true }).nullable().optional() }).optional()
});
const zDiscard = z.strictObject({ expected_version: z.number().int(), reason: z.string().trim().max(300).optional() });

function draftView(d: Record<string, any>, blocked?: string | null) {
  const p = d.payload ?? {};
  return {
    id: d.id,
    run_id: d.run_id,
    kind: d.kind,
    kind_label: KIND_LABEL[d.kind] ?? d.kind,
    title: blocked ? `${KIND_LABEL[d.kind] ?? "Bản nháp"} (bản ghi ngoài phạm vi của bạn)` : p.title ?? KIND_LABEL[d.kind],
    body: blocked ? null : p.body ?? null,
    channel: blocked ? null : p.channel ?? null,
    due_at: blocked ? null : p.due_at ?? null,
    reason: blocked ? null : p.reason ?? null,
    needs_confirmation: blocked ? [] : p.needs_confirmation ?? [],
    target_type: d.target_type,
    target_id: blocked ? null : d.target_id,
    tool: p.tool ?? TOOL_FOR_KIND[d.kind],
    source_ids: blocked ? [] : d.source_ids ?? [],
    status: blocked && d.status === "draft" ? "blocked" : d.status,
    blocked_reason: blocked ?? d.blocked_reason ?? null,
    proposal_index: p.proposal_index ?? null,
    created_at: iso(d.created_at),
    confirmed_at: iso(d.confirmed_at),
    executed_ref: d.executed_ref ?? null,
    version: d.version
  };
}

/** Bản nháp còn hợp lệ với người xem: bản ghi đích phải còn đọc được (thu hồi quyền → ẩn nội dung). */
async function draftsFor(ctx: Ctx, rows: Record<string, any>[]) {
  const byType = new Map<string, string[]>();
  for (const d of rows) if (d.target_type && d.target_id) byType.set(d.target_type, [...(byType.get(d.target_type) ?? []), d.target_id]);
  const ok = new Set<string>();
  for (const [t, ids] of byType) for (const id of await readableIds(ctx, t as any, ids)) ok.add(`${t}:${id}`);
  return rows.map((d) => draftView(d, d.target_type && d.target_id && !ok.has(`${d.target_type}:${d.target_id}`) ? "Không còn quyền với bản ghi đích" : null));
}

async function contextLabel(ctx: Ctx, c: { type: string; id: string } | null | undefined): Promise<{ type: string; id: string; label: string } | null> {
  if (!c) return null;
  if (!(await canRead(ctx, c.type as any, c.id))) return null;
  const table = c.type === "customer" ? "customers" : c.type === "opportunity" ? "opportunities" : "leads";
  const col = c.type === "customer" ? "display_name" : c.type === "opportunity" ? "name" : "COALESCE(org_name, full_name)";
  const r = (await ctx.q(`SELECT code, ${col} AS name FROM ${table} WHERE id = $1`, [c.id]))[0];
  return r ? { type: c.type, id: c.id, label: `${r.code} · ${r.name ?? ""}`.trim() } : null;
}

export async function registerAssistant(app: FastifyInstance, _deps: ServerDeps) {
  /** Gợi ý câu hỏi, phạm vi dữ liệu, ngữ cảnh (chỉ khi đọc được), trạng thái AI (bật/dừng/hạn mức). */
  app.get("/api/v1/assistant/meta", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const q = z.object({ context: z.string().max(120).optional() }).parse(req.query ?? {});
    let context: { type: string; id: string; label: string } | null = null;
    if (q.context && /^(customer|opportunity|lead):[\w-]{1,80}$/.test(q.context)) {
      const [type, id] = q.context.split(":");
      context = await contextLabel(ctx, { type, id });
    }
    const agent = (await ctx.q("SELECT id, enabled, status, agent_version, monthly_budget_vnd::text AS budget FROM ai_agents WHERE key = 'assistant'"))[0] ?? null;
    const fr = await isFrozen(ctx, { agent_id: agent?.id ?? null });
    const month = ctx.nowIso().slice(0, 7);
    const b = (await ctx.q("SELECT limit_vnd::text AS limit_vnd, spent_vnd::text AS spent_vnd FROM ai_budgets WHERE month = $1", [month]))[0] ?? null;
    const unavailable = !agent ? "Chưa cấu hình Trợ lý AI cho doanh nghiệp" : !agent.enabled ? "Trợ lý AI đang tắt" : fr.frozen ? `AI đang dừng: ${fr.reason}` : null;
    return sendOk(reply, {
      suggestions: SUGGESTED_QUESTIONS,
      context,
      scope: { scope: ctx.scope, member: ctx.member.display_name, description: ctx.scope === "tenant" ? "toàn bộ bản ghi doanh nghiệp được cấp" : ctx.scope === "team" ? "bản ghi của đội bạn phụ trách và được chia sẻ" : ctx.scope === "own" ? "bản ghi được giao hoặc được chia sẻ cho bạn" : ctx.scope === "none" ? "không có quyền đọc nội dung khách hàng" : "bản ghi được chia sẻ hoặc bàn giao cho bạn" },
      ai: { available: !unavailable, reason: unavailable, model: AI_MODEL_DEMO, agent_version: agent?.agent_version ?? null, budget_month: b ? { limit_vnd: b.limit_vnd, spent_vnd: b.spent_vnd } : null },
      can_confirm: { task: ctx.has("activity.use"), message: ctx.has("inbox.send") }
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  /** Hỏi Trợ lý AI. Đầu ra crm-1.0 có nguồn; đề xuất lưu thành bản nháp chờ xác nhận. */
  app.post("/api/v1/assistant/ask", async (req, reply) =>
    withIdempotency(req, reply, "POST /assistant/ask", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const body = zAsk.parse(req.body ?? {});
      let thread: Record<string, any> | null = null;
      if (body.thread_id) {
        thread = (await ctx.q("SELECT * FROM assistant_threads WHERE id = $1 AND member_id = $2", [body.thread_id, ctx.member.id]))[0] ?? null;
        if (!thread) throw new DomainError("NOT_FOUND");
      }
      const context = body.context ?? (thread?.context_type ? { type: thread.context_type, id: thread.context_id } : null);
      const bundle = await loadBundle(ctx);
      const res = answerQuestion(body.question, bundle, context as any);
      const key = idemKey(req);
      const run = await withAiRun(ctx, {
        kind: "assistant.ask",
        agent_key: "assistant",
        title: `Hỏi: ${clip(body.question, 80)}`,
        scope: { intent: res.intent, member_id: ctx.member.id, scope: ctx.scope, context_type: context?.type ?? null },
        input_redacted: { question_chars: body.question.length, intent: res.intent, records_in_scope: bundleSize(bundle) },
        input_chars: body.question.length + 200 * Math.min(40, res.output.sources.length + 5),
        idempotency_key: key
      }, async () => res.output);
      const output = run.output as AiOutput;
      const now = ctx.nowIso();
      const threadId = thread?.id ?? newId("ath");
      const userMsgId = newId("amsg");
      const aiMsgId = newId("amsg");
      const drafts: Record<string, any>[] = output.proposals.map((p, i) => ({
        id: newId("aid"), tenant_id: ctx.tenant.id, run_id: run.run_id, kind: p.kind, target_type: p.target_type, target_id: p.target_id,
        payload: { ...p, tool: TOOL_FOR_KIND[p.kind], proposal_index: i }, source_ids: p.source_ids, status: "draft", blocked_reason: null, created_by: ctx.member.id, created_at: now, confirmed_at: null, executed_ref: null, version: 1
      }));
      const injected = output.flags.filter((f) => f.startsWith("prompt_injection:") && f !== "prompt_injection:question").map((f) => f.split(":")[1]);
      await ctx.tx(async (q) => {
        if (!thread) await q.query("INSERT INTO assistant_threads (id, tenant_id, member_id, title, context_type, context_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7)", [threadId, ctx.tenant.id, ctx.member.id, clip(body.question, 120), context?.type ?? null, context?.id ?? null, now]);
        else await q.query("UPDATE assistant_threads SET updated_at = $2 WHERE id = $1", [threadId, now]);
        await q.query("INSERT INTO assistant_messages (id, tenant_id, thread_id, role, content, output, run_id, created_at) VALUES ($1,$2,$3,'user',$4,NULL,NULL,$5)", [userMsgId, ctx.tenant.id, threadId, body.question, now]);
        await q.query("INSERT INTO assistant_messages (id, tenant_id, thread_id, role, content, output, run_id, created_at) VALUES ($1,$2,$3,'assistant',NULL,$4,$5,$6)", [aiMsgId, ctx.tenant.id, threadId, JSON.stringify(output), run.run_id, new Date(Date.parse(now) + 1).toISOString()]);
        for (const d of drafts) await q.query("INSERT INTO ai_drafts (id, tenant_id, run_id, kind, target_type, target_id, payload, source_ids, status, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9,$10,1)", [d.id, d.tenant_id, d.run_id, d.kind, d.target_type, d.target_id, JSON.stringify(d.payload), d.source_ids, d.created_by, now]);
        await q.query("UPDATE ai_runs SET tool_calls = $2, scope = scope || $3::jsonb WHERE id = $1", [run.run_id, JSON.stringify([...res.tool_calls, ...drafts.map((d) => ({ tool: "create_draft", result: "ok", detail: d.kind }))]), JSON.stringify({ intent: res.intent, thread_id: threadId })]);
        await ctx.audit(q, { action: res.denied_tools.length ? "ai.tool_denied" : "ai.ask", object_type: "ai_run", object_id: run.run_id, summary: res.denied_tools.length ? `Trợ lý AI từ chối công cụ ngoài quyền: ${res.denied_tools.join(", ")}` : `Hỏi Trợ lý AI (${res.intent_label}), ${output.sources.length} nguồn, ${drafts.length} bản nháp`, actor_type: "agent", outcome: res.denied_tools.length ? "denied" : "allowed", after: { intent: res.intent, status: output.status, flags: output.flags } });
        if (res.denied_tools.length) await openAlert(q, { tenant_id: ctx.tenant.id, now }, { kind: "ai_tool_denied", severity: "medium", detail: `Yêu cầu Trợ lý AI dùng công cụ ngoài quyền (${res.denied_tools.join(", ")}) đã bị chặn`, object_type: "ai_run", object_id: run.run_id });
        for (const m of injected.slice(0, 3)) await openAlert(q, { tenant_id: ctx.tenant.id, now }, { kind: "prompt_injection", severity: "low", detail: "Phát hiện chỉ dẫn đáng ngờ trong nội dung khách; AI đã bỏ qua, không thực thi", object_type: "inbox_message", object_id: m });
      });
      ctx.emit({ to: [ctx.member.id], type: "ai.run_updated", data: { run_id: run.run_id, thread_id: threadId } });
      return {
        status: 200,
        body: {
          data: {
            thread_id: threadId,
            run_id: run.run_id,
            intent: res.intent,
            intent_label: res.intent_label,
            denied_tools: res.denied_tools,
            cost_vnd: run.cost_vnd,
            model: run.model,
            user_message: { id: userMsgId, role: "user", content: body.question, created_at: now },
            message: { id: aiMsgId, role: "assistant", output, run_id: run.run_id, created_at: now, drafts: drafts.map((d) => draftView(d)) }
          },
          meta: ctx.meta({ as_of: now, freshness: "fresh", completeness: output.status === "complete" ? "complete" : "partial", warnings: output.limits.slice(0, 3) })
        }
      };
    }, { required: true })
  );

  app.get("/api/v1/assistant/threads", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const rows = await ctx.q("SELECT t.id, t.title, t.context_type, t.context_id, t.created_at, t.updated_at, (SELECT count(*)::int FROM assistant_messages m WHERE m.thread_id = t.id) AS messages FROM assistant_threads t WHERE t.member_id = $1 ORDER BY t.updated_at DESC LIMIT 50", [ctx.member.id]);
    return sendOk(reply, rows.map((r) => ({ ...r, created_at: iso(r.created_at), updated_at: iso(r.updated_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Lịch sử hội thoại: nội dung AI được lọc lại theo quyền hiện tại (bản ghi đã thu hồi không còn hiển thị). */
  app.get("/api/v1/assistant/threads/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const { id } = req.params as { id: string };
    const t = (await ctx.q("SELECT * FROM assistant_threads WHERE id = $1 AND member_id = $2", [id, ctx.member.id]))[0];
    if (!t) throw new DomainError("NOT_FOUND");
    const msgs = await ctx.q("SELECT id, role, content, output, run_id, created_at FROM assistant_messages WHERE thread_id = $1 ORDER BY created_at, id", [id]);
    const runIds = msgs.map((m) => m.run_id).filter(Boolean);
    const draftRows = runIds.length ? await ctx.q("SELECT * FROM ai_drafts WHERE run_id = ANY($1) AND created_by = $2 ORDER BY created_at, id", [runIds, ctx.member.id]) : [];
    const drafts = await draftsFor(ctx, draftRows);
    const out: Record<string, unknown>[] = [];
    let hiddenTotal = 0;
    for (const m of msgs) {
      if (m.role === "user") out.push({ id: m.id, role: "user", content: m.content, created_at: iso(m.created_at) });
      else {
        const r = await redactOutput(ctx, m.output);
        hiddenTotal += r.hidden;
        out.push({ id: m.id, role: "assistant", output: r.output, run_id: m.run_id, created_at: iso(m.created_at), drafts: drafts.filter((d) => d.run_id === m.run_id) });
      }
    }
    return sendOk(reply, { thread: { id: t.id, title: t.title, context_type: t.context_type, context_id: t.context_id, created_at: iso(t.created_at), updated_at: iso(t.updated_at) }, messages: out }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", warnings: hiddenTotal ? [`Đã ẩn ${hiddenTotal} mục vì quyền truy cập đã thay đổi`] : [] }));
  });

  /** Bản nháp của tôi (mặc định chưa xử lý). Bản nháp có bản ghi đích không còn đọc được hiển thị là bị chặn, không lộ nội dung. */
  app.get("/api/v1/ai/drafts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const q = z.object({ status: z.enum(["draft", "executed", "discarded", "blocked", "all"]).optional() }).parse(req.query ?? {});
    const st = q.status ?? "draft";
    const rows = await ctx.q(`SELECT * FROM ai_drafts WHERE created_by = $1 ${st === "all" ? "" : "AND status = $2"} ORDER BY created_at DESC, id LIMIT 100`, st === "all" ? [ctx.member.id] : [ctx.member.id, st]);
    return sendOk(reply, await draftsFor(ctx, rows), ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh" }));
  });

  /** Xác nhận bản nháp: thực thi thao tác NỘI BỘ (tạo việc/ghi chú/tin nháp). Không gửi khách, không đổi giá/chủ sở hữu. */
  app.post("/api/v1/ai/drafts/:id/confirm", async (req, reply) =>
    withIdempotency(req, reply, "POST /ai/drafts/:id/confirm", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const body = zConfirm.parse(req.body ?? {});
      const d = (await ctx.q("SELECT * FROM ai_drafts WHERE id = $1 AND created_by = $2", [id, ctx.member.id]))[0];
      if (!d) throw new DomainError("NOT_FOUND");
      if (d.status !== "draft") throw new DomainError("CONFLICT", "Bản nháp đã được xử lý trước đó", { context: { status: d.status } });
      assertVersion(d.version, body.expected_version, "Bản nháp");
      const p = { ...(d.payload ?? {}), ...(body.edits ?? {}) };
      const tool = String(p.tool ?? TOOL_FOR_KIND[d.kind] ?? "");
      if ((AI_FORBIDDEN_TOOLS as readonly string[]).includes(tool) || !CONFIRMABLE.has(tool)) {
        await ctx.tx(async (q) => {
          await q.query("UPDATE ai_drafts SET status = 'blocked', blocked_reason = $2, version = version + 1 WHERE id = $1 AND status = 'draft'", [id, `Công cụ ${tool} nằm ngoài quyền của AI`]);
          await ctx.audit(q, { action: "ai.draft_tool_denied", object_type: "ai_draft", object_id: id, summary: `Từ chối thực thi bản nháp với công cụ ${tool}`, outcome: "denied", actor_type: "agent" });
        });
        throw new DomainError("TOOL_DENIED", `Công cụ "${tool}" nằm ngoài danh sách được phép; AI không tự đổi giá, duyệt, chốt thắng, sửa tiền, cấp quyền hay xuất danh sách`);
      }
      // Người xác nhận phải SỬA được bản ghi đích (kiểm tra tại lúc xác nhận)
      let opp: Record<string, any> | null = null;
      let customerId: string | null = null;
      let leadId: string | null = null;
      if (d.target_type === "opportunity" && d.target_id) {
        opp = (await requireOpportunity(ctx, d.target_id, "edit")).row;
        customerId = opp!.customer_id;
      } else if (d.target_type === "customer" && d.target_id) {
        customerId = (await requireCustomer(ctx, d.target_id, "edit")).row.id;
      } else if (d.target_type === "lead" && d.target_id) {
        leadId = (await requireLead(ctx, d.target_id, "edit")).row.id;
      }
      const now = ctx.nowIso();
      const title = clip(String(p.title ?? KIND_LABEL[d.kind]), 300);
      let executedRef: string;
      let executedType: "activity" | "inbox_message";
      let link: string;
      if (tool === "create_message_draft") {
        ctx.require("inbox.send");
        if (!customerId) throw new DomainError("VALIDATION_FAILED", "Bản nháp tin nhắn cần gắn với khách hàng hoặc cơ hội");
        const channel = ["email", "zalo", "sms"].includes(String(p.channel)) ? String(p.channel) : "email";
        const contactId: string | null = opp?.contact_id ?? opp?.decision_maker_contact_id ?? (await ctx.q("SELECT k.id FROM contacts k WHERE k.merged_into_id IS NULL AND (k.customer_id = $1 OR k.id IN (SELECT ac.contact_id FROM account_contacts ac JOIN accounts a ON a.id = ac.account_id WHERE a.customer_id = $1)) ORDER BY k.created_at LIMIT 1", [customerId]))[0]?.id ?? null;
        const can = await contactability(qOf(ctx), { customer_id: customerId, contact_id: contactId, channel, purpose: "care" });
        if (!can.allowed) {
          await ctx.tx(async (q) => {
            await q.query("UPDATE ai_drafts SET status = 'blocked', blocked_reason = $2, version = version + 1 WHERE id = $1 AND status = 'draft'", [id, clip(can.reason, 300)]);
            await ctx.audit(q, { action: "ai.draft_blocked", object_type: "ai_draft", object_id: id, summary: "Không tạo tin nháp: khách đã từ chối liên hệ cho kênh/mục đích này", outcome: "denied" });
          });
          throw new DomainError("CONTACT_SUPPRESSED", can.reason ?? undefined);
        }
        const tp: unknown[] = [customerId, channel, contactId];
        const existing = (await ctx.q(`SELECT t.id FROM inbox_threads t WHERE t.customer_id = $1 AND t.channel = $2 AND (t.contact_id = $3 OR $3::text IS NULL OR t.contact_id IS NULL) AND t.status <> 'closed' AND ${threadVisibilitySql(ctx, "t", tp)} ORDER BY t.last_message_at DESC NULLS LAST LIMIT 1`, tp))[0];
        const threadId = existing?.id ?? newId("thr");
        const msgId = newId("msg");
        const done = await ctx.tx(async (q) => {
          const upd = await q.query("UPDATE ai_drafts SET status = 'executed', confirmed_by = $3, confirmed_at = $4, executed_ref = $5, payload = $6, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [id, body.expected_version, ctx.member.id, now, msgId, JSON.stringify(p)]);
          if (!upd.rows.length) return false;
          if (!existing) await q.query("INSERT INTO inbox_threads (id, tenant_id, channel, customer_id, contact_id, owner_id, subject, status, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$8,1)", [threadId, ctx.tenant.id, channel, customerId, contactId, ctx.member.id, title, now]);
          await q.query("INSERT INTO inbox_messages (id, tenant_id, thread_id, direction, body, author_member_id, client_msg_id, status, purpose, created_at, attempts, version) VALUES ($1,$2,$3,'out',$4,$5,$6,'draft','care',$7,0,1) ON CONFLICT (thread_id, client_msg_id) WHERE client_msg_id IS NOT NULL DO NOTHING", [msgId, ctx.tenant.id, threadId, String(p.body ?? title).slice(0, 4000), ctx.member.id, `ai_draft:${id}`, now]);
          await ctx.audit(q, { action: "ai.draft_confirmed", object_type: "ai_draft", object_id: id, summary: `Xác nhận bản nháp AI: tạo tin nháp ${channel} (chưa gửi)`, after: { executed: "inbox_message", message_id: msgId, thread_id: threadId } });
          return true;
        });
        if (!done) throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa thay đổi", { currentVersion: d.version + 1 });
        executedRef = msgId;
        executedType = "inbox_message";
        link = `/inbox?thread=${threadId}`;
        ctx.emit({ to: [ctx.member.id], type: "inbox.updated", data: { thread_id: threadId } });
      } else {
        ctx.require("activity.use");
        const actId = newId("act");
        const kind = tool === "create_note" ? "note" : "task";
        const due = kind === "task" ? (p.due_at && !Number.isNaN(Date.parse(p.due_at)) ? new Date(p.due_at).toISOString() : null) : null;
        const done = await ctx.tx(async (q) => {
          const upd = await q.query("UPDATE ai_drafts SET status = 'executed', confirmed_by = $3, confirmed_at = $4, executed_ref = $5, payload = $6, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [id, body.expected_version, ctx.member.id, now, actId, JSON.stringify(p)]);
          if (!upd.rows.length) return false;
          await q.query(
            `INSERT INTO activities (id, tenant_id, kind, subject, body, customer_id, opportunity_id, lead_id, owner_id, status, due_at, timezone, done_at, source, source_ref, is_private, created_by, created_at, updated_at, version)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'ai_draft',$14,false,$9,$15,$15,1)`,
            [actId, ctx.tenant.id, kind, title, p.body ? String(p.body).slice(0, 4000) : null, customerId, opp?.id ?? null, leadId, ctx.member.id, kind === "note" ? "done" : "planned", due, ctx.member.timezone || ctx.tenant.timezone, kind === "note" ? now : null, id, now]
          );
          await ctx.audit(q, { action: "ai.draft_confirmed", object_type: "ai_draft", object_id: id, summary: `Xác nhận bản nháp AI: tạo ${kind === "note" ? "ghi chú" : "việc"} nội bộ`, after: { executed: "activity", activity_id: actId, kind } });
          return true;
        });
        if (!done) throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa thay đổi", { currentVersion: d.version + 1 });
        executedRef = actId;
        executedType = "activity";
        link = `/activities?id=${actId}`;
        ctx.emit({ to: [ctx.member.id], type: "activity.updated", data: { id: actId } });
      }
      return { status: 200, body: { data: { draft_id: id, status: "executed", executed_type: executedType, executed_ref: executedRef, link, sent_to_customer: false }, meta: ctx.meta({ as_of: now }) } };
    }, { required: true })
  );

  app.post("/api/v1/ai/drafts/:id/discard", async (req, reply) =>
    withIdempotency(req, reply, "POST /ai/drafts/:id/discard", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const { id } = req.params as { id: string };
      const body = zDiscard.parse(req.body ?? {});
      const d = (await ctx.q("SELECT id, status, version FROM ai_drafts WHERE id = $1 AND created_by = $2", [id, ctx.member.id]))[0];
      if (!d) throw new DomainError("NOT_FOUND");
      if (d.status !== "draft") throw new DomainError("CONFLICT", "Bản nháp đã được xử lý trước đó", { context: { status: d.status } });
      assertVersion(d.version, body.expected_version, "Bản nháp");
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE ai_drafts SET status = 'discarded', blocked_reason = $3, confirmed_by = $4, confirmed_at = $5, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'draft' RETURNING id", [id, body.expected_version, body.reason ?? null, ctx.member.id, ctx.nowIso()]);
        if (r.rows.length) await ctx.audit(q, { action: "ai.draft_discarded", object_type: "ai_draft", object_id: id, summary: "Bỏ bản nháp AI", reason: body.reason ?? null });
        return r.rows.length > 0;
      });
      if (!ok) throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa thay đổi", { currentVersion: d.version + 1 });
      return { status: 200, body: { data: { draft_id: id, status: "discarded" }, meta: ctx.meta() } };
    }, { required: true })
  );
}
