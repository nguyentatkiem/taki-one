/**
 * Dựng số liệu dẫn xuất cho tool đọc (dùng ở tầng ứng dụng khi trả kết quả tool).
 * Tỷ lệ tổng = tổng tử / tổng mẫu; mẫu số 0 → null (N/A), không thay bằng 0.
 */
import type { ChannelTotals, MetricRef } from "./types";

export function divMoney(numMinor: string, den: number): string | null {
  if (!den) return null;
  const a = BigInt(numMinor);
  const d = BigInt(den);
  const q = a / d;
  return ((a % d) * 2n >= d ? q + 1n : q).toString();
}

export function ratio(num: number, den: number): number | null {
  if (!den) return null;
  return Math.round((num / den) * 1_000_000) / 1_000_000;
}

export const METRIC_LABEL: Record<string, string> = {
  spend: "Chi tiêu",
  impressions: "Lượt hiển thị",
  link_clicks: "Click liên kết",
  platform_leads: "Lead nền tảng",
  cpa_platform: "CPA (chi phí / lead nền tảng)",
  cpc_link: "CPC liên kết",
  ctr_link: "CTR liên kết",
  cvr_platform: "Tỷ lệ chuyển đổi (lead / click)",
  qualified_leads: "Lead đạt (CRM)",
  cost_per_qualified_lead: "Chi phí lead đạt"
};

/** Số liệu của một kênh trong một kỳ, scope = "<provider>:<period>". */
export function channelMetricRefs(t: ChannelTotals, period: string, snapshotId: string | null, sourceRef: string): MetricRef[] {
  const scope = `${t.provider}:${period}`;
  const m = (key: string, value: string | number | null, unit: MetricRef["unit"]): MetricRef => ({ key, scope, label: METRIC_LABEL[key] ?? key, value, unit, snapshot_id: snapshotId, source_ref: sourceRef });
  return [
    m("spend", t.spend_minor, "money"),
    m("impressions", t.impressions, "count"),
    m("link_clicks", t.link_clicks, "count"),
    m("platform_leads", t.platform_leads, "count"),
    m("cpa_platform", divMoney(t.spend_minor, t.platform_leads), "money"),
    m("cpc_link", divMoney(t.spend_minor, t.link_clicks), "money"),
    m("ctr_link", ratio(t.link_clicks, t.impressions), "ratio"),
    m("cvr_platform", ratio(t.platform_leads, t.link_clicks), "ratio")
  ];
}

export function findMetric(metrics: MetricRef[], key: string, scope: string): MetricRef | undefined {
  return metrics.find((m) => m.key === key && m.scope === scope);
}

export function pctChange(cur: string | number | null | undefined, prev: string | number | null | undefined): number | null {
  if (cur === null || cur === undefined || prev === null || prev === undefined) return null;
  const c = Number(cur);
  const p = Number(prev);
  if (!p) return null;
  return Math.round(((c - p) / Math.abs(p)) * 10000) / 10000;
}
