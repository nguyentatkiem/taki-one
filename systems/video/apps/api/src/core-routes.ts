import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { loginBody, type MeResponse } from '@tva/contracts';
import { audit, DomainError, objectExists, objectSize, objectStream, one, q, verifySignature, type Pool } from '@tva/domain';
import { hashPassword, loadSession, newToken, requireCtx, SESSION_COOKIE, SESSION_TTL_DAYS, setSessionCookie, tokenHash, verifyPassword } from './context';
import { ok, parse } from './http';

const loginAttempts = new Map<string, { n: number; until: number }>();

export async function coreRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  app.get('/health', async (req, reply) => {
    const db = await one(pool, 'select 1 as ok').catch(() => null);
    return ok(req, reply, { api: 'ok', db: db ? 'ok' : 'error', env: process.env.APP_ENV ?? 'development' });
  });

  /* ---------- Đăng nhập ---------- */
  app.post('/auth/login', async (req, reply) => {
    const body = parse(loginBody, req.body);
    const k = body.email.toLowerCase();
    const lim = loginAttempts.get(k);
    if (lim && lim.n >= 5 && lim.until > Date.now()) throw new DomainError('rate_limited', 'Đăng nhập sai quá nhiều lần, thử lại sau 5 phút');
    const user = await one<any>(pool, `select * from users where lower(email) = $1 and disabled_at is null`, [k]);
    if (!user || !(await verifyPassword(body.password, user.password_hash))) {
      loginAttempts.set(k, { n: (lim?.n ?? 0) + 1, until: Date.now() + 5 * 60_000 });
      throw new DomainError('unauthenticated', 'Email hoặc mật khẩu không đúng');
    }
    loginAttempts.delete(k);
    const m = await one<{ workspace_id: string }>(
      pool,
      `select m.workspace_id from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = $1 order by w.is_demo asc, m.created_at asc limit 1`,
      [user.id],
    );
    const token = newToken();
    await q(pool, `insert into sessions (user_id, workspace_id, token_hash, expires_at) values ($1,$2,$3, now() + make_interval(days => $4))`, [user.id, m?.workspace_id ?? null, tokenHash(token), SESSION_TTL_DAYS]);
    await audit(pool, { workspace_id: m?.workspace_id ?? null, actor_id: user.id, action: 'auth.login', entity_type: 'user', entity_id: user.id, request_id: req.id });
    setSessionCookie(reply, token);
    return ok(req, reply, { ok: true });
  });

  app.post('/auth/logout', async (req, reply) => {
    const raw = req.cookies?.[SESSION_COOKIE];
    if (raw) await q(pool, `update sessions set revoked_at = now() where token_hash = $1`, [tokenHash(raw)]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return ok(req, reply, { ok: true });
  });

  app.get('/me', async (req, reply) => {
    const s = await loadSession(pool, req);
    if (!s) throw new DomainError('unauthenticated', 'Chưa đăng nhập');
    const u = await one<any>(pool, `select id, email, name, avatar_url from users where id = $1`, [s.user_id]);
    const wss = await q<any>(pool, `select w.id, w.name, w.is_demo, m.role from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = $1 order by w.is_demo, w.name`, [s.user_id]);
    let workspace: MeResponse['workspace'] = null;
    let membership: MeResponse['membership'] = null;
    if (s.workspace_id) {
      const w = await one<any>(pool, `select w.id, w.name, w.is_demo, w.settings, m.role, m.channel_scope, m.grants from workspaces w join memberships m on m.workspace_id = w.id and m.user_id = $2 where w.id = $1`, [s.workspace_id, s.user_id]);
      if (w) {
        workspace = { id: w.id, name: w.name, is_demo: w.is_demo, emergency_stop: !!w.settings?.emergency_stop?.active };
        membership = { role: w.role, channel_scope: w.channel_scope, grants: w.grants ?? [] };
      }
    }
    const data: MeResponse = { user: u, workspace, membership, workspaces: wss, env: process.env.APP_ENV ?? 'development' };
    return ok(req, reply, data);
  });

  app.post('/session/workspace', async (req, reply) => {
    const s = await loadSession(pool, req);
    if (!s) throw new DomainError('unauthenticated', 'Chưa đăng nhập');
    const { workspace_id } = parse(z.object({ workspace_id: z.uuid() }), req.body);
    const m = await one(pool, `select 1 from memberships where user_id = $1 and workspace_id = $2`, [s.user_id, workspace_id]);
    if (!m) throw new DomainError('not_found', 'Workspace không tồn tại trong phạm vi của bạn');
    await q(pool, `update sessions set workspace_id = $2 where id = $1`, [s.id, workspace_id]);
    return ok(req, reply, { workspace_id });
  });

  app.post('/me/password', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const b = parse(z.object({ current: z.string().min(1), next: z.string().min(10, 'Mật khẩu tối thiểu 10 ký tự') }), req.body);
    const u = await one<any>(pool, `select password_hash from users where id = $1`, [ctx.userId]);
    if (!(await verifyPassword(b.current, u.password_hash))) throw new DomainError('validation_failed', 'Mật khẩu hiện tại không đúng', { fieldErrors: { current: 'Không đúng' } });
    await q(pool, `update users set password_hash = $2, updated_at = now() where id = $1`, [ctx.userId, await hashPassword(b.next)]);
    await q(pool, `update sessions set revoked_at = now() where user_id = $1 and id <> $2`, [ctx.userId, ctx.sessionId]);
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'auth.password_change', entity_type: 'user', entity_id: ctx.userId, request_id: req.id });
    return ok(req, reply, { ok: true });
  });

  /* ---------- Media: URL ký có thời hạn + kiểm tra quyền workspace ---------- */
  app.get('/media', async (req, reply) => {
    const qs = parse(z.object({ key: z.string(), ws: z.uuid(), exp: z.coerce.number(), sig: z.string() }), req.query);
    if (!verifySignature(qs.key, qs.ws, qs.exp, qs.sig)) throw new DomainError('forbidden', 'Liên kết media đã hết hạn hoặc không hợp lệ');
    const ctx = await requireCtx(pool, req);
    if (ctx.ws !== qs.ws) throw new DomainError('not_found', 'Media không thuộc workspace hiện tại');
    if (!qs.key.startsWith(`ws/${qs.ws}/`) && !qs.key.startsWith('demo/')) throw new DomainError('not_found', 'Media không thuộc workspace');
    if (!objectExists(qs.key)) throw new DomainError('not_found', 'Tệp media không còn trên kho lưu trữ');
    const size = objectSize(qs.key);
    const type = mimeOf(qs.key);
    reply.header('Content-Type', type).header('Accept-Ranges', 'bytes').header('Cache-Control', 'private, max-age=300');
    const range = /bytes=(\d*)-(\d*)/.exec(String(req.headers.range ?? ''));
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      reply.status(206).header('Content-Range', `bytes ${start}-${end}/${size}`).header('Content-Length', end - start + 1);
      return reply.send(objectStream(qs.key, { start, end }));
    }
    reply.header('Content-Length', size);
    return reply.send(objectStream(qs.key));
  });

  /* ---------- Thông báo (chuông) ---------- */
  app.get('/notifications', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const rows = await q(pool, `select * from notifications where workspace_id = $1 and (user_id = $2 or user_id is null) and resolved_at is null order by created_at desc limit 50`, [ctx.ws, ctx.userId]);
    const unread = rows.filter((r: any) => !r.read_at).length;
    return ok(req, reply, rows, { unread });
  });
  app.post('/notifications/:id/read', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await q(pool, `update notifications set read_at = coalesce(read_at, now()) where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    return ok(req, reply, { ok: true });
  });
  app.post('/notifications/:id/resolve', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    await q(pool, `update notifications set resolved_at = now(), read_at = coalesce(read_at, now()) where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'notification.resolve', entity_type: 'notification', entity_id: id, request_id: req.id });
    return ok(req, reply, { ok: true });
  });

  /* ---------- Tìm kiếm toàn cục theo nội dung (thanh trên) ---------- */
  app.get('/search', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { q: term } = parse(z.object({ q: z.string().trim().min(2, 'Nhập ít nhất 2 ký tự').max(100) }), req.query);
    const like = `%${term.replace(/[%_]/g, (m) => '\\' + m)}%`;
    const params: unknown[] = [ctx.ws, like];
    const scope = ctx.channelScope == null ? '' : (params.push(ctx.channelScope), ` and (channel_id = any($3::uuid[]) or channel_id is null)`);
    const rows = await q(
      pool,
      `(select 'video' as type, id, title as name, code as sub, '/production/videos/' || id as link from videos where workspace_id = $1 and archived_at is null and (title ilike $2 or code ilike $2)${scope} limit 8)
       union all (select 'opportunity', id, title, topic, '/opportunities/' || id from opportunities where workspace_id = $1 and (title ilike $2 or topic ilike $2) limit 6)
       union all (select 'brand', id, name, null, '/brands/' || id from brands where workspace_id = $1 and name ilike $2 limit 5)
       union all (select 'channel', id, name, platform, '/channels/' || id from channels where workspace_id = $1 and name ilike $2${ctx.channelScope == null ? '' : ' and id = any($3::uuid[])'} limit 5)
       union all (select 'skill', id, name, type, '/skills/' || id from skills where workspace_id = $1 and archived_at is null and name ilike $2 limit 5)
       union all (select 'style', id, name, video_type, '/styles/' || id from styles where workspace_id = $1 and archived_at is null and name ilike $2 limit 5)
       union all (select 'agent', id, name, agent_type, '/agents/' || id from agents where workspace_id = $1 and archived_at is null and name ilike $2 limit 5)
       union all (select 'asset', id, name, type, '/assets?asset=' || id from assets where workspace_id = $1 and archived_at is null and (name ilike $2 or exists (select 1 from unnest(tags) t where t ilike $2)) limit 6)
       union all (select 'competitor', id, coalesce(name, handle, url), platform, '/radar/competitors/' || id from competitors where workspace_id = $1 and archived_at is null and (name ilike $2 or handle ilike $2 or url ilike $2) limit 5)`,
      params,
    );
    return ok(req, reply, rows);
  });
}

function mimeOf(key: string) {
  const ext = key.split('.').pop()?.toLowerCase();
  return (
    { mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', aiff: 'audio/aiff', pdf: 'application/pdf', zip: 'application/zip', json: 'application/json', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', ttf: 'font/ttf', otf: 'font/otf', woff2: 'font/woff2' } as Record<string, string>
  )[ext ?? ''] ?? 'application/octet-stream';
}
