"use client";
/**
 * M26 Hiệu suất và tải đội nhóm: việc hoàn thành/quá hạn/tổng (so kỳ trước), tỷ lệ đúng hạn theo hạn gốc kèm mẫu số,
 * tải theo người (chỉ quy ra % khi có ước lượng và năng lực đã xác nhận), cơ cấu theo trạng thái, xu hướng 3 kỳ, vướng mắc,
 * dữ liệu thiếu. CTA "Xem nguyên nhân". Không dùng số tin nhắn hay giờ online để đo hiệu suất.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Ban, CheckCircle2, CircleDashed, Clock3, ClipboardList, Gauge, Info, ListChecks, MessageSquareWarning, PlayCircle, Plus, Search, Users } from "lucide-react";
import { Button, Card, Drawer, EmptyState, Field, Input, LineChart, MetricCard, Modal, Notice, SegmentedControl, Select, StatusBadge, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dm, dmy } from "@/lib/format";
import { ApiState, MetaBar, PageHeader } from "./page";
import { Avatar, MemberPicker, PersonLabel, type MemberLite } from "./common";
import { PeriodSelect, num, pct } from "./g6-shared";

interface Stat { value: number; previous: number | null; change: number | null }
interface WorkloadRow { member: MemberLite; count: number; open_count: number; overdue_count: number; estimated_hours: number | null; capacity_hours: number | null; capacity_confirmed_at: string | null; percent: number | null; reason_null: string | null }
interface BlockerDto { id: string; title: string; description: string | null; related: { type: string; id: string; label: string; link: string | null } | null; status: string; status_label: string; overdue: boolean; owner: MemberLite | null; due_date: string | null; created_by: MemberLite | null; created_at: string; resolved_at: string | null; version: number }
interface TaskLite { id: string; code: string; title: string; due_at: string | null; original_due_at: string | null; assignee: MemberLite | null; status: string; status_label: string }
interface TeamView {
  departments: { id: string; code: string; name: string; mode: "detail" | "aggregate" }[];
  department: { id: string; code: string; name: string; head: MemberLite | null; member_count: number } | null;
  mode: "detail" | "aggregate";
  mode_note: string | null;
  period: { id: string; code: string; label: string; start_date: string; end_date: string; window: { from: string; to: string } };
  periods: { code: string; label: string }[];
  previous: { code: string; label: string } | null;
  as_of: string;
  stats: { completed: Stat; overdue: Stat; total: Stat; blocked: number };
  breakdown: { key: string; label: string; count: number; percent: number | null }[];
  on_time: { rate: number | null; rate_current_due: number | null; numerator: number; numerator_current_due: number; denominator: number; window: { from: string; to: string }; definition: string; excluded: { id: string; code: string | null; reason: string }[]; due_not_done: { count: number; items: TaskLite[]; hidden: number } };
  workload: { rows: WorkloadRow[]; hidden_reason: string | null; definition: string };
  trend: { code: string; label: string; completed: number; overdue: number; total: number; on_time_rate: number | null; denominator: number }[];
  blockers: BlockerDto[];
  goals_summary: { member: MemberLite | null; total: number | null; reason_null: string | null }[];
  missing: { key: string; text: string }[];
  definitions: Record<string, string>;
  notes: string[];
  can: { add_blocker: boolean; confirm_capacity: boolean; feedback: boolean };
}
interface CausesView { kind: string; items: (TaskLite & { days_overdue: number; blocked_reason: string | null; due_changed: boolean; project: { id: string; name: string | null } | null; link: string })[]; hidden_count: number; hidden_note: string | null; blockers: BlockerDto[] }

type Tab = "overview" | "tasks" | "workload" | "blockers";
const BUCKET_ICON: Record<string, { icon: React.ComponentType<{ className?: string }>; cls: string; color: string }> = {
  done: { icon: CheckCircle2, cls: "text-success", color: "var(--color-success)" },
  in_progress: { icon: PlayCircle, cls: "text-primary", color: "var(--color-primary)" },
  pending: { icon: CircleDashed, cls: "text-warning", color: "var(--color-warning)" },
  blocked: { icon: Ban, cls: "text-purple", color: "var(--color-purple)" },
  overdue: { icon: AlertTriangle, cls: "text-danger", color: "var(--color-danger)" }
};

export function TeamScreen() {
  const [url, setUrl] = useUrlState({ department_id: "", period: "", tab: "overview" });
  const state = useApi<TeamView>(`/performance/team${qs({ department_id: url.department_id || null, period: url.period || null })}`);
  useRealtime(["performance.updated", "task.updated", "resync"], () => state.reload());
  const [causes, setCauses] = React.useState<"overdue" | "blocked" | null>(null);
  const [addOpen, setAddOpen] = React.useState(false);
  const [fbOpen, setFbOpen] = React.useState(false);
  const tab = (["overview", "tasks", "workload", "blockers"].includes(url.tab) ? url.tab : "overview") as Tab;
  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader title="Hiệu suất đội nhóm" subtitle="Dựa trên mục tiêu, công việc đã nghiệm thu và năng lực đã xác nhận" />
      <ApiState state={state}>
        {(v) => !v.department ? (
          <Card><EmptyState icon={<Users className="h-6 w-6" />} title="Chưa có đội nhóm trong phạm vi của bạn" description="Màn này dành cho trưởng phòng (phòng mình phụ trách) và lãnh đạo có quyền xem xu hướng theo bộ phận." /></Card>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end gap-4">
              <Field label="Đội nhóm" htmlFor="g6-dept" className="min-w-[220px]">
                <Select id="g6-dept" value={v.department.id} onChange={(e) => setUrl({ department_id: e.target.value })}>
                  {v.departments.map((d) => <option key={d.id} value={d.id}>{d.name}{d.mode === "aggregate" ? " (tổng hợp)" : ""}</option>)}
                </Select>
              </Field>
              <Field label="Thời gian" htmlFor="g6-team-period"><PeriodSelect id="g6-team-period" value={v.period.code} periods={v.periods} onChange={(c) => setUrl({ period: c })} /></Field>
              <div className="ml-auto flex flex-wrap gap-2">
                <Button icon={<MessageSquareWarning className="h-4 w-4" />} onClick={() => setFbOpen(true)} disabledReason={v.can.feedback ? null : "Không có quyền"}>Phản hồi số liệu</Button>
                <Button variant="primary" icon={<Search className="h-4 w-4" />} onClick={() => setCauses("overdue")}>Xem nguyên nhân</Button>
              </div>
            </div>
            <Tabs<Tab> value={tab} onChange={(t) => setUrl({ tab: t === "overview" ? null : t })} tabs={[{ key: "overview", label: "Tổng quan" }, { key: "tasks", label: "Công việc" }, { key: "workload", label: "Khối lượng" }, { key: "blockers", label: "Vướng mắc (Blocker)", badge: v.blockers.filter((b) => b.status !== "resolved").length ? <StatusBadge tone="warning" icon={false}>{v.blockers.filter((b) => b.status !== "resolved").length}</StatusBadge> : undefined }]} />
            {v.mode_note ? <Notice tone="info">{v.mode_note}</Notice> : null}
            {tab === "overview" ? (
              <>
                <Tiles v={v} />
                <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                  <WorkloadCard v={v} compact />
                  <BreakdownCard v={v} onCauses={setCauses} />
                </div>
                <OnTimeCard v={v} />
                <BlockersCard v={v} reload={state.reload} onAdd={() => setAddOpen(true)} limit={5} />
                <MissingCard v={v} />
              </>
            ) : tab === "tasks" ? (
              <>
                <Tiles v={v} />
                <div className="grid gap-5 lg:grid-cols-2"><OnTimeCard v={v} /><BreakdownCard v={v} onCauses={setCauses} /></div>
                <TrendCard v={v} />
              </>
            ) : tab === "workload" ? (
              <>
                <WorkloadCard v={v} reload={state.reload} />
                <GoalsSummaryCard v={v} />
                <MissingCard v={v} />
              </>
            ) : (
              <BlockersCard v={v} reload={state.reload} onAdd={() => setAddOpen(true)} />
            )}
            <p className="flex items-center gap-2 text-xs text-muted"><Info className="h-4 w-4" aria-hidden />{v.notes.join(" ")}</p>
            <MetaBar meta={state.meta} onRefresh={state.reload} label="Số liệu tính đến" />
            <CausesDrawer kind={causes} onKind={setCauses} v={v} />
            <AddBlockerDialog open={addOpen} onClose={() => setAddOpen(false)} deptId={v.department.id} onDone={state.reload} />
            <TeamFeedbackDialog open={fbOpen} onClose={() => setFbOpen(false)} objectId={`${v.department.id}:${v.period.code}`} />
          </div>
        )}
      </ApiState>
    </div>
  );
}

function Tiles({ v }: { v: TeamView }) {
  const prevLabel = v.previous ? `so với ${v.previous.label.toLowerCase()}` : "so với kỳ trước";
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <MetricCard label="Công việc hoàn thành" value={num(v.stats.completed.value)} icon={<CheckCircle2 className="h-6 w-6" />} change={v.stats.completed.change} tone={v.stats.completed.change === null ? "neutral" : v.stats.completed.change >= 0 ? "good" : "bad"} changeLabel={prevLabel} definition={{ formula: v.definitions.completed, source: "Công việc đã nghiệm thu", na: "So sánh để trống khi kỳ trước không có việc hoàn thành", asOf: dmy(v.as_of) }} />
      <MetricCard label="Công việc quá hạn" value={num(v.stats.overdue.value)} icon={<Clock3 className="h-6 w-6" />} change={v.stats.overdue.change} tone={v.stats.overdue.change === null ? "neutral" : v.stats.overdue.change <= 0 ? "good" : "bad"} changeLabel={prevLabel} definition={{ formula: v.definitions.overdue, source: "Hạn hiện hành của công việc", na: "So sánh để trống khi kỳ trước không có việc quá hạn", asOf: dmy(v.as_of) }} />
      <MetricCard label="Tổng công việc" value={num(v.stats.total.value)} icon={<ClipboardList className="h-6 w-6" />} change={v.stats.total.change} tone="neutral" changeLabel={prevLabel} definition={{ formula: v.definitions.total, source: "Công việc của thành viên phòng", asOf: dmy(v.as_of) }} />
    </div>
  );
}

function WorkloadCard({ v, compact, reload }: { v: TeamView; compact?: boolean; reload?: () => void }) {
  const [capFor, setCapFor] = React.useState<WorkloadRow | null>(null);
  if (v.workload.hidden_reason) return <Card title="Khối lượng công việc theo người"><Notice tone="info">{v.workload.hidden_reason}</Notice></Card>;
  const rows = v.workload.rows;
  const maxCount = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Card title="Khối lượng công việc theo người" subtitle={compact ? "Tải % chỉ hiện khi có ước lượng và năng lực đã xác nhận" : v.workload.definition} actions={<StatusBadge tone="info" icon={false}>{v.period.label}</StatusBadge>}>
      {!rows.length ? <p className="text-sm text-muted">Phòng chưa có thành viên.</p> : compact ? (
        <ul className="space-y-3">
          {rows.slice(0, 6).map((r) => (
            <li key={r.member.id} className="grid grid-cols-[minmax(0,140px)_1fr_auto] items-center gap-3 text-sm">
              <span className="flex min-w-0 items-center gap-2"><Avatar member={r.member} size={28} /><span className="truncate font-semibold text-navy">{r.member.display_name}</span></span>
              <Bar r={r} maxCount={maxCount} />
              <span className="w-[110px] text-right text-[13px] tabular-nums text-text">{r.percent !== null ? `${pct(r.percent)} · ${r.count} việc` : `${r.count} công việc`}</span>
            </li>
          ))}
          {rows.length > 6 ? <li className="text-xs text-muted">và {rows.length - 6} người khác ở tab Khối lượng.</li> : null}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <caption className="sr-only">Tải công việc theo người</caption>
            <thead className="bg-table-head text-xs text-navy">
              <tr><th scope="col" className="px-3 py-2 text-left">Thành viên</th><th scope="col" className="px-3 py-2 text-right">Việc trong kỳ</th><th scope="col" className="px-3 py-2 text-right">Đang mở</th><th scope="col" className="px-3 py-2 text-right">Quá hạn</th><th scope="col" className="px-3 py-2 text-right">Giờ ước lượng</th><th scope="col" className="px-3 py-2 text-right">Năng lực (giờ)</th><th scope="col" className="w-[220px] px-3 py-2 text-left">Tải</th><th scope="col" className="px-3 py-2"><span className="sr-only">Thao tác</span></th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.member.id}>
                  <td className="px-3 py-2.5"><PersonLabel member={r.member} size={28} /></td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{r.count}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{r.open_count}</td>
                  <td className={cn("px-3 py-2.5 text-right tabular-nums", r.overdue_count ? "font-semibold text-danger" : "")}>{r.overdue_count}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{r.estimated_hours === null ? <span className="text-muted">Thiếu</span> : num(r.estimated_hours)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{r.capacity_hours === null ? <span className="text-muted">Chưa xác nhận</span> : num(r.capacity_hours)}</td>
                  <td className="px-3 py-2.5"><Bar r={r} maxCount={maxCount} />{r.percent === null ? <p className="mt-1 text-xs text-muted">{r.reason_null}</p> : <p className="mt-1 text-xs text-muted">{pct(r.percent)} năng lực</p>}</td>
                  <td className="px-3 py-2.5 text-right">{v.can.confirm_capacity ? <Button size="sm" onClick={() => setCapFor(r)}>Xác nhận năng lực</Button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <CapacityDialog row={capFor} period={v.period.code} periodLabel={v.period.label} onClose={() => setCapFor(null)} onDone={() => reload?.()} />
    </Card>
  );
}

function Bar({ r, maxCount }: { r: WorkloadRow; maxCount: number }) {
  if (r.percent !== null) {
    const over = r.percent > 1;
    return (
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-subtle" role="img" aria-label={`Tải ${pct(r.percent)} năng lực`}>
        <div className={cn("h-full rounded-full", over ? "bg-danger" : r.percent > 0.85 ? "bg-warning" : "bg-primary")} style={{ width: `${Math.min(1, r.percent) * 100}%` }} />
      </div>
    );
  }
  return (
    <div className="h-2.5 w-full overflow-hidden rounded-full bg-subtle" role="img" aria-label={`${r.count} công việc (chỉ có số việc)`} title="Chỉ có số việc: chưa đủ ước lượng hoặc năng lực để quy ra phần trăm">
      <div className="h-full rounded-full bg-border-strong" style={{ width: `${(r.count / maxCount) * 100}%` }} />
    </div>
  );
}

function CapacityDialog({ row, period, periodLabel, onClose, onDone }: { row: WorkloadRow | null; period: string; periodLabel: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [hours, setHours] = React.useState("");
  React.useEffect(() => { setHours(row?.capacity_hours ? String(row.capacity_hours) : ""); }, [row]);
  const act = useAction(async (key: string) => api.put("/performance/capacity", { member_id: row!.member.id, period, hours: Number(hours) }, key));
  const n = Number(hours);
  return (
    <Modal open={Boolean(row)} onClose={onClose} title={`Năng lực khả dụng · ${row?.member.display_name ?? ""}`} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!(n > 0 && n <= 400) ? "Nhập số giờ từ 1 đến 400" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã xác nhận năng lực khả dụng" }); onClose(); onDone(); } }}>Xác nhận</Button></>}>
      <Field label={`Số giờ khả dụng trong ${periodLabel}`} htmlFor="g6-cap-hours" hint="Trừ nghỉ phép, đào tạo, việc không thuộc phòng. Tải chỉ quy ra % khi có số này và mọi việc đã có ước lượng.">
        <Input id="g6-cap-hours" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} />
      </Field>
    </Modal>
  );
}

function BreakdownCard({ v, onCauses }: { v: TeamView; onCauses: (k: "overdue" | "blocked") => void }) {
  return (
    <Card title="Cơ cấu việc theo trạng thái" subtitle={`${v.stats.total.value} việc thuộc kỳ`}>
      {!v.stats.total.value ? <p className="text-sm text-muted">Chưa có việc thuộc kỳ: tỷ lệ để trống.</p> : (
        <ul className="space-y-2.5">
          {v.breakdown.map((b) => {
            const I = BUCKET_ICON[b.key];
            return (
              <li key={b.key} className="flex items-center gap-3 text-sm">
                <I.icon className={cn("h-4 w-4 shrink-0", I.cls)} aria-hidden />
                <span className="flex-1 text-text">{b.label}</span>
                <span className="font-semibold tabular-nums text-navy">{b.count} <span className="font-normal text-muted">({pct(b.percent, "N/A")})</span></span>
                {(b.key === "overdue" || b.key === "blocked") && b.count ? <button type="button" className="rounded px-1.5 py-0.5 text-xs font-semibold text-primary hover:bg-primary-soft" onClick={() => onCauses(b.key as "overdue" | "blocked")}>Nguyên nhân</button> : null}
              </li>
            );
          })}
        </ul>
      )}
      {v.stats.total.value ? <div className="mt-4 flex h-3 w-full overflow-hidden rounded" aria-hidden>{v.breakdown.filter((b) => b.count).map((b) => <div key={b.key} style={{ width: `${(b.percent ?? 0) * 100}%`, background: BUCKET_ICON[b.key].color }} />)}</div> : null}
    </Card>
  );
}

function OnTimeCard({ v }: { v: TeamView }) {
  const o = v.on_time;
  return (
    <Card title="Tỷ lệ hoàn thành đúng hạn" subtitle={o.definition} icon={<Gauge className="h-5 w-5" />}>
      <div className="grid gap-5 md:grid-cols-[220px_minmax(0,1fr)]">
        <div>
          <p className={cn("font-extrabold tabular-nums", o.rate === null ? "text-lg text-warning" : "text-4xl text-primary")}>{pct(o.rate)}</p>
          <p className="mt-1 text-sm text-text">{o.numerator}/{o.denominator} việc đã nghiệm thu đúng hạn gốc</p>
          <p className="text-xs text-muted">Kỳ đo: {dmy(o.window.from)} đến {dmy(o.window.to)}</p>
          <p className="mt-1 text-xs text-muted">Theo hạn hiện hành (sau đổi hạn): {pct(o.rate_current_due)} ({o.numerator_current_due}/{o.denominator})</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="text-sm font-semibold text-navy">Việc đến hạn chưa xong ({o.due_not_done.count})</p>
            {o.due_not_done.items.length ? (
              <ul className="mt-1.5 space-y-1 text-sm">
                {o.due_not_done.items.slice(0, 6).map((t) => <li key={t.id} className="truncate"><Link href={`/tasks/${t.id}`} className="text-primary hover:underline">{t.code}</Link> {t.title} <span className="text-xs text-muted">· hạn gốc {dm(t.original_due_at)}</span></li>)}
              </ul>
            ) : <p className="mt-1 text-sm text-muted">Không có.</p>}
            {o.due_not_done.hidden ? <p className="mt-1 text-xs text-muted">{o.due_not_done.hidden} việc ngoài phạm vi xem của bạn (chỉ đếm).</p> : null}
          </div>
          <div>
            <p className="text-sm font-semibold text-navy">Việc loại trừ ({o.excluded.length})</p>
            {o.excluded.length ? <ul className="mt-1.5 space-y-1 text-sm">{o.excluded.slice(0, 6).map((e) => <li key={e.id} className="truncate text-text">{e.code ?? "Việc ngoài phạm vi xem"}: <span className="text-muted">{e.reason}</span></li>)}</ul> : <p className="mt-1 text-sm text-muted">Không có.</p>}
          </div>
        </div>
      </div>
    </Card>
  );
}

function TrendCard({ v }: { v: TeamView }) {
  return (
    <Card title="Xu hướng 3 kỳ" subtitle="Việc hoàn thành, quá hạn và tỷ lệ đúng hạn theo hạn gốc">
      <LineChart labels={v.trend.map((t) => t.label)} series={[{ key: "completed", label: "Hoàn thành", color: "var(--color-primary)", values: v.trend.map((t) => t.completed) }, { key: "overdue", label: "Quá hạn", color: "var(--color-danger)", values: v.trend.map((t) => t.overdue), dashed: true }]} summary={v.trend.map((t) => `${t.label}: ${t.completed} hoàn thành, ${t.overdue} quá hạn`).join("; ")} height={220} />
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[480px] text-sm">
          <thead className="bg-table-head text-xs text-navy"><tr><th scope="col" className="px-3 py-2 text-left">Kỳ</th><th scope="col" className="px-3 py-2 text-right">Tổng</th><th scope="col" className="px-3 py-2 text-right">Hoàn thành</th><th scope="col" className="px-3 py-2 text-right">Quá hạn</th><th scope="col" className="px-3 py-2 text-right">Đúng hạn (mẫu số)</th></tr></thead>
          <tbody className="divide-y divide-border">{v.trend.map((t) => <tr key={t.code}><td className="px-3 py-2">{t.label}</td><td className="px-3 py-2 text-right tabular-nums">{t.total}</td><td className="px-3 py-2 text-right tabular-nums">{t.completed}</td><td className="px-3 py-2 text-right tabular-nums">{t.overdue}</td><td className="px-3 py-2 text-right tabular-nums">{pct(t.on_time_rate, "N/A")} ({t.denominator})</td></tr>)}</tbody>
        </table>
      </div>
    </Card>
  );
}

function GoalsSummaryCard({ v }: { v: TeamView }) {
  if (!v.goals_summary.length) return null;
  return (
    <Card title="Kết quả KPI kỳ của thành viên" subtitle="Thiếu dữ liệu hiển thị Chưa đủ dữ liệu, không coi là 0%">
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {v.goals_summary.map((g) => (
          <li key={g.member?.id} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
            {g.member ? <Link href={`/performance/goals?member_id=${g.member.id}&period=${v.period.code}`} className="min-w-0 hover:underline"><PersonLabel member={g.member} size={28} /></Link> : null}
            <span className={cn("shrink-0 text-sm font-semibold", g.total === null ? "text-warning" : "text-navy")} title={g.reason_null ?? undefined}>{g.total === null ? "Chưa đủ dữ liệu" : pct(g.total)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function MissingCard({ v }: { v: TeamView }) {
  if (!v.missing.length) return null;
  return (
    <Notice tone="warning" title="Dữ liệu thiếu">
      <ul className="list-disc space-y-0.5 pl-4">{v.missing.map((m) => <li key={m.key}>{m.text}</li>)}</ul>
    </Notice>
  );
}

function BlockersCard({ v, reload, onAdd, limit }: { v: TeamView; reload: () => void; onAdd: () => void; limit?: number }) {
  const toast = useToast();
  const act = useAction(async (key: string, b: BlockerDto, status: string) => api.patch(`/performance/blockers/${b.id}`, { status, expected_version: b.version }, key));
  const list = limit ? v.blockers.filter((b) => b.status !== "resolved").slice(0, limit) : v.blockers;
  return (
    <Card title="Vướng mắc (Blocker)" actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={onAdd} disabledReason={v.can.add_blocker ? null : "Chỉ trưởng phòng hoặc thành viên phòng thêm vướng mắc"}>Thêm vướng mắc</Button>} bodyClassName="p-0">
      {!list.length ? <EmptyState icon={<ListChecks className="h-6 w-6" />} title="Không có vướng mắc đang mở" /> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <caption className="sr-only">Vướng mắc của đội nhóm</caption>
            <thead className="bg-table-head text-xs text-navy">
              <tr><th scope="col" className="w-10 px-4 py-2.5 text-left">#</th><th scope="col" className="px-3 py-2.5 text-left">Vướng mắc</th><th scope="col" className="px-3 py-2.5 text-left">Liên quan</th><th scope="col" className="px-3 py-2.5 text-left">Mô tả</th><th scope="col" className="px-3 py-2.5 text-left">Trạng thái</th><th scope="col" className="px-3 py-2.5 text-left">Người xử lý</th><th scope="col" className="px-3 py-2.5 text-left">Hạn xử lý</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {list.map((b, i) => (
                <tr key={b.id} className="align-top">
                  <td className="px-4 py-3 text-muted">{i + 1}</td>
                  <td className="px-3 py-3 font-semibold text-navy">{b.title}</td>
                  <td className="px-3 py-3">{b.related ? (b.related.link ? <Link href={b.related.link} className="text-primary hover:underline">{b.related.label}</Link> : <span className="text-muted">{b.related.label}</span>) : <span className="text-muted">Không gắn</span>}</td>
                  <td className="max-w-[280px] px-3 py-3 text-text">{b.description}</td>
                  <td className="px-3 py-3">
                    <label className="sr-only" htmlFor={`g6-blk-${b.id}`}>Trạng thái {b.title}</label>
                    <Select id={`g6-blk-${b.id}`} value={b.status} disabled={act.pending} onChange={async (e) => { const r = await act.run(b, e.target.value); if (r) toast.push({ tone: "success", title: "Đã cập nhật vướng mắc" }); reload(); }} className="h-9 min-w-[130px]">
                      <option value="open">Chưa xử lý</option><option value="in_progress">Đang xử lý</option><option value="resolved">Đã xử lý</option>
                    </Select>
                  </td>
                  <td className="px-3 py-3">{b.owner ? <PersonLabel member={b.owner} size={26} /> : <span className="text-muted">Chưa giao</span>}</td>
                  <td className={cn("px-3 py-3 tabular-nums", b.overdue ? "font-semibold text-danger" : "text-text")}>{b.due_date ? dmy(b.due_date) : "Chưa đặt"}{b.overdue ? <span className="block text-xs">Quá hạn xử lý</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function AddBlockerDialog({ open, onClose, deptId, onDone }: { open: boolean; onClose: () => void; deptId: string; onDone: () => void }) {
  const toast = useToast();
  const ref = useApi<{ projects: { id: string; name: string }[] }>(open ? "/reference" : null);
  const [title, setTitle] = React.useState("");
  const [desc, setDesc] = React.useState("");
  const [project, setProject] = React.useState("");
  const [owner, setOwner] = React.useState<MemberLite[]>([]);
  const [due, setDue] = React.useState("");
  React.useEffect(() => { if (open) { setTitle(""); setDesc(""); setProject(""); setOwner([]); setDue(""); } }, [open]);
  const act = useAction(async (key: string) => api.post("/performance/blockers", { title: title.trim(), description: desc.trim() || null, related_type: project ? "project" : null, related_id: project || null, owner_member_id: owner[0]?.id ?? null, due_date: due || null, department_id: deptId }, key));
  return (
    <Modal open={open} onClose={onClose} title="Thêm vướng mắc" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={title.trim().length < 3 ? "Nhập tên vướng mắc" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã thêm vướng mắc" }); onClose(); onDone(); } }}>Thêm</Button></>}>
      <div className="space-y-4">
        <Field label="Vướng mắc" htmlFor="g6-blk-title" required><Input id="g6-blk-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Mô tả" htmlFor="g6-blk-desc"><Textarea id="g6-blk-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <Field label="Dự án liên quan" htmlFor="g6-blk-prj">
          <Select id="g6-blk-prj" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">Không gắn dự án</option>
            {(ref.data?.projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <MemberPicker label="Người xử lý" value={owner} onChange={setOwner} />
        <Field label="Hạn xử lý" htmlFor="g6-blk-due"><Input id="g6-blk-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function CausesDrawer({ kind, onKind, v }: { kind: "overdue" | "blocked" | null; onKind: (k: "overdue" | "blocked" | null) => void; v: TeamView }) {
  const st = useApi<CausesView>(kind ? `/performance/team/causes${qs({ kind, department_id: v.department?.id, period: v.period.code })}` : null);
  return (
    <Drawer open={Boolean(kind)} onClose={() => onKind(null)} title="Xem nguyên nhân" width={560}>
      <div className="space-y-4">
        <SegmentedControl label="Loại nguyên nhân" value={kind ?? "overdue"} onChange={(k) => onKind(k)} options={[{ key: "overdue", label: `Quá hạn (${v.stats.overdue.value})` }, { key: "blocked", label: `Bị chặn (${v.stats.blocked})` }]} />
        <ApiState state={st} skeletonRows={4}>
          {(c) => (
            <div className="space-y-4">
              {!c.items.length && !c.hidden_count ? <p className="text-sm text-muted">Không có việc {kind === "overdue" ? "quá hạn" : "bị chặn"} trong kỳ.</p> : null}
              <ul className="space-y-2">
                {c.items.map((t) => (
                  <li key={t.id} className="rounded-lg border border-border p-3 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <Link href={t.link} className="font-semibold text-navy hover:underline">{t.code} · {t.title}</Link>
                      <StatusBadge tone={t.status === "blocked" ? "danger" : "warning"}>{t.status_label}</StatusBadge>
                    </div>
                    <p className="mt-1 text-xs text-muted">{t.assignee?.display_name ?? "Chưa giao"}{t.project?.name ? ` · ${t.project.name}` : ""} · hạn {dmy(t.due_at)}{t.due_changed ? ` (hạn gốc ${dmy(t.original_due_at)})` : ""}{t.days_overdue ? ` · quá ${t.days_overdue} ngày` : ""}</p>
                    {t.blocked_reason ? <p className="mt-1 rounded bg-danger-soft px-2 py-1 text-[13px] text-text">Lý do bị chặn: {t.blocked_reason}</p> : null}
                  </li>
                ))}
              </ul>
              {c.hidden_note ? <Notice tone="neutral">{c.hidden_note} ({c.hidden_count} việc)</Notice> : null}
              {c.blockers.length ? (
                <div>
                  <p className="mb-1.5 text-sm font-semibold text-navy">Vướng mắc đang mở của đội</p>
                  <ul className="space-y-1.5 text-sm">{c.blockers.map((b) => <li key={b.id}><b className="text-navy">{b.title}</b> <span className="text-muted">· {b.owner?.display_name ?? "Chưa giao"} · {b.status_label}</span></li>)}</ul>
                </div>
              ) : null}
            </div>
          )}
        </ApiState>
      </div>
    </Drawer>
  );
}

function TeamFeedbackDialog({ open, onClose, objectId }: { open: boolean; onClose: () => void; objectId: string }) {
  const toast = useToast();
  const [body, setBody] = React.useState("");
  React.useEffect(() => { if (open) setBody(""); }, [open]);
  const act = useAction(async (key: string) => api.post("/performance/feedback", { object_type: "task_stat", object_id: objectId, body: body.trim() }, key));
  return (
    <Modal open={open} onClose={onClose} title="Phản hồi sai lệch số liệu đội nhóm" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={body.trim().length < 5 ? "Mô tả ít nhất 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã gửi phản hồi tới trưởng phòng" }); onClose(); } }}>Gửi</Button></>}>
      <Field label="Số liệu nào chưa đúng?" htmlFor="g6-team-fb" hint="Ví dụ: việc đã nghiệm thu nhưng còn tính quá hạn, việc huỷ vẫn được đếm."><Textarea id="g6-team-fb" rows={4} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
    </Modal>
  );
}
