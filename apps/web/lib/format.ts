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

export function shortDate(iso: string): string {
  const d = iso.slice(0, 10).split("-");
  return `${d[2]}/${d[1]}`;
}

/** Hiển thị tỷ lệ kèm tử/mẫu; null → N/A kèm lý do. */
export function rateText(r: { value: number | null; numerator?: number | null; denominator?: number | null; reason_null?: string | null } | null | undefined, digits = 1): string {
  if (!r || r.value === null || r.value === undefined) return "N/A";
  const pct = `${(r.value * 100).toLocaleString("vi-VN", { maximumFractionDigits: digits, minimumFractionDigits: digits })}%`;
  return pct;
}

export const PROVIDER_LABEL: Record<string, string> = { gsc: "Search Console", gsc_bigquery: "GSC BigQuery", ga4: "GA4", crm: "CRM", wordpress: "WordPress", shopify: "Shopify", webflow: "Webflow", serp_provider: "SERP provider", keyword_provider: "Keyword provider", backlink_provider: "Backlink provider", crux: "CrUX / PSI", pagespeed: "PageSpeed", indexnow: "IndexNow", bing_wmt: "Bing Webmaster", ai_visibility: "AI visibility", local_profile: "Hồ sơ địa phương", catalog_feed: "Catalog feed" };
