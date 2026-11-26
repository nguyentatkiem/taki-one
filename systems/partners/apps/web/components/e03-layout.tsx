"use client";
/**
 * E03 Hoa hồng & Đối soát (bố cục TAKI ONE): hero + tab, 4 KPI, sổ hoa hồng chọn được dòng, khung "Chi tiết tính hoa hồng",
 * bảng xếp hạng đối tác và khung đối soát theo kỳ. Số liệu lấy từ /dashboard, /commission-ledger, /orders/:id/calculation,
 * /reports/ranking, /periods. Không có % tăng trưởng giả: API không trả so sánh kỳ trước.
 */
import * as React from "react";
import Link from "next/link";
import { BadgePercent, BarChart3, CheckCircle2, ChevronRight, Clock3, Coins, FileText, Hourglass, Info, Layers, ShieldCheck, Trophy, Users, Wallet, PlayCircle, History, CalendarDays } from "lucide-react";
import { Money } from "@/components/common";
import { EntryAmount, EntryType, bucketLabel, periodLabel, type Entry } from "@/components/g4-ui";
import { useApi } from "@/lib/api";

export type LedgerItem = Entry & { partner_code: string; partner_name: string; order_id: string | null; policy: string | null; program_code: string | null };

export interface DashboardData {
  as_of: string;
  period: { label: string; open_period: string | null };
  money_visible: boolean;
  commission: { net_minor: string; gross_earned_minor: string; reversed_minor: string; recovered_minor: string; holding_minor: string; available_minor: string; reserved_minor: string; paid_minor: string; recoverable_minor: string; holding_orders: string[]; identity_ok: boolean };
  unified?: { partners_active: number; orders_total: number };
}
export interface RankingData {
  period: { code: string; label: string };
  criteria: { metric_label: string; definition: string };
  items: { rank: number; partner: { code: string; name: string | null; name_hidden: boolean }; metric_value_minor: string; orders_with_earn: number; note: string }[];
  not_ranked: { code: string; reason: string }[];
  small_cohort: boolean;
}
export interface PeriodRow { code: string; state: string; cut_off: string; entries: number; earners: number; earn_minor: string; reverse_minor: string; recover_minor: string; net_minor: string; late_entries: number; statements: Record<string, number>; open_exceptions: number }
interface Calc {
  order_id: string; line_id: string; product_name: string; customer_code: string; order_status: string;
  partner: { code: string; name: string };
  policy: { code: string; version: number; title: string; demo_only: boolean; program_name: string; rate_bps: number } | null;
  attribution: { state: string; rule: string | null; reason: string | null } | null;
  eligible_minor: string; collected_minor: string; collected_capped_minor: string; refunded_minor: string; basis_minor: string;
  rate_bps: number | null; target_minor: string; recorded_minor: string; outstanding_delta_minor: string;
  state: { key: string; label: string; tone: string };
  maturity: { matured: boolean; reason: string | null; note: string | null } | null;
  blocking: { reason?: string } | string | null;
  formula: string;
  sources: { code: string; label: string }[];
}

type AnyState<T> = { data: T | null; error: { message: string; status?: number } | null; loading: boolean };

const card = "rounded-[22px] border border-[#e3ebf7] bg-white p-5 shadow-[0_8px_24px_#0b2a6b0f]";
const pctOf = (bps: number | null | undefined) => (bps === null || bps === undefined ? "Chưa có" : `${(bps / 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}%`);

