/**
 * G6 · M26: hiệu suất và tải đội nhóm. Chỉ dựa trên công việc (hạn gốc, nghiệm thu, ước lượng) và năng lực khả dụng đã xác nhận.
 * - Tỷ lệ đúng hạn theo onTimeRate (domain/kpi.ts): luôn kèm mẫu số, kỳ đo, việc loại trừ và việc đến hạn chưa xong.
 * - Tải công việc theo workload(): chưa có ước lượng hoặc năng lực → chỉ số việc + lý do, không quy ra phần trăm.
 * - performance.team: phòng mình làm trưởng (chi tiết từng người); performance.org_trends: các phòng khác ở mức tổng hợp.
 * Không dùng số tin nhắn, giờ online hay camera.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, onTimeRate, workload } from "@taki/domain";
import type { Ctx } from "../../context";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { objectReadable, readableProjectIds, taskVisibilitySql } from "../../lib/access";
import { notify } from "../../lib/notify";
import { NO_SURVEILLANCE_NOTE, dateStr, denyGuest, iso, listPeriods, memberPeriodScore, numOrNull, periodWindow, pickPeriod, previousPeriod, type PeriodRow } from "./g6-shared";

interface DeptScope { id: string; code: string; name: string; head_member_id: string | null; mode: "detail" | "aggregate" }
interface TaskRow { id: string; code: string; title: string; status: string; assignee_member_id: string | null; project_id: string | null; original_due_at: unknown; due_at: unknown; completed_at: unknown; estimate_hours: unknown; reopened_count: number; blocked_reason: string | null }

const TASK_STATUS_LABEL: Record<string, string> = { draft: "Nháp", assigned: "Đã giao", declined: "Từ chối nhận", accepted: "Đã nhận", in_progress: "Đang làm", blocked: "Bị chặn", review: "Chờ nghiệm thu", done: "Hoàn thành", cancelled: "Đã huỷ" };
const BLOCKER_STATUS_LABEL: Record<string, string> = { open: "Chưa xử lý", in_progress: "Đang xử lý", resolved: "Đã xử lý" };
const OPEN = new Set(["assigned", "declined", "accepted", "in_progress", "blocked", "review"]);

/** Phòng ban người xem được xem hiệu suất: phòng mình làm trưởng (chi tiết) + phòng khác ở mức tổng hợp nếu có performance.org_trends. */
async function teamScope(ctx: Ctx): Promise<DeptScope[]> {
  denyGuest(ctx);
  ctx.requireAny("performance.team", "performance.org_trends");
  const deps = await ctx.q<{ id: string; code: string; name: string; head_member_id: string | null }>("SELECT id, code, name, head_member_id FROM departments ORDER BY code");
  const out: DeptScope[] = [];
  for (const d of deps) {
    if (d.head_member_id === ctx.member.id && ctx.has("performance.team")) out.push({ ...d, mode: "detail" });
    else if (ctx.has("performance.org_trends")) out.push({ ...d, mode: "aggregate" });
  }
  return out.sort((a, b) => (a.mode === b.mode ? 0 : a.mode === "detail" ? -1 : 1));
}

function pickDept(scope: DeptScope[], id: string | undefined): DeptScope {
  const d = id ? scope.find((x) => x.id === id) : scope[0];
  if (!d) throw new DomainError("NOT_FOUND");
  return d;
}

async function deptMembers(ctx: Ctx, deptId: string): Promise<string[]> {
  return (await ctx.q<{ id: string }>("SELECT id FROM members WHERE department_id = $1 AND status = 'active' AND kind = 'employee' ORDER BY display_name", [deptId])).map((r) => r.id);
}

async function loadTasks(ctx: Ctx, memberIds: string[]): Promise<TaskRow[]> {
  if (!memberIds.length) return [];
  return ctx.q<TaskRow>("SELECT id, code, title, status, assignee_member_id, project_id, original_due_at, due_at, completed_at, estimate_hours, reopened_count, blocked_reason FROM tasks WHERE assignee_member_id = ANY($1)", [memberIds]);
}

