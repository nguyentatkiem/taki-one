"use client";
/**
 * Component riêng nhóm G1 Đơn hàng (M03-M07, M34, M35): kiểu dữ liệu API, khối Tình trạng tiền, giải thích còn phải thu (AC26/AC27),
 * bảng dòng hàng + quyền lợi, điều hướng con của đơn, hiển thị lỗi thao tác (409 phiên bản, 422 điều kiện thiếu), bộ nhớ đệm ngoại tuyến có nhãn.
 * Số liệu luôn lấy từ API (chuỗi decimal), không viết cứng.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CloudOff } from "lucide-react";
import { Card, Notice, StatusBadge, cn, type Tone } from "@taki/design-system";
import type { ResponseMeta } from "@taki/contracts";
import { useApi, type ApiError, type UseApiState } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { money, moneyShort, dmy, timeOf } from "@/lib/format";
import { HashText, MissingList, MoneyRows, NoteBox, VersionConflict, type MemberLite } from "./common";

// ---------------------------------------------------------------- Kiểu dữ liệu từ API G1

export interface Ledger {
  original: string;
  adjustments_up: string;
  adjustments_down: string;
  obligation: string;
  gross_allocated: string;
  refunded: string;
  net_allocated: string;
  proposed_allocations: string;
  balance: string;
  receivable: string;
  credit: string;
  payment_status: string;
}

export interface OrderListItem {
  id: string;
  code: string;
  status: string;
  status_label: string | null;
  version: number;
  customer: { id: string; code: string; display_name: string };
  legal_entity: { id: string; code: string; short_name: string };
  owner: MemberLite | null;
  currency: string;
  dataset: string;
  total: string | null;
  tax_complete: boolean;
  obligation: string | null;
  original: string | null;
  net_allocated: string;
  gross_allocated: string;
  refunded: string;
  receivable: string | null;
  credit: string;
  overdue: string;
  not_due: string;
  next_due: { date: string; amount: string } | null;
  contract_status: string;
  contract_status_label: string | null;
  effective_status: string | null;
  contract: { id: string; code: string; version: number | null } | null;
  payment_status: string;
  payment_status_label: string | null;
  fulfillment_status: string;
  fulfillment_status_label: string | null;
  opportunity_ref: string | null;
  quote_ref: string | null;
  quote_version: number | null;
  created_at: string | null;
  confirmed_at: string | null;
  updated_at: string | null;
}

export interface OrderTotals {
  currency: string;
  count: number;
  confirmed_count: number;
  original: string;
  adjustments_down: string;
  obligation: string;
  gross_allocated: string;
  refunded: string;
  net_allocated: string;
  receivable: string;
  credit: string;
  overdue: string;
  not_due: string;
  no_due: string;
  draft_total: string;
  draft_total_unknown: number;
}

export interface OrdersResponse {
  items: OrderListItem[];
  totals: OrderTotals | null;
  totals_by_currency: OrderTotals[];
  as_of: string;
  generated_at: string;
  filters: { legal_entities: { id: string; code: string; short_name: string }[]; owners: MemberLite[]; datasets: string[]; statuses: { key: string; label: string }[]; contract_statuses: { key: string; label: string }[]; payment_statuses: { key: string; label: string }[]; fulfillment_statuses: { key: string; label: string }[] };
  definitions: Record<string, string>;
}

export interface LineView {
  id: string;
  seq: number;
  product_id: string | null;
  product_version: number | null;
  sku: string;
  name: string;
  description: string | null;
  quantity: string;
  unit: string;
  unit_price: string;
  line_discount: string;
  order_discount_share: string;
  net: string;
  tax_state: "configured" | "exempt" | "unknown";
  tax_rate: string | null;
  tax_amount: string | null;
  total: string | null;
  tax_label?: string;
  entitlement: Record<string, unknown>;
}

export interface Installment {
  id: string;
  seq: number;
  label: string | null;
  amount: string;
  due_date: string | null;
  allocated_net: string;
  remaining: string;
  days_overdue: number | null;
  bucket: string;
}

export interface ApprovalLite {
  id: string;
  code: string;
  object_type: string;
  object_id: string;
  object_version: number;
  content_hash: string;
  title: string;
  amount: string | null;
  state: string;
  state_label: string;
  version: number;
  requested_by: MemberLite | null;
  decided_by: MemberLite | null;
  created_at: string | null;
  decided_at: string | null;
  can_decide: boolean;
  cannot_decide_reason: string | null;
}

export interface Adjustment {
  id: string;
  code: string;
  kind: string;
  kind_label: string;
  base_version: number;
  delta: string;
  reason: string;
  amendment_code: string | null;
  amendment_status: string | null;
  schedule_proposal: { installments?: { label: string; due_date: string | null; amount: string }[] } | null;
  impact: Record<string, string | null>;
  status: string;
  status_label: string;
  status_tone: string;
  approval_id: string | null;
  approval_code: string | null;
  approval_state: string | null;
  requested_by: MemberLite | null;
  effective_date: string | null;
  created_at: string | null;
}

export interface OrderDetail {
  id: string;
  code: string;
  status: string;
  status_label: string | null;
  version: number;
  legal_entity: { id: string; code?: string; short_name?: string; name?: string };
  customer: { id: string; code?: string; display_name?: string; legal_name?: string; kind?: string; tax_code?: string | null };
  buyer: Record<string, any>;
  payer: Record<string, any> | null;
  currency: string;
  owner: MemberLite | null;
  created_by: MemberLite | null;
  created_at: string | null;
  updated_at: string | null;
  confirmed_at: string | null;
  confirmed_by: MemberLite | null;
  confirmed_version: number | null;
  confirmed_hash: string | null;
  cancel_reason: string | null;
  notes: string | null;
  dataset: string;
  contract_required: boolean;
  source: { system: string; source_key: string; opportunity_ref: string | null; quote_ref: string | null; quote_version: number | null; quote_hash: string | null; opportunity: { title: string; quote_status: string; quote_valid_until: string | null; won_at: string | null; won_occurrence_id: string | null } | null; receipts: { id: string; outcome: string; received_by: MemberLite | null; received_at: string | null }[] };
  lines: LineView[];
  totals: { order_discount: string; subtotal_gross: string; discount_total: string; subtotal: string | null; tax_total: string | null; fees_total: string; total: string | null; tax_complete: boolean; reconciled: boolean };
  axes: { status: string; contract_status: string; effective_status: string | null; payment_status: string; fulfillment_status: string; contract: { id: string; code: string; version: number | null } | null; fulfillment: { id: string; code: string; status: string } | null; gates: { key: string; label: string; ok: boolean; detail: string }[]; eligible: boolean };
  money: { as_of: string; ledger: Ledger; schedule_version_id: string | null; schedule_version: number | null; installments: Installment[]; overdue: string; not_due: string; no_due: string; next_due: { date: string; amount: string } | null };
  explain: { formula: string; steps: string[]; note: string; without_adjustment_receivable: string | null; adjustments: { code: string; kind_label: string; delta: string; amendment_code: string | null; effective_date: string | null }[]; refunds: { code: string; amount: string; status: string; receipt_code: string | null }[]; refunds_hidden: boolean };
  readiness: { ok: boolean; issues: { code: string; key: string; label: string; detail: string }[]; quote: { code: string | null; version: number | null; status: string | null; valid_until: string | null; ok: boolean; message: string | null } | null } | null;
  contracts: { id: string; code: string; kind: string; title: string; legal_status: string; legal_status_label: string | null; effective_status: string; effective_status_label: string | null; effective_from: string | null; version: number | null; version_status: string | null; signed_version: number | null }[];
  adjustments: Adjustment[];
  refunds: { id: string; code: string; amount: string; status: string; reason: string; receipt_code: string | null }[];
  allocations: { id: string; code: string; amount: string; entry_type: string; status: string; effective_date: string | null; receipt_code: string | null }[];
  payment_requests: { id: string; code: string; amount: string; status: string; reference: string; expires_at: string | null }[];
  versions: { id: string; version: number; kind: string; content_hash: string; reason: string | null; created_by: MemberLite | null; created_at: string | null; snapshot: Record<string, any> }[];
  approvals: ApprovalLite[];
  pending_confirm: ApprovalLite | null;
  timeline: { id: string; at: string; actor: string; actor_type: string; action: string; summary: string; reason: string | null; outcome: string }[];
  actions: { edit: string | null; set_tax: string | null; submit: string | null; confirm: string | null; adjust: string | null; cancel: string | null };
}

// ---------------------------------------------------------------- Nhãn

export const DATASET_LABEL: Record<string, string> = { "DEMO-A": "DEMO-A (dashboard)", SCENARIO: "Tình huống riêng", LIVE: "Giao dịch tạo trong app" };
export const VERSION_KIND: Record<string, string> = { confirmed: "Xác nhận", adjusted: "Điều chỉnh", cancelled: "Huỷ", closed: "Đóng" };
export const BUCKET_LABEL: Record<string, { label: string; tone: Tone }> = {
  paid: { label: "Đã thu đủ", tone: "success" },
  not_due: { label: "Chưa đến hạn", tone: "neutral" },
  d1_7: { label: "Quá hạn 1-7 ngày", tone: "warning" },
  d8_30: { label: "Quá hạn 8-30 ngày", tone: "danger" },
  d31_60: { label: "Quá hạn 31-60 ngày", tone: "danger" },
  d60p: { label: "Quá hạn trên 60 ngày", tone: "danger" },
  no_due: { label: "Chưa xác định hạn", tone: "pending" }
};
export const SOURCE_OUTCOME: Record<string, string> = { created: "Tạo đơn", replayed: "Nhận lặp, trả cùng đơn", conflict: "Xung đột, không tạo đơn" };

export function vndShort(v: string | null | undefined): string {
  return moneyShort(v);
}

/** Bề ngang điện thoại (< 768px): cùng route, mã màn M33-M40 (M34, M35). */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

