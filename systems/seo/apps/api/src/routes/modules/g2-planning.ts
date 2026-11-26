/**
 * S12 Khoảng trống và cơ hội: điểm ưu tiên nội bộ tính lại phía server bằng priorityScore (không tin số đã lưu),
 * đóng góp từng thành phần, missingness, model_version; thiếu evidence → "độ tin cậy thấp, cần review", không bao
 * giờ là xác suất lên TOP (T043). Chấp nhận tạo work item có owner + acceptance; từ chối bắt buộc lý do.
 * S13 Lộ trình và backlog: board + bảng, phụ thuộc là DAG (vòng lặp bị chặn kèm đường vòng, T044), không xếp lịch
 * trước phụ thuộc, giới hạn WIP theo vai trò, năng lực theo vai trò so với capacity_plans, mô phỏng thứ tự topo.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { DEFAULT_PRIORITY_MODEL, capacityCheck, findCycle, newId, priorityScore, topoOrder, volumeLabel, type PriorityFactor } from "@taki/domain";
import type { Ctx } from "../../context";
import type { Queryable } from "@taki/db";
import { iso, pickSort, sendOk, sortRows } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, siteFromQuery } from "../../lib/scope";
import { AGENT_CODES, projectMembers, userNames } from "./g2-shared";

export const WORK_KINDS = ["content", "refresh", "technical", "research", "links", "schema", "experiment", "measurement", "migration"] as const;
export const WORK_ROLES = ["writer", "editor", "expert", "technical", "developer", "publisher", "analyst", "strategist"] as const;
export const WORK_STATES = ["backlog", "planned", "in_progress", "blocked", "done", "cancelled"] as const;
/** Giới hạn WIP (đang làm) theo vai trò, phiên bản cấu hình wip_v1. */
export const WIP_LIMITS: Record<string, number> = { writer: 3, editor: 2, expert: 2, technical: 3, developer: 2, publisher: 2, analyst: 2, strategist: 2 };
const LANE: Record<string, string> = { technical: "technical", migration: "technical", schema: "technical", content: "content", refresh: "content", research: "content", links: "authority", measurement: "measurement", experiment: "measurement" };
const CONF_LABEL: Record<string, string> = { high: "Cao", medium: "Trung bình", low: "Thấp, cần review", insufficient: "Không đủ dữ liệu, cần review" };
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");

// ======================= S12 =======================
interface OppRow { id: string; site_id: string; type: string; title: string; target_url: string | null; cluster_id: string | null; cluster_name: string | null; keyword_ids: string[]; factors: Record<string, number | null>; score: number | null; confidence: string; missing: string[]; model_version: string; evidence: unknown[]; explanation: string; effort_hours: number | null; status: string; decided_by: string | null; decision_reason: string | null; created_at: Date; updated_at: Date; version: number }

const OPP_SELECT = "SELECT o.id, o.site_id, o.type, o.title, o.target_url, o.cluster_id, c.name AS cluster_name, o.keyword_ids, o.factors, o.score::float AS score, o.confidence, o.missing, o.model_version, o.evidence, o.explanation, o.effort_hours::float AS effort_hours, o.status, o.decided_by, o.decision_reason, o.created_at, o.updated_at, o.version FROM opportunities o LEFT JOIN keyword_clusters c ON c.id = o.cluster_id";

function rescore(factors: Record<string, number | null>) {
  try {
    return { ok: true as const, r: priorityScore(factors as Partial<Record<PriorityFactor, number | null>>, DEFAULT_PRIORITY_MODEL) };
  } catch (e) {
    return { ok: false as const, error: (e as Error).message };
  }
}

async function oppViews(ctx: Ctx, rows: OppRow[]) {
  const kwIds = [...new Set(rows.flatMap((o) => o.keyword_ids ?? []))];
  const kws = kwIds.length ? await ctx.q<{ id: string; text: string; intent: string | null; volume_point: number | null; volume_low: number | null; volume_high: number | null; locale: string }>("SELECT id, text, intent, volume_point, volume_low, volume_high, locale FROM keywords WHERE id = ANY($1)", [kwIds]) : [];
  const wis = rows.length ? await ctx.q<{ id: string; title: string; state: string; owner_user_id: string | null; opportunity_id: string; due_date: string | null }>("SELECT id, title, state, owner_user_id, opportunity_id, due_date::text AS due_date FROM work_items WHERE opportunity_id = ANY($1) ORDER BY created_at", [rows.map((o) => o.id)]) : [];
  const names = await userNames(ctx, [...rows.map((o) => o.decided_by), ...wis.map((w) => w.owner_user_id)]);
  return rows.map((o) => {
    const rs = rescore(o.factors ?? {});
    const ks = (o.keyword_ids ?? []).map((id) => kws.find((k) => k.id === id)).filter(Boolean).map((k) => ({ id: k!.id, text: k!.text, intent: k!.intent, locale: k!.locale, volume_point: k!.volume_point, volume_label: volumeLabel(k!.volume_point === null && k!.volume_low === null ? null : { point: k!.volume_point, low: k!.volume_low, high: k!.volume_high }) }));
    const buyIntent = ks.some((k) => k.intent === "commercial" || k.intent === "transactional");
    const lowDemand = ks.length > 0 && ks.every((k) => k.volume_point === null || k.volume_point < 500);
    const r = rs.ok ? rs.r : null;
    const value = (o.factors?.business_fit ?? null) as number | null;
    const ease = (o.factors?.effort ?? null) as number | null;
    return {
      id: o.id, site_id: o.site_id, type: o.type, title: o.title, target_url: o.target_url, cluster: o.cluster_id ? { id: o.cluster_id, name: o.cluster_name } : null, keywords: ks,
      factors: o.factors,
      score: r?.score ?? null,
      stored_score: o.score,
      score_drift: r && o.score !== null && r.score !== null ? Math.abs(r.score - o.score) > 0.005 : false,
      score_error: rs.ok ? null : rs.error,
      confidence: r?.confidence ?? "insufficient",
      confidence_label: CONF_LABEL[r?.confidence ?? "insufficient"],
      needs_review: !r || r.confidence === "low" || r.confidence === "insufficient" || r.missing.length > 0,
      missing: r?.missing ?? [],
      coverage: r?.coverage ?? 0,
      contributions: r?.contributions ?? [],
      model_version: r?.model_version ?? DEFAULT_PRIORITY_MODEL.version,
      stored_model_version: o.model_version,
      score_note: r?.note ?? "Không tính được điểm",
      score_kind: "internal_priority",
      score_disclaimer: "Điểm ưu tiên nội bộ để xếp thứ tự công việc; không phải xác suất lên hạng.",
      evidence: Array.isArray(o.evidence) ? o.evidence : [],
      explanation: o.explanation,
      effort_hours: o.effort_hours,
      status: o.status,
      decided_by_name: o.decided_by ? names[o.decided_by] ?? o.decided_by : null,
      decision_reason: o.decision_reason,
      work_items: wis.filter((w) => w.opportunity_id === o.id).map((w) => ({ ...w, owner_name: w.owner_user_id ? names[w.owner_user_id] ?? w.owner_user_id : null })),
      quadrant: { value, ease, label: value === null || ease === null ? "Thiếu dữ liệu" : value >= 0.7 ? (ease >= 0.6 ? "Ưu tiên nhanh" : "Dự án chiến lược") : ease >= 0.6 ? "Cơ hội nhỏ" : "Xem xét sau" },
      keep_low_volume_buy_intent: buyIntent && lowDemand,
      version: Number(o.version),
      created_at: iso(o.created_at),
      updated_at: iso(o.updated_at)
    };
  });
}

