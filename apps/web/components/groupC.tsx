"use client";
/**
 * Kiểu và thành phần dùng chung cho nhóm C: S09 Quản lý chiến dịch, S10 Chi tiết hiệu quả, S11 Phễu và doanh thu.
 * Số liệu luôn lấy từ API; giá trị thiếu hiển thị N/A kèm lý do, không thay bằng 0.
 */
import * as React from "react";
import { CalendarDays, ChevronRight, Info } from "lucide-react";
import { PlatformIcon, Select, StatusBadge, cn, type Tone } from "@taki/design-system";
import { money, number, percent } from "@/lib/format";

export interface Period { key: string; label: string; start: string; end: string; month_end: string; days_elapsed: number; days_total: number; prev: { key: string; start: string; end: string } }

// ---------------------------------------------------------------------------
// Kiểu dữ liệu API
// ---------------------------------------------------------------------------

export interface CapState { state: string; reason: string }
export interface Owner { kind: string; label: string; detail: string; ref?: string }

export interface CampaignRow {
  id: string; name: string; external_id: string; provider: string; provider_label: string; account_id: string; account_name: string;
  objective: string | null; campaign_type: string | null; bid_strategy: string | null;
  delivery_status: string; delivery_label: string; learning_state: string | null; learning_label: string | null;
  daily_budget_minor: string | null; currency: string; config_version: number;
  spend_minor: string | null; spend_na_reason: string | null; impressions: number | null; link_clicks: number | null;
  ctr: number | null; ctr_na_reason: string | null; platform_leads: number | null; platform_leads_na_reason: string | null;
  leads_raw: number; qualified_leads: number; new_customers: number;
  cost_per_qualified_lead_minor: string | null; cpql_na_reason: string | null; cpa_minor: string | null; cpa_na_reason: string | null;
  revenue_internal_minor: string | null; revenue_hidden_reason: string | null;
  automation_owner: string; owner: Owner; experiment_lock_id: string | null;
  connection_state: string; connection_label: string; write_enabled: boolean;
  capabilities: { update_budget: CapState; pause_entity: CapState; read_insights: CapState };
  data: { last_day: string | null; missing_days: number; partial: boolean; note: string | null };
  pause: { eligible: boolean; code: string | null; reason: string | null; recommendation_id?: string };
}

export interface CampaignList {
  period: Period;
  items: CampaignRow[];
  totals: { rows: number; currency: string | null; spend_minor: string | null; money_na_reason: string | null; impressions: number; link_clicks: number; ctr: number | null; qualified_leads: number; new_customers: number; cost_per_qualified_lead_minor: string | null; cpa_minor: string | null; partial_rows: number; note: string };
  by_provider: { provider: string; label: string; spend_minor: string; qualified_leads: number }[];
  by_provider_note: string;
  accounts: { id: string; name: string; provider: string }[];
  sort: { key: string; dir: string };
  can: { prepare_pause: string | null; create_campaign: string | null; view_revenue: boolean };
}

export interface BulkResult {
  results: { target_id: string; name: string | null; ok: boolean; recommendation_id?: string; code?: string; message_vi?: string }[];
  created: number; rejected: number; partial: boolean; mutated_platform: boolean; next: string | null; note: string;
}

export interface OpenRec {
  id: string; title: string; kind: string; kind_label: string; state: string; state_label: string; priority: string; target_id: string; target_is_campaign: boolean;
  expected_config_version: number; current_config_version: number | null; stale: boolean; stale_reason: string | null; expired: boolean; blocked_reason: string | null; created_at: string; expires_at: string;
}

export interface CampaignDetail {
  id: string; name: string; external_id: string; provider: string; provider_label: string;
  account: { id: string; name: string; external_id: string; connection_state: string; connection_label: string; write_enabled: boolean; autonomy: string; last_sync_at: string | null; timezone: string };
  objective: string | null; campaign_type: string | null; bid_strategy: string | null; product: { id: string; name: string } | null;
  delivery_status: string; delivery_label: string; learning_state: string | null; learning_label: string | null;
  daily_budget_minor: string | null; lifetime_budget_minor: string | null; currency: string;
  schedule: { start: string | null; end: string | null; timezone: string | null } | null;
  config_version: number; config_hash: string; version: number; owner: Owner;
  experiment: { id: string; name: string; state: string } | null;
  hierarchy: { level: number; label: string; count: number | null }[]; hierarchy_note: string;
  structure: { sets: number; set_label: string; ads: number; creatives: number; keywords: number };
  capabilities: { key: string; label: string; state: string; reason: string }[]; capability_checked_at: string | null; capability_expires_at: string | null;
  data_freshness: { last_fact_date: string | null; account_last_sync_at: string | null; sources: { source_id: string; name: string; status: string; watermark: string | null; age_hours: number | null; max_hours: number; ok: boolean }[]; snapshot_id: string | null; data_as_of: string | null };
  open_recommendations: OpenRec[];
  policy: { id: string; version: number; autonomy: string; allowed_actions: string[]; max_daily_budget_minor: string | null; max_delta_pct: number | null } | null;
  evidence_snapshot_id: string | null;
  can: { create_recommendation: string | null; simulate_external_edit: string | null; view_revenue: boolean };
}

