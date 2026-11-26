"use client";
/**
 * S39 AI Agent và vòng lặp cải tiến (bố cục PEOPLE_39): console 8 vai trò (4 thẻ nổi bật), kế hoạch giao nhiệm vụ hiện vai trò,
 * tool allowlist, phạm vi, trần ngân sách; trace đã che; đề xuất chờ người duyệt (chấp nhận ≠ đã thực hiện); nhãn phản hồi;
 * bài học cần holdout + duyệt phiên bản; dừng/mở lại tự động hoá có kiểm tra tồn đọng; ngân sách token.
 * AI không tự duyệt lương, gửi tiền, kỷ luật, sa thải hoặc nâng quyền.
 */
import * as React from "react";
import { Bot, CalendarDays, CheckCircle2, Clock3, Database, Eye, FileSearch, GraduationCap, Layers, Lock, Play, RefreshCw, ShieldAlert, Sparkles, Square, Target, Users, Wallet } from "lucide-react";
import { Button, Card, ConfirmDialog, Drawer, EmptyState, Field, Input, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { AiTag, JobBadge, PeriodPicker, defaultPeriodFromSession, dt, pct, useG7Job, usePeriodOptions } from "@/components/g7-common";

interface Def { agent_key: string; code: string; label: string; description: string; tools: string[]; forbidden_tools: string[]; data_permissions: string[]; human_gate: string; budget: { max_tool_calls: number; max_tokens: number; deadline_minutes: number }; prompt_version: string; featured: boolean; task: { key: string; label: string }; frozen: boolean; frozen_reason: string | null; can_run: boolean; run_disabled_reason: string | null }
interface Pending { id: string; run_id: string; trace_code: string; agent_key: string; mission: string; action_type: string; title: string; target_id: string; rationale: string; required_human_role: string; status: string; version: number; created_at: string }
interface Metric { agent_key: string; runs: number; tokens: number; tokens_per_run: number | null; cost_per_run_minor: string | null; labels: { confirmed: number; false_positive: number; needs_more_data: number }; precision: string | null; false_positive_rate: string | null; evidence_coverage: string | null; acceptance_rate: string | null; rejected_outputs: number }
interface AgentsData { period: string; definitions: Def[]; stats: { running: number; completed: number; needs_review: number; avg_minutes: number | null; total: number }; budget: { token_limit: number | null; tokens_used: number; remaining: number | null; note: string }; freezes: { id: string; scope_type: string; scope_id: string | null; reason: string; frozen_at: string; label: string }[]; pending_proposals: Pending[]; metrics: Metric[]; loop: string[]; can: { run: boolean; review: boolean; freeze: boolean; unfreeze: boolean } }
interface RunRow { id: string; trace_code: string; agent_key: string; agent_label: string; mission: string; status: string; created_at: string; visibility: string; tokens: number; proposals: number | null; can_cancel: boolean; mine: boolean }
interface Lesson { id: string; agent_key: string; title: string; statement: string; rationale: string | null; status: string; eval: { holdout_cases: number; holdout_periods: string[]; precision: string | null } | null; eval_passed: boolean; version: number; subject_hash: string; can_submit: boolean; submit_disabled_reason: string | null; created_by: string; approval_id: string | null; expires_on: string | null }

const AGENT_ICON: Record<string, React.ReactNode> = {
  A01: <Database className="h-6 w-6" aria-hidden />, A02: <CalendarDays className="h-6 w-6" aria-hidden />, A03: <Users className="h-6 w-6" aria-hidden />, A04: <Wallet className="h-6 w-6" aria-hidden />,
  A05: <FileSearch className="h-6 w-6" aria-hidden />, A06: <Target className="h-6 w-6" aria-hidden />, A07: <Layers className="h-6 w-6" aria-hidden />, A08: <Bot className="h-6 w-6" aria-hidden />
};
const RUN_STATE: Record<string, string> = { queued: "Trong hàng đợi", running: "Đang xử lý", needs_review: "Đang chờ phê duyệt", completed: "Hoàn thành", insufficient_data: "Thiếu dữ liệu", output_rejected: "Đầu ra bị loại", budget_exceeded: "Vượt ngân sách", blocked: "Bị chặn", frozen: "Bị chặn (đang dừng)", cancelled: "Đã huỷ", failed: "Thất bại" };
const RUN_TONE: Record<string, "success" | "warning" | "danger" | "pending" | "neutral" | "info"> = { queued: "pending", running: "pending", needs_review: "warning", completed: "success", insufficient_data: "warning", output_rejected: "danger", budget_exceeded: "danger", blocked: "danger", frozen: "danger", cancelled: "neutral", failed: "danger" };

function RunBadge({ s }: { s: string }) {
  return <StatusBadge tone={RUN_TONE[s] ?? "neutral"}>{RUN_STATE[s] ?? s}</StatusBadge>;
}

export function AgentsView() {
  const { session } = useSession();
  const periods = usePeriodOptions(12);
  const [f, setF] = useUrlState({ period: "", run: "" });
  const period = f.period || defaultPeriodFromSession(session?.now);
  const state = useApi<AgentsData>(session ? `/agents${qs({ period })}` : null);
  const runs = useApi<RunRow[]>(session ? `/agent-runs${qs({ limit: 8 })}` : null);
  const [launch, setLaunch] = React.useState<Def | null>(null);
  const [showAll, setShowAll] = React.useState(false);
  const [freezeOpen, setFreezeOpen] = React.useState(false);
  const reloadAll = () => { state.reload(); runs.reload(); };

  return (
    <div className="space-y-5">
      <PageHeader title="AI Agent và vòng lặp cải tiến" subtitle="Điều phối agent kiểm tra dữ liệu, hỗ trợ công, lương, hiệu suất và trả lời có nguồn." actions={<PeriodPicker value={period} onChange={(v) => setF({ period: v })} options={periods} />} />
      <Notice tone="info" title="AI không tự duyệt lương, gửi tiền, kỷ luật, sa thải hoặc nâng quyền.">AI chỉ phân tích, đề xuất và hỗ trợ ra quyết định trên dữ liệu bạn được phép xem. Mọi quyết định nhân sự quan trọng cần người có thẩm quyền phê duyệt.</Notice>
      <MetaBar meta={state.meta} onRefresh={reloadAll} />
      <ApiState state={state}>
        {(d) => {
          const defs = showAll ? d.definitions : d.definitions.filter((x) => x.featured);
          const latest = runs.data?.[0];
          return (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <Stat icon={<Bot className="h-6 w-6" aria-hidden />} title="Điều phối" value="8 vai trò logic" hint="Dùng chung runtime; không chạy liên tục" />
                <Stat icon={<Layers className="h-6 w-6" aria-hidden />} title="Nhiệm vụ đang chạy" value={d.stats.running} />
                <Stat icon={<CheckCircle2 className="h-6 w-6" aria-hidden />} title={`Hoàn thành (${d.period.split("-").reverse().join("/")})`} value={d.stats.completed} hint={`${d.stats.needs_review} chờ người duyệt`} />
                <Stat icon={<Clock3 className="h-6 w-6" aria-hidden />} title="Thời gian xử lý TB" value={d.stats.avg_minutes === null ? "N/A" : `${d.stats.avg_minutes.toLocaleString("vi-VN")} phút`} />
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.75fr_1fr]">
                <div className="space-y-5">
                  <Card title={<span className="flex items-center gap-2">Agent console <span className="text-sm font-normal text-muted">({defs.length}/8 hiển thị)</span></span>} icon={<Sparkles className="h-5 w-5 text-ai" aria-hidden />} actions={<Button size="sm" variant="link" onClick={() => setShowAll((x) => !x)}>{showAll ? "Chỉ hiện 4 vai trò chính" : "Xem tất cả 8 vai trò"}</Button>}>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                      {defs.map((a) => (
                        <div key={a.agent_key} className="flex flex-col rounded-lg border border-border p-3">
                          <div className="flex items-start gap-2"><span className="text-primary">{AGENT_ICON[a.agent_key]}</span><div className="min-w-0"><p className="font-bold text-navy">{a.label}</p><p className="text-[11px] text-muted">{a.agent_key} · {a.code}</p></div></div>
                          <p className="mt-1.5 flex-1 text-xs text-muted">{a.description}</p>
                          <div className="mt-2">{a.frozen ? <StatusBadge tone="danger" icon={<Lock className="h-3 w-3" aria-hidden />}>Đang dừng</StatusBadge> : <StatusBadge tone="success">Đang sẵn sàng</StatusBadge>}</div>
                          <Button className="mt-2 w-full" size="sm" variant="secondary" icon={<Play className="h-3.5 w-3.5" />} onClick={() => setLaunch(a)} disabledReason={a.can_run ? null : a.run_disabled_reason ?? "Không giao được nhiệm vụ"}>Giao nhiệm vụ</Button>
                        </div>
                      ))}
                    </div>
                  </Card>

                  <Card title="Vòng lặp cải tiến (Run trace)" icon={<RefreshCw className="h-5 w-5" aria-hidden />} actions={latest ? <span className="rounded-md border border-border bg-subtle px-2 py-1 text-xs">Trace #{latest.trace_code}</span> : null}>
                    <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                      {[["Bằng chứng", "Evidence", "Thu thập dữ liệu có nguồn trong phạm vi"], ["Đề xuất", "Proposal", "Gợi ý xử lý kèm lý do"], ["Rà soát", "Review", "Người có thẩm quyền xem xét"], ["Xác minh", "Verify", "Kiểm tra lại dữ liệu, nhất quán"], ["Bài học", "Lesson", "Cần holdout và duyệt phiên bản"]].map(([t, en, s], i) => (
                        <li key={t} className={cn("rounded-lg border p-2.5", i === 4 ? "border-primary/25 bg-primary-soft" : "border-border bg-subtle/60")}>
                          <p className="text-sm font-bold text-navy"><span className="mr-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface text-xs">{i + 1}</span>{t}</p>
                          <p className="text-[11px] text-muted">({en})</p>
                          <p className="mt-1 text-xs text-muted">{s}</p>
                        </li>
                      ))}
                    </ol>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={() => setLaunch(d.definitions.find((x) => x.can_run) ?? d.definitions[0])} disabledReason={d.definitions.some((x) => x.can_run) ? null : "Bạn không giao được nhiệm vụ cho agent nào (quyền hoặc tự động hoá đang dừng)"}>Giao nhiệm vụ</Button>
                      <Button variant="secondary" icon={<Eye className="h-4 w-4" />} onClick={() => latest && setF({ run: latest.id })} disabledReason={latest ? null : "Chưa có nhiệm vụ nào"}>Xem trace</Button>
                      <Button variant="danger" icon={<Square className="h-4 w-4" />} onClick={() => setFreezeOpen(true)} disabledReason={d.can.freeze ? null : "Cần quyền dừng tự động hoá (IT/kiểm toán)"}>Dừng tự động hoá</Button>
                    </div>
                  </Card>

                  <Card title="Nhiệm vụ gần đây" icon={<CalendarDays className="h-5 w-5" aria-hidden />}>
                    <ApiState state={runs}>
                      {(rs) => rs.length ? (
                        <div className="overflow-x-auto rounded-lg border border-border">
                          <table className="w-full min-w-[640px] text-sm"><caption className="sr-only">Nhiệm vụ agent gần đây</caption>
                            <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left">Trace</th><th scope="col" className="px-3 py-2 text-left">Agent</th><th scope="col" className="px-3 py-2 text-left">Nhiệm vụ</th><th scope="col" className="px-3 py-2 text-left">Bắt đầu</th><th scope="col" className="px-3 py-2 text-left">Trạng thái</th><th scope="col" className="px-3 py-2 text-left">Thao tác</th></tr></thead>
                            <tbody>{rs.map((r) => (
                              <tr key={r.id} className="border-t border-border">
                                <td className="px-3 py-2 font-mono text-xs">{r.trace_code}</td>
                                <td className="px-3 py-2"><span className="inline-flex items-center gap-1.5">{AGENT_ICON[r.agent_key]}<span className="text-xs">{r.agent_label}</span></span></td>
                                <td className={cn("max-w-[260px] truncate px-3 py-2", r.visibility !== "detail" && "italic text-muted")} title={r.mission}>{r.mission}</td>
                                <td className="whitespace-nowrap px-3 py-2 text-xs">{dt(r.created_at)}</td>
                                <td className="px-3 py-2"><RunBadge s={r.status} /></td>
                                <td className="px-3 py-2"><Button size="sm" variant="secondary" onClick={() => setF({ run: r.id })}>Xem trace</Button></td>
                              </tr>
                            ))}</tbody>
                          </table>
                        </div>
                      ) : <EmptyState title="Chưa có nhiệm vụ" description="Giao nhiệm vụ cho một agent để bắt đầu." />}
                    </ApiState>
                  </Card>

                  <MetricsCard d={d} />
                  <LessonsCard can={d.can} />
                </div>

                <div className="space-y-5">
                  <PendingCard items={d.pending_proposals} onDone={reloadAll} onOpen={(runId) => setF({ run: runId })} />
                  <Card title={<span className="text-danger">Đang đóng băng tự động hoá ({d.freezes.length})</span>} icon={<Lock className="h-5 w-5 text-danger" aria-hidden />}>
                    {d.freezes.length ? (
                      <ul className="space-y-2">{d.freezes.map((fz) => <FreezeRow key={fz.id} fz={fz} canUnfreeze={d.can.unfreeze} onDone={reloadAll} />)}</ul>
                    ) : <p className="text-sm text-muted">Không có phạm vi nào đang dừng.</p>}
                  </Card>
                  <Card title="Ngân sách token" icon={<Database className="h-5 w-5" aria-hidden />} subtitle={`Tháng ${d.period.split("-").reverse().join("/")}`}>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-lg border border-border p-2"><p className="text-xs text-muted">Đã dùng</p><p className="font-bold tabular-nums text-navy">{d.budget.tokens_used.toLocaleString("vi-VN")}</p></div>
                      <div className="rounded-lg border border-border p-2"><p className="text-xs text-muted">Ngân sách</p><p className="font-bold tabular-nums text-navy">{d.budget.token_limit === null ? "Chưa đặt" : d.budget.token_limit.toLocaleString("vi-VN")}</p></div>
                      <div className="rounded-lg border border-success/30 bg-success-soft p-2"><p className="text-xs text-muted">Còn lại</p><p className="font-bold tabular-nums text-success">{d.budget.remaining === null ? "N/A" : d.budget.remaining.toLocaleString("vi-VN")}</p></div>
                    </div>
                    <p className="mt-2 text-xs text-muted">{d.budget.note}. Vượt trần: nhiệm vụ dừng có checkpoint.</p>
                  </Card>
                </div>
              </div>
              {launch ? <LaunchDrawer def={launch} defs={d.definitions} onClose={() => setLaunch(null)} onChange={setLaunch} onStarted={(id) => { reloadAll(); setF({ run: id }); }} period={period} /> : null}
              <FreezeDialog open={freezeOpen} onClose={() => setFreezeOpen(false)} defs={d.definitions} onDone={reloadAll} />
            </>
          );
        }}
      </ApiState>
      {f.run ? <TraceDrawer runId={f.run} onClose={() => setF({ run: null })} onChanged={reloadAll} /> : null}
    </div>
  );
}

function Stat({ icon, title, value, hint }: { icon: React.ReactNode; title: string; value: React.ReactNode; hint?: string }) {
  return (
    <div data-taki-kpi className="flex items-center gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      <span data-taki-kpi-icon className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">{icon}</span>
      <div className="min-w-0"><p data-taki-kpi-label className="text-sm font-bold text-navy">{title}</p><p data-taki-kpi-value className="text-2xl font-extrabold tabular-nums text-navy">{value}</p>{hint ? <p className="text-xs text-muted">{hint}</p> : null}</div>
    </div>
  );
}

function LaunchDrawer({ def, defs, onClose, onChange, onStarted, period }: { def: Def; defs: Def[]; onClose: () => void; onChange: (d: Def) => void; onStarted: (runId: string) => void; period: string }) {
  const toast = useToast();
  const [mission, setMission] = React.useState(def.task.label);
  const [resources, setResources] = React.useState("");
  const [calls, setCalls] = React.useState(String(def.budget.max_tool_calls));
  const [tokens, setTokens] = React.useState(String(def.budget.max_tokens));
  const [jobId, setJobId] = React.useState<string | null>(null);
  const [runId, setRunId] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => { setMission(def.task.label); setCalls(String(def.budget.max_tool_calls)); setTokens(String(def.budget.max_tokens)); setJobId(null); setRunId(null); setErr(null); }, [def]);
  const act = useAction(async (key: string) => api.post<{ job_id: string; run_id: string; trace_code: string }>("/agent-runs", { agent_key: def.agent_key, mission, period, resource_ids: resources.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean), budget: { max_tool_calls: Number(calls), max_tokens: Number(tokens) } }, key), { silent: true });
  const job = useG7Job(jobId, (j) => { toast.push({ tone: j.state === "done" ? "success" : "warning", title: j.state === "done" ? "Agent đã chạy xong; đề xuất chờ người duyệt" : `Nhiệm vụ kết thúc: ${j.state}` }); if (runId) onStarted(runId); });
  const submit = async () => {
    setErr(null);
    const r = await act.run();
    if (!r) { setErr(act.error); return; }
    setJobId(r.data.job_id);
    setRunId(r.data.run_id);
  };
  React.useEffect(() => { if (act.error) setErr(act.error); }, [act.error]);
  return (
    <Drawer open onClose={onClose} title={<span className="flex items-center gap-2">Giao nhiệm vụ <AiTag>{def.agent_key}</AiTag></span>} width={560} footer={<>
      <Button onClick={onClose}>Đóng</Button>
      <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={submit} loading={act.pending || Boolean(jobId && !job?.done)} disabledReason={!def.can_run ? def.run_disabled_reason : mission.trim().length < 3 ? "Nhập nội dung nhiệm vụ" : null}>Giao nhiệm vụ</Button>
    </>}>
      <div className="space-y-4 text-sm">
        <Field label="Vai trò agent" htmlFor="ag-role"><Select id="ag-role" value={def.agent_key} onChange={(e) => onChange(defs.find((x) => x.agent_key === e.target.value) ?? def)}>{defs.map((x) => <option key={x.agent_key} value={x.agent_key}>{x.agent_key} · {x.label}{x.can_run ? "" : " (không giao được)"}</option>)}</Select></Field>
        <div className="rounded-lg border border-border p-3">
          <p className="font-semibold text-navy">Kế hoạch chạy</p>
          <dl className="mt-2 space-y-1.5">
            <div><dt className="inline text-muted">Công cụ được phép: </dt><dd className="inline">{def.tools.map((t) => <code key={t} className="mr-1 rounded bg-subtle px-1 text-xs">{t}</code>)}</dd></div>
            <div><dt className="inline text-muted">Không bao giờ được cấp: </dt><dd className="inline text-xs text-danger">{def.forbidden_tools.join(", ")}</dd></div>
            <div><dt className="inline text-muted">Phạm vi: </dt><dd className="inline">dữ liệu bạn được phép xem tại pháp nhân đang chọn (quyền cần: {def.data_permissions.join(", ") || "agent.run"})</dd></div>
            <div><dt className="inline text-muted">Người kiểm soát: </dt><dd className="inline">{def.human_gate}</dd></div>
            <div><dt className="inline text-muted">Trần ngân sách: </dt><dd className="inline">{def.budget.max_tool_calls} lần gọi công cụ, {def.budget.max_tokens.toLocaleString("vi-VN")} token, hạn {def.budget.deadline_minutes} phút</dd></div>
          </dl>
        </div>
        <Field label="Nhiệm vụ" htmlFor="ag-mission" required hint="Nội dung là dữ liệu; câu lệnh vượt quyền trong nhiệm vụ bị gắn cờ, không làm thay đổi chính sách"><Textarea id="ag-mission" rows={3} value={mission} onChange={(e) => setMission(e.target.value)} /></Field>
        <Field label="Tài nguyên (tuỳ chọn)" htmlFor="ag-res" hint="Mã trong phạm vi, ví dụ emp_nv001, tex_..., u_mkt, run_2026_11_reg_1"><Input id="ag-res" value={resources} onChange={(e) => setResources(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Số lần gọi công cụ tối đa" htmlFor="ag-calls" hint={`Không vượt ${def.budget.max_tool_calls}`}><Input id="ag-calls" inputMode="numeric" value={calls} onChange={(e) => setCalls(e.target.value)} /></Field>
          <Field label="Token tối đa" htmlFor="ag-tokens" hint={`Không vượt ${def.budget.max_tokens.toLocaleString("vi-VN")}`}><Input id="ag-tokens" inputMode="numeric" value={tokens} onChange={(e) => setTokens(e.target.value)} /></Field>
        </div>
        {err ? <Notice tone="danger" title={err.message}>{err.code}{err.requestId ? ` · Yêu cầu ${err.requestId}` : ""}</Notice> : null}
        {jobId ? <div className="flex items-center gap-2"><span className="text-muted">Tiến trình:</span><JobBadge job={job} />{job?.done && runId ? <Button size="sm" variant="link" onClick={() => onStarted(runId)}>Mở trace</Button> : null}</div> : null}
      </div>
    </Drawer>
  );
}

interface Trace {
  id: string; trace_code: string; agent_key: string; agent_label: string; mission: string; status: string; status_reason: string | null; period: string | null; created_at: string; started_at: string | null; finished_at: string | null;
  tool_allowlist: string[]; budget: { max_tool_calls: number; max_tokens: number }; model: string | null; prompt_version: string | null; checkpoint: Record<string, unknown> | null; flags: { type: string; detail: string }[]; tokens: number; tool_calls: number;
  tool_calls_log: { seq: number; tool: string; outcome: string; result_summary: string | null; args_redacted: unknown }[];
  output: { status: string; observations: { text: string; evidence_refs: { snapshot_id: string; locator: string; as_of: string }[] }[]; missing_inputs: string[]; assumptions: string[] } | null;
  validation_errors: string[];
  evidence: { snapshot_id: string; locator: string; as_of: string; summary: string | null; untrusted: boolean; injection_flags: string[] }[];
  proposals: (Pending & { execution_status: string; can_review: boolean; execution_note: string; href: string; review_reason: string | null })[];
  labels: { id: string; case_ref: string; label: string; cause: string | null; created_at: string }[];
  redacted: boolean; can_cancel: boolean; mine: boolean;
}

function TraceDrawer({ runId, onClose, onChanged }: { runId: string; onClose: () => void; onChanged: () => void }) {
  const st = useApi<Trace>(`/agent-runs/${runId}/trace`, { pollMs: 4000 });
  const { can } = useSession();
  const [review, setReview] = React.useState<Trace["proposals"][number] | null>(null);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [label, setLabel] = React.useState({ case_ref: "", label: "confirmed", cause: "" });
  const cancel = useAction(async (key: string, reason: string) => api.post(`/agent-runs/${runId}/cancel`, { reason }, key));
  const addLabel = useAction(async (key: string) => api.post(`/agent-runs/${runId}/labels`, { case_ref: label.case_ref, label: label.label, ...(label.cause ? { cause: label.cause } : {}) }, key));
  return (
    <Drawer open onClose={onClose} title={<span className="flex items-center gap-2">Trace {st.data?.trace_code ?? ""} <AiTag /></span>} width={720}>
      <ApiState state={st}>
        {(t) => (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2"><RunBadge s={t.status} /><span className="text-muted">{t.agent_key} · {t.agent_label}</span>{t.can_cancel ? <Button size="sm" variant="danger" onClick={() => setCancelOpen(true)}>Huỷ nhiệm vụ</Button> : null}</div>
            <p className={cn(t.redacted && "italic text-muted")}>{t.mission}</p>
            {t.status_reason ? <Notice tone={t.status === "completed" || t.status === "needs_review" ? "info" : "warning"}>{t.status_reason}</Notice> : null}
            <dl className="grid grid-cols-2 gap-2 rounded-lg border border-border p-3 text-xs sm:grid-cols-4">
              <div><dt className="text-muted">Bắt đầu</dt><dd>{dt(t.started_at ?? t.created_at)}</dd></div>
              <div><dt className="text-muted">Kết thúc</dt><dd>{dt(t.finished_at)}</dd></div>
              <div><dt className="text-muted">Token / trần</dt><dd>{t.tokens.toLocaleString("vi-VN")} / {t.budget.max_tokens.toLocaleString("vi-VN")}</dd></div>
              <div><dt className="text-muted">Gọi công cụ / trần</dt><dd>{t.tool_calls} / {t.budget.max_tool_calls}</dd></div>
              <div className="col-span-2"><dt className="text-muted">Mô hình / phiên bản prompt</dt><dd>{t.model ?? "N/A"} · {t.prompt_version ?? "N/A"}</dd></div>
              <div className="col-span-2"><dt className="text-muted">Công cụ được cấp</dt><dd>{t.tool_allowlist.join(", ")}</dd></div>
            </dl>
            {t.flags.length ? <Notice tone="warning" title="Cờ an toàn">{t.flags.map((f, i) => <p key={i}>{f.detail}</p>)}</Notice> : null}
            {t.checkpoint ? <Notice tone="warning" title="Đã dừng có checkpoint"><pre className="whitespace-pre-wrap text-xs">{JSON.stringify(t.checkpoint, null, 2)}</pre></Notice> : null}
            {t.validation_errors.length ? <Notice tone="danger" title="Validator loại đầu ra">{t.validation_errors.map((e) => <p key={e}>{e}</p>)}</Notice> : null}
            <section><h3 className="mb-1 font-bold text-navy">Công cụ đã gọi (tham số đã che)</h3>
              <ol className="space-y-1">{t.tool_calls_log.map((c) => <li key={c.seq} className="flex items-start gap-2"><StatusBadge tone={c.outcome === "allowed" ? "success" : c.outcome === "denied" ? "danger" : "neutral"}>{c.outcome === "allowed" ? "Cho phép" : c.outcome === "denied" ? "Từ chối" : "Bỏ qua"}</StatusBadge><code className="text-xs">{c.tool}</code><span className="text-xs text-muted">{c.result_summary}</span></li>)}</ol>
            </section>
            {!t.redacted ? (
              <>
                <section><h3 className="mb-1 font-bold text-navy">Bằng chứng ({t.evidence.length})</h3>
                  {t.evidence.length ? <ul className="space-y-1.5">{t.evidence.map((e, i) => <li key={i} className={cn("rounded border p-2 text-xs", e.untrusted ? "border-warning/40 bg-warning-soft" : "border-border")}><p className="font-mono">{e.snapshot_id} · {e.locator} · {e.as_of}</p>{e.summary ? <p className="mt-0.5 text-muted">{e.summary}</p> : null}{e.untrusted ? <p className="mt-0.5 font-semibold text-warning">Nguồn chưa kiểm duyệt: chỉ là dữ liệu{e.injection_flags.length ? "; có câu lệnh nhắm vào agent (không thực thi)" : ""}</p> : null}</li>)}</ul> : <p className="text-muted">Không có bằng chứng trong phạm vi.</p>}
                </section>
                <section><h3 className="mb-1 flex items-center gap-2 font-bold text-navy">Quan sát <AiTag /></h3>
                  {t.output?.observations.length ? <ul className="list-disc space-y-1 pl-5">{t.output.observations.map((o, i) => <li key={i}>{o.text} <span className="text-xs text-muted">[{o.evidence_refs.map((r) => r.locator).join(", ")}]</span></li>)}</ul> : <p className="text-muted">Không có quan sát.</p>}
                  {t.output?.missing_inputs.length ? <Notice tone="warning" title="Thiếu dữ liệu" className="mt-2">{t.output.missing_inputs.join("; ")}</Notice> : null}
                  {t.output?.assumptions.length ? <p className="mt-1 text-xs text-muted">Giả định: {t.output.assumptions.join("; ")}</p> : null}
                </section>
                <section><h3 className="mb-1 font-bold text-navy">Đề xuất chờ người duyệt</h3>
                  {t.proposals.length ? <ul className="space-y-2">{t.proposals.map((p) => (
                    <li key={p.id} className="rounded-lg border border-border p-2.5">
                      <div className="flex flex-wrap items-center gap-2"><StateBadge state={p.status === "pending_review" ? "pending" : p.status === "needs_more_data" ? "insufficient_data" : p.status} label={p.status === "pending_review" ? "Chờ duyệt" : p.status === "accepted" ? "Đã chấp nhận (chưa thực hiện)" : p.status === "rejected" ? "Từ chối" : "Cần thêm dữ liệu"} /><span className="font-semibold">{p.title}</span></div>
                      <p className="mt-1 text-xs text-muted">{p.rationale} · Người kiểm soát: {p.required_human_role}</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button size="sm" variant="secondary" onClick={() => setReview(p)} disabledReason={p.can_review ? null : p.status !== "pending_review" && p.status !== "needs_more_data" ? "Đã xử lý" : "Bạn không có quyền duyệt loại đề xuất này"}>Rà soát</Button>
                        <a className="text-xs font-semibold text-primary hover:underline" href={p.href}>Thực hiện ở màn nghiệp vụ</a>
                      </div>
                    </li>
                  ))}</ul> : <p className="text-muted">Không có đề xuất.</p>}
                </section>
                <section className="rounded-lg border border-border p-3"><h3 className="mb-2 font-bold text-navy">Gắn nhãn phản hồi theo case ({t.labels.length})</h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <Field label="Case" htmlFor="lb-case"><Input id="lb-case" value={label.case_ref} onChange={(e) => setLabel({ ...label, case_ref: e.target.value })} placeholder={t.proposals[0]?.target_id ?? "mã case"} /></Field>
                    <Field label="Nhãn" htmlFor="lb-label"><Select id="lb-label" value={label.label} onChange={(e) => setLabel({ ...label, label: e.target.value })}><option value="confirmed">Xác nhận đúng</option><option value="false_positive">Báo nhầm</option><option value="needs_more_data">Cần thêm dữ liệu</option></Select></Field>
                    <Field label="Nguyên nhân" htmlFor="lb-cause"><Input id="lb-cause" value={label.cause} onChange={(e) => setLabel({ ...label, cause: e.target.value })} placeholder="device_sync" /></Field>
                  </div>
                  <Button className="mt-2" size="sm" variant="secondary" onClick={async () => { const r = await addLabel.run(); if (r) { setLabel({ case_ref: "", label: "confirmed", cause: "" }); st.reload(); onChanged(); } }} loading={addLabel.pending} disabledReason={!label.case_ref.trim() ? "Nhập mã case" : !(t.mine || can("agent.review")) ? "Chỉ người giao nhiệm vụ hoặc người rà soát agent" : null}>Lưu nhãn</Button>
                  <p className="mt-1 text-xs text-muted">Nhãn lưu riêng; không xoá đầu ra gốc hay tắt các cảnh báo khác.</p>
                </section>
              </>
            ) : <Notice tone="info">Nội dung nhiệm vụ của người khác đã ẩn theo quyền dữ liệu; chỉ hiện siêu dữ liệu và nhật ký công cụ.</Notice>}
          </div>
        )}
      </ApiState>
      {review ? <ReviewDialog p={review} onClose={() => setReview(null)} onDone={() => { setReview(null); st.reload(); onChanged(); }} /> : null}
      <ConfirmDialog open={cancelOpen} onClose={() => setCancelOpen(false)} title="Huỷ nhiệm vụ agent" tone="danger" confirmLabel="Huỷ nhiệm vụ" requireReason loading={cancel.pending} onConfirm={async (reason) => { const r = await cancel.run(reason); if (r) { setCancelOpen(false); st.reload(); onChanged(); } }} description="Job đang chờ sẽ bị huỷ; kết quả chưa ghi sẽ không được ghi." />
    </Drawer>
  );
}

function ReviewDialog({ p, onClose, onDone }: { p: Pending; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = React.useState("");
  const act = useAction(async (key: string, decision: string) => api.post<{ note: string | null }>(`/agent-proposals/${p.id}/review`, { decision, ...(reason.trim() ? { reason: reason.trim() } : {}), expected_version: p.version }, key));
  const go = async (decision: string) => {
    const r = await act.run(decision);
    if (r) { toast.push({ tone: "success", title: decision === "accepted" ? "Đã chấp nhận đề xuất (chưa thực hiện)" : decision === "rejected" ? "Đã từ chối đề xuất" : "Đã yêu cầu thêm dữ liệu", detail: r.data.note ?? undefined }); onDone(); }
  };
  return (
    <Modal open onClose={onClose} title={`Rà soát đề xuất: ${p.title}`} size="md" footer={<>
      <Button onClick={onClose}>Đóng</Button>
      <Button variant="secondary" onClick={() => go("needs_more_data")} loading={act.pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do (tối thiểu 5 ký tự)" : null}>Cần thêm dữ liệu</Button>
      <Button variant="danger" onClick={() => go("rejected")} loading={act.pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do (tối thiểu 5 ký tự)" : null}>Từ chối</Button>
      <Button variant="primary" onClick={() => go("accepted")} loading={act.pending}>Chấp nhận đề xuất</Button>
    </>}>
      <div className="space-y-3 text-sm">
        <dl className="grid grid-cols-2 gap-2"><div><dt className="text-muted">Đối tượng</dt><dd className="font-semibold">{p.target_id}</dd></div><div><dt className="text-muted">Phiên bản</dt><dd className="font-semibold">v{p.version}</dd></div><div className="col-span-2"><dt className="text-muted">Lý do của agent</dt><dd>{p.rationale}</dd></div><div className="col-span-2"><dt className="text-muted">Người kiểm soát</dt><dd>{p.required_human_role}</dd></div></dl>
        <Notice tone="warning">Chấp nhận không đồng nghĩa đã thực hiện. Hệ thống không tự sửa công, lương, mục tiêu hay quyền; thao tác thật làm ở màn nghiệp vụ.</Notice>
        <Field label="Ghi chú / lý do" htmlFor="rv-reason"><Textarea id="rv-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function PendingCard({ items, onDone, onOpen }: { items: Pending[]; onDone: () => void; onOpen: (runId: string) => void }) {
  const [review, setReview] = React.useState<Pending | null>(null);
  return (
    <Card title={`Phê duyệt đang chờ (${items.length})`} icon={<Users className="h-5 w-5" aria-hidden />}>
      {items.length ? (
        <ul className="divide-y divide-border">{items.slice(0, 8).map((p) => (
          <li key={p.id} className="flex items-start justify-between gap-2 py-2.5 text-sm">
            <div className="min-w-0"><p className="font-semibold text-navy">{p.title}</p><p className="truncate text-xs text-muted">{p.trace_code} · {p.mission}</p></div>
            <div className="flex shrink-0 flex-col items-end gap-1"><StatusBadge tone="warning">Chờ phê duyệt</StatusBadge><div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => onOpen(p.run_id)} aria-label={`Xem trace ${p.trace_code}`}><Eye className="h-4 w-4" /></Button><Button size="sm" variant="secondary" onClick={() => setReview(p)}>Rà soát</Button></div></div>
          </li>
        ))}</ul>
      ) : <p className="text-sm text-muted">Không có đề xuất chờ bạn duyệt.</p>}
      {review ? <ReviewDialog p={review} onClose={() => setReview(null)} onDone={() => { setReview(null); onDone(); }} /> : null}
    </Card>
  );
}

function FreezeRow({ fz, canUnfreeze, onDone }: { fz: AgentsData["freezes"][number]; canUnfreeze: boolean; onDone: () => void }) {
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [backlog, setBacklog] = React.useState<{ frozen_runs: number; queued_runs: number; blocked_jobs: number; items: { trace_code: string; status: string }[] } | null>(null);
  const act = useAction(async (key: string, reason: string, ack: boolean) => api.post("/automation/unfreeze", { freeze_id: fz.id, reason, acknowledge_backlog: ack }, key), { silent: true });
  const submit = async (reason: string) => {
    const r = await act.run(reason, Boolean(backlog));
    if (r) { toast.push({ tone: "success", title: "Đã mở lại tự động hoá", detail: "Nhiệm vụ bị chặn không tự chạy lại" }); setOpen(false); setBacklog(null); onDone(); return; }
  };
  React.useEffect(() => {
    const e = act.error;
    if (e?.code === "CONFLICT" && e.details?.backlog) setBacklog(e.details.backlog as never);
    else if (e) toast.push({ tone: "danger", title: e.message, detail: e.code });
  }, [act.error, toast]);
  return (
    <li className="rounded-lg border border-danger/25 bg-danger-soft p-2.5 text-sm">
      <div className="flex items-start justify-between gap-2"><div><p className="font-semibold text-navy">{fz.label}</p><p className="text-xs text-muted">{fz.reason}</p><p className="text-[11px] text-muted">Từ {dt(fz.frozen_at)}</p></div><StatusBadge tone="danger">Đang đóng băng</StatusBadge></div>
      <Button className="mt-2" size="sm" variant="secondary" onClick={() => setOpen(true)} disabledReason={canUnfreeze ? null : "Chỉ IT/quản trị có quyền mở lại"}>Mở lại</Button>
      <ConfirmDialog open={open} onClose={() => { setOpen(false); setBacklog(null); }} title="Mở lại tự động hoá" tone="warning" requireReason confirmLabel={backlog ? "Đã kiểm tra tồn đọng, mở lại" : "Kiểm tra và mở lại"} loading={act.pending} onConfirm={submit} description="Máy chủ kiểm tra tồn đọng (nhiệm vụ bị chặn, job chờ) và quyền hiện tại trước khi mở lại.">
        {backlog ? <Notice tone="warning" title="Còn tồn đọng cần rà soát" className="mt-3">{backlog.frozen_runs} nhiệm vụ bị chặn, {backlog.queued_runs} đang chờ, {backlog.blocked_jobs} job bị chặn/lỗi. {backlog.items.slice(0, 5).map((i) => i.trace_code).join(", ")}</Notice> : null}
      </ConfirmDialog>
    </li>
  );
}

function FreezeDialog({ open, onClose, defs, onDone }: { open: boolean; onClose: () => void; defs: Def[]; onDone: () => void }) {
  const toast = useToast();
  const [scope, setScope] = React.useState("legal_entity");
  const [agent, setAgent] = React.useState("A02");
  const act = useAction(async (key: string, reason: string) => api.post<{ queued_runs_blocked: number }>("/automation/freeze", { scope_type: scope, ...(scope === "agent" ? { agent_key: agent } : {}), reason }, key));
  return (
    <ConfirmDialog open={open} onClose={onClose} title="Dừng tự động hoá" tone="danger" confirmLabel="Dừng ngay" requireReason loading={act.pending} onConfirm={async (reason) => { const r = await act.run(reason); if (r) { toast.push({ tone: "warning", title: "Đã dừng tự động hoá", detail: `${r.data.queued_runs_blocked} nhiệm vụ đang chờ sẽ bị chặn khi chạy` }); onClose(); onDone(); } }} description="Chặn job/hành động mới của agent trong phạm vi chọn. Không xoá giao dịch đã ghi, không hồi tố; tác động bên ngoài đã gửi phải đối soát.">
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Phạm vi" htmlFor="fz-scope"><Select id="fz-scope" value={scope} onChange={(e) => setScope(e.target.value)}><option value="legal_entity">Pháp nhân đang chọn</option><option value="tenant">Toàn doanh nghiệp</option><option value="agent">Một agent</option></Select></Field>
        {scope === "agent" ? <Field label="Agent" htmlFor="fz-agent"><Select id="fz-agent" value={agent} onChange={(e) => setAgent(e.target.value)}>{defs.map((d) => <option key={d.agent_key} value={d.agent_key}>{d.agent_key} · {d.label}</option>)}</Select></Field> : null}
      </div>
    </ConfirmDialog>
  );
}

function MetricsCard({ d }: { d: AgentsData }) {
  const label = (k: string) => d.definitions.find((x) => x.agent_key === k)?.label ?? k;
  const rows = d.metrics.filter((m) => m.runs || m.labels.confirmed + m.labels.false_positive + m.labels.needs_more_data);
  return (
    <Card title="Chất lượng agent" icon={<ShieldAlert className="h-5 w-5" aria-hidden />} subtitle="Precision cảnh báo, báo nhầm, độ phủ bằng chứng, chấp nhận đề xuất, chi phí mỗi lần chạy. Không tối ưu tỷ lệ chấp nhận bằng cách giấu cảnh báo.">
      {rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[640px] text-sm"><caption className="sr-only">Chỉ số chất lượng agent</caption>
            <thead className="bg-table-head"><tr>{["Agent", "Lần chạy", "Precision", "Báo nhầm", "Phủ bằng chứng", "Chấp nhận", "Đầu ra bị loại", "Token/lần"].map((h) => <th key={h} scope="col" className="px-3 py-2 text-left">{h}</th>)}</tr></thead>
            <tbody>{rows.map((m) => <tr key={m.agent_key} className="border-t border-border"><td className="px-3 py-2">{m.agent_key} · {label(m.agent_key)}</td><td className="px-3 py-2 tabular-nums">{m.runs}</td><td className="px-3 py-2 tabular-nums">{pct(m.precision)}</td><td className="px-3 py-2 tabular-nums">{pct(m.false_positive_rate)}</td><td className="px-3 py-2 tabular-nums">{pct(m.evidence_coverage)}</td><td className="px-3 py-2 tabular-nums">{pct(m.acceptance_rate)}</td><td className="px-3 py-2 tabular-nums">{m.rejected_outputs}</td><td className="px-3 py-2 tabular-nums">{m.tokens_per_run?.toLocaleString("vi-VN") ?? "N/A"}</td></tr>)}</tbody>
          </table>
        </div>
      ) : <EmptyState title="Chưa có dữ liệu chất lượng trong kỳ" />}
    </Card>
  );
}

function LessonsCard({ can }: { can: AgentsData["can"] }) {
  const toast = useToast();
  const st = useApi<Lesson[]>("/lessons");
  const [decide, setDecide] = React.useState<Lesson | null>(null);
  const evalAct = useAction(async (key: string, l: Lesson) => api.post<{ eval_passed: boolean }>(`/lessons/${l.id}/evaluate`, { expected_version: l.version }, key));
  const submitAct = useAction(async (key: string, l: Lesson) => api.post(`/lessons/${l.id}/submit`, { expected_version: l.version }, key));
  const decAct = useAction(async (key: string, l: Lesson, body: { decision: string; reason: string; expected_subject_hash: string }) => api.post(`/lessons/${l.id}/decision`, body, key));
  const { session } = useSession();
  return (
    <Card title="Bài học và phiên bản chính sách agent" icon={<GraduationCap className="h-5 w-5" aria-hidden />} subtitle="Một case không tự áp dụng chung: cần đánh giá holdout nhiều kỳ và người chịu trách nhiệm duyệt. Bài học không tự sửa công, lương, mục tiêu hay quyền.">
      <ApiState state={st}>
        {(ls) => ls.length ? (
          <ul className="space-y-2.5">{ls.map((l) => (
            <li key={l.id} className="rounded-lg border border-border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2"><AiTag>{l.agent_key}</AiTag><span className="font-semibold text-navy">{l.title}</span><StateBadge state={l.status === "pending_approval" ? "pending" : l.status === "evaluated" ? (l.eval_passed ? "validated" : "insufficient_data") : l.status} label={{ draft: "Nháp", evaluated: l.eval_passed ? "Đạt holdout" : "Chưa đủ holdout", pending_approval: "Chờ duyệt", approved: "Đã duyệt", rejected: "Từ chối", retired: "Ngừng dùng" }[l.status] ?? l.status} /></div>
              <p className="mt-1 text-muted">{l.statement}</p>
              {l.eval ? <p className="mt-1 text-xs text-muted">Holdout: {l.eval.holdout_cases} case · kỳ {l.eval.holdout_periods.join(", ") || "chưa có"} · precision {pct(l.eval.precision)}</p> : null}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={async () => { const r = await evalAct.run(l); if (r) { toast.push({ tone: r.data.eval_passed ? "success" : "warning", title: r.data.eval_passed ? "Đạt đánh giá holdout" : "Chưa đủ holdout; không gửi duyệt được" }); st.reload(); } }} loading={evalAct.pending} disabledReason={!(can.review || can.run) ? "Cần quyền agent" : !["draft", "evaluated", "rejected"].includes(l.status) ? "Đã gửi duyệt" : null}>Đánh giá holdout</Button>
                <Button size="sm" variant="secondary" onClick={async () => { const r = await submitAct.run(l); if (r) { toast.push({ tone: "success", title: "Đã gửi duyệt phiên bản bài học" }); st.reload(); } }} loading={submitAct.pending} disabledReason={l.can_submit ? null : l.submit_disabled_reason ?? "Không gửi duyệt được"}>Gửi duyệt</Button>
                {l.status === "pending_approval" ? <Button size="sm" variant="primary" onClick={() => setDecide(l)} disabledReason={!can.review ? "Cần quyền rà soát agent" : l.created_by === session?.user.id ? "Không tự duyệt bài học của mình" : null}>Duyệt / từ chối</Button> : null}
              </div>
            </li>
          ))}</ul>
        ) : <EmptyState title="Chưa có bài học" description="Bài học được đề xuất sau khi có nhãn phản hồi theo case." />}
      </ApiState>
      {decide ? (
        <ApprovalDialog open onClose={() => setDecide(null)} pending={decAct.pending} subject={{ title: `Duyệt bài học: ${decide.title}`, target: `Agent ${decide.agent_key}`, version: decide.version, hash: decide.subject_hash, after: <p className="text-sm">{decide.statement}</p>, totals: decide.eval ? [{ label: "Case holdout", value: decide.eval.holdout_cases }, { label: "Số kỳ", value: decide.eval.holdout_periods.length }, { label: "Precision", value: pct(decide.eval.precision) }] : [], warnings: ["Bài học chỉ là hướng dẫn cho agent trong phạm vi áp dụng; không thay quy tắc nghiệp vụ"] }} onDecide={async (dd) => { const r = await decAct.run(decide, dd); if (r) { toast.push({ tone: "success", title: dd.decision === "approved" ? "Đã duyệt bài học" : "Đã từ chối bài học" }); setDecide(null); st.reload(); } }} />
      ) : null}
    </Card>
  );
}

