/**
 * G4 · đối soát, sao kê, ngoại lệ, công nợ, nhắc thu, hoàn tiền, tranh chấp.
 * AC20 (sao kê + webhook một khoản thu), AC25 (phí cổng), AC26/AC27 (hoàn ≠ giảm nghĩa vụ), AC28 (hoàn đồng thời),
 * AC29 (timeout hoàn), AC30 (tranh chấp khi nhắc chờ gửi), AC37 (duyệt lặp/bản cũ), tách người đề nghị/duyệt/thực hiện,
 * tuổi nợ DEMO-A 80/30/110, phạm vi Sales.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LightMyRequestResponse } from "fastify";
import { tickScheduler } from "@taki/runtime";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { ingestSourceTransaction } from "./lib/ingest";

const body = (r: LightMyRequestResponse) => r.json();
const data = (r: LightMyRequestResponse) => r.json().data;

function ok(r: LightMyRequestResponse, status = 200) {
  if (r.statusCode !== status) throw new Error(`Mong ${status}, nhận ${r.statusCode}: ${r.body}`);
  return r.json().data;
}

async function csvImport(t: TestApp, a: Agent, csv: string, q: string) {
  return t.app.inject({ method: "POST", url: `/api/v1/statements/import?${q}`, payload: csv, headers: { cookie: a.cookie, "content-type": "text/csv", ...idem("csv") } });
}

async function approveWithStepUp(a: Agent, approvalId: string) {
  const ap = ok(await a.get(`/api/v1/approvals/${approvalId}`));
  return a.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, idem("dec"));
}


let t: TestApp;
beforeAll(async () => {
  // Một ứng dụng cho cả tệp; các khối test xếp theo thứ tự để thay đổi tiền của khối sau không làm lệch số của khối trước.
  t = await createTestApp();
});
afterAll(async () => {
  await t?.close();
});
const receiptsOf = (ext: string) => t.db.tq("tn_taki", "SELECT r.id, r.code, r.status FROM receipts r JOIN provider_transactions p ON p.id = r.provider_transaction_id WHERE p.external_transaction_id = $1", [ext]);
const evidenceOf = (ext: string) => t.db.tq("tn_taki", "SELECT e.source_kind, e.source_ref FROM transaction_evidence e JOIN provider_transactions p ON p.id = e.provider_transaction_id WHERE p.external_transaction_id = $1 ORDER BY e.source_kind", [ext]);


// =====================================================================================================================
describe("Công nợ và tuổi nợ DEMO-A (M23, M39)", () => {
  it("nhóm tuổi nợ theo hạn từng đợt: chưa đến hạn 80, quá hạn 8-30 ngày 30, tổng 110", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = ok(await la.get("/api/v1/receivables"));
    expect(d.as_of).toBe("2026-11-23");
    expect(d.dataset).toBe("DEMO-A");
    const b = Object.fromEntries(d.buckets.map((x: any) => [x.key, x.amount]));
    expect(b.not_due).toBe("80000000");
    expect(b.d1_7).toBe("0");
    expect(b.d8_30).toBe("30000000");
    expect(b.d31_60).toBe("0");
    expect(b.d60p).toBe("0");
    expect(b.no_due).toBe("0");
    expect(d.summary.receivable).toBe("110000000");
    expect(d.summary.overdue).toBe("30000000");
    expect(d.summary.not_due).toBe("80000000");
    expect(d.summary.overdue_orders.sort()).toEqual(["DH-202", "DH-204"]);
    expect(d.buckets.find((x: any) => x.key === "not_due").orders.sort()).toEqual(["DH-201", "DH-202"]);
    // Tranh chấp hiển thị riêng, không tự giảm nợ
    expect(d.summary.disputed.amount).toBe("10000000");
    expect(d.summary.disputed.orders).toEqual(["DH-202"]);
  });

  it("DH-202 đợt 1 tách hai tiểu mốc; DH-204 quá hạn 13 ngày, DH-202 quá hạn 8 ngày", async () => {
    const la = await t.login("lananh@taki.demo");
    const rows = ok(await la.get("/api/v1/receivables")).rows;
    const r202 = rows.filter((r: any) => r.order_code === "DH-202");
    expect(r202.map((r: any) => [r.installment_id, r.remaining, r.bucket])).toEqual(expect.arrayContaining([["inst_202_v2_1", "10000000", "d8_30"], ["inst_202_v2_2", "10000000", "not_due"], ["inst_202_v2_3", "40000000", "not_due"]]));
    expect(r202.find((r: any) => r.installment_id === "inst_202_v2_1").days_overdue).toBe(8);
    expect(r202[0].dispute.code).toBe("DS-202");
    const r204 = rows.find((r: any) => r.order_code === "DH-204");
    expect(r204.days_overdue).toBe(13);
    expect(r204.due_label).toBe("Quá hạn 13 ngày");
    const overdue = ok(await la.get("/api/v1/receivables?bucket=overdue")).rows;
    expect(overdue.map((r: any) => r.order_code).sort()).toEqual(["DH-202", "DH-204"]);
  });

  it("Sales chỉ thấy công nợ đơn mình; quản trị kỹ thuật không đọc công nợ", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const d = ok(await ma.get("/api/v1/receivables"));
    expect([...new Set(d.rows.map((r: any) => r.order_code))].sort()).toEqual(["DH-201", "DH-202"]);
    expect(d.summary.receivable).toBe("90000000");
    const tu = await t.login("tuan@taki.demo");
    const d2 = ok(await tu.get("/api/v1/receivables"));
    expect([...new Set(d2.rows.map((r: any) => r.order_code))]).toEqual(["DH-204"]);
    expect(d2.summary.receivable).toBe("20000000");
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/receivables")).statusCode).toBe(403);
  });

  it("ngày chốt quá khứ tính lại tuổi nợ theo ngày đó (DH-202 chưa quá hạn ngày 15/11)", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = ok(await la.get("/api/v1/receivables?as_of=2026-11-15"));
    const r = d.rows.find((x: any) => x.installment_id === "inst_202_v2_1");
    expect(r.bucket).toBe("not_due");
  });
});


// =====================================================================================================================
describe("Màn tổng hợp trên dữ liệu ban đầu (M21, M22, M24, M25)", () => {
  it("GATE-001: khách trả 10, phí 0,2, ngân hàng nhận 9,8, chênh lệch 0; đơn DH-205 vẫn nhận 10 (AC25)", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = ok(await la.get("/api/v1/reconciliation"));
    const g = d.gateway_case;
    expect(g.dataset).toBe("SCENARIO");
    expect(g.rows.map((r: any) => [r.key, r.amount, r.ref])).toEqual([["customer", "10000000", "GATE-001"], ["fee", "200000", "FEE-001"], ["bank", "9800000", "SETTLE-001"], ["difference", "0", "Khớp tổng"]]);
    expect(g.orders_allocated).toEqual([{ order_id: "ord_205", order_code: "DH-205", amount: "10000000" }]);
    // Phí cổng không làm khách nợ thêm
    const sc = ok(await la.get("/api/v1/receivables?dataset=SCENARIO"));
    expect(sc.summary.receivable).toBe("0");
    // Lớp 1: TX-005 đã xác nhận nhưng chưa rõ khách → chưa khớp
    const tx5 = d.customer_layer.lines.find((l: any) => l.label.startsWith("TX-005"));
    expect(tx5.status).toBe("unmatched");
  });

  it("hàng ngoại lệ: mã nguồn, giá trị, vấn đề, người phụ trách như màn M22", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = ok(await la.get("/api/v1/reconciliation/exceptions"));
    const by = Object.fromEntries(d.items.map((i: any) => [i.source_code, i]));
    expect(by["TX-005"].amount).toBe("5000000");
    expect(by["TX-005"].owner_label).toBe("Lan Anh");
    expect(by["TX-006"].kind_label).toBe("Chờ xác nhận nguồn");
    expect(by["BATCH-07"].value_label).toBe("1 dòng");
    expect(by["BATCH-07"].owner_label).toBe("Kế toán");
    expect(by["GATE-009"].value_label).toBe("Chưa rõ");
    expect(by["GATE-009"].kind_label).toBe("Thiếu payout");
    expect(by["GATE-009"].outcome_label).toBe("Chưa xác định");
    expect(by["TX-005"].actions.allocate_link).toBe("/payments/rcpt_tx005/allocate");
  });

  it("M25: RF-201 đã hoàn, RF-205 chờ duyệt (tình huống riêng), DS-202 đang xem xét", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = ok(await la.get("/api/v1/refunds"));
    const rf = Object.fromEntries(d.refunds.map((r: any) => [r.code, r]));
    expect(rf["RF-201"].status_label).toBe("Đã hoàn");
    expect(rf["RF-201"].source_label).toBe("TX-002 / DH-201");
    expect(rf["RF-205"].status_label).toBe("Chờ duyệt");
    expect(rf["RF-205"].dataset).toBe("SCENARIO");
    expect(rf["RF-205"].source_label).toBe("Hồ sơ demo riêng");
    expect(d.disputes.find((x: any) => x.code === "DS-202").status_label).toBe("Đang xem xét");
  });

  it("AC27 trên DH-201: (120 − 6) − (90 − 6) = 30; nếu chỉ hoàn không giảm nghĩa vụ là 120 − (90 − 6) = 36 (AC26)", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = ok(await la.get("/api/v1/refunds/rf_201"));
    const e = d.obligation_explain;
    expect([e.original, e.adjustments_down, e.gross_allocated, e.refunded, e.net_allocated]).toEqual(["120000000", "6000000", "90000000", "6000000", "84000000"]);
    expect(e.with_reduction.receivable).toBe("30000000");
    expect(e.without_reduction.receivable).toBe("36000000");
    expect(e.receivable_now).toBe("30000000");
    expect(d.ledger_entries.map((x: any) => x.amount)).toEqual(["6000000"]);
  });

  it("M24: DH-204 chờ duyệt (quá hạn 13 ngày), DH-202 tạm dừng (quá hạn 8 ngày), DH-201 chưa gửi (hạn 30/11)", async () => {
    const la = await t.login("lananh@taki.demo");
    const d = ok(await la.get("/api/v1/reminders"));
    const by = Object.fromEntries(d.items.map((i: any) => [i.order.code, i]));
    expect([by["DH-204"].remaining_now, by["DH-204"].due_label, by["DH-204"].status_label]).toEqual(["20000000", "Quá hạn 13 ngày", "Chờ duyệt"]);
    expect([by["DH-202"].remaining_now, by["DH-202"].due_label, by["DH-202"].status_label]).toEqual(["10000000", "Quá hạn 8 ngày", "Tạm dừng"]);
    expect([by["DH-201"].remaining_now, by["DH-201"].due_label, by["DH-201"].status_label]).toEqual(["6000000", "Hạn 30/11", "Chưa gửi"]);
    expect(by["DH-202"].live.outcome).toBe("pause");
    expect(d.policy.status_label).toBe("Đang áp dụng");
  });
});


// =====================================================================================================================
describe("Phiên đối soát (M21)", () => {
  it("phiên payout tự khớp: khớp 10 triệu, phí 0,2 triệu, chênh lệch 0", async () => {
    const th = await t.login("thuha@taki.demo");
    const b = ok(await th.post("/api/v1/reconciliation/batches", { kind: "gateway_payout", period_from: "2026-11-18", period_to: "2026-11-20", legal_entity_id: "le_edu", dataset: "SCENARIO" }, idem()), 201);
    expect(b.matched_total).toBe("10000000");
    expect(b.fee_total).toBe("200000");
    expect(b.difference).toBe("0");
    expect(b.closing_total).toBe("9800000");
    expect(b.code).not.toBe("RECE-001");
  });

  it("duyệt khớp: người lập gửi, trưởng tài chính duyệt; chốt kỳ lưu snapshot; mở lại phiên đã chốt tạo điều chỉnh kỳ", async () => {
    const th = await t.login("thuha@taki.demo");
    const b = ok(await th.post("/api/v1/reconciliation/batches", { kind: "customer_receipts", period_from: "2026-11-21", period_to: "2026-11-23", legal_entity_id: "le_taki" }, idem()), 201);
    expect(b.unmatched_total).toBe("5000000");
    expect(b.opening_total).toBe("150000000");
    expect(b.closing_total).toBe("155000000");
    const s = ok(await th.post(`/api/v1/reconciliation/batches/${b.id}/submit`, { expected_version: b.version }, idem()));
    expect(s.status).toBe("in_review");
    expect(s.approval.state).toBe("pending");
    // Tài chính (không có quyền duyệt) không tự duyệt
    const ap = ok(await th.get(`/api/v1/approvals/${s.approval.id}`));
    const denied = await th.post(`/api/v1/approvals/${s.approval.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, idem());
    expect([403]).toContain(denied.statusCode);
    const la = await t.login("lananh@taki.demo");
    ok(await approveWithStepUp(la, s.approval.id));
    const after = ok(await la.get(`/api/v1/reconciliation/batches/${b.id}`));
    expect(after.status).toBe("approved");
    expect(after.approved_by.id).toBe("mem_lananh");
    const closed = ok(await la.post(`/api/v1/reconciliation/batches/${b.id}/close`, { expected_version: after.version }, idem()));
    expect(closed.status).toBe("closed");
    expect(closed.snapshot.totals.matched).toBe(after.matched_total);
    expect((await la.post(`/api/v1/reconciliation/batches/${b.id}/reopen`, { expected_version: closed.version }, idem())).statusCode).toBe(422);
    const adj = await la.post(`/api/v1/reconciliation/batches/${b.id}/reopen`, { expected_version: closed.version, reason: "Ngân hàng gửi bổ sung giao dịch ngày 22/11" }, idem());
    expect(adj.statusCode).toBe(201);
    expect(data(adj).adjusts.code).toBe(b.code);
    expect(data(adj).snapshot.adjusts.id).toBe(b.id);
    const still = ok(await la.get(`/api/v1/reconciliation/batches/${b.id}`));
    expect(still.status).toBe("closed");
  });

  it("người duyệt phiên phải khác người lập (kể cả khi người khác gửi duyệt)", async () => {
    const la = await t.login("lananh@taki.demo", { stepUp: true });
    const b = ok(await la.post("/api/v1/reconciliation/batches", { kind: "customer_receipts", period_from: "2026-11-01", period_to: "2026-11-20", legal_entity_id: "le_taki" }, idem()), 201);
    const th = await t.login("thuha@taki.demo");
    const s = ok(await th.post(`/api/v1/reconciliation/batches/${b.id}/submit`, { expected_version: b.version }, idem()));
    const r = await approveWithStepUp(la, s.approval.id);
    expect(r.statusCode).toBe(403);
    expect(body(r).code).toBe("SEGREGATION_VIOLATION");
    expect(ok(await la.get(`/api/v1/reconciliation/batches/${b.id}`)).status).toBe("in_review");
  });

  it("Sales không xem đối soát", async () => {
    const ma = await t.login("minhanh@taki.demo");
    expect((await ma.get("/api/v1/reconciliation")).statusCode).toBe(403);
    expect((await ma.get("/api/v1/reconciliation/exceptions")).statusCode).toBe(403);
  });
});


// =====================================================================================================================
describe("Ngoại lệ đối soát (M22)", () => {
  it("phân công có hạn tra soát; không bỏ qua khoản thu còn tiền chưa phân bổ", async () => {
    const la = await t.login("lananh@taki.demo");
    const ex = ok(await la.get("/api/v1/reconciliation/exceptions/exc_gate009"));
    const past = await la.post("/api/v1/exceptions/exc_gate009/assign", { owner_member_id: "mem_thuha", due_at: "2026-11-20T10:00:00+07:00", expected_version: ex.version }, idem());
    expect(past.statusCode).toBe(422);
    const notFin = await la.post("/api/v1/exceptions/exc_gate009/assign", { owner_member_id: "mem_minhanh", due_at: "2026-11-25T17:00:00+07:00", expected_version: ex.version }, idem());
    expect(notFin.statusCode).toBe(422);
    const a = ok(await la.post("/api/v1/exceptions/exc_gate009/assign", { owner_member_id: "mem_thuha", due_at: "2026-11-25T17:00:00+07:00", expected_version: ex.version }, idem()));
    expect(a.status).toBe("assigned");
    expect(a.owner.id).toBe("mem_thuha");
    const stale = await la.post("/api/v1/exceptions/exc_gate009/assign", { owner_member_id: "mem_lananh", due_at: "2026-11-25T17:00:00+07:00", expected_version: ex.version }, idem());
    expect(stale.statusCode).toBe(409);
    const th = await t.login("thuha@taki.demo");
    const cm = ok(await th.post("/api/v1/exceptions/exc_gate009/comment", { text: "Đã gửi tra soát cổng thu về payout của GATE-009", start_investigation: true }, idem()));
    expect(cm.status).toBe("investigating");
    const tx5 = ok(await la.get("/api/v1/reconciliation/exceptions/exc_tx005"));
    const dis = await la.post("/api/v1/exceptions/exc_tx005/dismiss", { reason: "Không xác định được người chuyển", expected_version: tx5.version }, idem());
    expect(dis.statusCode).toBe(422);
    expect(body(dis).code).toBe("GATE_FAILED");
  });
});


// =====================================================================================================================
describe("Nhập sao kê (AC20)", () => {
  it("webhook ghi giao dịch trước, sao kê cùng mã: một khoản thu, hai bằng chứng", async () => {
    await t.db.tenantTx("tn_taki", (q) => ingestSourceTransaction(q, { tenantId: "tn_taki", legalEntityId: "le_taki", provider: "bank_demo", merchantAccount: "BANK-DEMO-TAKI", externalId: "BNK-G4-WH-0001", amount: "7000000", currency: "VND", txnDate: "2026-11-23", description: "CK G4 KIEM THU", dataset: "DEMO-A", evidence: { source_kind: "webhook", source_ref: "bank_demo:evt_g4_wh_1", trusted: true }, actor: "system:webhook", at: "2026-11-23T02:00:00.000Z", traceId: "trc_g4" }));
    expect((await receiptsOf("BNK-G4-WH-0001")).length).toBe(1);
    const th = await t.login("thuha@taki.demo");
    const imp = ok(await th.post("/api/v1/statements/import", { file_name: "saoke_g4_1.csv", legal_entity_id: "le_taki", rows: [{ "Ngày": "23/11/2026", "Số tiền": "7.000.000", "Nội dung": "CK G4 KIEM THU", "Mã GD": "BNK-G4-WH-0001" }] }, idem()), 201);
    expect(imp.status).toBe("validated");
    expect(imp.rows[0].status).toBe("duplicate");
    expect(imp.rows[0].error).toMatch(/webhook/);
    const c = ok(await th.post(`/api/v1/statements/${imp.id}/commit`, {}, idem()));
    expect(c.status).toBe("committed");
    expect(c.result.receipts_created).toEqual([]);
    const rc = await receiptsOf("BNK-G4-WH-0001");
    expect(rc.length).toBe(1);
    expect((await evidenceOf("BNK-G4-WH-0001")).map((e: any) => e.source_kind)).toEqual(["statement", "webhook"]);
    // Commit lần hai bị từ chối (không ghi hai lần)
    expect((await th.post(`/api/v1/statements/${imp.id}/commit`, {}, idem())).statusCode).toBe(409);
  });

  it("hai tệp chứa cùng giao dịch: không cộng lại", async () => {
    const th = await t.login("thuha@taki.demo");
    const row = { "Ngày": "2026-11-23", "Số tiền": "4000000", "Nội dung": "CK DEMO KHACH MOI", "Mã GD": "BNK-G4-0002" };
    const a = ok(await th.post("/api/v1/statements/import", { file_name: "tep_a.csv", legal_entity_id: "le_taki", rows: [row] }, idem()), 201);
    const b = ok(await th.post("/api/v1/statements/import", { file_name: "tep_b.csv", legal_entity_id: "le_taki", rows: [row] }, idem()), 201);
    expect(a.rows[0].status).toBe("valid");
    expect(b.rows[0].status).toBe("valid");
    const ca = ok(await th.post(`/api/v1/statements/${a.id}/commit`, {}, idem()));
    expect(ca.result.receipts_created.length).toBe(1);
    const cb = ok(await th.post(`/api/v1/statements/${b.id}/commit`, {}, idem()));
    expect(cb.result.receipts_created).toEqual([]);
    expect(cb.result.evidence_linked.length).toBe(1);
    expect((await receiptsOf("BNK-G4-0002")).length).toBe(1);
    expect((await evidenceOf("BNK-G4-0002")).length).toBe(2);
  });

  it("dòng thiếu mã cùng số tiền/ngày/nội dung: va chạm, không gộp, có ngoại lệ", async () => {
    const th = await t.login("thuha@taki.demo");
    const csv = "Ngày,Số tiền,Nội dung,Mã GD\n22/11/2026,3.500.000,CK HOC PHI LOP K2,\n22/11/2026,3.500.000,CK HOC PHI LOP K2,\n31/02/2026,1000,SAI NGAY,\n22/11/2026,-500000,PHI CHI RA,\n";
    const r = await csvImport(t, th, csv, "file_name=saoke_thieu_ma.csv&legal_entity_id=le_taki");
    expect(r.statusCode).toBe(201);
    const imp = data(r);
    expect(imp.rows.map((x: any) => x.status)).toEqual(["valid", "collision", "error", "error"]);
    expect(imp.rows[0].fingerprint).toMatch(/^fp:/);
    expect(imp.rows[1].exception.code).toMatch(/^EX-/);
    const before = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM receipts");
    ok(await th.post(`/api/v1/statements/${imp.id}/commit`, {}, idem()));
    const after = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM receipts");
    expect(after[0].n - before[0].n).toBe(1);
    const again = data(await csvImport(t, th, "Ngày,Số tiền,Nội dung,Mã GD\n22/11/2026,3.500.000,CK HOC PHI LOP K2,\n", "file_name=saoke_thieu_ma_lan2.csv&legal_entity_id=le_taki"));
    expect(again.rows[0].status).toBe("collision");
  });

  it("thiếu cột bắt buộc: 422, không tạo lô", async () => {
    const th = await t.login("thuha@taki.demo");
    const r = await csvImport(t, th, "Ngay giao dich,Ghi chu\n23/11/2026,abc\n", "file_name=sai.csv&legal_entity_id=le_taki");
    expect(r.statusCode).toBe(422);
  });

  it("BATCH-07: dòng trùng chỉ liên kết bằng chứng TX-005, dòng hợp lệ tạo khoản thu, dòng va chạm chờ kết luận", async () => {
    const th = await t.login("thuha@taki.demo");
    const pre = ok(await th.get("/api/v1/statements/imp_batch07"));
    expect(pre.rows.map((x: any) => x.status)).toEqual(["duplicate", "valid", "collision"]);
    const c = ok(await th.post("/api/v1/statements/imp_batch07/commit", {}, idem()));
    expect(c.result.receipts_created.length).toBe(1);
    expect((await evidenceOf("BNK-20261122-0004")).map((e: any) => e.source_ref).sort()).toEqual(["BATCH-06#9", "BATCH-07#1"]);
    expect((await receiptsOf("BNK-20261122-0004")).length).toBe(1);
    const ex = ok(await th.get("/api/v1/reconciliation/exceptions/exc_batch07"));
    expect(ex.actions.import_choice).toBe(true);
    const bad = await th.post("/api/v1/exceptions/exc_batch07/resolve", { resolution: "Đối chiếu ngân hàng", evidence_ref: "", expected_version: ex.version }, idem());
    expect(bad.statusCode).toBe(422);
    const res = ok(await th.post("/api/v1/exceptions/exc_batch07/resolve", { resolution: "Ngân hàng xác nhận là hai giao dịch học phí riêng", evidence_ref: "Thư tra soát ngân hàng DEMO-TS-07", expected_version: ex.version, import_action: "commit_as_new" }, idem()));
    expect(res.status).toBe("resolved");
    expect(res.receipt_created).toMatch(/^TX-/);
  });
});


// =====================================================================================================================
describe("Hoàn tiền: tách người, AC26-AC29, AC37", () => {
  it("AC37 + tách người: duyệt RF-205 cần MFA; hash cũ bị APPROVAL_STALE; gửi lặp cùng khoá trả cùng kết quả; người duyệt không thực hiện; tài chính thực hiện", async () => {
    const la = await t.login("lananh@taki.demo");
    const det = ok(await la.get("/api/v1/refunds/rf_205"));
    expect(det.approval.code).toBe("AP-303");
    expect(det.approval.can_decide).toBe(true);
    expect(det.transfer_label).toBe("Chưa thực hiện");
    const ap = det.approval;
    const noMfa = await la.post(`/api/v1/approvals/${ap.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, idem());
    expect(noMfa.statusCode).toBe(401);
    expect(body(noMfa).code).toBe("STEP_UP_REQUIRED");
    await la.stepUp();
    const stale = await la.post(`/api/v1/approvals/${ap.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: `sha256:${"0".repeat(64)}` }, idem());
    expect(stale.statusCode).toBe(409);
    expect(body(stale).code).toBe("APPROVAL_STALE");
    const key = idem("ac37");
    const first = await la.post(`/api/v1/approvals/${ap.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, key);
    expect(first.statusCode).toBe(200);
    const replay = await la.post(`/api/v1/approvals/${ap.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, key);
    expect(replay.statusCode).toBe(200);
    expect(replay.headers["idempotent-replay"]).toBe("true");
    expect(replay.json()).toEqual(first.json());
    const n = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM approval_decisions WHERE approval_id = $1 AND decision = 'approved'", [ap.id]);
    expect(n[0].n).toBe(1);
    const again = await la.post(`/api/v1/approvals/${ap.id}/decisions`, { decision: "approved", expected_version: ap.version, content_hash: ap.content_hash }, idem());
    expect(again.statusCode).toBe(409);
    const rf = ok(await la.get("/api/v1/refunds/rf_205"));
    expect(rf.status).toBe("approved");
    expect(rf.approved_by.id).toBe("mem_lananh");
    expect(rf.transfer_label).toBe("Đã duyệt, chưa thực hiện");
    // Người duyệt không có quyền thực hiện
    const laExec = await la.post("/api/v1/refund-requests/rf_205/execute", { expected_version: rf.version }, idem());
    expect(laExec.statusCode).toBe(403);
    const th = await t.login("thuha@taki.demo");
    const noStep = await th.post("/api/v1/refund-requests/rf_205/execute", { expected_version: rf.version }, idem());
    expect(noStep.statusCode).toBe(401);
    await th.stepUp();
    const ex = ok(await th.post("/api/v1/refund-requests/rf_205/execute", { expected_version: rf.version }, idem()));
    expect(ex.outcome).toBe("succeeded");
    expect(ex.refund.status).toBe("succeeded");
    expect(ex.refund.executed_by.id).toBe("mem_thuha");
    expect(ex.refund.code).toBe("RF-205");
    // Hoàn không giảm nghĩa vụ: DH-205 còn phải thu 2 triệu (tình huống riêng)
    const sc = ok(await la.get("/api/v1/receivables?dataset=SCENARIO"));
    expect(sc.summary.receivable).toBe("2000000");
  });

  it("AC26 bằng API: hoàn 5 triệu DH-203 không kèm điều chỉnh → còn phải thu 40 − (40 − 5) = 5", async () => {
    const tu = await t.login("tuan@taki.demo");
    const src = ok(await tu.get("/api/v1/refund-sources?order_id=ord_203"));
    expect(src[0].code).toBe("TX-004");
    expect(src[0].orders[0].available).toBe("40000000");
    const c = ok(await tu.post("/api/v1/refund-requests", { receipt_id: "rcpt_tx004", order_id: "ord_203", amount: "5000000", reason: "Khách huỷ 1 buổi workshop", beneficiary_ref: "source" }, idem()), 201);
    expect(c.status).toBe("pending_approval");
    expect(c.beneficiary_verified).toBe(true);
    expect(c.reserved_now).toBe("5000000");
    expect(c.balance.refundable).toBe("35000000");
    const la = await t.login("lananh@taki.demo", { stepUp: true });
    ok(await approveWithStepUp(la, c.approval.id));
    const th = await t.login("thuha@taki.demo", { stepUp: true });
    const cur = ok(await th.get(`/api/v1/refunds/${c.id}`));
    const ex = ok(await th.post(`/api/v1/refund-requests/${c.id}/execute`, { expected_version: cur.version }, idem()));
    expect(ex.outcome).toBe("succeeded");
    expect(ex.refund.obligation_explain.without_reduction.receivable).toBe("5000000");
    expect(ex.refund.obligation_explain.with_reduction.receivable).toBe("0");
    const ar = ok(await la.get("/api/v1/receivables"));
    expect(ar.rows.filter((r: any) => r.order_code === "DH-203").map((r: any) => r.remaining)).toEqual(["5000000"]);
    expect(ar.summary.receivable).toBe("115000000");
  });

  it("AC28: hai yêu cầu hoàn đồng thời vượt số có thể hoàn chỉ giữ chỗ một", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const mk = () => ma.post("/api/v1/refund-requests", { receipt_id: "rcpt_tx001", order_id: "ord_201", amount: "35000000", reason: "Kiểm thử hai yêu cầu đồng thời", beneficiary_ref: "source" }, idem("ac28"));
    const [a, b] = await Promise.all([mk(), mk()]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([201, 422]);
    const fail = a.statusCode === 422 ? a : b;
    expect(body(fail).code).toBe("INSUFFICIENT_AVAILABLE");
    expect(body(fail).safe_context.available).toBe("25000000");
    const inflight = await t.db.tq("tn_taki", "SELECT coalesce(sum(amount),0)::text AS s FROM refund_requests WHERE receipt_id = 'rcpt_tx001' AND status IN ('pending_approval','approved','processing','unknown')");
    expect(inflight[0].s).toMatch(/^35000000/);
  });

  it("AC29: hoàn timeout sau khi nhà cung cấp đã làm → Chưa rõ; tra soát → thành công, không tạo mã hoàn mới", async () => {
    const huy = await t.login("huy@taki.demo");
    ok(await huy.post("/api/v1/integrations/bank/simulate", { operation: "refund", mode: "timeout_after_commit" }, idem()));
    const ma = await t.login("minhanh@taki.demo");
    const c = ok(await ma.post("/api/v1/refund-requests", { receipt_id: "rcpt_tx002", order_id: "ord_201", amount: "3000000", reason: "Hoàn phí tài liệu in", beneficiary_ref: "source" }, idem()), 201);
    const la = await t.login("lananh@taki.demo", { stepUp: true });
    ok(await approveWithStepUp(la, c.approval.id));
    const th = await t.login("thuha@taki.demo", { stepUp: true });
    const v = ok(await th.get(`/api/v1/refunds/${c.id}`)).version;
    const ex = ok(await th.post(`/api/v1/refund-requests/${c.id}/execute`, { expected_version: v }, idem()));
    expect(ex.outcome).toBe("unknown");
    expect(ex.refund.status).toBe("unknown");
    expect(ex.refund.reserved_now).toBe("3000000");
    const retry = await th.post(`/api/v1/refund-requests/${c.id}/execute`, { expected_version: ex.refund.version }, idem());
    expect(retry.statusCode).toBe(409);
    expect(body(retry).code).toBe("OUTCOME_UNKNOWN");
    const countBefore = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM refund_requests");
    const rec = ok(await th.post(`/api/v1/refund-requests/${c.id}/reconcile`, {}, idem()));
    expect(rec.outcome).toBe("succeeded");
    expect(rec.refund.status).toBe("succeeded");
    expect(rec.refund.code).toBe(c.code);
    const countAfter = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM refund_requests");
    expect(countAfter[0].n).toBe(countBefore[0].n);
    const sbx = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM sandbox_external WHERE connector = 'bank' AND request_key = $1", [`rfk_${c.id}`]);
    expect(sbx[0].n).toBe(1);
    expect(rec.refund.ledger_entries.length).toBe(1);
  });

  it("AC29: timeout trước khi nhà cung cấp nhận → tra soát không thấy → thực hiện lại CÙNG mã yêu cầu", async () => {
    const huy = await t.login("huy@taki.demo");
    ok(await huy.post("/api/v1/integrations/bank/simulate", { operation: "refund", mode: "timeout_before_commit" }, idem()));
    const ma = await t.login("minhanh@taki.demo");
    const c = ok(await ma.post("/api/v1/refund-requests", { receipt_id: "rcpt_tx002", order_id: "ord_201", amount: "2000000", reason: "Hoàn chi phí hội thảo", beneficiary_ref: "source" }, idem()), 201);
    const la = await t.login("lananh@taki.demo", { stepUp: true });
    ok(await approveWithStepUp(la, c.approval.id));
    const th = await t.login("thuha@taki.demo", { stepUp: true });
    const v = ok(await th.get(`/api/v1/refunds/${c.id}`)).version;
    const ex = ok(await th.post(`/api/v1/refund-requests/${c.id}/execute`, { expected_version: v }, idem()));
    expect(ex.outcome).toBe("unknown");
    const rec = ok(await th.post(`/api/v1/refund-requests/${c.id}/reconcile`, {}, idem()));
    expect(rec.outcome).toBe("not_found");
    expect(rec.refund.status).toBe("failed");
    expect(rec.refund.actions.execute.retry).toBe(true);
    const again = ok(await th.post(`/api/v1/refund-requests/${c.id}/execute`, { expected_version: rec.refund.version }, idem()));
    expect(again.outcome).toBe("succeeded");
    expect(again.refund.code).toBe(c.code);
    const keys = await t.db.tq("tn_taki", "SELECT provider_request_key FROM refund_requests WHERE id = $1", [c.id]);
    expect(keys[0].provider_request_key).toBe(`rfk_${c.id}`);
    const calls = await t.db.tq("tn_taki", "SELECT outcome FROM connector_calls WHERE request_key = $1 ORDER BY created_at, id", [`rfk_${c.id}`]);
    expect(calls.map((x: any) => x.outcome)).toEqual(["timeout", "lookup_not_found", "ok"]);
  });

  it("người đề nghị không tự duyệt; giữ chỗ được giải phóng khi huỷ", async () => {
    const la = await t.login("lananh@taki.demo", { stepUp: true });
    const c = ok(await la.post("/api/v1/refund-requests", { receipt_id: "rcpt_tx005", amount: "1000000", reason: "Hoàn tiền khách chuyển nhầm", beneficiary_ref: "source" }, idem()), 201);
    const self = await approveWithStepUp(la, c.approval.id);
    expect(self.statusCode).toBe(403);
    expect(body(self).code).toBe("SEGREGATION_VIOLATION");
    const cancel = ok(await la.post(`/api/v1/refund-requests/${c.id}/cancel`, { reason: "Đã liên hệ được khách để phân bổ", expected_version: c.version }, idem()));
    expect(cancel.status).toBe("cancelled");
    expect(cancel.balance.refundable).toBe("5000000");
  });
});


// =====================================================================================================================
describe("Nhắc thu và tranh chấp (M24, AC30)", () => {
  it("AC30: tranh chấp mở khi nhắc đã duyệt chờ gửi → kiểm tra lại, tạm dừng, nợ không đổi", async () => {
    const th = await t.login("thuha@taki.demo");
    const rm = ok(await th.get("/api/v1/reminders/rem_204"));
    const s = ok(await th.post("/api/v1/reminders/rem_204/submit", { expected_version: rm.version }, idem()));
    expect(s.approval.state).toBe("pending");
    const la = await t.login("lananh@taki.demo");
    ok(await approveWithStepUp(la, s.approval.id));
    const sched = ok(await th.get("/api/v1/reminders/rem_204"));
    expect(sched.status).toBe("scheduled");
    const pv = ok(await th.post("/api/v1/reminders/rem_204/preview", {}, idem()));
    expect(pv.sendable).toBe(true);
    expect(pv.message.body).toContain("20.000.000 đ");
    // Tranh chấp được ghi ở nơi khác (không tự tạm dừng nhắc) → bước gửi phải tự kiểm tra lại
    const ds = ok(await th.post("/api/v1/disputes", { order_id: "ord_204", amount: "20000000", reason: "Khách khiếu nại chất lượng tài liệu đầu vào", pause_reminders: false }, idem()), 201);
    expect(ds.status).toBe("open");
    const send = ok(await th.post("/api/v1/reminders/rem_204/send", {}, idem()));
    expect(send.outcome).toBe("paused");
    expect(send.reminder.status).toBe("paused");
    expect(send.reminder.pause_reason).toContain(ds.code);
    const ar = ok(await la.get("/api/v1/receivables"));
    expect(ar.rows.find((r: any) => r.order_code === "DH-204").remaining).toBe("20000000");
    const sent = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM audit_events WHERE object_id = 'rem_204' AND action = 'reminder.sent'");
    expect(sent[0].n).toBe(0);
  });

  it("gửi nhắc đã duyệt; gửi lại (retry) không gửi lần hai", async () => {
    const th = await t.login("thuha@taki.demo");
    const rm = ok(await th.get("/api/v1/reminders/rem_201"));
    const s = ok(await th.post("/api/v1/reminders/rem_201/submit", { expected_version: rm.version }, idem()));
    const la = await t.login("lananh@taki.demo");
    ok(await approveWithStepUp(la, s.approval.id));
    const a = ok(await th.post("/api/v1/reminders/rem_201/send", {}, idem()));
    expect(a.outcome).toBe("sent");
    expect(a.simulated).toBe(true);
    const b = ok(await th.post("/api/v1/reminders/rem_201/send", {}, idem()));
    expect(b.outcome).toBe("already_sent");
    const sent = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM audit_events WHERE object_id = 'rem_201' AND action = 'reminder.sent'");
    expect(sent[0].n).toBe(1);
  });

  it("không lập nhắc cho đợt đã thu đủ hoặc người nhận ngoài khách hàng", async () => {
    const th = await t.login("thuha@taki.demo");
    const paid = await th.post("/api/v1/reminders", { order_id: "ord_201", installment_ids: ["inst_201_v2_1"], channel: "email", recipient_contact_id: "con_minhan_an", template_key: "overdue_first", scheduled_at: "2026-11-24T09:00:00+07:00" }, idem());
    expect(paid.statusCode).toBe(422);
    const other = await th.post("/api/v1/reminders", { order_id: "ord_202", installment_ids: ["inst_202_v2_3"], channel: "email", recipient_contact_id: "con_daiviet_viet", template_key: "due_soon", scheduled_at: "2026-11-24T09:00:00+07:00" }, idem());
    expect(other.statusCode).toBe(422);
    const okR = ok(await th.post("/api/v1/reminders", { order_id: "ord_202", installment_ids: ["inst_202_v2_3"], channel: "email", recipient_contact_id: "con_binhminh_ketoan", template_key: "due_soon", scheduled_at: "2026-11-24T09:00:00+07:00" }, idem()), 201);
    expect(okR.status).toBe("draft");
    expect(okR.remaining_now).toBe("40000000");
    // DH-202 đang tranh chấp: chưa gửi duyệt được
    const sub = await th.post(`/api/v1/reminders/${okR.id}/submit`, { expected_version: okR.version }, idem());
    expect(sub.statusCode).toBe(422);
    expect(body(sub).code).toBe("GATE_FAILED");
  });

  it("chargeback DS-202 được xác nhận: ghi bút toán hoàn tương ứng + việc đánh giá lại quyền lợi; Sales không chuyển trạng thái", async () => {
    const ma = await t.login("minhanh@taki.demo");
    const ds = ok(await ma.get("/api/v1/disputes/ds_202"));
    expect(ds.status).toBe("reviewing");
    const denied = await ma.post("/api/v1/disputes/ds_202/transition", { to: "chargeback", reason: "Ngân hàng xác nhận hoàn thanh toán", resolution: "Chargeback 10 triệu", expected_version: ds.version, receipt_id: "rcpt_tx003" }, idem());
    expect(denied.statusCode).toBe(403);
    const la = await t.login("lananh@taki.demo", { stepUp: true });
    const r = ok(await la.post("/api/v1/disputes/ds_202/transition", { to: "chargeback", reason: "Ngân hàng xác nhận hoàn thanh toán", resolution: "Chargeback 10 triệu theo thông báo ngân hàng DEMO", expected_version: ds.version, receipt_id: "rcpt_tx003" }, idem()));
    expect(r.status).toBe("chargeback");
    expect(r.chargeback_refund_code).toMatch(/^RF-/);
    expect(r.order_money.net_allocated).toBe("10000000");
    expect(r.order_money.obligation).toBe("80000000");
    const wi = await t.db.tq("tn_taki", "SELECT kind, status FROM work_items WHERE dedupe_key = 'chargeback_review:ds_202'");
    expect(wi).toEqual([{ kind: "entitlement_review", status: "open" }]);
  });

  it("lịch tự động chỉ gửi khi chính sách bật tự động; tick không gửi khi đang tắt", async () => {
    const th = await t.login("thuha@taki.demo");
    const c = ok(await th.post("/api/v1/reminders", { order_id: "ord_201", installment_ids: ["inst_201_v2_3"], channel: "email", recipient_contact_id: "con_minhan_an", template_key: "due_soon", scheduled_at: "2026-11-27T09:00:00+07:00" }, idem()), 201);
    const s = ok(await th.post(`/api/v1/reminders/${c.id}/submit`, { expected_version: c.version }, idem()));
    const la = await t.login("lananh@taki.demo");
    ok(await approveWithStepUp(la, s.approval.id));
    t.clock.advance(60 * 24 * 4);
    const status = async () => (await t.db.tq<{ status: string }>("tn_taki", "SELECT status FROM reminders WHERE id = $1", [c.id]))[0].status;
    await tickScheduler(t.deps);
    expect(await status()).toBe("scheduled");
    // Nút dừng tự động hoá (M30) chặn cả khi chính sách đã bật tự động
    await t.db.tenantTx("tn_taki", async (q) => {
      await q.query("UPDATE reminder_policies SET auto_enabled = true WHERE id = 'rmp_v1'");
      await q.query("INSERT INTO automation_freezes (id, tenant_id, scope_type, scope_id, reason, active, frozen_by, frozen_at) VALUES ('frz_g4_test','tn_taki','rule','reminder_auto','Kiểm thử nút dừng',true,'mem_lananh',now())");
    });
    await tickScheduler(t.deps);
    expect(await status()).toBe("scheduled");
    await t.db.tenantTx("tn_taki", (q) => q.query("UPDATE automation_freezes SET active = false WHERE id = 'frz_g4_test'"));
    await tickScheduler(t.deps);
    expect(await status()).toBe("sent");
    const by = await t.db.tq("tn_taki", "SELECT actor_id FROM audit_events WHERE object_id = $1 AND action = 'reminder.sent'", [c.id]);
    expect(by.map((x: any) => x.actor_id)).toEqual(["system:reminder_scheduler"]);
  });
});
