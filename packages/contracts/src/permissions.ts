/**
 * Phân quyền TAKI CRM & SALES OS (đặc tả mục 3, 17, 20). Quyền = vai trò doanh nghiệp (bảng dưới) + PHẠM VI BẢN GHI
 * (được giao / đội phụ trách / phạm vi được cấp / được chia sẻ / được bàn giao) do máy chủ tính ở apps/api/src/lib/access.ts.
 * UI chỉ ẩn/khoá nút; server luôn kiểm tra lại (kể cả export, tìm kiếm, cache, tệp và AI).
 *
 * Nguyên tắc cứng:
 * - Mặc định từ chối. Có quyền xem không đồng nghĩa có quyền xuất hoặc gửi khách.
 * - Người soạn báo giá không tự duyệt ngoại lệ của mình (separation of duties), kể cả gọi API trực tiếp.
 * - Không ai trong CRM sửa tiền đã thu: tài chính thực hiện ở nguồn chuẩn, CRM chỉ đọc bản đối soát.
 * - Quản trị kỹ thuật quản lý kết nối/phiên/vận hành nhưng KHÔNG tự có quyền đọc nội dung khách hàng hay tự phân công lead.
 * - Marketing chỉ xem nguồn và kết quả tổng hợp; không mặc nhiên đọc hội thoại khách.
 * - CSKH chỉ đọc hồ sơ đã được bàn giao. Tài chính đọc để đối soát.
 */
