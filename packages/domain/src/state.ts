/**
 * Máy trạng thái TAKI CRM (đặc tả mục 7, 9, 10, 11, 12, 14). Mọi chuyển trạng thái đi qua command + assertTransition;
 * không PATCH trạng thái tuỳ ý. Điều kiện nghiệp vụ (trường bắt buộc, bằng chứng, quyền) kiểm ở route + stage.ts.
 */
export const MACHINES = {
  /** Mới → Đã phân công → Đang xác minh → Đủ điều kiện → Đã chuyển đổi; nhánh Chưa phù hợp, Nuôi dưỡng, Không liên hệ; Cần bổ sung liên hệ. */
  lead: {
    needs_info: ["new", "unqualified", "merged"],
    new: ["assigned", "unqualified", "merged", "needs_info"],
    assigned: ["verifying", "qualified", "unqualified", "nurturing", "unreachable", "assigned", "new", "merged", "converted"],
    verifying: ["qualified", "unqualified", "nurturing", "unreachable", "assigned", "new", "merged", "converted"],
    qualified: ["converted", "verifying", "nurturing", "unqualified", "assigned", "merged"],
    nurturing: ["verifying", "qualified", "unqualified", "assigned", "new", "merged"],
    unreachable: ["verifying", "nurturing", "unqualified", "assigned", "new", "merged"],
    unqualified: ["verifying", "nurturing", "new"],
    converted: [],
    merged: []
  },
  opportunity: { open: ["won", "lost"], won: ["open"], lost: ["open"] },
  /** Nháp → Chờ duyệt → Được duyệt/Từ chối/Yêu cầu sửa → Đã phát hành → Khách chấp nhận/Hết hạn/Huỷ. Sửa nội dung = phiên bản mới. */
  quote_version: {
    draft: ["pending_approval", "approved", "cancelled", "superseded"],
    pending_approval: ["approved", "rejected", "changes_requested", "superseded", "cancelled"],
    approved: ["issued", "superseded", "cancelled"],
    changes_requested: ["superseded", "cancelled"],
    rejected: ["superseded", "cancelled"],
    issued: ["accepted", "expired", "cancelled", "superseded"],
    accepted: [],
    expired: ["superseded"],
    cancelled: [],
    superseded: []
  },
  approval_request: { pending: ["approved", "rejected", "changes_requested", "invalidated"], approved: [], rejected: [], changes_requested: [], invalidated: [] },
  handoff: { not_sent: ["sent"], sent: ["received", "needs_info"], needs_info: ["sent"], received: ["completed", "needs_info"], completed: [] },
  inbox_message: { draft: ["sending"], sending: ["sent", "failed"], sent: ["delivered", "read", "failed"], delivered: ["read"], read: [], failed: ["sending"] },
  sequence: { draft: ["pending_approval"], pending_approval: ["active", "draft"], active: ["paused", "stopped"], paused: ["active", "stopped"], stopped: [] },
  activity: { planned: ["done", "cancelled", "planned"], done: [], cancelled: [] },
  ai_run: { queued: ["running", "stopped"], running: ["succeeded", "failed", "stopped", "blocked"], succeeded: [], failed: ["queued"], stopped: [], blocked: [] },
  import_batch: { previewed: ["committed", "cancelled"], rejected: [], committed: [], cancelled: [] },
  data_request: { open: ["in_progress", "rejected"], in_progress: ["completed", "rejected"], completed: [], rejected: [] }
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
