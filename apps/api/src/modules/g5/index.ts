import type { FastifyInstance } from 'fastify';
import type { Pool } from '@tva/domain';

/** Route API của nhóm g5 (prefix /api/v1 đã gắn sẵn). */
export default async function routes(_app: FastifyInstance, _opts: { pool: Pool }) {}
