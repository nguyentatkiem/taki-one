/**
 * S13 Đề xuất và phê duyệt, S26 Chi tiết quyết định tối ưu, cùng /approvals và /action-plans.
 * Approval gắn payload hash; đổi after sau duyệt làm duyệt cũ mất hiệu lực; QUEUED không hiển thị là đã áp dụng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ACTION_CAPABILITY, ACTION_KIND_LABEL, DomainError, PROPOSAL_STATE_LABEL, zApprovalDecision, zCreateProposal, type ActionKind } from "@taki/contracts";
import { availableInEnvelope, checkApprover, decideReservation, describeBudgetChange, evaluatePolicy, incrementalObligation, localDate, localHour, newId, type AutonomyPolicy } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { createActionPlan } from "@taki/runtime";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, pageOf, pickSort, sendOk, sortRows, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";

const SORTS = ["created_at", "priority_rank", "estimated_budget_delta_minor", "expires_at"] as const;

function payloadOf(r: any) {
  return { kind: r.kind, target_id: r.target_id, before: r.before_json, after: r.after_json, expected_config_version: r.expected_config_version, evidence_snapshot_id: r.evidence_snapshot_id, policy_version: r.policy_version };
}

async function activePolicy(ctx: Ctx): Promise<{ row: any; policy: AutonomyPolicy } | null> {
  const row = (await ctx.q<any>("SELECT * FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1"))[0];
  if (!row) return null;
  return {
    row,
    policy: {
      version: row.policy_version,
      autonomy: row.autonomy,
      allowed_actions: row.allowed_actions,
      account_scope: row.scope?.account_ids ?? [],
      max_daily_budget_minor: BigInt(row.limits.max_daily_budget_minor),
      max_delta_pct: Number(row.limits.max_delta_pct),
      max_cumulative_delta_pct: Number(row.limits.max_cumulative_delta_pct),
      cooldown_hours: Number(row.limits.cooldown_hours),
      quiet_hours: row.limits.quiet_hours ?? null,
      requires_approval: Boolean(row.limits.requires_approval),
      currency: row.limits.currency ?? "VND"
    }
  };
}

/** Đánh giá lại các điều kiện ngay lúc xem/duyệt (không tin số đã lưu từ lúc tạo). */
async function evaluateChecks(ctx: Ctx, r: any) {
  const now = ctx.now();
  const checks: { key: string; label: string; ok: boolean; detail: string }[] = [];
  const target = (await ctx.q<any>("SELECT e.id, e.name, e.entity_type, e.config_version, e.daily_budget_minor, e.delivery_status, e.experiment_lock_id, e.automation_owner, a.name AS account_name, a.connection_state, a.write_enabled FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = $1", [r.target_id]))[0];
  const expired = new Date(r.expires_at).getTime() <= now.getTime();
  checks.push({ key: "expiry", label: "Đề xuất còn hạn", ok: !expired, detail: `Hết hạn ${iso(r.expires_at)}` });
  const stale = target ? target.config_version !== r.expected_config_version : true;
  checks.push({ key: "config", label: "Cấu hình chưa bị đổi sau khi tạo đề xuất", ok: !stale, detail: target ? `Phiên bản hiện tại ${target.config_version}, đề xuất dựa trên ${r.expected_config_version}` : "Không tìm thấy đối tượng" });
  const capRow = (await ctx.q<any>("SELECT capabilities, expires_at FROM capability_snapshots WHERE account_id = $1 ORDER BY checked_at DESC LIMIT 1", [r.account_id]))[0];
  const capKey = ACTION_CAPABILITY[r.kind as ActionKind];
  const capExpired = !capRow || new Date(capRow.expires_at).getTime() <= now.getTime();
  const cap = capExpired ? { state: "unknown", reason: "Capability snapshot hết hạn hoặc chưa có" } : capRow.capabilities[capKey] ?? { state: "unknown", reason: "Chưa có thông tin" };
  checks.push({ key: "capability", label: `Tài khoản hỗ trợ ${capKey}`, ok: cap.state === "supported" && Boolean(target?.write_enabled), detail: target?.write_enabled ? `${cap.state}: ${cap.reason}` : "Kết nối chỉ đọc" });
  const srcs = r.depends_on_sources?.length ? await ctx.q<any>("SELECT id, name, status, watermark, quality_policy FROM data_sources WHERE id = ANY($1)", [r.depends_on_sources]) : [];
  for (const s of srcs) {
    const age = s.watermark ? (now.getTime() - new Date(s.watermark).getTime()) / 3_600_000 : null;
    const max = Number(s.quality_policy?.max_freshness_hours ?? 6);
    const ok = s.status === "connected" && age !== null && age <= max;
    checks.push({ key: `source:${s.id}`, label: `Nguồn ${s.name} đủ mới`, ok, detail: age === null ? "Chưa đồng bộ" : `Cập nhật ${age.toFixed(1)} giờ trước (ngưỡng ${max} giờ), trạng thái ${s.status}` });
  }
  if (target?.experiment_lock_id) checks.push({ key: "experiment", label: "Không bị khoá bởi thử nghiệm", ok: false, detail: `Đang trong thử nghiệm ${target.experiment_lock_id}` });
  const pol = await activePolicy(ctx);
  let policyEval = null;
  if (pol && r.after_json?.daily_budget_minor !== undefined) {
    policyEval = evaluatePolicy({ policy: pol.policy, action: r.kind, account_id: r.account_id, before_daily_minor: BigInt(r.before_json.daily_budget_minor), after_daily_minor: BigInt(r.after_json.daily_budget_minor), now, local_hour: localHour(now), actor_kind: "human" });
    const hard = policyEval.violations.filter((v) => ["ABOVE_CEILING", "ABOVE_MAX_DELTA"].includes(v.code));
    checks.push({ key: "policy", label: `Trong giới hạn chính sách v${pol.policy.version}`, ok: hard.length === 0, detail: hard.length ? hard.map((h) => h.message_vi).join("; ") : `Trần ${pol.policy.max_daily_budget_minor.toString()}/ngày, tăng tối đa ${(pol.policy.max_delta_pct * 100).toFixed(0)}%/lần` });
  }
  let budget = null;
  if (r.after_json?.daily_budget_minor !== undefined) {
    const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE period_start <= $1 AND period_end >= $1 LIMIT 1", [localDate(now, ctx.tenant.timezone)]))[0];
    if (env) {
      const remaining = Math.round((new Date(`${ymd(env.period_end)}T00:00:00Z`).getTime() - new Date(`${localDate(now, ctx.tenant.timezone)}T00:00:00Z`).getTime()) / 86_400_000) + 1;
      const amount = incrementalObligation(BigInt(r.before_json.daily_budget_minor), BigInt(r.after_json.daily_budget_minor), remaining);
      const st = { ceiling_minor: BigInt(env.ceiling_minor), actual_spend_minor: BigInt(env.actual_spend_minor), committed_forecast_minor: BigInt(env.committed_forecast_minor), reserved_minor: BigInt(env.reserved_minor), safety_buffer_minor: BigInt(env.safety_buffer_minor), currency: env.currency, forecast_reliable: env.forecast_reliable };
      const d = decideReservation(st, amount, r.currency);
      budget = { envelope_id: env.id, envelope_name: env.name, ceiling_minor: minor(env.ceiling_minor), actual_spend_minor: minor(env.actual_spend_minor), committed_forecast_minor: minor(env.committed_forecast_minor), reserved_minor: minor(env.reserved_minor), safety_buffer_minor: minor(env.safety_buffer_minor), available_minor: availableInEnvelope(st).toString(), reservation_needed_minor: amount.toString(), remaining_days: remaining, ok: d.ok };
      checks.push({ key: "budget", label: "Ngân sách khả dụng đủ giữ chỗ", ok: d.ok, detail: d.ok ? `Cần giữ ${amount.toString()} cho ${remaining} ngày còn lại` : d.reason_vi });
    }
  }
  return { target, checks, policy: pol ? { version: pol.policy.version, autonomy: pol.policy.autonomy, limits: pol.row.limits, evaluation: policyEval } : null, budget, stale, expired, capability: { key: capKey, ...cap } };
}

