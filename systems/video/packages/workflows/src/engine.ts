import { AdapterError } from '@tva/adapters';
import {
  audit,
  canTransition,
  DomainError,
  emit,
  enqueue,
  notify,
  one,
  q,
  redact,
  releaseCost,
  reserveCost,
  resolveCapability,
  settleCost,
  tx,
  type Db,
  type Pool,
} from '@tva/domain';
import { getExecutor, type ExecutorContext, type ExecutorResult } from './executors';
import { validateGraph } from './presets';
import type { RunConfigSnapshot, StepDef, WorkflowGraph } from './types';

/**
 * Engine điều phối bất đồng bộ (đặc tả mục 10, 18).
 * - Run chụp cấu hình và đồ thị; chạy lại sau khi đổi cấu hình tạo run mới, không ghi đè lịch sử.
 * - Bước trả phí reserve ngân sách trước khi gọi provider; vượt ngân sách thì không gọi (AT08).
 * - Thử lại tạo attempt mới; timeout sau khi gửi giữ reservation để đối soát.
 * - Huỷ: ghi cancel_requested, chặn mọi bước tiếp theo.
 */
export type RunRow = {
  id: string;
  workspace_id: string;
  task_id: string | null;
  agent_id: string | null;
  video_id: string | null;
  agent_config_version_id: string | null;
  kind: string;
  status: string;
  config_snapshot: RunConfigSnapshot;
  graph_snapshot: WorkflowGraph;
  created_by: string | null;
  is_demo: boolean;
};

export type StepRunRow = {
  id: string;
  run_id: string;
  step_key: string;
  attempt: number;
  status: string;
  output: any;
  error: any;
  cost_minor: number | null;
  provider_request_id: string | null;
};

export async function emergencyStopActive(db: Db, workspaceId: string): Promise<boolean> {
  const ws = await one<{ settings: any }>(db, `select settings from workspaces where id = $1`, [workspaceId]);
  return !!ws?.settings?.emergency_stop?.active;
}

export type CreateRunInput = {
  workspace_id: string;
  kind?: 'production' | 'scene_regenerate' | 'test' | 'preview' | 'render';
  task_id?: string | null;
  agent_id?: string | null;
  video_id?: string | null;
  agent_config_version_id?: string | null;
  graph: WorkflowGraph;
  config_snapshot: RunConfigSnapshot;
  created_by?: string | null;
  trigger?: string;
  /** output tái sử dụng từ run trước (khoá bước → output); các bước này ghi skipped kèm output */
  reuse?: Record<string, any>;
  is_demo?: boolean;
  request_id?: string | null;
  /** không tự đưa vào hàng đợi (dùng cho kiểm thử) */
  no_enqueue?: boolean;
};

