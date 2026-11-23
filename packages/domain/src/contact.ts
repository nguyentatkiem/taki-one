/**
 * Chuẩn hoá danh tính liên hệ (đặc tả mục 5): điện thoại theo mã quốc gia đã biết (giữ giá trị gốc để đối chiếu),
 * email bỏ khoảng trắng ngoài + chuẩn hoá miền (KHÔNG tự xoá dấu chấm hay phần +). Chuỗi không hợp lệ trả lỗi rõ ràng.
 */
export interface PhoneResult { ok: boolean; e164: string | null; raw: string; error: string | null }

const COUNTRY_CODES: Record<string, string> = { VN: "84" };

export function normalizePhone(raw: string | null | undefined, defaultCountry = "VN"): PhoneResult {
  const src = (raw ?? "").trim();
  if (!src) return { ok: false, e164: null, raw: src, error: "Chưa có số điện thoại" };
  if (/[a-zA-Z]/.test(src.replace(/^tel:/i, ""))) return { ok: false, e164: null, raw: src, error: "Số điện thoại chứa ký tự không hợp lệ" };
  const plus = src.replace(/^tel:/i, "").trim().startsWith("+") || src.startsWith("00");
  let digits = src.replace(/\D/g, "");
  if (src.startsWith("00")) digits = digits.slice(2);
  const cc = COUNTRY_CODES[defaultCountry];
  if (!plus) {
    if (digits.startsWith("0") && cc) digits = cc + digits.slice(1);
    else if (cc && digits.startsWith(cc) && digits.length >= 11) {
      /* đã có mã quốc gia không kèm dấu + */
    } else return { ok: false, e164: null, raw: src, error: "Không xác định được mã quốc gia của số điện thoại" };
  }
  if (digits.length < 8 || digits.length > 15) return { ok: false, e164: null, raw: src, error: "Độ dài số điện thoại không hợp lệ" };
  if (digits.startsWith("84")) {
    const national = digits.slice(2);
    if (!(national.length === 9 && /^[35789]/.test(national)) && !(national.length === 10 && national.startsWith("2"))) {
      return { ok: false, e164: null, raw: src, error: "Số điện thoại Việt Nam không đúng định dạng (di động 10 số, cố định 11 số)" };
    }
  }
  return { ok: true, e164: `+${digits}`, raw: src, error: null };
}

export interface EmailResult { ok: boolean; normalized: string | null; raw: string; error: string | null }

export function normalizeEmail(raw: string | null | undefined): EmailResult {
  const src = (raw ?? "").trim();
  if (!src) return { ok: false, normalized: null, raw: src, error: "Chưa có email" };
  const at = src.lastIndexOf("@");
  if (at <= 0 || at === src.length - 1) return { ok: false, normalized: null, raw: src, error: "Email chưa đúng định dạng" };
  const local = src.slice(0, at);
  const domain = src.slice(at + 1).toLowerCase();
  if (/\s/.test(local) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || local.length > 64) return { ok: false, normalized: null, raw: src, error: "Email chưa đúng định dạng" };
  return { ok: true, normalized: `${local}@${domain}`, raw: src, error: null };
}

/** Che hiển thị liên hệ theo quyền: 0912345678 → 091****678, an.pham@minhan.vn → a***@minhan.vn. */
export function maskPhone(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = String(v);
  if (s.length <= 6) return "*".repeat(s.length);
  return `${s.slice(0, s.startsWith("+") ? 4 : 3)}****${s.slice(-3)}`;
}

export function maskEmail(v: string | null | undefined): string | null {
  if (!v) return null;
  const at = v.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${v[0]}***${v.slice(at)}`;
}
