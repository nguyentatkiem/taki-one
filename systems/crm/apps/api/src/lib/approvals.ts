/**
 * Phê duyệt dùng chung (đặc tả mục 11, M21, AC10-AC12). Yêu cầu gắn object + entity_version + content_hash.
 * - Người đề nghị (và người soạn đối tượng) KHÔNG tự duyệt ngoại lệ của mình (SEGREGATION_VIOLATION), kể cả gọi API trực tiếp.
 * - Hai quyết định đồng thời: cập nhật có điều kiện (status='pending' AND version=expected) → chỉ quyết định đầu tiên hợp lệ.
 * - Đối tượng đổi phiên bản/nội dung → yêu cầu cũ invalidated; nút duyệt trên bản cũ không có tác dụng (APPROVAL_STALE).
 * Nhóm sở hữu đối tượng đăng ký handler: G5 'quote_version', 'price_change'; G3 'won_evidence', 'pipeline_config'; G4 'sequence'; G7 'agent'.
 * Route quyết định chung POST /api/v1/approvals/:id/decide do G5 làm, gọi handler theo object_type.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { newId } from "@taki/domain";
import { writeOutbox } from "@taki/runtime";

export interface ApprovalRow { id: string; tenant_id: string; object_type: string; object_id: string; quote_id: string | null; opportunity_id: string | null; entity_version: number; content_hash: string | null; tier: string; title: string; requested_by: string; approver_member_ids: string[]; approver_role: string | null; status: string; version: number }

export interface ApprovalHandler {
  /** Kiểm tra đối tượng còn đúng phiên bản/hash của yêu cầu (lệch → ném APPROVAL_STALE). Chạy trong transaction quyết định. */
  check(q: Queryable, req: ApprovalRow): Promise<void>;
  /** Người tạo nội dung đối tượng (để chặn tự duyệt), ngoài requested_by. */
  author?(q: Queryable, req: ApprovalRow): Promise<string | null>;
  /** Áp dụng quyết định lên đối tượng trong cùng transaction. */
  apply(q: Queryable, req: ApprovalRow, decision: "approved" | "rejected" | "changes_requested", actor: { member_id: string; now: string; trace_id: string; reason: string | null }): Promise<void>;
  /** Đường dẫn mở đối tượng ở giao diện. */
  link(req: ApprovalRow): string;
}

const HANDLERS = new Map<string, ApprovalHandler>();
export function registerApprovalHandler(objectType: string, h: ApprovalHandler) {
  HANDLERS.set(objectType, h);
}
export function approvalHandler(objectType: string): ApprovalHandler | undefined {
  return HANDLERS.get(objectType);
}

/** Người duyệt theo cấp: team_lead → trưởng đội của bản ghi + giám đốc kinh doanh; sales_director → giám đốc kinh doanh. Loại người đề nghị. */
export async function approversFor(q: Queryable, tier: string, teamId: string | null, requestedBy: string): Promise<string[]> {
  const directors = (await q.query<{ member_id: string }>("SELECT ms.member_id FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE 'sales_director' = ANY(ms.roles) AND ms.status = 'active' AND m.status IN ('active','on_leave')")).rows.map((r) => r.member_id);
  let leads: string[] = [];
  if (tier === "team_lead" && teamId) leads = (await q.query<{ lead_member_id: string | null }>("SELECT lead_member_id FROM teams WHERE id = $1", [teamId])).rows.map((r) => r.lead_member_id).filter(Boolean) as string[];
  return [...new Set([...leads, ...directors])].filter((m) => m !== requestedBy);
}

export async function createApprovalRequest(q: Queryable, a: { tenant_id: string; member_id: string; now: string; trace_id: string }, r: { object_type: string; object_id: string; quote_id?: string | null; opportunity_id?: string | null; entity_version: number; content_hash?: string | null; tier: string; title: string; summary?: Record<string, unknown>; reason?: string | null; team_id?: string | null; due_at?: string | null }): Promise<string> {
  // Yêu cầu cũ còn chờ cho cùng đối tượng gốc (ví dụ bản báo giá trước) do bên gọi tự invalidate trước khi tạo mới
  const approvers = await approversFor(q, r.tier, r.team_id ?? null, a.member_id);
  if (!approvers.length) throw new DomainError("CONFLICT", "Chưa có người đủ thẩm quyền duyệt cấp này (cần trưởng nhóm hoặc giám đốc kinh doanh)");
  const id = newId("apr");
  await q.query(
    `INSERT INTO approval_requests (id, tenant_id, object_type, object_id, quote_id, opportunity_id, entity_version, content_hash, tier, title, summary, reason, requested_by, requested_at, approver_member_ids, approver_role, status, due_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'pending',$17,1)`,
    [id, a.tenant_id, r.object_type, r.object_id, r.quote_id ?? null, r.opportunity_id ?? null, r.entity_version, r.content_hash ?? null, r.tier, r.title, JSON.stringify(r.summary ?? {}), r.reason ?? null, a.member_id, a.now, approvers, r.tier === "none" ? null : r.tier, r.due_at ?? null]
  );
  await writeOutbox(q, { tenant_id: a.tenant_id, aggregate_type: "approval_request", aggregate_id: id, aggregate_version: 1, type: "ApprovalRequested", payload: { approval_id: id, object_type: r.object_type, object_id: r.object_id, approver_member_ids: approvers }, correlation_id: a.trace_id, actor_ref: a.member_id, at: a.now });
  return id;
}

/** Huỷ hiệu lực yêu cầu còn chờ của một đối tượng (đổi phiên bản/nội dung). */
export async function invalidatePendingApprovals(q: Queryable, where: { object_type: string; object_ids?: string[]; quote_id?: string }, reason: string, now: string): Promise<number> {
  const r = where.quote_id
    ? await q.query("UPDATE approval_requests SET status = 'invalidated', invalidated_reason = $2, decided_at = $3, version = version + 1 WHERE status = 'pending' AND object_type = $1 AND quote_id = $4 RETURNING id", [where.object_type, reason, now, where.quote_id])
    : await q.query("UPDATE approval_requests SET status = 'invalidated', invalidated_reason = $2, decided_at = $3, version = version + 1 WHERE status = 'pending' AND object_type = $1 AND object_id = ANY($4) RETURNING id", [where.object_type, reason, now, where.object_ids ?? []]);
  return r.rows.length;
}
