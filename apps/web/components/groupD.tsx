"use client";
/**
 * Kiểu và thành phần dùng chung cho nhóm D: S05 KPI và ngân sách, S25 Nhập và phân rã KPI,
 * S12 Trung tâm cảnh báo, S15 Điều phối ngân sách, S28 Mô phỏng phân bổ ngân sách.
 */
import * as React from "react";
import Link from "next/link";
import { ArrowDown, ArrowRight, Lock, Unlock } from "lucide-react";
import { OperationStateBadge, PlatformIcon, StatusBadge, Toggle, cn, type Tone } from "@taki/design-system";
import { dateTime, money, number, percent } from "@/lib/format";

// ---------- Định dạng ----------

export const CHANNELS = ["meta", "tiktok", "google"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABEL: Record<string, string> = { meta: "Meta", tiktok: "TikTok", google: "Google" };
export const CHANNEL_COLOR: Record<string, string> = { meta: "#0866FF", tiktok: "#14B8C4", google: "#34A853" };

export function signedMoney(v: string | null | undefined): string {
  if (v === null || v === undefined) return "N/A";
  const n = BigInt(v);
  if (n === 0n) return "0";
  return `${n > 0n ? "+" : "-"}${money((n < 0n ? -n : n).toString())}`;
}
export function ratioPct(v: number | null | undefined, digits = 1): string {
  return percent(v ?? null, digits);
}
/** Giá trị theo đơn vị KPI. */
export function unitValue(v: string | number | null | undefined, unit: string): string {
  if (v === null || v === undefined || v === "") return "N/A";
  if (unit === "money") return money(String(v));
  if (unit === "ratio") return percent(Number(v), 1);
  if (unit === "days") return `${number(Number(v))} ngày`;
  return number(Number(v));
}
export function toVnd(v: string | null | undefined): number {
  return v === null || v === undefined || v === "" ? 0 : Number(v);
}

// ---------- Tông trạng thái ----------

export function goalTone(state: string): Tone {
  return state === "active" ? "success" : state === "approved" ? "info" : state === "validated" ? "info" : state === "draft" ? "pending" : "neutral";
}
export function metricTone(status: string): Tone {
  return status === "on_track" || status === "within" ? "success" : status === "at_risk" ? "warning" : status === "off_track" || status === "over" ? "danger" : "neutral";
}
export function constraintTone(status: string): Tone {
  return status === "ok" ? "success" : status === "warning" ? "warning" : status === "blocked" ? "danger" : "info";
}
export const CONSTRAINT_LABEL: Record<string, string> = { ok: "Đạt", warning: "Cần lưu ý", blocked: "Chặn", info: "Tham khảo" };
export const CONFIDENCE_TONE: Record<string, Tone> = { high: "success", medium: "warning", low: "danger", unverified: "neutral" };

export function alertTone(state: string): Tone {
  return state === "open" ? "danger" : state === "acknowledged" ? "warning" : state === "investigating" ? "info" : state === "snoozed" ? "pending" : "success";
}
export function SeverityBadge({ severity }: { severity: string }) {
  const tone: Tone = severity === "P1" ? "danger" : severity === "P2" ? "warning" : "info";
  const label = severity === "P1" ? "Nghiêm trọng" : severity === "P2" ? "Cao" : "Trung bình";
  return <StatusBadge tone={tone} icon={false} title={`${severity}: ${label}`} className="font-bold">{severity}</StatusBadge>;
}
export const SEVERITY_LABEL: Record<string, string> = { P1: "P1 · Nghiêm trọng", P2: "P2 · Cao", P3: "P3 · Trung bình" };

export function scenarioTone(state: string): Tone {
  return state === "verified" ? "success" : state === "partial" ? "warning" : state === "rejected" ? "danger" : state === "awaiting_approval" ? "pending" : state === "approved" || state === "executing" ? "info" : "neutral";
}
export function planTone(state: string): Tone {
  return state === "verified" ? "success" : state === "partial" || state === "reconciling" || state === "pending_review" ? "warning" : state === "failed" || state === "blocked" ? "danger" : state === "cancelled" ? "neutral" : "info";
}

// ---------- Kiểu dữ liệu: KPI ----------

export interface GoalPlanSummary {
  id: string; name: string; scope_brand_id: string | null; period_start: string; period_end: string; state: string; state_label: string; plan_version: number; approved_version: number | null;
  owner_id: string | null; owner_name: string | null; approved_by: string | null; approved_by_name: string | null; effective_from: string | null; supersedes_id: string | null; natural_input: string | null;
  revenue_target_minor: string | null; budget_ceiling_minor: string | null; feasible: boolean | null; created_at: string; updated_at: string; version: number;
}
export interface Decomposition {
  required_new_customers: number; required_qualified_leads: number; cost_per_qualified_lead_ceiling_minor: string | null; cost_per_customer_budget_minor: string | null; cpa_ceiling_minor: string;
  qualified_lead_cost_ceiling_from_cpa_minor: string | null; expected_contribution_before_ads_minor: string; expected_contribution_after_ads_minor: string; budget_scale_allowed: boolean;
}
export interface FeasibilityIssue { code: string; severity: "error" | "warning"; message_vi: string }
export interface Step { key: string; label: string; formula_vi: string; value: string | number | null; unit: string; inputs: { label: string; value: string; unit: string }[] }
export interface GoalScenario {
  key: string; label: string; close_rate: number; aov_minor: string; budget_minor: string; required_new_customers: number; required_qualified_leads: number; cost_per_qualified_lead_ceiling_minor: string | null;
  cpa_ceiling_minor: string; feasible: boolean; forecast_qualified_leads: number | null; forecast_new_customers: number | null; forecast_revenue_minor: string | null; attainment: number | null;
}
export interface GoalMetricRow {
  id: string; metric_key: string; label: string; unit: string; direction: string; cumulative: boolean; formula_vi: string | null; target: string | number; floor: string | null; ceiling: string | null;
  actual: string | number | null; attainment: number | null; expected_pace: number | null; status: string; status_label: string; basis: string; basis_label: string; source_id: string | null; source_name: string | null;
  source_status: string | null; priority: number; tolerance: number;
}
export interface GoalDetail {
  plan: GoalPlanSummary & { assumptions: Record<string, any>; payload_hash: string };
  period: { start: string; end: string; days_total: number; days_elapsed: number; pace: number; started: boolean; actual_end: string | null; reference: { start: string; end: string } };
  assumptions_valid: boolean;
  assumption_errors: Record<string, string>;
  decomposition: Decomposition | null;
  steps: Step[];
  feasibility: { feasible: boolean; issues: FeasibilityIssue[]; activation_reasons: string[]; can_activate: boolean };
  cards: null | { revenue_target_minor: string; revenue_change_vs_prev_plan: number | null; new_customers_target: number; new_customers_change_vs_prev_plan: number | null; budget_minor: string; budget_change_vs_prev_plan: number | null; prev_plan: { id: string; name: string } | null };
  metrics: GoalMetricRow[];
  raw_leads: number | null;
  projection: null | { method_vi: string; revenue_minor: string; attainment: number; gap_minor: string; days_elapsed: number; days_total: number };
  efficiency_forecast: null | { method_vi: string; observed_cost_per_qualified_lead_minor: string | null; revenue_minor: string | null; attainment: number | null };
  scenarios: GoalScenario[];
  constraints: { rank: number; key: string; label: string; status: string; detail: string; source: string }[];
  assumptions: { key: string; label: string; unit: string; value: string | number; observed: string | number | null; observed_basis: string; source: string; confidence: string; confidence_label: string; derived_confidence: string; note: string | null }[];
  by_channel: { provider: string; spend_minor: string; raw_leads: number; qualified_leads: number; new_customers: number; revenue_internal_minor: string; cost_per_qualified_lead_minor: string | null; cost_per_new_customer_minor: string | null; planned_minor: string | null }[];
  allocation_baseline: { id: string; name: string } | null;
  versions: GoalPlanSummary[];
  history: { action: string; summary: string; actor_name: string | null; at: string; object_id: string }[];
  approvals: { id: string; decision: string; reason: string | null; actor_name: string | null; revoked: boolean; created_at: string; matches_current: boolean }[];
  sources: { id: string; name: string; status: string; connector_type: string; watermark: string | null }[];
  permissions: { can_manage: boolean; can_approve: boolean };
  action_reasons: { validate: string | null; approve: string | null; activate: string | null; edit: string | null };
}
export interface GoalOptions {
  today: string;
  periods: { key: string; label: string }[];
  sources: { id: string; name: string; status: string; connector_type: string; watermark: string | null }[];
  brands: { id: string; name: string; parent_brand_id: string | null }[];
  metric_defs: { key: string; label: string; unit: string; direction: string; basis: string; priority: number; formula_vi: string; allowed_basis: string[]; basis_label: string }[];
  basis_options: { key: string; label: string }[];
  default_metrics: { metric_key: string; basis: string; source_id: string | null; priority: number }[];
  default_assumptions: Record<string, any> | null;
  default_from_plan: { id: string; name: string } | null;
  observed: { period: { start: string; end: string }; aov_minor: string | null; close_rate: number | null; contribution_margin: number | null; cost_per_qualified_lead_minor: string | null; cost_per_new_customer_minor: string | null; raw_leads: number; qualified_leads: number; new_customers: number; revenue_net_minor: string; spend_minor: string };
  can_create: boolean;
}
export interface PreviewResult {
  decomposition: Decomposition; steps: Step[]; feasibility: { feasible: boolean; issues: FeasibilityIssue[] }; scenarios: GoalScenario[]; variation: { close_rate_pct: number; aov_pct: number };
  observed: { period: { start: string; end: string }; cost_per_qualified_lead_minor: string | null; aov_minor: string | null; close_rate: number | null; contribution_margin: number | null; raw_leads: number; qualified_leads: number };
  warnings: string[]; mutated: boolean; note_vi: string;
}
export interface ParseResult {
  understood: { key: string; label: string; value: string }[]; unclear: string[]; derived: { key: string; label: string; value: string; formula_vi: string }[]; period: string | null;
  assumptions_draft: Record<string, string | number>; preview: null | { required_new_customers: number; required_qualified_leads: number; cost_per_qualified_lead_ceiling_minor: string | null }; mutated: boolean; note_vi: string;
}

// ---------- Kiểu dữ liệu: cảnh báo ----------

export interface AlertItem {
  id: string; fingerprint: string; rule_id: string | null; title: string; summary: string; severity: "P1" | "P2" | "P3"; category: string; category_label: string; state: string; state_label: string; count: number;
  first_seen: string; last_seen: string; snoozed_until: string | null; resolution_reason: string | null; account_id: string | null; account_name: string | null; provider: string | null; brand_id: string | null;
  entity_id: string | null; entity_name: string | null; entity_href: string | null; assignee_id: string | null; assignee_name: string | null; assignee_email: string | null; caused_by_alert_id: string | null;
  caused_by_title: string | null; effects_open: number; version: number;
}
export interface AlertList {
  items: AlertItem[];
  counts: { by_severity: Record<string, number>; by_category: Record<string, number>; by_state: Record<string, number>; total_active: number; total: number };
  trend: { date: string; active: number; new: number }[];
  assignees: { id: string; name: string; email: string; role_labels: string[] }[];
  can_manage: boolean;
}
export type AlertAction = "acknowledge" | "assign" | "investigate" | "snooze" | "resolve" | "reopen";
export interface AlertDetail extends AlertItem {
  evidence: { label: string; value: string | null; ref: string | null; href: string | null }[];
  diagnosis: { observed_facts: string[]; hypotheses: string[]; evidence_refs: string[]; missing_evidence: string[]; confidence_reason: string | null; recommended_next_step: string | null };
  timeline: { at: string | null; text: string; actor: string | null }[];
  cause: null | { id: string; title: string; severity: string; state: string; state_label: string };
  effects: { id: string; title: string; severity: string; state: string; state_label: string; count: number }[];
  related_recommendations: { id: string; title: string; state: string; blocked_reason: string | null; href: string }[];
  account: null | { id: string; name: string; provider: string; connection_state: string };
  assignee: null | { id: string; name: string; email: string; phone_masked: string | null };
  assignable: { id: string; name: string; email: string; role_labels: string[] }[];
  self_verify: { possible: boolean; ok: boolean; checks: { label: string; ok: boolean; detail: string }[] };
  source_href: string | null;
  audit: { action: string; summary: string; actor_name: string | null; at: string }[];
  action_reasons: Record<AlertAction, string | null>;
  max_snooze_days: number;
  note_vi: string;
}

// ---------- Kiểu dữ liệu: điều phối ----------

export interface Interval { low: number; mid: number; high: number }
export interface Forecast {
  method_vi: string; margin: number; new_customers: Interval; revenue_minor: { low: string; mid: string; high: string }; roas_internal: { low: number; high: number } | null;
  by_channel: { provider: string; allocation_minor: string; cost_per_new_customer_minor: string | null; new_customers: Interval | null; revenue_minor: { low: string; mid: string; high: string } | null }[];
  capacity: { customers: number | null; status: string; exceed_by: number | null; note_vi: string }; incomplete: boolean; total_minor: string; stats_period: { start: string; end: string };
}
export interface ScenarioSummary {
  id: string; name: string; scenario_version: number; state: string; state_label: string; plan_id: string | null; envelope_id: string; vector: Record<string, string>; total_minor: string; shares: Record<string, number | null>;
  constraints: { total_minor?: string; min?: Record<string, string>; max?: Record<string, string>; test_reserve_minor?: string; locked?: Record<string, string> }; assumptions: Record<string, any>;
  payload_hash: string; action_plan_id: string | null; created_by: string | null; created_by_name: string | null; created_at: string; updated_at: string; version: number; forecast?: Forecast;
}
export interface EnvelopeView {
  id: string; name: string; period_start: string; period_end: string; ceiling_minor: string; actual_spend_minor: string; committed_forecast_minor: string; reserved_minor: string; safety_buffer_minor: string;
  available_minor: string; remaining_minor: string; spent_ratio: number | null; remaining_days: number; currency: string; forecast_reliable: boolean;
}
export interface SagaOperation {
  id: string; seq: number; target_id: string; target_name: string; account_name: string | null; provider: string; op_kind: string; before_minor: string | null; desired_minor: string | null; delta_minor: string | null;
  direction: "decrease" | "increase" | null; state: string; state_label: string; error_code: string | null; error_message: string | null; provider_receipt: string | null; submitted_at: string | null; verified_at: string | null;
}
export interface SagaPlan {
  id: string; title: string; kind: string; saga: boolean; proposal_id: string | null; state: string; state_label: string; summary: Record<string, any>; message: string | null; created_at: string; updated_at: string;
  applied_delta_minor: string; saga_state: string; remaining_steps: { target_id: string; before_minor: string; after_minor: string }[]; operations: SagaOperation[]; scenario?: { id: string; name: string } | null;
}
export interface ChannelStat { provider: string; spend_minor: string; new_customers: number; revenue_minor: string; qualified_leads: number; raw_leads: number; cost_per_new_customer_minor: string | null; cost_per_qualified_lead_minor: string | null }
export interface AllocationOverview {
  period?: { start: string; end: string; key: string };
  envelope: EnvelopeView | null;
  plan?: { id: string | null; name: string | null; gate_reason: string | null };
  channels: (ChannelStat & { spend_share: number | null; current_minor: string | null; proposed_minor: string | null; delta_minor: string | null; min_minor: string | null; max_minor: string | null; locked: boolean; active_daily_budget_minor: string; active_campaigns: number; forecast_current: Interval | null; forecast_proposed: Interval | null })[];
  baseline: (ScenarioSummary & { forecast: Forecast | null }) | null;
  proposed: (ScenarioSummary & { forecast: Forecast | null; validation_errors: string[] }) | null;
  forecast_change_mid?: number | null;
  scenarios: ScenarioSummary[];
  test_reserve_minor?: string | null;
  test_reserve_share?: number | null;
  latest_saga: SagaPlan | null;
  approvers?: { id: string; name: string; email: string }[];
  can_manage: boolean;
  can_approve: boolean;
  full_scope?: boolean;
}
export interface PlanPreview {
  remaining_days: number; policy: { version: number; max_delta_pct: number; max_daily_budget_minor: string } | null; assumption_vi: string;
  steps: { channel: string; target_id: string; target_name: string; account_id: string; account_name: string; before_minor: string; after_minor: string; delta_minor: string; config_version: number; capped: boolean; cap_reason: string | null }[];
  ineligible: { target_id: string; name: string; channel: string; account_name: string; reason: string }[];
  channels: { channel: string; monthly_delta_minor: string; requested_daily_delta_minor: string; applied_daily_delta_minor: string; unapplied_daily_delta_minor: string; applied_period_minor: string; eligible_count: number; ineligible_count: number; no_eligible: boolean }[];
}
export interface ScenarioDetail {
  scenario: ScenarioSummary & { forecast: Forecast };
  baseline: (ScenarioSummary & { forecast: Forecast }) | null;
  compare: (ScenarioSummary & { forecast: Forecast })[];
  envelope: EnvelopeView;
  plan: { id: string | null; name: string | null; gate_reason: string | null };
  channel_stats: ChannelStat[];
  validation_errors: string[];
  warnings: string[];
  capacity: { customers: number | null; verified_claims: { subject: string; value: string }[]; products: { id: string; name: string; capacity_daily: number | null; inventory: number | null }[] };
  plan_preview: PlanPreview | null;
  approvals: { id: string; decision: string; reason: string | null; actor_name: string | null; revoked: boolean; created_at: string; matches_current: boolean }[];
  action_plan: SagaPlan | null;
  audit: { action: string; summary: string; actor_name: string | null; at: string }[];
  approvers: { id: string; name: string; email: string }[];
  action_reasons: { edit: string | null; create: string | null; simulate: string | null; submit: string | null; approve: string | null; reject: string | null };
  four_eyes: boolean;
}

// ---------- Cây phân rã KPI ----------

interface TreeNode { label: string; value: string; formula?: string; tone?: "root" | "normal" | "danger" }

function TreeBox({ n }: { n: TreeNode }) {
  return (
    <div className={cn("min-w-0 rounded-lg border px-3 py-2.5", n.tone === "root" ? "border-primary/40 bg-primary-soft" : n.tone === "danger" ? "border-danger/40 bg-danger-soft" : "border-border bg-surface")}>
      <p className="text-xs text-muted">{n.label}</p>
      <p className={cn("text-lg font-bold tabular-nums", n.tone === "danger" ? "text-danger" : "text-navy")}>{n.value}</p>
      {n.formula ? <p className="mt-0.5 text-[11px] leading-snug text-muted">{n.formula}</p> : null}
    </div>
  );
}

/** Cây phân rã: doanh thu → khách mới theo AOV → lead đạt theo tỷ lệ chốt → chi phí lead đạt trần (và CPA trần, đóng góp). */
export function KpiTree({ revenue, aov, closeRate, budget, d }: { revenue: string; aov: string; closeRate: number; budget: string; d: Decomposition }) {
  const cpaNeg = BigInt(d.cpa_ceiling_minor) <= 0n;
  const chain: TreeNode[] = [
    { label: "Doanh thu mục tiêu", value: money(revenue), tone: "root" },
    { label: "Khách mới cần có", value: number(d.required_new_customers), formula: `= ${money(revenue)} ÷ ${money(aov)} (AOV)` },
    { label: "Lead đạt cần có", value: number(d.required_qualified_leads), formula: `= ${number(d.required_new_customers)} khách ÷ ${percent(closeRate, 1)} (tỷ lệ chốt)` },
    { label: "Chi phí lead đạt trần", value: d.cost_per_qualified_lead_ceiling_minor ? `${money(d.cost_per_qualified_lead_ceiling_minor)}/lead` : "N/A", formula: `= ${money(budget)} ngân sách ÷ ${number(d.required_qualified_leads)} lead đạt` }
  ];
  const side: TreeNode[] = [
    { label: "CPA trần kế hoạch", value: money(d.cpa_ceiling_minor), formula: "AOV × biên đóng góp − phần giữ lại mỗi khách", tone: cpaNeg ? "danger" : "normal" },
    { label: "Đóng góp sau ads dự kiến", value: money(d.expected_contribution_after_ads_minor), formula: `Đóng góp trước ads ${money(d.expected_contribution_before_ads_minor)} − ngân sách`, tone: BigInt(d.expected_contribution_after_ads_minor) < 0n ? "danger" : "normal" }
  ];
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <ol className="space-y-1.5" aria-label="Chuỗi phân rã KPI">
        {chain.map((n, i) => (
          <li key={n.label}>
            <TreeBox n={n} />
            {i < chain.length - 1 ? <ArrowDown className="mx-auto my-0.5 h-4 w-4 text-muted" aria-hidden /> : null}
          </li>
        ))}
      </ol>
      <div className="hidden items-center lg:flex" aria-hidden>
        <ArrowRight className="h-5 w-5 text-muted" />
      </div>
      <div className="space-y-3">
        {side.map((n) => <TreeBox key={n.label} n={n} />)}
        <p className="text-xs text-muted">
          Lead đạt là lead đã qualify trong CRM, không phải lead thô. {d.budget_scale_allowed ? "CPA trần dương: có thể dùng làm căn cứ điều phối khi kế hoạch được duyệt." : "Không dùng làm căn cứ tăng ngân sách: kế hoạch chưa khả thi hoặc CPA trần không dương."}
        </p>
      </div>
    </div>
  );
}

