/** Định dạng hiển thị dùng chung (tiếng Việt). Tiền nhận chuỗi minor units từ API. */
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

/** "2,2 triệu/ngày" */
export function perDay(minor: string | null | undefined): string {
  if (minor === null || minor === undefined) return "N/A";
  // import động tránh vòng lặp
  const v = Number(minor);
  if (v >= 1_000_000) return `${(v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} triệu/ngày`;
  return `${v.toLocaleString("vi-VN")} đ/ngày`;
}

export function shortDate(iso: string): string {
  const d = iso.slice(0, 10).split("-");
  return `${d[2]}/${d[1]}`;
}

export const PROVIDER_LABEL: Record<string, string> = { meta: "Meta", tiktok: "TikTok", google: "Google", ga4: "GA4", crm: "CRM", orders: "ERP đơn hàng", webhook: "Webhook" };
