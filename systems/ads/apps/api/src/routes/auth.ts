/**
 * S21 Đăng nhập và chọn doanh nghiệp. Bản demo: đăng nhập bằng email người dùng minh hoạ (không mật khẩu),
 * cookie httpOnly ký HMAC, rate limit theo email, không tiết lộ tài khoản có tồn tại hay không,
 * return_to chỉ nhận đường dẫn nội bộ.
 */
import type { FastifyInstance } from "fastify";
import { DomainError, ROLES, permissionsForRoles, zLogin, zSelectTenant } from "@taki/contracts";
import { newId } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { DEMO_LOGINS } from "@taki/test-fixtures";
import { writeAudit } from "@taki/runtime";
import { SESSION_COOKIE, signSession } from "../context";
import type { ServerDeps } from "../server";

export function safeReturnTo(v: string | undefined | null): string {
  if (!v || typeof v !== "string") return "/overview";
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /^\/(api|_next)\b/.test(v)) return "/overview";
  return v;
}

export async function workspacesOfUser(db: ServerDeps["db"], userId: string) {
    const r = await db.userTx(userId, (q) =>
      q.query<{ tenant_id: string; roles: string[]; status: string }>("SELECT tenant_id, roles, status FROM memberships WHERE user_id = $1 AND status = 'active'", [userId])
    );
    const tenants = r.rows.length ? (await db.system.query<{ id: string; name: string; sector: string | null; is_demo: boolean; status: string }>("SELECT id, name, sector, is_demo, status FROM tenants WHERE id = ANY($1)", [r.rows.map((x) => x.tenant_id)])).rows : [];
    return r.rows
      .map((m) => {
        const t = tenants.find((x) => x.id === m.tenant_id);
        return t && t.status === "active" ? { tenant_id: t.id, name: t.name, sector: t.sector, is_demo: t.is_demo, roles: m.roles.map((x) => (ROLES as Record<string, { label: string }>)[x]?.label ?? x) } : null;
      })
      .filter(Boolean);
}

/** Tạo phiên đăng nhập (bảng sessions + audit + cookie). Dùng chung cho đăng nhập demo và SSO TAKI ONE. */
export async function issueSession(
  deps: ServerDeps,
  req: { id: unknown },
  reply: { setCookie: (name: string, value: string, opts: Record<string, unknown>) => unknown },
  user: { id: string; name: string },
  ws: { tenant_id: string }[],
  auditSummary: string
): Promise<string | null> {
  const { db, clock, config } = deps;
  const sid = newId("ses");
  const tenantId = ws.length === 1 ? ws[0]!.tenant_id : null;
  await db.system.query("INSERT INTO sessions (id, user_id, tenant_id, created_at, expires_at) VALUES ($1,$2,$3,$4,$5)", [sid, user.id, tenantId, clock.nowIso(), new Date(clock.now().getTime() + 12 * 3_600_000).toISOString()]);
  if (tenantId) await db.tenantTx(tenantId, (q) => writeAudit(q, { tenant_id: tenantId, actor: user.id, actor_name: user.name, action: "session.created", object_type: "session", object_id: sid, summary: auditSummary, correlation_id: `corr_${req.id}`, request_id: String(req.id), at: clock.nowIso() }));
  reply.setCookie(SESSION_COOKIE, signSession(sid, config.sessionSecret), { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: 12 * 3600 });
  return tenantId;
}

