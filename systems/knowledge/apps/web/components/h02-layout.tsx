"use client";
/**
 * H02 DNA doanh nghiệp (bố cục TAKI ONE): hero + tab, cột trái 8 trụ cột, cột giữa nội dung trụ cột đang chọn (câu hỏi, tuyên bố,
 * nguồn tham chiếu), cột phải quyền của bạn, luồng duyệt và trạng thái nguồn. Mọi số lấy từ /dna và /dna/pillars/:key.
 * Không có chỉ số AI: hệ chưa có số đo nào về việc AI dùng DNA, nên khung phải chỉ nói nguồn nào là chính thức.
 */
import * as React from "react";
import Link from "next/link";
import { BookOpen, CheckCircle2, ChevronRight, CircleDashed, Clock3, Dna, Eye, FileText, GitCompareArrows, LayoutGrid, ListChecks, PenLine, ShieldCheck, TriangleAlert, UserRound } from "lucide-react";
import { LabelChip, PillarIcon, SourceDrawer, SourceLine, type Labelled, type PillarView, type StatementView } from "@/components/g3-dna";
import { TimeText } from "@/components/common";
import { useApi } from "@/lib/api";
import { dmy } from "@/lib/format";

export type H02Tab = "workspace" | "overview";

export interface H02Pillar extends PillarView { evidence: { sourced: number; verified: number; label: string } }
export interface H02Overview {
  pillars: H02Pillar[];
  totals: { questions: number; answered: number; label: string; pending_verification: number; conflict: number };
  open_conflicts: { id: string }[];
  pending_exceptions: number;
  can: { contribute: boolean; verify: boolean; manage: boolean };
  rule: string;
}
interface PillarDetail {
  pillar: PillarView;
  questions: { id: string; ordinal: number; question: string; state: Labelled; statements: StatementView[]; visible_answers: number }[];
  other_statements: StatementView[];
}

const card = "rounded-[22px] border border-[#e3ebf7] bg-white shadow-[0_8px_24px_#0b2a6b0f]";

