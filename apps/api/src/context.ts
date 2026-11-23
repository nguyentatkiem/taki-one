/**
 * Ngữ cảnh request. Tenant, pháp nhân và phạm vi lấy từ phiên đã xác thực + membership đọc lại mỗi request
 * (thu hồi quyền có hiệu lực ngay ở request tiếp theo). Không tin tenant/entity/employee_id client gửi (T004).
 * Phạm vi: entity (cả pháp nhân), units (đơn vị được giao + đơn vị con, theo hiệu lực hôm nay), self (chỉ hồ sơ của mình).
 * Trường nhạy cảm (lương, định danh, ngân hàng) chỉ trả về khi có quyền trường tương ứng (T002, T003).
 */
import type { FastifyRequest } from "fastify";
import type { Db, Queryable, Row } from "@taki/db";
import { DomainError, permissionsForRoles, type CompletenessState, type FreshnessState, type Permission, type ResponseMeta } from "@taki/contracts";
import { localParts, type Clock } from "@taki/domain";
import { hmac, safeEqual } from "@taki/domain/hash";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { AppConfig } from "./config";

export const SESSION_COOKIE = "taki_people_sid";

export interface SessionInfo { id: string; user_id: string; tenant_id: string | null; legal_entity_id: string | null; mfa_verified_at: string | null; last_seen_at: string | null }
export interface UserInfo { id: string; name: string; email: string; mfa_enabled: boolean }
export interface TenantInfo { id: string; name: string; timezone: string; currency: string; is_demo: boolean; privacy_threshold: number }
export interface EntityInfo { id: string; name: string; short_name: string; timezone: string; currency: string; payroll_enabled: boolean }
export type SensitiveField = "comp" | "pii" | "bank";

export interface ScopeInfo {
  mode: "entity" | "units" | "self";
  /** Đơn vị được giao (đã mở rộng đơn vị con), null khi mode = entity. */
  unit_ids: string[] | null;
  /** Hồ sơ của chính người dùng (null nếu tài khoản không gắn hồ sơ). */
  employment_id: string | null;
  entity_ids: string[] | null;
  field_denies: string[];
}

export interface MembershipRow { id: string; roles: string[]; legal_entity_ids: string[] | null; scope_mode: "entity" | "units" | "self"; unit_ids: string[] | null; employment_id: string | null; field_denies: string[]; status: string; valid_from: string | null; valid_to: string | null }

export interface Ctx {
  requestId: string;
  traceId: string;
  config: AppConfig;
  db: Db;
  clock: Clock;
  session: SessionInfo;
  user: UserInfo;
  tenant: TenantInfo;
  /** Pháp nhân đang chọn (đã kiểm tra thuộc tenant và nằm trong phạm vi membership). */
  entity: EntityInfo | null;
  roles: string[];
  perms: Set<Permission>;
  scope: ScopeInfo;
  now(): Date;
  nowIso(): string;
  /** Ngày nghiệp vụ hôm nay theo timezone của tenant (YYYY-MM-DD). */
  today(): string;
  q<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  has(p: Permission): boolean;
  require(...p: Permission[]): void;
  requireAny(...p: Permission[]): void;
  requireEntity(): EntityInfo;
  /** Thao tác nhạy cảm (xuất, đổi tài khoản nhận, duyệt lương) cần xác thực lại trong 15 phút. */
  requireStepUp(): void;
  canSeeField(f: SensitiveField): boolean;
  /** Danh sách employment_id được thấy trong pháp nhân đang chọn; null = toàn pháp nhân. */
  visibleEmploymentIds(): Promise<string[] | null>;
  /** Ném NOT_FOUND (không lộ tồn tại) nếu hồ sơ ngoài phạm vi. */
  assertEmploymentVisible(employmentId: string): Promise<void>;
  /** Mảnh SQL lọc theo phạm vi cho cột employment_id: `AND col = ANY($n)` hoặc rỗng. params nối tiếp vào sau. */
  empFilter(column: string, params: unknown[]): Promise<string>;
  isFrozen(agentKey?: string | null): Promise<{ frozen: boolean; reason: string | null; freeze_id: string | null }>;
  audit(q: Queryable, a: { action: string; object_type: string; object_id: string; summary: string; reason?: string | null; before?: unknown; after?: unknown; actor_type?: "user" | "agent" | "system"; outcome?: "allowed" | "denied" }): Promise<void>;
  outbox(q: Queryable, e: { aggregate_type: string; aggregate_id: string; aggregate_version?: number; type: string; payload: unknown }): Promise<void>;
  meta(extra?: Partial<Omit<ResponseMeta, "trace_id" | "request_id" | "mode" | "scope">>): ResponseMeta;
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

/** Phiên hết hạn tuyệt đối hoặc không hoạt động quá ngưỡng → không hợp lệ (T119). */
export async function loadSession(db: Db, clock: Clock, sessionId: string, idleMinutes: number): Promise<SessionInfo | null> {
  const r = await db.system.query<{ id: string; user_id: string; tenant_id: string | null; legal_entity_id: string | null; mfa_verified_at: Date | null; last_seen_at: Date | null; created_at: Date; expires_at: Date; revoked_at: Date | null }>("SELECT id, user_id, tenant_id, legal_entity_id, mfa_verified_at, last_seen_at, created_at, expires_at, revoked_at FROM sessions WHERE id = $1", [sessionId]);
  const s = r.rows[0];
  const now = clock.now().getTime();
  if (!s || s.revoked_at || new Date(s.expires_at).getTime() <= now) return null;
  const last = new Date(s.last_seen_at ?? s.created_at).getTime();
  if (now - last > idleMinutes * 60_000) return null;
  return { id: s.id, user_id: s.user_id, tenant_id: s.tenant_id, legal_entity_id: s.legal_entity_id, mfa_verified_at: s.mfa_verified_at ? new Date(s.mfa_verified_at).toISOString() : null, last_seen_at: s.last_seen_at ? new Date(s.last_seen_at).toISOString() : null };
}

export function membershipActive(m: MembershipRow | null | undefined, today: string): m is MembershipRow {
  if (!m || m.status !== "active") return false;
  const from = m.valid_from ? String(m.valid_from).slice(0, 10) : null;
  const to = m.valid_to ? String(m.valid_to).slice(0, 10) : null;
  return (!from || from <= today) && (!to || today < to);
}

export function entityAllowed(m: MembershipRow, entityId: string): boolean {
  return !m.legal_entity_ids || m.legal_entity_ids.includes(entityId);
}

/** Mở rộng đơn vị được giao sang các đơn vị con theo bản hiệu lực tại ngày. */
export async function expandUnits(q: (sql: string, p?: unknown[]) => Promise<Row[]>, unitIds: string[], date: string): Promise<string[]> {
  const rows = await q("SELECT unit_id, parent_id FROM org_unit_revisions WHERE valid_from <= $1 AND (valid_to IS NULL OR valid_to > $1)", [date]);
  const children = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.parent_id) continue;
    const arr = children.get(r.parent_id) ?? [];
    arr.push(r.unit_id);
    children.set(r.parent_id, arr);
  }
  const out = new Set<string>();
  const stack = [...unitIds];
  while (stack.length) {
    const u = stack.pop()!;
    if (out.has(u)) continue;
    out.add(u);
    stack.push(...(children.get(u) ?? []));
  }
  return [...out].sort();
}

