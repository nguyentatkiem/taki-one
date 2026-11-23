"use client";
/**
 * G6 dùng chung cho 7 màn hiệu suất/phát triển: kiểu dữ liệu API, định dạng giá trị KPI theo đơn vị,
 * nhãn trạng thái điểm (đủ dữ liệu / chưa đủ dữ liệu / tạm tính), thông báo quy tắc, xử lý xung đột phiên bản.
 * Thiếu dữ liệu luôn hiển thị "Chưa đủ dữ liệu" hoặc N/A, không bao giờ hiển thị 0 thay thế.
 */
import * as React from "react";
import { Info, RefreshCw } from "lucide-react";
import { Button, Notice, StatusBadge, cn } from "@taki/design-system";
import type { ApiError } from "@/lib/api";
import { moneyFull, number, percent } from "@/lib/format";

// ---------- kiểu dữ liệu ----------
export interface ObservationDTO {
  id: string;
  value: string | null;
  numerator: string | null;
  denominator: string | null;
  sample_size: number | null;
  source_status: "fresh" | "stale" | "missing" | "disputed";
  missing_reason: string | null;
  source: string | null;
  source_ref: string | null;
  source_snapshot_id: string | null;
  window_from: string | null;
  window_to: string | null;
  revision: number;
  revision_reason: string | null;
  recorded_by: string;
  recorded_at: string | null;
}

export interface ScoreItem {
  scorecard_metric_id: string;
  metric_definition_id: string;
  code: string;
  name: string;
  unit: string;
  direction: string;
  weight: string;
  target: string | null;
  range_lo: string | null;
  range_hi: string | null;
  cap: string | null;
  min_sample: number | null;
  source: string;
  note: string | null;
  effective_from: string;
  effective_to: string | null;
  observation: ObservationDTO | null;
  status: "scored" | "missing" | "provisional";
  score: string | null;
  contribution: string | null;
  capped: boolean;
  reason: string | null;
}

export interface ScorecardDTO {
  id: string;
  employment_id: string;
  period: string;
  title: string;
  status: string;
  effective_from: string;
  acknowledgement_policy: string;
  acknowledged_at: string | null;
  version: number;
  template_code: string | null;
  job_family: string | null;
  weights_total: string;
  weights_ok: boolean;
  weights_message: string | null;
  coverage: string;
  observed_subtotal: string;
  final_score: string | null;
  score_status: "final" | "incomplete" | "provisional";
  score_reason: string | null;
  items: ScoreItem[];
  created_at: string | null;
  activated_at: string | null;
  finalized_at: string | null;
}

export interface PersonRef {
  employment_id: string;
  employee_code: string | null;
  full_name: string | null;
  unit_name?: string | null;
  position_title?: string | null;
}

// ---------- định dạng ----------
export const UNIT_LABEL: Record<string, string> = { VND: "VND", ratio: "Tỷ lệ (%)", count: "Số lượng", score_5: "Điểm (thang 5)", rubric_100: "Rubric 0-100" };
export const DIRECTION_LABEL: Record<string, string> = { higher_better: "Cao hơn tốt", lower_better: "Thấp hơn tốt", range: "Trong dải mục tiêu", milestone: "Theo mốc (rubric)" };

/** Giá trị KPI theo đơn vị; null → "N/A" (không phải 0). */
export function fmtMetric(v: string | null | undefined, unit: string): string {
  if (v === null || v === undefined) return "N/A";
  const n = Number(v);
  switch (unit) {
    case "VND":
      return moneyFull(v);
    case "ratio":
      return percent(n, 1);
    case "score_5":
      return number(n, 2);
    default:
      return number(n, 2);
  }
}

export function fmtTarget(it: { target: string | null; unit: string; direction: string; range_lo: string | null; range_hi: string | null }): string {
  if (it.direction === "range") return `${fmtMetric(it.range_lo, it.unit)} đến ${fmtMetric(it.range_hi, it.unit)}`;
  if (it.target === null) return "N/A";
  const p = it.direction === "lower_better" ? "≤ " : it.direction === "higher_better" ? "≥ " : "";
  return `${p}${fmtMetric(it.target, it.unit)}`;
}

export function fmtScore(v: string | null | undefined): string {
  if (v === null || v === undefined) return "N/A";
  return number(Number(v), 2);
}

export function pctOf(v: string | null | undefined, digits = 0): string {
  if (v === null || v === undefined) return "N/A";
  return percent(Number(v), digits);
}

export function fmtRating(v: string | null | undefined): string {
  if (v === null || v === undefined) return "Chưa có";
  return `${number(Number(v), 1)} / 5`;
}

// ---------- nhãn trạng thái ----------
export function ScoreStatusBadge({ status }: { status: string | null | undefined }) {
  if (status === "final") return <StatusBadge tone="success">Đủ dữ liệu</StatusBadge>;
  if (status === "provisional") return <StatusBadge tone="warning">Tạm tính</StatusBadge>;
  if (status === "incomplete") return <StatusBadge tone="neutral">Chưa đủ dữ liệu</StatusBadge>;
  return <StatusBadge tone="neutral">Chưa chấm</StatusBadge>;
}

export function MetricStatusBadge({ status, source }: { status: "scored" | "missing" | "provisional"; source?: string | null }) {
  if (status === "scored") return <StatusBadge tone="success">{source === "disputed" ? "Đang phản biện" : "Đã xác thực"}</StatusBadge>;
  if (status === "provisional") return <StatusBadge tone="warning">{source === "disputed" ? "Đang phản biện" : source === "stale" ? "Nguồn cũ" : "Tạm tính"}</StatusBadge>;
  return <StatusBadge tone="neutral">Thiếu dữ liệu</StatusBadge>;
}

