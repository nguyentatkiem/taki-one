/**
 * Rule DSL có kiểu (đặc tả mục 14, S14). Chỉ operator và action trong allowlist,
 * không chạy JavaScript do người dùng nhập. Rule mới mặc định shadow.
 */
import type { ActionKind, RuleMode } from "@taki/contracts";

export const RULE_OPERATORS = ["gt", "gte", "lt", "lte", "eq", "between"] as const;
export type RuleOperator = (typeof RULE_OPERATORS)[number];
export const OPERATOR_LABEL: Record<RuleOperator, string> = { gt: ">", gte: "≥", lt: "<", lte: "≤", eq: "=", between: "trong khoảng" };

export const RULE_METRICS = {
  cost_per_qualified_lead: { unit: "money", label: "Chi phí lead đạt" },
  cost_per_new_customer: { unit: "money", label: "Chi phí khách mới" },
  spend: { unit: "money", label: "Chi tiêu" },
  ctr_link: { unit: "ratio", label: "CTR liên kết" },
  qualified_leads: { unit: "count", label: "Lead đạt" },
  roas_platform: { unit: "multiple", label: "ROAS nền tảng" },
  frequency: { unit: "multiple", label: "Tần suất" }
} as const;
export type RuleMetric = keyof typeof RULE_METRICS;

export interface MetricCondition {
  type: "metric";
  metric: RuleMetric;
  op: RuleOperator;
  value: number | string; // money dạng chuỗi minor units
  value2?: number | string;
  currency?: string;
  window_days: number;
}
export interface FreshnessCondition { type: "data_fresh"; max_age_hours: number }
export interface MinObservationsCondition { type: "min_observations"; metric: "qualified_leads" | "link_clicks" | "new_customers"; min: number }
export interface MaturityCondition { type: "conversion_mature"; min_age_days: number }
export interface CapacityCondition { type: "capacity_available"; min_ratio: number }
export interface ExperimentLockCondition { type: "not_experiment_locked" }
export type RuleCondition = MetricCondition | FreshnessCondition | MinObservationsCondition | MaturityCondition | CapacityCondition | ExperimentLockCondition;

export interface RuleAction {
  kind: Extract<ActionKind, "UPDATE_DAILY_BUDGET" | "PAUSE_ENTITY" | "SCALE_CREATIVE">;
  change_pct?: number; // tăng/giảm % ngân sách, cấu hình chứ không hardcode
}

export interface RuleDefinition {
  conditions: RuleCondition[]; // AND
  action: RuleAction;
  cooldown_hours: number;
  currency: string;
}

export interface RuleContext {
  metrics: Partial<Record<RuleMetric | "link_clicks" | "new_customers", number | string | null>>;
  metric_currency: string;
  data_age_hours: number | null;
  conversion_age_days: number;
  capacity_ratio: number | null;
  experiment_locked: boolean;
}

export function validateRule(def: RuleDefinition): string[] {
  const errs: string[] = [];
  if (!def.conditions.length) errs.push("Quy tắc cần ít nhất một điều kiện");
  if (!(def.cooldown_hours > 0)) errs.push("Thời gian chờ phải dương");
  for (const c of def.conditions) {
    if (c.type === "metric") {
      if (!(c.metric in RULE_METRICS)) errs.push(`Chỉ số không hỗ trợ: ${String(c.metric)}`);
      if (!(RULE_OPERATORS as readonly string[]).includes(c.op)) errs.push(`Toán tử không hỗ trợ: ${String(c.op)}`);
      const unit = RULE_METRICS[c.metric]?.unit;
      if (unit === "money") {
        if (typeof c.value !== "string" || !/^\d+$/.test(c.value)) errs.push(`${RULE_METRICS[c.metric].label}: giá trị tiền phải là số nguyên minor units`);
        if (!c.currency) errs.push(`${RULE_METRICS[c.metric].label}: thiếu tiền tệ`);
        else if (c.currency !== def.currency) errs.push("Không so sánh tiền khác loại tiền tệ");
      } else if (typeof c.value !== "number") errs.push(`${RULE_METRICS[c.metric]?.label ?? c.metric}: giá trị phải là số`);
      if (c.op === "between" && c.value2 === undefined) errs.push("Toán tử trong khoảng cần hai giá trị");
      if (!(c.window_days >= 1 && c.window_days <= 90)) errs.push("Cửa sổ dữ liệu từ 1 đến 90 ngày");
    }
  }
  if (!["UPDATE_DAILY_BUDGET", "PAUSE_ENTITY", "SCALE_CREATIVE"].includes(def.action.kind)) errs.push("Hành động không thuộc allowlist");
  if (def.action.kind === "UPDATE_DAILY_BUDGET" && (def.action.change_pct === undefined || def.action.change_pct === 0 || Math.abs(def.action.change_pct) > 1)) {
    errs.push("Mức thay đổi ngân sách phải khác 0 và trong ±100%, là cấu hình của chính sách");
  }
  return errs;
}

