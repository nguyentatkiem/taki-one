/**
 * Đăng nhập, chọn doanh nghiệp và dự án. Bản demo đăng nhập bằng email minh hoạ (không mật khẩu, chỉ APP_MODE=demo).
 * Cookie httpOnly ký HMAC; rate limit theo email; không tiết lộ tài khoản tồn tại; return_to chỉ nhận đường dẫn nội bộ.
 * Đổi project xoá cache scope ở client (tải lại trang) và server luôn kiểm tra project thuộc phạm vi membership.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { DomainError, ROLES, permissionsForRoles, zLogin, zSelectProject, zSelectTenant } from "@taki/contracts";
import { newId } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { DEMO_LOGINS } from "@taki/fixtures";
import { writeAudit } from "@taki/runtime";
import { SESSION_COOKIE, projectAllowed, rolesFor, signSession, type MembershipRow } from "../context";
import type { ServerDeps } from "../server";

export function safeReturnTo(v: string | undefined | null): string {
  if (!v || typeof v !== "string") return "/overview";
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /^\/(api|_next)\b/.test(v)) return "/overview";
  return v;
}

/** Hàm dùng chung cho đăng nhập thường và cầu nối TAKI ONE SSO (cùng bảng sessions, cookie, audit). */
export function createAuthKit(deps: ServerDeps) {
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
    return (await db.tenantTx(tenantId, (q) => q.query<MembershipRow>("SELECT id, roles, project_ids, project_roles, status FROM memberships WHERE user_id = $1", [userId]), { userId })).rows[0] ?? null;
  }

  async function projectsOf(tenantId: string, m: MembershipRow) {
    const rows = await db.tq<{ id: string; name: string; industry: string; status: string }>(tenantId, "SELECT id, name, industry, status FROM projects WHERE status <> 'archived' ORDER BY created_at, id");
    return rows.filter((p) => projectAllowed(m, p.id)).map((p) => ({ ...p, roles: rolesFor(m, p.id).map(roleLabel) }));
  }

  async function firstProject(tenantId: string, userId: string): Promise<string | null> {
    const m = await membership(tenantId, userId);
    if (!m) return null;
    return (await projectsOf(tenantId, m))[0]?.id ?? null;
  }

  /** Tạo phiên + cookie + audit; chỉ một không gian thì gắn luôn, nhiều thì để trống cho app tự hỏi. */
  async function openSession(req: FastifyRequest, reply: FastifyReply, user: { id: string; name: string }, ws: { tenant_id: string }[], auditSummary: string) {
    const sid = newId("ses");
    const tenantId = ws.length === 1 ? ws[0].tenant_id : null;
    const projectId = tenantId ? await firstProject(tenantId, user.id) : null;
    await db.system.query("INSERT INTO sessions (id, user_id, tenant_id, project_id, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6)", [sid, user.id, tenantId, projectId, clock.nowIso(), new Date(clock.now().getTime() + 12 * 3_600_000).toISOString()]);
    if (tenantId) await db.tenantTx(tenantId, (q) => writeAudit(q, { tenant_id: tenantId, actor_id: user.id, actor_name: user.name, action: "session.created", object_type: "session", object_id: sid, summary: auditSummary, trace_id: `trc_${req.id}`, at: clock.nowIso() }));
    reply.setCookie(SESSION_COOKIE, signSession(sid, config.sessionSecret), { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: 12 * 3600 });
    return { tenantId };
  }

  return { workspacesOf, membership, projectsOf, firstProject, openSession };
}

