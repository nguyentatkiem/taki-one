import { createHmac, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { NAV_GROUPS } from "@taki/contracts";
import { createTestApp, type TestApp } from "./testkit";

const SECRET = "ab".repeat(40);
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => t?.close());
afterEach(() => {
  process.env.TAKI_ONE_SECRET = SECRET;
});

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
function assertion(over: Record<string, unknown> = {}, key = SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const p = b64(JSON.stringify({ v: 1, aud: "ads", email: "nguyenkhanh@example.com", iat: now, exp: now + 60, jti: randomBytes(8).toString("hex"), ...over }));
  return `${p}.${createHmac("sha256", key).update(p).digest("base64url")}`;
}
const sso = (a: string) => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: a } });
const bearer = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("summary:ads").digest("hex")}`;

describe("Cầu nối TAKI ONE: SSO", () => {
  it("hợp lệ tạo phiên, cookie gọi được /api/v1/me", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = await sso(assertion({ email: "LYTHANH@example.com" }));
    expect(r.statusCode).toBe(200);
    const j = r.json().data;
    expect(j.ok).toBe(true);
    expect(j.user.email).toBe("lythanh@example.com");
    expect(j.tenant_id).toBeTruthy();
    const c = r.cookies.find((x) => x.name === "taki_sid")!;
    expect(c.path).toBe("/");
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `taki_sid=${c.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("lythanh@example.com");
    expect(me.json().data.current.tenant.id).toBe(j.tenant_id);
  });
  it("user nhiều doanh nghiệp: tenant_id null, vẫn có phiên", async () => {
    const r = await sso(assertion());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.tenant_id).toBeNull();
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `taki_sid=${r.cookies.find((x) => x.name === "taki_sid")!.value}` } });
    expect(me.statusCode).toBe(200);
  });
  it("chữ ký sai bị từ chối", async () => {
    expect((await sso(assertion({}, "cd".repeat(40)))).statusCode).toBe(401);
  });
  it("sai aud bị từ chối", async () => {
    expect((await sso(assertion({ aud: "crm" }))).statusCode).toBe(401);
  });
  it("hết hạn bị từ chối", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
  });
  it("TTL quá 120 giây bị từ chối", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(assertion({ iat: now, exp: now + 600 }))).statusCode).toBe(401);
  });
  it("jti dùng lại bị từ chối", async () => {
    const a = assertion({ jti: "fixed-jti-1" });
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
  });
  it("email không tồn tại → 403 SSO_USER_NOT_FOUND", async () => {
    const r = await sso(assertion({ email: "khongco@example.com" }));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
  });
});

describe("Cầu nối TAKI ONE: summary", () => {
  it("sai hoặc thiếu token → 401", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer("cd".repeat(40)) } })).statusCode).toBe(401);
  });
  it("đúng token trả đúng schema, số liệu từ database", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "nguyenkhanh@example.com" } });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.schemaVersion).toBe("1.0");
    expect(j.moduleId).toBe("ads");
    expect(j.tenantId).toMatch(/^tn_/);
    expect(typeof j.tenantName).toBe("string");
    expect(new Date(j.updatedAt).toString()).not.toBe("Invalid Date");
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
    expect(j.links.length).toBeGreaterThanOrEqual(3);
    for (const l of j.links) expect(l.path.startsWith("/")).toBe(true);
    const want = (await t.db.tq(j.tenantId, "SELECT count(*)::text AS n FROM recommendations WHERE state = 'awaiting_approval'"))[0] as { n: string };
    expect(j.metrics.find((m: { key: string }) => m.key === "recommendations_awaiting_approval").value).toBe(Number(want.n));
  });
  it("nav: đúng cấu trúc, path bắt đầu /, khớp menu web", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } });
    const nav = r.json().nav as { group: string; items: { label: string; path: string }[] }[];
    expect(Array.isArray(nav)).toBe(true);
    expect(nav.length).toBeGreaterThan(0);
    let count = 0;
    for (const g of nav) {
      expect(typeof g.group).toBe("string");
      expect(g.items.length).toBeGreaterThan(0);
      for (const i of g.items) {
        count += 1;
        expect(i.path.startsWith("/")).toBe(true);
        expect(i.label.length).toBeGreaterThan(0);
        expect(i.label.length).toBeLessThanOrEqual(60);
      }
    }
    expect(count).toBeLessThanOrEqual(60);
    // không email: không lọc quyền, khớp 100% cấu hình menu của web
    expect(nav).toEqual(NAV_GROUPS.map((g) => ({ group: g.group, items: g.items.map((i) => ({ label: i.label, path: i.href })) })));
    expect(count).toBe(NAV_GROUPS.reduce((n, g) => n + g.items.length, 0));
  });
  it("nav lọc theo quyền khi có email: là tập con của menu web, giữ thứ tự", async () => {
    const all = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));
    for (const email of ["nguyenkhanh@example.com", "lythanh@example.com"]) {
      const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": email } });
      const paths = (r.json().nav as { items: { path: string }[] }[]).flatMap((g) => g.items.map((i) => i.path));
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.every((p) => all.includes(p))).toBe(true);
      expect(paths).toEqual(all.filter((p) => paths.includes(p)));
    }
  });
  it("email chọn doanh nghiệp theo membership đầu tiên", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "lythanh@example.com" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().tenantId).not.toBe("tn_taki_demo");
  });
});

