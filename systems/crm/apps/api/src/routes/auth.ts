/**
 * M01 Đăng nhập và chọn doanh nghiệp: email doanh nghiệp + mật khẩu (scrypt), MFA, chọn không gian khi thuộc nhiều doanh nghiệp,
 * phục hồi tài khoản, xác thực lại (step-up). Phiên có thời hạn; nghỉ việc/khoá thu hồi phiên ngay.
 * - Lỗi sai thông tin không tiết lộ tài khoản có tồn tại (cùng thông điệp, cùng mã).
 * - Giới hạn tốc độ theo email; cảnh báo đăng nhập bất thường khi bật chính sách.
 * - SSO: hiển thị theo cấu hình doanh nghiệp; bản demo chưa có nhà cung cấp được xác minh.
 * - return_to chỉ nhận đường dẫn nội bộ.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { DomainError, ROLES, permissionsForRoles, scopesForRoles, zLogin, zMfa, zSelectTenant } from "@taki/contracts";
import { localParts, newId } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import { DEMO_LOGINS, DEMO_MFA_CODE, DEMO_PASSWORD } from "@taki/fixtures";
import { writeAudit } from "@taki/runtime";
import { SESSION_COOKIE, loadMembership, membershipActive, signSession } from "../context";
import type { ServerDeps } from "../server";

export function safeReturnTo(v: string | undefined | null): string {
  if (!v || typeof v !== "string") return "/";
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /^\/(api|_next)\b/.test(v)) return "/";
  return v;
}

/** Mã xác thực của bản demo (MFA và xác thực lại). Live: OTP/WebAuthn của nhà cung cấp. */
export const DEMO_STEP_UP_CODE = DEMO_MFA_CODE;

export function verifyPassword(pw: string, stored: string | null): boolean {
  if (!stored) return false;
  const [algo, N, r, p, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !hash) return false;
  const h = scryptSync(pw, salt, 32, { N: Number(N), r: Number(r), p: Number(p) });
  const expected = Buffer.from(hash, "hex");
  return expected.length === h.length && timingSafeEqual(expected, h);
}

/** Kết quả scrypt theo hash đã lưu được nhớ đệm trong tiến trình để đăng nhập demo không tốn CPU lặp lại. */
const verifyCache = new Map<string, boolean>();
function verifyPasswordCached(pw: string, stored: string | null): boolean {
  if (!stored) return false;
  const k = `${sha256(pw)}:${stored}`;
  let v = verifyCache.get(k);
  if (v === undefined) {
    v = verifyPassword(pw, stored);
    if (verifyCache.size > 500) verifyCache.clear();
    verifyCache.set(k, v);
  }
  return v;
}

function deviceOf(req: FastifyRequest): { label: string; platform: string; ua: string } {
  const ua = String(req.headers["user-agent"] ?? "").slice(0, 300);
  const platform = /iphone|ipad/i.test(ua) ? "iOS" : /android/i.test(ua) ? "Android" : /mac os/i.test(ua) ? "macOS" : /windows/i.test(ua) ? "Windows" : /linux/i.test(ua) ? "Linux" : "Khác";
  const browser = /edg\//i.test(ua) ? "Edge" : /chrome\//i.test(ua) ? "Chrome" : /safari\//i.test(ua) ? "Safari" : /firefox\//i.test(ua) ? "Firefox" : "Trình duyệt";
  return { label: `${browser} · ${platform}`, platform, ua };
}

const AUTH_FAILED = "Email hoặc mật khẩu không đúng. Kiểm tra lại hoặc dùng Quên mật khẩu.";