function cmp(op: RuleOperator, a: number, b: number, b2?: number): boolean {
  switch (op) {
    case "gt": return a > b;
    case "gte": return a >= b;
    case "lt": return a < b;
    case "lte": return a <= b;
    case "eq": return a === b;
    case "between": return b2 !== undefined && a >= b && a <= b2;
  }
}

export type RuleOutcome =
  | { result: "would_act"; reasons: string[] }
  | { result: "not_triggered"; reasons: string[] }
  | { result: "blocked"; reasons: string[] };

/**
 * Đánh giá rule. Data gate (freshness, maturity, min obs, experiment lock) thất bại → blocked,
 * kể cả khi điều kiện metric đúng. Null không bao giờ được thay bằng 0.
 */
export function evaluateRule(def: RuleDefinition, ctx: RuleContext): RuleOutcome {
  const blocked: string[] = [];
  const failed: string[] = [];
  const passed: string[] = [];
  for (const c of def.conditions) {
    switch (c.type) {
      case "data_fresh":
        if (ctx.data_age_hours === null || ctx.data_age_hours > c.max_age_hours) blocked.push(`Dữ liệu cũ hơn ${c.max_age_hours} giờ`);
        break;
      case "conversion_mature":
        if (ctx.conversion_age_days < c.min_age_days) blocked.push(`Chuyển đổi chưa đủ trưởng thành (${c.min_age_days} ngày)`);
        break;
      case "min_observations": {
        const v = ctx.metrics[c.metric];
        if (v === null || v === undefined || Number(v) < c.min) blocked.push(`Chưa đủ ${c.min} quan sát ${c.metric}`);
        break;
      }
      case "capacity_available":
        if (ctx.capacity_ratio === null || ctx.capacity_ratio < c.min_ratio) blocked.push("Năng lực phục vụ không đủ");
        break;
      case "not_experiment_locked":
        if (ctx.experiment_locked) blocked.push("Đối tượng đang bị khoá bởi thử nghiệm");
        break;
      case "metric": {
        const raw = ctx.metrics[c.metric];
        if (raw === null || raw === undefined) {
          blocked.push(`${RULE_METRICS[c.metric].label} chưa xác định (N/A)`);
          break;
        }
        if (RULE_METRICS[c.metric].unit === "money" && c.currency !== ctx.metric_currency) {
          blocked.push("Tiền tệ số liệu khác tiền tệ quy tắc");
          break;
        }
        const a = Number(raw);
        const ok = cmp(c.op, a, Number(c.value), c.value2 === undefined ? undefined : Number(c.value2));
        (ok ? passed : failed).push(`${RULE_METRICS[c.metric].label} ${OPERATOR_LABEL[c.op]} ${c.value}`);
        break;
      }
    }
  }
  if (blocked.length) return { result: "blocked", reasons: blocked };
  if (failed.length) return { result: "not_triggered", reasons: failed };
  return { result: "would_act", reasons: passed };
}

/** Shadow: ghi would-act nhưng không mutate. Chỉ active/canary mới được tạo action plan. */
export function ruleMayMutate(mode: RuleMode): boolean {
  return mode === "active" || mode === "canary";
}

/** Một target chỉ có một controller ngân sách tại một thời điểm. */
export function findControllerConflicts(rules: { id: string; mode: RuleMode; targets: string[]; action: RuleAction }[], nativeOwners: { target_id: string; owner: string }[] = []): { target_id: string; controllers: string[] }[] {
  const owners = new Map<string, Set<string>>();
  for (const r of rules) {
    if (r.mode === "disabled") continue;
    if (r.action.kind !== "UPDATE_DAILY_BUDGET" && r.action.kind !== "SCALE_CREATIVE") continue;
    for (const t of r.targets) {
      if (!owners.has(t)) owners.set(t, new Set());
      owners.get(t)!.add(`rule:${r.id}`);
    }
  }
  for (const n of nativeOwners) {
    if (!owners.has(n.target_id)) owners.set(n.target_id, new Set());
    owners.get(n.target_id)!.add(`native:${n.owner}`);
  }
  return [...owners.entries()].filter(([, s]) => s.size > 1).map(([target_id, s]) => ({ target_id, controllers: [...s] }));
}
