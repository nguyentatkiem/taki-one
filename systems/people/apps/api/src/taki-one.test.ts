/** Test cầu nối TAKI ONE: SSO + summary + 404 khi không có khoá. */
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { NAV_GROUPS, ROLES, permissionsForRoles } from "@taki/contracts";
import { createTestApp, type TestApp } from "./testkit";

const SECRET = randomBytes(40).toString("hex");
let t: TestApp;

function assertion(over: Record<string, unknown> = {}, secret = SECRET): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, aud: "people", email: "bao@example.com", iat: now, exp: now + 60, jti: randomBytes(12).toString("hex"), ...over };
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${p}.${createHmac("sha256", secret).update(p).digest("base64url")}`;
}
const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });
const token = createHmac("sha256", SECRET).update("summary:people").digest("hex");
const aprToken = createHmac("sha256", SECRET).update("approvals:people").digest("hex");

beforeAll(async () => {
  process.env.TAKI_ONE_SECRET = SECRET;
  t = await createTestApp();
});
afterEach(() => { process.env.TAKI_ONE_SECRET = SECRET; });
afterAll(async () => {
  delete process.env.TAKI_ONE_SECRET;
  await t.close();
});

describe("TAKI ONE SSO", () => {
  it("assertion hợp lệ tạo phiên, cookie gọi được /api/v1/me", async () => {
    const r = await sso(assertion());
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ ok: true, user: { email: "bao@example.com" }, tenant_id: "tn_taki" });
    const c = r.cookies.find((x) => x.name === "taki_people_sid");
    expect(c).toBeTruthy();
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `taki_people_sid=${c!.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("bao@example.com");
    expect(me.json().data.current.roles).toEqual(["ceo"]);
    const audit = await t.db.tq<{ summary: string }>("tn_taki", "SELECT summary FROM audit_events WHERE action = 'session.created' ORDER BY occurred_at DESC LIMIT 1");
    expect(audit[0].summary).toContain("TAKI ONE SSO");
  });
  it("email không phân biệt hoa thường", async () => {
    expect((await sso(assertion({ email: "BAO@Example.com" }))).statusCode).toBe(200);
  });
  it("chữ ký sai, sai khoá bị từ chối", async () => {
    expect((await sso(assertion({}, randomBytes(40).toString("hex")))).statusCode).toBe(401);
    const a = assertion();
    expect((await sso(a.slice(0, -2) + "xx")).statusCode).toBe(401);
  });
  it("sai aud, hết hạn, sống quá 120 giây bị từ chối", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ aud: "crm" }))).statusCode).toBe(401);
    expect((await sso(assertion({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
    expect((await sso(assertion({ iat: now, exp: now + 600 }))).statusCode).toBe(401);
    expect((await sso(assertion({ v: 2 }))).statusCode).toBe(401);
  });
  it("jti dùng lại bị từ chối", async () => {
    const a = assertion();
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
  });
  it("email không tồn tại hoặc tài khoản dịch vụ trả 403 SSO_USER_NOT_FOUND", async () => {
    for (const email of ["khong-co@example.com", "ai-service@demo.taki.invalid"]) {
      const r = await sso(assertion({ email }));
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
    }
  });
});

describe("TAKI ONE summary", () => {
  const get = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers });
  it("nav: đúng cấu trúc, khớp menu web (nguồn chung NAV_GROUPS), path bắt đầu /", async () => {
    const r = await get({ authorization: `Bearer ${token}` });
    const nav = r.json().nav as { group: string; items: { label: string; path: string }[] }[];
    expect(Array.isArray(nav)).toBe(true);
    expect(nav.length).toBeGreaterThan(0);
    let total = 0;
    for (const g of nav) {
      expect(g.group.length).toBeGreaterThan(0);
      expect(g.items.length).toBeGreaterThan(0);
      for (const it of g.items) {
        total++;
        expect(it.label.length).toBeGreaterThan(0);
        expect(it.label.length).toBeLessThanOrEqual(60);
        expect(it.path.startsWith("/")).toBe(true);
      }
    }
    expect(total).toBeLessThanOrEqual(60);
    // Không có email: trả đủ toàn bộ mục menu web.
    expect(total).toBe(NAV_GROUPS.reduce((n, g) => n + g.items.length, 0));
    expect(nav.map((g) => g.group)).toEqual(NAV_GROUPS.map((g) => g.label));
  });
  it("nav lọc theo quyền của X-Taki-One-Email", async () => {
    const all = (await get({ authorization: `Bearer ${token}` })).json().nav as { items: unknown[] }[];
    const emp = (await get({ authorization: `Bearer ${token}`, "x-taki-one-email": "linh@example.com" })).json().nav as { items: { path: string }[] }[];
    const paths = emp.flatMap((g) => g.items.map((i) => i.path));
    expect(paths).toContain("/me");
    expect(paths).not.toContain("/payroll/runs");
    expect(paths.length).toBeLessThan(all.reduce((n, g) => n + g.items.length, 0));
  });

  it("sai hoặc thiếu token trả 401", async () => {
    expect((await get({})).statusCode).toBe(401);
    expect((await get({ authorization: "Bearer deadbeef" })).statusCode).toBe(401);
  });
  it("đúng token trả đúng schema với số thật", async () => {
    const r = await get({ authorization: `Bearer ${token}` });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j).toMatchObject({ schemaVersion: "1.0", moduleId: "people", tenantId: "tn_taki" });
    expect(typeof j.tenantName).toBe("string");
    expect(Number.isNaN(Date.parse(j.updatedAt))).toBe(false);
    expect(j.metrics.length).toBeGreaterThanOrEqual(4);
    expect(j.metrics.length).toBeLessThanOrEqual(8);
    const keys = new Set<string>();
    for (const m of j.metrics) {
      expect(m.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(keys.has(m.key)).toBe(false);
      keys.add(m.key);
      expect(m.label.length).toBeLessThanOrEqual(120);
      expect(Number.isFinite(m.value)).toBe(true);
      expect(["VND", "count", "percent"]).toContain(m.unit);
    }
    const active = j.metrics.find((m: { key: string }) => m.key === "active_employees").value;
    const real = await t.db.tq<{ n: string }>("tn_taki", "SELECT count(*)::text AS n FROM employments WHERE status = 'active'");
    expect(active).toBe(Number(real[0].n));
    expect(active).toBeGreaterThan(0);
    const gross = j.metrics.find((m: { key: string }) => m.key === "latest_payroll_gross");
    expect(Number.isInteger(gross.value) && gross.value > 0).toBe(true);
    expect(j.links.length).toBeGreaterThanOrEqual(3);
    for (const l of j.links) expect(l.path.startsWith("/")).toBe(true);
    expect(JSON.stringify(j)).not.toMatch(/net|salary|iban|bank_account/i);
  });
  it("X-Taki-One-Email chọn doanh nghiệp của người dùng", async () => {
    const r = await get({ authorization: `Bearer ${token}`, "x-taki-one-email": "thanh@example.com" });
    expect(r.statusCode).toBe(200);
    expect(r.json().tenantId).not.toBe("tn_taki");
  });
});

