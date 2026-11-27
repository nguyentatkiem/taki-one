/** Test cầu nối TAKI ONE: SSO + summary (docs/BRIDGE_CONTRACT.md). */
import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestApp } from "./testkit";
import { SESSION_COOKIE } from "./context";
import { NAV_GROUPS } from "@taki/contracts";

const SECRET = "a".repeat(64);
let t: TestApp;
let n = 0;

beforeAll(async () => { t = await createTestApp(); });
afterAll(async () => { delete process.env.TAKI_ONE_SECRET; await t.close(); });
afterEach(() => { process.env.TAKI_ONE_SECRET = SECRET; });

function assertion(over: Record<string, unknown> = {}, secret = SECRET, aud = "seo") {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, aud, email: "lan@example.com", iat: now, exp: now + 60, jti: `jti-${++n}-${Math.random()}`, ...over };
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${p}.${createHmac("sha256", secret).update(p).digest("base64url")}`;
}
const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });
const token = () => createHmac("sha256", SECRET).update("summary:seo").digest("hex");
const summary = (headers: Record<string, string> = {}) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: `Bearer ${token()}`, ...headers } });

describe("TAKI ONE SSO", () => {
  it("hợp lệ: tạo phiên, cookie gọi được /api/v1/me", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await sso(assertion());
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.data.ok).toBe(true);
    expect(body.data.user.email).toBe("lan@example.com");
    expect(body.data.tenant_id).toBe("tn_taki");
    const c = r.cookies.find((x) => x.name === SESSION_COOKIE)!;
    expect(c.httpOnly).toBe(true);
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `${SESSION_COOKIE}=${c.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("lan@example.com");
    expect(me.json().data.current.tenant.id).toBe("tn_taki");
  });
  it("email không phân biệt hoa thường; nhiều doanh nghiệp thì để trống tenant", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await sso(assertion({ email: "BAO@Example.com" }));
    expect(r.statusCode).toBe(200);
    expect(r.json().data.tenant_id).toBeNull();
  });
  it("từ chối chữ ký sai, sai aud, hết hạn, sống quá 120 giây, jti dùng lại, email lạ, tài khoản dịch vụ", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    expect((await sso(assertion({}, "b".repeat(64)))).statusCode).toBe(401);
    expect((await sso(assertion({}, SECRET, "crm"))).statusCode).toBe(401);
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
    expect((await sso(assertion({ exp: now + 500 }))).statusCode).toBe(401);
    expect((await sso(assertion({ v: 2 }))).statusCode).toBe(401);
    const a = assertion();
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
    const u = await sso(assertion({ email: "khong-co@example.com" }));
    expect(u.statusCode).toBe(403);
    expect(u.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
    expect((await sso(assertion({ email: "ai-service@internal.invalid" }))).statusCode).toBe(403);
    expect((await sso("rac")).statusCode).toBe(401);
  });
  it("không có TAKI_ONE_SECRET: 404 cả hai route", async () => {
    delete process.env.TAKI_ONE_SECRET;
    expect((await sso(assertion())).statusCode).toBe(404);
    expect((await summary()).statusCode).toBe(404);
    process.env.TAKI_ONE_SECRET = "ngan";
    expect((await summary()).statusCode).toBe(404);
  });
});

