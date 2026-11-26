/**
 * S05 KPI và ngân sách + S25 Nhập và phân rã KPI (đặc tả mục 6).
 * GoalPlan: draft → validated → approved → active → closed | superseded.
 * Tính ngược bằng decomposeGoal: doanh thu / AOV = khách mới; khách / tỷ lệ chốt = lead đạt; ngân sách / lead đạt = chi phí lead đạt trần.
 * Nhập tự nhiên chỉ tạo gợi ý nháp, không kích hoạt. KPI không khả thi lưu nháp được nhưng không kích hoạt điều phối.
 * Sửa plan active tạo phiên bản nháp mới (supersedes_id); kích hoạt chuyển plan active cùng phạm vi/kỳ sang superseded.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError, GOAL_STATE_LABEL, REPORTING_BASIS_LABEL, type GoalPlanState, type ReportingBasis } from "@taki/contracts";
import { availableInEnvelope, canActivateGoalPlan, decomposeGoal, formatMoneyShort as fm, localDate, newId, parseGoalText, validateAssumptions, type GoalAssumptions, type GoalDecomposition } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, num, sendOk, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { attributedByChannel, businessTotals, divMinor, leadTotals, platformTotals, ratioMinor, sumMinor } from "../lib/metrics";

// ---------- Định nghĩa KPI ----------

export const GOAL_METRIC_KEYS = ["revenue_net", "new_customers", "qualified_leads", "spend", "cost_per_qualified_lead", "cost_per_new_customer", "contribution_after_ads"] as const;
export type GoalMetricKey = (typeof GOAL_METRIC_KEYS)[number];

type Direction = "higher" | "ceiling";
const METRIC_DEFS: Record<GoalMetricKey, { label: string; unit: "money" | "count"; direction: Direction; cumulative: boolean; basis: ReportingBasis; priority: number; formula_vi: string; allowed_basis: ReportingBasis[] }> = {
  spend: { label: "Ngân sách quảng cáo (trần)", unit: "money", direction: "ceiling", cumulative: true, basis: "platform", priority: 1, formula_vi: "Tổng chi tiêu nền tảng trong kỳ, không vượt trần", allowed_basis: ["platform"] },
  revenue_net: { label: "Doanh thu thuần", unit: "money", direction: "higher", cumulative: true, basis: "business", priority: 2, formula_vi: "Khách mới × AOV; đo bằng doanh thu thuần CRM, không cộng doanh thu nền tảng tự ghi nhận", allowed_basis: ["business", "internal"] },
  new_customers: { label: "Khách mới", unit: "count", direction: "higher", cumulative: true, basis: "business", priority: 3, formula_vi: "Doanh thu mục tiêu ÷ AOV", allowed_basis: ["business", "internal"] },
  qualified_leads: { label: "Lead đạt", unit: "count", direction: "higher", cumulative: true, basis: "business", priority: 4, formula_vi: "Khách mới ÷ tỷ lệ chốt (lead đã qualify, không phải lead thô)", allowed_basis: ["business", "internal"] },
  cost_per_qualified_lead: { label: "Chi phí lead đạt (trần)", unit: "money", direction: "ceiling", cumulative: false, basis: "internal", priority: 5, formula_vi: "Ngân sách ÷ lead đạt cần có", allowed_basis: ["internal", "business"] },
  cost_per_new_customer: { label: "Chi phí khách mới (CPA trần)", unit: "money", direction: "ceiling", cumulative: false, basis: "internal", priority: 6, formula_vi: "Đóng góp mỗi khách trước ads trừ phần đóng góp muốn giữ lại", allowed_basis: ["internal", "business"] },
  contribution_after_ads: { label: "Đóng góp sau ads", unit: "money", direction: "higher", cumulative: true, basis: "internal", priority: 7, formula_vi: "Doanh thu × biên đóng góp trừ ngân sách quảng cáo", allowed_basis: ["internal", "business"] }
};

const STATUS_LABEL: Record<string, string> = { on_track: "Đúng tiến độ", within: "Trong trần", at_risk: "Cần theo dõi", off_track: "Lệch mục tiêu", over: "Vượt trần", no_data: "Chưa có dữ liệu" };
const CONFIDENCE_LABEL: Record<string, string> = { high: "Cao", medium: "Trung bình", low: "Thấp", unverified: "Chưa đối chiếu" };

// ---------- Tiện ích ngày ----------

function addDays(d: string, n: number): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
function monthRange(key: string): { start: string; end: string } {
  const [y, m] = key.split("-").map(Number);
  return { start: `${key}-01`, end: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
}

// ---------- Giả định ----------

/** Chuyển giả định lưu trong DB (chuỗi minor + số thập phân) sang kiểu domain. null nếu hỏng. */
export function toDomainAssumptions(a: Record<string, any> | null | undefined): GoalAssumptions | null {
  if (!a) return null;
  try {
    const big = (v: unknown) => BigInt(String(v ?? "0").split(".")[0]);
    return {
      revenue_target_minor: big(a.revenue_target_minor),
      budget_ceiling_minor: big(a.budget_ceiling_minor),
      aov_minor: big(a.aov_minor),
      close_rate: Number(a.close_rate),
      contribution_margin: Number(a.contribution_margin ?? 0),
      retained_contribution_per_customer_minor: a.retained_contribution_per_customer_minor !== undefined && a.retained_contribution_per_customer_minor !== null ? big(a.retained_contribution_per_customer_minor) : undefined,
      conversion_lag_days: Number(a.conversion_lag_days ?? 0),
      currency: String(a.currency ?? "VND")
    };
  } catch {
    return null;
  }
}

export function serializeDecomposition(d: GoalDecomposition) {
  const cpaOk = d.cpa_ceiling_minor > 0n;
  return {
    required_new_customers: d.required_new_customers,
    required_qualified_leads: d.required_qualified_leads,
    cost_per_qualified_lead_ceiling_minor: d.cost_per_qualified_lead_ceiling_minor === null ? null : d.cost_per_qualified_lead_ceiling_minor.toString(),
    cost_per_customer_budget_minor: d.cost_per_customer_budget_minor === null ? null : d.cost_per_customer_budget_minor.toString(),
    cpa_ceiling_minor: d.cpa_ceiling_minor.toString(),
    qualified_lead_cost_ceiling_from_cpa_minor: cpaOk ? d.qualified_lead_cost_ceiling_from_cpa_minor.toString() : null,
    expected_contribution_before_ads_minor: d.expected_contribution_before_ads_minor.toString(),
    expected_contribution_after_ads_minor: d.expected_contribution_after_ads_minor.toString(),
    // CPA trần không dương hoặc không khả thi: không dùng làm căn cứ tăng ngân sách (T27)
    budget_scale_allowed: d.feasibility.feasible && cpaOk
  };
}

function steps(a: GoalAssumptions, d: GoalDecomposition) {
  return [
    { key: "new_customers", label: "Khách mới cần có", formula_vi: "Doanh thu mục tiêu ÷ AOV", value: d.required_new_customers, unit: "count", inputs: [{ label: "Doanh thu mục tiêu", value: a.revenue_target_minor.toString(), unit: "money" }, { label: "AOV", value: a.aov_minor.toString(), unit: "money" }] },
    { key: "qualified_leads", label: "Lead đạt cần có", formula_vi: "Khách mới ÷ tỷ lệ chốt", value: d.required_qualified_leads, unit: "count", inputs: [{ label: "Khách mới", value: String(d.required_new_customers), unit: "count" }, { label: "Tỷ lệ chốt", value: String(a.close_rate), unit: "ratio" }] },
    { key: "cost_per_qualified_lead", label: "Chi phí lead đạt trần", formula_vi: "Ngân sách ÷ lead đạt", value: d.cost_per_qualified_lead_ceiling_minor === null ? null : d.cost_per_qualified_lead_ceiling_minor.toString(), unit: "money", inputs: [{ label: "Ngân sách", value: a.budget_ceiling_minor.toString(), unit: "money" }, { label: "Lead đạt", value: String(d.required_qualified_leads), unit: "count" }] },
    { key: "cpa_ceiling", label: "CPA trần kế hoạch", formula_vi: "AOV × biên đóng góp − phần đóng góp giữ lại mỗi khách", value: d.cpa_ceiling_minor.toString(), unit: "money", inputs: [{ label: "AOV", value: a.aov_minor.toString(), unit: "money" }, { label: "Biên đóng góp", value: String(a.contribution_margin), unit: "ratio" }, { label: "Giữ lại mỗi khách", value: (a.retained_contribution_per_customer_minor ?? 0n).toString(), unit: "money" }] },
    { key: "contribution_after_ads", label: "Đóng góp sau ads dự kiến", formula_vi: "Doanh thu × biên đóng góp − ngân sách", value: d.expected_contribution_after_ads_minor.toString(), unit: "money", inputs: [{ label: "Đóng góp trước ads", value: d.expected_contribution_before_ads_minor.toString(), unit: "money" }, { label: "Ngân sách", value: a.budget_ceiling_minor.toString(), unit: "money" }] }
  ];
}

