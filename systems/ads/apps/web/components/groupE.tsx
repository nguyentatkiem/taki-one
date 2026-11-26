"use client";
/**
 * Kiểu và thành phần dùng chung cho nhóm E: S14 Quy tắc tự động, S27 Quyền tự động của AI,
 * S31 Thực thi và dừng khẩn cấp, S18 Thử nghiệm và học tập.
 * Nhãn trạng thái luôn có chữ + icon; biểu đồ có tóm tắt văn bản và bảng ẩn cho trình đọc màn hình.
 */
import * as React from "react";
import { StatusBadge, cn, type Tone } from "@taki/design-system";

// ---------------------------------------------------------------------------
// Kiểu dữ liệu API
// ---------------------------------------------------------------------------

export interface ConditionDTO {
  type: string;
  label: string;
  kind: "metric" | "gate";
  metric?: string;
  op?: string;
  value?: number | string;
  value2?: number | string;
  window_days?: number;
  max_age_hours?: number;
  min?: number;
  min_age_days?: number;
  min_ratio?: number;
  currency?: string;
}

export interface RuleTargetDTO { id: string; name: string | null; account_id: string | null; account_name: string | null; provider: string | null; entity_type: string | null; daily_budget_minor: string | null; automation_owner: string | null; experiment_lock_id: string | null; in_policy_scope?: boolean }

export interface RuleDTO {
  id: string;
  name: string;
  mode: string;
  mode_label: string;
  blocked_reason: string | null;
  conditions: ConditionDTO[];
  action: { kind: string; label: string; kind_label: string; change_pct?: number; max_delta_pct?: number; max_daily_budget_minor?: string };
  targets: RuleTargetDTO[];
  cooldown_hours: number;
  run_count: number;
  last_run_at: string | null;
  last_result: string | null;
  last_result_label: string | null;
  last_evaluated_at: string | null;
  version: number;
  activation_issues: string[];
  can_run_reason: string | null;
}

export interface RunDTO { id: string; rule_id: string; rule_name: string | null; target_id: string; target_name: string | null; mode: string; result: string; result_label: string; reasons: string[]; action_plan_id: string | null; plan_state: string | null; occurred_at: string }

export interface PolicySummaryDTO {
  id: string;
  name: string;
  policy_version: number;
  autonomy: string;
  autonomy_label: string;
  allowed_actions: string[];
  account_ids: string[];
  limits: { max_daily_budget_minor: string; max_delta_pct: number; max_cumulative_delta_pct: number; cooldown_hours: number; quiet_hours: { start: number; end: number } | null; requires_approval: boolean; currency: string };
  state: string;
}

export interface TargetEvalDTO {
  target_id: string;
  target_name: string | null;
  account_name: string | null;
  provider: string | null;
  result: string;
  result_label: string;
  reasons: string[];
  conditions: { type: string; label: string; kind: string; passed: boolean | null; observed: string }[];
  context: { window: { start: string; end: string; days: number } | null; metrics: Record<string, number | string | null>; data_age_hours: number | null; conversion_age_days: number; capacity_ratio: number | null; experiment_lock_id: string | null; sources: { id: string; name: string; status: string; age_hours: number | null; max_freshness_hours: number; stale: boolean }[] };
  proposed: { op_kind: string; before: Record<string, unknown>; desired: Record<string, unknown> } | null;
  policy_check: { policy_version: number | null; allowed: boolean; violations: { code: string; message_vi: string }[] } | null;
  action_plan_id?: string | null;
}

export interface OperationDTO {
  id: string;
  plan_id: string;
  seq: number;
  target_id: string;
  target_name: string | null;
  provider: string;
  op_kind: string;
  op_kind_label: string;
  before: Record<string, unknown>;
  desired: Record<string, unknown>;
  state: string;
  state_label: string;
  error_code: string | null;
  error_message: string | null;
  provider_receipt: string | null;
  attempts: number;
  reconcile_attempts: number;
  submitted_at: string | null;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  can_reconcile: boolean;
  plan_title?: string | null;
  actor_kind?: string | null;
  stale_generation?: boolean;
}

