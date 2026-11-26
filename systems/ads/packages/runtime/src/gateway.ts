/**
 * Action gateway: cổng duy nhất cho mọi lệnh tiền hoặc trạng thái (đặc tả mục 13).
 * Tạo plan: idempotency + kiểm tra sớm. Thực thi: kiểm tra lại ngay trước khi gửi
 * (freeze generation, capability, precondition, approval hash, dữ liệu, thử nghiệm, chính sách, ngân sách),
 * không giữ transaction trong lúc gọi mạng, timeout → UNKNOWN → đối soát, không gửi lại mù.
 */
import type { Queryable } from "@taki/db";
import { DomainError, type ActionKind, type CapabilityKey, ACTION_CAPABILITY } from "@taki/contracts";
import {
  backoffSeconds, checkApprovalForExecution, decideReservation, evaluatePolicy, incrementalObligation, localDate, localHour, newId,
  stateAfterExecute, stateAfterReconcile, type AutonomyPolicy
} from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { selectAdapter } from "@taki/connectors";
import type { Platform, OperationState } from "@taki/contracts";
import { addSeconds, claimJobs, dbPlatformStore, enqueueJob, finishJob, writeAudit, writeOutbox, type RuntimeDeps } from "./common";

export interface PlanOperationInput {
  target_id: string;
  op_kind: ActionKind;
  before: Record<string, unknown>;
  desired: Record<string, unknown>;
  expected_config_version: number | null;
}

export interface CreatePlanInput {
  tenant_id: string;
  actor_id: string;
  actor_name?: string;
  actor_kind: "human" | "agent" | "rule" | "system";
  kind: ActionKind;
  title: string;
  proposal_id?: string | null;
  approval_id?: string | null;
  idempotency_key: string;
  correlation_id: string;
  request_id?: string;
  saga?: boolean;
  operations: PlanOperationInput[];
  now: string;
  emergency_override_reason?: string | null;
}

export interface CreatePlanResult {
  plan_id: string;
  state: string;
  replayed: boolean;
  operations: { id: string; target_id: string; state: string }[];
}

async function loadEmergency(q: Queryable, tenantId: string) {
  const r = await q.query<{ automation_frozen: boolean; generation: number }>("SELECT automation_frozen, generation FROM emergency_state WHERE tenant_id = $1", [tenantId]);
  return r.rows[0] ?? { automation_frozen: false, generation: 1 };
}

async function loadCapability(q: Queryable, accountId: string, cap: CapabilityKey, nowIso: string): Promise<{ state: string; reason: string }> {
  const r = await q.query<{ capabilities: Record<string, { state: string; reason: string }>; expires_at: string | Date }>(
    "SELECT capabilities, expires_at FROM capability_snapshots WHERE account_id = $1 ORDER BY checked_at DESC LIMIT 1",
    [accountId]
  );
  const s = r.rows[0];
  if (!s) return { state: "unknown", reason: "Chưa có capability snapshot" };
  if (new Date(s.expires_at).getTime() <= new Date(nowIso).getTime()) return { state: "unknown", reason: "Capability snapshot đã hết hạn, cần kiểm tra lại quyền" };
  return s.capabilities[cap] ?? { state: "unknown", reason: "Không có thông tin capability" };
}

