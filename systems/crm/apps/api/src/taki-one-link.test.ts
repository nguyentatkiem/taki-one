/** Test cầu nối TAKI ONE v1.6–v1.7 của CRM: tìm kiếm, phát opportunity.won, nhận payment.confirmed → hoạt động trên khách. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createTestApp, type TestApp } from "./testkit";

const SECRET = "cd".repeat(40);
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

const tok = (purpose: string, key = SECRET) => `Bearer ${createHmac("sha256", key).update(`${purpose}:crm`).digest("hex")}`;
const get = (url: string, purpose: string, email?: string, key?: string) => t.app.inject({ method: "GET", url, headers: { authorization: tok(purpose, key), ...(email ? { "x-taki-one-email": email } : {}) } });
const inbox = (event: unknown, email = "trung@taki.demo") => t.app.inject({ method: "POST", url: "/api/taki/v1/inbox", headers: { authorization: tok("inbox"), "x-taki-one-email": email }, payload: { event } });
const epoch = Buffer.from(JSON.stringify({ at: "2020-01-01T00:00:00.000Z", k: "" })).toString("base64url");
const count = async (sql: string, p: unknown[] = []) => Number((await t.db.tenantTx("tn_taki", (q) => q.query<{ n: string }>(sql, p))).rows[0].n);
const pay = (id: string, data: Record<string, any>) => ({ id, type: "payment.confirmed", occurredAt: "2026-11-22T03:00:00.000Z", source: "orders", data: { receiptId: "rcpt_x", code: "TX-900", amountVnd: 30000000, orderCode: "DH-900", confirmedAt: "2026-11-22T03:00:00.000Z", ...data } });

describe("Bảo vệ endpoint", () => {
  it("sai token 401, token mục khác 401, không có người xem 403, không có secret 404", async () => {
    expect((await get("/api/taki/v1/search?q=OPP", "search", "trung@taki.demo", "aa".repeat(40))).statusCode).toBe(401);
    expect((await get("/api/taki/v1/search?q=OPP", "summary", "trung@taki.demo")).statusCode).toBe(401);
    expect((await get("/api/taki/v1/events", "events")).statusCode).toBe(403);
    expect((await get("/api/taki/v1/events", "events", "khong-co@taki.demo")).statusCode).toBe(403);
    delete process.env.TAKI_ONE_SECRET;
    expect((await inbox(pay("orders:payment.confirmed:x0", {}))).statusCode).toBe(404);
  });
});

describe("Tìm kiếm (mục 9)", () => {
  it("tìm cơ hội và báo giá theo mã", async () => {
    const opp = (await get("/api/taki/v1/search?q=OPP-101", "search", "trung@taki.demo")).json().items;
    expect(opp.some((i: any) => i.type === "Cơ hội" && i.path.startsWith("/opportunities/"))).toBe(true);
    const quote = (await get("/api/taki/v1/search?q=Q-101", "search", "trung@taki.demo")).json().items;
    expect(quote.some((i: any) => i.type === "Báo giá" && i.title.startsWith("Q-101"))).toBe(true);
  });
  it("Sales khác người phụ trách không thấy khách ngoài phạm vi", async () => {
    const mine = (await get("/api/taki/v1/search?q=H%E1%BA%A3i%20%C4%90%C4%83ng", "search", "minhanh@taki.demo")).json().items.filter((i: any) => i.type === "Khách hàng");
    expect(mine.length).toBeGreaterThan(0);
    const other = (await get("/api/taki/v1/search?q=H%E1%BA%A3i%20%C4%90%C4%83ng", "search", "tuan@taki.demo")).json().items.filter((i: any) => i.type === "Khách hàng");
    expect(other.length).toBe(0);
  });
});

describe("Phát opportunity.won (mục 10)", () => {
  it("lần đầu chỉ trả con trỏ; từ mốc cũ có sự kiện kèm báo giá đã chấp nhận", async () => {
    const first = (await get("/api/taki/v1/events", "events", "trung@taki.demo")).json();
    expect(first.events).toEqual([]);
    expect((await get(`/api/taki/v1/events?after=${first.cursor}`, "events", "trung@taki.demo")).json().events).toEqual([]);
    const all = (await get(`/api/taki/v1/events?after=${epoch}&limit=200`, "events", "trung@taki.demo")).json();
    const e101 = all.events.find((e: any) => e.data.code === "OPP-101");
    expect(e101.id).toMatch(/^crm:opportunity\.won:/);
    expect(e101.data.quote).toMatchObject({ code: "Q-101", status: "accepted" });
    expect(e101.data.quote.lines[0]).toMatchObject({ sku: "COACH-AI", qty: 1, taxState: "configured" });
    expect(e101.data.customer.email).toBe("lien.phan@haidang.example");
    expect(e101.data.path).toMatch(/^\/opportunities\//);
    // Cùng id khi đọc lại, không lặp sau con trỏ
    const again = (await get(`/api/taki/v1/events?after=${epoch}&limit=200`, "events", "trung@taki.demo")).json();
    expect(again.events.map((e: any) => e.id)).toEqual(all.events.map((e: any) => e.id));
    expect((await get(`/api/taki/v1/events?after=${all.cursor}`, "events", "trung@taki.demo")).json().events).toEqual([]);
  });
  it("Sales chỉ nhận cơ hội trong phạm vi", async () => {
    const all = (await get(`/api/taki/v1/events?after=${epoch}&limit=200`, "events", "trung@taki.demo")).json().events;
    const tuan = (await get(`/api/taki/v1/events?after=${epoch}&limit=200`, "events", "tuan@taki.demo")).json().events;
    expect(tuan.length).toBeLessThan(all.length);
    expect(tuan.some((e: any) => e.data.code === "OPP-101")).toBe(false);
  });
});

describe("Nhận payment.confirmed (mục 10)", () => {
  it("ghép theo cơ hội nguồn, ghi một hoạt động; nhận lại không ghi trùng", async () => {
    const ev = pay("orders:payment.confirmed:r1", { crmRef: "OPP-101", customer: { name: "Khác hẳn" } });
    const r = await inbox(ev);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, result: "created" });
    expect(r.json().message).toContain("crm_ref");
    expect(await count("SELECT count(*)::text AS n FROM activities WHERE event_id = $1 AND opportunity_id IS NOT NULL AND kind = 'note' AND status = 'done'", [ev.id])).toBe(1);
    const again = await inbox(ev);
    expect(again.json().result).toBe("skipped");
    expect(await count("SELECT count(*)::text AS n FROM activities WHERE event_id = $1", [ev.id])).toBe(1);
  });
  it("ghép theo MST, email, điện thoại", async () => {
    expect((await inbox(pay("orders:payment.confirmed:r2", { customer: { taxCode: "0109-999-001", name: "x" } }))).json().message).toContain("tax_code");
    expect((await inbox(pay("orders:payment.confirmed:r3", { customer: { email: "LIEN.PHAN@haidang.example", name: "x" } }))).json().message).toContain("email");
    expect((await inbox(pay("orders:payment.confirmed:r4", { customer: { phone: "0915 000 401", name: "x" } }))).json().message).toContain("phone");
  });
  it("không ghép được → skipped, không tạo khách, không ghi hoạt động", async () => {
    const before = await count("SELECT count(*)::text AS n FROM customers");
    const r = await inbox(pay("orders:payment.confirmed:r5", { customer: { name: "Công ty Không Tồn Tại", email: "ai@nowhere.example" } }));
    expect(r.json().result).toBe("skipped");
    expect(await count("SELECT count(*)::text AS n FROM customers")).toBe(before);
    expect(await count("SELECT count(*)::text AS n FROM activities WHERE event_id = 'orders:payment.confirmed:r5'")).toBe(0);
  });
  it("không ghép ra ngoài phạm vi người xem", async () => {
    const r = await inbox(pay("orders:payment.confirmed:r6", { crmRef: "OPP-101", customer: null }), "tuan@taki.demo");
    expect(r.json().result).toBe("skipped");
  });
  it("loại sự kiện khác bị bỏ qua; payload sai 422", async () => {
    expect((await inbox({ id: "x:1", type: "order.confirmed", data: {} })).json().result).toBe("skipped");
    expect((await inbox({ id: "x:2", type: "payment.confirmed", data: { code: 1 } })).statusCode).toBe(422);
  });
});
