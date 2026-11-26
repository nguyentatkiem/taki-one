/**
 * Phê duyệt dùng chung (đặc tả mục 2, 5, 19; AC06, AC07, AC28; M12, M31, M36, M40).
 * - Chính sách theo loại đối tượng + pháp nhân + khoảng tiền (approval_policies) → vai trò duyệt, cần MFA, cho tự duyệt hay không.
 * - Yêu cầu gắn object_version + content_hash tại lúc gửi; quyết định chỉ hợp lệ khi bản hiện tại còn đúng version/hash
 *   (bản mới đến khi đang xem → APPROVAL_STALE, không duyệt bản cũ từ thông báo).
 * - Người đề nghị KHÔNG tự duyệt (kể cả gọi API trực tiếp) → 403 SEGREGATION_VIOLATION + audit outcome denied.
 * - Quyết định nguyên tử: UPDATE ... WHERE state='pending' AND version=expected (compare-and-swap).
 * - Uỷ quyền có thời hạn, giới hạn tiền, phạm vi pháp nhân; thu hồi có hiệu lực ngay.
 * Nhóm sở hữu đối tượng đăng ký handler: registerApprovalHandler(object_type, {...}).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { D, newId } from "@taki/domain";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx } from "../context";
import { iso, money } from "../http";
import { nextCode } from "./ledger";
import { notify } from "./notify";

export interface ObjectSnapshot {
  version: number;
  content_hash: string;
  amount: string | null;
  legal_entity_id: string;
  order_id: string | null;
  code: string;
  /** Tóm tắt "bản cuối" để người duyệt nhìn đúng nội dung trước khi quyết định. */
  preview: Record<string, unknown>;
}

export interface ApprovalRow {
  id: string;
  code: string;
  object_type: string;
  object_id: string;
  object_code: string | null;
  order_id: string | null;
  object_version: number;
  content_hash: string;
  title: string;
  summary: string | null;
  amount: string | null;
  legal_entity_id: string;
  requested_by: string;
  policy_id: string | null;
  approver_roles: string[];
  require_step_up: boolean;
  state: string;
  version: number;
  dataset: string;
  due_at: string | null;
}

export interface DecisionInfo {
  decision: "approved" | "rejected" | "changes_requested";
  reason: string | null;
  decided_by: string;
  at: string;
  trace_id: string;
  tenant_id: string;
}

export interface ApprovalHandler {
  /** Trạng thái hiện tại của đối tượng (đọc trong transaction quyết định). Ném NOT_FOUND nếu không còn. */
  snapshot(q: Queryable, objectId: string): Promise<ObjectSnapshot>;
  /** Hiệu lực khi duyệt (cùng transaction với quyết định). */
  onApproved(q: Queryable, req: ApprovalRow, d: DecisionInfo): Promise<void>;
  /** Hiệu lực khi từ chối / yêu cầu sửa (trả đối tượng về trạng thái phù hợp). */
  onRejected?(q: Queryable, req: ApprovalRow, d: DecisionInfo): Promise<void>;
  /** Đường dẫn màn chi tiết của đối tượng. */
  link(req: ApprovalRow): string;
  label: string;
}

const HANDLERS = new Map<string, ApprovalHandler>();
export function registerApprovalHandler(objectType: string, h: ApprovalHandler) {
  HANDLERS.set(objectType, h);
}
export function handlerFor(objectType: string): ApprovalHandler {
  const h = HANDLERS.get(objectType);
  if (!h) throw new DomainError("CAPABILITY_UNAVAILABLE", `Chưa có quy trình duyệt cho loại ${objectType}`);
  return h;
}
export function approvalTypes(): { type: string; label: string }[] {
  return [...HANDLERS.entries()].map(([type, h]) => ({ type, label: h.label }));
}

export interface PolicyRow {
  id: string;
  object_type: string;
  legal_entity_id: string | null;
  min_amount: string | null;
  max_amount: string | null;
  approver_roles: string[];
  require_step_up: boolean;
  allow_self: boolean;
  separate_executor: boolean;
  description: string;
}

/** Chính sách áp dụng: đúng loại, pháp nhân (hoặc chung), khoảng tiền (min < amount ≤ max). Chính sách riêng pháp nhân ưu tiên. */
export async function policyFor(q: Queryable, objectType: string, legalEntityId: string, amount: string | null): Promise<PolicyRow> {
  const rows = (await q.query<PolicyRow>("SELECT id, object_type, legal_entity_id, min_amount, max_amount, approver_roles, require_step_up, allow_self, separate_executor, description FROM approval_policies WHERE object_type = $1 AND status = 'active' AND (legal_entity_id IS NULL OR legal_entity_id = $2) ORDER BY legal_entity_id NULLS LAST, min_amount NULLS FIRST", [objectType, legalEntityId])).rows;
  const a = amount === null ? null : D(amount).abs();
  const fit = rows.find((p) => (a === null || ((p.min_amount === null || a.gt(D(money(p.min_amount)!))) && (p.max_amount === null || a.lte(D(money(p.max_amount)!))))));
  if (!fit) throw new DomainError("CAPABILITY_UNAVAILABLE", `Chưa có chính sách phê duyệt cho ${objectType} ở mức tiền này`);
  return fit;
}

