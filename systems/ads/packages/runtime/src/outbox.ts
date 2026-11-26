/**
 * Phát outbox events cho consumer nội bộ. Consumer lưu processed event_id để không xử lý lặp.
 * Consumer "alerts": data_quality.failed gộp cảnh báo theo fingerprint (tăng count, không tạo thông báo mới).
 */
import { alertFingerprint, newId } from "@taki/domain";
import type { RuntimeDeps } from "./common";

export async function publishOutboxOnce(deps: RuntimeDeps, limit = 50): Promise<number> {
  const rows = (
    await deps.db.system.query<{ id: string; tenant_id: string; topic: string; aggregate_id: string; payload: any; occurred_at: string }>(
      "SELECT id, tenant_id, topic, aggregate_id, payload, occurred_at FROM outbox_events WHERE published_at IS NULL ORDER BY occurred_at LIMIT $1",
      [limit]
    )
  ).rows;
  for (const e of rows) {
    const consumer = "alerts";
    const done = await deps.db.system.query("INSERT INTO processed_events (consumer, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING event_id", [consumer, e.id]);
    if (done.rows.length && e.topic === "data_quality.failed") {
      const now = deps.clock.nowIso();
      const fp = alertFingerprint({ category: "data", rule_id: "rule_sync_quality", entity_id: e.aggregate_id });
      await deps.db.tenantTx(e.tenant_id, async (q) => {
        const ex = (await q.query<{ id: string; count: number; timeline: unknown[] }>("SELECT id, count, timeline FROM alerts WHERE fingerprint = $1 AND state <> 'resolved' FOR UPDATE", [fp])).rows[0];
        if (ex) {
          await q.query("UPDATE alerts SET count = count + 1, last_seen = $2, timeline = timeline || $3::jsonb, updated_at = $2 WHERE id = $1", [ex.id, now, JSON.stringify([{ at: now, text: `Lặp lại lần ${ex.count + 1} (gộp theo fingerprint)` }])]);
        } else {
          const src = (await q.query<{ name: string }>("SELECT name FROM data_sources WHERE id = $1", [e.aggregate_id])).rows[0];
          await q.query(
            "INSERT INTO alerts (id, tenant_id, fingerprint, rule_id, category, severity, title, summary, state, count, first_seen, last_seen, evidence, timeline, created_at, updated_at) VALUES ($1,$2,$3,'rule_sync_quality','data','P2',$4,$5,'open',1,$6,$6,$7,$8,$6,$6)",
            [newId("alt"), e.tenant_id, fp, `Đồng bộ chưa đạt chất lượng: ${src?.name ?? e.aggregate_id}`, `Sync ${e.payload?.state}: nhận ${e.payload?.accepted ?? 0}, loại ${e.payload?.rejected ?? 0}`, now, JSON.stringify([{ label: "Sync job", value: e.payload?.sync_job_id, ref: e.payload?.sync_job_id }]), JSON.stringify([{ at: now, text: "Phát hiện lần đầu" }])]
          );
        }
      });
    }
    await deps.db.system.query("UPDATE outbox_events SET published_at = $2 WHERE id = $1", [e.id, deps.clock.nowIso()]);
  }
  return rows.length;
}
