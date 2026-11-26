/**
 * Ngữ cảnh request. Tenant và project lấy từ phiên đã xác thực (không tin tenant_id/project_id client gửi);
 * membership đọc lại mỗi request nên thu hồi quyền có hiệu lực ngay ở mutation tiếp theo (T007).
 * Vai trò có thể khác nhau theo project (membership.project_roles).
 */
import type { FastifyRequest } from "fastify";
import type { Db, Queryable, Row } from "@taki/db";
import { DomainError, permissionsForRoles, type CompletenessState, type FreshnessState, type Permission, type ResponseMeta } from "@taki/contracts";
import type { Clock } from "@taki/domain";
import { hmac, safeEqual } from "@taki/domain/hash";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { AppConfig } from "./config";

export const SESSION_COOKIE = "taki_seo_sid";

export interface SessionInfo { id: string; user_id: string; tenant_id: string | null; project_id: string | null }
export interface UserInfo { id: string; name: string; email: string }
export interface TenantInfo { id: string; name: string; timezone: string; currency: string; two_person_rule: boolean; is_demo: boolean }
export interface ProjectInfo { id: string; name: string; industry: string; status: string; timezone: string }
export interface SiteInfo { id: string; project_id: string; domain: string; cms_type: string; timezone: string; default_locale: string; modules: string[]; status: string; allowed_hosts: string[]; verified: boolean }

export interface Ctx {
  traceId: string;
  config: AppConfig;
  db: Db;
  clock: Clock;
  session: SessionInfo;
  user: UserInfo;
  tenant: TenantInfo;
  /** Dự án đang chọn (đã kiểm tra thuộc tenant và trong phạm vi membership). */
  project: ProjectInfo | null;
  roles: string[];
  perms: Set<Permission>;
  projectScope: string[] | null;
  now(): Date;
  nowIso(): string;
  q<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  has(p: Permission): boolean;
  require(...p: Permission[]): void;
  requireProject(): ProjectInfo;
  /** Site thuộc dự án hiện tại; site khác dự án/tenant → 404 (không lộ tên, T001). */
  site(siteId: string): Promise<SiteInfo>;
  sites(): Promise<SiteInfo[]>;
  /** Site mặc định của dự án (site đầu tiên) hoặc theo query ?site_id. */
  pickSite(siteId?: string | null): Promise<SiteInfo>;
  isFrozen(siteId?: string | null): Promise<{ frozen: boolean; reason: string | null; freeze_id: string | null }>;
  audit(q: Queryable, a: { action: string; object_type: string; object_id: string; summary: string; before?: unknown; after?: unknown; actor_type?: "user" | "agent" | "system" }): Promise<void>;
  outbox(q: Queryable, e: { aggregate_type: string; aggregate_id: string; aggregate_version?: number; type: string; payload: unknown }): Promise<void>;
  meta(extra?: Partial<Omit<ResponseMeta, "trace_id" | "mode" | "scope">> & { site_id?: string | null }): ResponseMeta;
}

export function signSession(id: string, secret: string): string {
  return `${id}.${hmac(secret, id)}`;
}

export function verifySessionCookie(value: string | undefined, secret: string): string | null {
  if (!value) return null;
  const i = value.lastIndexOf(".");
  if (i <= 0) return null;
  const id = value.slice(0, i);
  return safeEqual(value.slice(i + 1), hmac(secret, id)) ? id : null;
}

export async function loadSession(db: Db, clock: Clock, sessionId: string): Promise<SessionInfo | null> {
  const r = await db.system.query<{ id: string; user_id: string; tenant_id: string | null; project_id: string | null; expires_at: Date; revoked_at: Date | null }>("SELECT id, user_id, tenant_id, project_id, expires_at, revoked_at FROM sessions WHERE id = $1", [sessionId]);
  const s = r.rows[0];
  if (!s || s.revoked_at || new Date(s.expires_at).getTime() <= clock.now().getTime()) return null;
  return { id: s.id, user_id: s.user_id, tenant_id: s.tenant_id, project_id: s.project_id };
}

export interface MembershipRow { id: string; roles: string[]; project_ids: string[] | null; project_roles: Record<string, string[]>; status: string }

export function rolesFor(m: MembershipRow, projectId: string | null): string[] {
  if (projectId && m.project_roles?.[projectId]?.length) return m.project_roles[projectId];
  return m.roles;
}

export function projectAllowed(m: MembershipRow, projectId: string): boolean {
  return !m.project_ids || m.project_ids.includes(projectId);
}

