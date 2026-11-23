"use client";
/**
 * M17 Công việc của tôi (máy tính) + M36 Công việc trên điện thoại (<768px).
 * Nhóm Hôm nay / Sắp tới / Quá hạn / Chờ nghiệm thu theo múi giờ người xem (server tính); tab Tất cả / Của tôi / Tôi giao có số đếm.
 * Nút "Cập nhật" mở hộp thoại tiến độ + ghi chú; menu "…" chỉ hiện lệnh hợp lệ (server kiểm tra lại).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, CheckCircle2, ChevronDown, ChevronRight, ClipboardList, Flag, FolderKanban, Paperclip, Plus, Search, User } from "lucide-react";
import { Button, Checkbox, Select, StatusBadge, cn } from "@taki/design-system";
import { api, qs, useApi, useUrlState, type UseApiState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { ApiState, PageHeader } from "./page";
import { Avatar, EmptyHint, FileChip, SearchBox, type FileViewDto } from "./common";
import { DueText, ProgressDialog, ProgressLine, TaskMenu, TaskStatus, useG3Action, useTaskCommand, type TaskCommandDto, type TaskItemDto } from "./g3-common";

interface TaskListDto {
  view: string;
  status: string;
  groups: { key: string; label: string; count: number; items: TaskItemDto[] }[];
  counts: { all: number; mine: number; assigned_by_me: number; team: number };
  bucket_counts: Record<string, number>;
  done_count: number;
  total: number;
  projects: { id: string; code: string; name: string; color: string | null }[];
  now: string;
}

const STATUS_OPTIONS = [
  { key: "open", label: "Đang mở" },
  { key: "assigned", label: "Đã giao" },
  { key: "accepted", label: "Đã nhận" },
  { key: "in_progress", label: "Đang làm" },
  { key: "blocked", label: "Bị chặn" },
  { key: "review", label: "Chờ nghiệm thu" },
  { key: "declined", label: "Từ chối nhận" },
  { key: "done", label: "Hoàn thành" },
  { key: "all", label: "Tất cả" }
];

const UPDATABLE = ["accepted", "in_progress", "blocked"];

/** Nút chính của một dòng: Nhận việc / Cập nhật / Nghiệm thu / Xem. */
function primaryOf(t: TaskItemDto): { kind: "command"; cmd: TaskCommandDto } | { kind: "update" } | { kind: "open"; label: string } {
  const accept = t.commands.find((c) => c.key === "accept");
  if (accept) return { kind: "command", cmd: accept };
  if (t.is_mine && UPDATABLE.includes(t.status)) return { kind: "update" };
  if (t.commands.some((c) => c.key === "approve")) return { kind: "open", label: "Nghiệm thu" };
  if (t.status === "declined" && t.commands.some((c) => c.key === "assign")) return { kind: "open", label: "Giao lại" };
  return { kind: "open", label: "Xem" };
}

