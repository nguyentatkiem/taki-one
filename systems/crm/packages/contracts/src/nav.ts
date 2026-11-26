/**
 * Menu trái của TAKI CRM, MỘT nguồn dùng chung cho web (components/shell.tsx, thêm icon và regex nhận diện trang đang mở)
 * và API (GET /api/taki/v1/summary, trường nav cho khung TAKI ONE). Sửa menu thì sửa ở đây.
 */
import type { Permission } from "./permissions";

export interface NavConfigItem { href: string; label: string; perms: Permission[] }
export interface NavConfigGroup { group: string; items: { label: string; path: string }[] }

export const NAV_GROUP_LABEL = "Điều hành bán hàng";

export const NAV_CONFIG: NavConfigItem[] = [
  { href: "/dashboard", label: "Tổng quan", perms: ["report.self", "report.team", "report.org"] },
  { href: "/workspace", label: "Bàn làm việc", perms: ["lead.accept", "activity.use", "handoff.receive"] },
  { href: "/leads", label: "Lead", perms: ["lead.read", "lead.create", "lead.import"] },
  { href: "/customers", label: "Khách hàng", perms: ["customer.read"] },
  { href: "/pipeline", label: "Pipeline", perms: ["opportunity.read"] },
  { href: "/activities", label: "Hoạt động", perms: ["activity.use"] },
  { href: "/inbox", label: "Hộp thư", perms: ["inbox.read"] },
  { href: "/quotes", label: "Báo giá", perms: ["quote.create", "quote.approve", "payment.read", "product.read"] },
  { href: "/reports", label: "Báo cáo", perms: ["report.team", "report.org", "report.marketing", "report.self"] },
  { href: "/assistant", label: "Trợ lý AI", perms: ["ai.use"] },
  { href: "/admin", label: "Quản trị", perms: ["admin.roles", "admin.integrations", "admin.security", "admin.backup", "agent.configure", "agent.approve", "agent.propose", "pipeline.configure", "routing.manage", "scoring.manage", "audit.read", "data.export", "member.offboard", "webhook.replay"] },
];

/** Menu theo nhóm cho vỏ TAKI ONE; can = hàm kiểm quyền (bỏ trống thì trả đầy đủ). Giống quy tắc visibleNav của web. */
export function navGroups(can?: (p: Permission) => boolean): NavConfigGroup[] {
  const items = NAV_CONFIG.filter((i) => !can || i.perms.some((p) => can(p))).map((i) => ({ label: i.label, path: i.href }));
  return items.length ? [{ group: NAV_GROUP_LABEL, items }] : [];
}
