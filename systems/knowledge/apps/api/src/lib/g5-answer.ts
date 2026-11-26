/**
 * G5 · Luồng hỏi AI (đặc tả mục 10): xác thực → phạm vi → kiểm lại ngữ cảnh hội thoại cũ → nguồn hợp lệ (servingChunks) → context tối thiểu
 * → nháp khẳng định → kiểm nguồn từng khẳng định → nêu phần chưa có căn cứ → lưu + audit.
 * Cache câu trả lời khoá theo principal + epoch quyền + hash tập version nguồn (đổi ACL/thu hồi → epoch tăng → miss).
 * Hội thoại cũ: MỌI anchor đã dùng được kiểm lại trước lượt mới; nguồn mất quyền/thu hồi bị loại khỏi context (AC03).
 */
import { DomainError } from "@taki/contracts";
import { fold, newId, type Principal } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../context";
import { agentPrincipal } from "./access";
import { notify } from "./notify";
import { nextCode } from "./serving";
import { ANCHOR_REASON_LABEL, MODEL_CONFIG, checkAnchors, compose, loadConflicts, loadOpenGaps, principalRef, retrieve, sha, type AnchorCheck, type Citation, type Claim, type EngineResult } from "./g5-engine";

export interface AskInput {
  question: string;
  scope?: { organization_ids?: string[]; collection_ids?: string[] };
  conversation_id?: string | null;
  agent_id?: string | null;
  bundle_id?: string | null;
  channel?: "web" | "mobile";
}

export interface BundleContext {
  id: string;
  code: string;
  agent_id: string;
  version_id: string;
  version_no: number;
  documentIds: string[];
  pinned: Map<string, string>;
}

export interface ConversationRow { id: string; code: string; member_id: string; agent_id: string | null; bundle_id: string | null; title: string; channel: string; created_at: string; updated_at: string }

export interface AnswerRow {
  id: string;
  code: string;
  conversation_id: string;
  turn: number;
  member_id: string;
  agent_id: string | null;
  question: string;
  scope: Record<string, unknown>;
  status: string;
  text: string;
  claims: Claim[];
  citations: Citation[];
  gaps: string[];
  flags: string[];
  dropped_context: { anchor_id: string; reason: string }[];
  policy_epoch: number;
  model_config: string;
  latency_ms: number;
  cost_estimate_vnd: number;
  cache_hit: boolean;
  created_at: string;
}

export const REVOCATION_NOTE = "Nội dung đã hiển thị hoặc đã được đọc, chụp, sao chép ra ngoài hệ thống trước khi thu hồi thì không thể thu hồi lại; ứng dụng chỉ chặn hiển thị và không đưa vào câu trả lời mới.";

/** Gói đang hoạt động: nguồn + phiên bản ghim theo manifest (KHÔNG chứa nội dung). */
export async function activeBundle(ctx: Ctx, idOrCode: string, opts: { requireActive: boolean }): Promise<BundleContext & { state: string; suspended_reason: string | null }> {
  const b = (await ctx.q<{ id: string; code: string; agent_id: string; state: string; current_version_no: number; suspended_reason: string | null }>("SELECT id, code, agent_id, state, current_version_no, suspended_reason FROM knowledge_bundles WHERE id = $1 OR code = $1", [idOrCode]))[0];
  if (!b) throw new DomainError("NOT_FOUND", "Không có gói tri thức này trong phạm vi");
  if (opts.requireActive && b.state === "suspended") throw new DomainError("REVOKED", `Gói ${b.code} đang tạm chặn: ${b.suspended_reason ?? "nguồn không còn hợp lệ"}`, { context: { bundle_state: b.state } });
  if (opts.requireActive && b.state !== "active") throw new DomainError("GATE_FAILED", `Gói ${b.code} chưa được kích hoạt; chỉ gói đang hoạt động mới phục vụ agent`, { context: { bundle_state: b.state, missing: [{ key: "active", label: "Gói chưa ở trạng thái Đang hoạt động" }] } });
  const v = (await ctx.q<{ id: string; version_no: number; sources: { document_id: string; version_id: string }[] }>("SELECT id, version_no, sources FROM bundle_versions WHERE bundle_id = $1 AND version_no = $2", [b.id, b.current_version_no]))[0];
  if (!v) throw new DomainError("NOT_FOUND", "Gói chưa có phiên bản manifest");
  return { id: b.id, code: b.code, agent_id: b.agent_id, state: b.state, suspended_reason: b.suspended_reason, version_id: v.id, version_no: v.version_no, documentIds: v.sources.map((s) => s.document_id), pinned: new Map(v.sources.map((s) => [s.document_id, s.version_id])) };
}

