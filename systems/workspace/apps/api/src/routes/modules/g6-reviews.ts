/**
 * G6 · M27: đánh giá và trao đổi định kỳ. Quy trình: tự đánh giá → quản lý đánh giá → trao đổi → xác nhận → chốt;
 * yêu cầu xem xét (appeal) mở phiên bản mới và giữ nguyên bản đã chốt trong review_versions.
 * Quyền đọc: nhân viên (của mình), quản lý trực tiếp của đánh giá, review.read_all. Nhân sự chỉ có review.cycle_manage
 * xem tiến độ chu kỳ theo số lượng. Quản trị kỹ thuật và khách không đọc đánh giá cá nhân (404, AC13).
 * Nhân viên không sửa phần của quản lý và ngược lại. Không tự động dùng điểm cho lương hay kỷ luật.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { assertTransition, newId } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { lite, membersLite } from "../../lib/common";
import { notify } from "../../lib/notify";
import { NO_AUTO_HR_NOTE, NO_SURVEILLANCE_NOTE, STAGE_LABEL, STAGE_ORDER, addFileRefs, checkEvidenceFiles, dateStr, denyGuest, iso, memberPeriodScore } from "./g6-shared";

interface Assessment { score_pct?: number | null; summary?: string; strengths?: string[]; improvements?: string[]; evidence_file_ids?: string[]; submitted_at?: string | null; revised_at?: string | null }
interface ReviewRow {
  id: string; cycle_id: string; member_id: string; manager_member_id: string; stage: string;
  self_assessment: Assessment | null; manager_assessment: Assessment | null; discussion: { notes?: string; held_at?: string; recorded_by?: string } | null;
  development_plan: { text: string; due_date?: string | null }[] | null; employee_feedback: string | null; employee_confirmed_at: unknown; manager_confirmed_at: unknown; closed_at: unknown;
  version_no: number; created_at: unknown; updated_at: unknown; version: number;
  appeal: { reason?: string; requested_at?: string; requested_by?: string; resolved_at?: string | null; resolution?: string | null; resolved_by?: string | null } | null;
}
interface CycleRow { id: string; name: string; period_id: string | null; start_date: unknown; end_date: unknown; status: string; period_label: string | null; period_code: string | null }
type Role = "self" | "manager" | "hr_reader";

const REVIEW_COLS = "id, cycle_id, member_id, manager_member_id, stage, self_assessment, manager_assessment, discussion, development_plan, employee_feedback, employee_confirmed_at, manager_confirmed_at, closed_at, version_no, created_at, updated_at, version, appeal";

async function cycles(ctx: Ctx): Promise<CycleRow[]> {
  return ctx.q<CycleRow>("SELECT rc.id, rc.name, rc.period_id, rc.start_date, rc.end_date, rc.status, gp.label AS period_label, gp.code AS period_code FROM review_cycles rc LEFT JOIN goal_periods gp ON gp.id = rc.period_id ORDER BY rc.start_date DESC");
}

function cycleView(c: CycleRow) {
  return { id: c.id, name: c.name, status: c.status, status_label: c.status === "active" ? "Đang diễn ra" : c.status === "closed" ? "Đã kết thúc" : "Nháp", period_label: c.period_label, period_code: c.period_code, start_date: dateStr(c.start_date), end_date: dateStr(c.end_date) };
}

/** Đọc đánh giá theo quyền: chủ thể, quản lý của đánh giá, hoặc review.read_all. Người khác (kể cả quản trị kỹ thuật, khách) → 404. */
async function loadReview(ctx: Ctx, id: string): Promise<{ r: ReviewRow; role: Role }> {
  denyGuest(ctx);
  const r = (await ctx.q<ReviewRow>(`SELECT ${REVIEW_COLS} FROM reviews WHERE id = $1`, [id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  if (r.member_id === ctx.member.id) return { r, role: "self" };
  if (r.manager_member_id === ctx.member.id) return { r, role: "manager" };
  if (ctx.has("review.read_all")) return { r, role: "hr_reader" };
  throw new DomainError("NOT_FOUND");
}

function snapshotOf(r: ReviewRow, extra: Partial<ReviewRow> = {}) {
  const x = { ...r, ...extra };
  return { stage: x.stage, self_assessment: x.self_assessment, manager_assessment: x.manager_assessment, discussion: x.discussion, development_plan: x.development_plan ?? [], employee_feedback: x.employee_feedback, employee_confirmed_at: iso(x.employee_confirmed_at), manager_confirmed_at: iso(x.manager_confirmed_at), closed_at: iso(x.closed_at) };
}

function assessmentView(a: Assessment | null, visible: boolean) {
  if (!a) return null;
  if (!visible) return { hidden: true as const, note: "Bản nháp chưa gửi, chỉ người viết xem được" };
  return { score_pct: a.score_pct ?? null, summary: a.summary ?? "", strengths: a.strengths ?? [], improvements: a.improvements ?? [], evidence_file_ids: a.evidence_file_ids ?? [], submitted_at: a.submitted_at ?? null, revised_at: a.revised_at ?? null, submitted: Boolean(a.submitted_at) };
}

type Act = { allowed: boolean; reason: string | null };
const ok: Act = { allowed: true, reason: null };
const no = (reason: string): Act => ({ allowed: false, reason });

function actionsOf(ctx: Ctx, r: ReviewRow, role: Role) {
  const st = r.stage;
  const self = role === "self";
  const mgr = role === "manager";
  const notSelf = "Chỉ nhân viên được đánh giá thực hiện";
  const notMgr = "Chỉ quản lý trực tiếp của đánh giá thực hiện";
  const myConfirmed = self ? Boolean(r.employee_confirmed_at) : mgr ? Boolean(r.manager_confirmed_at) : false;
  return {
    save_self: !self ? no(notSelf) : st !== "self_review" ? no("Phần tự đánh giá đã gửi") : ok,
    submit_self: !self ? no(notSelf) : st !== "self_review" ? no("Phần tự đánh giá đã gửi") : !(r.self_assessment?.summary ?? "").trim() || r.self_assessment?.score_pct === null || r.self_assessment?.score_pct === undefined ? no("Cần kết quả (%) và tóm tắt trước khi gửi") : ok,
    save_manager: !mgr ? no(notMgr) : st !== "manager_review" && st !== "appeal" ? no(st === "self_review" ? "Chờ nhân viên gửi tự đánh giá" : "Phần đánh giá của quản lý đã gửi") : ok,
    submit_manager: !mgr ? no(notMgr) : st !== "manager_review" ? no(st === "self_review" ? "Chờ nhân viên gửi tự đánh giá" : "Không ở bước quản lý đánh giá") : !(r.manager_assessment?.summary ?? "").trim() || r.manager_assessment?.score_pct === null || r.manager_assessment?.score_pct === undefined ? no("Cần kết quả (%) và nhận xét trước khi gửi") : ok,
    return_self: !mgr ? no(notMgr) : st !== "manager_review" ? no("Chỉ trả lại khi đang ở bước quản lý đánh giá") : ok,
    record_discussion: !mgr ? no(notMgr) : st !== "discussion" ? no("Chỉ ghi biên bản trao đổi ở bước Trao đổi") : ok,
    feedback: !self ? no(notSelf) : st !== "discussion" && st !== "confirmation" ? no("Phản hồi mở ở bước Trao đổi và Xác nhận") : ok,
    confirm: !self && !mgr ? no("Chỉ nhân viên và quản lý xác nhận") : st !== "confirmation" ? no("Chỉ xác nhận ở bước Xác nhận") : myConfirmed ? no("Bạn đã xác nhận, chờ bên còn lại") : ok,
    appeal: !self ? no(notSelf) : st !== "closed" ? no("Chỉ yêu cầu xem xét khi đánh giá đã chốt") : ok,
    resolve_appeal: !(mgr || (role === "hr_reader" && ctx.has("review.read_all"))) ? no("Quản lý hoặc Nhân sự có quyền đọc đánh giá xử lý") : st !== "appeal" ? no("Không có yêu cầu xem xét đang mở") : ok
  };
}

async function reviewView(ctx: Ctx, r: ReviewRow, role: Role) {
  const cyc = (await cycles(ctx)).find((c) => c.id === r.cycle_id) ?? null;
  const versions = await ctx.q<{ id: string; version_no: number; snapshot: any; reason: string | null; created_by: string; created_at: unknown }>("SELECT id, version_no, snapshot, reason, created_by, created_at FROM review_versions WHERE review_id = $1 ORDER BY version_no", [r.id]);
  const map = await membersLite(ctx, [r.member_id, r.manager_member_id, r.discussion?.recorded_by, r.appeal?.requested_by, r.appeal?.resolved_by, ...versions.map((v) => v.created_by)]);
  const kpi = cyc?.period_id ? await memberPeriodScore(ctx, r.member_id, cyc.period_id) : { goal_id: null, total: null, reason_null: "Chu kỳ chưa gắn kỳ mục tiêu" };
  const stageIdx = r.stage === "appeal" ? STAGE_ORDER.length - 1 : STAGE_ORDER.indexOf(r.stage as (typeof STAGE_ORDER)[number]);
  return {
    id: r.id,
    cycle: cyc ? cycleView(cyc) : null,
    member: lite(map, r.member_id),
    manager: lite(map, r.manager_member_id),
    viewer_role: role,
    stage: r.stage,
    stage_label: STAGE_LABEL[r.stage] ?? r.stage,
    steps: STAGE_ORDER.map((s, i) => ({ key: s, label: STAGE_LABEL[s], state: r.stage === "closed" || i < stageIdx ? "done" : i === stageIdx ? (r.stage === "appeal" ? "appeal" : "current") : "todo" })),
    version_no: r.version_no,
    version: r.version,
    self_assessment: assessmentView(r.self_assessment, role === "self" || Boolean(r.self_assessment?.submitted_at)),
    manager_assessment: assessmentView(r.manager_assessment, role === "manager" || Boolean(r.manager_assessment?.submitted_at)),
    discussion: r.discussion ? { notes: r.discussion.notes ?? "", held_at: r.discussion.held_at ?? null, recorded_by: lite(map, r.discussion.recorded_by) } : null,
    development_plan: r.development_plan ?? [],
    employee_feedback: r.employee_feedback,
    employee_confirmed_at: iso(r.employee_confirmed_at),
    manager_confirmed_at: iso(r.manager_confirmed_at),
    closed_at: iso(r.closed_at),
    appeal: r.appeal ? { reason: r.appeal.reason ?? "", requested_at: r.appeal.requested_at ?? null, requested_by: lite(map, r.appeal.requested_by), resolved_at: r.appeal.resolved_at ?? null, resolution: r.appeal.resolution ?? null, resolved_by: lite(map, r.appeal.resolved_by) } : null,
    versions: versions.map((v) => ({ id: v.id, version_no: v.version_no, reason: v.reason, created_by: lite(map, v.created_by), created_at: iso(v.created_at), self_score: v.snapshot?.self_assessment?.score_pct ?? null, manager_score: v.snapshot?.manager_assessment?.score_pct ?? null, closed_at: v.snapshot?.closed_at ?? null, snapshot: v.snapshot })),
    kpi_result: { total: kpi.total, reason_null: kpi.reason_null, period_code: cyc?.period_code ?? null },
    actions: actionsOf(ctx, r, role),
    notes: [NO_SURVEILLANCE_NOTE, NO_AUTO_HR_NOTE],
    updated_at: iso(r.updated_at)
  };
}

const zList = z.array(z.string().trim().min(1).max(500)).max(10);
const zPlan = z.array(z.strictObject({ text: z.string().trim().min(1).max(500), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() })).max(10);

async function writeReview(ctx: Ctx, q: Queryable, r: ReviewRow, expected: number, patch: Partial<Record<keyof ReviewRow, unknown>>): Promise<number> {
  const cols = Object.keys(patch);
  const params: unknown[] = [r.id, expected, ctx.nowIso()];
  const sets = cols.map((c) => {
    const v = (patch as Record<string, unknown>)[c];
    params.push(v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v);
    return `${c} = $${params.length}`;
  });
  const x = await q.query<{ version: number }>(`UPDATE reviews SET ${[...sets, "updated_at = $3", "version = version + 1"].join(", ")} WHERE id = $1 AND version = $2 RETURNING version`, params);
  if (!x.rows.length) throw new DomainError("VERSION_CONFLICT", `Đánh giá đã thay đổi (phiên bản hiện tại ${r.version}), tải lại trước khi lưu`, { currentVersion: r.version });
  return x.rows[0].version;
}

function checkVersion(r: ReviewRow, expected: number) {
  if (r.version !== expected) throw new DomainError("VERSION_CONFLICT", `Đánh giá đã thay đổi (phiên bản hiện tại ${r.version}), tải lại trước khi lưu`, { currentVersion: r.version });
}

function link(id: string) {
  return `/performance/reviews?review_id=${id}`;
}

export async function registerReviews(app: FastifyInstance) {
  app.get("/api/v1/performance/reviews", async (req, reply) => {
    const ctx = req.ctx;
    denyGuest(ctx);
    ctx.require("performance.self");
    const qy = z.object({ tab: z.enum(["mine", "team", "history"]).default("mine"), cycle_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const all = await cycles(ctx);
    const cycle = qy.cycle_id ? all.find((c) => c.id === qy.cycle_id) : all.find((c) => c.status === "active") ?? all[0];
    if (qy.cycle_id && !cycle) throw new DomainError("NOT_FOUND");
    const readAll = ctx.has("review.read_all");
    const mineRow = cycle ? (await ctx.q<ReviewRow>(`SELECT ${REVIEW_COLS} FROM reviews WHERE cycle_id = $1 AND member_id = $2`, [cycle.id, ctx.member.id]))[0] ?? null : null;
    const teamRows = cycle ? await ctx.q<ReviewRow>(`SELECT ${REVIEW_COLS} FROM reviews WHERE cycle_id = $1 AND member_id <> $2 AND (manager_member_id = $2 OR $3::boolean) ORDER BY updated_at DESC`, [cycle.id, ctx.member.id, readAll]) : [];
    const histRows = await ctx.q<ReviewRow>(`SELECT ${REVIEW_COLS} FROM reviews WHERE (member_id = $1 OR manager_member_id = $1) AND (stage IN ('closed','appeal') OR version_no > 1) ORDER BY updated_at DESC LIMIT 100`, [ctx.member.id]);
    const vcount = histRows.length ? await ctx.q<{ review_id: string; n: number }>("SELECT review_id, count(*)::int AS n FROM review_versions WHERE review_id = ANY($1) GROUP BY review_id", [histRows.map((r) => r.id)]) : [];
    const map = await membersLite(ctx, [...teamRows, ...histRows].flatMap((r) => [r.member_id, r.manager_member_id]));
    const item = (r: ReviewRow, role: Role) => ({
      id: r.id, cycle: cycleView(all.find((c) => c.id === r.cycle_id)!), member: lite(map, r.member_id), manager: lite(map, r.manager_member_id), relation: role, stage: r.stage, stage_label: STAGE_LABEL[r.stage] ?? r.stage,
      self_score: r.self_assessment?.submitted_at ? r.self_assessment.score_pct ?? null : null,
      manager_score: role === "manager" || r.manager_assessment?.submitted_at ? r.manager_assessment?.score_pct ?? null : null,
      version_no: r.version_no, versions: vcount.find((v) => v.review_id === r.id)?.n ?? 0, closed_at: iso(r.closed_at), updated_at: iso(r.updated_at)
    });
    const team = teamRows.map((r) => item(r, r.manager_member_id === ctx.member.id ? "manager" : "hr_reader"));
    const history = histRows.map((r) => item(r, r.member_id === ctx.member.id ? "self" : "manager"));
    return sendOk(reply, {
      tab: qy.tab,
      cycles: all.map(cycleView),
      cycle: cycle ? cycleView(cycle) : null,
      mine: mineRow ? await reviewView(ctx, mineRow, "self") : null,
      team,
      history,
      counts: { mine: mineRow ? 1 : 0, team: team.length, history: history.length },
      can: { manage_cycle: ctx.has("review.cycle_manage"), read_all: readAll },
      notes: [NO_SURVEILLANCE_NOTE, NO_AUTO_HR_NOTE]
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.get("/api/v1/performance/reviews/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
    return sendOk(reply, await reviewView(ctx, r, role), ctx.meta({ as_of: iso(r.updated_at), version: r.version }));
  });

  /** Tiến độ chu kỳ theo số lượng (Nhân sự quản lý chu kỳ). Không trả tên hay nội dung đánh giá. */
  app.get("/api/v1/performance/cycles/:id/progress", async (req, reply) => {
    const ctx = req.ctx;
    denyGuest(ctx);
    ctx.requireAny("review.cycle_manage", "review.read_all");
    const c = (await cycles(ctx)).find((x) => x.id === (req.params as { id: string }).id);
    if (!c) throw new DomainError("NOT_FOUND");
    const rows = await ctx.q<{ stage: string; department_id: string | null; department_name: string | null; n: number }>("SELECT r.stage, m.department_id, d.name AS department_name, count(*)::int AS n FROM reviews r JOIN members m ON m.id = r.member_id LEFT JOIN departments d ON d.id = m.department_id WHERE r.cycle_id = $1 GROUP BY r.stage, m.department_id, d.name", [c.id]);
    const byStage = [...STAGE_ORDER, "appeal"].map((s) => ({ stage: s, label: STAGE_LABEL[s], count: rows.filter((r) => r.stage === s).reduce((a, r) => a + r.n, 0) }));
    const deps = new Map<string, { department_id: string | null; name: string; total: number; closed: number; by_stage: Record<string, number> }>();
    for (const r of rows) {
      const k = r.department_id ?? "none";
      const d = deps.get(k) ?? { department_id: r.department_id, name: r.department_name ?? "Chưa gắn phòng", total: 0, closed: 0, by_stage: {} };
      d.total += r.n;
      if (r.stage === "closed") d.closed += r.n;
      d.by_stage[r.stage] = (d.by_stage[r.stage] ?? 0) + r.n;
      deps.set(k, d);
    }
    const total = rows.reduce((a, r) => a + r.n, 0);
    const closed = byStage.find((s) => s.stage === "closed")!.count;
    const end = dateStr(c.end_date);
    return sendOk(reply, { cycle: cycleView(c), total, closed, completion_rate: total ? closed / total : null, by_stage: byStage, by_department: [...deps.values()].sort((a, b) => a.name.localeCompare(b.name, "vi")), overdue_open: end && end < ctx.today() ? total - closed : 0, content_access: ctx.has("review.read_all"), note: ctx.has("review.read_all") ? null : "Bạn quản lý chu kỳ nhưng không có quyền đọc nội dung đánh giá cá nhân: chỉ xem số lượng theo bước." }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Lưu nháp tự đánh giá (chỉ nhân viên, bước Tự đánh giá). */
  app.patch("/api/v1/performance/reviews/:id/self", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /performance/reviews/:id/self", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ score_pct: z.number().min(0).max(200).nullable().optional(), summary: z.string().trim().max(4000).optional(), strengths: zList.optional(), improvements: zList.optional(), evidence_file_ids: z.array(z.string().max(80)).max(10).optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role !== "self") throw new DomainError("SCOPE_DENIED", "Quản lý không sửa phần tự đánh giá của nhân viên");
      if (r.stage !== "self_review") throw new DomainError("CONFLICT", "Phần tự đánh giá đã gửi, không sửa được ở bước này");
      checkVersion(r, body.expected_version);
      const refs = body.evidence_file_ids ? await checkEvidenceFiles(ctx, body.evidence_file_ids, { type: "review", id: r.id }) : [];
      const { expected_version: _v, ...rest } = body;
      const next: Assessment = { ...(r.self_assessment ?? {}), ...rest, submitted_at: null };
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, { self_assessment: next });
        await addFileRefs(ctx, q, refs, { type: "review", id: r.id });
        return nv;
      });
      return { status: 200, body: { data: { id: r.id, version: v, self_assessment: assessmentView(next, true) }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance/reviews/:id/submit-self", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/reviews/:id/submit-self", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role !== "self") throw new DomainError("SCOPE_DENIED", "Chỉ nhân viên được đánh giá gửi phần tự đánh giá");
      checkVersion(r, body.expected_version);
      const a = actionsOf(ctx, r, role).submit_self;
      if (!a.allowed) throw new DomainError(r.stage !== "self_review" ? "CONFLICT" : "VALIDATION_FAILED", a.reason ?? "Không gửi được");
      assertTransition("review", r.stage, "manager_review");
      const now = ctx.nowIso();
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, { stage: "manager_review", self_assessment: { ...(r.self_assessment ?? {}), submitted_at: now } });
        await ctx.audit(q, { action: "review.submit_self", object_type: "review", object_id: r.id, summary: "Gửi tự đánh giá" });
        await ctx.outbox(q, { aggregate_type: "review", aggregate_id: r.id, aggregate_version: nv, type: "review.self_submitted", payload: { review_id: r.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.manager_member_id], category: "task", kind: "review.self_submitted", title: `${ctx.member.display_name} đã gửi tự đánh giá`, body: "Đến lượt bạn đánh giá.", link: link(r.id), object_type: "review", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `review.self:${r.id}:${r.version_no}:${nv}`, at: now });
        return nv;
      });
      ctx.emit({ to: [r.member_id, r.manager_member_id], type: "performance.updated", data: { review_id: r.id } });
      return { status: 200, body: { data: { id: r.id, stage: "manager_review", version: v }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Lưu phần đánh giá của quản lý (bước Quản lý đánh giá hoặc khi xử lý yêu cầu xem xét). */
  app.patch("/api/v1/performance/reviews/:id/manager", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /performance/reviews/:id/manager", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ score_pct: z.number().min(0).max(200).nullable().optional(), summary: z.string().trim().max(4000).optional(), strengths: zList.optional(), improvements: zList.optional(), development_plan: zPlan.optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role !== "manager") throw new DomainError("SCOPE_DENIED", role === "self" ? "Nhân viên không sửa phần đánh giá của quản lý" : "Chỉ quản lý trực tiếp của đánh giá sửa phần này");
      const a = actionsOf(ctx, r, role).save_manager;
      if (!a.allowed) throw new DomainError("CONFLICT", a.reason ?? "Không sửa được ở bước này");
      checkVersion(r, body.expected_version);
      const { expected_version: _v, development_plan, ...rest } = body;
      const prev = r.manager_assessment ?? {};
      const next: Assessment = r.stage === "appeal" ? { ...prev, ...rest, revised_at: ctx.nowIso() } : { ...prev, ...rest, submitted_at: null };
      const patch: Partial<Record<keyof ReviewRow, unknown>> = { manager_assessment: next };
      if (development_plan) patch.development_plan = development_plan;
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, patch);
        if (r.stage === "appeal") await ctx.audit(q, { action: "review.manager_revise", object_type: "review", object_id: r.id, summary: "Điều chỉnh đánh giá của quản lý khi xem xét lại" });
        return nv;
      });
      return { status: 200, body: { data: { id: r.id, version: v, manager_assessment: assessmentView(next, true) }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance/reviews/:id/submit-manager", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/reviews/:id/submit-manager", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role !== "manager") throw new DomainError("SCOPE_DENIED", "Chỉ quản lý trực tiếp của đánh giá gửi phần này");
      checkVersion(r, body.expected_version);
      const a = actionsOf(ctx, r, role).submit_manager;
      if (!a.allowed) throw new DomainError(r.stage !== "manager_review" ? "CONFLICT" : "VALIDATION_FAILED", a.reason ?? "Không gửi được");
      assertTransition("review", r.stage, "discussion");
      const now = ctx.nowIso();
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, { stage: "discussion", manager_assessment: { ...(r.manager_assessment ?? {}), submitted_at: now } });
        await ctx.audit(q, { action: "review.submit_manager", object_type: "review", object_id: r.id, summary: "Gửi đánh giá của quản lý" });
        await ctx.outbox(q, { aggregate_type: "review", aggregate_id: r.id, aggregate_version: nv, type: "review.manager_submitted", payload: { review_id: r.id } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.member_id], category: "task", kind: "review.manager_submitted", title: `${ctx.member.display_name} đã gửi đánh giá của quản lý`, body: "Xem nhận xét và chuẩn bị trao đổi.", link: link(r.id), object_type: "review", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `review.mgr:${r.id}:${r.version_no}:${nv}`, at: now });
        return nv;
      });
      ctx.emit({ to: [r.member_id, r.manager_member_id], type: "performance.updated", data: { review_id: r.id } });
      return { status: 200, body: { data: { id: r.id, stage: "discussion", version: v }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance/reviews/:id/return-self", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/reviews/:id/return-self", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ reason: z.string().trim().min(5).max(1000), expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role !== "manager") throw new DomainError("SCOPE_DENIED", "Chỉ quản lý trực tiếp của đánh giá trả lại phần tự đánh giá");
      checkVersion(r, body.expected_version);
      assertTransition("review", r.stage, "self_review");
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, { stage: "self_review", self_assessment: { ...(r.self_assessment ?? {}), submitted_at: null } });
        await ctx.audit(q, { action: "review.return_self", object_type: "review", object_id: r.id, summary: "Trả lại phần tự đánh giá để bổ sung", reason: body.reason });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.member_id], category: "task", kind: "review.returned", title: "Quản lý đề nghị bổ sung phần tự đánh giá", body: body.reason, link: link(r.id), object_type: "review", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `review.ret:${r.id}:${nv}`, at: ctx.nowIso() });
        return nv;
      });
      ctx.emit({ to: [r.member_id, r.manager_member_id], type: "performance.updated", data: { review_id: r.id } });
      return { status: 200, body: { data: { id: r.id, stage: "self_review", version: v }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Ghi biên bản trao đổi (quản lý) → bước Xác nhận. */
  app.post("/api/v1/performance/reviews/:id/discussion", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/reviews/:id/discussion", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ notes: z.string().trim().min(5).max(4000), held_at: z.string().datetime({ offset: true }).nullable().optional(), development_plan: zPlan.optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role !== "manager") throw new DomainError("SCOPE_DENIED", "Quản lý ghi biên bản trao đổi");
      checkVersion(r, body.expected_version);
      assertTransition("review", r.stage, "confirmation");
      const now = ctx.nowIso();
      const patch: Partial<Record<keyof ReviewRow, unknown>> = { stage: "confirmation", discussion: { notes: body.notes, held_at: body.held_at ?? now, recorded_by: ctx.member.id }, employee_confirmed_at: null, manager_confirmed_at: null };
      if (body.development_plan) patch.development_plan = body.development_plan;
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, patch);
        await ctx.audit(q, { action: "review.discussion", object_type: "review", object_id: r.id, summary: "Ghi biên bản trao đổi đánh giá" });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.member_id], category: "task", kind: "review.confirm_requested", title: "Đánh giá chờ bạn xác nhận", body: "Kiểm tra nội dung trao đổi và xác nhận hoặc phản hồi.", link: link(r.id), object_type: "review", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `review.conf:${r.id}:${nv}`, at: now });
        return nv;
      });
      ctx.emit({ to: [r.member_id, r.manager_member_id], type: "performance.updated", data: { review_id: r.id } });
      return { status: 200, body: { data: { id: r.id, stage: "confirmation", version: v }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phản hồi (tuỳ chọn) của nhân viên về đánh giá của quản lý. */
  app.post("/api/v1/performance/reviews/:id/feedback", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/reviews/:id/feedback", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ body: z.string().trim().min(2).max(2000), expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role !== "self") throw new DomainError("SCOPE_DENIED", "Phản hồi do nhân viên được đánh giá gửi");
      const a = actionsOf(ctx, r, role).feedback;
      if (!a.allowed) throw new DomainError("CONFLICT", a.reason ?? "Không gửi phản hồi được ở bước này");
      checkVersion(r, body.expected_version);
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, { employee_feedback: body.body });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.manager_member_id], category: "task", kind: "review.feedback", title: `${ctx.member.display_name} phản hồi về đánh giá`, body: body.body.slice(0, 140), link: link(r.id), object_type: "review", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `review.fb:${r.id}:${nv}`, at: ctx.nowIso() });
        return nv;
      });
      ctx.emit({ to: [r.member_id, r.manager_member_id], type: "performance.updated", data: { review_id: r.id } });
      return { status: 200, body: { data: { id: r.id, version: v }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Nhân viên và quản lý cùng xác nhận → chốt + lưu phiên bản đã chốt. */
  app.post("/api/v1/performance/reviews/:id/confirm", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/reviews/:id/confirm", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role === "hr_reader") throw new DomainError("SCOPE_DENIED", "Chỉ nhân viên và quản lý xác nhận đánh giá");
      const a = actionsOf(ctx, r, role).confirm;
      if (!a.allowed) throw new DomainError("CONFLICT", a.reason ?? "Không xác nhận được");
      checkVersion(r, body.expected_version);
      const now = ctx.nowIso();
      const empAt = role === "self" ? now : iso(r.employee_confirmed_at);
      const mgrAt = role === "manager" ? now : iso(r.manager_confirmed_at);
      const closing = Boolean(empAt && mgrAt);
      if (closing) assertTransition("review", r.stage, "closed");
      const patch: Partial<Record<keyof ReviewRow, unknown>> = role === "self" ? { employee_confirmed_at: now } : { manager_confirmed_at: now };
      if (closing) Object.assign(patch, { stage: "closed", closed_at: now });
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, patch);
        if (closing) {
          await q.query("INSERT INTO review_versions (id, tenant_id, review_id, version_no, snapshot, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("rvv"), ctx.tenant.id, r.id, r.version_no, JSON.stringify(snapshotOf(r, { stage: "closed", employee_confirmed_at: empAt, manager_confirmed_at: mgrAt, closed_at: now })), r.version_no === 1 ? "Chốt đánh giá" : "Chốt lại", ctx.member.id, now]);
          await ctx.outbox(q, { aggregate_type: "review", aggregate_id: r.id, aggregate_version: nv, type: "review.closed", payload: { review_id: r.id, version_no: r.version_no } });
        }
        await ctx.audit(q, { action: closing ? "review.close" : "review.confirm", object_type: "review", object_id: r.id, summary: closing ? `Chốt đánh giá (phiên bản ${r.version_no})` : `${role === "self" ? "Nhân viên" : "Quản lý"} xác nhận đánh giá` });
        const other = role === "self" ? r.manager_member_id : r.member_id;
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [other], category: "task", kind: closing ? "review.closed" : "review.confirmed", title: closing ? "Đánh giá đã được chốt" : `${ctx.member.display_name} đã xác nhận đánh giá`, body: closing ? "Hai bên đã xác nhận. Bản đã chốt được lưu trong lịch sử." : "Chờ bạn xác nhận để chốt.", link: link(r.id), object_type: "review", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `review.confirm:${r.id}:${nv}`, at: now });
        return nv;
      });
      ctx.emit({ to: [r.member_id, r.manager_member_id], type: "performance.updated", data: { review_id: r.id } });
      return { status: 200, body: { data: { id: r.id, stage: closing ? "closed" : "confirmation", version: v, closed: closing }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Yêu cầu xem xét đánh giá đã chốt: mở phiên bản mới, giữ nguyên bản đã chốt trong lịch sử. */
  app.post("/api/v1/performance/reviews/:id/appeal", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/reviews/:id/appeal", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ reason: z.string().trim().min(10, "Nêu rõ lý do (ít nhất 10 ký tự)").max(2000), expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      if (role !== "self") throw new DomainError("SCOPE_DENIED", "Chỉ nhân viên được đánh giá gửi yêu cầu xem xét");
      checkVersion(r, body.expected_version);
      assertTransition("review", r.stage, "appeal");
      const now = ctx.nowIso();
      const hasSnap = (await ctx.q("SELECT 1 FROM review_versions WHERE review_id = $1 AND version_no = $2", [r.id, r.version_no])).length > 0;
      const v = await ctx.tx(async (q) => {
        if (!hasSnap) await q.query("INSERT INTO review_versions (id, tenant_id, review_id, version_no, snapshot, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("rvv"), ctx.tenant.id, r.id, r.version_no, JSON.stringify(snapshotOf(r)), "Bản đã chốt trước yêu cầu xem xét", ctx.member.id, now]);
        const nv = await writeReview(ctx, q, r, body.expected_version, { stage: "appeal", version_no: r.version_no + 1, appeal: { reason: body.reason, requested_at: now, requested_by: ctx.member.id, resolved_at: null, resolution: null, resolved_by: null } });
        await ctx.audit(q, { action: "review.appeal", object_type: "review", object_id: r.id, summary: `Yêu cầu xem xét đánh giá đã chốt (mở phiên bản ${r.version_no + 1})`, reason: body.reason });
        await ctx.outbox(q, { aggregate_type: "review", aggregate_id: r.id, aggregate_version: nv, type: "review.appealed", payload: { review_id: r.id, version_no: r.version_no + 1 } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.manager_member_id], category: "task", kind: "review.appeal", title: `${ctx.member.display_name} yêu cầu xem xét lại đánh giá`, body: body.reason.slice(0, 140), link: link(r.id), object_type: "review", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `review.appeal:${r.id}:${r.version_no + 1}`, at: now });
        return nv;
      });
      ctx.emit({ to: [r.member_id, r.manager_member_id], type: "performance.updated", data: { review_id: r.id } });
      return { status: 200, body: { data: { id: r.id, stage: "appeal", version: v, version_no: r.version_no + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/performance/reviews/:id/resolve-appeal", async (req, reply) =>
    withIdempotency(req, reply, "POST /performance/reviews/:id/resolve-appeal", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ resolution: z.string().trim().min(5).max(2000), expected_version: z.number().int() }).parse(req.body ?? {});
      const { r, role } = await loadReview(ctx, (req.params as { id: string }).id);
      const a = actionsOf(ctx, r, role).resolve_appeal;
      if (!a.allowed) throw new DomainError(role === "self" ? "SCOPE_DENIED" : "CONFLICT", a.reason ?? "Không xử lý được");
      checkVersion(r, body.expected_version);
      assertTransition("review", r.stage, "closed");
      const now = ctx.nowIso();
      const appeal = { ...(r.appeal ?? {}), resolved_at: now, resolution: body.resolution, resolved_by: ctx.member.id };
      const v = await ctx.tx(async (q) => {
        const nv = await writeReview(ctx, q, r, body.expected_version, { stage: "closed", closed_at: now, appeal });
        await q.query("INSERT INTO review_versions (id, tenant_id, review_id, version_no, snapshot, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("rvv"), ctx.tenant.id, r.id, r.version_no, JSON.stringify(snapshotOf(r, { stage: "closed", closed_at: now })), `Chốt lại sau yêu cầu xem xét: ${body.resolution}`, ctx.member.id, now]);
        await ctx.audit(q, { action: "review.resolve_appeal", object_type: "review", object_id: r.id, summary: `Xử lý yêu cầu xem xét, chốt phiên bản ${r.version_no}`, reason: body.resolution });
        await ctx.outbox(q, { aggregate_type: "review", aggregate_id: r.id, aggregate_version: nv, type: "review.closed", payload: { review_id: r.id, version_no: r.version_no } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [r.member_id], category: "task", kind: "review.appeal_resolved", title: "Yêu cầu xem xét đánh giá đã được xử lý", body: body.resolution.slice(0, 140), link: link(r.id), object_type: "review", object_id: r.id, actor_member_id: ctx.member.id, dedupe_key: `review.appeal_done:${r.id}:${r.version_no}`, at: now });
        return nv;
      });
      ctx.emit({ to: [r.member_id, r.manager_member_id], type: "performance.updated", data: { review_id: r.id } });
      return { status: 200, body: { data: { id: r.id, stage: "closed", version: v, version_no: r.version_no }, meta: ctx.meta() } };
    }, { required: true })
  );
}
