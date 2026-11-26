/**
 * S15 Điều phối ngân sách + S28 Mô phỏng phân bổ ngân sách (đặc tả mục 13).
 * - Phân bổ tháng theo kênh trong envelope, từng kênh trong min/max, kênh khoá giữ giá trị (validateAllocation).
 * - Mô phỏng: khách mới = phân bổ kênh ÷ chi phí khách mới hiện tại của kênh, biên ± (khoảng, không phải cam kết); xét năng lực sales.
 * - Gửi duyệt giữ payload_hash; duyệt cần allocation.manage + (recommendation.approve hoặc goal.approve), bốn mắt nếu bật.
 * - Duyệt tạo saga qua createActionPlan (REALLOCATE_BUDGET, saga: true): UPDATE_DAILY_BUDGET trên chiến dịch đủ điều kiện,
 *   mỗi chiến dịch đổi trong giới hạn chính sách active, giảm trước tăng sau. Saga partial giữ trạng thái thật, không tự rollback.
 * - Sửa phương án sau khi duyệt: duyệt cũ mất hiệu lực, lệnh chưa gửi bị huỷ, cần mô phỏng và duyệt lại (T36).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CONNECTION_STATE_LABEL, DomainError, OPERATION_STATE_LABEL, PLATFORM_LABEL, permissionsForRoles, type ConnectionState, type OperationState, type Platform } from "@taki/contracts";
import { availableInEnvelope, decomposeGoal, formatMoneyShort as fm, localDate, newId, orderSagaSteps, summarizeSaga, validateAllocation, validateAssumptions, type AllocationStep, type StepOutcome } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { createActionPlan } from "@taki/runtime";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, minor, sendOk, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { attributedByChannel, divMinor, leadTotals, platformTotals } from "../lib/metrics";
import { toDomainAssumptions } from "./goals";

const CHANNELS: Platform[] = ["meta", "tiktok", "google"];
const SCN_STATE_LABEL: Record<string, string> = { draft: "Nháp", evaluated: "Đã mô phỏng", awaiting_approval: "Chờ duyệt", approved: "Đã duyệt", executing: "Đang thực thi", partial: "Thành công một phần", verified: "Đã xác minh", rejected: "Đã từ chối", superseded: "Đã thay thế" };
const PLAN_STATE_LABEL: Record<string, string> = { queued: "Trong hàng đợi, chưa áp dụng", executing: "Đang thực thi", verified: "Đã xác minh trên nền tảng", partial: "Thành công một phần", failed: "Thất bại", blocked: "Bị chặn", reconciling: "Đang đối soát", cancelled: "Đã huỷ", pending_review: "Chờ nền tảng xét duyệt" };
const DEFAULT_UNCERTAINTY = 0.15;
const CAP_STATE_LABEL: Record<string, string> = { supported: "được hỗ trợ", unsupported: "không hỗ trợ", requires_access: "cần cấp quyền", unknown: "chưa xác định" };
const EDITABLE = ["draft", "evaluated", "awaiting_approval", "approved", "executing"];

type Runner = <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;
const ctxRunner = (ctx: Ctx): Runner => (sql, params) => ctx.q(sql, params) as Promise<any[]>;

function chLabel(ch: string) {
  return PLATFORM_LABEL[ch as Platform] ?? ch;
}
function vecOf(v: Record<string, unknown> | null | undefined): Record<Platform, bigint> {
  const out = {} as Record<Platform, bigint>;
  for (const ch of CHANNELS) out[ch] = BigInt(String(v?.[ch] ?? "0").split(".")[0]);
  return out;
}
function vecJson(v: Record<Platform, bigint>): Record<Platform, string> {
  const out = {} as Record<Platform, string>;
  for (const ch of CHANNELS) out[ch] = v[ch].toString();
  return out;
}
function sumVec(v: Record<Platform, bigint>) {
  return CHANNELS.reduce((s, ch) => s + v[ch], 0n);
}
function scenarioHash(vector: unknown, constraints: unknown, version: number) {
  return hashPayload({ vector, constraints, version });
}
function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
function round1000(v: bigint): bigint {
  return (v / 1000n) * 1000n;
}

function envState(env: any) {
  return { ceiling_minor: BigInt(env.ceiling_minor), actual_spend_minor: BigInt(env.actual_spend_minor), committed_forecast_minor: BigInt(env.committed_forecast_minor), reserved_minor: BigInt(env.reserved_minor), safety_buffer_minor: BigInt(env.safety_buffer_minor), currency: env.currency, forecast_reliable: env.forecast_reliable };
}

function envelopeView(env: any, today: string) {
  const remaining = BigInt(env.ceiling_minor) - BigInt(env.actual_spend_minor);
  const end = ymd(env.period_end)!;
  return {
    id: env.id,
    name: env.name,
    period_start: ymd(env.period_start),
    period_end: end,
    ceiling_minor: minor(env.ceiling_minor),
    actual_spend_minor: minor(env.actual_spend_minor),
    committed_forecast_minor: minor(env.committed_forecast_minor),
    reserved_minor: minor(env.reserved_minor),
    safety_buffer_minor: minor(env.safety_buffer_minor),
    available_minor: availableInEnvelope(envState(env)).toString(),
    remaining_minor: remaining.toString(),
    spent_ratio: Number(env.ceiling_minor) ? Number(env.actual_spend_minor) / Number(env.ceiling_minor) : null,
    remaining_days: Math.max(0, daysBetween(today, end) + 1),
    currency: env.currency,
    forecast_reliable: env.forecast_reliable,
    version: env.version
  };
}

async function envelopeForDate(ctx: Ctx, date: string) {
  return (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE period_start <= $1 AND period_end >= $1 ORDER BY created_at LIMIT 1", [date]))[0] ?? null;
}

/** Phương án "hiện tại" của envelope: phương án đã duyệt hoặc đã xác minh gần nhất. */
async function baselineFor(run: Runner, envelopeId: string, excludeId?: string) {
  return (await run<any>("SELECT s.*, u.name AS created_by_name FROM allocation_scenarios s LEFT JOIN users u ON u.id = s.created_by WHERE s.envelope_id = $1 AND s.state IN ('approved','verified') AND ($2::text IS NULL OR s.id <> $2) ORDER BY s.updated_at DESC, s.created_at DESC LIMIT 1", [envelopeId, excludeId ?? null]))[0] ?? null;
}

interface ChannelStat { provider: Platform; spend_minor: string; new_customers: number; revenue_minor: string; qualified_leads: number; raw_leads: number; cost_per_new_customer_minor: string | null; cost_per_qualified_lead_minor: string | null }

async function channelStats(ctx: Ctx, env: any, today: string): Promise<{ stats: ChannelStat[]; start: string; end: string }> {
  const start = ymd(env.period_start)!;
  const pe = ymd(env.period_end)!;
  const end = pe < today ? pe : today;
  const [plat, attr, leads] = await Promise.all([platformTotals(ctx, start, end), attributedByChannel(ctx, start, end), leadTotals(ctx, start, end)]);
  const stats = CHANNELS.map((ch) => {
    const p = plat.find((x) => x.provider === ch)!;
    const a = attr[ch] ?? { revenue_minor: "0", customers: 0 };
    const l = leads.by_channel[ch] ?? { raw: 0, qualified: 0 };
    return { provider: ch, spend_minor: p.spend_minor, new_customers: a.customers, revenue_minor: a.revenue_minor, qualified_leads: l.qualified, raw_leads: l.raw, cost_per_new_customer_minor: divMinor(p.spend_minor, a.customers), cost_per_qualified_lead_minor: divMinor(p.spend_minor, l.qualified) };
  });
  return { stats, start, end };
}

