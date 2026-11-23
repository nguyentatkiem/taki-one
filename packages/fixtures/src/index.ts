/**
 * Bộ fixtures minh hoạ (demo mode + test). Không phải dữ liệu thật của doanh nghiệp hay người lao động nào.
 * Xương sống (world/time/payroll) dựng tất định bằng chính engine của @taki/domain; module nhóm (modules/gN.ts) bổ sung.
 */
import { buildEmployees, worldTables, userTables, T, BETA, LE } from "./world";
import { buildTime } from "./time";
import { buildPayroll } from "./payroll";
import { CORE_ORDER } from "./order";
import { MODULES } from "./modules";
import { vn, type Row } from "./util";

export * from "./util";
export { DEMO_LOGINS, DEMO_USERS, T as TENANT, BETA as TENANT_BETA, LE as LEGAL_ENTITY, LE_LAB, UNITS, POSITIONS } from "./world";
export { TEMPLATES, PERIODS } from "./time";
export { RULE_PACKS, POLICY, RULE_PACK_DATA_H2 } from "./payroll";

export interface FixtureSet {
  tables: Record<string, Row[]>;
  order: string[];
}

function opsTables(): Record<string, Row[]> {
  const c = vn("2026-01-05");
  const con = (id: string, kind: string, name: string, provider: string, mode: string, verified: boolean, status: string, capability: Record<string, unknown>, extra: Row = {}) => ({ id, tenant_id: T, legal_entity_id: LE, kind, name, provider, mode, verified, capability, status, secret_ref: null, owner: "usr_huy", last_test_at: verified ? vn("2026-11-30", "08:00") : null, last_sync_at: null, checkpoint: null, created_at: c, version: 1, ...extra });
  return {
    connectors: [
      con("con_dev_hn", "attendance_device", "Máy chấm công Hà Nội", "Bộ chuyển đổi thiết bị (giả lập)", "mock", true, "healthy", { read: true, import: true, replay: true, direction: "explicit", timestamp_precision: "second", timezone: "Asia/Ho_Chi_Minh", push_webhook: true }, { last_sync_at: vn("2026-12-02", "09:15"), checkpoint: "seq:48211" }),
      con("con_dev_hcm", "attendance_device", "Máy chấm công TP.HCM", "Bộ chuyển đổi thiết bị (giả lập)", "mock", true, "offline", { read: true, import: true, replay: true, direction: "unknown", timestamp_precision: "minute", timezone: "Asia/Ho_Chi_Minh" }, { last_sync_at: vn("2026-12-01", "18:00"), checkpoint: "seq:11873" }),
      con("con_mobile", "attendance_device", "Ứng dụng di động chấm công", "Nội bộ", "live", true, "healthy", { read: true, offline_queue: true, location: "chỉ khi bấm chấm công", biometric: false }, { last_sync_at: vn("2026-12-02", "08:31") }),
      con("con_csv", "csv_import", "Nhập Excel/CSV có xem trước", "Nội bộ", "file", true, "healthy", { preview: true, commit: true, formula_injection_guard: true, date_format_required: true }),
      con("con_sso", "sso", "Đăng nhập một lần (SSO)", "Chưa chọn nhà cung cấp", "mock", false, "not_configured", { oidc: "chưa xác minh", mfa: "chưa xác minh" }),
      con("con_crm", "crm", "CRM doanh thu đã thu (nguồn hoa hồng)", "CRM giả lập", "mock", true, "healthy", { read: true, collected_revenue: true, owner_history: true }, { last_sync_at: vn("2026-12-01", "23:00") }),
      con("con_erp", "erp", "Kế toán / ERP (bút toán lương)", "Chưa kết nối", "mock", false, "not_configured", { journal_export: "file nháp" }),
      con("con_bank_file", "bank_file", "Tệp chi lương ngân hàng (CSV chung)", "Mẫu tệp chung (minh hoạ)", "file", true, "healthy", { export: true, statement_import: true, status_api: false, submit: false }),
      con("con_bank_api", "bank_api", "API ngân hàng", "Chưa có hợp đồng", "mock", false, "not_configured", { submit: false, status: false }),
      con("con_esign", "e_sign", "Ký điện tử hợp đồng", "Chưa cấu hình", "mock", false, "not_configured", { sign: false, note: "Chưa xác minh; chỉ xuất bản nháp, không hiển thị đã ký" }),
      con("con_tax", "tax", "Nộp tờ khai thuế", "Chưa kết nối", "mock", false, "not_configured", { export_draft: true, submit: false }),
      con("con_si", "insurance", "Hồ sơ bảo hiểm xã hội", "Chưa kết nối", "mock", false, "not_configured", { export_draft: true, submit: false }),
      con("con_lms", "lms", "Hệ thống học tập (LMS)", "Chưa kết nối", "mock", false, "not_configured", { read_completion: "giả lập" })
    ],
    automation_freezes: [],
    notifications: [
      { id: "ntf_linh_payslip_10", tenant_id: T, user_id: "usr_linh", kind: "payslip_published", title: "Đã có phiếu lương tháng 10/2026", body: "Mở cổng nhân viên để xem chi tiết.", link: "/me", read_at: vn("2026-11-05", "20:10"), created_at: vn("2026-11-05", "08:00") },
      { id: "ntf_minh_run_11", tenant_id: T, user_id: "usr_minh", kind: "approval_assigned", title: "Bảng lương tháng 11/2026 chờ kiểm tra", body: null, link: "/payroll/validation", read_at: null, created_at: vn("2026-12-01", "16:05") }
    ]
  };
}

export function buildFixtures(): FixtureSet {
  const emps = buildEmployees();
  const tables: Record<string, Row[]> = {};
  const merge = (src: Record<string, Row[]>) => {
    for (const [k, rows] of Object.entries(src)) (tables[k] ??= []).push(...rows);
  };
  merge(worldTables(emps));
  merge(userTables());
  merge(opsTables());
  const time = buildTime(emps);
  merge(time.tables);
  merge(buildPayroll(emps, time));
  for (const m of MODULES) merge(m.tables());
  const order = [...CORE_ORDER, ...MODULES.flatMap((m) => m.extraOrder)];
  const missing = Object.keys(tables).filter((t) => !order.includes(t));
  if (missing.length) throw new Error(`Fixtures có bảng không nằm trong thứ tự chèn: ${missing.join(", ")}`);
  return { tables, order };
}
