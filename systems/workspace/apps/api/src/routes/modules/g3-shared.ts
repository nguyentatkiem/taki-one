/**
 * Tiện ích dùng chung của nhóm G3 (công việc, dự án, phê duyệt): nạp việc theo quyền, dựng view, nhãn hạn theo múi giờ
 * người xem, phân loại lỗi lệnh, thực thi lệnh chuyển trạng thái (dùng chung cho nút lệnh, thẻ chat và kéo thả Kanban).
 * Đọc bằng ctx.q TRƯỚC transaction; trong ctx.tx chỉ dùng q (PGlite một kết nối).
 */
import type { Queryable } from "@taki/db";
import { DomainError, PRIORITY_LABELS, STATE_LABELS } from "@taki/contracts";
import {
  TASK_COMMAND_TARGET, TASK_STATUS_LABELS, availableTaskCommands, canTransition, checklistProgress, effectiveReviewer, localParts, newId, taskCommandDenied,
  type TaskActor, type TaskActorView, type TaskCommand, type TaskStatus
} from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, dateStr } from "../../http";
import { assertVersion, lite, membersLite, type MemberLite } from "../../lib/common";
import { readableProjectIds } from "../../lib/access";
import { emitCardUpdated } from "../../lib/messages";
import { notify } from "../../lib/notify";

export interface TaskRow {
  id: string;
  code: string;
  project_id: string | null;
  parent_id: string | null;
  title: string;
  description: string | null;
  assignee_member_id: string | null;
  collaborator_ids: string[];
  reviewer_member_id: string | null;
  created_by: string;
  priority: "low" | "medium" | "high" | "urgent";
  status: TaskStatus;
  requires_review: boolean;
  original_due_at: Date | string | null;
  due_at: Date | string | null;
  estimate_hours: string | number | null;
  depends_on: string[];
  acceptance_criteria: { id: string; text: string; met: boolean }[];
  checklist: { id: string; text: string; done: boolean }[];
  tags: string[];
  progress: number;
  blocked_reason: string | null;
  blocked_helper_member_id: string | null;
  blocked_eta: Date | string | null;
  decline_reason: string | null;
  source_message_id: string | null;
  source_conversation_id: string | null;
  kanban_rank: string | number;
  accepted_at: Date | string | null;
  started_at: Date | string | null;
  review_submitted_at: Date | string | null;
  completed_at: Date | string | null;
  cancelled_at: Date | string | null;
  reopened_count: number;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
  // từ projects
  project_name: string | null;
  project_code: string | null;
  project_color: string | null;
  allow_direct_complete: boolean | null;
  evidence_count?: number;
  comment_count?: number;
}

export const TASK_SELECT = `SELECT t.*, p.name AS project_name, p.code AS project_code, p.color AS project_color, p.allow_direct_complete,
  (SELECT count(*)::int FROM task_evidence e WHERE e.task_id = t.id AND e.removed_at IS NULL) AS evidence_count,
  (SELECT count(*)::int FROM task_comments c WHERE c.task_id = t.id) AS comment_count
  FROM tasks t LEFT JOIN projects p ON p.id = t.project_id`;

export const COMMAND_LABELS: Record<TaskCommand, string> = {
  assign: "Giao việc",
  accept: "Nhận việc",
  decline: "Từ chối nhận",
  start: "Bắt đầu",
  block: "Báo bị chặn",
  unblock: "Gỡ chặn",
  submit_review: "Gửi nghiệm thu",
  approve: "Nghiệm thu đạt",
  request_changes: "Yêu cầu sửa",
  complete: "Hoàn thành",
  reopen: "Mở lại",
  cancel: "Huỷ việc"
};
export const REASON_REQUIRED = new Set<TaskCommand>(["decline", "request_changes", "cancel", "reopen"]);
export const TASK_COMMANDS = Object.keys(TASK_COMMAND_TARGET) as TaskCommand[];

export const STATUS_TONE: Record<TaskStatus, "neutral" | "info" | "success" | "warning" | "danger" | "pending"> = {
  draft: "neutral", assigned: "pending", declined: "danger", accepted: "info", in_progress: "info", blocked: "danger", review: "warning", done: "success", cancelled: "neutral"
};

