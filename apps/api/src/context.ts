/**
 * Ngữ cảnh request. Doanh nghiệp (tenant), pháp nhân được giao, vai trò, phạm vi bản ghi lấy từ phiên đã xác thực + membership
 * đọc lại MỖI request: thu hồi quyền có hiệu lực ngay ở request tiếp theo (AC35). Không tin tenant_id/vai trò client gửi lên
 * (đặc tả mục 15: gateway xác thực actor và tenant từ phiên).
 */
import type { FastifyRequest } from "fastify";
import type { Db, Queryable, Row } from "@taki/db";
import { DomainError, permissionsForRoles, scopeForRoles, type CompletenessState, type FreshnessState, type Permission, type RecordScope, type ResponseMeta } from "@taki/contracts";
import { localParts, type Clock } from "@taki/domain";
import { hmac, safeEqual } from "@taki/domain/hash";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { AppConfig } from "./config";
import { realtime, type RealtimeEvent } from "./realtime";

export const SESSION_COOKIE = "taki_ocp_sid";

export interface SessionInfo { id: string; user_id: string; tenant_id: string | null; mfa_verified_at: string | null; last_seen_at: string | null; created_at: string }
export interface UserInfo { id: string; name: string; email: string; mfa_enabled: boolean }
export interface TenantSettings {
  business_timezone?: string;
  mfa_required?: boolean;
  deposit_before_signing_allowed?: boolean;
  payment_request_validity_days?: number;
  reconcile_tolerance?: string;
  ai_enabled?: boolean;
  ai_daily_quota_per_user?: number;
  accounting_revenue_source?: string | null;
  [k: string]: unknown;
}
export interface TenantInfo { id: string; name: string; short_name: string; timezone: string; is_demo: boolean; settings: TenantSettings }
export interface MemberInfo { id: string; full_name: string; display_name: string; email: string; title: string | null; team_id: string | null; manager_id: string | null; timezone: string; avatar_color: string | null; legal_entity_ids: string[] | null }

export interface MembershipRow { id: string; member_id: string; roles: string[]; kind: "employee" | "guest"; status: string; valid_from: string | null; valid_to: string | null }

