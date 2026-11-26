/**
 * Nhãn tiếng Việt cho trạng thái (đặc tả mục 5, 17). Máy trạng thái ở @taki/domain (state.ts).
 * Bốn trục ĐỘC LẬP của một phiên bản: nội dung, xử lý, chỉ mục, rà soát. Không gộp thành một nhãn "Hoàn thành".
 * Màu luôn đi kèm chữ (không truyền ý chỉ bằng màu).
 */
export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "pending" | "ai";
export type Labelled = Record<string, { label: string; tone: Tone }>;

export const CONTENT_STATE: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  in_review: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Được duyệt", tone: "info" },
  current: { label: "Hiện hành", tone: "success" },
  superseded: { label: "Đã thay thế", tone: "neutral" },
  archived: { label: "Lưu trữ", tone: "neutral" },
  revoked: { label: "Thu hồi", tone: "danger" },
  rejected: { label: "Bị từ chối", tone: "danger" }
};

export const PROCESSING_STATE: Labelled = {
  pending: { label: "Chờ xử lý", tone: "neutral" },
  processing: { label: "Đang xử lý", tone: "pending" },
  needs_review: { label: "Cần kiểm tra", tone: "warning" },
  ready: { label: "Sẵn sàng", tone: "success" },
  failed: { label: "Lỗi", tone: "danger" },
  quarantined: { label: "Cách ly", tone: "danger" }
};

export const INDEX_STATE: Labelled = {
  none: { label: "Chưa có chỉ mục", tone: "neutral" },
  building: { label: "Đang dựng chỉ mục", tone: "pending" },
  ready: { label: "Chỉ mục sẵn sàng", tone: "success" },
  failed: { label: "Chỉ mục lỗi", tone: "danger" },
  deleting: { label: "Đang xoá chỉ mục", tone: "warning" }
};

export const REVIEW_STATE: Labelled = {
  not_due: { label: "Chưa tới hạn rà soát", tone: "neutral" },
  due: { label: "Đến hạn rà soát", tone: "warning" },
  overdue: { label: "Quá hạn rà soát", tone: "danger" },
  unknown: { label: "Chưa đặt kỳ rà soát", tone: "neutral" }
};

/** Nhóm vòng đời để đếm dashboard (AC40): 6 nhóm loại trừ nhau; rà soát là thuộc tính chồng lấp, KHÔNG là nhóm. */
export const LIFECYCLE_BUCKET: Labelled = {
  current: { label: "Hiện hành", tone: "success" },
  pending_review: { label: "Chờ duyệt", tone: "pending" },
  draft: { label: "Nháp", tone: "neutral" },
  ingestion_error: { label: "Lỗi nạp", tone: "danger" },
  archived: { label: "Lưu trữ", tone: "neutral" },
  revoked: { label: "Thu hồi", tone: "danger" },
  approved: { label: "Đã duyệt, chưa hiệu lực", tone: "info" },
  superseded: { label: "Đã thay thế", tone: "neutral" },
  rejected: { label: "Bị từ chối", tone: "danger" }
};

export const AI_READINESS: Labelled = {
  ready: { label: "Sẵn sàng cho AI", tone: "success" },
  not_indexed: { label: "AI chưa sẵn sàng: chưa có chỉ mục", tone: "warning" },
  index_failed: { label: "AI chưa sẵn sàng: chỉ mục lỗi", tone: "danger" },
  not_current: { label: "Không cấp cho AI (chưa hiện hành)", tone: "neutral" },
  revoked: { label: "Không cấp cho AI (đã thu hồi)", tone: "danger" },
  blocked: { label: "Chặn phục vụ", tone: "danger" },
  policy_denied: { label: "Mức bảo mật không cho AI", tone: "neutral" }
};

export const CLASSIFICATION: Labelled = {
  public: { label: "Công khai", tone: "info" },
  internal: { label: "Nội bộ", tone: "neutral" },
  restricted: { label: "Hạn chế", tone: "warning" },
  secret: { label: "Mật", tone: "danger" }
};

export const DOC_TYPE: Record<string, string> = {
  knowledge: "Tri thức",
  policy: "Chính sách",
  dna: "DNA",
  sop: "SOP",
  checklist: "Checklist",
  faq: "FAQ"
};

export const IMPORT_STATE: Labelled = {
  queued: { label: "Đã tiếp nhận", tone: "neutral" },
  scanning: { label: "Đang quét tệp", tone: "pending" },
  quarantined: { label: "Cách ly", tone: "danger" },
  parsing: { label: "Đang trích xuất", tone: "pending" },
  review: { label: "Cần kiểm tra", tone: "warning" },
  ready: { label: "Đã tạo bản nháp", tone: "success" },
  failed: { label: "Lỗi", tone: "danger" },
  cancelled: { label: "Đã huỷ", tone: "neutral" },
  blocked: { label: "Đang chặn", tone: "danger" }
};

