"use client";
/**
 * M18 Bảng dự án: header (tên + sao, phòng, thời gian, tiến độ, số thành viên), tabs Tổng quan / Bảng công việc / Danh sách /
 * Tiến độ / Tệp / Thành viên / Cài đặt. Kanban kéo thả HTML5: chỉ thả được vào cột có lệnh hợp lệ cho người xem (server kiểm tra lại);
 * phương án bàn phím: menu "Chuyển sang…" trên từng thẻ. "+ Thêm công việc" ở mỗi cột mở form tạo việc có sẵn dự án.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CalendarDays, CheckCircle2, Filter, FolderOpen, LayoutGrid, List, MoreHorizontal, Plus, Timer, Users, X } from "lucide-react";
import { Button, Card, Checkbox, Field, Input, Notice, Select, Tabs, Textarea, cn, useToast } from "@taki/design-system";
import { api, qs, useApi, useUrlState, type UseApiState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dm, dmy } from "@/lib/format";
import { ApiState } from "./page";
import { Avatar, EmptyHint, FileChip, MemberPicker, SearchBox, StatTile, type FileViewDto, type MemberLite } from "./common";
import { DueText, PriorityTag, ProgressLine, TaskStatus, useG3Action, useTaskCommand, type TaskItemDto } from "./g3-common";
import { StarButton, type ProjectDto } from "./g3-projects";

interface Move { to: string; command: string; requires_reason: boolean; requires_blocked: boolean }
type BoardItem = TaskItemDto & { moves: Move[] };
interface BoardDto { project_id: string; columns: { key: string; label: string; count: number; items: BoardItem[] }[]; total: number; cancelled_count: number; assignees: MemberLite[]; can_create: boolean; can_manage: boolean; now: string }

const TABS = [
  { key: "overview", label: "Tổng quan" },
  { key: "board", label: "Bảng công việc" },
  { key: "list", label: "Danh sách" },
  { key: "timeline", label: "Tiến độ" },
  { key: "files", label: "Tệp" },
  { key: "members", label: "Thành viên" },
  { key: "settings", label: "Cài đặt" }
] as const;
type TabKey = (typeof TABS)[number]["key"];

const COL_STYLE: Record<string, string> = {
  draft: "bg-subtle text-muted",
  assigned: "bg-subtle text-navy",
  in_progress: "bg-primary-soft text-primary",
  blocked: "bg-danger-soft text-danger",
  review: "bg-warning-soft text-warning",
  done: "bg-success-soft text-success",
  declined: "bg-danger-soft text-danger"
};

export function ProjectBoardScreen({ id }: { id: string }) {
  const project = useApi<ProjectDto>(`/projects/${id}`);
  const [f, setF] = useUrlState({ tab: "board", mode: "kanban", assignee: "", priority: "", q: "", overdue: "" });
  const [search, setSearch] = React.useState(f.q);
  React.useEffect(() => {
    const h = setTimeout(() => { if (search !== f.q) setF({ q: search || null }); }, 300);
    return () => clearTimeout(h);
  }, [search, f.q, setF]);
  const board = useApi<BoardDto>(`/projects/${id}/board${qs({ assignee: f.assignee, priority: f.priority, q: f.q, overdue: f.overdue })}`);
  useRealtime(["task.updated", "resync"], (e) => {
    if (e.type === "resync" || !e.data?.project_id || e.data.project_id === id) {
      board.reload();
      project.reload();
    }
  });
  const tab = (TABS.some((t) => t.key === f.tab) ? f.tab : "board") as TabKey;
  return (
    <div>
      <ApiState state={project}>
        {(p) => (
          <>
            <div className="mb-4 rounded-lg border border-border bg-surface px-4 py-3 shadow-card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <FolderOpen className="h-7 w-7 shrink-0 text-primary" aria-hidden />
                    <h1 className="text-[24px] font-extrabold leading-tight text-navy md:text-[26px]">Dự án: {p.name}</h1>
                    <StarButton project={p} onChanged={() => project.reload()} />
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-text">
                    <span className="inline-flex items-center gap-1.5"><Users className="h-4 w-4 text-muted" aria-hidden />{p.department?.name ?? "Chưa gắn phòng"}</span>
                    <span className="inline-flex items-center gap-1.5"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />{dmy(p.start_date)} - {dmy(p.end_date)}</span>
                    <span className="inline-flex items-center gap-1.5"><Timer className="h-4 w-4 text-muted" aria-hidden />Tiến độ: <strong className="text-navy">{p.progress === null ? "Chưa có việc" : `${p.progress}%`}</strong></span>
                  </div>
                </div>
                <button type="button" onClick={() => setF({ tab: "members" })} className="inline-flex h-10 items-center gap-2 rounded-md border border-border px-3 text-sm font-semibold text-navy hover:bg-subtle" aria-label={`${p.member_count} thành viên, mở danh sách`}>
                  <Users className="h-4 w-4" aria-hidden />{p.member_count}
                </button>
              </div>
              <Tabs className="mt-3" tabs={TABS.map((t) => ({ key: t.key, label: t.label }))} value={tab} onChange={(k) => setF({ tab: k })} />
            </div>
            {tab === "overview" ? <Overview p={p} board={board} onOpenBoard={() => setF({ tab: "board" })} /> : null}
            {tab === "board" || tab === "list" ? (
              <BoardArea p={p} board={board} f={f} setF={setF} search={search} setSearch={setSearch} mode={tab === "list" ? "list" : (f.mode as "kanban" | "list")} onMode={(m) => setF(tab === "list" ? { tab: m === "kanban" ? "board" : "list", mode: m } : { mode: m })} />
            ) : null}
            {tab === "timeline" ? <Timeline board={board} /> : null}
            {tab === "files" ? <ProjectFiles id={p.id} /> : null}
            {tab === "members" ? <Members p={p} onChanged={() => project.reload()} /> : null}
            {tab === "settings" ? <Settings p={p} onChanged={() => project.reload()} /> : null}
          </>
        )}
      </ApiState>
    </div>
  );
}

// ---------------------------------------------------------------- Bảng + danh sách

function BoardArea({ p, board, f, setF, search, setSearch, mode, onMode }: { p: ProjectDto; board: UseApiState<BoardDto>; f: Record<string, string>; setF: (x: Record<string, string | null>) => void; search: string; setSearch: (v: string) => void; mode: "kanban" | "list"; onMode: (m: "kanban" | "list") => void }) {
  const cmd = useTaskCommand(() => board.reload());
  const [dragging, setDragging] = React.useState<BoardItem | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const move = (t: BoardItem, to: string) => {
    const m = t.moves.find((x) => x.to === to);
    const col = board.data?.columns.find((c) => c.key === to);
    if (!m) return;
    cmd.run(t, { key: m.command, label: `Chuyển sang ${col?.label ?? to}`, requires_reason: m.requires_reason, requires_blocked: m.requires_blocked }, { endpoint: `/projects/${p.id}/board/move`, body: { task_id: t.id, to_status: to } });
  };
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Kiểu hiển thị" className="flex rounded-lg border border-border bg-surface p-0.5">
          <button type="button" aria-pressed={mode === "kanban"} onClick={() => onMode("kanban")} className={cn("inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 text-sm font-semibold", mode === "kanban" ? "bg-primary-soft text-primary" : "text-navy")}><LayoutGrid className="h-4 w-4" aria-hidden />Bảng Kanban</button>
          <button type="button" aria-pressed={mode === "list"} onClick={() => onMode("list")} className={cn("inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 text-sm font-semibold", mode === "list" ? "bg-primary-soft text-primary" : "text-navy")}><List className="h-4 w-4" aria-hidden />Danh sách</button>
        </div>
        <Filter className="h-4 w-4 text-muted" aria-hidden />
        <label className="sr-only" htmlFor="g3-b-assignee">Người làm</label>
        <Select id="g3-b-assignee" className="w-auto" value={f.assignee} onChange={(e) => setF({ assignee: e.target.value || null })}>
          <option value="">Tất cả người làm</option>
          {(board.data?.assignees ?? []).map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </Select>
        <label className="sr-only" htmlFor="g3-b-priority">Ưu tiên</label>
        <Select id="g3-b-priority" className="w-auto" value={f.priority} onChange={(e) => setF({ priority: e.target.value || null })}>
          <option value="">Mọi mức ưu tiên</option><option value="urgent">Khẩn cấp</option><option value="high">Cao</option><option value="medium">Trung bình</option><option value="low">Thấp</option>
        </Select>
        <label className="inline-flex min-h-[36px] items-center gap-2 text-sm text-navy"><input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={f.overdue === "1"} onChange={(e) => setF({ overdue: e.target.checked ? "1" : null })} />Chỉ việc quá hạn</label>
        <SearchBox className="ml-auto w-full sm:w-64" value={search} onChange={setSearch} placeholder="Tìm công việc…" label="Tìm công việc trong dự án" />
      </div>
      <ApiState state={board}>
        {(b) => mode === "kanban" ? (
          <>
            <div className="flex gap-3 overflow-x-auto pb-3" aria-label="Bảng Kanban">
              {b.columns.map((c) => {
                const canDrop = Boolean(dragging?.moves.some((m) => m.to === c.key));
                return (
                  <section key={c.key} aria-labelledby={`col-${c.key}`} className={cn("flex w-[260px] shrink-0 flex-col rounded-lg border bg-surface", over === c.key && canDrop ? "border-primary ring-2 ring-primary/30" : dragging && !canDrop && !c.items.some((i) => i.id === dragging.id) ? "border-border opacity-60" : "border-border")}
                    onDragOver={(e) => { if (canDrop) { e.preventDefault(); setOver(c.key); } }}
                    onDragLeave={() => setOver((x) => (x === c.key ? null : x))}
                    onDrop={(e) => { e.preventDefault(); setOver(null); if (dragging && canDrop) move(dragging, c.key); setDragging(null); }}>
                    <h2 id={`col-${c.key}`} className={cn("flex items-center justify-between rounded-t-lg px-3 py-2 text-sm font-bold", COL_STYLE[c.key])}>
                      {c.label}<span className="rounded-full bg-surface px-2 text-xs tabular-nums text-navy">{c.count}</span>
                    </h2>
                    <ul className="flex min-h-[80px] flex-1 flex-col gap-2 p-2">
                      {c.items.map((t) => <BoardCard key={t.id} t={t} columns={b.columns} onDragStart={() => setDragging(t)} onDragEnd={() => { setDragging(null); setOver(null); }} onMove={(to) => move(t, to)} />)}
                      {!c.items.length ? <li className="px-2 py-3 text-center text-xs text-muted">Chưa có việc</li> : null}
                    </ul>
                    {b.can_create ? (
                      <Link href={`/tasks/new?project=${p.id}`} className="m-2 mt-0 inline-flex min-h-[36px] items-center justify-center gap-1 rounded-md text-sm font-semibold text-muted hover:bg-subtle hover:text-primary"><Plus className="h-4 w-4" aria-hidden />Thêm công việc</Link>
                    ) : null}
                  </section>
                );
              })}
            </div>
            <p className="text-xs text-muted">Kéo thả thẻ sang cột được tô sáng, hoặc dùng menu "Chuyển sang…" trên thẻ. Chỉ các bước chuyển hợp lệ với vai trò của bạn mới được chấp nhận.{b.cancelled_count ? ` ${b.cancelled_count} việc đã huỷ không hiển thị.` : ""}</p>
          </>
        ) : (
          <TaskTable items={b.columns.flatMap((c) => c.items)} />
        )}
      </ApiState>
      {cmd.dialog}
    </div>
  );
}

function BoardCard({ t, columns, onDragStart, onDragEnd, onMove }: { t: BoardItem; columns: BoardDto["columns"]; onDragStart: () => void; onDragEnd: () => void; onMove: (to: string) => void }) {
  const [menu, setMenu] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  const label = (k: string) => columns.find((c) => c.key === k)?.label ?? { in_progress: "Đang làm", blocked: "Bị chặn", review: "Chờ nghiệm thu", done: "Hoàn thành", assigned: "Đã giao", declined: "Từ chối nhận" }[k] ?? k;
  return (
    <li draggable={t.moves.length > 0} onDragStart={(e) => { e.dataTransfer.setData("text/plain", t.id); e.dataTransfer.effectAllowed = "move"; onDragStart(); }} onDragEnd={onDragEnd}
      className={cn("rounded-md border border-border bg-surface p-2.5 shadow-card", t.moves.length ? "cursor-grab active:cursor-grabbing" : "", t.status === "in_progress" && "border-primary/30")}>
      <div className="flex items-start justify-between gap-1">
        <span className="text-[11px] font-semibold text-muted">{t.code}</span>
        <div className="relative" ref={ref}>
          <button type="button" aria-haspopup="menu" aria-expanded={menu} aria-label={`Thao tác cho ${t.code}`} onClick={() => setMenu((x) => !x)} className="-mr-1 -mt-1 grid h-7 w-7 place-items-center rounded text-muted hover:bg-subtle"><MoreHorizontal className="h-4 w-4" /></button>
          {menu ? (
            <ul role="menu" className="absolute right-0 top-full z-30 mt-1 w-52 rounded-lg border border-border bg-surface py-1 shadow-lg" onKeyDown={(e) => { if (e.key === "Escape") setMenu(false); }}>
              <li role="none"><Link role="menuitem" href={`/tasks/${t.id}`} className="block px-3 py-2 text-sm text-navy hover:bg-subtle">Mở chi tiết</Link></li>
              {t.moves.length ? <li role="none" className="px-3 pt-1 text-[11px] font-semibold uppercase text-muted">Chuyển sang…</li> : <li className="px-3 py-2 text-xs text-muted">Không có bước chuyển hợp lệ cho bạn</li>}
              {t.moves.map((m) => <li key={m.to} role="none"><button role="menuitem" type="button" className="w-full px-3 py-2 text-left text-sm text-navy hover:bg-subtle" onClick={() => { setMenu(false); onMove(m.to); }}>{label(m.to)}</button></li>)}
            </ul>
          ) : null}
        </div>
      </div>
      <Link href={`/tasks/${t.id}`} className="mt-0.5 block text-[13px] font-semibold leading-snug text-navy hover:text-primary hover:underline">{t.title}</Link>
      {t.status === "blocked" && t.blocked_reason ? <p className="mt-1.5 flex items-start gap-1 text-[11px] font-semibold text-danger"><AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden /><span className="line-clamp-2" title={t.blocked_reason}>{t.blocked_reason}</span></p> : null}
      {t.status === "declined" && t.decline_reason ? <p className="mt-1.5 line-clamp-2 text-[11px] text-danger" title={t.decline_reason}>Từ chối: {t.decline_reason}</p> : null}
      {t.status === "in_progress" ? <div className="mt-2"><ProgressLine value={t.progress} /></div> : null}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className={cn("inline-flex items-center gap-1 text-[12px]", t.due_label?.tone === "danger" ? "font-semibold text-danger" : "text-muted")}>
          <CalendarDays className="h-3.5 w-3.5" aria-hidden />{t.due_at ? dmy(t.due_at) : "Chưa có hạn"}
        </span>
        <span className="flex items-center gap-1">
          {t.status === "done" ? <CheckCircle2 className="h-4 w-4 text-success" aria-label="Hoàn thành" /> : null}
          <Avatar member={t.assignee} size={24} />
        </span>
      </div>
    </li>
  );
}

function TaskTable({ items }: { items: TaskItemDto[] }) {
  const sorted = [...items].sort((a, b) => String(a.due_at ?? "9999").localeCompare(String(b.due_at ?? "9999")));
  if (!sorted.length) return <div className="rounded-lg border border-border bg-surface"><EmptyHint title="Không có công việc phù hợp bộ lọc" /></div>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-card">
      <table className="w-full min-w-[820px] text-sm">
        <caption className="sr-only">Danh sách công việc của dự án</caption>
        <thead className="bg-table-head text-left text-xs font-semibold uppercase text-muted">
          <tr><th className="px-3 py-2">Mã</th><th className="px-3 py-2">Công việc</th><th className="px-3 py-2">Người làm</th><th className="px-3 py-2">Trạng thái</th><th className="px-3 py-2">Ưu tiên</th><th className="px-3 py-2">Hạn</th><th className="w-40 px-3 py-2">Tiến độ</th></tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sorted.map((t) => (
            <tr key={t.id} className="hover:bg-subtle/50">
              <td className="whitespace-nowrap px-3 py-2 text-xs font-semibold text-muted">{t.code}</td>
              <td className="px-3 py-2"><Link href={`/tasks/${t.id}`} className="font-semibold text-navy hover:text-primary hover:underline">{t.title}</Link>{t.blocked_reason && t.status === "blocked" ? <span className="block text-xs text-danger">{t.blocked_reason}</span> : null}</td>
              <td className="px-3 py-2"><span className="flex items-center gap-2"><Avatar member={t.assignee} size={24} />{t.assignee?.display_name ?? "Chưa giao"}</span></td>
              <td className="px-3 py-2"><TaskStatus task={t} /></td>
              <td className="px-3 py-2"><PriorityTag priority={t.priority} label={t.priority_label} /></td>
              <td className="px-3 py-2"><DueText label={t.due_label} /></td>
              <td className="px-3 py-2"><ProgressLine value={t.progress} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Tổng quan, tiến độ, tệp

function Overview({ p, board, onOpenBoard }: { p: ProjectDto; board: UseApiState<BoardDto>; onOpenBoard: () => void }) {
  const items = board.data?.columns.flatMap((c) => c.items) ?? [];
  const overdue = items.filter((i) => i.is_overdue);
  const blocked = items.filter((i) => i.status === "blocked");
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Tiến độ dự án" value={p.progress === null ? "Chưa có việc" : `${p.progress}%`} hint="Trung bình tiến độ các việc chưa huỷ" />
        <StatTile label="Việc hoàn thành" value={`${p.counts.done}/${p.counts.total}`} tone="good" />
        <StatTile label="Việc quá hạn" value={p.counts.overdue} tone={p.counts.overdue ? "bad" : "neutral"} />
        <StatTile label="Thành viên" value={p.member_count} />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card title="Giới thiệu dự án">
          <p className="whitespace-pre-wrap text-sm text-text">{p.description ?? "Chưa có mô tả."}</p>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
            <dt className="text-muted">Phụ trách</dt><dd className="flex items-center gap-2 font-semibold text-navy"><Avatar member={p.owner} size={22} />{p.owner?.display_name}</dd>
            <dt className="text-muted">Mã việc</dt><dd className="font-semibold text-navy">{p.task_prefix}-…</dd>
            <dt className="text-muted">Hoàn tất trực tiếp</dt><dd className="font-semibold text-navy">{p.allow_direct_complete ? "Cho phép với việc không cần nghiệm thu" : "Không, mọi việc phải nghiệm thu"}</dd>
          </dl>
        </Card>
        <Card title="Cần chú ý" actions={<Button size="sm" variant="link" onClick={onOpenBoard}>Mở bảng công việc</Button>}>
          {overdue.length || blocked.length ? (
            <ul className="space-y-2">
              {[...blocked, ...overdue.filter((o) => o.status !== "blocked")].map((t) => (
                <li key={t.id} className="flex items-start justify-between gap-2 text-sm">
                  <Link href={`/tasks/${t.id}`} className="min-w-0 font-semibold text-navy hover:underline">{t.code} · {t.title}<span className="block text-xs font-normal text-danger">{t.status === "blocked" ? `Bị chặn: ${t.blocked_reason}` : t.due_label?.hint}</span></Link>
                  <Avatar member={t.assignee} size={24} />
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">Không có việc quá hạn hoặc bị chặn.</p>}
        </Card>
      </div>
    </div>
  );
}

function Timeline({ board }: { board: UseApiState<BoardDto> }) {
  return (
    <ApiState state={board}>
      {(b) => {
        const items = b.columns.flatMap((c) => c.items).filter((i) => i.due_at).sort((a, c) => String(a.due_at).localeCompare(String(c.due_at)));
        const byDay = new Map<string, TaskItemDto[]>();
        for (const i of items) {
          const k = dmy(i.due_at);
          byDay.set(k, [...(byDay.get(k) ?? []), i]);
        }
        return items.length ? (
          <Card title="Mốc theo hạn hoàn thành" subtitle="Hạn hiện hành; việc đã đổi hạn hiển thị hạn gốc để đối chiếu">
            <ol className="relative space-y-4 border-l-2 border-border pl-5">
              {[...byDay.entries()].map(([day, list]) => (
                <li key={day}>
                  <span className="absolute -left-[7px] mt-1 h-3 w-3 rounded-full border-2 border-surface bg-primary" aria-hidden />
                  <p className="text-sm font-bold text-navy">{day}</p>
                  <ul className="mt-1 space-y-1.5">
                    {list.map((t) => (
                      <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 sm:grid-cols-[minmax(0,1fr)_120px_160px]">
                        <Link href={`/tasks/${t.id}`} className="min-w-0 truncate text-sm text-navy hover:underline">{t.code} · {t.title}{t.due_changed && t.original_due_at ? <span className="ml-1 text-xs text-muted">(hạn gốc {dm(t.original_due_at)})</span> : null}</Link>
                        <TaskStatus task={t} />
                        <span className="hidden sm:block"><ProgressLine value={t.progress} /></span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </Card>
        ) : <div className="rounded-lg border border-border bg-surface"><EmptyHint title="Chưa có việc có hạn" /></div>;
      }}
    </ApiState>
  );
}

function ProjectFiles({ id }: { id: string }) {
  const state = useApi<{ items: { file: FileViewDto; task: { id: string; code: string; title: string }; attached_at: string }[] }>(`/projects/${id}/files`);
  return (
    <ApiState state={state}>
      {(d) => d.items.length ? (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {d.items.map((x) => (
            <li key={`${x.task.id}-${x.file.id}`} className="space-y-1">
              <FileChip file={x.file} />
              <p className="text-xs text-muted">Minh chứng của <Link href={`/tasks/${x.task.id}`} className="font-semibold text-primary hover:underline">{x.task.code} {x.task.title}</Link> · {dmy(x.attached_at)}</p>
            </li>
          ))}
        </ul>
      ) : <div className="rounded-lg border border-border bg-surface"><EmptyHint title="Chưa có tệp minh chứng" description="Tệp được thêm ở chi tiết từng công việc sẽ hiện ở đây." /></div>}
    </ApiState>
  );
}

// ---------------------------------------------------------------- Thành viên, cài đặt

interface MemberRowDto { member: MemberLite | null; role: string; is_owner: boolean; added_at: string; open_count: number; overdue_count: number; estimate_hours: number | null; estimate_note: string | null }
const ROLE_LABEL: Record<string, string> = { manager: "Quản lý", member: "Thành viên", viewer: "Chỉ xem" };

function Members({ p, onChanged }: { p: ProjectDto; onChanged: () => void }) {
  const toast = useToast();
  const state = useApi<{ items: MemberRowDto[]; can_manage: boolean }>(`/projects/${p.id}/members`);
  const [who, setWho] = React.useState<MemberLite[]>([]);
  const [role, setRole] = React.useState("member");
  const add = useG3Action(async (key: string, memberId: string, r: string) => (await api.post(`/projects/${p.id}/members`, { member_id: memberId, role: r }, key)).data);
  const remove = useG3Action(async (key: string, memberId: string) => (await api.post(`/projects/${p.id}/members/${memberId}/remove`, {}, key)).data);
  return (
    <ApiState state={state}>
      {(d) => (
        <div className="space-y-4">
          {d.can_manage ? (
            <Card title="Thêm thành viên">
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_180px_auto] md:items-end">
                <MemberPicker id="g3-pm-add" label="Thành viên" value={who} onChange={(v) => setWho(v.slice(-1))} exclude={d.items.map((i) => i.member?.id ?? "")} />
                <Field label="Vai trò" htmlFor="g3-pm-role"><Select id="g3-pm-role" value={role} onChange={(e) => setRole(e.target.value)}><option value="member">Thành viên</option><option value="manager">Quản lý</option><option value="viewer">Chỉ xem</option></Select></Field>
                <Button variant="primary" loading={add.pending} disabledReason={who.length ? null : "Chọn thành viên"} onClick={async () => { if (await add.run(who[0].id, role)) { toast.push({ tone: "success", title: "Đã thêm thành viên" }); setWho([]); state.reload(); onChanged(); } }}>Thêm</Button>
              </div>
            </Card>
          ) : null}
          <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-card">
            <table className="w-full min-w-[640px] text-sm">
              <caption className="sr-only">Thành viên dự án</caption>
              <thead className="bg-table-head text-left text-xs font-semibold uppercase text-muted"><tr><th className="px-3 py-2">Thành viên</th><th className="px-3 py-2">Vai trò</th><th className="px-3 py-2">Việc đang mở</th><th className="px-3 py-2">Quá hạn</th><th className="px-3 py-2">Ước lượng việc mở</th><th className="px-3 py-2"><span className="sr-only">Thao tác</span></th></tr></thead>
              <tbody className="divide-y divide-border">
                {d.items.map((m) => (
                  <tr key={m.member?.id}>
                    <td className="px-3 py-2"><span className="flex items-center gap-2"><Avatar member={m.member} size={28} /><span><span className="block font-semibold text-navy">{m.member?.display_name}</span><span className="text-xs text-muted">{m.member?.title}</span></span></span></td>
                    <td className="px-3 py-2">{d.can_manage && !m.is_owner ? (
                      <><label className="sr-only" htmlFor={`role-${m.member?.id}`}>Vai trò của {m.member?.display_name}</label><Select id={`role-${m.member?.id}`} className="h-9 w-auto" value={m.role} onChange={async (e) => { if (await add.run(m.member!.id, e.target.value)) state.reload(); }}><option value="member">Thành viên</option><option value="manager">Quản lý</option><option value="viewer">Chỉ xem</option></Select></>
                    ) : <span className="font-medium text-navy">{m.is_owner ? "Chủ dự án" : ROLE_LABEL[m.role]}</span>}</td>
                    <td className="px-3 py-2 tabular-nums">{m.open_count}</td>
                    <td className={cn("px-3 py-2 tabular-nums", m.overdue_count ? "font-semibold text-danger" : "")}>{m.overdue_count}</td>
                    <td className="px-3 py-2">{m.estimate_hours !== null ? `${m.estimate_hours} giờ` : <span className="text-xs text-muted">{m.estimate_note}</span>}</td>
                    <td className="px-3 py-2 text-right">{d.can_manage && !m.is_owner ? <button type="button" aria-label={`Gỡ ${m.member?.display_name} khỏi dự án`} className="grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-danger-soft hover:text-danger" onClick={async () => { if (await remove.run(m.member!.id)) { state.reload(); onChanged(); } }}><X className="h-4 w-4" /></button> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">Ước lượng chỉ cộng khi mọi việc đang mở đã có ước lượng; nếu chưa, chỉ hiển thị số việc.</p>
        </div>
      )}
    </ApiState>
  );
}

function Settings({ p, onChanged }: { p: ProjectDto; onChanged: () => void }) {
  const toast = useToast();
  const [name, setName] = React.useState(p.name);
  const [desc, setDesc] = React.useState(p.description ?? "");
  const [start, setStart] = React.useState(p.start_date ?? "");
  const [end, setEnd] = React.useState(p.end_date ?? "");
  const [direct, setDirect] = React.useState(p.allow_direct_complete);
  const [visibility, setVisibility] = React.useState(p.visibility);
  const [status, setStatus] = React.useState(p.status);
  React.useEffect(() => { setName(p.name); setDesc(p.description ?? ""); setStart(p.start_date ?? ""); setEnd(p.end_date ?? ""); setDirect(p.allow_direct_complete); setVisibility(p.visibility); setStatus(p.status); }, [p]);
  const act = useG3Action(async (key: string) => (await api.patch(`/projects/${p.id}`, { expected_version: p.version, name: name.trim(), description: desc.trim() || null, start_date: start || null, end_date: end || null, allow_direct_complete: direct, visibility, status }, key)).data);
  const ro = !p.can_manage;
  return (
    <Card title="Cài đặt dự án" subtitle={ro ? "Chỉ quản lý dự án được đổi cài đặt" : undefined}>
      <fieldset disabled={ro} className="space-y-4">
        <Field label="Tên dự án" htmlFor="g3-ps-name" required><Input id="g3-ps-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Mô tả" htmlFor="g3-ps-desc"><Textarea id="g3-ps-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Bắt đầu" htmlFor="g3-ps-start"><Input id="g3-ps-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Kết thúc" htmlFor="g3-ps-end"><Input id="g3-ps-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          <Field label="Phạm vi xem" htmlFor="g3-ps-vis"><Select id="g3-ps-vis" value={visibility} onChange={(e) => setVisibility(e.target.value)}><option value="members">Thành viên dự án</option><option value="department">Cả phòng ban</option><option value="company">Toàn công ty</option></Select></Field>
          <Field label="Trạng thái" htmlFor="g3-ps-status"><Select id="g3-ps-status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="active">Đang chạy</option><option value="completed">Đã kết thúc</option><option value="archived">Đã lưu trữ</option></Select></Field>
        </div>
        <Checkbox label="Cho phép hoàn tất trực tiếp việc đơn giản" description="Tắt: mọi việc trong dự án phải qua nghiệm thu trước khi Hoàn thành." checked={direct} onChange={setDirect} />
      </fieldset>
      {act.last.current ? <Notice tone="danger" className="mt-3">{act.last.current.message}</Notice> : null}
      <div className="mt-4 flex justify-end">
        <Button variant="primary" loading={act.pending} disabledReason={ro ? "Chỉ quản lý dự án được đổi cài đặt" : name.trim().length < 3 ? "Tên dự án tối thiểu 3 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu cài đặt dự án" }); } onChanged(); }}>Lưu cài đặt</Button>
      </div>
    </Card>
  );
}
