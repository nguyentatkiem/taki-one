/**
 * S31 Theo dõi thực thi và dừng khẩn cấp (UI_31).
 * - Timeline lệnh, hàng đợi, thống kê theo trạng thái; thành công một phần hiển thị từng thao tác.
 * - Dừng tự động: cờ automation_frozen + generation mới; job tự động cũ không được gửi thêm (gateway kiểm tra generation),
 *   lệnh đã gửi vẫn được đối soát (T45).
 * - Tạm dừng quảng cáo: workflow riêng, phạm vi chọn tường minh, xác nhận bằng chữ, lọc capability trước,
 *   tạo plan qua createActionPlan (actor human), trả kết quả từng target (T46).
 * - Mở lại tự động: cần quyền riêng, kiểm tra lại chính sách và dữ liệu, liệt kê cảnh báo (T47).
 * - Retry an toàn: chỉ xếp đối soát cho thao tác chưa rõ kết quả, không gửi lại lệnh.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ACTION_CAPABILITY, ACTION_KIND_LABEL, CONNECTION_STATE_LABEL, DomainError, OPERATION_STATE_LABEL, type ActionKind, type ConnectionState, type OperationState, type Permission } from "@taki/contracts";
import { newId } from "@taki/domain";
import { createActionPlan, enqueueJob } from "@taki/runtime";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, sendOk } from "../http";
import { idemKey, withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { RULE_MODE_LABEL, dependentSources, loadActivePolicy, loadCapabilities, needsLeadSources, ruleDefinition, toAutonomyPolicy, type RuleRow } from "./automation";

export const PAUSE_CONFIRM_TEXT = "TẠM DỪNG";

const OP_STATES: OperationState[] = ["QUEUED", "SUBMITTED", "RECONCILING", "VERIFIED", "UNKNOWN", "FAILED", "BLOCKED", "PENDING_REVIEW", "MANUAL_REVIEW", "CANCELLED"];
const RECONCILABLE = new Set(["UNKNOWN", "RECONCILING", "MANUAL_REVIEW"]);
const IN_FLIGHT = new Set(["SUBMITTED", "RECONCILING", "UNKNOWN"]);
const QUEUE_STATES = new Set(["QUEUED", "SUBMITTED", "RECONCILING", "UNKNOWN", "PENDING_REVIEW", "MANUAL_REVIEW"]);
export const PLAN_STATE_LABEL: Record<string, string> = {
  queued: "Trong hàng đợi",
  executing: "Đang thực thi",
  verified: "Đã xác minh",
  partial: "Thành công một phần",
  failed: "Thất bại",
  blocked: "Bị chặn",
  reconciling: "Đang đối soát",
  cancelled: "Đã huỷ",
  pending_review: "Chờ nền tảng xét duyệt"
};
const LEVEL_TYPES: Record<string, string[]> = { campaign: ["campaign"], ad_set: ["ad_set", "ad_group", "asset_group"], ad: ["ad"] };

function requireAny(ctx: Ctx, ...perms: Permission[]) {
  if (!perms.some((p) => ctx.has(p))) throw new DomainError("TENANT_FORBIDDEN", "Bạn không có quyền thực hiện thao tác này", { details: { missing_permission: perms.join(" | ") } });
}

function connectionText(state: string, writeEnabled: boolean): string {
  if (state === "healthy" && !writeEnabled) return "Kết nối chỉ đọc";
  return `Kết nối ${(CONNECTION_STATE_LABEL[state as ConnectionState] ?? state).toLowerCase()}`;
}

function canReconcile(ctx: Ctx): boolean {
  return ctx.has("operations.read") && (ctx.has("emergency.freeze") || ctx.has("automation.manage") || ctx.has("recommendation.approve"));
}

async function loadEmergency(ctx: Ctx) {
  const r = (await ctx.q<any>("SELECT automation_frozen, generation, frozen_by, frozen_at, reason, updated_at FROM emergency_state"))[0];
  return r ?? { automation_frozen: false, generation: 1, frozen_by: null, frozen_at: null, reason: null, updated_at: null };
}

function opItem(o: any) {
  return {
    id: o.id,
    plan_id: o.plan_id,
    seq: o.seq,
    target_id: o.target_id,
    target_name: o.target_name ?? null,
    account_id: o.account_id,
    provider: o.provider,
    op_kind: o.op_kind,
    op_kind_label: ACTION_KIND_LABEL[o.op_kind as ActionKind] ?? o.op_kind,
    before: o.before_json,
    desired: o.desired_json,
    state: o.state,
    state_label: OPERATION_STATE_LABEL[o.state as OperationState] ?? o.state,
    error_code: o.error_code,
    error_message: o.error_message,
    provider_receipt: o.provider_receipt,
    attempts: o.attempts,
    reconcile_attempts: o.reconcile_attempts,
    submitted_at: iso(o.submitted_at),
    verified_at: iso(o.verified_at),
    created_at: iso(o.created_at),
    updated_at: iso(o.updated_at),
    can_reconcile: RECONCILABLE.has(o.state)
  };
}

function budgetDelta(ops: any[], onlyVerified: boolean): string | null {
  let any = false;
  let sum = 0n;
  for (const o of ops) {
    if (o.desired_json?.daily_budget_minor === undefined || o.before_json?.daily_budget_minor === undefined) continue;
    if (onlyVerified && o.state !== "VERIFIED") continue;
    any = true;
    sum += BigInt(String(o.desired_json.daily_budget_minor)) - BigInt(String(o.before_json.daily_budget_minor));
  }
  return any ? sum.toString() : null;
}

function planItem(p: any, ops: any[], generation: number, actorNames: Map<string, string>) {
  const counts: Record<string, number> = {};
  for (const o of ops) counts[o.state] = (counts[o.state] ?? 0) + 1;
  const actorLabel = p.actor_kind === "human" ? actorNames.get(p.actor_id) ?? p.actor_id : p.actor_kind === "rule" ? `Quy tắc · ${actorNames.get(p.actor_id) ?? p.actor_id.replace(/^rule:/, "")}` : p.actor_kind === "agent" ? `Agent · ${p.actor_id}` : "Hệ thống";
  return {
    id: p.id,
    kind: p.kind,
    kind_label: ACTION_KIND_LABEL[p.kind as ActionKind] ?? p.kind,
    title: p.title,
    actor_id: p.actor_id,
    actor_kind: p.actor_kind,
    actor_label: actorLabel,
    proposal_id: p.proposal_id,
    state: p.state,
    state_label: PLAN_STATE_LABEL[p.state] ?? p.state,
    saga: p.saga,
    summary: p.summary,
    emergency_generation: p.emergency_generation,
    stale_generation: p.actor_kind !== "human" && p.emergency_generation < generation,
    correlation_id: p.correlation_id,
    created_at: iso(p.created_at),
    updated_at: iso(p.updated_at),
    op_total: ops.length,
    op_verified: counts.VERIFIED ?? 0,
    op_counts: counts,
    budget_delta_verified_minor: budgetDelta(ops, true),
    budget_delta_planned_minor: budgetDelta(ops, false),
    can_reconcile: ops.some((o) => RECONCILABLE.has(o.state)),
    operations: ops.map(opItem)
  };
}

/** Kiểm tra trước khi mở lại tự động: chính sách, capability, nguồn dữ liệu, quy tắc sẽ bị chặn, lệnh tự động cũ. */
async function resumeChecks(ctx: Ctx) {
  const warnings: { key: string; severity: "high" | "medium" | "info"; label: string; detail: string }[] = [];
  const policy = await loadActivePolicy(ctx);
  const caps = await loadCapabilities(ctx);
  if (!policy) warnings.push({ key: "policy:none", severity: "high", label: "Không có chính sách tự động đang áp dụng", detail: "Quy tắc sẽ không được thực thi cho tới khi có chính sách được duyệt." });
  else {
    const p = toAutonomyPolicy(policy);
    for (const a of p.allowed_actions) for (const acc of p.account_scope) {
      const c = caps.get(acc)?.caps[ACTION_CAPABILITY[a]];
      if (c?.state !== "supported") warnings.push({ key: `cap:${acc}:${a}`, severity: "high", label: `Chính sách v${p.version}: ${acc} chưa hỗ trợ ${ACTION_CAPABILITY[a]}`, detail: c?.reason ?? "Chưa có snapshot capability" });
    }
  }
  const now = ctx.now().getTime();
  const sources = await ctx.q<any>("SELECT id, name, status, watermark, quality_policy FROM data_sources ORDER BY id");
  for (const s of sources) {
    const age = s.watermark ? (now - new Date(s.watermark).getTime()) / 3_600_000 : null;
    const max = Number(s.quality_policy?.max_freshness_hours ?? 6);
    if (s.status !== "connected" || age === null || age > max) {
      warnings.push({ key: `source:${s.id}`, severity: s.status === "delayed" || s.status === "error" ? "high" : "medium", label: `Nguồn ${s.name} chưa sẵn sàng`, detail: `Trạng thái ${s.status}, ${age === null ? "chưa đồng bộ" : `cập nhật ${age.toFixed(1)} giờ trước`} (ngưỡng ${max} giờ). Quyết định phụ thuộc nguồn này sẽ bị chặn ở data gate.` });
    }
  }
  const rules = await ctx.q<RuleRow>("SELECT * FROM automation_rules WHERE mode IN ('canary','active') ORDER BY name");
  for (const r of rules) {
    const ents = await ctx.q<{ id: string; name: string; connection_id: string }>("SELECT e.id, e.name, a.connection_id FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = ANY($1)", [r.targets]);
    const stale = new Set<string>();
    for (const e of ents) for (const s of await dependentSources(ctx, e.connection_id, needsLeadSources(ruleDefinition(r)))) if (s.stale) stale.add(s.name);
    if (stale.size) warnings.push({ key: `rule:${r.id}`, severity: "medium", label: `Quy tắc "${r.name}" (${RULE_MODE_LABEL[r.mode]}) sẽ bị chặn ở data gate`, detail: `Nguồn chưa đạt: ${[...stale].join(", ")}` });
  }
  const em = await loadEmergency(ctx);
  const old = (await ctx.q<{ n: number }>(
    "SELECT count(*)::int AS n FROM action_operations o JOIN action_plans p ON p.id = o.plan_id AND p.tenant_id = o.tenant_id WHERE o.state = 'QUEUED' AND p.actor_kind <> 'human' AND p.emergency_generation < $1",
    [em.generation]
  ))[0]?.n ?? 0;
  const info = old ? [{ key: "old_generation", severity: "info" as const, label: `${old} lệnh tự động thuộc generation cũ sẽ không được gửi`, detail: "Các lệnh này được tạo trước khi dừng khẩn cấp; cần chạy lại quy tắc để có quyết định mới với dữ liệu hiện tại." }] : [];
  const p1 = await ctx.q<{ id: string; title: string }>("SELECT id, title FROM quality_findings WHERE severity = 'P1' AND state <> 'resolved'");
  for (const f of p1) warnings.push({ key: `finding:${f.id}`, severity: "high", label: "Cảnh báo chất lượng dữ liệu P1 chưa xử lý", detail: f.title });
  return { ok: warnings.length === 0, warnings, info, policy: policy ? { id: policy.id, policy_version: policy.policy_version, autonomy: policy.autonomy } : null, active_rules: rules.map((r) => ({ id: r.id, name: r.name, mode: r.mode })) };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/operations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const q = z.object({ state: z.string().optional(), plan: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const scope = await ctx.scopedAccountIds();
    const em = await loadEmergency(ctx);
    const allOps = await ctx.q<any>(
      `SELECT o.*, e.name AS target_name FROM action_operations o LEFT JOIN ad_entities e ON e.id = o.target_id AND e.tenant_id = o.tenant_id
       WHERE ($1::text[] IS NULL OR o.account_id = ANY($1)) ORDER BY o.plan_id, o.seq`,
      [scope]
    );
    const opsByPlan = new Map<string, any[]>();
    for (const o of allOps) {
      if (!opsByPlan.has(o.plan_id)) opsByPlan.set(o.plan_id, []);
      opsByPlan.get(o.plan_id)!.push(o);
    }
    const plansAll = (await ctx.q<any>("SELECT * FROM action_plans ORDER BY created_at DESC, id")).filter((p) => opsByPlan.has(p.id));
    const actorIds = plansAll.filter((p) => p.actor_kind === "human").map((p) => p.actor_id);
    const users = actorIds.length ? (await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [[...new Set(actorIds)]])).rows : [];
    const ruleNames = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM automation_rules");
    const names = new Map<string, string>([...users.map((u) => [u.id, u.name] as [string, string]), ...ruleNames.map((r) => [`rule:${r.id}`, r.name] as [string, string])]);
    const states = q.state ? q.state.split(",") : null;
    const plans = states ? plansAll.filter((p) => states.includes(p.state)) : plansAll;
    const limit = q.limit ?? 50;
    const items = plans.slice(0, limit).map((p) => planItem(p, opsByPlan.get(p.id) ?? [], em.generation, names));

    // Thống kê
    const plansByState: Record<string, number> = {};
    for (const p of plansAll) plansByState[p.state] = (plansByState[p.state] ?? 0) + 1;
    const opsByState = Object.fromEntries(OP_STATES.map((s) => [s, 0])) as Record<string, number>;
    for (const o of allOps) opsByState[o.state] = (opsByState[o.state] ?? 0) + 1;
    const pick = (...ks: string[]) => ks.reduce((a, k) => a + (plansByState[k] ?? 0), 0);
    const total = plansAll.length;
    const kpis = {
      total_plans: total,
      total_operations: allOps.length,
      verified: pick("verified"),
      partial: pick("partial"),
      in_queue: pick("queued", "executing", "reconciling", "pending_review"),
      attention: pick("failed", "blocked") + allOps.filter((o) => o.state === "MANUAL_REVIEW").length,
      verified_ratio: total ? pick("verified") / total : null,
      partial_ratio: total ? pick("partial") / total : null,
      attention_ratio: total ? pick("failed", "blocked") / total : null
    };
    const planById = new Map(plansAll.map((p) => [p.id, p]));
    const queue = allOps.filter((o) => QUEUE_STATES.has(o.state)).sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()).map((o) => {
      const p = planById.get(o.plan_id);
      return { ...opItem(o), plan_title: p?.title ?? null, actor_kind: p?.actor_kind ?? null, stale_generation: p ? p.actor_kind !== "human" && p.emergency_generation < em.generation : false };
    });
    const results = plansAll.filter((p) => ["verified", "partial", "failed", "blocked", "pending_review"].includes(p.state)).slice(0, 20).map((p) => planItem(p, opsByPlan.get(p.id) ?? [], em.generation, names));

    // Kế hoạch đang chọn: từng thao tác + dòng thời gian audit theo correlation id
    const selectedId = q.plan ?? items[0]?.id ?? null;
    let selected = null;
    if (selectedId) {
      const p = planById.get(selectedId);
      if (!p && q.plan) throw new DomainError("NOT_FOUND", "Không tìm thấy lệnh trong phạm vi của bạn");
      if (p) {
        const trail = await ctx.q<any>("SELECT action, summary, actor_name, object_id, occurred_at FROM audit_events WHERE correlation_id = $1 ORDER BY occurred_at, id", [p.correlation_id]);
        selected = { ...planItem(p, opsByPlan.get(p.id) ?? [], em.generation, names), timeline: trail.map((t) => ({ ...t, occurred_at: iso(t.occurred_at) })) };
      }
    }
    const frozenBy = em.frozen_by ? (await ctx.db.system.query<{ name: string }>("SELECT name FROM users WHERE id = $1", [em.frozen_by])).rows[0]?.name ?? em.frozen_by : null;
    const automationQueued = allOps.filter((o) => o.state === "QUEUED" && planById.get(o.plan_id)?.actor_kind !== "human");
    return sendOk(reply, {
      kpis,
      plans_by_state: plansByState,
      ops_by_state: opsByState,
      op_state_labels: OPERATION_STATE_LABEL,
      plan_state_labels: PLAN_STATE_LABEL,
      items,
      queue,
      results,
      selected,
      emergency: {
        automation_frozen: em.automation_frozen,
        generation: em.generation,
        frozen_by: em.frozen_by,
        frozen_by_name: frozenBy,
        frozen_at: iso(em.frozen_at),
        reason: em.reason,
        pending_automation_ops: automationQueued.length,
        stale_generation_ops: automationQueued.filter((o) => (planById.get(o.plan_id)?.emergency_generation ?? 0) < em.generation).length,
        in_flight_ops: allOps.filter((o) => IN_FLIGHT.has(o.state)).length
      },
      permissions: { can_freeze: ctx.has("emergency.freeze"), can_resume: ctx.has("emergency.resume"), can_pause_ads: ctx.has("emergency.pause_ads"), can_reconcile: canReconcile(ctx) },
      pause_confirm_text: PAUSE_CONFIRM_TEXT
    }, await ctx.meta());
  });

  app.get("/api/v1/emergency-stops", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const em = await loadEmergency(ctx);
    const history = await ctx.q<any>("SELECT id, action, summary, actor_name, occurred_at FROM audit_events WHERE action LIKE 'emergency.%' ORDER BY occurred_at DESC, id DESC LIMIT 20");
    const frozenBy = em.frozen_by ? (await ctx.db.system.query<{ name: string }>("SELECT name FROM users WHERE id = $1", [em.frozen_by])).rows[0]?.name ?? em.frozen_by : null;
    const checks = await resumeChecks(ctx);
    return sendOk(reply, {
      automation_frozen: em.automation_frozen,
      generation: em.generation,
      frozen_by: em.frozen_by,
      frozen_by_name: frozenBy,
      frozen_at: iso(em.frozen_at),
      reason: em.reason,
      updated_at: iso(em.updated_at),
      history: history.map((h) => ({ ...h, occurred_at: iso(h.occurred_at) })),
      resume_checks: checks,
      permissions: { can_freeze: ctx.has("emergency.freeze"), can_resume: ctx.has("emergency.resume"), can_pause_ads: ctx.has("emergency.pause_ads") },
      pause_confirm_text: PAUSE_CONFIRM_TEXT
    }, await ctx.meta());
  });

  // Danh sách đối tượng có thể tạm dừng theo cấp; đối tượng không đủ capability ghi rõ lý do (không chọn tất cả mặc định)
  app.get("/api/v1/emergency-stops/pause-targets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const q = z.object({ level: z.enum(["campaign", "ad_set", "ad"]).optional(), provider: z.enum(["meta", "tiktok", "google"]).optional(), search: z.string().max(80).optional() }).parse(req.query ?? {});
    const level = q.level ?? "campaign";
    const scope = await ctx.scopedAccountIds();
    const caps = await loadCapabilities(ctx);
    const rows = await ctx.q<any>(
      `SELECT e.id, e.name, e.entity_type, e.delivery_status, e.experiment_lock_id, e.parent_id, p.name AS parent_name, a.id AS account_id, a.name AS account_name, a.provider, a.write_enabled, a.connection_state
       FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id LEFT JOIN ad_entities p ON p.id = e.parent_id AND p.tenant_id = e.tenant_id
       WHERE e.entity_type = ANY($1) AND ($2::text[] IS NULL OR e.account_id = ANY($2)) AND ($3::text IS NULL OR a.provider = $3) AND ($4::text IS NULL OR e.name ILIKE '%' || $4 || '%')
       ORDER BY a.provider, a.name, e.name LIMIT 300`,
      [LEVEL_TYPES[level], scope, q.provider ?? null, q.search?.trim() || null]
    );
    const items = rows.map((r) => {
      const cap = caps.get(r.account_id)?.caps.pause_entity ?? { state: "unknown", reason: "Chưa có snapshot capability" };
      let reason: string | null = null;
      if (r.delivery_status === "paused") reason = "Đã ở trạng thái tạm dừng";
      else if (!r.write_enabled || r.connection_state !== "healthy") reason = `${connectionText(r.connection_state, r.write_enabled)}: không gửi được lệnh`;
      else if (cap.state !== "supported") reason = `Chưa hỗ trợ tạm dừng (${cap.state}): ${cap.reason}`;
      return { ...r, eligible: reason === null, reason, capability: cap };
    });
    return sendOk(reply, { level, items, eligible: items.filter((i) => i.eligible).length, confirm_text: PAUSE_CONFIRM_TEXT }, await ctx.meta());
  });

  app.post("/api/v1/emergency-stops/freeze", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("emergency.freeze");
    return withIdempotency(req, reply, "POST /emergency-stops/freeze", async () => {
      const b = z.strictObject({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        let st = (await q.query<any>("SELECT automation_frozen, generation FROM emergency_state WHERE tenant_id = $1 FOR UPDATE", [ctx.tenant.id])).rows[0];
        if (!st) {
          await q.query("INSERT INTO emergency_state (tenant_id, automation_frozen, generation, updated_at) VALUES ($1,false,1,$2)", [ctx.tenant.id, now]);
          st = { automation_frozen: false, generation: 1 };
        }
        if (st.automation_frozen) return { already_frozen: true, generation: st.generation };
        const gen = Number(st.generation) + 1;
        await q.query("UPDATE emergency_state SET automation_frozen = true, generation = $2, frozen_by = $3, frozen_at = $4, reason = $5, updated_at = $4 WHERE tenant_id = $1", [ctx.tenant.id, gen, ctx.user.id, now, b.reason]);
        const pending = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM action_operations o JOIN action_plans p ON p.id = o.plan_id AND p.tenant_id = o.tenant_id WHERE o.state = 'QUEUED' AND p.actor_kind <> 'human'")).rows[0]?.n ?? 0;
        const tracking = (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM action_operations WHERE state IN ('SUBMITTED','RECONCILING','UNKNOWN')")).rows[0]?.n ?? 0;
        await audit(q, ctx, { action: "emergency.freeze_enabled", object_type: "emergency_state", object_id: ctx.tenant.id, summary: `Dừng tự động khẩn cấp (generation ${gen}): ${b.reason}. ${pending} lệnh tự động đang chờ sẽ không được gửi; ${tracking} lệnh đã gửi vẫn được theo dõi.` });
        await outbox(q, ctx, "emergency.freeze_enabled", ctx.tenant.id, { generation: gen, reason: b.reason, frozen_by: ctx.user.id });
        return { already_frozen: false, generation: gen, blocked_pending: pending, still_tracking: tracking };
      });
      return { status: 200, body: { data: { automation_frozen: true, ...out, note_vi: "Lệnh tự động mới bị từ chối; lệnh tự động đã xếp hàng không được gửi. Lệnh đã gửi tiếp tục được đối soát. Tạm dừng quảng cáo là thao tác riêng." }, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/emergency-stops/resume", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("emergency.resume");
    return withIdempotency(req, reply, "POST /emergency-stops/resume", async () => {
      const b = z.strictObject({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), acknowledge_warnings: z.boolean().optional() }).parse(req.body ?? {});
      const em = await loadEmergency(ctx);
      if (!em.automation_frozen) throw new DomainError("CONFLICT", "Tự động hoá không ở trạng thái dừng khẩn cấp");
      const checks = await resumeChecks(ctx);
      if (checks.warnings.length && !b.acknowledge_warnings) {
        throw new DomainError("DATA_NOT_READY", `Còn ${checks.warnings.length} cảnh báo cần xem trước khi mở lại tự động`, { details: { warnings: checks.warnings, info: checks.info, policy: checks.policy } });
      }
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const u = await q.query("UPDATE emergency_state SET automation_frozen = false, frozen_by = NULL, frozen_at = NULL, reason = NULL, updated_at = $2 WHERE tenant_id = $1 AND automation_frozen = true RETURNING generation", [ctx.tenant.id, now]);
        if (!u.rows.length) throw new DomainError("CONFLICT", "Trạng thái dừng khẩn cấp vừa thay đổi, vui lòng tải lại");
        await audit(q, ctx, { action: "emergency.resumed", object_type: "emergency_state", object_id: ctx.tenant.id, summary: `Mở lại tự động (giữ generation ${em.generation}): ${b.reason}. Đã kiểm tra lại chính sách và dữ liệu: ${checks.warnings.length} cảnh báo đã được xác nhận.` });
        await outbox(q, ctx, "emergency.resumed", ctx.tenant.id, { generation: em.generation, warnings: checks.warnings.length });
      });
      return { status: 200, body: { data: { automation_frozen: false, generation: em.generation, warnings: checks.warnings, info: checks.info, policy: checks.policy, note_vi: "Lệnh tự động cũ (generation trước) vẫn không được gửi; quy tắc phải chạy lại để có quyết định mới." }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Tạm dừng quảng cáo: workflow riêng, phạm vi tường minh, xác nhận bằng chữ; trả từng target (T46)
  app.post("/api/v1/emergency-stops/pause-ads", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("emergency.pause_ads");
    return withIdempotency(req, reply, "POST /emergency-stops/pause-ads", async () => {
      const b = z.strictObject({
        target_ids: z.array(z.string().min(1)).min(1, "Chọn tường minh ít nhất một đối tượng (không có lựa chọn mặc định tất cả)").max(200, "Tối đa 200 đối tượng mỗi lệnh"),
        reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500),
        confirm_text: z.string().max(40)
      }).parse(req.body ?? {});
      if (b.confirm_text.trim() !== PAUSE_CONFIRM_TEXT) throw new DomainError("VALIDATION_FAILED", `Gõ đúng "${PAUSE_CONFIRM_TEXT}" để xác nhận`, { fieldErrors: { confirm_text: `Gõ "${PAUSE_CONFIRM_TEXT}"` } });
      const ids = [...new Set(b.target_ids)];
      const scope = await ctx.scopedAccountIds();
      const caps = await loadCapabilities(ctx);
      const rows = await ctx.q<any>(
        `SELECT e.id, e.name, e.entity_type, e.delivery_status, e.config_version, e.account_id, a.write_enabled, a.connection_state, a.provider FROM ad_entities e
         JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = ANY($1)`,
        [ids]
      );
      const byId = new Map(rows.map((r) => [r.id, r]));
      const results: { target_id: string; name: string | null; status: "queued" | "not_paused"; reason: string | null; operation_id: string | null; experiment_id?: string | null }[] = [];
      const eligible: any[] = [];
      for (const id of ids) {
        const r = byId.get(id);
        if (!r || (scope && !scope.includes(r.account_id))) {
          results.push({ target_id: id, name: null, status: "not_paused", reason: "Không tìm thấy trong phạm vi của bạn", operation_id: null });
          continue;
        }
        const cap = caps.get(r.account_id)?.caps.pause_entity ?? { state: "unknown", reason: "Chưa có snapshot capability" };
        let reason: string | null = null;
        if (r.delivery_status === "paused") reason = "Đã ở trạng thái tạm dừng";
        else if (!r.write_enabled || r.connection_state !== "healthy") reason = `${connectionText(r.connection_state, r.write_enabled)}: chưa gửi được lệnh tạm dừng`;
        else if (cap.state !== "supported") reason = `Chưa hỗ trợ tạm dừng (${cap.state}): ${cap.reason}`;
        if (reason) results.push({ target_id: id, name: r.name, status: "not_paused", reason, operation_id: null });
        else eligible.push(r);
      }
      if (!eligible.length) throw new DomainError("CAPABILITY_UNAVAILABLE", "Không đối tượng nào đủ điều kiện tạm dừng", { details: { results } });
      // Đối tượng trong thử nghiệm (chính nó hoặc cấp cha): override khẩn cấp có lý do, thử nghiệm bị đánh dấu can thiệp
      const locks = await ctx.q<{ start_id: string; experiment_lock_id: string }>(
        `WITH RECURSIVE up AS (SELECT id AS start_id, id, parent_id, experiment_lock_id, 0 AS depth FROM ad_entities WHERE id = ANY($1)
           UNION ALL SELECT up.start_id, e.id, e.parent_id, e.experiment_lock_id, up.depth + 1 FROM ad_entities e JOIN up ON e.id = up.parent_id WHERE up.depth < 4)
         SELECT DISTINCT start_id, experiment_lock_id FROM up WHERE experiment_lock_id IS NOT NULL`,
        [eligible.map((e) => e.id)]
      );
      const lockByTarget = new Map(locks.map((l) => [l.start_id, l.experiment_lock_id]));
      const expIds = [...new Set(locks.map((l) => l.experiment_lock_id))];
      const key = idemKey(req) ?? newId("pause");
      const now = ctx.nowIso();
      const corr = `corr_pause_${key.replace(/[^\w-]/g, "_")}`.slice(0, 120);
      const plan = await ctx.tx(async (q) => {
        const p = await createActionPlan(q, {
          tenant_id: ctx.tenant.id,
          actor_id: ctx.user.id,
          actor_name: ctx.user.name,
          actor_kind: "human",
          kind: "PAUSE_ENTITY",
          title: `Tạm dừng khẩn cấp ${eligible.length} đối tượng`,
          idempotency_key: `emergency_pause:${key}`,
          correlation_id: corr,
          request_id: ctx.requestId,
          operations: eligible.map((e) => ({ target_id: e.id, op_kind: "PAUSE_ENTITY" as ActionKind, before: { status: e.delivery_status }, desired: { status: "paused" }, expected_config_version: e.config_version })),
          now,
          emergency_override_reason: expIds.length ? `Dừng khẩn cấp: ${b.reason}` : null
        });
        await q.query("UPDATE action_plans SET summary = summary || $2::jsonb WHERE id = $1", [p.plan_id, JSON.stringify({ emergency_pause: true, reason: b.reason, requested: ids.length, not_paused: results.length })]);
        for (const expId of expIds) {
          const u = await q.query<{ id: string; name: string }>(
            "UPDATE experiments SET state = 'contaminated', result = result || $2::jsonb, ended_at = $3, updated_at = $3, version = version + 1 WHERE id = $1 AND state = 'running' RETURNING id, name",
            [expId, JSON.stringify({ contamination: { reason: `Tạm dừng quảng cáo khẩn cấp: ${b.reason}`, by: ctx.user.id, by_name: ctx.user.name, at: now, action_plan_id: p.plan_id } }), now]
          );
          await q.query("UPDATE ad_entities SET experiment_lock_id = NULL, updated_at = $2 WHERE experiment_lock_id = $1", [expId, now]);
          if (u.rows.length) await audit(q, ctx, { action: "experiment.contaminated", object_type: "experiment", object_id: expId, summary: `Thử nghiệm "${u.rows[0].name}" bị can thiệp bởi tạm dừng khẩn cấp (${p.plan_id}); không dùng làm bằng chứng`, correlation_id: corr });
        }
        await audit(q, ctx, { action: "emergency.pause_ads", object_type: "action_plan", object_id: p.plan_id, summary: `Yêu cầu tạm dừng quảng cáo: ${eligible.length} đối tượng vào hàng đợi, ${results.length} chưa tạm dừng được. Lý do: ${b.reason}`, correlation_id: corr });
        await outbox(q, ctx, "emergency.pause_ads_requested", p.plan_id, { plan_id: p.plan_id, targets: eligible.length }, corr);
        return p;
      });
      const opByTarget = new Map(plan.operations.map((o) => [o.target_id, o.id]));
      for (const e of eligible) results.push({ target_id: e.id, name: e.name, status: "queued", reason: lockByTarget.has(e.id) ? `Override khẩn cấp: thử nghiệm ${lockByTarget.get(e.id)} bị đánh dấu can thiệp` : null, operation_id: opByTarget.get(e.id) ?? null, experiment_id: lockByTarget.get(e.id) ?? null });
      const order = new Map(ids.map((id, i) => [id, i]));
      results.sort((a, b2) => (order.get(a.target_id) ?? 0) - (order.get(b2.target_id) ?? 0));
      return {
        status: 202,
        body: {
          data: { plan_id: plan.plan_id, state: "QUEUED", queued: eligible.length, not_paused: results.filter((r) => r.status === "not_paused").length, results, contaminated_experiments: expIds, note_vi: "Lệnh tạm dừng đã vào hàng đợi, chưa phải đã tạm dừng. Theo dõi từng thao tác tới khi xác minh; chi phí vẫn có thể phát sinh trong lúc chờ nền tảng xác nhận." },
          meta: await ctx.meta()
        }
      };
    }, { required: true });
  });

  // Retry an toàn: chỉ xếp đối soát (đọc lại trạng thái nền tảng), không gửi lại lệnh
  app.post("/api/v1/operations/:id/reconcile", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    requireAny(ctx, "emergency.freeze", "automation.manage", "recommendation.approve");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /operations/${id}/reconcile`, async () => {
      const scope = await ctx.scopedAccountIds();
      let ops = await ctx.q<any>("SELECT o.*, p.correlation_id FROM action_operations o JOIN action_plans p ON p.id = o.plan_id AND p.tenant_id = o.tenant_id WHERE o.id = $1", [id]);
      if (!ops.length) ops = await ctx.q<any>("SELECT o.*, p.correlation_id FROM action_operations o JOIN action_plans p ON p.id = o.plan_id AND p.tenant_id = o.tenant_id WHERE o.plan_id = $1 ORDER BY o.seq", [id]);
      ops = ops.filter((o) => !scope || scope.includes(o.account_id));
      if (!ops.length) throw new DomainError("NOT_FOUND");
      const eligible = ops.filter((o) => RECONCILABLE.has(o.state));
      if (!eligible.length) throw new DomainError("CONFLICT", `Chỉ đối soát thao tác chưa rõ kết quả, đang đối soát hoặc cần kiểm tra thủ công. Trạng thái hiện tại: ${[...new Set(ops.map((o) => OPERATION_STATE_LABEL[o.state as OperationState] ?? o.state))].join(", ")}`);
      const key = idemKey(req) ?? newId("rcn");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        for (const o of eligible) {
          if (o.state === "MANUAL_REVIEW") await q.query("UPDATE action_operations SET state = 'RECONCILING', reconcile_attempts = 0, error_message = $2, updated_at = $3 WHERE id = $1 AND state = 'MANUAL_REVIEW'", [o.id, `Đối soát lại theo yêu cầu của ${ctx.user.name}`, now]);
          await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: "actions", kind: "reconcile_operation", payload: { operation_id: o.id }, idempotency_key: `reconcile:${o.id}:manual:${key}`, correlation_id: o.correlation_id, run_after: now });
          await audit(q, ctx, { action: "action.reconcile_requested", object_type: "action_operation", object_id: o.id, summary: `Yêu cầu đối soát lại (không gửi lại lệnh): trạng thái ${OPERATION_STATE_LABEL[o.state as OperationState] ?? o.state}`, correlation_id: o.correlation_id });
        }
      });
      return { status: 202, body: { data: { enqueued: eligible.map((o) => o.id), skipped: ops.filter((o) => !RECONCILABLE.has(o.state)).map((o) => ({ id: o.id, state: o.state })), resend: false, note_vi: "Chỉ đọc lại trạng thái trên nền tảng để xác minh, không gửi lại lệnh." }, meta: await ctx.meta() } };
    }, { required: true });
  });
}
