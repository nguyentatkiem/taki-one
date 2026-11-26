/**
 * KPI và quy trình lập mục tiêu (đặc tả mục 6, S05, S25).
 * Tính ngược: doanh thu mục tiêu / AOV = khách mới; khách / close rate = lead đạt;
 * ngân sách / lead đạt = chi phí lead đạt trần.
 */
export interface GoalAssumptions {
  revenue_target_minor: bigint;
  budget_ceiling_minor: bigint;
  aov_minor: bigint;
  close_rate: number; // (0,1]
  contribution_margin: number; // [0,1] tỷ lệ đóng góp trước ads trên doanh thu
  retained_contribution_per_customer_minor?: bigint; // phần đóng góp muốn giữ lại mỗi khách
  conversion_lag_days: number;
  currency: string;
}

export interface GoalDecomposition {
  required_new_customers: number;
  required_qualified_leads: number;
  cost_per_qualified_lead_ceiling_minor: bigint | null;
  cost_per_customer_budget_minor: bigint | null;
  cpa_ceiling_minor: bigint;
  qualified_lead_cost_ceiling_from_cpa_minor: bigint;
  expected_contribution_before_ads_minor: bigint;
  expected_contribution_after_ads_minor: bigint;
  feasibility: FeasibilityResult;
}

export interface FeasibilityIssue {
  code: string;
  severity: "error" | "warning";
  message_vi: string;
}

export interface FeasibilityResult {
  feasible: boolean;
  issues: FeasibilityIssue[];
}

export function validateAssumptions(a: GoalAssumptions): Record<string, string> {
  const errs: Record<string, string> = {};
  if (a.revenue_target_minor <= 0n) errs.revenue_target_minor = "Doanh thu mục tiêu phải dương";
  if (a.budget_ceiling_minor <= 0n) errs.budget_ceiling_minor = "Ngân sách phải dương";
  if (a.aov_minor <= 0n) errs.aov_minor = "Giá trị đơn trung bình phải dương";
  if (!(a.close_rate > 0) || a.close_rate > 1) errs.close_rate = "Tỷ lệ chốt phải lớn hơn 0 và không quá 100%";
  if (a.contribution_margin < 0 || a.contribution_margin > 1) errs.contribution_margin = "Tỷ lệ đóng góp trong khoảng 0 đến 100%";
  if (!a.currency) errs.currency = "Thiếu tiền tệ";
  return errs;
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

function roundDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return (a % b) * 2n >= b ? q + 1n : q;
}

export function decomposeGoal(a: GoalAssumptions): GoalDecomposition {
  const customers = Number(ceilDiv(a.revenue_target_minor, a.aov_minor));
  const leads = Math.ceil(customers / a.close_rate - 1e-9);
  const marginPpm = BigInt(Math.round(a.contribution_margin * 1_000_000));
  const contributionPerCustomer = (a.aov_minor * marginPpm) / 1_000_000n;
  const retained = a.retained_contribution_per_customer_minor ?? 0n;
  const cpaCeiling = contributionPerCustomer - retained;
  const closePpm = BigInt(Math.round(a.close_rate * 1_000_000));
  const qlCeilingFromCpa = (cpaCeiling * closePpm) / 1_000_000n;
  const expectedContributionBefore = (a.revenue_target_minor * marginPpm) / 1_000_000n;
  const issues: FeasibilityIssue[] = [];

  if (cpaCeiling <= 0n) {
    issues.push({ code: "CPA_CEILING_NON_POSITIVE", severity: "error", message_vi: "CPA trần không dương: mục tiêu không khả thi với biên đóng góp và phần muốn giữ lại hiện tại" });
  }
  const costPerCustomerBudget = customers > 0 ? roundDiv(a.budget_ceiling_minor, BigInt(customers)) : null;
  if (costPerCustomerBudget !== null && cpaCeiling > 0n && costPerCustomerBudget > cpaCeiling) {
    issues.push({ code: "BUDGET_PER_CUSTOMER_ABOVE_CPA_CEILING", severity: "warning", message_vi: "Ngân sách chia theo khách mới cao hơn CPA trần, đóng góp sau ads có thể âm" });
  }
  const expectedAfter = expectedContributionBefore - a.budget_ceiling_minor;
  if (expectedAfter < 0n) {
    issues.push({ code: "NEGATIVE_CONTRIBUTION_AFTER_ADS", severity: "error", message_vi: "Đóng góp sau ads dự kiến âm" });
  }
  if (a.conversion_lag_days > 14) {
    issues.push({ code: "LONG_CONVERSION_LAG", severity: "warning", message_vi: "Độ trễ chốt đơn dài, đánh giá cần chờ dữ liệu trưởng thành" });
  }

  return {
    required_new_customers: customers,
    required_qualified_leads: leads,
    cost_per_qualified_lead_ceiling_minor: leads > 0 ? roundDiv(a.budget_ceiling_minor, BigInt(leads)) : null,
    cost_per_customer_budget_minor: costPerCustomerBudget,
    cpa_ceiling_minor: cpaCeiling,
    qualified_lead_cost_ceiling_from_cpa_minor: qlCeilingFromCpa,
    expected_contribution_before_ads_minor: expectedContributionBefore,
    expected_contribution_after_ads_minor: expectedAfter,
    feasibility: { feasible: !issues.some((i) => i.severity === "error"), issues }
  };
}