/** Tạo ActionPlan qua gateway. Gọi trong tenantTx của request. */
export async function createActionPlan(q: Queryable, input: CreatePlanInput): Promise<CreatePlanResult> {
  const requestHash = hashPayload({ kind: input.kind, proposal_id: input.proposal_id ?? null, approval_id: input.approval_id ?? null, operations: input.operations });
  const existing = await q.query<{ id: string; request_hash: string; state: string }>("SELECT id, request_hash, state FROM action_plans WHERE idempotency_key = $1", [input.idempotency_key]);
  if (existing.rows[0]) {
    if (existing.rows[0].request_hash !== requestHash) throw new DomainError("IDEMPOTENCY_CONFLICT");
    const ops = await q.query<{ id: string; target_id: string; state: string }>("SELECT id, target_id, state FROM action_operations WHERE plan_id = $1 ORDER BY seq", [existing.rows[0].id]);
    return { plan_id: existing.rows[0].id, state: existing.rows[0].state, replayed: true, operations: ops.rows };
  }
  if (!input.operations.length) throw new DomainError("VALIDATION_FAILED", "Kế hoạch cần ít nhất một thao tác với đối tượng rõ ràng");
  const em = await loadEmergency(q, input.tenant_id);
  if (em.automation_frozen && input.actor_kind !== "human") throw new DomainError("EMERGENCY_FREEZE");

  // Kiểm tra sớm từng target: thuộc tenant (RLS), capability, quyền ghi tài khoản
  const resolved: { op: PlanOperationInput; account_id: string; provider: string }[] = [];
  for (const op of input.operations) {
    const e = await q.query<{ id: string; account_id: string; provider: string; connection_state: string; write_enabled: boolean; experiment_lock_id: string | null }>(
      "SELECT e.id, e.account_id, a.provider, a.connection_state, a.write_enabled, e.experiment_lock_id FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = $1",
      [op.target_id]
    );
    const ent = e.rows[0];
    if (!ent) throw new DomainError("NOT_FOUND", `Không tìm thấy đối tượng ${op.target_id} trong doanh nghiệp`);
    const cap = await loadCapability(q, ent.account_id, ACTION_CAPABILITY[op.op_kind], input.now);
    if (!ent.write_enabled || cap.state !== "supported") {
      throw new DomainError("CAPABILITY_UNAVAILABLE", `Tài khoản chưa hỗ trợ ${ACTION_CAPABILITY[op.op_kind]}: ${cap.state !== "supported" ? cap.reason : "kết nối chỉ đọc"}`, { details: { target_id: op.target_id, capability: ACTION_CAPABILITY[op.op_kind], state: cap.state } });
    }
    if (ent.experiment_lock_id && !input.emergency_override_reason) {
      throw new DomainError("EXPERIMENT_LOCKED", `Đối tượng đang trong thử nghiệm ${ent.experiment_lock_id}. Override khẩn cấp cần lý do.`, { details: { experiment_id: ent.experiment_lock_id } });
    }
    resolved.push({ op, account_id: ent.account_id, provider: ent.provider });
  }

  const planId = newId("ap");
  await q.query(
    `INSERT INTO action_plans (id, tenant_id, proposal_id, kind, title, actor_id, actor_kind, policy_id, policy_version, idempotency_key, request_hash, approval_id, emergency_generation, saga, state, summary, correlation_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,(SELECT id FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1),(SELECT policy_version FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1),$8,$9,$10,$11,$12,'queued',$13,$14,$15,$15)`,
    [planId, input.tenant_id, input.proposal_id ?? null, input.kind, input.title, input.actor_id, input.actor_kind, input.idempotency_key, requestHash, input.approval_id ?? null, em.generation, input.saga ?? false, JSON.stringify(input.emergency_override_reason ? { emergency_override_reason: input.emergency_override_reason } : {}), input.correlation_id, input.now]
  );
  const ops: CreatePlanResult["operations"] = [];
  let seq = 0;
  for (const r of resolved) {
    seq++;
    const opId = newId("op");
    await q.query(
      `INSERT INTO action_operations (id, tenant_id, plan_id, seq, target_id, account_id, provider, op_kind, before_json, desired_json, expected_config_version, request_hash, state, next_attempt_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'QUEUED',$13,$13,$13)`,
      [opId, input.tenant_id, planId, seq, r.op.target_id, r.account_id, r.provider, r.op.op_kind, JSON.stringify(r.op.before), JSON.stringify(r.op.desired), r.op.expected_config_version, hashPayload(r.op), input.now]
    );
    ops.push({ id: opId, target_id: r.op.target_id, state: "QUEUED" });
  }
  await enqueueJob(q, { tenant_id: input.tenant_id, queue: "actions", kind: "execute_plan", payload: { plan_id: planId }, idempotency_key: `execute_plan:${planId}`, correlation_id: input.correlation_id, run_after: input.now });
  await writeOutbox(q, { tenant_id: input.tenant_id, topic: "action.queued", aggregate_id: planId, payload: { plan_id: planId, operations: ops.length }, correlation_id: input.correlation_id, at: input.now });
  await writeAudit(q, { tenant_id: input.tenant_id, actor: input.actor_id, actor_name: input.actor_name, action: "action.queued", object_type: "action_plan", object_id: planId, summary: `Xếp hàng: ${input.title} (${ops.length} thao tác)`, correlation_id: input.correlation_id, request_id: input.request_id, at: input.now });
  return { plan_id: planId, state: "queued", replayed: false, operations: ops };
}

interface OpRow {
  id: string;
  tenant_id: string;
  plan_id: string;
  seq: number;
  target_id: string;
  account_id: string;
  provider: Platform;
  op_kind: ActionKind;
  before_json: Record<string, unknown>;
  desired_json: Record<string, unknown>;
  expected_config_version: number | null;
  state: OperationState;
  attempts: number;
  reconcile_attempts: number;
  fencing_token: number;
}

interface PlanRow {
  id: string;
  tenant_id: string;
  proposal_id: string | null;
  kind: string;
  title: string;
  actor_id: string;
  actor_kind: "human" | "agent" | "rule" | "system";
  approval_id: string | null;
  emergency_generation: number;
  saga: boolean;
  correlation_id: string;
  summary: Record<string, unknown>;
}

async function setOpState(q: Queryable, opId: string, state: OperationState, extra: Record<string, unknown>, now: string) {
  const sets = ["state = $2", "updated_at = $3"];
  const params: unknown[] = [opId, state, now];
  for (const [k, v] of Object.entries(extra)) {
    params.push(v);
    sets.push(`${k} = $${params.length}`);
  }
  await q.query(`UPDATE action_operations SET ${sets.join(", ")} WHERE id = $1`, params);
}

