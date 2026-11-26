"use client";
/**
 * S13 Lộ trình và backlog: kiểu dữ liệu, lộ trình 90 ngày theo làn (Technical/Content/Authority/Measurement),
 * board kéo thả (server kiểm phụ thuộc, WIP), ngăn chi tiết công việc (sửa có expected_version, xem trước lịch mới
 * khi đổi hạn, thêm/bỏ phụ thuộc có chặn vòng lặp), tạo công việc, gán sprint, khoá baseline, mô phỏng.
 */
import * as React from "react";
import { ArrowRight, GitBranch } from "lucide-react";
import { Button, Checkbox, Drawer, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { AGENT_NAME, ApiErrorNotice, ROLE_LABEL, WORK_STATE_LABEL, WORK_STATE_TONE } from "./g2-shared";

export interface WorkItem {
  id: string; site_id: string | null; title: string; kind: string; lane: string; owner_user_id: string | null; owner_name: string | null; agent_code: string | null; role: string; estimate_hours: number; due_date: string | null; state: string; priority: number; sprint: string | null; acceptance: string | null; outcome_metric: string | null;
  opportunity: { id: string; title: string | null } | null; content_id: string | null; blocked_reason: string | null; version: number; created_at: string | null; updated_at: string | null;
  predecessors: { id: string; title: string; state: string; due_date: string | null }[]; successors: { id: string; title: string; state: string; due_date: string | null }[];
  open_predecessors: number; can_start: boolean; schedule_conflict: boolean; baseline_due: string | null; baseline_drift_days: number | null;
}
export interface CapacityRow { role: string; demand_hours: number; capacity_hours: number | null; status: string; ratio: number | null }
export interface WorkList {
  items: WorkItem[]; dependencies: { from_id: string; to_id: string }[];
  schedule_conflicts: { from_id: string; from_title: string; from_due: string; to_id: string; to_title: string; to_due: string; message: string }[];
  capacity: { month: string; months: string[]; rows: CapacityRow[]; note: string };
  wip: { version: string; rows: { role: string; in_progress: number; limit: number; over: boolean }[] };
  summary: { by_state: Record<string, number>; open_hours: number; sprints: string[] };
  baseline: { id: string; name: string; note: string | null; item_count: number; created_at: string | null; locked_by_name: string; drifted: number } | null;
  baselines: { id: string; name: string; item_count: number; created_at: string | null; locked_by_name: string }[];
  members: { id: string; name: string; roles: string[] }[]; agents: string[]; wip_limits: Record<string, number>;
}
export interface SimResult { ok: boolean; cycle: string[] | null; cycle_titles?: string[]; message?: string; order: { step: number; id: string; title: string; role: string; state: string; estimate_hours: number; due_date: string | null; earliest_after: string | null; conflict: boolean }[]; schedule_conflicts: WorkList["schedule_conflicts"]; impacted: WorkList["schedule_conflicts"]; resolved?: WorkList["schedule_conflicts"]; capacity: { month: string; rows: CapacityRow[] }; wip: WorkList["wip"]["rows"]; changes?: { id: string; title: string; field: string; before: unknown; after: unknown }[] }

export const LANES: { key: string; label: string }[] = [{ key: "technical", label: "Technical" }, { key: "content", label: "Content" }, { key: "authority", label: "Authority" }, { key: "measurement", label: "Measurement" }];
export const BOARD = ["backlog", "planned", "in_progress", "blocked", "done"];
const PRIORITY_LABEL: Record<number, string> = { 1: "Cao nhất", 2: "Cao", 3: "Trung bình", 4: "Thấp", 5: "Thấp nhất" };
export const priorityBadge = (p: number) => <StatusBadge tone={p <= 1 ? "danger" : p === 2 ? "warning" : p === 3 ? "info" : "neutral"} icon={false}>{PRIORITY_LABEL[p] ?? p}</StatusBadge>;

function monthsFrom(nowIso: string, n: number) {
  const [y, m] = nowIso.slice(0, 7).split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    return d.toISOString().slice(0, 7);
  });
}

