/**
 * G1 · M08 phân khúc và chấm điểm lead: bộ quy tắc có phiên bản (nháp → chạy thử trên lead mẫu cho thấy điểm cũ/mới → kích hoạt cần
 * scoring.manage). validateRuleSet chặn thuộc tính nhạy cảm; trường điều kiện chỉ lấy từ danh mục dữ kiện. Kích hoạt tính lại điểm
 * mọi lead (lưu score_version + scored_at). Điểm 0-100 là mức ưu tiên xử lý, không phải xác suất mua; dữ liệu thiếu có nhãn.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, LEAD_STATUS_LABELS, zId, zReason, zVersion } from "@taki/contracts";
import { LEAD_FACT_LABELS, SENSITIVE_SCORE_FIELDS, leadFacts, newId, scoreLead, validateRuleSet, type ScoreRule, type ScoreRuleSet } from "@taki/domain";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { membersLite, lite } from "../../lib/common";
import { leadVisibilitySql } from "../../lib/access";
import { activeRuleSet, computeScore, qOf, storeScore } from "./g1-shared";

const FACT_FIELDS = Object.keys(LEAD_FACT_LABELS);
const FACT_HINTS: Record<string, { type: "enum" | "text" | "bool" | "number"; values?: string[] }> = {
  kind: { type: "enum", values: ["b2b", "b2c"] }, source: { type: "enum", values: ["form", "csv", "manual", "event", "affiliate", "connector", "referral"] }, product_interest: { type: "text" }, need: { type: "text" }, region: { type: "text" },
  company_size: { type: "enum", values: ["1-10", "10-50", "50-200", "200+"] }, decision_role: { type: "enum", values: ["decision_maker", "influencer", "user"] }, budget_stated: { type: "bool" }, event_attended: { type: "bool" }, replied: { type: "bool" },
  pricing_page_views: { type: "number" }, learning_goal: { type: "text" }
};

const zRule = z.strictObject({
  key: z.string().regex(/^[a-z0-9_]{2,40}$/, "Mã quy tắc gồm chữ thường, số, gạch dưới"),
  label: z.string().trim().min(2).max(120),
  category: z.enum(["fit", "engagement"]),
  points: z.number().int().min(-60).max(60),
  field: z.string().min(1).max(40),
  op: z.enum(["eq", "neq", "in", "present", "gte", "lte", "contains"]),
  value: z.union([z.string().max(120), z.number(), z.boolean(), z.array(z.union([z.string().max(120), z.number()])).max(20)]).optional(),
  applies_to: z.enum(["b2b", "b2c", "both"]).optional()
});
const zRules = z.array(zRule).min(1).max(40);

/** Kiểm tra bộ quy tắc: thuộc tính nhạy cảm (validateRuleSet), trường ngoài danh mục dữ kiện, mã trùng, thiếu giá trị so sánh. */
function checkRules(rules: ScoreRule[]): string[] {
  const errs = validateRuleSet({ version: 0, fit_max: 60, engagement_max: 40, rules });
  const keys = new Set<string>();
  for (const r of rules) {
    if (keys.has(r.key)) errs.push(`Mã quy tắc "${r.key}" bị trùng`);
    keys.add(r.key);
    if (!SENSITIVE_SCORE_FIELDS.includes(r.field) && !FACT_FIELDS.includes(r.field)) errs.push(`Quy tắc "${r.label}" dùng trường "${r.field}" ngoài danh mục dữ kiện được phép`);
    if (r.op !== "present" && r.value === undefined) errs.push(`Quy tắc "${r.label}" thiếu giá trị so sánh`);
  }
  return errs;
}

function rsDto(r: any, members: Map<string, any>) {
  return { id: r.id, version: r.version, status: r.status, fit_max: r.fit_max, engagement_max: r.engagement_max, rules: r.rules, note: r.note, created_by: lite(members, r.created_by), created_at: iso(r.created_at), approved_by: lite(members, r.approved_by), activated_at: iso(r.activated_at) };
}