/**
 * Cổng dữ liệu: nguồn phụ thuộc phải ở trạng thái kết nối và watermark trong ngưỡng freshness của chính nguồn đó.
 * sourceIds = null thì lấy các nguồn gắn với kết nối của tài khoản (kèm nguồn CRM).
 */
async function dataGate(q: Queryable, sourceIds: string[] | null, accountId: string | null, now: Date): Promise<{ code: string; message: string } | null> {
  const rows = sourceIds
    ? (await q.query<{ name: string; status: string; watermark: string | Date | null; quality_policy: Record<string, any> }>("SELECT name, status, watermark, quality_policy FROM data_sources WHERE id = ANY($1)", [sourceIds])).rows
    : (await q.query<{ name: string; status: string; watermark: string | Date | null; quality_policy: Record<string, any> }>(
        "SELECT s.name, s.status, s.watermark, s.quality_policy FROM data_sources s WHERE s.connection_id = (SELECT connection_id FROM ad_accounts WHERE id = $1) OR s.connector_type = 'crm'",
        [accountId]
      )).rows;
  const bad: string[] = [];
  for (const s of rows) {
    const max = Number(s.quality_policy?.max_freshness_hours ?? 6);
    const age = s.watermark ? (now.getTime() - new Date(s.watermark).getTime()) / 3_600_000 : null;
    if (["delayed", "error", "disconnected", "needs_mapping"].includes(s.status)) bad.push(`${s.name} (${s.status})`);
    else if (age === null || age > max) bad.push(`${s.name} (cũ ${age === null ? "chưa đồng bộ" : `${age.toFixed(1)} giờ`}, ngưỡng ${max} giờ)`);
  }
  return bad.length ? { code: "DATA_NOT_READY", message: `Nguồn dữ liệu chưa sẵn sàng: ${bad.join(", ")}` } : null;
}