/** Dự báo khoảng: khách mới = phân bổ ÷ chi phí khách mới hiện tại của kênh, biên ±m; doanh thu = khách × AOV. */
function forecastFor(vector: Record<Platform, bigint>, stats: ChannelStat[], aovMinor: bigint, margin: number, capacity: number | null, statsPeriod: { start: string; end: string }) {
  let low = 0;
  let mid = 0;
  let high = 0;
  let incomplete = false;
  const byChannel = CHANNELS.map((ch) => {
    const st = stats.find((s) => s.provider === ch)!;
    const v = vector[ch];
    if (!st.cost_per_new_customer_minor || BigInt(st.cost_per_new_customer_minor) <= 0n) {
      if (v > 0n) incomplete = true;
      return { provider: ch, allocation_minor: v.toString(), cost_per_new_customer_minor: null, new_customers: null, revenue_minor: null };
    }
    const m = Number(v) / Number(st.cost_per_new_customer_minor);
    const c = { low: Math.floor(m / (1 + margin)), mid: Math.round(m), high: Math.ceil(m / (1 - margin)) };
    low += c.low;
    mid += c.mid;
    high += c.high;
    return { provider: ch, allocation_minor: v.toString(), cost_per_new_customer_minor: st.cost_per_new_customer_minor, new_customers: c, revenue_minor: { low: (BigInt(c.low) * aovMinor).toString(), mid: (BigInt(c.mid) * aovMinor).toString(), high: (BigInt(c.high) * aovMinor).toString() } };
  });
  const total = sumVec(vector);
  const rev = { low: (BigInt(low) * aovMinor).toString(), mid: (BigInt(mid) * aovMinor).toString(), high: (BigInt(high) * aovMinor).toString() };
  const roas = total > 0n ? { low: Number(rev.low) / Number(total), high: Number(rev.high) / Number(total) } : null;
  const cap = capacity === null
    ? { customers: null, status: "unknown", exceed_by: null, note_vi: "Chưa khai báo năng lực phục vụ, cần kiểm tra trước khi gửi duyệt" }
    : mid > capacity
      ? { customers: capacity, status: "over", exceed_by: mid - capacity, note_vi: `Dự báo trung bình vượt năng lực sales ${mid - capacity} khách` }
      : high > capacity
        ? { customers: capacity, status: "risk", exceed_by: high - capacity, note_vi: `Cận trên có thể vượt năng lực sales ${high - capacity} khách` }
        : { customers: capacity, status: "ok", exceed_by: 0, note_vi: "Trong năng lực sales" };
  return {
    method_vi: `Khách mới mỗi kênh = phân bổ ÷ chi phí khách mới hiện tại của kênh (phân bổ nội bộ ${statsPeriod.start} đến ${statsPeriod.end}), biên ±${Math.round(margin * 100)}%; doanh thu = khách × AOV ${fm(aovMinor)}. Giả định tuyến tính, chưa tính hiệu suất giảm dần khi tăng ngân sách. Không phải cam kết.`,
    margin,
    new_customers: { low, mid, high },
    revenue_minor: rev,
    roas_internal: roas,
    by_channel: byChannel,
    capacity: cap,
    incomplete,
    total_minor: total.toString(),
    stats_period: statsPeriod
  };
}

interface CampaignRow { id: string; name: string; account_id: string; account_name: string; provider: Platform; daily_budget_minor: string; config_version: number; delivery_status: string; experiment_lock_id: string | null; write_enabled: boolean; connection_state: string }

async function activePolicy(run: Runner) {
  const row = (await run<any>("SELECT policy_version, limits FROM automation_policies WHERE state = 'active' ORDER BY policy_version DESC LIMIT 1"))[0];
  if (!row) return null;
  return { version: Number(row.policy_version), max_delta_pct: Number(row.limits.max_delta_pct), max_daily_budget_minor: BigInt(String(row.limits.max_daily_budget_minor)) };
}

/**
 * Quy đổi phân bổ tháng thành thao tác ngân sách ngày: chênh lệch so với phương án hiện tại chia đều cho số ngày còn lại,
 * chia cho chiến dịch đủ điều kiện theo tỷ trọng ngân sách ngày, mỗi chiến dịch đổi tối đa max_delta_pct, không vượt trần ngày.
 */
async function planOperations(run: Runner, input: { vector: Record<Platform, bigint>; base: Record<Platform, bigint>; baseName: string; periodEnd: string; today: string; nowIso: string; scopeAccounts: string[] | null }) {
  const remainingDays = daysBetween(input.today, input.periodEnd) + 1;
  const pol = await activePolicy(run);
  const camps = await run<CampaignRow>(
    `SELECT e.id, e.name, e.account_id, a.name AS account_name, a.provider, e.daily_budget_minor::text AS daily_budget_minor, e.config_version, e.delivery_status, e.experiment_lock_id, a.write_enabled, a.connection_state
     FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id
     WHERE e.entity_type = 'campaign' AND e.daily_budget_minor IS NOT NULL AND ($1::text[] IS NULL OR e.account_id = ANY($1)) ORDER BY a.provider, e.id`,
    [input.scopeAccounts]
  );
  const caps = await run<{ account_id: string; capabilities: Record<string, { state: string; reason: string }>; expires_at: Date }>("SELECT DISTINCT ON (account_id) account_id, capabilities, expires_at FROM capability_snapshots ORDER BY account_id, checked_at DESC");
  const capMap = new Map(caps.map((c) => [c.account_id, c]));
  const pending = new Set((await run<{ target_id: string }>("SELECT DISTINCT target_id FROM action_operations WHERE state IN ('QUEUED','SUBMITTED','UNKNOWN','RECONCILING')")).map((r) => r.target_id));
  const ineligible: { target_id: string; name: string; channel: Platform; account_name: string; reason: string }[] = [];
  const eligible: CampaignRow[] = [];
  for (const c of camps) {
    const cap = capMap.get(c.account_id);
    const capExpired = !cap || new Date(cap.expires_at).getTime() <= new Date(input.nowIso).getTime();
    const ub = capExpired ? { state: "unknown", reason: "Capability snapshot hết hạn hoặc chưa có" } : cap!.capabilities.update_budget ?? { state: "unknown", reason: "Chưa có thông tin" };
    let reason: string | null = null;
    if (!c.write_enabled || c.connection_state !== "healthy") reason = `Kết nối không ghi được (${c.connection_state !== "healthy" ? CONNECTION_STATE_LABEL[c.connection_state as ConnectionState] ?? c.connection_state : "chỉ đọc"})`;
    else if (ub.state !== "supported") reason = `Đổi ngân sách ${CAP_STATE_LABEL[ub.state] ?? ub.state}: ${ub.reason}`;
    else if (c.experiment_lock_id) reason = `Đang khoá bởi thử nghiệm ${c.experiment_lock_id}`;
    else if (c.delivery_status !== "active") reason = `Không ở trạng thái đang chạy (${c.delivery_status})`;
    else if (pending.has(c.id)) reason = "Đang có lệnh chưa hoàn tất trên chiến dịch này";
    if (reason) ineligible.push({ target_id: c.id, name: c.name, channel: c.provider, account_name: c.account_name, reason });
    else eligible.push(c);
  }
  const pctPpm = BigInt(Math.round((pol?.max_delta_pct ?? 0) * 10000));
  const steps: (AllocationStep & { target_name: string; account_id: string; account_name: string; config_version: number; capped: boolean; cap_reason: string | null; requested_minor: string })[] = [];
  const channels = CHANNELS.map((ch) => {
    const monthly = input.vector[ch] - input.base[ch];
    const requestedDaily = remainingDays > 0 ? round1000(monthly / BigInt(remainingDays)) : 0n;
    const pool = eligible.filter((c) => c.provider === ch);
    const poolBudget = pool.reduce((s, c) => s + BigInt(c.daily_budget_minor), 0n);
    let applied = 0n;
    if (requestedDaily !== 0n && poolBudget > 0n && pol) {
      for (const c of pool) {
        const before = BigInt(c.daily_budget_minor);
        const share = (requestedDaily * before) / poolBudget;
        const capAbs = round1000((before * pctPpm) / 10000n);
        let change = share > capAbs ? capAbs : share < -capAbs ? -capAbs : share;
        change = change >= 0n ? round1000(change) : -round1000(-change);
        let capReason: string | null = share !== change && (share > capAbs || share < -capAbs) ? `Giới hạn ${Math.round(pol.max_delta_pct * 100)}% mỗi lần (chính sách v${pol.version})` : null;
        if (change > 0n && before + change > pol.max_daily_budget_minor) {
          change = pol.max_daily_budget_minor > before ? pol.max_daily_budget_minor - before : 0n;
          capReason = `Trần ngân sách ngày ${fm(pol.max_daily_budget_minor)} (chính sách v${pol.version})`;
        }
        if (before + change < 0n) change = -before;
        if (change === 0n) continue;
        applied += change;
        steps.push({ channel: ch, target_id: c.id, target_name: c.name, account_id: c.account_id, account_name: c.account_name, before_minor: before, after_minor: before + change, config_version: c.config_version, capped: capReason !== null, cap_reason: capReason, requested_minor: share.toString() });
      }
    }
    return {
      channel: ch,
      monthly_delta_minor: monthly.toString(),
      requested_daily_delta_minor: requestedDaily.toString(),
      applied_daily_delta_minor: applied.toString(),
      unapplied_daily_delta_minor: (requestedDaily - applied).toString(),
      applied_period_minor: (applied * BigInt(Math.max(0, remainingDays))).toString(),
      eligible_count: pool.length,
      ineligible_count: ineligible.filter((x) => x.channel === ch).length,
      no_eligible: requestedDaily !== 0n && pool.length === 0
    };
  });
  const ordered = orderSagaSteps(steps) as typeof steps;
  return {
    remaining_days: remainingDays,
    policy: pol ? { version: pol.version, max_delta_pct: pol.max_delta_pct, max_daily_budget_minor: pol.max_daily_budget_minor.toString() } : null,
    assumption_vi: remainingDays > 0
      ? `Quy đổi phân bổ tháng sang ngân sách ngày: chênh lệch so với phương án "${input.baseName}" chia đều cho ${remainingDays} ngày còn lại của kỳ (đến ${input.periodEnd}), chia cho chiến dịch đủ điều kiện theo tỷ trọng ngân sách ngày hiện tại${pol ? `; mỗi chiến dịch đổi tối đa ${Math.round(pol.max_delta_pct * 100)}% mỗi lần và không vượt ${fm(pol.max_daily_budget_minor)}/ngày theo chính sách v${pol.version}` : ""}. Phần vượt giới hạn không áp dụng và được ghi rõ. Nền tảng có thể chi khác ngân sách ngày; tiền đã chi không hoàn lại.`
      : "Kỳ của envelope đã kết thúc, không quy đổi sang ngân sách ngày được.",
    steps: ordered.map((s) => ({ channel: s.channel, target_id: s.target_id, target_name: s.target_name, account_id: s.account_id, account_name: s.account_name, before_minor: s.before_minor.toString(), after_minor: s.after_minor.toString(), delta_minor: (s.after_minor - s.before_minor).toString(), config_version: s.config_version, capped: s.capped, cap_reason: s.cap_reason })),
    ineligible,
    channels,
    raw_steps: ordered
  };
}

