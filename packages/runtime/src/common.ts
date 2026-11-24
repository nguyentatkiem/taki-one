/**
 * Hạ tầng runtime: audit append-only, transactional outbox, hàng đợi job trên Postgres
 * (SKIP LOCKED + lease + fence token). Worker kiểm tra lại scope/quyền ngay trước side effect (T008, T110).
 */
import type { Db, Queryable } from "@taki/db";
import type { Clock } from "@taki/domain";
import { newId, scrubTelemetry } from "@taki/domain";
import { redact } from "@taki/domain/hash";

export interface RuntimeDeps {
  db: Db;
  clock: Clock;
  workerId: string;
  appMode: "demo" | "live";
  aiProvider?: "demo" | "claude";
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

/** Audit không chứa bí mật/PII đầy đủ: before/after đi qua scrubTelemetry (bỏ trường lương, tài khoản, định danh). */
export async function writeAudit(q: Queryable, a: { tenant_id: string; legal_entity_id?: string | null; actor_id: string; actor_name?: string | null; actor_type?: "user" | "agent" | "system"; action: string; object_type: string; object_id: string; summary: string; reason?: string | null; before?: unknown; after?: unknown; trace_id: string; at: string; outcome?: "allowed" | "denied" }) {
  await q.query(
    "INSERT INTO audit_events (id, tenant_id, legal_entity_id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, before_redacted, after_redacted, outcome, trace_id, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)",
    [newId("aud"), a.tenant_id, a.legal_entity_id ?? null, a.actor_id, a.actor_name ?? null, a.actor_type ?? "user", a.action, a.object_type, a.object_id, redact(a.summary), a.reason ?? null, JSON.stringify(scrubTelemetry(a.before ?? null)), JSON.stringify(scrubTelemetry(a.after ?? null)), a.outcome ?? "allowed", a.trace_id, a.at]
  );
}

/** Sự kiện domain (đặc tả mục 15): chỉ mang id/phiên bản/snapshot tối thiểu, không nhúng tài khoản hay dữ liệu nhạy cảm. */
export async function writeOutbox(q: Queryable, e: { tenant_id: string; legal_entity_id?: string | null; aggregate_type: string; aggregate_id: string; aggregate_version?: number; type: string; payload: unknown; correlation_id: string; causation_id?: string | null; actor_ref?: string | null; at: string }): Promise<void> {
  await q.query(
    "INSERT INTO outbox_events (id, tenant_id, legal_entity_id, aggregate_type, aggregate_id, aggregate_version, type, schema_version, correlation_id, causation_id, actor_ref, payload, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9,$10,$11,$12)",
    [newId("evt"), e.tenant_id, e.legal_entity_id ?? null, e.aggregate_type, e.aggregate_id, e.aggregate_version ?? 1, e.type, e.correlation_id, e.causation_id ?? null, e.actor_ref ?? null, JSON.stringify(e.payload ?? {}), e.at]
  );
}

export const QUEUES = ["notify", "ai", "report", "maintenance", "integration", "import", "outbox"] as const;
export type Queue = (typeof QUEUES)[number];

export async function enqueueJob(q: Queryable, j: { tenant_id: string; legal_entity_id?: string | null; queue: Queue; kind: string; payload: unknown; dedupe_key: string; correlation_id: string; run_after: string; priority?: number; max_attempts?: number; created_by?: string; deadline?: string | null }): Promise<{ id: string; created: boolean }> {
  const id = newId("job");
  const r = await q.query<{ id: string }>(
    `INSERT INTO jobs (id, tenant_id, legal_entity_id, queue, kind, payload, dedupe_key, state, priority, attempts, max_attempts, run_after, deadline, fence_token, correlation_id, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8,0,$9,$10,$11,0,$12,$13,$10,$10) ON CONFLICT (queue, dedupe_key) DO NOTHING RETURNING id`,
    [id, j.tenant_id, j.legal_entity_id ?? null, j.queue, j.kind, JSON.stringify(j.payload ?? {}), j.dedupe_key, j.priority ?? 5, j.max_attempts ?? 5, j.run_after, j.deadline ?? null, j.correlation_id, j.created_by ?? null]
  );
  if (r.rows[0]) return { id: r.rows[0].id, created: true };
  const ex = await q.query<{ id: string }>("SELECT id FROM jobs WHERE queue = $1 AND dedupe_key = $2", [j.queue, j.dedupe_key]);
  return { id: ex.rows[0]?.id ?? id, created: false };
}

export interface ClaimedJob {
  id: string;
  tenant_id: string;
  legal_entity_id: string | null;
  queue: string;
  kind: string;
  payload: Record<string, any>;
  attempts: number;
  max_attempts: number;
  fence_token: number;
  correlation_id: string;
  created_by: string | null;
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
       RETURNING id, tenant_id, legal_entity_id, queue, kind, payload, attempts, max_attempts, fence_token::int AS fence_token, correlation_id, created_by`,
      [deps.workerId, leaseUntil, queue, now, limit]
    )
  );
  return r.rows;
}

export type JobOutcome = { state: "done"; result?: unknown } | { state: "retry"; run_after: string; error: string; retry_class?: string } | { state: "failed" | "dead" | "invalid_scope" | "blocked" | "cancelled"; error: string; result?: unknown };

/** Kết thúc job, chỉ khi còn giữ đúng fence token (worker cũ hết lease không ghi đè kết quả, T110). */
export async function finishJob(deps: RuntimeDeps, job: ClaimedJob, outcome: JobOutcome): Promise<boolean> {
  const now = deps.clock.nowIso();
  if (outcome.state === "retry") {
    const r = await deps.db.system.query("UPDATE jobs SET state = 'queued', run_after = $3, last_error = $4, retry_class = $5, lease_owner = NULL, lease_until = NULL, updated_at = $6 WHERE id = $1 AND fence_token = $2 RETURNING id", [job.id, job.fence_token, outcome.run_after, redact(outcome.error), outcome.retry_class ?? null, now]);
    return r.rows.length > 0;
  }
  const result = "result" in outcome ? outcome.result ?? null : null;
  const r = await deps.db.system.query("UPDATE jobs SET state = $3, last_error = $4, result = $5, lease_owner = NULL, lease_until = NULL, updated_at = $6 WHERE id = $1 AND fence_token = $2 RETURNING id", [job.id, job.fence_token, outcome.state, "error" in outcome ? redact(outcome.error) : null, JSON.stringify(result), now]);
  return r.rows.length > 0;
}

/** Fence check trước khi commit kết quả: job còn thuộc worker này với đúng fence token. */
export async function stillOwns(deps: RuntimeDeps, job: ClaimedJob): Promise<boolean> {
  const r = await deps.db.system.query("SELECT 1 FROM jobs WHERE id = $1 AND fence_token = $2 AND state = 'running'", [job.id, job.fence_token]);
  return r.rows.length === 1;
}

export function addSeconds(iso: string, s: number): string {
  return new Date(new Date(iso).getTime() + s * 1000).toISOString();
}

/** Backoff có jitter. */
export function backoff(attempt: number, retryAfterS?: number | null, rand = Math.random): number {
  const base = Math.min(300, 2 ** Math.min(attempt, 8));
  const jit = base * (0.5 + rand());
  return Math.max(retryAfterS ?? 0, Math.round(jit));
}

// ---------- registry handler ----------

export type JobHandler = (deps: RuntimeDeps, job: ClaimedJob) => Promise<JobOutcome>;
const HANDLERS = new Map<string, JobHandler>();

/** Module đăng ký handler theo `queue:kind`. Worker riêng tiến trình import cùng registry (apps/api/src/jobs.ts). */
export function registerJobHandler(queue: Queue, kind: string, handler: JobHandler): void {
  HANDLERS.set(`${queue}:${kind}`, handler);
}

export function handlerFor(queue: string, kind: string): JobHandler | undefined {
  return HANDLERS.get(`${queue}:${kind}`);
}

export function registeredHandlers(): string[] {
  return [...HANDLERS.keys()].sort();
}