export function H02Hero({ tab, onTab, totals, conflicts, actions }: { tab: H02Tab; onTab: (t: H02Tab) => void; totals: H02Overview["totals"] | null; conflicts: number | null; actions: React.ReactNode }) {
  const item = (on: boolean) => `flex min-h-[48px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-[15px] font-semibold transition ${on ? "bg-white text-[#0755ec] shadow-[0_6px_16px_#00205522]" : "text-white hover:bg-white/15"}`;
  return (
    <div className="relative mb-5 overflow-hidden rounded-[24px] px-5 pb-5 pt-6 text-white shadow-[0_16px_36px_#0558e52b] sm:px-8" style={{ background: "radial-gradient(ellipse at 100% 0, #00e3dd8c, transparent 58%), linear-gradient(115deg, #0b2fb0, #0667ee 62%, #05a8dc)" }}>
      <div className="pointer-events-none absolute -right-40 -top-[430px] h-[620px] w-[620px] rounded-full border-[60px] border-white/5" />
      <div className="relative flex flex-wrap items-start justify-between gap-5">
        <div className="min-w-[260px] flex-1">
          <p className="flex items-center gap-1.5 text-[14px] text-white/85">Kho tri thức <ChevronRight className="h-4 w-4" aria-hidden /> DNA doanh nghiệp</p>
          <h1 className="mt-1 text-[30px] font-extrabold leading-tight tracking-[-0.8px] sm:text-[36px]">DNA doanh nghiệp</h1>
          <p className="mt-1 text-[16px] text-white/90">Tri thức cốt lõi, định hướng và cách vận hành, mỗi tuyên bố có nguồn, người xác nhận và phạm vi.</p>
          {totals ? (
            <p className="mt-3 flex flex-wrap gap-2 text-[13.5px]">
              <span className="rounded-full bg-white/15 px-3 py-1">{totals.label}</span>
              <span className="rounded-full bg-white/15 px-3 py-1">{totals.pending_verification} tuyên bố chờ xác minh</span>
              <span className="rounded-full bg-white/15 px-3 py-1">{conflicts ?? 0} mâu thuẫn đang mở</span>
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">{actions}</div>
      </div>
      <div role="tablist" aria-label="Mục DNA" className="relative mt-5 flex gap-1 overflow-x-auto rounded-2xl border border-white/25 bg-white/10 p-1.5 backdrop-blur">
        <button role="tab" type="button" aria-selected={tab === "workspace"} onClick={() => onTab("workspace")} className={item(tab === "workspace")}><Dna className="h-5 w-5" aria-hidden />DNA doanh nghiệp</button>
        <Link href="/library" className={item(false)}><BookOpen className="h-5 w-5" aria-hidden />Kho tri thức</Link>
        <Link href="/dna/questionnaire" className={item(false)}><ListChecks className="h-5 w-5" aria-hidden />Bộ câu hỏi</Link>
        <Link href="/dna/inheritance" className={item(false)}><GitCompareArrows className="h-5 w-5" aria-hidden />Phòng ban & thương hiệu</Link>
        <button role="tab" type="button" aria-selected={tab === "overview"} onClick={() => onTab("overview")} className={item(tab === "overview")}><LayoutGrid className="h-5 w-5" aria-hidden />Tám trụ cột & mâu thuẫn{conflicts ? <span className={`rounded-full px-2 text-[12px] ${tab === "overview" ? "bg-[#e9f1ff]" : "bg-white/25"}`}>{conflicts}</span> : null}</button>
      </div>
    </div>
  );
}

function PillarList({ pillars, selected, onSelect }: { pillars: H02Pillar[]; selected: string; onSelect: (k: string) => void }) {
  return (
    <section className={`${card} p-4`}>
      <h2 className="px-1 text-[19px] font-bold text-[#0b2a6b]">Danh mục DNA</h2>
      <p className="mb-3 px-1 text-[13.5px] text-muted">Tám trụ cột tri thức doanh nghiệp</p>
      <ul className="space-y-1.5" aria-label="Tám trụ cột DNA">
        {pillars.map((p) => {
          const on = p.key === selected;
          const done = p.completeness.denominator > 0 && p.completeness.numerator === p.completeness.denominator;
          return (
            <li key={p.key}>
              <button type="button" aria-current={on ? "true" : undefined} onClick={() => onSelect(p.key)}
                className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition ${on ? "bg-[#e9f1ff] shadow-[inset_0_0_0_1.5px_#9cbcf7]" : "hover:bg-[#f5f8fe]"}`}>
                <PillarIcon pillar={p.key} className={`h-6 w-6 shrink-0 ${on ? "text-[#0755ec]" : "text-[#3a64c8]"}`} />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[15px] font-semibold ${on ? "text-[#0755ec]" : "text-[#0b2a6b]"}`}>{p.name}</span>
                  <span className="block text-[12px] text-muted">{p.completeness.numerator}/{p.completeness.denominator} câu hỏi{p.counts.conflict ? ` · ${p.counts.conflict} mâu thuẫn` : p.counts.pending ? ` · ${p.counts.pending} chờ xác minh` : ""}</span>
                </span>
                {p.counts.conflict ? <TriangleAlert className="h-4 w-4 shrink-0 text-[#c0262d]" aria-label="Có mâu thuẫn" /> : done ? <CheckCircle2 className="h-4 w-4 shrink-0 text-[#16b364]" aria-label="Đủ" /> : null}
                <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function sourcesOf(d: PillarDetail) {
  const all = [...d.questions.flatMap((q) => q.statements), ...d.other_statements];
  const map = new Map<string, { label: string; code: string; title: string; anchor: string | null; statements: string[]; stale: boolean }>();
  for (const s of all) {
    const src = s.source;
    if (!src || !src.visible) continue;
    const key = src.anchor_id ?? `${src.document_id}:${src.label}`;
    const cur = map.get(key) ?? { label: src.label, code: src.document_code, title: src.document_title, anchor: src.anchor_id, statements: [], stale: src.stale };
    cur.statements.push(s.code);
    map.set(key, cur);
  }
  return Array.from(map.values());
}

function PillarContent({ pillarKey, can, onOpenSource }: { pillarKey: string; can: H02Overview["can"]; onOpenSource: (a: string) => void }) {
  const st = useApi<PillarDetail>(`/dna/pillars/${encodeURIComponent(pillarKey)}`);
  const d = st.data;
  if (st.error) return <section className={`${card} p-5`}><p className="rounded-xl bg-[#fff4e5] px-4 py-3 text-[14px] text-[#8a4b00]">Không đọc được trụ cột: {st.error.message}</p></section>;
  if (!d) return <section className={`${card} p-5`}><div className="h-[420px] animate-pulse rounded-xl bg-[#f2f6fd]" /></section>;
  const p = d.pillar;
  const srcs = sourcesOf(d);
  return (
    <section className={`${card} p-5`}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <PillarIcon pillar={p.key} className="mt-1 h-8 w-8" />
          <div className="min-w-0">
            <h2 className="text-[26px] font-extrabold leading-tight text-[#0b2a6b]">{p.code} {p.name}</h2>
            <p className="text-[14px] text-muted">{p.subtitle}</p>
          </div>
        </div>
        <LabelChip v={p.state} />
      </header>
      <div className="mt-3 flex flex-wrap gap-2 text-[13px] text-[#33415c]">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#f2f6fd] px-3 py-1"><ListChecks className="h-4 w-4 text-[#0755ec]" aria-hidden />{p.completeness.label}</span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#f2f6fd] px-3 py-1"><Clock3 className="h-4 w-4 text-[#0755ec]" aria-hidden />Tính đến <TimeText iso={p.completeness.as_of} /></span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#f2f6fd] px-3 py-1"><UserRound className="h-4 w-4 text-[#0755ec]" aria-hidden />Chủ sở hữu: {p.owner?.display_name ?? "Chưa có"}</span>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-[#e8eef9]" role="progressbar" aria-valuemin={0} aria-valuemax={Math.max(1, p.completeness.denominator)} aria-valuenow={p.completeness.numerator} aria-label={p.completeness.label}>
        <div className="h-full rounded-full bg-gradient-to-r from-[#0b3fd6] to-[#0aa2ff]" style={{ width: `${p.completeness.denominator ? (p.completeness.numerator / p.completeness.denominator) * 100 : 0}%` }} />
      </div>

      <ol className="mt-4 space-y-3">
        {d.questions.map((q) => (
          <li key={q.id} className="rounded-2xl border border-[#e3ebf7] bg-[#fbfcff] p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="min-w-0 flex-1 text-[16px] font-bold text-[#0b2a6b]">Câu {q.ordinal}. {q.question}</h3>
              <div className="flex items-center gap-2">
                <LabelChip v={q.state} />
                <Link href={`/dna/questionnaire?pillar=${encodeURIComponent(p.key)}&question=${encodeURIComponent(q.id)}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#cfdcf3] bg-white px-2.5 text-[13px] font-semibold text-[#0755ec] hover:bg-[#f3f7ff]"><PenLine className="h-3.5 w-3.5" aria-hidden />Trả lời</Link>
              </div>
            </div>
            {q.statements.length ? (
              <ul className="mt-2 space-y-2">
                {q.statements.map((s) => (
                  <li key={s.id} className="rounded-xl border border-[#e3ebf7] bg-white px-3 py-2.5">
                    <p className="text-[15px] text-[#1b2a48] [overflow-wrap:anywhere]">{s.claim}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-muted">
                      <Link href={`/dna/statements/${s.id}`} className="font-bold text-[#0755ec] hover:underline">{s.code}</Link>
                      <LabelChip v={s.status} />
                      <span>Phạm vi: {s.scope_label}</span>
                      <SourceLine source={s.source} onOpen={onOpenSource} empty={s.evidence ? "Có bằng chứng, chưa gắn tài liệu" : "Chưa có nguồn"} />
                      <span>{s.verified_by ? <>Xác nhận: {s.verified_by.display_name} · {dmy(s.verified_at)}</> : "Chưa xác nhận"}</span>
                      {s.review_overdue ? <span className="font-semibold text-[#b86b08]">Đến hạn rà soát</span> : s.review_due_at ? <span>Rà soát trước {dmy(s.review_due_at)}</span> : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-[14px] text-muted">Chưa xác nhận. Chưa có tuyên bố cho câu hỏi này{q.visible_answers ? ` · ${q.visible_answers} câu trả lời nháp bạn được xem` : ""}.</p>
            )}
          </li>
        ))}
      </ol>

      <div className="mt-4 rounded-2xl border border-[#e3ebf7]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#eef2f8] px-4 py-3">
          <div><h3 className="text-[16px] font-bold text-[#0b2a6b]">Nguồn tham chiếu ({srcs.length})</h3><p className="text-[12.5px] text-muted">Tài liệu bạn được đọc mà tuyên bố của trụ cột này dẫn tới</p></div>
          {can.contribute || can.manage ? <Link href={`/dna/questionnaire?pillar=${encodeURIComponent(p.key)}`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#cfdcf3] bg-white px-3 text-[13px] font-semibold text-[#0755ec] hover:bg-[#f3f7ff]">+ Thêm tuyên bố có nguồn</Link> : null}
        </div>
        {srcs.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-[13.5px]">
              <caption className="sr-only">Nguồn tham chiếu của trụ cột</caption>
              <thead><tr className="text-left text-[12.5px] text-[#33415c]"><th className="px-4 py-2 font-semibold">#</th><th className="px-2 py-2 font-semibold">Nguồn</th><th className="px-2 py-2 font-semibold">Tài liệu</th><th className="px-4 py-2 font-semibold">Tuyên bố dẫn tới</th></tr></thead>
              <tbody>
                {srcs.map((s, i) => (
                  <tr key={`${s.label}-${i}`} className="border-t border-[#eef2f8]">
                    <td className="px-4 py-2 text-muted">{i + 1}</td>
                    <td className="px-2 py-2">{s.anchor ? <button type="button" onClick={() => onOpenSource(s.anchor!)} className="inline-flex items-center gap-1.5 font-semibold text-[#0755ec] hover:underline"><FileText className="h-4 w-4" aria-hidden />{s.label}</button> : <span className="inline-flex items-center gap-1.5 font-semibold"><FileText className="h-4 w-4" aria-hidden />{s.label}</span>}{s.stale ? <span className="ml-2 text-[12px] text-[#b86b08]">Bản không còn hiện hành</span> : null}</td>
                    <td className="px-2 py-2 text-[#1b2a48]">{s.code} · {s.title}</td>
                    <td className="px-4 py-2 text-[#1b2a48]">{s.statements.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="px-4 py-4 text-[14px] text-muted">Chưa có nguồn tài liệu cho trụ cột này.</p>}
      </div>
    </section>
  );
}

function Side({ pillar, overview }: { pillar: H02Pillar | null; overview: H02Overview }) {
  const can = overview.can;
  const right = (label: string, on: boolean, hint: string, icon: React.ReactNode) => (
    <li className="flex items-center gap-3 rounded-xl border border-[#e3ebf7] px-3 py-2.5">
      <span className="text-[#0755ec]">{icon}</span>
      <span className="min-w-0 flex-1"><span className="block text-[14px] font-semibold text-[#0b2a6b]">{label}</span><span className="block text-[12px] text-muted">{hint}</span></span>
      <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-bold ${on ? "bg-[#e8f8ef] text-[#0f7a45]" : "bg-[#f1f3f7] text-[#5d6b82]"}`}>{on ? "Có" : "Không"}</span>
    </li>
  );
  const c = pillar?.counts;
  const steps = [
    { n: 1, t: "Trả lời câu hỏi", s: "Người đóng góp", v: null as number | null },
    { n: 2, t: "Chờ xác minh", s: "Người xác minh", v: c ? c.pending : null },
    { n: 3, t: "Hiện hành", s: pillar?.owner?.display_name ? `Chủ sở hữu: ${pillar.owner.display_name}` : "Chủ sở hữu", v: c ? c.verified : null }
  ];
  return (
    <div className="space-y-5 lg:sticky lg:top-4">
      <section className={`${card} p-5`}>
        <h2 className="flex items-center gap-2 text-[19px] font-bold text-[#0b2a6b]"><ShieldCheck className="h-6 w-6 text-[#0755ec]" aria-hidden />Quyền của bạn với DNA</h2>
        <p className="mb-3 text-[13px] text-muted">Theo vai trò được cấp trong hệ Tri thức. Đổi quyền ở Quản trị.</p>
        <ul className="space-y-2">
          {right("Đóng góp câu trả lời", can.contribute, "Gửi câu trả lời nháp cho bộ câu hỏi", <PenLine className="h-5 w-5" aria-hidden />)}
          {right("Xác minh tuyên bố", can.verify, "Đưa tuyên bố thành hiện hành", <CheckCircle2 className="h-5 w-5" aria-hidden />)}
          {right("Quản lý DNA", can.manage, "Xử lý mâu thuẫn, ngoại lệ, thay đổi", <Eye className="h-5 w-5" aria-hidden />)}
        </ul>
      </section>

      <section className={`${card} p-5`}>
        <h2 className="text-[19px] font-bold text-[#0b2a6b]">Luồng duyệt tuyên bố</h2>
        <p className="mb-3 text-[13px] text-muted">{pillar ? `Trụ cột ${pillar.name}` : "Chọn một trụ cột"}: câu trả lời chỉ thành nguồn chính thức sau khi được xác minh.</p>
        <ol className="grid grid-cols-3 gap-2">
          {steps.map((s) => (
            <li key={s.n} className={`rounded-2xl border px-2 py-3 text-center ${s.n === 3 ? "border-[#bfe6d0] bg-[#f1fbf5]" : s.n === 2 && s.v ? "border-[#f5d9a8] bg-[#fff8ec]" : "border-[#e3ebf7] bg-white"}`}>
              <span className="mx-auto grid h-7 w-7 place-items-center rounded-full bg-[#0755ec] text-[13px] font-bold text-white">{s.n}</span>
              <p className="mt-1.5 text-[13.5px] font-bold text-[#0b2a6b]">{s.t}</p>
              <p className="text-[11.5px] text-muted">{s.s}</p>
              {s.v !== null ? <p className="mt-1 text-[20px] font-extrabold text-[#0b2a6b]">{s.v}</p> : <p className="mt-1 text-[12px] text-muted">Xem ở bộ câu hỏi</p>}
            </li>
          ))}
        </ol>
      </section>

      <section className={`${card} p-5`}>
        <h2 className="text-[19px] font-bold text-[#0b2a6b]">Trạng thái nguồn</h2>
        <p className="mb-3 text-[13px] text-muted">{overview.rule}</p>
        <ul className="divide-y divide-[#eef2f8] text-[14px]">
          <li className="flex items-center justify-between gap-2 py-2"><span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-[#16b364]" aria-hidden />Câu hỏi có tuyên bố hiện hành</span><span className="font-bold text-[#0b2a6b]">{overview.totals.answered}/{overview.totals.questions}</span></li>
          <li className="flex items-center justify-between gap-2 py-2"><span className="flex items-center gap-2"><CircleDashed className="h-4 w-4 text-[#b86b08]" aria-hidden />Chờ xác minh, chưa là nguồn chính thức</span><span className="font-bold text-[#0b2a6b]">{overview.totals.pending_verification}</span></li>
          <li className="flex items-center justify-between gap-2 py-2"><span className="flex items-center gap-2"><TriangleAlert className="h-4 w-4 text-[#c0262d]" aria-hidden />Mâu thuẫn đang mở</span><span className="font-bold text-[#0b2a6b]">{overview.open_conflicts.length}</span></li>
          <li className="flex items-center justify-between gap-2 py-2"><span className="flex items-center gap-2"><GitCompareArrows className="h-4 w-4 text-[#7a4cf2]" aria-hidden />Đề xuất ngoại lệ chờ quyết định</span><span className="font-bold text-[#0b2a6b]">{overview.pending_exceptions}</span></li>
        </ul>
      </section>

      <div className="flex flex-col gap-2 sm:flex-row lg:flex-col xl:flex-row">
        <Link href={pillar ? `/dna/questionnaire?pillar=${encodeURIComponent(pillar.key)}` : "/dna/questionnaire"} className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl border-[1.5px] border-[#bcd0f5] bg-white px-4 text-[15px] font-bold text-[#0755ec] hover:bg-[#f3f7ff]"><ListChecks className="h-5 w-5" aria-hidden />Trả lời câu hỏi</Link>
        {pillar ? <Link href={`/dna/pillars/${pillar.key}`} className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#0b3fd6] to-[#0a6cff] px-4 text-[15px] font-bold text-white shadow-[0_10px_22px_#0755ec40] hover:brightness-110"><FileText className="h-5 w-5" aria-hidden />Mở trụ cột đầy đủ</Link> : null}
      </div>
    </div>
  );
}

/** Bố cục ba cột H02. Mặc định chọn trụ cột đầu tiên có tuyên bố hiện hành để màn hình có nội dung thật. */
export function H02Workspace({ d, selected, onSelect }: { d: H02Overview; selected: string; onSelect: (k: string) => void }) {
  const [src, setSrc] = React.useState<string | null>(null);
  const fallback = d.pillars.find((p) => p.counts.verified > 0)?.key ?? d.pillars[0]?.key ?? "";
  const key = d.pillars.some((p) => p.key === selected) ? selected : fallback;
  const pillar = d.pillars.find((p) => p.key === key) ?? null;
  if (!pillar) return <p className={`${card} p-6 text-center text-[15px] text-muted`}>Chưa có trụ cột DNA trong phạm vi của bạn.</p>;
  return (
    <>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[250px_minmax(0,1fr)_320px] 2xl:grid-cols-[280px_minmax(0,1fr)_360px]">
        <div className="min-w-0"><PillarList pillars={d.pillars} selected={key} onSelect={onSelect} /></div>
        <div className="min-w-0"><PillarContent key={key} pillarKey={key} can={d.can} onOpenSource={setSrc} /></div>
        <div className="min-w-0"><Side pillar={pillar} overview={d} /></div>
      </div>
      <SourceDrawer anchorId={src} onClose={() => setSrc(null)} />
    </>
  );
}
