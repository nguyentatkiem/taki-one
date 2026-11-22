/**
 * S18 Thử nghiệm và học tập (UI_18).
 * - Thử nghiệm cần hypothesis, primary metric, stopping rule, design trước khi chạy; khi chạy khoá biến thử nghiệm
 *   (ad_entities.experiment_lock_id) khỏi optimizer khác (T50).
 * - Kết quả theo evaluateExperiment: chưa đạt kế hoạch mẫu thì không gắn thắng (T51); thiết kế quan sát không kết luận
 *   nhân quả (T52); can thiệp khẩn cấp → contaminated.
 * - Bài học đi candidate → reviewed → validated → active → retired theo người có quyền; không tự đổi chính sách (T53);
 *   bài học thuộc tenant, RLS không cho truyền sang tenant khác (T54).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, type Permission } from "@taki/contracts";
import { canPromoteLesson, diffInterval, evaluateExperiment, newId, type ExperimentDesign, type ExperimentEvaluation, type VariantResult } from "@taki/domain";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, sendOk } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";

export const EXP_METRICS: Record<string, string> = {
  qualified_leads: "Lead đạt",
  new_customers: "Khách mới",
  link_clicks: "Lượt nhấp liên kết",
  registrations: "Lượt đăng ký",
  cost_per_qualified_lead: "Chi phí lead đạt"
};
const DESIGN_LABEL: Record<string, string> = { randomized: "Ngẫu nhiên có kiểm soát", native_split: "Split test của nền tảng", observational: "Quan sát (không ngẫu nhiên)" };
export const EXP_STATE_LABEL: Record<string, string> = { draft: "Nháp", running: "Đang chạy", contaminated: "Bị can thiệp", inconclusive: "Chưa đủ cơ sở kết luận", concluded: "Đã kết luận", stopped: "Đã dừng" };
export const LESSON_STATE_LABEL: Record<string, string> = { candidate: "Ứng viên", reviewed: "Đã xem xét", validated: "Đã xác nhận", active: "Đang áp dụng", retired: "Đã ngừng" };
const LESSON_STATES = ["candidate", "reviewed", "validated", "active", "retired"] as const;

function requireAny(ctx: Ctx, ...perms: Permission[]) {
  if (!perms.some((p) => ctx.has(p))) throw new DomainError("TENANT_FORBIDDEN", "Bạn không có quyền thực hiện thao tác này", { details: { missing_permission: perms.join(" | ") } });
}

function designOf(r: any): ExperimentDesign {
  const d = r.design ?? {};
  return { design: d.design ?? "randomized", min_conversions_per_variant: Number(d.min_conversions_per_variant ?? 30), min_exposures_per_variant: Number(d.min_exposures_per_variant ?? 1000), min_maturity_days: Number(d.min_maturity_days ?? 7), alpha: Number(d.alpha ?? 0.05) };
}

function variantsOf(r: any): (VariantResult & { name: string })[] {
  return (r.variants ?? []).map((v: any) => ({ key: String(v.key), name: String(v.name ?? v.key), exposures: Number(v.exposures ?? 0), conversions: Number(v.conversions ?? 0) }));
}

function maturityDays(r: any, now: Date): number {
  if (!r.started_at) return 0;
  const end = r.ended_at ? new Date(r.ended_at).getTime() : now.getTime();
  return Math.max(0, Math.floor((end - new Date(r.started_at).getTime()) / 86_400_000));
}

/** Đánh giá trực tiếp từ dữ liệu biến thể; stoppingReached = true khi người dùng yêu cầu chốt. */
function evaluateRow(r: any, now: Date, stoppingReached?: boolean): { evaluation: ExperimentEvaluation; sample: Record<string, unknown>; variants: Record<string, unknown>[]; difference: { interval: [number, number] | null; alpha: number; method: string } } {
  const design = designOf(r);
  const vs = variantsOf(r);
  const [a, b] = [vs[0] ?? { key: "A", name: "A", exposures: 0, conversions: 0 }, vs[1] ?? { key: "B", name: "B", exposures: 0, conversions: 0 }];
  const stop = stoppingReached ?? ["concluded", "inconclusive", "stopped"].includes(r.state);
  const evaluation = evaluateExperiment(design, a, b, { maturity_days: maturityDays(r, now), contaminated: r.state === "contaminated", guardrail_breached: Boolean(r.result?.guardrail_breached), stopping_reached: stop });
  const totalExp = vs.reduce((s, v) => s + v.exposures, 0);
  const variants = vs.map((v) => {
    const p = v.exposures > 0 ? v.conversions / v.exposures : null;
    const se = p === null ? null : Math.sqrt((p * (1 - p)) / v.exposures);
    return {
      key: v.key,
      name: v.name,
      exposures: v.exposures,
      conversions: v.conversions,
      rate: p,
      rate_interval: p === null || se === null ? null : [Math.max(0, p - 1.96 * se), Math.min(1, p + 1.96 * se)],
      allocation: totalExp ? v.exposures / totalExp : null,
      conversions_progress: Math.min(1, v.conversions / Math.max(1, design.min_conversions_per_variant)),
      exposures_progress: Math.min(1, v.exposures / Math.max(1, design.min_exposures_per_variant)),
      conversions_needed: Math.max(0, design.min_conversions_per_variant - v.conversions),
      exposures_needed: Math.max(0, design.min_exposures_per_variant - v.exposures)
    };
  });
  const sufficiency = variants.length ? Math.min(...variants.map((v) => Math.min(v.conversions_progress, v.exposures_progress))) : 0;
  const maturity = maturityDays(r, now);
  const alloc = variants.map((v) => v.allocation ?? 0);
  const balanced = alloc.length === 2 && totalExp > 0 ? Math.abs(alloc[0] - alloc[1]) <= 0.1 : null;
  const sample = {
    sufficiency,
    plan_met: variants.every((v) => v.conversions_needed === 0 && v.exposures_needed === 0),
    conversions_collected: vs.reduce((s, v) => s + v.conversions, 0),
    conversions_required: design.min_conversions_per_variant * Math.max(2, vs.length),
    conversions_needed: variants.reduce((s, v) => s + v.conversions_needed, 0),
    exposures_needed: variants.reduce((s, v) => s + v.exposures_needed, 0),
    maturity_days: maturity,
    min_maturity_days: design.min_maturity_days,
    maturity_met: maturity >= design.min_maturity_days,
    allocation_balanced: balanced,
    checks: [
      { label: `Kế hoạch mẫu: tối thiểu ${design.min_conversions_per_variant} chuyển đổi và ${design.min_exposures_per_variant.toLocaleString("vi-VN")} lượt mỗi biến thể`, ok: variants.every((v) => v.conversions_needed === 0 && v.exposures_needed === 0) },
      { label: `Thời gian trưởng thành dữ liệu tối thiểu ${design.min_maturity_days} ngày (hiện ${maturity} ngày)`, ok: maturity >= design.min_maturity_days },
      { label: balanced === null ? "Phân bổ biến thể: chưa có lượt hiển thị" : `Phân bổ gần cân bằng (${alloc.map((x, i) => `${vs[i].key}: ${Math.round(x * 100)}%`).join(" | ")})`, ok: Boolean(balanced) }
    ]
  };
  return { evaluation, sample, variants, difference: { interval: diffInterval(a, b), alpha: design.alpha, method: "Khoảng tin cậy Wald 95% cho chênh lệch tỷ lệ (B trừ A), dùng để sàng lọc" } };
}