function validationErrors(vector: Record<Platform, bigint>, constraints: any, envCeiling: bigint) {
  const total = BigInt(String(constraints?.total_minor ?? envCeiling));
  const lim = total < envCeiling ? total : envCeiling;
  const map = (o: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, BigInt(String(v))]));
  const errs = validateAllocation(vector as unknown as Record<string, bigint>, { total_minor: lim, min: map(constraints?.min), max: map(constraints?.max), locked: map(constraints?.locked) });
  return errs.map((e) => e.replace(/^(meta|tiktok|google)\b/, (m) => chLabel(m)));
}

function scenarioSummary(s: any) {
  const v = vecOf(s.vector);
  return {
    id: s.id,
    name: s.name,
    scenario_version: s.scenario_version,
    state: s.state,
    state_label: SCN_STATE_LABEL[s.state] ?? s.state,
    plan_id: s.plan_id,
    envelope_id: s.envelope_id,
    vector: vecJson(v),
    total_minor: sumVec(v).toString(),
    shares: Object.fromEntries(CHANNELS.map((ch) => [ch, sumVec(v) > 0n ? Number(v[ch]) / Number(sumVec(v)) : null])),
    constraints: s.constraints,
    assumptions: s.assumptions,
    stored_forecast: s.forecast_interval ?? {},
    payload_hash: s.payload_hash,
    action_plan_id: s.action_plan_id,
    created_by: s.created_by,
    created_by_name: s.created_by_name ?? null,
    created_at: iso(s.created_at),
    updated_at: iso(s.updated_at),
    version: s.version
  };
}

async function planWithOps(ctx: Ctx, planId: string | null) {
  if (!planId) return null;
  const p = (await ctx.q<any>("SELECT * FROM action_plans WHERE id = $1", [planId]))[0];
  if (!p) return null;
  const ops = await ctx.q<any>("SELECT o.*, e.name AS target_name, a.name AS account_name FROM action_operations o LEFT JOIN ad_entities e ON e.id = o.target_id AND e.tenant_id = o.tenant_id LEFT JOIN ad_accounts a ON a.id = o.account_id AND a.tenant_id = o.tenant_id WHERE o.plan_id = $1 ORDER BY o.seq", [planId]);
  const steps: AllocationStep[] = ops.map((o) => ({ channel: o.provider, target_id: o.target_id, before_minor: BigInt(String(o.before_json?.daily_budget_minor ?? 0)), after_minor: BigInt(String(o.desired_json?.daily_budget_minor ?? 0)) }));
  const outcomes: Record<string, StepOutcome> = {};
  for (const o of ops) outcomes[o.target_id] = o.state === "VERIFIED" ? "verified" : ["UNKNOWN", "RECONCILING", "SUBMITTED", "QUEUED"].includes(o.state) ? "unknown" : "failed";
  const pendingAll = ops.length > 0 && ops.every((o) => o.state === "QUEUED");
  const saga = summarizeSaga(steps, outcomes);
  return {
    id: p.id,
    title: p.title,
    kind: p.kind,
    saga: p.saga,
    proposal_id: p.proposal_id,
    approval_id: p.approval_id,
    state: p.state,
    state_label: PLAN_STATE_LABEL[p.state] ?? p.state,
    summary: p.summary ?? {},
    message: p.summary?.message ?? (p.state === "partial" ? saga.message_vi : null),
    created_at: iso(p.created_at),
    updated_at: iso(p.updated_at),
    applied_delta_minor: saga.applied_delta_minor.toString(),
    saga_state: pendingAll ? "queued" : saga.state,
    remaining_steps: saga.remaining_steps.map((s) => ({ target_id: s.target_id, before_minor: s.before_minor.toString(), after_minor: s.after_minor.toString() })),
    operations: ops.map((o) => {
      const before = String(o.before_json?.daily_budget_minor ?? "");
      const desired = String(o.desired_json?.daily_budget_minor ?? "");
      return {
        id: o.id,
        seq: o.seq,
        target_id: o.target_id,
        target_name: o.target_name ?? o.target_id,
        account_name: o.account_name ?? null,
        provider: o.provider,
        op_kind: o.op_kind,
        before_minor: before || null,
        desired_minor: desired || null,
        delta_minor: before && desired ? (BigInt(desired) - BigInt(before)).toString() : null,
        direction: before && desired ? (BigInt(desired) < BigInt(before) ? "decrease" : "increase") : null,
        state: o.state as OperationState,
        state_label: OPERATION_STATE_LABEL[o.state as OperationState] ?? o.state,
        error_code: o.error_code,
        error_message: o.error_message,
        provider_receipt: o.provider_receipt,
        submitted_at: iso(o.submitted_at),
        verified_at: iso(o.verified_at)
      };
    })
  };
}

