/** Định dạng hiển thị dùng chung (tiếng Việt). Tiền nhận chuỗi decimal VND từ API; null hiển thị N/A (không thay bằng 0). */
export {
  formatMoneyShort as money,
  formatMoneyFull as moneyFull,
  formatNumber as number,
  formatPercent as percent,
  formatSignedPercent as signedPercent,
  formatRatio as ratio,
  formatDateTime as dateTime,
  formatDate as date,
  formatRelative as relative
} from "@taki/domain/format";

export function shortDate(iso: string): string {
  const d = iso.slice(0, 10).split("-");
  return `${d[2]}/${d[1]}`;
}

/** Phút → "8 giờ 30 phút"; null → N/A. */
export function minutes(m: number | null | undefined): string {
  if (m === null || m === undefined) return "N/A";
  const sign = m < 0 ? "-" : "";
  const a = Math.abs(m);
  const h = Math.floor(a / 60);
  const r = a % 60;
  if (!h) return `${sign}${r} phút`;
  return r ? `${sign}${h} giờ ${r} phút` : `${sign}${h} giờ`;
}

/** Phút → ngày công theo policy (mặc định 480 phút/ngày), chỉ để hiển thị. */
export function workDays(m: number | null | undefined, perDay = 480, digits = 2): string {
  if (m === null || m === undefined) return "N/A";
  return (m / perDay).toLocaleString("vi-VN", { maximumFractionDigits: digits });
}

/** Tỷ lệ chuỗi '0.05' hoặc số → "5%". */
export function ratioPct(v: string | number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || v === "") return "N/A";
  return `${(Number(v) * 100).toLocaleString("vi-VN", { maximumFractionDigits: digits })}%`;
}

/** "2026-11" → "Tháng 11/2026". */
export function periodLabel(p: string | null | undefined): string {
  if (!p) return "N/A";
  const [y, m] = p.split("-");
  return m ? `Tháng ${m}/${y}` : p;
}

/** Giờ địa phương HH:MM của một thời điểm ISO. */
export function timeOf(iso: string | null | undefined, timeZone = "Asia/Ho_Chi_Minh"): string {
  if (!iso) return "--:--";
  return new Intl.DateTimeFormat("vi-VN", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

/** Tiền đã che theo quyền: null kèm cờ redacted → "Đã ẩn theo quyền". */
export function guardedMoney(v: string | null | undefined, redacted: boolean, full = true): string {
  if (redacted) return "Đã ẩn theo quyền";
  if (v === null || v === undefined) return "N/A";
  const n = Number(v);
  return full ? `${n.toLocaleString("vi-VN")} đ` : n.toLocaleString("vi-VN");
}
