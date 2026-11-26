/**
 * Bộ DEMO-A (đặc tả mục 12) + fixture tình huống riêng (RF-205, GATE-001; pháp nhân Đào tạo, dataset SCENARIO).
 * Số liệu DEMO-A tại cuối ngày 23/11/2026, VND:
 *   DH-201 Minh An   120 − 6 (PL-201-01) = 114; thu 90, hoàn 6 (RF-201 từ TX-002) → thu ròng 84, còn 30 (chưa đến hạn)
 *   DH-202 Bình Minh  80; thu 20 → còn 60 (10 quá hạn từ 15/11; tranh chấp DS-202 tạm dừng nhắc)
 *   DH-203 An Phát    40; thu đủ 40
 *   DH-204 Đại Việt   20; chưa thu, quá hạn từ 10/11
 *   Tổng: nghĩa vụ 254, phân bổ trước hoàn 150, hoàn 6, thu ròng 144, phải thu 110, quá hạn 30.
 *   TX-005 5 triệu đã xác nhận chưa phân bổ → tổng thu xác nhận toàn sổ 155, thu ròng toàn sổ 149. TX-006 2 triệu chờ kiểm tra: không tính.
 * Mọi tên, mã số thuế, tài khoản đều là MINH HOẠ ("DEMO"), không quét/chuyển được tiền.
 */
import { calculateOrder, fold, type LineInput } from "@taki/domain";
import { contentHash } from "@taki/domain/server";
import { ACC, ADJ, AP, BETA, CON, CTR, CUS, CV, DS, ENV, EXC, FUL, INV, LE, M, OPP, ORD, PORTAL, PR, PRD, PTX, RCPT, RF, SCH, T, TEAM, TPL, TPLV } from "./ids";
import { vn, type Row } from "./util";

const D_A = "DEMO-A";
const SC = "SCENARIO";

// ---------------------------------------------------------------- Khách hàng, liên hệ, sản phẩm

const customers: Row[] = [
  { id: CUS.minhan, crm: "KH-101", code: "KH-101", kind: "b2b", legal: "Công ty Minh An (minh hoạ)", display: "Công ty Minh An", tax: "DEMO-MST-101", email: "ketoan@minhan.demo" },
  { id: CUS.binhminh, crm: "KH-102", code: "KH-102", kind: "b2b", legal: "Công ty Bình Minh (minh hoạ)", display: "Công ty Bình Minh", tax: null, email: "ketoan@binhminh.demo" },
  { id: CUS.anphat, crm: "KH-103", code: "KH-103", kind: "b2b", legal: "Công ty An Phát (minh hoạ)", display: "Công ty An Phát", tax: "DEMO-MST-103", email: "ketoan@anphat.demo" },
  { id: CUS.daiviet, crm: "KH-104", code: "KH-104", kind: "b2b", legal: "Công ty Đại Việt (minh hoạ)", display: "Công ty Đại Việt", tax: "DEMO-MST-104", email: "ketoan@daiviet.demo" },
  { id: CUS.thanhcong, crm: "KH-106", code: "KH-106", kind: "b2b", legal: "Công ty Thành Công (minh hoạ)", display: "Công ty Thành Công", tax: "DEMO-MST-106", email: "ketoan@thanhcong.demo" },
  { id: CUS.vietlong, crm: "KH-107", code: "KH-107", kind: "b2b", legal: "Công ty Việt Long (minh hoạ)", display: "Công ty Việt Long", tax: "DEMO-MST-107", email: "ketoan@vietlong.demo" },
  { id: CUS.haidang, crm: "KH-108", code: "KH-108", kind: "b2b", legal: "Công ty Hải Đăng (minh hoạ)", display: "Công ty Hải Đăng", tax: "DEMO-MST-108", email: "ketoan@haidang.demo" },
  { id: CUS.saomai, crm: "KH-110", code: "KH-110", kind: "b2b", legal: "Công ty Sao Mai (minh hoạ)", display: "Công ty Sao Mai", tax: "DEMO-MST-110", email: "ketoan@saomai.demo" },
  { id: CUS.hocvien, crm: "KH-205", code: "KH-205", kind: "b2c", legal: "Học viên K. (khách lẻ minh hoạ)", display: "Học viên K. (tình huống)", tax: null, email: "hocvien@khach.demo" }
].map((c) => ({ id: c.id, tenant_id: T, crm_customer_id: c.crm, code: c.code, kind: c.kind, legal_name: c.legal, display_name: c.display, tax_code: c.tax, address: "Địa chỉ minh hoạ", billing_email: c.email, contract_email: c.email, crm_version: 3, synced_at: vn("2026-11-22", "18:00"), search_text: fold(`${c.display} ${c.legal} ${c.code}`), is_demo: true }));

const customer_contacts: Row[] = [
  { id: CON.minhanAn, customer_id: CUS.minhan, full_name: "Phạm Văn An", title: "Giám đốc", email: "an@minhan.demo", phone_masked: "09•••••101", roles: ["buyer", "signer"], authority_verified: true, authority_ref: "Điều lệ công ty (bản minh hoạ)", authority_verified_by: M("huong") },
  { id: CON.binhminhBinh, customer_id: CUS.binhminh, full_name: "Lê Hoàng Bình", title: "Giám đốc", email: "binh@binhminh.demo", phone_masked: "09•••••202", roles: ["buyer", "payer", "signer"], authority_verified: true, authority_ref: "Giấy uỷ quyền DEMO-UQ-202", authority_verified_by: M("huong") },
  { id: CON.binhminhKeToan, customer_id: CUS.binhminh, full_name: "Kế toán Bình Minh", title: "Kế toán trưởng", email: "ketoan@binhminh.demo", phone_masked: "09•••••212", roles: ["billing"], authority_verified: false, authority_ref: null, authority_verified_by: null },
  { id: CON.anphatPhat, customer_id: CUS.anphat, full_name: "Trần Minh Phát", title: "Giám đốc", email: "phat@anphat.demo", phone_masked: "09•••••303", roles: ["buyer", "signer"], authority_verified: true, authority_ref: "Điều lệ công ty (bản minh hoạ)", authority_verified_by: M("huong") },
  { id: CON.daivietViet, customer_id: CUS.daiviet, full_name: "Ngô Văn Việt", title: "Phó giám đốc", email: "viet@daiviet.demo", phone_masked: "09•••••404", roles: ["buyer", "signer"], authority_verified: false, authority_ref: null, authority_verified_by: null },
  { id: CON.hocvien, customer_id: CUS.hocvien, full_name: "Học viên K.", title: null, email: "hocvien@khach.demo", phone_masked: "09•••••205", roles: ["buyer", "payer", "learner"], authority_verified: false, authority_ref: null, authority_verified_by: null }
].map((c) => ({ ...c, tenant_id: T, can_contact_billing: true, created_at: vn("2026-10-01") }));

const ENT_COACH = { scope: "Coaching AI theo giai đoạn cho đội quản lý", participants: 5, sessions: 8, duration_months: 3, schedule: "2 buổi/tháng", transfer_policy: "Hoãn tối đa 1 lần, báo trước 7 ngày; không chuyển nhượng" };
const products: Row[] = [
  { id: PRD.coach, sku: "COACH-DEMO", name: "Coaching doanh nghiệp", kind: "coaching", unit: "gói", default_tax_state: "configured", default_tax_rate: "0.1", entitlement_template: ENT_COACH },
  { id: PRD.onboard, sku: "ONBOARD-DEMO", name: "Khởi động đội ngũ", kind: "service", unit: "đợt", default_tax_state: "configured", default_tax_rate: "0.1", entitlement_template: { scope: "1 buổi khởi động trực tiếp", participants: 20 } },
  { id: PRD.support, sku: "SUPPORT-DEMO", name: "Hỗ trợ triển khai", kind: "service", unit: "gói", default_tax_state: "configured", default_tax_rate: "0.1", entitlement_template: { scope: "Hỗ trợ triển khai theo hợp đồng", sessions: 4 } },
  { id: PRD.course, sku: "COURSE-AI-DEMO", name: "Khoá Ứng dụng AI cho chủ doanh nghiệp", kind: "course", unit: "khoá", default_tax_state: "configured", default_tax_rate: "0.1", entitlement_template: { scope: "Quyền học trực tuyến", seats: 1, access_days: 365, transfer_policy: "Chuyển khoá kế tiếp 1 lần nếu báo trước khai giảng" } },
  { id: PRD.impl, sku: "AIIMPL-DEMO", name: "Triển khai AI Agent cho doanh nghiệp", kind: "implementation", unit: "dự án", default_tax_state: "unknown", default_tax_rate: null, entitlement_template: { scope: "Triển khai theo mốc nghiệm thu" } },
  { id: PRD.workshop, sku: "WORKSHOP-DEMO", name: "Workshop AI nội bộ", kind: "workshop", unit: "buổi", default_tax_state: "configured", default_tax_rate: "0.1", entitlement_template: { scope: "Workshop tại doanh nghiệp", participants: 30 } }
].map((p) => ({ ...p, tenant_id: T, version: 1, is_demo: true }));

// ---------------------------------------------------------------- Nguồn CRM (mô phỏng)

interface QLine { product: string; sku: string; name: string; qty: string; unit: string; price: string; tax_state: "configured" | "exempt" | "unknown"; tax_rate: string | null; entitlement: Record<string, unknown> }
const ql = (p: string, qty: string, price: string, override: Partial<QLine> = {}): QLine => {
  const prd = products.find((x) => x.id === p)!;
  return { product: p, sku: String(prd.sku), name: String(prd.name), qty, unit: String(prd.unit), price, tax_state: prd.default_tax_state as QLine["tax_state"], tax_rate: (prd.default_tax_rate as string | null) ?? null, entitlement: prd.entitlement_template as Record<string, unknown>, ...override };
};

const QUOTES: Record<string, { lines: QLine[]; order_discount: string }> = {
  [OPP.o201]: { lines: [ql(PRD.coach, "1", "109090909"), ql(PRD.onboard, "1", "0"), ql(PRD.support, "1", "0")], order_discount: "0" },
  [OPP.o202]: { lines: [ql(PRD.coach, "1", "72727273"), ql(PRD.onboard, "1", "0")], order_discount: "0" },
  [OPP.o203]: { lines: [ql(PRD.workshop, "2", "18181818")], order_discount: "0" },
  [OPP.o204]: { lines: [ql(PRD.coach, "1", "18181818", { name: "Coaching doanh nghiệp (gói nhỏ)", entitlement: { ...ENT_COACH, participants: 2, sessions: 4, duration_months: 2 } })], order_discount: "0" },
  [OPP.o205]: { lines: [ql(PRD.course, "1", "9090909")], order_discount: "0" },
  [OPP.o206]: { lines: [ql(PRD.impl, "1", "150000000")], order_discount: "0" },
  [OPP.o207]: { lines: [ql(PRD.coach, "1", "90909091")], order_discount: "9090909" },
  [OPP.o208]: { lines: [ql(PRD.workshop, "1", "18181818")], order_discount: "0" },
  [OPP.o210]: { lines: [ql(PRD.workshop, "1", "22727273")], order_discount: "0" }
};

function quoteSnapshot(oppId: string, legal: string, validUntil: string) {
  const q = QUOTES[oppId];
  return {
    currency: "VND",
    legal_entity_id: legal,
    order_discount: q.order_discount,
    valid_until: validUntil,
    lines: q.lines.map((l, i) => ({ seq: i + 1, product_id: l.product, product_version: 1, sku: l.sku, name: l.name, quantity: l.qty, unit: l.unit, unit_price: l.price, line_discount: "0", tax_state: l.tax_state, tax_rate: l.tax_rate, entitlement: l.entitlement }))
  };
}

const opp = (id: string, code: string, cus: string, owner: string, title: string, wonAt: string | null, quote: string, qv: number, qstatus: string, validUntil: string, legal: string = LE.taki): Row => {
  const snap = quoteSnapshot(id, legal, validUntil);
  return { id, tenant_id: T, source_system: "crm", opportunity_id: code, customer_id: cus, owner_member_id: M(owner), title, stage: wonAt ? "won" : "negotiation", won_at: wonAt, won_occurrence_id: wonAt ? "w1" : null, legal_entity_id: legal, quote_code: quote, quote_version: qv, quote_status: qstatus, quote_valid_until: validUntil, quote_snapshot: snap, quote_hash: contentHash(snap), crm_version: 4, received_at: wonAt ?? vn("2026-11-21") };
};

const crm_opportunities: Row[] = [
  opp(OPP.o201, "OPP-201", CUS.minhan, "minhanh", "Coaching AI theo giai đoạn - Minh An", vn("2026-11-05", "16:00"), "Q-201", 2, "accepted", "2026-11-20"),
  opp(OPP.o202, "OPP-202", CUS.binhminh, "minhanh", "Coaching AI theo giai đoạn - Bình Minh", vn("2026-11-08", "10:00"), "Q-202", 2, "accepted", "2026-11-25"),
  opp(OPP.o203, "OPP-203", CUS.anphat, "tuan", "Workshop AI nội bộ - An Phát", vn("2026-11-09", "15:00"), "Q-203", 1, "accepted", "2026-11-20"),
  opp(OPP.o204, "OPP-204", CUS.daiviet, "tuan", "Coaching gói nhỏ - Đại Việt", vn("2026-11-02", "11:00"), "Q-204", 1, "accepted", "2026-11-15"),
  opp(OPP.o205, "OPP-205", CUS.hocvien, "hoa", "Khoá AI cho chủ doanh nghiệp - học viên K.", vn("2026-11-18", "09:00"), "Q-205", 1, "accepted", "2026-11-25", LE.edu),
  opp(OPP.o206, "OPP-206", CUS.thanhcong, "minhanh", "Triển khai AI Agent - Thành Công", vn("2026-11-22", "14:00"), "Q-206", 2, "accepted", "2026-12-05"),
  opp(OPP.o207, "OPP-207", CUS.vietlong, "tuan", "Coaching AI - Việt Long", vn("2026-11-21", "17:00"), "Q-207", 3, "pending_approval", "2026-12-01"),
  opp(OPP.o208, "OPP-208", CUS.haidang, "tuan", "Workshop AI - Hải Đăng", vn("2026-11-10", "09:30"), "Q-208", 1, "accepted", "2026-11-15"),
  opp(OPP.o210, "OPP-210", CUS.saomai, "minhanh", "Workshop AI nội bộ - Sao Mai", vn("2026-11-22", "16:30"), "Q-210", 1, "accepted", "2026-11-30")
];

// ---------------------------------------------------------------- Đơn hàng

interface OrderSpec { id: string; code: string; opp: string; cus: string; owner: string; team: string; legal: string; channel: "b2b" | "b2c"; confirmedAt: string; confirmedBy: string; contractRequired: boolean; gate: { require_contract_signed: boolean; min_paid_amount: string | null }; dataset: string; version: number; obligation: string; created: string }

