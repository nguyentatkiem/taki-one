import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mockControl } from '@tva/adapters';
import { DomainError, type Pool } from '@tva/domain';
import { cancelRun, createRun, executeRun, registerExecutor, type WorkflowGraph } from '@tva/workflows';
import { USERS } from '../../fixtures/demo/ids';
import { createAgent, createSkillVersion, createTask, WS } from '../factories';
import { drainJobs, login, makeApp, setupTestDb, type Api } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
let owner: Api;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g3_agents'));
  app = await makeApp(pool);
  owner = await login(app, undefined, WS);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const fixtureCase = (out: Record<string, unknown>) => [{ id: 'tc1', name: 'Mẫu 1', required: true, input: { topic: 'AI cho doanh nghiệp' }, fixture_output: out, checks: [] }];

describe('AT03: skill v1 đang chạy, phát hành v2', () => {
  it('run cũ giữ v1, agent chưa tự nâng; chuyển sang v2 là thao tác có log', async () => {
    const v1 = await createSkillVersion(pool, { name: 'Kịch bản AT03', status: 'released' });
    const ag = await createAgent(pool, { config: { skill_version_ids: [v1.version_id], concurrency_limit: 10 } });
    const run1 = await owner.post(`/agents/${ag.agent_id}/runs`, {});
    expect(run1.status).toBe(202);

    // tạo v2 qua API, kiểm thử, phát hành
    const nv = await owner.post(`/skills/${v1.skill_id}/versions`, { base_version_id: v1.version_id });
    expect(nv.status).toBe(201);
    const v2id = nv.body.data.id;
    const cur = await owner.get(`/skill-versions/${v2id}`);
    const patch = await owner.patch(`/skill-versions/${v2id}`, { expected_revision: cur.body.data.revision, instructions: 'Viết kịch bản v2', test_cases: fixtureCase({ hook: 'x' }), output_schema: { type: 'object', properties: { hook: { type: 'string' } }, required: ['hook'] } });
    expect(patch.status).toBe(200);
    expect((await owner.post(`/skill-versions/${v2id}/test`)).status).toBe(202);
    await drainJobs(pool);
    const rel = await owner.post(`/skill-versions/${v2id}/release`);
    expect(rel.status).toBe(200);

    // agent vẫn khoá v1
    const agent = await owner.get(`/agents/${ag.agent_id}`);
    expect(agent.body.data.config.skill_version_ids).toEqual([v1.version_id]);
    const run2 = await owner.post(`/agents/${ag.agent_id}/runs`, {});
    expect(run2.status).toBe(202);
    const snap2 = await pool.query(`select config_snapshot from runs where id = $1`, [run2.body.data.run_id]);
    expect(snap2.rows[0].config_snapshot.skills.map((s: any) => s.id)).toEqual([v1.version_id]);

    // chuyển sang v2
    const put = await owner.put(`/agents/${ag.agent_id}/config`, { config: { skill_version_ids: [v2id] }, change_note: 'Chuyển sang v2', expected_revision: agent.body.data.revision });
    expect(put.status).toBe(200);
    const log = await pool.query(`select * from audit_events where entity_id = $1 and action = 'agent.skill_versions_switch'`, [ag.agent_id]);
    expect(log.rowCount).toBe(1);
    expect(log.rows[0].before.skill_version_ids).toEqual([v1.version_id]);
    const run3 = await owner.post(`/agents/${ag.agent_id}/runs`, {});
    const snap3 = await pool.query(`select config_snapshot, agent_config_version_id from runs where id = $1`, [run3.body.data.run_id]);
    expect(snap3.rows[0].config_snapshot.skills[0].id).toBe(v2id);
    // run cũ không đổi
    const snap1 = await pool.query(`select config_snapshot, agent_config_version_id from runs where id = $1`, [run1.body.data.run_id]);
    expect(snap1.rows[0].config_snapshot.skills[0].id).toBe(v1.version_id);
    expect(snap1.rows[0].agent_config_version_id).not.toBe(snap3.rows[0].agent_config_version_id);
  });
});

