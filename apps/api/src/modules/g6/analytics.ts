import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { analyticsQuery, importCsvBody, manualMetricsBody, type AnalyticsGroupRow, type AnalyticsQuery, type AnalyticsVideoRow, type MetricCell } from '@tva/contracts';
import { audit, DomainError, one, q, signedUrl, type Pool } from '@tva/domain';
import { assertChannelScope, requireCtx, requirePermission, type Ctx } from '../../context';
import { encodeCursor, decodeCursor, ok, parse } from '../../http';
import { enqueueDueMetricSyncs, insertPublicationSnapshot } from '../../../../../packages/domain/src/services/groups/g6-metrics';

/**
 * S21 Phân tích hiệu quả (đặc tả mục 13).
 * - Chỉ so video ở cùng cửa sổ tuổi sau đăng (24 giờ hoặc 7 ngày): lấy snapshot gần mốc cửa sổ nhất trong khoảng 0,8 đến 1,2 lần cửa sổ.
 * - Video chưa đủ tuổi tách riêng. Thiếu dữ liệu trả null kèm lý do, không thay bằng 0.
 * - Hiệu quả kinh doanh chưa có attribution trả null "chưa kết nối".
 */
export const WINDOW_HOURS = { '24h': 24, '7d': 168 } as const;
export const PERIOD_HOURS = { '24h': 24, '7d': 168, '30d': 720, '90d': 2160 } as const;
const NO_SNAPSHOT = 'Chưa có mốc quan sát gần mốc cửa sổ sau đăng';

export type Fact = {
  id: string;
  version_id: string;
  video_id: string;
  video_code: string;
  title: string;
  thumbnail_url: string | null;
  channel_id: string;
  channel_name: string;
  platform: string;
  brand_id: string;
  agent_id: string | null;
  agent_name: string | null;
  style_id: string | null;
  style_name: string | null;
  topic: string | null;
  published_at: string;
  is_demo: boolean;
  metrics: Record<string, number | null> | null;
  source: string | null;
  collection_method: string | null;
  completeness: number | null;
  observed_at: string | null;
  last_observed_at: string | null;
  last_source: string | null;
};

type Range = { from: Date; to: Date };

export function periodRange(period: keyof typeof PERIOD_HOURS, now = new Date(), back = 0): Range {
  const h = PERIOD_HOURS[period];
  const to = new Date(now.getTime() - back * h * 3_600_000);
  return { from: new Date(to.getTime() - h * 3_600_000), to };
}

function filterSql(ctx: Ctx, qy: Pick<AnalyticsQuery, 'brand_id' | 'channel_id' | 'q'>, params: unknown[], chCol: string, brandCol: string, textCols: string[] = []) {
  let sql = '';
  if (qy.brand_id) {
    params.push(qy.brand_id);
    sql += ` and ${brandCol} = $${params.length}`;
  }
  if (qy.channel_id) {
    params.push(qy.channel_id);
    sql += ` and ${chCol} = $${params.length}`;
  }
  if (ctx.channelScope != null) {
    params.push(ctx.channelScope);
    sql += ` and ${chCol} = any($${params.length}::uuid[])`;
  }
  if (qy.q && textCols.length) {
    params.push(`%${qy.q.replace(/[%_]/g, (m) => '\\' + m)}%`);
    sql += ` and (${textCols.map((c) => `${c} ilike $${params.length}`).join(' or ')})`;
  }
  return sql;
}

/** Bản đăng đã xuất bản trong khoảng thời gian, kèm snapshot gần mốc cửa sổ nhất. */
export async function loadFacts(pool: Pool, ctx: Ctx, qy: Pick<AnalyticsQuery, 'brand_id' | 'channel_id' | 'q'>, windowHours: number, range: Range): Promise<Fact[]> {
  const params: unknown[] = [ctx.ws, windowHours, range.from, range.to];
  const where = filterSql(ctx, qy, params, 'p.channel_id', 'c.brand_id', ['v.title', 'v.code', "coalesce(o.topic, v.brief->>'topic', '')"]);
  return q<Fact>(
    pool,
    `select p.id, vv.id as version_id, v.id as video_id, v.code as video_code, v.title, v.thumbnail_url,
            c.id as channel_id, c.name as channel_name, c.platform, c.brand_id,
            a.id as agent_id, a.name as agent_name, s.id as style_id, s.name as style_name,
            coalesce(o.topic, v.brief->>'topic') as topic, p.published_at, p.is_demo,
            snap.metrics, snap.source, snap.collection_method, snap.completeness, snap.observed_at,
            last.observed_at as last_observed_at, last.source as last_source
       from publications p
       join video_versions vv on vv.id = p.video_version_id
       join videos v on v.id = vv.video_id
       join channels c on c.id = p.channel_id
       left join agents a on a.id = v.agent_id
       left join style_versions sv on sv.id = v.style_version_id
       left join styles s on s.id = sv.style_id
       left join opportunities o on o.id = v.opportunity_id
       left join lateral (
         select m.metrics, m.source, m.collection_method, m.completeness, m.observed_at
           from metric_snapshots m
          where m.publication_id = p.id and m.error_code is null
            and m.observed_at between p.published_at + make_interval(secs => $2::int * 2880) and p.published_at + make_interval(secs => $2::int * 4320)
          order by abs(extract(epoch from (m.observed_at - (p.published_at + make_interval(hours => $2::int))))) asc
          limit 1) snap on true
       left join lateral (
         select m.observed_at, m.source from metric_snapshots m where m.publication_id = p.id order by m.observed_at desc limit 1) last on true
      where p.workspace_id = $1 and p.status = 'published' and p.published_at is not null
        and p.published_at >= $3 and p.published_at < $4 ${where}
      order by p.published_at desc
      limit 5000`,
    params,
  );
}