export interface Prepared {
  input: AskInput;
  conversation: ConversationRow | null;
  principals: Principal[];
  agent: { id: string; name: string } | null;
  bundle: BundleContext | null;
  result: EngineResult;
  dropped: (AnchorCheck & { reason_label: string })[];
  cacheKey: string | null;
  cacheHit: boolean;
  latency_ms: number;
}

export async function loadConversation(ctx: Ctx, id: string): Promise<ConversationRow> {
  const c = (await ctx.q<ConversationRow>("SELECT id, code, member_id, agent_id, bundle_id, title, channel, created_at, updated_at FROM conversations WHERE id = $1 OR code = $1", [id]))[0];
  // Hội thoại là của riêng người hỏi: người khác nhận 404 (không lộ tồn tại)
  if (!c || c.member_id !== ctx.member.id) throw new DomainError("NOT_FOUND", "Không có hội thoại này trong phạm vi của bạn");
  return c;
}

export async function loadAnswers(ctx: Ctx, conversationId: string): Promise<AnswerRow[]> {
  return ctx.q<AnswerRow>("SELECT id, code, conversation_id, turn, member_id, agent_id, question, scope, status, text, claims, citations, gaps, flags, dropped_context, policy_epoch, model_config, latency_ms, cost_estimate_vnd, cache_hit, created_at FROM answers WHERE conversation_id = $1 ORDER BY turn", [conversationId]);
}

