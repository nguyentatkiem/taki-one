"use client";
/**
 * S07 KPI và năng lực triển khai (docs/spec/ui/SEO_07.jpg). Mục tiêu có baseline, target, kỳ, giả định có version;
 * kịch bản hiển thị công thức và giả định riêng theo đơn vị; vượt công suất báo ràng buộc, không tự tăng công suất
 * hay ngân sách; người tạo không tự duyệt; không có mục tiêu thứ hạng/TOP. Biểu đồ tách theo đơn vị (giờ).
 */
import * as React from "react";
import { Calculator, CheckCircle2, ClipboardCheck, Pencil, Plus, Send, Target, Users } from "lucide-react";
import { AuditTimeline, Button, Card, Checkbox, DataTable, EmptyState, Field, HBarCompare, Input, KeyValue, MetricCard, Modal, Notice, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import type { RatioResult } from "@taki/domain";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApiError, api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money, number, percent, signedPercent } from "@/lib/format";
import { GOAL_STATUS, ROLE_LABEL, vnDate } from "@/components/g1-common";

interface RoleRow { role: string; demand_hours: number; backlog_hours: number; scenario_hours: number; capacity_hours: number | null; over: boolean; gap_hours: number | null; articles_capacity: number | null; tracked: boolean; note: string | null }
interface WorkItem { id: string; title: string; role: string; estimate_hours: number; due_date: string | null; state: string; owner_name: string | null; kind: string }
interface Sim {
  month: string; scenario: { articles: number; hours_per_article: { writer: number; editor: number; expert: number }; source: string }; roles: RoleRow[]; bottlenecks: string[]; articles_capacity: number | null;
  tasks_needing_review: WorkItem[]; backlog: WorkItem[]; decomposition: { revenue_target_minor: string; currency: string; aov_minor?: string; close_rate?: number; orders_needed: number | null; qualified_leads_needed: number | null; formulas?: string[]; reason_null?: string; assumptions_note?: string } | null; warnings: string[]; policy: string;
}
interface Goal {
  id: string; metric_key: string; label: string; unit: string; baseline: number | null; target: number; period_start: string; period_end: string; assumptions: string[]; dependencies: string[]; status: string; version: number;
  created_by: string; created_by_name: string; approved_by_name: string | null; approved_at: string | null; change: number | null; updated_at: string | null;
  revisions: { id: string; version: number; snapshot: Record<string, unknown>; author_name: string; created_at: string | null }[];
  can: { edit: boolean; submit: boolean; approve: boolean }; approve_blocker: string | null;
}
interface Data {
  month: string; months: string[]; goals: Goal[]; capacity: Sim;
  baseline: { cohort_month: string; valid_leads: number; qualified_leads: number; confirmed_orders: number; qualified_rate: RatioResult; close_rate: RatioResult; close_rate_unit: string; seo_cost: { by_currency: Record<string, string>; note: string | null } | null; source: string };
  can: { manage: boolean; approve: boolean; cost: boolean }; note: string;
}

function fmtValue(v: number | null, unit: string) {
  if (v === null) return "N/A";
  return unit === "VND" ? money(String(Math.round(v)), "VND") : `${number(v)} ${unit}`;
}

const PRESETS = [
  { metric_key: "qualified_leads_monthly", label: "Lead đủ chuẩn từ organic mỗi tháng", unit: "lead" },
  { metric_key: "attributed_net_revenue_monthly", label: "Doanh thu thuần phân bổ cho SEO mỗi tháng", unit: "VND" },
  { metric_key: "confirmed_orders_monthly", label: "Đơn xác nhận từ lead organic mỗi tháng", unit: "đơn" },
  { metric_key: "quality_pages_published", label: "Bài đạt cổng chất lượng được đăng mỗi tháng", unit: "bài" },
  { metric_key: "gsc_clicks_monthly", label: "Clicks GSC (Domain property) mỗi 28 ngày", unit: "click" }
];

