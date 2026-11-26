/**
 * RBAC (docs/01_product.md mục 3): quyền = action + resource + tenant + pháp nhân + đơn vị + phạm vi trường + thời gian.
 * Danh sách quyền theo vai trò ở đây; phạm vi đơn vị/bản thân nằm ở membership (scope_mode, unit_ids, employment_id)
 * và được server áp cho đọc, tìm kiếm, xuất, AI và job. UI chỉ ẩn/khoá nút; server luôn kiểm tra lại.
 * Trường nhạy cảm: comp.read (tiền lương cá nhân), pii.read (CCCD, địa chỉ, giấy tờ), bank.read (token/4 số cuối, không bao giờ số thô).
 * IT admin không mặc nhiên xem lương (T003); quản lý không mặc nhiên xem lương/thuế/ngân hàng (T002).
 */
export const PERMISSIONS = [
  "overview.read", "overview.payroll_aggregate", "report.export",
  "org.read", "org.propose", "org.approve",
  "employee.read", "employee.edit", "employee.import",
  "pii.read", "pii.export", "comp.read", "comp.propose", "comp.approve", "bank.read", "beneficiary.change",
  "contract.read", "contract.manage", "onboarding.manage", "offboarding.manage",
  "self.portal",
  "approval.read", "approval.decide", "delegation.manage",
  "time.read", "time.review", "time.close", "time.ingest", "shift.manage", "roster.manage", "roster.publish",
  "leave.approve", "overtime.approve",
  "payroll.read", "payroll.calculate", "payroll.check", "payroll.approve", "payroll.lock", "payroll.export", "treasury.reconcile",
  "policy.manage", "rulepack.manage", "rulepack.review", "statutory.read", "statutory.manage", "filing.manage",
  "variable_pay.manage", "variable_pay.approve", "payslip.publish", "ticket.handle",
  "performance.read", "performance.manage", "scorecard.manage", "review.manage", "calibration.decide", "development.manage",
  "analytics.read", "analytics.cost",
  "agent.read", "agent.run", "agent.review", "automation.freeze", "automation.unfreeze",
  "settings.read", "settings.manage", "access.manage", "connector.manage",
  "audit.read", "privacy.manage"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface RoleDef {
  label: string;
  description: string;
  /** Phạm vi mặc định khi gán vai trò (membership có thể thu hẹp thêm). */
  default_scope: "entity" | "units" | "self";
  permissions: Permission[];
}

const SELF: Permission[] = ["self.portal"];

export const ROLES: Record<string, RoleDef> = {
  employee: { label: "Nhân viên", description: "Xem công, lịch, phép, phiếu lương của bản thân; tạo yêu cầu; phản hồi KPI", default_scope: "self", permissions: [...SELF] },
  manager: {
    label: "Quản lý", description: "Đội được giao theo hiệu lực: xếp ca, xem công, duyệt phép/OT, coaching, đánh giá; không mặc nhiên xem lương", default_scope: "units",
    permissions: [...SELF, "overview.read", "employee.read", "org.read", "approval.read", "approval.decide", "delegation.manage", "time.read", "time.review", "roster.manage", "roster.publish", "leave.approve", "overtime.approve", "performance.read", "scorecard.manage", "review.manage", "development.manage", "analytics.read", "agent.read", "agent.run"]
  },
  hr_ops: {
    label: "HR nghiệp vụ", description: "Hồ sơ, tổ chức, hợp đồng, onboarding/offboarding, chấm công; quyền lương mở riêng theo nhiệm vụ", default_scope: "entity",
    permissions: [...SELF, "overview.read", "report.export", "org.read", "org.propose", "employee.read", "employee.edit", "employee.import", "pii.read", "contract.read", "contract.manage", "onboarding.manage", "offboarding.manage", "approval.read", "approval.decide", "delegation.manage", "time.read", "time.review", "time.close", "shift.manage", "roster.manage", "roster.publish", "leave.approve", "overtime.approve", "performance.read", "performance.manage", "scorecard.manage", "review.manage", "calibration.decide", "development.manage", "analytics.read", "agent.read", "agent.run", "agent.review", "statutory.read"]
  },
  cb_maker: {
    label: "C&B / Người lập bảng lương", description: "Tính thử, rà soát, tạo đề nghị; không tự duyệt lô mình lập", default_scope: "entity",
    permissions: [...SELF, "overview.read", "overview.payroll_aggregate", "report.export", "org.read", "employee.read", "comp.read", "comp.propose", "bank.read", "beneficiary.change", "contract.read", "approval.read", "approval.decide", "time.read", "time.close", "payroll.read", "payroll.calculate", "policy.manage", "rulepack.manage", "statutory.read", "statutory.manage", "variable_pay.manage", "payslip.publish", "ticket.handle", "performance.read", "analytics.read", "analytics.cost", "agent.read", "agent.run"]
  },
  checker: {
    label: "Kế toán / Người kiểm tra", description: "Kiểm tra tổng, xuất tệp ngân hàng, nhập kết quả, đối soát; quyền gửi tiền tách riêng", default_scope: "entity",
    permissions: [...SELF, "overview.read", "overview.payroll_aggregate", "org.read", "employee.read", "comp.read", "bank.read", "approval.read", "approval.decide", "time.read", "payroll.read", "payroll.check", "payroll.export", "treasury.reconcile", "rulepack.review", "statutory.read", "filing.manage", "analytics.read", "analytics.cost", "agent.read"]
  },
  final_approver: {
    label: "Người duyệt cuối", description: "Duyệt đúng pháp nhân và ngưỡng tiền trên phiên bản có hash; không sửa số khi duyệt", default_scope: "entity",
    permissions: [...SELF, "overview.read", "overview.payroll_aggregate", "org.read", "employee.read", "comp.read", "comp.approve", "approval.read", "approval.decide", "payroll.read", "payroll.approve", "payroll.lock", "variable_pay.approve", "statutory.read", "analytics.read", "analytics.cost", "agent.read"]
  },
  ceo: {
    label: "CEO / Lãnh đạo", description: "Dashboard, định biên, báo cáo tổng hợp; dữ liệu cá nhân chi tiết theo quyền cụ thể", default_scope: "entity",
    permissions: [...SELF, "overview.read", "overview.payroll_aggregate", "report.export", "org.read", "org.approve", "employee.read", "approval.read", "approval.decide", "performance.read", "calibration.decide", "analytics.read", "analytics.cost", "agent.read", "agent.run"]
  },
  it_admin: {
    label: "IT / Quản trị hệ thống", description: "SSO, vai trò, kết nối, sức khoẻ hệ thống; không mặc nhiên đọc lương", default_scope: "entity",
    permissions: [...SELF, "org.read", "employee.read", "time.ingest", "settings.read", "settings.manage", "access.manage", "connector.manage", "automation.freeze", "automation.unfreeze", "agent.read"]
  },
  auditor: {
    label: "Kiểm toán / Bảo vệ dữ liệu", description: "Chỉ đọc có mục đích: audit, truy vết, lưu trữ và yêu cầu dữ liệu; xuất có kiểm soát", default_scope: "entity",
    permissions: [...SELF, "org.read", "employee.read", "settings.read", "audit.read", "privacy.manage", "agent.read", "automation.freeze"]
  }
};

export function permissionsForRoles(roles: string[]): Set<Permission> {
  const s = new Set<Permission>();
  for (const r of roles) for (const p of ROLES[r]?.permissions ?? []) s.add(p);
  return s;
}

/** Quyền agent không bao giờ có, dù người yêu cầu có (docs/03_agents_playbooks.md mục 2, T101, T102). */
export const AGENT_FORBIDDEN_TOOLS = ["approve_payroll", "lock_payroll", "submit_bank_transfer", "export_bank_file", "terminate_employment", "change_role", "grant_access", "raise_budget", "generic_sql", "shell", "network_write"] as const;
