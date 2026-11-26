"use client";
/**
 * F01 Đội ngũ và Hiệu suất (bố cục TAKI ONE): hero + tab, 4 KPI, bảng điểm KPI theo đơn vị, tiến độ mục tiêu quý,
 * cơ cấu nguồn lực, hồ sơ chờ duyệt, khung "Điểm cần chú ý". Số liệu chỉ lấy từ API: /overview, /people-analytics,
 * /scorecards, /objectives. Không có chỉ số AI giả; nhóm dưới ngưỡng riêng tư bị gộp như trang Tổng quan.
 */
import * as React from "react";
import Link from "next/link";
import { AlertCircle, BarChart3, CheckCircle2, ChevronRight, ClipboardList, Info, LayoutGrid, Layers, PieChart, Target, TrendingUp, Users, Wallet } from "lucide-react";
import { useApi, qs } from "@/lib/api";
import { num, pct } from "@/components/g7-common";

export type F01Tab = "overview" | "costs";

export interface F01Overview {
  period: string;
  privacy_threshold: number;
  headcount: { value: number; prev: number; delta: number; change: string | null; as_of: string };
  fte: { value: string };
  exceptions: { open: number; prev_open: number; delta: number; href: string };
  kpi_coverage: { value: string | null; numerator: number; denominator: number; reason_null: string | null };
  unit_mix: { rows: { unit_id: string; name: string; headcount: number; share: string | null; suppressed: boolean }[]; total: number; suppressed_groups: number };
  approvals: { total: number; groups: { key: string; label: string; description: string; href: string; count: number }[] };
  priorities: { key: string; tone: "danger" | "warning" | "info" | "success"; title: string; detail: string; href: string }[];
}
interface Analytics { turnover: { exits: number; hires: number; value: string | null; reason_null: string | null } }
interface Scorecard { id: string; unit_id: string | null; unit_name: string | null; final_score: string | null; score_status: "final" | "incomplete" | "provisional"; missing_metrics: string[] }
interface ScoreResp { items: Scorecard[]; summary: { total: number; final_count: number; incomplete_count: number; provisional_count: number } }
interface Objective { id: string; title: string; level: string; unit_name: string | null; status: string; progress: string | null; health: string | null; key_results: unknown[] }
interface ObjResp { summary: { period: string; expected_progress: string | null; objectives: number; active: number }; items: Objective[] }

const quarterOf = (p: string) => `${p.slice(0, 4)}-Q${Math.floor((Number(p.slice(5, 7)) - 1) / 3) + 1}`;
const monthLabel = (p: string) => `Tháng ${Number(p.slice(5, 7))}, ${p.slice(0, 4)}`;

