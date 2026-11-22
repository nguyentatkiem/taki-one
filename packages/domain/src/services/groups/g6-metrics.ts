import { AdapterError } from '@tva/adapters';
import { DomainError } from '../../errors';
import { audit, emit } from '../audit';
import { resolveCapability } from '../connections';
import { enqueue } from '../jobs';
import { one, q, type Db } from '../db';

/**
 * Đồng bộ chỉ số bản đăng (đặc tả mục 13): lấy qua capability fetch_metrics của kết nối kênh.
 * Mock chỉ ở workspace demo/test và gắn nhãn; không có kết nối thì bỏ qua kèm lý do, không bịa số.
 * Snapshot chỉ ghi thêm: thu thập lỗi không ghi đè snapshot tốt trước đó.
 */
export const METRIC_KEYS = ['views', 'likes', 'comments', 'shares'] as const;

export function completenessOf(metrics: Record<string, unknown>): number {
  const have = METRIC_KEYS.filter((k) => metrics[k] != null).length;
  return Math.round((have / METRIC_KEYS.length) * 1000) / 1000;
}

export async function insertPublicationSnapshot(
  db: Db,
  ws: string,
  pub: { id: string; published_at: string | Date | null },
  s: { observed_at: Date; metrics: Record<string, number | null>; source: string; collection_method: 'adapter' | 'manual' | 'import' | 'demo' | 'mock'; error_code?: string | null; is_demo?: boolean },
) {
  const row = await one<{ id: string }>(
    db,
    `insert into metric_snapshots (workspace_id, publication_id, observed_at, published_at, metrics, source, collection_method, completeness, error_code, is_demo)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
    [ws, pub.id, s.observed_at, pub.published_at, JSON.stringify(s.metrics), s.source, s.collection_method, completenessOf(s.metrics), s.error_code ?? null, s.is_demo ?? false],
  );
  await emit(db, ws, 'metrics.ingested', { publication_id: pub.id, snapshot_id: row!.id, source: s.source, method: s.collection_method });
  return row!.id;
}

/** Đồng bộ một bản đăng. Trả {skipped} khi không có kết nối đã xác minh. */
export async function syncPublicationMetrics(db: Db, publicationId: string) {
  const p = await one<any>(
    db,
    `select p.id, p.workspace_id, p.published_at, p.external_post_id, p.status, p.is_demo, c.platform, c.connection_id
       from publications p join channels c on c.id = p.channel_id where p.id = $1`,
    [publicationId],
  );
  if (!p) return { skipped: 'Không thấy bản đăng' };
  if (p.status !== 'published' || !p.external_post_id) return { skipped: 'Bản đăng chưa xuất bản hoặc chưa có mã bài trên nền tảng' };
  let resolved;
  try {
    resolved = await resolveCapability(db, p.workspace_id, 'fetch_metrics', { connection_id: p.connection_id });
  } catch (e) {
    if (e instanceof DomainError && (e.code === 'capability_missing' || e.code === 'not_found')) return { skipped: 'Kênh chưa có kết nối lấy chỉ số đã xác minh; nhập thủ công hoặc CSV' };
    throw e;
  }
  const { adapter } = resolved;
  try {
    const r = await adapter.invoke('fetch_metrics', { platform: p.platform, external_id: p.external_post_id }, { workspace_id: p.workspace_id, connection: resolved.connection });
    const out = r.output ?? {};
    const m = out.metrics ?? {};
    const metrics: Record<string, number | null> = { views: m.views ?? null, likes: m.likes ?? null, comments: m.comments ?? null, shares: m.shares ?? null };
    if (m.completion_rate !== undefined) metrics.completion_rate = m.completion_rate;
    const availability = out.availability ?? 'available';
    const id = await insertPublicationSnapshot(db, p.workspace_id, p, {
      observed_at: out.observed_at ? new Date(out.observed_at) : new Date(),
      metrics: availability === 'available' ? metrics : { views: null, likes: null, comments: null, shares: null },
      source: adapter.id,
      collection_method: adapter.is_mock ? 'mock' : 'adapter',
      error_code: availability === 'available' ? null : availability,
      is_demo: p.is_demo,
    });
    return { snapshot_id: id, source: adapter.id, mock: adapter.is_mock };
  } catch (e) {
    if (e instanceof AdapterError && e.kind === 'auth') {
      await q(db, `update connections set status = 'reconnect_required', updated_at = now() where id = $1`, [resolved.connection.id]);
      await audit(db, { workspace_id: p.workspace_id, actor_type: 'worker', action: 'connection.reconnect_required', entity_type: 'connection', entity_id: resolved.connection.id, after: { reason: e.message } });
      return { skipped: 'Kết nối hết hạn, cần kết nối lại' };
    }
    throw e;
  }
}

/** Xếp lịch đồng bộ cho bản đăng đã xuất bản trong 30 ngày, mỗi bản tối đa một lần mỗi giờ. */
export async function enqueueDueMetricSyncs(db: Db, opts: { workspace_id?: string; publication_ids?: string[] } = {}) {
  const rows = await q<{ id: string; workspace_id: string }>(
    db,
    `select p.id, p.workspace_id from publications p
      where p.status = 'published' and p.external_post_id is not null
        and p.published_at > now() - interval '30 days'
        and ($1::uuid is null or p.workspace_id = $1)
        and ($2::uuid[] is null or p.id = any($2))
        and not exists (select 1 from metric_snapshots m where m.publication_id = p.id and m.observed_at > now() - interval '55 minutes')
      limit 500`,
    [opts.workspace_id ?? null, opts.publication_ids ?? null],
  );
  const bucket = new Date().toISOString().slice(0, 13);
  let enqueued = 0;
  for (const r of rows) {
    const j = await enqueue(db, { workspace_id: r.workspace_id, kind: 'metrics.sync', payload: { publication_id: r.id }, dedupe_key: `metrics.sync:${r.id}:${bucket}`, max_attempts: 3 });
    if (!j.deduped) enqueued++;
  }
  return { candidates: rows.length, enqueued };
}
