/**
 * Phê duyệt gắn ĐÚNG phiên bản + hash (đặc tả mục 5; AC13, AC14, AC37).
 * - Duyệt tham chiếu version_id + content_hash; nội dung đổi → lượt duyệt cũ chuyển "stale", quyết định trên hash cũ bị từ chối 409.
 * - Chính sách theo loại tài liệu (approval_policies): tách tác giả, vai trò duyệt, xác thực lại. Kiểm ở MÁY CHỦ.
 * - Người duyệt phải nằm trong danh sách duyệt của yêu cầu và có grant review trên tài liệu, hoặc có uỷ quyền còn hạn đúng phạm vi.
 * - Quyết định không bao giờ được xếp hàng offline: client gửi version_hash đang xem; khác hash hiện tại → yêu cầu tải lại.
 * Các loại đối tượng khác (gói agent, chuyển version lượt chạy, ngoại lệ DNA/SOP...) đăng ký handler riêng.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import type { Ctx } from "../context";
import { requireDocument } from "./access";
import { enqueueIndexBuild, nextCode } from "./serving";

export interface ApprovalRow {
  id: string;
  code: string;
  object_type: string;
  object_id: string;
  version_id: string | null;
  content_hash: string;
  revision: number;
  title: string;
  summary: string | null;
  requested_by: string;
  author_member_id: string | null;
  reviewers: string[];
  policy_id: string | null;
  policy_version: number;
  require_separate_author: boolean;
  state: string;
  due_at: string | null;
  decided_at: string | null;
  decided_by: string | null;
  decision_reason: string | null;
  created_at: string;
  version: number;
}

export interface ApprovalHandler {
  label: string;
  /** Hash + revision HIỆN TẠI của đối tượng (để phát hiện stale). null = đối tượng không còn. */
  current(q: Queryable, a: ApprovalRow): Promise<{ hash: string; revision: number } | null>;
  /** Kiểm quyền riêng của người duyệt với đối tượng (ngoài danh sách reviewers). Gọi ngoài transaction. */
  authorize?(ctx: Ctx, a: ApprovalRow): Promise<void>;
  onApproved(q: Queryable, ctx: Ctx, a: ApprovalRow): Promise<void>;
  onRejected?(q: Queryable, ctx: Ctx, a: ApprovalRow, decision: "reject" | "request_changes"): Promise<void>;
  link(a: ApprovalRow): string;
}

const HANDLERS = new Map<string, ApprovalHandler>();
export function registerApprovalHandler(objectType: string, h: ApprovalHandler) {
  HANDLERS.set(objectType, h);
}
export function approvalHandler(objectType: string): ApprovalHandler | undefined {
  return HANDLERS.get(objectType);
}

/** Kiểm tra trước khi gửi duyệt theo loại tài liệu (vd. SOP: đồ thị hợp lệ, AC23). Ném DomainError nếu chưa đạt. */
export type SubmitGuard = (ctx: Ctx, args: { document_id: string; version_id: string; content: string }) => Promise<void>;
const SUBMIT_GUARDS = new Map<string, SubmitGuard[]>();
export function registerSubmitGuard(docType: string, g: SubmitGuard) {
  SUBMIT_GUARDS.set(docType, [...(SUBMIT_GUARDS.get(docType) ?? []), g]);
}
export async function runSubmitGuards(ctx: Ctx, docType: string, args: { document_id: string; version_id: string; content: string }) {
  for (const g of SUBMIT_GUARDS.get(docType) ?? []) await g(ctx, args);
}

export const APPROVAL_COLUMNS = "a.id, a.code, a.object_type, a.object_id, a.version_id, a.content_hash, a.revision, a.title, a.summary, a.requested_by, a.author_member_id, a.reviewers, a.policy_id, a.policy_version, a.require_separate_author, a.state, a.due_at, a.decided_at, a.decided_by, a.decision_reason, a.created_at, a.version";

export async function policyFor(q: Queryable, docType: string): Promise<{ id: string; require_separate_author: boolean; reviewer_roles: string[]; require_step_up: boolean; policy_version: number; material_change_requires_reread: boolean } | null> {
  return (await q.query<any>("SELECT id, require_separate_author, reviewer_roles, require_step_up, policy_version, material_change_requires_reread FROM approval_policies WHERE document_type = $1", [docType])).rows[0] ?? null;
}

