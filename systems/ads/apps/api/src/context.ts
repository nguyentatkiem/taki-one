/**
 * Ngữ cảnh request: tenant lấy từ phiên đã xác thực (không tin tenant_id trình duyệt gửi),
 * membership được đọc lại mỗi request nên thu hồi quyền có hiệu lực ngay (T04).
 */
import type { FastifyRequest } from "fastify";
import type { Db, Queryable, Row } from "@taki/db";
import { DomainError, permissionsForRoles, type Permission, type ResponseMeta } from "@taki/contracts";
import type { Clock } from "@taki/domain";
import { hmac, safeEqual } from "@taki/domain/hash";
import type { AppConfig } from "./config";

export const SESSION_COOKIE = "taki_sid";

export interface SessionInfo {
  id: string;
  user_id: string;
  tenant_id: string | null;
}

export interface UserInfo {
  id: string;
  name: string;
  email: string;
  phone_masked: string | null;
}

export interface TenantInfo {
  id: string;
  name: string;
  timezone: string;
  currency: string;
  four_eyes: boolean;
  is_demo: boolean;
}

export interface MembershipInfo {
  id: string;
  roles: string[];
  scope: { brand_ids: string[] | null; account_ids: string[] | null };
}

export interface Ctx {
  requestId: string;
  correlationId: string;
  config: AppConfig;
  db: Db;
  clock: Clock;
  session: SessionInfo;
  user: UserInfo;
  tenant: TenantInfo;
  membership: MembershipInfo;
  perms: Set<Permission>;
  now(): Date;
  nowIso(): string;
  /** Truy vấn trong phạm vi tenant (RLS). */
  q<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Transaction trong phạm vi tenant. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  has(p: Permission): boolean;
  require(...p: Permission[]): void;
  /** null = toàn tenant; mảng = chỉ các tài khoản trong phạm vi. */
  scopedAccountIds(): Promise<string[] | null>;
  scopedBrandIds(): Promise<string[] | null>;
  assertAccountInScope(accountId: string): Promise<void>;
  meta(extra?: Partial<ResponseMeta>): Promise<ResponseMeta>;
}

export function signSession(id: string, secret: string): string {
  return `${id}.${hmac(secret, id)}`;
}

export function verifySessionCookie(value: string | undefined, secret: string): string | null {
  if (!value) return null;
  const i = value.lastIndexOf(".");
  if (i <= 0) return null;
  const id = value.slice(0, i);
  const sig = value.slice(i + 1);
  return safeEqual(sig, hmac(secret, id)) ? id : null;
}

export async function loadSession(db: Db, clock: Clock, sessionId: string): Promise<SessionInfo | null> {
  const r = await db.system.query<{ id: string; user_id: string; tenant_id: string | null; expires_at: Date; revoked_at: Date | null }>("SELECT id, user_id, tenant_id, expires_at, revoked_at FROM sessions WHERE id = $1", [sessionId]);
  const s = r.rows[0];
  if (!s || s.revoked_at || new Date(s.expires_at).getTime() <= clock.now().getTime()) return null;
  return { id: s.id, user_id: s.user_id, tenant_id: s.tenant_id };
}

