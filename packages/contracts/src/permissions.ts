/**
 * Phân quyền TAKI WORKSPACE (đặc tả mục 14). Quyền = vai trò doanh nghiệp + tư cách thành viên nhóm + quyền đối tượng.
 * Bảng dưới đây là quyền theo vai trò doanh nghiệp. Tư cách thành viên hội thoại, quyền tài liệu, người nhận bài viết
 * được server kiểm tra riêng ở từng đối tượng (apps/api/src/lib/access.ts). UI chỉ ẩn/khoá nút; server luôn kiểm tra lại.
 *
 * Nguyên tắc cứng:
 * - CEO không tự có quyền xem mọi chat riêng.
 * - Quản trị kỹ thuật quản lý cấu hình, không mặc định đọc nội dung tin nhắn và đánh giá nhân sự.
 * - Đọc đánh giá cá nhân (review.read_all) là quyền riêng, không đi kèm quyền quản trị tài khoản.
 * - Khách không tìm danh bạ hoặc dữ liệu toàn công ty.
 * - Truy cập đặc biệt vì điều tra nội bộ chỉ qua access_grants có lý do, thời hạn, phê duyệt và nhật ký.
 */
export const PERMISSIONS = [
  // Giao tiếp
  "chat.use", "chat.create_group", "chat.create_channel", "chat.mention_all",
  // Bảng tin, cộng đồng, thông báo bắt buộc
  "feed.read", "feed.post", "feed.post_company", "feed.moderate", "announcement.manage", "community.create",
  // Tệp, tài liệu
  "files.use", "docs.share_external",
  // Danh bạ, tìm kiếm
  "directory.read", "directory.manage", "search.company",
  // Công việc, dự án, lịch, họp
  "task.use", "task.assign", "project.create", "calendar.use", "meeting.create", "meeting.record",
  // Phê duyệt
  "approval.request", "approval.decide",
  // Hiệu suất
  "performance.self", "performance.team", "performance.org_trends", "review.cycle_manage", "review.read_all", "goal.manage_team",
  // AI
  "ai.use", "ai.manage", "automation.manage", "automation.stop",
  // Quản trị
  "admin.members", "admin.roles", "admin.security", "admin.integrations", "admin.backup", "audit.read", "member.offboard",
  "notification.urgent",
  // Điều tra nội bộ (chỉ hiệu lực khi có access_grant còn hạn)
  "content.investigate.request", "content.investigate.approve"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface RoleDef {
  label: string;
  description: string;
  permissions: Permission[];
}

const BASE: Permission[] = ["chat.use", "chat.create_group", "feed.read", "feed.post", "files.use", "directory.read", "search.company", "task.use", "calendar.use", "meeting.create", "approval.request", "performance.self", "ai.use"];

export const ROLES: Record<string, RoleDef> = {
  employee: { label: "Nhân viên", description: "Chat, bảng tin, công việc, lịch, tài liệu được chia sẻ; xem kết quả hiệu suất của bản thân", permissions: [...BASE] },
  team_lead: {
    label: "Trưởng nhóm",
    description: "Quản lý dự án, giao việc, tải công việc và mục tiêu trong phạm vi được giao; đánh giá thành viên trực tiếp",
    permissions: [...BASE, "chat.create_channel", "chat.mention_all", "task.assign", "project.create", "approval.decide", "performance.team", "goal.manage_team", "meeting.record"]
  },
  director: {
    label: "Giám đốc",
    description: "Xem xu hướng và điểm nghẽn theo bộ phận được phân quyền; duyệt hồ sơ; không tự có quyền đọc chat riêng",
    permissions: [...BASE, "chat.create_channel", "chat.mention_all", "task.assign", "project.create", "approval.decide", "performance.team", "performance.org_trends", "goal.manage_team", "feed.post_company", "announcement.manage", "meeting.record", "notification.urgent", "content.investigate.approve"]
  },
  hr: {
    label: "Nhân sự",
    description: "Quản lý chu kỳ đánh giá, hồ sơ danh bạ, nghỉ việc và thông báo bắt buộc; quyền đọc đánh giá cá nhân cấp riêng",
    permissions: [...BASE, "chat.create_channel", "directory.manage", "review.cycle_manage", "announcement.manage", "feed.post_company", "member.offboard", "community.create", "content.investigate.request"]
  },
  hr_reviewer: {
    label: "Nhân sự - đọc đánh giá",
    description: "Quyền riêng đọc đánh giá cá nhân toàn công ty để vận hành chu kỳ; không kèm quyền quản trị tài khoản",
    permissions: [...BASE, "review.read_all"]
  },
  it_admin: {
    label: "Quản trị kỹ thuật",
    description: "Cấu hình, thành viên, vai trò, bảo mật, tích hợp, sao lưu; không mặc định đọc nội dung tin nhắn và đánh giá nhân sự",
    permissions: [...BASE, "admin.members", "admin.roles", "admin.security", "admin.integrations", "admin.backup", "audit.read", "ai.manage", "automation.manage", "automation.stop", "member.offboard", "chat.create_channel"]
  },
  comms: {
    label: "Truyền thông nội bộ",
    description: "Đăng bài toàn công ty, kiểm duyệt bảng tin, quản lý cộng đồng và thông báo bắt buộc",
    permissions: [...BASE, "feed.post_company", "feed.moderate", "announcement.manage", "community.create", "chat.create_channel", "chat.mention_all"]
  },
  guest: {
    label: "Khách",
    description: "Chỉ vào hội thoại, công việc và tệp được chỉ định; không tìm danh bạ hay dữ liệu toàn công ty; có ngày hết hạn",
    permissions: ["chat.use", "files.use", "task.use", "calendar.use"]
  }
};

export function permissionsForRoles(roles: string[]): Set<Permission> {
  const s = new Set<Permission>();
  for (const r of roles) for (const p of ROLES[r]?.permissions ?? []) s.add(p);
  return s;
}

/** Ma trận quyền theo không gian làm việc (M31): nhóm hiển thị Xem/Tạo/Sửa/Xoá/Quản trị. */
export const PERMISSION_MATRIX: { module: string; label: string; view: Permission[]; create: Permission[]; edit: Permission[]; delete: Permission[]; admin: Permission[] }[] = [
  { module: "chat", label: "Chat", view: ["chat.use"], create: ["chat.create_group"], edit: ["chat.use"], delete: ["chat.create_channel"], admin: ["chat.mention_all"] },
  { module: "tasks", label: "Công việc", view: ["task.use"], create: ["task.use"], edit: ["task.assign"], delete: ["task.assign"], admin: ["project.create"] },
  { module: "projects", label: "Dự án", view: ["task.use"], create: ["project.create"], edit: ["project.create"], delete: ["project.create"], admin: ["goal.manage_team"] },
  { module: "files", label: "Tệp", view: ["files.use"], create: ["files.use"], edit: ["files.use"], delete: ["docs.share_external"], admin: ["admin.security"] },
  { module: "automation", label: "Tự động hoá", view: ["ai.use"], create: ["automation.manage"], edit: ["automation.manage"], delete: ["automation.manage"], admin: ["ai.manage"] },
  { module: "members", label: "Thành viên", view: ["directory.read"], create: ["admin.members"], edit: ["admin.roles"], delete: ["member.offboard"], admin: ["admin.roles"] }
];

/** Công cụ AI không bao giờ được tự thực thi, dù người yêu cầu có quyền (đặc tả mục 13). */
export const AI_ALWAYS_CONFIRM_TOOLS = ["post_feed", "send_as_user", "assign_task_to_other", "export_data", "change_permission"] as const;
export const AI_FORBIDDEN_TOOLS = ["grant_role", "read_private_chat_without_membership", "delete_history", "generic_sql", "shell", "network_write"] as const;
