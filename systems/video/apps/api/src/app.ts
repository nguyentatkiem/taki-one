import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { configureStorage, DomainError, type Pool } from '@tva/domain';
import { loadSession } from './context';
import { coreRoutes } from './core-routes';
import { genRequestId, installErrorHandling } from './http';
import { takiOneRoutes, TAKI_ONE_PREFIX } from './taki-one';
import g1 from './modules/g1/index';
import g2 from './modules/g2/index';
import g3 from './modules/g3/index';
import g4 from './modules/g4/index';
import g5 from './modules/g5/index';
import g6 from './modules/g6/index';

export type AppOptions = { pool: Pool; logger?: boolean | object; onRoute?: (r: { method: string | string[]; url: string }) => void };

export async function buildApp({ pool, logger = false, onRoute }: AppOptions): Promise<FastifyInstance> {
  configureStorage({ dir: process.env.STORAGE_DIR || './storage', secret: process.env.APP_SECRET || 'dev-only-secret' });
  const app = Fastify({
    logger: logger === true ? { level: 'info', redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'] } : logger,
    genReqId: genRequestId,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: true,
  });
  if (onRoute) app.addHook('onRoute', (r) => onRoute({ method: r.method, url: r.url }));
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: Number(process.env.UPLOAD_MAX_MB || 500) * 1024 * 1024, files: 1 } });
  installErrorHandling(app);

  // Chống CSRF cho mọi mutation: yêu cầu header tự đặt (trình duyệt khác origin không gửi được khi không có CORS)
  app.addHook('onRequest', async (req) => {
    // Cầu nối TAKI ONE tự xác thực bằng HMAC: không đọc phiên, không đòi header CSRF.
    if (req.url.startsWith(TAKI_ONE_PREFIX)) return;
    req.session = await loadSession(pool, req);
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (mutating && req.headers['x-tva-client'] !== 'web' && !req.url.startsWith('/api/v1/auth/login')) {
      throw new DomainError('forbidden', 'Thiếu header x-tva-client');
    }
  });
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
    reply.header('x-content-type-options', 'nosniff');
  });

  await app.register(
    async (api) => {
      await api.register(coreRoutes, { pool });
      await api.register(g1, { pool });
      await api.register(g2, { pool });
      await api.register(g3, { pool });
      await api.register(g4, { pool });
      await api.register(g5, { pool });
      await api.register(g6, { pool });
    },
    { prefix: '/api/v1' },
  );
  await app.register(takiOneRoutes, { pool, prefix: '/api/taki/v1' });
  return app;
}