/** Tạo yêu cầu duyệt (trong transaction của lệnh gửi duyệt). */
export async function createApproval(q: Queryable, ctx: Ctx, a: { object_type: string; object_id: string; version_id?: string | null; content_hash: string; revision?: number; title: string; summary?: string | null; reviewers: string[]; author_member_id?: string | null; policy?: { id: string; require_separate_author: boolean; policy_version: number } | null; due_at?: string | null }): Promise<{ id: string; code: string }> {
  const id = newId("apr");
  const code = await nextCode(q, ctx.tenant.id, "APR");
  await q.query(
    "INSERT INTO approvals (id, tenant_id, code, object_type, object_id, version_id, content_hash, revision, title, summary, requested_by, author_member_id, reviewers, policy_id, policy_version, require_separate_author, state, due_at, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'pending',$17,$18,1)",
    [id, ctx.tenant.id, code, a.object_type, a.object_id, a.version_id ?? null, a.content_hash, a.revision ?? 1, a.title, a.summary ?? null, ctx.member.id, a.author_member_id ?? ctx.member.id, a.reviewers, a.policy?.id ?? null, a.policy?.policy_version ?? 1, a.policy?.require_separate_author ?? true, a.due_at ?? null, ctx.nowIso()]
  );
  return { id, code };
}

/** Nội dung đã đổi: mọi lượt duyệt đang chờ (hoặc đã duyệt nhưng chưa phát hành) của đối tượng chuyển stale (AC13). */
export async function markStale(q: Queryable, ctx: Ctx, objectType: string, objectId: string, reason: string): Promise<number> {
  const rows = (await q.query<{ id: string; content_hash: string; policy_version: number }>("UPDATE approvals SET state = 'stale', version = version + 1 WHERE object_type = $1 AND object_id = $2 AND state IN ('pending','approved') RETURNING id, content_hash, policy_version", [objectType, objectId])).rows;
  for (const r of rows) await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, version_hash, policy_version, outcome, created_at) VALUES ($1,$2,$3,'stale',$4,$5,$6,$7,'applied',$8)", [newId("apd"), ctx.tenant.id, r.id, reason, ctx.member.id, r.content_hash, r.policy_version, ctx.nowIso()]);
  return rows.length;
}

async function activeDelegation(ctx: Ctx, fromIds: string[], docType: string | null, spaceId: string | null): Promise<{ id: string; from_member_id: string } | null> {
  const rows = await ctx.q<{ id: string; from_member_id: string; document_types: string[] | null; space_ids: string[] | null }>("SELECT id, from_member_id, document_types, space_ids FROM delegations WHERE to_member_id = $1 AND status = 'active' AND 'review' = ANY(actions) AND starts_at <= $2 AND ends_at > $2 AND from_member_id = ANY($3)", [ctx.member.id, ctx.nowIso(), fromIds]);
  return rows.find((d) => (!d.document_types?.length || (docType && d.document_types.includes(docType))) && (!d.space_ids?.length || (spaceId && d.space_ids.includes(spaceId)))) ?? null;
}

export async function loadApproval(ctx: Ctx, id: string): Promise<ApprovalRow> {
  const a = (await ctx.q<ApprovalRow>(`SELECT ${APPROVAL_COLUMNS} FROM approvals a WHERE a.id = $1 OR a.code = $1`, [id]))[0];
  if (!a) throw new DomainError("NOT_FOUND");
  return a;
}

/** Người hiện tại có được thấy yêu cầu duyệt này không (người gửi, người duyệt, người được uỷ quyền, có quyền đọc đối tượng). */
export async function canSeeApproval(ctx: Ctx, a: ApprovalRow): Promise<boolean> {
  if (a.requested_by === ctx.member.id || a.reviewers.includes(ctx.member.id) || a.author_member_id === ctx.member.id) return true;
  if (ctx.has("audit.read")) return true;
  return Boolean(await activeDelegation(ctx, a.reviewers, null, null));
}

/**
 * Quyết định duyệt (POST /approvals/:id/decide). Thứ tự: quyền → tách tác giả → hash đang xem → hash hiện tại → áp hiệu lực.
 * Từ chối theo policy cũng được ghi audit (outcome denied).
 */
