/**
 * Nhóm E: S14 Quy tắc tự động, S27 Quyền tự động của AI, S31 Thực thi và dừng khẩn cấp, S18 Thử nghiệm và học tập.
 * Mỗi test chạy trên PGlite bộ nhớ riêng (createTestApp), worker chạy bằng t.drain().
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type Agent, type TestApp } from "./testkit";

const T1 = "tn_taki_demo";
let t: TestApp;
let minhanh: Agent; // marketing lead: automation.manage, emergency.freeze, experiment.manage, lesson.review
let khanh: Agent; // CEO + tenant admin: policy.approve, emergency.resume, emergency.pause_ads
let hoang: Agent; // media buyer: chỉ đọc tự động hoá
let seq = 0;
const key = (p: string) => `${p}-${String(++seq).padStart(4, "0")}-groupe`;

beforeAll(async () => {
  t = await createTestApp();
  minhanh = await t.login("minhanh@example.com");
  khanh = await t.login("nguyenkhanh@example.com", T1);
  hoang = await t.login("hoang@example.com");
});
afterAll(async () => t?.close());

const rows = (sql: string, params: unknown[] = []) => t.db.tq(T1, sql, params);

/** Quy tắc có điều kiện luôn đúng (chi tiêu > 1đ) trên một target, cùng data gate độ mới. */
function spendRule(name: string, target: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    conditions: [{ type: "metric", metric: "spend", op: "gt", value: "1", window_days: 7 }, { type: "data_fresh", max_age_hours: 6 }],
    action: { kind: "UPDATE_DAILY_BUDGET", change_pct: 0.1, max_delta_pct: 0.2 },
    targets: [target],
    cooldown_hours: 24,
    ...extra
  };
}

async function createRule(body: Record<string, unknown>): Promise<string> {
  const r = await minhanh.post("/api/v1/automation-rules", body, { "idempotency-key": key("rule") });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().data.id;
}
async function setMode(id: string, mode: string) {
  const v = (await rows("SELECT version FROM automation_rules WHERE id = $1", [id]))[0].version;
  return minhanh.patch(`/api/v1/automation-rules/${id}`, { version: v, mode, reason: "Bật theo kết quả chạy thử" }, { "idempotency-key": key("mode") });
}
const simulate = (id: string) => minhanh.post(`/api/v1/automation-rules/${id}/simulate`, {});
const run = (id: string, who: Agent = minhanh) => who.post(`/api/v1/automation-rules/${id}/run`, {}, { "idempotency-key": key("run") });

