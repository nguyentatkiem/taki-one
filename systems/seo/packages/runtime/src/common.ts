/**
 * Hạ tầng runtime: audit bất biến, transactional outbox, hàng đợi job trên Postgres
 * (SKIP LOCKED + lease + fence token), kiểm tra scope của job trước khi chạy (T004).
 */
import type { Db, Queryable } from "@taki/db";
import type { Clock } from "@taki/domain";
import { newId } from "@taki/domain";
import { redact } from "@taki/domain/hash";

export interface RuntimeDeps {
  db: Db;
  clock: Clock;
  workerId: string;
  appMode: "demo" | "live";
  live: { gsc: boolean; ga4: boolean; wordpress: boolean; crawl: boolean };
  aiProvider?: "demo" | "claude";
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

function redactJson(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  return JSON.parse(redact(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x))));
}

export async function writeAudit(q: Queryable, a: { tenant_id: string; project_id?: string | null; actor_id: string; actor_name?: string | null; actor_type?: "user" | "agent" | "system"; action: string; object_type: string; object_id: string; summary: string; before?: unknown; after?: unknown; trace_id: string; at: string }) {
  await q.query(
    "INSERT INTO audit_events (id, tenant_id, project_id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, before_redacted, after_redacted, trace_id, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
    [newId("aud"), a.tenant_id, a.project_id ?? null, a.actor_id, a.actor_name ?? null, a.actor_type ?? "user", a.action, a.object_type, a.object_id, redact(a.summary), JSON.stringify(redactJson(a.before ?? null)), JSON.stringify(redactJson(a.after ?? null)), a.trace_id, a.at]
  );
}

export async function writeOutbox(q: Queryable, e: { tenant_id: string; project_id?: string | null; aggregate_type: string; aggregate_id: string; aggregate_version?: number; type: string; payload: unknown; correlation_id: string; at: string }) {
  await q.query(
    "INSERT INTO outbox_events (id, tenant_id, project_id, aggregate_type, aggregate_id, aggregate_version, type, schema_version, correlation_id, payload, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9,$10)",
    [newId("evt"), e.tenant_id, e.project_id ?? null, e.aggregate_type, e.aggregate_id, e.aggregate_version ?? 1, e.type, e.correlation_id, JSON.stringify(e.payload ?? {}), e.at]
  );
}

export type Queue = "sync" | "crawl" | "publish" | "agent" | "report" | "outbox" | "evaluator";

export async function enqueueJob(q: Queryable, j: { tenant_id: string; project_id?: string | null; queue: Queue; kind: string; payload: unknown; dedupe_key: string; correlation_id: string; run_after: string; priority?: number; max_attempts?: number; created_by?: string }): Promise<{ id: string; created: boolean }> {
  const id = newId("job");
  const r = await q.query<{ id: string }>(
    `INSERT INTO jobs (id, tenant_id, project_id, queue, kind, payload, dedupe_key, state, priority, attempts, max_attempts, run_after, fence_token, correlation_id, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8,0,$9,$10,0,$11,$12,$10,$10) ON CONFLICT (queue, dedupe_key) DO NOTHING RETURNING id`,
    [id, j.tenant_id, j.project_id ?? null, j.queue, j.kind, JSON.stringify(j.payload ?? {}), j.dedupe_key, j.priority ?? 5, j.max_attempts ?? 5, j.run_after, j.correlation_id, j.created_by ?? null]
  );
  if (r.rows[0]) return { id: r.rows[0].id, created: true };
  const ex = await q.query<{ id: string }>("SELECT id FROM jobs WHERE queue = $1 AND dedupe_key = $2", [j.queue, j.dedupe_key]);
  return { id: ex.rows[0]?.id ?? id, created: false };
}

export interface ClaimedJob {
  id: string;
  tenant_id: string;
  project_id: string | null;
  queue: string;
  kind: string;
  payload: Record<string, any>;
  attempts: number;
  max_attempts: number;
  fence_token: number;
  correlation_id: string;
}

