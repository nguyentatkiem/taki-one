import { describe, expect, it } from "vitest";
import {
  add, aggregateRatio, allocateRevenue, availableInEnvelope, canPromoteLesson, checkApprovalForExecution, checkApprover, computeFinancialKpis,
  decideIdempotency, decideReservation, decomposeGoal, dedupeOrders, delta, describeBudgetChange, divideMoney, evaluateExperiment, evaluatePolicy,
  evaluateQuality, evaluateRule, findControllerConflicts, formatMoneyShort, money, netRevenue, orderSagaSteps, parseGoalText, stateAfterExecute,
  stateAfterReconcile, sum, summarizeSaga, validateAlertTransition, validateAssignments, validatePolicyChange, validateRule, onAlertFired, localDate,
  canActivateGoalPlan, platformClaimedOverlap, validateAllocation, incrementalObligation
} from "./index";
import { hashPayload, redact, stableStringify } from "./hash";
import type { AutonomyPolicy, RuleDefinition } from "./index";

const NOW = new Date("2026-11-29T03:00:00Z");

describe("Tiền và công thức tài chính (fixture 04_NGHIEM_THU)", () => {
  it("fixture tổng ra đúng chi phí khách mới, lead đạt, ROAS nội bộ, đóng góp sau ads", () => {
    const k = computeFinancialKpis({
      spend_minor: 120_000_000n,
      revenue_net_minor: 600_000_000n,
      new_customers: 100,
      qualified_leads: 1000,
      contribution_before_ads_minor: 240_000_000n,
      revenue_attributed_minor: 600_000_000n,
      currency: "VND"
    });
    expect(k.cost_per_new_customer_minor).toBe(1_200_000n);
    expect(k.cost_per_qualified_lead_minor).toBe(120_000n);
    expect(k.roas_internal).toBe(5);
    expect(k.mer).toBe(5);
    expect(k.contribution_after_ads_minor).toBe(120_000_000n);
    // Không suy ra CAC đầy đủ khi chưa có chi phí ngoài ads
    expect(k.cac_full_minor).toBeNull();
    expect(k.cac_full_reason_na).toContain("ngoài quảng cáo");
  });

  it("T16 không cộng raw money khác currency", () => {
    expect(() => add(money(1000, "VND"), money(10, "USD"))).toThrow(/khác loại/);
    expect(() => sum([money(1, "VND"), money(1, "USD")], "VND")).toThrow();
  });

  it("T17 CTR tổng = tổng click / tổng hiển thị, không trung bình hàng", () => {
    const r = aggregateRatio([{ num: 10, den: 100 }, { num: 90, den: 10_000 }]);
    expect(r).toBeCloseTo(100 / 10_100, 10);
    expect(r).not.toBeCloseTo((0.1 + 0.009) / 2, 4);
  });

  it("T18 zero conversions → CPA N/A, không thành 0", () => {
    expect(divideMoney(money(5_000_000, "VND"), 0)).toBeNull();
    const k = computeFinancialKpis({ spend_minor: 5_000_000n, revenue_net_minor: 0n, new_customers: 0, qualified_leads: 0, contribution_before_ads_minor: null, currency: "VND" });
    expect(k.cost_per_new_customer_minor).toBeNull();
    expect(k.cost_per_qualified_lead_minor).toBeNull();
    expect(k.contribution_after_ads_minor).toBeNull();
  });

  it("định dạng tiền tiếng Việt", () => {
    expect(formatMoneyShort("120000000")).toBe("120 triệu");
    expect(formatMoneyShort("2200000")).toBe("2,2 triệu");
    expect(formatMoneyShort("120000")).toBe("120.000 đ");
    expect(formatMoneyShort(null)).toBe("N/A");
  });

  it("biến động chi tiêu tăng không tự tô xanh", () => {
    expect(delta(120, 100, "neutral").tone).toBe("neutral");
    expect(delta(80, 100, "down").tone).toBe("good");
    expect(delta(120, 100, "down").tone).toBe("bad");
  });

  it("T15 ngày địa phương Việt Nam khác ngày UTC", () => {
    expect(localDate("2026-11-28T18:30:00Z")).toBe("2026-11-29");
    expect(localDate("2026-11-28T16:59:00Z")).toBe("2026-11-28");
  });
});

