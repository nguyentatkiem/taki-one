"use client";
/**
 * J02 Bản đồ từ khóa & Nội dung (bố cục TAKI ONE): hero + tab, 4 KPI, chip cụm chủ đề, bảng từ khoá, bản đồ chủ đề, tiến độ theo cụm.
 * Mọi số lấy từ API thật (/keywords, /clusters, /opportunities). Volume và độ khó là ước tính của nhà cung cấp: luôn ghi rõ.
 * Không có "cụm AI gợi ý" hay "độ phủ ước tính" tự nghĩ ra: độ phủ = từ khoá trong cụm đã có trang phụ trách / từ khoá trong cụm.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarDays, ChevronRight, FileText, Layers, Lightbulb, Network, Plus, Search, Target } from "lucide-react";
import { StatusBadge, type Column } from "@taki/design-system";
import type { Keyword, KeywordList } from "@/components/g2-keywords";
import type { Cluster, ClusterList } from "@/components/g2-clusters";
import { IntentBadge, KW_STATUS_LABEL, KW_STATUS_TONE, shortUrl } from "@/components/g2-shared";
import { number } from "@/lib/format";

const CARD = "rounded-[22px] border border-[#e3ebf7] bg-white p-5 shadow-[0_8px_24px_#0b2a6b0f]";

export function J02Hero({ actions, domain }: { actions: React.ReactNode; domain: string | null }) {
  const tab = (active: boolean) => `flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${active ? "bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]" : "text-white hover:bg-white/15"}`;
  return (
    <div className="relative overflow-hidden rounded-[24px] px-5 pb-5 pt-6 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">SEO <ChevronRight className="h-4 w-4" aria-hidden /> Từ khóa{domain ? ` · ${domain}` : ""}</p>
          <h1 className="mt-1 text-[30px] font-extrabold leading-tight tracking-[-0.8px] sm:text-[36px]">Bản đồ từ khóa & Nội dung</h1>
          <p className="mt-1 text-[16px] text-white/90">Nghiên cứu từ khóa, xây cụm chủ đề và lập kế hoạch nội dung theo website và locale.</p>
        </div>
        <div className="flex flex-wrap gap-2 [&_[data-taki-btn]]:h-11 [&_[data-taki-btn]]:rounded-xl">{actions}</div>
      </div>
      <nav aria-label="Mục từ khoá và nội dung" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        <span aria-current="page" className={tab(true)}><Search className="h-5 w-5" aria-hidden />Nghiên cứu từ khóa</span>
        <Link href="/keywords/clusters" className={tab(false)}><Layers className="h-5 w-5" aria-hidden />Cụm từ khóa</Link>
        <Link href="/topics" className={tab(false)}><Network className="h-5 w-5" aria-hidden />Bản đồ chủ đề</Link>
        <Link href="/briefs" className={tab(false)}><FileText className="h-5 w-5" aria-hidden />Brief nội dung</Link>
        <Link href="/calendar" className={tab(false)}><CalendarDays className="h-5 w-5" aria-hidden />Kế hoạch nội dung</Link>
      </nav>
    </div>
  );
}

function Kpi({ tone, icon, label, value, sub }: { tone: "blue" | "green" | "purple" | "cyan"; icon: React.ReactNode; label: string; value: React.ReactNode; sub: React.ReactNode }) {
  const tile = { blue: "from-[#1d6bff] to-[#0aa2ff]", green: "from-[#16b364] to-[#2bd38a]", purple: "from-[#7a4cf2] to-[#a46bff]", cyan: "from-[#06a6c9] to-[#22d3ee]" }[tone];
  return (
    <div className="flex items-center gap-4 rounded-[20px] border border-[#e3ebf7] bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f]">
      <span className={`grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-br ${tile} text-white shadow-[0_8px_18px_#0b2a6b26]`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold text-[#33415c]">{label}</p>
        <p className="text-[30px] font-extrabold leading-tight text-[#0b2a6b]">{value}</p>
        <p className="line-clamp-2 text-[13px] leading-snug text-muted">{sub}</p>
      </div>
    </div>
  );
}

/** Độ phủ = từ khoá trong cụm đã gán trang phụ trách / tổng từ khoá trong cụm. */
export function coverageOf(clusters: Cluster[]) {
  const members = clusters.flatMap((c) => c.members);
  const mapped = members.filter((m) => m.mapped_url).length;
  return { mapped, total: members.length, pct: members.length ? Math.round((mapped / members.length) * 100) : null };
}

