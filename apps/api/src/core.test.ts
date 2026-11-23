/** Test nền: đăng nhập/MFA, cách ly doanh nghiệp, quyền theo vai trò, DEMO-A từ DB (AC38), bất biến tiền ở DB, webhook (AC18/AC19). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_A_EXPECTED, DEMO_PASSWORD } from "@taki/fixtures";
import { createTestApp, idem, type TestApp } from "./testkit";
import { loadBookTotals, loadOrderMoney, lockReceipt, nextCode } from "./lib/ledger";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

describe("Đăng nhập và phiên", () => {
  it("sai mật khẩu và email không tồn tại trả cùng thông điệp", async () => {
    const a = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "lananh@taki.demo", password: "sai" } });
    const b = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "khongco@taki.demo", password: "sai" } });
    expect(a.statusCode).toBe(401);
    expect(a.json().detail).toBe(b.json().detail);
  });
  it("tài khoản bật MFA chưa có phiên trước bước mã", async () => {
    const r = await t.app.inject({ method: "POST", url: "/api/v1/auth/session", payload: { email: "trung@taki.demo", password: DEMO_PASSWORD } });
    expect(r.json().data.mfa_required).toBe(true);
    expect(r.cookies.find((c) => c.name === "taki_ocp_sid")).toBeUndefined();
  });
  it("/me trả vai trò, phạm vi, pháp nhân", async () => {
    const la = await t.login("lananh@taki.demo");
    const me = (await la.get("/api/v1/me")).json().data.current;
    expect(me.roles).toEqual(["finance_lead"]);
    expect(me.scope).toBe("legal_entity");
    expect(me.legal_entities.map((l: any) => l.id).sort()).toEqual(["le_edu", "le_taki"]);
    const ngoc = await t.login("ngoc@taki.demo");
    expect((await ngoc.get("/api/v1/me")).json().data.current.legal_entities.map((l: any) => l.id)).toEqual(["le_taki"]);
  });
});

describe("DEMO-A tính từ DB (AC38)", () => {
  it("tổng sổ khớp đặc tả: 254 / 144 / 110 / 30 / 149", async () => {
    const r = await t.db.tenantTx("tn_taki", (q) => loadBookTotals(q, { legalEntityIds: ["le_taki", "le_edu"], datasets: ["DEMO-A"], asOf: "2026-11-23" }));
    expect(r.totals.order_count).toBe(4);
    expect(r.totals.original).toBe(DEMO_A_EXPECTED.original);
    expect(r.totals.obligation).toBe(DEMO_A_EXPECTED.obligation);
    expect(r.totals.gross_allocated).toBe(DEMO_A_EXPECTED.gross_allocated);
    expect(r.totals.refunded_allocated).toBe(DEMO_A_EXPECTED.refunded);
    expect(r.totals.net_allocated).toBe(DEMO_A_EXPECTED.net_allocated);
    expect(r.totals.receivable).toBe(DEMO_A_EXPECTED.receivable);
    expect(r.totals.overdue).toBe(DEMO_A_EXPECTED.overdue);
    expect(r.totals.not_due).toBe(DEMO_A_EXPECTED.not_due);
    expect(r.totals.confirmed_receipts).toBe(DEMO_A_EXPECTED.confirmed_receipts);
    expect(r.totals.net_receipts_book).toBe(DEMO_A_EXPECTED.net_receipts_book);
    expect(r.totals.unallocated).toBe(DEMO_A_EXPECTED.unallocated);
    expect(r.totals.pending_unconfirmed).toBe(DEMO_A_EXPECTED.pending_unconfirmed);
  });
  it("RF-205 và GATE-001 tách riêng, không cộng vào DEMO-A", async () => {
    const sc = await t.db.tenantTx("tn_taki", (q) => loadBookTotals(q, { legalEntityIds: ["le_taki", "le_edu"], datasets: ["SCENARIO"], asOf: "2026-11-23" }));
    expect(sc.totals.order_count).toBe(1);
    expect(sc.totals.obligation).toBe("10000000");
  });
  it("DH-201: lịch 60/30/24, đợt 2 còn 6 triệu; DH-202 quá hạn 10 triệu 8 ngày", async () => {
    const m = await t.db.tenantTx("tn_taki", (q) => loadOrderMoney(q, ["ord_201", "ord_202"], "2026-11-23"));
    expect(m.get("ord_201")!.installments.map((i) => [i.amount, i.allocated_net, i.remaining])).toEqual([["60000000", "60000000", "0"], ["30000000", "24000000", "6000000"], ["24000000", "0", "24000000"]]);
    expect(m.get("ord_202")!.overdue).toBe("10000000");
    expect(m.get("ord_202")!.installments[0].days_overdue).toBe(8);
  });
});

describe("Bất biến tiền ở tầng DB", () => {
  it("phân bổ vượt số dư khoản thu bị DB từ chối dù bỏ qua domain service", async () => {
    await expect(
      t.db.tenantTx("tn_taki", (q) => q.query("INSERT INTO allocations (id, tenant_id, legal_entity_id, code, receipt_id, order_id, amount, currency, entry_type, status, effective_date, proposed_by, created_at) VALUES ('alc_x','tn_taki','le_taki','AL-X','rcpt_tx005','ord_202','6000000','VND','allocate','posted','2026-11-23','mem_thuha',now())"))
    ).rejects.toThrow(/TAKI_INVARIANT/);
  });
  it("sửa số tiền bút toán đã ghi bị từ chối", async () => {
    await expect(t.db.tenantTx("tn_taki", (q) => q.query("UPDATE allocations SET amount = 1 WHERE id = 'alc_001'"))).rejects.toThrow(/TAKI_INVARIANT/);
  });
  it("lịch thu lệch nghĩa vụ không lưu được (AC14)", async () => {
    await expect(t.db.tenantTx("tn_taki", (q) => q.query("UPDATE installments SET amount = 25000000 WHERE id = 'inst_201_v2_3'"))).rejects.toThrow(/TAKI_INVARIANT/);
  });
  it("khoản chờ kiểm tra có số khả dụng 0", async () => {
    const s = await t.db.tenantTx("tn_taki", (q) => lockReceipt(q, "rcpt_tx006"));
    expect(s.balance.available_to_allocate).toBe("0");
  });
  it("số chứng từ cấp theo pháp nhân, tiếp nối mã đã có", async () => {
    const code = await t.db.tenantTx("tn_taki", (q) => nextCode(q, "tn_taki", "le_taki", "order"));
    expect(code).toBe("DH-206");
  });
  it("audit append-only: runtime role không sửa được", async () => {
    await expect(t.db.tenantTx("tn_taki", (q) => q.query("UPDATE audit_events SET summary = 'x'"))).rejects.toThrow();
  });
});

describe("Cách ly doanh nghiệp", () => {
  it("Beta có đơn cùng mã DH-201 nhưng không thấy dữ liệu TAKI và ngược lại", async () => {
    const taki = await t.db.tq("tn_taki", "SELECT id FROM orders WHERE code = 'DH-201'");
    const beta = await t.db.tq("tn_beta", "SELECT id FROM orders WHERE code = 'DH-201'");
    expect(taki.map((r) => r.id)).toEqual(["ord_201"]);
    expect(beta.map((r) => r.id)).toEqual(["ord_beta_201"]);
    const none = await t.db.tq("tn_beta", "SELECT id FROM receipts");
    expect(none.length).toBe(0);
  });
});

describe("Webhook (AC18, AC19)", () => {
  const ev = { id: "evt_core_1", type: "transaction.succeeded", merchant_account: "BANK-DEMO-TAKI", data: { external_transaction_id: "BNK-CORE-1", amount: "1000000" } };
  it("sai chữ ký bị từ chối, không ghi inbox nhận, log không chứa bí mật", async () => {
    const r = await t.webhook("bank_demo", ev, { badSignature: true });
    expect(r.statusCode).toBe(401);
    const rows = await t.db.system.query<{ status: string; payload: any }>("SELECT status, payload FROM webhook_inbox WHERE provider = 'bank_demo' AND status = 'rejected'");
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.rows)).not.toContain(t.config.webhookSecrets.bank_demo);
  });
  it("quá hạn thời gian bị từ chối (chống replay)", async () => {
    expect((await t.webhook("bank_demo", { ...ev, id: "evt_core_old" }, { ageSeconds: 3600 })).statusCode).toBe(401);
  });
  it("gửi lặp trả trạng thái cũ, chỉ một bản ghi inbox", async () => {
    const a = await t.webhook("bank_demo", ev);
    const b = await t.webhook("bank_demo", ev);
    expect(a.statusCode).toBe(202);
    expect(b.statusCode).toBe(200);
    expect(b.json().data.duplicate).toBe(true);
    const n = await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM webhook_inbox WHERE provider = 'bank_demo' AND event_id = 'evt_core_1'");
    expect(n.rows[0].n).toBe(1);
  });
});

describe("Quyền vai trò", () => {
  it("quản trị kỹ thuật không đọc được dữ liệu giao dịch ở danh mục tham chiếu", async () => {
    const huy = await t.login("huy@taki.demo");
    const ref = (await huy.get("/api/v1/reference")).json().data;
    expect(ref.scope).toBe("none");
    expect(ref.accounts).toEqual([]);
  });
  it("mô phỏng kết nối chỉ dành cho quản trị kết nối", async () => {
    const la = await t.login("lananh@taki.demo");
    const r = await la.post("/api/v1/integrations/esign/simulate", { operation: "create_envelope", mode: "timeout_after_commit" }, idem());
    expect(r.statusCode).toBe(403);
    const huy = await t.login("huy@taki.demo");
    const ok = await huy.post("/api/v1/integrations/esign/simulate", { operation: "create_envelope", mode: "ok" }, idem());
    expect(ok.statusCode).toBe(200);
  });
});
