/**
 * Hợp đồng số liệu (đặc tả mục 5). Tỷ lệ tổng tính từ tổng tử / tổng mẫu,
 * không lấy trung bình các hàng. Không cộng reach/unique users giữa breakdown.
 */
export type Aggregation = "sum" | "ratio" | "non_additive";
export type GoodDirection = "up" | "down" | "neutral";

export interface MetricDefinition {
  key: string;
  name: string;
  unit: "money" | "count" | "ratio" | "multiple";
  aggregation: Aggregation;
  numerator?: string;
  denominator?: string;
  formula_vi: string;
  na_condition_vi: string;
  good_direction: GoodDirection;
  source_vi: string;
}

export const METRICS: Record<string, MetricDefinition> = {
  spend: { key: "spend", name: "Chi tiêu", unit: "money", aggregation: "sum", formula_vi: "Tổng chi tiêu quảng cáo nền tảng báo cáo trong kỳ", na_condition_vi: "Thiếu ngày dữ liệu thì đánh dấu một phần", good_direction: "neutral", source_vi: "Nền tảng quảng cáo" },
  impressions: { key: "impressions", name: "Lượt hiển thị", unit: "count", aggregation: "sum", formula_vi: "Tổng lượt hiển thị", na_condition_vi: "Không có", good_direction: "up", source_vi: "Nền tảng quảng cáo" },
  link_clicks: { key: "link_clicks", name: "Click liên kết", unit: "count", aggregation: "sum", formula_vi: "Tổng click liên kết (không thay bằng click bất kỳ)", na_condition_vi: "Không có", good_direction: "up", source_vi: "Nền tảng quảng cáo" },
  reach: { key: "reach", name: "Người tiếp cận", unit: "count", aggregation: "non_additive", formula_vi: "Số người duy nhất, không cộng giữa breakdown", na_condition_vi: "Khi gộp nhiều breakdown thì N/A", good_direction: "up", source_vi: "Nền tảng quảng cáo" },
  ctr_link: { key: "ctr_link", name: "CTR liên kết", unit: "ratio", aggregation: "ratio", numerator: "link_clicks", denominator: "impressions", formula_vi: "Click liên kết / lượt hiển thị", na_condition_vi: "Lượt hiển thị bằng 0", good_direction: "up", source_vi: "Tính từ số liệu nền tảng" },
  cpc_link: { key: "cpc_link", name: "CPC liên kết", unit: "money", aggregation: "ratio", numerator: "spend", denominator: "link_clicks", formula_vi: "Chi tiêu / click liên kết", na_condition_vi: "Không có click liên kết", good_direction: "down", source_vi: "Tính từ số liệu nền tảng" },
  leads_raw: { key: "leads_raw", name: "Lead thô", unit: "count", aggregation: "sum", formula_vi: "Lead đã khử trùng theo định nghĩa nguồn", na_condition_vi: "Không có", good_direction: "up", source_vi: "CRM" },
  qualified_leads: { key: "qualified_leads", name: "Lead đạt", unit: "count", aggregation: "sum", formula_vi: "Lead được sales xác nhận đạt chuẩn", na_condition_vi: "Không có", good_direction: "up", source_vi: "CRM" },
  cpl_raw: { key: "cpl_raw", name: "CPL thô", unit: "money", aggregation: "ratio", numerator: "spend", denominator: "leads_raw", formula_vi: "Chi tiêu / lead thô đã khử trùng", na_condition_vi: "Không có lead", good_direction: "down", source_vi: "Nền tảng + CRM" },
  cost_per_qualified_lead: { key: "cost_per_qualified_lead", name: "Chi phí lead đạt", unit: "money", aggregation: "ratio", numerator: "spend", denominator: "qualified_leads", formula_vi: "Chi tiêu / lead đạt", na_condition_vi: "Không có lead đạt", good_direction: "down", source_vi: "Nền tảng + CRM" },
  new_customers: { key: "new_customers", name: "Khách hàng mới", unit: "count", aggregation: "sum", formula_vi: "Khách có đơn hợp lệ đầu tiên trong kỳ, gán theo mô hình đã chọn", na_condition_vi: "Không có", good_direction: "up", source_vi: "CRM / đơn hàng" },
  cost_per_new_customer: { key: "cost_per_new_customer", name: "Chi phí khách mới từ ads", unit: "money", aggregation: "ratio", numerator: "spend", denominator: "new_customers", formula_vi: "Chi tiêu / khách mới được gán theo mô hình", na_condition_vi: "Không có khách mới", good_direction: "down", source_vi: "Nền tảng + CRM" },
  revenue_net: { key: "revenue_net", name: "Doanh thu thuần", unit: "money", aggregation: "sum", formula_vi: "Gross trừ chiết khấu và hoàn huỷ, mỗi đơn ghi một lần", na_condition_vi: "Thiếu nguồn doanh thu", good_direction: "up", source_vi: "CRM / đơn hàng" },
  platform_conversion_value: { key: "platform_conversion_value", name: "Giá trị chuyển đổi nền tảng", unit: "money", aggregation: "sum", formula_vi: "Giá trị nền tảng tự ghi nhận theo attribution window của nền tảng", na_condition_vi: "Nền tảng không trả", good_direction: "up", source_vi: "Nền tảng quảng cáo" },
  roas_platform: { key: "roas_platform", name: "ROAS nền tảng", unit: "multiple", aggregation: "ratio", numerator: "platform_conversion_value", denominator: "spend", formula_vi: "Giá trị chuyển đổi nền tảng / chi tiêu, giữ nguyên attribution window", na_condition_vi: "Chi tiêu bằng 0", good_direction: "up", source_vi: "Nền tảng quảng cáo" },
  roas_internal: { key: "roas_internal", name: "ROAS nội bộ", unit: "multiple", aggregation: "ratio", numerator: "revenue_attributed", denominator: "spend", formula_vi: "Doanh thu phân bổ nội bộ / chi tiêu, ghi rõ mô hình", na_condition_vi: "Chi tiêu bằng 0", good_direction: "up", source_vi: "Phân bổ nội bộ" },
  mer: { key: "mer", name: "MER", unit: "multiple", aggregation: "ratio", numerator: "revenue_net", denominator: "spend", formula_vi: "Tổng doanh thu thuần doanh nghiệp / tổng chi quảng cáo cùng kỳ, không phải ROAS từng kênh", na_condition_vi: "Chi tiêu bằng 0", good_direction: "up", source_vi: "CRM + nền tảng" },
  contribution_before_ads: { key: "contribution_before_ads", name: "Đóng góp trước ads", unit: "money", aggregation: "sum", formula_vi: "Doanh thu thuần trừ giá vốn và chi phí biến đổi đã khai báo", na_condition_vi: "Thiếu chi phí biến đổi", good_direction: "up", source_vi: "CRM + cấu hình sản phẩm" },
  contribution_after_ads: { key: "contribution_after_ads", name: "Đóng góp sau ads", unit: "money", aggregation: "sum", formula_vi: "Đóng góp trước ads trừ chi tiêu quảng cáo; chưa phải lợi nhuận ròng", na_condition_vi: "Thiếu chi phí biến đổi", good_direction: "up", source_vi: "CRM + nền tảng" },
  cac_full: { key: "cac_full", name: "CAC đầy đủ", unit: "money", aggregation: "ratio", numerator: "acquisition_cost_total", denominator: "new_customers", formula_vi: "Tổng chi phí thu hút đã khai báo / khách mới", na_condition_vi: "Chưa khai báo chi phí ngoài quảng cáo", good_direction: "down", source_vi: "Tài chính" }
};

