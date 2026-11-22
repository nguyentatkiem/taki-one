import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  analysisPatch, analyzeBody, competitorBulk, competitorCreate, competitorImport, competitorPatch, listQuery, RADAR_PLATFORMS, referenceCreate, snapshotCreate, SCHEDULE_MINUTES,
} from '@tva/contracts';
import { audit, DomainError, enqueue, getAdapter, one, q, tx, type Pool } from './deps';
import { assertRevision } from '../../idempotency';
import { requireCtx, requirePermission } from '../../context';
import { encodeCursor, decodeCursor, keyset, ok, parse } from '../../http';
import { addCompetitor, addReference, observationConfidence, prepareAnalysis, seriesFor } from './service';

const idParam = z.object({ id: z.uuid() });

/** Tạo job thu thập (202 + job_id); đang có job chờ hoặc đang chạy cho nguồn này thì trả lại job đó (chống bấm lặp). */
async function queueCollect(db: Pool, ws: string, competitorId: string, actor: string | null, requestId: string, trigger = 'manual') {
  return tx(db, async (c) => {
    await c.query(`select pg_advisory_xact_lock(hashtext('radar.collect:' || $1))`, [competitorId]);
    const pending = await one<{ id: string }>(c, `select id from jobs where workspace_id = $1 and kind = 'radar.collect' and status in ('queued','running') and payload->>'competitor_id' = $2 limit 1`, [ws, competitorId]);
    if (pending) return { id: pending.id, deduped: true };
    const j = await enqueue(c, { workspace_id: ws, kind: 'radar.collect', payload: { competitor_id: competitorId, trigger }, max_attempts: 1, correlation_id: requestId });
    await audit(c, { workspace_id: ws, actor_id: actor, action: 'competitor.collect_request', entity_type: 'competitor', entity_id: competitorId, after: { job_id: j.id }, request_id: requestId });
    return j;
  });
}

