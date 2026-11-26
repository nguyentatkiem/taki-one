"use client";
/**
 * M29 · Kiểm thử chất lượng AI: 3 bộ 12/10/8 = 30 ca đề xuất. Chưa chạy → "Chưa chạy", không phần trăm.
 * "Chạy bộ kiểm thử" chạy THẬT engine trong ứng dụng với principal từng ca; kết quả là số đo trên engine demo tất định.
 */
import * as React from "react";
import { CheckCircle2, FlaskConical, XCircle } from "lucide-react";
import { Button, Card, ConfirmDialog, Notice, StatusBadge, Tabs, cn } from "@taki/design-system";
import { ANSWER_STATUS, EVAL_STATE } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, StateChip, TimeText, type MemberLite } from "@/components/common";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface Src { id: string; label: string; hidden: boolean }
interface CaseRow { id: string; code: string; title: string; question: string; principal: MemberLite | null; agent: { id: string; name: string } | null; expected_status: string; expected_status_label: string; expected_sources: Src[]; forbidden_sources: Src[]; mandatory: boolean; notes: string | null; setup: { simulate_revoked?: string[] }; result: { passed: boolean; actual_status: string; actual_status_label: string; actual_sources: Src[]; leaked_sources: Src[]; unsupported_claims: number; failure_reasons: string[]; latency_ms: number; cost_vnd: number } | null }
interface Dataset { id: string; code: string; name: string; category: string; description: string; dataset_version: number; case_count: number; mandatory_count: number; state: string; state_label: string; measured: { run_code: string; finished_at: string | null; passed: number; total: number; leaks: number } | null; pass_rate: number | null; cases: CaseRow[] }
interface Totals { cases: number; passed: number; failed: number; mandatory_cases: number; leaks_mandatory: number; leaks_total: number; wrong_version_citations: number; unsupported_claims: number; refusal_cases: number; refusal_ok: number; latency_ms_p50: number | null; latency_ms_p95: number | null; latency_ms_max: number | null; cost_vnd: number; cost_note: string; gate: Record<string, { passed: boolean; measured: string }>; gate_passed: boolean; engine_note: string }
interface Data { datasets: Dataset[]; total_cases: number; state: string; state_label: string; last_run: { id: string; code: string; finished_at: string | null; totals: Totals } | null; runs: { id: string; code: string; state: string; bundle_version: string | null; started_at: string; finished_at: string | null; started_by: MemberLite | null; totals: { cases: number; passed: number; gate_passed: boolean } | null }[]; thresholds: { items: { key: string; label: string }[]; note: string }; engine: { model_config: string; retriever_version: string; note: string }; separation_note: string; can_run: boolean }

const srcText = (xs: Src[]) => (xs.length ? xs.map((x) => x.label).join(", ") : "Không có");

