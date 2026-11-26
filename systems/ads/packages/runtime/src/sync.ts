/**
 * Worker đồng bộ (đặc tả mục 8). Demo adapter "đọc lại" số liệu từ trạng thái demo và upsert theo khoá tự nhiên,
 * nên chạy lại không cộng trùng. Nguồn trễ / token hết hạn / thiếu ánh xạ trả partial hoặc failed đúng tình huống.
 */
import { newId, evaluateQuality } from "@taki/domain";
import { addSeconds, claimJobs, finishJob, writeAudit, writeOutbox, type RuntimeDeps } from "./common";

export async function runSyncJob(deps: RuntimeDeps, tenantId: string, syncJobId: string) {
  const now = deps.clock.nowIso();
  await deps.db.tenantTx(tenantId, async (q) => {
    const job = (await q.query<any>("SELECT * FROM sync_jobs WHERE id = $1 FOR UPDATE", [syncJobId])).rows[0];
    if (!job || job.state !== "queued") return;
    const src = (await q.query<any>("SELECT * FROM data_sources WHERE id = $1", [job.source_id])).rows[0];
    await q.query("UPDATE sync_jobs SET state = 'running', started_at = $2, updated_at = $2 WHERE id = $1", [syncJobId, now]);
    let state: "success" | "partial" | "failed" = "success";
    let accepted = 0;
    let rejected = 0;
    const samples: { code: string; message: string }[] = [];
    const ws = String(job.window_start instanceof Date ? job.window_start.toISOString().slice(0, 10) : job.window_start).slice(0, 10);
    const we = String(job.window_end instanceof Date ? job.window_end.toISOString().slice(0, 10) : job.window_end).slice(0, 10);

    if (src.status === "needs_mapping") {
      state = "failed";
      samples.push({ code: "MAPPING_REQUIRED", message: "Nguồn chưa ánh xạ đủ trường bắt buộc, không nạp dữ liệu" });
    } else if (["meta_insights", "tiktok_reporting", "google_ads_reporting"].includes(src.connector_type)) {
      const provider = src.connector_type.startsWith("meta") ? "meta" : src.connector_type.startsWith("tiktok") ? "tiktok" : "google";
      const expired = (await q.query<any>("SELECT id FROM ad_accounts WHERE provider = $1 AND connection_state IN ('expired','revoked')", [provider])).rows;
      if (expired.length) {
        state = "partial";
        samples.push({ code: "AUTH_EXPIRED", message: `${expired.length} tài khoản ${provider} có token hết hạn, bỏ qua` });
      }
      // Re-fetch: upsert lại theo khoá tự nhiên (giá trị demo không đổi), đếm số dòng nhận
      const r = await q.query<{ n: string | number }>(
        `WITH up AS (
           INSERT INTO metric_facts (tenant_id, entity_id, account_id, provider, metric_key, date, value, dimensions_key, attribution, time_basis, snapshot_id, updated_at)
           SELECT f.tenant_id, f.entity_id, f.account_id, f.provider, f.metric_key, f.date, f.value, f.dimensions_key, f.attribution, f.time_basis, $4, $5
           FROM metric_facts f JOIN ad_accounts a ON a.id = f.account_id AND a.tenant_id = f.tenant_id
           WHERE f.provider = $1 AND f.date BETWEEN $2 AND $3 AND a.connection_state NOT IN ('expired','revoked')
           ON CONFLICT (tenant_id, entity_id, metric_key, date, dimensions_key, attribution, time_basis)
           DO UPDATE SET value = EXCLUDED.value, snapshot_id = EXCLUDED.snapshot_id, updated_at = EXCLUDED.updated_at
           RETURNING 1)
         SELECT count(*) AS n FROM up`,
        [provider, ws, we, `snap_${syncJobId}`, now]
      );
      accepted = Number(r.rows[0]?.n ?? 0);
      if (provider === "google") {
        const missing = (await q.query<any>("SELECT DISTINCT d::date AS day FROM generate_series($1::date, $2::date, interval '1 day') d WHERE NOT EXISTS (SELECT 1 FROM metric_facts f WHERE f.account_id = 'acc_gg_academy' AND f.metric_key = 'spend' AND f.date = d::date) AND d::date < $3::date", [ws, we, now.slice(0, 10)])).rows;
        if (missing.length) {
          state = "partial";
          rejected += missing.length;
          samples.push({ code: "MISSING_DAY", message: `Thiếu số liệu chi tiêu ${missing.length} ngày ở Taki Academy · Search` });
        }
      }
    } else if (src.connector_type === "tiktok_conversions") {
      state = "partial";
      accepted = 0;
      rejected = 0;
      samples.push({ code: "CONVERSION_DELAYED", message: "Nền tảng vẫn chưa trả chuyển đổi mới, giữ watermark cũ" });
    } else {
      accepted = Math.floor(50 + Math.random() * 10);
    }
    const watermark = state === "failed" || src.connector_type === "tiktok_conversions" ? src.watermark : now;
    await q.query("UPDATE sync_jobs SET state = $2, accepted = $3, rejected = $4, error_samples = $5, finished_at = $6, updated_at = $6, snapshot_id = $7, watermark = $8 WHERE id = $1", [syncJobId, state, accepted, rejected, JSON.stringify(samples), now, state === "failed" ? null : `snap_${syncJobId}`, watermark]);
    if (state !== "failed") {
      await q.query("INSERT INTO metric_snapshots (id, tenant_id, source_id, published_at, data_as_of, completeness, notes) VALUES ($1,$2,$3,$4,$4,$5,$6) ON CONFLICT DO NOTHING", [`snap_${syncJobId}`, tenantId, src.id, now, state === "partial" ? 0.98 : 1, samples.map((s) => s.message).join("; ") || null]);
      if (src.connector_type !== "tiktok_conversions") await q.query("UPDATE data_sources SET watermark = $2, updated_at = $2 WHERE id = $1", [src.id, now]);
    }
    // Đánh giá chất lượng theo chính sách riêng của nguồn
    const pol = src.quality_policy ?? {};
    const gate = evaluateQuality(
      { source_id: src.id, version: pol.version ?? 1, max_freshness_hours: pol.max_freshness_hours ?? 6, min_completeness: pol.min_completeness ?? 1, max_duplicate_ratio: pol.max_duplicate_ratio ?? 0.01, max_reconciliation_delta: pol.max_reconciliation_delta ?? 0.03 },
      { source_id: src.id, last_success_at: watermark ? new Date(watermark).toISOString() : null, expected_days: [], present_days: [], duplicate_ratio: 0, reconciliation_delta: 0, schema_valid: src.status !== "needs_mapping" },
      deps.clock.now()
    );
    await writeOutbox(q, { tenant_id: tenantId, topic: gate.passed && state === "success" ? "sync.completed" : "data_quality.failed", aggregate_id: src.id, payload: { sync_job_id: syncJobId, state, accepted, rejected, checks: gate.checks }, correlation_id: `corr_${syncJobId}`, at: now });
    await writeAudit(q, { tenant_id: tenantId, actor: job.requested_by ?? "system", action: `sync.${state}`, object_type: "sync_job", object_id: syncJobId, summary: `Đồng bộ ${src.name}: ${state}, nhận ${accepted}, loại ${rejected}`, correlation_id: `corr_${syncJobId}`, at: now });
  });
}

export async function runSyncOnce(deps: RuntimeDeps): Promise<number> {
  const jobs = await claimJobs(deps, "sync", 5);
  for (const j of jobs) {
    try {
      await runSyncJob(deps, j.tenant_id, j.payload.sync_job_id);
      await finishJob(deps, j.id, { state: "done" });
    } catch (e) {
      const msg = (e as Error).message;
      deps.log?.("sync job lỗi", { job: j.id, error: msg });
      await finishJob(deps, j.id, j.attempts >= j.max_attempts ? { state: "dead", error: msg } : { state: "retry", run_after: addSeconds(deps.clock.nowIso(), 10 * j.attempts), error: msg });
    }
  }
  return jobs.length;
}

export function newSyncJobId() {
  return newId("sync");
}
