/**
 * Dự án và bảng Kanban (đặc tả mục 9, M18): danh sách dự án đọc được + tiến độ, tạo dự án, header dự án, bảng cột trạng thái
 * có bộ lọc, kéo thả ánh xạ sang lệnh (không vượt luật chuyển trạng thái và quyền), thành viên, cài đặt, gắn sao, tệp minh chứng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { fold, taskCommandDenied, type TaskCommand, type TaskStatus } from "@taki/domain";
import type { Ctx } from "../../context";
import { dateStr, iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { fileReadable, readableProjectIds } from "../../lib/access";
import { notify } from "../../lib/notify";
import { fileView } from "../files";
import type { ServerDeps } from "../../server";
import { TASK_SELECT, actorOf, assertActiveMembers, managedProjectIds, runTaskCommand, taskItem, taskPeopleIds, type TaskRow } from "./g3-shared";

export const BOARD_COLUMNS: { key: string; label: string; statuses: TaskStatus[]; optional?: boolean }[] = [
  { key: "draft", label: "Nháp", statuses: ["draft"], optional: true },
  { key: "assigned", label: "Đã giao", statuses: ["assigned", "accepted"] },
  { key: "in_progress", label: "Đang làm", statuses: ["in_progress"] },
  { key: "blocked", label: "Bị chặn", statuses: ["blocked"] },
  { key: "review", label: "Chờ nghiệm thu", statuses: ["review"] },
  { key: "done", label: "Hoàn thành", statuses: ["done"] },
  { key: "declined", label: "Từ chối nhận", statuses: ["declined"], optional: true }
];

/** Kéo thả sang cột → lệnh tương ứng (null = không có đường chuyển hợp lệ). */
export function moveCommand(from: TaskStatus, toColumn: string): TaskCommand | null {
  switch (toColumn) {
    case "assigned":
      return from === "draft" || from === "declined" ? "assign" : null;
    case "in_progress":
      return from === "assigned" || from === "accepted" ? "start" : from === "blocked" ? "unblock" : from === "review" ? "request_changes" : from === "done" ? "reopen" : null;
    case "blocked":
      return from === "blocked" ? null : "block";
    case "review":
      return from === "review" ? null : "submit_review";
    case "done":
      return from === "done" ? null : from === "review" ? "approve" : "complete";
    case "declined":
      return from === "assigned" ? "decline" : null;
    default:
      return null;
  }
}

interface ProjectRow {
  id: string; code: string; name: string; description: string | null; department_id: string | null; department_name: string | null; owner_member_id: string;
  start_date: Date | string | null; end_date: Date | string | null; status: string; allow_direct_complete: boolean; visibility: string; task_prefix: string; color: string | null;
  conversation_id: string | null; created_at: Date; updated_at: Date; version: number; member_count: number; starred: boolean | null; my_role: string | null;
}

async function loadProject(ctx: Ctx, id: string): Promise<{ p: ProjectRow; role: string; canManage: boolean }> {
  const rp = (await readableProjectIds(ctx)).find((r) => r.id === id);
  if (!rp) throw new DomainError("NOT_FOUND");
  const p = (await ctx.q<ProjectRow>(
    `SELECT p.*, d.name AS department_name, (SELECT count(*)::int FROM project_members x WHERE x.project_id = p.id) AS member_count, pm.starred, pm.role AS my_role
     FROM projects p LEFT JOIN departments d ON d.id = p.department_id LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.member_id = $2 WHERE p.id = $1`,
    [id, ctx.member.id]
  ))[0];
  if (!p) throw new DomainError("NOT_FOUND");
  const canManage = p.owner_member_id === ctx.member.id || rp.role === "manager";
  return { p, role: rp.role, canManage };
}

interface ProjectStats { total: number; done: number; progress: number | null; overdue: number; by_status: Record<string, number> }

