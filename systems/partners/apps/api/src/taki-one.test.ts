/** Cầu nối TAKI ONE: SSO + summary (docs/BRIDGE_CONTRACT.md). */
import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestApp } from "./testkit";
import { NAV_CONFIG, ROLES, permissionsForRoles } from "@taki/contracts";
import { PORTAL_COOKIE, SESSION_COOKIE } from "./context";

const SECRET = "ab".repeat(40);
let t: TestApp;
let n = 0;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t.close());
afterEach(() => {
  process.env.TAKI_ONE_SECRET = SECRET;
});

function assertion(over: Record<string, unknown> = {}, opts: { secret?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, aud: "partners", email: "trung@taki.demo", iat: now, exp: now + 60, jti: `jti-${process.pid}-${++n}-${Math.random()}`, ...over };
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${p}.${createHmac("sha256", opts.secret ?? SECRET).update(p).digest("base64url")}`;
}
const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });
const bearer = () => `Bearer ${createHmac("sha256", SECRET).update("summary:partners").digest("hex")}`;

describe("TAKI ONE SSO", () => {
  it("assertion hợp lệ tạo phiên nhân viên dùng được với /api/v1/me", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await sso(assertion({ email: "TRUNG@taki.demo" }));
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.ok).toBe(true);
    expect(d.user.email).toBe("trung@taki.demo");
    expect(d.tenant_id).toBe("tn_taki");
    const c = r.cookies.find((x) => x.name === SESSION_COOKIE);
    expect(c).toBeTruthy();
    expect(r.cookies.find((x) => x.name === PORTAL_COOKIE)).toBeUndefined();
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `${SESSION_COOKIE}=${c!.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("trung@taki.demo");
    expect(me.json().data.current.tenant.id).toBe("tn_taki");
    const audit = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT summary FROM audit_events WHERE action = 'session.created' ORDER BY occurred_at DESC LIMIT 1"));
    expect(String((audit.rows[0] as any).summary)).toContain("TAKI ONE SSO");
  });

  it("từ chối chữ ký sai, aud sai, hết hạn, TTL quá dài, jti dùng lại, email lạ, tài khoản đối tác", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({}, { secret: "cd".repeat(40) }))).statusCode).toBe(401);
    expect((await sso(assertion({ aud: "crm" }))).statusCode).toBe(401);
    expect((await sso(assertion({ iat: now - 100, exp: now - 10 }))).statusCode).toBe(401);
    expect((await sso(assertion({ iat: now, exp: now + 500 }))).statusCode).toBe(401);
    expect((await sso(assertion({ v: 2 }))).statusCode).toBe(401);
    const once = assertion();
    expect((await sso(once)).statusCode).toBe(200);
    expect((await sso(once)).statusCode).toBe(401);
    const none = await sso(assertion({ email: "khong-co@taki.demo" }));
    expect(none.statusCode).toBe(403);
    expect(none.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
    const partner = await sso(assertion({ email: "minhan@doitac.demo" }));
    expect(partner.statusCode).toBe(403);
    expect(partner.cookies.length).toBe(0);
    expect((await t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: {} })).statusCode).toBe(401);
  });

  it("không có TAKI_ONE_SECRET hoặc quá ngắn: 404", async () => {
    const a = assertion();
    delete process.env.TAKI_ONE_SECRET;
    expect((await sso(a)).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } })).statusCode).toBe(404);
    process.env.TAKI_ONE_SECRET = "ngan";
    expect((await sso(a)).statusCode).toBe(404);
  });
});