export function isMature(f: Pick<Fact, 'published_at'>, windowHours: number, now = Date.now()) {
  return new Date(f.published_at).getTime() + windowHours * 3_600_000 <= now;
}

export function metricCell(f: Fact, key: string, windowHours: number, now = Date.now()): MetricCell {
  if (!isMature(f, windowHours, now)) return { value: null, reason: 'Chưa đủ tuổi đánh giá' };
  if (!f.metrics) return { value: null, reason: NO_SNAPSHOT };
  if (!(key in f.metrics)) return { value: null, unsupported: true, reason: 'Nguồn không cung cấp chỉ số này' };
  const v = f.metrics[key];
  return v == null ? { value: null, reason: 'Nguồn trả trống' } : { value: Number(v) };
}

async function costsByVideo(pool: Pool, ws: string, videoIds: string[]) {
  if (!videoIds.length) return new Map<string, { currency: string; amount_minor: number; is_estimate: boolean }[]>();
  const rows = await q<{ video_id: string; currency: string; amount: number; est: boolean }>(
    pool,
    `select r.video_id, cl.currency,
            sum(case cl.entry_type when 'actual' then cl.amount_minor when 'refunded' then -cl.amount_minor else 0 end)::bigint as amount,
            bool_or(cl.entry_type = 'actual' and cl.is_estimate) as est
       from cost_ledger cl join runs r on r.id = cl.run_id
      where cl.workspace_id = $1 and r.video_id = any($2::uuid[]) and cl.entry_type in ('actual','refunded')
      group by r.video_id, cl.currency`,
    [ws, videoIds],
  );
  const m = new Map<string, { currency: string; amount_minor: number; is_estimate: boolean }[]>();
  for (const r of rows) {
    const arr = m.get(r.video_id) ?? [];
    arr.push({ currency: r.currency, amount_minor: Number(r.amount), is_estimate: !!r.est });
    m.set(r.video_id, arr);
  }
  return m;
}

/** Quyết định đầu tiên của từng phiên bản ở cổng video (duyệt ngay lần đầu hay không). */
async function firstDecisions(pool: Pool, ws: string, versionIds: string[]) {
  if (!versionIds.length) return new Map<string, string>();
  const rows = await q<{ subject_id: string; decision: string }>(
    pool,
    `select distinct on (a.subject_id) a.subject_id,
            case when a.decision = 'invalidated' then 'approved' else a.decision end as decision
       from approvals a
      where a.workspace_id = $1 and a.subject_type = 'video_version' and a.gate = 'video'
        and a.decided_at is not null and a.decision in ('approved','changes_requested','rejected','invalidated')
        and a.subject_id = any($2::uuid[])
      order by a.subject_id, a.decided_at asc`,
    [ws, versionIds],
  );
  return new Map(rows.map((r) => [r.subject_id, r.decision]));
}

export function toVideoRow(f: Fact, windowHours: number, ws: string, costs: Map<string, any[]>, first: Map<string, string>, now = Date.now()): AnalyticsVideoRow {
  const mature = isMature(f, windowHours, now);
  const thumb = f.thumbnail_url ? (/^(https?:|\/)/.test(f.thumbnail_url) ? f.thumbnail_url : signedUrl(f.thumbnail_url, ws)) : null;
  const decision = first.get(f.version_id);
  return {
    id: f.id,
    video_id: f.video_id,
    video_code: f.video_code,
    title: f.title,
    thumbnail_url: thumb,
    channel: { id: f.channel_id, name: f.channel_name, platform: f.platform },
    style: { id: f.style_id, name: f.style_name },
    agent: { id: f.agent_id, name: f.agent_name },
    topic: f.topic,
    published_at: f.published_at,
    age_hours: Math.round((now - new Date(f.published_at).getTime()) / 3_600_000),
    mature,
    views: metricCell(f, 'views', windowHours, now),
    likes: metricCell(f, 'likes', windowHours, now),
    comments: metricCell(f, 'comments', windowHours, now),
    shares: metricCell(f, 'shares', windowHours, now),
    completion_rate: metricCell(f, 'completion_rate', windowHours, now),
    cost: costs.get(f.video_id) ?? [],
    first_pass: decision ? decision === 'approved' : null,
    source: f.source ?? f.last_source,
    collection_method: f.collection_method,
    synced_at: f.last_observed_at,
    coverage: f.metrics ? Number(f.completeness ?? 0) : mature ? 0 : null,
    is_demo: f.is_demo,
  };
}

