/**
 * Điểm lead gợi ý 0-100 (đặc tả mục 7, M08): điểm phù hợp tối đa 60 + tương tác tối đa 40, quy tắc có phiên bản.
 * Điểm là MỨC ƯU TIÊN XỬ LÝ, không phải xác suất mua. Dữ liệu thiếu được liệt kê riêng (không bịa, không tính điểm),
 * mỗi điểm cộng/trừ có lý do và bằng chứng. Không dùng thuộc tính nhạy cảm.
 */
export type ScoreOp = "eq" | "neq" | "in" | "present" | "gte" | "lte" | "contains";

export interface ScoreRule {
  key: string;
  label: string;
  category: "fit" | "engagement";
  points: number;
  field: string;
  op: ScoreOp;
  value?: string | number | boolean | (string | number)[];
  /** Áp dụng cho loại lead nào (mặc định cả hai). Quy tắc không áp dụng không tính vào thiếu dữ liệu. */
  applies_to?: "b2b" | "b2c" | "both";
}

export interface ScoreRuleSet {
  version: number;
  fit_max: number;
  engagement_max: number;
  rules: ScoreRule[];
}

/** Thuộc tính nhạy cảm không bao giờ được dùng làm điều kiện chấm điểm. */
export const SENSITIVE_SCORE_FIELDS = ["gender", "age", "religion", "ethnicity", "health", "marital_status", "national_id", "income"];

export interface ScoreReason { key: string; label: string; category: "fit" | "engagement"; points: number; evidence: string }

export interface ScoreResult {
  score: number;
  fit: number;
  engagement: number;
  version: number;
  reasons: ScoreReason[];
  missing: { field: string; label: string }[];
}

export function validateRuleSet(rs: ScoreRuleSet): string[] {
  const errs: string[] = [];
  if (rs.fit_max !== 60 || rs.engagement_max !== 40) errs.push("Điểm phù hợp tối đa 60, tương tác tối đa 40");
  for (const r of rs.rules) {
    if (SENSITIVE_SCORE_FIELDS.includes(r.field)) errs.push(`Quy tắc "${r.label}" dùng thuộc tính nhạy cảm (${r.field})`);
    if (!Number.isFinite(r.points) || Math.abs(r.points) > 60) errs.push(`Điểm của quy tắc "${r.label}" không hợp lệ`);
  }
  return errs;
}

function isMissing(v: unknown): boolean {
  return v === null || v === undefined || v === "" || v === "unknown" || (Array.isArray(v) && v.length === 0);
}

function test(rule: ScoreRule, v: unknown): boolean {
  switch (rule.op) {
    case "present": return !isMissing(v);
    case "eq": return v === rule.value;
    case "neq": return v !== rule.value;
    case "in": return Array.isArray(rule.value) && rule.value.includes(v as never);
    case "gte": return typeof v === "number" && v >= Number(rule.value);
    case "lte": return typeof v === "number" && v <= Number(rule.value);
    case "contains": return Array.isArray(v) ? v.includes(rule.value as never) : typeof v === "string" && v.toLowerCase().includes(String(rule.value).toLowerCase());
  }
}

/**
 * Chấm điểm từ dữ kiện đã có (facts) và nhãn trường (labels) để báo phần thiếu.
 * Quy tắc op "present" coi thiếu là thiếu dữ liệu; quy tắc khác trên trường thiếu cũng ghi vào missing (một lần mỗi trường).
 */
export function scoreLead(facts: Record<string, unknown>, rs: ScoreRuleSet, labels: Record<string, string> = {}): ScoreResult {
  const reasons: ScoreReason[] = [];
  const missing = new Map<string, string>();
  for (const rule of rs.rules) {
    if (SENSITIVE_SCORE_FIELDS.includes(rule.field)) continue;
    if (rule.applies_to && rule.applies_to !== "both" && facts.kind && rule.applies_to !== facts.kind) continue;
    const v = facts[rule.field];
    if (isMissing(v) && rule.op !== "neq") {
      missing.set(rule.field, labels[rule.field] ?? rule.field);
      continue;
    }
    if (test(rule, v)) reasons.push({ key: rule.key, label: rule.label, category: rule.category, points: rule.points, evidence: `${labels[rule.field] ?? rule.field}: ${Array.isArray(v) ? v.join(", ") : String(v)}` });
  }
  const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));
  const fit = clamp(reasons.filter((r) => r.category === "fit").reduce((a, r) => a + r.points, 0), rs.fit_max);
  const engagement = clamp(reasons.filter((r) => r.category === "engagement").reduce((a, r) => a + r.points, 0), rs.engagement_max);
  return { score: fit + engagement, fit, engagement, version: rs.version, reasons, missing: [...missing].map(([field, label]) => ({ field, label })) };
}

