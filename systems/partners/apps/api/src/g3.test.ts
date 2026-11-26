/**
 * Test nhóm G3: lead, tra trùng, attribution, đơn (M14-M17, M36). Mỗi AC có ít nhất một test chứa mã AC trong tên.
 * Sự kiện nguồn đi qua POST /api/v1/sandbox/source-events (lananh có quyền source.ingest); lead tạo qua POST /referrals,
 * bằng chứng phụ (click, lead CRM đã chấp nhận) chèn trực tiếp trong t.db.tenantTx như dữ liệu App 05/CRM.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
let lananh: Agent;
let hung: Agent;
const DAY = 86_400_000;
const T = "tn_taki";

beforeAll(async () => {
  t = await createTestApp();
  lananh = await t.login("lananh@taki.demo");
  hung = await t.login("hung@taki.demo");
});
afterAll(async () => t.close());

const iso = (offsetDays: number) => new Date(t.clock.now().getTime() + offsetDays * DAY).toISOString();

async function sourceEvent(type: string, order: string, version: number, payload: Record<string, unknown>, occurredAt?: string) {
  const r = await lananh.post("/api/v1/sandbox/source-events", { event_id: `evt_g3_${order}_${version}`, aggregate_id: order, aggregate_version: version, occurred_at: occurredAt ?? t.clock.nowIso(), schema_version: "1", correlation_id: `corr_g3_${order}`, event_type: type, payload, process_now: true }, idem("g3se"));
  expect(r.statusCode, r.body).toBe(202);
  return r.json().data;
}

async function orderConfirmed(order: string, customerRef: string, opts: { coupon?: string; value?: number } = {}) {
  return sourceEvent("OrderConfirmed", order, 1, { order_id: order, customer_ref: customerRef, customer_code: "KH-***TT", program_code: "PRG-01", coupon_code: opts.coupon ?? null, lines: [{ line_id: `${order}-L1`, product_code: "SP-01", product_name: "Khoá Đào tạo AI", eligible_value_minor: opts.value ?? 2_000_000 }] });
}

async function receipt(order: string, amount: number) {
  return sourceEvent("ReceiptReconciled", order, 2, { payment_ref: `RCPT-${order}`, allocations: [{ line_id: `${order}-L1`, amount_minor: amount }] });
}

async function entriesOf(lineId: string) {
  return t.db.tenantTx(T, async (q) => (await q.query<{ partner_id: string; type: string; amount: string; from_bucket: string | null; to_bucket: string | null }>("SELECT partner_id, type, amount_minor::text AS amount, from_bucket, to_bucket FROM commission_entries WHERE order_line_id = $1 ORDER BY created_at, code", [lineId])).rows);
}

async function staffReferral(agent: Agent, body: Record<string, unknown>) {
  return agent.post("/api/v1/referrals", { membership_id: "mb_001", need: "Đào tạo AI doanh nghiệp", channel: "Trao đổi trực tiếp", evidence_ref: "EVD-TEST", consent: true, ...body }, idem("g3ref"));
}

async function insertTouchpoint(id: string, kind: "click" | "coupon_applied", partner: number, customerRef: string, occurredAt: string, extra: Record<string, unknown> = {}) {
  const p = String(partner).padStart(3, "0");
  await t.db.tenantTx(T, (q) => q.query("INSERT INTO touchpoints (id, tenant_id, kind, link_id, coupon_id, partner_id, membership_id, visitor_ref, customer_ref, consent, valid, invalid_reason, utm, occurred_at, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,true,NULL,NULL,$10,$10)", [id, T, kind, kind === "click" ? (extra.link as string) ?? `lnk_${p}` : null, kind === "coupon_applied" ? (extra.coupon as string) ?? `cpn_${p}` : null, `ptn_${p}`, `mb_${p}`, kind === "click" ? `vis_${id}` : null, customerRef, occurredAt]));
}

// ---------------------------------------------------------------- Đọc DEMO-A (chạy trước khi các test khác thêm đơn)

describe("G3 · màn đọc dữ liệu DEMO-A", () => {
  it("M17: mặc định chỉ 5/10 đơn có Earn, số tiền từ phân bổ thu/hoàn và sổ; đơn khác lọc riêng", async () => {
    const r = await lananh.get("/api/v1/orders?period=2026-11&program=PRG-01");
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.items.map((o: any) => o.order_id)).toEqual(["O-001", "O-002", "O-003", "O-004", "O-005"]);
    expect(d.items.map((o: any) => [o.partner.code, o.collected, o.refunded, o.commission.earned_net, o.commission.holding])).toEqual([
      ["P-001", "10000000", "0", "1000000", "0"],
      ["P-001", "3000000", "0", "300000", "300000"],
      ["P-002", "4000000", "0", "400000", "0"],
      ["P-002", "5000000", "3000000", "200000", "0"],
      ["P-003", "3000000", "0", "300000", "300000"]
    ]);
    expect(d.counts).toMatchObject({ earn: 5, review: 2, cancelled: 1, not_collected: 1 });
    // O-007 chỉ có UTM: không nguồn; O-010 tranh chấp và O-008 rủi ro: đang kiểm tra
    const review = (await lananh.get("/api/v1/orders?status=review")).json().data.items.map((o: any) => o.order_id);
    expect(review).toEqual(["O-008", "O-010"]);
    expect(d.totals.earned_net).toBe("2200000");
    // Sales chỉ thấy đơn của đối tác có lead mình phụ trách; không thấy đơn không có người hưởng
    const sales = await t.login("minhanh@taki.demo");
    const sr = (await sales.get("/api/v1/orders?status=all")).json().data.items.map((o: any) => o.order_id);
    expect(sr).not.toContain("O-007");
    expect(sr).not.toContain("O-010");
  });

  it("M36: cổng P-001 chỉ thấy đơn ghi nhận cho mình, khách che; đơn của đối tác khác → 404", async () => {
    const p1 = await t.loginPartner("minhan@doitac.demo");
    const r = await p1.get("/api/v1/portal/referrals");
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.orders.map((o: any) => [o.order_id, o.customer_code, o.collection_status, o.commission_status])).toEqual([
      ["O-001", "KH-***01", "full", "partially_paid"],
      ["O-002", "KH-***02", "partial", "holding"],
      ["O-009", "KH-***09", "cancelled", "none"]
    ]);
    expect(JSON.stringify(d)).not.toMatch(/CRM-CUS|customer_ref|sales_owner|mem_minhanh/);
    const o2 = await p1.get("/api/v1/portal/orders/O-002");
    expect(o2.statusCode).toBe(200);
    expect(o2.json().data.commission.holding).toBe("300000");
    expect((await p1.get("/api/v1/portal/orders/O-003")).statusCode).toBe(404);
    expect((await p1.get("/api/v1/portal/orders/O-999")).statusCode).toBe(404);
    // P-004: O-010 đang tranh chấp không phải đơn ghi nhận cho P-004
    const p4 = await t.loginPartner("hoangnam@doitac.demo");
    const d4 = (await p4.get("/api/v1/portal/referrals")).json().data;
    expect(d4.orders.map((o: any) => o.order_id)).toEqual(["O-008"]);
    expect(d4.orders[0].commission_status).toBe("review");
  });

  it("M16: O-001 khoá theo lead bảo vệ POL-01 v1, revision 1, 4 bước", async () => {
    const r = await lananh.get("/api/v1/attribution/O-001");
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.policy.label).toBe("POL-01 v1");
    expect(d.current).toMatchObject({ revision: 1, state: "locked", rule: "accepted_protected_lead", window: "14 ngày", locked: true });
    expect(d.current.winner.code).toBe("P-001");
    expect(d.steps.map((s: any) => [s.no, s.key, s.status])).toEqual([["01", "lead", "winner"], ["02", "coupon", "not_considered"], ["03", "click", "not_considered"], ["04", "lock", "winner"]]);
    expect(d.steps[0].summary).toBe("P-001 · Trong cửa sổ bảo vệ 14 ngày (demo)");
    expect(d.steps[2].summary).toBe("Chỉ xét khi không có nguồn ưu tiên trước");
    expect(d.steps[3].summary).toBe("Ghim partner, policy và tập bằng chứng");
    expect(d.can.decide).toBe(false);
  });

  it("M15: LD-010 hai nguồn ngang ưu tiên, O-010 chưa phát sinh Earn, chưa phân công người xét", async () => {
    const r = await lananh.get("/api/v1/lead-cases/LD-010");
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.claims.map((c: any) => [c.label, c.partner.code, c.comparison, c.priority_note])).toEqual([
      ["Claim A", "P-004", "Giới thiệu cùng thời điểm", "Mức ưu tiên tương đương"],
      ["Claim B", "P-003", "Giới thiệu cùng thời điểm", "Mức ưu tiên tương đương"]
    ]);
    expect(d.order).toMatchObject({ order_id: "O-010", attribution_state: "pending_review", earned_net: "0" });
    expect(d.can.decide).toBe(false);
    // Người phụ trách hai đối tác (Lan Anh) không được giao xét
    expect(d.conflicts.map((c: any) => c.member_id)).toContain("mem_lananh");
  });
});

// ---------------------------------------------------------------- AC14

describe("AC14 tra trùng không lộ hồ sơ", () => {
  it("AC14: đối tác nhập số đã có trong CRM chỉ thấy kết quả tiếp nhận; không thấy owner, customer_ref, tên khách", async () => {
    const p1 = await t.loginPartner("minhan@doitac.demo");
    const r = await p1.post("/api/v1/portal/referrals", { contact: "0900 000 090", customer_name: "Khách Cũ Test", need: "Đào tạo AI doanh nghiệp", channel: "Trao đổi trực tiếp", evidence_ref: "EVD-AC14", consent: true }, idem("ac14"));
    expect(r.statusCode, r.body).toBe(202);
    const d = r.json().data;
    expect(d.public_result).toBe("needs_check");
    expect(d.public_result_label).toBe("Cần kiểm tra");
    expect(Object.keys(d).sort()).toEqual(["code", "customer_code", "message", "public_result", "public_result_label", "received_at"]);
    const raw = r.body;
    for (const leak of ["mem_minhanh", "Minh Anh", "CRM-CUS-090", "KH-***90", "Khách Cũ Test", "0900000090", "090••••090", "customer_ref", "sales_owner", "duplicate", "LD-0", "existing_customer"]) expect(raw).not.toContain(leak);
    // Danh sách lead của cổng cũng không lộ
    const list = await p1.get("/api/v1/portal/referrals");
    const lead = list.json().data.leads.find((l: any) => l.code === d.code);
    expect(lead).toMatchObject({ public_result: "needs_check", protected_until: null });
    for (const leak of ["mem_minhanh", "CRM-CUS-090", "KH-***90", "Khách Cũ Test", "customer_ref", "sales_owner"]) expect(list.body).not.toContain(leak);
    // Nhân viên có quyền mới thấy chi tiết trùng (khách CRM, sales phụ trách)
    const staff = (await lananh.get(`/api/v1/leads/${d.code}`)).json().data;
    expect(staff.check.crm).toMatchObject({ display_masked: "KH-***90", existing_customer: true });
    expect(staff.check.crm.sales_owner.display_name).toBe("Minh Anh");
    expect(staff.state).toBe("needs_review");
    // Sales owner (nhân viên) khác đối tác được hưởng
    expect(staff.sales_owner.id).toBe("mem_minhanh");
    expect(staff.partner.code).toBe("P-001");
    // Nhật ký không chứa liên hệ hay tên khách
    const audit = await t.db.tenantTx(T, (q) => q.query<{ s: string }>("SELECT summary || coalesce(after_redacted::text,'') AS s FROM audit_events WHERE object_id = $1", [staff.id]));
    expect(audit.rows.map((x) => x.s).join(" ")).not.toMatch(/0900000090|Khách Cũ Test/);
  });

  it("AC14: số mới → Có thể tiếp nhận; thiếu bằng chứng → 422 giữ lỗi theo trường; thiếu chấp thuận → CONSENT_REQUIRED", async () => {
    const p1 = await t.loginPartner("minhan@doitac.demo");
    const ok = await p1.post("/api/v1/portal/referrals", { contact: "+84 912 345 678", need: "Đào tạo AI doanh nghiệp", channel: "Hội thảo khách hàng", evidence_ref: "EVD-AC14-2", consent: true }, idem("ac14"));
    expect(ok.statusCode, ok.body).toBe(202);
    expect(ok.json().data.public_result).toBe("receivable");
    const noEvidence = await p1.post("/api/v1/portal/referrals", { contact: "0912345679", need: "Đào tạo AI doanh nghiệp", channel: "Hội thảo khách hàng", consent: true }, idem("ac14"));
    expect(noEvidence.statusCode).toBe(422);
    expect(noEvidence.json().code).toBe("VALIDATION_FAILED");
    expect(noEvidence.json().field_errors.evidence_ref).toBeTruthy();
    const noConsent = await p1.post("/api/v1/portal/referrals", { contact: "0912345679", need: "Đào tạo AI doanh nghiệp", channel: "Hội thảo khách hàng", evidence_ref: "EVD-X" }, idem("ac14"));
    expect(noConsent.statusCode).toBe(422);
    expect(noConsent.json().code).toBe("CONSENT_REQUIRED");
    // Gửi lại cùng Idempotency-Key + cùng nội dung → cùng kết quả; khác nội dung → 409
    const key = idem("ac14k");
    const a = await p1.post("/api/v1/portal/referrals", { contact: "0912000111", need: "Đào tạo AI doanh nghiệp", channel: "Khác", evidence_ref: "EVD-K", consent: true }, key);
    const b = await p1.post("/api/v1/portal/referrals", { contact: "0912000111", need: "Đào tạo AI doanh nghiệp", channel: "Khác", evidence_ref: "EVD-K", consent: true }, key);
    expect(b.json().data.code).toBe(a.json().data.code);
    const c = await p1.post("/api/v1/portal/referrals", { contact: "0912000222", need: "Đào tạo AI doanh nghiệp", channel: "Khác", evidence_ref: "EVD-K", consent: true }, key);
    expect(c.statusCode).toBe(409);
  });

  it("AC14: hai đối tác gửi cùng một khách → hồ sơ trùng cho nhân viên, đối tác thứ hai chỉ thấy Cần kiểm tra", async () => {
    const p3 = await t.loginPartner("thuha@doitac.demo");
    const r = await p3.post("/api/v1/portal/referrals", { contact: "0912 345 678", need: "Đào tạo AI doanh nghiệp", channel: "Blog cá nhân", evidence_ref: "EVD-P3", consent: true }, idem("ac14"));
    expect(r.statusCode, r.body).toBe(202);
    expect(r.json().data.public_result).toBe("needs_check");
    expect(r.body).not.toMatch(/P-001|Minh An|LD-0/);
    const staff = (await lananh.get(`/api/v1/leads/${r.json().data.code}`)).json().data;
    expect(staff.lead_cases.length).toBe(1);
    expect(staff.check.duplicates[0].partner.code).toBe("P-001");
  });
});

describe("G3 · tiếp nhận lead và hồ sơ trùng không gắn đơn", () => {
  it("hồ sơ trùng không gắn đơn: người xét độc lập chọn một lead, lead còn lại Không đủ điều kiện, không gộp khách", async () => {
    const open = (await lananh.get("/api/v1/lead-cases?state=open")).json().data.filter((c: any) => !c.order);
    expect(open.length).toBe(1);
    const lc = open[0];
    const detail = (await lananh.get(`/api/v1/lead-cases/${lc.code}`)).json().data;
    const p1 = detail.claims.find((c: any) => c.partner.code === "P-001");
    const p3 = detail.claims.find((c: any) => c.partner.code === "P-003");
    expect(p1 && p3).toBeTruthy();
    expect((await lananh.post(`/api/v1/lead-cases/${lc.code}/assign`, { reviewer_member_id: "mem_hung", expected_version: detail.version }, idem())).statusCode).toBe(200);
    const dec = await hung.post(`/api/v1/lead-cases/${lc.code}/decisions`, { decision: "award", winner_referral: p1.referral.code, reason: "P-001 gửi trước, có bằng chứng trao đổi", expected_version: detail.version + 1 }, idem());
    expect(dec.statusCode, dec.body).toBe(200);
    expect(dec.json().data).toMatchObject({ state: "resolved", winner_referral: p1.referral.code, attribution: null });
    const w = (await lananh.get(`/api/v1/leads/${p1.referral.code}`)).json().data;
    const l = (await lananh.get(`/api/v1/leads/${p3.referral.code}`)).json().data;
    expect([w.state, w.public_result]).toEqual(["accepted", "receivable"]);
    expect(Date.parse(w.protected_until) - Date.parse(w.occurred_at)).toBe(14 * DAY);
    expect([l.state, l.public_result, l.duplicate_of]).toEqual(["rejected", "ineligible", w.id]);
    // Đối tác bên còn lại chỉ thấy kết quả công bố
    const portal = await t.loginPartner("thuha@doitac.demo");
    const mine = (await portal.get("/api/v1/portal/referrals")).json().data.leads.find((x: any) => x.code === p3.referral.code);
    expect(mine).toMatchObject({ public_result: "ineligible", public_result_label: "Không đủ điều kiện" });
    // Lặp lại quyết định → đã có quyết định
    expect((await hung.post(`/api/v1/lead-cases/${lc.code}/decisions`, { decision: "no_attribution", reason: "Thử quyết định lần hai", expected_version: detail.version + 2 }, idem())).statusCode).toBe(409);
  });

  it("sự kiện CRM LeadAccepted (sandbox) tiếp nhận lead, đặt hạn bảo vệ theo policy; payload sai bị từ chối không đổi dữ liệu", async () => {
    const created = await staffReferral(lananh, { customer_ref: "CRM-CUS-LA1", occurred_at: iso(-1), evidence_ref: "EVD-LA1" });
    const code = created.json().data.referral.code;
    const ok = await sourceEvent("LeadAccepted", code, 1, { referral_code: code, crm_lead_ref: "CRM-LEAD-LA1" });
    expect(ok.processed.status).toBe("processed");
    const lead = (await lananh.get(`/api/v1/leads/${code}`)).json().data;
    expect([lead.state, lead.crm_lead_ref]).toEqual(["accepted", "CRM-LEAD-LA1"]);
    expect(Date.parse(lead.protected_until) - Date.parse(lead.occurred_at)).toBe(14 * DAY);
    const bad = await sourceEvent("LeadAccepted", "LA-BAD", 1, { lead: "x" });
    expect(bad.processed.status).toBe("rejected");
  });
});

// ---------------------------------------------------------------- AC15 - AC18

describe("AC15-AC18 ưu tiên bằng chứng qua sự kiện OrderConfirmed", () => {
  it("AC15: lead CRM chấp nhận còn bảo vệ 14 ngày của P-001 + coupon của P-002 → chọn lead, lưu cả bằng chứng bị loại", async () => {
    const created = await staffReferral(lananh, { customer_ref: "CRM-CUS-T15", occurred_at: iso(-3), evidence_ref: "EVD-T15" });
    expect(created.statusCode, created.body).toBe(202);
    const ref = created.json().data.referral;
    expect(ref.public_result).toBe("receivable");
    const acc = await lananh.post(`/api/v1/leads/${ref.code}/decisions`, { decision: "accept", reason: "CRM tiếp nhận lead (mô phỏng)", expected_version: 1 }, idem());
    expect(acc.statusCode, acc.body).toBe(200);
    expect(Date.parse(acc.json().data.protected_until) - Date.parse(iso(-3))).toBe(14 * DAY);
    const res = await orderConfirmed("O-T15", "CRM-CUS-T15", { coupon: "AP-DEMO" });
    expect(res.processed.status).toBe("processed");
    const tl = (await lananh.get("/api/v1/attribution/O-T15")).json().data;
    expect(tl.current).toMatchObject({ state: "locked", rule: "accepted_protected_lead", revision: 1 });
    expect(tl.current.winner.code).toBe("P-001");
    const lead = tl.steps.find((s: any) => s.key === "lead");
    const coupon = tl.steps.find((s: any) => s.key === "coupon");
    expect(lead.status).toBe("winner");
    expect(coupon.status).toBe("not_considered");
    expect(coupon.evidence).toHaveLength(1);
    expect(coupon.evidence[0]).toMatchObject({ id: "AP-DEMO@order", eligible: true, winner: false });
    expect(coupon.evidence[0].partner.code).toBe("P-002");
    expect(coupon.evidence[0].reason).toMatch(/bị loại vì ưu tiên thấp hơn accepted_protected_lead/);
    // Bằng chứng bị loại được lưu bất biến trong quyết định
    const ev = await t.db.tenantTx(T, (q) => q.query<{ evidence: any[] }>("SELECT evidence FROM attribution_decisions WHERE order_line_id = 'O-T15-L1' AND revision = 1"));
    expect(ev.rows[0].evidence.map((e: any) => e.id).sort()).toEqual([ref.code, "AP-DEMO@order"].sort());
  });

  it("AC16: không lead còn bảo vệ, có coupon P-002 và click P-003 → chọn coupon", async () => {
    const created = await staffReferral(lananh, { customer_ref: "CRM-CUS-T16", occurred_at: iso(-20), evidence_ref: "EVD-T16" });
    expect(created.statusCode, created.body).toBe(202);
    const code = created.json().data.referral.code;
    expect((await lananh.post(`/api/v1/leads/${code}/decisions`, { decision: "accept", reason: "CRM tiếp nhận lead (mô phỏng)", expected_version: 1 }, idem())).statusCode).toBe(200);
    await insertTouchpoint("tp_t16_click", "click", 3, "CRM-CUS-T16", iso(-1));
    const res = await orderConfirmed("O-T16", "CRM-CUS-T16", { coupon: "AP-DEMO" });
    expect(res.processed.status).toBe("processed");
    const tl = (await lananh.get("/api/v1/attribution/O-T16")).json().data;
    expect(tl.current).toMatchObject({ state: "locked", rule: "valid_coupon" });
    expect(tl.current.winner.code).toBe("P-002");
    const byKey = Object.fromEntries(tl.steps.map((s: any) => [s.key, s]));
    expect(byKey.lead.status).toBe("no_eligible");
    expect(byKey.lead.evidence[0]).toMatchObject({ id: code, eligible: false });
    expect(byKey.lead.evidence[0].reason).toMatch(/hết thời gian bảo vệ 14 ngày/);
    expect(byKey.coupon.status).toBe("winner");
    expect(byKey.click.status).toBe("not_considered");
    expect(byKey.click.evidence[0].reason).toMatch(/bị loại vì ưu tiên thấp hơn valid_coupon/);
  });

  it("AC17: click 31 ngày trước xác nhận → NoAttribution, không tạo Earn kể cả sau ReceiptReconciled", async () => {
    await insertTouchpoint("tp_t17_click", "click", 3, "CRM-CUS-T17", iso(-31));
    const res = await orderConfirmed("O-T17", "CRM-CUS-T17");
    expect(res.processed.status).toBe("processed");
    const tl = (await lananh.get("/api/v1/attribution/O-T17")).json().data;
    expect(tl.current).toMatchObject({ state: "none", rule: "none", winner: null });
    const click = tl.steps.find((s: any) => s.key === "click");
    expect(click.evidence[0]).toMatchObject({ eligible: false });
    expect(click.evidence[0].reason).toMatch(/ngoài cửa sổ 30 ngày/);
    const rc = await receipt("O-T17", 2_000_000);
    expect(rc.processed.status).toBe("processed");
    expect(await entriesOf("O-T17-L1")).toEqual([]);
    const orders = (await lananh.get("/api/v1/orders?status=no_source&q=O-T17")).json().data;
    expect(orders.items.map((o: any) => [o.order_id, o.collected, o.commission.earned_net])).toEqual([["O-T17", "2000000", "0"]]);
  });

  it("AC18: hai lead ngang ưu tiên của P-003 và P-004 → PendingReview, không Earn cho ai; người xét độc lập quyết định tạo revision mới", async () => {
    const occurred = iso(-2);
    await t.db.tenantTx(T, async (q) => {
      for (const [code, n] of [["RF-T18A", 3], ["RF-T18B", 4]] as const) {
        const p = String(n).padStart(3, "0");
        await q.query("INSERT INTO referrals (id, tenant_id, code, partner_id, membership_id, customer_ref, customer_code, consent_ref, evidence_ref, state, public_result, sales_owner_member_id, protected_until, occurred_at, received_at, decided_by, decided_at, version, created_via, created_by) VALUES ($1,$2,$3,$4,$5,'CRM-CUS-T18','KH-***T8',$6,$7,'accepted','receivable','mem_minhanh',$8,$9,$9,'system:crm',$9,1,'portal',$10)", [`ref_${code.toLowerCase()}`, T, code, `ptn_${p}`, `mb_${p}`, `CONSENT-${code}`, `EVD-${code}`, new Date(Date.parse(occurred) + 14 * DAY).toISOString(), occurred, `mem_p${p}`]);
      }
    });
    const res = await orderConfirmed("O-T18", "CRM-CUS-T18");
    expect(res.processed.status).toBe("processed");
    const tl = (await lananh.get("/api/v1/attribution/O-T18")).json().data;
    expect(tl.current).toMatchObject({ state: "pending_review", winner: null, revision: 1 });
    expect(tl.steps.find((s: any) => s.key === "lead").status).toBe("tie");
    await receipt("O-T18", 2_000_000);
    expect(await entriesOf("O-T18-L1")).toEqual([]);
    const bal = await t.db.tenantTx(T, (q) => q.query("SELECT 1 FROM line_balances WHERE order_line_id = 'O-T18-L1'"));
    expect(bal.rows).toHaveLength(0);

    // Engine đã tự mở hồ sơ tranh chấp khi hai lead đồng hạng; mở tay lần nữa → 409 kèm mã hồ sơ đang mở
    const opened = await lananh.post("/api/v1/lead-cases", { order: "O-T18", reason: "Hai lead CRM chấp nhận cùng thời điểm" }, idem());
    expect(opened.statusCode, opened.body).toBe(409);
    const lc = opened.json().safe_context.lead_case;
    expect(lc).toMatch(/^LD-/);
    // Phân công độc lập: người phụ trách đối tác (Lan Anh) không được giao
    const self = await lananh.post(`/api/v1/lead-cases/${lc}/assign`, { reviewer_member_id: "mem_lananh", expected_version: 1 }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const asg = await lananh.post(`/api/v1/lead-cases/${lc}/assign`, { reviewer_member_id: "mem_hung", expected_version: 1 }, idem());
    expect(asg.statusCode, asg.body).toBe(200);
    // Chưa phải người xét được giao → không quyết định
    const wrong = await lananh.post(`/api/v1/lead-cases/${lc}/decisions`, { decision: "award", winner_referral: "RF-T18A", reason: "Thử quyết định không đúng người", expected_version: 2 }, idem());
    expect(wrong.statusCode).toBe(403);
    const dec = await hung.post(`/api/v1/lead-cases/${lc}/decisions`, { decision: "award", winner_referral: "RF-T18A", reason: "Bằng chứng trao đổi của P-003 có biên bản trước, đối chiếu điều khoản", expected_version: 2 }, idem());
    expect(dec.statusCode, dec.body).toBe(200);
    expect(dec.json().data.attribution).toMatchObject({ revision: 2, state: "locked", partner_id: "ptn_003" });
    const after = (await lananh.get("/api/v1/attribution/O-T18")).json().data;
    expect(after.current).toMatchObject({ revision: 2, state: "locked", rule: "manual" });
    expect(after.current.winner.code).toBe("P-003");
    expect(after.revisions.map((r: any) => [r.revision, r.state])).toEqual([[1, "pending_review"], [2, "locked"]]);
    const es = await entriesOf("O-T18-L1");
    expect(es).toEqual([{ partner_id: "ptn_003", type: "Earn", amount: "200000", from_bucket: null, to_bucket: "Holding" }]);
    // Không gộp khách: lead P-004 vẫn tồn tại, chỉ liên kết tới lead được chọn
    const lb = await t.db.tenantTx(T, (q) => q.query<{ state: string; duplicate_of: string }>("SELECT state, duplicate_of FROM referrals WHERE code = 'RF-T18B'"));
    expect(lb.rows[0]).toEqual({ state: "accepted", duplicate_of: "ref_rf-t18a" });
    // Quyết định dựa trên revision cũ → 409
    const stale = await hung.post("/api/v1/attributions/O-T18-L1/decisions", { winner_id: "P-004", evidence_refs: ["RF-T18B"], reason: "Thử quyết định trên revision cũ", expected_revision: 1 }, idem());
    expect(stale.statusCode).toBe(409);
  });
});

// ---------------------------------------------------------------- AC12

describe("AC12 coupon gắn sau khi khoá", () => {
  it("AC12: O-001 đã khoá; gắn coupon AP-DEMO → tạo yêu cầu xem xét, người hưởng không đổi, không bút toán mới", async () => {
    const before = await entriesOf("O-001-L1");
    const r = await lananh.post("/api/v1/orders/O-001/coupon-claims", { coupon_code: "AP-DEMO", reason: "Khách báo đã nhập mã AP-DEMO khi thanh toán" }, idem());
    expect(r.statusCode, r.body).toBe(202);
    const d = r.json().data;
    expect(d.review.state).toBe("open");
    expect(d.review.requested_partner.code).toBe("P-002");
    expect(d.attribution).toMatchObject({ state: "locked", revision: 1, changed: false });
    expect(d.attribution.winner.code).toBe("P-001");
    const line = await t.db.tenantTx(T, (q) => q.query<{ partner_id: string; attribution_state: string; n: number }>("SELECT partner_id, attribution_state, (SELECT count(*)::int FROM attribution_decisions WHERE order_line_id = 'O-001-L1') AS n FROM order_lines WHERE id = 'O-001-L1'"));
    expect(line.rows[0]).toEqual({ partner_id: "ptn_001", attribution_state: "locked", n: 1 });
    expect(await entriesOf("O-001-L1")).toEqual(before);
    const tl = (await lananh.get("/api/v1/attribution/O-001")).json().data;
    expect(tl.current.winner.code).toBe("P-001");
    expect(tl.reviews.map((x: any) => [x.code, x.state])).toEqual([[d.review.code, "open"]]);
    // Gắn lại cùng coupon khi đang có yêu cầu mở → 409, không tạo trùng
    expect((await lananh.post("/api/v1/orders/O-001/coupon-claims", { coupon_code: "AP-DEMO", reason: "Gửi lại cùng coupon lần nữa" }, idem())).statusCode).toBe(409);
  });

  it("AC12: không có yêu cầu xem xét → ATTRIBUTION_LOCKED; người đề nghị không tự quyết; người xét độc lập giữ người hưởng ghi revision mới", async () => {
    const locked = await hung.post("/api/v1/attributions/O-003-L1/decisions", { winner_id: "P-001", evidence_refs: [], reason: "Thử đổi trực tiếp khi đã khoá", expected_revision: 1 }, idem());
    expect(locked.statusCode).toBe(409);
    expect(locked.json().code).toBe("ATTRIBUTION_LOCKED");
    const tl = (await lananh.get("/api/v1/attribution/O-001")).json().data;
    const couponRef = tl.reviews[0].evidence[0].id;
    const self = await lananh.post("/api/v1/attributions/O-001-L1/decisions", { winner_id: "P-002", evidence_refs: [couponRef], reason: "Người đề nghị tự quyết định", expected_revision: 1 }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const keep = await hung.post("/api/v1/attributions/O-001-L1/decisions", { winner_id: "P-001", evidence_refs: ["RF-001"], reason: "Lead bảo vệ có trước coupon; coupon chỉ giảm giá", expected_revision: 1 }, idem());
    expect(keep.statusCode, keep.body).toBe(200);
    expect(keep.json().data).toMatchObject({ revision: 2, state: "locked", entries: [] });
    expect(keep.json().data.reviews[0].state).toBe("rejected");
    const bal = await t.db.tenantTx(T, (q) => q.query<{ e: string }>("SELECT earned_net_minor::text AS e FROM line_balances WHERE order_line_id = 'O-001-L1' AND partner_id = 'ptn_001'"));
    expect(bal.rows[0].e).toBe("1000000");
  });

  it("đổi người hưởng sau xem xét: đảo phần của người cũ rồi ghi mới, một cơ sở không trả hai lần", async () => {
    const claim = await lananh.post("/api/v1/orders/O-003/coupon-claims", { coupon_code: "MA-DEMO", reason: "Khách xuất trình mã MA-DEMO áp trước khi xác nhận" }, idem());
    expect(claim.statusCode, claim.body).toBe(202);
    const ref = (await lananh.get("/api/v1/attribution/O-003")).json().data.reviews[0].evidence[0].id;
    const dec = await hung.post("/api/v1/attributions/O-003-L1/decisions", { winner_id: "P-001", evidence_refs: [ref], reason: "Đối chiếu chứng từ App 05: mã MA-DEMO áp trước xác nhận", expected_revision: 1 }, idem());
    expect(dec.statusCode, dec.body).toBe(200);
    const es = await entriesOf("O-003-L1");
    const net = (pid: string) => es.filter((e) => e.partner_id === pid).reduce((s, e) => s + (e.type === "Earn" ? Number(e.amount) : e.type === "Reverse" ? -Number(e.amount) : 0), 0);
    expect(net("ptn_002")).toBe(0);
    expect(net("ptn_001")).toBe(400_000);
    expect(es.filter((e) => e.type === "Reverse")).toEqual([{ partner_id: "ptn_002", type: "Reverse", amount: "400000", from_bucket: "Available", to_bucket: null }]);
    const v = await t.db.tenantTx(T, async (q) => (await import("./lib/ledger")).verifyProjection(q));
    expect(v.ok).toBe(true);
  });
});

// ---------------------------------------------------------------- Phân quyền

describe("G3 · phân quyền", () => {
  it("đối tác không gọi được API nhân viên; nhân viên không có quyền lead không tạo lead", async () => {
    const p1 = await t.loginPartner("minhan@doitac.demo");
    expect((await p1.get("/api/v1/leads")).statusCode).toBe(401);
    const huy = await t.login("huy@taki.demo");
    const r = await staffReferral(huy, { customer_ref: "CRM-CUS-X1" });
    expect(r.statusCode).toBe(403);
    expect((await huy.get("/api/v1/attribution/O-001")).statusCode).toBe(403);
  });
});
