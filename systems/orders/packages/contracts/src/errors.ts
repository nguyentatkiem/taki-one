/**
 * Mã lỗi domain (Problem Details, RFC 9457). Đặc tả mục 15: 409 khi phiên bản cũ, 422 khi thiếu điều kiện.
 * Mỗi mã có HTTP status, tiêu đề tiếng Việt mặc định và cờ retryable.
 */
export const ERROR_CODES = {
  AUTH_REQUIRED: { http: 401, retryable: false, title: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." },
  STEP_UP_REQUIRED: { http: 401, retryable: false, title: "Thao tác tiền hoặc tài khoản nhận cần xác thực lại (MFA)." },
  MFA_REQUIRED: { http: 401, retryable: false, title: "Nhập mã xác thực hai bước để tiếp tục." },
  SCOPE_DENIED: { http: 403, retryable: false, title: "Bạn không có quyền với dữ liệu hoặc thao tác này." },
  SEGREGATION_VIOLATION: { http: 403, retryable: false, title: "Người đề nghị không tự duyệt; người duyệt không tự thực hiện giao dịch tiền." },
  LIMIT_EXCEEDED: { http: 403, retryable: false, title: "Số tiền vượt hạn mức duyệt của bạn hoặc ngoài pháp nhân được giao." },
  NOT_FOUND: { http: 404, retryable: false, title: "Không tìm thấy dữ liệu trong phạm vi đang chọn." },
  VALIDATION_FAILED: { http: 422, retryable: false, title: "Dữ liệu nhập chưa hợp lệ." },
  GATE_FAILED: { http: 422, retryable: false, title: "Chưa đủ điều kiện để thực hiện bước này." },
  TAX_NOT_CONFIGURED: { http: 422, retryable: false, title: "Thuế chưa được kế toán xác định. Chỉ lưu nháp, chưa xác nhận được." },
  QUOTE_NOT_ACCEPTED: { http: 422, retryable: false, title: "Báo giá chưa được chấp nhận, đang chờ duyệt hoặc đã hết hạn." },
  SCHEDULE_MISMATCH: { http: 422, retryable: false, title: "Tổng các đợt thu không bằng nghĩa vụ hiện tại của đơn." },
  INSUFFICIENT_AVAILABLE: { http: 422, retryable: false, title: "Số tiền vượt số dư khả dụng (đã tính phần đang giữ chỗ)." },
  CURRENCY_MISMATCH: { http: 422, retryable: false, title: "Khác tiền tệ hoặc pháp nhân; cần luồng quy đổi riêng đã duyệt." },
  EVIDENCE_INSUFFICIENT: { http: 422, retryable: false, title: "Bằng chứng chưa đủ để xác nhận (ảnh chuyển khoản hoặc trang quay về không phải xác nhận ngân hàng)." },
  CONTENT_HASH_MISMATCH: { http: 409, retryable: false, title: "Nội dung đã đổi so với bản được duyệt (hash không khớp)." },
  VERSION_CONFLICT: { http: 409, retryable: false, title: "Bản ghi đã thay đổi sau khi bạn mở. Xem khác biệt trước khi lưu lại." },
  CONFLICT: { http: 409, retryable: false, title: "Yêu cầu xung đột với trạng thái hiện tại." },
  IDEMPOTENCY_CONFLICT: { http: 409, retryable: false, title: "Khoá chống lặp đã dùng cho một yêu cầu khác." },
  APPROVAL_STALE: { http: 409, retryable: false, title: "Hồ sơ đã có phiên bản mới hoặc đã được xử lý. Tải lại trước khi quyết định." },
  ALREADY_DECIDED: { http: 409, retryable: false, title: "Hồ sơ đã có quyết định hợp lệ trước đó." },
  DUPLICATE_SOURCE: { http: 409, retryable: false, title: "Nguồn này đã được ghi nhận trước đó (không tạo bản ghi trùng)." },
  OUTCOME_UNKNOWN: { http: 409, retryable: false, title: "Kết quả bên ngoài chưa rõ. Tra soát theo mã yêu cầu trước khi thử lại." },
  WEBHOOK_SIGNATURE_INVALID: { http: 401, retryable: false, title: "Chữ ký webhook không hợp lệ hoặc đã quá hạn." },
  AUTOMATION_FROZEN: { http: 409, retryable: false, title: "Tự động hoá/AI đang bị dừng. Chỉ người có quyền được mở lại." },
  CAPABILITY_UNAVAILABLE: { http: 422, retryable: false, title: "Kết nối chưa được xác minh hoặc chưa hỗ trợ thao tác này." },
  CONNECTOR_UNAVAILABLE: { http: 503, retryable: true, title: "Hệ thống bên ngoài chưa phản hồi. Trạng thái được giữ để tra soát." },
  TOOL_DENIED: { http: 403, retryable: false, title: "Công cụ nằm ngoài danh sách được phép của agent." },
  BUDGET_EXCEEDED: { http: 422, retryable: false, title: "Vượt hạn mức chạy agent. Đã dừng có checkpoint." },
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