export async function registerAuthRoutes(app: FastifyInstance, deps: ServerDeps) {
  const { db, clock, config } = deps;
  const { workspacesOf, membership, projectsOf, firstProject, openSession } = createAuthKit(deps);
  const roleLabel = (r: string) => ROLES[r]?.label ?? r;

  app.get("/api/v1/auth/demo-users", async () => ({ data: { mode: config.appMode, users: config.appMode === "demo" ? DEMO_LOGINS : [], sso: { enabled: false, reason: "Chưa cấu hình nhà cung cấp SSO; bật ở môi trường enterprise" } } }));

  app.post("/api/v1/auth/session", async (req, reply) => {
    const body = zLogin.parse(req.body ?? {});
    const emailHash = sha256(body.email.toLowerCase());
    const since = new Date(clock.now().getTime() - 10 * 60_000).toISOString();
    const attempts = await db.system.query<{ n: string }>("SELECT count(*)::text AS n FROM login_attempts WHERE email_hash = $1 AND occurred_at > $2", [emailHash, since]);
    if (Number(attempts.rows[0].n) >= 10) throw new DomainError("RATE_LIMITED", "Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 10 phút.");
    // Chỉ ghi nhận lần đăng nhập thất bại để giới hạn dò tài khoản (không chặn người dùng hợp lệ)
    const failed = () => db.system.query("INSERT INTO login_attempts (email_hash, ip, occurred_at) VALUES ($1, $2, $3)", [emailHash, req.ip, clock.nowIso()]);
    if (config.appMode !== "demo") {
      await failed();
      throw new DomainError("AUTH_REQUIRED", "Đăng nhập email chỉ có ở bản demo. Hãy dùng SSO của doanh nghiệp.");
    }
    const user = (await db.system.query<{ id: string; name: string; status: string }>("SELECT id, name, status FROM users WHERE lower(email) = lower($1)", [body.email])).rows[0];
    const ws = user && user.status === "active" && user.id !== "usr_ai_service" ? await workspacesOf(user.id) : [];
    if (!user || !ws.length) {
      await failed();
      throw new DomainError("AUTH_REQUIRED", "Không đăng nhập được. Kiểm tra lại email hoặc liên hệ quản trị doanh nghiệp.");
    }
    const { tenantId } = await openSession(req, reply, user, ws, "Đăng nhập (demo)");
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
    if (!ws.some((w) => w.tenant_id === body.tenant_id)) throw new DomainError("FORBIDDEN_SCOPE", "Bạn không có quyền vào doanh nghiệp này");
    const projectId = await firstProject(body.tenant_id, req.sessionInfo.user_id);
    await db.system.query("UPDATE sessions SET tenant_id = $2, project_id = $3 WHERE id = $1", [req.sessionInfo.id, body.tenant_id, projectId]);
    return { data: { tenant_id: body.tenant_id, project_id: projectId } };
  });

  app.post("/api/v1/auth/select-project", async (req) => {
    const body = zSelectProject.parse(req.body ?? {});
    const ctx = req.ctx;
    const m = await membership(ctx.tenant.id, ctx.user.id);
    if (!m || !projectAllowed(m, body.project_id)) throw new DomainError("NOT_FOUND");
    const p = (await ctx.q("SELECT id FROM projects WHERE id = $1 AND status <> 'archived'", [body.project_id]))[0];
    if (!p) throw new DomainError("NOT_FOUND");
    await db.system.query("UPDATE sessions SET project_id = $2 WHERE id = $1", [ctx.session.id, body.project_id]);
    return { data: { project_id: body.project_id } };
  });

  app.get("/api/v1/me", async (req) => {
    const s = req.sessionInfo;
    const user = (await db.system.query("SELECT id, name, email, mfa_enabled FROM users WHERE id = $1", [s.user_id])).rows[0];
    const ws = await workspacesOf(s.user_id);
    let current = null;
    if (s.tenant_id) {
      const tenant = (await db.system.query("SELECT id, name, timezone, currency, two_person_rule, is_demo FROM tenants WHERE id = $1", [s.tenant_id])).rows[0];
      const m = await membership(s.tenant_id, s.user_id);
      if (m && m.status === "active") {
        const projects = await projectsOf(s.tenant_id, m);
        const project = projects.find((p) => p.id === s.project_id) ?? null;
        const sites = project ? await db.tq(s.tenant_id, "SELECT id, domain, cms_type, default_locale, modules, status FROM sites WHERE project_id = $1 AND status <> 'archived' ORDER BY created_at, id", [project.id]) : [];
        const roles = rolesFor(m, project?.id ?? null);
        current = { tenant, project, projects, sites, roles, role_labels: roles.map(roleLabel), permissions: [...permissionsForRoles(roles)], project_scope: m.project_ids };
      }
    }
    return { data: { user, workspaces: ws, current, mode: config.appMode, now: clock.nowIso() } };
  });
}
