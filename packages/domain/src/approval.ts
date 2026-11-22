/**
 * Đề xuất và phê duyệt (đặc tả mục 12). Approval gắn hash payload + snapshot cấu hình.
 * Sửa ngân sách, tài khoản hoặc nội dung sau duyệt làm mất hiệu lực duyệt cũ.
 */
import type { ProposalState } from "@taki/contracts";

export interface ApprovalPayload {
  kind: string;
  target_id: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  expected_config_version: number;
  evidence_snapshot_id: string;
  policy_version: number;
}

export interface ApprovalRecord {
  payload_hash: string;
  actor_id: string;
  decision: "approve" | "reject" | "request_changes";
  expires_at: string;
  revoked: boolean;
}

export interface ApprovalCheckInput {
  current_payload_hash: string;
  approval: ApprovalRecord | null;
  now: Date;
  current_config_version: number;
  expected_config_version: number;
}

export type ApprovalCheck =
  | { ok: true }
  | { ok: false; code: "APPROVAL_INVALID" | "APPROVAL_EXPIRED" | "STALE_CONFIGURATION"; reason_vi: string };

/** Kiểm tra lại ngay trước khi gửi lệnh, không chỉ lúc tạo đề xuất. */
export function checkApprovalForExecution(i: ApprovalCheckInput): ApprovalCheck {
  if (i.current_config_version !== i.expected_config_version) {
    return { ok: false, code: "STALE_CONFIGURATION", reason_vi: `Cấu hình đã đổi từ phiên bản ${i.expected_config_version} sang ${i.current_config_version}` };
  }
  if (!i.approval || i.approval.decision !== "approve" || i.approval.revoked) {
    return { ok: false, code: "APPROVAL_INVALID", reason_vi: "Chưa có phê duyệt hợp lệ" };
  }
  if (i.approval.payload_hash !== i.current_payload_hash) {
    return { ok: false, code: "APPROVAL_INVALID", reason_vi: "Nội dung thay đổi sau khi duyệt, cần duyệt lại" };
  }
  if (new Date(i.approval.expires_at).getTime() <= i.now.getTime()) {
    return { ok: false, code: "APPROVAL_EXPIRED", reason_vi: "Phê duyệt đã hết hạn" };
  }
  return { ok: true };
}

export interface ApproverCheckInput {
  approver_id: string;
  proposer_id: string | null;
  four_eyes: boolean;
  approver_has_permission: boolean;
  approver_membership_active: boolean;
  proposal_state: ProposalState;
  proposal_expires_at: string;
  now: Date;
  submitted_payload_hash: string;
  current_payload_hash: string;
}

export type ApproverCheck = { ok: true } | { ok: false; code: "TENANT_FORBIDDEN" | "SELF_APPROVAL_FORBIDDEN" | "APPROVAL_EXPIRED" | "APPROVAL_INVALID" | "CONFLICT"; reason_vi: string };

export function checkApprover(i: ApproverCheckInput): ApproverCheck {
  if (!i.approver_membership_active || !i.approver_has_permission) {
    return { ok: false, code: "TENANT_FORBIDDEN", reason_vi: "Người duyệt không còn quyền duyệt" };
  }
  if (i.four_eyes && i.proposer_id && i.proposer_id === i.approver_id) {
    return { ok: false, code: "SELF_APPROVAL_FORBIDDEN", reason_vi: "Chính sách bốn mắt: người tạo không được tự duyệt" };
  }
  if (i.proposal_state !== "awaiting_approval") {
    return { ok: false, code: "CONFLICT", reason_vi: "Đề xuất không ở trạng thái chờ duyệt" };
  }
  if (new Date(i.proposal_expires_at).getTime() <= i.now.getTime()) {
    return { ok: false, code: "APPROVAL_EXPIRED", reason_vi: "Đề xuất đã hết hạn" };
  }
  if (i.submitted_payload_hash !== i.current_payload_hash) {
    return { ok: false, code: "APPROVAL_INVALID", reason_vi: "Bạn đang duyệt một phiên bản cũ của đề xuất" };
  }
  return { ok: true };
}

/** Chuyển trạng thái đề xuất hợp lệ. */
const PROPOSAL_TRANSITIONS: Record<ProposalState, ProposalState[]> = {
  draft: ["evaluated", "cancelled", "blocked"],
  evaluated: ["awaiting_approval", "blocked", "cancelled", "expired"],
  awaiting_approval: ["approved", "rejected", "expired", "cancelled", "blocked", "evaluated"],
  approved: ["scheduled", "executing", "expired", "cancelled", "blocked", "awaiting_approval"],
  scheduled: ["executing", "cancelled", "blocked"],
  executing: ["verified", "failed", "partial"],
  verified: [],
  rejected: [],
  expired: [],
  cancelled: [],
  failed: [],
  partial: [],
  blocked: ["evaluated", "cancelled", "expired"]
};

export function canTransitionProposal(from: ProposalState, to: ProposalState): boolean {
  return PROPOSAL_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Thay đổi ngân sách ngày: hiển thị delta/ngày, không khẳng định là tổng chi thêm tháng. */
export function describeBudgetChange(beforeMinor: bigint, afterMinor: bigint): { delta_minor: bigint; pct: number | null; note_vi: string } {
  const d = afterMinor - beforeMinor;
  const pct = beforeMinor === 0n ? null : Number((d * 10000n) / beforeMinor) / 10000;
  return {
    delta_minor: d,
    pct,
    note_vi: "Đây là thay đổi ngân sách ngày. Chi tiêu thực tế của tháng phụ thuộc phân phối của nền tảng, không cố định bằng delta × số ngày."
  };
}
