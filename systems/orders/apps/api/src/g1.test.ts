/**
 * Test nhóm G1 Đơn hàng: AC01-AC05, AC06/AC13 phía đơn, AC26/AC27 (giải thích còn phải thu), quyền bản ghi, luồng OPP-210 đầy đủ,
 * danh sách /orders lọc DEMO-A khớp tổng đặc tả.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
let minhanh: Agent;
let hung: Agent;
let lananh: Agent;
let tuan: Agent;
let ngoc: Agent;

beforeAll(async () => {
  t = await createTestApp();
  minhanh = await t.login("minhanh@taki.demo");
  hung = await t.login("hung@taki.demo");
  lananh = await t.login("lananh@taki.demo");
  tuan = await t.login("tuan@taki.demo");
  ngoc = await t.login("ngoc@taki.demo");
}, 120_000);
afterAll(async () => {
  await t.close();
});

const DAY = 24 * 60;
async function relogin() {
  minhanh = await t.login("minhanh@taki.demo");
  hung = await t.login("hung@taki.demo");
  lananh = await t.login("lananh@taki.demo");
  tuan = await t.login("tuan@taki.demo");
}

describe("Danh sách /orders (M03, M34) và bộ lọc nhiều chiều", () => {
  it("lọc DEMO-A: tổng nghĩa vụ 254, thu ròng 144, phải thu 110, quá hạn 30 (đối soát nguồn)", async () => {
    const r = await lananh.get("/api/v1/orders?dataset=DEMO-A");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.items.map((i: any) => i.code)).toEqual(["DH-201", "DH-202", "DH-203", "DH-204"]);
    expect(d.totals.obligation).toBe("254000000");
    expect(d.totals.net_allocated).toBe("144000000");
    expect(d.totals.receivable).toBe("110000000");
    expect(d.totals.overdue).toBe("30000000");
    expect(d.totals.refunded).toBe("6000000");
    expect(d.totals.gross_allocated).toBe("150000000");
    expect(d.as_of).toBe("2026-11-23");
    const dh201 = d.items[0];
    expect([dh201.obligation, dh201.net_allocated, dh201.receivable]).toEqual(["114000000", "84000000", "30000000"]);
    expect([dh201.status, dh201.contract_status, dh201.payment_status, dh201.fulfillment_status]).toEqual(["confirmed", "signed", "partial", "in_progress"]);
  });
  it("drill-down từ dashboard: payment_status + overdue + dataset độc lập nhau", async () => {
    const r = await lananh.get("/api/v1/orders?payment_status=partial&overdue=1&dataset=DEMO-A");
    const d = r.json().data;
    expect(d.items.map((i: any) => i.code)).toEqual(["DH-202"]);
    expect(d.totals.overdue).toBe("10000000");
    const u = (await lananh.get("/api/v1/orders?payment_status=unpaid&dataset=DEMO-A")).json().data;
    expect(u.items.map((i: any) => i.code)).toEqual(["DH-204"]);
  });
  it("tìm không dấu, sort theo số tiền, phân trang có tổng", async () => {
    const s = (await lananh.get("/api/v1/orders?q=binh%20minh")).json().data;
    expect(s.items.map((i: any) => i.code)).toEqual(["DH-202"]);
    const sorted = (await lananh.get("/api/v1/orders?dataset=DEMO-A&sort=-receivable")).json().data;
    expect(sorted.items[0].code).toBe("DH-202");
    const p = await lananh.get("/api/v1/orders?dataset=DEMO-A&limit=2");
    expect(p.json().data.items).toHaveLength(2);
    expect(p.json().page.total).toBe(4);
    expect(p.json().page.next_cursor).toBeTruthy();
    expect(p.json().data.totals.obligation).toBe("254000000");
  });
  it("ngày chốt trước điều chỉnh: DH-201 còn nghĩa vụ 120 (as_of 2026-11-20)", async () => {
    const d = (await lananh.get("/api/v1/orders?dataset=DEMO-A&as_of=2026-11-20")).json().data;
    expect(d.as_of).toBe("2026-11-20");
    expect(d.items.find((i: any) => i.code === "DH-201").obligation).toBe("120000000");
  });
});

describe("Quyền bản ghi", () => {
  it("Sales tuan không thấy DH-201 của minhanh (404), danh sách chỉ đơn của mình", async () => {
    expect((await tuan.get("/api/v1/orders/DH-201")).statusCode).toBe(404);
    const codes = (await tuan.get("/api/v1/orders")).json().data.items.map((i: any) => i.code);
    expect(codes).toEqual(["DH-203", "DH-204"]);
  });
  it("vận hành my chỉ xem, không sửa/không điều chỉnh", async () => {
    const my = await t.login("my@taki.demo");
    expect((await my.get("/api/v1/orders/DH-201")).statusCode).toBe(200);
    const put = await my.put("/api/v1/orders/DH-201/lines", { expected_version: 2, lines: [{ sku: "X", name: "X", quantity: "1", unit: "gói", unit_price: "1" }] }, idem());
    expect(put.statusCode).toBe(403);
    const adj = await my.post("/api/v1/order-adjustments", { order_id: "ord_201", kind: "decrease", delta: "-1000000", reason: "Thử điều chỉnh", expected_version: 2 }, idem());
    expect(adj.statusCode).toBe(403);
  });
  it("quản trị kỹ thuật huy không thấy đơn", async () => {
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/orders")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/orders/ord_201")).statusCode).toBe(404);
    expect((await huy.get("/api/v1/crm/opportunities")).statusCode).toBe(403);
  });
  it("kế toán ngoc (chỉ pháp nhân TAKI) không thấy DH-205 của pháp nhân Đào tạo", async () => {
    expect((await ngoc.get("/api/v1/orders/DH-205")).statusCode).toBe(404);
    const codes = (await ngoc.get("/api/v1/orders")).json().data.items.map((i: any) => i.code);
    expect(codes).not.toContain("DH-205");
    expect(codes).toContain("DH-201");
  });
  it("Beta không thấy đơn TAKI dù cùng mã DH-201", async () => {
    const beta = await t.login("thanh@beta.demo");
    expect((await beta.get("/api/v1/orders/ord_201")).statusCode).toBe(404);
    const d = (await beta.get("/api/v1/orders?q=DH-201")).json().data;
    expect(d.items.map((i: any) => i.id)).toEqual(["ord_beta_201"]);
    expect((await beta.get("/api/v1/orders/DH-201")).json().data.id).toBe("ord_beta_201");
  });
  it("cơ hội CRM theo phạm vi: Sales thấy cơ hội của mình, trưởng nhóm thấy cả đội", async () => {
    const mine = (await minhanh.get("/api/v1/crm/opportunities")).json().data.items.map((i: any) => i.opportunity_id);
    expect(mine).toContain("OPP-206");
    expect(mine).toContain("OPP-210");
    expect(mine).not.toContain("OPP-207");
    const team = (await hung.get("/api/v1/crm/opportunities")).json().data.items.map((i: any) => i.opportunity_id);
    expect(team).toEqual(expect.arrayContaining(["OPP-206", "OPP-207", "OPP-208", "OPP-210"]));
  });
});

describe("Chi tiết DH-201 (M05, M35) và giải thích còn phải thu (AC26, AC27)", () => {
  it("bốn trục độc lập, sổ tiền 120 − 6 = 114, thu 90 − 6 = 84, còn 30; nếu không giảm nghĩa vụ thì 36", async () => {
    const r = await lananh.get("/api/v1/orders/DH-201");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.axes.status).toBe("confirmed");
    expect(d.axes.contract_status).toBe("signed");
    expect(d.axes.payment_status).toBe("partial");
    expect(d.axes.fulfillment_status).toBe("in_progress");
    expect(d.money.ledger.original).toBe("120000000");
    expect(d.money.ledger.adjustments_down).toBe("6000000");
    expect(d.money.ledger.obligation).toBe("114000000");
    expect(d.money.ledger.gross_allocated).toBe("90000000");
    expect(d.money.ledger.refunded).toBe("6000000");
    expect(d.money.ledger.net_allocated).toBe("84000000");
    expect(d.money.ledger.receivable).toBe("30000000");
    expect(d.explain.without_adjustment_receivable).toBe("36000000");
    expect(d.explain.adjustments.map((a: any) => a.code)).toEqual(["ADJ-201-01"]);
    expect(d.explain.refunds.map((x: any) => x.code)).toEqual(["RF-201"]);
    expect(d.contracts.map((c: any) => c.code)).toEqual(["HD-201", "PL-201-01"]);
    expect(d.versions.map((v: any) => v.kind)).toEqual(["confirmed", "adjusted"]);
    expect(d.timeline.length).toBeGreaterThan(3);
    expect(d.meta).toBeUndefined();
    expect(r.json().meta.version).toBe(2);
  });
});

describe("Tạo đơn từ CRM (M04)", () => {
  it("AC01: gửi lại cùng sự kiện OPP-201 trả cùng order_id, ghi log 'replayed'", async () => {
    const before = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM order_source_receipts WHERE source_key = 'tn_taki:crm:OPP-201:w1' AND outcome = 'replayed'");
    const a = await minhanh.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_201", accepted_quote_version: 2, customer_id: "cus_minhan" }, idem());
    const b = await minhanh.post("/api/v1/orders/from-opportunity", { opportunity_id: "OPP-201", accepted_quote_version: 2, customer_id: "cus_minhan", won_occurrence_id: "w1" }, idem());
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(a.json().data.order_id).toBe("ord_201");
    expect(b.json().data.order_id).toBe("ord_201");
    expect(a.json().data.replayed).toBe(true);
    const after = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM order_source_receipts WHERE source_key = 'tn_taki:crm:OPP-201:w1' AND outcome = 'replayed'");
    expect(after[0].n).toBe(before[0].n + 2);
    const n = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM orders WHERE source_key = 'tn_taki:crm:OPP-201:w1'");
    expect(n[0].n).toBe(1);
  });
  it("AC02: OPP-207 báo giá chờ duyệt và OPP-208 hết hạn bị chặn, nêu bản hợp lệ cần cung cấp", async () => {
    const p = await tuan.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_207", accepted_quote_version: 3, customer_id: "cus_vietlong" }, idem());
    expect(p.statusCode).toBe(422);
    expect(p.json().code).toBe("QUOTE_NOT_ACCEPTED");
    expect(p.json().detail).toMatch(/Q-207 v3 đang chờ duyệt/);
    expect(p.json().detail).toMatch(/đã được khách chấp nhận/);
    expect(p.json().safe_context.required.quote_code).toBe("Q-207");
    const e = await tuan.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_208", accepted_quote_version: 1, customer_id: "cus_haidang" }, idem());
    expect(e.statusCode).toBe(422);
    expect(e.json().code).toBe("QUOTE_NOT_ACCEPTED");
    expect(e.json().detail).toMatch(/hết hạn ngày 15\/11\/2026/);
    const v = await minhanh.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_206", accepted_quote_version: 1, customer_id: "cus_thanhcong" }, idem());
    expect(v.statusCode).toBe(422);
    expect(v.json().detail).toMatch(/Q-206 v2/);
    expect(v.json().safe_context.required.accepted_quote_version).toBe(2);
    const opps = (await hung.get("/api/v1/crm/opportunities")).json().data.items;
    expect(opps.find((o: any) => o.opportunity_id === "OPP-207").eligibility.ok).toBe(false);
    expect(opps.find((o: any) => o.opportunity_id === "OPP-210").eligibility.ok).toBe(true);
  });
  it("khách hàng không khớp cơ hội bị từ chối", async () => {
    const r = await minhanh.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_210", accepted_quote_version: 1, customer_id: "cus_minhan" }, idem());
    expect(r.statusCode).toBe(422);
  });
});

let ord206: { id: string; code: string };
describe("AC03 thuế chưa xác định (OPP-206)", () => {
  it("lưu nháp được, total null, tax_complete false; xác nhận/gửi duyệt bị TAX_NOT_CONFIGURED", async () => {
    const r = await minhanh.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_206", accepted_quote_version: 2, customer_id: "cus_thanhcong" }, idem());
    expect(r.statusCode).toBe(201);
    const d = r.json().data;
    ord206 = { id: d.order_id, code: d.code };
    expect(d.status).toBe("draft");
    expect(d.tax_complete).toBe(false);
    expect(d.total).toBeNull();
    const det = (await minhanh.get(`/api/v1/orders/${d.order_id}`)).json().data;
    expect(det.totals.total).toBeNull();
    expect(det.lines[0].tax_state).toBe("unknown");
    expect(det.lines[0].tax_amount).toBeNull();
    expect(det.lines[0].tax_label).toBe("Cần kế toán xác định");
    const sub = await minhanh.post(`/api/v1/orders/${d.order_id}/submit`, { expected_version: 1 }, idem());
    expect(sub.statusCode).toBe(422);
    expect(sub.json().code).toBe("TAX_NOT_CONFIGURED");
    const conf = await hung.post(`/api/v1/orders/${d.order_id}/confirm`, { expected_version: 1 }, idem());
    expect(conf.statusCode).toBe(422);
    expect(conf.json().code).toBe("TAX_NOT_CONFIGURED");
    // Gửi lại cùng sự kiện OPP-206 trả cùng đơn nháp
    const again = await minhanh.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_206", accepted_quote_version: 2, customer_id: "cus_thanhcong" }, idem());
    expect(again.json().data.order_id).toBe(d.order_id);
  });
  it("Sales không tự đặt thuế 0%; kế toán xác định thuế thì có tổng cuối", async () => {
    const put = await minhanh.put(`/api/v1/orders/${ord206.id}/lines`, { expected_version: 1, lines: [{ product_id: "prd_ai_impl", sku: "AIIMPL-DEMO", name: "Triển khai AI Agent cho doanh nghiệp", quantity: "1", unit: "dự án", unit_price: "150000000", tax_state: "exempt" }] }, idem());
    expect(put.statusCode).toBe(200);
    expect(put.json().data.totals.tax_complete).toBe(false);
    expect(put.json().meta.warnings.join(" ")).toMatch(/kế toán/);
    const deny = await minhanh.put(`/api/v1/orders/${ord206.id}/lines/1/tax`, { expected_version: 2, tax_state: "configured", tax_rate: "0.1", note: "Thử đặt thuế" }, idem());
    expect(deny.statusCode).toBe(403);
    const ok = await ngoc.put(`/api/v1/orders/${ord206.id}/lines/1/tax`, { expected_version: 2, tax_state: "configured", tax_rate: "0.1", note: "Kế toán xác nhận thuế suất 10% (minh hoạ)" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.total).toBe("165000000");
    expect(ok.json().data.tax_complete).toBe(true);
  });
  it("huỷ đơn nháp chưa có tiền có lý do + audit", async () => {
    const c = await minhanh.post(`/api/v1/orders/${ord206.id}/cancel`, { reason: "Khách chưa chốt phạm vi triển khai", expected_version: 3 }, idem());
    expect(c.statusCode).toBe(200);
    expect(c.json().data.status).toBe("cancelled");
    const a = await t.db.tq("tn_taki", "SELECT reason FROM audit_events WHERE object_id = $1 AND action = 'order.cancelled'", [ord206.id]);
    expect(a[0].reason).toBe("Khách chưa chốt phạm vi triển khai");
  });
  it("đơn đã có tiền không huỷ được (dùng huỷ phần còn lại)", async () => {
    const c = await lananh.post("/api/v1/orders/ord_203/cancel", { reason: "Thử huỷ đơn đã thu", expected_version: 1 }, idem());
    expect(c.statusCode).toBe(409);
    expect(c.json().detail).toMatch(/cancel_remaining|Huỷ phần còn lại/);
  });
});

let ord210: { id: string; code: string };
describe("Luồng OPP-210 đầy đủ: tạo → sửa (AC04, AC05) → hết hạn báo giá chặn (AC02) → gửi duyệt → hung duyệt → đã xác nhận", () => {
  it("tạo đơn nháp 25 triệu từ Q-210 v1", async () => {
    const r = await minhanh.post("/api/v1/orders/from-opportunity", { opportunity_id: "OPP-210", accepted_quote_version: 1, customer_id: "cus_saomai" }, idem());
    expect(r.statusCode).toBe(201);
    const d = r.json().data;
    ord210 = { id: d.order_id, code: d.code };
    expect(d.code).toMatch(/^DH-2\d\d$/);
    expect(d.total).toBe("25000000");
    expect(d.tax_complete).toBe(true);
    const det = (await minhanh.get(`/api/v1/orders/${ord210.code}`)).json().data;
    expect(det.source.quote_ref).toBe("Q-210");
    expect(det.source.receipts.map((x: any) => x.outcome)).toEqual(["created"]);
    expect(det.actions.submit).toBeNull();
  });
  it("AC04: hai người sửa cùng phiên bản: một 200, một 409 kèm phiên bản và dữ liệu hiện tại", async () => {
    const lines = (n: string) => [{ product_id: "prd_workshop", sku: "WORKSHOP-DEMO", name: n, quantity: "1", unit: "buổi", unit_price: "22727273" }];
    const [a, b] = await Promise.all([
      minhanh.put(`/api/v1/orders/${ord210.id}/lines`, { expected_version: 1, lines: lines("Workshop AI nội bộ (Minh Anh sửa)") }, idem()),
      hung.put(`/api/v1/orders/${ord210.id}/lines`, { expected_version: 1, lines: lines("Workshop AI nội bộ (Đức Hùng sửa)") }, idem())
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const lost = a.statusCode === 409 ? a : b;
    expect(lost.json().code).toBe("VERSION_CONFLICT");
    expect(lost.json().current_version).toBe(2);
    expect(lost.json().safe_context.current.lines[0].name).toMatch(/sửa\)$/);
    const det = (await minhanh.get(`/api/v1/orders/${ord210.id}`)).json().data;
    expect(det.version).toBe(2);
  });
  it("AC05: nhiều dòng + giảm toàn đơn: tổng dòng = tổng đơn, phần giảm phân bổ đủ theo phần dư lớn nhất", async () => {
    const r = await minhanh.put(`/api/v1/orders/${ord210.id}/lines`, {
      expected_version: 2,
      order_discount: "1000001",
      lines: [
        { product_id: "prd_workshop", sku: "WORKSHOP-DEMO", name: "Workshop AI nội bộ", quantity: "1", unit: "buổi", unit_price: "22727273" },
        { product_id: "prd_onboard", sku: "ONBOARD-DEMO", name: "Khởi động đội ngũ", quantity: "1", unit: "đợt", unit_price: "3333333" },
        { product_id: "prd_support", sku: "SUPPORT-DEMO", name: "Hỗ trợ triển khai", quantity: "3", unit: "gói", unit_price: "1111111", line_discount: "1" }
      ]
    }, idem());
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const sumLines = d.lines.reduce((s: bigint, l: any) => s + BigInt(l.total), 0n);
    expect(sumLines.toString()).toBe(d.totals.total);
    const shares = d.lines.reduce((s: bigint, l: any) => s + BigInt(l.order_discount_share), 0n);
    expect(shares.toString()).toBe("1000001");
    expect(d.lines.every((l: any) => l.tax_state === "configured")).toBe(true);
    expect(d.version).toBe(3);
  });
  it("AC02: tua đồng hồ qua hạn báo giá Q-210 (30/11): gửi duyệt bị chặn, nêu bản hợp lệ", async () => {
    t.clock.advance(8 * DAY);
    await relogin();
    const s = await minhanh.post(`/api/v1/orders/${ord210.id}/submit`, { expected_version: 3 }, idem());
    expect(s.statusCode).toBe(422);
    expect(s.json().code).toBe("QUOTE_NOT_ACCEPTED");
    expect(s.json().detail).toMatch(/Q-210 v1 đã hết hạn ngày 30\/11\/2026/);
    t.clock.advance(-8 * DAY);
    await relogin();
  });
  it("gửi duyệt tạo phê duyệt order_confirm gắn hash; quá hạn báo giá thì xác nhận cũng bị chặn", async () => {
    const s = await minhanh.post(`/api/v1/orders/${ord210.id}/submit`, { expected_version: 3 }, idem());
    expect(s.statusCode).toBe(200);
    expect(s.json().data.status).toBe("pending_approval");
    expect(s.json().data.version).toBe(4);
    expect(s.json().data.approval.code).toMatch(/^AP-/);
    t.clock.advance(8 * DAY);
    await relogin();
    const c = await hung.post(`/api/v1/orders/${ord210.id}/confirm`, { expected_version: 4 }, idem());
    expect(c.statusCode).toBe(422);
    expect(c.json().code).toBe("QUOTE_NOT_ACCEPTED");
    t.clock.advance(-8 * DAY);
    await relogin();
  });
  it("người lập (minhanh) không tự duyệt: 403 + audit denied", async () => {
    const det = (await minhanh.get(`/api/v1/orders/${ord210.id}`)).json().data;
    const ap = det.pending_confirm;
    expect(ap).toBeTruthy();
    const r = await minhanh.post(`/api/v1/approvals/${ap.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, idem());
    expect(r.statusCode).toBe(403);
    const denied = await t.db.tq("tn_taki", "SELECT outcome FROM audit_events WHERE object_id = $1 AND action = 'approval.decide_denied'", [ap.id]);
    expect(denied.length).toBeGreaterThan(0);
  });
  it("hung duyệt → đơn đã xác nhận với snapshot bất biến + hash, outbox OrderConfirmed", async () => {
    const det = (await hung.get(`/api/v1/orders/${ord210.id}`)).json().data;
    const ap = det.pending_confirm;
    expect(ap.can_decide).toBe(true);
    const r = await hung.post(`/api/v1/approvals/${ap.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, idem());
    expect(r.statusCode).toBe(200);
    const o = (await hung.get(`/api/v1/orders/${ord210.id}`)).json().data;
    expect(o.status).toBe("confirmed");
    expect(o.version).toBe(5);
    expect(o.confirmed_hash).toBe(ap.content_hash);
    expect(o.confirmed_by.id).toBe("mem_hung");
    expect(o.money.ledger.obligation).toBe(o.totals.total);
    expect(o.axes.payment_status).toBe("unpaid");
    const v = o.versions.find((x: any) => x.kind === "confirmed");
    expect(v.version).toBe(5);
    expect(v.content_hash).toBe(o.confirmed_hash);
    const ob = await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM outbox_events WHERE type = 'OrderConfirmed' AND aggregate_id = $1", [ord210.id]);
    expect(ob.rows[0].n).toBe(1);
    // Đơn đã xác nhận không sửa dòng trực tiếp
    const put = await minhanh.put(`/api/v1/orders/${ord210.id}/lines`, { expected_version: 5, lines: [{ sku: "X", name: "X", quantity: "1", unit: "gói", unit_price: "1" }] }, idem());
    expect(put.statusCode).toBe(409);
    // Sổ DEMO-A không đổi vì đơn mới ở bộ dữ liệu khác
    const demo = (await lananh.get("/api/v1/orders?dataset=DEMO-A")).json().data;
    expect(demo.totals.obligation).toBe("254000000");
  });
});

describe("Cơ hội mở lại rồi chốt lại (OPP-203 lần thắng w2) và tách người đề nghị khi xác nhận", () => {
  let ordNew: { id: string; code: string };
  it("không tự sinh đơn trùng: 409 kèm đơn hiện có để chọn điều chỉnh hay giao dịch mới", async () => {
    const r = await tuan.post("/api/v1/orders/from-opportunity", { opportunity_id: "OPP-203", won_occurrence_id: "w2", accepted_quote_version: 2, customer_id: "cus_anphat" }, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().safe_context.existing_orders.map((o: any) => o.code)).toEqual(["DH-203"]);
    expect(r.json().safe_context.options).toEqual(["adjust_existing", "new_transaction"]);
    const noReason = await hung.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_203_w2", accepted_quote_version: 2, customer_id: "cus_anphat", force_new_transaction: true }, idem());
    expect(noReason.statusCode).toBe(422);
  });
  it("trưởng nhóm tạo giao dịch mới có lý do; người tạo/người phụ trách không tự xác nhận (audit denied)", async () => {
    const c = await hung.post("/api/v1/orders/from-opportunity", { opportunity_id: "crm_opp_203_w2", accepted_quote_version: 2, customer_id: "cus_anphat", force_new_transaction: true, reason: "Khách mua thêm 1 buổi workshop, hợp đồng riêng" }, idem());
    expect(c.statusCode).toBe(201);
    ordNew = { id: c.json().data.order_id, code: c.json().data.code };
    const s = await tuan.post(`/api/v1/orders/${ordNew.id}/submit`, { expected_version: 1 }, idem());
    expect(s.statusCode).toBe(200);
    const self = await hung.post(`/api/v1/orders/${ordNew.id}/confirm`, { expected_version: 2 }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const den = await t.db.tq("tn_taki", "SELECT outcome FROM audit_events WHERE object_id = $1 AND action = 'order.confirm_denied'", [ordNew.id]);
    expect(den[0].outcome).toBe("denied");
    const det = (await tuan.get(`/api/v1/orders/${ordNew.id}`)).json().data;
    const own = await tuan.post(`/api/v1/approvals/${det.pending_confirm.id}/decisions`, { decision: "approved", expected_version: det.pending_confirm.version, content_hash: det.pending_confirm.content_hash }, idem());
    expect(own.statusCode).toBe(403);
    const ok = await lananh.post(`/api/v1/orders/${ordNew.id}/confirm`, { expected_version: 2 }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.status).toBe("confirmed");
    expect(ok.json().data.total ?? ok.json().data.totals.total).toBe("20000000");
  });
});

describe("Điều chỉnh DH-201 (AC06, AC13 phía đơn)", () => {
  let adj: any;
  it("xem trước: giảm 4 triệu → lịch đợt 3 từ 24 xuống 20; giảm vượt số đã thu bị chặn", async () => {
    const p = (await minhanh.get("/api/v1/orders/ord_201/adjustment-preview?kind=decrease&delta=-4000000")).json().data;
    expect(p.ok).toBe(true);
    expect(p.obligation_after).toBe("110000000");
    expect(p.schedule_after.map((i: any) => i.amount)).toEqual(["60000000", "30000000", "20000000"]);
    expect(p.refunds.map((r: any) => r.code)).toEqual(["RF-201"]);
    const over = (await minhanh.get("/api/v1/orders/ord_201/adjustment-preview?kind=decrease&delta=-31000000")).json().data;
    expect(over.ok).toBe(false);
    expect(over.error).toMatch(/hoàn tiền|dư có/);
    const r = await tuan.post("/api/v1/order-adjustments", { order_id: "ord_203", kind: "decrease", delta: "-5000000", reason: "Giảm phạm vi đã thu đủ", expected_version: 1 }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().detail).toMatch(/Giảm vượt số đã thu/);
  });
  it("Sales lập điều chỉnh chờ duyệt (ADJ-201-02) gắn phê duyệt theo hạn mức", async () => {
    const r = await minhanh.post("/api/v1/order-adjustments", { order_id: "ord_201", kind: "decrease", delta: "-4000000", reason: "Bớt 1 buổi coaching theo đề nghị của khách", expected_version: 2, amendment_contract_id: "PL-201-01" }, idem());
    expect(r.statusCode).toBe(201);
    adj = r.json().data;
    expect(adj.code).toBe("ADJ-201-02");
    expect(adj.status).toBe("pending_approval");
    expect(adj.approval.approver_roles).toEqual(["finance_lead"]);
    const dup = await minhanh.post("/api/v1/order-adjustments", { order_id: "ord_201", kind: "decrease", delta: "-1000000", reason: "Điều chỉnh thứ hai", expected_version: 2 }, idem());
    expect(dup.statusCode).toBe(409);
  });
  it("AC06: người lập không tự duyệt điều chỉnh, có audit denied", async () => {
    const ap = (await minhanh.get(`/api/v1/approvals/${adj.approval.id}`)).json().data;
    const r = await minhanh.post(`/api/v1/approvals/${adj.approval.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, idem());
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe("SEGREGATION_VIOLATION");
    const den = await t.db.tq("tn_taki", "SELECT outcome FROM audit_events WHERE object_id = $1 AND action = 'approval.decide_denied'", [adj.approval.id]);
    expect(den[0].outcome).toBe("denied");
    const st = await t.db.tq("tn_taki", "SELECT current_obligation FROM orders WHERE id = 'ord_201'");
    expect(String(st[0].current_obligation)).toMatch(/^114000000/);
  });
  it("AC13: trưởng tài chính duyệt → nghĩa vụ, phiên bản đơn, lịch mới đúng tổng, read model cập nhật cùng transaction", async () => {
    const ap = (await lananh.get(`/api/v1/approvals/${adj.approval.id}`)).json().data;
    expect(ap.stale).toBe(false);
    const r = await lananh.post(`/api/v1/approvals/${adj.approval.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, idem());
    expect(r.statusCode).toBe(200);
    const o = (await lananh.get("/api/v1/orders/DH-201")).json().data;
    expect(o.version).toBe(3);
    expect(o.money.ledger.obligation).toBe("110000000");
    expect(o.money.ledger.receivable).toBe("26000000");
    expect(o.money.ledger.net_allocated).toBe("84000000");
    expect(o.money.schedule_version).toBe(4);
    expect(o.money.installments.map((i: any) => i.amount)).toEqual(["60000000", "30000000", "20000000"]);
    expect(o.adjustments.find((a: any) => a.code === "ADJ-201-02").status).toBe("approved");
    expect(o.versions.map((v: any) => [v.version, v.kind])).toEqual([[1, "confirmed"], [2, "adjusted"], [3, "adjusted"]]);
    expect(o.explain.adjustments.map((a: any) => a.code)).toEqual(["ADJ-201-01", "ADJ-201-02"]);
    const db = await t.db.tq<{ current_obligation: string }>("tn_taki", "SELECT current_obligation FROM orders WHERE id = 'ord_201'");
    expect(String(db[0].current_obligation)).toMatch(/^110000000/);
    const sched = await t.db.tq<{ version: number; status: string; total: string }>("tn_taki", "SELECT version, status, total FROM payment_schedule_versions WHERE order_id = 'ord_201' ORDER BY version");
    expect(sched.map((s) => [s.version, s.status])).toEqual([[1, "superseded"], [2, "superseded"], [3, "cancelled"], [4, "active"]]);
    const ap305 = await t.db.tq<{ state: string }>("tn_taki", "SELECT state FROM approval_requests WHERE id = 'apr_305'");
    expect(ap305[0].state).toBe("expired");
    const ob = await t.db.system.query<{ type: string }>("SELECT type FROM outbox_events WHERE aggregate_id = 'ord_201' AND type IN ('OrderAdjusted','PaymentBalanceChanged')");
    expect(ob.rows.map((x) => x.type).sort()).toEqual(["OrderAdjusted", "PaymentBalanceChanged"]);
    // Tổng DEMO-A theo danh sách đổi đúng một điều chỉnh
    const demo = (await lananh.get("/api/v1/orders?dataset=DEMO-A")).json().data;
    expect(demo.totals.obligation).toBe("250000000");
    expect(demo.totals.receivable).toBe("106000000");
  });
});