export async function createRun(db: Db, input: CreateRunInput): Promise<RunRow> {
  const errs = validateGraph(input.graph);
  if (errs.length) throw new DomainError('business_rule', `Đồ thị workflow không hợp lệ: ${errs.join('; ')}`);
  if (await emergencyStopActive(db, input.workspace_id)) {
    throw new DomainError('business_rule', 'Hệ thống đang dừng khẩn: không tạo lần chạy mới');
  }
  if (input.agent_id) {
    const ag = await one<{ status: string }>(db, `select status from agents where id = $1 and workspace_id = $2`, [input.agent_id, input.workspace_id]);
    if (!ag) throw new DomainError('not_found', 'Agent không tồn tại');
    if (ag.status === 'stopped') throw new DomainError('business_rule', 'Agent đã dừng, không nhận việc mới');
    if (ag.status === 'paused' && input.trigger !== 'manual_retry') throw new DomainError('business_rule', 'Agent đang tạm dừng, không nhận việc mới');
  }
  return tx(db, async (c) => {
    const run = await one<RunRow>(
      c,
      `insert into runs (workspace_id, task_id, agent_id, video_id, agent_config_version_id, kind, config_snapshot, graph_snapshot, status, trigger, created_by, is_demo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'queued',$9,$10,$11) returning *`,
      [
        input.workspace_id, input.task_id ?? null, input.agent_id ?? null, input.video_id ?? null, input.agent_config_version_id ?? null,
        input.kind ?? 'production', JSON.stringify(input.config_snapshot), JSON.stringify(input.graph), input.trigger ?? 'manual', input.created_by ?? null, input.is_demo ?? false,
      ],
    );
    const reuse = input.reuse ?? {};
    for (const s of input.graph.steps) {
      if (s.foreach) continue; // nhân bản khi phụ thuộc xong
      await insertStep(c, run!, s.key, s, 1, reuse[s.key] !== undefined ? { status: 'skipped', output: { ...reuse[s.key], reused: true } } : undefined);
    }
    // bước foreach được tái sử dụng (ví dụ cảnh không đổi khi tạo lại một cảnh)
    for (const [k, out] of Object.entries(reuse)) {
      if (!k.includes(':')) continue;
      const base = input.graph.steps.find((s) => s.key === k.split(':')[0]);
      if (base?.foreach) await insertStep(c, run!, k, base, 1, { status: 'skipped', output: { ...out, reused: true } });
    }
    if (input.task_id) await setTaskStatus(c, input.workspace_id, input.task_id, 'queued');
    await audit(c, { workspace_id: input.workspace_id, actor_id: input.created_by ?? null, action: 'run.create', entity_type: 'run', entity_id: run!.id, after: { kind: run!.kind, graph: input.graph.key, task_id: input.task_id, agent_id: input.agent_id }, request_id: input.request_id });
    await emit(c, input.workspace_id, 'run.created', { run_id: run!.id, task_id: input.task_id });
    if (!input.no_enqueue) await enqueue(c, { workspace_id: input.workspace_id, kind: 'run.execute', payload: { run_id: run!.id }, max_attempts: 5 });
    return run!;
  });
}

async function insertStep(db: Db, run: RunRow, stepKey: string, def: StepDef, attempt: number, init?: { status: string; output?: any }) {
  await q(
    db,
    `insert into step_runs (workspace_id, run_id, step_key, attempt, status, capability, output, finished_at)
     values ($1,$2,$3,$4,$5,$6,$7, case when $5 = 'skipped' then now() else null end)
     on conflict (run_id, step_key, attempt) do nothing`,
    [run.workspace_id, run.id, stepKey, attempt, init?.status ?? 'pending', def.capability ?? null, init?.output ? JSON.stringify(init.output) : null],
  );
}

async function setTaskStatus(db: Db, ws: string, taskId: string, to: string) {
  const t = await one<{ status: string }>(db, `select status from tasks where id = $1 and workspace_id = $2`, [taskId, ws]);
  if (!t || t.status === to) return;
  if (!canTransition('task', t.status, to)) {
    // draft → running cần qua queued
    if (t.status === 'draft' && (to === 'running' || to === 'completed')) {
      await q(db, `update tasks set status = 'queued', updated_at = now() where id = $1`, [taskId]);
      if (to === 'completed') await q(db, `update tasks set status = 'running' where id = $1`, [taskId]);
    } else return;
  }
  await q(db, `update tasks set status = $2, updated_at = now(), revision = revision + 1 where id = $1`, [taskId, to]);
}

async function latestSteps(db: Db, runId: string): Promise<Map<string, StepRunRow>> {
  const rows = await q<StepRunRow>(db, `select distinct on (step_key) * from step_runs where run_id = $1 order by step_key, attempt desc`, [runId]);
  return new Map(rows.map((r) => [r.step_key, r]));
}

const SATISFIED = new Set(['succeeded', 'skipped']);

function baseKey(k: string) {
  return k.split(':')[0];
}

function sceneCountFrom(outputs: Record<string, any>, deps: string[]): number | null {
  for (const d of deps) {
    const o = outputs[d];
    if (o && typeof o.scene_count === 'number') return o.scene_count;
    if (o && Array.isArray(o.scenes)) return o.scenes.length;
  }
  return null;
}

