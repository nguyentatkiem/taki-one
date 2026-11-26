import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockControl } from '@tva/adapters';
import type { Pool } from '@tva/domain';
import { createRun, executeRun, registerExecutor, type WorkflowGraph } from '@tva/workflows';
import { setupTestDb } from '../helpers';
import { WS } from '../factories';

let pool: Pool;
beforeAll(async () => {
  ({ pool } = await setupTestDb('core_engine'));
  registerExecutor('t.script', { run: async () => ({ output: { scenes: [1, 2, 3] }, scene_count: 3, actual_cost_minor: 400 }) });
  registerExecutor('t.scene', { run: async (ctx) => ({ output: { n: ctx.scene_order }, actual_cost_minor: null }) });
  registerExecutor('t.done', { run: async () => ({ output: { ok: true } }) });
});
afterAll(async () => pool?.end());

const graph: WorkflowGraph = {
  key: 'wf.test', version: 1, label: 'Kiểm thử',
  steps: [
    { key: 'script', label: 'Kịch bản', action: 't.script', capability: 'generate_text', depends_on: [], timeout_s: 30, retry: { max: 1 }, paid: true },
    { key: 'scene', label: 'Cảnh', action: 't.scene', capability: 'generate_image', depends_on: ['script'], foreach: 'scenes', timeout_s: 30, retry: { max: 1 }, paid: true },
    { key: 'done', label: 'Xong', action: 't.done', depends_on: ['scene'], timeout_s: 30, retry: { max: 0 }, paid: false },
  ],
};

describe('engine', () => {
  it('chạy đủ bước, nhân bản cảnh, settle chi phí (ước tính có nhãn khi provider không trả)', async () => {
    const run = await createRun(pool, { workspace_id: WS, graph, config_snapshot: {}, no_enqueue: true });
    const r = await executeRun(pool, run.id, { workerId: 't' });
    expect(r.status).toBe('succeeded');
    const steps = (await pool.query(`select step_key, status from step_runs where run_id = $1 order by step_key`, [run.id])).rows;
    expect(steps.map((s) => s.step_key)).toEqual(['done', 'scene:1', 'scene:2', 'scene:3', 'script']);
    const est = (await pool.query(`select count(*)::int n from cost_ledger where run_id = $1 and entry_type = 'actual' and is_estimate`, [run.id])).rows[0].n;
    expect(est).toBe(3);
  });
  it('lỗi một cảnh: thử lại tạo attempt mới, không chạy lại cảnh khác', async () => {
    mockControl.reset();
    registerExecutor('t.scene', { run: async (ctx) => { if (ctx.scene_order === 2 && ctx.attempt === 1) throw new Error('lỗi cảnh 2'); return { output: { n: ctx.scene_order } }; } });
    const run = await createRun(pool, { workspace_id: WS, graph, config_snapshot: {}, no_enqueue: true });
    const r = await executeRun(pool, run.id, { workerId: 't' });
    expect(r.status).toBe('failed');
    const { retryStep } = await import('@tva/workflows');
    await retryStep(pool, WS, run.id, 'scene:2', null);
    const r2 = await executeRun(pool, run.id, { workerId: 't' });
    expect(r2.status).toBe('succeeded');
    const att = (await pool.query(`select step_key, max(attempt) a from step_runs where run_id = $1 group by step_key order by step_key`, [run.id])).rows;
    expect(att.find((x) => x.step_key === 'scene:1').a).toBe(1);
    expect(att.find((x) => x.step_key === 'scene:2').a).toBe(2);
  });
});