export const APPROVAL_KIND_LABELS: Record<string, string> = { plan: "Kế hoạch", purchase: "Mua sắm", event: "Sự kiện", training: "Đào tạo", budget: "Ngân sách", content: "Nội dung", leave: "Nghỉ phép", other: "Khác" };
export const APPROVAL_STATE_TONE: Record<string, "neutral" | "info" | "success" | "warning" | "danger" | "pending"> = {
  pending: "warning", changes_requested: "warning", approved: "success", rejected: "danger", withdrawn: "neutral", superseded: "neutral"
};
export function approvalStateLabel(s: string): string {
  return s === "pending" ? "Chờ duyệt" : STATE_LABELS[s] ?? s;
}

// ---------------------------------------------------------------- Thời gian theo múi giờ người xem

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

export function fmtLocal(v: unknown, tz: string, withTime = true): string | null {
  const s = iso(v);
  if (!s) return null;
  const p = localParts(s, tz);
  const [y, m, d] = p.date.split("-");
  return withTime ? `${d}/${m}/${y} ${pad2(p.hour)}:${pad2(p.minute)}` : `${d}/${m}/${y}`;
}

function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

/** Nhãn hạn: "Hôm nay 11:00", "Ngày mai 17:00", "Quá hạn 2 ngày", "26/11/2026 17:00". */
export function dueLabel(due: unknown, nowIso: string, tz: string, status?: TaskStatus): { text: string; hint: string | null; tone: "danger" | "warning" | "muted" } | null {
  const s = iso(due);
  if (!s) return null;
  const a = localParts(s, tz);
  const n = localParts(nowIso, tz);
  const hhmm = `${pad2(a.hour)}:${pad2(a.minute)}`;
  const diff = dayDiff(a.date, n.date);
  const finished = status === "done" || status === "cancelled";
  const full = fmtLocal(s, tz)!;
  if (finished) return { text: full, hint: null, tone: "muted" };
  if (Date.parse(s) < Date.parse(nowIso)) {
    if (diff === 0) return { text: `Hôm nay ${hhmm}`, hint: "Quá giờ hôm nay", tone: "danger" };
    return { text: full, hint: `Quá hạn ${-diff} ngày`, tone: "danger" };
  }
  if (diff === 0) return { text: `Hôm nay ${hhmm}`, hint: "Hôm nay", tone: "danger" };
  if (diff === 1) return { text: `Ngày mai ${hhmm}`, hint: "Ngày mai", tone: "warning" };
  return { text: full, hint: `Còn ${diff} ngày`, tone: "muted" };
}

export type Bucket = "today" | "upcoming" | "overdue" | "review" | "declined" | "nodue" | "draft" | "done" | "cancelled";
export const BUCKET_LABELS: Record<Bucket, string> = {
  today: "Hôm nay", upcoming: "Sắp tới", overdue: "Quá hạn", review: "Chờ nghiệm thu", declined: "Từ chối nhận", nodue: "Không có hạn", draft: "Nháp", done: "Hoàn thành", cancelled: "Đã huỷ"
};
export const BUCKET_ORDER: Bucket[] = ["today", "upcoming", "overdue", "review", "declined", "nodue", "draft", "done", "cancelled"];

export function bucketOf(t: Pick<TaskRow, "status" | "due_at">, nowIso: string, tz: string): Bucket {
  if (t.status === "done") return "done";
  if (t.status === "cancelled") return "cancelled";
  if (t.status === "review") return "review";
  if (t.status === "draft") return "draft";
  if (t.status === "declined") return "declined";
  const due = iso(t.due_at);
  if (!due) return "nodue";
  if (Date.parse(due) < Date.parse(nowIso)) return "overdue";
  return localParts(due, tz).date === localParts(nowIso, tz).date ? "today" : "upcoming";
}

// ---------------------------------------------------------------- Quyền

/** Dự án mà người xem là quản lý (vai trò manager hoặc chủ dự án). */
export async function managedProjectIds(ctx: Ctx): Promise<Set<string>> {
  const rows = await ctx.q<{ id: string }>("SELECT project_id AS id FROM project_members WHERE member_id = $1 AND role = 'manager' UNION SELECT id FROM projects WHERE owner_member_id = $1", [ctx.member.id]);
  return new Set(rows.map((r) => r.id));
}

