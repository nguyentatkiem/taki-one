import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  bulkVideosBody,
  createVideoBody,
  listQuery,
  PRODUCTION_STAGES,
  videoRegenerateSceneBody,
  videoScriptBody,
  videoStageBody,
  videoStartRunBody,
  updateVideoBody,
  agentConfigSchema,
  type ProductionBoard,
} from '@tva/contracts';
import { assertStageMove, audit, DomainError, emit, one, q, resolveCapability, tx, type Pool, type Db } from '@tva/domain';
import { buildRunSnapshot, createRun, loadWorkflow } from '@tva/workflows';
import { requireCtx, requirePermission, type Ctx } from '../../context';
import { keyset, ok, parse } from '../../http';
import { assertRevision, idempotencyKey, withIdempotency } from '../../idempotency';
import { activeRunOf, createVideoRecord, deriveExecState, estimateSpeechMs, setVideoProgress, STAGE_LABELS, videoCostTotals } from '../../../../../packages/domain/src/services/groups/g4-video';
import { CARD_JOINS, CARD_SELECT, loadVideoScoped, mediaUrl, toCard, userNames, videoFilters } from './cards';

const PERIODS: Record<string, string> = { '24h': '24 hours', '7d': '7 days', '30d': '30 days', '90d': '90 days' };
const idParam = z.object({ id: z.uuid() });

const listQs = listQuery.extend({
  view: z.enum(['kanban', 'table']).default('kanban'),
  stage: z.string().optional(),
  channel_id: z.uuid().optional(),
  brand_id: z.uuid().optional(),
  agent_id: z.uuid().optional(),
  opportunity_id: z.uuid().optional(),
  task_id: z.uuid().optional(),
  exec_state: z.enum(['idle', 'running', 'failed', 'paused']).optional(),
  include_done: z.enum(['0', '1']).optional(),
  include_archived: z.enum(['0', '1']).optional(),
  period: z.string().optional(),
  per_column: z.coerce.number().int().min(1).max(50).default(12),
});

async function loadAgentForRun(db: Db, ws: string, agentId: string) {
  const a = await one<any>(db, `select id, name, status, agent_type, current_config_version_id from agents where id = $1 and workspace_id = $2 and archived_at is null`, [agentId, ws]);
  if (!a) throw new DomainError('not_found', 'Agent không tồn tại trong workspace');
  if (a.status === 'stopped') throw new DomainError('business_rule', 'Agent đã dừng, không nhận việc mới');
  if (a.status === 'paused') throw new DomainError('business_rule', 'Agent đang tạm dừng, không nhận việc mới');
  if (!a.current_config_version_id) throw new DomainError('business_rule', 'Agent chưa có phiên bản cấu hình; hoàn tất thiết lập agent trước');
  return a;
}

/** Tạo run sản xuất cho một video (chụp cấu hình agent hiện hành). */
export async function startProductionRun(db: Db, ctx: Ctx, video: any, agentId: string, requestId?: string) {
  await loadAgentForRun(db, ctx.ws, agentId);
  const active = await activeRunOf(db, ctx.ws, video.id);
  if (active) throw new DomainError('conflict', 'Video đang có lần chạy chưa kết thúc');
  const snap = await buildRunSnapshot(db, ctx.ws, { agent_id: agentId, task_id: video.task_id, video_id: video.id, channel_id: video.channel_id, brief: { ...(video.brief ?? {}), title: video.title, goal: video.goal } });
  const run = await createRun(db, {
    workspace_id: ctx.ws,
    kind: 'production',
    agent_id: agentId,
    task_id: video.task_id,
    video_id: video.id,
    agent_config_version_id: snap.agent_config_version_id,
    graph: snap.graph,
    config_snapshot: snap.config_snapshot,
    created_by: ctx.userId,
    trigger: 'manual',
    is_demo: ctx.wsIsDemo,
    request_id: requestId,
  });
  await q(db, `update videos set agent_id = coalesce(agent_id, $2), exec_state = 'running', style_version_id = coalesce($3, style_version_id), updated_at = now() where id = $1`, [video.id, agentId, snap.config_snapshot.style?.style_version_id ?? null]);
  return run;
}

