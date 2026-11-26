/**
 * Mã lỗi nội bộ theo docs/spec/02_DU_LIEU_VA_API.md mục 6.
 * Mỗi mã có HTTP status, thông điệp tiếng Việt mặc định và cờ retryable.
 */
export const ERROR_CODES = {
  UNAUTHENTICATED: { http: 401, retryable: false, message_vi: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." },
  TENANT_FORBIDDEN: { http: 403, retryable: false, message_vi: "Bạn không có quyền với dữ liệu hoặc thao tác này." },
  NOT_FOUND: { http: 404, retryable: false, message_vi: "Không tìm thấy dữ liệu trong doanh nghiệp đang chọn." },
  VALIDATION_FAILED: { http: 422, retryable: false, message_vi: "Dữ liệu nhập chưa hợp lệ." },
  CAPABILITY_UNAVAILABLE: { http: 422, retryable: false, message_vi: "Tài khoản chưa có khả năng cần thiết cho thao tác này." },
  STALE_CONFIGURATION: { http: 409, retryable: false, message_vi: "Cấu hình đã thay đổi sau khi tạo đề xuất. Cần nạp lại và duyệt mới." },
  APPROVAL_EXPIRED: { http: 409, retryable: false, message_vi: "Phê duyệt đã hết hạn. Cần tạo quyết định mới." },
  APPROVAL_INVALID: { http: 409, retryable: false, message_vi: "Phê duyệt không còn khớp với nội dung thay đổi." },
  BUDGET_GUARD_REJECTED: { http: 422, retryable: false, message_vi: "Vượt giới hạn ngân sách khả dụng." },
  DATA_NOT_READY: { http: 422, retryable: true, message_vi: "Dữ liệu nguồn chưa đủ mới hoặc chưa đủ để ra quyết định." },
  EXPERIMENT_LOCKED: { http: 409, retryable: false, message_vi: "Đối tượng đang bị khoá bởi một thử nghiệm." },
  IDEMPOTENCY_CONFLICT: { http: 409, retryable: false, message_vi: "Khoá chống lặp đã dùng cho một yêu cầu khác." },
  PROVIDER_RATE_LIMITED: { http: 503, retryable: true, message_vi: "Nền tảng đang giới hạn tần suất. Hệ thống sẽ thử lại theo lịch." },
  PROVIDER_OUTCOME_UNKNOWN: { http: 202, retryable: false, message_vi: "Chưa xác định kết quả từ nền tảng. Đang đối soát." },
  PARTIAL_EXECUTION: { http: 202, retryable: false, message_vi: "Một phần thao tác thành công, một phần thất bại." },
  EMERGENCY_FREEZE: { http: 409, retryable: false, message_vi: "Tự động hoá đang dừng khẩn cấp. Chỉ người có quyền được mở lại." },
  POLICY_REJECTED: { http: 422, retryable: false, message_vi: "Chính sách tự động không cho phép thao tác này." },
  SELF_APPROVAL_FORBIDDEN: { http: 403, retryable: false, message_vi: "Chính sách yêu cầu người duyệt khác người tạo đề xuất." },
  CONFLICT: { http: 409, retryable: false, message_vi: "Dữ liệu đã bị thay đổi bởi người khác. Vui lòng tải lại." },
  AI_TIMEOUT: { http: 503, retryable: true, message_vi: "Trợ lý AI chưa phản hồi kịp. Dữ liệu vẫn xem được, vui lòng thử lại." },
  RATE_LIMITED: { http: 429, retryable: true, message_vi: "Bạn thao tác quá nhanh. Vui lòng thử lại sau ít phút." },
  INTERNAL: { http: 500, retryable: true, message_vi: "Có lỗi hệ thống. Vui lòng thử lại." }
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message_vi: string;
    retryable: boolean;
    field_errors?: Record<string, string>;
    correlation_id: string;
    details?: Record<string, unknown>;
  };
}

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly fieldErrors?: Record<string, string>;
  readonly details?: Record<string, unknown>;
  constructor(code: ErrorCode, message?: string, opts?: { fieldErrors?: Record<string, string>; details?: Record<string, unknown> }) {
    super(message ?? ERROR_CODES[code].message_vi);
    this.code = code;
    this.fieldErrors = opts?.fieldErrors;
    this.details = opts?.details;
  }
}
