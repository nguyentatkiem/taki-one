/**
 * Công việc (đặc tả mục 8, 9, 18; AC05, AC06): tạo việc (kể cả từ tin nhắn, chống tạo trùng), danh sách "Công việc của tôi",
 * chi tiết, sửa có phiên bản, lệnh chuyển trạng thái, tiến độ, đổi hạn giữ hạn gốc, checklist, tiêu chí nghiệm thu,
 * minh chứng, bình luận, thẻ task trong chat và nhắc việc quá hạn (mỗi việc tối đa một lần mỗi ngày).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, PRIORITY_LABELS } from "@taki/contracts";
import { TASK_STATUS_LABELS, checklistProgress, dueChangeDenied, effectiveReviewer, fold, localParts, newId, plainText, searchText, type TaskCommand } from "@taki/domain";
import { registerSchedulerTick } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { conversationAccess, fileReadable, groupCan, readableProjectIds, requireConversationPost, taskVisibilitySql } from "../../lib/access";
import { postCard } from "../../lib/messages";
import { notify } from "../../lib/notify";
import { registerCardResolver, type CardAction, type CardView } from "../../lib/cards";
import { fileView } from "../files";
import type { ServerDeps } from "../../server";
import {
  BUCKET_LABELS, BUCKET_ORDER, STATUS_TONE, TASK_COMMANDS, TASK_SELECT, actorOf, afterTaskChange, assertActiveMembers, commandsFor, dueLabel, fmtLocal,
  insertTaskEvent, loadTask, managedProjectIds, readableProjectSet, runTaskCommand, taskAudience, taskItem, taskPeopleIds, taskReadableIn, updateTaskVersioned, type Bucket, type TaskRow
} from "./g3-shared";

const zIso = z.string().trim().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "Ngày giờ không hợp lệ");
const zMember = z.string().trim().min(3).max(80);

export const zCreateTask = z.strictObject({
  title: z.string().trim().min(3, "Tên việc tối thiểu 3 ký tự").max(200),
  description: z.string().trim().max(8000).nullable().optional(),
  project_id: z.string().trim().max(80).nullable().optional(),
  assignee_member_id: zMember.nullable().optional(),
  reviewer_member_id: zMember.nullable().optional(),
  collaborator_ids: z.array(zMember).max(20).optional(),
  due_at: zIso.nullable().optional(),
  acceptance_criteria: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  requires_review: z.boolean().optional(),
  checklist: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  estimate_hours: z.number().min(0).max(2000).nullable().optional(),
  depends_on: z.array(z.string().max(80)).max(20).optional(),
  file_ids: z.array(z.string().max(80)).max(20).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  source_message_id: z.string().trim().max(80).nullable().optional(),
  post_to_conversation_id: z.string().trim().max(80).nullable().optional(),
  status: z.enum(["draft", "assigned"]).optional()
});

const zCommand = z.strictObject({
  expected_version: z.number().int(),
  reason: z.string().trim().max(1000).nullable().optional(),
  blocked: z.strictObject({ reason: z.string().trim().max(500), helper_member_id: zMember, eta: z.string().trim().max(10) }).nullable().optional(),
  assignee_member_id: zMember.nullable().optional()
});

function canAssignOthers(ctx: Ctx): boolean {
  return ctx.has("task.assign");
}

/** Đọc tin nguồn theo quyền người xem: người xem việc không đương nhiên đọc được chat nguồn. */
async function sourceView(ctx: Ctx, t: TaskRow) {
  if (!t.source_message_id) return null;
  const m = (await ctx.q<{ id: string; conversation_id: string; seq: number; sender_member_id: string | null; body: string; created_at: Date; recalled_at: Date | null }>("SELECT id, conversation_id, seq::int AS seq, sender_member_id, body, created_at, recalled_at FROM messages WHERE id = $1", [t.source_message_id]))[0];
  const denied = { visible: false as const, label: "Tin nguồn: bạn không có quyền xem" };
  if (!m) return denied;
  const a = await conversationAccess(ctx, m.conversation_id);
  if (!a?.canRead || m.seq < a.minSeq || (a.maxSeq !== null && m.seq > a.maxSeq)) return denied;
  const people = await membersLite(ctx, [m.sender_member_id]);
  return {
    visible: true as const,
    message_id: m.id,
    conversation_id: m.conversation_id,
    conversation_name: a.conv.name,
    conversation_kind: a.conv.kind,
    sender: lite(people, m.sender_member_id),
    body: m.recalled_at ? "Tin nhắn đã được thu hồi" : plainText(m.body, 600),
    created_at: iso(m.created_at),
    link: `/chat/${m.conversation_id}?focus=${m.id}`
  };
}

const EVENT_CATEGORY: Record<string, string> = {
  assigned: "status", created: "status", accepted: "status", declined: "status", started: "status", blocked: "status", unblocked: "status", review_requested: "status", approved: "status",
  changes_requested: "status", completed: "status", reopened: "status", cancelled: "status", reassigned: "status",
  progress: "progress", checklist_toggled: "progress", checklist_added: "progress", criteria_checked: "progress",
  evidence_added: "file", evidence_removed: "file", commented: "comment", due_changed: "due", updated: "other"
};

function eventText(e: { action: string; reason: string | null; data: any }, actor: string, people: Map<string, any>, tz: string): string {
  const name = (id: string | null | undefined) => (id ? people.get(id)?.display_name ?? "thành viên" : "thành viên");
  switch (e.action) {
    case "assigned": return `${actor} đã giao việc${e.data?.assignee_member_id ? ` cho ${name(e.data.assignee_member_id)}` : ""}`;
    case "created": return `${actor} đã tạo bản nháp`;
    case "accepted": return `${actor} đã nhận việc`;
    case "declined": return `${actor} đã từ chối nhận việc`;
    case "started": return `${actor} đã bắt đầu thực hiện`;
    case "progress": return `${actor} đã cập nhật tiến độ: ${e.data?.progress ?? 0}%`;
    case "blocked": return `${actor} báo việc bị chặn${e.data?.helper_member_id ? `, cần ${name(e.data.helper_member_id)} hỗ trợ` : ""}${e.data?.eta ? `, dự kiến gỡ ${String(e.data.eta).split("-").reverse().join("/")}` : ""}`;
    case "unblocked": return `${actor} đã gỡ chặn`;
    case "review_requested": return `${actor} đã gửi nghiệm thu`;
    case "approved": return `${actor} đã nghiệm thu đạt`;
    case "changes_requested": return `${actor} yêu cầu sửa`;
    case "completed": return `${actor} đã hoàn thành`;
    case "reopened": return `${actor} đã mở lại việc`;
    case "cancelled": return `${actor} đã huỷ việc`;
    case "reassigned": return `${actor} đã chuyển người thực hiện sang ${name(e.data?.assignee_member_id)}`;
    case "due_changed": return `${actor} đã đổi hạn từ ${fmtLocal(e.data?.old_due_at, tz) ?? "chưa có"} sang ${fmtLocal(e.data?.new_due_at, tz)}`;
    case "evidence_added": return `${actor} đã thêm minh chứng${e.data?.name ? `: ${e.data.name}` : e.data?.url ? `: ${e.data.url}` : ""}`;
    case "evidence_removed": return `${actor} đã gỡ minh chứng${e.data?.name ? `: ${e.data.name}` : ""}`;
    case "commented": return `${actor} đã bình luận`;
    case "checklist_toggled": return `${actor} ${e.data?.done ? "đã hoàn thành mục" : "bỏ đánh dấu mục"}: ${e.data?.text ?? ""}`;
    case "checklist_added": return `${actor} đã thêm mục kiểm tra: ${e.data?.text ?? ""}`;
    case "criteria_checked": return `${actor} ${e.data?.met ? "xác nhận đạt" : "bỏ xác nhận"} tiêu chí: ${e.data?.text ?? ""}`;
    case "updated": return `${actor} đã cập nhật thông tin việc`;
    default: return `${actor}: ${e.action}`;
  }
}

