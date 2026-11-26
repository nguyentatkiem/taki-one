/**
 * Tiện ích dùng chung trong nhóm G6: dataset, pháp nhân trong quyền, dấu phạm vi quyền (export/AI), ngữ cảnh thành viên cho job nền.
 * Quyền bản ghi vẫn CHỈ đi qua lib/access.ts; file này chỉ dựng ngữ cảnh để gọi các hàm đó ở job (không có request).
 */
import type { Db, Queryable } from "@taki/db";
import { DomainError, ROLES, permissionsForRoles, scopeForRoles, type Permission } from "@taki/contracts";
import { localParts, type Clock } from "@taki/domain";
import { loadOrderAxes, type OrderAxes } from "../../lib/axes";
import { hashPayload } from "@taki/domain/hash";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { Ctx, TenantSettings } from "../../context";
import { membershipActive, type MembershipRow } from "../../context";

export const DATASETS = ["DEMO-A", "SCENARIO", "LIVE"] as const;
export type Dataset = (typeof DATASETS)[number];
export const DATASET_LABEL: Record<Dataset, string> = { "DEMO-A": "Bộ minh hoạ DEMO-A", SCENARIO: "Fixture tình huống riêng (RF-205, GATE-001)", LIVE: "Dữ liệu thật" };

/** Định nghĩa chỉ số của dashboard/báo cáo; đổi công thức phải tăng phiên bản (snapshot giữ phiên bản lúc chốt). */
export const DEFINITION_VERSION = "g6-metrics-v1";

/** Pháp nhân áp dụng: tham số (phải nằm trong quyền, ngoài quyền → 404) hoặc toàn bộ pháp nhân được giao. */
export function scopeLegalEntities(ctx: Ctx, le?: string | null): string[] {
  if (le) {
    if (!ctx.inLegalEntity(le)) throw new DomainError("NOT_FOUND", "Pháp nhân không thuộc phạm vi của bạn");
    return [le];
  }
  return [...ctx.legalEntityIds];
}

/** Tổng tiền toàn sổ (khoản thu không gắn đơn, tiền chưa phân bổ) chỉ dành cho phạm vi pháp nhân có quyền xem khoản thu. */
export function moneyWide(ctx: Pick<Ctx, "scope" | "has">): boolean {
  return ctx.scope === "legal_entity" && ctx.has("receipt.read");
}

export const SCOPE_LABEL: Record<string, string> = {
  legal_entity: "Toàn bộ đơn trong pháp nhân được giao",
  team: "Đơn của đội bạn phụ trách",
  handoff: "Đơn trong phạm vi bàn giao (đã xác nhận)",
  own: "Chỉ các đơn bạn phụ trách",
  none: "Không có quyền xem dữ liệu giao dịch"
};

/** Dấu phạm vi quyền: đổi vai trò, pháp nhân, đội hay phạm vi → dấu khác (AC35: tệp xuất tạo theo quyền cũ không tải được). */
export function scopeSignature(c: { roles: string[]; scope: string; legalEntityIds: string[]; teamIds: string[]; member: { id: string } }): string {
  return hashPayload({ m: c.member.id, r: [...c.roles].sort(), s: c.scope, le: [...c.legalEntityIds].sort(), t: [...c.teamIds].sort() });
}

export function roleLabel(role: string): string {
  return ROLES[role]?.label ?? role;
}

/** Ngày kinh doanh theo múi giờ doanh nghiệp. */
export function businessDate(clock: Clock, tz: string): string {
  return localParts(clock.now(), tz).date;
}

/** Ngày đầu tháng của một ngày YYYY-MM-DD. */
export function monthStart(d: string): string {
  return `${d.slice(0, 8)}01`;
}

/**
 * Ngữ cảnh của một thành viên cho job nền (không có request): đọc LẠI membership, vai trò, pháp nhân, đội ngay lúc chạy
 * (quyền bị thu hồi giữa chừng → job dùng quyền mới hoặc dừng). Trả null nếu thành viên không còn hoạt động.
 */
