"use client";
/**
 * M30 Quản lý AI và tự động hoá: tác tử (bật/tắt, mức hành động, công cụ, quyền truy cập, hạn mức), nhiệm vụ đang chạy (tiến độ, Dừng),
 * quy tắc tự động (bật/tắt, phạm vi; giao việc cho người khác chỉ tạo bản nháp), lịch sử hoạt động (tác nhân, người uỷ quyền, phạm vi,
 * đầu vào đã giảm, kết quả, thời gian, chi phí; Dừng/Thử lại), chi phí và hạn mức. Nút Dừng toàn bộ tự động hoá có lý do.
 */
import * as React from "react";
import { ArrowRight, Ban, Bot, CirclePause, Coins, History, Pencil, Play, Plus, RotateCcw, ShieldCheck, Square, Wallet, Workflow } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, DataTable, Field, Input, KeyValue, Modal, Notice, ProgressBar, Select, StatusBadge, Tabs, Textarea, Toggle, cn, type Column } from "@taki/design-system";
import { ROLES } from "@taki/contracts";
import { useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, PersonLabel, type MemberLite } from "@/components/common";
import { AgentIcon, durationText, g7Api, pctOf, signedPct, useMutate, vnd } from "@/components/g7-shared";

interface Tool { key: string; label: string; write: boolean; always_confirm: boolean }
interface Grant { principal: string; id: string | null; rights: string[]; label?: string; rights_label?: string }
interface Agent {
  id: string; key: string; name: string; description: string; enabled: boolean; action_level: string; action_level_label: string; tools: Tool[];
  access: { audience: string; departments: string[]; grants: Grant[] }; owner: MemberLite | null; monthly_budget_vnd: number | null; budget_used_pct: number | null; schedule: string | null;
  month: { cost_vnd: number; runs: number; prev_runs: number; prev_cost_vnd: number; change_pct: number | null };
  running: { id: string; title: string; progress: number; started_at: string | null; status: string; note: string | null }[];
  status: "disabled" | "frozen" | "running" | "idle"; frozen: { id: string; scope_type: string; reason: string } | null; run_supported: boolean; version: number;
}
interface Freeze { id: string; scope_type: string; scope_id: string | null; scope_label: string; reason: string; frozen_by: MemberLite | null; frozen_at: string }
interface AgentsResp { items: Agent[]; counts: { agents: number; rules: number; running: number }; freezes: Freeze[]; tenant_frozen: boolean; tool_catalog: Tool[]; forbidden_tools: string[]; can: { manage: boolean; automation: boolean; stop: boolean } }
interface Rule { id: string; name: string; description: string | null; trigger: string; trigger_label: string; action: string; action_label: string; scope: string; scope_label: string; config: Record<string, any>; owner: MemberLite | null; agent: { id: string; name: string } | null; enabled: boolean; engine_supported: boolean; engine_note: string | null; frozen: string | null; drafts_only: boolean; last_run_at: string | null; run_count: number; can_edit: boolean; version: number }
interface Run { id: string; agent: { id: string; name: string; key: string } | null; rule: { id: string; name: string } | null; kind: string; title: string | null; actor: string; delegated_by: MemberLite | null; scope: Record<string, any>; input_redacted: Record<string, any> | null; result_summary: string[]; output_status: string | null; status: string; status_label: string; progress: number; error: string | null; started_at: string | null; finished_at: string | null; duration_ms: number | null; cost_vnd: number; tokens: number; retryable: boolean; stoppable: boolean; created_at: string }
interface Budget { month: string; limit_vnd: number | null; spent_vnd: number; used_pct: number | null; remaining_vnd: number | null; exceeded: boolean; runs: number; prev_month: string; prev_runs: number; prev_spent_vnd: number; runs_change_pct: number | null; by_agent: { agent_id: string | null; name: string; cost_vnd: number; runs: number; budget_vnd: number | null; used_pct: number | null }[]; version: number }

type TabKey = "agents" | "rules" | "runs" | "budget";

const STATUS_BADGE: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" | "info" | "pending" }> = {
  running: { label: "Đang chạy", tone: "success" }, idle: { label: "Sẵn sàng", tone: "info" }, disabled: { label: "Đang tắt", tone: "neutral" }, frozen: { label: "Đã dừng", tone: "danger" }
};
const RUN_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "pending"> = { succeeded: "success", running: "pending", queued: "pending", failed: "danger", cancelled: "neutral", stopped_budget: "warning" };