const ORDERS: OrderSpec[] = [
  { id: ORD.dh201, code: "DH-201", opp: OPP.o201, cus: CUS.minhan, owner: "minhanh", team: TEAM.b2b, legal: LE.taki, channel: "b2b", confirmedAt: vn("2026-11-06", "10:00"), confirmedBy: "hung", contractRequired: true, gate: { require_contract_signed: true, min_paid_amount: "60000000" }, dataset: D_A, version: 2, obligation: "114000000", created: vn("2026-11-05", "17:00") },
  { id: ORD.dh202, code: "DH-202", opp: OPP.o202, cus: CUS.binhminh, owner: "minhanh", team: TEAM.b2b, legal: LE.taki, channel: "b2b", confirmedAt: vn("2026-11-09", "09:30"), confirmedBy: "hung", contractRequired: true, gate: { require_contract_signed: true, min_paid_amount: "30000000" }, dataset: D_A, version: 1, obligation: "80000000", created: vn("2026-11-08", "11:00") },
  { id: ORD.dh203, code: "DH-203", opp: OPP.o203, cus: CUS.anphat, owner: "tuan", team: TEAM.b2b, legal: LE.taki, channel: "b2b", confirmedAt: vn("2026-11-10", "09:00"), confirmedBy: "hung", contractRequired: true, gate: { require_contract_signed: true, min_paid_amount: "40000000" }, dataset: D_A, version: 1, obligation: "40000000", created: vn("2026-11-09", "16:00") },
  { id: ORD.dh204, code: "DH-204", opp: OPP.o204, cus: CUS.daiviet, owner: "tuan", team: TEAM.b2b, legal: LE.taki, channel: "b2b", confirmedAt: vn("2026-11-03", "14:00"), confirmedBy: "hung", contractRequired: true, gate: { require_contract_signed: true, min_paid_amount: "20000000" }, dataset: D_A, version: 1, obligation: "20000000", created: vn("2026-11-02", "15:00") },
  { id: ORD.dh205, code: "DH-205", opp: OPP.o205, cus: CUS.hocvien, owner: "hoa", team: TEAM.b2c, legal: LE.edu, channel: "b2c", confirmedAt: vn("2026-11-18", "09:30"), confirmedBy: "lananh", contractRequired: false, gate: { require_contract_signed: false, min_paid_amount: "10000000" }, dataset: SC, version: 1, obligation: "10000000", created: vn("2026-11-18", "09:10") }
];

const orders: Row[] = [];
const order_lines: Row[] = [];
const order_versions: Row[] = [];
const order_source_receipts: Row[] = [];
const customerById = new Map(customers.map((c) => [c.id, c]));

for (const o of ORDERS) {
  const q = QUOTES[o.opp];
  const oppRow = crm_opportunities.find((x) => x.id === o.opp)!;
  const lines: LineInput[] = q.lines.map((l, i) => ({ key: String(i + 1), quantity: l.qty, unit_price: l.price, tax_state: l.tax_state, tax_rate: l.tax_rate }));
  const t = calculateOrder({ currency: "VND", lines, order_discount: q.order_discount });
  if (!t.total) throw new Error(`Fixture ${o.code} thiếu thuế`);
  const c = customerById.get(o.cus)!;
  const buyer = { customer_id: o.cus, legal_name: c.legal_name, display_name: c.display_name, tax_code: c.tax_code, address: c.address, contract_email: c.contract_email, invoice_email: c.billing_email };
  const lineRows = q.lines.map((l, i) => ({ id: `ol_${o.id.slice(4)}_${i + 1}`, tenant_id: T, order_id: o.id, seq: i + 1, product_id: l.product, product_version: 1, sku: l.sku, name: l.name, description: null, quantity: l.qty, unit: l.unit, unit_price: l.price, line_discount: "0", order_discount_share: t.lines[i].order_discount_share, net: t.lines[i].net, tax_state: l.tax_state, tax_rate: l.tax_rate, tax_amount: t.lines[i].tax_amount, total: t.lines[i].total, entitlement: l.entitlement }));
  order_lines.push(...lineRows);
  const source_key = `${T}:crm:${oppRow.opportunity_id}:${oppRow.won_occurrence_id}`;
  const snapshot = { code: o.code, legal_entity_id: o.legal, currency: "VND", buyer, lines: lineRows.map(({ id: _id, tenant_id: _t, order_id: _o, ...rest }) => rest), totals: { subtotal: t.subtotal, discount_total: t.discount_total, tax_total: t.tax_total, total: t.total }, quote_ref: oppRow.quote_code, quote_version: oppRow.quote_version, quote_hash: oppRow.quote_hash };
  const hash = contentHash(snapshot);
  orders.push({
    id: o.id, tenant_id: T, legal_entity_id: o.legal, code: o.code, customer_id: o.cus, buyer_snapshot: buyer, payer_snapshot: null, source_system: "crm", source_key, opportunity_ref: oppRow.opportunity_id, quote_ref: oppRow.quote_code, quote_version: oppRow.quote_version, quote_hash: oppRow.quote_hash,
    currency: "VND", channel: o.channel, owner_member_id: M(o.owner), team_id: o.team, status: "confirmed", version: o.version, contract_required: o.contractRequired, fulfillment_gate: o.gate,
    subtotal: t.subtotal, discount_total: t.discount_total, order_discount: q.order_discount, tax_total: t.tax_total, fees_total: "0", total: t.total, tax_complete: true, original_total: t.total, current_obligation: o.obligation,
    confirmed_at: o.confirmedAt, confirmed_by: M(o.confirmedBy), confirmed_version: 1, confirmed_hash: hash, closed_at: null, cancelled_at: null, cancel_reason: null, notes: null, dataset: o.dataset, is_demo: true,
    search_text: fold(`${o.code} ${c.display_name} ${c.legal_name} ${oppRow.opportunity_id} ${oppRow.quote_code}`), created_by: M(o.owner), created_at: o.created, updated_at: o.id === ORD.dh201 ? vn("2026-11-21", "09:10") : o.confirmedAt
  });
  order_versions.push({ id: `ov_${o.id.slice(4)}_1`, tenant_id: T, order_id: o.id, version: 1, kind: "confirmed", snapshot, content_hash: hash, reason: null, created_by: M(o.confirmedBy), created_at: o.confirmedAt });
  order_source_receipts.push({ id: `osr_${o.id.slice(4)}_1`, tenant_id: T, source_key, order_id: o.id, payload_hash: oppRow.quote_hash, outcome: "created", received_by: M(o.owner), received_at: o.created });
}
// DH-201 phiên bản 2 sau điều chỉnh giảm 6 triệu (PL-201-01)
{
  const base = order_versions.find((v) => v.order_id === ORD.dh201)!;
  const snap = { ...(base.snapshot as Record<string, unknown>), adjustment: { code: "ADJ-201-01", delta: "-6000000", amendment: "PL-201-01" }, obligation: "114000000" };
  order_versions.push({ id: "ov_201_2", tenant_id: T, order_id: ORD.dh201, version: 2, kind: "adjusted", snapshot: snap, content_hash: contentHash(snap), reason: "Giảm phạm vi theo phụ lục PL-201-01", created_by: M("lananh"), created_at: vn("2026-11-21", "09:10") });
}
// Gửi lại cùng sự kiện OpportunityWon của OPP-201: trả cùng DH-201, giữ log nhận lặp (AC01)
order_source_receipts.push({ id: "osr_201_2", tenant_id: T, source_key: `${T}:crm:OPP-201:w1`, order_id: ORD.dh201, payload_hash: crm_opportunities[0].quote_hash, outcome: "replayed", received_by: "system:crm", received_at: vn("2026-11-05", "17:02") });

const order_adjustments: Row[] = [
  {
    id: ADJ.a201, tenant_id: T, order_id: ORD.dh201, code: "ADJ-201-01", kind: "decrease", base_version: 1, delta: "-6000000", reason: "Giảm phạm vi: bớt 1 gói hỗ trợ triển khai theo đề nghị của khách (phụ lục PL-201-01)", amendment_contract_id: CTR.pl201,
    schedule_proposal: { from_schedule: SCH.s201v1, installments: [{ seq: 1, label: "Đợt 1", due_date: "2026-11-20", amount: "60000000" }, { seq: 2, label: "Đợt 2", due_date: "2026-11-30", amount: "30000000" }, { seq: 3, label: "Đợt 3", due_date: "2026-12-20", amount: "24000000" }] },
    impact: { schedule: "Đợt 3 giảm từ 30 triệu xuống 24 triệu", invoice: "Cần hoá đơn điều chỉnh (INVREQ-201)", entitlement: "Bớt 1 gói hỗ trợ triển khai", refund: "RF-201 hoàn 6 triệu từ TX-002 là nghiệp vụ riêng, không tự sinh từ điều chỉnh" },
    status: "approved", approval_id: AP.ap301, requested_by: M("minhanh"), effective_date: "2026-11-21", created_at: vn("2026-11-20", "15:00"), decided_at: vn("2026-11-21", "09:10")
  }
];

// ---------------------------------------------------------------- Lịch thu

const payment_schedule_versions: Row[] = [];
const installments: Row[] = [];
function schedule(id: string, order: string, version: number, status: string, items: [string, string | null, string, number?][], meta: Partial<Row>) {
  const total = items.reduce((a, [, , amt]) => a + BigInt(amt), 0n).toString();
  payment_schedule_versions.push({ id, tenant_id: T, order_id: order, version, status, total, reason: null, based_on_order_version: 1, adjustment_id: null, mapping: null, created_by: M("thuha"), created_at: vn("2026-11-06"), approved_by: M("lananh"), approval_id: null, activated_at: vn("2026-11-06"), ...meta });
  items.forEach(([label, due, amount, group], i) => installments.push({ id: `${id.replace("sch_", "inst_")}_${i + 1}`, tenant_id: T, schedule_version_id: id, order_id: order, seq: i + 1, group_no: group ?? i + 1, label, amount, due_date: due, trigger_kind: "date", trigger_ref: null, trigger_met_at: null, due_rule: null }));
}
schedule(SCH.s201v1, ORD.dh201, 1, "superseded", [["Đợt 1", "2026-11-20", "60000000"], ["Đợt 2", "2026-11-30", "30000000"], ["Đợt 3", "2026-12-20", "30000000"]], { created_at: vn("2026-11-06", "10:30"), activated_at: vn("2026-11-06", "11:00") });
schedule(SCH.s201v2, ORD.dh201, 2, "active", [["Đợt 1", "2026-11-20", "60000000"], ["Đợt 2", "2026-11-30", "30000000"], ["Đợt 3", "2026-12-20", "24000000"]], { reason: "Điều chỉnh theo ADJ-201-01 (PL-201-01): đợt 3 giảm 6 triệu", based_on_order_version: 2, adjustment_id: ADJ.a201, mapping: { rule: "fifo_waterfall", from: SCH.s201v1, allocated_net_at_switch: "90000000" }, created_by: M("lananh"), created_at: vn("2026-11-21", "09:10"), activated_at: vn("2026-11-21", "09:10"), approval_id: AP.ap301 });
schedule(SCH.s201v3, ORD.dh201, 3, "pending_approval", [["Đợt 1", "2026-11-20", "60000000"], ["Đợt 2", "2026-11-30", "30000000"], ["Đợt 3", "2026-12-27", "24000000"]], { reason: "Khách đề nghị lùi đợt 3 sang 27/12 cho trùng mốc nghiệm thu; tổng không đổi", based_on_order_version: 2, created_at: vn("2026-11-23", "08:40"), approved_by: null, activated_at: null, approval_id: AP.ap305 });
schedule(SCH.s202v1, ORD.dh202, 1, "superseded", [["Đợt 1 · phần 1", "2026-11-15", "30000000", 1], ["Đợt 1 · phần 2", "2026-11-30", "10000000", 1], ["Đợt 2", "2026-11-30", "40000000", 2]], { created_at: vn("2026-11-09", "10:00"), activated_at: vn("2026-11-09", "10:30") });
schedule(SCH.s202v2, ORD.dh202, 2, "active", [["Đợt 1 · phần 1", "2026-11-15", "30000000", 1], ["Đợt 1 · phần 2", "2026-11-30", "10000000", 1], ["Đợt 2", "2026-12-05", "40000000", 2]], { reason: "Theo HD-202 v2: đợt 2 lùi từ 30/11 sang 05/12", mapping: { rule: "fifo_waterfall", from: SCH.s202v1, allocated_net_at_switch: "20000000" }, created_at: vn("2026-11-20", "16:00"), activated_at: vn("2026-11-21", "10:00"), approval_id: "apr_298" });
schedule(SCH.s203v1, ORD.dh203, 1, "active", [["Đợt 1", "2026-11-20", "40000000"]], { created_at: vn("2026-11-10", "10:00"), activated_at: vn("2026-11-10", "10:30") });
schedule(SCH.s204v1, ORD.dh204, 1, "active", [["Đợt 1", "2026-11-10", "20000000"]], { created_at: vn("2026-11-03", "15:00"), activated_at: vn("2026-11-03", "15:30") });
schedule(SCH.s205v1, ORD.dh205, 1, "active", [["Thanh toán một lần", "2026-11-18", "10000000"]], { created_at: vn("2026-11-18", "09:30"), activated_at: vn("2026-11-18", "09:35") });

// ---------------------------------------------------------------- Mẫu và hợp đồng

const B2B_VARS = [
  { key: "buyer.legal_name", label: "Tên pháp lý bên mua", required: true },
  { key: "buyer.representative", label: "Người đại diện ký bên mua", required: true },
  { key: "buyer.representative_title", label: "Chức vụ người đại diện", required: true },
  { key: "seller.legal_name", label: "Tên pháp lý bên bán", required: true },
  { key: "seller.representative", label: "Người đại diện ký bên bán", required: true },
  { key: "order.code", label: "Đơn hàng liên kết", required: true },
  { key: "scope.description", label: "Phạm vi dịch vụ", required: true },
  { key: "delivery.start_date", label: "Ngày bắt đầu bàn giao", required: true },
  { key: "acceptance.contact", label: "Đầu mối nghiệm thu", required: true },
  { key: "buyer.tax_code", label: "Mã số thuế bên mua", required: false }
];
const B2B_CLAUSES = [
  { key: "c1_scope", title: "Điều 1. Phạm vi dịch vụ", text: "Bên bán cung cấp {{scope.description}} cho {{buyer.legal_name}} theo đơn hàng {{order.code}}.", locked: false },
  { key: "c2_price", title: "Điều 2. Giá trị và thanh toán", text: "Giá trị và lịch thanh toán theo Phụ lục lịch thu kèm theo, khớp nghĩa vụ của đơn hàng. Tiền thanh toán vào tài khoản nhận đã được bên bán xác minh và công bố.", locked: true },
  { key: "c3_delivery", title: "Điều 3. Lịch bàn giao", text: "Khởi động dịch vụ từ ngày {{delivery.start_date}}; các mốc tiếp theo theo phụ lục nghĩa vụ.", locked: false },
  { key: "c4_acceptance", title: "Điều 4. Nghiệm thu", text: "Đầu mối nghiệm thu của bên mua: {{acceptance.contact}}.", locked: false },
  { key: "c5_confidential", title: "Điều 5. Bảo mật", text: "Hai bên bảo mật thông tin của nhau theo phạm vi cần thiết để thực hiện hợp đồng.", locked: true },
  { key: "c6_effective", title: "Điều 6. Hiệu lực", text: "Hợp đồng có hiệu lực theo điều kiện và ngày ghi tại phần hiệu lực; ký đủ không tự đồng nghĩa có hiệu lực.", locked: true }
];
const AMEND_VARS = [
  { key: "parent.code", label: "Hợp đồng gốc", required: true },
  { key: "change.description", label: "Nội dung thay đổi", required: true },
  { key: "change.delta", label: "Giá trị thay đổi", required: true },
  { key: "buyer.representative", label: "Người đại diện ký bên mua", required: true }
];
const AMEND_CLAUSES = [
  { key: "a1_ref", title: "Điều 1. Tham chiếu", text: "Phụ lục này sửa đổi hợp đồng {{parent.code}}; các điều khoản khác giữ nguyên.", locked: true },
  { key: "a2_change", title: "Điều 2. Nội dung thay đổi", text: "{{change.description}}; giá trị thay đổi {{change.delta}}.", locked: false }
];

