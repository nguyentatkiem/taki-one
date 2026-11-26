"use client";
/**
 * M30 AI Agent và tự động hoá: trigger, điều kiện, công cụ, quyền, giới hạn, phiên bản, lịch sử chạy, nút Dừng.
 * Chạy thử trên dữ liệu mô phỏng trước khi bật; thay phiên bản/công cụ phải chạy lại bộ đánh giá golden set (lỗi quyền bằng 0).
 * Retry không lặp tác dụng đã hoàn tất; vượt ngân sách hoặc quyền thì dừng. Quy trình: đề xuất → duyệt nghiệp vụ → cấu hình kỹ thuật → bật.
 */
import * as React from "react";
import { Ban, Bot, ChevronRight, FlaskConical, Pause, Play, Power, Send, Settings2, ShieldCheck, Unlock } from "lucide-react";
import { Button, Card, ConfirmDialog, KeyValue, Notice, StatusBadge, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, StatusPill } from "@/components/common";
import { ConfigureModal, EvalBreakdown, ProposeModal, RunDrawer, runOutcome, type AgentView, type RunView } from "@/components/g7-agents";
import { api, newIdempotencyKey, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money, timeOf } from "@/lib/format";

interface ListData {
  agents: AgentView[];
  tools: { key: string; label: string }[];
  forbidden_tools: string[];
  freezes: { id: string; scope_type: string; scope_id: string | null; reason: string; active: boolean; frozen_by: { display_name: string } | null; frozen_at: string; unfrozen_at: string | null; unfreeze_reason: string | null }[];
  tenant_frozen: { id: string; reason: string } | null;
  golden_set_version: string;
}
interface Detail {
  agent: AgentView;
  runs: RunView[];
  evaluations: { id: string; agent_version: string; cases_total: number; passed: number; permission_errors: number; content_errors: number; run_by: { display_name: string } | null; run_at: string; details?: any[] }[];
  plan_preview: { key: string; label: string; tool: string; allowed: boolean }[];
}

const STATUS_TONE: Record<string, "success" | "warning" | "neutral" | "info"> = { enabled: "success", testing: "info", draft: "warning", disabled: "neutral" };
const FORBIDDEN_TEXT: Record<string, string> = { change_price: "đổi giá", approve_discount: "duyệt giảm giá", close_won: "chốt cơ hội", edit_payment: "sửa tiền thu", grant_permission: "cấp quyền", export_customer_list: "xuất danh sách khách", generic_sql: "truy vấn tuỳ ý", shell: "lệnh hệ thống", network_write: "gửi dữ liệu ra ngoài" };

