/**
 * PHÊ DUYỆT gắn đúng nội dung (hash + revision) với tách người lập và người duyệt (đặc tả mục 2, 9, 10; AC05, AC33, AC34).
 * - createApproval: chốt content_hash tại thời điểm gửi duyệt; một yêu cầu pending mỗi đối tượng.
 * - decideApproval: người duyệt ≠ người lập (SEGREGATION_VIOLATION), có vai trò duyệt theo approval_policies, step-up khi policy yêu cầu,
 *   hash client gửi phải bằng hash HIỆN TẠI của đối tượng (handler.current) → khác: APPROVAL_STALE (không duyệt bản cũ).
 * - markStale: dữ liệu trọng yếu đổi (net, tài khoản, dòng chi...) → approval pending/approved chưa thực thi mất hiệu lực.
 * - Quyết định cần online và đúng hash; không xếp hàng duyệt offline.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import type { Ctx } from "../context";
import { nextCode } from "./codes";

export interface ApprovalRow {
  id: string;
  code: string;
  object_type: string;
  object_id: string;
  content_hash: string;
  revision: number;
  title: string;
  summary: string | null;
  maker_member_id: string;
  state: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  created_at: string;
  version: number;
}

export interface ApprovalHandler {
  label: string;
  /** Hash + revision HIỆN TẠI của đối tượng; null = đối tượng không còn. */
  current(q: Queryable, a: ApprovalRow): Promise<{ hash: string; revision: number } | null>;
  /** Kiểm tra bổ sung (gọi NGOÀI transaction). */
  authorize?(ctx: Ctx, a: ApprovalRow): Promise<void>;
  onApproved(q: Queryable, ctx: Ctx, a: ApprovalRow): Promise<void>;
  onRejected?(q: Queryable, ctx: Ctx, a: ApprovalRow): Promise<void>;
  link(a: ApprovalRow): string;
}

const HANDLERS = new Map<string, ApprovalHandler>();
export function registerApprovalHandler(objectType: string, h: ApprovalHandler) {
  HANDLERS.set(objectType, h);
}
export function approvalHandler(objectType: string): ApprovalHandler | undefined {
  return HANDLERS.get(objectType);
}

export async function policyFor(q: Queryable, objectType: string): Promise<{ require_separate_maker: boolean; approver_roles: string[]; require_step_up: boolean; sensitive_only: boolean; description: string } | null> {
  const r = await q.query<{ require_separate_maker: boolean; approver_roles: string[]; require_step_up: boolean; sensitive_only: boolean; description: string }>("SELECT require_separate_maker, approver_roles, require_step_up, sensitive_only, description FROM approval_policies WHERE object_type = $1", [objectType]);
  return r.rows[0] ?? null;
}

/** Tạo yêu cầu duyệt (trong transaction). Trùng pending → trả bản đang có nếu cùng hash, khác hash → đánh stale bản cũ rồi tạo mới. */
export async function createApproval(q: Queryable, ctx: Ctx, a: { object_type: string; object_id: string; content_hash: string; revision: number; title: string; summary?: string | null }): Promise<ApprovalRow> {
  const pending = (await q.query<ApprovalRow>("SELECT * FROM approvals WHERE object_type = $1 AND object_id = $2 AND state = 'pending'", [a.object_type, a.object_id])).rows[0];
  if (pending && pending.content_hash === a.content_hash) return pending;
  if (pending) await q.query("UPDATE approvals SET state = 'stale', decision_reason = $2, version = version + 1 WHERE id = $1", [pending.id, "Nội dung đã thay đổi trước khi duyệt"]);
  const id = newId("apr");
  const code = await nextCode(q, ctx.tenant.id, "APR");
  await q.query("INSERT INTO approvals (id, tenant_id, code, object_type, object_id, content_hash, revision, title, summary, maker_member_id, state, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11)", [id, ctx.tenant.id, code, a.object_type, a.object_id, a.content_hash, a.revision, a.title, a.summary ?? null, ctx.member.id, ctx.nowIso()]);
  await ctx.audit(q, { action: "approval.requested", object_type: a.object_type, object_id: a.object_id, summary: `Gửi duyệt ${a.title} (${code})`, after: { hash: a.content_hash, revision: a.revision } });
  return (await q.query<ApprovalRow>("SELECT * FROM approvals WHERE id = $1", [id])).rows[0];
}

