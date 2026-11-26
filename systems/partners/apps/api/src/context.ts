/**
 * Ngữ cảnh request. Doanh nghiệp (tenant), principal, vai trò, đơn vị tổ chức lấy từ phiên đã xác thực + membership
 * đọc lại MỖI request: đổi vai trò/đơn vị có hiệu lực ngay ở request tiếp theo. Không tin tenant_id/vai trò/partner_id client gửi lên
 * (đặc tả mục 2, 16). Hai loại phiên tách biệt: staff (cookie taki_pos_sid) và partner (cookie taki_pos_psid, chỉ /api/v1/portal/*).
 * Phiên đối tác: ctx.partner lấy từ hồ sơ thành viên cổng; mọi truy vấn cổng lọc theo ctx.partner.id. Quyền bản ghi ở lib/access.ts.
 */
import type { FastifyRequest } from "fastify";
import type { Db, Queryable, Row } from "@taki/db";
import { DomainError, permissionsForRoles, type CompletenessState, type FreshnessState, type Permission, type ResponseMeta } from "@taki/contracts";
import { localParts, type Clock } from "@taki/domain";
import { hmac, safeEqual } from "@taki/domain/hash";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { AppConfig } from "./config";
import { realtime, type RealtimeEvent } from "./realtime";

export const SESSION_COOKIE = "taki_pos_sid";
/** Cookie phiên cổng đối tác (tách loại session; không dùng được cho endpoint quản trị). */
export const PORTAL_COOKIE = "taki_pos_psid";

export interface SessionInfo { id: string; user_id: string; tenant_id: string | null; kind: "staff" | "partner"; mfa_verified_at: string | null; last_seen_at: string | null; created_at: string }
export interface UserInfo { id: string; name: string; email: string; mfa_enabled: boolean }
export interface TenantSettings {
  business_timezone?: string;
  mfa_required?: boolean;
  max_file_mb?: number;
  ai_enabled?: boolean;
  link_domain?: string;
  partner_support_mime?: string[];
  offline_draft_policy?: string;
  [k: string]: unknown;
}
export interface TenantInfo { id: string; name: string; short_name: string; timezone: string; is_demo: boolean; settings: TenantSettings }
export interface MemberInfo { id: string; full_name: string; display_name: string; email: string; title: string | null; org_unit_id: string | null; manager_id: string | null; timezone: string; avatar_color: string | null; kind: "employee" | "partner"; partner_id: string | null }
export interface PartnerInfo { id: string; code: string; name: string; kind: string; status: string }

