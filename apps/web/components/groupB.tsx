"use client";
/**
 * Kiểu và thành phần dùng chung cho nhóm màn S06 Tài khoản quảng cáo, S23 Kết nối tài khoản,
 * S07 Nguồn dữ liệu, S08 Chất lượng dữ liệu.
 */
import * as React from "react";
import { ArrowRight, BarChart3, BrainCircuit, CheckCircle2, CircleDashed, Database, FileBarChart2, MinusCircle, Package, Users, Webhook, XCircle } from "lucide-react";
import { DataTable, Drawer, ErrorState, KeyValue, LoadingBlock, Notice, PlatformIcon, StatusBadge, cn, type Column, type Tone } from "@taki/design-system";
import { useApi, type ApiError } from "@/lib/api";
import { dateTime, percent } from "@/lib/format";

// ---------------------------------------------------------------------------
// Kiểu dữ liệu API
// ---------------------------------------------------------------------------
export type CapState = "supported" | "unsupported" | "requires_access" | "unknown";

export interface CapabilitySummary {
  snapshot_id: string | null; api_version: string | null; checked_at: string | null; expires_at: string | null;
  total: number; expired: boolean; supported: number; unsupported: number; requires_access: number; unknown: number;
}
export interface CapabilityItem { key: string; label: string; state: CapState; reason: string; write: boolean; effective_state: CapState; usable: boolean }

export interface AccountItem {
  id: string; name: string; external_id: string; provider: string; provider_label: string; brand_id: string; brand_name: string | null;
  currency: string; timezone: string; connection_id: string; connection_label: string; connection_status: string;
  connection_state: string; connection_state_label: string; write_enabled: boolean; access: "read" | "read_write"; access_label: string;
  autonomy: string; autonomy_label: string; autonomy_effective: string; last_sync_at: string | null; sync_status: "ok" | "stale" | "failed" | "never";
  sync_age_hours: number | null; sync_threshold_hours: number; capability: CapabilitySummary; queued_operations: number;
  connected_by: { name: string; email: string; phone_masked: string | null } | null; version: number;
  can_probe_reason: string | null; can_revoke_write_reason: string | null; can_disconnect_reason: string | null;
}

export interface ConnectionItem {
  id: string; provider: string; provider_label: string; label: string; status: string; status_label: string; granted_scopes: string[];
  granted_access: "read" | "read_write" | null; requested_access: "read" | "read_write" | null; is_demo: boolean; revoked_at: string | null; created_at: string | null; account_count: number | null; version: number;
}

export interface AccountsData {
  items: AccountItem[];
  summary: {
    total: number; by_provider: Record<string, number>; healthy: number; healthy_ratio: number | null; needs_attention: number; needs_attention_ratio: number | null;
    read_only: number; read_only_ratio: number | null; write_enabled: number; write_enabled_ratio: number | null; read_only_total: number;
    by_state: Record<string, number>; by_autonomy: Record<string, number>; bounded_effective: number; queued_operations: number; last_sync_at: string | null;
  };
  connections: ConnectionItem[];
  can_connect: boolean;
  can_manage: boolean;
}

export interface AccountDetail extends AccountItem {
  notes: string | null; created_at: string | null;
  connection: { id: string; label: string; status: string; status_label: string; granted_scopes: string[]; revoked_at: string | null; accounts: { id: string; name: string }[] };
  capabilities: CapabilityItem[];
  snapshot_history: { id: string; api_version: string; checked_at: string | null; expires_at: string | null; supported: number; unknown: number; requires_access: number; unsupported: number; expired: boolean }[];
  pending_operations: { id: string; plan_id: string; op_kind: string; target_id: string; target_name: string | null; state: string; created_at: string | null }[];
  entity_counts: Record<string, number>;
  audit: { action: string; summary: string; actor_name: string | null; occurred_at: string | null }[];
}