describe('AT08: reserve vượt ngân sách', () => {
  it('từ chối bước trả phí, không gọi provider, báo người phụ trách', async () => {
    mockControl.reset();
    let invoked = 0;
    registerExecutor('g3t.paid', {
      run: async (ctx) => {
        invoked++;
        const r = await ctx.adapter!.invoke('generate_text', { prompt: 'x' }, { workspace_id: ctx.workspace_id });
        return { output: r.output, actual_cost_minor: r.cost?.actual_minor ?? null };
      },
    });
    const graph: WorkflowGraph = { key: 'wf.g3t', version: 1, label: 'Thử ngân sách', steps: [{ key: 'gen', label: 'Sinh văn bản', action: 'g3t.paid', capability: 'generate_text', depends_on: [], timeout_s: 30, retry: { max: 2 }, paid: true }] };
    const taskId = await createTask(pool, { budget_minor: 100 });
    const run = await createRun(pool, { workspace_id: WS, graph, config_snapshot: {}, task_id: taskId, created_by: USERS.owner.id, no_enqueue: true });
    const r = await executeRun(pool, run.id, { workerId: 't' });
    expect(r.status).toBe('failed');
    const step = await pool.query(`select status, error from step_runs where run_id = $1`, [run.id]);
    expect(step.rows[0].status).toBe('failed');
    expect(step.rows[0].error.code).toBe('budget_exceeded');
    expect(step.rows[0].error.provider_called).toBe(false);
    expect(invoked).toBe(0);
    expect(mockControl.calls.filter((c) => c.cap === 'generate_text')).toHaveLength(0);
    const reserved = await pool.query(`select count(*)::int n from cost_ledger where run_id = $1`, [run.id]);
    expect(reserved.rows[0].n).toBe(0);
    const n = await pool.query(`select count(*)::int n from notifications where workspace_id = $1 and kind = 'budget_exceeded'`, [WS]);
    expect(n.rows[0].n).toBeGreaterThan(0);
  });

  it('ngân sách ngày của agent lưu từ cấu hình chặn bước trả phí', async () => {
    const ag = await createAgent(pool, { name: 'Agent ngân sách' });
    const a = await owner.get(`/agents/${ag.agent_id}`);
    const put = await owner.put(`/agents/${ag.agent_id}/config`, { config: { daily_budget: { amount_minor: 10, currency: 'VND' } }, expected_revision: a.body.data.revision });
    expect(put.status).toBe(200);
    const b = await pool.query(`select limit_minor from budgets where scope_type = 'agent' and scope_id = $1 and period = 'daily'`, [ag.agent_id]);
    expect(Number(b.rows[0].limit_minor)).toBe(10);
  });
});

describe('vòng đời agent', () => {
  it('kích hoạt thiếu người nhận sự cố bị chặn với lý do rõ', async () => {
    const c = await owner.post('/agents', { name: 'Agent thiếu sự cố', agent_type: 'talking_head' });
    expect(c.status).toBe(201);
    const id = c.body.data.id;
    const a = await owner.get(`/agents/${id}`);
    const put = await owner.put(`/agents/${id}/config`, { config: { goal: 'Sản xuất video ngắn cho kênh', target_channels: [(await pool.query(`select id from channels where workspace_id = $1 limit 1`, [WS])).rows[0].id], escalation_owner: null }, expected_revision: a.body.data.revision });
    expect(put.status).toBe(200);
    const act = await owner.post(`/agents/${id}/activate`);
    expect(act.status).toBe(422);
    expect(act.body.error.message).toMatch(/người nhận sự cố/);
  });

  it('lưu cấu hình thiếu trường (không phải nháp) trả lỗi tại trường; xung đột revision trả 409', async () => {
    const c = await owner.post('/agents', { name: 'Agent kiểm form', agent_type: 'tutorial' });
    const id = c.body.data.id;
    const a = await owner.get(`/agents/${id}`);
    const bad = await owner.put(`/agents/${id}/config`, { config: { goal: 'x' }, expected_revision: a.body.data.revision });
    expect(bad.status).toBe(400);
    expect(bad.body.error.field_errors.goal).toBeTruthy();
    const stale = await owner.put(`/agents/${id}/config`, { config: { goal: 'Mục tiêu hợp lệ dài' }, draft: true, expected_revision: a.body.data.revision - 1 });
    expect(stale.status).toBe(409);
  });

  it('đổi cấu hình rồi chạy lại tạo run mới, không ghi đè run cũ', async () => {
    const ag = await createAgent(pool, { name: 'Agent chạy lại', config: { concurrency_limit: 10 } });
    const r1 = await owner.post(`/agents/${ag.agent_id}/runs`, {});
    const a = await owner.get(`/agents/${ag.agent_id}`);
    await owner.put(`/agents/${ag.agent_id}/config`, { config: { goal: 'Mục tiêu đã đổi cho lần sau' }, expected_revision: a.body.data.revision });
    const r2 = await owner.post(`/agents/${ag.agent_id}/runs`, {});
    expect(r2.body.data.run_id).not.toBe(r1.body.data.run_id);
    const rows = await pool.query(`select id, agent_config_version_id, config_snapshot->'agent'->>'goal' as goal from runs where id = any($1)`, [[r1.body.data.run_id, r2.body.data.run_id]]);
    const g1 = rows.rows.find((x) => x.id === r1.body.data.run_id);
    const g2 = rows.rows.find((x) => x.id === r2.body.data.run_id);
    expect(g1.goal).toBe('Sản xuất video kiểm thử');
    expect(g2.goal).toBe('Mục tiêu đã đổi cho lần sau');
  });

  it('tạm dừng chặn việc mới; dừng yêu cầu huỷ run đang chạy', async () => {
    const ag = await createAgent(pool, { name: 'Agent dừng' });
    const r = await owner.post(`/agents/${ag.agent_id}/runs`, {});
    await pool.query(`update runs set status = 'running' where id = $1`, [r.body.data.run_id]);
    await pool.query(`update step_runs set status = 'running' where run_id = $1 and step_key = 'brief'`, [r.body.data.run_id]);
    expect((await owner.post(`/agents/${ag.agent_id}/pause`)).status).toBe(200);
    const blocked = await owner.post(`/agents/${ag.agent_id}/runs`, {});
    expect(blocked.status).toBe(422);
    const st = await owner.post(`/agents/${ag.agent_id}/stop`);
    expect(st.status).toBe(200);
    expect(st.body.data.cancel_requested).toBe(1);
    const run = await pool.query(`select status from runs where id = $1`, [r.body.data.run_id]);
    expect(run.rows[0].status).toBe('cancel_requested');
  });

  it('vận hành viên không phát hành phiên bản (403); người xem không chạy sản xuất (403)', async () => {
    const op = await login(app, USERS.operator.email!, WS);
    const v = await createSkillVersion(pool, { status: 'testing' });
    expect((await op.post(`/skill-versions/${v.version_id}/release`)).status).toBe(403);
    const viewer = await login(app, USERS.viewer.email!, WS);
    const ag = await createAgent(pool, { name: 'Agent người xem' });
    expect((await viewer.post(`/agents/${ag.agent_id}/runs`, {})).status).toBe(403);
  });
});

