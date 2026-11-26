/**
 * Test G4: tính hoa hồng, sổ, hoàn huỷ, release, kỳ đối soát, bảng kê, cổng hoa hồng/bảng kê.
 * Sự kiện nguồn đi qua POST /api/v1/sandbox/source-events (lananh: quyền source.ingest) hoặc POST /api/v1/source-events có chữ ký.
 * Mỗi test tạo đơn/dòng/event riêng (khách và coupon của P-003 HA-DEMO) để không phụ thuộc thứ tự; kịch bản đổi dữ liệu DEMO-A
 * (AC25 hoàn O-001, AC28 chốt kỳ) và kiểm tổng DEMO-A (AC40) chạy trên app riêng.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentHash } from "@taki/domain/server";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";
import { recomputeLine } from "./lib/ledger";

const T = "tn_taki";

interface Ev {
  event_id: string;
  aggregate_id: string;
  aggregate_version: number;
  occurred_at: string;
  event_type: string;
  payload: Record<string, unknown>;
}

async function sandbox(a: Agent, ev: Ev) {
  const r = await a.post("/api/v1/sandbox/source-events", { schema_version: "1", correlation_id: `corr_${ev.event_id}`, process_now: true, ...ev }, idem("g4ev"));
  expect(r.statusCode, r.body).toBe(202);
  return r.json().data as { id: string; state: string; duplicate: boolean; processed: { status: string; chained: string[] } | null };
}

function orderEvent(key: string, o: { E: number; coupon?: string; service_eligible?: boolean; hold_until?: string | null; at?: string }): Ev {
  const order = `G4-${key}`;
  return {
    event_id: `evt_${key}_ord`,
    aggregate_id: order,
    aggregate_version: 1,
    occurred_at: o.at ?? "2026-11-20T03:00:00.000Z",
    event_type: "OrderConfirmed",
    payload: { order_id: order, customer_ref: `CRM-CUS-${key}`, customer_code: `KH-***${key.slice(-2)}`, program_code: "PRG-01", coupon_code: o.coupon ?? "HA-DEMO", lines: [{ line_id: `${order}-L1`, product_code: "SP-01", eligible_value_minor: o.E, service_eligible: o.service_eligible ?? false, hold_until: o.hold_until ?? null }] }
  };
}

async function newOrder(a: Agent, key: string, o: { E: number; coupon?: string; service_eligible?: boolean; hold_until?: string | null }) {
  const d = await sandbox(a, orderEvent(key, o));
  expect(d.processed?.status).toBe("processed");
  return { order: `G4-${key}`, line: `G4-${key}-L1` };
}

function receiptEvent(key: string, order: string, line: string, version: number, amount: number, at = "2026-11-21T03:00:00.000Z"): Ev {
  return { event_id: `evt_${key}_rcpt_v${version}`, aggregate_id: order, aggregate_version: version, occurred_at: at, event_type: "ReceiptReconciled", payload: { payment_ref: `RCPT-${key}-${version}`, allocations: [{ line_id: line, amount_minor: amount }] } };
}

function refundEvent(key: string, order: string, line: string, version: number, amount: number, ref = `REF-${key}`): Ev {
  return { event_id: `evt_${key}_ref_v${version}`, aggregate_id: order, aggregate_version: version, occurred_at: "2026-11-22T03:00:00.000Z", event_type: "RefundConfirmed", payload: { refund_ref: ref, allocations: [{ line_id: line, amount_minor: amount }] } };
}

async function calc(a: Agent, order: string) {
  const r = await a.get(`/api/v1/orders/${order}/calculation`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data;
}

// ===================================================================== App chính: đơn mới riêng từng test
describe("G4 · engine hoa hồng, sổ, hoàn, release, bảng kê (đơn mới riêng)", () => {
  let t: TestApp;
  let staff: Agent;
  beforeAll(async () => {
    t = await createTestApp();
    staff = await t.login("lananh@taki.demo");
  });
  afterAll(async () => t.close());

  it("AC19 thu từng phần: E = 6 triệu, thu 3 triệu, 10% → Earn 300.000 (không phải 600.000)", async () => {
    const { order, line } = await newOrder(staff, "T19", { E: 6_000_000 });
    const d = await sandbox(staff, receiptEvent("T19", order, line, 2, 3_000_000));
    expect(d.processed?.status).toBe("processed");
    const c = await calc(staff, order);
    expect([c.eligible_minor, c.collected_minor, c.refunded_minor, c.basis_minor, c.rate_bps, c.target_minor, c.recorded_minor]).toEqual(["6000000", "3000000", "0", "3000000", 1000, "300000", "300000"]);
    const earn = c.entries.filter((e: any) => e.type === "Earn");
    expect(earn.map((e: any) => [e.amount_minor, e.to_bucket])).toEqual([["300000", "Holding"]]);
    expect(c.partner.code).toBe("P-003");
    expect(c.policy).toMatchObject({ code: "POL-01", version: 1, rate_bps: 1000 });
    const led = (await staff.get(`/api/v1/commission-ledger?order=${order}`)).json().data;
    expect(led.items).toHaveLength(1);
    expect(led.totals.gross_earned).toBe("300000");
  });

  it("AC20 làm tròn lũy kế: thu 15 rồi 15 đồng, 1000 bps → delta 2 rồi 1, tổng 3 đồng", async () => {
    const { order, line } = await newOrder(staff, "T20", { E: 1_000_000 });
    await sandbox(staff, receiptEvent("T20", order, line, 2, 15));
    await sandbox(staff, receiptEvent("T20", order, line, 3, 15, "2026-11-21T05:00:00.000Z"));
    const c = await calc(staff, order);
    const receipts = c.steps.filter((s: any) => s.kind === "receipt");
    expect(receipts.map((s: any) => [s.collected_after, s.target_after, s.formula_delta, s.posted_delta])).toEqual([["15", "2", "2", "2"], ["30", "3", "1", "1"]]);
    expect(c.entries.map((e: any) => [e.type, e.amount_minor])).toEqual([["Earn", "2"], ["Earn", "1"]]);
    expect([c.target_minor, c.recorded_minor, c.outstanding_delta_minor]).toEqual(["3", "3", "0"]);
  });

  it("AC21 event lặp: replay cùng event_id (sandbox, có chữ ký, replay inbox, gọi lại engine) không thêm bút toán, không outbox CommissionPosted trùng", async () => {
    const { order, line } = await newOrder(staff, "T21", { E: 2_000_000 });
    const ev = receiptEvent("T21", order, line, 2, 2_000_000);
    await sandbox(staff, ev);
    await t.drain();
    const again = await sandbox(staff, ev);
    expect(again.duplicate).toBe(true);
    expect(again.processed).toBeNull();
    const signed = await t.sourceEvent({ ...ev, tenant_id: T, schema_version: "1", correlation_id: `corr_${ev.event_id}` });
    expect(signed.statusCode).toBe(202);
    expect(signed.json().data.duplicate).toBe(true);
    const replay = await staff.post(`/api/v1/source-events/${ev.event_id}/replay`, {}, idem("g4rp"));
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().data.status).toBe("processed");
    const r2 = await t.db.tenantTx(T, (q) => recomputeLine(q, T, line, { sourceKey: ev.event_id, actorId: "test", at: t.clock.nowIso() }));
    expect(r2.status).toBe("unchanged");
    await t.drain();
    const c = await calc(staff, order);
    expect(c.entries.map((e: any) => [e.type, e.amount_minor])).toEqual([["Earn", "200000"]]);
    const posted = (await t.db.system.query<{ n: number }>("SELECT count(*)::int n FROM outbox_events WHERE type = 'CommissionPosted' AND aggregate_id = $1", [ev.event_id])).rows[0].n;
    expect(posted).toBe(1);
    const payload = (await t.db.system.query<{ payload: any }>("SELECT payload FROM outbox_events WHERE type = 'CommissionPosted' AND aggregate_id = $1", [ev.event_id])).rows[0].payload;
    expect(payload.entries.map((e: any) => [e.type, e.amount_minor])).toEqual([["Earn", "200000"]]);
  });

  it("AC22 sai thứ tự: refund version 3 tới trước receipt version 2 → chờ predecessor; receipt tới → xử lý chuỗi, kết quả cuối đúng target, không bỏ refund", async () => {
    const { order, line } = await newOrder(staff, "T22", { E: 5_000_000 });
    const early = await sandbox(staff, refundEvent("T22", order, line, 3, 2_000_000));
    expect(early.processed?.status).toBe("waiting_predecessor");
    let c = await calc(staff, order);
    expect([c.collected_minor, c.refunded_minor, c.entries.length]).toEqual(["0", "0", 0]);
    const pending = await staff.get("/api/v1/refunds/REF-T22");
    expect(pending.statusCode, pending.body).toBe(200);
    expect(pending.json().data.pending).toBe(true);
    expect(pending.json().data.status.key).toBe("waiting_predecessor");
    const late = await sandbox(staff, receiptEvent("T22", order, line, 2, 5_000_000));
    expect(late.processed?.status).toBe("processed");
    expect(late.processed?.chained).toEqual(["evt_T22_ref_v3:processed"]);
    c = await calc(staff, order);
    expect([c.collected_minor, c.refunded_minor, c.target_minor, c.recorded_minor]).toEqual(["5000000", "2000000", "300000", "300000"]);
    expect(c.entries.map((e: any) => [e.type, e.amount_minor, e.from_bucket ?? e.to_bucket])).toEqual([["Earn", "500000", "Holding"], ["Reverse", "200000", "Holding"]]);
    const ref = (await staff.get("/api/v1/refunds/REF-T22")).json().data;
    expect(ref.pending).toBe(false);
    expect([ref.lines[0].before_target_minor, ref.lines[0].adjustment_minor, ref.lines[0].after_target_minor]).toEqual(["500000", "-200000", "300000"]);
  });

  it("AC23 thiếu phân bổ: ReceiptReconciled có amount_minor nhưng không allocations → pending_data, không Earn; LineAllocationChanged sau đó → Earn đúng", async () => {
    const { order, line } = await newOrder(staff, "T23", { E: 6_000_000 });
    const d = await sandbox(staff, { event_id: "evt_T23_rcpt_v2", aggregate_id: order, aggregate_version: 2, occurred_at: "2026-11-21T03:00:00.000Z", event_type: "ReceiptReconciled", payload: { payment_ref: "RCPT-T23", amount_minor: 3_000_000 } });
    expect(d.processed?.status).toBe("pending_data");
    let c = await calc(staff, order);
    expect(c.blocking?.code).toBe("pending_data");
    expect(c.state.key).toBe("pending_data");
    expect(c.entries).toEqual([]);
    const per = (await staff.get("/api/v1/periods/2026-11")).json().data;
    expect(per.source_exceptions.some((x: any) => x.line_id === line && x.code === "pending_data")).toBe(true);
    const fix = await sandbox(staff, { event_id: "evt_T23_alloc_v3", aggregate_id: order, aggregate_version: 3, occurred_at: "2026-11-21T04:00:00.000Z", event_type: "LineAllocationChanged", payload: { payment_ref: "RCPT-T23", allocations: [{ line_id: line, amount_minor: 3_000_000 }] } });
    expect(fix.processed?.status).toBe("processed");
    c = await calc(staff, order);
    expect(c.blocking).toBeNull();
    expect(c.entries.map((e: any) => [e.type, e.amount_minor])).toEqual([["Earn", "300000"]]);
    expect(c.steps[0]).toMatchObject({ kind: "receipt", event_id: "evt_T23_alloc_v3", posted_delta: "300000" });
  });

  it("AC24 hoàn một phần O-004 qua GET /orders/O-004/calculation: B = 2.000.000, target 200.000, Reverse 300.000 (khớp ảnh M18)", async () => {
    const c = await calc(staff, "O-004");
    expect([c.eligible_minor, c.collected_minor, c.refunded_minor, c.basis_minor, c.rate_bps, c.target_minor, c.recorded_minor]).toEqual(["5000000", "5000000", "3000000", "2000000", 1000, "200000", "200000"]);
    expect(c.last_change).toMatchObject({ kind: "refund", ref: "REF-004", previous_target: "500000", target_after: "200000", delta: "-300000", entry_codes: ["LED-R04"] });
    expect(c.sources.map((s: any) => s.code)).toEqual(["O-004-L1", "RCPT-004", "REF-004"]);
    expect(c.entries.find((e: any) => e.code === "LED-R04")).toMatchObject({ type: "Reverse", amount_minor: "300000", from_bucket: "Available" });
    expect(c.policy).toMatchObject({ code: "POL-01", version: 1, demo_only: true });
    const ref = (await staff.get("/api/v1/refunds/REF-004")).json().data;
    expect(ref.kind).toBe("partial");
    expect(ref.lines[0]).toMatchObject({ partner: { code: "P-002" }, before_target_minor: "500000", adjustment_minor: "-300000", after_target_minor: "200000", paid_line_minor: "0", reverse_minor: "300000", recover_minor: "0", available_line_minor: "200000", source_matched: true });
    expect(ref.status.label).toBe("Đã xác nhận mẫu");
  });

  it("AC27 maturity: hết giữ nhưng dịch vụ chưa đạt → chạy release vẫn giữ Holding và nêu lý do; dòng đủ điều kiện mới sang Khả dụng", async () => {
    const a = await newOrder(staff, "T27", { E: 4_000_000, service_eligible: false, hold_until: "2026-11-21T00:00:00.000Z" });
    await sandbox(staff, receiptEvent("T27", a.order, a.line, 2, 4_000_000));
    const b = await newOrder(staff, "T27B", { E: 2_000_000, service_eligible: true, hold_until: "2026-11-21T00:00:00.000Z" });
    await sandbox(staff, receiptEvent("T27B", b.order, b.line, 2, 2_000_000));
    const sales = await t.login("minhanh@taki.demo");
    expect((await sales.post("/api/v1/releases/run", { line_ids: [a.line] }, idem("g4rel"))).statusCode).toBe(403);
    const r = await staff.post("/api/v1/releases/run", { line_ids: [a.line, b.line] }, idem("g4rel"));
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.kept).toHaveLength(1);
    expect(d.kept[0]).toMatchObject({ line_id: a.line, order_id: a.order });
    expect(d.kept[0].reason).toMatch(/Dịch vụ chưa đạt điều kiện/);
    expect(d.released.map((x: any) => [x.line_id, x.amount])).toEqual([[b.line, "200000"]]);
    expect((await calc(staff, a.order)).balances).toMatchObject({ holding: "400000", available: "0" });
    expect((await calc(staff, b.order)).balances).toMatchObject({ holding: "0", available: "200000" });
    expect((await staff.post("/api/v1/releases/run", { line_ids: [a.line] })).statusCode).toBe(422);
  });

  it("AC27 release lặp lại: release → hoàn hết → thu lại đúng số cũ → release lần hai vẫn sang Khả dụng (không kẹt Đang giữ)", async () => {
    const { order, line } = await newOrder(staff, "T27C", { E: 10_000_000, service_eligible: true, hold_until: "2026-11-21T00:00:00.000Z" });
    await sandbox(staff, receiptEvent("T27C", order, line, 2, 3_000_000));
    const r1 = (await staff.post("/api/v1/releases/run", { line_ids: [line] }, idem("g4rel"))).json().data;
    expect(r1.released.map((x: any) => x.amount)).toEqual(["300000"]);
    await sandbox(staff, refundEvent("T27C", order, line, 3, 3_000_000));
    expect((await calc(staff, order)).balances).toMatchObject({ holding: "0", available: "0" });
    await sandbox(staff, receiptEvent("T27C", order, line, 4, 3_000_000, "2026-11-23T03:00:00.000Z"));
    expect((await calc(staff, order)).balances).toMatchObject({ holding: "300000", available: "0" });
    const r2 = (await staff.post("/api/v1/releases/run", { line_ids: [line] }, idem("g4rel"))).json().data;
    expect(r2.released).toHaveLength(1);
    expect(r2.released[0].code).not.toBe(r1.released[0].code);
    const c = await calc(staff, order);
    expect(c.balances).toMatchObject({ holding: "0", available: "300000" });
    expect(c.entries.filter((e: any) => e.type === "Release")).toHaveLength(2);
  });

  it("M19 sổ hoa hồng: lọc đối tác/kỳ/loại, cursor, tổng trong phạm vi; bút toán bất biến; dựng lại = projection", async () => {
    const r = await staff.get("/api/v1/commission-ledger?partner_id=P-002&period=2026-11&type=Earn,Reverse&sort=code");
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.items.map((i: any) => [i.code, i.type, i.signed_minor])).toEqual([["LED-E03", "Earn", "400000"], ["LED-E04", "Earn", "500000"], ["LED-R04", "Reverse", "-300000"]]);
    expect([d.totals.gross_earned, d.totals.reversed, d.totals.net]).toEqual(["900000", "300000", "600000"]);
    expect(d.as_of).toBeTruthy();
    const p1 = (await staff.get("/api/v1/commission-ledger?partner_id=P-002&limit=2")).json();
    expect(p1.data.items).toHaveLength(2);
    expect(p1.data.next_cursor).toBeTruthy();
    const p2 = (await staff.get(`/api/v1/commission-ledger?partner_id=P-002&limit=2&cursor=${p1.data.next_cursor}`)).json();
    expect(p2.data.items[0].code).not.toBe(p1.data.items[0].code);
    expect((await staff.get(`/api/v1/commission-ledger?partner_id=P-001&limit=2&cursor=${p1.data.next_cursor}`)).statusCode).toBe(403);
    expect((await staff.get("/api/v1/commission-ledger?type=Xoa")).statusCode).toBe(422);
    const sales = await t.login("minhanh@taki.demo");
    expect((await sales.get("/api/v1/commission-ledger")).statusCode).toBe(403);
    expect((await sales.get("/api/v1/orders/O-004/calculation")).statusCode).toBe(403);
    await expect(t.db.tenantTx(T, (q) => q.query("UPDATE commission_entries SET amount_minor = 1 WHERE code = 'LED-E03'"))).rejects.toThrow();
    const v = (await staff.get("/api/v1/ledger/verify")).json().data;
    expect(v.ok).toBe(true);
    expect(v.identity_ok).toBe(true);
  });

  it("Danh sách kỳ, bảng kê, hoàn, thu hồi trong phạm vi; kiểm soát nội bộ chỉ đọc; admin kỹ thuật không đọc sổ (AC03)", async () => {
    const per = (await staff.get("/api/v1/periods")).json().data;
    expect(per.items.map((p: any) => p.code)).toEqual(expect.arrayContaining(["2026-11", "2026-10"]));
    const nov = per.items.find((p: any) => p.code === "2026-11");
    expect(nov.state).toBe("open");
    expect(BigInt(nov.earn_minor) >= 2_500_000n).toBe(true);
    expect(per.next_code).toBe("2026-12");
    const st = (await staff.get("/api/v1/statements?period=2026-11")).json().data;
    expect(st.items.map((s: any) => s.code)).toEqual(expect.arrayContaining(["ST-001", "ST-002"]));
    const rf = (await staff.get("/api/v1/refunds")).json().data;
    expect(rf.items.map((r: any) => r.refund_ref)).toContain("REF-004");
    expect((await staff.get("/api/v1/recoverables")).statusCode).toBe(200);
    const hoa = await t.login("hoa@taki.demo");
    expect((await hoa.get("/api/v1/commission-ledger")).statusCode).toBe(200);
    expect((await hoa.get("/api/v1/statements/ST-002")).statusCode).toBe(200);
    expect((await hoa.post("/api/v1/statements", { partner_id: "P-003", period_id: "2026-11", cut_off: "2026-11-30T16:59:00.000Z" }, idem("g4st"))).statusCode).toBe(403);
    expect((await hoa.post("/api/v1/periods", { code: "2027-01" }, idem("g4po"))).statusCode).toBe(403);
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/commission-ledger")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/periods")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/orders/O-001/calculation")).statusCode).toBe(403);
  });

  it("M37 cổng: bucket loại trừ nhau 1.300.000 = 300.000 + 200.000 + 0 + 800.000 cho P-001; nguồn tính chỉ của mình", async () => {
    const p1 = await t.loginPartner("minhan@doitac.demo");
    const d = (await p1.get("/api/v1/portal/commission")).json().data;
    expect([d.net_minor, d.holding_minor, d.available_minor, d.reserved_minor, d.paid_minor, d.recoverable_minor]).toEqual(["1300000", "300000", "200000", "0", "800000", "0"]);
    expect(d.identity_ok).toBe(true);
    expect(d.lines.map((l: any) => l.order_id).sort()).toEqual(["O-001", "O-002"]);
    expect(JSON.stringify(d)).not.toContain("CRM-CUS");
    expect((await p1.get("/api/v1/portal/commission/lines/O-004-L1")).statusCode).toBe(404);
    const own = await p1.get("/api/v1/portal/commission/lines/O-002");
    expect(own.statusCode).toBe(200);
    expect(own.json().data).toMatchObject({ target_minor: "300000", state: { key: "holding" } });
    expect(own.json().data.customer_ref).toBeUndefined();
    expect((await staff.get("/api/v1/portal/commission")).statusCode).toBe(401);
  });

  it("M38 cổng: ST-001 nháp chưa xác nhận được; phát hành rồi xác nhận đúng hash; lệch hash → 409; đối tác khác → 404", async () => {
    const p1 = await t.loginPartner("minhan@doitac.demo");
    const list = (await p1.get("/api/v1/portal/statements")).json().data;
    const st = list.items.find((i: any) => i.code === "ST-001");
    expect(st.state).toBe("draft");
    expect([st.totals.net, st.closing.holding, st.closing.paid, st.closing.available]).toEqual(["1300000", "300000", "800000", "200000"]);
    const draftTry = await p1.post(`/api/v1/portal/statements/${st.id}/responses`, { decision: "accept", expected_hash: st.content_hash, evidence_refs: [] }, idem("g4sr"));
    expect(draftTry.statusCode).toBe(422);
    const p2 = await t.loginPartner("anphat@doitac.demo");
    expect((await p2.get(`/api/v1/portal/statements/${st.id}`)).statusCode).toBe(404);
    expect((await p2.post(`/api/v1/portal/statements/ST-001/responses`, { decision: "accept", expected_hash: st.content_hash, evidence_refs: [] }, idem("g4sr"))).statusCode).toBe(404);
    const mai = await t.login("mai@taki.demo");
    expect((await mai.post("/api/v1/statements/ST-001/issue", { expected_hash: "sha256:sai" }, idem("g4is"))).statusCode).toBe(409);
    const issued = await mai.post("/api/v1/statements/ST-001/issue", { expected_hash: st.content_hash }, idem("g4is"));
    expect(issued.statusCode, issued.body).toBe(200);
    expect(issued.json().data.state).toBe("issued");
    const wrong = await p1.post(`/api/v1/portal/statements/${st.id}/responses`, { decision: "accept", expected_hash: "sha256:khac", evidence_refs: [] }, idem("g4sr"));
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().code).toBe("CONTENT_HASH_MISMATCH");
    const ok = await p1.post(`/api/v1/portal/statements/${st.id}/responses`, { decision: "accept", expected_hash: st.content_hash, evidence_refs: [] }, idem("g4sr"));
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.state).toBe("accepted");
    expect((await p1.post(`/api/v1/portal/statements/${st.id}/responses`, { decision: "dispute", expected_hash: st.content_hash, evidence_refs: ["O-001"] }, idem("g4sr"))).statusCode).toBe(409);
    const detail = (await p1.get(`/api/v1/portal/statements/${st.id}`)).json().data;
    expect(detail.responses).toHaveLength(1);
    expect(detail.prepared_by).toBeNull();
    expect(detail.payouts).toEqual([]);
    const fin = await mai.post(`/api/v1/statements/${st.id}/finalize`, { expected_hash: st.content_hash }, idem("g4fn"));
    expect(fin.statusCode, fin.body).toBe(200);
    expect((await t.db.system.query("SELECT 1 FROM outbox_events WHERE type = 'StatementFinalized' AND aggregate_id = $1", [st.id])).rows).toHaveLength(1);
  });

  it("M22 bảng kê: StatementCreate → Draft snapshot + content_hash; một entry chỉ vào một bảng kê gốc; reopen tạo revision mới và làm stale approval lệnh chi liên quan", async () => {
    const mai = await t.login("mai@taki.demo");
    const r = await mai.post("/api/v1/statements", { partner_id: "P-003", period_id: "2026-11", cut_off: "2026-11-30T16:59:00.000Z" }, idem("g4st"));
    expect(r.statusCode, r.body).toBe(201);
    const st = r.json().data;
    expect(st.state).toBe("draft");
    const row = (await t.db.tenantTx(T, (q) => q.query<{ snapshot: unknown; content_hash: string; ledger_refs: string[] }>("SELECT snapshot, content_hash, ledger_refs FROM statements WHERE id = $1", [st.id]))).rows[0];
    expect(row.content_hash).toBe(contentHash(row.snapshot));
    expect(row.content_hash).toBe(st.content_hash);
    expect(row.ledger_refs).toContain("LED-E05");
    const dup = await mai.post("/api/v1/statements", { partner_id: "P-003", period_id: "2026-11", cut_off: "2026-11-30T16:59:00.000Z" }, idem("g4st"));
    expect(dup.statusCode).toBe(409);
    const detail = (await mai.get(`/api/v1/statements/${st.code}`)).json().data;
    expect(detail.entry_count).toBe(row.ledger_refs.length);
    expect(detail.actions.issue.allowed).toBe(true);

    // ST-002 (P-002) gắn với PB-001; mô phỏng approval lệnh chi đang chờ rồi mở lại bảng kê
    await t.db.tenantTx(T, (q) => q.query("INSERT INTO approvals (id, tenant_id, code, object_type, object_id, content_hash, revision, title, maker_member_id, state, created_at) VALUES ('apr_g4_pb1', $1, 'APR-G4-01', 'payout_batch', 'pb_001', 'sha256:demo', 1, 'PB-001', 'mem_lananh', 'pending', $2)", [T, t.clock.nowIso()]));
    const st2 = (await mai.get("/api/v1/statements/ST-002")).json().data;
    expect([st2.totals.earned, st2.totals.reversed, st2.closing.available, st2.closing.holding, st2.closing.reserved, st2.closing.paid]).toEqual(["900000", "300000", "600000", "0", "0", "0"]);
    expect((await mai.post("/api/v1/statements/ST-002/reopen", { expected_hash: "sha256:sai", reason: "Bổ sung dòng sau đối soát" }, idem("g4ro"))).statusCode).toBe(409);
    const ro = await mai.post("/api/v1/statements/ST-002/reopen", { expected_hash: st2.content_hash, reason: "Bổ sung dòng sau đối soát" }, idem("g4ro"));
    expect(ro.statusCode, ro.body).toBe(201);
    expect(ro.json().data).toMatchObject({ code: "ST-002-R2", revision: 2, state: "draft", supersedes: "ST-002", stale_approvals: 1, payout_batches: ["PB-001"] });
    const appr = (await t.db.tenantTx(T, (q) => q.query<{ state: string }>("SELECT state FROM approvals WHERE id = 'apr_g4_pb1'"))).rows[0];
    expect(appr.state).toBe("stale");
    const old = (await mai.get("/api/v1/statements/ST-002")).json().data;
    expect(old.state).toBe("superseded");
    expect(old.superseded_by.code).toBe("ST-002-R2");
    const nw = (await mai.get("/api/v1/statements/ST-002-R2")).json().data;
    expect(nw.entries.map((e: any) => e.code).sort()).toEqual(old.entries.map((e: any) => e.code).sort());
    expect(nw.totals.net).toBe("600000");
  });
});

// ===================================================================== AC40 trên dữ liệu DEMO-A nguyên trạng
describe("G4 · AC40 dựng lại sổ DEMO-A", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t.close());

  it("AC40 dựng lại sổ: gross 2.500.000, reverse 300.000, net 2.200.000, holding 600.000, available 800.000, paid 800.000, reserved 0; verifyProjection ok; GET /periods/2026-11 khớp", async () => {
    const s = await t.login("lananh@taki.demo");
    const v = (await s.get("/api/v1/ledger/verify")).json().data;
    expect(v.ok).toBe(true);
    expect(v.identity_ok).toBe(true);
    expect([v.totals.gross_earned, v.totals.reversed, v.totals.net_earned, v.totals.holding, v.totals.available, v.totals.paid, v.totals.reserved]).toEqual(["2500000", "300000", "2200000", "600000", "800000", "800000", "0"]);
    const p = (await s.get("/api/v1/periods/2026-11")).json().data;
    expect([p.totals.earn, p.totals.reverse, p.totals.net]).toEqual(["2500000", "300000", "2200000"]);
    expect([p.movement.holding, p.movement.available, p.movement.reserved, p.movement.paid]).toEqual(["600000", "800000", "0", "800000"]);
    expect(p.checks.every((c: any) => c.ok)).toBe(true);
    expect(p.checks.find((c: any) => c.key === "buckets")).toMatchObject({ label: "Holding + Available + Paid", parts: ["600000", "800000", "800000"], result_minor: "2200000" });
    expect(p.checks.find((c: any) => c.key === "reserved")).toMatchObject({ result_minor: "0", note: "Chưa có batch reserve" });
    expect(p.checks.find((c: any) => c.key === "draft_batch:PB-001")).toMatchObject({ ok: true, note: "Chưa đủ điều kiện chi · Không thay số dư" });
    expect(p.partners_with_earn.map((x: any) => x.code)).toEqual(["P-001", "P-002", "P-003"]);
    expect([...new Set(p.source_exceptions.map((x: any) => x.order_id))]).toEqual(["O-008", "O-010"]);
    expect(p.projection.ok).toBe(true);
    expect(p.period).toMatchObject({ code: "2026-11", state: "open", timezone: "Asia/Ho_Chi_Minh" });
    const led = (await s.get("/api/v1/commission-ledger?period=2026-11&limit=200")).json().data;
    expect([led.totals.gross_earned, led.totals.reversed, led.totals.net]).toEqual(["2500000", "300000", "2200000"]);
    const lines = (await t.db.tenantTx("tn_taki", (q) => q.query<{ order_line_id: string }>("SELECT DISTINCT order_line_id FROM commission_entries WHERE type = 'Earn'"))).rows.map((r) => r.order_line_id).sort();
    expect(lines).toEqual(["O-001-L1", "O-002-L1", "O-003-L1", "O-004-L1", "O-005-L1"]);
  });
});

// ===================================================================== AC25 hoàn toàn bộ O-001 sau khi đã chi
describe("G4 · AC25 hoàn sau chi", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => t.close());

  it("AC25 hoàn toàn bộ O-001 sau khi đã chi 800.000 → Reverse 200.000 từ Available + Recover 800.000 + recoverables; Paid giữ nguyên 800.000", async () => {
    const s = await t.login("lananh@taki.demo");
    const d = await sandbox(s, { event_id: "evt_ac25_ref_001", aggregate_id: "O-001", aggregate_version: 3, occurred_at: "2026-11-23T03:00:00.000Z", event_type: "RefundConfirmed", payload: { refund_ref: "REF-001", allocations: [{ line_id: "O-001-L1", amount_minor: 10_000_000 }] } });
    expect(d.processed?.status).toBe("processed");
    const c = await calc(s, "O-001");
    expect([c.target_minor, c.recorded_minor]).toEqual(["0", "0"]);
    expect(c.balances).toMatchObject({ holding: "0", available: "0", reserved: "0", paid: "800000", recoverable: "800000" });
    const evEntries = c.entries.filter((e: any) => e.source_ref === "REF-001");
    expect(evEntries.map((e: any) => [e.type, e.amount_minor, e.from_bucket, e.to_bucket])).toEqual([["Reverse", "200000", "Available", null], ["Recover", "800000", null, "Recoverable"]]);
    const rec = (await s.get("/api/v1/recoverables?partner_id=P-001")).json().data;
    expect(rec.items).toHaveLength(1);
    expect(rec.items[0]).toMatchObject({ refund_ref: "REF-001", amount_minor: "800000", state: "open", treatment: "pending_decision", order_id: "O-001" });
    const ref = (await s.get("/api/v1/refunds/REF-001")).json().data;
    expect(ref.kind).toBe("full");
    expect(ref.lines[0]).toMatchObject({ before_target_minor: "1000000", adjustment_minor: "-1000000", after_target_minor: "0", paid_line_minor: "800000", reverse_minor: "200000", recover_minor: "800000", status: { key: "applied" } });
    const v = (await s.get("/api/v1/ledger/verify")).json().data;
    expect(v.ok).toBe(true);
    const p1 = v.partners.find((x: any) => x.partner.code === "P-001");
    expect([p1.rebuilt.paid, p1.rebuilt.recoverable, p1.projection.paid]).toEqual(["800000", "800000", "800000"]);
    const portal = await t.loginPartner("minhan@doitac.demo");
    const pc = (await portal.get("/api/v1/portal/commission")).json().data;
    expect([pc.paid_minor, pc.recoverable_minor, pc.holding_minor, pc.net_minor]).toEqual(["800000", "800000", "300000", "300000"]);
    expect(pc.recoverables[0]).toMatchObject({ amount_minor: "800000", refund_ref: "REF-001" });
  });
});

// ===================================================================== AC28 chốt kỳ rồi sự kiện muộn
describe("G4 · AC28 chốt kỳ và sự kiện muộn", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
    t.clock.advance(7 * 24 * 60); // 01/12/2026 10:00 giờ VN: đã qua cut-off kỳ 2026-11
  });
  afterAll(async () => t.close());

  it("AC28 chốt kỳ 2026-11 rồi receipt muộn occurred_at trong tháng 11 → ghi kỳ mở 2026-12 với period_of_origin 2026-11; snapshot bảng kê cũ không đổi", async () => {
    const s = await t.login("lananh@taki.demo");
    const before = (await s.get("/api/v1/periods/2026-11")).json().data;
    expect(before.close.blockers.map((b: any) => b.code)).toContain("no_next_period");
    const noNext = await s.post("/api/v1/periods/2026-11/close", { expected_version: before.period.version, reason: "Chốt kỳ tháng 11", acknowledge_warnings: true }, idem("g4pc"));
    expect(noNext.statusCode).toBe(422);
    const open = await s.post("/api/v1/periods", { code: "2026-12" }, idem("g4po"));
    expect(open.statusCode, open.body).toBe(201);
    expect(open.json().data).toMatchObject({ code: "2026-12", state: "open", cut_off: "2026-12-31T16:59:00.000Z" });
    const warn = await s.post("/api/v1/periods/2026-11/close", { expected_version: before.period.version, reason: "Chốt kỳ tháng 11" }, idem("g4pc"));
    expect(warn.statusCode).toBe(422);
    expect(warn.json().safe_context.warnings.map((w: any) => w.code)).toContain("source_exceptions");
    expect((await s.post("/api/v1/periods/2026-11/close", { expected_version: before.period.version + 5, reason: "Chốt kỳ tháng 11", acknowledge_warnings: true }, idem("g4pc"))).statusCode).toBe(409);
    const st1 = (await s.get("/api/v1/statements/ST-001")).json().data;
    const closed = await s.post("/api/v1/periods/2026-11/close", { expected_version: before.period.version, reason: "Chốt kỳ tháng 11", acknowledge_warnings: true }, idem("g4pc"));
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json().data.state).toBe("finalized");
    expect((await s.post("/api/v1/periods/2026-11/close", { expected_version: before.period.version + 1, reason: "Chốt lại lần hai", acknowledge_warnings: true }, idem("g4pc"))).statusCode).toBe(409);

    const late = await sandbox(s, { event_id: "evt_ac28_rcpt_002", aggregate_id: "O-002", aggregate_version: 3, occurred_at: "2026-11-28T03:00:00.000Z", event_type: "ReceiptReconciled", payload: { payment_ref: "RCPT-002-B", allocations: [{ line_id: "O-002-L1", amount_minor: 1_000_000 }] } });
    expect(late.processed?.status).toBe("processed");
    const c = await calc(s, "O-002");
    const e = c.entries.find((x: any) => x.source_ref === "RCPT-002-B");
    expect(e).toMatchObject({ type: "Earn", amount_minor: "100000", period_code: "2026-12", period_of_origin: "2026-11" });
    const st1After = (await s.get("/api/v1/statements/ST-001")).json().data;
    expect(st1After.content_hash).toBe(st1.content_hash);
    expect(st1After.entries.map((x: any) => x.code)).toEqual(st1.entries.map((x: any) => x.code));
    expect(st1After.totals).toEqual(st1.totals);
    const nov = (await s.get("/api/v1/periods/2026-11")).json().data;
    expect([nov.period.state, nov.totals.earn, nov.totals.net]).toEqual(["finalized", "2500000", "2200000"]);
    expect(nov.late_elsewhere.map((x: any) => [x.code, x.period_code])).toEqual([[e.code, "2026-12"]]);
    const dec = (await s.get("/api/v1/periods/2026-12")).json().data;
    expect(dec.late_entries).toEqual([expect.objectContaining({ code: e.code, period_of_origin: "2026-11", amount_minor: "100000" })]);
    // Kỳ đã chốt không nhận bút toán ghi thẳng vào kỳ đó (trigger DB)
    await expect(t.db.tenantTx("tn_taki", (q) => q.query("INSERT INTO commission_entries (id, tenant_id, code, partner_id, order_line_id, type, amount_minor, currency, from_bucket, to_bucket, source_key, period_code, actor_id, occurred_at, created_at) VALUES ('led_x', 'tn_taki', 'LED-X', 'ptn_001', 'O-002-L1', 'Earn', 1, 'VND', NULL, 'Holding', 'test:locked', '2026-11', 'test', now(), now())"))).rejects.toThrow(/đã chốt/);
    const v = (await s.get("/api/v1/ledger/verify")).json().data;
    expect(v.ok).toBe(true);
  });
});
