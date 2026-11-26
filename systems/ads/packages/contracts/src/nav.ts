/**
 * Cấu hình menu trái, MỘT nguồn dùng chung cho web (apps/web/components/shell.tsx, gắn icon theo href)
 * và API (GET /api/taki/v1/summary, trường nav cho vỏ TAKI ONE). Sửa menu thì sửa ở đây.
 */
import type { Permission } from "./permissions";

export interface NavEntry { href: string; label: string; perm?: Permission; match?: string[] }
export interface NavGroupDef { group: string; items: NavEntry[] }

export const NAV_GROUPS: NavGroupDef[] = [
  { group: "Điều hành", items: [
    { href: "/overview", label: "Tổng quan", perm: "overview.read" },
    { href: "/organizations", label: "Doanh nghiệp", perm: "overview.read" },
    { href: "/knowledge", label: "Bộ não doanh nghiệp", perm: "knowledge.read" },
    { href: "/products", label: "Sản phẩm", perm: "product.read" }
  ] },
  { group: "Quảng cáo", items: [
    { href: "/goals", label: "KPI & ngân sách", perm: "goal.read" },
    { href: "/ad-accounts", label: "Tài khoản quảng cáo", perm: "account.read", match: ["/connections"] },
    { href: "/campaigns", label: "Chiến dịch", perm: "campaign.read" },
    { href: "/revenue", label: "Phễu & doanh thu", perm: "revenue.read" },
    { href: "/alerts", label: "Cảnh báo", perm: "alert.read" }
  ] },
  { group: "AI & nội dung", items: [
    { href: "/recommendations", label: "Đề xuất & duyệt", perm: "recommendation.read" },
    { href: "/automation", label: "Tự động hoá", perm: "automation.read" },
    { href: "/allocation", label: "Điều phối ngân sách", perm: "allocation.read" },
    { href: "/creatives", label: "Xưởng nội dung", perm: "creative.read" },
    { href: "/campaign-builder", label: "Tạo chiến dịch", perm: "campaign_draft.manage" },
    { href: "/experiments", label: "Thử nghiệm", perm: "experiment.read" },
    { href: "/assistant", label: "Trợ lý AI", perm: "assistant.use" }
  ] },
  { group: "Hệ thống", items: [
    { href: "/data-sources", label: "Nguồn dữ liệu", perm: "data.read" },
    { href: "/data-quality", label: "Chất lượng dữ liệu", perm: "data.read" },
    { href: "/operations", label: "Thực thi & dừng khẩn cấp", perm: "operations.read" },
    { href: "/settings", label: "Quản trị", perm: "member.read", match: ["/onboarding"] }
  ] }
];

/** Menu cho vỏ TAKI ONE; perms = undefined nghĩa là không lọc quyền. */
export function navForShell(perms?: ReadonlySet<Permission>): { group: string; items: { label: string; path: string }[] }[] {
  return NAV_GROUPS.map((g) => ({
    group: g.group,
    items: g.items.filter((i) => !perms || !i.perm || perms.has(i.perm)).map((i) => ({ label: i.label, path: i.href }))
  })).filter((g) => g.items.length);
}