async function sampleLeads(ctx: Ctx, ids?: string[]): Promise<any[]> {
  const p: unknown[] = [];
  const vis = leadVisibilitySql(ctx, "l", p);
  if (ids?.length) {
    p.push(ids);
    return ctx.q<any>(`SELECT l.* FROM leads l WHERE l.id = ANY($${p.length}) AND ${vis} ORDER BY l.code`, p);
  }
  return ctx.q<any>(`SELECT l.* FROM leads l WHERE ${vis} AND l.status NOT IN ('merged','needs_info') AND l.is_test = false ORDER BY l.received_at DESC LIMIT 12`, p);
}

async function recomputeAll(ctx: Ctx, rs: ScoreRuleSet): Promise<number> {
  return ctx.tx(async (q) => {
    const rows = (await q.query<any>("SELECT id, kind, source, product_interest, need, region, qualification, engagement, status FROM leads WHERE status <> 'merged'")).rows;
    const now = ctx.nowIso();
    for (const l of rows) await storeScore(q, l.id, computeScore(l, rs), now);
    return rows.length;
  });
}

export async function registerScoringRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/scoring/rule-sets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("lead.read", "scoring.manage");
    const rows = await ctx.q<any>("SELECT * FROM scoring_rule_sets ORDER BY version DESC");
    const members = await membersLite(ctx, rows.flatMap((r) => [r.created_by, r.approved_by]));
    const active = rows.find((r) => r.status === "active") ?? null;
    // Phân bố điểm trên lead đọc được (để thấy tác động; không phải xác suất mua)
    const p: unknown[] = [];
    const dist = await ctx.q<any>(`SELECT CASE WHEN l.score IS NULL THEN 'none' WHEN l.score >= 70 THEN 'high' WHEN l.score >= 40 THEN 'mid' ELSE 'low' END AS band, count(*)::int AS n FROM leads l WHERE ${leadVisibilitySql(ctx, "l", p)} AND l.status NOT IN ('merged') AND l.is_test = false GROUP BY 1`, p);
    const stale = await (async () => {
      if (!active) return 0;
      const sp: unknown[] = [active.version];
      return (await ctx.q<any>(`SELECT count(*)::int AS n FROM leads l WHERE (l.score_version IS DISTINCT FROM $1) AND l.status NOT IN ('merged','needs_info') AND ${leadVisibilitySql(ctx, "l", sp)}`, sp))[0]?.n ?? 0;
    })();
    return sendOk(reply, {
      can_manage: ctx.has("scoring.manage"),
      active: active ? rsDto(active, members) : null,
      versions: rows.map((r) => rsDto(r, members)),
      facts: FACT_FIELDS.map((k) => ({ key: k, label: LEAD_FACT_LABELS[k], ...FACT_HINTS[k] })),
      sensitive_fields: SENSITIVE_SCORE_FIELDS,
      distribution: ["high", "mid", "low", "none"].map((band) => ({ band, label: band === "high" ? "Ưu tiên cao (từ 70)" : band === "mid" ? "Trung bình (40-69)" : band === "low" ? "Thấp (dưới 40)" : "Chưa chấm (thiếu liên hệ)", n: dist.find((d) => d.band === band)?.n ?? 0 })),
      stale_scores: Number(stale),
      meaning: "Điểm 0-100 là mức ưu tiên xử lý, không phải xác suất mua. Phù hợp tối đa 60, tương tác tối đa 40. Các quy tắc là cấu hình minh hoạ, cần kiểm chứng bằng dữ liệu thực."
    }, ctx.meta({ as_of: ctx.nowIso(), definition_version: active ? `score-v${active.version}` : null }));
  });

  app.post("/api/v1/scoring/rule-sets", async (req, reply) =>
    withIdempotency(req, reply, "POST /scoring/rule-sets", async () => {
      const ctx = req.ctx;
      ctx.require("scoring.manage");
      const b = z.strictObject({ rules: zRules, note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const errs = checkRules(b.rules as ScoreRule[]);
      if (errs.length) throw new DomainError("VALIDATION_FAILED", errs[0], { fieldErrors: { rules: errs.join("; ") }, context: { errors: errs } });
      const id = newId("srs");
      const v = await ctx.tx(async (q) => {
        const next = Number((await q.query<any>("SELECT COALESCE(max(version), 0) + 1 AS v FROM scoring_rule_sets")).rows[0].v);
        await q.query("INSERT INTO scoring_rule_sets (id, tenant_id, version, status, fit_max, engagement_max, rules, note, created_by, created_at) VALUES ($1,$2,$3,'draft',60,40,$4,$5,$6,$7)", [id, ctx.tenant.id, next, JSON.stringify(b.rules), b.note ?? null, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "scoring.draft", object_type: "scoring_rule_set", object_id: id, summary: `Tạo bản nháp quy tắc điểm phiên bản ${next}` });
        return next;
      });
      return { status: 201, body: { data: { id, version: v, status: "draft" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/scoring/rule-sets/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /scoring/rule-sets/:id", async () => {
      const ctx = req.ctx;
      ctx.require("scoring.manage");
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = z.strictObject({ rules: zRules.optional(), note: z.string().trim().max(500).optional(), expected_version: zVersion }).parse(req.body ?? {});
      const cur = (await ctx.q<any>("SELECT * FROM scoring_rule_sets WHERE id = $1", [id]))[0];
      if (!cur) throw new DomainError("NOT_FOUND");
      if (cur.status !== "draft") throw new DomainError("CONFLICT", "Chỉ sửa bản nháp; phiên bản đã kích hoạt là bất biến");
      if (cur.version !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Bản nháp không khớp phiên bản", { currentVersion: cur.version });
      if (b.rules) {
        const errs = checkRules(b.rules as ScoreRule[]);
        if (errs.length) throw new DomainError("VALIDATION_FAILED", errs[0], { fieldErrors: { rules: errs.join("; ") }, context: { errors: errs } });
      }
      await ctx.tx(async (q) => {
        await q.query("UPDATE scoring_rule_sets SET rules = COALESCE($2, rules), note = COALESCE($3, note) WHERE id = $1 AND status = 'draft'", [id, b.rules ? JSON.stringify(b.rules) : null, b.note ?? null]);
        await ctx.audit(q, { action: "scoring.draft_update", object_type: "scoring_rule_set", object_id: id, summary: `Sửa bản nháp quy tắc điểm phiên bản ${cur.version}` });
      });
      return { status: 200, body: { data: { id, version: cur.version }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chạy thử: điểm hiện lưu (phiên bản cũ) so với điểm theo bộ quy tắc được chọn, trên lead mẫu người xem đọc được. Không ghi. */
  app.post("/api/v1/scoring/rule-sets/:id/dry-run", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("lead.read", "scoring.manage");
    const { id } = z.object({ id: zId }).parse(req.params);
    const b = z.strictObject({ lead_ids: z.array(zId).max(20).optional(), rules: zRules.optional() }).parse(req.body ?? {});
    const target = id === "active" ? (await ctx.q<any>("SELECT * FROM scoring_rule_sets WHERE status = 'active' ORDER BY version DESC LIMIT 1"))[0] : (await ctx.q<any>("SELECT * FROM scoring_rule_sets WHERE id = $1", [id]))[0];
    if (!target) throw new DomainError("NOT_FOUND");
    if (b.rules && !ctx.has("scoring.manage")) throw new DomainError("SCOPE_DENIED", "Chạy thử quy tắc chưa lưu cần quyền cấu hình điểm");
    const rules = (b.rules as ScoreRule[] | undefined) ?? target.rules;
    const errs = checkRules(rules);
    if (errs.length) throw new DomainError("VALIDATION_FAILED", errs[0], { fieldErrors: { rules: errs.join("; ") }, context: { errors: errs } });
    const rsNew: ScoreRuleSet = { version: target.version, fit_max: target.fit_max, engagement_max: target.engagement_max, rules };
    const { rs: active } = await activeRuleSet(qOf(ctx));
    const leads = await sampleLeads(ctx, b.lead_ids);
    const products = new Map((await ctx.q<any>("SELECT id, name FROM products")).map((p) => [p.id, p.name]));
    const results = leads.map((l) => {
      const facts = leadFacts({ kind: l.kind, source: l.source, product_interest: l.product_interest, need: l.need, region: l.region, qualification: l.qualification ?? {}, engagement: l.engagement ?? {} });
      const nw = l.status === "needs_info" ? null : scoreLead(facts, rsNew, LEAD_FACT_LABELS);
      const cur = l.status === "needs_info" ? null : scoreLead(facts, active, LEAD_FACT_LABELS);
      return {
        lead: { id: l.id, code: l.code, name: l.full_name ?? l.org_name, kind: l.kind, status: l.status, status_label: LEAD_STATUS_LABELS[l.status], product: l.product_interest ? products.get(l.product_interest) ?? null : null },
        stored: { score: l.score ?? null, version: l.score_version ?? null, scored_at: iso(l.scored_at) },
        current: cur ? { score: cur.score, fit: cur.fit, engagement: cur.engagement, version: cur.version } : null,
        proposed: nw ? { score: nw.score, fit: nw.fit, engagement: nw.engagement, version: nw.version, reasons: nw.reasons, missing: nw.missing } : null,
        delta: nw && cur ? nw.score - cur.score : null
      };
    });
    return sendOk(reply, {
      rule_set: { id: target.id, version: target.version, status: target.status }, active_version: active.version, results,
      summary: { leads: results.length, increased: results.filter((r) => (r.delta ?? 0) > 0).length, decreased: results.filter((r) => (r.delta ?? 0) < 0).length, unchanged: results.filter((r) => r.delta === 0).length },
      note: "Chạy thử không ghi điểm. Dữ liệu thiếu được liệt kê, không tự bịa."
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/scoring/rule-sets/:id/activate", async (req, reply) =>
    withIdempotency(req, reply, "POST /scoring/rule-sets/:id/activate", async () => {
      const ctx = req.ctx;
      ctx.require("scoring.manage");
      const { id } = z.object({ id: zId }).parse(req.params);
      const b = z.strictObject({ reason: zReason, expected_version: zVersion }).parse(req.body ?? {});
      const cur = (await ctx.q<any>("SELECT * FROM scoring_rule_sets WHERE id = $1", [id]))[0];
      if (!cur) throw new DomainError("NOT_FOUND");
      if (cur.status !== "draft") throw new DomainError("CONFLICT", cur.status === "active" ? "Phiên bản này đang hiệu lực" : "Phiên bản đã ngừng; tạo bản nháp mới");
      if (cur.version !== b.expected_version) throw new DomainError("VERSION_CONFLICT", "Bản nháp không khớp phiên bản", { currentVersion: cur.version });
      const errs = checkRules(cur.rules);
      if (errs.length) throw new DomainError("VALIDATION_FAILED", errs[0], { context: { errors: errs } });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE scoring_rule_sets SET status = 'retired' WHERE status = 'active'");
        const up = await q.query("UPDATE scoring_rule_sets SET status = 'active', approved_by = $2, activated_at = $3 WHERE id = $1 AND status = 'draft' RETURNING id", [id, ctx.member.id, now]);
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Bản nháp vừa thay đổi");
        await ctx.audit(q, { action: "scoring.activate", object_type: "scoring_rule_set", object_id: id, summary: `Kích hoạt quy tắc điểm phiên bản ${cur.version}`, reason: b.reason });
      });
      const n = await recomputeAll(ctx, { version: cur.version, fit_max: cur.fit_max, engagement_max: cur.engagement_max, rules: cur.rules });
      ctx.emit({ to: [ctx.member.id], type: "lead.updated", data: { scoring_version: cur.version } });
      return { status: 200, body: { data: { id, version: cur.version, status: "active", recomputed: n }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/scoring/recompute", async (req, reply) =>
    withIdempotency(req, reply, "POST /scoring/recompute", async () => {
      const ctx = req.ctx;
      ctx.require("scoring.manage");
      const { rs } = await activeRuleSet(qOf(ctx));
      const n = await recomputeAll(ctx, rs);
      await ctx.tx((q) => ctx.audit(q, { action: "scoring.recompute", object_type: "scoring_rule_set", object_id: `v${rs.version}`, summary: `Tính lại điểm ${n} lead theo phiên bản ${rs.version}` }));
      return { status: 200, body: { data: { version: rs.version, recomputed: n }, meta: ctx.meta() } };
    }, { required: true })
  );
}