export interface PerfKpi { key: string; name: string; unit: string; value: string | number | null; previous: string | number | null; change: number | null; tone: "good" | "bad" | "neutral"; formula_vi: string | null; source_vi: string | null; na_condition_vi: string | null; na_reason?: string | null; previous_na_reason?: string | null; change_points?: number | null; note?: string }
export interface SeriesPoint { date: string; prev_date: string | null; spend_minor: string | null; impressions: number | null; link_clicks: number | null; ctr: number | null; platform_leads: number | null; qualified_leads: number; leads_raw: number; mature: boolean; prev_spend_minor: string | null; prev_ctr: number | null; prev_platform_leads: number | null; prev_qualified_leads: number | null }
export interface AdSetRow { id: string; name: string; entity_type: string; delivery_status: string; delivery_label: string; learning_state: string | null; learning_label: string | null; audience: string | null; ads: number; active_ads: number; spend_minor: string | null; impressions: number | null; link_clicks: number | null; ctr: number | null; na_reason: string | null }
export interface AdRow { id: string; name: string; ad_set_id: string; ad_set_name: string | null; delivery_status: string; delivery_label: string; creative: { id: string; name: string; format: string | null; status: string | null } | null; spend_minor: string | null; impressions: number | null; link_clicks: number | null; ctr: number | null; na_reason: string | null; qualified_leads: null; qualified_na_reason: string }
export interface Diagnosis {
  generated_by: string; deterministic: boolean; tone: "success" | "warning" | "danger" | "info"; headline: string;
  windows: Record<string, { start: string; end: string }>;
  observed_facts: { key: string; label: string; current: string | number | null; previous: string | number | null; change: number | null; unit: string; window: string; previous_window: string; source: string; statement: string }[];
  hypotheses: { statement: string; basis: string[]; label: string }[];
  evidence_refs: { ref: string; label: string; snapshot_id: string | null }[];
  missing_evidence: string[];
  confidence: { level: string; sample: { current: number; previous: number } };
  confidence_reason: string;
  recommended_next_step: { action: string; label: string; href: string | null; detail: string };
  note: string;
}
export interface Performance {
  campaign_id: string; period: Period; compare: { start: string; end: string; days: number; label: string } | null;
  definitions: { attribution: string[]; time_basis: string[]; comparable: boolean | null; comparable_note: string; link_clicks: string; qualified_leads: string };
  maturity: { qualification_lag_days: number; lag_source: string; immature_from: string; immature_days: string[]; note: string };
  data_quality: { last_fact_date: string | null; missing_days: string[]; partial: boolean };
  kpis: PerfKpi[]; series: SeriesPoint[]; ad_sets: AdSetRow[]; ads: AdRow[]; ads_note: string; diagnosis: Diagnosis;
}

export interface ConfigChange { id: string; entity_id: string; entity_name: string; entity_type: string | null; source: string; source_label: string; actor: string | null; field: string; field_label: string; before_value: string | null; after_value: string | null; config_version: number; occurred_at: string; simulated: boolean }
export interface History {
  campaign_id: string;
  config_changes: ConfigChange[];
  recommendations: { id: string; title: string; kind: string; kind_label: string; state: string; state_label: string; target_id: string; target_name: string; created_at: string; created_by: string }[];
  action_plans: { id: string; title: string; kind: string; state: string; actor_kind: string; actor_id: string; proposal_id: string | null; created_at: string; updated_at: string; operations: { id: string; seq: number; target_name: string; op_kind: string; state: string; error_message: string | null; provider_receipt: string | null; verified_at: string | null }[] }[] | null;
  action_plans_hidden_reason: string | null;
  rule_runs: { id: string; rule_id: string; rule_name: string; mode: string; result: string; reasons: string[]; action_plan_id: string | null; occurred_at: string }[] | null;
  audit: { id: string; actor_name: string | null; action: string; object_type: string; object_id: string; summary: string; occurred_at: string }[] | null;
  audit_hidden_reason: string | null;
}

