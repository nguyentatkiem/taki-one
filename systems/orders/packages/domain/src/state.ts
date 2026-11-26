/**
 * Máy trạng thái (đặc tả mục 19). Bảng chuyển hiện thực tại máy chủ; API không cho client gán tự do status.
 * Huỷ, mở lại, thay thế, đảo luôn có lý do và tham chiếu bản gốc (kiểm tra ở route).
 */
export const MACHINES = {
  /** Nháp → Chờ duyệt → Đã xác nhận → Đóng; Huỷ là nhánh riêng (chỉ khi chưa có tiền). */
  order: {
    draft: ["pending_approval", "cancelled"],
    pending_approval: ["confirmed", "draft", "cancelled"],
    confirmed: ["closed", "cancelled"],
    closed: [],
    cancelled: []
  },
  /** Phiên bản hợp đồng: Nháp → Chờ duyệt → Được duyệt → Đang ký → Ký đủ; Từ chối/Hết hạn/Thu hồi; bản mới thay thế bản cũ. */
  contract_version: {
    draft: ["pending_approval", "superseded"],
    pending_approval: ["approved", "changes_requested", "draft", "superseded"],
    changes_requested: ["draft", "superseded"],
    approved: ["signing", "superseded"],
    signing: ["signed", "rejected", "expired", "revoked"],
    signed: ["superseded"],
    rejected: ["superseded"],
    expired: ["superseded"],
    revoked: ["superseded"],
    superseded: []
  },
  envelope: {
    creating: ["sent", "unknown", "failed"],
    unknown: ["sent", "failed"],
    sent: ["partially_signed", "completed", "declined", "expired", "voided"],
    partially_signed: ["completed", "declined", "expired", "voided"],
    completed: [],
    declined: [],
    expired: [],
    voided: [],
    failed: []
  },
  template_version: { draft: ["pending_approval"], pending_approval: ["approved", "draft"], approved: ["retired"], retired: [] },
  schedule_version: { draft: ["pending_approval", "cancelled"], pending_approval: ["active", "draft", "cancelled"], active: ["superseded"], superseded: [], cancelled: [] },
  /** Yêu cầu thu: Nháp → Hiệu lực → Đã đáp ứng / Hết hạn / Thu hồi. Không tự tạo tiền. */
  payment_request: { draft: ["active", "revoked"], active: ["fulfilled", "expired", "revoked", "superseded"], fulfilled: [], expired: ["active"], revoked: [], superseded: [] },
  /** Khoản thu: Chờ kiểm tra → Xác nhận; Đảo là bản ghi liên kết (không xoá). */
  receipt: { pending_verification: ["confirmed", "rejected"], confirmed: ["reversed"], reversed: [], rejected: [] },
  allocation: { proposed: ["posted", "rejected"], posted: [], rejected: [] },
  approval: { pending: ["approved", "rejected", "changes_requested", "expired", "withdrawn"], approved: [], rejected: [], changes_requested: [], expired: [], withdrawn: [] },
  /** Hoàn: Nháp → Chờ duyệt → Đã duyệt → Processing → Thành công/Thất bại; Unknown phải tra soát, không coi là thất bại để gửi lại. */
  refund: {
    draft: ["pending_approval", "cancelled"],
    pending_approval: ["approved", "rejected", "cancelled"],
    approved: ["processing", "cancelled"],
    processing: ["succeeded", "failed", "unknown"],
    unknown: ["succeeded", "failed"],
    succeeded: [],
    failed: ["approved"],
    rejected: [],
    cancelled: []
  },
  dispute: { open: ["reviewing", "closed"], reviewing: ["resolved_customer", "resolved_merchant", "chargeback"], resolved_customer: ["closed"], resolved_merchant: ["closed"], chargeback: ["closed"], closed: [] },
  /** Bàn giao: Chưa đủ điều kiện → Sẵn sàng → Đã gửi → Đã tiếp nhận → Đang thực hiện → Hoàn tất. */
  fulfillment: {
    ready: ["sent", "cancelled"],
    sent: ["accepted", "failed", "unknown"],
    unknown: ["accepted", "failed"],
    accepted: ["in_progress", "completed", "failed"],
    in_progress: ["completed", "failed"],
    failed: ["ready", "cancelled"],
    completed: [],
    cancelled: []
  },
  invoice_request: {
    draft: ["needs_info", "pending_accounting", "cancelled"],
    needs_info: ["pending_accounting", "cancelled"],
    pending_accounting: ["submitted", "needs_info", "cancelled"],
    submitted: ["issued", "failed", "unknown"],
    unknown: ["issued", "failed"],
    failed: ["pending_accounting", "cancelled"],
    issued: [],
    cancelled: []
  },
  reconciliation: { open: ["in_review", "cancelled"], in_review: ["approved", "open"], approved: ["closed", "reopened"], reopened: ["in_review"], closed: [], cancelled: [] },
  exception: { open: ["assigned", "resolved", "dismissed"], assigned: ["investigating", "resolved", "dismissed"], investigating: ["resolved", "dismissed", "assigned"], resolved: [], dismissed: [] },
  reminder: { draft: ["pending_approval", "cancelled"], pending_approval: ["scheduled", "cancelled"], scheduled: ["sent", "paused", "stopped", "cancelled"], paused: ["scheduled", "stopped"], sent: [], stopped: [], cancelled: [] },
  ai_run: { queued: ["running", "cancelled"], running: ["succeeded", "failed", "cancelled", "stopped_budget"], succeeded: [], failed: [], cancelled: [], stopped_budget: [] }
} satisfies Record<string, Record<string, string[]>>;

export type MachineName = keyof typeof MACHINES;

export class TransitionError extends Error {
  constructor(public machine: string, public from: string, public to: string) {
    super(`Không cho phép chuyển ${machine} từ "${from}" sang "${to}"`);
  }
}

export function canTransition(machine: MachineName | Record<string, string[]>, from: string, to: string): boolean {
  const table = (typeof machine === "string" ? MACHINES[machine] : machine) as Record<string, string[]>;
  return (table[from] ?? []).includes(to);
}

export function assertTransition(machine: MachineName, from: string, to: string): void {
  if (!canTransition(machine, from, to)) throw new TransitionError(machine, from, to);
}

/** Thứ tự tiến của trạng thái nguồn bên ngoài: sự kiện đến muộn mang trạng thái lùi không ghi đè (AC19). Thất bại/huỷ xếp dưới thành công: thành công đến sau thất bại (thử lại) vẫn được ghi; thất bại đến muộn sau thành công bị bỏ qua. */
export const PROVIDER_STATE_RANK: Record<string, number> = { pending: 1, authorized: 2, processing: 2, succeeded: 3, captured: 3, settled: 4, refunded: 5, reversed: 6, failed: 2, canceled: 2 };

export function isForwardState(current: string | null | undefined, incoming: string): boolean {
  if (!current) return true;
  return (PROVIDER_STATE_RANK[incoming] ?? 0) > (PROVIDER_STATE_RANK[current] ?? 0);
}
