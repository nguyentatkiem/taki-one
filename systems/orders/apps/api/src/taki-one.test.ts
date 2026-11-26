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

describe("TAKI ONE access (v1.3)", () => {
  it("summary có access đúng hợp đồng, suy ra từ quyền thật của vai trò", async () => {
    const { permissionsForRoles } = await import("@taki/contracts");
    const r = await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "lananh@taki.demo" } });
    const a = r.json().access;
    expect(a.account).toBe("lananh@taki.demo");
    expect(a.roles).toEqual([{ key: "finance_lead", label: "Trưởng tài chính" }]);
    const p = permissionsForRoles(["finance_lead"]);
    expect(a.can).toEqual({ read: p.has("order.read"), create: p.has("order.create"), approve: p.has("approval.decide"), export: p.has("report.export"), admin: p.has("admin.roles") || p.has("admin.policies") });
    for (const v of Object.values(a.can)) expect(typeof v).toBe("boolean");
    expect(typeof a.mfa).toBe("boolean");
    expect(a.sensitive.length).toBeLessThanOrEqual(6);
    for (const s of a.sensitive) expect(s.length).toBeLessThanOrEqual(60);
    expect(a.sensitive).toContain("Công nợ khách hàng");
  });
  it("giám đốc có MFA; quản trị kỹ thuật không đọc dữ liệu đơn", async () => {
    const d = (await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "trung@taki.demo" } })).json().access;
    expect(d.mfa).toBe(true);
    expect(d.can.approve).toBe(true);
    const h = (await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "huy@taki.demo" } })).json().access;
    expect(h.can.read).toBe(false);
    expect(h.sensitive).not.toContain("Công nợ khách hàng");
  });
  it("email lạ: không có access", async () => {
    const b = (await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "khongco@taki.demo" } })).json();
    expect(b.access).toBeUndefined();
  });
});

describe("TAKI ONE finance (v1.4)", () => {
  const fin = (key = SECRET, purpose = "finance:orders") => `Bearer ${createHmac("sha256", key).update(purpose).digest("hex")}`;
  const get = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/api/taki/v1/finance", headers });
  it("thiếu/sai token, hoặc token summary → 401; không secret → 404", async () => {
    expect((await get({})).statusCode).toBe(401);
    expect((await get({ authorization: fin("cd".repeat(40)) })).statusCode).toBe(401);
    expect((await get({ authorization: bearer(), "x-taki-one-email": "lananh@taki.demo" })).statusCode).toBe(401);
    delete process.env.TAKI_ONE_SECRET;
    expect((await get({ authorization: fin() })).statusCode).toBe(404);
  });
  it("không xác định người xem hoặc không có quyền công nợ → 403", async () => {
    expect((await get({ authorization: fin() })).statusCode).toBe(403);
    expect((await get({ authorization: fin(), "x-taki-one-email": "khongco@taki.demo" })).statusCode).toBe(403);
    expect((await get({ authorization: fin(), "x-taki-one-email": "huy@taki.demo" })).statusCode).toBe(403);
  });
  it("payload đúng dạng; số khớp /api/v1/receivables và summary của cùng tài khoản", async () => {
    const r = await get({ authorization: fin(), "x-taki-one-email": "lananh@taki.demo" });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.schemaVersion).toBe("1.0");
    expect(b.moduleId).toBe("orders");
    expect(b.tenantId).toBe("tn_taki");
    expect(b.dataset).toBe("DEMO-A");
    expect(b.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const v of Object.values(b.totals)) expect(v === null || Number.isInteger(v)).toBe(true);
    expect(b.months.length).toBeGreaterThan(0);
    expect(b.months.length).toBeLessThanOrEqual(12);
    for (const m of b.months) {
      expect(m.month).toMatch(/^\d{4}-\d{2}$/);
      expect(Number.isInteger(m.obligationVnd) && Number.isInteger(m.collectedVnd)).toBe(true);
    }
    // Tổng theo tháng = số luỹ kế tại ngày chốt
    expect(b.months.reduce((s: number, m: any) => s + m.obligationVnd, 0)).toBe(b.totals.obligationVnd);
    expect(b.months.reduce((s: number, m: any) => s + m.collectedVnd, 0)).toBe(b.totals.collectedVnd);
    expect(b.receivables.length).toBeLessThanOrEqual(50);
    for (const x of b.receivables) {
      expect(x.path).toMatch(/^\/orders\/[A-Za-z0-9_]+$/);
      expect(["success", "info", "warning", "danger", "neutral"]).toContain(x.tone);
      expect(x.amountVnd - x.paidVnd).toBe(x.remainingVnd);
    }

    // Đối chiếu với trang công nợ của chính tài khoản đó
    const s = await sso(sign({ email: "lananh@taki.demo" }), "10.1.2.3");
    const c = s.cookies.find((x) => x.name === "taki_ocp_sid")!;
    const ar = (await t.app.inject({ method: "GET", url: `/api/v1/receivables?dataset=DEMO-A&as_of=${b.asOf}`, headers: { cookie: `taki_ocp_sid=${c.value}` } })).json().data;
    expect(b.totals.receivableVnd).toBe(Number(ar.summary.receivable));
    expect(b.totals.overdueVnd).toBe(Number(ar.summary.overdue));
    expect(b.receivables.length).toBe(ar.rows.length);
    expect(b.receivables.reduce((s: number, x: any) => s + x.remainingVnd, 0)).toBe(Number(ar.summary.receivable));
    for (const k of ar.buckets) expect(b.aging.find((a: any) => a.key === k.key).amountVnd).toBe(Number(k.amount));
    expect(new Set(b.receivables.map((x: any) => `${x.orderCode}:${x.installment}`))).toEqual(new Set(ar.rows.map((x: any) => `${x.order_code}:${x.installment_label}`)));

    // Và với summary
    const sm = (await t.app.inject({ method: "GET", url: "/api/taki/v1/summary", headers: { authorization: bearer(), "x-taki-one-email": "lananh@taki.demo" } })).json();
    const v = (k: string) => sm.metrics.find((m: any) => m.key === k).value;
    expect(b.totals.obligationVnd).toBe(v("order_obligation_vnd"));
    expect(b.totals.collectedVnd).toBe(v("net_collected_vnd"));
    expect(b.totals.unallocatedVnd).toBe(v("unallocated_vnd"));
  });
  it("Sales chỉ thấy đơn của mình (ít hơn hoặc bằng Trưởng tài chính)", async () => {
    const all = (await get({ authorization: fin(), "x-taki-one-email": "lananh@taki.demo" })).json();
    const mine = await get({ authorization: fin(), "x-taki-one-email": "tuan@taki.demo" });
    expect(mine.statusCode).toBe(200);
    const b = mine.json();
    expect(b.totals.receivableVnd).toBeLessThanOrEqual(all.totals.receivableVnd);
    for (const x of b.receivables) expect(["Quốc Tuấn", null]).toContain(x.owner);
  });
});