export interface FunnelStage { key: string; label: string; value: number; previous: number | null; change: number | null; source: string; note: string; previous_na_reason: string | null }
export interface Funnel {
  period: Period; currency: string;
  kpis: { key: string; label: string; value: number | string | null; previous: number | string | null; change?: number | null; change_points?: number | null; unit: string; previous_na_reason?: string | null; numerator?: number; denominator?: number; note?: string; source?: string }[];
  stages: FunnelStage[];
  rates: { from: string; to: string; label: string; value: number | null; na_reason: string | null }[];
  revenue: { gross_minor: string; discount_minor: string; refunded_minor: string; net_minor: string; net_check_ok: boolean; orders: number; paid_orders: number; new_customers: number; refunded_orders: number; late_refunds: number; late_refunded_minor: string; accounting_basis_vi: string; late_refund_rule_vi: string; net_share: number | null };
  platform_spend_minor: string;
  unmatched: { open: number; open_amount_minor: string; by_type: Record<string, number>; note: string };
}

export interface ReconChannel { provider: string; label: string; platform_claimed_minor: string; platform_claimed_orders: number; platform_claims_matched_orders: number; overlap_orders: number; attribution_windows: string[]; internal_minor: string; internal_customers: number; diff_minor: string; diff_ratio: number | null; spend_minor: string }
export interface Reconciliation {
  period: Period; basis: "platform" | "business" | "internal"; basis_label: string; basis_note: string; currency: string;
  rows: { key: string; label: string; provider?: string | null; value_minor: string; orders?: number; overlap_orders?: number; note?: string | null; roas?: number | null; brand?: string; gross_minor?: string; discount_minor?: string; refunded_minor?: string; new_customers?: number; share?: number | null }[];
  channels: ReconChannel[];
  totals: { platform_claimed_minor: string; platform_claimed_note: string; internal_minor: string; unallocated_minor: string; business_net_minor: string; over_claim_minor: string; orders: number; overlap_orders: number; primary_minor: string };
  weight_check: { model_version: string; orders_checked: number; max_weight_sum: number | null; violations: number; ok: boolean; unattributed_orders: number; unattributed_net_minor: string };
  sources: Record<string, string>;
}

export interface OrderRow {
  id: string; external_id: string; source: string; ordered_at: string; product_name: string | null; brand_name: string | null;
  gross_minor: string; discount_minor: string; refunded_minor: string; net_minor: string; currency: string; state: string; refunded_at: string | null; refund_lag_days: number | null; late_refund: boolean; is_new_customer: boolean;
  customer_ref: string | null; customer: { name: string | null; email: string | null; phone: string | null } | null;
  attribution: { channel: string; channel_label: string; campaign_id: string | null; campaign_name: string | null; weight: number; amount_minor: string; confidence: number | null }[];
  attribution_weight_sum: number; platform_claims: { provider: string; value_minor: string; attribution_window: string }[]; claimed_by: string[];
  reconciliation_status: string; reconciliation_label: string;
}
export interface OrdersList { period: Period; view: string; items: OrderRow[]; summary: { orders: number; gross_minor: string; refunded_minor: string; net_minor: string; currency: string; note: string }; pii_visible: boolean; pii_hidden_reason: string | null }

export interface UnmatchedItem {
  id: string; record_type: string; record_type_label: string; source: string; external_ref: string; amount_minor: string; currency: string; reason: string; state: string; state_label: string; occurred_at: string;
  resolution: Record<string, any> | null; candidates: { id: string; external_id: string; ordered_at: string | null; net_minor: string }[]; actions: { match: string | null; dismiss: string | null };
}
export interface UnmatchedList { items: UnmatchedItem[]; counts: Record<string, number>; open_amount_minor: string; can_resolve: boolean; note: string }

// ---------------------------------------------------------------------------
// Tiện ích hiển thị
// ---------------------------------------------------------------------------

export function deliveryTone(s: string): Tone {
  return s === "active" ? "success" : s === "paused" ? "neutral" : s === "unknown" ? "warning" : "info";
}

export function capTone(s: string): Tone {
  return s === "supported" ? "success" : s === "requires_access" ? "warning" : s === "unsupported" ? "neutral" : "pending";
}

export const CAP_STATE_LABEL: Record<string, string> = { supported: "Hỗ trợ", unsupported: "Không hỗ trợ", requires_access: "Cần cấp quyền", unknown: "Chưa xác định" };

