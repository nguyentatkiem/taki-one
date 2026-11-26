/**
 * S07 KPI và năng lực triển khai (/goals).
 * - Mục tiêu có baseline, target, kỳ, đơn vị, giả định có version và phụ thuộc; mọi thay đổi tạo goal_revisions bất biến.
 * - Mô phỏng: giờ cần của work_items theo vai trò so với capacity_plans (capacityCheck của @taki/domain);
 *   writer/editor/expert tính riêng; vượt công suất báo ràng buộc, KHÔNG tự tăng công suất hay ngân sách.
 * - Duyệt cần goal.approve; người tạo không tự duyệt; vượt công suất phải ghi nhận rõ ràng ràng buộc.
 * - Không biến target thành cam kết thứ hạng/TOP: chặn mục tiêu dạng thứ hạng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { capacityCheck, newId } from "@taki/domain";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { iso, minor, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { crmCohort, seoCost, PERIOD } from "../../lib/metrics";
import { today, userNames } from "./g1-shared";

const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
const zMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Tháng dạng YYYY-MM");
const RANK_PROMISE = /(top\s*\d+|\btop\b|thứ hạng|xếp hạng|\brank|vị trí\s*\d|position)/i;
const ROLES = ["writer", "editor", "expert", "technical", "developer", "publisher"] as const;
const DEFAULT_HOURS = { writer: 8, editor: 2, expert: 1 };
const ARTICLE_METRICS = new Set(["quality_pages_published", "articles_published", "content_published"]);

interface GoalRow { id: string; project_id: string; metric_key: string; label: string; unit: string; baseline: string | null; target: string; period_start: string; period_end: string; assumptions: unknown[]; dependencies: unknown[]; status: string; created_by: string; approved_by: string | null; approved_at: Date | null; version: number; created_at: Date; updated_at: Date }
const GOAL_COLS = "id, project_id, metric_key, label, unit, baseline::text AS baseline, target::text AS target, period_start::text AS period_start, period_end::text AS period_end, assumptions, dependencies, status, created_by, approved_by, approved_at, version, created_at, updated_at";

function nextMonth(ymd: string): string {
  const [y, m] = ymd.slice(0, 7).split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

function monthRange(month: string): { start: string; end: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, "0")}` };
}

async function loadGoal(ctx: Ctx, id: string): Promise<GoalRow> {
  const p = ctx.requireProject();
  const g = (await ctx.q<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE id = $1`, [id]))[0];
  if (!g || g.project_id !== p.id) throw new DomainError("NOT_FOUND");
  return g;
}

function snapshot(g: { label: string; unit: string; baseline: unknown; target: unknown; period_start: string; period_end: string; assumptions: unknown; dependencies: unknown; status: string; metric_key: string }) {
  return { metric_key: g.metric_key, label: g.label, unit: g.unit, baseline: g.baseline === null ? null : Number(g.baseline), target: Number(g.target), period_start: g.period_start, period_end: g.period_end, assumptions: g.assumptions, dependencies: g.dependencies, status: g.status };
}

const zScenario = z.strictObject({
  articles: z.number().int().min(0).max(500).optional(),
  hours_per_article: z.strictObject({ writer: z.number().min(0).max(100), editor: z.number().min(0).max(100), expert: z.number().min(0).max(100) }).optional(),
  revenue_target_minor: z.string().regex(/^\d{1,18}$/).optional(),
  aov_minor: z.string().regex(/^[1-9]\d{0,17}$/).optional(),
  close_rate: z.number().gt(0).max(1).optional()
});

/** Mô phỏng công suất + phân rã mục tiêu. Thuần đọc, không ghi DB. */
async function simulate(ctx: Ctx, projectId: string, month: string, goal: GoalRow | null, scenario: z.infer<typeof zScenario>) {
  const { start, end } = monthRange(month);
  const items = await ctx.q<{ id: string; title: string; role: string; estimate_hours: string; due_date: string | null; state: string; owner_user_id: string | null; kind: string }>(
    "SELECT id, title, role, estimate_hours::text AS estimate_hours, due_date::text AS due_date, state, owner_user_id, kind FROM work_items WHERE project_id = $1 AND state NOT IN ('done','cancelled') AND due_date BETWEEN $2 AND $3 ORDER BY due_date, id",
    [projectId, start, end]
  );
  const cap = await ctx.q<{ role: string; hours_capacity: number; note: string | null }>("SELECT role, hours_capacity, note FROM capacity_plans WHERE project_id = $1 AND month = $2", [projectId, month]);
  const capacity = Object.fromEntries(cap.map((c) => [c.role, Number(c.hours_capacity)]));
  const articles = scenario.articles ?? (goal && ARTICLE_METRICS.has(goal.metric_key) ? Math.round(Number(goal.target)) : 0);
  const hpa = scenario.hours_per_article ?? DEFAULT_HOURS;
  const demandRows = items.map((i) => ({ role: i.role, hours: Number(i.estimate_hours) }));
  if (articles > 0) for (const role of ["writer", "editor", "expert"] as const) demandRows.push({ role, hours: articles * hpa[role] });
  const checked = capacityCheck(demandRows, capacity);
  for (const r of ROLES) if (capacity[r] !== undefined && !checked.some((x) => x.role === r)) checked.push({ role: r, demand: 0, capacity: capacity[r], over: false });
  const order = ["writer", "editor", "expert", "technical", "developer", "publisher", "analyst", "strategist"];
  checked.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
  const roles = checked.map((r) => {
    const base = items.filter((i) => i.role === r.role).reduce((s, i) => s + Number(i.estimate_hours), 0);
    const scen = articles > 0 && ["writer", "editor", "expert"].includes(r.role) ? articles * hpa[r.role as "writer"] : 0;
    return {
      role: r.role,
      demand_hours: Math.round(r.demand * 10) / 10,
      backlog_hours: Math.round(base * 10) / 10,
      scenario_hours: Math.round(scen * 10) / 10,
      capacity_hours: r.capacity,
      over: r.over,
      gap_hours: r.capacity === null ? null : Math.round((r.demand - r.capacity) * 10) / 10,
      articles_capacity: ["writer", "editor", "expert"].includes(r.role) && r.capacity !== null && hpa[r.role as "writer"] > 0 ? Math.floor(Math.max(0, r.capacity - base) / hpa[r.role as "writer"]) : null,
      tracked: (ROLES as readonly string[]).includes(r.role),
      note: !(ROLES as readonly string[]).includes(r.role) ? "Vai trò không lập kế hoạch năng lực theo giờ: chỉ theo dõi, không chặn" : r.capacity === null ? "Chưa có kế hoạch năng lực cho vai trò này: coi là thiếu, không tự giả định" : null
    };
  });
  for (const r of roles) if (!r.tracked) r.over = false;
  const bottlenecks = roles.filter((r) => r.over);
  const editorial = roles.filter((r) => ["writer", "editor", "expert"].includes(r.role) && r.articles_capacity !== null);
  const articleCap = editorial.length === 3 ? Math.min(...editorial.map((r) => r.articles_capacity as number)) : null;
  const warnings: string[] = [];
  for (const b of bottlenecks) warnings.push(b.capacity_hours === null ? `Vai trò ${b.role}: chưa có năng lực tháng ${month}` : `Vai trò ${b.role} vượt ${b.gap_hours} giờ (${b.demand_hours}/${b.capacity_hours} giờ)`);
  const expert = roles.find((r) => r.role === "expert");
  if (expert?.over) warnings.push("Nút thắt chuyên gia: bài cần duyệt chuyên môn sẽ chờ; không tự tăng giờ chuyên gia");
  if (articles > 0 && articleCap !== null && articles > articleCap) warnings.push(`Kịch bản ${articles} bài/tháng vượt năng lực ${articleCap} bài (vượt ${articles - articleCap} bài)`);
  let decomposition: Record<string, unknown> | null = null;
  const revenue = scenario.revenue_target_minor ?? (goal && goal.unit === "VND" && /revenue/.test(goal.metric_key) ? String(Math.round(Number(goal.target))) : undefined);
  if (revenue && scenario.aov_minor && scenario.close_rate) {
    const rev = BigInt(revenue);
    const aov = BigInt(scenario.aov_minor);
    const orders = Number((rev + aov - 1n) / aov);
    const qualified = Math.ceil(orders / scenario.close_rate);
    decomposition = {
      revenue_target_minor: minor(rev), currency: "VND", aov_minor: minor(aov), close_rate: scenario.close_rate,
      orders_needed: orders, qualified_leads_needed: qualified,
      formulas: [`Số đơn cần = doanh thu mục tiêu / giá trị đơn trung bình = ${orders} đơn (làm tròn lên)`, `Lead đủ chuẩn cần = số đơn / tỷ lệ chốt ${(scenario.close_rate * 100).toLocaleString("vi-VN")}% = ${qualified} lead (làm tròn lên)`],
      assumptions_note: "Giả định kinh doanh do người dùng nhập; tách khỏi dự báo thứ hạng, không cam kết TOP"
    };
  } else if (revenue) {
    decomposition = { revenue_target_minor: revenue, currency: "VND", orders_needed: null, qualified_leads_needed: null, reason_null: "Thiếu giả định giá trị đơn trung bình hoặc tỷ lệ chốt: không tự suy ra" };
  }
  const names = await userNames(ctx, items.map((i) => i.owner_user_id));
  return {
    month,
    scenario: { articles, hours_per_article: hpa, source: scenario.articles !== undefined ? "người dùng nhập" : goal && ARTICLE_METRICS.has(goal.metric_key) ? "target của mục tiêu" : "chỉ backlog hiện có" },
    roles,
    bottlenecks: bottlenecks.map((b) => b.role),
    articles_capacity: articleCap,
    tasks_needing_review: items.filter((i) => i.role === "editor" || i.role === "expert").map((i) => ({ ...i, estimate_hours: Number(i.estimate_hours), owner_name: i.owner_user_id ? names.get(i.owner_user_id) ?? i.owner_user_id : null })),
    backlog: items.map((i) => ({ ...i, estimate_hours: Number(i.estimate_hours), owner_name: i.owner_user_id ? names.get(i.owner_user_id) ?? i.owner_user_id : null })),
    decomposition,
    warnings,
    policy: "Mô phỏng không tự tăng công suất hay ngân sách; target không phải cam kết thứ hạng"
  };
}