export function groupRows(rows: AnalyticsVideoRow[], key: (r: AnalyticsVideoRow) => { key: string | null; name: string }): AnalyticsGroupRow[] {
  const map = new Map<string, { key: string | null; name: string; rows: AnalyticsVideoRow[] }>();
  for (const r of rows) {
    const k = key(r);
    const id = k.key ?? `none:${k.name}`;
    const g = map.get(id) ?? { key: k.key, name: k.name, rows: [] };
    g.rows.push(r);
    map.set(id, g);
  }
  return [...map.entries()].map(([id, g]) => {
    const mature = g.rows.filter((r) => r.mature);
    const withViews = mature.filter((r) => r.views.value != null);
    const comp = mature.filter((r) => r.completion_rate.value != null);
    const compSupported = mature.some((r) => !r.completion_rate.unsupported && r.completion_rate.reason !== NO_SNAPSHOT);
    const decided = g.rows.filter((r) => r.first_pass != null);
    const total = withViews.reduce((s, r) => s + (r.views.value ?? 0), 0);
    const costTotals = new Map<string, number>();
    const videos = new Set<string>();
    for (const r of g.rows) {
      if (videos.has(r.video_id)) continue;
      videos.add(r.video_id);
      for (const c of r.cost) costTotals.set(c.currency, (costTotals.get(c.currency) ?? 0) + c.amount_minor);
    }
    const synced = g.rows.map((r) => r.synced_at).filter(Boolean).sort().pop() ?? null;
    return {
      id,
      key: g.key,
      name: g.name,
      publications: g.rows.length,
      mature: mature.length,
      with_data: withViews.length,
      views_total: withViews.length ? total : null,
      views_avg: withViews.length ? Math.round(total / withViews.length) : null,
      completion_rate: comp.length
        ? { value: comp.reduce((s, r) => s + (r.completion_rate.value ?? 0), 0) / comp.length }
        : { value: null, unsupported: !compSupported, reason: compSupported ? 'Chưa có dữ liệu' : 'Nguồn không cung cấp tỷ lệ xem hết' },
      first_pass_rate: decided.length ? decided.filter((r) => r.first_pass).length / decided.length : null,
      coverage: mature.length ? withViews.length / mature.length : null,
      cost_per_video: [...costTotals.entries()].map(([currency, amt]) => ({ currency, amount_minor: Math.round(amt / videos.size) })),
      synced_at: synced,
      sources: [...new Set(g.rows.map((r) => r.source).filter(Boolean) as string[])],
    };
  }).sort((a, b) => (b.views_total ?? -1) - (a.views_total ?? -1));
}

/** Chi phí video hoàn thành = tổng chi phí thực / số video hoàn thành trong cohort (theo từng loại tiền). */
async function costPerCompleted(pool: Pool, ctx: Ctx, qy: AnalyticsQuery, range: Range) {
  const params: unknown[] = [ctx.ws, range.from, range.to];
  const where = filterSql(ctx, qy, params, 'v.channel_id', 'v.brand_id');
  const done = await q<{ id: string }>(
    pool,
    `select distinct v.id from videos v join video_versions vv on vv.video_id = v.id
      where v.workspace_id = $1 and vv.status in ('review_required','approved','changes_requested','rejected')
        and vv.created_at >= $2 and vv.created_at < $3 ${where}`,
    params,
  );
  if (!done.length) return { completed: 0, per_video: [] as { currency: string; amount_minor: number; is_estimate: boolean }[], totals: [] as { currency: string; amount_minor: number }[] };
  const costs = await costsByVideo(pool, ctx.ws, done.map((d) => d.id));
  const tot = new Map<string, { amount: number; est: boolean }>();
  for (const arr of costs.values()) for (const c of arr) {
    const t = tot.get(c.currency) ?? { amount: 0, est: false };
    t.amount += c.amount_minor;
    t.est ||= c.is_estimate;
    tot.set(c.currency, t);
  }
  return {
    completed: done.length,
    per_video: [...tot.entries()].map(([currency, t]) => ({ currency, amount_minor: Math.round(t.amount / done.length), is_estimate: t.est })),
    totals: [...tot.entries()].map(([currency, t]) => ({ currency, amount_minor: t.amount })),
  };
}

async function firstPassRate(pool: Pool, ctx: Ctx, qy: AnalyticsQuery, range: Range) {
  const params: unknown[] = [ctx.ws, range.from, range.to];
  const where = filterSql(ctx, qy, params, 'v.channel_id', 'v.brand_id');
  const vs = await q<{ id: string }>(pool, `select vv.id from video_versions vv join videos v on v.id = vv.video_id where vv.workspace_id = $1 and vv.created_at >= $2 and vv.created_at < $3 ${where}`, params);
  const fd = await firstDecisions(pool, ctx.ws, vs.map((v) => v.id));
  const decided = [...fd.values()];
  return { decided: decided.length, approved_first: decided.filter((d) => d === 'approved').length, rate: decided.length ? decided.filter((d) => d === 'approved').length / decided.length : null };
}

