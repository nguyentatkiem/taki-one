"use client";
/**
 * Thành phần dùng chung của nhóm G3 (công việc, dự án, phê duyệt): kiểu dữ liệu, nhãn trạng thái/ưu tiên/hạn,
 * hộp thoại lệnh (lý do, báo bị chặn), cập nhật tiến độ, đổi hạn. Mọi thao tác gửi expected_version; lệch phiên bản → tải lại.
 */
import * as React from "react";
import { Flag, MoreHorizontal } from "lucide-react";
import { Button, Field, Input, Modal, Textarea, cn, useToast } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { MemberPicker, StatusPill, type MemberLite } from "./common";

export interface TaskCommandDto { key: string; label: string; requires_reason: boolean; requires_blocked: boolean }
export interface DueLabel { text: string; hint: string | null; tone: "danger" | "warning" | "muted" }
export interface TaskItemDto {
  id: string;
  code: string;
  title: string;
  status: string;
  status_label: string;
  status_tone: "neutral" | "info" | "success" | "warning" | "danger" | "pending";
  priority: "low" | "medium" | "high" | "urgent";
  priority_label: string;
  project: { id: string; name: string | null; code: string | null; color: string | null } | null;
  assignee: MemberLite | null;
  creator: MemberLite | null;
  reviewer: MemberLite | null;
  collaborators: MemberLite[];
  due_at: string | null;
  original_due_at: string | null;
  due_changed: boolean;
  due_label: DueLabel | null;
  progress: number;
  checklist_progress: { done: number; total: number; percent: number | null };
  requires_review: boolean;
  blocked_reason: string | null;
  blocked_eta: string | null;
  blocked_helper: MemberLite | null;
  decline_reason: string | null;
  estimate_hours: number | null;
  evidence_count: number;
  comment_count: number;
  tags: string[];
  bucket: string;
  is_mine: boolean;
  is_overdue: boolean;
  completed_at: string | null;
  updated_at: string | null;
  version: number;
  commands: TaskCommandDto[];
}

export function TaskStatus({ task }: { task: Pick<TaskItemDto, "status" | "status_label" | "status_tone"> }) {
  return <StatusPill status={task.status} label={task.status_label} tone={task.status_tone} />;
}

export function PriorityTag({ priority, label, compact }: { priority: string; label: string; compact?: boolean }) {
  const cls = priority === "urgent" || priority === "high" ? "text-danger" : priority === "medium" ? "text-warning" : "text-muted";
  return (
    <span className={cn("inline-flex items-center gap-1 text-sm font-semibold", cls)}>
      <Flag className="h-4 w-4" aria-hidden />
      {compact ? <span className="sr-only">Ưu tiên </span> : null}
      {label}
    </span>
  );
}

export function DueText({ label, className }: { label: DueLabel | null; className?: string }) {
  if (!label) return <span className={cn("text-sm text-muted", className)}>Chưa có hạn</span>;
  return (
    <span className={cn("text-sm", className)}>
      <span className={cn("font-medium", label.tone === "danger" ? "text-danger" : label.tone === "warning" ? "text-warning" : "text-text")}>{label.text}</span>
      {label.hint && !label.text.startsWith(label.hint) ? <span className={cn("block text-xs", label.tone === "danger" ? "text-danger" : "text-muted")}>({label.hint})</span> : null}
    </span>
  );
}

export function ProgressLine({ value, label }: { value: number; label?: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} aria-label={label ?? `Tiến độ ${value}%`}>
        <div className={cn("h-full rounded-full", value >= 100 ? "bg-success" : "bg-primary")} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </div>
      <span className="w-9 text-right text-xs font-semibold tabular-nums text-navy">{value}%</span>
    </div>
  );
}

