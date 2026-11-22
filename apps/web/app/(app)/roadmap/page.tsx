"use client";
/**
 * S13 Lộ trình và backlog SEO (docs/spec/ui/SEO_13.jpg). Lộ trình 90 ngày theo làn, board kéo thả (server kiểm
 * phụ thuộc + WIP), dạng bảng, năng lực theo vai trò so với capacity_plans, giới hạn WIP, baseline, mô phỏng.
 * Không xếp lịch trước dependency; vòng lặp phụ thuộc bị chặn và chỉ rõ đường vòng.
 */
import * as React from "react";
import { Bot, CalendarRange, FlaskConical, Lock, ArrowUpDown, Plus } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Field, Input, KeyValue, Modal, Notice, ProgressBar, SegmentedControl, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { BOARD, CreateItemDialog, ItemDrawer, RoadmapLanes, SimView, SprintDialog, WorkCard, priorityBadge, type SimResult, type WorkItem, type WorkList } from "@/components/g2-roadmap";
import { ApiErrorNotice, FilterSelect, ROLE_LABEL, WORK_STATE_LABEL, WORK_STATE_TONE } from "@/components/g2-shared";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

const DEFAULTS = { view: "board", role: "", owner: "", sprint: "", q: "", id: "" };

export default function RoadmapPage() {
  const { can, session } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState(DEFAULTS);
  const [dialog, setDialog] = React.useState<null | "create" | "sprint" | "baseline" | "simulate">(null);
  const [dragOver, setDragOver] = React.useState<string | null>(null);
  const [baselineName, setBaselineName] = React.useState("");
  const [sim, setSim] = React.useState<SimResult | null>(null);
  const state = useApi<WorkList>(`/work-items${qs({ role: f.role, owner: f.owner, sprint: f.sprint, q: f.q })}`);
  const canManage = can("roadmap.manage");
  const d = state.data;
  const selected = d?.items.find((i) => i.id === f.id) ?? null;
  const move = useAction(async (key, item: WorkItem, to: string) => (await api.patch(`/work-items/${item.id}`, { expected_version: item.version, state: to, ...(to === "blocked" ? { blocked_reason: item.blocked_reason ?? "Chặn khi kéo thả trên board" } : {}) }, key)).data);
  const lock = useAction(async (key) => (await api.post<{ item_count: number }>("/roadmap-baselines", { name: baselineName.trim() }, key)).data, { silent: true });
  const runSim = useAction(async () => (await api.post<SimResult>("/roadmaps/simulate", {})).data);
  const nowIso = session?.now ?? (d ? `${d.capacity.month}-01` : "");
  const onDrop = (to: string) => (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData("text/plain");
    const item = d?.items.find((x) => x.id === id);
    if (!item || item.state === to) return;
    move.run(item, to).then((r) => { if (r) { toast.push({ tone: "success", title: `Đã chuyển sang ${WORK_STATE_LABEL[to]}` }); state.reload(); } });
  };
  const needSel = (msg: string) => (!canManage ? "Cần quyền quản lý lộ trình" : selected ? null : msg);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Lộ trình và backlog SEO"
        subtitle="Chuyển mục tiêu thành công việc có phụ thuộc và nguồn lực. Không xếp lịch trước dependency; giới hạn WIP theo nhóm."
        actions={
          <>
            <Button icon={<CalendarRange className="h-4 w-4" />} onClick={() => setDialog("sprint")} disabledReason={canManage ? (d ? null : "Đang tải dữ liệu") : "Cần quyền quản lý lộ trình"}>Tạo sprint</Button>
            <Button icon={<Bot className="h-4 w-4" />} onClick={() => selected && setF({ id: selected.id })} disabledReason={needSel("Chọn một công việc trên bảng để giao agent trong ngăn chi tiết")}>Giao agent</Button>
            <Button icon={<ArrowUpDown className="h-4 w-4" />} onClick={() => selected && setF({ id: selected.id })} disabledReason={needSel("Chọn một công việc trên bảng để đổi ưu tiên")}>Đổi ưu tiên</Button>
            <Button icon={<FlaskConical className="h-4 w-4" />} loading={runSim.pending} onClick={() => runSim.run().then((r) => { if (r) { setSim(r); setDialog("simulate"); } })}>Mô phỏng</Button>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setDialog("create")} disabledReason={canManage ? (d ? null : "Đang tải dữ liệu") : "Cần quyền quản lý lộ trình"}>Thêm công việc</Button>
            <Button variant="primary" icon={<Lock className="h-4 w-4" />} onClick={() => { setBaselineName(""); setDialog("baseline"); }} disabledReason={canManage ? null : "Cần quyền quản lý lộ trình"}>Khóa baseline</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(data) => (
          <>
            {data.schedule_conflicts.length ? (
              <Notice tone="warning" title={`${data.schedule_conflicts.length} công việc có hạn trước phụ thuộc`}>
                {data.schedule_conflicts.map((c) => <p key={`${c.from_id}-${c.to_id}`} className="text-sm"><button type="button" className="font-semibold text-primary" onClick={() => setF({ id: c.to_id })}>{c.to_title}</button>: hạn {c.to_due} trước "{c.from_title}" ({c.from_due})</p>)}
              </Notice>
            ) : null}
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-4">
              <div className="space-y-5 xl:col-span-3">
                <Card title="Lộ trình 90 ngày" subtitle="Theo hạn hoàn thành; bấm một mục để xem chi tiết">
                  {nowIso ? <RoadmapLanes items={data.items} nowIso={nowIso} onOpen={(id) => setF({ id })} /> : null}
                </Card>
                <Card title="Backlog và sprint" actions={<SegmentedControl label="Kiểu xem" value={f.view === "table" ? "table" : "board"} onChange={(v) => setF({ view: v === "board" ? null : v })} options={[{ key: "board", label: "Board" }, { key: "table", label: "Bảng" }]} />}>
                  <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <FilterSelect label="Vai trò" value={f.role} onChange={(v) => setF({ role: v || null })} options={Object.entries(ROLE_LABEL).map(([v, l]) => ({ value: v, label: l }))} />
                    <FilterSelect label="Người phụ trách" value={f.owner} onChange={(v) => setF({ owner: v || null })} options={data.members.map((m) => ({ value: m.id, label: m.name }))} />
                    <FilterSelect label="Sprint" value={f.sprint} onChange={(v) => setF({ sprint: v || null })} options={data.summary.sprints.map((s) => ({ value: s, label: s }))} />
                    <div><label htmlFor="rm-q" className="mb-1 block text-xs font-semibold text-navy">Tìm công việc</label><Input id="rm-q" value={f.q} onChange={(e) => setF({ q: e.target.value || null })} /></div>
                  </div>
                  {f.view === "table" ? (
                    <DataTable<WorkItem> caption="Danh sách công việc" rowKey={(i) => i.id} rows={data.items} onRowClick={(i) => setF({ id: i.id })} empty={<EmptyState title="Không có công việc" />} columns={[
                      { key: "title", header: "Công việc", sticky: true, cell: (i) => <span className="font-semibold text-navy">{i.title}{i.schedule_conflict ? <span className="block text-[11px] font-normal text-danger">Hạn trước phụ thuộc</span> : null}</span> },
                      { key: "state", header: "Trạng thái", cell: (i) => <StatusBadge tone={WORK_STATE_TONE[i.state]}>{WORK_STATE_LABEL[i.state]}</StatusBadge> },
                      { key: "owner", header: "Người phụ trách", cell: (i) => i.owner_name ?? <span className="text-muted">Chưa giao</span> },
                      { key: "agent", header: "Agent", hideable: true, cell: (i) => i.agent_code ?? "N/A" },
                      { key: "role", header: "Vai trò", cell: (i) => ROLE_LABEL[i.role] ?? i.role },
                      { key: "hours", header: "Ước tính", align: "right", cell: (i) => `${i.estimate_hours} giờ` },
                      { key: "due", header: "Hạn", cell: (i) => i.due_date ?? "N/A" },
                      { key: "deps", header: "Phụ thuộc", cell: (i) => (i.predecessors.length ? <span className="text-xs">{i.predecessors.map((p) => p.title).join(", ")}</span> : <span className="text-xs text-muted">Không</span>) },
                      { key: "sprint", header: "Sprint", hideable: true, cell: (i) => i.sprint ?? "N/A" },
                      { key: "priority", header: "Ưu tiên", cell: (i) => priorityBadge(i.priority) },
                      { key: "outcome", header: "Chỉ số kết quả", hideable: true, defaultHidden: true, cell: (i) => <span className="text-xs">{i.outcome_metric ?? "N/A"}</span> },
                      { key: "acceptance", header: "Nghiệm thu", hideable: true, defaultHidden: true, cell: (i) => <span className="text-xs">{i.acceptance ?? "N/A"}</span> }
                    ]} mobileCard={(i) => <WorkCard i={i} onOpen={() => setF({ id: i.id })} draggable={false} selected={i.id === f.id} />} />
                  ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-5">
                      {BOARD.map((col) => {
                        const items = data.items.filter((i) => i.state === col);
                        return (
                          <section key={col} aria-label={`${WORK_STATE_LABEL[col]}: ${items.length} công việc`} onDragOver={(e) => { if (canManage) { e.preventDefault(); setDragOver(col); } }} onDragLeave={() => setDragOver(null)} onDrop={onDrop(col)}
                            className={`min-h-[120px] rounded-lg border p-2 ${dragOver === col ? "border-primary bg-primary-soft/40" : "border-border bg-subtle/60"}`}>
                            <h3 className="mb-2 flex items-center justify-between text-sm font-bold text-navy">{WORK_STATE_LABEL[col]} <span className="rounded-full bg-surface px-2 text-xs text-muted">{items.length}</span></h3>
                            <div className="space-y-2">{items.map((i) => <WorkCard key={i.id} i={i} onOpen={() => setF({ id: i.id })} draggable={canManage} selected={i.id === f.id} />)}</div>
                          </section>
                        );
                      })}
                    </div>
                  )}
                  <p className="mt-2 text-xs text-muted">{canManage ? "Kéo thẻ để đổi trạng thái; server kiểm tra phụ thuộc và giới hạn WIP. Dùng bàn phím: mở thẻ và đổi trạng thái trong ngăn chi tiết." : "Bạn chỉ có quyền xem lộ trình."}</p>
                </Card>
              </div>

              <div className="space-y-5">
                <Card title="Nguồn lực theo vai trò" subtitle={`So với năng lực tháng ${data.capacity.month}`}>
                  <ul className="space-y-3">
                    {data.capacity.rows.map((r) => (
                      <li key={r.role}>
                        <div className="mb-1 flex justify-between text-sm"><span className="text-navy">{ROLE_LABEL[r.role] ?? r.role}</span><span className={`tabular-nums ${r.status === "over" ? "font-bold text-danger" : r.status === "unknown" ? "text-muted" : ""}`}>{r.demand_hours} / {r.capacity_hours ?? "chưa khai báo"} giờ</span></div>
                        {r.capacity_hours !== null ? <ProgressBar value={r.demand_hours} max={Math.max(1, r.capacity_hours)} tone={r.status === "over" ? "danger" : (r.ratio ?? 0) > 0.8 ? "warning" : "info"} label={`${ROLE_LABEL[r.role] ?? r.role}: ${r.demand_hours} trên ${r.capacity_hours} giờ`} /> : <p className="text-[11px] text-muted">Chưa khai báo năng lực: không coi là đủ</p>}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-xs text-muted">{data.capacity.note}</p>
                </Card>
                <Card title="Giới hạn WIP theo nhóm" subtitle={`Cấu hình ${data.wip.version}`}>
                  <ul className="divide-y divide-border text-sm">{data.wip.rows.map((w) => (
                    <li key={w.role} className="flex items-center justify-between py-1.5"><span>{ROLE_LABEL[w.role] ?? w.role}</span><span className="flex gap-2"><StatusBadge tone="neutral" icon={false}>≤ {w.limit}</StatusBadge><StatusBadge tone={w.over ? "danger" : w.in_progress ? "success" : "neutral"} icon={false}>{w.in_progress} đang làm</StatusBadge></span></li>
                  ))}</ul>
                </Card>
                <Card title="Baseline">
                  {data.baseline ? (
                    <KeyValue items={[{ label: "Tên", value: data.baseline.name }, { label: "Khoá bởi", value: `${data.baseline.locked_by_name} · ${dateTime(data.baseline.created_at)}` }, { label: "Số công việc", value: data.baseline.item_count }, { label: "Lệch hạn so với baseline", value: `${data.baseline.drifted} công việc` }]} />
                  ) : <EmptyState title="Chưa khoá baseline" />}
                </Card>
              </div>
            </div>

            <ItemDrawer item={selected} data={data} canManage={canManage} onClose={() => setF({ id: null })} onChanged={state.reload} />
            <CreateItemDialog open={dialog === "create"} onClose={() => setDialog(null)} data={data} onDone={(id) => { setF({ id }); state.reload(); }} />
            <SprintDialog open={dialog === "sprint"} onClose={() => setDialog(null)} data={data} onDone={state.reload} />
            <Modal open={dialog === "baseline"} onClose={() => setDialog(null)} title="Khóa baseline lộ trình" size="sm" footer={
              <>
                <Button onClick={() => setDialog(null)}>Huỷ</Button>
                <Button variant="primary" loading={lock.pending} disabledReason={baselineName.trim().length < 3 ? "Nhập tên baseline (ít nhất 3 ký tự)" : null} onClick={() => lock.run().then((r) => { if (r) { toast.push({ tone: "success", title: `Đã khoá baseline ${r.item_count} công việc` }); setDialog(null); state.reload(); } })}>Khóa baseline</Button>
              </>
            }>
              <p className="mb-3 text-sm text-muted">Chụp hạn, trạng thái và ước tính hiện tại để đo trôi lịch về sau. Baseline không chặn chỉnh sửa.</p>
              <Field label="Tên baseline" htmlFor="bl-name" required><Input id="bl-name" value={baselineName} onChange={(e) => setBaselineName(e.target.value)} placeholder="Baseline tuần 48" /></Field>
              <div className="mt-3"><ApiErrorNotice error={lock.error} /></div>
            </Modal>
            <Modal open={dialog === "simulate"} onClose={() => setDialog(null)} title="Mô phỏng lộ trình hiện tại" size="lg" footer={<Button onClick={() => setDialog(null)}>Đóng</Button>}>
              {sim ? <SimView sim={sim} /> : null}
              <p className="mt-3 text-xs text-muted">Mô phỏng không ghi dữ liệu. Muốn xem ảnh hưởng của việc đổi hạn, mở công việc và bấm "Xem trước lịch mới".</p>
            </Modal>
          </>
        )}
      </ApiState>
    </div>
  );
}
