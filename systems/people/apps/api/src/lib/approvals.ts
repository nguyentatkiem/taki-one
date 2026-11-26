/**
 * Phê duyệt dùng chung (S10 và các module): approval gắn subject_hash; quyết định một lần (unique theo request, T064);
 * người yêu cầu không tự duyệt (T063); người duyệt = người được giao, có vai trò được giao, hoặc được uỷ quyền còn hiệu lực
 * (kiểm tra lại tại thời điểm quyết định, T008); hết hạn → không dùng (T068); hash lệch → APPROVAL_STALE.
 * Module đăng ký handler theo kind để thực hiện side effect trong cùng transaction (ví dụ ghi sổ phép khi duyệt nghỉ).
 */
import { DomainError, type Permission } from "@taki/contracts";
import { newId } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../context";

export interface ApprovalRow {
  id: string;
  legal_entity_id: string | null;
  kind: string;
  subject_type: string;
  subject_id: string;
  subject_version: number;
  subject_hash: string;
  beneficiary_hash: string | null;
  totals_hash: string | null;
  title: string;
  summary: string | null;
  requested_by: string;
  requested_for_employment_id: string | null;
  assignee_role: string | null;
  assignee_id: string | null;
  stage: string;
  state: string;
  due_at: string | null;
  expires_at: string | null;
  created_at: string;
  version: number;
}

export interface ApprovalDecisionInput {
  decision: "approved" | "rejected";
  reason?: string | null;
  /** Hash mà người duyệt đã xem (bắt buộc với quyết định duyệt). */
  expected_subject_hash?: string | null;
}

export interface ApprovalHandler {
  /** Quyền tối thiểu để quyết định loại này (ngoài việc là người được giao). */
  permission: Permission;
  /** Tính lại hash hiện tại của đối tượng (dữ liệu đổi sau khi gửi duyệt → APPROVAL_STALE). Đọc bằng q trong transaction. */
  currentHash?: (ctx: Ctx, q: Queryable, a: ApprovalRow) => Promise<string | null>;
  /** Kiểm tra trước khi quyết định (blocker, segregation riêng...). Ném DomainError để chặn. */
  validate?: (ctx: Ctx, q: Queryable, a: ApprovalRow, d: ApprovalDecisionInput) => Promise<void>;
  /** Side effect trong cùng transaction sau khi ghi quyết định. */
  apply: (ctx: Ctx, q: Queryable, a: ApprovalRow, d: ApprovalDecisionInput) => Promise<Record<string, unknown> | void>;
}

const HANDLERS = new Map<string, ApprovalHandler>();

export function registerApprovalHandler(kind: string, h: ApprovalHandler) {
  HANDLERS.set(kind, h);
}

export function approvalHandler(kind: string): ApprovalHandler | undefined {
  return HANDLERS.get(kind);
}

export function registeredApprovalKinds(): string[] {
  return [...HANDLERS.keys()].sort();
}

const COLS = "id, legal_entity_id, kind, subject_type, subject_id, subject_version, subject_hash, beneficiary_hash, totals_hash, title, summary, requested_by, requested_for_employment_id, assignee_role, assignee_id, stage, state, due_at, expires_at, created_at, version";

export async function loadApproval(q: Queryable, id: string): Promise<ApprovalRow | null> {
  return (await q.query<ApprovalRow>(`SELECT ${COLS} FROM approval_requests WHERE id = $1`, [id])).rows[0] ?? null;
}

/** Tạo yêu cầu duyệt (trong transaction của module). */
export async function createApproval(ctx: Ctx, q: Queryable, a: { kind: string; subject_type: string; subject_id: string; subject_version?: number; subject_hash: string; beneficiary_hash?: string | null; totals_hash?: string | null; title: string; summary?: string | null; requested_for_employment_id?: string | null; assignee_role?: string | null; assignee_id?: string | null; stage?: string; due_at?: string | null; expires_at?: string | null }): Promise<string> {
  const id = newId("apr");
  const now = ctx.nowIso();
  await q.query(
    `INSERT INTO approval_requests (id, tenant_id, legal_entity_id, kind, subject_type, subject_id, subject_version, subject_hash, beneficiary_hash, totals_hash, title, summary, scope, requested_by, requested_for_employment_id, assignee_role, assignee_id, stage, state, due_at, expires_at, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'pending',$19,$20,$21,$21,1)`,
    [id, ctx.tenant.id, ctx.entity?.id ?? null, a.kind, a.subject_type, a.subject_id, a.subject_version ?? 1, a.subject_hash, a.beneficiary_hash ?? null, a.totals_hash ?? null, a.title, a.summary ?? null, JSON.stringify({ legal_entity_id: ctx.entity?.id ?? null }), ctx.user.id, a.requested_for_employment_id ?? null, a.assignee_role ?? null, a.assignee_id ?? null, a.stage ?? "approve", a.due_at ?? null, a.expires_at ?? null, now]
  );
  return id;
}

