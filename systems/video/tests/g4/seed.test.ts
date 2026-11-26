import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { DEMO_VIDEOS, videoId, WS_DEMO } from '../../fixtures/demo/ids';
import { login, makeApp, setupTestDb } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
beforeAll(async () => {
  ({ pool } = await setupTestDb('g4_seed', { groups: [4] }));
  app = await makeApp(pool);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('seed demo G4', () => {
  it('20 video, phiên bản đúng bảng DEMO_VIDEOS, đều gắn nhãn Demo', async () => {
    const v = await pool.query(`select count(*)::int n, bool_and(is_demo) demo from videos where workspace_id = $1`, [WS_DEMO]);
    expect(v.rows[0]).toEqual({ n: 20, demo: true });
    const vv = await pool.query(`select count(*)::int n from video_versions where workspace_id = $1`, [WS_DEMO]);
    expect(vv.rows[0].n).toBe(DEMO_VIDEOS.reduce((s, d) => s + d.versions.length, 0));
    const failed = await pool.query(`select status from runs where video_id = $1`, [videoId(7)]);
    expect(failed.rows.map((r) => r.status)).toContain('failed');
  });
  it('bảng sản xuất trả 7 cột, ẩn video đã xong; hồ sơ video có cảnh và chi phí', async () => {
    const api = await login(app, undefined, WS_DEMO);
    const b = await api.get('/videos');
    expect(b.status).toBe(200);
    expect(b.body.data.columns).toHaveLength(7);
    const shown = b.body.data.columns.reduce((s: number, c: any) => s + c.count, 0);
    expect(shown).toBe(DEMO_VIDEOS.filter((d) => d.stage !== 'done').length);
    const failCard = b.body.data.columns.flatMap((c: any) => c.items).find((x: any) => x.id === videoId(7));
    expect(failCard.exec_state).toBe('failed');
    const d = await api.get(`/videos/${videoId(14)}`);
    expect(d.status).toBe(200);
    expect(d.body.data.versions).toHaveLength(3);
    expect(d.body.data.scenes.length).toBeGreaterThanOrEqual(3);
    expect(d.body.data.costs.totals[0].actual).toBeGreaterThan(0);
    const t = await api.get('/videos?view=table&limit=5');
    expect(t.body.data).toHaveLength(5);
    expect(t.body.meta.next_cursor).toBeTruthy();
  });
});