/** Mã việc: tiền tố dự án + số tăng dần (CT-135), việc ngoài dự án dùng CV-n. Gọi trong transaction. */
async function nextTaskCode(q: import("@taki/db").Queryable, projectId: string | null): Promise<string> {
  if (projectId) {
    const r = await q.query<{ task_prefix: string; task_seq: number }>(
      `UPDATE projects p SET task_seq = GREATEST(p.task_seq, COALESCE((SELECT max(substring(t.code from '-([0-9]+)$')::int) FROM tasks t WHERE t.project_id = p.id), 0)) + 1
       WHERE p.id = $1 RETURNING p.task_prefix, p.task_seq`,
      [projectId]
    );
    return `${r.rows[0].task_prefix}-${r.rows[0].task_seq}`;
  }
  const r = await q.query<{ n: number }>("SELECT COALESCE(max(substring(code from '^CV-([0-9]+)$')::int), 0) + 1 AS n FROM tasks WHERE code LIKE 'CV-%'");
  return `CV-${r.rows[0].n}`;
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // ------------------------------------------------------------ Tạo việc
  app.post("/api/v1/tasks", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks", async () => {
      const ctx = req.ctx;
      ctx.require("task.use");
      const body = zCreateTask.parse(req.body ?? {});
      const status = body.status ?? "assigned";
      const me = ctx.member.id;
      const idemKey = String(req.headers["idempotency-key"] ?? "");
      const fe: Record<string, string> = {};
      if (status === "assigned") {
        if (!body.assignee_member_id) fe.assignee_member_id = "Chọn người chịu trách nhiệm chính";
        if (!body.due_at) fe.due_at = "Chọn hạn hoàn thành";
        if (!body.acceptance_criteria?.length) fe.acceptance_criteria = "Nhập ít nhất một tiêu chí nghiệm thu";
      }
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Thiếu trường bắt buộc khi giao việc", { fieldErrors: fe });
      if (body.due_at && status === "assigned" && Date.parse(body.due_at) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn hoàn thành phải sau thời điểm hiện tại", { fieldErrors: { due_at: "Phải ở tương lai" } });

      // AC05: cùng tin nguồn + cùng khoá chống lặp → trả đúng việc đã tạo
      if (body.source_message_id) {
        const existing = (await ctx.q<{ task_id: string }>("SELECT task_id FROM task_source_keys WHERE source_message_id = $1 AND idempotency_key = $2", [body.source_message_id, idemKey]))[0];
        if (existing) {
          const t = await loadTask(ctx, existing.task_id);
          const people = await membersLite(ctx, taskPeopleIds([t]));
          return { status: 201, body: { data: taskItem(ctx, t, people, await managedProjectIds(ctx)), meta: ctx.meta({ warnings: ["Việc đã được tạo trước đó từ tin nhắn này"] }) } };
        }
      }
      // Tin nguồn: người tạo phải đọc được (thành viên hội thoại, trong phạm vi lịch sử được xem)
      let sourceConv: string | null = null;
      if (body.source_message_id) {
        const m = (await ctx.q<{ conversation_id: string; seq: number }>("SELECT conversation_id, seq::int AS seq FROM messages WHERE id = $1", [body.source_message_id]))[0];
        const a = m ? await conversationAccess(ctx, m.conversation_id) : null;
        if (!m || !a?.canRead || m.seq < a.minSeq || (a.maxSeq !== null && m.seq > a.maxSeq)) throw new DomainError("NOT_FOUND", "Không tìm thấy tin nhắn nguồn trong phạm vi của bạn", { fieldErrors: { source_message_id: "Không đọc được tin nguồn" } });
        sourceConv = m.conversation_id;
      }
      // Dự án: phải là thành viên/quản lý (khách không tạo việc trong dự án)
      let project: { id: string; allow_direct_complete: boolean; role: string } | null = null;
      if (body.project_id) {
        const rp = (await readableProjectIds(ctx)).find((p) => p.id === body.project_id);
        if (!rp) throw new DomainError("NOT_FOUND", "Không tìm thấy dự án", { fieldErrors: { project_id: "Không có quyền với dự án" } });
        if (rp.role === "viewer") throw new DomainError("SCOPE_DENIED", "Bạn chỉ có quyền xem dự án này, không tạo việc được");
        const p = (await ctx.q<{ allow_direct_complete: boolean; status: string }>("SELECT allow_direct_complete, status FROM projects WHERE id = $1", [body.project_id]))[0];
        if (p.status !== "active") throw new DomainError("CONFLICT", "Dự án đã kết thúc hoặc lưu trữ");
        project = { id: body.project_id, allow_direct_complete: p.allow_direct_complete, role: rp.role };
      }
      const assignee = body.assignee_member_id ?? null;
      const collaborators = [...new Set(body.collaborator_ids ?? [])].filter((c) => c !== assignee);
      await assertActiveMembers(ctx, [assignee], "assignee_member_id");
      await assertActiveMembers(ctx, [body.reviewer_member_id], "reviewer_member_id");
      await assertActiveMembers(ctx, collaborators, "collaborator_ids");
      // Giao cho người khác: có quyền giao việc, hoặc quản lý trực tiếp, hoặc cùng dự án
      if (assignee && assignee !== me) {
        if (ctx.isGuest) throw new DomainError("SCOPE_DENIED", "Khách không giao việc cho người khác");
        let ok = canAssignOthers(ctx);
        if (!ok) ok = (await ctx.q("SELECT 1 FROM members WHERE id = $1 AND manager_id = $2", [assignee, me])).length > 0;
        if (!ok && project) ok = (await ctx.q("SELECT 1 FROM project_members WHERE project_id = $1 AND member_id = $2", [project.id, assignee])).length > 0;
        if (!ok) throw new DomainError("SCOPE_DENIED", "Bạn chỉ giao việc cho người cùng dự án hoặc nhân viên mình quản lý");
      }
      // Nghiệm thu: dự án không cho hoàn tất trực tiếp → bắt buộc nghiệm thu; người làm không tự nghiệm thu
      let requiresReview = body.requires_review ?? !(assignee === me && !body.reviewer_member_id);
      if (project && !project.allow_direct_complete) requiresReview = true;
      const reviewer = body.reviewer_member_id ?? null;
      if (requiresReview && assignee && effectiveReviewer({ reviewer_id: reviewer, created_by: me }) === assignee) {
        throw new DomainError("SEGREGATION_VIOLATION", "Người làm không tự nghiệm thu: chọn người nghiệm thu khác người thực hiện", { fieldErrors: { reviewer_member_id: "Chọn người khác người thực hiện" } });
      }
      // Tệp đính kèm khi tạo: phải đọc được
      const fileRows = body.file_ids?.length ? await ctx.q<any>("SELECT * FROM files WHERE id = ANY($1)", [body.file_ids]) : [];
      for (const fid of body.file_ids ?? []) {
        const f = fileRows.find((r) => r.id === fid);
        if (!f || !(await fileReadable(ctx, f)) || ["blocked", "revoked", "failed"].includes(f.status)) throw new DomainError("NOT_FOUND", "Không tìm thấy tệp đính kèm", { fieldErrors: { file_ids: "Tệp không hợp lệ" } });
      }
      // Phát thẻ vào hội thoại: phải gửi được tin ở đó
      if (body.post_to_conversation_id) {
        const a = await requireConversationPost(ctx, body.post_to_conversation_id);
        if (!groupCan(a, "create_card")) throw new DomainError("SCOPE_DENIED", "Bạn không được phát thẻ trong hội thoại này");
      }
      const audience = [...new Set([assignee, reviewer, ...collaborators].filter(Boolean) as string[])];
      const now = ctx.nowIso();
      const id = newId("task");
      const initialStatus = status === "draft" ? "draft" : assignee === me ? "accepted" : "assigned";
      const criteria = (body.acceptance_criteria ?? []).map((text, i) => ({ id: `ac${i + 1}`, text, met: false }));
      const checklist = (body.checklist ?? []).map((text, i) => ({ id: `ck${i + 1}`, text, done: false }));
      const created = await ctx.tx(async (q) => {
        const code = await nextTaskCode(q, project?.id ?? null);
        const rank = ctx.now().getTime();
        await q.query(
          `INSERT INTO tasks (id, tenant_id, code, project_id, title, description, assignee_member_id, collaborator_ids, reviewer_member_id, created_by, priority, status, requires_review,
             original_due_at, due_at, estimate_hours, depends_on, acceptance_criteria, checklist, tags, progress, source_message_id, source_conversation_id, kanban_rank, accepted_at, created_at, updated_at, version, search_text)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15,$16,$17,$18,$19,0,$20,$21,$22,$23,$24,$24,1,$25)`,
          [id, ctx.tenant.id, code, project?.id ?? null, body.title, body.description ?? null, assignee, collaborators, reviewer, me, body.priority ?? "medium", initialStatus, requiresReview,
            body.due_at ? new Date(body.due_at).toISOString() : null, body.estimate_hours ?? null, body.depends_on ?? [], JSON.stringify(criteria), JSON.stringify(checklist), body.tags ?? [],
            body.source_message_id ?? null, sourceConv, rank, initialStatus === "accepted" ? now : null, now, searchText(code, body.title, body.description ?? "", (body.tags ?? []).join(" "))]
        );
        if (body.source_message_id) await q.query("INSERT INTO task_source_keys (tenant_id, source_message_id, idempotency_key, task_id) VALUES ($1,$2,$3,$4)", [ctx.tenant.id, body.source_message_id, idemKey, id]);
        await insertTaskEvent(ctx, q, { task_id: id, action: initialStatus === "draft" ? "created" : "assigned", to_status: initialStatus, data: assignee ? { assignee_member_id: assignee, source_message_id: body.source_message_id ?? null } : null });
        for (const f of fileRows) {
          await q.query("INSERT INTO task_evidence (id, tenant_id, task_id, kind, file_id, added_by, created_at) VALUES ($1,$2,$3,'file',$4,$5,$6)", [newId("tevd"), ctx.tenant.id, id, f.id, me, now]);
          if (!(f.context_type === "task" && f.context_id === id)) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,'task',$4,$5,'reference',$6)", [newId("fref"), ctx.tenant.id, f.id, id, me, now]);
        }
        await ctx.audit(q, { action: "task.create", object_type: "task", object_id: id, summary: `Tạo việc ${code}: ${body.title}`, after: { status: initialStatus, assignee_member_id: assignee, project_id: project?.id ?? null, source_message_id: body.source_message_id ?? null } });
        if (initialStatus !== "draft") {
          await ctx.outbox(q, { aggregate_type: "task", aggregate_id: id, aggregate_version: 1, type: "task.assigned", payload: { task_id: id, assignee_member_id: assignee, project_id: project?.id ?? null, source_message_id: body.source_message_id ?? null } });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: audience, category: "task", kind: "task.assigned", title: `${ctx.member.display_name} giao việc: ${body.title}`, body: body.due_at ? `Hạn: ${fmtLocal(body.due_at, ctx.member.timezone)}` : null, link: `/tasks/${id}`, object_type: "task", object_id: id, actor_member_id: me, priority: "high", dedupe_key: `task.assigned:${id}:v1`, at: now });
        }
        let messageId: string | null = null;
        if (body.post_to_conversation_id && initialStatus !== "draft") {
          const m = await postCard(ctx, q, body.post_to_conversation_id, { type: "task", object_id: id, version: 1, body: body.title });
          messageId = m.id;
        }
        return { code, messageId };
      });
      const t = await loadTask(ctx, id);
      await afterTaskChange(ctx, t, 1);
      const people = await membersLite(ctx, taskPeopleIds([t]));
      return { status: 201, body: { data: { ...taskItem(ctx, t, people, await managedProjectIds(ctx)), card_message_id: created.messageId, source_conversation_id: sourceConv }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Danh sách
  app.get("/api/v1/tasks", async (req, reply) => {
    const ctx = req.ctx;
    const qp = z.object({
      view: z.enum(["mine", "assigned_by_me", "all", "team"]).optional(),
      status: z.string().max(30).optional(),
      project_id: z.string().max(80).optional(),
      q: z.string().max(120).optional(),
      bucket: z.enum(["today", "upcoming", "overdue", "review", "declined", "nodue", "draft", "done", "cancelled"]).optional(),
      assignee: z.string().max(80).optional()
    }).parse(req.query ?? {});
    const view = qp.view ?? "mine";
    const status = qp.status ?? "open";
    const me = ctx.member.id;
    const params: unknown[] = [];
    let where = `WHERE (t.status <> 'draft' OR t.created_by = $${params.push(me)})`;
    where += await taskVisibilitySql(ctx, "t", params);
    if (status === "open") where += " AND t.status NOT IN ('done','cancelled')";
    else if (status !== "all") where += ` AND t.status = $${params.push(status)}`;
    if (qp.project_id) where += ` AND t.project_id = $${params.push(qp.project_id)}`;
    if (qp.assignee) where += ` AND t.assignee_member_id = $${params.push(qp.assignee)}`;
    if (qp.q?.trim()) where += ` AND t.search_text LIKE $${params.push(`%${fold(qp.q)}%`)}`;
    const rows = await ctx.q<TaskRow>(`${TASK_SELECT} ${where} ORDER BY t.due_at ASC NULLS LAST, t.code`, params);
    const inView = (t: TaskRow, v: string) => {
      const involved = t.assignee_member_id === me || (t.collaborator_ids ?? []).includes(me);
      if (v === "mine") return involved;
      if (v === "assigned_by_me") return t.created_by === me && t.assignee_member_id !== me;
      if (v === "all") return involved || t.created_by === me || t.reviewer_member_id === me;
      return true;
    };
    const counts = { all: rows.filter((t) => inView(t, "all")).length, mine: rows.filter((t) => inView(t, "mine")).length, assigned_by_me: rows.filter((t) => inView(t, "assigned_by_me")).length, team: rows.length };
    const scoped = rows.filter((t) => inView(t, view));
    const managed = await managedProjectIds(ctx);
    const people = await membersLite(ctx, taskPeopleIds(scoped));
    const items = scoped.map((t) => taskItem(ctx, t, people, managed));
    const bucketCounts = Object.fromEntries(BUCKET_ORDER.map((b) => [b, items.filter((i) => i.bucket === b).length])) as Record<Bucket, number>;
    const visibleItems = qp.bucket ? items.filter((i) => i.bucket === qp.bucket) : items;
    const groups = BUCKET_ORDER.map((b) => ({ key: b, label: BUCKET_LABELS[b], count: bucketCounts[b], items: visibleItems.filter((i) => i.bucket === b) })).filter((g) => g.items.length);
    const projIds = (await readableProjectIds(ctx)).map((p) => p.id);
    const projects = projIds.length ? await ctx.q("SELECT id, code, name, color FROM projects WHERE id = ANY($1) ORDER BY name", [projIds]) : [];
    // Đếm việc đã hoàn thành trong phạm vi (chip "Đã hoàn thành" trên điện thoại)
    const doneParams: unknown[] = [];
    let doneWhere = `WHERE t.status = 'done' AND (t.assignee_member_id = $${doneParams.push(me)} OR $${doneParams.length} = ANY(t.collaborator_ids))`;
    doneWhere += await taskVisibilitySql(ctx, "t", doneParams);
    const doneCount = (await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM tasks t ${doneWhere}`, doneParams))[0]?.n ?? 0;
    return sendOk(reply, { view, status, groups, counts, bucket_counts: bucketCounts, done_count: doneCount, total: visibleItems.length, projects, now: ctx.nowIso(), today: ctx.today() }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------ Chi tiết
  app.get("/api/v1/tasks/:id", async (req, reply) => {
    const ctx = req.ctx;
    const t = await loadTask(ctx, (req.params as { id: string }).id);
    const tz = ctx.member.timezone || ctx.tenant.timezone;
    const managed = await managedProjectIds(ctx);
    const { isManager } = actorOf(ctx, t, managed);
    const events = await ctx.q<{ id: string; actor_member_id: string | null; action: string; from_status: string | null; to_status: string | null; reason: string | null; data: any; created_at: Date }>("SELECT id, actor_member_id, action, from_status, to_status, reason, data, created_at FROM task_events WHERE task_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200", [t.id]);
    const dueChanges = await ctx.q<{ id: string; old_due_at: Date | null; new_due_at: Date; reason: string; changed_by: string; changed_at: Date }>("SELECT id, old_due_at, new_due_at, reason, changed_by, changed_at FROM task_due_changes WHERE task_id = $1 ORDER BY changed_at DESC, id DESC", [t.id]);
    const evidence = await ctx.q<{ id: string; kind: string; file_id: string | null; url: string | null; note: string | null; added_by: string; created_at: Date }>("SELECT id, kind, file_id, url, note, added_by, created_at FROM task_evidence WHERE task_id = $1 AND removed_at IS NULL ORDER BY created_at DESC", [t.id]);
    const comments = await ctx.q<{ id: string; member_id: string; body: string; created_at: Date }>("SELECT id, member_id, body, created_at FROM task_comments WHERE task_id = $1 ORDER BY created_at ASC", [t.id]);
    const people = await membersLite(ctx, [...taskPeopleIds([t]), ...events.map((e) => e.actor_member_id), ...events.map((e) => e.data?.assignee_member_id), ...events.map((e) => e.data?.helper_member_id), ...dueChanges.map((d) => d.changed_by), ...evidence.map((e) => e.added_by), ...comments.map((c) => c.member_id)]);
    const fileIds = evidence.filter((e) => e.file_id).map((e) => e.file_id!);
    const fileRows = fileIds.length ? await ctx.q<any>("SELECT * FROM files WHERE id = ANY($1)", [fileIds]) : [];
    const files = new Map<string, any>();
    for (const f of fileRows) if (await fileReadable(ctx, f)) files.set(f.id, await fileView(ctx, f));
    const item = taskItem(ctx, t, people, managed);
    const isAssignee = t.assignee_member_id === ctx.member.id;
    const isCollab = (t.collaborator_ids ?? []).includes(ctx.member.id);
    const reviewer = effectiveReviewer({ reviewer_id: t.reviewer_member_id, created_by: t.created_by });
    const open = !["done", "cancelled"].includes(t.status);
    const src = await sourceView(ctx, t);
    return sendOk(reply, {
      ...item,
      description: t.description,
      acceptance_criteria: t.acceptance_criteria ?? [],
      checklist: t.checklist ?? [],
      depends_on: t.depends_on ?? [],
      created_at: iso(t.created_at),
      accepted_at: iso(t.accepted_at),
      started_at: iso(t.started_at),
      review_submitted_at: iso(t.review_submitted_at),
      reopened_count: Number(t.reopened_count ?? 0),
      allow_direct_complete: t.allow_direct_complete ?? true,
      source: src,
      due_changes: dueChanges.map((d) => ({ id: d.id, old_due_at: iso(d.old_due_at), new_due_at: iso(d.new_due_at), reason: d.reason, changed_by: lite(people, d.changed_by), changed_at: iso(d.changed_at) })),
      evidence: evidence.map((e) => ({ id: e.id, kind: e.kind, file: e.file_id ? files.get(e.file_id) ?? null : null, file_id: e.file_id, url: e.url, note: e.note, added_by: lite(people, e.added_by), created_at: iso(e.created_at), can_remove: open && (e.added_by === ctx.member.id || isManager) })),
      comments: comments.map((c) => ({ id: c.id, author: lite(people, c.member_id), body: c.body, created_at: iso(c.created_at) })),
      events: events.map((e) => {
        const actor = e.actor_member_id ? people.get(e.actor_member_id)?.display_name ?? "Thành viên" : "Hệ thống";
        return { id: e.id, action: e.action, category: EVENT_CATEGORY[e.action] ?? "other", actor: lite(people, e.actor_member_id), text: eventText(e, actor, people, tz), reason: e.reason, from_status: e.from_status, to_status: e.to_status, at: iso(e.created_at), data: e.action === "commented" ? { excerpt: e.data?.excerpt ?? null } : e.data };
      }),
      permissions: {
        is_assignee: isAssignee,
        is_reviewer: reviewer === ctx.member.id,
        is_manager: isManager,
        can_edit: open && (isManager || isAssignee),
        can_reassign: open && isManager,
        can_change_due: open && isManager,
        change_due_reason: open ? (isManager ? null : "Chỉ người giao việc hoặc quản lý dự án được đổi hạn") : "Việc đã kết thúc",
        can_update_progress: (isAssignee || isCollab) && ["assigned", "accepted", "in_progress", "blocked"].includes(t.status),
        can_edit_checklist: open && (isAssignee || isCollab || isManager),
        can_check_criteria: t.status === "review" && reviewer === ctx.member.id && !isAssignee,
        can_add_evidence: open && (isAssignee || isCollab || isManager || reviewer === ctx.member.id),
        can_comment: true
      },
      now: ctx.nowIso()
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // Thẻ của một việc theo người xem (thẻ chat tải lại khi nhận card.updated); không có quyền → 404
  app.get("/api/v1/tasks/:id/card", async (req, reply) => {
    const ctx = req.ctx;
    const id = (req.params as { id: string }).id;
    const card = (await resolveTaskCards(ctx, [id])).get(id);
    if (!card) throw new DomainError("NOT_FOUND");
    return sendOk(reply, card, ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ------------------------------------------------------------ Sửa (có phiên bản)
  app.patch("/api/v1/tasks/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /tasks/:id", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        expected_version: z.number().int(),
        title: z.string().trim().min(3).max(200).optional(),
        description: z.string().trim().max(8000).nullable().optional(),
        priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
        tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
        estimate_hours: z.number().min(0).max(2000).nullable().optional(),
        assignee_member_id: zMember.optional(),
        reviewer_member_id: zMember.nullable().optional(),
        collaborator_ids: z.array(zMember).max(20).optional(),
        acceptance_criteria: z.array(z.string().trim().min(1).max(500)).min(1).max(20).optional(),
        requires_review: z.boolean().optional(),
        depends_on: z.array(z.string().max(80)).max(20).optional(),
        /** Chỉ cho việc nháp; việc đã giao đổi hạn qua POST /tasks/:id/due (bắt buộc lý do, giữ hạn gốc). */
        due_at: zIso.nullable().optional()
      }).parse(req.body ?? {});
      const t = await loadTask(ctx, (req.params as { id: string }).id);
      const managed = await managedProjectIds(ctx);
      const { isManager } = actorOf(ctx, t, managed);
      const isAssignee = t.assignee_member_id === ctx.member.id;
      if (t.status === "cancelled") throw new DomainError("CONFLICT", "Việc đã huỷ, không sửa được");
      const managerFields = ["title", "priority", "assignee_member_id", "reviewer_member_id", "collaborator_ids", "acceptance_criteria", "requires_review", "depends_on", "due_at"] as const;
      const touchedManager = managerFields.filter((k) => body[k] !== undefined);
      if (touchedManager.length && !isManager) throw new DomainError("SCOPE_DENIED", "Chỉ người giao việc hoặc quản lý dự án được đổi người làm, người duyệt, tiêu chí và độ ưu tiên");
      if (!isManager && !isAssignee) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền sửa việc này");
      assertVersion(t.version, body.expected_version, "Công việc");
      const set: Record<string, unknown> = {};
      const json: string[] = [];
      if (body.title !== undefined) set.title = body.title;
      if (body.description !== undefined) set.description = body.description;
      if (body.priority !== undefined) set.priority = body.priority;
      if (body.tags !== undefined) set.tags = body.tags;
      if (body.estimate_hours !== undefined) set.estimate_hours = body.estimate_hours;
      if (body.collaborator_ids !== undefined) {
        await assertActiveMembers(ctx, body.collaborator_ids, "collaborator_ids");
        set.collaborator_ids = [...new Set(body.collaborator_ids)].filter((c) => c !== (body.assignee_member_id ?? t.assignee_member_id));
      }
      if (body.depends_on !== undefined) set.depends_on = body.depends_on.filter((d) => d !== t.id);
      if (body.due_at !== undefined) {
        if (t.status !== "draft") throw new DomainError("CONFLICT", "Việc đã giao: đổi hạn qua chức năng Đổi hạn (bắt buộc lý do, giữ hạn gốc)");
        const d = body.due_at ? new Date(body.due_at).toISOString() : null;
        set.due_at = d;
        set.original_due_at = d;
      }
      let reassigned: string | null = null;
      if (body.assignee_member_id !== undefined && body.assignee_member_id !== t.assignee_member_id) {
        if (t.status === "done") throw new DomainError("CONFLICT", "Việc đã hoàn thành, mở lại trước khi đổi người làm");
        await assertActiveMembers(ctx, [body.assignee_member_id], "assignee_member_id");
        set.assignee_member_id = body.assignee_member_id;
        reassigned = body.assignee_member_id;
        if (t.status === "declined") {
          set.status = "assigned";
          set.decline_reason = null;
        }
      }
      if (body.reviewer_member_id !== undefined) {
        await assertActiveMembers(ctx, [body.reviewer_member_id], "reviewer_member_id");
        set.reviewer_member_id = body.reviewer_member_id;
      }
      if (body.requires_review !== undefined) {
        if (!body.requires_review && t.project_id && t.allow_direct_complete === false) throw new DomainError("VALIDATION_FAILED", "Dự án không cho phép hoàn tất trực tiếp: việc phải được nghiệm thu", { fieldErrors: { requires_review: "Dự án bắt buộc nghiệm thu" } });
        if (t.status === "review" && !body.requires_review) throw new DomainError("CONFLICT", "Việc đang chờ nghiệm thu");
        set.requires_review = body.requires_review;
      }
      if (body.acceptance_criteria !== undefined) {
        set.acceptance_criteria = body.acceptance_criteria.map((text, i) => ({ id: `ac${i + 1}`, text, met: false }));
        json.push("acceptance_criteria");
      }
      const finalAssignee = (set.assignee_member_id as string | undefined) ?? t.assignee_member_id;
      const finalReviewer = set.reviewer_member_id !== undefined ? (set.reviewer_member_id as string | null) : t.reviewer_member_id;
      const finalRequires = (set.requires_review as boolean | undefined) ?? t.requires_review;
      if (finalRequires && finalAssignee && effectiveReviewer({ reviewer_id: finalReviewer, created_by: t.created_by }) === finalAssignee) throw new DomainError("SEGREGATION_VIOLATION", "Người làm không tự nghiệm thu: chọn người nghiệm thu khác người thực hiện");
      if (!Object.keys(set).length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi");
      const title = (set.title as string | undefined) ?? t.title;
      set.search_text = searchText(t.code, title, (set.description as string | undefined) ?? t.description ?? "", ((set.tags as string[] | undefined) ?? t.tags ?? []).join(" "));
      const audience = await taskAudience(ctx, { ...t, assignee_member_id: finalAssignee });
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        const v = await updateTaskVersioned(ctx, q, t.id, t.version, set, json);
        await insertTaskEvent(ctx, q, { task_id: t.id, action: reassigned ? "reassigned" : "updated", from_status: t.status, to_status: (set.status as string | undefined) ?? t.status, data: { fields: Object.keys(set).filter((k) => k !== "search_text"), assignee_member_id: reassigned } });
        await ctx.audit(q, { action: reassigned ? "task.reassign" : "task.update", object_type: "task", object_id: t.id, summary: `Sửa việc ${t.code}`, before: { assignee_member_id: t.assignee_member_id, version: t.version }, after: { assignee_member_id: finalAssignee, version: v } });
        if (reassigned) {
          await ctx.outbox(q, { aggregate_type: "task", aggregate_id: t.id, aggregate_version: v, type: "task.assigned", payload: { task_id: t.id, assignee_member_id: reassigned, previous_assignee_id: t.assignee_member_id, project_id: t.project_id } });
          await notify(q, { tenant_id: ctx.tenant.id, member_ids: [reassigned], category: "task", kind: "task.assigned", title: `${ctx.member.display_name} giao việc cho bạn: ${title}`, link: `/tasks/${t.id}`, object_type: "task", object_id: t.id, actor_member_id: ctx.member.id, priority: "high", dedupe_key: `task.assigned:${t.id}:v${v}`, at: now });
        }
        return v;
      });
      await afterTaskChange(ctx, t, version, audience);
      const fresh = await loadTask(ctx, t.id);
      return { status: 200, body: { data: taskItem(ctx, fresh, await membersLite(ctx, taskPeopleIds([fresh])), managed), meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Lệnh chuyển trạng thái
  app.post("/api/v1/tasks/:id/commands/:cmd", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks/:id/commands/:cmd", async () => {
      const ctx = req.ctx;
      const { id, cmd } = req.params as { id: string; cmd: string };
      if (!TASK_COMMANDS.includes(cmd as TaskCommand)) throw new DomainError("NOT_FOUND", "Lệnh không tồn tại");
      const body = zCommand.parse(req.body ?? {});
      const data = await runTaskCommand(ctx, id, cmd as TaskCommand, body);
      return { status: 200, body: { data, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Tiến độ
  app.post("/api/v1/tasks/:id/progress", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks/:id/progress", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ progress: z.number().int().min(0).max(100), note: z.string().trim().max(1000).nullable().optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const t = await loadTask(ctx, (req.params as { id: string }).id);
      const me = ctx.member.id;
      if (t.assignee_member_id !== me && !(t.collaborator_ids ?? []).includes(me)) throw new DomainError("SCOPE_DENIED", "Chỉ người thực hiện hoặc người phối hợp cập nhật tiến độ");
      if (!["assigned", "accepted", "in_progress", "blocked"].includes(t.status)) throw new DomainError("CONFLICT", `Việc đang "${TASK_STATUS_LABELS[t.status]}", không cập nhật tiến độ được`);
      assertVersion(t.version, body.expected_version, "Công việc");
      const audience = await taskAudience(ctx, t);
      const version = await ctx.tx(async (q) => {
        const v = await updateTaskVersioned(ctx, q, t.id, t.version, { progress: body.progress });
        await insertTaskEvent(ctx, q, { task_id: t.id, action: "progress", data: { progress: body.progress, previous: t.progress, note: body.note ?? null }, reason: body.note ?? null });
        if (body.note && t.created_by !== me) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [t.created_by], category: "task", kind: "task.progress", title: `${ctx.member.display_name} cập nhật tiến độ ${body.progress}%: ${t.title}`, body: body.note, link: `/tasks/${t.id}`, object_type: "task", object_id: t.id, actor_member_id: me, dedupe_key: `task.progress:${t.id}:v${t.version + 1}`, at: ctx.nowIso() });
        return v;
      });
      await afterTaskChange(ctx, t, version, audience);
      const fresh = await loadTask(ctx, t.id);
      return { status: 200, body: { data: taskItem(ctx, fresh, await membersLite(ctx, taskPeopleIds([fresh])), await managedProjectIds(ctx)), meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Đổi hạn (AC06)
  app.post("/api/v1/tasks/:id/due", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks/:id/due", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ due_at: zIso, reason: z.string().trim().max(1000).nullable().optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const t = await loadTask(ctx, (req.params as { id: string }).id);
      const managed = await managedProjectIds(ctx);
      const { isManager } = actorOf(ctx, t, managed);
      if (!isManager) throw new DomainError("SCOPE_DENIED", "Chỉ người giao việc hoặc quản lý dự án được đổi hạn");
      if (["done", "cancelled"].includes(t.status)) throw new DomainError("CONFLICT", "Việc đã kết thúc, không đổi hạn được");
      const newDue = new Date(body.due_at).toISOString();
      const denied = dueChangeDenied({ reason: body.reason, new_due_at: newDue, current_due_at: iso(t.due_at) });
      if (denied) throw new DomainError("VALIDATION_FAILED", denied, { fieldErrors: { [denied.includes("lý do") ? "reason" : "due_at"]: denied } });
      if (Date.parse(newDue) <= ctx.now().getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn mới phải sau thời điểm hiện tại", { fieldErrors: { due_at: "Phải ở tương lai" } });
      assertVersion(t.version, body.expected_version, "Công việc");
      const reason = body.reason!.trim();
      const oldDue = iso(t.due_at);
      const audience = await taskAudience(ctx, t);
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        // Giữ hạn gốc: original_due_at chỉ ghi lần đầu, không bao giờ bị ghi đè khi đổi hạn
        const v = await updateTaskVersioned(ctx, q, t.id, t.version, { due_at: newDue, original_due_at: iso(t.original_due_at) ?? oldDue });
        await q.query("INSERT INTO task_due_changes (id, tenant_id, task_id, old_due_at, new_due_at, reason, changed_by, changed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("tdc"), ctx.tenant.id, t.id, oldDue, newDue, reason, ctx.member.id, now]);
        await insertTaskEvent(ctx, q, { task_id: t.id, action: "due_changed", reason, data: { old_due_at: oldDue, new_due_at: newDue, original_due_at: iso(t.original_due_at) ?? oldDue } });
        await ctx.audit(q, { action: "task.due_change", object_type: "task", object_id: t.id, summary: `Đổi hạn ${t.code}`, reason, before: { due_at: oldDue }, after: { due_at: newDue } });
        await ctx.outbox(q, { aggregate_type: "task", aggregate_id: t.id, aggregate_version: v, type: "task.due_changed", payload: { task_id: t.id, old_due_at: oldDue, new_due_at: newDue, original_due_at: iso(t.original_due_at) ?? oldDue } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [t.assignee_member_id, ...(t.collaborator_ids ?? [])].filter(Boolean) as string[], category: "task", kind: "task.due_changed", title: `Đổi hạn việc: ${t.title}`, body: `Hạn mới ${fmtLocal(newDue, ctx.member.timezone)}. Lý do: ${reason}`, link: `/tasks/${t.id}`, object_type: "task", object_id: t.id, actor_member_id: ctx.member.id, dedupe_key: `task.due_changed:${t.id}:v${t.version + 1}`, at: now });
        return v;
      });
      await afterTaskChange(ctx, t, version, audience);
      const fresh = await loadTask(ctx, t.id);
      return { status: 200, body: { data: taskItem(ctx, fresh, await membersLite(ctx, taskPeopleIds([fresh])), managed), meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Checklist
  app.post("/api/v1/tasks/:id/checklist", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks/:id/checklist", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ action: z.enum(["toggle", "add", "remove"]), item_id: z.string().max(40).optional(), done: z.boolean().optional(), text: z.string().trim().min(1).max(300).optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const t = await loadTask(ctx, (req.params as { id: string }).id);
      const managed = await managedProjectIds(ctx);
      const { isManager } = actorOf(ctx, t, managed);
      const me = ctx.member.id;
      if (!(t.assignee_member_id === me || (t.collaborator_ids ?? []).includes(me) || isManager)) throw new DomainError("SCOPE_DENIED", "Bạn không tham gia việc này");
      if (["done", "cancelled"].includes(t.status)) throw new DomainError("CONFLICT", "Việc đã kết thúc, không sửa danh sách kiểm tra được");
      assertVersion(t.version, body.expected_version, "Công việc");
      const list = [...(t.checklist ?? [])];
      let eventData: Record<string, unknown>;
      if (body.action === "add") {
        if (!body.text) throw new DomainError("VALIDATION_FAILED", "Nhập nội dung mục kiểm tra", { fieldErrors: { text: "Bắt buộc" } });
        const nextId = `ck${list.reduce((m, i) => Math.max(m, Number(String(i.id).replace(/\D/g, "")) || 0), 0) + 1}`;
        list.push({ id: nextId, text: body.text, done: false });
        eventData = { text: body.text };
      } else {
        const idx = list.findIndex((i) => i.id === body.item_id);
        if (idx < 0) throw new DomainError("NOT_FOUND", "Không tìm thấy mục kiểm tra");
        if (body.action === "toggle") {
          list[idx] = { ...list[idx], done: body.done ?? !list[idx].done };
          eventData = { item_id: list[idx].id, text: list[idx].text, done: list[idx].done };
        } else {
          eventData = { item_id: list[idx].id, text: list[idx].text, removed: true };
          list.splice(idx, 1);
        }
      }
      const audience = await taskAudience(ctx, t);
      const version = await ctx.tx(async (q) => {
        const v = await updateTaskVersioned(ctx, q, t.id, t.version, { checklist: list }, ["checklist"]);
        await insertTaskEvent(ctx, q, { task_id: t.id, action: body.action === "add" ? "checklist_added" : "checklist_toggled", data: eventData });
        return v;
      });
      await afterTaskChange(ctx, t, version, audience);
      return { status: 200, body: { data: { checklist: list, checklist_progress: checklistProgress(list), version }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Tiêu chí nghiệm thu (người nghiệm thu đánh dấu khi xem xét)
  app.post("/api/v1/tasks/:id/criteria", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks/:id/criteria", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ item_id: z.string().max(40), met: z.boolean(), expected_version: z.number().int() }).parse(req.body ?? {});
      const t = await loadTask(ctx, (req.params as { id: string }).id);
      const reviewer = effectiveReviewer({ reviewer_id: t.reviewer_member_id, created_by: t.created_by });
      if (reviewer !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người nghiệm thu được đánh dấu tiêu chí");
      if (t.assignee_member_id === ctx.member.id) throw new DomainError("SEGREGATION_VIOLATION", "Người làm không tự nghiệm thu việc của mình");
      if (t.status !== "review") throw new DomainError("CONFLICT", "Việc chưa ở trạng thái chờ nghiệm thu");
      assertVersion(t.version, body.expected_version, "Công việc");
      const list = (t.acceptance_criteria ?? []).map((c) => (c.id === body.item_id ? { ...c, met: body.met } : c));
      const item = list.find((c) => c.id === body.item_id);
      if (!item) throw new DomainError("NOT_FOUND", "Không tìm thấy tiêu chí");
      const version = await ctx.tx(async (q) => {
        const v = await updateTaskVersioned(ctx, q, t.id, t.version, { acceptance_criteria: list }, ["acceptance_criteria"]);
        await insertTaskEvent(ctx, q, { task_id: t.id, action: "criteria_checked", data: { item_id: item.id, text: item.text, met: body.met } });
        return v;
      });
      await afterTaskChange(ctx, t, version);
      return { status: 200, body: { data: { acceptance_criteria: list, version }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Minh chứng
  app.post("/api/v1/tasks/:id/evidence", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks/:id/evidence", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ kind: z.enum(["file", "link", "note"]), file_id: z.string().max(80).optional(), url: z.string().trim().max(1000).optional(), note: z.string().trim().max(2000).optional() }).parse(req.body ?? {});
      const t = await loadTask(ctx, (req.params as { id: string }).id);
      const managed = await managedProjectIds(ctx);
      const { isManager } = actorOf(ctx, t, managed);
      const me = ctx.member.id;
      const reviewer = effectiveReviewer({ reviewer_id: t.reviewer_member_id, created_by: t.created_by });
      if (!(t.assignee_member_id === me || (t.collaborator_ids ?? []).includes(me) || isManager || reviewer === me)) throw new DomainError("SCOPE_DENIED", "Bạn không tham gia việc này");
      if (["done", "cancelled"].includes(t.status)) throw new DomainError("CONFLICT", "Việc đã kết thúc, không thêm minh chứng được");
      let file: any = null;
      if (body.kind === "file") {
        if (!body.file_id) throw new DomainError("VALIDATION_FAILED", "Chọn tệp minh chứng", { fieldErrors: { file_id: "Bắt buộc" } });
        file = (await ctx.q<any>("SELECT * FROM files WHERE id = $1", [body.file_id]))[0];
        if (!file || !(await fileReadable(ctx, file))) throw new DomainError("NOT_FOUND", "Không tìm thấy tệp");
        if (["blocked", "revoked", "failed"].includes(file.status)) throw new DomainError(file.status === "blocked" ? "FILE_BLOCKED" : "CONFLICT", "Tệp không dùng được làm minh chứng");
      } else if (body.kind === "link") {
        if (!body.url || !/^https?:\/\//i.test(body.url)) throw new DomainError("VALIDATION_FAILED", "Liên kết phải bắt đầu bằng http:// hoặc https://", { fieldErrors: { url: "Không hợp lệ" } });
      } else if (!body.note) throw new DomainError("VALIDATION_FAILED", "Nhập nội dung ghi chú", { fieldErrors: { note: "Bắt buộc" } });
      const id = newId("tevd");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO task_evidence (id, tenant_id, task_id, kind, file_id, url, note, added_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [id, ctx.tenant.id, t.id, body.kind, file?.id ?? null, body.url ?? null, body.note ?? null, me, now]);
        if (file && !(file.context_type === "task" && file.context_id === t.id)) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,'task',$4,$5,'reference',$6)", [newId("fref"), ctx.tenant.id, file.id, t.id, me, now]);
        await insertTaskEvent(ctx, q, { task_id: t.id, action: "evidence_added", data: { evidence_id: id, kind: body.kind, file_id: file?.id ?? null, name: file?.name ?? null, url: body.url ?? null } });
        await ctx.audit(q, { action: "task.evidence_add", object_type: "task", object_id: t.id, summary: `Thêm minh chứng cho ${t.code}${file ? `: ${file.name}` : ""}` });
      });
      ctx.emit({ to: await taskAudience(ctx, t), type: "task.updated", data: { id: t.id, version: t.version, project_id: t.project_id } });
      return { status: 201, body: { data: { id, kind: body.kind, file: file ? await fileView(ctx, file) : null, url: body.url ?? null, note: body.note ?? null, created_at: now }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/tasks/:id/evidence/:eid/remove", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks/:id/evidence/:eid/remove", async () => {
      const ctx = req.ctx;
      const { id, eid } = req.params as { id: string; eid: string };
      const t = await loadTask(ctx, id);
      const { isManager } = actorOf(ctx, t, await managedProjectIds(ctx));
      const e = (await ctx.q<{ id: string; added_by: string; file_id: string | null; removed_at: Date | null }>("SELECT id, added_by, file_id, removed_at FROM task_evidence WHERE id = $1 AND task_id = $2", [eid, t.id]))[0];
      if (!e || e.removed_at) throw new DomainError("NOT_FOUND");
      if (e.added_by !== ctx.member.id && !isManager) throw new DomainError("SCOPE_DENIED", "Chỉ người thêm minh chứng hoặc người quản lý được gỡ");
      if (["done", "cancelled"].includes(t.status)) throw new DomainError("CONFLICT", "Việc đã kết thúc, minh chứng được giữ nguyên");
      const name = e.file_id ? (await ctx.q<{ name: string }>("SELECT name FROM files WHERE id = $1", [e.file_id]))[0]?.name ?? null : null;
      await ctx.tx(async (q) => {
        await q.query("UPDATE task_evidence SET removed_at = $2 WHERE id = $1", [e.id, ctx.nowIso()]);
        await insertTaskEvent(ctx, q, { task_id: t.id, action: "evidence_removed", data: { evidence_id: e.id, name } });
        await ctx.audit(q, { action: "task.evidence_remove", object_type: "task", object_id: t.id, summary: `Gỡ minh chứng khỏi ${t.code}` });
      });
      ctx.emit({ to: await taskAudience(ctx, t), type: "task.updated", data: { id: t.id, version: t.version, project_id: t.project_id } });
      return { status: 200, body: { data: { id: e.id, removed: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Bình luận
  app.post("/api/v1/tasks/:id/comments", async (req, reply) =>
    withIdempotency(req, reply, "POST /tasks/:id/comments", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ body: z.string().trim().min(1).max(4000) }).parse(req.body ?? {});
      const t = await loadTask(ctx, (req.params as { id: string }).id);
      const id = newId("tcm");
      const now = ctx.nowIso();
      const reviewer = effectiveReviewer({ reviewer_id: t.reviewer_member_id, created_by: t.created_by });
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO task_comments (id, tenant_id, task_id, member_id, body, created_at) VALUES ($1,$2,$3,$4,$5,$6)", [id, ctx.tenant.id, t.id, ctx.member.id, body.body, now]);
        await insertTaskEvent(ctx, q, { task_id: t.id, action: "commented", data: { comment_id: id, excerpt: plainText(body.body, 120) } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [t.assignee_member_id, t.created_by, reviewer, ...(t.collaborator_ids ?? [])].filter(Boolean) as string[], category: "task", kind: "task.commented", title: `${ctx.member.display_name} bình luận: ${t.title}`, body: plainText(body.body, 200), link: `/tasks/${t.id}`, object_type: "task", object_id: t.id, actor_member_id: ctx.member.id, dedupe_key: `task.commented:${id}`, at: now });
      });
      ctx.emit({ to: await taskAudience(ctx, t), type: "task.updated", data: { id: t.id, version: t.version, project_id: t.project_id } });
      const people = await membersLite(ctx, [ctx.member.id]);
      return { status: 201, body: { data: { id, author: lite(people, ctx.member.id), body: body.body, created_at: now }, meta: ctx.meta() } };
    }, { required: true })
  );
}

// ---------------------------------------------------------------- Thẻ task trong chat

/** Thẻ việc theo người xem: trạng thái mới nhất, nút hợp lệ theo vai trò; không có quyền → null. */
export async function resolveTaskCards(ctx: Ctx, ids: string[]): Promise<Map<string, CardView | null>> {
  const out = new Map<string, CardView | null>();
  if (!ids.length) return out;
  const rows = await ctx.q<TaskRow>(`${TASK_SELECT} WHERE t.id = ANY($1)`, [ids]);
  const readable = await readableProjectSet(ctx);
  const managed = await managedProjectIds(ctx);
  const people = await membersLite(ctx, taskPeopleIds(rows));
  const tz = ctx.member.timezone || ctx.tenant.timezone;
  const now = ctx.nowIso();
  for (const id of ids) {
    const t = rows.find((r) => r.id === id);
    if (!t || !taskReadableIn(ctx, t, readable)) {
      out.set(id, null);
      continue;
    }
    const cmds = commandsFor(ctx, t, managed).map((c) => c.key);
    const ep = (c: TaskCommand) => `/api/v1/tasks/${t.id}/commands/${c}`;
    const actions: CardAction[] = [];
    if (cmds.includes("accept")) actions.push({ key: "accept", label: "Nhận việc", tone: "primary", method: "POST", endpoint: ep("accept") });
    if (cmds.includes("start")) actions.push({ key: "start", label: "Bắt đầu", tone: cmds.includes("accept") ? "secondary" : "primary", method: "POST", endpoint: ep("start") });
    const me = ctx.member.id;
    if ((t.assignee_member_id === me || (t.collaborator_ids ?? []).includes(me)) && ["accepted", "in_progress", "blocked"].includes(t.status)) actions.push({ key: "update", label: "Cập nhật", tone: "secondary", method: "POST", endpoint: `/api/v1/tasks/${t.id}/progress`, href: `/tasks/${t.id}?action=update` });
    if (cmds.includes("submit_review")) actions.push({ key: "submit_review", label: "Gửi nghiệm thu", tone: "primary", method: "POST", endpoint: ep("submit_review") });
    if (cmds.includes("approve")) actions.push({ key: "approve", label: "Nghiệm thu đạt", tone: "success", method: "POST", endpoint: ep("approve") });
    if (cmds.includes("request_changes")) actions.push({ key: "request_changes", label: "Yêu cầu sửa", tone: "secondary", method: "POST", endpoint: ep("request_changes"), requires_reason: true });
    actions.push({ key: "open", label: "Mở chi tiết", tone: "secondary", method: "POST", endpoint: `/api/v1/tasks/${t.id}`, href: `/tasks/${t.id}` });
    const due = dueLabel(t.due_at, now, tz, t.status);
    const fields: CardView["fields"] = [
      { label: "Người phụ trách", value: lite(people, t.assignee_member_id)?.display_name ?? "Chưa giao", icon: "user" },
      { label: "Hạn", value: due ? (due.hint && due.hint !== "Hôm nay" && due.hint !== "Ngày mai" ? `${due.text} (${due.hint})` : due.text) : "Chưa có hạn", tone: due?.tone === "danger" ? "danger" : due?.tone === "warning" ? "warning" : undefined, icon: "calendar" }
    ];
    if (t.status === "blocked" && t.blocked_reason) fields.push({ label: "Bị chặn", value: t.blocked_reason, tone: "danger", icon: "flag" });
    const ck = checklistProgress(t.checklist ?? []);
    if (ck.total) fields.push({ label: "Đầu việc", value: `${ck.done}/${ck.total}`, icon: "check" });
    out.set(id, {
      type: "task",
      object_id: t.id,
      version: Number(t.version),
      code: t.code,
      title: t.title,
      subtitle: t.project_name ? `Dự án: ${t.project_name}` : null,
      status: t.status,
      status_label: TASK_STATUS_LABELS[t.status],
      status_tone: STATUS_TONE[t.status],
      owner: lite(people, t.assignee_member_id),
      fields,
      progress: ["done", "cancelled", "draft"].includes(t.status) ? null : { value: Number(t.progress ?? 0), label: `Tiến độ ${t.progress ?? 0}%` },
      notice: t.status === "declined" && t.decline_reason ? `Từ chối nhận: ${t.decline_reason}` : PRIORITY_LABELS[t.priority] && t.priority !== "medium" ? `Độ ưu tiên: ${PRIORITY_LABELS[t.priority]}` : null,
      actions,
      link: `/tasks/${t.id}`
    });
  }
  return out;
}

registerCardResolver("task", resolveTaskCards);

// ---------------------------------------------------------------- Nhắc việc quá hạn

/**
 * Mỗi việc quá hạn được nhắc người làm tối đa một lần mỗi ngày (dedupe_key theo ngày). Giờ yên lặng/tập trung:
 * notify vẫn tạo thông báo trong ứng dụng nhưng hoãn kênh đẩy (suppressed_reason).
 */
export async function remindOverdueTasks(deps: { db: import("@taki/db").Db; clock: { nowIso(): string } }) {
  const now = deps.clock.nowIso();
  const tenants = (await deps.db.system.query<{ id: string; timezone: string }>("SELECT id, timezone FROM tenants WHERE status = 'active'")).rows;
  let sent = 0;
  for (const tn of tenants) {
    const today = localParts(now, tn.timezone || "Asia/Ho_Chi_Minh").date;
    await deps.db.tenantTx(tn.id, async (q) => {
      const rows = (await q.query<{ id: string; code: string; title: string; assignee_member_id: string; due_at: Date }>(
        `SELECT t.id, t.code, t.title, t.assignee_member_id, t.due_at FROM tasks t
         WHERE t.status IN ('assigned','accepted','in_progress','blocked') AND t.due_at < $1 AND t.assignee_member_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.member_id = t.assignee_member_id AND n.dedupe_key = 'task.overdue:' || t.id || ':' || $2)
         ORDER BY t.due_at LIMIT 200`,
        [now, today]
      )).rows;
      for (const r of rows) {
        const days = Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${localParts(iso(r.due_at)!, tn.timezone || "Asia/Ho_Chi_Minh").date}T00:00:00Z`)) / 86_400_000));
        const ids = await notify(q, { tenant_id: tn.id, member_ids: [r.assignee_member_id], category: "task", kind: "task.overdue", title: `Việc quá hạn${days ? ` ${days} ngày` : ""}: ${r.title}`, body: `${r.code} · cập nhật tiến độ hoặc đề nghị đổi hạn kèm lý do`, link: `/tasks/${r.id}`, object_type: "task", object_id: r.id, actor_member_id: null, dedupe_key: `task.overdue:${r.id}:${today}`, at: now });
        sent += ids.length;
      }
    });
  }
  return sent;
}

registerSchedulerTick(async (deps) => {
  await remindOverdueTasks(deps);
});