describe("TAKI ONE summary", () => {
  it("sai token 401, đúng token trả đúng schema với số thật", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: "Bearer sai" } })).statusCode).toBe(401);
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "trung@taki.demo" } });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("partners");
    expect(b.tenantId).toBe("tn_taki");
    expect(typeof b.tenantName).toBe("string");
    expect(Number.isNaN(Date.parse(b.updatedAt))).toBe(false);
    expect(b.metrics.length).toBeGreaterThanOrEqual(4);
    expect(b.metrics.length).toBeLessThanOrEqual(8);
    const keys = b.metrics.map((m: any) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of b.metrics) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(m.label.length).toBeLessThanOrEqual(120);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(["VND", "count", "percent"]).toContain(m.unit);
    }
    const partners = await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>("SELECT count(*)::text AS n FROM partners WHERE status = 'active'"));
    expect(b.metrics.find((m: any) => m.key === "active_partners").value).toBe(Number(partners.rows[0].n));
    expect(b.metrics.find((m: any) => m.key === "active_partners").value).toBeGreaterThan(0);
    expect(b.links.length).toBeGreaterThanOrEqual(3);
    for (const l of b.links) expect(l.path.startsWith("/")).toBe(true);
  });

  it("X-Taki-One-Email chọn doanh nghiệp của người dùng", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "thanh@beta.demo" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().tenantId).toBe("tn_beta");
  });

  it("nav: đúng cấu trúc, path bắt đầu '/', khớp cấu hình menu web dùng chung", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "trung@taki.demo" } });
    const nav = r.json().nav;
    expect(Array.isArray(nav)).toBe(true);
    expect(nav.length).toBeGreaterThanOrEqual(1);
    let total = 0;
    for (const g of nav) {
      expect(typeof g.group).toBe("string");
      expect(g.group.length).toBeGreaterThan(0);
      for (const i of g.items) {
        total++;
        expect(i.label.length).toBeGreaterThan(0);
        expect(i.label.length).toBeLessThanOrEqual(60);
        expect(i.path.startsWith("/")).toBe(true);
      }
    }
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(60);
    expect(total).toBeLessThanOrEqual(NAV_CONFIG.length);
    // Không có email: trả đầy đủ, đúng số mục menu web.
    const full = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } });
    const items = full.json().nav.flatMap((g: any) => g.items);
    expect(items.map((i: any) => i.label)).toEqual(NAV_CONFIG.map((c) => c.label));
  });
});

describe("TAKI ONE summary · access (v1.3)", () => {
  it("owner (trung) có quyền thật theo vai trò; lananh không quản trị; không email thì không có access", async () => {
    const get = (email?: string) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), ...(email ? { "x-taki-one-email": email } : {}) } });
    const r = await get("trung@taki.demo");
    expect(r.statusCode).toBe(200);
    const a = r.json().access;
    const perms = permissionsForRoles(["owner"]);
    expect(a.account).toBe("trung@taki.demo");
    expect(a.roles).toEqual([{ key: "owner", label: ROLES.owner.label }]);
    expect(a.can).toEqual({
      read: perms.has("partner.read") || perms.has("ledger.read") || perms.has("dashboard.read"),
      create: perms.has("partner.manage") || perms.has("lead.create") || perms.has("link.manage") || perms.has("program.manage"),
      approve: perms.has("payout.approve") || perms.has("adjustment.approve") || perms.has("policy.approve") || perms.has("application.review") || perms.has("attribution.decide"),
      export: perms.has("partner.export"),
      admin: perms.has("admin.roles")
    });
    expect(a.can.read).toBe(true);
    expect(a.mfa).toBe(true);
    expect(a.adminPath).toBe("/admin/permissions");
    expect(a.sensitive.length).toBeLessThanOrEqual(6);
    const l = (await get("lananh@taki.demo")).json().access;
    expect(l.roles.map((x: { key: string }) => x.key)).toEqual(["channel_manager", "reconciler"]);
    expect(l.can.admin).toBe(permissionsForRoles(["channel_manager", "reconciler"]).has("admin.roles"));
    expect((await get()).json().access).toBeUndefined();
  });
});

