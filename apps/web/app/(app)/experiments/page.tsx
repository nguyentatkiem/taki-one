"use client";
/**
 * S36 Thử nghiệm và vòng lặp học (/experiments, docs/spec/ui/SEO_36.jpg). Registry khoá metric chính và kế hoạch phân
 * tích; đánh giá cho phép "chưa đủ dữ liệu"; trước/sau không phải nhân quả. Sổ bài học: candidate → reviewed → approved →
 * active → expired/revoked, người duyệt khác người đề xuất, phạm vi site/ngành/locale không vượt thử nghiệm.
 */
import * as React from "react";
import Link from "next/link";
import { BarChart3, BookOpen, Check, FlaskConical, Play, Plus } from "lucide-react";
import { Button, Card, Checkbox, EmptyState, Field, Input, KeyValue, LineChart, Modal, Notice, Select, StateBadge, StatusBadge, Tabs, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ActionError, Chip, JobWatcher, MiniTable, VERDICT, labelOfDate } from "@/components/g6-ui";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number, percent, shortDate, signedPercent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface ExpItem { id: string; name: string; site_id: string; hypothesis: string; primary_metric: string; primary_metric_label: string; unit_type: string; status: string; started_on: string | null; ended_on: string | null; observation_days: number; observed_days: number; collecting: boolean; treatment_units: number; comparison_units: number; verdict: string | null; confounders: string[]; version: number; created_by_name: string; lessons: Record<string, number> }
interface ExpList { items: ExpItem[]; metrics: Record<string, string>; snapshots: { id: string; kind: string; period_start: string | null; period_end: string | null; data_through: string | null }[]; can: { manage: boolean; review_lessons: boolean } }
interface ArmWin { clicks: number; impressions: number; ctr: number | null }
interface EvalResult { verdict: string; lift: number | null; diff_in_diff: number | null; reasons: string[]; method: string; observed_days: number; observation_days_required: number; note: string; evaluated_at?: string; treatment?: { units: number; baseline: number | null; current: number | null }; comparison?: { units: number; baseline: number | null; current: number | null } | null }
interface ExpDetail extends Omit<ExpItem, "lessons" | "created_by_name"> {
  guardrail_metrics: string[]; assignment: string; exclusions: string | null; baseline_snapshot_ids: string[]; analysis_plan: string; stopping_criteria: string | null; min_units: number; cooldown_days: number; result: EvalResult | null; created_by_name: string; created_at: string; data_through: string;
  units: { id: string; arm: string; url: string; baseline_value: number | null; current_value: number | null }[];
  arms: { treatment: { units: number; baseline: number | null; current: number | null }; comparison: { units: number; baseline: number | null; current: number | null } | null };
  series: { dates: string[]; treatment_clicks: (number | null)[]; comparison_clicks: (number | null)[]; change_date: string | null } | null;
  window: { observation: { days: number; treatment: ArmWin; comparison: ArmWin; unit: string } | null; baseline: { days: number; treatment: ArmWin; comparison: ArmWin } | null };
  annotations: { id: string; date: string; kind: string; title: string }[];
  lessons: { id: string; title: string; state: string; confidence: string }[];
  audit: { id: string; actor_name: string | null; action: string; summary: string; occurred_at: string }[];
  can: { manage: boolean; start: boolean; evaluate: boolean };
}
interface Lesson { id: string; site_id: string | null; scope: { site_ids?: string[]; locale?: string; industry?: string; page_types?: string[] }; title: string; statement: string; evidence: { type: string; id: string; note?: string }[]; source_type: string; source_id: string | null; confidence: string; applicability: string; state: string; proposed_by_name: string; proposed_by_type: string; reviewed_by_name: string | null; approved_by_name: string | null; expires_at: string | null; version: number; updated_at: string; decision_note: string | null; next_states: string[]; blocked_reason: string | null }

const STATUS: Record<string, { label: string; tone: "info" | "warning" | "success" | "neutral" | "pending" }> = { draft: { label: "Đã đăng ký", tone: "neutral" }, approved: { label: "Đã duyệt", tone: "info" }, running: { label: "Đang chạy", tone: "pending" }, evaluating: { label: "Đang đánh giá", tone: "info" }, concluded: { label: "Đã kết luận", tone: "success" }, stopped: { label: "Đã dừng", tone: "neutral" } };
const UNIT: Record<string, string> = { page: "Trang", template: "Template", url_group: "Nhóm URL", site_phase: "Giai đoạn site" };
const CONF: Record<string, string> = { high: "Cao", medium: "Trung bình", low: "Thấp" };
const ACTION_OF: Record<string, { action: string; label: string; tone: "primary" | "secondary" | "danger" }> = { reviewed: { action: "review", label: "Đánh dấu đã xem xét", tone: "primary" }, approved: { action: "approve", label: "Phê duyệt phạm vi", tone: "primary" }, active: { action: "activate", label: "Kích hoạt", tone: "primary" }, candidate: { action: "return", label: "Trả về ứng viên", tone: "secondary" }, expired: { action: "expire", label: "Hết hạn", tone: "secondary" }, revoked: { action: "revoke", label: "Thu hồi", tone: "danger" } };

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "N/A" : percent(v, 2));
const rel = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || !b ? null : (a - b) / b);