export function J02Kpis({ data, clusters, opps }: { data: KeywordList; clusters: ClusterList | null; opps: { open: number; needs_review: number } | null }) {
  const s = data.summary;
  const cov = clusters ? coverageOf(clusters.clusters) : null;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Kpi tone="blue" icon={<Target className="h-7 w-7" />} label="Tổng từ khóa" value={number(s.total_in_site)} sub={`${number(s.with_volume)} có volume ước tính · ${number(s.without_volume)} N/A${s.filtered !== s.total_in_site ? ` · ${number(s.filtered)} trong bộ lọc` : ""}`} />
      <Kpi tone="green" icon={<Layers className="h-7 w-7" />} label="Cụm chủ đề" value={number(s.clusters)} sub={`${number(s.unclustered)} từ khoá chưa vào cụm`} />
      <Kpi tone="purple" icon={<Lightbulb className="h-7 w-7" />} label="Cơ hội đang mở" value={opps ? number(opps.open) : "Chưa có"} sub={opps ? `${number(opps.needs_review)} cần review · nội dung, kỹ thuật, liên kết` : "Không đọc được danh sách cơ hội"} />
      <Kpi tone="cyan" icon={<Network className="h-7 w-7" />} label="Độ phủ trang phụ trách" value={cov?.pct === null || !cov ? "Chưa có" : `${cov.pct}%`} sub={cov && cov.total ? `${cov.mapped}/${cov.total} từ khoá trong cụm đã có URL đích` : "Chưa có từ khoá trong cụm"} />
    </div>
  );
}

const CHIP_TONES = ["bg-[#2f6bff] text-white", "bg-[#a78bfa] text-white", "bg-[#5eead4] text-[#064e45]", "bg-[#fbbf24] text-[#5a3b00]", "bg-[#f472b6] text-white", "bg-[#38bdf8] text-[#05324a]"];