describe("TAKI ONE summary · access (v1.3)", () => {
  const get = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers });
  it("CEO (bao) có quyền thật theo vai trò ceo; không email thì không có access", async () => {
    const r = await get({ authorization: `Bearer ${token}`, "x-taki-one-email": "bao@example.com" });
    expect(r.statusCode).toBe(200);
    const a = r.json().access;
    const p = permissionsForRoles(["ceo"]);
    expect(a.account).toBe("bao@example.com");
    expect(a.roles).toEqual([{ key: "ceo", label: ROLES.ceo.label }]);
    expect(a.can).toEqual({
      read: p.has("employee.read") || p.has("overview.read") || p.has("performance.read"),
      create: p.has("employee.edit") || p.has("contract.manage") || p.has("roster.manage") || p.has("onboarding.manage"),
      approve: p.has("approval.decide") || p.has("leave.approve") || p.has("overtime.approve") || p.has("payroll.approve") || p.has("comp.approve") || p.has("org.approve"),
      export: p.has("report.export") || p.has("payroll.export") || p.has("pii.export"),
      admin: p.has("access.manage")
    });
    expect(a.can.read).toBe(true);
    expect(a.can.admin).toBe(false);
    expect(a.mfa).toBe(false);
    expect(a.sensitive).not.toContain("Lương và đãi ngộ");
    expect(a.adminPath).toBe("/settings?tab=roles");
    expect((await get({ authorization: `Bearer ${token}` })).json().access).toBeUndefined();
  });
});