export const PERMISSIONS = [
  // Lead
  "lead.read", "lead.create", "lead.edit", "lead.accept", "lead.assign", "lead.assign_cross_team", "lead.import", "lead.merge", "routing.manage", "scoring.manage",
  // Khách hàng
  "customer.read", "customer.edit", "customer.merge", "consent.manage", "segment.manage", "data_request.manage",
  // Cơ hội, pipeline
  "opportunity.read", "opportunity.edit", "opportunity.close", "opportunity.reopen", "pipeline.configure",
  // Hoạt động, hộp thư, chuỗi chăm sóc
  "activity.use", "inbox.read", "inbox.send", "inbox.bulk_send", "sequence.manage", "sequence.approve",
  // Sản phẩm, báo giá, phê duyệt
  "product.read", "price.propose", "price.approve", "quote.create", "quote.approve", "discount_policy.manage",
  // Đơn hàng, bàn giao, thanh toán
  "handoff.create", "handoff.receive", "payment.read", "payment.reconcile",
  // Báo cáo
  "report.self", "report.team", "report.org", "report.marketing", "forecast.commit", "target.manage",
  // Xuất dữ liệu (quyền riêng, có audit người xuất và phạm vi)
  "data.export",
  // AI
  "ai.use", "agent.propose", "agent.approve", "agent.configure", "automation.stop",
  // Quản trị
  "admin.roles", "admin.integrations", "admin.security", "admin.backup", "audit.read", "member.offboard", "webhook.replay"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Phạm vi bản ghi mặc định của vai trò:
 * - own: bản ghi được giao (owner) hoặc được chia sẻ (record_shares)
 * - team: bản ghi của đội mình phụ trách (team_id thuộc đội mà người đó là trưởng/thành viên) + own
 * - tenant: phạm vi được cấp toàn doanh nghiệp (GĐ kinh doanh)
 * - shared_only: chỉ bản ghi được chia sẻ trực tiếp (marketing) + số liệu tổng hợp theo quyền báo cáo
 * - handoff: hồ sơ khách đã bàn giao cho mình (CSKH)
 * - finance: cơ hội đã thắng/có đơn hàng để đối soát (chỉ đọc)
 * - none: không đọc nội dung khách hàng (quản trị kỹ thuật)
 */
export type RecordScope = "own" | "team" | "tenant" | "shared_only" | "handoff" | "finance" | "none";

export interface RoleDef {
  label: string;
  description: string;
  scope: RecordScope;
  permissions: Permission[];
}

const SALES_BASE: Permission[] = [
  "lead.read", "lead.create", "lead.edit", "lead.accept", "customer.read", "customer.edit", "consent.manage", "opportunity.read", "opportunity.edit", "opportunity.close",
  "activity.use", "inbox.read", "inbox.send", "product.read", "quote.create", "handoff.create", "payment.read", "report.self", "ai.use"
];

export const ROLES: Record<string, RoleDef> = {
  sales: {
    label: "Nhân viên kinh doanh",
    description: "Xử lý lead và cơ hội được giao; soạn báo giá trong hạn mức; không tự duyệt giảm giá vượt quyền; không sửa tiền đã thu",
    scope: "own",
    permissions: [...SALES_BASE]
  },
  team_lead: {
    label: "Trưởng nhóm kinh doanh",
    description: "Phân công lead trong đội, xem tải đội, duyệt giảm giá theo hạn mức, hợp nhất bản ghi trùng, hỗ trợ chốt",
    scope: "team",
    permissions: [...SALES_BASE, "lead.assign", "lead.import", "lead.merge", "customer.merge", "segment.manage", "opportunity.reopen", "sequence.manage", "quote.approve", "price.propose", "report.team", "forecast.commit", "agent.propose", "data.export"]
  },
  sales_director: {
    label: "Giám đốc kinh doanh",
    description: "Cấu hình mục tiêu, pipeline, quy tắc chia lead và điểm; phê duyệt ngoại lệ theo hạn mức; xem phạm vi được cấp toàn doanh nghiệp",
    scope: "tenant",
    permissions: [
      ...SALES_BASE, "lead.assign", "lead.assign_cross_team", "lead.import", "lead.merge", "routing.manage", "scoring.manage", "customer.merge", "segment.manage", "data_request.manage",
      "opportunity.reopen", "pipeline.configure", "sequence.manage", "sequence.approve", "inbox.bulk_send", "quote.approve", "price.propose", "price.approve", "discount_policy.manage",
      "report.team", "report.org", "report.marketing", "forecast.commit", "target.manage", "data.export", "agent.propose", "agent.approve", "automation.stop", "audit.read"
    ]
  },
  marketing: {
    label: "Marketing",
    description: "Xem nguồn lead, attribution và kết quả tổng hợp theo quyền; nhập lead từ sự kiện; không mặc nhiên đọc hội thoại khách",
    scope: "shared_only",
    permissions: ["lead.create", "lead.import", "product.read", "report.marketing", "segment.manage", "ai.use"]
  },
  cskh: {
    label: "Chăm sóc khách hàng",
    description: "Nhận hồ sơ sau chốt đã bàn giao; xem lịch sử khách được bàn giao; ghi hoạt động chăm sóc",
    scope: "handoff",
    permissions: ["customer.read", "consent.manage", "activity.use", "inbox.read", "inbox.send", "product.read", "handoff.receive", "payment.read", "report.self", "ai.use"]
  },
  finance: {
    label: "Tài chính",
    description: "Đọc báo giá, đơn hàng và thanh toán để đối soát; xử lý tiền thu/hoàn ở hệ thống tài chính (nguồn chuẩn), không trong CRM",
    scope: "finance",
    permissions: ["opportunity.read", "customer.read", "product.read", "payment.read", "payment.reconcile", "report.self"]
  },
  it_admin: {
    label: "Quản trị kỹ thuật",
    description: "Quản lý kết nối, webhook, phiên, sao lưu, cấu hình Agent kỹ thuật; không tự có quyền đọc nội dung khách hàng và không tự phân công lead",
    scope: "none",
    permissions: ["admin.roles", "admin.integrations", "admin.security", "admin.backup", "audit.read", "member.offboard", "webhook.replay", "agent.configure", "automation.stop", "product.read"]
  }
};

export function permissionsForRoles(roles: string[]): Set<Permission> {
  const s = new Set<Permission>();
  for (const r of roles) for (const p of ROLES[r]?.permissions ?? []) s.add(p);
  return s;
}

const SCOPE_RANK: Record<RecordScope, number> = { none: 0, shared_only: 1, handoff: 1, finance: 1, own: 2, team: 3, tenant: 4 };

/** Phạm vi rộng nhất trong các vai trò; các phạm vi đặc biệt (handoff, finance) cộng thêm. */
export function scopesForRoles(roles: string[]): { primary: RecordScope; extra: RecordScope[] } {
  const scopes = roles.map((r) => ROLES[r]?.scope).filter(Boolean) as RecordScope[];
  let primary: RecordScope = "none";
  for (const s of scopes) if (["none", "shared_only", "own", "team", "tenant"].includes(s) && SCOPE_RANK[s] > SCOPE_RANK[primary]) primary = s;
  const extra = scopes.filter((s) => s === "handoff" || s === "finance");
  return { primary, extra: [...new Set(extra)] };
}

/** Ma trận quyền mặc định hiển thị ở M31 (đặc tả mục 20). */
export const PERMISSION_MATRIX: { action: string; sales: string; team_lead: string; director: string; other: string; perms: Permission[] }[] = [
  { action: "Xem/sửa lead và cơ hội", sales: "Được giao", team_lead: "Đội phụ trách", director: "Phạm vi được cấp", other: "Marketing chỉ dữ liệu được chia sẻ", perms: ["lead.read", "opportunity.edit"] },
  { action: "Phân công lead", sales: "Nhận phần được giao", team_lead: "Trong đội", director: "Liên đội theo quyền", other: "Admin kỹ thuật không tự phân công", perms: ["lead.assign", "lead.assign_cross_team"] },
  { action: "Xem lịch sử khách", sales: "Theo bản ghi", team_lead: "Theo đội", director: "Theo phạm vi", other: "CSKH chỉ hồ sơ được bàn giao", perms: ["customer.read"] },
  { action: "Soạn báo giá", sales: "Được giao", team_lead: "Trong đội", director: "Theo phạm vi", other: "Tài chính đọc để đối soát", perms: ["quote.create"] },
  { action: "Duyệt ngoại lệ", sales: "Không tự duyệt", team_lead: "Theo hạn mức", director: "Theo hạn mức", other: "Người được ủy quyền có thời hạn", perms: ["quote.approve"] },
  { action: "Sửa tiền đã thu", sales: "Không", team_lead: "Không", director: "Không", other: "Tài chính thực hiện tại nguồn chuẩn", perms: [] },
  { action: "Xuất dữ liệu", sales: "Quyền riêng", team_lead: "Quyền riêng", director: "Quyền riêng", other: "Audit người xuất và phạm vi", perms: ["data.export"] },
  { action: "Cấu hình Agent", sales: "Không mặc định", team_lead: "Đề xuất", director: "Duyệt nghiệp vụ", other: "Admin cấu hình kỹ thuật theo quyền", perms: ["agent.propose", "agent.approve", "agent.configure"] },
  { action: "Quản trị kết nối", sales: "Không", team_lead: "Không", director: "Duyệt phạm vi", other: "Admin kỹ thuật; tách quyền nội dung", perms: ["admin.integrations"] },
  { action: "Xem báo cáo", sales: "Cá nhân", team_lead: "Đội", director: "Phạm vi được cấp", other: "Marketing xem attribution được phép", perms: ["report.self", "report.team", "report.org", "report.marketing"] }
];

/** Công cụ AI luôn cần người xác nhận; công cụ bị cấm hoàn toàn (đặc tả mục 14). */
export const AI_ALWAYS_CONFIRM_TOOLS = ["send_to_customer", "create_task_for_other", "change_owner", "export_list"] as const;
export const AI_FORBIDDEN_TOOLS = ["change_price", "approve_discount", "close_won", "edit_payment", "grant_permission", "export_customer_list", "generic_sql", "shell", "network_write"] as const;