export function AutomationScreen() {
  const [url, setUrl] = useUrlState({ tab: "agents", agent: "" });
  const tab = (["agents", "rules", "runs", "budget"].includes(url.tab) ? url.tab : "agents") as TabKey;
  const agents = useApi<AgentsResp>("/automation/agents");
  const { run, busy, dialog } = useMutate();
  const [freezeOpen, setFreezeOpen] = React.useState(false);
  const [unfreeze, setUnfreeze] = React.useState<Freeze | null>(null);
  useRealtime(["ai.run_updated", "resync"], () => agents.reload());

  const tenantFreeze = agents.data?.freezes.find((f) => f.scope_type === "tenant") ?? null;
  const can = agents.data?.can;

  return (
    <div className="mx-auto max-w-[1440px]">
      {dialog}
      <PageHeader
        title="AI và tự động hoá"
        subtitle="Quản lý tác tử AI, quy tắc tự động hoá và theo dõi hoạt động"
        actions={tenantFreeze ? (
          <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={() => setUnfreeze(tenantFreeze)} disabledReason={can?.stop ? null : "Cần quyền dừng tự động hoá"}>Mở lại tự động hoá</Button>
        ) : (
          <Button variant="danger" icon={<CirclePause className="h-4 w-4" />} onClick={() => setFreezeOpen(true)} disabledReason={can?.stop ? null : "Cần quyền dừng tự động hoá"}>Dừng toàn bộ tự động hoá</Button>
        )}
      />
      {agents.data?.freezes.length ? (
        <div className="mb-4 space-y-2">
          {agents.data.freezes.map((f) => (
            <Notice key={f.id} tone="danger" title={`Đang dừng: ${f.scope_label}`}>
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span>Lý do: {f.reason} · {f.frozen_by?.display_name ?? "Quản trị"} lúc {timeOf(f.frozen_at)} {dmy(f.frozen_at)}. Lần chạy mới bị chặn; kết quả đã ghi được giữ nguyên.</span>
                {f.scope_type !== "tenant" ? <Button size="sm" onClick={() => setUnfreeze(f)} disabledReason={can?.stop ? null : "Cần quyền dừng tự động hoá"}>Mở lại</Button> : null}
              </span>
            </Notice>
          ))}
        </div>
      ) : null}
      <Tabs<TabKey>
        className="mb-5"
        value={tab}
        onChange={(v) => setUrl({ tab: v })}
        tabs={[
          { key: "agents", label: <span className="inline-flex items-center gap-1.5"><Bot className="h-4 w-4" aria-hidden />Tác tử AI ({agents.data?.counts.agents ?? "…"})</span> },
          { key: "rules", label: <span className="inline-flex items-center gap-1.5"><Workflow className="h-4 w-4" aria-hidden />Quy tắc tự động ({agents.data?.counts.rules ?? "…"})</span> },
          { key: "runs", label: <span className="inline-flex items-center gap-1.5"><History className="h-4 w-4" aria-hidden />Lịch sử hoạt động</span> },
          { key: "budget", label: <span className="inline-flex items-center gap-1.5"><Wallet className="h-4 w-4" aria-hidden />Chi phí & hạn mức</span> }
        ]}
      />
      <ApiState state={agents}>
        {(d) => (
          <>
            {tab === "agents" ? <AgentsTab data={d} selectedId={url.agent || d.items[0]?.id} onSelect={(id) => setUrl({ agent: id })} onChanged={agents.reload} onTab={(t) => setUrl({ tab: t })} /> : null}
            {tab === "rules" ? <RulesTab onChanged={agents.reload} /> : null}
            {tab === "runs" ? <RunsTab agents={d.items} can={d.can} /> : null}
            {tab === "budget" ? <BudgetTab canManage={d.can.manage} /> : null}
          </>
        )}
      </ApiState>
      <ConfirmDialog
        open={freezeOpen}
        onClose={() => setFreezeOpen(false)}
        title="Dừng toàn bộ tự động hoá và AI"
        description="Mọi tác tử và quy tắc ngừng nhận lần chạy mới; nhiệm vụ đang chạy được dừng. Kết quả đã ghi không bị xoá và không bị lặp lại khi mở lại."
        confirmLabel="Dừng toàn bộ"
        tone="danger"
        requireReason
        loading={busy === "freeze"}
        onConfirm={async (reason) => {
          const r = await run("freeze", (key) => g7Api("POST", "/automation/freeze", { scope: "tenant", reason }, key), { success: "Đã dừng toàn bộ tự động hoá" });
          if (r) { setFreezeOpen(false); agents.reload(); }
        }}
      />
      <ConfirmDialog
        open={Boolean(unfreeze)}
        onClose={() => setUnfreeze(null)}
        title={`Mở lại: ${unfreeze?.scope_label ?? ""}`}
        description="Tác tử và quy tắc đang bật sẽ chạy lại từ lần kích hoạt tiếp theo. Nhiệm vụ đã dừng không tự chạy lại."
        confirmLabel="Mở lại"
        requireReason
        loading={busy === "unfreeze"}
        onConfirm={async (reason) => {
          const r = await run("unfreeze", (key) => g7Api("POST", "/automation/unfreeze", { freeze_id: unfreeze!.id, reason }, key), { success: "Đã mở lại tự động hoá" });
          if (r) { setUnfreeze(null); agents.reload(); }
        }}
      />
    </div>
  );
}

// ============================================================== Tác tử

