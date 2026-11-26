/**
 * Priority score cơ hội (docs/01_product.md mục 10): tổng trọng số business_fit, evidence, demand,
 * opportunity, effort; mỗi thành phần 0..1, trọng số có version và tổng 1. Giá trị thiếu không thành 0:
 * score tính trên phần có dữ liệu và confidence giảm. Không phải xác suất lên TOP (T043).
 */
export const PRIORITY_FACTORS = ["business_fit", "evidence", "demand", "opportunity", "effort"] as const;
export type PriorityFactor = (typeof PRIORITY_FACTORS)[number];

export interface PriorityModel {
  version: string;
  weights: Record<PriorityFactor, number>;
}

export const DEFAULT_PRIORITY_MODEL: PriorityModel = { version: "prio_v1", weights: { business_fit: 0.3, evidence: 0.2, demand: 0.2, opportunity: 0.2, effort: 0.1 } };

export function validateModel(m: PriorityModel): string | null {
  const sum = PRIORITY_FACTORS.reduce((a, f) => a + (m.weights[f] ?? 0), 0);
  if (Math.abs(sum - 1) > 1e-9) return `Tổng trọng số phải bằng 1 (đang ${sum.toFixed(3)})`;
  if (PRIORITY_FACTORS.some((f) => m.weights[f] < 0)) return "Trọng số không được âm";
  return null;
}

export interface PriorityResult {
  score: number | null;
  confidence: "high" | "medium" | "low" | "insufficient";
  missing: PriorityFactor[];
  coverage: number;
  contributions: { factor: PriorityFactor; value: number | null; weight: number; contribution: number | null }[];
  model_version: string;
  note: string;
}

/** effort: 1 = ít công sức (tốt), 0 = rất tốn công. */
export function priorityScore(factors: Partial<Record<PriorityFactor, number | null>>, model: PriorityModel = DEFAULT_PRIORITY_MODEL): PriorityResult {
  const err = validateModel(model);
  if (err) throw new Error(err);
  const contributions = PRIORITY_FACTORS.map((f) => {
    const v = factors[f];
    const ok = v !== null && v !== undefined && Number.isFinite(v);
    if (ok && (v! < 0 || v! > 1)) throw new Error(`Thành phần ${f} phải trong 0..1`);
    return { factor: f, value: ok ? (v as number) : null, weight: model.weights[f], contribution: ok ? (v as number) * model.weights[f] : null };
  });
  const missing = contributions.filter((c) => c.value === null).map((c) => c.factor);
  const coverage = contributions.filter((c) => c.value !== null).reduce((a, c) => a + c.weight, 0);
  const sum = contributions.reduce((a, c) => a + (c.contribution ?? 0), 0);
  const confidence = coverage >= 0.999 ? "high" : coverage >= 0.7 ? "medium" : coverage >= 0.4 ? "low" : "insufficient";
  const score = confidence === "insufficient" ? null : sum / coverage;
  return {
    score: score === null ? null : Math.round(score * 1000) / 1000,
    confidence,
    missing,
    coverage,
    contributions,
    model_version: model.version,
    note: missing.length ? `Thiếu ${missing.join(", ")}: điểm tính trên ${Math.round(coverage * 100)}% trọng số, cần review` : "Đủ thành phần"
  };
}