function within(v: unknown, w: { from: string; to: string }): boolean {
  const s = iso(v);
  return Boolean(s && s >= w.from && s < w.to);
}

/** Việc thuộc kỳ: không nháp/không huỷ, có hạn hiện hành trong kỳ hoặc được nghiệm thu trong kỳ. */
function periodSet(tasks: TaskRow[], w: { from: string; to: string }): TaskRow[] {
  return tasks.filter((t) => t.status !== "cancelled" && t.status !== "draft" && (within(t.due_at, w) || (t.status === "done" && within(t.completed_at, w))));
}

function bucketOf(t: TaskRow, asOf: string): "done" | "overdue" | "blocked" | "in_progress" | "pending" {
  if (t.status === "done") return "done";
  const due = iso(t.due_at);
  if (due && due < asOf) return "overdue";
  if (t.status === "blocked") return "blocked";
  if (["accepted", "in_progress", "review"].includes(t.status)) return "in_progress";
  return "pending";
}

function stats(tasks: TaskRow[], p: PeriodRow, tz: string, now: string) {
  const w = periodWindow(p, tz);
  const asOf = now < w.to ? now : w.to;
  const set = periodSet(tasks, w);
  const completed = set.filter((t) => t.status === "done" && within(t.completed_at, w)).length;
  const overdue = set.filter((t) => bucketOf(t, asOf) === "overdue").length;
  const onTime = onTimeRate(tasks.map((t) => ({ id: t.id, status: t.status, original_due_at: iso(t.original_due_at), due_at: iso(t.due_at), completed_at: iso(t.completed_at), requires_review: true, reopened: Number(t.reopened_count ?? 0) > 0 })), { from: w.from, to: asOf });
  return { w, asOf, set, completed, overdue, total: set.length, blocked: set.filter((t) => t.status === "blocked").length, onTime };
}

function change(cur: number, prev: number | null): number | null {
  if (prev === null || prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 10000) / 10000;
}

async function readableTaskIds(ctx: Ctx, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const params: unknown[] = [ids];
  const vis = await taskVisibilitySql(ctx, "t", params);
  return new Set((await ctx.q<{ id: string }>(`SELECT t.id FROM tasks t WHERE t.id = ANY($1)${vis}`, params)).map((r) => r.id));
}

async function blockersOf(ctx: Ctx, deptId: string) {
  const rows = await ctx.q<{ id: string; department_id: string | null; title: string; description: string | null; related_type: string | null; related_id: string | null; status: string; owner_member_id: string | null; due_date: unknown; created_by: string; created_at: unknown; resolved_at: unknown; version: number }>(
    "SELECT id, department_id, title, description, related_type, related_id, status, owner_member_id, due_date, created_by, created_at, resolved_at, version FROM blockers WHERE department_id = $1 ORDER BY (status = 'resolved'), due_date NULLS LAST, created_at",
    [deptId]
  );
  const map = await membersLite(ctx, rows.flatMap((r) => [r.owner_member_id, r.created_by]));
  const projIds = rows.filter((r) => r.related_type === "project").map((r) => r.related_id!);
  const projects = projIds.length ? await ctx.q<{ id: string; name: string }>("SELECT id, name FROM projects WHERE id = ANY($1)", [projIds]) : [];
  const taskIds = rows.filter((r) => r.related_type === "task").map((r) => r.related_id!);
  const readable = await readableTaskIds(ctx, taskIds);
  const tasks = taskIds.length ? await ctx.q<{ id: string; code: string; title: string }>("SELECT id, code, title FROM tasks WHERE id = ANY($1)", [taskIds]) : [];
  const today = ctx.today();
  return rows.map((r) => {
    let related: { type: string; id: string; label: string; link: string | null } | null = null;
    if (r.related_type === "project" && r.related_id) related = { type: "project", id: r.related_id, label: projects.find((p) => p.id === r.related_id)?.name ?? "Dự án", link: `/projects/${r.related_id}` };
    if (r.related_type === "task" && r.related_id) {
      const t = tasks.find((x) => x.id === r.related_id);
      related = readable.has(r.related_id) && t ? { type: "task", id: t.id, label: `${t.code} ${t.title}`, link: `/tasks/${t.id}` } : { type: "task", id: r.related_id, label: "Công việc ngoài phạm vi xem", link: null };
    }
    const due = dateStr(r.due_date);
    return {
      id: r.id, title: r.title, description: r.description, related, status: r.status, status_label: BLOCKER_STATUS_LABEL[r.status] ?? r.status,
      overdue: Boolean(due && due < today && r.status !== "resolved"), owner: lite(map, r.owner_member_id), due_date: due, created_by: lite(map, r.created_by), created_at: iso(r.created_at), resolved_at: iso(r.resolved_at), version: r.version
    };
  });
}

