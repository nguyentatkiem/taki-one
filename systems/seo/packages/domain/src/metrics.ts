/**
 * Từ điển chỉ số (docs/01_product.md mục 8). Mọi tỷ lệ = tổng tử / tổng mẫu trong cùng scope.
 * Mẫu số 0 hoặc thiếu → null có lý do, không NaN/Infinity/0 giả (T017, T018, T026-T028).
 */
export interface RatioResult {
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  reason_null: string | null;
}

export function ratio(numerator: number | null | undefined, denominator: number | null | undefined, labels: { missing?: string; zero?: string } = {}): RatioResult {
  if (numerator === null || numerator === undefined || denominator === null || denominator === undefined) {
    return { value: null, numerator: numerator ?? null, denominator: denominator ?? null, reason_null: labels.missing ?? "Thiếu dữ liệu tử số hoặc mẫu số" };
  }
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || numerator < 0 || denominator < 0) {
    return { value: null, numerator, denominator, reason_null: "Giá trị âm hoặc không hữu hạn, cần kiểm tra chất lượng dữ liệu" };
  }
  if (denominator === 0) return { value: null, numerator, denominator, reason_null: labels.zero ?? "Mẫu số bằng 0" };
  return { value: numerator / denominator, numerator, denominator, reason_null: null };
}

/** CTR GSC = tổng clicks / tổng impressions trong cùng scope. Không lấy trung bình CTR các hàng. */
export function ctr(rows: { clicks: number; impressions: number }[]): RatioResult {
  const c = rows.reduce((a, r) => a + r.clicks, 0);
  const i = rows.reduce((a, r) => a + r.impressions, 0);
  return ratio(c, i, { zero: "Không có impressions trong phạm vi nên CTR chưa xác định" });
}

/** Vị trí trung bình có trọng số impressions. Chỉ dùng cho grain tương thích (cùng aggregation_type). */
export function weightedPosition(rows: { position: number | null; impressions: number }[]): number | null {
  let num = 0;
  let den = 0;
  for (const r of rows) {
    if (r.position === null || r.impressions <= 0) continue;
    num += r.position * r.impressions;
    den += r.impressions;
  }
  return den > 0 ? num / den : null;
}

export function qualifiedLeadRate(qualified: number | null, validLeads: number | null): RatioResult {
  return ratio(qualified, validLeads, { zero: "Chưa có lead hợp lệ trong cohort" });
}

/** Close rate = đơn (hoặc khách) / qualified leads cùng cohort. unit phải ghi rõ. */
export function closeRate(orders: number | null, qualified: number | null): RatioResult {
  return ratio(orders, qualified, { zero: "Chưa có qualified lead trong cohort" });
}

/**
 * Sample citation rate = response hợp lệ có citation / response hợp lệ.
 * Error, skipped, unsupported không vào mẫu số (T028: 5/16, không phải 5/20).
 */
export function citationRate(responses: { status: "ok" | "error" | "skipped" | "unsupported"; cited: boolean }[]) {
  const requested = responses.length;
  const eligible = responses.filter((r) => r.status === "ok");
  const errors = responses.filter((r) => r.status === "error").length;
  const skipped = responses.filter((r) => r.status === "skipped" || r.status === "unsupported").length;
  const cited = eligible.filter((r) => r.cited).length;
  return { requested, eligible: eligible.length, errors, skipped, cited, rate: ratio(cited, eligible.length, { zero: "Không có response hợp lệ trong bộ mẫu" }) };
}

/** Khoảng tin cậy Wilson cho tỷ lệ mẫu (chỉ hiển thị khi đủ mẫu). */
export function wilsonInterval(successes: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (n < 10) return null;
  const p = successes / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { low: Math.max(0, (c - m) / d), high: Math.min(1, (c + m) / d) };
}

/**
 * So kỳ chỉ khi hai kỳ cùng số ngày hoàn chỉnh (T022). Trả null + lý do nếu chưa so được.
 */
export function comparePeriods(current: { value: number; completeDays: number; days: number }, previous: { value: number; completeDays: number; days: number }): { change: number | null; reason_null: string | null; incomplete: boolean } {
  const incomplete = current.completeDays < current.days || previous.completeDays < previous.days;
  if (current.completeDays !== previous.completeDays) {
    return { change: null, reason_null: `Kỳ hiện tại có ${current.completeDays}/${current.days} ngày hoàn chỉnh, kỳ trước ${previous.completeDays}/${previous.days}; chưa so sánh để tránh kết luận sai`, incomplete: true };
  }
  if (previous.value === 0) return { change: null, reason_null: "Kỳ trước bằng 0", incomplete };
  return { change: (current.value - previous.value) / previous.value, reason_null: null, incomplete };
}

/** Tỷ lệ doanh thu phân bổ trên chi phí. Đặt đúng tên: không phải ROI hay lợi nhuận. Khác currency → null. */
export function revenueToCost(revenue: { minor: bigint; currency: string }, cost: { minor: bigint; currency: string }): RatioResult & { label: string } {
  const label = "Doanh thu phân bổ / chi phí SEO phân bổ (không phải ROI)";
  if (revenue.currency !== cost.currency) return { value: null, numerator: null, denominator: null, reason_null: `Khác đơn vị tiền (${revenue.currency} và ${cost.currency}), cần tỷ giá có nguồn và ngày`, label };
  return { ...ratio(Number(revenue.minor), Number(cost.minor), { zero: "Chi phí phân bổ bằng 0" }), label };
}

/** Không cộng Domain property và URL-prefix property của cùng site (T020). */
export function pickPropertyTotal(props: { id: string; type: "domain" | "url_prefix"; clicks: number; impressions: number }[]): { property_id: string | null; clicks: number | null; impressions: number | null; note: string } {
  const domain = props.find((p) => p.type === "domain");
  const chosen = domain ?? props[0];
  if (!chosen) return { property_id: null, clicks: null, impressions: null, note: "Chưa có property GSC" };
  return {
    property_id: chosen.id,
    clicks: chosen.clicks,
    impressions: chosen.impressions,
    note: props.length > 1 ? `Dùng ${chosen.type === "domain" ? "Domain property" : "URL-prefix property"} ${chosen.id}; không cộng ${props.length - 1} property chồng lấn` : "Một property"
  };
}

/** Freshness theo data_through so với hôm nay của nguồn (T015). */
export function freshnessOf(dataThrough: string | null, todayLocal: string, expectedLagDays = 2): "fresh" | "delayed" | "stale" | "unknown" {
  if (!dataThrough) return "unknown";
  const lag = Math.round((Date.parse(todayLocal) - Date.parse(dataThrough)) / 86_400_000);
  if (lag <= expectedLagDays) return "fresh";
  if (lag <= expectedLagDays + 3) return "delayed";
  return "stale";
}