describe("TAKI ONE approvals", () => {
  const get = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/approvals", headers });
  type Item = { id: string; title: string; kind: string; amountVnd: number | null; status: string; priority: string | null; requester: string | null; createdAt: string; dueAt: string | null; path: string };
  it("sai hoặc thiếu token trả 401 (token của summary không dùng được)", async () => {
    expect((await get({})).statusCode).toBe(401);
    expect((await get({ authorization: "Bearer deadbeef" })).statusCode).toBe(401);
    expect((await get({ authorization: `Bearer ${token}` })).statusCode).toBe(401);
  });
  it("không có TAKI_ONE_SECRET trả 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    expect((await get({ authorization: `Bearer ${aprToken}` })).statusCode).toBe(404);
  });
  it("đúng schema, total khớp số yêu cầu chờ trong database, mới nhất trước", async () => {
    const r = await get({ authorization: `Bearer ${aprToken}` });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j).toMatchObject({ schemaVersion: "1.0", moduleId: "people", tenantId: "tn_taki" });
    const real = await t.db.tq<{ n: string }>("tn_taki", "SELECT count(*)::text AS n FROM approval_requests WHERE state = 'pending'");
    expect(j.total).toBe(Number(real[0].n));
    expect(j.total).toBeGreaterThan(0);
    expect(j.items.length).toBe(Math.min(50, j.total));
    const items = j.items as Item[];
    for (const it of items) {
      expect(it.id.length).toBeGreaterThan(0);
      expect(it.title.length).toBeGreaterThan(0);
      expect(it.kind.length).toBeGreaterThan(0);
      expect(it.kind.length).toBeLessThanOrEqual(40);
      expect(it.amountVnd === null || Number.isInteger(it.amountVnd)).toBe(true);
      expect(["pending", "overdue"]).toContain(it.status);
      expect(["high", "medium", "low", null]).toContain(it.priority);
      expect(Number.isNaN(Date.parse(it.createdAt))).toBe(false);
      expect(it.dueAt === null || !Number.isNaN(Date.parse(it.dueAt))).toBe(true);
      expect(it.path.startsWith("/")).toBe(true);
      // overdue so với giờ thật, không phải đồng hồ demo
      expect(it.status === "overdue").toBe(it.dueAt !== null && Date.parse(it.dueAt) < Date.now());
    }
    for (let i = 1; i < items.length; i++) expect(Date.parse(items[i - 1].createdAt)).toBeGreaterThanOrEqual(Date.parse(items[i].createdAt));
    expect(items.map((i) => i.id)).toEqual((await t.db.tq<{ id: string }>("tn_taki", "SELECT id FROM approval_requests WHERE state = 'pending' ORDER BY created_at DESC, id LIMIT 50")).map((x) => x.id));
  });
  it("lọc theo quyền: CEO chỉ thấy yêu cầu được giao, amountVnd là tổng kỳ hoặc null, không lộ lương cá nhân", async () => {
    const all = (await get({ authorization: `Bearer ${aprToken}` })).json();
    const r = await get({ authorization: `Bearer ${aprToken}`, "x-taki-one-email": "bao@example.com" });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.total).toBeLessThanOrEqual(all.total);
    expect(j.items.length).toBe(Math.min(50, j.total));
    const ids = new Set((all.items as Item[]).map((i) => i.id));
    for (const it of j.items as Item[]) expect(ids.has(it.id) || all.total > 50).toBe(true);
    // Chỉ bảng lương có số tiền (tổng kỳ); các loại khác null
    const runs = await t.db.tq<{ id: string; v: string | null }>("tn_taki", "SELECT a.id, round((p.totals->>'gross')::numeric)::text AS v FROM approval_requests a JOIN payroll_runs p ON p.id = a.subject_id WHERE a.subject_type = 'payroll_run'");
    const gross = new Map(runs.map((x) => [x.id, x.v === null ? null : Number(x.v)]));
    for (const it of j.items as Item[]) if (it.amountVnd !== null) expect(it.amountVnd).toBe(gross.get(it.id));
    const comp = await t.db.tq<{ id: string }>("tn_taki", "SELECT id FROM approval_requests WHERE subject_type IN ('compensation_revision','variable_pay_batch')");
    const compIds = new Set(comp.map((c) => c.id));
    for (const it of j.items as Item[]) if (compIds.has(it.id)) expect(it.amountVnd).toBeNull();
  });
  it("nhân viên thường không có quyền duyệt: danh sách rỗng", async () => {
    const r = await get({ authorization: `Bearer ${aprToken}`, "x-taki-one-email": "linh@example.com" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ total: 0, items: [] });
  });
  it("email không tồn tại: không trả gì", async () => {
    const r = await get({ authorization: `Bearer ${aprToken}`, "x-taki-one-email": "khong-co@example.com" });
    expect(r.json()).toMatchObject({ total: 0, items: [] });
  });
});

describe("Không có TAKI_ONE_SECRET", () => {
  it("mọi route /api/taki/v1/* trả 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    expect((await sso(assertion())).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(404);
    process.env.TAKI_ONE_SECRET = "ngan";
    expect((await sso(assertion())).statusCode).toBe(404);
  });
});
