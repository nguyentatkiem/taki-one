"use client";
/**
 * Thành phần dùng chung của nhóm màn G6 (S35-S40): bảng gọn có cuộn ngang, tiền theo từng currency, tỷ lệ kèm
 * tử/mẫu, theo dõi job tới khi xong, nhãn agent và kết luận thử nghiệm.
 */
import * as React from "react";
import { StatusBadge, cn, type Tone } from "@taki/design-system";
import { useApi } from "@/lib/api";
import { moneyFull, money as moneyShort, number, percent } from "@/lib/format";

export const AGENT_NAMES: Record<string, string> = {
  A01: "SEO Orchestrator", A02: "Industry Knowledge", A03: "Research & SERP", A04: "Strategy & Topic", A05: "Technical Auditor", A06: "Content Architect",
  A07: "Writer & Refresher", A08: "Editorial & Fact QA", A09: "Link & Schema", A10: "Publisher", A11: "Analyst & AI Visibility", A12: "Learning & Policy"
};

export const VERDICT: Record<string, { label: string; tone: Tone }> = {
  insufficient_evidence: { label: "Chưa đủ dữ liệu", tone: "warning" },
  positive_observed: { label: "Tăng quan sát được", tone: "success" },
  negative_observed: { label: "Giảm quan sát được", tone: "danger" },
  no_clear_change: { label: "Không thay đổi rõ", tone: "neutral" }
};

export const SEVERITY: Record<string, { label: string; tone: Tone }> = {
  critical: { label: "Nghiêm trọng", tone: "danger" },
  high: { label: "Cao", tone: "danger" },
  medium: { label: "Trung bình", tone: "warning" },
  low: { label: "Thấp", tone: "info" },
  info: { label: "Thông tin", tone: "neutral" }
};

export interface MiniColumn<T> {
  key: string;
  header: React.ReactNode;
  cell: (r: T) => React.ReactNode;
  align?: "left" | "right" | "center";
  className?: string;
}

