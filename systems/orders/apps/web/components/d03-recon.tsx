"use client";
/**
 * D03 Đối soát thanh toán (bố cục TAKI ONE): hero + 4 KPI + bảng giao dịch ngân hàng + bảng công nợ đơn hàng + khung chi tiết.
 * Mọi số lấy từ API (/reconciliation, /receivables, /payments/:id). Không có độ tin cậy AI giả: khung chi tiết nêu quy tắc khớp thật,
 * số đã phân bổ, phần chưa phân bổ và bằng chứng. Nội dung chuyển khoản là dữ liệu không tin cậy: chỉ hiển thị văn bản thuần.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeftRight, BarChart3, CheckCircle2, ChevronRight, ClipboardCheck, Clock3, FileText, Info, Landmark, Layers, Link2, Paperclip, ShoppingCart, Split, Target } from "lucide-react";
import { DatasetBadge, Money } from "@/components/common";
import { Chip } from "@/components/g4-ui";
import { RULE_LABEL, type LineView } from "@/components/g4-recon";
import { useApi } from "@/lib/api";
import { dmy, money } from "@/lib/format";

export type D03Tab = "workspace" | "sessions";

export interface ReceivableRow {
  key: string; order_id: string; order_code: string; customer_id: string; customer: string;
  owner: { display_name: string } | null; installment_label: string; due_date: string | null;
  amount: string; allocated_net: string; remaining: string; overdue: boolean; days_overdue: number | null; due_label: string;
  dispute: { code: string; amount: string; status: string; note: string } | null;
  reminder: { code: string; status_label: string } | null;
}
export interface ReceivablesData { as_of: string; summary: { receivable: string; overdue: string; overdue_order_count: number }; rows: ReceivableRow[]; total_rows: number }

interface ReceiptDetail {
  id: string; code: string; status_label: string; amount: string; txn_date: string; customer_name: string | null; notes: string | null;
  order_hint: { id: string; code: string } | null;
  source_transaction: { external_transaction_id: string; description: string | null; reference: string | null; booked_at: string | null } | null;
  balance: { captured: string; allocated: string; proposed: string; refunded: string; unallocated: string };
  ledger: { id: string; code: string; order: { id: string; code: string }; installment_label: string | null; amount: string; entry_label: string; status_label: string; reversed: boolean }[];
  evidence: { id: string; label: string; source_ref: string; trusted: boolean; trust_label: string; note: string | null }[];
  documents: { id: string; file_name?: string; name?: string; size?: number }[];
  suggestions: { order_id: string; order_code: string; customer_name: string; reason: string; receivable: string }[];
  exceptions: { id: string; code: string; title: string; status: string }[];
  actions: { can_allocate: boolean; cannot_allocate_reason: string | null };
}

const n = (v: string | null | undefined) => (v ? Number(v) : 0);
const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%` : "Chưa có");

/** Hero gradient + thanh tab giống ảnh D03. Tab "Chênh lệch & Xử lý" và "Công nợ đơn hàng" mở trang chuyên trách. */
export function D03Hero({ tab, onTab, period, controls, actions, exceptions }: { tab: D03Tab; onTab: (t: D03Tab) => void; period: string; controls: React.ReactNode; actions: React.ReactNode; exceptions: number | null }) {
  const item = (active: boolean) => `flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${active ? "bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]" : "text-white hover:bg-white/15"}`;
  return (
    <div className="relative mb-5 overflow-hidden rounded-[24px] px-5 pb-5 pt-6 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">Thanh toán <ChevronRight className="h-4 w-4" aria-hidden /> Đối soát · {period}</p>
          <h1 className="mt-1 text-[30px] font-extrabold leading-tight tracking-[-0.8px] sm:text-[36px]">Đối soát thanh toán</h1>
          <p className="mt-1 text-[16px] text-white/90">Đối chiếu giao dịch ngân hàng với công nợ đơn hàng, phát hiện chênh lệch và xử lý.</p>
        </div>
        <div className="flex flex-col items-stretch gap-3 sm:items-end">
          <div className="flex flex-wrap gap-2 [&_select]:h-11 [&_select]:rounded-xl [&_select]:border-white/60 [&_select]:bg-white [&_select]:font-semibold [&_select]:text-[#0b2a6b]">{controls}</div>
          <div className="flex flex-wrap gap-2">{actions}</div>
        </div>
      </div>
      <div role="tablist" aria-label="Mục đối soát" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        <button role="tab" type="button" aria-selected={tab === "workspace"} onClick={() => onTab("workspace")} className={item(tab === "workspace")}><Layers className="h-5 w-5" aria-hidden />Đối soát thanh toán</button>
        <Link href="/payments" className={item(false)}><Landmark className="h-5 w-5" aria-hidden />Khoản thu</Link>
        <Link href="/receivables" className={item(false)}><ShoppingCart className="h-5 w-5" aria-hidden />Công nợ đơn hàng</Link>
        <Link href="/reconciliation/exceptions" className={item(false)}><AlertTriangle className="h-5 w-5" aria-hidden />Chênh lệch & Xử lý{exceptions ? <span className="rounded-full bg-white/25 px-2 text-[12px]">{exceptions}</span> : null}</Link>
        <button role="tab" type="button" aria-selected={tab === "sessions"} onClick={() => onTab("sessions")} className={item(tab === "sessions")}><BarChart3 className="h-5 w-5" aria-hidden />Phiên & báo cáo đối soát</button>
      </div>
    </div>
  );
}