const tplv = (id: string, tpl: string, version: number, status: string, vars: unknown[], clauses: unknown[], eff: string | null, note: string, by: string, approvedBy: string | null, at: string): Row => ({ id, tenant_id: T, template_id: tpl, version, status, variables: vars, clauses, effective_from: eff, content_hash: contentHash({ vars, clauses }), change_note: note, approved_by: approvedBy ? M(approvedBy) : null, approved_at: approvedBy ? at : null, created_by: M(by), created_at: at, edit_version: 1 });
const B2C_VARS = [{ key: "buyer.legal_name", label: "Họ tên người mua", required: true }, { key: "order.code", label: "Đơn hàng", required: true }, { key: "scope.description", label: "Khoá học", required: true }];
const B2C_CLAUSES = [{ key: "b1", title: "Điều 1. Khoá học", text: "{{buyer.legal_name}} đăng ký {{scope.description}} theo đơn {{order.code}}.", locked: false }, { key: "b2", title: "Điều 2. Chuyển, hoãn, hoàn", text: "Theo chính sách chuyển/hoãn/hoàn đã công bố tại thời điểm mua.", locked: true }];
const IMPL_CLAUSES = [...B2B_CLAUSES, { key: "c7_milestones", title: "Điều 7. Mốc nghiệm thu triển khai", text: "Thanh toán đợt sau gắn với biên bản nghiệm thu đợt trước.", locked: false }];
const template_versions: Row[] = [
  tplv(TPLV.b2b3, TPL.b2b, 3, "retired", B2B_VARS, B2B_CLAUSES.slice(0, 5), "2026-06-01", "Bản trước, thiếu điều hiệu lực", "huong", "trung", vn("2026-06-01")),
  tplv(TPLV.b2b4, TPL.b2b, 4, "approved", B2B_VARS, B2B_CLAUSES, "2026-10-15", "Thêm điều hiệu lực tách khỏi ký đủ", "huong", "trung", vn("2026-10-15")),
  tplv(TPLV.b2c3, TPL.b2c, 3, "approved", B2C_VARS, B2C_CLAUSES, "2026-09-01", "Cập nhật chính sách chuyển/hoãn", "huong", "trung", vn("2026-09-01")),
  tplv(TPLV.impl1, TPL.impl, 1, "approved", B2B_VARS, IMPL_CLAUSES.slice(0, 6), "2026-08-01", "Bản đầu", "huong", "trung", vn("2026-08-01")),
  tplv(TPLV.impl2, TPL.impl, 2, "draft", B2B_VARS, IMPL_CLAUSES, null, "Đang sửa: thêm mốc nghiệm thu triển khai", "huong", null, vn("2026-11-19")),
  tplv(TPLV.amend2, TPL.amend, 2, "approved", AMEND_VARS, AMEND_CLAUSES, "2026-10-01", "Phụ lục điều chỉnh khối lượng", "huong", "trung", vn("2026-10-01"))
];
const contract_templates: Row[] = [
  { id: TPL.b2b, tenant_id: T, code: "TPL-B2B-COACH", name: "B2B Coaching", deal_type: "b2b_coaching", party_kind: "organization", language: "vi", current_version_id: TPLV.b2b4, status: "active", owner_member_id: M("huong") },
  { id: TPL.b2c, tenant_id: T, code: "TPL-B2C-COURSE", name: "Đào tạo B2C", deal_type: "b2c_course", party_kind: "individual", language: "vi", current_version_id: TPLV.b2c3, status: "active", owner_member_id: M("huong") },
  { id: TPL.impl, tenant_id: T, code: "TPL-AI-IMPL", name: "Triển khai AI", deal_type: "ai_implementation", party_kind: "organization", language: "vi", current_version_id: TPLV.impl1, status: "active", owner_member_id: M("huong") },
  { id: TPL.amend, tenant_id: T, code: "TPL-AMEND-SCOPE", name: "Phụ lục phạm vi", deal_type: "amendment", party_kind: "organization", language: "vi", current_version_id: TPLV.amend2, status: "active", owner_member_id: M("huong") }
];

const SELLER = { role: "seller", legal_name: "TAKI Demo (pháp nhân bán minh hoạ)", tax_code: null, address: "Địa chỉ minh hoạ", representative: "Phạm Đức Trung", representative_title: "Giám đốc điều hành", authority_verified: true };
function b2bContent(o: { order: string; buyer: string; rep: string; repTitle: string; repVerified: boolean; scope: string; start: string; acceptance: string; schedule: { seq: number; label: string; due_date: string | null; amount: string }[]; total: string }) {
  const variables = { "buyer.legal_name": o.buyer, "buyer.representative": o.rep, "buyer.representative_title": o.repTitle, "seller.legal_name": SELLER.legal_name, "seller.representative": SELLER.representative, "order.code": o.order, "scope.description": o.scope, "delivery.start_date": o.start, "acceptance.contact": o.acceptance, "buyer.tax_code": null };
  return {
    template_version_id: TPLV.b2b4,
    parties: [SELLER, { role: "buyer", legal_name: o.buyer, tax_code: null, address: "Địa chỉ minh hoạ", representative: o.rep, representative_title: o.repTitle, authority_verified: o.repVerified }],
    variables,
    clauses: B2B_CLAUSES,
    obligations: [{ key: "kickoff", title: "Khởi động", due_date: o.start, owner: "Vận hành" }, { key: "accept_1", title: "Nghiệm thu đợt 1", due_date: null, owner: "Khách hàng" }],
    schedule: o.schedule,
    total: o.total,
    currency: "VND"
  };
}

const contracts: Row[] = [];
const contract_orders: Row[] = [];
const contract_versions: Row[] = [];
const documents: Row[] = [];
function contract(id: string, code: string, kind: "contract" | "amendment", parent: string | null, cus: string, order: string, title: string, owner: string, legalStatus: string, current: string, signed: string | null, eff: { status: string; from: string | null; rule: Record<string, unknown> }, created: string) {
  contracts.push({ id, tenant_id: T, legal_entity_id: LE.taki, code, kind, parent_contract_id: parent, customer_id: cus, currency: "VND", title, owner_member_id: M(owner), template_id: kind === "contract" ? TPL.b2b : TPL.amend, current_version_id: current, signed_version_id: signed, legal_status: legalStatus, effective_status: eff.status, effective_from: eff.from, effective_rule: eff.rule, effective_set_by: eff.status === "effective" ? M("huong") : null, effective_set_at: eff.from ? vn(eff.from, "08:00") : null, dataset: D_A, is_demo: true, search_text: fold(`${code} ${title}`), created_at: created, updated_at: created, version: 1 });
  contract_orders.push({ tenant_id: T, contract_id: id, order_id: order });
}
function cversion(id: string, contractId: string, version: number, status: string, content: Record<string, unknown>, at: string, opts: { approvedAt?: string; approvalId?: string | null; supersededBy?: string | null; summary?: string; tplv?: string } = {}) {
  const hash = contentHash(content);
  const docId = `doc_${id}`;
  const docHash = contentHash({ render: hash, format: "pdf-demo" });
  documents.push({ id: docId, tenant_id: T, legal_entity_id: LE.taki, kind: "contract_render", object_type: "contract_version", object_id: id, file_name: `${id}.pdf`, mime: "application/pdf", size_bytes: 48_000 + version * 1000, sha256: docHash, storage_key: `generated:contract_version:${id}`, scan_status: "clean", quarantined: false, legal_hold: false, retention_policy: null, is_simulated: true, uploaded_by: null, created_at: at, deleted_at: null });
  const approved = ["approved", "signing", "signed", "superseded"].includes(status) && opts.approvedAt;
  contract_versions.push({ id, tenant_id: T, contract_id: contractId, version, status, template_version_id: opts.tplv ?? TPLV.b2b4, content, content_hash: hash, document_id: docId, document_hash: docHash, ai_draft: false, ai_sources: null, edit_version: 1, change_summary: opts.summary ?? null, created_by: M("minhanh"), created_at: at, submitted_at: status === "draft" ? null : at, approved_at: approved ? opts.approvedAt : null, approved_hash: approved ? hash : null, approval_id: opts.approvalId ?? null, superseded_by: opts.supersededBy ?? null });
  return { hash, docHash };
}

// HD-201 Minh An: v1, v2 đã thay thế; v3 ký đủ 12/11, hiệu lực 15/11
const s201 = [{ seq: 1, label: "Đợt 1", due_date: "2026-11-20", amount: "60000000" }, { seq: 2, label: "Đợt 2", due_date: "2026-11-30", amount: "30000000" }, { seq: 3, label: "Đợt 3", due_date: "2026-12-20", amount: "30000000" }];
const c201 = (start: string, acceptance: string) => b2bContent({ order: "DH-201", buyer: "Công ty Minh An (minh hoạ)", rep: "Phạm Văn An", repTitle: "Giám đốc", repVerified: true, scope: "Coaching AI theo giai đoạn cho đội quản lý (5 người, 8 buổi)", start, acceptance, schedule: s201, total: "120000000" });
contract(CTR.hd201, "HD-201", "contract", null, CUS.minhan, ORD.dh201, "Hợp đồng coaching AI - Công ty Minh An", "minhanh", "signed", CV.hd201v3, CV.hd201v3, { status: "effective", from: "2026-11-15", rule: { kind: "date", text: "Hiệu lực từ 15/11/2026 theo Điều 6" } }, vn("2026-11-06", "11:00"));
cversion(CV.hd201v1, CTR.hd201, 1, "superseded", c201("2026-11-20", "Chưa xác định"), vn("2026-11-06", "11:00"), { supersededBy: CV.hd201v2 });
cversion(CV.hd201v2, CTR.hd201, 2, "superseded", c201("2026-11-25", "Chưa xác định"), vn("2026-11-08", "09:00"), { approvedAt: vn("2026-11-09", "10:00"), supersededBy: CV.hd201v3, summary: "Lùi khởi động sang 25/11" });
const h201 = cversion(CV.hd201v3, CTR.hd201, 3, "signed", c201("2026-11-25", "Lê Thu Trang (Trưởng phòng Nhân sự Minh An)"), vn("2026-11-10", "14:00"), { approvedAt: vn("2026-11-11", "09:00"), approvalId: "apr_295", summary: "Bổ sung đầu mối nghiệm thu" });
// PL-201-01: giảm phạm vi 6 triệu, ký đủ 21/11
contract(CTR.pl201, "PL-201-01", "amendment", CTR.hd201, CUS.minhan, ORD.dh201, "Phụ lục giảm phạm vi - HD-201", "minhanh", "signed", CV.pl201v1, CV.pl201v1, { status: "effective", from: "2026-11-21", rule: { kind: "on_signed", text: "Hiệu lực khi ký đủ" } }, vn("2026-11-20", "14:00"));
const plContent = { template_version_id: TPLV.amend2, parties: [SELLER, { role: "buyer", legal_name: "Công ty Minh An (minh hoạ)", representative: "Phạm Văn An", representative_title: "Giám đốc", authority_verified: true }], variables: { "parent.code": "HD-201", "change.description": "Bớt 1 gói hỗ trợ triển khai", "change.delta": "-6.000.000 đ", "buyer.representative": "Phạm Văn An" }, clauses: AMEND_CLAUSES, obligations: [{ key: "schedule_update", title: "Cập nhật lịch thu đợt 3 còn 24 triệu", due_date: "2026-11-21", owner: "Tài chính" }], schedule: [], total: "-6000000", currency: "VND" };
const hPl = cversion(CV.pl201v1, CTR.pl201, 1, "signed", plContent, vn("2026-11-20", "14:00"), { approvedAt: vn("2026-11-20", "16:00"), approvalId: "apr_300", tplv: TPLV.amend2 });
// HD-202 Bình Minh: v1 → v2 (lịch bàn giao, đợt 2, đầu mối nghiệm thu); v2 đang ký
const s202v1 = [{ seq: 1, label: "Đợt 1", due_date: "2026-11-15", amount: "40000000" }, { seq: 2, label: "Đợt 2", due_date: "2026-11-30", amount: "40000000" }];
const s202v2 = [{ seq: 1, label: "Đợt 1", due_date: "2026-11-15", amount: "40000000" }, { seq: 2, label: "Đợt 2", due_date: "2026-12-05", amount: "40000000" }];
contract(CTR.hd202, "HD-202", "contract", null, CUS.binhminh, ORD.dh202, "Hợp đồng coaching AI - Công ty Bình Minh", "minhanh", "signing", CV.hd202v2, null, { status: "not_effective", from: null, rule: { kind: "on_signed_and_first_payment", text: "Hiệu lực khi ký đủ và nhận đợt 1" } }, vn("2026-11-09", "11:00"));
cversion(CV.hd202v1, CTR.hd202, 1, "superseded", b2bContent({ order: "DH-202", buyer: "Công ty Bình Minh (minh hoạ)", rep: "Lê Hoàng Bình", repTitle: "Giám đốc", repVerified: true, scope: "Coaching AI theo giai đoạn", start: "2026-12-01", acceptance: "Chưa xác định", schedule: s202v1, total: "80000000" }), vn("2026-11-09", "11:00"), { approvedAt: vn("2026-11-12", "10:00"), supersededBy: CV.hd202v2 });
const h202 = cversion(CV.hd202v2, CTR.hd202, 2, "signing", b2bContent({ order: "DH-202", buyer: "Công ty Bình Minh (minh hoạ)", rep: "Lê Hoàng Bình", repTitle: "Giám đốc", repVerified: true, scope: "Coaching AI theo giai đoạn", start: "2026-12-05", acceptance: "Người được uỷ quyền", schedule: s202v2, total: "80000000" }), vn("2026-11-20", "15:00"), { approvedAt: vn("2026-11-21", "09:30"), approvalId: "apr_299", summary: "Lịch bàn giao 01/12 → 05/12; đợt 2 30/11 → 05/12; đầu mối nghiệm thu: người được uỷ quyền" });
// HD-203 An Phát: ký đủ, hiệu lực
contract(CTR.hd203, "HD-203", "contract", null, CUS.anphat, ORD.dh203, "Hợp đồng workshop AI - Công ty An Phát", "tuan", "signed", CV.hd203v1, CV.hd203v1, { status: "effective", from: "2026-11-12", rule: { kind: "on_signed", text: "Hiệu lực khi ký đủ" } }, vn("2026-11-10", "11:00"));
const h203 = cversion(CV.hd203v1, CTR.hd203, 1, "signed", b2bContent({ order: "DH-203", buyer: "Công ty An Phát (minh hoạ)", rep: "Trần Minh Phát", repTitle: "Giám đốc", repVerified: true, scope: "2 buổi workshop AI nội bộ", start: "2026-11-26", acceptance: "Trần Minh Phát", schedule: [{ seq: 1, label: "Đợt 1", due_date: "2026-11-20", amount: "40000000" }], total: "40000000" }), vn("2026-11-10", "11:00"), { approvedAt: vn("2026-11-11", "15:00"), approvalId: "apr_296" });
// HD-204 Đại Việt: v1 chờ pháp chế duyệt (thẩm quyền người ký bên mua chưa xác minh)
contract(CTR.hd204, "HD-204", "contract", null, CUS.daiviet, ORD.dh204, "Hợp đồng coaching gói nhỏ - Công ty Đại Việt", "tuan", "pending_approval", CV.hd204v1, null, { status: "not_effective", from: null, rule: { kind: "on_signed", text: "Hiệu lực khi ký đủ" } }, vn("2026-11-22", "10:00"));
cversion(CV.hd204v1, CTR.hd204, 1, "pending_approval", b2bContent({ order: "DH-204", buyer: "Công ty Đại Việt (minh hoạ)", rep: "Ngô Văn Việt", repTitle: "Phó giám đốc", repVerified: false, scope: "Coaching AI gói nhỏ (2 người, 4 buổi)", start: "2026-12-01", acceptance: "Ngô Văn Việt", schedule: [{ seq: 1, label: "Đợt 1", due_date: "2026-11-10", amount: "20000000" }], total: "20000000" }), vn("2026-11-22", "10:00"), { approvalId: AP.ap302 });
for (const v of contract_versions) if (v.id === CV.hd204v1) v.created_by = M("tuan");
for (const v of contract_versions) if (String(v.id).startsWith("cv_203")) v.created_by = M("tuan");

