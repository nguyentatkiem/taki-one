"use client";
/**
 * G3 · thành phần giao diện dùng chung cho Thu tiền (M16, M17, M19, M20, M38, tài khoản nhận).
 * - Bảng co giãn: bảng trên máy tính, thẻ trên điện thoại (không tràn ngang ở 390px).
 * - Ô nhập tiền VND (chuỗi số nguyên, không qua số thực), tính tổng bằng decimal (@taki/domain).
 * - Hộp lỗi theo mã: VERSION_CONFLICT/APPROVAL_STALE (tải bản mới), GATE_FAILED (điều kiện thiếu), SCHEDULE_MISMATCH (phần lệch),
 *   INSUFFICIENT_AVAILABLE (số dư mới), lỗi cạnh trường.
 * - Quyết định phê duyệt tại chỗ (dùng POST /approvals/:id/decisions, gắn version + hash của bản đang xem; xác thực lại khi chính sách yêu cầu).
 * - Không tự thử lại lệnh tiền khi mất mạng.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, WifiOff, XCircle } from "lucide-react";
import { Button, Input, Notice, StatusBadge, cn, useToast } from "@taki/design-system";
import type { Tone } from "@taki/contracts";
import { D, dstr } from "@taki/domain";
import { MissingList, RiskConfirm, StepUpDialog, VersionConflict, useStepUp } from "@/components/common";
import { ApiError, api, newIdempotencyKey } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useOnline } from "@/lib/realtime";
import { money } from "@/lib/format";

// ---------------------------------------------------------------- Nhãn trạng thái

export const RECEIPT_TONE: Record<string, Tone> = { pending_verification: "pending", confirmed: "success", reversed: "danger", rejected: "neutral" };
export const PR_TONE: Record<string, Tone> = { draft: "neutral", active: "info", overdue: "danger", fulfilled: "success", expired: "neutral", revoked: "danger", superseded: "neutral" };
export const BUCKET_TONE: Record<string, Tone> = { paid: "success", not_due: "info", no_due: "pending", d1_7: "warning", d8_30: "danger", d31_60: "danger", d60p: "danger" };
export const SCHEDULE_TONE: Record<string, Tone> = { draft: "neutral", pending_approval: "pending", active: "success", superseded: "neutral", cancelled: "neutral" };
export const ACCOUNT_TONE: Record<string, Tone> = { proposed: "warning", verified: "pending", pending_approval: "pending", active: "success", superseded: "neutral", rejected: "danger" };

export function Chip({ tone, children, title }: { tone?: Tone; children: React.ReactNode; title?: string }) {
  return <StatusBadge tone={tone ?? "neutral"} title={title}>{children}</StatusBadge>;
}

// ---------------------------------------------------------------- Tiền (decimal, chuỗi)

/** Chuỗi số nguyên đồng từ ô nhập ("5.000.000 đ" → "5000000"). Rỗng → "". */
export function digitsOf(v: string): string {
  return v.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 15);
}

export function groupDigits(v: string): string {
  return v ? v.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "";
}

export function dsafe(v: string | null | undefined): ReturnType<typeof D> {
  try {
    return D(v && v.trim() ? v : "0");
  } catch {
    return D(0);
  }
}

export function dsub(a: string | null | undefined, b: string | null | undefined): string {
  return dstr(dsafe(a).minus(dsafe(b)));
}

export function dadd(...xs: (string | null | undefined)[]): string {
  return dstr(xs.reduce((s, x) => s.plus(dsafe(x)), D(0)));
}

/** Ô nhập số tiền VND (nguyên đồng). value/onChange là chuỗi chữ số thuần. */
export function MoneyField({ id, value, onChange, invalid, placeholder = "0", ariaLabel, disabled }: { id?: string; value: string; onChange: (v: string) => void; invalid?: boolean; placeholder?: string; ariaLabel?: string; disabled?: boolean }) {
  return <Input id={id} aria-label={ariaLabel} inputMode="numeric" autoComplete="off" value={groupDigits(value)} onChange={(e) => onChange(digitsOf(e.target.value))} invalid={invalid} placeholder={placeholder} suffix="đ" disabled={disabled} className="text-base tabular-nums md:text-sm" />;
}

