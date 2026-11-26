import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, seedFixtures, type Db } from "@taki/db";
import { anchoredClock } from "@taki/domain";
import { DEMO_ANCHOR, T1 } from "@taki/test-fixtures";
import { createActionPlan, drainQueues, type RuntimeDeps } from "./index";

let db: Db;
let deps: RuntimeDeps;
const now = () => deps.clock.nowIso();

beforeAll(async () => {
  db = await openDb({});
  await seedFixtures(db);
  deps = { db, clock: anchoredClock(DEMO_ANCHOR), adapterConfig: { appMode: "demo", liveEnabled: { meta: false, tiktok: false, google: false } }, workerId: "test-worker" };
});
afterAll(async () => db?.close());

const plan = (key: string, ops: Parameters<typeof createActionPlan>[1]["operations"], extra: Partial<Parameters<typeof createActionPlan>[1]> = {}) =>
  db.tenantTx(T1, (q) => createActionPlan(q, { tenant_id: T1, actor_id: "usr_minhanh", actor_kind: "human", kind: "UPDATE_DAILY_BUDGET", title: "test", idempotency_key: key, correlation_id: `corr_${key}`, operations: ops, now: now(), ...extra }));

const opState = async (planId: string) => db.tq(T1, "SELECT target_id, state, error_code FROM action_operations WHERE plan_id = $1 ORDER BY seq", [planId]);