/** Bộ phụ thuộc đã đủ: với phụ thuộc foreach thì mọi bản nhân phải xong. */
function depsSatisfied(def: StepDef, steps: Map<string, StepRunRow>, graph: WorkflowGraph): boolean {
  for (const d of def.depends_on) {
    const dDef = graph.steps.find((s) => s.key === d)!;
    if (dDef.foreach) {
      const inst = [...steps.values()].filter((s) => baseKey(s.step_key) === d && s.step_key.includes(':'));
      if (!inst.length || !inst.every((s) => SATISFIED.has(s.status))) return false;
    } else {
      const s = steps.get(d);
      if (!s || !SATISFIED.has(s.status)) return false;
    }
  }
  return true;
}

export type ExecuteOptions = { workerId: string; maxSteps?: number; resolve?: typeof resolveCapability };

/** Thực thi một run tới khi xong, lỗi, chờ retry hoặc bị huỷ. Idempotent và chống chạy song song. */
export async function executeRun(pool: Pool, runId: string, opts: ExecuteOptions): Promise<{ status: string; reason?: string }> {
  const lock = await pool.connect();
  try {
    const got = await one<{ ok: boolean }>(lock, `select pg_try_advisory_lock(hashtext('run:' || $1)) as ok`, [runId]);
    if (!got?.ok) return { status: 'locked', reason: 'Một worker khác đang chạy run này' };
    try {
      let guard = opts.maxSteps ?? 500;
      while (guard-- > 0) {
        const r = await stepOnce(pool, runId, opts);
        if (r) return r;
      }
      return { status: 'running', reason: 'Đạt giới hạn bước trong một lượt' };
    } finally {
      await lock.query(`select pg_advisory_unlock(hashtext('run:' || $1))`, [runId]);
    }
  } finally {
    lock.release();
  }
}

async function stepOnce(pool: Pool, runId: string, opts: ExecuteOptions): Promise<{ status: string; reason?: string } | null> {
  const run = await one<RunRow>(pool, `select * from runs where id = $1`, [runId]);
  if (!run) return { status: 'missing' };
  if (['succeeded', 'failed', 'canceled'].includes(run.status)) return { status: run.status };
  const graph = run.graph_snapshot;

  if (run.status === 'cancel_requested') {
    await finishCancel(pool, run);
    return { status: 'canceled' };
  }
  if (run.status === 'queued') {
    await q(pool, `update runs set status = 'running', started_at = coalesce(started_at, now()), updated_at = now() where id = $1 and status = 'queued'`, [runId]);
    if (run.task_id) await setTaskStatus(pool, run.workspace_id, run.task_id, 'running');
  }

  let steps = await latestSteps(pool, runId);
  const outputs: Record<string, any> = {};
  for (const s of steps.values()) if (SATISFIED.has(s.status)) outputs[s.step_key] = s.output;

  // nhân bản bước foreach khi phụ thuộc đã xong
  for (const def of graph.steps) {
    if (!def.foreach) continue;
    if (!depsSatisfied(def, steps, graph)) continue;
    const n = sceneCountFrom(outputs, def.depends_on);
    if (n == null) continue;
    for (let i = 1; i <= n; i++) {
      const k = `${def.key}:${i}`;
      if (!steps.has(k)) await insertStep(pool, run, k, def, 1);
    }
  }
  steps = await latestSteps(pool, runId);

  const failed = [...steps.values()].find((s) => s.status === 'failed');
  if (failed) {
    await finishRun(pool, run, 'failed', { step_key: failed.step_key, error: failed.error });
    return { status: 'failed', reason: `Bước ${failed.step_key} lỗi` };
  }

  // chọn bước chạy được theo thứ tự đồ thị, rồi theo số cảnh
  const order = (k: string) => graph.steps.findIndex((s) => s.key === baseKey(k)) * 1000 + (Number(k.split(':')[1]) || 0);
  const pending = [...steps.values()].filter((s) => s.status === 'pending').sort((a, b) => order(a.step_key) - order(b.step_key));
  const runnable = pending.find((s) => depsSatisfied(graph.steps.find((d) => d.key === baseKey(s.step_key))!, steps, graph));

  if (!runnable) {
    const foreachUnexpanded = graph.steps.some((d) => d.foreach && ![...steps.keys()].some((k) => baseKey(k) === d.key));
    const allDone = !pending.length && !foreachUnexpanded && [...steps.values()].every((s) => SATISFIED.has(s.status));
    if (allDone) {
      await finishRun(pool, run, 'succeeded');
      return { status: 'succeeded' };
    }
    if (pending.length || foreachUnexpanded) {
      await finishRun(pool, run, 'failed', { error: { code: 'stalled', message: 'Không còn bước chạy được: thiếu đầu ra phụ thuộc (ví dụ số cảnh)' } });
      return { status: 'failed', reason: 'stalled' };
    }
    return { status: run.status };
  }

  const def = graph.steps.find((d) => d.key === baseKey(runnable.step_key))!;
  const res = await executeStep(pool, run, def, runnable, outputs, opts);
  if (res === 'deferred') return { status: 'running', reason: 'Chờ thử lại theo lịch' };
  if (res === 'gate') {
    await finishRun(pool, run, 'succeeded');
    return { status: 'succeeded', reason: 'Dừng tại cổng duyệt' };
  }
  return null;
}

