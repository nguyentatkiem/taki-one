"use client";
/** Component nghiệp vụ: ApprovalDiff, EvidencePanel, CheckList, BudgetGuard, AuditTimeline, AIResponse, StateBadge. */
import * as React from "react";
import { ArrowRight, CheckCircle2, Sparkles, XCircle, FileText, Clock3 } from "lucide-react";
import { STATE_LABELS } from "@taki/contracts";
import { StatusBadge, cn, type Tone } from "./core";

export function ApprovalDiff({ before, after, beforeLabel = "Hiện tại", afterLabel = "Đề xuất", delta, deltaTone = "info", note }: { before: React.ReactNode; after: React.ReactNode; beforeLabel?: string; afterLabel?: string; delta?: React.ReactNode; deltaTone?: Tone; note?: React.ReactNode }) {
  return (
    <div>
      <div className="flex flex-wrap items-stretch gap-3">
        <div className="min-w-[140px] flex-1 rounded-lg border border-border bg-subtle/60 px-4 py-3">
          <p className="text-xs text-muted">{beforeLabel}</p>
          <p className="mt-1 text-xl font-bold text-navy tabular-nums">{before}</p>
        </div>
        <div className="flex items-center text-muted" aria-hidden>
          <ArrowRight className="h-5 w-5" />
        </div>
        <div className="min-w-[140px] flex-1 rounded-lg border border-primary/40 bg-primary-soft px-4 py-3">
          <p className="text-xs text-primary">{afterLabel}</p>
          <p className="mt-1 text-xl font-bold text-primary tabular-nums">{after}</p>
        </div>
        {delta ? (
          <div className={cn("flex min-w-[120px] flex-col justify-center rounded-lg border px-4 py-3 text-center", deltaTone === "danger" ? "border-danger/30 bg-danger-soft text-danger" : deltaTone === "success" ? "border-success/30 bg-success-soft text-success" : "border-primary/30 bg-primary-soft text-primary")}>
            {delta}
          </div>
        ) : null}
      </div>
      {note ? <p className="mt-2 text-xs text-muted">{note}</p> : null}
    </div>
  );
}