// ---------------------------------------------------------------- Bộ nhớ đệm ngoại tuyến (M34)

/**
 * useApi + bản đệm cục bộ: khi mất mạng hiển thị bản đã tải gần nhất KÈM NHÃN thời điểm, không giả cập nhật mới.
 * Chỉ để đọc; không xếp hàng lệnh ghi.
 */
export function useCachedApi<T>(path: string | null, cacheKey: string): { state: UseApiState<T>; cached: { data: T; meta: ResponseMeta | null; at: string } | null; offline: boolean } {
  const state = useApi<T>(path);
  const online = useOnline();
  const [cached, setCached] = React.useState<{ data: T; meta: ResponseMeta | null; at: string } | null>(null);
  const key = `taki_ocp_cache:g1:${cacheKey}:${path ?? ""}`;
  React.useEffect(() => {
    if (state.data) {
      try {
        window.localStorage.setItem(key, JSON.stringify({ data: state.data, meta: state.meta, at: new Date().toISOString() }));
      } catch {
        // bộ nhớ trình duyệt bị chặn: bỏ qua
      }
    }
  }, [state.data, state.meta, key]);
  React.useEffect(() => {
    if (state.error || !online) {
      try {
        const s = window.localStorage.getItem(key);
        setCached(s ? JSON.parse(s) : null);
      } catch {
        setCached(null);
      }
    } else setCached(null);
  }, [state.error, online, key]);
  return { state, cached: (state.error || !online) && cached ? cached : null, offline: !online };
}