function AgentsTab({ data, selectedId, onSelect, onChanged, onTab }: { data: AgentsResp; selectedId: string | undefined; onSelect: (id: string) => void; onChanged: () => void; onTab: (t: TabKey) => void }) {
  const { run, busy, dialog } = useMutate();
  const detail = useApi<Agent & { recent_runs: Run[]; rules: Rule[] }>(selectedId ? `/automation/agents/${selectedId}` : null);
  const rules = useApi<Rule[]>("/automation/rules");
  const [mobileDetail, setMobileDetail] = React.useState(false);
  const reloadAll = () => { onChanged(); detail.reload(); rules.reload(); };
  const toggle = async (a: Agent) => {
    await run(`toggle:${a.id}`, (key) => g7Api("PATCH", `/automation/agents/${a.id}`, { enabled: !a.enabled, expected_version: a.version }, key), { success: a.enabled ? `Đã tắt ${a.name}` : `Đã bật ${a.name}`, onConflict: reloadAll });
    reloadAll();
  };
  const featured = (rules.data ?? []).filter((r) => r.enabled).slice(0, 3);
  return (
    <div className="space-y-5">
      {dialog}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[380px_minmax(0,1fr)]">
        <Card
          title="Tác tử AI của công ty"
          className={cn(mobileDetail && "hidden lg:block")}
          bodyClassName="p-2"
          actions={<Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason="Tạo tác tử mới cần đánh giá công cụ, quyền và chi phí; bản hiện tại cấu hình các tác tử có sẵn">Tạo tác tử</Button>}
        >
          <ul className="space-y-1">
            {data.items.map((a) => {
              const st = STATUS_BADGE[a.status];
              return (
                <li key={a.id}>
                  <div className={cn("flex items-center gap-3 rounded-lg px-3 py-3", a.id === selectedId ? "bg-primary-soft" : "hover:bg-subtle")}>
                    <button type="button" onClick={() => { onSelect(a.id); setMobileDetail(true); }} className="flex min-w-0 flex-1 items-start gap-3 text-left" aria-current={a.id === selectedId ? "true" : undefined}>
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><AgentIcon k={a.key} /></span>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-navy">{a.name}{a.status === "running" || a.status === "frozen" ? <StatusBadge tone={st.tone}>{st.label}</StatusBadge> : null}</span>
                        <span className="line-clamp-2 text-xs text-muted">{a.description}</span>
                      </span>
                    </button>
                    <Toggle checked={a.enabled} onChange={() => toggle(a)} label={`${a.enabled ? "Tắt" : "Bật"} ${a.name}`} disabled={!data.can.manage || busy === `toggle:${a.id}`} disabledReason="Cần quyền quản lý AI" />
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
        <div className={cn("min-w-0", !mobileDetail && "hidden lg:block")}>
          <Button variant="ghost" className="mb-2 lg:hidden" onClick={() => setMobileDetail(false)} icon={<ArrowRight className="h-4 w-4 rotate-180" />}>Danh sách tác tử</Button>
          <ApiState state={detail}>{(a) => <AgentDetail a={a} catalog={data.tool_catalog} can={data.can} onChanged={reloadAll} />}</ApiState>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card title="Quy tắc tự động nổi bật" actions={<Button size="sm" variant="link" onClick={() => onTab("rules")}>Xem tất cả ({data.counts.rules}) <ArrowRight className="h-4 w-4" aria-hidden /></Button>} bodyClassName="p-0">
          {featured.length ? (
            <ul className="divide-y divide-border">
              {featured.map((r) => <RuleRow key={r.id} r={r} onChanged={() => { rules.reload(); onChanged(); }} compact />)}
            </ul>
          ) : <EmptyHint title="Chưa bật quy tắc nào" description="Bật quy tắc ở tab Quy tắc tự động." />}
        </Card>
        {detail.data ? <AccessCard a={detail.data} canManage={data.can.manage} onChanged={reloadAll} /> : <Card title="Quyền truy cập"><p className="text-sm text-muted">Chọn một tác tử để xem quyền truy cập.</p></Card>}
      </div>
    </div>
  );
}

function AgentDetail({ a, catalog, can, onChanged }: { a: Agent & { recent_runs: Run[]; rules: Rule[] }; catalog: Tool[]; can: AgentsResp["can"]; onChanged: () => void }) {
  const [inner, setInner] = React.useState<"overview" | "activity" | "tools">("overview");
  const { run, busy, dialog } = useMutate();
  const [stopRun, setStopRun] = React.useState<{ id: string; title: string } | null>(null);
  const [edit, setEdit] = React.useState(false);
  const st = STATUS_BADGE[a.status];
  return (
    <Card bodyClassName="p-0">
      {dialog}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary"><AgentIcon k={a.key} className="h-6 w-6" /></span>
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-navy">{a.name}</h2>
            <p className="text-sm text-muted">{a.description}</p>
            <p className="mt-1 text-xs text-muted">Mức hành động: <span className="font-semibold text-navy">{a.action_level_label}</span>{a.schedule ? ` · Lịch: ${a.schedule}` : ""}{a.owner ? ` · Phụ trách: ${a.owner.display_name}` : ""}</p>
          </div>
        </div>
        <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
      </div>
      <Tabs className="px-5" value={inner} onChange={setInner} tabs={[{ key: "overview", label: "Tổng quan" }, { key: "activity", label: "Hoạt động" }, { key: "tools", label: "Quyền công cụ" }]} />
      <div className="space-y-5 p-5">
        {inner === "overview" ? (
          <>
            <section>
              <h3 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><Play className="h-4 w-4 text-primary" aria-hidden />Nhiệm vụ đang chạy</h3>
              {a.running.length ? (
                <ul className="space-y-3">
                  {a.running.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-4 rounded-lg border border-border p-4">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-navy">{r.title}</p>
                        {r.note ? <p className="text-xs text-muted">{r.note}</p> : null}
                        <div className="mt-2 flex items-center gap-3"><ProgressBar value={r.progress} max={100} label={`Tiến độ ${r.title}`} /><span className="shrink-0 text-xs font-semibold text-navy">Đã chạy {r.progress}%</span></div>
                      </div>
                      <Button variant="danger" size="sm" icon={<Square className="h-3.5 w-3.5" />} onClick={() => setStopRun({ id: r.id, title: r.title })} disabledReason={can.stop ? null : "Cần quyền dừng tự động hoá"}>Dừng</Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border-strong p-4 text-sm text-muted">
                  Không có nhiệm vụ đang chạy.
                  {a.run_supported ? (
                    <Button size="sm" variant="primary" icon={<Play className="h-4 w-4" />} loading={busy === "runnow"} disabledReason={!a.enabled ? "Tác tử đang tắt" : a.frozen ? "Tự động hoá đang dừng" : !(can.manage || can.automation) ? "Cần quyền quản lý tự động hoá" : null} onClick={async () => {
                      const r = await run("runnow", (key) => g7Api("POST", `/automation/agents/${a.id}/run`, {}, key), { success: "Đã tổng hợp báo cáo tuần" });
                      if (r) onChanged();
                    }}>Chạy ngay</Button>
                  ) : null}
                </div>
              )}
            </section>
            <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-border p-4">
                <p className="text-xs text-muted">Chi phí tháng này</p>
                <p className="mt-1 text-xl font-extrabold tabular-nums text-navy">{vnd(a.month.cost_vnd)}</p>
                <p className="text-xs text-muted">Tháng trước {vnd(a.month.prev_cost_vnd)}</p>
              </div>
              <div className="rounded-lg border border-border p-4">
                <p className="text-xs text-muted">Hạn mức tháng</p>
                <p className="mt-1 flex items-baseline gap-2 text-xl font-extrabold tabular-nums text-navy">{a.monthly_budget_vnd === null ? "Chưa đặt" : vnd(a.monthly_budget_vnd)}{a.budget_used_pct !== null ? <span className="text-sm font-semibold text-muted">{pctOf(a.budget_used_pct)}</span> : null}</p>
                {a.budget_used_pct !== null ? <div className="mt-2"><ProgressBar value={a.budget_used_pct} tone={a.budget_used_pct >= 0.9 ? "danger" : a.budget_used_pct >= 0.7 ? "warning" : "info"} label="Đã dùng hạn mức" /></div> : null}
              </div>
              <div className="rounded-lg border border-border p-4">
                <p className="text-xs text-muted">Lượt chạy</p>
                <p className="mt-1 text-xl font-extrabold tabular-nums text-navy">{a.month.runs.toLocaleString("vi-VN")}</p>
                <p className={cn("text-xs", (a.month.change_pct ?? 0) > 0 ? "text-success" : "text-muted")}>{signedPct(a.month.change_pct)}{a.month.change_pct !== null ? " so với tháng trước" : ""}</p>
              </div>
            </section>
            {a.rules.length ? (
              <section>
                <h3 className="mb-2 text-sm font-bold text-navy">Quy tắc dùng tác tử này</h3>
                <ul className="divide-y divide-border rounded-lg border border-border">{a.rules.map((r) => <RuleRow key={r.id} r={r} onChanged={onChanged} compact />)}</ul>
              </section>
            ) : null}
          </>
        ) : null}
        {inner === "activity" ? (
          a.recent_runs.length ? (
            <ul className="divide-y divide-border">
              {a.recent_runs.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-navy">{r.title ?? r.kind}</p>
                    <p className="text-xs text-muted">{r.delegated_by?.display_name ?? r.actor} · {dmy(r.created_at)} {timeOf(r.created_at)} · {durationText(r.duration_ms)}</p>
                    {r.result_summary.length ? <p className="line-clamp-1 text-xs text-muted">{r.result_summary[0]}</p> : null}
                  </div>
                  <span className="flex items-center gap-3"><span className="tabular-nums text-muted">{vnd(r.cost_vnd)}</span><StatusBadge tone={RUN_TONE[r.status] ?? "neutral"}>{r.status_label}</StatusBadge></span>
                </li>
              ))}
            </ul>
          ) : <EmptyHint title="Chưa có lần chạy" />
        ) : null}
        {inner === "tools" ? (
          <>
            <KeyValue items={[{ label: "Mức hành động", value: a.action_level_label }, { label: "Hạn mức tháng", value: a.monthly_budget_vnd === null ? "Chưa đặt" : vnd(a.monthly_budget_vnd) }]} />
            <ul className="space-y-2">
              {a.tools.map((t) => (
                <li key={t.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                  <span className="text-text">{t.label}</span>
                  <span className="flex gap-1.5">{t.write ? <StatusBadge tone="info">Ghi</StatusBadge> : <StatusBadge tone="neutral">Đọc</StatusBadge>}{t.always_confirm ? <StatusBadge tone="warning">Luôn cần xác nhận</StatusBadge> : null}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted">Đăng bài, gửi thay người dùng, giao việc cho người khác, xuất dữ liệu và sửa quyền luôn cần người dùng xác nhận. Cấp vai trò, đọc chat riêng không phải thành viên, xoá lịch sử không bao giờ được cấp.</p>
            <Button icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)} disabledReason={can.manage ? null : "Cần quyền quản lý AI"}>Chỉnh sửa quyền công cụ</Button>
          </>
        ) : null}
      </div>
      <ConfirmDialog
        open={Boolean(stopRun)}
        onClose={() => setStopRun(null)}
        title={`Dừng "${stopRun?.title ?? ""}"`}
        description="Bước đã hoàn tất được giữ nguyên, không lặp lại hay hoàn tác. Có thể thử lại sau."
        confirmLabel="Dừng nhiệm vụ"
        tone="danger"
        loading={busy === "stop"}
        onConfirm={async (reason) => {
          const r = await run("stop", (key) => g7Api("POST", `/automation/runs/${stopRun!.id}/stop`, { reason: reason || undefined }, key), { success: "Đã dừng nhiệm vụ" });
          if (r) { setStopRun(null); onChanged(); }
        }}
      />
      {edit ? <ToolsDialog a={a} catalog={catalog} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onChanged(); }} /> : null}
    </Card>
  );
}

function ToolsDialog({ a, catalog, onClose, onSaved }: { a: Agent; catalog: Tool[]; onClose: () => void; onSaved: () => void }) {
  const [level, setLevel] = React.useState(a.action_level);
  const [tools, setTools] = React.useState<string[]>(a.tools.map((t) => t.key));
  const [budget, setBudget] = React.useState(a.monthly_budget_vnd === null ? "" : String(a.monthly_budget_vnd));
  const [reason, setReason] = React.useState("");
  const { run, busy, dialog } = useMutate();
  const writeOnRead = level === "read" && tools.some((k) => catalog.find((t) => t.key === k)?.write);
  const save = async () => {
    const r = await run("save", (key) => g7Api("PATCH", `/automation/agents/${a.id}`, { action_level: level, tools, monthly_budget_vnd: budget.trim() === "" ? null : Number(budget), reason: reason.trim() || undefined, expected_version: a.version }, key), { success: "Đã lưu cấu hình tác tử", onConflict: onSaved });
    if (r) onSaved();
  };
  return (
    <Modal open onClose={onClose} title={`Quyền công cụ: ${a.name}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy === "save"} disabledReason={writeOnRead ? "Mức Chỉ đọc không dùng công cụ ghi" : Number.isNaN(Number(budget)) ? "Hạn mức không hợp lệ" : null} onClick={save}>Lưu</Button></>}>
      {dialog}
      <div className="space-y-4">
        <Field label="Mức hành động" htmlFor="tl-level">
          <Select id="tl-level" value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="read">Chỉ đọc và đề xuất</option>
            <option value="draft">Soạn bản nháp</option>
            <option value="execute_after_confirm">Thực thi sau xác nhận</option>
          </Select>
        </Field>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-navy">Công cụ được cấp</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {catalog.map((t) => (
              <Checkbox key={t.key} label={t.label} description={[t.write ? "Ghi dữ liệu" : "Chỉ đọc", t.always_confirm ? "luôn cần xác nhận" : null].filter(Boolean).join(", ")} checked={tools.includes(t.key)} onChange={(v) => setTools((x) => (v ? [...x, t.key] : x.filter((k) => k !== t.key)))} />
            ))}
          </div>
        </fieldset>
        {writeOnRead ? <Notice tone="warning">Mức Chỉ đọc và đề xuất không dùng công cụ ghi. Đổi mức hành động hoặc bỏ công cụ ghi.</Notice> : null}
        <Field label="Hạn mức tháng của tác tử (đ)" htmlFor="tl-budget" hint="Để trống nếu chỉ áp hạn mức chung của doanh nghiệp">
          <Input id="tl-budget" inputMode="numeric" value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^\d]/g, ""))} />
        </Field>
        <Field label="Lý do thay đổi" htmlFor="tl-reason"><Textarea id="tl-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

const RIGHTS: { key: string; label: string }[] = [{ key: "use", label: "Sử dụng" }, { key: "view_results", label: "Xem kết quả" }, { key: "configure", label: "Cấu hình" }, { key: "edit", label: "Chỉnh sửa" }, { key: "stop", label: "Dừng tác tử" }];

function AccessCard({ a, canManage, onChanged }: { a: Agent; canManage: boolean; onChanged: () => void }) {
  const [edit, setEdit] = React.useState(false);
  return (
    <Card title="Quyền truy cập" actions={<Button size="sm" variant="link" icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)} disabledReason={canManage ? null : "Cần quyền quản lý AI"}>Chỉnh sửa</Button>}>
      <ul className="space-y-3">
        {a.access.grants.map((g, i) => (
          <li key={i} className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-subtle text-navy">{g.principal === "role" ? <ShieldCheck className="h-4 w-4" aria-hidden /> : <Bot className="h-4 w-4" aria-hidden />}</span>
            <span><span className="block text-sm font-semibold text-navy">{g.label ?? g.id}</span><span className="text-xs text-muted">{g.rights_label}</span></span>
          </li>
        ))}
        {!a.access.grants.length ? <li className="text-sm text-muted">Chưa cấp quyền cho ai.</li> : null}
      </ul>
      {edit ? <AccessDialog a={a} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onChanged(); }} /> : null}
    </Card>
  );
}

function AccessDialog({ a, onClose, onSaved }: { a: Agent; onClose: () => void; onSaved: () => void }) {
  const ref = useApi<{ departments: { id: string; name: string }[] }>("/reference");
  const [grants, setGrants] = React.useState<Grant[]>(a.access.grants.map((g) => ({ principal: g.principal, id: g.id, rights: g.rights })));
  const [reason, setReason] = React.useState("");
  const { run, busy, dialog } = useMutate();
  const set = (i: number, patch: Partial<Grant>) => setGrants((x) => x.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const invalid = grants.some((g) => !g.rights.length || (g.principal !== "company" && !g.id)) ? "Mỗi dòng cần đối tượng và ít nhất một quyền" : null;
  const save = async () => {
    const depIds = grants.filter((g) => g.principal === "department").map((g) => g.id!) ;
    const access = { audience: grants.some((g) => g.principal === "company") ? "company" : depIds.length ? "department" : "members", departments: depIds, grants };
    const r = await run("save", (key) => g7Api("PATCH", `/automation/agents/${a.id}`, { access, reason: reason.trim() || undefined, expected_version: a.version }, key), { success: "Đã lưu quyền truy cập", onConflict: onSaved });
    if (r) onSaved();
  };
  return (
    <Modal open onClose={onClose} title={`Quyền truy cập: ${a.name}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy === "save"} disabledReason={invalid} onClick={save}>Lưu</Button></>}>
      {dialog}
      <div className="space-y-3">
        {grants.map((g, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-border p-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[160px_minmax(0,1fr)_auto]">
              <Select aria-label="Loại đối tượng" value={g.principal} onChange={(e) => set(i, { principal: e.target.value, id: null })}>
                <option value="company">Toàn công ty</option>
                <option value="department">Phòng ban</option>
                <option value="role">Vai trò</option>
              </Select>
              {g.principal === "department" ? (
                <Select aria-label="Phòng ban" value={g.id ?? ""} onChange={(e) => set(i, { id: e.target.value || null })}>
                  <option value="">Chọn phòng ban</option>
                  {(ref.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              ) : g.principal === "role" ? (
                <Select aria-label="Vai trò" value={g.id ?? ""} onChange={(e) => set(i, { id: e.target.value || null })}>
                  <option value="">Chọn vai trò</option>
                  {Object.entries(ROLES).filter(([k]) => k !== "guest").map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </Select>
              ) : <span className="self-center text-sm text-muted">Mọi nhân viên (không gồm khách)</span>}
              <Button variant="ghost" aria-label="Bỏ dòng quyền" icon={<Ban className="h-4 w-4" />} onClick={() => setGrants((x) => x.filter((_, j) => j !== i))} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {RIGHTS.map((r) => <Checkbox key={r.key} label={r.label} checked={g.rights.includes(r.key)} onChange={(v) => set(i, { rights: v ? [...g.rights, r.key] : g.rights.filter((x) => x !== r.key) })} />)}
            </div>
          </div>
        ))}
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setGrants((x) => [...x, { principal: "department", id: null, rights: ["use", "view_results"] }])}>Thêm dòng quyền</Button>
        <Notice tone="info">Quyền dùng tác tử không mở rộng quyền dữ liệu: tác tử chỉ đọc dữ liệu người dùng được phép xem.</Notice>
        <Field label="Lý do thay đổi" htmlFor="ac-reason"><Textarea id="ac-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

// ============================================================== Quy tắc

function RuleRow({ r, onChanged, compact }: { r: Rule; onChanged: () => void; compact?: boolean }) {
  const { run, busy, dialog } = useMutate();
  const [edit, setEdit] = React.useState(false);
  const toggleReason = !r.can_edit ? "Cần quyền quản lý tự động hoá hoặc là chủ quy tắc cá nhân" : !r.enabled && !r.engine_supported ? r.engine_note ?? "Chưa hỗ trợ" : null;
  const toggle = async () => {
    await run("toggle", (key) => g7Api("PATCH", `/automation/rules/${r.id}`, { enabled: !r.enabled, expected_version: r.version }, key), { success: r.enabled ? "Đã tắt quy tắc" : "Đã bật quy tắc", onConflict: onChanged });
    onChanged();
  };
  return (
    <li className="flex items-start gap-3 px-5 py-3.5">
      {dialog}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-navy">{r.name}</p>
        {!compact ? <p className="text-xs text-muted">{r.description}</p> : null}
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <StatusBadge tone="neutral">{r.trigger_label}</StatusBadge>
          <StatusBadge tone="info">{r.action_label}</StatusBadge>
          <StatusBadge tone="neutral">Phạm vi: {r.scope_label}</StatusBadge>
          {r.drafts_only ? <StatusBadge tone="ai">Chỉ tạo bản nháp</StatusBadge> : null}
          {r.frozen ? <StatusBadge tone="danger">Đang dừng</StatusBadge> : null}
          {!r.engine_supported ? <StatusBadge tone="warning">Chưa hỗ trợ chạy</StatusBadge> : null}
        </p>
        {!compact ? <p className="mt-1 text-xs text-muted">{r.owner ? `Chủ quy tắc: ${r.owner.display_name}` : ""}{r.agent ? ` · Tác tử: ${r.agent.name}` : ""} · Đã chạy {r.run_count} lần{r.last_run_at ? `, gần nhất ${timeOf(r.last_run_at)} ${dmy(r.last_run_at)}` : ""}</p> : null}
      </div>
      {!compact && r.can_edit && r.engine_supported ? <Button size="sm" variant="ghost" aria-label={`Sửa quy tắc ${r.name}`} icon={<Pencil className="h-4 w-4" />} onClick={() => setEdit(true)} /> : null}
      <Toggle checked={r.enabled} onChange={toggle} label={`${r.enabled ? "Tắt" : "Bật"} quy tắc ${r.name}`} disabled={Boolean(toggleReason) || busy === "toggle"} disabledReason={toggleReason ?? undefined} />
      {edit ? <RuleDialog rule={r} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onChanged(); }} /> : null}
    </li>
  );
}

function RulesTab({ onChanged }: { onChanged: () => void }) {
  const rules = useApi<Rule[]>("/automation/rules");
  const [create, setCreate] = React.useState(false);
  const reload = () => { rules.reload(); onChanged(); };
  return (
    <Card title="Quy tắc tự động" subtitle="Nhắc việc cá nhân có thể bật trước bằng quy tắc cụ thể. Giao việc cho người khác luôn tạo bản nháp để người dùng kiểm tra." actions={<Button variant="primary" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCreate(true)}>Tạo quy tắc</Button>} bodyClassName="p-0">
      <ApiState state={rules}>{(list) => list.length ? <ul className="divide-y divide-border">{list.map((r) => <RuleRow key={r.id} r={r} onChanged={reload} />)}</ul> : <EmptyHint title="Chưa có quy tắc" description="Tạo quy tắc nhắc việc cá nhân hoặc quy tắc #todo cho nhóm." />}</ApiState>
      {create ? <RuleDialog onClose={() => setCreate(false)} onSaved={() => { setCreate(false); reload(); }} /> : null}
    </Card>
  );
}

function RuleDialog({ rule, onClose, onSaved }: { rule?: Rule; onClose: () => void; onSaved: () => void }) {
  const { can } = useSession();
  const [name, setName] = React.useState(rule?.name ?? "");
  const [description, setDescription] = React.useState(rule?.description ?? "");
  const [trigger, setTrigger] = React.useState(rule?.trigger ?? "task_overdue");
  const [scope, setScope] = React.useState(rule?.scope ?? "personal");
  const [tag, setTag] = React.useState(String(rule?.config?.tag ?? "#todo"));
  const [hours, setHours] = React.useState(String(rule?.config?.hours ?? 24));
  const [enabled, setEnabled] = React.useState(rule?.enabled ?? true);
  const { run, busy, dialog } = useMutate();
  const manager = can("automation.manage");
  const config = trigger === "message_tag" ? { tag: tag.trim(), conversation_ids: rule?.config?.conversation_ids ?? [] } : { hours: Number(hours) };
  const invalid = name.trim().length < 3 ? "Tên tối thiểu 3 ký tự" : trigger === "message_tag" && !/^#\S{2,30}$/.test(tag.trim()) ? "Thẻ bắt đầu bằng # (2-30 ký tự)" : trigger === "task_overdue" && !(Number(hours) >= 1 && Number(hours) <= 720) ? "Số giờ từ 1 đến 720" : null;
  const save = async () => {
    const r = rule
      ? await run("save", (key) => g7Api("PATCH", `/automation/rules/${rule.id}`, { name: name.trim(), description: description.trim() || null, scope, config, expected_version: rule.version }, key), { success: "Đã lưu quy tắc", onConflict: onSaved })
      : await run("save", (key) => g7Api("POST", "/automation/rules", { name: name.trim(), description: description.trim() || undefined, trigger, action: trigger === "message_tag" ? "create_task_draft" : "remind_owner", scope, config, enabled }, key), { success: "Đã tạo quy tắc" });
    if (r) onSaved();
  };
  return (
    <Modal open onClose={onClose} title={rule ? "Sửa quy tắc" : "Tạo quy tắc tự động"} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy === "save"} disabledReason={invalid} onClick={save}>{rule ? "Lưu" : "Tạo quy tắc"}</Button></>}>
      {dialog}
      <div className="space-y-4">
        <Field label="Tên quy tắc" htmlFor="rl-name" required><Input id="rl-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={160} /></Field>
        <Field label="Mô tả" htmlFor="rl-desc"><Textarea id="rl-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label="Khi nào chạy" htmlFor="rl-trigger">
          <Select id="rl-trigger" value={trigger} disabled={Boolean(rule)} onChange={(e) => setTrigger(e.target.value)}>
            <option value="task_overdue">Công việc quá hạn: nhắc người phụ trách</option>
            <option value="message_tag">Tin nhắn có thẻ: tạo công việc nháp</option>
          </Select>
        </Field>
        {trigger === "message_tag" ? (
          <Field label="Thẻ trong tin nhắn" htmlFor="rl-tag" hint="Tin có thẻ này thành công việc NHÁP của bạn; bạn kiểm tra rồi mới giao."><Input id="rl-tag" value={tag} onChange={(e) => setTag(e.target.value)} /></Field>
        ) : (
          <Field label="Nhắc sau khi quá hạn (giờ)" htmlFor="rl-hours"><Input id="rl-hours" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/[^\d]/g, ""))} /></Field>
        )}
        <Field label="Phạm vi" htmlFor="rl-scope" hint={manager ? undefined : "Quy tắc nhóm hoặc toàn công ty cần quyền quản lý tự động hoá"}>
          <Select id="rl-scope" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="personal">Cá nhân (việc và tin của tôi)</option>
            <option value="team" disabled={!manager}>Nhóm</option>
            <option value="company" disabled={!manager}>Toàn công ty</option>
          </Select>
        </Field>
        {!rule ? <Checkbox label="Bật ngay sau khi tạo" checked={enabled} onChange={setEnabled} /> : null}
      </div>
    </Modal>
  );
}

