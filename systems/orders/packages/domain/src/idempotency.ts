/** Quyết định Idempotency-Key: cùng key + cùng payload → replay; khác payload → conflict (409). */
export type IdemDecision = { kind: "new" } | { kind: "replay" } | { kind: "conflict" } | { kind: "in_progress" };

export function decideIdempotency(existing: { request_hash: string; completed: boolean } | null, requestHash: string): IdemDecision {
  if (!existing) return { kind: "new" };
  if (existing.request_hash !== requestHash) return { kind: "conflict" };
  return existing.completed ? { kind: "replay" } : { kind: "in_progress" };
}
