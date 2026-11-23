/** Nhãn tiếng Việt cho trạng thái hay dùng ở UI. Máy trạng thái đầy đủ ở @taki/domain (state.ts, payment.ts). */
export const STATE_LABELS: Record<string, string> = {
  // chung
  draft: "Nháp", submitted: "Đã gửi", approved: "Đã duyệt", rejected: "Từ chối", cancelled: "Đã huỷ", pending: "Chờ duyệt", expired: "Hết hạn",
  invalidated: "Mất hiệu lực", revoked: "Thu hồi", active: "Đang hiệu lực", retired: "Ngừng dùng", superseded: "Bị thay thế", closed: "Đã đóng",
  completed: "Hoàn tất", in_progress: "Đang xử lý", failed: "Thất bại", queued: "Trong hàng đợi", running: "Đang chạy", done: "Xong", blocked: "Bị chặn",
  // nhân sự
  prehire: "Chờ nhận việc", exiting: "Đang nghỉ việc", ended: "Đã nghỉ", probation: "Thử việc", official: "Chính thức",
  pending_signature: "Chờ ký", signed: "Đã ký", terminated: "Chấm dứt", final_pay_pending: "Chờ quyết toán",
  // công
  proposed: "Đề xuất", reviewed: "Đã rà soát", applied: "Đã áp dụng", withdrawn: "Đã rút", appealed: "Đang phản biện",
  collecting: "Đang thu thập", calculated: "Đã tính", locked: "Đã khoá", reopened: "Mở lại",
  accepted: "Đã nhận", open: "Đang mở", resolved: "Đã xử lý",
  published: "Đã công bố", unpublished: "Chưa công bố",
  // quy tắc, lương
  validated: "Đã kiểm tra", needs_review: "Cần xem xét", accepted_with_reason: "Chấp nhận có lý do", calculating: "Đang tính", checked: "Đã kiểm tra", linked_run: "Đã gắn kỳ",
  viewed: "Đã xem", acknowledged: "Ngân hàng đã nhận",
  // chi trả
  prepared: "Đã chuẩn bị", exported: "Đã xuất tệp", settled: "Đã chi", unknown: "Chưa rõ kết quả", reconciling: "Đang đối soát",
  // hiệu suất
  frozen: "Đã chốt dữ liệu", reviewed_final: "Đã duyệt cuối", calibrated: "Đã hiệu chỉnh", finalized: "Đã chốt",
  scored: "Đã chấm", missing: "Thiếu dữ liệu", provisional: "Tạm tính", incomplete: "Chưa đủ dữ liệu",
  // AI
  generated: "Đã tạo", human_review: "Chờ người xem", verified: "Đã kiểm chứng", candidate: "Ứng viên", evaluating: "Đang đánh giá",
  insufficient_data: "Thiếu dữ liệu", complete: "Hoàn tất",
  // khác
  waiting_employee: "Chờ nhân viên", received: "Đã nhận", verifying: "Đang xác minh", partially_completed: "Hoàn tất một phần",
  healthy: "Ổn định", degraded: "Suy giảm", offline: "Mất kết nối", not_configured: "Chưa cấu hình", mock: "Giả lập"
};

export const SEVERITY_LABELS: Record<string, string> = { blocker: "Chặn", warning: "Cảnh báo", info: "Thông tin", critical: "Nghiêm trọng", high: "Cao", medium: "Trung bình", low: "Thấp" };