// ============================================================== Lịch sử hoạt động

function RunsTab({ agents, can }: { agents: Agent[]; can: AgentsResp["can"] }) {
  const [f, setF] = React.useState({ agent_id: "", status: "" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [rows, setRows] = React.useState<Run[]>([]);
  const path = `/automation/runs?${new URLSearchParams({ ...(f.agent_id ? { agent_id: f.agent_id } : {}), ...(f.status ? { status: f.status } : {}), ...(cursor ? { cursor } : {}), limit: "25" }).toString()}`;
  const data = useApi<Run[]>(path);
  React.useEffect(() => { setRows([]); setCursor(null); }, [f.agent_id, f.status]);
  React.useEffect(() => { if (data.data) setRows((x) => (cursor ? [...x.filter((r) => !data.data!.some((n) => n.id === r.id)), ...data.data!] : data.data!)); }, [data.data, cursor]);
  const { run, busy, dialog } = useMutate();
  const reload = () => { setCursor(null); data.reload(); };
  const cols: Column<Run>[] = [
    { key: "time", header: "Thời gian", cell: (r) => <span className="whitespace-nowrap text-xs">{dmy(r.created_at)}<br />{timeOf(r.created_at)}</span> },
    { key: "agent", header: "Tác nhân", cell: (r) => <span className="text-sm"><span className="font-semibold text-navy">{r.agent?.name ?? r.rule?.name ?? r.actor}</span><br /><span className="text-xs text-muted">{r.title ?? r.kind}</span></span> },
    { key: "by", header: "Người uỷ quyền", cell: (r) => <PersonLabel member={r.delegated_by as any} size={26} /> },
    { key: "scope", header: "Phạm vi", cell: (r) => <span className="text-xs text-muted">{scopeText(r.scope)}</span> },
    { key: "input", header: "Đầu vào đã giảm", cell: (r) => <span className="text-xs text-muted">{inputText(r.input_redacted)}</span> },
    { key: "result", header: "Kết quả", cell: (r) => <span className="line-clamp-2 text-xs">{r.error ?? r.result_summary[0] ?? "Không có tóm tắt"}</span> },
    { key: "status", header: "Trạng thái", cell: (r) => <span className="space-y-1"><StatusBadge tone={RUN_TONE[r.status] ?? "neutral"}>{r.status_label}</StatusBadge>{r.stoppable ? <span className="block text-xs text-muted">{r.progress}%</span> : null}</span> },
    { key: "dur", header: "Thời lượng", align: "right", cell: (r) => <span className="text-xs">{durationText(r.duration_ms)}</span> },
    { key: "cost", header: "Chi phí", align: "right", cell: (r) => <span className="tabular-nums">{vnd(r.cost_vnd)}</span> },
    {
      key: "act", header: "", cell: (r) => r.stoppable ? (
        <Button size="sm" variant="danger" loading={busy === `stop:${r.id}`} disabledReason={can.stop ? null : "Cần quyền dừng tự động hoá"} onClick={async () => { if (await run(`stop:${r.id}`, (key) => g7Api("POST", `/automation/runs/${r.id}/stop`, {}, key), { success: "Đã dừng" })) reload(); }}>Dừng</Button>
      ) : r.retryable ? (
        <Button size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} loading={busy === `retry:${r.id}`} disabledReason={can.manage || can.automation ? null : "Cần quyền quản lý tự động hoá"} onClick={async () => { if (await run(`retry:${r.id}`, (key) => g7Api("POST", `/automation/runs/${r.id}/retry`, {}, key), { success: "Đã thử lại (không lặp bước đã xong)" })) reload(); }}>Thử lại</Button>
      ) : null
    }
  ];
  return (
    <Card title="Lịch sử hoạt động" subtitle="Mỗi lần gọi ghi tác nhân, người uỷ quyền, phạm vi, đầu vào đã giảm dữ liệu, kết quả, thời gian và chi phí" bodyClassName="space-y-4">
      {dialog}
      <div className="flex flex-wrap gap-3">
        <Select aria-label="Lọc theo tác tử" className="w-auto min-w-[200px]" value={f.agent_id} onChange={(e) => setF((x) => ({ ...x, agent_id: e.target.value }))}>
          <option value="">Tất cả tác tử</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
        <Select aria-label="Lọc theo trạng thái" className="w-auto min-w-[180px]" value={f.status} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))}>
          <option value="">Mọi trạng thái</option>
          <option value="running,queued">Đang chạy</option>
          <option value="succeeded">Thành công</option>
          <option value="failed">Thất bại</option>
          <option value="cancelled">Đã huỷ / dừng</option>
          <option value="stopped_budget">Dừng do hạn mức</option>
        </Select>
      </div>
      {data.error ? <Notice tone="danger" title="Không tải được lịch sử">{data.error.message} (Mã {data.error.code})</Notice> : null}
      <DataTable
        columns={cols}
        rows={rows}
        rowKey={(r) => r.id}
        loading={data.loading && !rows.length}
        caption="Lịch sử chạy AI và tự động hoá"
        empty={<EmptyHint title="Chưa có lần chạy phù hợp bộ lọc" />}
        mobileCard={(r) => (
          <div className="space-y-1 text-sm">
            <p className="flex items-center justify-between gap-2"><span className="font-semibold text-navy">{r.agent?.name ?? r.rule?.name ?? r.actor}</span><StatusBadge tone={RUN_TONE[r.status] ?? "neutral"}>{r.status_label}</StatusBadge></p>
            <p className="text-xs text-muted">{r.title} · {r.delegated_by?.display_name ?? ""} · {dmy(r.created_at)} {timeOf(r.created_at)}</p>
            <p className="text-xs">{r.error ?? r.result_summary[0] ?? ""}</p>
            <p className="text-xs text-muted">{scopeText(r.scope)} · {durationText(r.duration_ms)} · {vnd(r.cost_vnd)}</p>
          </div>
        )}
      />
      {data.page?.next_cursor ? <div className="flex justify-center"><Button loading={data.loading} onClick={() => setCursor(data.page!.next_cursor)}>Tải thêm</Button></div> : null}
    </Card>
  );
}