describe("TAKI ONE summary", () => {
  it("sai hoặc thiếu token: 401", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: "Bearer xxx" } })).statusCode).toBe(401);
  });
  it("đúng token: trả đúng schema, số thật khớp database", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await summary({ "x-taki-one-email": "lan@example.com" });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("seo");
    expect(b.tenantId).toBe("tn_taki");
    expect(typeof b.tenantName).toBe("string");
    expect(Number.isNaN(Date.parse(b.updatedAt))).toBe(false);
    expect(b.metrics.length).toBeGreaterThanOrEqual(4);
    expect(b.metrics.length).toBeLessThanOrEqual(8);
    const keys = new Set<string>();
    for (const m of b.metrics) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(keys.has(m.key)).toBe(false);
      keys.add(m.key);
      expect(m.label.length).toBeLessThanOrEqual(120);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(["VND", "count", "percent"]).toContain(m.unit);
    }
    expect(b.links.length).toBeGreaterThanOrEqual(3);
    for (const l of b.links) expect(l.path.startsWith("/")).toBe(true);
    const kw = Number((await t.db.tq("tn_taki", "SELECT count(*) AS n FROM keywords WHERE status = 'active'"))[0].n);
    expect(b.metrics.find((m: any) => m.key === "tracked_keywords").value).toBe(kw);
    expect(b.metrics.find((m: any) => m.key === "active_sites").value).toBeGreaterThan(0);
    expect(b.metrics.find((m: any) => m.key === "gsc_clicks_28d").value).toBeGreaterThan(0);
  });
  it("X-Taki-One-Email chọn tenant của user; tenant Beta cách ly", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    expect((await summary({ "x-taki-one-email": "thanh@example.com" })).json().tenantId).toBe("tn_beta");
    expect((await summary({ "x-taki-one-email": "lan@example.com" })).json().tenantId).toBe("tn_taki");
  });
  it("nav: đúng cấu trúc, path bắt đầu '/', khớp số mục menu web (nguồn chung)", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const b = (await summary({ "x-taki-one-email": "lan@example.com" })).json();
    expect(Array.isArray(b.nav)).toBe(true);
    expect(b.nav.length).toBeGreaterThan(0);
    let total = 0;
    for (const g of b.nav) {
      expect(typeof g.group).toBe("string");
      expect(g.items.length).toBeGreaterThan(0);
      for (const i of g.items) {
        total++;
        expect(i.label.length).toBeGreaterThan(0);
        expect(i.label.length).toBeLessThanOrEqual(60);
        expect(i.path.startsWith("/")).toBe(true);
      }
    }
    expect(total).toBeLessThanOrEqual(60);
    // Không có email: không lọc quyền, phải đủ toàn bộ menu web
    const full = (await summary()).json().nav;
    const all = NAV_GROUPS.reduce((n, g) => n + g.items.length, 0);
    expect(full.reduce((n: number, g: any) => n + g.items.length, 0)).toBe(all);
    expect(full.map((g: any) => g.group)).toEqual(NAV_GROUPS.map((g) => g.label));
    // Có email: số mục không vượt đủ menu
    expect(total).toBeLessThanOrEqual(all);
  });
});

describe("TAKI ONE approvals", () => {
  const atoken = (secret = SECRET) => createHmac("sha256", secret).update("approvals:seo").digest("hex");
  const approvals = (headers: Record<string, string> = {}, tk = atoken()) => t.app.inject({ method: "GET", url: "/api/taki/v1/approvals", headers: { authorization: `Bearer ${tk}`, ...headers } });
  it("sai hoặc thiếu token: 401 (token summary không dùng được)", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/approvals" })).statusCode).toBe(401);
    expect((await approvals({}, "xxx")).statusCode).toBe(401);
    expect((await approvals({}, token())).statusCode).toBe(401);
  });
  it("không có TAKI_ONE_SECRET: 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    expect((await approvals()).statusCode).toBe(404);
  });
  it("đúng schema, total khớp đếm database, path là trang thật", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await approvals({ "x-taki-one-email": "lan@example.com" });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("seo");
    expect(b.tenantId).toBe("tn_taki");
    const n = async (sql: string) => Number((await t.db.tq("tn_taki", sql))[0].n);
    const expected = (await n("SELECT count(*) AS n FROM briefs WHERE status = 'in_review'")) + (await n("SELECT count(*) AS n FROM content_items WHERE state IN ('factual_review','editorial_review')")) + (await n("SELECT count(*) AS n FROM changesets WHERE status = 'awaiting_approval'"));
    expect(b.total).toBe(expected);
    expect(b.items.length).toBe(Math.min(50, expected));
    const paths = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));
    const ids = new Set<string>();
    for (const it of b.items) {
      expect(ids.has(it.id)).toBe(false);
      ids.add(it.id);
      expect(it.title.length).toBeGreaterThan(0);
      expect(it.kind.length).toBeLessThanOrEqual(40);
      expect(it.amountVnd === null || Number.isInteger(it.amountVnd)).toBe(true);
      expect(["pending", "overdue"]).toContain(it.status);
      expect(["high", "medium", "low", null]).toContain(it.priority);
      expect(Number.isNaN(Date.parse(it.createdAt))).toBe(false);
      if (it.dueAt) expect(it.status).toBe(Date.parse(it.dueAt) < Date.now() ? "overdue" : "pending");
      else expect(it.status).toBe("pending");
      expect(paths).toContain("/" + it.path.split("/")[1]);
    }
    for (let i = 1; i < b.items.length; i++) expect(Date.parse(b.items[i - 1].createdAt)).toBeGreaterThanOrEqual(Date.parse(b.items[i].createdAt));
  });
  it("tenant Beta cách ly; không email thì hàng chờ của tenant đầu tiên, không lọc quyền", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const cnt = async (tn: string) => Number((await t.db.tq(tn, "SELECT count(*) AS n FROM briefs WHERE status = 'in_review'"))[0].n) + Number((await t.db.tq(tn, "SELECT count(*) AS n FROM content_items WHERE state IN ('factual_review','editorial_review')"))[0].n) + Number((await t.db.tq(tn, "SELECT count(*) AS n FROM changesets WHERE status = 'awaiting_approval'"))[0].n);
    const beta = (await approvals({ "x-taki-one-email": "thanh@example.com" })).json();
    expect(beta.tenantId).toBe("tn_beta");
    expect(beta.total).toBe(await cnt("tn_beta"));
    const none = (await approvals()).json();
    expect(none.total).toBe(await cnt(none.tenantId));
    const lan = (await approvals({ "x-taki-one-email": "lan@example.com" })).json();
    expect(lan.total).toBeLessThanOrEqual(await cnt("tn_taki"));
  });
});

