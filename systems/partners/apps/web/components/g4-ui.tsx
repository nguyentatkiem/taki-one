"use client";
/**
 * Thành phần dùng chung của nhóm G4 (M18-M22, M37, M38): thẻ, dòng nhãn-giá trị, danh sách nguồn chấm xanh, nhãn loại bút toán,
 * kiểu dữ liệu trả về từ API G4. Tiền luôn là chuỗi số nguyên đồng từ API, hiển thị qua Money/MoneyShort (không float).
 */
import * as React from "react";
import Link from "next/link";
import { StatusBadge, cn, type Tone } from "@taki/design-system";
import { LEDGER_TYPE, BUCKET } from "@taki/contracts";
import { Money } from "@/components/common";

// ---------------------------------------------------------------- Kiểu dữ liệu API

export interface StateLabel { key: string; label: string; tone: Tone }
export interface Entry {
  id: string;
  code: string;
  partner_id: string;
  order_line_id: string | null;
  type: string;
  amount_minor: string;
  signed_minor: string;
  from_bucket: string | null;
  to_bucket: string | null;
  source_ref: string | null;
  target_after_minor: string | null;
  period_code: string;
  period_of_origin: string | null;
  payout_line_id: string | null;
  reason: string | null;
  occurred_at: string;
  created_at: string;
  source_key?: string;
}
export interface CalcStep {
  kind: "receipt" | "refund" | "adjustment";
  ref: string;
  event_id: string | null;
  source_version: number | null;
  at: string | null;
  amount_minor: string | null;
  collected_after: string;
  refunded_after: string;
  target_after: string | null;
  formula_delta: string | null;
  posted_delta: string;
  entries: Entry[];
  posted: boolean;
  exceeds_basis: boolean;
}
export interface Calc {
  order_id: string;
  line_id: string;
  product_name: string;
  customer_code: string;
  order_status: string;
  confirmed_at: string | null;
  period_code: string | null;
  partner: { id: string; code: string; name: string } | null;
  policy: { code: string; version: number; title: string; demo_only: boolean; program_code: string | null; rate_bps: number | null } | null;
  attribution: { state: string; revision: number | null; rule: string | null; reason: string | null };
  allocation_state: string;
  eligible_minor: string;
  collected_minor: string;
  collected_capped_minor: string;
  refunded_minor: string;
  basis_minor: string | null;
  rate_bps: number | null;
  target_minor: string | null;
  recorded_minor: string;
  outstanding_delta_minor: string | null;
  exceeds_basis: boolean;
  last_change: { kind: string; ref: string; target_after: string | null; previous_target: string | null; delta: string; entry_codes: string[] } | null;
  steps: CalcStep[];
  entries: Entry[];
  balances: Record<"holding" | "available" | "reserved" | "paid" | "recoverable" | "earned_net", string>;
  state: StateLabel;
  blocking: { code: string; label: string } | null;
  maturity: { matured: boolean; reason: string; service_eligible: boolean; hold_until: string | null; note: string | null };
  exceptions: { code: string; kind: string; amount_minor: string | null; source_ref: string | null; state: string; note: string; created_at: string | null }[];
  recoverables: { code: string; refund_ref: string | null; amount_minor: string; treatment: string; state: string; note: string | null; entry_code: string | null }[];
  receipts: { payment_ref: string; amount_minor: string; source_version: number; reconciled_at: string | null }[];
  refunds: { refund_ref: string; amount_minor: string; source_version: number; confirmed_at: string | null }[];
  sources: { code: string; label: string; kind: string }[];
  order_lines?: { id: string; line_no: number; product_name: string }[];
}

// ---------------------------------------------------------------- Hiển thị

export function periodLabel(code: string | null | undefined): string {
  if (!code) return "Chưa xác định";
  const [y, m] = code.split("-");
  return `${m}/${y}`;
}

export function rateLabel(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return "Chưa ghim";
  return `${(bps / 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}%`;
}

export function bucketLabel(b: string | null | undefined): string {
  if (!b) return "";
  return BUCKET[b]?.label ?? b;
}

/** Nhãn loại bút toán như ảnh M19 ("Earn", "Earn Holding", "Reverse"), kèm tooltip tiếng Việt. */
export function EntryType({ e }: { e: Pick<Entry, "type" | "to_bucket" | "from_bucket"> }) {
  const vi = LEDGER_TYPE[e.type]?.label ?? e.type;
  const text = e.type === "Earn" && e.to_bucket === "Holding" ? "Earn Holding" : e.type;
  return <span title={`${vi}${e.from_bucket || e.to_bucket ? ` · ${[bucketLabel(e.from_bucket), bucketLabel(e.to_bucket)].filter(Boolean).join(" → ")}` : ""}`}>{text}</span>;
}