function scopeText(s: Record<string, any> | null): string {
  if (!s) return "";
  const parts: string[] = [];
  if (s.department_id) parts.push(`Phòng ${String(s.department_id).replace(/^dep_/, "").toUpperCase()}`);
  if (s.week_start) parts.push(`Tuần ${dmy(s.week_start)}`);
  if (s.document_count !== undefined) parts.push(`${s.document_count} tài liệu được quyền xem`);
  if (s.conversation_id) parts.push("1 hội thoại");
  if (s.scope) parts.push(`Phạm vi ${s.scope}`);
  if (!parts.length && s.member_id) parts.push("Dữ liệu của người yêu cầu");
  return parts.join(" · ");
}

function inputText(i: Record<string, any> | null): string {
  if (!i) return "";
  if (i.question_chars !== undefined) return `Câu hỏi ${i.question_chars} ký tự`;
  if (i.task_count !== undefined) return `${i.task_count} công việc`;
  if (i.chars !== undefined) return `${Number(i.chars).toLocaleString("vi-VN")} ký tự`;
  return i.note ?? "";
}

// ============================================================== Chi phí & hạn mức

function BudgetTab({ canManage }: { canManage: boolean }) {
  const b = useApi<Budget>("/automation/budget");
  const [edit, setEdit] = React.useState(false);
  return (
    <ApiState state={b}>
      {(d) => (
        <div className="space-y-5">
          {d.exceeded ? <Notice tone="danger" title="Đã hết hạn mức tháng">Lần chạy AI mới bị chặn (BUDGET_EXCEEDED) cho tới khi quản trị điều chỉnh hạn mức.</Notice> : null}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-lg border border-border bg-surface p-5 shadow-card">
              <p className="flex items-center gap-1.5 text-sm text-muted"><Coins className="h-4 w-4" aria-hidden />Chi phí tháng {d.month.split("-").reverse().join("/")}</p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-navy">{vnd(d.spent_vnd)}</p>
              <p className="text-xs text-muted">Tháng trước {vnd(d.prev_spent_vnd)}</p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-5 shadow-card">
              <p className="flex items-center justify-between gap-2 text-sm text-muted"><span>Hạn mức tháng</span><Button size="sm" variant="link" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEdit(true)} disabledReason={canManage ? null : "Cần quyền quản lý AI"}>Điều chỉnh</Button></p>
              <p className="mt-1 flex items-baseline gap-2 text-2xl font-extrabold tabular-nums text-navy">{d.limit_vnd === null ? "Chưa đặt" : vnd(d.limit_vnd)}<span className="text-sm font-semibold text-muted">{pctOf(d.used_pct)}</span></p>
              <div className="mt-2"><ProgressBar value={d.used_pct} tone={(d.used_pct ?? 0) >= 0.9 ? "danger" : (d.used_pct ?? 0) >= 0.7 ? "warning" : "info"} label="Đã dùng hạn mức tháng" /></div>
              <p className="mt-1 text-xs text-muted">Còn lại {vnd(d.remaining_vnd)}</p>
            </div>
            <div className="rounded-lg border border-border bg-surface p-5 shadow-card">
              <p className="text-sm text-muted">Lượt chạy</p>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-navy">{d.runs.toLocaleString("vi-VN")}</p>
              <p className={cn("text-xs", (d.runs_change_pct ?? 0) > 0 ? "text-success" : "text-muted")}>{signedPct(d.runs_change_pct)}{d.runs_change_pct !== null ? ` so với tháng trước (${d.prev_runs})` : ""}</p>
            </div>
          </div>
          <Card title="Chi phí theo tác tử" subtitle="Đơn giá ước tính của bản demo, không phải giá nhà cung cấp" bodyClassName="p-0">
            <DataTable
              columns={[
                { key: "name", header: "Tác tử", cell: (r) => <span className="font-semibold text-navy">{r.name}</span> },
                { key: "runs", header: "Lượt chạy", align: "right", cell: (r) => r.runs.toLocaleString("vi-VN") },
                { key: "cost", header: "Chi phí", align: "right", cell: (r) => vnd(r.cost_vnd) },
                { key: "budget", header: "Hạn mức tác tử", align: "right", cell: (r) => (r.budget_vnd === null ? "Chưa đặt" : vnd(r.budget_vnd)) },
                { key: "pct", header: "Đã dùng", cell: (r) => (r.used_pct === null ? <span className="text-xs text-muted">Chưa đặt hạn mức</span> : <span className="flex items-center gap-2"><span className="w-24"><ProgressBar value={r.used_pct} tone={r.used_pct >= 0.9 ? "danger" : "info"} label={`Hạn mức ${r.name}`} /></span><span className="text-xs">{pctOf(r.used_pct)}</span></span>) }
              ] as Column<Budget["by_agent"][number]>[]}
              rows={d.by_agent}
              rowKey={(r) => r.agent_id ?? r.name}
              caption="Chi phí AI theo tác tử trong tháng"
              empty={<EmptyHint title="Tháng này chưa có lần chạy" />}
            />
          </Card>
          {edit ? <BudgetDialog b={d} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); b.reload(); }} /> : null}
        </div>
      )}
    </ApiState>
  );
}