function Kpi({ tone, icon, label, value, sub, badge }: { tone: "blue" | "green" | "purple" | "orange"; icon: React.ReactNode; label: string; value: React.ReactNode; sub: React.ReactNode; badge?: React.ReactNode }) {
  const tile = { blue: "from-[#1d6bff] to-[#0aa2ff]", green: "from-[#16b364] to-[#2bd38a]", purple: "from-[#7a4cf2] to-[#a46bff]", orange: "from-[#ff8a00] to-[#ffb020]" }[tone];
  const bar = { blue: "border-t-[#1d6bff]", green: "border-t-[#16b364]", purple: "border-t-[#7a4cf2]", orange: "border-t-[#ff8a00]" }[tone];
  return (
    <div className={`flex items-center gap-4 rounded-[20px] border border-[#e3ebf7] border-t-4 ${bar} bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]`}>
      <span className={`grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-br ${tile} text-white shadow-[0_8px_18px_#0b2a6b26]`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold text-[#33415c]">{label}</p>
        <p className="flex flex-wrap items-baseline gap-2"><span className="text-[30px] font-extrabold leading-tight text-[#0b2a6b]">{value}</span>{badge}</p>
        <p className="line-clamp-2 text-[13px] leading-snug text-muted">{sub}</p>
      </div>
    </div>
  );
}

export function D03Kpis({ lines, totals, exceptions }: { lines: LineView[]; totals: { source_total: string; matched: string; unmatched: string }; exceptions: number }) {
  const bank = lines.filter((l) => l.provider_transaction_id);
  const matched = lines.filter((l) => l.status === "matched");
  const open = lines.filter((l) => l.status !== "matched");
  const ds = lines[0]?.dataset;
  return (
    <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Kpi tone="blue" icon={<Layers className="h-7 w-7" />} label="Giao dịch cần đối soát" value={lines.length} badge={<DatasetBadge dataset={ds} />} sub={<>{bank.length} giao dịch ngân hàng · <Money value={totals.source_total} /></>} />
      <Kpi tone="green" icon={<CheckCircle2 className="h-7 w-7" />} label="Đã khớp" value={matched.length} sub={<>{pct(n(totals.matched), n(totals.source_total))} số tiền · <Money value={totals.matched} /></>} />
      <Kpi tone="purple" icon={<ArrowLeftRight className="h-7 w-7" />} label="Chưa khớp" value={open.length} sub={<>Tiền vào chưa khớp <Money value={totals.unmatched} /></>} />
      <Kpi tone="orange" icon={<Clock3 className="h-7 w-7" />} label="Ngoại lệ đang mở" value={exceptions} sub="Chưa rõ khách, trùng, thiếu payout, chờ nguồn" />
    </div>
  );
}

function Panel({ icon, title, subtitle, actions, children }: { icon: React.ReactNode; title: string; subtitle: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-[22px] border border-[#e3ebf7] bg-white p-5 shadow-[0_8px_24px_#0b2a6b0f]">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 text-[#0755ec]">{icon}</span>
          <div className="min-w-0"><h2 className="text-[19px] font-bold text-[#0b2a6b]">{title}</h2><p className="text-[13.5px] text-muted">{subtitle}</p></div>
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

const STATUS_FILTERS = [{ v: "", l: "Tất cả trạng thái" }, { v: "matched", l: "Đã khớp" }, { v: "open", l: "Chưa khớp" }];

export function BankTable({ lines, selected, onSelect }: { lines: LineView[]; selected: number | null; onSelect: (i: number) => void }) {
  const [f, setF] = React.useState("");
  const rows = lines.map((l, i) => ({ l, i })).filter(({ l }) => !f || (f === "matched" ? l.status === "matched" : l.status !== "matched"));
  return (
    <Panel icon={<Landmark className="h-6 w-6" />} title="Giao dịch ngân hàng" subtitle="Tiền vào theo sao kê, webhook và thông báo của khách trong kỳ."
      actions={<select aria-label="Lọc trạng thái giao dịch" value={f} onChange={(e) => setF(e.target.value)} className="h-10 rounded-xl border border-[#d6e2f5] bg-white px-3 text-[14px] font-semibold text-[#33415c]">{STATUS_FILTERS.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}</select>}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-[14px]">
          <caption className="sr-only">Giao dịch ngân hàng cần đối soát</caption>
          <thead><tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c]"><th className="rounded-l-xl px-3 py-2.5 font-semibold">Ngày giao dịch</th><th className="px-3 py-2.5 font-semibold">Nội dung giao dịch</th><th className="px-3 py-2.5 text-right font-semibold">Số tiền</th><th className="rounded-r-xl px-3 py-2.5 font-semibold">Trạng thái</th></tr></thead>
          <tbody>
            {rows.map(({ l, i }) => {
              const on = selected === i;
              const date = l.detail?.txn_date ? dmy(String(l.detail.txn_date)) : "Chưa có";
              const desc = l.detail?.description ? String(l.detail.description) : l.label;
              return (
                <tr key={`${l.label}-${i}`} onClick={() => onSelect(i)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(i); } }} tabIndex={0} aria-selected={on}
                  className={`cursor-pointer border-b border-[#eef2f8] outline-none last:border-0 hover:bg-[#f7faff] focus-visible:bg-[#eef4ff] ${on ? "bg-[#eef4ff] shadow-[inset_0_0_0_2px_#2f6bff]" : ""}`}>
                  <td className="whitespace-nowrap px-3 py-3 text-[#33415c]">{date}</td>
                  <td className="px-3 py-3"><span className="block font-semibold text-[#0b2a6b]">{desc}</span><span className="block text-[12.5px] text-muted">{l.label}</span></td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-bold text-[#0b2a6b]"><Money value={l.amount} /></td>
                  <td className="px-3 py-3"><Chip tone={l.status_tone}>{l.status_label}</Chip></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length ? <p className="py-6 text-center text-[15px] text-muted">Không có giao dịch ở trạng thái này.</p> : null}
      </div>
      <p className="mt-3 text-[13px] text-muted">Hiển thị {rows.length} trên {lines.length} giao dịch trong kỳ.</p>
    </Panel>
  );
}

function arStatus(r: ReceivableRow): { tone: string; label: string } {
  if (r.dispute) return { tone: "warning", label: "Đang tranh chấp" };
  if (r.overdue) return { tone: "danger", label: r.due_label };
  if (n(r.allocated_net) > 0) return { tone: "info", label: "Thu một phần" };
  return { tone: "neutral", label: r.due_label };
}

export function ArTable({ state, selected, onSelect, linked }: { state: { data: ReceivablesData | null; error: { message: string } | null; loading: boolean }; selected: string | null; onSelect: (key: string) => void; linked: Set<string> }) {
  const [f, setF] = React.useState("");
  const all = state.data?.rows ?? [];
  const rows = all.filter((r) => !f || (f === "overdue" ? r.overdue : f === "dispute" ? Boolean(r.dispute) : !r.overdue));
  return (
    <Panel icon={<ShoppingCart className="h-6 w-6" />} title="Công nợ đơn hàng" subtitle={state.data ? `Các đợt thu còn phải thu tại ngày chốt ${dmy(state.data.as_of)}.` : "Các đợt thu còn phải thu."}
      actions={<select aria-label="Lọc trạng thái công nợ" value={f} onChange={(e) => setF(e.target.value)} className="h-10 rounded-xl border border-[#d6e2f5] bg-white px-3 text-[14px] font-semibold text-[#33415c]"><option value="">Tất cả trạng thái</option><option value="overdue">Quá hạn</option><option value="due">Chưa đến hạn</option><option value="dispute">Đang tranh chấp</option></select>}>
      {state.error ? <p className="rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được công nợ: {state.error.message}</p> : state.loading && !state.data ? <div className="h-40 animate-pulse rounded-xl bg-[#f2f6fd]" /> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-[14px]">
            <caption className="sr-only">Công nợ đơn hàng chờ đối soát</caption>
            <thead><tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c]"><th className="rounded-l-xl px-3 py-2.5 font-semibold">Đơn hàng</th><th className="px-3 py-2.5 font-semibold">Khách hàng</th><th className="px-3 py-2.5 text-right font-semibold">Còn phải thu</th><th className="rounded-r-xl px-3 py-2.5 font-semibold">Trạng thái</th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const on = selected === r.key, hint = linked.has(r.order_id), s = arStatus(r);
                return (
                  <tr key={r.key} onClick={() => onSelect(r.key)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(r.key); } }} tabIndex={0} aria-selected={on}
                    className={`cursor-pointer border-b border-[#eef2f8] outline-none last:border-0 hover:bg-[#f7faff] focus-visible:bg-[#eef4ff] ${on ? "bg-[#eef4ff] shadow-[inset_0_0_0_2px_#2f6bff]" : hint ? "bg-[#f3f0ff]" : ""}`}>
                    <td className="px-3 py-3"><span className="block font-bold text-[#0755ec]">{r.order_code}</span><span className="block text-[12.5px] text-muted">{r.installment_label}{r.due_date ? ` · hạn ${dmy(r.due_date)}` : ""}</span></td>
                    <td className="px-3 py-3 text-[#0b2a6b]">{r.customer}{hint ? <span className="block text-[12px] font-semibold text-[#6a3fe0]">↔ giao dịch đang chọn</span> : null}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-bold text-[#0b2a6b]"><Money value={r.remaining} /><span className="block text-[12px] font-normal text-muted">trên <Money value={r.amount} /></span></td>
                    <td className="px-3 py-3"><Chip tone={s.tone}>{s.label}</Chip></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!rows.length ? <p className="py-6 text-center text-[15px] text-muted">Không có đợt thu ở trạng thái này.</p> : null}
        </div>
      )}
      {state.data ? <p className="mt-3 text-[13px] text-muted">Hiển thị {rows.length} trên {state.data.total_rows} đợt · tổng còn phải thu <Money value={state.data.summary.receivable} />, quá hạn <Money value={state.data.summary.overdue} />.</p> : null}
    </Panel>
  );
}

const btnPrimary = "inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-5 text-[16px] font-bold text-white shadow-[0_10px_22px_#0755ec40] hover:brightness-110";
const btnGhost = "inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl border-[1.5px] border-[#bcd0f5] bg-white px-5 text-[16px] font-bold text-[#0755ec] hover:bg-[#f3f7ff]";

function DetailShell({ children, dataset }: { children: React.ReactNode; dataset?: string }) {
  return (
    <section className="overflow-hidden rounded-[22px] border border-[#dfe8f7] bg-white shadow-[0_12px_30px_#0b2a6b14] lg:sticky lg:top-4">
      <header className="flex items-center justify-between gap-3 px-5 py-4 text-white" style={{ background: "linear-gradient(115deg, #0b2fb0, #0667ee 70%, #05a8dc)" }}>
        <div className="flex items-center gap-3"><Link2 className="h-7 w-7" aria-hidden /><div><h2 className="text-[21px] font-extrabold">Chi tiết đối soát</h2><p className="text-[13.5px] text-white/85">Giao dịch ngân hàng ↔ Công nợ đơn hàng</p></div></div>
        {dataset ? <span className="[&>*]:!border-transparent [&>*]:!bg-white/20 [&>*]:!text-white"><DatasetBadge dataset={dataset} /></span> : null}
      </header>
      <div className="space-y-3 p-4">{children}</div>
    </section>
  );
}

function Pair({ left, right }: { left: React.ReactNode; right: React.ReactNode }) {
  return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{left}{right}</div>;
}
function Box({ icon, title, value, sub }: { icon: React.ReactNode; title: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl border border-[#e3ebf7] p-3.5">
      <span className="mt-0.5 text-[#0755ec]">{icon}</span>
      <div className="min-w-0"><p className="text-[12.5px] font-semibold text-[#33415c]">{title}</p><p className="text-[20px] font-extrabold leading-tight text-[#0b2a6b]">{value}</p>{sub ? <div className="mt-0.5 text-[12.5px] text-muted">{sub}</div> : null}</div>
    </div>
  );
}
function Diff({ amount, ok, okText, badText }: { amount: number; ok: boolean; okText: string; badText: string }) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-3 ${ok ? "bg-[#e8f8ef] text-[#0f7a45]" : "bg-[#ffecec] text-[#c0262d]"}`}>
      <span className="flex items-center gap-2 text-[16px] font-bold">{ok ? <CheckCircle2 className="h-5 w-5" aria-hidden /> : <AlertTriangle className="h-5 w-5" aria-hidden />}{ok ? okText : badText}</span>
      <span className="text-[22px] font-extrabold">{ok ? "0 đ" : money(String(amount))}</span>
    </div>
  );
}

/** Khung phải khi chọn một giao dịch: đọc /payments/:receipt_id để có số phân bổ, bằng chứng, gợi ý và ngoại lệ thật. */
export function TxnDetail({ line, onApprove, canApprove }: { line: LineView; onApprove: () => void; canApprove: boolean }) {
  const r = useApi<ReceiptDetail>(line.receipt_id && line.provider_transaction_id ? `/payments/${line.receipt_id}` : null);
  const d = r.data;
  const notice = !line.provider_transaction_id;
  const captured = n(d?.balance.captured ?? line.amount), allocated = n(d?.balance.allocated), un = n(d?.balance.unallocated);
  const ok = line.status === "matched";
  const orders = Array.from(new Map((d?.ledger ?? []).filter((x) => !x.reversed).map((x) => [x.order.id, x.order])).values());
  return (
    <DetailShell dataset={line.dataset}>
      <Pair
        left={<Box icon={<Landmark className="h-6 w-6" />} title={notice ? "Thông báo của khách" : "Giao dịch ngân hàng"} value={<Money value={line.amount} />} sub={notice ? "Chưa có giao dịch ngân hàng tương ứng" : `${String(line.detail?.external_id ?? "")} · ${line.detail?.txn_date ? dmy(String(line.detail.txn_date)) : ""}`} />}
        right={<Box icon={<ShoppingCart className="h-6 w-6" />} title="Đã phân bổ vào công nợ" value={d ? <Money value={d.balance.allocated} /> : notice ? "Chưa có" : "…"} sub={orders.length ? orders.map((o, i) => <React.Fragment key={o.id}>{i ? ", " : ""}<Link href={`/orders/${o.id}`} className="font-semibold text-[#0755ec] hover:underline">{o.code}</Link></React.Fragment>) : d?.customer_name ?? line.detail?.notice?.customer_name ?? "Chưa xác định khách/đơn"} />}
      />
      {notice ? (
        <Diff amount={n(line.amount)} ok={false} okText="" badText="Chưa thấy tiền vào" />
      ) : d ? (
        <Diff amount={un} ok={un === 0 && allocated === captured} okText="Không chênh lệch · đã phân bổ đủ" badText="Chưa phân bổ" />
      ) : r.error ? <p className="rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được khoản thu: {r.error.message}</p> : <div className="h-14 animate-pulse rounded-2xl bg-[#f2f6fd]" />}

      <div className={`rounded-2xl px-4 py-3 ${ok ? "bg-[#ecfaf2] text-[#0f7a45]" : "bg-[#fff6e8] text-[#8a4b00]"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-[16px] font-bold"><Target className="h-5 w-5" aria-hidden />Cách khớp</p>
          <span className="text-[14px] font-semibold">{line.match_rule ? RULE_LABEL[line.match_rule] ?? line.match_rule : "Chưa có quy tắc khớp"}</span>
        </div>
        {line.note ? <p className="mt-1 text-[13.5px] opacity-90">{line.note}</p> : null}
        {d?.suggestions.length ? (
          <ul className="mt-2 space-y-1">{d.suggestions.map((s) => <li key={s.order_id} className="text-[13.5px] opacity-90">Gợi ý: <Link href={`/orders/${s.order_id}`} className="font-semibold text-[#0755ec] hover:underline">{s.order_code}</Link> · {s.customer_name} · {s.reason}</li>)}</ul>
        ) : null}
      </div>

      {d && d.ledger.length ? (
        <div className="rounded-2xl border border-[#e3ebf7] px-4 py-3">
          <p className="mb-1.5 text-[14px] font-bold text-[#0b2a6b]">Bút toán phân bổ</p>
          <ul className="divide-y divide-[#eef2f8]">{d.ledger.map((x) => <li key={x.id} className="flex items-center justify-between gap-2 py-1.5 text-[13.5px]"><span><span className="font-semibold text-[#0b2a6b]">{x.code}</span> · {x.order.code}{x.installment_label ? ` · ${x.installment_label}` : ""} · {x.entry_label}{x.reversed ? " (đã đảo)" : ""}</span><Money value={x.amount} className="font-semibold text-[#0b2a6b]" /></li>)}</ul>
        </div>
      ) : null}

      <div className="rounded-2xl bg-[#f5f8fe] px-4 py-3">
        <p className="mb-2 flex items-center gap-2 text-[16px] font-bold text-[#0b2a6b]"><Paperclip className="h-5 w-5 text-[#0755ec]" aria-hidden />Bằng chứng & tài liệu</p>
        {d ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {d.evidence.map((e) => (
              <div key={e.id} className="flex items-start gap-2.5 rounded-xl border border-[#e3ebf7] bg-white p-3">
                <FileText className="mt-0.5 h-5 w-5 shrink-0 text-[#33415c]" aria-hidden />
                <div className="min-w-0 flex-1"><p className="text-[13.5px] font-semibold text-[#0b2a6b]">{e.label}</p><p className="text-[12px] text-muted">{e.source_ref}{e.note ? ` · ${e.note}` : ""}</p></div>
                {e.trusted ? <CheckCircle2 className="h-5 w-5 shrink-0 text-[#16b364]" aria-label={e.trust_label} /> : <Info className="h-5 w-5 shrink-0 text-[#b86b08]" aria-label={e.trust_label} />}
              </div>
            ))}
            {d.documents.map((doc) => <div key={doc.id} className="flex items-center gap-2.5 rounded-xl border border-[#e3ebf7] bg-white p-3 text-[13.5px] font-semibold text-[#0b2a6b]"><FileText className="h-5 w-5 text-[#33415c]" aria-hidden />{doc.file_name ?? doc.name ?? "Tài liệu"}</div>)}
            <Link href={`/payments/${line.receipt_id}`} className="flex min-h-[58px] items-center justify-center gap-2 rounded-xl border-[1.5px] border-dashed border-[#8fb0ef] bg-white text-[13.5px] font-semibold text-[#0755ec] hover:bg-[#f3f7ff]">+ Thêm bằng chứng ở khoản thu</Link>
          </div>
        ) : <p className="text-[13.5px] text-muted">{notice ? "Ảnh chuyển khoản của khách không phải xác nhận tiền vào. Cần dòng sao kê hoặc webhook ngân hàng." : "Đang tải…"}</p>}
      </div>

      {d?.exceptions.length ? (
        <div className="rounded-2xl bg-[#fff4e5] px-4 py-3 text-[13.5px] text-[#8a4b00]">
          {d.exceptions.map((x) => <p key={x.id} className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" aria-hidden /><span className="font-semibold">{x.code}</span> {x.title}</p>)}
        </div>
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row">
        {d && d.actions.can_allocate ? <Link href={`/payments/${line.receipt_id}/allocate`} className={btnPrimary}><Split className="h-5 w-5" aria-hidden />Phân bổ vào đơn</Link>
          : line.receipt_id && !notice ? <Link href={`/payments/${line.receipt_id}`} className={btnPrimary}><FileText className="h-5 w-5" aria-hidden />Mở khoản thu</Link>
          : <Link href="/reconciliation/exceptions" className={btnPrimary}><AlertTriangle className="h-5 w-5" aria-hidden />Xử lý ngoại lệ</Link>}
        <button type="button" onClick={onApprove} disabled={!canApprove} title={canApprove ? undefined : "Không có phiên đối soát chờ bạn duyệt hoặc gửi duyệt"} className={`${btnGhost} disabled:cursor-not-allowed disabled:opacity-50`}><ClipboardCheck className="h-5 w-5" aria-hidden />Duyệt khớp giao dịch</button>
      </div>
      <p className="flex items-start gap-2 rounded-2xl bg-[#f1edff] px-4 py-3 text-[13px] text-[#4a2fa8]"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Duyệt khớp không tự chuyển tiền. Phân bổ và đảo bút toán đều qua khoản thu, có nhật ký; người duyệt khác người lập.</p>
    </DetailShell>
  );
}

/** Khung phải khi chọn một đợt công nợ. */
export function ArDetail({ row }: { row: ReceivableRow }) {
  const rem = n(row.remaining), s = arStatus(row);
  return (
    <DetailShell>
      <Pair
        left={<Box icon={<ShoppingCart className="h-6 w-6" />} title={`${row.order_code} · ${row.installment_label}`} value={<Money value={row.amount} />} sub={<>{row.customer}{row.owner ? ` · ${row.owner.display_name}` : ""}</>} />}
        right={<Box icon={<Landmark className="h-6 w-6" />} title="Đã thu và phân bổ" value={<Money value={row.allocated_net} />} sub={row.due_date ? `Hạn ${dmy(row.due_date)}` : "Chưa xác định hạn"} />}
      />
      <Diff amount={rem} ok={rem === 0} okText="Đã thu đủ" badText="Còn phải thu" />
      <div className="rounded-2xl bg-[#f5f8fe] px-4 py-3 text-[14px] text-[#33415c]">
        <p className="flex items-center justify-between gap-2"><span>Trạng thái</span><Chip tone={s.tone}>{s.label}</Chip></p>
        {row.dispute ? <p className="mt-2">Tranh chấp <span className="font-semibold">{row.dispute.code}</span> · <Money value={row.dispute.amount} /> · {row.dispute.note}</p> : null}
        {row.reminder ? <p className="mt-2">Nhắc thu <span className="font-semibold">{row.reminder.code}</span> · {row.reminder.status_label}</p> : <p className="mt-2">Chưa có nhắc thu cho đợt này.</p>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Link href={`/orders/${row.order_id}`} className={btnPrimary}><FileText className="h-5 w-5" aria-hidden />Mở đơn {row.order_code}</Link>
        <Link href="/receivables/reminders" className={btnGhost}><Clock3 className="h-5 w-5" aria-hidden />Nhắc thu</Link>
      </div>
      <p className="flex items-start gap-2 rounded-2xl bg-[#f1edff] px-4 py-3 text-[13px] text-[#4a2fa8]"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Tiền chưa phân bổ không tự giảm nợ đơn. Muốn trừ nợ, chọn giao dịch ở bảng trên rồi phân bổ từ khoản thu.</p>
    </DetailShell>
  );
}

export function EmptyDetail() {
  return <DetailShell><p className="py-10 text-center text-[15px] text-muted">Chọn một giao dịch hoặc một đợt công nợ để xem chi tiết đối soát.</p></DetailShell>;
}