export async function registerGoals(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/goals", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.read");
    const p = ctx.requireProject();
    const f = z.object({ month: zMonth.optional() }).parse(req.query ?? {});
    const month = f.month ?? nextMonth(today(ctx));
    const goals = await ctx.q<GoalRow>(`SELECT ${GOAL_COLS} FROM goals WHERE project_id = $1 ORDER BY CASE status WHEN 'pending_approval' THEN 0 WHEN 'draft' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, created_at, id`, [p.id]);
    const revs = goals.length ? await ctx.q<{ id: string; goal_id: string; version: number; snapshot: Record<string, unknown>; author_id: string; created_at: Date }>("SELECT id, goal_id, version, snapshot, author_id, created_at FROM goal_revisions WHERE goal_id = ANY($1) ORDER BY goal_id, version DESC", [goals.map((g) => g.id)]) : [];
    const names = await userNames(ctx, [...goals.flatMap((g) => [g.created_by, g.approved_by]), ...revs.map((r) => r.author_id)]);
    const months = (await ctx.q<{ month: string }>("SELECT DISTINCT month FROM capacity_plans WHERE project_id = $1 ORDER BY month", [p.id])).map((m) => m.month);
    const sim = await simulate(ctx, p.id, month, null, {});
    const crm = await crmCohort(ctx, p.id, PERIOD.month);
    const canCost = ctx.has("cost.read");
    const cost = canCost ? await seoCost(ctx, p.id, PERIOD.month) : null;
    const canApprove = ctx.has("goal.approve");
    return sendOk(reply, {
      month,
      months: [...new Set([...months, month])].sort(),
      goals: goals.map((g) => ({
        ...g,
        baseline: g.baseline === null ? null : Number(g.baseline),
        target: Number(g.target),
        approved_at: iso(g.approved_at), created_at: iso(g.created_at), updated_at: iso(g.updated_at),
        created_by_name: names.get(g.created_by) ?? g.created_by,
        approved_by_name: g.approved_by ? names.get(g.approved_by) ?? g.approved_by : null,
        change: g.baseline !== null && Number(g.baseline) > 0 ? (Number(g.target) - Number(g.baseline)) / Number(g.baseline) : null,
        revisions: revs.filter((r) => r.goal_id === g.id).slice(0, 6).map((r) => ({ ...r, author_name: names.get(r.author_id) ?? r.author_id, created_at: iso(r.created_at) })),
        can: {
          edit: ctx.has("goal.manage") && g.status !== "superseded",
          submit: ctx.has("goal.manage") && g.status === "draft",
          approve: canApprove && ["draft", "pending_approval"].includes(g.status) && g.created_by !== ctx.user.id
        },
        approve_blocker: !canApprove ? "Cần quyền duyệt mục tiêu (Owner)" : g.created_by === ctx.user.id ? "Người tạo không tự duyệt mục tiêu" : !["draft", "pending_approval"].includes(g.status) ? "Mục tiêu không ở trạng thái chờ duyệt" : null
      })),
      capacity: sim,
      baseline: {
        cohort_month: crm.cohort_month,
        valid_leads: crm.valid_leads,
        qualified_leads: crm.qualified_leads,
        confirmed_orders: crm.confirmed_orders,
        qualified_rate: crm.qualified_rate,
        close_rate: crm.close_rate,
        close_rate_unit: crm.close_rate_unit,
        seo_cost: cost ? { by_currency: cost.by_currency, note: cost.note } : null,
        source: "CRM cohort tháng (organic) và bảng chi phí SEO phân bổ"
      },
      can: { manage: ctx.has("goal.manage"), approve: canApprove, cost: canCost },
      note: "Giả định kinh doanh tách khỏi dự báo thứ hạng; số liệu là kế hoạch, không phải cam kết hiệu quả hay TOP"
    }, ctx.meta({ data_through: PERIOD.end, completeness: "complete", freshness: "fresh", definition_version: "goals_v1", warnings: sim.warnings }));
  });

  const zGoal = z.strictObject({
    metric_key: z.string().regex(/^[a-z0-9_]{3,60}$/, "Mã chỉ số chữ thường, số, gạch dưới"),
    label: z.string().trim().min(3).max(160),
    unit: z.string().trim().min(1).max(20),
    baseline: z.number().min(0).nullable(),
    target: z.number().positive("Target phải lớn hơn 0"),
    period_start: zDate,
    period_end: zDate,
    assumptions: z.array(z.string().trim().min(2).max(300)).max(12).default([]),
    dependencies: z.array(z.string().trim().min(2).max(200)).max(12).default([])
  });

  app.post("/api/v1/goals", async (req, reply) =>
    withIdempotency(req, reply, "POST /goals", async () => {
      const ctx = req.ctx;
      ctx.require("goal.manage");
      const p = ctx.requireProject();
      const body = zGoal.parse(req.body ?? {});
      if (RANK_PROMISE.test(`${body.metric_key} ${body.label}`)) throw new DomainError("POLICY_REJECTED", "Mục tiêu không được là cam kết thứ hạng hoặc TOP; dùng chỉ số kinh doanh hoặc khối lượng triển khai");
      if (body.period_end < body.period_start) throw new DomainError("VALIDATION_FAILED", "Kỳ kết thúc trước kỳ bắt đầu", { fieldErrors: { period_end: "Không hợp lệ" } });
      const id = newId("goal");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO goals (id, tenant_id, project_id, metric_key, label, unit, baseline, target, period_start, period_end, assumptions, dependencies, status, created_by, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'draft',$13,1,$14,$14)", [id, ctx.tenant.id, p.id, body.metric_key, body.label, body.unit, body.baseline, body.target, body.period_start, body.period_end, JSON.stringify(body.assumptions), JSON.stringify(body.dependencies), ctx.user.id, now]);
        await q.query("INSERT INTO goal_revisions (id, tenant_id, goal_id, version, snapshot, author_id, created_at) VALUES ($1,$2,$3,1,$4,$5,$6)", [newId("grv"), ctx.tenant.id, id, JSON.stringify({ ...snapshot({ ...body, status: "draft" }), change_note: "Tạo mục tiêu" }), ctx.user.id, now]);
        await ctx.audit(q, { action: "goal.create", object_type: "goal", object_id: id, summary: `Tạo mục tiêu nháp: ${body.label} (${body.baseline ?? "N/A"} → ${body.target} ${body.unit})` });
      });
      return { status: 201, body: { data: { id, status: "draft", version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/goals/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /goals/:id", async () => {
      const ctx = req.ctx;
      ctx.require("goal.manage");
      const g = await loadGoal(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({
        expected_version: z.number().int(),
        change_note: z.string().trim().min(5, "Ghi lý do thay đổi").max(300),
        label: z.string().trim().min(3).max(160).optional(),
        unit: z.string().trim().min(1).max(20).optional(),
        baseline: z.number().min(0).nullable().optional(),
        target: z.number().positive().optional(),
        period_start: zDate.optional(),
        period_end: zDate.optional(),
        assumptions: z.array(z.string().trim().min(2).max(300)).max(12).optional(),
        dependencies: z.array(z.string().trim().min(2).max(200)).max(12).optional()
      }).parse(req.body ?? {});
      assertVersion(g.version, body.expected_version, "Mục tiêu");
      if (g.status === "superseded") throw new DomainError("CONFLICT", "Mục tiêu đã bị thay thế");
      const next = {
        metric_key: g.metric_key,
        label: body.label ?? g.label,
        unit: body.unit ?? g.unit,
        baseline: body.baseline === undefined ? (g.baseline === null ? null : Number(g.baseline)) : body.baseline,
        target: body.target ?? Number(g.target),
        period_start: body.period_start ?? g.period_start,
        period_end: body.period_end ?? g.period_end,
        assumptions: body.assumptions ?? g.assumptions,
        dependencies: body.dependencies ?? g.dependencies,
        status: g.status === "approved" || g.status === "pending_approval" ? "draft" : g.status
      };
      if (RANK_PROMISE.test(next.label)) throw new DomainError("POLICY_REJECTED", "Mục tiêu không được là cam kết thứ hạng hoặc TOP");
      if (next.period_end < next.period_start) throw new DomainError("VALIDATION_FAILED", "Kỳ kết thúc trước kỳ bắt đầu");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE goals SET label = $2, unit = $3, baseline = $4, target = $5, period_start = $6, period_end = $7, assumptions = $8, dependencies = $9, status = $10, approved_by = CASE WHEN $10 = 'draft' THEN NULL ELSE approved_by END, approved_at = CASE WHEN $10 = 'draft' THEN NULL ELSE approved_at END, updated_at = $11, version = version + 1 WHERE id = $1", [g.id, next.label, next.unit, next.baseline, next.target, next.period_start, next.period_end, JSON.stringify(next.assumptions), JSON.stringify(next.dependencies), next.status, now]);
        await q.query("INSERT INTO goal_revisions (id, tenant_id, goal_id, version, snapshot, author_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [newId("grv"), ctx.tenant.id, g.id, g.version + 1, JSON.stringify({ ...snapshot(next), change_note: body.change_note }), ctx.user.id, now]);
        await ctx.audit(q, { action: "goal.update", object_type: "goal", object_id: g.id, summary: `Sửa mục tiêu ${g.label} (v${g.version} → v${g.version + 1}): ${body.change_note}${g.status === "approved" ? ". Cần duyệt lại" : ""}`, before: snapshot(g), after: snapshot(next) });
      });
      return { status: 200, body: { data: { id: g.id, status: next.status, version: g.version + 1, needs_reapproval: g.status === "approved" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/goals/:id/submit", async (req, reply) =>
    withIdempotency(req, reply, "POST /goals/:id/submit", async () => {
      const ctx = req.ctx;
      ctx.require("goal.manage");
      const g = await loadGoal(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ expected_version: z.number().int() }).parse(req.body ?? {});
      assertVersion(g.version, body.expected_version, "Mục tiêu");
      if (g.status !== "draft") throw new DomainError("CONFLICT", "Chỉ gửi duyệt mục tiêu nháp");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE goals SET status = 'pending_approval', updated_at = $2, version = version + 1 WHERE id = $1", [g.id, now]);
        await q.query("INSERT INTO goal_revisions (id, tenant_id, goal_id, version, snapshot, author_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [newId("grv"), ctx.tenant.id, g.id, g.version + 1, JSON.stringify({ ...snapshot({ ...g, status: "pending_approval" }), change_note: "Gửi duyệt" }), ctx.user.id, now]);
        await ctx.audit(q, { action: "goal.submit", object_type: "goal", object_id: g.id, summary: `Gửi duyệt mục tiêu ${g.label}` });
      });
      return { status: 200, body: { data: { id: g.id, status: "pending_approval", version: g.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tính kịch bản + kiểm tra nguồn lực (thuần đọc, không đổi dữ liệu). */
  app.post("/api/v1/goals/:id/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("goal.read");
    const g = await loadGoal(ctx, (req.params as { id: string }).id);
    const body = z.strictObject({ month: zMonth.optional(), scenario: zScenario.optional() }).parse(req.body ?? {});
    const month = body.month ?? nextMonth(today(ctx));
    const out = await simulate(ctx, g.project_id, month, g, body.scenario ?? {});
    return sendOk(reply, { goal_id: g.id, goal_version: g.version, ...out }, ctx.meta({ definition_version: "capacity_v1", warnings: out.warnings }));
  });

  app.post("/api/v1/goals/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /goals/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("goal.approve");
      const g = await loadGoal(ctx, (req.params as { id: string }).id);
      const body = z.strictObject({ expected_version: z.number().int(), month: zMonth.optional(), acknowledge_capacity_gap: z.boolean().optional(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      if (g.created_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Người tạo mục tiêu không tự duyệt");
      assertVersion(g.version, body.expected_version, "Mục tiêu");
      if (!["draft", "pending_approval"].includes(g.status)) throw new DomainError("CONFLICT", "Mục tiêu không ở trạng thái chờ duyệt");
      const month = body.month ?? nextMonth(today(ctx));
      const sim = await simulate(ctx, g.project_id, month, g, {});
      if (sim.bottlenecks.length && (!body.acknowledge_capacity_gap || !body.note || body.note.length < 5)) {
        throw new DomainError("HARD_BLOCKER", `Kịch bản vượt công suất (${sim.bottlenecks.join(", ")}). Điều chỉnh mục tiêu/kế hoạch nguồn lực, hoặc ghi nhận ràng buộc kèm ghi chú; hệ thống không tự tăng công suất`, { context: { bottlenecks: sim.bottlenecks, warnings: sim.warnings } });
      }
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE goals SET status = 'approved', approved_by = $2, approved_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [g.id, ctx.user.id, now]);
        await q.query("INSERT INTO goal_revisions (id, tenant_id, goal_id, version, snapshot, author_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [newId("grv"), ctx.tenant.id, g.id, g.version + 1, JSON.stringify({ ...snapshot({ ...g, status: "approved" }), change_note: body.note ?? "Duyệt", capacity_bottlenecks: sim.bottlenecks, month }), ctx.user.id, now]);
        await ctx.audit(q, { action: "goal.approve", object_type: "goal", object_id: g.id, summary: `Duyệt mục tiêu ${g.label} v${g.version}${sim.bottlenecks.length ? `; ghi nhận ràng buộc công suất ${sim.bottlenecks.join(", ")}: ${body.note}` : ""}. Không tự tăng ngân sách hay công suất` });
      });
      return { status: 200, body: { data: { id: g.id, status: "approved", version: g.version + 1, capacity_warnings: sim.warnings }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.put("/api/v1/capacity-plans", async (req, reply) =>
    withIdempotency(req, reply, "PUT /capacity-plans", async () => {
      const ctx = req.ctx;
      ctx.require("goal.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ month: zMonth, role: z.enum(ROLES), hours_capacity: z.number().int().min(0).max(5000), expected_hours_capacity: z.number().int().nullable(), note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const cur = (await ctx.q<{ id: string; hours_capacity: number }>("SELECT id, hours_capacity FROM capacity_plans WHERE project_id = $1 AND month = $2 AND role = $3", [p.id, body.month, body.role]))[0];
      const curHours = cur ? Number(cur.hours_capacity) : null;
      if (curHours !== body.expected_hours_capacity) throw new DomainError("VERSION_CONFLICT", `Năng lực ${body.role} tháng ${body.month} đã đổi (hiện ${curHours ?? "chưa có"} giờ)`, { context: { current_hours_capacity: curHours } });
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO capacity_plans (id, tenant_id, project_id, month, role, hours_capacity, note) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id, project_id, month, role) DO UPDATE SET hours_capacity = EXCLUDED.hours_capacity, note = EXCLUDED.note", [newId("cap"), ctx.tenant.id, p.id, body.month, body.role, body.hours_capacity, body.note ?? null]);
        await ctx.audit(q, { action: "capacity.update", object_type: "capacity_plan", object_id: `${p.id}:${body.month}:${body.role}`, summary: `Năng lực ${body.role} tháng ${body.month}: ${curHours ?? "chưa có"} → ${body.hours_capacity} giờ (người dùng nhập, không tự tăng)`, before: { hours: curHours }, after: { hours: body.hours_capacity } });
      });
      return { status: 200, body: { data: { month: body.month, role: body.role, hours_capacity: body.hours_capacity }, meta: ctx.meta() } };
    }, { required: true })
  );
}