async function failStep(db: Db, sr: StepRunRow, error: Record<string, unknown>) {
  await q(db, `update step_runs set status = 'failed', error = $2, finished_at = now(), updated_at = now() where id = $1`, [sr.id, JSON.stringify(redact(error))]);
}

async function executeStep(pool: Pool, run: RunRow, def: StepDef, sr: StepRunRow, outputs: Record<string, any>, opts: ExecuteOptions): Promise<'done' | 'deferred' | 'gate'> {
  const ws = run.workspace_id;
  const sceneOrder = sr.step_key.includes(':') ? Number(sr.step_key.split(':')[1]) : null;

  // kiểm tra huỷ ngay trước khi chạy bước
  const cur = await one<{ status: string }>(pool, `select status from runs where id = $1`, [run.id]);
  if (cur?.status === 'cancel_requested') return 'done';

  if (def.paid && (await emergencyStopActive(pool, ws))) {
    await failStep(pool, sr, { code: 'emergency_stop', message: 'Hệ thống đang dừng khẩn: chặn bước trả phí', retryable: false });
    return 'done';
  }

  const started = await q(pool, `update step_runs set status = 'running', started_at = now(), updated_at = now() where id = $1 and status = 'pending' returning id`, [sr.id]);
  if (!started.length) return 'done'; // bản giao lặp: bước đã được xử lý

  const executor = getExecutor(def.action);
  if (!executor) {
    await failStep(pool, sr, { code: 'executor_missing', message: `Chưa có executor cho "${def.action}"`, retryable: false });
    return 'done';
  }

  let adapter: ExecutorContext['adapter'] = null;
  let connection: ExecutorContext['connection'] = null;
  const ac = new AbortController();
  const baseCtx = {
    db: pool,
    workspace_id: ws,
    run: { id: run.id, kind: run.kind, task_id: run.task_id, agent_id: run.agent_id, video_id: run.video_id, config_snapshot: run.config_snapshot, created_by: run.created_by },
    step: def,
    step_key: sr.step_key,
    scene_order: sceneOrder,
    attempt: sr.attempt,
    step_run_id: sr.id,
    outputs,
    idempotency_key: `${run.id}:${sr.step_key}:${sr.attempt}`,
    signal: ac.signal,
    log: () => {},
  };
  if (def.capability) {
    try {
      const r = await (opts.resolve ?? resolveCapability)(pool, ws, def.capability);
      adapter = r.adapter;
      connection = { id: r.connection.id, provider: r.connection.provider, is_mock: r.connection.is_mock };
    } catch (e) {
      const ok = executor.canRunWithoutCapability ? await executor.canRunWithoutCapability(baseCtx) : false;
      if (!ok) {
        await failStep(pool, sr, { code: 'capability_missing', message: (e as Error).message, retryable: false });
        return 'done';
      }
    }
  }

  const ctx: ExecutorContext = { ...baseCtx, adapter, connection };

  const estInput = executor.estimateInput ? await executor.estimateInput(ctx) : {};
  await q(pool, `update step_runs set input = $2, provider = $3 where id = $1`, [sr.id, JSON.stringify(redact(estInput ?? {})), connection?.provider ?? null]);

  // reserve ngân sách trước khi gọi provider
  let reservationId: string | null = null;
  if (def.paid && adapter && def.capability) {
    const est = adapter.estimate(def.capability, estInput);
    try {
      const r = await reserveCost(pool, {
        workspace_id: ws, amount_minor: est.amount_minor, currency: est.currency, provider: adapter.id,
        task_id: run.task_id, run_id: run.id, step_run_id: sr.id, agent_id: run.agent_id, note: `Dự trù ${def.label} (${est.basis})`,
      }, run.created_by);
      reservationId = r.reservation_id;
    } catch (e) {
      if (e instanceof DomainError && e.code === 'budget_exceeded') {
        await failStep(pool, sr, { code: 'budget_exceeded', message: e.message, retryable: false, provider_called: false });
        return 'done';
      }
      throw e;
    }
  }

  const timer = setTimeout(() => ac.abort(), def.timeout_s * 1000);
  let result: ExecutorResult;
  try {
    result = await Promise.race([
      executor.run(ctx),
      new Promise<never>((_, rej) => ac.signal.addEventListener('abort', () => rej(new AdapterError('timeout', `Bước vượt thời gian ${def.timeout_s} giây`)))),
    ]);
  } catch (e) {
    clearTimeout(timer);
    return handleStepError(pool, run, def, sr, e, reservationId);
  }
  clearTimeout(timer);

  if (reservationId) await settleCost(pool, reservationId, { actual_minor: result.actual_cost_minor ?? null, request_id: result.provider_request_id ?? null });
  const output = { ...(result.output ?? {}), ...(result.scene_count != null ? { scene_count: result.scene_count } : {}) };
  const cost = await one<{ s: number | null }>(pool, `select sum(amount_minor)::bigint s from cost_ledger where step_run_id = $1 and entry_type = 'actual'`, [sr.id]);
  await q(
    pool,
    `update step_runs set status = 'succeeded', output = $2, provider_request_id = $3, cost_minor = $4, currency = $5, finished_at = now(), updated_at = now() where id = $1`,
    [sr.id, JSON.stringify(redact(output)), result.provider_request_id ?? null, cost?.s ?? null, result.currency ?? (cost?.s != null ? 'VND' : null)],
  );
  if (result.gate_reached || def.gate === 'review') return 'gate';
  return 'done';
}

