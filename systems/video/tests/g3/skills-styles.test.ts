import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { BRANDS, CHANNELS, USERS, WS_MAIN } from '../../fixtures/demo/ids';
import { createAgent, WS } from '../factories';
import { drainJobs, login, makeApp, setupTestDb, type Api } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
let owner: Api;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g3_skills'));
  app = await makeApp(pool);
  owner = await login(app, undefined, WS);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

const outSchema = { type: 'object', properties: { hook: { type: 'string' }, cta: { type: 'string' } }, required: ['hook', 'cta'] };

describe('S10 skill: kiểm thử và phát hành', () => {
  it('chỉ phát hành khi schema hợp lệ và mọi test bắt buộc đạt; phiên bản đã phát hành không sửa ngầm', async () => {
    const c = await owner.post('/skills', { name: 'Hook bán hàng', type: 'script', instructions: 'Viết hook', output_schema: outSchema, test_cases: [{ id: 'a', name: 'Thiếu CTA', required: true, input: { topic: 'AI' }, fixture_output: { hook: 'Xin chào' } }] });
    expect(c.status).toBe(201);
    const vid = c.body.data.version_id;
    // chưa test
    expect((await owner.post(`/skill-versions/${vid}/release`)).status).toBe(422);
    // test lỗi (thiếu cta)
    expect((await owner.post(`/skill-versions/${vid}/test`)).status).toBe(202);
    await drainJobs(pool);
    let v = await owner.get(`/skill-versions/${vid}`);
    expect(v.body.data.tests[0].status).toBe('failed');
    expect(v.body.data.status).toBe('testing');
    const r1 = await owner.post(`/skill-versions/${vid}/release`);
    expect(r1.status).toBe(422);
    // sửa, sửa nội dung đưa về nháp, test lại
    const p = await owner.patch(`/skill-versions/${vid}`, { expected_revision: v.body.data.revision, test_cases: [{ id: 'a', name: 'Đủ CTA', required: true, input: { topic: 'AI' }, fixture_output: { hook: 'Xin chào', cta: 'Theo dõi kênh' }, checks: [{ type: 'contains', path: 'cta', value: 'theo dõi' }] }] });
    expect(p.status).toBe(200);
    expect(p.body.data.status).toBe('draft');
    await owner.post(`/skill-versions/${vid}/test`);
    await drainJobs(pool);
    v = await owner.get(`/skill-versions/${vid}`);
    expect(v.body.data.tests[0].status).toBe('passed');
    expect(v.body.data.tests[0].results[0].source).toBe('fixture');
    const rel = await owner.post(`/skill-versions/${vid}/release`);
    expect(rel.status).toBe(200);
    expect(rel.body.data.status).toBe('released');
    const p2 = await owner.patch(`/skill-versions/${vid}`, { expected_revision: rel.body.data.revision, instructions: 'đổi' });
    expect(p2.status).toBe(422);
  });

  it('mẫu không có đầu ra cố định chạy qua capability generate_text (mô phỏng có nhãn)', async () => {
    const c = await owner.post('/skills', { name: 'Skill gọi mock', type: 'script', instructions: 'Viết hook', output_schema: outSchema, test_cases: [{ id: 'a', name: 'Gọi mock', required: true, input: { topic: 'AI' }, expected: { hook: 'h', cta: 'c' } }] });
    await owner.post(`/skill-versions/${c.body.data.version_id}/test`);
    await drainJobs(pool);
    const v = await owner.get(`/skill-versions/${c.body.data.version_id}`);
    expect(v.body.data.tests[0].results[0].source).toBe('mock');
    expect(v.body.data.tests[0].summary.used_mock).toBe(true);
  });

  it('không xoá cứng phiên bản đang được agent tham chiếu', async () => {
    const c = await owner.post('/skills', { name: 'Skill tham chiếu', type: 'qa', instructions: 'x' });
    const vid = c.body.data.version_id;
    await createAgent(pool, { config: { skill_version_ids: [vid] } });
    const d = await owner.del(`/skill-versions/${vid}`);
    expect(d.status).toBe(422);
    const still = await pool.query(`select id, archived_at from skill_versions where id = $1`, [vid]);
    expect(still.rowCount).toBe(1);
    expect(still.rows[0].archived_at).toBeNull();
  });

  it('nhân bản tạo identity mới; bóc tách lỗi vẫn trả lại bản nháp người dùng', async () => {
    const c = await owner.post('/skills', { name: 'Gốc', type: 'script', instructions: 'x' });
    const cl = await owner.post(`/skills/${c.body.data.id}/clone`, {});
    expect(cl.status).toBe(201);
    expect(cl.body.data.id).not.toBe(c.body.data.id);
    const bad = await owner.post('/skills/extract', { source_type: 'url', url: 'https://example.com', draft: { name: 'Tên tôi đã sửa' } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.draft.name).toBe('Tên tôi đã sửa');
    const okr = await owner.post('/skills/extract', { source_type: 'text', content: 'Quy trình viết kịch bản\nKhi khách hỏi giá thì trả lời theo bảng giá\nNếu thiếu dữ liệu thì dừng', draft: { name: 'Tên tôi đã sửa' } });
    expect(okr.status).toBe(200);
    expect(okr.body.data.draft.name).toBe('Tên tôi đã sửa');
    expect(okr.body.data.is_mock).toBe(true);
  });
});

describe('S11, S12 phong cách và kế thừa', () => {
  it('ghi đè trường đã khoá ở cấp trên trả 422; resolve ghi nguồn kế thừa', async () => {
    const b = await owner.put(`/config-layers/brand/${BRANDS.taki}`, { values: { 'text.font': 'Montserrat' }, locked_fields: ['text.font'] });
    expect(b.status).toBe(200);
    const ch = await owner.put(`/config-layers/channel/${CHANNELS.taki_tt}`, { values: { 'text.font': 'Arial', 'text.size_px': 70 } });
    expect(ch.status).toBe(422);
    expect(ch.body.error.field_errors['text.font']).toBeTruthy();
    const ok2 = await owner.put(`/config-layers/channel/${CHANNELS.taki_tt}`, { values: { 'text.size_px': 70 } });
    expect(ok2.status).toBe(200);
    const r = await owner.get(`/styles/resolve?channel_id=${CHANNELS.taki_tt}`);
    expect(r.body.data.fields['text.font'].source).toBe('brand');
    expect(r.body.data.fields['text.font'].locked_by).toBe('brand');
    expect(r.body.data.fields['text.size_px'].source).toBe('channel');
    expect(r.body.data.fields['output.aspect_ratio'].source).toBe('system');
  });

  it('phát hành phong cách chặn font thiếu dấu tiếng Việt; sửa bản nháp không đổi bản đã phát hành', async () => {
    const s = await owner.post('/styles', { name: 'Phong cách thử', video_type: 'talking_head', config: { text: { font: 'Arial Black' } } });
    expect(s.status).toBe(201);
    const vid = s.body.data.version_id;
    const r1 = await owner.post(`/style-versions/${vid}/release`);
    expect(r1.status).toBe(422);
    expect(r1.body.error.details.checks.find((c: any) => c.key === 'font_vi').status).toBe('fail');
    const v = await owner.get(`/style-versions/${vid}`);
    const p = await owner.patch(`/style-versions/${vid}`, { expected_revision: v.body.data.revision, config: { text: { font: 'Be Vietnam Pro' }, editing: { transition: 'glitch' }, fallbacks: { 'editing.transition': 'fade' } } });
    expect(p.status).toBe(200);
    const r2 = await owner.post(`/style-versions/${vid}/release`);
    expect(r2.status).toBe(200);
    expect(r2.body.data.checks.find((c: any) => c.key === 'support_editing.transition').status).toBe('warn');
    const p2 = await owner.patch(`/style-versions/${vid}`, { expected_revision: r2.body.data.revision, config: { text: { font: 'Inter' } } });
    expect(p2.status).toBe(422);
    const nv = await owner.post(`/styles/${s.body.data.id}/versions`, {});
    expect(nv.body.data.version_label).toBe('1.1');
    const cmp = await owner.get(`/style-versions/compare?a=${vid}&b=${nv.body.data.id}`);
    expect(cmp.status).toBe(200);
    expect(cmp.body.data.diff).toEqual([]);
  });

  it('preview khi workspace chưa có kết nối render trả lý do rõ, không giả kết quả', async () => {
    // tắt mọi kết nối có capability render của workspace thật trong DB kiểm thử
    await pool.query(`update connections set status = 'disabled' where workspace_id = $1 and capabilities ? 'render'`, [WS_MAIN]);
    const main = await login(app);
    const s = await main.post('/styles', { name: 'Phong cách thật' });
    const pv = await main.post(`/style-versions/${s.body.data.version_id}/preview`);
    expect(pv.status).toBe(422);
    expect(pv.body.error.code).toBe('capability_missing');
  });

  it('người xem không sửa lớp cấu hình kênh (403)', async () => {
    const viewer = await login(app, USERS.viewer.email!, WS);
    expect((await viewer.put(`/config-layers/channel/${CHANNELS.taki_fb}`, { values: { 'text.size_px': 60 } })).status).toBe(403);
  });
});
