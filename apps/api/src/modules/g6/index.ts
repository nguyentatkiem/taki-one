import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import analyticsRoutes from './analytics';
import assetRoutes from './assets';
import learningRoutes from './learning';

/** Route API nhóm G6 (prefix /api/v1): S21 phân tích, S22 học cải tiến, S23 kho tài nguyên. */
export default async function routes(app: FastifyInstance, opts: { pool: Pool }) {
  await analyticsRoutes(app, opts);
  await learningRoutes(app, opts);
  await assetRoutes(app, opts);
}