export interface PlanDTO {
  id: string;
  kind: string;
  kind_label: string;
  title: string;
  actor_kind: string;
  actor_label: string;
  state: string;
  state_label: string;
  saga: boolean;
  summary: Record<string, any>;
  emergency_generation: number;
  stale_generation: boolean;
  created_at: string;
  updated_at: string;
  op_total: number;
  op_verified: number;
  op_counts: Record<string, number>;
  budget_delta_verified_minor: string | null;
  budget_delta_planned_minor: string | null;
  can_reconcile: boolean;
  operations: OperationDTO[];
  timeline?: { action: string; summary: string; actor_name: string | null; occurred_at: string }[];
}

// ---------------------------------------------------------------------------
// Nhãn trạng thái (chữ + icon, không chỉ màu)
// ---------------------------------------------------------------------------

const RULE_MODE_TONE: Record<string, Tone> = { shadow: "neutral", canary: "warning", active: "success", disabled: "neutral", blocked: "danger" };
export function RuleModeBadge({ mode, label }: { mode: string; label: string }) {
  return <StatusBadge tone={RULE_MODE_TONE[mode] ?? "neutral"}>{label}</StatusBadge>;
}

const RUN_TONE: Record<string, Tone> = { acted: "success", would_act: "info", not_triggered: "neutral", blocked: "danger" };
export function RunResultBadge({ result, label }: { result: string; label: string }) {
  return <StatusBadge tone={RUN_TONE[result] ?? "neutral"}>{label}</StatusBadge>;
}

const PLAN_TONE: Record<string, Tone> = { verified: "success", partial: "warning", failed: "danger", blocked: "danger", queued: "pending", executing: "info", reconciling: "warning", pending_review: "warning", cancelled: "neutral" };
export function PlanStateBadge({ state, label }: { state: string; label: string }) {
  return <StatusBadge tone={PLAN_TONE[state] ?? "neutral"}>{label}</StatusBadge>;
}

const EXP_TONE: Record<string, Tone> = { running: "info", draft: "pending", concluded: "success", inconclusive: "warning", contaminated: "danger", stopped: "neutral" };
export function ExperimentStateBadge({ state, label }: { state: string; label: string }) {
  return <StatusBadge tone={EXP_TONE[state] ?? "neutral"}>{label}</StatusBadge>;
}

const LESSON_TONE: Record<string, Tone> = { candidate: "warning", reviewed: "info", validated: "success", active: "success", retired: "neutral" };
export function LessonStateBadge({ state, label }: { state: string; label: string }) {
  return <StatusBadge tone={LESSON_TONE[state] ?? "neutral"}>{label}</StatusBadge>;
}

const POLICY_TONE: Record<string, Tone> = { active: "success", shadow: "info", draft: "pending", awaiting_approval: "warning", retired: "neutral" };
export function PolicyStateBadge({ state, label }: { state: string; label: string }) {
  return <StatusBadge tone={POLICY_TONE[state] ?? "neutral"}>{label}</StatusBadge>;
}

// ---------------------------------------------------------------------------
// Định dạng nhỏ
// ---------------------------------------------------------------------------

export function pct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "N/A";
  return `${(v * 100).toLocaleString("vi-VN", { maximumFractionDigits: digits, minimumFractionDigits: digits })}%`;
}