export interface Ctx {
  requestId: string;
  traceId: string;
  config: AppConfig;
  db: Db;
  clock: Clock;
  session: SessionInfo;
  user: UserInfo;
  tenant: TenantInfo;
  member: MemberInfo;
  roles: string[];
  perms: Set<Permission>;
  /** Phạm vi bản ghi rộng nhất theo vai trò: own < handoff < team < legal_entity; none = không đọc dữ liệu giao dịch. */
  scope: RecordScope;
  /** Pháp nhân được giao (lọc ở mọi truy vấn giao dịch). */
  legalEntityIds: string[];
  /** Đội mình phụ trách (trưởng nhóm) + đội của mình. */
  teamIds: string[];
  isDemoTenant: boolean;
  now(): Date;
  nowIso(): string;
  /** Ngày hôm nay theo múi giờ của thành viên (YYYY-MM-DD). */
  today(): string;
  q<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  has(p: Permission): boolean;
  require(...p: Permission[]): void;
  requireAny(...p: Permission[]): void;
  /** Thao tác tiền/tài khoản nhận/xuất dữ liệu cần xác thực lại trong 15 phút. Trả thời điểm xác thực. */
  requireStepUp(): string;
  /** Pháp nhân có trong phạm vi của người dùng không. */
  inLegalEntity(le: string | null | undefined): boolean;
  audit(q: Queryable, a: { action: string; object_type: string; object_id: string; summary: string; reason?: string | null; before?: unknown; after?: unknown; actor_type?: "user" | "agent" | "system"; outcome?: "allowed" | "denied" }): Promise<void>;
  outbox(q: Queryable, e: { aggregate_type: string; aggregate_id: string; aggregate_version?: number; type: string; payload: unknown }): Promise<void>;
  /** Đẩy sự kiện thời gian thực SAU KHI response thành công (đã commit). Đích: danh sách member_id hoặc "tenant" (mọi người đang mở app). */
  emit(e: { to: string[] | "tenant"; type: string; data: Record<string, unknown> }): void;
  pendingEvents: { to: string[] | "tenant"; type: string; data: Record<string, unknown> }[];
  meta(extra?: Partial<Omit<ResponseMeta, "trace_id" | "request_id" | "mode" | "scope">>): ResponseMeta;
  setting<K extends keyof TenantSettings>(k: K, fallback: NonNullable<TenantSettings[K]>): NonNullable<TenantSettings[K]>;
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

/** Phiên hết hạn tuyệt đối, bị thu hồi hoặc không hoạt động quá ngưỡng → không hợp lệ. */
export async function loadSession(db: Db, clock: Clock, sessionId: string, idleMinutes: number): Promise<SessionInfo | null> {
  const r = await db.system.query<{ id: string; user_id: string; tenant_id: string | null; mfa_verified_at: Date | null; last_seen_at: Date | null; created_at: Date; expires_at: Date; revoked_at: Date | null; remember: boolean }>("SELECT id, user_id, tenant_id, mfa_verified_at, last_seen_at, created_at, expires_at, revoked_at, remember FROM sessions WHERE id = $1", [sessionId]);
  const s = r.rows[0];
  const now = clock.now().getTime();
  if (!s || s.revoked_at || new Date(s.expires_at).getTime() <= now) return null;
  const last = new Date(s.last_seen_at ?? s.created_at).getTime();
  const idle = s.remember ? Math.max(idleMinutes, 7 * 24 * 60) : idleMinutes;
  if (now - last > idle * 60_000) return null;
  return { id: s.id, user_id: s.user_id, tenant_id: s.tenant_id, mfa_verified_at: s.mfa_verified_at ? new Date(s.mfa_verified_at).toISOString() : null, last_seen_at: s.last_seen_at ? new Date(s.last_seen_at).toISOString() : null, created_at: new Date(s.created_at).toISOString() };
}

export function membershipActive(m: MembershipRow | null | undefined, today: string): m is MembershipRow {
  if (!m || m.status !== "active") return false;
  const from = m.valid_from ? String(m.valid_from).slice(0, 10) : null;
  const to = m.valid_to ? String(m.valid_to).slice(0, 10) : null;
  return (!from || from <= today) && (!to || today < to);
}

export async function loadMembership(db: Db, tenantId: string, userId: string): Promise<MembershipRow | null> {
  return (await db.tenantTx(tenantId, (q) => q.query<MembershipRow>("SELECT id, member_id, roles, kind, status, valid_from::text, valid_to::text FROM memberships WHERE user_id = $1 AND tenant_id = $2", [userId, tenantId]), { userId })).rows[0] ?? null;
}

export async function buildCtx(req: FastifyRequest, deps: { db: Db; clock: Clock; config: AppConfig }, session: SessionInfo): Promise<Ctx> {
  const { db, clock, config } = deps;
  if (!session.tenant_id) throw new DomainError("SCOPE_DENIED", "Chưa chọn doanh nghiệp");
  const tenantId = session.tenant_id;
  const user = (await db.system.query<UserInfo & { status: string }>("SELECT id, name, email, status, mfa_enabled FROM users WHERE id = $1", [session.user_id])).rows[0];
  const tenant = (await db.system.query<TenantInfo & { status: string }>("SELECT id, name, short_name, timezone, is_demo, status, settings FROM tenants WHERE id = $1", [tenantId])).rows[0];
  if (!user || user.status !== "active" || !tenant || tenant.status !== "active") throw new DomainError("AUTH_REQUIRED");
  const today = localParts(clock.now(), tenant.timezone).date;
  const mem = await loadMembership(db, tenantId, user.id);
  if (!membershipActive(mem, today)) throw new DomainError("AUTH_REQUIRED", "Tài khoản không còn hoạt động trong doanh nghiệp này");
  const member = (await db.tq<MemberInfo & { status: string }>(tenantId, "SELECT id, full_name, display_name, email, title, team_id, manager_id, timezone, avatar_color, legal_entity_ids, status FROM members WHERE id = $1", [mem.member_id]))[0];
  if (!member || member.status !== "active") throw new DomainError("AUTH_REQUIRED", "Hồ sơ thành viên đã bị khoá hoặc nghỉ việc");
  const allLe = (await db.tq<{ id: string }>(tenantId, "SELECT id FROM legal_entities WHERE status = 'active' ORDER BY code")).map((r) => r.id);
  const legalEntityIds = member.legal_entity_ids?.length ? allLe.filter((x) => member.legal_entity_ids!.includes(x)) : allLe;
  const led = (await db.tq<{ id: string }>(tenantId, "SELECT id FROM teams WHERE lead_member_id = $1", [member.id])).map((r) => r.id);
  const teamIds = [...new Set([...(member.team_id ? [member.team_id] : []), ...led])];

  const roles = mem.roles;
  const perms = permissionsForRoles(roles);
  const scope = scopeForRoles(roles);
  const requestId = String(req.id);
  const traceId = `trc_${requestId.replace(/^req_?/, "")}`;
  const settings = (tenant.settings ?? {}) as TenantSettings;

  const ctx: Ctx = {
    requestId,
    traceId,
    config,
    db,
    clock,
    session,
    user: { id: user.id, name: user.name, email: user.email, mfa_enabled: user.mfa_enabled },
    tenant: { id: tenant.id, name: tenant.name, short_name: tenant.short_name, timezone: tenant.timezone, is_demo: tenant.is_demo, settings },
    member: { id: member.id, full_name: member.full_name, display_name: member.display_name, email: member.email, title: member.title, team_id: member.team_id, manager_id: member.manager_id, timezone: member.timezone, avatar_color: member.avatar_color, legal_entity_ids: member.legal_entity_ids },
    roles,
    perms,
    scope,
    legalEntityIds,
    teamIds,
    isDemoTenant: tenant.is_demo,
    now: () => clock.now(),
    nowIso: () => clock.nowIso(),
    today: () => localParts(clock.now(), settings.business_timezone || tenant.timezone).date,
    q: (sql, params) => db.tq(tenantId, sql, params),
    tx: (fn) => db.tenantTx(tenantId, fn, { userId: user.id }),
    has: (p) => perms.has(p),
    require: (...ps) => {
      for (const p of ps) if (!perms.has(p)) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: p } });
    },
    requireAny: (...ps) => {
      if (!ps.some((p) => perms.has(p))) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền thực hiện thao tác này", { context: { missing_any_of: ps } });
    },
    requireStepUp() {
      const at = ctx.session.mfa_verified_at ? Date.parse(ctx.session.mfa_verified_at) : 0;
      if (!at || ctx.now().getTime() - at > 15 * 60_000) throw new DomainError("STEP_UP_REQUIRED", "Thao tác này cần xác thực lại trong 15 phút gần nhất");
      return new Date(at).toISOString();
    },
    inLegalEntity: (le) => Boolean(le && legalEntityIds.includes(le)),
    audit: (q, a) => writeAudit(q, { tenant_id: tenant.id, actor_id: member.id, actor_name: member.full_name, actor_type: a.actor_type ?? "user", action: a.action, object_type: a.object_type, object_id: a.object_id, summary: a.summary, reason: a.reason ?? null, before: a.before, after: a.after, trace_id: traceId, at: clock.nowIso(), outcome: a.outcome }),
    outbox: (q, e) => writeOutbox(q, { tenant_id: tenant.id, aggregate_type: e.aggregate_type, aggregate_id: e.aggregate_id, aggregate_version: e.aggregate_version ?? 1, type: e.type, payload: e.payload, correlation_id: traceId, actor_ref: member.id, at: clock.nowIso() }),
    pendingEvents: [],
    emit(e) {
      ctx.pendingEvents.push(e);
    },
    meta(extra = {}) {
      return {
        request_id: requestId,
        trace_id: traceId,
        mode: config.appMode,
        as_of: null,
        freshness: "unknown" as FreshnessState,
        completeness: "unknown" as CompletenessState,
        definition_version: null,
        warnings: [],
        ...extra,
        scope: { tenant_id: tenant.id, member_id: member.id, roles }
      };
    },
    setting(k, fallback) {
      const v = settings[k];
      return (v === undefined || v === null ? fallback : v) as any;
    }
  };
  return ctx;
}

/** Phát các sự kiện đã đệm của request (gọi sau khi response thành công). Client tải lại bản ghi qua API (quyền kiểm tra lại). */
export async function flushEvents(ctx: Ctx): Promise<void> {
  if (!ctx.pendingEvents.length) return;
  const events = ctx.pendingEvents.splice(0);
  for (const e of events) {
    const to = e.to === "tenant" ? realtime.onlineMembers(ctx.tenant.id) : e.to;
    const ev: RealtimeEvent = { type: e.type, data: e.data, at: ctx.nowIso() };
    realtime.publish(ctx.tenant.id, to, ev);
  }
}

declare module "fastify" {
  interface FastifyRequest {
    ctx: Ctx;
    sessionInfo: SessionInfo;
  }
}