/** Mục tiêu của từng KPI do server tính từ giả định, không tin số client gửi. */
function metricTargets(a: GoalAssumptions, d: GoalDecomposition): Record<GoalMetricKey, { target: string; floor: string | null; ceiling: string | null } | null> {
  return {
    revenue_net: { target: a.revenue_target_minor.toString(), floor: null, ceiling: null },
    new_customers: { target: String(d.required_new_customers), floor: null, ceiling: null },
    qualified_leads: { target: String(d.required_qualified_leads), floor: null, ceiling: null },
    spend: { target: a.budget_ceiling_minor.toString(), floor: null, ceiling: a.budget_ceiling_minor.toString() },
    cost_per_qualified_lead: d.cost_per_qualified_lead_ceiling_minor === null ? null : { target: d.cost_per_qualified_lead_ceiling_minor.toString(), floor: null, ceiling: d.cost_per_qualified_lead_ceiling_minor.toString() },
    cost_per_new_customer: d.cpa_ceiling_minor > 0n ? { target: d.cpa_ceiling_minor.toString(), floor: null, ceiling: d.cpa_ceiling_minor.toString() } : null,
    contribution_after_ads: { target: d.expected_contribution_after_ads_minor.toString(), floor: "0", ceiling: null }
  };
}

const DEFAULT_METRICS: { metric_key: GoalMetricKey; basis: ReportingBasis; source_id: string | null; priority: number }[] = (["spend", "revenue_net", "new_customers", "qualified_leads", "cost_per_qualified_lead", "contribution_after_ads"] as GoalMetricKey[]).map((k) => ({ metric_key: k, basis: METRIC_DEFS[k].basis, source_id: null, priority: METRIC_DEFS[k].priority }));

// ---------- Schema đầu vào ----------

const zMoneyPos = (label: string) => z.string().regex(/^\d{1,15}$/, `${label} phải là số nguyên (đồng)`).refine((v) => /^\d+$/.test(v) && BigInt(v) > 0n, `${label} phải dương`);
const zAssumptionsInput = z.object({
  revenue_target_minor: zMoneyPos("Doanh thu mục tiêu"),
  budget_ceiling_minor: zMoneyPos("Ngân sách quảng cáo"),
  aov_minor: zMoneyPos("Giá trị đơn trung bình (AOV)"),
  close_rate: z.number({ message: "Nhập tỷ lệ chốt" }).gt(0, "Tỷ lệ chốt phải lớn hơn 0").lte(1, "Tỷ lệ chốt không quá 100%"),
  contribution_margin: z.number({ message: "Nhập biên đóng góp" }).gte(0, "Biên đóng góp không âm").lte(1, "Biên đóng góp không quá 100%"),
  retained_contribution_per_customer_minor: z.string().regex(/^\d{1,15}$/, "Phần đóng góp giữ lại là số nguyên không âm (đồng)").optional(),
  conversion_lag_days: z.number().int("Độ trễ chốt là số ngày nguyên").min(0, "Độ trễ chốt không âm").max(120, "Độ trễ chốt tối đa 120 ngày"),
  currency: z.string().regex(/^[A-Z]{3}$/, "Mã tiền tệ ISO 3 chữ").default("VND"),
  new_customer_definition: z.string().trim().max(300).optional(),
  meta: z.record(z.string(), z.object({ source: z.string().max(200).optional(), confidence: z.enum(["high", "medium", "low"]).optional(), note: z.string().max(300).optional() })).optional()
});
const zMetricInput = z.object({
  metric_key: z.enum(GOAL_METRIC_KEYS, { message: "KPI không thuộc danh mục định nghĩa trước" }),
  basis: z.enum(["platform", "business", "internal"], { message: "Chọn cơ sở đo cho KPI" }),
  source_id: z.string().min(1).nullable(),
  priority: z.number().int().min(1).max(99),
  tolerance: z.number().min(0).max(0.5).optional()
});
const zCreatePlan = z.object({
  name: z.string().trim().min(3, "Tên kế hoạch ít nhất 3 ký tự").max(160).optional(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Kỳ dạng YYYY-MM"),
  scope_brand_id: z.string().min(1).nullable().optional(),
  natural_input: z.string().max(500).optional(),
  assumptions: zAssumptionsInput,
  metrics: z.array(zMetricInput).min(1).max(10).optional()
});
const zPatchPlan = z.object({
  name: z.string().trim().min(3).max(160).optional(),
  natural_input: z.string().max(500).optional(),
  assumptions: zAssumptionsInput,
  metrics: z.array(zMetricInput).min(1).max(10).optional(),
  reason: z.string().trim().max(500).optional(),
  version: z.number().int()
});

type MetricInput = z.infer<typeof zMetricInput>;

function checkMetricInputs(metrics: MetricInput[]) {
  const fe: Record<string, string> = {};
  const seen = new Set<string>();
  metrics.forEach((m, i) => {
    if (seen.has(m.metric_key)) fe[`metrics.${i}.metric_key`] = "KPI bị trùng";
    seen.add(m.metric_key);
    if (!METRIC_DEFS[m.metric_key].allowed_basis.includes(m.basis)) {
      fe[`metrics.${i}.basis`] = m.metric_key === "revenue_net" ? "Doanh thu thuần không lấy từ số nền tảng tự ghi nhận" : m.metric_key === "spend" ? "Chi tiêu đo theo số nền tảng" : `Cơ sở đo không phù hợp với ${METRIC_DEFS[m.metric_key].label}`;
    }
  });
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "KPI chưa hợp lệ", { fieldErrors: fe });
}

async function checkSources(q: Queryable, metrics: MetricInput[]) {
  const ids = [...new Set(metrics.map((m) => m.source_id).filter((x): x is string => Boolean(x)))];
  if (!ids.length) return;
  const found = new Set((await q.query<{ id: string }>("SELECT id FROM data_sources WHERE id = ANY($1)", [ids])).rows.map((r) => r.id));
  const fe: Record<string, string> = {};
  metrics.forEach((m, i) => {
    if (m.source_id && !found.has(m.source_id)) fe[`metrics.${i}.source_id`] = "Nguồn dữ liệu không tồn tại trong doanh nghiệp";
  });
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Nguồn dữ liệu của KPI không hợp lệ", { fieldErrors: fe });
}

function storedAssumptions(a: z.infer<typeof zAssumptionsInput>) {
  return { ...a, retained_contribution_per_customer_minor: a.retained_contribution_per_customer_minor ?? "0" };
}

// ---------- Kiểm tra kích hoạt ----------

interface MetricRow { id: string; metric_key: string; target: string; unit: string; floor_value: string | null; ceiling_value: string | null; source_id: string | null; basis: ReportingBasis; priority: number; tolerance: string; owner_id: string | null }

async function activationReasons(q: Queryable, p: any, metrics: MetricRow[], d: GoalDecomposition, approved: boolean): Promise<string[]> {
  const rev = metrics.find((m) => m.metric_key === "revenue_net");
  const cust = metrics.find((m) => m.metric_key === "new_customers");
  const a = p.assumptions ?? {};
  const base = canActivateGoalPlan({
    has_revenue_source: Boolean(rev?.source_id),
    has_new_customer_definition: Boolean(cust?.source_id) || Boolean(a.new_customer_definition),
    has_period: Boolean(p.period_start && p.period_end),
    has_budget: BigInt(String(a.budget_ceiling_minor ?? "0")) > 0n,
    feasibility: d.feasibility,
    approved
  });
  const reasons = [...base.reasons];
  for (const m of metrics) {
    if (!m.source_id && m.metric_key !== "revenue_net") reasons.push(`KPI ${METRIC_DEFS[m.metric_key as GoalMetricKey]?.label ?? m.metric_key} chưa có nguồn dữ liệu`);
  }
  const srcIds = metrics.map((m) => m.source_id).filter((x): x is string => Boolean(x));
  if (srcIds.length) {
    const bad = (await q.query<{ name: string; status: string }>("SELECT name, status FROM data_sources WHERE id = ANY($1) AND status IN ('disconnected','needs_mapping')", [srcIds])).rows;
    for (const b of bad) reasons.push(`Nguồn ${b.name} chưa sẵn sàng (${b.status === "needs_mapping" ? "chưa ánh xạ" : "mất kết nối"})`);
  }
  if (!d.feasibility.feasible) for (const i of d.feasibility.issues.filter((x) => x.severity === "error")) reasons.push(i.message_vi);
  return [...new Set(reasons)];
}

function planHash(p: any, metrics: MetricRow[]): string {
  return hashPayload({
    assumptions: p.assumptions,
    period: [ymd(p.period_start), ymd(p.period_end)],
    scope: p.scope_brand_id ?? null,
    plan_version: p.plan_version,
    metrics: [...metrics].sort((x, y) => x.metric_key.localeCompare(y.metric_key)).map((m) => [m.metric_key, String(m.target), m.basis, m.source_id ?? null, m.priority])
  });
}

async function writeMetrics(q: Queryable, ctx: Ctx, planId: string, inputs: MetricInput[], a: GoalAssumptions, d: GoalDecomposition) {
  const targets = metricTargets(a, d);
  await q.query("DELETE FROM goal_metrics WHERE plan_id = $1", [planId]);
  const skipped: string[] = [];
  for (const m of inputs) {
    const t = targets[m.metric_key];
    if (!t) {
      skipped.push(m.metric_key);
      continue;
    }
    await q.query(
      `INSERT INTO goal_metrics (id, tenant_id, plan_id, metric_key, target, unit, floor_value, ceiling_value, source_id, basis, priority, tolerance, owner_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)`,
      [newId("gm"), ctx.tenant.id, planId, m.metric_key, t.target, METRIC_DEFS[m.metric_key].unit, t.floor, t.ceiling, m.source_id, m.basis, m.priority, String(m.tolerance ?? 0.05), ctx.user.id, ctx.nowIso()]
    );
  }
  return skipped;
}