/** Điều kiện kích hoạt GoalPlan: không thiếu nguồn, kỳ, ngân sách và phải khả thi. */
export function canActivateGoalPlan(input: {
  has_revenue_source: boolean;
  has_new_customer_definition: boolean;
  has_period: boolean;
  has_budget: boolean;
  feasibility: FeasibilityResult;
  approved: boolean;
}): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input.has_revenue_source) reasons.push("Chưa có nguồn doanh thu cho KPI");
  if (!input.has_new_customer_definition) reasons.push("Chưa định nghĩa khách mới");
  if (!input.has_period) reasons.push("Chưa có kỳ đo");
  if (!input.has_budget) reasons.push("Chưa có ngân sách");
  if (!input.feasibility.feasible) reasons.push("Mục tiêu chưa khả thi, chỉ lưu bản nháp");
  if (!input.approved) reasons.push("Phiên bản chưa được duyệt");
  return { ok: reasons.length === 0, reasons };
}

/**
 * Parser nhập tự nhiên đơn giản, xác định. Trả trường đã hiểu, trường chưa rõ.
 * Không kích hoạt gì, chỉ tạo bản nháp.
 */
export function parseGoalText(text: string): { understood: Record<string, string>; unclear: string[] } {
  const t = text.toLowerCase().replace(/\s+/g, " ");
  const understood: Record<string, string> = {};
  const num = (s: string) => Number(s.replace(/\./g, "").replace(",", "."));
  const money = (re: RegExp) => {
    const m = t.match(re);
    if (!m) return null;
    const v = num(m[1]);
    const unit = m[2] ?? "";
    const mult = unit.startsWith("tỷ") ? 1_000_000_000 : unit.startsWith("tr") ? 1_000_000 : unit.startsWith("k") || unit.startsWith("nghìn") ? 1000 : 1;
    return String(Math.round(v * mult));
  };
  const rev = money(/doanh thu[^\d]{0,20}([\d.,]+)\s*(tỷ|triệu|tr)?/);
  if (rev) understood.revenue_target_minor = rev;
  const budget = money(/ngân sách[^\d]{0,20}([\d.,]+)\s*(tỷ|triệu|tr)?/);
  if (budget) understood.budget_ceiling_minor = budget;
  const aov = money(/(?:aov|giá trị đơn|giá bán|đơn giá)[^\d]{0,20}([\d.,]+)\s*(tỷ|triệu|tr|k|nghìn)?/);
  if (aov) understood.aov_minor = aov;
  const cr = t.match(/(?:chốt|close rate|tỷ lệ chốt)[^\d]{0,15}([\d.,]+)\s*%/);
  if (cr) understood.close_rate = String(num(cr[1]) / 100);
  const cust = t.match(/([\d.]+)\s*khách/);
  if (cust) understood.new_customers = String(num(cust[1]));
  const month = t.match(/tháng\s*(\d{1,2})(?:\s*[/-]\s*(\d{4}))?/);
  if (month) understood.period = `${month[2] ?? "2026"}-${month[1].padStart(2, "0")}`;
  const unclear: string[] = [];
  if (!understood.revenue_target_minor) unclear.push("Doanh thu mục tiêu");
  if (!understood.budget_ceiling_minor) unclear.push("Ngân sách quảng cáo");
  if (!understood.aov_minor) unclear.push("Giá trị đơn trung bình (AOV)");
  if (!understood.close_rate) unclear.push("Tỷ lệ chốt từ lead đạt");
  if (!understood.period) unclear.push("Kỳ đo");
  unclear.push("Nguồn doanh thu và cơ sở phân bổ (cần chọn tường minh)");
  return { understood, unclear };
}
