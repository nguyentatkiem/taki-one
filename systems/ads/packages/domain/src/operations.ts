/**
 * Trạng thái thao tác nền tảng. HTTP 200 không đồng nghĩa VERIFIED; timeout là UNKNOWN
 * và phải đối soát trước khi retry (đặc tả mục 13, T32, T38).
 */
import type { OperationState } from "@taki/contracts";

export type ExecuteOutcome =
  | { kind: "accepted"; receipt: string; pending_review?: boolean }
  | { kind: "rejected"; error_class: "auth" | "permissions" | "validation" | "policy"; message: string }
  | { kind: "rate_limited"; retry_after_s: number }
  | { kind: "timeout" }
  | { kind: "transient"; message: string };

export function stateAfterExecute(o: ExecuteOutcome): OperationState {
  switch (o.kind) {
    case "accepted": return o.pending_review ? "PENDING_REVIEW" : "SUBMITTED";
    case "rejected": return "FAILED";
    case "rate_limited": return "QUEUED";
    case "timeout": return "UNKNOWN";
    case "transient": return "UNKNOWN";
  }
}

/** Đối soát: đọc trạng thái hiện tại trên nền tảng và so với giá trị mong muốn. */
export function stateAfterReconcile(current: Record<string, unknown> | null, desired: Record<string, unknown>, attempts: number, maxAttempts = 5): OperationState {
  if (current === null) return attempts >= maxAttempts ? "MANUAL_REVIEW" : "RECONCILING";
  const matches = Object.entries(desired).every(([k, v]) => String(current[k]) === String(v));
  if (matches) return "VERIFIED";
  return attempts >= maxAttempts ? "MANUAL_REVIEW" : "RECONCILING";
}

/** Backoff có jitter, giới hạn trần. */
export function backoffSeconds(attempt: number, base = 2, cap = 300, rand = Math.random): number {
  const exp = Math.min(cap, base * 2 ** attempt);
  return Math.round(exp / 2 + rand() * (exp / 2));
}

export const TERMINAL_OPERATION_STATES: OperationState[] = ["VERIFIED", "FAILED", "BLOCKED", "MANUAL_REVIEW", "CANCELLED"];
