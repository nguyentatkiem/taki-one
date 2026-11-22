"use client";
/**
 * S37 Trung tâm điều phối AI Agent (/agents, docs/spec/ui/SEO_37.jpg). 12 agent với mission, input/output, giới hạn,
 * tool allowlist, prompt, model, eval; run gần đây (chi phí chỉ khi có cost.read), trace tool call được phép/bị từ chối,
 * khởi chạy agent rồi theo dõi job, tạm dừng/tiếp tục có audit, DAG công việc do A01 lập.
 */
import * as React from "react";
import { ArrowRight, Ban, Bot, CirclePause, CirclePlay, ListChecks, Play, SquareTerminal, Users } from "lucide-react";
import { Button, Card, ConfirmDialog, Drawer, EmptyState, Field, KeyValue, Modal, Notice, RingProgress, Select, StatusBadge, Textarea, useToast, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { AGENT_NAMES, ActionError, Chip, JobWatcher, MiniTable, Stat, labelOfDate, type JobInfo } from "@/components/g6-ui";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { dateTime, money, moneyFull, number } from "@/lib/format";

interface Agent { id: string; code: string; name: string; mission: string; inputs: string; outputs: string; limits: string; tool_allowlist: string[]; prompt_version: string; model: string; cost_limit_minor: string | null; estimated_run_cost_minor: string | null; time_limit_s: number; status: string; eval_status: { golden_set?: string; last_run?: string }; version: number; paused_from: string | null; paused_reason: string | null; state: string; runs: Record<string, number>; last_run: { id: string; mission: string; status: string; created_at: string } | null; launchable: boolean; launch_blocked_reason: string | null }
interface DagNode { id: string; title: string; kind: string; role: string; state: string; agent_code: string | null; owner_name: string | null; due_date: string | null; blocked_reason: string | null; estimate_hours: number; depth: number }
interface Center {
  agents: Agent[];
  counts: { running: number; waiting_review: number; idle: number; paused: number; regression_required: number };
  pipeline: { supervisor: string; nodes: string[]; edges: [string, string][]; states: Record<string, string> };
  dag: { orchestrator_run: { id: string; mission: string; status: string; output: { summary?: string; evidence_refs?: { snapshot_id: string }[]; missing_inputs?: string[] } | null; finished_at: string | null } | null; nodes: DagNode[]; edges: { from: string; to: string }[]; order: string[]; cycle: string[] | null };
  budget: { cap_minor: string; settled_minor: string; reserved_minor: string; forecast_minor: string | null; forecast_confidence: string | null; available_minor: string; currency: string; month: string; note: string } | null;
  sites: { id: string; domain: string }[];
  can: { run: boolean; manage: boolean; view_cost: boolean };
}
interface Run { id: string; site_id: string | null; agent_code: string; mission: string; status: string; model: string | null; prompt_version: string | null; cost_estimated_minor: string | null; cost_actual_minor: string | null; currency: string; tokens_in: number | null; tokens_out: number | null; stop_reason: string | null; validation_errors: { path?: string; code?: string; message: string }[]; created_by_name: string; created_at: string; started_at: string | null; finished_at: string | null; evidence_count: number; cancellable: boolean }
interface Trace { id: string; agent_code: string; mission: string; status: string; provider: string; model: string | null; prompt_version: string | null; tokens_in: number | null; tokens_out: number | null; cost_estimated_minor: string | null; cost_actual_minor: string | null; stop_reason: string | null; validation_errors: { path?: string; code?: string; message: string }[]; tool_allowlist: string[]; created_at: string; started_at: string | null; finished_at: string | null; output: { status?: string; summary?: string; evidence_refs?: { snapshot_id: string; locator?: string }[]; assumptions?: string[]; missing_inputs?: string[]; confidence_basis?: string; proposed_actions?: { operation: string; target_ids: string[]; site_id: string }[]; stop_reason?: string } | null; tool_calls: { id: string; seq: number; tool: string; input_redacted: unknown; output_summary: string | null; allowed: boolean; denied_reason: string | null; duration_ms: number | null; created_at: string }[] }

const AGENT_STATE: Record<string, { label: string; tone: Tone }> = { running: { label: "Đang chạy", tone: "pending" }, waiting_review: { label: "Chờ review", tone: "warning" }, idle: { label: "Nhàn rỗi", tone: "neutral" }, paused: { label: "Tạm dừng", tone: "warning" }, regression_required: { label: "Cần chạy lại hồi quy", tone: "danger" } };
const RUN_STATE: Record<string, { label: string; tone: Tone }> = { queued: { label: "Trong hàng đợi", tone: "pending" }, running: { label: "Đang chạy", tone: "pending" }, completed: { label: "Hoàn tất", tone: "success" }, blocked: { label: "Bị chặn", tone: "danger" }, needs_review: { label: "Chờ review", tone: "warning" }, failed: { label: "Lỗi", tone: "danger" }, cancelled: { label: "Đã huỷ", tone: "neutral" } };
const WI_STATE: Record<string, { label: string; tone: Tone }> = { backlog: { label: "Backlog", tone: "neutral" }, planned: { label: "Lên kế hoạch", tone: "info" }, in_progress: { label: "Đang làm", tone: "pending" }, blocked: { label: "Bị chặn", tone: "danger" }, done: { label: "Xong", tone: "success" } };

function RunBadge({ s }: { s: string }) {
  return <StatusBadge tone={RUN_STATE[s]?.tone ?? "neutral"}>{RUN_STATE[s]?.label ?? s}</StatusBadge>;
}

export default function AgentsPage() {
  const toast = useToast();
  const [url, setUrl] = useUrlState({ agent: "", run: "", rcode: "", rstatus: "" });
  const state = useApi<Center>("/agents");
  const [cursor, setCursor] = React.useState<string[]>([]);
  React.useEffect(() => setCursor([]), [url.rcode, url.rstatus]);
  const runs = useApi<Run[]>(`/agent-runs${qs({ agent_code: url.rcode || null, status: url.rstatus || null, cursor: cursor[cursor.length - 1] ?? null, limit: 10 })}`);
  const trace = useApi<Trace>(url.run ? `/agent-runs/${url.run}/trace` : null);
  const [launch, setLaunch] = React.useState(false);
  const [toggle, setToggle] = React.useState<Agent | null>(null);
  const [cancelRun, setCancelRun] = React.useState<Run | null>(null);
  const pauseAct = useAction(async (key: string, a: Agent, reason: string) => api.patch<{ status: string; note: string | null }>(`/agents/${a.code}`, { status: a.status === "paused" ? "active" : "paused", expected_version: a.version, reason }, key));
  const cancelAct = useAction(async (key: string, r: Run, reason: string) => api.post(`/agent-runs/${r.id}/cancel`, { reason }, key));
  const reload = () => { state.reload(); runs.reload(); };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Trung tâm điều phối AI Agent"
        subtitle="Phân công agent chuyên trách theo đồ thị phụ thuộc và quyền."
        actions={state.data ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Đang chạy" value={state.data.counts.running} icon={<Play className="h-4 w-4" />} />
            <Stat label="Chờ review" value={state.data.counts.waiting_review} icon={<CirclePause className="h-4 w-4" />} tone="warning" />
            <Stat label="Nhàn rỗi" value={state.data.counts.idle} icon={<Bot className="h-4 w-4" />} />
            <Stat label="Dừng / cần hồi quy" value={state.data.counts.paused + state.data.counts.regression_required} icon={<Ban className="h-4 w-4" />} tone="danger" />
          </div>
        ) : null}
      />
      <Notice tone="info" title="Quan trọng">Agent không được tự nâng quyền, ngân sách hay phạm vi dữ liệu; retrieval bên ngoài không sửa system policy. Mọi đề xuất thay đổi website đi qua action gateway và duyệt.</Notice>
      <MetaBar meta={state.meta} onRefresh={reload} />
      <ApiState state={state}>
        {(d) => {
          const sel = d.agents.find((a) => a.code === url.agent) ?? d.agents.find((a) => a.code === "A07") ?? d.agents[0];
          const queuedRun = runs.data?.find((r) => r.agent_code === sel.code && r.cancellable) ?? null;
          const node = (code: string) => {
            const a = d.agents.find((x) => x.code === code);
            const st = AGENT_STATE[d.pipeline.states[code]] ?? AGENT_STATE.idle;
            return (
              <button key={code} type="button" onClick={() => setUrl({ agent: code })} aria-pressed={sel.code === code} className={`flex w-[132px] shrink-0 flex-col items-center gap-1 rounded-lg border px-2 py-3 text-center hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-primary ${sel.code === code ? "border-primary bg-primary-soft/60" : "border-border bg-surface"}`}>
                <span className="text-xs font-bold text-primary">{code}</span>
                <span className="text-sm font-semibold text-navy">{AGENT_NAMES[code]}</span>
                <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                <span className="text-[11px] text-muted">{a?.tool_allowlist.length ?? 0} tool được phép</span>
              </button>
            );
          };
          return (
            <>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Đồ thị phối hợp và quyền tác vụ" subtitle="Điều phối viên giao việc; mỗi vai trò chỉ dùng tool trong allowlist" className="xl:col-span-2">
                  <div className="flex flex-col items-center gap-3">
                    <button type="button" onClick={() => setUrl({ agent: d.pipeline.supervisor })} className={`rounded-lg border px-5 py-3 text-center focus-visible:outline-2 focus-visible:outline-primary ${sel.code === d.pipeline.supervisor ? "border-primary bg-primary-soft/60" : "border-border bg-surface"}`}>
                      <span className="flex items-center gap-2 font-semibold text-navy"><Users className="h-4 w-4 text-primary" aria-hidden />{d.pipeline.supervisor} {AGENT_NAMES[d.pipeline.supervisor]} (điều phối)</span>
                      <span className="text-xs text-muted">Lập DAG, phân công; không publish, không cấp quyền</span>
                    </button>
                    <div className="w-full overflow-x-auto pb-2">
                      <div className="flex min-w-max items-center gap-1.5">
                        {d.pipeline.nodes.map((c, i) => (
                          <React.Fragment key={c}>
                            {node(c)}
                            {i < d.pipeline.nodes.length - 1 ? <ArrowRight className="h-4 w-4 shrink-0 text-muted" aria-hidden /> : null}
                          </React.Fragment>
                        ))}
                      </div>
                    </div>
                    <p className="text-xs text-muted">Ngoài luồng: {d.agents.filter((a) => !d.pipeline.nodes.includes(a.code) && a.code !== d.pipeline.supervisor).map((a) => <button key={a.code} type="button" className="mx-1 font-semibold text-primary hover:underline" onClick={() => setUrl({ agent: a.code })}>{a.code} {AGENT_NAMES[a.code]}</button>)}</p>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
                    <Button variant="primary" icon={<Play className="h-4 w-4" />} disabledReason={!d.can.run ? "Cần quyền chạy agent (agent.run)" : null} onClick={() => setLaunch(true)}>Giao nhiệm vụ</Button>
                    <Button icon={<ListChecks className="h-4 w-4" />} onClick={() => document.getElementById("g6-dag")?.scrollIntoView({ behavior: "smooth" })}>Xem kế hoạch</Button>
                    <Button icon={<Ban className="h-4 w-4" />} disabledReason={!d.can.run ? "Cần quyền chạy agent" : !queuedRun ? "Agent này không có run đang chờ; run đang chạy không huỷ giữa chừng" : null} onClick={() => queuedRun && setCancelRun(queuedRun)}>Dừng job</Button>
                    <Button icon={<SquareTerminal className="h-4 w-4" />} disabledReason={sel.last_run ? null : "Agent chưa có run"} onClick={() => sel.last_run && setUrl({ run: sel.last_run.id })}>Mở trace</Button>
                  </div>
                </Card>

                <Card title={`Agent: ${sel.code} ${sel.name}`} actions={<StatusBadge tone={AGENT_STATE[sel.state]?.tone ?? "neutral"}>{AGENT_STATE[sel.state]?.label ?? sel.state}</StatusBadge>}>
                  <KeyValue items={[
                    { label: "Nhiệm vụ", value: <span className="font-normal">{sel.mission}</span> },
                    { label: "Đầu vào", value: <span className="font-normal">{sel.inputs}</span> },
                    { label: "Đầu ra", value: <span className="font-normal">{sel.outputs}</span> },
                    { label: "Prompt / model", value: `${sel.prompt_version} · ${sel.model}` },
                    { label: "Giới hạn chi phí / thời gian", value: `${sel.cost_limit_minor ? moneyFull(sel.cost_limit_minor) : "Ẩn"} · ${sel.time_limit_s} giây` },
                    { label: "Đánh giá bộ vàng", value: <span className={sel.status === "regression_required" ? "text-danger" : ""}>{sel.eval_status.golden_set ?? "Chưa có"}</span> }
                  ]} />
                  <p className="mt-3 text-sm font-semibold text-navy">Tool allowlist (được phép sử dụng)</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">{sel.tool_allowlist.map((t) => <Chip key={t} tone="success">{t}</Chip>)}</div>
                  <div className="mt-3 rounded-md border border-danger/20 bg-danger-soft/50 px-3 py-2 text-xs text-text">
                    <p className="font-semibold text-danger">Giới hạn</p>
                    <ul className="mt-1 space-y-0.5"><li>• {sel.limits}</li><li>• Không tự nâng quyền; chỉ dùng tool trong allowlist</li><li>• Retrieval bên ngoài không sửa system policy</li></ul>
                  </div>
                  {sel.paused_reason ? <Notice tone="warning" className="mt-3">Tạm dừng: {sel.paused_reason}</Notice> : null}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant={sel.status === "paused" ? "primary" : "warning"} icon={sel.status === "paused" ? <CirclePlay className="h-4 w-4" /> : <CirclePause className="h-4 w-4" />} disabledReason={!d.can.manage ? "Cần quyền duyệt policy hoặc vai trò Owner" : null} onClick={() => setToggle(sel)}>{sel.status === "paused" ? "Tiếp tục agent" : "Tạm dừng agent"}</Button>
                  </div>
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Nhiệm vụ và trace gần đây" subtitle="Chi phí chỉ hiện khi có quyền xem chi phí" className="xl:col-span-2" actions={
                  <div className="flex flex-wrap gap-2">
                    <label className="sr-only" htmlFor="r-code">Lọc agent</label>
                    <Select id="r-code" className="h-9 w-40" value={url.rcode} onChange={(e) => setUrl({ rcode: e.target.value || null })}><option value="">Mọi agent</option>{d.agents.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</Select>
                    <label className="sr-only" htmlFor="r-st">Lọc trạng thái</label>
                    <Select id="r-st" className="h-9 w-36" value={url.rstatus} onChange={(e) => setUrl({ rstatus: e.target.value || null })}><option value="">Mọi trạng thái</option>{Object.entries(RUN_STATE).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select>
                  </div>
                }>
                  <ApiState state={runs}>
                    {(rs) => (
                      <MiniTable caption="Run agent gần đây" rowKey={(r) => r.id} rows={rs} onRowClick={(r) => setUrl({ run: r.id })} columns={[
                        { key: "m", header: "Nhiệm vụ", cell: (r) => <span><span className="font-medium text-navy">{r.mission}</span><span className="block text-xs text-muted">{r.created_by_name} · {dateTime(r.created_at)}</span></span> },
                        { key: "a", header: "Agent", cell: (r) => <span className="whitespace-nowrap">{r.agent_code} {AGENT_NAMES[r.agent_code]}</span> },
                        { key: "s", header: "Trạng thái", cell: (r) => <span className="flex flex-col gap-1"><RunBadge s={r.status} />{r.stop_reason ? <span className="text-[11px] text-muted">{r.stop_reason}</span> : null}</span> },
                        { key: "v", header: "Lỗi kiểm tra", align: "right", cell: (r) => (r.validation_errors.length ? <Chip tone="danger">{r.validation_errors.length}</Chip> : "0") },
                        { key: "t", header: "Token", align: "right", cell: (r) => (r.tokens_in === null ? "N/A" : `${number(r.tokens_in)} / ${number(r.tokens_out)}`) },
                        { key: "c", header: "Chi phí", align: "right", cell: (r) => (r.cost_actual_minor ? moneyFull(r.cost_actual_minor) : r.cost_estimated_minor ? <span className="text-xs text-muted">ước {money(r.cost_estimated_minor)}</span> : <span className="text-xs text-muted">Ẩn</span>) },
                        { key: "x", header: "", cell: (r) => (r.cancellable ? <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setCancelRun(r); }}>Huỷ</Button> : null) }
                      ]} footer={
                        <span className="flex flex-wrap items-center gap-2">{runs.page?.total ?? 0} run
                          <Button size="sm" variant="ghost" disabledReason={cursor.length ? null : "Đang ở trang đầu"} onClick={() => setCursor((c) => c.slice(0, -1))}>Trước</Button>
                          <Button size="sm" variant="ghost" disabledReason={runs.page?.next_cursor ? null : "Đã hết dữ liệu"} onClick={() => runs.page?.next_cursor && setCursor((c) => [...c, runs.page!.next_cursor!])}>Sau</Button>
                        </span>
                      } />
                    )}
                  </ApiState>
                </Card>
                <Card title="Chi phí và ngân sách LLM" subtitle={d.budget ? `Tháng ${d.budget.month}` : undefined}>
                  {d.budget ? (
                    <div className="flex flex-col items-center gap-4">
                      <RingProgress value={Number(d.budget.cap_minor) ? Number(d.budget.settled_minor) / Number(d.budget.cap_minor) : null} size={140} label="Đã dùng" sublabel="đã settle" />
                      <div className="w-full">
                        <KeyValue items={[
                          { label: "Đã dùng (settle)", value: moneyFull(d.budget.settled_minor) },
                          { label: "Đang giữ chỗ", value: moneyFull(d.budget.reserved_minor) },
                          { label: "Còn khả dụng", value: moneyFull(d.budget.available_minor) },
                          { label: "Ngân sách tháng", value: moneyFull(d.budget.cap_minor) },
                          { label: `Dự báo (độ tin cậy ${d.budget.forecast_confidence ?? "chưa rõ"})`, value: d.budget.forecast_minor ? moneyFull(d.budget.forecast_minor) : "N/A" }
                        ]} />
                        <p className="mt-2 text-xs text-muted">{d.budget.note}</p>
                      </div>
                    </div>
                  ) : <Notice tone="info" title="Không hiển thị chi phí">Cần quyền xem chi phí hoặc chưa có ngân sách LLM tháng này.</Notice>}
                </Card>
              </div>

              <Card id="g6-dag" title="Kế hoạch công việc (DAG) do A01 lập" subtitle={d.dag.orchestrator_run ? `${d.dag.orchestrator_run.mission} · ${dateTime(d.dag.orchestrator_run.finished_at)}` : "Chưa có kế hoạch A01"}>
                {d.dag.cycle ? <Notice tone="danger" title="Phụ thuộc tạo vòng lặp">{d.dag.cycle.join(" → ")}</Notice> : null}
                {d.dag.orchestrator_run?.output?.summary ? <Notice tone="ai" className="mb-3">{d.dag.orchestrator_run.output.summary}{d.dag.orchestrator_run.output.missing_inputs?.length ? ` Thiếu: ${d.dag.orchestrator_run.output.missing_inputs.join(", ")}.` : ""}</Notice> : null}
                {d.dag.nodes.length ? (
                  <div className="overflow-x-auto pb-2">
                    <div className="flex min-w-max gap-4">
                      {[...new Set(d.dag.nodes.map((n) => n.depth))].sort((a, b) => a - b).map((depth) => (
                        <div key={depth} className="w-64 space-y-2">
                          <p className="text-xs font-semibold uppercase text-muted">Bước {depth + 1}</p>
                          {d.dag.nodes.filter((n) => n.depth === depth).map((n) => {
                            const deps = d.dag.edges.filter((e) => e.to === n.id).map((e) => d.dag.nodes.find((x) => x.id === e.from)?.title ?? e.from);
                            return (
                              <div key={n.id} className="rounded-lg border border-border bg-surface p-3 text-sm">
                                <p className="font-semibold text-navy">{n.title}</p>
                                <p className="mt-1 flex flex-wrap items-center gap-1"><StatusBadge tone={WI_STATE[n.state]?.tone ?? "neutral"}>{WI_STATE[n.state]?.label ?? n.state}</StatusBadge>{n.agent_code ? <Chip tone="ai">{n.agent_code}</Chip> : null}</p>
                                <p className="mt-1 text-xs text-muted">{n.role} · {n.owner_name ?? "chưa giao"} · {n.estimate_hours} giờ · hạn {labelOfDate(n.due_date)}</p>
                                {deps.length ? <p className="mt-1 text-xs text-muted">Phụ thuộc: {deps.join("; ")}</p> : null}
                                {n.blocked_reason ? <p className="mt-1 text-xs text-danger">{n.blocked_reason}</p> : null}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : <EmptyState title="Chưa có công việc trong kế hoạch" />}
              </Card>

              <LaunchModal open={launch} onClose={() => setLaunch(false)} center={d} initial={sel.launchable ? sel.code : "A11"} onLaunched={() => { runs.reload(); }} onTrace={(id) => { state.reload(); runs.reload(); setUrl({ run: id }); }} />
              <ConfirmDialog
                open={Boolean(toggle)}
                onClose={() => setToggle(null)}
                title={toggle?.status === "paused" ? `Tiếp tục ${toggle.code}` : `Tạm dừng ${toggle?.code ?? ""}`}
                tone={toggle?.status === "paused" ? "primary" : "warning"}
                requireReason
                loading={pauseAct.pending}
                confirmLabel={toggle?.status === "paused" ? "Tiếp tục" : "Tạm dừng"}
                description={toggle?.status === "paused" ? (toggle.paused_from === "regression_required" ? "Agent quay về trạng thái cần chạy hồi quy (không thành hoạt động ngay)." : "Agent nhận run mới trở lại.") : "Run mới bị chặn; run đang chạy kết thúc bình thường; không gỡ kết quả hay bài đã đăng. Thao tác ghi audit."}
                onConfirm={async (reason) => { if (!toggle) return; const r = await pauseAct.run(toggle, reason); if (r) { toast.push({ tone: "success", title: `${toggle.code}: ${r.data.status}`, detail: r.data.note ?? undefined }); setToggle(null); reload(); } }}
              />
              <ConfirmDialog
                open={Boolean(cancelRun)}
                onClose={() => setCancelRun(null)}
                title="Huỷ run đang chờ"
                tone="warning"
                requireReason
                loading={cancelAct.pending}
                confirmLabel="Huỷ run"
                description={cancelRun ? `${cancelRun.agent_code}: ${cancelRun.mission}. Worker bỏ qua run đã huỷ; không ảnh hưởng run khác.` : null}
                onConfirm={async (reason) => { if (!cancelRun) return; const r = await cancelAct.run(cancelRun, reason); if (r) { toast.push({ tone: "success", title: "Đã huỷ run" }); setCancelRun(null); reload(); } }}
              />
            </>
          );
        }}
      </ApiState>

      <Drawer open={Boolean(url.run)} onClose={() => setUrl({ run: null })} title={`Trace ${url.run}`} width={720}>
        <ApiState state={trace}>
          {(t) => (
            <div className="space-y-4 text-sm">
              <div className="flex flex-wrap items-center gap-2"><RunBadge s={t.status} /><span className="font-semibold text-navy">{t.agent_code} {AGENT_NAMES[t.agent_code]}</span><span className="text-muted">{t.mission}</span></div>
              <KeyValue items={[
                { label: "Model / prompt", value: `${t.provider} · ${t.model ?? "N/A"} · ${t.prompt_version ?? "N/A"}` },
                { label: "Token vào / ra", value: t.tokens_in === null ? "N/A" : `${number(t.tokens_in)} / ${number(t.tokens_out)}` },
                { label: "Chi phí ước tính / thực tế", value: t.cost_estimated_minor === null ? "Ẩn (cần cost.read)" : `${moneyFull(t.cost_estimated_minor)} / ${t.cost_actual_minor ? moneyFull(t.cost_actual_minor) : "chưa settle"}` },
                { label: "Lý do dừng", value: t.stop_reason ?? "Không" },
                { label: "Thời gian", value: `${dateTime(t.started_at)} → ${t.finished_at ? dateTime(t.finished_at) : "đang chạy"}` }
              ]} />
              {t.validation_errors?.length ? (
                <Notice tone="danger" title="Output không hợp lệ (đã chặn)">
                  <ul className="mt-1 space-y-0.5">{t.validation_errors.map((v, i) => <li key={i}>• {v.path ?? v.code ?? ""}: {v.message}</li>)}</ul>
                </Notice>
              ) : null}
              {t.output ? (
                <section className="space-y-2">
                  <h3 className="font-semibold text-navy">Output</h3>
                  {t.output.summary ? <p>{t.output.summary}</p> : null}
                  <p className="text-xs"><span className="font-semibold">Bằng chứng: </span>{t.output.evidence_refs?.length ? t.output.evidence_refs.map((e) => <Chip key={`${e.snapshot_id}-${e.locator ?? ""}`} tone="info">{e.snapshot_id}{e.locator ? ` · ${e.locator}` : ""}</Chip>) : "Không có"}</p>
                  <ListBlock title="Giả định" items={t.output.assumptions} />
                  <ListBlock title="Thiếu đầu vào" items={t.output.missing_inputs} />
                  <p className="text-xs"><span className="font-semibold">Cơ sở độ tin cậy (không phải xác suất): </span>{t.output.confidence_basis ?? "N/A"}</p>
                  <div>
                    <p className="text-xs font-semibold">Hành động đề xuất (chỉ là đề xuất, đi qua action gateway và duyệt):</p>
                    {t.output.proposed_actions?.length ? <ul className="text-xs">{t.output.proposed_actions.map((a, i) => <li key={i}>• {a.operation} → {a.target_ids.join(", ")}</li>)}</ul> : <p className="text-xs text-muted">Không có</p>}
                  </div>
                </section>
              ) : <EmptyState title="Chưa có output" description="Run đang chờ hoặc đang chạy." />}
              <section>
                <h3 className="mb-2 font-semibold text-navy">Tool call (được phép / bị từ chối)</h3>
                <MiniTable caption="Tool call" rowKey={(c) => c.id} rows={t.tool_calls} dense empty="Chưa có tool call" columns={[
                  { key: "s", header: "#", cell: (c) => c.seq },
                  { key: "t", header: "Tool", cell: (c) => <span className="font-mono text-xs">{c.tool}</span> },
                  { key: "a", header: "Quyết định", cell: (c) => (c.allowed ? <Chip tone="success">Được phép</Chip> : <Chip tone="danger" title={c.denied_reason ?? undefined}>Từ chối</Chip>) },
                  { key: "o", header: "Kết quả / lý do", cell: (c) => <span className="text-xs">{c.allowed ? c.output_summary ?? "N/A" : c.denied_reason}</span> },
                  { key: "i", header: "Đầu vào (đã che)", cell: (c) => <code className="block max-w-[220px] truncate text-[11px] text-muted" title={JSON.stringify(c.input_redacted)}>{JSON.stringify(c.input_redacted)}</code> }
                ]} />
              </section>
            </div>
          )}
        </ApiState>
      </Drawer>
    </div>
  );
}

function ListBlock({ title, items }: { title: string; items?: string[] }) {
  return (
    <div className="text-xs">
      <span className="font-semibold">{title}: </span>
      {items?.length ? items.join("; ") : "Không có"}
    </div>
  );
}

function LaunchModal({ open, onClose, center, initial, onLaunched, onTrace }: { open: boolean; onClose: () => void; center: Center; initial: string; onLaunched: () => void; onTrace: (runId: string) => void }) {
  const toast = useToast();
  const [code, setCode] = React.useState(initial);
  const [site, setSite] = React.useState(center.sites[0]?.id ?? "");
  const [mission, setMission] = React.useState("");
  const [job, setJob] = React.useState<{ job_id: string; run_id: string } | null>(null);
  React.useEffect(() => { if (open) { setCode(initial); setJob(null); setMission(""); } }, [open, initial]);
  const agent = center.agents.find((a) => a.code === code);
  const act = useAction(async (key: string) => api.post<{ run_id: string; job_id: string }>("/agent-runs", { agent_code: code, mission: mission.trim(), site_id: site }, key), { silent: true });
  const onDone = React.useCallback((j: JobInfo) => {
    toast.push({ tone: j.state === "done" ? "success" : "danger", title: j.state === "done" ? "Agent đã chạy xong" : `Job ${j.state}`, detail: "Mở trace để xem output và tool call" });
    onLaunched();
  }, [toast, onLaunched]);
  const blocked = !agent ? "Chọn agent" : agent.launch_blocked_reason ? agent.launch_blocked_reason : mission.trim().length < 5 ? "Mô tả nhiệm vụ tối thiểu 5 ký tự" : null;
  return (
    <Modal open={open} onClose={onClose} title="Giao nhiệm vụ cho agent" size="lg" footer={
      <>
        <Button onClick={onClose}>Đóng</Button>
        {job ? <Button variant="secondary" icon={<SquareTerminal className="h-4 w-4" />} onClick={() => { onTrace(job.run_id); onClose(); }}>Mở trace</Button> : null}
        <Button variant="primary" icon={<Play className="h-4 w-4" />} loading={act.pending} disabledReason={job ? "Đã khởi chạy; mở trace để theo dõi" : blocked} onClick={async () => { const r = await act.run(); if (r) setJob({ job_id: r.data.job_id, run_id: r.data.run_id }); }}>Khởi chạy</Button>
      </>
    }>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Agent" required htmlFor="la-a" hint={agent?.launch_blocked_reason ?? undefined}>
          <Select id="la-a" value={code} onChange={(e) => setCode(e.target.value)}>{center.agents.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}{a.launchable ? "" : " (không khởi chạy tay)"}</option>)}</Select>
        </Field>
        <Field label="Website" required htmlFor="la-s"><Select id="la-s" value={site} onChange={(e) => setSite(e.target.value)}>{center.sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select></Field>
        <Field label="Nhiệm vụ" required htmlFor="la-m" className="md:col-span-2" hint="Mô tả mục tiêu, phạm vi và tiêu chí hoàn thành"><Textarea id="la-m" rows={3} value={mission} onChange={(e) => setMission(e.target.value)} maxLength={500} /></Field>
      </div>
      {agent ? (
        <div className="mt-4 space-y-2 rounded-lg border border-border bg-subtle/50 p-3 text-sm">
          <p><span className="font-semibold text-navy">Tool được phép: </span>{agent.tool_allowlist.join(", ")}</p>
          <p><span className="font-semibold text-navy">Giới hạn: </span>{agent.limits}</p>
          <p><span className="font-semibold text-navy">Chi phí ước tính: </span>{agent.estimated_run_cost_minor ? `${moneyFull(agent.estimated_run_cost_minor)} (giữ chỗ trước, settle sau)` : "Ẩn (cần quyền xem chi phí)"}{center.budget ? ` · còn khả dụng ${moneyFull(center.budget.available_minor)}` : ""}</p>
          <p className="text-xs text-muted">Output là đề xuất có evidence; mọi thay đổi website phải qua changeset và duyệt. Ngân sách không đủ thì run bị chặn, không tự nâng hạn mức.</p>
          {agent.status === "regression_required" ? <Notice tone="warning">Agent đang cần chạy lại hồi quy: kết quả cần review kỹ.</Notice> : null}
        </div>
      ) : null}
      <div className="mt-3 space-y-2">
        <ActionError error={act.error} />
        {job ? <JobWatcher jobId={job.job_id} label={`Run ${job.run_id}`} onDone={onDone} /> : null}
      </div>
    </Modal>
  );
}