/** Phòng mà người dùng được ghi vướng mắc: phòng mình làm trưởng hoặc phòng mình thuộc về. */
async function canWriteDept(ctx: Ctx, deptId: string): Promise<boolean> {
  if (ctx.isGuest) return false;
  if (ctx.member.department_id === deptId) return true;
  return (await ctx.q("SELECT 1 FROM departments WHERE id = $1 AND head_member_id = $2", [deptId, ctx.member.id])).length > 0;
}

export async function registerTeam(app: FastifyInstance) {
  app.get("/api/v1/performance/team", async (req, reply) => {
    const ctx = req.ctx;
    const scope = await teamScope(ctx);
    const q = z.object({ department_id: z.string().max(80).optional(), period: z.string().max(40).optional() }).parse(req.query ?? {});
    const periods = await listPeriods(ctx);
    const p = pickPeriod(periods, q.period, ctx.today());
    const departments = scope.map((d) => ({ id: d.id, code: d.code, name: d.name, mode: d.mode }));
    if (!scope.length) return sendOk(reply, { departments, department: null, period: p, periods: periods.map((x) => ({ code: x.code, label: x.label })) }, ctx.meta());
    const dept = pickDept(scope, q.department_id);
    const detail = dept.mode === "detail";
    const members = await deptMembers(ctx, dept.id);
    const tasks = await loadTasks(ctx, members);
    const tz = ctx.tenant.timezone;
    const now = ctx.nowIso();
    const cur = stats(tasks, p, tz, now);
    const prev = previousPeriod(periods, p);
    const pv = prev ? stats(tasks, prev, tz, now) : null;

    const breakdownKeys = [
      { key: "done", label: "Hoàn thành" },
      { key: "in_progress", label: "Đang thực hiện" },
      { key: "pending", label: "Chờ xử lý" },
      { key: "blocked", label: "Bị chặn" },
      { key: "overdue", label: "Quá hạn" }
    ] as const;
    const breakdown = breakdownKeys.map((b) => {
      const n = cur.set.filter((t) => bucketOf(t, cur.asOf) === b.key).length;
      return { key: b.key, label: b.label, count: n, percent: cur.total ? n / cur.total : null };
    });

    // Tải công việc theo người (chỉ chế độ chi tiết)
    const caps = await ctx.q<{ member_id: string; hours: unknown; confirmed_by: string; confirmed_at: unknown }>("SELECT member_id, hours, confirmed_by, confirmed_at FROM member_capacity WHERE period_id = $1 AND member_id = ANY($2)", [p.id, members]);
    const map = await membersLite(ctx, [...members, dept.head_member_id]);
    const workloadRows = detail
      ? members.map((m) => {
          const mine = cur.set.filter((t) => t.assignee_member_id === m);
          const cap = caps.find((c) => c.member_id === m);
          const w = workload(mine.map((t) => ({ estimate_hours: numOrNull(t.estimate_hours) })), cap ? Number(cap.hours) : null);
          return { member: lite(map, m), count: w.count, open_count: mine.filter((t) => OPEN.has(t.status)).length, overdue_count: mine.filter((t) => bucketOf(t, cur.asOf) === "overdue").length, estimated_hours: w.estimated_hours, capacity_hours: cap ? Number(cap.hours) : null, capacity_confirmed_at: cap ? iso(cap.confirmed_at) : null, percent: w.percent, reason_null: w.percent === null ? w.reason_null : null };
        }).sort((a, b) => b.count - a.count)
      : [];

    // Xu hướng 3 kỳ (đến kỳ đang chọn)
    const idx = periods.findIndex((x) => x.id === p.id);
    const trend = periods.slice(Math.max(0, idx - 2), idx + 1).map((x) => {
      const s = x.id === p.id ? cur : stats(tasks, x, tz, now);
      return { code: x.code, label: x.label, completed: s.completed, overdue: s.overdue, total: s.total, on_time_rate: s.onTime.rate_original, denominator: s.onTime.denominator };
    });

    // Việc đến hạn chưa xong: chỉ hiện mã/tiêu đề việc người xem đọc được
    const readable = await readableTaskIds(ctx, [...cur.onTime.due_not_done, ...cur.onTime.excluded.map((e) => e.id)]);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const dueNotDone = cur.onTime.due_not_done.map((id) => byId.get(id)!).filter(Boolean);

    // Dữ liệu thiếu
    const missing: { key: string; text: string }[] = [];
    const noEstimate = cur.set.filter((t) => numOrNull(t.estimate_hours) === null).length;
    const noDue = tasks.filter((t) => OPEN.has(t.status) && !t.due_at).length;
    const noCap = members.filter((m) => !caps.some((c) => c.member_id === m));
    if (!cur.total) missing.push({ key: "no_tasks", text: "Chưa có việc thuộc kỳ của phòng: các tỷ lệ để trống." });
    if (noEstimate) missing.push({ key: "estimate", text: `${noEstimate} việc trong kỳ chưa ước lượng công sức: tải của người có việc này chỉ hiển thị số việc.` });
    if (noCap.length) missing.push({ key: "capacity", text: detail ? `${noCap.length} thành viên chưa xác nhận năng lực khả dụng: ${noCap.map((m) => lite(map, m)?.display_name).filter(Boolean).join(", ")}.` : `${noCap.length} thành viên chưa xác nhận năng lực khả dụng.` });
    if (noDue) missing.push({ key: "due", text: `${noDue} việc đang mở chưa có hạn: không tính vào tỷ lệ đúng hạn.` });
    if (!cur.onTime.denominator) missing.push({ key: "on_time", text: "Chưa có việc đã nghiệm thu có hạn gốc trong kỳ đo: tỷ lệ đúng hạn để trống." });
    let goalsSummary: { member: ReturnType<typeof lite>; total: number | null; reason_null: string | null }[] = [];
    if (detail) {
      for (const m of members) {
        const s = await memberPeriodScore(ctx, m, p.id);
        goalsSummary.push({ member: lite(map, m), total: s.total, reason_null: s.reason_null });
      }
      const noGoal = goalsSummary.filter((g) => g.total === null && g.reason_null === "Chưa có mục tiêu trong kỳ");
      const lack = goalsSummary.filter((g) => g.total === null && g.reason_null !== "Chưa có mục tiêu trong kỳ");
      if (noGoal.length) missing.push({ key: "goal", text: `${noGoal.length} thành viên chưa có mục tiêu kỳ này: ${noGoal.map((g) => g.member?.display_name).filter(Boolean).join(", ")}.` });
      if (lack.length) missing.push({ key: "kpi", text: `${lack.length} thành viên có KPI chưa đủ dữ liệu (hiển thị Chưa đủ dữ liệu, không coi là 0%): ${lack.map((g) => g.member?.display_name).filter(Boolean).join(", ")}.` });
    } else goalsSummary = [];

    const data = {
      departments,
      department: { id: dept.id, code: dept.code, name: dept.name, head: lite(map, dept.head_member_id), member_count: members.length },
      mode: dept.mode,
      mode_note: detail ? null : "Chế độ tổng hợp theo bộ phận: không hiển thị chi tiết từng người.",
      period: { ...p, window: cur.w },
      periods: periods.map((x) => ({ code: x.code, label: x.label })),
      previous: prev ? { code: prev.code, label: prev.label } : null,
      as_of: cur.asOf,
      stats: {
        completed: { value: cur.completed, previous: pv?.completed ?? null, change: change(cur.completed, pv?.completed ?? null) },
        overdue: { value: cur.overdue, previous: pv?.overdue ?? null, change: change(cur.overdue, pv?.overdue ?? null) },
        total: { value: cur.total, previous: pv?.total ?? null, change: change(cur.total, pv?.total ?? null) },
        blocked: cur.blocked
      },
      breakdown,
      on_time: {
        rate: cur.onTime.rate_original,
        rate_current_due: cur.onTime.rate_current,
        numerator: cur.onTime.numerator_original,
        numerator_current_due: cur.onTime.numerator_current,
        denominator: cur.onTime.denominator,
        window: { from: cur.w.from, to: cur.asOf },
        definition: cur.onTime.definition,
        excluded: cur.onTime.excluded.map((e) => ({ id: e.id, code: readable.has(e.id) ? byId.get(e.id)?.code ?? null : null, reason: e.reason })),
        due_not_done: { count: dueNotDone.length, items: dueNotDone.filter((t) => readable.has(t.id)).slice(0, 20).map((t) => ({ id: t.id, code: t.code, title: t.title, due_at: iso(t.due_at), original_due_at: iso(t.original_due_at), assignee: detail ? lite(map, t.assignee_member_id) : null, status: t.status, status_label: TASK_STATUS_LABEL[t.status] ?? t.status })), hidden: dueNotDone.filter((t) => !readable.has(t.id)).length }
      },
      workload: {
        rows: workloadRows,
        hidden_reason: detail ? null : "Tải theo người chỉ hiển thị cho trưởng phòng; chế độ tổng hợp chỉ có số liệu bộ phận.",
        definition: "Tải = tổng giờ ước lượng của việc thuộc kỳ / năng lực khả dụng (giờ) đã được quản lý hoặc nhân viên xác nhận. Chưa có ước lượng hoặc năng lực: chỉ hiển thị số việc. Không so sánh máy móc giữa chức danh có loại công việc khác nhau."
      },
      trend,
      blockers: await blockersOf(ctx, dept.id),
      goals_summary: goalsSummary,
      missing,
      definitions: {
        total: "Việc thuộc kỳ = việc không nháp, không huỷ, có hạn hiện hành trong kỳ hoặc được nghiệm thu trong kỳ.",
        completed: "Việc được nghiệm thu (hoàn thành) trong kỳ.",
        overdue: "Việc thuộc kỳ chưa hoàn thành và đã quá hạn hiện hành tại thời điểm tính.",
        on_time: "Số việc được nghiệm thu trong hoặc trước hạn gốc / số việc đã nghiệm thu có hạn gốc trong kỳ đo. Việc huỷ không tính; việc mở lại không còn tính là hoàn thành."
      },
      notes: [NO_SURVEILLANCE_NOTE, "Không so sánh máy móc giữa chức danh có loại công việc khác nhau."],
      can: { add_blocker: await canWriteDept(ctx, dept.id), confirm_capacity: detail, feedback: !ctx.isGuest }
    };
    return sendOk(reply, data, ctx.meta({ as_of: cur.asOf, completeness: missing.length ? "partial" : "complete", warnings: [NO_SURVEILLANCE_NOTE] }));
  });

  /** "Xem nguyên nhân": danh sách việc quá hạn hoặc bị chặn của phòng trong kỳ. Việc người xem không đọc được chỉ được đếm. */
  app.get("/api/v1/performance/team/causes", async (req, reply) => {
    const ctx = req.ctx;
    const scope = await teamScope(ctx);
    const q = z.object({ kind: z.enum(["overdue", "blocked"]), department_id: z.string().max(80).optional(), period: z.string().max(40).optional() }).parse(req.query ?? {});
    const dept = pickDept(scope, q.department_id);
    const periods = await listPeriods(ctx);
    const p = pickPeriod(periods, q.period, ctx.today());
    const members = await deptMembers(ctx, dept.id);
    const tasks = await loadTasks(ctx, members);
    const cur = stats(tasks, p, ctx.tenant.timezone, ctx.nowIso());
    const list = cur.set.filter((t) => bucketOf(t, cur.asOf) === q.kind || (q.kind === "blocked" && t.status === "blocked"));
    const readable = await readableTaskIds(ctx, list.map((t) => t.id));
    const map = await membersLite(ctx, list.map((t) => t.assignee_member_id));
    const projIds = [...new Set(list.map((t) => t.project_id).filter(Boolean) as string[])];
    const projects = projIds.length ? await ctx.q<{ id: string; name: string }>("SELECT id, name FROM projects WHERE id = ANY($1)", [projIds]) : [];
    const nowMs = Date.parse(cur.asOf);
    const items = list
      .filter((t) => readable.has(t.id))
      .map((t) => {
        const due = iso(t.due_at);
        return {
          id: t.id, code: t.code, title: t.title, status: t.status, status_label: TASK_STATUS_LABEL[t.status] ?? t.status, assignee: lite(map, t.assignee_member_id), due_at: due, original_due_at: iso(t.original_due_at),
          due_changed: Boolean(t.original_due_at && due && iso(t.original_due_at) !== due), days_overdue: due && Date.parse(due) < nowMs ? Math.floor((nowMs - Date.parse(due)) / 86_400_000) : 0,
          blocked_reason: t.status === "blocked" ? t.blocked_reason : null, project: t.project_id ? { id: t.project_id, name: projects.find((x) => x.id === t.project_id)?.name ?? null } : null, link: `/tasks/${t.id}`
        };
      })
      .sort((a, b) => b.days_overdue - a.days_overdue);
    const blockers = q.kind === "blocked" ? (await blockersOf(ctx, dept.id)).filter((b) => b.status !== "resolved") : [];
    return sendOk(reply, { kind: q.kind, department: { id: dept.id, name: dept.name }, period: { code: p.code, label: p.label }, items, hidden_count: list.length - items.length, hidden_note: list.length > items.length ? "Một số việc thuộc dự án bạn không tham gia: chỉ được đếm, không hiển thị nội dung." : null, blockers }, ctx.meta({ as_of: cur.asOf }));
  });

  app.get("/api/v1/performance/blockers", async (req, reply) => {
    const ctx = req.ctx;
    denyGuest(ctx);
    const q = z.object({ department_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const deptId = q.department_id ?? ctx.member.department_id;
    if (!deptId) throw new DomainError("NOT_FOUND");
    const inScope = (await canWriteDept(ctx, deptId)) || ctx.has("performance.org_trends");
    if (!inScope) throw new DomainError("NOT_FOUND");
    return sendOk(reply, await blockersOf(ctx, deptId), ctx.meta({ as_of: ctx.nowIso() }));
  });

  const zBlocker = {
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().max(2000).nullable().optional(),
    related_type: z.enum(["project", "task"]).nullable().optional(),
    related_id: z.string().max(80).nullable().optional(),
    owner_member_id: z.string().max(80).nullable().optional(),
    due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional()
  };

  async function checkBlockerRefs(ctx: Ctx, b: { related_type?: string | null; related_id?: string | null; owner_member_id?: string | null }) {
    if (b.related_type && !b.related_id) throw new DomainError("VALIDATION_FAILED", "Chọn đối tượng liên quan", { fieldErrors: { related_id: "Bắt buộc" } });
    if (b.related_type === "project" && b.related_id && !(await readableProjectIds(ctx)).some((x) => x.id === b.related_id)) throw new DomainError("VALIDATION_FAILED", "Dự án không tồn tại hoặc bạn không tham gia", { fieldErrors: { related_id: "Không hợp lệ" } });
    if (b.related_type === "task" && b.related_id && !(await objectReadable(ctx, "task", b.related_id))) throw new DomainError("VALIDATION_FAILED", "Công việc không tồn tại hoặc bạn không có quyền", { fieldErrors: { related_id: "Không hợp lệ" } });
    if (b.owner_member_id) {
      const m = (await ctx.q<{ status: string; kind: string }>("SELECT status, kind FROM members WHERE id = $1", [b.owner_member_id]))[0];
      if (!m || m.kind !== "employee") throw new DomainError("VALIDATION_FAILED", "Người xử lý không hợp lệ", { fieldErrors: { owner_member_id: "Không hợp lệ" } });
      if (m.status !== "active") throw new DomainError("MEMBER_INACTIVE", "Người xử lý đã nghỉ việc hoặc bị khoá");
    }
  }

  app.post("/api/v1/performance/blockers", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/blockers", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const body = z.strictObject({ ...zBlocker, department_id: z.string().max(80).optional() }).parse(req.body ?? {});
      const headed = (await ctx.q<{ id: string }>("SELECT id FROM departments WHERE head_member_id = $1 ORDER BY code", [ctx.member.id])).map((r) => r.id);
      const deptId = body.department_id ?? headed[0] ?? ctx.member.department_id;
      if (!deptId || !(await canWriteDept(ctx, deptId))) throw new DomainError("NOT_FOUND");
      await checkBlockerRefs(ctx, body);
      const id = newId("blk");
      const now = ctx.nowIso();
      const head = (await ctx.q<{ head_member_id: string | null }>("SELECT head_member_id FROM departments WHERE id = $1", [deptId]))[0]?.head_member_id ?? null;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO blockers (id, tenant_id, department_id, title, description, related_type, related_id, status, owner_member_id, due_date, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10,$11,1)", [id, ctx.tenant.id, deptId, body.title, body.description ?? null, body.related_type ?? null, body.related_type ? body.related_id ?? null : null, body.owner_member_id ?? null, body.due_date ?? null, ctx.member.id, now]);
        await ctx.audit(q, { action: "blocker.create", object_type: "blocker", object_id: id, summary: `Thêm vướng mắc "${body.title}"` });
        const to = [body.owner_member_id, head].filter((x): x is string => Boolean(x));
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: to, category: "task", kind: "blocker.created", title: `Vướng mắc mới: ${body.title}`, body: body.description ?? null, link: `/performance/team?department_id=${deptId}`, object_type: "blocker", object_id: id, actor_member_id: ctx.member.id, at: now });
      });
      ctx.emit({ to: [ctx.member.id, ...[body.owner_member_id, head].filter((x): x is string => Boolean(x))], type: "performance.updated", data: { blocker_id: id, department_id: deptId } });
      return { status: 201, body: { data: { id, department_id: deptId, status: "open", version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/performance/blockers/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /performance/blockers/:id", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const body = z.strictObject({ title: zBlocker.title.optional(), description: zBlocker.description, status: z.enum(["open", "in_progress", "resolved"]).optional(), owner_member_id: zBlocker.owner_member_id, due_date: zBlocker.due_date, related_type: zBlocker.related_type, related_id: zBlocker.related_id, expected_version: z.number().int() }).parse(req.body ?? {});
      const b = (await ctx.q<{ id: string; department_id: string | null; title: string; status: string; owner_member_id: string | null; created_by: string; version: number; related_type: string | null; related_id: string | null }>("SELECT id, department_id, title, status, owner_member_id, created_by, version, related_type, related_id FROM blockers WHERE id = $1", [(req.params as { id: string }).id]))[0];
      if (!b || !b.department_id) throw new DomainError("NOT_FOUND");
      const isHead = (await ctx.q("SELECT 1 FROM departments WHERE id = $1 AND head_member_id = $2", [b.department_id, ctx.member.id])).length > 0;
      const canRead = isHead || ctx.member.department_id === b.department_id || ctx.has("performance.org_trends");
      if (!canRead) throw new DomainError("NOT_FOUND");
      if (!isHead && b.created_by !== ctx.member.id && b.owner_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ trưởng phòng, người tạo hoặc người xử lý cập nhật vướng mắc");
      if (body.related_type !== undefined || body.related_id !== undefined || body.owner_member_id) await checkBlockerRefs(ctx, { related_type: body.related_type ?? b.related_type, related_id: body.related_id ?? b.related_id, owner_member_id: body.owner_member_id ?? null });
      if (b.version !== body.expected_version) throw new DomainError("VERSION_CONFLICT", `Vướng mắc đã thay đổi (phiên bản hiện tại ${b.version})`, { currentVersion: b.version });
      const sets: string[] = [];
      const params: unknown[] = [b.id, body.expected_version];
      const set = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
      if (body.title !== undefined) set("title", body.title);
      if (body.description !== undefined) set("description", body.description);
      if (body.owner_member_id !== undefined) set("owner_member_id", body.owner_member_id);
      if (body.due_date !== undefined) set("due_date", body.due_date);
      if (body.related_type !== undefined) { set("related_type", body.related_type); set("related_id", body.related_type ? body.related_id ?? b.related_id : null); }
      if (body.status !== undefined) { set("status", body.status); set("resolved_at", body.status === "resolved" ? ctx.nowIso() : null); }
      if (!sets.length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi");
      const v = await ctx.tx(async (q) => {
        const x = await q.query<{ version: number }>(`UPDATE blockers SET ${sets.join(", ")}, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`, params);
        if (!x.rows.length) throw new DomainError("VERSION_CONFLICT", "Vướng mắc đã thay đổi, tải lại trước khi lưu");
        await ctx.audit(q, { action: "blocker.update", object_type: "blocker", object_id: b.id, summary: `Cập nhật vướng mắc "${b.title}"${body.status ? `: ${BLOCKER_STATUS_LABEL[body.status]}` : ""}` });
        if (body.owner_member_id && body.owner_member_id !== b.owner_member_id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [body.owner_member_id], category: "task", kind: "blocker.assigned", title: `Bạn được giao xử lý vướng mắc: ${body.title ?? b.title}`, link: `/performance/team?department_id=${b.department_id}`, object_type: "blocker", object_id: b.id, actor_member_id: ctx.member.id, dedupe_key: `blocker.owner:${b.id}:${body.owner_member_id}`, at: ctx.nowIso() });
        return x.rows[0].version;
      });
      ctx.emit({ to: [ctx.member.id, ...[b.owner_member_id, body.owner_member_id].filter((x): x is string => Boolean(x))], type: "performance.updated", data: { blocker_id: b.id, department_id: b.department_id } });
      return { status: 200, body: { data: { id: b.id, version: v }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Năng lực khả dụng (giờ) trong kỳ: nhân viên tự khai hoặc quản lý trực tiếp/trưởng phòng xác nhận. */
  app.put("/api/v1/performance/capacity", async (req, reply) =>
    withIdempotency(req, reply, "PUT /performance/capacity", async () => {
      const ctx = req.ctx;
      denyGuest(ctx);
      const body = z.strictObject({ member_id: z.string().max(80), period: z.string().max(40), hours: z.number().finite().gt(0).max(400) }).parse(req.body ?? {});
      const m = (await ctx.q<{ id: string; manager_id: string | null; department_id: string | null; status: string; kind: string }>("SELECT id, manager_id, department_id, status, kind FROM members WHERE id = $1", [body.member_id]))[0];
      if (!m || m.kind !== "employee") throw new DomainError("NOT_FOUND");
      const isHead = m.department_id ? (await ctx.q("SELECT 1 FROM departments WHERE id = $1 AND head_member_id = $2", [m.department_id, ctx.member.id])).length > 0 : false;
      if (m.id !== ctx.member.id && m.manager_id !== ctx.member.id && !isHead) throw new DomainError("NOT_FOUND");
      const periods = await listPeriods(ctx);
      const p = pickPeriod(periods, body.period, ctx.today());
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO member_capacity (tenant_id, member_id, period_id, hours, confirmed_by, confirmed_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (member_id, period_id) DO UPDATE SET hours = EXCLUDED.hours, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at", [ctx.tenant.id, m.id, p.id, body.hours, ctx.member.id, now]);
        await ctx.audit(q, { action: "capacity.confirm", object_type: "member", object_id: m.id, summary: `Xác nhận năng lực khả dụng ${body.hours} giờ kỳ ${p.label}` });
      });
      ctx.emit({ to: [ctx.member.id, m.id], type: "performance.updated", data: { member_id: m.id, period: p.code } });
      return { status: 200, body: { data: { member_id: m.id, period: p.code, hours: body.hours, confirmed_by: ctx.member.id, confirmed_at: now }, meta: ctx.meta() } };
    }, { required: true })
  );
}
