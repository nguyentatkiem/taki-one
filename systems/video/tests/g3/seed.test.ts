import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { AGENTS, SKILL_VERSION, WS_DEMO } from '../../fixtures/demo/ids';
import { login, makeApp, setupTestDb } from '../helpers';

let pool: Pool;
let app: FastifyInstance;

beforeAll(async () => {
  ({ pool } = await setupTestDb('g3_seed', { groups: [3] }));
  app = await makeApp(pool);
});
afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe('seed demo G3', () => {
  it('đủ 8 skill, 4 phong cách, 5 agent gắn nhãn demo; agent khoá skill v1 khi đã có v2', async () => {
    const api = await login(app, undefined, WS_DEMO);
    const skills = await api.get('/skills');
    expect(skills.body.data).toHaveLength(8);
    expect(skills.body.data.every((s: any) => s.is_demo)).toBe(true);
    const styles = await api.get('/styles');
    expect(styles.body.data).toHaveLength(4);
    const agents = await api.get('/agents');
    expect(agents.body.data).toHaveLength(5);
    const th = await api.get(`/agents/${AGENTS.talking_head}`);
    expect(th.body.data.config.skill_version_ids).toContain(SKILL_VERSION(0, 1));
    expect(th.body.data.skills.find((s: any) => s.id === SKILL_VERSION(0, 1)).latest_released).toBe(2);
    expect(th.body.data.activation.blockers).toEqual([]);
    const opts = await api.get('/agents/options');
    expect(opts.body.data.types.length).toBeGreaterThanOrEqual(5);
  });
});