/** Số tiền bút toán: Earn +, Reverse/Recover −, chuyển bucket hiển thị không dấu kèm chiều chuyển. */
export function EntryAmount({ e }: { e: Pick<Entry, "type" | "amount_minor" | "signed_minor" | "from_bucket" | "to_bucket"> }) {
  if (e.signed_minor !== "0") return <Money minor={e.signed_minor} signed className={e.signed_minor.startsWith("-") ? "text-danger" : "text-navy"} />;
  return (
    <span className="tabular-nums text-muted" title="Chuyển bucket, không đổi tổng Earn">
      <Money minor={e.amount_minor} /> <span className="text-xs">({bucketLabel(e.from_bucket)} → {bucketLabel(e.to_bucket)})</span>
    </span>
  );
}

export function G4Card({ title, actions, children, className, id, subtitle }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; id?: string; subtitle?: React.ReactNode }) {
  return (
    <section id={id} data-taki-card className={cn("min-w-0 rounded-xl border border-border bg-surface p-5 shadow-card md:p-6", className)}>
      {title || actions ? (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title ? <h2 className="text-lg font-bold text-navy">{title}</h2> : null}
            {subtitle ? <p className="mt-0.5 text-sm text-muted">{subtitle}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Danh sách nhãn - giá trị có đường kẻ như thẻ "Từng bước tính" (M18) và "ST-002" (M22). */
export function KVRows({ rows, valueClass }: { rows: { label: React.ReactNode; value: React.ReactNode; hint?: React.ReactNode }[]; valueClass?: string }) {
  return (
    <dl className="divide-y divide-border border-b border-border">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-1 gap-1 py-4 sm:grid-cols-2 sm:gap-4">
          <dt className="text-[15px] text-muted">{r.label}{r.hint ? <span className="mt-0.5 block text-xs">{r.hint}</span> : null}</dt>
          <dd className={cn("text-[15px] font-bold text-navy tabular-nums", valueClass)}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Danh sách nguồn chấm xanh như thẻ "Nguồn và bút toán" (M18) và "Xác nhận và xử lý" (M22). */
export function DotList({ items }: { items: { title: React.ReactNode; sub?: React.ReactNode; href?: string | null; key?: string }[] }) {
  return (
    <ul className="divide-y divide-border border-b border-border">
      {items.map((it, i) => (
        <li key={it.key ?? i} className="flex gap-3 py-4">
          <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden />
          <div className="min-w-0">
            {it.href ? <Link href={it.href} className="font-bold text-navy hover:text-primary">{it.title}</Link> : <p className="font-bold text-navy">{it.title}</p>}
            {it.sub ? <p className="mt-1 text-sm text-muted">{it.sub}</p> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <StatusBadge tone={tone}>{children}</StatusBadge>;
}

/** Nhãn khối chữ in hoa như "BẢN NHÁP", "CÓ NGUỒN ĐỐI CHIẾU". */
export function BlockTag({ tone, children }: { tone: "warning" | "success" | "info" | "danger" | "neutral"; children: React.ReactNode }) {
  const cls = tone === "warning" ? "bg-warning-soft text-warning" : tone === "success" ? "bg-success-soft text-success" : tone === "danger" ? "bg-danger-soft text-danger" : tone === "info" ? "bg-primary-soft text-primary" : "bg-subtle text-muted";
  return <span className={cn("inline-flex rounded-md px-2.5 py-1 text-xs font-bold uppercase tracking-wide", cls)}>{children}</span>;
}

export const STATEMENT_TONE: Record<string, "warning" | "success" | "info" | "danger" | "neutral"> = { draft: "warning", issued: "info", disputed: "danger", accepted: "success", finalized: "success", superseded: "neutral" };
export const STATEMENT_TAG: Record<string, string> = { draft: "Bản nháp", issued: "Đã phát hành", disputed: "Có khiếu nại", accepted: "Đối tác xác nhận", finalized: "Đã chốt", superseded: "Đã thay bằng bản mới" };

/** Mũi tên số dư "a + b + c" từ chuỗi số nguyên (chỉ hiển thị). */
export function joinMoney(parts: string[], sep: string): string {
  return parts.map((p) => p.replace(/^-/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".")).join(sep);
}

export function minus(a: string | null | undefined): string | null {
  if (a === null || a === undefined) return null;
  if (a === "0") return "0";
  return a.startsWith("-") ? a.slice(1) : `-${a}`;
}

// ---------------------------------------------------------------- Hoàn huỷ (M20)

export interface RefundLine {
  line_id: string;
  order_id: string;
  partner: { id: string; code: string; name: string } | null;
  refund_minor: string;
  eligible_minor: string;
  collected_minor: string;
  refunded_total_minor: string;
  before_target_minor: string | null;
  adjustment_minor: string | null;
  after_target_minor: string | null;
  applied: boolean;
  reverse_minor: string;
  reverse_from: { bucket: string; amount_minor: string }[];
  recover_minor: string;
  blocked_reserved_minor: string;
  paid_line_minor: string;
  available_line_minor: string;
  holding_line_minor: string;
  recoverable_line_minor: string;
  entries: { code: string; type: string; amount_minor: string; from_bucket: string | null; to_bucket: string | null; source_ref: string | null; target_after_minor: string | null; period_code: string; period_of_origin: string | null }[];
  recoverables: { code: string; amount_minor: string; treatment: string; state: string; note: string | null }[];
  exceptions: { code: string; kind: string; amount_minor: string | null; state: string; note: string }[];
  status: { key: string; label: string };
  source_matched: boolean;
}
export interface RefundDetail {
  refund_ref: string;
  order_ids: string[];
  source: { producer: string; label: string; event_id: string; version: number; status: string; occurred_at: string | null; received_at: string | null };
  status: { key: string; label: string };
  kind: "full" | "partial" | null;
  total_refund_minor: string;
  lines: RefundLine[];
  totals: { before_target_minor: string; adjustment_minor: string; after_target_minor: string; reverse_minor: string; recover_minor: string; blocked_reserved_minor: string; paid_line_minor: string; available_line_minor: string } | null;
  pending: boolean;
  note: string | null;
}

// ---------------------------------------------------------------- Bảng kê (M22, M38)

export interface StatementTotals { earned: string; reversed: string; recovered: string; net: string; released: string | null; reserved_moved: string; settled: string }
export interface StatementDetail {
  id: string;
  code: string;
  root_code: string;
  partner: { id: string; code: string; name: string };
  period_code: string;
  period: { code: string; state: string; cut_off: string; timezone: string } | null;
  revision: number;
  state: string;
  state_label: string;
  cut_off: string | null;
  content_hash: string;
  created_at: string | null;
  issued_at: string | null;
  responded_at: string | null;
  response: string | null;
  finalized_at: string | null;
  version: number;
  prepared_by: { id: string; display_name: string } | null;
  supersedes: { id: string; code: string; revision: number; state: string } | null;
  superseded_by: { id: string; code: string; revision: number; state: string } | null;
  supplement_of: string[];
  totals: StatementTotals;
  opening: Record<string, string>;
  movement: Record<string, string>;
  closing: Record<string, string> | null;
  by_order: { order_id: string | null; line_id: string | null; customer_code: string | null; earned: string; reversed: string; recovered: string; net: string; entries: string[] }[];
  entries: (Entry & { order_id: string | null; customer_code: string | null; policy_label: string | null })[];
  entry_count: number;
  pending_items: { order_id: string; line_id: string; code: string; label: string }[];
  responses: { decision: string; content_hash: string; evidence_refs: string[]; online: boolean; responded_at: string | null; actor: string | null }[];
  stale: { new_entries: number; codes: string[] };
  payouts: { id: string; status: string; gross_minor: string; batch_code: string; batch_state: string; approvals: { code: string; state: string; reason: string | null }[] }[];
  actions: Record<"issue" | "reopen" | "finalize" | "respond", { allowed: boolean; reason: string | null }>;
}

/** Ghi chú theo đơn như M22: "O-003: 400.000 đ. O-004: 200.000 đ sau hoàn." */
export function orderNetNote(rows: StatementDetail["by_order"]): string {
  const fmt = (v: string) => `${v.replace(/^-/, "−").replace(/\B(?=(\d{3})+(?!\d))/g, ".")} đ`;
  return rows.filter((r) => r.order_id).map((r) => `${r.order_id}: ${fmt(r.net)}${r.reversed !== "0" ? " sau hoàn" : ""}${r.recovered !== "0" ? " sau thu hồi" : ""}.`).join(" ");
}
