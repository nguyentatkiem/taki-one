/**
 * Cấu hình menu trái, nguồn duy nhất dùng chung cho web (components/shell.tsx, gắn icon theo key) và
 * GET /api/taki/v1/summary (trường nav cho vỏ TAKI ONE). Sửa menu thì chỉ sửa ở đây.
 * 40 màn S01-S40 theo nhóm menu của đặc tả (screen_contracts.json, trường nav).
 */
import type { Permission } from "./permissions";

export interface NavLeafDef { href: string; label: string; perms?: Permission[]; match?: RegExp }
export interface NavGroupDef { key: string; label: string; items: NavLeafDef[] }

export const NAV_GROUPS: NavGroupDef[] = [
  { key: "overview", label: "Tổng quan", items: [{ href: "/overview", label: "Tổng quan nhân sự", perms: ["overview.read"] }] },
  { key: "people", label: "Nhân sự", items: [
    { href: "/employees", label: "Danh sách nhân sự", perms: ["employee.read"], match: /^\/employees\/[^/]+$/ },
    { href: "/onboarding", label: "Tiếp nhận và thử việc", perms: ["onboarding.manage", "employee.read"] },
    { href: "/contracts", label: "Hợp đồng và hồ sơ", perms: ["contract.read"] },
    { href: "/offboarding", label: "Nghỉ việc và bàn giao", perms: ["offboarding.manage", "employee.read"] },
    { href: "/me", label: "Cổng nhân viên", perms: ["self.portal"] }
  ] },
  { key: "org", label: "Tổ chức", items: [{ href: "/organization", label: "Cơ cấu và định biên", perms: ["org.read"] }] },
  { key: "time", label: "Chấm công", items: [
    { href: "/attendance", label: "Tổng quan chấm công", perms: ["time.read"] },
    { href: "/attendance/events", label: "Nhật ký chấm công gốc", perms: ["time.read", "audit.read"] },
    { href: "/attendance/exceptions", label: "Ngoại lệ và giải trình", perms: ["time.read", "self.portal"] },
    { href: "/clock", label: "Chấm công di động", perms: ["self.portal"] },
    { href: "/overtime", label: "Làm thêm và công tác", perms: ["time.read", "self.portal"] },
    { href: "/timesheets", label: "Bảng công tháng", perms: ["time.read", "self.portal"] },
    { href: "/time-periods", label: "Khoá kỳ công", perms: ["time.read", "time.close"] }
  ] },
  { key: "shifts", label: "Ca làm", items: [
    { href: "/shifts", label: "Thư viện ca và quy tắc", perms: ["time.read"] },
    { href: "/rosters", label: "Xếp ca và đổi ca", perms: ["time.read", "roster.manage"] }
  ] },
  { key: "leave", label: "Nghỉ phép", items: [{ href: "/leave", label: "Nghỉ phép và số dư", perms: ["time.read", "self.portal"] }] },
  { key: "payroll", label: "Tính lương", items: [
    { href: "/payroll/runs", label: "Kỳ tính lương", perms: ["payroll.read"], match: /^\/payroll\/runs\// },
    { href: "/payroll/validation", label: "Đối soát và kiểm tra", perms: ["payroll.read"] },
    { href: "/payroll/approval", label: "Phê duyệt và khoá", perms: ["payroll.read"] },
    { href: "/payments", label: "Chi trả và đối soát", perms: ["payroll.read", "treasury.reconcile"] },
    { href: "/payslips", label: "Phiếu lương và khiếu nại", perms: ["payroll.read", "ticket.handle", "self.portal"] },
    { href: "/compensation", label: "Cơ cấu thu nhập", perms: ["comp.read"] },
    { href: "/variable-pay", label: "Thưởng và hoa hồng", perms: ["variable_pay.manage", "variable_pay.approve", "payroll.read"] },
    { href: "/payroll/policies", label: "Chính sách và công thức", perms: ["payroll.read", "policy.manage"] }
  ] },
  { key: "statutory", label: "Thuế & BH", items: [
    { href: "/statutory-rules", label: "Bộ quy tắc thuế và BH", perms: ["statutory.read", "rulepack.manage", "rulepack.review"] },
    { href: "/tax-insurance", label: "Hồ sơ thuế, BH, người phụ thuộc", perms: ["statutory.read"] }
  ] },
  { key: "performance", label: "Hiệu suất", items: [
    { href: "/performance/strategy", label: "Chiến lược và OKR", perms: ["performance.read", "self.portal"] },
    { href: "/performance/metrics", label: "Thư viện KPI", perms: ["performance.read"] },
    { href: "/performance/scorecards", label: "Giao KPI và cam kết", perms: ["performance.read", "self.portal"] },
    { href: "/performance/checkins", label: "Check-in và bằng chứng", perms: ["performance.read", "self.portal"] },
    { href: "/performance/reviews", label: "Đánh giá và 360", perms: ["performance.read", "self.portal"] },
    { href: "/performance/calibration", label: "Hiệu chỉnh đánh giá", perms: ["calibration.decide", "performance.manage"] }
  ] },
  { key: "development", label: "Phát triển", items: [{ href: "/development", label: "Năng lực và phát triển", perms: ["performance.read", "development.manage", "self.portal"] }] },
  { key: "agents", label: "AI Agent", items: [{ href: "/agents", label: "AI Agent và cải tiến", perms: ["agent.read"] }] },
  { key: "reports", label: "Báo cáo", items: [{ href: "/analytics", label: "Phân tích nguồn lực và chi phí", perms: ["analytics.read"] }] },
  { key: "admin", label: "Quản trị", items: [
    { href: "/approvals", label: "Hộp phê duyệt và uỷ quyền", perms: ["approval.read"] },
    { href: "/settings", label: "Quản trị và bảo vệ dữ liệu", perms: ["settings.read", "audit.read", "privacy.manage"] }
  ] }
];
