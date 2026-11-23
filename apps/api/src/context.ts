/**
 * Ngữ cảnh request. Doanh nghiệp (tenant) và hồ sơ thành viên lấy từ phiên đã xác thực + membership đọc lại mỗi request
 * (thu hồi quyền, khoá tài khoản có hiệu lực ngay request tiếp theo). Không tin tenant_id/member_id/phòng ban client gửi lên
 * (đặc tả mục 14: không dùng tên phòng ban do trình duyệt gửi làm bằng chứng phân quyền).
 */
import type { FastifyRequest } from "fastify";
import type { Db, Queryable, Row } from "@taki/db";
import { DomainError, permissionsForRoles, type CompletenessState, type FreshnessState, type Permission, type ResponseMeta } from "@taki/contracts";
import { localParts, type Clock } from "@taki/domain";
import { hmac, safeEqual } from "@taki/domain/hash";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { AppConfig } from "./config";
import { realtime, type RealtimeEvent } from "./realtime";

export const SESSION_COOKIE = "taki_ws_sid";

export interface SessionInfo { id: string; user_id: string; tenant_id: string | null; mfa_verified_at: string | null; last_seen_at: string | null; created_at: string }
export interface UserInfo { id: string; name: string; email: string; mfa_enabled: boolean }
export interface TenantSettings {
  edit_window_minutes?: number;
  recall_window_minutes?: number;
  max_file_mb?: number;
  scanner_online?: boolean;
  external_share_allowed?: boolean;
  mfa_required?: boolean;
  block_anomalous_login?: boolean;
  mention_all_limit_per_hour?: number;
  culture_values?: string[];
  sso?: { enabled: boolean; provider?: string; note?: string };
  [k: string]: unknown;
}
export interface TenantInfo { id: string; name: string; short_name: string; timezone: string; is_demo: boolean; settings: TenantSettings }
export interface MemberInfo { id: string; full_name: string; display_name: string; email: string; department_id: string | null; manager_id: string | null; title: string | null; kind: "employee" | "guest"; timezone: string; avatar_color: string | null; avatar_url: string | null }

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
  isGuest: boolean;
  now(): Date;
  nowIso(): string;
  /** Ngày hôm nay theo múi giờ của thành viên (YYYY-MM-DD). */
  today(): string;
  q<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  has(p: Permission): boolean;
  require(...p: Permission[]): void;
  requireAny(...p: Permission[]): void;
  /** Thao tác nhạy cảm (xuất dữ liệu, đổi quyền, truy cập điều tra) cần xác thực lại trong 15 phút. */
  requireStepUp(): void;
  audit(q: Queryable, a: { action: string; object_type: string; object_id: string; summary: string; reason?: string | null; before?: unknown; after?: unknown; actor_type?: "user" | "agent" | "system"; outcome?: "allowed" | "denied" }): Promise<void>;
  outbox(q: Queryable, e: { aggregate_type: string; aggregate_id: string; aggregate_version?: number; type: string; payload: unknown }): Promise<void>;
  /**
   * Đẩy sự kiện thời gian thực SAU KHI response thành công (đã commit). Đích: danh sách member_id hoặc
   * { conversation: id } (mọi thành viên đang hoạt động của hội thoại, tính lại lúc phát).
   */
  emit(e: { to: string[] | { conversation: string }; type: string; data: Record<string, unknown> }): void;
  pendingEvents: { to: string[] | { conversation: string }; type: string; data: Record<string, unknown> }[];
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
  const member = (await db.tq<MemberInfo & { status: string; guest_expires_at: Date | null }>(tenantId, "SELECT id, full_name, display_name, email, department_id, manager_id, title, kind, timezone, avatar_color, avatar_url, status, guest_expires_at FROM members WHERE id = $1", [mem.member_id]))[0];
  if (!member || member.status !== "active") throw new DomainError("AUTH_REQUIRED", "Hồ sơ thành viên đã bị khoá hoặc nghỉ việc");
  if (member.kind === "guest" && member.guest_expires_at && new Date(member.guest_expires_at).getTime() <= clock.now().getTime()) throw new DomainError("AUTH_REQUIRED", "Quyền khách đã hết hạn");

  const roles = mem.roles;
  const perms = permissionsForRoles(roles);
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
    member: { id: member.id, full_name: member.full_name, display_name: member.display_name, email: member.email, department_id: member.department_id, manager_id: member.manager_id, title: member.title, kind: member.kind, timezone: member.timezone, avatar_color: member.avatar_color, avatar_url: member.avatar_url },
    roles,
    perms,
    isGuest: member.kind === "guest" || roles.includes("guest"),
    now: () => clock.now(),
    nowIso: () => clock.nowIso(),
    today: () => localParts(clock.now(), member.timezone || tenant.timezone).date,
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
    },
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

/** Phát các sự kiện đã đệm của request (gọi sau khi response thành công). */
export async function flushEvents(ctx: Ctx): Promise<void> {
  if (!ctx.pendingEvents.length) return;
  const events = ctx.pendingEvents.splice(0);
  for (const e of events) {
    let to: string[];
    if (Array.isArray(e.to)) to = e.to;
    else {
      const rows = await ctx.db.tq<{ member_id: string }>(ctx.tenant.id, "SELECT member_id FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [e.to.conversation]);
      to = rows.map((r) => r.member_id);
    }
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