export async function decideApproval(ctx: Ctx, id: string, body: { decision: "approve" | "reject" | "request_changes"; version_hash: string; reason: string }): Promise<{ approval: ApprovalRow; state: string }> {
  ctx.require("approval.decide");
  const a = await loadApproval(ctx, id);
  const h = HANDLERS.get(a.object_type);
  if (!h) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa có xử lý duyệt cho loại đối tượng này");
  if (a.state === "stale") throw new DomainError("APPROVAL_STALE", "Lượt duyệt đã hết hiệu lực vì nội dung đã đổi; mở bản mới để xem lại", { context: { state: a.state } });
  if (a.state !== "pending") throw new DomainError("ALREADY_DECIDED", undefined, { context: { state: a.state } });
  // Tách tác giả (AC14) — kiểm ở máy chủ, kể cả khi gọi thẳng API
  if (a.require_separate_author && a.author_member_id === ctx.member.id) {
    await ctx.tx(async (q) => {
      await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, version_hash, policy_version, outcome, created_at) VALUES ($1,$2,$3,'denied',$4,$5,$6,$7,'rejected_policy',$8)", [newId("apd"), ctx.tenant.id, a.id, "Tác giả không tự duyệt theo chính sách", ctx.member.id, body.version_hash, a.policy_version, ctx.nowIso()]);
      await ctx.audit(q, { action: "approval.self_approve_denied", object_type: "approval", object_id: a.id, summary: `Từ chối tự duyệt ${a.code}`, outcome: "denied" });
    });
    throw new DomainError("SEGREGATION_VIOLATION");
  }
  // Người duyệt: trong danh sách hoặc được uỷ quyền còn hạn đúng phạm vi
  let delegation: { id: string; from_member_id: string } | null = null;
  let docType: string | null = null;
  let spaceId: string | null = null;
  if (a.object_type === "document_version" && a.version_id) {
    const v = (await ctx.q<{ document_id: string }>("SELECT document_id FROM document_versions WHERE id = $1", [a.version_id]))[0];
    if (!v) throw new DomainError("NOT_FOUND");
    const d = await requireDocument(ctx, v.document_id, "read");
    docType = d.type;
    spaceId = d.space_id;
  }
  if (!a.reviewers.includes(ctx.member.id)) {
    delegation = await activeDelegation(ctx, a.reviewers, docType, spaceId);
    if (!delegation) throw new DomainError("SCOPE_DENIED", "Bạn không nằm trong danh sách người duyệt của yêu cầu này và không có uỷ quyền còn hạn");
  }
  if (h.authorize && !delegation) await h.authorize(ctx, a);
  const policy = docType ? await policyFor({ query: async (s, p) => ({ rows: await ctx.q(s, p) }) }, docType) : null;
  if (policy?.require_step_up) ctx.requireStepUp();
  // Hash đang xem phải đúng hash của yêu cầu (AC13, AC37)
  if (body.version_hash !== a.content_hash) {
    await ctx.tx((q) => q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, version_hash, policy_version, outcome, created_at) VALUES ($1,$2,$3,'denied',$4,$5,$6,$7,'rejected_stale',$8)", [newId("apd"), ctx.tenant.id, a.id, "Hash đang xem khác hash của yêu cầu duyệt", ctx.member.id, body.version_hash, a.policy_version, ctx.nowIso()]));
    throw new DomainError("APPROVAL_STALE", "Bạn đang xem một bản khác bản được gửi duyệt. Tải lại bản hiện tại trước khi quyết định", { context: { expected_hash: a.content_hash } });
  }
  return ctx.tx(async (q) => {
    const locked = (await q.query<ApprovalRow>(`SELECT ${APPROVAL_COLUMNS} FROM approvals a WHERE a.id = $1 FOR UPDATE`, [a.id])).rows[0];
    if (locked.state !== "pending") throw new DomainError(locked.state === "stale" ? "APPROVAL_STALE" : "ALREADY_DECIDED");
    const cur = await h.current(q, locked);
    if (!cur || cur.hash !== locked.content_hash) {
      await q.query("UPDATE approvals SET state = 'stale', version = version + 1 WHERE id = $1", [a.id]);
      await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, version_hash, policy_version, outcome, created_at) VALUES ($1,$2,$3,'stale',$4,$5,$6,$7,'rejected_stale',$8)", [newId("apd"), ctx.tenant.id, a.id, "Nội dung đã đổi sau khi gửi duyệt", ctx.member.id, body.version_hash, a.policy_version, ctx.nowIso()]);
      return { approval: { ...locked, state: "stale" }, state: "stale" };
    }
    const state = body.decision === "approve" ? "approved" : body.decision === "reject" ? "rejected" : "changes_requested";
    await q.query("UPDATE approvals SET state = $2, decided_at = $3, decided_by = $4, decision_reason = $5, version = version + 1 WHERE id = $1", [a.id, state, ctx.nowIso(), ctx.member.id, body.reason]);
    await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, on_behalf_of, delegation_id, version_hash, policy_version, outcome, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'applied',$11)", [newId("apd"), ctx.tenant.id, a.id, body.decision, body.reason, ctx.member.id, delegation?.from_member_id ?? null, delegation?.id ?? null, body.version_hash, a.policy_version, ctx.nowIso()]);
    const updated = { ...locked, state, decided_by: ctx.member.id, decided_at: ctx.nowIso(), decision_reason: body.reason };
    if (state === "approved") await h.onApproved(q, ctx, updated);
    else await h.onRejected?.(q, ctx, updated, body.decision as "reject" | "request_changes");
    await ctx.audit(q, { action: `approval.${body.decision}`, object_type: "approval", object_id: a.id, summary: `${a.code} ${state} · ${a.title}`, reason: body.reason, after: { state, hash: a.content_hash } });
    if (state === "approved" && a.object_type === "document_version") await ctx.outbox(q, { aggregate_type: "document_version", aggregate_id: a.object_id, type: "VersionApproved", payload: { version_id: a.object_id, content_hash: a.content_hash, approval_id: a.id } });
    return { approval: updated, state };
  }).then((r) => {
    if (r.state === "stale") throw new DomainError("APPROVAL_STALE", "Nội dung đã đổi sau khi gửi duyệt; lượt duyệt cũ hết hiệu lực. Xem lại bản mới", { context: { state: "stale" } });
    ctx.emit({ to: [...new Set([a.requested_by, ...a.reviewers])], type: "approval.updated", data: { id: a.id } });
    return r;
  });
}