/** Lấy job sẵn sàng hoặc job có lease hết hạn (worker chết). Tăng fence token mỗi lần claim. */
export async function claimJobs(deps: RuntimeDeps, queue: Queue, limit = 10, leaseSeconds = 120): Promise<ClaimedJob[]> {
  const now = deps.clock.nowIso();
  const leaseUntil = new Date(deps.clock.now().getTime() + leaseSeconds * 1000).toISOString();
  const r = await deps.db.systemTx((q) =>
    q.query<ClaimedJob>(
      `UPDATE jobs SET state = 'running', lease_owner = $1, lease_until = $2, attempts = attempts + 1, fence_token = fence_token + 1, updated_at = $4
       WHERE id IN (
         SELECT id FROM jobs WHERE queue = $3 AND ((state = 'queued' AND run_after <= $4) OR (state = 'running' AND lease_until < $4))
         ORDER BY priority, run_after LIMIT $5 FOR UPDATE SKIP LOCKED)
       RETURNING id, tenant_id, project_id, queue, kind, payload, attempts, max_attempts, fence_token::int AS fence_token, correlation_id`,
      [deps.workerId, leaseUntil, queue, now, limit]
    )
  );
  return r.rows;
}

export type JobOutcome = { state: "done"; result?: unknown } | { state: "retry"; run_after: string; error: string; retry_class?: string } | { state: "failed" | "dead" | "invalid_scope" | "blocked" | "cancelled"; error: string };

/** Kết thúc job, chỉ khi còn giữ đúng fence token (worker cũ hết lease không ghi đè). */
export async function finishJob(deps: RuntimeDeps, job: ClaimedJob, outcome: JobOutcome): Promise<boolean> {
  const now = deps.clock.nowIso();
  if (outcome.state === "retry") {
    const r = await deps.db.system.query("UPDATE jobs SET state = 'queued', run_after = $3, last_error = $4, retry_class = $5, lease_owner = NULL, lease_until = NULL, updated_at = $6 WHERE id = $1 AND fence_token = $2 RETURNING id", [job.id, job.fence_token, outcome.run_after, redact(outcome.error), outcome.retry_class ?? null, now]);
    return r.rows.length > 0;
  }
  const r = await deps.db.system.query("UPDATE jobs SET state = $3, last_error = $4, result = $5, lease_owner = NULL, lease_until = NULL, updated_at = $6 WHERE id = $1 AND fence_token = $2 RETURNING id", [job.id, job.fence_token, outcome.state, "error" in outcome ? redact(outcome.error) : null, JSON.stringify("result" in outcome ? outcome.result ?? null : null), now]);
  return r.rows.length > 0;
}

/**
 * Kiểm tra job thuộc đúng tenant với target trước khi chạy (T004). Đọc target trong ngữ cảnh RLS của tenant
 * của job: nếu target thuộc tenant khác thì không thấy dòng nào.
 */
export async function assertJobScope(deps: RuntimeDeps, job: ClaimedJob, table: string, id: string): Promise<boolean> {
  const allowed = new Set(["action_commands", "changesets", "connections", "crawl_runs", "agent_runs", "visibility_runs", "report_runs", "experiments", "sync_jobs", "content_items"]);
  if (!allowed.has(table)) throw new Error(`Bảng ${table} không trong danh sách kiểm tra scope`);
  const rows = await deps.db.tq(job.tenant_id, `SELECT id FROM ${table} WHERE id = $1`, [id]);
  return rows.length === 1;
}

export function addSeconds(iso: string, s: number): string {
  return new Date(new Date(iso).getTime() + s * 1000).toISOString();
}

/** Backoff có jitter, tôn trọng Retry-After của provider (T013). */
export function backoff(attempt: number, retryAfterS?: number | null, rand = Math.random): number {
  const base = Math.min(300, 2 ** Math.min(attempt, 8));
  const jit = base * (0.5 + rand());
  return Math.max(retryAfterS ?? 0, Math.round(jit));
}