/** Kiểm tra lại ngay trước khi gửi. Trả null nếu được phép, hoặc lý do chặn. */
async function revalidate(q: Queryable, plan: PlanRow, op: OpRow, deps: RuntimeDeps): Promise<{ code: string; message: string } | null> {
  const now = deps.clock.nowIso();
  const em = await loadEmergency(q, plan.tenant_id);
  if (plan.actor_kind !== "human" && (em.automation_frozen || plan.emergency_generation < em.generation)) {
    return { code: "EMERGENCY_FREEZE", message: "Tự động hoá đã dừng khẩn cấp (generation mới), lệnh tự động cũ không được gửi" };
  }
  const acc = (await q.query<{ connection_state: string; write_enabled: boolean }>("SELECT connection_state, write_enabled FROM ad_accounts WHERE id = $1", [op.account_id])).rows[0];
  if (!acc || !acc.write_enabled || !["healthy"].includes(acc.connection_state)) return { code: "CAPABILITY_UNAVAILABLE", message: "Kết nối không còn quyền ghi hoặc không khoẻ" };
  const cap = await loadCapability(q, op.account_id, ACTION_CAPABILITY[op.op_kind], now);
  if (cap.state !== "supported") return { code: "CAPABILITY_UNAVAILABLE", message: `Capability ${ACTION_CAPABILITY[op.op_kind]}: ${cap.state} (${cap.reason})` };
  const ent = (await q.query<{ config_version: number; daily_budget_minor: bigint | null; experiment_lock_id: string | null }>("SELECT config_version, daily_budget_minor, experiment_lock_id FROM ad_entities WHERE id = $1 FOR UPDATE", [op.target_id])).rows[0];
  if (!ent) return { code: "NOT_FOUND", message: "Đối tượng không còn tồn tại" };
  if (op.expected_config_version !== null && ent.config_version !== op.expected_config_version) {
    return { code: "STALE_CONFIGURATION", message: `Cấu hình đã đổi (phiên bản ${ent.config_version}, đề xuất dựa trên ${op.expected_config_version}). Cần duyệt lại.` };
  }
  if (ent.experiment_lock_id && !plan.summary?.emergency_override_reason) return { code: "EXPERIMENT_LOCKED", message: `Đối tượng đang khoá bởi thử nghiệm ${ent.experiment_lock_id}` };
  if (plan.proposal_id && plan.approval_id) {
    const rec = (await q.query<{ payload_hash: string; expected_config_version: number; depends_on_sources: string[] }>("SELECT payload_hash, expected_config_version, depends_on_sources FROM recommendations WHERE id = $1", [plan.proposal_id])).rows[0];
    const apv = (await q.query<{ payload_hash: string; actor_id: string; decision: "approve" | "reject" | "request_changes"; expires_at: string; revoked: boolean }>("SELECT payload_hash, actor_id, decision, expires_at, revoked FROM approvals WHERE id = $1", [plan.approval_id])).rows[0];
    if (rec) {
      const chk = checkApprovalForExecution({ current_payload_hash: rec.payload_hash, approval: apv ? { ...apv, expires_at: new Date(apv.expires_at).toISOString() } : null, now: deps.clock.now(), current_config_version: ent.config_version, expected_config_version: rec.expected_config_version });
      if (!chk.ok) return { code: chk.code, message: chk.reason_vi };
      // Dữ liệu nguồn phụ thuộc phải đủ mới
      if (rec.depends_on_sources?.length) {
        const gate = await dataGate(q, rec.depends_on_sources, null, deps.clock.now());
        if (gate) return gate;
      }
    }
  }
  // Lệnh tự động (rule/agent/system): luôn kiểm tra độ mới dữ liệu ngay trước khi gửi (T44)
  if (plan.actor_kind !== "human") {
    const explicit = Array.isArray(plan.summary?.depends_on_sources) ? (plan.summary.depends_on_sources as string[]) : null;
    const gate = await dataGate(q, explicit, explicit ? null : op.account_id, deps.clock.now());
    if (gate) return gate;
  }
  // Chính sách: trần và mức tăng áp dụng cho mọi actor; allowlist/scope/cooldown/giờ yên lặng cho tự động
  const pol = (await q.query<{ policy_version: number; autonomy: string; scope: { account_ids: string[] }; allowed_actions: string[]; limits: Record<string, any> }>("SELECT policy_version, autonomy, scope, allowed_actions, limits FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1")).rows[0];
  if (pol && op.op_kind === "UPDATE_DAILY_BUDGET" || pol && op.op_kind === "SCALE_CREATIVE" || pol && op.op_kind === "REALLOCATE_BUDGET") {
    const policy: AutonomyPolicy = {
      version: pol.policy_version,
      autonomy: pol.autonomy as AutonomyPolicy["autonomy"],
      allowed_actions: pol.allowed_actions as ActionKind[],
      account_scope: pol.scope.account_ids ?? [],
      max_daily_budget_minor: BigInt(pol.limits.max_daily_budget_minor),
      max_delta_pct: Number(pol.limits.max_delta_pct),
      max_cumulative_delta_pct: Number(pol.limits.max_cumulative_delta_pct),
      cooldown_hours: Number(pol.limits.cooldown_hours),
      quiet_hours: pol.limits.quiet_hours ?? null,
      requires_approval: Boolean(pol.limits.requires_approval),
      currency: String(pol.limits.currency ?? "VND")
    };
    const lastChange = (await q.query<{ occurred_at: string }>("SELECT occurred_at FROM config_changes WHERE entity_id = $1 AND field = 'daily_budget_minor' ORDER BY occurred_at DESC LIMIT 1", [op.target_id])).rows[0];
    const ev = evaluatePolicy({
      policy,
      action: op.op_kind === "UPDATE_DAILY_BUDGET" ? "UPDATE_DAILY_BUDGET" : op.op_kind,
      account_id: op.account_id,
      before_daily_minor: ent.daily_budget_minor === null ? undefined : BigInt(ent.daily_budget_minor),
      after_daily_minor: op.desired_json.daily_budget_minor === undefined ? undefined : BigInt(String(op.desired_json.daily_budget_minor)),
      last_change_at: lastChange ? new Date(lastChange.occurred_at).toISOString() : null,
      now: deps.clock.now(),
      local_hour: localHour(deps.clock.now()),
      actor_kind: plan.actor_kind === "system" ? "rule" : plan.actor_kind
    });
    const hard = plan.actor_kind === "human" ? ev.violations.filter((v) => ["ABOVE_CEILING", "ABOVE_MAX_DELTA"].includes(v.code)) : ev.violations;
    if (hard.length) return { code: "POLICY_REJECTED", message: hard.map((v) => v.message_vi).join("; ") };
  }
  return null;
}

async function reserveBudget(q: Queryable, plan: PlanRow, op: OpRow, deps: RuntimeDeps): Promise<{ ok: true; reservation_id: string | null } | { ok: false; message: string }> {
  if (op.desired_json.daily_budget_minor === undefined) return { ok: true, reservation_id: null };
  const before = BigInt(String(op.before_json.daily_budget_minor ?? 0));
  const after = BigInt(String(op.desired_json.daily_budget_minor));
  const nowLocal = localDate(deps.clock.now());
  const env = (await q.query<any>("SELECT * FROM budget_envelopes WHERE period_start <= $1 AND period_end >= $1 ORDER BY created_at LIMIT 1 FOR UPDATE", [nowLocal])).rows[0];
  if (!env) return after > before ? { ok: false, message: "Không có envelope ngân sách cho kỳ hiện tại" } : { ok: true, reservation_id: null };
  const end = new Date(`${String(env.period_end instanceof Date ? env.period_end.toISOString().slice(0, 10) : env.period_end).slice(0, 10)}T00:00:00Z`);
  const today = new Date(`${nowLocal}T00:00:00Z`);
  const remainingDays = Math.round((end.getTime() - today.getTime()) / 86_400_000) + 1;
  const amount = incrementalObligation(before, after, remainingDays);
  if (amount === 0n) return { ok: true, reservation_id: null };
  const d = decideReservation({ ceiling_minor: BigInt(env.ceiling_minor), actual_spend_minor: BigInt(env.actual_spend_minor), committed_forecast_minor: BigInt(env.committed_forecast_minor), reserved_minor: BigInt(env.reserved_minor), safety_buffer_minor: BigInt(env.safety_buffer_minor), currency: env.currency, forecast_reliable: env.forecast_reliable }, amount, "VND");
  if (!d.ok) return { ok: false, message: `${d.reason_vi} (khả dụng ${d.available_minor.toString()}, cần ${amount.toString()})` };
  const resId = newId("res");
  await q.query("INSERT INTO budget_reservations (id, tenant_id, envelope_id, action_id, amount_minor, lease_until, state, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,'held',$7,$7) ON CONFLICT (tenant_id, action_id) DO NOTHING", [resId, plan.tenant_id, env.id, op.id, amount.toString(), addSeconds(deps.clock.nowIso(), 900), deps.clock.nowIso()]);
  await q.query("UPDATE budget_envelopes SET reserved_minor = reserved_minor + $2, updated_at = $3, version = version + 1 WHERE id = $1", [env.id, amount.toString(), deps.clock.nowIso()]);
  return { ok: true, reservation_id: resId };
}

