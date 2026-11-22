/** Quyết định Idempotency-Key: cùng key + cùng payload → replay; khác payload → conflict. */
export type IdemDecision = { kind: "new" } | { kind: "replay" } | { kind: "conflict" } | { kind: "in_progress" };

export function decideIdempotency(existing: { request_hash: string; completed: boolean } | null, requestHash: string): IdemDecision {
  if (!existing) return { kind: "new" };
  if (existing.request_hash !== requestHash) return { kind: "conflict" };
  return existing.completed ? { kind: "replay" } : { kind: "in_progress" };
}

/** Khoá logic của một lệnh ghi upstream: cùng tenant/changeset/operation/target luôn ra cùng khoá. */
export function commandKey(p: { tenant_id: string; changeset_id: string; operation: string; target_id: string; payload_hash: string }): string {
  return `cmd:${p.tenant_id}:${p.changeset_id}:${p.operation}:${p.target_id}:${p.payload_hash.slice(-16)}`;
}
