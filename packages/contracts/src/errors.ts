/**
 * Mã lỗi domain (Problem Details, RFC 9457). Đặc tả mục 19: code, message tiếng Việt, correlation_id, retryable; không đưa nội dung mật vào thông báo lỗi.
 * Mỗi mã có HTTP status, tiêu đề tiếng Việt mặc định và cờ retryable.
 */
export const ERROR_CODES = {
  AUTH_REQUIRED: { http: 401, retryable: false, title: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." },
  STEP_UP_REQUIRED: { http: 401, retryable: false, title: "Thao tác này cần xác thực lại (MFA)." },
  MFA_REQUIRED: { http: 401, retryable: false, title: "Nhập mã xác thực hai bước để tiếp tục." },
  SCOPE_DENIED: { http: 403, retryable: false, title: "Bạn không có quyền với dữ liệu hoặc thao tác này." },
  SEGREGATION_VIOLATION: { http: 403, retryable: false, title: "Tác giả không tự duyệt tài liệu cần tách người duyệt theo chính sách." },
  NOT_FOUND: { http: 404, retryable: false, title: "Không tìm thấy dữ liệu trong phạm vi bạn được xem." },
  VALIDATION_FAILED: { http: 422, retryable: false, title: "Dữ liệu nhập chưa hợp lệ." },
  GATE_FAILED: { http: 422, retryable: false, title: "Chưa đủ điều kiện để thực hiện bước này." },
  METADATA_INCOMPLETE: { http: 422, retryable: false, title: "Thiếu metadata bắt buộc (chủ sở hữu, phạm vi, kỳ rà soát, mức bảo mật) nên chưa gửi duyệt được." },
  SOP_GRAPH_INVALID: { http: 422, retryable: false, title: "Sơ đồ SOP chưa hợp lệ (bước mồ côi, nhánh không kết thúc hoặc vòng lặp không giới hạn)." },
  EVIDENCE_INSUFFICIENT: { http: 422, retryable: false, title: "Còn thiếu bằng chứng bắt buộc; dấu tích checklist không thay thế bằng chứng." },
  FILE_REJECTED: { http: 422, retryable: false, title: "Tệp bị cách ly (sai kiểu, quá lớn hoặc nghi mã độc). Không phân tích, không lập chỉ mục." },
  URL_BLOCKED: { http: 422, retryable: false, title: "URL bị chặn (không thuộc danh sách cho phép, trỏ địa chỉ nội bộ hoặc chuyển hướng không hợp lệ)." },
  OVERRIDE_FORBIDDEN: { http: 422, retryable: false, title: "Trường này là luật cấm/bảo mật của tầng trên; tầng dưới không được nới lỏng." },
  NOT_READY: { http: 409, retryable: false, title: "Bản hiện hành chưa sẵn sàng cho AI (chỉ mục chưa xong hoặc lỗi)." },
  CONTENT_HASH_MISMATCH: { http: 409, retryable: false, title: "Nội dung đã đổi so với bản bạn đang xem (hash không khớp)." },
  VERSION_CONFLICT: { http: 409, retryable: false, title: "Bản ghi đã thay đổi sau khi bạn mở. Xem khác biệt trước khi lưu lại." },
  CONFLICT: { http: 409, retryable: false, title: "Yêu cầu xung đột với trạng thái hiện tại." },
  IDEMPOTENCY_CONFLICT: { http: 409, retryable: false, title: "Khoá chống lặp đã dùng cho một yêu cầu khác." },
  APPROVAL_STALE: { http: 409, retryable: false, title: "Nội dung đã có bản mới hoặc lượt duyệt đã được xử lý. Tải lại và xem bản mới trước khi quyết định." },
  ALREADY_DECIDED: { http: 409, retryable: false, title: "Yêu cầu đã có quyết định hợp lệ trước đó." },
  RELEASE_OVERLAP: { http: 409, retryable: false, title: "Khoảng hiệu lực chồng lấn hoặc con trỏ hiện hành đã đổi (predecessor không khớp)." },
  REVOKED: { http: 403, retryable: false, title: "Nguồn đã bị thu hồi hoặc chặn phục vụ." },
  DUPLICATE_SOURCE: { http: 409, retryable: false, title: "Nguồn này đã được ghi nhận trước đó (không tạo bản trùng)." },
  OUTCOME_UNKNOWN: { http: 409, retryable: false, title: "Kết quả bên ngoài chưa rõ. Tra cứu theo mã tham chiếu trước khi thử lại." },
  LEGAL_HOLD: { http: 409, retryable: false, title: "Tài liệu đang bị giữ theo lưu trữ pháp lý; không xoá vật lý." },
  MAINTENANCE: { http: 503, retryable: true, title: "Hệ thống đang khôi phục hoặc tạm dừng phục vụ theo runbook." },
  AUTOMATION_FROZEN: { http: 409, retryable: false, title: "AI/tự động hoá đang bị tắt theo runbook. Chỉ người có quyền được mở lại." },
  CAPABILITY_UNAVAILABLE: { http: 422, retryable: false, title: "Kết nối chưa được cấu hình hoặc chưa hỗ trợ thao tác này." },
  CONNECTOR_UNAVAILABLE: { http: 503, retryable: true, title: "Hệ thống bên ngoài chưa phản hồi. Trạng thái được giữ để tra cứu." },
  TOOL_DENIED: { http: 403, retryable: false, title: "Hành động nằm ngoài danh sách được phép của agent." },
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
