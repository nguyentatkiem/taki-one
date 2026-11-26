"use client";
/**
 * Thành phần dùng chung cho 40 màn: tiền (đã che theo quyền), phút công, nhãn nhân sự, chọn kỳ,
 * hộp duyệt có đối tượng + phiên bản + trước/sau + tổng + blocker, hook xác thực lại cho thao tác nhạy cảm.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Lock, ShieldCheck } from "lucide-react";
import { Button, Modal, Notice, StatusBadge, Textarea, Field, cn } from "@taki/design-system";
import { minutes, moneyFull, money as moneyShort, periodLabel } from "@/lib/format";
import { useSession } from "@/lib/session";
import { StepUpDialog } from "./shell";

/** Tiền VND: null + redacted → "Đã ẩn theo quyền"; null thường → N/A. Không bao giờ hiển thị 0 thay cho thiếu dữ liệu. */
export function Money({ value, redacted, short, className }: { value: string | null | undefined; redacted?: boolean; short?: boolean; className?: string }) {
  if (redacted) return <span className={cn("inline-flex items-center gap-1 text-muted", className)} title="Máy chủ không gửi số này vì bạn không có quyền xem"><Lock className="h-3 w-3" aria-hidden />Đã ẩn</span>;
  if (value === null || value === undefined) return <span className={cn("text-muted", className)}>N/A</span>;
  return <span className={cn("tabular-nums", className)}>{short ? moneyShort(value) : moneyFull(value)}</span>;
}

export function Minutes({ value, className }: { value: number | null | undefined; className?: string }) {
  return <span className={cn("tabular-nums", className)}>{minutes(value)}</span>;
}

export function EmployeeLabel({ id, code, name, sub, link = true }: { id?: string; code: string; name: string; sub?: string | null; link?: boolean }) {
  const body = (
    <span className="min-w-0">
      <span className="block truncate font-semibold text-navy">{name}</span>
      <span className="block truncate text-xs text-muted">{code}{sub ? ` · ${sub}` : ""}</span>
    </span>
  );
  return link && id ? <Link href={`/employees/${id}`} className="hover:underline">{body}</Link> : body;
}

/** Chọn kỳ tháng (URL state ở trang gọi). */
export function PeriodSelect({ value, onChange, options, label = "Kỳ" }: { value: string; onChange: (v: string) => void; options: string[]; label?: string }) {
  const id = React.useId();
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-sm text-muted">
      <span>{label}</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-10 rounded-md border border-border-strong bg-surface px-3 text-sm text-navy focus:border-primary focus:outline-none">
        {options.map((o) => <option key={o} value={o}>{periodLabel(o)}</option>)}
      </select>
    </label>
  );
}

export interface ApprovalSubject {
  title: string;
  target: string;
  version: number | string;
  hash: string;
  before?: React.ReactNode;
  after?: React.ReactNode;
  totals?: { label: string; value: React.ReactNode }[];
  blockers?: string[];
  warnings?: string[];
  evidence?: React.ReactNode;
}

/**
 * Hộp duyệt: luôn hiển thị đối tượng, phiên bản/hash, trước-sau, tổng, blocker và bằng chứng trước nút duyệt.
 * Có blocker → nút duyệt disabled kèm lý do (không cho bỏ qua blocker). Từ chối bắt buộc ghi lý do.
 */