export interface MembershipRow { id: string; member_id: string; roles: string[]; kind: "employee" | "partner"; status: string; valid_from: string | null; valid_to: string | null }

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
  /** Loại phiên: staff (nhân viên) hoặc partner (cổng đối tác). */
  actorKind: "staff" | "partner";
  /** Đối tác của phiên cổng (null với nhân viên). Mọi dữ liệu cổng lọc theo id này, KHÔNG theo tham số URL. */
  partner: PartnerInfo | null;
  /** Phiên cổng: trả partner_id hoặc ném SCOPE_DENIED. */
  requirePartnerSession(): PartnerInfo;
  /** Đơn vị của thành viên + mọi đơn vị cha (dùng cho grant theo đơn vị). */
  orgIds: string[];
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
  /** Thao tác nhạy cảm (xác nhận DNA, khôi phục, xuất) cần xác thực lại trong 15 phút. Trả thời điểm xác thực. */
  requireStepUp(): string;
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
  const r = await db.system.query<{ id: string; user_id: string; tenant_id: string | null; kind: "staff" | "partner"; mfa_verified_at: Date | null; last_seen_at: Date | null; created_at: Date; expires_at: Date; revoked_at: Date | null; remember: boolean }>("SELECT id, user_id, tenant_id, kind, mfa_verified_at, last_seen_at, created_at, expires_at, revoked_at, remember FROM sessions WHERE id = $1", [sessionId]);
  const s = r.rows[0];
  const now = clock.now().getTime();
  if (!s || s.revoked_at || new Date(s.expires_at).getTime() <= now) return null;
  const last = new Date(s.last_seen_at ?? s.created_at).getTime();
  const idle = s.remember ? Math.max(idleMinutes, 7 * 24 * 60) : idleMinutes;
  if (now - last > idle * 60_000) return null;
  return { id: s.id, user_id: s.user_id, tenant_id: s.tenant_id, kind: s.kind, mfa_verified_at: s.mfa_verified_at ? new Date(s.mfa_verified_at).toISOString() : null, last_seen_at: s.last_seen_at ? new Date(s.last_seen_at).toISOString() : null, created_at: new Date(s.created_at).toISOString() };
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
  // Loại phiên phải khớp loại membership: phiên nhân viên không mang danh tính đối tác và ngược lại
  const wantKind = session.kind === "partner" ? "partner" : "employee";
  if (mem.kind !== wantKind) throw new DomainError("AUTH_REQUIRED", "Loại phiên không khớp tài khoản");
  const member = (await db.tq<MemberInfo & { status: string }>(tenantId, "SELECT id, full_name, display_name, email, title, org_unit_id, manager_id, timezone, avatar_color, kind, partner_id, status FROM members WHERE id = $1", [mem.member_id]))[0];
  if (!member || member.status !== "active") throw new DomainError("AUTH_REQUIRED", "Hồ sơ thành viên đã bị khoá hoặc nghỉ việc");
  let partner: PartnerInfo | null = null;
  if (session.kind === "partner") {
    if (!member.partner_id) throw new DomainError("AUTH_REQUIRED", "Tài khoản cổng chưa gắn đối tác");
    partner = (await db.tq<PartnerInfo>(tenantId, "SELECT id, code, name, kind, status FROM partners WHERE id = $1", [member.partner_id]))[0] ?? null;
    if (!partner) throw new DomainError("AUTH_REQUIRED", "Không tìm thấy hồ sơ đối tác");
  }
  // Đơn vị + chuỗi đơn vị cha (grant cấp công ty áp cho mọi phòng ban)
  const orgs = await db.tq<{ id: string; parent_id: string | null }>(tenantId, "SELECT id, parent_id FROM org_units");
  const orgIds: string[] = [];
  let cur = member.org_unit_id;
  while (cur && !orgIds.includes(cur)) {
    orgIds.push(cur);
    cur = orgs.find((o) => o.id === cur)?.parent_id ?? null;
  }
  const roles = mem.roles;
  // Phiên đối tác không có quyền vai trò nhân viên nào (token đối tác không dùng được endpoint quản trị)
  const perms = session.kind === "partner" ? new Set<Permission>() : permissionsForRoles(roles);
  // Runbook: đóng traffic khi bảo trì; chỉ admin kỹ thuật thao tác được
  const traffic = (await db.tq<{ enabled: boolean }>(tenantId, "SELECT enabled FROM service_flags WHERE key = 'traffic'"))[0];
  const path = String(req.url ?? "").split("?")[0];
  if (traffic && !traffic.enabled && !roles.includes("tech_admin") && path !== "/api/v1/me") throw new DomainError("MAINTENANCE", "Hệ thống đang khôi phục; phục vụ sẽ mở lại sau khi áp nhật ký thu hồi và kiểm con trỏ hiện hành");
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
    member: { id: member.id, full_name: member.full_name, display_name: member.display_name, email: member.email, title: member.title, org_unit_id: member.org_unit_id, manager_id: member.manager_id, timezone: member.timezone, avatar_color: member.avatar_color, kind: member.kind, partner_id: member.partner_id },
    roles,
    perms,
    actorKind: session.kind === "partner" ? "partner" : "staff",
    partner,
    requirePartnerSession() {
      if (!partner) throw new DomainError("SCOPE_DENIED", "Chỉ dùng trong cổng đối tác");
      return partner;
    },
    orgIds,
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
      // Demo: phiên cổng đối tác xác thực tăng cường bằng cùng cơ chế step-up (mã demo); live: OTP/WebAuthn của nhà cung cấp
      const at = ctx.session.mfa_verified_at ? Date.parse(ctx.session.mfa_verified_at) : 0;
      if (!at || ctx.now().getTime() - at > 15 * 60_000) throw new DomainError("STEP_UP_REQUIRED", "Thao tác này cần xác thực lại trong 15 phút gần nhất");
      return new Date(at).toISOString();
    },
    audit: (q, a) => writeAudit(q, { tenant_id: tenant.id, actor_id: member.id, actor_name: partner ? `${partner.code} · ${member.full_name}` : member.full_name, actor_type: a.actor_type ?? "user", action: a.action, object_type: a.object_type, object_id: a.object_id, summary: a.summary, reason: a.reason ?? null, before: a.before, after: a.after, trace_id: traceId, at: clock.nowIso(), outcome: a.outcome }),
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
        scope: { tenant_id: tenant.id, member_id: member.id, roles, ...(partner ? { partner_id: partner.id } : {}) }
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
