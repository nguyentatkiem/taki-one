import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { COMPETITORS, OPPS, REFS, WS_DEMO } from '../../fixtures/demo/ids';
import { login, makeApp, setupTestDb } from '../helpers';

let pool: Pool;
let app: FastifyInstance;
beforeAll(async () => {
  ({ pool } = await setupTestDb('g2_seed', { groups: [1, 2] }));
  app = await makeApp(pool);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('seed demo G2', () => {
  it('đủ số lượng theo đặc tả mục 21, mọi dòng gắn nhãn demo', async () => {
    const n = async (sql: string) => (await pool.query(sql, [WS_DEMO])).rows[0].n;
    expect(await n(`select count(*)::int n from competitors where workspace_id = $1 and is_demo`)).toBe(10);
    expect(await n(`select count(*)::int n from reference_videos where workspace_id = $1 and is_demo`)).toBe(30);
    expect(await n(`select count(*)::int n from opportunities where workspace_id = $1 and is_demo`)).toBe(12);
    expect(await n(`select count(*)::int n from metric_snapshots where workspace_id = $1 and reference_video_id is not null and not is_demo`)).toBe(0);
    expect(await n(`select count(*)::int n from tasks where workspace_id = $1 and opportunity_id is not null`)).toBe(8);
    expect(await n(`select count(*)::int n from opportunities where workspace_id = $1 and scores->>'burst' is not null`)).toBeGreaterThanOrEqual(4);
    expect(await n(`select count(*)::int n from opportunities where workspace_id = $1 and scores->>'burst' is null`)).toBeGreaterThanOrEqual(2);
    expect(await n(`select count(*)::int n from reference_videos r where workspace_id = $1 and (select count(*) from metric_snapshots m where m.reference_video_id = r.id) = 1`)).toBeGreaterThanOrEqual(2);
  });

  it('mọi endpoint đọc của G2 trả 200 trên dữ liệu seed', async () => {
    const api = await login(app, undefined, WS_DEMO);
    const urls = [
      '/radar/competitors', '/radar/competitors?status=attention', '/radar/competitors?platform=tiktok&q=AI',
      '/radar/discover', '/radar/discover?topic=AI&since=7d&confidence=high', '/radar/references', '/radar/references?saved=true',
      `/radar/competitors/${COMPETITORS[0]}`, `/radar/references/${REFS[0]}`, `/radar/references/${REFS[20]}`,
      '/opportunities', '/opportunities?status=open&priority=high', '/opportunities?manual_review=true', '/opportunities?platform=tiktok',
      ...OPPS.map((o) => `/opportunities/${o}`),
    ];
    for (const u of urls) {
      const r = await api.get(u);
      expect(r.status, `${u}: ${JSON.stringify(r.body).slice(0, 300)}`).toBe(200);
    }
    const list = (await api.get('/opportunities?limit=5')).body;
    expect(list.data).toHaveLength(5);
    expect(list.meta.next_cursor).toBeTruthy();
    const page2 = (await api.get(`/opportunities?limit=5&cursor=${list.meta.next_cursor}`)).body;
    expect(page2.data[0].id).not.toBe(list.data[0].id);
    // sắp theo điểm ưu tiên, null cuối
    const all = (await api.get('/opportunities?limit=100')).body.data.map((o: any) => o.scores.priority);
    const firstNull = all.findIndex((p: any) => p == null);
    if (firstNull >= 0) expect(all.slice(firstNull).every((p: any) => p == null)).toBe(true);
    const comp = (await api.get(`/radar/competitors/${COMPETITORS[0]}`)).body.data;
    expect(comp.references.length).toBe(8);
    expect(comp.references.some((r: any) => r.velocity != null)).toBe(true);
  });
});
