import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import agentRoutes from './agents';
import runRoutes from './runs';
import skillRoutes from './skills';
import styleRoutes from './styles';

/** Route API nhóm G3: skill (S09, S10), phong cách (S11, S12), agent (S13, S14), lần chạy (S15). */
export default async function routes(app: FastifyInstance, opts: { pool: Pool }) {
  await app.register(skillRoutes, opts);
  await app.register(styleRoutes, opts);
  await app.register(agentRoutes, opts);
  await app.register(runRoutes, opts);
}