async function approvers(ctx: Ctx, creatorId: string | null) {
  const rows = await ctx.q<any>("SELECT m.user_id, m.roles, m.scope_json, u.name, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.status = 'active' ORDER BY u.name");
  return rows
    .filter((r) => {
      const p = permissionsForRoles(r.roles);
      const scope = r.scope_json ?? {};
      return p.has("allocation.manage") && (p.has("recommendation.approve") || p.has("goal.approve")) && !scope.brand_ids && !scope.account_ids && !(ctx.tenant.four_eyes && r.user_id === creatorId);
    })
    .map((r) => ({ id: r.user_id, name: r.name, email: r.email }));
}

function canApprovePerm(ctx: Ctx) {
  return ctx.has("allocation.manage") && (ctx.has("recommendation.approve") || ctx.has("goal.approve"));
}

async function activePlanFor(run: Runner, env: any) {
  return (await run<any>("SELECT id, name, assumptions, state FROM goal_plans WHERE state = 'active' AND scope_brand_id IS NULL AND period_start <= $2 AND period_end >= $1 ORDER BY plan_version DESC LIMIT 1", [ymd(env.period_start), ymd(env.period_end)]))[0] ?? null;
}

function planGate(plan: any): string | null {
  if (!plan) return "Chưa có kế hoạch KPI đang áp dụng cho kỳ; KPI nháp hoặc không khả thi không kích hoạt điều phối danh mục";
  const a = toDomainAssumptions(plan.assumptions);
  if (!a || Object.keys(validateAssumptions(a)).length) return "Giả định của kế hoạch KPI đang áp dụng chưa hợp lệ";
  const d = decomposeGoal(a);
  if (!d.feasibility.feasible || d.cpa_ceiling_minor <= 0n) return `Kế hoạch KPI ${plan.name} không khả thi (${d.feasibility.issues.filter((i) => i.severity === "error").map((i) => i.message_vi).join("; ") || "CPA trần không dương"}), không điều phối danh mục`;
  return null;
}

async function requireFullScope(ctx: Ctx) {
  if ((await ctx.scopedAccountIds()) !== null) throw new DomainError("TENANT_FORBIDDEN", "Điều phối ngân sách danh mục cần phạm vi toàn doanh nghiệp");
}

async function loadScenario(ctx: Ctx, id: string) {
  const s = (await ctx.q<any>("SELECT s.*, u.name AS created_by_name FROM allocation_scenarios s LEFT JOIN users u ON u.id = s.created_by WHERE s.id = $1", [id]))[0];
  if (!s) throw new DomainError("NOT_FOUND");
  return s;
}