/** Tỷ lệ xuất bản thành công = published / publication đã bắt đầu gửi. */
async function publishSuccess(pool: Pool, ctx: Ctx, qy: AnalyticsQuery, range: Range) {
  const params: unknown[] = [ctx.ws, range.from, range.to];
  const where = filterSql(ctx, qy, params, 'p.channel_id', 'c.brand_id');
  const r = await one<{ started: number; published: number }>(
    pool,
    `select count(*) filter (where p.status in ('submitting','processing','published','failed','unknown') or exists (select 1 from publish_attempts pa where pa.publication_id = p.id))::int as started,
            count(*) filter (where p.status = 'published')::int as published
       from publications p join channels c on c.id = p.channel_id
      where p.workspace_id = $1 and coalesce(p.published_at, p.updated_at) >= $2 and coalesce(p.published_at, p.updated_at) < $3 ${where}`,
    params,
  );
  return { started: r!.started, published: r!.published, rate: r!.started ? r!.published / r!.started : null };
}

function viewsKpi(rows: AnalyticsVideoRow[]) {
  const mature = rows.filter((r) => r.mature);
  const data = mature.filter((r) => r.views.value != null);
  return {
    value: data.length ? data.reduce((s, r) => s + (r.views.value ?? 0), 0) : null,
    reason: !mature.length ? 'Chưa có video đủ tuổi đánh giá trong khoảng này' : !data.length ? NO_SNAPSHOT : undefined,
    mature: mature.length,
    with_data: data.length,
    coverage: mature.length ? data.length / mature.length : null,
  };
}

function completionKpi(rows: AnalyticsVideoRow[]) {
  const mature = rows.filter((r) => r.mature);
  const data = mature.filter((r) => r.completion_rate.value != null);
  if (data.length) return { value: data.reduce((s, r) => s + (r.completion_rate.value ?? 0), 0) / data.length, n: data.length };
  const supported = mature.some((r) => r.completion_rate.reason === 'Nguồn trả trống');
  return { value: null, n: 0, unsupported: !supported, reason: supported ? 'Chưa có dữ liệu' : 'Nguồn hiện tại không cung cấp tỷ lệ xem hết (không suy từ lượt thích)' };
}

const BUSINESS_NULL = { value: null, reason: 'Chưa kết nối CRM, đơn hàng, doanh thu; chưa có attribution nên không hiển thị số ước đoán' };

async function buildRows(pool: Pool, ctx: Ctx, qy: AnalyticsQuery, range: Range) {
  const wh = WINDOW_HOURS[qy.window];
  const facts = await loadFacts(pool, ctx, qy, wh, range);
  const costs = await costsByVideo(pool, ctx.ws, [...new Set(facts.map((f) => f.video_id))]);
  const first = await firstDecisions(pool, ctx.ws, [...new Set(facts.map((f) => f.version_id))]);
  const now = Date.now();
  return facts.map((f) => toVideoRow(f, wh, ctx.ws, costs, first, now));
}

function trend(rows: AnalyticsVideoRow[], range: Range) {
  const days: { date: string; views: number | null; published: number; with_data: number }[] = [];
  const fmt = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d);
  const n = Math.min(90, Math.max(1, Math.ceil((range.to.getTime() - range.from.getTime()) / 86_400_000)));
  for (let i = n - 1; i >= 0; i--) days.push({ date: fmt(new Date(range.to.getTime() - i * 86_400_000)), views: null, published: 0, with_data: 0 });
  const byDate = new Map(days.map((d) => [d.date, d]));
  for (const r of rows) {
    const d = byDate.get(fmt(new Date(r.published_at!)));
    if (!d) continue;
    d.published++;
    if (r.mature && r.views.value != null) {
      d.views = (d.views ?? 0) + r.views.value;
      d.with_data++;
    }
  }
  return days;
}

function comparable(a: { mature: number; coverage: number | null }, b: { mature: number; coverage: number | null }) {
  return a.mature >= 3 && b.mature >= 3 && (a.coverage ?? 0) >= 0.5 && (b.coverage ?? 0) >= 0.5;
}

function pageOf<T>(rows: T[], limit: number, cursor?: string) {
  const off = decodeCursor<{ o: number }>(cursor)?.o ?? 0;
  const page = rows.slice(off, off + limit);
  return { page, next_cursor: off + limit < rows.length ? encodeCursor({ o: off + limit }) : null };
}

function sortRows(rows: AnalyticsVideoRow[], sort?: string) {
  const v = (r: AnalyticsVideoRow) => r.views.value ?? -1;
  const out = [...rows];
  if (sort === 'published_at') out.sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
  else if (sort === 'cost') out.sort((a, b) => (b.cost[0]?.amount_minor ?? -1) - (a.cost[0]?.amount_minor ?? -1));
  else out.sort((a, b) => v(b) - v(a));
  return out;
}

const csvCell = (v: unknown) => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') inQ = false;
      else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',' || ch === ';') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