export function signedPct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "N/A";
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${pct(Math.abs(v), digits)}`;
}

export function hoursText(h: number): string {
  if (h >= 24 && h % 24 === 0) return `${h / 24} ngày`;
  return `${h} giờ`;
}

/** Chuỗi minor → số đồng hiển thị đầy đủ. */
export function vnd(minor: string | null | undefined): string {
  if (minor === null || minor === undefined || minor === "") return "N/A";
  return `${Number(minor).toLocaleString("vi-VN")} đ`;
}

// ---------------------------------------------------------------------------
// Biểu đồ
// ---------------------------------------------------------------------------

/** Cột xếp chồng theo ngày (lịch sử chạy quy tắc). */
export function StackedBars({ days, series, summary, height = 200 }: { days: { label: string; values: Record<string, number> }[]; series: { key: string; label: string; color: string }[]; summary: string; height?: number }) {
  const W = 420;
  const H = height;
  const pad = { l: 28, r: 8, t: 18, b: 26 };
  const totals = days.map((d) => series.reduce((s, x) => s + (d.values[x.key] ?? 0), 0));
  const max = Math.max(1, ...totals);
  const niceMax = max <= 5 ? 5 : Math.ceil(max / 5) * 5;
  const bw = (W - pad.l - pad.r) / Math.max(1, days.length);
  const y = (v: number) => H - pad.b - (v / niceMax) * (H - pad.t - pad.b);
  return (
    <figure className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={summary}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={W - pad.r} y1={y(niceMax * f)} y2={y(niceMax * f)} stroke="var(--color-border)" />
            <text x={pad.l - 6} y={y(niceMax * f) + 4} fontSize={10} textAnchor="end" fill="var(--color-muted)">{Math.round(niceMax * f)}</text>
          </g>
        ))}
        {days.map((d, i) => {
          let acc = 0;
          const x = pad.l + i * bw + bw * 0.2;
          return (
            <g key={d.label}>
              {series.map((s) => {
                const v = d.values[s.key] ?? 0;
                if (!v) return null;
                const y0 = y(acc);
                acc += v;
                const y1 = y(acc);
                return <rect key={s.key} x={x} y={y1} width={bw * 0.6} height={Math.max(0, y0 - y1)} fill={s.color} rx={2}><title>{`${d.label} · ${s.label}: ${v}`}</title></rect>;
              })}
              {totals[i] ? <text x={x + bw * 0.3} y={y(totals[i]) - 4} fontSize={10} textAnchor="middle" fontWeight={700} fill="var(--color-navy)">{totals[i]}</text> : null}
              <text x={x + bw * 0.3} y={H - 8} fontSize={10} textAnchor="middle" fill="var(--color-muted)">{d.label}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-3 text-xs text-muted">
        {series.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />{s.label}</span>
        ))}
      </figcaption>
      <div className="sr-only"><table>
        <caption>{summary}</caption>
        <thead><tr><th>Ngày</th>{series.map((s) => <th key={s.key}>{s.label}</th>)}</tr></thead>
        <tbody>{days.map((d) => <tr key={d.label}><td>{d.label}</td>{series.map((s) => <td key={s.key}>{d.values[s.key] ?? 0}</td>)}</tr>)}</tbody>
      </table></div>
    </figure>
  );
}

/** Khoảng tin cậy nằm ngang cho từng biến thể và chênh lệch (đường 0 để thấy có chứa 0 hay không). */
export function IntervalPlot({ rows, format, summary, zero }: { rows: { key: string; label: string; low: number; mid: number; high: number; color: string }[]; format: (v: number) => string; summary: string; zero?: boolean }) {
  if (!rows.length) return <p className="text-sm text-muted">Chưa có dữ liệu để tính khoảng tin cậy.</p>;
  const lo = Math.min(...rows.map((r) => r.low), zero ? 0 : Infinity);
  const hi = Math.max(...rows.map((r) => r.high), zero ? 0 : -Infinity);
  const span = hi - lo || Math.abs(hi) || 1;
  const min = lo - span * 0.1;
  const max = hi + span * 0.1;
  const W = 420;
  const rowH = 44;
  const H = rows.length * rowH + 30;
  const padL = 34;
  const padR = 12;
  const x = (v: number) => padL + ((v - min) / (max - min)) * (W - padL - padR);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + (max - min) * f);
  return (
    <figure className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={summary}>
        {ticks.map((tv, i) => (
          <g key={i}>
            <line x1={x(tv)} x2={x(tv)} y1={6} y2={H - 22} stroke="var(--color-border)" />
            <text x={x(tv)} y={H - 6} fontSize={10} textAnchor="middle" fill="var(--color-muted)">{format(tv)}</text>
          </g>
        ))}
        {zero ? <line x1={x(0)} x2={x(0)} y1={6} y2={H - 22} stroke="var(--color-navy)" strokeDasharray="4 3" /> : null}
        {rows.map((r, i) => {
          const cy = 14 + i * rowH + 16;
          return (
            <g key={r.key}>
              <text x={4} y={cy + 4} fontSize={12} fontWeight={700} fill="var(--color-navy)">{r.key}</text>
              <line x1={x(r.low)} x2={x(r.high)} y1={cy} y2={cy} stroke={r.color} strokeWidth={3} strokeLinecap="round" />
              <line x1={x(r.low)} x2={x(r.low)} y1={cy - 6} y2={cy + 6} stroke={r.color} strokeWidth={2} />
              <line x1={x(r.high)} x2={x(r.high)} y1={cy - 6} y2={cy + 6} stroke={r.color} strokeWidth={2} />
              <circle cx={x(r.mid)} cy={cy} r={5} fill={r.color} stroke="#fff" strokeWidth={2} />
              <text x={Math.min(Math.max(x(r.mid), 90), W - 90)} y={cy - 10} fontSize={10} textAnchor="middle" fill="var(--color-text)">{`${format(r.mid)} [${format(r.low)}; ${format(r.high)}]`}</text>
            </g>
          );
        })}
      </svg>
      <div className="sr-only"><table>
        <caption>{summary}</caption>
        <thead><tr><th>Dòng</th><th>Ước lượng</th><th>Cận dưới</th><th>Cận trên</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.key}><td>{r.label}</td><td>{format(r.mid)}</td><td>{format(r.low)}</td><td>{format(r.high)}</td></tr>)}</tbody>
      </table></div>
    </figure>
  );
}

/** Thẻ số liệu gọn (icon + nhãn + giá trị + ghi chú). */
export function StatTile({ icon, label, value, note, tone = "info" }: { icon: React.ReactNode; label: string; value: React.ReactNode; note?: React.ReactNode; tone?: "info" | "success" | "warning" | "danger" }) {
  const ic = tone === "success" ? "bg-success-soft text-success" : tone === "warning" ? "bg-warning-soft text-warning" : tone === "danger" ? "bg-danger-soft text-danger" : "bg-primary-soft text-primary";
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-lg", ic)}>{icon}</span>
      <div className="min-w-0">
        <p className="truncate text-sm text-text">{label}</p>
        <p className="mt-0.5 text-[26px] font-bold leading-tight text-navy tabular-nums">{value}</p>
        {note ? <p className="mt-0.5 text-xs text-muted">{note}</p> : null}
      </div>
    </div>
  );
}

/** Thẻ lựa chọn dạng radio (cấp tự động, chế độ). */
export function ChoiceCard({ selected, onSelect, icon, title, description, disabled, disabledReason, name }: { selected: boolean; onSelect?: () => void; icon: React.ReactNode; title: string; description: string; disabled?: boolean; disabledReason?: string | null; name: string }) {
  return (
    <label className={cn("relative flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border bg-surface p-4 shadow-card transition-colors", selected ? "border-primary ring-1 ring-primary" : "border-border hover:border-primary/50", disabled && "cursor-not-allowed opacity-60")} title={disabled ? disabledReason ?? undefined : undefined}>
      <input type="radio" name={name} className="sr-only" checked={selected} disabled={disabled} onChange={() => onSelect?.()} />
      <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", selected ? "bg-primary text-white" : "bg-primary-soft text-primary")}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-bold text-navy">{title}</span>
        <span className="mt-0.5 block text-[13px] text-muted">{description}</span>
      </span>
      <span aria-hidden className={cn("mt-1 h-4 w-4 shrink-0 rounded-full border-2", selected ? "border-primary bg-primary shadow-[inset_0_0_0_3px_#fff]" : "border-border-strong")} />
    </label>
  );
}
