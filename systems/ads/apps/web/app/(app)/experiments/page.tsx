"use client";
/**
 * S18 Thử nghiệm và học tập (UI_18). Thử nghiệm A/B có kế hoạch mẫu; chưa đạt mẫu thì không gắn thắng;
 * thiết kế quan sát không kết luận nhân quả; can thiệp khẩn cấp đánh dấu contaminated; kho bài học theo trạng thái,
 * bài học không tự đổi chính sách.
 */
import * as React from "react";
import Link from "next/link";
import { BookOpen, CheckCircle2, ClipboardCheck, FlaskConical, Gauge, Layers, LineChart as LineIcon, Megaphone, Plus, ShieldAlert, Target, Users, Zap } from "lucide-react";
import {
  Button, Card, CheckList, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, PlatformIcon, RingProgress, Select, StatusBadge, Tabs, Textarea, useToast, type Column
} from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { date } from "@/lib/format";
import { useSession } from "@/lib/session";
import { ExperimentStateBadge, IntervalPlot, LessonStateBadge, StatTile, pct, signedPct } from "@/components/groupE";

interface Variant { key: string; name: string; exposures: number; conversions: number; rate: number | null; rate_interval: [number, number] | null; allocation: number | null; conversions_progress: number; exposures_progress: number; conversions_needed: number; exposures_needed: number }
interface Evaluation { state: string; winner: string | null; lift: number | null; interval: [number, number] | null; reasons: string[]; causal_claim_allowed: boolean; causal_note?: string }
interface Experiment {
  id: string; name: string; hypothesis: string; primary_metric: string; primary_metric_label: string; guardrails: Record<string, unknown>[];
  design: { design: string; min_conversions_per_variant: number; min_exposures_per_variant: number; min_maturity_days: number; alpha: number }; design_label: string;
  stopping_rule: string; randomization_unit: string; state: string; state_label: string; started_at: string | null; ended_at: string | null; version: number; result: Record<string, any>;
  scope_targets: { id: string; name: string | null; provider: string | null; account_name: string | null; locked_by: string | null }[];
  variants: Variant[]; evaluation: Evaluation; difference: { interval: [number, number] | null; alpha: number; method: string };
  sample: { sufficiency: number; plan_met: boolean; conversions_collected: number; conversions_required: number; conversions_needed: number; exposures_needed: number; maturity_days: number; min_maturity_days: number; maturity_met: boolean; allocation_balanced: boolean | null; checks: { label: string; ok: boolean }[] };
}
interface ListData { items: Experiment[]; counts: Record<string, number>; kpis: { running: number; finished: number; concluded: number; contaminated: number; avg_sufficiency_running: number | null; running_plan_met: number; lessons_total: number; lessons_by_state: Record<string, number> }; target_options: { id: string; name: string; account_name: string; provider: string; experiment_lock_id: string | null; automation_owner: string | null }[]; catalog: { metrics: { key: string; label: string }[]; designs: { key: string; label: string }[] }; can_manage: boolean; can_review_lessons: boolean }
interface Detail extends Experiment { conclude_preview: Evaluation | null; learning_records: { id: string; context: string; outcome: string | null; confounders: string[]; scope: string }[]; lessons: { id: string; statement: string; state: string; state_label: string }[]; locked_rules: { id: string; name: string; mode: string }[]; can_start_reason: string | null; can_conclude_reason: string | null; can_override_reason: string | null; can_propose_lesson_reason: string | null }
interface Lesson { id: string; statement: string; scope: string; state: string; state_label: string; reviewer_name: string | null; created_at: string; updated_at: string; version: number; records: { id: string; context: string; outcome: string | null; confounders: string[] }[]; next_states: { to: string; label: string }[] }
interface LessonsData { items: Lesson[]; counts: Record<string, number>; can_review: boolean; note_vi: string }

const LESSON_TABS = [
  { key: "all", label: "Tất cả" },
  { key: "candidate", label: "Ứng viên" },
  { key: "reviewed", label: "Đã xem xét" },
  { key: "validated", label: "Đã xác nhận" },
  { key: "active", label: "Đang áp dụng" },
  { key: "retired", label: "Đã ngừng" }
];
const rate = (v: number | null, digits = 2) => pct(v, digits);

