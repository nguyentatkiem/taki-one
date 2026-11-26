/** Cầu nối TAKI ONE: SSO + summary (docs/BRIDGE_CONTRACT.md). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { createTestApp, type TestApp } from "./testkit";
import { SESSION_COOKIE } from "./context";
import { NAV_ENTRIES, NAV_GROUP_LABEL, buildTakiOneNav } from "@taki/contracts";

const SECRET = "a".repeat(64);
let t: TestApp;
beforeAll(async () => {
  process.env.TAKI_ONE_SECRET = SECRET;
  t = await createTestApp();
});
afterAll(async () => {
  delete process.env.TAKI_ONE_SECRET;
  await t.close();
});

function assertion(over: Record<string, unknown> = {}, key = SECRET): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, aud: "knowledge", email: "lananh@taki.demo", iat: now, exp: now + 60, jti: randomBytes(8).toString("hex"), ...over };
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${p}.${createHmac("sha256", key).update(p).digest("base64url")}`;
}
const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });
const bearer = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("summary:knowledge").digest("hex")}`;

describe("TAKI ONE SSO", () => {
  it("hợp lệ: tạo phiên, cookie gọi được /api/v1/me", async () => {
    const r = await sso(assertion());
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.ok).toBe(true);
    expect(d.user.email).toBe("lananh@taki.demo");
    expect(d.tenant_id).toBeTruthy();
    const c = r.cookies.find((x) => x.name === SESSION_COOKIE)!;
    expect(c).toBeTruthy();
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `${SESSION_COOKIE}=${c.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("lananh@taki.demo");
    expect(me.json().data.current.tenant.id).toBe(d.tenant_id);
  });
  it("tài khoản bật MFA vẫn vào được (bỏ bước MFA)", async () => {
    const r = await sso(assertion({ email: "TRUNG@taki.demo" }));
    expect(r.statusCode).toBe(200);
  });
  it("chữ ký sai, sai aud, hết hạn, thời hạn quá dài, jti dùng lại, email không tồn tại bị từ chối", async () => {
    expect((await sso(assertion({}, "b".repeat(64)))).statusCode).toBe(401);
    expect((await sso(assertion({ aud: "crm" }))).statusCode).toBe(401);
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
    expect((await sso(assertion({ exp: now + 500 }))).statusCode).toBe(401);
    const a = assertion();
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
    const nf = await sso(assertion({ email: "khong-co@taki.demo" }));
    expect(nf.statusCode).toBe(403);
    expect(nf.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
    expect((await t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: {} })).statusCode).toBe(401);
  });
});

describe("TAKI ONE summary", () => {
  it("sai token 401, không token 401", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer("c".repeat(64)) } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
  });
  it("đúng token: đúng schema, số THẬT khớp database", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "lananh@taki.demo" } });
    expect(r.statusCode).toBe(200);
    const s = r.json();
    expect(s.schemaVersion).toBe("1.0");
    expect(s.moduleId).toBe("knowledge");
    expect(s.tenantId).toBe("tn_taki");
    expect(typeof s.tenantName).toBe("string");
    expect(Number.isNaN(Date.parse(s.updatedAt))).toBe(false);
    expect(s.metrics.length).toBeGreaterThanOrEqual(4);
    expect(s.metrics.length).toBeLessThanOrEqual(8);
    expect(new Set(s.metrics.map((m: any) => m.key)).size).toBe(s.metrics.length);
    for (const m of s.metrics) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(m.label.length).toBeLessThanOrEqual(120);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(["VND", "count", "percent"]).toContain(m.unit);
    }
    expect(s.links.length).toBeGreaterThanOrEqual(3);
    for (const l of s.links) expect(l.path.startsWith("/")).toBe(true);
    const by = Object.fromEntries(s.metrics.map((m: any) => [m.key, m.value]));
    const sops = (await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM sop_definitions WHERE state = 'current'"))[0].n;
    expect(by.active_sops).toBe(sops);
    expect(by.published_documents).toBeGreaterThan(0);
    expect(by.pending_review_versions).toBe(2);
  });
  it("email Beta chọn doanh nghiệp Beta", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "thanh@beta.demo" } });
    expect(r.json().tenantId).toBe("tn_beta");
  });
});

describe("TAKI ONE summary: trường nav (chế độ nhúng)", () => {
  const get = (email: string) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": email } });
  it("có nav đúng cấu trúc, path bắt đầu bằng /, tối đa 60 mục, nhãn ≤ 60 ký tự", async () => {
    const nav = (await get("lananh@taki.demo")).json().nav as { group: string; items: { label: string; path: string }[] }[];
    expect(Array.isArray(nav)).toBe(true);
    expect(nav.length).toBeGreaterThan(0);
    let count = 0;
    for (const g of nav) {
      expect(typeof g.group).toBe("string");
      expect(g.items.length).toBeGreaterThan(0);
      for (const i of g.items) {
        count++;
        expect(i.path.startsWith("/")).toBe(true);
        expect(i.label.length).toBeGreaterThan(0);
        expect(i.label.length).toBeLessThanOrEqual(60);
      }
    }
    expect(count).toBeLessThanOrEqual(60);
  });
  it("khớp nguồn menu dùng chung với web (cùng thứ tự, nhãn, đường dẫn); không email thì đầy đủ", async () => {
    const full = buildTakiOneNav();
    expect(full[0].group).toBe(NAV_GROUP_LABEL);
    expect(full[0].items).toEqual(NAV_ENTRIES.map((e) => ({ label: e.label, path: e.href })));
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } });
    expect(r.json().nav).toEqual(full);
  });
  it("lọc theo quyền: tài khoản có quyền thấy tập con của menu đầy đủ, theo đúng thứ tự", async () => {
    const full = NAV_ENTRIES.map((e) => e.href);
    const got = ((await get("lananh@taki.demo")).json().nav[0].items as { path: string }[]).map((i) => i.path);
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((p) => full.includes(p))).toBe(true);
    expect(got).toEqual(full.filter((p) => got.includes(p)));
  });
});

describe("TAKI ONE tắt khi không có khoá", () => {
  it("không có TAKI_ONE_SECRET (hoặc ngắn) → 404", async () => {
    const saved = process.env.TAKI_ONE_SECRET;
    try {
      delete process.env.TAKI_ONE_SECRET;
      expect((await sso(assertion())).statusCode).toBe(404);
      expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } })).statusCode).toBe(404);
      process.env.TAKI_ONE_SECRET = "ngan";
      expect((await sso(assertion())).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = saved;
    }
  });
});
