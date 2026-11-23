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
  SOURCE_INCOMPLETE: { http: 409, retryable: true, title: "Nguồn chưa đủ dữ liệu. Kiểm tra danh sách nguồn và mốc chốt." },
  TEMPORAL_OVERLAP: { http: 422, retryable: false, title: "Khoảng hiệu lực chồng nhau không hợp lệ." },
  RULE_PACK_UNVERIFIED: { http: 422, retryable: false, title: "Bộ quy tắc thuế/BH chưa được xác minh. Chặn chạy thật." },
  APPROVAL_STALE: { http: 409, retryable: false, title: "Phê duyệt không còn khớp dữ liệu, người nhận hoặc đã hết hạn. Cần duyệt lại." },
  SEGREGATION_VIOLATION: { http: 403, retryable: false, title: "Vi phạm tách biệt nhiệm vụ: người lập không được tự kiểm tra hoặc tự duyệt." },
  PERIOD_LOCKED: { http: 409, retryable: false, title: "Kỳ đã khoá. Dùng điều chỉnh thay vì sửa trực tiếp." },
  PAYMENT_UNKNOWN: { http: 409, retryable: false, title: "Chưa biết kết quả ngân hàng. Chỉ được đối soát, không gửi lại." },
  SCORE_INCOMPLETE: { http: 422, retryable: false, title: "KPI chưa đủ dữ liệu; điểm cuối để trống." },
  PRIVACY_THRESHOLD: { http: 403, retryable: false, title: "Nhóm quá nhỏ hoặc trường không được xem. Dữ liệu đã được ẩn." },
  BLOCKERS_OPEN: { http: 422, retryable: false, title: "Còn lỗi chặn chưa xử lý." },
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
