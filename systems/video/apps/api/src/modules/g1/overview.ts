import type { FastifyInstance } from 'fastify';
import { overviewQuery, STATUS_LABELS, type Kpi, type MoneyTotal, type OverviewResponse, type Period } from '@tva/contracts';
import { q, type Pool } from '@tva/domain';
import { requireCtx, type Ctx } from '../../context';
import { ok, parse } from '../../http';
import { channelClause, PERIOD_MS, resolveChannelSet, type ChannelSet } from './common';

/**
 * S01 Tổng quan điều hành. Mỗi KPI có nguồn, thời điểm đồng bộ, mức bao phủ;
 * thiếu dữ liệu trả null kèm lý do; so kỳ trước chỉ khi kỳ trước có mẫu tương đương.
 */
type Win = { from: Date; to: Date };

const BUCKETS: Record<Period, { n: number; ms: number }> = {
  '24h': { n: 6, ms: 4 * 3_600_000 },
  '7d': { n: 7, ms: 86_400_000 },
  '30d': { n: 30, ms: 86_400_000 },
  '90d': { n: 13, ms: 7 * 86_400_000 },
};

function delta(cur: number | null, prev: number | null, curCov = 1, prevCov = 1): { delta: number | null; delta_reason: string | null } {
  if (cur == null) return { delta: null, delta_reason: null };
  if (prev == null || prev === 0) return { delta: null, delta_reason: 'Kỳ trước chưa có mẫu tương đương để so sánh' };
  if (Math.abs(curCov - prevCov) > 0.2) return { delta: null, delta_reason: 'Mức bao phủ dữ liệu hai kỳ chênh lệch, không so sánh' };
  return { delta: (cur - prev) / prev, delta_reason: null };
}

async function completedVideos(db: Pool, ws: string, set: ChannelSet, w: Win): Promise<number> {
  const p: unknown[] = [ws, w.from, w.to];
  const r = await q<{ n: number }>(
    db,
    `select count(distinct vv.video_id)::int n from video_versions vv join videos v on v.id = vv.video_id
      where vv.workspace_id = $1 and vv.status in ('review_required','approved','changes_requested','rejected')
        and vv.created_at >= $2 and vv.created_at < $3 and v.archived_at is null${channelClause(set, p, 'v.channel_id')}`,
    p,
  );
  return r[0]?.n ?? 0;
}

async function publishedCount(db: Pool, ws: string, set: ChannelSet, w: Win): Promise<number> {
  const p: unknown[] = [ws, w.from, w.to];
  const r = await q<{ n: number }>(db, `select count(*)::int n from publications where workspace_id = $1 and status = 'published' and published_at >= $2 and published_at < $3${channelClause(set, p, 'channel_id')}`, p);
  return r[0]?.n ?? 0;
}

type Series = { published_at: Date | null; points: { t: number; v: number }[] };

async function publicationViewSeries(db: Pool, ws: string, set: ChannelSet): Promise<{ series: Map<string, Series>; lastObserved: Date | null }> {
  const p: unknown[] = [ws];
  const pubs = await q<{ id: string; published_at: Date | null }>(db, `select id, published_at from publications where workspace_id = $1 and status = 'published'${channelClause(set, p, 'channel_id')}`, p);
  const series = new Map<string, Series>(pubs.map((x) => [x.id, { published_at: x.published_at, points: [] }]));
  let lastObserved: Date | null = null;
  if (pubs.length) {
    const snaps = await q<{ publication_id: string; observed_at: Date; views: string | null }>(
      db,
      `select publication_id, observed_at, metrics->>'views' as views from metric_snapshots
        where workspace_id = $1 and publication_id = any($2::uuid[]) and error_code is null and metrics->>'views' is not null order by observed_at`,
      [ws, pubs.map((x) => x.id)],
    );
    for (const s of snaps) {
      series.get(s.publication_id)?.points.push({ t: new Date(s.observed_at).getTime(), v: Number(s.views) });
      if (!lastObserved || new Date(s.observed_at) > lastObserved) lastObserved = new Date(s.observed_at);
    }
  }
  return { series, lastObserved };
}

function lastAtOrBefore(points: { t: number; v: number }[], t: number): number | undefined {
  let out: number | undefined;
  for (const p of points) if (p.t <= t) out = p.v;
  return out;
}