export async function radarRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  /* ---------------- S04 Danh sách đối thủ ---------------- */
  app.get('/radar/competitors', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const f = parse(
      listQuery.extend({
        platform: z.enum(RADAR_PLATFORMS).optional(),
        niche: z.string().max(80).optional(),
        group: z.string().max(80).optional(),
        status: z.enum(['pending', 'active', 'paused', 'error', 'attention']).optional(),
        tag: z.string().max(40).optional(),
      }),
      req.query,
    );
    const params: unknown[] = [ctx.ws];
    let where = 'c.workspace_id = $1 and c.archived_at is null';
    if (f.platform) { params.push(f.platform); where += ` and c.platform = $${params.length}`; }
    if (f.niche) { params.push(f.niche); where += ` and c.niche = $${params.length}`; }
    if (f.group) { params.push(f.group); where += ` and c.group_name = $${params.length}`; }
    if (f.tag) { params.push(f.tag); where += ` and $${params.length} = any(c.tags)`; }
    if (f.status === 'attention') where += ` and (c.status in ('error','pending') or c.source_status in ('error','not_connected','unverified'))`;
    else if (f.status) { params.push(f.status); where += ` and c.status = $${params.length}`; }
    if (f.q) { params.push(`%${f.q}%`); where += ` and (c.name ilike $${params.length} or c.handle ilike $${params.length} or c.url ilike $${params.length})`; }
    const ks = keyset(f.cursor, f.limit, params, 'c');
    const rows = await q<any>(
      pool,
      `select c.*,
         (select count(*)::int from reference_videos r where r.competitor_id = c.id and coalesce(r.published_at, r.created_at) > now() - interval '7 days') as new_videos,
         (select count(*)::int from reference_videos r where r.competitor_id = c.id) as video_count,
         (select coalesce(json_agg(x), '[]') from (select r.id, r.title, r.thumbnail_url, r.duration_s from reference_videos r where r.competitor_id = c.id order by coalesce(r.published_at, r.created_at) desc limit 3) x) as latest_videos
       from competitors c where ${where}${ks.where}${ks.limitSql}`,
      ks.params,
    );
    const page = ks.finish(rows);
    const summary = await one<any>(
      pool,
      `select count(*) filter (where status in ('active','pending'))::int as tracking,
              count(*) filter (where status in ('error','pending') or source_status in ('error','not_connected','unverified'))::int as attention,
              (select count(*)::int from reference_videos r where r.workspace_id = $1 and r.competitor_id is not null and coalesce(r.published_at, r.created_at) > now() - interval '7 days') as new_videos_7d,
              (select count(*)::int from reference_videos r where r.workspace_id = $1 and r.competitor_id is not null and coalesce(r.published_at, r.created_at) between now() - interval '14 days' and now() - interval '7 days') as new_videos_prev,
              max(last_collected_at) as last_collected_at,
              coalesce(array_agg(distinct niche) filter (where niche is not null), '{}') as niches,
              coalesce(array_agg(distinct group_name) filter (where group_name is not null), '{}') as groups
         from competitors where workspace_id = $1 and archived_at is null`,
      [ctx.ws],
    );
    const schedules = await q<any>(pool, `select schedule, count(*)::int n, min(last_collected_at) oldest from competitors where workspace_id = $1 and archived_at is null and status <> 'paused' group by schedule`, [ctx.ws]);
    const nextDue = schedules
      .filter((s) => SCHEDULE_MINUTES[s.schedule])
      .map((s) => (s.oldest ? new Date(new Date(s.oldest).getTime() + SCHEDULE_MINUTES[s.schedule]! * 60_000) : new Date()))
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return ok(req, reply, page.rows, { next_cursor: page.next_cursor, summary: { ...summary, schedules, next_collect_at: nextDue?.toISOString() ?? null } });
  });

  const createHandler = async (req: any, reply: any) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const body = parse(competitorCreate, req.body);
    const r = await tx(pool, (c) => addCompetitor(c, ctx.ws, body, { user_id: ctx.userId, request_id: req.id, is_demo: ctx.wsIsDemo }));
    return ok(req, reply, r.competitor, { created: r.created, already_tracked: !r.created, message: r.created ? 'Đã thêm nguồn theo dõi (chờ xác thực)' : 'Nguồn này đã được theo dõi' }, r.created ? 201 : 200);
  };
  app.post('/radar/competitors', createHandler);
  app.post('/radar/sources', createHandler);

  app.post('/radar/competitors/import', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const b = parse(competitorImport, req.body);
    const results: { line: string; ok: boolean; created?: boolean; id?: string; error?: string }[] = [];
    for (const raw of b.lines) {
      const line = raw.trim();
      if (!line) continue;
      try {
        const r = await tx(pool, (c) => addCompetitor(c, ctx.ws, { url: line, platform: b.platform, niche: b.niche, group_name: b.group_name, schedule: b.schedule }, { user_id: ctx.userId, request_id: req.id, is_demo: ctx.wsIsDemo }));
        results.push({ line, ok: true, created: r.created, id: r.competitor.id });
      } catch (e) {
        results.push({ line, ok: false, error: (e as Error).message });
      }
    }
    const created = results.filter((r) => r.ok && r.created).length;
    const existed = results.filter((r) => r.ok && !r.created).length;
    const failed = results.filter((r) => !r.ok).length;
    return ok(req, reply, results, { created, already_tracked: existed, failed, succeeded: created + existed });
  });

  app.post('/radar/competitors/bulk', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const b = parse(competitorBulk, req.body);
    const results: { id: string; ok: boolean; error?: string; job_id?: string }[] = [];
    for (const id of b.ids) {
      try {
        const c = await one<any>(pool, `select * from competitors where id = $1 and workspace_id = $2 and archived_at is null`, [id, ctx.ws]);
        if (!c) throw new DomainError('not_found', 'Không tồn tại');
        if (b.action === 'collect') {
          if (c.status === 'paused') throw new DomainError('business_rule', 'Đang tạm dừng theo dõi');
          const j = await queueCollect(pool, ctx.ws, id, ctx.userId, req.id);
          results.push({ id, ok: true, job_id: j.id });
          continue;
        }
        if (b.action === 'pause' || b.action === 'resume') {
          const to = b.action === 'pause' ? 'paused' : c.source_status === 'ok' ? 'active' : 'pending';
          await q(pool, `update competitors set status = $3, revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2`, [id, ctx.ws, to]);
          await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: `competitor.${b.action}`, entity_type: 'competitor', entity_id: id, request_id: req.id });
        }
        if (b.action === 'tag') {
          if (!b.tag) throw new DomainError('validation_failed', 'Thiếu nhãn');
          await q(pool, `update competitors set tags = array(select distinct unnest(tags || $3::text)), revision = revision + 1, updated_at = now() where id = $1 and workspace_id = $2`, [id, ctx.ws, b.tag]);
        }
        results.push({ id, ok: true });
      } catch (e) {
        results.push({ id, ok: false, error: (e as Error).message });
      }
    }
    return ok(req, reply, results, { succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
  });

  app.get('/radar/competitors/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const c = await one<any>(pool, `select * from competitors where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    if (!c) throw new DomainError('not_found', 'Đối thủ không tồn tại trong phạm vi của bạn');
    const refs = await q<any>(pool, `select r.*, (select row_to_json(s) from (select observed_at, metrics, source, collection_method, error_code from metric_snapshots m where m.reference_video_id = r.id order by observed_at desc limit 1) s) as latest_snapshot from reference_videos r where r.workspace_id = $1 and r.competitor_id = $2 order by coalesce(r.published_at, r.created_at) desc limit 100`, [ctx.ws, id]);
    const series = await seriesFor(pool, ctx.ws, refs.map((r) => r.id));
    for (const r of refs) {
      const s = series.get(r.id);
      const conf = observationConfidence(s?.snapshots ?? []);
      r.velocity = conf.velocity;
      r.observation = conf;
    }
    const jobs = await q<any>(pool, `select id, status, created_at, updated_at, result, last_error, payload->>'trigger' as trigger from jobs where workspace_id = $1 and kind = 'radar.collect' and payload->>'competitor_id' = $2 order by created_at desc limit 20`, [ctx.ws, id]);
    return ok(req, reply, { ...c, references: refs, collections: jobs });
  });

  app.patch('/radar/competitors/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const b = parse(competitorPatch, req.body);
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from competitors where id = $1 and workspace_id = $2 and archived_at is null for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Đối thủ không tồn tại trong phạm vi của bạn');
      assertRevision(cur, b.expected_revision);
      let status = cur.status;
      if (b.status === 'paused') status = 'paused';
      if (b.status === 'active' && cur.status === 'paused') status = cur.source_status === 'ok' ? 'active' : 'pending';
      const next = await one<any>(
        c,
        `update competitors set name = $3, niche = $4, group_name = $5, tags = $6, schedule = $7, status = $8, revision = revision + 1, updated_at = now()
          where id = $1 and workspace_id = $2 returning *`,
        [id, ctx.ws, b.name !== undefined ? b.name : cur.name, b.niche !== undefined ? b.niche : cur.niche, b.group_name !== undefined ? b.group_name : cur.group_name, b.tags ?? cur.tags, b.schedule ?? cur.schedule, status],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'competitor.update', entity_type: 'competitor', entity_id: id, before: { name: cur.name, niche: cur.niche, group_name: cur.group_name, tags: cur.tags, schedule: cur.schedule, status: cur.status }, after: b, request_id: req.id });
      return next;
    });
    return ok(req, reply, row);
  });

  app.post('/radar/competitors/:id/archive', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const r = await q(pool, `update competitors set archived_at = now(), status = 'paused', updated_at = now() where id = $1 and workspace_id = $2 and archived_at is null returning id`, [id, ctx.ws]);
    if (!r.length) throw new DomainError('not_found', 'Đối thủ không tồn tại trong phạm vi của bạn');
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'competitor.archive', entity_type: 'competitor', entity_id: id, request_id: req.id });
    return ok(req, reply, { id, archived: true });
  });

  const collectHandler = async (req: any, reply: any) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const c = await one<any>(pool, `select status from competitors where id = $1 and workspace_id = $2 and archived_at is null`, [id, ctx.ws]);
    if (!c) throw new DomainError('not_found', 'Đối thủ không tồn tại trong phạm vi của bạn');
    if (c.status === 'paused') throw new DomainError('business_rule', 'Nguồn đang tạm dừng theo dõi; bật lại trước khi thu thập');
    const j = await queueCollect(pool, ctx.ws, id, ctx.userId, req.id);
    return ok(req, reply, { job_id: j.id, status: 'queued', deduped: j.deduped }, {}, 202);
  };
  app.post('/radar/sources/:id/collect', collectHandler);
  app.post('/radar/competitors/:id/collect', collectHandler);

  app.get('/radar/jobs/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const j = await one<any>(pool, `select id, kind, status, attempts, result, last_error, created_at, updated_at from jobs where id = $1 and workspace_id = $2 and kind in ('radar.collect','reference.analyze')`, [id, ctx.ws]);
    if (!j) throw new DomainError('not_found', 'Tác vụ không tồn tại trong phạm vi của bạn');
    return ok(req, reply, j);
  });

  /* ---------------- S05 Khám phá ---------------- */
  app.get('/radar/discover', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const f = parse(
      z.object({
        topic: z.string().trim().max(100).optional(),
        platform: z.enum(RADAR_PLATFORMS).optional(),
        since: z.enum(['24h', '7d', '30d', '90d', 'all']).default('30d'),
        language: z.string().max(10).optional(),
        confidence: z.enum(['high', 'medium', 'low']).optional(),
      }),
      req.query,
    );
    const params: unknown[] = [ctx.ws];
    let where = `r.workspace_id = $1 and r.availability = 'available'`;
    if (f.platform) { params.push(f.platform); where += ` and r.platform = $${params.length}`; }
    if (f.language) { params.push(f.language); where += ` and r.language = $${params.length}`; }
    if (f.since !== 'all') { params.push({ '24h': '1 day', '7d': '7 days', '30d': '30 days', '90d': '90 days' }[f.since]); where += ` and coalesce(r.published_at, r.created_at) > now() - $${params.length}::interval`; }
    if (f.topic) { params.push(`%${f.topic}%`); where += ` and (r.topic ilike $${params.length} or r.title ilike $${params.length} or c.niche ilike $${params.length})`; }
    const refs = await q<any>(pool, `select r.*, c.name as competitor_name, c.niche as competitor_niche from reference_videos r left join competitors c on c.id = r.competitor_id where ${where} order by coalesce(r.published_at, r.created_at) desc limit 200`, params);
    const series = await seriesFor(pool, ctx.ws, refs.map((r) => r.id));
    const videos = refs.map((r) => {
      const s = series.get(r.id)?.snapshots ?? [];
      const conf = observationConfidence(s);
      const latest = [...s].reverse().find((x) => x.views != null) ?? null;
      const reasons: string[] = [];
      if (f.topic && (r.topic ?? '').toLowerCase().includes(f.topic.toLowerCase())) reasons.push(`Chủ đề khớp "${f.topic}"`);
      else if (f.topic && (r.title ?? '').toLowerCase().includes(f.topic.toLowerCase())) reasons.push(`Tiêu đề chứa "${f.topic}"`);
      if (r.published_at && Date.now() - new Date(r.published_at).getTime() < 48 * 3_600_000) reasons.push('Mới đăng trong 48 giờ');
      if (conf.velocity != null) reasons.push(`Tốc độ quan sát ${Math.round(conf.velocity).toLocaleString('vi-VN')} lượt xem/giờ`);
      if (r.saved) reasons.push('Đã lưu làm tham chiếu');
      if (!reasons.length) reasons.push('Thuộc nguồn đang theo dõi');
      return {
        type: 'video' as const,
        id: r.id,
        title: r.title,
        url: r.url,
        platform: r.platform,
        topic: r.topic,
        thumbnail_url: r.thumbnail_url,
        published_at: r.published_at,
        competitor: r.competitor_id ? { id: r.competitor_id, name: r.competitor_name } : null,
        saved: r.saved,
        is_demo: r.is_demo,
        reasons,
        observed: latest ? { views: latest.views, observed_at: latest.observed_at, source: latest.source } : null,
        confidence: conf,
      };
    });
    const filtered = (f.confidence ? videos.filter((v) => v.confidence.level === f.confidence) : videos).sort((a, b) => (b.confidence.velocity ?? -1) - (a.confidence.velocity ?? -1));
    const cParams: unknown[] = [ctx.ws];
    let cWhere = 'c.workspace_id = $1 and c.archived_at is null';
    if (f.platform) { cParams.push(f.platform); cWhere += ` and c.platform = $${cParams.length}`; }
    if (f.topic) { cParams.push(`%${f.topic}%`); cWhere += ` and (c.niche ilike $${cParams.length} or c.name ilike $${cParams.length} or array_to_string(c.tags, ' ') ilike $${cParams.length})`; }
    const channels = (await q<any>(pool, `select c.*, (select count(*)::int from reference_videos r where r.competitor_id = c.id and coalesce(r.published_at, r.created_at) > now() - interval '7 days') new_videos from competitors c where ${cWhere} order by c.last_collected_at desc nulls last limit 30`, cParams)).map((c) => ({
      type: 'channel' as const,
      id: c.id,
      name: c.name ?? c.handle ?? c.url,
      url: c.url,
      platform: c.platform,
      niche: c.niche,
      status: c.status,
      source_status: c.source_status,
      is_demo: c.is_demo,
      new_videos: c.new_videos,
      last_collected_at: c.last_collected_at,
      reasons: [f.topic && (c.niche ?? '').toLowerCase().includes(f.topic.toLowerCase()) ? `Ngách khớp "${f.topic}"` : 'Đang theo dõi', c.new_videos ? `${c.new_videos} video mới trong 7 ngày` : 'Chưa có video mới trong 7 ngày'],
      // Không suy luận số người theo dõi hay doanh thu khi nguồn không cung cấp
      followers: null,
    }));
    const discoverConn = await one<any>(pool, `select provider, is_mock, capabilities, status from connections where workspace_id = $1 and status = 'connected' and (capabilities->'discover'->>'verified')::boolean is true order by is_mock asc limit 1`, [ctx.ws]);
    const realDiscover = discoverConn && !discoverConn.is_mock && getAdapter(discoverConn.provider);
    return ok(req, reply, { videos: filtered.slice(0, 60), channels }, {
      discover_capability: realDiscover
        ? { available: true, provider: discoverConn.provider, message: 'Có kết nối khám phá đã xác minh' }
        : { available: false, message: discoverConn?.is_mock ? 'Chỉ có kết nối mô phỏng; kết quả dưới đây lấy từ dữ liệu đã thu thập trong workspace' : 'Chưa có kết nối khám phá thị trường; kết quả lấy từ dữ liệu đã thu thập trong workspace' },
    });
  });

  /* ---------------- S06 Video tham chiếu ---------------- */
  app.get('/radar/references', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const f = parse(listQuery.extend({ competitor_id: z.uuid().optional(), platform: z.enum(RADAR_PLATFORMS).optional(), saved: z.enum(['true', 'false']).optional(), topic: z.string().max(100).optional() }), req.query);
    const params: unknown[] = [ctx.ws];
    let where = 'r.workspace_id = $1';
    if (f.competitor_id) { params.push(f.competitor_id); where += ` and r.competitor_id = $${params.length}`; }
    if (f.platform) { params.push(f.platform); where += ` and r.platform = $${params.length}`; }
    if (f.saved) { params.push(f.saved === 'true'); where += ` and r.saved = $${params.length}`; }
    if (f.topic) { params.push(`%${f.topic}%`); where += ` and r.topic ilike $${params.length}`; }
    if (f.q) { params.push(`%${f.q}%`); where += ` and (r.title ilike $${params.length} or r.url ilike $${params.length})`; }
    const ks = keyset(f.cursor, f.limit, params, 'r');
    const rows = await q<any>(pool, `select r.*, c.name as competitor_name, (select row_to_json(s) from (select observed_at, metrics, source from metric_snapshots m where m.reference_video_id = r.id and m.error_code is null order by observed_at desc limit 1) s) as latest_snapshot from reference_videos r left join competitors c on c.id = r.competitor_id where ${where}${ks.where}${ks.limitSql}`, ks.params);
    const page = ks.finish(rows);
    return ok(req, reply, page.rows, { next_cursor: page.next_cursor });
  });

  app.post('/radar/references', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const b = parse(referenceCreate, req.body);
    const r = await tx(pool, (c) => addReference(c, ctx.ws, b, { user_id: ctx.userId, request_id: req.id, is_demo: ctx.wsIsDemo }));
    return ok(req, reply, r.reference, { created: r.created, message: r.created ? 'Đã lưu video tham chiếu' : 'Video này đã có trong workspace' }, r.created ? 201 : 200);
  });

  app.get('/radar/references/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const r = await one<any>(pool, `select r.*, c.name as competitor_name, c.handle as competitor_handle, c.url as competitor_url, c.niche as competitor_niche from reference_videos r left join competitors c on c.id = r.competitor_id where r.id = $1 and r.workspace_id = $2`, [id, ctx.ws]);
    if (!r) throw new DomainError('not_found', 'Video tham chiếu không tồn tại trong phạm vi của bạn');
    const snapshots = await q<any>(pool, `select id, observed_at, published_at, metrics, source, collection_method, completeness, error_code, is_demo, created_at from metric_snapshots where workspace_id = $1 and reference_video_id = $2 order by observed_at asc`, [ctx.ws, id]);
    const analyses = await q<any>(pool, `select a.*, u.name as confirmed_by_name from reference_analyses a left join users u on u.id = a.confirmed_by where a.workspace_id = $1 and a.reference_video_id = $2 order by a.kind, a.version desc`, [ctx.ws, id]);
    const series = await seriesFor(pool, ctx.ws, [id]);
    const observation = observationConfidence(series.get(id)?.snapshots ?? []);
    const history = await q<any>(pool, `select e.id, e.action, e.created_at, e.actor_type, e.after, u.name as actor_name from audit_events e left join users u on u.id = e.actor_id where e.workspace_id = $1 and ((e.entity_type = 'reference_video' and e.entity_id = $2) or (e.entity_type = 'reference_analysis' and e.entity_id = any($3))) order by e.created_at desc limit 50`, [ctx.ws, id, analyses.map((a) => a.id)]);
    const opps = await q<any>(pool, `select id, title, status from opportunities where workspace_id = $1 and $2 = any(reference_ids) order by created_at desc`, [ctx.ws, id]);
    return ok(req, reply, { ...r, snapshots, analyses, observation, history, opportunities: opps });
  });

  app.post('/radar/references/:id/save', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const { saved } = parse(z.object({ saved: z.boolean() }), req.body);
    const r = await q(pool, `update reference_videos set saved = $3, updated_at = now() where id = $1 and workspace_id = $2 returning id`, [id, ctx.ws, saved]);
    if (!r.length) throw new DomainError('not_found', 'Video tham chiếu không tồn tại trong phạm vi của bạn');
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: saved ? 'reference.save' : 'reference.unsave', entity_type: 'reference_video', entity_id: id, request_id: req.id });
    return ok(req, reply, { id, saved });
  });

  app.post('/radar/references/:id/snapshots', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const b = parse(snapshotCreate, req.body);
    if (new Date(b.observed_at).getTime() > Date.now() + 5 * 60_000) throw new DomainError('validation_failed', 'Thời điểm quan sát không được ở tương lai', { fieldErrors: { observed_at: 'Ở tương lai' } });
    const ref = await one<any>(pool, `select id, published_at from reference_videos where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    if (!ref) throw new DomainError('not_found', 'Video tham chiếu không tồn tại trong phạm vi của bạn');
    const metrics = { views: b.views ?? null, likes: b.likes ?? null, comments: b.comments ?? null, shares: b.shares ?? null };
    if (Object.values(metrics).every((v) => v == null)) throw new DomainError('validation_failed', 'Nhập ít nhất một chỉ số', { fieldErrors: { views: 'Nhập ít nhất một chỉ số' } });
    const completeness = Object.values(metrics).filter((v) => v != null).length / 4;
    const row = await tx(pool, async (c) => {
      const s = await one<any>(
        c,
        `insert into metric_snapshots (workspace_id, reference_video_id, observed_at, published_at, metrics, source, collection_method, completeness, is_demo)
         values ($1,$2,$3,$4,$5,'manual','manual',$6,$7) returning *`,
        [ctx.ws, id, b.observed_at, b.published_at ?? ref.published_at, JSON.stringify(metrics), completeness, ctx.wsIsDemo],
      );
      if (b.published_at && !ref.published_at) await q(c, `update reference_videos set published_at = $3 where id = $1 and workspace_id = $2`, [id, ctx.ws, b.published_at]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'reference.snapshot_manual', entity_type: 'reference_video', entity_id: id, after: { observed_at: b.observed_at, metrics, note: b.note }, request_id: req.id });
      return s;
    });
    return ok(req, reply, row, {}, 201);
  });

  app.post('/radar/references/:id/analyze', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const b = parse(analyzeBody, req.body);
    const prep = await prepareAnalysis(pool, ctx.ws, id, b.kind);
    if (!b.confirm) return ok(req, reply, { estimate: prep.estimate, kind: b.kind, created: false });
    const result = await tx(pool, async (c) => {
      const running = await one<any>(c, `select id, job_id from reference_analyses where workspace_id = $1 and reference_video_id = $2 and kind = $3 and status in ('queued','running')`, [ctx.ws, id, b.kind]);
      if (running) return { analysis_id: running.id, job_id: running.job_id, deduped: true };
      const v = await one<{ n: number }>(c, `select coalesce(max(version), 0) + 1 as n from reference_analyses where reference_video_id = $1 and kind = $2`, [id, b.kind]);
      const a = await one<any>(
        c,
        `insert into reference_analyses (workspace_id, reference_video_id, kind, status, performer_type, performed_by, version, estimated_cost_minor, currency, is_demo)
         values ($1,$2,$3,'queued',$4,$5,$6,$7,$8,$9) returning id`,
        [ctx.ws, id, b.kind, prep.connection.is_mock ? 'mock' : 'ai', prep.adapter.label, v!.n, prep.estimate.amount_minor, prep.estimate.currency, ctx.wsIsDemo],
      );
      const j = await enqueue(c, { workspace_id: ctx.ws, kind: 'reference.analyze', payload: { analysis_id: a!.id }, dedupe_key: `reference.analyze:${a!.id}`, max_attempts: 1, correlation_id: req.id });
      await q(c, `update reference_analyses set job_id = $2 where id = $1`, [a!.id, j.id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'reference.analyze_request', entity_type: 'reference_analysis', entity_id: a!.id, after: { kind: b.kind, estimate: prep.estimate }, request_id: req.id });
      return { analysis_id: a!.id, job_id: j.id, deduped: false };
    });
    return ok(req, reply, { ...result, estimate: prep.estimate, kind: b.kind, created: !result.deduped }, {}, 202);
  });

  app.patch('/radar/analyses/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'drafts.create');
    const { id } = parse(idParam, req.params);
    const b = parse(analysisPatch, req.body);
    const row = await tx(pool, async (c) => {
      const a = await one<any>(c, `select * from reference_analyses where id = $1 and workspace_id = $2`, [id, ctx.ws]);
      if (!a) throw new DomainError('not_found', 'Bản phân tích không tồn tại trong phạm vi của bạn');
      const v = await one<{ n: number }>(c, `select coalesce(max(version), 0) + 1 as n from reference_analyses where reference_video_id = $1 and kind = $2`, [a.reference_video_id, a.kind]);
      // Bản người dùng xác nhận là bản mới, giữ nguyên bản AI gốc để truy nguyên
      const n = await one<any>(
        c,
        `insert into reference_analyses (workspace_id, reference_video_id, kind, status, content, performer_type, performed_by, version, confirmed, confirmed_by, is_demo)
         values ($1,$2,$3,'succeeded',$4,'human',$5,$6,true,$7,$8) returning *`,
        [ctx.ws, a.reference_video_id, a.kind, JSON.stringify({ summary: b.summary, items: b.items, based_on: { analysis_id: a.id, version: a.version, performer_type: a.performer_type } }), ctx.userName, v!.n, ctx.userId, a.is_demo],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'reference.analysis_confirm', entity_type: 'reference_analysis', entity_id: n!.id, before: { analysis_id: a.id, version: a.version }, after: { version: v!.n }, request_id: req.id });
      return n;
    });
    return ok(req, reply, row);
  });
}

export { encodeCursor, decodeCursor };