function condText(c: Record<string, unknown>): string {
  return Object.entries(c).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`).join(" · ") || "Không có điều kiện thêm";
}

export default function AgentsPage() {
  const { can } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ agent: "", run: "" });
  const list = useApi<ListData>("/agents");
  const agentId = url.agent || list.data?.agents[0]?.id || "";
  const detail = useApi<Detail>(agentId ? `/agents/${agentId}` : null);
  const [modal, setModal] = React.useState<"" | "propose" | "configure" | "stop" | "kill" | "approve" | "reject">("");
  useRealtime(["ai.run_updated"], () => { list.reload(); detail.reload(); });
  const reload = () => { list.reload(); detail.reload(); };
  const a = detail.data?.agent;
  const anyManage = can("agent.propose") || can("agent.approve") || can("agent.configure");

  const dry = useAction(async (key: string) => {
    const r = await api.post<RunView>(`/agents/${agentId}/dry-run`, {}, key);
    toast.push({ tone: r.data.status === "succeeded" ? "success" : "warning", title: `Chạy thử ${r.data.code}: ${runOutcome(r.data).label}`, detail: "Trên dữ liệu mô phỏng, không tác dụng thật" });
    reload();
    setUrl({ run: r.data.id });
  });
  const runReal = useAction(async (key: string) => {
    const r = await api.post<RunView>(`/agents/${agentId}/runs`, { run_key: newIdempotencyKey("run") }, key);
    toast.push({ tone: "success", title: `Đã xếp lịch ${r.data.code}`, detail: "Chạy bằng quyền của bạn; bản nháp chờ bạn xác nhận" });
    reload();
    setUrl({ run: r.data.id });
  });
  const evaluate = useAction(async (key: string) => {
    const r = await api.post<{ passed: number; cases_total: number; permission_errors: number }>(`/agents/${agentId}/evaluate`, {}, key);
    toast.push({ tone: r.data.permission_errors ? "danger" : "success", title: `Đánh giá: đạt ${r.data.passed}/${r.data.cases_total}`, detail: `Lỗi quyền ${r.data.permission_errors}` });
    reload();
  });
  const toggle = useAction(async (key: string, on: boolean, reason: string) => {
    await api.post(`/agents/${agentId}/${on ? "enable" : "disable"}`, { expected_version: a!.version, reason }, key);
    toast.push({ tone: "success", title: on ? "Đã bật agent" : "Đã tắt agent" });
    reload();
  });
  const decide = useAction(async (key: string, decision: "approved" | "rejected", reason: string) => {
    await api.post(`/agents/${agentId}/approve`, { expected_version: a!.version, decision, reason }, key);
    toast.push({ tone: "success", title: decision === "approved" ? "Đã duyệt nghiệp vụ" : "Đã từ chối đề xuất" });
    setModal("");
    reload();
  });
  const freeze = useAction(async (key: string, scope: "agent" | "tenant", reason: string) => {
    await api.post("/automation/freezes", { scope_type: scope, scope_id: scope === "agent" ? agentId : null, reason }, key);
    toast.push({ tone: "warning", title: scope === "agent" ? "Đã dừng agent" : "Đã dừng toàn bộ AI và tự động hoá", detail: "Lần chạy đang dở sẽ dừng ở bước kế tiếp" });
    setModal("");
    reload();
  });
  const unfreeze = useAction(async (key: string, id: string) => {
    await api.post(`/automation/freezes/${id}/unfreeze`, { reason: "Mở lại sau khi rà soát" }, key);
    toast.push({ tone: "success", title: "Đã mở lại tự động hoá" });
    reload();
  });

  const enableReason = a ? (a.enabled ? null : a.enable_blockers.length ? a.enable_blockers.join("; ") : null) : "Chọn agent";
  return (
    <div className="mx-auto max-w-[1440px]">
      <PageHeader
        code="M30"
        title="AI Agent và tự động hoá"
        subtitle="Trigger · Theo quyền và phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<FlaskConical className="h-4 w-4" />} loading={dry.pending} disabledReason={!anyManage ? "Cần quyền đề xuất, duyệt hoặc cấu hình agent" : !a ? "Chọn agent" : a.frozen.frozen ? `Đang dừng: ${a.frozen.reason}` : null} onClick={() => void dry.run()}>Chạy thử</Button>}
      />
      <ApiState state={list}>
        {(l) => (
          <>
            {l.tenant_frozen ? (
              <Notice tone="danger" title="Toàn bộ AI và tự động hoá đang dừng" className="mb-4">
                <span className="flex flex-wrap items-center gap-2">{l.tenant_frozen.reason}<Button size="sm" icon={<Unlock className="h-3.5 w-3.5" />} loading={unfreeze.pending} disabledReason={can("automation.stop") ? null : "Cần quyền Dừng/Mở tự động hoá"} onClick={() => void unfreeze.run(l.tenant_frozen!.id)}>Mở lại</Button></span>
              </Notice>
            ) : null}
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[260px_minmax(0,1fr)_360px]">
              <Card title="Danh sách agent" bodyClassName="p-0">
                {l.agents.length ? (
                  <ul className="divide-y divide-border">
                    {l.agents.map((x) => (
                      <li key={x.id}>
                        <button type="button" onClick={() => setUrl({ agent: x.id, run: null })} aria-current={x.id === agentId ? "true" : undefined} className={cn("flex min-h-14 w-full items-center gap-2 px-4 py-3 text-left hover:bg-subtle", x.id === agentId && "bg-primary-soft/70")}>
                          <Bot className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold text-navy">{x.name}</span>
                            <span className="text-xs text-muted">{x.agent_version} · {x.usage.runs_today} lượt hôm nay</span>
                          </span>
                          <StatusBadge tone={x.frozen.frozen ? "danger" : STATUS_TONE[x.status] ?? "neutral"}>{x.frozen.frozen ? "Đang dừng" : x.status_label}</StatusBadge>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyHint title="Chưa có agent" />}
              </Card>
              <div className="min-w-0 space-y-5">
                <ApiState state={detail}>
                  {(d) => (
                    <>
                      <Card title={`${d.agent.name} · ${d.agent.frozen.frozen ? "Đang dừng" : d.agent.status === "testing" ? "Chế độ thử nghiệm" : d.agent.status_label}`} subtitle={d.agent.description ?? undefined}>
                        <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-[1fr_auto_1fr_auto_1fr]">
                          <div className="rounded-lg border border-border bg-surface p-4"><p className="font-bold text-navy">{d.agent.trigger_label}</p><p className="mt-1 text-sm text-muted">{condText(d.agent.conditions)}</p></div>
                          <ChevronRight className="hidden h-5 w-5 self-center text-primary md:block" aria-hidden />
                          <div className="rounded-lg border border-border bg-surface p-4"><p className="font-bold text-navy">AI xử lý</p><p className="mt-1 text-sm text-muted">{d.agent.output_quality ?? "Đầu ra có nguồn"}</p></div>
                          <ChevronRight className="hidden h-5 w-5 self-center text-primary md:block" aria-hidden />
                          <div className="rounded-lg border border-border bg-surface p-4"><p className="font-bold text-navy">Người dùng xác nhận</p><p className="mt-1 text-sm text-muted">Bản nháp chỉ thực hiện sau khi người có quyền xác nhận</p></div>
                        </div>
                        <Notice tone="info" className="mt-4">Không có quyền {l.forbidden_tools.map((t) => FORBIDDEN_TEXT[t] ?? t).join(", ")}. Mọi lệnh gọi công cụ kiểm tra quyền phía máy chủ.</Notice>
                        <p className="mt-4 mb-2 text-sm font-bold text-navy">Các bước dự kiến (trên dữ liệu mô phỏng)</p>
                        <ol className="flex flex-wrap gap-2 text-sm">
                          {d.plan_preview.map((s, i) => <li key={`${s.key}-${i}`} className={cn("rounded-md border px-2.5 py-1", s.allowed ? "border-border bg-subtle text-navy" : "border-danger/30 bg-danger-soft text-danger")}>{i + 1}. {s.label}{s.allowed ? "" : " (công cụ chưa được phép)"}</li>)}
                        </ol>
                      </Card>
                      <Card title="Lịch sử chạy" subtitle="Mỗi lần chạy có audit, nguồn dữ liệu, công cụ, chi phí">
                        {d.runs.length ? (
                          <div className="overflow-x-auto">
                            <table className="w-full min-w-[560px] text-sm">
                              <caption className="sr-only">Lịch sử chạy của agent</caption>
                              <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2.5 font-semibold">Lần chạy</th><th className="px-3 py-2.5 font-semibold">Phiên bản</th><th className="px-3 py-2.5 font-semibold">Kết quả</th><th className="px-3 py-2.5 font-semibold">Hành động</th><th className="px-3 py-2.5 font-semibold">Lúc</th></tr></thead>
                              <tbody>
                                {d.runs.map((r) => {
                                  const o = runOutcome(r);
                                  return (
                                    <tr key={r.id} className="cursor-pointer border-t border-border hover:bg-primary-soft/40" onClick={() => setUrl({ run: r.id })}>
                                      <td className="px-3 py-3 font-semibold text-navy"><button type="button" className="hover:text-primary" onClick={(e) => { e.stopPropagation(); setUrl({ run: r.id }); }}>{r.code}</button>{r.is_dry_run ? <span className="ml-1.5 text-xs font-normal text-muted">mô phỏng</span> : null}</td>
                                      <td className="px-3 py-3">{r.agent_version}</td>
                                      <td className="px-3 py-3"><StatusBadge tone={o.tone}>{o.label}</StatusBadge></td>
                                      <td className="px-3 py-3 text-text">{o.action}</td>
                                      <td className="px-3 py-3 text-muted">{timeOf(r.created_at)} {dmy(r.created_at)}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        ) : <EmptyHint title="Chưa có lần chạy" description="Chạy thử trên dữ liệu mô phỏng trước khi bật." />}
                      </Card>
                      <Card title="Bộ đánh giá golden set" subtitle={`${l.golden_set_version}: phân loại, thiếu dữ liệu, từ chối liên hệ, prompt injection, quyền bị thu hồi, báo giá cũ`} actions={<Button size="sm" icon={<ShieldCheck className="h-4 w-4" />} loading={evaluate.pending} disabledReason={anyManage ? null : "Cần quyền quản lý agent"} onClick={() => void evaluate.run()}>Chạy đánh giá</Button>}>
                        {d.evaluations.length ? (
                          <div className="space-y-3">
                            <p className="text-sm">
                              <span className="font-semibold text-navy">{d.evaluations[0].agent_version}</span>: đạt <span className="font-bold tabular-nums">{d.evaluations[0].passed}/{d.evaluations[0].cases_total}</span> · lỗi quyền <span className={cn("font-bold", d.evaluations[0].permission_errors ? "text-danger" : "text-success")}>{d.evaluations[0].permission_errors}</span> · lỗi nội dung {d.evaluations[0].content_errors} · {d.evaluations[0].run_by?.display_name ?? ""} {timeOf(d.evaluations[0].run_at)} {dmy(d.evaluations[0].run_at)}
                            </p>
                            {!d.agent.eval_ok.ok && d.agent.eval_ok.reason ? <Notice tone="warning">{d.agent.eval_ok.reason}</Notice> : null}
                            {d.evaluations[0].details?.length ? <EvalBreakdown details={d.evaluations[0].details} /> : null}
                          </div>
                        ) : <EmptyHint title="Chưa chạy đánh giá" description="Phải chạy bộ 50 tình huống (lỗi quyền bằng 0) trước khi bật." />}
                      </Card>
                    </>
                  )}
                </ApiState>
              </div>
              <div className="space-y-5">
                {a ? (
                  <Card title="Kiểm soát vận hành">
                    <KeyValue items={[
                      { label: "Trạng thái", value: a.frozen.frozen ? "Đang dừng" : a.status_label },
                      { label: "Quota", value: a.limits.daily_quota ? `${a.limits.daily_quota} lượt / ngày` : "Không giới hạn" },
                      { label: "Đã dùng hôm nay", value: `${a.usage.runs_today} lượt` },
                      { label: "Ngân sách tháng", value: a.limits.monthly_budget_vnd ? `${money(a.usage.cost_month)} / ${money(a.limits.monthly_budget_vnd)}` : "Theo hạn mức doanh nghiệp" },
                      { label: "Retry", value: `Tối đa ${a.limits.max_retries} lần` },
                      { label: "Timeout", value: `${a.limits.timeout_seconds} giây mỗi bước` },
                      { label: "Phiên bản", value: a.agent_version },
                      { label: "Chủ quy trình", value: a.owner?.display_name ?? "Chưa có" },
                      { label: "Công cụ", value: a.tools.map((t) => t.key).join(", ") || "Chưa cấp" },
                      { label: "Dữ liệu được phép", value: a.allowed_data.join(", ") }
                    ]} />
                    <div className="mt-4 space-y-1 text-xs text-muted">
                      <p>Đề xuất: {a.workflow.proposed_by?.display_name ?? "Chưa rõ"}</p>
                      <p>Duyệt nghiệp vụ: {a.workflow.approved_by ? `${a.workflow.approved_by.display_name} · ${dmy(a.workflow.approved_at)}` : "Chưa duyệt"}</p>
                      <p>Cấu hình kỹ thuật: {a.workflow.configured_by ? `${a.workflow.configured_by.display_name} · ${dmy(a.workflow.configured_at)}` : "Chưa cấu hình"}</p>
                    </div>
                    {a.workflow.pending_change ? (
                      <Notice tone="warning" title="Có thay đổi chờ duyệt" className="mt-3">
                        {a.workflow.pending_change.proposed_by?.display_name}: {a.workflow.pending_change.reason}
                        <span className="mt-2 flex flex-wrap gap-2">
                          <Button size="sm" variant="primary" disabledReason={can("agent.approve") ? null : "Cần quyền duyệt nghiệp vụ"} onClick={() => setModal("approve")}>Duyệt</Button>
                          <Button size="sm" disabledReason={can("agent.approve") ? null : "Cần quyền duyệt nghiệp vụ"} onClick={() => setModal("reject")}>Từ chối</Button>
                        </span>
                      </Notice>
                    ) : !a.workflow.approved_by ? (
                      <div className="mt-3"><Button size="sm" variant="primary" disabledReason={can("agent.approve") ? null : "Cần quyền duyệt nghiệp vụ"} onClick={() => setModal("approve")}>Duyệt nghiệp vụ</Button></div>
                    ) : null}
                    <div className="mt-4 flex flex-wrap gap-2">
                      {a.enabled ? (
                        <Button icon={<Pause className="h-4 w-4" />} loading={toggle.pending} disabledReason={can("agent.approve") || can("agent.configure") || can("automation.stop") ? null : "Cần quyền quản lý agent"} onClick={() => void toggle.run(false, "Tắt từ màn quản lý agent")}>Tắt</Button>
                      ) : (
                        <Button icon={<Power className="h-4 w-4" />} loading={toggle.pending} disabledReason={!(can("agent.approve") || can("agent.configure")) ? "Cần quyền duyệt hoặc cấu hình agent" : enableReason} onClick={() => void toggle.run(true, "Bật sau khi đánh giá đạt")}>Bật</Button>
                      )}
                      <Button icon={<Play className="h-4 w-4" />} loading={runReal.pending} disabledReason={!can("ai.use") ? "Cần quyền dùng AI" : !a.enabled ? "Agent chưa bật; chỉ chạy thử" : a.key === "assistant" ? "Trợ lý AI chạy qua màn hỏi đáp" : a.frozen.frozen ? "Đang dừng" : null} onClick={() => void runReal.run()}>Chạy thật</Button>
                      <Button icon={<Send className="h-4 w-4" />} disabledReason={can("agent.propose") ? null : "Cần quyền đề xuất agent"} onClick={() => setModal("propose")}>Đề xuất thay đổi</Button>
                      <Button icon={<Settings2 className="h-4 w-4" />} disabledReason={!can("agent.configure") ? "Cần quyền cấu hình kỹ thuật" : !a.workflow.approved_by ? "Chưa duyệt nghiệp vụ" : null} onClick={() => setModal("configure")}>Cấu hình kỹ thuật</Button>
                    </div>
                    <div className="mt-5 border-t border-border pt-4">
                      {a.frozen.frozen && a.frozen.freeze_id ? (
                        <Button icon={<Unlock className="h-4 w-4" />} loading={unfreeze.pending} disabledReason={can("automation.stop") ? null : "Cần quyền Dừng/Mở tự động hoá"} onClick={() => void unfreeze.run(a.frozen.freeze_id!)}>Mở lại agent</Button>
                      ) : (
                        <Button variant="danger" icon={<Ban className="h-4 w-4" />} disabledReason={can("automation.stop") ? null : "Cần quyền Dừng tự động hoá"} onClick={() => setModal("stop")}>Dừng Agent</Button>
                      )}
                    </div>
                    <Notice tone="info" className="mt-4">Mỗi run có audit và nguồn dữ liệu. Chạy thật dùng quyền của người kích hoạt tại lúc chạy.</Notice>
                  </Card>
                ) : null}
                <Card title="Dừng toàn bộ" subtitle="Kill switch cho AI và tự động hoá của doanh nghiệp">
                  <Button variant="danger" className="w-full" icon={<Ban className="h-4 w-4" />} disabledReason={!can("automation.stop") ? "Cần quyền Dừng tự động hoá" : l.tenant_frozen ? "Đang dừng toàn bộ" : null} onClick={() => setModal("kill")}>Dừng toàn bộ AI</Button>
                  {l.freezes.length ? (
                    <ul className="mt-3 space-y-2 text-sm">
                      {l.freezes.slice(0, 6).map((f) => (
                        <li key={f.id} className="rounded-md bg-subtle px-3 py-2">
                          <span className="flex items-center justify-between gap-2"><StatusPill status={f.active ? "blocked" : "done"} label={f.active ? "Đang dừng" : "Đã mở lại"} /><span className="text-xs text-muted">{timeOf(f.frozen_at)} {dmy(f.frozen_at)}</span></span>
                          <span className="mt-1 block text-text">{f.scope_type === "tenant" ? "Toàn bộ" : l.agents.find((x) => x.id === f.scope_id)?.name ?? "Agent"}: {f.reason}</span>
                          {f.active ? <Button size="sm" variant="link" loading={unfreeze.pending} disabledReason={can("automation.stop") ? null : "Cần quyền"} onClick={() => void unfreeze.run(f.id)}>Mở lại</Button> : f.unfreeze_reason ? <span className="block text-xs text-muted">Mở lại: {f.unfreeze_reason}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </Card>
              </div>
            </div>
            <MetaBar meta={list.meta} onRefresh={reload} />
          </>
        )}
      </ApiState>
      {url.run ? <RunDrawer runId={url.run} onClose={() => setUrl({ run: null })} onChanged={reload} /> : null}
      {modal === "propose" && a ? <ProposeModal agent={a} onClose={() => setModal("")} onDone={() => { setModal(""); toast.push({ tone: "success", title: "Đã gửi đề xuất", detail: "Chờ Giám đốc kinh doanh duyệt nghiệp vụ" }); reload(); }} /> : null}
      {modal === "configure" && a && list.data ? <ConfigureModal agent={a} tools={list.data.tools} forbidden={list.data.forbidden_tools} onClose={() => setModal("")} onDone={(r) => { setModal(""); toast.push({ tone: r.requires_evaluation ? "warning" : "success", title: "Đã lưu cấu hình kỹ thuật", detail: r.requires_evaluation ? "Cần chạy lại đánh giá trước khi bật" : undefined }); reload(); }} /> : null}
      <ConfirmDialog open={modal === "approve" || modal === "reject"} onClose={() => setModal("")} title={modal === "reject" ? "Từ chối đề xuất" : "Duyệt nghiệp vụ"} confirmLabel={modal === "reject" ? "Từ chối" : "Duyệt"} tone={modal === "reject" ? "danger" : "primary"} requireReason loading={decide.pending} onConfirm={(reason) => void decide.run(modal === "reject" ? "rejected" : "approved", reason)} description="Người đề xuất không tự duyệt. Đổi trigger hoặc dữ liệu được phép sẽ chuyển agent về thử nghiệm." />
      <ConfirmDialog open={modal === "stop"} onClose={() => setModal("")} title="Dừng agent" confirmLabel="Dừng Agent" tone="danger" requireReason loading={freeze.pending} onConfirm={(reason) => void freeze.run("agent", reason)} description="Chặn lần chạy mới; lần chạy đang dở dừng trước bước kế tiếp, bước đã chạy được ghi nhận." />
      <ConfirmDialog open={modal === "kill"} onClose={() => setModal("")} title="Dừng toàn bộ AI và tự động hoá" confirmLabel="Dừng toàn bộ" tone="danger" requireReason requireText="DỪNG" loading={freeze.pending} onConfirm={(reason) => void freeze.run("tenant", reason)} description="Trợ lý AI và mọi agent ngừng chạy cho tới khi người có quyền mở lại." />
    </div>
  );
}