const signature_envelopes: Row[] = [];
const envelope_signers: Row[] = [];
const signature_evidence: Row[] = [];
const signature_events: Row[] = [];
function envelope(id: string, cv: string, h: { hash: string; docHash: string }, status: string, sent: string, completed: string | null, deadline: string, signers: { role: "seller" | "buyer"; name: string; title: string; signedAt: string | null; contact?: string; member?: string }[]) {
  signature_envelopes.push({ id, tenant_id: T, contract_version_id: cv, content_hash: h.hash, document_hash: h.docHash, provider: "esign_sandbox", provider_request_key: `envk_${id}`, external_id: `SBX-ENV-${id.slice(4).toUpperCase()}`, method: "e_signature", status, sequential: true, deadline, sent_at: sent, completed_at: completed, voided_at: null, void_reason: null, last_checked_at: completed ?? vn("2026-11-23", "08:00"), created_by: M("huong"), created_at: sent, version: 1 });
  signers.forEach((s, i) => envelope_signers.push({ id: `${id}_s${i + 1}`, tenant_id: T, envelope_id: id, seq: i + 1, party_role: s.role, required: true, name: s.name, title: s.title, email_masked: s.role === "seller" ? "trung@taki.demo" : "•••@khach.demo", contact_id: s.contact ?? null, member_id: s.member ?? null, authority_verified: true, authority_ref: s.role === "seller" ? "Quyết định bổ nhiệm (minh hoạ)" : "Hồ sơ thẩm quyền (minh hoạ)", verified_by: M("huong"), status: s.signedAt ? "signed" : "sent", signed_at: s.signedAt, decline_reason: null }));
  if (completed) {
    signature_evidence.push({ id: `sev_${id}`, tenant_id: T, envelope_id: id, provider_id: `SBX-EVD-${id.slice(4).toUpperCase()}`, document_hash: h.docHash, expected_hash: h.docHash, document_id: `doc_signed_${id}`, verification_status: "valid", evidence_ref: "Bằng chứng hoàn tất (mô phỏng)", timestamps: Object.fromEntries(signers.map((s) => [s.role, s.signedAt])), checked_by: M("huong"), verified_at: completed, created_at: completed });
    documents.push({ id: `doc_signed_${id}`, tenant_id: T, legal_entity_id: LE.taki, kind: "signed_file", object_type: "signature_envelope", object_id: id, file_name: `${id}_signed.pdf`, mime: "application/pdf", size_bytes: 61_000, sha256: h.docHash, storage_key: `generated:signed:${id}`, scan_status: "clean", quarantined: false, legal_hold: true, retention_policy: "Theo cấu hình chủ quy trình", is_simulated: true, uploaded_by: null, created_at: completed, deleted_at: null });
  }
  signers.forEach((s, i) => { if (s.signedAt) signature_events.push({ id: `sevt_${id}_${i + 1}`, tenant_id: T, envelope_id: id, provider: "esign_sandbox", event_id: `sbx_evt_${id}_${i + 1}`, event_type: "signer.signed", payload_redacted: { envelope: `SBX-ENV-${id.slice(4).toUpperCase()}`, signer_seq: i + 1 }, outcome: "applied", note: null, received_at: s.signedAt }); });
  if (completed) signature_events.push({ id: `sevt_${id}_done`, tenant_id: T, envelope_id: id, provider: "esign_sandbox", event_id: `sbx_evt_${id}_completed`, event_type: "envelope.completed", payload_redacted: { envelope: `SBX-ENV-${id.slice(4).toUpperCase()}` }, outcome: "applied", note: "Đối chiếu đủ người ký và hash tài liệu", received_at: completed });
}
envelope(ENV.e201, CV.hd201v3, h201, "completed", vn("2026-11-11", "10:00"), vn("2026-11-12", "16:20"), vn("2026-11-15", "17:00"), [{ role: "seller", name: "Phạm Đức Trung", title: "Giám đốc điều hành", signedAt: vn("2026-11-11", "11:05"), member: M("trung") }, { role: "buyer", name: "Phạm Văn An", title: "Giám đốc", signedAt: vn("2026-11-12", "16:20"), contact: CON.minhanAn }]);
envelope(ENV.epl201, CV.pl201v1, hPl, "completed", vn("2026-11-20", "16:30"), vn("2026-11-21", "08:45"), vn("2026-11-24", "17:00"), [{ role: "seller", name: "Phạm Đức Trung", title: "Giám đốc điều hành", signedAt: vn("2026-11-20", "17:00"), member: M("trung") }, { role: "buyer", name: "Phạm Văn An", title: "Giám đốc", signedAt: vn("2026-11-21", "08:45"), contact: CON.minhanAn }]);
envelope(ENV.e202, CV.hd202v2, h202, "partially_signed", vn("2026-11-21", "10:00"), null, vn("2026-11-25", "17:00"), [{ role: "seller", name: "Phạm Đức Trung", title: "Giám đốc điều hành", signedAt: vn("2026-11-22", "10:14"), member: M("trung") }, { role: "buyer", name: "Lê Hoàng Bình", title: "Giám đốc", signedAt: null, contact: CON.binhminhBinh }]);
envelope(ENV.e203, CV.hd203v1, h203, "completed", vn("2026-11-11", "16:00"), vn("2026-11-12", "11:30"), vn("2026-11-14", "17:00"), [{ role: "seller", name: "Phạm Đức Trung", title: "Giám đốc điều hành", signedAt: vn("2026-11-11", "16:30"), member: M("trung") }, { role: "buyer", name: "Trần Minh Phát", title: "Giám đốc", signedAt: vn("2026-11-12", "11:30"), contact: CON.anphatPhat }]);

const contract_obligations: Row[] = [
  { id: "obl_201_pl", contract_id: CTR.hd201, contract_version_id: CV.hd201v3, key: "pl_201_01", title: "PL-201-01: giảm phạm vi 6 triệu", due_date: "2026-11-21", owner_label: "Pháp chế", owner_member_id: M("huong"), status: "done", evidence_ref: "PL-201-01 ký đủ 21/11" },
  { id: "obl_201_kick", contract_id: CTR.hd201, contract_version_id: CV.hd201v3, key: "kickoff", title: "Khởi động", due_date: "2026-11-25", owner_label: "Vận hành", owner_member_id: M("my"), status: "preparing", evidence_ref: null },
  { id: "obl_201_acc1", contract_id: CTR.hd201, contract_version_id: CV.hd201v3, key: "accept_1", title: "Nghiệm thu đợt 1", due_date: "2026-12-10", owner_label: "Khách hàng", owner_member_id: null, status: "not_due", evidence_ref: null },
  { id: "obl_201_final", contract_id: CTR.hd201, contract_version_id: CV.hd201v3, key: "final_payment", title: "Thanh toán cuối", due_date: "2026-12-20", owner_label: "Tài chính", owner_member_id: M("thuha"), status: "not_due", evidence_ref: null },
  { id: "obl_202_kick", contract_id: CTR.hd202, contract_version_id: CV.hd202v2, key: "kickoff", title: "Khởi động", due_date: "2026-12-05", owner_label: "Vận hành", owner_member_id: M("my"), status: "not_due", evidence_ref: null },
  { id: "obl_203_ws", contract_id: CTR.hd203, contract_version_id: CV.hd203v1, key: "workshop", title: "Tổ chức 2 buổi workshop", due_date: "2026-11-26", owner_label: "Vận hành", owner_member_id: M("my"), status: "preparing", evidence_ref: null }
].map((x) => ({ ...x, tenant_id: T, created_at: vn("2026-11-12") }));

// ---------------------------------------------------------------- Tài khoản nhận, yêu cầu thu

const receiving_accounts: Row[] = [
  { id: ACC.bank, tenant_id: T, legal_entity_id: LE.taki, code: "BANK-DEMO", purpose: "Thu tiền khách hàng B2B", currency: "VND", current_version_id: ACC.bankV1, status: "active" },
  { id: ACC.edu, tenant_id: T, legal_entity_id: LE.edu, code: "BANK-DEMO-EDU", purpose: "Thu học phí (qua cổng thu)", currency: "VND", current_version_id: ACC.eduV1, status: "active" }
];
const receiving_account_versions: Row[] = [
  { id: ACC.bankV1, tenant_id: T, account_id: ACC.bank, version: 1, bank_name: "Ngân hàng DEMO", account_name: "TAKI DEMO", account_no_masked: "DEMO •••• 0000", secret_ref: "vault://demo/bank-demo-v1", is_simulated: true, status: "active", proposed_by: M("thuha"), proposed_at: vn("2026-10-01"), verification: { method: "Gọi lại số đã đăng ký + thư xác nhận ngân hàng (minh hoạ)", note: "Kênh độc lập với người đề nghị" }, verified_by: M("lananh"), verified_at: vn("2026-10-02"), approved_by: M("trung"), approval_id: "apr_250", activated_at: vn("2026-10-03"), reason: "Tài khoản thu ban đầu" },
  { id: ACC.bankV2, tenant_id: T, account_id: ACC.bank, version: 2, bank_name: "Ngân hàng DEMO 2", account_name: "TAKI DEMO", account_no_masked: "DEMO •••• 1111", secret_ref: "vault://demo/bank-demo-v2", is_simulated: true, status: "proposed", proposed_by: M("thuha"), proposed_at: vn("2026-11-22", "15:00"), verification: null, verified_by: null, verified_at: null, approved_by: null, approval_id: AP.ap304, activated_at: null, reason: "Chuyển tài khoản thu sang ngân hàng mới (minh hoạ)" },
  { id: ACC.eduV1, tenant_id: T, account_id: ACC.edu, version: 1, bank_name: "Ngân hàng DEMO", account_name: "TAKI DEMO DAO TAO", account_no_masked: "DEMO •••• 2222", secret_ref: "vault://demo/bank-demo-edu-v1", is_simulated: true, status: "active", proposed_by: M("thuha"), proposed_at: vn("2026-10-01"), verification: { method: "Thư xác nhận ngân hàng (minh hoạ)" }, verified_by: M("lananh"), verified_at: vn("2026-10-02"), approved_by: M("trung"), approval_id: "apr_251", activated_at: vn("2026-10-03"), reason: "Tài khoản nhận payout cổng thu" }
];

const pr = (id: string, code: string, order: string, inst: string[], amount: string, ref: string, status: string, created: string, expires: string, by = "thuha", dataset = D_A, le: string = LE.taki, acc: string = ACC.bankV1): Row => ({ id, tenant_id: T, legal_entity_id: le, code, order_id: order, installment_ids: inst, amount, currency: "VND", receiving_account_version_id: acc, reference: ref, expires_at: expires, status, channels: ["portal", "email"], supersedes_id: null, revoke_reason: null, revoked_at: null, revoked_by: null, dataset, created_by: M(by), created_at: created, version: 1 });
const payment_requests: Row[] = [
  pr(PR.p201_01, "PR-201-01", ORD.dh201, ["inst_201_v1_1"], "60000000", "DEMO DH201 DOT1", "fulfilled", vn("2026-11-12", "17:00"), vn("2026-11-20", "23:59")),
  pr(PR.p201_02, "PR-201-02", ORD.dh201, ["inst_201_v2_2"], "6000000", "DEMO DH201 DOT2", "active", vn("2026-11-21", "11:00"), vn("2026-11-30", "23:59")),
  pr(PR.p202_01, "PR-202-01", ORD.dh202, ["inst_202_v2_1", "inst_202_v2_2"], "20000000", "DEMO DH202 DOT1", "active", vn("2026-11-21", "11:30"), vn("2026-11-30", "23:59")),
  pr(PR.p203_01, "PR-203-01", ORD.dh203, ["inst_203_v1_1"], "40000000", "DEMO DH203 DOT1", "fulfilled", vn("2026-11-12", "12:00"), vn("2026-11-20", "23:59")),
  pr(PR.p204_01, "PR-204-01", ORD.dh204, ["inst_204_v1_1"], "20000000", "DEMO DH204 DOT1", "active", vn("2026-11-04", "09:00"), vn("2026-11-30", "23:59")),
  pr("pr_205_01", "PR-205-01", ORD.dh205, ["inst_205_v1_1"], "10000000", "DEMO DH205", "fulfilled", vn("2026-11-18", "09:40"), vn("2026-11-25", "23:59"), "hoa", SC, LE.edu, ACC.eduV1)
];

// ---------------------------------------------------------------- Giao dịch nguồn, khoản thu, phân bổ, hoàn

