/** Handler job và ticker nhóm G6: đồng bộ chỉ số bản đăng, xử lý metadata tài nguyên. */
import { enqueueDueMetricSyncs, syncPublicationMetrics } from '../../../../packages/domain/src/services/groups/g6-metrics';
import { processAssetVersion } from '../../../../packages/domain/src/services/groups/g6-assets';
import { registerHandler, registerTicker } from '../registry';

registerHandler('metrics.sync', async (job, { pool }) => {
  const id = job.payload?.publication_id as string | undefined;
  if (!id) return { skipped: 'thiếu publication_id' };
  return syncPublicationMetrics(pool, id);
});

registerHandler('asset.process', async (job, { pool }) => {
  const id = job.payload?.asset_version_id as string | undefined;
  if (!id) return { skipped: 'thiếu asset_version_id' };
  return processAssetVersion(pool, id);
});

// Mỗi 10 phút xếp lịch lấy chỉ số cho bản đăng đã xuất bản (bỏ qua bản vừa có snapshot trong giờ)
registerTicker({
  name: 'metrics-sync-schedule',
  everyMs: 10 * 60_000,
  run: async ({ pool }) => {
    await enqueueDueMetricSyncs(pool);
  },
});
