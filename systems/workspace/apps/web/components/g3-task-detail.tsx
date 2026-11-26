"use client";
/**
 * M19 Chi tiết công việc: tiêu đề + trạng thái (menu lệnh khả dụng), CTA chính theo trạng thái, người thực hiện, hạn (hạn gốc nếu đã đổi),
 * ưu tiên, thẻ, mô tả, checklist, tiêu chí nghiệm thu, tệp minh chứng (tải từng phần), lịch sử hoạt động có lọc, người duyệt,
 * tin nguồn theo quyền. Hộp thoại: đổi hạn (bắt buộc lý do), báo bị chặn, từ chối nhận, yêu cầu sửa, cập nhật tiến độ, sửa, giao lại.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarDays, ChevronDown, CheckSquare, ClipboardCheck, Flag, FolderKanban, History, Link2, ListChecks, Lock, MessageSquare, Paperclip, Pencil, Plus, Tag, User, UserCheck } from "lucide-react";
import { Button, Card, Field, Input, Modal, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { api, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";
import { ApiState, PageHeader } from "./page";
import { Avatar, DropZone, FileChip, MemberPicker, UploadQueue, useUploader, type FileViewDto, type MemberLite } from "./common";
import { DueDialog, DueText, ProgressDialog, ProgressLine, TaskStatus, useG3Action, useTaskCommand, type TaskCommandDto, type TaskItemDto } from "./g3-common";

interface TaskDetailDto extends TaskItemDto {
  description: string | null;
  acceptance_criteria: { id: string; text: string; met: boolean }[];
  checklist: { id: string; text: string; done: boolean }[];
  created_at: string;
  review_submitted_at: string | null;
  allow_direct_complete: boolean;
  source: { visible: false; label: string } | { visible: true; conversation_id: string; conversation_name: string | null; sender: MemberLite | null; body: string; created_at: string; link: string } | null;
  due_changes: { id: string; old_due_at: string | null; new_due_at: string; reason: string; changed_by: MemberLite | null; changed_at: string }[];
  evidence: { id: string; kind: string; file: FileViewDto | null; file_id: string | null; url: string | null; note: string | null; added_by: MemberLite | null; created_at: string; can_remove: boolean }[];
  comments: { id: string; author: MemberLite | null; body: string; created_at: string }[];
  events: { id: string; action: string; category: string; actor: MemberLite | null; text: string; reason: string | null; at: string; data: any }[];
  permissions: { is_assignee: boolean; is_reviewer: boolean; is_manager: boolean; can_edit: boolean; can_reassign: boolean; can_change_due: boolean; change_due_reason: string | null; can_update_progress: boolean; can_edit_checklist: boolean; can_check_criteria: boolean; can_add_evidence: boolean; can_comment: boolean };
  now: string;
}

const CTA_ORDER = ["accept", "start", "submit_review", "complete", "approve", "unblock", "reopen"];
const EVENT_FILTERS = [
  { key: "all", label: "Tất cả" },
  { key: "status", label: "Trạng thái" },
  { key: "progress", label: "Tiến độ" },
  { key: "file", label: "Tệp" },
  { key: "comment", label: "Bình luận" },
  { key: "due", label: "Đổi hạn" }
];

export function TaskDetailScreen({ id }: { id: string }) {
  const state = useApi<TaskDetailDto>(`/tasks/${id}`);
  useRealtime(["task.updated", "resync"], (e) => { if (e.type === "resync" || e.data?.id === id) state.reload(); });
  const [url, setUrl] = useUrlState({ action: "" });
  const [progressOpen, setProgressOpen] = React.useState(false);
  const [dueOpen, setDueOpen] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [reassignOpen, setReassignOpen] = React.useState(false);
  const cmd = useTaskCommand(() => state.reload());
  // Thẻ chat "Cập nhật" mở trang với ?action=update
  React.useEffect(() => {
    if (url.action === "update" && state.data?.permissions.can_update_progress) {
      setProgressOpen(true);
      setUrl({ action: null });
    }
  }, [url.action, state.data, setUrl]);

  return (
    <div>
      <ApiState state={state}>
        {(t) => {
          const ctas = CTA_ORDER.map((k) => t.commands.find((c) => c.key === k)).filter(Boolean) as TaskCommandDto[];
          const primary = ctas[0] ?? null;
          const secondary = t.commands.filter((c) => c !== primary && ["request_changes", "decline", "block"].includes(c.key));
          return (
            <>
              <PageHeader
                breadcrumb={[{ href: "/tasks", label: "Công việc" }, { href: `/tasks/${t.id}`, label: "Chi tiết công việc" }]}
                title={<span className="inline-flex min-w-0 items-center gap-2"><CheckSquare className="h-7 w-7 shrink-0 text-primary" aria-hidden /><span className="break-words">{t.title}</span></span>}
                badges={<StatusMenu task={t} onCommand={(c) => cmd.run(t, c)} />}
                actions={
                  <>
                    {secondary.map((c) => <Button key={c.key} variant={c.key === "decline" ? "danger" : "secondary"} onClick={() => cmd.run(t, c)}>{c.label}</Button>)}
                    {t.permissions.can_update_progress ? <Button onClick={() => setProgressOpen(true)}>Cập nhật tiến độ</Button> : null}
                    {t.status === "declined" && t.permissions.can_reassign ? <Button variant="primary" onClick={() => setReassignOpen(true)}>Giao lại</Button> : null}
                    {primary ? <Button variant="primary" icon={<ClipboardCheck className="h-4 w-4" />} loading={cmd.pending} onClick={() => cmd.run(t, primary)}>{primary.label}</Button> : null}
                  </>
                }
              />
              <p className="-mt-3 mb-4 flex flex-wrap items-center gap-2 text-sm text-muted">
                <FolderKanban className="h-4 w-4" aria-hidden />
                {t.project ? <Link href={`/projects/${t.project.id}`} className="hover:text-primary hover:underline">Dự án: {t.project.name}</Link> : <span>Việc ngoài dự án</span>}
                <span>· {t.code}</span>
                {t.requires_review ? <span>· Cần nghiệm thu</span> : <span>· Hoàn tất trực tiếp</span>}
              </p>
              {t.status === "blocked" ? (
                <div role="alert" className="mb-4 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm">
                  <p className="font-semibold text-danger">Bị chặn: {t.blocked_reason}</p>
                  <p className="text-text">Cần hỗ trợ: {t.blocked_helper?.display_name ?? "chưa rõ"}{t.blocked_eta ? ` · Dự kiến gỡ: ${dmy(t.blocked_eta)}` : ""}</p>
                </div>
              ) : null}
              {t.status === "declined" && t.decline_reason ? <div role="alert" className="mb-4 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm"><span className="font-semibold text-danger">Từ chối nhận việc:</span> {t.decline_reason}</div> : null}

              <InfoRow t={t} onChangeDue={() => setDueOpen(true)} onEdit={() => setEditOpen(true)} />

              <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                <div className="min-w-0 space-y-5">
                  <Card title="Mô tả công việc" icon={<ListChecks className="h-5 w-5" />} actions={t.permissions.can_edit ? <button type="button" onClick={() => setEditOpen(true)} aria-label="Sửa mô tả" className="grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-subtle hover:text-primary"><Pencil className="h-4 w-4" /></button> : null}>
                    {t.description ? <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-text">{t.description}</p> : <p className="text-sm text-muted">Chưa có mô tả.</p>}
                  </Card>
                  <ChecklistCard t={t} onChanged={() => state.reload()} />
                  <CriteriaCard t={t} onChanged={() => state.reload()} />
                  <CommentsCard t={t} onChanged={() => state.reload()} />
                </div>
                <div className="min-w-0 space-y-5">
                  <EvidenceCard t={t} onChanged={() => state.reload()} />
                  <HistoryCard t={t} />
                  <SourceCard t={t} />
                </div>
              </div>

              <ProgressDialog task={t} open={progressOpen} onClose={() => setProgressOpen(false)} onDone={() => state.reload()} />
              <DueDialog task={t} open={dueOpen} onClose={() => setDueOpen(false)} onDone={() => state.reload()} />
              <EditDialog t={t} open={editOpen} onClose={() => setEditOpen(false)} onDone={() => state.reload()} />
              <ReassignDialog t={t} open={reassignOpen} onClose={() => setReassignOpen(false)} onDone={() => state.reload()} />
            </>
          );
        }}
      </ApiState>
      {cmd.dialog}
    </div>
  );
}

function StatusMenu({ task, onCommand }: { task: TaskDetailDto; onCommand: (c: TaskCommandDto) => void }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`Trạng thái: ${task.status_label}. Mở lệnh khả dụng`} onClick={() => setOpen((x) => !x)} className="inline-flex items-center gap-1 rounded-full">
        <TaskStatus task={task} />
        <ChevronDown className="h-4 w-4 text-muted" aria-hidden />
      </button>
      {open ? (
        <ul role="menu" className="absolute left-0 top-full z-30 mt-1 w-56 rounded-lg border border-border bg-surface py-1 shadow-lg" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
          {task.commands.length ? task.commands.map((c) => (
            <li key={c.key} role="none"><button role="menuitem" type="button" className="w-full px-3 py-2 text-left text-sm text-navy hover:bg-subtle" onClick={() => { setOpen(false); onCommand(c); }}>{c.label}</button></li>
          )) : <li className="px-3 py-2 text-sm text-muted">Bạn không có lệnh nào ở trạng thái này</li>}
        </ul>
      ) : null}
    </div>
  );
}

function InfoRow({ t, onChangeDue, onEdit }: { t: TaskDetailDto; onChangeDue: () => void; onEdit: () => void }) {
  const cell = "flex min-w-0 flex-col gap-1.5 px-4 py-3";
  return (
    <div className="grid grid-cols-1 divide-y divide-border rounded-lg border border-border bg-surface shadow-card sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-5 lg:divide-x">
      <div className={cell}>
        <span className="flex items-center gap-1.5 text-xs text-muted"><User className="h-3.5 w-3.5" aria-hidden />Người thực hiện</span>
        <span className="flex items-center gap-2"><Avatar member={t.assignee} size={28} /><span className="truncate font-semibold text-navy">{t.assignee?.display_name ?? "Chưa giao"}</span></span>
        {t.collaborators.length ? <span className="text-xs text-muted">Phối hợp: {t.collaborators.map((c) => c.display_name).join(", ")}</span> : null}
      </div>
      <div className={cell}>
        <span className="flex items-center gap-1.5 text-xs text-muted"><CalendarDays className="h-3.5 w-3.5" aria-hidden />Hạn hoàn thành</span>
        <DueText label={t.due_label} className="font-semibold" />
        {t.due_changed && t.original_due_at ? <span className="text-xs text-muted">Hạn gốc: {timeOf(t.original_due_at)} {dmy(t.original_due_at)}</span> : null}
        <span><Button size="sm" variant="link" disabledReason={t.permissions.can_change_due ? null : t.permissions.change_due_reason} onClick={onChangeDue}>Đổi hạn</Button></span>
      </div>
      <div className={cell}>
        <span className="flex items-center gap-1.5 text-xs text-muted"><Flag className="h-3.5 w-3.5" aria-hidden />Độ ưu tiên</span>
        <span className={cn("font-semibold", t.priority === "high" || t.priority === "urgent" ? "text-danger" : t.priority === "medium" ? "text-warning" : "text-navy")}>{t.priority_label}</span>
        {t.estimate_hours !== null ? <span className="text-xs text-muted">Ước lượng: {t.estimate_hours} giờ</span> : <span className="text-xs text-muted">Chưa ước lượng công sức</span>}
      </div>
      <div className={cell}>
        <span className="flex items-center gap-1.5 text-xs text-muted"><Tag className="h-3.5 w-3.5" aria-hidden />Thẻ</span>
        <span className="flex flex-wrap gap-1.5">
          {t.tags.length ? t.tags.map((g) => <span key={g} className="rounded-md bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">{g}</span>) : <span className="text-sm text-muted">Chưa có thẻ</span>}
          {t.permissions.can_edit ? <button type="button" onClick={onEdit} className="rounded-md px-1.5 text-xs font-semibold text-primary hover:underline">Sửa</button> : null}
        </span>
      </div>
      <div className={cell}>
        <span className="flex items-center gap-1.5 text-xs text-muted"><UserCheck className="h-3.5 w-3.5" aria-hidden />Người nghiệm thu</span>
        {t.requires_review ? <span className="flex items-center gap-2"><Avatar member={t.reviewer} size={28} /><span className="truncate font-semibold text-navy">{t.reviewer?.display_name ?? "Chưa chọn"}</span></span> : <span className="text-sm text-muted">Không cần nghiệm thu</span>}
        <span className="text-xs text-muted">Giao bởi {t.creator?.display_name ?? "chưa rõ"}</span>
      </div>
    </div>
  );
}

function ChecklistCard({ t, onChanged }: { t: TaskDetailDto; onChanged: () => void }) {
  const [text, setText] = React.useState("");
  const act = useG3Action(async (key: string, body: Record<string, unknown>) => (await api.post(`/tasks/${t.id}/checklist`, { ...body, expected_version: t.version }, key)).data);
  const done = t.checklist.filter((c) => c.done).length;
  const pctV = t.checklist.length ? Math.round((done / t.checklist.length) * 100) : 0;
  return (
    <Card title={`Checklist (${done}/${t.checklist.length})`} icon={<ListChecks className="h-5 w-5" />}>
      {t.checklist.length ? <div className="mb-3"><ProgressLine value={pctV} label={`Checklist hoàn thành ${pctV}%`} /></div> : null}
      <ul className="space-y-1">
        {t.checklist.map((c) => (
          <li key={c.id}>
            <label className={cn("flex min-h-[36px] items-center gap-2.5 rounded-md px-1 text-sm", t.permissions.can_edit_checklist ? "cursor-pointer hover:bg-subtle" : "opacity-80")}>
              <input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={c.done} disabled={!t.permissions.can_edit_checklist || act.pending} onChange={async (e) => { await act.run({ action: "toggle", item_id: c.id, done: e.target.checked }); onChanged(); }} />
              <span className={cn("text-text", c.done && "text-muted line-through")}>{c.text}</span>
            </label>
          </li>
        ))}
      </ul>
      {!t.checklist.length ? <p className="text-sm text-muted">Chưa có mục kiểm tra.</p> : null}
      {t.permissions.can_edit_checklist ? (
        <form className="mt-3 flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!text.trim()) return; const r = await act.run({ action: "add", text: text.trim() }); if (r) setText(""); onChanged(); }}>
          <Input aria-label="Thêm mục kiểm tra" placeholder="Thêm mục kiểm tra…" value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" icon={<Plus className="h-4 w-4" />} disabledReason={text.trim() ? null : "Nhập nội dung mục"} loading={act.pending}>Thêm</Button>
        </form>
      ) : null}
    </Card>
  );
}

function CriteriaCard({ t, onChanged }: { t: TaskDetailDto; onChanged: () => void }) {
  const act = useG3Action(async (key: string, itemId: string, met: boolean) => (await api.post(`/tasks/${t.id}/criteria`, { item_id: itemId, met, expected_version: t.version }, key)).data);
  return (
    <Card title="Tiêu chí nghiệm thu" icon={<ClipboardCheck className="h-5 w-5" />} subtitle={t.permissions.can_check_criteria ? "Đánh dấu từng tiêu chí đạt trước khi nghiệm thu" : t.requires_review ? `Người nghiệm thu: ${t.reviewer?.display_name ?? "chưa chọn"}` : undefined}>
      {t.acceptance_criteria.length ? (
        <ul className="space-y-1.5">
          {t.acceptance_criteria.map((c) => (
            <li key={c.id}>
              <label className="flex items-start gap-2.5 text-sm">
                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-success)]" checked={c.met} disabled={!t.permissions.can_check_criteria || act.pending} onChange={async (e) => { await act.run(c.id, e.target.checked); onChanged(); }} aria-label={`Tiêu chí: ${c.text}`} />
                <span className="text-text">{c.text}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">Chưa có tiêu chí nghiệm thu.</p>}
    </Card>
  );
}

function CommentsCard({ t, onChanged }: { t: TaskDetailDto; onChanged: () => void }) {
  const [body, setBody] = React.useState("");
  const act = useG3Action(async (key: string) => (await api.post(`/tasks/${t.id}/comments`, { body: body.trim() }, key)).data);
  return (
    <Card title={`Bình luận (${t.comments.length})`} icon={<MessageSquare className="h-5 w-5" />}>
      <ul className="space-y-3">
        {t.comments.map((c) => (
          <li key={c.id} className="flex gap-2.5">
            <Avatar member={c.author} size={30} />
            <div className="min-w-0 flex-1 rounded-lg bg-subtle px-3 py-2">
              <p className="text-xs text-muted"><span className="font-semibold text-navy">{c.author?.display_name}</span> · {timeOf(c.created_at)} {dmy(c.created_at)}</p>
              <p className="whitespace-pre-wrap break-words text-sm text-text">{c.body}</p>
            </div>
          </li>
        ))}
      </ul>
      <form className="mt-3 space-y-2" onSubmit={async (e) => { e.preventDefault(); const r = await act.run(); if (r) { setBody(""); onChanged(); } }}>
        <Textarea aria-label="Viết bình luận" rows={2} placeholder="Viết bình luận…" value={body} onChange={(e) => setBody(e.target.value)} />
        <div className="flex justify-end"><Button type="submit" size="sm" variant="primary" loading={act.pending} disabledReason={body.trim() ? null : "Nhập nội dung bình luận"}>Gửi bình luận</Button></div>
      </form>
    </Card>
  );
}

function EvidenceCard({ t, onChanged }: { t: TaskDetailDto; onChanged: () => void }) {
  const toast = useToast();
  const [linkOpen, setLinkOpen] = React.useState(false);
  const [link, setLink] = React.useState("");
  const add = useG3Action(async (key: string, body: Record<string, unknown>) => (await api.post(`/tasks/${t.id}/evidence`, body, key)).data);
  const remove = useG3Action(async (key: string, eid: string) => (await api.post(`/tasks/${t.id}/evidence/${eid}/remove`, {}, key)).data);
  const uploader = useUploader({ context_type: "task", context_id: t.id, onDone: async (fileId) => { const r = await add.run({ kind: "file", file_id: fileId }); if (r) { toast.push({ tone: "success", title: "Đã thêm tệp minh chứng" }); onChanged(); } } });
  const inputRef = React.useRef<HTMLInputElement>(null);
  return (
    <Card title={`Tệp minh chứng (${t.evidence.length})`} icon={<Paperclip className="h-5 w-5" />}>
      <DropZone onFiles={(f) => uploader.add(f)} disabled={!t.permissions.can_add_evidence}>
        <div className="space-y-2">
          {t.evidence.map((e) => (
            <div key={e.id} className="space-y-1">
              {e.file ? <FileChip file={e.file} onRemove={e.can_remove ? async () => { if (await remove.run(e.id)) onChanged(); } : undefined} /> : e.file_id ? (
                <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted"><Lock className="h-4 w-4" aria-hidden />Tệp không còn quyền xem</p>
              ) : e.url ? (
                <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm"><Link2 className="h-4 w-4 shrink-0 text-muted" aria-hidden /><a href={e.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-primary underline">{e.url}</a>{e.can_remove ? <button type="button" className="text-xs text-muted hover:text-danger" onClick={async () => { if (await remove.run(e.id)) onChanged(); }}>Gỡ</button> : null}</div>
              ) : <p className="rounded-lg border border-border px-3 py-2 text-sm text-text">{e.note}</p>}
              <p className="text-xs text-muted">{e.added_by?.display_name} · {timeOf(e.created_at)} {dmy(e.created_at)}</p>
            </div>
          ))}
          {!t.evidence.length ? <p className="text-sm text-muted">Chưa có minh chứng. Kéo thả tệp vào đây hoặc bấm Thêm tệp.</p> : null}
        </div>
      </DropZone>
      <UploadQueue uploader={uploader} title="Đang tải minh chứng" />
      <input ref={inputRef} type="file" multiple className="sr-only" aria-label="Chọn tệp minh chứng" onChange={(e) => { if (e.target.files?.length) uploader.add(e.target.files); e.target.value = ""; }} />
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        <Button size="sm" icon={<Plus className="h-4 w-4" />} disabledReason={t.permissions.can_add_evidence ? null : "Bạn không tham gia việc này hoặc việc đã kết thúc"} onClick={() => inputRef.current?.click()}>Thêm tệp</Button>
        <Button size="sm" icon={<Link2 className="h-4 w-4" />} disabledReason={t.permissions.can_add_evidence ? null : "Bạn không tham gia việc này hoặc việc đã kết thúc"} onClick={() => setLinkOpen(true)}>Thêm liên kết</Button>
      </div>
      <Modal open={linkOpen} onClose={() => setLinkOpen(false)} title="Thêm liên kết minh chứng" size="sm" footer={<><Button onClick={() => setLinkOpen(false)}>Huỷ</Button><Button variant="primary" loading={add.pending} disabledReason={/^https?:\/\//i.test(link) ? null : "Liên kết phải bắt đầu bằng http:// hoặc https://"} onClick={async () => { const r = await add.run({ kind: "link", url: link.trim() }); if (r) { setLink(""); setLinkOpen(false); onChanged(); } }}>Thêm</Button></>}>
        <Field label="Liên kết" htmlFor="g3-ev-link"><Input id="g3-ev-link" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" /></Field>
      </Modal>
    </Card>
  );
}

function HistoryCard({ t }: { t: TaskDetailDto }) {
  const [filter, setFilter] = React.useState("all");
  const list = t.events.filter((e) => filter === "all" || e.category === filter);
  return (
    <Card title="Lịch sử hoạt động" icon={<History className="h-5 w-5" />} actions={<><label htmlFor="g3-ev-filter" className="sr-only">Lọc lịch sử</label><Select id="g3-ev-filter" className="h-9 w-auto" value={filter} onChange={(e) => setFilter(e.target.value)}>{EVENT_FILTERS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</Select></>}>
      {list.length ? (
        <ol className="space-y-3">
          {list.map((e) => (
            <li key={e.id} className="flex gap-2.5">
              <Avatar member={e.actor} size={28} />
              <div className="min-w-0">
                <p className="text-sm text-text">{e.text}</p>
                {e.reason ? <p className="text-sm text-muted">“{e.reason}”</p> : null}
                {e.action === "commented" && e.data?.excerpt ? <p className="text-sm text-muted">“{e.data.excerpt}”</p> : null}
                <p className="text-xs text-muted">{dmy(e.at)} {timeOf(e.at)}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : <p className="text-sm text-muted">Chưa có hoạt động thuộc loại này.</p>}
      {t.due_changes.length ? (
        <div className="mt-4 rounded-md bg-subtle p-3">
          <p className="mb-1 text-sm font-semibold text-navy">Lịch sử đổi hạn ({t.due_changes.length})</p>
          <ul className="space-y-1 text-xs text-text">
            {t.due_changes.map((d) => <li key={d.id}>{dmy(d.changed_at)}: {d.old_due_at ? `${dmy(d.old_due_at)} → ` : ""}{dmy(d.new_due_at)} bởi {d.changed_by?.display_name}. Lý do: {d.reason}</li>)}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

function SourceCard({ t }: { t: TaskDetailDto }) {
  if (!t.source) return null;
  return (
    <Card title="Tin nguồn" icon={<MessageSquare className="h-5 w-5" />}>
      {t.source.visible ? (
        <div className="space-y-1.5">
          <p className="text-xs text-muted">{t.source.sender?.display_name} · {timeOf(t.source.created_at)} {dmy(t.source.created_at)}{t.source.conversation_name ? ` · ${t.source.conversation_name}` : ""}</p>
          <blockquote className="whitespace-pre-wrap rounded-md border-l-4 border-primary bg-primary-soft px-3 py-2 text-sm text-text">{t.source.body}</blockquote>
          <Link href={t.source.link} className="text-sm font-semibold text-primary hover:underline">Mở trong hội thoại</Link>
        </div>
      ) : <p className="flex items-center gap-2 text-sm text-muted"><Lock className="h-4 w-4" aria-hidden />{t.source.label}</p>}
    </Card>
  );
}

function EditDialog({ t, open, onClose, onDone }: { t: TaskDetailDto; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [title, setTitle] = React.useState(t.title);
  const [desc, setDesc] = React.useState(t.description ?? "");
  const [priority, setPriority] = React.useState(t.priority);
  const [tags, setTags] = React.useState(t.tags.join(", "));
  const [est, setEst] = React.useState(t.estimate_hours === null ? "" : String(t.estimate_hours));
  const [reviewer, setReviewer] = React.useState<MemberLite[]>(t.reviewer ? [t.reviewer] : []);
  React.useEffect(() => {
    if (!open) return;
    setTitle(t.title); setDesc(t.description ?? ""); setPriority(t.priority); setTags(t.tags.join(", ")); setEst(t.estimate_hours === null ? "" : String(t.estimate_hours)); setReviewer(t.reviewer ? [t.reviewer] : []);
  }, [open, t]);
  const mgr = t.permissions.is_manager;
  const act = useG3Action(async (key: string) => {
    const body: Record<string, unknown> = { expected_version: t.version, description: desc.trim() || null, tags: tags.split(",").map((x) => x.trim()).filter(Boolean), estimate_hours: est === "" ? null : Number(est) };
    if (mgr) Object.assign(body, { title: title.trim(), priority, ...(t.requires_review && reviewer[0] && reviewer[0].id !== t.reviewer?.id ? { reviewer_member_id: reviewer[0].id } : {}) });
    return (await api.patch(`/tasks/${t.id}`, body, key)).data;
  });
  return (
    <Modal open={open} onClose={onClose} title="Sửa công việc" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={mgr && title.trim().length < 3 ? "Tên việc tối thiểu 3 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu thay đổi" }); onClose(); } onDone(); }}>Lưu</Button></>}>
      <div className="space-y-4">
        {mgr ? <Field label="Tên công việc" htmlFor="g3-ed-title" required><Input id="g3-ed-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field> : null}
        <Field label="Mô tả" htmlFor="g3-ed-desc"><Textarea id="g3-ed-desc" rows={5} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {mgr ? (
            <Field label="Độ ưu tiên" htmlFor="g3-ed-pri"><Select id="g3-ed-pri" value={priority} onChange={(e) => setPriority(e.target.value as TaskDetailDto["priority"])}><option value="low">Thấp</option><option value="medium">Trung bình</option><option value="high">Cao</option><option value="urgent">Khẩn cấp</option></Select></Field>
          ) : null}
          <Field label="Ước lượng (giờ)" htmlFor="g3-ed-est" hint="Để trống nếu chưa ước lượng"><Input id="g3-ed-est" type="number" min={0} step={0.5} value={est} onChange={(e) => setEst(e.target.value)} /></Field>
        </div>
        <Field label="Thẻ (phân tách bằng dấu phẩy)" htmlFor="g3-ed-tags"><Input id="g3-ed-tags" value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
        {mgr && t.requires_review ? <MemberPicker id="g3-ed-reviewer" label="Người nghiệm thu" value={reviewer} onChange={(v) => setReviewer(v.slice(-1))} exclude={t.assignee ? [t.assignee.id] : []} /> : null}
      </div>
    </Modal>
  );
}

function ReassignDialog({ t, open, onClose, onDone }: { t: TaskDetailDto; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [who, setWho] = React.useState<MemberLite[]>([]);
  React.useEffect(() => { if (open) setWho([]); }, [open]);
  const act = useG3Action(async (key: string) => (await api.patch(`/tasks/${t.id}`, { expected_version: t.version, assignee_member_id: who[0]?.id }, key)).data);
  return (
    <Modal open={open} onClose={onClose} title="Giao lại công việc" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={who.length ? null : "Chọn người thực hiện mới"} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã giao lại công việc" }); onClose(); } onDone(); }}>Giao việc</Button></>}>
      <MemberPicker id="g3-reassign" label="Người chịu trách nhiệm chính mới" value={who} onChange={(v) => setWho(v.slice(-1))} exclude={t.assignee ? [t.assignee.id] : []} />
      <p className="mt-2 text-xs text-muted">Người mới nhận thông báo giao việc. Người đã nghỉ việc hoặc bị khoá không giao được.</p>
    </Modal>
  );
}
