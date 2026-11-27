/**
 * Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md v1): đăng nhập một lần + số liệu tóm tắt.
 * Chỉ bật khi có TAKI_ONE_SECRET (≥ 32 ký tự); không có thì mọi route /api/taki/v1/* trả 404 như chưa tồn tại.
 * SSO chỉ cấp phiên NHÂN VIÊN (cookie taki_pos_sid); không bao giờ cấp phiên cổng đối tác.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { localParts } from "@taki/domain";
import { navForShell, permissionsForRoles, ROLES, type Permission } from "@taki/contracts";
import { loadMembership, membershipActive } from "../context";
import type { ServerDeps } from "../server";
import type { AuthHelpers } from "./auth";
import { registerTakiOneLinkRoutes } from "./taki-one-link";

const MODULE_ID = "partners";

/**
 * Mục 6 hợp đồng (v1.3): quyền thật của tài khoản SSO, suy từ permissionsForRoles (cùng nguồn với kiểm quyền API).
 * Ánh xạ: read = partner.read | ledger.read | dashboard.read; create = partner.manage | lead.create | link.manage | program.manage;
 * approve = payout.approve | adjustment.approve | policy.approve | application.review | attribution.decide;
 * export = partner.export; admin = admin.roles.
 */
export function accessOf(account: string, roles: string[], perms: Set<Permission>, mfa: boolean) {
  const any = (...ps: Permission[]) => ps.some((p) => perms.has(p));
  const sensitive: string[] = [];
  if (perms.has("partner.read")) sensitive.push("Hồ sơ đối tác");
  if (perms.has("order.read")) sensitive.push("Khách và đơn được gán");
  if (any("commission.read", "ledger.read")) sensitive.push("Hoa hồng đối tác");
  if (perms.has("payout_profile.read_masked")) sensitive.push("Tài khoản nhận tiền (đã che)");
  if (perms.has("risk.read")) sensitive.push("Hồ sơ rủi ro");
  if (perms.has("audit.read")) sensitive.push("Nhật ký kiểm toán");
  return {
    account,
    roles: [...new Set(roles)].map((key) => ({ key, label: ROLES[key]?.label ?? key })),
    can: {
      read: any("partner.read", "ledger.read", "dashboard.read"),
      create: any("partner.manage", "lead.create", "link.manage", "program.manage"),
      approve: any("payout.approve", "adjustment.approve", "policy.approve", "application.review", "attribution.decide"),
      export: perms.has("partner.export"),
      admin: perms.has("admin.roles")
    },
    mfa,
    sensitive: sensitive.slice(0, 6),
    adminPath: "/admin/permissions"
  };
}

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
    let access: ReturnType<typeof accessOf> | undefined;
    if (userId) {
      const m = await loadMembership(db, tenant.id, userId);
      if (m && m.kind === "employee" && membershipActive(m, localParts(clock.now(), tenant.timezone).date)) {
        const perms = permissionsForRoles(m.roles);
        can = (p) => perms.has(p);
        const u = (await db.system.query<{ email: string; mfa_enabled: boolean }>("SELECT email, mfa_enabled FROM users WHERE id = $1", [userId])).rows[0];
        access = accessOf(u?.email ?? email, m.roles, perms, Boolean(u?.mfa_enabled));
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
      ...(access ? { access } : {}),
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

  /**
   * Yêu cầu chờ duyệt (BRIDGE_CONTRACT mục 5, chỉ đọc). Nguồn thật theo tenant:
   *  - approvals pending: lệnh chi, tài khoản nhận tiền, điều chỉnh hoa hồng, chính sách hoa hồng (lọc theo approver_roles của vai trò người xem);
   *  - hồ sơ đối tác đã nộp (application.review), kỳ đối soát đang chốt (period.manage), khiếu nại mở (dispute.read), hồ sơ rủi ro mở (risk.read).
   * Không có email hoặc không xác định được quyền: trả hàng chờ của cả tenant (như summary).
   */
  app.get("/api/taki/v1/approvals", async (req, reply) => {
    const secret = secretOf();
    if (!secret) return notFound(reply);
    const m = /^Bearer\s+(\S+)$/.exec(String(req.headers.authorization ?? ""));
    const expected = createHmac("sha256", secret).update(`approvals:${MODULE_ID}`).digest("hex");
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

    let roles: string[] | null = null;
    let perms: Set<Permission> | null = null;
    if (userId) {
      const mem = await loadMembership(db, tenant.id, userId);
      if (mem && mem.kind === "employee" && membershipActive(mem, localParts(clock.now(), tenant.timezone).date)) {
        roles = mem.roles;
        perms = permissionsForRoles(mem.roles);
      }
    }
    const can = (p: Permission) => !perms || perms.has(p);
    const nowMs = clock.now().getTime();

    type Item = { id: string; title: string; kind: string; amountVnd: number | null; status: "pending" | "overdue"; priority: "high" | "medium" | "low" | null; requester: string | null; createdAt: string; dueAt: string | null; path: string };
    type Row = { id: string; title: string; amount: string | null; requester: string | null; created_at: Date | string; due_at: Date | string | null; ref: string; n: string };
    const iso = (v: Date | string | null): string | null => (v == null ? null : new Date(v).toISOString());
    const amountOf = (v: string | null): number | null => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
    const limit = 50;
    const items: Item[] = [];
    let total = 0;
    const take = async (
      sql: string,
      params: unknown[],
      shape: (r: Row) => Pick<Item, "title" | "kind" | "priority" | "path">
    ) => {
      // sql trả: id, title, amount, requester, created_at, due_at, ref + n (tổng) qua count(*) over ()
      const rows = await db.tq<Row>(tenant.id, sql, params);
      total += Number(rows[0]?.n ?? 0);
      for (const r of rows) {
        const sh = shape(r);
        const due = iso(r.due_at);
        items.push({ id: r.id, title: sh.title, kind: sh.kind, amountVnd: amountOf(r.amount), status: due && Date.parse(due) < nowMs ? "overdue" : "pending", priority: sh.priority, requester: r.requester, createdAt: iso(r.created_at)!, dueAt: due, path: sh.path });
      }
    };

    // 1) Phê duyệt maker/checker. Người xem phải thuộc approver_roles của loại đó.
    if (!roles || roles.length) {
      const apprPath = (type: string, objectId: string) => (type === "payout_batch" ? `/payouts/${objectId}/review` : type === "payout_profile" ? "/payouts/profiles" : type === "adjustment" ? `/disputes?adjustment=${objectId}` : type === "policy_version" ? `/policies/${objectId}` : "/periods");
      const kindOf: Record<string, string> = { payout_batch: "Chi trả hoa hồng", payout_profile: "Tài khoản nhận tiền", adjustment: "Điều chỉnh hoa hồng", policy_version: "Chính sách hoa hồng" };
      await take(
        `SELECT a.id, a.title, a.object_type AS ref,
                CASE a.object_type WHEN 'payout_batch' THEN (SELECT b.net_minor::text FROM payout_batches b WHERE b.id = a.object_id)
                                   WHEN 'adjustment' THEN (SELECT abs(j.amount_minor)::text FROM adjustments j WHERE j.id = a.object_id) END AS amount,
                (SELECT m.display_name FROM members m WHERE m.id = a.maker_member_id) AS requester,
                a.created_at, NULL::timestamptz AS due_at, count(*) OVER ()::text AS n, a.object_id, a.code
           FROM approvals a
          WHERE a.state = 'pending'
            AND ($1::text[] IS NULL OR EXISTS (SELECT 1 FROM approval_policies p WHERE p.object_type = a.object_type AND p.approver_roles && $1::text[]))
          ORDER BY a.created_at DESC LIMIT ${limit}`,
        [roles],
        (r) => {
          const x = r as Row & { object_id: string };
          return { title: r.title, kind: kindOf[r.ref] ?? "Phê duyệt", priority: r.ref === "payout_batch" || r.ref === "payout_profile" ? "high" : "medium", path: apprPath(r.ref, x.object_id) };
        }
      );
    }
    // 2) Hồ sơ đối tác chờ duyệt
    if (can("application.review"))
      await take(
        `SELECT a.id, a.applicant_name AS title, a.code AS ref, NULL::text AS amount, (SELECT m.display_name FROM members m WHERE m.id = a.author_member_id) AS requester,
                a.updated_at AS created_at, NULL::timestamptz AS due_at, count(*) OVER ()::text AS n
           FROM partner_applications a WHERE a.state = 'submitted' ORDER BY a.updated_at DESC LIMIT ${limit}`,
        [],
        (r) => ({ title: `Duyệt hồ sơ đối tác ${r.title}`, kind: "Hồ sơ đối tác", priority: "medium", path: `/applications/${r.ref}` })
      );
    // 3) Kỳ đối soát đang chốt
    if (can("period.manage"))
      await take(
        `SELECT p.id, p.code AS title, p.code AS ref, NULL::text AS amount, NULL::text AS requester, p.cut_off AS created_at, NULL::timestamptz AS due_at, count(*) OVER ()::text AS n
           FROM periods p WHERE p.state = 'closing' ORDER BY p.cut_off DESC LIMIT ${limit}`,
        [],
        (r) => ({ title: `Chốt kỳ đối soát ${r.title}`, kind: "Kỳ đối soát", priority: "high", path: `/periods/${r.ref}` })
      );
    // 4) Khiếu nại cần quyết
    if (can("dispute.read"))
      await take(
        `SELECT d.id, d.code AS title, d.code AS ref, d.hold_minor::text AS amount, NULL::text AS requester, d.created_at, d.due_at, count(*) OVER ()::text AS n
           FROM disputes d WHERE d.state IN ('open','investigating') ORDER BY d.created_at DESC LIMIT ${limit}`,
        [],
        (r) => ({ title: `Quyết khiếu nại ${r.title}`, kind: "Khiếu nại", priority: r.amount ? "high" : "medium", path: `/disputes/${r.ref}` })
      );
    // 5) Hồ sơ rủi ro cần quyết
    if (can("risk.read"))
      await take(
        `SELECT r.id, r.code AS title, r.code AS ref, r.hold_minor::text AS amount, NULL::text AS requester, r.created_at, r.review_due_at AS due_at, count(*) OVER ()::text AS n
           FROM risk_cases r WHERE r.state IN ('open','investigating') ORDER BY r.created_at DESC LIMIT ${limit}`,
        [],
        (r) => ({ title: `Quyết hồ sơ rủi ro ${r.title}`, kind: "Rủi ro", priority: "medium", path: `/risk/${r.ref}` })
      );

    items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1));
    return { schemaVersion: "1.0", moduleId: MODULE_ID, tenantId: tenant.id, total, items: items.slice(0, limit) };
  });

  // v1.6–v1.7: tìm kiếm xuyên hệ, sự kiện liên thông (taki-one-link.ts)
  await registerTakiOneLinkRoutes(app, deps);
}
