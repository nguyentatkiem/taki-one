import { DomainError } from './errors';

/**
 * Máy trạng thái (đặc tả mục 16). Workflow tự động và UI gọi cùng hàm chuyển trạng thái này.
 * Các trạng thái sản xuất, duyệt, gửi đăng, xuất bản tách riêng, không gộp một cột.
 */
export const MACHINES = {
  agent: {
    draft: ['ready', 'stopped'],
    ready: ['active', 'draft', 'stopped'],
    active: ['paused', 'stopped'],
    paused: ['active', 'stopped'],
    stopped: ['draft'],
  },
  task: {
    draft: ['queued', 'canceled'],
    queued: ['running', 'cancel_requested', 'canceled'],
    running: ['completed', 'failed', 'cancel_requested'],
    cancel_requested: ['canceled', 'failed'],
    completed: [],
    failed: ['queued'],
    canceled: [],
  },
  run: {
    queued: ['running', 'cancel_requested', 'canceled'],
    running: ['succeeded', 'failed', 'cancel_requested'],
    cancel_requested: ['canceled', 'failed'],
    succeeded: [],
    failed: ['queued'], // thử lại bước lỗi mở lại run
    canceled: [],
  },
  step_run: {
    pending: ['running', 'skipped', 'canceled'],
    running: ['succeeded', 'failed', 'canceled'],
    succeeded: [],
    failed: [],
    skipped: [],
    canceled: [],
  },
  video_version: {
    draft: ['rendering', 'checking'],
    rendering: ['checking', 'failed'],
    checking: ['review_required', 'failed'],
    review_required: ['approved', 'changes_requested', 'rejected'],
    approved: ['review_required'], // phê duyệt bị vô hiệu khi payload đổi
    failed: ['rendering'],
    changes_requested: [],
    rejected: [],
  },
  approval: {
    pending: ['approved', 'changes_requested', 'rejected', 'invalidated'],
    approved: ['invalidated'],
    changes_requested: [],
    rejected: [],
    invalidated: [],
  },
  publication: {
    draft: ['scheduled', 'blocked', 'canceled'],
    scheduled: ['submitting', 'blocked', 'canceled', 'draft'],
    submitting: ['processing', 'published', 'failed', 'unknown'],
    processing: ['published', 'failed', 'unknown'],
    unknown: ['published', 'failed', 'scheduled'],
    blocked: ['scheduled', 'draft', 'canceled'],
    failed: ['scheduled', 'canceled'],
    published: [],
    canceled: [],
  },
  experiment: {
    proposed: ['approved', 'rejected'],
    approved: ['running', 'rejected'],
    running: ['evaluated', 'inconclusive', 'rejected'],
    evaluated: ['adopted', 'rejected', 'inconclusive'],
    adopted: [],
    rejected: [],
    inconclusive: [],
  },
  opportunity: {
    new: ['evaluating', 'selected', 'skipped', 'expired', 'assigned'],
    evaluating: ['selected', 'skipped', 'expired', 'new', 'assigned'],
    selected: ['assigned', 'skipped', 'expired', 'evaluating'],
    assigned: ['assigned'], // giao thêm biến thể có chủ đích
    skipped: ['new'],
    expired: [],
  },
  version: {
    draft: ['testing', 'released'],
    testing: ['draft', 'released'],
    released: ['deprecated'],
    deprecated: [],
  },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type MachineName = keyof typeof MACHINES;

export function canTransition(machine: MachineName, from: string, to: string): boolean {
  const table = MACHINES[machine] as Record<string, readonly string[]>;
  return (table[from] ?? []).includes(to);
}

export function assertTransition(machine: MachineName, from: string, to: string): void {
  if (!canTransition(machine, from, to)) {
    throw new DomainError('invalid_transition', `Không thể chuyển ${machine} từ "${from}" sang "${to}"`, {
      details: { machine, from, to },
    });
  }
}

/** Thứ tự giai đoạn sản xuất; không cho kéo thẻ để bỏ qua kiểm tra hoặc cổng duyệt. */
export const STAGE_ORDER = ['idea', 'script', 'assets', 'generating', 'editing', 'checking', 'awaiting_review', 'done'] as const;

export function assertStageMove(from: string, to: string): void {
  const a = STAGE_ORDER.indexOf(from as (typeof STAGE_ORDER)[number]);
  const b = STAGE_ORDER.indexOf(to as (typeof STAGE_ORDER)[number]);
  if (a < 0 || b < 0) throw new DomainError('invalid_transition', 'Giai đoạn không hợp lệ');
  if (b > a + 1) throw new DomainError('invalid_transition', 'Không thể bỏ qua giai đoạn');
  if (['checking', 'awaiting_review', 'done'].includes(to) && b > a) {
    throw new DomainError('invalid_transition', 'Giai đoạn Kiểm tra, Chờ duyệt chỉ do hệ thống chuyển sau QA và duyệt');
  }
}
