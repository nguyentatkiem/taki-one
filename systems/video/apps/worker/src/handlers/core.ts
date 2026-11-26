import { executeRun } from '@tva/workflows';
import { q, recoverExpiredLeases } from '@tva/domain';
import { registerHandler, registerTicker } from '../registry';

registerHandler('run.execute', async (job, { pool, workerId }) => {
  const runId = job.payload?.run_id as string;
  if (!runId) return { skipped: 'thiếu run_id' };
  return executeRun(pool, runId, { workerId });
});

// Phục hồi job của worker chết (lease hết hạn)
registerTicker({
  name: 'lease-recovery',
  everyMs: 15_000,
  run: async ({ pool }) => {
    await recoverExpiredLeases(pool);
  },
});

// Outbox: đánh dấu sự kiện đã phát; consumer chống trùng theo event_id
registerTicker({
  name: 'outbox-dispatch',
  everyMs: 3_000,
  run: async ({ pool }) => {
    const events = await q<{ id: string; event_type: string }>(pool, `select id, event_type from outbox_events where processed_at is null order by created_at limit 100`);
    for (const e of events) {
      await q(pool, `insert into event_consumptions (event_id, consumer) values ($1, 'activity-log') on conflict do nothing`, [e.id]);
      await q(pool, `update outbox_events set processed_at = now() where id = $1 and processed_at is null`, [e.id]);
    }
  },
});