export function E03Hero({ period, controls, actions }: { period: string; controls: React.ReactNode; actions: React.ReactNode }) {
  const item = (active: boolean) => `flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${active ? "bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]" : "text-white hover:bg-white/15"}`;
  return (
    <div className="relative mb-5 overflow-hidden rounded-[24px] px-5 pb-5 pt-6 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">Đối tác &amp; Affiliate <ChevronRight className="h-4 w-4" aria-hidden /> {period}</p>
          <h1 className="mt-1 text-[30px] font-extrabold leading-tight tracking-[-0.8px] sm:text-[36px]">Hoa hồng &amp; Đối soát</h1>
          <p className="mt-1 text-[16px] text-white/90">Sổ hoa hồng bất biến của đối tác, đối soát theo kỳ và chạy release đến hạn.</p>
        </div>
        <div className="flex flex-col items-stretch gap-3 sm:items-end">
          <div className="flex flex-wrap gap-2 [&_select]:h-11 [&_select]:rounded-xl [&_select]:border-white/60 [&_select]:bg-white [&_select]:font-semibold [&_select]:text-[#0b2a6b]">{controls}</div>
          <div className="flex flex-wrap gap-2">{actions}</div>
        </div>
      </div>
      <nav aria-label="Mục hoa hồng" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        <span aria-current="page" className={item(true)}><Layers className="h-5 w-5" aria-hidden />Hoa hồng &amp; Đối soát</span>
        <Link href="/partners" className={item(false)}><Users className="h-5 w-5" aria-hidden />Đối tác</Link>
        <Link href="/policies" className={item(false)}><BadgePercent className="h-5 w-5" aria-hidden />Chính sách hoa hồng</Link>
        <Link href="/payouts" className={item(false)}><Wallet className="h-5 w-5" aria-hidden />Chi trả</Link>
        <Link href="/ranking" className={item(false)}><BarChart3 className="h-5 w-5" aria-hidden />Báo cáo &amp; Xếp hạng</Link>
      </nav>
    </div>
  );
}

export const heroGhost = "inline-flex h-11 items-center gap-2 rounded-xl border border-white/50 bg-white/15 px-4 text-[15px] font-semibold text-white backdrop-blur hover:bg-white/25 disabled:cursor-not-allowed disabled:opacity-60";
export const heroPrimary = "inline-flex h-11 items-center gap-2 rounded-xl bg-white px-4 text-[15px] font-bold text-[#0755ec] shadow-[0_8px_22px_#00205522] disabled:cursor-not-allowed disabled:opacity-60";
export const HeroIcons = { ShieldCheck, PlayCircle, History };

function Kpi({ tone, icon, label, value, sub }: { tone: "blue" | "green" | "purple" | "cyan"; icon: React.ReactNode; label: string; value: React.ReactNode; sub: React.ReactNode }) {
  const tile = { blue: "from-[#1d6bff] to-[#0aa2ff]", green: "from-[#16b364] to-[#2bd38a]", purple: "from-[#7a4cf2] to-[#a46bff]", cyan: "from-[#06b6d4] to-[#22d3ee]" }[tone];
  const bar = { blue: "border-t-[#1d6bff]", green: "border-t-[#16b364]", purple: "border-t-[#7a4cf2]", cyan: "border-t-[#06b6d4]" }[tone];
  return (
    <div className={`flex items-center gap-4 rounded-[20px] border border-[#e3ebf7] border-t-4 ${bar} bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]`}>
      <span className={`grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-br ${tile} text-white shadow-[0_8px_18px_#0b2a6b26]`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold text-[#33415c]">{label}</p>
        <p className="text-[26px] font-extrabold leading-tight text-[#0b2a6b]">{value}</p>
        <p className="line-clamp-2 text-[13px] leading-snug text-muted">{sub}</p>
      </div>
    </div>
  );
}

export function E03Kpis({ state }: { state: AnyState<DashboardData> }) {
  const d = state.data;
  if (state.error) return <p className="mb-5 rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được tổng hợp hoa hồng: {state.error.message}</p>;
  if (!d) return <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="h-[104px] animate-pulse rounded-[20px] bg-[#eef3fb]" />)}</div>;
  if (!d.money_visible) return <p className="mb-5 rounded-xl bg-[#f2f6fd] px-4 py-3 text-[14px] text-muted">Bạn không có quyền xem số tiền hoa hồng tổng hợp.</p>;
  const c = d.commission;
  return (
    <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Kpi tone="blue" icon={<Coins className="h-7 w-7" />} label="Hoa hồng ròng (lũy kế)" value={<Money minor={c.net_minor} />} sub={<>Earn <Money minor={c.gross_earned_minor} /> · đảo <Money minor={c.reversed_minor} /></>} />
      <Kpi tone="green" icon={<Hourglass className="h-7 w-7" />} label="Đang giữ (chờ đủ điều kiện)" value={<Money minor={c.holding_minor} />} sub={c.holding_orders.length ? `Đơn ${c.holding_orders.join(", ")}` : "Không có đơn đang giữ"} />
      <Kpi tone="purple" icon={<CheckCircle2 className="h-7 w-7" />} label="Khả dụng để chi" value={<Money minor={c.available_minor} />} sub={<>Đã giữ cho lệnh chi <Money minor={c.reserved_minor} /></>} />
      <Kpi tone="cyan" icon={<Wallet className="h-7 w-7" />} label="Đã chi trả" value={<Money minor={c.paid_minor} />} sub={<>Phải thu hồi <Money minor={c.recoverable_minor} />{c.identity_ok ? " · sổ khớp số dư" : " · sổ lệch số dư"}</>} />
    </div>
  );
}