describe("TAKI ONE summary: access (v1.3)", () => {
  it("SEO Lead: đọc, tạo, duyệt, xuất; không quản trị thành viên; không có trang quản trị trên web", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const a = (await summary({ "x-taki-one-email": "lan@example.com" })).json().access;
    expect(a.account).toBe("lan@example.com");
    expect(a.roles).toEqual([{ key: "seo_lead", label: "SEO Lead" }]);
    expect(a.can).toEqual({ read: true, create: true, approve: true, export: true, admin: false });
    expect(typeof a.mfa === "boolean" || a.mfa === null).toBe(true);
    expect(a.adminPath).toBeNull();
    expect(a.sensitive.length).toBeLessThanOrEqual(6);
  });
  it("Tenant Admin: quản trị, không đọc từ khoá/nội dung nhưng có tổng quan; không email thì không có access", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const a = (await summary({ "x-taki-one-email": "ha@example.com" })).json().access;
    expect(a.can.admin).toBe(true);
    expect(a.can.create).toBe(false);
    expect(a.can.approve).toBe(false);
    expect(a.can.export).toBe(false);
    expect((await summary()).json().access).toBeUndefined();
  });
});

describe("TAKI ONE search (v1.6)", () => {
  const sb = () => `Bearer ${createHmac("sha256", SECRET).update("search:seo").digest("hex")}`;
  const search = (q: string, email?: string, auth = sb()) =>
    t.app.inject({ method: "GET", url: `/api/taki/v1/search?q=${encodeURIComponent(q)}`, headers: { authorization: auth, ...(email ? { "x-taki-one-email": email } : {}) } });
  it("401 sai token/token summary; 403 khi không xác định người xem", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    expect((await search("ai agent", "lan@example.com", "Bearer x")).statusCode).toBe(401);
    expect((await search("ai agent", "lan@example.com", `Bearer ${token()}`)).statusCode).toBe(401);
    expect((await search("ai agent")).statusCode).toBe(403);
    expect((await search("ai agent", "khongco@example.com")).statusCode).toBe(403);
  });
  it("khớp không dấu, đúng schema; từ khoá ngắn trả rỗng", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = (await search("khoa hoc ai agent", "lan@example.com")).json();
    expect(r).toMatchObject({ schemaVersion: "1.0", moduleId: "seo" });
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.length).toBeLessThanOrEqual(8);
    expect(r.items[0]).toMatchObject({ type: "Từ khoá", title: "khoá học ai agent" });
    for (const i of r.items) expect(i.path.startsWith("/")).toBe(true);
    expect((await search("k", "lan@example.com")).json().items).toEqual([]);
  });
  it("không lộ ngoài phạm vi dự án/tenant", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const lead = (await search("noithatangia", "lan@example.com")).json().items;
    expect(lead.some((i: { title: string }) => i.title === "demo.noithatangia.vn")).toBe(true);
    const writer = (await search("noithatangia", "nam@example.com")).json().items;
    expect(writer).toEqual([]);
    expect((await search("beta-shop", "lan@example.com")).json().items).toEqual([]);
  });
});