const BANK = { provider: "bank_demo", acct: "BANK-DEMO-TAKI" };
const ptx = (id: string, ext: string, amount: string, date: string, time: string, desc: string, ref: string | null, extra: Partial<Row> = {}): Row => ({ id, tenant_id: T, legal_entity_id: LE.taki, provider: BANK.provider, merchant_account: BANK.acct, external_transaction_id: ext, id_kind: "provider", kind: "payment", direction: "in", amount, currency: "VND", fee: "0", txn_date: date, booked_at: vn(date, time), description: desc, reference: ref, counterparty_masked: "•••• khách hàng", provider_state: "succeeded", provider_state_at: vn(date, time), import_batch_id: null, payout_id: null, dataset: D_A, created_at: vn(date, time), ...extra });
const provider_transactions: Row[] = [
  ptx(PTX.tx001, "BNK-20261118-0001", "60000000", "2026-11-18", "10:12", "DEMO DH201 DOT1 MINH AN", "DEMO DH201 DOT1", { import_batch_id: "imp_batch05" }),
  ptx(PTX.tx002, "BNK-20261120-0007", "30000000", "2026-11-20", "14:03", "DEMO DH201 DOT2 MINH AN", "DEMO DH201 DOT2", { import_batch_id: "imp_batch06" }),
  ptx(PTX.tx003, "BNK-20261114-0003", "20000000", "2026-11-14", "09:41", "DEMO DH202 DOT1 BINH MINH", "DEMO DH202 DOT1", { import_batch_id: "imp_batch05" }),
  ptx(PTX.tx004, "BNK-20261119-0011", "40000000", "2026-11-19", "16:20", "DEMO DH203 AN PHAT", "DEMO DH203 DOT1", { import_batch_id: "imp_batch05" }),
  ptx(PTX.tx005, "BNK-20261122-0004", "5000000", "2026-11-22", "11:05", "CK THANH TOAN", null, { import_batch_id: "imp_batch06" }),
  ptx("ptx_rf201", "BNK-RF-20261121-0001", "6000000", "2026-11-21", "10:05", "HOAN TIEN RF-201", "RF-201", { kind: "refund", direction: "out" }),
  // Tình huống GATE-001 (pháp nhân Đào tạo): khách trả 10, phí cổng 0,2, ngân hàng nhận 9,8
  { ...ptx(PTX.gate001, "GATE-001", "10000000", "2026-11-18", "09:50", "Thanh toán học phí DH-205 qua cổng thu (mô phỏng)", "DEMO DH205"), legal_entity_id: LE.edu, provider: "gateway_demo", merchant_account: "GATE-DEMO-EDU", fee: "200000", dataset: SC, payout_id: "pay_settle001" },
  { ...ptx(PTX.settle001, "BNK-EDU-20261120-0001", "9800000", "2026-11-20", "08:30", "PAYOUT SETTLE-001 CONG THU DEMO", "SETTLE-001"), legal_entity_id: LE.edu, merchant_account: "BANK-DEMO-EDU", kind: "payout", dataset: SC }
];
const transaction_evidence: Row[] = [
  { id: "tev_tx001_stmt", provider_transaction_id: PTX.tx001, receipt_id: RCPT.tx001, source_kind: "statement", source_ref: "BATCH-05#3", trusted: true, note: "Dòng sao kê ngân hàng", received_at: vn("2026-11-18", "17:00") },
  { id: "tev_tx002_hook", provider_transaction_id: PTX.tx002, receipt_id: RCPT.tx002, source_kind: "webhook", source_ref: "bank_demo:evt_tx002", trusted: true, note: "Webhook ngân hàng (mô phỏng) đã xác thực chữ ký", received_at: vn("2026-11-20", "14:04") },
  { id: "tev_tx002_stmt", provider_transaction_id: PTX.tx002, receipt_id: RCPT.tx002, source_kind: "statement", source_ref: "BATCH-06#7", trusted: true, note: "Cùng giao dịch trên sao kê: liên kết bằng mã giao dịch nguồn, không tạo khoản thu thứ hai", received_at: vn("2026-11-21", "17:00") },
  { id: "tev_tx003_stmt", provider_transaction_id: PTX.tx003, receipt_id: RCPT.tx003, source_kind: "statement", source_ref: "BATCH-05#1", trusted: true, note: null, received_at: vn("2026-11-18", "17:00") },
  { id: "tev_tx004_stmt", provider_transaction_id: PTX.tx004, receipt_id: RCPT.tx004, source_kind: "statement", source_ref: "BATCH-05#5", trusted: true, note: null, received_at: vn("2026-11-19", "17:00") },
  { id: "tev_tx005_stmt", provider_transaction_id: PTX.tx005, receipt_id: RCPT.tx005, source_kind: "statement", source_ref: "BATCH-06#9", trusted: true, note: "Thiếu mã đơn trong nội dung chuyển khoản", received_at: vn("2026-11-22", "17:00") },
  { id: "tev_tx006_shot", provider_transaction_id: null, receipt_id: RCPT.tx006, source_kind: "customer_screenshot", source_ref: "pn_tx006", trusted: false, note: "Ảnh do khách cung cấp: KHÔNG phải xác nhận ngân hàng", received_at: vn("2026-11-22", "16:40") },
  { id: "tev_gate001_hook", provider_transaction_id: PTX.gate001, receipt_id: RCPT.tx205, source_kind: "webhook", source_ref: "gateway_demo:evt_gate001", trusted: true, note: "Webhook cổng thu (mô phỏng)", received_at: vn("2026-11-18", "09:51") },
  { id: "tev_settle001_stmt", provider_transaction_id: PTX.settle001, receipt_id: null, source_kind: "statement", source_ref: "BANK-EDU#1", trusted: true, note: "Tiền về ngân hàng từ payout", received_at: vn("2026-11-20", "17:00") }
].map((e) => ({ ...e, tenant_id: T }));

const rc = (id: string, code: string, ptxId: string | null, amount: string, date: string, status: string, source: string, cus: string | null, hint: string | null, confirmedAt: string | null, extra: Partial<Row> = {}): Row => ({ id, tenant_id: T, legal_entity_id: LE.taki, code, provider_transaction_id: ptxId, customer_id: cus, order_hint_id: hint, receiving_account_version_id: ACC.bankV1, amount, currency: "VND", txn_date: date, status, source_kind: source, gateway_fee: "0", confirmed_at: confirmedAt, confirmed_by: confirmedAt ? M("thuha") : null, reversal_reason: null, reversed_at: null, reversed_by: null, notes: null, dataset: D_A, created_by: M("thuha"), created_at: confirmedAt ?? vn(date, "17:00"), version: 1, ...extra });
const receipts: Row[] = [
  rc(RCPT.tx001, "TX-001", PTX.tx001, "60000000", "2026-11-18", "confirmed", "bank_statement", CUS.minhan, ORD.dh201, vn("2026-11-18", "17:10")),
  rc(RCPT.tx002, "TX-002", PTX.tx002, "30000000", "2026-11-20", "confirmed", "bank_statement", CUS.minhan, ORD.dh201, vn("2026-11-20", "14:10")),
  rc(RCPT.tx003, "TX-003", PTX.tx003, "20000000", "2026-11-14", "confirmed", "bank_statement", CUS.binhminh, ORD.dh202, vn("2026-11-14", "17:10")),
  rc(RCPT.tx004, "TX-004", PTX.tx004, "40000000", "2026-11-19", "confirmed", "bank_statement", CUS.anphat, ORD.dh203, vn("2026-11-19", "17:10")),
  rc(RCPT.tx005, "TX-005", PTX.tx005, "5000000", "2026-11-22", "confirmed", "bank_statement", null, null, vn("2026-11-22", "17:10"), { notes: "Chưa rõ khách: nội dung chuyển khoản không có mã đơn" }),
  rc(RCPT.tx006, "TX-006", null, "2000000", "2026-11-22", "pending_verification", "customer_notice", CUS.daiviet, ORD.dh204, null, { notes: "Khách báo đã chuyển qua cổng khách; chưa có giao dịch ngân hàng tương ứng", created_by: null }),
  { ...rc(RCPT.tx205, "TX-GATE-001", PTX.gate001, "10000000", "2026-11-18", "confirmed", "gateway", CUS.hocvien, ORD.dh205, vn("2026-11-18", "09:55")), legal_entity_id: LE.edu, receiving_account_version_id: ACC.eduV1, gateway_fee: "200000", dataset: SC }
];

const al = (id: string, code: string, receipt: string, order: string, inst: string, amount: string, type: string, date: string, extra: Partial<Row> = {}): Row => ({ id, tenant_id: T, legal_entity_id: LE.taki, code, receipt_id: receipt, order_id: order, installment_id: inst, amount, currency: "VND", entry_type: type, status: "posted", reversal_of_id: null, refund_request_id: null, transfer_group_id: null, reason: null, effective_date: date, proposed_by: M("thuha"), posted_by: M("thuha"), approval_id: null, dataset: D_A, created_at: vn(date, "17:15"), posted_at: vn(date, "17:15"), ...extra });
const allocations: Row[] = [
  al("alc_001", "AL-001", RCPT.tx001, ORD.dh201, "inst_201_v1_1", "60000000", "allocate", "2026-11-18", { reason: "Khớp mã tham chiếu DEMO DH201 DOT1" }),
  al("alc_002", "AL-002", RCPT.tx002, ORD.dh201, "inst_201_v1_2", "30000000", "allocate", "2026-11-20", { reason: "Khớp mã tham chiếu DEMO DH201 DOT2" }),
  al("alc_003", "AL-003", RCPT.tx002, ORD.dh201, "inst_201_v2_2", "6000000", "refund", "2026-11-21", { refund_request_id: RF.rf201, reason: "Hoàn RF-201 (giảm phạm vi PL-201-01)", proposed_by: M("thuha"), posted_by: M("thuha"), created_at: vn("2026-11-21", "10:05"), posted_at: vn("2026-11-21", "10:05") }),
  al("alc_004", "AL-004", RCPT.tx003, ORD.dh202, "inst_202_v1_1", "20000000", "allocate", "2026-11-14", { reason: "Khớp mã tham chiếu DEMO DH202 DOT1" }),
  al("alc_005", "AL-005", RCPT.tx004, ORD.dh203, "inst_203_v1_1", "40000000", "allocate", "2026-11-19", { reason: "Khớp mã tham chiếu DEMO DH203 DOT1" }),
  { ...al("alc_e001", "ALE-001", RCPT.tx205, ORD.dh205, "inst_205_v1_1", "10000000", "allocate", "2026-11-18", { reason: "Khoản khách trả 10 triệu (phí cổng theo hệ tài chính, không cộng nợ khách)" }), legal_entity_id: LE.edu, dataset: SC, proposed_by: M("thuha"), posted_by: M("thuha") }
];

const refund_requests: Row[] = [
  { id: RF.rf201, tenant_id: T, legal_entity_id: LE.taki, code: "RF-201", receipt_id: RCPT.tx002, order_id: ORD.dh201, amount: "6000000", currency: "VND", reason: "Hoàn phần giảm phạm vi theo PL-201-01", reduce_obligation: true, adjustment_id: ADJ.a201, beneficiary_ref: "ben_minhan_demo", beneficiary_masked: "Công ty Minh An · TK DEMO •••• 2010", beneficiary_verified: true, status: "succeeded", approval_id: "apr_297", idempotency_key: "seed-rf201", provider: "bank_demo", provider_request_key: "rfk_rf201", external_refund_id: "BNK-RF-20261121-0001", requested_by: M("minhanh"), approved_by: M("lananh"), executed_by: M("thuha"), executed_at: vn("2026-11-21", "10:00"), completed_at: vn("2026-11-21", "10:05"), failure_reason: null, last_checked_at: vn("2026-11-21", "10:05"), dataset: D_A, created_at: vn("2026-11-21", "08:30"), version: 4 },
  { id: RF.rf205, tenant_id: T, legal_entity_id: LE.edu, code: "RF-205", receipt_id: RCPT.tx205, order_id: ORD.dh205, amount: "2000000", currency: "VND", reason: "Học viên xin hoàn phần học liệu chưa dùng (tình huống minh hoạ)", reduce_obligation: false, adjustment_id: null, beneficiary_ref: "ben_hocvien_demo", beneficiary_masked: "Học viên K. · TK DEMO •••• 0205", beneficiary_verified: true, status: "pending_approval", approval_id: AP.ap303, idempotency_key: "seed-rf205", provider: "gateway_demo", provider_request_key: "rfk_rf205", external_refund_id: null, requested_by: M("hoa"), approved_by: null, executed_by: null, executed_at: null, completed_at: null, failure_reason: null, last_checked_at: null, dataset: SC, created_at: vn("2026-11-22", "14:00"), version: 1 }
];

const disputes: Row[] = [
  { id: DS.ds202, tenant_id: T, legal_entity_id: LE.taki, code: "DS-202", order_id: ORD.dh202, receipt_id: null, kind: "dispute", amount: "10000000", status: "reviewing", reason: "Khách cho rằng buổi khởi động lùi lịch nên chưa thanh toán phần còn lại đợt 1 (hạn 15/11)", evidence: [{ label: "Email khách 20/11 (tóm tắt)", ref: "mail_demo_202" }], due_date: "2026-11-30", owner_member_id: M("lananh"), pause_reminders: true, pause_fulfillment: false, resolution: null, created_by: M("minhanh"), created_at: vn("2026-11-20", "15:30"), resolved_at: null, dataset: D_A, version: 1 }
];

const payment_notices: Row[] = [
  { id: "pn_tx006", tenant_id: T, payment_request_id: PR.p204_01, order_id: ORD.dh204, portal_user_id: PORTAL.viet, amount_claimed: "2000000", note: "Đã chuyển khoản một phần, gửi kèm ảnh", evidence_document_id: "doc_tx006_shot", receipt_id: RCPT.tx006, created_at: vn("2026-11-22", "16:40") }
];
documents.push(
  { id: "doc_tx006_shot", tenant_id: T, legal_entity_id: LE.taki, kind: "transfer_screenshot", object_type: "receipt", object_id: RCPT.tx006, file_name: "anh-chuyen-khoan.jpg", mime: "image/jpeg", size_bytes: 182_000, sha256: contentHash("tx006-shot"), storage_key: "generated:screenshot:tx006", scan_status: "clean", quarantined: false, legal_hold: false, retention_policy: null, is_simulated: true, uploaded_by: null, created_at: vn("2026-11-22", "16:40"), deleted_at: null }
);

// ---------------------------------------------------------------- Nhập sao kê, payout, đối soát, ngoại lệ

