/**
 * M16 Cuộc gọi và ghi chú tư vấn (đặc tả mục 10, 14; M16).
 * - Ghi âm/transcript chỉ khi recording_allowed + có recording_ref; không có bản ghi thì KHÔNG sinh transcript.
 * - Tóm tắt AI qua withAiRun (agent_key "call_summary", tất định, có nguồn + độ chắc chắn theo dữ liệu) lưu vào ai_summary_draft;
 *   người dùng xác nhận/sửa mới gắn vào hồ sơ. AI không làm theo câu dạng chỉ dẫn trong nội dung khách (gắn cờ).
 * - Ghi nhanh cuộc gọi đã diễn ra (POST /calls) dùng cùng quy tắc kết quả + mốc liên hệ lead như /activities/:id/complete.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zAiOutput, type AiOutput } from "@taki/contracts";
import { detectPromptInjection, fold } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { activityVisibilitySql, customerVisibilitySql, leadVisibilitySql, opportunityVisibilitySql } from "../../lib/access";
import { withAiRun } from "../../lib/ai";
import { assertVersion } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import type { ServerDeps } from "../../server";
import { activityDetail, applyCompletionEffects, insertActivity, insertFollowUp, prepareActivity, serializeMany, validateNextStep } from "./g4-activities";
import { KIND_LABEL, OUTCOMES, isConnected, localOf, requireActivity, zIsoRefine } from "./g4-shared";

const zIso = z.string().max(40).refine(zIsoRefine, "Thời điểm không hợp lệ (ISO 8601)");
const zId = z.string().min(1).max(80);

const zLogCall = z.strictObject({
  subject: z.string().trim().max(200).optional(),
  customer_id: zId.nullable().optional(),
  contact_id: zId.nullable().optional(),
  opportunity_id: zId.nullable().optional(),
  lead_id: zId.nullable().optional(),
  started_at: zIso.optional(),
  duration_minutes: z.number().int().min(0).max(600).optional(),
  outcome: z.string().min(1).max(40),
  outcome_note: z.string().max(5000).nullable().optional(),
  next_step: z.string().trim().max(300).nullable().optional(),
  next_step_due_at: zIso.nullable().optional(),
  create_follow_up: z.boolean().optional(),
  is_private: z.boolean().optional()
});

interface TranscriptLine { speaker: string; text: string; at_second?: number }

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 1);
}

/** Tóm tắt tất định: chỉ từ dữ liệu của chính cuộc gọi (transcript được phép, hoặc ghi chú sales). */
export function buildCallSummary(row: Record<string, any>, tz: string): { output: AiOutput; draft: Record<string, unknown>; chars: number } {
  const transcriptOk = Boolean(row.recording_allowed && row.recording_ref);
  const raw = transcriptOk ? (typeof row.transcript === "string" ? JSON.parse(row.transcript) : row.transcript) : null;
  const lines: TranscriptLine[] = Array.isArray(raw) ? raw.filter((l) => l && typeof l.text === "string") : [];
  const basedOn = lines.length ? "transcript" : "notes";
  const flags: string[] = [];
  const keep = (s: string) => {
    if (detectPromptInjection(s).length) {
      if (!flags.length) flags.push("Nguồn có câu dạng chỉ dẫn (ví dụ yêu cầu bỏ qua quy tắc). AI không làm theo và đã loại câu đó khỏi tóm tắt.");
      return false;
    }
    return true;
  };
  let bullets: string[] = [];
  let sourceText = "";
  if (basedOn === "transcript") {
    sourceText = lines.map((l) => l.text).join("\n");
    const cust = lines.filter((l) => l.speaker === "customer").map((l) => l.text).filter(keep);
    const commit = lines.filter((l) => l.speaker !== "customer" && /\b(sẽ|gửi|hẹn|chuẩn bị)\b/i.test(l.text)).map((l) => l.text).filter(keep);
    bullets = [...cust.slice(0, 3), ...commit.slice(0, 1)];
  } else {
    sourceText = [row.outcome_note, row.body].filter(Boolean).join("\n");
    bullets = sentences(sourceText).filter(keep).slice(0, 4);
  }
  const outcomeLabel = row.outcome ? OUTCOMES.call[row.outcome] ?? row.outcome : "Chưa có kết quả";
  const start = iso(row.start_at);
  const end = iso(row.end_at);
  const mins = start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 60_000) : null;
  const due = row.next_step_due_at ? localOf(row.next_step_due_at, tz) : null;
  const nextText = row.next_step ? ` Bước tiếp: ${row.next_step}${due ? ` (hạn ${due.time} ${due.date.split("-").reverse().join("/")})` : ""}.` : "";
  const text = bullets.length ? `${outcomeLabel}${mins !== null ? ` (${mins} phút)` : ""}. ${bullets.map((b) => (/[.!?]$/.test(b) ? b : `${b}.`)).join(" ")}${nextText}` : "";
  const confidence = basedOn === "transcript" ? (lines.length >= 3 ? "cao" : "trung bình") : sourceText.length >= 60 ? "trung bình" : "thấp";
  const confidenceReason = basedOn === "transcript"
    ? `Từ transcript được phép (${lines.length} lượt lời)`
    : sourceText ? `Chỉ từ ghi chú sales nhập (${sourceText.length} ký tự); không có bản ghi âm được phép` : "Chưa có ghi chú hoặc transcript";
  const missing: string[] = [];
  if (!transcriptOk) missing.push("Không có bản ghi âm được phép: không có transcript cho cuộc gọi này");
  if (!bullets.length) missing.push("Chưa có ghi chú đủ để tóm tắt");
  if (!row.next_step) missing.push("Chưa có bước tiếp sau cuộc gọi");
  const label = `${KIND_LABEL.call} ${start ? localOf(start, tz)?.time ?? "" : ""} ${row.subject}`.trim();
  const sources: AiOutput["sources"] = [{ record_type: "activity", record_id: row.id, label: label.slice(0, 300), as_of: iso(row.done_at ?? row.updated_at), link: `/calls?id=${row.id}` }];
  if (row.opportunity_id) sources.push({ record_type: "opportunity", record_id: row.opportunity_id, label: "Cơ hội liên kết", as_of: null, link: `/opportunities/${row.opportunity_id}` });
  const output: AiOutput = zAiOutput.parse({
    schema_version: "crm-1.0",
    status: bullets.length ? "complete" : "insufficient_data",
    answer: bullets.length ? [{ text, source_ids: [row.id] }] : [],
    priorities: [],
    missing,
    proposals: bullets.length ? [{ kind: "summary_draft", title: `Tóm tắt cuộc gọi: ${row.subject}`.slice(0, 300), target_type: "activity", target_id: row.id, channel: null, body: text.slice(0, 4000), due_at: null, reason: confidenceReason.slice(0, 500), needs_confirmation: ["Sales xác nhận nội dung quan trọng trước khi gắn vào hồ sơ"], source_ids: [row.id] }] : [],
    sources,
    limits: ["AI tất định bản demo: chỉ dùng dữ liệu của chính cuộc gọi này, không suy luận ngân sách hay quyền quyết định", basedOn === "notes" ? "Không có bản ghi âm được phép nên không sinh transcript; tóm tắt dựa trên ghi chú sales" : "Transcript từ nguồn ghi âm mô phỏng đã được phép"],
    flags
  });
  const draft = { status: bullets.length ? "draft" : "insufficient_data", based_on: basedOn, confidence, confidence_reason: confidenceReason, text: text || null, bullets, sources, flags, missing };
  return { output, draft, chars: sourceText.length };
}

