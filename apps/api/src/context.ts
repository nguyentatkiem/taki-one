import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { can, type Action, type Role } from '@tva/contracts';
import { DomainError, one, type Pool } from '@tva/domain';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const SESSION_COOKIE = 'tva_session';
export const SESSION_TTL_DAYS = 14;

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  if (!stored?.startsWith('scrypt$')) return false;
  const [, saltHex, keyHex] = stored.split('$');
  const key = await scrypt(pw, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && timingSafeEqual(expected, key);
}

export const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');

/** Ngữ cảnh mỗi request: workspace lấy từ phiên đăng nhập, không tin workspace_id trình duyệt gửi. */
export type Ctx = {
  requestId: string;
  userId: string;
  userName: string;
  sessionId: string;
  ws: string;
  wsIsDemo: boolean;
  role: Role;
  grants: string[];
  channelScope: string[] | null; // null = mọi kênh
  emergencyStop: boolean;
};

declare module 'fastify' {
  interface FastifyRequest {
    session?: { id: string; user_id: string; workspace_id: string | null; user_name: string } | null;
    ctxCache?: Ctx;
  }
}

export async function loadSession(pool: Pool, req: FastifyRequest) {
  const raw = req.cookies?.[SESSION_COOKIE];
  if (!raw) return null;
  const s = await one<any>(
    pool,
    `select s.id, s.user_id, s.workspace_id, u.name as user_name from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and u.disabled_at is null`,
    [tokenHash(raw)],
  );
  return s;
}

/** Bắt buộc đăng nhập và có workspace hiện hành; trả ngữ cảnh đã kiểm tra membership. */
export async function requireCtx(pool: Pool, req: FastifyRequest): Promise<Ctx> {
  if (req.ctxCache) return req.ctxCache;
  const s = req.session ?? (await loadSession(pool, req));
  if (!s) throw new DomainError('unauthenticated', 'Chưa đăng nhập hoặc phiên đã hết hạn');
  if (!s.workspace_id) throw new DomainError('forbidden', 'Chưa chọn workspace');
  const m = await one<any>(
    pool,
    `select m.role, m.channel_scope, m.grants, w.is_demo, w.settings from memberships m join workspaces w on w.id = m.workspace_id
      where m.user_id = $1 and m.workspace_id = $2`,
    [s.user_id, s.workspace_id],
  );
  if (!m) throw new DomainError('forbidden', 'Bạn không còn là thành viên workspace này');
  const ctx: Ctx = {
    requestId: req.id,
    userId: s.user_id,
    userName: s.user_name,
    sessionId: s.id,
    ws: s.workspace_id,
    wsIsDemo: m.is_demo,
    role: m.role,
    grants: m.grants ?? [],
    channelScope: m.channel_scope,
    emergencyStop: !!m.settings?.emergency_stop?.active,
  };
  req.ctxCache = ctx;
  return ctx;
}

export function requirePermission(ctx: Ctx, action: Action) {
  if (!can(ctx.role, action, ctx.grants)) {
    throw new DomainError('forbidden', 'Vai trò của bạn không có quyền thực hiện thao tác này', { details: { action, role: ctx.role } });
  }
}

export function inChannelScope(ctx: Ctx, channelId: string | null | undefined): boolean {
  if (!channelId) return true;
  return ctx.channelScope == null || ctx.channelScope.includes(channelId);
}

/** Kênh ngoài phạm vi trả 404 (không lộ sự tồn tại). */
export function assertChannelScope(ctx: Ctx, channelId: string | null | undefined) {
  if (!inChannelScope(ctx, channelId)) throw new DomainError('not_found', 'Kênh không tồn tại trong phạm vi của bạn');
}

/**
 * Mệnh đề SQL giới hạn theo channel_scope. col là cột channel_id (có thể null với bản ghi không gắn kênh).
 * Trả về chuỗi " and (...)" và push tham số vào params.
 */
export function scopeSql(ctx: Ctx, params: unknown[], col: string, allowNull = true): string {
  if (ctx.channelScope == null) return '';
  params.push(ctx.channelScope);
  return ` and (${col} = any($${params.length}::uuid[])${allowNull ? ` or ${col} is null` : ''})`;
}

export function setSessionCookie(reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.APP_ENV === 'production',
    maxAge: SESSION_TTL_DAYS * 86400,
  });
}