export async function memberCtx(deps: { db: Db; clock: Clock }, tenantId: string, memberId: string, traceId: string): Promise<Ctx | null> {
  const { db, clock } = deps;
  const tenant = (await db.system.query<{ id: string; name: string; short_name: string; timezone: string; is_demo: boolean; settings: TenantSettings; status: string }>("SELECT id, name, short_name, timezone, is_demo, settings, status FROM tenants WHERE id = $1", [tenantId])).rows[0];
  if (!tenant || tenant.status !== "active") return null;
  const tz = (tenant.settings?.business_timezone as string) || tenant.timezone;
  const today = localParts(clock.now(), tenant.timezone).date;
  const mem = (await db.tq<MembershipRow>(tenantId, "SELECT id, member_id, roles, kind, status, valid_from::text, valid_to::text FROM memberships WHERE member_id = $1 AND tenant_id = $2", [memberId, tenantId]))[0];
  if (!membershipActive(mem, today)) return null;
  const member = (await db.tq<any>(tenantId, "SELECT id, full_name, display_name, email, title, team_id, manager_id, timezone, avatar_color, legal_entity_ids, status FROM members WHERE id = $1", [memberId]))[0];
  if (!member || member.status !== "active") return null;
  const allLe = (await db.tq<{ id: string }>(tenantId, "SELECT id FROM legal_entities WHERE status = 'active' ORDER BY code")).map((r) => r.id);
  const legalEntityIds = member.legal_entity_ids?.length ? allLe.filter((x) => member.legal_entity_ids.includes(x)) : allLe;
  const led = (await db.tq<{ id: string }>(tenantId, "SELECT id FROM teams WHERE lead_member_id = $1", [memberId])).map((r) => r.id);
  const teamIds = [...new Set([...(member.team_id ? [member.team_id] : []), ...led])];
  const perms = permissionsForRoles(mem.roles);
  const ctx = {
    requestId: traceId,
    traceId,
    db,
    clock,
    tenant: { id: tenant.id, name: tenant.name, short_name: tenant.short_name, timezone: tenant.timezone, is_demo: tenant.is_demo, settings: tenant.settings ?? {} },
    member,
    roles: mem.roles,
    perms,
    scope: scopeForRoles(mem.roles),
    legalEntityIds,
    teamIds,
    isDemoTenant: tenant.is_demo,
    now: () => clock.now(),
    nowIso: () => clock.nowIso(),
    today: () => localParts(clock.now(), tz).date,
    q: (sql: string, params?: unknown[]) => db.tq(tenantId, sql, params),
    tx: <T>(fn: (q: Queryable) => Promise<T>) => db.tenantTx(tenantId, fn),
    has: (p: Permission) => perms.has(p),
    require: (...ps: Permission[]) => {
      for (const p of ps) if (!perms.has(p)) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: p } });
    },
    requireAny: (...ps: Permission[]) => {
      if (!ps.some((p) => perms.has(p))) throw new DomainError("SCOPE_DENIED");
    },
    requireStepUp: () => {
      throw new DomainError("STEP_UP_REQUIRED");
    },
    inLegalEntity: (le: string | null | undefined) => Boolean(le && legalEntityIds.includes(le)),
    audit: (q: Queryable, a: any) => writeAudit(q, { tenant_id: tenantId, actor_id: member.id, actor_name: member.full_name, actor_type: a.actor_type ?? "system", action: a.action, object_type: a.object_type, object_id: a.object_id, summary: a.summary, reason: a.reason ?? null, before: a.before, after: a.after, trace_id: traceId, at: clock.nowIso(), outcome: a.outcome }),
    outbox: (q: Queryable, e: any) => writeOutbox(q, { tenant_id: tenantId, aggregate_type: e.aggregate_type, aggregate_id: e.aggregate_id, aggregate_version: e.aggregate_version ?? 1, type: e.type, payload: e.payload, correlation_id: traceId, actor_ref: member.id, at: clock.nowIso() }),
    pendingEvents: [],
    emit: () => undefined,
    meta: () => ({ request_id: traceId, trace_id: traceId, mode: "demo", as_of: null, freshness: "unknown", completeness: "unknown", definition_version: null, warnings: [], scope: { tenant_id: tenantId, member_id: member.id, roles: mem.roles } }),
    setting: (k: string, fallback: unknown) => {
      const v = (tenant.settings ?? {})[k];
      return v === undefined || v === null ? fallback : v;
    }
  };
  return ctx as unknown as Ctx;
}

// ---------------------------------------------------------------- Bốn trục

/** Bốn trục + cổng bàn giao của các đơn (lib/axes.ts dùng chung), gọi ngoài ctx.tx. */
export async function orderAxesSafe(ctx: Ctx, orderIds: string[], asOf: string): Promise<Map<string, OrderAxes>> {
  if (!orderIds.length) return new Map();
  return ctx.tx((q) => loadOrderAxes(q, orderIds, asOf));
}