async function aiAgentState(ctx: Ctx): Promise<{ available: boolean; reason: string | null }> {
  if (!ctx.has("ai.use")) return { available: false, reason: "Bạn chưa được cấp quyền dùng AI" };
  const a = (await ctx.q<{ enabled: boolean; status: string }>("SELECT enabled, status FROM ai_agents WHERE key = 'call_summary'"))[0];
  if (a && !a.enabled) return { available: false, reason: "Agent tóm tắt cuộc gọi đang tắt (xem Trung tâm Agent)" };
  const fr = (await ctx.q<{ reason: string }>("SELECT reason FROM automation_freezes WHERE active AND scope_type = 'tenant' LIMIT 1"))[0];
  if (fr) return { available: false, reason: `AI đang dừng: ${fr.reason}` };
  return { available: true, reason: null };
}

async function callDetail(ctx: Ctx, id: string) {
  const d = await activityDetail(ctx, id);
  if (d.kind !== "call") throw new DomainError("NOT_FOUND");
  return {
    ...d,
    recording_source: d.recording.has_recording
      ? { status: "connected", label: "Nguồn ghi âm mô phỏng đã được phép (khách đã được thông báo)" }
      : { status: "not_connected", label: "Chưa có bản ghi âm được phép: nguồn ghi âm, quyền và thông báo cho khách chưa cấu hình cho cuộc gọi này" },
    ai: await aiAgentState(ctx)
  };
}

