/** Định dạng hiển thị dùng chung (tiếng Việt, múi giờ của người dùng; mặc định Asia/Ho_Chi_Minh). */
export {
  formatNumber as number,
  formatPercent as percent,
  formatSignedPercent as signedPercent,
  formatDateTime as dateTime,
  formatDate as date,
  formatRelative as relative
} from "@taki/domain/format";

/**
 * Tiền từ API là CHUỖI decimal đơn vị chính ("120000000", "-6000000", "12.5"). Định dạng bằng xử lý chuỗi, không qua số thực.
 * money("120000000") → "120.000.000 đ"; money("-6000000") → "−6.000.000 đ"; null → "Chưa xác định".
 */
export function money(v: string | number | null | undefined, currency = "VND"): string {
  if (v === null || v === undefined || v === "") return "Chưa xác định";
  const s = String(v).trim();
  const neg = s.startsWith("-");
  const [int, frac] = s.replace(/^[-+]/, "").split(".");
  const grouped = int.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const f = frac && /[1-9]/.test(frac) ? `,${frac.replace(/0+$/, "")}` : "";
  return `${neg ? "−" : ""}${grouped}${f} ${currency === "VND" ? "đ" : currency}`;
}

/** Rút gọn theo triệu/tỷ cho ô số lớn: "114 triệu", "9,8 triệu", "200.000 đ". */
export function moneyShort(v: string | number | null | undefined, currency = "VND"): string {
  if (v === null || v === undefined || v === "") return "Chưa xác định";
  if (currency !== "VND") return money(v, currency);
  const n = Number(v);
  const abs = Math.abs(n);
  const nf = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
  const sign = n < 0 ? "−" : "";
  if (abs >= 1_000_000_000) return `${sign}${nf.format(abs / 1_000_000_000)} tỷ`;
  if (abs >= 1_000_000) return `${sign}${nf.format(abs / 1_000_000)} triệu`;
  return money(v, currency);
}

/** Số triệu dạng số (cho biểu đồ), chỉ để vẽ, không dùng tính tiền. */
export function millions(v: string | null | undefined): number {
  return v ? Number(v) / 1_000_000 : 0;
}

export const TZ = "Asia/Ho_Chi_Minh";

function parts(iso: string, timeZone = TZ) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { y: g("year"), m: g("month"), d: g("day"), hh: g("hour") === "24" ? "00" : g("hour"), mm: g("minute"), date: `${g("year")}-${g("month")}-${g("day")}` };
}

/** Giờ HH:MM. */
export function timeOf(iso: string | null | undefined, timeZone = TZ): string {
  if (!iso) return "--:--";
  const p = parts(iso, timeZone);
  return `${p.hh}:${p.mm}`;
}

/** Ngày dd/mm/yyyy (nhận ISO hoặc YYYY-MM-DD). */
export function dmy(iso: string | null | undefined, timeZone = TZ): string {
  if (!iso) return "N/A";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso.split("-").reverse().join("/");
  const p = parts(iso, timeZone);
  return `${p.d}/${p.m}/${p.y}`;
}

/** dd/mm */
export function dm(iso: string | null | undefined, timeZone = TZ): string {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) { const [, m, d] = iso.split("-"); return `${d}/${m}`; }
  const p = parts(iso, timeZone);
  return `${p.d}/${p.m}`;
}

export function localDateOf(iso: string, timeZone = TZ): string {
  return parts(iso, timeZone).date;
}

/** Nhãn thời gian trong danh sách hội thoại: hôm nay "09:40", hôm qua "Hôm qua", trong năm "12/01", khác năm "12/01/2025". */
export function chatTime(iso: string | null | undefined, nowIso: string, timeZone = TZ): string {
  if (!iso) return "";
  const a = parts(iso, timeZone);
  const n = parts(nowIso, timeZone);
  if (a.date === n.date) return `${a.hh}:${a.mm}`;
  const y = new Date(Date.parse(`${n.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (a.date === y) return "Hôm qua";
  return a.y === n.y ? `${a.d}/${a.m}` : `${a.d}/${a.m}/${a.y}`;
}

/** Nhãn ngày phân cách trong khung chat: "Hôm nay", "Hôm qua", "Thứ Hai, 23/11/2026". */
export function dayLabel(iso: string, nowIso: string, timeZone = TZ): string {
  const a = parts(iso, timeZone);
  const n = parts(nowIso, timeZone);
  if (a.date === n.date) return "Hôm nay";
  const y = new Date(Date.parse(`${n.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (a.date === y) return "Hôm qua";
  return `${weekdayName(a.date)}, ${a.d}/${a.m}/${a.y}`;
}

const WD = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
export function weekdayName(date: string): string {
  return WD[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** "21/11/2026 (Hôm nay)", "(Còn 2 ngày)", "(Quá hạn 3 ngày)". */
export function dueHint(dueIso: string | null | undefined, nowIso: string, timeZone = TZ): { text: string; tone: "danger" | "warning" | "muted" } | null {
  if (!dueIso) return null;
  const a = parts(dueIso, timeZone).date;
  const n = parts(nowIso, timeZone).date;
  const diff = Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${n}T00:00:00Z`)) / 86_400_000);
  if (Date.parse(dueIso) < Date.parse(nowIso) && diff <= 0) return { text: diff === 0 ? "Quá giờ hôm nay" : `Quá hạn ${-diff} ngày`, tone: "danger" };
  if (diff === 0) return { text: "Hôm nay", tone: "danger" };
  if (diff === 1) return { text: "Ngày mai", tone: "warning" };
  return { text: `Còn ${diff} ngày`, tone: "muted" };
}

export function fileSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 0 })} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} GB`;
}

export function pct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "Chưa đủ dữ liệu";
  return `${(v * 100).toLocaleString("vi-VN", { maximumFractionDigits: digits })}%`;
}

export function duration(seconds: number | null | undefined): string {
  if (!seconds && seconds !== 0) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
