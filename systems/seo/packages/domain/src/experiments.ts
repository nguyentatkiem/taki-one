/**
 * Đánh giá thí nghiệm SEO: cho phép kết luận "chưa đủ bằng chứng". Không mặc định 7 ngày;
 * cửa sổ, mẫu tối thiểu, cooldown theo policy (docs/01_product.md mục 19).
 */
export interface ExperimentEvalInput {
  observation_days_required: number;
  observed_days: number;
  min_units: number;
  treatment: { units: number; baseline: number; current: number };
  comparison: { units: number; baseline: number; current: number } | null;
  confounders: string[];
}

export interface ExperimentEval {
  verdict: "insufficient_evidence" | "positive_observed" | "negative_observed" | "no_clear_change";
  lift: number | null;
  diff_in_diff: number | null;
  reasons: string[];
  method: string;
}

export function evaluateExperiment(x: ExperimentEvalInput): ExperimentEval {
  const reasons: string[] = [];
  if (x.observed_days < x.observation_days_required) reasons.push(`Mới quan sát ${x.observed_days}/${x.observation_days_required} ngày`);
  if (x.treatment.units < x.min_units) reasons.push(`Nhóm thử có ${x.treatment.units} đơn vị, cần ≥ ${x.min_units}`);
  if (!x.comparison) reasons.push("Không có nhóm đối chứng: chỉ là quan sát trước/sau");
  if (x.treatment.baseline <= 0) reasons.push("Baseline nhóm thử bằng 0");
  const lift = x.treatment.baseline > 0 ? (x.treatment.current - x.treatment.baseline) / x.treatment.baseline : null;
  const compLift = x.comparison && x.comparison.baseline > 0 ? (x.comparison.current - x.comparison.baseline) / x.comparison.baseline : null;
  const did = lift !== null && compLift !== null ? lift - compLift : null;
  if (x.confounders.length) reasons.push(`Biến gây nhiễu đã ghi: ${x.confounders.join("; ")}`);
  const insufficient = x.observed_days < x.observation_days_required || x.treatment.units < x.min_units || x.treatment.baseline <= 0;
  if (insufficient) return { verdict: "insufficient_evidence", lift, diff_in_diff: did, reasons, method: x.comparison ? "difference-in-differences theo nhóm trang" : "trước/sau (quan sát)" };
  const effect = did ?? lift ?? 0;
  const verdict = Math.abs(effect) < 0.05 ? "no_clear_change" : effect > 0 ? "positive_observed" : "negative_observed";
  return { verdict, lift, diff_in_diff: did, reasons, method: x.comparison ? "difference-in-differences theo nhóm trang" : "trước/sau (quan sát)" };
}
