/** Test cầu nối TAKI ONE: SSO, summary, 404 khi thiếu khoá (docs/BRIDGE_CONTRACT.md). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createTestApp, type TestApp } from "./testkit";

const SECRET = "ab".repeat(40);
let t: TestApp;
let jtiN = 0;

function assertion(over: Record<string, unknown> = {}, secret = SECRET): string {
  const now = Math.floor(Date.now() / 1000);
  const p = Buffer.from(JSON.stringify({ v: 1, aud: "crm", email: "trung@taki.demo", iat: now, exp: now + 60, jti: `j-${process.pid}-${++jtiN}`, ...over })).toString("base64url");
  return `${p}.${createHmac("sha256", secret).update(p).digest("base64url")}`;
}
const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });
const bearer = (secret = SECRET) => ({ authorization: `Bearer ${createHmac("sha256", secret).update("summary:crm").digest("hex")}` });

beforeAll(async () => {
  process.env.TAKI_ONE_SECRET = SECRET;
  t = await createTestApp();
});
afterAll(async () => {
  delete process.env.TAKI_ONE_SECRET;
  await t.close();
});

describe("TAKI ONE SSO", () => {
  it("assertion hợp lệ tạo phiên, cookie gọi được /api/v1/me", async () => {
    const r = await sso(assertion());
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ ok: true, user: { email: "trung@taki.demo" }, tenant_id: "tn_taki" });
    const c = r.cookies.find((x) => x.name === "taki_crm_sid")!;
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `taki_crm_sid=${c.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("trung@taki.demo");
    expect(me.json().data.current.tenant.id).toBe("tn_taki");
    const ses = await t.db.system.query<{ device_label: string }>("SELECT device_label FROM sessions WHERE id = $1", [me.json().data.session_id]);
    expect(ses.rows[0].device_label).toBe("TAKI ONE SSO");
  });
  it("tài khoản nhiều doanh nghiệp: để trống tenant", async () => {
    const r = await sso(assertion({ email: "QUANG@group.demo" }));
    expect(r.statusCode).toBe(200);
    expect(r.json().data.tenant_id).toBeNull();
  });
  it("chữ ký sai, sai aud, hết hạn, thời hạn quá dài, jti dùng lại, email lạ bị từ chối", async () => {
    expect((await sso(assertion({}, "cd".repeat(40)))).statusCode).toBe(401);
    expect((await sso(assertion({ aud: "orders" }))).statusCode).toBe(401);
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
    expect((await sso(assertion({ exp: now + 500 }))).statusCode).toBe(401);
    const a = assertion();
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
    const nf = await sso(assertion({ email: "khong.co@taki.demo" }));
    expect(nf.statusCode).toBe(403);
    expect(nf.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
  });
});

describe("TAKI ONE summary", () => {
  it("sai token 401, không token 401", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: bearer("cd".repeat(40)) })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
  });
  it("đúng token trả đúng schema với số thật", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), "x-taki-one-email": "trung@taki.demo" } });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ schemaVersion: "1.0", moduleId: "crm", tenantId: "tn_taki" });
    expect(typeof b.tenantName).toBe("string");
    expect(b.metrics.length).toBeGreaterThanOrEqual(4);
    const keys = new Set<string>();
    for (const m of b.metrics) {
      expect(keys.has(m.key)).toBe(false);
      keys.add(m.key);
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(["VND", "count", "percent"]).toContain(m.unit);
    }
    const n = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM opportunities WHERE status = 'open' AND is_test = false");
    expect(b.metrics.find((m: any) => m.key === "open_opportunities").value).toBe((n[0] as any).n);
    expect(b.metrics.find((m: any) => m.key === "pipeline_value").value).toBeGreaterThan(0);
    expect(b.links.length).toBeGreaterThanOrEqual(3);
    for (const l of b.links) expect(l.path.startsWith("/")).toBe(true);
  });
  it("không có TAKI_ONE_SECRET thì 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    try {
      expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: bearer() })).statusCode).toBe(404);
      expect((await sso(assertion())).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = SECRET;
    }
  });
});