describe('S15 lần chạy: huỷ và thử lại', () => {
  const g: WorkflowGraph = {
    key: 'wf.g3cancel', version: 1, label: 'Huỷ',
    steps: [
      { key: 'one', label: 'Bước 1', action: 'g3t.one', depends_on: [], timeout_s: 30, retry: { max: 0 }, paid: false },
      { key: 'two', label: 'Bước 2', action: 'g3t.two', depends_on: ['one'], timeout_s: 30, retry: { max: 0 }, paid: false },
      { key: 'three', label: 'Bước 3', action: 'g3t.three', depends_on: ['two'], timeout_s: 30, retry: { max: 0 }, paid: false },
    ],
  };
  it('huỷ khi đang chạy: chuyển cancel_requested, chặn mọi bước sau', async () => {
    let ranTwo = 0;
    registerExecutor('g3t.one', { run: async (ctx) => { await cancelRun(ctx.db, ctx.workspace_id, ctx.run.id, USERS.owner.id); return { output: { ok: 1 } }; } });
    registerExecutor('g3t.two', { run: async () => { ranTwo++; return { output: {} }; } });
    registerExecutor('g3t.three', { run: async () => ({ output: {} }) });
    const run = await createRun(pool, { workspace_id: WS, graph: g, config_snapshot: {}, no_enqueue: true });
    const r = await executeRun(pool, run.id, { workerId: 't' });
    expect(r.status).toBe('canceled');
    expect(ranTwo).toBe(0);
    const steps = (await pool.query(`select step_key, status from step_runs where run_id = $1 order by step_key`, [run.id])).rows;
    expect(steps.find((s) => s.step_key === 'one').status).toBe('succeeded');
    expect(steps.find((s) => s.step_key === 'two').status).toBe('canceled');
    const detail = await owner.get(`/runs/${run.id}`);
    expect(detail.body.data.status).toBe('canceled');
  });

  it('chỉ thử lại bước lỗi qua API; bước đã xong không chạy lại', async () => {
    let oneCount = 0;
    let twoFail = true;
    registerExecutor('g3t.one', { run: async () => { oneCount++; return { output: { ok: 1 } }; } });
    registerExecutor('g3t.two', { run: async () => { if (twoFail) { twoFail = false; throw new DomainError('business_rule', 'Lỗi bước 2'); } return { output: {} }; } });
    const run = await createRun(pool, { workspace_id: WS, graph: g, config_snapshot: {}, no_enqueue: true });
    expect((await executeRun(pool, run.id, { workerId: 't' })).status).toBe('failed');
    const d1 = await owner.get(`/runs/${run.id}`);
    expect(d1.body.data.steps.find((s: any) => s.step_key === 'two').can_retry).toBe(true);
    expect((await owner.post(`/runs/${run.id}/steps/one/retry`)).status).toBe(422);
    const rr = await owner.post(`/runs/${run.id}/steps/two/retry`);
    expect(rr.status).toBe(202);
    expect((await executeRun(pool, run.id, { workerId: 't' })).status).toBe('succeeded');
    expect(oneCount).toBe(1);
    const d2 = await owner.get(`/runs/${run.id}`);
    expect(d2.body.data.steps.filter((s: any) => s.step_key === 'two').map((s: any) => s.attempt)).toEqual([1, 2]);
  });
});
