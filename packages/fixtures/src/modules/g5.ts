/**
 * Fixtures bổ sung của nhóm G5 (xem docs/DEV_GUIDE.md). Toàn bộ là dữ liệu minh hoạ.
 * - Quy chế hoa hồng hợp đồng doanh nghiệp (2% doanh thu đã thu) + nguồn giao dịch CRM tháng 11:
 *   NV003 thu 200tr (đủ điều kiện), 20tr đang giữ (hold, loại trừ), 80tr mới ký chưa thu (booked, loại trừ),
 *   hoàn trả 20tr của khoản đang giữ (không trừ lại lần nữa); NV004 thu 60tr, hoàn 15tr cùng kỳ (trừ theo giao dịch gốc);
 *   NV005 thu 40tr ngày 20/11, owner CRM đổi sang NV006 từ 25/11 (giữ attribution phiên bản 1 tại ngày thu);
 *   NV005 hoàn 10tr của giao dịch kỳ 10 (điều chỉnh liên kết, chỉ trừ phần hoa hồng đã tính).
 * - Lịch sử trao đổi của khiếu nại phiếu lương + khiếu nại "Phụ cấp chưa khớp" của NV001 đang chờ C&B.
 */
import { vn, type Row } from "../util";
import { LE, T } from "../world";

export const extraOrder: string[] = ["vp_source_transactions", "bonus_simulations", "variable_pay_batches", "payment_exports", "payment_import_rows", "payslip_publications", "ticket_messages"];

const SCHEME = "vps_comm_b2b";

function txn(p: { ref: string; emp: string; kind: "booked" | "collected" | "refund"; amount: number; period: string; on: string; original?: string; hold?: string; customer?: string; version?: number; validFrom?: string; reason?: string }): Row {
  const v = p.version ?? 1;
  return {
    id: `vpt_${p.ref.toLowerCase().replace(/[^a-z0-9]/g, "")}_${v}`,
    tenant_id: T,
    legal_entity_id: LE,
    scheme_id: SCHEME,
    external_ref: p.ref,
    attribution_version: v,
    attribution_valid_from: p.validFrom ?? `${p.period}-01`,
    attribution_reason: p.reason ?? null,
    employment_id: p.emp,
    txn_kind: p.kind,
    amount: String(p.amount),
    currency: "VND",
    period: p.period,
    occurred_on: p.on,
    original_ref: p.original ?? null,
    hold: Boolean(p.hold),
    hold_reason: p.hold ?? null,
    customer_label: p.customer ?? null,
    import_batch_id: "imp_crm_2026_11",
    injection_flags: [],
    created_by: "usr_trang",
    created_at: vn("2026-12-01", "08:30")
  };
}

