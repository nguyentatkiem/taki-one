/**
 * Chấm điểm scorecard (docs/01_product.md mục 15, playbook P08).
 * - Trọng số chốt 100% trước kỳ; tổng khác 100% → chặn kích hoạt, không tự chia lại (T085, T086).
 * - Không làm tròn từng KPI trước khi cộng; điểm bị cap theo policy.
 * - Missing giữ null có coverage; không phân bổ trọng số sang KPI còn lại, không coi missing là 0 (T088).
 *   Actual = 0 quan sát được khác missing (T089). Lower-is-better actual 0 dùng zero policy, không chia 0 (T090).
 * - Mẫu nhỏ hơn min_sample → provisional/insufficient (T091).
 */
import { D, dstr, dsum, type Decimal } from "./decimal";

export type MetricDirection = "higher_better" | "lower_better" | "range" | "milestone";

export interface MetricSpec {
  id: string;
  direction: MetricDirection;
  target: string | null;
  /** range: [lo, hi] mục tiêu. */
  range_lo?: string | null;
  range_hi?: string | null;
  cap: string | null;
  min_sample?: number | null;
  /** lower_better khi actual = 0: điểm áp dụng theo policy (mặc định = cap). */
  zero_actual_score?: string | null;
  /** lower_better khi target = 0: actual = 0 được 100, actual > 0 dùng zero_target_penalty_score. */
  zero_target_penalty_score?: string | null;
}

export interface Observation {
  value: string | null;
  sample_size?: number | null;
  missing_reason?: string | null;
  source_status?: "fresh" | "stale" | "missing" | "disputed";
}

export interface MetricScore {
  metric_id: string;
  status: "scored" | "missing" | "provisional";
  score: string | null;
  capped: boolean;
  reason: string | null;
}

export function normalizeMetric(m: MetricSpec, o: Observation): MetricScore {
  if (o.value === null || o.value === undefined || o.source_status === "missing") {
    return { metric_id: m.id, status: "missing", score: null, capped: false, reason: o.missing_reason ?? "Chưa có dữ liệu quan sát" };
  }
  const actual = D(o.value);
  let raw: Decimal;
  switch (m.direction) {
    case "higher_better": {
      if (!m.target || D(m.target).lte(0)) return { metric_id: m.id, status: "missing", score: null, capped: false, reason: "Mục tiêu phải dương để tính actual/target" };
      raw = actual.div(D(m.target)).mul(100);
      break;
    }
    case "lower_better": {
      const t = D(m.target ?? "0");
      if (t.isZero()) {
        raw = actual.isZero() ? D(100) : D(m.zero_target_penalty_score ?? "0");
      } else if (actual.isZero()) {
        raw = D(m.zero_actual_score ?? m.cap ?? "100");
      } else {
        raw = t.div(actual).mul(100);
      }
      break;
    }
    case "range": {
      const lo = D(m.range_lo ?? "0");
      const hi = D(m.range_hi ?? "0");
      if (actual.gte(lo) && actual.lte(hi)) raw = D(100);
      else if (actual.lt(lo)) raw = lo.isZero() ? D(0) : actual.div(lo).mul(100);
      else raw = actual.isZero() ? D(0) : hi.div(actual).mul(100);
      break;
    }
    case "milestone": {
      raw = actual; // rubric 0-100 có bằng chứng
      break;
    }
  }
  if (raw.lt(0)) raw = D(0);
  let capped = false;
  if (m.cap && raw.gt(D(m.cap))) {
    raw = D(m.cap);
    capped = true;
  }
  const provisional = (m.min_sample ?? 0) > 0 && (o.sample_size ?? 0) < (m.min_sample ?? 0);
  if (provisional || o.source_status === "stale" || o.source_status === "disputed") {
    return { metric_id: m.id, status: "provisional", score: dstr(raw), capped, reason: provisional ? `Mẫu ${o.sample_size ?? 0} nhỏ hơn tối thiểu ${m.min_sample}` : o.source_status === "stale" ? "Nguồn dữ liệu cũ" : "Dữ liệu đang bị phản biện" };
  }
  return { metric_id: m.id, status: "scored", score: dstr(raw), capped, reason: null };
}

export function validateWeights(weights: string[]): { ok: boolean; total: string; message: string | null } {
  const total = dsum(weights);
  if (weights.some((w) => D(w).lte(0))) return { ok: false, total: dstr(total), message: "Mỗi trọng số phải lớn hơn 0" };
  if (!total.eq(1)) return { ok: false, total: dstr(total), message: `Tổng trọng số ${dstr(total.mul(100))}% khác 100%; không tự chia lại` };
  return { ok: true, total: dstr(total), message: null };
}

export interface ScorecardResult {
  items: (MetricScore & { weight: string; contribution: string | null })[];
  coverage: string;
  observed_subtotal: string;
  final_score: string | null;
  status: "final" | "incomplete" | "provisional";
  reason: string | null;
}

/** final_score chỉ có khi đủ coverage (mặc định 100%) và không có KPI provisional. */
export function scoreScorecard(entries: { metric: MetricSpec; weight: string; observation: Observation }[], opts: { required_coverage?: string } = {}): ScorecardResult {
  const items = entries.map((e) => {
    const s = normalizeMetric(e.metric, e.observation);
    return { ...s, weight: e.weight, contribution: s.score === null ? null : dstr(D(s.score).mul(D(e.weight))) };
  });
  const coverage = dsum(items.filter((i) => i.score !== null).map((i) => i.weight));
  const subtotal = dsum(items.filter((i) => i.contribution !== null).map((i) => i.contribution as string));
  const required = D(opts.required_coverage ?? "1");
  const anyProvisional = items.some((i) => i.status === "provisional");
  let final: string | null = null;
  let status: ScorecardResult["status"] = "final";
  let reason: string | null = null;
  if (coverage.lt(required)) {
    status = "incomplete";
    reason = `Độ phủ dữ liệu ${dstr(coverage.mul(100))}% chưa đạt ${dstr(required.mul(100))}%`;
  } else if (anyProvisional) {
    status = "provisional";
    reason = "Có KPI tạm tính (mẫu nhỏ, nguồn cũ hoặc đang phản biện)";
  } else {
    final = dstr(subtotal);
  }
  return { items, coverage: dstr(coverage), observed_subtotal: dstr(subtotal), final_score: final, status, reason };
}

/** Đổi mục tiêu: chỉ có hiệu lực từ tương lai (T092). */
export function targetChangeAllowed(effectiveFrom: string, today: string, periodStart: string): { ok: boolean; reason: string | null } {
  if (effectiveFrom < today) return { ok: false, reason: "Không đổi mục tiêu hồi tố; tạo yêu cầu thay đổi có hiệu lực từ hôm nay trở đi" };
  if (effectiveFrom < periodStart) return { ok: false, reason: "Ngày hiệu lực trước kỳ đánh giá" };
  return { ok: true, reason: null };
}
