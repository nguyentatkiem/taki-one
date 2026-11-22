import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimJobs, enqueue, recoverExpiredLeases, type Pool } from '@tva/domain';
import { registerHandler, runWorker } from '../../apps/worker/src/index';
import { setupTestDb } from '../helpers';
import { WS } from '../factories';

let pool: Pool;
const done: string[] = [];
beforeAll(async () => {
  ({ pool } = await setupTestDb('core_worker'));
  registerHandler('test.once', async (job) => {
    done.push(job.payload.n);
    return { ok: true };
  });
});
afterAll(async () => pool?.end());

describe('worker: lease, heartbeat, phục hồi (mục 18, Definition of Done)', () => {
  it('worker chết giữa chừng: lease hết hạn thì job về hàng đợi, worker khác làm xong đúng một lần', async () => {
    const { id } = await enqueue(pool, { workspace_id: WS, kind: 'test.once', payload: { n: 'job-1' } });
    // worker A nhận job rồi "chết" (không complete, không heartbeat)
    const [claimed] = await claimJobs(pool, 'worker-A', { kinds: ['test.once'], leaseSeconds: 60 });
    expect(claimed.id).toBe(id);
    // worker B không nhận được job đang có lease
    expect(await claimJobs(pool, 'worker-B', { kinds: ['test.once'] })).toHaveLength(0);
    // giả lập lease hết hạn
    await pool.query(`update jobs set lease_expires_at = now() - interval '1 second' where id = $1`, [id]);
    expect(await recoverExpiredLeases(pool)).toBe(1);
    await runWorker(pool, { workerId: 'worker-B', once: true });
    const row = (await pool.query(`select status, attempts from jobs where id = $1`, [id])).rows[0];
    expect(row.status).toBe('succeeded');
    expect(row.attempts).toBe(2);
    expect(done.filter((n) => n === 'job-1')).toHaveLength(1);
  });

  it('worker mất lease không ghi đè kết quả của worker khác', async () => {
    const { id } = await enqueue(pool, { workspace_id: WS, kind: 'test.once', payload: { n: 'job-2' } });
    await claimJobs(pool, 'worker-A', { kinds: ['test.once'] });
    await pool.query(`update jobs set lease_expires_at = now() - interval '1 second' where id = $1`, [id]);
    await recoverExpiredLeases(pool);
    await runWorker(pool, { workerId: 'worker-B', once: true });
    const { completeJob } = await import('@tva/domain');
    expect(await completeJob(pool, id, 'worker-A', { stale: true })).toBe(false);
    const row = (await pool.query(`select result from jobs where id = $1`, [id])).rows[0];
    expect(row.result).toEqual({ ok: true });
  });

  it('dedupe_key: gửi cùng khoá hai lần chỉ tạo một job', async () => {
    const a = await enqueue(pool, { workspace_id: WS, kind: 'test.once', payload: { n: 'x' }, dedupe_key: 'same-key' });
    const b = await enqueue(pool, { workspace_id: WS, kind: 'test.once', payload: { n: 'x' }, dedupe_key: 'same-key' });
    expect(b.id).toBe(a.id);
    expect(b.deduped).toBe(true);
  });
});
