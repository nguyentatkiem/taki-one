import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { WORKSPACE_NAV_ADMIN, WORKSPACE_NAV_MAIN } from "@taki/contracts";
import { createTestApp, type TestApp } from "./testkit";
import { SESSION_COOKIE } from "./context";

const SECRET = "ab".repeat(40);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function assertion(over: Record<string, unknown> = {}, secret = SECRET): string {
  const now = Math.floor(Date.now() / 1000);
  const p = b64({ v: 1, aud: "workspace", email: "nam@taki.demo", iat: now, exp: now + 60, jti: randomBytes(8).toString("hex"), ...over });
  return `${p}.${createHmac("sha256", secret).update(p).digest("base64url")}`;
}
const bearer = (secret = SECRET) => ({ authorization: `Bearer ${createHmac("sha256", secret).update("summary:workspace").digest("hex")}` });

describe("Cầu nối TAKI ONE", () => {
  let t: TestApp;
  beforeAll(async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    t = await createTestApp();
  });
  afterAll(async () => {
    delete process.env.TAKI_ONE_SECRET;
    await t.close();
  });
  const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });

  it("SSO hợp lệ tạo phiên, cookie gọi được /api/v1/me", async () => {
    const r = await sso(assertion());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.ok).toBe(true);
    expect(r.json().data.user.email).toBe("nam@taki.demo");
    expect(r.json().data.tenant_id).toBeTruthy();
    const c = r.cookies.find((x) => x.name === SESSION_COOKIE)!;
    expect(c.path).toBe("/");
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `${SESSION_COOKIE}=${c.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.current.member.email).toBe("nam@taki.demo");
    const s = await t.db.system.query<{ device_label: string }>("SELECT device_label FROM sessions ORDER BY created_at DESC LIMIT 1");
    expect(s.rows[0].device_label).toBe("TAKI ONE SSO");
  });

  it("tài khoản nhiều doanh nghiệp: tenant_id để trống", async () => {
    const r = await sso(assertion({ email: "khoa@partner.demo" }));
    expect(r.statusCode).toBe(200);
    expect(r.json().data.tenant_id).toBeNull();
  });

  it("từ chối chữ ký sai, sai aud, hết hạn, quá 120 giây, jti dùng lại, email lạ", async () => {
    expect((await sso(assertion({}, "cd".repeat(40)))).statusCode).toBe(401);
    expect((await sso(assertion({ aud: "crm" }))).statusCode).toBe(401);
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
    expect((await sso(assertion({ exp: now + 500 }))).statusCode).toBe(401);
    const a = assertion();
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
    const r = await sso(assertion({ email: "khong-co@taki.demo" }));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
    const off = await sso(assertion({ email: "cuong@taki.demo" }));
    expect(off.statusCode).toBe(403);
  });

  it("summary: sai token 401, đúng token trả đúng schema", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: bearer("cd".repeat(40)) })).statusCode).toBe(401);
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), "x-taki-one-email": "nam@taki.demo" } });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.schemaVersion).toBe("1.0");
    expect(j.moduleId).toBe("workspace");
    expect(j.tenantId).toMatch(/^ten_|^t/);
    expect(j.tenantName).toBeTruthy();
    expect(j.metrics.length).toBeGreaterThanOrEqual(4);
    expect(j.metrics.length).toBeLessThanOrEqual(8);
    const keys = j.metrics.map((m: any) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of j.metrics) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(m.label.length).toBeLessThanOrEqual(120);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(["VND", "count", "percent"]).toContain(m.unit);
    }
    // số thật: khớp với đếm trực tiếp
    const open = await t.db.tq(j.tenantId, "SELECT count(*)::int AS n FROM tasks WHERE status IN ('assigned','accepted','in_progress','blocked','review')");
    expect(j.metrics.find((m: any) => m.key === "open_tasks").value).toBe(open[0].n);
    expect(j.links.length).toBeGreaterThanOrEqual(3);
    for (const l of j.links) expect(l.path.startsWith("/")).toBe(true);
    expect(JSON.stringify(j)).not.toMatch(/content|message/i);
  });

  it("summary: có nav đúng cấu trúc, khớp menu web, lọc theo quyền", async () => {
    const get = async (email?: string) => (await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), ...(email ? { "x-taki-one-email": email } : {}) } })).json();
    const full = (await get()).nav;
    const total = (n: any[]) => n.reduce((a, g) => a + g.items.length, 0);
    expect(Array.isArray(full)).toBe(true);
    expect(full.length).toBeGreaterThan(0);
    expect(total(full)).toBe(WORKSPACE_NAV_MAIN.length + WORKSPACE_NAV_ADMIN.length);
    expect(total(full)).toBeLessThanOrEqual(60);
    const paths: string[] = [];
    for (const g of full) {
      expect(typeof g.group).toBe("string");
      expect(g.items.length).toBeGreaterThan(0);
      for (const i of g.items) {
        expect(i.label.length).toBeGreaterThan(0);
        expect(i.label.length).toBeLessThanOrEqual(60);
        expect(i.path.startsWith("/")).toBe(true);
        paths.push(i.path);
      }
    }
    expect(new Set(paths).size).toBe(paths.length);
    expect(full[0].items.map((i: any) => i.label)).toEqual(["Chat", "Bảng tin", "Công việc", "Dự án", "Lịch", "Tài liệu", "Danh bạ", "Hiệu suất", "Phê duyệt", "Trợ lý AI"]);
    // lọc theo quyền: tài khoản thường không thấy hết nhóm Quản trị nếu thiếu quyền; luôn là tập con của menu đầy đủ
    const nam = (await get("nam@taki.demo")).nav;
    expect(total(nam)).toBeGreaterThan(0);
    expect(total(nam)).toBeLessThanOrEqual(total(full));
    for (const g of nam) for (const i of g.items) expect(paths).toContain(i.path);
  });

  it("không có TAKI_ONE_SECRET (hoặc quá ngắn) thì 404", async () => {
    const saved = process.env.TAKI_ONE_SECRET;
    try {
      delete process.env.TAKI_ONE_SECRET;
      expect((await sso(assertion())).statusCode).toBe(404);
      expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: bearer() })).statusCode).toBe(404);
      process.env.TAKI_ONE_SECRET = "ngan";
      expect((await sso(assertion())).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = saved;
    }
  });
});
