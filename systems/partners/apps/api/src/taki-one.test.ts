/** Cầu nối TAKI ONE: SSO + summary (docs/BRIDGE_CONTRACT.md). */
import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestApp } from "./testkit";
import { NAV_CONFIG } from "@taki/contracts";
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