describe("S14 Quy tắc tự động", () => {
  it("danh sách: chế độ, lý do bị chặn, chính sách v4, xung đột tiềm ẩn trên cùng target", async () => {
    const r = await hoang.get("/api/v1/automation-rules");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.items).toHaveLength(4);
    const blocked = d.items.find((x: any) => x.id === "rule_tiktok_scale_creative");
    expect(blocked.mode).toBe("blocked");
    expect(blocked.blocked_reason).toContain("TikTok");
    expect(d.policy.policy_version).toBe(4);
    expect(d.catalog.metrics.map((m: any) => m.key)).toContain("cost_per_qualified_lead");
    // rule_cut_tiktok (shadow) và rule_tiktok_scale_creative (blocked) cùng điều khiển ngân sách cmp_tt_lead_form
    const c = d.conflicts.find((x: any) => x.target_id === "cmp_tt_lead_form");
    expect(c.controllers).toEqual(expect.arrayContaining(["rule:rule_cut_tiktok", "rule:rule_tiktok_scale_creative"]));
    expect(c.severity).toBe("potential");
    expect(d.can_manage).toBe(false);
  });

  it("tạo quy tắc: DSL allowlist, action phải trong chính sách, mặc định shadow, cần quyền automation.manage", async () => {
    const forbidden = await hoang.post("/api/v1/automation-rules", spendRule("Thử quyền", "cmp_meta_hcm_lead"), { "idempotency-key": key("rule") });
    expect(forbidden.statusCode).toBe(403);
    // Toán tử ngoài allowlist hoặc trường lạ (script) bị từ chối
    const badOp = await minhanh.post("/api/v1/automation-rules", { ...spendRule("Toán tử lạ", "cmp_meta_hcm_lead"), conditions: [{ type: "metric", metric: "spend", op: "contains", value: "1", window_days: 7 }] }, { "idempotency-key": key("rule") });
    expect(badOp.statusCode).toBe(422);
    const script = await minhanh.post("/api/v1/automation-rules", { ...spendRule("Script", "cmp_meta_hcm_lead"), conditions: [{ type: "metric", metric: "spend", op: "gt", value: "1", window_days: 7, expr: "process.exit()" }] }, { "idempotency-key": key("rule") });
    expect(script.statusCode).toBe(422);
    // SCALE_CREATIVE không nằm trong allowed_actions của chính sách v4
    const notAllowed = await minhanh.post("/api/v1/automation-rules", { ...spendRule("Nhân rộng", "cmp_meta_hcm_lead"), action: { kind: "SCALE_CREATIVE", change_pct: 0.1 } }, { "idempotency-key": key("rule") });
    expect(notAllowed.statusCode).toBe(422);
    expect(notAllowed.json().error.code).toBe("POLICY_REJECTED");
    // Mức đổi là cấu hình, vượt giới hạn 30%/lần của chính sách bị từ chối
    const tooBig = await minhanh.post("/api/v1/automation-rules", { ...spendRule("Tăng mạnh", "cmp_meta_hcm_lead"), action: { kind: "UPDATE_DAILY_BUDGET", change_pct: 0.5 } }, { "idempotency-key": key("rule") });
    expect(tooBig.statusCode).toBe(422);
    const id = await createRule(spendRule("Tăng ngân sách HCM Lead khi có chi tiêu", "cmp_meta_hcm_lead"));
    const [row] = await rows("SELECT mode, policy_id FROM automation_rules WHERE id = $1", [id]);
    expect(row.mode).toBe("shadow");
    expect(row.policy_id).toBe("pol_v4");
  });

  it("T43 chạy thử shadow: ghi would_act nhưng không tạo lệnh, không đổi cấu hình", async () => {
    const id = await createRule(spendRule("Shadow HCM Lead", "cmp_meta_hcm_lead"));
    const [before] = await rows("SELECT daily_budget_minor::text AS b, config_version FROM ad_entities WHERE id = 'cmp_meta_hcm_lead'");
    const jobsBefore = (await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs")).rows[0].n;
    const r = await simulate(id);
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.mutated).toBe(false);
    expect(d.results[0].result).toBe("would_act");
    expect(d.results[0].proposed.desired.daily_budget_minor).toBe("660000");
    expect(d.results[0].policy_check.allowed).toBe(true);
    const runs = await rows("SELECT mode, result, action_plan_id FROM rule_runs WHERE rule_id = $1", [id]);
    expect(runs).toEqual([{ mode: "shadow", result: "would_act", action_plan_id: null }]);
    expect(await rows("SELECT id FROM action_plans WHERE actor_id = $1", [`rule:${id}`])).toHaveLength(0);
    const [after] = await rows("SELECT daily_budget_minor::text AS b, config_version FROM ad_entities WHERE id = 'cmp_meta_hcm_lead'");
    expect(after).toEqual(before);
    expect((await t.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs")).rows[0].n).toBe(jobsBefore);
  });

  it("tiêu chí S14: điều kiện đúng nhưng data gate thất bại (TikTok lead form trễ) → blocked", async () => {
    // Quy tắc mẫu: nguồn src_tiktok_conv trễ hơn ngưỡng 12 giờ
    const fx = (await simulate("rule_tiktok_scale_creative")).json().data.results[0];
    expect(fx.result).toBe("blocked");
    expect(fx.reasons.join(" ")).toContain("TikTok · chuyển đổi lead form");
    // Điều kiện số liệu đúng (chi tiêu > 1) nhưng data gate fail → vẫn blocked
    const id = await createRule({ ...spendRule("TikTok lead form chi tiêu", "cmp_tt_lead_form"), action: { kind: "PAUSE_ENTITY" }, conditions: [{ type: "metric", metric: "spend", op: "gt", value: "1", window_days: 3 }, { type: "data_fresh", max_age_hours: 12 }] });
    const ev = (await simulate(id)).json().data.results[0];
    expect(ev.conditions.find((c: any) => c.type === "metric").passed).toBe(true);
    expect(ev.conditions.find((c: any) => c.type === "data_fresh").passed).toBe(false);
    expect(ev.result).toBe("blocked");
    expect(ev.proposed).toBeNull();
    // Quy tắc bị chặn không chạy thật được
    const r = await run("rule_tiktok_scale_creative");
    expect(r.statusCode).toBe(422);
    expect(await rows("SELECT id FROM action_plans WHERE actor_id = 'rule:rule_tiktok_scale_creative'")).toHaveLength(0);
  });

  it("bật quy tắc cần chính sách cho phép: target ngoài phạm vi v4 bị từ chối", async () => {
    const r = await setMode("rule_cut_tiktok", "active");
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe("POLICY_REJECTED");
    expect(r.json().error.message_vi).toContain("Ngoài phạm vi");
    // Chưa chạy thử lần nào thì chưa bật được
    const fresh = await createRule(spendRule("Chưa chạy thử", "cmp_meta_hcm_lead"));
    const r2 = await setMode(fresh, "canary");
    expect(r2.statusCode).toBe(422);
    expect(r2.json().error.message_vi).toContain("chạy thử");
  });

  it("T41 rule tăng và rule giảm cùng target: chỉ một controller; native Target CPA cũng là controller", async () => {
    const cut = await createRule({ ...spendRule("Giảm ngân sách HN Lead", "cmp_meta_hn_lead"), action: { kind: "UPDATE_DAILY_BUDGET", change_pct: -0.15 } });
    await simulate(cut);
    const r = await setMode(cut, "active");
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("CONFLICT");
    expect(JSON.stringify(r.json().error.details.conflicts)).toContain("rule:rule_scale_meta");
    const native = await createRule(spendRule("Tăng Search generic", "cmp_gg_search_generic"));
    await simulate(native);
    const n = await setMode(native, "canary");
    expect(n.statusCode).toBe(409);
    expect(JSON.stringify(n.json().error.details.conflicts)).toContain("native:Target CPA");
    // Tắt controller cũ thì quyền điều khiển chuyển sang rule mới (ownership registry)
    expect((await setMode("rule_scale_meta", "disabled")).statusCode).toBe(200);
    expect((await rows("SELECT automation_owner FROM ad_entities WHERE id = 'cmp_meta_hn_lead'"))[0].automation_owner).toBe("human");
    expect((await setMode(cut, "active")).statusCode).toBe(200);
    expect((await rows("SELECT automation_owner FROM ad_entities WHERE id = 'cmp_meta_hn_lead'"))[0].automation_owner).toBe(`rule:${cut}`);
    // Rule cũ giờ không bật lại được vì target đã có controller
    const back = await setMode("rule_scale_meta", "canary");
    expect(back.statusCode).toBe(409);
    expect((await setMode(cut, "disabled")).statusCode).toBe(200);
  });
});

describe("S14 chạy thật, S31 dừng khẩn cấp (T45, T47, T44)", () => {
  let ruleId: string;
  let planId: string;

  it("chạy thật: would_act tạo lệnh qua gateway (actor rule), chạy lặp trong ngày không nhân đôi", async () => {
    ruleId = await createRule(spendRule("Canary HCM Lead", "cmp_meta_hcm_lead"));
    expect((await simulate(ruleId)).statusCode).toBe(200);
    expect((await setMode(ruleId, "canary")).statusCode).toBe(200);
    expect((await run(ruleId, hoang)).statusCode).toBe(403);
    const r = await run(ruleId);
    expect(r.statusCode, r.body).toBe(202);
    const res = r.json().data.results[0];
    expect(res.result).toBe("acted");
    expect(res.plan_state).toBe("QUEUED");
    planId = res.action_plan_id;
    const [plan] = await rows("SELECT actor_kind, actor_id, idempotency_key, state, emergency_generation FROM action_plans WHERE id = $1", [planId]);
    expect(plan.actor_kind).toBe("rule");
    expect(plan.actor_id).toBe(`rule:${ruleId}`);
    expect(plan.idempotency_key).toMatch(new RegExp(`^rule:${ruleId}:cmp_meta_hcm_lead:\\d{4}-\\d{2}-\\d{2}$`));
    expect(plan.state).toBe("queued");
    expect(plan.emergency_generation).toBe(1);
    const again = await run(ruleId);
    expect(again.statusCode).toBe(200);
    expect(again.json().data.results[0].action_plan_id).toBe(planId);
    expect(again.json().data.results[0].replayed).toBe(true);
    expect(await rows("SELECT id FROM action_plans WHERE actor_id = $1", [`rule:${ruleId}`])).toHaveLength(1);
  });

  it("T45 dừng tự động: generation mới, job tự động cũ không gửi; lệnh đã gửi vẫn được đối soát", async () => {
    expect((await rows("SELECT state FROM action_operations WHERE id = 'op_timeout_applied'"))[0].state).toBe("UNKNOWN");
    const noReason = await minhanh.post("/api/v1/emergency-stops/freeze", { reason: "" }, { "idempotency-key": key("freeze") });
    expect(noReason.statusCode).toBe(422);
    expect((await hoang.post("/api/v1/emergency-stops/freeze", { reason: "Thử quyền" }, { "idempotency-key": key("freeze") })).statusCode).toBe(403);
    const f = await minhanh.post("/api/v1/emergency-stops/freeze", { reason: "Nghi ngờ dữ liệu chi tiêu sai" }, { "idempotency-key": key("freeze") });
    expect(f.statusCode, f.body).toBe(200);
    expect(f.json().data.generation).toBe(2);
    expect(f.json().data.blocked_pending).toBeGreaterThanOrEqual(1);
    const audits = await rows("SELECT action FROM audit_events WHERE action = 'emergency.freeze_enabled'");
    expect(audits).toHaveLength(1);
    expect(await rows("SELECT topic FROM outbox_events WHERE topic = 'emergency.freeze_enabled'")).toHaveLength(1);
    const [budgetBefore] = await rows("SELECT daily_budget_minor::text AS b FROM ad_entities WHERE id = 'cmp_meta_hcm_lead'");
    await t.drain();
    const [op] = await rows("SELECT state, error_code, attempts FROM action_operations WHERE plan_id = $1", [planId]);
    expect(op.state).toBe("BLOCKED");
    expect(op.error_code).toBe("EMERGENCY_FREEZE");
    expect(op.attempts).toBe(0);
    expect((await rows("SELECT daily_budget_minor::text AS b FROM ad_entities WHERE id = 'cmp_meta_hcm_lead'"))[0]).toEqual(budgetBefore);
    // Lệnh đã gửi trước đó (timeout) vẫn được đối soát và xác minh, không gửi lại
    const [timeoutOp] = await rows("SELECT state, attempts FROM action_operations WHERE id = 'op_timeout_applied'");
    expect(timeoutOp.state).toBe("VERIFIED");
    expect(timeoutOp.attempts).toBe(1);
    // Không tạo lệnh tự động mới khi đang dừng
    const blockedRun = await run(ruleId);
    expect(blockedRun.statusCode).toBe(409);
    expect(blockedRun.json().error.code).toBe("EMERGENCY_FREEZE");
    const ops = await minhanh.get(`/api/v1/operations?plan=${planId}`);
    expect(ops.json().data.emergency.automation_frozen).toBe(true);
    expect(ops.json().data.selected.state).toBe("blocked");
    expect(ops.json().data.selected.stale_generation).toBe(true);
  });

  it("T47 mở lại cần quyền riêng, kiểm tra lại chính sách và dữ liệu, liệt kê cảnh báo", async () => {
    expect((await minhanh.post("/api/v1/emergency-stops/resume", { reason: "Đã kiểm tra xong dữ liệu" }, { "idempotency-key": key("resume") })).statusCode).toBe(403);
    const st = (await khanh.get("/api/v1/emergency-stops")).json().data;
    expect(st.automation_frozen).toBe(true);
    expect(st.history[0].action).toBe("emergency.freeze_enabled");
    expect(st.resume_checks.warnings.map((w: any) => w.key)).toEqual(expect.arrayContaining(["source:src_tiktok_conv", "finding:qf_tt_conv_stale"]));
    const noAck = await khanh.post("/api/v1/emergency-stops/resume", { reason: "Đã kiểm tra xong dữ liệu" }, { "idempotency-key": key("resume") });
    expect(noAck.statusCode).toBe(422);
    expect(noAck.json().error.code).toBe("DATA_NOT_READY");
    expect(noAck.json().error.details.warnings.length).toBeGreaterThan(0);
    const ok = await khanh.post("/api/v1/emergency-stops/resume", { reason: "Đã kiểm tra xong dữ liệu", acknowledge_warnings: true }, { "idempotency-key": key("resume") });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.automation_frozen).toBe(false);
    expect(ok.json().data.generation).toBe(2);
    expect(ok.json().data.policy.policy_version).toBe(4);
    // Lệnh tự động cũ vẫn bị chặn, không gửi lại sau khi mở
    await t.drain();
    expect((await rows("SELECT state FROM action_operations WHERE plan_id = $1", [planId]))[0].state).toBe("BLOCKED");
    expect((await khanh.post("/api/v1/emergency-stops/resume", { reason: "Mở lại lần nữa", acknowledge_warnings: true }, { "idempotency-key": key("resume") })).statusCode).toBe(409);
  });

  it("T44 dữ liệu cũ khi lệnh của quy tắc đang chờ: kiểm tra lại trước khi gửi và chặn", async () => {
    const id = await createRule(spendRule("Canary HCM Webinar", "cmp_meta_hcm_webinar"));
    await simulate(id);
    expect((await setMode(id, "canary")).statusCode).toBe(200);
    const r = await run(id);
    expect(r.statusCode, r.body).toBe(202);
    const pid = r.json().data.results[0].action_plan_id;
    const [plan] = await rows("SELECT emergency_generation, summary FROM action_plans WHERE id = $1", [pid]);
    expect(plan.emergency_generation).toBe(2);
    expect(plan.summary.depends_on_sources).toContain("src_meta");
    // Nguồn Meta trễ trước khi worker gửi
    await rows("UPDATE data_sources SET status = 'delayed', watermark = '2026-11-28T00:00:00Z' WHERE id = 'src_meta'");
    const again = await run(id);
    expect(again.statusCode).toBe(200);
    expect(again.json().data.revalidated_queue[0].blocked).toBe(true);
    expect(again.json().data.results[0].result).toBe("blocked");
    await t.drain();
    const [op] = await rows("SELECT state, error_code FROM action_operations WHERE plan_id = $1", [pid]);
    expect(op.state).toBe("BLOCKED");
    expect(op.error_code).toBe("DATA_NOT_READY");
    expect((await rows("SELECT daily_budget_minor::text AS b FROM ad_entities WHERE id = 'cmp_meta_hcm_webinar'"))[0].b).toBe("300000");
    expect((await rows("SELECT state FROM action_plans WHERE id = $1", [pid]))[0].state).toBe("blocked");
    // Tiêu chí S14 ở chế độ chạy thật: data gate fail → blocked, không có lệnh mới
    expect(await rows("SELECT id FROM action_plans WHERE actor_id = $1", [`rule:${id}`])).toHaveLength(1);
    await rows("UPDATE data_sources SET status = 'connected', watermark = '2026-11-29T02:50:00Z' WHERE id = 'src_meta'");
  });
});