async function loadMetrics(q: Queryable, planId: string): Promise<MetricRow[]> {
  return (await q.query<MetricRow>("SELECT id, metric_key, target::text AS target, unit, floor_value::text AS floor_value, ceiling_value::text AS ceiling_value, source_id, basis, priority, tolerance::text AS tolerance, owner_id FROM goal_metrics WHERE plan_id = $1 ORDER BY priority, metric_key", [planId])).rows;
}

async function assertPlanScope(ctx: Ctx, p: { scope_brand_id: string | null }, write: boolean) {
  const brands = await ctx.scopedBrandIds();
  const accounts = await ctx.scopedAccountIds();
  if (p.scope_brand_id) {
    if (brands && !brands.includes(p.scope_brand_id)) throw new DomainError("NOT_FOUND");
  } else if (write && (brands || accounts)) {
    throw new DomainError("TENANT_FORBIDDEN", "Kế hoạch toàn doanh nghiệp chỉ do người có phạm vi toàn doanh nghiệp chỉnh sửa");
  }
}

// ---------- Số liệu thực tế ----------

async function actualsFor(ctx: Ctx, start: string, end: string) {
  const [plat, biz, leads, attr] = await Promise.all([platformTotals(ctx, start, end), businessTotals(ctx, start, end), leadTotals(ctx, start, end), attributedByChannel(ctx, start, end)]);
  const spend = sumMinor(plat.map((p) => p.spend_minor));
  return {
    start,
    end,
    plat,
    biz,
    leads,
    attr,
    spend,
    contribution_after_minor: (BigInt(biz.contribution_before_ads_minor) - BigInt(spend)).toString(),
    cpql: divMinor(spend, leads.qualified),
    cpa: divMinor(spend, biz.new_customers),
    aov: divMinor(biz.revenue_net_minor, biz.orders),
    close_rate: leads.qualified > 0 ? biz.new_customers / leads.qualified : null,
    margin: ratioMinor(biz.contribution_before_ads_minor, biz.revenue_net_minor)
  };
}
type Actuals = Awaited<ReturnType<typeof actualsFor>>;

function actualValue(key: string, act: Actuals): string | number | null {
  switch (key) {
    case "revenue_net":
      return act.biz.revenue_net_minor;
    case "new_customers":
      return act.biz.new_customers;
    case "qualified_leads":
      return act.leads.qualified;
    case "spend":
      return act.spend;
    case "cost_per_qualified_lead":
      return act.cpql;
    case "cost_per_new_customer":
      return act.cpa;
    case "contribution_after_ads":
      return act.contribution_after_minor;
    default:
      return null;
  }
}

function metricStatus(key: string, ratio: number | null, pace: number, tolerance: number, actual: string | number | null, floor: string | null): string {
  const def = METRIC_DEFS[key as GoalMetricKey];
  if (ratio === null || actual === null || !def) return "no_data";
  if (floor !== null && Number(actual) < Number(floor)) return "off_track";
  if (def.direction === "higher") {
    const expected = def.cumulative ? pace : 1;
    if (ratio >= expected * (1 - tolerance)) return "on_track";
    if (ratio >= expected * 0.85) return "at_risk";
    return "off_track";
  }
  if (def.cumulative) {
    if (ratio > 1) return "over";
    if (ratio > pace * (1 + tolerance)) return "at_risk";
    return "within";
  }
  if (ratio <= 1 + tolerance) return "within";
  if (ratio <= 1.15) return "at_risk";
  return "over";
}

function confidenceOf(assumed: number, observed: number | null): string {
  if (observed === null || !Number.isFinite(observed) || observed === 0) return "unverified";
  const dev = Math.abs(assumed - observed) / Math.abs(observed);
  return dev <= 0.1 ? "high" : dev <= 0.25 ? "medium" : "low";
}

/** Phương án thận trọng / cơ sở / tích cực: lệch tỷ lệ chốt và AOV, dự báo theo chi phí lead đạt quan sát. */
function scenarioSet(a: GoalAssumptions, observedCpql: string | null, variation: { close_rate_pct: number; aov_pct: number }) {
  const defs = [
    { key: "conservative", label: "Thận trọng", cr: 1 - variation.close_rate_pct, aov: 1 - variation.aov_pct },
    { key: "base", label: "Cơ sở", cr: 1, aov: 1 },
    { key: "optimistic", label: "Tích cực", cr: 1 + variation.close_rate_pct, aov: 1 + variation.aov_pct }
  ];
  const fallbackCpql = decomposeGoal(a).cost_per_qualified_lead_ceiling_minor;
  const cpql = observedCpql !== null ? BigInt(observedCpql) : fallbackCpql;
  return defs.map((s) => {
    const sa: GoalAssumptions = { ...a, close_rate: Math.min(1, Math.max(0.0001, Number((a.close_rate * s.cr).toFixed(4)))), aov_minor: (a.aov_minor * BigInt(Math.round(s.aov * 10000))) / 10000n };
    const d = decomposeGoal(sa);
    let fLeads: number | null = null;
    let fCustomers: number | null = null;
    let fRevenue: string | null = null;
    if (cpql !== null && cpql > 0n) {
      fLeads = Number(a.budget_ceiling_minor / cpql);
      fCustomers = Math.floor(fLeads * sa.close_rate + 1e-9);
      fRevenue = (BigInt(fCustomers) * sa.aov_minor).toString();
    }
    const attainment = fRevenue === null ? null : Number(fRevenue) / Number(a.revenue_target_minor);
    return {
      key: s.key,
      label: s.label,
      close_rate: sa.close_rate,
      aov_minor: sa.aov_minor.toString(),
      budget_minor: a.budget_ceiling_minor.toString(),
      required_new_customers: d.required_new_customers,
      required_qualified_leads: d.required_qualified_leads,
      cost_per_qualified_lead_ceiling_minor: d.cost_per_qualified_lead_ceiling_minor === null ? null : d.cost_per_qualified_lead_ceiling_minor.toString(),
      cpa_ceiling_minor: d.cpa_ceiling_minor.toString(),
      feasible: d.feasibility.feasible,
      forecast_qualified_leads: fLeads,
      forecast_new_customers: fCustomers,
      forecast_revenue_minor: fRevenue,
      attainment
    };
  });
}

// ---------- Serialize ----------

function planSummary(r: any) {
  return {
    id: r.id,
    name: r.name,
    scope_brand_id: r.scope_brand_id,
    period_start: ymd(r.period_start),
    period_end: ymd(r.period_end),
    state: r.state as GoalPlanState,
    state_label: GOAL_STATE_LABEL[r.state as GoalPlanState] ?? r.state,
    plan_version: r.plan_version,
    approved_version: r.approved_version,
    owner_id: r.owner_id,
    owner_name: r.owner_name ?? null,
    approved_by: r.approved_by,
    approved_by_name: r.approved_by_name ?? null,
    effective_from: iso(r.effective_from),
    supersedes_id: r.supersedes_id,
    natural_input: r.natural_input,
    revenue_target_minor: r.assumptions?.revenue_target_minor !== undefined ? minor(r.assumptions.revenue_target_minor) : null,
    budget_ceiling_minor: r.assumptions?.budget_ceiling_minor !== undefined ? minor(r.assumptions.budget_ceiling_minor) : null,
    feasible: r.feasibility?.feasible ?? null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
    version: r.version
  };
}

const PLAN_SELECT = "SELECT g.*, uo.name AS owner_name, ua.name AS approved_by_name FROM goal_plans g LEFT JOIN users uo ON uo.id = g.owner_id LEFT JOIN users ua ON ua.id = g.approved_by";

async function loadPlan(ctx: Ctx, id: string) {
  const p = (await ctx.q<any>(`${PLAN_SELECT} WHERE g.id = $1`, [id]))[0];
  if (!p) throw new DomainError("NOT_FOUND");
  return p;
}