/** Chạy luồng hỏi (chỉ đọc). Ghi kết quả bằng persistAnswer trong transaction riêng. */
export async function prepareAnswer(ctx: Ctx, input: AskInput): Promise<Prepared> {
  ctx.require("ai.use");
  const t0 = performance.now();
  const conversation = input.conversation_id ? await loadConversation(ctx, input.conversation_id) : null;
  const bundleRef = conversation?.bundle_id ?? input.bundle_id ?? null;
  const bundle = bundleRef ? await activeBundle(ctx, bundleRef, { requireActive: true }) : null;
  const agentId = conversation?.agent_id ?? bundle?.agent_id ?? input.agent_id ?? null;
  if (bundle && input.agent_id && input.agent_id !== bundle.agent_id) throw new DomainError("VALIDATION_FAILED", "Agent không khớp với gói tri thức", { fieldErrors: { agent_id: "Gói chỉ dùng cho agent đã khai báo trong manifest" } });
  const principals: Principal[] = [ctx.principal];
  let agent: { id: string; name: string } | null = null;
  if (agentId) {
    principals.push(await agentPrincipal(ctx, agentId));
    const a = (await ctx.q<{ id: string; name: string }>("SELECT id, name FROM agents WHERE id = $1", [agentId]))[0];
    agent = a ?? null;
  }
  // Kiểm lại MỌI anchor đã dùng trong hội thoại trước lượt mới (AC03)
  let dropped: (AnchorCheck & { reason_label: string })[] = [];
  let carry: string[] = [];
  if (conversation) {
    const prev = await loadAnswers(ctx, conversation.id);
    const used = [...new Set(prev.flatMap((a) => (a.citations ?? []).map((c) => c.anchor_id)))];
    const checks = await checkAnchors(ctx, principals, used);
    dropped = [...checks.values()].filter((c) => !c.ok).map((c) => ({ ...c, reason_label: ANCHOR_REASON_LABEL[c.reason] }));
    const last = prev[prev.length - 1];
    carry = (last?.citations ?? []).map((c) => c.anchor_id).filter((a) => checks.get(a)?.ok);
  }
  const retrieval = await retrieve(ctx, { question: input.question, purpose: agentId ? "agent" : "answer", principals, documentIds: bundle?.documentIds, pinnedVersions: bundle?.pinned, scope: input.scope });
  // Cache chỉ cho lượt đầu (không có ngữ cảnh mang theo): khoá principal + epoch + version nguồn + câu hỏi + phạm vi
  let cacheKey: string | null = null;
  if (!carry.length) {
    cacheKey = sha(JSON.stringify([principalRef(principals), retrieval.epoch, fold(input.question), input.scope ?? {}, retrieval.versions_hash, bundle?.version_id ?? null, MODEL_CONFIG]));
    const hit = (await ctx.q<{ answer_id: string }>("SELECT answer_id FROM answer_cache WHERE cache_key = $1 AND policy_epoch = $2 AND versions_hash = $3 AND principal = $4 AND expires_at > $5", [cacheKey, retrieval.epoch, retrieval.versions_hash, principalRef(principals), ctx.nowIso()]))[0];
    if (hit) {
      const a = (await ctx.q<AnswerRow>("SELECT id, code, conversation_id, turn, member_id, agent_id, question, scope, status, text, claims, citations, gaps, flags, dropped_context, policy_epoch, model_config, latency_ms, cost_estimate_vnd, cache_hit, created_at FROM answers WHERE id = $1", [hit.answer_id]))[0];
      const checks = a ? await checkAnchors(ctx, principals, a.citations.map((c) => c.anchor_id)) : new Map();
      if (a && [...checks.values()].every((c) => c.ok)) {
        const result: EngineResult = { status: a.status as EngineResult["status"], text: a.text, claims: a.claims, citations: a.citations, gaps: a.gaps, warnings: [], flags: [...a.flags.filter((f) => f !== "demo_seed"), "cache_hit"], conflict: null, blocked_action: null, injected_anchors: [], related_gap: null, out_of_scope_hint: false, retrieval: { versions: retrieval.versions, versions_hash: retrieval.versions_hash, epoch: retrieval.epoch, denied_documents: retrieval.denied_documents, result_count: a.citations.length, candidate_count: retrieval.scored.length } };
        return { input, conversation, principals, agent, bundle, result, dropped, cacheKey, cacheHit: true, latency_ms: Math.round(performance.now() - t0) };
      }
    }
  }
  const [conflicts, gaps] = await Promise.all([loadConflicts(ctx), loadOpenGaps(ctx)]);
  const result = compose({ question: input.question, retrieval, carryAnchors: carry, conflicts, gaps, agentScoped: Boolean(agentId) });
  return { input, conversation, principals, agent, bundle, result, dropped, cacheKey, cacheHit: false, latency_ms: Math.round(performance.now() - t0) };
}