const zMoney = z.string().regex(/^\d{1,15}$/, "Số tiền là số nguyên không âm (đồng)");
const zVector = z.object({ meta: zMoney, tiktok: zMoney, google: zMoney });
const zChannels = z.array(z.enum(["meta", "tiktok", "google"])).max(3);

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  // S15: envelope, kênh, phân bổ hiện tại/đề xuất, dự báo khoảng, saga gần nhất
  app.get("/api/v1/allocations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("allocation.read");
    const q = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional(), proposed: z.string().optional() }).parse(req.query ?? {});
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const date = q.period ? (`${q.period}-01` > today ? `${q.period}-01` : today.slice(0, 7) === q.period ? today : `${q.period}-01`) : today;
    const env = await envelopeForDate(ctx, date);
    const meta = await ctx.meta();
    if (!env) return sendOk(reply, { envelope: null, channels: [], scenarios: [], baseline: null, proposed: null, latest_saga: await latestSaga(ctx), can_manage: ctx.has("allocation.manage"), can_approve: canApprovePerm(ctx) }, meta);
    const run = ctxRunner(ctx);
    const scenarios = await ctx.q<any>("SELECT s.*, u.name AS created_by_name FROM allocation_scenarios s LEFT JOIN users u ON u.id = s.created_by WHERE s.envelope_id = $1 ORDER BY s.updated_at DESC, s.created_at DESC", [env.id]);
    const base = await baselineFor(run, env.id);
    const proposed = (q.proposed ? scenarios.find((s) => s.id === q.proposed) : null) ?? scenarios.find((s) => ["awaiting_approval", "evaluated", "draft"].includes(s.state) && s.id !== base?.id) ?? null;
    const { stats, start, end } = await channelStats(ctx, env, today);
    const plan = await activePlanFor(run, env);
    const aov = BigInt(String(proposed?.assumptions?.aov_minor ?? base?.assumptions?.aov_minor ?? plan?.assumptions?.aov_minor ?? "0"));
    const capacity = (proposed ?? base)?.assumptions?.sales_capacity_customers ?? null;
    const fBase = base ? forecastFor(vecOf(base.vector), stats, aov, Number(base.assumptions?.uncertainty_pct ?? DEFAULT_UNCERTAINTY), capacity === null ? null : Number(capacity), { start, end }) : null;
    const fProp = proposed ? forecastFor(vecOf(proposed.vector), stats, aov, Number(proposed.assumptions?.uncertainty_pct ?? DEFAULT_UNCERTAINTY), capacity === null ? null : Number(capacity), { start, end }) : null;
    const constraints = (proposed ?? base)?.constraints ?? {};
    const scope = await ctx.scopedAccountIds();
    const camps = await ctx.q<any>("SELECT a.provider, sum(e.daily_budget_minor)::text AS daily, count(*)::int AS n FROM ad_entities e JOIN ad_accounts a ON a.id = e.account_id AND a.tenant_id = e.tenant_id WHERE e.entity_type = 'campaign' AND e.delivery_status = 'active' AND e.daily_budget_minor IS NOT NULL AND ($1::text[] IS NULL OR e.account_id = ANY($1)) GROUP BY a.provider", [scope]);
    const totalSpend = stats.reduce((s, c) => s + BigInt(c.spend_minor), 0n);
    const channels = stats.map((st) => {
      const cur = base ? vecOf(base.vector)[st.provider] : null;
      const prop = proposed ? vecOf(proposed.vector)[st.provider] : null;
      const c = camps.find((x) => x.provider === st.provider);
      return {
        ...st,
        spend_share: totalSpend > 0n ? Number(st.spend_minor) / Number(totalSpend) : null,
        current_minor: cur?.toString() ?? null,
        proposed_minor: prop?.toString() ?? null,
        delta_minor: cur !== null && prop !== null ? (prop - cur).toString() : null,
        min_minor: constraints.min?.[st.provider] ?? null,
        max_minor: constraints.max?.[st.provider] ?? null,
        locked: constraints.locked?.[st.provider] !== undefined,
        active_daily_budget_minor: c ? minor(c.daily) : "0",
        active_campaigns: c ? Number(c.n) : 0,
        forecast_current: fBase?.by_channel.find((x) => x.provider === st.provider)?.new_customers ?? null,
        forecast_proposed: fProp?.by_channel.find((x) => x.provider === st.provider)?.new_customers ?? null
      };
    });
    const testReserve = constraints.test_reserve_minor ? String(constraints.test_reserve_minor) : null;
    return sendOk(reply, {
      period: { start, end, key: ymd(env.period_start)!.slice(0, 7) },
      envelope: envelopeView(env, today),
      plan: plan ? { id: plan.id, name: plan.name, gate_reason: planGate(plan) } : { id: null, name: null, gate_reason: planGate(null) },
      channels,
      baseline: base ? { ...scenarioSummary(base), forecast: fBase } : null,
      proposed: proposed ? { ...scenarioSummary(proposed), forecast: fProp, validation_errors: validationErrors(vecOf(proposed.vector), proposed.constraints, BigInt(env.ceiling_minor)) } : null,
      forecast_change_mid: fBase && fProp && fBase.new_customers.mid > 0 ? fProp.new_customers.mid / fBase.new_customers.mid - 1 : null,
      scenarios: scenarios.map(scenarioSummary),
      test_reserve_minor: testReserve,
      test_reserve_share: testReserve && Number(env.ceiling_minor) ? Number(testReserve) / Number(env.ceiling_minor) : null,
      latest_saga: await latestSaga(ctx),
      approvers: await approvers(ctx, proposed?.created_by ?? null),
      can_manage: ctx.has("allocation.manage"),
      can_approve: canApprovePerm(ctx),
      full_scope: scope === null
    }, meta);
  });

  async function latestSaga(ctx: Ctx) {
    const p = (await ctx.q<any>("SELECT id FROM action_plans WHERE saga = true AND kind = 'REALLOCATE_BUDGET' ORDER BY created_at DESC, id DESC LIMIT 1"))[0];
    if (!p) return null;
    const plan = await planWithOps(ctx, p.id);
    const scn = plan?.proposal_id ? (await ctx.q<any>("SELECT id, name FROM allocation_scenarios WHERE id = $1", [plan.proposal_id]))[0] : null;
    return plan ? { ...plan, scenario: scn ? { id: scn.id, name: scn.name } : null } : null;
  }

  app.get("/api/v1/allocation-scenarios/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("allocation.read");
    const { id } = req.params as { id: string };
    const s = await loadScenario(ctx, id);
    const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE id = $1", [s.envelope_id]))[0];
    if (!env) throw new DomainError("NOT_FOUND", "Phương án không gắn envelope ngân sách");
    const today = localDate(ctx.now(), ctx.tenant.timezone);
    const run = ctxRunner(ctx);
    const baseId = s.assumptions?.base_scenario_id as string | undefined;
    const base = (baseId && baseId !== s.id ? (await ctx.q<any>("SELECT s.*, u.name AS created_by_name FROM allocation_scenarios s LEFT JOIN users u ON u.id = s.created_by WHERE s.id = $1", [baseId]))[0] : null) ?? (await baselineFor(run, env.id, s.id)) ?? (["approved", "verified"].includes(s.state) ? s : null);
    const others = await ctx.q<any>("SELECT s.*, u.name AS created_by_name FROM allocation_scenarios s LEFT JOIN users u ON u.id = s.created_by WHERE s.envelope_id = $1 AND s.id <> $2 AND ($3::text IS NULL OR s.id <> $3) AND s.state NOT IN ('superseded','rejected') ORDER BY s.updated_at DESC LIMIT 3", [env.id, s.id, base?.id ?? null]);
    const { stats, start, end } = await channelStats(ctx, env, today);
    const plan = await activePlanFor(run, env);
    const aov = BigInt(String(s.assumptions?.aov_minor ?? plan?.assumptions?.aov_minor ?? "0"));
    const capacity = s.assumptions?.sales_capacity_customers !== undefined ? Number(s.assumptions.sales_capacity_customers) : null;
    const fc = (x: any) => forecastFor(vecOf(x.vector), stats, aov, Number(x.assumptions?.uncertainty_pct ?? DEFAULT_UNCERTAINTY), capacity, { start, end });
    const scope = await ctx.scopedAccountIds();
    const preview = base ? await planOperations(run, { vector: vecOf(s.vector), base: vecOf(base.vector), baseName: base.name, periodEnd: ymd(env.period_end)!, today, nowIso: ctx.nowIso(), scopeAccounts: scope }) : null;
    const errors = validationErrors(vecOf(s.vector), s.constraints, BigInt(env.ceiling_minor));
    const warnings: string[] = [];
    for (const st of stats) if (vecOf(s.vector)[st.provider] < BigInt(st.spend_minor)) warnings.push(`${chLabel(st.provider)}: phân bổ ${fm(vecOf(s.vector)[st.provider])} thấp hơn số đã chi trong kỳ ${fm(st.spend_minor)}`);
    const approvals = await ctx.q<any>("SELECT a.id, a.decision, a.reason, a.payload_hash, a.revoked, a.created_at, u.name AS actor_name FROM approvals a LEFT JOIN users u ON u.id = a.actor_id WHERE a.proposal_type = 'allocation' AND a.proposal_id = $1 ORDER BY a.created_at DESC", [id]);
    const actionPlan = await planWithOps(ctx, s.action_plan_id ?? (await ctx.q<any>("SELECT id FROM action_plans WHERE proposal_id = $1 ORDER BY created_at DESC LIMIT 1", [id]))[0]?.id ?? null);
    const trail = await ctx.q<any>("SELECT action, summary, actor_name, occurred_at FROM audit_events WHERE object_type = 'allocation_scenario' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 30", [id]);
    const capClaims = await ctx.q<{ subject: string; value: string }>("SELECT subject, value FROM knowledge_claims WHERE claim_key LIKE 'capacity.sales.%' AND verification = 'verified' AND valid_from <= $2 AND (valid_until IS NULL OR valid_until >= $1)", [ymd(env.period_start), ymd(env.period_end)]);
    const products = await ctx.q<any>("SELECT id, name, capacity_daily, inventory FROM products WHERE status = 'active' ORDER BY name");
    const forecast = fc(s);
    const sentOps = actionPlan ? actionPlan.operations.filter((o) => o.state !== "QUEUED" && o.state !== "CANCELLED").length : 0;
    const manage = ctx.has("allocation.manage");
    const full = scope === null;
    const gate = planGate(plan);
    const reasons = {
      edit: !manage ? "Bạn không có quyền điều phối ngân sách" : !full ? "Cần phạm vi toàn doanh nghiệp" : !EDITABLE.includes(s.state) ? `Phương án ở trạng thái ${SCN_STATE_LABEL[s.state]}, tạo phương án mới để thay đổi` : sentOps > 0 ? "Đã có thao tác gửi tới nền tảng, tạo phương án mới để thay đổi" : null,
      create: !manage ? "Bạn không có quyền điều phối ngân sách" : !full ? "Cần phạm vi toàn doanh nghiệp" : null,
      simulate: !manage ? "Bạn không có quyền điều phối ngân sách" : null,
      submit: !manage ? "Bạn không có quyền điều phối ngân sách" : !full ? "Cần phạm vi toàn doanh nghiệp" : s.state !== "evaluated" ? (s.state === "draft" ? "Cần mô phỏng (Kiểm tra) trước khi gửi duyệt" : `Phương án ở trạng thái ${SCN_STATE_LABEL[s.state]}`) : errors.length ? `Chưa đạt ràng buộc: ${errors.join("; ")}` : gate,
      approve: !canApprovePerm(ctx) ? "Cần quyền điều phối ngân sách và quyền duyệt" : !full ? "Cần phạm vi toàn doanh nghiệp" : s.state !== "awaiting_approval" ? `Phương án ở trạng thái ${SCN_STATE_LABEL[s.state]}` : ctx.tenant.four_eyes && s.created_by === ctx.user.id ? "Chính sách bốn mắt: bạn là người tạo phương án" : errors.length ? `Chưa đạt ràng buộc: ${errors.join("; ")}` : gate ?? (preview && preview.steps.length === 0 ? "Không có chiến dịch đủ điều kiện để áp dụng thay đổi" : null),
      reject: !canApprovePerm(ctx) ? "Cần quyền điều phối ngân sách và quyền duyệt" : s.state !== "awaiting_approval" ? "Chỉ từ chối phương án đang chờ duyệt" : null
    };
    return sendOk(reply, {
      scenario: { ...scenarioSummary(s), forecast },
      baseline: base ? { ...scenarioSummary(base), forecast: fc(base) } : null,
      compare: others.map((o) => ({ ...scenarioSummary(o), forecast: fc(o) })),
      envelope: envelopeView(env, today),
      plan: plan ? { id: plan.id, name: plan.name, gate_reason: gate } : { id: null, name: null, gate_reason: gate },
      channel_stats: stats,
      validation_errors: errors,
      warnings,
      capacity: { customers: capacity, verified_claims: capClaims, products: products.map((p) => ({ id: p.id, name: p.name, capacity_daily: p.capacity_daily, inventory: p.inventory })) },
      plan_preview: preview ? { ...preview, raw_steps: undefined } : null,
      approvals: approvals.map((a) => ({ id: a.id, decision: a.decision, reason: a.reason, actor_name: a.actor_name, revoked: a.revoked, created_at: iso(a.created_at), matches_current: a.payload_hash === s.payload_hash })),
      action_plan: actionPlan,
      audit: trail.map((t) => ({ action: t.action, summary: t.summary, actor_name: t.actor_name, at: iso(t.occurred_at) })),
      approvers: await approvers(ctx, s.created_by),
      action_reasons: reasons,
      four_eyes: ctx.tenant.four_eyes
    }, await ctx.meta());
  });

  // Tạo phương án mới (chưa áp dụng) từ thanh trượt
  app.post("/api/v1/allocation-scenarios", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("allocation.manage");
    return withIdempotency(req, reply, "POST /allocation-scenarios", async () => {
      const b = z.object({
        base_scenario_id: z.string().min(1).optional(),
        name: z.string().trim().min(3, "Tên phương án ít nhất 3 ký tự").max(120).optional(),
        vector: zVector,
        locked: zChannels.optional(),
        uncertainty_pct: z.number().min(0.05).max(0.5).optional(),
        note: z.string().max(500).optional()
      }).parse(req.body ?? {});
      await requireFullScope(ctx);
      const today = localDate(ctx.now(), ctx.tenant.timezone);
      let env: any;
      let base: any;
      if (b.base_scenario_id) {
        base = await loadScenario(ctx, b.base_scenario_id);
        env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE id = $1", [base.envelope_id]))[0];
      } else {
        env = await envelopeForDate(ctx, today);
        if (env) base = await baselineFor(ctxRunner(ctx), env.id);
      }
      if (!env) throw new DomainError("VALIDATION_FAILED", "Chưa có envelope ngân sách cho kỳ hiện tại");
      if (!base) throw new DomainError("VALIDATION_FAILED", "Chưa có phương án phân bổ hiện tại để làm gốc");
      const baseVec = vecOf(base.vector);
      const vector = vecOf(b.vector);
      const locked = Object.fromEntries((b.locked ?? []).map((ch) => [ch, baseVec[ch].toString()]));
      const ceiling = BigInt(env.ceiling_minor);
      const baseTotal = BigInt(String(base.constraints?.total_minor ?? env.ceiling_minor));
      const constraints = { total_minor: (baseTotal < ceiling ? baseTotal : ceiling).toString(), min: base.constraints?.min ?? {}, max: base.constraints?.max ?? {}, test_reserve_minor: base.constraints?.test_reserve_minor ?? "0", locked };
      const errors = validationErrors(vector, constraints, ceiling);
      if (errors.length) throw new DomainError("VALIDATION_FAILED", `Phân bổ chưa hợp lệ: ${errors.join("; ")}`, { details: { errors }, fieldErrors: { vector: errors.join("; ") } });
      const plan = await activePlanFor(ctxRunner(ctx), env);
      const assumptions = { ...(base.assumptions ?? {}), base_scenario_id: base.id, uncertainty_pct: b.uncertainty_pct ?? Number(base.assumptions?.uncertainty_pct ?? DEFAULT_UNCERTAINTY), note: base.assumptions?.note ?? "Dự báo theo khoảng, không phải cam kết", ...(b.note ? { user_note: b.note } : {}) };
      const id = newId("scn");
      const vjson = vecJson(vector);
      const hash = scenarioHash(vjson, constraints, 1);
      const name = b.name ?? `Phương án ${new Intl.DateTimeFormat("vi-VN", { timeZone: ctx.tenant.timezone, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(ctx.now())}`;
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO allocation_scenarios (id, tenant_id, plan_id, envelope_id, name, scenario_version, vector, constraints, assumptions, forecast_interval, payload_hash, state, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8,'{}'::jsonb,$9,'draft',$10,$11,$11)`,
          [id, ctx.tenant.id, plan?.id ?? base.plan_id ?? null, env.id, name, JSON.stringify(vjson), JSON.stringify(constraints), JSON.stringify(assumptions), hash, ctx.user.id, ctx.nowIso()]
        );
        await audit(q, ctx, { action: "allocation.scenario_created", object_type: "allocation_scenario", object_id: id, summary: `Tạo phương án ${name}: ${CHANNELS.map((ch) => `${chLabel(ch)} ${fm(vector[ch])}`).join(", ")} (chưa áp dụng)`, after_hash: hash });
      });
      return { status: 201, body: { data: { id, state: "draft", payload_hash: hash, base_scenario_id: base.id, applied: false }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Sửa phương án: hash mới, duyệt cũ mất hiệu lực, lệnh chưa gửi bị huỷ, quay về nháp (T36)
  app.patch("/api/v1/allocation-scenarios/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("allocation.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `PATCH /allocation-scenarios/${id}`, async () => {
      const b = z.object({ vector: zVector, locked: zChannels.optional(), name: z.string().trim().min(3).max(120).optional(), reason: z.string().trim().max(500).optional(), version: z.number().int() }).parse(req.body ?? {});
      await requireFullScope(ctx);
      const pre = await loadScenario(ctx, id);
      const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE id = $1", [pre.envelope_id]))[0];
      const baseId = pre.assumptions?.base_scenario_id as string | undefined;
      const base = (baseId ? (await ctx.q<any>("SELECT * FROM allocation_scenarios WHERE id = $1", [baseId]))[0] : null) ?? (await baselineFor(ctxRunner(ctx), pre.envelope_id, id));
      const out = await ctx.tx(async (q) => {
        const s = (await q.query<any>("SELECT * FROM allocation_scenarios WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!s) throw new DomainError("NOT_FOUND");
        if (s.version !== b.version) throw new DomainError("CONFLICT", "Phương án vừa được người khác cập nhật, vui lòng tải lại");
        if (!EDITABLE.includes(s.state)) throw new DomainError("CONFLICT", `Phương án ở trạng thái ${SCN_STATE_LABEL[s.state]}, tạo phương án mới để thay đổi`);
        const ops = s.action_plan_id ? (await q.query<{ id: string; state: string }>("SELECT id, state FROM action_operations WHERE plan_id = $1", [s.action_plan_id])).rows : [];
        if (ops.some((o) => o.state !== "QUEUED" && o.state !== "CANCELLED")) throw new DomainError("CONFLICT", "Đã có thao tác gửi tới nền tảng, không sửa được; tạo phương án mới");
        const lockedVals = base ? vecOf(base.vector) : vecOf(s.vector);
        const locked = b.locked ? Object.fromEntries(b.locked.map((ch) => [ch, lockedVals[ch].toString()])) : s.constraints?.locked ?? {};
        const constraints = { ...s.constraints, locked };
        const vector = vecOf(b.vector);
        const errors = validationErrors(vector, constraints, BigInt(env.ceiling_minor));
        if (errors.length) throw new DomainError("VALIDATION_FAILED", `Phân bổ chưa hợp lệ: ${errors.join("; ")}`, { details: { errors }, fieldErrors: { vector: errors.join("; ") } });
        const newVersion = s.scenario_version + 1;
        const vjson = vecJson(vector);
        const hash = scenarioHash(vjson, constraints, newVersion);
        const now = ctx.nowIso();
        const revoked = await q.query("UPDATE approvals SET revoked = true WHERE proposal_type = 'allocation' AND proposal_id = $1 AND decision = 'approve' AND revoked = false RETURNING id", [id]);
        let cancelled = 0;
        if (s.action_plan_id) {
          const c = await q.query("UPDATE action_operations SET state = 'CANCELLED', error_code = 'APPROVAL_INVALID', error_message = 'Phương án đã sửa sau khi duyệt, phê duyệt cũ mất hiệu lực', updated_at = $2, version = version + 1 WHERE plan_id = $1 AND state = 'QUEUED' RETURNING id", [s.action_plan_id, now]);
          cancelled = c.rows.length;
          if (cancelled) await q.query("UPDATE action_plans SET state = 'cancelled', summary = summary || $2::jsonb, updated_at = $3, version = version + 1 WHERE id = $1", [s.action_plan_id, JSON.stringify({ cancelled_reason: "Phương án đã sửa sau khi duyệt, lệnh chưa gửi bị huỷ" }), now]);
        }
        await q.query(
          "UPDATE allocation_scenarios SET vector = $2, constraints = $3, name = $4, scenario_version = $5, payload_hash = $6, state = 'draft', forecast_interval = '{}'::jsonb, action_plan_id = NULL, updated_at = $7, version = version + 1 WHERE id = $1",
          [id, JSON.stringify(vjson), JSON.stringify(constraints), b.name ?? s.name, newVersion, hash, now]
        );
        await audit(q, ctx, { action: "allocation.scenario_edited", object_type: "allocation_scenario", object_id: id, summary: `Sửa phân bổ (phiên bản ${newVersion})${b.reason ? `: ${b.reason}` : ""}; ${revoked.rows.length} phê duyệt mất hiệu lực${cancelled ? `, huỷ ${cancelled} lệnh chưa gửi` : ""}; cần mô phỏng và duyệt lại`, before_hash: s.payload_hash, after_hash: hash });
        return { id, state: "draft", scenario_version: newVersion, payload_hash: hash, approvals_revoked: revoked.rows.length, operations_cancelled: cancelled };
      });
      return { status: 200, body: { data: out, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Mô phỏng: dự báo khoảng + kiểm tra ràng buộc + năng lực; lưu khi phương án còn nháp/đã mô phỏng
  app.post("/api/v1/allocation-scenarios/:id/simulate", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("allocation.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /allocation-scenarios/${id}/simulate`, async () => {
      const b = z.object({ uncertainty_pct: z.number().min(0.05).max(0.5).optional(), version: z.number().int().optional() }).parse(req.body ?? {});
      const s = await loadScenario(ctx, id);
      const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE id = $1", [s.envelope_id]))[0];
      if (!env) throw new DomainError("VALIDATION_FAILED", "Phương án không gắn envelope ngân sách");
      const today = localDate(ctx.now(), ctx.tenant.timezone);
      const { stats, start, end } = await channelStats(ctx, env, today);
      const plan = await activePlanFor(ctxRunner(ctx), env);
      const aov = BigInt(String(s.assumptions?.aov_minor ?? plan?.assumptions?.aov_minor ?? "0"));
      const margin = b.uncertainty_pct ?? Number(s.assumptions?.uncertainty_pct ?? DEFAULT_UNCERTAINTY);
      const capacity = s.assumptions?.sales_capacity_customers !== undefined ? Number(s.assumptions.sales_capacity_customers) : null;
      const forecast = { ...forecastFor(vecOf(s.vector), stats, aov, margin, capacity, { start, end }), computed_at: ctx.nowIso(), scenario_version: s.scenario_version };
      const errors = validationErrors(vecOf(s.vector), s.constraints, BigInt(env.ceiling_minor));
      const saveable = ["draft", "evaluated"].includes(s.state);
      let state = s.state;
      if (saveable) {
        state = errors.length ? "draft" : "evaluated";
        await ctx.tx(async (q) => {
          const cur = (await q.query<any>("SELECT version, state FROM allocation_scenarios WHERE id = $1 FOR UPDATE", [id])).rows[0];
          if (b.version !== undefined && cur.version !== b.version) throw new DomainError("CONFLICT", "Phương án vừa được cập nhật, vui lòng tải lại");
          await q.query("UPDATE allocation_scenarios SET forecast_interval = $2, assumptions = assumptions || $3::jsonb, state = $4, updated_at = $5, version = version + 1 WHERE id = $1", [id, JSON.stringify(forecast), JSON.stringify({ uncertainty_pct: margin }), state, ctx.nowIso()]);
          await audit(q, ctx, { action: "allocation.simulated", object_type: "allocation_scenario", object_id: id, summary: `Mô phỏng: khách mới ${forecast.new_customers.low} đến ${forecast.new_customers.high}, doanh thu ${fm(forecast.revenue_minor.low)} đến ${fm(forecast.revenue_minor.high)} (khoảng, không phải cam kết)${errors.length ? `; chưa đạt ràng buộc: ${errors.join("; ")}` : ""}` });
        });
      }
      return { status: 200, body: { data: { scenario_id: id, state, forecast, validation_errors: errors, mutated: saveable, applied: false }, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Gửi duyệt: giữ payload_hash của phiên bản phương án
  app.post("/api/v1/allocation-scenarios/:id/submit", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("allocation.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /allocation-scenarios/${id}/submit`, async () => {
      const b = z.object({ version: z.number().int().optional(), note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      await requireFullScope(ctx);
      const pre = await loadScenario(ctx, id);
      const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE id = $1", [pre.envelope_id]))[0];
      const gate = planGate(await activePlanFor(ctxRunner(ctx), env));
      if (gate) throw new DomainError("VALIDATION_FAILED", gate);
      const out = await ctx.tx(async (q) => {
        const s = (await q.query<any>("SELECT * FROM allocation_scenarios WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!s) throw new DomainError("NOT_FOUND");
        if (b.version !== undefined && s.version !== b.version) throw new DomainError("CONFLICT", "Phương án vừa được cập nhật, vui lòng tải lại");
        if (s.state !== "evaluated") throw new DomainError("CONFLICT", s.state === "draft" ? "Cần mô phỏng (Kiểm tra) trước khi gửi duyệt" : `Phương án ở trạng thái ${SCN_STATE_LABEL[s.state]}, không gửi duyệt được`);
        if (!s.forecast_interval?.method_vi || Number(s.forecast_interval?.scenario_version ?? -1) !== s.scenario_version) throw new DomainError("VALIDATION_FAILED", "Dự báo chưa ứng với phiên bản phương án hiện tại, cần mô phỏng lại");
        const errors = validationErrors(vecOf(s.vector), s.constraints, BigInt(env.ceiling_minor));
        if (errors.length) throw new DomainError("VALIDATION_FAILED", `Phân bổ chưa hợp lệ: ${errors.join("; ")}`, { details: { errors } });
        const hash = scenarioHash(vecJson(vecOf(s.vector)), s.constraints, s.scenario_version);
        await q.query("UPDATE allocation_scenarios SET state = 'awaiting_approval', payload_hash = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, hash, ctx.nowIso()]);
        await audit(q, ctx, { action: "allocation.submitted", object_type: "allocation_scenario", object_id: id, summary: `Gửi duyệt phương án ${s.name} phiên bản ${s.scenario_version} (payload ${hash.slice(0, 12)})${b.note ? `: ${b.note}` : ""}`, after_hash: hash });
        await outbox(q, ctx, "allocation.submitted", id, { id, payload_hash: hash });
        return { id, state: "awaiting_approval", payload_hash: hash, scenario_version: s.scenario_version };
      });
      return { status: 200, body: { data: out, meta: await ctx.meta() } };
    }, { required: true });
  });

  // Duyệt: bốn mắt, khớp payload_hash, tạo saga qua gateway (giảm trước tăng sau)
  app.post("/api/v1/allocation-scenarios/:id/approve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("allocation.manage");
    if (!canApprovePerm(ctx)) throw new DomainError("TENANT_FORBIDDEN", "Duyệt phân bổ cần quyền duyệt đề xuất hoặc duyệt KPI", { details: { missing_permission: "recommendation.approve" } });
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /allocation-scenarios/${id}/approve`, async () => {
      const b = z.object({ payload_hash: z.string().min(16), reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      await requireFullScope(ctx);
      const pre = await loadScenario(ctx, id);
      if (ctx.tenant.four_eyes && pre.created_by === ctx.user.id) throw new DomainError("SELF_APPROVAL_FORBIDDEN", "Chính sách bốn mắt: người tạo phương án không được tự duyệt");
      const env = (await ctx.q<any>("SELECT * FROM budget_envelopes WHERE id = $1", [pre.envelope_id]))[0];
      const gate = planGate(await activePlanFor(ctxRunner(ctx), env));
      if (gate) throw new DomainError("VALIDATION_FAILED", gate);
      const today = localDate(ctx.now(), ctx.tenant.timezone);
      const baseId = pre.assumptions?.base_scenario_id as string | undefined;
      const base = (baseId && baseId !== id ? (await ctx.q<any>("SELECT * FROM allocation_scenarios WHERE id = $1", [baseId]))[0] : null) ?? (await baselineFor(ctxRunner(ctx), pre.envelope_id, id));
      if (!base) throw new DomainError("VALIDATION_FAILED", "Không xác định được phương án hiện tại để tính chênh lệch");
      const out = await ctx.tx(async (q) => {
        const run: Runner = async (sql, params) => (await q.query(sql, params)).rows as any[];
        const s = (await q.query<any>("SELECT * FROM allocation_scenarios WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!s) throw new DomainError("NOT_FOUND");
        if (s.state !== "awaiting_approval") throw new DomainError("CONFLICT", `Phương án ở trạng thái ${SCN_STATE_LABEL[s.state]}, không duyệt được`);
        if (s.payload_hash !== b.payload_hash) throw new DomainError("APPROVAL_INVALID", "Phương án đã thay đổi sau khi gửi duyệt, vui lòng tải lại và duyệt phiên bản mới");
        const errors = validationErrors(vecOf(s.vector), s.constraints, BigInt(env.ceiling_minor));
        if (errors.length) throw new DomainError("VALIDATION_FAILED", `Phân bổ chưa hợp lệ: ${errors.join("; ")}`);
        const preview = await planOperations(run, { vector: vecOf(s.vector), base: vecOf(base.vector), baseName: base.name, periodEnd: ymd(env.period_end)!, today, nowIso: ctx.nowIso(), scopeAccounts: null });
        if (!preview.raw_steps.length) throw new DomainError("CAPABILITY_UNAVAILABLE", `Không có chiến dịch đủ điều kiện để áp dụng: ${preview.ineligible.map((x) => `${x.name} (${x.reason})`).join("; ") || "phân bổ không đổi so với hiện tại"}`, { details: { ineligible: preview.ineligible } });
        const approvalId = newId("apv");
        const ins = await q.query("INSERT INTO approvals (id, tenant_id, proposal_type, proposal_id, payload_hash, actor_id, decision, reason, expires_at, revoked, created_at) VALUES ($1,$2,'allocation',$3,$4,$5,'approve',$6,$7,false,$8) ON CONFLICT DO NOTHING RETURNING id", [approvalId, ctx.tenant.id, id, s.payload_hash, ctx.user.id, b.reason ?? null, new Date(ctx.now().getTime() + 24 * 3_600_000).toISOString(), ctx.nowIso()]);
        if (!ins.rows.length) throw new DomainError("CONFLICT", "Phương án đã được duyệt");
        const corr = `corr_${id}_v${s.scenario_version}`;
        await audit(q, ctx, { action: "allocation.approved", object_type: "allocation_scenario", object_id: id, summary: `Duyệt phương án ${s.name} phiên bản ${s.scenario_version} (payload ${s.payload_hash.slice(0, 12)})${b.reason ? `: ${b.reason}` : ""}`, after_hash: s.payload_hash, correlation_id: corr });
        const plan = await createActionPlan(q, {
          tenant_id: ctx.tenant.id,
          actor_id: ctx.user.id,
          actor_name: ctx.user.name,
          actor_kind: "human",
          kind: "REALLOCATE_BUDGET",
          title: `Điều phối ngân sách: ${s.name}`,
          proposal_id: id,
          approval_id: approvalId,
          idempotency_key: `alloc:${id}:${s.payload_hash}`,
          correlation_id: corr,
          request_id: ctx.requestId,
          saga: true,
          operations: preview.raw_steps.map((st) => ({ target_id: st.target_id, op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: st.before_minor.toString() }, desired: { daily_budget_minor: st.after_minor.toString() }, expected_config_version: st.config_version })),
          now: ctx.nowIso()
        });
        await q.query("UPDATE action_plans SET summary = summary || $2::jsonb WHERE id = $1", [plan.plan_id, JSON.stringify({ allocation_assumption: preview.assumption_vi, unapplied: preview.channels.filter((c) => c.unapplied_daily_delta_minor !== "0"), ineligible: preview.ineligible.map((x) => ({ target_id: x.target_id, reason: x.reason })) })]);
        await q.query("UPDATE allocation_scenarios SET state = 'executing', action_plan_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [id, plan.plan_id, ctx.nowIso()]);
        await outbox(q, ctx, "approval.granted", id, { approval_id: approvalId, proposal_type: "allocation" }, corr);
        return { scenario_id: id, decision: "approve", approval_id: approvalId, operation_id: plan.plan_id, state: "QUEUED", next_step: "REVALIDATE_AND_EXECUTE", saga: true, operations: plan.operations, steps: preview.steps, ineligible: preview.ineligible, channels: preview.channels, assumption_vi: preview.assumption_vi };
      });
      return { status: 202, body: { data: out, meta: await ctx.meta() } };
    }, { required: true });
  });

  app.post("/api/v1/allocation-scenarios/:id/reject", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("allocation.manage");
    if (!canApprovePerm(ctx)) throw new DomainError("TENANT_FORBIDDEN", "Cần quyền duyệt đề xuất hoặc duyệt KPI");
    const { id } = req.params as { id: string };
    return withIdempotency(req, reply, `POST /allocation-scenarios/${id}/reject`, async () => {
      const b = z.object({ payload_hash: z.string().min(16), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      const out = await ctx.tx(async (q) => {
        const s = (await q.query<any>("SELECT * FROM allocation_scenarios WHERE id = $1 FOR UPDATE", [id])).rows[0];
        if (!s) throw new DomainError("NOT_FOUND");
        if (s.state !== "awaiting_approval") throw new DomainError("CONFLICT", "Chỉ từ chối phương án đang chờ duyệt");
        if (s.payload_hash !== b.payload_hash) throw new DomainError("APPROVAL_INVALID", "Phương án đã thay đổi, vui lòng tải lại");
        await q.query("INSERT INTO approvals (id, tenant_id, proposal_type, proposal_id, payload_hash, actor_id, decision, reason, expires_at, revoked, created_at) VALUES ($1,$2,'allocation',$3,$4,$5,'reject',$6,$7,false,$7)", [newId("apv"), ctx.tenant.id, id, s.payload_hash, ctx.user.id, b.reason, ctx.nowIso()]);
        await q.query("UPDATE allocation_scenarios SET state = 'rejected', updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        await audit(q, ctx, { action: "allocation.rejected", object_type: "allocation_scenario", object_id: id, summary: `Từ chối phương án ${s.name}: ${b.reason}` });
        return { id, state: "rejected" };
      });
      return { status: 200, body: { data: out, meta: await ctx.meta() } };
    }, { required: true });
  });
}
