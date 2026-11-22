import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from '@tva/domain';
import { WS_DEMO } from '../../fixtures/demo/ids';
import { setupTestDb } from '../helpers';

let pool: Pool;
beforeAll(async () => {
  ({ pool } = await setupTestDb('g1_seed', { groups: [1] }));
});
afterAll(async () => pool?.end());

describe('seed demo nhóm g1', () => {
  it('có thông báo, sự cố, snapshot kênh, tất cả gắn nhãn demo', async () => {
    const n = (await pool.query(`select count(*)::int n, bool_and(is_demo) d from notifications where workspace_id = $1`, [WS_DEMO])).rows[0];
    expect(n.n).toBeGreaterThan(0);
    expect(n.d).toBe(true);
    const i = (await pool.query(`select count(*)::int n, bool_and(is_demo) d from incidents where workspace_id = $1`, [WS_DEMO])).rows[0];
    expect(i.n).toBeGreaterThanOrEqual(2);
    expect(i.d).toBe(true);
    const s = (await pool.query(`select count(*)::int n, bool_and(is_demo) d, bool_and(collection_method = 'demo') m from metric_snapshots where workspace_id = $1 and channel_id is not null`, [WS_DEMO])).rows[0];
    expect(s.n).toBeGreaterThan(40);
    expect(s.d && s.m).toBe(true);
  });
});
