/**
 * Máy trạng thái của TAKI WORKSPACE (đặc tả mục 9, 10, 11, 12, 18). Mọi chuyển trạng thái đi qua command + assertTransition;
 * không PATCH trạng thái tuỳ ý. Quyền theo vai trò người thực hiện nằm ở tasks.ts và route của từng nhóm.
 */
export const MACHINES = {
  /** Nháp → Đã giao → Đã nhận → Đang làm → Chờ nghiệm thu → Hoàn thành; thêm Bị chặn, Đã huỷ, Từ chối nhận, Yêu cầu sửa. */
  task: {
    draft: ["assigned", "cancelled"],
    assigned: ["accepted", "declined", "in_progress", "cancelled", "blocked"],
    declined: ["assigned", "cancelled"],
    accepted: ["in_progress", "blocked", "cancelled"],
    in_progress: ["review", "done", "blocked", "cancelled"],
    blocked: ["in_progress", "cancelled"],
    review: ["done", "in_progress", "cancelled"],
    done: ["in_progress"],
    cancelled: []
  },
  approval_request: {
    pending: ["approved", "changes_requested", "rejected", "withdrawn", "superseded"],
    changes_requested: ["superseded", "withdrawn"],
    approved: [],
    rejected: [],
    withdrawn: [],
    superseded: []
  },
  meeting: { scheduled: ["live", "cancelled", "ended"], live: ["ended"], ended: [], cancelled: [] },
  minutes: { draft: ["approved", "draft"], approved: ["published"], published: [] },
  /** Tự đánh giá → quản lý đánh giá → trao đổi → xác nhận → chốt; yêu cầu xem xét mở phiên bản mới. */
  review: {
    self_review: ["manager_review"],
    manager_review: ["discussion", "self_review"],
    discussion: ["confirmation"],
    confirmation: ["closed", "discussion"],
    closed: ["appeal"],
    appeal: ["closed"]
  },
  goal: { draft: ["locked", "cancelled"], locked: ["closed"], closed: [], cancelled: [] },
  file: { uploading: ["scanning", "failed"], scanning: ["ready", "blocked", "failed"], ready: ["revoked"], blocked: ["revoked"], failed: [], revoked: [] },
  post: { draft: ["scheduled", "published"], scheduled: ["published", "draft"], published: ["hidden"], hidden: ["published"] },
  scheduled_message: { scheduled: ["sent", "cancelled", "stopped"], sent: [], cancelled: [], stopped: [] },
  ai_run: { queued: ["running", "cancelled"], running: ["succeeded", "failed", "cancelled", "stopped_budget"], succeeded: [], failed: ["queued"], cancelled: [], stopped_budget: [] },
  invitation: { pending: ["accepted", "revoked", "expired"], accepted: [], revoked: [], expired: [] },
  access_grant: { requested: ["approved", "rejected"], approved: ["expired", "revoked"], rejected: [], expired: [], revoked: [] }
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
