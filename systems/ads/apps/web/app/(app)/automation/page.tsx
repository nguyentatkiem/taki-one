"use client";
/**
 * S14 Quy tắc tự động (UI_14). Trình tạo quy tắc KHI/VÀ/THÌ chỉ dùng chỉ số, toán tử và hành động trong allowlist;
 * quy tắc mới luôn chạy bóng; chạy thử đưa bằng chứng; bật canary/tự động theo quyền và chính sách; một controller mỗi target.
 */
import * as React from "react";
import Link from "next/link";
import { Activity, BarChart3, Clock3, Eye, Gauge, Lightbulb, MinusCircle, Play, Plus, Shield, ShieldCheck, Sparkles, Wand2, Workflow, Zap } from "lucide-react";
import {
  ApprovalDiff, Button, Card, CheckList, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, PlatformIcon, Select, StatusBadge, Tabs, useToast, type Column
} from "@taki/design-system";
import { ACTION_KIND_LABEL, AUTONOMY_LABEL, type ActionKind, type AutonomyLevel } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import { RuleModeBadge, RunResultBadge, StackedBars, hoursText, pct, signedPct, vnd, type PolicySummaryDTO, type RuleDTO, type RunDTO, type TargetEvalDTO } from "@/components/groupE";

interface TargetOption { id: string; name: string; account_id: string; account_name: string; provider: string; daily_budget_minor: string | null; automation_owner: string | null; experiment_lock_id: string | null; delivery_status: string; write_enabled: boolean; in_policy_scope: boolean; capabilities: Record<string, { state: string; reason: string }> }
interface Catalog { metrics: { key: string; label: string; unit: string }[]; operators: { key: string; label: string }[]; gates: { type: string; label: string }[]; observation_metrics: { key: string; label: string }[]; actions: { kind: string; label: string; capability: string; allowed_by_policy: boolean; budget: boolean }[] }
interface Conflict { target_id: string; target_name: string | null; controllers: string[]; controller_names: string[]; severity: "active" | "potential" }
interface ListData {
  items: RuleDTO[];
  counts: Record<string, number>;
  conflicts: Conflict[];
  policy: PolicySummaryDTO | null;
  emergency: { automation_frozen: boolean; generation: number };
  runs_by_day: { date: string; acted: number; would_act: number; blocked: number; not_triggered: number }[];
  recent_runs: RunDTO[];
  target_options: TargetOption[];
  catalog: Catalog;
  can_manage: boolean;
  can_configure_policy: boolean;
}
interface RuleDetail extends RuleDTO { runs: RunDTO[]; policy: PolicySummaryDTO | null; conflicts: { target_id: string; target_name: string | null; controllers: string[] }[]; can_manage: boolean }
interface EvalResult { rule_id: string; mode: string; mutated?: boolean; note_vi: string; summary?: Record<string, number>; acted?: number; results: (TargetEvalDTO & { replayed?: boolean })[]; revalidated_queue?: { operation_id: string; blocked: boolean; reasons: string[] }[] }

const TABS = [
  { key: "all", label: "Tất cả" },
  { key: "shadow", label: "Chạy bóng" },
  { key: "canary", label: "Canary" },
  { key: "active", label: "Tự động" },
  { key: "blocked", label: "Bị chặn" },
  { key: "disabled", label: "Đã tắt" }
];
const LEVELS: { key: AutonomyLevel; icon: React.ReactNode; description: string }[] = [
  { key: "observation", icon: <Eye className="h-5 w-5" />, description: "Theo dõi và ghi nhận cơ hội tối ưu." },
  { key: "recommend", icon: <Lightbulb className="h-5 w-5" />, description: "Gợi ý hành động để người có quyền duyệt." },
  { key: "bounded", icon: <Zap className="h-5 w-5" />, description: "Tự thực thi theo điều kiện và giới hạn." },
  { key: "portfolio", icon: <Workflow className="h-5 w-5" />, description: "Điều phối ngân sách giữa kênh trong hạn mức." }
];
const WINDOWS = [1, 3, 7, 14, 30];
const COOLDOWNS = [6, 12, 24, 48, 72];

interface CondState { id: number; kind: string; op: string; value: string; value2: string; window_days: number; hours: string; obs: string; min: string; days: string; ratio: string }
let condSeq = 0;
const newCond = (kind: string, patch: Partial<CondState> = {}): CondState => ({ id: ++condSeq, kind, op: "gt", value: "", value2: "", window_days: 7, hours: "6", obs: "qualified_leads", min: "20", days: "3", ratio: "20", ...patch });
const DEFAULT_CONDS = () => [
  newCond("metric:cost_per_qualified_lead", { op: "gt", value: "156000" }),
  newCond("gate:data_fresh", { hours: "6" }),
  newCond("gate:min_observations", { obs: "qualified_leads", min: "20" }),
  newCond("gate:not_experiment_locked")
];

function toDsl(c: CondState, units: Record<string, string>): Record<string, unknown> {
  const [k, key] = c.kind.split(":");
  if (k === "metric") {
    const unit = units[key];
    const conv = (v: string) => (unit === "money" ? v.replace(/\D/g, "") : unit === "ratio" ? Number(v.replace(",", ".")) / 100 : Number(v.replace(",", ".")));
    return { type: "metric", metric: key, op: c.op, value: conv(c.value), ...(c.op === "between" ? { value2: conv(c.value2) } : {}), window_days: c.window_days };
  }
  switch (key) {
    case "data_fresh": return { type: "data_fresh", max_age_hours: Number(c.hours) };
    case "min_observations": return { type: "min_observations", metric: c.obs, min: Number(c.min) };
    case "conversion_mature": return { type: "conversion_mature", min_age_days: Number(c.days) };
    case "capacity_available": return { type: "capacity_available", min_ratio: Number(c.ratio) / 100 };
    default: return { type: "not_experiment_locked" };
  }
}

