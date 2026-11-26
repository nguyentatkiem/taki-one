/**
 * G1 · M07 chia lead và kiểm soát SLA: quy tắc chia (CRUD có phiên bản, người duyệt, ngày hiệu lực), chạy mô phỏng (không ghi),
 * hàng chờ có lý do + người trực, tải từng người (năng lực đã xác nhận, nghỉ phép đồng bộ, hạn mức), lịch làm việc đội.
 * SLA: hạn nhận + liên hệ đầu tính theo lịch đội (addBusinessMinutes); tick định kỳ phát hiện vi phạm → ghi sla_breached_at,
 * thông báo trưởng nhóm, KHÔNG tự chuyển chủ (AC06, AC07).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, LEAD_STATUS_LABELS, zId, zVersion } from "@taki/contracts";
import { localParts, newId } from "@taki/domain";
import type { Clock } from "@taki/domain";
import type { Db } from "@taki/db";
import { writeAudit, writeOutbox } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, membersLite, lite } from "../../lib/common";
import { leadVisibilitySql, requireLead } from "../../lib/access";
import { teamCalendar } from "../../lib/crm";
import { notify } from "../../lib/notify";
import { realtime } from "../../realtime";
import { ineligibleReason } from "@taki/domain";
import { LEAD_SOURCES, loadRefs, loadRoutingMembers, loadRules, planRouting, qOf, slaInfo } from "./g1-shared";

const zConditions = z.strictObject({
  kind: z.enum(["b2b", "b2c"]).nullable().optional(),
  product_ids: z.array(zId).max(20).optional(),
  regions: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  sources: z.array(z.enum(LEAD_SOURCES)).max(10).optional()
});
const zRuleBody = z.strictObject({
  name: z.string().trim().min(3).max(120),
  priority: z.number().int().min(1).max(999),
  active: z.boolean().default(true),
  conditions: zConditions.default({}),
  target_team_id: zId,
  strategy: z.enum(["weighted_round_robin", "least_loaded"]),
  weights: z.record(zId, z.number().int().min(0).max(10)).default({}),
  duty_member_id: zId.nullable().optional(),
  accept_minutes: z.number().int().min(1).max(1440),
  first_contact_minutes: z.number().int().min(1).max(2880),
  keep_existing_relationship: z.boolean().default(true)
});
const zRulePatch = zRuleBody.partial().extend({ expected_version: zVersion, reason: z.string().trim().max(500).optional() });

function canViewRouting(ctx: Ctx) {
  ctx.requireAny("routing.manage", "lead.assign");
}

async function validateRule(ctx: Ctx, r: { target_team_id: string; duty_member_id?: string | null; weights: Record<string, number>; conditions: any; accept_minutes: number; first_contact_minutes: number }) {
  const fe: Record<string, string> = {};
  const team = (await ctx.q<any>("SELECT id, kind, lead_member_id FROM teams WHERE id = $1", [r.target_team_id]))[0];
  if (!team || !["sales_b2b", "sales_b2c"].includes(team.kind)) fe.target_team_id = "Đội nhận phải là đội bán hàng";
  if (r.duty_member_id) {
    const m = (await ctx.q<any>("SELECT status FROM members WHERE id = $1", [r.duty_member_id]))[0];
    if (!m || m.status === "left" || m.status === "locked") fe.duty_member_id = "Người trực phải đang hoạt động";
  }
  const ids = Object.keys(r.weights ?? {});
  if (ids.length) {
    const ms = await ctx.q<any>("SELECT id, team_id FROM members WHERE id = ANY($1)", [ids]);
    const bad = ids.filter((i) => !ms.find((m) => m.id === i && m.team_id === r.target_team_id));
    if (bad.length) fe.weights = "Trọng số chỉ áp dụng cho thành viên của đội nhận";
  }
  if (r.conditions?.product_ids?.length) {
    const ps = await ctx.q<any>("SELECT id FROM products WHERE id = ANY($1)", [r.conditions.product_ids]);
    if (ps.length !== r.conditions.product_ids.length) fe["conditions.product_ids"] = "Có sản phẩm không tồn tại";
  }
  if (r.first_contact_minutes < r.accept_minutes) fe.first_contact_minutes = "Hạn liên hệ đầu phải không sớm hơn hạn nhận";
  if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Quy tắc chưa hợp lệ", { fieldErrors: fe });
}

function availability(m: { status: string; on_leave: boolean; accepts_leads: boolean; open_leads: number; lead_capacity: number }): { key: string; label: string } {
  if (m.status === "left") return { key: "left", label: "Đã nghỉ việc" };
  if (m.status === "locked") return { key: "locked", label: "Bị khoá" };
  if (m.on_leave) return { key: "on_leave", label: "Nghỉ phép" };
  if (!m.accepts_leads) return { key: "not_accepting", label: "Không nhận lead" };
  if (m.open_leads >= m.lead_capacity) return { key: "full", label: "Đủ tải" };
  return { key: "ready", label: "Sẵn sàng" };
}

export async function registerRoutingRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/routing/rules", async (req, reply) => {
    const ctx = req.ctx;
    canViewRouting(ctx);
    const rules = await loadRules(qOf(ctx), false);
    const teams = await ctx.q<any>("SELECT id, code, name, kind, lead_member_id, timezone, work_calendar FROM teams WHERE kind IN ('sales_b2b','sales_b2c') ORDER BY code");
    const memberIds = [...rules.flatMap((r) => [r.duty_member_id, r.created_by, r.approved_by, ...Object.keys(r.weights ?? {})]), ...teams.map((t) => t.lead_member_id)];
    const members = await membersLite(ctx, memberIds);
    const refs = await loadRefs(ctx);
    const queued = await (async () => {
      const p: unknown[] = [];
      return ctx.q<any>(`SELECT l.routing_rule_id, count(*)::int AS n FROM leads l WHERE l.owner_id IS NULL AND l.status = 'new' AND ${leadVisibilitySql(ctx, "l", p)} GROUP BY l.routing_rule_id`, p);
    })();
    const calendars = await Promise.all(teams.map(async (t) => ({ team_id: t.id, ...(await teamCalendar(qOf(ctx), t.id)) })));
    return sendOk(reply, {
      can_manage: ctx.has("routing.manage"),
      rules: rules.map((r) => ({
        id: r.id, name: r.name, priority: r.priority, active: r.active, conditions: r.conditions ?? {},
        conditions_label: [r.conditions?.kind ? (r.conditions.kind === "b2b" ? "Lead doanh nghiệp" : "Lead cá nhân") : null, ...(r.conditions?.product_ids ?? []).map((p: string) => refs.products.get(p)?.name ?? p), ...(r.conditions?.regions ?? []), ...(r.conditions?.sources ?? [])].filter(Boolean).join(" · ") || "Mọi lead",
        target_team: refs.teams.get(r.target_team_id) ?? { id: r.target_team_id, name: r.target_team_id }, strategy: r.strategy, strategy_label: r.strategy === "least_loaded" ? "Tải còn trống nhiều nhất" : "Vòng xoay có trọng số",
        weights: Object.entries(r.weights ?? {}).map(([id, w]) => ({ member: lite(members, id) ?? { id, display_name: id }, weight: w })), duty_member: lite(members, r.duty_member_id),
        accept_minutes: r.accept_minutes, first_contact_minutes: r.first_contact_minutes, keep_existing_relationship: r.keep_existing_relationship,
        approved_by: lite(members, r.approved_by), effective_from: iso(r.effective_from), created_by: lite(members, r.created_by), updated_at: iso(r.updated_at), version: r.version,
        queued: queued.find((q) => q.routing_rule_id === r.id)?.n ?? 0
      })),
      teams: teams.map((t) => ({ id: t.id, code: t.code, name: t.name, kind: t.kind, lead: lite(members, t.lead_member_id), calendar: calendars.find((c) => c.team_id === t.id) })),
      fallback: "Không ai đủ điều kiện (nghỉ phép, bị khoá, nghỉ việc, đủ hạn mức hoặc chưa xác nhận năng lực sản phẩm) → lead vào hàng chờ có lý do và người trực chịu trách nhiệm; không tự bỏ lead."
    }, ctx.meta({ as_of: ctx.nowIso(), definition_version: "routing-v1" }));
  });

  app.post("/api/v1/routing/rules", async (req, reply) =>
    withIdempotency(req, reply, "POST /routing/rules", async () => {
      const ctx = req.ctx;
      ctx.require("routing.manage");
      const b = zRuleBody.parse(req.body ?? {});
      await validateRule(ctx, b);
      const id = newId("rr");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO routing_rules (id, tenant_id, name, priority, active, conditions, target_team_id, strategy, weights, duty_member_id, accept_minutes, first_contact_minutes, keep_existing_relationship, cursor, approved_by, effective_from, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,0,$14,$15,$14,$15,$15,1)`,
          [id, ctx.tenant.id, b.name, b.priority, b.active, JSON.stringify(b.conditions), b.target_team_id, b.strategy, JSON.stringify(b.weights), b.duty_member_id ?? null, b.accept_minutes, b.first_contact_minutes, b.keep_existing_relationship, ctx.member.id, now]
        );
        await ctx.audit(q, { action: "routing.rule.create", object_type: "routing_rule", object_id: id, summary: `Tạo quy tắc chia "${b.name}" (ưu tiên ${b.priority})`, after: b });
      });
      return { status: 201, body: { data: { id, version: 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/routing/rules/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /routing/rules/:id", async () => {
      const ctx = req.ctx;
      ctx.require("routing.manage");
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = zRulePatch.parse(req.body ?? {});
      const cur = (await ctx.q<any>("SELECT * FROM routing_rules WHERE id = $1", [id]))[0];
      if (!cur) throw new DomainError("NOT_FOUND");
      assertVersion(cur.version, b.expected_version, "Quy tắc chia");
      const next = {
        name: b.name ?? cur.name, priority: b.priority ?? cur.priority, active: b.active ?? cur.active, conditions: b.conditions ?? cur.conditions ?? {}, target_team_id: b.target_team_id ?? cur.target_team_id, strategy: b.strategy ?? cur.strategy,
        weights: b.weights ?? cur.weights ?? {}, duty_member_id: b.duty_member_id !== undefined ? b.duty_member_id : cur.duty_member_id, accept_minutes: b.accept_minutes ?? cur.accept_minutes, first_contact_minutes: b.first_contact_minutes ?? cur.first_contact_minutes,
        keep_existing_relationship: b.keep_existing_relationship ?? cur.keep_existing_relationship
      };
      await validateRule(ctx, next);
      const now = ctx.nowIso();
      const v = await ctx.tx(async (q) => {
        const up = await q.query<{ version: number }>(
          `UPDATE routing_rules SET name = $3, priority = $4, active = $5, conditions = $6, target_team_id = $7, strategy = $8, weights = $9, duty_member_id = $10, accept_minutes = $11, first_contact_minutes = $12, keep_existing_relationship = $13,
             approved_by = $14, effective_from = $15, updated_at = $15, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`,
          [id, b.expected_version, next.name, next.priority, next.active, JSON.stringify(next.conditions), next.target_team_id, next.strategy, JSON.stringify(next.weights), next.duty_member_id, next.accept_minutes, next.first_contact_minutes, next.keep_existing_relationship, ctx.member.id, now]
        );
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Quy tắc vừa được người khác sửa");
        await ctx.audit(q, { action: "routing.rule.update", object_type: "routing_rule", object_id: id, summary: `Sửa quy tắc chia "${next.name}"`, reason: b.reason ?? null, before: { name: cur.name, priority: cur.priority, active: cur.active, strategy: cur.strategy, accept_minutes: cur.accept_minutes, first_contact_minutes: cur.first_contact_minutes }, after: next });
        return up.rows[0].version;
      });
      return { status: 200, body: { data: { id, version: v }, meta: ctx.meta({ version: v }) } };
    }, { required: true })
  );

  /** Chạy mô phỏng: lead nào sẽ về ai, ai bị bỏ qua vì sao, hạn nhận/liên hệ đầu theo lịch đội. Không ghi gì. */
  app.post("/api/v1/routing/simulate", async (req, reply) => {
    const ctx = req.ctx;
    canViewRouting(ctx);
    const b = z.strictObject({ lead_id: zId.optional(), kind: z.enum(["b2b", "b2c"]).optional(), product_interest: zId.nullable().optional(), region: z.string().max(80).nullable().optional(), source: z.enum(LEAD_SOURCES).optional(), at: z.string().datetime({ offset: true }).optional(), rule: zRuleBody.optional() }).parse(req.body ?? {});
    let input = { kind: b.kind ?? "b2c", product_interest: b.product_interest ?? null, region: b.region ?? null, source: b.source ?? "form", phone_norm: null as string | null, email_norm: null as string | null };
    if (b.lead_id) {
      const { row } = await requireLead(ctx, b.lead_id, "read");
      input = { kind: row.kind, product_interest: row.product_interest, region: row.region, source: row.source, phone_norm: row.phone_norm, email_norm: row.email_norm };
    }
    const at = b.at ?? ctx.nowIso();
    const rq = qOf(ctx);
    let rules: any[] | undefined;
    if (b.rule) {
      await validateRule(ctx, b.rule);
      const current = await loadRules(rq);
      rules = [{ id: "rr_draft", ...b.rule, cursor: 0 }, ...current.filter((r) => r.priority !== b.rule!.priority || true)].filter((r) => r.active !== false);
    }
    const plan = await planRouting(rq, input, at, ctx.tenant.timezone || "Asia/Ho_Chi_Minh", { rules, existing_owner_id: b.lead_id ? undefined : null });
    const members = await membersLite(ctx, [plan.owner_id, plan.duty_member_id, plan.existing_owner_id, ...plan.skipped.map((s) => s.member_id)]);
    const refs = await loadRefs(ctx);
    return sendOk(reply, {
      input: { ...input, phone_norm: undefined, email_norm: undefined, at },
      owner: lite(members, plan.owner_id), team: plan.team_id ? refs.teams.get(plan.team_id) ?? null : null, rule: plan.rule_id ? { id: plan.rule_id, name: plan.rule_name } : null, reason: plan.reason,
      queued: !plan.owner_id, queue_reason: plan.queue_reason, duty_member: lite(members, plan.duty_member_id), existing_owner: lite(members, plan.existing_owner_id),
      skipped: plan.skipped.map((s) => ({ member: lite(members, s.member_id) ?? { id: s.member_id, display_name: s.member_id }, why: s.why })),
      accept_minutes: plan.accept_minutes, first_contact_minutes: plan.first_contact_minutes, accept_due_at: plan.accept_due_at, first_attempt_due_at: plan.first_attempt_due_at,
      calendar: plan.calendar, note: "Mô phỏng theo dữ liệu hiện tại; không ghi phân công, không đổi con trỏ vòng xoay."
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Tải từng người nhận lead: đang xử lý / hạn mức / khả dụng / thứ phân công. Trưởng nhóm chỉ thấy đội mình. */
  app.get("/api/v1/routing/load", async (req, reply) => {
    const ctx = req.ctx;
    canViewRouting(ctx);
    const { team } = z.object({ team: zId.optional() }).parse(req.query ?? {});
    const tz = ctx.tenant.timezone || "Asia/Ho_Chi_Minh";
    const today = localParts(ctx.nowIso(), tz).date;
    const all = await loadRoutingMembers(qOf(ctx), today);
    const teams = await ctx.q<any>("SELECT id, name, kind FROM teams WHERE kind IN ('sales_b2b','sales_b2c')");
    const allowedTeams = ctx.scope === "tenant" ? teams.map((t) => t.id) : ctx.ledTeamIds;
    const rows = all.filter((m) => m.team_id && allowedTeams.includes(m.team_id) && (!team || m.team_id === team));
    const lites = await membersLite(ctx, rows.map((m) => m.id));
    const rules = await loadRules(qOf(ctx));
    return sendOk(reply, {
      as_of_date: today,
      members: rows.map((m) => {
        const av = availability(m);
        const why = ineligibleReason(m);
        const inRules = rules.filter((r) => r.target_team_id === m.team_id).map((r) => ({ id: r.id, name: r.name, weight: (r.weights ?? {})[m.id] ?? null }));
        return { member: lite(lites, m.id), team_id: m.team_id, team_name: teams.find((t) => t.id === m.team_id)?.name ?? null, open_leads: m.open_leads, lead_capacity: m.lead_capacity, free: Math.max(0, m.lead_capacity - m.open_leads), availability: av.key, availability_label: av.label, on_leave: m.leave, status: m.status, accepts_leads: m.accepts_leads, skills: m.skills, regions: m.regions, assign_order: why ? `Bỏ qua: ${why}` : "Có thể nhận", eligible: !why, rules: inRules };
      }).sort((a, b) => (a.team_name ?? "").localeCompare(b.team_name ?? "") || Number(b.eligible) - Number(a.eligible) || (a.member?.display_name ?? "").localeCompare(b.member?.display_name ?? "")),
      teams: teams.filter((t) => allowedTeams.includes(t.id))
    }, ctx.meta({ as_of: ctx.nowIso(), freshness: "fresh", completeness: "complete" }));
  });

  /** Hàng chờ: lead chưa có người phụ trách (lý do + người trực) và lead quá hạn SLA đang mở. */
  app.get("/api/v1/routing/queue", async (req, reply) => {
    const ctx = req.ctx;
    canViewRouting(ctx);
    const p: unknown[] = [];
    const rows = await ctx.q<any>(`SELECT l.* FROM leads l WHERE ${leadVisibilitySql(ctx, "l", p)} AND l.is_test = false AND ((l.owner_id IS NULL AND l.status IN ('new','needs_info')) OR (l.owner_id IS NOT NULL AND l.status IN ('assigned','verifying') AND ((l.accepted_at IS NULL AND l.accept_due_at < $${p.push(ctx.nowIso())}) OR (l.first_attempt_at IS NULL AND l.first_attempt_due_at < $${p.length})))) ORDER BY l.received_at`, p);
    const members = await membersLite(ctx, rows.flatMap((r) => [r.owner_id, r.duty_member_id]));
    const refs = await loadRefs(ctx);
    const now = ctx.nowIso();
    const map = (l: any) => ({ id: l.id, code: l.code, name: l.full_name ?? l.org_name, kind: l.kind, status: l.status, status_label: LEAD_STATUS_LABELS[l.status], queue_reason: l.queue_reason, duty_member: lite(members, l.duty_member_id), owner: lite(members, l.owner_id), team: l.team_id ? refs.teams.get(l.team_id) ?? null : null, product: l.product_interest ? refs.products.get(l.product_interest) ?? null : null, received_at: iso(l.received_at), sla: slaInfo(l, now), version: l.version, can_route: ctx.has("lead.assign") && l.status === "new" });
    return sendOk(reply, { unassigned: rows.filter((r) => !r.owner_id).map(map), overdue: rows.filter((r) => r.owner_id).map(map) }, ctx.meta({ as_of: now, freshness: "fresh" }));
  });
}

/**
 * Tick định kỳ: lead quá hạn nhận hoặc quá hạn liên hệ đầu (theo lịch đội) → ghi sla_breached_at một lần, audit, outbox LeadSlaBreached,
 * thông báo trưởng nhóm và người phụ trách. Không tự chuyển chủ (chính sách chuyển do trưởng nhóm quyết định).
 */
export async function runSlaTick(deps: { db: Db; clock: Clock }): Promise<number> {
  const tenants = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active'")).rows;
  const now = deps.clock.nowIso();
  let total = 0;
  for (const t of tenants) {
    const breached = await deps.db.tenantTx(t.id, async (q) => {
      const rows = (await q.query<any>(
        `SELECT l.id, l.code, l.owner_id, l.team_id, l.accepted_at, l.accept_due_at, l.first_attempt_at, l.first_attempt_due_at, tm.lead_member_id
         FROM leads l LEFT JOIN teams tm ON tm.id = l.team_id
         WHERE l.sla_breached_at IS NULL AND l.owner_id IS NOT NULL AND l.is_test = false AND l.status IN ('assigned','verifying','qualified')
           AND ((l.accepted_at IS NULL AND l.accept_due_at < $1) OR (l.first_attempt_at IS NULL AND l.first_attempt_due_at < $1))
         ORDER BY l.accept_due_at LIMIT 500`, [now])).rows;
      const out: { id: string; to: string[] }[] = [];
      for (const l of rows) {
        const kind = !l.accepted_at && l.accept_due_at && new Date(l.accept_due_at).toISOString() < now ? "accept" : "first_contact";
        const up = await q.query("UPDATE leads SET sla_breached_at = $2 WHERE id = $1 AND sla_breached_at IS NULL RETURNING id", [l.id, now]);
        if (!up.rows.length) continue;
        const label = kind === "accept" ? "quá hạn nhận lead" : "quá hạn liên hệ lần đầu";
        await writeAudit(q, { tenant_id: t.id, actor_id: "system", actor_name: "Hệ thống SLA", actor_type: "system", action: "lead.sla_breach", object_type: "lead", object_id: l.id, summary: `Lead ${l.code} ${label} (hạn ${kind === "accept" ? iso(l.accept_due_at) : iso(l.first_attempt_due_at)}); không tự chuyển chủ`, trace_id: `trc_sla_${l.id}`, at: now });
        await writeOutbox(q, { tenant_id: t.id, aggregate_type: "lead", aggregate_id: l.id, aggregate_version: 0, type: "LeadSlaBreached", payload: { lead_id: l.id, kind, owner_id: l.owner_id }, correlation_id: `trc_sla_${l.id}`, actor_ref: "system", at: now });
        const to = [l.lead_member_id, l.owner_id].filter(Boolean) as string[];
        await notify(q, { tenant_id: t.id, member_ids: to, kind: "lead_sla_breach", title: `Lead ${l.code} ${label}`, body: "Theo lịch làm việc của đội. Hệ thống không tự chuyển chủ; trưởng nhóm quyết định phân công lại nếu cần.", link: `/leads/${l.id}`, object_type: "lead", object_id: l.id, actor_member_id: null, priority: "high", dedupe_key: `lead_sla_breach:${l.id}:${kind}`, at: now, skip_actor: false });
        out.push({ id: l.id, to });
      }
      return out;
    });
    for (const b of breached) realtime.publish(t.id, b.to, { type: "lead.updated", data: { id: b.id, sla_breached: true }, at: now });
    total += breached.length;
  }
  return total;
}
