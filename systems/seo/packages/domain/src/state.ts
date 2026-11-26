/**
 * State machines (docs/02_data_api.md mục 7). Mọi chuyển trạng thái phải qua assertTransition;
 * không có cạnh unknown → executing khi chưa có bằng chứng an toàn.
 */
export const COMMAND_TRANSITIONS: Record<string, string[]> = {
  proposed: ["validated", "cancelled"],
  validated: ["awaiting_approval", "approved", "cancelled"],
  awaiting_approval: ["approved", "cancelled"],
  approved: ["queued", "cancelled", "awaiting_approval"],
  queued: ["executing", "cancelled"],
  executing: ["succeeded", "failed", "unknown", "partial"],
  unknown: ["reconciling"],
  reconciling: ["succeeded", "failed", "manual_review", "queued"],
  partial: ["reconciling", "manual_review"],
  manual_review: ["succeeded", "failed", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: []
};

export const CRAWL_TRANSITIONS: Record<string, string[]> = {
  planned: ["running", "cancelled"],
  running: ["pausing", "completed", "cancelled", "failed"],
  pausing: ["paused", "cancelled"],
  paused: ["running", "cancelled"],
  completed: [],
  cancelled: [],
  failed: []
};

export const APPROVAL_TRANSITIONS: Record<string, string[]> = {
  pending: ["approved", "rejected", "expired", "revoked", "invalidated"],
  approved: ["expired", "revoked", "invalidated"],
  rejected: [],
  expired: [],
  revoked: [],
  invalidated: []
};

export const LESSON_TRANSITIONS: Record<string, string[]> = {
  candidate: ["reviewed", "revoked"],
  reviewed: ["approved", "revoked", "candidate"],
  approved: ["active", "revoked"],
  active: ["expired", "revoked"],
  expired: [],
  revoked: []
};

export const SOURCE_TRANSITIONS: Record<string, string[]> = {
  imported: ["parsed", "revoked"],
  parsed: ["reviewed", "revoked"],
  reviewed: ["active", "revoked"],
  active: ["superseded", "revoked"],
  superseded: [],
  revoked: []
};

export const CONTENT_TRANSITIONS: Record<string, string[]> = {
  idea: ["brief_draft", "archived"],
  brief_draft: ["brief_approved", "archived"],
  brief_approved: ["drafting", "brief_draft", "archived"],
  drafting: ["factual_review", "archived"],
  factual_review: ["editorial_review", "changes_requested"],
  editorial_review: ["approved", "changes_requested"],
  changes_requested: ["drafting", "factual_review"],
  approved: ["scheduled", "publishing", "drafting"],
  scheduled: ["publishing", "approved"],
  publishing: ["published_verified", "approved", "monitoring"],
  published_verified: ["monitoring", "refresh_candidate"],
  monitoring: ["refresh_candidate", "archived"],
  refresh_candidate: ["drafting", "monitoring", "archived"],
  archived: []
};

export const SCHEDULE_TRANSITIONS: Record<string, string[]> = {
  planned: ["approved", "cancelled"],
  approved: ["scheduled_local", "cancelled"],
  scheduled_local: ["accepted_remote", "cancelled", "failed"],
  accepted_remote: ["published_verified", "failed", "cancelled"],
  published_verified: [],
  cancelled: [],
  failed: []
};

export class TransitionError extends Error {
  constructor(public machine: string, public from: string, public to: string) {
    super(`Không cho phép chuyển ${machine} từ "${from}" sang "${to}"`);
  }
}

export function canTransition(table: Record<string, string[]>, from: string, to: string): boolean {
  return (table[from] ?? []).includes(to);
}

export function assertTransition(machine: string, table: Record<string, string[]>, from: string, to: string): void {
  if (!canTransition(table, from, to)) throw new TransitionError(machine, from, to);
}