/** Vô hiệu các approval đang chờ/đã duyệt của một đối tượng (dữ liệu trọng yếu đổi). */
export async function invalidateApprovals(ctx: Ctx, q: Queryable, subjectType: string, subjectId: string, reason: string): Promise<number> {
  const r = await q.query<{ id: string }>("UPDATE approval_requests SET state = 'invalidated', summary = COALESCE(summary,'') || $3, updated_at = $4, version = version + 1 WHERE subject_type = $1 AND subject_id = $2 AND state IN ('pending','approved') RETURNING id", [subjectType, subjectId, ` [Mất hiệu lực: ${reason}]`, ctx.nowIso()]);
  if (r.rows.length) await ctx.outbox(q, { aggregate_type: subjectType, aggregate_id: subjectId, type: subjectType === "payroll_run" ? "PayrollApprovalInvalidated" : "ApprovalInvalidated", payload: { approval_ids: r.rows.map((x) => x.id), reason } });
  return r.rows.length;
}

/** Người dùng có được quyết định approval này không (giao trực tiếp, vai trò, hoặc uỷ quyền còn hiệu lực). Đọc bằng q. */
export async function canDecide(ctx: Ctx, q: Queryable, a: ApprovalRow): Promise<{ ok: boolean; reason: string | null; delegated_from: string | null }> {
  const h = HANDLERS.get(a.kind);
  if (a.requested_by === ctx.user.id) return { ok: false, reason: "Người gửi yêu cầu không được tự duyệt", delegated_from: null };
  if (a.assignee_id && a.assignee_id === ctx.user.id) return { ok: h ? ctx.has(h.permission) : true, reason: h && !ctx.has(h.permission) ? "Thiếu quyền nghiệp vụ" : null, delegated_from: null };
  if (a.assignee_role && ctx.roles.includes(a.assignee_role) && (!h || ctx.has(h.permission))) {
    // vai trò quản lý: chỉ duyệt khi nhân viên thuộc phạm vi
    if (a.requested_for_employment_id) {
      const vis = await ctx.visibleEmploymentIds();
      if (vis && !vis.includes(a.requested_for_employment_id)) return { ok: false, reason: "Nhân viên ngoài phạm vi được giao", delegated_from: null };
      if (a.requested_for_employment_id === ctx.scope.employment_id) return { ok: false, reason: "Không tự duyệt yêu cầu của chính mình", delegated_from: null };
    }
    return { ok: true, reason: null, delegated_from: null };
  }
  if (a.assignee_id) {
    const now = ctx.nowIso();
    const d = (await q.query<{ delegator_id: string }>("SELECT delegator_id FROM delegations WHERE delegate_id = $1 AND delegator_id = $2 AND status = 'active' AND valid_from <= $3 AND valid_to > $3 AND $4 = ANY(kinds)", [ctx.user.id, a.assignee_id, now, a.kind])).rows[0];
    if (d && h && !ctx.has(h.permission)) return { ok: false, reason: "Người nhận uỷ quyền thiếu quyền nghiệp vụ cho loại phê duyệt này", delegated_from: null };
    if (d) return { ok: true, reason: null, delegated_from: d.delegator_id };
  }
  return { ok: false, reason: "Bạn không phải người được giao duyệt hoặc uỷ quyền đã hết hạn", delegated_from: null };
}

/**
 * Ghi quyết định trong transaction: kiểm tra trạng thái, hạn, người duyệt, hash; unique (request) chống quyết định hai lần;
 * gọi handler module để thực hiện side effect. Trả về approval đã cập nhật và kết quả handler.
 */