/** Giá trị ô datetime-local → ISO theo múi giờ người dùng (mặc định giờ Việt Nam). */
export function localInputToIso(v: string, tz = "Asia/Ho_Chi_Minh"): string | null {
  if (!v) return null;
  if (tz === "Asia/Ho_Chi_Minh") return new Date(`${v}:00+07:00`).toISOString();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function isoToLocalInput(iso: string | null | undefined, tz = "Asia/Ho_Chi_Minh"): string {
  if (!iso) return "";
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
  const g = (k: string) => p.find((x) => x.type === k)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
}

export function isConflict(e: ApiError | null | undefined) {
  return Boolean(e && ["VERSION_CONFLICT", "CARD_STALE", "APPROVAL_STALE", "ALREADY_DECIDED"].includes(e.code));
}

/** useAction + giữ lỗi lần chạy gần nhất trong ref (state lỗi của useAction chỉ có ở lần render sau). */
export function useG3Action<A extends unknown[], R>(fn: (key: string, ...args: A) => Promise<R>) {
  const last = React.useRef<ApiError | null>(null);
  const act = useAction(async (key: string, ...args: A) => {
    last.current = null;
    try {
      return await fn(key, ...args);
    } catch (e) {
      last.current = e as ApiError;
      throw e;
    }
  });
  return { ...act, last };
}

/**
 * Lệnh trên việc (Nhận việc, Bắt đầu, Gửi nghiệm thu, Yêu cầu sửa…). Lệnh cần lý do hoặc thông tin bị chặn mở hộp thoại.
 * endpoint mặc định: /tasks/:id/commands/:cmd. Kéo thả Kanban truyền endpoint riêng qua `via`.
 */
export function useTaskCommand(onDone: (updated: unknown) => void) {
  const toast = useToast();
  const [pending, setPending] = React.useState<{ task: Pick<TaskItemDto, "id" | "version" | "title">; cmd: TaskCommandDto; via?: { endpoint: string; body: Record<string, unknown> } } | null>(null);
  const [reason, setReason] = React.useState("");
  const [helper, setHelper] = React.useState<MemberLite[]>([]);
  const [eta, setEta] = React.useState("");
  const action = useG3Action(async (key: string, task: Pick<TaskItemDto, "id" | "version">, cmd: TaskCommandDto, extra: Record<string, unknown>, via?: { endpoint: string; body: Record<string, unknown> }) => {
    const body = { ...(via?.body ?? {}), expected_version: task.version, ...extra };
    return (await api.post(via?.endpoint ?? `/tasks/${task.id}/commands/${cmd.key}`, body, key)).data;
  });
  const exec = async (task: Pick<TaskItemDto, "id" | "version" | "title">, cmd: TaskCommandDto, extra: Record<string, unknown> = {}, via?: { endpoint: string; body: Record<string, unknown> }) => {
    const r = await action.run(task, cmd, extra, via);
    if (r) {
      toast.push({ tone: "success", title: `${cmd.label}: đã cập nhật`, detail: task.title });
      setPending(null);
      onDone(r);
      return true;
    }
    if (isConflict(action.last.current)) onDone(null);
    return false;
  };
  const run = (task: Pick<TaskItemDto, "id" | "version" | "title">, cmd: TaskCommandDto, via?: { endpoint: string; body: Record<string, unknown> }) => {
    if (cmd.requires_reason || cmd.requires_blocked) {
      setReason("");
      setHelper([]);
      setEta("");
      setPending({ task, cmd, via });
      return;
    }
    void exec(task, cmd, {}, via);
  };
  const blocked = pending?.cmd.requires_blocked;
  const why = blocked ? (reason.trim().length < 5 ? "Nêu nguyên nhân (ít nhất 5 ký tự)" : !helper.length ? "Chọn người cần hỗ trợ" : !eta ? "Chọn ngày dự kiến gỡ chặn" : null) : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null;
  const dialog = (
    <Modal
      open={Boolean(pending)}
      onClose={() => setPending(null)}
      title={pending ? `${pending.cmd.label}: ${pending.task.title}` : ""}
      size="sm"
      footer={
        <>
          <Button onClick={() => setPending(null)}>Huỷ</Button>
          <Button variant={pending?.cmd.key === "decline" || pending?.cmd.key === "cancel" ? "danger" : "primary"} disabledReason={why} loading={action.pending} onClick={() => pending && exec(pending.task, pending.cmd, blocked ? { blocked: { reason: reason.trim(), helper_member_id: helper[0]?.id, eta } } : { reason: reason.trim() }, pending.via)}>
            Xác nhận
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={blocked ? "Nguyên nhân bị chặn" : "Lý do"} htmlFor="g3-cmd-reason" required>
          <Textarea id="g3-cmd-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {blocked ? (
          <>
            <MemberPicker id="g3-cmd-helper" label="Người cần hỗ trợ" value={helper} onChange={setHelper} />
            <Field label="Ngày dự kiến gỡ chặn" htmlFor="g3-cmd-eta" required>
              <Input id="g3-cmd-eta" type="date" value={eta} onChange={(e) => setEta(e.target.value)} />
            </Field>
          </>
        ) : null}
        {pending?.cmd.key === "decline" ? <p className="text-xs text-muted">Người giao việc sẽ nhận thông báo kèm lý do để điều chỉnh.</p> : null}
      </div>
    </Modal>
  );
  return { run, dialog, pending: action.pending };
}

