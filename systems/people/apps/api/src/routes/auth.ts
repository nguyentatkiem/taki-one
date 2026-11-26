/**
 * Đăng nhập, chọn doanh nghiệp và pháp nhân, xác thực lại (step-up).
 * Bản demo đăng nhập bằng email minh hoạ (không mật khẩu, chỉ APP_MODE=demo); SSO/MFA thật cần nhà cung cấp được xác minh.
 * Cookie httpOnly ký HMAC; rate limit theo email; không tiết lộ tài khoản tồn tại; return_to chỉ nhận đường dẫn nội bộ.
 * Đổi pháp nhân: server luôn kiểm tra pháp nhân thuộc phạm vi membership; client tải lại trang để xoá cache dữ liệu cũ.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { DomainError, ROLES, permissionsForRoles, zLogin, zSelectEntity, zSelectTenant } from "@taki/contracts";
import { localParts, newId } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { DEMO_LOGINS } from "@taki/fixtures";
import { writeAudit } from "@taki/runtime";
import { SESSION_COOKIE, entityAllowed, membershipActive, signSession, type MembershipRow } from "../context";
import type { ServerDeps } from "../server";

export function safeReturnTo(v: string | undefined | null): string {
  if (!v || typeof v !== "string") return "/overview";
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /^\/(api|_next)\b/.test(v)) return "/overview";
  return v;
}

/** Mã xác thực lại dùng trong bản demo (hiển thị trên màn hình xác thực). Live: OTP/WebAuthn của nhà cung cấp. */
export const DEMO_STEP_UP_CODE = "246810";

/** Hàm dùng chung cho đăng nhập demo và cầu nối TAKI ONE SSO (cùng bảng sessions, cùng cookie, cùng audit). */
export function authHelpers(deps: ServerDeps) {
  const { db, clock, config } = deps;
  const roleLabel = (r: string) => ROLES[r]?.label ?? r;

  async function workspacesOf(userId: string) {
    const r = await db.userTx(userId, (q) => q.query<{ tenant_id: string; roles: string[]; status: string }>("SELECT tenant_id, roles, status FROM memberships WHERE user_id = $1 AND status = 'active'", [userId]));
    const tenants = r.rows.length ? (await db.system.query<{ id: string; name: string; is_demo: boolean; status: string }>("SELECT id, name, is_demo, status FROM tenants WHERE id = ANY($1)", [r.rows.map((x) => x.tenant_id)])).rows : [];
    return r.rows.map((m) => {
      const t = tenants.find((x) => x.id === m.tenant_id);
      return t && t.status === "active" ? { tenant_id: t.id, name: t.name, is_demo: t.is_demo, roles: m.roles.map(roleLabel) } : null;
    }).filter(Boolean) as { tenant_id: string; name: string; is_demo: boolean; roles: string[] }[];
  }

  async function membership(tenantId: string, userId: string): Promise<MembershipRow | null> {
    return (await db.tenantTx(tenantId, (q) => q.query<MembershipRow>("SELECT id, roles, legal_entity_ids, scope_mode, unit_ids, employment_id, field_denies, status, valid_from::text, valid_to::text FROM memberships WHERE user_id = $1", [userId]), { userId })).rows[0] ?? null;
  }

  async function entitiesOf(tenantId: string, m: MembershipRow) {
    const rows = await db.tq<{ id: string; name: string; short_name: string; payroll_enabled: boolean }>(tenantId, "SELECT id, name, short_name, payroll_enabled FROM legal_entities WHERE status = 'active' ORDER BY created_at, id");
    return rows.filter((e) => entityAllowed(m, e.id));
  }

  async function firstEntity(tenantId: string, userId: string): Promise<string | null> {
    const m = await membership(tenantId, userId);
    if (!m) return null;
    return (await entitiesOf(tenantId, m))[0]?.id ?? null;
  }

  type Ws = { tenant_id: string; name: string; is_demo: boolean; roles: string[] };
  /** Tạo phiên + cookie + audit. Một không gian thì gắn luôn, nhiều thì để trống cho người dùng chọn. */
  async function issueSession(req: FastifyRequest, reply: FastifyReply, user: { id: string; name: string }, ws: Ws[], auditSummary: string) {
    const sid = newId("ses");
    const tenantId = ws.length === 1 ? ws[0].tenant_id : null;
    const entityId = tenantId ? await firstEntity(tenantId, user.id) : null;
    await db.system.query("INSERT INTO sessions (id, user_id, tenant_id, legal_entity_id, created_at, last_seen_at, expires_at) VALUES ($1,$2,$3,$4,$5,$5,$6)", [sid, user.id, tenantId, entityId, clock.nowIso(), new Date(clock.now().getTime() + 12 * 3_600_000).toISOString()]);
    if (tenantId) await db.tenantTx(tenantId, (q) => writeAudit(q, { tenant_id: tenantId, actor_id: user.id, actor_name: user.name, action: "session.created", object_type: "session", object_id: sid, summary: auditSummary, trace_id: `trc_${req.id}`, at: clock.nowIso() }));
    reply.setCookie(SESSION_COOKIE, signSession(sid, config.sessionSecret), { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: 12 * 3600 });
    return { tenantId };
  }

  return { workspacesOf, membership, entitiesOf, firstEntity, issueSession };
}