function causalNote(design: string): string {
  return design === "observational"
    ? "Thiết kế quan sát: chỉ mô tả tương quan, có thể bị mùa vụ và yếu tố khác chi phối, không kết luận nhân quả."
    : "Thiết kế có ngẫu nhiên: chỉ kết luận khi đạt kế hoạch mẫu, dữ liệu đủ trưởng thành và khoảng tin cậy không chứa 0.";
}

async function targetsInfo(ctx: Ctx, ids: string[]) {
  if (!ids.length) return new Map<string, any>();
  const rows = await ctx.q<any>(
    "SELECT e.id, e.name, e.entity_type, e.account_id, e.experiment_lock_id, e.automation_owner, a.name AS account_name, a.provider FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = ANY($1)",
    [ids]
  );
  return new Map(rows.map((r) => [r.id, r]));
}

async function loadExperiment(ctx: Ctx, id: string): Promise<any> {
  const r = (await ctx.q<any>("SELECT * FROM experiments WHERE id = $1", [id]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  const scope = await ctx.scopedAccountIds();
  if (scope) {
    const t = await targetsInfo(ctx, r.scope_target_ids ?? []);
    if ([...t.values()].some((x) => !scope.includes(x.account_id))) throw new DomainError("NOT_FOUND");
  }
  return r;
}

function expItem(r: any, now: Date, targets: Map<string, any>) {
  const ev = evaluateRow(r, now);
  const d = designOf(r);
  return {
    id: r.id,
    name: r.name,
    hypothesis: r.hypothesis,
    primary_metric: r.primary_metric,
    primary_metric_label: EXP_METRICS[r.primary_metric] ?? r.primary_metric,
    guardrails: r.guardrails ?? [],
    design: d,
    design_label: DESIGN_LABEL[d.design] ?? d.design,
    stopping_rule: r.stopping_rule,
    randomization_unit: r.randomization_unit,
    state: r.state,
    state_label: EXP_STATE_LABEL[r.state] ?? r.state,
    started_at: iso(r.started_at),
    ended_at: iso(r.ended_at),
    created_at: iso(r.created_at),
    version: r.version,
    result: r.result ?? {},
    scope_targets: (r.scope_target_ids ?? []).map((id: string) => {
      const t = targets.get(id);
      return { id, name: t?.name ?? null, provider: t?.provider ?? null, account_name: t?.account_name ?? null, locked_by: t?.experiment_lock_id ?? null };
    }),
    variants: ev.variants,
    evaluation: { ...ev.evaluation, winner: ev.evaluation.winner, causal_note: causalNote(d.design) },
    difference: ev.difference,
    sample: ev.sample
  };
}

const zExperiment = z.strictObject({
  name: z.string().trim().min(3, "Tên thử nghiệm ít nhất 3 ký tự").max(160),
  hypothesis: z.string().trim().min(10, "Giả thuyết cần mô tả rõ (ít nhất 10 ký tự)").max(1000),
  primary_metric: z.enum(Object.keys(EXP_METRICS) as [string, ...string[]], { message: "Chọn chỉ số chính trong danh sách" }),
  guardrails: z.array(z.strictObject({ metric: z.string().min(1).max(60), max_minor: z.string().regex(/^\d{1,18}$/).optional(), min: z.number().optional(), max: z.number().optional() })).max(5).default([]),
  design: z.strictObject({
    design: z.enum(["randomized", "native_split", "observational"]),
    min_conversions_per_variant: z.number().int().min(1, "Mẫu tối thiểu phải dương").max(1_000_000),
    min_exposures_per_variant: z.number().int().min(1).max(100_000_000),
    min_maturity_days: z.number().int().min(0).max(90),
    alpha: z.number().gt(0).lte(0.2)
  }),
  stopping_rule: z.string().trim().min(5, "Cần quy tắc dừng trước khi chạy").max(500),
  randomization_unit: z.string().trim().min(2).max(120),
  scope_target_ids: z.array(z.string().min(1)).min(1, "Chọn ít nhất một đối tượng thử nghiệm").max(20),
  variants: z.array(z.strictObject({ key: z.string().regex(/^[A-Z]$/, "Khoá biến thể là một chữ in hoa"), name: z.string().trim().min(1).max(120) })).length(2, "Thử nghiệm A/B cần đúng hai biến thể")
});

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/experiments", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.read");
    const q = z.object({ state: z.string().optional() }).parse(req.query ?? {});
    const scope = await ctx.scopedAccountIds();
    const rows = await ctx.q<any>("SELECT * FROM experiments ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, started_at DESC NULLS LAST, created_at DESC, id");
    const targets = await targetsInfo(ctx, [...new Set(rows.flatMap((r) => r.scope_target_ids ?? []))]);
    const visible = rows.filter((r) => !scope || (r.scope_target_ids ?? []).every((id: string) => targets.get(id) && scope.includes(targets.get(id).account_id)));
    const now = ctx.now();
    const all = visible.map((r) => expItem(r, now, targets));
    const states = q.state ? q.state.split(",") : null;
    const items = states ? all.filter((x) => states.includes(x.state)) : all;
    const running = all.filter((x) => x.state === "running");
    const lessons = await ctx.q<{ state: string; n: number }>("SELECT state, count(*)::int AS n FROM lessons GROUP BY state");
    const lc = Object.fromEntries(lessons.map((l) => [l.state, l.n]));
    const camp = await ctx.q<any>(
      `SELECT e.id, e.name, e.account_id, a.name AS account_name, a.provider, e.experiment_lock_id, e.automation_owner FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id
       WHERE e.entity_type = 'campaign' AND ($1::text[] IS NULL OR e.account_id = ANY($1)) ORDER BY a.provider, e.name`,
      [scope]
    );
    const counts: Record<string, number> = { all: all.length };
    for (const x of all) counts[x.state] = (counts[x.state] ?? 0) + 1;
    return sendOk(reply, {
      items,
      counts,
      kpis: {
        running: running.length,
        finished: all.filter((x) => x.state === "concluded" || x.state === "inconclusive").length,
        concluded: all.filter((x) => x.state === "concluded").length,
        contaminated: all.filter((x) => x.state === "contaminated").length,
        avg_sufficiency_running: running.length ? running.reduce((s, x) => s + (x.sample.sufficiency as number), 0) / running.length : null,
        running_plan_met: running.filter((x) => x.sample.plan_met).length,
        lessons_total: Object.values(lc).reduce((a, b) => a + b, 0),
        lessons_by_state: lc
      },
      target_options: camp,
      catalog: { metrics: Object.entries(EXP_METRICS).map(([key, label]) => ({ key, label })), designs: Object.entries(DESIGN_LABEL).map(([key, label]) => ({ key, label })) },
      can_manage: ctx.has("experiment.manage"),
      can_review_lessons: ctx.has("lesson.review")
    }, await ctx.meta());
  });

  app.get("/api/v1/experiments/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.read");
    const { id } = req.params as { id: string };
    const r = await loadExperiment(ctx, id);
    const targets = await targetsInfo(ctx, r.scope_target_ids ?? []);
    const item = expItem(r, ctx.now(), targets);
    const records = await ctx.q<any>("SELECT * FROM learning_records WHERE experiment_id = $1 ORDER BY created_at DESC", [id]);
    const lessons = await ctx.q<any>("SELECT * FROM lessons WHERE evidence->>'experiment_id' = $1 OR record_ids && $2::text[] ORDER BY created_at DESC", [id, records.map((x) => x.id)]);
    const rules = await ctx.q<{ id: string; name: string; mode: string }>("SELECT id, name, mode FROM automation_rules WHERE targets && $1::text[] AND mode IN ('canary','active','shadow')", [r.scope_target_ids ?? []]);
    const manage = ctx.has("experiment.manage");
    const preview = r.state === "running" ? evaluateRow(r, ctx.now(), true).evaluation : null;
    return sendOk(reply, {
      ...item,
      conclude_preview: preview,
      learning_records: records.map((x) => ({ ...x, evaluation_at: iso(x.evaluation_at), created_at: iso(x.created_at) })),
      lessons: lessons.map((l) => ({ id: l.id, statement: l.statement, state: l.state, state_label: LESSON_STATE_LABEL[l.state] ?? l.state })),
      locked_rules: rules,
      can_start_reason: !manage ? "Bạn không có quyền quản lý thử nghiệm" : r.state !== "draft" ? "Chỉ bắt đầu được thử nghiệm ở trạng thái nháp" : null,
      can_conclude_reason: !manage ? "Bạn không có quyền quản lý thử nghiệm" : r.state !== "running" ? "Chỉ kết luận thử nghiệm đang chạy" : null,
      can_override_reason: !manage ? "Bạn không có quyền quản lý thử nghiệm" : r.state !== "running" ? "Chỉ can thiệp thử nghiệm đang chạy" : null,
      can_propose_lesson_reason: !manage ? "Bạn không có quyền quản lý thử nghiệm" : r.state !== "concluded" ? "Chưa đủ cơ sở kết luận: chỉ đề xuất cập nhật playbook từ thử nghiệm đã kết luận" : lessons.length ? "Thử nghiệm này đã có bài học được đề xuất" : null
    }, await ctx.meta());
  });

  app.post("/api/v1/experiments", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.manage");
    return withIdempotency(req, reply, "POST /experiments", async () => {
      const b = zExperiment.parse(req.body ?? {});
      if (new Set(b.variants.map((v) => v.key)).size !== b.variants.length) throw new DomainError("VALIDATION_FAILED", "Khoá biến thể phải khác nhau", { fieldErrors: { variants: "Khoá biến thể trùng" } });
      const ids = [...new Set(b.scope_target_ids)];
      const targets = await targetsInfo(ctx, ids);
      const scope = await ctx.scopedAccountIds();
      const missing = ids.filter((t) => !targets.get(t) || (scope && !scope.includes(targets.get(t).account_id)));
      if (missing.length) throw new DomainError("VALIDATION_FAILED", `Không tìm thấy đối tượng trong phạm vi của bạn: ${missing.join(", ")}`, { fieldErrors: { scope_target_ids: "Đối tượng không hợp lệ" } });
      const id = newId("exp");
      const unit = b.design.design === "observational" ? `${b.randomization_unit} (quan sát, không ngẫu nhiên)` : b.randomization_unit;
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO experiments (id, tenant_id, name, hypothesis, primary_metric, guardrails, design, stopping_rule, randomization_unit, scope_target_ids, variants, state, result, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft','{}'::jsonb,$12,$13,$13)`,
          [id, ctx.tenant.id, b.name, b.hypothesis, b.primary_metric, JSON.stringify(b.guardrails), JSON.stringify(b.design), b.stopping_rule, unit, ids, JSON.stringify(b.variants.map((v) => ({ ...v, exposures: 0, conversions: 0 }))), ctx.user.id, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "experiment.created", object_type: "experiment", object_id: id, summary: `Tạo thử nghiệm "${b.name}" (${DESIGN_LABEL[b.design.design]}), chỉ số chính ${EXP_METRICS[b.primary_metric]}`, correlation_id: `corr_${id}` });
      });
      return { status: 201, body: { data: { id, state: "draft", state_label: EXP_STATE_LABEL.draft }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Bắt đầu: khoá biến thử nghiệm khỏi optimizer khác (T50)
  app.post("/api/v1/experiments/:id/start", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /experiments/${id}/start`, async () => {
      const b = z.strictObject({ version: z.number().int() }).parse(req.body ?? {});
      const r = await loadExperiment(ctx, id);
      if (r.version !== b.version) throw new DomainError("CONFLICT");
      if (r.state !== "draft") throw new DomainError("CONFLICT", `Thử nghiệm đang ở trạng thái ${EXP_STATE_LABEL[r.state] ?? r.state}`);
      if (!r.primary_metric || !r.stopping_rule || !r.design?.design) throw new DomainError("VALIDATION_FAILED", "Cần chỉ số chính, quy tắc dừng và thiết kế trước khi chạy");
      const ids: string[] = r.scope_target_ids ?? [];
      const targets = await targetsInfo(ctx, ids);
      const locked = ids.filter((t) => targets.get(t)?.experiment_lock_id && targets.get(t).experiment_lock_id !== id);
      if (locked.length) throw new DomainError("EXPERIMENT_LOCKED", `Đối tượng đang thuộc thử nghiệm khác: ${locked.map((t) => `${targets.get(t).name} (${targets.get(t).experiment_lock_id})`).join(", ")}`, { details: { locked } });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE ad_entities SET experiment_lock_id = $1, updated_at = $3 WHERE id = ANY($2) AND (experiment_lock_id IS NULL OR experiment_lock_id = $1) RETURNING id", [id, ids, now]);
        if (u.rows.length !== ids.length) throw new DomainError("EXPERIMENT_LOCKED", "Đối tượng vừa bị khoá bởi thử nghiệm khác, vui lòng tải lại");
        await q.query("UPDATE experiments SET state = 'running', started_at = $2, updated_at = $2, version = version + 1 WHERE id = $1", [id, now]);
        await audit(q, ctx, { action: "experiment.started", object_type: "experiment", object_id: id, summary: `Bắt đầu thử nghiệm "${r.name}", khoá ${ids.length} đối tượng khỏi optimizer và quy tắc khác`, correlation_id: `corr_${id}` });
        await outbox(q, ctx, "experiment.started", id, { id, locked: ids }, `corr_${id}`);
      });
      return { status: 200, body: { data: { id, state: "running", state_label: EXP_STATE_LABEL.running, locked_targets: ids }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Kết luận: chỉ concluded khi evaluateExperiment cho phép; nếu không → inconclusive kèm lý do; mở khoá target
  app.post("/api/v1/experiments/:id/conclude", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /experiments/${id}/conclude`, async () => {
      const b = z.strictObject({ version: z.number().int(), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      const r = await loadExperiment(ctx, id);
      if (r.version !== b.version) throw new DomainError("CONFLICT");
      if (r.state !== "running") throw new DomainError("CONFLICT", `Chỉ kết luận thử nghiệm đang chạy (hiện: ${EXP_STATE_LABEL[r.state] ?? r.state})`);
      const now = ctx.nowIso();
      const ev = evaluateRow({ ...r, ended_at: now }, ctx.now(), true);
      const e = ev.evaluation;
      const state = e.state === "concluded" ? "concluded" : "inconclusive";
      const design = designOf(r).design;
      const result = {
        winner: state === "concluded" ? e.winner : null,
        lift: e.lift,
        interval: e.interval,
        causal_claim_allowed: e.causal_claim_allowed,
        reasons: e.reasons,
        note: state === "concluded" ? (design === "observational" ? "Thiết kế quan sát: khác biệt chỉ là tương quan, không kết luận nhân quả" : `Kết luận cho phạm vi thử nghiệm này`) : `Chưa đủ cơ sở kết luận: ${e.reasons.join("; ")}`,
        evaluated_at: now,
        evaluated_by: ctx.user.id,
        user_note: b.reason ?? null,
        sample: { conversions_needed: ev.sample.conversions_needed, sufficiency: ev.sample.sufficiency }
      };
      await ctx.tx(async (q) => {
        await q.query("UPDATE experiments SET state = $2, result = $3, ended_at = $4, updated_at = $4, version = version + 1 WHERE id = $1", [id, state, JSON.stringify(result), now]);
        await q.query("UPDATE ad_entities SET experiment_lock_id = NULL, updated_at = $2 WHERE experiment_lock_id = $1", [id, now]);
        await audit(q, ctx, { action: "experiment.completed", object_type: "experiment", object_id: id, summary: state === "concluded" ? `Kết luận thử nghiệm "${r.name}": ${result.winner ? `biến thể ${result.winner} tốt hơn` : "không gắn thắng (thiết kế quan sát)"}` : `Thử nghiệm "${r.name}" chưa đủ cơ sở kết luận, không gắn thắng: ${e.reasons.join("; ")}`, correlation_id: `corr_${id}` });
        await outbox(q, ctx, "experiment.completed", id, { id, state, winner: result.winner }, `corr_${id}`);
      });
      return { status: 200, body: { data: { id, state, state_label: EXP_STATE_LABEL[state], winner: result.winner, lift: e.lift, interval: e.interval, reasons: e.reasons, causal_claim_allowed: e.causal_claim_allowed, unlocked_targets: r.scope_target_ids }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Can thiệp khẩn cấp → contaminated, mở khoá để thao tác khẩn cấp được thực hiện
  app.post("/api/v1/experiments/:id/override", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /experiments/${id}/override`, async () => {
      const b = z.strictObject({ reason: z.string().trim().min(5, "Can thiệp khẩn cấp cần lý do ít nhất 5 ký tự").max(500), version: z.number().int().optional() }).parse(req.body ?? {});
      const r = await loadExperiment(ctx, id);
      if (b.version !== undefined && r.version !== b.version) throw new DomainError("CONFLICT");
      if (r.state !== "running") throw new DomainError("CONFLICT", `Chỉ can thiệp thử nghiệm đang chạy (hiện: ${EXP_STATE_LABEL[r.state] ?? r.state})`);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE experiments SET state = 'contaminated', result = result || $2::jsonb, ended_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [id, JSON.stringify({ contamination: { reason: b.reason, by: ctx.user.id, by_name: ctx.user.name, at: now }, winner: null }), now]);
        await q.query("UPDATE ad_entities SET experiment_lock_id = NULL, updated_at = $2 WHERE experiment_lock_id = $1", [id, now]);
        await audit(q, ctx, { action: "experiment.contaminated", object_type: "experiment", object_id: id, summary: `Can thiệp khẩn cấp vào thử nghiệm "${r.name}": ${b.reason}. Kết quả không dùng làm bằng chứng.`, correlation_id: `corr_${id}` });
        await outbox(q, ctx, "experiment.contaminated", id, { id, reason: b.reason }, `corr_${id}`);
      });
      return { status: 200, body: { data: { id, state: "contaminated", state_label: EXP_STATE_LABEL.contaminated, unlocked_targets: r.scope_target_ids }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Đề xuất cập nhật playbook: tạo bản ghi học tập + bài học ứng viên (không đổi chính sách)
  app.post("/api/v1/experiments/:id/propose-lesson", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("experiment.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /experiments/${id}/propose-lesson`, async () => {
      const b = z.strictObject({ statement: z.string().trim().min(10, "Mô tả bài học ít nhất 10 ký tự").max(500), scope: z.string().trim().min(3).max(200).optional() }).parse(req.body ?? {});
      const r = await loadExperiment(ctx, id);
      if (r.state !== "concluded") throw new DomainError("CONFLICT", "Chỉ đề xuất bài học từ thử nghiệm đã kết luận");
      const exists = await ctx.q<{ id: string }>("SELECT id FROM lessons WHERE evidence->>'experiment_id' = $1", [id]);
      if (exists.length) throw new DomainError("CONFLICT", "Thử nghiệm này đã có bài học được đề xuất");
      const targets = await targetsInfo(ctx, r.scope_target_ids ?? []);
      const scopeText = b.scope ?? [...targets.values()].map((t) => `${t.provider} · ${t.name}`).join(", ");
      const lrId = newId("lr");
      const lesId = newId("les");
      const vs = variantsOf(r);
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO learning_records (id, tenant_id, action_plan_id, experiment_id, context, hypothesis, before_snapshot, after_snapshot, outcome, confounders, scope, evaluation_at, created_at)
           VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [lrId, ctx.tenant.id, id, `Thử nghiệm ${r.name}`, r.hypothesis, JSON.stringify(vs[0] ?? {}), JSON.stringify(vs[1] ?? {}), b.statement, designOf(r).design === "observational" ? ["Thiết kế quan sát, có thể có yếu tố mùa vụ"] : [], scopeText, iso(r.ended_at) ?? ctx.nowIso(), ctx.nowIso()]
        );
        await q.query("INSERT INTO lessons (id, tenant_id, record_ids, statement, scope, state, reviewer_id, evidence, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'candidate',NULL,$6,$7,$7)", [lesId, ctx.tenant.id, [lrId], b.statement, scopeText, JSON.stringify({ experiment_id: id, records: [lrId], winner: r.result?.winner ?? null, interval: r.result?.interval ?? null }), ctx.nowIso()]);
        await audit(q, ctx, { action: "lesson.proposed", object_type: "lesson", object_id: lesId, summary: `Đề xuất bài học ứng viên từ thử nghiệm "${r.name}" (chưa ảnh hưởng chính sách hay quy tắc)`, correlation_id: `corr_${id}` });
      });
      return { status: 201, body: { data: { lesson_id: lesId, learning_record_id: lrId, state: "candidate", state_label: LESSON_STATE_LABEL.candidate }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.get("/api/v1/lessons", async (req, reply) => {
    const ctx = req.ctx;
    requireAny(ctx, "experiment.read", "lesson.review");
    const q = z.object({ state: z.string().optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>("SELECT * FROM lessons ORDER BY CASE state WHEN 'candidate' THEN 0 WHEN 'reviewed' THEN 1 WHEN 'validated' THEN 2 WHEN 'active' THEN 3 ELSE 4 END, created_at DESC, id");
    const recIds = [...new Set(rows.flatMap((r) => r.record_ids ?? []))];
    const recs = recIds.length ? await ctx.q<any>("SELECT id, context, outcome, confounders, scope, experiment_id, action_plan_id FROM learning_records WHERE id = ANY($1)", [recIds]) : [];
    const names = new Map<string, string>();
    const reviewerIds = [...new Set(rows.map((r) => r.reviewer_id).filter(Boolean))];
    if (reviewerIds.length) for (const u of (await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [reviewerIds])).rows) names.set(u.id, u.name);
    const states = q.state ? q.state.split(",") : null;
    const review = ctx.has("lesson.review");
    const items = rows.filter((r) => !states || states.includes(r.state)).map((r) => ({
      id: r.id,
      statement: r.statement,
      scope: r.scope,
      state: r.state,
      state_label: LESSON_STATE_LABEL[r.state] ?? r.state,
      reviewer_id: r.reviewer_id,
      reviewer_name: r.reviewer_id ? names.get(r.reviewer_id) ?? null : null,
      evidence: r.evidence,
      records: (r.record_ids ?? []).map((id: string) => recs.find((x) => x.id === id)).filter(Boolean),
      created_at: iso(r.created_at),
      updated_at: iso(r.updated_at),
      version: r.version,
      next_states: review ? LESSON_STATES.filter((to) => canPromoteLesson(r.state, to, "human").ok).map((to) => ({ to, label: LESSON_STATE_LABEL[to] })) : []
    }));
    const counts: Record<string, number> = { all: rows.length };
    for (const r of rows) counts[r.state] = (counts[r.state] ?? 0) + 1;
    return sendOk(reply, { items, counts, can_review: review, note_vi: "Bài học chỉ là tri thức của doanh nghiệp này. Đổi chính sách hay quy tắc luôn cần thao tác riêng có duyệt." }, await ctx.meta());
  });

  // Chuyển trạng thái bài học: chỉ người có quyền; agent không tự xác nhận/kích hoạt; không đổi chính sách (T53)
  app.post("/api/v1/lessons/:id/promote", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("lesson.review");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /lessons/${id}/promote`, async () => {
      const b = z.strictObject({ to: z.enum(LESSON_STATES), version: z.number().int().optional(), reason: z.string().trim().max(500).optional(), actor_kind: z.enum(["human", "agent"]).optional() }).parse(req.body ?? {});
      const l = (await ctx.q<any>("SELECT * FROM lessons WHERE id = $1", [id]))[0];
      if (!l) throw new DomainError("NOT_FOUND");
      if (b.version !== undefined && l.version !== b.version) throw new DomainError("CONFLICT");
      const chk = canPromoteLesson(l.state, b.to, b.actor_kind ?? "human");
      if (!chk.ok) {
        if ((b.actor_kind ?? "human") !== "human" && (b.to === "active" || b.to === "validated")) throw new DomainError("TENANT_FORBIDDEN", chk.reason_vi);
        throw new DomainError("VALIDATION_FAILED", `${chk.reason_vi}. Bài học đi theo thứ tự Ứng viên → Đã xem xét → Đã xác nhận → Đang áp dụng.`, { details: { from: l.state, to: b.to } });
      }
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE lessons SET state = $2, reviewer_id = $3, updated_at = $4, version = version + 1 WHERE id = $1 AND state = $5 RETURNING id", [id, b.to, ctx.user.id, now, l.state]);
        if (!u.rows.length) throw new DomainError("CONFLICT");
        await audit(q, ctx, { action: `lesson.${b.to}`, object_type: "lesson", object_id: id, summary: `Bài học "${l.statement}": ${LESSON_STATE_LABEL[l.state]} → ${LESSON_STATE_LABEL[b.to]}${b.reason ? ` (${b.reason})` : ""}. Không thay đổi chính sách tự động.` });
        if (b.to === "validated") await outbox(q, ctx, "lesson.validated", id, { id });
      });
      return { status: 200, body: { data: { id, state: b.to, state_label: LESSON_STATE_LABEL[b.to], policy_changed: false }, meta: await ctx.meta() } };
    }, { required: true });
  });
}