async function buildDetail(ctx: Ctx, p: any) {
  const today = localDate(ctx.now(), ctx.tenant.timezone);
  const start = ymd(p.period_start)!;
  const end = ymd(p.period_end)!;
  const daysTotal = daysBetween(start, end) + 1;
  const started = start <= today;
  const actEnd = end < today ? end : today;
  const daysElapsed = started ? daysBetween(start, actEnd) + 1 : 0;
  const pace = started ? daysElapsed / daysTotal : 0;
  const curMonth = monthRange(today.slice(0, 7));
  const refRange = started ? { start, end: actEnd } : { start: curMonth.start, end: today };
  const prevRange = { start: addDays(start, -daysTotal), end: addDays(start, -1) };
  const a = toDomainAssumptions(p.assumptions);
  const errs = a ? validateAssumptions(a) : { assumptions: "Giả định hỏng" };
  const d = a && !Object.keys(errs).length ? decomposeGoal(a) : null;
  const metrics = await ctx.tx((q) => loadMetrics(q, p.id));
  const sources = await ctx.q<{ id: string; name: string; status: string; watermark: Date | null; connector_type: string }>("SELECT id, name, status, watermark, connector_type FROM data_sources ORDER BY name");
  const srcMap = new Map(sources.map((s) => [s.id, s]));
  const canRevenue = ctx.has("revenue.read") || ctx.has("goal.read");

  const act = started ? await actualsFor(ctx, start, actEnd) : null;
  const ref = started ? act! : await actualsFor(ctx, refRange.start, refRange.end);
  const prevBiz = await businessTotals(ctx, prevRange.start, prevRange.end);

  // Bảng mục tiêu và thực tế
  const rows = metrics.map((m) => {
    const def = METRIC_DEFS[m.metric_key as GoalMetricKey];
    const actual = act ? actualValue(m.metric_key, act) : null;
    const target = m.target;
    const ratio = actual === null || Number(target) === 0 ? null : Number(actual) / Number(target);
    const status = act ? metricStatus(m.metric_key, ratio, pace, Number(m.tolerance), actual, m.floor_value) : "no_data";
    const src = m.source_id ? srcMap.get(m.source_id) : null;
    return {
      id: m.id,
      metric_key: m.metric_key,
      label: def?.label ?? m.metric_key,
      unit: m.unit,
      direction: def?.direction ?? "higher",
      cumulative: def?.cumulative ?? true,
      formula_vi: def?.formula_vi ?? null,
      target: m.unit === "money" ? minor(target) : num(target),
      floor: m.floor_value,
      ceiling: m.ceiling_value,
      actual,
      attainment: ratio,
      expected_pace: def?.cumulative ? pace : null,
      status,
      status_label: STATUS_LABEL[status],
      basis: m.basis,
      basis_label: REPORTING_BASIS_LABEL[m.basis] ?? m.basis,
      source_id: m.source_id,
      source_name: src?.name ?? null,
      source_status: src?.status ?? null,
      priority: m.priority,
      tolerance: Number(m.tolerance)
    };
  });

  // Dự báo cuối kỳ theo nhịp hiện tại (tuyến tính, không phải cam kết)
  let projection = null;
  if (act && a && daysElapsed > 0) {
    const proj = (BigInt(act.biz.revenue_net_minor) * BigInt(daysTotal)) / BigInt(daysElapsed);
    projection = { method_vi: "Doanh thu thuần đã đạt × số ngày của kỳ ÷ số ngày đã qua. Ước tính tuyến tính, không phải cam kết.", revenue_minor: proj.toString(), attainment: Number(proj) / Number(a.revenue_target_minor), gap_minor: (proj - a.revenue_target_minor).toString(), days_elapsed: daysElapsed, days_total: daysTotal };
  }
  const scenarios = a && d ? scenarioSet(a, ref.cpql, { close_rate_pct: 0.2, aov_pct: 0.05 }) : [];
  const efficiency = scenarios.find((s) => s.key === "base") ?? null;

  // Thứ tự ưu tiên ràng buộc: quyền/ngân sách cứng → dữ liệu → năng lực → đóng góp → tăng trưởng
  const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE period_start <= $1 AND period_end >= $1 ORDER BY created_at LIMIT 1", [start]))[0];
  const pol = (await ctx.q<any>("SELECT policy_version, limits FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1"))[0];
  const meta = await ctx.meta();
  const openData = (await ctx.q<{ n: string }>("SELECT count(*)::text AS n FROM alerts WHERE category IN ('data','connection') AND state <> 'resolved'"))[0];
  const scnCap = (await ctx.q<any>("SELECT assumptions FROM allocation_scenarios WHERE plan_id = $1 ORDER BY updated_at DESC LIMIT 1", [p.id]))[0];
  const capClaims = await ctx.q<{ subject: string; value: string; claim_key: string }>(
    "SELECT subject, value, claim_key FROM knowledge_claims WHERE claim_key LIKE 'capacity.sales.%' AND verification = 'verified' AND valid_from <= $2 AND (valid_until IS NULL OR valid_until >= $1) ORDER BY claim_key",
    [start, end]
  );
  const capacityCustomers = scnCap?.assumptions?.sales_capacity_customers !== undefined ? Number(scnCap.assumptions.sales_capacity_customers) : null;
  const consultsPerDay = capClaims.reduce((s, c) => s + (Number((c.value.match(/\d+/) ?? ["0"])[0]) || 0), 0);
  const constraints: { rank: number; key: string; label: string; status: "ok" | "warning" | "blocked" | "info"; detail: string; source: string }[] = [];
  if (a) {
    const envAvail = env ? availableInEnvelope({ ceiling_minor: BigInt(env.ceiling_minor), actual_spend_minor: BigInt(env.actual_spend_minor), committed_forecast_minor: BigInt(env.committed_forecast_minor), reserved_minor: BigInt(env.reserved_minor), safety_buffer_minor: BigInt(env.safety_buffer_minor), currency: env.currency, forecast_reliable: env.forecast_reliable }) : null;
    constraints.push({
      rank: 1,
      key: "hard_budget",
      label: "Quyền và ngân sách cứng",
      status: !env ? "warning" : a.budget_ceiling_minor > BigInt(env.ceiling_minor) ? "blocked" : "ok",
      detail: env ? `Ngân sách kế hoạch ${fm(a.budget_ceiling_minor)} so với trần envelope ${fm(minor(env.ceiling_minor))}; khả dụng ${fm(envAvail!)}${pol ? `; chính sách v${pol.policy_version} trần ${fm(String(pol.limits.max_daily_budget_minor))}/ngày, tăng tối đa ${Math.round(Number(pol.limits.max_delta_pct) * 100)}%/lần` : ""}` : "Chưa có envelope ngân sách cho kỳ này, chưa điều phối được",
      source: env ? `Envelope ${env.id}` : "Chưa có"
    });
    const metricSrc = metrics.map((m) => (m.source_id ? srcMap.get(m.source_id) : null)).filter(Boolean) as { name: string; status: string }[];
    const badSrc = metricSrc.filter((s) => s.status !== "connected");
    constraints.push({
      rank: 2,
      key: "data",
      label: "Dữ liệu hợp lệ",
      status: badSrc.length || meta.stale ? "blocked" : meta.partial || Number(openData?.n ?? 0) > 0 ? "warning" : "ok",
      detail: [badSrc.length ? `Nguồn chưa sẵn sàng: ${[...new Set(badSrc.map((s) => s.name))].join(", ")}` : "Nguồn của KPI đang kết nối", meta.partial ? `Snapshot một phần${meta.warnings.length ? ` (${meta.warnings.join("; ")})` : ""}` : null, Number(openData?.n ?? 0) ? `${openData!.n} cảnh báo dữ liệu/kết nối chưa đóng` : null].filter(Boolean).join(". "),
      source: meta.snapshot_id ? `Snapshot ${meta.snapshot_id}` : "Chưa có snapshot"
    });
    const needed = d?.required_new_customers ?? null;
    constraints.push({
      rank: 3,
      key: "capacity",
      label: "Năng lực phục vụ",
      status: capacityCustomers === null || needed === null ? "warning" : needed > capacityCustomers ? "blocked" : needed > capacityCustomers * 0.9 ? "warning" : "ok",
      detail: capacityCustomers === null ? "Chưa khai báo năng lực phục vụ khách mới cho kỳ" : `Cần ${needed} khách mới, năng lực sales khai báo ${capacityCustomers} khách/kỳ (${Math.round(((needed ?? 0) / capacityCustomers) * 100)}%)${consultsPerDay ? `; tri thức đã xác minh: ${consultsPerDay} buổi tư vấn/ngày` : ""}`,
      source: capacityCustomers !== null ? "Giả định kịch bản phân bổ + tri thức năng lực sales" : "Chưa có"
    });
    constraints.push({
      rank: 4,
      key: "contribution",
      label: "Mức đóng góp tối thiểu",
      status: !d ? "blocked" : d.cpa_ceiling_minor <= 0n || d.expected_contribution_after_ads_minor < 0n ? "blocked" : (d.cost_per_customer_budget_minor ?? 0n) > d.cpa_ceiling_minor ? "warning" : "ok",
      detail: d ? `CPA trần ${fm(d.cpa_ceiling_minor)}, ngân sách chia theo khách ${d.cost_per_customer_budget_minor === null ? "N/A" : fm(d.cost_per_customer_budget_minor)}, đóng góp sau ads dự kiến ${fm(d.expected_contribution_after_ads_minor)}` : "Giả định chưa hợp lệ",
      source: "Giả định kế hoạch"
    });
    const growth = Number(prevBiz.revenue_net_minor) > 0 ? Number(a.revenue_target_minor) / Number(prevBiz.revenue_net_minor) - 1 : null;
    constraints.push({
      rank: 5,
      key: "growth",
      label: "Mục tiêu tăng trưởng",
      status: "info",
      detail: growth === null ? "Kỳ trước chưa có doanh thu để so sánh" : `Doanh thu mục tiêu ${growth >= 0 ? "tăng" : "giảm"} ${Math.abs(Math.round(growth * 1000) / 10).toString().replace(".", ",")}% so với doanh thu thuần kỳ trước (${fm(prevBiz.revenue_net_minor)})`,
      source: "CRM kỳ trước"
    });
  }

  // Giả định có nguồn và độ chắc chắn (đối chiếu với số liệu quan sát)
  const declared = (p.assumptions?.meta ?? {}) as Record<string, { source?: string; confidence?: string; note?: string }>;
  const refLabel = `${ref.start} đến ${ref.end}`;
  const assumptionRows = a
    ? [
        { key: "aov_minor", label: "Giá trị đơn trung bình (AOV)", unit: "money", value: a.aov_minor.toString(), observed: ref.aov, observed_label: `Doanh thu thuần ÷ số đơn (${refLabel})`, conf: confidenceOf(Number(a.aov_minor), ref.aov === null ? null : Number(ref.aov)) },
        { key: "close_rate", label: "Tỷ lệ chốt từ lead đạt", unit: "ratio", value: a.close_rate, observed: ref.close_rate, observed_label: `Khách mới ÷ lead đạt cùng kỳ (${refLabel}), chưa theo cohort`, conf: confidenceOf(a.close_rate, ref.close_rate) },
        { key: "contribution_margin", label: "Biên đóng góp trước ads", unit: "ratio", value: a.contribution_margin, observed: ref.margin, observed_label: `Đóng góp trước ads ÷ doanh thu thuần (${refLabel})`, conf: confidenceOf(a.contribution_margin, ref.margin) },
        { key: "retained_contribution_per_customer_minor", label: "Đóng góp giữ lại mỗi khách", unit: "money", value: (a.retained_contribution_per_customer_minor ?? 0n).toString(), observed: null, observed_label: "Quyết định của doanh nghiệp", conf: "unverified" },
        { key: "conversion_lag_days", label: "Độ trễ chốt đơn (ngày)", unit: "days", value: a.conversion_lag_days, observed: null, observed_label: "Chưa có dữ liệu cohort để đối chiếu", conf: "unverified" },
        { key: "budget_ceiling_minor", label: "Ngân sách quảng cáo", unit: "money", value: a.budget_ceiling_minor.toString(), observed: env ? minor(env.ceiling_minor) : null, observed_label: env ? `Trần envelope ${env.name}` : "Chưa có envelope", conf: env ? (a.budget_ceiling_minor <= BigInt(env.ceiling_minor) ? "high" : "low") : "unverified" }
      ].map((r) => ({
        key: r.key,
        label: r.label,
        unit: r.unit,
        value: r.value,
        observed: r.observed,
        observed_basis: r.observed_label,
        source: declared[r.key]?.source ?? (r.observed !== null ? r.observed_label : "Người lập kế hoạch nhập"),
        confidence: (declared[r.key]?.confidence as string | undefined) ?? r.conf,
        confidence_label: CONFIDENCE_LABEL[(declared[r.key]?.confidence as string | undefined) ?? r.conf],
        derived_confidence: r.conf,
        note: declared[r.key]?.note ?? null
      }))
    : [];

  // Lịch sử phiên bản cùng phạm vi và kỳ
  const versions = await ctx.q<any>(
    `${PLAN_SELECT} WHERE coalesce(g.scope_brand_id,'*') = coalesce($1::text,'*') AND g.period_start <= $3 AND g.period_end >= $2 ORDER BY g.plan_version DESC, g.created_at DESC`,
    [p.scope_brand_id, start, end]
  );
  const ids = [...new Set([p.id, ...versions.map((v) => v.id), ...(p.supersedes_id ? [p.supersedes_id] : [])])];
  const trail = await ctx.q<any>("SELECT action, summary, actor_name, occurred_at, object_id FROM audit_events WHERE object_type = 'goal_plan' AND object_id = ANY($1) ORDER BY occurred_at DESC LIMIT 40", [ids]);
  const approvals = await ctx.q<any>("SELECT a.id, a.decision, a.reason, a.payload_hash, a.revoked, a.created_at, u.name AS actor_name FROM approvals a LEFT JOIN users u ON u.id = a.actor_id WHERE a.proposal_type = 'goal_plan' AND a.proposal_id = $1 ORDER BY a.created_at DESC", [p.id]);

  // Theo kênh: thực tế kỳ và phân bổ đã duyệt
  const baseScn = (await ctx.q<any>("SELECT id, name, vector FROM allocation_scenarios WHERE plan_id = $1 AND state IN ('approved','verified') ORDER BY updated_at DESC LIMIT 1", [p.id]))[0];
  const channelSrc = act ?? ref;
  const byChannel = channelSrc.plat.map((c) => {
    const leads = channelSrc.leads.by_channel[c.provider] ?? { raw: 0, qualified: 0 };
    const attr = channelSrc.attr[c.provider] ?? { revenue_minor: "0", customers: 0 };
    return {
      provider: c.provider,
      spend_minor: c.spend_minor,
      raw_leads: leads.raw,
      qualified_leads: leads.qualified,
      new_customers: attr.customers,
      revenue_internal_minor: attr.revenue_minor,
      cost_per_qualified_lead_minor: divMinor(c.spend_minor, leads.qualified),
      cost_per_new_customer_minor: divMinor(c.spend_minor, attr.customers),
      planned_minor: baseScn?.vector?.[c.provider] !== undefined ? minor(baseScn.vector[c.provider]) : null
    };
  });

  // Đề xuất so với kỳ trước (kế hoạch kỳ liền trước)
  const prevPlan = (await ctx.q<any>("SELECT id, name, assumptions, decomposition FROM goal_plans WHERE period_end < $1 AND coalesce(scope_brand_id,'*') = coalesce($2::text,'*') AND state IN ('active','closed','superseded') ORDER BY period_end DESC, plan_version DESC LIMIT 1", [start, p.scope_brand_id]))[0];
  const prevA = prevPlan ? toDomainAssumptions(prevPlan.assumptions) : null;
  const prevD = prevA && !Object.keys(validateAssumptions(prevA)).length ? decomposeGoal(prevA) : null;
  const rel = (cur: number, prev: number | null | undefined) => (prev ? cur / prev - 1 : null);

  // Quyền và điều kiện hành động
  const activation = d ? await ctx.tx((q) => activationReasons(q, p, metrics, d, ["approved", "active"].includes(p.state))) : ["Giả định chưa hợp lệ"];
  const scopeOk = await (async () => {
    try {
      await assertPlanScope(ctx, p, true);
      return true;
    } catch {
      return false;
    }
  })();
  const canManage = ctx.has("goal.manage") && scopeOk;
  const canApprove = ctx.has("goal.approve") && scopeOk;
  const lastApproval = approvals.find((x: any) => x.decision === "approve" && !x.revoked);
  const currentHash = planHash(p, metrics);
  const reasons = {
    validate: !ctx.has("goal.manage") ? "Bạn không có quyền quản lý KPI" : !scopeOk ? "Ngoài phạm vi của bạn" : !["draft", "validated"].includes(p.state) ? (p.state === "active" ? "Kế hoạch đang áp dụng: sửa để tạo phiên bản mới rồi kiểm tra" : `Kế hoạch ở trạng thái ${GOAL_STATE_LABEL[p.state as GoalPlanState]}`) : null,
    approve: !ctx.has("goal.approve") ? "Bạn không có quyền duyệt KPI" : !scopeOk ? "Ngoài phạm vi của bạn" : p.state !== "validated" ? (p.state === "draft" ? "Cần kiểm tra khả thi đạt trước khi duyệt" : `Kế hoạch ở trạng thái ${GOAL_STATE_LABEL[p.state as GoalPlanState]}`) : ctx.tenant.four_eyes && p.owner_id === ctx.user.id ? "Chính sách bốn mắt: bạn là người lập kế hoạch này" : null,
    activate: !ctx.has("goal.approve") ? "Bạn không có quyền kích hoạt KPI" : !scopeOk ? "Ngoài phạm vi của bạn" : p.state !== "approved" ? (p.state === "active" ? "Kế hoạch đang áp dụng" : "Chỉ kích hoạt phiên bản đã được duyệt") : !lastApproval || lastApproval.payload_hash !== currentHash ? "Nội dung đổi sau khi duyệt, cần duyệt lại" : activation.length ? `Chưa đủ điều kiện: ${activation.join("; ")}` : null,
    edit: !canManage ? (ctx.has("goal.manage") ? "Ngoài phạm vi của bạn" : "Bạn không có quyền quản lý KPI") : ["closed", "superseded"].includes(p.state) ? "Kế hoạch đã đóng hoặc đã bị thay thế" : null
  };

  return {
    plan: { ...planSummary(p), assumptions: p.assumptions, payload_hash: currentHash },
    period: { start, end, days_total: daysTotal, days_elapsed: daysElapsed, pace, started, actual_end: started ? actEnd : null, reference: { start: ref.start, end: ref.end } },
    assumptions_valid: Boolean(d),
    assumption_errors: errs,
    decomposition: d ? serializeDecomposition(d) : null,
    steps: a && d ? steps(a, d) : [],
    feasibility: d ? { feasible: d.feasibility.feasible, issues: d.feasibility.issues, activation_reasons: activation.filter((r) => r !== "Phiên bản chưa được duyệt"), can_activate: activation.length === 0, stored: p.feasibility ?? null } : { feasible: false, issues: [], activation_reasons: activation, can_activate: false, stored: p.feasibility ?? null },
    cards: a && d
      ? {
          revenue_target_minor: a.revenue_target_minor.toString(),
          revenue_change_vs_prev_plan: rel(Number(a.revenue_target_minor), prevA ? Number(prevA.revenue_target_minor) : null),
          new_customers_target: d.required_new_customers,
          new_customers_change_vs_prev_plan: rel(d.required_new_customers, prevD?.required_new_customers ?? null),
          budget_minor: a.budget_ceiling_minor.toString(),
          budget_change_vs_prev_plan: rel(Number(a.budget_ceiling_minor), prevA ? Number(prevA.budget_ceiling_minor) : null),
          prev_plan: prevPlan ? { id: prevPlan.id, name: prevPlan.name } : null
        }
      : null,
    metrics: canRevenue ? rows : rows.map((r) => ({ ...r, actual: null, attainment: null, status: "no_data", status_label: STATUS_LABEL.no_data })),
    raw_leads: act ? act.leads.raw : null,
    projection,
    efficiency_forecast: efficiency
      ? { method_vi: `Ngân sách ÷ chi phí lead đạt quan sát (${ref.cpql === null ? "chưa có" : fm(ref.cpql)}, ${refLabel}) × tỷ lệ chốt × AOV. Ước tính theo giả định, chưa phải kết quả thực tế.`, observed_cost_per_qualified_lead_minor: ref.cpql, revenue_minor: efficiency.forecast_revenue_minor, attainment: efficiency.attainment }
      : null,
    scenarios,
    constraints,
    assumptions: assumptionRows,
    by_channel: byChannel,
    allocation_baseline: baseScn ? { id: baseScn.id, name: baseScn.name } : null,
    versions: versions.map(planSummary),
    history: trail.map((t: any) => ({ action: t.action, summary: t.summary, actor_name: t.actor_name, at: iso(t.occurred_at), object_id: t.object_id })),
    approvals: approvals.map((x: any) => ({ id: x.id, decision: x.decision, reason: x.reason, actor_name: x.actor_name, revoked: x.revoked, created_at: iso(x.created_at), matches_current: x.payload_hash === currentHash })),
    sources: sources.map((s) => ({ id: s.id, name: s.name, status: s.status, connector_type: s.connector_type, watermark: iso(s.watermark) })),
    permissions: { can_manage: canManage, can_approve: canApprove },
    action_reasons: reasons
  };
}

