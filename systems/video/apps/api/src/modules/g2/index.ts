import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { opportunityRoutes } from './opportunities';
import { radarRoutes } from './radar';

/** Route API của nhóm G2: Radar thị trường (S04–S06) và Cơ hội viral (S07–S08). Prefix /api/v1 đã gắn sẵn. */
export default async function routes(app: FastifyInstance, opts: { pool: Pool }) {
  await radarRoutes(app, opts);
  await opportunityRoutes(app, opts);
}