const zWorkInput = z.strictObject({
  title: z.string().trim().min(3).max(300).optional(),
  kind: z.enum(WORK_KINDS).optional(),
  role: z.enum(WORK_ROLES),
  estimate_hours: z.number().min(0).max(500),
  due_date: DATE.nullable().optional(),
  owner_user_id: z.string().min(1).nullable().optional(),
  agent_code: z.enum(AGENT_CODES).nullable().optional(),
  sprint: z.string().trim().max(40).nullable().optional(),
  acceptance: z.string().trim().max(1000).nullable().optional(),
  outcome_metric: z.string().trim().max(300).nullable().optional(),
  priority: z.number().int().min(1).max(5).optional()
});

const KIND_OF_OPP: Record<string, (typeof WORK_KINDS)[number]> = { new_content: "content", refresh: "refresh", technical_fix: "technical", internal_links: "links", cannibalization_candidate: "research", ctr_improvement: "experiment", schema: "schema", local: "content", consolidation: "content" };

async function assertMember(ctx: Ctx, userId: string | null | undefined) {
  if (!userId) return;
  const ms = await projectMembers(ctx);
  if (!ms.some((m) => m.id === userId)) throw new DomainError("VALIDATION_FAILED", "Người phụ trách không thuộc dự án", { fieldErrors: { owner_user_id: "Không thuộc dự án" } });
}

async function insertWorkItem(ctx: Ctx, q: Queryable, w: { project_id: string; site_id: string | null; title: string; kind: string; role: string; estimate_hours: number; due_date: string | null; owner_user_id: string | null; agent_code: string | null; sprint: string | null; acceptance: string | null; outcome_metric: string | null; opportunity_id: string | null; priority: number; state: string }) {
  const id = newId("wi");
  const now = ctx.nowIso();
  await q.query(
    "INSERT INTO work_items (id, tenant_id, project_id, site_id, title, kind, owner_user_id, agent_code, role, estimate_hours, due_date, state, priority, sprint, acceptance, outcome_metric, opportunity_id, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,1,$18,$18)",
    [id, ctx.tenant.id, w.project_id, w.site_id, w.title, w.kind, w.owner_user_id, w.agent_code, w.role, w.estimate_hours, w.due_date, w.state, w.priority, w.sprint, w.acceptance, w.outcome_metric, w.opportunity_id, now]
  );
  return id;
}

