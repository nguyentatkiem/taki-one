import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';
import { approvalRoutes } from './approvals';
import { publicationRoutes } from './publications';

/** Route API nhóm G5: duyệt (S18, S19), lịch và bản đăng (S20). Prefix /api/v1 đã gắn sẵn. */
export default async function routes(app: FastifyInstance, opts: { pool: Pool }) {
  await approvalRoutes(app, opts.pool);
  await publicationRoutes(app, opts.pool);
}
