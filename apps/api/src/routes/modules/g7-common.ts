/**
 * Tiện ích dùng chung của nhóm G7 (AI, tự động hoá, quản trị, bảo mật, cá nhân).
 * Hàm nhận `q` (Queryable) dùng được trong transaction, consumer outbox và việc định kỳ; hàm nhận ctx gọi NGOÀI ctx.tx.
 */
import type { Queryable } from "@taki/db";
import { ROLES, STATE_LABELS } from "@taki/contracts";
import { addDays, dayOfWeek, localParts } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso } from "../../http";
import { membersLite, type MemberLite } from "../../lib/common";

export const ROLE_KEYS = Object.keys(ROLES) as [string, ...string[]];

/** Vai trò đặc quyền: cấp/gỡ cần quyền admin.roles và xác thực lại. */
export const PRIVILEGED_ROLES = new Set(["it_admin", "director", "hr", "hr_reviewer"]);

export const ACTION_LEVEL_LABELS: Record<string, string> = { read: "Chỉ đọc và đề xuất", draft: "Soạn bản nháp", execute_after_confirm: "Thực thi sau xác nhận" };

/** Danh mục công cụ được cấp cho tác tử. Công cụ cấm (AI_FORBIDDEN_TOOLS) không bao giờ được cấp. */
export const AGENT_TOOLS: Record<string, { label: string; write: boolean }> = {
  read_documents: { label: "Đọc tài liệu người dùng được cấp quyền", write: false },
  read_conversation_summary: { label: "Đọc tin trong hội thoại người dùng tham gia", write: false },
  read_tasks: { label: "Đọc công việc trong phạm vi", write: false },
  read_goals: { label: "Đọc mục tiêu và kết quả đã xác minh", write: false },
  create_task_draft: { label: "Tạo bản nháp công việc", write: true },
  draft_minutes: { label: "Soạn bản nháp biên bản họp", write: true },
  send_reminder: { label: "Gửi nhắc việc cho chính người làm", write: true },
  post_feed: { label: "Đăng bài lên bảng tin", write: true },
  send_as_user: { label: "Gửi tin thay người dùng", write: true },
  assign_task_to_other: { label: "Giao việc cho người khác", write: true },
  export_data: { label: "Xuất dữ liệu", write: true },
  change_permission: { label: "Sửa quyền", write: true }
};

export const RIGHT_LABELS: Record<string, string> = { use: "Sử dụng", view_results: "Xem kết quả", configure: "Cấu hình", edit: "Chỉnh sửa", stop: "Dừng tác tử" };

export const RULE_TRIGGER_LABELS: Record<string, string> = { message_tag: "Tin nhắn có thẻ", task_overdue: "Công việc quá hạn", schedule: "Theo lịch", meeting_ended: "Cuộc họp kết thúc" };
export const RULE_ACTION_LABELS: Record<string, string> = { create_task_draft: "Tạo công việc nháp", remind_owner: "Nhắc người phụ trách", summarize_unread: "Tóm tắt tin chưa đọc", draft_minutes: "Nháp biên bản", weekly_report: "Báo cáo tuần" };
export const RULE_SCOPE_LABELS: Record<string, string> = { personal: "Cá nhân", team: "Nhóm", company: "Toàn công ty" };

/** Động cơ quy tắc đã chạy thật trong bản này (trigger:action). Loại khác chưa bật được. */
export const SUPPORTED_RULE_ENGINES = new Set(["message_tag:create_task_draft", "task_overdue:remind_owner"]);