/** Thành viên đang hoạt động có vai trò duyệt và phạm vi pháp nhân phù hợp (không gồm người đề nghị). */
export async function approversFor(q: Queryable, roles: string[], legalEntityId: string, exclude: string | null): Promise<string[]> {
  const rows = (await q.query<{ member_id: string }>(
    `SELECT ms.member_id FROM memberships ms JOIN members m ON m.id = ms.member_id
     WHERE ms.status = 'active' AND m.status = 'active' AND ms.roles && $1::text[] AND (m.legal_entity_ids IS NULL OR $2 = ANY(m.legal_entity_ids))`,
    [roles, legalEntityId]
  )).rows;
  return rows.map((r) => r.member_id).filter((m) => m !== exclude);
}

export interface CreateApprovalInput {
  object_type: string;
  object_id: string;
  object_code: string;
  order_id: string | null;
  object_version: number;
  content_hash: string;
  title: string;
  summary?: string | null;
  amount: string | null;
  currency?: string | null;
  legal_entity_id: string;
  dataset?: string;
  due_at?: string | null;
}

/**
 * Tạo yêu cầu duyệt trong transaction của nghiệp vụ gửi duyệt. Trả bản ghi. Một đối tượng/phiên bản chỉ một yêu cầu đang chờ
 * (unique index); yêu cầu chờ của phiên bản cũ phải được đóng bằng `expirePendingFor` trước.
 */
export async function createApprovalRequest(q: Queryable, ctx: Ctx, input: CreateApprovalInput): Promise<ApprovalRow> {
  const policy = await policyFor(q, input.object_type, input.legal_entity_id, input.amount);
  const id = newId("apr");
  const code = await nextCode(q, ctx.tenant.id, input.legal_entity_id, "approval", "AP-");
  const now = ctx.nowIso();
  const due = input.due_at ?? new Date(ctx.now().getTime() + 2 * 86_400_000).toISOString();
  await q.query(
    `INSERT INTO approval_requests (id, tenant_id, legal_entity_id, code, object_type, object_id, object_code, order_id, object_version, content_hash, title, summary, amount, currency, requested_by, policy_id, approver_roles, require_step_up, state, due_at, dataset, created_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'pending',$19,$20,$21,1)`,
    [id, ctx.tenant.id, input.legal_entity_id, code, input.object_type, input.object_id, input.object_code, input.order_id, input.object_version, input.content_hash, input.title, input.summary ?? null, input.amount, input.currency ?? (input.amount ? "VND" : null), ctx.member.id, policy.id, policy.approver_roles, policy.require_step_up, due, input.dataset ?? "LIVE", now]
  );
  const approvers = await approversFor(q, policy.approver_roles, input.legal_entity_id, ctx.member.id);
  await notify(q, { tenant_id: ctx.tenant.id, member_ids: approvers, category: "approval", kind: "approval.requested", title: `${code}: ${input.title}`, link: `/approvals/${id}`, object_type: "approval_request", object_id: id, actor_member_id: ctx.member.id, at: now, priority: "high" });
  await ctx.audit(q, { action: "approval.requested", object_type: input.object_type, object_id: input.object_id, summary: `Gửi duyệt ${code}: ${input.title} (phiên bản ${input.object_version})` });
  await ctx.outbox(q, { aggregate_type: "approval_request", aggregate_id: id, aggregate_version: 1, type: "ApprovalRequested", payload: { approval_id: id, object_type: input.object_type, object_id: input.object_id, object_version: input.object_version } });
  ctx.emit({ to: approvers, type: "approval.updated", data: { id } });
  return (await q.query<ApprovalRow>("SELECT * FROM approval_requests WHERE id = $1", [id])).rows[0];
}

