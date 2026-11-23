/**
 * G6 · S37 Năng lực, đào tạo và kế hoạch phát triển.
 * Skill gap theo rubric + bằng chứng; chưa đánh giá là "chưa có dữ liệu", không phải yếu.
 * Hoàn thành khoá học không tự nâng mức: chỉ nâng khi có bằng chứng công việc được đánh giá (skillLevelAfter, T105).
 * PIP là kế hoạch hỗ trợ có mục tiêu, hỗ trợ, thời hạn, check-in và phê duyệt của con người; quyết định lao động nằm ngoài tự động hoá.
 * Ghi chú coaching riêng tư: chỉ người viết, nhân viên và quản lý trực tiếp trong phạm vi.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { newId, skillLevelAfter } from "@taki/domain";
import { dateStr, iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import type { Ctx } from "../../context";
import { DATE_RE, injectionFlag, isSelf, peopleOf } from "./g6-common";

const date = z.string().regex(DATE_RE, "Ngày dạng YYYY-MM-DD");
const PIP_NOTE = "PIP là kế hoạch hỗ trợ có sự đồng thuận và phê duyệt của con người nhằm giúp nhân sự đạt kỳ vọng; không phải cơ chế tự động chấm dứt. Mọi quyết định lao động do người có thẩm quyền xem xét riêng, ngoài hệ thống tự động.";

/** Người được xem dữ liệu phát triển của một nhân sự. */
async function devVisible(ctx: Ctx): Promise<string[] | null> {
  ctx.requireEntity();
  if (ctx.has("development.manage") || ctx.has("performance.read")) return ctx.visibleEmploymentIds();
  ctx.require("self.portal");
  return ctx.scope.employment_id ? [ctx.scope.employment_id] : [];
}

async function assertDevVisible(ctx: Ctx, emp: string) {
  const e = ctx.requireEntity();
  const ok = (await ctx.q("SELECT id FROM employments WHERE id = $1 AND legal_entity_id = $2", [emp, e.id]))[0];
  if (!ok) throw new DomainError("NOT_FOUND");
  const vis = await devVisible(ctx);
  if (vis && !vis.includes(emp)) throw new DomainError("NOT_FOUND");
}

/** PIP: chỉ nhân viên đó, người có development.manage trong phạm vi. */
function canSeePip(ctx: Ctx, emp: string): boolean {
  return isSelf(ctx, emp) || ctx.has("development.manage");
}

function canSeeCoaching(ctx: Ctx, emp: string, author: string): boolean {
  return author === ctx.user.id || isSelf(ctx, emp) || (ctx.scope.mode === "units" && ctx.has("development.manage"));
}

function actionFor(gap: number | null): string {
  if (gap === null) return "Đánh giá có bằng chứng trước";
  if (gap >= 2) return "Đào tạo và coaching";
  if (gap === 1) return "Học tập và thực hành";
  return "Duy trì và ứng dụng";
}