export default async function videoRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  /* ---------------- S16: bảng sản xuất ---------------- */
  app.get('/videos', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(listQs, req.query);
    const params: unknown[] = [];
    const where = videoFilters(ctx, qs, params);

    if (qs.view === 'table') {
      const doneSql = qs.include_done === '1' || qs.stage ? '' : ` and v.stage <> 'done'`;
      const ks = keyset(qs.cursor, qs.limit, params, 'v', 'updated_at');
      const rows = await q(pool, `select ${CARD_SELECT} from videos v ${CARD_JOINS} where ${where}${doneSql}${ks.where}${ks.limitSql}`, ks.params);
      const page = ks.finish(rows as any[]);
      const total = await one<{ n: number }>(pool, `select count(*)::int n from videos v where ${where}${doneSql}`, params);
      return ok(req, reply, page.rows.map((r) => toCard(r, ctx.ws)), { next_cursor: page.next_cursor, total: total?.n ?? 0 });
    }

    const stages = qs.include_done === '1' ? [...PRODUCTION_STAGES, 'done'] : [...PRODUCTION_STAGES];
    const pStages = params.length + 1;
    const pPer = params.length + 2;
    const rows = await q(
      pool,
      `with ranked as (
         select v.id, row_number() over (partition by v.stage order by v.updated_at desc, v.id desc) rn
           from videos v where ${where} and v.stage = any($${pStages}))
       select ${CARD_SELECT} from ranked k join videos v on v.id = k.id ${CARD_JOINS}
        where k.rn <= $${pPer} order by v.updated_at desc`,
      [...params, stages, qs.per_column],
    );
    const agg = await q<{ stage: string; n: number }>(pool, `select v.stage, count(*)::int n from videos v where ${where} group by v.stage`, params);
    const costAgg = await q<{ stage: string; currency: string; amount: number }>(
      pool,
      `select v.stage, l.currency, sum(case when l.entry_type = 'actual' then l.amount_minor when l.entry_type = 'refunded' then -l.amount_minor else 0 end)::bigint amount
         from videos v join runs r on r.video_id = v.id join cost_ledger l on l.run_id = r.id
        where ${where} group by v.stage, l.currency`,
      params,
    );
    const columns: ProductionBoard['columns'] = stages.map((s) => ({
      stage: s,
      label: STAGE_LABELS[s],
      count: agg.find((a) => a.stage === s)?.n ?? 0,
      cost: costAgg.filter((c) => c.stage === s).map((c) => ({ currency: c.currency, amount_minor: Number(c.amount) })),
      items: (rows as any[]).filter((r) => r.stage === s).map((r) => toCard(r, ctx.ws)),
    }));

    // KPI theo kỳ (so kỳ trước chỉ khi có mẫu)
    const interval = PERIODS[qs.period ?? '7d'] ?? '7 days';
    const ip = params.length + 1;
    const kpi = await one<any>(
      pool,
      `select
         (select count(*)::int from videos v where ${where} and v.stage not in ('awaiting_review','done')) as in_production,
         (select count(distinct vv.video_id)::int from video_versions vv join videos v on v.id = vv.video_id
            where ${where} and vv.status in ('review_required','approved','changes_requested','rejected') and vv.created_at >= now() - $${ip}::interval) as completed,
         (select count(distinct vv.video_id)::int from video_versions vv join videos v on v.id = vv.video_id
            where ${where} and vv.status in ('review_required','approved','changes_requested','rejected') and vv.created_at >= now() - 2 * $${ip}::interval and vv.created_at < now() - $${ip}::interval) as completed_prev,
         (select count(*)::int from videos v where ${where} and exists (select 1 from runs r where r.video_id = v.id and r.status in ('queued','running','cancel_requested'))) as processing,
         (select count(*)::int from videos v left join video_versions vv on vv.id = v.current_version_id
            where ${where} and (vv.status = 'failed' or (select r.status from runs r where r.video_id = v.id order by r.created_at desc limit 1) = 'failed')) as failing`,
      [...params, interval],
    );
    const cost = await q<{ currency: string; cur: number; prev: number }>(
      pool,
      `select l.currency,
          sum(case when l.created_at >= now() - $${ip}::interval then (case when l.entry_type = 'actual' then l.amount_minor when l.entry_type = 'refunded' then -l.amount_minor else 0 end) else 0 end)::bigint cur,
          sum(case when l.created_at < now() - $${ip}::interval then (case when l.entry_type = 'actual' then l.amount_minor when l.entry_type = 'refunded' then -l.amount_minor else 0 end) else 0 end)::bigint prev
         from videos v join runs r on r.video_id = v.id join cost_ledger l on l.run_id = r.id
        where ${where} and l.created_at >= now() - 2 * $${ip}::interval group by l.currency`,
      [...params, interval],
    );
    const board: ProductionBoard = {
      kpis: {
        in_production: kpi.in_production,
        completed: { value: kpi.completed, previous: kpi.completed_prev > 0 ? kpi.completed_prev : null },
        processing: kpi.processing,
        failing: kpi.failing,
        cost: cost.map((c) => ({ currency: c.currency, amount_minor: Number(c.cur), previous: Number(c.prev) > 0 ? Number(c.prev) : null })),
        period: qs.period ?? '7d',
      },
      columns,
    };
    return ok(req, reply, board);
  });

  /* ---------------- Tạo video (thủ công hoặc từ cơ hội) ---------------- */
  app.post('/videos', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const body = parse(createVideoBody, req.body);
    const key = idempotencyKey(req)!;
    const { result, replayed } = await withIdempotency(pool, ctx.ws, 'videos.create', key, async (c) => {
      const ch = await one<any>(c, `select id, status from channels where id = $1 and workspace_id = $2 and archived_at is null`, [body.channel_id, ctx.ws]);
      if (!ch || (ctx.channelScope && !ctx.channelScope.includes(ch.id))) throw new DomainError('validation_failed', 'Kênh không hợp lệ', { fieldErrors: { channel_id: 'Kênh không tồn tại trong phạm vi của bạn' } });
      if (body.agent_id) {
        const ag = await one(c, `select id from agents where id = $1 and workspace_id = $2 and archived_at is null`, [body.agent_id, ctx.ws]);
        if (!ag) throw new DomainError('validation_failed', 'Agent không hợp lệ', { fieldErrors: { agent_id: 'Không tồn tại trong workspace' } });
        if (body.start) await loadAgentForRun(c, ctx.ws, body.agent_id);
      }
      let brief: Record<string, unknown> = { ...body.brief };
      let goal = body.goal ?? null;
      if (body.opportunity_id) {
        const opp = await one<any>(c, `select id, title, topic, brief from opportunities where id = $1 and workspace_id = $2`, [body.opportunity_id, ctx.ws]);
        if (!opp) throw new DomainError('validation_failed', 'Cơ hội không hợp lệ', { fieldErrors: { opportunity_id: 'Không tồn tại trong workspace' } });
        brief = { ...(opp.brief ?? {}), topic: brief.topic ?? opp.topic ?? undefined, ...brief };
        goal = goal ?? (opp.brief?.goal as string) ?? null;
      }
      const videos: { id: string; code: string }[] = [];
      const runs: string[] = [];
      for (let i = 1; i <= body.variants; i++) {
        const title = body.variants > 1 ? `${body.title} (biến thể ${i})` : body.title;
        const v = await createVideoRecord(c, ctx.ws, {
          title, goal, channel_id: body.channel_id, agent_id: body.agent_id ?? null, opportunity_id: body.opportunity_id ?? null,
          brief, stage: 'idea', created_by: ctx.userId, is_demo: false,
          provenance: { source: body.opportunity_id ? 'opportunity' : 'manual', opportunity_id: body.opportunity_id ?? null, variant: i, variants: body.variants },
        });
        videos.push(v);
        await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'video.create', entity_type: 'video', entity_id: v.id, after: { title, code: v.code, channel_id: body.channel_id }, request_id: req.id });
        await emit(c, ctx.ws, 'video.created', { video_id: v.id });
        if (body.start && body.agent_id) {
          const video = await one<any>(c, `select * from videos where id = $1`, [v.id]);
          const run = await startProductionRun(c, ctx, video, body.agent_id, req.id);
          runs.push(run.id);
        }
      }
      return { videos, runs };
    });
    return ok(req, reply, result, { replayed }, replayed ? 200 : 201);
  });

  /* ---------------- Ước tính chi phí trước khi chạy ---------------- */
  app.get('/videos/estimate', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(z.object({ agent_id: z.uuid({ message: 'Chọn agent để ước tính' }), variants: z.coerce.number().int().min(1).max(10).default(1), scenes: z.coerce.number().int().min(1).max(12).default(4) }), req.query);
    const agent = await one<any>(pool, `select a.id, a.agent_type, acv.config from agents a left join agent_config_versions acv on acv.id = a.current_config_version_id where a.id = $1 and a.workspace_id = $2`, [qs.agent_id, ctx.ws]);
    if (!agent) throw new DomainError('not_found', 'Agent không tồn tại');
    if (!agent.config) throw new DomainError('business_rule', 'Agent chưa có phiên bản cấu hình');
    const cfg = agentConfigSchema.parse(agent.config);
    const { graph } = await loadWorkflow(pool, ctx.ws, cfg, agent.agent_type);
    const lines: any[] = [];
    const totals: Record<string, number> = {};
    for (const s of graph.steps) {
      if (!s.capability || !s.paid) continue;
      const qty = (s.foreach ? qs.scenes : 1) * qs.variants;
      try {
        const r = await resolveCapability(pool, ctx.ws, s.capability);
        const est = r.adapter.estimate(s.capability, { text: 'x'.repeat(200) });
        lines.push({ step: s.key, label: s.label, capability: s.capability, provider: r.adapter.label, is_mock: r.adapter.is_mock, unit_minor: est.amount_minor, currency: est.currency, qty, amount_minor: est.amount_minor * qty, basis: est.basis });
        totals[est.currency] = (totals[est.currency] ?? 0) + est.amount_minor * qty;
      } catch (e) {
        lines.push({ step: s.key, label: s.label, capability: s.capability, provider: null, qty, amount_minor: null, missing: true, reason: (e as Error).message });
      }
    }
    return ok(req, reply, { totals: Object.entries(totals).map(([currency, amount_minor]) => ({ currency, amount_minor })), lines, scenes: qs.scenes, variants: qs.variants, note: 'Ước tính theo đơn giá adapter trước khi chạy; chi phí thật ghi vào sổ khi chạy xong' });
  });

  /* ---------------- S17: hồ sơ video ---------------- */
  app.get('/videos/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const v = await loadVideoScoped(pool, ctx, id);
    const ws = ctx.ws;
    const [channel, agent, opp, task, style] = await Promise.all([
      v.channel_id ? one<any>(pool, `select c.id, c.name, c.platform, c.handle, c.timezone, c.status, b.id as brand_id, b.name as brand_name from channels c join brands b on b.id = c.brand_id where c.id = $1`, [v.channel_id]) : null,
      v.agent_id ? one<any>(pool, `select id, name, agent_type, status from agents where id = $1`, [v.agent_id]) : null,
      v.opportunity_id ? one<any>(pool, `select id, title, status, topic from opportunities where id = $1`, [v.opportunity_id]) : null,
      v.task_id ? one<any>(pool, `select id, title, status from tasks where id = $1`, [v.task_id]) : null,
      v.style_version_id ? one<any>(pool, `select sv.id, sv.version_label, sv.status, s.id as style_id, s.name from style_versions sv join styles s on s.id = sv.style_id where sv.id = $1`, [v.style_version_id]) : null,
    ]);
    const scripts = await q<any>(pool, `select id, revision_number, content, created_by, created_at from script_revisions where video_id = $1 and workspace_id = $2 order by revision_number desc`, [id, ws]);
    const scenes = await q<any>(pool, `select id, order_index, current_revision_id from scenes where video_id = $1 and workspace_id = $2 order by order_index`, [id, ws]);
    const revs = scenes.length ? await q<any>(pool, `select * from scene_revisions where scene_id = any($1) order by revision_number desc`, [scenes.map((s) => s.id)]) : [];
    const currentScript = scripts.find((s) => s.id === v.current_script_revision_id) ?? scripts[0] ?? null;
    const sceneCount = currentScript?.content?.scenes?.length ?? scenes.length;
    const versions = await q<any>(pool, `select vv.*, r.kind as run_kind, r.status as run_status from video_versions vv left join runs r on r.id = vv.run_id where vv.video_id = $1 and vv.workspace_id = $2 order by vv.version_number desc`, [id, ws]);
    const versionIds = versions.map((x) => x.id);
    const approvals = versionIds.length ? await q<any>(pool, `select * from approvals where workspace_id = $1 and subject_type = 'video_version' and subject_id = any($2) order by created_at desc`, [ws, versionIds]) : [];
    const pubs = versionIds.length
      ? await q<any>(pool, `select p.id, p.video_version_id, p.channel_id, c.name as channel_name, c.platform, c.timezone, p.status, p.mode, p.scheduled_at, p.published_at, p.external_url, p.blocked_reason, p.is_demo from publications p join channels c on c.id = p.channel_id where p.workspace_id = $1 and p.video_version_id = any($2) order by coalesce(p.scheduled_at, p.created_at) desc`, [ws, versionIds])
      : [];
    const runs = await q<any>(
      pool,
      `select r.id, r.kind, r.status, r.created_at, r.started_at, r.finished_at, r.error, r.agent_id, r.config_snapshot->'skills' as skills,
          (select count(distinct s.step_key)::int from step_runs s where s.run_id = r.id) total_steps,
          (select count(*)::int from (select distinct on (s.step_key) s.status from step_runs s where s.run_id = r.id order by s.step_key, s.attempt desc) x where x.status in ('succeeded','skipped')) done_steps
         from runs r where r.video_id = $1 and r.workspace_id = $2 order by r.created_at desc`,
      [id, ws],
    );
    const runIds = runs.map((r) => r.id);
    const runCosts = runIds.length
      ? await q<any>(pool, `select run_id, currency, sum(case when entry_type = 'actual' then amount_minor when entry_type = 'refunded' then -amount_minor else 0 end)::bigint amount, bool_or(entry_type = 'actual' and is_estimate) has_estimate from cost_ledger where run_id = any($1) group by run_id, currency`, [runIds])
      : [];
    const stepCosts = runIds.length
      ? await q<any>(pool, `select s.id, s.run_id, s.step_key, s.attempt, s.status, s.cost_minor, s.currency, s.provider, s.error, s.started_at, s.finished_at from step_runs s where s.run_id = any($1) and (s.cost_minor is not null or s.status = 'failed') order by s.created_at`, [runIds])
      : [];
    const costTotals = await videoCostTotals(pool, ws, id);
    const assetVersionIds = [...new Set(versions.flatMap((x) => x.asset_version_ids ?? []))];
    const assetIds = [...new Set(revs.flatMap((r) => r.asset_refs ?? []))];
    const assets = assetVersionIds.length || assetIds.length
      ? await q<any>(pool, `select distinct a.id, a.name, a.type, a.rights_status, a.license_note, a.expires_at from assets a left join asset_versions av on av.asset_id = a.id where a.workspace_id = $1 and (a.id = any($2) or av.id = any($3))`, [ws, assetIds, assetVersionIds])
      : [];
    const comments = versionIds.length ? await q<any>(pool, `select video_version_id, count(*)::int n from video_comments where video_version_id = any($1) group by video_version_id`, [versionIds]) : [];
    const names = await userNames(pool, [...approvals.map((a) => a.reviewer_id), ...approvals.map((a) => a.decided_by), ...scripts.map((s) => s.created_by), v.created_by]);
    const latestRun = runs[0] ?? null;
    const currentVersion = versions.find((x) => x.id === v.current_version_id) ?? null;
    const scenesOut = scenes.map((s) => {
      const list = revs.filter((r) => r.scene_id === s.id);
      const cur = list.find((r) => r.id === s.current_revision_id) ?? list[0] ?? null;
      const shape = (r: any) => ({
        id: r.id, revision_number: r.revision_number, status: r.status, duration_ms: r.duration_ms, dialogue: r.dialogue, prompt: r.prompt,
        asset_refs: r.asset_refs, output_key: r.output_key, image_url: mediaUrl(r.output_key, ws), audio_url: mediaUrl(r.audio?.key, ws),
        audio: r.audio ? { duration_ms: r.audio.duration_ms ?? null, placeholder: !!r.audio.placeholder, voice: r.audio.voice ?? null, provider: r.audio.provider ?? null } : null,
        placeholder: !!r.error?.placeholder, note: r.error?.note ?? null, error: r.error && !r.error.placeholder ? r.error : null, run_id: r.run_id, created_at: r.created_at,
      });
      return { id: s.id, order: s.order_index, in_script: s.order_index <= sceneCount, current: cur ? shape(cur) : null, revisions: list.map(shape) };
    });
    const data = {
      video: {
        id: v.id, code: v.code, title: v.title, goal: v.goal, stage: v.stage, exec_state: deriveExecState(v.exec_state, latestRun?.status), is_demo: v.is_demo,
        brief: v.brief, provenance: v.provenance, revision: v.revision, created_at: v.created_at, updated_at: v.updated_at, archived_at: v.archived_at,
        created_by_name: names[v.created_by] ?? null, thumbnail_url: mediaUrl(currentVersion?.thumbnail_key ?? v.thumbnail_url, ws),
      },
      channel, agent, opportunity: opp, task, style,
      skills: latestRun?.skills ?? [],
      script: {
        current_id: currentScript?.id ?? null,
        revisions: scripts.map((s) => ({ id: s.id, revision_number: s.revision_number, content: s.content, created_at: s.created_at, created_by_name: names[s.created_by] ?? null })),
      },
      scenes: scenesOut,
      versions: versions.map((x) => {
        const appr = approvals.filter((a) => a.subject_id === x.id);
        const sceneMap = (x.scene_revision_ids ?? []).map((rid: string) => {
          const r = revs.find((rr) => rr.id === rid);
          const sc = scenes.find((ss) => ss.id === r?.scene_id);
          return { scene_order: sc?.order_index ?? null, revision_number: r?.revision_number ?? null, revision_id: rid };
        });
        return {
          id: x.id, version_number: x.version_number, label: x.label, status: x.status, is_current: x.id === v.current_version_id, is_demo: x.is_demo,
          media_url: mediaUrl(x.media_key, ws), poster_url: mediaUrl(x.thumbnail_key, ws), has_media: !!x.media_key,
          checksum: x.checksum, duration_ms: x.duration_ms, width: x.width, height: x.height, caption: x.caption, qa_report: x.qa_report,
          script_revision_number: scripts.find((s) => s.id === x.script_revision_id)?.revision_number ?? null, scene_revisions: sceneMap,
          asset_version_ids: x.asset_version_ids, run_id: x.run_id, run_kind: x.run_kind, run_status: x.run_status, resolved_config: x.resolved_config,
          approval: appr[0] ? { id: appr[0].id, decision: appr[0].decision, gate: appr[0].gate, reason: appr[0].reason, decided_at: appr[0].decided_at, decided_by_name: names[appr[0].decided_by] ?? null } : null,
          comments: comments.find((c) => c.video_version_id === x.id)?.n ?? 0,
          created_at: x.created_at,
        };
      }),
      approvals: approvals.map((a) => ({ ...a, version_number: versions.find((x) => x.id === a.subject_id)?.version_number ?? null, reviewer_name: names[a.reviewer_id] ?? null, decided_by_name: names[a.decided_by] ?? null })),
      publications: pubs.map((p) => ({ ...p, version_number: versions.find((x) => x.id === p.video_version_id)?.version_number ?? null })),
      runs: runs.map((r) => ({ id: r.id, kind: r.kind, status: r.status, created_at: r.created_at, started_at: r.started_at, finished_at: r.finished_at, error: r.error, done_steps: r.done_steps, total_steps: r.total_steps, costs: runCosts.filter((c) => c.run_id === r.id).map((c) => ({ currency: c.currency, amount_minor: Number(c.amount), has_estimate: c.has_estimate })) })),
      costs: { ...costTotals, steps: stepCosts },
      assets,
      active_run: latestRun && ['queued', 'running', 'cancel_requested'].includes(latestRun.status) ? { id: latestRun.id, status: latestRun.status, kind: latestRun.kind, done_steps: latestRun.done_steps, total_steps: latestRun.total_steps } : null,
    };
    return ok(req, reply, data);
  });

  app.patch('/videos/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const body = parse(updateVideoBody, req.body);
    const out = await tx(pool, async (c) => {
      const v = await loadVideoScoped(c, ctx, id, { forUpdate: true });
      assertRevision(v, body.expected_revision);
      const next = { title: body.title ?? v.title, goal: body.goal !== undefined ? body.goal : v.goal, brief: body.brief ?? v.brief };
      const r = await one<any>(c, `update videos set title = $2, goal = $3, brief = $4, revision = revision + 1, updated_at = now() where id = $1 returning id, revision, title, goal, brief`, [id, next.title, next.goal, JSON.stringify(next.brief)]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'video.update', entity_type: 'video', entity_id: id, before: { title: v.title, goal: v.goal, brief: v.brief }, after: next, request_id: req.id });
      return r;
    });
    return ok(req, reply, out);
  });

  /* Sửa kịch bản: tạo script revision mới; cảnh đổi lời thoại có revision mới, cần cập nhật phụ đề */
  app.put('/videos/:id/script', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const body = parse(videoScriptBody, req.body);
    const out = await tx(pool, async (c) => {
      const v = await loadVideoScoped(c, ctx, id, { forUpdate: true });
      if (await activeRunOf(c, ctx.ws, id)) throw new DomainError('conflict', 'Video đang có lần chạy; chờ xong hoặc huỷ trước khi sửa kịch bản');
      const n = await one<{ n: number }>(c, `select coalesce(max(revision_number),0)+1 n from script_revisions where video_id = $1`, [id]);
      const content = {
        hook: body.hook, cta: body.cta, caption: body.caption, source: 'manual', edited_by: ctx.userId,
        scenes: body.scenes.map((s, i) => ({ order: i + 1, dialogue: s.dialogue, visual_prompt: s.visual_prompt, duration_s: s.duration_s ?? null })),
      };
      const changed: number[] = [];
      for (const s of content.scenes) {
        const scene = await one<any>(c, `insert into scenes (workspace_id, video_id, order_index) values ($1,$2,$3) on conflict (video_id, order_index) do update set updated_at = now() returning id, current_revision_id`, [ctx.ws, id, s.order]);
        const cur = scene.current_revision_id ? await one<any>(c, `select * from scene_revisions where id = $1`, [scene.current_revision_id]) : null;
        if (cur && cur.dialogue === s.dialogue && (cur.prompt ?? '') === s.visual_prompt && (s.duration_s == null || cur.duration_ms === Math.round(s.duration_s * 1000))) continue;
        const rn = await one<{ n: number }>(c, `select coalesce(max(revision_number),0)+1 n from scene_revisions where scene_id = $1`, [scene.id]);
        const r = await one<any>(c, `insert into scene_revisions (workspace_id, scene_id, revision_number, duration_ms, dialogue, prompt, status, created_by) values ($1,$2,$3,$4,$5,$6,'pending',$7) returning id`, [ctx.ws, scene.id, rn!.n, s.duration_s ? Math.round(s.duration_s * 1000) : estimateSpeechMs(s.dialogue), s.dialogue, s.visual_prompt, ctx.userId]);
        await q(c, `update scenes set current_revision_id = $2 where id = $1`, [scene.id, r.id]);
        changed.push(s.order);
      }
      const sr = await one<any>(c, `insert into script_revisions (workspace_id, video_id, revision_number, content, created_by) values ($1,$2,$3,$4,$5) returning id, revision_number`, [ctx.ws, id, n!.n, JSON.stringify({ ...content, subtitle_sync_required: changed.length > 0 }), ctx.userId]);
      const stage = ['idea', 'script'].includes(v.stage) ? 'assets' : v.stage;
      await q(c, `update videos set current_script_revision_id = $2, stage = $3, revision = revision + 1, updated_at = now() where id = $1`, [id, sr.id, stage]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'video.script_update', entity_type: 'video', entity_id: id, after: { script_revision: sr.revision_number, changed_scenes: changed }, request_id: req.id });
      return { script_revision_id: sr.id, revision_number: sr.revision_number, changed_scenes: changed, subtitle_sync_required: changed.length > 0, note: 'Phiên bản đã có không đổi; cần chạy sản xuất để tạo phiên bản mới với phụ đề cập nhật' };
    });
    return ok(req, reply, out);
  });

  app.post('/videos/:id/runs', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const body = parse(videoStartRunBody, req.body);
    const v = await loadVideoScoped(pool, ctx, id);
    if (v.archived_at) throw new DomainError('business_rule', 'Video đã lưu trữ');
    const agentId = body.agent_id ?? v.agent_id;
    if (!agentId) throw new DomainError('validation_failed', 'Chọn agent để chạy sản xuất', { fieldErrors: { agent_id: 'Bắt buộc' } });
    const run = await startProductionRun(pool, ctx, v, agentId, req.id);
    return ok(req, reply, { run_id: run.id, status: run.status }, {}, 202);
  });

  /* Đổi giai đoạn thủ công: không bỏ qua bước, không tự đẩy qua Kiểm tra / Chờ duyệt */
  app.post('/videos/:id/stage', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const { to } = parse(videoStageBody, req.body);
    const out = await tx(pool, async (c) => {
      const v = await loadVideoScoped(c, ctx, id, { forUpdate: true });
      if (v.stage === to) return { stage: to };
      assertStageMove(v.stage, to);
      await q(c, `update videos set stage = $2, revision = revision + 1, updated_at = now() where id = $1`, [id, to]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'video.stage_move', entity_type: 'video', entity_id: id, before: { stage: v.stage }, after: { stage: to }, request_id: req.id });
      return { stage: to };
    });
    return ok(req, reply, out);
  });

  /* Tạo lại một cảnh: revision cảnh mới + run mới tái sử dụng các cảnh không đổi */
  app.post('/videos/:id/scenes/:sceneId/regenerate', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id, sceneId } = parse(z.object({ id: z.uuid(), sceneId: z.uuid() }), req.params);
    const body = parse(videoRegenerateSceneBody, req.body);
    const out = await tx(pool, async (c) => {
      const v = await loadVideoScoped(c, ctx, id, { forUpdate: true });
      if (await activeRunOf(c, ctx.ws, id)) throw new DomainError('conflict', 'Video đang có lần chạy chưa kết thúc');
      const scene = await one<any>(c, `select * from scenes where id = $1 and video_id = $2 and workspace_id = $3`, [sceneId, id, ctx.ws]);
      if (!scene) throw new DomainError('not_found', 'Cảnh không tồn tại');
      const prev = await one<any>(c, `select * from runs where video_id = $1 and workspace_id = $2 and kind in ('production','scene_regenerate') and graph_snapshot ? 'steps' order by created_at desc limit 1`, [id, ctx.ws]);
      if (!prev) throw new DomainError('business_rule', 'Chưa có lần chạy sản xuất để tái sử dụng; hãy chạy sản xuất trước');
      const steps = await q<any>(c, `select distinct on (step_key) step_key, status, output from step_runs where run_id = $1 order by step_key, attempt desc`, [prev.id]);
      const script = steps.find((s) => s.step_key === 'script' && ['succeeded', 'skipped'].includes(s.status));
      if (!script?.output?.scene_count) throw new DomainError('business_rule', 'Lần chạy trước chưa có kịch bản hoàn chỉnh để tái sử dụng');
      const order = scene.order_index;
      const reuse: Record<string, any> = {};
      for (const s of steps) {
        if (!['succeeded', 'skipped'].includes(s.status)) continue;
        const [base, n] = s.step_key.split(':');
        if (['brief', 'script'].includes(base)) reuse[s.step_key] = s.output ?? {};
        else if (['scene', 'voice'].includes(base) && Number(n) !== order) reuse[s.step_key] = s.output ?? {};
      }
      const cur = scene.current_revision_id ? await one<any>(c, `select * from scene_revisions where id = $1`, [scene.current_revision_id]) : null;
      const rn = await one<{ n: number }>(c, `select coalesce(max(revision_number),0)+1 n from scene_revisions where scene_id = $1`, [scene.id]);
      const dialogue = body.dialogue ?? cur?.dialogue ?? '';
      if (!dialogue) throw new DomainError('validation_failed', 'Cảnh chưa có lời thoại', { fieldErrors: { dialogue: 'Bắt buộc' } });
      const rev = await one<any>(
        c,
        `insert into scene_revisions (workspace_id, scene_id, revision_number, duration_ms, dialogue, prompt, asset_refs, status, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,'pending',$8) returning id, revision_number`,
        [ctx.ws, scene.id, rn!.n, body.duration_s ? Math.round(body.duration_s * 1000) : body.dialogue ? estimateSpeechMs(dialogue) : cur?.duration_ms ?? estimateSpeechMs(dialogue), dialogue, body.prompt ?? cur?.prompt ?? '', cur?.asset_refs ?? [], ctx.userId],
      );
      await q(c, `update scenes set current_revision_id = $2, updated_at = now() where id = $1`, [scene.id, rev.id]);
      // lời thoại đổi thì kịch bản hiện hành cần revision mới để phụ đề đồng bộ
      if (body.dialogue && v.current_script_revision_id) {
        const sc = await one<any>(c, `select * from script_revisions where id = $1`, [v.current_script_revision_id]);
        const content = { ...(sc.content ?? {}), scenes: (sc.content?.scenes ?? []).map((x: any) => (x.order === order ? { ...x, dialogue, visual_prompt: body.prompt ?? x.visual_prompt } : x)), subtitle_sync_required: true, edited_by: ctx.userId, idem: undefined };
        const n = await one<{ n: number }>(c, `select coalesce(max(revision_number),0)+1 n from script_revisions where video_id = $1`, [id]);
        const nsr = await one<any>(c, `insert into script_revisions (workspace_id, video_id, revision_number, content, created_by) values ($1,$2,$3,$4,$5) returning id`, [ctx.ws, id, n!.n, JSON.stringify(content), ctx.userId]);
        await q(c, `update videos set current_script_revision_id = $2 where id = $1`, [id, nsr.id]);
      }
      const run = await createRun(c, {
        workspace_id: ctx.ws,
        kind: 'scene_regenerate',
        agent_id: prev.agent_id,
        video_id: id,
        agent_config_version_id: prev.agent_config_version_id,
        graph: prev.graph_snapshot,
        config_snapshot: { ...prev.config_snapshot, scene_order: order },
        reuse,
        created_by: ctx.userId,
        trigger: 'scene_regenerate',
        is_demo: ctx.wsIsDemo,
        request_id: req.id,
      });
      await q(c, `update scene_revisions set run_id = $2 where id = $1`, [rev.id, run.id]);
      await q(c, `update videos set exec_state = 'running', updated_at = now() where id = $1`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'video.scene_regenerate', entity_type: 'video', entity_id: id, after: { scene_order: order, scene_revision: rev.revision_number, run_id: run.id, reused_steps: Object.keys(reuse) }, request_id: req.id });
      return { run_id: run.id, scene_revision_id: rev.id, scene_order: order, reused_steps: Object.keys(reuse).sort() };
    });
    return ok(req, reply, out, {}, 202);
  });

  /* Lưu trữ (không xoá cứng) */
  app.post('/videos/:id/archive', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    const out = await archiveVideo(pool, ctx, id, req.id);
    return ok(req, reply, out);
  });

  /* Thao tác hàng loạt: ghi từng mục, báo số thành công và thất bại riêng */
  app.post('/videos/bulk', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const body = parse(bulkVideosBody, req.body);
    if (body.action !== 'archive' && !body.agent_id) throw new DomainError('validation_failed', 'Chọn agent', { fieldErrors: { agent_id: 'Bắt buộc' } });
    const results: { id: string; ok: boolean; error?: string; run_id?: string }[] = [];
    for (const id of body.ids) {
      try {
        if (body.action === 'archive') await archiveVideo(pool, ctx, id, req.id);
        else if (body.action === 'assign_agent') {
          await tx(pool, async (c) => {
            const v = await loadVideoScoped(c, ctx, id, { forUpdate: true });
            await loadAgentForRun(c, ctx.ws, body.agent_id!);
            await q(c, `update videos set agent_id = $2, revision = revision + 1, updated_at = now() where id = $1`, [id, body.agent_id]);
            await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'video.assign_agent', entity_type: 'video', entity_id: id, before: { agent_id: v.agent_id }, after: { agent_id: body.agent_id }, request_id: req.id });
          });
        } else {
          const v = await loadVideoScoped(pool, ctx, id);
          if (v.archived_at) throw new DomainError('business_rule', 'Video đã lưu trữ');
          const run = await startProductionRun(pool, ctx, v, body.agent_id!, req.id);
          results.push({ id, ok: true, run_id: run.id });
          continue;
        }
        results.push({ id, ok: true });
      } catch (e) {
        results.push({ id, ok: false, error: (e as Error).message });
      }
    }
    const succeeded = results.filter((r) => r.ok).length;
    return ok(req, reply, { succeeded, failed: results.length - succeeded, results });
  });
}

async function archiveVideo(pool: Pool, ctx: Ctx, id: string, requestId: string) {
  return tx(pool, async (c) => {
    const v = await loadVideoScoped(c, ctx, id, { forUpdate: true });
    if (v.archived_at) return { archived: true };
    if (await activeRunOf(c, ctx.ws, id)) throw new DomainError('conflict', 'Video đang có lần chạy, không lưu trữ được');
    const live = await one<{ n: number }>(c, `select count(*)::int n from publications p join video_versions vv on vv.id = p.video_version_id where vv.video_id = $1 and p.status in ('scheduled','submitting','processing')`, [id]);
    if (live!.n > 0) throw new DomainError('business_rule', 'Video có bản đăng đang lên lịch hoặc đang gửi; huỷ bản đăng trước');
    await q(c, `update videos set archived_at = now(), revision = revision + 1, updated_at = now() where id = $1`, [id]);
    await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'video.archive', entity_type: 'video', entity_id: id, request_id: requestId });
    return { archived: true };
  });
}

export { setVideoProgress };