/** Lộ trình 90 ngày: làn theo loại việc × 3 tháng tính từ tháng hiện tại; việc không có hạn hiện ở cột riêng. */
export function RoadmapLanes({ items, nowIso, onOpen }: { items: WorkItem[]; nowIso: string; onOpen: (id: string) => void }) {
  const months = monthsFrom(nowIso, 3);
  const label = (m: string) => `Tháng ${Number(m.slice(5))}/${m.slice(0, 4)}`;
  const visible = items.filter((i) => i.state !== "cancelled");
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] table-fixed border-separate border-spacing-1 text-sm">
        <caption className="sr-only">Lộ trình 90 ngày theo làn và tháng hạn hoàn thành</caption>
        <thead><tr><th className="w-32" scope="col"><span className="sr-only">Làn</span></th>{months.map((m) => <th key={m} scope="col" className="rounded-md bg-primary-soft px-2 py-1.5 text-center text-navy">{label(m)}</th>)}<th scope="col" className="w-36 rounded-md bg-subtle px-2 py-1.5 text-center text-muted">Sau đó / chưa có hạn</th></tr></thead>
        <tbody>{LANES.map((l) => (
          <tr key={l.key}>
            <th scope="row" className="rounded-md bg-subtle px-2 py-2 text-left font-semibold text-navy">{l.label}</th>
            {[...months, "later"].map((m) => {
              const cell = visible.filter((i) => i.lane === l.key && (m === "later" ? !i.due_date || i.due_date.slice(0, 7) > months[2] || i.due_date.slice(0, 7) < months[0] : i.due_date?.slice(0, 7) === m));
              return (
                <td key={m} className="align-top">
                  <div className="space-y-1">{cell.map((i) => (
                    <button key={i.id} type="button" onClick={() => onOpen(i.id)} className={`block w-full rounded-md border px-2 py-1 text-left text-xs hover:border-primary ${i.state === "done" ? "border-success/40 bg-success-soft" : i.state === "in_progress" ? "border-purple/40 bg-ai-soft" : i.state === "blocked" ? "border-danger/40 bg-danger-soft" : "border-primary/30 bg-primary-soft/50"}`}>
                      <span className="font-semibold text-navy">{i.title}</span>
                      <span className="block text-[11px] text-muted">{WORK_STATE_LABEL[i.state]} · {i.due_date ?? "chưa có hạn"}{i.predecessors.length ? ` · sau ${i.predecessors.length} việc` : ""}{i.schedule_conflict ? " · trước phụ thuộc" : ""}</span>
                    </button>
                  ))}</div>
                </td>
              );
            })}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function WorkCard({ i, onOpen, draggable, selected }: { i: WorkItem; onOpen: () => void; draggable: boolean; selected: boolean }) {
  return (
    <div draggable={draggable} onDragStart={(e) => { e.dataTransfer.setData("text/plain", i.id); e.dataTransfer.effectAllowed = "move"; }}
      className={`rounded-md border bg-surface p-2.5 shadow-sm ${selected ? "border-primary ring-2 ring-primary/20" : "border-border"} ${draggable ? "cursor-grab" : ""}`}>
      <button type="button" onClick={onOpen} className="w-full text-left">
        <span className="flex items-start justify-between gap-2"><span className="text-sm font-semibold text-navy">{i.title}</span>{priorityBadge(i.priority)}</span>
        <span className="mt-1 block text-xs text-muted">{ROLE_LABEL[i.role] ?? i.role} · {i.estimate_hours} giờ{i.owner_name ? ` · ${i.owner_name}` : ""}{i.agent_code ? ` · ${i.agent_code}` : ""}</span>
        <span className="mt-0.5 block text-xs text-muted">Hạn {i.due_date ?? "N/A"}{i.sprint ? ` · ${i.sprint}` : ""}</span>
        {i.predecessors.length ? <span className="mt-1 flex items-center gap-1 text-[11px] text-muted"><GitBranch className="h-3 w-3" aria-hidden />Sau: {i.predecessors.map((p) => p.title).join(", ")}</span> : null}
        {i.open_predecessors && i.state !== "done" ? <span className="mt-1 block text-[11px] font-semibold text-warning">Còn {i.open_predecessors} phụ thuộc chưa xong</span> : null}
        {i.schedule_conflict ? <span className="mt-1 block text-[11px] font-semibold text-danger">Hạn trước phụ thuộc: cần dời lịch</span> : null}
        {i.blocked_reason ? <span className="mt-1 block text-[11px] text-danger">Chặn: {i.blocked_reason}</span> : null}
      </button>
    </div>
  );
}

export function SimView({ sim }: { sim: SimResult }) {
  if (sim.cycle) return <Notice tone="danger" title="Vòng phụ thuộc">{sim.message ?? sim.cycle_titles?.join(" → ")}</Notice>;
  return (
    <div className="space-y-3">
      {sim.impacted.length ? <Notice tone="warning" title={`${sim.impacted.length} công việc sẽ bị xếp trước phụ thuộc`}>{sim.impacted.map((c) => <p key={`${c.from_id}-${c.to_id}`} className="text-xs">{c.message}</p>)}</Notice> : <Notice tone="success">Không tạo thêm xung đột lịch với phụ thuộc.</Notice>}
      {sim.resolved?.length ? <p className="text-xs text-success">Gỡ được {sim.resolved.length} xung đột lịch hiện có.</p> : null}
      <div>
        <p className="mb-1 text-sm font-semibold text-navy">Giờ theo vai trò so với năng lực tháng {sim.capacity.month}</p>
        <ul className="space-y-1 text-xs">{sim.capacity.rows.filter((r) => r.demand_hours > 0).map((r) => <li key={r.role} className={r.status === "over" ? "font-semibold text-danger" : r.status === "unknown" ? "text-muted" : ""}>{ROLE_LABEL[r.role] ?? r.role}: {r.demand_hours} / {r.capacity_hours ?? "chưa khai báo"} giờ{r.status === "over" ? " (vượt)" : ""}</li>)}</ul>
      </div>
      <details className="rounded-md border border-border p-2 text-sm">
        <summary className="cursor-pointer font-semibold text-navy">Thứ tự thực hiện theo phụ thuộc ({sim.order.length})</summary>
        <ol className="mt-2 space-y-0.5 text-xs">{sim.order.map((o) => <li key={o.id} className={o.conflict ? "text-danger" : ""}>{o.step}. {o.title} · {ROLE_LABEL[o.role] ?? o.role} · hạn {o.due_date ?? "N/A"}{o.earliest_after ? ` (sau ${o.earliest_after})` : ""}</li>)}</ol>
      </details>
    </div>
  );
}

export function ItemDrawer({ item, data, canManage, onClose, onChanged }: { item: WorkItem | null; data: WorkList; canManage: boolean; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const init = (i: WorkItem) => ({ state: i.state, owner: i.owner_user_id ?? "", agent: i.agent_code ?? "", role: i.role, hours: String(i.estimate_hours), due: i.due_date ?? "", priority: String(i.priority), sprint: i.sprint ?? "", acceptance: i.acceptance ?? "", outcome: i.outcome_metric ?? "", blocked: i.blocked_reason ?? "" });
  const [f, setF] = React.useState(() => (item ? init(item) : null));
  const [sim, setSim] = React.useState<SimResult | null>(null);
  const [dep, setDep] = React.useState("");
  React.useEffect(() => { if (item) { setF(init(item)); setSim(null); setDep(""); } }, [item]); // eslint-disable-line react-hooks/exhaustive-deps
  const body = () => {
    const i = item!, x = f!;
    const b: Record<string, unknown> = { expected_version: i.version };
    if (x.state !== i.state) b.state = x.state;
    if ((x.owner || null) !== i.owner_user_id) b.owner_user_id = x.owner || null;
    if ((x.agent || null) !== i.agent_code) b.agent_code = x.agent || null;
    if (x.role !== i.role) b.role = x.role;
    if (Number(x.hours) !== i.estimate_hours) b.estimate_hours = Number(x.hours);
    if ((x.due || null) !== i.due_date) b.due_date = x.due || null;
    if (Number(x.priority) !== i.priority) b.priority = Number(x.priority);
    if ((x.sprint.trim() || null) !== i.sprint) b.sprint = x.sprint.trim() || null;
    if ((x.acceptance.trim() || null) !== i.acceptance) b.acceptance = x.acceptance.trim() || null;
    if ((x.outcome.trim() || null) !== i.outcome_metric) b.outcome_metric = x.outcome.trim() || null;
    if (x.state === "blocked" && (x.blocked.trim() || null) !== i.blocked_reason) b.blocked_reason = x.blocked.trim() || null;
    return b;
  };
  const save = useAction(async (key, acceptImpact: boolean) => (await api.patch<{ version: number }>(`/work-items/${item!.id}`, { ...body(), ...(acceptImpact ? { accept_impact: true } : {}) }, key)).data, { silent: true });
  const preview = useAction(async (_key) => (await api.post<SimResult>("/roadmaps/simulate", { overrides: [{ id: item!.id, due_date: f!.due || null, estimate_hours: Number(f!.hours), role: f!.role }] })).data, { silent: true });
  const addDep = useAction(async (key) => (await api.post<{ warnings: string[] }>("/work-dependencies", { from_id: dep, to_id: item!.id }, key)).data, { silent: true });
  const delDep = useAction(async (key, from: string) => (await api.del(`/work-dependencies/${from}/${item!.id}`, key)).data);
  if (!item || !f) return null;
  const changed = Object.keys(body()).length > 1;
  const dueChanged = (f.due || null) !== item.due_date;
  const needsPreview = dueChanged && !sim;
  const doSave = (accept: boolean) => save.run(accept).then((r) => { if (r) { toast.push({ tone: "success", title: "Đã lưu công việc", detail: `Phiên bản ${r.version}` }); onChanged(); } });
  const candidates = data.items.filter((x) => x.id !== item.id && !item.predecessors.some((p) => p.id === x.id) && x.state !== "cancelled");
  return (
    <Drawer open={Boolean(item)} onClose={onClose} title={item.title} width={600} footer={canManage ? (
      <>
        <Button onClick={onClose}>Đóng</Button>
        {dueChanged ? <Button loading={preview.pending} onClick={() => preview.run().then((s) => s && setSim(s))}>Xem trước lịch mới</Button> : null}
        <Button variant="primary" loading={save.pending} disabledReason={!changed ? "Chưa có thay đổi" : needsPreview ? "Đổi hạn: xem trước lịch mới trước khi lưu" : f.state === "blocked" && !f.blocked.trim() ? "Nhập lý do bị chặn" : null}
          onClick={() => doSave(Boolean(sim?.impacted.length))}>{sim?.impacted.length ? "Lưu và chấp nhận ảnh hưởng" : "Lưu"}</Button>
      </>
    ) : <Button onClick={onClose}>Đóng</Button>}>
      <div className="space-y-4">
        <KeyValue items={[
          { label: "Trạng thái", value: <StatusBadge tone={WORK_STATE_TONE[item.state]}>{WORK_STATE_LABEL[item.state]}</StatusBadge> },
          { label: "Loại / làn", value: `${item.kind} · ${item.lane}` },
          { label: "Cơ hội gốc", value: item.opportunity ? <a className="text-primary" href={`/opportunities?id=${item.opportunity.id}`}>{item.opportunity.title}</a> : "N/A" },
          { label: "Baseline", value: item.baseline_due ? `${item.baseline_due}${item.baseline_drift_days ? ` (lệch ${item.baseline_drift_days > 0 ? "+" : ""}${item.baseline_drift_days} ngày)` : ""}` : "Không có trong baseline" },
          { label: "Cập nhật", value: dateTime(item.updated_at) }
        ]} />
        {item.schedule_conflict ? <Notice tone="danger">Hạn của công việc này trước hạn của phụ thuộc. Không xếp lịch trước dependency: dời hạn hoặc chỉnh phụ thuộc.</Notice> : null}
        {!item.can_start && item.state !== "done" ? <Notice tone="warning">Còn {item.open_predecessors} phụ thuộc chưa xong: chưa thể chuyển sang Đang làm.</Notice> : null}
        {canManage ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Trạng thái" htmlFor="it-state"><Select id="it-state" value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })}>{Object.entries(WORK_STATE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            <Field label="Ưu tiên" htmlFor="it-pri"><Select id="it-pri" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{[1, 2, 3, 4, 5].map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}</Select></Field>
            <Field label="Người phụ trách" htmlFor="it-owner"><Select id="it-owner" value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}><option value="">Chưa giao</option>{data.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
            <Field label="Giao agent" htmlFor="it-agent" hint="A10 chỉ chạy qua action gateway"><Select id="it-agent" value={f.agent} onChange={(e) => setF({ ...f, agent: e.target.value })}><option value="">Không giao agent</option>{data.agents.filter((a) => a !== "A10").map((a) => <option key={a} value={a}>{a} {AGENT_NAME[a]}</option>)}</Select></Field>
            <Field label="Vai trò năng lực" htmlFor="it-role"><Select id="it-role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            <Field label="Ước tính (giờ)" htmlFor="it-hours"><Input id="it-hours" type="number" min={0} step={0.5} value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></Field>
            <Field label="Hạn hoàn thành" htmlFor="it-due" hint={item.predecessors.length ? `Sau phụ thuộc: ${item.predecessors.map((p) => p.due_date ?? "N/A").join(", ")}` : undefined}><Input id="it-due" type="date" value={f.due} onChange={(e) => { setF({ ...f, due: e.target.value }); setSim(null); }} /></Field>
            <Field label="Sprint" htmlFor="it-sprint"><Input id="it-sprint" value={f.sprint} onChange={(e) => setF({ ...f, sprint: e.target.value })} placeholder="2026-W49" /></Field>
            <div className="sm:col-span-2"><Field label="Tiêu chí nghiệm thu" htmlFor="it-acc"><Textarea id="it-acc" rows={2} value={f.acceptance} onChange={(e) => setF({ ...f, acceptance: e.target.value })} /></Field></div>
            <div className="sm:col-span-2"><Field label="Chỉ số kết quả" htmlFor="it-out"><Input id="it-out" value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })} /></Field></div>
            {f.state === "blocked" ? <div className="sm:col-span-2"><Field label="Lý do bị chặn" htmlFor="it-blk" required><Input id="it-blk" value={f.blocked} onChange={(e) => setF({ ...f, blocked: e.target.value })} /></Field></div> : null}
          </div>
        ) : (
          <KeyValue items={[{ label: "Người phụ trách", value: item.owner_name ?? "Chưa giao" }, { label: "Agent", value: item.agent_code ? `${item.agent_code} ${AGENT_NAME[item.agent_code]}` : "N/A" }, { label: "Ước tính", value: `${item.estimate_hours} giờ` }, { label: "Hạn", value: item.due_date ?? "N/A" }, { label: "Nghiệm thu", value: item.acceptance ?? "N/A" }, { label: "Chỉ số kết quả", value: item.outcome_metric ?? "N/A" }]} />
        )}
        {sim ? <SimView sim={sim} /> : null}
        <ApiErrorNotice error={preview.error} />
        <ApiErrorNotice error={save.error as ApiError | null} />
        <div>
          <h3 className="mb-1 text-sm font-bold text-navy">Phụ thuộc (làm trước)</h3>
          <ul className="space-y-1 text-sm">
            {item.predecessors.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 rounded border border-border px-2 py-1">
                <span>{p.title} <span className="text-xs text-muted">· {WORK_STATE_LABEL[p.state]} · hạn {p.due_date ?? "N/A"}</span></span>
                {canManage ? <Button size="sm" variant="ghost" aria-label={`Bỏ phụ thuộc ${p.title}`} loading={delDep.pending} onClick={() => delDep.run(p.id).then((r) => { if (r) { toast.push({ tone: "success", title: "Đã bỏ phụ thuộc" }); onChanged(); } })}>Bỏ</Button> : null}
              </li>
            ))}
            {!item.predecessors.length ? <li className="text-xs text-muted">Không có</li> : null}
          </ul>
          {item.successors.length ? <p className="mt-1 text-xs text-muted">Công việc chờ việc này: {item.successors.map((s) => s.title).join(", ")}</p> : null}
          {canManage ? (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <div className="min-w-[220px] flex-1"><Field label="Thêm phụ thuộc" htmlFor="it-dep"><Select id="it-dep" value={dep} onChange={(e) => { setDep(e.target.value); addDep.setError(null); }}><option value="">Chọn công việc làm trước</option>{candidates.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</Select></Field></div>
              <Button loading={addDep.pending} disabledReason={dep ? null : "Chọn công việc"} onClick={() => addDep.run().then((r) => { if (r) { toast.push({ tone: r.warnings.length ? "warning" : "success", title: "Đã thêm phụ thuộc", detail: r.warnings.join("; ") || undefined }); setDep(""); onChanged(); } })}>Thêm</Button>
            </div>
          ) : null}
          {addDep.error ? (
            <Notice tone="danger" title={addDep.error.code === "DAG_CYCLE" ? "Phụ thuộc tạo vòng lặp" : addDep.error.message}>
              {addDep.error.code === "DAG_CYCLE" && Array.isArray(addDep.error.details?.cycle_titles) ? <p className="flex flex-wrap items-center gap-1 text-sm">{(addDep.error.details!.cycle_titles as string[]).map((t, k, arr) => <React.Fragment key={k}><span className="font-semibold">{t}</span>{k < arr.length - 1 ? <ArrowRight className="h-3.5 w-3.5" aria-label="tới" /> : null}</React.Fragment>)}</p> : <p className="text-xs">Mã {addDep.error.code}</p>}
            </Notice>
          ) : null}
        </div>
      </div>
    </Drawer>
  );
}