const approvalsBearer = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("approvals:ads").digest("hex")}`;
const approvals = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/approvals", headers });

describe("Cầu nối TAKI ONE: approvals", () => {
  it("sai hoặc thiếu token → 401 (token summary không dùng được)", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/approvals" })).statusCode).toBe(401);
    expect((await approvals({ authorization: approvalsBearer("cd".repeat(40)) })).statusCode).toBe(401);
    expect((await approvals({ authorization: bearer() })).statusCode).toBe(401);
  });
  it("đúng token trả đúng schema, total khớp đếm database", async () => {
    const r = await approvals({ authorization: approvalsBearer(), "x-taki-one-email": "minhanh@example.com" });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.schemaVersion).toBe("1.0");
    expect(j.moduleId).toBe("ads");
    expect(j.tenantId).toBe("tn_taki_demo");
    expect(j.tenantId).toMatch(/^tn_/);
    const n = async (sql: string) => Number(((await t.db.tq(j.tenantId, sql))[0] as { n: string }).n);
    // marketing_lead (không giới hạn phạm vi): đề xuất + mẫu + phân bổ chờ duyệt; không có goal.approve nên không tính KPI
    const want =
      (await n("SELECT count(*)::text AS n FROM recommendations WHERE state = 'awaiting_approval'")) +
      (await n("SELECT count(*)::text AS n FROM creatives WHERE status = 'in_review'")) +
      (await n("SELECT count(*)::text AS n FROM allocation_scenarios WHERE state = 'awaiting_approval'"));
    expect(j.total).toBe(want);
    expect(j.total).toBeGreaterThan(0);
    expect(j.items.length).toBe(Math.min(50, want));
    const ids = new Set<string>();
    for (const i of j.items) {
      expect(typeof i.id).toBe("string");
      expect(ids.has(i.id)).toBe(false);
      ids.add(i.id);
      expect(i.title.length).toBeGreaterThan(0);
      expect(i.kind.length).toBeLessThanOrEqual(40);
      expect(["pending", "overdue"]).toContain(i.status);
      expect(["high", "medium", "low", null]).toContain(i.priority);
      expect(i.amountVnd === null || Number.isInteger(i.amountVnd)).toBe(true);
      expect(i.requester === null || typeof i.requester === "string").toBe(true);
      expect(new Date(i.createdAt).toString()).not.toBe("Invalid Date");
      expect(i.dueAt === null || new Date(i.dueAt).toString() !== "Invalid Date").toBe(true);
      expect(i.path.startsWith("/")).toBe(true);
      if (i.dueAt) expect(i.status).toBe(Date.parse(i.dueAt) < t.clock.now().getTime() ? "overdue" : "pending");
    }
    const created = j.items.map((i: { createdAt: string }) => i.createdAt);
    expect(created).toEqual([...created].sort().reverse());
    // số đề xuất tối ưu chờ duyệt khớp chỉ số trong summary
    const sum = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "minhanh@example.com" } });
    const recs = sum.json().metrics.find((m: { key: string }) => m.key === "recommendations_awaiting_approval").value;
    expect(j.items.filter((i: { path: string }) => i.path.startsWith("/recommendations/")).length).toBe(Math.min(recs, 50));
  });
  it("lọc theo quyền: người không có quyền duyệt không thấy gì, tập con của hàng chờ tenant", async () => {
    const mgr = (await approvals({ authorization: approvalsBearer(), "x-taki-one-email": "minhanh@example.com" })).json();
    expect(mgr.total).toBeGreaterThan(0);
    // người duyệt nội dung chỉ thấy mẫu quảng cáo; media buyer không có quyền duyệt nào
    const rev = (await approvals({ authorization: approvalsBearer(), "x-taki-one-email": "quang@example.com" })).json();
    expect(rev.total).toBeGreaterThan(0);
    expect(rev.total).toBeLessThan(mgr.total);
    expect(rev.items.every((i: { path: string }) => i.path.startsWith("/creatives/"))).toBe(true);
    expect((await approvals({ authorization: approvalsBearer(), "x-taki-one-email": "hoang@example.com" })).json().total).toBe(0);
    // không email: hàng chờ của tenant đầu tiên, vẫn đúng schema
    const full = (await approvals({ authorization: approvalsBearer() })).json();
    expect(full.items.length).toBe(Math.min(50, full.total));
    const none = (await approvals({ authorization: approvalsBearer(), "x-taki-one-email": "khongco@example.com" })).json();
    expect(none.total).toBe(0);
    expect(none.items).toEqual([]);
  });
});

describe("Cầu nối TAKI ONE: tắt khi không có khoá", () => {
  it("không có TAKI_ONE_SECRET → 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    expect((await t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion: assertion() } })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } })).statusCode).toBe(404);
    expect((await approvals({ authorization: approvalsBearer() })).statusCode).toBe(404);
    process.env.TAKI_ONE_SECRET = "ngan";
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } })).statusCode).toBe(404);
  });
});

describe("Cầu nối TAKI ONE: summary.access (v1.3)", () => {
  const get = (email?: string) => t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), ...(email ? { "x-taki-one-email": email } : {}) } });
  it("Marketing lead: đọc, tạo, duyệt, xuất; không quản trị thành viên", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const a = (await get("minhanh@example.com")).json().access;
    expect(a.account).toBe("minhanh@example.com");
    expect(a.roles.map((r: { key: string }) => r.key)).toEqual(["marketing_lead"]);
    expect(typeof a.roles[0].label).toBe("string");
    expect(a.can).toEqual({ read: true, create: true, approve: true, export: true, admin: false });
    expect(a.mfa).toBeNull();
    expect(a.adminPath).toBe("/settings?tab=roles");
    expect(a.sensitive.length).toBeLessThanOrEqual(6);
  });
  it("Kiểm soát nội bộ: chỉ đọc, không tạo/duyệt; không email thì không có access", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const a = (await get("tuan@example.com")).json().access;
    expect(a.can.create).toBe(false);
    expect(a.can.approve).toBe(false);
    expect(a.can.admin).toBe(false);
    expect((await get()).json().access).toBeUndefined();
  });
});

describe("Cầu nối TAKI ONE: tìm kiếm (v1.6)", () => {
  const sb = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("search:ads").digest("hex")}`;
  const search = (q: string, email?: string, auth = sb()) =>
    t.app.inject({ method: "GET", url: `/api/taki/v1/search?q=${encodeURIComponent(q)}`, headers: { authorization: auth, ...(email ? { "x-taki-one-email": email } : {}) } });
  it("sai token hoặc dùng token summary → 401; không xác định được người xem → 403", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    expect((await search("ha noi", "minhanh@example.com", "Bearer sai")).statusCode).toBe(401);
    expect((await search("ha noi", "minhanh@example.com", bearer())).statusCode).toBe(401);
    expect((await search("ha noi")).statusCode).toBe(403);
    expect((await search("ha noi", "khongco@example.com")).statusCode).toBe(403);
  });
  it("khớp không dấu, đúng schema, path thật; từ khoá quá ngắn trả rỗng", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const r = (await search("ha noi", "minhanh@example.com")).json();
    expect(r.schemaVersion).toBe("1.0");
    expect(r.moduleId).toBe("ads");
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.length).toBeLessThanOrEqual(8);
    for (const i of r.items) {
      expect(typeof i.type).toBe("string");
      expect(i.path.startsWith("/")).toBe(true);
    }
    expect(r.items.some((i: { title: string }) => i.title.includes("Hà Nội"))).toBe(true);
    expect((await search("h", "minhanh@example.com")).json().items).toEqual([]);
  });
  it("không lộ ngoài phạm vi: người giới hạn brand ABS không thấy tài khoản Taki Academy; không thấy dữ liệu tenant khác", async () => {
    process.env.TAKI_ONE_SECRET = SECRET;
    const all = (await search("academy", "minhanh@example.com")).json().items;
    expect(all.some((i: { title: string }) => i.title === "Taki Academy · Search")).toBe(true);
    const mai = (await search("academy", "mai@example.com")).json().items;
    expect(mai.some((i: { title: string }) => i.title === "Taki Academy · Search")).toBe(false);
    expect((await search("B1 Chuyen doi", "minhanh@example.com")).json().items).toEqual([]);
  });
});
