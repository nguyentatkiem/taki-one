"use client";
/**
 * Danh sách khách hàng theo ngôn ngữ TAKI ONE (C03/D03): hero gradient + tab vòng đời, 4 KPI, bảng chọn dòng, khung xem nhanh.
 * Chỉ dùng dữ liệu của GET /customers (đã lọc quyền). Thiếu dữ liệu ghi "Chưa có".
 */
import * as React from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Briefcase, Building2, CalendarClock, ChevronRight, CircleDollarSign, ExternalLink, Layers, Mail, MapPin, Phone, Tag, Target, User, UserCheck, Users } from "lucide-react";
import { Money, type MemberLite } from "@/components/common";
import { LifecyclePill } from "@/components/g2-common";
import { dmy, timeOf } from "@/lib/format";

export interface CustomerRow { id: string; code: string; kind: string; kind_label: string; display_name: string; region: string | null; lifecycle: string; lifecycle_label: string; segment: string | null; tags: string[]; owner: MemberLite | null; primary_contact: { id: string; display_name: string; title: string | null; email: string | null; phone: string | null; verified: boolean; contact_masked: boolean } | null; open_opportunities: number; open_amount_vnd: string | null; next_action: { opportunity_id: string; code: string; text: string | null; due_at: string | null } | null; is_test: boolean; updated_at: string; link: string }
export interface CustomerSummary { total: number; by_lifecycle: Record<string, number>; persons: number; organizations: number; with_open_opportunity: number; open_amount_vnd: string | null }

const LIFECYCLE_TABS = [{ v: "", l: "Tất cả khách" }, { v: "prospect", l: "Khách tiềm năng" }, { v: "customer", l: "Khách hiện hữu" }, { v: "former", l: "Khách cũ" }];