async function handleStepError(pool: Pool, run: RunRow, def: StepDef, sr: StepRunRow, e: unknown, reservationId: string | null): Promise<'done' | 'deferred'> {
  const ae = e instanceof AdapterError ? e : null;
  const de = e instanceof DomainError ? e : null;
  const kind = ae?.kind ?? (de ? de.code : 'internal');
  const message = (e as Error)?.message ?? 'Lỗi không rõ';

  // Timeout sau khi gửi: không kết luận provider chưa tạo media, giữ reservation và request id để đối soát
  if (ae?.kind === 'timeout' && def.paid) {
    await failStep(pool, sr, { code: 'timeout_unknown', message, retryable: false, needs_reconciliation: true, provider_request_id: ae.provider_request_id ?? null, reservation_id: reservationId });
    if (ae.provider_request_id) await q(pool, `update step_runs set provider_request_id = $2 where id = $1`, [sr.id, ae.provider_request_id]);
    return 'done';
  }

  const retryable = (ae?.retryable ?? de?.retryable ?? false) || (ae?.kind === 'timeout' && !def.paid);
  if (reservationId) await releaseCost(pool, reservationId, 'Nhà cung cấp trả lỗi, không phát sinh chi phí');
  if (retryable && sr.attempt <= def.retry.max) {
    await failStep(pool, sr, { code: kind, message, retryable: true, will_retry: true });
    await insertStep(pool, run, sr.step_key, def, sr.attempt + 1);
    const base = ae?.retry_after_s ?? Math.min(120, 2 * 2 ** (sr.attempt - 1));
    const delay = base + Math.random() * base * 0.3;
    // run quay lại trạng thái chạy, xếp lịch thử lại có jitter, tôn trọng Retry-After
    await enqueue(pool, { workspace_id: run.workspace_id, kind: 'run.execute', payload: { run_id: run.id }, run_at: new Date(Date.now() + delay * 1000), max_attempts: 5 });
    return 'deferred';
  }
  await failStep(pool, sr, { code: kind, message, retryable: false });
  return 'done';
}