export async function registerCalls(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/calls", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("activity.use");
    const f = z.object({
      mine: z.enum(["0", "1"]).optional(), status: z.enum(["planned", "done", "cancelled"]).optional(), outcome: z.string().max(40).optional(),
      lead_id: zId.optional(), opportunity_id: zId.optional(), customer_id: zId.optional(), q: z.string().max(100).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional()
    }).parse(req.query ?? {});
    const params: unknown[] = [];
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const w = ["a.kind = 'call'"];
    if (f.mine === "1") w.push(`a.owner_id = ${p(ctx.member.id)}`);
    if (f.status) w.push(`a.status = ${p(f.status)}`);
    if (f.outcome) w.push(`a.outcome = ${p(f.outcome)}`);
    if (f.lead_id) w.push(`a.lead_id = ${p(f.lead_id)}`);
    if (f.opportunity_id) w.push(`a.opportunity_id = ${p(f.opportunity_id)}`);
    if (f.customer_id) w.push(`a.customer_id = ${p(f.customer_id)}`);
    let rows = await ctx.q(`SELECT a.* FROM activities a WHERE ${w.join(" AND ")} AND ${activityVisibilitySql(ctx, "a", params)} ORDER BY (a.status = 'planned') DESC, CASE WHEN a.status = 'planned' THEN COALESCE(a.start_at, a.due_at) END ASC, COALESCE(a.done_at, a.start_at, a.created_at) DESC, a.id`, params);
    if (f.q?.trim()) rows = rows.filter((r: any) => fold(`${r.subject} ${r.outcome_note ?? ""}`).includes(fold(f.q!)));
    const counts = {
      total: rows.length,
      planned: rows.filter((r: any) => r.status === "planned").length,
      done: rows.filter((r: any) => r.status === "done").length,
      connected: rows.filter((r: any) => r.status === "done" && isConnected("call", r.outcome)).length,
      attempts_not_connected: rows.filter((r: any) => r.status === "done" && !isConnected("call", r.outcome)).length
    };
    const page = pageOf(rows, f.cursor, f.limit ?? 50, `calls:${ctx.member.id}:${hashPayload(f).slice(0, 16)}`);
    const items = await serializeMany(ctx, page.items, ctx.member.timezone || ctx.tenant.timezone);
    return reply.status(200).send({ data: { items, counts, outcomes: OUTCOMES.call, ai: await aiAgentState(ctx) }, page: page.page, meta: ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }) });
  });

  app.get("/api/v1/calls/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    return sendOk(reply, await callDetail(ctx, id), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Gợi ý liên kết cho biểu mẫu (cơ hội mở, khách, lead) chỉ trong phạm vi đọc được. */
  app.get("/api/v1/activities/link-options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("activity.use");
    const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query ?? {});
    const term = q?.trim() ? `%${fold(q)}%` : null;
    const op: unknown[] = [];
    const opps = await ctx.q(`SELECT o.id, o.code, o.name, o.customer_id, o.contact_id, c.display_name AS customer_name, o.status FROM opportunities o JOIN customers c ON c.id = o.customer_id WHERE o.status = 'open' ${term ? `AND o.search_text LIKE $${op.push(term)}` : ""} AND ${opportunityVisibilitySql(ctx, "o", op)} ORDER BY o.code LIMIT 30`, op);
    const cp: unknown[] = [];
    const custs = ctx.has("customer.read") ? await ctx.q(`SELECT c.id, c.code, c.display_name, c.contact_id FROM customers c WHERE c.merged_into_id IS NULL ${term ? `AND c.search_text LIKE $${cp.push(term)}` : ""} AND ${customerVisibilitySql(ctx, "c", cp)} ORDER BY c.code LIMIT 30`, cp) : [];
    const lp: unknown[] = [];
    const leads = ctx.has("lead.read") ? await ctx.q(`SELECT l.id, l.code, l.full_name, l.status FROM leads l WHERE l.status NOT IN ('converted','merged') ${term ? `AND l.search_text LIKE $${lp.push(term)}` : ""} AND ${leadVisibilitySql(ctx, "l", lp)} ORDER BY l.code LIMIT 30`, lp) : [];
    const custIds = custs.map((c: any) => c.id);
    const contacts = custIds.length ? await ctx.q("SELECT ct.id, ct.display_name, COALESCE(ct.customer_id, a.customer_id) AS customer_id FROM contacts ct LEFT JOIN account_contacts ac ON ac.contact_id = ct.id LEFT JOIN accounts a ON a.id = ac.account_id WHERE ct.customer_id = ANY($1) OR a.customer_id = ANY($1) ORDER BY ct.display_name", [custIds]) : [];
    return sendOk(reply, { opportunities: opps, customers: custs, leads, contacts }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Ghi nhận cuộc gọi đã diễn ra (không có lịch trước). */
  app.post("/api/v1/calls", async (req, reply) =>
    withIdempotency(req, reply, "POST /calls", async () => {
      const ctx = req.ctx;
      ctx.require("activity.use");
      const b = zLogCall.parse(req.body ?? {});
      if (!OUTCOMES.call[b.outcome]) throw new DomainError("VALIDATION_FAILED", "Kết quả không phù hợp cuộc gọi", { fieldErrors: { outcome: `Chọn một trong: ${Object.values(OUTCOMES.call).join(", ")}` } });
      validateNextStep(b.next_step, b.next_step_due_at);
      const now = ctx.nowIso();
      const dur = b.duration_minutes ?? 0;
      const start = b.started_at ? new Date(b.started_at).toISOString() : new Date(Date.parse(now) - dur * 60_000).toISOString();
      if (Date.parse(start) > Date.parse(now)) throw new DomainError("VALIDATION_FAILED", "Cuộc gọi đã diễn ra không thể ở tương lai", { fieldErrors: { started_at: "Sau thời điểm hiện tại" } });
      const end = new Date(Date.parse(start) + dur * 60_000).toISOString();
      const p = await prepareActivity(ctx, { kind: "call", subject: b.subject?.trim() || "Cuộc gọi tư vấn", customer_id: b.customer_id, contact_id: b.contact_id, opportunity_id: b.opportunity_id, lead_id: b.lead_id, start_at: start, end_at: end, is_private: b.is_private }, { forDone: true });
      const res = await ctx.tx(async (q) => {
        await insertActivity(q, ctx, p, { outcome: b.outcome, outcome_note: b.outcome_note ?? null, next_step: b.next_step ?? null, next_step_due_at: b.next_step_due_at ?? null, done_at: end > now ? now : end });
        await applyCompletionEffects(q, { kind: "call", outcome: b.outcome, lead_id: p.lead_id, opportunity_id: p.opportunity_id, at: start });
        const followUp = b.create_follow_up && b.next_step && b.next_step_due_at ? await insertFollowUp(q, ctx, p, b.next_step, b.next_step_due_at) : null;
        await ctx.audit(q, { action: "call.log", object_type: "activity", object_id: p.id, summary: `Ghi cuộc gọi: ${OUTCOMES.call[b.outcome]}`, after: { outcome: b.outcome, connected: isConnected("call", b.outcome), lead_id: p.lead_id, opportunity_id: p.opportunity_id, follow_up_id: followUp } });
        await ctx.outbox(q, { aggregate_type: "activity", aggregate_id: p.id, aggregate_version: 1, type: "ActivityCompleted", payload: { activity_id: p.id, kind: "call", outcome: b.outcome, connected: isConnected("call", b.outcome), lead_id: p.lead_id, opportunity_id: p.opportunity_id } });
        return { followUp };
      });
      ctx.emit({ to: [ctx.member.id], type: "activity.updated", data: { id: p.id } });
      if (p.lead_id) ctx.emit({ to: [ctx.member.id], type: "lead.updated", data: { id: p.lead_id } });
      return { status: 201, body: { data: { ...(await callDetail(ctx, p.id)), follow_up_id: res.followUp }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tạo bản nháp tóm tắt AI (không gắn vào hồ sơ tới khi người dùng xác nhận). */
  app.post("/api/v1/calls/:id/summarize", async (req, reply) =>
    withIdempotency(req, reply, "POST /calls/:id/summarize", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      ctx.require("ai.use");
      const { row } = await requireActivity(ctx, id, "edit");
      if (row.kind !== "call") throw new DomainError("NOT_FOUND");
      if (row.status !== "done") throw new DomainError("VALIDATION_FAILED", "Chỉ tóm tắt cuộc gọi đã có kết quả", { fieldErrors: { status: "Cuộc gọi chưa hoàn thành" } });
      const tz = ctx.member.timezone || ctx.tenant.timezone;
      const built = buildCallSummary(row, tz);
      const run = await withAiRun(ctx, {
        kind: "call_summary", agent_key: "call_summary", trigger: "user", title: `Tóm tắt cuộc gọi: ${row.subject}`.slice(0, 200), scope: { activity_id: id, opportunity_id: row.opportunity_id ?? null, lead_id: row.lead_id ?? null },
        input_redacted: { activity_id: id, based_on: built.draft.based_on, source_chars: built.chars }, input_chars: Math.max(1, built.chars), idempotency_key: `call_summary:${id}:${hashPayload(built.output).slice(0, 24)}`
      }, async () => built.output);
      const draft = { ...built.draft, run_id: run.run_id, generated_by: "agent:call_summary", generated_at: ctx.nowIso(), cost_vnd: run.cost_vnd };
      await ctx.tx(async (q) => {
        await q.query("UPDATE activities SET ai_summary_draft = $2, ai_summary_confirmed_at = NULL, ai_summary_confirmed_by = NULL, updated_at = $3 WHERE id = $1", [id, JSON.stringify(draft), ctx.nowIso()]);
        await ctx.audit(q, { action: "call.summary_draft", object_type: "activity", object_id: id, summary: "AI tạo bản nháp tóm tắt cuộc gọi (chờ người dùng xác nhận)", actor_type: "agent", after: { run_id: run.run_id, based_on: built.draft.based_on, confidence: built.draft.confidence } });
      });
      ctx.emit({ to: [row.owner_id, ctx.member.id], type: "activity.updated", data: { id } });
      return { status: 200, body: { data: { ...(await callDetail(ctx, id)), run_id: run.run_id, output: run.output }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Người dùng xác nhận (có thể sửa) tóm tắt → gắn vào hồ sơ. */
  app.post("/api/v1/calls/:id/summary/confirm", async (req, reply) =>
    withIdempotency(req, reply, "POST /calls/:id/summary/confirm", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = z.strictObject({ text: z.string().trim().min(1, "Bắt buộc").max(4000), expected_version: z.number().int() }).parse(req.body ?? {});
      const { row } = await requireActivity(ctx, id, "edit");
      if (row.kind !== "call") throw new DomainError("NOT_FOUND");
      assertVersion(row.version, b.expected_version, "Cuộc gọi");
      const draft = typeof row.ai_summary_draft === "string" ? JSON.parse(row.ai_summary_draft) : row.ai_summary_draft;
      if (!draft || draft.status !== "draft") throw new DomainError("CONFLICT", "Không có bản nháp tóm tắt đang chờ xác nhận");
      const confirmed = { ...draft, status: "confirmed", final_text: b.text, edited_by_user: b.text !== draft.text };
      const ok = await ctx.tx(async (q) => {
        const r = await q.query("UPDATE activities SET ai_summary_draft = $3, ai_summary_confirmed_at = $4, ai_summary_confirmed_by = $5, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version", [id, b.expected_version, JSON.stringify(confirmed), ctx.nowIso(), ctx.member.id]);
        if (!r.rows.length) return false;
        await ctx.audit(q, { action: "call.summary_confirm", object_type: "activity", object_id: id, summary: confirmed.edited_by_user ? "Xác nhận tóm tắt cuộc gọi (đã sửa bản nháp AI)" : "Xác nhận tóm tắt cuộc gọi", after: { run_id: draft.run_id ?? null, edited: confirmed.edited_by_user } });
        return true;
      });
      if (!ok) {
        const cur = (await ctx.q<{ version: number }>("SELECT version FROM activities WHERE id = $1", [id]))[0];
        assertVersion(cur?.version ?? -1, b.expected_version, "Cuộc gọi");
      }
      ctx.emit({ to: [row.owner_id, ctx.member.id], type: "activity.updated", data: { id } });
      return { status: 200, body: { data: await callDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/calls/:id/summary/discard", async (req, reply) =>
    withIdempotency(req, reply, "POST /calls/:id/summary/discard", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const { row } = await requireActivity(ctx, id, "edit");
      if (row.kind !== "call") throw new DomainError("NOT_FOUND");
      await ctx.tx(async (q) => {
        await q.query("UPDATE activities SET ai_summary_draft = NULL, updated_at = $2 WHERE id = $1 AND ai_summary_confirmed_at IS NULL", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "call.summary_discard", object_type: "activity", object_id: id, summary: "Bỏ bản nháp tóm tắt AI" });
      });
      ctx.emit({ to: [row.owner_id, ctx.member.id], type: "activity.updated", data: { id } });
      return { status: 200, body: { data: await callDetail(ctx, id), meta: ctx.meta() } };
    }, { required: true })
  );
}