export async function registerPlanning(app: FastifyInstance) {
  app.get("/api/v1/opportunities", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("opportunity.read");
    const p = ctx.requireProject();
    const site = await siteFromQuery(ctx, req.query);
    const qs = z.object({ status: z.string().max(20).optional(), type: z.string().max(40).optional(), confidence: z.string().max(20).optional(), q: z.string().max(120).optional(), sort: z.string().max(40).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<OppRow>(`${OPP_SELECT} WHERE o.project_id = $1 AND o.site_id = $2`, [p.id, site.id]);
    const all = await oppViews(ctx, rows);
    const needle = (qs.q ?? "").trim().toLowerCase();
    const filtered = all.filter((o) => (!qs.status || o.status === qs.status) && (!qs.type || o.type === qs.type) && (!qs.confidence || (qs.confidence === "needs_review" ? o.needs_review : o.confidence === qs.confidence)) && (!needle || o.title.toLowerCase().includes(needle)));
    const sort = pickSort(qs.sort, ["score", "effort_hours", "created_at", "title"] as const, "score", "desc");
    const items = sortRows(filtered, sort.key, sort.dir);
    const competitors = await ctx.q<{ domain: string; name: string }>("SELECT domain, name FROM competitors WHERE project_id = $1 AND tracked ORDER BY name", [p.id]);
    const count = (f: (o: (typeof all)[number]) => boolean) => all.filter(f).length;
    return sendOk(reply, {
      items,
      summary: {
        total: all.length,
        open: count((o) => o.status === "open"),
        accepted: count((o) => o.status === "accepted"),
        planned: count((o) => o.status === "planned"),
        rejected: count((o) => o.status === "rejected"),
        needs_review: count((o) => o.needs_review),
        by_type: Object.fromEntries([...new Set(all.map((o) => o.type))].map((t) => [t, count((o) => o.type === t)])),
        keep_low_volume_buy_intent: count((o) => o.keep_low_volume_buy_intent)
      },
      model: { version: DEFAULT_PRIORITY_MODEL.version, weights: DEFAULT_PRIORITY_MODEL.weights, formula: "Score = Σ(trọng số × thành phần có dữ liệu) / tổng trọng số có dữ liệu. Thiếu thành phần không thành 0: giảm độ tin cậy.", disclaimer: "Điểm ưu tiên nội bộ, không phải xác suất lên hạng." },
      competitors,
      members: ctx.has("roadmap.manage") ? await projectMembers(ctx) : [],
      agents: AGENT_CODES
    }, ctx.meta({ site_id: site.id, definition_version: DEFAULT_PRIORITY_MODEL.version, freshness: "unknown", completeness: all.some((o) => o.needs_review) ? "partial" : "complete", warnings: ["Score là thứ tự nội bộ, không là xác suất lên hạng"] }));
  });

  app.get("/api/v1/opportunities/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("opportunity.read");
    const p = ctx.requireProject();
    const rows = await ctx.q<OppRow>(`${OPP_SELECT} WHERE o.id = $1 AND o.project_id = $2`, [(req.params as { id: string }).id, p.id]);
    if (!rows.length) throw new DomainError("NOT_FOUND");
    const [v] = await oppViews(ctx, rows);
    return sendOk(reply, v, ctx.meta({ site_id: v.site_id, definition_version: DEFAULT_PRIORITY_MODEL.version }));
  });

  app.patch("/api/v1/opportunities/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /opportunities/:id", async () => {
      const ctx = req.ctx;
      ctx.require("roadmap.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ expected_version: z.number().int().min(1), action: z.enum(["accept", "reject", "plan", "reopen", "rescore"]), reason: z.string().trim().max(500).optional(), work_item: zWorkInput.optional() }).parse(req.body ?? {});
      const o = (await ctx.q<OppRow>(`${OPP_SELECT} WHERE o.id = $1 AND o.project_id = $2`, [id, p.id]))[0];
      if (!o) throw new DomainError("NOT_FOUND");
      assertVersion(o.version, body.expected_version, "Cơ hội");
      const now = ctx.nowIso();
      const fe = (field: string, msg: string) => new DomainError("VALIDATION_FAILED", msg, { fieldErrors: { [field]: msg } });
      const allowed: Record<string, string[]> = { accept: ["open"], plan: ["open", "accepted"], reject: ["open", "accepted", "planned"], reopen: ["rejected"], rescore: ["open", "accepted", "planned", "rejected", "done"] };
      if (!allowed[body.action].includes(o.status)) throw new DomainError("CONFLICT", `Không thể ${body.action} khi cơ hội đang ${o.status}`);
      if (body.work_item?.owner_user_id) await assertMember(ctx, body.work_item.owner_user_id);
      let workItemId: string | null = null;
      const result = await ctx.tx(async (q) => {
        if (body.action === "accept" || (body.action === "plan" && o.status === "open")) {
          const w = body.work_item;
          if (!w) throw fe("work_item", "Chấp nhận cần tạo công việc có người phụ trách và tiêu chí nghiệm thu");
          if (!w.owner_user_id) throw fe("work_item.owner_user_id", "Cần người phụ trách");
          if (!w.acceptance || w.acceptance.length < 5) throw fe("work_item.acceptance", "Cần tiêu chí nghiệm thu (ít nhất 5 ký tự)");
          if (body.action === "plan" && !w.due_date) throw fe("work_item.due_date", "Lên kế hoạch cần hạn hoàn thành");
          workItemId = await insertWorkItem(ctx, q, { project_id: p.id, site_id: o.site_id, title: w.title ?? o.title, kind: w.kind ?? KIND_OF_OPP[o.type] ?? "content", role: w.role, estimate_hours: w.estimate_hours, due_date: w.due_date ?? null, owner_user_id: w.owner_user_id, agent_code: w.agent_code ?? null, sprint: w.sprint ?? null, acceptance: w.acceptance, outcome_metric: w.outcome_metric ?? null, opportunity_id: o.id, priority: w.priority ?? 3, state: body.action === "plan" || w.due_date ? "planned" : "backlog" });
          await q.query("UPDATE opportunities SET status = $2, decided_by = $3, decision_reason = $4, version = version + 1, updated_at = $5 WHERE id = $1", [id, body.action === "plan" ? "planned" : "accepted", ctx.user.id, body.reason || "Chấp nhận và giao việc", now]);
          await ctx.audit(q, { action: `opportunity.${body.action}`, object_type: "opportunity", object_id: id, summary: `${body.action === "plan" ? "Lên kế hoạch" : "Chấp nhận"} cơ hội '${o.title}', tạo công việc ${workItemId}` });
          await ctx.outbox(q, { aggregate_type: "opportunity", aggregate_id: id, aggregate_version: Number(o.version) + 1, type: "OpportunityAccepted", payload: { work_item_id: workItemId } });
          return { status: body.action === "plan" ? "planned" : "accepted" };
        }
        if (body.action === "plan") {
          const wis = (await q.query<{ id: string; due_date: string | null; state: string }>("SELECT id, due_date::text AS due_date, state FROM work_items WHERE opportunity_id = $1 AND state <> 'cancelled'", [id])).rows;
          if (!wis.length || wis.some((w) => !w.due_date)) throw fe("work_item", "Lên kế hoạch cần công việc liên kết có hạn hoàn thành");
          await q.query("UPDATE work_items SET state = 'planned', version = version + 1, updated_at = $2 WHERE opportunity_id = $1 AND state = 'backlog'", [id, now]);
          await q.query("UPDATE opportunities SET status = 'planned', version = version + 1, updated_at = $2 WHERE id = $1", [id, now]);
          await ctx.audit(q, { action: "opportunity.plan", object_type: "opportunity", object_id: id, summary: `Lên kế hoạch cơ hội '${o.title}' (${wis.length} công việc)` });
          return { status: "planned" };
        }
        if (body.action === "reject") {
          if (!body.reason || body.reason.length < 5) throw fe("reason", "Bỏ qua cần lý do (ít nhất 5 ký tự)");
          const open = (await q.query<{ id: string }>("SELECT id FROM work_items WHERE opportunity_id = $1 AND state NOT IN ('done','cancelled')", [id])).rows;
          if (open.length) throw new DomainError("CONFLICT", `Còn ${open.length} công việc đang mở liên kết với cơ hội; huỷ công việc trước`, { context: { work_item_ids: open.map((w) => w.id) } });
          await q.query("UPDATE opportunities SET status = 'rejected', decided_by = $2, decision_reason = $3, version = version + 1, updated_at = $4 WHERE id = $1", [id, ctx.user.id, body.reason, now]);
          await ctx.audit(q, { action: "opportunity.reject", object_type: "opportunity", object_id: id, summary: `Bỏ qua cơ hội '${o.title}': ${body.reason}` });
          return { status: "rejected" };
        }
        if (body.action === "reopen") {
          await q.query("UPDATE opportunities SET status = 'open', decided_by = $2, decision_reason = $3, version = version + 1, updated_at = $4 WHERE id = $1", [id, ctx.user.id, body.reason || "Đánh giá lại sau khi dữ liệu thay đổi", now]);
          await ctx.audit(q, { action: "opportunity.reopen", object_type: "opportunity", object_id: id, summary: `Mở lại cơ hội '${o.title}' để đánh giá lại` });
          return { status: "open" };
        }
        const rs = rescore(o.factors ?? {});
        if (!rs.ok) throw new DomainError("VALIDATION_FAILED", `Không chấm lại được: ${rs.error}`);
        await q.query("UPDATE opportunities SET score = $2, confidence = $3, missing = $4, model_version = $5, version = version + 1, updated_at = $6 WHERE id = $1", [id, rs.r.score, rs.r.confidence, rs.r.missing, rs.r.model_version, now]);
        await ctx.audit(q, { action: "opportunity.rescore", object_type: "opportunity", object_id: id, summary: `Chấm lại '${o.title}': ${o.score ?? "N/A"} → ${rs.r.score ?? "N/A"} (${rs.r.model_version}, độ tin cậy ${rs.r.confidence})`, before: { score: o.score, confidence: o.confidence, model_version: o.model_version }, after: { score: rs.r.score, confidence: rs.r.confidence, model_version: rs.r.model_version } });
        return { status: o.status };
      });
      const [v] = await oppViews(ctx, await ctx.q<OppRow>(`${OPP_SELECT} WHERE o.id = $1`, [id]));
      return { status: 200, body: { data: { ...v, created_work_item_id: workItemId, result }, meta: ctx.meta({ site_id: o.site_id }) } };
    }, { required: true })
  );

  // ======================= S13 =======================
  interface WiRow { id: string; site_id: string | null; title: string; kind: string; owner_user_id: string | null; agent_code: string | null; role: string; estimate_hours: number; due_date: string | null; state: string; priority: number; sprint: string | null; acceptance: string | null; outcome_metric: string | null; opportunity_id: string | null; opportunity_title: string | null; content_id: string | null; blocked_reason: string | null; version: number; created_at: Date; updated_at: Date }
  const WI_SELECT = "SELECT w.id, w.site_id, w.title, w.kind, w.owner_user_id, w.agent_code, w.role, w.estimate_hours::float AS estimate_hours, w.due_date::text AS due_date, w.state, w.priority, w.sprint, w.acceptance, w.outcome_metric, w.opportunity_id, o.title AS opportunity_title, w.content_id, w.blocked_reason, w.version, w.created_at, w.updated_at FROM work_items w LEFT JOIN opportunities o ON o.id = w.opportunity_id";

  async function loadGraph(ctx: Ctx, projectId: string) {
    const items = await ctx.q<WiRow>(`${WI_SELECT} WHERE w.project_id = $1 ORDER BY w.priority, w.due_date NULLS LAST, w.id`, [projectId]);
    const ids = items.map((i) => i.id);
    const deps = ids.length ? await ctx.q<{ from_id: string; to_id: string }>("SELECT from_id, to_id FROM work_dependencies WHERE from_id = ANY($1) OR to_id = ANY($1)", [ids]) : [];
    return { items, deps };
  }

  async function capacityFor(ctx: Ctx, projectId: string, month?: string) {
    const months = (await ctx.q<{ month: string }>("SELECT DISTINCT month FROM capacity_plans WHERE project_id = $1 ORDER BY month DESC", [projectId])).map((m) => m.month);
    const now = ctx.nowIso().slice(0, 7);
    const m = month ?? months.find((x) => x <= now) ?? months[0] ?? now;
    const rows = await ctx.q<{ role: string; hours_capacity: number }>("SELECT role, hours_capacity FROM capacity_plans WHERE project_id = $1 AND month = $2", [projectId, m]);
    return { month: m, months, map: Object.fromEntries(rows.map((r) => [r.role, Number(r.hours_capacity)])) as Record<string, number> };
  }

  function capacityRows(items: { role: string; hours: number }[], cap: Record<string, number>) {
    return capacityCheck(items, cap).map((c) => ({ role: c.role, demand_hours: Math.round(c.demand * 10) / 10, capacity_hours: c.capacity, status: c.capacity === null ? "unknown" : c.over ? "over" : "ok", ratio: c.capacity ? c.demand / c.capacity : null }))
      .concat(Object.keys(cap).filter((r) => !items.some((i) => i.role === r)).map((r) => ({ role: r, demand_hours: 0, capacity_hours: cap[r], status: "ok", ratio: 0 })))
      .sort((a, b) => a.role.localeCompare(b.role));
  }

  function wipRows(items: { role: string; state: string }[]) {
    return Object.entries(WIP_LIMITS).map(([role, limit]) => {
      const n = items.filter((i) => i.role === role && i.state === "in_progress").length;
      return { role, in_progress: n, limit, over: n > limit };
    });
  }

  function scheduleConflicts(items: { id: string; title: string; due_date: string | null }[], deps: { from_id: string; to_id: string }[]) {
    const by = new Map(items.map((i) => [i.id, i]));
    return deps.flatMap((d) => {
      const a = by.get(d.from_id), b = by.get(d.to_id);
      if (!a || !b || !a.due_date || !b.due_date || b.due_date >= a.due_date) return [];
      return [{ from_id: a.id, from_title: a.title, from_due: a.due_date, to_id: b.id, to_title: b.title, to_due: b.due_date, message: `'${b.title}' hạn ${b.due_date} trước phụ thuộc '${a.title}' (${a.due_date})` }];
    });
  }

  app.get("/api/v1/work-items", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("roadmap.read");
    const p = ctx.requireProject();
    const qs = z.object({ site_id: z.string().optional(), state: z.string().max(20).optional(), role: z.string().max(20).optional(), owner: z.string().max(80).optional(), sprint: z.string().max(40).optional(), q: z.string().max(120).optional(), include_cancelled: z.enum(["true", "false"]).optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query ?? {});
    if (qs.site_id) await ctx.site(qs.site_id);
    const { items: allItems, deps } = await loadGraph(ctx, p.id);
    const names = await userNames(ctx, allItems.map((i) => i.owner_user_id));
    const baselines = await ctx.q<{ id: string; name: string; note: string | null; snapshot: { id: string; due_date: string | null; state: string; estimate_hours: number }[]; item_count: number; locked_by: string; created_at: Date }>("SELECT id, name, note, snapshot, item_count, locked_by, created_at FROM roadmap_baselines WHERE project_id = $1 ORDER BY created_at DESC", [p.id]);
    const bl = baselines[0] ?? null;
    const blNames = await userNames(ctx, baselines.map((b) => b.locked_by));
    const byId = new Map(allItems.map((i) => [i.id, i]));
    const needle = (qs.q ?? "").trim().toLowerCase();
    const conflicts = scheduleConflicts(allItems, deps);
    const views = allItems
      .filter((i) => (qs.include_cancelled === "true" || i.state !== "cancelled") && (!qs.site_id || i.site_id === qs.site_id) && (!qs.state || i.state === qs.state) && (!qs.role || i.role === qs.role) && (!qs.owner || i.owner_user_id === qs.owner) && (!qs.sprint || i.sprint === qs.sprint) && (!needle || i.title.toLowerCase().includes(needle)))
      .map((i) => {
        const preds = deps.filter((d) => d.to_id === i.id).map((d) => byId.get(d.from_id)).filter(Boolean).map((x) => ({ id: x!.id, title: x!.title, state: x!.state, due_date: x!.due_date }));
        const succs = deps.filter((d) => d.from_id === i.id).map((d) => byId.get(d.to_id)).filter(Boolean).map((x) => ({ id: x!.id, title: x!.title, state: x!.state, due_date: x!.due_date }));
        const openPreds = preds.filter((x) => x.state !== "done" && x.state !== "cancelled");
        const b = bl?.snapshot.find((s) => s.id === i.id) ?? null;
        const drift = b?.due_date && i.due_date ? Math.round((Date.parse(i.due_date) - Date.parse(b.due_date)) / 86_400_000) : null;
        return {
          ...i, version: Number(i.version), created_at: iso(i.created_at), updated_at: iso(i.updated_at), lane: LANE[i.kind] ?? "content", owner_name: i.owner_user_id ? names[i.owner_user_id] ?? i.owner_user_id : null,
          opportunity: i.opportunity_id ? { id: i.opportunity_id, title: i.opportunity_title } : null,
          predecessors: preds, successors: succs, open_predecessors: openPreds.length, can_start: openPreds.length === 0,
          schedule_conflict: conflicts.some((c) => c.to_id === i.id), baseline_due: b?.due_date ?? null, baseline_drift_days: drift
        };
      });
    const open = allItems.filter((i) => i.state !== "done" && i.state !== "cancelled");
    const cap = await capacityFor(ctx, p.id, qs.month);
    const members = await projectMembers(ctx);
    return sendOk(reply, {
      items: views,
      dependencies: deps,
      schedule_conflicts: conflicts,
      capacity: { month: cap.month, months: cap.months, rows: capacityRows(open.map((i) => ({ role: i.role, hours: Number(i.estimate_hours) })), cap.map), note: `Tổng giờ ước tính của công việc đang mở so với năng lực tháng ${cap.month}. Vai trò chưa khai báo năng lực hiển thị 'chưa khai báo', không coi là đủ. AI tăng tốc nháp không bỏ được giới hạn duyệt của chuyên gia.` },
      wip: { version: "wip_v1", rows: wipRows(allItems) },
      summary: { by_state: Object.fromEntries(WORK_STATES.map((s) => [s, allItems.filter((i) => i.state === s).length])), open_hours: open.reduce((a, i) => a + Number(i.estimate_hours), 0), sprints: [...new Set(allItems.map((i) => i.sprint).filter(Boolean))].sort() },
      baseline: bl ? { id: bl.id, name: bl.name, note: bl.note, item_count: bl.item_count, created_at: iso(bl.created_at), locked_by_name: blNames[bl.locked_by] ?? bl.locked_by, drifted: views.filter((v) => (v.baseline_drift_days ?? 0) !== 0).length } : null,
      baselines: baselines.map((b) => ({ id: b.id, name: b.name, item_count: b.item_count, created_at: iso(b.created_at), locked_by_name: blNames[b.locked_by] ?? b.locked_by })),
      members,
      agents: AGENT_CODES,
      wip_limits: WIP_LIMITS
    }, ctx.meta({ definition_version: "roadmap_v1", warnings: conflicts.length ? [`${conflicts.length} công việc có hạn trước phụ thuộc: cần chỉnh lịch`] : [] }));
  });

  const zCreate = zWorkInput.extend({
    title: z.string().trim().min(3).max(300),
    kind: z.enum(WORK_KINDS),
    site_id: z.string().min(1).nullable().optional(),
    opportunity_id: z.string().min(1).nullable().optional(),
    state: z.enum(["backlog", "planned"]).optional(),
    depends_on: z.array(z.string().min(1)).max(20).optional()
  });

  app.post("/api/v1/work-items", async (req, reply) =>
    withIdempotency(req, reply, "POST /work-items", async () => {
      const ctx = req.ctx;
      ctx.require("roadmap.manage");
      const p = ctx.requireProject();
      const body = zCreate.parse(req.body ?? {});
      if (body.site_id) await ctx.site(body.site_id);
      await assertMember(ctx, body.owner_user_id);
      if (body.opportunity_id && !(await ctx.q("SELECT id FROM opportunities WHERE id = $1 AND project_id = $2", [body.opportunity_id, p.id])).length) throw new DomainError("NOT_FOUND", "Không tìm thấy cơ hội trong dự án");
      const preds = body.depends_on?.length ? await ctx.q<{ id: string; title: string; due_date: string | null }>("SELECT id, title, due_date::text AS due_date FROM work_items WHERE id = ANY($1) AND project_id = $2", [body.depends_on, p.id]) : [];
      if (preds.length !== new Set(body.depends_on ?? []).size) throw new DomainError("NOT_FOUND", "Có phụ thuộc không thuộc dự án");
      const late = preds.filter((x) => x.due_date && body.due_date && body.due_date < x.due_date);
      if (late.length) throw new DomainError("VALIDATION_FAILED", `Không xếp lịch trước phụ thuộc: '${late[0].title}' hạn ${late[0].due_date}`, { fieldErrors: { due_date: "Trước hạn của phụ thuộc" } });
      const id = await ctx.tx(async (q) => {
        const wid = await insertWorkItem(ctx, q, { project_id: p.id, site_id: body.site_id ?? null, title: body.title, kind: body.kind, role: body.role, estimate_hours: body.estimate_hours, due_date: body.due_date ?? null, owner_user_id: body.owner_user_id ?? null, agent_code: body.agent_code ?? null, sprint: body.sprint ?? null, acceptance: body.acceptance ?? null, outcome_metric: body.outcome_metric ?? null, opportunity_id: body.opportunity_id ?? null, priority: body.priority ?? 3, state: body.state ?? "backlog" });
        for (const d of preds) await q.query("INSERT INTO work_dependencies (tenant_id, from_id, to_id) VALUES ($1,$2,$3)", [ctx.tenant.id, d.id, wid]);
        await ctx.audit(q, { action: "work_item.create", object_type: "work_item", object_id: wid, summary: `Tạo công việc '${body.title}' (${body.role}, ${body.estimate_hours} giờ)${preds.length ? `, phụ thuộc ${preds.length}` : ""}` });
        return wid;
      });
      return { status: 201, body: { data: { id }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/work-items/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /work-items/:id", async () => {
      const ctx = req.ctx;
      ctx.require("roadmap.manage");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({
        expected_version: z.number().int().min(1),
        title: z.string().trim().min(3).max(300).optional(),
        state: z.enum(WORK_STATES).optional(),
        role: z.enum(WORK_ROLES).optional(),
        owner_user_id: z.string().min(1).nullable().optional(),
        agent_code: z.enum(AGENT_CODES).nullable().optional(),
        due_date: DATE.nullable().optional(),
        priority: z.number().int().min(1).max(5).optional(),
        sprint: z.string().trim().max(40).nullable().optional(),
        estimate_hours: z.number().min(0).max(500).optional(),
        acceptance: z.string().trim().max(1000).nullable().optional(),
        outcome_metric: z.string().trim().max(300).nullable().optional(),
        blocked_reason: z.string().trim().max(300).nullable().optional(),
        accept_impact: z.boolean().optional()
      }).parse(req.body ?? {});
      const { items, deps } = await loadGraph(ctx, p.id);
      const w = items.find((i) => i.id === id);
      if (!w) throw new DomainError("NOT_FOUND");
      assertVersion(w.version, body.expected_version, "Công việc");
      await assertMember(ctx, body.owner_user_id);
      const by = new Map(items.map((i) => [i.id, i]));
      const preds = deps.filter((d) => d.to_id === id).map((d) => by.get(d.from_id)!).filter(Boolean);
      const succs = deps.filter((d) => d.from_id === id).map((d) => by.get(d.to_id)!).filter(Boolean);
      const nextState = body.state ?? w.state;
      const nextRole = body.role ?? w.role;
      if (body.state === "in_progress" && w.state !== "in_progress") {
        const blocking = preds.filter((x) => x.state !== "done" && x.state !== "cancelled");
        if (blocking.length) throw new DomainError("CONFLICT", `Chưa bắt đầu được: còn ${blocking.length} phụ thuộc chưa xong (${blocking.map((b) => b.title).join(", ")})`, { context: { blocking: blocking.map((b) => ({ id: b.id, title: b.title, state: b.state })) } });
        const wip = items.filter((i) => i.role === nextRole && i.state === "in_progress" && i.id !== id).length;
        const limit = WIP_LIMITS[nextRole] ?? 2;
        if (wip >= limit) throw new DomainError("CONFLICT", `Vượt giới hạn WIP vai trò ${nextRole} (${wip}/${limit} đang làm)`, { context: { role: nextRole, in_progress: wip, limit } });
      }
      const blockedReason = body.blocked_reason !== undefined ? body.blocked_reason : nextState === "blocked" ? w.blocked_reason : null;
      if (nextState === "blocked" && !blockedReason) throw new DomainError("VALIDATION_FAILED", "Chuyển sang bị chặn cần lý do", { fieldErrors: { blocked_reason: "Bắt buộc" } });
      let impacted: { id: string; title: string; due_date: string | null }[] = [];
      if (body.due_date !== undefined && body.due_date !== w.due_date && body.due_date) {
        const late = preds.filter((x) => x.due_date && body.due_date! < x.due_date);
        if (late.length) throw new DomainError("VALIDATION_FAILED", `Không xếp lịch trước phụ thuộc: '${late[0].title}' hạn ${late[0].due_date}`, { fieldErrors: { due_date: "Trước hạn của phụ thuộc" }, context: { predecessors: late.map((x) => ({ id: x.id, title: x.title, due_date: x.due_date })) } });
        impacted = succs.filter((x) => x.due_date && x.due_date < body.due_date!).map((x) => ({ id: x.id, title: x.title, due_date: x.due_date }));
        if (impacted.length && !body.accept_impact) throw new DomainError("CONFLICT", `Đổi hạn làm ${impacted.length} công việc phụ thuộc bị xếp trước. Xem trước lịch mới (mô phỏng) rồi xác nhận.`, { context: { impacted } });
      }
      const changed = Object.fromEntries(Object.entries(body).filter(([k, v]) => !["expected_version", "accept_impact"].includes(k) && v !== undefined));
      if (!Object.keys(changed).length) throw new DomainError("VALIDATION_FAILED", "Không có thay đổi nào");
      await ctx.tx(async (q) => {
        await q.query(
          `UPDATE work_items SET title = COALESCE($2, title), state = $3, role = $4, owner_user_id = CASE WHEN $5::boolean THEN $6 ELSE owner_user_id END, agent_code = CASE WHEN $7::boolean THEN $8 ELSE agent_code END,
             due_date = CASE WHEN $9::boolean THEN $10::date ELSE due_date END, priority = COALESCE($11, priority), sprint = CASE WHEN $12::boolean THEN $13 ELSE sprint END,
             estimate_hours = COALESCE($14, estimate_hours), acceptance = CASE WHEN $15::boolean THEN $16 ELSE acceptance END, outcome_metric = CASE WHEN $17::boolean THEN $18 ELSE outcome_metric END,
             blocked_reason = $19, version = version + 1, updated_at = $20 WHERE id = $1`,
          [id, body.title ?? null, nextState, nextRole, body.owner_user_id !== undefined, body.owner_user_id ?? null, body.agent_code !== undefined, body.agent_code ?? null, body.due_date !== undefined, body.due_date ?? null, body.priority ?? null, body.sprint !== undefined, body.sprint ?? null, body.estimate_hours ?? null, body.acceptance !== undefined, body.acceptance ?? null, body.outcome_metric !== undefined, body.outcome_metric ?? null, nextState === "blocked" ? blockedReason : null, ctx.nowIso()]
        );
        await ctx.audit(q, { action: "work_item.update", object_type: "work_item", object_id: id, summary: `Sửa '${w.title}': ${Object.keys(changed).join(", ")}${impacted.length ? `; chấp nhận ảnh hưởng ${impacted.length} công việc` : ""}`, before: Object.fromEntries(Object.keys(changed).map((k) => [k, (w as unknown as Record<string, unknown>)[k] ?? null])), after: changed });
      });
      return { status: 200, body: { data: { id, version: Number(w.version) + 1, state: nextState, impacted }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/work-items/bulk", async (req, reply) =>
    withIdempotency(req, reply, "POST /work-items/bulk", async () => {
      const ctx = req.ctx;
      ctx.require("roadmap.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ items: z.array(z.strictObject({ id: z.string().min(1), expected_version: z.number().int().min(1) })).min(1).max(100), sprint: z.string().trim().min(2).max(40).nullable().optional(), priority: z.number().int().min(1).max(5).optional() }).parse(req.body ?? {});
      if (body.sprint === undefined && body.priority === undefined) throw new DomainError("VALIDATION_FAILED", "Chọn sprint hoặc mức ưu tiên");
      const ids = [...new Set(body.items.map((i) => i.id))];
      const rows = await ctx.q<{ id: string; version: number }>("SELECT id, version FROM work_items WHERE id = ANY($1) AND project_id = $2", [ids, p.id]);
      if (rows.length !== ids.length) throw new DomainError("NOT_FOUND");
      const stale = body.items.filter((i) => Number(rows.find((r) => r.id === i.id)!.version) !== i.expected_version);
      if (stale.length) throw new DomainError("VERSION_CONFLICT", `${stale.length} công việc đã thay đổi sau khi bạn mở`, { context: { ids: stale.map((s) => s.id) } });
      await ctx.tx(async (q) => {
        await q.query("UPDATE work_items SET sprint = CASE WHEN $2::boolean THEN $3 ELSE sprint END, priority = COALESCE($4, priority), version = version + 1, updated_at = $5 WHERE id = ANY($1)", [ids, body.sprint !== undefined, body.sprint ?? null, body.priority ?? null, ctx.nowIso()]);
        await ctx.audit(q, { action: "work_item.bulk_update", object_type: "work_item", object_id: ids[0], summary: `Cập nhật ${ids.length} công việc${body.sprint !== undefined ? `: sprint ${body.sprint ?? "bỏ trống"}` : ""}${body.priority ? `: ưu tiên ${body.priority}` : ""}`, after: { ids } });
      });
      return { status: 200, body: { data: { updated: ids.length }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/work-dependencies", async (req, reply) =>
    withIdempotency(req, reply, "POST /work-dependencies", async () => {
      const ctx = req.ctx;
      ctx.require("roadmap.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ from_id: z.string().min(1), to_id: z.string().min(1) }).parse(req.body ?? {});
      const { items, deps } = await loadGraph(ctx, p.id);
      const by = new Map(items.map((i) => [i.id, i]));
      const a = by.get(body.from_id), b = by.get(body.to_id);
      if (!a || !b) throw new DomainError("NOT_FOUND");
      const title = (x: string) => by.get(x)?.title ?? x;
      if (a.id === b.id) throw new DomainError("DAG_CYCLE", `Phụ thuộc tạo vòng lặp: ${a.title} → ${a.title}`, { context: { cycle: [a.id, a.id], cycle_titles: [a.title, a.title] } });
      if (deps.some((d) => d.from_id === a.id && d.to_id === b.id)) throw new DomainError("CONFLICT", "Phụ thuộc này đã tồn tại");
      const cycle = findCycle([...deps.map((d) => ({ from: d.from_id, to: d.to_id })), { from: a.id, to: b.id }]);
      if (cycle) throw new DomainError("DAG_CYCLE", `Phụ thuộc tạo vòng lặp: ${cycle.map(title).join(" → ")}`, { context: { cycle, cycle_titles: cycle.map(title) } });
      const warnings = a.due_date && b.due_date && b.due_date < a.due_date ? [`'${b.title}' hạn ${b.due_date} trước phụ thuộc '${a.title}' (${a.due_date}): cần dời lịch, không xếp trước phụ thuộc`] : [];
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO work_dependencies (tenant_id, from_id, to_id) VALUES ($1,$2,$3)", [ctx.tenant.id, a.id, b.id]);
        await ctx.audit(q, { action: "work_dependency.create", object_type: "work_item", object_id: b.id, summary: `'${b.title}' phụ thuộc '${a.title}'` });
      });
      return { status: 201, body: { data: { from_id: a.id, to_id: b.id, warnings }, meta: ctx.meta({ warnings }) } };
    }, { required: true })
  );

  app.delete("/api/v1/work-dependencies/:from_id/:to_id", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /work-dependencies", async () => {
      const ctx = req.ctx;
      ctx.require("roadmap.manage");
      const p = ctx.requireProject();
      const { from_id, to_id } = req.params as { from_id: string; to_id: string };
      const row = (await ctx.q<{ a: string; b: string }>("SELECT fa.title AS a, fb.title AS b FROM work_dependencies d JOIN work_items fa ON fa.id = d.from_id JOIN work_items fb ON fb.id = d.to_id WHERE d.from_id = $1 AND d.to_id = $2 AND fa.project_id = $3", [from_id, to_id, p.id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      await ctx.tx(async (q) => {
        await q.query("DELETE FROM work_dependencies WHERE from_id = $1 AND to_id = $2", [from_id, to_id]);
        await ctx.audit(q, { action: "work_dependency.delete", object_type: "work_item", object_id: to_id, summary: `Bỏ phụ thuộc '${row.b}' ← '${row.a}'` });
      });
      return { status: 200, body: { data: { from_id, to_id, deleted: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mô phỏng (không ghi): áp thay đổi giả định, trả thứ tự topo, xung đột lịch, giờ theo vai trò so với năng lực. */
  app.post("/api/v1/roadmaps/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("roadmap.read");
    const p = ctx.requireProject();
    const body = z.strictObject({
      overrides: z.array(z.strictObject({ id: z.string().min(1), due_date: DATE.nullable().optional(), estimate_hours: z.number().min(0).max(500).optional(), state: z.enum(WORK_STATES).optional(), role: z.enum(WORK_ROLES).optional() })).max(200).optional(),
      add_edges: z.array(z.strictObject({ from_id: z.string().min(1), to_id: z.string().min(1) })).max(50).optional(),
      remove_edges: z.array(z.strictObject({ from_id: z.string().min(1), to_id: z.string().min(1) })).max(50).optional(),
      month: z.string().regex(/^\d{4}-\d{2}$/).optional()
    }).parse(req.body ?? {});
    const { items, deps } = await loadGraph(ctx, p.id);
    const by = new Map(items.map((i) => [i.id, i]));
    for (const o of body.overrides ?? []) if (!by.has(o.id)) throw new DomainError("NOT_FOUND", `Không tìm thấy công việc ${o.id}`);
    for (const e of [...(body.add_edges ?? []), ...(body.remove_edges ?? [])]) if (!by.has(e.from_id) || !by.has(e.to_id)) throw new DomainError("NOT_FOUND", "Phụ thuộc giả định có công việc ngoài dự án");
    const sim = items.filter((i) => i.state !== "cancelled").map((i) => {
      const o = body.overrides?.find((x) => x.id === i.id);
      return { id: i.id, title: i.title, role: o?.role ?? i.role, state: o?.state ?? i.state, estimate_hours: o?.estimate_hours ?? Number(i.estimate_hours), due_date: o && o.due_date !== undefined ? o.due_date : i.due_date };
    });
    const simIds = new Set(sim.map((s) => s.id));
    const edges = [...deps.filter((d) => !(body.remove_edges ?? []).some((r) => r.from_id === d.from_id && r.to_id === d.to_id)), ...(body.add_edges ?? [])].filter((d) => simIds.has(d.from_id) && simIds.has(d.to_id));
    const title = (x: string) => by.get(x)?.title ?? x;
    const cycle = findCycle(edges.map((d) => ({ from: d.from_id, to: d.to_id })));
    const cap = await capacityFor(ctx, p.id, body.month);
    const open = sim.filter((s) => s.state !== "done" && s.state !== "cancelled");
    const capacity = capacityRows(open.map((s) => ({ role: s.role, hours: s.estimate_hours })), cap.map);
    if (cycle) return sendOk(reply, { ok: false, cycle, cycle_titles: cycle.map(title), message: `Vòng phụ thuộc: ${cycle.map(title).join(" → ")}`, order: [], schedule_conflicts: [], impacted: [], capacity: { month: cap.month, rows: capacity }, wip: wipRows(sim) }, ctx.meta());
    const order = topoOrder(sim.map((s) => s.id), edges.map((d) => ({ from: d.from_id, to: d.to_id })));
    const simBy = new Map(sim.map((s) => [s.id, s]));
    const orderView = order.map((id, idx) => {
      const s = simBy.get(id)!;
      const predDue = edges.filter((e) => e.to_id === id).map((e) => simBy.get(e.from_id)?.due_date).filter((x): x is string => Boolean(x)).sort().at(-1) ?? null;
      return { step: idx + 1, id, title: s.title, role: s.role, state: s.state, estimate_hours: s.estimate_hours, due_date: s.due_date, earliest_after: predDue, conflict: Boolean(predDue && s.due_date && s.due_date < predDue) };
    });
    const before = scheduleConflicts(items, deps);
    const after = scheduleConflicts(sim, edges);
    const changes = (body.overrides ?? []).flatMap((o) => {
      const i = by.get(o.id)!;
      return (["due_date", "estimate_hours", "state", "role"] as const).filter((f) => o[f] !== undefined && String(o[f]) !== String(f === "estimate_hours" ? Number(i[f]) : i[f])).map((f) => ({ id: o.id, title: i.title, field: f, before: f === "estimate_hours" ? Number(i[f]) : i[f], after: o[f] }));
    });
    const impacted = after.filter((c) => !before.some((b) => b.from_id === c.from_id && b.to_id === c.to_id));
    return sendOk(reply, {
      ok: after.length === 0 && !capacity.some((c) => c.status === "over"),
      cycle: null,
      order: orderView,
      schedule_conflicts: after,
      impacted,
      resolved: before.filter((b) => !after.some((c) => c.from_id === b.from_id && c.to_id === b.to_id)),
      capacity: { month: cap.month, rows: capacity },
      wip: wipRows(sim),
      changes,
      hours_by_role: Object.fromEntries(capacity.map((c) => [c.role, c.demand_hours]))
    }, ctx.meta({ warnings: [...(impacted.length ? [`${impacted.length} công việc sẽ bị xếp trước phụ thuộc`] : []), ...capacity.filter((c) => c.status === "over").map((c) => `Vượt năng lực ${c.role}: ${c.demand_hours}/${c.capacity_hours} giờ`)] }));
  });

  app.post("/api/v1/roadmap-baselines", async (req, reply) =>
    withIdempotency(req, reply, "POST /roadmap-baselines", async () => {
      const ctx = req.ctx;
      ctx.require("roadmap.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ name: z.string().trim().min(3).max(80), note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const items = await ctx.q<{ id: string; due_date: string | null; state: string; estimate_hours: number }>("SELECT id, due_date::text AS due_date, state, estimate_hours::float AS estimate_hours FROM work_items WHERE project_id = $1 AND state <> 'cancelled' ORDER BY id", [p.id]);
      const id = newId("rb");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO roadmap_baselines (id, tenant_id, project_id, name, note, snapshot, item_count, locked_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [id, ctx.tenant.id, p.id, body.name, body.note ?? null, JSON.stringify(items), items.length, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "roadmap.baseline_lock", object_type: "roadmap_baseline", object_id: id, summary: `Khoá baseline '${body.name}' (${items.length} công việc)` });
      });
      return { status: 201, body: { data: { id, name: body.name, item_count: items.length }, meta: ctx.meta() } };
    }, { required: true })
  );

}