export function Panel({ icon, title, subtitle, actions, children }: { icon: React.ReactNode; title: string; subtitle: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={card}>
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

export function LedgerTable({ items, selected, onSelect, footer }: { items: LedgerItem[]; selected: string | null; onSelect: (id: string) => void; footer: React.ReactNode }) {
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-[14px]">
          <caption className="sr-only">Bút toán sổ hoa hồng trong phạm vi được cấp</caption>
          <thead><tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c]"><th className="rounded-l-xl px-3 py-2.5 font-semibold">Bút toán</th><th className="px-3 py-2.5 font-semibold">Đối tác</th><th className="px-3 py-2.5 font-semibold">Đơn · nguồn</th><th className="px-3 py-2.5 font-semibold">Loại</th><th className="px-3 py-2.5 text-right font-semibold">Số tiền</th><th className="rounded-r-xl px-3 py-2.5 font-semibold">Kỳ</th></tr></thead>
          <tbody>
            {items.map((e) => {
              const on = selected === e.id;
              return (
                <tr key={e.id} onClick={() => onSelect(e.id)} onKeyDown={(k) => { if (k.key === "Enter" || k.key === " ") { k.preventDefault(); onSelect(e.id); } }} tabIndex={0} aria-selected={on}
                  className={`cursor-pointer border-b border-[#eef2f8] outline-none last:border-0 hover:bg-[#f7faff] focus-visible:bg-[#eef4ff] ${on ? "bg-[#eef4ff] shadow-[inset_0_0_0_2px_#2f6bff]" : ""}`}>
                  <td className="whitespace-nowrap px-3 py-3 font-bold text-[#0755ec]">{e.code}</td>
                  <td className="px-3 py-3"><span className="block font-semibold text-[#0b2a6b]">{e.partner_name}</span><span className="block text-[12.5px] text-muted">{e.partner_code}{e.program_code ? ` · ${e.program_code}` : ""}</span></td>
                  <td className="px-3 py-3 text-[#33415c]">{e.order_id ?? "Không gắn đơn"}<span className="block text-[12.5px] text-muted">{e.source_ref ?? "Hệ thống"}</span></td>
                  <td className="px-3 py-3"><TypeChip e={e} /></td>
                  <td className="whitespace-nowrap px-3 py-3 text-right font-bold"><EntryAmount e={e} /></td>
                  <td className="whitespace-nowrap px-3 py-3 text-[#33415c]">{periodLabel(e.period_code)}{e.period_of_origin ? <span className="block text-[12px] text-warning">Kỳ gốc {periodLabel(e.period_of_origin)}</span> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!items.length ? <p className="py-6 text-center text-[15px] text-muted">Không có bút toán trong phạm vi lọc. Đổi kỳ, loại hoặc đối tác để xem thêm.</p> : null}
      </div>
      {footer}
    </>
  );
}

function TypeChip({ e }: { e: LedgerItem }) {
  const tone = e.type === "Earn" ? "bg-[#e8f8ef] text-[#0f7a45]" : e.type === "Reverse" || e.type === "Recover" ? "bg-[#ffecec] text-[#c0262d]" : e.type === "Settle" ? "bg-[#eef4ff] text-[#0755ec]" : "bg-[#f3f0ff] text-[#5b3fd0]";
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[12.5px] font-semibold ${tone}`}><EntryType e={e} /></span>;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 border-b border-[#eef2f8] py-2.5 text-[14px] last:border-0"><dt className="text-muted">{label}</dt><dd className="min-w-0 font-semibold text-[#0b2a6b]">{children}</dd></div>;
}

function DetailShell({ children }: { children: React.ReactNode }) {
  return (
    <section className={`${card} lg:sticky lg:top-4`}>
      <header className="mb-3 flex items-start gap-3">
        <Layers className="mt-0.5 h-7 w-7 text-[#0755ec]" aria-hidden />
        <div><h2 className="text-[21px] font-extrabold text-[#0b2a6b]">Chi tiết tính hoa hồng</h2><p className="text-[13.5px] text-muted">Thông tin tính toán của bút toán đang chọn.</p></div>
      </header>
      {children}
    </section>
  );
}

/** Khung phải: đọc /orders/:id/calculation để có giá trị đủ điều kiện, tiền thu, cơ sở, tỷ lệ, công thức và trạng thái thật. */
export function EntryDetail({ entry }: { entry: LedgerItem | null }) {
  const calc = useApi<Calc>(entry?.order_id ? `/orders/${encodeURIComponent(entry.order_id)}/calculation${entry.order_line_id ? `?line=${encodeURIComponent(entry.order_line_id)}` : ""}` : null);
  if (!entry) return <DetailShell><p className="py-10 text-center text-[15px] text-muted">Chọn một bút toán ở sổ để xem cách tính.</p></DetailShell>;
  const c = calc.data;
  const rate = c?.rate_bps ?? c?.policy?.rate_bps ?? null;
  const blocking = typeof c?.blocking === "string" ? c.blocking : c?.blocking?.reason ?? null;
  return (
    <DetailShell>
      <dl className="rounded-2xl border border-[#e3ebf7] px-4">
        <Row label="Bút toán"><span className="text-[#0755ec]">{entry.code}</span> · <EntryType e={entry} /></Row>
        <Row label="Đối tác">{entry.partner_name} <span className="font-normal text-muted">({entry.partner_code})</span></Row>
        <Row label="Số tiền"><EntryAmount e={entry} /></Row>
        {entry.from_bucket || entry.to_bucket ? <Row label="Chuyển ngăn">{[bucketLabel(entry.from_bucket), bucketLabel(entry.to_bucket)].filter(Boolean).join(" → ")}</Row> : null}
        <Row label="Quy tắc tính">{entry.policy ?? "Không áp dụng"}{c?.policy?.demo_only ? <span className="ml-2 rounded-full bg-[#fff4e5] px-2 py-0.5 text-[12px] text-[#8a4b00]">Ví dụ, chưa ban hành</span> : null}</Row>
        {entry.reason ? <Row label="Lý do">{entry.reason}</Row> : null}
        {c ? (
          <>
            <Row label="Đơn hàng"><Link href={`/orders/${c.order_id}/calculation`} className="text-[#0755ec] hover:underline">{c.order_id}</Link> · {c.product_name}</Row>
            <Row label="Giá trị đủ ĐK"><Money minor={c.eligible_minor} /></Row>
            <Row label="Đã thu / hoàn"><Money minor={c.collected_capped_minor} /> / <Money minor={c.refunded_minor} /></Row>
            <Row label="Công thức"><span className="rounded-lg bg-[#f2f6fd] px-2 py-1 tabular-nums"><Money minor={c.basis_minor} /> × {pctOf(rate)} = <Money minor={c.target_minor} /></span></Row>
            <Row label="Đã ghi sổ"><Money minor={c.recorded_minor} />{c.outstanding_delta_minor !== "0" ? <span className="ml-1 text-warning">(còn lệch <Money minor={c.outstanding_delta_minor} />)</span> : null}</Row>
            <Row label="Gán nguồn">{c.attribution ? `${c.attribution.state === "locked" ? "Đã khoá" : c.attribution.state}${c.attribution.rule ? ` · ${c.attribution.rule}` : ""}` : "Chưa có"}</Row>
          </>
        ) : entry.order_id && calc.error ? <Row label="Đơn hàng">Không đọc được cách tính: {calc.error.message}</Row> : entry.order_id ? <Row label="Đơn hàng">Đang tải…</Row> : null}
      </dl>
      {c ? (
        <div className={`mt-3 rounded-2xl px-4 py-3 text-[14px] ${c.state.key === "holding" ? "bg-[#fff6e8] text-[#8a4b00]" : c.state.key === "blocked" ? "bg-[#ffecec] text-[#c0262d]" : "bg-[#ecfaf2] text-[#0f7a45]"}`}>
          <p className="flex items-center gap-2 font-bold"><Clock3 className="h-4 w-4" aria-hidden />Trạng thái: {c.state.label}</p>
          {blocking ? <p className="mt-1">{blocking}</p> : null}
          {c.maturity?.reason ? <p className="mt-1">{c.maturity.reason}</p> : null}
          {c.maturity?.note ? <p className="mt-1 opacity-90">{c.maturity.note}</p> : null}
        </div>
      ) : null}
      {c ? <p className="mt-3 flex items-start gap-2 text-[12.5px] text-muted"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{c.formula}</p> : null}
      {entry.order_id ? <Link href={`/orders/${entry.order_id}/calculation`} className="mt-4 inline-flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] text-[16px] font-bold text-white shadow-[0_10px_22px_#0755ec40] hover:brightness-110"><FileText className="h-5 w-5" aria-hidden />Mở bảng tính đầy đủ</Link> : null}
    </DetailShell>
  );
}

export function RankingPanel({ state }: { state: AnyState<RankingData> }) {
  const d = state.data;
  return (
    <Panel icon={<Trophy className="h-6 w-6" />} title="Bảng xếp hạng đối tác" subtitle={d ? `${d.period.label} · theo ${d.criteria.metric_label.toLowerCase()}` : "Theo cơ sở thu ròng trong kỳ"} actions={<Link href="/ranking" className="text-[14px] font-semibold text-[#0755ec] hover:underline">Xem đầy đủ</Link>}>
      {state.error ? <p className="text-[14px] text-muted">{state.error.status === 403 ? "Bạn không có quyền xem xếp hạng." : `Không đọc được xếp hạng: ${state.error.message}`}</p> : !d ? <div className="h-40 animate-pulse rounded-xl bg-[#f2f6fd]" /> : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-[14px]">
              <caption className="sr-only">Xếp hạng đối tác</caption>
              <thead><tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c]"><th className="rounded-l-xl px-3 py-2.5 font-semibold">#</th><th className="px-3 py-2.5 font-semibold">Đối tác</th><th className="px-3 py-2.5 text-right font-semibold">{d.criteria.metric_label}</th><th className="rounded-r-xl px-3 py-2.5 font-semibold">Ghi chú</th></tr></thead>
              <tbody>
                {d.items.map((r) => (
                  <tr key={r.partner.code} className="border-b border-[#eef2f8] last:border-0">
                    <td className="px-3 py-2.5"><span className={`grid h-7 w-7 place-items-center rounded-full text-[13px] font-bold ${r.rank === 1 ? "bg-[#ffd75e] text-[#6b4a00]" : r.rank === 2 ? "bg-[#dfe6f2] text-[#33415c]" : r.rank === 3 ? "bg-[#ffc89a] text-[#7a3a00]" : "text-[#33415c]"}`}>{r.rank}</span></td>
                    <td className="px-3 py-2.5 font-semibold text-[#0b2a6b]">{r.partner.name_hidden || !r.partner.name ? r.partner.code : r.partner.name}<span className="block text-[12px] font-normal text-muted">{r.partner.code}</span></td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-bold text-[#0b2a6b]"><Money minor={r.metric_value_minor} /></td>
                    <td className="px-3 py-2.5 text-[13px] text-muted">{r.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!d.items.length ? <p className="py-6 text-center text-[15px] text-muted">Chưa có đối tác nào đủ điều kiện xếp hạng trong kỳ.</p> : null}
          </div>
          {d.not_ranked.length ? <p className="mt-3 text-[13px] text-muted">Chưa xếp: {d.not_ranked.map((n) => `${n.code} (${n.reason.toLowerCase()})`).join("; ")}.</p> : null}
          {d.small_cohort ? <p className="mt-1 text-[13px] text-[#8a4b00]">Số đối tác ít, xếp hạng chỉ để tham khảo.</p> : null}
        </>
      )}
    </Panel>
  );
}

export function PeriodPanel({ state, period, actions }: { state: AnyState<{ items: PeriodRow[] }>; period: string; actions: React.ReactNode }) {
  const rows = state.data?.items ?? [];
  const p = rows.find((r) => r.code === period) ?? rows.find((r) => r.state === "open") ?? rows[0] ?? null;
  const drafts = p ? Object.entries(p.statements).map(([k, v]) => `${v} ${k === "draft" ? "nháp" : k}`).join(", ") : "";
  const stateLabel = p ? (p.state === "open" ? "Đang mở" : p.state === "finalized" ? "Đã chốt" : p.state) : "";
  const tile = (icon: React.ReactNode, tone: string, label: string, value: React.ReactNode, sub: React.ReactNode) => (
    <div className="flex items-center gap-3 rounded-2xl border border-[#e3ebf7] p-3.5">
      <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br ${tone} text-white`}>{icon}</span>
      <div className="min-w-0"><p className="text-[13px] font-semibold text-[#33415c]">{label}</p><p className="text-[20px] font-extrabold leading-tight text-[#0b2a6b]">{value}</p><p className="text-[12px] text-muted">{sub}</p></div>
    </div>
  );
  return (
    <Panel icon={<CalendarDays className="h-6 w-6" />} title={`Đối soát theo kỳ${p ? ` · Tháng ${periodLabel(p.code)}` : ""}`} subtitle={p ? `${stateLabel} · chốt sổ ${new Date(p.cut_off).toLocaleDateString("vi-VN")}` : "Tổng hợp bút toán của kỳ đang chọn"} actions={p ? <Link href={`/periods/${p.code}`} className="text-[14px] font-semibold text-[#0755ec] hover:underline">Mở kỳ</Link> : null}>
      {state.error ? <p className="text-[14px] text-muted">{state.error.status === 403 ? "Bạn không có quyền xem kỳ đối soát." : `Không đọc được kỳ: ${state.error.message}`}</p> : !state.data ? <div className="h-32 animate-pulse rounded-xl bg-[#f2f6fd]" /> : !p ? <p className="text-[14px] text-muted">Chưa có kỳ đối soát.</p> : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {tile(<Layers className="h-6 w-6" />, "from-[#1d6bff] to-[#0aa2ff]", "Bút toán trong kỳ", p.entries, `${p.earners} đối tác có Earn`)}
            {tile(<Hourglass className="h-6 w-6" />, "from-[#ff8a00] to-[#ffb020]", "Earn / đảo", <Money minor={p.earn_minor} />, <>đảo <Money minor={p.reverse_minor} /> · thu hồi <Money minor={p.recover_minor} /></>)}
            {tile(<CheckCircle2 className="h-6 w-6" />, "from-[#16b364] to-[#2bd38a]", "Ròng của kỳ", <Money minor={p.net_minor} />, `${p.open_exceptions} ngoại lệ mở · ${p.late_entries} bút toán trễ`)}
          </div>
          <p className="mt-3 text-[13px] text-muted">Bảng kê đối tác: {drafts || "chưa có"}.</p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">{actions}</div>
        </>
      )}
    </Panel>
  );
}

export const panelBtn = "inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl border-[1.5px] border-[#bcd0f5] bg-white px-4 text-[15px] font-bold text-[#0755ec] hover:bg-[#f3f7ff] disabled:cursor-not-allowed disabled:opacity-50";
export const panelPrimary = "inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-4 text-[15px] font-bold text-white shadow-[0_10px_22px_#0755ec40] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50";