const import_batches: Row[] = [
  { id: "imp_batch05", tenant_id: T, legal_entity_id: LE.taki, code: "BATCH-05", provider: "bank_demo", merchant_account: BANK.acct, file_name: "saoke_14_19_11_demo.csv", file_sha: contentHash("batch05"), status: "committed", rows_total: 3, rows_valid: 3, rows_duplicate: 0, rows_error: 0, rows_collision: 0, mapping: { date: "Ngày", amount: "Số tiền", description: "Nội dung", external_id: "Mã GD" }, uploaded_by: M("thuha"), committed_by: M("thuha"), committed_at: vn("2026-11-19", "17:00"), created_at: vn("2026-11-19", "16:50"), dataset: D_A },
  { id: "imp_batch06", tenant_id: T, legal_entity_id: LE.taki, code: "BATCH-06", provider: "bank_demo", merchant_account: BANK.acct, file_name: "saoke_20_22_11_demo.csv", file_sha: contentHash("batch06"), status: "committed", rows_total: 2, rows_valid: 1, rows_duplicate: 1, rows_error: 0, rows_collision: 0, mapping: { date: "Ngày", amount: "Số tiền", description: "Nội dung", external_id: "Mã GD" }, uploaded_by: M("thuha"), committed_by: M("thuha"), committed_at: vn("2026-11-22", "17:00"), created_at: vn("2026-11-22", "16:55"), dataset: D_A },
  { id: "imp_batch07", tenant_id: T, legal_entity_id: LE.taki, code: "BATCH-07", provider: "bank_demo", merchant_account: BANK.acct, file_name: "saoke_22_11_bo_sung_demo.csv", file_sha: contentHash("batch07"), status: "validated", rows_total: 3, rows_valid: 1, rows_duplicate: 1, rows_error: 0, rows_collision: 1, mapping: { date: "Ngày", amount: "Số tiền", description: "Nội dung", external_id: "Mã GD" }, uploaded_by: M("ngoc"), committed_by: null, committed_at: null, created_at: vn("2026-11-23", "08:15"), dataset: D_A }
];
const import_rows: Row[] = [
  { id: "imr_06_7", batch_id: "imp_batch06", line_no: 7, raw: { "Mã GD": "BNK-20261120-0007", "Số tiền": "30000000", "Nội dung": "DEMO DH201 DOT2 MINH AN" }, txn_date: "2026-11-20", amount: "30000000", description: "DEMO DH201 DOT2 MINH AN", external_id: "BNK-20261120-0007", fingerprint: null, status: "duplicate", error: "Giao dịch đã ghi qua webhook (liên kết bằng chứng, không tạo khoản thu mới)", provider_transaction_id: PTX.tx002 },
  { id: "imr_06_9", batch_id: "imp_batch06", line_no: 9, raw: { "Mã GD": "BNK-20261122-0004", "Số tiền": "5000000", "Nội dung": "CK THANH TOAN" }, txn_date: "2026-11-22", amount: "5000000", description: "CK THANH TOAN", external_id: "BNK-20261122-0004", fingerprint: null, status: "committed", error: null, provider_transaction_id: PTX.tx005 },
  { id: "imr_07_1", batch_id: "imp_batch07", line_no: 1, raw: { "Mã GD": "BNK-20261122-0004", "Số tiền": "5000000", "Nội dung": "CK THANH TOAN" }, txn_date: "2026-11-22", amount: "5000000", description: "CK THANH TOAN", external_id: "BNK-20261122-0004", fingerprint: null, status: "duplicate", error: "Đã có trong BATCH-06 (cùng mã giao dịch nguồn)", provider_transaction_id: PTX.tx005 },
  { id: "imr_07_2", batch_id: "imp_batch07", line_no: 2, raw: { "Mã GD": "", "Số tiền": "3000000", "Nội dung": "CK HOC PHI" }, txn_date: "2026-11-22", amount: "3000000", description: "CK HOC PHI", external_id: null, fingerprint: "fp:demo_batch07_2", status: "valid", error: null, provider_transaction_id: null },
  { id: "imr_07_3", batch_id: "imp_batch07", line_no: 3, raw: { "Mã GD": "", "Số tiền": "3000000", "Nội dung": "CK HOC PHI" }, txn_date: "2026-11-22", amount: "3000000", description: "CK HOC PHI", external_id: null, fingerprint: "fp:demo_batch07_3", status: "collision", error: "Cùng ngày, số tiền, nội dung với dòng 2 nhưng nguồn không có mã: cần người kiểm tra, không gộp mù", provider_transaction_id: null }
].map((r) => ({ ...r, tenant_id: T }));

const payouts: Row[] = [
  { id: "pay_settle001", tenant_id: T, legal_entity_id: LE.edu, code: "SETTLE-001", provider: "gateway_demo", gross: "10000000", fees: "200000", refunds: "0", adjustments: "0", net: "9800000", currency: "VND", payout_date: "2026-11-20", bank_transaction_id: PTX.settle001, status: "matched", dataset: SC, created_at: vn("2026-11-20", "08:30") }
];
const reconciliation_batches: Row[] = [
  { id: "rec_001", tenant_id: T, legal_entity_id: LE.taki, code: "REC-001", kind: "customer_receipts", period_from: "2026-11-01", period_to: "2026-11-20", opening_total: "0", closing_total: "150000000", matched_total: "150000000", unmatched_total: "0", fee_total: "0", difference: "0", status: "approved", snapshot: { receipts: ["TX-001", "TX-002", "TX-003", "TX-004"] }, created_by: M("thuha"), approved_by: M("lananh"), created_at: vn("2026-11-20", "17:30"), closed_at: null, dataset: D_A, version: 2 },
  { id: "rec_002", tenant_id: T, legal_entity_id: LE.taki, code: "REC-002", kind: "customer_receipts", period_from: "2026-11-21", period_to: "2026-11-22", opening_total: "150000000", closing_total: "155000000", matched_total: "0", unmatched_total: "5000000", fee_total: "0", difference: "0", status: "open", snapshot: null, created_by: M("thuha"), approved_by: null, created_at: vn("2026-11-23", "08:20"), closed_at: null, dataset: D_A, version: 1 },
  { id: "rec_e001", tenant_id: T, legal_entity_id: LE.edu, code: "RECE-001", kind: "gateway_payout", period_from: "2026-11-18", period_to: "2026-11-20", opening_total: "0", closing_total: "9800000", matched_total: "10000000", unmatched_total: "0", fee_total: "200000", difference: "0", status: "approved", snapshot: { gate: "GATE-001", payout: "SETTLE-001" }, created_by: M("thuha"), approved_by: M("lananh"), created_at: vn("2026-11-20", "17:00"), closed_at: null, dataset: SC, version: 2 }
];
const rl = (id: string, batch: string, layer: string, label: string, amount: string, status: string, extra: Partial<Row> = {}): Row => ({ id, tenant_id: T, batch_id: batch, layer, provider_transaction_id: null, receipt_id: null, payout_id: null, label, amount, status, match_rule: null, note: null, created_at: vn("2026-11-20", "17:30"), ...extra });
const reconciliation_lines: Row[] = [
  rl("rl_001_1", "rec_001", "customer", "TX-001 · BNK-20261118-0001", "60000000", "matched", { provider_transaction_id: PTX.tx001, receipt_id: RCPT.tx001, match_rule: "external_transaction_id" }),
  rl("rl_001_2", "rec_001", "customer", "TX-002 · BNK-20261120-0007", "30000000", "matched", { provider_transaction_id: PTX.tx002, receipt_id: RCPT.tx002, match_rule: "external_transaction_id" }),
  rl("rl_001_3", "rec_001", "customer", "TX-003 · BNK-20261114-0003", "20000000", "matched", { provider_transaction_id: PTX.tx003, receipt_id: RCPT.tx003, match_rule: "reference" }),
  rl("rl_001_4", "rec_001", "customer", "TX-004 · BNK-20261119-0011", "40000000", "matched", { provider_transaction_id: PTX.tx004, receipt_id: RCPT.tx004, match_rule: "reference" }),
  rl("rl_002_1", "rec_002", "customer", "TX-005 · BNK-20261122-0004 (thiếu mã đơn)", "5000000", "unmatched", { provider_transaction_id: PTX.tx005, receipt_id: RCPT.tx005, note: "Đã xác nhận tiền vào, chưa xác định khách/đơn", created_at: vn("2026-11-23", "08:20") }),
  rl("rl_e001_1", "rec_e001", "customer", "Khách thanh toán · GATE-001", "10000000", "matched", { provider_transaction_id: PTX.gate001, receipt_id: RCPT.tx205, match_rule: "external_transaction_id" }),
  rl("rl_e001_2", "rec_e001", "payout", "Phí cổng · FEE-001", "-200000", "fee", { payout_id: "pay_settle001", note: "Phí theo hệ tài chính; không cộng nợ khách" }),
  rl("rl_e001_3", "rec_e001", "payout", "Ngân hàng nhận · SETTLE-001", "9800000", "matched", { provider_transaction_id: PTX.settle001, payout_id: "pay_settle001", match_rule: "payout_reference" }),
  rl("rl_e001_4", "rec_e001", "payout", "Chênh lệch", "0", "matched", { note: "Khớp tổng: 10 − 0,2 = 9,8" })
];
const ex = (id: string, code: string, kind: string, title: string, amount: string | null, status: string, owner: string | null, ownerLabel: string, due: string, extra: Partial<Row> = {}): Row => ({ id, tenant_id: T, legal_entity_id: LE.taki, code, kind, title, amount, provider_transaction_id: null, receipt_id: null, import_row_id: null, payout_id: null, status, owner_member_id: owner ? M(owner) : null, owner_label: ownerLabel, due_at: due, evidence: [], comments: [], resolution: null, created_at: vn("2026-11-22", "17:20"), resolved_at: null, resolved_by: null, dataset: D_A, version: 1, ...extra });
const recon_exceptions: Row[] = [
  ex(EXC.tx005, "EX-001", "unknown_customer", "TX-005 thiếu mã đơn", "5000000", "assigned", "lananh", "Lan Anh", vn("2026-11-24", "17:00"), { provider_transaction_id: PTX.tx005, receipt_id: RCPT.tx005, evidence: [{ label: "Dòng sao kê BATCH-06#9", ref: "imr_06_9" }], comments: [{ by: M("thuha"), at: vn("2026-11-22", "17:25"), text: "Nội dung chỉ ghi CK THANH TOAN; chờ tra soát với ngân hàng về người chuyển." }] }),
  ex(EXC.tx006, "EX-002", "pending_source", "TX-006 chờ xác nhận nguồn", "2000000", "investigating", "thuha", "Thu Hà", vn("2026-11-23", "17:00"), { receipt_id: RCPT.tx006, evidence: [{ label: "Ảnh do khách cung cấp (không phải xác nhận ngân hàng)", ref: "doc_tx006_shot" }] }),
  ex(EXC.batch07, "EX-003", "duplicate_suspect", "BATCH-07 dòng 3 trùng nghi vấn với dòng 2", "3000000", "open", "ngoc", "Kế toán", vn("2026-11-24", "12:00"), { import_row_id: "imr_07_3", created_at: vn("2026-11-23", "08:16") }),
  ex(EXC.gate009, "EX-004", "missing_payout", "GATE-009 chưa thấy payout tương ứng", null, "open", null, "Tích hợp", vn("2026-11-25", "17:00"), { legal_entity_id: LE.edu, dataset: SC, created_at: vn("2026-11-23", "07:00") })
];

// ---------------------------------------------------------------- Nhắc thu

const reminders: Row[] = [
  { id: "rem_204", tenant_id: T, legal_entity_id: LE.taki, code: "RM-001", order_id: ORD.dh204, installment_ids: ["inst_204_v1_1"], amount_snapshot: "20000000", channel: "email", recipient_contact_id: CON.daivietViet, template_key: "overdue_first", scheduled_at: vn("2026-11-24", "09:00"), status: "pending_approval", pause_reason: null, sent_at: null, dedupe_key: "rem:DH-204:inst_204_v1_1:overdue_first", approval_id: null, created_by: M("thuha"), created_at: vn("2026-11-23", "08:00"), dataset: D_A, version: 1 },
  { id: "rem_202", tenant_id: T, legal_entity_id: LE.taki, code: "RM-002", order_id: ORD.dh202, installment_ids: ["inst_202_v2_1"], amount_snapshot: "10000000", channel: "email", recipient_contact_id: CON.binhminhKeToan, template_key: "overdue_first", scheduled_at: vn("2026-11-23", "09:00"), status: "paused", pause_reason: "Tranh chấp DS-202 đang xem xét: tạm dừng nhắc theo chính sách", sent_at: null, dedupe_key: "rem:DH-202:inst_202_v2_1:overdue_first", approval_id: null, created_by: M("thuha"), created_at: vn("2026-11-20", "16:00"), dataset: D_A, version: 2 },
  { id: "rem_201", tenant_id: T, legal_entity_id: LE.taki, code: "RM-003", order_id: ORD.dh201, installment_ids: ["inst_201_v2_2"], amount_snapshot: "6000000", channel: "email", recipient_contact_id: CON.minhanAn, template_key: "due_soon", scheduled_at: vn("2026-11-28", "09:00"), status: "draft", pause_reason: null, sent_at: null, dedupe_key: "rem:DH-201:inst_201_v2_2:due_soon", approval_id: null, created_by: M("thuha"), created_at: vn("2026-11-23", "08:05"), dataset: D_A, version: 1 }
];

// ---------------------------------------------------------------- Phê duyệt