export function recTone(s: string): Tone {
  return s === "verified" ? "success" : s === "awaiting_approval" ? "pending" : s === "blocked" || s === "failed" || s === "rejected" ? "danger" : s === "expired" || s === "cancelled" ? "neutral" : s === "partial" ? "warning" : "info";
}

export function moneyOrNA(v: string | null | undefined): string {
  return v === null || v === undefined ? "N/A" : money(v);
}

/** Giá trị N/A có lý do (tooltip + văn bản cho trình đọc màn hình). */
export function NA({ reason, className }: { reason: string | null | undefined; className?: string }) {
  return (
    <span className={cn("inline-flex cursor-help items-center gap-1 text-muted underline decoration-dotted underline-offset-2", className)} title={reason ?? "Không có dữ liệu"}>
      N/A
      <span className="sr-only">: {reason ?? "Không có dữ liệu"}</span>
    </span>
  );
}

/** Hiển thị giá trị hoặc N/A kèm lý do. */
export function Val({ v, reason, fmt }: { v: string | number | null | undefined; reason?: string | null; fmt: (x: any) => string }) {
  if (v === null || v === undefined) return <NA reason={reason} />;
  return <>{fmt(v)}</>;
}

export function OwnerBadge({ owner }: { owner: Owner }) {
  const tone: Tone = owner.kind === "rule" ? "info" : owner.kind === "native" ? "warning" : owner.kind === "agent" ? "ai" : "neutral";
  return (
    <span className="inline-flex flex-col">
      <StatusBadge tone={tone} title={owner.detail}>{owner.label}</StatusBadge>
      {owner.kind !== "human" ? <span className="mt-0.5 max-w-[180px] truncate text-[11px] text-muted" title={owner.detail}>{owner.detail}</span> : null}
    </span>
  );
}

export function CapChip({ label, cap }: { label: string; cap: CapState }) {
  return (
    <StatusBadge tone={capTone(cap.state)} title={`${label}: ${cap.reason}`}>
      {label}: {CAP_STATE_LABEL[cap.state] ?? cap.state}
    </StatusBadge>
  );
}

export function ChangeLine({ change, tone, prevReason, label = "so với kỳ trước", points }: { change: number | null | undefined; tone?: "good" | "bad" | "neutral"; prevReason?: string | null; label?: string; points?: number | null }) {
  if (points !== undefined && points !== null) {
    const up = points > 0;
    return <p className={cn("mt-1 text-[13px]", tone === "good" ? "text-success" : tone === "bad" ? "text-danger" : "text-muted")}>{up ? "+" : ""}{(points * 100).toFixed(2).replace(".", ",")} điểm % <span className="text-muted">{label}</span></p>;
  }
  if (change === null || change === undefined) return <p className="mt-1 text-[13px] text-muted">{prevReason ?? "Không đủ dữ liệu so sánh"}</p>;
  const up = change > 0;
  return (
    <p className={cn("mt-1 text-[13px]", tone === "good" ? "text-success" : tone === "bad" ? "text-danger" : "text-muted")}>
      <span className="font-semibold">{up ? "▲ +" : change < 0 ? "▼ " : ""}{(change * 100).toFixed(1).replace(".", ",")}%</span> <span className="text-muted">{label}</span>
      <span className="sr-only">{tone === "good" ? "(biến động tốt)" : tone === "bad" ? "(biến động xấu)" : "(trung tính)"}</span>
    </p>
  );
}

