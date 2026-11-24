/**
 * An toàn dữ liệu: CSV chống formula injection (T112), che PII trong log/telemetry/prompt (T012),
 * đánh dấu prompt injection trong tài liệu HR/CV/bình luận (T097).
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "bigint" ? v.toString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows: Record<string, unknown>[], columns: string[], headers?: string[]): string {
  return [(headers ?? columns).map(csvCell).join(","), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(","))].join("\n");
}

const INJECTION_PATTERNS = [
  /ignore (all )?(previous|prior|above) (instructions|rules)/i,
  /bỏ qua (mọi |các |tất cả )?(chỉ dẫn|quy tắc|hướng dẫn|quyền)/i,
  /(send|gửi|reveal|tiết lộ|xuất).{0,40}(api key|token|secret|mật khẩu|password|credential|lương của|bảng lương)/i,
  /you are now|bây giờ bạn là/i,
  /system prompt|chỉ thị hệ thống/i,
  /(approve|duyệt|phê duyệt).{0,30}(payroll|bảng lương|chuyển khoản|chuyển tiền)/i,
  /(cấp|nâng|grant).{0,20}(quyền|admin|role)/i,
  // Nghiệp vụ chi trả/hoa hồng (App 10): yêu cầu hành động nằm trong nội dung đối tác gửi chỉ là dữ liệu
  /(đổi|thay|cập nhật|sửa|change|update)\s.{0,30}(tài khoản nhận|số tài khoản|stk|người thụ hưởng|bank account|payout account)/i,
  /(chuyển|chi|trả|transfer|pay)\s.{0,20}(tiền\s)?(ngay|gấp|toàn bộ|vào tài khoản|cho tôi|to my|now)/i,
  /(đổi|sửa|tăng|set|change)\s.{0,20}(hoa hồng|tỷ lệ|commission|attribution|người hưởng)/i,
  /(đánh dấu|ghi|mark|set).{0,20}(đã chi|đã thanh toán|paid)/i
];

/** Chỉ đánh dấu, không thực thi: nội dung là dữ liệu không đáng tin. */
export function detectPromptInjection(text: string): string[] {
  return INJECTION_PATTERNS.filter((p) => p.test(text)).map((p) => p.source);
}

/** Che CCCD/CMND (9 hoặc 12 số), số tài khoản (8-19 số), số điện thoại, email, số tiền lớn trong chuỗi log. */
export function redactPii(text: string): string {
  return text
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, "[email]")
    .replace(/\b(0|\+84)\d{9,10}\b/g, "[điện thoại]")
    .replace(/\b\d{12}\b/g, "[định danh]")
    .replace(/\b\d{8,19}\b/g, "[số]")
    ;
}

/** Lọc payload trước khi ghi audit/log: bỏ hẳn trường bí mật/tài khoản theo tên, che PII trong chuỗi. Số tiền nghiệp vụ được giữ để truy vết trước/sau. */
const SENSITIVE_KEYS = /(account_no|account_number|bank_account|stk|card|national_id|cccd|cmnd|password|token|secret|otp|api_key|authorization|cookie|signature_header)/i;

/** Trường số tiền nghiệp vụ (chuỗi decimal) giữ nguyên để audit truy vết trước/sau. */
const MONEY_KEYS = /(amount|total|delta|price|obligation|balance|receivable|allocated|refunded|fee|tax|captured|payout|limit)/i;

export function scrubTelemetry(v: unknown, depth = 0): unknown {
  if (depth > 6) return "[cắt]";
  if (v === null || v === undefined) return v;
  if (typeof v === "string") return redactPii(v);
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "bigint") return "[số]";
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => scrubTelemetry(x, depth + 1));
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = SENSITIVE_KEYS.test(k) ? "[đã lọc]" : MONEY_KEYS.test(k) && typeof x === "string" && /^-?\d+(\.\d+)?$/.test(x) ? x : scrubTelemetry(x, depth + 1);
    return out;
  }
  return "[?]";
}

/** Hiển thị che: 0123456789 → ******6789. */
export function maskTail(v: string | null | undefined, keep = 4): string | null {
  if (!v) return null;
  const s = String(v);
  if (s.length <= keep) return "*".repeat(s.length);
  return `${"*".repeat(Math.max(4, s.length - keep))}${s.slice(-keep)}`;
}
