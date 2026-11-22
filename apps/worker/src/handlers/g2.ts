/** Handler job và ticker nhóm G2: thu thập chỉ số đối thủ, phân tích video tham chiếu, lịch quét. */
import { enqueue, q } from '@tva/domain';
import { SCHEDULE_MINUTES } from '@tva/contracts';
import { collectCompetitor, runAnalysis } from '../../../../packages/domain/src/services/groups/g2-radar';
import { registerHandler, registerTicker } from '../registry';

registerHandler('radar.collect', async (job, { pool }) => {
  const id = job.payload?.competitor_id as string | undefined;
  if (!id || !job.workspace_id) return { skipped: 'thiếu competitor_id' };
  // Kết quả lỗi nguồn được ghi lên đối thủ (có thể thử lại bằng nút Quét); job không tự lặp để tránh gọi nguồn dồn dập
  return collectCompetitor(pool, job.workspace_id, id);
});

registerHandler('reference.analyze', async (job, { pool }) => {
  const id = job.payload?.analysis_id as string | undefined;
  if (!id) return { skipped: 'thiếu analysis_id' };
  return runAnalysis(pool, id);
});

/** Lịch thu thập theo schedule của từng đối thủ; một job mỗi kỳ (dedupe theo kỳ). */
registerTicker({
  name: 'radar-schedule',
  everyMs: 60_000,
  run: async ({ pool }) => {
    const due = await q<{ id: string; workspace_id: string; schedule: string }>(
      pool,
      `select c.id, c.workspace_id, c.schedule from competitors c join workspaces w on w.id = c.workspace_id
        where c.archived_at is null and c.status in ('active','pending','error') and c.schedule <> 'manual'
          and coalesce((w.settings->'emergency_stop'->>'active')::boolean, false) = false
          and not exists (select 1 from jobs j where j.workspace_id = c.workspace_id and j.kind = 'radar.collect' and j.status in ('queued','running') and j.payload->>'competitor_id' = c.id::text)
          and (c.last_collected_at is null or c.last_collected_at < now() - make_interval(mins => case c.schedule
                when 'hourly' then 60 when 'every_6h' then 360 when 'daily' then 1440 else 10080 end))
        limit 200`,
    );
    for (const c of due) {
      const mins = SCHEDULE_MINUTES[c.schedule] ?? 1440;
      const bucket = Math.floor(Date.now() / (mins * 60_000));
      await enqueue(pool, { workspace_id: c.workspace_id, kind: 'radar.collect', payload: { competitor_id: c.id, trigger: 'schedule' }, dedupe_key: `radar.collect:${c.id}:schedule:${bucket}`, max_attempts: 1 });
    }
  },
});