/** Ghi hội thoại + câu trả lời + dấu vết truy hồi + cache + việc cho chủ sở hữu (mâu thuẫn) trong CÙNG transaction. */
export async function persistAnswer(q: Queryable, ctx: Ctx, p: Prepared, extra: { injectedOwners: { member_id: string; code: string }[] }): Promise<{ answer: AnswerRow; conversation: ConversationRow; review_task_id: string | null }> {
  const at = ctx.nowIso();
  let conv = p.conversation;
  if (!conv) {
    const code = await nextCode(q, ctx.tenant.id, "CONV");
    conv = { id: newId("conv"), code, member_id: ctx.member.id, agent_id: p.agent?.id ?? null, bundle_id: p.bundle?.id ?? null, title: p.input.question.slice(0, 160), channel: p.input.channel ?? "web", created_at: at, updated_at: at };
    await q.query("INSERT INTO conversations (id, tenant_id, code, member_id, agent_id, bundle_id, title, channel, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [conv.id, ctx.tenant.id, conv.code, conv.member_id, conv.agent_id, conv.bundle_id, conv.title, conv.channel, at, at]);
  } else {
    await q.query("UPDATE conversations SET updated_at = $2 WHERE id = $1", [conv.id, at]);
  }
  const turn = Number((await q.query<{ n: number }>("SELECT COALESCE(max(turn), 0)::int + 1 AS n FROM answers WHERE conversation_id = $1", [conv.id])).rows[0].n);
  const code = await nextCode(q, ctx.tenant.id, "QA");
  const r = p.result;
  const answer: AnswerRow = {
    id: newId("ans"), code, conversation_id: conv.id, turn, member_id: ctx.member.id, agent_id: p.agent?.id ?? null, question: p.input.question, scope: { ...(p.input.scope ?? {}), ...(p.bundle ? { bundle_id: p.bundle.id, bundle_version_id: p.bundle.version_id } : {}) },
    status: r.status, text: r.text, claims: r.claims, citations: r.citations, gaps: r.gaps, flags: r.flags, dropped_context: p.dropped.map((d) => ({ anchor_id: d.anchor_id, reason: d.reason })),
    policy_epoch: r.retrieval.epoch, model_config: MODEL_CONFIG, latency_ms: p.latency_ms, cost_estimate_vnd: 0, cache_hit: p.cacheHit, created_at: at
  };
  await q.query(
    "INSERT INTO answers (id, tenant_id, code, conversation_id, turn, member_id, agent_id, question, scope, status, text, claims, citations, gaps, flags, dropped_context, policy_epoch, model_config, latency_ms, cost_estimate_vnd, cache_hit, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)",
    [answer.id, ctx.tenant.id, answer.code, answer.conversation_id, answer.turn, answer.member_id, answer.agent_id, answer.question, JSON.stringify(answer.scope), answer.status, answer.text, JSON.stringify(answer.claims), JSON.stringify(answer.citations), JSON.stringify(answer.gaps), answer.flags, JSON.stringify(answer.dropped_context), answer.policy_epoch, answer.model_config, answer.latency_ms, 0, answer.cache_hit, at]
  );
  // Dấu vết truy hồi: không toàn văn câu hỏi, không nội dung nguồn, không secret
  await q.query("INSERT INTO retrieval_traces (id, tenant_id, principal, agent_id, policy_epoch, query_ref, purpose, source_versions, denied_count, result_count, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("rtr"), ctx.tenant.id, principalRef(p.principals), p.agent?.id ?? null, r.retrieval.epoch, sha(fold(p.input.question)), p.agent ? "agent" : "answer", [...new Set(r.citations.map((c) => c.version_id))], r.retrieval.denied_documents, r.citations.length, at]);
  if (p.cacheKey && !p.cacheHit && r.status !== "blocked") {
    await q.query("INSERT INTO answer_cache (cache_key, tenant_id, principal, policy_epoch, versions_hash, answer_id, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (cache_key) DO UPDATE SET answer_id = EXCLUDED.answer_id, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at", [p.cacheKey, ctx.tenant.id, principalRef(p.principals), r.retrieval.epoch, r.retrieval.versions_hash, answer.id, at, new Date(ctx.now().getTime() + 24 * 3600_000).toISOString()]);
  }
  let reviewTaskId: string | null = null;
  // Mâu thuẫn: chuyển chủ sở hữu (một việc review cho mỗi mâu thuẫn, chống lặp theo dedupe_key)
  if (r.conflict) {
    const id = newId("rt");
    const ins = await q.query<{ id: string }>("INSERT INTO review_tasks (id, tenant_id, kind, object_id, title, assignee_member_id, status, due_at, dedupe_key, created_at) VALUES ($1,$2,'conflict',$3,$4,$5,'open',$6,$7,$8) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING RETURNING id", [id, ctx.tenant.id, r.conflict.id, `${r.conflict.code} · ${r.conflict.topic}: AI gặp câu hỏi liên quan, cần chủ sở hữu quyết định`, r.conflict.owner_member_id, new Date(ctx.now().getTime() + 3 * 86_400_000).toISOString(), `conflict:${r.conflict.id}`, at]);
    reviewTaskId = ins.rows[0]?.id ?? (await q.query<{ id: string }>("SELECT id FROM review_tasks WHERE dedupe_key = $1", [`conflict:${r.conflict.id}`])).rows[0]?.id ?? null;
    if (r.conflict.owner_member_id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.conflict.owner_member_id], category: "ai", kind: "conflict.routed", title: `${r.conflict.code}: câu hỏi AI chạm vào mâu thuẫn chưa quyết định`, link: "/feedback", object_type: "knowledge_conflict", object_id: r.conflict.id, actor_member_id: ctx.member.id, dedupe_key: `conflict-routed:${r.conflict.id}`, at });
    await ctx.audit(q, { action: "ai.conflict_routed", object_type: "knowledge_conflict", object_id: r.conflict.id, summary: `${answer.code} chạm mâu thuẫn ${r.conflict.code}; không chọn nguồn mới hơn, chuyển chủ sở hữu`, actor_type: "agent" });
  }
  if (r.blocked_action || r.flags.includes("prompt_injection_in_question")) {
    await ctx.audit(q, { action: "ai.tool_denied", object_type: "answer", object_id: answer.id, summary: `${answer.code}: chặn yêu cầu ${r.blocked_action ?? "vượt quyền"}; không gọi công cụ`, outcome: "denied", actor_type: "agent" });
  }
  if (r.injected_anchors.length) {
    await ctx.audit(q, { action: "ai.injection_flagged", object_type: "answer", object_id: answer.id, summary: `${answer.code}: ${r.injected_anchors.length} đoạn nguồn có câu giống lệnh, xem là dữ liệu và loại khỏi câu trả lời`, actor_type: "agent" });
    for (const o of extra.injectedOwners) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [o.member_id], category: "ai", kind: "source.injection_flagged", title: `${o.code} có đoạn chứa câu giống lệnh cho AI; cần chủ sở hữu kiểm tra nguồn`, link: `/documents/${o.code}`, object_type: "document", object_id: o.code, actor_member_id: ctx.member.id, dedupe_key: `injection:${o.code}`, at });
  }
  await ctx.audit(q, { action: "ai.answer", object_type: "answer", object_id: answer.id, summary: `${answer.code} · ${r.status} · ${r.citations.length} nguồn${p.dropped.length ? ` · loại ${p.dropped.length} nguồn mất quyền khỏi ngữ cảnh` : ""}${p.cacheHit ? " · dùng cache" : ""}`, actor_type: p.agent ? "agent" : "user" });
  return { answer, conversation: conv, review_task_id: reviewTaskId };
}

