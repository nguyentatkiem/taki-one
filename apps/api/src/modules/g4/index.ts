import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import versionRoutes from './versions';
import videoRoutes from './videos';

/** Route API của nhóm G4: Xưởng sản xuất, Hồ sơ video, phiên bản và nhận xét (prefix /api/v1). */
export default async function routes(app: FastifyInstance, opts: { pool: Pool }) {
  await videoRoutes(app, opts);
  await versionRoutes(app, opts);
}
