/**
 * Worker đồng bộ nguồn đọc: watermark, checkpoint, partition có revision, idempotent khi replay (T016),
 * token hết hạn → needs_reauth + snapshot cũ gắn stale (T010), 429 → backoff theo Retry-After và giữ checkpoint (T013),
 * schema drift → cách ly partition (T014).
 */
import { DemoSourceAdapter, RemoteRateLimitError, UnconfiguredLiveSource, type SourceAdapter, type SyncRequest } from "@taki/connectors";
import { newId } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { addSeconds, assertJobScope, backoff, writeAudit, type ClaimedJob, type JobOutcome, type RuntimeDeps } from "./common";

export function sourceFor(deps: RuntimeDeps, provider: string, tenantId: string, faults: { rateLimitOnce?: boolean } = {}): SourceAdapter {
  if (deps.appMode === "live") {
    if ((provider === "gsc" && !deps.live.gsc) || (provider === "ga4" && !deps.live.ga4) || !["gsc", "ga4"].includes(provider)) return new UnconfiguredLiveSource(provider);
    return new UnconfiguredLiveSource(provider);
  }
  return new DemoSourceAdapter(async (req) => {
    // Checksum tất định từ dữ liệu fact hiện có của partition → chạy lại cùng partition cho cùng checksum
    const rows = await deps.db.tq<{ n: number; s: number }>(tenantId, provider === "ga4" ? "SELECT count(*)::int AS n, coalesce(sum(sessions),0)::int AS s FROM ga4_facts WHERE site_id = (SELECT site_id FROM connections WHERE id = $1)" : "SELECT count(*)::int AS n, coalesce(sum(clicks),0)::int AS s FROM gsc_facts WHERE site_id = (SELECT site_id FROM connections WHERE id = $1) AND aggregation_type = 'property'", [req.connection_id]);
    return { rows: rows[0]?.n ?? 0, checksum: `sha256:${sha256(`${req.partition_key}:${rows[0]?.n}:${rows[0]?.s}`)}` };
  }, faults);
}

