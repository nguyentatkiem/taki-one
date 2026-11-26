import { claimJobs, completeJob, failJob, heartbeat, type Pool } from '@tva/domain';
import { AdapterError } from '@tva/adapters';
import { DomainError } from '@tva/domain';
import { handlers, tickers } from './registry';

/**
 * Vòng worker: nhận job bằng lease, gửi heartbeat, commit kết quả một lần.
 * Khởi động lại worker không mất nhiệm vụ: job đang chạy hết lease sẽ được phục hồi.
 */
export async function runWorker(pool: Pool, opts: { workerId: string; concurrency?: number; pollMs?: number; signal?: AbortSignal; once?: boolean }) {
  const concurrency = opts.concurrency ?? 2;
  const lastTick = new Map<string, number>();
  let active = 0;
  const running = new Set<Promise<void>>();

  const process = async (job: Awaited<ReturnType<typeof claimJobs>>[number]) => {
    const handler = handlers.get(job.kind);
    const hb = setInterval(() => heartbeat(pool, job.id, opts.workerId).catch(() => {}), 20_000);
    try {
      if (!handler) throw new DomainError('business_rule', `Không có handler cho job ${job.kind}`);
      const result = await handler(job, { pool, workerId: opts.workerId });
      await completeJob(pool, job.id, opts.workerId, result ?? null);
    } catch (e) {
      const retryable = e instanceof AdapterError ? e.retryable : e instanceof DomainError ? e.retryable : true;
      await failJob(pool, job, opts.workerId, {
        message: (e as Error).message,
        code: e instanceof DomainError ? e.code : e instanceof AdapterError ? e.kind : 'internal',
        retryable,
        retry_after_s: e instanceof AdapterError ? e.retry_after_s : undefined,
      });
    } finally {
      clearInterval(hb);
    }
  };

  while (!opts.signal?.aborted) {
    const now = Date.now();
    for (const t of tickers) {
      if (now - (lastTick.get(t.name) ?? 0) >= t.everyMs) {
        lastTick.set(t.name, now);
        await t.run({ pool, workerId: opts.workerId }).catch((e) => console.error(`[ticker ${t.name}]`, (e as Error).message));
      }
    }
    const free = concurrency - active;
    if (free > 0) {
      const jobs = await claimJobs(pool, opts.workerId, { limit: free }).catch((e) => {
        console.error('[claim]', (e as Error).message);
        return [];
      });
      for (const job of jobs) {
        active++;
        const p = process(job).finally(() => {
          active--;
          running.delete(p);
        });
        running.add(p);
      }
    }
    if (opts.once) {
      await Promise.all(running);
      return;
    }
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 1000));
  }
  await Promise.all(running);
}