/** Tỷ lệ tổng: sum(numerator)/sum(denominator), N/A khi mẫu số = 0. */
export function aggregateRatio(rows: { num: number | bigint; den: number | bigint }[]): number | null {
  let n = 0;
  let d = 0;
  for (const r of rows) {
    n += Number(r.num);
    d += Number(r.den);
  }
  if (d === 0) return null;
  return n / d;
}

export interface FunnelTotals {
  spend_minor: bigint;
  revenue_net_minor: bigint;
  new_customers: number;
  qualified_leads: number;
  leads_raw?: number;
  contribution_before_ads_minor: bigint | null;
  revenue_attributed_minor?: bigint;
  non_ads_acquisition_cost_minor?: bigint | null;
  currency: string;
}

export interface FinancialKpis {
  cost_per_new_customer_minor: bigint | null;
  cost_per_qualified_lead_minor: bigint | null;
  cpl_raw_minor: bigint | null;
  roas_internal: number | null;
  mer: number | null;
  contribution_after_ads_minor: bigint | null;
  cac_full_minor: bigint | null;
  cac_full_reason_na: string | null;
}

function div(a: bigint, b: number): bigint | null {
  if (b <= 0) return null;
  const d = BigInt(b);
  const q = a / d;
  const r = a % d;
  return r * 2n >= d ? q + 1n : q;
}

function rdiv(a: bigint, b: bigint): number | null {
  if (b === 0n) return null;
  return Number((a * 10000n) / b) / 10000;
}

/** Bộ công thức tài chính chuẩn, kiểm bằng fixture trong 04_NGHIEM_THU. */
export function computeFinancialKpis(t: FunnelTotals): FinancialKpis {
  const nonAds = t.non_ads_acquisition_cost_minor ?? null;
  return {
    cost_per_new_customer_minor: div(t.spend_minor, t.new_customers),
    cost_per_qualified_lead_minor: div(t.spend_minor, t.qualified_leads),
    cpl_raw_minor: t.leads_raw === undefined ? null : div(t.spend_minor, t.leads_raw),
    roas_internal: t.revenue_attributed_minor === undefined ? null : rdiv(t.revenue_attributed_minor, t.spend_minor),
    mer: rdiv(t.revenue_net_minor, t.spend_minor),
    contribution_after_ads_minor: t.contribution_before_ads_minor === null ? null : t.contribution_before_ads_minor - t.spend_minor,
    cac_full_minor: nonAds === null ? null : div(t.spend_minor + nonAds, t.new_customers),
    cac_full_reason_na: nonAds === null ? "Chưa khai báo chi phí thu hút ngoài quảng cáo" : t.new_customers === 0 ? "Không có khách mới" : null
  };
}

/** Biến động so với kỳ trước và có phải hướng tốt theo KPI không (spend tăng không luôn là tốt). */
export function delta(current: number | null, previous: number | null, direction: GoodDirection): { change: number | null; tone: "good" | "bad" | "neutral" } {
  if (current === null || previous === null || previous === 0) return { change: null, tone: "neutral" };
  const change = (current - previous) / Math.abs(previous);
  if (direction === "neutral" || change === 0) return { change, tone: "neutral" };
  const good = direction === "up" ? change > 0 : change < 0;
  return { change, tone: good ? "good" : "bad" };
}
