"use client";
/**
 * I01 Hiệu quả quảng cáo (bố cục TAKI ONE): hero + 5 KPI + lưu ý ROAS + tab kênh + bảng chiến dịch + so sánh kênh + khung phải.
 * Mọi số lấy từ API thật (/overview, /campaigns). "Kết luận so sánh" là phép so sánh số học trên dữ liệu kênh, không phải AI.
 * Đề xuất điều chỉnh lấy từ hàng đề xuất thật; duyệt chỉ ở trang đề xuất (có kiểm quyền, xác thực và nhật ký), không duyệt tại đây.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, BarChart3, Check, ChevronRight, CircleDollarSign, Gauge, Info, Layers, Megaphone, Plus, Search, Sparkles, Target, UserCheck, X, Zap } from "lucide-react";
import { PlatformIcon } from "@taki/design-system";
import { money, number, percent, signedPercent } from "@/lib/format";

export type I01Tab = "workspace" | "exec";

export interface OvKpi { key: string; name: string; unit: string; value: string | number | null; previous: string | number | null; change: number | null; tone: "good" | "bad" | "neutral"; hidden_reason?: string | null }
export interface OvChannel { provider: string; spend_minor: string; revenue_internal_minor: string | null; new_customers: number | null; qualified_leads: number; cost_per_qualified_lead_minor: string | null; roas_internal: number | null }
export interface OvPriority { id: string; title: string; reason: string; priority: string; state: string; provider: string; kind: string; blocked_reason: string | null }
export interface OvData {
  period: { key: string; label: string };
  can_view_revenue: boolean;
  kpis: OvKpi[];
  secondary: Record<string, any>;
  channels: OvChannel[];
  priorities: OvPriority[];
  alerts: { open_by_severity: Record<string, number>; pending_approvals: number };
}
export interface Campaign {
  id: string; name: string; provider: string; provider_label: string; account_name: string; objective: string; campaign_type: string; bid_strategy: string;
  delivery_status: string; delivery_label: string; learning_label: string; daily_budget_minor: string | null;
  spend_minor: string | null; spend_na_reason: string | null; impressions: number | null; link_clicks: number | null; ctr: number | null;
  leads_raw: number | null; qualified_leads: number | null; new_customers: number | null;
  cost_per_qualified_lead_minor: string | null; cpql_na_reason: string | null; cpa_minor: string | null;
  revenue_internal_minor: string | null; revenue_hidden_reason: string | null;
  owner: { label: string; detail?: string } | null; connection_label: string; connection_state: string;
  data: { last_day: string | null; missing_days: number; partial: boolean; note: string | null };
}
export interface CampaignList { items: Campaign[]; totals: { rows: number; note: string } & Record<string, any>; can: { view_revenue: boolean } }

const n = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));
const fmtRatio = (v: number | null) => (v === null || !Number.isFinite(v) ? "Chưa có" : `${v.toLocaleString("vi-VN", { maximumFractionDigits: 2 })}x`);

/** Hero gradient + thanh tab giống ảnh I01. "Chiến dịch" và "Tối ưu & Đề xuất" mở trang chuyên trách. */
export function I01Hero({ tab, onTab, periodLabel, controls, actions }: { tab: I01Tab; onTab: (t: I01Tab) => void; periodLabel: string; controls: React.ReactNode; actions: React.ReactNode }) {
  const item = (active: boolean) => `flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${active ? "bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]" : "text-white hover:bg-white/15"}`;
  return (
    <div className="relative mb-5 overflow-hidden rounded-[24px] px-5 pb-5 pt-6 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">Ads AI <ChevronRight className="h-4 w-4" aria-hidden /> {periodLabel}</p>
          <h1 className="mt-1 text-[30px] font-extrabold leading-tight tracking-[-0.8px] sm:text-[36px]">Hiệu quả quảng cáo</h1>
          <p className="mt-1 text-[16px] text-white/90">Theo dõi, phân tích và tối ưu hiệu quả quảng cáo trên Meta, Google và TikTok.</p>
        </div>
        <div className="flex flex-col items-stretch gap-3 sm:items-end">
          <div className="flex flex-wrap gap-2 [&_select]:h-11 [&_select]:rounded-xl [&_select]:border-white/60 [&_select]:bg-white [&_select]:font-semibold [&_select]:text-[#0b2a6b]">{controls}</div>
          <div className="flex flex-wrap gap-2">{actions}</div>
        </div>
      </div>
      <div role="tablist" aria-label="Mục hiệu quả quảng cáo" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        <button role="tab" type="button" aria-selected={tab === "workspace"} onClick={() => onTab("workspace")} className={item(tab === "workspace")}><BarChart3 className="h-5 w-5" aria-hidden />Tổng quan</button>
        <Link href="/campaigns" className={item(false)}><Layers className="h-5 w-5" aria-hidden />Chiến dịch</Link>
        <Link href="/recommendations" className={item(false)}><Zap className="h-5 w-5" aria-hidden />Tối ưu & Đề xuất</Link>
        <button role="tab" type="button" aria-selected={tab === "exec"} onClick={() => onTab("exec")} className={item(tab === "exec")}><Target className="h-5 w-5" aria-hidden />Điều hành & KPI</button>
      </div>
    </div>
  );
}

