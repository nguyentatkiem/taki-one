/**
 * Menu trái của giao diện nhân viên: MỘT nguồn dùng chung cho web (components/shell.tsx, thêm icon/badge/match)
 * và API (GET /api/taki/v1/summary trường `nav` cho vỏ TAKI ONE). Sửa menu thì sửa ở đây.
 */
import type { Permission } from "./permissions";

export interface NavConfigItem {
  href: string;
  label: string;
  /** Có ít nhất một quyền trong danh sách thì mục hiện; rỗng/không có thì luôn hiện. */
  perms?: Permission[];
  /** Mục "Quản trị" đổi đích theo quyền: có acl.inspect hoặc audit.read thì dùng `href`, không thì dùng `altHref`. */
  altHref?: { path: string; unless: Permission[] };
}

export const NAV_GROUP_LABEL = "Kênh đối tác";

export const NAV_CONFIG: NavConfigItem[] = [
  { href: "/dashboard", label: "Tổng quan", perms: ["dashboard.read"] },
  { href: "/partners", label: "Đối tác", perms: ["partner.read", "application.review"] },
  { href: "/programs", label: "Chương trình", perms: ["program.read"] },
  { href: "/campaigns", label: "Công cụ giới thiệu", perms: ["program.read", "link.manage"] },
  { href: "/leads", label: "Lead và ghi nhận", perms: ["lead.read", "attribution.read"] },
  { href: "/orders", label: "Đơn và hoa hồng", perms: ["order.read", "commission.read"] },
  { href: "/periods", label: "Đối soát", perms: ["statement.read", "dispute.read", "period.manage"] },
  { href: "/payouts", label: "Chi trả", perms: ["payout.read"] },
  { href: "/performance", label: "Chất lượng kênh", perms: ["report.read", "risk.read"] },
  { href: "/assistant", label: "Trợ lý AI", perms: ["ai.use"] },
  { href: "/admin/permissions", label: "Quản trị", perms: ["acl.inspect", "audit.read", "admin.integrations", "admin.ops", "source.ingest"], altHref: { path: "/admin/integrations", unless: ["acl.inspect", "audit.read"] } }
];

export function navHref(item: NavConfigItem, can: (p: Permission) => boolean): string {
  if (item.altHref && !item.altHref.unless.some((p) => can(p))) return item.altHref.path;
  return item.href;
}

export function navVisible(item: NavConfigItem, can: (p: Permission) => boolean): boolean {
  return !item.perms || item.perms.some((p) => can(p));
}

/** Payload `nav` cho vỏ TAKI ONE (BRIDGE_CONTRACT mục 4). `can` bỏ trống = trả đầy đủ. */
export function navForShell(can?: (p: Permission) => boolean): { group: string; items: { label: string; path: string }[] }[] {
  const all = () => true;
  const c = can ?? all;
  const items = NAV_CONFIG.filter((i) => (can ? navVisible(i, c) : true)).map((i) => ({ label: i.label, path: navHref(i, c) }));
  return items.length ? [{ group: NAV_GROUP_LABEL, items }] : [];
}
