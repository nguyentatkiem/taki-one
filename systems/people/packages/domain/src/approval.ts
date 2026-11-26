/**
 * Phê duyệt có gắn hash (docs/01_product.md mục 14): approval bind run_hash, beneficiary hash, tổng, scope và hạn.
 * Maker → checker → approver là người tách biệt (T063). Đổi tiền, tài khoản nhận hoặc input trọng yếu → approval cũ mất hiệu lực (T066, T067).
 * Approval hết hạn không dùng để khoá/xuất (T068).
 */
import { hashPayload } from "./hash";

export interface BoundApproval {
  id: string;
  subject_type: string;
  subject_id: string;
  subject_hash: string;
  beneficiary_hash: string | null;
  totals_hash: string | null;
  decided_by: string;
  decision: "approved" | "rejected";
  state: "approved" | "rejected" | "expired" | "revoked" | "invalidated" | "pending";
  expires_at: string;
}

export type ApprovalCheck =
  | { valid: true }
  | { valid: false; reason: "missing" | "rejected" | "expired" | "invalidated" | "stale_hash" | "stale_beneficiary" | "stale_totals"; message: string };

export function checkBoundApproval(a: BoundApproval | null | undefined, current: { subject_hash: string; beneficiary_hash?: string | null; totals_hash?: string | null; now: string }): ApprovalCheck {
  if (!a) return { valid: false, reason: "missing", message: "Chưa có phê duyệt cho phiên bản này" };
  if (a.state === "rejected" || a.decision === "rejected") return { valid: false, reason: "rejected", message: "Phiên bản đã bị từ chối" };
  if (a.state === "invalidated" || a.state === "revoked") return { valid: false, reason: "invalidated", message: "Phê duyệt đã mất hiệu lực" };
  if (a.state === "expired" || a.expires_at <= current.now) return { valid: false, reason: "expired", message: "Phê duyệt đã hết hạn; cần duyệt lại" };
  if (a.subject_hash !== current.subject_hash) return { valid: false, reason: "stale_hash", message: "Dữ liệu đã đổi sau khi duyệt (hash không khớp)" };
  if ((current.beneficiary_hash ?? null) !== null && a.beneficiary_hash !== current.beneficiary_hash) return { valid: false, reason: "stale_beneficiary", message: "Tài khoản nhận đã thay đổi sau khi duyệt" };
  if ((current.totals_hash ?? null) !== null && a.totals_hash !== current.totals_hash) return { valid: false, reason: "stale_totals", message: "Tổng tiền đã thay đổi sau khi duyệt" };
  return { valid: true };
}

export interface SegregationActors {
  maker: string | null;
  checker?: string | null;
  approver?: string | null;
}

/** Trả về lý do vi phạm tách biệt nhiệm vụ hoặc null nếu hợp lệ. */
export function segregationViolation(actors: SegregationActors, stage: "check" | "approve", actor: string): string | null {
  if (actors.maker && actors.maker === actor) return stage === "check" ? "Người lập không được tự kiểm tra lô của mình" : "Người lập không được tự duyệt lô của mình";
  if (stage === "approve" && actors.checker && actors.checker === actor) return "Người kiểm tra không được đồng thời là người duyệt cuối";
  return null;
}

/** Hash phiên bản người nhận (token tài khoản, không chứa số tài khoản thô). */
export function beneficiaryHash(items: { employment_id: string; beneficiary_version_id: string; token: string }[]): string {
  return `ben:${hashPayload([...items].sort((a, b) => a.employment_id.localeCompare(b.employment_id)).map((i) => [i.employment_id, i.beneficiary_version_id, i.token])).slice(0, 40)}`;
}

export function totalsHash(t: Record<string, string | number | null>): string {
  return `tot:${hashPayload(t).slice(0, 40)}`;
}

/** Hash đề xuất (sửa công, thay đổi tổ chức...): approval nhận proposal_hash, sửa đề xuất → hash mới. */
export function proposalHash(v: unknown): string {
  return `prop:${hashPayload(v).slice(0, 40)}`;
}