async function finishRun(db: Db, run: RunRow, status: 'succeeded' | 'failed' | 'canceled', info?: Record<string, unknown>) {
  await tx(db, async (c) => {
    const upd = await q(c, `update runs set status = $2, finished_at = now(), updated_at = now(), error = $3 where id = $1 and status not in ('succeeded','failed','canceled') returning id`, [run.id, status, info ? JSON.stringify(redact(info)) : null]);
    if (!upd.length) return;
    if (run.task_id) await setTaskStatus(c, run.workspace_id, run.task_id, status === 'succeeded' ? 'completed' : status);
    if (status === 'failed') {
      await emit(c, run.workspace_id, 'run.step_failed', { run_id: run.id, ...info });
      const owner = run.agent_id ? await one<{ escalation_owner: string | null }>(c, `select escalation_owner from agents where id = $1`, [run.agent_id]) : null;
      await notify(c, { workspace_id: run.workspace_id, user_id: owner?.escalation_owner ?? run.created_by, kind: 'run_failed', severity: 'error', title: 'Lần chạy lỗi cần xử lý', body: String((info as any)?.error?.message ?? (info as any)?.step_key ?? ''), link: `/agents/runs/${run.id}`, entity_type: 'run', entity_id: run.id });
    }
    await audit(c, { workspace_id: run.workspace_id, actor_type: 'worker', action: `run.${status}`, entity_type: 'run', entity_id: run.id, after: info ?? null });
  });
}

async function finishCancel(db: Db, run: RunRow) {
  await q(db, `update step_runs set status = 'canceled', finished_at = now(), updated_at = now() where run_id = $1 and status = 'pending'`, [run.id]);
  const running = await one<{ n: number }>(db, `select count(*)::int n from step_runs where run_id = $1 and status = 'running'`, [run.id]);
  if (running!.n > 0) return; // bước đang chạy kết thúc rồi mới chốt huỷ
  await finishRun(db, run, 'canceled');
}