describe("S31 Theo dõi thực thi và tạm dừng quảng cáo (T46, retry an toàn)", () => {
  it("thống kê theo trạng thái, thành công một phần hiển thị từng thao tác", async () => {
    const r = await hoang.get("/api/v1/operations?plan=ap_batch_partial");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.selected.state).toBe("partial");
    expect(d.selected.operations.map((o: any) => o.state)).toEqual(["VERIFIED", "VERIFIED", "FAILED"]);
    expect(d.selected.timeline).toBeInstanceOf(Array);
    expect(Object.keys(d.ops_by_state)).toEqual(expect.arrayContaining(["QUEUED", "SUBMITTED", "RECONCILING", "VERIFIED", "UNKNOWN", "FAILED", "BLOCKED", "PENDING_REVIEW", "MANUAL_REVIEW"]));
    expect(d.kpis.total_plans).toBeGreaterThan(0);
    expect(d.permissions.can_freeze).toBe(false);
    const saga = (await hoang.get("/api/v1/operations?plan=ap_saga_partial")).json().data.selected;
    expect(saga.operations.map((o: any) => o.state)).toEqual(["VERIFIED", "FAILED"]);
    const other = await t.login("lythanh@example.com");
    expect((await other.get("/api/v1/operations?plan=ap_batch_partial")).statusCode).toBe(404);
  });

  it("T46 tạm dừng quảng cáo: phạm vi tường minh, xác nhận bằng chữ, báo đối tượng nào đã dừng, đối tượng nào chưa", async () => {
    const targets = ["cmp_meta_hcm_lead_set2_ad1", "cmp_meta_hcm_lead_set1_ad2", "cmp_meta_rmk_all", "cmp_tt_video_spark", "cmp_meta_hcm_lead_set2_ad2"];
    expect((await minhanh.post("/api/v1/emergency-stops/pause-ads", { target_ids: targets, reason: "Tần suất quá cao", confirm_text: "TẠM DỪNG" }, { "idempotency-key": key("pause") })).statusCode).toBe(403);
    const empty = await khanh.post("/api/v1/emergency-stops/pause-ads", { target_ids: [], reason: "Tần suất quá cao", confirm_text: "TẠM DỪNG" }, { "idempotency-key": key("pause") });
    expect(empty.statusCode).toBe(422);
    const wrong = await khanh.post("/api/v1/emergency-stops/pause-ads", { target_ids: targets, reason: "Tần suất quá cao", confirm_text: "dừng" }, { "idempotency-key": key("pause") });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().error.field_errors.confirm_text).toBeDefined();
    const list = (await khanh.get("/api/v1/emergency-stops/pause-targets?level=ad&provider=meta")).json().data;
    expect(list.items.find((x: any) => x.id === "cmp_meta_rmk_all_set1_ad1").eligible).toBe(false);
    const r = await khanh.post("/api/v1/emergency-stops/pause-ads", { target_ids: targets, reason: "Tần suất quá cao", confirm_text: "TẠM DỪNG" }, { "idempotency-key": key("pause") });
    expect(r.statusCode, r.body).toBe(202);
    const d = r.json().data;
    const by = Object.fromEntries(d.results.map((x: any) => [x.target_id, x]));
    expect(by.cmp_meta_hcm_lead_set2_ad1.status).toBe("queued");
    expect(by.cmp_meta_hcm_lead_set1_ad2.status).toBe("queued");
    expect(by.cmp_meta_rmk_all.status).toBe("not_paused");
    expect(by.cmp_meta_rmk_all.reason).toContain("chỉ đọc");
    expect(by.cmp_tt_video_spark.status).toBe("not_paused");
    expect(by.cmp_meta_hcm_lead_set2_ad2.reason).toContain("tạm dừng");
    const [plan] = await rows("SELECT actor_kind, kind FROM action_plans WHERE id = $1", [d.plan_id]);
    expect(plan).toEqual({ actor_kind: "human", kind: "PAUSE_ENTITY" });
    await t.drain();
    const sel = (await khanh.get(`/api/v1/operations?plan=${d.plan_id}`)).json().data.selected;
    const st = Object.fromEntries(sel.operations.map((o: any) => [o.target_id, o.state]));
    expect(st.cmp_meta_hcm_lead_set1_ad2).toBe("VERIFIED");
    expect(st.cmp_meta_hcm_lead_set2_ad1).toBe("FAILED");
    expect(sel.state).toBe("partial");
  });

  it("retry an toàn: chỉ xếp đối soát cho thao tác chưa rõ kết quả, không gửi lại lệnh", async () => {
    await rows("UPDATE action_operations SET state = 'UNKNOWN' WHERE id = 'op_saga_1'");
    expect((await hoang.post("/api/v1/operations/op_saga_1/reconcile", {}, { "idempotency-key": key("rc") })).statusCode).toBe(403);
    const r = await minhanh.post("/api/v1/operations/op_saga_1/reconcile", {}, { "idempotency-key": key("rc") });
    expect(r.statusCode, r.body).toBe(202);
    expect(r.json().data.enqueued).toEqual(["op_saga_1"]);
    expect(r.json().data.resend).toBe(false);
    const jobs = (await t.db.system.query<{ kind: string }>("SELECT kind FROM jobs WHERE payload->>'operation_id' = 'op_saga_1' AND state = 'queued'")).rows;
    expect(jobs.map((j) => j.kind)).toEqual(["reconcile_operation"]);
    await t.drain();
    const [op] = await rows("SELECT state, attempts FROM action_operations WHERE id = 'op_saga_1'");
    expect(op.state).toBe("VERIFIED");
    expect(op.attempts).toBe(1);
    const again = await minhanh.post("/api/v1/operations/op_saga_1/reconcile", {}, { "idempotency-key": key("rc") });
    expect(again.statusCode).toBe(409);
  });
});

