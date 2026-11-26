/**
 * Menu trái của TAKI SEO AGENT OS: MỘT nguồn duy nhất cho web (components/shell.tsx, thêm icon theo `key`)
 * và cầu nối TAKI ONE (GET /api/taki/v1/summary, trường `nav`). Sửa menu thì sửa ở đây.
 */
import type { Permission } from "./permissions";

export interface NavLeaf { href: string; label: string; perm?: Permission; match?: string[] }
export interface NavGroupDef { key: string; label: string; items: NavLeaf[] }

export const NAV_GROUPS: NavGroupDef[] = [
  { key: "overview", label: "Tổng quan", items: [{ href: "/overview", label: "Tổng quan điều hành", perm: "overview.read" }] },
  { key: "website", label: "Website", items: [
    { href: "/projects", label: "Danh mục website", perm: "project.read" },
    { href: "/projects/new", label: "Khởi tạo dự án", perm: "project.manage" },
    { href: "/connections", label: "Kết nối & dữ liệu", perm: "connection.read" },
    { href: "/local", label: "SEO địa phương", perm: "specialty.read" }
  ] },
  { key: "brain", label: "Bộ não SEO", items: [
    { href: "/knowledge", label: "Bộ não doanh nghiệp", perm: "knowledge.read" },
    { href: "/knowledge/claims", label: "Nguồn & claim", perm: "knowledge.read" }
  ] },
  { key: "kpi", label: "KPI", items: [
    { href: "/goals", label: "KPI & năng lực", perm: "goal.read" },
    { href: "/roadmap", label: "Lộ trình & backlog", perm: "roadmap.read" }
  ] },
  { key: "keywords", label: "Từ khóa", items: [
    { href: "/keywords", label: "Kho từ khóa", perm: "keyword.read" },
    { href: "/keywords/clusters", label: "Phân cụm & ý định", perm: "keyword.read" },
    { href: "/topics", label: "Bản đồ chủ đề", perm: "topic.read" }
  ] },
  { key: "competitors", label: "Đối thủ", items: [
    { href: "/research/serp", label: "Đối thủ & SERP", perm: "serp.read" },
    { href: "/opportunities", label: "Khoảng trống & cơ hội", perm: "opportunity.read" }
  ] },
  { key: "content", label: "Nội dung", items: [
    { href: "/content", label: "Kho nội dung", perm: "content.read", match: ["/content/"] },
    { href: "/briefs", label: "Brief", perm: "brief.read" },
    { href: "/reviews", label: "Kiểm duyệt", perm: "review.read" },
    { href: "/assets", label: "Thư viện media", perm: "asset.read" },
    { href: "/calendar", label: "Lịch biên tập", perm: "calendar.read" },
    { href: "/publishing", label: "Xuất bản CMS", perm: "publish.read" },
    { href: "/refresh", label: "Suy giảm & làm mới", perm: "content.read" },
    { href: "/commerce", label: "Sản phẩm & trang mẫu", perm: "specialty.read" }
  ] },
  { key: "technical", label: "Kỹ thuật", items: [
    { href: "/technical/crawls", label: "Crawl & kiểm toán", perm: "technical.read", match: ["/technical/urls"] },
    { href: "/technical/indexing", label: "Index & sitemap", perm: "index.read" },
    { href: "/technical/performance", label: "Core Web Vitals", perm: "technical.read" },
    { href: "/technical/schema", label: "Schema", perm: "technical.read" },
    { href: "/technical/migrations", label: "Redirect & migration", perm: "migration.read" },
    { href: "/international", label: "Đa ngôn ngữ", perm: "specialty.read" }
  ] },
  { key: "links", label: "Liên kết", items: [
    { href: "/links/internal", label: "Liên kết nội bộ", perm: "technical.read" },
    { href: "/authority", label: "Backlink & PR", perm: "specialty.read" }
  ] },
  { key: "rankings", label: "Thứ hạng", items: [{ href: "/rankings", label: "Theo dõi thứ hạng", perm: "rank.read" }] },
  { key: "ai", label: "Hiện diện AI", items: [{ href: "/ai-visibility", label: "Hiện diện tìm kiếm AI", perm: "ai_visibility.read" }] },
  { key: "agents", label: "AI Agent", items: [
    { href: "/agents", label: "Trung tâm điều phối", perm: "agent.read" },
    { href: "/experiments", label: "Thử nghiệm & bài học", perm: "experiment.read" },
    { href: "/operations", label: "Cảnh báo & vận hành", perm: "operations.read" }
  ] },
  { key: "reports", label: "Báo cáo", items: [
    { href: "/revenue", label: "Chuyển đổi & doanh thu", perm: "revenue.read" },
    { href: "/assistant", label: "Trợ lý CEO", perm: "assistant.use" }
  ] },
  { key: "admin", label: "Quản trị", items: [{ href: "/policies", label: "Quyền tự động & chi phí", perm: "policy.read" }] }
];