// ---------- Route ----------

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/goal-plans", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.read");
    const q = z.object({ state: z.string().optional(), period: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query ?? {});
    const states = q.state ? q.state.split(",").filter(Boolean) : null;
    const range = q.period ? monthRange(q.period) : null;
    const brands = await ctx.scopedBrandIds();
    const rows = await ctx.q<any>(
      `${PLAN_SELECT} WHERE ($1::text[] IS NULL OR g.state = ANY($1)) AND ($2::date IS NULL OR (g.period_start <= $3::date AND g.period_end >= $2::date)) AND ($4::text[] IS NULL OR g.scope_brand_id IS NULL OR g.scope_brand_id = ANY($4))
       ORDER BY g.period_start DESC, g.plan_version DESC, g.created_at DESC`,
      [states, range?.start ?? null, range?.end ?? null, brands]
    );
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const current = rows.find((r) => r.state === "active" && ymd(r.period_start)! <= today && ymd(r.period_end)! >= today) ?? rows.find((r) => r.state === "active") ?? null;
    return sendOk(reply, { items: rows.map(planSummary), current_plan_id: current?.id ?? null, can_create: ctx.has("goal.manage"), can_approve: ctx.has("goal.approve") }, await ctx.meta());
  });

  // Dữ liệu dựng form S25: nguồn, định nghĩa KPI, giả định mặc định từ kế hoạch đang áp dụng, số quan sát gần nhất
  app.get("/api/v1/goal-plans/options", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.read");
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const cur = monthRange(today.slice(0, 7));
    const sources = await ctx.q<any>("SELECT id, name, status, connector_type, watermark FROM data_sources ORDER BY name");
    const brands = await ctx.q<any>("SELECT id, name, parent_brand_id FROM brands ORDER BY name");
    const active = (await ctx.q<any>("SELECT id, name, assumptions, period_start FROM goal_plans WHERE state = 'active' AND period_start <= $1 AND period_end >= $1 ORDER BY plan_version DESC LIMIT 1", [today]))[0];
    const activeMetrics = active ? await ctx.tx((q) => loadMetrics(q, active.id)) : [];
    const ref = await actualsFor(ctx, cur.start, today);
    const months: { key: string; label: string }[] = [];
    for (let i = -1; i <= 3; i++) {
      const dt = new Date(`${cur.start}T00:00:00Z`);
      dt.setUTCMonth(dt.getUTCMonth() + i);
      const k = dt.toISOString().slice(0, 7);
      months.push({ key: k, label: `Tháng ${Number(k.slice(5))}, ${k.slice(0, 4)}` });
    }
    return sendOk(reply, {
      today,
      periods: months,
      sources: sources.map((s) => ({ id: s.id, name: s.name, status: s.status, connector_type: s.connector_type, watermark: iso(s.watermark) })),
      brands,
      metric_defs: GOAL_METRIC_KEYS.map((k) => ({ key: k, ...METRIC_DEFS[k], basis_label: REPORTING_BASIS_LABEL[METRIC_DEFS[k].basis] })),
      basis_options: (["business", "internal", "platform"] as ReportingBasis[]).map((b) => ({ key: b, label: REPORTING_BASIS_LABEL[b] })),
      default_metrics: activeMetrics.length ? activeMetrics.map((m) => ({ metric_key: m.metric_key, basis: m.basis, source_id: m.source_id, priority: m.priority })) : DEFAULT_METRICS,
      default_assumptions: active?.assumptions ?? null,
      default_from_plan: active ? { id: active.id, name: active.name } : null,
      observed: { period: { start: cur.start, end: today }, aov_minor: ref.aov, close_rate: ref.close_rate, contribution_margin: ref.margin, cost_per_qualified_lead_minor: ref.cpql, cost_per_new_customer_minor: ref.cpa, raw_leads: ref.leads.raw, qualified_leads: ref.leads.qualified, new_customers: ref.biz.new_customers, revenue_net_minor: ref.biz.revenue_net_minor, spend_minor: ref.spend },
      can_create: ctx.has("goal.manage")
    }, await ctx.meta());
  });

  app.get("/api/v1/goal-plans/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.read");
    const { id } = req.params as { id: string };
    const p = await loadPlan(ctx, id);
    await assertPlanScope(ctx, p, false);
    return sendOk(reply, await buildDetail(ctx, p), await ctx.meta());
  });

  // Nhập tự nhiên: chỉ trả trường đã hiểu/chưa rõ, không lưu, không kích hoạt
  app.post("/api/v1/goal-plans/parse", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.read");
    const b = z.object({ text: z.string().trim().min(5, "Nhập ít nhất 5 ký tự").max(500, "Tối đa 500 ký tự") }).parse(req.body ?? {});
    const r = parseGoalText(b.text);
    const LABEL: Record<string, string> = { revenue_target_minor: "Doanh thu mục tiêu", budget_ceiling_minor: "Ngân sách quảng cáo", aov_minor: "Giá trị đơn trung bình (AOV)", close_rate: "Tỷ lệ chốt", new_customers: "Khách mới", period: "Kỳ đo" };
    const understood = Object.entries(r.understood).map(([key, value]) => ({ key, label: LABEL[key] ?? key, value }));
    const derived: { key: string; label: string; value: string; formula_vi: string }[] = [];
    const draft: Record<string, unknown> = {};
    if (r.understood.revenue_target_minor) draft.revenue_target_minor = r.understood.revenue_target_minor;
    if (r.understood.budget_ceiling_minor) draft.budget_ceiling_minor = r.understood.budget_ceiling_minor;
    if (r.understood.aov_minor) draft.aov_minor = r.understood.aov_minor;
    if (r.understood.close_rate) draft.close_rate = Number(r.understood.close_rate);
    const unclear = [...r.unclear];
    if (!r.understood.aov_minor && r.understood.revenue_target_minor && r.understood.new_customers && Number(r.understood.new_customers) > 0) {
      const aov = (BigInt(r.understood.revenue_target_minor) / BigInt(r.understood.new_customers)).toString();
      derived.push({ key: "aov_minor", label: "AOV suy ra", value: aov, formula_vi: `Doanh thu mục tiêu ÷ số khách mới (${fm(r.understood.revenue_target_minor)} ÷ ${r.understood.new_customers}), cần xác nhận` });
      draft.aov_minor = aov;
      const i = unclear.indexOf("Giá trị đơn trung bình (AOV)");
      if (i >= 0) unclear.splice(i, 1, "Giá trị đơn trung bình (AOV): đang suy ra từ doanh thu ÷ khách mới, cần xác nhận");
    }
    const t = b.text.toLowerCase();
    if (/\blead\b/.test(t) && !/(lead đạt|lead đủ chuẩn|lead chất lượng|qualified)/.test(t)) unclear.push("Số lead trong yêu cầu là lead thô hay lead đạt (đã qualify)?");
    let preview = null;
    const full = toDomainAssumptions({ ...draft, contribution_margin: 0, conversion_lag_days: 0, currency: ctx.tenant.currency });
    if (draft.revenue_target_minor && draft.budget_ceiling_minor && draft.aov_minor && draft.close_rate && full && !Object.keys(validateAssumptions(full)).length) {
      const d = decomposeGoal(full);
      preview = { required_new_customers: d.required_new_customers, required_qualified_leads: d.required_qualified_leads, cost_per_qualified_lead_ceiling_minor: d.cost_per_qualified_lead_ceiling_minor?.toString() ?? null };
    }
    return sendOk(reply, { understood, unclear, derived, period: r.understood.period ?? null, assumptions_draft: draft, preview, mutated: false, note_vi: "Chỉ là gợi ý để điền form. Chưa lưu, chưa kích hoạt. Nguồn doanh thu và cơ sở phân bổ phải chọn tường minh." }, await ctx.meta());
  });

  // Tính ngược trực tiếp, không lưu
  app.post("/api/v1/goal-plans/preview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.read");
    const b = z.object({
      assumptions: zAssumptionsInput,
      period: z.string().regex(/^\d{4}-\d{2}$/).optional(),
      variation: z.object({ close_rate_pct: z.number().min(0).max(0.9), aov_pct: z.number().min(0).max(0.9) }).optional()
    }).parse(req.body ?? {});
    const a = toDomainAssumptions(storedAssumptions(b.assumptions))!;
    const errs = validateAssumptions(a);
    if (Object.keys(errs).length) throw new DomainError("VALIDATION_FAILED", "Giả định chưa hợp lệ", { fieldErrors: Object.fromEntries(Object.entries(errs).map(([k, v]) => [`assumptions.${k}`, v])) });
    const d = decomposeGoal(a);
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const cur = monthRange(today.slice(0, 7));
    let refStart = cur.start;
    let refEnd = today;
    if (b.period) {
      const r = monthRange(b.period);
      if (r.start <= today) {
        refStart = r.start;
        refEnd = r.end < today ? r.end : today;
      }
    }
    const ref = await actualsFor(ctx, refStart, refEnd);
    const variation = b.variation ?? { close_rate_pct: 0.2, aov_pct: 0.05 };
    const scenarios = scenarioSet(a, ref.cpql, variation);
    const warnings: string[] = [];
    if (d.cpa_ceiling_minor <= 0n) warnings.push("CPA trần không dương: không dùng kế hoạch này làm căn cứ tăng ngân sách");
    return sendOk(reply, {
      decomposition: serializeDecomposition(d),
      steps: steps(a, d),
      feasibility: d.feasibility,
      targets: metricTargets(a, d),
      scenarios,
      variation,
      observed: { period: { start: refStart, end: refEnd }, cost_per_qualified_lead_minor: ref.cpql, aov_minor: ref.aov, close_rate: ref.close_rate, contribution_margin: ref.margin, raw_leads: ref.leads.raw, qualified_leads: ref.leads.qualified },
      warnings,
      mutated: false,
      note_vi: "Ước tính theo giả định; chưa phải kết quả thực tế."
    }, await ctx.meta());
  });

  // Tạo bản nháp (lưu được cả khi không khả thi; không kích hoạt)
  app.post("/api/v1/goal-plans", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.manage");
    return withIdempotency(req, reply, "POST /goal-plans", async () => {
      const b = zCreatePlan.parse(req.body ?? {});
      const metrics = b.metrics ?? DEFAULT_METRICS;
      checkMetricInputs(metrics);
      const scopeBrand = b.scope_brand_id ?? null;
      await assertPlanScope(ctx, { scope_brand_id: scopeBrand }, true);
      const stored = storedAssumptions(b.assumptions);
      const a = toDomainAssumptions(stored)!;
      const errs = validateAssumptions(a);
      if (Object.keys(errs).length) throw new DomainError("VALIDATION_FAILED", "Giả định chưa hợp lệ", { fieldErrors: Object.fromEntries(Object.entries(errs).map(([k, v]) => [`assumptions.${k}`, v])) });
      const d = decomposeGoal(a);
      const range = monthRange(b.period);
      const id = newId("gp");
      const name = b.name ?? `Kế hoạch tháng ${Number(b.period.slice(5))}/${b.period.slice(0, 4)}`;
      const result = await ctx.tx(async (q) => {
        if (scopeBrand) {
          const br = (await q.query("SELECT id FROM brands WHERE id = $1", [scopeBrand])).rows[0];
          if (!br) throw new DomainError("VALIDATION_FAILED", "Thương hiệu không tồn tại", { fieldErrors: { scope_brand_id: "Thương hiệu không tồn tại" } });
        }
        await checkSources(q, metrics);
        const maxV = (await q.query<{ v: number | null }>("SELECT max(plan_version) AS v FROM goal_plans WHERE coalesce(scope_brand_id,'*') = coalesce($1::text,'*') AND period_start <= $3 AND period_end >= $2", [scopeBrand, range.start, range.end])).rows[0]?.v ?? 0;
        const planVersion = Number(maxV ?? 0) + 1;
        const pRow = { id, period_start: range.start, period_end: range.end, assumptions: stored, scope_brand_id: scopeBrand };
        await q.query(
          `INSERT INTO goal_plans (id, tenant_id, name, scope_brand_id, period_start, period_end, state, plan_version, owner_id, assumptions, decomposition, feasibility, natural_input, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13,$13)`,
          [id, ctx.tenant.id, name, scopeBrand, range.start, range.end, planVersion, ctx.user.id, JSON.stringify(stored), JSON.stringify(serializeDecomposition(d)), JSON.stringify({ feasible: d.feasibility.feasible, issues: d.feasibility.issues }), b.natural_input ?? null, ctx.nowIso()]
        );
        const skipped = await writeMetrics(q, ctx, id, metrics, a, d);
        const rows = await loadMetrics(q, id);
        const reasons = await activationReasons(q, pRow, rows, d, false);
        await q.query("UPDATE goal_plans SET feasibility = $2 WHERE id = $1", [id, JSON.stringify({ feasible: d.feasibility.feasible, issues: d.feasibility.issues, activation_reasons: reasons.filter((r) => r !== "Phiên bản chưa được duyệt") })]);
        await audit(q, ctx, { action: "goal_plan.created", object_type: "goal_plan", object_id: id, summary: `Tạo bản nháp ${name} (phiên bản ${planVersion})${d.feasibility.feasible ? "" : ", chưa khả thi"}`, after_hash: hashPayload(stored) });
        return { planVersion, skipped, reasons };
      });
      return {
        status: 201,
        body: {
          data: { id, state: "draft", plan_version: result.planVersion, feasibility: d.feasibility, decomposition: serializeDecomposition(d), activation_reasons: result.reasons.filter((r) => r !== "Phiên bản chưa được duyệt"), skipped_metrics: result.skipped, activated: false },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });

  // Sửa: plan active → tạo phiên bản nháp mới; draft/validated/approved → sửa tại chỗ, quay về nháp, duyệt cũ mất hiệu lực
  app.patch("/api/v1/goal-plans/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `PATCH /goal-plans/${id}`, async () => {
      const b = zPatchPlan.parse(req.body ?? {});
      const pre = await loadPlan(ctx, id);
      await assertPlanScope(ctx, pre, true);
      const stored = storedAssumptions(b.assumptions);
      const a = toDomainAssumptions(stored)!;
      const errs = validateAssumptions(a);
      if (Object.keys(errs).length) throw new DomainError("VALIDATION_FAILED", "Giả định chưa hợp lệ", { fieldErrors: Object.fromEntries(Object.entries(errs).map(([k, v]) => [`assumptions.${k}`, v])) });
      if (b.metrics) checkMetricInputs(b.metrics);
      const d = decomposeGoal(a);
      const r = await ctx.tx(async (q) => {
        const p = (await q.query<any>("SELECT * FROM goal_plans WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!p) throw new DomainError("NOT_FOUND");
        if (p.version !== b.version) throw new DomainError("CONFLICT");
        const oldMetrics = await loadMetrics(q, id);
        const metrics: MetricInput[] = b.metrics ?? oldMetrics.map((m) => ({ metric_key: m.metric_key as GoalMetricKey, basis: m.basis, source_id: m.source_id, priority: m.priority, tolerance: Number(m.tolerance) }));
        checkMetricInputs(metrics);
        await checkSources(q, metrics);
        if (["closed", "superseded"].includes(p.state)) throw new DomainError("CONFLICT", "Kế hoạch đã đóng hoặc đã bị thay thế, không sửa được");
        if (p.state === "active") {
          const newPlanId = newId("gp");
          const maxV = (await q.query<{ v: number | null }>("SELECT max(plan_version) AS v FROM goal_plans WHERE coalesce(scope_brand_id,'*') = coalesce($1::text,'*') AND period_start <= $3 AND period_end >= $2", [p.scope_brand_id, ymd(p.period_start), ymd(p.period_end)])).rows[0]?.v ?? p.plan_version;
          const planVersion = Number(maxV) + 1;
          await q.query(
            `INSERT INTO goal_plans (id, tenant_id, name, scope_brand_id, period_start, period_end, state, plan_version, owner_id, assumptions, decomposition, feasibility, natural_input, supersedes_id, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13,$14,$14)`,
            [newPlanId, ctx.tenant.id, b.name ?? p.name, p.scope_brand_id, ymd(p.period_start), ymd(p.period_end), planVersion, ctx.user.id, JSON.stringify(stored), JSON.stringify(serializeDecomposition(d)), JSON.stringify({ feasible: d.feasibility.feasible, issues: d.feasibility.issues }), b.natural_input ?? p.natural_input, p.id, ctx.nowIso()]
          );
          await writeMetrics(q, ctx, newPlanId, metrics, a, d);
          await audit(q, ctx, { action: "goal_plan.version_created", object_type: "goal_plan", object_id: newPlanId, summary: `Tạo phiên bản nháp ${planVersion} thay cho kế hoạch đang áp dụng ${p.id}${b.reason ? ` (${b.reason})` : ""}. Kế hoạch cũ vẫn áp dụng tới khi phiên bản mới được duyệt và kích hoạt.`, before_hash: hashPayload(p.assumptions), after_hash: hashPayload(stored) });
          return { status: 201, data: { id: newPlanId, supersedes_id: p.id, state: "draft", plan_version: planVersion, created_new_version: true, approvals_revoked: 0 } };
        }
        await q.query("UPDATE goal_plans SET name = $2, assumptions = $3, decomposition = $4, feasibility = $5, natural_input = $6, state = 'draft', approved_by = NULL, approved_version = NULL, updated_at = $7, version = version + 1 WHERE id = $1", [
          id, b.name ?? p.name, JSON.stringify(stored), JSON.stringify(serializeDecomposition(d)), JSON.stringify({ feasible: d.feasibility.feasible, issues: d.feasibility.issues }), b.natural_input ?? p.natural_input, ctx.nowIso()
        ]);
        await writeMetrics(q, ctx, id, metrics, a, d);
        const revoked = await q.query("UPDATE approvals SET revoked = true WHERE proposal_type = 'goal_plan' AND proposal_id = $1 AND decision = 'approve' AND revoked = false RETURNING id", [id]);
        await audit(q, ctx, { action: "goal_plan.edited", object_type: "goal_plan", object_id: id, summary: `Sửa giả định/KPI, quay về nháp${revoked.rows.length ? `; ${revoked.rows.length} phê duyệt cũ mất hiệu lực` : ""}${b.reason ? ` (${b.reason})` : ""}`, before_hash: hashPayload(p.assumptions), after_hash: hashPayload(stored) });
        return { status: 200, data: { id, state: "draft", plan_version: p.plan_version, created_new_version: false, approvals_revoked: revoked.rows.length } };
      });
      return { status: r.status, body: { data: r.data, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Kiểm tra khả thi: decomposeGoal + canActivateGoalPlan, lưu kết quả; hợp lệ thì chuyển validated
  app.post("/api/v1/goal-plans/:id/validate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /goal-plans/${id}/validate`, async () => {
      const b = z.object({ version: z.number().int().optional() }).parse(req.body ?? {});
      const pre = await loadPlan(ctx, id);
      await assertPlanScope(ctx, pre, true);
      const out = await ctx.tx(async (q) => {
        const p = (await q.query<any>("SELECT * FROM goal_plans WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!p) throw new DomainError("NOT_FOUND");
        if (b.version !== undefined && b.version !== p.version) throw new DomainError("CONFLICT");
        if (!["draft", "validated"].includes(p.state)) throw new DomainError("CONFLICT", p.state === "active" ? "Kế hoạch đang áp dụng chỉ đổi qua phiên bản mới được duyệt" : `Kế hoạch ở trạng thái ${GOAL_STATE_LABEL[p.state as GoalPlanState]}, không kiểm tra lại được`);
        const a = toDomainAssumptions(p.assumptions);
        const errs = a ? validateAssumptions(a) : { assumptions: "Giả định hỏng" };
        if (!a || Object.keys(errs).length) throw new DomainError("VALIDATION_FAILED", "Giả định chưa hợp lệ", { fieldErrors: errs });
        const d = decomposeGoal(a);
        const metrics = await loadMetrics(q, id);
        const reasons = (await activationReasons(q, p, metrics, d, false)).filter((r) => r !== "Phiên bản chưa được duyệt");
        const ok = d.feasibility.feasible && reasons.length === 0;
        const state = ok ? "validated" : "draft";
        const feasibility = { feasible: d.feasibility.feasible, issues: d.feasibility.issues, activation_reasons: reasons, validated_at: ctx.nowIso(), validated_by: ctx.user.id, passed: ok };
        await q.query("UPDATE goal_plans SET decomposition = $2, feasibility = $3, state = $4, updated_at = $5, version = version + 1 WHERE id = $1", [id, JSON.stringify(serializeDecomposition(d)), JSON.stringify(feasibility), state, ctx.nowIso()]);
        await audit(q, ctx, { action: "goal_plan.validated", object_type: "goal_plan", object_id: id, summary: ok ? "Kiểm tra khả thi đạt, chuyển sang đã kiểm tra" : `Kiểm tra khả thi chưa đạt: ${[...d.feasibility.issues.filter((i) => i.severity === "error").map((i) => i.message_vi), ...reasons].join("; ")}` });
        return { id, state, passed: ok, feasibility, decomposition: serializeDecomposition(d) };
      });
      return { status: 200, body: { data: out, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/goal-plans/:id/approve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.approve");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /goal-plans/${id}/approve`, async () => {
      const b = z.object({ version: z.number().int().optional(), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const pre = await loadPlan(ctx, id);
      await assertPlanScope(ctx, pre, true);
      const out = await ctx.tx(async (q) => {
        const p = (await q.query<any>("SELECT * FROM goal_plans WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!p) throw new DomainError("NOT_FOUND");
        if (b.version !== undefined && b.version !== p.version) throw new DomainError("CONFLICT");
        if (p.state !== "validated") throw new DomainError("CONFLICT", p.state === "draft" ? "Cần kiểm tra khả thi đạt trước khi duyệt" : `Kế hoạch ở trạng thái ${GOAL_STATE_LABEL[p.state as GoalPlanState]}, không duyệt được`);
        if (ctx.tenant.four_eyes && p.owner_id === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Chính sách bốn mắt: người lập kế hoạch không được tự duyệt");
        const metrics = await loadMetrics(q, id);
        const hash = planHash(p, metrics);
        const approvalId = newId("apv");
        const expires = `${addDays(ymd(p.period_end)!, 1)}T00:00:00Z`;
        const ins = await q.query("INSERT INTO approvals (id, tenant_id, proposal_type, proposal_id, payload_hash, actor_id, decision, reason, expires_at, revoked, created_at) VALUES ($1,$2,'goal_plan',$3,$4,$5,'approve',$6,$7,false,$8) ON CONFLICT DO NOTHING RETURNING id", [approvalId, ctx.tenant.id, id, hash, ctx.user.id, b.reason ?? null, expires, ctx.nowIso()]);
        if (!ins.rows.length) throw new DomainError("CONFLICT", "Phiên bản này đã được duyệt");
        await q.query("UPDATE goal_plans SET state = 'approved', approved_by = $2, approved_version = plan_version, updated_at = $3, version = version + 1 WHERE id = $1", [id, ctx.user.id, ctx.nowIso()]);
        await audit(q, ctx, { action: "goal_plan.approved", object_type: "goal_plan", object_id: id, summary: `Duyệt phiên bản ${p.plan_version} (payload ${hash.slice(0, 12)})${b.reason ? `: ${b.reason}` : ""}`, after_hash: hash });
        return { id, state: "approved", approval_id: approvalId, payload_hash: hash };
      });
      return { status: 200, body: { data: out, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Kích hoạt: chỉ khi approved và đủ điều kiện; plan active cùng phạm vi/kỳ chuyển superseded; ghi effective_from
  app.post("/api/v1/goal-plans/:id/activate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.approve");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /goal-plans/${id}/activate`, async () => {
      const b = z.object({ version: z.number().int().optional() }).parse(req.body ?? {});
      const pre = await loadPlan(ctx, id);
      await assertPlanScope(ctx, pre, true);
      const out = await ctx.tx(async (q) => {
        const p = (await q.query<any>("SELECT * FROM goal_plans WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!p) throw new DomainError("NOT_FOUND");
        if (b.version !== undefined && b.version !== p.version) throw new DomainError("CONFLICT");
        const a = toDomainAssumptions(p.assumptions);
        const d = a && !Object.keys(validateAssumptions(a)).length ? decomposeGoal(a) : null;
        const metrics = await loadMetrics(q, id);
        if (p.state !== "approved") {
          const reasons = d ? await activationReasons(q, p, metrics, d, false) : ["Giả định chưa hợp lệ"];
          throw new DomainError("VALIDATION_FAILED", `Chưa kích hoạt được: ${p.state === "active" ? "kế hoạch đã đang áp dụng" : reasons.join("; ")}`, { details: { reasons, state: p.state } });
        }
        if (!d) throw new DomainError("VALIDATION_FAILED", "Giả định chưa hợp lệ");
        const apv = (await q.query<any>("SELECT payload_hash, expires_at FROM approvals WHERE proposal_type = 'goal_plan' AND proposal_id = $1 AND decision = 'approve' AND revoked = false ORDER BY created_at DESC LIMIT 1", [id])).rows[0];
        if (!apv || apv.payload_hash !== planHash(p, metrics)) throw new DomainError("APPROVAL_INVALID", "Nội dung kế hoạch đổi sau khi duyệt, cần duyệt lại");
        const reasons = await activationReasons(q, p, metrics, d, true);
        if (reasons.length) throw new DomainError("VALIDATION_FAILED", `Chưa kích hoạt được: ${reasons.join("; ")}`, { details: { reasons } });
        const now = ctx.nowIso();
        const sup = await q.query<{ id: string }>(
          "UPDATE goal_plans SET state = 'superseded', updated_at = $5, version = version + 1 WHERE state = 'active' AND id <> $1 AND coalesce(scope_brand_id,'*') = coalesce($2::text,'*') AND period_start <= $4 AND period_end >= $3 RETURNING id",
          [id, p.scope_brand_id, ymd(p.period_start), ymd(p.period_end), now]
        );
        await q.query("UPDATE goal_plans SET state = 'active', effective_from = $2, updated_at = $2, version = version + 1 WHERE id = $1", [id, now]);
        for (const s of sup.rows) await audit(q, ctx, { action: "goal_plan.superseded", object_type: "goal_plan", object_id: s.id, summary: `Bị thay thế bởi ${id} từ ${now}` });
        await audit(q, ctx, { action: "goal_plan.activated", object_type: "goal_plan", object_id: id, summary: `Kích hoạt phiên bản ${p.plan_version}, hiệu lực từ ${now}${sup.rows.length ? `; thay thế ${sup.rows.map((s) => s.id).join(", ")}` : ""}`, after_hash: apv.payload_hash });
        await outbox(q, ctx, "goal_plan.activated", id, { id, superseded: sup.rows.map((s) => s.id), effective_from: now });
        return { id, state: "active", effective_from: now, superseded_ids: sup.rows.map((s) => s.id) };
      });
      return { status: 200, body: { data: out, meta: await ctx.meta() } };
    }, { required: true });
  });
}