export async function registerAuthRoutes(app: FastifyInstance, deps: ServerDeps) {
  const { db, clock, config } = deps;
  const { workspacesOf, membership, entitiesOf, firstEntity, issueSession } = authHelpers(deps);
  const roleLabel = (r: string) => ROLES[r]?.label ?? r;

  app.get("/api/v1/auth/demo-users", async () => ({ data: { mode: config.appMode, users: config.appMode === "demo" ? DEMO_LOGINS : [], sso: { enabled: false, reason: "Chưa cấu hình nhà cung cấp SSO; bật ở môi trường doanh nghiệp sau khi xác minh" }, step_up_demo_code: config.appMode === "demo" ? DEMO_STEP_UP_CODE : null } }));

  app.post("/api/v1/auth/session", async (req, reply) => {
    const body = zLogin.parse(req.body ?? {});
    const emailHash = sha256(body.email.toLowerCase());
    const since = new Date(clock.now().getTime() - 10 * 60_000).toISOString();
    const attempts = await db.system.query<{ n: string }>("SELECT count(*)::text AS n FROM login_attempts WHERE email_hash = $1 AND occurred_at > $2", [emailHash, since]);
    if (Number(attempts.rows[0].n) >= 10) throw new DomainError("RATE_LIMITED", "Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 10 phút.");
    const failed = () => db.system.query("INSERT INTO login_attempts (email_hash, ip, occurred_at) VALUES ($1, $2, $3)", [emailHash, req.ip, clock.nowIso()]);
    if (config.appMode !== "demo") {
      await failed();
      throw new DomainError("AUTH_REQUIRED", "Đăng nhập email chỉ có ở bản demo. Hãy dùng SSO của doanh nghiệp.");
    }
    const user = (await db.system.query<{ id: string; name: string; status: string; is_service: boolean }>("SELECT id, name, status, is_service FROM users WHERE lower(email) = lower($1)", [body.email])).rows[0];
    const ws = user && user.status === "active" && !user.is_service ? await workspacesOf(user.id) : [];
    if (!user || !ws.length) {
      await failed();
      throw new DomainError("AUTH_REQUIRED", "Không đăng nhập được. Kiểm tra lại email hoặc liên hệ quản trị doanh nghiệp.");
    }
    const { tenantId } = await issueSession(req, reply, user, ws, "Đăng nhập (demo)");
    return { data: { needs_workspace: !tenantId, workspaces: ws, return_to: safeReturnTo(body.return_to) } };
  });

  app.post("/api/v1/auth/logout", async (req, reply) => {
    const raw = req.cookies[SESSION_COOKIE];
    if (raw) await db.system.query("UPDATE sessions SET revoked_at = $2 WHERE id = $1", [raw.slice(0, raw.lastIndexOf(".")), clock.nowIso()]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { data: { ok: true } };
  });

  app.get("/api/v1/me/workspaces", async (req) => ({ data: await workspacesOf(req.sessionInfo.user_id) }));

  app.post("/api/v1/auth/select-tenant", async (req) => {
    const body = zSelectTenant.parse(req.body ?? {});
    const ws = await workspacesOf(req.sessionInfo.user_id);
    if (!ws.some((w) => w.tenant_id === body.tenant_id)) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền vào doanh nghiệp này");
    const entityId = await firstEntity(body.tenant_id, req.sessionInfo.user_id);
    await db.system.query("UPDATE sessions SET tenant_id = $2, legal_entity_id = $3, mfa_verified_at = NULL WHERE id = $1", [req.sessionInfo.id, body.tenant_id, entityId]);
    return { data: { tenant_id: body.tenant_id, legal_entity_id: entityId } };
  });

  app.post("/api/v1/auth/select-entity", async (req) => {
    const body = zSelectEntity.parse(req.body ?? {});
    const ctx = req.ctx;
    const m = await membership(ctx.tenant.id, ctx.user.id);
    if (!m || !entityAllowed(m, body.legal_entity_id)) throw new DomainError("NOT_FOUND");
    const e = (await ctx.q("SELECT id FROM legal_entities WHERE id = $1 AND status = 'active'", [body.legal_entity_id]))[0];
    if (!e) throw new DomainError("NOT_FOUND");
    await db.system.query("UPDATE sessions SET legal_entity_id = $2 WHERE id = $1", [ctx.session.id, body.legal_entity_id]);
    return { data: { legal_entity_id: body.legal_entity_id } };
  });

  /** Xác thực lại cho thao tác nhạy cảm (demo: mã cố định hiển thị trên màn hình; live: nhà cung cấp MFA). */
  app.post("/api/v1/auth/step-up", async (req) => {
    const body = z.strictObject({ code: z.string().trim().min(6).max(8) }).parse(req.body ?? {});
    const ctx = req.ctx;
    if (config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "MFA thật chưa được cấu hình nhà cung cấp");
    if (body.code !== DEMO_STEP_UP_CODE) {
      await ctx.tx((q) => ctx.audit(q, { action: "session.step_up_failed", object_type: "session", object_id: ctx.session.id, summary: "Xác thực lại thất bại", outcome: "denied" }));
      throw new DomainError("STEP_UP_REQUIRED", "Mã xác thực không đúng");
    }
    await db.system.query("UPDATE sessions SET mfa_verified_at = $2 WHERE id = $1", [ctx.session.id, clock.nowIso()]);
    await ctx.tx((q) => ctx.audit(q, { action: "session.step_up", object_type: "session", object_id: ctx.session.id, summary: "Xác thực lại thành công (demo)" }));
    return { data: { verified_at: clock.nowIso(), valid_minutes: 15 } };
  });

  app.get("/api/v1/me", async (req) => {
    const s = req.sessionInfo;
    const user = (await db.system.query("SELECT id, name, email, mfa_enabled FROM users WHERE id = $1", [s.user_id])).rows[0];
    const ws = await workspacesOf(s.user_id);
    let current = null;
    if (s.tenant_id) {
      const tenant = (await db.system.query<{ id: string; name: string; timezone: string; currency: string; is_demo: boolean; privacy_threshold: number }>("SELECT id, name, timezone, currency, is_demo, privacy_threshold FROM tenants WHERE id = $1", [s.tenant_id])).rows[0];
      const today = localParts(clock.now(), tenant.timezone).date;
      const m = await membership(s.tenant_id, s.user_id);
      if (membershipActive(m, today)) {
        const entities = await entitiesOf(s.tenant_id, m);
        const entity = entities.find((e) => e.id === s.legal_entity_id) ?? null;
        let self: { employment_id: string; employee_code: string; full_name: string } | null = null;
        if (m.employment_id) self = (await db.tq<{ employment_id: string; employee_code: string; full_name: string }>(s.tenant_id, "SELECT em.id AS employment_id, em.employee_code, p.full_name FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = $1", [m.employment_id]))[0] ?? null;
        current = {
          tenant,
          entity,
          entities,
          roles: m.roles,
          role_labels: m.roles.map(roleLabel),
          permissions: [...permissionsForRoles(m.roles)],
          scope: { mode: m.scope_mode, unit_ids: m.unit_ids, entity_ids: m.legal_entity_ids, field_denies: m.field_denies },
          self,
          step_up_valid_until: s.mfa_verified_at ? new Date(Date.parse(s.mfa_verified_at) + 15 * 60_000).toISOString() : null
        };
      }
    }
    return { data: { user, workspaces: ws, current, mode: config.appMode, now: clock.nowIso() } };
  });
}