async function projectStats(ctx: Ctx, ids: string[]): Promise<Map<string, ProjectStats>> {
  const out = new Map<string, ProjectStats>();
  if (!ids.length) return out;
  const rows = await ctx.q<{ project_id: string; status: string; n: number; psum: number; overdue: number }>(
    `SELECT project_id, status, count(*)::int AS n, COALESCE(sum(CASE WHEN status = 'done' THEN 100 ELSE progress END), 0)::int AS psum,
       count(*) FILTER (WHERE due_at < $2 AND status IN ('assigned','accepted','in_progress','blocked'))::int AS overdue
     FROM tasks WHERE project_id = ANY($1) AND status NOT IN ('draft','cancelled') GROUP BY project_id, status`,
    [ids, ctx.nowIso()]
  );
  for (const id of ids) {
    const rs = rows.filter((r) => r.project_id === id);
    const total = rs.reduce((s, r) => s + r.n, 0);
    const psum = rs.reduce((s, r) => s + r.psum, 0);
    out.set(id, {
      total,
      done: rs.find((r) => r.status === "done")?.n ?? 0,
      // Tiến độ dự án = trung bình tiến độ các việc chưa huỷ (việc hoàn thành tính 100%); không có việc → null
      progress: total ? Math.round(psum / total) : null,
      overdue: rs.reduce((s, r) => s + r.overdue, 0),
      by_status: Object.fromEntries(rs.map((r) => [r.status, r.n]))
    });
  }
  return out;
}

function projectView(p: ProjectRow, stats: ProjectStats | undefined, owner: unknown, role: string, canManage: boolean) {
  return {
    id: p.id, code: p.code, name: p.name, description: p.description, department: p.department_id ? { id: p.department_id, name: p.department_name } : null, owner,
    start_date: dateStr(p.start_date), end_date: dateStr(p.end_date), status: p.status, allow_direct_complete: p.allow_direct_complete, visibility: p.visibility, task_prefix: p.task_prefix,
    color: p.color, conversation_id: p.conversation_id, member_count: Number(p.member_count ?? 0), starred: Boolean(p.starred), my_role: p.my_role ?? role, is_member: Boolean(p.my_role), can_manage: canManage,
    progress: stats?.progress ?? null, counts: { total: stats?.total ?? 0, done: stats?.done ?? 0, overdue: stats?.overdue ?? 0, by_status: stats?.by_status ?? {} }, version: Number(p.version)
  };
}