export function tables(): Record<string, Row[]> {
  const schemes: Row[] = [
    {
      id: SCHEME, tenant_id: T, legal_entity_id: LE, code: "COMM_B2B", name: "Hoa hồng hợp đồng doanh nghiệp (doanh thu đã thu)", kind: "commission", revision: 1,
      rules: {
        basis: "collected_revenue", rate: "0.02",
        hold_policy: "Khoản giữ (hold) loại khỏi tính hoa hồng; hoàn trả của khoản đang giữ không trừ lại",
        clawback: "Đơn hoàn trả tạo điều chỉnh liên kết giao dịch gốc, chỉ trừ phần hoa hồng đã tính",
        attribution: "Theo owner CRM có hiệu lực tại ngày thu tiền; đổi owner tạo phiên bản attribution mới",
        source: "CRM (giả lập)"
      },
      cap: null, source: "Quy chế hoa hồng hợp đồng doanh nghiệp v1 (minh hoạ)", status: "active", valid_from: "2026-10-01", valid_to: null, created_at: vn("2026-09-25"), version: 1
    }
  ];
  const txns: Row[] = [
    txn({ ref: "CRM-202610-000098", emp: "emp_nv005", kind: "collected", amount: 30_000_000, period: "2026-10", on: "2026-10-20", customer: "Khách hàng minh hoạ D" }),
    txn({ ref: "CRM-202611-000123", emp: "emp_nv003", kind: "collected", amount: 200_000_000, period: "2026-11", on: "2026-11-12", customer: "Khách hàng minh hoạ A" }),
    txn({ ref: "CRM-202611-000124", emp: "emp_nv003", kind: "collected", amount: 20_000_000, period: "2026-11", on: "2026-11-18", hold: "Khách đang khiếu nại chất lượng; giữ theo điều 5 quy chế", customer: "Khách hàng minh hoạ B" }),
    txn({ ref: "CRM-202611-000125", emp: "emp_nv003", kind: "booked", amount: 80_000_000, period: "2026-11", on: "2026-11-25", customer: "Khách hàng minh hoạ C" }),
    txn({ ref: "CRM-202611-000126", emp: "emp_nv003", kind: "refund", amount: -20_000_000, period: "2026-11", on: "2026-11-28", original: "CRM-202611-000124", customer: "Khách hàng minh hoạ B" }),
    txn({ ref: "CRM-202611-000140", emp: "emp_nv004", kind: "collected", amount: 60_000_000, period: "2026-11", on: "2026-11-06", customer: "Khách hàng minh hoạ E" }),
    txn({ ref: "CRM-202611-000141", emp: "emp_nv004", kind: "refund", amount: -15_000_000, period: "2026-11", on: "2026-11-21", original: "CRM-202611-000140", customer: "Khách hàng minh hoạ E" }),
    txn({ ref: "CRM-202611-000150", emp: "emp_nv005", kind: "collected", amount: 40_000_000, period: "2026-11", on: "2026-11-20", customer: "Khách hàng minh hoạ F" }),
    txn({ ref: "CRM-202611-000150", emp: "emp_nv006", kind: "collected", amount: 40_000_000, period: "2026-11", on: "2026-11-20", customer: "Khách hàng minh hoạ F", version: 2, validFrom: "2026-11-25", reason: "Chuyển khách hàng do tái phân vùng (sau ngày thu tiền)" }),
    txn({ ref: "CRM-202611-000152", emp: "emp_nv005", kind: "refund", amount: -10_000_000, period: "2026-11", on: "2026-11-15", original: "CRM-202610-000098", customer: "Khách hàng minh hoạ D" })
  ];
  const imports: Row[] = [
    { id: "imp_crm_2026_11", tenant_id: T, legal_entity_id: LE, kind: "crm_transactions", file_name: "crm-giao-dich-minh-hoa-2026-11.csv", file_hash: "sha256:crm202611demo", mapping_version: "crm_generic_v1", date_format: "YYYY-MM-DD", status: "committed", total_rows: txns.length, ok_rows: txns.length, error_rows: 0, errors: [], preview: [], created_by: "usr_trang", created_at: vn("2026-12-01", "08:25"), committed_at: vn("2026-12-01", "08:30") }
  ];
  const tickets: Row[] = [
    { id: "tkt_nv001_10", tenant_id: T, employment_id: "emp_nv001", payslip_id: "ps_run_2026_10_reg_1_nv001", line_code: "ALW_ROLE", subject: "Phụ cấp chưa khớp", body: "Phụ cấp chức danh trên phiếu khác với thoả thuận khi nhận việc, nhờ C&B kiểm tra giúp em.", status: "open", assigned_to: null, resolution: null, adjustment_id: null, created_by: "usr_linh", created_at: vn("2026-12-01", "10:05"), updated_at: vn("2026-12-01", "10:05"), version: 1, due_at: vn("2026-12-04", "17:00") }
  ];
  const msg = (id: string, ticket: string, author: string, kind: "employee" | "cb" | "system", body: string, at: string, status_after: string | null): Row => ({ id, tenant_id: T, ticket_id: ticket, author_id: author, author_kind: kind, body, status_after, injection_flags: [], created_at: at });
  const messages: Row[] = [
    msg("tm_nv012_1", "tkt_nv012_10", "emp:emp_nv012", "employee", "Em làm ở văn phòng khách hàng ngày 08/10, phiếu lương có tính đủ công ngày này không ạ?", vn("2026-11-05", "20:00"), "open"),
    msg("tm_nv012_2", "tkt_nv012_10", "usr_trang", "cb", "C&B đã tiếp nhận, đang đối chiếu bảng công và đề nghị sửa công.", vn("2026-11-06", "08:30"), "in_progress"),
    msg("tm_nv012_3", "tkt_nv012_10", "usr_trang", "cb", "Đã tính đủ 480 phút theo đề nghị sửa công được duyệt 09/10. Không phát sinh điều chỉnh.", vn("2026-11-06", "10:00"), "resolved"),
    msg("tm_nv050_1", "tkt_nv050_10", "emp:emp_nv050", "employee", "Ngày 30/10 em về lúc 17:41 nhưng phiếu lương trừ 30 phút.", vn("2026-11-21", "09:00"), "open"),
    msg("tm_nv050_2", "tkt_nv050_10", "usr_trang", "cb", "C&B đã tiếp nhận; log chấm công về sau khi khoá kỳ, đang đối chiếu điều chỉnh công.", vn("2026-11-21", "11:00"), "in_progress"),
    msg("tm_nv001_1", "tkt_nv001_10", "usr_linh", "employee", "Phụ cấp chức danh trên phiếu khác với thoả thuận khi nhận việc, nhờ C&B kiểm tra giúp em.", vn("2026-12-01", "10:05"), "open")
  ];
  return {
    variable_pay_schemes: schemes,
    import_batches: imports,
    vp_source_transactions: txns,
    payroll_tickets: tickets,
    ticket_messages: messages
  };
}
