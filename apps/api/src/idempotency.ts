import type { FastifyRequest } from 'fastify';
import { DomainError, one, q, tx, type Db } from '@tva/domain';

/**
 * Khoá chống gửi lặp: cùng (workspace, scope, key) chỉ thực thi một lần, lần sau trả lại kết quả cũ.
 * Key lấy từ header Idempotency-Key (bắt buộc với thao tác như giao việc).
 */
export function idempotencyKey(req: FastifyRequest, required = true): string | null {
  const k = (req.headers['idempotency-key'] as string | undefined)?.trim();
  if (!k && required) throw new DomainError('validation_failed', 'Thiếu header Idempotency-Key', { fieldErrors: { 'Idempotency-Key': 'Bắt buộc' } });
  if (k && (k.length < 8 || k.length > 200)) throw new DomainError('validation_failed', 'Idempotency-Key không hợp lệ');
  return k ?? null;
}

export async function withIdempotency<T>(db: Db, ws: string, scope: string, key: string, fn: (c: Db) => Promise<T>): Promise<{ result: T; replayed: boolean }> {
  return tx(db, async (c) => {
    await c.query(`select pg_advisory_xact_lock(hashtext($1))`, [`idem:${ws}:${scope}:${key}`]);
    const prev = await one<{ response: T }>(c, `select response from idempotency_keys where workspace_id = $1 and scope = $2 and key = $3`, [ws, scope, key]);
    if (prev) return { result: prev.response, replayed: true };
    const result = await fn(c);
    await q(c, `insert into idempotency_keys (workspace_id, scope, key, response) values ($1,$2,$3,$4)`, [ws, scope, key, JSON.stringify(result)]);
    return { result, replayed: false };
  });
}

/** Kiểm tra expected_revision: bản server đã đổi thì trả 409 kèm bản hiện tại để so sánh. */
export function assertRevision(current: { revision: number } & Record<string, unknown>, expected: number | undefined | null) {
  if (expected == null) throw new DomainError('validation_failed', 'Thiếu expected_revision', { fieldErrors: { expected_revision: 'Bắt buộc' } });
  if (Number(current.revision) !== Number(expected)) {
    throw new DomainError('revision_conflict', 'Bản ghi đã được người khác thay đổi. Hãy tải lại hoặc so sánh trước khi lưu.', { details: { current } });
  }
}