describe("KPI và phân rã mục tiêu (S05, S25)", () => {
  const base = { revenue_target_minor: 720_000_000n, budget_ceiling_minor: 144_000_000n, aov_minor: 6_000_000n, close_rate: 0.1, contribution_margin: 0.4, retained_contribution_per_customer_minor: 1_200_000n, conversion_lag_days: 7, currency: "VND" };
  it("720 triệu / 6 triệu = 120 khách; 10% → 1200 lead đạt; 144 triệu / 1200 = 120.000đ", () => {
    const d = decomposeGoal(base);
    expect(d.required_new_customers).toBe(120);
    expect(d.required_qualified_leads).toBe(1200);
    expect(d.cost_per_qualified_lead_ceiling_minor).toBe(120_000n);
    expect(d.cpa_ceiling_minor).toBe(1_200_000n);
    expect(d.qualified_lead_cost_ceiling_from_cpa_minor).toBe(120_000n);
    expect(d.feasibility.feasible).toBe(true);
  });
  it("T27 CPA trần âm báo không khả thi", () => {
    const d = decomposeGoal({ ...base, retained_contribution_per_customer_minor: 5_000_000n });
    expect(d.cpa_ceiling_minor < 0n).toBe(true);
    expect(d.feasibility.feasible).toBe(false);
    expect(d.feasibility.issues.map((i) => i.code)).toContain("CPA_CEILING_NON_POSITIVE");
  });
  it("T25 KPI thiếu nguồn doanh thu không được active", () => {
    const r = canActivateGoalPlan({ has_revenue_source: false, has_new_customer_definition: true, has_period: true, has_budget: true, feasibility: { feasible: true, issues: [] }, approved: true });
    expect(r.ok).toBe(false);
    expect(r.reasons[0]).toContain("nguồn doanh thu");
  });
  it("parser nhập tự nhiên chỉ tạo nháp và liệt kê trường chưa rõ", () => {
    const p = parseGoalText("Tháng 12/2026 doanh thu 720 triệu, ngân sách 144 triệu, giá bán 6 triệu, tỷ lệ chốt 10%");
    expect(p.understood.revenue_target_minor).toBe("720000000");
    expect(p.understood.budget_ceiling_minor).toBe("144000000");
    expect(p.understood.aov_minor).toBe("6000000");
    expect(p.understood.close_rate).toBe("0.1");
    expect(p.unclear.some((u) => u.includes("Nguồn doanh thu"))).toBe(true);
  });
});

