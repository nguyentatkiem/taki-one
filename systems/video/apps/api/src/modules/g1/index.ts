import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { brandRoutes } from './brands';
import { channelRoutes } from './channels';
import { overviewRoutes } from './overview';
import { settingsRoutes } from './settings';

/** Route API của nhóm g1 (prefix /api/v1 đã gắn sẵn): S01, S02, S03, S24. */
export default async function routes(app: FastifyInstance, opts: { pool: Pool }) {
  await overviewRoutes(app, opts);
  await brandRoutes(app, opts);
  await channelRoutes(app, opts);
  await settingsRoutes(app, opts);
}
