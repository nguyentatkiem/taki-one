"use client";
/**
 * Thành phần dùng chung của nhóm G5 (thưởng/hoa hồng, duyệt và khoá lương, chi trả, phiếu lương).
 * Trạng thái chi trả luôn có chữ: "Chưa rõ" hiển thị là "Đang đối soát", không bao giờ "Đã chi" khi chưa có xác nhận ngân hàng.
 */
import * as React from "react";
import { AlertTriangle, CheckCircle2, Clock3, Hourglass, MinusCircle, XCircle } from "lucide-react";
import { StatusBadge, cn, type Tone } from "@taki/design-system";
import { dateTime } from "@/lib/format";

export const PAYMENT_STATE_LABEL: Record<string, string> = {
  prepared: "Đã lập lệnh, chưa xuất",
  exported: "Đã xuất tệp (chưa chi)",
  submitted: "Đã gửi (chưa có kết quả)",
  acknowledged: "Ngân hàng đã nhận (chưa chi)",
  settled: "Đã chi",
  failed: "Chi thất bại",
  unknown: "Đang đối soát (chưa rõ)",
  reconciling: "Đang đối soát",
  needs_review: "Cần người đối soát xem",
  superseded: "Bị thay thế",
  cancelled: "Đã huỷ",
  not_created: "Chưa tạo lệnh chi",
  no_payment: "Không có khoản chi",
  run_not_locked: "Bảng lương chưa khoá"
};

const PAYMENT_TONE: Record<string, Tone> = {
  prepared: "neutral", exported: "info", submitted: "info", acknowledged: "info", settled: "success", failed: "danger",
  unknown: "warning", reconciling: "warning", needs_review: "warning", superseded: "neutral", cancelled: "neutral", not_created: "neutral", no_payment: "neutral", run_not_locked: "neutral"
};

export function PaymentStateBadge({ state, label }: { state: string; label?: string }) {
  const tone = PAYMENT_TONE[state] ?? "neutral";
  const Ico = state === "settled" ? CheckCircle2 : state === "failed" ? XCircle : ["unknown", "reconciling", "needs_review"].includes(state) ? Hourglass : state === "superseded" || state === "cancelled" ? MinusCircle : Clock3;
  return (
    <StatusBadge tone={tone} icon={<Ico className="h-3.5 w-3.5" aria-hidden />}>
      {label ?? PAYMENT_STATE_LABEL[state] ?? state}
    </StatusBadge>
  );
}

/** Mã hash rút gọn, đủ để đối chiếu bằng mắt; title giữ giá trị đầy đủ. */
export function HashText({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return <span className="text-muted">N/A</span>;
  const short = value.length > 26 ? `${value.slice(0, 18)}…${value.slice(-6)}` : value;
  return (
    <code className={cn("break-all rounded bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-navy", className)} title={value}>
      {short}
    </code>
  );
}

export function when(v: string | null | undefined): string {
  return v ? dateTime(v) : "N/A";
}

export function periodText(p: string | null | undefined): string {
  if (!p) return "N/A";
  const [y, m] = p.split("-");
  return m ? `Tháng ${m}/${y}` : p;
}

/** Ô số liệu gọn có nhãn trạng thái (bố cục giống ảnh tham chiếu). */
export function G5Tile({ label, value, hint, tone = "neutral", icon, badge }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "neutral" | "success" | "danger" | "warning" | "info"; icon?: React.ReactNode; badge?: React.ReactNode }) {
  const ring = tone === "success" ? "border-success/30 bg-success-soft/40" : tone === "danger" ? "border-danger/30 bg-danger-soft/40" : tone === "warning" ? "border-warning/30 bg-warning-soft/40" : "border-border bg-surface";
  const text = tone === "success" ? "text-success" : tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-navy";
  return (
    <div className={cn("flex min-w-0 gap-3 rounded-lg border p-4 shadow-card", ring)}>
      {icon ? <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary", tone !== "neutral" && "bg-surface")}>{icon}</span> : null}
      <div className="min-w-0">
        <p className={cn("text-sm font-semibold", tone === "neutral" ? "text-navy" : text)}>{label}</p>
        <p className={cn("mt-0.5 truncate text-xl font-extrabold tabular-nums", text)}>{value}</p>
        {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
        {badge ? <div className="mt-1">{badge}</div> : null}
      </div>
    </div>
  );
}

/** Bước trong chuỗi phê duyệt. */
export function StepCard({ index, label, state, actor, at, due }: { index: number; label: string; state: string; actor?: string | null; at?: string | null; due?: string | null }) {
  const tone: Tone = state === "approved" || state === "done" ? "success" : state === "pending" ? "warning" : state === "stale" || state === "invalidated" || state === "expired" || state === "rejected" ? "danger" : "neutral";
  const label2: Record<string, string> = { approved: "Đã duyệt", done: "Hoàn tất", pending: "Chờ xử lý", not_started: "Chưa bắt đầu", stale: "Cần duyệt lại", invalidated: "Mất hiệu lực", expired: "Hết hạn", rejected: "Từ chối" };
  return (
    <li className={cn("flex min-w-0 flex-1 gap-3 rounded-lg border p-3", tone === "success" ? "border-success/30" : tone === "warning" ? "border-warning/40 bg-warning-soft/30" : tone === "danger" ? "border-danger/30 bg-danger-soft/30" : "border-border")}>
      <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-sm font-bold", tone === "success" ? "border-success text-success" : tone === "warning" ? "border-warning text-warning" : tone === "danger" ? "border-danger text-danger" : "border-border-strong text-muted")}>
        {tone === "success" ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : tone === "danger" ? <AlertTriangle className="h-4 w-4" aria-hidden /> : index}
      </span>
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-navy">{label}</p>
        <StatusBadge tone={tone}>{label2[state] ?? state}</StatusBadge>
        {at ? <p className="mt-1 text-xs text-muted">{when(at)}</p> : null}
        {actor ? <p className="text-xs text-muted">Bởi: {actor}</p> : null}
        {due && tone === "warning" ? <p className="text-xs text-muted">Hạn: {when(due)}</p> : null}
      </div>
    </li>
  );
}
