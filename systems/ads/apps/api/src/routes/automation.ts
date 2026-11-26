/**
 * S14 Quy tắc tự động (UI_14) và S27 Thiết lập quyền tự động của AI (UI_27).
 *
 * Quy tắc: DSL có kiểu, chỉ chỉ số/toán tử/hành động trong allowlist (không chạy script). Quy tắc mới luôn ở shadow.
 * Chạy thử (simulate) dựng RuleContext từ dữ liệu thật trong tenant, ghi rule_runs mode shadow, không tạo lệnh.
 * Chạy thật (run) chỉ cho canary/active, không khi đang dừng khẩn cấp; would_act đi qua createActionPlan (actor rule)
 * với idempotency rule:<id>:<target>:<ngày>; data gate thất bại → blocked, không gửi mutation.
 * Một target chỉ có một controller ngân sách (rule hoặc native) tại một thời điểm.
 *
 * Chính sách: allowed actions là tập con capability trên mọi tài khoản trong phạm vi, phạm vi không vượt quyền người tạo,
 * giới hạn có đơn vị, agent không tự sửa trần/quyền; bản mới là shadow với policy_version mới, cần duyệt (four-eyes) để active.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ACTION_CAPABILITY, ACTION_KINDS, ACTION_KIND_LABEL, AUTONOMY_LABEL, CAPABILITY_LABEL, DomainError, zCurrency, zMinor,
  type ActionKind, type AutonomyLevel, type CapabilityKey, type CapabilityState, type Permission, type RuleMode
} from "@taki/contracts";
import {
  AGENT_FORBIDDEN_POLICY_FIELDS, OPERATOR_LABEL, RULE_METRICS, RULE_OPERATORS, evaluatePolicy, evaluateRule, findControllerConflicts, formatMoneyFull,
  localDate, localHour, newId, ruleMayMutate, validatePolicyChange, validateRule,
  type AutonomyPolicy, type RuleCondition, type RuleContext, type RuleDefinition, type RuleMetric, type RuleOperator
} from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { createActionPlan } from "@taki/runtime";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, pageOf, sendOk } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";

// ---------------------------------------------------------------------------
// Hằng số và nhãn
// ---------------------------------------------------------------------------

export const RULE_ACTION_KINDS = ["UPDATE_DAILY_BUDGET", "PAUSE_ENTITY", "SCALE_CREATIVE"] as const;
const BUDGET_KINDS = new Set<string>(["UPDATE_DAILY_BUDGET", "SCALE_CREATIVE"]);
const LEAD_METRICS = new Set<string>(["cost_per_qualified_lead", "qualified_leads", "cost_per_new_customer", "new_customers"]);

export const RULE_MODE_LABEL: Record<RuleMode, string> = {
  shadow: "Chạy bóng",
  canary: "Canary (1 đối tượng/lần)",
  active: "Tự động",
  disabled: "Đã tắt",
  blocked: "Bị chặn"
};
const RUN_RESULT_LABEL: Record<string, string> = { would_act: "Sẽ thực hiện", not_triggered: "Không kích hoạt", blocked: "Bị chặn", acted: "Đã tạo lệnh" };
const GATE_LABEL: Record<string, string> = {
  data_fresh: "Dữ liệu đủ mới",
  min_observations: "Đủ số quan sát tối thiểu",
  conversion_mature: "Chuyển đổi đủ trưởng thành",
  capacity_available: "Còn năng lực phục vụ",
  not_experiment_locked: "Không bị khoá bởi thử nghiệm"
};
const OBS_LABEL: Record<string, string> = { qualified_leads: "Lead đạt", link_clicks: "Lượt nhấp liên kết", new_customers: "Khách mới" };
export const POLICY_STATE_LABEL: Record<string, string> = { draft: "Nháp", shadow: "Chạy bóng", awaiting_approval: "Chờ duyệt", active: "Đang áp dụng", retired: "Đã thay thế" };
const LEVEL_DESCRIPTION: Record<AutonomyLevel, string> = {
  observation: "Chỉ đọc số liệu và cảnh báo, không đề xuất hay thực thi.",
  recommend: "Lập đề xuất, mọi thay đổi chờ người duyệt.",
  bounded: "Tự thực thi trong hành động, phạm vi và hạn mức đã duyệt.",
  portfolio: "Điều phối ngân sách giữa các kênh trong hạn mức đã duyệt."
};

/** Hành động ở từng cấp: none = không dùng, suggest = chỉ đề xuất (cần duyệt), auto = tự động trong hạn mức. */
export function levelMode(level: AutonomyLevel, action: ActionKind): "none" | "suggest" | "auto" {
  if (level === "observation") return "none";
  if (level === "recommend") return "suggest";
  if (action === "CREATE_CAMPAIGN") return "none";
  if (action === "REALLOCATE_BUDGET") return level === "portfolio" ? "auto" : "none";
  return "auto";
}

function requireAny(ctx: Ctx, ...perms: Permission[]) {
  if (!perms.some((p) => ctx.has(p))) throw new DomainError("TENANT_FORBIDDEN", "Bạn không có quyền thực hiện thao tác này", { details: { missing_permission: perms.join(" | ") } });
}

