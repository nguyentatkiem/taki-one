import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listQuery } from '@tva/contracts';
import { costSummary, DomainError, one, q, redact, type Pool } from '@tva/domain';
import { cancelRun, retryStep, type WorkflowGraph } from '@tva/workflows';
import { assertChannelScope, requireCtx, requirePermission, type Ctx } from '../../context';
import { keyset, ok, parse } from '../../http';

const idParam = z.object({ id: z.uuid() });

function runChannel(r: { config_snapshot?: any; task_channel_ids?: string[] | null }): string | null {
  return r.config_snapshot?.extra?.channel_id ?? r.task_channel_ids?.[0] ?? null;
}

async function loadRun(pool: Pool, ctx: Ctx, id: string) {
  const r = await one<any>(
    pool,
    `select r.*, a.name as agent_name, a.status as agent_status, t.title as task_title, t.channel_ids as task_channel_ids, t.opportunity_id,
            v.code as video_code, v.title as video_title, v.channel_id as video_channel_id, u.name as created_by_name, acv.version_number as config_version
       from runs r
       left join agents a on a.id = r.agent_id
       left join tasks t on t.id = r.task_id
       left join videos v on v.id = r.video_id
       left join users u on u.id = r.created_by
       left join agent_config_versions acv on acv.id = r.agent_config_version_id
      where r.id = $1 and r.workspace_id = $2`,
    [id, ctx.ws],
  );
  if (!r) throw new DomainError('not_found', 'Lần chạy không tồn tại');
  assertChannelScope(ctx, runChannel(r) ?? r.video_channel_id);
  return r;
}

function stepLabel(graph: WorkflowGraph | null, key: string): string {
  const [base, n] = key.split(':');
  const s = graph?.steps?.find((x) => x.key === base);
  return s ? (n ? `${s.label} · cảnh ${n}` : s.label) : key;
}

export default async function runRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/runs', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qs = parse(listQuery.extend({ agent_id: z.uuid().optional(), status: z.string().optional(), task_id: z.uuid().optional(), video_id: z.uuid().optional(), kind: z.string().optional() }), req.query);
    const params: unknown[] = [ctx.ws];
    let where = 'r.workspace_id = $1';
    for (const [col, v] of [['r.agent_id', qs.agent_id], ['r.task_id', qs.task_id], ['r.video_id', qs.video_id], ['r.kind', qs.kind]] as const) {
      if (!v) continue;
      params.push(v);
      where += ` and ${col} = $${params.length}`;
    }
    if (qs.status) {
      params.push(qs.status.split(','));
      where += ` and r.status = any($${params.length})`;
    }
    if (ctx.channelScope != null) {
      params.push(ctx.channelScope);
      where += ` and (coalesce(r.config_snapshot->'extra'->>'channel_id', '') = '' or (r.config_snapshot->'extra'->>'channel_id')::uuid = any($${params.length}::uuid[]))`;
    }
    const ks = keyset(qs.cursor, qs.limit, params, 'r');
    const rows = await q<any>(
      pool,
      `select r.id, r.kind, r.status, r.trigger, r.created_at, r.started_at, r.finished_at, r.agent_id, a.name as agent_name, r.task_id, t.title as task_title,
              r.video_id, v.code as video_code, r.error, r.is_demo,
              (select sum(amount_minor)::bigint from cost_ledger l where l.run_id = r.id and l.entry_type = 'actual') as cost_minor,
              (select count(*)::int from step_runs s where s.run_id = r.id and s.status = 'failed') as failed_steps
         from runs r left join agents a on a.id = r.agent_id left join tasks t on t.id = r.task_id left join videos v on v.id = r.video_id
        where ${where}${ks.where}${ks.limitSql}`,
      ks.params,
    );
    const page = ks.finish(rows);
    return ok(req, reply, page.rows, { next_cursor: page.next_cursor });
  });

  /* ---------- S15 chi tiết lần chạy ---------- */
  app.get('/runs/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(idParam, req.params);
    const r = await loadRun(pool, ctx, id);
    const graph: WorkflowGraph | null = r.graph_snapshot ?? null;
    const steps = await q<any>(pool, `select id, step_key, attempt, status, capability, provider, input, output, error, cost_minor, currency, provider_request_id, started_at, finished_at, created_at from step_runs where run_id = $1`, [id]);
    const order = (k: string) => (graph?.steps?.findIndex((s) => s.key === k.split(':')[0]) ?? 0) * 1000 + (Number(k.split(':')[1]) || 0);
    steps.sort((a, b) => order(a.step_key) - order(b.step_key) || a.attempt - b.attempt);
    const latest = new Map<string, number>();
    for (const s of steps) latest.set(s.step_key, Math.max(latest.get(s.step_key) ?? 0, s.attempt));
    const terminal = ['canceled', 'cancel_requested'].includes(r.status);
    const outSteps = steps.map((s) => ({
      ...s,
      input: redact(s.input),
      output: redact(s.output),
      label: stepLabel(graph, s.step_key),
      is_latest: latest.get(s.step_key) === s.attempt,
      attempts_total: latest.get(s.step_key),
      can_retry: !terminal && s.status === 'failed' && latest.get(s.step_key) === s.attempt,
    }));
    const ledger = await q<any>(pool, `select id, entry_type, provider, request_id, amount_minor, currency, is_estimate, note, step_run_id, created_at from cost_ledger where run_id = $1 and workspace_id = $2 order by created_at`, [id, ctx.ws]);
    const cost = await costSummary(pool, ctx.ws, { run_id: id });
    const { config_snapshot, graph_snapshot, task_channel_ids, ...rest } = r;
    const counts = {
      total: outSteps.filter((s) => s.is_latest).length,
      succeeded: outSteps.filter((s) => s.is_latest && ['succeeded', 'skipped'].includes(s.status)).length,
      failed: outSteps.filter((s) => s.is_latest && s.status === 'failed').length,
      running: outSteps.filter((s) => s.is_latest && s.status === 'running').length,
    };
    return ok(req, reply, { ...rest, channel_id: runChannel(r), config_snapshot: redact(config_snapshot), graph: graph_snapshot, steps: outSteps, ledger, cost, counts });
  });

  app.post('/runs/:id/cancel', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const { id } = parse(idParam, req.params);
    await loadRun(pool, ctx, id);
    const r = await cancelRun(pool, ctx.ws, id, ctx.userId, req.id);
    return ok(req, reply, { id: r.id, status: r.status, note: r.status === 'cancel_requested' ? 'Đã yêu cầu huỷ: bước đang chạy kết thúc rồi mới chốt; mọi bước tiếp theo bị chặn' : 'Đã huỷ' }, {}, 202);
  });

  app.post('/runs/:id/steps/:stepKey/retry', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'production.run');
    const p = parse(z.object({ id: z.uuid(), stepKey: z.string().regex(/^[a-z0-9_.-]+(:\d+)?$/i, 'Khoá bước không hợp lệ') }), req.params);
    await loadRun(pool, ctx, p.id);
    const out = await retryStep(pool, ctx.ws, p.id, p.stepKey, ctx.userId, req.id);
    return ok(req, reply, out, {}, 202);
  });
}