const ap = (id: string, code: string, type: string, objId: string, objCode: string, order: string | null, ver: number, hash: string, title: string, amount: string | null, by: string, roles: string[], state: string, created: string, due: string | null, extra: Partial<Row> = {}): Row => ({ id, tenant_id: T, legal_entity_id: LE.taki, code, object_type: type, object_id: objId, object_code: objCode, order_id: order, object_version: ver, content_hash: hash, title, summary: null, amount, currency: amount ? "VND" : null, requested_by: M(by), policy_id: null, approver_roles: roles, require_step_up: false, state, due_at: due, decided_at: null, decided_by: null, dataset: D_A, created_at: created, version: 1, ...extra });
const cvHash = (id: string) => String(contract_versions.find((v) => v.id === id)!.content_hash);
const adjHash = contentHash({ order: ORD.dh201, base_version: 1, delta: "-6000000", kind: "decrease" });
const sched201v3Hash = contentHash(installments.filter((i) => i.schedule_version_id === SCH.s201v3).map((i) => ({ seq: i.seq, amount: i.amount, due_date: i.due_date })));
const approval_requests: Row[] = [
  ap(AP.ap301, "AP-301", "order_adjustment", ADJ.a201, "ADJ-201-01", ORD.dh201, 1, adjHash, "Giảm nghĩa vụ DH-201", "6000000", "minhanh", ["finance_lead"], "approved", vn("2026-11-20", "15:00"), vn("2026-11-21", "12:00"), { policy_id: "pol_adj_small", decided_at: vn("2026-11-21", "09:10"), decided_by: M("lananh"), summary: "Giảm phạm vi 6 triệu theo PL-201-01; lịch thu đợt 3 còn 24 triệu" }),
  ap(AP.ap302, "AP-302", "contract_version", CV.hd204v1, "HD-204 v1", ORD.dh204, 1, cvHash(CV.hd204v1), "Hợp đồng HD-204", "20000000", "tuan", ["legal"], "pending", vn("2026-11-22", "10:05"), vn("2026-11-24", "17:00"), { policy_id: "pol_contract", summary: "Duyệt nội dung v1; thẩm quyền người ký bên mua chưa xác minh" }),
  ap(AP.ap303, "AP-303", "refund_request", RF.rf205, "RF-205", ORD.dh205, 1, contentHash({ refund: RF.rf205, amount: "2000000", receipt: RCPT.tx205, beneficiary: "ben_hocvien_demo" }), "Hoàn tiền RF-205 (tình huống riêng)", "2000000", "hoa", ["finance_lead"], "pending", vn("2026-11-22", "14:00"), vn("2026-11-24", "17:00"), { legal_entity_id: LE.edu, policy_id: "pol_refund_small", require_step_up: true, dataset: SC, summary: "Fixture tình huống riêng, không cộng vào dashboard DEMO-A" }),
  ap(AP.ap304, "AP-304", "receiving_account_version", ACC.bankV2, "BANK-DEMO v2", null, 2, contentHash({ account: ACC.bank, version: 2, bank: "Ngân hàng DEMO 2", masked: "DEMO •••• 1111" }), "Đổi tài khoản nhận BANK-DEMO v2", null, "thuha", ["director"], "pending", vn("2026-11-22", "15:00"), vn("2026-11-25", "17:00"), { policy_id: "pol_bank", require_step_up: true, summary: "Cần xác minh độc lập trước khi duyệt; yêu cầu thu cũ phải thu hồi/thay thế khi áp dụng" }),
  ap(AP.ap305, "AP-305", "schedule_version", SCH.s201v3, "Lịch thu DH-201 v3", ORD.dh201, 3, sched201v3Hash, "Duyệt điều chỉnh lịch thu DH-201", "114000000", "thuha", ["finance_lead"], "pending", vn("2026-11-23", "08:40"), vn("2026-11-23", "15:00"), { policy_id: "pol_schedule", summary: "Lùi đợt 3 từ 20/12 sang 27/12; tổng 114 triệu không đổi" }),
  // Lịch sử đã quyết định
  ap("apr_295", "AP-295", "contract_version", CV.hd201v3, "HD-201 v3", ORD.dh201, 3, cvHash(CV.hd201v3), "Hợp đồng HD-201 v3", "120000000", "minhanh", ["legal"], "approved", vn("2026-11-10", "14:10"), null, { decided_at: vn("2026-11-11", "09:00"), decided_by: M("huong") }),
  ap("apr_296", "AP-296", "contract_version", CV.hd203v1, "HD-203 v1", ORD.dh203, 1, cvHash(CV.hd203v1), "Hợp đồng HD-203 v1", "40000000", "tuan", ["legal"], "approved", vn("2026-11-10", "11:10"), null, { decided_at: vn("2026-11-11", "15:00"), decided_by: M("huong") }),
  ap("apr_297", "AP-297", "refund_request", RF.rf201, "RF-201", ORD.dh201, 1, contentHash({ refund: RF.rf201, amount: "6000000", receipt: RCPT.tx002, beneficiary: "ben_minhan_demo" }), "Hoàn tiền RF-201", "6000000", "minhanh", ["finance_lead"], "approved", vn("2026-11-21", "08:30"), null, { require_step_up: true, policy_id: "pol_refund_small", decided_at: vn("2026-11-21", "09:20"), decided_by: M("lananh") }),
  ap("apr_298", "AP-298", "schedule_version", SCH.s202v2, "Lịch thu DH-202 v2", ORD.dh202, 2, contentHash("sch_202_v2"), "Lịch thu DH-202 v2", "80000000", "thuha", ["finance_lead"], "approved", vn("2026-11-20", "16:00"), null, { decided_at: vn("2026-11-21", "10:00"), decided_by: M("lananh") }),
  ap("apr_299", "AP-299", "contract_version", CV.hd202v2, "HD-202 v2", ORD.dh202, 2, cvHash(CV.hd202v2), "Hợp đồng HD-202 v2", "80000000", "minhanh", ["legal"], "approved", vn("2026-11-20", "15:10"), null, { decided_at: vn("2026-11-21", "09:30"), decided_by: M("huong") }),
  ap("apr_300", "AP-300", "contract_version", CV.pl201v1, "PL-201-01 v1", ORD.dh201, 1, cvHash(CV.pl201v1), "Phụ lục PL-201-01", "6000000", "minhanh", ["legal"], "approved", vn("2026-11-20", "14:10"), null, { decided_at: vn("2026-11-20", "16:00"), decided_by: M("huong") })
];
const dec = (id: string, apr: string, by: string, at: string, reason: string, stepUp = false): Row => {
  const a = approval_requests.find((x) => x.id === apr)!;
  return { id, tenant_id: T, approval_id: apr, decision: "approved", reason, decided_by: M(by), on_behalf_of: null, delegation_id: null, object_version: a.object_version, content_hash: a.content_hash, step_up_at: stepUp ? at : null, created_at: at };
};
const approval_decisions: Row[] = [
  dec("apd_301", AP.ap301, "lananh", vn("2026-11-21", "09:10"), "Đúng phụ lục đã ký, lịch thu khớp 114 triệu"),
  dec("apd_295", "apr_295", "huong", vn("2026-11-11", "09:00"), "Điều khoản khớp mẫu B2B Coaching v4"),
  dec("apd_296", "apr_296", "huong", vn("2026-11-11", "15:00"), "Khớp mẫu"),
  dec("apd_297", "apr_297", "lananh", vn("2026-11-21", "09:20"), "Khớp PL-201-01; người thụ hưởng đã xác minh", true),
  dec("apd_298", "apr_298", "lananh", vn("2026-11-21", "10:00"), "Khớp HD-202 v2"),
  dec("apd_299", "apr_299", "huong", vn("2026-11-21", "09:30"), "Thay đổi lịch và đầu mối nghiệm thu hợp lệ"),
  dec("apd_300", "apr_300", "huong", vn("2026-11-20", "16:00"), "Phụ lục đúng mẫu")
];

// ---------------------------------------------------------------- Hoá đơn, bàn giao, cổng khách

const lineSnap = (order: string) => order_lines.filter((l) => l.order_id === order).map((l) => ({ sku: l.sku, name: l.name, quantity: l.quantity, unit_price: l.unit_price, net: l.net, tax_rate: l.tax_rate, tax_amount: l.tax_amount, total: l.total }));
const buyerSnap = (order: string) => orders.find((o) => o.id === order)!.buyer_snapshot;
const invoice_requests: Row[] = [
  { id: INV.r201, tenant_id: T, legal_entity_id: LE.taki, code: "INVREQ-201", order_id: ORD.dh201, kind: "adjustment", related_invoice_id: null, buyer_snapshot: buyerSnap(ORD.dh201), lines_snapshot: [{ sku: "SUPPORT-DEMO", name: "Điều chỉnh giảm phạm vi (PL-201-01)", amount: "-6000000" }], tax_snapshot: { state: "configured", rate: "0.1", note: "Thời điểm và cách điều chỉnh do kế toán xác nhận theo quy định áp dụng" }, order_version: 2, status: "pending_accounting", missing_fields: [], provider: "invoice_sandbox", provider_request_key: "invk_201_adj", requested_by: M("minhanh"), submitted_by: null, submitted_at: null, last_checked_at: null, failure_reason: null, note: "Yêu cầu điều chỉnh", dataset: D_A, created_at: vn("2026-11-21", "11:00"), version: 1 },
  { id: INV.r202, tenant_id: T, legal_entity_id: LE.taki, code: "INVREQ-202", order_id: ORD.dh202, kind: "original", related_invoice_id: null, buyer_snapshot: buyerSnap(ORD.dh202), lines_snapshot: lineSnap(ORD.dh202), tax_snapshot: { state: "configured", rate: "0.1" }, order_version: 1, status: "needs_info", missing_fields: ["buyer.tax_code"], provider: "invoice_sandbox", provider_request_key: "invk_202_orig", requested_by: M("minhanh"), submitted_by: null, submitted_at: null, last_checked_at: null, failure_reason: null, note: "Bổ sung mã số thuế bên mua", dataset: D_A, created_at: vn("2026-11-14", "17:30"), version: 1 },
  { id: INV.r203, tenant_id: T, legal_entity_id: LE.taki, code: "INVREQ-203", order_id: ORD.dh203, kind: "original", related_invoice_id: null, buyer_snapshot: buyerSnap(ORD.dh203), lines_snapshot: lineSnap(ORD.dh203), tax_snapshot: { state: "configured", rate: "0.1" }, order_version: 1, status: "issued", missing_fields: [], provider: "invoice_sandbox", provider_request_key: "invk_203_orig", requested_by: M("tuan"), submitted_by: M("ngoc"), submitted_at: vn("2026-11-20", "10:00"), last_checked_at: vn("2026-11-21", "08:00"), failure_reason: null, note: null, dataset: D_A, created_at: vn("2026-11-19", "17:30"), version: 3 }
];
const invoice_documents: Row[] = [
  { id: INV.d203, tenant_id: T, invoice_request_id: INV.r203, provider: "invoice_sandbox", external_id: "SBX-INV-0003", invoice_no: "DEMO-0000003", series: "DEMO", status: "issued", issued_at: vn("2026-11-20", "10:05"), xml_document_id: "doc_inv203_xml", pdf_document_id: "doc_inv203_pdf", is_simulated: true, received_at: vn("2026-11-20", "10:06") }
];
documents.push(
  { id: "doc_inv203_xml", tenant_id: T, legal_entity_id: LE.taki, kind: "invoice_xml", object_type: "invoice_document", object_id: INV.d203, file_name: "DEMO-0000003.xml", mime: "application/xml", size_bytes: 9_000, sha256: contentHash("inv203xml"), storage_key: "generated:invoice:203:xml", scan_status: "clean", quarantined: false, legal_hold: false, retention_policy: null, is_simulated: true, uploaded_by: null, created_at: vn("2026-11-20", "10:06"), deleted_at: null },
  { id: "doc_inv203_pdf", tenant_id: T, legal_entity_id: LE.taki, kind: "invoice_pdf", object_type: "invoice_document", object_id: INV.d203, file_name: "DEMO-0000003.pdf", mime: "application/pdf", size_bytes: 41_000, sha256: contentHash("inv203pdf"), storage_key: "generated:invoice:203:pdf", scan_status: "clean", quarantined: false, legal_hold: false, retention_policy: null, is_simulated: true, uploaded_by: null, created_at: vn("2026-11-20", "10:06"), deleted_at: null }
);

const entLines = (order: string) => order_lines.filter((l) => l.order_id === order).map((l) => ({ sku: l.sku, name: l.name, entitlement: l.entitlement }));
const fulfillment_requests: Row[] = [
  { id: FUL.ops201, tenant_id: T, legal_entity_id: LE.taki, code: "OPS-201", order_id: ORD.dh201, order_version: 1, target: "operations", entitlement_lines: entLines(ORD.dh201), recipient: { name: "Phạm Văn An", org: "Công ty Minh An", contact_id: CON.minhanAn }, gates: { contract_signed: { ok: true, ref: "HD-201 v3" }, paid_threshold: { ok: true, required: "60000000", net_allocated: "60000000" }, no_dispute_hold: { ok: true }, recipient_complete: { ok: true }, checked_at: vn("2026-11-19", "09:00") }, status: "in_progress", request_key: "fulk_201_v1_operations", external_id: "OPS-EXT-201", accepted_at: vn("2026-11-19", "09:30"), completed_at: null, last_checked_at: vn("2026-11-22", "18:00"), error: null, requested_by: M("minhanh"), executed_by: M("my"), dataset: D_A, created_at: vn("2026-11-19", "09:00"), version: 3 },
  { id: FUL.ops203, tenant_id: T, legal_entity_id: LE.taki, code: "OPS-203", order_id: ORD.dh203, order_version: 1, target: "operations", entitlement_lines: entLines(ORD.dh203), recipient: { name: "Trần Minh Phát", org: "Công ty An Phát", contact_id: CON.anphatPhat }, gates: { contract_signed: { ok: true, ref: "HD-203 v1" }, paid_threshold: { ok: true, required: "40000000", net_allocated: "40000000" }, no_dispute_hold: { ok: true }, recipient_complete: { ok: true }, checked_at: vn("2026-11-20", "09:00") }, status: "accepted", request_key: "fulk_203_v1_operations", external_id: "OPS-EXT-203", accepted_at: vn("2026-11-20", "09:20"), completed_at: null, last_checked_at: vn("2026-11-22", "18:00"), error: null, requested_by: M("tuan"), executed_by: M("my"), dataset: D_A, created_at: vn("2026-11-20", "09:00"), version: 2 },
  { id: "ful_205", tenant_id: T, legal_entity_id: LE.edu, code: "LMS-205", order_id: ORD.dh205, order_version: 1, target: "lms", entitlement_lines: entLines(ORD.dh205), recipient: { name: "Học viên K.", contact_id: CON.hocvien }, gates: { contract_signed: { ok: true, ref: "Không yêu cầu hợp đồng riêng (B2C)" }, paid_threshold: { ok: true, required: "10000000", net_allocated: "10000000" }, no_dispute_hold: { ok: true }, recipient_complete: { ok: true }, checked_at: vn("2026-11-18", "10:00") }, status: "accepted", request_key: "fulk_205_v1_lms", external_id: "LMS-EXT-205", accepted_at: vn("2026-11-18", "10:02"), completed_at: null, last_checked_at: vn("2026-11-18", "10:02"), error: null, requested_by: M("hoa"), executed_by: M("my"), dataset: SC, created_at: vn("2026-11-18", "10:00"), version: 2 }
];
const fulfillment_checklist: Row[] = [
  { id: "fck_201_1", order_id: ORD.dh201, key: "kickoff_plan", label: "Lịch khởi động đã thống nhất với khách", done: true, done_by: M("my"), done_at: vn("2026-11-20", "10:00"), evidence_ref: "Email xác nhận (minh hoạ)" },
  { id: "fck_201_2", order_id: ORD.dh201, key: "participants", label: "Danh sách 5 người tham gia", done: true, done_by: M("my"), done_at: vn("2026-11-20", "10:00"), evidence_ref: null },
  { id: "fck_201_3", order_id: ORD.dh201, key: "acceptance_minutes", label: "Biên bản nghiệm thu đợt 1", done: false, done_by: null, done_at: null, evidence_ref: null },
  { id: "fck_203_1", order_id: ORD.dh203, key: "venue", label: "Địa điểm workshop", done: true, done_by: M("my"), done_at: vn("2026-11-21", "10:00"), evidence_ref: null },
  { id: "fck_203_2", order_id: ORD.dh203, key: "acceptance_minutes", label: "Biên bản nghiệm thu workshop", done: false, done_by: null, done_at: null, evidence_ref: null }
].map((x) => ({ ...x, tenant_id: T }));