export interface SyncJob {
  id: string; source_id: string; source_name: string; connector_type: string; provider_key: string; window_start: string; window_end: string;
  state: string; state_label: string; accepted: number; rejected: number; error_samples: { code: string; message: string }[];
  requested_by: string; reason: string | null; snapshot_id: string | null; watermark: string | null; created_at: string | null; started_at: string | null; finished_at: string | null; duration_seconds: number | null;
}

export interface QualityPolicy { max_freshness_hours: number; min_completeness: number; max_duplicate_ratio: number; max_reconciliation_delta: number; version: number }

export interface SourceItem {
  id: string; name: string; connector_type: string; type_label: string; data_label: string; provider_key: string; connection_id: string | null; connection_status: string | null;
  status: string; status_label: string; watermark: string | null; cadence_minutes: number; next_run_at: string | null; mapping_version: number; mapping_complete: boolean;
  mapping_missing: string[]; mapping_editable: boolean; currency: string | null; timezone: string | null; policy: QualityPolicy; version: number; has_active_job: boolean;
  stats_24h: { jobs: number; success: number; partial: number; failed: number; accepted: number; rejected: number };
  last_job: { id: string; state: string; state_label: string; accepted: number; rejected: number; created_at: string | null; finished_at: string | null } | null;
  supports_webhook_test: boolean;
}

export interface SourcesData {
  items: SourceItem[];
  summary: { connected: number; total: number; needs_mapping: number; delayed: number; jobs_24h: number; success_24h: number; partial_24h: number; failed_24h: number; accepted_24h: number; rejected_24h: number; last_update: string | null };
  warehouse_sample: { date: string; rows: { key: string; label: string; kind: string; count: number }[] };
  connector_types: { key: string; label: string; data_label: string; needs_connection: boolean; connection_provider: string | null; default_cadence_minutes: number }[];
  connections: { id: string; provider: string; label: string; status: string }[];
  can_manage: boolean;
}

export interface FieldDef { key: string; type: string; label: string; stable?: boolean; pii?: boolean; note?: string; required?: boolean }
export interface MappingView {
  editable: boolean; editable_reason: string | null; mapping_version: number; from_default: boolean; event_id_field: string | null; constants: Record<string, string>;
  rows: { source_field: string; source_type: string | null; target_field: string; target_type: string | null; compatible: boolean; pii: boolean }[];
  missing_required: string[]; event_id_ok: boolean; complete: boolean; errors: Record<string, string>; source_fields: FieldDef[]; target_fields: FieldDef[];
}

export interface QualityCheck { key: string; label: string; applicable: boolean; passed: boolean | null; value: number | null; threshold: number | null; message_vi: string }
export interface QualitySource {
  id: string; name: string; connector_type: string; type_label: string; provider_key: string; status: string; status_label: string; watermark: string | null; age_hours: number | null;
  policy: QualityPolicy; checks: QualityCheck[]; score: number | null; passed_checks: number; applicable_checks: number; state: "ok" | "partial" | "failed" | "disconnected"; partial: boolean;
  impact: { whole_source: boolean; account_ids: string[] };
  accounts: { account_id: string; name: string; connection_state: string; expected_days: number; present_days: number; missing_days: string[]; completeness: number | null; reason: string | null }[];
  reconciliation: { provider: string; campaign_spend_minor: string; ad_spend_minor: string; delta_minor: string; delta_ratio: number | null; tolerance: number } | null;
  duplicates_blocked: number;
  last_job: { id: string; state: string; state_label: string; accepted: number; rejected: number; created_at: string | null; finished_at: string | null } | null;
  rerun: { available: boolean; reason: string | null; ranges: { start: string; end: string; days: string[] }[]; kind: "missing_days" | "freshness_gap" | null };
}

export interface SourceDetail extends SourceItem {
  connection: { id: string; status: string | null } | null;
  mapping: MappingView;
  sync_jobs: SyncJob[];
  quality: QualitySource;
  webhook_receipts: { id: string; event_id: string; received_at: string | null; duplicate: boolean }[];
  findings: { id: string; check_type: string; severity: string; title: string; state: string; state_label: string; created_at: string | null }[];
  can_manage: boolean;
}