export async function buildCtx(req: FastifyRequest, deps: { db: Db; clock: Clock; config: AppConfig }, session: SessionInfo): Promise<Ctx> {
  const { db, clock, config } = deps;
  if (!session.tenant_id) throw new DomainError("FORBIDDEN_SCOPE", "Chưa chọn doanh nghiệp");
  const tenantId = session.tenant_id;
  const user = (await db.system.query<UserInfo & { status: string }>("SELECT id, name, email, status FROM users WHERE id = $1", [session.user_id])).rows[0];
  const tenant = (await db.system.query<TenantInfo & { status: string }>("SELECT id, name, timezone, currency, two_person_rule, is_demo, status FROM tenants WHERE id = $1", [tenantId])).rows[0];
  if (!user || user.status !== "active" || !tenant || tenant.status !== "active") throw new DomainError("FORBIDDEN_SCOPE");
  const mem = (await db.tenantTx(tenantId, (q) => q.query<MembershipRow>("SELECT id, roles, project_ids, project_roles, status FROM memberships WHERE user_id = $1", [user.id]), { userId: user.id })).rows[0];
  if (!mem || mem.status !== "active") throw new DomainError("FORBIDDEN_SCOPE", "Bạn không còn là thành viên hoạt động của doanh nghiệp này");

  let project: ProjectInfo | null = null;
  if (session.project_id && projectAllowed(mem, session.project_id)) {
    project = (await db.tq<ProjectInfo>(tenantId, "SELECT id, name, industry, status, timezone FROM projects WHERE id = $1 AND status <> 'archived'", [session.project_id]))[0] ?? null;
  }
  const roles = rolesFor(mem, project?.id ?? null);
  const perms = permissionsForRoles(roles);
  const traceId = `trc_${String(req.id).replace(/^req_?/, "")}`;
  let siteCache: SiteInfo[] | null = null;

  const ctx: Ctx = {
    traceId,
    config,
    db,
    clock,
    session,
    user: { id: user.id, name: user.name, email: user.email },
    tenant: { id: tenant.id, name: tenant.name, timezone: tenant.timezone, currency: tenant.currency, two_person_rule: tenant.two_person_rule, is_demo: tenant.is_demo },
    project,
    roles,
    perms,
    projectScope: mem.project_ids,
    now: () => clock.now(),
    nowIso: () => clock.nowIso(),
    q: (sql, params) => db.tq(tenantId, sql, params),
    tx: (fn) => db.tenantTx(tenantId, fn, { userId: user.id }),
    has: (p) => perms.has(p),
    require: (...ps) => {
      for (const p of ps) if (!perms.has(p)) throw new DomainError("FORBIDDEN_SCOPE", "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: p } });
    },
    requireProject() {
      if (!ctx.project) throw new DomainError("FORBIDDEN_SCOPE", "Chưa chọn dự án hoặc dự án ngoài phạm vi được giao");
      return ctx.project;
    },
    async sites() {
      const p = ctx.requireProject();
      if (!siteCache) siteCache = await ctx.q<SiteInfo>("SELECT id, project_id, domain, cms_type, timezone, default_locale, modules, status, allowed_hosts, verified FROM sites WHERE project_id = $1 AND status <> 'archived' ORDER BY created_at, id", [p.id]);
      return siteCache;
    },
    async site(siteId) {
      const s = (await ctx.sites()).find((x) => x.id === siteId);
      if (!s) throw new DomainError("NOT_FOUND");
      return s;
    },
    async pickSite(siteId) {
      if (siteId) return ctx.site(siteId);
      const all = await ctx.sites();
      if (!all.length) throw new DomainError("NOT_FOUND", "Dự án chưa có website");
      return all[0];
    },
    async isFrozen(siteId) {
      const p = ctx.project;
      const rows = await ctx.q<{ id: string; reason: string; scope_type: string }>(
        "SELECT id, reason, scope_type FROM automation_freezes WHERE active AND ((scope_type = 'tenant') OR (scope_type = 'project' AND scope_id = $1) OR (scope_type = 'site' AND scope_id = $2)) ORDER BY frozen_at DESC LIMIT 1",
        [p?.id ?? "", siteId ?? ""]
      );
      return rows[0] ? { frozen: true, reason: rows[0].reason, freeze_id: rows[0].id } : { frozen: false, reason: null, freeze_id: null };
    },
    audit: (q, a) => writeAudit(q, { tenant_id: tenant.id, project_id: ctx.project?.id ?? null, actor_id: user.id, actor_name: user.name, actor_type: a.actor_type ?? "user", action: a.action, object_type: a.object_type, object_id: a.object_id, summary: a.summary, before: a.before, after: a.after, trace_id: traceId, at: clock.nowIso() }),
    outbox: (q, e) => writeOutbox(q, { tenant_id: tenant.id, project_id: ctx.project?.id ?? null, aggregate_type: e.aggregate_type, aggregate_id: e.aggregate_id, aggregate_version: e.aggregate_version ?? 1, type: e.type, payload: e.payload, correlation_id: traceId, at: clock.nowIso() }),
    meta(extra = {}) {
      const { site_id, ...rest } = extra;
      return {
        trace_id: traceId,
        mode: config.appMode,
        data_through: null,
        freshness: "unknown" as FreshnessState,
        completeness: "unknown" as CompletenessState,
        definition_version: null,
        warnings: [],
        ...rest,
        scope: { tenant_id: tenant.id, project_id: ctx.project?.id ?? null, site_id: site_id ?? null }
      };
    }
  };
  return ctx;
}

declare module "fastify" {
  interface FastifyRequest {
    ctx: Ctx;
    sessionInfo: SessionInfo;
  }
}
