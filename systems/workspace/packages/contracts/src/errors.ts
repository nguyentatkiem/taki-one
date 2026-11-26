/**
 * Mã lỗi domain theo docs/spec/docs/02_data_api.md mục 5 (Problem Details).
 * Mỗi mã có HTTP status, tiêu đề tiếng Việt mặc định và cờ retryable.
 */
export const ERROR_CODES = {
  AUTH_REQUIRED: { http: 401, retryable: false, title: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." },
  STEP_UP_REQUIRED: { http: 401, retryable: false, title: "Thao tác nhạy cảm cần xác thực lại (MFA)." },
  SCOPE_DENIED: { http: 403, retryable: false, title: "Bạn không có quyền với dữ liệu hoặc thao tác này." },
  NOT_FOUND: { http: 404, retryable: false, title: "Không tìm thấy dữ liệu trong phạm vi đang chọn." },
  VALIDATION_FAILED: { http: 422, retryable: false, title: "Dữ liệu nhập chưa hợp lệ." },
  VERSION_CONFLICT: { http: 409, retryable: false, title: "Bản ghi đã thay đổi sau khi bạn mở. Xem khác biệt trước khi lưu lại." },
  CONFLICT: { http: 409, retryable: false, title: "Yêu cầu xung đột với trạng thái hiện tại." },
  IDEMPOTENCY_CONFLICT: { http: 409, retryable: false, title: "Khoá chống lặp đã dùng cho một yêu cầu khác." },
  APPROVAL_STALE: { http: 409, retryable: false, title: "Hồ sơ đã có phiên bản mới hoặc đã được xử lý. Tải lại trước khi quyết định." },
  ALREADY_DECIDED: { http: 409, retryable: false, title: "Hồ sơ đã có quyết định hợp lệ trước đó." },
  CARD_STALE: { http: 409, retryable: false, title: "Thẻ đã đổi phiên bản. Tải lại để xem trạng thái mới nhất." },
  SEGREGATION_VIOLATION: { http: 403, retryable: false, title: "Người làm không tự nghiệm thu hoặc tự duyệt hồ sơ của mình." },
  NOT_MEMBER: { http: 404, retryable: false, title: "Bạn không còn là thành viên của hội thoại này." },
  EDIT_WINDOW_EXPIRED: { http: 409, retryable: false, title: "Đã quá thời gian cho phép sửa hoặc thu hồi tin nhắn." },
  OWNER_TRANSFER_REQUIRED: { http: 409, retryable: false, title: "Cần chuyển quyền chủ sở hữu trước khi rời hoặc xoá." },
  FILE_NOT_READY: { http: 409, retryable: true, title: "Tệp chưa hoàn tất kiểm tra an toàn nên chưa tải được." },
  FILE_BLOCKED: { http: 403, retryable: false, title: "Tệp bị chặn do không an toàn." },
  FILE_TOO_LARGE: { http: 413, retryable: false, title: "Tệp vượt dung lượng cho phép." },
  FILE_TYPE_DENIED: { http: 422, retryable: false, title: "Định dạng tệp không được phép." },
  CHECKSUM_MISMATCH: { http: 422, retryable: false, title: "Mã kiểm tra dữ liệu không khớp. Tải lại phần bị lỗi." },
  QUOTA_EXCEEDED: { http: 507, retryable: false, title: "Hết dung lượng lưu trữ. Hàng đợi được giữ lại." },
  MEMBER_INACTIVE: { http: 409, retryable: false, title: "Thành viên đã nghỉ việc hoặc bị khoá; không giao việc mới." },
  SCOPE_CHECK_REQUIRED: { http: 422, retryable: false, title: "Cần kiểm tra lại phạm vi người xem trước khi đăng." },
  SCORE_INCOMPLETE: { http: 422, retryable: false, title: "KPI chưa đủ dữ liệu; điểm tổng để trống." },
  MFA_REQUIRED: { http: 401, retryable: false, title: "Nhập mã xác thực hai bước để tiếp tục." },
  AUTOMATION_FROZEN: { http: 409, retryable: false, title: "Tự động hoá/AI đang bị dừng. Chỉ người có quyền được mở lại." },
  CAPABILITY_UNAVAILABLE: { http: 422, retryable: false, title: "Kết nối chưa được xác minh hoặc chưa hỗ trợ thao tác này." },
  TOOL_DENIED: { http: 403, retryable: false, title: "Công cụ nằm ngoài danh sách được phép của agent." },
  BUDGET_EXCEEDED: { http: 422, retryable: false, title: "Vượt ngân sách chạy agent. Đã dừng có checkpoint." },
  RATE_LIMITED: { http: 429, retryable: true, title: "Vượt hạn mức gọi. Vui lòng thử lại sau." },
  DEPENDENCY_UNAVAILABLE: { http: 503, retryable: true, title: "Hệ thống phụ thuộc chưa sẵn sàng." },
  INTERNAL: { http: 500, retryable: true, title: "Có lỗi hệ thống. Vui lòng thử lại." }
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/** Problem Details (RFC 9457) mở rộng: code, request_id, retryable, field_errors, current_version. Không lộ PII/secret. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  detail: string;
  request_id: string;
  trace_id: string;
  retryable: boolean;
  field_errors?: Record<string, string>;
  current_version?: number;
  safe_context?: Record<string, unknown>;
}

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly fieldErrors?: Record<string, string>;
  readonly context?: Record<string, unknown>;
  readonly currentVersion?: number;
  constructor(code: ErrorCode, message?: string, opts?: { fieldErrors?: Record<string, string>; context?: Record<string, unknown>; currentVersion?: number }) {
    super(message ?? ERROR_CODES[code].title);
    this.code = code;
    this.fieldErrors = opts?.fieldErrors;
    this.context = opts?.context;
    this.currentVersion = opts?.currentVersion;
  }
}