/** Đánh dấu stale mọi approval pending/approved chưa thực thi của đối tượng (dữ liệu trọng yếu đã đổi). */
export async function markStale(q: Queryable, ctx: Ctx | null, objectType: string, objectId: string, reason: string): Promise<number> {
  const r = await q.query<{ id: string }>("UPDATE approvals SET state = 'stale', decision_reason = $3, version = version + 1 WHERE object_type = $1 AND object_id = $2 AND state IN ('pending','approved') RETURNING id", [objectType, objectId, reason]);
  if (ctx && r.rows.length) await ctx.audit(q, { action: "approval.stale", object_type: objectType, object_id: objectId, summary: `Phê duyệt hết hiệu lực: ${reason}` });
  return r.rows.length;
}

export async function loadApproval(ctx: Ctx, id: string): Promise<ApprovalRow> {
  const a = (await ctx.q<ApprovalRow>("SELECT * FROM approvals WHERE id = $1 OR code = $1", [id]))[0];
  if (!a) throw new DomainError("NOT_FOUND");
  return a;
}

/**
 * Quyết định duyệt. Kiểm (ngoài tx): vai trò duyệt, tách maker/checker, step-up; (trong tx): trạng thái pending, hash hiện tại.
 */
export async function decideApproval(ctx: Ctx, idOrCode: string, d: { decision: "approve" | "reject"; expected_hash: string; reason: string }): Promise<ApprovalRow> {
  const a = await loadApproval(ctx, idOrCode);
  const h = HANDLERS.get(a.object_type);
  if (!h) throw new DomainError("CONFLICT", "Chưa có bộ xử lý duyệt cho loại đối tượng này");
  const pol = await ctx.q<{ require_separate_maker: boolean; approver_roles: string[]; require_step_up: boolean }>("SELECT require_separate_maker, approver_roles, require_step_up FROM approval_policies WHERE object_type = $1", [a.object_type]);
  const policy = pol[0] ?? { require_separate_maker: true, approver_roles: [], require_step_up: false };
  if (!ctx.roles.some((r) => policy.approver_roles.includes(r))) throw new DomainError("SCOPE_DENIED", "Bạn không thuộc vai trò được duyệt loại yêu cầu này");
  if (policy.require_separate_maker && a.maker_member_id === ctx.member.id) {
    await ctx.tx((q) => ctx.audit(q, { action: "approval.self_denied", object_type: a.object_type, object_id: a.object_id, summary: "Người lập tự duyệt bị chặn", outcome: "denied" }));
    throw new DomainError("SEGREGATION_VIOLATION");
  }
  if (policy.require_step_up) ctx.requireStepUp();
  if (h.authorize) await h.authorize(ctx, a);
  return ctx.tx(async (q) => {
    const cur = (await q.query<ApprovalRow>("SELECT * FROM approvals WHERE id = $1", [a.id])).rows[0];
    if (cur.state !== "pending") throw new DomainError(cur.state === "stale" ? "APPROVAL_STALE" : "ALREADY_DECIDED");
    const now = await h.current(q, cur);
    if (!now || now.hash !== cur.content_hash) {
      await q.query("UPDATE approvals SET state = 'stale', decision_reason = 'Nội dung đã đổi sau khi gửi duyệt', version = version + 1 WHERE id = $1", [cur.id]);
      throw new DomainError("APPROVAL_STALE");
    }
    if (d.expected_hash !== cur.content_hash) throw new DomainError("APPROVAL_STALE", "Bạn đang xem phiên bản khác với bản gửi duyệt. Tải lại trước khi quyết định.");
    const state = d.decision === "approve" ? "approved" : "rejected";
    await q.query("UPDATE approvals SET state = $2, decided_by = $3, decided_at = $4, decision_reason = $5, version = version + 1 WHERE id = $1", [cur.id, state, ctx.member.id, ctx.nowIso(), d.reason]);
    await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, content_hash, actor_id, reason, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("apd"), ctx.tenant.id, cur.id, d.decision, cur.content_hash, ctx.member.id, d.reason, ctx.nowIso()]);
    const after = (await q.query<ApprovalRow>("SELECT * FROM approvals WHERE id = $1", [cur.id])).rows[0];
    if (state === "approved") await h.onApproved(q, ctx, after);
    else await h.onRejected?.(q, ctx, after);
    await ctx.audit(q, { action: `approval.${state}`, object_type: cur.object_type, object_id: cur.object_id, summary: `${state === "approved" ? "Duyệt" : "Từ chối"} ${cur.title}`, reason: d.reason, after: { hash: cur.content_hash } });
    return after;
  });
}