export const RETENTION_LABELS: Record<string, string> = { chat: "Tin nhắn và tệp trong chat", files: "Kho tệp và tài liệu", recordings: "Bản ghi họp và transcript", reviews: "Đánh giá hiệu suất", audit: "Nhật ký quản trị và truy cập", ai: "Lịch sử tác vụ AI" };

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "session.created": "Đăng nhập",
  "session.revoked": "Thu hồi phiên",
  "session.step_up": "Xác thực lại",
  "session.step_up_failed": "Xác thực lại thất bại",
  "notification.prefs_updated": "Cập nhật cài đặt thông báo",
  "report.exported": "Xuất báo cáo",
  "file.downloaded": "Tải tệp",
  "security.settings_changed": "Đổi cài đặt bảo mật",
  "retention.updated": "Đổi chính sách lưu trữ",
  "invitation.created": "Mời thành viên",
  "invitation.revoked": "Thu hồi lời mời",
  "member.roles_changed": "Đổi vai trò",
  "member.suspended": "Tạm khoá thành viên",
  "member.reactivated": "Mở khoá thành viên",
  "member.moved": "Chuyển phòng ban",
  "member.offboarded": "Nghỉ việc",
  "member.guest_extended": "Gia hạn khách",
  "handover.resolved": "Xử lý bàn giao",
  "access_grant.requested": "Yêu cầu truy cập điều tra",
  "access_grant.approved": "Duyệt truy cập điều tra",
  "access_grant.rejected": "Từ chối truy cập điều tra",
  "access_grant.revoked": "Thu hồi truy cập điều tra",
  "investigation.read": "Đọc nội dung theo quyền điều tra",
  "investigation.targets_listed": "Tra cứu phạm vi điều tra",
  "access_grant.expired": "Truy cập điều tra hết hạn",
  "member.offboard_scheduled": "Lên lịch nghỉ việc",
  "integration.connect_denied": "Kết nối tích hợp (chưa hỗ trợ)",
  "integration.evaluation_requested": "Đưa tích hợp vào đánh giá",
  "integration.disconnected": "Ngắt tích hợp",
  "backup.run": "Chạy sao lưu",
  "backup.restore_test": "Kiểm thử khôi phục",
  "security_alert.resolved": "Xử lý cảnh báo bảo mật",
  "ai_agent.updated": "Sửa tác tử AI",
  "ai_rule.created": "Tạo quy tắc tự động",
  "ai_rule.updated": "Sửa quy tắc tự động",
  "ai_run.stopped": "Dừng tác vụ AI",
  "ai_run.retried": "Thử lại tác vụ AI",
  "automation.frozen": "Dừng tự động hoá",
  "automation.unfrozen": "Mở lại tự động hoá",
  "ai_budget.updated": "Đổi hạn mức AI",
  "department.created": "Tạo phòng ban",
  "department.updated": "Sửa phòng ban",
  "user.password_changed": "Đổi mật khẩu",
  "user.mfa_changed": "Đổi xác thực 2 lớp",
  "profile.updated": "Sửa hồ sơ cá nhân",
  "guest.expired": "Khách hết hạn"
};

export function stateLabel(s: string | null | undefined): string {
  return s ? STATE_LABELS[s] ?? s : "";
}

/** IP rút gọn cho nhật ký: 118.69.12.34 → 118.69.12.x; IPv6 giữ 3 nhóm đầu. */
export function shortIp(ip: unknown): string | null {
  if (!ip || typeof ip !== "string") return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip.replace(/\.\d+$/, ".x");
  if (ip.includes(":")) return `${ip.split(":").slice(0, 3).join(":")}:…`;
  return null;
}

/** Tháng UTC (YYYY-MM) của mốc và tháng trước đó (khớp cách withAiRun ghi ai_budgets). */
export function monthsOf(nowIso: string): { month: string; prev: string; start: string; prevStart: string; next: string } {
  const y = Number(nowIso.slice(0, 4));
  const m = Number(nowIso.slice(5, 7));
  const pad = (n: number) => String(n).padStart(2, "0");
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  return { month: `${y}-${pad(m)}`, prev: `${prevY}-${pad(prevM)}`, start: `${y}-${pad(m)}-01T00:00:00.000Z`, prevStart: `${prevY}-${pad(prevM)}-01T00:00:00.000Z`, next: `${nextY}-${pad(nextM)}-01T00:00:00.000Z` };
}

/** Tuần (thứ Hai đến Chủ nhật) chứa ngày date. */
export function weekOf(date: string): { start: string; end: string } {
  const dow = dayOfWeek(date);
  const start = addDays(date, -((dow + 6) % 7));
  return { start, end: addDays(start, 6) };
}

export function dmy(date: string | null | undefined): string {
  if (!date) return "";
  return date.slice(0, 10).split("-").reverse().join("/");
}

export function localDate(at: string | Date, tz = "Asia/Ho_Chi_Minh"): string {
  return localParts(at, tz).date;
}

/** Tự động hoá có đang bị dừng (dùng trong consumer/tick, không có ctx). */
export async function frozenQ(q: Queryable, agentId: string | null, ruleId: string | null): Promise<{ frozen: boolean; reason: string | null }> {
  const r = await q.query<{ reason: string }>(
    "SELECT reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'agent' AND scope_id = $1) OR (scope_type = 'rule' AND scope_id = $2)) ORDER BY frozen_at DESC LIMIT 1",
    [agentId ?? "", ruleId ?? ""]
  );
  return r.rows[0] ? { frozen: true, reason: r.rows[0].reason } : { frozen: false, reason: null };
}

/** Số thành viên còn vai trò quản trị kỹ thuật đang hoạt động (không gỡ được người cuối cùng). */
export async function activeItAdmins(ctx: Ctx, excludeMemberIds: string[] = []): Promise<number> {
  const r = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM memberships WHERE tenant_id = $1 AND status = 'active' AND 'it_admin' = ANY(roles) AND NOT (member_id = ANY($2))", [ctx.tenant.id, excludeMemberIds]);
  return r[0]?.n ?? 0;
}

export async function liteMap(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, MemberLite>> {
  return membersLite(ctx, ids);
}

export function isoOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : iso(v);
}