/** Đóng yêu cầu đang chờ của đối tượng khi có phiên bản/nội dung mới (duyệt cũ không gắn lên nội dung mới, AC07). */
export async function expirePendingFor(q: Queryable, ctx: Ctx, objectType: string, objectId: string, reason: string): Promise<number> {
  const rows = (await q.query<{ id: string; version: number; object_version: number; content_hash: string }>("UPDATE approval_requests SET state = 'expired', decided_at = $3, version = version + 1 WHERE object_type = $1 AND object_id = $2 AND state = 'pending' RETURNING id, version, object_version, content_hash", [objectType, objectId, ctx.nowIso()])).rows;
  for (const r of rows) await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, object_version, content_hash, created_at) VALUES ($1,$2,$3,'expired',$4,$5,$6,$7,$8)", [newId("apd"), ctx.tenant.id, r.id, reason, ctx.member.id, r.object_version, r.content_hash, ctx.nowIso()]);
  return rows.length;
}

export interface ActorRight {
  ok: boolean;
  reason: string | null;
  code: "SEGREGATION_VIOLATION" | "SCOPE_DENIED" | "LIMIT_EXCEEDED" | null;
  on_behalf_of: string | null;
  delegation_id: string | null;
}

/** Người dùng hiện tại có được quyết định yêu cầu này không (vai trò/uỷ quyền, pháp nhân, tách người đề nghị). */
export async function actorCanDecide(ctx: Ctx, req: ApprovalRow): Promise<ActorRight> {
  if (req.requested_by === ctx.member.id) return { ok: false, reason: "Người đề nghị không tự duyệt yêu cầu của mình", code: "SEGREGATION_VIOLATION", on_behalf_of: null, delegation_id: null };
  if (!ctx.inLegalEntity(req.legal_entity_id)) return { ok: false, reason: "Yêu cầu thuộc pháp nhân ngoài phạm vi của bạn", code: "LIMIT_EXCEEDED", on_behalf_of: null, delegation_id: null };
  if (ctx.has("approval.decide") && ctx.roles.some((r) => req.approver_roles.includes(r))) return { ok: true, reason: null, code: null, on_behalf_of: null, delegation_id: null };
  // Uỷ quyền còn hiệu lực từ người có vai trò duyệt
  const now = ctx.nowIso();
  const dl = await ctx.q<{ id: string; from_member_id: string; max_amount: string | null; legal_entity_id: string | null }>(
    `SELECT d.id, d.from_member_id, d.max_amount, d.legal_entity_id FROM delegations d JOIN memberships ms ON ms.member_id = d.from_member_id AND ms.status = 'active'
     WHERE d.to_member_id = $1 AND d.status = 'active' AND d.starts_at <= $2 AND d.ends_at > $2 AND $3 = ANY(d.object_types) AND ms.roles && $4::text[]`,
    [ctx.member.id, now, req.object_type, req.approver_roles]
  );
  const ok = dl.find((d) => (!d.legal_entity_id || d.legal_entity_id === req.legal_entity_id) && (!d.max_amount || req.amount === null || D(req.amount).abs().lte(D(money(d.max_amount)!))) && d.from_member_id !== req.requested_by);
  if (ok) return { ok: true, reason: null, code: null, on_behalf_of: ok.from_member_id, delegation_id: ok.id };
  return { ok: false, reason: `Cần vai trò duyệt: ${req.approver_roles.join(", ")} (hoặc uỷ quyền còn hiệu lực trong hạn mức)`, code: "SCOPE_DENIED", on_behalf_of: null, delegation_id: null };
}

