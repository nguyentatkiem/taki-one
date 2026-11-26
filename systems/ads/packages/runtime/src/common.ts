import type { Db, Queryable } from "@taki/db";
import type { Clock } from "@taki/domain";
import { newId } from "@taki/domain";
import type { DemoPlatformStore, AdapterConfig } from "@taki/connectors";

export interface RuntimeDeps {
  db: Db;
  clock: Clock;
  adapterConfig: AdapterConfig;
  workerId: string;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export function dbPlatformStore(db: Db): DemoPlatformStore {
  return {
    async get(provider, externalId) {
      const r = await db.system.query<{ state: Record<string, unknown>; faults: Record<string, unknown> }>("SELECT state, faults FROM demo_platform_state WHERE provider = $1 AND external_id = $2", [provider, externalId]);
      return r.rows[0] ?? null;
    },
    async put(provider, externalId, state, faults) {
      await db.system.query(
        "INSERT INTO demo_platform_state (provider, external_id, state, faults, updated_at) VALUES ($1,$2,$3,$4, now()) ON CONFLICT (provider, external_id) DO UPDATE SET state = EXCLUDED.state, faults = EXCLUDED.faults, updated_at = now()",
        [provider, externalId, JSON.stringify(state), JSON.stringify(faults)]
      );
    }
  };
}

export async function writeAudit(q: Queryable, a: { tenant_id: string; actor: string; actor_name?: string | null; action: string; object_type: string; object_id: string; summary: string; correlation_id: string; request_id?: string | null; before_hash?: string | null; after_hash?: string | null; at: string }) {
  await q.query(
    "INSERT INTO audit_events (id, tenant_id, actor, actor_name, action, object_type, object_id, before_hash, after_hash, summary, correlation_id, request_id, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    [newId("aud"), a.tenant_id, a.actor, a.actor_name ?? null, a.action, a.object_type, a.object_id, a.before_hash ?? null, a.after_hash ?? null, a.summary, a.correlation_id, a.request_id ?? null, a.at]
  );
}

export async function writeOutbox(q: Queryable, e: { tenant_id: string; topic: string; aggregate_id: string; payload: unknown; correlation_id: string; at: string }) {
  await q.query("INSERT INTO outbox_events (id, tenant_id, topic, aggregate_id, payload_version, payload, correlation_id, occurred_at) VALUES ($1,$2,$3,$4,1,$5,$6,$7)", [
    newId("evt"), e.tenant_id, e.topic, e.aggregate_id, JSON.stringify(e.payload), e.correlation_id, e.at
  ]);
}

export async function enqueueJob(q: Queryable, j: { tenant_id: string; queue: "actions" | "sync" | "reports"; kind: string; payload: unknown; idempotency_key: string; correlation_id: string; run_after: string }) {
  await q.query(
    `INSERT INTO jobs (id, tenant_id, queue, kind, payload, idempotency_key, correlation_id, state, run_after, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8,$8,$8) ON CONFLICT (queue, idempotency_key) DO NOTHING`,
    [newId("job"), j.tenant_id, j.queue, j.kind, JSON.stringify(j.payload), j.idempotency_key, j.correlation_id, j.run_after]
  );
}

export interface ClaimedJob {
  id: string;
  tenant_id: string;
  queue: string;
  kind: string;
  payload: Record<string, any>;
  attempts: number;
  max_attempts: number;
  correlation_id: string;
}

/** Lấy job sẵn sàng (hoặc job có lease hết hạn do worker chết) bằng SKIP LOCKED. */
export async function claimJobs(deps: RuntimeDeps, queue: string, limit = 10): Promise<ClaimedJob[]> {
  const now = deps.clock.nowIso();
  const leaseUntil = new Date(deps.clock.now().getTime() + 60_000).toISOString();
  const r = await deps.db.systemTx((q) =>
    q.query<ClaimedJob>(
      `UPDATE jobs SET state = 'running', lease_owner = $1, lease_until = $2, attempts = attempts + 1, updated_at = $4
       WHERE id IN (
         SELECT id FROM jobs WHERE queue = $3 AND ((state = 'queued' AND run_after <= $4) OR (state = 'running' AND lease_until < $4))
         ORDER BY run_after LIMIT $5 FOR UPDATE SKIP LOCKED)
       RETURNING id, tenant_id, queue, kind, payload, attempts, max_attempts, correlation_id`,
      [deps.workerId, leaseUntil, queue, now, limit]
    )
  );
  return r.rows;
}

export async function finishJob(deps: RuntimeDeps, id: string, outcome: { state: "done" } | { state: "retry"; run_after: string; error: string } | { state: "dead" | "failed"; error: string }) {
  if (outcome.state === "retry") {
    await deps.db.system.query("UPDATE jobs SET state = 'queued', run_after = $2, last_error = $3, lease_owner = NULL, lease_until = NULL, updated_at = $4 WHERE id = $1", [id, outcome.run_after, outcome.error, deps.clock.nowIso()]);
  } else {
    await deps.db.system.query("UPDATE jobs SET state = $2, last_error = $3, lease_owner = NULL, lease_until = NULL, updated_at = $4 WHERE id = $1", [id, outcome.state, "error" in outcome ? outcome.error : null, deps.clock.nowIso()]);
  }
}

export function addSeconds(iso: string, s: number): string {
  return new Date(new Date(iso).getTime() + s * 1000).toISOString();
}
