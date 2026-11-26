"use client";
/**
 * M14 DNA doanh nghiệp: tám trụ cột dạng thẻ, độ đầy đủ (câu hỏi có tuyên bố hiện hành / tổng câu hỏi, có tử/mẫu số), chủ sở hữu, bằng chứng.
 * Trụ cột chưa có dữ liệu hiện "Chưa xác nhận"; không suy đoán từ hội thoại. Mâu thuẫn đang mở chuyển chủ sở hữu xử lý.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GitCompareArrows, ListChecks } from "lucide-react";
import { Card, Modal, ProgressBar } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { H02Hero, H02Workspace, type H02Tab } from "@/components/h02-layout";
import { DemoDataBadge, PersonLabel, StatTile } from "@/components/common";
import { ConflictList, DnaRule, LabelChip, PillarIcon, type ConflictView, type PillarView } from "@/components/g3-dna";
import { useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

interface DnaOverview {
  pillars: (PillarView & { evidence: { sourced: number; verified: number; label: string } })[];
  totals: { questions: number; answered: number; label: string; pending_verification: number; conflict: number };
  open_conflicts: ConflictView[];
  pending_exceptions: number;
  can: { contribute: boolean; verify: boolean; manage: boolean };
  rule: string;
}

export default function DnaPage() {
  const router = useRouter();
  const { session } = useSession();
  const [url, setUrl] = useUrlState({ conflict: "", tab: "", pillar: "" });
  const state = useApi<DnaOverview>("/dna");
  useRealtime(["dna.updated", "resync"], () => state.reload());
  const [pick, setPick] = React.useState(false);
  const tab: H02Tab = url.tab === "overview" || url.conflict ? "overview" : "workspace";
  React.useEffect(() => {
    if (url.conflict && state.data) document.getElementById(`conflict-${url.conflict}`)?.scrollIntoView({ block: "center" });
  }, [url.conflict, state.data]);
  return (
    <>
      <H02Hero
        tab={tab}
        onTab={(t) => setUrl({ tab: t === "workspace" ? null : t, conflict: null })}
        totals={state.data?.totals ?? null}
        conflicts={state.data ? state.data.open_conflicts.length : null}
        actions={
          <>
            <DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />
            <Link href="/dna/questionnaire" className="inline-flex h-11 items-center gap-2 rounded-xl border border-white/50 bg-white/15 px-4 text-[15px] font-semibold text-white backdrop-blur hover:bg-white/25"><ListChecks className="h-5 w-5" aria-hidden />Bộ câu hỏi</Link>
            <Link href="/dna/inheritance" className="inline-flex h-11 items-center gap-2 rounded-xl border border-white/50 bg-white/15 px-4 text-[15px] font-semibold text-white backdrop-blur hover:bg-white/25"><GitCompareArrows className="h-5 w-5" aria-hidden />Phòng ban và thương hiệu</Link>
            <button type="button" disabled={!state.data} title={state.data ? undefined : "Đang tải danh sách trụ cột"} onClick={() => setPick(true)} className="inline-flex h-11 items-center gap-2 rounded-xl bg-white px-4 text-[15px] font-bold text-[#0755ec] shadow-[0_8px_22px_#00205522] disabled:opacity-60">Mở trụ cột DNA</button>
          </>
        }
      />
      <ApiState state={state} skeletonRows={8}>
        {(d) => tab === "workspace" ? (
          <div className="space-y-4">
            <H02Workspace d={d} selected={url.pillar} onSelect={(k) => setUrl({ pillar: k })} />
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <Modal open={pick} onClose={() => setPick(false)} title="Mở trụ cột DNA" size="md">
              <ul className="divide-y divide-border">
                {d.pillars.map((p) => (
                  <li key={p.key}>
                    <button type="button" onClick={() => { setPick(false); setUrl({ pillar: p.key }); }} className="flex min-h-12 w-full items-center gap-3 px-2 py-2 text-left hover:bg-subtle">
                      <PillarIcon pillar={p.key} className="h-5 w-5" />
                      <span className="min-w-0 flex-1"><span className="block font-semibold text-navy">{p.code} {p.name}</span><span className="block text-xs text-muted">{p.completeness.numerator}/{p.completeness.denominator} câu hỏi · {p.state.label}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            </Modal>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatTile label="Câu hỏi có tuyên bố hiện hành" value={`${d.totals.answered}/${d.totals.questions}`} hint="Tử số: câu hỏi đã có tuyên bố được xác nhận" />
              <StatTile label="Tuyên bố chờ xác minh" value={d.totals.pending_verification} hint="Chưa là nguồn chính thức" href="/dna/questionnaire" tone={d.totals.pending_verification ? "warn" : "neutral"} />
              <StatTile label="Mâu thuẫn đang mở" value={d.open_conflicts.length} hint="Chờ chủ sở hữu, không tự chọn bản mới" tone={d.open_conflicts.length ? "bad" : "neutral"} />
              <StatTile label="Đề xuất ngoại lệ chờ quyết định" value={d.pending_exceptions} hint="Ghi đè trường khoá ở tầng dưới" href="/dna/inheritance" tone={d.pending_exceptions ? "warn" : "neutral"} />
            </div>
            <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="Tám trụ cột DNA">
              {d.pillars.map((p) => (
                <li key={p.key}>
                  <article className="flex h-full flex-col rounded-xl border border-border bg-surface p-5 shadow-card">
                    <PillarIcon pillar={p.key} />
                    <h2 className="mt-4 text-lg font-extrabold text-navy">{p.code} {p.name}</h2>
                    <p className="mt-1 text-[15px] text-muted">{p.subtitle}</p>
                    <div className="mt-4 space-y-2">
                      <LabelChip v={p.state} />
                      <div>
                        <p className="mb-1 flex items-baseline justify-between gap-2 text-sm"><span className="text-muted">Độ đầy đủ</span><span className="font-bold tabular-nums text-navy">{p.completeness.numerator}/{p.completeness.denominator} câu hỏi</span></p>
                        <ProgressBar value={p.completeness.numerator} max={Math.max(1, p.completeness.denominator)} tone={p.completeness.numerator === p.completeness.denominator && p.completeness.denominator > 0 ? "success" : "info"} label={`${p.name}: ${p.completeness.label}`} />
                        <p className="mt-1 text-xs text-muted">Tính đến {timeOf(p.completeness.as_of)} {dmy(p.completeness.as_of)}</p>
                      </div>
                      <p className="text-xs text-muted">Bằng chứng: {p.evidence.label}</p>
                      <div className="space-y-1"><p className="text-xs text-muted">Chủ sở hữu</p><PersonLabel member={p.owner} size={26} /></div>
                    </div>
                    <div className="mt-auto pt-4">
                      <Link href={`/dna/pillars/${p.key}`} className="inline-flex min-h-9 items-center rounded-md bg-primary-soft px-3 text-[13px] font-bold text-primary hover:underline" aria-label={`Mở nội dung trụ cột ${p.name}`}>Mở nội dung</Link>
                    </div>
                  </article>
                </li>
              ))}
            </ul>
            <DnaRule>{d.rule}</DnaRule>
            <Card title="Mâu thuẫn nguồn đang chờ xử lý" subtitle="Chủ sở hữu so phạm vi, thẩm quyền và hiệu lực; không chọn nguồn chỉ vì mới hơn">
              <ConflictList items={d.open_conflicts} onChanged={state.reload} highlightId={url.conflict || null} />
            </Card>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <Modal open={pick} onClose={() => setPick(false)} title="Mở trụ cột DNA" size="md">
              <ul className="divide-y divide-border">
                {d.pillars.map((p) => (
                  <li key={p.key}>
                    <button type="button" onClick={() => router.push(`/dna/pillars/${p.key}`)} className="flex min-h-12 w-full items-center gap-3 px-2 py-2 text-left hover:bg-subtle">
                      <PillarIcon pillar={p.key} className="h-5 w-5" />
                      <span className="min-w-0 flex-1"><span className="block font-semibold text-navy">{p.code} {p.name}</span><span className="block text-xs text-muted">{p.completeness.numerator}/{p.completeness.denominator} câu hỏi · {p.state.label}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
            </Modal>
          </div>
        )}
      </ApiState>
    </>
  );
}