export interface Finding {
  id: string; source_id: string; source_name: string; provider_key: string; check_type: string; check_label: string; severity: "P1" | "P2" | "P3"; title: string; evidence: Record<string, unknown>;
  state: "open" | "assigned" | "resolved"; state_label: string; assignee: { id: string; name: string; email: string; phone_masked: string | null } | null; blocked_decision_ids: string[];
  policy_version: number; created_at: string | null; updated_at: string | null; version: number;
}

export interface BlockedDecision {
  type: "recommendation" | "automation_rule"; id: string; title: string; kind: string; state: string; account_id: string | null; account_name: string | null; provider: string | null; priority: string | null;
  sources: { source_id: string; source_name: string; checks: string[]; message_vi: string }[]; recorded_blocked_reason: string | null; href: string;
}

export interface QualityData {
  period: { key: string; label: string; start: string; end: string; last_complete_day: string | null; expected_days: number };
  sources: QualitySource[];
  trend: { date: string; expected: number; present: number; ratio: number | null }[];
  metric_accounts: number;
  summary: {
    score: number | null; score_passed: number; score_applicable: number; sources_evaluated: number; sources_ok: number; delayed_sources: number; partial_sources: number; duplicates_blocked: number;
    reconciliation: { system_minor: string; reconciled_minor: string; delta_minor: string; delta_ratio: number | null; within_tolerance: boolean | null; measured_sources: number };
  };
  definitions: Record<string, string>;
  delayed: { source_id: string; name: string; provider_key: string; watermark: string | null; age_hours: number | null; threshold_hours: number; late_hours: number | null }[];
  findings: Finding[];
  finding_counts: Record<string, number>;
  blocked_decisions: BlockedDecision[];
  members: { id: string; name: string; email: string }[];
  can_manage: boolean;
}

/**
 * Bắt lỗi mutation để báo ngay bằng toast (kèm mã yêu cầu) rồi ném lại cho useAction ghi nhận.
 * Tránh đọc action.error ngay sau await (giá trị cũ của lần render trước).
 */
export function failToast(toast: { push: (t: { tone: "success" | "danger" | "info" | "warning"; title: string; detail?: string }) => void }, title: string) {
  return (e: unknown): never => {
    const err = e as ApiError;
    toast.push({ tone: "danger", title, detail: `${err?.message ?? "Có lỗi xảy ra"}${err?.requestId ? ` · mã yêu cầu ${err.requestId}` : ""}` });
    throw e;
  };
}

// ---------------------------------------------------------------------------
// Nhãn và tone
// ---------------------------------------------------------------------------
export function connectionTone(state: string): Tone {
  return state === "healthy" ? "success" : state === "read_only" ? "info" : state === "pending" ? "pending" : state === "revoked" ? "neutral" : "danger";
}

export const CAP_STATE_LABEL: Record<CapState, string> = { supported: "Hỗ trợ", unsupported: "Không hỗ trợ", requires_access: "Cần cấp quyền", unknown: "Chưa rõ" };
export function capTone(state: string): Tone {
  return state === "supported" ? "success" : state === "requires_access" ? "warning" : state === "unsupported" ? "neutral" : "pending";
}

export function syncTone(state: string): Tone {
  return state === "success" ? "success" : state === "partial" ? "warning" : state === "failed" ? "danger" : state === "running" ? "info" : "pending";
}

export function sourceStatusTone(status: string): Tone {
  return status === "connected" ? "success" : status === "needs_mapping" ? "info" : status === "delayed" ? "warning" : status === "disconnected" ? "neutral" : "danger";
}

export const SEVERITY: Record<string, { label: string; tone: Tone }> = { P1: { label: "Cao", tone: "danger" }, P2: { label: "Trung bình", tone: "warning" }, P3: { label: "Thấp", tone: "info" } };
export function findingTone(state: string): Tone {
  return state === "resolved" ? "success" : state === "assigned" ? "info" : "warning";
}