export function MyTasksScreen() {
  const router = useRouter();
  const [f, setF] = useUrlState({ view: "mine", status: "open", project: "", q: "", m: "today" });
  const [search, setSearch] = React.useState(f.q);
  React.useEffect(() => {
    const h = setTimeout(() => { if (search !== f.q) setF({ q: search || null }); }, 300);
    return () => clearTimeout(h);
  }, [search, f.q, setF]);
  const state = useApi<TaskListDto>(`/tasks${qs({ view: f.view, status: f.status, project_id: f.project, q: f.q })}`);
  useRealtime(["task.updated", "resync"], () => state.reload());
  const [progressFor, setProgressFor] = React.useState<TaskItemDto | null>(null);
  const cmd = useTaskCommand(() => state.reload());
  const runPrimary = (t: TaskItemDto) => {
    const p = primaryOf(t);
    if (p.kind === "command") cmd.run(t, p.cmd);
    else if (p.kind === "update") setProgressFor(t);
    else router.push(`/tasks/${t.id}`);
  };

  return (
    <div>
      {/* Máy tính / máy tính bảng: M17 */}
      <div className="hidden md:block">
        <PageHeader
          title={<span className="inline-flex items-center gap-2"><ClipboardList className="h-7 w-7 text-primary" aria-hidden />Công việc của tôi</span>}
          actions={<Link href="/tasks/new" className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong"><Plus className="h-4 w-4" aria-hidden />Tạo công việc</Link>}
        />
        <div className="rounded-lg border border-border bg-surface p-3 shadow-card">
          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Phạm vi công việc" className="flex gap-1 rounded-lg bg-subtle p-1">
              {([["all", "Tất cả"], ["mine", "Của tôi"], ["assigned_by_me", "Tôi giao"]] as const).map(([k, label]) => (
                <button key={k} role="tab" type="button" aria-selected={f.view === k} onClick={() => setF({ view: k })} className={cn("min-h-[36px] rounded-md px-3 text-sm font-semibold", f.view === k ? "bg-primary text-white" : "text-navy hover:bg-surface")}>
                  {label} ({state.data ? state.data.counts[k] : "…"})
                </button>
              ))}
            </div>
            <label className="sr-only" htmlFor="g3-status">Trạng thái</label>
            <Select id="g3-status" className="w-auto min-w-[170px]" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
              {STATUS_OPTIONS.map((o) => <option key={o.key} value={o.key}>Trạng thái: {o.label}</option>)}
            </Select>
            <label className="sr-only" htmlFor="g3-project">Dự án</label>
            <Select id="g3-project" className="w-auto min-w-[170px]" value={f.project} onChange={(e) => setF({ project: e.target.value || null })}>
              <option value="">Dự án: Tất cả</option>
              {(state.data?.projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            <SearchBox className="ml-auto w-full min-w-[200px] sm:w-64" value={search} onChange={setSearch} placeholder="Tìm công việc…" label="Tìm công việc" />
          </div>
        </div>
        <div className="mt-4">
          <ApiState state={state}>
            {(d) => d.groups.length ? (
              <div className="space-y-3">
                {d.groups.map((g) => <TaskGroup key={g.key} group={g} onPrimary={runPrimary} onCommand={(t, c) => cmd.run(t, c)} onUpdate={setProgressFor} />)}
              </div>
            ) : (
              <div className="rounded-lg border border-border bg-surface">
                <EmptyHint icon={<CheckCircle2 className="h-6 w-6" />} title="Không có công việc phù hợp" description={f.q || f.project || f.status !== "open" ? "Thử bỏ bớt bộ lọc hoặc đổi từ khoá." : "Bạn chưa có việc đang mở. Tạo việc mới hoặc xem bảng dự án."} action={<Link href="/tasks/new" className="text-sm font-semibold text-primary hover:underline">Tạo công việc</Link>} />
              </div>
            )}
          </ApiState>
        </div>
      </div>

      {/* Điện thoại: M36 */}
      <div className="md:hidden">
        <MobileTasks f={f} setF={setF} state={state} search={search} setSearch={setSearch} onUpdate={setProgressFor} onCommand={(t, c) => cmd.run(t, c)} />
      </div>

      <ProgressDialog task={progressFor} open={Boolean(progressFor)} onClose={() => setProgressFor(null)} onDone={() => state.reload()} />
      {cmd.dialog}
    </div>
  );
}

function TaskGroup({ group, onPrimary, onCommand, onUpdate }: { group: TaskListDto["groups"][number]; onPrimary: (t: TaskItemDto) => void; onCommand: (t: TaskItemDto, c: TaskCommandDto) => void; onUpdate: (t: TaskItemDto) => void }) {
  const [open, setOpen] = React.useState(group.key !== "done" && group.key !== "cancelled");
  const id = `g3-group-${group.key}`;
  const danger = group.key === "overdue";
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-surface shadow-card" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((x) => !x)} className={cn("flex w-full items-center gap-2 px-4 py-2.5 text-left text-[15px] font-bold", danger ? "bg-danger-soft text-danger" : "bg-table-head text-navy")}>
          <ChevronDown className={cn("h-4 w-4 transition-transform", !open && "-rotate-90")} aria-hidden />
          {group.label} ({group.count})
        </button>
      </h2>
      {open ? (
        <ul id={id} className="divide-y divide-border">
          {group.items.map((t) => <TaskRow key={t.id} t={t} onPrimary={onPrimary} onCommand={onCommand} onUpdate={onUpdate} />)}
        </ul>
      ) : null}
    </section>
  );
}

function TaskRow({ t, onPrimary, onCommand, onUpdate }: { t: TaskItemDto; onPrimary: (t: TaskItemDto) => void; onCommand: (t: TaskItemDto, c: TaskCommandDto) => void; onUpdate: (t: TaskItemDto) => void }) {
  const p = primaryOf(t);
  const label = p.kind === "command" ? p.cmd.label : p.kind === "update" ? "Cập nhật" : p.label;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,2.4fr)_130px_minmax(0,1.2fr)_minmax(0,1.2fr)_auto]">
      <div className="min-w-0">
        <Link href={`/tasks/${t.id}`} className="block truncate text-[15px] font-semibold text-navy hover:text-primary hover:underline">{t.title}</Link>
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] text-muted">
          <FolderKanban className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">{t.project ? `Dự án: ${t.project.name}` : "Việc ngoài dự án"} · {t.code}</span>
        </p>
        {t.status === "blocked" && t.blocked_reason ? <p className="mt-0.5 truncate text-xs text-danger">Bị chặn: {t.blocked_reason}</p> : null}
        {t.status === "declined" && t.decline_reason ? <p className="mt-0.5 truncate text-xs text-danger">Từ chối nhận: {t.decline_reason}</p> : null}
      </div>
      <div className="hidden lg:block"><TaskStatus task={t} /></div>
      <div className="hidden min-w-0 items-center gap-2 lg:flex">
        <Avatar member={t.assignee} size={30} />
        <span className="min-w-0 text-sm leading-tight">
          <span className="block truncate font-medium text-navy">{t.assignee?.display_name ?? "Chưa giao"}</span>
          {t.is_mine ? <span className="text-xs text-muted">(Bạn)</span> : null}
        </span>
      </div>
      <div className="hidden min-w-0 items-start gap-2 lg:flex">
        <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
        <DueText label={t.due_label} />
      </div>
      <div className="flex items-center justify-end gap-1">
        <span className="lg:hidden"><TaskStatus task={t} /></span>
        <Button size="sm" variant={p.kind === "command" ? "primary" : "secondary"} onClick={() => onPrimary(t)}>{label}</Button>
        <TaskMenu task={t} onCommand={(c) => onCommand(t, c)} extra={[{ key: "open", label: "Mở chi tiết", onSelect: () => { window.location.href = `/tasks/${t.id}`; } }, ...(t.is_mine && UPDATABLE.includes(t.status) && p.kind !== "update" ? [{ key: "update", label: "Cập nhật tiến độ", onSelect: () => onUpdate(t) }] : [])]} />
      </div>
      <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted lg:hidden">
        <span className="inline-flex items-center gap-1"><User className="h-3.5 w-3.5" aria-hidden />{t.assignee?.display_name ?? "Chưa giao"}{t.is_mine ? " (Bạn)" : ""}</span>
        <span className="inline-flex items-center gap-1"><CalendarDays className="h-3.5 w-3.5" aria-hidden /><DueText label={t.due_label} className="text-xs" /></span>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- M36 điện thoại