export async function registerAuthRoutes(app: FastifyInstance, deps: ServerDeps) {
  const { db, clock, config } = deps;
  const roleLabel = (r: string) => ROLES[r]?.label ?? r;

  async function workspacesOf(userId: string) {
    const r = await db.userTx(userId, (q) => q.query<{ tenant_id: string; roles: string[]; status: string; kind: string; valid_from: string | null; valid_to: string | null; member_id: string }>("SELECT tenant_id, roles, status, kind, valid_from::text, valid_to::text, member_id FROM memberships WHERE user_id = $1 AND status = 'active'", [userId]));
    const tenants = r.rows.length ? (await db.system.query<{ id: string; name: string; short_name: string; is_demo: boolean; status: string; timezone: string; settings: any }>("SELECT id, name, short_name, is_demo, status, timezone, settings FROM tenants WHERE id = ANY($1)", [r.rows.map((x) => x.tenant_id)])).rows : [];
    return r.rows
      .map((m) => {
        const t = tenants.find((x) => x.id === m.tenant_id);
        if (!t || t.status !== "active") return null;
        const today = localParts(clock.now(), t.timezone).date;
        if (!membershipActive({ id: "", member_id: m.member_id, roles: m.roles, kind: m.kind as any, status: m.status, valid_from: m.valid_from, valid_to: m.valid_to }, today)) return null;
        return { tenant_id: t.id, name: t.name, short_name: t.short_name, is_demo: t.is_demo, kind: m.kind, roles: m.roles.map(roleLabel), mfa_required: Boolean(t.settings?.mfa_required) };
      })
      .filter(Boolean) as { tenant_id: string; name: string; short_name: string; is_demo: boolean; kind: string; roles: string[]; mfa_required: boolean }[];
  }

  async function createSession(req: FastifyRequest, reply: any, userId: string, userName: string, tenantId: string | null, remember: boolean, mfaVerified: boolean, sourceLabel?: string) {
    const sid = newId("ses");
    const dev = sourceLabel ? { ...deviceOf(req), label: sourceLabel } : deviceOf(req);
    const ttlHours = remember ? 24 * 14 : 12;
    await db.system.query("INSERT INTO sessions (id, user_id, tenant_id, mfa_verified_at, device_label, user_agent, ip, platform, remember, created_at, last_seen_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11)", [sid, userId, tenantId, mfaVerified ? clock.nowIso() : null, dev.label, dev.ua, req.ip, dev.platform, remember, clock.nowIso(), new Date(clock.now().getTime() + ttlHours * 3_600_000).toISOString()]);
    if (tenantId) {
      const m = await loadMembership(db, tenantId, userId);
      // Đăng nhập từ thiết bị/địa chỉ chưa từng dùng (khi doanh nghiệp bật chính sách): ghi cảnh báo cho quản trị, không chặn
      const t = (await db.system.query<{ settings: any }>("SELECT settings FROM tenants WHERE id = $1", [tenantId])).rows[0];
      if (t?.settings?.block_anomalous_login && m) {
        const seen = await db.system.query("SELECT 1 FROM sessions WHERE user_id = $1 AND id <> $2 AND (ip = $3 OR platform = $4) LIMIT 1", [userId, sid, req.ip, dev.platform]);
        const any = await db.system.query("SELECT 1 FROM sessions WHERE user_id = $1 AND id <> $2 LIMIT 1", [userId, sid]);
        if (!seen.rows.length && any.rows.length) {
          await db.tenantTx(tenantId, (q) => q.query("INSERT INTO ops_alerts (id, tenant_id, kind, severity, detail, object_type, object_id, status, created_at) VALUES ($1,$2,'anomalous_login','medium',$3,'member',$4,'open',$5)", [newId("opa"), tenantId, `Đăng nhập từ thiết bị hoặc địa chỉ mới (${dev.label})`, m.member_id, clock.nowIso()]));
        }
      }
      await db.tenantTx(tenantId, (q) => writeAudit(q, { tenant_id: tenantId, actor_id: m?.member_id ?? userId, actor_name: userName, action: "session.created", object_type: "session", object_id: sid, summary: `Đăng nhập (${dev.label})`, after: { device: dev.label, ip: req.ip }, trace_id: `trc_${req.id}`, at: clock.nowIso() }));
    }
    reply.setCookie(SESSION_COOKIE, signSession(sid, config.sessionSecret), { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: ttlHours * 3600 });
    return sid;
  }

  app.get("/api/v1/auth/demo-info", async () => ({
    data: {
      mode: config.appMode,
      users: config.appMode === "demo" ? DEMO_LOGINS : [],
      demo_password: config.appMode === "demo" ? DEMO_PASSWORD : null,
      mfa_demo_code: config.appMode === "demo" ? DEMO_MFA_CODE : null,
      sso: { enabled: false, provider: "Microsoft 365", reason: "Chưa cấu hình nhà cung cấp SSO cho doanh nghiệp; bật sau khi xác minh" }
    }
  }));

  /** Bước 1: email + mật khẩu. Tài khoản bật MFA (hoặc doanh nghiệp bắt buộc) → trả mfa_challenge, chưa cấp phiên. */
  app.post("/api/v1/auth/session", async (req, reply) => {
    const body = zLogin.parse(req.body ?? {});
    const emailHash = sha256(body.email.toLowerCase());
    const since = new Date(clock.now().getTime() - 10 * 60_000).toISOString();
    const attempts = await db.system.query<{ n: string }>("SELECT count(*)::text AS n FROM login_attempts WHERE email_hash = $1 AND occurred_at > $2", [emailHash, since]);
    if (Number(attempts.rows[0].n) >= 8) throw new DomainError("RATE_LIMITED", "Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 10 phút.");
    const failed = () => db.system.query("INSERT INTO login_attempts (email_hash, ip, occurred_at) VALUES ($1, $2, $3)", [emailHash, req.ip, clock.nowIso()]);
    const user = (await db.system.query<{ id: string; name: string; status: string; is_service: boolean; password_hash: string | null; mfa_enabled: boolean }>("SELECT id, name, status, is_service, password_hash, mfa_enabled FROM users WHERE lower(email) = lower($1)", [body.email])).rows[0];
    // Luôn kiểm tra mật khẩu (kể cả khi không có user) để thời gian phản hồi không lộ tài khoản tồn tại
    const ok = verifyPasswordCached(body.password, user?.password_hash ?? "scrypt$16384$8$1$taki-crm-demo$00");
    const ws = user && ok && user.status === "active" && !user.is_service ? await workspacesOf(user.id) : [];
    if (!user || !ok || !ws.length) {
      await failed();
      throw new DomainError("AUTH_REQUIRED", AUTH_FAILED);
    }
    const hinted = body.tenant_hint ? ws.find((w) => w.tenant_id === body.tenant_hint) : null;
    const tenantId = hinted ? hinted.tenant_id : ws.length === 1 ? ws[0].tenant_id : null;
    const needMfa = user.mfa_enabled || (tenantId ? ws.find((w) => w.tenant_id === tenantId)?.mfa_required : ws.some((w) => w.mfa_required));
    if (needMfa) {
      const ch = newId("mfa");
      await db.system.query("INSERT INTO mfa_challenges (id, user_id, tenant_id, remember, attempts, created_at, expires_at) VALUES ($1,$2,$3,$4,0,$5,$6)", [ch, user.id, tenantId, Boolean(body.remember), clock.nowIso(), new Date(clock.now().getTime() + 5 * 60_000).toISOString()]);
      return { data: { mfa_required: true, challenge_id: ch, workspaces: [], needs_workspace: false, return_to: safeReturnTo(body.return_to) } };
    }
    await createSession(req, reply, user.id, user.name, tenantId, Boolean(body.remember), false);
    return { data: { mfa_required: false, needs_workspace: !tenantId, workspaces: ws, return_to: safeReturnTo(body.return_to) } };
  });

  /** Bước 2 (khi cần): mã xác thực hai bước. */
  app.post("/api/v1/auth/mfa", async (req, reply) => {
    const body = z.strictObject({ challenge_id: z.string().min(4).max(80), code: z.string().trim().min(6).max(8) }).parse(req.body ?? {});
    const ch = (await db.system.query<{ id: string; user_id: string; tenant_id: string | null; remember: boolean; attempts: number; expires_at: Date; used_at: Date | null }>("SELECT id, user_id, tenant_id, remember, attempts, expires_at, used_at FROM mfa_challenges WHERE id = $1", [body.challenge_id])).rows[0];
    if (!ch || ch.used_at || new Date(ch.expires_at).getTime() <= clock.now().getTime() || ch.attempts >= 5) throw new DomainError("AUTH_REQUIRED", "Phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.");
    const valid = config.appMode === "demo" && body.code === DEMO_MFA_CODE;
    if (!valid) {
      await db.system.query("UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = $1", [ch.id]);
      throw new DomainError("MFA_REQUIRED", "Mã xác thực không đúng");
    }
    await db.system.query("UPDATE mfa_challenges SET used_at = $2 WHERE id = $1", [ch.id, clock.nowIso()]);
    const user = (await db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = $1", [ch.user_id])).rows[0];
    const ws = await workspacesOf(user.id);
    const tenantId = ch.tenant_id ?? (ws.length === 1 ? ws[0].tenant_id : null);
    await createSession(req, reply, user.id, user.name, tenantId, ch.remember, true);
    return { data: { mfa_required: false, needs_workspace: !tenantId, workspaces: ws } };
  });

  /** Phục hồi tài khoản: luôn cùng phản hồi (không lộ email tồn tại); bản demo không gửi email. */
  app.post("/api/v1/auth/recover", async (req) => {
    const body = z.object({ email: z.string().trim().email().max(200) }).parse(req.body ?? {});
    const emailHash = sha256(body.email.toLowerCase());
    const since = new Date(clock.now().getTime() - 60 * 60_000).toISOString();
    const n = Number((await db.system.query<{ n: string }>("SELECT count(*)::text AS n FROM password_resets WHERE email_hash = $1 AND created_at > $2", [emailHash, since])).rows[0].n);
    if (n < 3) {
      const user = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active'", [body.email])).rows[0];
      await db.system.query("INSERT INTO password_resets (id, user_id, email_hash, token_hash, created_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6)", [newId("rst"), user?.id ?? null, emailHash, sha256(newId("tok")), clock.nowIso(), new Date(clock.now().getTime() + 30 * 60_000).toISOString()]);
    }
    return { data: { ok: true, message: "Nếu email thuộc một tài khoản đang hoạt động, hướng dẫn đặt lại mật khẩu sẽ được gửi tới hộp thư đó trong ít phút." + (config.appMode === "demo" ? " (Bản demo không gửi email.)" : "") } };
  });

  app.post("/api/v1/auth/logout", async (req, reply) => {
    const raw = req.cookies[SESSION_COOKIE];
    if (raw) await db.system.query("UPDATE sessions SET revoked_at = $2, revoked_reason = 'logout' WHERE id = $1 AND revoked_at IS NULL", [raw.slice(0, raw.lastIndexOf(".")), clock.nowIso()]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { data: { ok: true } };
  });

  app.get("/api/v1/me/workspaces", async (req) => ({ data: await workspacesOf(req.sessionInfo.user_id) }));

  app.post("/api/v1/auth/select-tenant", async (req) => {
    const body = zSelectTenant.parse(req.body ?? {});
    const ws = await workspacesOf(req.sessionInfo.user_id);
    const w = ws.find((x) => x.tenant_id === body.tenant_id);
    if (!w) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền vào doanh nghiệp này");
    if (w.mfa_required && !req.sessionInfo.mfa_verified_at) throw new DomainError("MFA_REQUIRED", "Doanh nghiệp này yêu cầu xác thực hai bước. Đăng nhập lại để nhập mã.");
    await db.system.query("UPDATE sessions SET tenant_id = $2 WHERE id = $1", [req.sessionInfo.id, body.tenant_id]);
    return { data: { tenant_id: body.tenant_id } };
  });

  /** Xác thực lại cho thao tác nhạy cảm. */
  app.post("/api/v1/auth/step-up", async (req) => {
    const body = zMfa.parse(req.body ?? {});
    const ctx = req.ctx;
    if (config.appMode !== "demo") throw new DomainError("CAPABILITY_UNAVAILABLE", "MFA thật chưa được cấu hình nhà cung cấp");
    if (body.code !== DEMO_STEP_UP_CODE) {
      await ctx.tx((q) => ctx.audit(q, { action: "session.step_up_failed", object_type: "session", object_id: ctx.session.id, summary: "Xác thực lại thất bại", outcome: "denied" }));
      throw new DomainError("STEP_UP_REQUIRED", "Mã xác thực không đúng");
    }
    await db.system.query("UPDATE sessions SET mfa_verified_at = $2 WHERE id = $1", [ctx.session.id, clock.nowIso()]);
    await ctx.tx((q) => ctx.audit(q, { action: "session.step_up", object_type: "session", object_id: ctx.session.id, summary: "Xác thực lại thành công" }));
    return { data: { verified_at: clock.nowIso(), valid_minutes: 15 } };
  });

  app.get("/api/v1/me", async (req) => {
    const s = req.sessionInfo;
    const user = (await db.system.query("SELECT id, name, email, mfa_enabled FROM users WHERE id = $1", [s.user_id])).rows[0];
    const ws = await workspacesOf(s.user_id);
    let current = null;
    if (s.tenant_id) {
      const tenant = (await db.system.query<{ id: string; name: string; short_name: string; timezone: string; is_demo: boolean; settings: any }>("SELECT id, name, short_name, timezone, is_demo, settings FROM tenants WHERE id = $1", [s.tenant_id])).rows[0];
      const today = localParts(clock.now(), tenant.timezone).date;
      const m = await loadMembership(db, s.tenant_id, s.user_id);
      if (membershipActive(m, today)) {
        const member = (await db.tq(s.tenant_id, "SELECT m.id, m.full_name, m.display_name, m.email, m.title, m.team_id, t.name AS team_name, m.kind, m.status, m.timezone, m.avatar_color, m.avatar_url FROM members m LEFT JOIN teams t ON t.id = m.team_id WHERE m.id = $1", [m.member_id]))[0] ?? null;
        const ledTeams = (await db.tq<{ id: string }>(s.tenant_id, "SELECT id FROM teams WHERE lead_member_id = $1", [m.member_id])).map((r) => r.id);
        const sc = scopesForRoles(m.roles);
        current = {
          tenant: { id: tenant.id, name: tenant.name, short_name: tenant.short_name, timezone: tenant.timezone, is_demo: tenant.is_demo, settings: { default_currency: tenant.settings?.default_currency ?? "VND", import_max_mb: tenant.settings?.import_max_mb ?? 5 } },
          member,
          roles: m.roles,
          role_labels: m.roles.map(roleLabel),
          permissions: [...permissionsForRoles(m.roles)],
          scope: sc.primary,
          extra_scopes: sc.extra,
          led_team_ids: ledTeams,
          is_guest: m.kind === "guest",
          step_up_valid_until: s.mfa_verified_at ? new Date(Date.parse(s.mfa_verified_at) + 15 * 60_000).toISOString() : null
        };
      }
    }
    return { data: { user, workspaces: ws, current, mode: config.appMode, now: clock.nowIso(), session_id: s.id } };
  });
  /** Dùng chung cho cầu nối TAKI ONE (SSO tạo phiên đúng như đăng nhập mật khẩu). */
  return { workspacesOf, createSession };
}