async function settleReservation(q: Queryable, opId: string, outcome: "commit" | "release" | "reconciling", now: string) {
  const r = (await q.query<{ id: string; envelope_id: string; amount_minor: bigint; state: string }>("SELECT id, envelope_id, amount_minor, state FROM budget_reservations WHERE action_id = $1 FOR UPDATE", [opId])).rows[0];
  if (!r || r.state === "committed" || r.state === "released") return;
  if (outcome === "reconciling") {
    await q.query("UPDATE budget_reservations SET state = 'reconciling', updated_at = $2 WHERE id = $1", [r.id, now]);
    return;
  }
  await q.query("UPDATE budget_reservations SET state = $2, updated_at = $3 WHERE id = $1", [r.id, outcome === "commit" ? "committed" : "released", now]);
  if (outcome === "commit") {
    await q.query("UPDATE budget_envelopes SET reserved_minor = reserved_minor - $2, committed_forecast_minor = committed_forecast_minor + $2, updated_at = $3, version = version + 1 WHERE id = $1", [r.envelope_id, String(r.amount_minor), now]);
  } else {
    await q.query("UPDATE budget_envelopes SET reserved_minor = reserved_minor - $2, updated_at = $3, version = version + 1 WHERE id = $1", [r.envelope_id, String(r.amount_minor), now]);
  }
}

/** Áp kết quả đã xác minh vào cấu hình nội bộ (config_version tăng, human/native/system history). */
async function applyVerified(q: Queryable, plan: PlanRow, op: OpRow, now: string) {
  const ent = (await q.query<{ config: Record<string, unknown>; config_version: number; daily_budget_minor: bigint | null; delivery_status: string }>("SELECT config, config_version, daily_budget_minor, delivery_status FROM ad_entities WHERE id = $1 FOR UPDATE", [op.target_id])).rows[0];
  if (!ent) return;
  const config = { ...ent.config };
  let field = "";
  let beforeVal = "";
  let afterVal = "";
  if (op.desired_json.daily_budget_minor !== undefined) {
    field = "daily_budget_minor";
    beforeVal = String(ent.daily_budget_minor ?? "");
    afterVal = String(op.desired_json.daily_budget_minor);
    config.daily_budget_minor = afterVal;
  }
  if (op.desired_json.status !== undefined) {
    field = "status";
    beforeVal = ent.delivery_status;
    afterVal = String(op.desired_json.status);
    config.status = afterVal;
  }
  const ver = ent.config_version + 1;
  await q.query(
    "UPDATE ad_entities SET config = $2, config_hash = $3, config_version = $4, daily_budget_minor = COALESCE($5, daily_budget_minor), delivery_status = COALESCE($6, delivery_status), updated_at = $7, version = version + 1 WHERE id = $1",
    [op.target_id, JSON.stringify(config), hashPayload(config), ver, op.desired_json.daily_budget_minor !== undefined ? String(op.desired_json.daily_budget_minor) : null, op.desired_json.status !== undefined ? String(op.desired_json.status) : null, now]
  );
  await q.query("INSERT INTO config_changes (id, tenant_id, entity_id, source, actor, field, before_value, after_value, config_version, occurred_at) VALUES ($1,$2,$3,'system',$4,$5,$6,$7,$8,$9)", [newId("chg"), plan.tenant_id, op.target_id, `Gateway · ${plan.id}`, field, beforeVal, afterVal, ver, now]);
}