/** Nhãn dữ kiện dùng để báo phần thiếu. */
export const LEAD_FACT_LABELS: Record<string, string> = {
  kind: "Loại lead", source: "Nguồn", product_interest: "Sản phẩm quan tâm", need: "Nhu cầu", region: "Địa bàn", company_size: "Quy mô doanh nghiệp",
  decision_role: "Vai trò của người liên hệ", budget_stated: "Ngân sách khách đã cung cấp", event_attended: "Tham dự sự kiện", replied: "Đã phản hồi",
  pricing_page_views: "Số lần xem trang học phí", learning_goal: "Mục tiêu học"
};

/** Dữ kiện chấm điểm rút từ lead (chỉ trường đã có; "unknown" coi là thiếu). Dùng chung cho fixtures, API và chạy thử quy tắc. */
export function leadFacts(l: { kind: string; source: string; product_interest: string | null; need: string | null; region: string | null; qualification?: Record<string, unknown> | null; engagement?: Record<string, unknown> | null }): Record<string, unknown> {
  const q = l.qualification ?? {};
  const e = l.engagement ?? {};
  const budget = q.budget;
  return {
    kind: l.kind,
    source: l.source,
    product_interest: l.product_interest,
    need: l.need,
    region: l.region,
    company_size: q.company_size ?? null,
    decision_role: q.decision_role ?? null,
    budget_stated: budget === undefined || budget === null || budget === "unknown" ? null : true,
    learning_goal: q.goal ?? null,
    // Tín hiệu tương tác: không ghi nhận = chưa có tương tác (không phải thiếu dữ liệu)
    event_attended: e.event_attended === true,
    replied: e.replied === true,
    pricing_page_views: typeof e.pricing_page_views === "number" ? e.pricing_page_views : 0
  };
}

/** Bộ quy tắc mặc định phiên bản 1 (minh hoạ, cần giám đốc kinh doanh duyệt trước dùng thật). */
export const DEFAULT_SCORE_RULES: ScoreRule[] = [
  { key: "fit_size", label: "Quy mô doanh nghiệp phù hợp (từ 50 nhân sự)", category: "fit", points: 15, field: "company_size", op: "in", value: ["50-200", "200+"], applies_to: "b2b" },
  { key: "fit_role", label: "Người liên hệ tham gia quyết định", category: "fit", points: 15, field: "decision_role", op: "in", value: ["decision_maker", "influencer"], applies_to: "b2b" },
  { key: "fit_goal", label: "Mục tiêu học rõ ràng", category: "fit", points: 15, field: "learning_goal", op: "present", applies_to: "b2c" },
  { key: "fit_product", label: "Đã chọn sản phẩm quan tâm", category: "fit", points: 10, field: "product_interest", op: "present" },
  { key: "fit_need", label: "Đã mô tả nhu cầu", category: "fit", points: 10, field: "need", op: "present" },
  { key: "fit_region", label: "Địa bàn có đội phụ trách", category: "fit", points: 5, field: "region", op: "in", value: ["Hà Nội", "TP.HCM"] },
  { key: "fit_budget", label: "Khách đã chia sẻ ngân sách", category: "fit", points: 5, field: "budget_stated", op: "eq", value: true, applies_to: "b2b" },
  { key: "eng_form", label: "Đăng ký qua form", category: "engagement", points: 10, field: "source", op: "eq", value: "form" },
  { key: "eng_referral", label: "Được giới thiệu", category: "engagement", points: 10, field: "source", op: "eq", value: "referral" },
  { key: "eng_event", label: "Tham dự sự kiện", category: "engagement", points: 15, field: "event_attended", op: "eq", value: true },
  { key: "eng_reply", label: "Đã phản hồi sales", category: "engagement", points: 10, field: "replied", op: "eq", value: true },
  { key: "eng_pricing", label: "Xem trang học phí từ 2 lần", category: "engagement", points: 5, field: "pricing_page_views", op: "gte", value: 2 }
];