describe("T50 khoá thử nghiệm chặn optimizer, trừ override khẩn cấp", () => {
  it("bắt đầu thử nghiệm khoá target; quy tắc không thay được biến thử nghiệm; tạm dừng khẩn cấp đánh dấu contaminated", async () => {
    const body = {
      name: "Search thương hiệu: tiêu đề A/B",
      hypothesis: "Tiêu đề nêu kết quả cụ thể tăng lead đạt so với tiêu đề chung",
      primary_metric: "qualified_leads",
      design: { design: "randomized", min_conversions_per_variant: 30, min_exposures_per_variant: 1000, min_maturity_days: 7, alpha: 0.05 },
      stopping_rule: "Dừng khi mỗi biến thể đạt 30 lead đạt và 14 ngày",
      randomization_unit: "Phiên truy cập",
      scope_target_ids: ["cmp_gg_search_brand"],
      variants: [{ key: "A", name: "Tiêu đề chung" }, { key: "B", name: "Tiêu đề kết quả" }]
    };
    const noStop = await minhanh.post("/api/v1/experiments", { ...body, stopping_rule: "" }, { "idempotency-key": key("exp") });
    expect(noStop.statusCode).toBe(422);
    const c = await minhanh.post("/api/v1/experiments", body, { "idempotency-key": key("exp") });
    expect(c.statusCode, c.body).toBe(201);
    const expId = c.json().data.id;
    const s = await minhanh.post(`/api/v1/experiments/${expId}/start`, { version: 1 }, { "idempotency-key": key("exp") });
    expect(s.statusCode, s.body).toBe(200);
    expect((await rows("SELECT experiment_lock_id FROM ad_entities WHERE id = 'cmp_gg_search_brand'"))[0].experiment_lock_id).toBe(expId);
    // Thử nghiệm thứ hai trên cùng target bị chặn
    const c2 = await minhanh.post("/api/v1/experiments", { ...body, name: "Thử nghiệm trùng" }, { "idempotency-key": key("exp") });
    const s2 = await minhanh.post(`/api/v1/experiments/${c2.json().data.id}/start`, { version: 1 }, { "idempotency-key": key("exp") });
    expect(s2.statusCode).toBe(409);
    expect(s2.json().error.code).toBe("EXPERIMENT_LOCKED");
    // Quy tắc không khai báo điều kiện khoá vẫn bị chặn trên biến đang thử nghiệm
    const ruleA = await createRule(spendRule("Tăng Search thương hiệu", "cmp_gg_search_brand"));
    const sim = (await simulate(ruleA)).json().data.results[0];
    expect(sim.context.experiment_lock_id).toBe(expId);
    expect(sim.result).toBe("blocked");
    expect((await setMode(ruleA, "canary")).statusCode).toBe(200);
    const r = await run(ruleA);
    expect(r.json().data.results[0].result).toBe("blocked");
    expect(r.json().data.results[0].reasons.join(" ")).toContain(expId);
    expect(await rows("SELECT id FROM action_plans WHERE actor_id = $1", [`rule:${ruleA}`])).toHaveLength(0);
    const ruleB = await createRule({ ...spendRule("Có khoá thử nghiệm", "cmp_gg_search_brand"), conditions: [{ type: "metric", metric: "spend", op: "gt", value: "1", window_days: 7 }, { type: "not_experiment_locked" }] });
    expect((await simulate(ruleB)).json().data.results[0].reasons.join(" ")).toContain("khoá bởi thử nghiệm");
    // Override khẩn cấp: tạm dừng vẫn được gửi, thử nghiệm bị đánh dấu can thiệp
    const p = await khanh.post("/api/v1/emergency-stops/pause-ads", { target_ids: ["cmp_gg_search_brand"], reason: "Sai giá trên quảng cáo", confirm_text: "TẠM DỪNG" }, { "idempotency-key": key("pause") });
    expect(p.statusCode, p.body).toBe(202);
    expect(p.json().data.contaminated_experiments).toEqual([expId]);
    const [exp] = await rows("SELECT state, result FROM experiments WHERE id = $1", [expId]);
    expect(exp.state).toBe("contaminated");
    expect(exp.result.contamination.reason).toContain("Sai giá");
    await t.drain();
    // Không bị khoá thử nghiệm chặn: lệnh đã gửi tới nền tảng (demo adapter mô phỏng timeout sau khi áp dụng → đối soát)
    const [op] = await rows("SELECT state, error_code FROM action_operations WHERE plan_id = $1", [p.json().data.plan_id]);
    expect(["UNKNOWN", "RECONCILING", "VERIFIED"]).toContain(op.state);
    expect(op.error_code).not.toBe("EXPERIMENT_LOCKED");
    const platform = (await t.db.system.query<{ state: any }>("SELECT state FROM demo_platform_state WHERE external_id = 'google-cmp-gg_search_brand'")).rows[0];
    expect(platform.state.status).toBe("paused");
  });
});