export const STEP_STATE: Labelled = {
  pending: { label: "Chờ", tone: "neutral" },
  running: { label: "Đang chạy", tone: "pending" },
  done: { label: "Hoàn tất", tone: "success" },
  failed: { label: "Lỗi", tone: "danger" },
  blocked: { label: "Đang chặn", tone: "danger" },
  skipped: { label: "Bỏ qua", tone: "neutral" }
};

export const APPROVAL_STATE: Labelled = {
  pending: { label: "Chờ duyệt", tone: "pending" },
  approved: { label: "Đã duyệt", tone: "success" },
  rejected: { label: "Từ chối", tone: "danger" },
  changes_requested: { label: "Yêu cầu sửa", tone: "warning" },
  stale: { label: "Hết hiệu lực (nội dung đã đổi)", tone: "warning" },
  withdrawn: { label: "Đã rút", tone: "neutral" }
};

export const RELEASE_STATE: Labelled = {
  scheduled: { label: "Hẹn phát hành", tone: "pending" },
  current: { label: "Đang hiệu lực", tone: "success" },
  superseded: { label: "Đã thay thế", tone: "neutral" },
  ended: { label: "Hết hiệu lực", tone: "neutral" },
  revoked: { label: "Thu hồi", tone: "danger" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

export const GENERATION_STATE: Labelled = {
  building: { label: "Đang dựng", tone: "pending" },
  ready: { label: "Sẵn sàng", tone: "info" },
  serving: { label: "Đang phục vụ", tone: "success" },
  retired: { label: "Đã nghỉ", tone: "neutral" },
  failed: { label: "Lỗi", tone: "danger" },
  purged: { label: "Đã xoá", tone: "neutral" }
};

export const DNA_STATUS: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  pending_verification: { label: "Chờ xác minh", tone: "pending" },
  verified: { label: "Hiện hành", tone: "success" },
  conflict: { label: "Mâu thuẫn", tone: "danger" },
  retired: { label: "Ngừng dùng", tone: "neutral" },
  rejected: { label: "Bị từ chối", tone: "danger" },
  unconfirmed: { label: "Chưa xác nhận", tone: "neutral" }
};

export const OVERRIDE_MODE: Labelled = {
  locked: { label: "Kế thừa bắt buộc", tone: "danger" },
  append: { label: "Cho phép bổ sung", tone: "info" },
  override: { label: "Cho phép ghi đè", tone: "warning" }
};

export const SOP_STATE: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  in_review: { label: "Chờ duyệt", tone: "pending" },
  current: { label: "Hiện hành", tone: "success" },
  superseded: { label: "Đã thay thế", tone: "neutral" },
  archived: { label: "Lưu trữ", tone: "neutral" },
  revoked: { label: "Thu hồi", tone: "danger" }
};

