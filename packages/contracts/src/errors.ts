/**
 * Mã lỗi domain (Problem Details, RFC 9457). Đặc tả mục 16: code, message tiếng Việt, correlation_id, retryable;
 * 403 thiếu quyền, 409 xung đột (revision, hash, idempotency), 422 thiếu điều kiện nghiệp vụ. Không đưa dữ liệu mật vào thông báo lỗi.
 */
export const ERROR_CODES = {
  AUTH_REQUIRED: { http: 401, retryable: false, title: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại." },
  STEP_UP_REQUIRED: { http: 401, retryable: false, title: "Thao tác này cần xác thực lại (MFA)." },
  MFA_REQUIRED: { http: 401, retryable: false, title: "Nhập mã xác thực hai bước để tiếp tục." },
  SCOPE_DENIED: { http: 403, retryable: false, title: "Bạn không có quyền với dữ liệu hoặc thao tác này." },
  SEGREGATION_VIOLATION: { http: 403, retryable: false, title: "Người lập không được tự duyệt cùng đối tượng (tách người lập và người duyệt)." },
  NOT_FOUND: { http: 404, retryable: false, title: "Không tìm thấy dữ liệu trong phạm vi bạn được xem." },
  VALIDATION_FAILED: { http: 422, retryable: false, title: "Dữ liệu nhập chưa hợp lệ." },
  GATE_FAILED: { http: 422, retryable: false, title: "Chưa đủ điều kiện để thực hiện bước này." },
  CONSENT_REQUIRED: { http: 422, retryable: false, title: "Thiếu chấp thuận bắt buộc nên chưa gửi được." },
  TERMS_NOT_ACCEPTED: { http: 422, retryable: false, title: "Membership cần chấp thuận phiên bản điều khoản hiện hành trước khi tạo hoạt động mới." },
  MEMBERSHIP_INACTIVE: { http: 422, retryable: false, title: "Membership không ở trạng thái hoạt động nên không tạo hoạt động mới được." },
  URL_BLOCKED: { http: 422, retryable: false, title: "URL đích không thuộc danh sách landing được phép (chặn chuyển hướng tuỳ ý)." },
  POLICY_OVERLAP: { http: 409, retryable: false, title: "Đã có phiên bản chính sách hiệu lực chồng thời gian trên cùng phạm vi." },
  ATTRIBUTION_LOCKED: { http: 409, retryable: false, title: "Attribution đã khoá; thay đổi chỉ đi qua yêu cầu xem xét có bằng chứng." },
  PENDING_DATA: { http: 422, retryable: false, title: "Thiếu dữ liệu nguồn (phân bổ dòng hàng) nên chưa tính hoa hồng; không tự chia đều." },
  REFUND_EXCEEDS_BASIS: { http: 422, retryable: false, title: "Khoản hoàn vượt cơ sở đã thu của dòng; cần xác minh nguồn, không âm thầm bỏ qua." },
  INSUFFICIENT_BALANCE: { http: 409, retryable: false, title: "Số khả dụng không đủ để giữ cho lệnh chi (có thể đã được giữ cho lệnh khác)." },
  PAYOUT_BLOCKED: { http: 422, retryable: false, title: "Lệnh chi chưa đủ điều kiện gửi (khấu trừ, chứng từ, ngưỡng chi hoặc tài khoản chưa xác nhận)." },
  PROFILE_UNVERIFIED: { http: 422, retryable: false, title: "Tài khoản nhận tiền chưa được xác minh độc lập." },
  PERIOD_LOCKED: { http: 409, retryable: false, title: "Kỳ đối soát đã chốt; sự kiện muộn ghi sang kỳ mở với tham chiếu kỳ gốc." },
  CONTENT_HASH_MISMATCH: { http: 409, retryable: false, title: "Nội dung đã đổi so với bản bạn đang xem (hash không khớp)." },
  VERSION_CONFLICT: { http: 409, retryable: false, title: "Bản ghi đã thay đổi sau khi bạn mở. Tải lại và xem bản mới trước khi lưu." },
  CONFLICT: { http: 409, retryable: false, title: "Yêu cầu xung đột với trạng thái hiện tại." },
  IDEMPOTENCY_CONFLICT: { http: 409, retryable: false, title: "Khoá chống lặp đã dùng cho một yêu cầu khác." },
  APPROVAL_STALE: { http: 409, retryable: false, title: "Nội dung đã thay đổi hoặc lượt duyệt đã được xử lý. Tải lại và duyệt lại trên bản mới." },
  ALREADY_DECIDED: { http: 409, retryable: false, title: "Yêu cầu đã có quyết định hợp lệ trước đó." },
  REVOKED: { http: 403, retryable: false, title: "Nội dung đã bị thu hồi; không tải mới được." },
  DUPLICATE_SOURCE: { http: 409, retryable: false, title: "Nguồn này đã được ghi nhận trước đó (không tạo bản trùng)." },
  OUTCOME_UNKNOWN: { http: 409, retryable: false, title: "Kết quả bên ngoài chưa rõ. Tra cứu theo mã tham chiếu trước khi thử lại." },
  FILE_REJECTED: { http: 422, retryable: false, title: "Tệp bị từ chối (sai kiểu, quá lớn hoặc không thuộc nguồn của bạn)." },
  MAINTENANCE: { http: 503, retryable: true, title: "Hệ thống đang tạm dừng phục vụ theo runbook." },
  AUTOMATION_FROZEN: { http: 409, retryable: false, title: "Tác vụ tự động đang tạm dừng theo runbook. Chỉ người có quyền được mở lại." },
  CAPABILITY_UNAVAILABLE: { http: 422, retryable: false, title: "Kết nối chưa được cấu hình hoặc chưa hỗ trợ thao tác này." },
  CONNECTOR_UNAVAILABLE: { http: 503, retryable: true, title: "Hệ thống bên ngoài chưa phản hồi. Trạng thái được giữ để tra cứu." },
  TOOL_DENIED: { http: 403, retryable: false, title: "AI chỉ đọc: không có công cụ ghi (đổi tiền, attribution, tài khoản hay gửi chi)." },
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
