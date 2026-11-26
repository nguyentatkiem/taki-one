import type { Permission } from "./permissions";

/**
 * Menu trái của giao diện nội bộ: MỘT nguồn dùng chung cho web (components/shell.tsx, trang "Thêm")
 * và cầu nối TAKI ONE (trường `nav` của GET /api/taki/v1/summary). Sửa menu thì sửa ở đây.
 * Biểu tượng, regex nhận biết mục đang mở và huy hiệu đếm là việc riêng của web, khoá theo `href`.
 * Menu web hiện là một danh sách phẳng, không chia nhóm: cầu nối gói tất cả vào một nhóm tên NAV_GROUP_LABEL.
 */
export const NAV_GROUP_LABEL = "Giao dịch";

export interface NavEntry { href: string; label: string; perms?: Permission[] }

export const NAV_ENTRIES: NavEntry[] = [
  { href: "/dashboard", label: "Tổng quan", perms: ["dashboard.read"] },
  { href: "/orders", label: "Đơn hàng", perms: ["order.read"] },
  { href: "/contracts", label: "Hợp đồng", perms: ["contract.read"] },
  { href: "/approvals", label: "Phê duyệt", perms: ["approval.decide", "order.adjust.request", "refund.request", "contract.draft", "schedule.manage", "bank_account.propose"] },
  { href: "/payments", label: "Thu tiền", perms: ["receipt.read", "payment_request.create"] },
  { href: "/reconciliation", label: "Đối soát", perms: ["reconcile.run", "exception.manage"] },
  { href: "/receivables", label: "Công nợ", perms: ["ar.read"] },
  { href: "/refunds", label: "Hoàn tiền", perms: ["refund.request", "refund.execute", "dispute.manage", "approval.decide"] },
  { href: "/invoices", label: "Chứng từ", perms: ["invoice.request", "invoice.manage"] },
  { href: "/handoff", label: "Bàn giao", perms: ["fulfillment.read"] },
  { href: "/assistant", label: "Trợ lý AI", perms: ["ai.use"] },
  { href: "/admin/policies", label: "Quản trị", perms: ["admin.policies", "admin.integrations", "admin.roles", "audit.read", "approval.decide"] }
];

/** Lọc mục theo quyền, cùng luật với menu web (có ít nhất một quyền trong `perms`; không có `perms` thì luôn hiện). */
export function filterNavEntries(can: (p: Permission) => boolean): NavEntry[] {
  return NAV_ENTRIES.filter((i) => !i.perms || i.perms.some((p) => can(p)));
}
