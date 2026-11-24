/**
 * Máy trạng thái (đặc tả mục 17). API chỉ cho command đã định nghĩa; KHÔNG nhận status bất kỳ từ client.
 * Phát hành, chỉ mục và rà soát là các trục khác nhau: đã duyệt ≠ đã hiệu lực; đã hiệu lực ≠ AI sẵn sàng.
 */
export const MACHINES = {
  /** DocumentVersion: Draft → InReview → Approved → Current → Superseded/Archived; Revoked từ mọi bản đã phát hành. */
  content: {
    draft: ["in_review", "archived"],
    in_review: ["approved", "draft", "rejected"],
    rejected: ["draft"],
    approved: ["current", "draft", "archived"],
    current: ["superseded", "archived", "revoked"],
    superseded: ["archived", "revoked"],
    archived: ["revoked"],
    revoked: []
  },
  processing: {
    pending: ["processing", "failed", "quarantined"],
    processing: ["needs_review", "ready", "failed"],
    needs_review: ["ready", "failed"],
    failed: ["processing"],
    quarantined: [],
    ready: ["processing"]
  },
  /** Release: Scheduled → Current → Superseded/Ended; Revoked; Cancelled khi chưa hiệu lực. */
  release: {
    scheduled: ["current", "cancelled"],
    current: ["superseded", "ended", "revoked"],
    superseded: ["revoked"],
    ended: ["revoked"],
    revoked: [],
    cancelled: []
  },
  /** Ingestion: Queued → Scanning → Parsing → Review → Ready; Quarantined/Failed/Cancelled. */
  import: {
    queued: ["scanning", "cancelled", "blocked"],
    scanning: ["parsing", "quarantined", "failed"],
    parsing: ["review", "ready", "failed", "blocked"],
    review: ["ready", "failed", "cancelled", "blocked"],
    blocked: ["review", "ready", "cancelled", "failed"],
    ready: [],
    failed: ["queued"],
    quarantined: [],
    cancelled: []
  },
  /** IndexGeneration: Building → Ready → Serving → Retired; Failed giữ trạng thái lỗi rõ. */
  generation: {
    building: ["ready", "failed"],
    ready: ["serving", "retired"],
    serving: ["retired"],
    retired: ["purged"],
    failed: ["purged"],
    purged: []
  },
  approval: {
    pending: ["approved", "rejected", "changes_requested", "stale", "withdrawn"],
    approved: ["stale"],
    rejected: [],
    changes_requested: [],
    stale: [],
    withdrawn: []
  },
  /** ProcessRun: Created → Running → Waiting → Completed/Cancelled. */
  run: {
    created: ["running", "cancelled"],
    running: ["waiting", "completed", "cancelled"],
    waiting: ["running", "completed", "cancelled"],
    completed: [],
    cancelled: []
  },
  reading: { assigned: ["acknowledged", "removed"], acknowledged: ["removed"], removed: [] },
  /** KnowledgeBundle: Draft → Review → Active → Suspended/Retired. */
  bundle: {
    draft: ["review", "retired"],
    review: ["active", "draft", "retired"],
    active: ["suspended", "retired"],
    suspended: ["active", "retired"],
    retired: []
  },
  dna: {
    draft: ["pending_verification", "rejected"],
    pending_verification: ["verified", "conflict", "rejected", "draft"],
    conflict: ["verified", "rejected", "pending_verification"],
    verified: ["retired", "conflict"],
    retired: [],
    rejected: []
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
