"use client";
/**
 * Thành phần dùng chung nhóm G4 (SOP, lượt chạy, đọc và đào tạo): kiểu dữ liệu từ API, thanh chuyển giữa các màn SOP,
 * hiển thị tỷ lệ có tử/mẫu số, nội dung tài liệu dạng văn bản thuần (không HTML), bảng/thẻ đáp ứng 390px.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn, StatusBadge } from "@taki/design-system";
import { SOP_STATE, RUN_STATE, EXTERNAL_STATE, EXCEPTION_STATUS, IMPROVEMENT_STATUS, READING_STATE, type Tone } from "@taki/contracts";
import type { MemberLite } from "@/components/common";
import { pct } from "@/lib/format";

// ---------------------------------------------------------------- kiểu dữ liệu API

export interface StepView {
  id: string;
  ordinal: number;
  title: string;
  role: string;
  role_label: string;
  next: string | null;
  next_title: string | null;
  branches: { condition: string; label: string; next: string; next_title: string | null; is_default: boolean }[];
  terminal: boolean;
  outcome: string | null;
  outcome_label: string | null;
  wait_for: string | null;
  wait_label: string | null;
  max_attempts: number | null;
  on_limit: string | null;
  on_limit_title: string | null;
  evidence: { key: string; label: string; type: string | null }[];
  checklist: { key: string; label: string; required: boolean }[];
  output_schema: Record<string, string>;
  sla: { ref: string | null; label: string; minutes: null; minutes_reason: string } | null;
  external_action: string | null;
  alert_on_overdue: string | null;
}

export interface IssueView {
  code: string;
  severity: "error" | "warning";
  step_id: string | null;
  branch: string | null;
  message: string;
  step_title: string | null;
  branch_label: string | null;
  via: { step_id: string; step_title: string; branch: string | null; branch_label: string | null }[];
}

export interface ValidationView {
  valid: boolean;
  error_count: number;
  warning_count: number;
  issues: IssueView[];
  checked_at?: string;
}

export interface SopDefinitionRaw {
  id?: string;
  trigger: string;
  input_required?: string[];
  sla_policy_ref?: string | null;
  start?: string;
  steps: Record<string, any>[];
}

export interface SopDetail {
  sop: {
    id: string;
    code: string;
    title: string;
    purpose: string;
    scope_label: string;
    version_label: string;
    state: string;
    state_label: string;
    state_note: string | null;
    trigger: string;
    trigger_label: string;
    input_required: { key: string; label: string }[];
    sla: { ref: string | null; label: string; minutes: null; minutes_reason: string };
    outputs: { step_id: string; outcome: string | null; label: string }[];
    evidence_all: { key: string; label: string }[];
    definition: SopDefinitionRaw;
    definition_hash: string;
    version: number;
    owner: MemberLite | null;
    author: MemberLite | null;
    document: { id: string; code: string; title: string; classification: string; version_id: string; version_label: string; version_state: string; effective_from: string | null };
    steps: StepView[];
    start: string | null;
    validation: ValidationView;
    last_validation: (ValidationView & { checked_at?: string }) | null;
    is_demo: boolean;
    updated_at: string | null;
  };
  versions: { id: string; version_label: string; state: string; state_label: string; is_this: boolean }[];
  newer_versions: { id: string; version_label: string; state: string; state_label: string }[];
  open_runs: { id: string; code: string; state: string; current_step_id: string | null; owner_member_id: string | null }[];
  editable: { ok: boolean; reason: string | null };
  can_run: { ok: boolean; reason: string | null };
  note: string;
}

export interface ExecView {
  id: string;
  step_id: string;
  step_title: string;
  attempt: number;
  role_label: string;
  owner: MemberLite | null;
  state: string;
  state_label: string;
  checklist: { key: string; label: string; required: boolean; checked: boolean }[];
  checklist_saved_at: string | null;
  evidence: { key: string; label: string; type: string | null; value: string | null; source_system: string }[];
  branch_taken: string | null;
  branch_label: string | null;
  result: string | null;
  external_ref: string;
  external_state: string;
  external_state_label: string;
  external_id: string | null;
  revision: number;
  started_at: string | null;
  completed_at: string | null;
  completed_by: MemberLite | null;
}

export interface RunDetail {
  run: { id: string; code: string; state: string; state_label: string; trigger_ref: string; outcome: string | null; outcome_label: string | null; owner: MemberLite | null; inputs: Record<string, unknown>; attempts: Record<string, number>; started_by: string; started_at: string | null; completed_at: string | null; cancel_reason: string | null; revision: number; is_demo: boolean; policy_version: string };
  pinned: { sop_definition_id: string; code: string; version_label: string; title: string; definition_hash: string; sop_state: string; document: { id: string; code: string; title: string; version_id: string } };
  steps: StepView[];
  executions: ExecView[];
  current: (ExecView & { step: StepView; missing_evidence: { key: string; label: string }[]; missing_checklist: { key: string; label: string }[] }) | null;
  evidence_records: { id: string; step_id: string; key: string; label: string; ref: string; source_system: string; is_simulated: boolean; verified: boolean; verify_note: string; added_by: MemberLite | null; added_at: string | null }[];
  workspace: { status: string; sandbox: boolean; label: string; last_success_at: string | null };
  newer_versions: { id: string; version_label: string; state: string; state_label: string; title: string }[];
  migrations: { id: string; code: string; from: { id: string; version_label: string | null }; to: { id: string; version_label: string | null }; completed_steps: string[]; step_mapping: Record<string, string | null>; risk: string; reason: string; status: string; proposed_by: MemberLite | null; created_at: string | null; approval: { id: string; code: string; content_hash: string; state: string; reviewers: (MemberLite | null)[]; decided_by: MemberLite | null; decided_at: string | null; decision_reason: string | null; can_decide: boolean } | null }[];
  exceptions: { id: string; code: string; step_id: string; step_title: string; title: string; status: string; status_label: string; valid_until: string | null; approver: MemberLite | null }[];
  can: { complete: { ok: boolean; reason: string | null }; workspace_task: { ok: boolean; reason: string | null }; propose_migration: { ok: boolean; reason: string | null; target: { id: string; version_label: string } | null }; cancel: { ok: boolean; reason: string | null } };
  note: string;
}

export interface Ratio {
  n: number | null;
  d: number;
  rate: number | null;
  reason: string | null;
}

// ---------------------------------------------------------------- nhãn trạng thái

export function SopStateChip({ state, note }: { state: string; note?: string | null }) {
  const d = SOP_STATE[state] ?? { label: state, tone: "neutral" as Tone };
  return <StatusBadge tone={d.tone} title={note ?? undefined}>{d.label}</StatusBadge>;
}

export function RunStateChip({ state }: { state: string }) {
  const d = RUN_STATE[state] ?? { label: state, tone: "neutral" as Tone };
  return <StatusBadge tone={d.tone}>{d.label}</StatusBadge>;
}

export function ExternalChip({ state }: { state: string }) {
  const d = EXTERNAL_STATE[state] ?? { label: state, tone: "neutral" as Tone };
  return <StatusBadge tone={d.tone}>{d.label}</StatusBadge>;
}

export function ExceptionChip({ state }: { state: string }) {
  const d = EXCEPTION_STATUS[state] ?? { label: state, tone: "neutral" as Tone };
  return <StatusBadge tone={d.tone}>{d.label}</StatusBadge>;
}

export function ImprovementChip({ state }: { state: string }) {
  const d = IMPROVEMENT_STATUS[state] ?? { label: state, tone: "neutral" as Tone };
  return <StatusBadge tone={d.tone}>{d.label}</StatusBadge>;
}

export function ReadingChip({ state }: { state: string }) {
  const d = READING_STATE[state] ?? { label: state, tone: "neutral" as Tone };
  return <StatusBadge tone={d.tone}>{d.label}</StatusBadge>;
}

/** "3 / 4 người · 75%"; null có lý do (không thay bằng 0). */
export function RatioText({ r, unit = "người", showRate = true }: { r: Ratio | null | undefined; unit?: string; showRate?: boolean }) {
  if (!r) return <span className="text-muted">Chưa có dữ liệu</span>;
  if (r.n === null) return <span className="text-muted">{r.reason ?? "Chưa có dữ liệu"}</span>;
  return (
    <span className="tabular-nums">
      {r.n} / {r.d} {unit}
      {showRate ? <span className="text-muted"> · {r.rate === null ? r.reason ?? "Chưa đủ dữ liệu" : pct(r.rate)}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------- điều hướng giữa các màn SOP

export function SopTabs({ id }: { id: string }) {
  const path = usePathname();
  const tabs = [
    { href: `/sops/${id}/design`, label: "Thiết kế theo bước", code: "M19" },
    { href: `/sops/${id}/flow`, label: "Sơ đồ luồng", code: "M20" },
    { href: `/sops/${id}/checklist`, label: "Biểu mẫu và checklist", code: "M21" }
  ];
  return (
    <nav aria-label="Các màn của SOP" className="mb-5 flex max-w-full gap-1 overflow-x-auto border-b border-border">
      {tabs.map((t) => {
        const active = path === t.href;
        return (
          <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined} className={cn("-mb-px inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-semibold", active ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Nhãn phiên bản kèm trạng thái và lựa chọn bản khác cùng mã. */
export function VersionSwitch({ detail, base }: { detail: SopDetail; base: "design" | "flow" | "checklist" }) {
  if (detail.versions.length <= 1) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Phiên bản khác của SOP">
      <span className="text-muted">Phiên bản:</span>
      {detail.versions.map((v) => (
        <Link key={v.id} href={`/sops/${v.id}/${base}`} aria-current={v.is_this ? "page" : undefined} className={cn("inline-flex min-h-9 items-center gap-1 rounded-md border px-2.5", v.is_this ? "border-primary bg-primary-soft font-semibold text-primary" : "border-border bg-surface text-navy hover:border-primary")}>
          {v.version_label} · {v.state_label}
        </Link>
      ))}
    </div>
  );
}

/** Nội dung tài liệu là dữ liệu không đáng tin: hiển thị văn bản thuần, tiêu đề theo dòng bắt đầu bằng "#", không HTML. */
export function PlainDoc({ text, className }: { text: string; className?: string }) {
  const lines = text.split(/\r?\n/);
  return (
    <div className={cn("space-y-2 text-base leading-relaxed text-text", className)}>
      {lines.map((ln, i) => {
        const m = /^(#{1,4})\s+(.*)$/.exec(ln);
        if (m) {
          const lvl = m[1].length;
          return <p key={i} className={cn("font-bold text-navy", lvl === 1 ? "text-lg" : "pt-2 text-base")}>{m[2]}</p>;
        }
        if (!ln.trim()) return null;
        if (/^\s*[-*]\s+/.test(ln)) return <p key={i} className="pl-4 before:-ml-3 before:mr-1.5 before:content-['•']">{ln.replace(/^\s*[-*]\s+/, "")}</p>;
        return <p key={i}>{ln}</p>;
      })}
    </div>
  );
}

/** Cảnh báo khi mất mạng: không xếp hàng thao tác, nhập lại khi có mạng. */
export function OfflineNote({ online, what }: { online: boolean; what: string }) {
  if (online) return null;
  return (
    <div role="status" className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning">
      Đang ngoại tuyến: {what} không được xếp hàng tự gửi lại. Khi có mạng, tải lại bản mới nhất rồi thao tác lại.
    </div>
  );
}

export function stepNumber(title: string): string {
  const m = /^(\d{2})\s*·/.exec(title);
  return m ? m[1] : "";
}