describe("TAKI ONE approvals", () => {
  const apprBearer = () => `Bearer ${createHmac("sha256", SECRET).update("approvals:partners").digest("hex")}`;
  const get = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/approvals", headers });

  it("sai token 401; không có secret 404", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/approvals" })).statusCode).toBe(401);
    expect((await get({ authorization: "Bearer sai" })).statusCode).toBe(401);
    // token của summary không dùng được cho approvals
    expect((await get({ authorization: bearer() })).statusCode).toBe(401);
    delete process.env.TAKI_ONE_SECRET;
    expect((await get({ authorization: apprBearer() })).statusCode).toBe(404);
  });

  it("đúng schema, total khớp số đếm trong DB, path là trang thật", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await get({ authorization: apprBearer(), "x-taki-one-email": "trung@taki.demo" });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("partners");
    expect(b.tenantId).toBe("tn_taki");
    expect(b.items.length).toBeLessThanOrEqual(50);
    expect(b.total).toBeGreaterThanOrEqual(b.items.length);
    const cnt = async (sql: string) => Number((await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>(sql))).rows[0].n);
    const expectedTotal =
      (await cnt("SELECT count(*)::text AS n FROM approvals a WHERE a.state = 'pending' AND EXISTS (SELECT 1 FROM approval_policies p WHERE p.object_type = a.object_type AND p.approver_roles && ARRAY['owner'])")) +
      (await cnt("SELECT count(*)::text AS n FROM partner_applications WHERE state = 'submitted'")) +
      (await cnt("SELECT count(*)::text AS n FROM periods WHERE state = 'closing'")) +
      (await cnt("SELECT count(*)::text AS n FROM disputes WHERE state IN ('open','investigating')")) +
      (await cnt("SELECT count(*)::text AS n FROM risk_cases WHERE state IN ('open','investigating')"));
    expect(b.total).toBe(expectedTotal);
    expect(b.total).toBeGreaterThan(0); // demo: 1 khiếu nại đang điều tra + 1 hồ sơ rủi ro
    const ids = b.items.map((i: any) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let i = 0; i < b.items.length; i++) {
      const it = b.items[i];
      expect(typeof it.id).toBe("string");
      expect(it.title.length).toBeGreaterThan(0);
      expect(it.kind.length).toBeGreaterThan(0);
      expect(it.kind.length).toBeLessThanOrEqual(40);
      expect(it.amountVnd === null || Number.isInteger(it.amountVnd)).toBe(true);
      expect(["pending", "overdue"]).toContain(it.status);
      expect(["high", "medium", "low", null]).toContain(it.priority);
      expect(it.requester === null || typeof it.requester === "string").toBe(true);
      expect(Number.isNaN(Date.parse(it.createdAt))).toBe(false);
      expect(it.dueAt === null || !Number.isNaN(Date.parse(it.dueAt))).toBe(true);
      expect(it.path.startsWith("/")).toBe(true);
      if (i > 0) expect(Date.parse(b.items[i - 1].createdAt)).toBeGreaterThanOrEqual(Date.parse(it.createdAt));
    }
  });

  it("X-Taki-One-Email chọn tenant và lọc theo vai trò (hàng chờ duyệt chỉ gồm loại mà vai trò được duyệt)", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const beta = await get({ authorization: apprBearer(), "x-taki-one-email": "thanh@beta.demo" });
    expect(beta.statusCode).toBe(200);
    expect(beta.json().tenantId).toBe("tn_beta");
    const trung = (await get({ authorization: apprBearer(), "x-taki-one-email": "trung@taki.demo" })).json();
    const roles = (await t.db.tenantTx("tn_taki", (q) => q.query<{ roles: string[] }>("SELECT roles FROM memberships WHERE user_id = (SELECT id FROM users WHERE email = 'trung@taki.demo')"))).rows[0].roles;
    const allowed = (await t.db.tenantTx("tn_taki", (q) => q.query<{ title: string }>("SELECT a.title FROM approvals a WHERE a.state = 'pending' AND EXISTS (SELECT 1 FROM approval_policies p WHERE p.object_type = a.object_type AND p.approver_roles && $1::text[])", [roles]))).rows.map((r) => r.title);
    const approvalKinds = ["Chi trả hoa hồng", "Tài khoản nhận tiền", "Điều chỉnh hoa hồng", "Chính sách hoa hồng"];
    expect(trung.items.filter((i: any) => approvalKinds.includes(i.kind)).every((i: any) => allowed.includes(i.title))).toBe(true);
  });
});