function canApproveReason(ctx: Ctx, r: any, checks: { ok: boolean; label: string }[]): string | null {
  if (!ctx.has("recommendation.approve")) return "Bạn không có quyền duyệt đề xuất";
  if (r.state !== "awaiting_approval") return `Đề xuất đang ở trạng thái ${PROPOSAL_STATE_LABEL[r.state as keyof typeof PROPOSAL_STATE_LABEL] ?? r.state}`;
  if (ctx.tenant.four_eyes && r.created_by === ctx.user.id) return "Chính sách bốn mắt: bạn là người tạo đề xuất này";
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) return `Chưa đạt điều kiện: ${failed.map((f) => f.label).join(", ")}`;
  return null;
}

function listItem(r: any) {
  const isBudget = r.after_json?.daily_budget_minor !== undefined;
  const change = isBudget ? describeBudgetChange(BigInt(r.before_json.daily_budget_minor), BigInt(r.after_json.daily_budget_minor)) : null;
  return {
    id: r.id,
    kind: r.kind,
    kind_label: ACTION_KIND_LABEL[r.kind as ActionKind] ?? r.kind,
    title: r.title,
    provider: r.provider,
    account_id: r.account_id,
    target_id: r.target_id,
    target_name: r.target_name ?? null,
    priority: r.priority,
    state: r.state,
    state_label: PROPOSAL_STATE_LABEL[r.state as keyof typeof PROPOSAL_STATE_LABEL] ?? r.state,
    before: r.before_json,
    after: r.after_json,
    delta_minor: change ? change.delta_minor.toString() : null,
    delta_pct: change ? change.pct : null,
    estimated_budget_delta_minor: minor(r.estimated_budget_delta_minor),
    currency: r.currency,
    risk_level: r.risk_level,
    confidence: r.confidence,
    reason: r.reason,
    blocked_reason: r.blocked_reason,
    created_by: r.created_by,
    created_at: iso(r.created_at),
    expires_at: iso(r.expires_at),
    payload_hash: r.payload_hash,
    evidence_snapshot_id: r.evidence_snapshot_id,
    policy_version: r.policy_version,
    version: r.version
  };
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/recommendations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("recommendation.read");
    const q = z.object({ state: z.string().optional(), priority: z.enum(["high", "medium", "low"]).optional(), provider: z.enum(["meta", "tiktok", "google"]).optional(), sort: z.string().optional(), cursor: z.string().optional(), limit: z.coerce.number().optional() }).parse(req.query ?? {});
    const scope = await ctx.scopedAccountIds();
    // Hết hạn: chuyển trạng thái expired khi đọc (không dùng lại duyệt cũ)
    await ctx.q("UPDATE recommendations SET state = 'expired', updated_at = $1 WHERE state IN ('awaiting_approval','evaluated','blocked') AND expires_at <= $1", [ctx.nowIso()]);
    const states = q.state ? q.state.split(",") : null;
    const rows = await ctx.q<any>(
      `SELECT r.*, e.name AS target_name, CASE r.priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END AS priority_rank
       FROM recommendations r LEFT JOIN ad_entities e ON e.id = r.target_id AND e.tenant_id = r.tenant_id
       WHERE ($1::text[] IS NULL OR r.state = ANY($1)) AND ($2::text IS NULL OR r.priority = $2) AND ($3::text IS NULL OR r.provider = $3) AND ($4::text[] IS NULL OR r.account_id = ANY($4))`,
      [states, q.priority ?? null, q.provider ?? null, scope]
    );
    const s = pickSort(q.sort, SORTS, "priority_rank");
    const sorted = sortRows(rows, s.key, q.sort ? s.dir : "asc");
    const { items, page } = pageOf(sorted, q.cursor, q.limit ?? 25);
    const counts = await ctx.q<{ state: string; n: string }>("SELECT state, count(*)::text AS n FROM recommendations WHERE ($1::text[] IS NULL OR account_id = ANY($1)) GROUP BY state", [scope]);
    const awaiting = rows.filter((r) => r.state === "awaiting_approval");
    const totalDelta = awaiting.reduce((a, r) => a + BigInt(r.estimated_budget_delta_minor ?? 0), 0n);
    return sendOk(reply, { items: items.map(listItem), counts: Object.fromEntries(counts.map((c) => [c.state, Number(c.n)])), awaiting_total_daily_delta_minor: totalDelta.toString(), can_approve: ctx.has("recommendation.approve"), can_create: ctx.has("recommendation.create") }, await ctx.meta(), { page });
  });

  app.get("/api/v1/recommendations/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("recommendation.read");
    const { id } = req.params as { id: string };
    const r = (await ctx.q<any>("SELECT * FROM recommendations WHERE id = $1", [id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    await ctx.assertAccountInScope(r.account_id);
    if (r.state === "awaiting_approval" && new Date(r.expires_at).getTime() <= ctx.now().getTime()) {
      await ctx.q("UPDATE recommendations SET state = 'expired', updated_at = $2 WHERE id = $1", [id, ctx.nowIso()]);
      r.state = "expired";
    }
    const ev = await evaluateChecks(ctx, r);
    const series = await ctx.q<{ date: string; metric_key: string; v: string }>(
      "SELECT date::text AS date, metric_key, sum(value)::text AS v FROM metric_facts WHERE entity_id = $1 AND metric_key IN ('spend','platform_conversion_value') AND date > ($2::date - 7) AND date <= $2::date GROUP BY date, metric_key ORDER BY date",
      [r.target_id, localDate(ctx.now(), ctx.tenant.timezone)]
    );
    const byDate = new Map<string, { date: string; spend_minor: string; platform_value_minor: string }>();
    for (const s of series) {
      const row = byDate.get(s.date) ?? { date: s.date, spend_minor: "0", platform_value_minor: "0" };
      if (s.metric_key === "spend") row.spend_minor = minor(s.v);
      else row.platform_value_minor = minor(s.v);
      byDate.set(s.date, row);
    }
    const chart = [...byDate.values()].map((d) => ({ ...d, roas_platform: Number(d.spend_minor) ? Number(d.platform_value_minor) / Number(d.spend_minor) : null }));
    const approvals = await ctx.q<any>("SELECT a.id, a.decision, a.reason, a.payload_hash, a.expires_at, a.revoked, a.created_at, u.name AS actor_name FROM approvals a LEFT JOIN users u ON u.id = a.actor_id WHERE a.proposal_id = $1 ORDER BY a.created_at DESC", [id]);
    const plan = (await ctx.q<any>("SELECT * FROM action_plans WHERE proposal_id = $1 ORDER BY created_at DESC LIMIT 1", [id]))[0];
    const ops = plan ? await ctx.q<any>("SELECT id, seq, target_id, state, error_code, error_message, provider_receipt, submitted_at, verified_at FROM action_operations WHERE plan_id = $1 ORDER BY seq", [plan.id]) : [];
    const isAgent = String(r.created_by).startsWith("agent:");
    const proposer = { id: r.created_by, kind: isAgent ? "agent" : "human", name: isAgent ? `Hệ thống AI (${String(r.created_by).slice(6)})` : (await ctx.db.system.query<{ name: string }>("SELECT name FROM users WHERE id = $1", [r.created_by])).rows[0]?.name ?? r.created_by };
    return sendOk(reply, {
      ...listItem({ ...r, target_name: ev.target?.name }),
      evidence: r.evidence,
      expected_outcome: r.expected_outcome,
      evaluation_after_hours: r.evaluation_after_hours,
      depends_on_sources: r.depends_on_sources,
      proposer,
      target: ev.target,
      checks: ev.checks,
      capability: ev.capability,
      policy: ev.policy,
      budget: ev.budget,
      stale: ev.stale,
      change_note_vi: r.after_json?.daily_budget_minor !== undefined ? describeBudgetChange(BigInt(r.before_json.daily_budget_minor), BigInt(r.after_json.daily_budget_minor)).note_vi : null,
      rollback_note_vi: "Có thể gửi lệnh khôi phục ngân sách nếu API cho phép, như một hành động bù với kiểm tra mới. Chi phí đã phát sinh không thể thu hồi và không bảo đảm khôi phục trạng thái học của nền tảng.",
      chart,
      approvals: approvals.map((a) => ({ ...a, expires_at: iso(a.expires_at), created_at: iso(a.created_at), matches_current: a.payload_hash === r.payload_hash })),
      action_plan: plan ? { id: plan.id, state: plan.state, summary: plan.summary, created_at: iso(plan.created_at), operations: ops.map((o) => ({ ...o, submitted_at: iso(o.submitted_at), verified_at: iso(o.verified_at) })) } : null,
      can_approve_reason: canApproveReason(ctx, r, ev.checks),
      can_reject: ctx.has("recommendation.approve") && r.state === "awaiting_approval",
      can_edit: ctx.has("recommendation.create") && ["awaiting_approval", "approved", "evaluated", "draft"].includes(r.state)
    }, await ctx.meta({ snapshot_id: r.evidence_snapshot_id }));
  });

  // Tạo đề xuất: server tự tính delta và kiểm tra, không tin expected impact từ frontend
  app.post("/api/v1/recommendations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("recommendation.create");
    return withIdempotency(req, reply, "POST /recommendations", async () => {
      const b = zCreateProposal.parse(req.body ?? {});
      const target = (await ctx.q<any>("SELECT e.*, a.provider, a.id AS acc_id FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.id = $1", [b.target_id]))[0];
      if (!target) throw new DomainError("NOT_FOUND");
      await ctx.assertAccountInScope(target.account_id);
      if (target.config_version !== b.expected_config_version) throw new DomainError("STALE_CONFIGURATION");
      const id = newId("rec");
      const payload = { kind: b.kind, target_id: b.target_id, before: b.before, after: b.after, expected_config_version: b.expected_config_version, evidence_snapshot_id: b.evidence_snapshot_id, policy_version: b.policy_version };
      const deltaMinor = b.after.daily_budget_minor !== undefined ? BigInt(String(b.after.daily_budget_minor)) - BigInt(String(b.before.daily_budget_minor ?? 0)) : 0n;
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO recommendations (id, tenant_id, kind, title, target_id, account_id, provider, priority, before_json, after_json, payload_hash, expected_config_version, evidence_snapshot_id, evidence, policy_version, risk_level, estimated_budget_delta_minor, currency, reason, evaluation_after_hours, depends_on_sources, state, created_by, expires_at, fingerprint, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'medium',$8,$9,$10,$11,$12,'{}'::jsonb,$13,$14,$15,'VND',$16,$17,$18,'awaiting_approval',$19,$20,$21,$22,$22)`,
          [id, ctx.tenant.id, b.kind, `${ACTION_KIND_LABEL[b.kind]}: ${target.name}`, b.target_id, target.account_id, target.provider, JSON.stringify(b.before), JSON.stringify(b.after), hashPayload(payload), b.expected_config_version, b.evidence_snapshot_id, b.policy_version, deltaMinor > 0n ? "medium" : "low", deltaMinor.toString(), b.reason, b.evaluation_after_hours, [`src_${target.provider}`, "src_crm"], ctx.user.id, new Date(ctx.now().getTime() + 24 * 3_600_000).toISOString(), `${b.kind}:${b.target_id}`, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "recommendation.created", object_type: "recommendation", object_id: id, summary: `Tạo đề xuất ${ACTION_KIND_LABEL[b.kind]} cho ${target.name}`, after_hash: hashPayload(payload) });
        await outbox(q, ctx, "recommendation.created", id, { id });
      });
      return { status: 201, body: { data: { id, state: "awaiting_approval" }, meta: await ctx.meta() } };
    });
  });

  // Sửa after: tạo payload hash mới, mọi phê duyệt cũ mất hiệu lực (T36, S13)
  app.patch("/api/v1/recommendations/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("recommendation.create");
    const { id } = req.params as { id: string };
    const b = z.object({ after: z.record(z.string(), z.unknown()), reason: z.string().min(5).max(500), version: z.number().int() }).parse(req.body ?? {});
    const r = (await ctx.q<any>("SELECT * FROM recommendations WHERE id = $1", [id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    await ctx.assertAccountInScope(r.account_id);
    if (r.version !== b.version) throw new DomainError("CONFLICT");
    if (!["awaiting_approval", "approved", "evaluated", "draft"].includes(r.state)) throw new DomainError("CONFLICT", "Đề xuất đã thực thi hoặc đóng, không sửa được");
    const newPayload = { ...payloadOf(r), after: b.after };
    const newHash = hashPayload(newPayload);
    await ctx.tx(async (q) => {
      await q.query("UPDATE recommendations SET after_json = $2, payload_hash = $3, state = 'awaiting_approval', estimated_budget_delta_minor = $4, updated_at = $5, version = version + 1 WHERE id = $1", [id, JSON.stringify(b.after), newHash, b.after.daily_budget_minor !== undefined ? (BigInt(String(b.after.daily_budget_minor)) - BigInt(String(r.before_json.daily_budget_minor ?? 0))).toString() : r.estimated_budget_delta_minor, ctx.nowIso()]);
      const revoked = await q.query("UPDATE approvals SET revoked = true WHERE proposal_id = $1 AND revoked = false AND decision = 'approve' RETURNING id", [id]);
      await audit(q, ctx, { action: "recommendation.edited", object_type: "recommendation", object_id: id, summary: `Sửa nội dung sau đề xuất (${b.reason}); ${revoked.rows.length} phê duyệt cũ mất hiệu lực`, before_hash: r.payload_hash, after_hash: newHash });
    });
    return sendOk(reply, { id, payload_hash: newHash, state: "awaiting_approval", approvals_revoked: true }, await ctx.meta());
  });

  // Mô phỏng: kiểm tra chính sách và ngân sách, không mutate
  app.post("/api/v1/recommendations/:id/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("recommendation.read");
    const { id } = req.params as { id: string };
    const r = (await ctx.q<any>("SELECT * FROM recommendations WHERE id = $1", [id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    await ctx.assertAccountInScope(r.account_id);
    const ev = await evaluateChecks(ctx, r);
    return sendOk(reply, { checks: ev.checks, policy: ev.policy, budget: ev.budget, mutated: false }, await ctx.meta());
  });

  async function decide(ctx: Ctx, input: z.infer<typeof zApprovalDecision>) {
    const r = (await ctx.q<any>("SELECT * FROM recommendations WHERE id = $1", [input.proposal_id]))[0];
    if (!r) throw new DomainError("NOT_FOUND");
    await ctx.assertAccountInScope(r.account_id);
    ctx.require("recommendation.approve");
    if (input.decision === "reject" && !(input.reason && input.reason.trim().length >= 5)) throw new DomainError("VALIDATION_FAILED", "Từ chối cần lý do", { fieldErrors: { reason: "Nhập lý do ít nhất 5 ký tự" } });
    const chk = checkApprover({ approver_id: ctx.user.id, proposer_id: r.created_by, four_eyes: ctx.tenant.four_eyes, approver_has_permission: true, approver_membership_active: true, proposal_state: r.state, proposal_expires_at: iso(r.expires_at)!, now: ctx.now(), submitted_payload_hash: input.payload_hash, current_payload_hash: r.payload_hash });
    if (!chk.ok) throw new DomainError(chk.code, chk.reason_vi);
    if (input.decision === "approve") {
      const ev = await evaluateChecks(ctx, r);
      const failed = ev.checks.filter((c) => !c.ok);
      if (failed.length) {
        const code = ev.stale ? "STALE_CONFIGURATION" : failed.some((f) => f.key === "capability") ? "CAPABILITY_UNAVAILABLE" : failed.some((f) => f.key === "budget") ? "BUDGET_GUARD_REJECTED" : failed.some((f) => f.key.startsWith("source:")) ? "DATA_NOT_READY" : failed.some((f) => f.key === "experiment") ? "EXPERIMENT_LOCKED" : "POLICY_REJECTED";
        throw new DomainError(code, `Chưa duyệt được: ${failed.map((f) => `${f.label} (${f.detail})`).join("; ")}`);
      }
    }
    return ctx.tx(async (q) => {
      const fresh = (await q.query<any>("SELECT * FROM recommendations WHERE id = $1 FOR UPDATE", [r.id])).rows[0];
      if (fresh.payload_hash !== input.payload_hash || fresh.state !== "awaiting_approval") throw new DomainError("APPROVAL_INVALID", "Đề xuất vừa thay đổi, vui lòng tải lại trước khi duyệt");
      const approvalId = newId("apv");
      const ins = await q.query(
        "INSERT INTO approvals (id, tenant_id, proposal_type, proposal_id, payload_hash, actor_id, decision, reason, expires_at, revoked, created_at) VALUES ($1,$2,'recommendation',$3,$4,$5,$6,$7,$8,false,$9) ON CONFLICT DO NOTHING RETURNING id",
        [approvalId, ctx.tenant.id, r.id, r.payload_hash, ctx.user.id, input.decision, input.reason ?? null, iso(r.expires_at), ctx.nowIso()]
      );
      if (!ins.rows.length) throw new DomainError("CONFLICT", "Đề xuất đã được duyệt");
      const corr = `corr_${r.id}`;
      if (input.decision === "reject") {
        await q.query("UPDATE recommendations SET state = 'rejected', updated_at = $2, version = version + 1 WHERE id = $1", [r.id, ctx.nowIso()]);
        await audit(q, ctx, { action: "approval.rejected", object_type: "recommendation", object_id: r.id, summary: `Từ chối: ${input.reason}`, correlation_id: corr });
        return { status: 200, body: { data: { proposal_id: r.id, decision: "reject", state: "rejected", approval_required: false } } };
      }
      if (input.decision === "request_changes") {
        await q.query("UPDATE recommendations SET state = 'evaluated', updated_at = $2, version = version + 1 WHERE id = $1", [r.id, ctx.nowIso()]);
        await audit(q, ctx, { action: "approval.request_changes", object_type: "recommendation", object_id: r.id, summary: `Yêu cầu sửa: ${input.reason ?? ""}`, correlation_id: corr });
        return { status: 200, body: { data: { proposal_id: r.id, decision: "request_changes", state: "evaluated" } } };
      }
      await q.query("UPDATE recommendations SET state = 'approved', updated_at = $2, version = version + 1 WHERE id = $1", [r.id, ctx.nowIso()]);
      await audit(q, ctx, { action: "approval.granted", object_type: "recommendation", object_id: r.id, summary: `Duyệt đề xuất (payload ${r.payload_hash.slice(0, 12)})`, after_hash: r.payload_hash, correlation_id: corr });
      await outbox(q, ctx, "approval.granted", r.id, { approval_id: approvalId }, corr);
      const ops = r.kind === "PAUSE_KEYWORDS"
        ? (r.after_json.keywords as { id: string; status: string }[]).map((k) => ({ target_id: k.id, op_kind: "PAUSE_ENTITY" as ActionKind, before: { status: "active" }, desired: { status: k.status }, expected_config_version: null }))
        : [{ target_id: r.target_id, op_kind: (r.kind === "SCALE_CREATIVE" ? "UPDATE_DAILY_BUDGET" : r.kind) as ActionKind, before: r.before_json, desired: r.after_json.daily_budget_minor !== undefined ? { daily_budget_minor: String(r.after_json.daily_budget_minor) } : { status: r.after_json.status }, expected_config_version: r.expected_config_version }];
      const plan = await createActionPlan(q, { tenant_id: ctx.tenant.id, actor_id: ctx.user.id, actor_name: ctx.user.name, actor_kind: "human", kind: r.kind, title: r.title, proposal_id: r.id, approval_id: approvalId, idempotency_key: `rec:${r.id}:${r.payload_hash}`, correlation_id: corr, request_id: ctx.requestId, operations: ops, now: ctx.nowIso() });
      await q.query("UPDATE recommendations SET state = 'executing', updated_at = $2 WHERE id = $1", [r.id, ctx.nowIso()]);
      return { status: 202, body: { data: { proposal_id: r.id, decision: "approve", operation_id: plan.plan_id, state: "QUEUED", approval_required: false, next_step: "REVALIDATE_AND_EXECUTE", operations: plan.operations } } };
    });
  }

  app.post("/api/v1/approvals", async (req, reply) => {
    const ctx = req.ctx;
    return withIdempotency(req, reply, "POST /approvals", async () => {
      const b = zApprovalDecision.parse(req.body ?? {});
      const r = await decide(ctx, b);
      return { status: r.status, body: { ...r.body, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Duyệt hàng loạt: kiểm tra từng item, trả per-item status và tổng tác động
  app.post("/api/v1/approvals/batch", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("recommendation.approve");
    return withIdempotency(req, reply, "POST /approvals/batch", async () => {
      const b = z.object({ items: z.array(z.object({ proposal_id: z.string(), payload_hash: z.string() })).min(1).max(50), reason: z.string().max(500).optional() }).parse(req.body ?? {});
      const results = [];
      let total = 0n;
      for (const it of b.items) {
        try {
          const r = await decide(ctx, { proposal_id: it.proposal_id, payload_hash: it.payload_hash, decision: "approve", reason: b.reason });
          const rec = (await ctx.q<any>("SELECT estimated_budget_delta_minor FROM recommendations WHERE id = $1", [it.proposal_id]))[0];
          total += BigInt(rec?.estimated_budget_delta_minor ?? 0);
          results.push({ proposal_id: it.proposal_id, ok: true, ...(r.body.data as object) });
        } catch (e) {
          const err = e as DomainError;
          results.push({ proposal_id: it.proposal_id, ok: false, code: err.code ?? "INTERNAL", message_vi: err.message });
        }
      }
      const okCount = results.filter((x) => x.ok).length;
      return { status: okCount === results.length ? 202 : 207, body: { data: { results, approved: okCount, failed: results.length - okCount, total_daily_delta_minor: total.toString(), partial: okCount > 0 && okCount < results.length }, meta: await ctx.meta({ partial: okCount < results.length }) } };
    }, { required: true });
  });

  app.get("/api/v1/action-plans", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const q = z.object({ state: z.string().optional(), cursor: z.string().optional(), limit: z.coerce.number().optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>("SELECT * FROM action_plans WHERE ($1::text[] IS NULL OR state = ANY($1)) ORDER BY created_at DESC, id", [q.state ? q.state.split(",") : null]);
    const { items, page } = pageOf(rows, q.cursor, q.limit ?? 25);
    const ids = items.map((p) => p.id);
    const ops = ids.length ? await ctx.q<any>("SELECT o.*, e.name AS target_name FROM action_operations o LEFT JOIN ad_entities e ON e.id = o.target_id AND e.tenant_id = o.tenant_id WHERE o.plan_id = ANY($1) ORDER BY o.plan_id, o.seq", [ids]) : [];
    return sendOk(reply, { items: items.map((p) => ({ ...p, created_at: iso(p.created_at), updated_at: iso(p.updated_at), operations: ops.filter((o) => o.plan_id === p.id).map((o) => ({ id: o.id, seq: o.seq, target_id: o.target_id, target_name: o.target_name, provider: o.provider, op_kind: o.op_kind, before: o.before_json, desired: o.desired_json, state: o.state, error_code: o.error_code, error_message: o.error_message, provider_receipt: o.provider_receipt, attempts: o.attempts, reconcile_attempts: o.reconcile_attempts, submitted_at: iso(o.submitted_at), verified_at: iso(o.verified_at), updated_at: iso(o.updated_at) })) })) }, await ctx.meta(), { page });
  });

  app.get("/api/v1/action-plans/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("operations.read");
    const { id } = req.params as { id: string };
    const p = (await ctx.q<any>("SELECT * FROM action_plans WHERE id = $1", [id]))[0];
    if (!p) throw new DomainError("NOT_FOUND");
    const ops = await ctx.q<any>("SELECT o.*, e.name AS target_name FROM action_operations o LEFT JOIN ad_entities e ON e.id = o.target_id AND e.tenant_id = o.tenant_id WHERE o.plan_id = $1 ORDER BY o.seq", [id]);
    const trail = await ctx.q<any>("SELECT action, summary, actor_name, occurred_at FROM audit_events WHERE correlation_id = $1 ORDER BY occurred_at", [p.correlation_id]);
    return sendOk(reply, { ...p, created_at: iso(p.created_at), updated_at: iso(p.updated_at), operations: ops.map((o) => ({ ...o, before: o.before_json, desired: o.desired_json, submitted_at: iso(o.submitted_at), verified_at: iso(o.verified_at) })), audit: trail.map((t) => ({ ...t, occurred_at: iso(t.occurred_at) })) }, await ctx.meta());
  });
}