/** Yêu cầu huỷ: không báo huỷ xong ngay; run đang chạy chuyển cancel_requested và chặn bước tiếp theo. */
export async function cancelRun(db: Db, workspaceId: string, runId: string, actorId: string | null, requestId?: string | null) {
  return tx(db, async (c) => {
    const run = await one<RunRow>(c, `select * from runs where id = $1 and workspace_id = $2 for update`, [runId, workspaceId]);
    if (!run) throw new DomainError('not_found', 'Lần chạy không tồn tại');
    if (['succeeded', 'failed', 'canceled'].includes(run.status)) throw new DomainError('invalid_transition', 'Lần chạy đã kết thúc');
    if (run.status === 'cancel_requested') return run;
    const running = await one<{ n: number }>(c, `select count(*)::int n from step_runs where run_id = $1 and status = 'running'`, [runId]);
    if (run.status === 'queued' && running!.n === 0) {
      await q(c, `update step_runs set status = 'canceled', finished_at = now() where run_id = $1 and status = 'pending'`, [runId]);
      await q(c, `update runs set status = 'canceled', finished_at = now(), updated_at = now() where id = $1`, [runId]);
      if (run.task_id) await setTaskStatus(c, workspaceId, run.task_id, 'canceled');
    } else {
      await q(c, `update runs set status = 'cancel_requested', updated_at = now() where id = $1`, [runId]);
      if (run.task_id) await setTaskStatus(c, workspaceId, run.task_id, 'cancel_requested');
      await enqueue(c, { workspace_id: workspaceId, kind: 'run.execute', payload: { run_id: runId } });
    }
    await audit(c, { workspace_id: workspaceId, actor_id: actorId, action: 'run.cancel_request', entity_type: 'run', entity_id: runId, before: { status: run.status }, request_id: requestId });
    return (await one<RunRow>(c, `select * from runs where id = $1`, [runId]))!;
  });
}

/** Thử lại bước thất bại: chỉ khi phụ thuộc còn hợp lệ; tạo attempt mới trong cùng run (cấu hình chụp không đổi). */
export async function retryStep(db: Db, workspaceId: string, runId: string, stepKey: string, actorId: string | null, requestId?: string | null) {
  if (await emergencyStopActive(db, workspaceId)) throw new DomainError('business_rule', 'Hệ thống đang dừng khẩn');
  return tx(db, async (c) => {
    const run = await one<RunRow>(c, `select * from runs where id = $1 and workspace_id = $2 for update`, [runId, workspaceId]);
    if (!run) throw new DomainError('not_found', 'Lần chạy không tồn tại');
    if (['canceled', 'cancel_requested'].includes(run.status)) throw new DomainError('invalid_transition', 'Lần chạy đã huỷ, hãy tạo lần chạy mới');
    const steps = await latestSteps(c, runId);
    const sr = steps.get(stepKey);
    if (!sr || sr.status !== 'failed') throw new DomainError('invalid_transition', 'Chỉ thử lại được bước đang lỗi');
    const def = run.graph_snapshot.steps.find((s) => s.key === baseKey(stepKey));
    if (!def) throw new DomainError('not_found', 'Bước không có trong đồ thị đã chụp');
    if (!depsSatisfied(def, steps, run.graph_snapshot)) throw new DomainError('business_rule', 'Phụ thuộc của bước không còn hợp lệ; hãy chạy lại toàn bộ');
    if (sr.error?.needs_reconciliation) {
      // timeout chưa rõ kết quả: người dùng chủ động xác nhận thử lại, giữ nguyên reservation cũ để đối soát
      await audit(c, { workspace_id: workspaceId, actor_id: actorId, action: 'run.retry_after_unknown', entity_type: 'step_run', entity_id: sr.id, after: { provider_request_id: sr.provider_request_id } });
    }
    await insertStep(c, run, stepKey, def, sr.attempt + 1);
    // các bước phía sau đã bị bỏ dở được giữ pending; run mở lại
    await q(c, `update runs set status = 'queued', finished_at = null, error = null, updated_at = now() where id = $1`, [runId]);
    if (run.task_id) {
      const t = await one<{ status: string }>(c, `select status from tasks where id = $1`, [run.task_id]);
      if (t?.status === 'failed') await q(c, `update tasks set status = 'queued', updated_at = now() where id = $1`, [run.task_id]);
    }
    await audit(c, { workspace_id: workspaceId, actor_id: actorId, action: 'run.retry_step', entity_type: 'run', entity_id: runId, after: { step_key: stepKey, attempt: sr.attempt + 1 }, request_id: requestId });
    await enqueue(c, { workspace_id: workspaceId, kind: 'run.execute', payload: { run_id: runId }, max_attempts: 5 });
    return { run_id: runId, step_key: stepKey, attempt: sr.attempt + 1 };
  });
}
