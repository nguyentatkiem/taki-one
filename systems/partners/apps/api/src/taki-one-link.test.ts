/** Test cầu nối TAKI ONE v1.6–v1.7 của hệ Đối tác: tìm kiếm, sự kiện (rỗng), nhận order.confirmed → inbox nguồn OrderConfirmed. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createTestApp, type TestApp } from "./testkit";

const SECRET = "9a".repeat(40);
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

const tok = (purpose: string, key = SECRET) => `Bearer ${createHmac("sha256", key).update(`${purpose}:partners`).digest("hex")}`;
const get = (url: string, purpose: string, email?: string, key?: string) => t.app.inject({ method: "GET", url, headers: { authorization: tok(purpose, key), ...(email ? { "x-taki-one-email": email } : {}) } });
const inbox = (event: unknown, email = "trung@taki.demo") => t.app.inject({ method: "POST", url: "/api/taki/v1/inbox", headers: { authorization: tok("inbox"), "x-taki-one-email": email }, payload: { event } });
const count = async (sql: string, p: unknown[] = []) => Number((await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>(sql, p))).rows[0].n);
const confirmed = (id: string, data: Record<string, any> = {}) => ({
  id,
  type: "order.confirmed",
  occurredAt: "2026-11-20T03:00:00.000Z",
  source: "orders",
  data: { orderId: "ord_x", code: "DH-9001", customer: { crmCustomerId: "CRM-CUS-901", name: "Công ty Mới (mô phỏng)", email: null, phone: null }, netAmountVnd: 20000000, partnerRef: "AP-DEMO", items: [{ lineId: "ol_1", sku: "SP-01", name: "Khoá Đào tạo AI", qty: 1, netVnd: 20000000 }], confirmedAt: "2026-11-20T03:00:00.000Z", ...data }
});

describe("Bảo vệ endpoint", () => {
  it("sai token 401, không có người xem 403, không có secret 404", async () => {
    expect((await get("/api/taki/v1/search?q=P-0", "search", "trung@taki.demo", "aa".repeat(40))).statusCode).toBe(401);
    expect((await get("/api/taki/v1/search?q=P-0", "summary", "trung@taki.demo")).statusCode).toBe(401);
    expect((await get("/api/taki/v1/events", "events")).statusCode).toBe(403);
    delete process.env.TAKI_ONE_SECRET;
    expect((await inbox(confirmed("orders:order.confirmed:z0"))).statusCode).toBe(404);
  });
});

describe("Tìm kiếm (mục 9)", () => {
  it("tìm đối tác theo mã và tên, có đường dẫn thật", async () => {
    const r = (await get("/api/taki/v1/search?q=P-002", "search", "trung@taki.demo")).json().items;
    expect(r.some((i: any) => i.type === "Đối tác" && i.title.startsWith("P-002") && i.path === "/partners/P-002")).toBe(true);
    const byName = (await get(`/api/taki/v1/search?q=${encodeURIComponent("An Phát")}`, "search", "trung@taki.demo")).json().items;
    expect(byName.some((i: any) => i.title.includes("An Phát"))).toBe(true);
  });
});

describe("Sự kiện (mục 10)", () => {
  it("hệ Đối tác chưa phát sự kiện: trả rỗng kèm con trỏ", async () => {
    const r = (await get("/api/taki/v1/events", "events", "trung@taki.demo")).json();
    expect(r.events).toEqual([]);
    expect(typeof r.cursor).toBe("string");
  });
});

describe("Nhận order.confirmed (mục 10)", () => {
  it("có coupon hợp lệ → ghi inbox nguồn, xử lý theo luồng sẵn có; nhận lại không ghi trùng", async () => {
    const ev = confirmed("orders:order.confirmed:ord_x");
    const r = await inbox(ev);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, result: "created" });
    expect(r.json().path).toBe("/attribution/DH-9001");
    expect(await count("SELECT count(*)::text AS n FROM source_event_inbox WHERE event_id = $1 AND producer = 'app05' AND event_type = 'OrderConfirmed'", [ev.id])).toBe(1);
    const lines = await count("SELECT count(*)::text AS n FROM order_lines WHERE order_id = 'DH-9001'");
    expect(lines).toBe(1);
    const again = await inbox(ev);
    expect(again.json().result).toBe("skipped");
    expect(await count("SELECT count(*)::text AS n FROM order_lines WHERE order_id = 'DH-9001'")).toBe(lines);
    expect(await count("SELECT count(*)::text AS n FROM source_event_inbox WHERE event_id = $1", [ev.id])).toBe(1);
  });
  it("không có mã giới thiệu hoặc mã không khớp coupon → skipped, không ghi gì", async () => {
    const before = await count("SELECT count(*)::text AS n FROM source_event_inbox");
    expect((await inbox(confirmed("orders:order.confirmed:ord_y", { code: "DH-9002", partnerRef: null }))).json().result).toBe("skipped");
    expect((await inbox(confirmed("orders:order.confirmed:ord_z", { code: "DH-9003", partnerRef: "KHONG-CO" }))).json().result).toBe("skipped");
    expect(await count("SELECT count(*)::text AS n FROM source_event_inbox")).toBe(before);
  });
  it("loại sự kiện khác bị bỏ qua; payload sai 422; email lạ 403", async () => {
    expect((await inbox({ id: "x:1", type: "payment.confirmed", data: {} })).json().result).toBe("skipped");
    expect((await inbox({ id: "x:2", type: "order.confirmed", data: { code: 1 } })).statusCode).toBe(422);
    expect((await inbox(confirmed("orders:order.confirmed:ord_w"), "khong-co@taki.demo")).statusCode).toBe(403);
  });
});
