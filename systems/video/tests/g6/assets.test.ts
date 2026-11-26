import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { CHANNELS, USERS, WS_DEMO } from '../../fixtures/demo/ids';
import { createVersion, createVideo } from '../factories';
import { drainJobs, login, makeApp, setupTestDb, type Api } from '../helpers';
import { loginCookie, tinyPng, upload } from './_util';

let pool: Pool;
let app: FastifyInstance;
let api: Api;
let cookie: string;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g6_assets'));
  app = await makeApp(pool);
  api = await login(app, undefined, WS_DEMO);
  cookie = await loginCookie(app);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('S23 kho tài nguyên', () => {
  it('tải lên ảnh, xử lý bất đồng bộ processing → ready; tải trùng checksum trả bản cũ', async () => {
    const png = tinyPng('a');
    const r1 = await upload(app, cookie, { name: 'Logo thử', rights_status: 'allowed', permitted_channels: 'tiktok,facebook' }, { name: 'logo.png', content: png, type: 'image/png' });
    expect(r1.status).toBe(201);
    expect(r1.body.data.status).toBe('processing');
    expect(r1.body.data.type).toBe('image');
    const r2 = await upload(app, cookie, { name: 'Logo lần 2' }, { name: 'logo-copy.png', content: png });
    expect(r2.status).toBe(200);
    expect(r2.body.data.deduplicated).toBe(true);
    expect(r2.body.data.id).toBe(r1.body.data.id);
    await drainJobs(pool);
    const d = await api.get(`/assets/${r1.body.data.id}`);
    expect(d.body.data.status).toBe('ready');
    expect(d.body.data.current_version.width).toBe(1);
    expect(d.body.data).not.toHaveProperty('storage_key');
    const dl = await api.get(`/assets/${r1.body.data.id}/download`);
    expect(dl.body.data.url).toMatch(/\/api\/v1\/media\?key=/);
  });

  it('MIME giả (đuôi .mp4 nhưng nội dung là văn bản) bị từ chối', async () => {
    const r = await upload(app, cookie, { name: 'Video giả' }, { name: 'clip.mp4', content: Buffer.from('day khong phai video, chi la van ban'), type: 'video/mp4' });
    expect(r.status).toBe(400);
    expect(r.body.error.field_errors.file).toBeTruthy();
    const cnt = (await pool.query(`select count(*)::int n from assets where name = 'Video giả'`)).rows[0].n;
    expect(cnt).toBe(0);
  });

  it('tài nguyên đang dùng không xoá cứng; lưu trữ để ngăn dùng mới', async () => {
    const up = await upload(app, cookie, { name: 'Ảnh dùng trong video', rights_status: 'allowed' }, { name: 'used.png', content: tinyPng('used') });
    const assetId = up.body.data.id;
    const verId = up.body.data.version_id;
    const videoId = await createVideo(pool, { channel_id: CHANNELS.taki_tt });
    const v = await createVersion(pool, videoId);
    await pool.query(`update video_versions set asset_version_ids = array[$2::uuid] where id = $1`, [v.id, verId]);
    const del = await api.del(`/assets/${assetId}`);
    expect(del.status).toBe(422);
    expect(del.body.error.message).toMatch(/lưu trữ/);
    const ar = await api.post(`/assets/${assetId}/archive`);
    expect(ar.status).toBe(200);
    expect(ar.body.data.status).toBe('archived');
    const still = (await pool.query(`select count(*)::int n from asset_versions where asset_id = $1`, [assetId])).rows[0].n;
    expect(still).toBe(1);
    const chk = await api.post('/assets/check-usage', { asset_ids: [assetId], channel_id: CHANNELS.taki_tt });
    expect(chk.body.data.results[0].usable).toBe(false);
    expect(chk.body.data.results[0].blockers.join(' ')).toMatch(/lưu trữ/);
    // tài nguyên không được tham chiếu thì xoá cứng được
    const free = await api.post('/assets', { type: 'document', name: 'Tài liệu tạm', source_url: 'https://example.com/a.pdf' });
    expect((await api.del(`/assets/${free.body.data.id}`)).status).toBe(200);
  });

  it('tài nguyên hạn chế bị chặn với lý do khi kênh không được phép; hết hạn bị chặn', async () => {
    const r = await api.post('/assets', { type: 'image', name: 'Ảnh stock chỉ Facebook', rights_status: 'restricted', permitted_channels: ['facebook'] });
    expect(r.status).toBe(201);
    const exp = await api.post('/assets', { type: 'audio', name: 'Nhạc hết hạn', rights_status: 'allowed', expires_at: new Date(Date.now() - 86_400_000).toISOString() });
    const chk = await api.post('/assets/check-usage', { asset_ids: [r.body.data.id, exp.body.data.id], channel_id: CHANNELS.taki_tt });
    expect(chk.body.data.usable).toBe(false);
    expect(chk.body.data.results[0].blockers[0]).toMatch(/hạn chế/);
    expect(chk.body.data.results[1].blockers.join(' ')).toMatch(/hết hạn/);
    const okFb = await api.post('/assets/check-usage', { asset_ids: [r.body.data.id], channel_id: CHANNELS.taki_fb });
    expect(okFb.body.data.results[0].usable).toBe(true);
  });

  it('nhân vật, giọng không chứa token; sửa lệch revision trả 409; viewer không tải lên', async () => {
    const bad = await api.post('/assets', { type: 'voice', name: 'Giọng A', license_note: 'api_key=sk-abc123' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.field_errors.license_note).toBeTruthy();
    const a = await api.post('/assets', { type: 'character', name: 'Nhân vật thử' });
    const p1 = await api.patch(`/assets/${a.body.data.id}`, { expected_revision: 1, rights_status: 'allowed' });
    expect(p1.status).toBe(200);
    const p2 = await api.patch(`/assets/${a.body.data.id}`, { expected_revision: 1, name: 'Đổi' });
    expect(p2.status).toBe(409);
    const viewer = await loginCookie(app, USERS.viewer.email!);
    const up = await upload(app, viewer, {}, { name: 'x.png', content: tinyPng('viewer') });
    expect(up.status).toBe(403);
  });

  it('danh sách lọc theo loại, quyền, phân trang cursor; tóm tắt đếm theo loại', async () => {
    for (let i = 0; i < 3; i++) await api.post('/assets', { type: 'template', name: `Template ${i}`, category: 'Template video' });
    const p1 = await api.get('/assets?type=template&limit=2');
    expect(p1.body.data.length).toBe(2);
    expect(p1.body.meta.next_cursor).toBeTruthy();
    const p2 = await api.get(`/assets?type=template&limit=2&cursor=${p1.body.meta.next_cursor}`);
    expect(p2.body.data.length).toBe(1);
    const s = await api.get('/assets/summary');
    expect(s.body.data.by_type.template.total).toBe(3);
    const r = await api.get('/assets?rights_status=restricted');
    expect(r.body.data.every((x: any) => x.rights_status === 'restricted')).toBe(true);
  });
});
