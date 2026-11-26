/**
 * Mã lỗi domain theo đặc tả mục 16 (Problem Details).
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
  APPROVAL_STALE: { http: 409, retryable: false, title: "Yêu cầu duyệt đã gắn với phiên bản cũ hoặc đã được xử lý. Tải lại phiên bản hiện hành trước khi quyết định." },
  ALREADY_DECIDED: { http: 409, retryable: false, title: "Yêu cầu đã có quyết định hợp lệ trước đó." },
  SEGREGATION_VIOLATION: { http: 403, retryable: false, title: "Người đề nghị không tự duyệt ngoại lệ của chính mình." },
  MEMBER_INACTIVE: { http: 409, retryable: false, title: "Nhân viên đã nghỉ, đang nghỉ phép hoặc bị khoá; không nhận lead/việc mới." },
  MFA_REQUIRED: { http: 401, retryable: false, title: "Nhập mã xác thực hai bước để tiếp tục." },
  DUPLICATE_SUSPECTED: { http: 409, retryable: false, title: "Có bản ghi có thể trùng trong doanh nghiệp. Xem gợi ý trước khi lưu." },
  CONTACT_REQUIRED: { http: 422, retryable: false, title: "Cần ít nhất một phương thức liên hệ hợp lệ." },
  STAGE_GATE_FAILED: { http: 422, retryable: false, title: "Chưa đủ điều kiện chuyển giai đoạn." },
  QUOTE_NOT_ISSUABLE: { http: 422, retryable: false, title: "Báo giá chưa đủ điều kiện phát hành." },
  QUOTE_IMMUTABLE: { http: 409, retryable: false, title: "Phiên bản báo giá đã phát hành hoặc khách đã chấp nhận nên không sửa được. Tạo phiên bản thay thế." },
  TAX_NOT_CONFIGURED: { http: 422, retryable: false, title: "Chưa cấu hình thuế cho sản phẩm. Không phát hành bản thanh toán cuối." },
  WON_EVIDENCE_REQUIRED: { http: 422, retryable: false, title: "Chốt thắng cần báo giá khách đã chấp nhận hoặc bằng chứng được duyệt." },
  CONTACT_SUPPRESSED: { http: 422, retryable: false, title: "Khách đã từ chối liên hệ cho kênh/mục đích này. Không gửi." },
  CONNECTOR_UNAVAILABLE: { http: 503, retryable: true, title: "Kết nối chưa sẵn sàng. Chưa gửi; nội dung được giữ lại." },
  IMPORT_REJECTED: { http: 422, retryable: false, title: "Tệp nhập bị chặn do không an toàn hoặc vượt giới hạn." },
  WEBHOOK_SIGNATURE_INVALID: { http: 401, retryable: false, title: "Chữ ký webhook không hợp lệ hoặc đã quá hạn." },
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
  /** Mã truy vết hỗ trợ (đặc tả mục 16: response lỗi có code, message, field_errors, correlation_id). */
  correlation_id: string;
  message: string;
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