const KINDS: Record<string, string> = { content: "Nội dung", refresh: "Làm mới", technical: "Kỹ thuật", research: "Nghiên cứu", links: "Liên kết", schema: "Schema", experiment: "Thử nghiệm", measurement: "Đo lường", migration: "Migration" };
export function CreateItemDialog({ open, onClose, data, onDone }: { open: boolean; onClose: () => void; data: WorkList; onDone: (id: string) => void }) {
  const toast = useToast();
  const init = { title: "", kind: "content", role: "writer", hours: "4", due: "", owner: "", agent: "", acceptance: "", outcome: "", priority: "3", deps: [] as string[] };
  const [f, setF] = React.useState(init);
  React.useEffect(() => { if (open) setF(init); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (key) => (await api.post<{ id: string }>("/work-items", { title: f.title.trim(), kind: f.kind, role: f.role, estimate_hours: Number(f.hours), due_date: f.due || null, owner_user_id: f.owner || null, agent_code: f.agent || null, acceptance: f.acceptance.trim() || null, outcome_metric: f.outcome.trim() || null, priority: Number(f.priority), state: f.due ? "planned" : "backlog", depends_on: f.deps }, key)).data, { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Thêm công việc" size="lg" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={f.title.trim().length < 3 ? "Nhập tên công việc" : !(Number(f.hours) >= 0) ? "Giờ ước tính không hợp lệ" : null} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: "Đã thêm công việc" }); onDone(r.id); onClose(); } })}>Thêm</Button>
      </>
    }>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Tên công việc" htmlFor="ci-title" required><Input id="ci-title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
        <Field label="Loại" htmlFor="ci-kind"><Select id="ci-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Vai trò năng lực" htmlFor="ci-role"><Select id="ci-role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Ước tính (giờ)" htmlFor="ci-hours"><Input id="ci-hours" type="number" min={0} step={0.5} value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></Field>
        <Field label="Hạn" htmlFor="ci-due" hint="Có hạn → Lên kế hoạch; không có → Backlog"><Input id="ci-due" type="date" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} /></Field>
        <Field label="Người phụ trách" htmlFor="ci-owner"><Select id="ci-owner" value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}><option value="">Chưa giao</option>{data.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Agent" htmlFor="ci-agent"><Select id="ci-agent" value={f.agent} onChange={(e) => setF({ ...f, agent: e.target.value })}><option value="">Không giao agent</option>{data.agents.filter((a) => a !== "A10").map((a) => <option key={a} value={a}>{a} {AGENT_NAME[a]}</option>)}</Select></Field>
        <Field label="Ưu tiên" htmlFor="ci-pri"><Select id="ci-pri" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{[1, 2, 3, 4, 5].map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}</Select></Field>
        <Field label="Chỉ số kết quả" htmlFor="ci-out"><Input id="ci-out" value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label="Tiêu chí nghiệm thu" htmlFor="ci-acc"><Textarea id="ci-acc" rows={2} value={f.acceptance} onChange={(e) => setF({ ...f, acceptance: e.target.value })} /></Field></div>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1 text-sm font-semibold text-navy">Phụ thuộc (làm trước)</legend>
          <div className="grid max-h-36 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">{data.items.filter((x) => x.state !== "cancelled").map((x) => <Checkbox key={x.id} label={x.title} description={`hạn ${x.due_date ?? "N/A"}`} checked={f.deps.includes(x.id)} onChange={(v) => setF({ ...f, deps: v ? [...f.deps, x.id] : f.deps.filter((d) => d !== x.id) })} />)}</div>
        </fieldset>
        <div className="sm:col-span-2"><ApiErrorNotice error={act.error} /></div>
      </div>
    </Modal>
  );
}