export function actorOf(ctx: Ctx, t: TaskRow, managed: Set<string>): { view: TaskActorView; actor: TaskActor; isManager: boolean } {
  const isProjectManager = Boolean(t.project_id && managed.has(t.project_id));
  return {
    view: {
      status: t.status,
      assignee_id: t.assignee_member_id,
      reviewer_id: t.reviewer_member_id,
      created_by: t.created_by,
      requires_review: t.requires_review,
      allow_direct_complete: t.allow_direct_complete ?? true,
      collaborator_ids: t.collaborator_ids ?? []
    },
    actor: { member_id: ctx.member.id, is_project_manager: isProjectManager },
    isManager: isProjectManager || t.created_by === ctx.member.id
  };
}

/** Việc đọc được trong tập dự án đọc được (đã nạp sẵn): tránh truy vấn lặp khi dựng danh sách/thẻ. */
export function taskReadableIn(ctx: Ctx, t: Pick<TaskRow, "assignee_member_id" | "reviewer_member_id" | "created_by" | "collaborator_ids" | "project_id" | "status">, readableProjects: Set<string>): boolean {
  const me = ctx.member.id;
  if (t.status === "draft" && t.created_by !== me) return false;
  if (t.assignee_member_id === me || t.reviewer_member_id === me || t.created_by === me || (t.collaborator_ids ?? []).includes(me)) return true;
  if (ctx.isGuest || !t.project_id) return false;
  return readableProjects.has(t.project_id);
}

export async function readableProjectSet(ctx: Ctx): Promise<Set<string>> {
  return new Set((await readableProjectIds(ctx)).map((p) => p.id));
}

/** Nạp một việc theo quyền đọc; ngoài quyền → NOT_FOUND (không lộ tồn tại). Nháp chỉ người tạo thấy. */
export async function loadTask(ctx: Ctx, id: string): Promise<TaskRow> {
  const t = (await ctx.q<TaskRow>(`${TASK_SELECT} WHERE t.id = $1`, [id]))[0];
  if (!t) throw new DomainError("NOT_FOUND");
  if (!taskReadableIn(ctx, t, await readableProjectSet(ctx))) throw new DomainError("NOT_FOUND");
  return t;
}

/** Thành viên còn hoạt động trong doanh nghiệp (giao việc mới cho người nghỉ/khoá → MEMBER_INACTIVE). */
export async function assertActiveMembers(ctx: Ctx, ids: (string | null | undefined)[], field: string) {
  const uniq = [...new Set(ids.filter(Boolean) as string[])];
  if (!uniq.length) return;
  const rows = await ctx.q<{ id: string; status: string; kind: string; guest_expires_at: Date | null; ms_status: string | null }>(
    "SELECT m.id, m.status, m.kind, m.guest_expires_at, (SELECT ms.status FROM memberships ms WHERE ms.member_id = m.id LIMIT 1) AS ms_status FROM members m WHERE m.id = ANY($1)",
    [uniq]
  );
  for (const id of uniq) {
    const m = rows.find((r) => r.id === id);
    if (!m) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy thành viên", { fieldErrors: { [field]: "Không tìm thấy thành viên trong doanh nghiệp" } });
    const expired = m.kind === "guest" && m.guest_expires_at && new Date(m.guest_expires_at).getTime() <= ctx.now().getTime();
    if (m.status !== "active" || (m.ms_status && m.ms_status !== "active") || expired) {
      throw new DomainError("MEMBER_INACTIVE", "Thành viên đã nghỉ việc hoặc bị khoá; không giao việc mới", { fieldErrors: { [field]: "Thành viên không còn hoạt động" }, context: { member_id: id } });
    }
  }
}