export default function ExperimentsPage() {
  const { session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ id: "", lesson: "", ltab: "candidate" });
  const list = useApi<ExpList>("/experiments");
  const selectedId = url.id || list.data?.items[0]?.id || null;
  const detail = useApi<ExpDetail>(selectedId ? `/experiments/${selectedId}` : null);
  const lessons = useApi<{ items: Lesson[]; can: { review: boolean; propose: boolean } }>("/lessons");
  const [registerOpen, setRegisterOpen] = React.useState(false);
  const [proposeOpen, setProposeOpen] = React.useState(false);
  const [jobId, setJobId] = React.useState<string | null>(null);
  const sites = session?.current?.sites ?? [];

  const evalAct = useAction(async (key: string, id: string, version: number) => api.post<{ job_id: string; result: EvalResult; status: string }>(`/experiments/${id}/evaluate`, { expected_version: version }, key));
  const startAct = useAction(async (key: string, id: string, version: number) => api.post(`/experiments/${id}/start`, { expected_version: version }, key));
  const reloadAll = () => { list.reload(); detail.reload(); lessons.reload(); };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Thử nghiệm và vòng lặp học"
        subtitle="Đánh giá thay đổi có giả thuyết, nhóm so sánh và bài học được duyệt."
        actions={<Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={list.data && !list.data.can.manage ? "Cần quyền quản lý thử nghiệm (experiment.manage)" : null} onClick={() => setRegisterOpen(true)}>Đăng ký thử nghiệm</Button>}
      />
      <Notice tone="info" title="Lưu ý phương pháp">Không coi trước/sau là quan hệ nhân quả; chưa đủ dữ liệu phải giữ kết luận inconclusive. Thử nghiệm SEO dùng cohort trang/template, không ngẫu nhiên theo người dùng.</Notice>
      <MetaBar meta={detail.meta ?? list.meta} onRefresh={reloadAll} />
      <ApiState state={list}>
        {(l) => (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-4">
            <Card title="Registry thử nghiệm" subtitle={`${l.items.length} thử nghiệm`} className="xl:col-span-1" bodyClassName="p-0">
              {l.items.length ? (
                <ul className="divide-y divide-border">
                  {l.items.map((e) => (
                    <li key={e.id}>
                      <button type="button" onClick={() => setUrl({ id: e.id })} aria-current={selectedId === e.id} className={`w-full px-4 py-3 text-left hover:bg-primary-soft/40 focus-visible:outline-2 focus-visible:outline-primary ${selectedId === e.id ? "bg-primary-soft/60" : ""}`}>
                        <span className="block text-sm font-semibold text-navy">{e.name}</span>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={STATUS[e.status]?.tone ?? "neutral"}>{STATUS[e.status]?.label ?? e.status}</StatusBadge>
                          {e.collecting || e.verdict === "insufficient_evidence" ? <Chip tone="warning">Chưa đủ dữ liệu</Chip> : e.verdict ? <Chip tone={VERDICT[e.verdict]?.tone}>{VERDICT[e.verdict]?.label}</Chip> : null}
                        </span>
                        <span className="mt-1 block text-xs text-muted">{e.started_on ? `Ngày ${e.observed_days}/${e.observation_days}` : "Chưa bắt đầu"} · {e.treatment_units} thử / {e.comparison_units || "không có"} so sánh</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <div className="p-4"><EmptyState title="Chưa có thử nghiệm" description="Đăng ký giả thuyết, metric chính, nhóm so sánh và kế hoạch phân tích trước khi thay đổi website." /></div>}
            </Card>

            <div className="space-y-5 xl:col-span-3">
              {!selectedId ? <Card><EmptyState title="Chọn hoặc đăng ký thử nghiệm" description="Chi tiết, xu hướng song song và kết quả đánh giá hiện ở đây." /></Card> : null}
              {selectedId ? <ApiState state={detail}>
                {(e) => {
                  const ow = e.window.observation;
                  const r = e.result;
                  return (
                    <>
                      <Card title={<span className="flex items-center gap-2"><FlaskConical className="h-4 w-4 text-primary" aria-hidden />{e.name}</span>} subtitle={`Giả thuyết: ${e.hypothesis}`}>
                        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                          <KV label="URL thay đổi" value={number(e.arms.treatment.units)} />
                          <KV label="URL so sánh" value={e.arms.comparison ? number(e.arms.comparison.units) : "Không có"} />
                          <KV label="Cửa sổ" value={`${e.observation_days} ngày`} />
                          <KV label={e.started_on ? `Ngày ${e.observed_days}` : "Trạng thái"} value={<StatusBadge tone={e.observed_days < e.observation_days && e.status !== "concluded" ? "warning" : STATUS[e.status]?.tone ?? "neutral"}>{e.observed_days < e.observation_days && e.started_on && e.status !== "concluded" ? "Chưa đủ dữ liệu" : STATUS[e.status]?.label ?? e.status}</StatusBadge>} />
                        </div>
                        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
                          <div className="lg:col-span-2">
                            {ow ? (
                              <MiniTable caption="Chỉ số trung bình mỗi URL trong cửa sổ quan sát" rowKey={(x) => x.k} dense rows={[
                                { k: "Clicks", t: number(ow.treatment.clicks, 1), c: number(ow.comparison.clicks, 1), d: signedPercent(rel(ow.treatment.clicks, ow.comparison.clicks)) },
                                { k: "Impressions", t: number(ow.treatment.impressions), c: number(ow.comparison.impressions), d: signedPercent(rel(ow.treatment.impressions, ow.comparison.impressions)) },
                                { k: "CTR", t: pct(ow.treatment.ctr), c: pct(ow.comparison.ctr), d: ow.treatment.ctr !== null && ow.comparison.ctr !== null ? `${(ow.treatment.ctr - ow.comparison.ctr) * 100 >= 0 ? "+" : ""}${((ow.treatment.ctr - ow.comparison.ctr) * 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} điểm %` : "N/A" }
                              ]} columns={[
                                { key: "k", header: `Chỉ số (${ow.unit})`, cell: (x) => x.k },
                                { key: "t", header: `Nhóm thay đổi (n=${e.arms.treatment.units})`, align: "right", cell: (x) => x.t },
                                { key: "c", header: `Nhóm so sánh (n=${e.arms.comparison?.units ?? 0})`, align: "right", cell: (x) => x.c },
                                { key: "d", header: "Chênh lệch", align: "right", cell: (x) => x.d }
                              ]} footer={`${ow.days} ngày quan sát tới ${labelOfDate(e.data_through)}. Chênh lệch quan sát, không phải kết luận nhân quả.`} />
                            ) : (
                              <KeyValue items={[
                                { label: `Nhóm thử: ${e.primary_metric_label} baseline`, value: e.arms.treatment.baseline === null ? "N/A" : e.primary_metric === "gsc_ctr" ? pct(e.arms.treatment.baseline) : number(e.arms.treatment.baseline, 1) },
                                { label: "Nhóm thử: hiện tại", value: e.arms.treatment.current === null ? "Chưa có số đo" : e.primary_metric === "gsc_ctr" ? pct(e.arms.treatment.current) : number(e.arms.treatment.current, 1) },
                                { label: "Nhóm so sánh", value: e.arms.comparison ? `${pct(e.arms.comparison.baseline)} → ${pct(e.arms.comparison.current)}` : "Không có: chỉ quan sát trước/sau" }
                              ]} />
                            )}
                          </div>
                          <div className="flex flex-col gap-2">
                            <Button variant="primary" icon={<Play className="h-4 w-4" />} loading={startAct.pending} disabledReason={!e.can.manage ? "Cần quyền quản lý thử nghiệm" : e.status !== "draft" ? "Thử nghiệm đã bắt đầu quan sát" : null} onClick={async () => { const x = await startAct.run(e.id, e.version); if (x) { toast.push({ tone: "success", title: "Đã bắt đầu quan sát", detail: "Thay đổi trên website tạo bằng changeset ở màn Xuất bản" }); reloadAll(); } }}>Bắt đầu quan sát</Button>
                            <Button icon={<BarChart3 className="h-4 w-4" />} loading={evalAct.pending} disabledReason={!e.can.manage ? "Cần quyền quản lý thử nghiệm" : !e.can.evaluate ? "Chưa bắt đầu quan sát" : null} onClick={async () => { const x = await evalAct.run(e.id, e.version); if (x) { setJobId(x.data.job_id); toast.push({ tone: x.data.result.verdict === "insufficient_evidence" ? "warning" : "success", title: VERDICT[x.data.result.verdict]?.label ?? x.data.result.verdict, detail: x.data.result.note }); reloadAll(); } }}>Phân tích</Button>
                            <Link href="/publishing" className="inline-flex h-10 items-center justify-center rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle">Chạy canary qua changeset</Link>
                            <Button icon={<BookOpen className="h-4 w-4" />} disabledReason={!lessons.data?.can.propose ? "Cần quyền quản lý thử nghiệm" : !r ? "Cần đánh giá trước khi đề xuất bài học" : null} onClick={() => setProposeOpen(true)}>Đề xuất bài học</Button>
                          </div>
                        </div>
                        <JobWatcher jobId={jobId} label="Đánh giá thử nghiệm" />
                        <ActionError error={evalAct.error ?? startAct.error} />
                      </Card>

                      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
                        <Card title="Xu hướng song song" subtitle="Clicks trung bình mỗi URL: nhóm thay đổi so với nhóm so sánh" className="lg:col-span-3">
                          {e.series ? (
                            <>
                              <LineChart labels={e.series.dates.map(shortDate)} series={[{ key: "t", label: `Nhóm thay đổi (${e.arms.treatment.units} URL)`, color: "#0176D3", values: e.series.treatment_clicks }, { key: "c", label: `Nhóm so sánh (${e.arms.comparison?.units ?? 0} URL)`, color: "#00B8D9", values: e.series.comparison_clicks, dashed: true }]} yFormat={(v) => number(v, 1)} yLabel="Clicks TB/URL/ngày" summary={`Hai nhóm từ ${e.series.dates[0]} đến ${e.series.dates[e.series.dates.length - 1]}; thay đổi áp dụng ngày ${e.series.change_date ?? "chưa có"}`} />
                              <p className="mt-2 text-xs text-muted">Áp dụng thay đổi: {labelOfDate(e.series.change_date)}{e.annotations.length ? ` · Ghi chú: ${e.annotations.map((a) => `${shortDate(a.date)} ${a.title}`).join("; ")}` : ""}</p>
                            </>
                          ) : <EmptyState title="Chưa có chuỗi ngày theo nhóm" description="Thử nghiệm này chỉ lưu baseline/hiện tại theo đơn vị." />}
                          <div className="mt-3 rounded-md border border-border bg-subtle/50 px-3 py-2 text-sm">
                            <span className="font-semibold text-navy">Yếu tố nhiễu: </span>
                            {e.confounders.length ? e.confounders.map((c) => <Chip key={c} tone="ai">{c}</Chip>) : <span className="text-muted">Chưa ghi nhận</span>}
                          </div>
                        </Card>
                        <Card title="Kết quả đánh giá" subtitle={r?.evaluated_at ? `Đánh giá ${dateTime(r.evaluated_at)}` : "Chưa đánh giá"} className="lg:col-span-2">
                          {r ? (
                            <div className="space-y-2 text-sm">
                              <p className="flex flex-wrap items-center gap-2"><StatusBadge tone={VERDICT[r.verdict]?.tone ?? "neutral"}>{VERDICT[r.verdict]?.label ?? r.verdict}</StatusBadge><span className="text-xs text-muted">{r.method}</span></p>
                              <KeyValue items={[
                                { label: "Ngày quan sát", value: `${r.observed_days}/${r.observation_days_required}` },
                                { label: "Thay đổi nhóm thử", value: signedPercent(r.lift) },
                                { label: "Chênh lệch so với nhóm so sánh", value: r.diff_in_diff === null ? "N/A (không có đối chứng)" : signedPercent(r.diff_in_diff) }
                              ]} />
                              <ul className="space-y-0.5 text-xs text-muted">{r.reasons.map((x) => <li key={x}>• {x}</li>)}</ul>
                              <Notice tone={r.verdict === "insufficient_evidence" ? "warning" : "info"}>{r.note}</Notice>
                            </div>
                          ) : <EmptyState title="Chưa có kết quả" description="Bấm Phân tích khi đã bắt đầu quan sát; đánh giá sớm trả về chưa đủ dữ liệu." />}
                        </Card>
                      </div>

                      <Card title="Kế hoạch đã khoá khi đăng ký" subtitle={`Đăng ký bởi ${e.created_by_name} · ${dateTime(e.created_at)}`}>
                        <div className="grid grid-cols-1 gap-x-8 md:grid-cols-2">
                          <KeyValue items={[
                            { label: "Metric chính", value: e.primary_metric_label },
                            { label: "Guardrail", value: e.guardrail_metrics.length ? e.guardrail_metrics.map((g) => l.metrics[g] ?? g).join(", ") : "Không" },
                            { label: "Đơn vị", value: UNIT[e.unit_type] ?? e.unit_type },
                            { label: "Quan sát tối thiểu", value: `${e.observation_days} ngày, ≥ ${e.min_units} đơn vị` },
                            { label: "Cooldown", value: `${e.cooldown_days} ngày` },
                            { label: "Baseline snapshot", value: e.baseline_snapshot_ids.join(", ") }
                          ]} />
                          <dl className="space-y-2 py-2 text-sm">
                            <Def label="Phân nhóm" v={e.assignment} />
                            <Def label="Loại trừ" v={e.exclusions ?? "Không"} />
                            <Def label="Kế hoạch phân tích" v={e.analysis_plan} />
                            <Def label="Điều kiện dừng" v={e.stopping_criteria ?? "Chưa đặt"} />
                          </dl>
                        </div>
                        <details className="mt-3">
                          <summary className="cursor-pointer text-sm font-semibold text-primary">Đơn vị thử nghiệm ({e.units.length})</summary>
                          <div className="mt-2">
                            <MiniTable caption="Đơn vị thử nghiệm" rowKey={(u) => u.id} rows={e.units} dense columns={[
                              { key: "a", header: "Nhóm", cell: (u) => (u.arm === "treatment" ? "Thay đổi" : "So sánh") },
                              { key: "u", header: "URL", cell: (u) => <span className="break-all text-xs">{u.url}</span> },
                              { key: "b", header: "Baseline", align: "right", cell: (u) => (u.baseline_value === null ? "N/A" : e.primary_metric === "gsc_ctr" ? pct(u.baseline_value) : number(u.baseline_value, 1)) },
                              { key: "c", header: "Hiện tại", align: "right", cell: (u) => (u.current_value === null ? "N/A" : e.primary_metric === "gsc_ctr" ? pct(u.current_value) : number(u.current_value, 1)) }
                            ]} />
                          </div>
                        </details>
                      </Card>
                      <ProposeLesson open={proposeOpen} onClose={() => setProposeOpen(false)} exp={e} onDone={() => { setProposeOpen(false); lessons.reload(); }} />
                    </>
                  );
                }}
              </ApiState> : null}
            </div>
          </div>
        )}
      </ApiState>

      <Card title="Sổ tay bài học" subtitle="Chỉ dùng bài học còn hiệu lực đúng phạm vi; không áp cho site hay tenant khác">
        <ApiState state={lessons}>
          {(ls) => {
            const groups: Record<string, string[]> = { candidate: ["candidate"], reviewed: ["reviewed", "approved"], active: ["active"], closed: ["expired", "revoked"] };
            const rows = ls.items.filter((x) => groups[url.ltab]?.includes(x.state));
            return (
              <>
                <Tabs value={url.ltab as "candidate"} onChange={(v) => setUrl({ ltab: v })} tabs={[
                  { key: "candidate", label: "Ứng viên", badge: <Chip>{ls.items.filter((x) => x.state === "candidate").length}</Chip> },
                  { key: "reviewed", label: "Đã xem xét / duyệt", badge: <Chip>{ls.items.filter((x) => ["reviewed", "approved"].includes(x.state)).length}</Chip> },
                  { key: "active", label: "Đang hiệu lực", badge: <Chip>{ls.items.filter((x) => x.state === "active").length}</Chip> },
                  { key: "closed", label: "Hết hạn / thu hồi", badge: <Chip>{ls.items.filter((x) => ["expired", "revoked"].includes(x.state)).length}</Chip> }
                ]} />
                <div className="mt-3">
                  <MiniTable caption="Bài học" rowKey={(x) => x.id} rows={rows} onRowClick={(x) => setUrl({ lesson: x.id })} columns={[
                    { key: "t", header: "Bài học", cell: (x) => <span><span className="font-semibold text-navy">{x.title}</span><span className="block text-xs text-muted">{x.statement}</span></span> },
                    { key: "s", header: "Trạng thái", cell: (x) => <StateBadge state={x.state} /> },
                    { key: "c", header: "Độ tin cậy", cell: (x) => CONF[x.confidence] ?? x.confidence },
                    { key: "p", header: "Phạm vi", cell: (x) => <span className="text-xs">{(x.scope.site_ids ?? []).map((s) => sites.find((y) => y.id === s)?.domain ?? s).join(", ") || "Chưa có"}{x.scope.locale ? ` · ${x.scope.locale}` : ""}</span> },
                    { key: "by", header: "Đề xuất", cell: (x) => <span className="text-xs">{x.proposed_by_name}</span> },
                    { key: "e", header: "Hạn", cell: (x) => labelOfDate(x.expires_at) }
                  ]} />
                </div>
                <LessonReview lesson={ls.items.find((x) => x.id === url.lesson) ?? null} canReview={ls.can.review} sites={sites} onClose={() => setUrl({ lesson: null })} onDone={() => { lessons.reload(); list.reload(); }} />
              </>
            );
          }}
        </ApiState>
      </Card>

      <Card title="Vòng lặp học" subtitle="Từ thử nghiệm đến đánh giá rồi phê duyệt để cập nhật tri thức cho agent">
        <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {["Đề xuất giả thuyết và đăng ký", "Chạy thử nghiệm qua changeset", "Phân tích và kết luận", "Duyệt bài học có phạm vi"].map((s, i) => (
            <li key={s} className="flex items-center gap-3 rounded-lg border border-border px-4 py-3 text-sm font-semibold text-navy"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary-soft text-primary">{i + 1}</span>{s}</li>
          ))}
        </ol>
      </Card>

      {list.data ? <RegisterExperiment open={registerOpen} onClose={() => setRegisterOpen(false)} list={list.data} sites={sites} onDone={(id) => { setRegisterOpen(false); list.reload(); setUrl({ id }); }} /> : null}
    </div>
  );
}

function KV({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <div className="mt-0.5 text-lg font-bold text-navy">{value}</div>
    </div>
  );
}

function Def({ label, v }: { label: string; v: string }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="text-text">{v}</dd>
    </div>
  );
}

function lines(s: string): string[] {
  return s.split(/\n+/).map((x) => x.trim()).filter(Boolean);
}

function RegisterExperiment({ open, onClose, list, sites, onDone }: { open: boolean; onClose: () => void; list: ExpList; sites: { id: string; domain: string }[]; onDone: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ site_id: sites[0]?.id ?? "", name: "", hypothesis: "", primary_metric: "gsc_ctr", guardrails: [] as string[], unit_type: "page", treatment: "", comparison: "", snapshot: list.snapshots[0]?.id ?? "", observation_days: "", min_units: "", cooldown_days: "", assignment: "", exclusions: "", analysis_plan: "", stopping_criteria: "", confounders: "" });
  const set = (k: keyof typeof f, v: string | string[]) => setF((x) => ({ ...x, [k]: v }));
  const act = useAction(async (key: string) => api.post<{ id: string; note: string | null }>("/experiments", {
    site_id: f.site_id, name: f.name, hypothesis: f.hypothesis, primary_metric: f.primary_metric, unit_type: f.unit_type,
    treatment_ids: lines(f.treatment), ...(lines(f.comparison).length ? { comparison_ids: lines(f.comparison) } : {}), baseline_snapshot_ids: f.snapshot ? [f.snapshot] : [],
    observation_days: Number(f.observation_days), min_units: Number(f.min_units), cooldown_days: Number(f.cooldown_days), analysis_plan: f.analysis_plan, assignment: f.assignment,
    ...(f.exclusions.trim() ? { exclusions: f.exclusions.trim() } : {}), ...(f.stopping_criteria.trim() ? { stopping_criteria: f.stopping_criteria.trim() } : {}),
    ...(f.guardrails.length ? { guardrail_metrics: f.guardrails } : {}), ...(lines(f.confounders).length ? { confounders: lines(f.confounders) } : {})
  }, key), { silent: true });
  const fe = act.error?.fieldErrors ?? {};
  const missing = !f.name || !f.hypothesis || !lines(f.treatment).length || !f.observation_days || !f.min_units || f.cooldown_days === "" || !f.analysis_plan || !f.assignment || !f.snapshot;
  return (
    <Modal open={open} onClose={onClose} title="Đăng ký thử nghiệm" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={missing ? "Điền đủ các trường bắt buộc (cửa sổ quan sát không có mặc định)" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã đăng ký thử nghiệm", detail: r.data.note ?? "Metric chính và kế hoạch phân tích đã khoá" }); onDone(r.data.id); } }}>Đăng ký</Button></>}>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Website" required htmlFor="x-site"><Select id="x-site" value={f.site_id} onChange={(e) => set("site_id", e.target.value)}>{sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select></Field>
        <Field label="Tên thử nghiệm" required htmlFor="x-name" error={fe.name}><Input id="x-name" value={f.name} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label="Giả thuyết" required htmlFor="x-h" className="md:col-span-2" error={fe.hypothesis}><Textarea id="x-h" rows={2} value={f.hypothesis} onChange={(e) => set("hypothesis", e.target.value)} /></Field>
        <Field label="Metric chính (khoá khi đăng ký)" required htmlFor="x-m" error={fe.primary_metric}><Select id="x-m" value={f.primary_metric} onChange={(e) => set("primary_metric", e.target.value)}>{Object.entries(list.metrics).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Đơn vị" required htmlFor="x-u"><Select id="x-u" value={f.unit_type} onChange={(e) => set("unit_type", e.target.value)}>{Object.entries(UNIT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <fieldset className="md:col-span-2"><legend className="mb-1 text-sm font-semibold text-navy">Guardrail</legend><div className="flex flex-wrap gap-4">{Object.entries(list.metrics).filter(([k]) => k !== f.primary_metric).map(([k, v]) => <Checkbox key={k} label={v} checked={f.guardrails.includes(k)} onChange={(c) => set("guardrails", c ? [...f.guardrails, k] : f.guardrails.filter((x) => x !== k))} />)}</div></fieldset>
        <Field label="URL nhóm thay đổi (mỗi dòng một URL hoặc đường dẫn)" required htmlFor="x-t" error={fe.treatment_ids}><Textarea id="x-t" rows={4} value={f.treatment} onChange={(e) => set("treatment", e.target.value)} placeholder="/blog/crm-cho-doanh-nghiep-nho/" /></Field>
        <Field label="URL nhóm so sánh (để trống = chỉ quan sát trước/sau)" htmlFor="x-c" error={fe.comparison_ids}><Textarea id="x-c" rows={4} value={f.comparison} onChange={(e) => set("comparison", e.target.value)} /></Field>
        <Field label="Phân nhóm" required htmlFor="x-a" hint="Cách chia nhóm, ví dụ ghép cặp theo impressions" error={fe.assignment}><Textarea id="x-a" rows={2} value={f.assignment} onChange={(e) => set("assignment", e.target.value)} /></Field>
        <Field label="Loại trừ" htmlFor="x-e"><Textarea id="x-e" rows={2} value={f.exclusions} onChange={(e) => set("exclusions", e.target.value)} /></Field>
        <Field label="Baseline snapshot" required htmlFor="x-s"><Select id="x-s" value={f.snapshot} onChange={(e) => set("snapshot", e.target.value)}>{list.snapshots.map((s) => <option key={s.id} value={s.id}>{s.id} · {s.kind} · tới {labelOfDate(s.data_through)}</option>)}</Select></Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Quan sát (ngày)" required htmlFor="x-o" error={fe.observation_days}><Input id="x-o" type="number" min={1} max={365} value={f.observation_days} onChange={(e) => set("observation_days", e.target.value)} /></Field>
          <Field label="Đơn vị tối thiểu" required htmlFor="x-n" error={fe.min_units}><Input id="x-n" type="number" min={1} value={f.min_units} onChange={(e) => set("min_units", e.target.value)} /></Field>
          <Field label="Cooldown (ngày)" required htmlFor="x-cd" error={fe.cooldown_days}><Input id="x-cd" type="number" min={0} value={f.cooldown_days} onChange={(e) => set("cooldown_days", e.target.value)} /></Field>
        </div>
        <Field label="Kế hoạch phân tích" required htmlFor="x-p" className="md:col-span-2" error={fe.analysis_plan}><Textarea id="x-p" rows={2} value={f.analysis_plan} onChange={(e) => set("analysis_plan", e.target.value)} /></Field>
        <Field label="Điều kiện dừng" htmlFor="x-st"><Textarea id="x-st" rows={2} value={f.stopping_criteria} onChange={(e) => set("stopping_criteria", e.target.value)} /></Field>
        <Field label="Biến nhiễu đã biết (mỗi dòng một mục)" htmlFor="x-cf"><Textarea id="x-cf" rows={2} value={f.confounders} onChange={(e) => set("confounders", e.target.value)} /></Field>
      </div>
      <div className="mt-3"><ActionError error={act.error} /></div>
    </Modal>
  );
}

function ProposeLesson({ open, onClose, exp, onDone }: { open: boolean; onClose: () => void; exp: ExpDetail; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ title: "", statement: "", applicability: "", confidence: "low" });
  const act = useAction(async (key: string) => api.post("/lessons", { experiment_id: exp.id, title: f.title, statement: f.statement, applicability: f.applicability, confidence: f.confidence, scope: { site_ids: [exp.site_id] } }, key), { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Đề xuất bài học từ thử nghiệm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={f.title.length < 5 || f.statement.length < 10 || f.applicability.length < 5 ? "Điền tiêu đề, nội dung và phạm vi áp dụng" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo bài học ứng viên", detail: "Cần người khác xem xét và phê duyệt" }); onDone(); } }}>Đề xuất</Button></>}>
      <div className="space-y-3">
        <Notice tone="info">Phạm vi mặc định là website của thử nghiệm. Kết luận hiện tại: {exp.result ? VERDICT[exp.result.verdict]?.label : "chưa đánh giá"}.</Notice>
        <Field label="Tiêu đề" required htmlFor="l-t"><Input id="l-t" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Nội dung bài học" required htmlFor="l-s"><Textarea id="l-s" rows={3} value={f.statement} onChange={(e) => setF({ ...f, statement: e.target.value })} /></Field>
        <Field label="Phạm vi áp dụng" required htmlFor="l-a"><Input id="l-a" value={f.applicability} onChange={(e) => setF({ ...f, applicability: e.target.value })} /></Field>
        <Field label="Độ tin cậy" htmlFor="l-c"><Select id="l-c" value={f.confidence} onChange={(e) => setF({ ...f, confidence: e.target.value })}>{Object.entries(CONF).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <ActionError error={act.error} />
      </div>
    </Modal>
  );
}

function LessonReview({ lesson, canReview, sites, onClose, onDone }: { lesson: Lesson | null; canReview: boolean; sites: { id: string; domain: string }[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [scopeSites, setScopeSites] = React.useState<string[]>([]);
  const [locale, setLocale] = React.useState("");
  const [industry, setIndustry] = React.useState("");
  const [expires, setExpires] = React.useState("");
  const [note, setNote] = React.useState("");
  React.useEffect(() => {
    if (!lesson) return;
    setScopeSites(lesson.scope.site_ids ?? []);
    setLocale(lesson.scope.locale ?? "");
    setIndustry(lesson.scope.industry ?? "");
    setExpires(lesson.expires_at ?? "");
    setNote("");
  }, [lesson]);
  const act = useAction(async (key: string, action: string) => api.post<{ state: string; note: string | null }>(`/lessons/${lesson!.id}/review`, {
    action, expected_version: lesson!.version, ...(note.trim() ? { note: note.trim() } : {}),
    ...(["approve", "activate", "review"].includes(action) && scopeSites.length ? { scope: { site_ids: scopeSites, ...(locale ? { locale } : {}), ...(industry ? { industry } : {}), ...(lesson!.scope.page_types ? { page_types: lesson!.scope.page_types } : {}) } } : {}),
    ...(action === "activate" && expires ? { expires_at: expires } : {})
  }, key), { silent: true });
  if (!lesson) return null;
  const run = async (action: string) => {
    const r = await act.run(action);
    if (r) {
      toast.push({ tone: "success", title: `Bài học chuyển sang ${r.data.state}`, detail: r.data.note ?? undefined });
      onDone();
      onClose();
    }
  };
  return (
    <Modal open onClose={onClose} title={lesson.title} size="lg" footer={
      <>
        <Button onClick={onClose}>Đóng</Button>
        {lesson.next_states.map((st) => {
          const a = ACTION_OF[st];
          if (!a) return null;
          const guard = ["review", "approve", "activate"].includes(a.action) ? lesson.blocked_reason : !canReview ? "Cần quyền duyệt bài học" : null;
          const needNote = ["revoke", "return"].includes(a.action) && note.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null;
          const needExp = a.action === "activate" && !expires ? "Chọn ngày hết hạn trước khi kích hoạt" : null;
          const needScope = ["approve", "activate"].includes(a.action) && !scopeSites.length ? "Chọn ít nhất một site trong phạm vi" : null;
          return <Button key={st} variant={a.tone === "danger" ? "danger" : a.tone === "primary" ? "primary" : "secondary"} loading={act.pending} disabledReason={guard ?? needNote ?? needExp ?? needScope} onClick={() => run(a.action)}>{a.label}</Button>;
        })}
      </>
    }>
      <div className="space-y-4 text-sm">
        <p className="flex flex-wrap items-center gap-2"><StateBadge state={lesson.state} /><Chip>Độ tin cậy {CONF[lesson.confidence]}</Chip><span className="text-xs text-muted">Đề xuất: {lesson.proposed_by_name}{lesson.reviewed_by_name ? ` · Xem xét: ${lesson.reviewed_by_name}` : ""}{lesson.approved_by_name ? ` · Duyệt: ${lesson.approved_by_name}` : ""}</span></p>
        <p className="text-text">{lesson.statement}</p>
        <section>
          <h3 className="font-semibold text-navy">Bằng chứng</h3>
          {lesson.evidence.length ? <ul className="mt-1 space-y-1">{lesson.evidence.map((e) => <li key={`${e.type}-${e.id}`} className="text-xs">• {e.type}: {e.type === "experiment" ? <Link className="font-semibold text-primary hover:underline" href={`/experiments?id=${e.id}`}>{e.id}</Link> : e.id}{e.note ? ` · ${e.note}` : ""}</li>)}</ul> : <p className="text-xs text-danger">Không có bằng chứng: không nên duyệt.</p>}
          <p className="mt-1 text-xs text-muted">Áp dụng: {lesson.applicability}</p>
        </section>
        <fieldset disabled={!["candidate", "reviewed", "approved"].includes(lesson.state)} className="space-y-3 rounded-lg border border-border p-3">
          <legend className="px-1 font-semibold text-navy">Phạm vi áp dụng</legend>
          <div className="flex flex-wrap gap-4">{sites.map((s) => <Checkbox key={s.id} label={s.domain} checked={scopeSites.includes(s.id)} onChange={(c) => setScopeSites((x) => (c ? [...x, s.id] : x.filter((y) => y !== s.id)))} />)}</div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Field label="Locale" htmlFor="ls-l"><Input id="ls-l" value={locale} onChange={(e) => setLocale(e.target.value)} placeholder="vi-VN" /></Field>
            <Field label="Ngành" htmlFor="ls-i"><Input id="ls-i" value={industry} onChange={(e) => setIndustry(e.target.value)} /></Field>
            <Field label="Hết hạn (bắt buộc khi kích hoạt)" htmlFor="ls-e"><Input id="ls-e" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
          </div>
          <p className="text-xs text-muted">Không chọn site ngoài website của thử nghiệm; bài học không tự áp cho mọi tenant và không tự đổi policy tự động.</p>
        </fieldset>
        <Field label="Ghi chú quyết định" htmlFor="ls-n" hint="Bắt buộc khi thu hồi hoặc trả về"><Textarea id="ls-n" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {lesson.decision_note ? <p className="text-xs text-muted">Ghi chú trước: {lesson.decision_note}</p> : null}
        {lesson.blocked_reason ? <Notice tone="warning">{lesson.blocked_reason}</Notice> : null}
        <ActionError error={act.error} />
        <p className="text-xs text-muted"><Check className="mr-1 inline h-3 w-3" aria-hidden />Cập nhật {dateTime(lesson.updated_at)} · phiên bản {lesson.version}</p>
      </div>
    </Modal>
  );
}
