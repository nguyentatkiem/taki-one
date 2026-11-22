/**
 * Lịch đồng bộ: tạo sync job cho nguồn đến hạn theo cadence riêng (không gắn nhãn realtime).
 * Nguồn trễ phía nền tảng hoặc thiếu ánh xạ vẫn được thử nhưng giữ watermark cũ.
 */
import { localDate, newId } from "@taki/domain";
import { enqueueJob, type RuntimeDeps } from "./common";

export async function scheduleDueSyncs(deps: RuntimeDeps): Promise<number> {
  const tenants = (await deps.db.system.query<{ id: string; timezone: string }>("SELECT id, timezone FROM tenants WHERE status = 'active'")).rows;
  let n = 0;
  const now = deps.clock.now();
  const nowIso = deps.clock.nowIso();
  for (const t of tenants) {
    await deps.db.tenantTx(t.id, async (q) => {
      const due = await q.query<{ id: string; cadence_minutes: number }>(
        `SELECT s.id, s.cadence_minutes FROM data_sources s
         WHERE s.status = 'connected' AND (s.watermark IS NULL OR s.watermark < $1::timestamptz - (s.cadence_minutes || ' minutes')::interval)
         AND NOT EXISTS (SELECT 1 FROM sync_jobs j WHERE j.source_id = s.id AND j.state IN ('queued','running'))`,
        [nowIso]
      );
      for (const s of due.rows) {
        const id = newId("sync");
        const end = localDate(now, t.timezone);
        const start = localDate(new Date(now.getTime() - 2 * 86_400_000), t.timezone);
        await q.query("INSERT INTO sync_jobs (id, tenant_id, source_id, window_start, window_end, state, requested_by, reason, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'queued','system','Lịch định kỳ',$6,$6)", [id, t.id, s.id, start, end, nowIso]);
        await enqueueJob(q, { tenant_id: t.id, queue: "sync", kind: "sync_source", payload: { sync_job_id: id }, idempotency_key: `sync:${id}`, correlation_id: `corr_${id}`, run_after: nowIso });
        n++;
      }
    });
  }
  return n;
}