export function qualityStateBadge(state: QualitySource["state"]) {
  if (state === "ok") return <StatusBadge tone="success">Đạt</StatusBadge>;
  if (state === "partial") return <StatusBadge tone="warning">Một phần</StatusBadge>;
  if (state === "failed") return <StatusBadge tone="danger">Không đạt</StatusBadge>;
  return <StatusBadge tone="neutral">Đã ngắt</StatusBadge>;
}

export function cadenceLabel(min: number): string {
  if (min < 60) return `Mỗi ${min} phút`;
  if (min % 1440 === 0) return `Mỗi ${min / 1440} ngày`;
  if (min % 60 === 0) return `Mỗi ${min / 60} giờ`;
  return `Mỗi ${min} phút`;
}

export function hoursLabel(h: number | null): string {
  if (h === null) return "chưa có";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} phút`;
  if (h < 48) return `${h.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} giờ`;
  return `${(h / 24).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} ngày`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Phạm vi quyền OAuth minh hoạ để hiển thị trước khi uỷ quyền (khớp với API). */
export const OAUTH_PERMISSIONS: { key: string; label: string; write: boolean; hint: string }[] = [
  { key: "read_accounts", label: "Đọc dữ liệu tài khoản và chiến dịch", write: false, hint: "Bắt buộc để xem cấu trúc và trạng thái" },
  { key: "read_insights", label: "Đọc hiệu quả quảng cáo (chi tiêu, kết quả)", write: false, hint: "Bắt buộc để tính chỉ số và đề xuất" },
  { key: "manage_entities", label: "Quản lý chiến dịch, nhóm quảng cáo, quảng cáo", write: true, hint: "Chỉ cần khi cho phép hệ thống tạm dừng hoặc tạo chiến dịch qua cổng duyệt" },
  { key: "manage_budget", label: "Chỉnh sửa ngân sách và lịch chạy", write: true, hint: "Chỉ cần khi cho phép đổi ngân sách qua cổng duyệt" }
];

export const PLATFORM_OPTIONS: { key: "meta" | "tiktok" | "google"; label: string; sub: string }[] = [
  { key: "meta", label: "Meta", sub: "Facebook & Instagram Ads" },
  { key: "tiktok", label: "TikTok", sub: "TikTok Ads" },
  { key: "google", label: "Google", sub: "Google Ads" }
];

// ---------------------------------------------------------------------------
// Thành phần
// ---------------------------------------------------------------------------
export function SourceIcon({ providerKey, size = 20 }: { providerKey: string; size?: number }) {
  if (["meta", "tiktok", "google"].includes(providerKey)) return <PlatformIcon provider={providerKey} size={size} />;
  const cls = "text-primary";
  const s = { width: size, height: size };
  const label = providerKey === "ga4" ? "GA4" : providerKey === "crm" ? "CRM" : providerKey === "orders" ? "ERP đơn hàng" : providerKey === "webhook" ? "Webhook" : providerKey;
  const icon = providerKey === "ga4" ? <BarChart3 {...s} className="text-warning" aria-hidden /> : providerKey === "crm" ? <Users {...s} className={cls} aria-hidden /> : providerKey === "orders" ? <Package {...s} className="text-muted" aria-hidden /> : providerKey === "webhook" ? <Webhook {...s} className={cls} aria-hidden /> : <Database {...s} className="text-muted" aria-hidden />;
  return (
    <span className="inline-flex items-center" title={label}>
      {icon}
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Vòng phân bổ (SVG). Có bảng chữ đi kèm nên màu không là nguồn thông tin duy nhất. */
export function Donut({ parts, size = 132, centerValue, centerLabel }: { parts: { key: string; label: string; value: number; color: string }[]; size?: number; centerValue: React.ReactNode; centerLabel: string }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  const r = 15.9155;
  let offset = 25;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 42 42" width={size} height={size} role="img" aria-label={`${centerLabel}: ${parts.map((p) => `${p.label} ${p.value}`).join(", ")}`}>
        <circle cx="21" cy="21" r={r} fill="none" stroke="var(--color-subtle)" strokeWidth="6" />
        {total > 0
          ? parts.map((p) => {
              const len = (p.value / total) * 100;
              const el = <circle key={p.key} cx="21" cy="21" r={r} fill="none" stroke={p.color} strokeWidth="6" strokeDasharray={`${Math.max(0, len - 0.6)} ${100 - Math.max(0, len - 0.6)}`} strokeDashoffset={offset} />;
              offset -= len;
              return el;
            })
          : null}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold text-navy tabular-nums">{centerValue}</span>
        <span className="text-[11px] text-muted">{centerLabel}</span>
      </div>
    </div>
  );
}

/** Thanh tỷ lệ có nhãn số (không chỉ màu). */
export function RatioRow({ icon, label, value, ratio, tone = "info" }: { icon?: React.ReactNode; label: string; value: number; ratio: number | null; tone?: Tone }) {
  const color = tone === "success" ? "bg-success" : tone === "danger" ? "bg-danger" : tone === "warning" ? "bg-warning" : tone === "neutral" ? "bg-border-strong" : "bg-primary";
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(60px,1.2fr)_auto] items-center gap-3 py-1.5 text-sm">
      <span className="flex min-w-0 items-center gap-2 text-text">
        {icon}
        <span className="truncate">{label}</span>
      </span>
      <span className="h-2 w-full overflow-hidden rounded-full bg-subtle" aria-hidden>
        <span className={cn("block h-full rounded-full", color)} style={{ width: `${Math.round((ratio ?? 0) * 100)}%` }} />
      </span>
      <span className="whitespace-nowrap text-right font-semibold text-navy tabular-nums">
        {value} <span className="font-normal text-muted">({ratio === null ? "N/A" : `${(ratio * 100).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%`})</span>
      </span>
    </div>
  );
}

/** Dấu kết quả kiểm tra chất lượng: đạt / không đạt / không áp dụng, có chữ. */
export function CheckMark({ check }: { check: QualityCheck }) {
  if (!check.applicable) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted" title={check.message_vi}>
        <MinusCircle className="h-4 w-4" aria-hidden />
        <span>Không áp dụng</span>
      </span>
    );
  }
  return check.passed ? (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-success" title={check.message_vi}>
      <CheckCircle2 className="h-4 w-4" aria-hidden />
      <span>Đạt</span>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-danger" title={check.message_vi}>
      <XCircle className="h-4 w-4" aria-hidden />
      <span>Không đạt</span>
    </span>
  );
}

/** Sơ đồ nguồn → kho → nơi dùng dữ liệu, vẽ bằng component (không dùng ảnh). */
export function FlowDiagram({ sources, onOpen }: { sources: { id: string; name: string; type_label: string; provider_key: string; status: string; status_label: string }[]; onOpen?: (id: string) => void }) {
  const consumers = [
    { key: "kpi", label: "Phân tích & KPI", icon: <FileBarChart2 className="h-5 w-5" aria-hidden /> },
    { key: "ai", label: "AI & dự báo", icon: <BrainCircuit className="h-5 w-5" aria-hidden /> },
    { key: "report", label: "Báo cáo & dashboard", icon: <BarChart3 className="h-5 w-5" aria-hidden /> }
  ];
  const live = sources.filter((s) => s.status === "connected").length;
  return (
    <div className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-[minmax(0,1.3fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
      <ul className="space-y-1.5" aria-label="Nguồn dữ liệu">
        {sources.map((s) => (
          <li key={s.id}>
            <button type="button" onClick={() => onOpen?.(s.id)} className="flex w-full items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5 text-left text-xs hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary">
              <SourceIcon providerKey={s.provider_key} size={16} />
              <span className="min-w-0 flex-1 truncate font-semibold text-navy" title={s.name}>{s.type_label}</span>
              <span className={cn("h-2 w-2 shrink-0 rounded-full", s.status === "connected" ? "bg-success" : s.status === "needs_mapping" ? "bg-primary" : s.status === "disconnected" ? "bg-border-strong" : "bg-warning")} aria-hidden />
              <span className="sr-only">{s.status_label}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="hidden items-center text-primary sm:flex" aria-hidden>
        <ArrowRight className="h-5 w-5" />
      </div>
      <div className="flex flex-col items-center justify-center rounded-lg border border-primary/30 bg-primary-soft px-3 py-4 text-center">
        <Database className="h-8 w-8 text-primary" aria-hidden />
        <p className="mt-1.5 text-sm font-bold text-navy">Kho dữ liệu</p>
        <p className="text-xs text-muted">TAKI DWH</p>
        <p className="mt-2 text-[11px] text-muted">{live}/{sources.length} nguồn đang nạp</p>
      </div>
      <div className="hidden items-center text-primary sm:flex" aria-hidden>
        <ArrowRight className="h-5 w-5" />
      </div>
      <ul className="flex flex-col justify-center gap-2" aria-label="Nơi dùng dữ liệu">
        {consumers.map((c) => (
          <li key={c.key} className="flex items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-2 text-xs font-semibold text-navy">
            <span className="text-primary">{c.icon}</span>
            {c.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Bảng capability của một tài khoản: trạng thái, lý do, dùng được hay không. */
export function CapabilityList({ items, expired }: { items: CapabilityItem[]; expired?: boolean }) {
  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {items.map((c) => (
        <li key={c.key} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-navy">
              {c.label} <span className="font-mono text-[11px] font-normal text-muted">{c.key}</span>
              {c.write ? <span className="ml-1.5 rounded bg-subtle px-1 text-[10px] font-semibold uppercase text-muted">ghi</span> : null}
            </p>
            <p className="mt-0.5 text-xs text-muted">{c.reason}</p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <StatusBadge tone={capTone(c.state)}>{CAP_STATE_LABEL[c.state] ?? c.state}</StatusBadge>
            <span className={cn("inline-flex items-center gap-1 text-[11px]", c.usable ? "text-success" : "text-muted")}>
              {c.usable ? <CheckCircle2 className="h-3 w-3" aria-hidden /> : <CircleDashed className="h-3 w-3" aria-hidden />}
              {c.usable ? "Được dùng cho thao tác" : expired ? "Snapshot hết hạn: chưa dùng được" : "Không dùng cho thao tác"}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Bước tiến trình nhỏ (Uỷ quyền → Chọn tài khoản → Xác nhận). */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-2" aria-label="Tiến trình kết nối">
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={s} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
            <span className={cn("flex h-7 w-7 items-center justify-center rounded-full border text-xs font-bold", done ? "border-primary bg-primary text-white" : active ? "border-primary bg-primary text-white" : "border-border-strong bg-surface text-muted")}>
              {done ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : i + 1}
            </span>
            <span className={cn("text-sm", active || done ? "font-semibold text-navy" : "text-muted")}>{s}</span>
            {i < steps.length - 1 ? <span className="mx-1 hidden h-px w-8 bg-border-strong sm:block" aria-hidden /> : null}
          </li>
        );
      })}
    </ol>
  );
}

export function Avatar({ name }: { name: string }) {
  return (
    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy/80 text-[11px] font-bold text-white" aria-hidden>
      {initials(name)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Ánh xạ trường: bảng kiểu tương thích (chỉ để gợi ý trên giao diện, server kiểm lại)
// ---------------------------------------------------------------------------
export const FIELD_COMPAT: Record<string, string[]> = { string: ["string"], date: ["date"], datetime: ["datetime", "date"], money: ["money"], integer: ["integer"], currency: ["currency", "string"] };
export const FIELD_TYPE_LABEL: Record<string, string> = { string: "chuỗi", date: "ngày", datetime: "thời điểm", money: "tiền", integer: "số nguyên", currency: "mã tiền tệ" };

function shortDay(d: string) {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}`;
}