/** Lượt xem tăng trong cửa sổ = mốc cuối ≤ to − mốc cuối ≤ from (0 nếu đăng trong cửa sổ). */
function viewsInWindow(series: Map<string, Series>, w: Win): { value: number | null; covered: number; eligible: number } {
  let sum = 0;
  let covered = 0;
  let eligible = 0;
  for (const s of series.values()) {
    const pub = s.published_at ? new Date(s.published_at).getTime() : null;
    if (pub != null && pub >= w.to.getTime()) continue;
    eligible++;
    const end = lastAtOrBefore(s.points, w.to.getTime());
    if (end === undefined) continue;
    let start = lastAtOrBefore(s.points, w.from.getTime());
    if (start === undefined) {
      if (pub != null && pub >= w.from.getTime()) start = 0;
      else continue;
    }
    sum += Math.max(0, end - start);
    covered++;
  }
  return { value: covered ? sum : null, covered, eligible };
}

async function followerGrowth(db: Pool, ws: string, set: ChannelSet, w: Win) {
  const p: unknown[] = [ws];
  const channels = await q<{ id: string }>(db, `select id from channels where workspace_id = $1 and archived_at is null${channelClause({ ids: set.ids, includeNull: false }, p, 'id')}`, p);
  if (!channels.length) return { value: null as number | null, coverage: null as number | null, synced: null as Date | null, reason: 'Chưa có kênh trong phạm vi' };
  const snaps = await q<{ channel_id: string; observed_at: Date; followers: string }>(
    db,
    `select channel_id, observed_at, metrics->>'followers' as followers from metric_snapshots
      where workspace_id = $1 and channel_id = any($2::uuid[]) and error_code is null and metrics->>'followers' is not null order by observed_at`,
    [ws, channels.map((c) => c.id)],
  );
  const by = new Map<string, { t: number; v: number }[]>();
  let synced: Date | null = null;
  for (const s of snaps) {
    const arr = by.get(s.channel_id) ?? [];
    arr.push({ t: new Date(s.observed_at).getTime(), v: Number(s.followers) });
    by.set(s.channel_id, arr);
    if (!synced || new Date(s.observed_at) > synced) synced = new Date(s.observed_at);
  }
  let sum = 0;
  let covered = 0;
  for (const c of channels) {
    const pts = by.get(c.id) ?? [];
    const end = lastAtOrBefore(pts, w.to.getTime());
    let start = lastAtOrBefore(pts, w.from.getTime());
    if (start === undefined) start = pts.find((x) => x.t >= w.from.getTime() && x.t <= w.to.getTime())?.v;
    if (end === undefined || start === undefined) continue;
    sum += end - start;
    covered++;
  }
  if (!covered) return { value: null, coverage: 0, synced, reason: 'Chưa có số liệu người theo dõi cấp kênh (chưa kết nối lấy chỉ số hoặc chưa nhập thủ công)' };
  return { value: sum, coverage: covered / channels.length, synced, reason: null };
}

async function costTotals(db: Pool, ws: string, set: ChannelSet, w: Win): Promise<{ totals: MoneyTotal[]; has_estimate: boolean; last: Date | null }> {
  const p: unknown[] = [ws, w.from, w.to];
  const rows = await q<{ currency: string; entry_type: string; is_estimate: boolean; s: number; last: Date }>(
    db,
    `select c.currency, c.entry_type, c.is_estimate, sum(c.amount_minor)::bigint s, max(c.created_at) last
       from cost_ledger c
       left join runs r on r.id = c.run_id
       left join videos v on v.id = r.video_id
       left join tasks t on t.id = c.task_id
       left join lateral (select channel_id from videos vt where vt.task_id = c.task_id limit 1) v2 on true
      where c.workspace_id = $1 and c.created_at >= $2 and c.created_at < $3 and c.entry_type in ('actual','refunded')
        ${channelClause(set, p, 'coalesce(v.channel_id, v2.channel_id, t.channel_ids[1])')}
      group by 1,2,3`,
    p,
  );
  const map = new Map<string, number>();
  let has_estimate = false;
  let last: Date | null = null;
  for (const r of rows) {
    map.set(r.currency, (map.get(r.currency) ?? 0) + (r.entry_type === 'refunded' ? -Number(r.s) : Number(r.s)));
    if (r.entry_type === 'actual' && r.is_estimate) has_estimate = true;
    if (!last || new Date(r.last) > last) last = new Date(r.last);
  }
  return { totals: [...map.entries()].map(([currency, amount_minor]) => ({ currency, amount_minor })), has_estimate, last };
}

const vnd = (t: MoneyTotal[]) => t.find((x) => x.currency === 'VND')?.amount_minor ?? null;

