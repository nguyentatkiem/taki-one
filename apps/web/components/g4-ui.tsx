"use client";
/**
 * G4 · thành phần dùng chung cho Đối soát, Công nợ, Nhắc thu, Hoàn tiền (M21-M25, M39, M40).
 * - Bảng co giãn: bảng trên máy tính, thẻ trên điện thoại (không tràn ngang 390px, chữ ≥ 16px, vùng chạm ≥ 44px).
 * - Lệnh tiền khi mất mạng: khoá nút, KHÔNG xếp hàng; có mạng lại thì tải lại trạng thái và yêu cầu xác nhận mới (AC37).
 * - Quyết định phê duyệt tại chỗ: POST /approvals/:id/decisions gắn version + hash của bản đang xem, xác thực lại khi chính sách yêu cầu.
 * - Hộp lỗi theo mã: VERSION_CONFLICT/APPROVAL_STALE/ALREADY_DECIDED (tải bản mới), GATE_FAILED (điều kiện thiếu),
 *   INSUFFICIENT_AVAILABLE (số còn được), OUTCOME_UNKNOWN (tra soát trước), lỗi cạnh trường.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, RefreshCw, WifiOff, XCircle } from "lucide-react";
import { Button, Notice, StatusBadge, cn, useToast } from "@taki/design-system";
import type { Tone } from "@taki/contracts";
import { MissingList, RiskConfirm, VersionConflict, useStepUp } from "@/components/common";
import { ApiError, api, newIdempotencyKey } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { money } from "@/lib/format";

export function Chip({ tone, children, title }: { tone?: Tone | string; children: React.ReactNode; title?: string }) {
  return <StatusBadge tone={(tone ?? "neutral") as Tone} title={title}>{children}</StatusBadge>;
}

/** Trạng thái mạng cho thao tác tiền: offline → khoá nút; online lại → tải lại dữ liệu + báo cần xác nhận mới. */
export function useMoneyGuard(onBackOnline: () => void) {
  const online = useOnline();
  const was = React.useRef(online);
  const [reconnected, setReconnected] = React.useState(false);
  const cb = React.useRef(onBackOnline);
  cb.current = onBackOnline;
  React.useEffect(() => {
    if (!was.current && online) {
      cb.current();
      setReconnected(true);
    }
    if (!online) setReconnected(false);
    was.current = online;
  }, [online]);
  return { online, reconnected, dismiss: () => setReconnected(false), offlineReason: online ? null : "Đang ngoại tuyến: lệnh tiền không được xếp hàng" };
}

export function MoneyOfflineBanner({ online, reconnected, onDismiss }: { online: boolean; reconnected?: boolean; onDismiss?: () => void }) {
  if (!online)
    return (
      <div role="status" className="mb-4 flex items-start gap-3 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-[15px] text-warning">
        <WifiOff className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
        <p><strong>Đang ngoại tuyến: lệnh tiền không được xếp hàng.</strong> Nút duyệt, thực hiện, gửi bị khoá. Dữ liệu đang hiển thị là bản đã tải trước khi mất mạng.</p>
      </div>
    );
  if (reconnected)
    return (
      <div role="status" className="mb-4 flex flex-wrap items-start gap-3 rounded-lg border border-primary/30 bg-primary-soft px-4 py-3 text-[15px] text-navy">
        <RefreshCw className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
        <p className="min-w-0 flex-1">Đã có mạng lại: trạng thái đã được tải lại từ máy chủ. Lệnh trước khi mất mạng không tự gửi lại; kiểm tra trạng thái hiện tại và xác nhận mới nếu vẫn muốn tiếp tục.</p>
        {onDismiss ? <Button size="sm" variant="ghost" onClick={onDismiss}>Đã hiểu</Button> : null}
      </div>
    );
  return null;
}

/** Lỗi thao tác theo mã (không lộ dữ liệu ngoài quyền). */
export function ErrorBox({ error, onReload }: { error: ApiError | null | undefined; onReload?: () => void }) {
  if (!error) return null;
  const ctx = (error.details ?? {}) as Record<string, any>;
  if (["VERSION_CONFLICT", "APPROVAL_STALE", "ALREADY_DECIDED"].includes(error.code)) return <VersionConflict onReload={onReload ?? (() => window.location.reload())} message={error.message} />;
  if (error.code === "GATE_FAILED" && Array.isArray(ctx.missing)) return <MissingList items={ctx.missing} title={error.message} />;
  if (error.code === "INSUFFICIENT_AVAILABLE") return <Notice tone="danger" title="Vượt số còn được dùng">{error.message}{ctx.available ? ` · Tối đa ${money(ctx.available)}` : ""}</Notice>;
  if (error.code === "OUTCOME_UNKNOWN") return <Notice tone="warning" title="Kết quả lần gửi trước chưa rõ">{error.message}</Notice>;
  if (error.code === "SEGREGATION_VIOLATION") return <Notice tone="danger" title="Tách người đề nghị, duyệt, thực hiện">{error.message}</Notice>;
  if (error.fieldErrors && Object.keys(error.fieldErrors).length)
    return (
      <Notice tone="danger" title={error.message}>
        <ul className="mt-1 list-disc pl-5">{Object.entries(error.fieldErrors).map(([k, v]) => <li key={k}>{v}</li>)}</ul>
      </Notice>
    );
  return <Notice tone="danger" title="Thao tác không thành công">{error.message}{error.requestId ? ` · Mã yêu cầu ${error.requestId}` : ""}</Notice>;
}