/** Bảng lịch sử đồng bộ: job partial luôn hiện số nhận và số loại. */
export function SyncJobTable({ jobs, showSource = true, empty }: { jobs: SyncJob[]; showSource?: boolean; empty?: React.ReactNode }) {
  const cols: Column<SyncJob>[] = [
    { key: "created_at", header: "Thời gian", cell: (j) => <span className="whitespace-nowrap text-xs">{j.created_at ? dateTime(j.created_at) : ""}</span> },
    ...(showSource ? [{ key: "source", header: "Nguồn", cell: (j: SyncJob) => <span className="flex items-center gap-1.5 text-sm"><SourceIcon providerKey={j.provider_key} size={16} />{j.source_name}</span> }] : []),
    { key: "window", header: "Phạm vi", cell: (j) => <span className="whitespace-nowrap text-xs">{shortDay(j.window_start)} đến {shortDay(j.window_end)}</span> },
    { key: "state", header: "Trạng thái", cell: (j) => <StatusBadge tone={syncTone(j.state)}>{j.state_label}</StatusBadge> },
    { key: "accepted", header: "Nhận", align: "right", cell: (j) => (j.state === "queued" || j.state === "running" ? "..." : j.accepted.toLocaleString("vi-VN")) },
    { key: "rejected", header: "Loại", align: "right", cell: (j) => (j.state === "queued" || j.state === "running" ? "..." : <span className={j.rejected ? "font-semibold text-warning" : ""}>{j.rejected.toLocaleString("vi-VN")}</span>) },
    { key: "errors", header: "Ghi chú", hideable: true, cell: (j) => <span className="line-clamp-2 max-w-[260px] text-xs text-muted">{j.error_samples.map((e) => e.message).join("; ") || j.reason || ""}</span> }
  ];
  return (
    <DataTable
      columns={cols}
      rows={jobs}
      rowKey={(j) => j.id}
      dense
      caption="Lịch sử đồng bộ"
      empty={empty ?? <div className="py-4 text-center text-sm text-muted">Chưa có lần đồng bộ nào.</div>}
      mobileCard={(j) => (
        <div className="space-y-1 text-sm">
          <div className="flex items-center justify-between gap-2"><span className="font-semibold text-navy">{j.source_name}</span><StatusBadge tone={syncTone(j.state)}>{j.state_label}</StatusBadge></div>
          <p className="text-xs text-muted">{j.created_at ? dateTime(j.created_at) : ""} · nhận {j.accepted} · loại {j.rejected}</p>
        </div>
      )}
    />
  );
}

