import { pollProcessingPublications, processDuePublications } from '../../../../packages/domain/src/services/groups/g5-publishing';
import { registerTicker } from '../registry';

/**
 * Nhóm G5: đăng bản đến hạn và đối soát bản đang xử lý.
 * Khoá bằng SKIP LOCKED + locked_until; attempt có idempotency_key duy nhất trước khi gọi adapter.
 */
registerTicker({
  name: 'publish-due',
  everyMs: 10_000,
  run: async ({ pool, workerId }) => {
    await processDuePublications(pool, workerId, 10);
  },
});

registerTicker({
  name: 'publish-poll',
  everyMs: 60_000,
  run: async ({ pool }) => {
    await pollProcessingPublications(pool, 20);
  },
});
