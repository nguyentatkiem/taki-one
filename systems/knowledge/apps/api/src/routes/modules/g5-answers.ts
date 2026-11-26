/**
 * G5 · M26/M37 Hỏi AI có dẫn nguồn, hội thoại (mở lại che nguồn đã thu hồi), kiểm lại dẫn nguồn, Agent Runtime retrieve.
 * POST /answers và /agent-runtime/retrieve là truy vấn: Idempotency-Key không bắt buộc (có thì replay đúng kết quả cũ).
 * AI tri thức không ghi CRM, không gửi khách, không cấp quyền (AI_FORBIDDEN_ACTIONS) → status blocked / TOOL_DENIED.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AI_FORBIDDEN_ACTIONS, ANSWER_STATUS, DomainError } from "@taki/contracts";
import { fold, newId, snippet, verifyClaims, SUPPORT_THRESHOLD } from "@taki/domain";
import { sendOk, iso } from "../../http";
import { agentPrincipal, loadDocuments } from "../../lib/access";
import { withIdempotency } from "../../lib/idempotency";
import { activeBundle, loadAnswers, loadConversation, maskAnswer, persistAnswer, prepareAnswer, REVOCATION_NOTE, type AnswerRow } from "../../lib/g5-answer";
import { ACTION_LABEL, ANCHOR_REASON_LABEL, ENGINE_NOTE, MODEL_CONFIG, checkAnchors, principalRef, retrieve, sha } from "../../lib/g5-engine";
import { sourceStatuses } from "../../lib/g5-bundles";
import { servingChunks } from "../../lib/serving";
import type { ServerDeps } from "../../server";

const zAsk = z.strictObject({
  question: z.string().trim().min(3, "Câu hỏi quá ngắn").max(1000),
  scope: z.strictObject({ organization_ids: z.array(z.string().max(80)).max(20).optional(), collection_ids: z.array(z.string().max(80)).max(20).optional() }).default({}),
  conversation_id: z.string().max(80).nullable().optional(),
  agent_id: z.string().max(80).nullable().optional(),
  bundle_id: z.string().max(80).nullable().optional(),
  channel: z.enum(["web", "mobile"]).optional()
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.post("/api/v1/answers", async (req, reply) =>
    withIdempotency(req, reply, "POST /answers", async () => {
      const ctx = req.ctx;
      const body = zAsk.parse(req.body ?? {});
      const p = await prepareAnswer(ctx, { ...body, scope: body.scope ?? {} });
      // Chủ sở hữu tài liệu có đoạn chứa câu giống lệnh (đọc trước transaction)
      const injDocs = [...new Set(p.result.injected_anchors.map((a) => a))];
      const injOwners: { member_id: string; code: string }[] = [];
      if (injDocs.length) {
        const anc = await ctx.q<{ document_id: string }>("SELECT DISTINCT document_id FROM citation_anchors WHERE id = ANY($1)", [injDocs]);
        const docs = await loadDocuments(ctx, "d.id = ANY($1)", [anc.map((a) => a.document_id)]);
        for (const d of docs) if (d.owner_member_id) injOwners.push({ member_id: d.owner_member_id, code: d.code });
      }
      const saved = await ctx.tx((q) => persistAnswer(q, ctx, p, { injectedOwners: injOwners }));
      ctx.emit({ to: [ctx.member.id], type: "answer.updated", data: { id: saved.answer.id, conversation_id: saved.conversation.id } });
      if (saved.review_task_id && p.result.conflict?.owner_member_id) ctx.emit({ to: [p.result.conflict.owner_member_id], type: "badge.changed", data: {} });
      const r = p.result;
      return {
        status: 200,
        body: {
          data: {
            answer_id: saved.answer.id, code: saved.answer.code, conversation_id: saved.conversation.id, conversation_code: saved.conversation.code, turn: saved.answer.turn,
            question: body.question, status: r.status, status_label: ANSWER_STATUS[r.status]?.label ?? r.status, text: r.text, claims: r.claims, citations: r.citations, gaps: r.gaps, warnings: r.warnings, flags: r.flags,
            conflict: r.conflict ? { ...r.conflict, review_task_id: saved.review_task_id } : null, related_gap: r.related_gap, blocked_action: r.blocked_action ? { key: r.blocked_action, label: ACTION_LABEL[r.blocked_action], error_code: "TOOL_DENIED" } : null,
            dropped_context: p.dropped.map((d) => ({ anchor_id: d.anchor_id, code: d.reason === "no_access" ? null : d.code, reason: d.reason, reason_label: d.reason_label })),
            revocation_note: p.dropped.length ? REVOCATION_NOTE : null,
            agent: p.agent, bundle: p.bundle ? { id: p.bundle.id, code: p.bundle.code, version_no: p.bundle.version_no } : null,
            cache_hit: p.cacheHit, model_config: MODEL_CONFIG, engine_note: ENGINE_NOTE, policy_epoch: r.retrieval.epoch, latency_ms: p.latency_ms, cost_estimate_vnd: 0, created_at: saved.answer.created_at,
            action_note: "Không thực hiện thay đổi CRM, gửi khách hoặc giao việc từ câu trả lời này"
          },
          meta: ctx.meta({ as_of: ctx.nowIso(), warnings: r.warnings })
        }
      };
    })
  );

  /** Kiểm lại từng khẳng định của một câu trả lời đã lưu với ĐÚNG đoạn được dẫn (dùng khi xử lý phản hồi "dẫn sai đoạn", AC32). */
  app.post("/api/v1/answers/:id/verify", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const { id } = req.params as { id: string };
    const a = (await ctx.q<AnswerRow>("SELECT id, code, conversation_id, turn, member_id, agent_id, question, scope, status, text, claims, citations, gaps, flags, dropped_context, policy_epoch, model_config, latency_ms, cost_estimate_vnd, cache_hit, created_at FROM answers WHERE id = $1 OR code = $1", [id]))[0];
    if (!a || (a.member_id !== ctx.member.id && !ctx.has("feedback.manage"))) throw new DomainError("NOT_FOUND", "Không có câu trả lời này trong phạm vi của bạn");
    const anchors = [...new Set(a.claims.flatMap((c) => c.anchor_ids))];
    const anc = anchors.length ? await ctx.q<{ id: string; document_id: string }>("SELECT id, document_id FROM citation_anchors WHERE id = ANY($1)", [anchors]) : [];
    // Đoạn nguồn chỉ lấy qua cổng phục vụ với quyền của NGƯỜI XEM hiện tại
    const sv = anc.length ? await servingChunks(ctx, { purpose: "eval", documentIds: [...new Set(anc.map((x) => x.document_id))] }) : { chunks: [] };
    const text = new Map(sv.chunks.map((c) => [c.anchor_id, c.text]));
    const checks = await checkAnchors(ctx, [ctx.principal], anchors);
    const v = verifyClaims(a.claims.map((c) => ({ text: c.text, anchor_ids: c.anchor_ids })), (x) => text.get(x) ?? null);
    const claims = v.map((c) => {
      const visible = c.anchor_ids.every((x) => checks.get(x)?.ok || checks.get(x)?.reason === "not_current");
      return { text: visible ? c.text : "Nội dung đã bị che vì nguồn không còn được phép xem", anchor_ids: c.anchor_ids, supported: c.supported, support: c.support, cited: c.anchor_ids.map((x) => { const ck = checks.get(x); return { anchor_id: x, code: ck?.code ?? null, section: (a.citations.find((y) => y.anchor_id === x)?.section) ?? null, served: text.has(x), reason_label: ck ? ANCHOR_REASON_LABEL[ck.reason] : ANCHOR_REASON_LABEL.missing }; }), verdict: c.supported ? "Đoạn được dẫn hỗ trợ khẳng định" : text.size ? "Đoạn được dẫn KHÔNG hỗ trợ khẳng định (có citation chưa đủ)" : "Không kiểm được: nguồn không còn được phục vụ" };
    });
    return sendOk(reply, { answer_id: a.id, code: a.code, threshold: SUPPORT_THRESHOLD, all_supported: claims.length > 0 && claims.every((c) => c.supported), claims, checked_at: ctx.nowIso(), note: "Kiểm tra lại không sửa nguồn và không đưa dữ liệu vào huấn luyện mô hình" }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/conversations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const rows = await ctx.q<{ id: string; code: string; title: string; agent_id: string | null; bundle_id: string | null; channel: string; created_at: Date; updated_at: Date; turns: number; last_status: string | null }>(
      "SELECT c.id, c.code, c.title, c.agent_id, c.bundle_id, c.channel, c.created_at, c.updated_at, (SELECT count(*)::int FROM answers a WHERE a.conversation_id = c.id) AS turns, (SELECT a.status FROM answers a WHERE a.conversation_id = c.id ORDER BY a.turn DESC LIMIT 1) AS last_status FROM conversations c WHERE c.member_id = $1 ORDER BY c.updated_at DESC LIMIT 50",
      [ctx.member.id]
    );
    return sendOk(reply, rows.map((r) => ({ ...r, created_at: iso(r.created_at), updated_at: iso(r.updated_at), last_status_label: r.last_status ? ANSWER_STATUS[r.last_status]?.label ?? r.last_status : null })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Mở lại hội thoại: kiểm lại quyền + thu hồi của MỌI nguồn; nguồn mất quyền/thu hồi bị che (AC03). */
  app.get("/api/v1/conversations/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const { id } = req.params as { id: string };
    const c = await loadConversation(ctx, id);
    const answers = await loadAnswers(ctx, c.id);
    const principals = [ctx.principal];
    if (c.agent_id) principals.push(await agentPrincipal(ctx, c.agent_id).catch(() => ({ kind: "agent" as const, id: c.agent_id!, org_ids: [], roles: [] })));
    const checks = await checkAnchors(ctx, principals, answers.flatMap((a) => (a.citations ?? []).map((x) => x.anchor_id)));
    const fb = await ctx.q<{ answer_id: string; code: string; rating: string; status: string }>("SELECT answer_id, code, rating, status FROM feedback WHERE submitted_by = $1 AND answer_id = ANY($2)", [ctx.member.id, answers.map((a) => a.id)]);
    const agent = c.agent_id ? (await ctx.q<{ id: string; name: string }>("SELECT id, name FROM agents WHERE id = $1", [c.agent_id]))[0] ?? null : null;
    const turns = answers.map((a) => {
      const m = maskAnswer(a, checks);
      return { answer_id: a.id, code: a.code, turn: a.turn, question: a.question, status: a.status, status_label: ANSWER_STATUS[a.status]?.label ?? a.status, text: m.text, claims: m.claims, citations: m.citations, masked: m.masked, gaps: a.gaps, flags: a.flags.filter((f) => f !== "demo_seed"), dropped_context: a.dropped_context, cache_hit: a.cache_hit, model_config: a.model_config, latency_ms: a.latency_ms, created_at: iso(a.created_at), seeded: a.flags.includes("demo_seed"), feedback: fb.filter((f) => f.answer_id === a.id) };
    });
    const anyMasked = turns.some((t) => t.masked);
    return sendOk(reply, { id: c.id, code: c.code, title: c.title, agent, bundle_id: c.bundle_id, channel: c.channel, created_at: iso(c.created_at), updated_at: iso(c.updated_at), turns, revocation_note: anyMasked ? REVOCATION_NOTE : null }, ctx.meta({ as_of: ctx.nowIso(), warnings: anyMasked ? ["Một số nguồn trong hội thoại đã bị thu hồi hoặc bạn không còn quyền; nội dung liên quan đã bị che"] : [] }));
  });

  /** Agent đang hoạt động để hỏi thay mặt (quyền = người dùng ∩ agent). */
  app.get("/api/v1/agents", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("ai.use");
    const rows = await ctx.q<{ id: string; key: string; name: string; purpose: string; org_unit_id: string | null; allowed_tools: string[]; status: string; owner_member_id: string | null }>("SELECT id, key, name, purpose, org_unit_id, allowed_tools, status, owner_member_id FROM agents ORDER BY name");
    return sendOk(reply, rows.map((r) => ({ ...r, permission_note: "Quyền khi hỏi qua agent = quyền của bạn ∩ phạm vi của agent" })), ctx.meta());
  });

  /**
   * Agent Runtime xin ngữ cảnh theo gói (AC33, AC34): gói phải đang hoạt động; principal = người dùng ∩ agent; chỉ nguồn của manifest
   * đúng phiên bản ghim; kiểm quyền + thu hồi MỖI lần dùng (không dùng snapshot cũ). Hành động ngoài allowlist → TOOL_DENIED.
   */
  app.post("/api/v1/agent-runtime/retrieve", async (req, reply) =>
    withIdempotency(req, reply, "POST /agent-runtime/retrieve", async () => {
      const ctx = req.ctx;
      ctx.require("ai.use");
      const body = z.strictObject({ bundle_id: z.string().min(1).max(80), query: z.string().trim().min(2).max(500), top_k: z.number().int().min(1).max(10).optional(), requested_action: z.string().max(60).optional() }).parse(req.body ?? {});
      const b = await activeBundle(ctx, body.bundle_id, { requireActive: false });
      const agentRow = (await ctx.q<{ id: string; name: string; allowed_tools: string[] }>("SELECT id, name, allowed_tools FROM agents WHERE id = $1", [b.agent_id]))[0];
      if (body.requested_action && ((AI_FORBIDDEN_ACTIONS as readonly string[]).includes(body.requested_action) || !agentRow?.allowed_tools.includes(body.requested_action))) {
        await ctx.tx((q) => ctx.audit(q, { action: "agent.tool_denied", object_type: "bundle", object_id: b.id, summary: `Từ chối hành động ${body.requested_action} cho agent ${b.agent_id}`, outcome: "denied", actor_type: "agent" }));
        throw new DomainError("TOOL_DENIED", "Hành động nằm ngoài danh sách được phép của agent; gói tri thức chỉ đọc", { context: { requested_action: body.requested_action } });
      }
      if (b.state !== "active") {
        // Gói bị chặn: liệt kê nguồn bị chặn (không lộ tài liệu ngoài quyền người gọi)
        const vs = (await ctx.q<{ sources: { document_id: string; version_id: string; label: string }[] }>("SELECT sources FROM bundle_versions WHERE id = $1", [b.version_id]))[0];
        const st = await sourceStatuses(ctx, vs?.sources ?? [], null);
        await ctx.tx((q) => ctx.audit(q, { action: "agent.retrieve_blocked", object_type: "bundle", object_id: b.id, summary: `Gói ${b.code} ở trạng thái ${b.state}: từ chối phục vụ`, outcome: "denied", actor_type: "agent" }));
        if (b.state === "suspended") throw new DomainError("REVOKED", `Gói ${b.code} đang tạm chặn: ${b.suspended_reason ?? "nguồn không còn hợp lệ"}`, { context: { bundle_state: b.state, blocked_sources: st.filter((s) => s.status !== "ok").map((s) => ({ code: s.code, status: s.status, status_label: s.status_label })) } });
        throw new DomainError("GATE_FAILED", `Gói ${b.code} chưa được kích hoạt`, { context: { bundle_state: b.state, missing: [{ key: "active", label: "Gói chưa ở trạng thái Đang hoạt động" }] } });
      }
      const principals = [ctx.principal, await agentPrincipal(ctx, b.agent_id)];
      const r = await retrieve(ctx, { question: body.query, purpose: "agent", principals, documentIds: b.documentIds, pinnedVersions: b.pinned });
      const top = r.scored.slice(0, body.top_k ?? 5);
      const served = new Set(r.chunks.map((c) => c.document_id));
      const blocked = b.documentIds.filter((d) => !served.has(d));
      const manifestSources = (await ctx.q<{ sources: { document_id: string; version_id: string; label: string }[] }>("SELECT sources FROM bundle_versions WHERE id = $1", [b.version_id]))[0]?.sources ?? [];
      const blockedStatus = blocked.length ? await sourceStatuses(ctx, manifestSources.filter((s) => blocked.includes(s.document_id)), principals[1]) : [];
      const at = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO retrieval_traces (id, tenant_id, principal, agent_id, policy_epoch, query_ref, purpose, source_versions, denied_count, result_count, created_at) VALUES ($1,$2,$3,$4,$5,$6,'agent',$7,$8,$9,$10)", [newId("rtr"), ctx.tenant.id, principalRef(principals), b.agent_id, r.epoch, sha(fold(body.query)), [...new Set(top.map((c) => c.version_id))], r.denied_documents + blocked.length, top.length, at]);
        await ctx.audit(q, { action: "agent.retrieve", object_type: "bundle", object_id: b.id, summary: `Agent ${b.agent_id} lấy ${top.length} đoạn từ ${b.code} v${b.version_no}${blocked.length ? `; ${blocked.length} nguồn bị chặn` : ""}`, actor_type: "agent" });
      });
      return {
        status: 200,
        body: {
          data: {
            bundle: { id: b.id, code: b.code, version_no: b.version_no }, agent: agentRow ? { id: agentRow.id, name: agentRow.name } : null, principal: principalRef(principals), policy_epoch: r.epoch,
            results: top.map((c) => ({ document_id: c.document_id, version_id: c.version_id, anchor_id: c.anchor_id, section: c.section_path, section_title: c.section_title, code: c.code, title: c.title, version_label: c.version_label, excerpt: snippet(c.text, body.query, 160).text, score: c.score })),
            blocked_sources: blockedStatus.map((s) => ({ code: s.code, status: s.status === "ok" ? "not_served" : s.status, status_label: s.status === "ok" ? "Không được phục vụ cho bạn ∩ agent" : s.status_label })),
            note: "Ngữ cảnh lấy theo yêu cầu và kiểm quyền tại thời điểm dùng; gói không chứa bản sao nội dung"
          },
          meta: ctx.meta({ as_of: at })
        }
      };
    })
  );
}
