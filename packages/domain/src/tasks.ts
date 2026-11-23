/**
 * Luật công việc (đặc tả mục 9, AC05, AC06): một người chịu trách nhiệm chính; người làm không tự nghiệm thu khi việc
 * cần người duyệt khác; đổi hạn phải có lý do và giữ hạn gốc; việc đơn giản chỉ hoàn tất trực tiếp khi dự án cho phép.
 */
import { canTransition } from "./state";

export type TaskStatus = "draft" | "assigned" | "declined" | "accepted" | "in_progress" | "blocked" | "review" | "done" | "cancelled";
export type TaskCommand = "assign" | "accept" | "decline" | "start" | "block" | "unblock" | "submit_review" | "approve" | "request_changes" | "complete" | "reopen" | "cancel";

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  draft: "Nháp",
  assigned: "Đã giao",
  declined: "Từ chối nhận",
  accepted: "Đã nhận",
  in_progress: "Đang làm",
  blocked: "Bị chặn",
  review: "Chờ nghiệm thu",
  done: "Hoàn thành",
  cancelled: "Đã huỷ"
};

export const TASK_COMMAND_TARGET: Record<TaskCommand, TaskStatus> = {
  assign: "assigned",
  accept: "accepted",
  decline: "declined",
  start: "in_progress",
  block: "blocked",
  unblock: "in_progress",
  submit_review: "review",
  approve: "done",
  request_changes: "in_progress",
  complete: "done",
  reopen: "in_progress",
  cancel: "cancelled"
};

export interface TaskActorView {
  status: TaskStatus;
  assignee_id: string | null;
  reviewer_id: string | null;
  created_by: string;
  requires_review: boolean;
  /** Dự án cho phép hoàn tất trực tiếp việc đơn giản không cần nghiệm thu. */
  allow_direct_complete: boolean;
  collaborator_ids: string[];
}

export interface TaskActor {
  member_id: string;
  /** Trưởng nhóm/quản lý dự án có quyền quản lý việc trong phạm vi dự án. */
  is_project_manager: boolean;
}

/** Người nghiệm thu thực tế: reviewer_id nếu có, nếu không là người giao việc. */
export function effectiveReviewer(t: Pick<TaskActorView, "reviewer_id" | "created_by">): string {
  return t.reviewer_id ?? t.created_by;
}

/**
 * Kiểm tra lệnh trên việc. Trả lý do chặn (tiếng Việt) hoặc null nếu được phép.
 * Lưu ý: server vẫn kiểm tra quyền đọc việc trước khi gọi hàm này.
 */
export function taskCommandDenied(t: TaskActorView, cmd: TaskCommand, actor: TaskActor): string | null {
  const to = TASK_COMMAND_TARGET[cmd];
  const me = actor.member_id;
  const isAssignee = t.assignee_id === me;
  const isCreator = t.created_by === me;
  const isManager = actor.is_project_manager || isCreator;
  const reviewer = effectiveReviewer(t);
  if (cmd === "reopen") {
    if (t.status !== "done") return "Chỉ mở lại việc đã hoàn thành";
    return reviewer === me || isManager ? null : "Chỉ người nghiệm thu hoặc người quản lý được mở lại việc";
  }
  if (!canTransition("task", t.status, to)) return `Không chuyển được từ "${TASK_STATUS_LABELS[t.status]}" sang "${TASK_STATUS_LABELS[to]}"`;
  switch (cmd) {
    case "assign":
      if (!t.assignee_id) return "Cần chọn người chịu trách nhiệm chính trước khi giao";
      return isManager ? null : "Chỉ người tạo hoặc quản lý dự án được giao việc";
    case "accept":
    case "decline":
      return isAssignee ? null : "Chỉ người được giao mới nhận hoặc từ chối việc";
    case "start":
      return isAssignee ? null : "Chỉ người chịu trách nhiệm chính bắt đầu việc";
    case "block":
    case "unblock":
      return isAssignee || isManager || t.collaborator_ids.includes(me) ? null : "Bạn không tham gia việc này";
    case "submit_review":
      if (!t.requires_review) return "Việc này không cần nghiệm thu: dùng Hoàn thành";
      return isAssignee ? null : "Chỉ người chịu trách nhiệm chính gửi nghiệm thu";
    case "approve":
    case "request_changes":
      if (t.status !== "review") return "Việc chưa ở trạng thái chờ nghiệm thu";
      if (reviewer !== me) return "Chỉ người nghiệm thu được chỉ định mới duyệt hoặc yêu cầu sửa";
      if (isAssignee && reviewer === me && t.reviewer_id !== null) return "Người làm không tự nghiệm thu việc của mình";
      if (isAssignee) return "Người làm không tự nghiệm thu việc của mình";
      return null;
    case "complete":
      if (t.requires_review) return "Việc cần nghiệm thu: gửi nghiệm thu để người duyệt chấp thuận";
      if (!t.allow_direct_complete && t.status !== "review") return "Dự án không cho phép hoàn tất trực tiếp";
      return isAssignee || isManager ? null : "Chỉ người chịu trách nhiệm hoặc quản lý được hoàn tất";
    case "cancel":
      return isManager ? null : "Chỉ người giao việc hoặc quản lý dự án được huỷ việc";
  }
  return null;
}

/** Danh sách lệnh khả dụng để UI hiển thị nút (server vẫn kiểm tra lại). */
export function availableTaskCommands(t: TaskActorView, actor: TaskActor): TaskCommand[] {
  return (Object.keys(TASK_COMMAND_TARGET) as TaskCommand[]).filter((c) => taskCommandDenied(t, c, actor) === null);
}

/** Đổi hạn: bắt buộc lý do, giữ hạn gốc (AC06). */
export function dueChangeDenied(input: { reason?: string | null; new_due_at: string; current_due_at: string | null }): string | null {
  if (!input.reason || input.reason.trim().length < 5) return "Đổi hạn cần ghi lý do (tối thiểu 5 ký tự)";
  if (input.current_due_at && input.new_due_at === input.current_due_at) return "Hạn mới trùng hạn hiện tại";
  return null;
}

/** Tiến độ checklist: 3/4 → 75. */
export function checklistProgress(items: { done: boolean }[]): { done: number; total: number; percent: number | null } {
  const total = items.length;
  const done = items.filter((i) => i.done).length;
  return { done, total, percent: total ? Math.round((done / total) * 100) : null };
}