function BudgetDialog({ b, onClose, onSaved }: { b: Budget; onClose: () => void; onSaved: () => void }) {
  const [limit, setLimit] = React.useState(String(b.limit_vnd ?? ""));
  const [reason, setReason] = React.useState("");
  const { run, busy, dialog } = useMutate();
  const n = Number(limit);
  const invalid = !limit || Number.isNaN(n) ? "Nhập hạn mức" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null;
  return (
    <Modal open onClose={onClose} title={`Hạn mức AI tháng ${b.month.split("-").reverse().join("/")}`} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy === "save"} disabledReason={invalid} onClick={async () => { if (await run("save", (key) => g7Api("PATCH", "/automation/budget", { limit_vnd: n, reason: reason.trim(), expected_version: b.version }, key), { success: "Đã lưu hạn mức", onConflict: onSaved })) onSaved(); }}>Lưu</Button></>}>
      {dialog}
      <div className="space-y-4">
        <Field label="Hạn mức (đ)" htmlFor="bd-limit" hint={`Đã dùng ${vnd(b.spent_vnd)}`}><Input id="bd-limit" inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^\d]/g, ""))} /></Field>
        {n > 0 && n <= b.spent_vnd ? <Notice tone="warning">Hạn mức thấp hơn hoặc bằng mức đã dùng: lần chạy AI mới sẽ bị chặn.</Notice> : null}
        <Field label="Lý do" htmlFor="bd-reason" required><Textarea id="bd-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