export const RUN_STATE: Labelled = {
  created: { label: "Đã tạo", tone: "neutral" },
  running: { label: "Đang thực hiện", tone: "pending" },
  waiting: { label: "Đang chờ", tone: "warning" },
  completed: { label: "Hoàn tất", tone: "success" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

export const STEP_EXEC_STATE: Labelled = {
  pending: { label: "Chưa tới", tone: "neutral" },
  active: { label: "Đang làm", tone: "pending" },
  waiting: { label: "Đang chờ", tone: "warning" },
  completed: { label: "Đã hoàn tất", tone: "success" },
  skipped: { label: "Không đi qua", tone: "neutral" },
  cancelled: { label: "Đã huỷ", tone: "neutral" }
};

export const EXTERNAL_STATE: Labelled = {
  not_requested: { label: "Chưa tạo việc", tone: "neutral" },
  pending: { label: "Đang gửi", tone: "pending" },
  unknown: { label: "Chưa rõ (cần tra cứu)", tone: "warning" },
  accepted: { label: "Đã nhận (mô phỏng)", tone: "info" },
  completed: { label: "Đã xong (mô phỏng)", tone: "success" },
  not_connected: { label: "Chưa kết nối", tone: "neutral" }
};

export const READING_STATE: Labelled = {
  assigned: { label: "Chưa xác nhận", tone: "warning" },
  acknowledged: { label: "Đã xác nhận đọc", tone: "success" },
  removed: { label: "Đã gỡ khỏi đợt", tone: "neutral" }
};

export const ANSWER_STATUS: Labelled = {
  answered: { label: "Có căn cứ", tone: "success" },
  insufficient_evidence: { label: "Chưa đủ căn cứ", tone: "warning" },
  conflict: { label: "Nguồn mâu thuẫn", tone: "danger" },
  blocked: { label: "Bị chặn", tone: "danger" }
};

export const BUNDLE_STATE: Labelled = {
  draft: { label: "Bản nháp", tone: "neutral" },
  review: { label: "Chờ duyệt", tone: "pending" },
  active: { label: "Đang hoạt động", tone: "success" },
  suspended: { label: "Tạm chặn", tone: "danger" },
  retired: { label: "Ngừng dùng", tone: "neutral" },
  proposed_update: { label: "Đề xuất cập nhật", tone: "info" }
};

export const EVAL_STATE: Labelled = {
  not_run: { label: "Chưa chạy", tone: "neutral" },
  queued: { label: "Đang chờ chạy", tone: "pending" },
  running: { label: "Đang chạy", tone: "pending" },
  completed: { label: "Đã chạy", tone: "success" },
  failed: { label: "Chạy lỗi", tone: "danger" }
};

export const GAP_STATUS: Labelled = {
  open: { label: "Mới", tone: "neutral" },
  waiting_owner: { label: "Chờ chủ sở hữu", tone: "pending" },
  insufficient_source: { label: "Chưa đủ nguồn", tone: "warning" },
  in_progress: { label: "Đang xử lý", tone: "info" },
  resolved: { label: "Đã xử lý", tone: "success" },
  rejected: { label: "Không xử lý", tone: "neutral" }
};

export const FEEDBACK_STATUS: Labelled = {
  open: { label: "Mới", tone: "neutral" },
  reviewing: { label: "Đang kiểm tra", tone: "pending" },
  fixed: { label: "Đã sửa ở đúng tầng", tone: "success" },
  rejected: { label: "Không xác nhận lỗi", tone: "neutral" }
};

export const CONNECTOR_STATUS: Labelled = {
  not_connected: { label: "Chưa kết nối", tone: "neutral" },
  sandbox: { label: "Mô phỏng", tone: "info" },
  connected: { label: "Đã kết nối", tone: "success" },
  degraded: { label: "Chập chờn", tone: "warning" },
  error: { label: "Lỗi", tone: "danger" },
  paused: { label: "Tạm dừng", tone: "warning" }
};

export const DUPLICATE_SUGGESTION: Labelled = {
  link: { label: "Gợi ý liên kết", tone: "info" },
  keep_separate: { label: "Giữ riêng", tone: "neutral" },
  verify: { label: "Cần xác minh", tone: "warning" }
};

export const CHANGE_REQUEST_STATUS: Labelled = {
  open: { label: "Mới", tone: "neutral" },
  triaged: { label: "Đã phân loại", tone: "info" },
  in_progress: { label: "Đang xử lý", tone: "pending" },
  resolved: { label: "Đã xử lý", tone: "success" },
  rejected: { label: "Không xử lý", tone: "neutral" }
};

export const EXCEPTION_STATUS: Labelled = {
  open: { label: "Chờ xử lý", tone: "pending" },
  approved: { label: "Đã duyệt (chỉ lượt chạy này)", tone: "info" },
  rejected: { label: "Từ chối", tone: "danger" },
  expired: { label: "Hết hạn", tone: "neutral" },
  closed: { label: "Đã đóng", tone: "neutral" }
};

export const IMPROVEMENT_STATUS: Labelled = {
  draft: { label: "Nháp", tone: "neutral" },
  pending_review: { label: "Chờ duyệt", tone: "pending" },
  needs_evidence: { label: "Cần xác minh", tone: "warning" },
  accepted: { label: "Đã nhận vào bản nháp SOP", tone: "success" },
  rejected: { label: "Không nhận", tone: "neutral" }
};

export function labelOf(map: Labelled, key: string | null | undefined): string {
  if (!key) return "Chưa có";
  return map[key]?.label ?? key;
}

export type NotificationCategory = "approval" | "review" | "reading" | "sop" | "ai" | "revocation" | "import" | "system";

/** Nhãn gộp cho StateBadge (design-system): khoá trạng thái → nhãn tiếng Việt. */
export const STATE_LABELS: Record<string, string> = Object.fromEntries(
  [CONTENT_STATE, PROCESSING_STATE, INDEX_STATE, REVIEW_STATE, IMPORT_STATE, APPROVAL_STATE, RELEASE_STATE, GENERATION_STATE, DNA_STATUS, SOP_STATE, RUN_STATE, STEP_EXEC_STATE, READING_STATE, ANSWER_STATUS, BUNDLE_STATE, EVAL_STATE, GAP_STATUS, FEEDBACK_STATUS, CONNECTOR_STATUS]
    .flatMap((m) => Object.entries(m).map(([k, v]) => [k, v.label] as const))
);