export function CheckList({ items }: { items: { label: React.ReactNode; ok: boolean; detail?: React.ReactNode }[] }) {
  return (
    <ul className="space-y-2.5">
      {items.map((c, i) => (
        <li key={i} className="flex items-start gap-2.5 text-sm">
          {c.ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-label="Đạt" /> : <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-label="Chưa đạt" />}
          <span>
            <span className={cn("font-medium", c.ok ? "text-text" : "text-danger")}>{c.label}</span>
            {c.detail ? <span className="block text-xs text-muted">{c.detail}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function EvidencePanel({ items, snapshotId, asOf }: { items: { label: React.ReactNode; value: React.ReactNode; source?: string; note?: React.ReactNode }[]; snapshotId?: string | null; asOf?: string | null }) {
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((e, i) => (
          <div key={i} className="rounded-lg border border-border px-4 py-3">
            <p className="text-xs text-muted">{e.label}</p>
            <p className="mt-1 text-lg font-bold text-navy tabular-nums">{e.value}</p>
            {e.source || e.note ? <p className="mt-0.5 text-[11px] text-muted">{[e.source && `Nguồn: ${e.source}`, e.note].filter(Boolean).join(" · ")}</p> : null}
          </div>
        ))}
      </div>
      {snapshotId || asOf ? (
        <p className="mt-2 text-xs text-muted">
          {snapshotId ? `Snapshot ${snapshotId}` : ""}
          {asOf ? ` · dữ liệu tính đến ${asOf}` : ""}
        </p>
      ) : null}
    </div>
  );
}

export function BudgetGuard({ ceiling, spent, committed, reserved, buffer, available, need, format, ok }: { ceiling: string; spent: string; committed: string; reserved: string; buffer: string; available: string; need?: string; format: (v: string) => string; ok?: boolean }) {
  const c = Number(ceiling) || 1;
  const seg = (v: string, color: string, label: string) => ({ w: (Number(v) / c) * 100, color, label, v });
  const parts = [seg(spent, "var(--color-navy)", "Đã chi"), seg(committed, "var(--color-primary)", "Nghĩa vụ dự báo"), seg(reserved, "var(--color-warning)", "Đang giữ chỗ"), seg(buffer, "var(--color-border-strong)", "Đệm an toàn")];
  return (
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded bg-subtle" role="img" aria-label={`Trần ${format(ceiling)}, khả dụng ${format(available)}`}>
        {parts.map((p) => (
          <div key={p.label} style={{ width: `${Math.max(0, p.w)}%`, background: p.color }} title={`${p.label}: ${format(p.v)}`} />
        ))}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
        {parts.map((p) => (
          <div key={p.label} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />
            <dt className="text-muted">{p.label}</dt>
            <dd className="ml-auto font-semibold text-navy tabular-nums">{format(p.v)}</dd>
          </div>
        ))}
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-subtle ring-1 ring-border" />
          <dt className="text-muted">Khả dụng</dt>
          <dd className="ml-auto font-semibold text-success tabular-nums">{format(available)}</dd>
        </div>
      </dl>
      {need !== undefined ? (
        <p className={cn("mt-2 text-xs font-semibold", ok ? "text-success" : "text-danger")}>
          {ok ? "Đủ" : "Không đủ"} để giữ chỗ {format(need)} cho thay đổi này
        </p>
      ) : null}
    </div>
  );
}

export function AuditTimeline({ items }: { items: { at: string; title: React.ReactNode; actor?: React.ReactNode; detail?: React.ReactNode; tone?: Tone }[] }) {
  return (
    <ol className="relative space-y-4 border-l border-border pl-5">
      {items.map((it, i) => (
        <li key={i} className="relative">
          <span className={cn("absolute -left-[27px] top-1 h-3 w-3 rounded-full border-2 border-white", it.tone === "danger" ? "bg-danger" : it.tone === "warning" ? "bg-warning" : it.tone === "success" ? "bg-success" : "bg-primary")} />
          <p className="text-xs text-muted">
            <Clock3 className="mr-1 inline h-3 w-3" aria-hidden />
            {it.at}
            {it.actor ? <> · {it.actor}</> : null}
          </p>
          <p className="text-sm font-semibold text-navy">{it.title}</p>
          {it.detail ? <p className="text-xs text-muted">{it.detail}</p> : null}
        </li>
      ))}
    </ol>
  );
}

export function AIResponse({ children, sources, hypothesis, className }: { children: React.ReactNode; sources?: { label: string; ref: string; onOpen?: () => void }[]; hypothesis?: boolean; className?: string }) {
  return (
    <div className={cn("rounded-lg border border-ai/25 bg-ai-soft/50 p-4", className)}>
      <p className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ai">
        <Sparkles className="h-3.5 w-3.5" aria-hidden />
        Trợ lý AI {hypothesis ? "· có phần giả thuyết" : ""}
      </p>
      <div className="text-sm leading-relaxed text-text">{children}</div>
      {sources?.length ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {sources.map((s) => (
            <button key={s.ref} type="button" onClick={s.onOpen} className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-muted hover:text-primary">
              <FileText className="h-3 w-3" aria-hidden />
              {s.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const STATE_TONE: Record<string, Tone> = {
  // chung
  draft: "neutral", submitted: "warning", pending: "warning", approved: "info", rejected: "danger", cancelled: "neutral", expired: "neutral", invalidated: "danger", revoked: "danger",
  active: "success", retired: "neutral", superseded: "neutral", closed: "neutral", completed: "success", in_progress: "pending", failed: "danger", queued: "pending", running: "pending", done: "success", blocked: "danger",
  // nhân sự, hợp đồng
  prehire: "info", exiting: "warning", ended: "neutral", probation: "info", official: "success", notice: "warning",
  pending_signature: "warning", signed: "success", terminated: "neutral", final_pay_pending: "warning",
  // công, phép
  proposed: "neutral", reviewed: "info", applied: "success", withdrawn: "neutral", appealed: "warning",
  collecting: "pending", calculated: "info", locked: "success", reopened: "warning", explained: "warning", dismissed: "neutral",
  open: "warning", resolved: "success", escalated: "danger", reconciled: "success",
  // quy tắc, lương
  validated: "info", needs_review: "danger", calculating: "pending", checked: "info", linked_run: "success", accepted_with_reason: "neutral",
  published: "success", viewed: "success",
  // chi trả
  prepared: "neutral", exported: "info", acknowledged: "info", settled: "success", unknown: "warning", reconciling: "pending", partially_settled: "warning",
  // hiệu suất
  frozen: "info", reviewed_final: "success", calibrated: "info", finalized: "success", scored: "success", missing: "neutral", provisional: "warning", incomplete: "warning",
  // AI, kết nối
  generated: "neutral", human_review: "warning", verified: "success", candidate: "neutral", evaluating: "pending", insufficient_data: "warning", complete: "success",
  healthy: "success", degraded: "warning", offline: "danger", not_configured: "neutral", disabled: "neutral", online: "success",
  waiting_employee: "warning", received: "neutral", verifying: "pending", partially_completed: "warning"
};

/** Nhãn trạng thái thống nhất. accepted/queued không bao giờ hiển thị là "đã đăng"; chỉ published_verified mới là cuối. */
export function StateBadge({ state, label }: { state: string; label?: string }) {
  return <StatusBadge tone={STATE_TONE[state] ?? "neutral"}>{label ?? STATE_LABELS[state] ?? state}</StatusBadge>;
}

/** Giữ tên cũ cho tương thích. */
export const OperationStateBadge = StateBadge;