/** Drawer chi tiết nguồn: trạng thái, chính sách chất lượng có phiên bản, kết quả kiểm tra, lịch sử đồng bộ. */
export function SourceDetailDrawer({ sourceId, onClose }: { sourceId: string | null; onClose: () => void }) {
  const [poll, setPoll] = React.useState(false);
  const d = useApi<SourceDetail>(sourceId ? `/data-sources/${sourceId}` : null, { pollMs: poll ? 4000 : undefined });
  const s = d.data;
  // Chỉ tự tải lại khi đang có lần đồng bộ chờ chạy
  React.useEffect(() => setPoll(Boolean(d.data?.has_active_job)), [d.data?.has_active_job]);
  return (
    <Drawer open={Boolean(sourceId)} onClose={onClose} width={640} title={s ? <span className="flex items-center gap-2"><SourceIcon providerKey={s.provider_key} />{s.name}</span> : "Chi tiết nguồn dữ liệu"}>
      {d.error ? (
        <ErrorState message={d.error.status === 404 ? "Không tìm thấy nguồn trong doanh nghiệp đang chọn" : d.error.message} code={d.error.code} requestId={d.error.requestId} onRetry={d.reload} />
      ) : !s ? (
        <LoadingBlock rows={8} />
      ) : (
        <div className="space-y-5">
          <KeyValue
            items={[
              { label: "Loại", value: `${s.type_label} · ${s.data_label}` },
              { label: "Trạng thái", value: <StatusBadge tone={sourceStatusTone(s.status)}>{s.status_label}</StatusBadge> },
              { label: "Watermark (đồng bộ thành công gần nhất)", value: s.watermark ? dateTime(s.watermark) : "Chưa có" },
              { label: "Lịch đồng bộ", value: `${cadenceLabel(s.cadence_minutes)}${s.next_run_at ? ` · lần tới ${dateTime(s.next_run_at)}` : ""}` },
              { label: "Tiền tệ / múi giờ", value: `${s.currency ?? "chưa đặt"} · ${s.timezone ?? "chưa đặt"}` },
              { label: "Phiên bản ánh xạ", value: `v${s.mapping_version}${s.mapping.complete ? "" : " (chưa đủ)"}` },
              { label: "Kết nối", value: s.connection ? `${s.connection.id} · ${s.connection.status ?? ""}` : "Không cần (nhận đẩy)" }
            ]}
          />
          <section>
            <h3 className="text-sm font-bold text-navy">Chính sách chất lượng v{s.policy.version}</h3>
            <p className="mt-1 text-xs text-muted">
              Độ mới tối đa {s.policy.max_freshness_hours} giờ · đầy đủ tối thiểu {percent(s.policy.min_completeness)} · trùng tối đa {percent(s.policy.max_duplicate_ratio, 2)} · lệch đối soát tối đa {percent(s.policy.max_reconciliation_delta)}
            </p>
            <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
              {s.quality.checks.map((c) => (
                <li key={c.key} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <b className="text-navy">{c.label}</b>
                    <span className="block text-xs text-muted">{c.message_vi}</span>
                  </span>
                  <CheckMark check={c} />
                </li>
              ))}
            </ul>
          </section>
          {s.quality.accounts.length ? (
            <section>
              <h3 className="text-sm font-bold text-navy">Độ đầy đủ theo tài khoản</h3>
              <ul className="mt-2 space-y-1 text-xs">
                {s.quality.accounts.map((a) => (
                  <li key={a.account_id} className="flex flex-wrap justify-between gap-2 border-b border-border py-1.5">
                    <span className="font-semibold text-navy">{a.name}</span>
                    <span className={a.missing_days.length ? "text-warning" : "text-muted"}>
                      {a.present_days}/{a.expected_days} ngày{a.missing_days.length ? ` · thiếu ${a.missing_days.map(shortDay).join(", ")}` : ""}
                    </span>
                    {a.reason ? <span className="w-full text-muted">{a.reason}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {s.findings.length ? (
            <section>
              <h3 className="text-sm font-bold text-navy">Sự cố của nguồn</h3>
              <ul className="mt-2 space-y-1 text-xs">
                {s.findings.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-1.5">
                    <span>{f.title}</span>
                    <StatusBadge tone={findingTone(f.state)}>{f.state_label}</StatusBadge>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {s.connector_type === "webhook" ? (
            <section>
              <h3 className="text-sm font-bold text-navy">Biên nhận webhook gần đây</h3>
              {s.webhook_receipts.length ? (
                <ul className="mt-2 space-y-1 text-xs">
                  {s.webhook_receipts.map((r) => (
                    <li key={r.id} className="flex flex-wrap justify-between gap-2 border-b border-border py-1.5">
                      <span className="font-mono">{r.event_id}</span>
                      <span className="flex items-center gap-2 text-muted">
                        {r.received_at ? dateTime(r.received_at) : ""}
                        {r.duplicate ? <StatusBadge tone="neutral">Trùng, đã bỏ qua</StatusBadge> : <StatusBadge tone="success">Bản ghi mới</StatusBadge>}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-xs text-muted">Chưa nhận sự kiện nào.</p>
              )}
            </section>
          ) : null}
          <section>
            <h3 className="mb-2 text-sm font-bold text-navy">Lịch sử đồng bộ</h3>
            {s.has_active_job ? <Notice tone="info" className="mb-2">Đang có lần đồng bộ chờ chạy. Trang tự cập nhật.</Notice> : null}
            <SyncJobTable jobs={s.sync_jobs} showSource={false} />
          </section>
        </div>
      )}
    </Drawer>
  );
}