/** Mã lỗi cho lệnh bị từ chối: tự nghiệm thu → SEGREGATION_VIOLATION; sai luồng trạng thái → CONFLICT; không đúng vai trò → SCOPE_DENIED. */
export function commandError(t: TaskRow, cmd: TaskCommand, me: string, message: string): DomainError {
  if ((cmd === "approve" || cmd === "request_changes") && t.assignee_member_id === me && t.status === "review") return new DomainError("SEGREGATION_VIOLATION", "Người làm không tự nghiệm thu việc của mình");
  if (cmd !== "reopen" && !canTransition("task", t.status, TASK_COMMAND_TARGET[cmd])) return new DomainError("CONFLICT", message, { context: { from: t.status, command: cmd } });
  if (/^(Chỉ|Bạn không)/.test(message)) return new DomainError("SCOPE_DENIED", message, { context: { command: cmd } });
  return new DomainError("CONFLICT", message, { context: { from: t.status, command: cmd } });
}

// ---------------------------------------------------------------- View

export function taskPeopleIds(rows: TaskRow[]): string[] {
  return rows.flatMap((t) => [t.assignee_member_id, t.created_by, effectiveReviewer({ reviewer_id: t.reviewer_member_id, created_by: t.created_by }), t.blocked_helper_member_id, ...(t.collaborator_ids ?? [])]).filter(Boolean) as string[];
}

export function commandsFor(ctx: Ctx, t: TaskRow, managed: Set<string>): { key: TaskCommand; label: string; requires_reason: boolean; requires_blocked: boolean }[] {
  const { view, actor } = actorOf(ctx, t, managed);
  return availableTaskCommands(view, actor).map((c) => ({ key: c, label: COMMAND_LABELS[c], requires_reason: REASON_REQUIRED.has(c), requires_blocked: c === "block" }));
}

export function taskItem(ctx: Ctx, t: TaskRow, people: Map<string, MemberLite>, managed: Set<string>) {
  const tz = ctx.member.timezone || ctx.tenant.timezone;
  const now = ctx.nowIso();
  const reviewer = effectiveReviewer({ reviewer_id: t.reviewer_member_id, created_by: t.created_by });
  const ck = checklistProgress(t.checklist ?? []);
  const due = iso(t.due_at);
  const orig = iso(t.original_due_at);
  const bucket = bucketOf(t, now, tz);
  return {
    id: t.id,
    code: t.code,
    title: t.title,
    status: t.status,
    status_label: TASK_STATUS_LABELS[t.status],
    status_tone: STATUS_TONE[t.status],
    priority: t.priority,
    priority_label: PRIORITY_LABELS[t.priority] ?? t.priority,
    project: t.project_id ? { id: t.project_id, name: t.project_name, code: t.project_code, color: t.project_color } : null,
    assignee: lite(people, t.assignee_member_id),
    creator: lite(people, t.created_by),
    reviewer: lite(people, reviewer),
    collaborators: (t.collaborator_ids ?? []).map((id) => lite(people, id)).filter(Boolean),
    due_at: due,
    original_due_at: orig,
    due_changed: Boolean(due && orig && due !== orig),
    due_label: dueLabel(t.due_at, now, tz, t.status),
    progress: t.status === "done" ? 100 : Number(t.progress ?? 0),
    checklist_progress: ck,
    requires_review: t.requires_review,
    blocked_reason: t.blocked_reason,
    blocked_eta: dateStr(t.blocked_eta),
    blocked_helper: lite(people, t.blocked_helper_member_id),
    decline_reason: t.decline_reason,
    estimate_hours: t.estimate_hours === null || t.estimate_hours === undefined ? null : Number(t.estimate_hours),
    evidence_count: Number(t.evidence_count ?? 0),
    comment_count: Number(t.comment_count ?? 0),
    tags: t.tags ?? [],
    bucket,
    is_mine: t.assignee_member_id === ctx.member.id,
    is_overdue: bucket === "overdue",
    completed_at: iso(t.completed_at),
    updated_at: iso(t.updated_at),
    version: Number(t.version),
    commands: commandsFor(ctx, t, managed)
  };
}

export type TaskItem = ReturnType<typeof taskItem>;

// ---------------------------------------------------------------- Ghi

export async function insertTaskEvent(ctx: Ctx, q: Queryable, e: { task_id: string; action: string; from_status?: string | null; to_status?: string | null; reason?: string | null; data?: unknown }) {
  await q.query("INSERT INTO task_events (id, tenant_id, task_id, actor_member_id, action, from_status, to_status, reason, data, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [
    newId("tev"), ctx.tenant.id, e.task_id, ctx.member.id, e.action, e.from_status ?? null, e.to_status ?? null, e.reason ?? null, e.data === undefined || e.data === null ? null : JSON.stringify(e.data), ctx.nowIso()
  ]);
}