/** Mở lại câu trả lời: che citation/khẳng định của nguồn đã thu hồi hoặc mất quyền (AC03). */
export function maskAnswer(a: AnswerRow, checks: Map<string, AnchorCheck>) {
  const blockedAnchors = new Set([...checks.values()].filter((c) => !c.ok && c.reason !== "not_current").map((c) => c.anchor_id));
  const citations = (a.citations ?? []).map((c) => {
    const ck = checks.get(c.anchor_id);
    if (!ck || ck.reason === "ok") return { ...c, blocked: false, stale: false, reason: "ok", reason_label: ANCHOR_REASON_LABEL.ok };
    if (ck.reason === "not_current") return { ...c, blocked: false, stale: true, reason: ck.reason, reason_label: ANCHOR_REASON_LABEL.not_current };
    // Che: không trả đoạn dẫn; mất quyền thì không trả cả tiêu đề/mã
    return { document_id: ck.reason === "no_access" ? null : c.document_id, version_id: ck.reason === "no_access" ? null : c.version_id, anchor_id: c.anchor_id, section: ck.reason === "no_access" ? null : c.section, excerpt: null, code: ck.reason === "no_access" ? null : c.code, title: null, version_label: ck.reason === "no_access" ? null : c.version_label, effective_from: null, locator: null, applies_to: null, classification: null, blocked: true, stale: false, reason: ck.reason, reason_label: ANCHOR_REASON_LABEL[ck.reason] };
  });
  const claims = (a.claims ?? []).map((cl) => (cl.anchor_ids.some((x) => blockedAnchors.has(x)) ? { text: "Nội dung đã bị che vì nguồn đã thu hồi hoặc bạn không còn quyền", anchor_ids: cl.anchor_ids, supported: false, support: 0, locator: null, masked: true } : { ...cl, masked: false }));
  const anyBlocked = citations.some((c) => c.blocked);
  const kept = claims.filter((c) => !c.masked).map((c) => c.text);
  const text = anyBlocked ? (kept.length ? `${kept.join(" ")} (Một phần câu trả lời đã bị che vì nguồn không còn được phép xem.)` : "Câu trả lời này đã bị che vì nguồn đã thu hồi hoặc bạn không còn quyền xem.") : a.text;
  return { text, claims, citations, masked: anyBlocked };
}