export function OfflineNotice({ at }: { at: string }) {
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-[16px] text-warning md:text-sm">
      <CloudOff className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
      <span>Đang ngoại tuyến: hiển thị bản đã tải lúc {timeOf(at)} {dmy(at)}. Dữ liệu có thể đã thay đổi; không có thao tác nào được gửi khi mất mạng.</span>
    </div>
  );
}

// ---------------------------------------------------------------- Điều hướng con của đơn

export function OrderSubNav({ id, code }: { id: string; code: string }) {
  const path = usePathname();
  const items = [
    { href: `/orders/${id}`, label: "Chi tiết đơn" },
    { href: `/orders/${id}/lines`, label: "Dòng hàng" },
    { href: `/orders/${id}/changes`, label: "Điều chỉnh" },
    { href: `/orders/${id}/schedule`, label: "Lịch thu" }
  ];
  return (
    <nav aria-label={`Các trang của đơn ${code}`} className="-mt-2 mb-5 flex max-w-full gap-1 overflow-x-auto border-b border-border">
      {items.map((i) => {
        const active = path === i.href;
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined} className={cn("-mb-px inline-flex min-h-[44px] items-center whitespace-nowrap border-b-2 px-3 text-[16px] font-semibold md:min-h-0 md:py-2.5 md:text-sm", active ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}

// ---------------------------------------------------------------- Tiền

/** Khối "Tình trạng tiền" (M05 bên phải, M35 thẻ): thu xác nhận đã phân bổ, hoàn, thu ròng phân bổ, còn phải thu. */
export function MoneyStatus({ d, compact }: { d: OrderDetail; compact?: boolean }) {
  const L = d.money.ledger;
  const confirmed = ["confirmed", "closed"].includes(d.status);
  if (!confirmed) {
    return (
      <div className="space-y-3">
        <MoneyRows currency={d.currency} rows={[{ label: "Giá trị đơn nháp", value: d.totals.total, hint: d.totals.total === null ? "Thuế chưa xác định: chưa có tổng thanh toán cuối" : "Chưa phát sinh nghĩa vụ cho tới khi xác nhận" }]} />
        <NoteBox>Đơn chưa xác nhận nên chưa có nghĩa vụ thanh toán, lịch thu hay công nợ.</NoteBox>
      </div>
    );
  }
  const rows = compact
    ? [
        { label: "Nghĩa vụ hiện tại", value: L.obligation, emphasis: true },
        { label: "Thu ròng phân bổ", value: L.net_allocated, emphasis: true },
        { label: "Còn phải thu", value: L.receivable, emphasis: true }
      ]
    : [
        { label: "Thu xác nhận đã phân bổ", value: L.gross_allocated, hint: "Trước hoàn" },
        { label: "Hoàn xác nhận", value: L.refunded },
        { label: "Thu ròng phân bổ", value: L.net_allocated, emphasis: true },
        { label: "Còn phải thu", value: L.receivable, emphasis: true, hint: d.money.overdue !== "0" ? `Trong đó quá hạn ${money(d.money.overdue)}` : "Không có phần quá hạn" },
        ...(L.credit !== "0" ? [{ label: "Dư có", value: L.credit, hint: "Thu vượt nghĩa vụ: giữ dư có hoặc lập hoàn riêng" }] : [])
      ];
  return <MoneyRows currency={d.currency} rows={rows} />;
}

/** Bảng nghĩa vụ gốc / điều chỉnh / nghĩa vụ hiện tại (M05, M06). */
export function ObligationTable({ d }: { d: OrderDetail }) {
  const L = d.money.ledger;
  const adj = d.explain.adjustments;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[320px] text-left text-[16px] md:text-sm">
        <caption className="sr-only">Nghĩa vụ gốc, điều chỉnh và nghĩa vụ hiện tại</caption>
        <thead>
          <tr className="bg-table-head text-muted">
            <th scope="col" className="px-4 py-3 font-semibold">Nội dung</th>
            <th scope="col" className="px-4 py-3 text-right font-semibold">Số tiền</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          <tr>
            <th scope="row" className="px-4 py-4 font-bold text-navy">Nghĩa vụ gốc</th>
            <td className="px-4 py-4 text-right tabular-nums">{money(L.original, d.currency)}</td>
          </tr>
          {adj.map((a) => (
            <tr key={a.code}>
              <th scope="row" className="px-4 py-4 font-bold text-navy">
                {a.kind_label}
                <span className="block text-xs font-normal text-muted">{a.code}{a.amendment_code ? ` · ${a.amendment_code}` : ""}{a.effective_date ? ` · hiệu lực ${dmy(a.effective_date)}` : ""}</span>
              </th>
              <td className="px-4 py-4 text-right tabular-nums">{money(a.delta, d.currency)}</td>
            </tr>
          ))}
          <tr>
            <th scope="row" className="px-4 py-4 font-bold text-navy">Nghĩa vụ hiện tại</th>
            <td className="px-4 py-4 text-right font-bold text-navy tabular-nums">{money(L.obligation, d.currency)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** Giải thích còn phải thu: hoàn và giảm nghĩa vụ là hai nghiệp vụ riêng (AC26, AC27). */
export function ExplainBox({ d }: { d: OrderDetail }) {
  return (
    <div className="space-y-2 rounded-lg border border-primary/20 bg-primary-soft px-4 py-3 text-[16px] text-navy md:text-sm">
      <p className="font-semibold">Cách tính còn phải thu</p>
      <ul className="list-disc space-y-1 pl-5">
        {d.explain.steps.map((s) => <li key={s}>{s}</li>)}
      </ul>
      {d.explain.refunds.length ? <p className="text-muted">Hoàn liên quan: {d.explain.refunds.map((r) => `${r.code} ${money(r.amount, d.currency)}${r.receipt_code ? ` từ ${r.receipt_code}` : ""}`).join("; ")}.</p> : null}
      <p className="text-muted">{d.explain.note}</p>
    </div>
  );
}

// ---------------------------------------------------------------- Dòng hàng và quyền lợi

const ENT_LABEL: Record<string, string> = { scope: "Phạm vi", participants: "Số người", seats: "Số chỗ", sessions: "Số buổi", schedule: "Lịch", duration_months: "Thời hạn (tháng)", access_days: "Thời hạn truy cập (ngày)", transfer_policy: "Chuyển/hoãn" };

export function EntitlementText({ e }: { e: Record<string, unknown> | null | undefined }) {
  const entries = Object.entries(e ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!entries.length) return <span className="text-muted">Chưa khai báo quyền lợi</span>;
  return (
    <dl className="grid grid-cols-1 gap-x-3 gap-y-0.5 text-sm sm:grid-cols-[auto_1fr]">
      {entries.map(([k, v]) => (
        <React.Fragment key={k}>
          <dt className="text-muted">{ENT_LABEL[k] ?? k}</dt>
          <dd className="text-navy">{String(v)}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

export function TaxChip({ l }: { l: Pick<LineView, "tax_state" | "tax_rate"> }) {
  if (l.tax_state === "unknown") return <StatusBadge tone="warning" title="Thuế chưa xác định chặn xác nhận, không mặc định 0%">Cần kế toán xác định</StatusBadge>;
  if (l.tax_state === "exempt") return <StatusBadge tone="neutral">Không chịu thuế</StatusBadge>;
  const pct = l.tax_rate ? `${(Number(l.tax_rate) * 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}%` : "?";
  return <StatusBadge tone="info">Thuế {pct}</StatusBadge>;
}

/** Bảng dòng hàng chỉ đọc (snapshot): bảng ở máy tính, thẻ ở điện thoại. */
export function LinesReadTable({ lines, currency }: { lines: LineView[]; currency: string }) {
  return (
    <>
      <ul className="space-y-3 md:hidden">
        {lines.map((l) => (
          <li key={l.seq} className="rounded-lg border border-border p-4 text-[16px]">
            <p className="font-bold text-navy">{l.sku}</p>
            <p className="text-navy">{l.name}</p>
            <p className="mt-1 text-muted">{l.quantity} {l.unit} × {money(l.unit_price, currency)}</p>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <TaxChip l={l} />
              <span className="font-bold text-navy tabular-nums">{money(l.total, currency)}</span>
            </div>
            <div className="mt-2"><EntitlementText e={l.entitlement} /></div>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[920px] text-left text-sm">
          <caption className="sr-only">Dòng hàng và quyền lợi</caption>
          <thead>
            <tr className="bg-table-head text-muted">
              {["SKU", "Sản phẩm / quyền lợi", "Số lượng", "Đơn giá", "Giảm", "Sau giảm", "Thuế", "Thành tiền"].map((h, i) => <th key={h} scope="col" className={cn("px-3 py-3 font-semibold", i >= 3 && i !== 6 && "text-right")}>{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {lines.map((l) => (
              <tr key={l.seq} className="align-top">
                <td className="px-3 py-4 font-bold text-navy">{l.sku}</td>
                <td className="px-3 py-4">
                  <p className="font-semibold text-navy">{l.name}</p>
                  <div className="mt-1"><EntitlementText e={l.entitlement} /></div>
                </td>
                <td className="whitespace-nowrap px-3 py-4">{l.quantity} {l.unit}</td>
                <td className="whitespace-nowrap px-3 py-4 text-right tabular-nums">{money(l.unit_price, currency)}</td>
                <td className="whitespace-nowrap px-3 py-4 text-right tabular-nums">
                  {money(sumStr(l.line_discount, l.order_discount_share), currency)}
                  {l.order_discount_share !== "0" ? <span className="block text-xs text-muted">gồm {money(l.order_discount_share, currency)} giảm toàn đơn</span> : null}
                </td>
                <td className="whitespace-nowrap px-3 py-4 text-right tabular-nums">{money(l.net, currency)}</td>
                <td className="whitespace-nowrap px-3 py-4"><TaxChip l={l} />{l.tax_amount !== null ? <span className="mt-1 block text-xs text-muted">{money(l.tax_amount, currency)}</span> : null}</td>
                <td className="whitespace-nowrap px-3 py-4 text-right font-semibold tabular-nums text-navy">{money(l.total, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Cộng hai chuỗi tiền nguyên (VND) để hiển thị; dùng BigInt, không qua số thực. */
export function sumStr(a: string, b: string): string {
  const toUnits = (s: string) => {
    const [i, f = ""] = s.split(".");
    return BigInt(i + f.padEnd(2, "0").slice(0, 2));
  };
  const t = toUnits(a) + toUnits(b);
  const neg = t < 0n;
  const abs = (neg ? -t : t).toString().padStart(3, "0");
  const out = `${abs.slice(0, -2)}${abs.slice(-2) === "00" ? "" : `.${abs.slice(-2).replace(/0$/, "")}`}`;
  return `${neg ? "-" : ""}${out}`;
}

// ---------------------------------------------------------------- Lỗi thao tác

/** Hiển thị lỗi thao tác theo mã: 409 phiên bản → VersionConflict; 422 có danh sách thiếu → MissingList; còn lại Notice. */
export function ActionError({ error, onReload, children }: { error: ApiError | null; onReload?: () => void; children?: React.ReactNode }) {
  if (!error) return null;
  if (error.code === "VERSION_CONFLICT" || error.code === "APPROVAL_STALE") return <VersionConflict onReload={onReload ?? (() => window.location.reload())} message={error.message}>{children}</VersionConflict>;
  const missing = (error.details?.missing as { key: string; label: string }[] | undefined) ?? null;
  if (missing?.length) return <MissingList title={error.message} items={missing} />;
  return (
    <Notice tone={error.status >= 500 ? "danger" : "warning"} title={error.message}>
      {error.code ? `Mã ${error.code}` : null}{error.requestId ? ` · Yêu cầu ${error.requestId}` : null}
    </Notice>
  );
}

// ---------------------------------------------------------------- Khác

export function SnapshotBadge({ d }: { d: OrderDetail }) {
  if (!d.confirmed_hash) return <StatusBadge tone="pending">Bản nháp · chưa có snapshot</StatusBadge>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StatusBadge tone="info">Snapshot xác nhận v{d.confirmed_version}</StatusBadge>
      <HashText hash={d.confirmed_hash} label="Hash" />
    </span>
  );
}

export function SectionCard({ title, children, actions, className }: { title: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return <Card title={title} actions={actions} className={className}>{children}</Card>;
}
