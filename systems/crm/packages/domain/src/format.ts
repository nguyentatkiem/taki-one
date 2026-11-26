/**
 * Định dạng hiển thị tiếng Việt. Dùng được ở cả server và trình duyệt.
 * Nhận tiền dưới dạng chuỗi minor units hoặc bigint để không mất độ chính xác.
 */
const EXP: Record<string, number> = { VND: 0, USD: 2, EUR: 2, JPY: 0, THB: 2, SGD: 2 };

function toMajor(minor: string | bigint | number, currency: string): number {
  const exp = EXP[currency] ?? 2;
  const n = typeof minor === "bigint" ? Number(minor) : typeof minor === "string" ? Number(minor) : minor;
  return n / 10 ** exp;
}

const nf0 = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1, minimumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });

/** 120000000 VND → "120 triệu"; 2200000 → "2,2 triệu"; 120000 → "120.000 đ". */
export function formatMoneyShort(minor: string | bigint | number | null | undefined, currency = "VND"): string {
  if (minor === null || minor === undefined || minor === "") return "N/A";
  const v = toMajor(minor, currency);
  if (currency !== "VND") return `${nf2.format(v)} ${currency}`;
  const abs = Math.abs(v);
  if (abs >= 1_000_000_000) return `${nf1.format(v / 1_000_000_000)} tỷ`;
  if (abs >= 1_000_000) return `${nf1.format(v / 1_000_000)} triệu`;
  return `${nf0.format(v)} đ`;
}

/** Đầy đủ: 120.000.000 đ */
export function formatMoneyFull(minor: string | bigint | number | null | undefined, currency = "VND"): string {
  if (minor === null || minor === undefined || minor === "") return "N/A";
  const v = toMajor(minor, currency);
  if (currency === "VND") return `${nf0.format(v)} đ`;
  return `${nf2.format(v)} ${currency}`;
}

export function formatNumber(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "N/A";
  return new Intl.NumberFormat("vi-VN", { maximumFractionDigits: digits }).format(n);
}

export function formatPercent(r: number | null | undefined, digits = 1): string {
  if (r === null || r === undefined || Number.isNaN(r)) return "N/A";
  return `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(r * 100)}%`;
}

export function formatSignedPercent(r: number | null | undefined, digits = 1): string {
  if (r === null || r === undefined || Number.isNaN(r)) return "N/A";
  const s = formatPercent(Math.abs(r), digits);
  return r > 0 ? `+${s}` : r < 0 ? `-${s}` : s;
}

export function formatRatio(r: number | null | undefined, digits = 1): string {
  if (r === null || r === undefined || Number.isNaN(r)) return "N/A";
  return nf2.format(Number(r.toFixed(digits)));
}

const TZ = "Asia/Ho_Chi_Minh";

/** 29/11/2026 10:24 theo timezone doanh nghiệp. */
export function formatDateTime(iso: string | null | undefined, timeZone = TZ): string {
  if (!iso) return "N/A";
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat("vi-VN", {
    timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false
  }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}/${g("month")}/${g("year")} ${g("hour")}:${g("minute")}`;
}

export function formatDate(iso: string | null | undefined, timeZone = TZ): string {
  if (!iso) return "N/A";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, d] = iso.split("-");
    return `${d}/${m}/${y}`;
  }
  const p = new Intl.DateTimeFormat("vi-VN", { timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}/${g("month")}/${g("year")}`;
}

/** "2 phút trước" so với mốc now. */
export function formatRelative(iso: string | null | undefined, nowIso: string): string {
  if (!iso) return "chưa đồng bộ";
  const diff = (new Date(nowIso).getTime() - new Date(iso).getTime()) / 1000;
  if (diff < 0) return "vừa xong";
  if (diff < 60) return "vừa xong";
  if (diff < 3600) return `${Math.floor(diff / 60)} phút trước`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} giờ trước`;
  return `${Math.floor(diff / 86400)} ngày trước`;
}

/** Ngày địa phương (YYYY-MM-DD) của một thời điểm UTC theo timezone. 00:00 VN khác 00:00 UTC. */
export function localDate(iso: string | Date, timeZone = TZ): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return p;
}

/**
 * Tiền CRM: chuỗi decimal ĐƠN VỊ CHÍNH (VND đồng, USD đô la) từ API. null → "Chưa có dữ liệu" (không thay bằng 0).
 * short: 72.000.000 → "72 triệu".
 */
export function money(amount: string | number | null | undefined, currency = "VND", opts: { short?: boolean; empty?: string } = {}): string {
  if (amount === null || amount === undefined || amount === "") return opts.empty ?? "Chưa có dữ liệu";
  const v = Number(amount);
  if (currency === "VND") {
    if (opts.short) {
      const abs = Math.abs(v);
      if (abs >= 1_000_000_000) return `${nf1.format(v / 1_000_000_000)} tỷ`;
      if (abs >= 1_000_000) return `${nf1.format(v / 1_000_000)} triệu`;
    }
    return `${nf0.format(v)} đ`;
  }
  return `${nf2.format(v)} ${currency}`;
}