// ---------- Bảng phương án KPI ----------

export function GoalScenarioTable({ scenarios, targetMinor }: { scenarios: GoalScenario[]; targetMinor: string }) {
  if (!scenarios.length) return <p className="text-sm text-muted">Chưa đủ giả định hợp lệ để so sánh phương án.</p>;
  const rows: { label: string; cell: (s: GoalScenario) => React.ReactNode }[] = [
    { label: "Tỷ lệ chốt", cell: (s) => percent(s.close_rate, 1) },
    { label: "AOV", cell: (s) => money(s.aov_minor) },
    { label: "Ngân sách", cell: (s) => money(s.budget_minor) },
    { label: "Lead đạt cần có", cell: (s) => number(s.required_qualified_leads) },
    { label: "Chi phí lead đạt trần", cell: (s) => money(s.cost_per_qualified_lead_ceiling_minor) },
    { label: "Dự báo doanh thu", cell: (s) => money(s.forecast_revenue_minor) },
    { label: "Độ khả thi so với mục tiêu", cell: (s) => <StatusBadge tone={s.attainment === null ? "neutral" : s.attainment >= 0.95 ? "success" : s.attainment >= 0.8 ? "warning" : "danger"}>{percent(s.attainment, 0)}</StatusBadge> }
  ];
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-sm">
        <caption className="sr-only">So sánh ba phương án giả định cho mục tiêu {money(targetMinor)}</caption>
        <thead>
          <tr className="bg-table-head text-left text-xs text-navy">
            <th className="px-3 py-2 font-semibold">Chỉ tiêu</th>
            {scenarios.map((s) => (
              <th key={s.key} className={cn("px-3 py-2 text-right font-semibold", s.key === "base" && "text-primary")}>
                {s.label}
                {s.key === "base" ? <span className="ml-1 text-[10px] font-normal">(khuyến nghị)</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.label}>
              <td className="px-3 py-2 text-muted">{r.label}</td>
              {scenarios.map((s) => <td key={s.key} className="px-3 py-2 text-right font-semibold tabular-nums text-navy">{r.cell(s)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- Thanh trượt phân bổ ----------

export interface SliderChannel { key: Channel; min: number; max: number }

/** Cân bằng lại các kênh không khoá để giữ tổng không đổi; kênh khoá giữ nguyên giá trị. */
export function rebalance(vec: Record<Channel, number>, ch: Channel, wanted: number, locked: Channel[], limits: SliderChannel[], keepTotal: boolean): Record<Channel, number> {
  const lim = Object.fromEntries(limits.map((l) => [l.key, l])) as Record<Channel, SliderChannel>;
  const target = Math.min(lim[ch].max, Math.max(lim[ch].min, Math.round(wanted / 100_000) * 100_000));
  if (!keepTotal) return { ...vec, [ch]: target };
  const delta = target - vec[ch];
  if (delta === 0) return vec;
  const others = CHANNELS.filter((c) => c !== ch && !locked.includes(c));
  const room = (c: Channel) => (delta > 0 ? vec[c] - lim[c].min : lim[c].max - vec[c]);
  const cap = others.reduce((s, c) => s + Math.max(0, room(c)), 0);
  const absorb = Math.min(Math.abs(delta), cap);
  if (absorb <= 0) return vec;
  const out = { ...vec };
  let remaining = absorb;
  others.forEach((c, i) => {
    const r = Math.max(0, room(c));
    let take = i === others.length - 1 ? remaining : Math.round((absorb * r) / cap / 100_000) * 100_000;
    take = Math.min(take, r, remaining);
    out[c] += delta > 0 ? -take : take;
    remaining -= take;
  });
  out[ch] = vec[ch] + Math.sign(delta) * (absorb - remaining);
  return out;
}

export function AllocationSliders({ value, onChange, limits, locked, onLockedChange, total, keepTotal, onKeepTotalChange, base, disabled }: {
  value: Record<Channel, number>; onChange: (v: Record<Channel, number>) => void; limits: SliderChannel[]; locked: Channel[]; onLockedChange: (l: Channel[]) => void; total: number;
  keepTotal: boolean; onKeepTotalChange: (v: boolean) => void; base?: Record<Channel, number> | null; disabled?: boolean;
}) {
  const sum = CHANNELS.reduce((s, c) => s + value[c], 0);
  return (
    <div className="space-y-4">
      {limits.map((l) => {
        const v = value[l.key];
        const isLocked = locked.includes(l.key);
        const id = `alloc-${l.key}`;
        const diff = base ? v - base[l.key] : 0;
        return (
          <div key={l.key} className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 sm:grid-cols-[100px_minmax(0,1fr)_auto]">
            <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-semibold text-navy">
              <PlatformIcon provider={l.key} size={16} />
              {CHANNEL_LABEL[l.key]}
            </label>
            <input id={id} type="range" min={l.min} max={l.max} step={500_000} value={v} disabled={disabled || isLocked} aria-valuetext={`${money(String(v))}, ${percent(total ? v / total : null, 1)}`} onChange={(e) => onChange(rebalance(value, l.key, Number(e.target.value), locked, limits, keepTotal))} className="w-full accent-[var(--color-primary)] disabled:opacity-50" />
            <div className="col-span-2 flex items-center justify-between gap-2 sm:col-span-1 sm:justify-end">
              <span className="w-24 text-right text-sm font-semibold tabular-nums text-navy">{money(String(v))}</span>
              <span className="w-14 text-right text-xs tabular-nums text-muted">{percent(total ? v / total : null, 1)}</span>
              <button type="button" onClick={() => onLockedChange(isLocked ? locked.filter((x) => x !== l.key) : [...locked, l.key])} disabled={disabled} aria-pressed={isLocked} aria-label={isLocked ? `Mở khoá kênh ${CHANNEL_LABEL[l.key]}` : `Khoá kênh ${CHANNEL_LABEL[l.key]}`} className={cn("rounded-md border p-1.5", isLocked ? "border-warning/40 bg-warning-soft text-warning" : "border-border text-muted hover:text-navy")}>
                {isLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
              </button>
            </div>
            <p className="col-span-2 text-[11px] text-muted sm:col-span-3">
              Tối thiểu {money(String(l.min))} · tối đa {money(String(l.max))}
              {base ? <> · so với hiện tại <b className={diff > 0 ? "text-success" : diff < 0 ? "text-danger" : ""}>{signedMoney(String(diff))}</b></> : null}
              {isLocked ? " · đang khoá, giữ giá trị hiện tại" : ""}
            </p>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-subtle/60 px-3 py-2.5">
        <div>
          <p className="text-xs text-muted">Tổng phân bổ</p>
          <p className={cn("text-lg font-bold tabular-nums", sum > total ? "text-danger" : "text-navy")}>{money(String(sum))} <span className="text-xs font-normal text-muted">/ {money(String(total))}</span></p>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Toggle checked={keepTotal} onChange={onKeepTotalChange} label="Giữ tổng ngân sách không đổi" disabled={disabled} />
          <span className="text-muted">Giữ tổng không đổi</span>
        </div>
      </div>
    </div>
  );
}

// ---------- Dự báo khoảng ----------

export function ForecastLine({ label, f, emphasize }: { label: string; f: Forecast | null | undefined; emphasize?: boolean }) {
  if (!f) return <p className="text-sm text-muted">{label}: chưa có dự báo</p>;
  return (
    <div className={cn("rounded-lg border px-3 py-2.5", emphasize ? "border-primary/40 bg-primary-soft/50" : "border-border")}>
      <p className="text-xs font-semibold text-navy">{label}</p>
      <p className="mt-1 text-sm">
        Khách mới <b className="tabular-nums">{number(f.new_customers.low)} đến {number(f.new_customers.high)}</b> <span className="text-muted">(trung bình {number(f.new_customers.mid)})</span>
      </p>
      <p className="text-sm">
        Doanh thu <b className="tabular-nums">{money(f.revenue_minor.low)} đến {money(f.revenue_minor.high)}</b>
        {f.roas_internal ? <span className="text-muted"> · ROAS nội bộ {f.roas_internal.low.toFixed(2).replace(".", ",")} đến {f.roas_internal.high.toFixed(2).replace(".", ",")}</span> : null}
      </p>
      {f.incomplete ? <p className="mt-1 text-xs text-warning">Có kênh chưa đủ dữ liệu chi phí khách mới, dự báo thiếu phần đó.</p> : null}
    </div>
  );
}

export function CapacityBadge({ f }: { f: Forecast | null | undefined }) {
  if (!f) return <StatusBadge tone="neutral">Chưa mô phỏng</StatusBadge>;
  const c = f.capacity;
  return <StatusBadge tone={c.status === "ok" ? "success" : c.status === "risk" ? "warning" : c.status === "over" ? "danger" : "neutral"} title={c.note_vi}>{c.status === "ok" ? "Trong năng lực" : c.status === "risk" ? `Có thể vượt ${c.exceed_by} khách` : c.status === "over" ? `Vượt ${c.exceed_by} khách` : "Chưa khai báo năng lực"}</StatusBadge>;
}

// ---------- Tiến độ saga ----------

export function SagaPanel({ plan, compact }: { plan: SagaPlan; compact?: boolean }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold text-navy">{plan.title}</p>
          <p className="text-xs text-muted">Kế hoạch {plan.id} · tạo {dateTime(plan.created_at)} · cập nhật {dateTime(plan.updated_at)}{plan.scenario ? <> · phương án <Link className="text-primary hover:underline" href={`/allocation/scenarios/${plan.scenario.id}`}>{plan.scenario.name}</Link></> : null}</p>
        </div>
        <StatusBadge tone={planTone(plan.state)}>{plan.state_label}</StatusBadge>
      </div>
      {plan.message ? <p className={cn("rounded-md px-3 py-2 text-sm", plan.state === "partial" ? "bg-warning-soft text-text" : "bg-subtle text-text")}>{plan.message}</p> : null}
      <ol className="space-y-2">
        {plan.operations.map((o) => (
          <li key={o.id} className="rounded-lg border border-border px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-navy">
                <span className="text-xs font-normal text-muted">#{o.seq}</span>
                <PlatformIcon provider={o.provider} size={16} />
                <span className="truncate">{o.direction === "decrease" ? "Giảm" : o.direction === "increase" ? "Tăng" : "Đổi"} {o.target_name}</span>
              </span>
              <OperationStateBadge state={o.state} />
            </div>
            <p className="mt-1 text-xs text-muted">
              {o.before_minor ? `${money(o.before_minor)}/ngày → ${money(o.desired_minor)}/ngày (${signedMoney(o.delta_minor)})` : o.op_kind}
              {o.account_name ? ` · ${o.account_name}` : ""}
            </p>
            {!compact && (o.error_message || o.verified_at || o.provider_receipt) ? (
              <p className={cn("mt-0.5 text-xs", o.error_message ? "text-danger" : "text-muted")}>
                {o.error_message ? `${o.error_code ? `${o.error_code}: ` : ""}${o.error_message}` : o.verified_at ? `Xác minh lúc ${dateTime(o.verified_at)}` : `Biên nhận ${o.provider_receipt}`}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      {plan.state === "partial" ? <p className="text-xs text-muted">Thành công một phần: giữ trạng thái thật trên nền tảng, không tự rollback bằng tăng ngân sách. Phần chưa áp dụng cần đề xuất bù với kiểm tra mới.</p> : null}
      {plan.state === "queued" || plan.state === "executing" ? <p className="text-xs text-muted">Lệnh trong hàng đợi chưa phải đã áp dụng; chỉ &quot;Đã xác minh&quot; sau khi đối soát với nền tảng.</p> : null}
    </div>
  );
}

// ---------- Biểu đồ cột nhỏ ----------

export function MiniBars({ data, label }: { data: { key: string; label: string; value: number }[]; label: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <figure>
      <div className="flex h-28 items-end gap-1.5" role="img" aria-label={`${label}: ${data.map((d) => `${d.label} ${d.value}`).join(", ")}`}>
        {data.map((d) => (
          <div key={d.key} className="flex flex-1 flex-col items-center justify-end gap-1">
            <span className="text-[10px] font-semibold tabular-nums text-navy">{d.value}</span>
            <div className="w-full rounded-t bg-primary/70" style={{ height: `${(d.value / max) * 80}px`, minHeight: d.value ? 3 : 1 }} />
            <span className="text-[10px] text-muted">{d.label}</span>
          </div>
        ))}
      </div>
      <figcaption className="sr-only">{label}</figcaption>
    </figure>
  );
}
