/**
 * Quyền và vai trò (đặc tả mục 2). Quyền cuối cùng = giao của vai trò, phạm vi tài khoản và chính sách hành động.
 * Quyền vượt ngân sách không phát sinh từ quyền quản trị giao diện.
 */
export const PERMISSIONS = [
  "overview.read",
  "org.read",
  "org.manage",
  "brand.manage",
  "knowledge.read",
  "knowledge.manage",
  "knowledge.verify",
  "product.read",
  "product.manage",
  "goal.read",
  "goal.manage",
  "goal.approve",
  "account.read",
  "account.connect",
  "account.manage",
  "data.read",
  "data.manage",
  "campaign.read",
  "campaign.plan",
  "revenue.read",
  "alert.read",
  "alert.manage",
  "recommendation.read",
  "recommendation.create",
  "recommendation.approve",
  "automation.read",
  "automation.manage",
  "policy.approve",
  "allocation.read",
  "allocation.manage",
  "creative.read",
  "creative.edit",
  "creative.approve",
  "campaign_draft.manage",
  "campaign_draft.publish",
  "experiment.read",
  "experiment.manage",
  "lesson.review",
  "assistant.use",
  "report.create",
  "report.export",
  "pii.export",
  "member.read",
  "member.manage",
  "member.grant_any",
  "audit.read",
  "audit.export",
  "operations.read",
  "emergency.freeze",
  "emergency.pause_ads",
  "emergency.resume"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = {
  ceo: {
    label: "CEO",
    permissions: [
      "overview.read", "org.read", "org.manage", "brand.manage", "knowledge.read", "product.read", "goal.read", "goal.manage", "goal.approve",
      "account.read", "data.read", "campaign.read", "revenue.read", "alert.read", "recommendation.read", "recommendation.approve",
      "automation.read", "policy.approve", "allocation.read", "allocation.manage", "creative.read", "experiment.read", "assistant.use",
      "report.create", "report.export", "member.read", "audit.read", "operations.read", "emergency.freeze", "emergency.pause_ads", "emergency.resume"
    ]
  },
  marketing_lead: {
    label: "Marketing lead",
    permissions: [
      "overview.read", "org.read", "knowledge.read", "knowledge.manage", "product.read", "product.manage", "goal.read", "goal.manage",
      "account.read", "data.read", "campaign.read", "campaign.plan", "revenue.read", "alert.read", "alert.manage", "recommendation.read",
      "recommendation.create", "recommendation.approve", "automation.read", "automation.manage", "allocation.read", "allocation.manage",
      "creative.read", "creative.edit", "creative.approve", "campaign_draft.manage", "campaign_draft.publish", "experiment.read",
      "experiment.manage", "lesson.review", "assistant.use", "report.create", "report.export", "operations.read", "emergency.freeze"
    ]
  },
  media_buyer: {
    label: "Media buyer",
    permissions: [
      "overview.read", "knowledge.read", "product.read", "goal.read", "account.read", "data.read", "campaign.read", "campaign.plan",
      "alert.read", "alert.manage", "recommendation.read", "recommendation.create", "automation.read", "allocation.read", "creative.read",
      "campaign_draft.manage", "experiment.read", "assistant.use", "operations.read"
    ]
  },
  content_creator: {
    label: "Content creator",
    permissions: ["overview.read", "knowledge.read", "product.read", "creative.read", "creative.edit", "experiment.read", "assistant.use"]
  },
  content_reviewer: {
    label: "Content reviewer",
    permissions: ["overview.read", "knowledge.read", "knowledge.verify", "product.read", "creative.read", "creative.approve", "lesson.review"]
  },
  data_operator: {
    label: "Data operator",
    permissions: ["overview.read", "account.read", "account.connect", "data.read", "data.manage", "alert.read", "alert.manage", "operations.read"]
  },
  sales_manager: {
    label: "Sales manager",
    // Quyền riêng xuất dữ liệu cá nhân của lead/khách (đặc tả mục 4): chỉ quản lý bán hàng có mặc định
    permissions: ["overview.read", "revenue.read", "goal.read", "alert.read", "product.read", "pii.export"]
  },
  finance: {
    label: "Finance",
    permissions: ["overview.read", "revenue.read", "goal.read", "goal.approve", "allocation.read", "report.export", "audit.read"]
  },
  auditor: {
    label: "Auditor",
    permissions: ["overview.read", "audit.read", "audit.export", "member.read", "operations.read"]
  },
  tenant_admin: {
    label: "Tenant admin",
    // member.grant_any (Sếp chốt 23/11/2026): cấp được mọi vai trò cho người khác, kể cả vai trò có quyền
    // người cấp không có. Bắt buộc ghi lý do và ghi nhật ký riêng; vẫn không tự sửa quyền của chính mình.
    permissions: [
      "overview.read", "org.read", "org.manage", "brand.manage", "account.read", "account.connect", "account.manage", "data.read",
      "member.read", "member.manage", "member.grant_any", "audit.read", "automation.read", "automation.manage", "operations.read", "emergency.freeze"
    ]
  },
  viewer: {
    label: "Người xem",
    permissions: ["overview.read", "campaign.read", "alert.read"]
  }
} as const satisfies Record<string, { label: string; permissions: readonly Permission[] }>;

export type RoleKey = keyof typeof ROLES;

/** Hợp quyền của nhiều vai trò. Không có vai trò nào tự sinh quyền vượt ngân sách. */
export function permissionsForRoles(roles: readonly string[]): Set<Permission> {
  const out = new Set<Permission>();
  for (const r of roles) {
    const def = (ROLES as Record<string, { permissions: readonly Permission[] }>)[r];
    if (!def) continue;
    for (const p of def.permissions) out.add(p);
  }
  return out;
}

/** Phạm vi vận hành của thành viên: null nghĩa là toàn tenant. */
export interface MembershipScope {
  brand_ids: string[] | null;
  account_ids: string[] | null;
}