export function F01Hero({ tab, onTab, period, controls }: { tab: F01Tab; onTab: (t: F01Tab) => void; period: string; controls: React.ReactNode }) {
  const item = (active: boolean) => `flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${active ? "bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]" : "text-white hover:bg-white/15"}`;
  return (
    <div className="relative overflow-hidden rounded-[24px] px-5 pb-5 pt-6 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">Nhân sự <ChevronRight className="h-4 w-4" aria-hidden /> {monthLabel(period)}</p>
          <h1 className="mt-1 text-[30px] font-extrabold leading-tight tracking-[-0.8px] sm:text-[36px]">Đội ngũ & Hiệu suất</h1>
          <p className="mt-1 text-[16px] text-white/90">Tổng quan nhân sự, hiệu suất và nguồn lực toàn doanh nghiệp.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 [&_select]:h-11 [&_select]:rounded-xl [&_select]:border-white/60 [&_select]:bg-white [&_select]:font-semibold [&_select]:text-[#0b2a6b]">{controls}</div>
      </div>
      <div role="tablist" aria-label="Mục nhân sự" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        <button role="tab" type="button" aria-selected={tab === "overview"} onClick={() => onTab("overview")} className={item(tab === "overview")}><LayoutGrid className="h-5 w-5" aria-hidden />Tổng quan</button>
        <Link href="/performance/scorecards" className={item(false)}><BarChart3 className="h-5 w-5" aria-hidden />Hiệu suất</Link>
        <Link href="/performance/strategy" className={item(false)}><Target className="h-5 w-5" aria-hidden />Mục tiêu</Link>
        <Link href="/employees" className={item(false)}><Users className="h-5 w-5" aria-hidden />Đội ngũ</Link>
        <button role="tab" type="button" aria-selected={tab === "costs"} onClick={() => onTab("costs")} className={item(tab === "costs")}><Wallet className="h-5 w-5" aria-hidden />Chi phí & cơ cấu</button>
      </div>
    </div>
  );
}

function Kpi({ tone, icon, label, value, sub, href }: { tone: "blue" | "green" | "purple" | "cyan"; icon: React.ReactNode; label: string; value: React.ReactNode; sub: React.ReactNode; href?: string }) {
  const tile = { blue: "from-[#1d6bff] to-[#0aa2ff]", green: "from-[#16b364] to-[#2bd38a]", purple: "from-[#7a4cf2] to-[#a46bff]", cyan: "from-[#00a3c4] to-[#2bd3e0]" }[tone];
  const bar = { blue: "border-t-[#1d6bff]", green: "border-t-[#16b364]", purple: "border-t-[#7a4cf2]", cyan: "border-t-[#00a3c4]" }[tone];
  const body = (
    <div className={`flex h-full items-center gap-4 rounded-[20px] border border-[#e3ebf7] border-t-4 ${bar} bg-white p-4 shadow-[0_8px_24px_#0b2a6b0f] ${href ? "transition hover:shadow-[0_10px_28px_#0b2a6b1f]" : ""}`}>
      <span className={`grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-br ${tile} text-white shadow-[0_8px_18px_#0b2a6b26]`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold text-[#33415c]">{label}</p>
        <p className="text-[30px] font-extrabold leading-tight text-[#0b2a6b]">{value}</p>
        <p className="line-clamp-2 text-[13px] leading-snug text-muted">{sub}</p>
      </div>
    </div>
  );
  return href ? <Link href={href} className="block">{body}</Link> : body;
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

const delta = (v: number, unit: string, invert = false) => {
  if (v === 0) return <>Không đổi so với tháng trước</>;
  const good = invert ? v < 0 : v > 0;
  return <span className={good ? "text-[#0f7a45]" : "text-[#c0262d]"}>{v > 0 ? "↑ +" : "↓ "}{v} {unit} so với tháng trước</span>;
};

/** Màu ô theo điểm KPI (chỉ là dải hiển thị, không phải xếp loại). */
function heat(v: number | null): string {
  if (v === null) return "bg-[#f2f4f8] text-muted";
  if (v >= 105) return "bg-[#1d6bff] text-white";
  if (v >= 100) return "bg-[#5aa2ff] text-white";
  if (v >= 90) return "bg-[#aee3f0] text-[#0b2a6b]";
  return "bg-[#ffd9dc] text-[#9b1c24]";
}

interface UnitScore { key: string; name: string; cards: number; final: number; avg: number | null; min: number | null; max: number | null; missing: Record<string, number>; suppressed: boolean }

function groupScores(items: Scorecard[], threshold: number): UnitScore[] {
  const map = new Map<string, Scorecard[]>();
  for (const c of items) {
    const k = c.unit_id ?? "none";
    map.set(k, [...(map.get(k) ?? []), c]);
  }
  const rows: UnitScore[] = [];
  const small: Scorecard[] = [];
  for (const [k, list] of map) {
    if (list.length < threshold) { small.push(...list); continue; }
    rows.push(summarize(k, list[0].unit_name ?? "Chưa gán đơn vị", list, false));
  }
  if (small.length) rows.push(summarize("_small", `Các nhóm dưới ${threshold} người (đã gộp)`, small, true));
  return rows.sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1));
}
function summarize(key: string, name: string, list: Scorecard[], suppressed: boolean): UnitScore {
  const scores = list.filter((c) => c.score_status === "final" && c.final_score !== null).map((c) => Number(c.final_score));
  const missing: Record<string, number> = {};
  for (const c of list) for (const m of c.missing_metrics) missing[m] = (missing[m] ?? 0) + 1;
  return {
    key, name, suppressed, cards: list.length, final: scores.length,
    avg: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
    min: scores.length && !suppressed ? Math.min(...scores) : null,
    max: scores.length && !suppressed ? Math.max(...scores) : null,
    missing
  };
}

export function F01Workspace({ d, period, unitId }: { d: F01Overview; period: string; unitId: string | null }) {
  const sc = useApi<ScoreResp>(`/scorecards${qs({ period, unit_id: unitId, limit: 200 })}`);
  const obj = useApi<ObjResp>(`/objectives${qs({ period: quarterOf(period) })}`);
  const an = useApi<Analytics>(`/people-analytics${qs({ period, unit_id: unitId })}`);
  const [sel, setSel] = React.useState<string | null>(null);
  const units = React.useMemo(() => (sc.data ? groupScores(sc.data.items, d.privacy_threshold) : []), [sc.data, d.privacy_threshold]);
  const allFinal = (sc.data?.items ?? []).filter((c) => c.score_status === "final" && c.final_score !== null).map((c) => Number(c.final_score));
  const avgAll = allFinal.length ? allFinal.reduce((a, b) => a + b, 0) / allFinal.length : null;
  const unit = units.find((u) => u.key === sel) ?? null;
  const t = an.data?.turnover;

  return (
    <>
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi tone="blue" icon={<Users className="h-7 w-7" />} label="Tổng nhân sự" value={d.headcount.value} sub={delta(d.headcount.delta, "người")} href="/employees" />
        <Kpi tone="green" icon={<CheckCircle2 className="h-7 w-7" />} label="Thẻ KPI đủ dữ liệu" value={pct(d.kpi_coverage.value, 0)} sub={d.kpi_coverage.value === null ? d.kpi_coverage.reason_null ?? "Chưa có" : `${d.kpi_coverage.numerator}/${d.kpi_coverage.denominator} thẻ của kỳ`} href="/performance/scorecards" />
        <Kpi tone="purple" icon={<TrendingUp className="h-7 w-7" />} label="Điểm KPI bình quân" value={avgAll === null ? (sc.loading ? "…" : "Chưa có") : num(avgAll, 1)} sub={allFinal.length ? `Trên ${allFinal.length} thẻ đã chốt điểm · 100 là đạt mục tiêu thẻ` : "Chưa có thẻ chốt điểm trong kỳ"} href="/performance/scorecards" />
        <Kpi tone="cyan" icon={<ClipboardList className="h-7 w-7" />} label="Hồ sơ công cần xử lý" value={d.exceptions.open} sub={delta(d.exceptions.delta, "hồ sơ", true)} href={d.exceptions.href} />
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px] 2xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-5">
          <div className="grid grid-cols-1 gap-5 2xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            <Panel icon={<BarChart3 className="h-6 w-6" />} title="Hiệu suất theo đơn vị" subtitle={`Điểm KPI bình quân thẻ đã chốt · ${monthLabel(period)}. Bấm một dòng để xem chi tiết.`}>
              {sc.error ? <p className="rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được thẻ KPI: {sc.error.message}</p> : sc.loading && !sc.data ? <div className="h-48 animate-pulse rounded-xl bg-[#f2f6fd]" /> : units.length ? (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[520px] text-[14px]">
                      <caption className="sr-only">Điểm KPI theo đơn vị</caption>
                      <thead><tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c]"><th className="rounded-l-xl px-3 py-2.5 font-semibold">Đơn vị</th><th className="px-3 py-2.5 text-right font-semibold">Thẻ KPI</th><th className="px-3 py-2.5 text-right font-semibold">Đã chốt</th><th className="px-3 py-2.5 text-center font-semibold">Bình quân</th><th className="px-3 py-2.5 text-center font-semibold">Thấp nhất</th><th className="rounded-r-xl px-3 py-2.5 text-center font-semibold">Cao nhất</th></tr></thead>
                      <tbody>
                        {units.map((u) => (
                          <tr key={u.key} tabIndex={0} aria-selected={sel === u.key} onClick={() => setSel(u.key)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSel(u.key); } }}
                            className={`cursor-pointer border-b border-[#eef2f8] outline-none last:border-0 hover:bg-[#f7faff] focus-visible:bg-[#eef4ff] ${sel === u.key ? "bg-[#eef4ff] shadow-[inset_0_0_0_2px_#2f6bff]" : ""}`}>
                            <td className="px-3 py-2.5 font-semibold text-[#0b2a6b]">{u.name}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{u.cards}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{u.final}</td>
                            {[u.avg, u.min, u.max].map((v, i) => <td key={i} className="px-1.5 py-1.5"><span className={`block rounded-lg px-2 py-1.5 text-center font-bold tabular-nums ${heat(v)}`}>{v === null ? (u.suppressed && i ? "Ẩn" : "Chưa có") : num(v, 1)}</span></td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-muted">
                    {[["bg-[#1d6bff]", "≥ 105"], ["bg-[#5aa2ff]", "100 – dưới 105"], ["bg-[#aee3f0]", "90 – dưới 100"], ["bg-[#ffd9dc]", "dưới 90"]].map(([c, l]) => <span key={l} className="inline-flex items-center gap-1.5"><span className={`h-3 w-3 rounded ${c}`} />{l}</span>)}
                  </div>
                  <p className="mt-2 text-[12.5px] text-muted">Chỉ kỳ có thẻ KPI mới có điểm; hệ thống chưa lưu thẻ KPI các tháng trước nên chưa vẽ được xu hướng theo tháng.</p>
                </>
              ) : <p className="py-6 text-center text-[15px] text-muted">Chưa có thẻ KPI trong kỳ và phạm vi đang chọn.</p>}
            </Panel>

            <Panel icon={<Target className="h-6 w-6" />} title="Tiến độ mục tiêu trọng tâm" subtitle={obj.data ? `Mục tiêu ${obj.data.summary.period.replace("-", " ")} · tiến độ kỳ vọng hôm nay ${pct(obj.data.summary.expected_progress, 0)}` : "Mục tiêu theo quý"}
              actions={<Link href="/performance/strategy" className="text-[14px] font-semibold text-[#0755ec] hover:underline">Xem tất cả →</Link>}>
              {obj.error ? <p className="rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được mục tiêu: {obj.error.message}</p> : obj.loading && !obj.data ? <div className="h-48 animate-pulse rounded-xl bg-[#f2f6fd]" /> : obj.data?.items.length ? (
                <ul className="space-y-3.5">
                  {obj.data.items.filter((o) => o.status !== "draft").slice(0, 5).map((o) => {
                    const p = o.progress === null ? null : Math.max(0, Math.min(1, Number(o.progress)));
                    const exp = obj.data?.summary.expected_progress ? Number(obj.data.summary.expected_progress) : null;
                    const behind = p !== null && exp !== null && p < exp;
                    return (
                      <li key={o.id}>
                        <div className="flex items-baseline justify-between gap-3"><p className="min-w-0 text-[14.5px] font-semibold text-[#0b2a6b]">{o.title}<span className="block text-[12px] font-normal text-muted">{o.unit_name ?? "Chưa gán đơn vị"} · {o.key_results.length} kết quả then chốt</span></p><span className={`shrink-0 rounded-lg px-2 py-0.5 text-[13px] font-bold ${p === null ? "bg-[#f2f4f8] text-muted" : behind ? "bg-[#fff4e5] text-[#8a4b00]" : "bg-[#e9f1ff] text-[#0755ec]"}`}>{p === null ? "Chưa có" : pct(p, 0)}</span></div>
                        <div className="relative mt-1.5 h-2.5 rounded-full bg-[#e8eef8]">
                          {p !== null ? <div className={`h-2.5 rounded-full ${behind ? "bg-[#ffb020]" : "bg-gradient-to-r from-[#0b3fd6] to-[#0aa2ff]"}`} style={{ width: `${p * 100}%` }} /> : null}
                          {exp !== null ? <span className="absolute -top-1 w-0.5 bg-[#0b2a6b]/50" style={{ left: `${exp * 100}%`, height: 18 }} title="Tiến độ kỳ vọng" /> : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : <p className="py-6 text-center text-[15px] text-muted">Chưa có mục tiêu cho quý này.</p>}
            </Panel>
          </div>

          <div className="grid grid-cols-1 gap-5 2xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            <Panel icon={<PieChart className="h-6 w-6" />} title="Cơ cấu nguồn lực" subtitle={`Nhân sự theo khối tại ${d.headcount.as_of.split("-").reverse().join("/")}`}>
              <MixDonut d={d} />
            </Panel>
            <Panel icon={<ClipboardList className="h-6 w-6" />} title="Hồ sơ chờ phê duyệt" subtitle={`Tổng ${d.approvals.total} hồ sơ trong phạm vi của bạn`} actions={<Link href="/approvals" className="text-[14px] font-semibold text-[#0755ec] hover:underline">Xem tất cả →</Link>}>
              {d.approvals.groups.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[420px] text-[14px]">
                    <caption className="sr-only">Hồ sơ chờ phê duyệt theo nhóm</caption>
                    <thead><tr className="bg-[#f2f6fd] text-left text-[13px] text-[#33415c]"><th className="rounded-l-xl px-3 py-2.5 font-semibold">Nhóm hồ sơ</th><th className="px-3 py-2.5 text-right font-semibold">Số hồ sơ</th><th className="rounded-r-xl px-3 py-2.5 font-semibold"><span className="sr-only">Mở</span></th></tr></thead>
                    <tbody>
                      {d.approvals.groups.map((g) => (
                        <tr key={g.key} className="border-b border-[#eef2f8] last:border-0">
                          <td className="px-3 py-2.5"><span className="block font-semibold text-[#0b2a6b]">{g.label}</span><span className="block text-[12.5px] text-muted">{g.description}</span></td>
                          <td className="px-3 py-2.5 text-right"><span className="rounded-lg bg-[#fff4e5] px-2 py-0.5 font-bold text-[#8a4b00]">{g.count}</span></td>
                          <td className="px-3 py-2.5 text-right"><Link href={g.href} className="whitespace-nowrap text-[13.5px] font-semibold text-[#0755ec] hover:underline">Xử lý →</Link></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="py-6 text-center text-[15px] text-muted">Không có hồ sơ chờ duyệt trong phạm vi của bạn.</p>}
            </Panel>
          </div>
        </div>

        <aside className="min-w-0">
          <section className="overflow-hidden rounded-[22px] text-white shadow-[0_14px_34px_#0755ec40] lg:sticky lg:top-4" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd66, transparent 55%), linear-gradient(160deg, #0b2fb0, #0667ee 70%, #05a8dc)" }}>
            <header className="flex items-center gap-3 px-5 pb-2 pt-5"><Layers className="h-7 w-7" aria-hidden /><div><h2 className="text-[21px] font-extrabold">{unit ? unit.name : "Điểm cần chú ý"}</h2><p className="text-[13.5px] text-white/85">{unit ? "Chi tiết thẻ KPI của đơn vị trong kỳ" : "Lấy từ ngoại lệ công, thẻ KPI và bảng lương của kỳ"}</p></div></header>
            <div className="space-y-2.5 px-4 pb-4">
              {unit ? <UnitDetail u={unit} onClose={() => setSel(null)} /> : (
                <>
                  {d.priorities.length ? d.priorities.map((p) => (
                    <Link key={p.key} href={p.href} className="flex gap-3 rounded-2xl bg-white/12 p-3.5 backdrop-blur transition hover:bg-white/20">
                      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${p.tone === "danger" ? "bg-[#ff5a63]" : p.tone === "warning" ? "bg-[#ffb020]" : "bg-white/25"}`}>{p.tone === "danger" ? <AlertCircle className="h-5 w-5" aria-hidden /> : <Info className="h-5 w-5" aria-hidden />}</span>
                      <span className="min-w-0"><span className="block text-[15.5px] font-bold">{p.title}</span><span className="block text-[13px] text-white/85">{p.detail}</span></span>
                    </Link>
                  )) : <p className="rounded-2xl bg-white/12 p-4 text-[14px]">Không có việc ưu tiên trong kỳ.</p>}
                  <div className="rounded-2xl bg-white/12 p-3.5 text-[13.5px]">
                    <p className="font-bold">Biến động nhân sự trong kỳ</p>
                    <p className="text-white/90">{t ? `${t.hires} người vào, ${t.exits} người nghỉ · tỷ lệ nghỉ việc ${t.value === null ? (t.reason_null ?? "Chưa có") : pct(t.value, 1)}` : an.error ? "Chưa có quyền xem phân tích nhân sự" : "Đang tải…"}</p>
                  </div>
                </>
              )}
              <Link href="/employees" className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-white text-[16px] font-bold text-[#0755ec] shadow-[0_8px_20px_#00205533] hover:bg-[#f0f5ff]"><Users className="h-5 w-5" aria-hidden />Xem đội ngũ</Link>
              <Link href="/approvals" className="flex h-12 items-center justify-center gap-2 rounded-2xl border-[1.5px] border-white/70 bg-white/10 text-[16px] font-bold text-white hover:bg-white/20"><CheckCircle2 className="h-5 w-5" aria-hidden />Mở hộp phê duyệt</Link>
              <p className="flex items-start gap-2 px-1 text-[12px] text-white/80"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />KPI không tự quyết định lương hoặc kỷ luật; không suy ra hiệu suất từ thời gian online.</p>
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}

function UnitDetail({ u, onClose }: { u: UnitScore; onClose: () => void }) {
  const missing = Object.entries(u.missing).sort((a, b) => b[1] - a[1]);
  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        {[["Thẻ KPI", String(u.cards)], ["Đã chốt", String(u.final)], ["Bình quân", u.avg === null ? "Chưa có" : num(u.avg, 1)]].map(([l, v]) => <div key={l} className="rounded-2xl bg-white/15 p-3 text-center"><p className="text-[12px] text-white/80">{l}</p><p className="text-[20px] font-extrabold">{v}</p></div>)}
      </div>
      <div className="rounded-2xl bg-white/12 p-3.5 text-[13.5px]">
        <p className="font-bold">Chỉ số còn thiếu dữ liệu</p>
        {missing.length ? <ul className="mt-1 space-y-0.5 text-white/90">{missing.slice(0, 5).map(([m, c]) => <li key={m}>• {m} ({c} thẻ)</li>)}</ul> : <p className="text-white/90">Không thẻ nào thiếu dữ liệu.</p>}
        {u.suppressed ? <p className="mt-2 text-white/80">Nhóm gộp dưới ngưỡng riêng tư: không hiện điểm thấp nhất và cao nhất.</p> : null}
      </div>
      <Link href="/performance/scorecards" className="flex h-11 items-center justify-center gap-2 rounded-2xl bg-white/15 text-[15px] font-semibold hover:bg-white/25">Mở danh sách thẻ KPI <ChevronRight className="h-4 w-4" aria-hidden /></Link>
      <button type="button" onClick={onClose} className="w-full text-center text-[13px] font-semibold text-white/85 hover:underline">← Quay lại điểm cần chú ý</button>
    </>
  );
}

const MIX_COLORS = ["#1d6bff", "#16b364", "#7a4cf2", "#00a3c4", "#ff8a00", "#e84b8a"];
function MixDonut({ d }: { d: F01Overview }) {
  const rows = d.unit_mix.rows.filter((r) => !r.suppressed && r.headcount > 0);
  const total = d.unit_mix.total;
  if (!total) return <p className="py-6 text-center text-[15px] text-muted">Chưa có nhân sự trong phạm vi.</p>;
  let acc = 0;
  const R = 52, C = 2 * Math.PI * R;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg viewBox="0 0 140 140" className="h-40 w-40 shrink-0" role="img" aria-label={`Cơ cấu nhân sự: ${rows.map((r) => `${r.name} ${r.headcount}`).join(", ")}`}>
        <circle cx="70" cy="70" r={R} fill="none" stroke="#e8eef8" strokeWidth="18" />
        {rows.map((r, i) => {
          const frac = r.headcount / total, dash = frac * C, off = -acc * C;
          acc += frac;
          return <circle key={r.unit_id} cx="70" cy="70" r={R} fill="none" stroke={MIX_COLORS[i % MIX_COLORS.length]} strokeWidth="18" strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={off} transform="rotate(-90 70 70)" />;
        })}
        <text x="70" y="68" textAnchor="middle" className="fill-[#0b2a6b]" style={{ fontSize: 26, fontWeight: 800 }}>{total}</text>
        <text x="70" y="88" textAnchor="middle" className="fill-[#5b6b85]" style={{ fontSize: 11 }}>người</text>
      </svg>
      <ul className="min-w-[200px] flex-1 space-y-2">
        {rows.map((r, i) => <li key={r.unit_id} className="flex items-center justify-between gap-3 border-b border-[#eef2f8] pb-1.5 text-[14px] last:border-0"><span className="flex items-center gap-2"><span className="h-3 w-3 rounded-full" style={{ background: MIX_COLORS[i % MIX_COLORS.length] }} />{r.name}</span><span className="font-semibold text-[#0b2a6b]">{r.headcount} · {pct(r.share, 0)}</span></li>)}
        <li className="flex justify-between pt-1 text-[13px] text-muted"><span>FTE cuối kỳ (khác số người)</span><b className="text-[#0b2a6b]">{num(d.fte.value)}</b></li>
        {d.unit_mix.suppressed_groups ? <li className="text-[12.5px] text-muted">Đã gộp {d.unit_mix.suppressed_groups} nhóm dưới {d.privacy_threshold} người.</li> : null}
      </ul>
    </div>
  );
}