export async function buildCtx(req: FastifyRequest, deps: { db: Db; clock: Clock; config: AppConfig }, session: SessionInfo): Promise<Ctx> {
  const { db, clock, config } = deps;
  if (!session.tenant_id) throw new DomainError("TENANT_FORBIDDEN", "Chưa chọn doanh nghiệp");
  const tenantId = session.tenant_id;
  const user = (await db.system.query<UserInfo>("SELECT id, name, email, phone_masked FROM users WHERE id = $1", [session.user_id])).rows[0];
  const tenant = (await db.system.query<TenantInfo & { status: string }>("SELECT id, name, timezone, currency, four_eyes, is_demo, status FROM tenants WHERE id = $1", [tenantId])).rows[0];
  if (!user || !tenant || tenant.status !== "active") throw new DomainError("TENANT_FORBIDDEN");
  const mem = (
    await db.tenantTx(tenantId, (q) => q.query<{ id: string; roles: string[]; scope_json: MembershipInfo["scope"]; status: string }>("SELECT id, roles, scope_json, status FROM memberships WHERE user_id = $1", [user.id]), { userId: user.id })
  ).rows[0];
  if (!mem || mem.status !== "active") throw new DomainError("TENANT_FORBIDDEN", "Bạn không còn là thành viên hoạt động của doanh nghiệp này");
  const perms = permissionsForRoles(mem.roles);
  const requestId = String(req.id);
  const correlationId = (typeof req.headers["x-correlation-id"] === "string" && /^[\w-]{6,64}$/.test(req.headers["x-correlation-id"]) ? req.headers["x-correlation-id"] : null) ?? `corr_${requestId}`;
  let scopedAccounts: string[] | null | undefined;
  let scopedBrands: string[] | null | undefined;

  const ctx: Ctx = {
    requestId,
    correlationId,
    config,
    db,
    clock,
    session,
    user,
    tenant,
    membership: { id: mem.id, roles: mem.roles, scope: mem.scope_json ?? { brand_ids: null, account_ids: null } },
    perms,
    now: () => clock.now(),
    nowIso: () => clock.nowIso(),
    q: (sql, params) => db.tq(tenantId, sql, params),
    tx: (fn) => db.tenantTx(tenantId, fn, { userId: user.id }),
    has: (p) => perms.has(p),
    require: (...ps) => {
      for (const p of ps) if (!perms.has(p)) throw new DomainError("TENANT_FORBIDDEN", "Bạn không có quyền thực hiện thao tác này", { details: { missing_permission: p } });
    },
    async scopedBrandIds() {
      if (scopedBrands !== undefined) return scopedBrands;
      const s = ctx.membership.scope;
      if (!s.brand_ids) return (scopedBrands = null);
      // Bao gồm brand con của brand trong phạm vi
      const rows = await ctx.q<{ id: string }>(
        `WITH RECURSIVE t AS (SELECT id FROM brands WHERE id = ANY($1) UNION SELECT b.id FROM brands b JOIN t ON b.parent_brand_id = t.id) SELECT id FROM t`,
        [s.brand_ids]
      );
      return (scopedBrands = rows.map((r) => r.id));
    },
    async scopedAccountIds() {
      if (scopedAccounts !== undefined) return scopedAccounts;
      const s = ctx.membership.scope;
      if (!s.brand_ids && !s.account_ids) return (scopedAccounts = null);
      const brands = await ctx.scopedBrandIds();
      const rows = await ctx.q<{ id: string }>(
        "SELECT id FROM ad_accounts WHERE ($1::text[] IS NULL OR brand_id = ANY($1)) AND ($2::text[] IS NULL OR id = ANY($2))",
        [brands, s.account_ids]
      );
      return (scopedAccounts = rows.map((r) => r.id));
    },
    async assertAccountInScope(accountId) {
      const ids = await ctx.scopedAccountIds();
      if (ids && !ids.includes(accountId)) throw new DomainError("NOT_FOUND");
    },
    async meta(extra = {}) {
      const snap = (await ctx.q<{ id: string; data_as_of: Date; completeness: string | number; notes: string | null }>("SELECT id, data_as_of, completeness, notes FROM metric_snapshots ORDER BY published_at DESC LIMIT 1"))[0];
      const asOf = snap ? new Date(snap.data_as_of).toISOString() : null;
      const ageH = asOf ? (clock.now().getTime() - new Date(asOf).getTime()) / 3_600_000 : null;
      return {
        request_id: requestId,
        data_as_of: asOf,
        snapshot_id: snap?.id ?? null,
        partial: snap ? Number(snap.completeness) < 1 : false,
        stale: ageH === null ? true : ageH > 6,
        // Ghi chú snapshot có thể nêu tên tài khoản của brand khác: người bị giới hạn phạm vi chỉ thấy cảnh báo chung
        warnings: snap?.notes ? [ctx.membership.scope.brand_ids || ctx.membership.scope.account_ids ? "Một số nguồn dữ liệu đang thiếu hoặc trễ; xem Chất lượng dữ liệu nếu có quyền" : snap.notes] : [],
        mode: config.appMode,
        ...extra
      };
    }
  };
  return ctx;
}

declare module "fastify" {
  interface FastifyRequest {
    ctx: Ctx;
  }
}