async function loadPublicationFor(pool: Pool, ctx: Ctx, id: string) {
  const p = await one<any>(pool, `select p.id, p.channel_id, p.published_at, p.status, p.is_demo from publications p where p.id = $1 and p.workspace_id = $2`, [id, ctx.ws]);
  if (!p) throw new DomainError('not_found', 'Bản đăng không tồn tại trong phạm vi của bạn');
  assertChannelScope(ctx, p.channel_id);
  return p;
}

export default async function analyticsRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/analytics/summary', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(analyticsQuery, req.query);
    const cur = periodRange(qy.period);
    const prev = periodRange(qy.period, new Date(), 1);
    const [rows, prevRows] = await Promise.all([buildRows(pool, ctx, qy, cur), buildRows(pool, ctx, qy, prev)]);
    const [cpv, cpvPrev, fp, fpPrev, ps, psPrev] = await Promise.all([
      costPerCompleted(pool, ctx, qy, cur), costPerCompleted(pool, ctx, qy, prev),
      firstPassRate(pool, ctx, qy, cur), firstPassRate(pool, ctx, qy, prev),
      publishSuccess(pool, ctx, qy, cur), publishSuccess(pool, ctx, qy, prev),
    ]);
    const views = viewsKpi(rows);
    const viewsPrev = viewsKpi(prevRows);
    const synced = rows.map((r) => r.synced_at).filter(Boolean).sort().pop() ?? null;
    const styles = groupRows(rows, (r) => ({ key: r.style.id, name: r.style.name ?? 'Chưa gắn phong cách' })).slice(0, 8);
    return ok(req, reply, {
      window: qy.window,
      period: qy.period,
      range: cur,
      generated_at: new Date().toISOString(),
      synced_at: synced,
      sources: [...new Set(rows.map((r) => r.source).filter(Boolean))],
      counts: { published: rows.length, mature: views.mature, young: rows.length - views.mature, with_data: views.with_data },
      kpis: {
        views: { ...views, previous: viewsPrev.value, comparable: comparable(views, viewsPrev) },
        completion_rate: completionKpi(rows),
        cost_per_completed_video: { completed: cpv.completed, per_video: cpv.per_video, previous: cpvPrev.per_video, comparable: cpv.completed >= 3 && cpvPrev.completed >= 3, reason: cpv.completed ? undefined : 'Chưa có video hoàn thành trong khoảng này' },
        first_pass_rate: { value: fp.rate, decided: fp.decided, approved_first: fp.approved_first, previous: fpPrev.rate, comparable: fp.decided >= 3 && fpPrev.decided >= 3, reason: fp.decided ? undefined : 'Chưa có phiên bản được quyết định duyệt' },
        publish_success_rate: { value: ps.rate, started: ps.started, published: ps.published, previous: psPrev.rate, comparable: ps.started >= 3 && psPrev.started >= 3, reason: ps.started ? undefined : 'Chưa có bản đăng bắt đầu gửi' },
        business: { leads: BUSINESS_NULL, orders: BUSINESS_NULL, revenue: BUSINESS_NULL },
      },
      trend: trend(rows, cur),
      styles,
    });
  });

  app.get('/analytics/videos', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(analyticsQuery.extend({ limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().optional(), sort: z.enum(['views', 'published_at', 'cost']).optional() }), req.query);
    const rows = await buildRows(pool, ctx, qy, periodRange(qy.period));
    const mature = sortRows(rows.filter((r) => r.mature), qy.sort);
    const young = rows.filter((r) => !r.mature);
    const { page, next_cursor } = pageOf(mature, qy.limit, qy.cursor);
    return ok(req, reply, { items: page, young: qy.cursor ? [] : young, total_mature: mature.length, total_young: young.length }, { next_cursor });
  });

  for (const [path, keyFn] of [
    ['channels', (r: AnalyticsVideoRow) => ({ key: r.channel?.id ?? null, name: r.channel ? `${r.channel.name}` : 'Không rõ kênh' })],
    ['topics', (r: AnalyticsVideoRow) => ({ key: r.topic ? r.topic.toLowerCase() : null, name: r.topic ?? 'Chưa gắn chủ đề' })],
    ['styles', (r: AnalyticsVideoRow) => ({ key: r.style.id, name: r.style.name ?? 'Chưa gắn phong cách' })],
    ['agents', (r: AnalyticsVideoRow) => ({ key: r.agent.id, name: r.agent.name ?? 'Không qua agent' })],
  ] as const) {
    app.get(`/analytics/${path}`, async (req, reply) => {
      const ctx = await requireCtx(pool, req);
      const qy = parse(analyticsQuery, req.query);
      const rows = await buildRows(pool, ctx, qy, periodRange(qy.period));
      return ok(req, reply, groupRows(rows, keyFn));
    });
  }

  app.get('/analytics/costs', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(analyticsQuery, req.query);
    const range = periodRange(qy.period);
    const params: unknown[] = [ctx.ws, range.from, range.to];
    const scoped = qy.brand_id || qy.channel_id || ctx.channelScope != null;
    const where = scoped ? filterSql(ctx, qy, params, 'v.channel_id', 'v.brand_id') : '';
    const join = `from cost_ledger cl left join runs r on r.id = cl.run_id left join videos v on v.id = r.video_id left join agents a on a.id = coalesce(cl.agent_id, r.agent_id)`;
    const base = `where cl.workspace_id = $1 and cl.created_at >= $2 and cl.created_at < $3 ${scoped ? 'and v.id is not null' : ''} ${where}`;
    const sumExpr = `sum(case cl.entry_type when 'actual' then cl.amount_minor when 'refunded' then -cl.amount_minor else 0 end)::bigint`;
    const [byProvider, byAgent, runs, open] = await Promise.all([
      q(pool, `select cl.provider, cl.currency, ${sumExpr} as actual, count(*) filter (where cl.entry_type = 'actual' and cl.is_estimate)::int as estimated_entries, count(distinct cl.request_id)::int as requests ${join} ${base} group by 1,2 order by 3 desc`, params),
      q(pool, `select a.id as agent_id, coalesce(a.name, 'Không qua agent') as agent_name, cl.currency, ${sumExpr} as actual, count(distinct cl.run_id)::int as runs ${join} ${base} group by 1,2,3 order by 4 desc`, params),
      q(pool, `select cl.run_id, max(r.status) as run_status, max(r.kind) as run_kind, max(v.id::text) as video_id, max(v.code) as video_code, max(v.title) as video_title, max(a.name) as agent_name, cl.currency,
                ${sumExpr} as actual, bool_or(cl.entry_type = 'actual' and cl.is_estimate) as has_estimate, count(*)::int as entries,
                array_remove(array_agg(distinct cl.request_id), null) as request_ids, max(cl.created_at) as last_at
               ${join} ${base} and cl.run_id is not null group by cl.run_id, cl.currency order by last_at desc limit 50`, params),
      q(pool, `select cl.currency, sum(greatest(0, cl.amount_minor - coalesce((select sum(x.amount_minor) from cost_ledger x where x.reservation_id = cl.id and x.entry_type in ('actual','released')), 0)))::bigint as reserved_open
               ${join} ${base} and cl.entry_type = 'reserved' group by 1`, params),
    ]);
    const totals = new Map<string, number>();
    for (const r of byProvider as any[]) totals.set(r.currency, (totals.get(r.currency) ?? 0) + Number(r.actual));
    const cpv = await costPerCompleted(pool, ctx, qy, range);
    return ok(req, reply, {
      range,
      totals: [...totals.entries()].map(([currency, actual]) => ({ currency, actual, reserved_open: Number((open as any[]).find((o) => o.currency === currency)?.reserved_open ?? 0) })),
      has_estimate: (byProvider as any[]).some((r) => r.estimated_entries > 0),
      per_completed_video: cpv,
      by_provider: byProvider,
      by_agent: byAgent,
      runs,
      note: 'Chi phí ghi theo từng loại tiền; khoản "ước tính" là khi nhà cung cấp không trả chi phí thực.',
    });
  });

  app.get('/analytics/costs/runs/:runId', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { runId } = parse(z.object({ runId: z.uuid() }), req.params);
    const run = await one<any>(pool, `select r.id, r.kind, r.status, r.created_at, r.video_id, v.code as video_code, v.title as video_title, v.channel_id, a.name as agent_name
                                        from runs r left join videos v on v.id = r.video_id left join agents a on a.id = r.agent_id where r.id = $1 and r.workspace_id = $2`, [runId, ctx.ws]);
    if (!run) throw new DomainError('not_found', 'Lần chạy không tồn tại trong phạm vi của bạn');
    assertChannelScope(ctx, run.channel_id);
    const entries = await q(pool, `select cl.id, cl.entry_type, cl.provider, cl.request_id, cl.reservation_id, cl.amount_minor, cl.currency, cl.is_estimate, cl.note, cl.created_at, sr.step_key, sr.attempt
                                     from cost_ledger cl left join step_runs sr on sr.id = cl.step_run_id where cl.workspace_id = $1 and cl.run_id = $2 order by cl.created_at`, [ctx.ws, runId]);
    return ok(req, reply, { run, entries });
  });

  app.get('/analytics/export.csv', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(analyticsQuery.extend({ tab: z.enum(['videos', 'channels', 'topics', 'styles', 'agents']).default('videos') }), req.query);
    const rows = await buildRows(pool, ctx, qy, periodRange(qy.period));
    let lines: unknown[][];
    if (qy.tab === 'videos') {
      lines = [['ma_video', 'tieu_de', 'kenh', 'nen_tang', 'phong_cach', 'agent', 'chu_de', 'dang_luc', 'du_tuoi', 'luot_xem', 'thich', 'binh_luan', 'chia_se', 'ty_le_xem_het', 'chi_phi', 'duyet_lan_dau', 'nguon', 'dong_bo_cuoi', 'do_phu', 'demo']];
      for (const r of sortRows(rows)) {
        lines.push([r.video_code, r.title, r.channel?.name, r.channel?.platform, r.style.name, r.agent.name, r.topic, r.published_at, r.mature ? 'co' : 'chua', r.views.value, r.likes.value, r.comments.value, r.shares.value, r.completion_rate.unsupported ? 'khong_ho_tro' : r.completion_rate.value, r.cost.map((c) => `${c.amount_minor} ${c.currency}${c.is_estimate ? ' (uoc tinh)' : ''}`).join('; '), r.first_pass == null ? '' : r.first_pass ? 'co' : 'khong', r.source, r.synced_at, r.coverage, r.is_demo ? 'co' : '']);
      }
    } else {
      const keyFn = {
        channels: (r: AnalyticsVideoRow) => ({ key: r.channel?.id ?? null, name: r.channel?.name ?? 'Không rõ kênh' }),
        topics: (r: AnalyticsVideoRow) => ({ key: r.topic?.toLowerCase() ?? null, name: r.topic ?? 'Chưa gắn chủ đề' }),
        styles: (r: AnalyticsVideoRow) => ({ key: r.style.id, name: r.style.name ?? 'Chưa gắn phong cách' }),
        agents: (r: AnalyticsVideoRow) => ({ key: r.agent.id, name: r.agent.name ?? 'Không qua agent' }),
      }[qy.tab];
      lines = [['nhom', 'ban_dang', 'du_tuoi', 'co_du_lieu', 'tong_luot_xem', 'trung_binh_luot_xem', 'ty_le_duyet_lan_dau', 'do_phu', 'chi_phi_moi_video', 'nguon', 'dong_bo_cuoi']];
      for (const g of groupRows(rows, keyFn)) lines.push([g.name, g.publications, g.mature, g.with_data, g.views_total, g.views_avg, g.first_pass_rate, g.coverage, g.cost_per_video.map((c) => `${c.amount_minor} ${c.currency}`).join('; '), g.sources.join('; '), g.synced_at]);
    }
    const body = '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\n');
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'analytics.export', entity_type: 'analytics', after: { tab: qy.tab, window: qy.window, period: qy.period, rows: lines.length - 1 }, request_id: req.id });
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="hieu-qua-${qy.tab}-${qy.window}.csv"`);
    return reply.send(body);
  });

  /* ---------- Nhập chỉ số thủ công ---------- */
  app.post('/publications/:id/metrics', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const b = parse(manualMetricsBody, req.body);
    const p = await loadPublicationFor(pool, ctx, id);
    if (p.status !== 'published') throw new DomainError('business_rule', 'Chỉ nhập chỉ số cho bản đăng đã xuất bản');
    const metrics: Record<string, number | null> = { views: b.views ?? null, likes: b.likes ?? null, comments: b.comments ?? null, shares: b.shares ?? null };
    if (b.completion_rate !== undefined) metrics.completion_rate = b.completion_rate;
    if (Object.values(metrics).every((v) => v == null)) throw new DomainError('validation_failed', 'Nhập ít nhất một chỉ số', { fieldErrors: { views: 'Nhập ít nhất một chỉ số' } });
    const observed = b.observed_at ? new Date(b.observed_at) : new Date();
    if (observed.getTime() > Date.now() + 5 * 60_000) throw new DomainError('validation_failed', 'Thời điểm quan sát không được ở tương lai', { fieldErrors: { observed_at: 'Không được ở tương lai' } });
    if (p.published_at && observed < new Date(p.published_at)) throw new DomainError('validation_failed', 'Thời điểm quan sát trước lúc đăng', { fieldErrors: { observed_at: 'Phải sau thời điểm đăng' } });
    const snapId = await insertPublicationSnapshot(pool, ctx.ws, p, { observed_at: observed, metrics, source: b.source_note ? `manual:${b.source_note}` : 'manual', collection_method: 'manual', is_demo: p.is_demo });
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'metrics.manual_import', entity_type: 'publication', entity_id: id, after: { snapshot_id: snapId, metrics, observed_at: observed }, request_id: req.id });
    return ok(req, reply, { snapshot_id: snapId }, {}, 201);
  });

  app.post('/analytics/import', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const b = parse(importCsvBody, req.body);
    const rows = parseCsv(b.csv);
    if (rows.length < 2) throw new DomainError('validation_failed', 'CSV cần dòng tiêu đề và ít nhất một dòng dữ liệu', { fieldErrors: { csv: 'Thiếu dữ liệu' } });
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = (n: string) => header.indexOf(n);
    if (col('publication_id') < 0 && col('external_post_id') < 0) throw new DomainError('validation_failed', 'Thiếu cột publication_id hoặc external_post_id', { fieldErrors: { csv: 'Thiếu cột định danh bản đăng' } });
    if (rows.length - 1 > 2000) throw new DomainError('validation_failed', 'Tối đa 2.000 dòng mỗi lần nhập', { fieldErrors: { csv: 'Quá nhiều dòng' } });
    const errors: { line: number; message: string }[] = [];
    let succeeded = 0;
    const num = (s: string | undefined, line: number, name: string): number | null | undefined => {
      if (s == null || s.trim() === '') return null;
      const n = Number(s.replace(/[.\s](?=\d{3}\b)/g, '').replace(',', '.'));
      if (!Number.isFinite(n) || n < 0) throw new Error(`Dòng ${line}: ${name} không hợp lệ (${s})`);
      return name === 'completion_rate' ? n : Math.round(n);
    };
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const line = i + 1;
      try {
        const pid = col('publication_id') >= 0 ? r[col('publication_id')]?.trim() : '';
        const ext = col('external_post_id') >= 0 ? r[col('external_post_id')]?.trim() : '';
        let p: any = null;
        if (pid) {
          if (!/^[0-9a-f-]{36}$/i.test(pid)) throw new Error(`Dòng ${line}: publication_id không hợp lệ`);
          p = await one(pool, `select id, channel_id, published_at, status, is_demo from publications where id = $1 and workspace_id = $2`, [pid, ctx.ws]);
        } else if (ext) {
          p = await one(pool, `select id, channel_id, published_at, status, is_demo from publications where external_post_id = $1 and workspace_id = $2`, [ext, ctx.ws]);
        }
        if (!p || (ctx.channelScope != null && !ctx.channelScope.includes(p.channel_id))) throw new Error(`Dòng ${line}: không thấy bản đăng trong phạm vi`);
        if (p.status !== 'published') throw new Error(`Dòng ${line}: bản đăng chưa xuất bản`);
        const obsRaw = col('observed_at') >= 0 ? r[col('observed_at')]?.trim() : '';
        const observed = obsRaw ? new Date(obsRaw) : new Date();
        if (Number.isNaN(observed.getTime())) throw new Error(`Dòng ${line}: observed_at không hợp lệ`);
        if (observed.getTime() > Date.now() + 5 * 60_000) throw new Error(`Dòng ${line}: observed_at ở tương lai`);
        const metrics: Record<string, number | null> = {};
        for (const k of ['views', 'likes', 'comments', 'shares']) metrics[k] = col(k) >= 0 ? (num(r[col(k)], line, k) ?? null) : null;
        if (col('completion_rate') >= 0) metrics.completion_rate = num(r[col('completion_rate')], line, 'completion_rate') ?? null;
        if (Object.values(metrics).every((v) => v == null)) throw new Error(`Dòng ${line}: không có chỉ số nào`);
        await insertPublicationSnapshot(pool, ctx.ws, p, { observed_at: observed, metrics, source: b.source_note ? `import:${b.source_note}` : 'import', collection_method: 'import', is_demo: p.is_demo });
        succeeded++;
      } catch (e) {
        errors.push({ line, message: (e as Error).message });
      }
    }
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'metrics.csv_import', entity_type: 'analytics', after: { succeeded, failed: errors.length }, request_id: req.id });
    return ok(req, reply, { succeeded, failed: errors.length, errors: errors.slice(0, 100) });
  });

  /** Làm mới dữ liệu: xếp lịch đồng bộ qua kết nối đã xác minh; không có thì báo lý do. */
  app.post('/analytics/sync', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const conn = await one<{ n: number }>(
      pool,
      `select count(*)::int n from connections where workspace_id = $1 and status = 'connected'
          and (capabilities->'fetch_metrics'->>'supported')::boolean and (capabilities->'fetch_metrics'->>'verified')::boolean
          and (not is_mock or $2)`,
      [ctx.ws, ctx.wsIsDemo || process.env.APP_ENV === 'test'],
    );
    if (!conn!.n) return ok(req, reply, { candidates: 0, enqueued: 0, reason: 'Chưa có kết nối lấy chỉ số đã xác minh. Dùng nhập thủ công hoặc CSV.' });
    const params: unknown[] = [ctx.ws];
    const scope = ctx.channelScope != null ? (params.push(ctx.channelScope), ` and channel_id = any($2::uuid[])`) : '';
    const ids = (await q<{ id: string }>(pool, `select id from publications where workspace_id = $1 and status = 'published'${scope}`, params)).map((r) => r.id);
    const r = ids.length ? await enqueueDueMetricSyncs(pool, { workspace_id: ctx.ws, publication_ids: ids }) : { candidates: 0, enqueued: 0 };
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'metrics.sync_request', entity_type: 'analytics', after: r, request_id: req.id });
    return ok(req, reply, { ...r, reason: r.candidates ? undefined : 'Không có bản đăng nào cần đồng bộ (đã có snapshot trong 1 giờ qua hoặc chưa có mã bài)' }, {}, 202);
  });

  /** Danh sách bản đăng đã xuất bản để chọn khi nhập chỉ số. */
  app.get('/analytics/publications', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const params: unknown[] = [ctx.ws];
    const scope = ctx.channelScope != null ? (params.push(ctx.channelScope), ` and p.channel_id = any($2::uuid[])`) : '';
    const rows = await q(
      pool,
      `select p.id, p.published_at, p.external_post_id, v.code as video_code, v.title, c.name as channel_name, c.platform, p.is_demo
         from publications p join video_versions vv on vv.id = p.video_version_id join videos v on v.id = vv.video_id join channels c on c.id = p.channel_id
        where p.workspace_id = $1 and p.status = 'published'${scope} order by p.published_at desc limit 200`,
      params,
    );
    return ok(req, reply, rows);
  });

}