export async function decideApproval(ctx: Ctx, q: Queryable, approvalId: string, d: ApprovalDecisionInput): Promise<{ approval: ApprovalRow; result: Record<string, unknown> | void }> {
  const a = await loadApproval(q, approvalId);
  if (!a) throw new DomainError("NOT_FOUND");
  if (a.legal_entity_id && ctx.entity && a.legal_entity_id !== ctx.entity.id) throw new DomainError("NOT_FOUND");
  const h = HANDLERS.get(a.kind);
  if (!h) throw new DomainError("CAPABILITY_UNAVAILABLE", `Chưa có xử lý cho loại phê duyệt ${a.kind}`);
  if (a.state !== "pending") {
    const prior = (await q.query<{ decided_by: string; decision: string }>("SELECT decided_by, decision FROM approval_decisions WHERE request_id = $1", [a.id])).rows[0];
    throw new DomainError("CONFLICT", `Yêu cầu đã ở trạng thái ${a.state}${prior ? " (đã có quyết định trước đó)" : ""}`, { context: { state: a.state } });
  }
  if (a.expires_at && new Date(a.expires_at).getTime() <= ctx.now().getTime()) throw new DomainError("APPROVAL_STALE", "Yêu cầu duyệt đã hết hạn");
  const who = await canDecide(ctx, q, a);
  if (!who.ok) {
    // Audit từ chối phải ghi NGOÀI transaction này (sẽ rollback khi ném lỗi): route bắt lỗi và gọi auditDenied().
    const seg = who.reason?.includes("tự duyệt");
    throw new DomainError(seg ? "SEGREGATION_VIOLATION" : "SCOPE_DENIED", who.reason ?? undefined, { context: { approval_id: a.id, denied: true } });
  }
  if (d.decision === "rejected" && (!d.reason || d.reason.trim().length < 5)) throw new DomainError("VALIDATION_FAILED", "Từ chối cần ghi lý do", { fieldErrors: { reason: "Tối thiểu 5 ký tự" } });
  if (d.decision === "approved") {
    if (!d.expected_subject_hash) throw new DomainError("VALIDATION_FAILED", "Thiếu expected_subject_hash (người duyệt phải xem đúng phiên bản)", { fieldErrors: { expected_subject_hash: "Bắt buộc" } });
    if (d.expected_subject_hash !== a.subject_hash) throw new DomainError("APPROVAL_STALE", "Phiên bản bạn xem khác phiên bản đang chờ duyệt");
    if (h.currentHash) {
      const cur = await h.currentHash(ctx, q, a);
      if (cur !== null && cur !== a.subject_hash) throw new DomainError("APPROVAL_STALE", "Dữ liệu đã thay đổi sau khi gửi duyệt; cần gửi duyệt lại");
    }
  }
  if (h.validate) await h.validate(ctx, q, a, d);
  const ins = await q.query("INSERT INTO approval_decisions (id, tenant_id, request_id, decided_by, decision, reason, subject_hash, delegated_from, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (tenant_id, request_id) DO NOTHING RETURNING id", [newId("apd"), ctx.tenant.id, a.id, ctx.user.id, d.decision, d.reason ?? null, a.subject_hash, who.delegated_from, ctx.nowIso()]);
  if (!ins.rows.length) throw new DomainError("CONFLICT", "Yêu cầu đã có quyết định");
  await q.query("UPDATE approval_requests SET state = $2, updated_at = $3, version = version + 1 WHERE id = $1", [a.id, d.decision, ctx.nowIso()]);
  const result = await h.apply(ctx, q, a, d);
  await ctx.audit(q, { action: `approval.${d.decision}`, object_type: a.subject_type, object_id: a.subject_id, summary: `${d.decision === "approved" ? "Duyệt" : "Từ chối"}: ${a.title}${who.delegated_from ? " (theo uỷ quyền)" : ""}`, reason: d.reason ?? null });
  const updated = (await loadApproval(q, a.id))!;
  return { approval: updated, result };
}

/** Ghi audit từ chối quyết định trong transaction riêng (gọi ngoài ctx.tx, sau khi bắt DomainError từ decideApproval). */
export async function auditDenied(ctx: Ctx, approvalId: string, reason: string) {
  await ctx.tx((q) => ctx.audit(q, { action: "approval.denied", object_type: "approval_request", object_id: approvalId, summary: reason, outcome: "denied" }));
}
