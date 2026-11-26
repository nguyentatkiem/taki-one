"use client";
/**
 * Thành phần dùng chung của nhóm G3 (ca, xếp ca, ngoại lệ, phép, OT, bảng công, khoá kỳ):
 * chọn kỳ công, theo dõi job 202, mã ô công có chữ + màu, nhãn ca, lỗi theo trường, khối lỗi có mã yêu cầu.
 */
import * as React from "react";
import { CalendarDays } from "lucide-react";
import { Notice, Select, StatusBadge, cn, type Tone } from "@taki/design-system";
import { api, useApi, type ApiError } from "@/lib/api";
import { periodLabel } from "@/lib/format";

export interface PeriodOption { id: string; period: string; status: string; date_from: string; date_to: string; timesheet_version: number }

export function usePeriodOptions() {
  return useApi<{ options: PeriodOption[]; default_period: string | null; today: string }>("/time-period-options");
}

export const PERIOD_STATUS: Record<string, string> = { collecting: "đang thu thập", calculated: "đã tính", reviewed: "đã rà soát", locked: "đã khoá", reopened: "mở lại" };

/** Bộ chọn kỳ công (giá trị "" = kỳ mặc định do máy chủ chọn). */
export function PeriodPicker({ value, onChange, id = "g3-period" }: { value: string; onChange: (v: string) => void; id?: string }) {
  const opts = usePeriodOptions();
  const cur = value || opts.data?.default_period || "";
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-sm text-muted">
      <CalendarDays className="h-4 w-4" aria-hidden />
      <span className="sr-only">Kỳ công</span>
      <Select id={id} className="h-10 w-52" value={cur} onChange={(e) => onChange(e.target.value)} disabled={!opts.data}>
        {(opts.data?.options ?? []).map((o) => <option key={o.id} value={o.period}>{periodLabel(o.period)} · {PERIOD_STATUS[o.status] ?? o.status}</option>)}
      </Select>
    </label>
  );
}

export interface JobState { id: string; state: string; done: boolean; error: string | null; result: any }