describe("S18 Thử nghiệm và học tập (T51, T52, T53, T54)", () => {
  it("T51 hook A/B: B có 3 so với A 1 nhưng chưa đạt kế hoạch mẫu → không gắn thắng", async () => {
    const list = (await hoang.get("/api/v1/experiments")).json().data;
    const hook = list.items.find((x: any) => x.id === "exp_hook_ab");
    expect(hook.state).toBe("running");
    expect(hook.evaluation.winner).toBeNull();
    expect(hook.evaluation.reasons.join(" ")).toContain("Chưa đạt kế hoạch mẫu");
    expect(hook.sample.plan_met).toBe(false);
    expect(hook.sample.conversions_needed).toBe(29 + 27);
    expect(hook.difference.interval).toHaveLength(2);
    expect(list.kpis.running).toBe(1);
    // Kết luận khi chưa đủ mẫu → inconclusive, mở khoá target
    const c = await minhanh.post("/api/v1/experiments/exp_hook_ab/conclude", { version: 1 }, { "idempotency-key": key("conc") });
    expect(c.statusCode, c.body).toBe(200);
    expect(c.json().data.state).toBe("inconclusive");
    expect(c.json().data.winner).toBeNull();
    expect((await rows("SELECT experiment_lock_id FROM ad_entities WHERE id = 'cmp_tt_main_hook'"))[0].experiment_lock_id).toBeNull();
    const [row] = await rows("SELECT state, result FROM experiments WHERE id = 'exp_hook_ab'");
    expect(row.state).toBe("inconclusive");
    expect(row.result.winner).toBeNull();
  });

  it("T52 thiết kế quan sát có mùa vụ: không khẳng định nhân quả; đã kết luận randomized giữ winner", async () => {
    const d = (await hoang.get("/api/v1/experiments/exp_posting_time")).json().data;
    expect(d.evaluation.causal_claim_allowed).toBe(false);
    expect(d.evaluation.winner).toBeNull();
    expect(d.evaluation.causal_note).toContain("không kết luận nhân quả");
    expect(d.evaluation.reasons.join(" ")).toContain("Thiết kế quan sát");
    const landing = (await hoang.get("/api/v1/experiments/exp_landing")).json().data;
    expect(landing.evaluation.state).toBe("concluded");
    expect(landing.evaluation.winner).toBe("B");
    expect(landing.can_propose_lesson_reason).toContain("quyền");
    const contaminated = (await hoang.get("/api/v1/experiments/exp_contaminated")).json().data;
    expect(contaminated.evaluation.state).toBe("contaminated");
  });

  it("can thiệp khẩn cấp vào thử nghiệm đang chạy → contaminated (cần lý do)", async () => {
    const body = {
      name: "Ngân sách đều và dồn cuối tuần (lặp lại)",
      hypothesis: "Dồn ngân sách cuối tuần giảm chi phí lead đạt cho Meta HN",
      primary_metric: "cost_per_qualified_lead",
      design: { design: "randomized", min_conversions_per_variant: 30, min_exposures_per_variant: 1000, min_maturity_days: 7, alpha: 0.05 },
      stopping_rule: "14 ngày",
      randomization_unit: "Ad set",
      scope_target_ids: ["cmp_meta_hn_lead"],
      variants: [{ key: "A", name: "Đều" }, { key: "B", name: "Cuối tuần" }]
    };
    const id = (await minhanh.post("/api/v1/experiments", body, { "idempotency-key": key("exp") })).json().data.id;
    await minhanh.post(`/api/v1/experiments/${id}/start`, { version: 1 }, { "idempotency-key": key("exp") });
    expect((await minhanh.post(`/api/v1/experiments/${id}/override`, { reason: "" }, { "idempotency-key": key("ovr") })).statusCode).toBe(422);
    const o = await minhanh.post(`/api/v1/experiments/${id}/override`, { reason: "Ngân sách vượt kế hoạch, cần chỉnh khẩn cấp" }, { "idempotency-key": key("ovr") });
    expect(o.statusCode).toBe(200);
    expect(o.json().data.state).toBe("contaminated");
    expect((await rows("SELECT experiment_lock_id FROM ad_entities WHERE id = 'cmp_meta_hn_lead'"))[0].experiment_lock_id).toBeNull();
  });

  it("đề xuất cập nhật playbook chỉ từ thử nghiệm đã kết luận, bài học mới là ứng viên", async () => {
    expect((await minhanh.post("/api/v1/experiments/exp_hook_ab/propose-lesson", { statement: "Hook nỗi đau luôn tốt hơn" }, { "idempotency-key": key("les") })).statusCode).toBe(409);
    const r = await minhanh.post("/api/v1/experiments/exp_landing/propose-lesson", { statement: "Landing ngắn phù hợp Search ABS cho khách SME" }, { "idempotency-key": key("les") });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().data.state).toBe("candidate");
  });

  it("T53 bài học ứng viên không tự đổi chính sách; chuyển trạng thái theo thứ tự, agent không tự xác nhận", async () => {
    const pol = await rows("SELECT id, version, allowed_actions, limits FROM automation_policies WHERE state = 'active'");
    expect(pol.map((p) => p.id)).toEqual(["pol_v4"]);
    const skip = await minhanh.post("/api/v1/lessons/les_hook_pain/promote", { to: "active" }, { "idempotency-key": key("lp") });
    expect(skip.statusCode).toBe(422);
    expect((await hoang.post("/api/v1/lessons/les_hook_pain/promote", { to: "reviewed" }, { "idempotency-key": key("lp") })).statusCode).toBe(403);
    expect((await minhanh.post("/api/v1/lessons/les_hook_pain/promote", { to: "reviewed" }, { "idempotency-key": key("lp") })).statusCode).toBe(200);
    const agent = await minhanh.post("/api/v1/lessons/les_hook_pain/promote", { to: "validated", actor_kind: "agent" }, { "idempotency-key": key("lp") });
    expect(agent.statusCode).toBe(403);
    expect((await minhanh.post("/api/v1/lessons/les_hook_pain/promote", { to: "validated" }, { "idempotency-key": key("lp") })).statusCode).toBe(200);
    const act = await minhanh.post("/api/v1/lessons/les_hook_pain/promote", { to: "active" }, { "idempotency-key": key("lp") });
    expect(act.json().data.policy_changed).toBe(false);
    expect(await rows("SELECT id, version, allowed_actions, limits FROM automation_policies WHERE state = 'active'")).toEqual(pol);
    const list = (await minhanh.get("/api/v1/lessons")).json().data;
    expect(list.items.find((x: any) => x.id === "les_hook_pain").state).toBe("active");
    expect(list.counts.candidate).toBeGreaterThanOrEqual(1);
  });

  it("T54 bài học và thử nghiệm của tenant A không lộ sang tenant B", async () => {
    // Cấp thêm quyền xem xét bài học cho CEO tenant B để chắc chắn chặn là do cách ly tenant, không do thiếu quyền
    await t.db.tq("tn_demo_b", "UPDATE memberships SET roles = ARRAY['ceo','tenant_admin','marketing_lead'] WHERE id = 'mem_thanh_b'");
    const b = await t.login("lythanh@example.com");
    const l = await b.get("/api/v1/lessons");
    expect(l.statusCode).toBe(200);
    expect(l.json().data.items).toHaveLength(0);
    expect((await b.post("/api/v1/lessons/les_landing_short/promote", { to: "active" }, { "idempotency-key": key("lp") })).statusCode).toBe(404);
    expect((await b.get("/api/v1/experiments/exp_landing")).statusCode).toBe(404);
    expect((await b.get("/api/v1/experiments")).json().data.items).toHaveLength(0);
    await t.db.tq("tn_demo_b", "UPDATE memberships SET roles = ARRAY['ceo','tenant_admin'] WHERE id = 'mem_thanh_b'");
  });
});

