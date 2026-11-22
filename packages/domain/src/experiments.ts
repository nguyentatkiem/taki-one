/**
 * Thử nghiệm và học tập (đặc tả mục 16, S18). Không gắn winner khi chưa đạt sample plan
 * hoặc dữ liệu chưa trưởng thành. So sánh quan sát không kết luận nhân quả.
 */
export interface VariantResult {
  key: string;
  exposures: number; // đơn vị randomization (vd: impressions hoặc users)
  conversions: number; // primary metric dạng count
}

export interface ExperimentDesign {
  design: "randomized" | "native_split" | "observational";
  min_conversions_per_variant: number;
  min_exposures_per_variant: number;
  min_maturity_days: number;
  alpha: number; // 0.05
}

export interface ExperimentEvaluation {
  state: "running" | "inconclusive" | "concluded" | "contaminated";
  winner: string | null;
  lift: number | null;
  interval: [number, number] | null;
  reasons: string[];
  causal_claim_allowed: boolean;
}

function rate(v: VariantResult): number {
  return v.exposures > 0 ? v.conversions / v.exposures : 0;
}

/** Khoảng tin cậy cho chênh lệch tỷ lệ (Wald) - đủ dùng cho sàng lọc, ghi rõ phương pháp. */
export function diffInterval(a: VariantResult, b: VariantResult, z = 1.96): [number, number] | null {
  if (a.exposures === 0 || b.exposures === 0) return null;
  const pa = rate(a);
  const pb = rate(b);
  const se = Math.sqrt((pa * (1 - pa)) / a.exposures + (pb * (1 - pb)) / b.exposures);
  const d = pb - pa;
  return [d - z * se, d + z * se];
}

export function evaluateExperiment(design: ExperimentDesign, control: VariantResult, treatment: VariantResult, ctx: { maturity_days: number; contaminated: boolean; guardrail_breached: boolean; stopping_reached: boolean }): ExperimentEvaluation {
  const reasons: string[] = [];
  if (ctx.contaminated) {
    return { state: "contaminated", winner: null, lift: null, interval: null, reasons: ["Biến thử nghiệm bị can thiệp (override khẩn cấp hoặc optimizer), không dùng làm bằng chứng"], causal_claim_allowed: false };
  }
  const interval = diffInterval(control, treatment);
  const lift = rate(control) > 0 ? rate(treatment) / rate(control) - 1 : null;
  const sampleOk = [control, treatment].every((v) => v.conversions >= design.min_conversions_per_variant && v.exposures >= design.min_exposures_per_variant);
  if (!sampleOk) reasons.push(`Chưa đạt kế hoạch mẫu: cần tối thiểu ${design.min_conversions_per_variant} chuyển đổi và ${design.min_exposures_per_variant} lượt mỗi biến thể`);
  if (ctx.maturity_days < design.min_maturity_days) reasons.push(`Dữ liệu chuyển đổi chưa đủ trưởng thành (${ctx.maturity_days}/${design.min_maturity_days} ngày)`);
  if (ctx.guardrail_breached) reasons.push("Vi phạm guardrail, không chốt kết quả");
  if (!ctx.stopping_reached) reasons.push("Chưa tới điểm dừng đã định trước");
  const causal = design.design !== "observational";
  if (!causal) reasons.push("Thiết kế quan sát: chỉ mô tả tương quan, không kết luận nhân quả");
  if (reasons.length && !(reasons.length === 1 && !causal)) {
    return { state: ctx.stopping_reached ? "inconclusive" : "running", winner: null, lift, interval, reasons, causal_claim_allowed: false };
  }
  if (!interval || (interval[0] <= 0 && interval[1] >= 0)) {
    return { state: "inconclusive", winner: null, lift, interval, reasons: [...reasons, "Khoảng tin cậy chứa 0, không có khác biệt đủ chắc chắn"], causal_claim_allowed: false };
  }
  const winner = interval[0] > 0 ? treatment.key : control.key;
  return { state: "concluded", winner: causal ? winner : null, lift, interval, reasons, causal_claim_allowed: causal };
}

/** Bài học: candidate → reviewed → validated → active → retired; không tự đổi active policy. */
const LESSON_FLOW: Record<string, string[]> = {
  candidate: ["reviewed", "retired"],
  reviewed: ["validated", "retired", "candidate"],
  validated: ["active", "retired"],
  active: ["retired"],
  retired: []
};
export function canPromoteLesson(from: string, to: string, actor: "human" | "agent"): { ok: boolean; reason_vi?: string } {
  if (actor !== "human" && (to === "active" || to === "validated")) return { ok: false, reason_vi: "Agent không được tự xác nhận hoặc kích hoạt bài học" };
  if (!LESSON_FLOW[from]?.includes(to)) return { ok: false, reason_vi: `Không chuyển được từ ${from} sang ${to}` };
  return { ok: true };
}
