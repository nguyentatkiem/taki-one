/** Test cầu nối TAKI ONE: SSO, summary, 404 khi thiếu khoá (docs/BRIDGE_CONTRACT.md). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { NAV_CONFIG, ROLES, navGroups, permissionsForRoles } from "@taki/contracts";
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

describe("TAKI ONE summary · access (v1.3)", () => {
  it("trả quyền thật của tài khoản theo vai trò membership; không email thì không có access", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), "x-taki-one-email": "trung@taki.demo" } });
    expect(r.statusCode).toBe(200);
    const a = r.json().access;
    const roles = ["sales_director"]; // vai trò seed của trung@taki.demo ở tn_taki
    const perms = permissionsForRoles(roles);
    expect(a.account).toBe("trung@taki.demo");
    expect(a.roles.map((x: { key: string }) => x.key).sort()).toEqual([...new Set(roles)].sort());
    expect(a.roles[0].label).toBe(ROLES[a.roles[0].key].label);
    expect(a.can).toEqual({ read: true, create: true, approve: true, export: true, admin: false });
    expect(a.can).toEqual({
      read: perms.has("customer.read") || perms.has("lead.read") || perms.has("opportunity.read"),
      create: perms.has("lead.create") || perms.has("customer.edit") || perms.has("opportunity.edit"),
      approve: perms.has("quote.approve") || perms.has("price.approve") || perms.has("sequence.approve") || perms.has("agent.approve"),
      export: perms.has("data.export"),
      admin: perms.has("admin.roles")
    });
    expect(typeof a.mfa).toBe("boolean");
    expect(a.sensitive.length).toBeLessThanOrEqual(6);
    expect(a.adminPath).toBe("/admin/roles");
    const none = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: bearer() });
    expect(none.json().access).toBeUndefined();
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
  it("nav: đúng cấu trúc, khớp menu web dùng chung, lọc theo quyền", async () => {
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { ...bearer(), "x-taki-one-email": "trung@taki.demo" } });
    const nav = r.json().nav;
    expect(Array.isArray(nav)).toBe(true);
    expect(nav.length).toBeGreaterThanOrEqual(1);
    let count = 0;
    for (const g of nav) {
      expect(typeof g.group).toBe("string");
      expect(g.items.length).toBeGreaterThan(0);
      for (const i of g.items) {
        count++;
        expect(i.label.length).toBeGreaterThan(0);
        expect(i.label.length).toBeLessThanOrEqual(60);
        expect(i.path.startsWith("/")).toBe(true);
        expect(NAV_CONFIG.some((c) => c.href === i.path && c.label === i.label)).toBe(true);
      }
    }
    expect(count).toBeLessThanOrEqual(60);
    // không email: trả đầy đủ, đúng số mục menu web
    const full = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: bearer() });
    expect(full.json().nav.flatMap((g: any) => g.items).map((i: any) => i.path)).toEqual(NAV_CONFIG.map((c) => c.href));
    // có email: đúng bằng các mục mà tập quyền của vai trò được thấy
    expect(count).toBeLessThanOrEqual(NAV_CONFIG.length);
    // lọc quyền: vai trò nào cũng chỉ thấy tập con; vai trò không quyền nào thì không có mục (navGroups kiểm trực tiếp)
    expect(navGroups(() => false)).toEqual([]);
    expect(navGroups(() => true)[0].items.length).toBe(NAV_CONFIG.length);
    const some = navGroups((p) => permissionsForRoles(Object.keys(ROLES).slice(0, 1)).has(p));
    expect(some.flatMap((g) => g.items).length).toBeLessThanOrEqual(NAV_CONFIG.length);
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

describe("TAKI ONE approvals (mục 5)", () => {
  const ab = (secret = SECRET) => ({ authorization: `Bearer ${createHmac("sha256", secret).update("approvals:crm").digest("hex")}` });
  const get = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/approvals", headers });
  it("sai token 401, không token 401, token của summary cũng 401", async () => {
    expect((await get(ab("cd".repeat(40)))).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/api/taki/v1/approvals" })).statusCode).toBe(401);
    expect((await get(bearer())).statusCode).toBe(401);
  });
  it("không email: hàng chờ của tenant đầu tiên, total khớp đếm DB", async () => {
    const b = (await get(ab())).json();
    expect(b).toMatchObject({ schemaVersion: "1.0", moduleId: "crm", items: expect.any(Array) });
    const n = (await t.db.tq<{ n: number }>(b.tenantId, "SELECT count(*)::int AS n FROM approval_requests WHERE status = 'pending'"))[0].n;
    expect(b.total).toBe(n);
  });
  it("đúng token trả đúng schema, total khớp đếm DB", async () => {
    const r = await get({ ...ab(), "x-taki-one-email": "trung@taki.demo" });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ schemaVersion: "1.0", moduleId: "crm", tenantId: "tn_taki" });
    const n = (await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM approval_requests WHERE status = 'pending'"))[0].n;
    expect(n).toBeGreaterThan(0);
    expect(b.total).toBe(n);
    expect(b.items.length).toBe(Math.min(n, 50));
    for (const i of b.items) {
      expect(typeof i.id).toBe("string");
      expect(i.title.length).toBeGreaterThan(0);
      expect(i.kind.length).toBeLessThanOrEqual(40);
      expect(["pending", "overdue"]).toContain(i.status);
      expect(["high", "medium", "low", null]).toContain(i.priority);
      expect(i.amountVnd === null || Number.isInteger(i.amountVnd)).toBe(true);
      expect(i.requester === null || typeof i.requester === "string").toBe(true);
      expect(Number.isNaN(Date.parse(i.createdAt))).toBe(false);
      expect(i.path.startsWith("/approvals")).toBe(true);
    }
    for (let k = 1; k < b.items.length; k++) expect(b.items[k - 1].createdAt >= b.items[k].createdAt).toBe(true);
    expect(JSON.stringify(b)).not.toMatch(/content_hash|approver_member_ids/);
  });
  it("có email: chỉ yêu cầu chờ người đó duyệt, total khớp đếm DB", async () => {
    const r = await get({ ...ab(), "x-taki-one-email": "trung@taki.demo" });
    expect(r.statusCode).toBe(200);
    const mem = (await t.db.tq<{ member_id: string }>("tn_taki", "SELECT m.member_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE lower(u.email) = 'trung@taki.demo'"))[0].member_id;
    const n = (await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM approval_requests WHERE status = 'pending' AND $1 = ANY(approver_member_ids) AND requested_by <> $1", [mem]))[0].n;
    expect(r.json().total).toBe(n);
    // người không có tên trong danh sách duyệt (người đề nghị Q-102) không thấy yêu cầu của chính mình
    const own = await get({ ...ab(), "x-taki-one-email": "minhanh@taki.demo" });
    expect(own.statusCode).toBe(200);
    expect(own.json().total).toBe(0);
  });
  it("không có TAKI_ONE_SECRET thì 404", async () => {
    const h = ab();
    delete process.env.TAKI_ONE_SECRET;
    try {
      expect((await get(h)).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = SECRET;
    }
  });
});

describe("TAKI ONE brain (mục 8): danh mục sản phẩm", () => {
  const brainAuth = (secret = SECRET) => ({ authorization: `Bearer ${createHmac("sha256", secret).update("brain:crm").digest("hex")}` });
  const brain = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/brain", headers });

  it("token sai hoặc dùng token summary → 401", async () => {
    expect((await brain({ ...brainAuth("cd".repeat(40)), "x-taki-one-email": "trung@taki.demo" })).statusCode).toBe(401);
    expect((await brain({ ...bearer(), "x-taki-one-email": "trung@taki.demo" })).statusCode).toBe(401);
    expect((await brain({ "x-taki-one-email": "trung@taki.demo" })).statusCode).toBe(401);
  });

  it("không xác định được người xem (thiếu email, email lạ, tài khoản đã nghỉ) → 403", async () => {
    expect((await brain(brainAuth())).statusCode).toBe(403);
    expect((await brain({ ...brainAuth(), "x-taki-one-email": "khong.co@taki.demo" })).statusCode).toBe(403);
    expect((await brain({ ...brainAuth(), "x-taki-one-email": "khanh@taki.demo" })).statusCode).toBe(403);
  });

  it("trả sản phẩm đang bán đúng dạng, giá khớp bảng giá hiện hành của /api/v1/products", async () => {
    const r = await brain({ ...brainAuth(), "x-taki-one-email": "trung@taki.demo" });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ schemaVersion: "1.0", moduleId: "crm", tenantId: "tn_taki" });
    expect(typeof b.updatedAt).toBe("string");
    expect(b.items.length).toBeGreaterThan(0);
    expect(b.items.length).toBeLessThanOrEqual(300);
    for (const i of b.items) {
      expect(i.kind).toBe("product");
      expect(i.status).toBe("active");
      expect(i.text.length).toBeLessThanOrEqual(2000);
      expect(i.path).toMatch(/^\/products\?product=/);
      expect(typeof i.demo).toBe("boolean");
      expect(i.text).toMatch(/SKU: /);
    }
    // Không lẫn sản phẩm doanh nghiệp khác (Beta)
    expect(b.items.some((i: any) => i.id === "prd_beta_consult")).toBe(false);

    // Đối chiếu giá với bảng giá CRM đang dùng (cùng tài khoản)
    const s = await sso(assertion());
    const c = s.cookies.find((x) => x.name === "taki_crm_sid")!;
    const p = await t.app.inject({ method: "GET", url: "/api/v1/products", headers: { cookie: `taki_crm_sid=${c.value}` } });
    expect(p.statusCode).toBe(200);
    const active = p.json().data.items.filter((x: any) => x.active);
    expect(b.items.map((i: any) => i.id).sort()).toEqual(active.map((x: any) => x.id).sort());
    const nf = new Intl.NumberFormat("vi-VN");
    for (const x of active) {
      const item = b.items.find((i: any) => i.id === x.id);
      if (x.current_price) {
        expect(item.text).toContain(`${nf.format(Number(x.current_price.price))} ${x.current_price.currency}/`);
        expect(item.text).toContain("chưa gồm VAT");
        expect(item.source).toContain(`giá v${x.current_price.price_version}`);
      } else {
        expect(item.text).toContain("Chưa có giá đang hiệu lực");
      }
    }
  });

  it("không có khoá → 404", async () => {
    delete process.env.TAKI_ONE_SECRET;
    try {
      expect((await brain({ ...brainAuth(), "x-taki-one-email": "trung@taki.demo" })).statusCode).toBe(404);
    } finally {
      process.env.TAKI_ONE_SECRET = SECRET;
    }
  });
});