async function finalizePlan(q: Queryable, plan: PlanRow, deps: RuntimeDeps) {
  const now = deps.clock.nowIso();
  const ops = (await q.query<{ state: OperationState; op_kind: string; target_id: string }>("SELECT state, op_kind, target_id FROM action_operations WHERE plan_id = $1 ORDER BY seq", [plan.id])).rows;
  const c = (s: OperationState) => ops.filter((o) => o.state === s).length;
  const verified = c("VERIFIED");
  const pending = c("QUEUED") + c("SUBMITTED");
  const unknown = c("UNKNOWN") + c("RECONCILING");
  const review = c("PENDING_REVIEW");
  const bad = c("FAILED") + c("BLOCKED") + c("MANUAL_REVIEW") + c("CANCELLED");
  let state = "executing";
  if (pending) state = "executing";
  else if (unknown) state = "reconciling";
  else if (review && !bad) state = "pending_review";
  else if (verified === ops.length) state = "verified";
  else if (verified > 0 || review > 0) state = "partial";
  else if (c("CANCELLED") === ops.length) state = "cancelled";
  else if (c("BLOCKED") === ops.length) state = "blocked";
  else state = "failed";
  const summary = { ...plan.summary, verified, failed: c("FAILED"), blocked: c("BLOCKED"), unknown, pending_review: review, manual_review: c("MANUAL_REVIEW") };
  if (plan.saga && state === "partial") (summary as Record<string, unknown>).message = "Saga thành công một phần: giữ trạng thái thật, ngân sách được tính lại, cần đề xuất bù. Không tự rollback bằng tăng ngân sách.";
  await q.query("UPDATE action_plans SET state = $2, summary = $3, updated_at = $4, version = version + 1 WHERE id = $1", [plan.id, state, JSON.stringify(summary), now]);
  if (plan.proposal_id) {
    const recState = state === "verified" ? "verified" : state === "partial" ? "partial" : state === "failed" ? "failed" : state === "blocked" ? "blocked" : state === "cancelled" ? "cancelled" : "executing";
    await q.query("UPDATE recommendations SET state = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND state IN ('approved','scheduled','executing')", [plan.proposal_id, recState, now]);
    await q.query("UPDATE allocation_scenarios SET state = $2, updated_at = $3 WHERE id = $1 AND state IN ('approved','executing')", [plan.proposal_id, state === "verified" ? "verified" : state === "partial" ? "partial" : "executing", now]);
    await q.query("UPDATE campaign_drafts SET status = $2, updated_at = $3 WHERE action_plan_id = $1 AND status = 'publishing'", [plan.id, state === "pending_review" ? "published_pending_review" : state === "verified" ? "published" : state === "failed" || state === "blocked" ? "failed" : "publishing", now]);
  }
  if (["verified", "partial", "failed", "blocked", "pending_review", "cancelled"].includes(state)) {
    await writeOutbox(q, { tenant_id: plan.tenant_id, topic: `action.${state}`, aggregate_id: plan.id, payload: summary, correlation_id: plan.correlation_id, at: now });
    await writeAudit(q, { tenant_id: plan.tenant_id, actor: "system", actor_name: "Gateway", action: `action.${state}`, object_type: "action_plan", object_id: plan.id, summary: `${plan.title}: ${verified} xác minh, ${summary.failed} thất bại, ${summary.blocked} bị chặn${unknown ? `, ${unknown} đang đối soát` : ""}`, correlation_id: plan.correlation_id, at: now });
  }
  return state;
}