export async function computeOverview(db: Pool, ctx: Ctx, query: { brand_id?: string; channel_id?: string; period: Period }): Promise<OverviewResponse> {
  const set = await resolveChannelSet(db, ctx, query);
  const now = new Date();
  const span = PERIOD_MS[query.period];
  const cur: Win = { from: new Date(now.getTime() - span), to: now };
  const prev: Win = { from: new Date(now.getTime() - 2 * span), to: cur.from };
  const nowIso = now.toISOString();

  const [cCur, cPrev, pCur, pPrev] = await Promise.all([completedVideos(db, ctx.ws, set, cur), completedVideos(db, ctx.ws, set, prev), publishedCount(db, ctx.ws, set, cur), publishedCount(db, ctx.ws, set, prev)]);

  const { series, lastObserved } = await publicationViewSeries(db, ctx.ws, set);
  const vCur = viewsInWindow(series, cur);
  const vPrev = viewsInWindow(series, prev);
  const vCov = vCur.eligible ? vCur.covered / vCur.eligible : null;
  const vPrevCov = vPrev.eligible ? vPrev.covered / vPrev.eligible : 0;
  const viewsReason = !series.size
    ? 'Chưa có bản đăng nào đã xuất bản trong phạm vi'
    : vCur.value == null
      ? 'Chưa có số liệu lượt xem từ nguồn (chưa kết nối lấy chỉ số hoặc chưa nhập thủ công)'
      : null;

  const fCur = await followerGrowth(db, ctx.ws, set, cur);
  const fPrev = await followerGrowth(db, ctx.ws, set, prev);

  const costCur = await costTotals(db, ctx.ws, set, cur);
  const costPrev = await costTotals(db, ctx.ws, set, prev);
  const cpv: MoneyTotal[] | null = cCur > 0 ? costCur.totals.map((t) => ({ currency: t.currency, amount_minor: Math.round(t.amount_minor / cCur) })) : null;
  const cpvPrev = cPrev > 0 ? costPrev.totals.map((t) => ({ currency: t.currency, amount_minor: Math.round(t.amount_minor / cPrev) })) : null;

  const internal = 'Dữ liệu nội bộ hệ thống';
  const kpis: OverviewResponse['kpis'] = {
    completed_videos: { value: cCur, ...delta(cCur, cPrev), synced_at: nowIso, coverage: 1, source: `${internal} (phiên bản đã qua kiểm tra chất lượng)` },
    published_videos: { value: pCur, ...delta(pCur, pPrev), synced_at: nowIso, coverage: 1, source: `${internal} (chỉ tính bản đăng đã xác nhận xuất bản)` },
    views: { value: vCur.value, reason: viewsReason, ...delta(vCur.value, vPrev.value, vCov ?? 0, vPrevCov), synced_at: lastObserved?.toISOString() ?? null, coverage: vCov, source: 'Snapshot chỉ số bản đăng (nền tảng, nhập thủ công hoặc demo)' },
    follower_growth: { value: fCur.value, reason: fCur.reason, ...delta(fCur.value, fPrev.value, fCur.coverage ?? 0, fPrev.coverage ?? 0), synced_at: fCur.synced?.toISOString() ?? null, coverage: fCur.coverage, source: 'Snapshot chỉ số cấp kênh' },
    cost: {
      value: costCur.totals,
      reason: costCur.totals.length ? null : 'Chưa phát sinh chi phí trong kỳ',
      ...delta(vnd(costCur.totals), vnd(costPrev.totals)),
      synced_at: nowIso,
      coverage: 1,
      source: 'Sổ chi phí (actual trừ hoàn tiền)',
      has_estimate: costCur.has_estimate,
    },
    cost_per_video: {
      value: cpv,
      reason: cpv ? null : 'Chưa có video hoàn thành trong kỳ',
      ...delta(cpv ? vnd(cpv) : null, cpvPrev ? vnd(cpvPrev) : null),
      synced_at: nowIso,
      coverage: 1,
      source: 'Chi phí thực tế chia số video hoàn thành cùng kỳ',
    },
  };

  // Xu hướng
  const b = BUCKETS[query.period];
  const trend: OverviewResponse['trend'] = [];
  const pp: unknown[] = [ctx.ws, new Date(now.getTime() - b.n * b.ms)];
  const pubTimes = await q<{ published_at: Date }>(db, `select published_at from publications where workspace_id = $1 and status = 'published' and published_at >= $2${channelClause(set, pp, 'channel_id')}`, pp);
  for (let i = b.n - 1; i >= 0; i--) {
    const w: Win = { from: new Date(now.getTime() - (i + 1) * b.ms), to: new Date(now.getTime() - i * b.ms) };
    const views = viewsInWindow(series, w);
    trend.push({
      date: w.from.toISOString(),
      views: views.value,
      published: pubTimes.filter((x) => new Date(x.published_at) >= w.from && new Date(x.published_at) < w.to).length,
    });
  }

  // Tiến độ sản xuất
  const sp: unknown[] = [ctx.ws];
  const stages = await q<{ stage: string; n: number; failed: number }>(
    db,
    `select stage, count(*)::int n, count(*) filter (where exec_state = 'failed')::int failed from videos where workspace_id = $1 and archived_at is null${channelClause(set, sp, 'channel_id')} group by stage`,
    sp,
  );
  const production = Object.keys(STATUS_LABELS.video_stage).map((s) => ({ stage: s, label: STATUS_LABELS.video_stage[s].label, count: stages.find((x) => x.stage === s)?.n ?? 0 }));
  const production_failed = stages.reduce((s, x) => s + x.failed, 0);

  // Cần quyết định
  const ap: unknown[] = [ctx.ws];
  const appr = await q<{ pending: number; overdue: number }>(
    db,
    `select count(*) filter (where a.decision = 'pending')::int pending, count(*) filter (where a.decision = 'pending' and a.due_at < now())::int overdue
       from approvals a
       left join video_versions vv on a.subject_type = 'video_version' and vv.id = a.subject_id
       left join videos v on v.id = vv.video_id
       left join publications pb on a.subject_type = 'publication' and pb.id = a.subject_id
      where a.workspace_id = $1${channelClause(set, ap, 'coalesce(v.channel_id, pb.channel_id)')}`,
    ap,
  );
  const op: unknown[] = [ctx.ws];
  let brandSql = '';
  if (query.brand_id) {
    op.push(query.brand_id);
    brandSql = ` and (brand_id = $${op.length} or brand_id is null)`;
  }
  const newOpps = await q<{ n: number }>(db, `select count(*)::int n from opportunities where workspace_id = $1 and status = 'new'${brandSql}`, op);
  const opportunities = await q<any>(
    db,
    `select id, title, topic, status, confidence, is_demo, (scores->>'priority')::numeric as priority, (scores->>'burst')::numeric as burst
       from opportunities where workspace_id = $1 and status in ('new','evaluating','selected')${brandSql}
      order by (scores->>'priority')::numeric desc nulls last, created_at desc limit 5`,
    op,
  );

  // Sức khoẻ agent
  const agents = await q<any>(
    db,
    `select a.id, a.name, a.agent_type, a.status, a.is_demo, a.escalation_owner, coalesce(acv.config->'target_channels', '[]'::jsonb) as target_channels
       from agents a left join agent_config_versions acv on acv.id = a.current_config_version_id
      where a.workspace_id = $1 and a.archived_at is null order by a.name`,
    [ctx.ws],
  );
  const assigns = await q<{ agent_id: string; channel_id: string }>(db, `select agent_id, channel_id from channel_agent_assignments where workspace_id = $1`, [ctx.ws]);
  const chs = await q<{ id: string; name: string; platform: string }>(db, `select id, name, platform from channels where workspace_id = $1`, [ctx.ws]);
  const chMap = new Map(chs.map((c) => [c.id, c]));
  const runStats = await q<{ agent_id: string; ok: number; failed: number }>(
    db,
    `select agent_id, count(*) filter (where status = 'succeeded')::int ok, count(*) filter (where status = 'failed')::int failed
       from runs where workspace_id = $1 and agent_id is not null and created_at >= $2 group by agent_id`,
    [ctx.ws, cur.from],
  );
  const vp: unknown[] = [ctx.ws, cur.from];
  const vids = await q<{ agent_id: string; n: number }>(db, `select agent_id, count(*)::int n from videos where workspace_id = $1 and agent_id is not null and created_at >= $2${channelClause(set, vp, 'channel_id')} group by agent_id`, vp);
  const lastErr = await q<{ agent_id: string; id: string; error: any; finished_at: Date }>(
    db,
    `select distinct on (agent_id) agent_id, id, error, coalesce(finished_at, updated_at) finished_at from runs
      where workspace_id = $1 and agent_id is not null and status = 'failed' and created_at >= $2 order by agent_id, created_at desc`,
    [ctx.ws, cur.from],
  );
  const agentRows: OverviewResponse['agents'] = [];
  for (const a of agents) {
    const ids = new Set<string>([...(a.target_channels as string[]), ...assigns.filter((x) => x.agent_id === a.id).map((x) => x.channel_id)]);
    const channels = [...ids].map((id) => chMap.get(id)).filter(Boolean) as { id: string; name: string; platform: string }[];
    if (set.ids != null && !set.includeNull && !channels.some((c) => set.ids!.includes(c.id))) continue;
    if (ctx.channelScope != null && channels.length && !channels.some((c) => ctx.channelScope!.includes(c.id))) continue;
    const rs = runStats.find((x) => x.agent_id === a.id);
    const total = (rs?.ok ?? 0) + (rs?.failed ?? 0);
    const le = lastErr.find((x) => x.agent_id === a.id);
    agentRows.push({
      id: a.id,
      name: a.name,
      agent_type: a.agent_type,
      status: a.status,
      channels: channels.filter((c) => ctx.channelScope == null || ctx.channelScope.includes(c.id)),
      videos_in_period: vids.find((x) => x.agent_id === a.id)?.n ?? 0,
      run_success_rate: total ? (rs!.ok / total) : null,
      runs_in_period: total,
      last_error: le ? { run_id: le.id, message: String(le.error?.error?.message ?? le.error?.message ?? (le.error?.step_key ? `Bước ${le.error.step_key} lỗi` : 'Lần chạy lỗi')), at: new Date(le.finished_at).toISOString() } : null,
      is_demo: a.is_demo,
    });
  }

  // Cảnh báo cần xử lý (có người phụ trách và đường dẫn xử lý)
  const alerts: OverviewResponse['alerts'] = [];
  const inc = await q<any>(db, `select i.*, u.name owner_name from incidents i left join users u on u.id = i.owner_id where i.workspace_id = $1 and i.status <> 'resolved' order by i.created_at desc limit 5`, [ctx.ws]);
  for (const i of inc) alerts.push({ kind: 'incident', title: i.title, body: i.source, link: '/settings?tab=operations', severity: i.severity, owner_name: i.owner_name, at: new Date(i.created_at).toISOString() });
  const failedRuns = await q<any>(
    db,
    `select r.id, r.error, coalesce(r.finished_at, r.updated_at) at, a.name agent_name, u.name owner_name from runs r
       left join agents a on a.id = r.agent_id left join users u on u.id = a.escalation_owner
      where r.workspace_id = $1 and r.status = 'failed' and r.created_at >= $2 order by r.created_at desc limit 5`,
    [ctx.ws, cur.from],
  );
  for (const r of failedRuns) alerts.push({ kind: 'run_failed', title: `Lần chạy lỗi${r.agent_name ? `: ${r.agent_name}` : ''}`, body: r.error?.error?.message ?? r.error?.message ?? null, link: `/agents/runs/${r.id}`, severity: 'error', owner_name: r.owner_name, at: new Date(r.at).toISOString() });
  const conns = await q<any>(db, `select c.id, c.provider, c.account_label, c.status, c.updated_at, u.name owner_name from connections c left join users u on u.id = c.manager_user_id where c.workspace_id = $1 and c.status in ('reconnect_required','error')`, [ctx.ws]);
  for (const c of conns) alerts.push({ kind: 'connection', title: `Kết nối ${c.account_label ?? c.provider} cần xử lý`, body: c.status === 'reconnect_required' ? 'Cần kết nối lại' : 'Kết nối lỗi', link: '/settings?tab=connections', severity: 'warning', owner_name: c.owner_name, at: new Date(c.updated_at).toISOString() });

  return {
    period: query.period,
    window: { from: cur.from.toISOString(), to: cur.to.toISOString() },
    kpis,
    trend,
    production,
    production_failed,
    decisions: { pending_approvals: appr[0]?.pending ?? 0, overdue_approvals: appr[0]?.overdue ?? 0, new_opportunities: newOpps[0]?.n ?? 0 },
    opportunities: opportunities.map((o) => ({ ...o, priority: o.priority == null ? null : Number(o.priority), burst: o.burst == null ? null : Number(o.burst) })),
    agents: agentRows,
    alerts,
    is_demo: ctx.wsIsDemo,
  };
}

export async function overviewRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/overview', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const query = parse(overviewQuery, req.query);
    const data = await computeOverview(pool, ctx, { brand_id: query.brand_id || undefined, channel_id: query.channel_id || undefined, period: query.period });
    return ok(req, reply, data);
  });
}

export type { Kpi };
