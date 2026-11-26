/**
 * Phân quyền TAKI Kho tri thức · DNA · SOP (đặc tả mục 2, 20; master prompt mục 3).
 *
 * Quyền hiệu lực = GIAO của: vai trò (bảng ROLES dưới đây: được làm loại thao tác nào) ∩ phạm vi tổ chức ∩ grant bản ghi (acl_grants)
 * ∩ mức phân loại (classification_policies) ∩ policy hành động. Explicit deny thắng allow. Server kiểm tra mọi read/search/answer/export/
 * source-link/job/callback (apps/api/src/lib/access.ts + lib/serving.ts). UI chỉ ẩn/khoá nút.
 *
 * Nguyên tắc cứng:
 * - Admin kỹ thuật vận hành connector, lưu trữ, job; KHÔNG tự có quyền đọc nội dung (quyền nội dung là grant riêng).
 * - Quản trị tri thức thiết kế taxonomy, mẫu, SLA, điều phối khoảng trống; KHÔNG mặc định xem tài liệu mật.
 * - Biên tập chuẩn hoá cấu trúc và nguồn nhưng không tự mở rộng quyền.
 * - Người duyệt chỉ duyệt khi có grant review trên tài liệu (hoặc uỷ quyền có phạm vi + hạn); tác giả không tự duyệt khi policy cấm.
 * - AI Agent là service principal riêng; khi chạy thay người dùng: quyền người dùng ∩ phạm vi agent/gói.
 */