export default function AutomationPage() {
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ mode: "all", rule: "" });
  const state = useApi<ListData>("/automation-rules");
  const d = state.data;
  const [showConflicts, setShowConflicts] = React.useState(false);
  const [evalOut, setEvalOut] = React.useState<{ title: string; data: EvalResult } | null>(null);
  const [modeChange, setModeChange] = React.useState<{ rule: RuleDTO; mode: string } | null>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  const builderRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => setSelected(null), [f.mode]);

  const simulate = useAction(async (_key: string, id: string) => (await api.post<EvalResult>(`/automation-rules/${id}/simulate`, {})).data);
  const runRule = useAction(async (key: string, id: string) => (await api.post<EvalResult>(`/automation-rules/${id}/run`, {}, key)).data);
  const patchMode = useAction(async (key: string, r: RuleDTO, mode: string, reason: string) => (await api.patch<RuleDTO>(`/automation-rules/${r.id}`, { version: r.version, mode, reason }, key)).data);

  const doSimulate = async (r: { id: string; name: string }) => {
    const out = await simulate.run(r.id);
    if (out) {
      setEvalOut({ title: `Chạy thử: ${r.name}`, data: out });
      state.reload();
    } else if (simulate.error) toast.push({ tone: "danger", title: simulate.error.message });
  };
  const doRun = async (r: { id: string; name: string }) => {
    const out = await runRule.run(r.id);
    if (out) {
      setEvalOut({ title: `Chạy thật: ${r.name}`, data: out });
      toast.push({ tone: out.acted ? "success" : "info", title: out.acted ? `Đã tạo ${out.acted} lệnh, đang trong hàng đợi` : "Không có lệnh mới được gửi", detail: out.note_vi });
      state.reload();
    } else if (runRule.error) toast.push({ tone: "danger", title: runRule.error.message });
  };

  const items = (d?.items ?? []).filter((r) => f.mode === "all" || r.mode === f.mode);
  const sel = items.find((r) => r.id === selected) ?? null;
  const cols: Column<RuleDTO>[] = [
    { key: "name", header: "Tên quy tắc", sticky: true, cell: (r) => (
      <div className="min-w-[220px]">
        <button type="button" className="text-left font-semibold text-navy hover:text-primary" onClick={(e) => { e.stopPropagation(); setF({ rule: r.id }); }}>{r.name}</button>
        <p className="text-xs text-muted">{r.action.label}</p>
      </div>
    ) },
    { key: "mode", header: "Chế độ", cell: (r) => (
      <div className="space-y-1">
        <RuleModeBadge mode={r.mode} label={r.mode_label} />
        {r.blocked_reason ? <p className="max-w-[220px] text-xs text-danger">{r.blocked_reason}</p> : null}
      </div>
    ) },
    { key: "targets", header: "Phạm vi", cell: (r) => <span className="text-xs" title={r.targets.map((t) => t.name ?? t.id).join(", ")}>{r.targets.length} chiến dịch: {r.targets.slice(0, 2).map((t) => t.name ?? t.id).join(", ")}{r.targets.length > 2 ? "..." : ""}</span> },
    { key: "delta", header: "Giới hạn tăng/giảm", cell: (r) => <span className="whitespace-nowrap text-xs">{r.action.change_pct !== undefined ? signedPct(r.action.change_pct) : "Không đổi ngân sách"}{r.action.max_delta_pct ? ` (tối đa ${pct(r.action.max_delta_pct)})` : ""}</span> },
    { key: "cooldown", header: "Thời gian chờ", cell: (r) => <span className="whitespace-nowrap text-xs">{hoursText(r.cooldown_hours)}</span> },
    { key: "last", header: "Lần chạy gần nhất", hideable: true, cell: (r) => (r.last_result ? <div className="space-y-0.5"><RunResultBadge result={r.last_result} label={r.last_result_label ?? r.last_result} /><p className="text-[11px] text-muted">{dateTime(r.last_run_at)}</p></div> : <span className="text-xs text-muted">Chưa chạy</span>) },
    { key: "actions", header: "Thao tác", cell: (r) => (
      <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="secondary" icon={<Play className="h-3.5 w-3.5" />} loading={simulate.pending} onClick={() => doSimulate(r)}>Chạy thử</Button>
        <Button size="sm" variant="primary" icon={<Zap className="h-3.5 w-3.5" />} disabledReason={r.can_run_reason} loading={runRule.pending} onClick={() => doRun(r)}>Chạy</Button>
        <label className="sr-only" htmlFor={`mode-${r.id}`}>Đổi chế độ {r.name}</label>
        <Select id={`mode-${r.id}`} className="h-8 w-32 text-xs" value="" disabled={!d?.can_manage} title={!d?.can_manage ? "Bạn không có quyền quản lý quy tắc" : undefined} onChange={(e) => e.target.value && setModeChange({ rule: r, mode: e.target.value })}>
          <option value="">Đổi chế độ...</option>
          {["shadow", "canary", "active", "disabled"].filter((m) => m !== r.mode).map((m) => (
            <option key={m} value={m} disabled={(m === "canary" || m === "active") && r.activation_issues.length > 0}>
              {m === "shadow" ? "Chạy bóng" : m === "canary" ? "Canary" : m === "active" ? "Tự động" : "Tắt"}{(m === "canary" || m === "active") && r.activation_issues.length ? " (chưa đủ điều kiện)" : ""}
            </option>
          ))}
        </Select>
      </div>
    ) }
  ];

  return (
    <>
      <PageHeader
        title="Quy tắc tự động"
        subtitle="Tự động giám sát, đề xuất và thực thi tối ưu quảng cáo trong giới hạn của chính sách đã duyệt."
        actions={
          <>
            <Button icon={<Shield className="h-4 w-4" />} disabledReason={d ? null : "Đang tải dữ liệu"} onClick={() => setShowConflicts(true)}>Kiểm tra xung đột{d?.conflicts.length ? ` (${d.conflicts.length})` : ""}</Button>
            <Button icon={<Play className="h-4 w-4" />} disabledReason={sel ? null : "Chọn một quy tắc trong danh sách để chạy thử"} loading={simulate.pending} onClick={() => sel && doSimulate(sel)}>Chạy thử</Button>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={can("automation.manage") ? null : "Bạn không có quyền tạo quy tắc"} onClick={() => builderRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>Tạo quy tắc</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(data) => (
          <div className="mt-3 space-y-5">
            {data.emergency.automation_frozen ? (
              <Notice tone="danger" title={`Tự động hoá đang dừng khẩn cấp (generation ${data.emergency.generation})`}>
                Quy tắc chỉ chạy thử được, không gửi lệnh. Xem và mở lại ở <Link href="/operations" className="font-semibold text-primary underline">Thực thi và dừng khẩn cấp</Link>.
              </Notice>
            ) : null}
            <section aria-label="Cấp tự động của chính sách đang áp dụng" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {LEVELS.map((l) => {
                const on = data.policy?.autonomy === l.key;
                return (
                  <div key={l.key} className={`flex items-start gap-3 rounded-lg border bg-surface p-4 shadow-card ${on ? "border-primary ring-1 ring-primary" : "border-border"}`}>
                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${on ? "bg-primary text-white" : "bg-primary-soft text-primary"}`}>{l.icon}</span>
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-bold text-navy">{AUTONOMY_LABEL[l.key]}{on ? <StatusBadge tone="success">Đang áp dụng (v{data.policy?.policy_version})</StatusBadge> : null}</p>
                      <p className="mt-0.5 text-[13px] text-muted">{l.description}</p>
                    </div>
                  </div>
                );
              })}
            </section>
            {!data.policy ? <Notice tone="warning" title="Chưa có chính sách tự động đang áp dụng">Quy tắc chỉ chạy bóng cho tới khi chính sách được duyệt.</Notice> : null}
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <div className="space-y-5 xl:col-span-2">
                <div ref={builderRef}>
                  <RuleBuilder data={data} onCreated={(id) => { state.reload(); setF({ rule: id }); }} />
                </div>
                <Card title={`Danh sách quy tắc (${data.counts.all ?? 0})`} icon={<Workflow className="h-5 w-5" />}>
                  <Tabs className="mb-3" tabs={TABS.map((t) => ({ key: t.key, label: t.label, badge: <span className="rounded-full bg-subtle px-1.5 text-xs text-muted">{data.counts[t.key] ?? 0}</span> }))} value={f.mode} onChange={(v) => setF({ mode: v })} />
                  <DataTable
                    columns={cols}
                    rows={items}
                    rowKey={(r) => r.id}
                    onRowClick={(r) => setSelected(r.id === selected ? null : r.id)}
                    selected={selected ? [selected] : []}
                    footer={{ total: items.length, source: "automation_rules · rule_runs", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    empty={<EmptyState title="Chưa có quy tắc ở chế độ này" description="Tạo quy tắc mới ở trình tạo phía trên; quy tắc mới luôn bắt đầu ở chế độ chạy bóng." />}
                    mobileCard={(r) => (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2"><button type="button" className="text-left font-semibold text-navy" onClick={() => setF({ rule: r.id })}>{r.name}</button><RuleModeBadge mode={r.mode} label={r.mode_label} /></div>
                        <p className="text-xs text-muted">{r.action.label} · {r.targets.length} đối tượng · chờ {hoursText(r.cooldown_hours)}</p>
                        <div className="flex gap-2"><Button size="sm" onClick={() => doSimulate(r)}>Chạy thử</Button><Button size="sm" variant="primary" disabledReason={r.can_run_reason} onClick={() => doRun(r)}>Chạy</Button></div>
                      </div>
                    )}
                  />
                  {sel ? <p className="mt-2 text-xs text-muted">Đang chọn: <b className="text-navy">{sel.name}</b>. Nút Chạy thử ở đầu trang áp dụng cho quy tắc này.</p> : null}
                </Card>
              </div>
              <div className="space-y-5">
                <Card title="Lịch sử chạy quy tắc" subtitle="7 ngày qua, theo ngày giờ Việt Nam" icon={<BarChart3 className="h-5 w-5" />}>
                  <StackedBars
                    summary={`Lịch sử chạy 7 ngày: ${data.runs_by_day.map((x) => `${shortDate(x.date)} ${x.acted} lệnh, ${x.would_act} sẽ thực hiện, ${x.blocked} bị chặn`).join("; ")}`}
                    days={data.runs_by_day.map((x) => ({ label: shortDate(x.date), values: { acted: x.acted, would_act: x.would_act, blocked: x.blocked, not_triggered: x.not_triggered } }))}
                    series={[
                      { key: "acted", label: "Đã tạo lệnh", color: "var(--color-navy)" },
                      { key: "would_act", label: "Chạy bóng: sẽ thực hiện", color: "var(--color-primary)" },
                      { key: "blocked", label: "Bị chặn", color: "var(--color-danger)" },
                      { key: "not_triggered", label: "Không kích hoạt", color: "var(--color-border-strong)" }
                    ]}
                  />
                  <ul className="mt-4 divide-y divide-border">
                    {data.recent_runs.slice(0, 6).map((r) => (
                      <li key={r.id} className="py-2 text-xs">
                        <div className="flex items-center justify-between gap-2"><span className="truncate font-semibold text-navy">{r.rule_name}</span><RunResultBadge result={r.result} label={r.result_label} /></div>
                        <p className="text-muted">{r.target_name ?? r.target_id} · {dateTime(r.occurred_at)}{r.action_plan_id ? <> · <Link className="text-primary hover:underline" href={`/operations?plan=${r.action_plan_id}`}>Xem lệnh</Link></> : null}</p>
                      </li>
                    ))}
                  </ul>
                </Card>
                <GuardrailCard policy={data.policy} canConfigure={data.can_configure_policy} />
              </div>
            </div>
            <Modal open={showConflicts} onClose={() => setShowConflicts(false)} title="Kiểm tra xung đột controller" size="lg">
              <p className="mb-3 text-sm text-muted">Mỗi đối tượng chỉ có một controller ngân sách tại một thời điểm (quy tắc hoặc tự động hoá của nền tảng). Quy tắc chưa bật vẫn được liệt kê để xử lý trước khi bật.</p>
              {data.conflicts.length === 0 ? <EmptyState title="Không có xung đột" description="Không có hai quy tắc hoặc controller nền tảng cùng điều khiển một đối tượng." /> : (
                <ul className="space-y-2">
                  {data.conflicts.map((c) => (
                    <li key={c.target_id} className="rounded-lg border border-border p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2"><b className="text-navy">{c.target_name ?? c.target_id}</b><StatusBadge tone={c.severity === "active" ? "danger" : "warning"}>{c.severity === "active" ? "Đang xung đột" : "Tiềm ẩn khi bật"}</StatusBadge></div>
                      <p className="mt-1 text-xs text-muted">Controller: {c.controller_names.join(", ")}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Modal>
          </div>
        )}
      </ApiState>
      <RuleDrawer id={f.rule || null} onClose={() => setF({ rule: null })} onSimulate={doSimulate} onRun={doRun} onMode={(r, m) => setModeChange({ rule: r, mode: m })} reloadKey={state.data} />
      <EvalModal out={evalOut} onClose={() => setEvalOut(null)} />
      <ConfirmDialog
        open={Boolean(modeChange)}
        onClose={() => setModeChange(null)}
        title={modeChange ? `Đổi chế độ: ${modeChange.rule.name}` : ""}
        tone={modeChange && (modeChange.mode === "active" || modeChange.mode === "canary") ? "warning" : "primary"}
        requireReason
        confirmLabel={modeChange?.mode === "active" ? "Bật tự động" : modeChange?.mode === "canary" ? "Bật canary" : modeChange?.mode === "disabled" ? "Tắt quy tắc" : "Chuyển về chạy bóng"}
        loading={patchMode.pending}
        description={modeChange ? (
          <div className="space-y-2">
            {modeChange.mode === "active" || modeChange.mode === "canary" ? (
              <>
                <p>Quy tắc sẽ được gửi lệnh thật qua cổng thực thi khi điều kiện đúng, trong giới hạn chính sách. {modeChange.mode === "canary" ? "Canary chỉ thực hiện trên một đối tượng mỗi lần chạy." : ""}</p>
                {modeChange.rule.activation_issues.length ? <Notice tone="danger" title="Chưa đủ điều kiện bật">{modeChange.rule.activation_issues.join("; ")}</Notice> : <p className="text-xs text-muted">Máy chủ sẽ kiểm tra lại chính sách, phạm vi và xung đột controller trước khi bật.</p>}
              </>
            ) : <p>Quy tắc sẽ không gửi lệnh nữa và nhả quyền controller trên các đối tượng.</p>}
          </div>
        ) : null}
        onConfirm={async (reason) => {
          if (!modeChange) return;
          const r = await patchMode.run(modeChange.rule, modeChange.mode, reason);
          if (r) {
            toast.push({ tone: "success", title: `Đã chuyển "${r.name}" sang ${r.mode_label}` });
            setModeChange(null);
            state.reload();
          } else if (patchMode.error) toast.push({ tone: "danger", title: "Chưa đổi được chế độ", detail: patchMode.error.message });
        }}
      />
    </>
  );
}

function GuardrailCard({ policy, canConfigure }: { policy: PolicySummaryDTO | null; canConfigure: boolean }) {
  return (
    <Card title="Ràng buộc và giới hạn (Guardrails)" subtitle={policy ? `Theo ${policy.name} (v${policy.policy_version}), là cấu hình chứ không phải quy tắc chung` : undefined} icon={<ShieldCheck className="h-5 w-5" />}>
      {policy ? (
        <>
          <KeyValue items={[
            { label: <span className="inline-flex items-center gap-2"><Gauge className="h-4 w-4 text-primary" />Giới hạn tăng ngân sách</span>, value: `≤ ${pct(policy.limits.max_delta_pct)}/lần` },
            { label: <span className="inline-flex items-center gap-2"><Activity className="h-4 w-4 text-primary" />Tăng tích luỹ trong cửa sổ</span>, value: `≤ ${pct(policy.limits.max_cumulative_delta_pct)}` },
            { label: <span className="inline-flex items-center gap-2"><Clock3 className="h-4 w-4 text-primary" />Thời gian chờ tối thiểu</span>, value: `≥ ${hoursText(policy.limits.cooldown_hours)}` },
            { label: <span className="inline-flex items-center gap-2"><Shield className="h-4 w-4 text-primary" />Ngân sách tối đa một chiến dịch</span>, value: `≤ ${vnd(policy.limits.max_daily_budget_minor)}/ngày` },
            { label: <span className="inline-flex items-center gap-2"><MinusCircle className="h-4 w-4 text-primary" />Khung giờ không chạy</span>, value: policy.limits.quiet_hours ? `${String(policy.limits.quiet_hours.start).padStart(2, "0")}:00 đến ${String(policy.limits.quiet_hours.end).padStart(2, "0")}:00` : "Không đặt" },
            { label: "Hành động được phép", value: <span className="text-xs">{policy.allowed_actions.length ? policy.allowed_actions.map((k) => ACTION_KIND_LABEL[k as ActionKind] ?? k).join(", ") : "Không có"}</span> },
            { label: "Phạm vi", value: `${policy.account_ids.length} tài khoản` }
          ]} />
          <p className="mt-2 text-xs text-muted">Nền tảng có thể chi vượt ngân sách ngày theo cơ chế riêng; đây là giới hạn mềm của hệ thống, không phải cam kết chặn chi tuyệt đối.</p>
        </>
      ) : <EmptyState title="Chưa có chính sách đang áp dụng" />}
      <div className="mt-3">
        {canConfigure ? <Link href="/automation/policies/new" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"><Sparkles className="h-4 w-4" />Thiết lập quyền tự động của AI</Link> : <p className="text-xs text-muted">Bạn chỉ có quyền xem chính sách.</p>}
      </div>
    </Card>
  );
}

function RuleBuilder({ data, onCreated }: { data: ListData; onCreated: (id: string) => void }) {
  const toast = useToast();
  const units = React.useMemo(() => Object.fromEntries(data.catalog.metrics.map((m) => [m.key, m.unit])), [data.catalog.metrics]);
  const policyMax = data.policy?.limits.max_delta_pct ?? 0.3;
  const [name, setName] = React.useState("");
  const [conds, setConds] = React.useState<CondState[]>(DEFAULT_CONDS);
  const [action, setAction] = React.useState("UPDATE_DAILY_BUDGET");
  const [change, setChange] = React.useState("-15");
  const [maxDelta, setMaxDelta] = React.useState(String(Math.min(20, Math.round(policyMax * 100))));
  const [cooldown, setCooldown] = React.useState(24);
  const [guard, setGuard] = React.useState("");
  const [targets, setTargets] = React.useState<string[]>([]);
  const [provider, setProvider] = React.useState("");
  const [check, setCheck] = React.useState<{ ok: boolean; errors: string[]; policy_errors: string[]; conflicts: { target_name: string | null; controller_names: string[] }[] } | null>(null);
  const act = data.catalog.actions.find((a) => a.kind === action);
  const body = () => ({
    name: name.trim(),
    conditions: conds.map((c) => toDsl(c, units)),
    action: { kind: action, ...(act?.budget ? { change_pct: Number(change.replace(",", ".")) / 100, max_delta_pct: Number(maxDelta) / 100 } : {}), ...(act?.budget && guard ? { max_daily_budget_minor: guard.replace(/\D/g, "") } : {}) },
    targets,
    cooldown_hours: cooldown
  });
  React.useEffect(() => setCheck(null), [name, conds, action, change, maxDelta, cooldown, guard, targets]);
  const validate = useAction(async (_k: string) => (await api.post<{ ok: boolean; errors: string[]; policy_errors: string[]; conflicts: { target_name: string | null; controller_names: string[] }[] }>("/automation-rules/validate", body())).data);
  const create = useAction(async (key: string) => (await api.post<{ id: string; mode_label: string }>("/automation-rules", body(), key)).data);
  const update = (id: number, patch: Partial<CondState>) => setConds((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const opts = data.target_options.filter((t) => !provider || t.provider === provider);
  const createReason = !data.can_manage ? "Bạn không có quyền tạo quy tắc" : name.trim().length < 3 ? "Đặt tên quy tắc (ít nhất 3 ký tự)" : !targets.length ? "Chọn ít nhất một chiến dịch" : !conds.length ? "Cần ít nhất một điều kiện" : null;

  return (
    <Card title="Trình tạo quy tắc" subtitle="Chỉ dùng chỉ số, toán tử và hành động trong danh sách cho phép; không chạy mã tuỳ ý. Quy tắc mới luôn chạy bóng." icon={<Wand2 className="h-5 w-5" />}>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[{ k: "KHI", t: "Khi thoả điều kiện" }, { k: "VÀ", t: "Và điều kiện dữ liệu bổ sung" }, { k: "THÌ", t: "Thực hiện hành động" }].map((x) => (
          <div key={x.k} className="rounded-lg border border-primary/30 bg-primary-soft px-4 py-2.5"><p className="text-sm font-bold text-navy">{x.k}</p><p className="text-xs text-muted">{x.t}</p></div>
        ))}
      </div>
      <div className="space-y-2.5">
        {conds.map((c, i) => {
          const [k, key] = c.kind.split(":");
          const unit = k === "metric" ? units[key] : null;
          return (
            <div key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
              <span className="w-12 shrink-0 rounded bg-primary-soft py-1 text-center text-xs font-bold text-primary">{i === 0 ? "KHI" : "VÀ"}</span>
              <label className="sr-only" htmlFor={`cond-${c.id}`}>Điều kiện {i + 1}</label>
              <Select id={`cond-${c.id}`} className="w-56" value={c.kind} onChange={(e) => update(c.id, { kind: e.target.value })}>
                <optgroup label="Chỉ số">{data.catalog.metrics.map((m) => <option key={m.key} value={`metric:${m.key}`}>{m.label}</option>)}</optgroup>
                <optgroup label="Điều kiện dữ liệu">{data.catalog.gates.map((g) => <option key={g.type} value={`gate:${g.type}`}>{g.label}</option>)}</optgroup>
              </Select>
              {k === "metric" ? (
                <>
                  <label className="sr-only" htmlFor={`op-${c.id}`}>Toán tử</label>
                  <Select id={`op-${c.id}`} className="w-36" value={c.op} onChange={(e) => update(c.id, { op: e.target.value })}>{data.catalog.operators.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</Select>
                  <Input aria-label="Giá trị" className="w-36" inputMode="decimal" value={c.value} onChange={(e) => update(c.id, { value: e.target.value })} suffix={unit === "money" ? "đ" : unit === "ratio" ? "%" : undefined} placeholder={unit === "money" ? "120000" : unit === "ratio" ? "1,2" : "10"} />
                  {c.op === "between" ? <Input aria-label="Giá trị thứ hai" className="w-32" value={c.value2} onChange={(e) => update(c.id, { value2: e.target.value })} suffix={unit === "money" ? "đ" : unit === "ratio" ? "%" : undefined} /> : null}
                  <label className="sr-only" htmlFor={`win-${c.id}`}>Cửa sổ dữ liệu</label>
                  <Select id={`win-${c.id}`} className="w-28" value={String(c.window_days)} onChange={(e) => update(c.id, { window_days: Number(e.target.value) })}>{WINDOWS.map((w) => <option key={w} value={w}>{w} ngày</option>)}</Select>
                </>
              ) : key === "data_fresh" ? (
                <Input aria-label="Tuổi dữ liệu tối đa" className="w-32" inputMode="numeric" value={c.hours} onChange={(e) => update(c.id, { hours: e.target.value })} suffix="giờ" />
              ) : key === "min_observations" ? (
                <>
                  <label className="sr-only" htmlFor={`obs-${c.id}`}>Loại quan sát</label>
                  <Select id={`obs-${c.id}`} className="w-44" value={c.obs} onChange={(e) => update(c.id, { obs: e.target.value })}>{data.catalog.observation_metrics.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</Select>
                  <Input aria-label="Số quan sát tối thiểu" className="w-28" inputMode="numeric" value={c.min} onChange={(e) => update(c.id, { min: e.target.value })} suffix="≥" />
                </>
              ) : key === "conversion_mature" ? (
                <Input aria-label="Số ngày trưởng thành" className="w-32" inputMode="numeric" value={c.days} onChange={(e) => update(c.id, { days: e.target.value })} suffix="ngày" />
              ) : key === "capacity_available" ? (
                <Input aria-label="Năng lực còn lại tối thiểu" className="w-32" inputMode="numeric" value={c.ratio} onChange={(e) => update(c.id, { ratio: e.target.value })} suffix="%" />
              ) : <span className="text-xs text-muted">Không cần tham số</span>}
              <button type="button" className="ml-auto rounded p-1.5 text-muted hover:bg-subtle hover:text-danger" aria-label={`Xoá điều kiện ${i + 1}`} onClick={() => setConds((cs) => cs.filter((x) => x.id !== c.id))}><MinusCircle className="h-4 w-4" /></button>
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary-soft/40 p-2">
          <span className="w-12 shrink-0 rounded bg-primary py-1 text-center text-xs font-bold text-white">THÌ</span>
          <label className="sr-only" htmlFor="rule-action">Hành động</label>
          <Select id="rule-action" className="w-64" value={action} onChange={(e) => setAction(e.target.value)}>
            {data.catalog.actions.map((a) => <option key={a.kind} value={a.kind} disabled={!a.allowed_by_policy}>{a.label}{a.allowed_by_policy ? "" : " (chính sách chưa cho phép)"}</option>)}
          </Select>
          {act?.budget ? <Input aria-label="Mức thay đổi ngân sách" className="w-32" inputMode="decimal" value={change} onChange={(e) => setChange(e.target.value)} suffix="%" /> : <span className="text-xs text-muted">Tạm dừng đối tượng khi điều kiện đúng</span>}
        </div>
        <Button size="sm" variant="link" icon={<Plus className="h-4 w-4" />} onClick={() => setConds((cs) => [...cs, newCond("gate:conversion_mature")])} disabledReason={conds.length >= 12 ? "Tối đa 12 điều kiện" : null}>Thêm điều kiện</Button>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-3 border-t border-border pt-4 md:grid-cols-3">
        <Field label="Giới hạn tăng/giảm mỗi lần" hint={`Chính sách cho tăng tối đa ${pct(policyMax)}/lần`} htmlFor="rule-maxdelta">
          <Select id="rule-maxdelta" value={maxDelta} disabled={!act?.budget} onChange={(e) => setMaxDelta(e.target.value)}>
            {[5, 10, 15, 20, 25, 30, 40, 50].map((v) => <option key={v} value={v} disabled={v / 100 > policyMax + 1e-9 && Number(change) > 0}>Tối đa {v}%</option>)}
          </Select>
        </Field>
        <Field label="Thời gian chờ giữa 2 lần chạy" htmlFor="rule-cooldown">
          <Select id="rule-cooldown" value={String(cooldown)} onChange={(e) => setCooldown(Number(e.target.value))}>{COOLDOWNS.map((h) => <option key={h} value={h}>{hoursText(h)}</option>)}</Select>
        </Field>
        <Field label="Trần ngân sách ngày của quy tắc" hint={`Không vượt ${vnd(data.policy?.limits.max_daily_budget_minor)} của chính sách`} htmlFor="rule-guard">
          <Input id="rule-guard" inputMode="numeric" disabled={!act?.budget} value={guard} onChange={(e) => setGuard(e.target.value)} placeholder="Để trống = theo chính sách" suffix="đ" />
        </Field>
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        <Field label="Tên quy tắc" required htmlFor="rule-name"><Input id="rule-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: Giảm ngân sách khi chi phí lead đạt cao" /></Field>
        <Field label="Nền tảng" htmlFor="rule-provider">
          <Select id="rule-provider" value={provider} onChange={(e) => setProvider(e.target.value)}><option value="">Mọi nền tảng</option><option value="meta">Meta</option><option value="tiktok">TikTok</option><option value="google">Google</option></Select>
        </Field>
      </div>
      <fieldset className="mt-3">
        <legend className="mb-1 text-sm font-semibold text-navy">Phạm vi: chọn chiến dịch ({targets.length} đã chọn)</legend>
        <div className="max-h-52 overflow-y-auto rounded-lg border border-border">
          {opts.map((o) => {
            const on = targets.includes(o.id);
            return (
              <label key={o.id} className="flex cursor-pointer flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-sm last:border-b-0 hover:bg-subtle">
                <input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={on} onChange={() => setTargets((t) => (on ? t.filter((x) => x !== o.id) : [...t, o.id]))} />
                <PlatformIcon provider={o.provider} size={16} />
                <span className="font-medium text-navy">{o.name}</span>
                <span className="text-xs text-muted">{o.account_name} · {o.daily_budget_minor ? `${money(o.daily_budget_minor)}/ngày` : "không có ngân sách ngày"}</span>
                {!o.in_policy_scope ? <StatusBadge tone="warning">Ngoài phạm vi chính sách</StatusBadge> : null}
                {o.automation_owner && o.automation_owner !== "human" ? <StatusBadge tone="neutral">Controller: {o.automation_owner}</StatusBadge> : null}
                {o.experiment_lock_id ? <StatusBadge tone="info">Khoá thử nghiệm</StatusBadge> : null}
              </label>
            );
          })}
        </div>
      </fieldset>
      {check ? (
        <div className="mt-3 space-y-2">
          {check.ok && !check.conflicts.length ? <Notice tone="success" title="Quy tắc hợp lệ">Không có lỗi DSL, chính sách hay xung đột controller.</Notice> : null}
          {check.errors.length ? <Notice tone="danger" title="Lỗi định nghĩa">{check.errors.join("; ")}</Notice> : null}
          {check.policy_errors.length ? <Notice tone="danger" title="Chính sách không cho phép">{check.policy_errors.join("; ")}</Notice> : null}
          {check.conflicts.length ? <Notice tone="warning" title="Xung đột controller khi bật">{check.conflicts.map((c) => `${c.target_name}: ${c.controller_names.join(", ")}`).join("; ")}. Có thể tạo ở chế độ chạy bóng, nhưng chưa bật được tới khi xử lý.</Notice> : null}
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button icon={<Shield className="h-4 w-4" />} loading={validate.pending} disabledReason={!targets.length ? "Chọn ít nhất một chiến dịch" : name.trim().length < 3 ? "Đặt tên quy tắc" : null} onClick={async () => {
          const r = await validate.run();
          if (r) setCheck(r);
          else if (validate.error) toast.push({ tone: "danger", title: "Dữ liệu quy tắc chưa hợp lệ", detail: Object.values(validate.error.fieldErrors ?? {}).join("; ") || validate.error.message });
        }}>Kiểm tra quy tắc</Button>
        <Button variant="primary" icon={<Plus className="h-4 w-4" />} loading={create.pending} disabledReason={createReason} onClick={async () => {
          const r = await create.run();
          if (r) {
            toast.push({ tone: "success", title: "Đã tạo quy tắc ở chế độ chạy bóng", detail: "Chạy thử để có bằng chứng trước khi bật." });
            setName("");
            setTargets([]);
            setConds(DEFAULT_CONDS());
            onCreated(r.id);
          } else if (create.error) toast.push({ tone: "danger", title: "Chưa tạo được quy tắc", detail: create.error.message });
        }}>Tạo quy tắc (chạy bóng)</Button>
      </div>
    </Card>
  );
}

function RuleDrawer({ id, onClose, onSimulate, onRun, onMode, reloadKey }: { id: string | null; onClose: () => void; onSimulate: (r: { id: string; name: string }) => void; onRun: (r: { id: string; name: string }) => void; onMode: (r: RuleDTO, mode: string) => void; reloadKey: unknown }) {
  const st = useApi<RuleDetail>(id ? `/automation-rules/${id}` : null);
  const reload = st.reload;
  React.useEffect(() => {
    if (id) reload();
  }, [reloadKey, id, reload]);
  const r = st.data;
  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={r?.name ?? "Chi tiết quy tắc"} width={620}
      footer={r ? (
        <>
          <Button icon={<Play className="h-4 w-4" />} onClick={() => onSimulate(r)}>Chạy thử</Button>
          <Button variant="primary" icon={<Zap className="h-4 w-4" />} disabledReason={r.can_run_reason} onClick={() => onRun(r)}>Chạy thật</Button>
        </>
      ) : null}
    >
      <ApiState state={st} skeletonRows={8}>
        {(d) => (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2"><RuleModeBadge mode={d.mode} label={d.mode_label} /><span className="text-xs text-muted">Phiên bản {d.version} · {d.run_count} lần chạy</span></div>
            {d.blocked_reason ? <Notice tone="danger" title="Quy tắc đang bị chặn">{d.blocked_reason}</Notice> : null}
            <section>
              <h3 className="mb-1.5 font-bold text-navy">Điều kiện</h3>
              <ol className="space-y-1.5">{d.conditions.map((c, i) => <li key={i} className="flex gap-2"><span className="w-10 shrink-0 text-xs font-bold text-primary">{i === 0 ? "KHI" : "VÀ"}</span><span>{c.label}</span></li>)}</ol>
              <p className="mt-1.5 flex gap-2"><span className="w-10 shrink-0 text-xs font-bold text-primary">THÌ</span><span className="font-semibold">{d.action.label}{d.action.max_delta_pct ? ` (tối đa ${pct(d.action.max_delta_pct)}/lần)` : ""}{d.action.max_daily_budget_minor ? `, trần ${vnd(d.action.max_daily_budget_minor)}/ngày` : ""}</span></p>
              <p className="mt-1 text-xs text-muted">Thời gian chờ {hoursText(d.cooldown_hours)} giữa hai lần thực hiện trên cùng đối tượng.</p>
            </section>
            <section>
              <h3 className="mb-1.5 font-bold text-navy">Đối tượng</h3>
              <ul className="divide-y divide-border rounded-lg border border-border">
                {d.targets.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    {t.provider ? <PlatformIcon provider={t.provider} size={16} /> : null}
                    <span className="font-medium text-navy">{t.name ?? t.id}</span>
                    <span className="text-xs text-muted">{t.account_name} · {t.daily_budget_minor ? `${money(t.daily_budget_minor)}/ngày` : "N/A"}</span>
                    {t.in_policy_scope === false ? <StatusBadge tone="warning">Ngoài phạm vi chính sách</StatusBadge> : null}
                    {t.automation_owner && t.automation_owner !== "human" ? <StatusBadge tone={t.automation_owner === `rule:${d.id}` ? "success" : "neutral"}>{t.automation_owner === `rule:${d.id}` ? "Quy tắc này đang điều khiển" : `Controller: ${t.automation_owner}`}</StatusBadge> : null}
                    {t.experiment_lock_id ? <StatusBadge tone="info">Khoá thử nghiệm {t.experiment_lock_id}</StatusBadge> : null}
                  </li>
                ))}
              </ul>
            </section>
            {d.activation_issues.length && d.mode !== "canary" && d.mode !== "active" ? <Notice tone="warning" title="Điều kiện để bật canary hoặc tự động">{d.activation_issues.join("; ")}</Notice> : null}
            {d.can_manage ? (
              <section className="flex flex-wrap gap-2">
                {d.mode !== "shadow" ? <Button size="sm" onClick={() => onMode(d, "shadow")}>Chuyển về chạy bóng</Button> : null}
                {d.mode !== "canary" ? <Button size="sm" variant="warning" disabledReason={d.activation_issues.length ? d.activation_issues[0] : null} onClick={() => onMode(d, "canary")}>Bật canary</Button> : null}
                {d.mode !== "active" ? <Button size="sm" variant="warning" disabledReason={d.activation_issues.length ? d.activation_issues[0] : null} onClick={() => onMode(d, "active")}>Bật tự động</Button> : null}
                {d.mode !== "disabled" ? <Button size="sm" variant="ghost" onClick={() => onMode(d, "disabled")}>Tắt quy tắc</Button> : null}
              </section>
            ) : <p className="text-xs text-muted">Bạn chỉ có quyền xem quy tắc.</p>}
            <section>
              <h3 className="mb-1.5 font-bold text-navy">Lịch sử chạy</h3>
              {d.runs.length ? (
                <ul className="space-y-2">
                  {d.runs.map((x) => (
                    <li key={x.id} className="rounded-lg border border-border p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-muted">{dateTime(x.occurred_at)} · {x.mode === "shadow" ? "chạy bóng" : x.mode} · {x.target_name ?? x.target_id}</span><RunResultBadge result={x.result} label={x.result_label} /></div>
                      {x.reasons.length ? <p className="mt-1 text-xs">{x.reasons.join("; ")}</p> : null}
                      {x.action_plan_id ? <Link href={`/operations?plan=${x.action_plan_id}`} className="mt-1 inline-block text-xs font-semibold text-primary hover:underline">Lệnh {x.action_plan_id}{x.plan_state ? ` (${x.plan_state})` : ""}</Link> : null}
                    </li>
                  ))}
                </ul>
              ) : <EmptyState title="Chưa chạy lần nào" description="Bấm Chạy thử để xem quyết định dự kiến trên dữ liệu hiện tại." />}
            </section>
          </div>
        )}
      </ApiState>
    </Drawer>
  );
}

function EvalModal({ out, onClose }: { out: { title: string; data: EvalResult } | null; onClose: () => void }) {
  if (!out) return null;
  const d = out.data;
  return (
    <Modal open onClose={onClose} title={out.title} size="lg" footer={<Button onClick={onClose}>Đóng</Button>}>
      <Notice tone={d.mutated === false ? "info" : d.acted ? "warning" : "info"} title={d.mutated === false ? "Không gửi lệnh" : d.acted ? `${d.acted} lệnh đã vào hàng đợi` : "Không có lệnh mới"}>{d.note_vi}</Notice>
      {d.revalidated_queue?.some((x) => x.blocked) ? <Notice className="mt-2" tone="warning" title="Lệnh cũ đã bị chặn trước khi gửi">{d.revalidated_queue.filter((x) => x.blocked).map((x) => `${x.operation_id}: ${x.reasons.join("; ")}`).join(" | ")}</Notice> : null}
      <ul className="mt-3 space-y-3">
        {d.results.map((r) => (
          <li key={r.target_id} className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-semibold text-navy">{r.provider ? <PlatformIcon provider={r.provider} size={16} /> : null}{r.target_name ?? r.target_id}</span>
              <RunResultBadge result={r.result} label={r.result_label} />
            </div>
            {r.reasons.length ? <p className="mt-1 text-xs text-text">{r.reasons.join("; ")}</p> : null}
            {r.conditions?.length ? <div className="mt-2"><CheckList items={r.conditions.map((c) => ({ ok: c.passed === true, label: c.label, detail: c.passed === null ? `Chưa xác định (N/A): ${c.observed}` : `Thực tế: ${c.observed}` }))} /></div> : null}
            {r.proposed ? <div className="mt-2"><ApprovalDiff before={r.proposed.before.daily_budget_minor !== undefined ? `${money(String(r.proposed.before.daily_budget_minor))}/ngày` : String(r.proposed.before.status ?? "")} after={r.proposed.desired.daily_budget_minor !== undefined ? `${money(String(r.proposed.desired.daily_budget_minor))}/ngày` : "Tạm dừng"} beforeLabel="Hiện tại" afterLabel="Dự kiến" /></div> : null}
            {r.context?.sources?.length ? <p className="mt-2 text-[11px] text-muted">Nguồn: {r.context.sources.map((s) => `${s.name} ${s.age_hours === null ? "chưa đồng bộ" : `${s.age_hours} giờ`}${s.stale ? " (chưa đạt)" : ""}`).join(" · ")}{r.context.window ? ` · cửa sổ ${r.context.window.days} ngày đến ${r.context.window.end}` : ""}</p> : null}
            {r.action_plan_id ? <Link href={`/operations?plan=${r.action_plan_id}`} className="mt-1 inline-block text-xs font-semibold text-primary hover:underline">Theo dõi lệnh {r.action_plan_id}</Link> : null}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