function addDaysYmd(ymd: string, d: number): string {
  const t = new Date(`${ymd}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + d);
  return t.toISOString().slice(0, 10);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

// ---------------------------------------------------------------------------
// Chính sách
// ---------------------------------------------------------------------------

export interface PolicyLimits {
  max_daily_budget_minor: string;
  max_delta_pct: number;
  max_cumulative_delta_pct: number;
  cooldown_hours: number;
  quiet_hours: { start: number; end: number } | null;
  requires_approval: boolean;
  currency: string;
}

export interface PolicyRow {
  id: string;
  name: string;
  policy_version: number;
  autonomy: AutonomyLevel;
  scope: { account_ids?: string[] };
  allowed_actions: ActionKind[];
  limits: PolicyLimits;
  state: string;
  created_by: string | null;
  approved_by: string | null;
  approved_at: unknown;
  created_at: unknown;
  updated_at: unknown;
  version: number;
}

export function toAutonomyPolicy(p: PolicyRow): AutonomyPolicy {
  return {
    version: p.policy_version,
    autonomy: p.autonomy,
    allowed_actions: p.allowed_actions,
    account_scope: p.scope?.account_ids ?? [],
    max_daily_budget_minor: BigInt(String(p.limits.max_daily_budget_minor)),
    max_delta_pct: Number(p.limits.max_delta_pct),
    max_cumulative_delta_pct: Number(p.limits.max_cumulative_delta_pct),
    cooldown_hours: Number(p.limits.cooldown_hours),
    quiet_hours: p.limits.quiet_hours ?? null,
    requires_approval: Boolean(p.limits.requires_approval),
    currency: String(p.limits.currency ?? "VND")
  };
}

export async function loadActivePolicy(ctx: Ctx): Promise<PolicyRow | null> {
  return ((await ctx.q<PolicyRow>("SELECT * FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1"))[0] as PolicyRow | undefined) ?? null;
}

export function policySummary(p: PolicyRow | null) {
  if (!p) return null;
  return {
    id: p.id,
    name: p.name,
    policy_version: p.policy_version,
    autonomy: p.autonomy,
    autonomy_label: AUTONOMY_LABEL[p.autonomy],
    allowed_actions: p.allowed_actions,
    account_ids: p.scope?.account_ids ?? [],
    limits: { ...p.limits, max_daily_budget_minor: String(p.limits.max_daily_budget_minor) },
    state: p.state
  };
}

type CapMap = Map<string, { caps: Record<string, { state: CapabilityState; reason: string }>; expired: boolean; checked_at: string | null }>;

/** Capability mới nhất mỗi tài khoản. Snapshot hết hạn → mọi capability là unknown (không đoán). */
export async function loadCapabilities(ctx: Ctx): Promise<CapMap> {
  const rows = await ctx.q<{ account_id: string; capabilities: Record<string, { state: CapabilityState; reason: string }>; checked_at: Date; expires_at: Date }>(
    "SELECT DISTINCT ON (account_id) account_id, capabilities, checked_at, expires_at FROM capability_snapshots ORDER BY account_id, checked_at DESC"
  );
  const now = ctx.now().getTime();
  const out: CapMap = new Map();
  for (const r of rows) {
    const expired = new Date(r.expires_at).getTime() <= now;
    const caps: Record<string, { state: CapabilityState; reason: string }> = {};
    for (const [k, v] of Object.entries(r.capabilities ?? {})) caps[k] = expired ? { state: "unknown", reason: `Snapshot capability hết hạn (${v.state}: ${v.reason}), cần kiểm tra lại quyền` } : v;
    out.set(r.account_id, { caps, expired, checked_at: iso(r.checked_at) });
  }
  return out;
}

function capabilityStates(caps: CapMap, accountIds: string[]): Record<string, Partial<Record<CapabilityKey, CapabilityState>>> {
  const out: Record<string, Partial<Record<CapabilityKey, CapabilityState>>> = {};
  for (const a of accountIds) {
    const c = caps.get(a);
    out[a] = {};
    if (!c) continue;
    for (const [k, v] of Object.entries(c.caps)) out[a][k as CapabilityKey] = v.state;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rule DSL: định nghĩa, mô tả, đánh giá trên dữ liệu thật
// ---------------------------------------------------------------------------

export interface RuleRow {
  id: string;
  name: string;
  policy_id: string | null;
  condition_dsl: { conditions: RuleCondition[]; currency?: string };
  action_template: { kind: (typeof RULE_ACTION_KINDS)[number]; change_pct?: number; max_delta_pct?: number; max_daily_budget_minor?: string };
  targets: string[];
  cooldown_hours: number;
  mode: RuleMode;
  blocked_reason: string | null;
  last_evaluated_at: unknown;
  created_by: string | null;
  created_at: unknown;
  updated_at: unknown;
  version: number;
}

export function ruleDefinition(r: Pick<RuleRow, "condition_dsl" | "action_template" | "cooldown_hours">): RuleDefinition {
  return {
    conditions: r.condition_dsl?.conditions ?? [],
    action: { kind: r.action_template.kind, change_pct: r.action_template.change_pct },
    cooldown_hours: r.cooldown_hours,
    currency: r.condition_dsl?.currency ?? "VND"
  };
}

function fmtMetricValue(metric: RuleMetric, v: number | string | undefined, currency?: string): string {
  if (v === undefined || v === null) return "N/A";
  const unit = RULE_METRICS[metric].unit;
  if (unit === "money") return formatMoneyFull(String(v), currency ?? "VND");
  if (unit === "ratio") return `${(Number(v) * 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}%`;
  return Number(v).toLocaleString("vi-VN", { maximumFractionDigits: 2 });
}

export function describeCondition(c: RuleCondition): string {
  switch (c.type) {
    case "metric": {
      const m = RULE_METRICS[c.metric];
      const v = fmtMetricValue(c.metric, c.value, c.currency);
      const v2 = c.op === "between" ? ` và ${fmtMetricValue(c.metric, c.value2, c.currency)}` : "";
      return `${m?.label ?? c.metric} ${OPERATOR_LABEL[c.op] ?? c.op} ${v}${v2} trong ${c.window_days} ngày`;
    }
    case "data_fresh":
      return `Dữ liệu cập nhật trong ${c.max_age_hours} giờ`;
    case "min_observations":
      return `Tối thiểu ${c.min} ${OBS_LABEL[c.metric] ?? c.metric}`;
    case "conversion_mature":
      return `Chuyển đổi đã trưởng thành ít nhất ${c.min_age_days} ngày`;
    case "capacity_available":
      return `Năng lực phục vụ còn ít nhất ${Math.round(c.min_ratio * 100)}%`;
    case "not_experiment_locked":
      return "Đối tượng không bị khoá bởi thử nghiệm";
  }
}

export function describeAction(a: RuleRow["action_template"]): string {
  const label = ACTION_KIND_LABEL[a.kind as ActionKind] ?? a.kind;
  if (a.change_pct !== undefined && a.change_pct !== null && BUDGET_KINDS.has(a.kind)) {
    const pct = Number(a.change_pct);
    return `${label} ${pct > 0 ? "+" : ""}${(pct * 100).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%`;
  }
  return label;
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

interface TargetRow {
  id: string;
  name: string;
  entity_type: string;
  account_id: string;
  parent_id: string | null;
  daily_budget_minor: string | null;
  config_version: number;
  delivery_status: string;
  experiment_lock_id: string | null;
  automation_owner: string | null;
  product_id: string | null;
  connection_id: string;
  provider: string;
  account_name: string;
  write_enabled: boolean;
  connection_state: string;
}

async function loadTargets(ctx: Ctx, ids: string[]): Promise<Map<string, TargetRow>> {
  if (!ids.length) return new Map();
  const rows = await ctx.q<TargetRow>(
    `SELECT e.id, e.name, e.entity_type, e.account_id, e.parent_id, e.daily_budget_minor::text AS daily_budget_minor, e.config_version, e.delivery_status, e.experiment_lock_id,
            e.automation_owner, e.product_id, a.connection_id, a.provider, a.name AS account_name, a.write_enabled, a.connection_state
     FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = ANY($1)`,
    [ids]
  );
  return new Map(rows.map((r) => [r.id, r]));
}

export interface SourceInfo {
  id: string;
  name: string;
  status: string;
  watermark: string | null;
  age_hours: number | null;
  max_freshness_hours: number;
  stale: boolean;
}

export function needsLeadSources(def: RuleDefinition): boolean {
  return def.conditions.some((c) => (c.type === "metric" && LEAD_METRICS.has(c.metric)) || (c.type === "min_observations" && c.metric !== "link_clicks") || c.type === "conversion_mature");
}

/** Nguồn dữ liệu mà quyết định trên target phụ thuộc: mọi nguồn cùng kết nối của tài khoản, cộng CRM khi dùng lead/khách. */
export async function dependentSources(ctx: Ctx, connectionId: string, withCrm: boolean): Promise<(SourceInfo & { connector_type: string })[]> {
  const rows = await ctx.q<{ id: string; name: string; status: string; watermark: Date | null; quality_policy: Record<string, number>; connector_type: string }>(
    "SELECT id, name, status, watermark, quality_policy, connector_type FROM data_sources WHERE connection_id = $1 OR ($2::boolean AND connector_type = 'crm') ORDER BY id",
    [connectionId, withCrm]
  );
  const now = ctx.now().getTime();
  return rows.map((s) => {
    const age = s.watermark ? round1((now - new Date(s.watermark).getTime()) / 3_600_000) : null;
    const max = Number(s.quality_policy?.max_freshness_hours ?? 6);
    return { id: s.id, name: s.name, status: s.status, connector_type: s.connector_type, watermark: iso(s.watermark), age_hours: age, max_freshness_hours: max, stale: s.status !== "connected" || age === null || age > max };
  });
}

/** Số liệu trong cửa sổ [start, end] theo ngày địa phương. Thiếu dữ liệu → null (N/A), không thay bằng 0. */
async function windowMetrics(ctx: Ctx, t: TargetRow, start: string, end: string): Promise<Record<string, number | string | null>> {
  const facts = await ctx.q<{ metric_key: string; v: string; n: number }>(
    `SELECT metric_key, sum(value)::text AS v, count(*)::int AS n FROM metric_facts
     WHERE entity_id = $1 AND date BETWEEN $2::date AND $3::date AND dimensions_key = '' AND attribution = 'platform_default'
       AND metric_key IN ('spend','impressions','link_clicks','platform_conversion_value','reach')
     GROUP BY metric_key`,
    [t.id, start, end]
  );
  const f = new Map(facts.map((r) => [r.metric_key, r]));
  const spend = f.has("spend") ? minor(f.get("spend")!.v) : null;
  const impressions = f.has("impressions") ? Number(f.get("impressions")!.v) : null;
  const clicks = f.has("link_clicks") ? Number(f.get("link_clicks")!.v) : null;
  const value = f.has("platform_conversion_value") ? Number(f.get("platform_conversion_value")!.v) : null;
  const reach = f.has("reach") ? Number(f.get("reach")!.v) : null;
  let qualified: number | null = null;
  let newCustomers: number | null = null;
  if (t.entity_type === "campaign") {
    const tz = ctx.tenant.timezone;
    const q1 = await ctx.q<{ n: number }>(
      "SELECT count(*)::int AS n FROM leads WHERE campaign_entity_id = $1 AND status IN ('qualified','converted') AND qualified_at IS NOT NULL AND (qualified_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date",
      [t.id, start, end, tz]
    );
    qualified = q1[0]?.n ?? 0;
    const q2 = await ctx.q<{ n: string }>(
      `SELECT COALESCE(sum(aa.weight), 0)::text AS n FROM attribution_assignments aa JOIN orders o ON o.id = aa.order_id AND o.tenant_id = aa.tenant_id
       WHERE aa.campaign_entity_id = $1 AND o.is_new_customer AND o.net_minor > 0 AND (o.ordered_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date`,
      [t.id, start, end, tz]
    );
    newCustomers = Number(q2[0]?.n ?? 0);
  }
  const div = (a: number | null, b: number | null) => (a === null || b === null || b === 0 ? null : a / b);
  return {
    spend,
    impressions,
    link_clicks: clicks,
    qualified_leads: qualified,
    new_customers: newCustomers,
    cost_per_qualified_lead: spend !== null && qualified ? (BigInt(spend) / BigInt(qualified)).toString() : null,
    cost_per_new_customer: spend !== null && newCustomers ? String(Math.floor(Number(spend) / newCustomers)) : null,
    ctr_link: div(clicks, impressions),
    roas_platform: spend !== null ? div(value, Number(spend)) : null,
    frequency: div(impressions, reach)
  };
}

export interface ConditionDetail {
  type: string;
  label: string;
  kind: "metric" | "gate";
  passed: boolean | null;
  observed: string;
}

export interface TargetEvaluation {
  target_id: string;
  target_name: string | null;
  account_id: string | null;
  account_name: string | null;
  provider: string | null;
  result: "would_act" | "not_triggered" | "blocked";
  gate_blocked: boolean;
  reasons: string[];
  conditions: ConditionDetail[];
  context: {
    window: { start: string; end: string; days: number } | null;
    metrics: Record<string, number | string | null>;
    data_age_hours: number | null;
    conversion_age_days: number;
    capacity_ratio: number | null;
    experiment_lock_id: string | null;
    sources: SourceInfo[];
  };
  proposed: { op_kind: ActionKind; before: Record<string, unknown>; desired: Record<string, unknown>; expected_config_version: number } | null;
  policy_check: { policy_version: number | null; allowed: boolean; violations: { code: string; message_vi: string }[] } | null;
  depends_on_sources: string[];
}

/**
 * Dựng RuleContext cho một target từ dữ liệu thật: số liệu trong cửa sổ, độ mới nguồn, tuổi chuyển đổi trung bình
 * của cửa sổ (so với lần cập nhật chuyển đổi gần nhất), năng lực sản phẩm và khoá thử nghiệm (kể cả cấp cha).
 */
export async function evaluateRuleTarget(ctx: Ctx, rule: Pick<RuleRow, "id" | "condition_dsl" | "action_template" | "cooldown_hours">, targetId: string, policy: PolicyRow | null, targets?: Map<string, TargetRow>): Promise<TargetEvaluation> {
  const def = ruleDefinition(rule);
  const t = (targets ?? (await loadTargets(ctx, [targetId]))).get(targetId);
  const empty: TargetEvaluation = { target_id: targetId, target_name: null, account_id: null, account_name: null, provider: null, result: "blocked", gate_blocked: true, reasons: ["Không tìm thấy đối tượng trong doanh nghiệp"], conditions: [], context: { window: null, metrics: {}, data_age_hours: null, conversion_age_days: 0, capacity_ratio: null, experiment_lock_id: null, sources: [] }, proposed: null, policy_check: null, depends_on_sources: [] };
  if (!t) return empty;
  const now = ctx.now();
  const tz = ctx.tenant.timezone;
  const today = localDate(now, tz);

  // Cửa sổ số liệu theo từng điều kiện; quan sát tối thiểu dùng cửa sổ lớn nhất
  const metricConds = def.conditions.filter((c): c is Extract<RuleCondition, { type: "metric" }> => c.type === "metric");
  const maxWindow = Math.max(7, ...metricConds.map((c) => c.window_days));
  const byWindow = new Map<number, Record<string, number | string | null>>();
  const getWindow = async (w: number) => {
    if (!byWindow.has(w)) byWindow.set(w, await windowMetrics(ctx, t, addDaysYmd(today, -(w - 1)), today));
    return byWindow.get(w)!;
  };
  const metrics: RuleContext["metrics"] = {};
  for (const c of metricConds) metrics[c.metric] = (await getWindow(c.window_days))[c.metric] ?? null;
  const big = await getWindow(maxWindow);
  for (const k of ["qualified_leads", "link_clicks", "new_customers"] as const) if (!(k in metrics)) metrics[k] = big[k] ?? null;

  // Độ mới dữ liệu: nguồn cùng kết nối + CRM khi cần lead/khách; lấy nguồn cũ nhất
  const sources = await dependentSources(ctx, t.connection_id, needsLeadSources(def));
  let dataAge: number | null = sources.length ? 0 : null;
  for (const s of sources) {
    const eff = s.status === "error" || s.status === "disconnected" || s.status === "needs_mapping" ? null : s.age_hours;
    dataAge = dataAge === null || eff === null ? null : Math.max(dataAge, eff);
  }
  // Tuổi trung bình của chuyển đổi trong cửa sổ = mốc cập nhật chuyển đổi gần nhất trừ điểm giữa cửa sổ
  const convSources = sources.filter((s) => s.connector_type === "crm" || s.connector_type.includes("conversion"));
  const convBase = convSources.length ? convSources : sources;
  const convWatermarks = convBase.map((s) => (s.watermark ? new Date(s.watermark).getTime() : null));
  const convMark = convWatermarks.length && convWatermarks.every((x) => x !== null) ? Math.min(...(convWatermarks as number[])) : null;
  const condWindow = metricConds.length ? Math.max(...metricConds.map((c) => c.window_days)) : 7;
  const midpoint = now.getTime() - (condWindow / 2) * 86_400_000;
  const conversionAge = convMark === null ? 0 : Math.max(0, round1((convMark - midpoint) / 86_400_000));

  // Năng lực: đơn của sản phẩm trong cửa sổ so với công suất ngày × số ngày
  let capacity: number | null = null;
  if (t.product_id) {
    const p = (await ctx.q<{ capacity_daily: number | null }>("SELECT capacity_daily FROM products WHERE id = $1", [t.product_id]))[0];
    if (p?.capacity_daily) {
      const used = (await ctx.q<{ n: number }>(
        "SELECT count(*)::int AS n FROM orders WHERE product_id = $1 AND state = 'paid' AND (ordered_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date",
        [t.product_id, addDaysYmd(today, -(condWindow - 1)), today, tz]
      ))[0]?.n ?? 0;
      capacity = Math.max(0, round1((1 - used / (p.capacity_daily * condWindow)) * 100) / 100);
    }
  }
  // Khoá thử nghiệm trên target hoặc cấp cha
  const lock = (await ctx.q<{ experiment_lock_id: string }>(
    `WITH RECURSIVE up AS (SELECT id, parent_id, experiment_lock_id, 0 AS depth FROM ad_entities WHERE id = $1
       UNION ALL SELECT e.id, e.parent_id, e.experiment_lock_id, up.depth + 1 FROM ad_entities e JOIN up ON e.id = up.parent_id WHERE up.depth < 4)
     SELECT experiment_lock_id FROM up WHERE experiment_lock_id IS NOT NULL LIMIT 1`,
    [t.id]
  ))[0]?.experiment_lock_id ?? null;

  const rc: RuleContext = { metrics, metric_currency: "VND", data_age_hours: dataAge, conversion_age_days: conversionAge, capacity_ratio: capacity, experiment_locked: Boolean(lock) };
  // Khoá thử nghiệm luôn chặn thay đổi biến đang thử (đặc tả mục 14), kể cả khi quy tắc không khai báo điều kiện này
  const outcome = evaluateRule(lock && !def.conditions.some((c) => c.type === "not_experiment_locked") ? { ...def, conditions: [...def.conditions, { type: "not_experiment_locked" }] } : def, rc);

  const conditions: ConditionDetail[] = def.conditions.map((c) => {
    const label = describeCondition(c);
    switch (c.type) {
      case "metric": {
        const raw = metrics[c.metric];
        if (raw === null || raw === undefined) return { type: c.type, label, kind: "metric", passed: null, observed: "N/A" };
        return { type: c.type, label, kind: "metric", passed: cmp(c.op, Number(raw), Number(c.value), c.value2 === undefined ? undefined : Number(c.value2)), observed: fmtMetricValue(c.metric, raw, "VND") };
      }
      case "data_fresh":
        return { type: c.type, label, kind: "gate", passed: dataAge !== null && dataAge <= c.max_age_hours, observed: dataAge === null ? "Chưa xác định" : `${dataAge.toLocaleString("vi-VN")} giờ` };
      case "min_observations": {
        const v = metrics[c.metric];
        return { type: c.type, label, kind: "gate", passed: v !== null && v !== undefined && Number(v) >= c.min, observed: v === null || v === undefined ? "N/A" : String(v) };
      }
      case "conversion_mature":
        return { type: c.type, label, kind: "gate", passed: conversionAge >= c.min_age_days, observed: `${conversionAge.toLocaleString("vi-VN")} ngày` };
      case "capacity_available":
        return { type: c.type, label, kind: "gate", passed: capacity !== null && capacity >= c.min_ratio, observed: capacity === null ? "N/A" : `${Math.round(capacity * 100)}%` };
      case "not_experiment_locked":
        return { type: c.type, label, kind: "gate", passed: !lock, observed: lock ? `Khoá bởi ${lock}` : "Không khoá" };
    }
  });

  const ev: TargetEvaluation = {
    target_id: t.id,
    target_name: t.name,
    account_id: t.account_id,
    account_name: t.account_name,
    provider: t.provider,
    result: outcome.result,
    gate_blocked: outcome.result === "blocked",
    reasons: [...outcome.reasons],
    conditions,
    context: { window: { start: addDaysYmd(today, -(maxWindow - 1)), end: today, days: maxWindow }, metrics: { ...big, ...metrics }, data_age_hours: dataAge, conversion_age_days: conversionAge, capacity_ratio: capacity, experiment_lock_id: lock, sources: sources.map(({ connector_type: _c, ...s }) => s) },
    proposed: null,
    policy_check: null,
    depends_on_sources: sources.map((s) => s.id)
  };
  if (outcome.result === "blocked") {
    if (lock) ev.reasons = ev.reasons.map((x) => (x.includes("khoá bởi thử nghiệm") ? `${x} (${lock})` : x));
    for (const s of sources.filter((x) => x.stale)) ev.reasons.push(`Nguồn ${s.name}: trạng thái ${s.status}, ${s.age_hours === null ? "chưa đồng bộ" : `cập nhật ${s.age_hours.toLocaleString("vi-VN")} giờ trước`} (ngưỡng nguồn ${s.max_freshness_hours} giờ)`);
    return ev;
  }
  if (outcome.result === "not_triggered") return ev;

  // would_act: dựng thay đổi cụ thể (mức đổi là cấu hình của quy tắc, không hardcode)
  const a = rule.action_template;
  if (BUDGET_KINDS.has(a.kind)) {
    if (t.daily_budget_minor === null) {
      ev.result = "blocked";
      ev.reasons = ["Đối tượng không có ngân sách ngày ở cấp này"];
      return ev;
    }
    const before = BigInt(t.daily_budget_minor);
    const bp = BigInt(Math.round(Number(a.change_pct ?? 0) * 10000));
    const after = (before * (10000n + bp)) / 10000n;
    if (after === before) {
      ev.result = "not_triggered";
      ev.reasons = ["Mức thay đổi sau làm tròn bằng 0"];
      return ev;
    }
    if (after <= 0n) {
      ev.result = "blocked";
      ev.reasons = ["Ngân sách sau thay đổi bằng 0; dùng hành động tạm dừng thay vì giảm về 0"];
      return ev;
    }
    if (a.max_daily_budget_minor && after > BigInt(a.max_daily_budget_minor)) {
      ev.result = "blocked";
      ev.reasons = [`Vượt trần ngân sách ngày của quy tắc (${formatMoneyFull(a.max_daily_budget_minor)})`];
      return ev;
    }
    ev.proposed = { op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: before.toString() }, desired: { daily_budget_minor: after.toString() }, expected_config_version: t.config_version };
  } else {
    if (t.delivery_status === "paused") {
      ev.result = "not_triggered";
      ev.reasons = ["Đối tượng đã ở trạng thái tạm dừng"];
      return ev;
    }
    ev.proposed = { op_kind: "PAUSE_ENTITY", before: { status: t.delivery_status }, desired: { status: "paused" }, expected_config_version: t.config_version };
  }

  // Chính sách đang áp dụng (allowlist, phạm vi, trần, mức tăng, cooldown, giờ yên lặng)
  if (!policy) {
    ev.policy_check = { policy_version: null, allowed: false, violations: [{ code: "NO_POLICY", message_vi: "Chưa có chính sách tự động đang áp dụng" }] };
  } else {
    const lastChange = (await ctx.q<{ occurred_at: Date }>("SELECT occurred_at FROM config_changes WHERE entity_id = $1 AND field = 'daily_budget_minor' ORDER BY occurred_at DESC LIMIT 1", [t.id]))[0];
    const pe = evaluatePolicy({
      policy: toAutonomyPolicy(policy),
      action: a.kind as ActionKind,
      account_id: t.account_id,
      before_daily_minor: ev.proposed.before.daily_budget_minor !== undefined ? BigInt(String(ev.proposed.before.daily_budget_minor)) : undefined,
      after_daily_minor: ev.proposed.desired.daily_budget_minor !== undefined ? BigInt(String(ev.proposed.desired.daily_budget_minor)) : undefined,
      last_change_at: BUDGET_KINDS.has(a.kind) && lastChange ? iso(lastChange.occurred_at) : null,
      now,
      local_hour: localHour(now, tz),
      actor_kind: "rule"
    });
    ev.policy_check = { policy_version: policy.policy_version, allowed: pe.allowed, violations: pe.violations };
  }
  if (!ev.policy_check.allowed) {
    ev.result = "blocked";
    ev.reasons = ev.policy_check.violations.map((v) => `Chính sách${ev.policy_check!.policy_version ? ` v${ev.policy_check!.policy_version}` : ""}: ${v.message_vi}`);
    return ev;
  }
  // Thời gian chờ của chính quy tắc
  const lastActed = (await ctx.q<{ occurred_at: Date }>("SELECT occurred_at FROM rule_runs WHERE rule_id = $1 AND target_id = $2 AND result = 'acted' ORDER BY occurred_at DESC LIMIT 1", [rule.id, t.id]))[0];
  if (lastActed && (now.getTime() - new Date(lastActed.occurred_at).getTime()) / 3_600_000 < rule.cooldown_hours) {
    ev.result = "not_triggered";
    ev.reasons = [`Còn trong thời gian chờ ${rule.cooldown_hours} giờ của quy tắc kể từ lần thực hiện trước`];
  }
  return ev;
}

// ---------------------------------------------------------------------------
// Xung đột controller và điều kiện bật
// ---------------------------------------------------------------------------

async function nativeOwners(ctx: Ctx, targetIds: string[]): Promise<{ target_id: string; owner: string }[]> {
  if (!targetIds.length) return [];
  const rows = await ctx.q<{ id: string; automation_owner: string }>("SELECT id, automation_owner FROM ad_entities WHERE id = ANY($1) AND automation_owner LIKE 'native:%'", [targetIds]);
  return rows.map((r) => ({ target_id: r.id, owner: r.automation_owner.slice("native:".length) }));
}

function ruleForConflict(r: Pick<RuleRow, "id" | "mode" | "targets" | "action_template">, modeOverride?: RuleMode) {
  return { id: r.id, mode: modeOverride ?? r.mode, targets: r.targets, action: { kind: r.action_template.kind, change_pct: r.action_template.change_pct } };
}

/** Xung đột khi bật rule: với các rule đang canary/active khác và controller native trên cùng target. */
export async function activationConflicts(ctx: Ctx, rule: RuleRow, all: RuleRow[]) {
  if (!BUDGET_KINDS.has(rule.action_template.kind)) return [];
  const others = all.filter((r) => r.id !== rule.id && ruleMayMutate(r.mode));
  const natives = await nativeOwners(ctx, rule.targets);
  return findControllerConflicts([ruleForConflict(rule, "active"), ...others.map((r) => ruleForConflict(r))], natives).filter((c) => c.controllers.includes(`rule:${rule.id}`));
}

function activationIssuesSync(rule: RuleRow, policy: PolicyRow | null, targets: Map<string, TargetRow>, runCount: number): string[] {
  const issues: string[] = [];
  if (!policy) issues.push("Chưa có chính sách tự động đang áp dụng");
  else {
    if (policy.autonomy === "observation" || policy.autonomy === "recommend") issues.push(`Chính sách v${policy.policy_version} ở cấp ${AUTONOMY_LABEL[policy.autonomy]}, không cho quy tắc tự thực thi`);
    if (!policy.allowed_actions.includes(rule.action_template.kind as ActionKind)) issues.push(`Chính sách v${policy.policy_version} không cho phép ${ACTION_KIND_LABEL[rule.action_template.kind as ActionKind] ?? rule.action_template.kind}`);
    const scope = new Set(policy.scope?.account_ids ?? []);
    const outside = rule.targets.filter((id) => targets.get(id) && !scope.has(targets.get(id)!.account_id)).map((id) => targets.get(id)!.name);
    if (outside.length) issues.push(`Ngoài phạm vi tài khoản của chính sách v${policy.policy_version}: ${outside.join(", ")}`);
  }
  if (runCount === 0) issues.push("Cần chạy thử (shadow) ít nhất một lần để có bằng chứng trước khi bật");
  return issues;
}

// ---------------------------------------------------------------------------
// Định dạng phản hồi
// ---------------------------------------------------------------------------

function ruleItem(r: RuleRow & { run_count?: number; last_run_at?: unknown; last_result?: string | null }, targets: Map<string, TargetRow>, extra: Record<string, unknown> = {}) {
  return {
    id: r.id,
    name: r.name,
    mode: r.mode,
    mode_label: RULE_MODE_LABEL[r.mode] ?? r.mode,
    blocked_reason: r.blocked_reason,
    policy_id: r.policy_id,
    conditions: (r.condition_dsl?.conditions ?? []).map((c) => ({ ...c, label: describeCondition(c), kind: c.type === "metric" ? "metric" : "gate" })),
    currency: r.condition_dsl?.currency ?? "VND",
    action: { ...r.action_template, label: describeAction(r.action_template), kind_label: ACTION_KIND_LABEL[r.action_template.kind as ActionKind] ?? r.action_template.kind },
    targets: r.targets.map((id) => {
      const t = targets.get(id);
      return { id, name: t?.name ?? null, account_id: t?.account_id ?? null, account_name: t?.account_name ?? null, provider: t?.provider ?? null, entity_type: t?.entity_type ?? null, daily_budget_minor: t?.daily_budget_minor ?? null, automation_owner: t?.automation_owner ?? null, experiment_lock_id: t?.experiment_lock_id ?? null };
    }),
    cooldown_hours: r.cooldown_hours,
    last_evaluated_at: iso(r.last_evaluated_at),
    run_count: Number(r.run_count ?? 0),
    last_run_at: iso(r.last_run_at ?? null),
    last_result: r.last_result ?? null,
    last_result_label: r.last_result ? RUN_RESULT_LABEL[r.last_result] ?? r.last_result : null,
    created_by: r.created_by,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
    version: r.version,
    ...extra
  };
}

function runItem(r: any) {
  return { id: r.id, rule_id: r.rule_id, rule_name: r.rule_name ?? null, target_id: r.target_id, target_name: r.target_name ?? null, mode: r.mode, result: r.result, result_label: RUN_RESULT_LABEL[r.result] ?? r.result, reasons: r.reasons ?? [], action_plan_id: r.action_plan_id, plan_state: r.plan_state ?? null, emergency_generation: r.emergency_generation, occurred_at: iso(r.occurred_at) };
}

async function loadRules(ctx: Ctx): Promise<(RuleRow & { run_count: number; last_run_at: unknown; last_result: string | null })[]> {
  return ctx.q(
    `SELECT r.*, (SELECT count(*)::int FROM rule_runs rr WHERE rr.rule_id = r.id) AS run_count,
            (SELECT max(occurred_at) FROM rule_runs rr WHERE rr.rule_id = r.id) AS last_run_at,
            (SELECT result FROM rule_runs rr WHERE rr.rule_id = r.id ORDER BY occurred_at DESC LIMIT 1) AS last_result
     FROM automation_rules r ORDER BY r.created_at DESC, r.id`
  );
}

async function loadRule(ctx: Ctx, id: string): Promise<RuleRow> {
  const r = (await ctx.q<RuleRow>("SELECT * FROM automation_rules WHERE id = $1", [id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  const scope = await ctx.scopedAccountIds();
  if (scope) {
    const t = await loadTargets(ctx, r.targets);
    if ([...t.values()].some((x) => !scope.includes(x.account_id))) throw new DomainError("NOT_FOUND");
  }
  return r;
}

async function emergencyState(ctx: Ctx): Promise<{ automation_frozen: boolean; generation: number; frozen_at: unknown; reason: string | null }> {
  return (await ctx.q<any>("SELECT automation_frozen, generation, frozen_at, reason FROM emergency_state"))[0] ?? { automation_frozen: false, generation: 1, frozen_at: null, reason: null };
}

// ---------------------------------------------------------------------------
// Schema nhập
// ---------------------------------------------------------------------------

const METRIC_KEYS = Object.keys(RULE_METRICS) as [RuleMetric, ...RuleMetric[]];
const zValue = z.union([z.number().finite(), z.string().max(20)]);
const zCondition = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("metric"), metric: z.enum(METRIC_KEYS), op: z.enum(RULE_OPERATORS), value: zValue, value2: zValue.optional(), currency: zCurrency.optional(), window_days: z.number().int().min(1).max(90) }),
  z.strictObject({ type: z.literal("data_fresh"), max_age_hours: z.number().positive().max(720) }),
  z.strictObject({ type: z.literal("min_observations"), metric: z.enum(["qualified_leads", "link_clicks", "new_customers"]), min: z.number().int().min(1).max(1_000_000) }),
  z.strictObject({ type: z.literal("conversion_mature"), min_age_days: z.number().int().min(0).max(60) }),
  z.strictObject({ type: z.literal("capacity_available"), min_ratio: z.number().min(0).max(1) }),
  z.strictObject({ type: z.literal("not_experiment_locked") })
]);
const zAction = z.strictObject({
  kind: z.enum(RULE_ACTION_KINDS),
  change_pct: z.number().min(-1).max(1).optional(),
  max_delta_pct: z.number().gt(0).max(1).optional(),
  max_daily_budget_minor: zMinor.optional()
});
const zRuleBody = z.strictObject({
  name: z.string().trim().min(3, "Tên quy tắc ít nhất 3 ký tự").max(120),
  conditions: z.array(zCondition).min(1, "Cần ít nhất một điều kiện").max(12),
  action: zAction,
  targets: z.array(z.string().min(1)).min(1, "Chọn ít nhất một đối tượng").max(50),
  cooldown_hours: z.number().int().min(1, "Thời gian chờ phải dương").max(720),
  currency: zCurrency.optional()
});
type RuleBody = z.infer<typeof zRuleBody>;

/** Kiểm tra định nghĩa rule: DSL, chính sách, đơn vị, đối tượng trong phạm vi. Trả danh sách lỗi (không ném). */
async function checkRuleBody(ctx: Ctx, b: RuleBody, policy: PolicyRow | null): Promise<{ errors: string[]; policy_errors: string[]; targets: Map<string, TargetRow>; def: RuleDefinition }> {
  const currency = b.currency ?? ctx.tenant.currency;
  const conditions = b.conditions.map((c) => (c.type === "metric" && RULE_METRICS[c.metric].unit === "money" ? { ...c, value: String(c.value), value2: c.value2 === undefined ? undefined : String(c.value2), currency: c.currency ?? currency } : c)) as RuleCondition[];
  const def: RuleDefinition = { conditions, action: { kind: b.action.kind, change_pct: b.action.change_pct }, cooldown_hours: b.cooldown_hours, currency };
  const errors = validateRule(def);
  if (currency !== ctx.tenant.currency) errors.push(`Tiền tệ quy tắc phải là ${ctx.tenant.currency} (tiền tệ doanh nghiệp)`);
  if (b.action.kind === "SCALE_CREATIVE" && (b.action.change_pct === undefined || b.action.change_pct <= 0)) errors.push("Nhân rộng mẫu cần mức tăng ngân sách dương");
  if (b.action.kind === "PAUSE_ENTITY" && b.action.change_pct !== undefined) errors.push("Tạm dừng không dùng mức thay đổi ngân sách");
  if (b.action.max_delta_pct !== undefined && b.action.change_pct !== undefined && Math.abs(b.action.change_pct) > b.action.max_delta_pct + 1e-9) errors.push("Mức thay đổi mỗi lần vượt giới hạn tăng/giảm của chính quy tắc");
  const policyErrors: string[] = [];
  if (!policy) policyErrors.push("Chưa có chính sách tự động đang áp dụng");
  else {
    const p = toAutonomyPolicy(policy);
    if (!p.allowed_actions.includes(b.action.kind as ActionKind)) policyErrors.push(`Hành động ${ACTION_KIND_LABEL[b.action.kind as ActionKind]} không nằm trong danh sách cho phép của chính sách v${p.version}`);
    if (b.action.change_pct !== undefined && b.action.change_pct > p.max_delta_pct + 1e-9) policyErrors.push(`Mức tăng ${Math.round(b.action.change_pct * 100)}% vượt giới hạn ${Math.round(p.max_delta_pct * 100)}%/lần của chính sách v${p.version}`);
    if (b.action.max_delta_pct !== undefined && b.action.max_delta_pct > p.max_delta_pct + 1e-9 && (b.action.change_pct ?? 0) > 0) policyErrors.push(`Giới hạn tăng của quy tắc không được vượt ${Math.round(p.max_delta_pct * 100)}% của chính sách`);
    if (b.action.max_daily_budget_minor && BigInt(b.action.max_daily_budget_minor) > p.max_daily_budget_minor) policyErrors.push(`Trần ngân sách của quy tắc vượt trần ${formatMoneyFull(p.max_daily_budget_minor.toString())}/ngày của chính sách`);
  }
  const ids = [...new Set(b.targets)];
  const targets = await loadTargets(ctx, ids);
  const scope = await ctx.scopedAccountIds();
  for (const id of ids) {
    const t = targets.get(id);
    if (!t || (scope && !scope.includes(t.account_id))) {
      errors.push(`Không tìm thấy đối tượng ${id} trong phạm vi của bạn`);
      continue;
    }
    if (BUDGET_KINDS.has(b.action.kind) && t.daily_budget_minor === null) errors.push(`${t.name}: không có ngân sách ngày ở cấp này`);
  }
  return { errors, policy_errors: policyErrors, targets, def };
}

// ---------------------------------------------------------------------------
// Schema chính sách
// ---------------------------------------------------------------------------

const zPolicyBody = z.strictObject({
  name: z.string().trim().min(3, "Tên chính sách ít nhất 3 ký tự").max(120),
  autonomy: z.enum(["observation", "recommend", "bounded", "portfolio"]),
  allowed_actions: z.array(z.enum(ACTION_KINDS)).max(ACTION_KINDS.length),
  account_ids: z.array(z.string().min(1)).max(200),
  limits: z.strictObject({
    max_daily_budget_minor: zMinor,
    max_delta_pct: z.number().gt(0, "Mức tăng tối đa phải lớn hơn 0").lte(1, "Mức tăng tối đa không quá 100%"),
    max_cumulative_delta_pct: z.number().gt(0).lte(2, "Tăng tích luỹ không quá 200%"),
    cooldown_hours: z.number().int().min(1, "Thời gian chờ ít nhất 1 giờ").max(720),
    quiet_hours: z.strictObject({ start: z.number().int().min(0).max(23), end: z.number().int().min(0).max(23) }).nullable(),
    requires_approval: z.boolean(),
    currency: zCurrency
  }),
  based_on_version: z.number().int().positive().optional(),
  proposed_by: z.strictObject({ kind: z.enum(["human", "agent"]), agent_name: z.string().trim().max(80).optional() }).optional()
});
type PolicyBody = z.infer<typeof zPolicyBody>;

function policyChangedFields(base: PolicyRow | null, b: PolicyBody): string[] {
  if (!base) return ["name", "autonomy", "allowed_actions", "account_scope", "max_daily_budget_minor", "max_delta_pct", "max_cumulative_delta_pct", "cooldown_hours", "quiet_hours", "requires_approval"];
  const out: string[] = [];
  if (base.name !== b.name) out.push("name");
  if (base.autonomy !== b.autonomy) out.push("autonomy");
  if (!sameSet(base.allowed_actions, b.allowed_actions)) out.push("allowed_actions");
  if (!sameSet(base.scope?.account_ids ?? [], b.account_ids)) out.push("account_scope");
  if (String(base.limits.max_daily_budget_minor) !== b.limits.max_daily_budget_minor) out.push("max_daily_budget_minor");
  if (Number(base.limits.max_delta_pct) !== b.limits.max_delta_pct) out.push("max_delta_pct");
  if (Number(base.limits.max_cumulative_delta_pct) !== b.limits.max_cumulative_delta_pct) out.push("max_cumulative_delta_pct");
  if (Number(base.limits.cooldown_hours) !== b.limits.cooldown_hours) out.push("cooldown_hours");
  const qa = base.limits.quiet_hours ?? null;
  const qb = b.limits.quiet_hours;
  if ((qa === null) !== (qb === null) || (qa && qb && (Number(qa.start) !== qb.start || Number(qa.end) !== qb.end))) out.push("quiet_hours");
  if (Boolean(base.limits.requires_approval) !== b.limits.requires_approval) out.push("requires_approval");
  return out;
}

interface PolicyCheck {
  forbidden_fields: string[];
  scope_errors: string[];
  capability_errors: string[];
  errors: string[];
  changed_fields: string[];
  base_version: number | null;
}

/** Kiểm tra chính sách mới: agent không sửa trường cấm, phạm vi không vượt quyền, tập con capability, cấp và đơn vị rõ ràng. */
async function checkPolicyBody(ctx: Ctx, b: PolicyBody): Promise<PolicyCheck> {
  const base = b.based_on_version
    ? ((await ctx.q<PolicyRow>("SELECT * FROM automation_policies WHERE policy_version = $1", [b.based_on_version]))[0] ?? null)
    : await loadActivePolicy(ctx);
  const changed = policyChangedFields(base, b);
  const actor = b.proposed_by?.kind ?? "human";
  const forbidden = actor === "human" ? [] : changed.filter((f) => (AGENT_FORBIDDEN_POLICY_FIELDS as readonly string[]).includes(f));
  const errors: string[] = [];
  const scopeErrors: string[] = [];
  const capErrors: string[] = [];
  const accountIds = [...new Set(b.account_ids)];
  // Tài khoản tồn tại trong tenant (RLS) và trong phạm vi người tạo
  const accs = accountIds.length ? await ctx.q<{ id: string; name: string }>("SELECT id, name FROM ad_accounts WHERE id = ANY($1)", [accountIds]) : [];
  const known = new Set(accs.map((a) => a.id));
  for (const a of accountIds) if (!known.has(a)) scopeErrors.push(`Không tìm thấy tài khoản ${a} trong doanh nghiệp`);
  const userScope = await ctx.scopedAccountIds();
  if (userScope) {
    const outside = accountIds.filter((a) => known.has(a) && !userScope.includes(a));
    if (outside.length) scopeErrors.push(`Phạm vi chính sách vượt phạm vi quyền của bạn: ${outside.join(", ")}`);
  }
  // Cấp tự động: không bật tự động bằng một lựa chọn mơ hồ
  if (!accountIds.length) errors.push("Chọn tường minh ít nhất một tài khoản trong phạm vi");
  if (b.autonomy === "observation" && b.allowed_actions.length) errors.push("Cấp Quan sát chỉ đọc và cảnh báo, không có hành động được phép");
  if (b.autonomy === "recommend" && !b.limits.requires_approval) errors.push("Cấp Đề xuất luôn cần người duyệt trước khi thực thi");
  if ((b.autonomy === "bounded" || b.autonomy === "portfolio") && !b.allowed_actions.length) errors.push(`Cấp ${AUTONOMY_LABEL[b.autonomy]} cần chọn cụ thể hành động được phép, phạm vi và giới hạn trước khi duyệt`);
  if (b.autonomy === "portfolio" && !b.allowed_actions.includes("REALLOCATE_BUDGET")) errors.push("Cấp Điều phối danh mục cần chọn tường minh hành động Chuyển ngân sách giữa kênh");
  for (const a of b.allowed_actions) {
    if (levelMode(b.autonomy, a) === "none") errors.push(`${ACTION_KIND_LABEL[a]} không dùng được ở cấp ${AUTONOMY_LABEL[b.autonomy]}${a === "CREATE_CAMPAIGN" ? " (tạo chiến dịch luôn qua quy trình duyệt riêng)" : ""}`);
  }
  if (b.limits.max_cumulative_delta_pct + 1e-9 < b.limits.max_delta_pct) errors.push("Mức tăng tích luỹ phải lớn hơn hoặc bằng mức tăng mỗi lần");
  if (b.limits.currency !== ctx.tenant.currency) errors.push(`Trần chi tiêu phải theo tiền tệ doanh nghiệp (${ctx.tenant.currency})`);
  if (b.limits.quiet_hours && b.limits.quiet_hours.start === b.limits.quiet_hours.end) errors.push("Giờ yên lặng cần giờ bắt đầu khác giờ kết thúc");
  // Tập con capability trên mọi tài khoản + quyền người tạo (domain)
  const caps = await loadCapabilities(ctx);
  const newPolicy: AutonomyPolicy = {
    version: 0,
    autonomy: b.autonomy,
    allowed_actions: b.allowed_actions,
    account_scope: accountIds.filter((a) => known.has(a)),
    max_daily_budget_minor: BigInt(b.limits.max_daily_budget_minor),
    max_delta_pct: b.limits.max_delta_pct,
    max_cumulative_delta_pct: b.limits.max_cumulative_delta_pct,
    cooldown_hours: b.limits.cooldown_hours,
    quiet_hours: b.limits.quiet_hours,
    requires_approval: b.limits.requires_approval,
    currency: b.limits.currency
  };
  const v = validatePolicyChange({ actor_kind: actor, changed_fields: changed, creator_permissions: ctx.perms as Set<string>, creator_account_scope: userScope, new_policy: newPolicy, capabilities: capabilityStates(caps, newPolicy.account_scope) });
  for (const e of v.errors) {
    if (e.startsWith("Agent không được tự sửa") || e.startsWith("Phạm vi chính sách vượt")) continue; // đã phân loại ở trên
    if (e.startsWith("Tài khoản") && e.includes("chưa hỗ trợ")) {
      const accId = e.split(" ")[2];
      const name = accs.find((x) => x.id === accId)?.name ?? accId;
      capErrors.push(e.replace(accId, name));
    } else if (!errors.includes(e)) errors.push(e);
  }
  if (BigInt(b.limits.max_daily_budget_minor) <= 0n && !errors.some((e) => e.includes("Trần"))) errors.push("Trần ngân sách ngày phải dương");
  return { forbidden_fields: forbidden, scope_errors: scopeErrors, capability_errors: capErrors, errors, changed_fields: changed, base_version: base?.policy_version ?? null };
}

function throwPolicyCheck(c: PolicyCheck) {
  if (c.forbidden_fields.length) throw new DomainError("TENANT_FORBIDDEN", `Agent không được tự sửa: ${c.forbidden_fields.join(", ")}. Chỉ người có quyền mới được đổi trần chi tiêu, cấp tự động, hành động, phạm vi và mức tăng.`, { details: { forbidden_fields: c.forbidden_fields } });
  if (c.scope_errors.length) throw new DomainError("TENANT_FORBIDDEN", c.scope_errors.join("; "), { details: { scope_errors: c.scope_errors } });
  if (c.capability_errors.length) throw new DomainError("CAPABILITY_UNAVAILABLE", `Hành động được phép phải là tập con capability của mọi tài khoản trong phạm vi: ${c.capability_errors.join("; ")}`, { details: { capability_errors: c.capability_errors } });
  if (c.errors.length) throw new DomainError("VALIDATION_FAILED", c.errors.join("; "), { details: { errors: c.errors } });
}

async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, { name: string; email: string }>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const r = await ctx.db.system.query<{ id: string; name: string; email: string }>("SELECT id, name, email FROM users WHERE id = ANY($1)", [list]);
  return new Map(r.rows.map((u) => [u.id, { name: u.name, email: u.email }]));
}

function policyApproveReason(ctx: Ctx, p: PolicyRow): string | null {
  if (!ctx.has("policy.approve")) return "Bạn không có quyền phê duyệt chính sách";
  if (!["draft", "shadow", "awaiting_approval"].includes(p.state)) return `Chính sách đang ở trạng thái ${POLICY_STATE_LABEL[p.state] ?? p.state}`;
  if (ctx.tenant.four_eyes && p.created_by === ctx.user.id) return "Chính sách bốn mắt: người duyệt phải khác người tạo";
  return null;
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ===== S14 Quy tắc =====
  app.get("/api/v1/automation-rules", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.read");
    const q = z.object({ mode: z.string().optional(), cursor: z.string().optional(), limit: z.coerce.number().optional() }).parse(req.query ?? {});
    const scope = await ctx.scopedAccountIds();
    const all = await loadRules(ctx);
    const allTargets = await loadTargets(ctx, [...new Set(all.flatMap((r) => r.targets))]);
    const visible = all.filter((r) => !scope || r.targets.every((id) => allTargets.get(id) && scope.includes(allTargets.get(id)!.account_id)));
    const policy = await loadActivePolicy(ctx);
    const natives = await nativeOwners(ctx, [...allTargets.keys()]);
    const conflicts = findControllerConflicts(visible.map((r) => ruleForConflict(r)), natives).map((c) => {
      const mutating = c.controllers.filter((x) => x.startsWith("native:") || visible.some((r) => `rule:${r.id}` === x && ruleMayMutate(r.mode)));
      return { ...c, severity: mutating.length > 1 ? "active" : "potential", target_name: allTargets.get(c.target_id)?.name ?? null, controller_names: c.controllers.map((x) => (x.startsWith("rule:") ? visible.find((r) => `rule:${r.id}` === x)?.name ?? x : `Nền tảng tự điều khiển (${x.slice(7)})`)) };
    });
    const modes = q.mode ? q.mode.split(",") : null;
    const rows = modes ? visible.filter((r) => modes.includes(r.mode)) : visible;
    const { items, page } = pageOf(rows, q.cursor, q.limit ?? 50);
    const em = await emergencyState(ctx);
    const items2 = await Promise.all(items.map(async (r) => {
      const issues = activationIssuesSync(r, policy, allTargets, r.run_count);
      const conf = ruleMayMutate(r.mode) ? [] : await activationConflicts(ctx, r, all);
      if (conf.length) issues.push(`Xung đột controller trên ${conf.map((c) => allTargets.get(c.target_id)?.name ?? c.target_id).join(", ")}`);
      return ruleItem(r, allTargets, { activation_issues: issues, can_run_reason: !ctx.has("automation.manage") ? "Bạn không có quyền chạy quy tắc" : !ruleMayMutate(r.mode) ? "Chỉ quy tắc canary hoặc tự động mới chạy thật; dùng Chạy thử cho chế độ khác" : em.automation_frozen ? "Tự động hoá đang dừng khẩn cấp" : null });
    }));
    // Lịch sử chạy 7 ngày theo ngày địa phương
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const from = addDaysYmd(today, -6);
    const days = Array.from({ length: 7 }, (_, i) => addDaysYmd(from, i));
    const agg = await ctx.q<{ d: string; result: string; n: number }>(
      "SELECT (occurred_at AT TIME ZONE $1)::date::text AS d, result, count(*)::int AS n FROM rule_runs WHERE (occurred_at AT TIME ZONE $1)::date >= $2::date GROUP BY 1, 2",
      [ctx.tenant.timezone, from]
    );
    const runsByDay = days.map((d) => {
      const pick = (res: string) => agg.filter((a) => a.d === d && a.result === res).reduce((s, a) => s + a.n, 0);
      return { date: d, acted: pick("acted"), would_act: pick("would_act"), blocked: pick("blocked"), not_triggered: pick("not_triggered") };
    });
    const recent = await ctx.q<any>(
      `SELECT rr.*, r.name AS rule_name, e.name AS target_name, p.state AS plan_state FROM rule_runs rr JOIN automation_rules r ON r.id = rr.rule_id AND r.tenant_id = rr.tenant_id
       LEFT JOIN ad_entities e ON e.id = rr.target_id AND e.tenant_id = rr.tenant_id LEFT JOIN action_plans p ON p.id = rr.action_plan_id AND p.tenant_id = rr.tenant_id
       ORDER BY rr.occurred_at DESC LIMIT 12`
    );
    // Lựa chọn đối tượng cho trình tạo quy tắc (chỉ chiến dịch trong phạm vi người dùng)
    const caps = await loadCapabilities(ctx);
    const camp = await ctx.q<any>(
      `SELECT e.id, e.name, e.account_id, a.name AS account_name, a.provider, e.daily_budget_minor::text AS daily_budget_minor, e.automation_owner, e.experiment_lock_id, e.delivery_status, a.write_enabled
       FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.entity_type = 'campaign' AND ($1::text[] IS NULL OR e.account_id = ANY($1)) ORDER BY a.provider, a.name, e.name`,
      [scope]
    );
    const pScope = new Set(policy?.scope?.account_ids ?? []);
    const counts: Record<string, number> = { all: visible.length };
    for (const r of visible) counts[r.mode] = (counts[r.mode] ?? 0) + 1;
    return sendOk(reply, {
      items: items2,
      counts,
      conflicts,
      policy: policySummary(policy),
      emergency: { automation_frozen: em.automation_frozen, generation: em.generation },
      runs_by_day: runsByDay,
      recent_runs: recent.map(runItem),
      target_options: camp.map((c) => ({ ...c, in_policy_scope: pScope.has(c.account_id), capabilities: { update_budget: caps.get(c.account_id)?.caps.update_budget ?? { state: "unknown", reason: "Chưa có snapshot" }, pause_entity: caps.get(c.account_id)?.caps.pause_entity ?? { state: "unknown", reason: "Chưa có snapshot" } } })),
      catalog: {
        metrics: Object.entries(RULE_METRICS).map(([key, m]) => ({ key, label: m.label, unit: m.unit })),
        operators: RULE_OPERATORS.map((key) => ({ key, label: OPERATOR_LABEL[key] })),
        gates: Object.entries(GATE_LABEL).map(([type, label]) => ({ type, label })),
        observation_metrics: Object.entries(OBS_LABEL).map(([key, label]) => ({ key, label })),
        actions: RULE_ACTION_KINDS.map((kind) => ({ kind, label: ACTION_KIND_LABEL[kind], capability: ACTION_CAPABILITY[kind], allowed_by_policy: Boolean(policy?.allowed_actions.includes(kind)), budget: BUDGET_KINDS.has(kind) }))
      },
      can_manage: ctx.has("automation.manage"),
      can_configure_policy: ctx.has("automation.manage") || ctx.has("policy.approve")
    }, await ctx.meta(), { page });
  });

  app.get("/api/v1/automation-rules/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.read");
    const { id } = req.params as { id: string };
    const r = await loadRule(ctx, id);
    const all = await loadRules(ctx);
    const row = all.find((x) => x.id === id)!;
    const targets = await loadTargets(ctx, r.targets);
    const policy = await loadActivePolicy(ctx);
    const runs = await ctx.q<any>(
      `SELECT rr.*, e.name AS target_name, p.state AS plan_state FROM rule_runs rr LEFT JOIN ad_entities e ON e.id = rr.target_id AND e.tenant_id = rr.tenant_id
       LEFT JOIN action_plans p ON p.id = rr.action_plan_id AND p.tenant_id = rr.tenant_id WHERE rr.rule_id = $1 ORDER BY rr.occurred_at DESC LIMIT 50`,
      [id]
    );
    const issues = activationIssuesSync(row, policy, targets, row.run_count);
    const conf = await activationConflicts(ctx, row, all);
    const em = await emergencyState(ctx);
    const pScope = new Set(policy?.scope?.account_ids ?? []);
    const item = ruleItem(row, targets);
    return sendOk(reply, {
      ...item,
      targets: item.targets.map((t) => ({ ...t, in_policy_scope: t.account_id ? pScope.has(t.account_id) : false })),
      runs: runs.map(runItem),
      policy: policySummary(policy),
      conflicts: conf.map((c) => ({ ...c, target_name: targets.get(c.target_id)?.name ?? null })),
      activation_issues: [...issues, ...(conf.length ? [`Xung đột controller trên ${conf.map((c) => targets.get(c.target_id)?.name ?? c.target_id).join(", ")}`] : [])],
      can_run_reason: !ctx.has("automation.manage") ? "Bạn không có quyền chạy quy tắc" : !ruleMayMutate(r.mode) ? "Chỉ quy tắc canary hoặc tự động mới chạy thật" : em.automation_frozen ? "Tự động hoá đang dừng khẩn cấp" : null,
      can_manage: ctx.has("automation.manage")
    }, await ctx.meta());
  });

  // Kiểm tra trước khi tạo: DSL, chính sách, xung đột tiềm ẩn (không ghi)
  app.post("/api/v1/automation-rules/validate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.read");
    const b = zRuleBody.parse(req.body ?? {});
    const policy = await loadActivePolicy(ctx);
    const c = await checkRuleBody(ctx, b, policy);
    const all = await loadRules(ctx);
    const natives = await nativeOwners(ctx, b.targets);
    const draft = { id: "draft", mode: "active" as RuleMode, targets: b.targets, action: { kind: b.action.kind, change_pct: b.action.change_pct } };
    const conflicts = BUDGET_KINDS.has(b.action.kind)
      ? findControllerConflicts([draft, ...all.filter((r) => r.mode !== "disabled").map((r) => ruleForConflict(r))], natives).filter((x) => x.controllers.includes("rule:draft")).map((x) => ({
          ...x,
          target_name: c.targets.get(x.target_id)?.name ?? null,
          controller_names: x.controllers.filter((k) => k !== "rule:draft").map((k) => (k.startsWith("rule:") ? `${all.find((r) => `rule:${r.id}` === k)?.name ?? k} (${RULE_MODE_LABEL[all.find((r) => `rule:${r.id}` === k)?.mode ?? "shadow"]})` : `Nền tảng tự điều khiển (${k.slice(7)})`))
        }))
      : [];
    return sendOk(reply, { ok: !c.errors.length && !c.policy_errors.length, errors: c.errors, policy_errors: c.policy_errors, conflicts, conditions: c.def.conditions.map((x) => ({ ...x, label: describeCondition(x) })), action_label: describeAction(b.action), default_mode: "shadow" }, await ctx.meta());
  });

  app.post("/api/v1/automation-rules", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.manage");
    return withIdempotency(req, reply, "POST /automation-rules", async () => {
      const b = zRuleBody.parse(req.body ?? {});
      const policy = await loadActivePolicy(ctx);
      const c = await checkRuleBody(ctx, b, policy);
      if (c.errors.length) throw new DomainError("VALIDATION_FAILED", c.errors.join("; "), { details: { errors: c.errors } });
      if (c.policy_errors.length) throw new DomainError("POLICY_REJECTED", c.policy_errors.join("; "), { details: { errors: c.policy_errors } });
      const id = newId("rule");
      const dsl = { conditions: c.def.conditions, currency: c.def.currency };
      const action = { kind: b.action.kind, ...(b.action.change_pct !== undefined ? { change_pct: b.action.change_pct } : {}), ...(b.action.max_delta_pct !== undefined ? { max_delta_pct: b.action.max_delta_pct } : {}), ...(b.action.max_daily_budget_minor ? { max_daily_budget_minor: b.action.max_daily_budget_minor } : {}) };
      const targets = [...new Set(b.targets)];
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO automation_rules (id, tenant_id, policy_id, name, condition_dsl, action_template, targets, cooldown_hours, mode, blocked_reason, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'shadow',NULL,$9,$10,$10)`,
          [id, ctx.tenant.id, policy?.id ?? null, b.name, JSON.stringify(dsl), JSON.stringify(action), targets, b.cooldown_hours, ctx.user.id, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "automation_rule.created", object_type: "automation_rule", object_id: id, summary: `Tạo quy tắc "${b.name}" ở chế độ chạy bóng (${describeAction(action)})`, after_hash: hashPayload({ dsl, action, targets, cooldown: b.cooldown_hours }) });
      });
      return { status: 201, body: { data: { id, mode: "shadow", mode_label: RULE_MODE_LABEL.shadow, policy_version: policy?.policy_version ?? null }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.patch("/api/v1/automation-rules/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `PATCH /automation-rules/${id}`, async () => {
      const b = z.strictObject({
        version: z.number().int(),
        mode: z.enum(["shadow", "canary", "active", "disabled"]).optional(),
        name: zRuleBody.shape.name.optional(),
        conditions: zRuleBody.shape.conditions.optional(),
        action: zAction.optional(),
        targets: zRuleBody.shape.targets.optional(),
        cooldown_hours: zRuleBody.shape.cooldown_hours.optional(),
        reason: z.string().trim().min(5, "Lý do ít nhất 5 ký tự").max(500).optional()
      }).parse(req.body ?? {});
      const r = await loadRule(ctx, id);
      if (r.version !== b.version) throw new DomainError("CONFLICT");
      const policy = await loadActivePolicy(ctx);
      const defChanged = b.conditions !== undefined || b.action !== undefined || b.targets !== undefined || b.cooldown_hours !== undefined;
      let next: RuleRow = { ...r, name: b.name ?? r.name };
      if (defChanged) {
        const body: RuleBody = { name: next.name, conditions: (b.conditions ?? r.condition_dsl.conditions) as RuleBody["conditions"], action: (b.action ?? r.action_template) as RuleBody["action"], targets: b.targets ?? r.targets, cooldown_hours: b.cooldown_hours ?? r.cooldown_hours, currency: r.condition_dsl.currency };
        const c = await checkRuleBody(ctx, body, policy);
        if (c.errors.length) throw new DomainError("VALIDATION_FAILED", c.errors.join("; "), { details: { errors: c.errors } });
        if (c.policy_errors.length) throw new DomainError("POLICY_REJECTED", c.policy_errors.join("; "), { details: { errors: c.policy_errors } });
        next = { ...next, condition_dsl: { conditions: c.def.conditions, currency: c.def.currency }, action_template: body.action as RuleRow["action_template"], targets: [...new Set(body.targets)], cooldown_hours: body.cooldown_hours };
      }
      // Đổi định nghĩa của rule đang chạy thật → quay về chạy bóng để có bằng chứng mới
      let mode: RuleMode = b.mode ?? (defChanged && ruleMayMutate(r.mode) ? "shadow" : r.mode);
      if (mode === "blocked") mode = r.mode;
      const activating = ruleMayMutate(mode) && (!ruleMayMutate(r.mode) || defChanged || mode !== r.mode);
      const targets = await loadTargets(ctx, next.targets);
      if (activating) {
        const runCount = defChanged ? 0 : ((await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM rule_runs WHERE rule_id = $1", [id]))[0]?.n ?? 0);
        const issues = activationIssuesSync(next, policy, targets, runCount);
        if (issues.length) {
          const policyIssue = issues.some((i) => i.startsWith("Chính sách") || i.startsWith("Ngoài phạm vi") || i.startsWith("Chưa có chính sách"));
          throw new DomainError(policyIssue ? "POLICY_REJECTED" : "VALIDATION_FAILED", `Chưa bật được quy tắc: ${issues.join("; ")}`, { details: { issues } });
        }
        if (r.mode === "blocked") {
          for (const tid of next.targets) {
            const ev = await evaluateRuleTarget(ctx, next, tid, policy, targets);
            if (ev.gate_blocked) throw new DomainError("DATA_NOT_READY", `Quy tắc đang bị chặn và dữ liệu vẫn chưa đạt: ${ev.target_name ?? tid}: ${ev.reasons.join("; ")}`, { details: { target_id: tid, reasons: ev.reasons } });
          }
        }
        const all = await loadRules(ctx);
        const conf = await activationConflicts(ctx, next, all);
        if (conf.length) {
          throw new DomainError("CONFLICT", `Không hai controller cùng một đối tượng: ${conf.map((c) => `${targets.get(c.target_id)?.name ?? c.target_id} đã có ${c.controllers.filter((x) => x !== `rule:${id}`).join(", ")}`).join("; ")}`, { details: { conflicts: conf } });
        }
      }
      const owner = `rule:${id}`;
      await ctx.tx(async (q) => {
        const upd = await q.query(
          "UPDATE automation_rules SET name = $2, condition_dsl = $3, action_template = $4, targets = $5, cooldown_hours = $6, mode = $7, blocked_reason = CASE WHEN $7 = 'blocked' THEN blocked_reason ELSE NULL END, updated_at = $8, version = version + 1 WHERE id = $1 AND version = $9 RETURNING id",
          [id, next.name, JSON.stringify(next.condition_dsl), JSON.stringify(next.action_template), next.targets, next.cooldown_hours, mode, ctx.nowIso(), b.version]
        );
        if (!upd.rows.length) throw new DomainError("CONFLICT");
        // Ownership registry: chỉ một controller ngân sách mỗi target
        if (ruleMayMutate(mode) && BUDGET_KINDS.has(next.action_template.kind)) {
          await q.query("UPDATE ad_entities SET automation_owner = 'human', updated_at = $3 WHERE automation_owner = $1 AND NOT (id = ANY($2))", [owner, next.targets, ctx.nowIso()]);
          await q.query("UPDATE ad_entities SET automation_owner = $1, updated_at = $3 WHERE id = ANY($2) AND (automation_owner IS NULL OR automation_owner NOT LIKE 'native:%')", [owner, next.targets, ctx.nowIso()]);
        } else {
          await q.query("UPDATE ad_entities SET automation_owner = 'human', updated_at = $2 WHERE automation_owner = $1", [owner, ctx.nowIso()]);
        }
        const summary = mode !== r.mode ? `Đổi chế độ quy tắc "${next.name}": ${RULE_MODE_LABEL[r.mode]} → ${RULE_MODE_LABEL[mode]}${b.reason ? ` (${b.reason})` : ""}` : `Sửa quy tắc "${next.name}"${defChanged ? " (định nghĩa mới)" : ""}`;
        await audit(q, ctx, { action: mode !== r.mode ? "automation_rule.mode_changed" : "automation_rule.updated", object_type: "automation_rule", object_id: id, summary, before_hash: hashPayload({ dsl: r.condition_dsl, action: r.action_template, targets: r.targets, mode: r.mode }), after_hash: hashPayload({ dsl: next.condition_dsl, action: next.action_template, targets: next.targets, mode }) });
      });
      const fresh = (await loadRules(ctx)).find((x) => x.id === id)!;
      return { status: 200, body: { data: ruleItem(fresh, await loadTargets(ctx, fresh.targets)), meta: await ctx.meta() } };
    }, { required: true });
  });

  // Chạy thử: ghi rule_runs mode shadow, không tạo lệnh, không đổi cấu hình (T43)
  app.post("/api/v1/automation-rules/:id/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.read");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /automation-rules/${id}/simulate`, async () => {
      const r = await loadRule(ctx, id);
      const policy = await loadActivePolicy(ctx);
      const em = await emergencyState(ctx);
      const targets = await loadTargets(ctx, r.targets);
      const results: (TargetEvaluation & { run_id: string })[] = [];
      for (const tid of r.targets) results.push({ ...(await evaluateRuleTarget(ctx, r, tid, policy, targets)), run_id: newId("rr") });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        for (const ev of results) {
          await q.query("INSERT INTO rule_runs (id, tenant_id, rule_id, target_id, mode, result, reasons, action_plan_id, emergency_generation, occurred_at) VALUES ($1,$2,$3,$4,'shadow',$5,$6,NULL,$7,$8)", [ev.run_id, ctx.tenant.id, id, ev.target_id, ev.result, JSON.stringify(ev.reasons), em.generation, now]);
        }
        await q.query("UPDATE automation_rules SET last_evaluated_at = $2 WHERE id = $1", [id, now]);
      });
      const n = (k: string) => results.filter((x) => x.result === k).length;
      return {
        status: 200,
        body: {
          data: {
            rule_id: id,
            mode: "shadow",
            mutated: false,
            note_vi: "Chạy bóng: chỉ ghi nhận quyết định dự kiến, không gửi lệnh tới nền tảng.",
            emergency_frozen: em.automation_frozen,
            summary: { would_act: n("would_act"), not_triggered: n("not_triggered"), blocked: n("blocked") },
            results: results.map((x) => ({ ...x, result_label: RUN_RESULT_LABEL[x.result] }))
          },
          meta: await ctx.meta()
        }
      };
    });
  });

  // Chạy thật: chỉ canary/active, không khi dừng khẩn cấp; data gate fail → blocked; idempotency theo ngày
  app.post("/api/v1/automation-rules/:id/run", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /automation-rules/${id}/run`, async () => {
      const r = await loadRule(ctx, id);
      if (!ruleMayMutate(r.mode)) throw new DomainError("POLICY_REJECTED", `Quy tắc đang ở chế độ ${RULE_MODE_LABEL[r.mode]}: chỉ canary hoặc tự động mới chạy thật. Dùng Chạy thử để xem quyết định dự kiến.`);
      const em = await emergencyState(ctx);
      if (em.automation_frozen) throw new DomainError("EMERGENCY_FREEZE");
      const policy = await loadActivePolicy(ctx);
      const now = ctx.nowIso();
      const today = localDate(ctx.now(), ctx.tenant.timezone);
      const actor = `rule:${id}`;

      // Kiểm tra lại các lệnh của chính quy tắc còn chờ gửi: data gate thất bại → chặn trước khi gửi (T44)
      const revalidated: { operation_id: string; target_id: string; blocked: boolean; reasons: string[] }[] = [];
      const queued = await ctx.q<{ id: string; target_id: string; plan_id: string; correlation_id: string }>(
        "SELECT o.id, o.target_id, o.plan_id, p.correlation_id FROM action_operations o JOIN action_plans p ON p.id = o.plan_id AND p.tenant_id = o.tenant_id WHERE p.actor_id = $1 AND o.state = 'QUEUED'",
        [actor]
      );
      for (const op of queued) {
        const ev = await evaluateRuleTarget(ctx, r, op.target_id, policy);
        if (!ev.gate_blocked) {
          revalidated.push({ operation_id: op.id, target_id: op.target_id, blocked: false, reasons: [] });
          continue;
        }
        const msg = `Kiểm tra lại trước khi gửi: ${ev.reasons.join("; ")}`;
        const done = await ctx.tx(async (q) => {
          const u = await q.query("UPDATE action_operations SET state = 'BLOCKED', error_code = 'DATA_NOT_READY', error_message = $2, updated_at = $3 WHERE id = $1 AND state = 'QUEUED' RETURNING id", [op.id, msg, now]);
          if (u.rows.length) await audit(q, ctx, { action: "action.blocked", object_type: "action_operation", object_id: op.id, summary: `Quy tắc chặn lệnh còn chờ: ${msg}`, correlation_id: op.correlation_id });
          return u.rows.length > 0;
        });
        revalidated.push({ operation_id: op.id, target_id: op.target_id, blocked: done, reasons: ev.reasons });
      }

      const targets = await loadTargets(ctx, r.targets);
      const results: Record<string, unknown>[] = [];
      let acted = 0;
      for (const tid of r.targets) {
        const ev = await evaluateRuleTarget(ctx, r, tid, policy, targets);
        let result: string = ev.result;
        let reasons = ev.reasons;
        let planId: string | null = null;
        let replayed = false;
        const key = `rule:${id}:${tid}:${today}`;
        const existing = (await ctx.q<{ id: string; state: string }>("SELECT id, state FROM action_plans WHERE idempotency_key = $1", [key]))[0];
        if (existing && !ev.gate_blocked) {
          // Chạy lặp trong ngày: không tạo thêm lệnh, trả về lệnh đã có
          result = "not_triggered";
          reasons = [`Đã có lệnh trong ngày cho đối tượng này (${existing.id}), không tạo thêm`];
          planId = existing.id;
          replayed = true;
        } else if (ev.result === "would_act" && ev.proposed) {
          if (r.mode === "canary" && acted >= 1) {
            result = "would_act";
            reasons = [...reasons, "Canary: mỗi lần chạy chỉ thực hiện trên một đối tượng, đối tượng này chỉ được ghi nhận"];
          } else {
            try {
              const proposed = ev.proposed;
              planId = await ctx.tx(async (q) => {
                const plan = await createActionPlan(q, {
                  tenant_id: ctx.tenant.id,
                  actor_id: actor,
                  actor_name: `Quy tắc · ${r.name}`,
                  actor_kind: "rule",
                  kind: r.action_template.kind as ActionKind,
                  title: `${describeAction(r.action_template)}: ${ev.target_name ?? tid}`,
                  idempotency_key: key,
                  correlation_id: `corr_${key.replace(/[^\w-]/g, "_")}`,
                  request_id: ctx.requestId,
                  operations: [{ target_id: tid, op_kind: proposed.op_kind, before: proposed.before, desired: proposed.desired, expected_config_version: proposed.expected_config_version }],
                  now
                });
                await q.query("UPDATE action_plans SET summary = summary || $2::jsonb WHERE id = $1", [plan.plan_id, JSON.stringify({ rule_id: id, depends_on_sources: ev.depends_on_sources, data_gate: "passed", evaluated_at: now })]);
                await q.query("INSERT INTO rule_runs (id, tenant_id, rule_id, target_id, mode, result, reasons, action_plan_id, emergency_generation, occurred_at) VALUES ($1,$2,$3,$4,$5,'acted',$6,$7,$8,$9)", [newId("rr"), ctx.tenant.id, id, tid, r.mode, JSON.stringify(ev.reasons), plan.plan_id, em.generation, now]);
                await audit(q, ctx, { action: "automation_rule.acted", object_type: "automation_rule", object_id: id, summary: `Quy tắc "${r.name}" tạo lệnh ${plan.plan_id} cho ${ev.target_name ?? tid} (đang trong hàng đợi, chưa áp dụng)`, correlation_id: `corr_${key.replace(/[^\w-]/g, "_")}` });
                return plan.plan_id;
              });
              result = "acted";
              acted++;
            } catch (e) {
              if (!(e instanceof DomainError)) throw e;
              result = "blocked";
              reasons = [`${e.code}: ${e.message}`];
              planId = null;
            }
          }
        }
        if (result !== "acted") {
          await ctx.q("INSERT INTO rule_runs (id, tenant_id, rule_id, target_id, mode, result, reasons, action_plan_id, emergency_generation, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [newId("rr"), ctx.tenant.id, id, tid, r.mode, result, JSON.stringify(reasons), planId, em.generation, now]);
        }
        results.push({ target_id: tid, target_name: ev.target_name, result, result_label: RUN_RESULT_LABEL[result] ?? result, reasons, action_plan_id: planId, replayed, plan_state: result === "acted" ? "QUEUED" : null, conditions: ev.conditions, proposed: ev.proposed, policy_check: ev.policy_check, context: ev.context });
      }
      await ctx.q("UPDATE automation_rules SET last_evaluated_at = $2 WHERE id = $1", [id, now]);
      return {
        status: acted ? 202 : 200,
        body: {
          data: { rule_id: id, mode: r.mode, acted, results, revalidated_queue: revalidated, note_vi: acted ? "Lệnh đã vào hàng đợi; chỉ hiển thị đã áp dụng khi đối soát VERIFIED." : "Không có lệnh mới được gửi." },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });

  // ===== S27 Chính sách tự động =====
  app.get("/api/v1/automation-policies", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.read");
    const rows = await ctx.q<PolicyRow>("SELECT * FROM automation_policies ORDER BY policy_version DESC");
    const names = await userNames(ctx, rows.flatMap((p) => [p.created_by, p.approved_by]));
    const scope = await ctx.scopedAccountIds();
    const caps = await loadCapabilities(ctx);
    const accounts = await ctx.q<any>("SELECT id, name, provider, brand_id, connection_state, write_enabled, autonomy FROM ad_accounts ORDER BY provider, name");
    const brands = await ctx.q<{ id: string; name: string; parent_brand_id: string | null }>("SELECT id, name, parent_brand_id FROM brands ORDER BY name");
    const campaigns = await ctx.q<any>("SELECT e.id, e.name, e.account_id, e.daily_budget_minor::text AS daily_budget_minor FROM ad_entities e WHERE e.entity_type = 'campaign' AND e.daily_budget_minor IS NOT NULL AND ($1::text[] IS NULL OR e.account_id = ANY($1)) ORDER BY e.daily_budget_minor DESC, e.id", [scope]);
    const active = rows.find((p) => p.state === "active") ?? null;
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const spend = await ctx.q<{ account_id: string; d: string; v: string }>(
      "SELECT f.account_id, f.date::text AS d, sum(f.value)::text AS v FROM metric_facts f JOIN ad_entities e ON e.id = f.entity_id AND e.tenant_id = f.tenant_id WHERE e.entity_type = 'campaign' AND f.metric_key = 'spend' AND f.date BETWEEN $1::date AND $2::date AND ($3::text[] IS NULL OR f.account_id = ANY($3)) GROUP BY 1, 2 ORDER BY 2",
      [`${today.slice(0, 7)}-01`, today, scope]
    );
    return sendOk(reply, {
      items: rows.map((p) => ({
        ...policySummary(p)!,
        state_label: POLICY_STATE_LABEL[p.state] ?? p.state,
        created_by: p.created_by,
        created_by_name: p.created_by ? names.get(p.created_by)?.name ?? null : null,
        created_by_email: p.created_by ? names.get(p.created_by)?.email ?? null : null,
        approved_by: p.approved_by,
        approved_by_name: p.approved_by ? names.get(p.approved_by)?.name ?? null : null,
        approved_by_email: p.approved_by ? names.get(p.approved_by)?.email ?? null : null,
        approved_at: iso(p.approved_at),
        created_at: iso(p.created_at),
        updated_at: iso(p.updated_at),
        version: p.version,
        can_approve_reason: policyApproveReason(ctx, p)
      })),
      active_id: active?.id ?? null,
      accounts: accounts.map((a) => {
        const c = caps.get(a.id);
        return {
          ...a,
          in_user_scope: !scope || scope.includes(a.id),
          capability_checked_at: c?.checked_at ?? null,
          capability_expired: c?.expired ?? true,
          capabilities: Object.fromEntries(Object.keys(CAPABILITY_LABEL).map((k) => [k, c?.caps[k] ?? { state: "unknown", reason: "Chưa có snapshot capability" }]))
        };
      }),
      brands,
      actions: ACTION_KINDS.map((kind) => ({ kind, label: ACTION_KIND_LABEL[kind], capability: ACTION_CAPABILITY[kind], capability_label: CAPABILITY_LABEL[ACTION_CAPABILITY[kind]], levels: Object.fromEntries((["observation", "recommend", "bounded", "portfolio"] as AutonomyLevel[]).map((l) => [l, levelMode(l, kind)])) })),
      levels: (["observation", "recommend", "bounded", "portfolio"] as AutonomyLevel[]).map((key) => ({ key, label: AUTONOMY_LABEL[key], description: LEVEL_DESCRIPTION[key] })),
      campaigns,
      daily_spend: spend.map((s) => ({ account_id: s.account_id, date: s.d, spend_minor: minor(s.v) })),
      user_scope_account_ids: scope,
      forbidden_agent_fields: AGENT_FORBIDDEN_POLICY_FIELDS,
      can_manage: ctx.has("automation.manage"),
      can_approve: ctx.has("policy.approve"),
      four_eyes: ctx.tenant.four_eyes,
      me: { id: ctx.user.id, name: ctx.user.name, email: ctx.user.email },
      currency: ctx.tenant.currency
    }, await ctx.meta());
  });

  // Kiểm tra nháp chính sách (không ghi): lỗi, trường đã đổi, quy tắc sẽ bị chặn nếu duyệt
  app.post("/api/v1/automation-policies/validate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.read");
    const b = zPolicyBody.parse(req.body ?? {});
    const c = await checkPolicyBody(ctx, b);
    const rules = await loadRules(ctx);
    const targets = await loadTargets(ctx, [...new Set(rules.flatMap((r) => r.targets))]);
    const scope = new Set(b.account_ids);
    const impacted = rules.filter((r) => r.mode !== "disabled").map((r) => {
      const issues: string[] = [];
      if (!b.allowed_actions.includes(r.action_template.kind as ActionKind)) issues.push(`Không còn được phép ${ACTION_KIND_LABEL[r.action_template.kind as ActionKind]}`);
      const out = r.targets.filter((tid) => targets.get(tid) && !scope.has(targets.get(tid)!.account_id));
      if (out.length) issues.push(`${out.length} đối tượng ngoài phạm vi`);
      if (b.autonomy === "observation" || b.autonomy === "recommend") issues.push(`Cấp ${AUTONOMY_LABEL[b.autonomy]} không cho quy tắc tự thực thi`);
      return { rule_id: r.id, name: r.name, mode: r.mode, issues };
    }).filter((x) => x.issues.length);
    const errors = [
      ...c.forbidden_fields.map((f) => ({ code: "AGENT_FORBIDDEN", message: `Agent không được tự sửa ${f}` })),
      ...c.scope_errors.map((m) => ({ code: "SCOPE", message: m })),
      ...c.capability_errors.map((m) => ({ code: "CAPABILITY", message: m })),
      ...c.errors.map((m) => ({ code: "VALIDATION", message: m }))
    ];
    return sendOk(reply, { ok: errors.length === 0, errors, changed_fields: c.changed_fields, base_version: c.base_version, rules_affected: impacted }, await ctx.meta());
  });

  app.post("/api/v1/automation-policies", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.manage");
    return withIdempotency(req, reply, "POST /automation-policies", async () => {
      const b = zPolicyBody.parse(req.body ?? {});
      const c = await checkPolicyBody(ctx, b);
      throwPolicyCheck(c);
      const id = newId("pol");
      const limits = { ...b.limits };
      const result = await ctx.tx(async (q) => {
        const maxV = (await q.query<{ v: number | null }>("SELECT max(policy_version)::int AS v FROM automation_policies")).rows[0]?.v ?? 0;
        const version = maxV + 1;
        const agentNote = b.proposed_by?.kind === "agent" ? ` (đề xuất bởi agent ${b.proposed_by.agent_name ?? "AI"}, người gửi ${ctx.user.name})` : "";
        await q.query(
          `INSERT INTO automation_policies (id, tenant_id, name, policy_version, autonomy, scope, allowed_actions, limits, state, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'shadow',$9,$10,$10)`,
          [id, ctx.tenant.id, b.name, version, b.autonomy, JSON.stringify({ account_ids: [...new Set(b.account_ids)] }), [...new Set(b.allowed_actions)], JSON.stringify(limits), ctx.user.id, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "automation_policy.created", object_type: "automation_policy", object_id: id, summary: `Tạo chính sách v${version} cấp ${AUTONOMY_LABEL[b.autonomy]} ở chế độ chạy bóng, chờ duyệt${agentNote}. Trường đổi: ${c.changed_fields.join(", ") || "không"}`, after_hash: hashPayload({ autonomy: b.autonomy, actions: b.allowed_actions, scope: b.account_ids, limits }) });
        await outbox(q, ctx, "policy.created", id, { id, policy_version: version, state: "shadow" });
        return { version };
      });
      return { status: 201, body: { data: { id, policy_version: result.version, state: "shadow", state_label: POLICY_STATE_LABEL.shadow, changed_fields: c.changed_fields, note_vi: "Chính sách mới chưa có hiệu lực. Chạy mô phỏng rồi gửi người có quyền phê duyệt." }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Mô phỏng: áp chính sách lên quyết định gần đây, so với chính sách đang áp dụng; không ghi gì
  app.post("/api/v1/automation-policies/:id/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("automation.read");
    const { id } = req.params as { id: string };
    const p = (await ctx.q<PolicyRow>("SELECT * FROM automation_policies WHERE id = $1", [id]))[0];
    if (!p) throw new DomainError("NOT_FOUND");
    const candidate = toAutonomyPolicy(p);
    const active = await loadActivePolicy(ctx);
    const activeP = active ? toAutonomyPolicy(active) : null;
    const since = new Date(ctx.now().getTime() - 30 * 86_400_000).toISOString();
    const scope = await ctx.scopedAccountIds();
    const ops = await ctx.q<any>(
      `SELECT o.id, o.op_kind AS kind, o.account_id, o.target_id, e.name AS target_name, o.before_json, o.desired_json, o.created_at, 'operation' AS source, p.title
       FROM action_operations o JOIN action_plans p ON p.id = o.plan_id AND p.tenant_id = o.tenant_id LEFT JOIN ad_entities e ON e.id = o.target_id AND e.tenant_id = o.tenant_id
       WHERE o.created_at >= $1 AND ($2::text[] IS NULL OR o.account_id = ANY($2)) ORDER BY o.created_at DESC LIMIT 60`,
      [since, scope]
    );
    const recs = await ctx.q<any>(
      `SELECT r.id, r.kind, r.account_id, r.target_id, e.name AS target_name, r.before_json, r.after_json AS desired_json, r.created_at, 'recommendation' AS source, r.title
       FROM recommendations r LEFT JOIN ad_entities e ON e.id = r.target_id AND e.tenant_id = r.tenant_id
       WHERE r.created_at >= $1 AND ($2::text[] IS NULL OR r.account_id = ANY($2)) ORDER BY r.created_at DESC LIMIT 60`,
      [since, scope]
    );
    const decide = (pol: AutonomyPolicy | null, it: any) => {
      if (!pol) return { decision: "blocked", violations: ["Không có chính sách"] };
      const before = it.before_json?.daily_budget_minor !== undefined ? BigInt(String(it.before_json.daily_budget_minor)) : undefined;
      const after = it.desired_json?.daily_budget_minor !== undefined ? BigInt(String(it.desired_json.daily_budget_minor)) : undefined;
      const action = (it.kind === "REALLOCATE_BUDGET" && it.source === "operation" ? "REALLOCATE_BUDGET" : it.kind) as ActionKind;
      const ev = evaluatePolicy({ policy: pol, action, account_id: it.account_id, before_daily_minor: before, after_daily_minor: after, now: ctx.now(), local_hour: localHour(new Date(it.created_at), ctx.tenant.timezone), actor_kind: "rule" });
      const decision = !ev.allowed ? "blocked" : ev.requires_approval ? "needs_approval" : "auto";
      return { decision, violations: ev.violations.map((v) => v.message_vi) };
    };
    const items = [...ops, ...recs].map((it) => {
      const cand = decide(candidate, it);
      const cur = decide(activeP, it);
      return { source: it.source, id: it.id, title: it.title, kind: it.kind, kind_label: ACTION_KIND_LABEL[it.kind as ActionKind] ?? it.kind, account_id: it.account_id, target_id: it.target_id, target_name: it.target_name, before: it.before_json, desired: it.desired_json, created_at: iso(it.created_at), decision: cand.decision, violations: cand.violations, active_decision: cur.decision, changed: cand.decision !== cur.decision };
    });
    const count = (k: string) => items.filter((x) => x.decision === k).length;
    // Mức phơi nhiễm ngân sách: mức tăng tối đa một lần nếu mọi chiến dịch trong phạm vi cùng tăng
    const camps = await ctx.q<{ id: string; name: string; account_id: string; b: string }>("SELECT id, name, account_id, daily_budget_minor::text AS b FROM ad_entities WHERE entity_type = 'campaign' AND daily_budget_minor IS NOT NULL AND account_id = ANY($1)", [candidate.account_scope]);
    let maxIncrease = 0n;
    const overCeiling: { id: string; name: string; daily_budget_minor: string }[] = [];
    for (const c of camps) {
      const b = BigInt(c.b);
      if (b > candidate.max_daily_budget_minor) overCeiling.push({ id: c.id, name: c.name, daily_budget_minor: c.b });
      const byPct = (b * BigInt(Math.round(candidate.max_delta_pct * 10000))) / 10000n;
      const room = candidate.max_daily_budget_minor > b ? candidate.max_daily_budget_minor - b : 0n;
      maxIncrease += byPct < room ? byPct : room;
    }
    const rules = await loadRules(ctx);
    const rTargets = await loadTargets(ctx, [...new Set(rules.flatMap((r) => r.targets))]);
    const scopeSet = new Set(candidate.account_scope);
    const rulesBlocked = rules.filter((r) => ruleMayMutate(r.mode)).filter((r) => !candidate.allowed_actions.includes(r.action_template.kind as ActionKind) || r.targets.some((t) => rTargets.get(t) && !scopeSet.has(rTargets.get(t)!.account_id)) || candidate.autonomy === "observation" || candidate.autonomy === "recommend").map((r) => ({ rule_id: r.id, name: r.name, mode: r.mode }));
    return sendOk(reply, {
      policy_id: id,
      policy_version: p.policy_version,
      compared_with_version: active?.policy_version ?? null,
      mutated: false,
      window_days: 30,
      summary: { total: items.length, auto: count("auto"), needs_approval: count("needs_approval"), blocked: count("blocked"), changed: items.filter((x) => x.changed).length },
      items,
      budget_exposure: { campaigns_in_scope: camps.length, max_one_step_increase_per_day_minor: maxIncrease.toString(), over_ceiling: overCeiling },
      rules_would_block: rulesBlocked,
      note_vi: "Mô phỏng áp chính sách lên các quyết định 30 ngày gần đây. Không gửi lệnh và không thay đổi chính sách đang áp dụng."
    }, await ctx.meta());
  });

  app.post("/api/v1/automation-policies/:id/approve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("policy.approve");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /automation-policies/${id}/approve`, async () => {
      const b = z.strictObject({ version: z.number().int().optional(), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const p = (await ctx.q<PolicyRow>("SELECT * FROM automation_policies WHERE id = $1", [id]))[0];
      if (!p) throw new DomainError("NOT_FOUND");
      if (b.version !== undefined && p.version !== b.version) throw new DomainError("CONFLICT");
      if (!["draft", "shadow", "awaiting_approval"].includes(p.state)) throw new DomainError("CONFLICT", `Chính sách đang ở trạng thái ${POLICY_STATE_LABEL[p.state] ?? p.state}, không duyệt được`);
      if (ctx.tenant.four_eyes && p.created_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Chính sách bốn mắt: người duyệt phải khác người tạo chính sách");
      const pol = toAutonomyPolicy(p);
      // Người duyệt cũng không được duyệt phạm vi vượt quyền của chính mình
      const approverScope = await ctx.scopedAccountIds();
      if (approverScope && pol.account_scope.some((a) => !approverScope.includes(a))) throw new DomainError("TENANT_FORBIDDEN", "Phạm vi chính sách vượt phạm vi quyền của người duyệt");
      // Kiểm tra lại capability tại thời điểm duyệt (snapshot có thể đã đổi)
      const caps = await loadCapabilities(ctx);
      const capErrors: string[] = [];
      for (const a of pol.allowed_actions) for (const acc of pol.account_scope) {
        const st = caps.get(acc)?.caps[ACTION_CAPABILITY[a]]?.state ?? "unknown";
        if (st !== "supported") capErrors.push(`${acc}: ${ACTION_CAPABILITY[a]} (${st})`);
      }
      if (capErrors.length) throw new DomainError("CAPABILITY_UNAVAILABLE", `Không duyệt được: capability không còn hỗ trợ ${capErrors.join("; ")}`, { details: { capability_errors: capErrors } });
      const rules = await loadRules(ctx);
      const rTargets = await loadTargets(ctx, [...new Set(rules.flatMap((r) => r.targets))]);
      const scopeSet = new Set(pol.account_scope);
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const upd = await q.query("UPDATE automation_policies SET state = 'active', approved_by = $2, approved_at = $3, updated_at = $3, version = version + 1 WHERE id = $1 AND state IN ('draft','shadow','awaiting_approval') RETURNING id", [id, ctx.user.id, now]);
        if (!upd.rows.length) throw new DomainError("CONFLICT");
        const retired = await q.query<{ id: string; policy_version: number }>("UPDATE automation_policies SET state = 'retired', updated_at = $2, version = version + 1 WHERE state = 'active' AND id <> $1 RETURNING id, policy_version", [id, now]);
        // Quy tắc đang chạy thật nhưng không còn được chính sách mới cho phép → bị chặn, nhả quyền controller
        const blocked: { rule_id: string; name: string; reason: string }[] = [];
        for (const r of rules.filter((x) => ruleMayMutate(x.mode))) {
          const reasons: string[] = [];
          if (pol.autonomy === "observation" || pol.autonomy === "recommend") reasons.push(`cấp ${AUTONOMY_LABEL[pol.autonomy]}`);
          if (!pol.allowed_actions.includes(r.action_template.kind as ActionKind)) reasons.push(`không cho phép ${ACTION_KIND_LABEL[r.action_template.kind as ActionKind]}`);
          if (r.targets.some((t) => rTargets.get(t) && !scopeSet.has(rTargets.get(t)!.account_id))) reasons.push("đối tượng ngoài phạm vi");
          if (!reasons.length) continue;
          const reason = `Chính sách v${p.policy_version} ${reasons.join(", ")}`;
          await q.query("UPDATE automation_rules SET mode = 'blocked', blocked_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1", [r.id, reason, now]);
          await q.query("UPDATE ad_entities SET automation_owner = 'human', updated_at = $2 WHERE automation_owner = $1", [`rule:${r.id}`, now]);
          blocked.push({ rule_id: r.id, name: r.name, reason });
        }
        await q.query("UPDATE automation_rules SET policy_id = $1 WHERE mode <> 'disabled'", [id]);
        await audit(q, ctx, { action: "automation_policy.approved", object_type: "automation_policy", object_id: id, summary: `Duyệt chính sách v${p.policy_version} (${AUTONOMY_LABEL[p.autonomy]}); thay thế ${retired.rows.map((x) => `v${x.policy_version}`).join(", ") || "không có"}${blocked.length ? `; ${blocked.length} quy tắc bị chặn` : ""}${b.reason ? `. Ghi chú: ${b.reason}` : ""}`, after_hash: hashPayload({ id, autonomy: p.autonomy, actions: p.allowed_actions, scope: p.scope, limits: p.limits }) });
        await outbox(q, ctx, "policy.activated", id, { id, policy_version: p.policy_version, retired: retired.rows.map((x) => x.id) });
        return { retired: retired.rows.map((x) => x.id), rules_blocked: blocked };
      });
      return { status: 200, body: { data: { id, state: "active", state_label: POLICY_STATE_LABEL.active, policy_version: p.policy_version, ...out }, meta: await ctx.meta() } };
    }, { required: true });
  });
}
