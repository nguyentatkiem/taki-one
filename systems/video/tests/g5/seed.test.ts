import { afterAll, describe, expect, it } from 'vitest';
import type { Pool } from '@tva/domain';
import { setupTestDb } from '../helpers';

let pool: Pool | undefined;
afterAll(async () => pool?.end());

describe('G5 seed demo', () => {
  it('chạy được khi chưa có dữ liệu video của G4 (bỏ qua bản ghi phụ thuộc)', async () => {
    ({ pool } = await setupTestDb('g5_seed', { groups: [5] }));
    const r = await pool.query(`select count(*)::int n from publications`);
    expect(r.rows[0].n).toBe(0);
  });
});
