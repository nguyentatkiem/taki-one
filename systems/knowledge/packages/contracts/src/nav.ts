/**
 * Menu trái dùng chung giữa web (components/shell.tsx) và api (GET /api/taki/v1/summary, trường nav).
 * Sửa menu ở đây thì cả hai nơi cùng đổi; biểu tượng, huy hiệu, regex "đang ở mục" vẫn nằm ở web.
 */
import type { Permission } from "./permissions";

export interface NavEntry { href: string; label: string; perms?: Permission[] }

export const NAV_GROUP_LABEL = "Kho tri thức";

export const NAV_ENTRIES: NavEntry[] = [
  { href: "/dashboard", label: "Tổng quan", perms: ["dashboard.read"] },
  { href: "/library", label: "Kho tài liệu", perms: ["doc.read"] },
  { href: "/dna", label: "DNA doanh nghiệp", perms: ["dna.read"] },
  { href: "/sops", label: "Quy trình SOP", perms: ["sop.read"] },
  { href: "/approvals", label: "Phê duyệt", perms: ["approval.decide", "doc.submit", "release.publish"] },
  { href: "/reading", label: "Đọc và đào tạo", perms: ["reading.read", "reading.assign"] },
  { href: "/search", label: "Tìm kiếm", perms: ["search.use"] },
  { href: "/ask", label: "Hỏi AI", perms: ["ai.use"] },
  { href: "/bundles", label: "Gói cho Agent", perms: ["bundle.manage", "bundle.activate", "eval.run"] },
  { href: "/health", label: "Chất lượng kho", perms: ["health.read"] },
  { href: "/admin/permissions", label: "Quản trị", perms: ["acl.inspect", "acl.manage", "audit.read", "admin.integrations", "admin.ops", "retention.manage"] }
];

export interface TakiOneNavGroup { group: string; items: { label: string; path: string }[] }

/** Dựng trường nav cho vỏ TAKI ONE; `can` undefined = trả đầy đủ. */
export function buildTakiOneNav(can?: (p: Permission) => boolean): TakiOneNavGroup[] {
  const items = NAV_ENTRIES.filter((e) => !can || !e.perms || e.perms.some((p) => can(p))).map((e) => ({ label: e.label, path: e.href }));
  return items.length ? [{ group: NAV_GROUP_LABEL, items }] : [];
}