export async function loadApproval(ctx: Ctx, id: string): Promise<ApprovalRow> {
  const r = (await ctx.q<ApprovalRow>("SELECT * FROM approval_requests WHERE id = $1 OR code = $1", [id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  return { ...r, amount: money(r.amount), due_at: iso(r.due_at) };
}

/**
 * Quyết định. Kiểm tra (theo thứ tự): còn chờ, quyền người duyệt (tách người đề nghị — có audit denied), MFA nếu chính sách yêu cầu,
 * version/hash hiện tại của đối tượng khớp yêu cầu, rồi compare-and-swap trạng thái + áp hiệu lực trong cùng transaction.
 */
export async function decideApproval(ctx: Ctx, id: string, body: { decision: "approved" | "rejected" | "changes_requested"; reason?: string | null; expected_version: number; content_hash: string }): Promise<ApprovalRow> {
  const req = await loadApproval(ctx, id);
  if (req.state !== "pending") throw new DomainError("ALREADY_DECIDED", `Yêu cầu ${req.code} đã ở trạng thái ${req.state}`);
  const right = await actorCanDecide(ctx, req);
  if (!right.ok) {
    await ctx.tx((q) => ctx.audit(q, { action: "approval.decide_denied", object_type: "approval_request", object_id: req.id, summary: `Từ chối quyền quyết định ${req.code}: ${right.reason}`, outcome: "denied" }));
    throw new DomainError(right.code ?? "SCOPE_DENIED", right.reason ?? undefined);
  }
  if (body.decision !== "approved" && !(body.reason ?? "").trim()) throw new DomainError("VALIDATION_FAILED", "Từ chối hoặc yêu cầu sửa cần ghi lý do", { fieldErrors: { reason: "Bắt buộc" } });
  const stepUpAt = req.require_step_up && body.decision === "approved" ? ctx.requireStepUp() : null;
  if (body.content_hash !== req.content_hash) throw new DomainError("APPROVAL_STALE", "Bạn đang xem bản khác với bản đã gửi duyệt. Mở lại đúng bản trước khi quyết định.");
  const h = handlerFor(req.object_type);
  const now = ctx.nowIso();
  const out = await ctx.tx(async (q) => {
    const snap = await h.snapshot(q, req.object_id);
    if (snap.version !== req.object_version || snap.content_hash !== req.content_hash) {
      await q.query("UPDATE approval_requests SET state = 'expired', decided_at = $2, version = version + 1 WHERE id = $1 AND state = 'pending'", [req.id, now]);
      await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, object_version, content_hash, created_at) VALUES ($1,$2,$3,'expired',$4,$5,$6,$7,$8)", [newId("apd"), ctx.tenant.id, req.id, "Đối tượng đã có phiên bản/nội dung mới", ctx.member.id, req.object_version, req.content_hash, now]);
      return { stale: true as const };
    }
    const upd = await q.query("UPDATE approval_requests SET state = $3, decided_by = $4, decided_at = $5, version = version + 1 WHERE id = $1 AND state = 'pending' AND version = $2 RETURNING id", [req.id, body.expected_version, body.decision, ctx.member.id, now]);
    if (!upd.rows.length) {
      const cur = (await q.query<{ state: string; version: number }>("SELECT state, version FROM approval_requests WHERE id = $1", [req.id])).rows[0];
      if (cur?.state !== "pending") throw new DomainError("ALREADY_DECIDED");
      throw new DomainError("VERSION_CONFLICT", "Yêu cầu duyệt đã thay đổi; tải lại", { currentVersion: cur.version });
    }
    await q.query("INSERT INTO approval_decisions (id, tenant_id, approval_id, decision, reason, decided_by, on_behalf_of, delegation_id, object_version, content_hash, step_up_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [newId("apd"), ctx.tenant.id, req.id, body.decision, body.reason ?? null, ctx.member.id, right.on_behalf_of, right.delegation_id, req.object_version, req.content_hash, stepUpAt, now]);
    const info: DecisionInfo = { decision: body.decision, reason: body.reason ?? null, decided_by: ctx.member.id, at: now, trace_id: ctx.traceId, tenant_id: ctx.tenant.id };
    if (body.decision === "approved") await h.onApproved(q, req, info);
    else await h.onRejected?.(q, req, info);
    await ctx.audit(q, { action: `approval.${body.decision}`, object_type: req.object_type, object_id: req.object_id, summary: `${req.code} ${body.decision === "approved" ? "được duyệt" : body.decision === "rejected" ? "bị từ chối" : "cần sửa"} (phiên bản ${req.object_version}, hash khớp)${right.on_behalf_of ? " theo uỷ quyền" : ""}`, reason: body.reason ?? null, after: { state: body.decision, amount: req.amount } });
    await ctx.outbox(q, { aggregate_type: "approval_request", aggregate_id: req.id, aggregate_version: req.version + 1, type: "ApprovalDecided", payload: { approval_id: req.id, decision: body.decision, object_type: req.object_type, object_id: req.object_id } });
    await notify(q, { tenant_id: ctx.tenant.id, member_ids: [req.requested_by], category: "approval", kind: "approval.decided", title: `${req.code} ${body.decision === "approved" ? "đã được duyệt" : body.decision === "rejected" ? "bị từ chối" : "cần chỉnh sửa"}`, link: h.link(req), object_type: "approval_request", object_id: req.id, actor_member_id: ctx.member.id, at: now });
    return { stale: false as const };
  });
  if (out.stale) throw new DomainError("APPROVAL_STALE", "Đối tượng đã có phiên bản mới sau khi gửi duyệt; yêu cầu cũ đã hết hiệu lực");
  ctx.emit({ to: "tenant", type: "approval.updated", data: { id: req.id } });
  return loadApproval(ctx, req.id);
}

/** Ghi hiệu lực phê duyệt từ consumer/job (không có ctx). */
export async function auditSystem(q: Queryable, tenantId: string, a: { action: string; object_type: string; object_id: string; summary: string; at: string; trace_id: string }) {
  await writeAudit(q, { tenant_id: tenantId, actor_id: "system", actor_name: "Hệ thống", actor_type: "system", ...a });
}
export { writeOutbox };
