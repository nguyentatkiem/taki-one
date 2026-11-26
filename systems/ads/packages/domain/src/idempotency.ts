/**
 * Idempotency (đặc tả mục 19, T29, T30). Cùng key + cùng body → trả lại kết quả cũ;
 * cùng key khác body → 409 IDEMPOTENCY_CONFLICT.
 */
export type IdempotencyDecision = { kind: "new" } | { kind: "replay" } | { kind: "conflict" } | { kind: "in_progress" };

export function decideIdempotency(existing: { request_hash: string; completed: boolean } | null, requestHash: string): IdempotencyDecision {
  if (!existing) return { kind: "new" };
  if (existing.request_hash !== requestHash) return { kind: "conflict" };
  if (!existing.completed) return { kind: "in_progress" };
  return { kind: "replay" };
}