/** Theo dõi job 202 tới khi kết thúc; không báo thành công khi job còn chạy. */
export function useJobPoll(jobId: string | null, onDone?: (j: JobState) => void, intervalMs = 1200) {
  const [job, setJob] = React.useState<JobState | null>(null);
  const cb = React.useRef(onDone);
  cb.current = onDone;
  React.useEffect(() => {
    if (!jobId) {
      setJob(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const r = await api.get<JobState>(`/jobs/${jobId}`);
        if (!alive) return;
        setJob(r.data);
        if (r.data.done) {
          cb.current?.(r.data);
          return;
        }
      } catch {
        if (!alive) return;
      }
      timer = setTimeout(tick, intervalMs);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, intervalMs]);
  return job;
}

export function fieldErr(err: ApiError | null | undefined, field: string): string | null {
  return err?.fieldErrors?.[field] ?? null;
}

export function ErrorNotice({ err }: { err: ApiError | null | undefined }) {
  if (!err) return null;
  return (
    <Notice tone="danger" title={err.message}>
      Mã {err.code}{err.requestId ? ` · Yêu cầu ${err.requestId}` : ""}
    </Notice>
  );
}

export function dmy(d: string | null | undefined): string {
  if (!d) return "N/A";
  return d.slice(0, 10).split("-").reverse().join("/");
}

export function hm(iso: string | null | undefined, timeZone = "Asia/Ho_Chi_Minh"): string {
  if (!iso) return "--:--";
  return new Intl.DateTimeFormat("vi-VN", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

export const WD = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
export function weekdayOf(d: string): number {
  return new Date(`${d}T00:00:00Z`).getUTCDay();
}

/** Mã ô công: có chữ (không chỉ màu) + màu nền theo nhóm. */
const CODE_STYLE: Record<string, string> = {
  X: "bg-success-soft text-success", "X-": "bg-warning-soft text-warning", "?": "bg-warning text-white", P: "bg-primary-soft text-primary", "X/P": "bg-primary-soft text-primary",
  KL: "bg-subtle text-navy", "Ô": "bg-subtle text-navy", R: "bg-primary-soft text-primary", "X/R": "bg-primary-soft text-primary", CT: "bg-cyan/20 text-navy", TX: "bg-cyan/20 text-navy",
  OT: "bg-ai-soft text-ai", L: "bg-primary-soft text-primary", N: "bg-subtle text-muted"
};
export const CODE_LABEL: Record<string, string> = {
  X: "Đủ công", "X-": "Thiếu giờ", "?": "Còn ngoại lệ / chờ duyệt", P: "Nghỉ phép", "X/P": "Làm + nghỉ phép", KL: "Nghỉ không lương", "Ô": "Nghỉ có lý do riêng",
  R: "Nghỉ riêng có lương", "X/R": "Làm + nghỉ riêng", CT: "Công tác", TX: "Làm từ xa", OT: "Làm thêm ngày nghỉ", L: "Nghỉ lễ", N: "Không còn lịch"
};

export function CodeChip({ code, className, title }: { code: string; className?: string; title?: string }) {
  return (
    <span title={title ?? CODE_LABEL[code] ?? code} className={cn("inline-flex h-6 min-w-6 items-center justify-center rounded px-1 text-[11px] font-bold leading-none", CODE_STYLE[code] ?? "bg-subtle text-muted", className)}>
      {code === "X" ? "✓" : code}
    </span>
  );
}

export function ShiftPill({ code, name, kind, conflict, changed, title }: { code: string; name?: string; kind?: "day" | "night"; conflict?: boolean; changed?: boolean; title?: string }) {
  return (
    <span title={title ?? name} className={cn("inline-flex w-full items-center justify-center gap-1 rounded-md border px-1.5 py-1 text-xs font-semibold", conflict ? "border-danger bg-danger-soft text-danger" : kind === "night" ? "border-ai/30 bg-ai-soft text-ai" : "border-primary/30 bg-primary-soft text-primary", changed && !conflict && "ring-1 ring-warning")}>
      <span aria-hidden>{kind === "night" ? "☾" : "☀"}</span>
      {code}
      {conflict ? <span className="sr-only"> (trùng ca)</span> : null}
    </span>
  );
}

export function toneOf(status: string): Tone {
  if (["approved", "applied", "resolved", "reconciled", "published", "locked", "confirmed", "done"].includes(status)) return "success";
  if (["rejected", "declined", "dismissed", "cancelled", "invalidated"].includes(status)) return "neutral";
  if (["escalated", "open"].includes(status)) return "danger";
  return "warning";
}

const STATUS_VI: Record<string, string> = {
  open: "Đang mở", explained: "Chờ duyệt", resolved: "Đã xử lý", dismissed: "Đã bỏ qua", proposed: "Đề xuất", reviewed: "Đã rà soát", approved: "Đã duyệt", applied: "Đã áp dụng",
  rejected: "Từ chối", withdrawn: "Đã rút", submitted: "Chờ duyệt", cancelled: "Đã huỷ", reconciled: "Đã đối soát", escalated: "Vượt giới hạn, chờ HR", pending_approval: "Chờ phê duyệt",
  accepted: "Người nhận đồng ý", declined: "Người nhận từ chối", draft: "Nháp", published: "Đã công bố", superseded: "Bị thay thế", locked: "Đã khoá", calculated: "Đã tính",
  collecting: "Đang thu thập", reopened: "Mở lại", invalidated: "Mất hiệu lực", pending: "Chờ duyệt", given: "Đã đồng ý", not_required: "Không cần"
};
export function StatusTag({ status, label }: { status: string; label?: string }) {
  return <StatusBadge tone={toneOf(status)}>{label ?? STATUS_VI[status] ?? status}</StatusBadge>;
}

export function MinutesText({ v, unit = true }: { v: number | null | undefined; unit?: boolean }) {
  if (v === null || v === undefined) return <span className="text-muted">N/A</span>;
  return <span className="tabular-nums">{v.toLocaleString("vi-VN")}{unit ? " phút" : ""}</span>;
}