/** Thực thi từng thao tác của plan. Không giữ transaction khi gọi nền tảng. */
export async function executePlan(deps: RuntimeDeps, tenantId: string, planId: string): Promise<void> {
  const store = dbPlatformStore(deps.db);
  const plan = await deps.db.tq<PlanRow>(tenantId, "SELECT * FROM action_plans WHERE id = $1", [planId]).then((r) => r[0]);
  if (!plan) return;
  const ops = await deps.db.tq<OpRow>(tenantId, "SELECT * FROM action_operations WHERE plan_id = $1 AND state = 'QUEUED' ORDER BY seq", [planId]);
  if (ops.length) await deps.db.tq(tenantId, "UPDATE action_plans SET state = 'executing', updated_at = $2 WHERE id = $1 AND state = 'queued'", [planId, deps.clock.nowIso()]);
  for (const op of ops) {
    // 1) Khoá + kiểm tra lại + giữ chỗ ngân sách + ghi ý định gửi (fencing token)
    const pre = await deps.db.tenantTx(tenantId, async (q) => {
      const fresh = (await q.query<OpRow>("SELECT * FROM action_operations WHERE id = $1 FOR UPDATE", [op.id])).rows[0];
      if (!fresh || fresh.state !== "QUEUED") return { skip: true as const };
      const block = await revalidate(q, plan, fresh, deps);
      const now = deps.clock.nowIso();
      if (block) {
        await setOpState(q, op.id, "BLOCKED", { error_code: block.code, error_message: block.message }, now);
        await writeAudit(q, { tenant_id: tenantId, actor: "system", actor_name: "Gateway", action: "action.blocked", object_type: "action_operation", object_id: op.id, summary: `Chặn trước khi gửi: ${block.message}`, correlation_id: plan.correlation_id, at: now });
        return { skip: true as const };
      }
      const res = await reserveBudget(q, plan, fresh, deps);
      if (!res.ok) {
        await setOpState(q, op.id, "BLOCKED", { error_code: "BUDGET_GUARD_REJECTED", error_message: res.message }, now);
        await writeAudit(q, { tenant_id: tenantId, actor: "system", actor_name: "Gateway", action: "action.blocked", object_type: "action_operation", object_id: op.id, summary: `Budget guard: ${res.message}`, correlation_id: plan.correlation_id, at: now });
        return { skip: true as const };
      }
      const token = fresh.fencing_token + 1;
      await setOpState(q, op.id, "SUBMITTED", { attempts: fresh.attempts + 1, fencing_token: token, lease_owner: deps.workerId, lease_until: addSeconds(now, 120), submitted_at: now }, now);
      const ext = (await q.query<{ external_id: string }>("SELECT external_id FROM ad_entities WHERE id = $1", [op.target_id])).rows[0];
      await writeAudit(q, { tenant_id: tenantId, actor: "system", actor_name: "Gateway", action: "action.submitted", object_type: "action_operation", object_id: op.id, summary: `Gửi lệnh ${op.op_kind} tới ${op.provider} (${deps.adapterConfig.appMode === "demo" ? "demo adapter, không gọi mạng" : "live"})`, correlation_id: plan.correlation_id, at: now });
      return { skip: false as const, token, external_id: ext?.external_id ?? "" };
    });
    if (pre.skip) continue;

    // 2) Gọi nền tảng (ngoài transaction)
    const adapter = selectAdapter(op.provider, deps.adapterConfig, store);
    const req = { op_kind: op.op_kind, external_id: pre.external_id, desired: op.desired_json, idempotency_token: `${op.id}:${pre.token}` };
    let outcome;
    try {
      const v = await adapter.validateAction(req);
      outcome = v.ok ? await adapter.executeAction(req) : ({ kind: "rejected", error_class: "validation", message: v.errors.join("; ") } as const);
    } catch (e) {
      outcome = { kind: "rejected", error_class: "validation", message: (e as Error).message } as const;
    }
    const current = outcome.kind === "accepted" ? await adapter.reconcileAction(req).catch(() => null) : null;

    // 3) Ghi kết quả (kiểm tra fencing token để worker cũ không ghi đè)
    await deps.db.tenantTx(tenantId, async (q) => {
      const fresh = (await q.query<OpRow>("SELECT * FROM action_operations WHERE id = $1 FOR UPDATE", [op.id])).rows[0];
      if (!fresh || fresh.fencing_token !== pre.token) return;
      const now = deps.clock.nowIso();
      let st = stateAfterExecute(outcome);
      if (outcome.kind === "accepted") {
        await setOpState(q, op.id, st, { provider_receipt: outcome.receipt }, now);
        if (st === "SUBMITTED") {
          st = stateAfterReconcile(current, op.desired_json, 1);
          if (st === "VERIFIED") {
            await setOpState(q, op.id, "VERIFIED", { verified_at: now, lease_owner: null, lease_until: null }, now);
            await applyVerified(q, plan, op, now);
            await settleReservation(q, op.id, "commit", now);
            await writeAudit(q, { tenant_id: tenantId, actor: "system", actor_name: "Gateway", action: "action.verified", object_type: "action_operation", object_id: op.id, summary: `Đối soát khớp: ${JSON.stringify(op.desired_json)}`, correlation_id: plan.correlation_id, at: now });
          } else {
            await setOpState(q, op.id, "RECONCILING", { next_attempt_at: addSeconds(now, 5) }, now);
            await enqueueJob(q, { tenant_id: tenantId, queue: "actions", kind: "reconcile_operation", payload: { operation_id: op.id }, idempotency_key: `reconcile:${op.id}:${pre.token}`, correlation_id: plan.correlation_id, run_after: addSeconds(now, 5) });
          }
        } else {
          // PENDING_REVIEW: nền tảng nhận nhưng đang xét duyệt, không hiển thị là đang chạy
          await settleReservation(q, op.id, "commit", now);
        }
      } else if (outcome.kind === "timeout" || outcome.kind === "transient") {
        await setOpState(q, op.id, "UNKNOWN", { error_code: "PROVIDER_OUTCOME_UNKNOWN", error_message: "Chưa xác định kết quả từ nền tảng, đang đối soát (không gửi lại)", next_attempt_at: addSeconds(now, 3) }, now);
        await settleReservation(q, op.id, "reconciling", now);
        await enqueueJob(q, { tenant_id: tenantId, queue: "actions", kind: "reconcile_operation", payload: { operation_id: op.id }, idempotency_key: `reconcile:${op.id}:${pre.token}`, correlation_id: plan.correlation_id, run_after: addSeconds(now, 3) });
        await writeAudit(q, { tenant_id: tenantId, actor: "system", actor_name: "Gateway", action: "action.unknown", object_type: "action_operation", object_id: op.id, summary: "Hết thời gian chờ sau khi gửi: chuyển sang đối soát, không gửi lại mù", correlation_id: plan.correlation_id, at: now });
      } else if (outcome.kind === "rate_limited") {
        const wait = Math.max(outcome.retry_after_s, backoffSeconds(fresh.attempts, 2, 300, () => 0.5));
        await setOpState(q, op.id, "QUEUED", { error_code: "PROVIDER_RATE_LIMITED", error_message: `Nền tảng giới hạn tần suất, thử lại sau ${wait} giây`, next_attempt_at: addSeconds(now, wait) }, now);
        await settleReservation(q, op.id, "release", now);
        await enqueueJob(q, { tenant_id: tenantId, queue: "actions", kind: "execute_plan", payload: { plan_id: plan.id }, idempotency_key: `execute_plan:${plan.id}:retry:${pre.token}`, correlation_id: plan.correlation_id, run_after: addSeconds(now, wait) });
      } else {
        await setOpState(q, op.id, "FAILED", { error_code: outcome.error_class, error_message: outcome.message, lease_owner: null, lease_until: null }, now);
        await settleReservation(q, op.id, "release", now);
        await writeAudit(q, { tenant_id: tenantId, actor: "system", actor_name: "Gateway", action: "action.failed", object_type: "action_operation", object_id: op.id, summary: `Nền tảng từ chối (${outcome.error_class}): ${outcome.message}`, correlation_id: plan.correlation_id, at: now });
      }
    });
  }
  await deps.db.tenantTx(tenantId, (q) => finalizePlan(q, plan, deps));
}

