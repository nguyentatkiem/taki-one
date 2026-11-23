/**
 * Fixtures của nhóm G5 (thương mại): đơn hàng liên kết, sổ sự kiện thanh toán + bản đọc tính bằng foldPaymentLedger, bàn giao sau chốt,
 * đề xuất cập nhật giá có phê duyệt, duyệt tự động trong hạn mức của Q-102 v2, báo giá nháp Q-104 (chưa cấu hình thuế).
 * Toàn bộ là dữ liệu mô phỏng; không phải đơn hàng, tiền thu hay bảng giá thật của TAKI. Chỉ nhóm G5 sửa file này.
 */
import { calculateQuote, foldPaymentLedger, type PaymentEventIn, type QuoteLineInput } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { quoteContentHash } from "@taki/domain/quote-hash";
import { vn, type Row } from "../util";
import { APR, CLO, CUS, M, OPP, PRD, QUO, QV, T } from "../ids";

/** Hash nội dung đề xuất giá (khớp priceChangeHash ở apps/api/src/routes/modules/g5-shared.ts). */
export function priceChangeHash(p: { product_id: string; proposed_price: string; currency: string; effective_from: string }): string {
  return hashPayload({ p: p.product_id, price: p.proposed_price, cur: p.currency, from: p.effective_from });
}

interface OrderSpec {
  id: string;
  opp: string;
  closure: string;
  customer: string;
  external: string;
  qv: string;
  due: string;
  requested: string;
  events: { v: number; kind: PaymentEventIn["kind"]; amount: string; at: string; ref: string }[];
}