// ---------------------------------------------------------------- Bảng co giãn

export interface RRow {
  key: string;
  cells: React.ReactNode[];
  card: React.ReactNode;
  href?: string;
  onClick?: () => void;
  highlight?: boolean;
}

export function ResponsiveTable({ head, rows, footer, empty, caption, align }: { head: string[]; rows: RRow[]; footer?: React.ReactNode[] | null; empty?: React.ReactNode; caption: string; align?: ("left" | "right")[] }) {
  if (!rows.length) return <div className="py-6">{empty ?? <p className="text-center text-sm text-muted">Không có dữ liệu trong phạm vi lọc</p>}</div>;
  return (
    <>
      <ul className="space-y-2 md:hidden" aria-label={caption}>
        {rows.map((r) => (
          <li key={r.key}>
            {r.href ? (
              <Link href={r.href} className={cn("block rounded-lg border border-border bg-surface p-4 text-base active:bg-subtle", r.highlight && "border-primary/40 bg-primary-soft/40")}>{r.card}</Link>
            ) : (
              <div className={cn("rounded-lg border border-border bg-surface p-4 text-base", r.highlight && "border-primary/40 bg-primary-soft/40")}>{r.card}</div>
            )}
          </li>
        ))}
        {footer ? <li className="rounded-lg border border-border bg-table-head p-4 text-[15px] font-semibold text-navy">{footer.filter(Boolean).map((f, i) => <div key={i}>{f}</div>)}</li> : null}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="bg-table-head text-muted">
              {head.map((h, i) => <th key={h || i} scope="col" className={cn("px-4 py-3 font-semibold", align?.[i] === "right" && "text-right")}>{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.key} onClick={r.onClick} className={cn(r.onClick && "cursor-pointer hover:bg-primary-soft/40", r.highlight && "bg-primary-soft/40")}>
                {r.cells.map((c, j) => <td key={j} className={cn("px-4 py-4 align-top", j === 0 && "font-semibold text-navy", align?.[j] === "right" && "text-right tabular-nums")}>{c}</td>)}
              </tr>
            ))}
          </tbody>
          {footer ? (
            <tfoot>
              <tr className="border-t-2 border-border bg-table-head font-semibold text-navy">
                {footer.map((c, j) => <td key={j} className={cn("px-4 py-3", align?.[j] === "right" && "text-right tabular-nums")}>{c}</td>)}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </>
  );
}

/** Hàng "nhãn: giá trị" trong thẻ điện thoại. */
export function CardLine({ label, children, strong }: { label: React.ReactNode; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="shrink-0 text-muted">{label}</span>
      <span className={cn("min-w-0 text-right", strong ? "font-bold text-navy" : "text-text")}>{children}</span>
    </div>
  );
}

// ---------------------------------------------------------------- Lỗi theo mã

export function ActionErrorBox({ error, onReload, currency = "VND" }: { error: ApiError | null | undefined; onReload?: () => void; currency?: string }) {
  if (!error) return null;
  if (error.code === "VERSION_CONFLICT" || error.code === "APPROVAL_STALE" || error.code === "ALREADY_DECIDED") return <VersionConflict onReload={onReload ?? (() => window.location.reload())} message={error.message} />;
  const ctx = (error.details ?? {}) as Record<string, any>;
  if (error.code === "GATE_FAILED" && Array.isArray(ctx.missing)) return <MissingList items={ctx.missing} title={error.message} />;
  if (error.code === "SCHEDULE_MISMATCH") {
    const d = ctx.diff ?? {};
    return (
      <div role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
        <p className="font-semibold text-danger">{error.message}</p>
        {d.total ? <p className="mt-1 text-navy">Tổng các đợt {money(d.total, currency)} · Nghĩa vụ hiện tại {money(d.obligation, currency)} · Phần lệch {money(d.diff, currency)}</p> : null}
      </div>
    );
  }
  if (error.code === "INSUFFICIENT_AVAILABLE") {
    return (
      <div role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
        <p className="font-semibold text-danger">{error.message}</p>
        {ctx.available !== undefined ? <p className="mt-1 text-navy">Số dư khả dụng mới: <strong>{money(ctx.available, currency)}</strong></p> : null}
        {onReload ? <Button size="sm" className="mt-2" onClick={onReload}>Tải số dư mới</Button> : null}
      </div>
    );
  }
  const fe = error.fieldErrors ? Object.entries(error.fieldErrors) : [];
  return (
    <div role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
      <p className="font-semibold text-danger">{error.message}</p>
      {fe.length ? <ul className="mt-1 list-disc pl-5 text-navy">{fe.map(([k, v]) => <li key={k}>{v}</li>)}</ul> : null}
      <p className="mt-1 text-xs text-muted">Mã {error.code}{error.requestId ? ` · Yêu cầu ${error.requestId}` : ""}</p>
    </div>
  );
}

// ---------------------------------------------------------------- Ngoại tuyến

/** Mất mạng: khoá lệnh tiền (không xếp hàng tự chạy lại); có mạng lại thì gọi onBack để đọc trạng thái mới. */
export function useMoneyOnline(onBack?: () => void) {
  const online = useOnline();
  const prev = React.useRef(online);
  const cb = React.useRef(onBack);
  cb.current = onBack;
  React.useEffect(() => {
    if (online && !prev.current) cb.current?.();
    prev.current = online;
  }, [online]);
  return { online, offlineReason: online ? null : "Mất kết nối: lệnh tiền không được xếp hàng để tự chạy lại. Kết nối lại rồi thao tác trên trạng thái mới." };
}

export function OfflineBanner({ online }: { online: boolean }) {
  if (online) return null;
  return (
    <div role="status" className="mb-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning">
      <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>Đang mất kết nối. Dữ liệu trên màn hình có thể đã cũ. Không xác nhận, phân bổ hay duyệt tiền cho tới khi có mạng; ghi chú nháp vẫn được giữ trên máy.</span>
    </div>
  );
}

// ---------------------------------------------------------------- Lệnh tiền: chống bấm lặp, lỗi trả đồng bộ, xác thực lại

export type ActResult<R> = { ok: true; data: R } | { ok: false; error: ApiError };

/**
 * Chạy lệnh ghi một lần (khoá khi đang gửi), Idempotency-Key mới mỗi lần bấm, trả lỗi ngay để xử lý (STEP_UP_REQUIRED, 409...).
 * Lỗi mạng KHÔNG tự thử lại: báo "chưa rõ kết quả", người dùng tải lại trạng thái trước khi bấm lại.
 */
export function useMoneyAction<A extends unknown[], R>(fn: (key: string, ...args: A) => Promise<R>) {
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const busy = React.useRef(false);
  const ref = React.useRef(fn);
  ref.current = fn;
  const run = React.useCallback(async (...args: A): Promise<ActResult<R>> => {
    if (busy.current) return { ok: false, error: new ApiError(409, { code: "CONFLICT", detail: "Lệnh đang được xử lý" }, null) };
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      return { ok: true, data: await ref.current(newIdempotencyKey("g3"), ...args) };
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, { code: "NETWORK", detail: "Mất kết nối khi gửi lệnh: kết quả chưa rõ. Tải lại trạng thái trước khi thử lại, không bấm lặp." }, null);
      setError(err);
      return { ok: false, error: err };
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, []);
  return { run, pending, error, setError };
}

/** Xác thực lại: mở hộp khi biết trước cần (needs) hoặc khi máy chủ trả STEP_UP_REQUIRED; chạy lại đúng lệnh người dùng vừa bấm. */
export function useStepUpGuard() {
  const { valid } = useStepUp();
  const { reload } = useSession();
  const [open, setOpen] = React.useState(false);
  const next = React.useRef<(() => void) | null>(null);
  const ask = React.useCallback((action: () => void) => {
    next.current = action;
    setOpen(true);
  }, []);
  const guard = React.useCallback((needs: boolean, attempt: () => Promise<ActResult<unknown>>) => {
    const go = async () => {
      const r = await attempt();
      if (!r.ok && r.error.code === "STEP_UP_REQUIRED") ask(() => void attempt());
    };
    if (needs && !valid) ask(() => void go());
    else void go();
  }, [valid, ask]);
  const dialog = <StepUpDialog open={open} onClose={() => setOpen(false)} onVerified={() => { reload(); const a = next.current; next.current = null; a?.(); }} />;
  return { guard, dialog, valid };
}

// ---------------------------------------------------------------- Quyết định phê duyệt tại chỗ

export interface ApprovalLite {
  id: string;
  code: string;
  state: string;
  version: number;
  content_hash: string;
  require_step_up?: boolean;
  can_decide: boolean;
  cannot_decide_reason: string | null;
}

export function ApprovalDecision({ approval, items, onDone, approveLabel = "Duyệt", note }: { approval: ApprovalLite; items: { label: string; value: React.ReactNode }[]; onDone: () => void; approveLabel?: string; note?: React.ReactNode }) {
  const toast = useToast();
  const step = useStepUpGuard();
  const { online, offlineReason } = useMoneyOnline();
  const [mode, setMode] = React.useState<"approved" | "rejected" | null>(null);
  const act = useMoneyAction(async (key, decision: "approved" | "rejected", reason: string) => api.post(`/approvals/${approval.id}/decisions`, { decision, reason: reason || null, expected_version: approval.version, content_hash: approval.content_hash }, key));
  const submit = (decision: "approved" | "rejected", reason: string) => {
    step.guard(Boolean(approval.require_step_up) && decision === "approved", async () => {
      const r = await act.run(decision, reason);
      if (r.ok) {
        setMode(null);
        toast.push({ tone: "success", title: `${approval.code} ${decision === "approved" ? "đã được duyệt" : "đã bị từ chối"}` });
        onDone();
      }
      return r;
    });
  };
  if (approval.state !== "pending") return null;
  if (!approval.can_decide) return <p className="text-sm text-muted">{approval.cannot_decide_reason ?? "Bạn không phải người duyệt yêu cầu này"}</p>;
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={offlineReason} onClick={() => setMode("approved")}>{approveLabel}</Button>
      <Button variant="secondary" icon={<XCircle className="h-4 w-4" />} disabledReason={offlineReason} onClick={() => setMode("rejected")}>Từ chối</Button>
      <RiskConfirm
        open={mode !== null}
        onClose={() => { setMode(null); act.setError(null); }}
        onConfirm={(reason) => submit(mode!, reason)}
        title={mode === "approved" ? `${approveLabel} ${approval.code}` : `Từ chối ${approval.code}`}
        items={items}
        requireReason={mode === "rejected"}
        tone={mode === "rejected" ? "danger" : "primary"}
        confirmLabel={mode === "approved" ? approveLabel : "Từ chối"}
        loading={act.pending}
        note={
          <div className="space-y-2">
            {note}
            {!online ? <Notice tone="warning">Mất kết nối: không gửi quyết định.</Notice> : null}
            {act.error && act.error.code !== "STEP_UP_REQUIRED" ? <ActionErrorBox error={act.error} onReload={onDone} /> : null}
          </div>
        }
      />
      {step.dialog}
    </div>
  );
}

export function DemoSourceNote() {
  return <p className="text-xs text-muted">Kết nối ngân hàng/cổng thu: chưa kết nối thật · đang dùng mô phỏng. Không thực hiện giao dịch thật.</p>;
}
