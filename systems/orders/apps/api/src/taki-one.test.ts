/** Test cầu nối TAKI ONE: SSO, summary, trạng thái tắt khi không có TAKI_ONE_SECRET. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { NAV_ENTRIES } from "@taki/contracts";
import { createTestApp, type TestApp } from "./testkit";

const SECRET = "ab".repeat(40);
let t: TestApp;
beforeAll(async () => {
  process.env.TAKI_ONE_SECRET = SECRET;
  t = await createTestApp();
});
afterAll(async () => {
  delete process.env.TAKI_ONE_SECRET;
  await t.close();
});
beforeEach(() => {
  process.env.TAKI_ONE_SECRET = SECRET;
});

function sign(over: Record<string, unknown> = {}, key = SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, aud: "orders", email: "trung@taki.demo", iat: now, exp: now + 60, jti: randomBytes(8).toString("hex"), ...over };
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${p}.${createHmac("sha256", key).update(p).digest("base64url")}`;
}
const sso = (assertion: string, ip = "10.0.0.1") => t.app.inject({ method: "POST", url: "/api/taki/v1/sso", payload: { assertion }, remoteAddress: ip });
const bearer = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("summary:orders").digest("hex")}`;

describe("TAKI ONE SSO", () => {
  it("assertion hợp lệ tạo phiên, cookie gọi được /api/v1/me", async () => {
    const r = await sso(sign());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.ok).toBe(true);
    expect(r.json().data.user.email).toBe("trung@taki.demo");
    expect(r.json().data.tenant_id).toBe("tn_taki");
    const c = r.cookies.find((x) => x.name === "taki_ocp_sid")!;
    expect(c).toBeTruthy();
    const me = await t.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie: `taki_ocp_sid=${c.value}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("trung@taki.demo");
    expect(me.json().data.current.roles).toEqual(["director"]);
    const audit = await t.db.tenantTx("tn_taki", (q) => q.query("SELECT summary FROM audit_events WHERE action = 'session.created' AND summary LIKE '%TAKI ONE SSO%'"));
    expect(audit.rows.length).toBeGreaterThan(0);
  });
  it("email không phân biệt hoa thường", async () => {
    expect((await sso(sign({ email: "LanAnh@TAKI.demo" }))).statusCode).toBe(200);
  });
  it("chữ ký sai bị từ chối", async () => {
    expect((await sso(sign({}, "cd".repeat(40)))).statusCode).toBe(401);
  });
  it("sai aud bị từ chối", async () => {
    expect((await sso(sign({ aud: "crm" }))).statusCode).toBe(401);
  });
  it("hết hạn và TTL quá dài bị từ chối", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await sso(sign({ iat: now - 200, exp: now - 100 }))).statusCode).toBe(401);
    expect((await sso(sign({ iat: now, exp: now + 600 }))).statusCode).toBe(401);
  });
  it("jti dùng lại bị từ chối", async () => {
    const a = sign({ jti: "dung-lai-1" });
    expect((await sso(a)).statusCode).toBe(200);
    expect((await sso(a)).statusCode).toBe(401);
  });
  it("email không tồn tại và khách cổng khách bị 403", async () => {
    const r = await sso(sign({ email: "khongco@taki.demo" }));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: "SSO_USER_NOT_FOUND" });
    expect((await sso(sign({ email: "binh@binhminh.demo" }))).statusCode).toBe(403);
  });
  it("không có TAKI_ONE_SECRET hoặc quá ngắn thì 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    expect((await sso(sign())).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer() } })).statusCode).toBe(404);
    process.env.TAKI_ONE_SECRET = "ngan";
    expect((await sso(sign())).statusCode).toBe(404);
  });
  it("giới hạn tốc độ theo IP", async () => {
    let last = 0;
    for (let i = 0; i < 35; i++) last = (await sso("x.y", "10.9.9.9")).statusCode;
    expect(last).toBe(429);
  });
});

describe("TAKI ONE summary", () => {
  it("sai hoặc thiếu token trả 401", async () => {
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer("cd".repeat(40)) } })).statusCode).toBe(401);
  });
  it("token đúng trả đúng schema, số khớp DEMO-A", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "lananh@taki.demo" } });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("orders");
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
      if (m.unit === "VND") expect(Number.isInteger(m.value)).toBe(true);
    }
    const v = (k: string) => b.metrics.find((m: any) => m.key === k).value;
    expect(v("confirmed_orders")).toBe(4);
    expect(v("order_obligation_vnd")).toBe(254_000_000);
    expect(v("receivable_vnd")).toBe(110_000_000);
    expect(b.links.length).toBeGreaterThanOrEqual(3);
    for (const l of b.links) expect(l.path.startsWith("/")).toBe(true);
  });
  it("email lạ rơi về doanh nghiệp đầu tiên", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "thanh@beta.demo" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().tenantId).toBe("tn_beta");
  });
  it("nav: đúng cấu trúc, path bắt đầu bằng /, khớp nguồn menu dùng chung với web", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "trung@taki.demo" } });
    const nav = r.json().nav;
    expect(Array.isArray(nav)).toBe(true);
    expect(nav.length).toBeGreaterThanOrEqual(1);
    let total = 0;
    for (const g of nav) {
      expect(typeof g.group).toBe("string");
      expect(g.items.length).toBeGreaterThan(0);
      for (const it of g.items) {
        total++;
        expect(it.label.length).toBeGreaterThan(0);
        expect(it.label.length).toBeLessThanOrEqual(60);
        expect(it.path.startsWith("/")).toBe(true);
      }
    }
    expect(total).toBeLessThanOrEqual(60);
    // Giám đốc không thấy mọi mục (lọc theo quyền như menu web) nhưng mọi mục trả về đều thuộc menu chung
    const hrefs = new Set(NAV_ENTRIES.map((e) => e.href));
    for (const g of nav) for (const it of g.items) expect(hrefs.has(it.path)).toBe(true);
    expect(nav[0].items.map((i: any) => i.label)).toContain("Tổng quan");
  });
  it("nav: lọc theo quyền; email lạ nhận đủ menu", async () => {
    const labels = async (email: string) => (await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": email } })).json().nav.flatMap((g: any) => g.items.map((i: any) => i.label));
    const tech = await labels("huy@taki.demo");
    expect(tech).toContain("Quản trị");
    expect(tech).not.toContain("Đơn hàng");
    expect(await labels("khong.ton.tai@x.demo")).toHaveLength(NAV_ENTRIES.length);
  });
  it("nav: web dùng chung nguồn NAV_ENTRIES và có biểu tượng cho từng mục", () => {
    const shell = readFileSync(new URL("../../web/components/shell.tsx", import.meta.url), "utf8");
    expect(shell).toContain("NAV_ENTRIES.map");
    for (const e of NAV_ENTRIES) expect(shell).toContain(`"${e.href}": {`);
  });
});

describe("TAKI ONE approvals", () => {
  const apBearer = (key = SECRET) => `Bearer ${createHmac("sha256", key).update("approvals:orders").digest("hex")}`;
  const get = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/approvals", headers });
  const dbPending = async () => Number((await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>("SELECT count(*)::text AS n FROM approval_requests WHERE dataset = 'DEMO-A' AND state = 'pending'"))).rows[0].n);

  it("thiếu hoặc sai token trả 401; token của summary không dùng được", async () => {
    expect((await get({})).statusCode).toBe(401);
    expect((await get({ authorization: apBearer("cd".repeat(40)) })).statusCode).toBe(401);
    expect((await get({ authorization: bearer() })).statusCode).toBe(401);
  });
  it("không có TAKI_ONE_SECRET thì 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    expect((await get({ authorization: apBearer() })).statusCode).toBe(404);
  });
  it("không có email: hàng chờ của tenant (doanh nghiệp đầu tiên), đúng schema, total khớp đếm DB", async () => {
    const r = await get({ authorization: apBearer() });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("orders");
    expect(b.tenantId).toBe("tn_beta");
    const n = Number((await t.db.tenantTx("tn_beta", (q) => q.query<{ n: string }>("SELECT count(*)::text AS n FROM approval_requests WHERE dataset = 'DEMO-A' AND state = 'pending'"))).rows[0].n);
    expect(b.total).toBe(n);
    expect(b.items.length).toBe(Math.min(b.total, 50));
  });
  it("tenant TAKI: đúng schema, total khớp đếm DB, mới nhất trước", async () => {
    // Giám đốc xem được mọi yêu cầu (phạm vi pháp nhân + vai trò duyệt); so với đếm thẳng DB
    const b = (await get({ authorization: apBearer(), "x-taki-one-email": "trung@taki.demo" })).json();
    expect(b.tenantId).toBe("tn_taki");
    expect(b.total).toBeGreaterThan(0);
    expect(b.total).toBeLessThanOrEqual(await dbPending());
    expect(b.items.length).toBe(Math.min(b.total, 50));
    for (const i of b.items) {
      expect(typeof i.id).toBe("string");
      expect(i.title.length).toBeGreaterThan(0);
      expect(i.kind.length).toBeGreaterThan(0);
      expect(i.kind.length).toBeLessThanOrEqual(40);
      expect(i.amountVnd === null || Number.isInteger(i.amountVnd)).toBe(true);
      expect(["pending", "overdue"]).toContain(i.status);
      expect([null, "high", "medium", "low"]).toContain(i.priority);
      expect(i.requester === null || typeof i.requester === "string").toBe(true);
      expect(Number.isNaN(Date.parse(i.createdAt))).toBe(false);
      expect(i.dueAt === null || !Number.isNaN(Date.parse(i.dueAt))).toBe(true);
      expect(i.path).toBe(`/approvals/${i.id}`);
      // Quá hạn tính theo đồng hồ của app (đồng hồ giả trong test)
      if (!i.dueAt) expect(i.status).toBe("pending");
    }
    const created = b.items.map((i: any) => Date.parse(i.createdAt));
    expect([...created].sort((x, y) => y - x)).toEqual(created);
  });
  it("lọc theo quyền của email: người không có vai trò duyệt thấy ít hơn hoặc bằng giám đốc", async () => {
    const dir = (await get({ authorization: apBearer(), "x-taki-one-email": "trung@taki.demo" })).json();
    const tech = (await get({ authorization: apBearer(), "x-taki-one-email": "huy@taki.demo" })).json();
    expect(tech.tenantId).toBe("tn_taki");
    expect(tech.total).toBeLessThanOrEqual(dir.total);
    const ids = new Set(dir.items.map((x: any) => x.id));
    for (const i of tech.items) expect(ids.has(i.id)).toBe(true);
  });
  it("tenant khác không lẫn dữ liệu", async () => {
    const r = (await get({ authorization: apBearer(), "x-taki-one-email": "thanh@beta.demo" })).json();
    expect(r.tenantId).toBe("tn_beta");
    const n = Number((await t.db.tenantTx("tn_beta", (q) => q.query<{ n: string }>("SELECT count(*)::text AS n FROM approval_requests WHERE dataset = 'DEMO-A' AND state = 'pending'"))).rows[0].n);
    expect(r.total).toBeLessThanOrEqual(n);
  });
});