export function ApprovalDialog({ open, onClose, subject, onDecide, pending, allowApprove = true, approveDisabledReason }: { open: boolean; onClose: () => void; subject: ApprovalSubject; onDecide: (d: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => void; pending?: boolean; allowApprove?: boolean; approveDisabledReason?: string | null }) {
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (open) {
      setReason("");
      setErr(null);
    }
  }, [open]);
  const blocked = (subject.blockers?.length ?? 0) > 0;
  const reject = () => {
    if (reason.trim().length < 5) {
      setErr("Từ chối cần ghi lý do (tối thiểu 5 ký tự)");
      return;
    }
    onDecide({ decision: "rejected", reason: reason.trim(), expected_subject_hash: subject.hash });
  };
  return (
    <Modal open={open} onClose={onClose} title={subject.title} size="lg">
      <div className="space-y-4">
        <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
          <div><dt className="text-muted">Đối tượng</dt><dd className="font-semibold text-navy">{subject.target}</dd></div>
          <div><dt className="text-muted">Phiên bản</dt><dd className="font-semibold text-navy">v{subject.version}</dd></div>
          <div><dt className="text-muted">Mã phiên bản (hash)</dt><dd className="truncate font-mono text-xs text-navy" title={subject.hash}>{subject.hash}</dd></div>
        </dl>
        {subject.before !== undefined || subject.after !== undefined ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-md border border-border bg-subtle p-3"><p className="mb-1 text-xs font-semibold text-muted">Trước</p>{subject.before ?? <span className="text-muted">Không có</span>}</div>
            <div className="rounded-md border border-primary/40 bg-primary-soft p-3"><p className="mb-1 text-xs font-semibold text-primary">Sau</p>{subject.after ?? <span className="text-muted">Không có</span>}</div>
          </div>
        ) : null}
        {subject.totals?.length ? (
          <div className="grid grid-cols-2 gap-2 rounded-md border border-border p-3 text-sm md:grid-cols-4">
            {subject.totals.map((t) => <div key={t.label}><p className="text-xs text-muted">{t.label}</p><p className="font-bold text-navy">{t.value}</p></div>)}
          </div>
        ) : null}
        {subject.evidence ? <div className="rounded-md border border-border p-3 text-sm">{subject.evidence}</div> : null}
        {blocked ? (
          <Notice tone="danger" title={`Còn ${subject.blockers!.length} lỗi chặn`}>
            <ul className="list-disc pl-5">{subject.blockers!.map((b) => <li key={b}>{b}</li>)}</ul>
          </Notice>
        ) : null}
        {subject.warnings?.length ? (
          <Notice tone="warning" title="Cảnh báo cần xem">
            <ul className="list-disc pl-5">{subject.warnings.map((b) => <li key={b}>{b}</li>)}</ul>
          </Notice>
        ) : null}
        <Field label="Lý do / ghi chú (bắt buộc khi từ chối)" htmlFor="approval-reason" error={err}>
          <Textarea id="approval-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
        </Field>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Đóng</Button>
          <Button variant="danger" onClick={reject} loading={pending}>Từ chối</Button>
          <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} loading={pending} disabledReason={blocked ? "Còn lỗi chặn; không thể duyệt khi chưa xử lý" : !allowApprove ? approveDisabledReason ?? "Bạn không thể duyệt yêu cầu này" : null} onClick={() => onDecide({ decision: "approved", reason: reason.trim(), expected_subject_hash: subject.hash })}>Duyệt phiên bản này</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Hook xác thực lại: gọi ensure(action) → nếu chưa xác thực trong 15 phút thì mở hộp MFA, xong chạy action. */
export function useStepUp() {
  const { session, reload } = useSession();
  const [open, setOpen] = React.useState(false);
  const pendingAction = React.useRef<(() => void) | null>(null);
  const valid = Boolean(session?.current?.step_up_valid_until && Date.parse(session.current.step_up_valid_until) > Date.now() - 0);
  const ensure = React.useCallback((action: () => void) => {
    if (valid) action();
    else {
      pendingAction.current = action;
      setOpen(true);
    }
  }, [valid]);
  const dialog = <StepUpDialog open={open} onClose={() => setOpen(false)} onVerified={() => { reload(); const a = pendingAction.current; pendingAction.current = null; a?.(); }} />;
  return { ensure, dialog, valid };
}

/** Ô KPI nhỏ cho dashboard: nhãn, giá trị, định nghĩa (tooltip), cảnh báo thiếu dữ liệu. */
export function StatTile({ label, value, hint, tone = "neutral", href, icon }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "neutral" | "good" | "bad" | "warn"; href?: string; icon?: React.ReactNode }) {
  const body = (
    <div data-taki-kpi className={cn("flex h-full gap-3 rounded-lg border border-border bg-surface p-4 shadow-card", href && "hover:border-primary/50")}>
      {icon ? <span data-taki-kpi-icon className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">{icon}</span> : null}
      <div className="min-w-0">
        <p data-taki-kpi-label className="text-sm font-semibold text-navy">{label}</p>
        <p data-taki-kpi-value className={cn("mt-0.5 text-2xl font-extrabold tabular-nums", tone === "bad" ? "text-danger" : tone === "warn" ? "text-warning" : tone === "good" ? "text-success" : "text-navy")}>{value}</p>
        {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
      </div>
    </div>
  );
  return href ? <Link href={href} className="block">{body}</Link> : body;
}

export function Blockers({ items }: { items: { code: string; message: string; severity?: string }[] }) {
  if (!items.length) return <StatusBadge tone="success">Không có lỗi chặn</StatusBadge>;
  return (
    <ul className="space-y-1">
      {items.map((b) => (
        <li key={`${b.code}-${b.message}`} className="flex items-start gap-2 text-sm">
          <AlertTriangle className={cn("mt-0.5 h-4 w-4 shrink-0", b.severity === "warning" ? "text-warning" : "text-danger")} aria-hidden />
          <span><b>{b.code}</b> · {b.message}</span>
        </li>
      ))}
    </ul>
  );
}