/** Hộp thoại "Cập nhật" tiến độ + ghi chú (M17, M19, M36). */
export function ProgressDialog({ task, open, onClose, onDone }: { task: Pick<TaskItemDto, "id" | "title" | "progress" | "version"> | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [value, setValue] = React.useState(0);
  const [note, setNote] = React.useState("");
  React.useEffect(() => {
    if (open && task) {
      setValue(task.progress);
      setNote("");
    }
  }, [open, task]);
  const act = useG3Action(async (key: string) => (await api.post(`/tasks/${task!.id}/progress`, { progress: value, note: note.trim() || null, expected_version: task!.version }, key)).data);
  const submit = async () => {
    const r = await act.run();
    if (r) {
      toast.push({ tone: "success", title: `Đã cập nhật tiến độ ${value}%` });
      onClose();
      onDone();
    } else if (isConflict(act.last.current)) onDone();
  };
  return (
    <Modal open={open} onClose={onClose} title={task ? `Cập nhật tiến độ: ${task.title}` : ""} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={task && value === task.progress && !note.trim() ? "Chưa có thay đổi" : null} onClick={submit}>Lưu cập nhật</Button></>}>
      <div className="space-y-4">
        <Field label={`Tiến độ: ${value}%`} htmlFor="g3-progress">
          <input id="g3-progress" type="range" min={0} max={100} step={5} value={value} onChange={(e) => setValue(Number(e.target.value))} className="w-full accent-[var(--color-primary)]" />
        </Field>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Chọn nhanh tiến độ">
          {[25, 50, 75, 100].map((v) => (
            <button key={v} type="button" onClick={() => setValue(v)} className={cn("min-h-[36px] rounded-md border px-3 text-sm font-semibold", value === v ? "border-primary bg-primary-soft text-primary" : "border-border text-navy hover:bg-subtle")}>{v}%</button>
          ))}
        </div>
        <Field label="Ghi chú cho người giao" htmlFor="g3-progress-note" hint="Không bắt buộc. Tiến độ 100% chưa phải hoàn thành: gửi nghiệm thu khi xong.">
          <Textarea id="g3-progress-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/** Đổi hạn: bắt buộc lý do, hệ thống giữ hạn gốc (AC06). */
export function DueDialog({ task, open, onClose, onDone }: { task: Pick<TaskItemDto, "id" | "title" | "due_at" | "original_due_at" | "version"> | null; open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { me } = useSession();
  const tz = me?.timezone ?? "Asia/Ho_Chi_Minh";
  const [due, setDue] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (open && task) {
      setDue(isoToLocalInput(task.due_at, tz));
      setReason("");
    }
  }, [open, task, tz]);
  const act = useG3Action(async (key: string) => (await api.post(`/tasks/${task!.id}/due`, { due_at: localInputToIso(due, tz), reason: reason.trim(), expected_version: task!.version }, key)).data);
  const why = !due ? "Chọn hạn mới" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null;
  return (
    <Modal open={open} onClose={onClose} title="Đổi hạn hoàn thành" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã đổi hạn, hạn gốc được giữ nguyên" }); onClose(); onDone(); } else if (isConflict(act.last.current)) onDone(); }}>Đổi hạn</Button></>}>
      <div className="space-y-4">
        {task?.original_due_at ? <p className="text-sm text-muted">Hạn gốc được giữ để báo cáo đúng hạn: <span className="font-semibold text-navy">{new Intl.DateTimeFormat("vi-VN", { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(new Date(task.original_due_at))}</span></p> : null}
        <Field label="Hạn mới" htmlFor="g3-due-new" required>
          <Input id="g3-due-new" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
        <Field label="Lý do đổi hạn" htmlFor="g3-due-reason" required>
          <Textarea id="g3-due-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/** Menu "…" của một việc: các lệnh khả dụng theo người xem (server vẫn kiểm tra lại). */
export function TaskMenu({ task, onCommand, extra }: { task: TaskItemDto; onCommand: (c: TaskCommandDto) => void; extra?: { key: string; label: string; onSelect: () => void }[] }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const items = [...(extra ?? []), ...task.commands.map((c) => ({ key: c.key, label: c.label, onSelect: () => onCommand(c) }))];
  return (
    <div className="relative" ref={ref}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`Thao tác khác cho ${task.title}`} onClick={() => setOpen((x) => !x)} className="grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-subtle hover:text-navy">
        <MoreHorizontal className="h-5 w-5" />
      </button>
      {open ? (
        <ul role="menu" className="absolute right-0 top-full z-30 mt-1 w-52 rounded-lg border border-border bg-surface py-1 shadow-lg" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
          {items.length ? items.map((i) => (
            <li key={i.key} role="none">
              <button role="menuitem" type="button" className="w-full px-3 py-2 text-left text-sm text-navy hover:bg-subtle focus:bg-subtle" onClick={() => { setOpen(false); i.onSelect(); }}>{i.label}</button>
            </li>
          )) : <li className="px-3 py-2 text-sm text-muted">Không có thao tác khả dụng</li>}
        </ul>
      ) : null}
    </div>
  );
}
