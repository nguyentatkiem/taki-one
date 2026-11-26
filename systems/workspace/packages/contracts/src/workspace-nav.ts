/**
 * Cấu hình menu trái của TAKI WORKSPACE: NGUỒN DUY NHẤT dùng chung cho web (apps/web/components/shell.tsx, gắn icon theo href)
 * và API (trường `nav` của GET /api/taki/v1/summary). Sửa menu thì sửa ở đây.
 */
import type { Permission } from "./permissions";

export interface WorkspaceNavEntry {
  href: string;
  label: string;
  /** Thấy mục này nếu có ÍT NHẤT một quyền trong danh sách; bỏ trống = ai cũng thấy. */
  perms?: Permission[];
  /** Tài khoản khách có thấy mục này không. */
  guest?: boolean;
  badge?: "chat" | "approvals" | "notifications";
  /** Dạng chuỗi của regex nhận biết mục đang chọn (web dựng RegExp). */
  match?: string;
}

export const WORKSPACE_NAV_MAIN: WorkspaceNavEntry[] = [
  { href: "/chat", label: "Chat", badge: "chat", match: "^/chat", guest: true },
  { href: "/feed", label: "Bảng tin", perms: ["feed.read"], match: "^/(feed|communities|announcements)" },
  { href: "/tasks", label: "Công việc", match: "^/tasks", guest: true },
  { href: "/projects", label: "Dự án", perms: ["task.use"], match: "^/projects" },
  { href: "/calendar", label: "Lịch", match: "^/(calendar|meetings)", guest: true },
  { href: "/documents", label: "Tài liệu", match: "^/(documents|files)", guest: true },
  { href: "/directory", label: "Danh bạ", perms: ["directory.read"], match: "^/directory" },
  { href: "/performance/goals", label: "Hiệu suất", perms: ["performance.self"], match: "^/performance" },
  { href: "/approvals", label: "Phê duyệt", perms: ["approval.request", "approval.decide"], badge: "approvals", match: "^/approvals" },
  { href: "/assistant", label: "Trợ lý AI", perms: ["ai.use"], match: "^/assistant" }
];

export const WORKSPACE_NAV_ADMIN: WorkspaceNavEntry[] = [
  { href: "/automation", label: "AI & tự động hoá", perms: ["ai.manage", "automation.manage"], match: "^/automation" },
  { href: "/admin/members", label: "Thành viên & quyền", perms: ["admin.members", "admin.roles", "member.offboard"], match: "^/admin/members" },
  { href: "/admin/security", label: "Bảo mật & tích hợp", perms: ["admin.security", "admin.integrations", "audit.read"], match: "^/admin/security" }
];

/** Tên nhóm gửi cho vỏ TAKI ONE. Menu web không đặt tên cho nhóm đầu nên dùng "Không gian làm việc"; nhóm sau là "Quản trị" đúng như tiêu đề trên menu. */
export const WORKSPACE_NAV_GROUPS: { group: string; entries: WorkspaceNavEntry[] }[] = [
  { group: "Không gian làm việc", entries: WORKSPACE_NAV_MAIN },
  { group: "Quản trị", entries: WORKSPACE_NAV_ADMIN }
];

/** Lọc theo quyền đúng như SideNav: khách chỉ thấy mục guest; còn lại cần ít nhất một quyền trong perms. */
export function visibleWorkspaceNav(
  entries: WorkspaceNavEntry[],
  can: (p: Permission) => boolean,
  isGuest: boolean
): WorkspaceNavEntry[] {
  return entries.filter((i) => (isGuest ? Boolean(i.guest) : !i.perms || i.perms.some((p) => can(p))));
}

export interface TakiOneNavGroup { group: string; items: { label: string; path: string }[] }

export function buildWorkspaceNav(can?: (p: Permission) => boolean, isGuest = false): TakiOneNavGroup[] {
  const allow = can ?? (() => true);
  return WORKSPACE_NAV_GROUPS.map((g) => ({
    group: g.group,
    items: (can ? visibleWorkspaceNav(g.entries, allow, isGuest) : g.entries).map((i) => ({ label: i.label, path: i.href }))
  })).filter((g) => g.items.length > 0);
}
