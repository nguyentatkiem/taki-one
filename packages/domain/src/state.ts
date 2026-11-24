/**
 * Máy trạng thái App 10 (đặc tả mục 15). API chỉ cho command đã định nghĩa; KHÔNG nhận status bất kỳ từ client.
 * Sổ ledger và trạng thái lệnh chi là hai trục liên quan nhưng khác nhau: Draft batch không reserve; timeout không tự chuyển Failed.
 */
export const MACHINES = {
  /** Application: Draft → Submitted → NeedsInfo / Approved / Rejected. Approved hồ sơ chưa đồng nghĩa Active membership. */
  application: {
    draft: ["submitted"],
    submitted: ["needs_info", "approved", "rejected"],
    needs_info: ["submitted", "rejected"],
    approved: [],
    rejected: []
  },
  /** Membership: Invited → Pending → Active → Suspended / Terminated; không xoá nghĩa vụ đã có. */
  membership: {
    invited: ["pending", "active", "terminated"],
    pending: ["active", "terminated"],
    active: ["suspended", "terminated", "pending"],
    suspended: ["active", "terminated"],
    terminated: []
  },
  /** PolicyVersion: Draft → Review → Scheduled → Active → Retired. */
  policy: {
    draft: ["review"],
    review: ["scheduled", "active", "draft", "rejected"],
    scheduled: ["active", "retired"],
    active: ["retired"],
    retired: [],
    rejected: []
  },
  /** Attribution: Unresolved → Locked / None / PendingReview; thay bằng revision mới và bút toán bù. */
  attribution: {
    unresolved: ["locked", "none", "pending_review", "risk_review"],
    pending_review: ["locked", "none"],
    risk_review: ["locked", "none", "pending_review"],
    // Đã khoá / không attribution vẫn đổi được QUA quyết định mới (revision + bút toán bù), không sửa trực tiếp
    locked: ["locked", "none", "pending_review"],
    none: ["locked", "pending_review"]
  },
  statement: {
    draft: ["issued", "superseded"],
    issued: ["accepted", "disputed", "finalized", "superseded"],
    disputed: ["issued", "finalized", "superseded"],
    accepted: ["finalized", "superseded"],
    finalized: ["superseded"],
    superseded: []
  },
  period: { open: ["closing"], closing: ["finalized", "open"], finalized: [] },
  /** PayoutBatch: Draft → Ready → InReview → Approved → Sending → Closed / Exception. */
  batch: {
    draft: ["ready", "in_review", "cancelled"],
    ready: ["in_review", "draft", "cancelled"],
    in_review: ["approved", "rejected", "draft", "cancelled"],
    approved: ["sending", "in_review", "cancelled"],
    sending: ["closed", "exception"],
    exception: ["sending", "closed"],
    closed: [],
    rejected: [],
    cancelled: []
  },
  /** PayoutLine: Reserved → Sent → Processing → Succeeded / Failed / Unknown. */
  payout_line: {
    draft: ["reserved", "cancelled"],
    reserved: ["sent", "unknown", "failed", "cancelled"],
    sent: ["processing", "succeeded", "failed", "unknown"],
    processing: ["succeeded", "failed", "unknown"],
    unknown: ["sent", "processing", "succeeded", "failed"],
    failed: ["reserved"],
    succeeded: [],
    cancelled: []
  },
  dispute: {
    open: ["investigating", "resolved", "rejected"],
    investigating: ["resolved", "rejected"],
    resolved: [],
    rejected: []
  },
  risk: {
    open: ["investigating", "resolved", "rejected"],
    investigating: ["resolved", "rejected"],
    resolved: [],
    rejected: []
  },
  adjustment: { draft: ["pending"], pending: ["approved", "rejected"], approved: [], rejected: [] },
  profile: { pending_verification: ["verified", "rejected"], verified: ["superseded"], rejected: [], superseded: [] },
  approval: {
    pending: ["approved", "rejected", "stale", "withdrawn"],
    approved: ["stale"],
    rejected: [],
    stale: [],
    withdrawn: []
  }
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type Machine = keyof typeof MACHINES;

export class TransitionError extends Error {
  constructor(public machine: string, public from: string, public to: string) {
    super(`Không thể chuyển ${machine} từ "${from}" sang "${to}"`);
  }
}

export function canTransition(machine: Machine, from: string, to: string): boolean {
  const m = MACHINES[machine] as Record<string, readonly string[]>;
  return Boolean(m[from]?.includes(to));
}

export function assertTransition(machine: Machine, from: string, to: string): void {
  if (!canTransition(machine, from, to)) throw new TransitionError(machine, from, to);
}
