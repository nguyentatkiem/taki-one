import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from '@tva/domain';
import { WS_DEMO } from '../../fixtures/demo/ids';
import { setupTestDb } from '../helpers';

let pool: Pool;
beforeAll(async () => {
  ({ pool } = await setupTestDb('g6_seed', { groups: [6] }));
});
afterAll(async () => pool?.end());

describe('seed demo G6', () => {
  it('chạy được khi chưa có dữ liệu nhóm khác, mọi dòng gắn Demo', async () => {
    const a = (await pool.query(`select count(*)::int n, bool_and(is_demo) d, count(distinct type)::int t, count(distinct rights_status)::int r from assets where workspace_id = $1`, [WS_DEMO])).rows[0];
    expect(a.n).toBe(40);
    expect(a.d).toBe(true);
    expect(a.t).toBe(8);
    expect(a.r).toBe(4);
    const e = (await pool.query(`select status from experiments where workspace_id = $1 order by design->>'code'`, [WS_DEMO])).rows.map((r) => r.status);
    expect(e).toEqual(['inconclusive', 'running', 'approved', 'proposed']);
    const c = (await pool.query(`select value from counters where workspace_id = $1 and key = 'experiment'`, [WS_DEMO])).rows[0];
    expect(Number(c.value)).toBe(4);
  });
});