function Kpi({ tone, icon, label, value, change, sub }: { tone: "blue" | "green" | "purple" | "cyan" | "violet"; icon: React.ReactNode; label: React.ReactNode; value: React.ReactNode; change?: { v: number; good: boolean } | null; sub?: React.ReactNode }) {
  const tile = { blue: "from-[#1d6bff] to-[#0aa2ff]", green: "from-[#16b364] to-[#2bd38a]", purple: "from-[#7a4cf2] to-[#a46bff]", cyan: "from-[#0aa2c8] to-[#2bd3d3]", violet: "from-[#8b3df2] to-[#c06bff]" }[tone];
  return (
    <div className="flex items-center gap-3.5 rounded-[20px] border border-[#e3ebf7] bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]">
      <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-br ${tile} text-white shadow-[0_8px_18px_#0b2a6b26]`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold text-[#33415c]">{label}</p>
        <p className="text-[26px] font-extrabold leading-tight text-[#0b2a6b]">{value}</p>
        {change ? (
          <p className={`text-[12.5px] font-semibold ${change.good ? "text-[#0f9a55]" : "text-[#d92d38]"}`}>{signedPercent(change.v)} <span className="font-normal text-muted">so với tháng trước</span></p>
        ) : <p className="line-clamp-2 text-[12.5px] leading-snug text-muted">{sub}</p>}
      </div>
    </div>
  );
}

/** 5 KPI như ảnh. Lead và chi phí lead dùng "lead đạt" (đã lọc chất lượng). MER = doanh thu thuần / chi tiêu, tính từ KPI có sẵn. */
export function I01Kpis({ d }: { d: OvData }) {
  const k = (key: string) => d.kpis.find((x) => x.key === key);
  const spend = k("spend"), rev = k("revenue_net");
  const ch = (x: OvKpi | undefined, upGood: boolean) => (x && x.value !== null && x.change !== null ? { v: x.change, good: upGood ? x.change >= 0 : x.change <= 0 } : null);
  const mer = n(d.secondary.mer);
  const merPrev = rev && spend && n(rev.previous) !== null && n(spend.previous) ? (n(rev.previous) as number) / (n(spend.previous) as number) : null;
  const merChange = mer !== null && merPrev ? mer / merPrev - 1 : null;
  return (
    <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
      <Kpi tone="blue" icon={<Megaphone className="h-7 w-7" />} label="Chi phí quảng cáo" value={spend?.value === null || !spend ? "Chưa có" : money(String(spend.value))} change={ch(spend, false)} />
      <Kpi tone="green" icon={<UserCheck className="h-7 w-7" />} label={<>Lead đạt <span className="font-normal text-muted">(đã lọc)</span></>} value={number(d.secondary.qualified_leads)} sub={`Trên ${number(d.secondary.leads_raw)} lead thô`} />
      <Kpi tone="purple" icon={<Layers className="h-7 w-7" />} label={<>CPL <span className="font-normal text-muted">(chi phí/lead đạt)</span></>} value={d.secondary.cost_per_qualified_lead_minor ? money(d.secondary.cost_per_qualified_lead_minor) : "Chưa có"} sub={`Chi phí khách mới ${money(d.secondary.cost_per_new_customer_minor)}`} />
      <Kpi tone="cyan" icon={<CircleDollarSign className="h-7 w-7" />} label="Doanh thu thuần" value={!d.can_view_revenue || !rev || rev.value === null ? "Ẩn" : money(String(rev.value))} change={d.can_view_revenue ? ch(rev, true) : null} sub={rev?.hidden_reason ?? "Bạn không có quyền xem doanh thu"} />
      <Kpi tone="violet" icon={<Gauge className="h-7 w-7" />} label={<>MER <span className="font-normal text-muted">(doanh thu/chi phí)</span></>} value={d.can_view_revenue ? fmtRatio(mer) : "Ẩn"} change={d.can_view_revenue && merChange !== null ? { v: merChange, good: merChange >= 0 } : null} sub="Chưa có kỳ trước để so sánh" />
    </div>
  );
}

export function RoasNotice({ contribution }: { contribution: string | null }) {
  return (
    <div className="mb-5 flex items-start gap-2.5 rounded-2xl border border-[#f6d9a8] bg-[#fff8ec] px-4 py-3 text-[14px] text-[#5c3b00]">
      <Info className="mt-0.5 h-5 w-5 shrink-0 text-[#d98a00]" aria-hidden />
      <p><b>Lưu ý:</b> ROAS và MER (doanh thu / chi phí quảng cáo) <b>không phải lợi nhuận</b>.{contribution ? <> Đóng góp sau quảng cáo kỳ này là <b>{money(contribution)}</b>, sau giá vốn và chi phí biến đổi.</> : null} Doanh thu nền tảng tự ghi nhận không cộng vào doanh thu thuần.</p>
    </div>
  );
}

const PROVIDERS = [{ key: "", label: "Tất cả kênh" }, { key: "meta", label: "Meta Ads" }, { key: "google", label: "Google Ads" }, { key: "tiktok", label: "TikTok Ads" }];

export function ChannelTabs({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div role="tablist" aria-label="Kênh quảng cáo" className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {PROVIDERS.map((p) => (
        <button key={p.key} role="tab" type="button" aria-selected={value === p.key} onClick={() => onChange(p.key)}
          className={`flex h-12 items-center justify-center gap-2 rounded-2xl border text-[16px] font-bold transition ${value === p.key ? "border-transparent bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] text-white shadow-[0_10px_22px_#0755ec40] [&_svg]:brightness-0 [&_svg]:invert" : "border-[#e3ebf7] bg-white text-[#0b2a6b] hover:bg-[#f3f7ff]"}`}>
          {p.key ? <PlatformIcon provider={p.key} size={22} /> : <Layers className="h-5 w-5" aria-hidden />}{p.label}
        </button>
      ))}
    </div>
  );
}

function Panel({ icon, title, subtitle, actions, children }: { icon?: React.ReactNode; title: string; subtitle?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-[22px] border border-[#e3ebf7] bg-white p-5 shadow-[0_8px_24px_#0b2a6b0f]">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          {icon ? <span className="mt-0.5 text-[#0755ec]">{icon}</span> : null}
          <div className="min-w-0"><h2 className="text-[20px] font-bold text-[#0b2a6b]">{title}</h2>{subtitle ? <p className="text-[13.5px] text-muted">{subtitle}</p> : null}</div>
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

function deliveryTone(c: Campaign) {
  if (c.delivery_status === "active") return "bg-[#e8f8ef] text-[#0f7a45]";
  if (c.delivery_status === "paused") return "bg-[#eef1f6] text-[#4a5670]";
  return "bg-[#fff4e5] text-[#8a4b00]";
}

export function CampaignTable({ items, provider, canRevenue, selected, onSelect, canCreate }: { items: Campaign[]; provider: string; canRevenue: boolean; selected: string | null; onSelect: (id: string) => void; canCreate: boolean }) {
  const [q, setQ] = React.useState("");
  const rows = items.filter((c) => (!provider || c.provider === provider) && (!q || c.name.toLowerCase().includes(q.toLowerCase())));
  const sum = (f: (c: Campaign) => number | null) => rows.reduce((a, c) => a + (f(c) ?? 0), 0);
  const spend = sum((c) => n(c.spend_minor)), ql = sum((c) => c.qualified_leads), budget = sum((c) => n(c.daily_budget_minor)), rev = sum((c) => n(c.revenue_internal_minor));
  const missingSpend = rows.some((c) => c.spend_minor === null);
  return (
    <Panel title="Danh sách chiến dịch" subtitle="Hiệu quả từng chiến dịch trong kỳ. Bấm một dòng để xem chi tiết."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative"><span className="sr-only">Tìm chiến dịch</span><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm chiến dịch…" className="h-10 w-48 rounded-xl border border-[#d6e2f5] bg-white pl-9 pr-3 text-[14px]" /></label>
          {canCreate ? <Link href="/campaign-builder" className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-4 text-[14px] font-bold text-white"><Plus className="h-4 w-4" aria-hidden />Tạo chiến dịch</Link> : null}
        </div>
      }>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-[14px]">
          <caption className="sr-only">Danh sách chiến dịch quảng cáo</caption>
          <thead><tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c]">
            <th className="rounded-l-xl px-3 py-2.5 font-semibold">Chiến dịch</th><th className="px-2 py-2.5 font-semibold">Kênh</th><th className="px-2 py-2.5 text-right font-semibold">Ngân sách/ngày</th><th className="px-2 py-2.5 text-right font-semibold">Đã chi</th><th className="px-2 py-2.5 text-right font-semibold">CPL đạt</th><th className="px-2 py-2.5 text-right font-semibold">Doanh thu nội bộ</th><th className="px-2 py-2.5 text-right font-semibold">Lead đạt</th><th className="rounded-r-xl px-3 py-2.5 font-semibold">Trạng thái</th>
          </tr></thead>
          <tbody>
            {rows.map((c) => {
              const on = selected === c.id;
              return (
                <tr key={c.id} tabIndex={0} aria-selected={on} onClick={() => onSelect(c.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(c.id); } }}
                  className={`cursor-pointer border-b border-[#eef2f8] outline-none last:border-0 hover:bg-[#f7faff] focus-visible:bg-[#eef4ff] ${on ? "bg-[#eef4ff] shadow-[inset_0_0_0_2px_#2f6bff]" : ""}`}>
                  <td className="px-3 py-3"><span className="block font-semibold text-[#0b2a6b]">{c.name}</span><span className="block text-[12.5px] text-muted">{c.account_name}{c.data.partial ? " · dữ liệu chưa đủ" : ""}</span></td>
                  <td className="px-2 py-3"><PlatformIcon provider={c.provider} size={22} /></td>
                  <td className="whitespace-nowrap px-2 py-3 text-right">{c.daily_budget_minor ? money(c.daily_budget_minor) : "Chưa có"}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right font-semibold text-[#0b2a6b]">{c.spend_minor ? money(c.spend_minor) : "Chưa có"}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right">{c.cost_per_qualified_lead_minor ? money(c.cost_per_qualified_lead_minor) : "Chưa có"}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right">{!canRevenue || c.revenue_hidden_reason ? "Ẩn" : c.revenue_internal_minor ? money(c.revenue_internal_minor) : "Chưa có"}</td>
                  <td className="whitespace-nowrap px-2 py-3 text-right">{c.qualified_leads === null ? "Chưa có" : number(c.qualified_leads)}</td>
                  <td className="px-3 py-3"><span className={`inline-flex rounded-full px-2.5 py-1 text-[12px] font-semibold ${deliveryTone(c)}`}>{c.delivery_label}</span></td>
                </tr>
              );
            })}
          </tbody>
          {rows.length ? (
            <tfoot><tr className="bg-[#eef4ff] font-bold text-[#0b2a6b]">
              <td className="rounded-l-xl px-3 py-3" colSpan={2}>Tổng ({rows.length} chiến dịch)</td>
              <td className="px-2 py-3 text-right">{money(String(budget))}</td>
              <td className="px-2 py-3 text-right">{money(String(spend))}{missingSpend ? "*" : ""}</td>
              <td className="px-2 py-3 text-right">{ql ? money(String(Math.round(spend / ql))) : "Chưa có"}</td>
              <td className="px-2 py-3 text-right">{canRevenue ? money(String(rev)) : "Ẩn"}</td>
              <td className="px-2 py-3 text-right">{number(ql)}</td>
              <td className="rounded-r-xl px-3 py-3" />
            </tr></tfoot>
          ) : null}
        </table>
        {!rows.length ? <p className="py-6 text-center text-[15px] text-muted">Không có chiến dịch phù hợp.</p> : null}
      </div>
      <p className="mt-3 text-[12.5px] text-muted">Tổng cộng từ các dòng đang hiển thị; CPL tổng = tổng chi / tổng lead đạt, không lấy trung bình các dòng.{missingSpend ? " * Có chiến dịch chưa có số chi." : ""}</p>
    </Panel>
  );
}

/** So sánh theo kênh: cột chi phí + doanh thu nội bộ, đường ROAS nội bộ; kết luận là so sánh số học trên cùng dữ liệu. */
export function ChannelCompare({ channels, canRevenue }: { channels: OvChannel[]; canRevenue: boolean }) {
  const label = (p: string) => (p === "meta" ? "Meta Ads" : p === "google" ? "Google Ads" : p === "tiktok" ? "TikTok Ads" : p);
  const max = Math.max(1, ...channels.map((c) => Math.max(n(c.spend_minor) ?? 0, canRevenue ? n(c.revenue_internal_minor) ?? 0 : 0)));
  const valid = channels.filter((c) => c.roas_internal !== null);
  const bestRoas = canRevenue && valid.length ? valid.reduce((a, b) => ((b.roas_internal ?? 0) > (a.roas_internal ?? 0) ? b : a)) : null;
  const withCpl = channels.filter((c) => c.cost_per_qualified_lead_minor);
  const bestCpl = withCpl.length ? withCpl.reduce((a, b) => (Number(b.cost_per_qualified_lead_minor) < Number(a.cost_per_qualified_lead_minor) ? b : a)) : null;
  const topRev = canRevenue && channels.length ? channels.reduce((a, b) => ((n(b.revenue_internal_minor) ?? 0) > (n(a.revenue_internal_minor) ?? 0) ? b : a)) : null;
  const totalSpend = channels.reduce((a, c) => a + (n(c.spend_minor) ?? 0), 0), totalQl = channels.reduce((a, c) => a + c.qualified_leads, 0);
  return (
    <Panel title="So sánh theo kênh" subtitle="Chi phí, doanh thu phân bổ nội bộ và ROAS nội bộ theo từng kênh trong kỳ.">
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div>
          <div className="mb-3 flex flex-wrap gap-4 text-[13px] text-[#33415c]">
            <span className="flex items-center gap-1.5"><i className="h-3 w-3 rounded-sm bg-[#2f6bff]" />Chi phí</span>
            {canRevenue ? <span className="flex items-center gap-1.5"><i className="h-3 w-3 rounded-sm bg-[#16b364]" />Doanh thu nội bộ</span> : null}
            {canRevenue ? <span className="flex items-center gap-1.5"><i className="h-3 w-3 rounded-full border-2 border-[#7a4cf2]" />ROAS nội bộ</span> : null}
          </div>
          <div className="flex h-[220px] items-end justify-around gap-4 border-b border-[#e3ebf7] px-2" role="img" aria-label={channels.map((c) => `${label(c.provider)}: chi ${money(c.spend_minor)}${canRevenue ? `, doanh thu ${money(c.revenue_internal_minor)}, ROAS ${fmtRatio(c.roas_internal)}` : ""}`).join("; ")}>
            {channels.map((c) => {
              const s = n(c.spend_minor) ?? 0, r = canRevenue ? n(c.revenue_internal_minor) ?? 0 : 0;
              return (
                <div key={c.provider} className="flex h-full flex-1 flex-col items-center justify-end">
                  {canRevenue ? <span className="mb-1 rounded-full border border-[#c9b5ff] bg-[#f4efff] px-2 text-[12px] font-bold text-[#6a3fe0]">{fmtRatio(c.roas_internal)}</span> : null}
                  <div className="flex h-[170px] w-full max-w-[150px] items-end justify-center gap-2">
                    <div className="flex w-1/2 flex-col items-center justify-end"><span className="mb-0.5 text-[12px] font-bold text-[#0b2a6b]">{money(c.spend_minor)}</span><div className="w-full rounded-t-lg bg-gradient-to-t from-[#1d5bff] to-[#4b8bff]" style={{ height: `${(s / max) * 140}px` }} /></div>
                    {canRevenue ? <div className="flex w-1/2 flex-col items-center justify-end"><span className="mb-0.5 text-[12px] font-bold text-[#0b2a6b]">{money(c.revenue_internal_minor)}</span><div className="w-full rounded-t-lg bg-gradient-to-t from-[#10a35a] to-[#3ddc8f]" style={{ height: `${(r / max) * 140}px` }} /></div> : null}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-2 flex justify-around text-[13.5px] font-semibold text-[#33415c]">{channels.map((c) => <span key={c.provider} className="flex flex-1 items-center justify-center gap-1.5"><PlatformIcon provider={c.provider} size={16} />{label(c.provider)}</span>)}</div>
        </div>
        <div className="rounded-2xl border border-[#e3ebf7] p-4">
          <p className="mb-3 flex items-center gap-2 text-[16px] font-bold text-[#0b2a6b]"><Target className="h-5 w-5 text-[#0755ec]" aria-hidden />Kết luận so sánh</p>
          <ul className="space-y-2.5 text-[13.5px] text-[#33415c]">
            {bestRoas ? <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#16b364]" aria-hidden /><span><b>{label(bestRoas.provider)}</b> có ROAS nội bộ cao nhất: <b>{fmtRatio(bestRoas.roas_internal)}</b>.</span></li> : null}
            {bestCpl ? <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#16b364]" aria-hidden /><span><b>{label(bestCpl.provider)}</b> có chi phí lead đạt thấp nhất: <b>{money(bestCpl.cost_per_qualified_lead_minor)}</b>.</span></li> : null}
            {topRev ? <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#16b364]" aria-hidden /><span><b>{label(topRev.provider)}</b> mang doanh thu nội bộ lớn nhất: <b>{money(topRev.revenue_internal_minor)}</b>.</span></li> : null}
            <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#16b364]" aria-hidden /><span>CPL đạt toàn kênh: <b>{totalQl ? money(String(Math.round(totalSpend / totalQl))) : "Chưa có"}</b> trên {number(totalQl)} lead đạt.</span></li>
          </ul>
          <p className="mt-3 text-[12px] text-muted">So sánh số học trên dữ liệu kỳ này; doanh thu theo phân bổ nội bộ đã khử trùng.</p>
        </div>
      </div>
    </Panel>
  );
}

export function CampaignDetail({ c, canRevenue, onClose }: { c: Campaign; canRevenue: boolean; onClose: () => void }) {
  const rows: [string, React.ReactNode][] = [
    ["Tài khoản", c.account_name],
    ["Mục tiêu · loại", `${c.objective} · ${c.campaign_type}`],
    ["Chiến lược giá thầu", c.bid_strategy],
    ["Ngân sách/ngày", c.daily_budget_minor ? money(c.daily_budget_minor) : "Chưa có"],
    ["Đã chi", c.spend_minor ? money(c.spend_minor) : c.spend_na_reason ?? "Chưa có"],
    ["Hiển thị · click", `${c.impressions === null ? "Chưa có" : number(c.impressions)} · ${c.link_clicks === null ? "Chưa có" : number(c.link_clicks)}`],
    ["CTR liên kết", c.ctr === null ? "Chưa có" : percent(c.ctr, 2)],
    ["Lead thô · đạt", `${c.leads_raw ?? "Chưa có"} · ${c.qualified_leads ?? "Chưa có"}`],
    ["CPL đạt", c.cost_per_qualified_lead_minor ? money(c.cost_per_qualified_lead_minor) : c.cpql_na_reason ?? "Chưa có"],
    ["Khách mới · CPA", `${c.new_customers ?? "Chưa có"} · ${c.cpa_minor ? money(c.cpa_minor) : "Chưa có"}`],
    ["Doanh thu nội bộ", !canRevenue || c.revenue_hidden_reason ? c.revenue_hidden_reason ?? "Ẩn" : c.revenue_internal_minor ? money(c.revenue_internal_minor) : "Chưa có"],
    ["Người điều khiển", c.owner ? c.owner.label : "Chưa có"],
    ["Kết nối · học máy", `${c.connection_label} · ${c.learning_label}`]
  ];
  return (
    <section className="overflow-hidden rounded-[22px] border border-[#dfe8f7] bg-white shadow-[0_12px_30px_#0b2a6b14]">
      <header className="flex items-start justify-between gap-3 px-5 py-4 text-white" style={{ background: "linear-gradient(115deg, #0b2fb0, #0667ee 70%, #05a8dc)" }}>
        <div className="flex min-w-0 items-center gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white"><PlatformIcon provider={c.provider} size={24} /></span><div className="min-w-0"><h2 className="truncate text-[19px] font-extrabold">{c.name}</h2><p className="text-[13px] text-white/85">{c.provider_label} · {c.delivery_label}</p></div></div>
        <button type="button" onClick={onClose} aria-label="Đóng chi tiết chiến dịch" className="rounded-lg p-1 hover:bg-white/15"><X className="h-5 w-5" /></button>
      </header>
      <dl className="divide-y divide-[#eef2f8] px-5 py-2 text-[13.5px]">
        {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-2"><dt className="text-muted">{k}</dt><dd className="text-right font-semibold text-[#0b2a6b]">{v}</dd></div>)}
      </dl>
      {c.data.note || c.data.missing_days ? <p className="mx-4 mb-3 flex items-start gap-2 rounded-xl bg-[#fff4e5] px-3 py-2 text-[13px] text-[#8a4b00]"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{c.data.note ?? `Thiếu ${c.data.missing_days} ngày dữ liệu`}</p> : null}
      <div className="px-4 pb-4"><Link href={`/campaigns/${c.id}`} className="flex h-11 items-center justify-center gap-2 rounded-2xl border-[1.5px] border-[#bcd0f5] text-[15px] font-bold text-[#0755ec] hover:bg-[#f3f7ff]">Mở chiến dịch để điều chỉnh <ChevronRight className="h-4 w-4" aria-hidden /></Link></div>
    </section>
  );
}

/** Khung "Đề xuất điều chỉnh": đề xuất thật từ hàng đề xuất. Không duyệt tại đây. */
export function Suggestions({ items, pending, alerts }: { items: OvPriority[]; pending: number; alerts: number }) {
  return (
    <section className="overflow-hidden rounded-[22px] border border-[#dfe8f7] bg-white shadow-[0_12px_30px_#0b2a6b14]">
      <header className="flex items-center gap-3 px-5 py-4 text-white" style={{ background: "linear-gradient(115deg, #0b2fb0, #0667ee 70%, #05a8dc)" }}>
        <Sparkles className="h-7 w-7" aria-hidden /><div><h2 className="text-[21px] font-extrabold">Đề xuất điều chỉnh</h2><p className="text-[13.5px] text-white/85">Từ quy tắc tối ưu và đội vận hành, cần duyệt trước khi thực thi.</p></div>
      </header>
      <div className="space-y-3 p-4">
        {items.length ? items.map((p) => (
          <Link key={p.id} href={`/recommendations/${p.id}`} className="flex items-start gap-3 rounded-2xl border border-[#e3ebf7] p-3.5 hover:border-[#8fb0ef] hover:bg-[#f7faff]">
            <span className="mt-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#f2f6fd]"><PlatformIcon provider={p.provider} size={22} /></span>
            <span className="min-w-0 flex-1"><span className="block text-[14.5px] font-bold text-[#0b2a6b]">{p.title}</span><span className="block text-[12.5px] text-muted">{p.blocked_reason ?? p.reason}</span></span>
            {p.state === "blocked" ? <span className="shrink-0 rounded-full bg-[#ffecec] px-2.5 py-1 text-[12px] font-semibold text-[#c0262d]">Bị chặn</span> : <span className="shrink-0 rounded-full bg-[#fff4e5] px-2.5 py-1 text-[12px] font-semibold text-[#8a4b00]">{p.priority === "high" ? "Ưu tiên cao" : "Chờ duyệt"}</span>}
          </Link>
        )) : <p className="py-4 text-center text-[14px] text-muted">Không có đề xuất chờ xử lý.</p>}
        <div className="rounded-2xl border border-[#f6d9a8] bg-[#fff8ec] p-4">
          <p className="flex items-center gap-2 text-[16px] font-bold text-[#5c3b00]"><UserCheck className="h-5 w-5 text-[#d98a00]" aria-hidden />{pending} đề xuất cần bạn phê duyệt</p>
          <p className="mt-1 text-[13px] text-[#6b4a10]">Duyệt ở trang đề xuất để xem bằng chứng, kiểm quyền và ghi nhật ký. Có {alerts} cảnh báo đang mở.</p>
          <div className="mt-3 flex flex-col gap-2">
            <Link href="/recommendations" className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] text-[16px] font-bold text-white shadow-[0_10px_22px_#0755ec40]"><Check className="h-5 w-5" aria-hidden />Mở hàng đề xuất để duyệt</Link>
            <Link href="/alerts" className="flex h-11 items-center justify-center gap-2 rounded-2xl border-[1.5px] border-[#bcd0f5] bg-white text-[15px] font-bold text-[#0755ec]"><AlertTriangle className="h-4 w-4" aria-hidden />Xem cảnh báo</Link>
          </div>
        </div>
      </div>
    </section>
  );
}