// ------------------------------------------------------------------ handler mặc định: phiên bản tài liệu

registerApprovalHandler("document_version", {
  label: "Phiên bản tài liệu",
  async current(q, a) {
    const v = (await q.query<{ content_hash: string; revision: number; content_state: string }>("SELECT content_hash, revision, content_state FROM document_versions WHERE id = $1", [a.object_id])).rows[0];
    if (!v || v.content_state !== "in_review") return v ? { hash: `${v.content_hash}#${v.content_state}`, revision: v.revision } : null;
    return { hash: v.content_hash, revision: v.revision };
  },
  async authorize(ctx, a) {
    const v = (await ctx.q<{ document_id: string }>("SELECT document_id FROM document_versions WHERE id = $1", [a.object_id]))[0];
    if (!v) throw new DomainError("NOT_FOUND");
    await requireDocument(ctx, v.document_id, "review");
  },
  async onApproved(q, ctx, a) {
    await q.query("UPDATE document_versions SET content_state = 'approved', approved_at = $2, updated_at = $2 WHERE id = $1 AND content_state = 'in_review'", [a.object_id, ctx.nowIso()]);
    // Dựng chỉ mục sẵn (chưa phục vụ): đã duyệt KHÔNG đồng nghĩa có hiệu lực, có hiệu lực KHÔNG đồng nghĩa AI sẵn sàng
    await enqueueIndexBuild(q, ctx.tenant.id, a.object_id, ctx.nowIso(), ctx.traceId);
  },
  async onRejected(q, ctx, a, decision) {
    await q.query("UPDATE document_versions SET content_state = $2, updated_at = $3 WHERE id = $1 AND content_state = 'in_review'", [a.object_id, decision === "reject" ? "rejected" : "draft", ctx.nowIso()]);
  },
  link: (a) => `/approvals?open=${a.id}`
});