const zProjectCreate = z.strictObject({
  name: z.string().trim().min(3).max(160),
  code: z.string().trim().min(2).max(16).regex(/^[A-Z0-9]+$/, "Mã dự án chỉ gồm chữ in hoa và số"),
  task_prefix: z.string().trim().min(2).max(6).regex(/^[A-Z]+$/, "Tiền tố mã việc chỉ gồm chữ in hoa"),
  description: z.string().trim().max(4000).nullable().optional(),
  department_id: z.string().max(40).nullable().optional(),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  allow_direct_complete: z.boolean().optional(),
  visibility: z.enum(["members", "department", "company"]).optional(),
  member_ids: z.array(z.string().max(80)).max(100).optional(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().optional()
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/projects", async (req, reply) => {
    const ctx = req.ctx;
    const qp = z.object({ q: z.string().max(120).optional(), status: z.enum(["active", "completed", "archived", "all"]).optional() }).parse(req.query ?? {});
    const readable = await readableProjectIds(ctx);
    const ids = readable.map((r) => r.id);
    const params: unknown[] = [ids, ctx.member.id];
    let where = "WHERE p.id = ANY($1)";
    if ((qp.status ?? "active") !== "all") where += ` AND p.status = $${params.push(qp.status ?? "active")}`;
    const rows = ids.length
      ? await ctx.q<ProjectRow>(`SELECT p.*, d.name AS department_name, (SELECT count(*)::int FROM project_members x WHERE x.project_id = p.id) AS member_count, pm.starred, pm.role AS my_role
           FROM projects p LEFT JOIN departments d ON d.id = p.department_id LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.member_id = $2 ${where} ORDER BY pm.starred DESC NULLS LAST, p.name`, params)
      : [];
    const filtered = qp.q?.trim() ? rows.filter((r) => fold(`${r.name} ${r.code}`).includes(fold(qp.q!))) : rows;
    const stats = await projectStats(ctx, filtered.map((r) => r.id));
    const people = await membersLite(ctx, filtered.map((r) => r.owner_member_id));
    const managed = await managedProjectIds(ctx);
    return sendOk(reply, { items: filtered.map((p) => projectView(p, stats.get(p.id), lite(people, p.owner_member_id), readable.find((r) => r.id === p.id)?.role ?? "viewer", managed.has(p.id))), can_create: ctx.has("project.create") }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/projects", async (req, reply) =>
    withIdempotency(req, reply, "POST /projects", async () => {
      const ctx = req.ctx;
      ctx.require("project.create");
      const body = zProjectCreate.parse(req.body ?? {});
      if (body.start_date && body.end_date && body.end_date < body.start_date) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc phải sau ngày bắt đầu", { fieldErrors: { end_date: "Sau ngày bắt đầu" } });
      const dup = await ctx.q<{ code: string; task_prefix: string }>("SELECT code, task_prefix FROM projects WHERE code = $1 OR task_prefix = $2", [body.code, body.task_prefix]);
      if (dup.some((d) => d.code === body.code)) throw new DomainError("CONFLICT", "Mã dự án đã được dùng", { fieldErrors: { code: "Đã tồn tại" } });
      if (dup.some((d) => d.task_prefix === body.task_prefix)) throw new DomainError("CONFLICT", "Tiền tố mã việc đã được dùng cho dự án khác", { fieldErrors: { task_prefix: "Đã tồn tại" } });
      if (body.department_id && !(await ctx.q("SELECT 1 FROM departments WHERE id = $1", [body.department_id])).length) throw new DomainError("VALIDATION_FAILED", "Phòng ban không tồn tại", { fieldErrors: { department_id: "Không hợp lệ" } });
      const members = [...new Set((body.member_ids ?? []).filter((m) => m !== ctx.member.id))];
      await assertActiveMembers(ctx, members, "member_ids");
      const guests = members.length ? await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = ANY($1) AND kind = 'guest'", [members]) : [];
      if (guests.length) throw new DomainError("VALIDATION_FAILED", "Khách không được thêm làm thành viên dự án; giao việc trực tiếp cho khách khi cần", { fieldErrors: { member_ids: "Có khách" } });
      const id = `prj_${body.code.toLowerCase()}_${Date.now().toString(36).slice(-4)}`;
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO projects (id, tenant_id, code, name, description, department_id, owner_member_id, start_date, end_date, status, allow_direct_complete, visibility, task_prefix, task_seq, color, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,$11,$12,0,$13,$7,$14,$14,1)`,
          [id, ctx.tenant.id, body.code, body.name, body.description ?? null, body.department_id ?? ctx.member.department_id, ctx.member.id, body.start_date ?? null, body.end_date ?? null, body.allow_direct_complete ?? true, body.visibility ?? "members", body.task_prefix, body.color ?? null, now]
        );
        await q.query("INSERT INTO project_members (tenant_id, project_id, member_id, role, starred, added_at) VALUES ($1,$2,$3,'manager',false,$4)", [ctx.tenant.id, id, ctx.member.id, now]);
        for (const m of members) await q.query("INSERT INTO project_members (tenant_id, project_id, member_id, role, starred, added_at) VALUES ($1,$2,$3,'member',false,$4)", [ctx.tenant.id, id, m, now]);
        await ctx.audit(q, { action: "project.create", object_type: "project", object_id: id, summary: `Tạo dự án ${body.name}` });
        await ctx.outbox(q, { aggregate_type: "project", aggregate_id: id, type: "project.created", payload: { project_id: id } });
        if (members.length) await notify(q, { tenant_id: ctx.tenant.id, member_ids: members, category: "task", kind: "project.member_added", title: `${ctx.member.display_name} thêm bạn vào dự án ${body.name}`, link: `/projects/${id}`, object_type: "project", object_id: id, actor_member_id: ctx.member.id, at: now });
      });
      const { p, role, canManage } = await loadProject(ctx, id);
      const people = await membersLite(ctx, [p.owner_member_id]);
      return { status: 201, body: { data: projectView(p, (await projectStats(ctx, [id])).get(id), lite(people, p.owner_member_id), role, canManage), meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/projects/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { p, role, canManage } = await loadProject(ctx, (req.params as { id: string }).id);
    const people = await membersLite(ctx, [p.owner_member_id]);
    return sendOk(reply, projectView(p, (await projectStats(ctx, [p.id])).get(p.id), lite(people, p.owner_member_id), role, canManage), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.patch("/api/v1/projects/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /projects/:id", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        expected_version: z.number().int(),
        name: z.string().trim().min(3).max(160).optional(),
        description: z.string().trim().max(4000).nullable().optional(),
        start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        allow_direct_complete: z.boolean().optional(),
        visibility: z.enum(["members", "department", "company"]).optional(),
        status: z.enum(["active", "completed", "archived"]).optional()
      }).parse(req.body ?? {});
      const { p, canManage } = await loadProject(ctx, (req.params as { id: string }).id);
      if (!canManage) throw new DomainError("SCOPE_DENIED", "Chỉ quản lý dự án được đổi cài đặt");
      assertVersion(p.version, body.expected_version, "Dự án");
      const set: Record<string, unknown> = {};
      for (const k of ["name", "description", "start_date", "end_date", "allow_direct_complete", "visibility", "status"] as const) if (body[k] !== undefined) set[k] = body[k];
      if (!Object.keys(set).length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi");
      const start = (set.start_date as string | undefined) ?? dateStr(p.start_date);
      const end = (set.end_date as string | undefined) ?? dateStr(p.end_date);
      if (start && end && end < start) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc phải sau ngày bắt đầu", { fieldErrors: { end_date: "Sau ngày bắt đầu" } });
      const cols = Object.keys(set);
      const params: unknown[] = [p.id, p.version, ctx.nowIso(), ...cols.map((c) => set[c])];
      const version = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>(`UPDATE projects SET ${cols.map((c, i) => `${c} = $${i + 4}`).join(", ")}, version = version + 1, updated_at = $3 WHERE id = $1 AND version = $2 RETURNING version`, params);
        if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Dự án vừa được người khác cập nhật");
        await ctx.audit(q, { action: "project.update", object_type: "project", object_id: p.id, summary: `Cập nhật cài đặt dự án ${p.name}`, before: Object.fromEntries(cols.map((c) => [c, (p as any)[c]])), after: set });
        return Number(r.rows[0].version);
      });
      const members = await ctx.q<{ member_id: string }>("SELECT member_id FROM project_members WHERE project_id = $1", [p.id]);
      ctx.emit({ to: members.map((m) => m.member_id), type: "task.updated", data: { project_id: p.id, version } });
      const fresh = await loadProject(ctx, p.id);
      const people = await membersLite(ctx, [fresh.p.owner_member_id]);
      return { status: 200, body: { data: projectView(fresh.p, (await projectStats(ctx, [p.id])).get(p.id), lite(people, fresh.p.owner_member_id), fresh.role, fresh.canManage), meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Bảng Kanban
  app.get("/api/v1/projects/:id/board", async (req, reply) => {
    const ctx = req.ctx;
    const qp = z.object({ assignee: z.string().max(80).optional(), priority: z.enum(["low", "medium", "high", "urgent"]).optional(), q: z.string().max(120).optional(), overdue: z.enum(["1"]).optional() }).parse(req.query ?? {});
    const { p, canManage } = await loadProject(ctx, (req.params as { id: string }).id);
    const params: unknown[] = [p.id, ctx.member.id];
    let where = "WHERE t.project_id = $1 AND t.status <> 'cancelled' AND (t.status <> 'draft' OR t.created_by = $2)";
    if (qp.assignee) where += ` AND t.assignee_member_id = $${params.push(qp.assignee)}`;
    if (qp.priority) where += ` AND t.priority = $${params.push(qp.priority)}`;
    if (qp.q?.trim()) where += ` AND t.search_text LIKE $${params.push(`%${fold(qp.q)}%`)}`;
    if (qp.overdue) where += ` AND t.due_at < $${params.push(ctx.nowIso())} AND t.status IN ('assigned','accepted','in_progress','blocked')`;
    const rows = await ctx.q<TaskRow>(`${TASK_SELECT} ${where} ORDER BY t.kanban_rank ASC, t.due_at ASC NULLS LAST`, params);
    const managed = await managedProjectIds(ctx);
    const people = await membersLite(ctx, taskPeopleIds(rows));
    const items = rows.map((t) => {
      const { view, actor } = actorOf(ctx, t, managed);
      const moves = BOARD_COLUMNS.filter((c) => !c.statuses.includes(t.status)).flatMap((c) => {
        const cmd = moveCommand(t.status, c.key);
        if (!cmd) return [];
        return taskCommandDenied(view, cmd, actor) === null ? [{ to: c.key, command: cmd, requires_reason: ["decline", "request_changes", "reopen"].includes(cmd), requires_blocked: cmd === "block" }] : [];
      });
      return { ...taskItem(ctx, t, people, managed), moves };
    });
    const columns = BOARD_COLUMNS.map((c) => ({ key: c.key, label: c.label, items: items.filter((i) => c.statuses.includes(i.status)) }))
      .filter((c) => !BOARD_COLUMNS.find((b) => b.key === c.key)!.optional || c.items.length)
      .map((c) => ({ ...c, count: c.items.length }));
    const memberRows = await ctx.q<{ member_id: string }>("SELECT member_id FROM project_members WHERE project_id = $1", [p.id]);
    const assignees = await membersLite(ctx, [...memberRows.map((m) => m.member_id), ...rows.map((r) => r.assignee_member_id)]);
    const cancelled = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM tasks WHERE project_id = $1 AND status = 'cancelled'", [p.id]))[0]?.n ?? 0;
    return sendOk(reply, { project_id: p.id, columns, total: items.length, cancelled_count: cancelled, assignees: [...assignees.values()], can_create: p.status === "active" && Boolean(p.my_role), can_manage: canManage, now: ctx.nowIso() }, ctx.meta({ as_of: ctx.nowIso(), warnings: cancelled ? [`${cancelled} việc đã huỷ không hiển thị trên bảng`] : [] }));
  });

  /** Kéo thả: ánh xạ cột đích sang lệnh, kiểm tra quyền + điều kiện chuyển như bấm nút (không vượt luật). */
  app.post("/api/v1/projects/:id/board/move", async (req, reply) =>
    withIdempotency(req, reply, "POST /projects/:id/board/move", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({
        task_id: z.string().max(80),
        to_status: z.enum(["draft", "assigned", "in_progress", "blocked", "review", "done", "declined"]),
        expected_version: z.number().int(),
        reason: z.string().trim().max(1000).nullable().optional(),
        blocked: z.strictObject({ reason: z.string().trim().max(500), helper_member_id: z.string().max(80), eta: z.string().max(10) }).nullable().optional()
      }).parse(req.body ?? {});
      const { p } = await loadProject(ctx, (req.params as { id: string }).id);
      const t = (await ctx.q<{ project_id: string | null; status: TaskStatus }>("SELECT project_id, status FROM tasks WHERE id = $1", [body.task_id]))[0];
      if (!t || t.project_id !== p.id) throw new DomainError("NOT_FOUND");
      const col = BOARD_COLUMNS.find((c) => c.key === body.to_status)!;
      if (col.statuses.includes(t.status)) throw new DomainError("CONFLICT", `Việc đã ở cột "${col.label}"`);
      const cmd = moveCommand(t.status, body.to_status);
      if (!cmd) throw new DomainError("CONFLICT", `Không chuyển trực tiếp sang cột "${col.label}" từ trạng thái hiện tại`, { context: { from: t.status, to: body.to_status } });
      const data = await runTaskCommand(ctx, body.task_id, cmd, { expected_version: body.expected_version, reason: body.reason ?? null, blocked: body.blocked ?? null });
      return { status: 200, body: { data: { ...data, command: cmd }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ------------------------------------------------------------ Thành viên
  app.get("/api/v1/projects/:id/members", async (req, reply) => {
    const ctx = req.ctx;
    const { p, canManage } = await loadProject(ctx, (req.params as { id: string }).id);
    const rows = await ctx.q<{ member_id: string; role: string; added_at: Date; open_count: number; overdue_count: number; est_hours: string | null; unestimated: number }>(
      `SELECT pm.member_id, pm.role, pm.added_at,
         (SELECT count(*)::int FROM tasks t WHERE t.project_id = pm.project_id AND t.assignee_member_id = pm.member_id AND t.status IN ('assigned','accepted','in_progress','blocked','review')) AS open_count,
         (SELECT count(*)::int FROM tasks t WHERE t.project_id = pm.project_id AND t.assignee_member_id = pm.member_id AND t.status IN ('assigned','accepted','in_progress','blocked') AND t.due_at < $2) AS overdue_count,
         (SELECT sum(t.estimate_hours) FROM tasks t WHERE t.project_id = pm.project_id AND t.assignee_member_id = pm.member_id AND t.status IN ('assigned','accepted','in_progress','blocked','review')) AS est_hours,
         (SELECT count(*)::int FROM tasks t WHERE t.project_id = pm.project_id AND t.assignee_member_id = pm.member_id AND t.status IN ('assigned','accepted','in_progress','blocked','review') AND t.estimate_hours IS NULL) AS unestimated
       FROM project_members pm WHERE pm.project_id = $1 ORDER BY (pm.role = 'manager') DESC, pm.added_at`,
      [p.id, ctx.nowIso()]
    );
    const people = await membersLite(ctx, rows.map((r) => r.member_id));
    return sendOk(reply, {
      items: rows.map((r) => ({
        member: lite(people, r.member_id), role: r.role, is_owner: r.member_id === p.owner_member_id, added_at: iso(r.added_at), open_count: r.open_count, overdue_count: r.overdue_count,
        // Chưa ước lượng hết thì không quy thành giờ (đặc tả mục 12: chỉ hiển thị số việc)
        estimate_hours: r.unestimated ? null : r.est_hours === null ? 0 : Number(r.est_hours), estimate_note: r.unestimated ? `${r.unestimated} việc chưa ước lượng` : null
      })),
      can_manage: canManage
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/projects/:id/members", async (req, reply) =>
    withIdempotency(req, reply, "POST /projects/:id/members", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ member_id: z.string().max(80), role: z.enum(["manager", "member", "viewer"]) }).parse(req.body ?? {});
      const { p, canManage } = await loadProject(ctx, (req.params as { id: string }).id);
      if (!canManage) throw new DomainError("SCOPE_DENIED", "Chỉ quản lý dự án được thêm thành viên");
      await assertActiveMembers(ctx, [body.member_id], "member_id");
      const m = (await ctx.q<{ kind: string }>("SELECT kind FROM members WHERE id = $1", [body.member_id]))[0];
      if (m?.kind === "guest") throw new DomainError("VALIDATION_FAILED", "Khách không được thêm làm thành viên dự án; giao việc trực tiếp cho khách khi cần", { fieldErrors: { member_id: "Là khách" } });
      if (body.member_id === p.owner_member_id && body.role !== "manager") throw new DomainError("CONFLICT", "Chủ dự án luôn là quản lý");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO project_members (tenant_id, project_id, member_id, role, starred, added_at) VALUES ($1,$2,$3,$4,false,$5) ON CONFLICT (project_id, member_id) DO UPDATE SET role = EXCLUDED.role", [ctx.tenant.id, p.id, body.member_id, body.role, now]);
        await ctx.audit(q, { action: "project.member_set", object_type: "project", object_id: p.id, summary: `Đặt vai trò ${body.role} cho thành viên dự án ${p.name}` });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [body.member_id], category: "task", kind: "project.member_added", title: `${ctx.member.display_name} thêm bạn vào dự án ${p.name}`, link: `/projects/${p.id}`, object_type: "project", object_id: p.id, actor_member_id: ctx.member.id, at: now });
      });
      ctx.emit({ to: [body.member_id], type: "task.updated", data: { project_id: p.id } });
      return { status: 200, body: { data: { project_id: p.id, member_id: body.member_id, role: body.role }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/projects/:id/members/:mid/remove", async (req, reply) =>
    withIdempotency(req, reply, "POST /projects/:id/members/:mid/remove", async () => {
      const ctx = req.ctx;
      const { id, mid } = req.params as { id: string; mid: string };
      const { p, canManage } = await loadProject(ctx, id);
      if (!canManage) throw new DomainError("SCOPE_DENIED", "Chỉ quản lý dự án được gỡ thành viên");
      if (mid === p.owner_member_id) throw new DomainError("OWNER_TRANSFER_REQUIRED", "Không gỡ chủ dự án");
      const open = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM tasks WHERE project_id = $1 AND assignee_member_id = $2 AND status IN ('assigned','accepted','in_progress','blocked','review')", [p.id, mid]))[0]?.n ?? 0;
      if (open) throw new DomainError("CONFLICT", `Thành viên còn ${open} việc đang mở trong dự án: chuyển người làm trước khi gỡ`);
      await ctx.tx(async (q) => {
        await q.query("DELETE FROM project_members WHERE project_id = $1 AND member_id = $2", [p.id, mid]);
        await ctx.audit(q, { action: "project.member_remove", object_type: "project", object_id: p.id, summary: `Gỡ thành viên khỏi dự án ${p.name}` });
      });
      return { status: 200, body: { data: { project_id: p.id, member_id: mid, removed: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/projects/:id/star", async (req, reply) =>
    withIdempotency(req, reply, "POST /projects/:id/star", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ starred: z.boolean() }).parse(req.body ?? {});
      const { p } = await loadProject(ctx, (req.params as { id: string }).id);
      if (!p.my_role) throw new DomainError("CONFLICT", "Chỉ thành viên dự án được gắn sao");
      await ctx.tx((q) => q.query("UPDATE project_members SET starred = $3 WHERE project_id = $1 AND member_id = $2", [p.id, ctx.member.id, body.starred]));
      return { status: 200, body: { data: { project_id: p.id, starred: body.starred }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tệp minh chứng của các việc trong dự án (chỉ tệp người xem đọc được). */
  app.get("/api/v1/projects/:id/files", async (req, reply) => {
    const ctx = req.ctx;
    const { p } = await loadProject(ctx, (req.params as { id: string }).id);
    const rows = await ctx.q<any>(
      `SELECT f.*, e.task_id, t.code AS task_code, t.title AS task_title, e.created_at AS attached_at FROM task_evidence e JOIN tasks t ON t.id = e.task_id JOIN files f ON f.id = e.file_id
       WHERE t.project_id = $1 AND e.removed_at IS NULL AND (t.status <> 'draft' OR t.created_by = $2) ORDER BY e.created_at DESC LIMIT 200`,
      [p.id, ctx.member.id]
    );
    const items = [];
    for (const r of rows) if (await fileReadable(ctx, r)) items.push({ file: await fileView(ctx, r), task: { id: r.task_id, code: r.task_code, title: r.task_title }, attached_at: iso(r.attached_at) });
    return sendOk(reply, { items }, ctx.meta({ as_of: ctx.nowIso() }));
  });
}