describe("Action gateway", () => {
  it("T32 lệnh timeout nhưng nền tảng đã áp dụng → đối soát rồi VERIFIED, không gửi lại", async () => {
    await drainQueues(deps);
    const [op] = await db.tq(T1, "SELECT state, attempts FROM action_operations WHERE id = 'op_timeout_applied'");
    expect(op.state).toBe("VERIFIED");
    expect(op.attempts).toBe(1);
    const [e] = await db.tq(T1, "SELECT daily_budget_minor, config_version FROM ad_entities WHERE id = 'cmp_gg_search_brand'");
    expect(String(e.daily_budget_minor)).toBe("250000");
    expect(e.config_version).toBe(11);
    const [p] = await db.tq(T1, "SELECT state FROM action_plans WHERE id = 'ap_timeout_applied'");
    expect(p.state).toBe("verified");
  });

  it("T29/T30 cùng key cùng body trả cùng plan; khác body → IDEMPOTENCY_CONFLICT", async () => {
    const ops = [{ target_id: "cmp_meta_hn_lead", op_kind: "UPDATE_DAILY_BUDGET" as const, before: { daily_budget_minor: "2000000" }, desired: { daily_budget_minor: "2100000" }, expected_config_version: 17 }];
    const a = await plan("idem_same", ops);
    const b = await plan("idem_same", ops);
    expect(b.plan_id).toBe(a.plan_id);
    expect(b.replayed).toBe(true);
    await expect(plan("idem_same", [{ ...ops[0], desired: { daily_budget_minor: "2500000" } }])).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    const n = await db.tq(T1, "SELECT count(*) AS n FROM action_plans WHERE idempotency_key = 'idem_same'");
    expect(Number(n[0].n)).toBe(1);
    await drainQueues(deps);
    expect((await opState(a.plan_id))[0].state).toBe("VERIFIED");
  });

  it("T28 tài khoản chỉ đọc bị chặn ở server", async () => {
    await expect(plan("ro", [{ target_id: "cmp_meta_rmk_all", op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: "300000" }, desired: { daily_budget_minor: "330000" }, expected_config_version: 4 }])).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
  });

  it("T50 đối tượng đang thử nghiệm bị khoá, trừ override có lý do", async () => {
    await expect(plan("exp", [{ target_id: "cmp_tt_main_hook", op_kind: "PAUSE_ENTITY", before: { status: "active" }, desired: { status: "paused" }, expected_config_version: 5 }])).rejects.toMatchObject({ code: "EXPERIMENT_LOCKED" });
  });

  it("T34 human edit sau proposal → STALE_CONFIGURATION, không gửi", async () => {
    const r = await plan("stale", [{ target_id: "cmp_meta_hcm_webinar", op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: "300000" }, desired: { daily_budget_minor: "320000" }, expected_config_version: 3 }]);
    await db.tq(T1, "UPDATE ad_entities SET config_version = 4 WHERE id = 'cmp_meta_hcm_webinar'");
    await drainQueues(deps);
    const [o] = await opState(r.plan_id);
    expect(o.state).toBe("BLOCKED");
    expect(o.error_code).toBe("STALE_CONFIGURATION");
  });

  it("T31 hai lệnh tranh cùng envelope: chỉ một lệnh được giữ chỗ", async () => {
    // Đặt envelope chỉ còn 300.000 khả dụng
    await db.tq(T1, "UPDATE budget_envelopes SET committed_forecast_minor = ceiling_minor - actual_spend_minor - safety_buffer_minor - reserved_minor - 300000 WHERE id = 'env_2026_11'");
    const a = await plan("race_a", [{ target_id: "cmp_meta_hcm_lead", op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: "600000" }, desired: { daily_budget_minor: "700000" }, expected_config_version: 9 }]);
    const b = await plan("race_b", [{ target_id: "cmp_gg_search_generic", op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: "500000" }, desired: { daily_budget_minor: "600000" }, expected_config_version: 8 }]);
    await drainQueues(deps);
    const states = [(await opState(a.plan_id))[0], (await opState(b.plan_id))[0]];
    expect(states.filter((s) => s.state === "VERIFIED")).toHaveLength(1);
    expect(states.filter((s) => s.error_code === "BUDGET_GUARD_REJECTED")).toHaveLength(1);
    const [env] = await db.tq(T1, "SELECT reserved_minor FROM budget_envelopes WHERE id = 'env_2026_11'");
    expect(String(env.reserved_minor)).toBe("0");
    await db.tq(T1, "UPDATE budget_envelopes SET committed_forecast_minor = 6050000 WHERE id = 'env_2026_11'");
  });

  it("T45 dừng khẩn cấp: lệnh tự động đã xếp hàng không được gửi; tạo lệnh tự động mới bị từ chối", async () => {
    const r = await plan("rule_job", [{ target_id: "cmp_meta_hn_rt", op_kind: "PAUSE_ENTITY", before: { status: "active" }, desired: { status: "paused" }, expected_config_version: 6 }], { actor_id: "rule:test", actor_kind: "rule", kind: "PAUSE_ENTITY" });
    await db.tq(T1, "UPDATE emergency_state SET automation_frozen = true, generation = generation + 1 WHERE tenant_id = $1", [T1]);
    await drainQueues(deps);
    const [o] = await opState(r.plan_id);
    expect(o.state).toBe("BLOCKED");
    expect(o.error_code).toBe("EMERGENCY_FREEZE");
    await expect(plan("rule_job_2", [{ target_id: "cmp_meta_hn_rt", op_kind: "PAUSE_ENTITY", before: { status: "active" }, desired: { status: "paused" }, expected_config_version: 6 }], { actor_id: "rule:test", actor_kind: "rule", kind: "PAUSE_ENTITY" })).rejects.toMatchObject({ code: "EMERGENCY_FREEZE" });
    await db.tq(T1, "UPDATE emergency_state SET automation_frozen = false WHERE tenant_id = $1", [T1]);
  });

  it("T40 saga: giảm Meta thành công, tăng Google bị từ chối → partial, giữ trạng thái thật", async () => {
    await db.system.query(`UPDATE demo_platform_state SET faults = '{"reject_increase":"permissions"}'::jsonb WHERE external_id = 'google-cmp-gg_search_generic'`);
    const [g] = await db.tq(T1, "SELECT daily_budget_minor, config_version FROM ad_entities WHERE id = 'cmp_gg_search_generic'");
    const [m] = await db.tq(T1, "SELECT daily_budget_minor, config_version FROM ad_entities WHERE id = 'cmp_meta_hn_rt'");
    const r = await plan("saga", [
      { target_id: "cmp_meta_hn_rt", op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: String(m.daily_budget_minor) }, desired: { daily_budget_minor: "300000" }, expected_config_version: m.config_version },
      { target_id: "cmp_gg_search_generic", op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: String(g.daily_budget_minor) }, desired: { daily_budget_minor: String(BigInt(g.daily_budget_minor) + 100000n) }, expected_config_version: g.config_version }
    ], { kind: "REALLOCATE_BUDGET", saga: true });
    await drainQueues(deps);
    const ops = await opState(r.plan_id);
    expect(ops.map((o) => o.state)).toEqual(["VERIFIED", "FAILED"]);
    const [p] = await db.tq(T1, "SELECT state, summary FROM action_plans WHERE id = $1", [r.plan_id]);
    expect(p.state).toBe("partial");
    expect(p.summary.message).toContain("Không tự rollback");
  });

  it("rate limit → xếp lại có backoff, không retry dồn", async () => {
    const r = await plan("rl", [{ target_id: "cmp_tt_main_offer", op_kind: "UPDATE_DAILY_BUDGET", before: { daily_budget_minor: "300000" }, desired: { daily_budget_minor: "320000" }, expected_config_version: 4 }]);
    await drainQueues(deps);
    const [o] = await opState(r.plan_id);
    expect(o.state).toBe("QUEUED");
    expect(o.error_code).toBe("PROVIDER_RATE_LIMITED");
  });

  it("audit truy nguyên theo correlation id", async () => {
    const rows = await db.tq(T1, "SELECT action FROM audit_events WHERE correlation_id = 'corr_ap_timeout_applied' ORDER BY occurred_at");
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["action.unknown", "action.verified"]));
  });
});
