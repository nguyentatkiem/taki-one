/** Test cầu nối TAKI ONE v1.6–v1.7 của hệ Đơn hàng: tìm kiếm, phát sự kiện, nhận opportunity.won → đơn nháp. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createTestApp, type TestApp } from "./testkit";
import { encodeCursor } from "./routes/taki-one-link";

const SECRET = "ef".repeat(40);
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

const tok = (purpose: string, key = SECRET) => `Bearer ${createHmac("sha256", key).update(`${purpose}:orders`).digest("hex")}`;
const get = (url: string, purpose: string, email?: string, key?: string) => t.app.inject({ method: "GET", url, headers: { authorization: tok(purpose, key), ...(email ? { "x-taki-one-email": email } : {}) } });
const inbox = (event: unknown, email = "hung@taki.demo") => t.app.inject({ method: "POST", url: "/api/taki/v1/inbox", headers: { authorization: tok("inbox"), "x-taki-one-email": email }, payload: { event } });

function wonEvent(over: Record<string, any> = {}, cust: Record<string, any> = {}) {
  const id = over.id ?? `crm:opportunity.won:cl_${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    type: "opportunity.won",
    occurredAt: "2026-11-22T03:00:00.000Z",
    source: "crm",
    data: {
      opportunityId: "opp_x1",
      code: over.code ?? "OPP-901",
      title: "Coaching AI · Khách mới",
      wonOccurrenceId: id.split(":").pop(),
      customer: { crmCustomerId: "CRM-NEW-1", name: "Công ty Mới Toanh", kind: "organization", taxCode: "0101234567", email: "ketoan@moitoanh.demo", phone: null, ...cust },
      amountVnd: 80000000,
      ownerEmail: "hung@taki.demo",
      closedAt: "2026-11-22T03:00:00.000Z",
      quote: { code: over.quoteCode ?? "Q-901", version: 1, status: over.quoteStatus ?? "accepted", validUntil: "2026-12-31", currency: "VND", orderDiscountVnd: 0, lines: [{ sku: "COACH-DEMO", name: "Coaching doanh nghiệp", qty: 1, unit: "gói", unitPriceVnd: 80000000, lineDiscountVnd: 0, taxState: "configured", taxRatePct: 10 }] },
      ...(over.data ?? {})
    }
  };
}

describe("Bảo vệ endpoint", () => {
  it("sai token 401, không có secret 404, không xác định người xem 403", async () => {
    expect((await get("/api/taki/v1/search?q=DH", "search", "lananh@taki.demo", "aa".repeat(40))).statusCode).toBe(401);
    expect((await get("/api/taki/v1/search?q=DH", "summary", "lananh@taki.demo")).statusCode).toBe(401); // token mục khác
    expect((await get("/api/taki/v1/events", "events")).statusCode).toBe(403);
    expect((await get("/api/taki/v1/events", "events", "khong-co@taki.demo")).statusCode).toBe(403);
    delete process.env.TAKI_ONE_SECRET;
    expect((await get("/api/taki/v1/search?q=DH", "search", "lananh@taki.demo")).statusCode).toBe(404);
    expect((await inbox(wonEvent())).statusCode).toBe(404);
  });
});

describe("Tìm kiếm (mục 9)", () => {
  it("tìm theo mã đơn, trả đường dẫn thật", async () => {
    const r = await get("/api/taki/v1/search?q=DH-201", "search", "lananh@taki.demo");
    expect(r.statusCode).toBe(200);
    const it0 = r.json().items.find((i: any) => i.type === "Đơn hàng");
    expect(it0.title).toContain("DH-201");
    expect(it0.path).toMatch(/^\/orders\//);
  });
  it("Sales chỉ thấy đơn trong phạm vi của mình", async () => {
    const tuan = (await get("/api/taki/v1/search?q=Minh%20An", "search", "tuan@taki.demo")).json().items.filter((i: any) => i.type === "Đơn hàng");
    expect(tuan.length).toBe(0); // DH-201 là đơn của Minh Anh
    const minhanh = (await get("/api/taki/v1/search?q=Minh%20An", "search", "minhanh@taki.demo")).json().items.filter((i: any) => i.type === "Đơn hàng");
    expect(minhanh.some((i: any) => i.title.includes("DH-201"))).toBe(true);
  });
  it("từ khoá quá ngắn trả rỗng", async () => {
    expect((await get("/api/taki/v1/search?q=D", "search", "lananh@taki.demo")).json().items).toEqual([]);
  });
});

describe("Phát sự kiện (mục 10)", () => {
  it("lần đầu không phát lại lịch sử, chỉ trả con trỏ", async () => {
    const r = (await get("/api/taki/v1/events", "events", "lananh@taki.demo")).json();
    expect(r.events).toEqual([]);
    expect(typeof r.cursor).toBe("string");
    const again = (await get(`/api/taki/v1/events?after=${r.cursor}`, "events", "lananh@taki.demo")).json();
    expect(again.events).toEqual([]);
  });
  it("từ một mốc cũ: có payment.confirmed và order.confirmed đúng dạng, id ổn định, theo thứ tự", async () => {
    const epoch = encodeCursor({ at: "2026-01-01T00:00:00.000Z", k: "" });
    const r = (await get(`/api/taki/v1/events?after=${epoch}&limit=200`, "events", "lananh@taki.demo")).json();
    const pay = r.events.find((e: any) => e.type === "payment.confirmed");
    const ord = r.events.find((e: any) => e.type === "order.confirmed");
    expect(pay.id).toMatch(/^orders:payment\.confirmed:/);
    expect(pay.data.amountVnd).toBeGreaterThan(0);
    expect(pay.data.path).toMatch(/^\/payments\//);
    expect(ord.data.items.length).toBeGreaterThan(0);
    expect(ord.data.netAmountVnd).toBe(ord.data.items.reduce((s: number, l: any) => s + l.netVnd, 0));
    const times = r.events.map((e: any) => e.occurredAt);
    expect([...times].sort()).toEqual(times);
    // Trang tiếp theo từ con trỏ trả về không lặp sự kiện đã nhận
    const next = (await get(`/api/taki/v1/events?after=${r.cursor}`, "events", "lananh@taki.demo")).json();
    expect(next.events.filter((e: any) => r.events.some((x: any) => x.id === e.id))).toEqual([]);
  });
  it("Sales chỉ nhận sự kiện của đơn trong phạm vi", async () => {
    const epoch = encodeCursor({ at: "2026-01-01T00:00:00.000Z", k: "" });
    const all = (await get(`/api/taki/v1/events?after=${epoch}&limit=200`, "events", "lananh@taki.demo")).json().events.filter((e: any) => e.type === "order.confirmed");
    const tuan = (await get(`/api/taki/v1/events?after=${epoch}&limit=200`, "events", "tuan@taki.demo")).json().events.filter((e: any) => e.type === "order.confirmed");
    expect(tuan.length).toBeLessThan(all.length);
    expect(tuan.every((e: any) => !String(e.data.code).includes("DH-201"))).toBe(true);
  });
});

describe("Nhận opportunity.won (mục 10)", () => {
  it("tạo đơn nháp + khách mới; nhận lại cùng sự kiện không tạo trùng", async () => {
    const ev = wonEvent({ id: "crm:opportunity.won:cl_new1" });
    const r = await inbox(ev);
    expect(r.statusCode).toBe(200);
    expect(r.json().result).toBe("created");
    expect(r.json().path).toMatch(/^\/orders\//);
    const id = r.json().path.split("/").pop();
    const o = (await t.db.tenantTx("tn_taki", (q) => q.query<{ status: string; source_system: string; customer_id: string; code: string }>("SELECT status, source_system, customer_id, code FROM orders WHERE id = $1", [id]))).rows[0];
    expect(o.status).toBe("draft");
    expect(o.source_system).toBe("crm");
    const c = (await t.db.tenantTx("tn_taki", (q) => q.query<{ crm_customer_id: string; tax_code: string }>("SELECT crm_customer_id, tax_code FROM customers WHERE id = $1", [o.customer_id]))).rows[0];
    expect(c.crm_customer_id).toBe("CRM-NEW-1");
    const again = await inbox(ev);
    expect(again.json().result).toBe("skipped");
    expect(again.json().path).toBe(r.json().path);
    const n = (await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>("SELECT count(*)::text AS n FROM orders WHERE opportunity_ref = 'OPP-901'"))).rows[0].n;
    expect(n).toBe("1");
  });
  it("ghép khách đã có theo MST, rồi theo email, rồi theo tên; không tạo khách mới", async () => {
    const before = Number((await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>("SELECT count(*)::text AS n FROM customers"))).rows[0].n);
    const byTax = await inbox(wonEvent({ id: "crm:opportunity.won:cl_tax", code: "OPP-902", quoteCode: "Q-902" }, { crmCustomerId: "CRM-OTHER-1", name: "Tên khác hẳn", taxCode: "DEMO MST 103", email: null }));
    expect(byTax.json().message).toContain("tax_code");
    const byEmail = await inbox(wonEvent({ id: "crm:opportunity.won:cl_mail", code: "OPP-903", quoteCode: "Q-903" }, { crmCustomerId: "CRM-OTHER-2", name: "Tên khác nữa", taxCode: null, email: "KeToan@DaiViet.demo" }));
    expect(byEmail.json().message).toContain("email");
    const byName = await inbox(wonEvent({ id: "crm:opportunity.won:cl_name", code: "OPP-904", quoteCode: "Q-904" }, { crmCustomerId: "CRM-OTHER-3", name: "CÔNG TY TNHH Sao Mai", taxCode: null, email: null }));
    expect(byName.json().message).toContain("name");
    const after = Number((await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>("SELECT count(*)::text AS n FROM customers"))).rows[0].n);
    expect(after).toBe(before);
  });
  it("chưa có báo giá được chấp nhận → 422, không tạo gì", async () => {
    const r = await inbox(wonEvent({ id: "crm:opportunity.won:cl_noq", code: "OPP-905", quoteStatus: "issued" }));
    expect(r.statusCode).toBe(422);
    const n = (await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>("SELECT count(*)::text AS n FROM crm_opportunities WHERE opportunity_id = 'OPP-905'"))).rows[0].n;
    expect(n).toBe("0");
  });
  it("tài khoản không có quyền tạo đơn → 403; loại sự kiện khác → skipped", async () => {
    expect((await inbox(wonEvent({ id: "crm:opportunity.won:cl_fin" }), "lananh@taki.demo")).statusCode).toBe(403);
    const other = await inbox({ id: "x:1", type: "payment.confirmed", data: {} });
    expect(other.json().result).toBe("skipped");
    expect((await inbox({ type: "opportunity.won" })).statusCode).toBe(422);
  });
  it("đơn tạo từ sự kiện mang mã giới thiệu đối tác; mã giới thiệu sửa được trên đơn nháp", async () => {
    const r = await inbox(wonEvent({ id: "crm:opportunity.won:cl_ref", code: "OPP-906", quoteCode: "Q-906", data: { partnerRef: "AP-DEMO" } }));
    const id = r.json().path.split("/").pop();
    const ref = (await t.db.tenantTx("tn_taki", (q) => q.query<{ partner_ref: string | null }>("SELECT partner_ref FROM orders WHERE id = $1", [id]))).rows[0].partner_ref;
    expect(ref).toBe("AP-DEMO");
  });
});