/**
 * UPDATE có kiểm tra phiên bản: SET cột (jsonb tự stringify), version + 1, updated_at. 0 dòng → VERSION_CONFLICT.
 * Trả version mới.
 */
export async function updateTaskVersioned(ctx: Ctx, q: Queryable, id: string, expected: number, set: Record<string, unknown>, jsonCols: string[] = []): Promise<number> {
  const cols = Object.keys(set);
  const params: unknown[] = [id, expected, ctx.nowIso()];
  const parts = cols.map((c) => {
    const v = set[c];
    params.push(jsonCols.includes(c) && v !== null ? JSON.stringify(v) : v);
    return `${c} = $${params.length}`;
  });
  const r = await q.query<{ version: number }>(`UPDATE tasks SET ${[...parts, "version = version + 1", "updated_at = $3"].join(", ")} WHERE id = $1 AND version = $2 RETURNING version`, params);
  if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Công việc vừa được người khác cập nhật. Tải lại để xem trạng thái mới nhất.");
  return Number(r.rows[0].version);
}

/** Người liên quan nhận realtime task.updated (người làm, người giao, người duyệt, cộng tác, thành viên dự án). */
export async function taskAudience(ctx: Ctx, t: Pick<TaskRow, "assignee_member_id" | "created_by" | "reviewer_member_id" | "collaborator_ids" | "project_id">): Promise<string[]> {
  const ids = new Set<string>([t.assignee_member_id, t.created_by, t.reviewer_member_id, ...(t.collaborator_ids ?? [])].filter(Boolean) as string[]);
  if (t.project_id) for (const r of await ctx.q<{ member_id: string }>("SELECT member_id FROM project_members WHERE project_id = $1", [t.project_id])) ids.add(r.member_id);
  return [...ids];
}

export async function afterTaskChange(ctx: Ctx, t: Pick<TaskRow, "id" | "assignee_member_id" | "created_by" | "reviewer_member_id" | "collaborator_ids" | "project_id">, version: number, audience?: string[]) {
  const to = audience ?? (await taskAudience(ctx, t));
  ctx.emit({ to, type: "task.updated", data: { id: t.id, version, project_id: t.project_id } });
  await emitCardUpdated(ctx, "task", t.id, version);
}

export interface CommandBody {
  expected_version: number;
  reason?: string | null;
  blocked?: { reason: string; helper_member_id: string; eta: string } | null;
  assignee_member_id?: string | null;
}

/**
 * Thực thi lệnh chuyển trạng thái việc (nút trên trang, thẻ chat, kéo thả Kanban dùng chung).
 * Kiểm tra: quyền đọc → luật lệnh (domain/tasks.ts) → phiên bản → dữ liệu bắt buộc (lý do, thông tin bị chặn) → UPDATE có phiên bản.
 */