export const SC_STATUS_LABEL: Record<string, string> = { draft: "Đang soạn", reviewed: "Đã duyệt, chờ kích hoạt", active: "Đang hiệu lực", frozen: "Đã chốt số liệu", reviewed_final: "Đã chốt điểm cuối", closed: "Đã đóng" };
export function ScorecardStatusBadge({ status }: { status: string }) {
  const tone = status === "active" || status === "reviewed_final" ? "success" : status === "reviewed" || status === "frozen" ? "info" : status === "draft" ? "pending" : "neutral";
  return <StatusBadge tone={tone}>{SC_STATUS_LABEL[status] ?? status}</StatusBadge>;
}

export const REVIEW_STATUS_LABEL: Record<string, string> = { draft: "Đang thu thập", submitted: "Quản lý đã đề xuất", calibrated: "Đã hiệu chỉnh", finalized: "Đã chốt", appealed: "Đang khiếu nại", resolved: "Đã xử lý khiếu nại" };
export function ReviewStatusBadge({ status }: { status: string }) {
  const tone = status === "finalized" || status === "resolved" ? "success" : status === "appealed" ? "warning" : status === "calibrated" || status === "submitted" ? "info" : "pending";
  return <StatusBadge tone={tone}>{REVIEW_STATUS_LABEL[status] ?? status}</StatusBadge>;
}

/** Điểm cuối: null → "Chưa đủ dữ liệu" kèm subtotal quan sát (không phải điểm cuối). */
export function FinalScore({ value, status, subtotal, coverage, size = "md" }: { value: string | null; status: string; subtotal?: string | null; coverage?: string | null; size?: "md" | "lg" }) {
  if (value !== null) return <span className={cn("font-extrabold tabular-nums text-navy", size === "lg" ? "text-3xl" : "text-base")}>{fmtScore(value)}</span>;
  return (
    <span className="inline-flex flex-col">
      <span className={cn("font-bold text-muted", size === "lg" ? "text-xl" : "text-sm")}>{status === "provisional" ? "Tạm tính, chưa chốt" : "Chưa đủ dữ liệu"}</span>
      {subtotal !== undefined && subtotal !== null && coverage !== undefined && coverage !== null && Number(coverage) > 0 ? <span className="text-xs text-muted">Tạm tính trên phần đã quan sát: {fmtScore(subtotal)} (độ phủ {pctOf(coverage)}), không phải điểm cuối</span> : null}
    </span>
  );
}

export function CoverageBar({ coverage }: { coverage: string | null }) {
  const v = coverage === null ? null : Number(coverage);
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-20 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-label="Độ phủ dữ liệu" aria-valuenow={v === null ? undefined : Math.round(v * 100)} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn("h-full rounded-full", v !== null && v >= 1 ? "bg-success" : "bg-warning")} style={{ width: `${Math.min(1, v ?? 0) * 100}%` }} />
      </div>
      <span className="text-xs tabular-nums text-muted">{pctOf(coverage)}</span>
    </div>
  );
}

/** Thanh quy tắc nghiệp vụ hiển thị cố định trên màn. */
export function RuleNotice({ children, title = "Quy tắc dữ liệu" }: { children: React.ReactNode; title?: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary-soft px-4 py-3 text-sm text-navy">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
      <p>
        <b>{title}:</b> {children}
      </p>
    </div>
  );
}

/** Lỗi 409 VERSION_CONFLICT: không ghi đè, mở so sánh bằng cách tải lại bản hiện tại. */
export function ConflictBanner({ error, onReload }: { error: ApiError | null; onReload: () => void }) {
  if (!error || (error.code !== "VERSION_CONFLICT" && error.code !== "APPROVAL_STALE")) return null;
  return (
    <Notice tone="warning" title={error.code === "VERSION_CONFLICT" ? "Bản ghi đã thay đổi" : "Phê duyệt không còn khớp dữ liệu"}>
      <p>
        {error.message}
        {error.currentVersion ? ` (phiên bản hiện tại v${error.currentVersion})` : ""}. Thay đổi của bạn chưa được ghi. Tải lại để xem khác biệt rồi thao tác lại.
      </p>
      <div className="mt-2">
        <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} onClick={onReload}>
          Tải bản hiện tại
        </Button>
      </div>
    </Notice>
  );
}

/** Ô nhãn/giá trị nhỏ dạng thẻ. */
export function InfoTile({ label, value, icon, hint }: { label: string; value: React.ReactNode; icon?: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      {icon ? <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">{icon}</span> : null}
      <div className="min-w-0">
        <p className="text-xs text-muted">{label}</p>
        <div className="mt-0.5 break-words text-sm font-bold text-navy">{value}</div>
        {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
      </div>
    </div>
  );
}

/** Chọn từ danh sách có nhãn (label gắn với select để đọc màn hình). */
export function LabeledSelect({ label, value, onChange, options, className, disabled }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; className?: string; disabled?: boolean }) {
  const id = React.useId();
  return (
    <label htmlFor={id} className={cn("flex min-w-0 flex-col gap-1 text-xs font-semibold text-muted", className)}>
      {label}
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="h-10 w-full min-w-0 rounded-md border border-border-strong bg-surface px-3 text-sm font-normal text-navy focus:border-primary focus:outline-none disabled:bg-subtle">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export const PERIOD_OPTIONS = ["2026-11", "2026-12", "2027-01"];

export function errorText(e: ApiError | null | undefined): string | null {
  if (!e) return null;
  return e.fieldErrors ? Object.values(e.fieldErrors).join("; ") : e.message;
}