function MobileTasks({ f, setF, state, search, setSearch, onUpdate, onCommand }: {
  f: Record<string, string>;
  setF: (p: Record<string, string | null>) => void;
  state: UseApiState<TaskListDto>;
  search: string;
  setSearch: (v: string) => void;
  onUpdate: (t: TaskItemDto) => void;
  onCommand: (t: TaskItemDto, c: TaskCommandDto) => void;
}) {
  const [searching, setSearching] = React.useState(Boolean(f.q));
  const chip = f.status === "done" ? "done" : f.view === "team" ? "team" : f.m === "today" && f.view === "mine" ? "today" : "mine";
  const d = state.data;
  const todayCount = d && f.view === "mine" && f.status === "open" ? (d.bucket_counts.today ?? 0) + (d.bucket_counts.overdue ?? 0) : null;
  const chips = [
    { key: "today", label: `Hôm nay${todayCount !== null ? ` (${todayCount})` : ""}`, set: { view: "mine", status: "open", m: "today" } },
    { key: "mine", label: "Của tôi", set: { view: "mine", status: "open", m: "all" } },
    { key: "team", label: "Nhóm", set: { view: "team", status: "open", m: "all" } },
    { key: "done", label: "Đã hoàn thành", set: { view: "mine", status: "done", m: "all" } }
  ];
  const items = d ? d.groups.flatMap((g) => g.items).filter((i) => chip !== "today" || i.bucket === "today" || i.bucket === "overdue") : [];
  const heading = chip === "today" ? "Danh sách công việc hôm nay" : chip === "team" ? "Công việc của nhóm" : chip === "done" ? "Việc đã hoàn thành" : "Việc của tôi";
  return (
    <div className="-mx-4 -mt-4">
      <div className="bg-primary px-4 pb-4 pt-1 text-white">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-[24px] font-extrabold">Công việc</h1>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setSearching((x) => !x)} aria-label="Tìm trong công việc" aria-expanded={searching} className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><Search className="h-5 w-5" /></button>
            <Link href="/tasks/new" className="inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 text-sm font-semibold hover:bg-white/10"><Plus className="h-4 w-4" aria-hidden />Tạo việc</Link>
          </div>
        </div>
        {searching ? <input aria-label="Tìm công việc" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tìm công việc…" className="mt-2 h-11 w-full rounded-lg bg-white px-3 text-sm text-text outline-none" /> : null}
      </div>
      <div className="flex gap-2 overflow-x-auto px-4 py-3" role="tablist" aria-label="Lọc công việc">
        {chips.map((c) => (
          <button key={c.key} role="tab" type="button" aria-selected={chip === c.key} onClick={() => setF(c.set)} className={cn("min-h-[44px] shrink-0 rounded-full border px-4 text-sm font-semibold", chip === c.key ? "border-primary bg-primary text-white" : "border-border bg-surface text-navy")}>
            {c.label}
          </button>
        ))}
      </div>
      <div className="px-4">
        <h2 className="mb-2 text-[17px] font-bold text-navy">{heading}</h2>
        <ApiState state={state} skeletonRows={4}>
          {() => items.length ? (
            <ul className="space-y-2">
              {items.map((t) => <MobileTaskItem key={t.id} t={t} onUpdate={onUpdate} onCommand={onCommand} onChanged={() => state.reload()} />)}
            </ul>
          ) : (
            <div className="rounded-lg border border-border bg-surface"><EmptyHint icon={<CheckCircle2 className="h-6 w-6" />} title={chip === "today" ? "Hôm nay không có việc đến hạn" : "Không có công việc"} description="Xem các việc sắp tới ở mục Của tôi." /></div>
          )}
        </ApiState>
      </div>
    </div>
  );
}

interface TaskDetailLite { checklist: { id: string; text: string; done: boolean }[]; evidence: { id: string; file: FileViewDto | null; url: string | null; note: string | null }[]; version: number; progress: number; permissions: { can_edit_checklist: boolean } }

function MobileTaskItem({ t, onUpdate, onCommand, onChanged }: { t: TaskItemDto; onUpdate: (t: TaskItemDto) => void; onCommand: (t: TaskItemDto, c: TaskCommandDto) => void; onChanged: () => void }) {
  const [open, setOpen] = React.useState(false);
  const detail = useApi<TaskDetailLite>(open ? `/tasks/${t.id}` : null);
  useRealtime(["task.updated"], (e) => { if (open && e.data?.id === t.id) detail.reload(); });
  const toggle = useG3Action(async (key: string, itemId: string, done: boolean) => (await api.post(`/tasks/${t.id}/checklist`, { action: "toggle", item_id: itemId, done, expected_version: detail.data!.version }, key)).data);
  const { me } = useSession();
  const p = primaryOf(t);
  const tone = t.due_label?.tone;
  const id = `m-task-${t.id}`;
  return (
    <li className={cn("rounded-lg border bg-surface shadow-card", open ? "border-primary/40" : "border-border")}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((x) => !x)} className="flex min-h-[56px] w-full items-center gap-3 px-3 py-2.5 text-left">
        <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-md border-2", t.status === "done" ? "border-success bg-success text-white" : "border-border-strong")} aria-hidden>
          {t.status === "done" ? <CheckCircle2 className="h-4 w-4" /> : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold text-navy">{t.title}</span>
          <span className={cn("block text-[13px]", tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-muted")}>Hạn: {t.due_label?.text ?? "Chưa có hạn"}</span>
        </span>
        {t.is_overdue ? <StatusBadge tone="danger">Quá hạn</StatusBadge> : t.status === "review" ? <StatusBadge tone="warning">Chờ nghiệm thu</StatusBadge> : null}
        <ChevronRight className={cn("h-5 w-5 shrink-0 text-muted transition-transform", open && "rotate-90")} aria-hidden />
      </button>
      {open ? (
        <div id={id} className="space-y-3 border-t border-border px-3 pb-3 pt-2.5 text-sm">
          <dl className="space-y-1.5">
            <div className="flex items-center gap-2"><User className="h-4 w-4 text-muted" aria-hidden /><dt className="text-muted">Người giao:</dt><dd className="font-medium text-navy">{t.creator?.id === me?.id ? "Bạn" : t.creator?.display_name ?? "Chưa rõ"}</dd></div>
            <div className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-muted" aria-hidden /><dt className="text-muted">Hạn hoàn thành:</dt><dd className={cn("font-medium", tone === "danger" ? "text-danger" : "text-navy")}>{t.due_label?.text ?? "Chưa có hạn"}</dd></div>
            <div className="flex items-center gap-2"><Flag className="h-4 w-4 text-muted" aria-hidden /><dt className="text-muted">Ưu tiên:</dt><dd className={cn("font-semibold", t.priority === "high" || t.priority === "urgent" ? "text-danger" : "text-navy")}>{t.priority_label}</dd></div>
          </dl>
          <ProgressLine value={t.progress} />
          <ApiState state={detail} skeletonRows={2}>
            {(d) => (
              <>
                {d.checklist.length ? (
                  <fieldset>
                    <legend className="mb-1 flex items-center gap-1.5 font-semibold text-navy"><ClipboardList className="h-4 w-4" aria-hidden />Danh sách kiểm tra ({d.checklist.filter((c) => c.done).length}/{d.checklist.length})</legend>
                    <div className="space-y-1">
                      {d.checklist.map((c) => (
                        <div key={c.id} className="min-h-[44px] py-1">
                          <Checkbox label={c.text} checked={c.done} disabled={!d.permissions.can_edit_checklist || toggle.pending} onChange={async (v) => { const r = await toggle.run(c.id, v); if (r) { detail.reload(); onChanged(); } else detail.reload(); }} />
                        </div>
                      ))}
                    </div>
                  </fieldset>
                ) : null}
                <div>
                  <p className="mb-1 flex items-center gap-1.5 font-semibold text-navy"><Paperclip className="h-4 w-4" aria-hidden />Minh chứng ({d.evidence.length})</p>
                  {d.evidence.length ? (
                    <div className="space-y-2">
                      {d.evidence.map((e) => e.file ? <FileChip key={e.id} file={e.file} compact /> : e.url ? <a key={e.id} href={e.url} target="_blank" rel="noopener noreferrer" className="block truncate text-primary underline">{e.url}</a> : <p key={e.id} className="text-text">{e.note}</p>)}
                    </div>
                  ) : <p className="text-muted">Chưa có minh chứng.</p>}
                </div>
              </>
            )}
          </ApiState>
          <div className="flex flex-col gap-2">
            {p.kind === "update" ? <FullButton primary onClick={() => onUpdate(t)}>Cập nhật</FullButton> : p.kind === "command" ? <FullButton primary onClick={() => onCommand(t, p.cmd)}>{p.cmd.label}</FullButton> : null}
            {t.commands.filter((c) => c.key === "submit_review" || c.key === "start" || c.key === "complete").map((c) => <FullButton key={c.key} onClick={() => onCommand(t, c)}>{c.label}</FullButton>)}
            <Link href={`/tasks/${t.id}`} className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-border text-sm font-semibold text-navy">Mở chi tiết</Link>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function FullButton({ primary, onClick, children }: { primary?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={cn("min-h-[48px] w-full rounded-md text-[15px] font-semibold", primary ? "bg-primary text-white hover:bg-primary-strong" : "border border-border-strong bg-surface text-navy hover:bg-subtle")}>
      {children}
    </button>
  );
}