export async function registerDev(app: FastifyInstance) {
  app.get("/api/v1/skills", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("development.manage", "performance.read", "self.portal");
    const e = ctx.requireEntity();
    const f = z.object({ employment_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const vis = await devVisible(ctx);
    const skills = await ctx.q("SELECT id, code, name, category, rubric FROM skills WHERE legal_entity_id = $1 AND status = 'active' ORDER BY code", [e.id]);
    // nhân sự có thể chọn: có kế hoạch hoặc đánh giá năng lực trong phạm vi
    const candParams: unknown[] = [e.id];
    let candWhere = "legal_entity_id = $1";
    if (vis) { candParams.push(vis); candWhere += ` AND employment_id = ANY($${candParams.length})`; }
    const cand = await ctx.q<{ employment_id: string }>(`SELECT DISTINCT employment_id FROM (SELECT employment_id, legal_entity_id FROM development_plans UNION SELECT employment_id, legal_entity_id FROM skill_assessments) x WHERE ${candWhere}`, candParams);
    const candIds = [...new Set([...cand.map((c) => c.employment_id), ...(ctx.scope.employment_id && (!vis || vis.includes(ctx.scope.employment_id)) ? [ctx.scope.employment_id] : [])])];
    const candPeople = await peopleOf(ctx, candIds);
    const selectable = candIds.map((id) => ({ employment_id: id, employee_code: candPeople.get(id)?.employee_code ?? null, full_name: candPeople.get(id)?.full_name ?? null })).sort((a, b) => String(a.employee_code).localeCompare(String(b.employee_code)));
    // mặc định: hồ sơ của chính mình nếu có dữ liệu phát triển; quản lý/HR không có dữ liệu riêng thì mở người đầu tiên trong phạm vi
    const self = ctx.scope.employment_id;
    const ownHasData = Boolean(self && cand.some((c) => c.employment_id === self));
    const firstOther = cand.map((c) => c.employment_id).filter((id) => id !== self).sort((a, b) => String(candPeople.get(a)?.employee_code).localeCompare(String(candPeople.get(b)?.employee_code)))[0];
    const emp = f.employment_id ?? (ownHasData || !(ctx.has("development.manage") || ctx.has("performance.read")) ? self : firstOther ?? self) ?? selectable[0]?.employment_id ?? null;
    if (!emp) return sendOk(reply, { skills, selectable, employee: null, matrix: [], assessments: [], plans: [], coaching: null, notes: [], evidence: [] }, ctx.meta({ as_of: ctx.nowIso(), missing_reasons: { employee: "Chọn nhân sự để xem năng lực" } }));
    await assertDevVisible(ctx, emp);
    const p = (await peopleOf(ctx, [emp])).get(emp)!;
    const reqs = p.position_id ? await ctx.q<{ skill_id: string; required_level: number }>("SELECT skill_id, required_level FROM skill_requirements WHERE position_id = $1", [p.position_id]) : [];
    const ass = await ctx.q("SELECT id, skill_id, previous_level, level, proposed_level, course_completed, work_evidence_ids, work_evidence_assessed, method, reason, assessed_by, assessed_at FROM skill_assessments WHERE employment_id = $1 ORDER BY assessed_at DESC", [emp]);
    const users = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [[...new Set(ass.map((a) => a.assessed_by))]]);
    const un = new Map(users.rows.map((u) => [u.id, u.name]));
    const latest = new Map<string, Record<string, any>>();
    for (const a of ass) if (!latest.has(a.skill_id)) latest.set(a.skill_id, a);
    const sk = new Map(skills.map((s) => [s.id, s]));
    const matrix = reqs.map((r) => {
      const a = latest.get(r.skill_id);
      const observed = a?.level ?? null;
      const gap = observed === null ? null : Math.max(0, Number(r.required_level) - Number(observed));
      return { skill_id: r.skill_id, name: sk.get(r.skill_id)?.name ?? r.skill_id, category: sk.get(r.skill_id)?.category ?? null, required_level: Number(r.required_level), observed_level: observed === null ? null : Number(observed), gap, status: observed === null ? "not_assessed" : gap === 0 ? "meets" : "gap", suggested_action: actionFor(gap), last_assessed_at: a ? iso(a.assessed_at) : null, note: observed === null ? "Chưa đánh giá: chưa có dữ liệu, không coi là yếu" : a && a.course_completed && !a.work_evidence_assessed ? "Đã học xong, chờ bằng chứng công việc để đánh giá lại" : null };
    });
    const plansRaw = await ctx.q("SELECT id, kind, title, goal, period_from, period_to, owner_employment_id, support, checkin_cadence, status, approved_by, approved_at, employee_ack_at, decision_note, created_by, created_at, updated_at, version FROM development_plans WHERE employment_id = $1 AND legal_entity_id = $2 ORDER BY kind, created_at", [emp, e.id]);
    const redacted: string[] = [];
    const showPip = canSeePip(ctx, emp);
    if (!showPip && plansRaw.some((x) => x.kind === "pip")) redacted.push("plans.pip");
    const plansVisible = plansRaw.filter((x) => x.kind !== "pip" || showPip);
    const actions = plansVisible.length ? await ctx.q("SELECT id, plan_id, skill_id, kind, title, success_criteria, due_date, status, evidence_ids, completed_at, sort_order, version FROM development_actions WHERE plan_id = ANY($1) ORDER BY plan_id, sort_order", [plansVisible.map((x) => x.id)]) : [];
    const owners = await peopleOf(ctx, plansVisible.map((x) => x.owner_employment_id));
    const approverIds = [...new Set(plansVisible.map((x) => x.approved_by).filter(Boolean))];
    const ap = approverIds.length ? await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [approverIds]) : { rows: [] as { id: string; name: string }[] };
    const apn = new Map(ap.rows.map((u) => [u.id, u.name]));
    const plans = plansVisible.map((x) => ({ ...x, period_from: dateStr(x.period_from), period_to: dateStr(x.period_to), approved_at: iso(x.approved_at), employee_ack_at: iso(x.employee_ack_at), created_at: iso(x.created_at), updated_at: iso(x.updated_at), version: Number(x.version), owner_name: owners.get(x.owner_employment_id)?.full_name ?? null, approved_by_name: x.approved_by ? apn.get(x.approved_by) ?? x.approved_by : null, actions: actions.filter((a) => a.plan_id === x.id).map((a) => ({ ...a, due_date: dateStr(a.due_date), completed_at: iso(a.completed_at), version: Number(a.version), skill_name: a.skill_id ? sk.get(a.skill_id)?.name ?? null : null })) }));
    const notesRaw = await ctx.q("SELECT id, plan_id, author_user_id, author_name, body, session_date, next_session, injection_flag, created_at FROM coaching_notes WHERE employment_id = $1 AND legal_entity_id = $2 ORDER BY session_date DESC", [emp, e.id]);
    const notes = notesRaw.filter((n) => canSeeCoaching(ctx, emp, n.author_user_id)).map((n) => ({ ...n, session_date: dateStr(n.session_date), next_session: dateStr(n.next_session), created_at: iso(n.created_at) }));
    if (notesRaw.length > notes.length) redacted.push("coaching_notes");
    const devPlan = plansVisible.find((x) => x.kind === "development");
    const coaching = devPlan ? { coach_name: owners.get(devPlan.owner_employment_id)?.full_name ?? null, cadence: devPlan.checkin_cadence, last_session: notesRaw[0] ? dateStr(notesRaw[0].session_date) : null, next_session: notesRaw[0] ? dateStr(notesRaw[0].next_session) : null } : null;
    const evidence = await ctx.q("SELECT id, kind, title, source, status, created_at FROM performance_evidence WHERE employment_id = $1 ORDER BY created_at DESC LIMIT 30", [emp]);
    return sendOk(reply, {
      skills, selectable,
      employee: { employment_id: emp, employee_code: p.employee_code, full_name: p.full_name, unit_name: p.unit_name, position_title: p.position_title, is_self: isSelf(ctx, emp) },
      matrix,
      assessments: ass.map((a) => ({ ...a, assessed_at: iso(a.assessed_at), assessed_by_name: un.get(a.assessed_by) ?? a.assessed_by, skill_name: sk.get(a.skill_id)?.name ?? a.skill_id })),
      plans, coaching, notes,
      evidence: evidence.map((x) => ({ ...x, created_at: iso(x.created_at) })),
      permissions: { can_manage: ctx.has("development.manage") && !isSelf(ctx, emp), can_approve_pip: ctx.has("performance.manage") && !isSelf(ctx, emp), can_complete: isSelf(ctx, emp) || ctx.has("development.manage") }
    }, ctx.meta({ as_of: ctx.nowIso(), redacted_fields: redacted, missing_reasons: matrix.some((m) => m.observed_level === null) ? { observed_level: "Một số kỹ năng chưa được đánh giá; không coi là yếu" } : undefined }));
  });

  const actionInput = z.strictObject({ kind: z.enum(["training", "coaching", "practice", "work_evidence", "pip_goal"]), title: z.string().trim().min(5).max(300), skill_id: z.string().max(80).nullable().optional(), success_criteria: z.string().trim().max(500).nullable().optional(), due_date: date });

  app.post("/api/v1/development-plans", async (req, reply) =>
    withIdempotency(req, reply, "POST /development-plans", async () => {
      const ctx = req.ctx;
      ctx.require("development.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: z.string().max(80), kind: z.enum(["development", "pip"]), title: z.string().trim().min(5).max(200), goal: z.string().trim().min(10).max(1000), period_from: date, period_to: date, owner_employment_id: z.string().max(80), support: z.string().trim().max(1000).nullable().optional(), checkin_cadence: z.string().trim().max(60).nullable().optional(), actions: z.array(actionInput).min(1).max(12) }).parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      if (isSelf(ctx, b.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Không tự lập kế hoạch phát triển chính thức cho mình; cần quản lý hoặc coach");
      const owner = (await ctx.q("SELECT id FROM employments WHERE id = $1 AND legal_entity_id = $2", [b.owner_employment_id, e.id]))[0];
      if (!owner) throw new DomainError("NOT_FOUND", "Người phụ trách không thuộc pháp nhân");
      if (b.period_from > b.period_to) throw new DomainError("VALIDATION_FAILED", "Thời gian kế hoạch không hợp lệ", { fieldErrors: { period_to: "Sau ngày bắt đầu" } });
      const late = b.actions.find((a) => a.due_date > b.period_to || a.due_date < b.period_from);
      if (late) throw new DomainError("VALIDATION_FAILED", "Thời hạn hành động phải nằm trong kế hoạch", { fieldErrors: { actions: late.title } });
      if (b.kind === "pip") {
        if (!b.support || b.support.length < 10) throw new DomainError("VALIDATION_FAILED", "PIP phải nêu rõ hình thức hỗ trợ", { fieldErrors: { support: "Bắt buộc" } });
        if (!b.checkin_cadence) throw new DomainError("VALIDATION_FAILED", "PIP phải có lịch check-in", { fieldErrors: { checkin_cadence: "Bắt buộc" } });
        if (b.actions.some((a) => a.kind === "pip_goal" && !a.success_criteria)) throw new DomainError("VALIDATION_FAILED", "Mục tiêu PIP cần tiêu chí đạt khả thi", { fieldErrors: { actions: "Thiếu tiêu chí đạt" } });
        if (!b.actions.some((a) => a.kind === "pip_goal")) throw new DomainError("VALIDATION_FAILED", "PIP cần ít nhất một mục tiêu cải thiện", { fieldErrors: { actions: "Thêm mục tiêu PIP" } });
      }
      const skillIds = b.actions.map((a) => a.skill_id).filter(Boolean) as string[];
      if (skillIds.length) {
        const ok = await ctx.q("SELECT id FROM skills WHERE id = ANY($1) AND legal_entity_id = $2", [skillIds, e.id]);
        if (ok.length !== new Set(skillIds).size) throw new DomainError("VALIDATION_FAILED", "Kỹ năng không hợp lệ", { fieldErrors: { actions: "skill_id" } });
      }
      const id = newId(b.kind === "pip" ? "pip" : "dp");
      const status = b.kind === "pip" ? "draft" : "active";
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO development_plans (id, tenant_id, legal_entity_id, employment_id, kind, title, goal, period_from, period_to, owner_employment_id, support, checkin_cadence, status, approved_by, approved_at, decision_note, created_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$18,1)",
          [id, ctx.tenant.id, e.id, b.employment_id, b.kind, b.title, b.goal, b.period_from, b.period_to, b.owner_employment_id, b.support ?? null, b.checkin_cadence ?? null, status, status === "active" ? ctx.user.id : null, status === "active" ? now : null, b.kind === "pip" ? PIP_NOTE : null, ctx.user.id, now]);
        let i = 0;
        for (const a of b.actions) {
          i++;
          await q.query("INSERT INTO development_actions (id, tenant_id, plan_id, skill_id, kind, title, success_criteria, due_date, status, sort_order, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'not_started',$9,$10,1)", [newId("da"), ctx.tenant.id, id, a.skill_id ?? null, a.kind, a.title, a.success_criteria ?? null, a.due_date, i, now]);
        }
        await ctx.audit(q, { action: `development_plan.create_${b.kind}`, object_type: "development_plan", object_id: id, summary: b.kind === "pip" ? "Lập PIP (nháp, chờ HR phê duyệt; không phải quyết định lao động)" : `Lập kế hoạch phát triển ${b.actions.length} hành động` });
      });
      return { status: 201, body: { data: { id, kind: b.kind, status, decision_note: b.kind === "pip" ? PIP_NOTE : null }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/development-plans/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /development-plans/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("performance.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const pl = (await ctx.q<{ id: string; employment_id: string; status: string; version: number; created_by: string; kind: string }>("SELECT id, employment_id, status, version, created_by, kind FROM development_plans WHERE id = $1 AND legal_entity_id = $2", [id, ctx.requireEntity().id]))[0];
      if (!pl) throw new DomainError("NOT_FOUND");
      await assertDevVisible(ctx, pl.employment_id);
      assertVersion(pl.version, b.expected_version, "Kế hoạch");
      if (pl.status !== "draft") throw new DomainError("CONFLICT", "Chỉ phê duyệt kế hoạch nháp");
      if (pl.created_by === ctx.user.id || isSelf(ctx, pl.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Người lập hoặc người trong kế hoạch không tự phê duyệt");
      await ctx.tx(async (q) => {
        await q.query("UPDATE development_plans SET status = 'active', approved_by = $2, approved_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [id, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "development_plan.approve", object_type: "development_plan", object_id: id, summary: `Phê duyệt ${pl.kind === "pip" ? "PIP (kế hoạch hỗ trợ)" : "kế hoạch phát triển"}`, reason: b.note ?? null });
      });
      return { status: 200, body: { data: { id, status: "active", version: Number(pl.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Giao học phần / hành động mới cho kế hoạch. */
  app.post("/api/v1/development-plans/:id/actions", async (req, reply) =>
    withIdempotency(req, reply, "POST /development-plans/:id/actions", async () => {
      const ctx = req.ctx;
      ctx.require("development.manage");
      const { id } = req.params as { id: string };
      const b = z.strictObject({ ...actionInput.shape, expected_version: z.number().int().min(1) }).parse(req.body ?? {});
      const pl = (await ctx.q<{ id: string; employment_id: string; status: string; version: number; period_from: string; period_to: string; kind: string }>("SELECT id, employment_id, status, version, period_from, period_to, kind FROM development_plans WHERE id = $1 AND legal_entity_id = $2", [id, ctx.requireEntity().id]))[0];
      if (!pl) throw new DomainError("NOT_FOUND");
      await assertDevVisible(ctx, pl.employment_id);
      if (isSelf(ctx, pl.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Không tự giao học phần cho kế hoạch của mình");
      if (pl.kind === "pip" && !canSeePip(ctx, pl.employment_id)) throw new DomainError("NOT_FOUND");
      assertVersion(pl.version, b.expected_version, "Kế hoạch");
      if (["completed", "cancelled"].includes(pl.status)) throw new DomainError("CONFLICT", "Kế hoạch đã đóng");
      if (b.due_date < dateStr(pl.period_from)! || b.due_date > dateStr(pl.period_to)!) throw new DomainError("VALIDATION_FAILED", "Thời hạn phải nằm trong kế hoạch", { fieldErrors: { due_date: `${dateStr(pl.period_from)} đến ${dateStr(pl.period_to)}` } });
      const n = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM development_actions WHERE plan_id = $1", [id]))[0].n;
      const aid = newId("da");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO development_actions (id, tenant_id, plan_id, skill_id, kind, title, success_criteria, due_date, status, sort_order, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'not_started',$9,$10,1)", [aid, ctx.tenant.id, id, b.skill_id ?? null, b.kind, b.title, b.success_criteria ?? null, b.due_date, Number(n) + 1, ctx.nowIso()]);
        await q.query("UPDATE development_plans SET version = version + 1, updated_at = $2 WHERE id = $1", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "development_action.assign", object_type: "development_plan", object_id: id, summary: `Giao ${b.kind === "training" ? "học phần" : "hành động"} "${b.title}"` });
      });
      return { status: 201, body: { data: { id: aid, plan_id: id, plan_version: Number(pl.version) + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Ghi hoàn thành hành động: KHÔNG thay đổi mức năng lực (cần đánh giá lại có bằng chứng). */
  app.post("/api/v1/development-actions/:id/complete", async (req, reply) =>
    withIdempotency(req, reply, "POST /development-actions/:id/complete", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const b = z.strictObject({ expected_version: z.number().int().min(1), evidence_ids: z.array(z.string().max(80)).max(10).default([]) }).parse(req.body ?? {});
      const a = (await ctx.q<{ id: string; plan_id: string; kind: string; status: string; version: number; employment_id: string; plan_kind: string }>("SELECT a.id, a.plan_id, a.kind, a.status, a.version, p.employment_id, p.kind AS plan_kind FROM development_actions a JOIN development_plans p ON p.id = a.plan_id WHERE a.id = $1 AND p.legal_entity_id = $2", [id, ctx.requireEntity().id]))[0];
      if (!a) throw new DomainError("NOT_FOUND");
      await assertDevVisible(ctx, a.employment_id);
      if (!isSelf(ctx, a.employment_id)) ctx.require("development.manage");
      if (a.plan_kind === "pip" && !canSeePip(ctx, a.employment_id)) throw new DomainError("NOT_FOUND");
      assertVersion(a.version, b.expected_version, "Hành động");
      if (["completed", "cancelled"].includes(a.status)) throw new DomainError("CONFLICT", "Hành động đã hoàn tất");
      if (["work_evidence", "practice"].includes(a.kind) && !b.evidence_ids.length) throw new DomainError("VALIDATION_FAILED", "Cần đính kèm sản phẩm công việc", { fieldErrors: { evidence_ids: "Bắt buộc" } });
      if (b.evidence_ids.length) {
        const ok = await ctx.q<{ id: string }>("SELECT id FROM performance_evidence WHERE id = ANY($1) AND employment_id = $2", [b.evidence_ids, a.employment_id]);
        if (ok.length !== new Set(b.evidence_ids).size) throw new DomainError("VALIDATION_FAILED", "Bằng chứng không thuộc hồ sơ này", { fieldErrors: { evidence_ids: "Không hợp lệ" } });
      }
      const next = ["work_evidence", "practice"].includes(a.kind) ? "submitted" : "completed";
      await ctx.tx(async (q) => {
        await q.query("UPDATE development_actions SET status = $2, evidence_ids = $3, completed_at = $4, version = version + 1 WHERE id = $1", [id, next, b.evidence_ids, ctx.nowIso()]);
        await ctx.audit(q, { action: "development_action.complete", object_type: "development_plan", object_id: a.plan_id, summary: next === "submitted" ? "Nộp sản phẩm công việc, chờ đánh giá lại" : "Hoàn thành học phần; mức năng lực giữ nguyên tới khi có bằng chứng công việc được đánh giá" });
      });
      return { status: 200, body: { data: { id, status: next, skill_level_changed: false, note: "Hoàn thành học phần không tự nâng mức năng lực; cần đánh giá lại dựa trên bằng chứng công việc" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Đánh giá lại năng lực: mức chỉ thay đổi khi có bằng chứng công việc được đánh giá (T105). */
  app.post("/api/v1/skill-assessments", async (req, reply) =>
    withIdempotency(req, reply, "POST /skill-assessments", async () => {
      const ctx = req.ctx;
      ctx.require("development.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: z.string().max(80), skill_id: z.string().max(80), proposed_level: z.number().int().min(1).max(5), course_completed: z.boolean().default(false), work_evidence_ids: z.array(z.string().max(80)).max(10).default([]), work_evidence_assessed: z.boolean().default(false), reason: z.string().trim().min(10, "Ghi căn cứ đánh giá").max(1000) }).parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      if (isSelf(ctx, b.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Không tự đánh giá chính thức năng lực của mình");
      const sk = (await ctx.q("SELECT id, name FROM skills WHERE id = $1 AND legal_entity_id = $2", [b.skill_id, e.id]))[0];
      if (!sk) throw new DomainError("NOT_FOUND", "Kỹ năng không tồn tại");
      let validEvidence = false;
      if (b.work_evidence_ids.length) {
        const ok = await ctx.q<{ id: string; kind: string; status: string }>("SELECT id, kind, status FROM performance_evidence WHERE id = ANY($1) AND employment_id = $2", [b.work_evidence_ids, b.employment_id]);
        if (ok.length !== new Set(b.work_evidence_ids).size) throw new DomainError("VALIDATION_FAILED", "Bằng chứng không thuộc hồ sơ này", { fieldErrors: { work_evidence_ids: "Không hợp lệ" } });
        // chứng chỉ khoá học không phải bằng chứng công việc
        validEvidence = ok.some((x) => x.kind !== "course_certificate" && !["missing", "rejected"].includes(x.status));
      }
      const prev = (await ctx.q<{ level: number | null; assessed_at: string }>("SELECT level, assessed_at FROM skill_assessments WHERE employment_id = $1 AND skill_id = $2 ORDER BY assessed_at DESC LIMIT 1", [b.employment_id, b.skill_id]))[0];
      // thời điểm đánh giá tăng nghiêm ngặt để "lần mới nhất" luôn xác định
      const at = new Date(Math.max(ctx.now().getTime(), prev ? new Date(prev.assessed_at).getTime() + 1 : 0)).toISOString();
      const prevLevel = prev?.level ?? null;
      const assessed = b.work_evidence_assessed && validEvidence;
      const res = skillLevelAfter({ current: prevLevel ?? 0, course_completed: b.course_completed, work_evidence_assessed: assessed, assessed_level: b.proposed_level });
      const level = assessed ? res.level : prevLevel;
      const blocked = !assessed && b.proposed_level !== prevLevel ? `${res.reason}. Mức đề xuất ${b.proposed_level} chưa được áp dụng.` : null;
      const id = newId("ska");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO skill_assessments (id, tenant_id, legal_entity_id, employment_id, skill_id, previous_level, level, proposed_level, course_completed, work_evidence_ids, work_evidence_assessed, method, reason, assessed_by, assessed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)", [id, ctx.tenant.id, e.id, b.employment_id, b.skill_id, prevLevel, level, b.proposed_level, b.course_completed, b.work_evidence_ids, assessed, assessed ? "manager_review" : b.course_completed ? "course_completion" : "manager_review", `${res.reason}. ${b.reason}`, ctx.user.id, at]);
        await ctx.audit(q, { action: "skill.assess", object_type: "employment", object_id: b.employment_id, summary: `Đánh giá lại ${sk.name}: ${prevLevel ?? "chưa có"} → ${level ?? "chưa có"}${blocked ? " (giữ nguyên, thiếu bằng chứng công việc)" : ""}`, reason: b.reason });
      });
      return { status: 201, body: { data: { id, skill_id: b.skill_id, previous_level: prevLevel, level, proposed_level: b.proposed_level, level_changed: level !== prevLevel, work_evidence_assessed: assessed, reason: res.reason, blocked_reason: blocked }, meta: ctx.meta({ warnings: blocked ? [blocked] : [] }) } };
    }, { required: true })
  );

  app.post("/api/v1/coaching-notes", async (req, reply) =>
    withIdempotency(req, reply, "POST /coaching-notes", async () => {
      const ctx = req.ctx;
      ctx.require("development.manage");
      const e = ctx.requireEntity();
      const b = z.strictObject({ employment_id: z.string().max(80), plan_id: z.string().max(80).nullable().optional(), body: z.string().trim().min(10).max(3000), session_date: date, next_session: date.nullable().optional() }).parse(req.body ?? {});
      await ctx.assertEmploymentVisible(b.employment_id);
      if (isSelf(ctx, b.employment_id)) throw new DomainError("SEGREGATION_VIOLATION", "Ghi chú coaching do coach hoặc quản lý ghi");
      if (b.plan_id) {
        const pl = (await ctx.q("SELECT id FROM development_plans WHERE id = $1 AND employment_id = $2 AND legal_entity_id = $3", [b.plan_id, b.employment_id, e.id]))[0];
        if (!pl) throw new DomainError("NOT_FOUND");
      }
      if (b.next_session && b.next_session < b.session_date) throw new DomainError("VALIDATION_FAILED", "Phiên tiếp theo phải sau phiên này", { fieldErrors: { next_session: "Không hợp lệ" } });
      const id = newId("cn");
      const flag = injectionFlag(b.body);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO coaching_notes (id, tenant_id, legal_entity_id, employment_id, plan_id, author_user_id, author_name, body, session_date, next_session, injection_flag, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [id, ctx.tenant.id, e.id, b.employment_id, b.plan_id ?? null, ctx.user.id, ctx.user.name, b.body, b.session_date, b.next_session ?? null, flag, ctx.nowIso()]);
        await ctx.audit(q, { action: "coaching_note.create", object_type: "employment", object_id: b.employment_id, summary: "Thêm ghi chú coaching riêng tư (không ghi nội dung vào nhật ký)" });
      });
      return { status: 201, body: { data: { id, injection_flag: flag }, meta: ctx.meta() } };
    }, { required: true })
  );
}