export async function handleSyncJob(deps: RuntimeDeps, job: ClaimedJob): Promise<JobOutcome> {
  const syncId = String(job.payload.sync_job_id ?? "");
  if (!(await assertJobScope(deps, job, "sync_jobs", syncId))) return { state: "invalid_scope", error: "Job không khớp tenant" };
  const now = deps.clock.nowIso();
  const s = (await deps.db.tq<{ id: string; connection_id: string; source: string; partition_key: string; window_start: string | null; window_end: string | null; checkpoint: Record<string, unknown> }>(job.tenant_id, "SELECT id, connection_id, source, partition_key, window_start::text, window_end::text, checkpoint FROM sync_jobs WHERE id = $1", [syncId]))[0];
  const conn = (await deps.db.tq<{ id: string; provider: string; status: string; data_through: string | null; project_id: string }>(job.tenant_id, "SELECT id, provider, status, data_through::text, project_id FROM connections WHERE id = $1", [s.connection_id]))[0];
  const adapter = sourceFor(deps, conn.provider, job.tenant_id, { rateLimitOnce: Boolean(job.payload.simulate_rate_limit) && job.attempts === 1 });
  const req: SyncRequest = { connection_id: conn.id, provider: conn.provider, status: conn.status, partition_key: s.partition_key, window_start: s.window_start, window_end: s.window_end, data_through: conn.data_through };
  await deps.db.tq(job.tenant_id, "UPDATE sync_jobs SET state = 'running', started_at = $2 WHERE id = $1", [s.id, now]);
  let outcome;
  try {
    outcome = await adapter.sync(req);
  } catch (e) {
    if (e instanceof RemoteRateLimitError) {
      const retryAt = addSeconds(now, backoff(job.attempts, e.retryAfterSeconds));
      await deps.db.tq(job.tenant_id, "UPDATE sync_jobs SET state = 'rate_limited', retry_after = $2, error = $3, checkpoint = $4 WHERE id = $1", [s.id, retryAt, e.message, JSON.stringify({ ...(s.checkpoint ?? {}), resumed_from: "checkpoint" })]);
      return { state: "retry", run_after: retryAt, error: e.message, retry_class: "rate_limited" };
    }
    throw e;
  }
  return deps.db.tenantTx(job.tenant_id, async (q) => {
    const audit = (summary: string) => writeAudit(q, { tenant_id: job.tenant_id, project_id: conn.project_id, actor_id: "worker-sync", actor_type: "system", action: "sync.finish", object_type: "sync_job", object_id: s.id, summary, trace_id: job.correlation_id, at: now });
    if (outcome.kind === "needs_reauth") {
      await q.query("UPDATE sync_jobs SET state = 'needs_reauth', error = $2, finished_at = $3 WHERE id = $1", [s.id, outcome.detail, now]);
      await q.query("UPDATE connections SET status = 'expired', completeness = 'incomplete', last_error = $2, updated_at = $3 WHERE id = $1", [conn.id, outcome.detail, now]);
      await q.query("UPDATE metric_snapshots SET freshness = 'stale' WHERE site_id = (SELECT site_id FROM connections WHERE id = $1)", [conn.id]);
      await audit(`Cần cấp quyền lại: ${outcome.detail}`);
      return { state: "done", result: outcome };
    }
    if (outcome.kind === "unsupported") {
      await q.query("UPDATE sync_jobs SET state = 'failed', error = $2, finished_at = $3 WHERE id = $1", [s.id, outcome.detail, now]);
      return { state: "done", result: outcome };
    }
    if (outcome.kind === "rate_limited") return { state: "retry", run_after: addSeconds(now, outcome.retry_after_s), error: "rate limited" };
    if (outcome.kind === "schema_drift") {
      const rev = ((await q.query<{ r: number }>("SELECT coalesce(max(revision),0)::int + 1 AS r FROM source_partitions WHERE connection_id = $1 AND partition_key = $2", [conn.id, s.partition_key])).rows[0]?.r) ?? 1;
      await q.query("INSERT INTO source_partitions (id, tenant_id, connection_id, source, partition_key, revision, row_count, checksum, schema_hash, state, data_through, note, ingested_at) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,'quarantined',NULL,$9,$10)", [newId("sp"), job.tenant_id, conn.id, conn.provider, s.partition_key, rev, "sha256:empty", outcome.schema_hash, outcome.detail, now]);
      await q.query("INSERT INTO data_quality_checks (id, tenant_id, connection_id, check_type, status, detail, observed_at) VALUES ($1,$2,$3,'schema_drift','fail',$4,$5)", [newId("dq"), job.tenant_id, conn.id, outcome.detail, now]);
      await q.query("UPDATE sync_jobs SET state = 'quarantined', error = $2, finished_at = $3 WHERE id = $1", [s.id, outcome.detail, now]);
      await audit("Cách ly partition do schema drift");
      return { state: "done", result: outcome };
    }
    // ok: chỉ tạo revision mới khi checksum đổi (replay không double count)
    const latest = (await q.query<{ id: string; revision: number; checksum: string }>("SELECT id, revision, checksum FROM source_partitions WHERE connection_id = $1 AND partition_key = $2 AND state = 'active' ORDER BY revision DESC LIMIT 1", [conn.id, s.partition_key])).rows[0];
    let createdRevision: number | null = null;
    if (!latest || latest.checksum !== outcome.checksum) {
      const rev = ((await q.query<{ r: number }>("SELECT coalesce(max(revision),0)::int + 1 AS r FROM source_partitions WHERE connection_id = $1 AND partition_key = $2", [conn.id, s.partition_key])).rows[0]?.r) ?? 1;
      if (latest) await q.query("UPDATE source_partitions SET state = 'superseded' WHERE id = $1", [latest.id]);
      await q.query("INSERT INTO source_partitions (id, tenant_id, connection_id, source, partition_key, revision, row_count, checksum, schema_hash, state, data_through, note, ingested_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,$11,$12)", [newId("sp"), job.tenant_id, conn.id, conn.provider, s.partition_key, rev, outcome.row_count, outcome.checksum, outcome.schema_hash, outcome.data_through, latest ? "Nguồn đổi dữ liệu quá khứ: revision mới, aggregate cần tính lại" : null, now]);
      createdRevision = rev;
    }
    await q.query("UPDATE sync_jobs SET state = 'succeeded', row_count = $2, checksum = $3, data_through = $4, finished_at = $5, error = NULL WHERE id = $1", [s.id, outcome.row_count, outcome.checksum, outcome.data_through, now]);
    await q.query("UPDATE connections SET last_sync_at = $2, updated_at = $2, last_error = NULL WHERE id = $1", [conn.id, now]);
    await audit(createdRevision ? `Đồng bộ xong, tạo revision ${createdRevision}` : "Đồng bộ xong, dữ liệu không đổi (không tạo revision, không double count)");
    return { state: "done", result: { revision: createdRevision, unchanged: !createdRevision } };
  });
}