export interface RowDef { key: string; cells: React.ReactNode[]; card: React.ReactNode; href?: string; onClick?: () => void; highlight?: boolean }

/** Bảng trên máy tính, danh sách thẻ trên điện thoại. */
export function Rows({ caption, head, align, rows, footer, empty }: { caption: string; head: string[]; align?: ("left" | "right")[]; rows: RowDef[]; footer?: React.ReactNode[]; empty?: React.ReactNode }) {
  if (!rows.length) return <>{empty ?? <p className="px-2 py-6 text-center text-[15px] text-muted">Không có dữ liệu trong phạm vi lọc.</p>}</>;
  return (
    <>
      <ul className="space-y-2 md:hidden" aria-label={caption}>
        {rows.map((r) => (
          <li key={r.key}>
            {r.href ? (
              <Link href={r.href} className={cn("block rounded-lg border border-border bg-surface p-4 text-base active:bg-subtle", r.highlight && "border-primary/40 bg-primary-soft/40")}>{r.card}</Link>
            ) : r.onClick ? (
              <button type="button" onClick={r.onClick} className={cn("block w-full rounded-lg border border-border bg-surface p-4 text-left text-base active:bg-subtle", r.highlight && "border-primary/40 bg-primary-soft/40")}>{r.card}</button>
            ) : (
              <div className={cn("rounded-lg border border-border bg-surface p-4 text-base", r.highlight && "border-primary/40 bg-primary-soft/40")}>{r.card}</div>
            )}
          </li>
        ))}
        {footer ? <li className="rounded-lg border border-border bg-table-head p-4 text-base font-semibold text-navy">{footer.filter(Boolean).map((f, i) => <div key={i}>{f}</div>)}</li> : null}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="bg-table-head text-muted">
              {head.map((h, i) => <th key={`${h}-${i}`} scope="col" className={cn("px-4 py-3 font-semibold", align?.[i] === "right" && "text-right")}>{h}</th>)}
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

export function CardLine({ label, children, strong }: { label: React.ReactNode; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="shrink-0 text-muted">{label}</span>
      <span className={cn("min-w-0 text-right", strong ? "font-bold text-navy" : "text-text")}>{children}</span>
    </div>
  );
}

/** Ô "Thông tin cần kiểm tra" như ảnh M39/M40: nhãn trái, giá trị đậm phải, đường kẻ giữa các dòng. */
export function CheckCard({ title, rows }: { title: string; rows: { label: React.ReactNode; value: React.ReactNode; key?: string }[] }) {
  return (
    <section className="rounded-xl border border-border bg-surface p-5 shadow-card">
      <h2 className="text-lg font-bold text-navy md:text-base">{title}</h2>
      <dl className="mt-2 divide-y divide-border">
        {rows.map((r, i) => (
          <div key={r.key ?? i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] gap-3 py-4 text-base md:text-[15px]">
            <dt className="text-muted">{r.label}</dt>
            <dd className="min-w-0 break-words font-bold text-navy">{r.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Chuỗi số nguyên đồng từ ô nhập ("5.000.000 đ" → "5000000"). */
export function digitsOf(v: string): string {
  return v.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 15);
}

export function groupDigits(v: string): string {
  return v ? v.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "";
}

/** Thời điểm ISO (giờ VN) → giá trị cho input datetime-local và ngược lại. */
export function toLocalInput(isoAt: string): string {
  const d = new Date(Date.parse(isoAt) + 7 * 3_600_000);
  return d.toISOString().slice(0, 16);
}
export function fromLocalInput(v: string): string {
  return new Date(`${v}:00+07:00`).toISOString();
}

export interface ApprovalLite { id: string; code: string; state: string; version: number; content_hash: string; require_step_up?: boolean; can_decide: boolean; cannot_decide_reason: string | null }

/**
 * Duyệt / từ chối tại chỗ. Hiển thị đúng nội dung (items) trước khi xác nhận; gửi version + hash của bản đang xem.
 * Không tự thử lại khi lỗi mạng; khi có quyết định mới hoặc bản mới → báo tải lại.
 */
export function DecisionButtons({ approval, items, onDone, offlineReason, approveLabel = "Duyệt", note, size = "md", full }: { approval: ApprovalLite | null; items: { label: string; value: React.ReactNode }[]; onDone: () => void; offlineReason?: string | null; approveLabel?: string; note?: React.ReactNode; size?: "md" | "lg"; full?: boolean }) {
  const toast = useToast();
  const step = useStepUp();
  const [mode, setMode] = React.useState<"approve" | "reject" | null>(null);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  // Mất mạng: đóng hộp xác nhận đang mở; có mạng lại người dùng phải mở và xác nhận mới (không xếp hàng lệnh duyệt)
  React.useEffect(() => {
    if (offlineReason) setMode(null);
  }, [offlineReason]);
  if (!approval || approval.state !== "pending") return null;
  const blocked = offlineReason ?? (approval.can_decide ? null : approval.cannot_decide_reason ?? "Bạn không có quyền quyết định yêu cầu này");
  const send = async (decision: "approved" | "rejected", reason: string) => {
    setPending(true);
    setError(null);
    try {
      await api.post(`/approvals/${approval.id}/decisions`, { decision, reason: reason || null, expected_version: approval.version, content_hash: approval.content_hash }, newIdempotencyKey("dec"));
      toast.push({ tone: "success", title: decision === "approved" ? `${approval.code} đã duyệt` : `${approval.code} đã từ chối` });
      setMode(null);
      onDone();
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, { detail: "Mất kết nối: không chắc lệnh đã tới máy chủ. Khi có mạng, trang tải lại trạng thái để bạn kiểm tra trước khi xác nhận lại." }, null);
      if (err.code === "STEP_UP_REQUIRED") {
        setMode(null);
        step.ensure(() => setMode(decision === "approved" ? "approve" : "reject"));
      } else setError(err);
    } finally {
      setPending(false);
    }
  };
  const open = (m: "approve" | "reject") => (approval.require_step_up && m === "approve" ? step.ensure(() => setMode(m)) : setMode(m));
  return (
    <div className={cn("space-y-2", full && "w-full")}>
      <div className={cn("flex flex-wrap gap-2", full && "flex-col sm:flex-row")}>
        <Button variant="primary" size={size === "lg" ? "lg" : "md"} className={full ? "w-full sm:w-auto" : undefined} icon={<CheckCircle2 className="h-5 w-5" />} disabledReason={blocked} onClick={() => open("approve")}>{approveLabel}</Button>
        <Button variant="secondary" size={size === "lg" ? "lg" : "md"} className={full ? "w-full sm:w-auto" : undefined} icon={<XCircle className="h-5 w-5" />} disabledReason={blocked} onClick={() => open("reject")}>Từ chối</Button>
      </div>
      <ErrorBox error={error} onReload={onDone} />
      <RiskConfirm
        open={mode !== null}
        onClose={() => setMode(null)}
        title={mode === "approve" ? `Xác nhận duyệt ${approval.code}` : `Từ chối ${approval.code}`}
        items={[...items, { label: "Mã phê duyệt", value: `${approval.code} · phiên bản ${approval.version}` }]}
        confirmLabel={mode === "approve" ? approveLabel : "Từ chối"}
        tone={mode === "approve" ? "primary" : "danger"}
        requireReason={mode === "reject"}
        loading={pending}
        note={note}
        onConfirm={(reason) => send(mode === "approve" ? "approved" : "rejected", reason)}
      />
      {step.dialog}
    </div>
  );
}

/** Ô chỉ số như ảnh (nhãn nhỏ, số lớn, chú thích). */
export function Tile({ label, value, hint, tone, badge }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "neutral" | "bad" | "warn" | "good"; badge?: React.ReactNode }) {
  return (
    <div className="h-full min-w-0 rounded-xl border border-border bg-surface p-5 shadow-card">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[15px] text-muted">{label}</p>
        {badge}
      </div>
      <p className={cn("mt-3 break-words text-[28px] font-extrabold leading-none tabular-nums md:text-[32px]", tone === "bad" ? "text-danger" : tone === "warn" ? "text-warning" : tone === "good" ? "text-success" : "text-navy")}>{value}</p>
      {hint ? <p className="mt-3 text-sm text-muted">{hint}</p> : null}
    </div>
  );
}

/** Bọc nút để giãn hết chiều ngang trên điện thoại nhưng chỉ rộng theo nội dung từ 640px (Button có w-full sẽ giãn phần bọc). */
export function Wide({ children }: { children: React.ReactNode }) {
  return <div className="w-full sm:w-auto">{children}</div>;
}

/** Số tiền rút gọn theo triệu cho ô chỉ số (0,2 triệu; 9,8 triệu); dưới 100.000 đ giữ nguyên đồng. Chỉ để hiển thị. */
export function trieu(v: string | null | undefined): string {
  if (v === null || v === undefined) return "Chưa xác định";
  const n = Number(v);
  if (n === 0) return "0 đ";
  if (Math.abs(n) < 100_000) return money(v);
  if (Math.abs(n) >= 1_000_000_000) return `${(n / 1_000_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} tỷ`;
  return `${(n / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} triệu`;
}

/** Nút liên kết cỡ nút chính (Link không bọc trong Button). */
export function LinkButton({ href, children, variant = "secondary", icon, className }: { href: string; children: React.ReactNode; variant?: "primary" | "secondary"; icon?: React.ReactNode; className?: string }) {
  return (
    <Link href={href} className={cn("inline-flex h-11 items-center justify-center gap-2 rounded-md px-4 text-[15px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary", variant === "primary" ? "border border-primary bg-primary text-white hover:bg-primary-strong" : "border border-border-strong bg-surface text-navy hover:bg-subtle", className)}>
      {icon}
      {children}
    </Link>
  );
}