/** Bảng gọn: cuộn ngang trong vùng riêng (không tràn trang ở 390px), caption cho trình đọc màn hình. */
export function MiniTable<T>({ columns, rows, rowKey, caption, empty, onRowClick, dense, footer }: { columns: MiniColumn<T>[]; rows: T[]; rowKey: (r: T) => string; caption: string; empty?: React.ReactNode; onRowClick?: (r: T) => void; dense?: boolean; footer?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="bg-table-head text-navy">
            <tr>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={cn("whitespace-nowrap px-3 py-2.5 font-semibold", c.align === "right" ? "text-right" : c.align === "center" ? "text-center" : "text-left")}>{c.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-3 py-6 text-center text-sm text-muted">{empty ?? "Không có dữ liệu trong phạm vi lọc"}</td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr
                  key={rowKey(r)}
                  tabIndex={onRowClick ? 0 : undefined}
                  onClick={onRowClick ? () => onRowClick(r) : undefined}
                  onKeyDown={onRowClick ? (e) => { if (e.key === "Enter") onRowClick(r); } : undefined}
                  className={cn("border-t border-border bg-surface", onRowClick && "cursor-pointer hover:bg-primary-soft/40 focus-visible:outline-2 focus-visible:outline-primary")}
                >
                  {columns.map((c) => (
                    <td key={c.key} className={cn("px-3 text-text", dense ? "py-2" : "py-2.5", c.align === "right" ? "text-right tabular-nums" : c.align === "center" ? "text-center" : "text-left", c.className)}>{c.cell(r)}</td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {footer ? <div className="mt-2 text-xs text-muted">{footer}</div> : null}
    </div>
  );
}

/** Tiền theo từng loại tiền (không cộng khác currency). */
export function MoneyByCurrency({ by, full, empty = "N/A", className }: { by: Record<string, string> | null | undefined; full?: boolean; empty?: string; className?: string }) {
  const entries = Object.entries(by ?? {});
  if (!entries.length) return <span className={className}>{empty}</span>;
  return (
    <span className={cn("inline-flex flex-col", className)}>
      {entries.map(([cur, v]) => (
        <span key={cur} className="tabular-nums">{full ? moneyFull(v, cur) : moneyShort(v, cur)}</span>
      ))}
    </span>
  );
}

export interface RatioLike { value: number | null; numerator?: number | null; denominator?: number | null; reason_null?: string | null; label?: string }

/** Tỷ lệ kèm tử/mẫu; null hiện N/A + lý do (không thay bằng 0). */
export function RatioText({ r, digits = 1 }: { r: RatioLike | null | undefined; digits?: number }) {
  if (!r || r.value === null || r.value === undefined) return <span title={r?.reason_null ?? undefined}>N/A{r?.reason_null ? <span className="ml-1 text-xs text-muted">({r.reason_null})</span> : null}</span>;
  return (
    <span>
      <span className="font-semibold tabular-nums">{percent(r.value, digits)}</span>
      {r.numerator !== undefined && r.denominator !== undefined && r.numerator !== null && r.denominator !== null ? <span className="ml-1 text-xs text-muted">({number(r.numerator)}/{number(r.denominator)})</span> : null}
    </span>
  );
}

export interface JobInfo { id: string; queue: string; kind: string; state: string; attempts: number; last_error: string | null; result: unknown; updated_at: string | null }
const TERMINAL = ["done", "failed", "dead", "cancelled", "invalid_scope", "blocked"];
const JOB_TONE: Record<string, Tone> = { done: "success", failed: "danger", dead: "danger", cancelled: "neutral", invalid_scope: "danger", blocked: "warning", queued: "pending", running: "pending" };
const JOB_LABEL: Record<string, string> = { done: "Hoàn tất", failed: "Lỗi", dead: "Hết lượt thử", cancelled: "Đã huỷ", invalid_scope: "Sai phạm vi", blocked: "Bị chặn", queued: "Trong hàng đợi", running: "Đang chạy" };

export function JobBadge({ state }: { state: string }) {
  return <StatusBadge tone={JOB_TONE[state] ?? "neutral"}>{JOB_LABEL[state] ?? state}</StatusBadge>;
}

/** Theo dõi job (GET /jobs/:id) tới trạng thái cuối, rồi gọi onDone một lần. */
export function JobWatcher({ jobId, onDone, label = "Tác vụ" }: { jobId: string | null; onDone?: (j: JobInfo) => void; label?: string }) {
  const [done, setDone] = React.useState(false);
  const fired = React.useRef<string | null>(null);
  React.useEffect(() => { setDone(false); }, [jobId]);
  const st = useApi<JobInfo>(jobId && !done ? `/jobs/${jobId}` : null, { pollMs: 1500 });
  React.useEffect(() => {
    if (st.data && TERMINAL.includes(st.data.state) && fired.current !== st.data.id) {
      fired.current = st.data.id;
      setDone(true);
      onDone?.(st.data);
    }
  }, [st.data, onDone]);
  if (!jobId) return null;
  return (
    <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-subtle/60 px-3 py-2 text-xs text-muted">
      <span className="font-semibold text-navy">{label}</span>
      <span>job {jobId}</span>
      {st.data ? <JobBadge state={st.data.state} /> : <StatusBadge tone="pending">Đang kiểm tra</StatusBadge>}
      {st.data?.last_error ? <span className="text-danger">{st.data.last_error}</span> : null}
    </div>
  );
}

export function Chip({ children, tone = "neutral", title }: { children: React.ReactNode; tone?: Tone; title?: string }) {
  return <StatusBadge tone={tone} icon={false} title={title}>{children}</StatusBadge>;
}

export function Stat({ label, value, sub, icon, tone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; icon?: React.ReactNode; tone?: "danger" | "success" | "warning" }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 shadow-card">
      {icon ? <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", tone === "danger" ? "bg-danger-soft text-danger" : tone === "warning" ? "bg-warning-soft text-warning" : tone === "success" ? "bg-success-soft text-success" : "bg-primary-soft text-primary")}>{icon}</span> : null}
      <div className="min-w-0">
        <p className="truncate text-sm text-muted">{label}</p>
        <p className="text-2xl font-bold leading-tight text-navy tabular-nums">{value}</p>
        {sub ? <p className="truncate text-xs text-muted">{sub}</p> : null}
      </div>
    </div>
  );
}

/** Lỗi thao tác hiển thị kèm mã + mã yêu cầu (bên cạnh toast). */
export function ActionError({ error }: { error: { message: string; code?: string; requestId?: string | null; fieldErrors?: Record<string, string> } | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
      <p className="font-semibold">{error.message}</p>
      {error.fieldErrors ? <ul className="mt-1 list-disc pl-4">{Object.entries(error.fieldErrors).map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul> : null}
      <p className="mt-0.5 text-muted">{error.code ? `Mã ${error.code}` : ""}{error.requestId ? ` · Yêu cầu ${error.requestId}` : ""}</p>
    </div>
  );
}

export function labelOfDate(ymd: string | null | undefined): string {
  if (!ymd) return "N/A";
  const [y, m, d] = ymd.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}