export function GoalsScreen() {
  const toast = useToast();
  const [f, setF] = useUrlState({ month: "", id: "" });
  const state = useApi<Data>(`/goals${qs({ month: f.month || null })}`);
  const goals = state.data?.goals ?? [];
  const sel = goals.find((g) => g.id === f.id) ?? goals[0] ?? null;
  const month = state.data?.month ?? f.month;
  const [sim, setSim] = React.useState<Sim | null>(null);
  const [scenarioOpen, setScenarioOpen] = React.useState(false);
  const [approveOpen, setApproveOpen] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [capEdit, setCapEdit] = React.useState<RoleRow | null>(null);
  React.useEffect(() => setSim(null), [sel?.id, sel?.version, month]);
  const capacity = sim ?? state.data?.capacity ?? null;

  const simulate = useAction(async (_key, scenario?: Record<string, unknown>) => {
    if (!sel) return null;
    const r = await api.post<Sim>(`/goals/${sel.id}/simulate`, { month, ...(scenario ? { scenario } : {}) });
    setSim(r.data);
    toast.push({ tone: r.data.bottlenecks.length ? "warning" : "success", title: r.data.bottlenecks.length ? `Vượt công suất: ${r.data.bottlenecks.map((b) => ROLE_LABEL[b] ?? b).join(", ")}` : "Đủ năng lực cho kịch bản", detail: "Không tự tăng công suất hay ngân sách" });
    return r;
  });
  const submit = useAction(async (key) => {
    if (!sel) return null;
    const r = await api.post(`/goals/${sel.id}/submit`, { expected_version: sel.version }, key);
    toast.push({ tone: "success", title: "Đã gửi duyệt mục tiêu" });
    state.reload();
    return r;
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="KPI và năng lực triển khai"
        subtitle="Phân rã doanh thu mục tiêu thành lead, nội dung và nguồn lực cho dự án."
        actions={state.data ? (
          <Select aria-label="Tháng kế hoạch" value={month} onChange={(e) => setF({ month: e.target.value })} className="w-52">
            {state.data.months.map((m) => <option key={m} value={m}>Kế hoạch tháng {m.split("-").reverse().join("/")}</option>)}
          </Select>
        ) : null}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Baseline CRM tới ngày" />
      <ApiState state={state}>
        {(d) => (
          <>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="lg" icon={<Plus className="h-4 w-4" />} disabledReason={d.can.manage ? null : "Cần quyền quản lý mục tiêu"} onClick={() => setCreateOpen(true)}>Nhập KPI</Button>
              <Button size="lg" icon={<Calculator className="h-4 w-4" />} disabledReason={sel ? null : "Chọn một mục tiêu"} onClick={() => setScenarioOpen(true)}>Tính kịch bản</Button>
              <Button size="lg" icon={<Users className="h-4 w-4" />} loading={simulate.pending} disabledReason={sel ? null : "Chọn một mục tiêu"} onClick={() => void simulate.run()}>Kiểm tra nguồn lực</Button>
              <Button size="lg" variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={!sel ? "Chọn một mục tiêu" : sel.approve_blocker} onClick={() => setApproveOpen(true)}>Duyệt mục tiêu</Button>
            </div>
            {capacity?.bottlenecks.length ? <Notice tone="warning" title="Cần xử lý thiếu năng lực">{capacity.warnings.join(". ")}. Duyệt mục tiêu phải ghi nhận ràng buộc; hệ thống không tự tăng công suất.</Notice> : null}

            {goals.length ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {goals.slice(0, 4).map((g) => (
                  <MetricCard key={g.id} label={g.label} icon={<Target className="h-5 w-5" />} value={fmtValue(g.target, g.unit)} source={`Baseline ${fmtValue(g.baseline, g.unit)} · ${GOAL_STATUS[g.status]?.label ?? g.status}`} period={`${vnDate(g.period_start)} đến ${vnDate(g.period_end)}`} onClick={() => setF({ id: g.id })} className={sel?.id === g.id ? "border-primary ring-1 ring-primary" : undefined} />
                ))}
              </div>
            ) : <EmptyState title="Chưa có mục tiêu" description="Bấm Nhập KPI để thêm mục tiêu kinh doanh (không đặt mục tiêu thứ hạng)." />}

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <Card title="Giả định kinh doanh" subtitle="Đầu vào tính toán, có phiên bản" className="min-w-0">
                {sel ? (
                  <div className="space-y-3">
                    <p className="text-sm font-semibold text-navy">{sel.label} <span className="font-normal text-muted">(v{sel.version})</span></p>
                    {sel.assumptions.length ? <ul className="list-disc space-y-1 pl-5 text-sm">{sel.assumptions.map((a) => <li key={a}>{a}</li>)}</ul> : <p className="text-sm text-muted">Chưa ghi giả định.</p>}
                    {sel.dependencies.length ? <div><p className="text-xs font-semibold text-navy">Phụ thuộc</p><ul className="list-disc pl-5 text-sm">{sel.dependencies.map((x) => <li key={x}>{x}</li>)}</ul></div> : null}
                    <div className="rounded-md border border-border p-3">
                      <p className="mb-1 text-sm font-semibold text-navy">Tính toán phân rã mục tiêu</p>
                      {capacity?.decomposition ? capacity.decomposition.formulas ? (
                        <>
                          <KeyValue items={[
                            { label: "Doanh thu mục tiêu", value: money(capacity.decomposition.revenue_target_minor, "VND") },
                            { label: "Giá trị đơn (giả định)", value: money(capacity.decomposition.aov_minor ?? null, "VND") },
                            { label: "Tỷ lệ chốt (giả định)", value: percent(capacity.decomposition.close_rate ?? null, 0) },
                            { label: "Số đơn cần", value: `${number(capacity.decomposition.orders_needed)} đơn` },
                            { label: "Lead đủ chuẩn cần", value: `${number(capacity.decomposition.qualified_leads_needed)} lead` }
                          ]} />
                          <ul className="mt-2 space-y-1 text-xs text-muted">{capacity.decomposition.formulas.map((x) => <li key={x}>{x}</li>)}</ul>
                        </>
                      ) : <p className="text-sm text-muted">{capacity.decomposition.reason_null}</p> : <p className="text-sm text-muted">Bấm Tính kịch bản và nhập giá trị đơn trung bình, tỷ lệ chốt để phân rã. Không tự suy ra giả định.</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" icon={<Pencil className="h-3.5 w-3.5" />} disabledReason={sel.can.edit ? null : "Cần quyền quản lý mục tiêu"} onClick={() => setEditOpen(true)}>Sửa mục tiêu</Button>
                      <Button size="sm" icon={<Send className="h-3.5 w-3.5" />} loading={submit.pending} disabledReason={sel.can.submit ? null : sel.status !== "draft" ? "Chỉ gửi duyệt mục tiêu nháp" : "Cần quyền quản lý mục tiêu"} onClick={() => void submit.run()}>Gửi duyệt</Button>
                    </div>
                  </div>
                ) : <EmptyState title="Chọn một mục tiêu" />}
              </Card>

              <Card title="KPI triển khai SEO" subtitle="Baseline, target và chênh lệch theo từng đơn vị" className="min-w-0">
                <DataTable<Goal>
                  columns={[
                    { key: "label", header: "Chỉ số", cell: (g) => <span className="block min-w-[140px] font-medium text-navy">{g.label}</span> },
                    { key: "baseline", header: "Baseline", align: "right", cell: (g) => fmtValue(g.baseline, g.unit) },
                    { key: "target", header: "Mục tiêu", align: "right", cell: (g) => <span className="font-semibold">{fmtValue(g.target, g.unit)}</span> },
                    { key: "change", header: "Chênh", align: "right", cell: (g) => (g.change === null ? "N/A" : <span className="text-success">{signedPercent(g.change)}</span>) },
                    { key: "status", header: "Trạng thái", cell: (g) => <StatusBadge tone={GOAL_STATUS[g.status]?.tone ?? "neutral"}>{GOAL_STATUS[g.status]?.label ?? g.status}</StatusBadge> }
                  ] as Column<Goal>[]}
                  rows={goals}
                  rowKey={(g) => g.id}
                  onRowClick={(g) => setF({ id: g.id })}
                  dense
                  caption="Mục tiêu KPI"
                  empty={<EmptyState title="Chưa có mục tiêu" />}
                  mobileCard={(g) => <div><p className="font-semibold text-navy">{g.label}</p><p className="text-xs text-muted">{fmtValue(g.baseline, g.unit)} → {fmtValue(g.target, g.unit)} · {GOAL_STATUS[g.status]?.label}</p></div>}
                />
                <div className="mt-3 rounded-md border border-border p-3 text-sm">
                  <p className="font-semibold text-navy">Baseline CRM cohort {d.baseline.cohort_month}</p>
                  <KeyValue items={[
                    { label: "Lead hợp lệ", value: number(d.baseline.valid_leads) },
                    { label: "Lead đủ chuẩn", value: `${number(d.baseline.qualified_leads)} (${d.baseline.qualified_rate.value === null ? "N/A" : percent(d.baseline.qualified_rate.value)})` },
                    { label: "Đơn xác nhận", value: `${number(d.baseline.confirmed_orders)} (tỷ lệ chốt ${d.baseline.close_rate.value === null ? "N/A" : percent(d.baseline.close_rate.value)})` },
                    { label: "Chi phí SEO phân bổ", value: d.baseline.seo_cost ? Object.entries(d.baseline.seo_cost.by_currency).map(([c, v]) => money(v, c)).join(" · ") || "N/A" : "Không có quyền xem chi phí" }
                  ]} />
                  <p className="mt-1 text-xs text-muted">{d.baseline.source}. Tỷ lệ chốt = {d.baseline.close_rate_unit}.{d.baseline.seo_cost?.note ? ` ${d.baseline.seo_cost.note}.` : ""}</p>
                </div>
              </Card>

              <Card title="Năng lực nội dung và khối lượng" subtitle={`Tháng ${month.split("-").reverse().join("/")} · writer, editor, chuyên gia tính riêng`} className="min-w-0">
                {capacity ? (
                  <div className="space-y-3">
                    <ul className="space-y-2">
                      {capacity.roles.map((r) => (
                        <li key={r.role} className={`rounded-md border p-2.5 text-sm ${r.over ? "border-warning/50 bg-warning-soft" : "border-border"}`}>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-navy">{ROLE_LABEL[r.role] ?? r.role}</span>
                            <span className="flex items-center gap-2">
                              <span className="tabular-nums">{number(r.demand_hours, 1)} / {r.capacity_hours === null ? "N/A" : number(r.capacity_hours)} giờ</span>
                              {r.over ? <StatusBadge tone="warning">Vượt {r.gap_hours === null ? "" : `${number(r.gap_hours, 1)} giờ`}</StatusBadge> : r.tracked ? <StatusBadge tone="success">Đủ</StatusBadge> : <StatusBadge tone="neutral">Chỉ theo dõi</StatusBadge>}
                              {r.tracked ? <Button size="sm" variant="ghost" aria-label={`Sửa năng lực ${ROLE_LABEL[r.role] ?? r.role}`} icon={<Pencil className="h-3.5 w-3.5" />} disabledReason={d.can.manage ? null : "Cần quyền quản lý mục tiêu"} onClick={() => setCapEdit(r)} /> : null}
                            </span>
                          </div>
                          <p className="text-xs text-muted">Backlog {number(r.backlog_hours, 1)} giờ{r.scenario_hours ? ` + kịch bản ${number(r.scenario_hours, 1)} giờ` : ""}{r.articles_capacity !== null ? ` · còn chứa ${r.articles_capacity} bài` : ""}{r.note ? ` · ${r.note}` : ""}</p>
                        </li>
                      ))}
                    </ul>
                    <HBarCompare
                      rows={capacity.roles.filter((r) => r.tracked).map((r) => ({ label: ROLE_LABEL[r.role] ?? r.role, values: [{ key: "demand", value: r.demand_hours, color: r.over ? "#a15c00" : "#0176D3", label: "Giờ cần" }, { key: "cap", value: r.capacity_hours ?? 0, color: "#c3cfdd", label: "Năng lực" }] }))}
                      format={(v) => `${number(v, 1)} giờ`}
                      summary={`Giờ cần so với năng lực theo vai trò tháng ${month}: ${capacity.roles.filter((r) => r.tracked).map((r) => `${ROLE_LABEL[r.role] ?? r.role} ${r.demand_hours}/${r.capacity_hours ?? "N/A"}`).join(", ")}`}
                    />
                    <KeyValue items={[
                      { label: "Khối lượng kịch bản", value: `${capacity.scenario.articles} bài/tháng (${capacity.scenario.source})` },
                      { label: "Năng lực biên tập", value: capacity.articles_capacity === null ? "N/A (thiếu kế hoạch năng lực)" : `${capacity.articles_capacity} bài/tháng` },
                      { label: "Giờ mỗi bài (giả định)", value: `writer ${capacity.scenario.hours_per_article.writer}, editor ${capacity.scenario.hours_per_article.editor}, chuyên gia ${capacity.scenario.hours_per_article.expert}` }
                    ]} />
                  </div>
                ) : null}
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <Card title="Việc cần editor hoặc chuyên gia" subtitle={`Đến hạn trong tháng ${month.split("-").reverse().join("/")}`} className="min-w-0">
                {capacity?.tasks_needing_review.length ? (
                  <ul className="divide-y divide-border">
                    {capacity.tasks_needing_review.map((w) => (
                      <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                        <span><span className="block font-medium text-navy">{w.title}</span><span className="block text-xs text-muted">{ROLE_LABEL[w.role] ?? w.role} · {number(w.estimate_hours, 1)} giờ · hạn {vnDate(w.due_date)} · {w.owner_name ?? "chưa giao"}</span></span>
                        <StatusBadge tone={w.state === "blocked" ? "danger" : "info"}>{w.state === "blocked" ? "Bị chặn" : w.state === "in_progress" ? "Đang làm" : "Kế hoạch"}</StatusBadge>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Không có việc cần editor/chuyên gia trong tháng" />}
              </Card>
              <Card title="Lịch sử phiên bản mục tiêu" subtitle="Bất biến: mỗi thay đổi tạo phiên bản mới" className="min-w-0">
                {sel?.revisions.length ? (
                  <AuditTimeline items={sel.revisions.map((r) => ({ at: dateTime(r.created_at), title: `v${r.version}: ${String(r.snapshot.change_note ?? r.snapshot.status ?? "")}`, actor: r.author_name, detail: `Baseline ${String(r.snapshot.baseline ?? "N/A")} → target ${String(r.snapshot.target ?? "N/A")} · ${String(r.snapshot.status ?? "")}` }))} />
                ) : <EmptyState title="Chưa có lịch sử" />}
                {sel ? <p className="mt-2 text-xs text-muted">Tạo bởi {sel.created_by_name}{sel.approved_by_name ? ` · duyệt bởi ${sel.approved_by_name} (${dateTime(sel.approved_at)})` : ""}</p> : null}
              </Card>
            </div>
            <Notice tone="info"><em>Lưu ý:</em> {d.note}.</Notice>
          </>
        )}
      </ApiState>

      <ScenarioModal open={scenarioOpen} goal={sel} onClose={() => setScenarioOpen(false)} pending={simulate.pending} onRun={async (s) => { const r = await simulate.run(s); if (r) setScenarioOpen(false); }} />
      <ApproveModal open={approveOpen} goal={sel} month={month} onClose={() => setApproveOpen(false)} onDone={() => { setApproveOpen(false); state.reload(); }} />
      <GoalFormModal open={createOpen} onClose={() => setCreateOpen(false)} onDone={(id) => { setCreateOpen(false); state.reload(); setF({ id }); }} />
      <GoalFormModal open={editOpen} goal={sel} onClose={() => setEditOpen(false)} onDone={() => { setEditOpen(false); state.reload(); }} />
      <CapacityModal row={capEdit} month={month} onClose={() => setCapEdit(null)} onDone={() => { setCapEdit(null); state.reload(); setSim(null); }} />
    </div>
  );
}

function ScenarioModal({ open, goal, onClose, onRun, pending }: { open: boolean; goal: Goal | null; onClose: () => void; onRun: (s: Record<string, unknown>) => void; pending: boolean }) {
  const [v, setV] = React.useState({ articles: "", writer: "8", editor: "2", expert: "1", revenue: "", aov: "", close: "" });
  React.useEffect(() => { if (open && goal) setV((x) => ({ ...x, articles: goal.unit === "bài" ? String(goal.target) : "", revenue: goal.unit === "VND" ? String(goal.target) : "" })); }, [open, goal]);
  const scenario: Record<string, unknown> = {
    ...(v.articles ? { articles: Math.max(0, Math.round(Number(v.articles))) } : {}),
    hours_per_article: { writer: Number(v.writer) || 0, editor: Number(v.editor) || 0, expert: Number(v.expert) || 0 },
    ...(v.revenue ? { revenue_target_minor: String(Math.round(Number(v.revenue))) } : {}),
    ...(v.aov ? { aov_minor: String(Math.round(Number(v.aov))) } : {}),
    ...(v.close ? { close_rate: Number(v.close) / 100 } : {})
  };
  const invalid = v.close && (Number(v.close) <= 0 || Number(v.close) > 100) ? "Tỷ lệ chốt trong (0; 100]%" : v.aov && Number(v.aov) <= 0 ? "Giá trị đơn phải lớn hơn 0" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Tính kịch bản: ${goal?.label ?? ""}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={invalid} onClick={() => onRun(scenario)}>Tính</Button></>}>
      <div className="space-y-4">
        <fieldset className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <legend className="col-span-full mb-1 text-sm font-semibold text-navy">Khối lượng nội dung (giờ)</legend>
          <Field label="Số bài/tháng" htmlFor="sc-a"><Input id="sc-a" type="number" min={0} value={v.articles} onChange={(e) => setV({ ...v, articles: e.target.value })} /></Field>
          <Field label="Giờ writer/bài" htmlFor="sc-w"><Input id="sc-w" type="number" min={0} step="0.5" value={v.writer} onChange={(e) => setV({ ...v, writer: e.target.value })} /></Field>
          <Field label="Giờ editor/bài" htmlFor="sc-e"><Input id="sc-e" type="number" min={0} step="0.5" value={v.editor} onChange={(e) => setV({ ...v, editor: e.target.value })} /></Field>
          <Field label="Giờ chuyên gia/bài" htmlFor="sc-x"><Input id="sc-x" type="number" min={0} step="0.5" value={v.expert} onChange={(e) => setV({ ...v, expert: e.target.value })} /></Field>
        </fieldset>
        <fieldset className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <legend className="col-span-full mb-1 text-sm font-semibold text-navy">Phân rã doanh thu (VND, giả định kinh doanh)</legend>
          <Field label="Doanh thu mục tiêu" htmlFor="sc-r"><Input id="sc-r" type="number" min={0} value={v.revenue} onChange={(e) => setV({ ...v, revenue: e.target.value })} suffix="đ" /></Field>
          <Field label="Giá trị đơn TB" htmlFor="sc-v"><Input id="sc-v" type="number" min={1} value={v.aov} onChange={(e) => setV({ ...v, aov: e.target.value })} suffix="đ" /></Field>
          <Field label="Tỷ lệ chốt" htmlFor="sc-c" hint="Đơn / lead đủ chuẩn cùng cohort"><Input id="sc-c" type="number" min={1} max={100} value={v.close} onChange={(e) => setV({ ...v, close: e.target.value })} suffix="%" /></Field>
        </fieldset>
        <p className="text-xs text-muted">Kịch bản chỉ tính, không ghi dữ liệu, không tự tăng công suất. Giả định kinh doanh tách khỏi dự báo thứ hạng.</p>
      </div>
    </Modal>
  );
}

function ApproveModal({ open, goal, month, onClose, onDone }: { open: boolean; goal: Goal | null; month: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [check, setCheck] = React.useState<Sim | null>(null);
  const [ack, setAck] = React.useState(false);
  const [note, setNote] = React.useState("");
  React.useEffect(() => {
    if (!open || !goal) return;
    setAck(false);
    setNote("");
    setCheck(null);
    api.post<Sim>(`/goals/${goal.id}/simulate`, { month }).then((r) => setCheck(r.data)).catch(() => setCheck(null));
  }, [open, goal, month]);
  const approve = useAction(async (key) => {
    if (!goal) return null;
    const r = await api.post(`/goals/${goal.id}/approve`, { expected_version: goal.version, month, ...(check?.bottlenecks.length ? { acknowledge_capacity_gap: ack, note } : note ? { note } : {}) }, key);
    toast.push({ tone: "success", title: "Đã duyệt mục tiêu", detail: "Không tự tăng ngân sách hay công suất" });
    onDone();
    return r;
  });
  const needAck = Boolean(check?.bottlenecks.length);
  return (
    <Modal open={open} onClose={onClose} title={`Duyệt mục tiêu: ${goal?.label ?? ""}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={approve.pending} disabledReason={!check ? "Đang kiểm tra nguồn lực" : needAck && (!ack || note.trim().length < 5) ? "Ghi nhận ràng buộc công suất và ghi chú hướng xử lý" : null} onClick={() => void approve.run()}>Duyệt phiên bản v{goal?.version}</Button></>}>
      {goal ? (
        <div className="space-y-3">
          <KeyValue items={[
            { label: "Mục tiêu", value: `${fmtValue(goal.baseline, goal.unit)} → ${fmtValue(goal.target, goal.unit)}` },
            { label: "Kỳ", value: `${vnDate(goal.period_start)} đến ${vnDate(goal.period_end)}` },
            { label: "Giả định", value: goal.assumptions.join("; ") || "Chưa ghi" },
            { label: "Người tạo", value: goal.created_by_name }
          ]} />
          {!check ? <p className="text-sm text-muted">Đang kiểm tra nguồn lực tháng {month}...</p> : needAck ? (
            <Notice tone="warning" title="Kịch bản vượt công suất">
              <ul className="list-disc pl-5">{check.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              <div className="mt-2"><Checkbox label="Tôi ghi nhận ràng buộc; không tự tăng công suất hay ngân sách" checked={ack} onChange={setAck} /></div>
            </Notice>
          ) : <Notice tone="success" title="Đủ năng lực theo kế hoạch tháng">Không có vai trò vượt công suất.</Notice>}
          <Field label="Ghi chú duyệt" htmlFor="ap-n" hint={needAck ? "Bắt buộc: hướng xử lý ràng buộc công suất" : "Không bắt buộc"}><Textarea id="ap-n" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <p className="text-xs text-muted">Mục tiêu là kế hoạch kinh doanh, không phải cam kết thứ hạng hay TOP.</p>
        </div>
      ) : null}
    </Modal>
  );
}

function GoalFormModal({ open, goal, onClose, onDone }: { open: boolean; goal?: Goal | null; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const editing = Boolean(goal);
  const blank = { metric_key: PRESETS[0].metric_key, label: PRESETS[0].label, unit: PRESETS[0].unit, baseline: "", target: "", period_start: "", period_end: "", assumptions: "", dependencies: "", change_note: "" };
  const [v, setV] = React.useState(blank);
  const [err, setErr] = React.useState<Record<string, string>>({});
  React.useEffect(() => {
    if (!open) return;
    setErr({});
    setV(goal ? { metric_key: goal.metric_key, label: goal.label, unit: goal.unit, baseline: goal.baseline === null ? "" : String(goal.baseline), target: String(goal.target), period_start: goal.period_start, period_end: goal.period_end, assumptions: goal.assumptions.join("\n"), dependencies: goal.dependencies.join("\n"), change_note: "" } : blank);
  }, [open, goal]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter((x) => x.length >= 2);
  const save = useAction(async (key) => {
    setErr({});
    try {
      if (goal) {
        const r = await api.patch(`/goals/${goal.id}`, { expected_version: goal.version, change_note: v.change_note, label: v.label, unit: v.unit, baseline: v.baseline === "" ? null : Number(v.baseline), target: Number(v.target), period_start: v.period_start, period_end: v.period_end, assumptions: lines(v.assumptions), dependencies: lines(v.dependencies) }, key);
        toast.push({ tone: "success", title: `Đã lưu phiên bản v${goal.version + 1}`, detail: goal.status === "approved" ? "Mục tiêu đã duyệt chuyển về nháp, cần duyệt lại" : undefined });
        onDone(goal.id);
        return r;
      }
      const r = await api.post<{ id: string }>("/goals", { metric_key: v.metric_key, label: v.label, unit: v.unit, baseline: v.baseline === "" ? null : Number(v.baseline), target: Number(v.target), period_start: v.period_start, period_end: v.period_end, assumptions: lines(v.assumptions), dependencies: lines(v.dependencies) }, key);
      toast.push({ tone: "success", title: "Đã tạo mục tiêu nháp", detail: "Người khác có quyền duyệt (Owner) sẽ duyệt" });
      onDone(r.data.id);
      return r;
    } catch (e) {
      setErr((e as ApiError).fieldErrors ?? {});
      throw e;
    }
  });
  const missing = !v.label.trim() || !v.target || !v.period_start || !v.period_end ? "Nhập chỉ số, target và kỳ" : editing && v.change_note.trim().length < 5 ? "Ghi lý do thay đổi" : null;
  return (
    <Modal open={open} onClose={onClose} title={editing ? `Sửa mục tiêu (v${goal?.version})` : "Nhập KPI"} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={missing} onClick={() => void save.run()}>{editing ? "Lưu phiên bản mới" : "Tạo mục tiêu"}</Button></>}>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {!editing ? (
          <Field label="Chỉ số" htmlFor="gf-k" className="md:col-span-2" hint="Không có chỉ số thứ hạng/TOP"><Select id="gf-k" value={v.metric_key} onChange={(e) => { const p = PRESETS.find((x) => x.metric_key === e.target.value)!; setV({ ...v, ...p }); }}>{PRESETS.map((p) => <option key={p.metric_key} value={p.metric_key}>{p.label}</option>)}</Select></Field>
        ) : null}
        <Field label="Tên hiển thị" htmlFor="gf-l" required error={err.label}><Input id="gf-l" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} /></Field>
        <Field label="Đơn vị" htmlFor="gf-u" required><Input id="gf-u" value={v.unit} onChange={(e) => setV({ ...v, unit: e.target.value })} /></Field>
        <Field label="Baseline" htmlFor="gf-b" hint="Để trống nếu chưa có dữ liệu (không điền 0)"><Input id="gf-b" type="number" min={0} value={v.baseline} onChange={(e) => setV({ ...v, baseline: e.target.value })} /></Field>
        <Field label="Target" htmlFor="gf-t" required error={err.target}><Input id="gf-t" type="number" min={0} value={v.target} onChange={(e) => setV({ ...v, target: e.target.value })} /></Field>
        <Field label="Từ ngày" htmlFor="gf-s" required error={err.period_start}><Input id="gf-s" type="date" value={v.period_start} onChange={(e) => setV({ ...v, period_start: e.target.value })} /></Field>
        <Field label="Đến ngày" htmlFor="gf-e" required error={err.period_end}><Input id="gf-e" type="date" value={v.period_end} onChange={(e) => setV({ ...v, period_end: e.target.value })} /></Field>
        <Field label="Giả định (mỗi dòng một giả định)" htmlFor="gf-a" className="md:col-span-2"><Textarea id="gf-a" rows={3} value={v.assumptions} onChange={(e) => setV({ ...v, assumptions: e.target.value })} /></Field>
        <Field label="Phụ thuộc (mỗi dòng một mục)" htmlFor="gf-d" className="md:col-span-2"><Textarea id="gf-d" rows={2} value={v.dependencies} onChange={(e) => setV({ ...v, dependencies: e.target.value })} /></Field>
        {editing ? <Field label="Lý do thay đổi" htmlFor="gf-n" required className="md:col-span-2" hint="Ghi vào lịch sử phiên bản bất biến"><Input id="gf-n" value={v.change_note} onChange={(e) => setV({ ...v, change_note: e.target.value })} /></Field> : null}
      </div>
    </Modal>
  );
}

function CapacityModal({ row, month, onClose, onDone }: { row: RoleRow | null; month: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [hours, setHours] = React.useState("");
  React.useEffect(() => { if (row) setHours(row.capacity_hours === null ? "" : String(row.capacity_hours)); }, [row]);
  const save = useAction(async (key) => {
    if (!row) return null;
    const r = await api.put("/capacity-plans", { month, role: row.role, hours_capacity: Math.max(0, Math.round(Number(hours))), expected_hours_capacity: row.capacity_hours }, key);
    toast.push({ tone: "success", title: `Đã cập nhật năng lực ${ROLE_LABEL[row.role] ?? row.role}`, detail: "Người dùng nhập; hệ thống không tự tăng công suất" });
    onDone();
    return r;
  });
  return (
    <Modal open={Boolean(row)} onClose={onClose} title={`Năng lực ${row ? ROLE_LABEL[row.role] ?? row.role : ""} tháng ${month}`} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<ClipboardCheck className="h-4 w-4" />} loading={save.pending} disabledReason={hours === "" || Number(hours) < 0 ? "Nhập số giờ" : null} onClick={() => void save.run()}>Lưu</Button></>}>
      <Field label="Giờ/tháng" htmlFor="cap-h" hint={`Hiện tại ${row?.capacity_hours ?? "chưa có"} giờ; cần ${row?.demand_hours ?? 0} giờ`}><Input id="cap-h" type="number" min={0} value={hours} onChange={(e) => setHours(e.target.value)} suffix="giờ" /></Field>
    </Modal>
  );
}