export function SprintDialog({ open, onClose, data, onDone }: { open: boolean; onClose: () => void; data: WorkList; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = React.useState("");
  const [ids, setIds] = React.useState<string[]>([]);
  React.useEffect(() => { if (open) { setName(""); setIds([]); } }, [open]);
  const pool = data.items.filter((i) => i.state === "backlog" || i.state === "planned");
  const act = useAction(async (key) => (await api.post<{ updated: number }>("/work-items/bulk", { items: data.items.filter((i) => ids.includes(i.id)).map((i) => ({ id: i.id, expected_version: i.version })), sprint: name.trim() }, key)).data, { silent: true });
  return (
    <Modal open={open} onClose={onClose} title="Tạo sprint" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={act.pending} disabledReason={name.trim().length < 2 ? "Nhập tên sprint" : !ids.length ? "Chọn công việc" : null} onClick={() => act.run().then((r) => { if (r) { toast.push({ tone: "success", title: `Đã đưa ${r.updated} công việc vào ${name.trim()}` }); onDone(); onClose(); } })}>Tạo sprint</Button>
      </>
    }>
      <div className="space-y-3">
        <Field label="Tên sprint" htmlFor="sp-name" hint={data.summary.sprints.length ? `Đang có: ${data.summary.sprints.join(", ")}` : undefined} required><Input id="sp-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="2026-W50" /></Field>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Công việc Backlog / Lên kế hoạch</legend>
          <div className="max-h-60 space-y-1 overflow-y-auto">{pool.map((i) => <Checkbox key={i.id} label={i.title} description={`${ROLE_LABEL[i.role]} · ${i.estimate_hours} giờ · ${i.sprint ?? "chưa có sprint"}`} checked={ids.includes(i.id)} onChange={(v) => setIds(v ? [...ids, i.id] : ids.filter((x) => x !== i.id))} />)}</div>
        </fieldset>
        <p className="text-xs text-muted">Tổng giờ đã chọn: {data.items.filter((i) => ids.includes(i.id)).reduce((a, i) => a + i.estimate_hours, 0)} giờ.</p>
        <ApiErrorNotice error={act.error} />
      </div>
    </Modal>
  );
}
