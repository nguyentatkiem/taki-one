/** Nhãn tiếng Việt cho trạng thái hay dùng ở UI. Máy trạng thái ở @taki/domain (state.ts). */
export const STATE_LABELS: Record<string, string> = {
  // chung
  draft: "Nháp", pending: "Chờ duyệt", approved: "Đã duyệt", rejected: "Từ chối", cancelled: "Đã huỷ", expired: "Hết hạn", revoked: "Đã thu hồi",
  active: "Đang hoạt động", archived: "Đã lưu trữ", closed: "Đã chốt", superseded: "Đã thay thế", withdrawn: "Đã rút",
  queued: "Trong hàng đợi", running: "Đang chạy", succeeded: "Thành công", failed: "Thất bại", stopped_budget: "Dừng do hạn mức",
  // công việc
  assigned: "Đã giao", declined: "Từ chối nhận", accepted: "Đã nhận", in_progress: "Đang làm", blocked: "Bị chặn", review: "Chờ nghiệm thu", done: "Hoàn thành",
  changes_requested: "Cần bổ sung",
  // tin nhắn, tệp
  sending: "Đang gửi", sent: "Đã gửi", delivered: "Đã nhận", read: "Đã đọc", send_failed: "Gửi lỗi",
  uploading: "Đang tải", scanning: "Đang kiểm tra", ready: "Sẵn sàng",
  scheduled: "Đã hẹn giờ", stopped: "Đã dừng",
  // họp
  live: "Đang diễn ra", ended: "Đã kết thúc", tentative: "Có thể", published: "Đã phát hành", hidden: "Đã ẩn",
  // đánh giá
  self_review: "Tự đánh giá", manager_review: "Quản lý đánh giá", discussion: "Trao đổi", confirmation: "Xác nhận", appeal: "Yêu cầu xem xét",
  locked: "Đã khoá đầu kỳ",
  // quản trị
  invited: "Đã mời", offboarded: "Đã nghỉ việc", suspended: "Tạm khoá", healthy: "Ổn định", degraded: "Suy giảm", not_connected: "Chưa kết nối", requested: "Chờ duyệt"
};

export const PRESENCE_LABELS: Record<string, string> = { online: "Đang hoạt động", away: "Tạm vắng", busy: "Đang bận", in_meeting: "Đang họp", offline: "Ngoại tuyến", focus: "Tập trung" };
export const PRIORITY_LABELS: Record<string, string> = { low: "Thấp", medium: "Trung bình", high: "Cao", urgent: "Khẩn cấp" };
export const NOTIFICATION_CATEGORIES = { mention: "Nhắc đến tôi", task: "Công việc", approval: "Phê duyệt", calendar: "Lịch", system: "Hệ thống" } as const;
export type NotificationCategory = keyof typeof NOTIFICATION_CATEGORIES;
