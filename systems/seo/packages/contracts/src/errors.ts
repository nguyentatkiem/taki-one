/**
 * Mã lỗi nội bộ theo docs/spec/docs/02_data_api.md mục 4 (Problem Details).
 * Mỗi mã có HTTP status, tiêu đề tiếng Việt mặc định và cờ retryable.
 */
export const ERROR_CODES = {
  AUTH_REQUIRED: { http: 401, retryable: false, title: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." },
  FORBIDDEN_SCOPE: { http: 403, retryable: false, title: "Bạn không có quyền với dự án, website hoặc thao tác này." },
  NOT_FOUND: { http: 404, retryable: false, title: "Không tìm thấy dữ liệu trong phạm vi đang chọn." },
  VALIDATION_FAILED: { http: 422, retryable: false, title: "Dữ liệu nhập chưa hợp lệ." },
  VERSION_CONFLICT: { http: 409, retryable: false, title: "Tài nguyên đã thay đổi sau khi bạn mở. Xem khác biệt trước khi lưu lại." },
  APPROVAL_INVALID: { http: 409, retryable: false, title: "Phê duyệt không còn khớp nội dung, phạm vi, phiên bản hoặc đã hết hạn." },
  CAPABILITY_UNAVAILABLE: { http: 422, retryable: false, title: "Kết nối hoặc API chưa hỗ trợ thao tác này." },
  DATA_STALE: { http: 409, retryable: true, title: "Dữ liệu quá cũ để ra quyết định. Cần đồng bộ lại." },
  HARD_BLOCKER: { http: 422, retryable: false, title: "Còn lỗi chặn (claim, kỹ thuật hoặc chính sách). Xử lý từng lỗi trước." },
  BUDGET_EXCEEDED: { http: 422, retryable: false, title: "Vượt hạn mức chi phí hoặc phần đã giữ chỗ. Không tự nâng hạn mức." },
  REMOTE_UNKNOWN: { http: 202, retryable: false, title: "Chưa xác định kết quả từ hệ thống đích. Đang đối soát, không gửi lại mù." },
  REMOTE_VERSION_CHANGED: { http: 409, retryable: false, title: "Bản trên CMS đã bị sửa ngoài hệ thống. Cần đọc lại, gộp và duyệt lại." },
  RATE_LIMITED: { http: 429, retryable: true, title: "Vượt hạn mức gọi. Hệ thống sẽ thử lại theo lịch." },
  SCOPE_UNSAFE: { http: 422, retryable: false, title: "URL, DNS hoặc redirect nằm ngoài phạm vi an toàn. Đã chặn và ghi audit." },
  IDEMPOTENCY_CONFLICT: { http: 409, retryable: false, title: "Khoá chống lặp đã dùng cho một yêu cầu khác." },
  AUTOMATION_FROZEN: { http: 409, retryable: false, title: "Tự động hoá đang bị dừng. Chỉ người có quyền được mở lại." },
  SELF_APPROVAL_FORBIDDEN: { http: 403, retryable: false, title: "Người tạo thay đổi rủi ro cao không được tự duyệt." },
  POLICY_REJECTED: { http: 422, retryable: false, title: "Chính sách tự động không cho phép thao tác này." },
  DAG_CYCLE: { http: 422, retryable: false, title: "Phụ thuộc tạo vòng lặp." },
  PREVIEW_STALE: { http: 409, retryable: false, title: "Dữ liệu đầu vào đã đổi sau khi xem trước. Cần xem trước lại." },
  CONFLICT: { http: 409, retryable: false, title: "Yêu cầu xung đột với trạng thái hiện tại." },
  INTERNAL: { http: 500, retryable: true, title: "Có lỗi hệ thống. Vui lòng thử lại." }
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/** Problem Details (RFC 9457) mở rộng: code, trace_id, retryable, field_errors, safe_context. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  detail: string;
  trace_id: string;
  retryable: boolean;
  field_errors?: Record<string, string>;
  safe_context?: Record<string, unknown>;
}

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly fieldErrors?: Record<string, string>;
  readonly context?: Record<string, unknown>;
  constructor(code: ErrorCode, message?: string, opts?: { fieldErrors?: Record<string, string>; context?: Record<string, unknown> }) {
    super(message ?? ERROR_CODES[code].title);
    this.code = code;
    this.fieldErrors = opts?.fieldErrors;
    this.context = opts?.context;
  }
}
