/** Nhãn tiếng Việt cho trạng thái hay dùng ở UI. Máy trạng thái ở @taki/domain (state.ts). Màu trạng thái luôn đi cùng chữ. */
export const LEAD_STATUS_LABELS: Record<string, string> = {
  new: "Mới", assigned: "Đã phân công", verifying: "Đang xác minh", qualified: "Đủ điều kiện", converted: "Đã chuyển đổi",
  unqualified: "Chưa phù hợp", nurturing: "Nuôi dưỡng", unreachable: "Không liên hệ được", needs_info: "Cần bổ sung liên hệ", merged: "Đã hợp nhất"
};

export const OPPORTUNITY_STATUS_LABELS: Record<string, string> = { open: "Đang mở", won: "Thắng", lost: "Mất" };

export const QUOTE_STATUS_LABELS: Record<string, string> = {
  draft: "Nháp", pending_approval: "Chờ duyệt", approved: "Được duyệt", rejected: "Từ chối", changes_requested: "Yêu cầu sửa",
  issued: "Đã phát hành", accepted: "Khách chấp nhận", expired: "Hết hạn", cancelled: "Đã huỷ", superseded: "Đã thay thế"
};

export const APPROVAL_STATUS_LABELS: Record<string, string> = { pending: "Chờ duyệt", approved: "Đã duyệt", rejected: "Từ chối", changes_requested: "Yêu cầu sửa", invalidated: "Hết hiệu lực (phiên bản mới)" };

export const HANDOFF_STATUS_LABELS: Record<string, string> = { not_sent: "Chưa gửi", sent: "Đã gửi", received: "Đã nhận", needs_info: "Cần bổ sung", completed: "Hoàn tất" };

export const MESSAGE_STATUS_LABELS: Record<string, string> = { draft: "Nháp", sending: "Đang gửi", sent: "Đã gửi đến nhà cung cấp", delivered: "Đã phát", read: "Đã đọc", failed: "Lỗi" };

export const ACTIVITY_KIND_LABELS: Record<string, string> = { call: "Cuộc gọi", meeting: "Cuộc hẹn", email: "Email", message: "Tin nhắn", task: "Nhiệm vụ", note: "Ghi chú" };

export const CALL_OUTCOME_LABELS: Record<string, string> = { connected: "Đã kết nối", no_answer: "Không nghe máy", busy: "Máy bận", wrong_number: "Sai số", callback: "Hẹn gọi lại", voicemail: "Hộp thư thoại" };

export const CONSENT_STATUS_LABELS: Record<string, string> = { granted: "Đồng ý", denied: "Từ chối", withdrawn: "Đã rút lại", unknown: "Chưa xác định" };
export const CHANNEL_LABELS: Record<string, string> = { phone: "Điện thoại", sms: "SMS", email: "Email", zalo: "Zalo", messenger: "Messenger" };
export const PURPOSE_LABELS: Record<string, string> = { marketing: "Tiếp thị", transactional: "Giao dịch", care: "Chăm sóc" };

export const SOURCE_LABELS: Record<string, string> = { form: "Form website", csv: "Nhập CSV", manual: "Nhập tay", event: "Sự kiện", affiliate: "Đối tác giới thiệu", connector: "Kết nối", referral: "Giới thiệu" };

export const STATE_LABELS: Record<string, string> = {
  draft: "Nháp", pending: "Chờ duyệt", approved: "Đã duyệt", rejected: "Từ chối", cancelled: "Đã huỷ", expired: "Hết hạn", revoked: "Đã thu hồi",
  active: "Đang hoạt động", paused: "Tạm dừng", stopped: "Đã dừng", archived: "Đã lưu trữ", completed: "Hoàn tất",
  queued: "Trong hàng đợi", running: "Đang chạy", succeeded: "Thành công", failed: "Thất bại", blocked: "Bị chặn",
  connected: "Đã kết nối", not_connected: "Chưa kết nối", error: "Lỗi kết nối", evaluating: "Đang đánh giá",
  ...LEAD_STATUS_LABELS, ...QUOTE_STATUS_LABELS, ...HANDOFF_STATUS_LABELS, ...MESSAGE_STATUS_LABELS
};
