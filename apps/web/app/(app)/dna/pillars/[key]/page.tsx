"use client";
/**
 * Trụ cột DNA (mở từ M14 "Mở trụ cột DNA"): bốn câu hỏi khởi tạo, tuyên bố theo từng câu hỏi (trạng thái, nguồn, xác nhận),
 * độ đầy đủ có tử/mẫu số. Câu hỏi chưa có tuyên bố hiện hành để "Chưa xác nhận".
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Card, ProgressBar } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DemoDataBadge, EmptyHint, PersonLabel, TimeText } from "@/components/common";
import { LabelChip, PillarIcon, SourceDrawer, SourceLine, type Labelled, type PillarView, type StatementView } from "@/components/g3-dna";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface PillarDetail {
  pillar: PillarView;
  questions: { id: string; ordinal: number; question: string; state: Labelled; statements: StatementView[]; visible_answers: number }[];
  other_statements: StatementView[];
}

function StatementRow({ s, onOpen }: { s: StatementView; onOpen: (a: string) => void }) {
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/dna/statements/${s.id}`} className="font-bold text-primary hover:underline">{s.code}</Link>
        <LabelChip v={s.status} />
        {s.review_overdue ? <LabelChip v={{ key: "due", label: "Đến hạn rà soát", tone: "warning" }} /> : null}
      </div>
      <p className="mt-1 text-[15px] text-text [overflow-wrap:anywhere]">{s.claim}</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span>Phạm vi: {s.scope_label}</span>
        <span className="inline-flex items-center gap-1">Nguồn: <SourceLine source={s.source} onOpen={onOpen} empty={s.evidence ? "Có bằng chứng, chưa gắn tài liệu" : "Chưa có nguồn"} /></span>
        <span>{s.verified_by ? <>Xác nhận: {s.verified_by.display_name} · <TimeText iso={s.verified_at} withDate /></> : "Chưa xác nhận"}</span>
      </div>
    </li>
  );
}

export default function PillarPage() {
  const { key } = useParams<{ key: string }>();
  const { session } = useSession();
  const state = useApi<PillarDetail>(`/dna/pillars/${encodeURIComponent(key)}`);
  useRealtime(["dna.updated", "resync"], () => state.reload());
  const [src, setSrc] = React.useState<string | null>(null);
  const p = state.data?.pillar;
  return (
    <>
      <PageHeader
        code="M14"
        title={p ? `${p.code} ${p.name}` : "Trụ cột DNA"}
        subtitle={p ? `${p.subtitle} · Theo quyền được cấp` : "Theo quyền được cấp"}
        breadcrumb={[{ href: "/dna", label: "DNA doanh nghiệp" }, { href: `/dna/pillars/${key}`, label: p?.name ?? "Trụ cột" }]}
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={<Link href={`/dna/questionnaire?pillar=${encodeURIComponent(key)}`} className="inline-flex h-10 w-full items-center justify-center rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong md:w-auto">Trả lời câu hỏi của trụ cột</Link>}
      />
      <ApiState state={state}>
        {(d) => (
          <div className="space-y-5">
            <Card>
              <div className="grid grid-cols-1 gap-5 md:grid-cols-[auto_1fr_auto] md:items-center">
                <PillarIcon pillar={d.pillar.key} className="h-10 w-10" />
                <div>
                  <div className="flex flex-wrap items-center gap-2"><LabelChip v={d.pillar.state} /><span className="text-sm text-muted">{d.pillar.completeness.label}</span></div>
                  <div className="mt-2 max-w-md"><ProgressBar value={d.pillar.completeness.numerator} max={Math.max(1, d.pillar.completeness.denominator)} label={d.pillar.completeness.label} /></div>
                  <p className="mt-1 text-xs text-muted">Hiện hành {d.pillar.counts.verified} · Chờ xác minh {d.pillar.counts.pending} · Mâu thuẫn {d.pillar.counts.conflict} · tính đến <TimeText iso={d.pillar.completeness.as_of} /></p>
                </div>
                <div><p className="text-xs text-muted">Chủ sở hữu</p><PersonLabel member={d.pillar.owner} /></div>
              </div>
            </Card>
            <ol className="space-y-4">
              {d.questions.map((q) => (
                <li key={q.id}>
                  <Card title={<>Câu {q.ordinal}. {q.question}</>} actions={<><LabelChip v={q.state} /><Link href={`/dna/questionnaire?pillar=${encodeURIComponent(key)}&question=${encodeURIComponent(q.id)}`} className="text-sm font-semibold text-primary hover:underline">Trả lời</Link></>}>
                    {q.statements.length ? (
                      <ul className="divide-y divide-border">{q.statements.map((s) => <StatementRow key={s.id} s={s} onOpen={setSrc} />)}</ul>
                    ) : (
                      <p className="text-sm text-muted">Chưa xác nhận. Chưa có tuyên bố cho câu hỏi này{q.visible_answers ? ` · ${q.visible_answers} câu trả lời nháp bạn được xem` : ""}.</p>
                    )}
                  </Card>
                </li>
              ))}
            </ol>
            <Card title="Tuyên bố khác của trụ cột" subtitle="Chưa gắn câu hỏi khởi tạo: không tính vào độ đầy đủ">
              {d.other_statements.length ? <ul className="divide-y divide-border">{d.other_statements.map((s) => <StatementRow key={s.id} s={s} onOpen={setSrc} />)}</ul> : <EmptyHint title="Không có tuyên bố khác" />}
            </Card>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
          </div>
        )}
      </ApiState>
      <SourceDrawer anchorId={src} onClose={() => setSrc(null)} />
    </>
  );
}