export function tables(world: Record<string, Row[]>): Record<string, Row[]> {
  const qvs = world.quote_versions ?? [];
  const totalOf = (qvId: string) => String(qvs.find((v) => v.id === qvId)?.total ?? "0");

  const orders: OrderSpec[] = [
    {
      id: "ord_101", opp: OPP.o101, closure: CLO.o101, customer: CUS.haiDang, external: "ORD-2026-0101", qv: QV.q101v1, due: "2026-11-30", requested: vn("2026-11-10", "16:05"),
      events: [
        { v: 1, kind: "order_total", amount: totalOf(QV.q101v1), at: vn("2026-11-10", "16:10"), ref: "Tổng đơn theo hoá đơn đề nghị" },
        { v: 2, kind: "received", amount: "50000000", at: vn("2026-11-12", "10:20"), ref: "PAY-0101-01 chuyển khoản đợt 1" }
      ]
    },
    {
      id: "ord_103", opp: OPP.o103, closure: CLO.o103, customer: CUS.thanhCong, external: "ORD-2026-0103", qv: QV.q103v1, due: "2026-11-25", requested: vn("2026-11-18", "10:35"),
      events: [
        { v: 1, kind: "order_total", amount: totalOf(QV.q103v1), at: vn("2026-11-18", "10:40") , ref: "Tổng đơn theo hoá đơn đề nghị" },
        { v: 2, kind: "received", amount: totalOf(QV.q103v1), at: vn("2026-11-19", "15:00"), ref: "PAY-0103-01 chuyển khoản một lần" }
      ]
    },
    {
      id: "ord_201", opp: OPP.o201, closure: CLO.o201, customer: CUS.hoangYen, external: "ORD-2026-0201", qv: QV.q201v1, due: "2026-11-12", requested: vn("2026-11-05", "11:05"),
      events: [
        { v: 1, kind: "order_total", amount: totalOf(QV.q201v1), at: vn("2026-11-05", "11:10"), ref: "Tổng đơn theo hoá đơn đề nghị" },
        { v: 2, kind: "received", amount: totalOf(QV.q201v1), at: vn("2026-11-05", "20:30"), ref: "PAY-0201-01 cổng thanh toán" },
        { v: 3, kind: "refunded", amount: "2000000", at: vn("2026-11-15", "09:45"), ref: "REF-0201-01 hoàn một phần do đổi lịch học" }
      ]
    },
    {
      id: "ord_202", opp: OPP.o202, closure: CLO.o202, customer: CUS.quocBao, external: "ORD-2026-0202", qv: QV.q202v1, due: "2026-11-27", requested: vn("2026-11-20", "17:05"),
      events: [{ v: 1, kind: "order_total", amount: totalOf(QV.q202v1), at: vn("2026-11-20", "17:10"), ref: "Tổng đơn theo hoá đơn đề nghị" }]
    }
  ];

  const order_links: Row[] = [];
  const payment_events: Row[] = [];
  const payment_snapshots: Row[] = [];
  for (const o of orders) {
    order_links.push({
      id: o.id, tenant_id: T, opportunity_id: o.opp, closure_id: o.closure, customer_id: o.customer, business_key: `won:${o.closure}`, source_system: "order_system", external_order_id: o.external,
      status: "linked", order_total: totalOf(o.qv), currency: "VND", due_date: o.due, attempts: 1, last_error: null, requested_at: o.requested, linked_at: new Date(Date.parse(o.requested) + 60_000).toISOString(), version: 2
    });
    const evs: PaymentEventIn[] = [];
    for (const e of o.events) {
      const eventId = `fin-${o.id}-v${e.v}`;
      evs.push({ event_id: eventId, aggregate_version: e.v, kind: e.kind, amount: e.amount, occurred_at: e.at });
      payment_events.push({
        id: `pev_${o.id}_${e.v}`, tenant_id: T, order_link_id: o.id, source_system: "finance", event_id: eventId, aggregate_version: e.v, kind: e.kind, amount: e.amount, gross_received: null, refunded: null, order_total: null,
        occurred_at: e.at, received_at: new Date(Date.parse(e.at) + 30_000).toISOString(), correlation_id: `trc_fixture_${o.id}_${e.v}`
      });
    }
    const s = foldPaymentLedger(evs);
    const last = o.events[o.events.length - 1].at;
    payment_snapshots.push({
      order_link_id: o.id, tenant_id: T, source_system: "finance", aggregate_version: s.aggregate_version, order_total: s.order_total, gross_received: s.gross_received, refunded: s.refunded, net_received: s.net_received,
      outstanding: s.outstanding, cancelled: s.cancelled, gaps: s.gaps, as_of: last, updated_at: new Date(Date.parse(last) + 30_000).toISOString()
    });
  }

  // ---------------- Bàn giao: một lần chốt → một yêu cầu ----------------
  const pkg = (p: { buyer: string; contact: string; product: string; productName: string; sku: string; kind: string; version: number; quoteCode: string; commitments: string[]; terms: string; scope: string; schedule: string | null; checklist: [string, string, boolean][] }) => ({
    buyer_verified: { customer_name: p.buyer, contact_name: p.contact, verified: true },
    product: { id: p.product, name: p.productName, sku: p.sku, kind: p.kind },
    product_version: p.version,
    quote: { code: p.quoteCode },
    commitments: p.commitments,
    payment_terms: p.terms,
    scope: p.scope,
    schedule: p.schedule,
    checklist: p.checklist.map(([key, label, done]) => ({ key, label, done }))
  });
  const TERMS = "Thanh toán 50% khi ký, 50% trước buổi cuối";
  const handoffs: Row[] = [
    {
      id: "hof_101", tenant_id: T, opportunity_id: OPP.o101, closure_id: CLO.o101, customer_id: CUS.haiDang, order_link_id: "ord_101", status: "received", target_system: "ops", target_ref: "PRJ-OPS-0101 (mô phỏng)", receiver_member_id: M("my"),
      package: pkg({ buyer: "Công ty Hải Đăng", contact: "Phan Thị Liên", product: PRD.coachingAi, productName: "Coaching AI doanh nghiệp", sku: "COACH-AI", kind: "coaching", version: 1, quoteCode: "Q-101 / v1", commitments: ["12 buổi coaching cho 20 quản lý", "Bộ quy trình ứng dụng AI sau khảo sát"], terms: TERMS, scope: "Khảo sát quy trình, 12 buổi coaching đội ngũ, bộ quy trình ứng dụng AI", schedule: "Khởi động dự kiến tuần 01/12/2026, chờ đơn vị nhận xác nhận", checklist: [["buyer_verified", "Thông tin người mua đã xác minh", true], ["scope", "Phạm vi dịch vụ và cam kết", true], ["schedule", "Lịch triển khai dự kiến", false], ["payment_condition", "Điều kiện thanh toán theo hệ thống tài chính", false]] }),
      enrollment_state: "not_applicable", needs_info_note: null, created_by: M("minhanh"), created_at: vn("2026-11-10", "16:05"), sent_at: vn("2026-11-10", "17:00"), received_at: vn("2026-11-11", "09:15"), completed_at: null, version: 3
    },
    {
      id: "hof_103", tenant_id: T, opportunity_id: OPP.o103, closure_id: CLO.o103, customer_id: CUS.thanhCong, order_link_id: "ord_103", status: "completed", target_system: "ops", target_ref: "PRJ-OPS-0103 (mô phỏng)", receiver_member_id: M("my"),
      package: pkg({ buyer: "Công ty Thành Công Logistics", contact: "Vũ Mạnh Hùng", product: PRD.workshop, productName: "Workshop AI nội bộ 1 ngày", sku: "WS-AI-1N", kind: "service", version: 1, quoteCode: "Q-103 / v1", commitments: ["Workshop 1 ngày cho 40 nhân viên văn phòng"], terms: TERMS, scope: "1 ngày tại doanh nghiệp, tài liệu thực hành", schedule: "Đã tổ chức ngày 21/11/2026", checklist: [["buyer_verified", "Thông tin người mua đã xác minh", true], ["scope", "Phạm vi dịch vụ và cam kết", true], ["schedule", "Lịch triển khai dự kiến", true], ["payment_condition", "Điều kiện thanh toán theo hệ thống tài chính", true]] }),
      enrollment_state: "not_applicable", needs_info_note: null, created_by: M("tuan"), created_at: vn("2026-11-18", "10:35"), sent_at: vn("2026-11-18", "11:00"), received_at: vn("2026-11-18", "14:00"), completed_at: vn("2026-11-21", "17:30"), version: 4
    },
    {
      id: "hof_201", tenant_id: T, opportunity_id: OPP.o201, closure_id: CLO.o201, customer_id: CUS.hoangYen, order_link_id: "ord_201", status: "received", target_system: "lms", target_ref: null, receiver_member_id: M("my"),
      package: pkg({ buyer: "Trần Hoàng Yến", contact: "Trần Hoàng Yến", product: PRD.aiOwner, productName: "Khoá Ứng dụng AI cho chủ doanh nghiệp", sku: "AI-CDN", kind: "course", version: 1, quoteCode: "Q-201 / v1", commitments: ["8 buổi học trực tuyến", "Nhóm hỏi đáp 3 tháng"], terms: TERMS, scope: "Khoá học trực tuyến 8 buổi, bộ mẫu prompt theo ngành", schedule: "Lớp khai giảng 02/12/2026 (đổi lịch theo yêu cầu khách)", checklist: [["buyer_verified", "Thông tin người mua đã xác minh", true], ["scope", "Phạm vi dịch vụ và cam kết", true], ["schedule", "Lịch học dự kiến", true], ["payment_condition", "Điều kiện thanh toán theo hệ thống tài chính", true], ["enrollment", "Yêu cầu ghi danh gửi đào tạo (LMS)", false]] }),
      enrollment_state: "requested", needs_info_note: null, created_by: M("thao"), created_at: vn("2026-11-05", "11:05"), sent_at: vn("2026-11-05", "14:00"), received_at: vn("2026-11-06", "09:00"), completed_at: null, version: 4
    },
    {
      id: "hof_202", tenant_id: T, opportunity_id: OPP.o202, closure_id: CLO.o202, customer_id: CUS.quocBao, order_link_id: "ord_202", status: "not_sent", target_system: "lms", target_ref: null, receiver_member_id: null,
      package: pkg({ buyer: "Lê Quốc Bảo", contact: "Lê Quốc Bảo", product: PRD.tenX, productName: "Khoá 10X Sales", sku: "10X-SALES", kind: "course", version: 1, quoteCode: "Q-202 / v1", commitments: ["Quy trình bán hàng 4 bước", "Bài tập thực hành có chấm"], terms: TERMS, scope: "Khoá học 2 tháng, bài tập thực hành có chấm", schedule: null, checklist: [["buyer_verified", "Thông tin người mua đã xác minh", true], ["scope", "Phạm vi dịch vụ và cam kết", true], ["schedule", "Lịch học dự kiến", false], ["payment_condition", "Điều kiện thanh toán theo hệ thống tài chính", false], ["enrollment", "Yêu cầu ghi danh gửi đào tạo (LMS)", false]] }),
      enrollment_state: "waiting_payment", needs_info_note: null, created_by: M("duc"), created_at: vn("2026-11-20", "17:05"), sent_at: null, received_at: null, completed_at: null, version: 1
    },
    {
      id: "hof_190", tenant_id: T, opportunity_id: OPP.o190, closure_id: CLO.o190, customer_id: CUS.minhChau, order_link_id: null, status: "completed", target_system: "cskh", target_ref: null, receiver_member_id: M("my"),
      package: pkg({ buyer: "Võ Minh Châu", contact: "Võ Minh Châu", product: PRD.community, productName: "Gia hạn cộng đồng doanh nhân 12 tháng", sku: "CD-12T", kind: "membership", version: 1, quoteCode: "Q-090 / v1", commitments: ["Sinh hoạt định kỳ 12 tháng", "Kho tài liệu thành viên"], terms: TERMS, scope: "Thành viên cộng đồng 12 tháng", schedule: "Từ 10/12/2025 đến 10/12/2026", checklist: [["buyer_verified", "Thông tin người mua đã xác minh", true], ["scope", "Phạm vi dịch vụ và cam kết", true], ["schedule", "Thời hạn thành viên", true], ["payment_condition", "Điều kiện thanh toán theo hệ thống tài chính", true]] }),
      enrollment_state: "not_applicable", needs_info_note: null, created_by: M("thao"), created_at: vn("2025-12-10", "10:05"), sent_at: vn("2025-12-10", "11:00"), received_at: vn("2025-12-10", "15:00"), completed_at: vn("2025-12-12", "10:00"), version: 4
    }
  ];

  // ---------------- Đề xuất cập nhật giá (M19) ----------------
  const pcWorkshop = { product_id: PRD.workshop, proposed_price: "28000000", currency: "VND", effective_from: "2027-01-01" };
  const pc10x = { product_id: PRD.tenX, proposed_price: "7900000", currency: "VND", effective_from: "2026-12-01" };
  const price_change_requests: Row[] = [
    { id: "pcr_workshop_2027", tenant_id: T, ...pcWorkshop, reason: "Chi phí giảng viên và tài liệu thực hành tăng từ quý 1/2027 (minh hoạ)", status: "pending", requested_by: M("hung"), requested_at: vn("2026-11-20", "15:00"), decided_by: null, decided_at: null, decision_reason: null, version: 1 },
    { id: "pcr_10x_promo", tenant_id: T, ...pc10x, reason: "Đề xuất giảm giá niêm yết dịp cuối năm (minh hoạ)", status: "rejected", requested_by: M("hoa"), requested_at: vn("2026-11-10", "10:00"), decided_by: M("trung"), decided_at: vn("2026-11-11", "09:00"), decision_reason: "Giữ giá niêm yết; ưu đãi đi qua báo giá trong hạn mức giảm", version: 2 }
  ];

  // ---------------- Yêu cầu duyệt bổ sung ----------------
  const qv102v2 = qvs.find((v) => v.id === QV.q102v2);
  const approval_requests: Row[] = [
    {
      id: APR.q102v2, tenant_id: T, object_type: "quote_version", object_id: QV.q102v2, quote_id: QUO.q102, opportunity_id: OPP.o102, entity_version: 2, content_hash: qv102v2?.content_hash ?? null, tier: "none",
      title: "Q-102 / v2 · Công ty Minh An · giảm 5%", summary: { list: String(qv102v2?.subtotal ?? "80000000"), discount: String(qv102v2?.discount_total ?? "4000000"), net_before_tax: String(qv102v2?.net_before_tax ?? "76000000"), discount_pct: "5", auto: true },
      reason: "Ưu đãi khách đăng ký trong tháng 11", requested_by: M("minhanh"), requested_at: vn("2026-11-18", "15:00"), approver_member_ids: [], approver_role: null, status: "approved", decided_by: null, decided_at: vn("2026-11-18", "15:00"),
      decision_reason: "Tự duyệt theo hạn mức (giảm không vượt 5%, chính sách minh hoạ dp_taki_v1)", invalidated_reason: null, due_at: null, version: 2
    },
    {
      id: "apr_pcr_workshop", tenant_id: T, object_type: "price_change", object_id: "pcr_workshop_2027", quote_id: null, opportunity_id: null, entity_version: 1, content_hash: priceChangeHash(pcWorkshop), tier: "sales_director",
      title: "Đề xuất giá Workshop AI nội bộ 1 ngày: 25.000.000 → 28.000.000 từ 01/01/2027", summary: { product_id: PRD.workshop, current_price: "25000000", proposed_price: "28000000", currency: "VND", effective_from: "2027-01-01" },
      reason: price_change_requests[0].reason, requested_by: M("hung"), requested_at: vn("2026-11-20", "15:00"), approver_member_ids: [M("trung"), M("quang")], approver_role: "sales_director", status: "pending", decided_by: null, decided_at: null,
      decision_reason: null, invalidated_reason: null, due_at: vn("2026-11-27", "17:00"), version: 1
    },
    {
      id: "apr_pcr_10x", tenant_id: T, object_type: "price_change", object_id: "pcr_10x_promo", quote_id: null, opportunity_id: null, entity_version: 1, content_hash: priceChangeHash(pc10x), tier: "sales_director",
      title: "Đề xuất giá Khoá 10X Sales: 9.000.000 → 7.900.000 từ 01/12/2026", summary: { product_id: PRD.tenX, current_price: "9000000", proposed_price: "7900000", currency: "VND", effective_from: "2026-12-01" },
      reason: price_change_requests[1].reason, requested_by: M("hoa"), requested_at: vn("2026-11-10", "10:00"), approver_member_ids: [M("trung"), M("quang")], approver_role: "sales_director", status: "rejected", decided_by: M("trung"), decided_at: vn("2026-11-11", "09:00"),
      decision_reason: price_change_requests[1].decision_reason, invalidated_reason: null, due_at: null, version: 2
    }
  ];
  const approval_decisions: Row[] = [
    { id: "apd_pcr_10x", tenant_id: T, request_id: "apr_pcr_10x", decision: "rejected", reason: price_change_requests[1].decision_reason, entity_version: 1, content_hash: priceChangeHash(pc10x), decided_by: M("trung"), decided_at: vn("2026-11-11", "09:00"), outcome: "accepted" }
  ];

  // ---------------- Báo giá nháp Q-104 (OPP-104 An Phát): sản phẩm chưa cấu hình thuế ----------------
  const lines104: QuoteLineInput[] = [{ product_id: PRD.aiAgent, product_version: 1, product_name: "Triển khai AI Agent cho doanh nghiệp", quantity: "1", unit_price: "150000000", line_discount_pct: null, line_discount_amount: null, tax_rate: null, tax_configured: false }];
  const r104 = calculateQuote({ currency: "VND", lines: lines104 });
  const terms104 = { valid_until: "2026-12-20", payment_terms: "Thanh toán theo 3 giai đoạn nghiệm thu", terms: "Phạm vi theo đề xuất giải pháp; điều khoản minh hoạ (mô phỏng)" };
  const quotes: Row[] = [{ id: "quo_g5_104", tenant_id: T, code: "Q-104", opportunity_id: OPP.o104, customer_id: CUS.anPhat, currency: "VND", owner_id: M("minhanh"), current_version_id: "qv_g5_104_1", created_at: vn("2026-11-21", "10:00"), updated_at: vn("2026-11-21", "10:00"), version: 1 }];
  const quote_versions: Row[] = [{
    id: "qv_g5_104_1", tenant_id: T, quote_id: "quo_g5_104", version_no: 1, status: "draft", currency: "VND", order_discount_pct: null, order_discount_amount: null, subtotal: r104.subtotal, discount_total: r104.discount_total, discount_pct: r104.discount_pct, net_before_tax: r104.net_before_tax,
    tax_state: r104.tax_state, tax_amount: r104.tax_amount, total: r104.total, ...terms104, discount_reason: null, approval_tier: "none", content_hash: quoteContentHash({ currency: "VND", lines: lines104, ...terms104 }),
    prepared_by: M("minhanh"), submitted_at: null, approved_at: null, issued_at: null, issued_by: null, accepted_at: null, acceptance_evidence: null, cancelled_reason: null, supersedes_version_id: null, created_at: vn("2026-11-21", "10:00"), updated_at: vn("2026-11-21", "10:00"), version: 1
  }];
  const quote_lines: Row[] = r104.lines.map((l) => ({ id: `ql_qv_g5_104_1_${l.line_no}`, tenant_id: T, quote_version_id: "qv_g5_104_1", line_no: l.line_no, product_id: l.product_id, product_version: l.product_version, product_name: l.product_name, unit: "dự án", quantity: l.quantity, unit_price: l.unit_price, line_discount_pct: null, line_discount_amount: null, line_subtotal: l.line_subtotal, line_discount: l.line_discount, order_discount_alloc: l.order_discount_alloc, line_net: l.line_net, tax_state: l.tax_state, tax_rate: l.tax_rate, line_tax: l.line_tax }));

  return { order_links, payment_events, payment_snapshots, handoffs, price_change_requests, approval_requests, approval_decisions, quotes, quote_versions, quote_lines };
}

export const extraOrder: string[] = [];