describe("Phê duyệt gắn payload hash (S13, S26)", () => {
  const payload = { kind: "UPDATE_DAILY_BUDGET", target_id: "c1", before: { daily_budget_minor: "2000000" }, after: { daily_budget_minor: "2200000" }, expected_config_version: 17, evidence_snapshot_id: "s", policy_version: 4 };
  const h = hashPayload(payload);
  it("hash ổn định không phụ thuộc thứ tự khoá", () => {
    expect(hashPayload({ ...payload, after: { daily_budget_minor: "2200000" } })).toBe(h);
    expect(stableStringify({ b: 1, a: 2 })).toBe(stableStringify({ a: 2, b: 1 }));
  });
  it("T36 đổi after sau duyệt → hash mismatch, không execute", () => {
    const changed = hashPayload({ ...payload, after: { daily_budget_minor: "2500000" } });
    const r = checkApprovalForExecution({ current_payload_hash: changed, approval: { payload_hash: h, actor_id: "u", decision: "approve", expires_at: "2026-12-01T00:00:00Z", revoked: false }, now: NOW, current_config_version: 17, expected_config_version: 17 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("APPROVAL_INVALID");
  });
  it("T35 approval hết hạn không execute", () => {
    const r = checkApprovalForExecution({ current_payload_hash: h, approval: { payload_hash: h, actor_id: "u", decision: "approve", expires_at: "2026-11-29T02:00:00Z", revoked: false }, now: NOW, current_config_version: 17, expected_config_version: 17 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("APPROVAL_EXPIRED");
  });
  it("T34 human edit sau proposal → STALE_CONFIGURATION", () => {
    const r = checkApprovalForExecution({ current_payload_hash: h, approval: { payload_hash: h, actor_id: "u", decision: "approve", expires_at: "2026-12-01T00:00:00Z", revoked: false }, now: NOW, current_config_version: 18, expected_config_version: 17 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("STALE_CONFIGURATION");
  });
  it("T49 tự duyệt khi bật four-eyes bị chặn; T04 mất quyền bị chặn", () => {
    const base = { approver_id: "u1", proposer_id: "u1", four_eyes: true, approver_has_permission: true, approver_membership_active: true, proposal_state: "awaiting_approval" as const, proposal_expires_at: "2026-12-01T00:00:00Z", now: NOW, submitted_payload_hash: h, current_payload_hash: h };
    const a = checkApprover(base);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.code).toBe("SELF_APPROVAL_FORBIDDEN");
    const b = checkApprover({ ...base, proposer_id: "agent", approver_membership_active: false });
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.code).toBe("TENANT_FORBIDDEN");
    expect(checkApprover({ ...base, proposer_id: "agent" }).ok).toBe(true);
  });
  it("S26 ngân sách 2 triệu lên 2,2 triệu là +10%, delta 200.000/ngày", () => {
    const d = describeBudgetChange(2_000_000n, 2_200_000n);
    expect(d.delta_minor).toBe(200_000n);
    expect(d.pct).toBe(0.1);
    expect(d.note_vi).toContain("không cố định");
  });
});

describe("Ngân sách và giữ chỗ (T31, T33)", () => {
  const env = { ceiling_minor: 144_000_000n, actual_spend_minor: 120_000_000n, committed_forecast_minor: 18_000_000n, reserved_minor: 1_000_000n, safety_buffer_minor: 3_000_000n, currency: "VND", forecast_reliable: true };
  it("khả dụng = trần - chi - dự báo - đang giữ - đệm", () => {
    expect(availableInEnvelope(env)).toBe(2_000_000n);
  });
  it("hai lệnh tranh nhau: lệnh thứ hai bị từ chối khi phần khả dụng không đủ", () => {
    const first = decideReservation(env, 1_400_000n, "VND");
    expect(first.ok).toBe(true);
    const after = { ...env, reserved_minor: env.reserved_minor + 1_400_000n };
    const second = decideReservation(after, 1_400_000n, "VND");
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe("BUDGET_GUARD_REJECTED");
  });
  it("dự báo nghĩa vụ chi không tin cậy → chặn tăng tự động", () => {
    const r = decideReservation({ ...env, forecast_reliable: false }, 100n, "VND");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("DATA_NOT_READY");
  });
  it("nghĩa vụ chi bổ sung = delta/ngày × ngày còn lại", () => {
    expect(incrementalObligation(2_000_000n, 2_200_000n, 2)).toBe(400_000n);
    expect(incrementalObligation(2_000_000n, 1_800_000n, 2)).toBe(0n);
  });
});

describe("Chính sách tự động (S27)", () => {
  const policy: AutonomyPolicy = { version: 4, autonomy: "bounded", allowed_actions: ["UPDATE_DAILY_BUDGET", "PAUSE_ENTITY"], account_scope: ["a1"], max_daily_budget_minor: 5_000_000n, max_delta_pct: 0.3, max_cumulative_delta_pct: 0.5, cooldown_hours: 24, quiet_hours: { start: 23, end: 6 }, requires_approval: false, currency: "VND" };
  it("tăng 10% trong hạn mức được phép", () => {
    const r = evaluatePolicy({ policy, action: "UPDATE_DAILY_BUDGET", account_id: "a1", before_daily_minor: 2_000_000n, after_daily_minor: 2_200_000n, now: NOW, local_hour: 10, actor_kind: "rule" });
    expect(r.allowed).toBe(true);
  });
  it("vượt mức tăng tối đa, ngoài scope, cooldown, giờ yên lặng đều bị chặn", () => {
    const r = evaluatePolicy({ policy, action: "UPDATE_DAILY_BUDGET", account_id: "a2", before_daily_minor: 2_000_000n, after_daily_minor: 3_000_000n, last_change_at: "2026-11-29T00:00:00Z", now: NOW, local_hour: 23, actor_kind: "rule" });
    const codes = r.violations.map((v) => v.code);
    expect(codes).toEqual(expect.arrayContaining(["ACCOUNT_OUT_OF_SCOPE", "ABOVE_MAX_DELTA", "COOLDOWN", "QUIET_HOURS"]));
  });
  it("agent không được tự sửa max_daily_spend hay autonomy; allowed actions phải là tập con capability", () => {
    const r = validatePolicyChange({ actor_kind: "agent", changed_fields: ["max_daily_budget_minor", "autonomy"], creator_permissions: new Set(["automation.manage"]), creator_account_scope: null, new_policy: policy, capabilities: { a1: { update_budget: "supported", pause_entity: "unknown" } } });
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toContain("Agent không được tự sửa");
    expect(r.errors.join(" ")).toContain("pause_entity (unknown)");
  });
});

describe("Rule DSL (S14, T41, T43, T44)", () => {
  const def: RuleDefinition = {
    conditions: [
      { type: "metric", metric: "cost_per_qualified_lead", op: "lt", value: "120000", currency: "VND", window_days: 7 },
      { type: "data_fresh", max_age_hours: 6 },
      { type: "min_observations", metric: "qualified_leads", min: 30 },
      { type: "not_experiment_locked" }
    ],
    action: { kind: "UPDATE_DAILY_BUDGET", change_pct: 0.1 },
    cooldown_hours: 24,
    currency: "VND"
  };
  const ctx = { metrics: { cost_per_qualified_lead: 100000, qualified_leads: 60 }, metric_currency: "VND", data_age_hours: 2, conversion_age_days: 10, capacity_ratio: 0.5, experiment_locked: false };
  it("hợp lệ và would_act khi đủ dữ liệu", () => {
    expect(validateRule(def)).toEqual([]);
    expect(evaluateRule(def, ctx).result).toBe("would_act");
  });
  it("điều kiện true nhưng data gate failed → blocked", () => {
    expect(evaluateRule(def, { ...ctx, data_age_hours: 30 }).result).toBe("blocked");
    expect(evaluateRule(def, { ...ctx, experiment_locked: true }).result).toBe("blocked");
  });
  it("N/A không thay bằng 0 để kích hoạt", () => {
    expect(evaluateRule(def, { ...ctx, metrics: { cost_per_qualified_lead: null, qualified_leads: 60 } }).result).toBe("blocked");
  });
  it("không so tiền khác currency, không hardcode mức scale", () => {
    const bad: RuleDefinition = { ...def, conditions: [{ type: "metric", metric: "spend", op: "gt", value: "100", currency: "USD", window_days: 7 }], action: { kind: "UPDATE_DAILY_BUDGET" } };
    const errs = validateRule(bad);
    expect(errs.join(" ")).toContain("khác loại tiền tệ");
    expect(errs.join(" ")).toContain("cấu hình");
  });
  it("T41 hai rule cùng target là xung đột controller", () => {
    const c = findControllerConflicts([
      { id: "r1", mode: "active", targets: ["c1"], action: { kind: "UPDATE_DAILY_BUDGET", change_pct: 0.1 } },
      { id: "r2", mode: "shadow", targets: ["c1"], action: { kind: "UPDATE_DAILY_BUDGET", change_pct: -0.2 } }
    ]);
    expect(c).toEqual([{ target_id: "c1", controllers: ["rule:r1", "rule:r2"] }]);
  });
});

describe("Chất lượng dữ liệu (S08, T14)", () => {
  it("thiếu một ngày chi tiêu → partial, check completeness thất bại", () => {
    const r = evaluateQuality(
      { source_id: "g3", version: 2, max_freshness_hours: 6, min_completeness: 1, max_duplicate_ratio: 0.01, max_reconciliation_delta: 0.02 },
      { source_id: "g3", last_success_at: "2026-11-29T01:00:00Z", expected_days: ["2026-11-27", "2026-11-28"], present_days: ["2026-11-27"], duplicate_ratio: 0, reconciliation_delta: 0.01, schema_valid: true },
      NOW
    );
    expect(r.partial).toBe(true);
    expect(r.passed).toBe(false);
    expect(r.missing_days).toEqual(["2026-11-28"]);
  });
});

describe("Doanh thu và phân bổ (S11, T19, T20, T22)", () => {
  it("T19 một đơn hai nền tảng cùng nhận vẫn ghi một lần", () => {
    const orders = dedupeOrders([{ source: "crm", external_id: "o1", n: 1 }, { source: "crm", external_id: "o1", n: 2 }]);
    expect(orders).toHaveLength(1);
    const o = platformClaimedOverlap(600_000_000n, { meta: 342_000_000n, tiktok: 150_000_000n, google: 198_000_000n });
    expect(o.over_claim_minor).toBe(90_000_000n);
  });
  it("T20 refund đến muộn giảm net", () => {
    expect(netRevenue({ source: "crm", external_id: "o", gross_minor: 6_000_000n, discount_minor: 0n, refunded_minor: 6_000_000n, currency: "VND", state: "refunded" })).toBe(0n);
  });
  it("T22 đơn thiếu attribution nằm unmatched, không tự gán kênh thắng", () => {
    const r = allocateRevenue([{ id: "o1", net_minor: 6_000_000n }, { id: "o2", net_minor: 6_000_000n }], [{ order_id: "o1", touchpoint_id: "t", channel: "meta", weight: 1, model_version: "m1" }], "m1");
    expect(r.unmatched_order_ids).toEqual(["o2"]);
    expect(r.by_channel.meta).toBe(6_000_000n);
    expect(r.unallocated_minor).toBe(6_000_000n);
  });
  it("tổng trọng số mỗi đơn không vượt 1", () => {
    expect(validateAssignments([{ order_id: "o", touchpoint_id: "a", channel: "meta", weight: 0.7, model_version: "m" }, { order_id: "o", touchpoint_id: "b", channel: "google", weight: 0.5, model_version: "m" }]).ok).toBe(false);
  });
});

describe("Thử nghiệm và bài học (S18, T51, T53)", () => {
  const design = { design: "randomized" as const, min_conversions_per_variant: 30, min_exposures_per_variant: 1000, min_maturity_days: 7, alpha: 0.05 };
  it("mẫu B có hai conversion tốt hơn không tự gắn thắng khi chưa đạt sample plan", () => {
    const r = evaluateExperiment(design, { key: "A", exposures: 400, conversions: 1 }, { key: "B", exposures: 400, conversions: 3 }, { maturity_days: 3, contaminated: false, guardrail_breached: false, stopping_reached: false });
    expect(r.winner).toBeNull();
    expect(r.state).toBe("running");
  });
  it("bị can thiệp → contaminated", () => {
    expect(evaluateExperiment(design, { key: "A", exposures: 5000, conversions: 50 }, { key: "B", exposures: 5000, conversions: 90 }, { maturity_days: 10, contaminated: true, guardrail_breached: false, stopping_reached: true }).state).toBe("contaminated");
  });
  it("đủ mẫu, khác biệt rõ → concluded có winner", () => {
    const r = evaluateExperiment(design, { key: "A", exposures: 5000, conversions: 50 }, { key: "B", exposures: 5000, conversions: 110 }, { maturity_days: 10, contaminated: false, guardrail_breached: false, stopping_reached: true });
    expect(r.state).toBe("concluded");
    expect(r.winner).toBe("B");
  });
  it("agent không tự kích hoạt bài học", () => {
    expect(canPromoteLesson("validated", "active", "agent").ok).toBe(false);
    expect(canPromoteLesson("validated", "active", "human").ok).toBe(true);
    expect(canPromoteLesson("candidate", "active", "human").ok).toBe(false);
  });
});

describe("Cảnh báo (S12)", () => {
  it("cùng fingerprint lặp lại tăng count", () => {
    const existing = { fingerprint: "f", state: "open" as const, count: 1, first_seen: "2026-11-29T00:00:00Z", last_seen: "2026-11-29T00:00:00Z", snoozed_until: null };
    expect(onAlertFired(existing, "2026-11-29T01:00:00Z", 24)).toEqual({ action: "increment", count: 2 });
    expect(onAlertFired(null, "2026-11-29T01:00:00Z", 24)).toEqual({ action: "create" });
  });
  it("snooze phải có hạn, resolve cần lý do", () => {
    expect(validateAlertTransition("open", "snoozed", { now: NOW })).toContain("thời hạn");
    expect(validateAlertTransition("open", "resolved", { now: NOW, resolution_reason: "" })).toContain("lý do");
    expect(validateAlertTransition("open", "resolved", { now: NOW, resolution_reason: "Đã sửa pixel và đối soát lại" })).toBeNull();
  });
});

describe("Thực thi và saga (T32, T38, T39, T40)", () => {
  it("timeout là UNKNOWN; 200 chỉ là SUBMITTED", () => {
    expect(stateAfterExecute({ kind: "timeout" })).toBe("UNKNOWN");
    expect(stateAfterExecute({ kind: "accepted", receipt: "r" })).toBe("SUBMITTED");
    expect(stateAfterExecute({ kind: "accepted", receipt: "r", pending_review: true })).toBe("PENDING_REVIEW");
  });
  it("đối soát xác minh theo trạng thái thật trên nền tảng", () => {
    expect(stateAfterReconcile({ daily_budget_minor: "2200000" }, { daily_budget_minor: "2200000" }, 1)).toBe("VERIFIED");
    expect(stateAfterReconcile({ daily_budget_minor: "2000000" }, { daily_budget_minor: "2200000" }, 1)).toBe("RECONCILING");
    expect(stateAfterReconcile({ daily_budget_minor: "2000000" }, { daily_budget_minor: "2200000" }, 5)).toBe("MANUAL_REVIEW");
  });
  it("giảm Meta xong, tăng Google lỗi → partial, giảm chạy trước", () => {
    const steps = orderSagaSteps([
      { channel: "google", target_id: "g", before_minor: 1_000_000n, after_minor: 1_500_000n },
      { channel: "meta", target_id: "m", before_minor: 2_000_000n, after_minor: 1_500_000n }
    ]);
    expect(steps[0].channel).toBe("meta");
    const s = summarizeSaga(steps, { m: "verified", g: "failed" });
    expect(s.state).toBe("partial");
    expect(s.applied_delta_minor).toBe(-500_000n);
    expect(s.remaining_steps).toHaveLength(1);
  });
  it("phân bổ vượt envelope hoặc đổi kênh đang khoá bị từ chối", () => {
    const e = validateAllocation({ meta: 80n, tiktok: 40n, google: 30n }, { total_minor: 144n, min: { meta: 10n }, max: { tiktok: 35n }, locked: { google: 24n } });
    expect(e.length).toBe(3);
  });
});

describe("Idempotency và che secret (T07, T29, T30)", () => {
  it("cùng key cùng body replay; khác body conflict", () => {
    expect(decideIdempotency({ request_hash: "a", completed: true }, "a")).toEqual({ kind: "replay" });
    expect(decideIdempotency({ request_hash: "a", completed: true }, "b")).toEqual({ kind: "conflict" });
    expect(decideIdempotency(null, "a")).toEqual({ kind: "new" });
  });
  it("redact che token trong log", () => {
    const s = redact('{"access_token":"EAAB1234567890abcdef","password":"x1"} Authorization: Bearer ya29.abcdefghijklmno');
    expect(s).not.toContain("EAAB1234567890abcdef");
    expect(s).not.toContain("x1\"");
    expect(s).not.toContain("ya29.abcdefghijklmno");
  });
});