const portal_users: Row[] = [
  { id: PORTAL.binh, tenant_id: T, customer_id: CUS.binhminh, contact_id: CON.binhminhBinh, email: "binh@binhminh.demo", display_name: "Lê Hoàng Bình", status: "active", created_at: vn("2026-11-21") },
  { id: PORTAL.viet, tenant_id: T, customer_id: CUS.daiviet, contact_id: CON.daivietViet, email: "viet@daiviet.demo", display_name: "Ngô Văn Việt", status: "active", created_at: vn("2026-11-04") },
  { id: PORTAL.hocvien, tenant_id: T, customer_id: CUS.hocvien, contact_id: CON.hocvien, email: "hocvien@khach.demo", display_name: "Học viên K.", status: "active", created_at: vn("2026-11-18") }
];
const ALL_SCOPES = ["view_order", "view_documents", "pay", "support"];
const portal_grants: Row[] = [
  { id: "pg_binh_202_buyer", portal_user_id: PORTAL.binh, order_id: ORD.dh202, relation: "buyer", scopes: ALL_SCOPES, granted_by: M("minhanh"), granted_at: vn("2026-11-21") },
  { id: "pg_binh_202_payer", portal_user_id: PORTAL.binh, order_id: ORD.dh202, relation: "payer", scopes: ["view_order", "pay"], granted_by: M("minhanh"), granted_at: vn("2026-11-21") },
  { id: "pg_viet_204_buyer", portal_user_id: PORTAL.viet, order_id: ORD.dh204, relation: "buyer", scopes: ALL_SCOPES, granted_by: M("tuan"), granted_at: vn("2026-11-04") },
  { id: "pg_hv_205_learner", portal_user_id: PORTAL.hocvien, order_id: ORD.dh205, relation: "learner", scopes: ["view_order", "view_documents", "support"], granted_by: M("hoa"), granted_at: vn("2026-11-18") }
].map((g) => ({ ...g, tenant_id: T, expires_at: null, revoked_at: null, revoked_by: null }));

// ---------------------------------------------------------------- Việc, thông báo, audit, AI

const work_items: Row[] = [
  { id: "wi_sig_202", tenant_id: T, legal_entity_id: LE.taki, kind: "signature_check", title: "Kiểm tra bằng chứng ký HD-202 (bên bán đã ký)", object_type: "signature_envelope", object_id: ENV.e202, object_code: "HD-202 v2", order_id: ORD.dh202, assignee_member_id: M("huong"), assignee_role: "legal", priority: "high", due_at: vn("2026-11-23", "16:00"), status: "open", status_label: "Chờ kiểm tra", link: "/contracts/ctr_202/signing", dedupe_key: "wi:sig:env_202_v2:seller", created_at: vn("2026-11-22", "10:20"), done_at: null, done_by: null },
  { id: "wi_ful_203", tenant_id: T, legal_entity_id: LE.taki, kind: "fulfillment_followup", title: "Theo dõi bàn giao DH-203 (workshop 26/11)", object_type: "fulfillment_request", object_id: FUL.ops203, object_code: "OPS-203", order_id: ORD.dh203, assignee_member_id: M("my"), assignee_role: "operations", priority: "normal", due_at: vn("2026-11-26", "17:00"), status: "open", status_label: "Đã tiếp nhận", link: "/handoff?order=ord_203", dedupe_key: "wi:ful:ops203:followup", created_at: vn("2026-11-20", "09:30"), done_at: null, done_by: null }
];

const ntf = (id: string, member: string, category: string, title: string, link: string, at: string, read = false): Row => ({ id, tenant_id: T, member_id: M(member), category, kind: category, title, body: null, link, object_type: null, object_id: null, priority: "normal", dedupe_key: id, actor_member_id: null, read_at: read ? at : null, created_at: at });
const notifications: Row[] = [
  ntf("ntf_1", "lananh", "approval", "AP-305: duyệt điều chỉnh lịch thu DH-201 trước 15:00", "/approvals/apr_305", vn("2026-11-23", "08:40")),
  ntf("ntf_2", "lananh", "money", "TX-005 5 triệu đã xác nhận nhưng chưa rõ khách", "/reconciliation/exceptions", vn("2026-11-22", "17:20")),
  ntf("ntf_3", "thuha", "money", "TX-006: khách báo đã chuyển 2 triệu, chờ đối chiếu nguồn", "/payments?receipt=rcpt_tx006", vn("2026-11-22", "16:40")),
  ntf("ntf_4", "huong", "approval", "AP-302: duyệt nội dung HD-204 v1", "/approvals/apr_302", vn("2026-11-22", "10:05")),
  ntf("ntf_5", "trung", "approval", "AP-304: đổi tài khoản nhận BANK-DEMO v2 (cần xác minh độc lập trước)", "/approvals/apr_304", vn("2026-11-22", "15:00")),
  ntf("ntf_6", "minhanh", "contract", "HD-202: bên bán đã ký, chờ khách ký trước 25/11", "/contracts/ctr_202/signing", vn("2026-11-22", "10:15"), true)
];

const aud = (id: string, at: string, actor: string, action: string, type: string, objId: string, summary: string, reason: string | null = null, before: unknown = null, after: unknown = null): Row => ({ id, tenant_id: T, legal_entity_id: LE.taki, actor_id: M(actor), actor_name: PEOPLE_NAMES[actor] ?? actor, actor_type: "user", action, object_type: type, object_id: objId, summary, reason, before_redacted: before, after_redacted: after, outcome: "allowed", trace_id: `trc_seed_${id}`, occurred_at: at });
const PEOPLE_NAMES: Record<string, string> = { lananh: "Nguyễn Lan Anh", thuha: "Trần Thu Hà", minhanh: "Nguyễn Minh Anh", tuan: "Lê Quốc Tuấn", hung: "Đỗ Đức Hùng", huong: "Phạm Thanh Hương", trung: "Phạm Đức Trung", ngoc: "Hoàng Bảo Ngọc", my: "Lê Thị My", hoa: "Vũ Thanh Hoa" };
const audit_events: Row[] = [
  aud("aud_s01", vn("2026-11-05", "17:00"), "minhanh", "order.created_from_crm", "order", ORD.dh201, "Tạo đơn nháp DH-201 từ OPP-201 / Q-201 v2"),
  aud("aud_s02", vn("2026-11-06", "10:00"), "hung", "order.confirmed", "order", ORD.dh201, "Xác nhận DH-201, tổng 120.000.000 đ (snapshot v1)", null, { status: "pending_approval" }, { status: "confirmed", total: "120000000" }),
  aud("aud_s03", vn("2026-11-12", "16:20"), "huong", "contract.signature_completed", "contract", CTR.hd201, "HD-201 v3 ký đủ; bằng chứng khớp hash"),
  aud("aud_s04", vn("2026-11-15", "08:00"), "huong", "contract.effective_set", "contract", CTR.hd201, "HD-201 đang hiệu lực từ 15/11/2026 (điều kiện riêng, không suy từ ký đủ)"),
  aud("aud_s05", vn("2026-11-18", "17:10"), "thuha", "receipt.confirmed", "receipt", RCPT.tx001, "Xác nhận TX-001 60.000.000 đ theo dòng sao kê BATCH-05#3", null, { status: "pending_verification" }, { status: "confirmed", amount: "60000000" }),
  aud("aud_s06", vn("2026-11-18", "17:15"), "thuha", "allocation.posted", "allocation", "alc_001", "Phân bổ AL-001 60.000.000 đ từ TX-001 vào DH-201 đợt 1"),
  aud("aud_s07", vn("2026-11-20", "15:00"), "minhanh", "adjustment.requested", "order_adjustment", ADJ.a201, "Đề nghị giảm nghĩa vụ DH-201 6.000.000 đ (PL-201-01)", "Khách bỏ 1 gói hỗ trợ triển khai"),
  aud("aud_s08", vn("2026-11-21", "09:10"), "lananh", "approval.approved", "approval_request", AP.ap301, "Duyệt AP-301 đúng phiên bản và hash", "Đúng phụ lục đã ký", { obligation: "120000000" }, { obligation: "114000000" }),
  aud("aud_s09", vn("2026-11-21", "09:20"), "lananh", "approval.approved", "approval_request", "apr_297", "Duyệt hoàn RF-201 6.000.000 đ (có MFA)", "Khớp PL-201-01"),
  aud("aud_s10", vn("2026-11-21", "10:05"), "thuha", "refund.succeeded", "refund_request", RF.rf201, "Thực hiện hoàn RF-201 6.000.000 đ, mã ngân hàng BNK-RF-20261121-0001", null, { status: "approved" }, { status: "succeeded", amount: "6000000" }),
  aud("aud_s11", vn("2026-11-22", "10:14"), "trung", "signature.signer_signed", "signature_envelope", ENV.e202, "Bên bán ký HD-202 v2"),
  aud("aud_s12", vn("2026-11-22", "17:10"), "thuha", "receipt.confirmed", "receipt", RCPT.tx005, "Xác nhận TX-005 5.000.000 đ theo sao kê; chưa phân bổ vì thiếu mã đơn"),
  aud("aud_s13", vn("2026-11-22", "16:40"), "thuha", "receipt.notice_recorded", "receipt", RCPT.tx006, "Khách báo đã chuyển 2.000.000 đ: ghi chờ kiểm tra, không tính thu")
];

const ai_runs: Row[] = [
  { id: "air_seed_1", tenant_id: T, agent_key: "collections", requested_by: M("lananh"), question: "Ưu tiên thu nợ hôm nay", input_redacted: { scope: "DEMO-A", as_of: "2026-11-23" }, input_chars: 820, status: "succeeded", output: null, flags: [], tool_calls: [{ tool: "read_ledger", ok: true }], cost_vnd: 6, idempotency_key: "seed-air-1", user_decision: "kept_as_note", created_at: vn("2026-11-23", "08:01"), finished_at: vn("2026-11-23", "08:01"), error: null }
];

// ---------------------------------------------------------------- Doanh nghiệp Beta (kiểm thử cách ly: cùng mã DH-201)

function betaTables(): Record<string, Row[]> {
  const created = vn("2026-11-01");
  const snap = { code: "DH-201", note: "Đơn của doanh nghiệp Beta" };
  return {
    customers: [{ id: CUS.beta, tenant_id: BETA, crm_customer_id: "B-KH-1", code: "B-KH-1", kind: "b2b", legal_name: "Khách của Beta", display_name: "Khách của Beta", tax_code: null, address: null, billing_email: null, contract_email: null, crm_version: 1, synced_at: created, search_text: fold("Khách của Beta"), is_demo: true }],
    orders: [{ id: ORD.beta, tenant_id: BETA, legal_entity_id: LE.beta, code: "DH-201", customer_id: CUS.beta, buyer_snapshot: { legal_name: "Khách của Beta" }, payer_snapshot: null, source_system: "manual", source_key: `${BETA}:manual:1`, opportunity_ref: null, quote_ref: null, quote_version: null, quote_hash: null, currency: "VND", channel: "b2b", owner_member_id: "mem_beta_thanh", team_id: "team_beta_fin", status: "confirmed", version: 1, contract_required: false, fulfillment_gate: { require_contract_signed: false, min_paid_amount: null }, subtotal: "50000000", discount_total: "0", order_discount: "0", tax_total: "0", fees_total: "0", total: "50000000", tax_complete: true, original_total: "50000000", current_obligation: "50000000", confirmed_at: created, confirmed_by: "mem_beta_thanh", confirmed_version: 1, confirmed_hash: contentHash(snap), closed_at: null, cancelled_at: null, cancel_reason: null, notes: null, dataset: "DEMO-A", is_demo: true, search_text: fold("DH-201 Khách của Beta"), created_by: "mem_beta_thanh", created_at: created, updated_at: created }],
    order_lines: [{ id: "ol_beta_1", tenant_id: BETA, order_id: ORD.beta, seq: 1, product_id: null, product_version: null, sku: "BETA-SVC", name: "Dịch vụ Beta", description: null, quantity: "1", unit: "gói", unit_price: "50000000", line_discount: "0", order_discount_share: "0", net: "50000000", tax_state: "exempt", tax_rate: null, tax_amount: "0", total: "50000000", entitlement: {} }],
    order_versions: [{ id: "ov_beta_1", tenant_id: BETA, order_id: ORD.beta, version: 1, kind: "confirmed", snapshot: snap, content_hash: contentHash(snap), reason: null, created_by: "mem_beta_thanh", created_at: created }],
    payment_schedule_versions: [{ id: SCH.beta, tenant_id: BETA, order_id: ORD.beta, version: 1, status: "active", total: "50000000", reason: null, based_on_order_version: 1, adjustment_id: null, mapping: null, created_by: "mem_beta_thanh", created_at: created, approved_by: "mem_beta_thanh", approval_id: null, activated_at: created }],
    installments: [{ id: "inst_beta_1", tenant_id: BETA, schedule_version_id: SCH.beta, order_id: ORD.beta, seq: 1, group_no: 1, label: "Đợt 1", amount: "50000000", due_date: "2026-11-30", trigger_kind: "date", trigger_ref: null, trigger_met_at: null, due_rule: null }]
  };
}

export function demoTables(): Record<string, Row[]> {
  const base: Record<string, Row[]> = {
    customers, customer_contacts, products, crm_opportunities, orders, order_lines, order_versions, order_adjustments, order_source_receipts,
    payment_schedule_versions, installments, contract_templates, template_versions, contracts, contract_orders, contract_versions,
    signature_envelopes, envelope_signers, signature_evidence, signature_events, contract_obligations, documents,
    receiving_accounts, receiving_account_versions, payment_requests, provider_transactions, transaction_evidence, receipts, allocations, refund_requests, disputes, payment_notices,
    import_batches, import_rows, payouts, reconciliation_batches, reconciliation_lines, recon_exceptions, reminders,
    approval_requests, approval_decisions, invoice_requests, invoice_documents, fulfillment_requests, fulfillment_checklist,
    portal_users, portal_grants, work_items, notifications, audit_events, ai_runs
  };
  // Sao chép mảng: buildFixtures có thể gọi nhiều lần trong một tiến trình (nhiều app test), không được cộng dồn vào mảng của module
  const out: Record<string, Row[]> = Object.fromEntries(Object.entries(base).map(([k, rows]) => [k, rows.map((r) => ({ ...r }))]));
  for (const [k, rows] of Object.entries(betaTables())) (out[k] ??= []).push(...rows);
  return out;
}

/** Số liệu kỳ vọng của DEMO-A (AC38), dùng trong test và trang kiểm tra. */
export const DEMO_A_EXPECTED = {
  as_of: "2026-11-23",
  original: "260000000",
  adjustments_down: "6000000",
  obligation: "254000000",
  gross_allocated: "150000000",
  refunded: "6000000",
  net_allocated: "144000000",
  receivable: "110000000",
  overdue: "30000000",
  not_due: "80000000",
  confirmed_receipts: "155000000",
  net_receipts_book: "149000000",
  unallocated: "5000000",
  pending_unconfirmed: "2000000"
} as const;