export default function ExperimentsPage() {
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ exp: "", state: "", lessons: "all" });
  const state = useApi<ListData>(`/experiments${f.state ? `?state=${f.state}` : ""}`);
  const [follow, setFollow] = React.useState(false);
  const list = state.data?.items ?? [];
  const selectedId = f.exp || list.find((x) => x.state === "running")?.id || list[0]?.id || null;
  const detail = useApi<Detail>(selectedId ? `/experiments/${selectedId}` : null, { pollMs: follow ? 10000 : undefined });
  const lessons = useApi<LessonsData>("/lessons");
  const [createOpen, setCreateOpen] = React.useState(false);
  const [conclude, setConclude] = React.useState(false);
  const [override, setOverride] = React.useState(false);
  const [propose, setPropose] = React.useState(false);
  const [promote, setPromote] = React.useState<{ lesson: Lesson; to: string; label: string } | null>(null);
  const [statement, setStatement] = React.useState("");

  const reloadAll = () => {
    state.reload();
    detail.reload();
    lessons.reload();
  };
  const start = useAction(async (key: string, e: Detail) => (await api.post<{ state_label: string }>(`/experiments/${e.id}/start`, { version: e.version }, key)).data);
  const concludeA = useAction(async (key: string, e: Detail, reason: string) => (await api.post<{ state: string; state_label: string; winner: string | null; reasons: string[] }>(`/experiments/${e.id}/conclude`, { version: e.version, reason }, key)).data);
  const overrideA = useAction(async (key: string, e: Detail, reason: string) => (await api.post<{ state_label: string }>(`/experiments/${e.id}/override`, { reason, version: e.version }, key)).data);
  const proposeA = useAction(async (key: string, e: Detail, s: string) => (await api.post<{ lesson_id: string }>(`/experiments/${e.id}/propose-lesson`, { statement: s }, key)).data);
  const promoteA = useAction(async (key: string, l: Lesson, to: string, reason: string) => (await api.post<{ state_label: string; policy_changed: boolean }>(`/lessons/${l.id}/promote`, { to, version: l.version, reason }, key)).data);

  const expCols: Column<Experiment>[] = [
    { key: "name", header: "Thử nghiệm", sticky: true, cell: (e) => <button type="button" className="min-w-[220px] text-left font-semibold text-navy hover:text-primary" onClick={() => setF({ exp: e.id })}>{e.name}<span className="block text-xs font-normal text-muted">{e.design_label} · {e.primary_metric_label}</span></button> },
    { key: "state", header: "Trạng thái", cell: (e) => <ExperimentStateBadge state={e.state} label={e.state_label} /> },
    { key: "sample", header: "Mức đủ dữ liệu", cell: (e) => <span className="text-xs font-semibold">{pct(e.sample.sufficiency)}{e.sample.plan_met ? " · đạt kế hoạch" : ""}</span> },
    { key: "result", header: "Kết quả", cell: (e) => <span className="text-xs">{e.evaluation.winner ? `Biến thể ${e.evaluation.winner} tốt hơn` : e.state === "contaminated" ? "Không dùng làm bằng chứng" : "Chưa gắn thắng"}</span> },
    { key: "time", header: "Thời gian", hideable: true, cell: (e) => <span className="whitespace-nowrap text-xs">{e.started_at ? date(e.started_at) : "Chưa chạy"}{e.ended_at ? ` đến ${date(e.ended_at)}` : ""}</span> }
  ];
  const lessonItems = (lessons.data?.items ?? []).filter((l) => f.lessons === "all" || l.state === f.lessons);
  const lessonCols: Column<Lesson>[] = [
    { key: "statement", header: "Bài học", sticky: true, cell: (l) => <div className="min-w-[220px]"><p className="font-semibold text-navy">{l.statement}</p><p className="text-xs text-muted">{l.scope}</p></div> },
    { key: "state", header: "Trạng thái", cell: (l) => <LessonStateBadge state={l.state} label={l.state === "candidate" ? "Ứng viên, cần kiểm chứng" : l.state_label} /> },
    { key: "reviewer", header: "Người xem xét", hideable: true, cell: (l) => <span className="text-xs">{l.reviewer_name ?? "Chưa xem xét"}</span> },
    { key: "at", header: "Ngày ghi nhận", cell: (l) => <span className="whitespace-nowrap text-xs">{date(l.created_at)}</span> },
    { key: "act", header: "Chuyển trạng thái", cell: (l) => lessons.data?.can_review ? (
      <div onClick={(e) => e.stopPropagation()}>
        <label className="sr-only" htmlFor={`lp-${l.id}`}>Chuyển trạng thái {l.statement}</label>
        <Select id={`lp-${l.id}`} className="h-8 w-40 text-xs" value="" disabled={!l.next_states.length} onChange={(e) => { const n = l.next_states.find((x) => x.to === e.target.value); if (n) setPromote({ lesson: l, to: n.to, label: n.label }); }}>
          <option value="">{l.next_states.length ? "Chuyển sang..." : "Không còn bước tiếp"}</option>
          {l.next_states.map((n) => <option key={n.to} value={n.to}>{n.label}</option>)}
        </Select>
      </div>
    ) : <span className="text-xs text-muted">Cần quyền xem xét bài học</span> }
  ];

  return (
    <>
      <PageHeader
        title="Thử nghiệm và học tập"
        subtitle="Thử nghiệm hook A/B, đánh giá hiệu quả theo kế hoạch mẫu và rút ra bài học để cập nhật playbook."
        actions={
          <>
            <label className="sr-only" htmlFor="flt-exp-state">Trạng thái thử nghiệm</label>
            <Select id="flt-exp-state" className="w-48" value={f.state} onChange={(e) => setF({ state: e.target.value, exp: null })}>
              <option value="">Mọi trạng thái</option><option value="running">Đang chạy</option><option value="draft">Nháp</option><option value="concluded">Đã kết luận</option><option value="inconclusive">Chưa đủ cơ sở kết luận</option><option value="contaminated">Bị can thiệp</option>
            </Select>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={can("experiment.manage") ? null : "Bạn không có quyền tạo thử nghiệm"} onClick={() => setCreateOpen(true)}>Tạo thử nghiệm</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={reloadAll} />
      <ApiState state={state}>
        {(data) => (
          <div className="mt-3 space-y-5">
            <section aria-label="Tổng quan thử nghiệm" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatTile icon={<FlaskConical className="h-5 w-5" />} label="Thử nghiệm đang chạy" value={data.kpis.running} note={`${data.kpis.running_plan_met} đã đạt kế hoạch mẫu`} />
              <StatTile icon={<Layers className="h-5 w-5" />} label="Đã hoàn thành" value={data.kpis.finished} note={`${data.kpis.concluded} có kết luận · ${data.kpis.contaminated} bị can thiệp`} />
              <StatTile icon={<Gauge className="h-5 w-5" />} label="Mức đủ dữ liệu (đang chạy)" value={pct(data.kpis.avg_sufficiency_running)} note="Trung bình theo kế hoạch mẫu của từng thử nghiệm" />
              <StatTile icon={<Target className="h-5 w-5" />} label="Bài học đã ghi nhận" value={data.kpis.lessons_total} note={`${data.kpis.lessons_by_state.active ?? 0} đang áp dụng · ${data.kpis.lessons_by_state.candidate ?? 0} ứng viên`} />
            </section>
            {data.items.length === 0 ? <EmptyState title="Chưa có thử nghiệm" description="Tạo thử nghiệm với giả thuyết, chỉ số chính và quy tắc dừng trước khi chạy." action={data.can_manage ? <Button variant="primary" onClick={() => setCreateOpen(true)}>Tạo thử nghiệm</Button> : undefined} /> : (
              <ApiState state={detail} skeletonRows={8}>
                {(e) => (
                  <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                    <Card className="xl:col-span-2" title={`Thử nghiệm A/B: ${e.name}`} icon={<FlaskConical className="h-5 w-5" />}>
                      <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-muted">
                        <ExperimentStateBadge state={e.state} label={e.state_label} />
                        <span>{e.id}</span>
                        <span className="inline-flex items-center gap-1"><Megaphone className="h-3.5 w-3.5" />{e.scope_targets.map((t) => t.name ?? t.id).join(", ")}</span>
                        <span>{e.started_at ? `${date(e.started_at)}${e.ended_at ? ` đến ${date(e.ended_at)}` : " đến nay"}` : "Chưa bắt đầu"}</span>
                        <span>{e.design_label} · {e.randomization_unit}</span>
                      </div>
                      <p className="mb-3 text-sm"><b className="text-navy">Giả thuyết:</b> {e.hypothesis}</p>
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
                        <div className="lg:col-span-3">
                          <div className="overflow-x-auto rounded-lg border border-border">
                            <table className="w-full text-sm">
                              <caption className="sr-only">So sánh biến thể</caption>
                              <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left text-navy">Chỉ tiêu</th>{e.variants.map((v) => <th key={v.key} scope="col" className="px-3 py-2 text-right text-navy" title={v.name}>{v.key}</th>)}<th scope="col" className="px-3 py-2 text-right text-navy">Chênh lệch</th></tr></thead>
                              <tbody>
                                <tr className="border-t border-border"><td className="px-3 py-2 text-muted">Biến thể</td>{e.variants.map((v) => <td key={v.key} className="px-3 py-2 text-right text-xs">{v.name}</td>)}<td /></tr>
                                <tr className="border-t border-border"><td className="px-3 py-2">Lượt tiếp cận (đơn vị ngẫu nhiên)</td>{e.variants.map((v) => <td key={v.key} className="px-3 py-2 text-right tabular-nums">{v.exposures.toLocaleString("vi-VN")}</td>)}<td className="px-3 py-2 text-right text-xs text-muted">{e.variants.length === 2 && e.variants[0].exposures ? signedPct(e.variants[1].exposures / e.variants[0].exposures - 1, 1) : "N/A"}</td></tr>
                                <tr className="border-t border-border"><td className="px-3 py-2">{e.primary_metric_label}</td>{e.variants.map((v) => <td key={v.key} className="px-3 py-2 text-right tabular-nums">{v.conversions.toLocaleString("vi-VN")}</td>)}<td className="px-3 py-2 text-right text-xs text-muted">{e.variants.length === 2 ? `${e.variants[1].conversions - e.variants[0].conversions > 0 ? "+" : ""}${e.variants[1].conversions - e.variants[0].conversions}` : "N/A"}</td></tr>
                                <tr className="border-t border-border"><td className="px-3 py-2">Tỷ lệ chuyển đổi</td>{e.variants.map((v) => <td key={v.key} className="px-3 py-2 text-right tabular-nums">{rate(v.rate)}</td>)}<td className="px-3 py-2 text-right font-semibold">{e.variants.length === 2 && e.variants[0].rate !== null && e.variants[1].rate !== null ? `${e.variants[1].rate - e.variants[0].rate >= 0 ? "+" : ""}${((e.variants[1].rate - e.variants[0].rate) * 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} điểm %` : "N/A"}</td></tr>
                                <tr className="border-t border-border"><td className="px-3 py-2">Phân bổ</td>{e.variants.map((v) => <td key={v.key} className="px-3 py-2 text-right tabular-nums">{pct(v.allocation)}</td>)}<td /></tr>
                              </tbody>
                            </table>
                          </div>
                          <p className="mt-2 text-xs text-muted">Quy tắc dừng: {e.stopping_rule}. Guardrail: {e.guardrails.length ? e.guardrails.map((g) => String(g.metric)).join(", ") : "không đặt"}{e.guardrails.length ? " (chưa có số liệu guardrail theo biến thể)" : ""}.</p>
                        </div>
                        <div className="lg:col-span-2">
                          <p className="mb-1 text-sm font-semibold text-navy">Khoảng tin cậy {Math.round((1 - e.design.alpha) * 100)}%: tỷ lệ chuyển đổi</p>
                          <IntervalPlot
                            zero
                            format={(v) => `${(v * 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}%`}
                            summary={`Khoảng tin cậy tỷ lệ từng biến thể và chênh lệch B trừ A: ${e.difference.interval ? `từ ${(e.difference.interval[0] * 100).toFixed(2)}% đến ${(e.difference.interval[1] * 100).toFixed(2)}%` : "chưa tính được"}`}
                            rows={[
                              ...e.variants.filter((v) => v.rate !== null && v.rate_interval).map((v, i) => ({ key: v.key, label: v.name, low: v.rate_interval![0], mid: v.rate!, high: v.rate_interval![1], color: i === 0 ? "var(--color-navy)" : "var(--color-primary)" })),
                              ...(e.difference.interval && e.variants.length === 2 && e.variants[0].rate !== null && e.variants[1].rate !== null ? [{ key: "B-A", label: "Chênh lệch B trừ A", low: e.difference.interval[0], mid: e.variants[1].rate - e.variants[0].rate, high: e.difference.interval[1], color: "var(--color-warning)" }] : [])
                            ]}
                          />
                          <p className="text-[11px] text-muted">{e.difference.method}. Khoảng chênh lệch chứa 0 nghĩa là chưa có khác biệt đủ chắc chắn.</p>
                        </div>
                      </div>
                    </Card>
                    <Card title="Mức đủ dữ liệu" subtitle={`Kế hoạch mẫu của thiết kế ${e.design_label.toLowerCase()}`} icon={<Gauge className="h-5 w-5" />}>
                      <div className="flex flex-wrap items-center gap-4">
                        <RingProgress value={e.sample.sufficiency} size={130} label="Mức đủ dữ liệu" sublabel={e.sample.plan_met ? "Đạt kế hoạch" : "Đang thu thập"} />
                        <KeyValue className="min-w-[150px] flex-1" items={[
                          { label: `${e.primary_metric_label} đã thu`, value: `${e.sample.conversions_collected} / ${e.sample.conversions_required}` },
                          { label: "Tối thiểu mỗi biến thể", value: `≥ ${e.design.min_conversions_per_variant}` },
                          { label: "Thời gian trưởng thành", value: `${e.sample.maturity_days}/${e.sample.min_maturity_days} ngày` }
                        ]} />
                      </div>
                      {!e.sample.plan_met ? <Notice className="mt-3" tone="warning" title={`Chưa đủ quy mô mẫu (cần thêm ${e.sample.conversions_needed} ${e.primary_metric_label.toLowerCase()})`}>Không gắn biến thể thắng khi chưa đạt kế hoạch mẫu, dù số tuyệt đối đang chênh lệch.</Notice> : null}
                      <div className="mt-3"><CheckList items={e.sample.checks.map((c) => ({ ok: c.ok, label: c.label }))} /></div>
                    </Card>
                    <Card className="xl:col-span-3" title="Kết quả và hành động" icon={<Zap className="h-5 w-5" />} actions={
                      <div className="flex flex-wrap gap-2">
                        <StatusBadge tone="neutral" icon={<LineIcon className="h-3.5 w-3.5" />}>Phân tích (Analyst)</StatusBadge>
                        <StatusBadge tone="neutral" icon={<Users className="h-3.5 w-3.5" />}>Marketing</StatusBadge>
                      </div>
                    }>
                      <ResultNotice e={e} />
                      {e.locked_rules.length && e.state === "running" ? <p className="mt-2 text-xs text-muted">Đang khoá khỏi optimizer: {e.locked_rules.map((r) => r.name).join(", ")} không thay đổi được đối tượng thử nghiệm (trừ can thiệp khẩn cấp có lý do).</p> : null}
                      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-4">
                        <span className="mr-2 inline-flex items-center gap-1.5 text-sm font-bold text-navy"><Zap className="h-4 w-4 text-primary" />Hành động đề xuất</span>
                        {e.state === "draft" ? <Button variant="primary" loading={start.pending} disabledReason={e.can_start_reason} onClick={async () => { const r = await start.run(e); if (r) { toast.push({ tone: "success", title: "Đã bắt đầu thử nghiệm, đối tượng được khoá khỏi optimizer" }); reloadAll(); } else if (start.error) toast.push({ tone: "danger", title: start.error.message }); }}>Bắt đầu</Button> : null}
                        <Button icon={<LineIcon className="h-4 w-4" />} disabledReason={e.state !== "running" ? "Chỉ theo dõi thử nghiệm đang chạy" : null} onClick={() => setFollow((x) => !x)}>{follow ? "Dừng theo dõi" : "Theo dõi"}</Button>
                        <Button icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={e.can_conclude_reason} onClick={() => setConclude(true)}>Kết luận</Button>
                        <Button variant="danger" icon={<ShieldAlert className="h-4 w-4" />} disabledReason={e.can_override_reason} onClick={() => setOverride(true)}>Can thiệp khẩn cấp</Button>
                        <Button variant="primary" icon={<BookOpen className="h-4 w-4" />} disabledReason={e.can_propose_lesson_reason} onClick={() => { setStatement(""); setPropose(true); }}>Đề xuất cập nhật playbook</Button>
                      </div>
                      {follow ? <p className="mt-2 text-xs text-muted">Đang tự cập nhật mỗi 10 giây.</p> : null}
                      {e.lessons.length ? <p className="mt-2 text-xs">Bài học liên quan: {e.lessons.map((l) => `${l.statement} (${l.state_label})`).join("; ")}</p> : null}
                    </Card>
                    <ConfirmDialog open={conclude} onClose={() => setConclude(false)} title="Kết luận thử nghiệm" confirmLabel="Kết luận theo đánh giá" tone="warning" loading={concludeA.pending}
                      description={e.conclude_preview ? (
                        <div className="space-y-2">
                          <p>Hệ thống đánh giá lại khi chốt. Kết quả dự kiến: <b>{e.conclude_preview.state === "concluded" ? (e.conclude_preview.winner ? `biến thể ${e.conclude_preview.winner} tốt hơn` : "có khác biệt nhưng là quan sát, không kết luận nhân quả") : "chưa đủ cơ sở kết luận, không gắn thắng"}</b>.</p>
                          {e.conclude_preview.reasons.length ? <ul className="list-disc pl-5 text-xs">{e.conclude_preview.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
                          <p className="text-xs text-muted">Sau khi kết luận, đối tượng được mở khoá khỏi thử nghiệm.</p>
                        </div>
                      ) : null}
                      onConfirm={async (reason) => {
                        const r = await concludeA.run(e, reason);
                        setConclude(false);
                        if (r) { toast.push({ tone: r.state === "concluded" ? "success" : "warning", title: r.state_label, detail: r.winner ? `Biến thể ${r.winner} tốt hơn trong phạm vi thử nghiệm` : r.reasons.join("; ") }); reloadAll(); }
                        else if (concludeA.error) toast.push({ tone: "danger", title: concludeA.error.message });
                      }} />
                    <ConfirmDialog open={override} onClose={() => setOverride(false)} title="Can thiệp khẩn cấp vào thử nghiệm" confirmLabel="Đánh dấu bị can thiệp" tone="danger" requireReason loading={overrideA.pending}
                      description={<p>Thử nghiệm chuyển sang Bị can thiệp, kết quả không dùng làm bằng chứng và đối tượng được mở khoá để xử lý khẩn cấp. Không hoàn tác được.</p>}
                      onConfirm={async (reason) => {
                        const r = await overrideA.run(e, reason);
                        setOverride(false);
                        if (r) { toast.push({ tone: "warning", title: `Thử nghiệm ${r.state_label.toLowerCase()}` }); reloadAll(); }
                        else if (overrideA.error) toast.push({ tone: "danger", title: overrideA.error.message });
                      }} />
                    <Modal open={propose} onClose={() => setPropose(false)} title="Đề xuất cập nhật playbook" size="md" footer={
                      <><Button onClick={() => setPropose(false)}>Huỷ</Button><Button variant="primary" loading={proposeA.pending} disabledReason={statement.trim().length < 10 ? "Mô tả bài học ít nhất 10 ký tự" : null} onClick={async () => {
                        const r = await proposeA.run(e, statement.trim());
                        if (r) { setPropose(false); toast.push({ tone: "success", title: "Đã tạo bài học ứng viên", detail: "Bài học cần được xem xét và xác nhận; không tự đổi chính sách." }); reloadAll(); }
                        else if (proposeA.error) toast.push({ tone: "danger", title: proposeA.error.message });
                      }}>Tạo bài học ứng viên</Button></>
                    }>
                      <p className="text-sm text-muted">Bài học giữ phạm vi của thử nghiệm ({e.scope_targets.map((t) => t.name).join(", ")}); không tự áp dụng cho kênh, tệp khách hay doanh nghiệp khác.</p>
                      <Field className="mt-3" label="Nội dung bài học" required htmlFor="lesson-st"><Textarea id="lesson-st" rows={3} value={statement} onChange={(x) => setStatement(x.target.value)} placeholder="Ví dụ: Landing ngắn phù hợp chiến dịch Search cho khách SME" /></Field>
                    </Modal>
                  </div>
                )}
              </ApiState>
            )}
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <Card title={`Danh sách thử nghiệm (${data.counts.all ?? 0})`} icon={<ClipboardCheck className="h-5 w-5" />}>
                <DataTable columns={expCols} rows={data.items} rowKey={(e) => e.id} selected={selectedId ? [selectedId] : []} onRowClick={(e) => setF({ exp: e.id })} footer={{ total: data.items.length, source: "experiments" }} empty={<EmptyState title="Không có thử nghiệm theo bộ lọc" />}
                  mobileCard={(e) => <div className="space-y-1"><div className="flex items-center justify-between gap-2"><b className="text-navy">{e.name}</b><ExperimentStateBadge state={e.state} label={e.state_label} /></div><p className="text-xs text-muted">{e.design_label} · đủ dữ liệu {pct(e.sample.sufficiency)}</p></div>} />
              </Card>
              <Card title={`Kho bài học (${lessons.data?.counts.all ?? 0})`} subtitle={lessons.data?.note_vi} icon={<BookOpen className="h-5 w-5" />}>
                <ApiState state={lessons}>
                  {(ld) => (
                    <>
                      <Tabs className="mb-3" tabs={LESSON_TABS.map((t) => ({ key: t.key, label: t.label, badge: <span className="rounded-full bg-subtle px-1.5 text-xs text-muted">{ld.counts[t.key] ?? 0}</span> }))} value={f.lessons} onChange={(v) => setF({ lessons: v })} />
                      <DataTable columns={lessonCols} rows={lessonItems} rowKey={(l) => l.id} footer={{ total: lessonItems.length, source: "lessons" }} empty={<EmptyState title="Chưa có bài học ở trạng thái này" description="Bài học được đề xuất từ thử nghiệm đã kết luận." />}
                        mobileCard={(l) => <div className="space-y-1"><p className="font-semibold text-navy">{l.statement}</p><LessonStateBadge state={l.state} label={l.state_label} /></div>} />
                    </>
                  )}
                </ApiState>
              </Card>
            </div>
          </div>
        )}
      </ApiState>
      <CreateDrawer open={createOpen} onClose={() => setCreateOpen(false)} data={state.data} onCreated={(id) => { setCreateOpen(false); setF({ exp: id, state: null }); state.reload(); }} />
      <ConfirmDialog open={Boolean(promote)} onClose={() => setPromote(null)} title={promote ? `Chuyển bài học sang ${promote.label}` : ""} confirmLabel="Xác nhận chuyển" tone={promote?.to === "active" ? "warning" : "primary"} requireReason={promote?.to === "active" || promote?.to === "retired"} loading={promoteA.pending}
        description={promote ? <div className="space-y-2"><p><b>{promote.lesson.statement}</b></p><p className="text-xs text-muted">Bài học chỉ là tri thức của doanh nghiệp này. Đổi chính sách hay quy tắc tự động luôn là thao tác riêng có duyệt.</p></div> : null}
        onConfirm={async (reason) => {
          if (!promote) return;
          const r = await promoteA.run(promote.lesson, promote.to, reason);
          setPromote(null);
          if (r) { toast.push({ tone: "success", title: `Bài học đã chuyển sang ${r.state_label}`, detail: r.policy_changed ? undefined : "Chính sách tự động không thay đổi." }); lessons.reload(); state.reload(); }
          else if (promoteA.error) toast.push({ tone: "danger", title: promoteA.error.message });
        }} />
    </>
  );
}

function ResultNotice({ e }: { e: Detail }) {
  const ev = e.evaluation;
  if (e.state === "contaminated" || ev.state === "contaminated") {
    return <Notice tone="danger" title="Thử nghiệm bị can thiệp">{e.result?.contamination?.reason ? `Lý do: ${e.result.contamination.reason}. ` : ""}Kết quả không dùng làm bằng chứng.</Notice>;
  }
  const observational = e.design.design === "observational";
  if (ev.state === "concluded") {
    return (
      <div className="space-y-2">
        <Notice tone={ev.winner ? "success" : "info"} title={ev.winner ? `Đã kết luận: biến thể ${ev.winner} tốt hơn` : "Có khác biệt nhưng không kết luận nhân quả"}>
          {ev.lift !== null ? `Chênh lệch tương đối ${signedPct(ev.lift, 1)}. ` : ""}{ev.interval ? `Khoảng tin cậy chênh lệch từ ${(ev.interval[0] * 100).toFixed(2)} đến ${(ev.interval[1] * 100).toFixed(2)} điểm %. ` : ""}Kết luận chỉ cho phạm vi thử nghiệm này.
        </Notice>
        <p className="text-xs text-muted">{ev.causal_note}</p>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Notice tone="warning" title={e.state === "running" ? "Chưa đủ cơ sở kết luận" : e.state_label}>
        {ev.reasons.length ? ev.reasons.join(". ") : "Đang thu thập dữ liệu theo kế hoạch."}. {ev.winner === null ? "Không gắn biến thể thắng." : ""}
      </Notice>
      {observational ? <Notice tone="info" title="Thiết kế quan sát">{ev.causal_note}</Notice> : <p className="text-xs text-muted">{ev.causal_note}</p>}
      {e.state === "running" && !e.sample.plan_met ? <p className="text-sm">Tiếp tục chạy thêm khoảng {e.sample.conversions_needed} {e.primary_metric_label.toLowerCase()} để đạt kế hoạch; khi kết luận, cập nhật bài học vào playbook. <Link className="text-primary hover:underline" href="/automation">Quy tắc tự động</Link> không thay đổi được đối tượng đang thử nghiệm.</p> : null}
    </div>
  );
}

function CreateDrawer({ open, onClose, data, onCreated }: { open: boolean; onClose: () => void; data: ListData | null; onCreated: (id: string) => void }) {
  const toast = useToast();
  const empty = { name: "", hypothesis: "", primary_metric: "qualified_leads", design: "randomized", min_conv: "30", min_exp: "1000", maturity: "7", stopping_rule: "", unit: "Người dùng", targets: [] as string[], a: "", b: "" };
  const [v, setV] = React.useState(empty);
  React.useEffect(() => {
    if (open) setV(empty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const create = useAction(async (key: string) => (await api.post<{ id: string }>("/experiments", {
    name: v.name.trim(), hypothesis: v.hypothesis.trim(), primary_metric: v.primary_metric,
    design: { design: v.design, min_conversions_per_variant: Number(v.min_conv), min_exposures_per_variant: Number(v.min_exp), min_maturity_days: Number(v.maturity), alpha: 0.05 },
    stopping_rule: v.stopping_rule.trim(), randomization_unit: v.unit.trim(), scope_target_ids: v.targets,
    variants: [{ key: "A", name: v.a.trim() }, { key: "B", name: v.b.trim() }]
  }, key)).data);
  const reason = !data?.can_manage ? "Bạn không có quyền tạo thử nghiệm" : v.name.trim().length < 3 ? "Đặt tên thử nghiệm" : v.hypothesis.trim().length < 10 ? "Nêu giả thuyết (ít nhất 10 ký tự)" : v.stopping_rule.trim().length < 5 ? "Cần quy tắc dừng trước khi chạy" : !v.targets.length ? "Chọn đối tượng thử nghiệm" : !v.a.trim() || !v.b.trim() ? "Đặt tên hai biến thể" : !(Number(v.min_conv) > 0) ? "Mẫu tối thiểu phải dương" : null;
  return (
    <Drawer open={open} onClose={onClose} title="Tạo thử nghiệm" width={560} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={create.pending} disabledReason={reason} onClick={async () => {
      const r = await create.run();
      if (r) { toast.push({ tone: "success", title: "Đã tạo thử nghiệm ở trạng thái nháp", detail: "Bấm Bắt đầu để khoá đối tượng và chạy." }); onCreated(r.id); }
      else if (create.error) toast.push({ tone: "danger", title: "Chưa tạo được thử nghiệm", detail: create.error.message });
    }}>Lưu nháp</Button></>}>
      <div className="space-y-3">
        <Field label="Tên thử nghiệm" required htmlFor="ex-name"><Input id="ex-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label="Giả thuyết" required htmlFor="ex-hyp" hint="Điều bạn kỳ vọng thay đổi và vì sao"><Textarea id="ex-hyp" rows={2} value={v.hypothesis} onChange={(e) => setV({ ...v, hypothesis: e.target.value })} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Chỉ số chính" required htmlFor="ex-metric"><Select id="ex-metric" value={v.primary_metric} onChange={(e) => setV({ ...v, primary_metric: e.target.value })}>{data?.catalog.metrics.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</Select></Field>
          <Field label="Thiết kế" required htmlFor="ex-design" hint={v.design === "observational" ? "Quan sát: không kết luận nhân quả" : undefined}><Select id="ex-design" value={v.design} onChange={(e) => setV({ ...v, design: e.target.value })}>{data?.catalog.designs.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</Select></Field>
          <Field label="Chuyển đổi tối thiểu mỗi biến thể" required htmlFor="ex-min"><Input id="ex-min" inputMode="numeric" value={v.min_conv} onChange={(e) => setV({ ...v, min_conv: e.target.value })} /></Field>
          <Field label="Lượt tối thiểu mỗi biến thể" required htmlFor="ex-exp"><Input id="ex-exp" inputMode="numeric" value={v.min_exp} onChange={(e) => setV({ ...v, min_exp: e.target.value })} /></Field>
          <Field label="Ngày trưởng thành dữ liệu" htmlFor="ex-mat"><Input id="ex-mat" inputMode="numeric" value={v.maturity} onChange={(e) => setV({ ...v, maturity: e.target.value })} suffix="ngày" /></Field>
          <Field label="Đơn vị ngẫu nhiên" required htmlFor="ex-unit"><Input id="ex-unit" value={v.unit} onChange={(e) => setV({ ...v, unit: e.target.value })} /></Field>
        </div>
        <Field label="Quy tắc dừng" required htmlFor="ex-stop" hint="Ví dụ: dừng khi mỗi biến thể đạt 30 lead đạt và đủ 14 ngày"><Input id="ex-stop" value={v.stopping_rule} onChange={(e) => setV({ ...v, stopping_rule: e.target.value })} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Biến thể A" required htmlFor="ex-a"><Input id="ex-a" value={v.a} onChange={(e) => setV({ ...v, a: e.target.value })} /></Field>
          <Field label="Biến thể B" required htmlFor="ex-b"><Input id="ex-b" value={v.b} onChange={(e) => setV({ ...v, b: e.target.value })} /></Field>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Đối tượng thử nghiệm ({v.targets.length})</legend>
          <div className="max-h-48 overflow-y-auto rounded-lg border border-border">
            {(data?.target_options ?? []).map((t) => {
              const on = v.targets.includes(t.id);
              return (
                <label key={t.id} className={`flex items-center gap-2 border-b border-border px-3 py-2 text-sm last:border-b-0 ${t.experiment_lock_id ? "opacity-60" : "cursor-pointer hover:bg-subtle"}`} title={t.experiment_lock_id ? `Đang thuộc thử nghiệm ${t.experiment_lock_id}` : undefined}>
                  <input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" disabled={Boolean(t.experiment_lock_id)} checked={on} onChange={() => setV({ ...v, targets: on ? v.targets.filter((x) => x !== t.id) : [...v.targets, t.id] })} />
                  <PlatformIcon provider={t.provider} size={14} /><span className="font-medium text-navy">{t.name}</span>
                  <span className="text-xs text-muted">{t.account_name}{t.experiment_lock_id ? ` · đang thử nghiệm ${t.experiment_lock_id}` : ""}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <Notice tone="info">Thử nghiệm lưu ở trạng thái nháp. Khi bắt đầu, đối tượng được khoá khỏi quy tắc tự động và optimizer khác tới khi kết luận hoặc can thiệp khẩn cấp.</Notice>
        <p className="text-[11px] text-muted">Mức ý nghĩa mặc định 5% (khoảng tin cậy 95%).</p>
      </div>
    </Drawer>
  );
}
