/**
 * S05 Tiếp nhận và thử việc: tạo hồ sơ từ mẫu theo chức danh/địa điểm/loại HĐ (có revision), checklist có owner + SLA + phụ thuộc,
 * tài khoản/tài sản/chính sách/học phần/đánh giá thử việc có trạng thái độc lập.
 * Hoàn thành checklist KHÔNG tự chuyển chính thức (T022); xác nhận thử việc là quyết định riêng có người duyệt (approval onboarding_confirm).
 * Agent/tự động hoá không xác nhận hay chấm dứt thử việc.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { addDays, assertTransition, newId, proposalHash } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { createApproval, registerApprovalHandler } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import { decideVia, employmentNames, readerOf, userNames, usersForEmployments, vnDate, zDate, zDecision, zId, type Src } from "./g1-shared";

const STAGES = ["prepare", "day1", "week1", "review"] as const;
const CLOSED_TASK = new Set(["done", "not_applicable"]);

interface TemplateTask { key: string; title: string; description: string; category: string; stage: string; owner_role: string; offset_days: number; depends_on: string[] }

interface CaseRow {
  id: string;
  legal_entity_id: string;
  employment_id: string;
  template_id: string;
  template_revision: number;
  start_date: string;
  probation_end: string | null;
  status: string;
  probation_status: string;
  probation_reviewer_id: string | null;
  probation_review: { rubric: { criterion: string; score: number }[]; recommendation: "confirm" | "extend" | "not_pass"; new_probation_end: string | null; note: string; reviewer_id: string; submitted_at: string } | null;
  probation_approval_id: string | null;
  note: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  version: number;
}

interface TaskRow {
  id: string;
  case_id: string;
  key: string;
  title: string;
  description: string | null;
  category: string;
  stage: string;
  owner_role: string;
  owner_user_id: string | null;
  due_date: string;
  depends_on: string[];
  status: string;
  completed_at: string | null;
  completed_by: string | null;
  note: string | null;
  version: number;
}

const CASE_COLS = "id, legal_entity_id, employment_id, template_id, template_revision, start_date::text AS start_date, probation_end::text AS probation_end, status, probation_status, probation_reviewer_id, probation_review, probation_approval_id, note, created_by, created_at, updated_at, version";
const TASK_COLS = "id, case_id, key, title, description, category, stage, owner_role, owner_user_id, due_date::text AS due_date, depends_on, status, completed_at, completed_by, note, version";

async function loadCase(src: Src, id: string): Promise<CaseRow | null> {
  return (await readerOf(src)<CaseRow>(`SELECT ${CASE_COLS} FROM onboarding_cases WHERE id = $1`, [id]))[0] ?? null;
}

async function loadTasks(src: Src, caseIds: string[]): Promise<TaskRow[]> {
  if (!caseIds.length) return [];
  return readerOf(src)<TaskRow>(`SELECT ${TASK_COLS} FROM onboarding_tasks WHERE case_id = ANY($1) ORDER BY due_date, key`, [caseIds]);
}

function stageOf(tasks: TaskRow[]): string {
  for (const s of STAGES) if (tasks.some((t) => t.stage === s && !CLOSED_TASK.has(t.status))) return s;
  return "done";
}

function blockedBy(t: TaskRow, all: TaskRow[]): string[] {
  return t.depends_on.filter((k) => { const d = all.find((x) => x.case_id === t.case_id && x.key === k); return d && !CLOSED_TASK.has(d.status); });
}

function reviewHash(c: { id: string; version: number; review: unknown }): string {
  return proposalHash({ case_id: c.id, version: Number(c.version), review: c.review });
}

async function roleUser(src: Src, role: string): Promise<string | null> {
  const r = await readerOf(src)<{ user_id: string }>("SELECT user_id FROM memberships WHERE $1 = ANY(roles) AND status = 'active' ORDER BY user_id LIMIT 1", [role]);
  return r[0]?.user_id ?? null;
}

async function caseViews(ctx: Ctx, cases: CaseRow[], detail: boolean) {
  const today = ctx.today();
  const tasks = await loadTasks(ctx, cases.map((c) => c.id));
  const emps = await ctx.q<{ id: string; employee_code: string; full_name: string; status: string; work_status: string; employment_type: string; unit_id: string | null; unit_name: string | null; position_title: string | null; location_name: string | null; hire_date: string; probation_end: string | null }>(
    `SELECT em.id, em.employee_code, p.full_name, em.status, em.work_status, em.employment_type, a.unit_id, ur.name AS unit_name, pos.title AS position_title, l.name AS location_name, em.hire_date::text AS hire_date, em.probation_end::text AS probation_end
       FROM employments em JOIN persons p ON p.id = em.person_id
       LEFT JOIN LATERAL (SELECT * FROM assignments x WHERE x.employment_id = em.id ORDER BY (x.valid_from <= $2) DESC, x.valid_from DESC LIMIT 1) a ON true
       LEFT JOIN LATERAL (SELECT name FROM org_unit_revisions r WHERE r.unit_id = a.unit_id ORDER BY r.valid_from DESC LIMIT 1) ur ON true
       LEFT JOIN positions pos ON pos.id = a.position_id LEFT JOIN locations l ON l.id = em.location_id
      WHERE em.id = ANY($1)`, [cases.map((c) => c.employment_id), today]);
  const tpls = await ctx.q<{ id: string; name: string; code: string; revision: number }>("SELECT id, name, code, revision FROM onboarding_templates WHERE id = ANY($1)", [cases.map((c) => c.template_id)]);
  const names = await userNames(ctx, [...cases.flatMap((c) => [c.probation_reviewer_id, c.created_by]), ...tasks.flatMap((t) => [t.owner_user_id, t.completed_by])]);
  const aprs = await ctx.q<{ id: string; state: string; subject_hash: string; requested_by: string; assignee_role: string | null; created_at: string }>("SELECT id, state, subject_hash, requested_by, assignee_role, created_at FROM approval_requests WHERE id = ANY($1)", [cases.map((c) => c.probation_approval_id).filter(Boolean)]);
  const ctrs = detail ? await ctx.q<{ employment_id: string; contract_no: string; kind: string; status: string }>("SELECT DISTINCT ON (employment_id) employment_id, contract_no, kind, status FROM contract_revisions WHERE employment_id = ANY($1) ORDER BY employment_id, revision DESC", [cases.map((c) => c.employment_id)]) : [];
  return cases.map((c) => {
    const ts = tasks.filter((t) => t.case_id === c.id);
    const done = ts.filter((t) => CLOSED_TASK.has(t.status)).length;
    const emp = emps.find((x) => x.id === c.employment_id);
    const apr = aprs.find((a) => a.id === c.probation_approval_id);
    const checklistDone = ts.filter((t) => t.category !== "probation_review").every((t) => CLOSED_TASK.has(t.status));
    const base = {
      id: c.id, employment_id: c.employment_id,
      employee: emp ? { employee_code: emp.employee_code, full_name: emp.full_name, status: emp.status, work_status: emp.work_status, employment_type: emp.employment_type, unit_id: emp.unit_id, unit_name: emp.unit_name, position_title: emp.position_title, location_name: emp.location_name } : null,
      template: { id: c.template_id, revision: Number(c.template_revision), name: tpls.find((t) => t.id === c.template_id)?.name ?? null, code: tpls.find((t) => t.id === c.template_id)?.code ?? null },
      start_date: c.start_date, probation_end: c.probation_end, status: c.status, stage: stageOf(ts),
      progress: { done, total: ts.length, ratio: ts.length ? (done / ts.length).toFixed(4) : null },
      checklist_complete: checklistDone,
      overdue: ts.filter((t) => !CLOSED_TASK.has(t.status) && t.due_date < today).length,
      probation_status: c.probation_status,
      probation_reviewer: c.probation_reviewer_id ? { user_id: c.probation_reviewer_id, name: names.get(c.probation_reviewer_id) ?? null } : null,
      approval: apr ? { id: apr.id, state: apr.state, subject_hash: apr.subject_hash, requested_by: apr.requested_by, requested_by_name: names.get(apr.requested_by) ?? null, assignee_role: apr.assignee_role } : null,
      version: Number(c.version), updated_at: iso(c.updated_at)
    };
    if (!detail) return base;
    return {
      ...base,
      probation_review: c.probation_review,
      contract: ctrs.find((x) => x.employment_id === c.employment_id) ?? null,
      note: c.note,
      created_by_name: names.get(c.created_by) ?? null,
      tasks: ts.map((t) => ({ ...t, owner_name: t.owner_user_id ? names.get(t.owner_user_id) ?? null : null, completed_by_name: t.completed_by ? names.get(t.completed_by) ?? null : null, completed_at: iso(t.completed_at), overdue: !CLOSED_TASK.has(t.status) && t.due_date < today, blocked_by: blockedBy(t, ts), version: Number(t.version), can_edit: ctx.has("onboarding.manage") || t.owner_user_id === ctx.user.id }))
    };
  });
}

async function assertCaseVisible(ctx: Ctx, c: CaseRow | null): Promise<CaseRow> {
  const e = ctx.requireEntity();
  if (!c || c.legal_entity_id !== e.id) throw new DomainError("NOT_FOUND");
  if (c.probation_reviewer_id === ctx.user.id) return c;
  await ctx.assertEmploymentVisible(c.employment_id);
  return c;
}

registerApprovalHandler("onboarding_confirm", {
  permission: "onboarding.manage",
  async currentHash(_ctx, q, a) {
    const c = await loadCase(q, a.subject_id);
    if (!c || c.probation_status !== "submitted" || Number(c.version) !== Number(a.subject_version)) return `stale:${c?.version ?? "missing"}`;
    return a.subject_hash;
  },
  async apply(ctx, q, a, d) {
    const c = await loadCase(q, a.subject_id);
    if (!c || !c.probation_review) throw new DomainError("NOT_FOUND");
    const now = ctx.nowIso();
    if (d.decision === "rejected") {
      await q.query("UPDATE onboarding_cases SET probation_status = 'pending_review', probation_approval_id = NULL, updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
      await q.query("UPDATE onboarding_tasks SET status = 'todo', version = version + 1 WHERE case_id = $1 AND category = 'probation_review'", [c.id]);
      return { outcome: "returned" };
    }
    const r = c.probation_review;
    let outcome: string;
    if (r.recommendation === "confirm") {
      const u = await q.query("UPDATE employments SET work_status = 'official', updated_at = $2, version = version + 1 WHERE id = $1 AND work_status = 'probation' RETURNING id", [c.employment_id, now]);
      if (!u.rows.length) throw new DomainError("CONFLICT", "Nhân sự không còn ở trạng thái thử việc");
      await q.query("UPDATE onboarding_tasks SET status = 'done', completed_at = $2, completed_by = $3, version = version + 1 WHERE case_id = $1 AND category = 'probation_review'", [c.id, now, ctx.user.id]);
      const open = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM onboarding_tasks WHERE case_id = $1 AND status NOT IN ('done','not_applicable')", [c.id])).rows[0];
      const complete = Number(open?.n ?? 0) === 0;
      if (complete) assertTransition("onboarding_case", c.status, "completed");
      await q.query(`UPDATE onboarding_cases SET probation_status = 'confirmed', ${complete ? "status = 'completed'," : ""} updated_at = $2, version = version + 1 WHERE id = $1`, [c.id, now]);
      outcome = "confirmed";
    } else if (r.recommendation === "extend") {
      await q.query("UPDATE employments SET probation_end = $2, updated_at = $3, version = version + 1 WHERE id = $1", [c.employment_id, r.new_probation_end, now]);
      await q.query("UPDATE onboarding_tasks SET status = 'todo', due_date = $2, version = version + 1 WHERE case_id = $1 AND category = 'probation_review'", [c.id, addDays(r.new_probation_end!, -3)]);
      await q.query("UPDATE onboarding_cases SET probation_status = 'extended', probation_end = $2, probation_approval_id = NULL, updated_at = $3, version = version + 1 WHERE id = $1", [c.id, r.new_probation_end, now]);
      outcome = "extended";
    } else {
      // Không đạt: chỉ ghi nhận quyết định; chấm dứt quan hệ lao động là quy trình riêng do HR mở (không tự động)
      await q.query("UPDATE onboarding_tasks SET status = 'done', completed_at = $2, completed_by = $3, version = version + 1 WHERE case_id = $1 AND category = 'probation_review'", [c.id, now, ctx.user.id]);
      await q.query("UPDATE onboarding_cases SET probation_status = 'not_passed', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
      outcome = "not_passed";
    }
    await ctx.outbox(q, { aggregate_type: "onboarding_case", aggregate_id: c.id, type: "ProbationDecided", payload: { case_id: c.id, employment_id: c.employment_id, outcome } });
    return { outcome };
  }
});

const zReview = z.strictObject({
  expected_version: z.number().int().min(1),
  rubric: z.array(z.strictObject({ criterion: z.string().trim().min(2).max(120), score: z.number().int().min(1).max(5) })).min(1, "Cần ít nhất 1 tiêu chí").max(10),
  recommendation: z.enum(["confirm", "extend", "not_pass"]),
  new_probation_end: zDate.optional().nullable(),
  note: z.string().trim().min(5, "Ghi nhận xét tối thiểu 5 ký tự").max(2000)
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/onboarding-templates", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("onboarding.manage", "employee.read");
    const e = ctx.requireEntity();
    const rows = await ctx.q<Record<string, any>>("SELECT id, code, name, revision, criteria, tasks, status FROM onboarding_templates WHERE legal_entity_id = $1 AND status = 'active' ORDER BY code", [e.id]);
    return sendOk(reply, rows.map((r) => ({ ...r, revision: Number(r.revision), task_count: (r.tasks ?? []).length })), ctx.meta({ as_of: ctx.today(), freshness: "fresh", completeness: "complete" }));
  });

  /** Danh sách hồ sơ tiếp nhận trong phạm vi (HR toàn pháp nhân; quản lý theo đội; người đánh giá thấy hồ sơ mình phụ trách). */
  app.get("/api/v1/onboarding-cases", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("onboarding.manage", "employee.read");
    const e = ctx.requireEntity();
    const { status } = z.object({ status: z.enum(["open", "completed", "all"]).default("open") }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    const where = status === "open" ? "AND status IN ('draft','in_progress')" : status === "completed" ? "AND status = 'completed'" : "";
    const filter = await ctx.empFilter("employment_id", params);
    params.push(ctx.user.id);
    const rows = await ctx.q<CaseRow>(`SELECT ${CASE_COLS} FROM onboarding_cases WHERE legal_entity_id = $1 ${where} AND (TRUE ${filter} OR probation_reviewer_id = $${params.length}) ORDER BY start_date DESC`, params);
    const views = await caseViews(ctx, rows, false);
    const stages = Object.fromEntries([...STAGES, "done"].map((s) => [s, views.filter((v) => v.stage === s).length]));
    return sendOk(reply, { items: views, stages, total: views.length }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: ctx.scope.mode === "entity" ? "complete" : "partial" }));
  });

  app.get("/api/v1/onboarding-cases/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("onboarding.manage", "employee.read");
    const { id } = req.params as { id: string };
    const c = await assertCaseVisible(ctx, await loadCase(ctx, id));
    const [v] = await caseViews(ctx, [c], true);
    return sendOk(reply, v, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Tạo hồ sơ tiếp nhận từ mẫu (chọn theo nhóm chức danh, địa điểm, loại hợp đồng nếu không chỉ định). */
  app.post("/api/v1/onboarding-cases", async (req, reply) =>
    withIdempotency(req, reply, "POST /onboarding-cases", async () => {
      const ctx = req.ctx;
      ctx.require("onboarding.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: zId, template_id: zId.optional(), start_date: zDate.optional(), probation_reviewer_id: zId.optional() }).parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      const emp = (await ctx.q<{ status: string; hire_date: string; probation_end: string | null; employment_type: string; location_id: string | null; work_status: string }>("SELECT status, hire_date::text AS hire_date, probation_end::text AS probation_end, employment_type, location_id, work_status FROM employments WHERE id = $1", [b.employment_id]))[0];
      if (emp.status === "ended" || emp.status === "exiting") throw new DomainError("CONFLICT", "Nhân sự đã/đang nghỉ việc; không tạo hồ sơ tiếp nhận");
      const open = await ctx.q("SELECT id FROM onboarding_cases WHERE employment_id = $1 AND status IN ('draft','in_progress')", [b.employment_id]);
      if (open.length) throw new DomainError("CONFLICT", "Nhân sự đã có hồ sơ tiếp nhận đang mở", { context: { case_id: open[0].id } });
      const start = b.start_date ?? emp.hire_date;
      const asg = (await ctx.q<{ position_id: string | null; manager_employment_id: string | null; job_family: string | null }>("SELECT a.position_id, a.manager_employment_id, pos.job_family FROM assignments a LEFT JOIN positions pos ON pos.id = a.position_id WHERE a.employment_id = $1 ORDER BY (a.valid_from <= $2) DESC, a.valid_from DESC LIMIT 1", [b.employment_id, start]))[0];
      const tpls = await ctx.q<{ id: string; revision: number; criteria: { employment_types?: string[]; job_families?: string[]; location_ids?: string[] }; tasks: TemplateTask[] }>("SELECT id, revision, criteria, tasks FROM onboarding_templates WHERE legal_entity_id = $1 AND status = 'active' ORDER BY code", [e.id]);
      const fit = (t: (typeof tpls)[number]) => (!t.criteria.employment_types?.length || t.criteria.employment_types.includes(emp.employment_type)) && (!t.criteria.job_families?.length || t.criteria.job_families.includes(asg?.job_family ?? "")) && (!t.criteria.location_ids?.length || t.criteria.location_ids.includes(emp.location_id ?? ""));
      const tpl = b.template_id ? tpls.find((t) => t.id === b.template_id) : tpls.find(fit);
      if (!tpl) throw new DomainError("VALIDATION_FAILED", b.template_id ? "Mẫu không tồn tại hoặc đã ngừng dùng" : "Không có mẫu phù hợp chức danh/địa điểm/loại hợp đồng; chọn mẫu cụ thể", { fieldErrors: { template_id: "Chọn mẫu" } });
      const mgrUser = (await usersForEmployments(ctx, [asg?.manager_employment_id])).get(asg?.manager_employment_id ?? "") ?? null;
      const reviewer = b.probation_reviewer_id ?? mgrUser;
      const hr = ctx.roles.includes("hr_ops") ? ctx.user.id : await roleUser(ctx, "hr_ops");
      const it = await roleUser(ctx, "it_admin");
      const id = newId("obc");
      const out = await ctx.tx(async (q) => {
        const now = ctx.nowIso();
        await q.query("INSERT INTO onboarding_cases (id, tenant_id, legal_entity_id, employment_id, template_id, template_revision, start_date, probation_end, status, probation_status, probation_reviewer_id, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'in_progress','not_started',$9,$10,$11,$11,1)", [id, ctx.tenant.id, e.id, b.employment_id, tpl.id, tpl.revision, start, emp.probation_end, reviewer, ctx.user.id, now]);
        for (const t of tpl.tasks) {
          const isReview = t.category === "probation_review";
          const due = isReview ? (emp.probation_end ? addDays(emp.probation_end, t.offset_days) : addDays(start, 60)) : addDays(start, t.offset_days);
          const owner = t.owner_role === "hr_ops" ? hr : t.owner_role === "it_admin" ? it : reviewer;
          await q.query("INSERT INTO onboarding_tasks (id, tenant_id, case_id, key, title, description, category, stage, owner_role, owner_user_id, due_date, depends_on, status, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1)", [`obt_${id.slice(4)}_${t.key}`, ctx.tenant.id, id, t.key, t.title, t.description, t.category, t.stage, t.owner_role, owner, due, t.depends_on, isReview && !emp.probation_end ? "not_applicable" : "todo"]);
        }
        await ctx.audit(q, { action: "onboarding.created", object_type: "onboarding_case", object_id: id, summary: `Tạo hồ sơ tiếp nhận từ mẫu ${tpl.id} (bản ${tpl.revision}), nhận việc ${vnDate(start)}` });
        await ctx.outbox(q, { aggregate_type: "onboarding_case", aggregate_id: id, type: "OnboardingCaseCreated", payload: { case_id: id, employment_id: b.employment_id, template_id: tpl.id } });
        return id;
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, out))!], true);
      return { status: 201, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Cập nhật việc: phụ thuộc chưa xong → BLOCKERS_OPEN; đánh giá thử việc không đánh dấu xong ở đây. Xong checklist không đổi trạng thái thử việc. */
  app.patch("/api/v1/onboarding-tasks/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /onboarding-tasks/:id", async () => {
      const ctx = req.ctx;
      ctx.requireAny("onboarding.manage", "employee.read", "self.portal");
      const { id } = req.params as { id: string };
      const b = z.strictObject({
        expected_version: z.number().int().min(1),
        status: z.enum(["todo", "in_progress", "done", "blocked", "not_applicable"]).optional(),
        owner_user_id: zId.optional(),
        due_date: zDate.optional(),
        note: z.string().trim().max(500).optional().nullable()
      }).parse(req.body ?? {});
      const t = (await ctx.q<TaskRow>(`SELECT ${TASK_COLS} FROM onboarding_tasks WHERE id = $1`, [id]))[0];
      if (!t) throw new DomainError("NOT_FOUND");
      const c = await assertCaseVisible(ctx, await loadCase(ctx, t.case_id));
      const manage = ctx.has("onboarding.manage");
      if (!manage && t.owner_user_id !== ctx.user.id) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách việc hoặc HR được cập nhật");
      if (!manage && (b.owner_user_id || b.due_date)) throw new DomainError("SCOPE_DENIED", "Chỉ HR được đổi người phụ trách hoặc hạn");
      if (c.status !== "in_progress") throw new DomainError("CONFLICT", `Hồ sơ tiếp nhận đang ở trạng thái ${c.status}`);
      if (Number(t.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Việc đã được cập nhật bởi người khác", { currentVersion: Number(t.version) });
      if (t.category === "probation_review" && b.status && ["done", "not_applicable"].includes(b.status)) throw new DomainError("VALIDATION_FAILED", "Đánh giá thử việc là quyết định riêng: gửi đánh giá theo rubric và chờ người duyệt, không đánh dấu xong trong checklist", { fieldErrors: { status: "Không áp dụng cho đánh giá thử việc" } });
      const all = await loadTasks(ctx, [t.case_id]);
      if (b.status === "done") {
        const blk = blockedBy(t, all);
        if (blk.length) throw new DomainError("BLOCKERS_OPEN", `Còn việc phụ thuộc chưa xong: ${blk.map((k) => all.find((x) => x.key === k)?.title ?? k).join(", ")}`, { context: { blocked_by: blk } });
      }
      if (t.status === "done" && b.status && b.status !== "done" && !manage) throw new DomainError("SCOPE_DENIED", "Chỉ HR được mở lại việc đã xong");
      if (b.owner_user_id) {
        const m = await ctx.q("SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active'", [b.owner_user_id]);
        if (!m.length) throw new DomainError("VALIDATION_FAILED", "Người phụ trách không thuộc doanh nghiệp", { fieldErrors: { owner_user_id: "Không hợp lệ" } });
      }
      await ctx.tx(async (q) => {
        const now = ctx.nowIso();
        const st = b.status ?? t.status;
        const r = await q.query(
          `UPDATE onboarding_tasks SET status = $3, owner_user_id = $4, due_date = $5, note = $6, completed_at = $7, completed_by = $8, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id`,
          [id, b.expected_version, st, b.owner_user_id ?? t.owner_user_id, b.due_date ?? t.due_date, b.note === undefined ? t.note : b.note, st === "done" ? (t.status === "done" ? t.completed_at : now) : null, st === "done" ? (t.status === "done" ? t.completed_by : ctx.user.id) : null]
        );
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Việc đã được cập nhật bởi người khác");
        // Checklist xong → chỉ chuyển sang chờ đánh giá; KHÔNG đổi thử việc thành chính thức (T022)
        const openRest = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM onboarding_tasks WHERE case_id = $1 AND category <> 'probation_review' AND status NOT IN ('done','not_applicable')", [t.case_id])).rows[0];
        if (Number(openRest?.n ?? 1) === 0 && c.probation_status === "not_started" && c.probation_end) await q.query("UPDATE onboarding_cases SET probation_status = 'pending_review', updated_at = $2, version = version + 1 WHERE id = $1", [t.case_id, now]);
        else await q.query("UPDATE onboarding_cases SET updated_at = $2 WHERE id = $1", [t.case_id, now]);
        await ctx.audit(q, { action: "onboarding.task_updated", object_type: "onboarding_task", object_id: id, summary: `Cập nhật việc "${t.title}": ${t.status} → ${st}`, reason: b.note ?? null });
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, t.case_id))!], true);
      return { status: 200, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Người phụ trách gửi đánh giá thử việc theo rubric → tạo yêu cầu duyệt riêng (onboarding_confirm); không tự đổi employment. */
  app.post("/api/v1/onboarding-cases/:id/probation-review", async (req, reply) =>
    withIdempotency(req, reply, "POST /onboarding-cases/:id/probation-review", async () => {
      const ctx = req.ctx;
      ctx.requireAny("onboarding.manage", "employee.read");
      const { id } = req.params as { id: string };
      const b = zReview.parse(req.body ?? {});
      const c = await assertCaseVisible(ctx, await loadCase(ctx, id));
      if (c.probation_reviewer_id !== ctx.user.id && !ctx.has("onboarding.manage")) throw new DomainError("SCOPE_DENIED", "Chỉ người phụ trách đánh giá hoặc HR được gửi đánh giá");
      if (c.status !== "in_progress") throw new DomainError("CONFLICT", `Hồ sơ đang ở trạng thái ${c.status}`);
      if (!c.probation_end) throw new DomainError("CONFLICT", "Nhân sự không có thời gian thử việc");
      if (!["not_started", "pending_review", "extended"].includes(c.probation_status)) throw new DomainError("CONFLICT", c.probation_status === "submitted" ? "Đánh giá đã gửi và đang chờ duyệt" : `Thử việc đã có quyết định (${c.probation_status})`);
      if (Number(c.version) !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi sau khi bạn mở", { currentVersion: Number(c.version) });
      if (b.recommendation === "extend" && (!b.new_probation_end || b.new_probation_end <= c.probation_end)) throw new DomainError("VALIDATION_FAILED", "Gia hạn cần ngày kết thúc mới sau ngày hiện tại", { fieldErrors: { new_probation_end: `Sau ${vnDate(c.probation_end)}` } });
      const tasks = await loadTasks(ctx, [id]);
      const rt = tasks.find((t) => t.category === "probation_review");
      if (rt) { const blk = blockedBy(rt, tasks); if (blk.length) throw new DomainError("BLOCKERS_OPEN", `Chưa xong việc cần trước đánh giá: ${blk.map((k) => tasks.find((x) => x.key === k)?.title ?? k).join(", ")}`, { context: { blocked_by: blk } }); }
      const emp = (await employmentNames(ctx, [c.employment_id])).get(c.employment_id);
      const review = { reviewer_id: ctx.user.id, submitted_at: ctx.nowIso(), rubric: b.rubric, recommendation: b.recommendation, new_probation_end: b.new_probation_end ?? null, note: b.note };
      const newVersion = Number(c.version) + 1;
      const hash = reviewHash({ id, version: newVersion, review });
      await ctx.tx(async (q) => {
        const g = await q.query("UPDATE onboarding_cases SET probation_status = 'submitted', probation_review = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND version = $2 RETURNING id", [id, b.expected_version, JSON.stringify(review), ctx.nowIso()]);
        if (!g.rows.length) throw new DomainError("VERSION_CONFLICT", "Hồ sơ đã thay đổi sau khi bạn mở");
        if (rt) await q.query("UPDATE onboarding_tasks SET status = 'in_progress', version = version + 1 WHERE id = $1", [rt.id]);
        const label = b.recommendation === "confirm" ? "Xác nhận đạt thử việc" : b.recommendation === "extend" ? "Gia hạn thử việc" : "Ghi nhận không đạt thử việc";
        const aprId = await createApproval(ctx, q, { kind: "onboarding_confirm", subject_type: "onboarding_case", subject_id: id, subject_version: newVersion, subject_hash: hash, title: `${label} ${emp?.employee_code ?? ""}`.trim(), summary: b.note, requested_for_employment_id: c.employment_id, assignee_role: "hr_ops", due_at: new Date(Date.parse(`${c.probation_end}T10:00:00Z`)).toISOString() });
        await q.query("UPDATE onboarding_cases SET probation_approval_id = $2 WHERE id = $1", [id, aprId]);
        await ctx.audit(q, { action: "onboarding.probation_review_submitted", object_type: "onboarding_case", object_id: id, summary: `Gửi đánh giá thử việc (${b.recommendation}); chờ người duyệt quyết định`, reason: b.note });
      });
      const [v] = await caseViews(ctx, [(await loadCase(ctx, id))!], true);
      return { status: 200, body: { data: v, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Quyết định xác nhận thử việc (người duyệt khác người gửi; hash phiên bản phải khớp). */
  app.post("/api/v1/onboarding-cases/:id/probation-decision", async (req, reply) =>
    withIdempotency(req, reply, "POST /onboarding-cases/:id/probation-decision", async () => {
      const ctx = req.ctx;
      ctx.require("onboarding.manage");
      const { id } = req.params as { id: string };
      const b = zDecision.parse(req.body ?? {});
      const c = await assertCaseVisible(ctx, await loadCase(ctx, id));
      const r = await decideVia(ctx, c.probation_approval_id, b);
      const [v] = await caseViews(ctx, [(await loadCase(ctx, id))!], true);
      return { status: 200, body: { data: { case: v, approval: { id: r.approval.id, state: r.approval.state }, result: r.result ?? null }, meta: ctx.meta() } };
    }, { required: true })
  );
}
