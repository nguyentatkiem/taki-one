/** Tiện ích xử lý câu hỏi tiếng Việt (xác định, không gọi mô hình). */

/** Bỏ dấu, viết thường, gộp khoảng trắng để so khớp ý định. */
export function normalizeVi(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function hasAny(text: string, words: string[]): boolean {
  return words.some((w) => text.includes(w));
}

/** Phần trăm trong câu: "tăng 10%" → 0.1. */
export function parsePercent(text: string): number | null {
  const m = text.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (!m) return null;
  const v = Number(m[1].replace(",", "."));
  return Number.isFinite(v) ? v / 100 : null;
}

/**
 * Số tiền VND trong câu (đã bỏ dấu): "len 2,2 trieu" → 2200000; "500.000d" → 500000; "300k" → 300000.
 * Trả null nếu không có số tiền rõ ràng.
 */
export function parseMoneyVnd(normalized: string): bigint | null {
  const m = normalized.match(/(\d{1,3}(?:[.\s]\d{3})+|\d+(?:[.,]\d+)?)\s*(ty|trieu|tr|k|nghin|ngan|d|dong|vnd)\b/);
  if (!m) return null;
  const unit = m[2];
  let raw = m[1];
  let mult = 1;
  if (unit === "ty") mult = 1_000_000_000;
  else if (unit === "trieu" || unit === "tr") mult = 1_000_000;
  else if (unit === "k" || unit === "nghin" || unit === "ngan") mult = 1_000;
  if (/^\d{1,3}(?:[.\s]\d{3})+$/.test(raw)) raw = raw.replace(/[.\s]/g, "");
  else raw = raw.replace(",", ".");
  const v = Number(raw) * mult;
  if (!Number.isFinite(v) || v <= 0) return null;
  return BigInt(Math.round(v));
}

/** Có URL hoặc đường dẫn endpoint tuỳ ý trong chuỗi. */
export function looksLikeEndpoint(s: string): boolean {
  return /[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^\s*\/\//.test(s) || /\b(localhost|127\.0\.0\.1|169\.254\.|graph\.facebook|googleapis\.com|business-api\.tiktok)/i.test(s);
}

/** Che dữ liệu cá nhân khi người xem không có quyền pii.export. */
export function maskEmail(email: string): string {
  const [u, d] = email.split("@");
  if (!d) return "***";
  return `${u.slice(0, 1)}***@${d}`;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "***";
  return `${digits.slice(0, 2)}*** ***${digits.slice(-2)}`;
}

export function maskName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts.map((p, i) => (i === parts.length - 1 ? p : `${p.slice(0, 1)}.`)).join(" ");
}

/** Câu cam kết doanh thu/thu nhập: không được xuất hiện trong nội dung sinh ra. */
export const COMMITMENT_PATTERN = /(cam k[eế]t|đảm bảo|dam bao|bảo đảm|bao dam|chắc chắn|chac chan)\s+(t[aă]ng\s+)?(doanh thu|thu nh[aậ]p|l[oợ]i nhu[aậ]n|lãi|lai|ra đơn|ra don)|t[aă]ng doanh thu\s+\d+\s*%|x\s*\d+\s+doanh thu/i;

export function containsCommitment(text: string): boolean {
  return COMMITMENT_PATTERN.test(text);
}

/** Các con số trong văn bản (dùng để phát hiện số liệu chưa có nguồn). */
export function extractNumbers(text: string): string[] {
  const out: string[] = [];
  const re = /\d+(?:[.,]\d+)*(?:\s*%)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[0].replace(/\s+/g, ""));
  return out;
}

/** So khớp một con số có xuất hiện trong văn bản nguồn hay không (bỏ dấu chấm phân cách nghìn). */
export function numberBackedBy(num: string, sources: string[]): boolean {
  const n = num.replace(/[.,%\s]/g, "");
  if (!n) return true;
  return sources.some((s) => extractNumbers(s).some((tok) => tok.replace(/[.,%\s]/g, "") === n));
}