export function CustomersHero({ lifecycle, onLifecycle, summary, actions, filters }: { lifecycle: string; onLifecycle: (v: string) => void; summary: CustomerSummary | null; actions: React.ReactNode; filters: React.ReactNode }) {
  const count = (v: string) => {
    if (!summary) return undefined;
    if (!v) return lifecycle ? undefined : summary.total;
    return lifecycle && lifecycle !== v ? undefined : summary.by_lifecycle[v] ?? 0;
  };
  return (
    <div className="relative mb-5 overflow-hidden rounded-[24px] px-5 pb-5 pt-6 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">CRM <ChevronRight className="h-4 w-4" aria-hidden /> Khách hàng</p>
          <h1 className="mt-1 text-[30px] font-extrabold leading-tight tracking-[-0.8px] sm:text-[36px]">Khách hàng</h1>
          <p className="mt-1 text-[16px] text-white/90">Hồ sơ cá nhân và doanh nghiệp theo quyền và phạm vi được cấp. Chọn một khách để xem nhanh.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
      <div className="relative mt-5">{filters}</div>
      <div role="tablist" aria-label="Vòng đời khách hàng" className="relative mt-4 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        {LIFECYCLE_TABS.map((t) => {
          const on = lifecycle === t.v, c = count(t.v);
          return (
            <button key={t.v || "all"} role="tab" type="button" aria-selected={on} onClick={() => onLifecycle(t.v)}
              className={`flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${on ? "bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]" : "text-white hover:bg-white/15"}`}>
              {t.l}{c !== undefined ? <span className={`rounded-full px-2 text-[12px] ${on ? "bg-[#e9f1ff]" : "bg-white/20"}`}>{c}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Kpi({ tone, icon, label, value, sub }: { tone: "blue" | "green" | "purple" | "orange"; icon: React.ReactNode; label: string; value: React.ReactNode; sub: React.ReactNode }) {
  const tile = { blue: "from-[#1d6bff] to-[#0aa2ff]", green: "from-[#16b364] to-[#2bd38a]", purple: "from-[#7a4cf2] to-[#a46bff]", orange: "from-[#ff8a00] to-[#ffb020]" }[tone];
  const bar = { blue: "border-t-[#1d6bff]", green: "border-t-[#16b364]", purple: "border-t-[#7a4cf2]", orange: "border-t-[#ff8a00]" }[tone];
  return (
    <div className={`flex items-center gap-4 rounded-[20px] border border-[#e3ebf7] border-t-4 ${bar} bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]`}>
      <span className={`grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-br ${tile} text-white shadow-[0_8px_18px_#0b2a6b26]`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold text-[#33415c]">{label}</p>
        <p className="text-[28px] font-extrabold leading-tight text-[#0b2a6b]">{value}</p>
        <p className="line-clamp-2 text-[13px] leading-snug text-muted">{sub}</p>
      </div>
    </div>
  );
}

export function CustomerKpis({ s }: { s: CustomerSummary }) {
  return (
    <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Kpi tone="blue" icon={<Users className="h-7 w-7" />} label="Khách theo bộ lọc" value={s.total} sub={`${s.organizations} doanh nghiệp · ${s.persons} cá nhân`} />
      <Kpi tone="green" icon={<UserCheck className="h-7 w-7" />} label="Khách hiện hữu" value={s.by_lifecycle.customer ?? 0} sub={`${s.by_lifecycle.prospect ?? 0} tiềm năng · ${s.by_lifecycle.former ?? 0} khách cũ`} />
      <Kpi tone="purple" icon={<Target className="h-7 w-7" />} label="Có cơ hội mở" value={s.with_open_opportunity} sub="Khách đang có ít nhất một cơ hội chưa đóng" />
      <Kpi tone="orange" icon={<CircleDollarSign className="h-7 w-7" />} label="Giá trị cơ hội mở" value={<Money value={s.open_amount_vnd} short empty="Chưa có" />} sub="Trước thuế, chỉ cơ hội bạn được xem" />
    </div>
  );
}

function SortTh({ label, k, sort, onSort, right }: { label: string; k: string; sort: string; onSort: (s: string) => void; right?: boolean }) {
  const active = sort.replace(/^-/, "") === k, desc = sort.startsWith("-");
  const next = active ? (desc ? k : `-${k}`) : `-${k}`;
  return (
    <th className={`px-3 py-2.5 font-semibold ${right ? "text-right" : ""}`} aria-sort={active ? (desc ? "descending" : "ascending") : "none"}>
      <button type="button" onClick={() => onSort(next)} className={`inline-flex items-center gap-1 hover:text-[#0755ec] ${active ? "text-[#0755ec]" : ""}`}>
        {label}{active ? (desc ? <ArrowDown className="h-3.5 w-3.5" aria-hidden /> : <ArrowUp className="h-3.5 w-3.5" aria-hidden />) : null}
      </button>
    </th>
  );
}

export function CustomerTable({ rows, selected, onSelect, sort, onSort, footer }: { rows: CustomerRow[]; selected: string | null; onSelect: (id: string) => void; sort: string; onSort: (s: string) => void; footer: React.ReactNode }) {
  return (
    <section className="rounded-[22px] border border-[#e3ebf7] bg-white p-5 shadow-[0_8px_24px_#0b2a6b0f]">
      <header className="mb-4 flex items-start gap-3">
        <Users className="mt-0.5 h-6 w-6 text-[#0755ec]" aria-hidden />
        <div><h2 className="text-[19px] font-bold text-[#0b2a6b]">Danh sách khách hàng</h2><p className="text-[13.5px] text-muted">Bấm một dòng để xem nhanh; bấm tên để mở hồ sơ 360.</p></div>
      </header>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-[14px]">
          <caption className="sr-only">Danh sách khách hàng</caption>
          <thead>
            <tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c] [&>th:first-child]:rounded-l-xl [&>th:last-child]:rounded-r-xl">
              <SortTh label="Khách hàng" k="display_name" sort={sort} onSort={onSort} />
              <th className="px-3 py-2.5 font-semibold">Phụ trách</th>
              <th className="px-3 py-2.5 font-semibold">Vòng đời</th>
              <SortTh label="Cơ hội mở" k="open_amount" sort={sort} onSort={onSort} right />
              <SortTh label="Cập nhật" k="updated_at" sort={sort} onSort={onSort} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const on = selected === r.id;
              return (
                <tr key={r.id} onClick={() => onSelect(r.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(r.id); } }} tabIndex={0} aria-selected={on}
                  className={`cursor-pointer border-b border-[#eef2f8] outline-none last:border-0 hover:bg-[#f7faff] focus-visible:bg-[#eef4ff] ${on ? "bg-[#eef4ff] shadow-[inset_0_0_0_2px_#2f6bff]" : ""}`}>
                  <td className="px-3 py-3">
                    <span className="flex items-start gap-2.5">
                      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${r.kind === "organization" ? "bg-[#e9f1ff] text-[#0755ec]" : "bg-[#f1edff] text-[#6a3fe0]"}`}>{r.kind === "organization" ? <Building2 className="h-5 w-5" aria-label="Doanh nghiệp" /> : <User className="h-5 w-5" aria-label="Cá nhân" />}</span>
                      <span className="min-w-0">
                        <Link href={r.link} onClick={(e) => e.stopPropagation()} className="block font-semibold text-[#0b2a6b] hover:text-[#0755ec]">{r.display_name}</Link>
                        <span className="block text-[12.5px] text-muted">{r.code}{r.region ? ` · ${r.region}` : ""}{r.segment ? ` · ${r.segment}` : ""}{r.is_test ? " · Kiểm thử" : ""}</span>
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-3 text-[#33415c]">{r.owner?.display_name ?? <span className="text-muted">Chưa có</span>}</td>
                  <td className="px-3 py-3"><LifecyclePill value={r.lifecycle} labelText={r.lifecycle_label} /></td>
                  <td className="whitespace-nowrap px-3 py-3 text-right">{r.open_opportunities ? <><span className="block font-bold text-[#0b2a6b]"><Money value={r.open_amount_vnd} short /></span><span className="block text-[12px] text-muted">{r.open_opportunities} cơ hội</span></> : <span className="text-muted">0</span>}</td>
                  <td className="whitespace-nowrap px-3 py-3 text-[13px] text-muted">{dmy(r.updated_at)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3">{footer}</div>
    </section>
  );
}

function Line({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[22px_92px_minmax(0,1fr)] items-start gap-2 py-2 text-[14px]">
      <span className="mt-0.5 text-[#5a6b8c]">{icon}</span>
      <span className="text-muted">{label}</span>
      <span className="min-w-0 break-words text-[#0b2a6b]">{children}</span>
    </div>
  );
}

export function CustomerQuickView({ r }: { r: CustomerRow | null }) {
  return (
    <section className="overflow-hidden rounded-[22px] border border-[#dfe8f7] bg-white shadow-[0_12px_30px_#0b2a6b14] lg:sticky lg:top-4">
      <header className="flex items-center gap-3 px-5 py-4 text-white" style={{ background: "linear-gradient(115deg, #0b2fb0, #0667ee 70%, #05a8dc)" }}>
        {r?.kind === "organization" ? <Building2 className="h-7 w-7" aria-hidden /> : <User className="h-7 w-7" aria-hidden />}
        <div className="min-w-0"><h2 className="truncate text-[21px] font-extrabold">{r ? r.display_name : "Xem nhanh khách hàng"}</h2><p className="text-[13.5px] text-white/85">{r ? `${r.code} · ${r.kind_label}` : "Chọn một khách trong danh sách"}</p></div>
      </header>
      {r ? (
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2"><LifecyclePill value={r.lifecycle} labelText={r.lifecycle_label} />{r.is_test ? <span className="rounded-full bg-[#f2f6fd] px-2.5 py-0.5 text-[12px] font-semibold text-muted">Kiểm thử</span> : null}</div>
          <div className="rounded-2xl border border-[#e3ebf7] px-4 py-1.5 divide-y divide-[#eef2f8]">
            <Line icon={<Briefcase className="h-4 w-4" />} label="Phụ trách">{r.owner?.display_name ?? "Chưa có"}</Line>
            <Line icon={<User className="h-4 w-4" />} label="Liên hệ chính">{r.primary_contact ? <>{r.primary_contact.display_name}{r.primary_contact.title ? <span className="block text-[12.5px] text-muted">{r.primary_contact.title}</span> : null}</> : "Chưa có"}</Line>
            <Line icon={<Phone className="h-4 w-4" />} label="Điện thoại"><span className="tabular-nums">{r.primary_contact?.phone ?? "Chưa có"}</span>{r.primary_contact?.contact_masked ? " (đã che)" : ""}</Line>
            <Line icon={<Mail className="h-4 w-4" />} label="Email">{r.primary_contact?.email ?? "Chưa có"}</Line>
            <Line icon={<MapPin className="h-4 w-4" />} label="Khu vực">{r.region ?? "Chưa có"}</Line>
            <Line icon={<Layers className="h-4 w-4" />} label="Phân khúc">{r.segment ?? "Chưa có"}</Line>
            <Line icon={<Tag className="h-4 w-4" />} label="Thẻ">{r.tags.length ? r.tags.join(", ") : "Chưa có"}</Line>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-[#f5f8fe] px-4 py-3"><p className="text-[12.5px] font-semibold text-[#33415c]">Cơ hội mở</p><p className="text-[22px] font-extrabold text-[#0b2a6b]">{r.open_opportunities}</p></div>
            <div className="rounded-2xl bg-[#f5f8fe] px-4 py-3"><p className="text-[12.5px] font-semibold text-[#33415c]">Giá trị mở</p><p className="text-[22px] font-extrabold text-[#0b2a6b]"><Money value={r.open_amount_vnd} short empty="Chưa có" /></p></div>
          </div>
          <div className="rounded-2xl bg-[#ecfaf2] px-4 py-3 text-[#0f7a45]">
            <p className="flex items-center gap-2 text-[15px] font-bold"><CalendarClock className="h-5 w-5" aria-hidden />Bước tiếp theo</p>
            {r.next_action ? (
              <p className="mt-1 text-[13.5px]"><Link href={`/opportunities/${r.next_action.opportunity_id}`} className="font-semibold text-[#0755ec] hover:underline">{r.next_action.code}</Link> · {r.next_action.text ?? "Chưa có nội dung"}<span className="block text-[12.5px] opacity-80">{r.next_action.due_at ? `Hạn ${timeOf(r.next_action.due_at)} ${dmy(r.next_action.due_at)}` : "Chưa có hạn"}</span></p>
            ) : <p className="mt-1 text-[13.5px]">Chưa có bước tiếp theo.</p>}
          </div>
          <Link href={r.link} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-5 text-[16px] font-bold text-white shadow-[0_10px_22px_#0755ec40] hover:brightness-110"><ExternalLink className="h-5 w-5" aria-hidden />Mở hồ sơ khách hàng 360</Link>
          <p className="text-[12.5px] text-muted">Cập nhật {dmy(r.updated_at)}</p>
        </div>
      ) : <p className="px-5 py-10 text-center text-[15px] text-muted">Chọn một khách hàng để xem nhanh thông tin liên hệ, cơ hội và bước tiếp theo.</p>}
    </section>
  );
}