export function ClusterChips({ clusters, active, onPick, counts }: { clusters: { id: string; name: string }[]; active: string; onPick: (id: string) => void; counts: Record<string, number> }) {
  return (
    <div className={`${CARD} flex flex-wrap items-center gap-2 py-4`}>
      <span className="mr-1 flex items-center gap-2 text-[17px] font-bold text-[#0b2a6b]"><Layers className="h-5 w-5 text-[#0755ec]" aria-hidden />Cụm chủ đề</span>
      <button type="button" onClick={() => onPick("")} aria-pressed={!active} className={`h-9 rounded-full px-4 text-[14px] font-semibold ${!active ? "bg-[#0b2a6b] text-white" : "bg-[#eef3fb] text-[#33415c] hover:bg-[#e2eafa]"}`}>Tất cả</button>
      {clusters.map((c, i) => (
        <button key={c.id} type="button" onClick={() => onPick(active === c.id ? "" : c.id)} aria-pressed={active === c.id}
          className={`h-9 rounded-full px-4 text-[14px] font-semibold transition ${CHIP_TONES[i % CHIP_TONES.length]} ${active && active !== c.id ? "opacity-45" : ""} ${active === c.id ? "ring-2 ring-[#0b2a6b] ring-offset-2" : ""}`}>
          {c.name}{counts[c.id] !== undefined ? ` (${counts[c.id]})` : ""}
        </button>
      ))}
      <button type="button" onClick={() => onPick("none")} aria-pressed={active === "none"} className={`h-9 rounded-full border border-dashed border-[#9db4dc] px-4 text-[14px] font-semibold ${active === "none" ? "bg-[#0b2a6b] text-white" : "text-[#33415c] hover:bg-[#f3f7ff]"}`}>Chưa vào cụm</button>
      <Link href="/keywords/clusters" className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-full border border-[#d6e2f5] px-4 text-[14px] font-semibold text-[#33415c] hover:bg-[#f3f7ff]"><Plus className="h-4 w-4" aria-hidden />Quản lý cụm</Link>
    </div>
  );
}

function difficultyTone(v: number) {
  if (v < 40) return "bg-[#dcfce7] text-[#166534]";
  if (v < 60) return "bg-[#fef3c7] text-[#92400e]";
  return "bg-[#ffe4e6] text-[#9f1239]";
}

/** Thứ tự cột theo ảnh J02; giữ các cột cũ ở dạng ẩn được. */
export function j02Columns(base: Column<Keyword>[]): Column<Keyword>[] {
  const by = Object.fromEntries(base.map((c) => [c.key, c]));
  const pick = (k: string, patch: Partial<Column<Keyword>> = {}) => (by[k] ? [{ ...by[k], ...patch }] : []);
  return [
    ...pick("text", { header: "Từ khóa" }),
    ...pick("volume_point", { header: <span>Lượt tìm kiếm<span className="block text-[11px] font-normal normal-case">ước tính/tháng</span></span> }),
    ...pick("intent", { header: "Ý định tìm kiếm" }),
    ...pick("current_position", { header: <span>Thứ hạng<span className="block text-[11px] font-normal normal-case">vị trí GSC</span></span>, defaultHidden: false, cell: (k) => (k.current_position === null ? <span className="text-muted">Chưa có</span> : <span className="font-semibold text-[#0b2a6b]">#{k.current_position.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}</span>) }),
    { key: "difficulty", header: <span>Độ khó<span className="block text-[11px] font-normal normal-case">0–100, ước tính</span></span>, align: "center", hideable: true, cell: (k) => (k.difficulty.value === null ? <span className="text-muted">N/A</span> : <span title={k.difficulty.source ?? undefined} className={`inline-block min-w-[40px] rounded-lg px-2 py-0.5 text-center text-[13px] font-bold ${difficultyTone(k.difficulty.value)}`}>{k.difficulty.value}</span>) },
    ...pick("mapped_url", { header: "Trang phụ trách", hideable: false, cell: (k) => (k.mapped_url ? <a href={k.mapped_url} target="_blank" rel="noopener noreferrer" className="text-[13px] font-medium text-[#0755ec] hover:underline" onClick={(e) => e.stopPropagation()}>{shortUrl(k.mapped_url)}</a> : <span className="text-[13px] text-muted">Chưa gán</span>) }),
    ...pick("cluster"),
    ...pick("status", { cell: (k) => <StatusBadge tone={KW_STATUS_TONE[k.status] ?? "neutral"}>{KW_STATUS_LABEL[k.status] ?? k.status}</StatusBadge> }),
    ...pick("priority_score", { defaultHidden: true }),
    ...pick("source", { defaultHidden: true }),
    ...pick("locale", { hideable: true, defaultHidden: true }),
    ...pick("business_fit")
  ];
}

const NODE_TONES = ["from-[#e0ecff] to-[#f2f7ff] text-[#1d4ed8]", "from-[#ede5ff] to-[#f7f3ff] text-[#6d28d9]", "from-[#d9fbf3] to-[#effdf9] text-[#0f766e]", "from-[#fff1d6] to-[#fff9ec] text-[#b45309]", "from-[#ffe4f1] to-[#fff3f8] text-[#be185d]", "from-[#dcf4ff] to-[#f0fbff] text-[#0369a1]"];

/** Bản đồ chủ đề: gốc là website, nhánh là các cụm thật (số từ khoá, volume ước tính, intent chính). */
export function PillarMap({ state, domain, onPick }: { state: { data: ClusterList | null; error: { message: string } | null; loading: boolean }; domain: string | null; onPick: (id: string) => void }) {
  const list = [...(state.data?.clusters ?? [])].sort((a, b) => b.total_volume - a.total_volume);
  const total = list.reduce((n, c) => n + c.keyword_count, 0);
  return (
    <section className={CARD}>
      <h2 className="text-[20px] font-bold text-[#0b2a6b]">Bản đồ chủ đề</h2>
      <p className="mb-4 text-[13.5px] text-muted">Website và các cụm chủ đề đang hoạt động, xếp theo volume ước tính.</p>
      {state.error ? <p className="rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được cụm: {state.error.message}</p>
        : state.loading && !state.data ? <div className="h-48 animate-pulse rounded-xl bg-[#f2f6fd]" />
        : !list.length ? <p className="py-6 text-center text-[15px] text-muted">Chưa có cụm chủ đề.</p> : (
        <div className="grid grid-cols-1 items-center gap-4 sm:grid-cols-[150px_minmax(0,1fr)]">
          <div className="rounded-[20px] bg-gradient-to-br from-[#0b3fd6] to-[#0a8cff] p-4 text-center text-white shadow-[0_12px_26px_#0755ec40]">
            <Network className="mx-auto h-8 w-8" aria-hidden />
            <p className="mt-2 text-[15px] font-bold leading-snug">{domain ?? "Website"}</p>
            <p className="mt-2 inline-block rounded-full bg-white/20 px-2.5 py-0.5 text-[12px] font-semibold">{list.length} cụm · {total} từ khoá</p>
          </div>
          <ul className="relative space-y-2 border-l-2 border-[#c9d9f5] pl-4">
            {list.map((c, i) => (
              <li key={c.id} className="relative">
                <span className="absolute -left-[22px] top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full bg-[#2f6bff]" aria-hidden />
                <button type="button" onClick={() => onPick(c.id)} className={`flex w-full items-center justify-between gap-2 rounded-2xl bg-gradient-to-r ${NODE_TONES[i % NODE_TONES.length]} px-3.5 py-2.5 text-left shadow-[0_4px_12px_#0b2a6b0d] hover:brightness-[0.98]`}>
                  <span className="min-w-0"><span className="block truncate text-[14.5px] font-bold">{c.name}</span><span className="text-[12px] text-[#4b5b78]">{c.keyword_count} từ khoá · {number(c.total_volume)} lượt ước tính</span></span>
                  <IntentBadge intent={c.intent} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Link href="/topics" className="mt-4 inline-flex items-center gap-1 text-[14px] font-semibold text-[#0755ec] hover:underline">Mở bản đồ chủ đề đầy đủ <ChevronRight className="h-4 w-4" aria-hidden /></Link>
    </section>
  );
}

const DOC_LABEL: Record<string, string> = { brief: "Brief", content: "Bài viết", url: "URL" };
const DOC_STATE: Record<string, string> = { draft: "nháp", approved: "đã duyệt", drafting: "đang viết", in_review: "đang review", review: "đang review", scheduled: "đã lên lịch", published: "đã đăng", rejected: "bị trả lại" };

/** Tiến độ theo cụm: từ khoá đã có trang phụ trách + brief/bài viết thật gắn với cụm. */
export function ClusterProgress({ state }: { state: { data: ClusterList | null } }) {
  const list = [...(state.data?.clusters ?? [])].sort((a, b) => b.keyword_count - a.keyword_count);
  if (!state.data) return null;
  return (
    <section className={CARD}>
      <h2 className="text-[20px] font-bold text-[#0b2a6b]">Tiến độ nội dung theo cụm</h2>
      <p className="mb-3 text-[13.5px] text-muted">Thanh = từ khoá trong cụm đã có trang phụ trách. Nhãn = brief, bài viết, URL đang gắn với cụm.</p>
      <ul className="space-y-2.5">
        {list.map((c) => {
          const mapped = c.members.filter((m) => m.mapped_url).length;
          const pct = c.keyword_count ? Math.round((mapped / c.keyword_count) * 100) : 0;
          const docs = c.affected.filter((a) => a.type !== "url");
          return (
            <li key={c.id}>
              <Link href={`/keywords/clusters?id=${c.id}`} className="block rounded-2xl border border-[#e3ebf7] px-4 py-3 hover:bg-[#f7faff]">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[14.5px] font-bold text-[#0b2a6b]">{c.name}</span>
                  <span className="shrink-0 text-[13px] text-[#33415c]">{mapped}/{c.keyword_count} từ khoá · <span className="font-bold">{pct}%</span></span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#e6edf8]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Độ phủ ${c.name}`}><div className="h-full rounded-full bg-gradient-to-r from-[#0b3fd6] to-[#22b8f0]" style={{ width: `${pct}%` }} /></div>
                <p className="mt-1.5 text-[12.5px] text-muted">{docs.length ? docs.map((d) => `${DOC_LABEL[d.type] ?? d.type} ${DOC_STATE[d.state] ?? d.state}`).join(" · ") : "Chưa có brief hoặc bài viết gắn với cụm"}</p>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
