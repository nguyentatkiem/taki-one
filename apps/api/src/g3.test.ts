/**
 * G3 · Lịch thu, yêu cầu thu, tài khoản nhận, khoản thu, phân bổ, webhook.
 * Nghiệm thu: AC14, AC15, AC16, AC18, AC19, AC20, AC21, AC22, AC23, AC24, AC25 (phía phân bổ) + quy tắc M38 (không xác nhận bằng ảnh),
 * Sales không xác nhận tiền, duyệt AP-305, DEMO-A không đổi sau thao tác chỉ đọc.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_A_EXPECTED } from "@taki/fixtures";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { loadBookTotals, loadOrderMoney, loadReceiptBalances } from "./lib/ledger";
import { ingestG3 } from "./routes/modules/g3-receipts";
import { writeOutbox } from "@taki/runtime";

const T = "tn_taki";
const data = (r: { json(): any }) => r.json().data;

async function decide(agent: Agent, approvalId: string, decision: "approved" | "rejected", reason?: string) {
  const a = data(await agent.get(`/api/v1/approvals/${approvalId}`));
  return agent.post(`/api/v1/approvals/${approvalId}/decisions`, { decision, reason: reason ?? null, expected_version: a.version, content_hash: a.content_hash }, idem("dec"));
}

async function bookTotals(t: TestApp) {
  return (await t.db.tenantTx(T, (q) => loadBookTotals(q, { legalEntityIds: ["le_taki", "le_edu"], datasets: ["DEMO-A"], asOf: "2026-11-23" }))).totals;
}

async function receiptsOfExt(t: TestApp, ext: string) {
  return t.db.tq<{ id: string; code: string; status: string; amount: string; gateway_fee: string; dataset: string; customer_id: string | null; order_hint_id: string | null }>(T, "SELECT r.id, r.code, r.status, r.amount, r.gateway_fee, r.dataset, r.customer_id, r.order_hint_id FROM receipts r JOIN provider_transactions p ON p.id = r.provider_transaction_id WHERE p.external_transaction_id = $1", [ext]);
}

let t: TestApp;
let lananh: Agent;
let thuha: Agent;
let minhanh: Agent;
const hook = (provider: string, id: string, type: string, d: Record<string, unknown>, merchant = "BANK-DEMO-TAKI", opts?: { badSignature?: boolean }) => t.webhook(provider, { id, type, merchant_account: merchant, data: { currency: "VND", txn_date: "2026-11-23", ...d } }, opts);

// Fixtures chỉ nạp được một lần mỗi tiến trình (demo.ts gộp dữ liệu Beta vào mảng cấp module): dùng MỘT app, thứ tự test có chủ đích.
beforeAll(async () => {
  t = await createTestApp();
  lananh = await t.login("lananh@taki.demo");
  thuha = await t.login("thuha@taki.demo");
  minhanh = await t.login("minhanh@taki.demo");
});
afterAll(async () => {
  await t.close();
});

describe("1 · Chỉ đọc, lịch thu, duyệt AP-305 (M16, M17, M19, M38, AC14)", () => {
  it("DEMO-A không đổi sau các thao tác chỉ đọc", async () => {
    const before = await bookTotals(t);
    const allocBefore = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM allocations");
    for (const url of ["/api/v1/orders/ord_201/schedule", "/api/v1/orders/ord_202/schedule", "/api/v1/payment-requests", "/api/v1/payment-requests?dataset=all", "/api/v1/payments", "/api/v1/payments?tab=pending", "/api/v1/payments/rcpt_tx005", "/api/v1/payments/rcpt_tx006", "/api/v1/payments/rcpt_tx205", "/api/v1/payments/rcpt_tx005/allocation-targets", "/api/v1/receiving-accounts", "/api/v1/payment-requests/preview?order_id=ord_202", "/api/v1/payment-requests/options"]) {
      const r = await lananh.get(url);
      expect(r.statusCode, `${url} ${r.body.slice(0, 300)}`).toBe(200);
    }
    const after = await bookTotals(t);
    expect(after).toEqual(before);
    expect(after.obligation).toBe(DEMO_A_EXPECTED.obligation);
    expect(after.net_allocated).toBe(DEMO_A_EXPECTED.net_allocated);
    expect(after.receivable).toBe(DEMO_A_EXPECTED.receivable);
    expect(after.overdue).toBe(DEMO_A_EXPECTED.overdue);
    expect(after.unallocated).toBe(DEMO_A_EXPECTED.unallocated);
    expect(after.confirmed_receipts).toBe(DEMO_A_EXPECTED.confirmed_receipts);
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM allocations"))[0].n).toBe(allocBefore[0].n);
  });
  it("M16 DH-201: v2 hiệu lực 60/30/24, phân bổ ròng 60/24/0, tổng = nghĩa vụ 114 triệu, v3 chờ duyệt AP-305", async () => {
    const s = data(await lananh.get("/api/v1/orders/ord_201/schedule"));
    expect(s.current.version).toBe(2);
    expect(s.current.items.map((i: any) => [i.amount, i.allocated_net, i.remaining])).toEqual([["60000000", "60000000", "0"], ["30000000", "24000000", "6000000"], ["24000000", "0", "24000000"]]);
    expect(s.current.total).toBe("114000000");
    expect(s.current.matches_obligation).toBe(true);
    expect(s.ledger.net_allocated).toBe("84000000");
    expect(s.ledger.receivable).toBe("30000000");
    expect(s.pending.version).toBe(3);
    expect(s.pending.approval.code).toBe("AP-305");
    expect(s.pending.approval.can_decide).toBe(true);
    expect(s.pending.items.find((i: any) => i.seq === 3).due_date).toBe("2026-12-27");
    expect(s.versions.map((v: any) => v.status)).toEqual(["pending_approval", "active", "superseded"]);
  });
  it("M17: PR-201-02 đang hiệu lực 6 triệu, PR-204-01 quá hạn, PR-202-01 có tranh chấp (không gắn nhãn quá hạn)", async () => {
    const r = data(await lananh.get("/api/v1/payment-requests"));
    const by = (c: string) => r.items.find((i: any) => i.code === c);
    expect(by("PR-201-02")).toMatchObject({ amount: "6000000", display_status: "active", customer_name: expect.any(String) });
    expect(by("PR-204-01").display_status).toBe("overdue");
    expect(by("PR-204-01").overdue_days).toBe(13);
    expect(by("PR-202-01").display_status).toBe("active");
    expect(by("PR-202-01").dispute.code).toBe("DS-202");
    expect(by("PR-203-01").display_status).toBe("fulfilled");
    expect(r.totals.note).toContain("không phải số đã thu");
  });
  it("M19: TX-001..TX-005 đã xác nhận 155 triệu, TX-005 chưa phân bổ 5 triệu, TX-006 chờ kiểm tra không tính", async () => {
    const r = data(await lananh.get("/api/v1/payments"));
    expect(r.totals.confirmed_total).toBe("155000000");
    expect(r.totals.pending_total).toBe("2000000");
    const tx5 = r.items.find((i: any) => i.code === "TX-005");
    expect(tx5).toMatchObject({ allocation_label: "Chưa phân bổ", available: "5000000", status: "confirmed" });
    expect(r.items.find((i: any) => i.code === "TX-002").allocated).toBe("24000000");
    expect(r.counts.pending).toBe(1);
  });
  it("M38: TX-006 chờ xác nhận nguồn, chỉ có ảnh do khách cung cấp, kết luận chưa xác nhận đã thu", async () => {
    const r = data(await thuha.get("/api/v1/payments/rcpt_tx006"));
    expect(r.status_label).toBe("Chờ xác nhận nguồn");
    expect(r.amount).toBe("2000000");
    expect(r.amount_label).toBe("Số tiền thông báo");
    expect(r.evidence_summary).toContain("Ảnh do khách cung cấp");
    expect(r.conclusion).toBe("Chưa xác nhận đã thu");
    expect(r.confirm_check.ok).toBe(false);
    expect(r.actions.can_confirm).toBe(false);
    expect(r.actions.cannot_confirm_reason).toContain("ảnh chuyển khoản");
    // Không gợi ý theo tên gần giống: chỉ đơn khách báo (DH-204) và cùng khách
    expect(r.suggestions.every((s: any) => ["order_hint", "controlled_reference", "same_customer"].includes(s.via))).toBe(true);
  });
  it("xác nhận TX-006 chỉ với ảnh chuyển khoản bị 422 EVIDENCE_INSUFFICIENT", async () => {
    const r = await thuha.post("/api/v1/receipts/rcpt_tx006/confirm", { expected_version: 1 }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("EVIDENCE_INSUFFICIENT");
    const st = await t.db.tq<{ status: string }>(T, "SELECT status FROM receipts WHERE id = 'rcpt_tx006'");
    expect(st[0].status).toBe("pending_verification");
  });
  it("Sales không xác nhận được tiền (403) và không thấy khoản thu ngoài đơn của mình", async () => {
    const r = await minhanh.post("/api/v1/receipts/rcpt_tx006/confirm", { expected_version: 1 }, idem());
    expect(r.statusCode).toBe(403);
    const list = data(await minhanh.get("/api/v1/payments"));
    expect(list.items.map((i: any) => i.code).sort()).toEqual(["TX-001", "TX-002", "TX-003"]);
    expect((await minhanh.get("/api/v1/payments/rcpt_tx005")).statusCode).toBe(404);
    expect((await minhanh.get("/api/v1/receiving-accounts")).json().data.items).toEqual([]);
  });
  it("AC14: tổng lịch lệch nghĩa vụ bị từ chối, chỉ rõ phần lệch", async () => {
    const s = data(await thuha.get("/api/v1/orders/ord_201/schedule"));
    const r = await thuha.post("/api/v1/orders/ord_201/schedule-versions", { installments: [{ label: "Đợt 1", amount: "60000000", due_date: "2026-11-20" }, { label: "Đợt 2", amount: "30000000", due_date: "2026-11-30" }, { label: "Đợt 3", amount: "25000000", due_date: "2026-12-20" }], reason: "Thử tổng lệch nghĩa vụ", expected_order_version: s.order.version }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("SCHEDULE_MISMATCH");
    expect(r.json().safe_context.diff).toMatchObject({ total: "115000000", obligation: "114000000", diff: "1000000", direction: "over" });
    expect(r.json().detail).toContain("vượt 1.000.000 đ");
    // Lịch hiện hành và đề xuất AP-305 không bị động tới
    const after = data(await thuha.get("/api/v1/orders/ord_201/schedule"));
    expect(after.current.version).toBe(2);
    expect(after.pending.version).toBe(3);
  });
  it("Sales không đề xuất lịch thu (403)", async () => {
    const r = await minhanh.post("/api/v1/orders/ord_201/schedule-versions", { installments: [{ label: "Đợt 1", amount: "114000000", due_date: "2026-12-30" }], reason: "Sales thử đổi lịch", expected_order_version: 2 }, idem());
    expect(r.statusCode).toBe(403);
  });
  it("Thu Hà (người đề nghị AP-305) không tự duyệt", async () => {
    const r = await decide(thuha, "apr_305", "approved");
    expect(r.statusCode).toBe(403);
  });
  it("duyệt AP-305 bởi Lan Anh: v3 hiệu lực, đợt 3 hạn 27/12, tổng vẫn 114 triệu, mapping FIFO", async () => {
    const r = await decide(lananh, "apr_305", "approved");
    expect(r.statusCode, r.body).toBe(200);
    const s = data(await lananh.get("/api/v1/orders/ord_201/schedule"));
    expect(s.current.version).toBe(3);
    expect(s.pending).toBeNull();
    expect(s.current.total).toBe("114000000");
    expect(s.current.matches_obligation).toBe(true);
    expect(s.current.items.map((i: any) => [i.due_date, i.amount, i.allocated_net])).toEqual([["2026-11-20", "60000000", "60000000"], ["2026-11-30", "30000000", "24000000"], ["2026-12-27", "24000000", "0"]]);
    expect(s.current.mapping).toMatchObject({ rule: "fifo_waterfall", from_version: 2, allocated_net_at_switch: "84000000" });
    expect(s.versions.find((v: any) => v.version === 2).status).toBe("superseded");
    // Thu ròng không đổi: không phân bổ cùng khoản tiền hai lần khi chuyển lịch
    expect(s.ledger.net_allocated).toBe("84000000");
    const ev = await t.db.tq<{ type: string }>(T, "SELECT type FROM outbox_events WHERE aggregate_id = 'ord_201' AND type = 'PaymentBalanceChanged'");
    expect(ev.length).toBeGreaterThan(0);
    // PR-201-02 vẫn nối đúng đợt 2 của lịch mới
    const pr = data(await lananh.get("/api/v1/payment-requests")).items.find((i: any) => i.code === "PR-201-02");
    expect(pr.installments[0].remaining).toBe("6000000");
  });
});

describe("2 · AC16 đổi tài khoản nhận: xác minh độc lập, duyệt MFA, thay thế yêu cầu thu cũ", () => {
  it("chính người đề nghị (Thu Hà) không xác minh được: 403 SEGREGATION_VIOLATION", async () => {
    const thuha = await t.login("thuha@taki.demo", { stepUp: true });
    const r = await thuha.post("/api/v1/receiving-account-versions/racv_bank_v2/verify", { method: "Tự kiểm tra lại số tài khoản" }, idem());
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe("SEGREGATION_VIOLATION");
  });
  it("giám đốc duyệt AP-304 khi CHƯA xác minh độc lập bị chặn (GATE_FAILED), yêu cầu vẫn chờ", async () => {
    const trung = await t.login("trung@taki.demo", { stepUp: true });
    const r = await decide(trung, "apr_304", "approved");
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("GATE_FAILED");
    expect(r.json().safe_context.missing[0].key).toBe("independent_verification");
    const st = await t.db.tq<{ state: string }>(T, "SELECT state FROM approval_requests WHERE id = 'apr_304'");
    expect(st[0].state).toBe("pending");
    const v = await t.db.tq<{ status: string }>(T, "SELECT status FROM receiving_account_versions WHERE id = 'racv_bank_v2'");
    expect(v[0].status).toBe("proposed");
  });
  it("Lan Anh xác minh độc lập (cần xác thực lại) → giám đốc duyệt có step-up → yêu cầu thu cũ bị thay thế", async () => {
    const la = await t.login("lananh@taki.demo");
    t.clock.advance(20);
    const noStep = await la.post("/api/v1/receiving-account-versions/racv_bank_v2/verify", { method: "Gọi lại số đã đăng ký của ngân hàng", note: "Kênh độc lập" }, idem());
    expect(noStep.statusCode).toBe(401);
    expect(noStep.json().code).toBe("STEP_UP_REQUIRED");
    await la.stepUp();
    const v = await la.post("/api/v1/receiving-account-versions/racv_bank_v2/verify", { method: "Gọi lại số đã đăng ký của ngân hàng", note: "Kênh độc lập" }, idem());
    expect(v.statusCode, v.body).toBe(200);
    const before = data(await la.get("/api/v1/payment-requests"));
    const activeOld = before.items.filter((i: any) => i.status === "active").map((i: any) => i.code).sort();
    expect(activeOld).toEqual(["PR-201-02", "PR-202-01", "PR-204-01"]);
    const trung = await t.login("trung@taki.demo");
    t.clock.advance(20);
    const stale = await decide(trung, "apr_304", "approved");
    expect(stale.statusCode).toBe(401);
    await trung.stepUp();
    const ok = await decide(trung, "apr_304", "approved");
    expect(ok.statusCode, ok.body).toBe(200);
    const acc = await t.db.tq<{ current_version_id: string }>(T, "SELECT current_version_id FROM receiving_accounts WHERE id = 'racc_bank_demo'");
    expect(acc[0].current_version_id).toBe("racv_bank_v2");
    const vs = await t.db.tq<{ id: string; status: string; approved_by: string; verified_by: string }>(T, "SELECT id, status, approved_by, verified_by FROM receiving_account_versions WHERE account_id = 'racc_bank_demo' ORDER BY version");
    expect(vs.map((x) => x.status)).toEqual(["superseded", "active"]);
    expect(vs[1]).toMatchObject({ approved_by: "mem_trung", verified_by: "mem_lananh" });
    const after = data(await la.get("/api/v1/payment-requests"));
    const old = after.items.filter((i: any) => ["PR-201-02", "PR-202-01", "PR-204-01"].includes(i.code));
    expect(old.every((i: any) => i.status === "superseded")).toBe(true);
    const fresh = after.items.filter((i: any) => i.status === "active");
    expect(fresh.length).toBe(3);
    for (const f of fresh) {
      expect(f.supersedes).toMatch(/^PR-20[124]-0[12]$/);
      expect(f.receiving_account.version).toBe(2);
      expect(f.receiving_account.account_no_masked).toContain("1111");
      const o = old.find((x: any) => x.code === f.supersedes);
      expect(f.reference).not.toBe(o.reference);
      expect(f.amount).toBe(o.amount);
    }
    expect(fresh.map((f: any) => f.code).sort()).toEqual(["PR-201-03", "PR-202-02", "PR-204-02"]);
    // Không bao giờ lưu/trả số tài khoản đầy đủ hay tham chiếu kho bí mật
    const accs = (await la.get("/api/v1/receiving-accounts")).body;
    expect(accs).not.toContain("vault://");
  });
});

describe("3 · AC15 đợt chưa có hạn, yêu cầu thu theo lịch mới", () => {
  it("AC15: đợt chưa có hạn không vào quá hạn; ghi mốc đúng quy tắc tạo phiên bản mới có hạn đã tính", async () => {
    const s0 = data(await thuha.get("/api/v1/orders/ord_204/schedule"));
    expect(s0.aging.overdue).toBe("20000000");
    const p = await thuha.post("/api/v1/orders/ord_204/schedule-versions", { installments: [{ label: "Đợt 1", amount: "10000000", due_date: "2026-11-10" }, { label: "Đợt 2 · nghiệm thu", amount: "10000000", due_date: null, trigger_kind: "acceptance", trigger_ref: "Biên bản nghiệm thu buổi 4", due_rule: "7 ngày sau nghiệm thu" }], reason: "Tách đợt 2 theo nghiệm thu theo đề nghị của khách", expected_order_version: s0.order.version }, idem());
    expect(p.statusCode, p.body).toBe(201);
    // Đợt ngày cố định thiếu ngày → lỗi cạnh trường
    const bad = await thuha.post("/api/v1/orders/ord_204/schedule-versions", { installments: [{ label: "Đợt 1", amount: "20000000", due_date: null }], reason: "Thiếu ngày đến hạn", expected_order_version: s0.order.version }, idem());
    expect(bad.statusCode).toBe(422);
    expect(bad.json().field_errors["installments.0.due_date"]).toBeTruthy();
    const ok = await decide(lananh, data(p).approval.id, "approved");
    expect(ok.statusCode, ok.body).toBe(200);
    const s = data(await thuha.get("/api/v1/orders/ord_204/schedule"));
    const second = s.current.items[1];
    expect(second.due_state).toBe("undetermined");
    expect(second.due_label).toBe("Chưa xác định hạn");
    expect(second.bucket).toBe("no_due");
    expect(s.aging.overdue).toBe("10000000");
    expect(s.aging.no_due).toBe("10000000");
    const totals = await bookTotals(t);
    expect(totals.overdue).toBe("20000000");
    // Yêu cầu thu PR-204-02 (20 triệu, trỏ đợt 1 của lịch cũ) nối sang đợt 1 mới chỉ còn 10 triệu → thay bằng yêu cầu mới 10 triệu
    const prs = await t.db.tq<{ code: string; status: string; amount: string; supersedes_id: string | null }>(T, "SELECT code, status, amount, supersedes_id FROM payment_requests WHERE order_id = 'ord_204' ORDER BY code");
    expect(prs.find((x) => x.code === "PR-204-02")!.status).toBe("superseded");
    const repl = prs.find((x) => x.status === "active")!;
    expect(repl.code).toBe("PR-204-03");
    expect(Number(repl.amount)).toBe(10_000_000);
    // Mốc phát sinh: lưu mốc nguồn + hạn đã tính; đúng quy tắc 7 ngày → tự kích hoạt phiên bản mới
    const tr = await thuha.post(`/api/v1/installments/${second.id}/trigger`, { met_at: "2026-11-20T03:00:00.000Z", due_in_days: 7, source_ref: "BBNT-204-01" }, idem());
    expect(tr.statusCode, tr.body).toBe(201);
    expect(data(tr)).toMatchObject({ auto_activated: true, due_date: "2026-11-27", status: "active" });
    const s2 = data(await thuha.get("/api/v1/orders/ord_204/schedule"));
    expect(s2.current.version).toBe(s.current.version + 1);
    expect(s2.current.items[1]).toMatchObject({ due_date: "2026-11-27", trigger_ref: "BBNT-204-01", bucket: "not_due" });
    expect(s2.current.items[1].trigger_met_at).toBe("2026-11-20T03:00:00.000Z");
    expect(s2.versions.find((v: any) => v.version === s.current.version).status).toBe("superseded");
    // Ghi lại mốc lần hai bị chặn ở bản cũ
    const again = await thuha.post(`/api/v1/installments/${second.id}/trigger`, { met_at: "2026-11-20T03:00:00.000Z", due_in_days: 7, source_ref: "BBNT-204-01" }, idem());
    expect(again.statusCode).toBe(409);
    // Lịch đổi tiếp nhưng số tiền yêu cầu vẫn đúng → giữ PR-204-03 (khách không phải nhận tham chiếu mới)
    const still = await t.db.tq<{ status: string }>(T, "SELECT status FROM payment_requests WHERE code = 'PR-204-03'");
    expect(still[0].status).toBe("active");
  });

  it("G1 duyệt điều chỉnh (OrderAdjusted) tạo lịch mới: yêu cầu thu trỏ đợt cũ được thay theo số còn lại", async () => {
    // Mô phỏng phần việc của G1 trong cùng transaction: lịch mới có adjustment_id (tổng vẫn = nghĩa vụ), lịch cũ "Đã thay thế", sự kiện OrderAdjusted
    await t.db.tenantTx(T, async (q) => {
      const old = (await q.query<{ id: string }>("SELECT id FROM payment_schedule_versions WHERE order_id = 'ord_202' AND status = 'active'")).rows[0];
      await q.query("UPDATE payment_schedule_versions SET status = 'superseded' WHERE id = $1", [old.id]);
      await q.query("INSERT INTO payment_schedule_versions (id, tenant_id, order_id, version, status, total, reason, based_on_order_version, adjustment_id, created_by, created_at, approved_by, activated_at) VALUES ('sch_t202', $1, 'ord_202', 9, 'active', 80000000, 'Mô phỏng lịch theo điều chỉnh', 1, 'adj_t202', 'mem_lananh', now(), 'mem_lananh', now())", [T]);
      const rows: [number, string, string, string][] = [[1, "Đợt 1 · phần 1", "22000000", "2026-11-15"], [2, "Đợt 1 · phần 2", "8000000", "2026-11-30"], [3, "Đợt 2", "50000000", "2026-12-05"]];
      for (const [seq, label, amount, due] of rows) await q.query("INSERT INTO installments (id, tenant_id, schedule_version_id, order_id, seq, group_no, label, amount, due_date) VALUES ($1,$2,'sch_t202','ord_202',$3,$4,$5,$6,$7)", [`inst_t202_${seq}`, T, seq, seq < 3 ? 1 : 2, label, amount, due]);
      await writeOutbox(q, { tenant_id: T, legal_entity_id: "le_taki", aggregate_type: "order", aggregate_id: "ord_202", aggregate_version: 9, type: "OrderAdjusted", payload: { order_id: "ord_202", adjustment_code: "ADJ-202-T" }, correlation_id: "trc_t202", at: t.clock.nowIso() });
    });
    const before = (await t.db.tq<{ code: string; amount: string }>(T, "SELECT code, amount FROM payment_requests WHERE order_id = 'ord_202' AND status = 'active'"))[0];
    expect(Number(before.amount)).toBe(20_000_000);
    await t.drain();
    const after = await t.db.tq<{ code: string; status: string; amount: string; installment_ids: string[] }>(T, "SELECT code, status, amount, installment_ids FROM payment_requests WHERE order_id = 'ord_202' ORDER BY code");
    expect(after.find((x) => x.code === before.code)!.status).toBe("superseded");
    const act = after.filter((x) => x.status === "active");
    expect(act.length).toBe(1);
    // Đợt 1 mới: 22 + 8 = 30 triệu, đã thu ròng 20 → còn 10 triệu
    expect(Number(act[0].amount)).toBe(10_000_000);
    expect(act[0].installment_ids).toEqual(["inst_t202_1", "inst_t202_2"]);
    const n = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM notifications WHERE kind = 'payment_request.replaced' AND title LIKE $1", [`${before.code}%`]);
    expect(n[0].n).toBeGreaterThan(0);
    // Lặp sự kiện không gây tác dụng lần hai
    await t.drain();
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM payment_requests WHERE order_id = 'ord_202' AND status = 'active'"))[0].n).toBe(1);
  });
});

describe("4 · Webhook, khoản thu và phân bổ (AC18-AC25)", () => {
  it("AC18: webhook sai chữ ký bị từ chối, không tạo giao dịch hay khoản thu", async () => {
    const r = await hook("bank_demo", "evt_g3_18", "transaction.succeeded", { external_transaction_id: "BNK-G3-18", amount: "7000000" }, "BANK-DEMO-TAKI", { badSignature: true });
    expect(r.statusCode).toBe(401);
    await t.drain();
    expect(await t.db.tq(T, "SELECT id FROM provider_transactions WHERE external_transaction_id = 'BNK-G3-18'")).toEqual([]);
    expect(await receiptsOfExt(t, "BNK-G3-18")).toEqual([]);
  });
  it("AC19: gửi lặp và sai thứ tự chỉ một tác dụng, không lùi trạng thái", async () => {
    expect((await hook("bank_demo", "evt_g3_19a", "transaction.pending", { external_transaction_id: "BNK-G3-19", amount: "3000000" })).statusCode).toBe(202);
    await t.drain();
    let rc = await receiptsOfExt(t, "BNK-G3-19");
    expect(rc.length).toBe(1);
    expect(rc[0].status).toBe("pending_verification");
    expect((await hook("bank_demo", "evt_g3_19b", "transaction.succeeded", { external_transaction_id: "BNK-G3-19", amount: "3000000" })).statusCode).toBe(202);
    await t.drain();
    rc = await receiptsOfExt(t, "BNK-G3-19");
    expect(rc[0].status).toBe("confirmed");
    // Sự kiện "pending" đến muộn và gửi lặp "succeeded"
    expect((await hook("bank_demo", "evt_g3_19c", "transaction.pending", { external_transaction_id: "BNK-G3-19", amount: "3000000" })).statusCode).toBe(202);
    const dup = await hook("bank_demo", "evt_g3_19b", "transaction.succeeded", { external_transaction_id: "BNK-G3-19", amount: "3000000" });
    expect(dup.statusCode).toBe(200);
    expect(dup.json().data.duplicate).toBe(true);
    await t.drain();
    rc = await receiptsOfExt(t, "BNK-G3-19");
    expect(rc.length).toBe(1);
    expect(rc[0].status).toBe("confirmed");
    const ptx = await t.db.tq<{ provider_state: string }>(T, "SELECT provider_state FROM provider_transactions WHERE external_transaction_id = 'BNK-G3-19'");
    expect(ptx[0].provider_state).toBe("succeeded");
    const inbox = await t.db.system.query<{ event_id: string; outcome: string }>("SELECT event_id, outcome FROM webhook_inbox WHERE event_id LIKE 'evt_g3_19%' ORDER BY event_id");
    expect(inbox.rows.map((x) => x.outcome)).toEqual(["receipt_created_pending", "receipt_confirmed", "evidence_added_no_state_change"]);
    const confirmedEvents = await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM outbox_events WHERE type = 'ReceiptConfirmed' AND aggregate_id = $1", [rc[0].id]);
    expect(confirmedEvents[0].n).toBe(1);
  });
  it("AC20: webhook và dòng sao kê cùng giao dịch → một khoản thu, hai bằng chứng", async () => {
    const ref = (await t.db.tq<{ reference: string }>(T, "SELECT reference FROM payment_requests WHERE order_id = 'ord_204' AND status = 'active'"))[0].reference;
    await hook("bank_demo", "evt_g3_20", "transaction.succeeded", { external_transaction_id: "BNK-G3-20", amount: "4000000", reference: ref });
    await t.drain();
    const res = await t.db.tenantTx(T, (q) => ingestG3(q, { tenantId: T, legalEntityId: "le_taki", provider: "bank_demo", merchantAccount: "BANK-DEMO-TAKI", externalId: "BNK-G3-20", amount: "4000000", currency: "VND", txnDate: "2026-11-23", reference: ref, evidence: { source_kind: "statement", source_ref: "BATCH-G3#1", trusted: true }, actor: "mem_thuha", at: t.clock.nowIso(), traceId: "trc_g3_20" }));
    expect(res.transaction_created).toBe(false);
    expect(res.receipt_created).toBe(false);
    expect(res.evidence_created).toBe(true);
    const rc = await receiptsOfExt(t, "BNK-G3-20");
    expect(rc.length).toBe(1);
    expect(rc[0]).toMatchObject({ status: "confirmed", order_hint_id: "ord_204", dataset: "DEMO-A" });
    const ev = await t.db.tq<{ source_kind: string }>(T, "SELECT e.source_kind FROM transaction_evidence e JOIN provider_transactions p ON p.id = e.provider_transaction_id WHERE p.external_transaction_id = 'BNK-G3-20' ORDER BY e.source_kind");
    expect(ev.map((e) => e.source_kind)).toEqual(["statement", "webhook"]);
    const detail = data(await thuha.get(`/api/v1/payments/${rc[0].id}`));
    expect(detail.evidence.length).toBe(2);
    expect(detail.suggestions[0]).toMatchObject({ order_code: "DH-204", via: "controlled_reference" });
  });
  it("AC21: hai người cùng phân bổ 5 triệu của TX-005 → đúng một thành công, người sau thấy số dư mới, tổng không vượt 5 triệu", async () => {
    const body = (order: string) => ({ receipt_id: "rcpt_tx005", order_id: order, amount: "5000000", reason: "Khách xác nhận qua điện thoại đã chuyển cho đơn này" });
    const [a, b] = await Promise.all([thuha.post("/api/v1/allocations", body("ord_202"), idem("a21")), lananh.post("/api/v1/allocations", body("ord_202"), idem("b21"))]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([201, 422]);
    const loser = a.statusCode === 422 ? a : b;
    expect(loser.json().code).toBe("INSUFFICIENT_AVAILABLE");
    expect(loser.json().safe_context.available).toBe("0");
    const bal = (await t.db.tenantTx(T, (q) => loadReceiptBalances(q, ["rcpt_tx005"]))).get("rcpt_tx005")!;
    expect(bal.allocated_posted).toBe("5000000");
    expect(bal.available_to_allocate).toBe("0");
    const sum = await t.db.tq<{ s: string }>(T, "SELECT sum(amount)::text AS s FROM allocations WHERE receipt_id = 'rcpt_tx005' AND entry_type = 'allocate'");
    expect(Number(sum[0].s)).toBe(5000000);
  });
  it("AC22: một khoản thu chia nhiều đơn, từng đơn cập nhật đúng; AC23: chuyển phân bổ nhầm đơn đảo + ghi mới nguyên tử", async () => {
    await hook("bank_demo", "evt_g3_22", "transaction.succeeded", { external_transaction_id: "BNK-G3-22", amount: "15000000" });
    await t.drain();
    const [rc] = await receiptsOfExt(t, "BNK-G3-22");
    expect(rc.status).toBe("confirmed");
    const before = await t.db.tenantTx(T, (q) => loadOrderMoney(q, ["ord_202", "ord_204"], "2026-11-23"));
    const a1 = await thuha.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_202", amount: "10000000", reason: "Khách Bình Minh xác nhận bằng văn bản" }, idem());
    const a2 = await thuha.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_204", amount: "5000000", reason: "Phần còn lại cho Đại Việt theo văn bản" }, idem());
    expect(a1.statusCode, a1.body).toBe(201);
    expect(a2.statusCode, a2.body).toBe(201);
    expect(data(a2).receipt.available_after).toBe("0");
    const over = await thuha.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_204", amount: "1000000", reason: "Thử vượt số dư khả dụng" }, idem());
    expect(over.statusCode).toBe(422);
    const after = await t.db.tenantTx(T, (q) => loadOrderMoney(q, ["ord_202", "ord_204"], "2026-11-23"));
    const net = (m: typeof after, id: string) => Number(m.get(id)!.ledger.net_allocated);
    expect(net(after, "ord_202") - net(before, "ord_202")).toBe(10_000_000);
    expect(net(after, "ord_204") - net(before, "ord_204")).toBe(5_000_000);

    // AC23: phân bổ 5 triệu vào DH-204 là nhầm; chuyển 3 triệu sang DH-202 (giữ 2 triệu ở DH-204)
    const wrong = data(a2).allocation.id;
    const tr = await thuha.post(`/api/v1/allocations/${wrong}/transfer`, { to_order_id: "ord_202", amount: "3000000", reason: "Khách xác nhận 3 triệu thuộc đơn Bình Minh" }, idem());
    expect(tr.statusCode, tr.body).toBe(201);
    const out = data(tr);
    expect(out.entries.map((e: any) => [e.type, e.order, e.amount])).toEqual([["reverse", "DH-204", "5000000"], ["allocate", "DH-204", "2000000"], ["allocate", "DH-202", "3000000"]]);
    const group = await t.db.tq<{ entry_type: string; reason: string; reversal_of_id: string | null }>(T, "SELECT entry_type, reason, reversal_of_id FROM allocations WHERE transfer_group_id = $1 ORDER BY code", [out.transfer_group_id]);
    expect(group.length).toBe(3);
    expect(group.every((g) => g.reason.includes("Khách xác nhận 3 triệu"))).toBe(true);
    expect(group.find((g) => g.entry_type === "reverse")!.reversal_of_id).toBe(wrong);
    const moved = await t.db.tenantTx(T, (q) => loadOrderMoney(q, ["ord_202", "ord_204"], "2026-11-23"));
    expect(net(moved, "ord_202") - net(before, "ord_202")).toBe(13_000_000);
    expect(net(moved, "ord_204") - net(before, "ord_204")).toBe(2_000_000);
    const bal = (await t.db.tenantTx(T, (q) => loadReceiptBalances(q, [rc.id]))).get(rc.id)!;
    expect(bal.allocated_posted).toBe("15000000");
    const hist = await t.db.tq(T, "SELECT 1 FROM audit_events WHERE action = 'allocation.transferred' AND object_id = $1", [wrong]);
    expect(hist.length).toBe(1);
    const again = await thuha.post(`/api/v1/allocations/${wrong}/transfer`, { to_order_id: "ord_202", amount: "1000000", reason: "Thử chuyển lần hai" }, idem());
    expect(again.statusCode).toBe(409);
  });
  it("AC24: tiền thừa giữ chưa phân bổ, không ép vào đơn, không tạo dư có", async () => {
    await hook("bank_demo", "evt_g3_24", "transaction.succeeded", { external_transaction_id: "BNK-G3-24", amount: "50000000" });
    await t.drain();
    const [rc] = await receiptsOfExt(t, "BNK-G3-24");
    const m0 = (await t.db.tenantTx(T, (q) => loadOrderMoney(q, ["ord_204"], "2026-11-23"))).get("ord_204")!;
    const tooMuch = await thuha.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_204", amount: "50000000", reason: "Thử phân bổ toàn bộ vào đơn" }, idem());
    expect(tooMuch.statusCode).toBe(422);
    expect(tooMuch.json().safe_context.order_remaining).toBe(m0.ledger.receivable);
    const paid = await thuha.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_203", amount: "1000000", reason: "Đơn đã thu đủ không nhận thêm" }, idem());
    expect(paid.statusCode).toBe(422);
    const ok = await thuha.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_204", amount: m0.ledger.receivable, reason: "Thu đủ phần còn lại của Đại Việt" }, idem());
    expect(ok.statusCode, ok.body).toBe(201);
    const m1 = (await t.db.tenantTx(T, (q) => loadOrderMoney(q, ["ord_204"], "2026-11-23"))).get("ord_204")!;
    expect(m1.ledger.receivable).toBe("0");
    expect(m1.ledger.credit).toBe("0");
    expect(m1.ledger.payment_status).toBe("paid");
    const bal = (await t.db.tenantTx(T, (q) => loadReceiptBalances(q, [rc.id]))).get(rc.id)!;
    expect(Number(bal.unallocated)).toBe(50_000_000 - Number(m0.ledger.receivable));
    // Yêu cầu thu đang hiệu lực của DH-204 được đáp ứng theo sổ (không tạo tiền, chỉ đổi trạng thái)
    const pr = await t.db.tq<{ code: string; status: string }>(T, "SELECT code, status FROM payment_requests WHERE order_id = 'ord_204' AND code = 'PR-204-03'");
    expect(pr[0].status).toBe("fulfilled");
    expect((await t.db.tq(T, "SELECT 1 FROM payment_requests WHERE order_id = 'ord_204' AND status = 'active'")).length).toBe(0);
  });
  it("AC25: cổng thu 10 triệu phí 0,2 → khoản thu và đơn nhận đủ 10 triệu, phí không cộng nợ khách", async () => {
    const gate = data(await lananh.get("/api/v1/payments/rcpt_tx205"));
    expect(gate).toMatchObject({ amount: "10000000", gateway_fee: "200000" });
    expect(gate.balance.allocated).toBe("10000000");
    expect(gate.fee_note).toContain("không cộng vào nợ khách");
    // Đơn tình huống mới (sao từ DH-205) để kiểm phân bổ một khoản cổng thu có phí
    const cols = (await t.db.system.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'orders' AND table_schema = 'public' ORDER BY ordinal_position")).rows.map((c) => c.column_name);
    const sel = cols.map((c) => (c === "id" ? "'ord_t25'" : c === "code" ? "'DH-T25'" : c === "source_key" ? "'test:t25'" : c)).join(", ");
    await t.db.tenantTx(T, (q) => q.query(`INSERT INTO orders (${cols.join(", ")}) SELECT ${sel} FROM orders WHERE id = 'ord_205'`));
    await hook("gateway_demo", "evt_g3_25", "transaction.succeeded", { external_transaction_id: "GATE-G3-25", amount: "10000000", fee: "200000", reference: "DEMO DH205" }, "GATE-DEMO-EDU");
    await t.drain();
    const [rc] = await receiptsOfExt(t, "GATE-G3-25");
    expect(rc).toMatchObject({ status: "confirmed", gateway_fee: "200000.00", dataset: "SCENARIO" });
    expect(Number(rc.amount)).toBe(10_000_000);
    const bal = (await t.db.tenantTx(T, (q) => loadReceiptBalances(q, [rc.id]))).get(rc.id)!;
    expect(bal.available_to_allocate).toBe("10000000");
    const al = await lananh.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_t25", amount: "10000000", reason: "Khoản khách trả qua cổng thu (phí do doanh nghiệp chịu)" }, idem());
    expect(al.statusCode, al.body).toBe(201);
    const m = (await t.db.tenantTx(T, (q) => loadOrderMoney(q, ["ord_t25"], "2026-11-23"))).get("ord_t25")!;
    expect(m.ledger).toMatchObject({ obligation: "10000000", net_allocated: "10000000", receivable: "0", credit: "0", payment_status: "paid" });
  });
  it("phiếu tiền mặt: người lập không tự xác nhận; người khác kiểm quỹ (có xác thực lại) xác nhận được", async () => {
    const rec = await thuha.post("/api/v1/receipts", { kind: "cash_voucher", legal_entity_id: "le_taki", amount: "1500000", currency: "VND", txn_date: "2026-11-23", voucher_no: "PT-0001", order_hint_id: "ord_202", note: "Khách nộp tiền mặt tại văn phòng" }, idem());
    expect(rec.statusCode, rec.body).toBe(201);
    const id = data(rec).id;
    const dup = await thuha.post("/api/v1/receipts", { kind: "cash_voucher", legal_entity_id: "le_taki", amount: "1500000", currency: "VND", txn_date: "2026-11-23", voucher_no: "PT-0001", note: "Ghi trùng phiếu thu" }, idem());
    expect(dup.statusCode).toBe(409);
    const self = await thuha.post(`/api/v1/receipts/${id}/confirm`, { expected_version: 1 }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const la = await t.login("lananh@taki.demo", { stepUp: true });
    const ok = await la.post(`/api/v1/receipts/${id}/confirm`, { expected_version: 1, note: "Đã kiểm quỹ" }, idem());
    expect(ok.statusCode, ok.body).toBe(200);
    const d = data(await la.get(`/api/v1/payments/${id}`));
    expect(d.status).toBe("confirmed");
    expect(d.documents[0].kind).toBe("cash_voucher");
    // Sales không có quyền tài liệu khoản thu: thấy bản che (nếu thấy khoản thu)
    const ghi = await thuha.post("/api/v1/receipts", { kind: "bank_notice", legal_entity_id: "le_taki", amount: "2500000", currency: "VND", txn_date: "2026-11-23", note: "Thấy biến động trên ứng dụng ngân hàng" }, idem());
    expect(ghi.statusCode).toBe(201);
    const notice = data(await thuha.get(`/api/v1/payments/${data(ghi).id}`));
    expect(notice.status).toBe("pending_verification");
    expect((await thuha.post(`/api/v1/receipts/${data(ghi).id}/confirm`, { expected_version: 1 }, idem())).statusCode).toBe(422);
  });
  it("phân bổ do đề xuất: giữ chỗ số dư, trưởng tài chính duyệt mới ghi", async () => {
    await hook("bank_demo", "evt_g3_p", "transaction.succeeded", { external_transaction_id: "BNK-G3-P", amount: "6000000" });
    await t.drain();
    const [rc] = await receiptsOfExt(t, "BNK-G3-P");
    const p = await thuha.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_202", amount: "4000000", reason: "Đề xuất theo xác nhận của khách", mode: "propose" }, idem());
    expect(p.statusCode, p.body).toBe(201);
    expect(data(p).allocation.status).toBe("proposed");
    expect(data(p).receipt.available_after).toBe("2000000");
    // Giữ chỗ: không phân bổ vượt phần còn lại
    const over = await lananh.post("/api/v1/allocations", { receipt_id: rc.id, order_id: "ord_202", amount: "3000000", reason: "Thử dùng phần đang giữ chỗ" }, idem());
    expect(over.statusCode).toBe(422);
    const la = await t.login("lananh@taki.demo");
    const dec = await decide(la, data(p).approval.id, "approved");
    expect(dec.statusCode, dec.body).toBe(200);
    const st = await t.db.tq<{ status: string; posted_by: string }>(T, "SELECT status, posted_by FROM allocations WHERE id = $1", [data(p).allocation.id]);
    expect(st[0]).toMatchObject({ status: "posted", posted_by: "mem_lananh" });
  });
  it("đảo khoản thu: bút toán đảo cho mọi phân bổ, bản gốc giữ nguyên", async () => {
    const [rc] = await receiptsOfExt(t, "BNK-G3-22");
    const la = await t.login("lananh@taki.demo", { stepUp: true });
    const ver = data(await la.get(`/api/v1/payments/${rc.id}`)).version;
    const r = await la.post(`/api/v1/receipts/${rc.id}/reverse`, { reason: "Ngân hàng báo giao dịch ghi có nhầm", expected_version: ver }, idem());
    expect(r.statusCode, r.body).toBe(200);
    const bal = (await t.db.tenantTx(T, (q) => loadReceiptBalances(q, [rc.id]))).get(rc.id)!;
    expect(bal.captured).toBe("0");
    expect(bal.allocated_posted).toBe("0");
    const entries = await t.db.tq<{ entry_type: string; n: number }>(T, "SELECT entry_type, count(*)::int AS n FROM allocations WHERE receipt_id = $1 GROUP BY entry_type ORDER BY entry_type", [rc.id]);
    expect(entries).toEqual([{ entry_type: "allocate", n: 4 }, { entry_type: "reverse", n: 4 }]);
    const orig = await t.db.tq<{ status: string; amount: string }>(T, "SELECT status, amount FROM receipts WHERE id = $1", [rc.id]);
    expect(orig[0].status).toBe("reversed");
    expect(Number(orig[0].amount)).toBe(15_000_000);
  });
});

describe("5 · M38 Mở đối chiếu: tra cứu ngân hàng gắn đúng khoản đang chờ", () => {
  it("chưa có giao dịch ngân hàng → giữ chờ kiểm tra; có giao dịch khớp → xác nhận ĐÚNG TX-006, không tạo khoản thu thứ hai", async () => {
    const nf = await thuha.post("/api/v1/receipts/rcpt_tx006/verify-source", { expected_version: 1 }, idem());
    expect(nf.statusCode, nf.body).toBe(200);
    expect(data(nf).outcome).toBe("not_found");
    expect((await t.db.tq<{ status: string }>(T, "SELECT status FROM receipts WHERE id = 'rcpt_tx006'"))[0].status).toBe("pending_verification");
    // Ngân hàng (mô phỏng) có giao dịch tương ứng
    await t.db.tenantTx(T, (q) => q.query("INSERT INTO sandbox_external (id, tenant_id, connector, operation, request_key, external_id, state, payload, created_at, updated_at) VALUES ('sbx_g3_006', $1, 'bank', 'query_transaction', 'txn:BANK-DEMO-TAKI:BNK-G3-006', 'BNK-G3-006', 'succeeded', $2, now(), now())", [T, JSON.stringify({ external_transaction_id: "BNK-G3-006", amount: "2000000", currency: "VND", txn_date: "2026-11-22", reference: "DEMO DH204 DOT1", state: "succeeded" })]));
    const receiptsBefore = (await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM receipts"))[0].n;
    const totBefore = await bookTotals(t);
    const ok = await thuha.post("/api/v1/receipts/rcpt_tx006/verify-source", { external_transaction_id: "BNK-G3-006", expected_version: 1 }, idem());
    expect(ok.statusCode, ok.body).toBe(200);
    expect(data(ok).outcome).toBe("confirmed");
    expect((await t.db.tq<{ n: number }>(T, "SELECT count(*)::int AS n FROM receipts"))[0].n).toBe(receiptsBefore);
    const d = data(await thuha.get("/api/v1/payments/rcpt_tx006"));
    expect(d.code).toBe("TX-006");
    expect(d.status).toBe("confirmed");
    expect(d.source_transaction.external_transaction_id).toBe("BNK-G3-006");
    expect(d.evidence.map((e: any) => e.source_kind).sort()).toEqual(["api_query", "customer_screenshot"]);
    // Tổng thu xác nhận tăng đúng 2 triệu (khoản này nay có nguồn ngân hàng)
    const tot = await bookTotals(t);
    expect(Number(tot.confirmed_receipts) - Number(totBefore.confirmed_receipts)).toBe(2_000_000);
    expect(Number(totBefore.pending_unconfirmed) - Number(tot.pending_unconfirmed)).toBe(2_000_000);
  });
});