/** Đối soát thao tác UNKNOWN/RECONCILING: đọc trạng thái thật, không gửi lại. */
export async function reconcileOperation(deps: RuntimeDeps, tenantId: string, opId: string): Promise<OperationState | null> {
  const store = dbPlatformStore(deps.db);
  const op = (await deps.db.tq<OpRow>(tenantId, "SELECT * FROM action_operations WHERE id = $1", [opId]))[0];
  if (!op || !["UNKNOWN", "RECONCILING", "SUBMITTED"].includes(op.state)) return op?.state ?? null;
  const plan = (await deps.db.tq<PlanRow>(tenantId, "SELECT * FROM action_plans WHERE id = $1", [op.plan_id]))[0];
  const ext = (await deps.db.tq<{ external_id: string }>(tenantId, "SELECT external_id FROM ad_entities WHERE id = $1", [op.target_id]))[0];
  const adapter = selectAdapter(op.provider, deps.adapterConfig, store);
  const current = await adapter.reconcileAction({ op_kind: op.op_kind, external_id: ext?.external_id ?? "", desired: op.desired_json, idempotency_token: op.id }).catch(() => null);
  const attempts = op.reconcile_attempts + 1;
  const st = stateAfterReconcile(current, op.desired_json, attempts);
  await deps.db.tenantTx(tenantId, async (q) => {
    const now = deps.clock.nowIso();
    if (st === "VERIFIED") {
      await setOpState(q, op.id, "VERIFIED", { verified_at: now, reconcile_attempts: attempts, error_code: null, error_message: null, lease_owner: null, lease_until: null }, now);
      await applyVerified(q, plan, op, now);
      await settleReservation(q, op.id, "commit", now);
      await writeAudit(q, { tenant_id: tenantId, actor: "system", actor_name: "Gateway", action: "action.verified", object_type: "action_operation", object_id: op.id, summary: `Đối soát sau ${attempts} lần đọc: nền tảng đã áp dụng ${JSON.stringify(op.desired_json)}`, correlation_id: plan.correlation_id, at: now });
    } else if (st === "MANUAL_REVIEW") {
      await setOpState(q, op.id, "MANUAL_REVIEW", { reconcile_attempts: attempts, error_message: "Không xác định được kết quả sau nhiều lần đối soát, cần kiểm tra thủ công" }, now);
    } else {
      const wait = backoffSeconds(attempts, 3, 120, () => 0.5);
      await setOpState(q, op.id, "RECONCILING", { reconcile_attempts: attempts, next_attempt_at: addSeconds(now, wait) }, now);
      await enqueueJob(q, { tenant_id: tenantId, queue: "actions", kind: "reconcile_operation", payload: { operation_id: op.id }, idempotency_key: `reconcile:${op.id}:r${attempts}`, correlation_id: plan.correlation_id, run_after: addSeconds(now, wait) });
    }
    await finalizePlan(q, plan, deps);
  });
  return st;
}

/** Vòng xử lý hàng đợi actions. */
export async function runActionsOnce(deps: RuntimeDeps): Promise<number> {
  const jobs = await claimJobs(deps, "actions", 10);
  for (const j of jobs) {
    try {
      if (j.kind === "execute_plan") await executePlan(deps, j.tenant_id, j.payload.plan_id);
      else if (j.kind === "reconcile_operation") await reconcileOperation(deps, j.tenant_id, j.payload.operation_id);
      await finishJob(deps, j.id, { state: "done" });
    } catch (e) {
      const msg = (e as Error).message;
      deps.log?.("action job lỗi", { job: j.id, error: msg });
      if (j.attempts >= j.max_attempts) await finishJob(deps, j.id, { state: "dead", error: msg });
      else await finishJob(deps, j.id, { state: "retry", run_after: addSeconds(deps.clock.nowIso(), backoffSeconds(j.attempts)), error: msg });
    }
  }
  return jobs.length;
}