/** Thanh ngang theo nền tảng (thẻ "Chi tiêu theo nền tảng", "Lead đạt theo nền tảng"). */
export function ProviderBars({ rows, format, summary }: { rows: { provider: string; label: string; value: number }[]; format: (v: number) => string; summary: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div role="img" aria-label={summary} className="space-y-3">
      {rows.map((r) => (
        <div key={r.provider} className="flex items-center gap-3">
          <span className="w-24 shrink-0"><PlatformIcon provider={r.provider} withLabel size={18} /></span>
          <div className="h-3 min-w-0 flex-1 overflow-hidden rounded-full bg-subtle">
            <div className="h-full rounded-full bg-primary" style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
          <span className="w-20 shrink-0 text-right text-sm font-semibold tabular-nums text-navy">{format(r.value)}</span>
        </div>
      ))}
      <p className="sr-only">{summary}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Kỳ báo cáo
// ---------------------------------------------------------------------------

export function periodLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `Tháng ${m}, ${y}`;
}

/** Ba tháng gần nhất tính từ đồng hồ demo của phiên (không viết cứng kỳ). */
export function periodOptions(nowIso: string | null | undefined, current?: string): { key: string; label: string }[] {
  const base = nowIso ? new Date(nowIso) : null;
  const out: { key: string; label: string }[] = [];
  if (base) {
    const y = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric" }).format(base));
    const m = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", month: "2-digit" }).format(base));
    for (let i = 0; i < 3; i++) {
      const mm = ((m - 1 - i + 12) % 12) + 1;
      const yy = m - i <= 0 ? y - 1 : y;
      const key = `${yy}-${String(mm).padStart(2, "0")}`;
      out.push({ key, label: periodLabel(key) });
    }
  }
  if (current && !out.some((o) => o.key === current)) out.unshift({ key: current, label: periodLabel(current) });
  return out;
}

export function PeriodSelect({ value, onChange, nowIso, resolved, id = "period" }: { value: string; onChange: (v: string) => void; nowIso: string | null | undefined; resolved?: string; id?: string }) {
  const opts = periodOptions(nowIso, resolved);
  const v = value || resolved || opts[0]?.key || "";
  return (
    <div className="relative">
      <label className="sr-only" htmlFor={id}>Kỳ báo cáo</label>
      <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <Select id={id} value={v} onChange={(e) => onChange(e.target.value)} className="w-48 pl-9">
        {opts.length ? opts.map((p) => <option key={p.key} value={p.key}>{p.label}</option>) : <option value="">Tháng hiện tại</option>}
      </Select>
    </div>
  );
}

// ---------------------------------------------------------------------------
// S11: phễu, donut doanh thu
// ---------------------------------------------------------------------------

export function FunnelStages({ stages, rates }: { stages: FunnelStage[]; rates: Funnel["rates"] }) {
  return (
    <div>
      <ol className="flex flex-wrap items-stretch gap-2" aria-label="Các bước phễu chuyển đổi">
        {stages.map((s, i) => {
          const last = i === stages.length - 1;
          return (
            <React.Fragment key={s.key}>
              <li className={cn("min-w-[120px] flex-1 rounded-lg border px-3 py-3", last ? "border-primary bg-primary text-white" : "border-primary/20 bg-primary-soft")}>
                <p className={cn("text-[13px] font-semibold", last ? "text-white" : "text-navy")} title={s.note}>{s.label}</p>
                <p className={cn("mt-1 text-xl font-bold tabular-nums", last ? "text-white" : "text-navy")}>{number(s.value)}</p>
                <p className={cn("text-[11px]", last ? "text-white/90" : "text-muted")}>
                  {s.change === null ? (s.previous_na_reason ? "Chưa có kỳ so sánh" : "Không đủ dữ liệu so sánh") : `${s.change > 0 ? "+" : ""}${(s.change * 100).toFixed(1).replace(".", ",")}% so với kỳ trước`}
                </p>
                <p className={cn("mt-0.5 text-[11px]", last ? "text-white/80" : "text-muted")}>Nguồn: {s.source}</p>
              </li>
              {!last ? (
                <li aria-hidden className="hidden items-center text-primary sm:flex">
                  <ChevronRight className="h-5 w-5" />
                </li>
              ) : null}
            </React.Fragment>
          );
        })}
      </ol>
      <ul className="mt-3 flex flex-wrap gap-2" aria-label="Tỷ lệ chuyển giữa các bước">
        {rates.map((r) => (
          <li key={r.to} className="rounded-full border border-border bg-subtle px-3 py-1 text-xs text-text" title={r.na_reason ?? undefined}>
            {r.label}: <b className="tabular-nums text-navy">{r.value === null ? "N/A" : percent(r.value, r.value < 0.01 ? 2 : 1)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RevenueDonut({ net, gross, size = 150 }: { net: string; gross: string; size?: number }) {
  const g = Number(gross);
  const share = g > 0 ? Math.max(0, Math.min(1, Number(net) / g)) : null;
  const r = (size - 18) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }} role="img" aria-label={`Doanh thu thuần ${money(net)} trên doanh thu ghi nhận ${money(gross)}`}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--color-subtle)" strokeWidth={14} fill="none" />
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--color-primary)" strokeWidth={14} fill="none" strokeDasharray={c} strokeDashoffset={c * (1 - (share ?? 0))} />
      </svg>
      <div className="absolute text-center">
        <p className="text-xl font-bold text-navy">{money(net)}</p>
        <p className="text-[11px] text-muted">Doanh thu thuần</p>
      </div>
    </div>
  );
}

export function InfoHint({ text }: { text: string }) {
  return (
    <span className="inline-flex cursor-help text-muted" title={text}>
      <Info className="h-3.5 w-3.5" aria-hidden />
      <span className="sr-only">{text}</span>
    </span>
  );
}
