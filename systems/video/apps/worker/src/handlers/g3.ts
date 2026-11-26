/** Handler job của nhóm G3: kiểm thử skill (S10), bản thử phong cách (S12). */
import { AdapterError } from '@tva/adapters';
import { DomainError, flatten, one, releaseCost, reserveCost, resolveCapability, settleCost } from '@tva/domain';
import { runSkillTestRun } from '../../../../packages/domain/src/services/groups/g3-skills';
import { withDefaults } from '../../../../packages/domain/src/services/groups/g3-styles';
import { registerHandler } from '../registry';

registerHandler('skill.test', async (job, { pool }) => {
  const id = job.payload?.test_run_id as string;
  if (!id || !job.workspace_id) return { skipped: 'thiếu test_run_id' };
  return runSkillTestRun(pool, job.workspace_id, id);
});

/** Bản thử: dựng một khung mẫu theo cấu hình chữ, màu, tỉ lệ; gắn nhãn bản thử, có chi phí. */
registerHandler('style.preview', async (job, { pool }) => {
  const ws = job.workspace_id;
  const svId = job.payload?.style_version_id as string;
  if (!ws || !svId) return { skipped: 'thiếu style_version_id' };
  const sv = await one<any>(pool, `select id, config from style_versions where id = $1 and workspace_id = $2`, [svId, ws]);
  if (!sv) throw new DomainError('not_found', 'Phiên bản phong cách không tồn tại');
  const f = flatten(withDefaults(sv.config));
  const { adapter, connection } = await resolveCapability(pool, ws, 'render');
  const input = {
    scenes: [{ order: 1, text: 'Xin chào! Đây là bản thử phụ đề tiếng Việt có dấu.', color: String((f['visual.palette'] as string[] | undefined)?.[0] ?? '#2563EB'), duration_ms: 3000 }],
    width: Number(f['output.width'] ?? 1080),
    height: Number(f['output.height'] ?? 1920),
    fps: 25,
    out_key: `ws/${ws}/previews/style-${svId}-${job.id}.mp4`,
    style: f,
  };
  const est = adapter.estimate('render', input);
  const { reservation_id } = await reserveCost(pool, { workspace_id: ws, amount_minor: est.amount_minor, currency: est.currency, provider: adapter.id, note: 'Bản thử phong cách' }, job.payload?.user_id ?? null);
  try {
    const res = await adapter.invoke('render', input, { workspace_id: ws, connection, timeout_ms: 300_000 });
    await settleCost(pool, reservation_id, { actual_minor: res.cost?.actual_minor ?? null, request_id: res.provider_request_id ?? null });
    return { label: 'Bản thử, không dùng để đăng', is_mock: adapter.is_mock, provider: adapter.id, media_key: res.output?.media_key ?? null, duration_ms: res.output?.duration_ms ?? null };
  } catch (e) {
    if (!(e instanceof AdapterError && e.kind === 'timeout')) await releaseCost(pool, reservation_id, 'Bản thử lỗi');
    throw e;
  }
});
