"use client";
/**
 * M09 Hồ sơ khách hàng 360, bố cục máy tính theo thiết kế TAKI ONE C03 (design/concepts/C03.png của repo tổng):
 * hero có tab, cột trái hồ sơ + thông tin chi tiết, giữa hành trình + hoạt động + cơ hội, phải doanh thu trọn đời + việc cần làm.
 * Chỉ dùng dữ liệu thật của Customer360 (đã lọc quyền ở máy chủ); thiếu dữ liệu thì ghi "Chưa có", không suy diễn số.
 */
import * as React from "react";
import Link from "next/link";
import {
  Building2, CalendarDays, Check, ChevronRight, CircleDollarSign, ClipboardList, Database, FileSignature, Globe, Info,
  Mail, MapPin, Megaphone, Pencil, PieChart, Plus, Receipt, Share2, Sparkles, Star, Tag, Target, User, UserRound, Users, Wallet
} from "lucide-react";
import { Button, StatusBadge } from "@taki/design-system";
import { Money } from "@/components/common";
import { dmy, timeOf } from "@/lib/format";
import { LifecyclePill, type Customer360 } from "@/components/g2-common";
import { OwnerLine, PrimaryContactLine, SourceText, Timeline } from "@/components/g2-customer360";

export type C360Tab = "overview" | "deals" | "activity" | "contacts" | "care" | "consent";

const num = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? 0 : Number(v));
const sumVnd = (list: { currency: string; amount: string }[]) => list.filter((a) => a.currency === "VND").reduce((n, a) => n + num(a.amount), 0);