export async function buildCtx(req: FastifyRequest, deps: { db: Db; clock: Clock; config: AppConfig }, session: SessionInfo): Promise<Ctx> {
  const { db, clock, config } = deps;
  if (!session.tenant_id) throw new DomainError("SCOPE_DENIED", "Chưa chọn doanh nghiệp");
  const tenantId = session.tenant_id;
  const user = (await db.system.query<UserInfo & { status: string }>("SELECT id, name, email, status, mfa_enabled FROM users WHERE id = $1", [session.user_id])).rows[0];
  const tenant = (await db.system.query<TenantInfo & { status: string }>("SELECT id, name, timezone, currency, is_demo, status, privacy_threshold FROM tenants WHERE id = $1", [tenantId])).rows[0];
  if (!user || user.status !== "active" || !tenant || tenant.status !== "active") throw new DomainError("SCOPE_DENIED");
  const today = localParts(clock.now(), tenant.timezone).date;
  const mem = (await db.tenantTx(tenantId, (q) => q.query<MembershipRow>("SELECT id, roles, legal_entity_ids, scope_mode, unit_ids, employment_id, field_denies, status, valid_from::text, valid_to::text FROM memberships WHERE user_id = $1", [user.id]), { userId: user.id })).rows[0];
  if (!membershipActive(mem, today)) throw new DomainError("SCOPE_DENIED", "Bạn không còn là thành viên hoạt động của doanh nghiệp này");

  let entity: EntityInfo | null = null;
  if (session.legal_entity_id && entityAllowed(mem, session.legal_entity_id)) {
    entity = (await db.tq<EntityInfo>(tenantId, "SELECT id, name, short_name, timezone, currency, payroll_enabled FROM legal_entities WHERE id = $1 AND status = 'active'", [session.legal_entity_id]))[0] ?? null;
  }
  const roles = mem.roles;
  const perms = permissionsForRoles(roles);
  const requestId = String(req.id);
  const traceId = `trc_${requestId.replace(/^req_?/, "")}`;
  const unitIds = mem.scope_mode === "units" && mem.unit_ids?.length ? await expandUnits((sql, p) => db.tq(tenantId, sql, p), mem.unit_ids, today) : null;
  const scope: ScopeInfo = { mode: mem.scope_mode, unit_ids: mem.scope_mode === "units" ? unitIds ?? [] : null, employment_id: mem.employment_id, entity_ids: mem.legal_entity_ids, field_denies: mem.field_denies ?? [] };
  let visibleCache: string[] | null | undefined;

  const ctx: Ctx = {
    requestId,
    traceId,
    config,
    db,
    clock,
    session,
    user: { id: user.id, name: user.name, email: user.email, mfa_enabled: user.mfa_enabled },
    tenant: { id: tenant.id, name: tenant.name, timezone: tenant.timezone, currency: tenant.currency, is_demo: tenant.is_demo, privacy_threshold: tenant.privacy_threshold },
    entity,
    roles,
    perms,
    scope,
    now: () => clock.now(),
    nowIso: () => clock.nowIso(),
    today: () => localParts(clock.now(), tenant.timezone).date,
    q: (sql, params) => db.tq(tenantId, sql, params),
    tx: (fn) => db.tenantTx(tenantId, fn, { userId: user.id }),
    has: (p) => perms.has(p),
    require: (...ps) => {
      for (const p of ps) if (!perms.has(p)) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: p } });
    },
    requireAny: (...ps) => {
      if (!ps.some((p) => perms.has(p))) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền thực hiện thao tác này", { context: { missing_any_of: ps } });
    },
    requireEntity() {
      if (!ctx.entity) throw new DomainError("SCOPE_DENIED", "Chưa chọn pháp nhân hoặc pháp nhân ngoài phạm vi được giao");
      return ctx.entity;
    },
    requireStepUp() {
      const at = ctx.session.mfa_verified_at ? Date.parse(ctx.session.mfa_verified_at) : 0;
      if (!at || ctx.now().getTime() - at > 15 * 60_000) throw new DomainError("STEP_UP_REQUIRED", "Thao tác này cần xác thực lại (MFA) trong 15 phút gần nhất");
    },
    canSeeField(f) {
      if (scope.field_denies.includes(f)) return false;
      if (f === "comp") return perms.has("comp.read") || perms.has("payroll.read");
      if (f === "pii") return perms.has("pii.read");
      return perms.has("bank.read");
    },
    async visibleEmploymentIds() {
      if (visibleCache !== undefined) return visibleCache;
      const e = ctx.requireEntity();
      if (scope.mode === "entity") visibleCache = null;
      else if (scope.mode === "self") visibleCache = scope.employment_id ? [scope.employment_id] : [];
      else {
        const rows = await ctx.q<{ employment_id: string }>(
          `SELECT DISTINCT a.employment_id FROM assignments a JOIN employments em ON em.id = a.employment_id
           WHERE em.legal_entity_id = $1 AND a.unit_id = ANY($2) AND a.valid_from <= $3 AND (a.valid_to IS NULL OR a.valid_to > $3)`,
          [e.id, scope.unit_ids ?? [], ctx.today()]
        );
        const set = new Set(rows.map((r) => r.employment_id));
        if (scope.employment_id) set.add(scope.employment_id);
        visibleCache = [...set].sort();
      }
      return visibleCache;
    },
    async assertEmploymentVisible(id) {
      const e = ctx.requireEntity();
      const row = (await ctx.q<{ id: string }>("SELECT id FROM employments WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      const vis = await ctx.visibleEmploymentIds();
      if (vis && !vis.includes(id)) throw new DomainError("NOT_FOUND");
    },
    async empFilter(column, params) {
      const vis = await ctx.visibleEmploymentIds();
      if (vis === null) return "";
      params.push(vis);
      return ` AND ${column} = ANY($${params.length})`;
    },
    async isFrozen(agentKey) {
      const rows = await ctx.q<{ id: string; reason: string }>(
        "SELECT id, reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'legal_entity' AND scope_id = $1) OR (scope_type = 'agent' AND scope_id = $2)) ORDER BY frozen_at DESC LIMIT 1",
        [ctx.entity?.id ?? "", agentKey ?? ""]
      );
      return rows[0] ? { frozen: true, reason: rows[0].reason, freeze_id: rows[0].id } : { frozen: false, reason: null, freeze_id: null };
    },
    audit: (q, a) => writeAudit(q, { tenant_id: tenant.id, legal_entity_id: ctx.entity?.id ?? null, actor_id: user.id, actor_name: user.name, actor_type: a.actor_type ?? "user", action: a.action, object_type: a.object_type, object_id: a.object_id, summary: a.summary, reason: a.reason ?? null, before: a.before, after: a.after, trace_id: traceId, at: clock.nowIso(), outcome: a.outcome }),
    outbox: (q, e) => writeOutbox(q, { tenant_id: tenant.id, legal_entity_id: ctx.entity?.id ?? null, aggregate_type: e.aggregate_type, aggregate_id: e.aggregate_id, aggregate_version: e.aggregate_version ?? 1, type: e.type, payload: e.payload, correlation_id: traceId, actor_ref: user.id, at: clock.nowIso() }),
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
        scope: { tenant_id: tenant.id, legal_entity_id: ctx.entity?.id ?? null, scope_mode: scope.mode, unit_ids: scope.unit_ids }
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
