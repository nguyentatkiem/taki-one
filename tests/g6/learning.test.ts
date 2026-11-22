import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { USERS, WS_DEMO } from '../../fixtures/demo/ids';
import { createAgent, createSkillVersion } from '../factories';
import { login, makeApp, setupTestDb, type Api } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
let api: Api;
let skill: { skill_id: string; version_id: string };

const body = (over: Record<string, unknown> = {}) => ({
  title: 'Hook câu hỏi so với khẳng định',
  observation: 'Hai video mở đầu bằng câu hỏi có lượt xem cao hơn',
  hypothesis: 'Hook câu hỏi tăng lượt xem 24 giờ',
  variable: 'Kiểu hook',
  primary_metric: 'views',
  eval_window_hours: 24,
  stop_conditions: 'Vượt ngân sách hoặc lỗi chất lượng',
  reviewer_id: USERS.reviewer.id,
  target_type: 'skill',
  target_id: skill.skill_id,
  budget: { amount_minor: 500000, currency: 'VND' },
  design: { randomized: false, control: { label: 'A', version_id: skill.version_id }, treatment: { label: 'B', patch: { instructions: 'Mở đầu bằng câu hỏi trực diện' } } },
  ...over,
});

beforeAll(async () => {
  ({ pool } = await setupTestDb('g6_learning'));
  app = await makeApp(pool);
  api = await login(app, undefined, WS_DEMO);
  skill = await createSkillVersion(pool, { name: 'Viết hook video' });
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

async function skillSnapshot() {
  return (await pool.query(`select id, version_number, status, instructions, updated_at from skill_versions where skill_id = $1 order by version_number`, [skill.skill_id])).rows;
}

describe('S22 học cải tiến', () => {
  it('validation tại trường và mã EXP', async () => {
    const bad = await api.post('/experiments', { ...body(), variable: '', reviewer_id: USERS.operator.id });
    expect(bad.status).toBe(400);
    expect(bad.body.error.field_errors.variable).toBeTruthy();
    const r = await api.post('/experiments', body());
    expect(r.status).toBe(201);
    expect(r.body.data.design.code).toMatch(/^EXP-\d{3}$/);
    expect(r.body.data.design.note).toMatch(/quan sát/);
  });

  it('AT13: thử nghiệm ít dữ liệu → Inconclusive, không tự cập nhật skill', async () => {
    const before = await skillSnapshot();
    const e = (await api.post('/experiments', body())).body.data;
    expect((await api.post(`/experiments/${e.id}/approve`)).status).toBe(200);
    expect((await api.post(`/experiments/${e.id}/start`)).status).toBe(200);
    const budget = await pool.query(`select limit_minor from budgets where scope_type = 'experiment' and scope_id = $1`, [e.id]);
    expect(Number(budget.rows[0].limit_minor)).toBe(500000);
    const ev = await api.post(`/experiments/${e.id}/evaluate`);
    expect(ev.status).toBe(200);
    expect(ev.body.data.status).toBe('inconclusive');
    expect(ev.body.data.conclusion.reason).toMatch(/Thiếu mẫu/);
    expect(ev.body.data.conclusion.observational).toBe(true);
    const adopt = await api.post(`/experiments/${e.id}/adopt`);
    expect(adopt.status).toBe(422);
    expect(await skillSnapshot()).toEqual(before);
  });

  it('chấp nhận kết quả chỉ tạo bản nháp, không phát hành, không đổi agent', async () => {
    const agent = await createAgent(pool, { config: { skill_version_ids: [skill.version_id] } });
    const e = (await api.post('/experiments', body())).body.data;
    await pool.query(`update experiments set status = 'evaluated' where id = $1`, [e.id]);
    const r = await api.post(`/experiments/${e.id}/adopt`);
    expect(r.status).toBe(200);
    const draftId = r.body.data.draft_version_id;
    const d = (await pool.query(`select status, instructions, change_note, base_version_id from skill_versions where id = $1`, [draftId])).rows[0];
    expect(d.status).toBe('draft');
    expect(d.instructions).toBe('Mở đầu bằng câu hỏi trực diện');
    expect(d.base_version_id).toBe(skill.version_id);
    expect(d.change_note).toMatch(/EXP-/);
    const released = (await pool.query(`select count(*)::int n from skill_versions where skill_id = $1 and status = 'released'`, [skill.skill_id])).rows[0].n;
    expect(released).toBe(1);
    const ag = (await pool.query(`select current_config_version_id from agents where id = $1`, [agent.agent_id])).rows[0];
    expect(ag.current_config_version_id).toBe(agent.config_version_id);
    // rollout bản nháp bị chặn: chưa phát hành
    const ro = await api.post(`/experiments/${e.id}/rollout`, { agent_ids: [agent.agent_id], version_id: draftId });
    expect(ro.status).toBe(422);
    // phát hành (giả lập bước của thư viện skill) rồi rollout và rollback có log
    await pool.query(`update skill_versions set status = 'released', released_at = now() where id = $1`, [draftId]);
    const ro2 = await api.post(`/experiments/${e.id}/rollout`, { agent_ids: [agent.agent_id], version_id: draftId });
    expect(ro2.body.data.succeeded).toBe(1);
    const cfg = (await pool.query(`select acv.config from agents a join agent_config_versions acv on acv.id = a.current_config_version_id where a.id = $1`, [agent.agent_id])).rows[0].config;
    expect(cfg.skill_version_ids).toEqual([draftId]);
    const rb = await api.post(`/experiments/${e.id}/rollback`, {});
    expect(rb.body.data.succeeded).toBe(1);
    const cfg2 = (await pool.query(`select acv.config, acv.version_number from agents a join agent_config_versions acv on acv.id = a.current_config_version_id where a.id = $1`, [agent.agent_id])).rows[0];
    expect(cfg2.config.skill_version_ids).toEqual([skill.version_id]);
    expect(cfg2.version_number).toBe(3);
    const logs = (await pool.query(`select count(*)::int n from audit_events where entity_type = 'agent' and entity_id = $1 and action = 'agent.config_switch'`, [agent.agent_id])).rows[0].n;
    expect(logs).toBe(2);
  });

  it('quyền: operator không duyệt, viewer không tạo; sửa lệch revision trả 409', async () => {
    const e = (await api.post('/experiments', body())).body.data;
    const op = await login(app, USERS.operator.email!, WS_DEMO);
    expect((await op.post(`/experiments/${e.id}/approve`)).status).toBe(403);
    const viewer = await login(app, USERS.viewer.email!, WS_DEMO);
    expect((await viewer.post('/experiments', body())).status).toBe(403);
    const reviewer = await login(app, USERS.reviewer.email!, WS_DEMO);
    expect((await reviewer.post(`/experiments/${e.id}/approve`)).status).toBe(200);
    const stale = await api.patch(`/experiments/${e.id}`, { expected_revision: 1, title: 'Đổi tên' });
    expect(stale.status).toBe(409);
    const list = await api.get('/experiments?limit=2');
    expect(list.body.data.length).toBe(2);
    expect(list.body.meta.next_cursor).toBeTruthy();
    expect(list.body.meta.counts.approved).toBeGreaterThanOrEqual(1);
  });

  it('gợi ý từ dữ liệu có nhãn và không cần dữ liệu để trả về', async () => {
    const r = await api.get('/learning/proposals');
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.data.items)).toBe(true);
  });
});