/** Thẻ trắng bo 18px theo theme TAKI ONE. */
function Box({ title, subtitle, action, children, className = "" }: { title?: React.ReactNode; subtitle?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-[18px] border border-[#e3ebf6] bg-white shadow-[0_8px_24px_rgba(18,45,85,.06)] ${className}`}>
      {title ? (
        <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5">
          <div><h2 className="text-[19px] font-extrabold tracking-tight text-[#142544]">{title}</h2>{subtitle ? <p className="mt-0.5 text-[13.5px] text-[#5d6d86]">{subtitle}</p> : null}</div>
          {action}
        </header>
      ) : null}
      <div className="p-5">{children}</div>
    </section>
  );
}

function Row({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 border-b border-[#edf2f8] py-2.5 text-[13.5px] last:border-0">
      <span className="mt-0.5 text-[#5d6d86]">{icon}</span>
      <span className="w-[92px] shrink-0 text-[#5d6d86]">{label}</span>
      <span className="min-w-0 flex-1 font-medium text-[#142544] [overflow-wrap:anywhere]">{children}</span>
    </div>
  );
}
const none = <span className="font-normal text-[#98a6bb]">Chưa có</span>;

function Pill({ tone, children }: { tone: "blue" | "green" | "amber" | "purple" | "gray"; children: React.ReactNode }) {
  const t = { blue: "bg-[#e9f1ff] text-[#0755ec]", green: "bg-[#e6f7ef] text-[#12a56f]", amber: "bg-[#fff4dc] text-[#c27803]", purple: "bg-[#f0ebff] text-[#5b3df5]", gray: "bg-[#eef2f7] text-[#5d6d86]" }[tone];
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-[12.5px] font-semibold ${t}`}>{children}</span>;
}

/* ---------- Hero ---------- */
export function C360Hero({ d, tab, onTab, onTask, onOpp, onShare, onEdit, aiHref }: { d: Customer360; tab: C360Tab; onTab: (t: C360Tab) => void; onTask: () => void; onOpp: () => void; onShare: () => void; onEdit: () => void; aiHref: string }) {
  const tabs: { key: C360Tab; label: string; icon: React.ReactNode; count?: number }[] = [
    { key: "overview", label: "Tổng quan", icon: <PieChart className="h-5 w-5" /> },
    { key: "deals", label: "Cơ hội & đơn hàng", icon: <Target className="h-5 w-5" />, count: d.opportunities.length },
    { key: "activity", label: "Hoạt động", icon: <CalendarDays className="h-5 w-5" /> },
    { key: "contacts", label: "Người liên hệ", icon: <Users className="h-5 w-5" />, count: d.contacts.length },
    { key: "care", label: "Chăm sóc", icon: <Star className="h-5 w-5" /> },
    { key: "consent", label: "Quyền liên hệ", icon: <Info className="h-5 w-5" /> }
  ];
  const ghost = "inline-flex h-10 items-center gap-2 rounded-xl border border-white/40 bg-white/15 px-3.5 text-[14px] font-semibold text-white backdrop-blur hover:bg-white/25 disabled:opacity-50";
  return (
    <div className="relative mb-5 overflow-hidden rounded-[24px] px-8 pb-5 pt-6 text-white shadow-[0_16px_36px_#0558e52b]" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">CRM <ChevronRight className="h-4 w-4" /> Hồ sơ khách hàng 360</p>
          <h1 className="mt-1 text-[36px] font-extrabold leading-tight tracking-[-0.8px]">Hồ sơ khách hàng 360</h1>
          <p className="mt-1 text-[16px] text-white/90">Thông tin, cơ hội, đơn hàng, thanh toán và hoạt động của khách hàng ở một nơi.{d.access === "read" ? " · Chỉ xem" : ""}</p>
        </div>
        <div className="flex flex-col items-end gap-3">
          <div className="flex flex-wrap gap-3">
            <button type="button" onClick={onTask} disabled={!d.can.create_task} title={d.can.create_task ? undefined : "Bạn không có quyền tạo việc"} className="inline-flex h-[52px] items-center gap-2.5 rounded-2xl bg-white px-6 text-[16px] font-bold text-[#0755ec] shadow-[0_8px_22px_#00205522] disabled:opacity-50"><ClipboardList className="h-5 w-5" />Tạo công việc</button>
            <button type="button" onClick={onOpp} disabled={!d.can.create_opportunity} title={d.can.create_opportunity ? undefined : "Cần quyền sửa hồ sơ và tạo cơ hội"} className="inline-flex h-[52px] items-center gap-2.5 rounded-2xl border-[1.5px] border-white/70 bg-white/15 px-6 text-[16px] font-bold text-white backdrop-blur disabled:opacity-50"><Target className="h-5 w-5" />Mở cơ hội</button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href={aiHref} aria-disabled={!d.can.ask_ai} className={`${ghost} ${d.can.ask_ai ? "" : "pointer-events-none opacity-50"}`}><Sparkles className="h-4 w-4" />Hỏi AI</Link>
            <button type="button" className={ghost} onClick={onShare} disabled={!d.can.share} title={d.can.share ? undefined : "Cần quyền sửa hồ sơ để chia sẻ"}><Share2 className="h-4 w-4" />Chia sẻ</button>
            <button type="button" className={ghost} onClick={onEdit} disabled={!d.can.edit} title={d.can.edit ? undefined : "Bạn chỉ có quyền xem hồ sơ này"}><Pencil className="h-4 w-4" />Sửa</button>
          </div>
        </div>
      </div>
      <div role="tablist" aria-label="Mục hồ sơ" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} type="button" onClick={() => onTab(t.key)}
            className={`flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${tab === t.key ? "bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]" : "text-white hover:bg-white/15"}`}>
            {t.icon}{t.label}{t.count !== undefined ? <span className={`rounded-full px-2 text-[12px] ${tab === t.key ? "bg-[#e9f1ff]" : "bg-white/20"}`}>{t.count}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------- Cột trái ---------- */
export function C360Profile({ d, onFull, actions }: { d: Customer360; onFull: () => void; actions?: React.ReactNode }) {
  const c = d.customer;
  const acc = d.accounts.find((a) => a.is_main) ?? d.accounts[0] ?? null;
  const primary = d.contacts.find((x) => x.is_primary) ?? d.contacts[0] ?? null;
  const isOrg = c.kind !== "person" && (acc || c.kind === "business" || c.kind === "organization");
  return (
    <div className="space-y-5">
      <Box>
        <div className="flex items-start gap-4">
          <div className="grid h-[60px] w-[60px] shrink-0 place-items-center rounded-[18px] text-white shadow-[0_10px_20px_-6px_#1e6bff88]" style={{ background: "linear-gradient(135deg,#2b7bff,#0a4fe0)" }}>
            {isOrg ? <Building2 className="h-8 w-8" /> : <UserRound className="h-8 w-8" />}
          </div>
          <div className="min-w-0">
            <h2 className="text-[19px] font-extrabold leading-snug text-[#142544]">{c.display_name}</h2>
            <p className="mt-1.5 inline-flex whitespace-nowrap rounded-lg bg-[#eef3fb] px-2.5 py-1 text-[12.5px] text-[#5d6d86]">Mã KH: <b className="ml-1 text-[#142544]">{c.code}</b></p>
            <div className="mt-2"><LifecyclePill value={c.lifecycle} labelText={c.lifecycle_label} /></div>
          </div>
        </div>
        <div className="mt-4">
          <Row icon={<User className="h-[18px] w-[18px]" />} label="Phụ trách"><OwnerLine data={d} /></Row>
          <Row icon={<UserRound className="h-[18px] w-[18px]" />} label="Người liên hệ">{primary ? `${primary.display_name}${primary.title ? ` · ${primary.title}` : ""}` : none}</Row>
          <Row icon={<CircleDollarSign className="h-[18px] w-[18px]" />} label="Điện thoại"><PrimaryContactLine data={d} /></Row>
          <Row icon={<Mail className="h-[18px] w-[18px]" />} label="Email">{primary?.email ?? (primary?.contact_masked ? <span className="text-[#98a6bb]">Đã che theo quyền</span> : none)}</Row>
          <Row icon={<Globe className="h-[18px] w-[18px]" />} label="Website">{acc?.website ?? none}</Row>
          <Row icon={<MapPin className="h-[18px] w-[18px]" />} label="Địa chỉ">{acc?.address ?? c.region ?? none}</Row>
        </div>
        <button type="button" onClick={onFull} className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#cfe0ff] bg-gradient-to-b from-[#f3f8ff] to-[#e6efff] text-[15px] font-bold text-[#0755ec] hover:brightness-[.98]">Xem đầy đủ hồ sơ <ChevronRight className="h-4 w-4" /></button>
        {actions ? <div className="mt-3 grid grid-cols-2 gap-2 [&>*]:w-full">{actions}</div> : null}
      </Box>
      <Box title="Thông tin chi tiết">
        <Row icon={<Tag className="h-[18px] w-[18px]" />} label="Lĩnh vực">{acc?.industry ? <Pill tone="blue">{acc.industry}</Pill> : none}</Row>
        <Row icon={<Users className="h-[18px] w-[18px]" />} label="Quy mô">{acc?.size_band ? <Pill tone="blue">{acc.size_band}</Pill> : none}</Row>
        <Row icon={<Star className="h-[18px] w-[18px]" />} label="Phân hạng">{c.segment ? <Pill tone="purple">{c.segment}</Pill> : d.segments.length ? <Pill tone="purple">{d.segments[0].name}</Pill> : none}</Row>
        <Row icon={<Megaphone className="h-[18px] w-[18px]" />} label="Nguồn"><SourceText data={d} /></Row>
        <Row icon={<CalendarDays className="h-[18px] w-[18px]" />} label="Ngày tạo">{dmy(c.created_at)}</Row>
        <Row icon={<Info className="h-[18px] w-[18px]" />} label="Cập nhật">{dmy(c.updated_at)} {timeOf(c.updated_at)}</Row>
        {c.tags.length ? <Row icon={<Tag className="h-[18px] w-[18px]" />} label="Thẻ"><span className="flex flex-wrap gap-1">{c.tags.map((t) => <Pill key={t} tone="gray">{t}</Pill>)}</span></Row> : null}
      </Box>
    </div>
  );
}

/* ---------- Cột giữa ---------- */
type Step = { key: string; label: string; sub: string; date: string | null; done: boolean; icon: React.ReactNode; grad: string; href?: string };
export function C360Journey({ d }: { d: Customer360 }) {
  const opps = [...d.opportunities];
  const firstOpp = opps[0] ?? null;
  const won = opps.filter((o) => o.status === "won").sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""))[0] ?? null;
  const orders = (d.orders ?? []).filter((o) => !o.cancelled);
  const paid = orders.filter((o) => num(o.net_received) > 0);
  const owing = orders.some((o) => num(o.outstanding) > 0);
  const steps: Step[] = [
    { key: "lead", label: "Lead", sub: d.source?.lead ? d.source.lead.code : "Không qua lead", date: null, done: Boolean(d.source?.lead) || opps.length > 0, icon: <Users className="h-7 w-7" />, grad: "linear-gradient(135deg,#2b7bff,#0a4fe0)", href: d.source?.lead?.link },
    { key: "opp", label: "Cơ hội", sub: firstOpp ? `${opps.length} cơ hội · ${firstOpp.stage.name}` : "Chưa có", date: null, done: opps.length > 0, icon: <Target className="h-7 w-7" />, grad: "linear-gradient(135deg,#2ad396,#0fa572)", href: firstOpp?.link },
    { key: "won", label: "Chốt hợp đồng", sub: won ? won.code : "Chưa chốt", date: won?.closed_at ?? null, done: Boolean(won), icon: <FileSignature className="h-7 w-7" />, grad: "linear-gradient(135deg,#4f8dff,#2c5cf0)", href: won?.link },
    { key: "pay", label: "Thanh toán", sub: paid.length ? (owing ? "Đã thu một phần" : "Đã thanh toán") : orders.length ? "Chưa thu" : "Chưa có đơn", date: paid[0]?.as_of ?? null, done: paid.length > 0 && !owing, icon: <Receipt className="h-7 w-7" />, grad: "linear-gradient(135deg,#2ad396,#0fa572)", href: paid[0]?.link }
  ];
  return (
    <Box title="Hành trình khách hàng" subtitle="Từ lead đến cơ hội, chốt hợp đồng và thanh toán">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-2">
        {steps.map((s, i) => {
          const card = (
            <div className={`relative flex h-full flex-col items-center rounded-2xl border px-2 pb-3 pt-4 text-center ${s.done ? "border-[#d9e6fb] bg-gradient-to-b from-[#f6faff] to-white" : "border-dashed border-[#d6e2f2] bg-[#fafcff] opacity-80"}`}>
              {s.done ? <span className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full bg-[#12b886] text-white"><Check className="h-4 w-4" strokeWidth={3} /></span> : null}
              <span className="grid h-14 w-14 place-items-center rounded-2xl text-white" style={{ background: s.done ? s.grad : "#c5d3e8" }}>{s.icon}</span>
              <b className="mt-2 text-[16px] text-[#142544]">{s.label}</b>
              <span className="mt-0.5 line-clamp-2 text-[12.5px] text-[#5d6d86]">{s.sub}</span>
              <span className="mt-1 text-[12.5px] font-semibold text-[#33425c]">{s.date ? dmy(s.date) : "—"}</span>
            </div>
          );
          return (
            <div key={s.key} className="relative">
              {s.href ? <Link href={s.href} className="block h-full hover:brightness-[.98]">{card}</Link> : card}
              {i < steps.length - 1 ? <ChevronRight className="absolute -right-[13px] top-1/2 z-10 h-5 w-5 -translate-y-1/2 text-[#0755ec]" /> : null}
            </div>
          );
        })}
      </div>
    </Box>
  );
}

export function C360Activity({ d, onAll }: { d: Customer360; onAll: () => void }) {
  return (
    <Box title="Hoạt động gần đây" action={<button type="button" onClick={onAll} className="inline-flex items-center gap-1 text-[14px] font-bold text-[#0755ec]">Xem tất cả <ChevronRight className="h-4 w-4" /></button>}>
      <Timeline customerId={d.customer.id} compact max={4} />
    </Box>
  );
}

const stageTone = (p: number, status: string): "blue" | "green" | "amber" | "purple" | "gray" => (status === "won" ? "green" : status === "lost" ? "gray" : p >= 70 ? "green" : p >= 40 ? "amber" : "blue");
export function C360Opportunities({ d, onNew }: { d: Customer360; onNew: () => void }) {
  const rows = [...d.opportunities].sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1));
  return (
    <Box title="Cơ hội đang theo dõi" subtitle="Các cơ hội bán hàng của khách hàng (theo quyền xem)"
      action={<button type="button" onClick={onNew} disabled={!d.can.create_opportunity} className="inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[14px] font-bold text-white shadow-[0_7px_18px_#0755ec30] disabled:opacity-50" style={{ background: "linear-gradient(115deg,#073af0,#0786fa 65%,#00d6df)" }}><Target className="h-4 w-4" />Mở cơ hội mới</button>}>
      {rows.length ? (
        <div className="-mx-5 -mb-5 overflow-x-auto">
          <table className="w-full text-[13.5px]">
            <thead><tr className="bg-[#f4f8fd] text-left text-[11.5px] uppercase tracking-[.4px] text-[#66768e]">
              <th className="px-5 py-3 font-bold">Cơ hội</th><th className="px-3 py-3 text-right font-bold">Giá trị</th><th className="px-3 py-3 font-bold">Giai đoạn</th><th className="px-3 py-3 text-center font-bold">Xác suất</th><th className="px-5 py-3 font-bold">Ngày dự kiến</th>
            </tr></thead>
            <tbody>
              {rows.map((o) => {
                const p = Math.round(num(o.stage.probability));
                return (
                  <tr key={o.id} className="border-t border-[#edf2f8] hover:bg-[#f6faff]">
                    <td className="px-5 py-3"><Link href={o.link} className="flex items-center gap-2 font-bold text-[#142544] hover:text-[#0755ec]"><Target className="h-4 w-4 shrink-0 text-[#0755ec]" /><span>{o.name}<span className="block text-[12px] font-medium text-[#5d6d86]">{o.code}</span></span></Link></td>
                    <td className="px-3 py-3 text-right font-bold"><Money value={o.agreed_amount ?? o.amount} currency={o.currency} /></td>
                    <td className="px-3 py-3"><Pill tone={stageTone(p, o.status)}>{o.status === "won" ? "Đã thắng" : o.status === "lost" ? "Đã thua" : o.stage.name}</Pill></td>
                    <td className="px-3 py-3 text-center"><Pill tone={stageTone(p, o.status)}>{o.status === "open" ? `${p}%` : o.status === "won" ? "100%" : "0%"}</Pill></td>
                    <td className="px-5 py-3 tabular-nums">{o.status === "open" ? (o.expected_close_date ? dmy(o.expected_close_date) : "—") : o.closed_at ? dmy(o.closed_at) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <p className="rounded-xl border border-dashed border-[#d6e2f2] p-5 text-center text-[14px] text-[#5d6d86]">Chưa có cơ hội. Tạo cơ hội khi khách có nhu cầu rõ.</p>}
    </Box>
  );
}

/* ---------- Cột phải ---------- */
export function C360Revenue({ d }: { d: Customer360 }) {
  const won = sumVnd(d.totals.won_amounts);
  const orders = (d.orders ?? []).filter((o) => !o.cancelled && o.currency === "VND");
  const orderTotal = orders.reduce((n, o) => n + num(o.order_total), 0);
  const net = orders.reduce((n, o) => n + num(o.net_received), 0);
  const outstanding = orders.reduce((n, o) => n + num(o.outstanding), 0);
  const rate = orderTotal > 0 ? Math.round((net / orderTotal) * 1000) / 10 : null;
  const line = (icon: React.ReactNode, label: string, value: React.ReactNode) => (
    <div className="flex items-center gap-3 border-b border-[#e6eefb] py-3 text-[14.5px] last:border-0"><span className="text-[#33425c]">{icon}</span><span className="flex-1 text-[#33425c]">{label}</span><b className="tabular-nums text-[#142544]">{value}</b></div>
  );
  return (
    <section className="overflow-hidden rounded-[20px] text-white shadow-[0_16px_34px_#0634b033]" style={{ background: "radial-gradient(ellipse at 100% 0, #19d3ff55, transparent 55%), linear-gradient(160deg, #0b3cc4, #0a2a8f)" }}>
      <div className="px-5 pt-5">
        <div className="flex items-center gap-3"><Database className="h-8 w-8" /><div><h2 className="text-[20px] font-extrabold">Doanh thu trọn đời</h2><p className="text-[13px] text-[#cfe0ff]">Tổng doanh số đã chốt với khách hàng</p></div></div>
        <p className="mt-3 text-[36px] font-extrabold tabular-nums tracking-[-1px]"><Money value={won} currency="VND" /></p>
        <p className="mb-4 text-[13px] text-[#cfe0ff]" title={d.totals.definition}>{d.totals.won_count} cơ hội đã thắng · giá chốt trước thuế, chỉ cơ hội bạn được xem{d.totals.won_amounts.some((a) => a.currency !== "VND") ? " · có doanh số ngoại tệ, xem tab Cơ hội" : ""}</p>
      </div>
      <div className="mx-3 mb-3 rounded-2xl bg-white px-4 text-[#142544]">
        {d.orders === null ? (
          <p className="py-4 text-[13.5px] text-[#5d6d86]">{d.orders_hidden_reason ?? "Bạn không có quyền xem đơn hàng và thanh toán."}</p>
        ) : (
          <>
            {line(<FileSignature className="h-[18px] w-[18px]" />, "Giá trị đơn hàng", <Money value={orderTotal} currency="VND" />)}
            {line(<Wallet className="h-[18px] w-[18px]" />, "Đã thanh toán", <Money value={net} currency="VND" />)}
            {line(<CircleDollarSign className="h-[18px] w-[18px]" />, "Còn phải thu", <Money value={outstanding} currency="VND" />)}
            {line(<PieChart className="h-[18px] w-[18px]" />, "Tỷ lệ thanh toán", rate === null ? "—" : <span className={`rounded-full px-2.5 py-0.5 ${rate >= 100 ? "bg-[#e6f7ef] text-[#12a56f]" : "bg-[#fff4dc] text-[#c27803]"}`}>{rate.toLocaleString("vi-VN")}%</span>)}
          </>
        )}
      </div>
    </section>
  );
}

export function C360Tasks({ d, nowIso, onCreate }: { d: Customer360; nowIso?: string; onCreate: () => void }) {
  const now = nowIso ? new Date(nowIso).getTime() : Date.now();
  const tasks = d.opportunities
    .filter((o) => o.status === "open" && o.next_action)
    .map((o) => {
      const due = o.next_action_due_at ? new Date(o.next_action_due_at).getTime() : null;
      const pri = due === null ? "low" : due < now ? "high" : due - now < 2 * 864e5 ? "medium" : "low";
      return { id: o.id, title: o.next_action as string, due: o.next_action_due_at, pri, opp: o };
    })
    .sort((a, b) => (a.due ?? "9").localeCompare(b.due ?? "9"));
  const pill = { high: <Pill tone="amber">Ưu tiên cao</Pill>, medium: <Pill tone="purple">Ưu tiên trung bình</Pill>, low: <Pill tone="blue">Ưu tiên thấp</Pill> } as const;
  return (
    <Box title={<span className="flex items-center gap-2"><ClipboardList className="h-6 w-6 text-[#0755ec]" />Công việc cần thực hiện</span>} subtitle="Bước tiếp của các cơ hội đang mở">
      {tasks.length ? (
        <ul className="space-y-3">
          {tasks.map((t) => (
            <li key={t.id}>
              <Link href={t.opp.link} className="flex gap-3 rounded-2xl border border-[#e3ebf6] p-3.5 hover:bg-[#f6faff]">
                <span className="mt-0.5 h-5 w-5 shrink-0 rounded-md border-2 border-[#b9c8de]" aria-hidden />
                <span className="min-w-0 flex-1">
                  <b className="block text-[14.5px] text-[#142544]">{t.title}</b>
                  <span className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[13px] text-[#5d6d86]"><span className="flex items-center gap-1.5"><CalendarDays className="h-4 w-4" />{t.due ? `${dmy(t.due)} ${timeOf(t.due)}` : "Chưa đặt hạn"} · {t.opp.code}</span>{pill[t.pri as keyof typeof pill]}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="rounded-xl border border-dashed border-[#d6e2f2] p-4 text-center text-[14px] text-[#5d6d86]">Không có bước tiếp nào đang mở.</p>}
      <Button variant="primary" size="lg" className="mt-4 h-[52px] w-full text-[16px]" icon={<Plus className="h-5 w-5" />} disabledReason={d.can.create_task ? null : "Bạn không có quyền tạo việc"} onClick={onCreate}>Tạo công việc</Button>
    </Box>
  );
}

export function C360Notices({ d }: { d: Customer360 }) {
  if (!d.upsell_blocked && !d.customer.is_test) return null;
  return (
    <div className="mb-4 space-y-2">
      {d.customer.is_test ? <div className="rounded-xl border border-[#f0dba6] bg-[#fffaf0] px-4 py-3 text-[14px] text-[#795a25]">Bản ghi kiểm thử: loại khỏi báo cáo.</div> : null}
      {d.upsell_blocked ? <div className="flex items-center gap-2 rounded-xl border border-[#f0dba6] bg-[#fffaf0] px-4 py-3 text-[14px] text-[#795a25]"><StatusBadge tone="warning">Đang chặn bán thêm</StatusBadge>Khách có sự cố hỗ trợ chưa xử lý.</div> : null}
    </div>
  );
}