export const PERMISSIONS = [
  "dashboard.read",
  // Tài liệu (thao tác cụ thể còn cần grant bản ghi)
  "doc.read", "doc.contribute", "doc.create", "doc.edit", "doc.submit", "doc.export", "doc.revoke",
  "approval.decide", "release.publish",
  // Kho, tiếp nhận
  "taxonomy.manage", "import.create", "import.review", "duplicate.resolve",
  // DNA
  "dna.read", "dna.contribute", "dna.verify", "dna.manage",
  // SOP
  "sop.read", "sop.design", "sop.run", "sop.exception.decide",
  // Đọc và đào tạo
  "reading.read", "reading.assign", "learning.report",
  // Tìm kiếm, AI, gói agent, đánh giá
  "search.use", "ai.use", "feedback.manage", "bundle.manage", "bundle.activate", "eval.run",
  // Sức khoẻ kho, quyền, nhật ký, lưu giữ
  "health.read", "acl.inspect", "acl.manage", "audit.read", "retention.manage",
  // Quản trị kỹ thuật
  "admin.integrations", "admin.ops", "admin.roles"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface RoleDef {
  label: string;
  description: string;
  permissions: Permission[];
}

const EMPLOYEE: Permission[] = ["dashboard.read", "doc.read", "doc.contribute", "dna.read", "sop.read", "sop.run", "reading.read", "search.use", "ai.use"];

export const ROLES: Record<string, RoleDef> = {
  employee: { label: "Nhân viên", description: "Tra cứu, đọc tài liệu được giao, chạy checklist, góp tri thức (nháp), báo lỗi; mọi lần đọc theo ACL bản ghi", permissions: [...EMPLOYEE] },
  editor: { label: "Biên tập / chủ sở hữu", description: "Soạn và chuẩn hoá nguồn phụ trách, gửi duyệt đúng phiên bản; không tự mở rộng quyền", permissions: ["doc.create", "doc.edit", "doc.submit", "import.create", "dna.contribute", "sop.design"] },
  reviewer: { label: "Người duyệt", description: "Duyệt đúng version/hash khi có grant review trên tài liệu hoặc uỷ quyền có phạm vi và hạn", permissions: ["approval.decide", "sop.exception.decide", "import.review"] },
  publisher: { label: "Người phát hành", description: "Phát hành bản đã duyệt đúng phạm vi và thời gian; thu hồi theo grant", permissions: ["release.publish", "doc.revoke"] },
  knowledge_manager: { label: "Quản trị tri thức", description: "Taxonomy, mẫu, nạp nguồn, đối chiếu trùng, giao đọc, điều phối khoảng trống, gói tri thức, bộ đánh giá; không mặc định xem tài liệu mật", permissions: ["taxonomy.manage", "import.create", "import.review", "duplicate.resolve", "reading.assign", "learning.report", "feedback.manage", "health.read", "acl.inspect", "acl.manage", "bundle.manage", "eval.run", "dna.contribute", "doc.export"] },
  dna_owner: { label: "Chủ sở hữu DNA", description: "Xác nhận tuyên bố DNA, quyết định mâu thuẫn và ngoại lệ ghi đè; kích hoạt gói tri thức cho agent", permissions: ["dna.verify", "dna.manage", "bundle.activate", "learning.report", "health.read"] },
  compliance: { label: "Pháp chế / bảo vệ dữ liệu", description: "Chính sách phân loại, lưu giữ, giữ pháp lý, yêu cầu xoá; xem nhật ký trong phạm vi", permissions: ["retention.manage", "audit.read", "acl.inspect", "health.read"] },
  auditor: { label: "Kiểm soát nội bộ", description: "Xem lịch sử, quyền hiệu lực và nhật ký theo phạm vi được cấp; không sửa nội dung", permissions: ["audit.read", "acl.inspect", "health.read"] },
  tech_admin: { label: "Admin kỹ thuật", description: "Vận hành connector, lưu trữ, job, khôi phục; KHÔNG tự có quyền đọc nội dung (grant riêng)", permissions: ["admin.integrations", "admin.ops", "admin.roles", "dashboard.read"] }
};

export function permissionsForRoles(roles: string[]): Set<Permission> {
  const s = new Set<Permission>();
  for (const r of roles) for (const p of ROLES[r]?.permissions ?? []) s.add(p);
  return s;
}

/** Hành động trên bản ghi (acl_grants.action). */
export const ACL_ACTIONS = ["read", "edit", "submit", "review", "publish", "revoke", "export", "manage"] as const;
export type AclAction = (typeof ACL_ACTIONS)[number];

export const ACL_ACTION_LABEL: Record<AclAction, string> = {
  read: "Đọc / tìm / hỏi AI",
  edit: "Biên soạn",
  submit: "Gửi duyệt",
  review: "Duyệt",
  publish: "Phát hành",
  revoke: "Thu hồi",
  export: "Xuất / chia sẻ",
  manage: "Quản lý quyền"
};

/** Ma trận quyền hiển thị ở M31 (đặc tả mục 20). */
export const PERMISSION_MATRIX: { action: string; label: string; employee: string; owner: string; reviewer_admin: string }[] = [
  { action: "read", label: "Đọc / tìm / hỏi AI", employee: "Theo record ACL", owner: "Theo record ACL", reviewer_admin: "Theo record ACL, không bypass" },
  { action: "contribute", label: "Góp tri thức", employee: "Tạo nháp phạm vi mình", owner: "Biên soạn nguồn phụ trách", reviewer_admin: "Không tự biến thành nguồn chuẩn" },
  { action: "submit", label: "Gửi duyệt", employee: "Theo quyền được giao", owner: "Có, đúng version", reviewer_admin: "Xem hàng chờ được uỷ quyền" },
  { action: "approve", label: "Duyệt / phát hành", employee: "Không mặc định", owner: "Không tự duyệt nếu policy cấm", reviewer_admin: "Reviewer/Publisher có grant riêng" },
  { action: "revoke", label: "Thu hồi nguồn", employee: "Báo lỗi", owner: "Đề nghị hoặc thu hồi theo grant", reviewer_admin: "Tách kỹ thuật và thẩm quyền nội dung" },
  { action: "export", label: "Xuất / chia sẻ", employee: "Quyền riêng", owner: "Quyền riêng", reviewer_admin: "Không mặc định cho tất cả admin" },
  { action: "connect", label: "Kết nối nguồn", employee: "Không", owner: "Theo nguồn được giao", reviewer_admin: "Admin cấu hình, secrets riêng" }
];

/** Hành động AI KHÔNG BAO GIỜ được tự thực thi từ tri thức (đặc tả mục 10, 11). */
export const AI_FORBIDDEN_ACTIONS = ["write_crm", "change_lead_status", "confirm_payment", "send_to_customer", "send_email", "grant_access", "open_document_outside_scope", "approve", "publish", "revoke", "bulk_export"] as const;
