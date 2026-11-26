/** Định dạng tiếng Việt dùng chung. Giá trị null hiển thị "Chưa có dữ liệu", không thay bằng 0. */
export const NO_DATA = 'Chưa có dữ liệu';

const nf = new Intl.NumberFormat('vi-VN');

export function formatNumber(n: number | null | undefined, empty = NO_DATA): string {
  if (n == null || Number.isNaN(n)) return empty;
  return nf.format(n);
}

export function formatCompact(n: number | null | undefined, empty = NO_DATA): string {
  if (n == null) return empty;
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tỷ`;
  if (a >= 1e6) return `${(n / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} triệu`;
  if (a >= 1e4) return `${(n / 1e3).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} nghìn`;
  return nf.format(n);
}

export function formatPercent(n: number | null | undefined, digits = 0, empty = NO_DATA): string {
  if (n == null) return empty;
  return `${(n * 100).toLocaleString('vi-VN', { maximumFractionDigits: digits })}%`;
}

const DECIMALS: Record<string, number> = { VND: 0, USD: 2, EUR: 2, JPY: 0 };
export function formatMoney(minor: number | null | undefined, currency = 'VND', empty = NO_DATA): string {
  if (minor == null) return empty;
  const d = DECIMALS[currency] ?? 2;
  const major = minor / 10 ** d;
  if (currency === 'VND') return `${nf.format(Math.round(major))}đ`;
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency, maximumFractionDigits: d }).format(major);
}

export function formatDateTime(d: string | Date | null | undefined, timeZone?: string, empty = '-'): string {
  if (!d) return empty;
  return new Intl.DateTimeFormat('vi-VN', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(d));
}

export function formatDate(d: string | Date | null | undefined, timeZone?: string, empty = '-'): string {
  if (!d) return empty;
  return new Intl.DateTimeFormat('vi-VN', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(d));
}

export function formatTime(d: string | Date | null | undefined, timeZone?: string): string {
  if (!d) return '-';
  return new Intl.DateTimeFormat('vi-VN', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(d));
}

export function formatRelative(d: string | Date | null | undefined, now = Date.now()): string {
  if (!d) return '-';
  const s = Math.round((now - new Date(d).getTime()) / 1000);
  const abs = Math.abs(s);
  const suffix = s >= 0 ? 'trước' : 'nữa';
  if (abs < 60) return s >= 0 ? 'vừa xong' : 'trong giây lát';
  if (abs < 3600) return `${Math.round(abs / 60)} phút ${suffix}`;
  if (abs < 86400) return `${Math.round(abs / 3600)} giờ ${suffix}`;
  if (abs < 86400 * 30) return `${Math.round(abs / 86400)} ngày ${suffix}`;
  return formatDate(d);
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '-';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} phút ${s % 60 ? `${s % 60} giây` : ''}`.trim();
  return `${Math.floor(m / 60)} giờ ${m % 60} phút`;
}

export function msToTimecode(ms: number | null | undefined): string {
  if (ms == null) return '--:--';
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ');
}
