"use client";
/**
 * G5 · thành phần giao diện dùng chung cho Chi trả (M24-M26), Khiếu nại (M23), Rủi ro (M27), cổng M39/M40.
 * Thẻ trắng bo góc, chữ navy, nhãn trạng thái luôn có chữ; tiền là chuỗi số nguyên từ API (null = "Chưa xác định").
 */
import * as React from "react";
import Link from "next/link";
import { Button, cn } from "@taki/design-system";
import { MissingList, VersionConflict } from "@/components/common";
import type { ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

export type Tone = "warning" | "success" | "info" | "danger" | "neutral";

export function G5Card({ title, actions, children, className, id, subtitle, tag }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; id?: string; subtitle?: React.ReactNode; tag?: React.ReactNode }) {
  return (
    <section id={id} data-taki-card className={cn("min-w-0 rounded-xl border border-border bg-surface p-5 shadow-card md:p-6", className)}>
      {title || actions || tag ? (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title ? <h2 className="text-lg font-bold text-navy">{title}</h2> : null}
            {subtitle ? <p className="mt-0.5 text-sm text-muted">{subtitle}</p> : null}
            {tag ? <div className="mt-2">{tag}</div> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function Tag({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  const cls = tone === "warning" ? "bg-warning-soft text-warning" : tone === "success" ? "bg-success-soft text-success" : tone === "danger" ? "bg-danger-soft text-danger" : tone === "info" ? "bg-primary-soft text-primary" : "bg-subtle text-muted";
  return <span className={cn("inline-flex rounded-md px-2.5 py-1 text-xs font-bold uppercase tracking-wide", cls)}>{children}</span>;
}

/** Hàng nhãn-giá trị như các thẻ trong ảnh mẫu (nhãn xám trái, giá trị đậm phải). */
export function KV({ rows }: { rows: { label: React.ReactNode; value: React.ReactNode; hint?: React.ReactNode }[] }) {
  return (
    <dl className="divide-y divide-border border-b border-border">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-1 gap-1 py-3.5 sm:grid-cols-2 sm:gap-4">
          <dt className="text-[15px] text-muted">{r.label}{r.hint ? <span className="mt-0.5 block text-xs">{r.hint}</span> : null}</dt>
          <dd className="min-w-0 text-[15px] font-bold text-navy tabular-nums [overflow-wrap:anywhere]">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Lưới ô 2x2 (M23, M27): nhãn nhỏ + giá trị đậm. */
export function CellGrid({ cells }: { cells: { label: string; value: React.ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {cells.map((c) => (
        <div key={c.label} className="rounded-lg border border-border bg-bg px-4 py-3">
          <dt className="text-sm text-muted">{c.label}</dt>
          <dd className="mt-1 text-[15px] font-bold text-navy [overflow-wrap:anywhere]">{c.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Danh sách chấm (M24 "Điều kiện chi", M23 "Theo dõi xử lý"). ok=false tô cam, ok=true xanh lá, mặc định xanh dương. */
export function DotItems({ items }: { items: { title: React.ReactNode; sub?: React.ReactNode; ok?: boolean | null; href?: string; key?: string }[] }) {
  return (
    <ul className="divide-y divide-border border-b border-border">
      {items.map((it, i) => (
        <li key={it.key ?? i} className="flex gap-3 py-4">
          <span className={cn("mt-2 h-2 w-2 shrink-0 rounded-full", it.ok === true ? "bg-success" : it.ok === false ? "bg-warning" : "bg-primary")} aria-hidden />
          <div className="min-w-0">
            {it.href ? <Link href={it.href} className="font-bold text-navy hover:text-primary">{it.title}</Link> : <p className="font-bold text-navy">{it.title}</p>}
            {it.sub ? <p className="mt-1 text-sm text-muted">{it.sub}</p> : null}
            {it.ok === true ? <span className="sr-only">Đạt</span> : it.ok === false ? <span className="sr-only">Chưa đạt</span> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Bước đánh số (M25 "Phê duyệt theo phiên bản"). */
export function Steps({ items }: { items: { title: string; sub: React.ReactNode; done?: boolean }[] }) {
  return (
    <ol className="divide-y divide-border border-b border-border">
      {items.map((s, i) => (
        <li key={s.title} className="flex gap-3 py-4">
          <span className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-bold", s.done ? "bg-success-soft text-success" : "bg-primary-soft text-primary")} aria-hidden>{i + 1}</span>
          <div className="min-w-0">
            <p className="font-bold text-navy">{i + 1} · {s.title}{s.done ? <span className="ml-2 text-xs font-semibold text-success">Đã xong</span> : null}</p>
            <p className="mt-1 text-sm text-muted">{s.sub}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Hộp cảnh báo vàng có tiêu đề in hoa (M24 "CHƯA THỂ GỬI CHI"). */
export function WarnBox({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div role="note" className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm leading-relaxed text-warning">
      {title ? <p className="font-semibold uppercase">{title}</p> : null}
      <div className={title ? "mt-0.5" : ""}>{children}</div>
    </div>
  );
}

/** Lỗi thao tác: xung đột phiên bản/hash → tải lại; thiếu điều kiện → danh sách; còn lại để toast. */
export function ActionError({ error, onReload }: { error: ApiError | null; onReload: () => void }) {
  if (!error) return null;
  if (["VERSION_CONFLICT", "APPROVAL_STALE", "CONTENT_HASH_MISMATCH", "IDEMPOTENCY_CONFLICT"].includes(error.code)) return <VersionConflict onReload={onReload} message={error.message} />;
  const blocking = (error.details?.blocking as { code: string; label?: string }[] | undefined) ?? null;
  if (error.code === "PAYOUT_BLOCKED" || error.code === "PROFILE_UNVERIFIED" || error.code === "GATE_FAILED") {
    return <MissingList title={error.message} items={(blocking ?? []).map((b) => ({ key: `${b.code}-${(b as { line_id?: string }).line_id ?? ""}`, label: b.label ?? BLOCK_LABEL[b.code] ?? b.code }))} />;
  }
  if (error.fieldErrors && Object.keys(error.fieldErrors).length) return <MissingList title={error.message} items={Object.entries(error.fieldErrors).map(([k, v]) => ({ key: k, label: v, detail: k }))} />;
  return null;
}

export const BLOCK_LABEL: Record<string, string> = {
  tax_not_configured: "Khấu trừ thuế chưa được cấu hình xác nhận",
  payout_eligibility_not_confirmed: "Điều kiện chi và hồ sơ nhận tiền chưa xác nhận",
  documents_not_confirmed: "Quy tắc chứng từ chưa xác nhận",
  payout_minimum_not_configured: "Ngưỡng chi chưa xác nhận",
  profile_missing: "Chưa có hồ sơ nhận tiền",
  profile_unverified: "Tài khoản nhận tiền chưa xác minh độc lập",
  profile_changed: "Hồ sơ nhận tiền đã đổi phiên bản",
  available_changed: "Số khả dụng đã thay đổi",
  item_on_hold: "Dòng đang khiếu nại hoặc kiểm tra",
  below_minimum: "Dưới ngưỡng chi",
  tax_rule_missing: "Chưa có cấu hình khấu trừ cho loại chủ thể"
};

/** Lý do chặn thao tác khi ngoại tuyến (không xếp hàng gửi sau với duyệt/gửi chi/đổi tài khoản). */
export function useOfflineReason(): string | null {
  const online = useOnline();
  return online ? null : "Đang ngoại tuyến: thao tác này cần có mạng và đúng phiên bản";
}

export function HashShort({ hash }: { hash: string | null | undefined }) {
  if (!hash) return <span className="text-muted">Chưa tạo</span>;
  return <span className="font-mono text-sm" title={hash}>{hash.replace(/^sha256:/, "").slice(0, 12)}…</span>;
}

export function LinkButton({ href, children, variant = "secondary" }: { href: string; children: React.ReactNode; variant?: "secondary" | "primary" | "ghost" }) {
  return (
    <Link href={href} className={cn("inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-md border px-4 text-sm font-semibold", variant === "primary" ? "border-primary bg-primary text-white hover:bg-primary-strong" : variant === "ghost" ? "border-transparent text-navy hover:bg-subtle" : "border-border-strong bg-surface text-navy hover:bg-subtle")}>
      {children}
    </Link>
  );
}

export { Button };

// ------------------------------------------------------------------ kiểu dữ liệu API G5

export interface Person { id: string; display_name: string; full_name: string; title?: string | null }
export interface Block { code: string; label: string; line_id?: string; partner_code?: string; order_line_id?: string | null }
export interface MaskedProfile { id: string; profile_version: number; state: string; bank_name: string; account_holder: string; account_masked: string; account_last4: string; requested_at: string | null; verified_at: string | null; cooldown_until: string | null; decision_reason: string | null }
export interface Gate { allowed: boolean; reason: string | null }

export interface BatchLine {
  id: string;
  partner: { id: string; code: string; name: string; kind: string };
  statement: { id: string; code: string; state: string; revision: number } | null;
  gross_minor: string;
  deductions_minor: string | null;
  fees_minor: string | null;
  net_minor: string | null;
  currency: string;
  profile: MaskedProfile | null;
  current_profile: MaskedProfile | null;
  profile_version: number | null;
  current_profile_version: number | null;
  profile_hidden: boolean;
  status: string;
  status_label: string;
  external_ref: string | null;
  attempts: number;
  source_version: number;
  last_error: string | null;
  hold_reason: string | null;
  items: { order_line_id: string | null; order_id: string | null; amount_minor: string }[];
  blocking: Block[];
  submit_blocking: Block[];
  eligible: boolean;
}

export interface BatchView {
  id: string;
  code: string;
  state: string;
  state_label: string;
  historical: boolean;
  period_code: string | null;
  currency: string;
  note: string | null;
  gross_minor: string;
  deductions_minor: string | null;
  fees_minor: string | null;
  net_minor: string | null;
  reserved_minor: string;
  content_hash: string;
  submit_hash: string;
  stored_hash: string;
  approved_hash: string | null;
  approval_invalidated_reason: string | null;
  maker: Person | null;
  approver: Person | null;
  dispatched_by: Person | null;
  submitted_at: string | null;
  approved_at: string | null;
  dispatched_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  settings: { ready: boolean; items: { code: string; label: string; ok: boolean; detail: string }[]; version: number | null; source_ref: string | null };
  blocking: Block[];
  submit_blocking: Block[];
  lines: BatchLine[];
  approvals: { id: string; code: string; state: string; content_hash: string; revision: number; maker: Person | null; decided_by: Person | null; decided_at: string | null; decision_reason: string | null; created_at: string }[];
  attempts: { code: string; payout_line_id: string; external_ref: string; provider_ref: string | null; status: string; gross_minor: string; deductions_minor: string | null; fees_minor: string | null; net_minor: string | null; created_at: string; result_at: string | null; note: string | null }[];
  status_events: { payout_line_id: string; external_ref: string; status: string; source_version: number; outcome: string; received_at: string }[];
  can: Record<"check" | "submit" | "approve" | "dispatch" | "cancel" | "retry_failed", Gate>;
}

export const BATCH_TONE: Record<string, Tone> = { draft: "warning", ready: "info", in_review: "warning", approved: "success", sending: "info", closed: "success", exception: "danger", rejected: "neutral", cancelled: "neutral" };
export const LINE_TONE: Record<string, Tone> = { draft: "neutral", reserved: "info", sent: "info", processing: "warning", succeeded: "success", failed: "danger", unknown: "warning", cancelled: "neutral" };
export const DISPUTE_TONE: Record<string, Tone> = { open: "warning", investigating: "info", resolved: "success", rejected: "neutral" };
export const RISK_TONE: Record<string, Tone> = { open: "warning", investigating: "warning", resolved: "success", rejected: "danger" };
export const APPROVAL_TONE: Record<string, Tone> = { pending: "warning", approved: "success", rejected: "danger", stale: "warning", withdrawn: "neutral" };
export const APPROVAL_LABEL: Record<string, string> = { pending: "Chờ duyệt", approved: "Đã duyệt", rejected: "Từ chối", stale: "Hết hiệu lực", withdrawn: "Đã rút" };

/** Mã nhãn cam trên thẻ M25 theo trạng thái. */
export function reviewTag(b: BatchView): { tone: Tone; label: string } {
  if (b.state === "draft" || b.state === "ready") return { tone: "warning", label: b.submit_blocking.length ? "Chặn trình duyệt" : "Sẵn sàng gửi duyệt" };
  if (b.state === "in_review") return { tone: "warning", label: b.approvals[0]?.state === "stale" ? "Cần gửi duyệt lại" : "Chờ duyệt" };
  if (b.state === "approved") return { tone: "success", label: "Đã duyệt, chờ gửi" };
  return { tone: BATCH_TONE[b.state] ?? "neutral", label: b.state_label };
}