describe("S27 Thiết lập quyền tự động của AI", () => {
  const base = {
    name: "Chính sách v6 thử nghiệm",
    autonomy: "bounded",
    allowed_actions: ["UPDATE_DAILY_BUDGET", "PAUSE_ENTITY"],
    account_ids: ["acc_meta_hn", "acc_meta_hcm", "acc_gg_search"],
    limits: { max_daily_budget_minor: "5000000", max_delta_pct: 0.3, max_cumulative_delta_pct: 0.5, cooldown_hours: 24, quiet_hours: { start: 23, end: 6 }, requires_approval: true, currency: "VND" }
  };

  it("danh sách phiên bản, capability từng tài khoản, ma trận hành động theo cấp", async () => {
    const d = (await hoang.get("/api/v1/automation-policies")).json().data;
    expect(d.items.map((p: any) => p.policy_version)).toEqual([5, 4, 3]);
    expect(d.active_id).toBe("pol_v4");
    const rmk = d.accounts.find((a: any) => a.id === "acc_meta_rmk");
    expect(rmk.capabilities.update_budget.state).toBe("requires_access");
    expect(d.actions.find((a: any) => a.kind === "REALLOCATE_BUDGET").levels.bounded).toBe("none");
    expect(d.forbidden_agent_fields).toContain("max_daily_budget_minor");
  });

  it("không policy nào cho phép agent tự sửa trần chi tiêu hoặc tự cấp quyền", async () => {
    const r = await minhanh.post("/api/v1/automation-policies", { ...base, limits: { ...base.limits, max_daily_budget_minor: "9000000" }, proposed_by: { kind: "agent", agent_name: "budget_optimizer" } }, { "idempotency-key": key("pol") });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.message_vi).toContain("Agent không được tự sửa");
    expect(r.json().error.details.forbidden_fields).toContain("max_daily_budget_minor");
    const grant = await minhanh.post("/api/v1/automation-policies", { ...base, allowed_actions: ["UPDATE_DAILY_BUDGET", "PAUSE_ENTITY", "RESUME_ENTITY"], proposed_by: { kind: "agent" } }, { "idempotency-key": key("pol") });
    expect(grant.statusCode).toBe(403);
    expect(grant.json().error.details.forbidden_fields).toContain("allowed_actions");
    // Agent chỉ đổi giờ yên lặng thì được tạo bản nháp, vẫn cần người duyệt
    const quiet = await minhanh.post("/api/v1/automation-policies", { ...base, name: "Chính sách tự động v4", limits: { ...base.limits, quiet_hours: { start: 22, end: 7 } }, proposed_by: { kind: "agent" } }, { "idempotency-key": key("pol") });
    expect(quiet.statusCode, quiet.body).toBe(201);
    expect(quiet.json().data.state).toBe("shadow");
    expect(await rows("SELECT id FROM automation_policies WHERE state = 'active'")).toEqual([{ id: "pol_v4" }]);
  });

  it("allowed actions là tập con capability, phạm vi không vượt quyền người tạo, không bật bằng lựa chọn mơ hồ", async () => {
    const cap = await minhanh.post("/api/v1/automation-policies", { ...base, account_ids: [...base.account_ids, "acc_meta_rmk"] }, { "idempotency-key": key("pol") });
    expect(cap.statusCode).toBe(422);
    expect(cap.json().error.code).toBe("CAPABILITY_UNAVAILABLE");
    expect(cap.json().error.message_vi).toContain("TAKI Meta · Remarketing");
    const vague = await minhanh.post("/api/v1/automation-policies", { ...base, autonomy: "portfolio", allowed_actions: [], account_ids: [] }, { "idempotency-key": key("pol") });
    expect(vague.statusCode).toBe(422);
    expect(vague.json().error.message_vi).toContain("tường minh");
    const noUnit = await minhanh.post("/api/v1/automation-policies", { ...base, limits: { ...base.limits, currency: undefined } }, { "idempotency-key": key("pol") });
    expect(noUnit.statusCode).toBe(422);
    await rows("UPDATE memberships SET scope_json = '{\"brand_ids\":[\"brand_abs\"],\"account_ids\":null}'::jsonb WHERE id = 'mem_minhanh'");
    const scoped = await minhanh.post("/api/v1/automation-policies", { ...base, allowed_actions: ["PAUSE_ENTITY"], account_ids: ["acc_meta_hn", "acc_gg_academy"] }, { "idempotency-key": key("pol") });
    await rows("UPDATE memberships SET scope_json = '{\"brand_ids\":null,\"account_ids\":null}'::jsonb WHERE id = 'mem_minhanh'");
    expect(scoped.statusCode).toBe(403);
    expect(scoped.json().error.message_vi).toContain("vượt phạm vi");
    expect((await hoang.post("/api/v1/automation-policies", base, { "idempotency-key": key("pol") })).statusCode).toBe(403);
  });

  it("tạo bản shadow, mô phỏng không ghi, duyệt bốn mắt; bản active cũ chuyển retired", async () => {
    const c = await minhanh.post("/api/v1/automation-policies", { ...base, limits: { ...base.limits, max_delta_pct: 0.2 } }, { "idempotency-key": key("pol") });
    expect(c.statusCode, c.body).toBe(201);
    const id = c.json().data.id;
    expect(c.json().data.changed_fields).toEqual(["name", "max_delta_pct"]);
    const auditBefore = (await rows("SELECT count(*)::int AS n FROM audit_events"))[0].n;
    const sim = await hoang.post(`/api/v1/automation-policies/${id}/simulate`, {});
    expect(sim.statusCode, sim.body).toBe(200);
    expect(sim.json().data.mutated).toBe(false);
    expect(sim.json().data.summary.total).toBeGreaterThan(0);
    expect((await rows("SELECT count(*)::int AS n FROM audit_events"))[0].n).toBe(auditBefore);
    expect((await rows("SELECT state FROM automation_policies WHERE id = $1", [id]))[0].state).toBe("shadow");
    // Người tạo không có quyền duyệt; CEO duyệt được
    expect((await minhanh.post(`/api/v1/automation-policies/${id}/approve`, {}, { "idempotency-key": key("apv") })).statusCode).toBe(403);
    const a = await khanh.post(`/api/v1/automation-policies/${id}/approve`, { reason: "Giảm mức tăng mỗi lần" }, { "idempotency-key": key("apv") });
    expect(a.statusCode, a.body).toBe(200);
    expect(a.json().data.retired).toEqual(["pol_v4"]);
    const states = Object.fromEntries((await rows("SELECT id, state FROM automation_policies")).map((p) => [p.id, p.state]));
    expect(states[id]).toBe("active");
    expect(states.pol_v4).toBe("retired");
    // Bốn mắt: CEO tự tạo rồi tự duyệt bị chặn
    await t.db.tq(T1, "UPDATE memberships SET roles = ARRAY['ceo','tenant_admin','marketing_lead'] WHERE id = 'mem_khanh'");
    const own = await khanh.post("/api/v1/automation-policies", { ...base, name: "Chính sách do CEO tạo" }, { "idempotency-key": key("pol") });
    expect(own.statusCode, own.body).toBe(201);
    const self = await khanh.post(`/api/v1/automation-policies/${own.json().data.id}/approve`, {}, { "idempotency-key": key("apv") });
    expect(self.statusCode).toBe(403);
    expect(self.json().error.code).toBe("SELF_APPROVAL_FORBIDDEN");
    await t.db.tq(T1, "UPDATE memberships SET roles = ARRAY['ceo','tenant_admin'] WHERE id = 'mem_khanh'");
  });
});
