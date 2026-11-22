/**
 * RBAC theo vai trò (docs/01_product.md mục 2) kết hợp phạm vi project trong membership.
 * UI chỉ dùng để ẩn/khoá nút; server luôn kiểm tra lại bằng ctx.require().
 */
export const PERMISSIONS = [
  "overview.read",
  "project.read", "project.manage",
  "member.read", "member.manage",
  "connection.read", "connection.manage", "connection.sync",
  "knowledge.read", "knowledge.manage", "claim.review",
  "goal.read", "goal.manage", "goal.approve",
  "keyword.read", "keyword.manage",
  "topic.read", "topic.manage",
  "serp.read", "serp.run",
  "opportunity.read",
  "roadmap.read", "roadmap.manage",
  "brief.read", "brief.manage", "brief.approve",
  "content.read", "content.edit", "content.submit",
  "review.read", "review.decide", "review.expert",
  "asset.read", "asset.manage",
  "calendar.read", "calendar.manage",
  "publish.read", "publish.request", "publish.approve", "publish.execute",
  "technical.read", "technical.run", "technical.change",
  "index.read", "index.submit",
  "migration.read", "migration.manage", "migration.approve",
  "specialty.read", "specialty.manage",
  "rank.read", "rank.manage",
  "ai_visibility.read", "ai_visibility.run",
  "revenue.read", "revenue.manage", "pii.read",
  "experiment.read", "experiment.manage", "lesson.review",
  "agent.read", "agent.run",
  "policy.read", "policy.propose", "policy.approve",
  "operations.read", "automation.freeze", "automation.unfreeze",
  "audit.read",
  "cost.read",
  "assistant.use", "report.manage"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const READ_ALL: Permission[] = PERMISSIONS.filter((p) => p.endsWith(".read") && p !== "pii.read" && p !== "audit.read" && p !== "cost.read");

export const ROLES: Record<string, { label: string; description: string; perms: Permission[] }> = {
  owner: {
    label: "Owner / CEO",
    description: "Mục tiêu, ngân sách, danh mục website, quyết định rủi ro. Không tự động có credential CMS.",
    perms: [...READ_ALL, "audit.read", "cost.read", "connection.sync", "revenue.manage", "goal.manage", "goal.approve", "policy.propose", "policy.approve", "automation.freeze", "automation.unfreeze", "migration.approve", "publish.approve", "assistant.use", "report.manage", "project.manage", "lesson.review"]
  },
  seo_lead: {
    label: "SEO Lead",
    description: "Chiến lược, ưu tiên, mapping URL, nghiệm thu. Duyệt thay đổi trong hạn mức.",
    perms: [...READ_ALL, "cost.read", "audit.read", "keyword.manage", "topic.manage", "serp.run", "roadmap.manage", "brief.manage", "brief.approve", "review.decide", "publish.request", "publish.approve", "goal.manage", "experiment.manage", "lesson.review", "agent.run", "policy.propose", "automation.freeze", "technical.run", "index.submit", "rank.manage", "ai_visibility.run", "assistant.use", "report.manage", "migration.manage", "specialty.manage", "calendar.manage", "knowledge.manage", "project.manage", "connection.sync", "content.edit", "content.submit"]
  },
  technical_seo: {
    label: "Technical SEO",
    description: "Crawl, index, schema, migration. Phân tích và tạo changeset; ghi production theo policy.",
    perms: [...READ_ALL, "technical.run", "technical.change", "index.submit", "migration.manage", "publish.request", "agent.run", "automation.freeze", "connection.sync"]
  },
  content_strategist: {
    label: "Content Strategist",
    description: "Cụm chủ đề, brief, lịch biên tập.",
    perms: [...READ_ALL, "keyword.manage", "topic.manage", "brief.manage", "brief.approve", "calendar.manage", "roadmap.manage", "agent.run", "serp.run", "publish.request"]
  },
  writer: {
    label: "Writer / Editor",
    description: "Viết, sửa, kiểm tra chất lượng. Gửi duyệt; không tự cấp quyền xuất bản.",
    perms: ["overview.read", "project.read", "knowledge.read", "keyword.read", "topic.read", "brief.read", "content.read", "content.edit", "content.submit", "review.read", "asset.read", "asset.manage", "calendar.read", "publish.read", "agent.read", "assistant.use"]
  },
  subject_expert: {
    label: "Subject Expert",
    description: "Xác minh nghiệp vụ, claim, kiến thức ngành trong phạm vi.",
    perms: ["overview.read", "project.read", "knowledge.read", "knowledge.manage", "claim.review", "brief.read", "content.read", "review.read", "review.expert", "assistant.use"]
  },
  publisher: {
    label: "Publisher",
    description: "Đặt lịch, xuất bản bản đã duyệt qua action gateway; không sửa payload đã duyệt.",
    perms: ["overview.read", "project.read", "content.read", "review.read", "asset.read", "calendar.read", "calendar.manage", "publish.read", "publish.request", "publish.execute", "index.read", "index.submit", "technical.read"]
  },
  analyst: {
    label: "Analyst",
    description: "Attribution, cohort, thử nghiệm, báo cáo. Dữ liệu cá nhân được che.",
    perms: [...READ_ALL, "cost.read", "experiment.manage", "ai_visibility.run", "rank.manage", "revenue.manage", "assistant.use", "report.manage", "connection.sync"]
  },
  developer: {
    label: "Developer",
    description: "Sửa template, redirect, performance qua staging/PR.",
    perms: ["overview.read", "project.read", "technical.read", "technical.run", "index.read", "migration.read", "publish.read", "specialty.read", "operations.read"]
  },
  tenant_admin: {
    label: "Tenant Admin",
    description: "Thành viên, SSO, quyền, kết nối. Mọi thay đổi quyền có audit.",
    perms: ["overview.read", "project.read", "project.manage", "member.read", "member.manage", "connection.read", "connection.manage", "connection.sync", "connection.sync", "operations.read", "audit.read", "policy.read", "agent.read", "cost.read"]
  },
  client_viewer: {
    label: "Agency / Client Viewer",
    description: "Read-only dự án được chỉ định; không xem credential, chi phí, dữ liệu cá nhân.",
    perms: ["overview.read", "project.read", "keyword.read", "topic.read", "opportunity.read", "roadmap.read", "content.read", "calendar.read", "rank.read", "ai_visibility.read", "technical.read", "index.read", "specialty.read"]
  },
  ai_service: {
    label: "AI service identity",
    description: "Tác vụ cụ thể với quyền tối thiểu theo tool và project; không dùng tài khoản Owner.",
    perms: ["project.read", "knowledge.read", "keyword.read", "topic.read", "brief.read", "content.read", "technical.read"]
  }
};

export function permissionsForRoles(roles: string[]): Set<Permission> {
  const s = new Set<Permission>();
  for (const r of roles) for (const p of ROLES[r]?.perms ?? []) s.add(p);
  return s;
}