export async function runTaskCommand(ctx: Ctx, taskId: string, cmd: TaskCommand, body: CommandBody) {
  const t = await loadTask(ctx, taskId);
  const managed = await managedProjectIds(ctx);
  const { view, actor } = actorOf(ctx, t, managed);
  // Giao lại cho người khác trước khi kiểm tra luật (lệnh assign cần người làm)
  let newAssignee = t.assignee_member_id;
  if (cmd === "assign" && body.assignee_member_id) {
    newAssignee = body.assignee_member_id;
    view.assignee_id = newAssignee;
  }
  const denied = taskCommandDenied(view, cmd, actor);
  if (denied) throw commandError(t, cmd, ctx.member.id, denied);
  assertVersion(t.version, body.expected_version, "Công việc");
  const reason = body.reason?.trim() || null;
  if (REASON_REQUIRED.has(cmd) && (!reason || reason.length < 5)) throw new DomainError("VALIDATION_FAILED", `${COMMAND_LABELS[cmd]} cần ghi lý do (tối thiểu 5 ký tự)`, { fieldErrors: { reason: "Bắt buộc, tối thiểu 5 ký tự" } });
  if (cmd === "block") {
    const b = body.blocked;
    if (!b || !b.reason?.trim() || b.reason.trim().length < 5) throw new DomainError("VALIDATION_FAILED", "Báo bị chặn cần nêu nguyên nhân (tối thiểu 5 ký tự)", { fieldErrors: { "blocked.reason": "Bắt buộc" } });
    if (!b.helper_member_id) throw new DomainError("VALIDATION_FAILED", "Chọn người cần hỗ trợ để gỡ chặn", { fieldErrors: { "blocked.helper_member_id": "Bắt buộc" } });
    if (!b.eta || !/^\d{4}-\d{2}-\d{2}$/.test(b.eta)) throw new DomainError("VALIDATION_FAILED", "Nhập ngày dự kiến gỡ chặn", { fieldErrors: { "blocked.eta": "Bắt buộc (YYYY-MM-DD)" } });
    if (b.eta < ctx.today()) throw new DomainError("VALIDATION_FAILED", "Ngày dự kiến gỡ chặn không được ở quá khứ", { fieldErrors: { "blocked.eta": "Từ hôm nay trở đi" } });
    await assertActiveMembers(ctx, [b.helper_member_id], "blocked.helper_member_id");
  }
  if (cmd === "assign") {
    // Giao việc (từ nháp hoặc sau khi bị từ chối): đủ trường bắt buộc khi giao, người làm còn hoạt động, không tự nghiệm thu
    const fe: Record<string, string> = {};
    if (!t.due_at) fe.due_at = "Chọn hạn hoàn thành trước khi giao";
    if (!(t.acceptance_criteria ?? []).length) fe.acceptance_criteria = "Nhập ít nhất một tiêu chí nghiệm thu trước khi giao";
    if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Thiếu trường bắt buộc khi giao việc", { fieldErrors: fe });
    await assertActiveMembers(ctx, [newAssignee], "assignee_member_id");
    if (t.requires_review && effectiveReviewer({ reviewer_id: t.reviewer_member_id, created_by: t.created_by }) === newAssignee) throw new DomainError("SEGREGATION_VIOLATION", "Người làm không tự nghiệm thu: chọn người nghiệm thu khác người thực hiện");
  }

  const now = ctx.nowIso();
  const to = TASK_COMMAND_TARGET[cmd];
  const set: Record<string, unknown> = { status: to };
  const json: string[] = [];
  switch (cmd) {
    case "assign":
      set.assignee_member_id = newAssignee;
      set.decline_reason = null;
      break;
    case "accept":
      set.accepted_at = now;
      break;
    case "decline":
      set.decline_reason = reason;
      break;
    case "start":
      set.started_at = now;
      if (!t.accepted_at) set.accepted_at = now;
      break;
    case "block":
      set.blocked_reason = body.blocked!.reason.trim();
      set.blocked_helper_member_id = body.blocked!.helper_member_id;
      set.blocked_eta = body.blocked!.eta;
      break;
    case "unblock":
      set.blocked_reason = null;
      set.blocked_helper_member_id = null;
      set.blocked_eta = null;
      break;
    case "submit_review":
      set.review_submitted_at = now;
      break;
    case "approve":
      set.completed_at = now;
      set.progress = 100;
      set.acceptance_criteria = (t.acceptance_criteria ?? []).map((c) => ({ ...c, met: true }));
      json.push("acceptance_criteria");
      break;
    case "request_changes":
      set.review_submitted_at = null;
      break;
    case "complete":
      set.completed_at = now;
      set.progress = 100;
      break;
    case "reopen":
      set.completed_at = null;
      set.reopened_count = Number(t.reopened_count ?? 0) + 1;
      break;
    case "cancel":
      set.cancelled_at = now;
      break;
  }
  const reviewer = effectiveReviewer({ reviewer_id: t.reviewer_member_id, created_by: t.created_by });
  const audience = await taskAudience(ctx, { ...t, assignee_member_id: newAssignee });
  const actionName: Record<TaskCommand, string> = {
    assign: "assigned", accept: "accepted", decline: "declined", start: "started", block: "blocked", unblock: "unblocked", submit_review: "review_requested", approve: "approved",
    request_changes: "changes_requested", complete: "completed", reopen: "reopened", cancel: "cancelled"
  };
  const me = ctx.member.display_name;
  const link = `/tasks/${t.id}`;
  const version = await ctx.tx(async (q) => {
    const v = await updateTaskVersioned(ctx, q, t.id, t.version, set, json);
    await insertTaskEvent(ctx, q, { task_id: t.id, action: actionName[cmd], from_status: t.status, to_status: to, reason: cmd === "block" ? set.blocked_reason as string : reason, data: cmd === "block" ? { helper_member_id: set.blocked_helper_member_id, eta: set.blocked_eta } : cmd === "assign" ? { assignee_member_id: newAssignee } : null });
    await ctx.audit(q, { action: `task.${cmd}`, object_type: "task", object_id: t.id, summary: `${COMMAND_LABELS[cmd]}: ${t.code} ${t.title}`, reason, before: { status: t.status, version: t.version }, after: { status: to, version: v } });
    const n = (member_ids: (string | null)[], kind: string, title: string, body?: string | null, priority: "normal" | "high" = "normal") =>
      notify(q, { tenant_id: ctx.tenant.id, member_ids: member_ids.filter(Boolean) as string[], category: "task", kind, title, body: body ?? null, link, object_type: "task", object_id: t.id, actor_member_id: ctx.member.id, priority, dedupe_key: `${kind}:${t.id}:v${v}`, at: now });
    switch (cmd) {
      case "assign":
        await ctx.outbox(q, { aggregate_type: "task", aggregate_id: t.id, aggregate_version: v, type: "task.assigned", payload: { task_id: t.id, assignee_member_id: newAssignee, project_id: t.project_id } });
        await n([newAssignee], "task.assigned", `${me} giao việc cho bạn: ${t.title}`);
        break;
      case "accept":
        await n([t.created_by], "task.accepted", `${me} đã nhận việc: ${t.title}`);
        break;
      case "decline":
        await n([t.created_by], "task.declined", `${me} từ chối nhận việc: ${t.title}`, reason, "high");
        break;
      case "block":
        await n([t.created_by, set.blocked_helper_member_id as string], "task.blocked", `Việc bị chặn: ${t.title}`, set.blocked_reason as string, "high");
        break;
      case "unblock":
        await n([t.created_by, t.assignee_member_id], "task.unblocked", `Đã gỡ chặn: ${t.title}`);
        break;
      case "submit_review":
        await ctx.outbox(q, { aggregate_type: "task", aggregate_id: t.id, aggregate_version: v, type: "task.review_requested", payload: { task_id: t.id, reviewer_member_id: reviewer, project_id: t.project_id } });
        await n([reviewer], "task.review_requested", `${me} gửi nghiệm thu: ${t.title}`, null, "high");
        break;
      case "approve":
      case "complete":
        await ctx.outbox(q, { aggregate_type: "task", aggregate_id: t.id, aggregate_version: v, type: "task.completed", payload: { task_id: t.id, assignee_member_id: t.assignee_member_id, project_id: t.project_id, completed_at: now, original_due_at: iso(t.original_due_at), due_at: iso(t.due_at), via: cmd } });
        await n(cmd === "approve" ? [t.assignee_member_id] : [t.created_by], cmd === "approve" ? "task.approved" : "task.completed", cmd === "approve" ? `${me} đã nghiệm thu: ${t.title}` : `${me} đã hoàn thành: ${t.title}`);
        break;
      case "request_changes":
        await n([t.assignee_member_id], "task.changes_requested", `${me} yêu cầu sửa: ${t.title}`, reason, "high");
        break;
      case "reopen":
        await ctx.outbox(q, { aggregate_type: "task", aggregate_id: t.id, aggregate_version: v, type: "task.reopened", payload: { task_id: t.id, project_id: t.project_id } });
        await n([t.assignee_member_id], "task.reopened", `${me} mở lại việc: ${t.title}`, reason);
        break;
      case "cancel":
        await n([t.assignee_member_id, ...(t.collaborator_ids ?? [])], "task.cancelled", `${me} đã huỷ việc: ${t.title}`, reason);
        break;
    }
    return v;
  });
  await afterTaskChange(ctx, t, version, audience);
  const fresh = await loadTask(ctx, t.id);
  const people = await membersLite(ctx, taskPeopleIds([fresh]));
  return taskItem(ctx, fresh, people, managed);
}