export async function registerAuthRoutes(app: FastifyInstance, deps: ServerDeps) {
  const { db, clock, config } = deps;
  const workspacesOf = (userId: string) => workspacesOfUser(db, userId);

  app.get("/api/v1/auth/demo-users", async () => ({ data: { mode: config.appMode, users: config.appMode === "demo" ? DEMO_LOGINS : [], sso: { enabled: false, reason: "Chưa cấu hình nhà cung cấp SSO trong bản demo" } } }));

  app.post("/api/v1/auth/session", async (req, reply) => {
    const body = zLogin.parse(req.body ?? {});
    const emailHash = sha256(body.email.toLowerCase());
    const since = new Date(clock.now().getTime() - 10 * 60_000).toISOString();
    const attempts = await db.system.query<{ n: string }>("SELECT count(*)::text AS n FROM login_attempts WHERE email_hash = $1 AND occurred_at > $2", [emailHash, since]);
    if (Number(attempts.rows[0].n) >= 10) throw new DomainError("RATE_LIMITED", "Đăng nhập quá nhiều lần. Vui lòng thử lại sau 10 phút.");
    await db.system.query("INSERT INTO login_attempts (email_hash, ip, occurred_at) VALUES ($1, $2, $3)", [emailHash, req.ip, clock.nowIso()]);
    if (config.appMode !== "demo") throw new DomainError("UNAUTHENTICATED", "Đăng nhập email chỉ có ở bản demo. Hãy dùng SSO của doanh nghiệp.");
    const user = (await db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE lower(email) = lower($1)", [body.email])).rows[0];
    const ws = user ? await workspacesOf(user.id) : [];
    if (!user || !ws.length) {
      // Thông điệp chung, không tiết lộ email có tồn tại hay không
      throw new DomainError("UNAUTHENTICATED", "Không đăng nhập được. Kiểm tra lại email hoặc liên hệ quản trị doanh nghiệp.");
    }
    const tenantId = await issueSession(deps, req, reply, user, ws as { tenant_id: string }[], "Đăng nhập (demo)");
    return { data: { needs_workspace: !tenantId, workspaces: ws, return_to: safeReturnTo(body.return_to) } };
  });

  app.post("/api/v1/auth/logout", async (req, reply) => {
    const raw = req.cookies[SESSION_COOKIE];
    if (raw) {
      const id = raw.slice(0, raw.lastIndexOf("."));
      await db.system.query("UPDATE sessions SET revoked_at = $2 WHERE id = $1", [id, clock.nowIso()]);
    }
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { data: { ok: true } };
  });

  app.get("/api/v1/me/workspaces", async (req) => ({ data: await workspacesOf(req.sessionInfo.user_id) }));

  app.post("/api/v1/auth/select-tenant", async (req) => {
    const body = zSelectTenant.parse(req.body ?? {});
    const ws = await workspacesOf(req.sessionInfo.user_id);
    if (!ws.some((w) => w!.tenant_id === body.tenant_id)) throw new DomainError("TENANT_FORBIDDEN", "Bạn không có quyền vào doanh nghiệp này");
    await db.system.query("UPDATE sessions SET tenant_id = $2 WHERE id = $1", [req.sessionInfo.id, body.tenant_id]);
    return { data: { tenant_id: body.tenant_id } };
  });

  app.get("/api/v1/me", async (req) => {
    const s = req.sessionInfo;
    const user = (await db.system.query("SELECT id, name, email, phone_masked FROM users WHERE id = $1", [s.user_id])).rows[0];
    const ws = await workspacesOf(s.user_id);
    let current = null;
    if (s.tenant_id) {
      const tenant = (await db.system.query("SELECT id, name, timezone, currency, four_eyes, is_demo, sector FROM tenants WHERE id = $1", [s.tenant_id])).rows[0];
      const mem = (await db.tenantTx(s.tenant_id, (q) => q.query<{ roles: string[]; scope_json: unknown; status: string }>("SELECT roles, scope_json, status FROM memberships WHERE user_id = $1", [s.user_id]), { userId: s.user_id })).rows[0];
      if (mem && mem.status === "active") {
        current = { tenant, roles: mem.roles, role_labels: mem.roles.map((r) => (ROLES as Record<string, { label: string }>)[r]?.label ?? r), permissions: [...permissionsForRoles(mem.roles)], scope: mem.scope_json };
      }
    }
    return { data: { user, workspaces: ws, current, mode: config.appMode, now: clock.nowIso() } };
  });
}
