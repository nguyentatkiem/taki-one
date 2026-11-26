import { one, q, tx, type Db } from './db';
import { redact } from './audit';

/**
 * Hàng đợi bền trên Postgres (đặc tả mục 18): API chỉ tạo job, worker thực thi.
 * Giao nhận có thể lặp nên handler phải idempotent; lease + heartbeat phát hiện worker chết.
 */
export type Job = {
  id: string;
  workspace_id: string | null;
  kind: string;
  payload: any;
  status: string;
  attempts: number;
  max_attempts: number;
  dedupe_key: string | null;
  correlation_id: string | null;
};

export async function enqueue(
  db: Db,
  j: { workspace_id: string | null; kind: string; payload?: unknown; dedupe_key?: string; run_at?: Date; max_attempts?: number; correlation_id?: string | null },
): Promise<{ id: string; deduped: boolean }> {
  const row = await one<{ id: string; inserted: boolean }>(
    db,
    `insert into jobs (workspace_id, kind, payload, dedupe_key, run_at, max_attempts, correlation_id)
     values ($1,$2,$3,$4,coalesce($5, now()),$6,$7)
     on conflict (dedupe_key) do update set updated_at = jobs.updated_at
     returning id, (xmax = 0) as inserted`,
    [j.workspace_id, j.kind, JSON.stringify(j.payload ?? {}), j.dedupe_key ?? null, j.run_at ?? null, j.max_attempts ?? 3, j.correlation_id ?? null],
  );
  return { id: row!.id, deduped: !row!.inserted };
}

/** Nhận job sẵn sàng bằng FOR UPDATE SKIP LOCKED; hai worker không nhận trùng một job. */
export async function claimJobs(db: Db, workerId: string, opts: { limit?: number; leaseSeconds?: number; kinds?: string[] } = {}): Promise<Job[]> {
  const lease = opts.leaseSeconds ?? 60;
  return tx(db, async (c) => {
    const rows = await q<Job>(
      c,
      `with picked as (
         select id from jobs
          where status = 'queued' and run_at <= now() ${opts.kinds?.length ? 'and kind = any($3)' : ''}
          order by run_at
          limit $2
          for update skip locked)
       update jobs j set status = 'running', attempts = j.attempts + 1, lease_owner = $1,
              lease_expires_at = now() + make_interval(secs => ${lease}), heartbeat_at = now(), updated_at = now()
         from picked where j.id = picked.id
       returning j.*`,
      opts.kinds?.length ? [workerId, opts.limit ?? 5, opts.kinds] : [workerId, opts.limit ?? 5],
    );
    return rows;
  });
}

export async function heartbeat(db: Db, jobId: string, workerId: string, leaseSeconds = 60) {
  await q(db, `update jobs set heartbeat_at = now(), lease_expires_at = now() + make_interval(secs => $3) where id = $1 and lease_owner = $2 and status = 'running'`, [jobId, workerId, leaseSeconds]);
}

/** Chỉ commit kết quả một lần: điều kiện lease_owner đảm bảo worker mất lease không ghi đè. */
export async function completeJob(db: Db, jobId: string, workerId: string, result: unknown = null): Promise<boolean> {
  const r = await q(db, `update jobs set status = 'succeeded', result = $3, lease_owner = null, lease_expires_at = null, updated_at = now() where id = $1 and lease_owner = $2 and status = 'running' returning id`, [jobId, workerId, JSON.stringify(redact(result))]);
  return r.length === 1;
}

/** Thử lại tối đa theo max_attempts, backoff có jitter; lỗi input/quyền không tự thử lại. */
export async function failJob(db: Db, job: Job, workerId: string, err: { message: string; code?: string; retryable?: boolean; retry_after_s?: number }) {
  const retry = err.retryable !== false && job.attempts < job.max_attempts;
  const base = err.retry_after_s ?? Math.min(300, 5 * 2 ** (job.attempts - 1));
  const delay = base + Math.random() * base * 0.3;
  await q(
    db,
    `update jobs set status = $3, last_error = $4, run_at = case when $3 = 'queued' then now() + make_interval(secs => $5) else run_at end,
            lease_owner = null, lease_expires_at = null, updated_at = now()
      where id = $1 and lease_owner = $2`,
    [job.id, workerId, retry ? 'queued' : 'failed', JSON.stringify(redact(err)), delay],
  );
  return retry;
}

/** Phục hồi job có lease hết hạn (worker chết): đưa về hàng đợi, không mất nhiệm vụ. */
export async function recoverExpiredLeases(db: Db): Promise<number> {
  const r = await q(db, `update jobs set status = case when attempts >= max_attempts then 'dead' else 'queued' end,
     lease_owner = null, lease_expires_at = null, run_at = now(), updated_at = now(),
     last_error = jsonb_build_object('message', 'Lease hết hạn, worker có thể đã dừng')
   where status = 'running' and lease_expires_at < now() returning id`);
  return r.length;
}

export async function cancelJobs(db: Db, where: { kind?: string; payloadKey: string; value: string }) {
  await q(db, `update jobs set status = 'canceled', updated_at = now() where status = 'queued' and ($1::text is null or kind = $1) and payload->>$2 = $3`, [where.kind ?? null, where.payloadKey, where.value]);
}
