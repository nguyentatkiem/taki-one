import { ERROR_CODES, type ErrorCode, type FieldErrors } from '@tva/contracts';

/** Lỗi nghiệp vụ có mã ổn định; API chuyển thành phong bì lỗi chuẩn, không lộ stack. */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fieldErrors?: FieldErrors;
  readonly retryable: boolean;
  readonly details?: unknown;
  constructor(code: ErrorCode, message: string, opts: { fieldErrors?: FieldErrors; retryable?: boolean; details?: unknown } = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = ERROR_CODES[code];
    this.fieldErrors = opts.fieldErrors;
    this.retryable = opts.retryable ?? (code === 'provider_unavailable' || code === 'rate_limited');
    this.details = opts.details;
  }
}

export const notFound = (what = 'Bản ghi') => new DomainError('not_found', `${what} không tồn tại trong phạm vi của bạn`);
export const forbidden = (msg = 'Bạn không có quyền thực hiện thao tác này') => new DomainError('forbidden', msg);
export const conflict = (msg: string, details?: unknown) => new DomainError('revision_conflict', msg, { details });
export const rule = (msg: string, details?: unknown) => new DomainError('business_rule', msg, { details });
export const invalid = (fieldErrors: FieldErrors, msg = 'Dữ liệu chưa hợp lệ') =>
  new DomainError('validation_failed', msg, { fieldErrors });