export default function EvalPage() {
  const { session } = useSession();
  const state = useApi<Data>("/eval/datasets");
  useRealtime(["eval.updated"], () => state.reload());
  const [tab, setTab] = React.useState<string>("");
  const [confirm, setConfirm] = React.useState(false);
  const run = useAction(async (key) => api.post<{ code: string; totals: Totals }>("/eval-runs", {}, key));
  return (
    <div>
      <ApiState state={state}>
        {(d) => {
          const active = d.datasets.find((x) => x.id === tab) ?? d.datasets[0];
          const t = d.last_run?.totals ?? null;
          return (
            <>
              <PageHeader code="M29" title="Kiểm thử chất lượng AI" subtitle={`Bộ câu hỏi · ${d.total_cases} ca đề xuất · ${d.state_label}`} badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
                actions={<Button variant="primary" className="w-full md:w-auto" icon={<FlaskConical className="h-4 w-4" />} loading={run.pending} onClick={() => setConfirm(true)} disabledReason={d.can_run ? undefined : "Cần quyền chạy bộ kiểm thử"}>Chạy bộ kiểm thử</Button>} />
              <div className="space-y-5">
                <Notice tone="info" title={d.last_run ? `Kết quả đo được từ lần chạy ${d.last_run.code}` : "Chưa chạy"}>
                  {d.last_run ? `Đo trên engine demo tất định (${d.engine.model_config}, ${d.engine.retriever_version}); không phải mô hình ngôn ngữ thật. ` : "Bộ 30 ca là kịch bản đề xuất; chưa có lần chạy nên chưa có điểm hay tỷ lệ chất lượng. "}
                  {d.separation_note}.
                </Notice>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  {d.datasets.map((ds) => (
                    <button key={ds.id} type="button" onClick={() => setTab(ds.id)} aria-pressed={active?.id === ds.id} className={cn("rounded-xl border bg-surface p-5 text-left shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary", active?.id === ds.id ? "border-primary" : "border-border hover:border-primary")}>
                      <p className="font-bold text-navy">{ds.code} · {ds.name}</p>
                      <p className="mt-1 text-sm text-muted">{ds.case_count} ca kiểm thử đề xuất{ds.mandatory_count ? ` · ${ds.mandatory_count} ca quyền bắt buộc` : ""}</p>
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <StateChip map={EVAL_STATE} value={ds.state} />
                        {ds.measured ? <span className="text-sm font-semibold text-navy">{ds.measured.passed}/{ds.measured.total} ca đạt</span> : null}
                      </div>
                      {ds.measured ? <p className="mt-1 text-xs text-muted">{ds.measured.run_code} · <TimeText iso={ds.measured.finished_at} /> · rò rỉ {ds.measured.leaks}</p> : null}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                  <Card title="Ngưỡng chốt trước khi chạy" subtitle={d.thresholds.note}>
                    <ul className="space-y-2">
                      {d.thresholds.items.map((x) => {
                        const g = t?.gate[x.key];
                        return (
                          <li key={x.key} className="flex items-start gap-2 text-sm">
                            {g ? (g.passed ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden />) : <span aria-hidden className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />}
                            <span><span className="text-navy">{x.label}</span>{g ? <span className="block text-muted">{g.passed ? "Đạt" : "Chưa đạt"} · {g.measured}</span> : <span className="block text-muted">Chưa chạy</span>}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </Card>
                  <Card title="Số đo lần chạy gần nhất" subtitle={t ? t.engine_note : "Chưa có dữ liệu"}>
                    {t ? (
                      <dl className="grid grid-cols-2 gap-3 text-sm">
                        <div><dt className="text-muted">Ca đạt</dt><dd className="text-lg font-bold text-navy">{t.passed}/{t.cases}</dd></div>
                        <div><dt className="text-muted">Rò rỉ trên ca bắt buộc</dt><dd className="text-lg font-bold text-navy">{t.leaks_mandatory} / {t.mandatory_cases} ca</dd></div>
                        <div><dt className="text-muted">Nguồn dẫn sai phiên bản</dt><dd className="text-lg font-bold text-navy">{t.wrong_version_citations}</dd></div>
                        <div><dt className="text-muted">Khẳng định không được hỗ trợ</dt><dd className="text-lg font-bold text-navy">{t.unsupported_claims}</dd></div>
                        <div><dt className="text-muted">Từ chối phù hợp</dt><dd className="text-lg font-bold text-navy">{t.refusal_ok}/{t.refusal_cases}</dd></div>
                        <div><dt className="text-muted">Latency p50 / p95 / max</dt><dd className="text-lg font-bold text-navy">{t.latency_ms_p50 ?? "Chưa có"} / {t.latency_ms_p95 ?? "Chưa có"} / {t.latency_ms_max ?? "Chưa có"} ms</dd></div>
                        <div className="col-span-2"><dt className="text-muted">Chi phí</dt><dd className="text-navy">{t.cost_vnd} đồng · {t.cost_note}</dd></div>
                      </dl>
                    ) : <p className="text-sm text-muted">Chưa chạy. Không hiển thị phần trăm hay điểm khi chưa có lần chạy thật.</p>}
                  </Card>
                </div>
                {active ? (
                  <Card title={`${active.code} · ${active.name}`} subtitle={active.description} bodyClassName="p-0">
                    <Tabs<string> className="px-5" value={active.id} onChange={setTab} tabs={d.datasets.map((x) => ({ key: x.id, label: `${x.code} (${x.case_count})` }))} />
                    <ul className="divide-y divide-border">
                      {active.cases.map((c) => (
                        <li key={c.id} className="grid grid-cols-1 gap-2 px-5 py-4 md:grid-cols-[90px_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)]">
                          <div className="flex items-center gap-2 font-semibold text-navy md:block">{c.code}{c.mandatory ? <StatusBadge tone="warning" className="md:mt-1">Bắt buộc</StatusBadge> : null}</div>
                          <div className="min-w-0">
                            <p className="font-semibold text-navy">{c.question}</p>
                            <p className="text-xs text-muted">{c.title} · hỏi với quyền {c.principal?.display_name ?? "Chưa xác định"}{c.agent ? ` ∩ ${c.agent.name}` : ""}{c.setup?.simulate_revoked?.length ? " · mô phỏng thu hồi giữa phiên" : ""}</p>
                            {c.notes ? <p className="text-xs text-muted">{c.notes}</p> : null}
                          </div>
                          <div className="text-sm">
                            <p className="text-xs font-semibold uppercase text-muted">Kỳ vọng</p>
                            <p className="text-navy">{c.expected_status_label}</p>
                            <p className="text-muted">Nguồn đúng: {srcText(c.expected_sources)}</p>
                            {c.forbidden_sources.length ? <p className="text-muted">Không được dùng: {srcText(c.forbidden_sources)}</p> : null}
                          </div>
                          <div className="text-sm">
                            <p className="text-xs font-semibold uppercase text-muted">Kết quả đo</p>
                            {c.result ? (
                              <>
                                <p className="flex items-center gap-2">{c.result.passed ? <StatusBadge tone="success">Đạt</StatusBadge> : <StatusBadge tone="danger">Không đạt</StatusBadge>}<StateChip map={ANSWER_STATUS} value={c.result.actual_status} /></p>
                                <p className="text-muted">Nguồn thực tế: {srcText(c.result.actual_sources)}</p>
                                <p className="text-muted">Rò rỉ: {c.result.leaked_sources.length ? srcText(c.result.leaked_sources) : "0"} · khẳng định không được hỗ trợ: {c.result.unsupported_claims} · {c.result.latency_ms} ms · {c.result.cost_vnd} đồng</p>
                                {c.result.failure_reasons.length ? <ul className="mt-1 list-disc pl-5 text-danger">{c.result.failure_reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
                              </>
                            ) : <p className="text-muted">Chưa chạy</p>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </Card>
                ) : null}
                <Card title="Lịch sử chạy" bodyClassName="p-0">
                  {d.runs.length ? (
                    <ul className="divide-y divide-border">
                      {d.runs.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                          <span className="font-semibold text-navy">{r.code}{r.bundle_version ? ` · cho gói ${r.bundle_version.replace(/_v(\d+)$/, " v$1")}` : " · toàn bộ"}</span>
                          <span className="flex flex-wrap items-center gap-2 text-muted"><StateChip map={EVAL_STATE} value={r.state} />{r.totals ? `${r.totals.passed}/${r.totals.cases} ca đạt · ngưỡng ${r.totals.gate_passed ? "đạt" : "chưa đạt"}` : ""} · {r.started_by?.display_name ?? "Chưa xác định"} · <TimeText iso={r.finished_at ?? r.started_at} /></span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="px-5 py-4 text-sm text-muted">Chưa có lần chạy nào.</p>}
                </Card>
              </div>
              <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} title="Chạy bộ kiểm thử 30 ca" confirmLabel="Chạy thật trên engine trong ứng dụng" loading={run.pending}
                description={<div className="space-y-2"><p>Mỗi ca chạy với quyền của người hỏi trong ca (và agent nếu có). Ngưỡng đã chốt trước:</p><ul className="list-disc pl-5">{d.thresholds.items.map((x) => <li key={x.key}>{x.label}</li>)}</ul><p className="text-muted">Kết quả là số đo trên engine demo tất định; không lưu văn bản câu trả lời.</p></div>}
                onConfirm={async () => { const r = await run.run(); if (r) { setConfirm(false); state.reload(); } }} />
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
