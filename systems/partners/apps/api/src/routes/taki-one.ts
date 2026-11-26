/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): đăng nhập một lần + số liệu tóm tắt.
 * Chỉ bật khi có TAKI_ONE_SECRET (≥ 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404 như chưa tồn tại.
 * SSO chỉ cấp phiên NHÂN VIÊN (cookie taki_pos_sid); không bao giờ cấp phiên cổng đối tác.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { localParts } from "@taki/domain";
import { navForShell, permissionsForRoles, type Permission } from "@taki/contracts";
import { loadMembership, membershipActive } from "../context";
import type { ServerDeps } from "../server";
import type { AuthHelpers } from "./auth";

const MODULE_ID = "partners";
const MAX_TTL = 120;

function secretOf(): string | null {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
}

function eq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const usedJti = new Map<string, number>();
const hits = new Map<string, { n: number; reset: number }>();

function rateLimited(ip: string, nowMs: number): boolean {
  const h = hits.get(ip);
  if (!h || h.reset <= nowMs) {
    if (hits.size > 2000) hits.clear();
    hits.set(ip, { n: 1, reset: nowMs + 60_000 });
    return false;
  }
  h.n++;
  return h.n > 30;
}

function notFound(reply: FastifyReply) {
  return reply.status(404).send({ error: "NOT_FOUND" });
}

export async function registerTakiOneRoutes(app: FastifyInstance, deps: ServerDeps, auth: AuthHelpers) {
  const { db, clock } = deps;

  app.post("/api/taki/v1/sso", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    if (rateLimited(req.ip, Date.now())) return reply.status(429).send({ error: "RATE_LIMITED" });
    const bad = () => reply.status(401).send({ error: "SSO_INVALID" });
    const assertion = (req.body as { assertion?: unknown } | null)?.assertion;
    if (typeof assertion !== "string" || assertion.length > 2000) return bad();
    const parts = assertion.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return bad();
    const [p, s] = parts;
    if (!eq(createHmac("sha256", secret).update(p).digest("base64url"), s)) return bad();
    let pl: { v?: unknown; aud?: unknown; email?: unknown; iat?: unknown; exp?: unknown; jti?: unknown };
    try {
      pl = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    } catch {
      return bad();
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (!pl || pl.v !== 1 || pl.aud !== MODULE_ID || typeof pl.email !== "string" || typeof pl.jti !== "string" || !pl.jti) return bad();
    if (typeof pl.iat !== "number" || typeof pl.exp !== "number" || !(pl.exp > nowSec) || pl.exp - pl.iat > MAX_TTL) return bad();
    for (const [k, exp] of usedJti) if (exp <= nowSec) usedJti.delete(k);
    if (usedJti.has(pl.jti)) return bad();
    usedJti.set(pl.jti, pl.exp);

    const user = (await db.system.query<{ id: string; name: string; email: string; status: string; is_service: boolean }>("SELECT id, name, email, status, is_service FROM users WHERE lower(email) = lower($1)", [pl.email])).rows[0];
    const ws = user && user.status === "active" && !user.is_service ? await auth.workspacesOf(user.id, "employee") : [];
    if (!user || !ws.length) return reply.status(403).send({ error: "SSO_USER_NOT_FOUND" });
    const tenantId = ws.length === 1 ? ws[0].tenant_id : null;
    await auth.createSession(req, reply, user.id, user.name, tenantId, false, false, "staff", "TAKI ONE SSO");
    return { data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: tenantId } };
  });

  app.get("/api/taki/v1/summary", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    const m = /^Bearer\s+(\S+)$/.exec(String(req.headers.authorization ?? ""));
    const expected = createHmac("sha256", secret).update(`summary:${MODULE_ID}`).digest("hex");
    if (!m || !eq(m[1], expected)) return reply.status(401).send({ error: "UNAUTHORIZED" });

    const emailHdr = req.headers["x-taki-one-email"];
    const email = typeof emailHdr === "string" ? emailHdr.trim() : "";
    let tenantId: string | null = null;
    let userId: string | null = null;
    if (email) {
      const u = (await db.system.query<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1) AND status = 'active' AND NOT is_service", [email])).rows[0];
      if (u) userId = u.id;
      if (u) tenantId = (await auth.workspacesOf(u.id, "employee")).map((w) => w.tenant_id).sort()[0] ?? null;
    }
    const tenant = (await db.system.query<{ id: string; name: string; timezone: string }>("SELECT id, name, timezone FROM tenants WHERE status = 'active' AND ($1::text IS NULL OR id = $1) ORDER BY id LIMIT 1", [tenantId])).rows[0];
    if (!tenant) return reply.status(404).send({ error: "NO_TENANT" });

    // Menu trái: dùng chung cấu hình với web (@taki/contracts nav.ts). Lọc theo quyền của tài khoản trong X-Taki-One-Email
    // bằng chính permissionsForRoles như /api/v1/me; không xác định được thì trả đầy đủ (web vẫn chặn khi mở trang).
    let can: ((p: Permission) => boolean) | undefined;
    if (userId) {
      const m = await loadMembership(db, tenant.id, userId);
      if (m && m.kind === "employee" && membershipActive(m, localParts(clock.now(), tenant.timezone).date)) {
        const perms = permissionsForRoles(m.roles);
        can = (p) => perms.has(p);
      }
    }
    const nav = navForShell(can);

    const num = (v: unknown) => Number(v ?? 0) || 0;
    const one = async (sql: string, params: unknown[] = []) => num((await db.tq<{ n: string }>(tenant.id, sql, params))[0]?.n);
    const today = localParts(clock.now(), tenant.timezone).date;
    const monthStart = `${today.slice(0, 7)}-01`;
    const bal = (await db.tq<{ holding: string; available: string; paid: string }>(tenant.id, "SELECT coalesce(sum(holding_minor),0)::text AS holding, coalesce(sum(available_minor),0)::text AS available, coalesce(sum(paid_minor),0)::text AS paid FROM partner_balances WHERE currency = 'VND'"))[0];
    const metrics = [
      { key: "active_partners", label: "Đối tác đang hoạt động", value: await one("SELECT count(*)::text AS n FROM partners WHERE status = 'active'"), unit: "count" },
      { key: "referrals_this_month", label: "Lead giới thiệu trong tháng", value: await one("SELECT count(*)::text AS n FROM referrals WHERE received_at >= $1::date", [monthStart]), unit: "count" },
      { key: "referrals_needs_review", label: "Lead giới thiệu cần xem xét", value: await one("SELECT count(*)::text AS n FROM referrals WHERE state = 'needs_review'"), unit: "count" },
      { key: "commission_holding_vnd", label: "Hoa hồng đang giữ (chờ đủ điều kiện)", value: num(bal?.holding), unit: "VND" },
      { key: "commission_available_vnd", label: "Hoa hồng khả dụng chờ chi", value: num(bal?.available), unit: "VND" },
      { key: "commission_paid_vnd", label: "Hoa hồng đã chi", value: num(bal?.paid), unit: "VND" },
      { key: "open_disputes", label: "Khiếu nại đang mở", value: await one("SELECT count(*)::text AS n FROM disputes WHERE state IN ('open','investigating')"), unit: "count" },
      { key: "open_risk_cases", label: "Hồ sơ rủi ro đang mở", value: await one("SELECT count(*)::text AS n FROM risk_cases WHERE state IN ('open','investigating')"), unit: "count" }
    ];
    return {
      schemaVersion: "1.0",
      moduleId: MODULE_ID,
      tenantId: tenant.id,
      tenantName: tenant.name,
      updatedAt: clock.nowIso(),
      metrics,
      nav,
      links: [
        { label: "Tổng quan", path: "/dashboard" },
        { label: "Đối tác", path: "/partners" },
        { label: "Lead giới thiệu", path: "/leads" },
        { label: "Sổ hoa hồng", path: "/ledger" },
        { label: "Bảng kê", path: "/statements" },
        { label: "Chi trả", path: "/payouts" },
        { label: "Khiếu nại", path: "/disputes" },
        { label: "Rủi ro", path: "/risk" }
      ]
    };
  });
}
