/**
 * Nhóm D: S05 KPI và ngân sách, S25 Nhập và phân rã KPI, S12 Trung tâm cảnh báo, S15 Điều phối ngân sách, S28 Mô phỏng phân bổ.
 * Kiểm thử tiêu chí riêng từng màn và T25, T26, T27, T31, T36, T40, T49.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeOutbox } from "@taki/runtime";
import { createTestApp, type Agent, type TestApp } from "./testkit";

const T1 = "tn_taki_demo";
let seq = 0;
const idem = (tag: string) => ({ "idempotency-key": `grpd-${tag}-${++seq}-${Math.random().toString(36).slice(2, 8)}` });

const NOV = { revenue_target_minor: "720000000", budget_ceiling_minor: "144000000", aov_minor: "6000000", close_rate: 0.1, contribution_margin: 0.4, retained_contribution_per_customer_minor: "1200000", conversion_lag_days: 7, currency: "VND" };
const FULL_METRICS = [
  { metric_key: "spend", basis: "platform", source_id: "src_meta", priority: 1 },
  { metric_key: "revenue_net", basis: "business", source_id: "src_crm", priority: 2 },
  { metric_key: "new_customers", basis: "business", source_id: "src_crm", priority: 3 },
  { metric_key: "qualified_leads", basis: "business", source_id: "src_crm", priority: 4 },
  { metric_key: "cost_per_qualified_lead", basis: "internal", source_id: "src_crm", priority: 5 },
  { metric_key: "contribution_after_ads", basis: "internal", source_id: "src_crm", priority: 6 }
];

async function count(t: TestApp, table: string) {
  return Number((await t.db.tq<{ n: string }>(T1, `SELECT count(*)::text AS n FROM ${table}`))[0].n);
}

describe("S05/S25 KPI và ngân sách", () => {
  let t: TestApp;
  let minh: Agent;
  let khanh: Agent;
  beforeAll(async () => {
    t = await createTestApp();
    minh = await t.login("minhanh@example.com");
    khanh = await t.login("nguyenkhanh@example.com", T1);
  });
  afterAll(async () => t?.close());

  it("S05: 720 triệu / 6 triệu = 120 khách; chốt 10% cần 1200 lead đạt; 144 triệu / 1200 = 120.000 đồng", async () => {
    const r = await minh.get("/api/v1/goal-plans/gp_2026_11");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.decomposition.required_new_customers).toBe(120);
    expect(d.decomposition.required_qualified_leads).toBe(1200);
    expect(d.decomposition.cost_per_qualified_lead_ceiling_minor).toBe("120000");
    expect(d.cards.revenue_target_minor).toBe("720000000");
    expect(d.cards.budget_minor).toBe("144000000");
    const m = Object.fromEntries(d.metrics.map((x: any) => [x.metric_key, x]));
    expect(m.revenue_net.actual).toBe("600000000");
    expect(m.new_customers.actual).toBe(100);
    expect(m.qualified_leads.actual).toBe(1000);
    expect(m.spend.actual).toBe("120000000");
    expect(m.cost_per_qualified_lead.actual).toBe("120000");
    expect(m.revenue_net.source_id).toBe("src_crm");
    // Thứ tự ràng buộc cố định
    expect(d.constraints.map((c: any) => c.key)).toEqual(["hard_budget", "data", "capacity", "contribution", "growth"]);
    // Giả định có nguồn và độ chắc chắn
    const aov = d.assumptions.find((x: any) => x.key === "aov_minor");
    expect(aov.observed).toBe("6000000");
    expect(aov.confidence).toBe("high");
    expect(d.versions.some((v: any) => v.id === "gp_2026_11")).toBe(true);
    expect(d.history.some((h: any) => h.action === "goal_plan.activated")).toBe(true);
    // Danh sách
    const l = await minh.get("/api/v1/goal-plans");
    expect(l.json().data.current_plan_id).toBe("gp_2026_11");
  });

  it("S25: tính ngược trực tiếp không lưu và có ba phương án có nhãn", async () => {
    const before = await count(t, "goal_plans");
    const r = await minh.post("/api/v1/goal-plans/preview", { assumptions: NOV, period: "2026-11" });
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.decomposition.required_new_customers).toBe(120);
    expect(d.decomposition.required_qualified_leads).toBe(1200);
    expect(d.decomposition.cost_per_qualified_lead_ceiling_minor).toBe("120000");
    expect(d.scenarios.map((s: any) => s.label)).toEqual(["Thận trọng", "Cơ sở", "Tích cực"]);
    expect(d.scenarios[1].forecast_revenue_minor).toBe("720000000");
    expect(d.mutated).toBe(false);
    expect(await count(t, "goal_plans")).toBe(before);
  });

  it("S25: nhập tự nhiên trả trường đã hiểu, chưa rõ, không lưu và không kích hoạt", async () => {
    const before = await count(t, "goal_plans");
    const r = await minh.post("/api/v1/goal-plans/parse", { text: "Tháng 11 đạt doanh thu 720 triệu, có 120 khách hàng mới, ngân sách quảng cáo 144 triệu." });
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    const u = Object.fromEntries(d.understood.map((x: any) => [x.key, x.value]));
    expect(u.revenue_target_minor).toBe("720000000");
    expect(u.budget_ceiling_minor).toBe("144000000");
    expect(u.new_customers).toBe("120");
    expect(d.derived.find((x: any) => x.key === "aov_minor").value).toBe("6000000");
    expect(d.unclear.some((x: string) => x.includes("Tỷ lệ chốt"))).toBe(true);
    expect(d.unclear.some((x: string) => x.includes("Nguồn doanh thu"))).toBe(true);
    expect(d.mutated).toBe(false);
    expect(await count(t, "goal_plans")).toBe(before);
    const lead = await minh.post("/api/v1/goal-plans/parse", { text: "Tháng 12 cần 2000 lead, doanh thu 1 tỷ" });
    expect(lead.json().data.unclear.some((x: string) => x.includes("lead thô hay lead đạt"))).toBe(true);
  });

  it("T26: tỷ lệ chốt 120% bị từ chối 422; số tiền phải dương", async () => {
    const r = await minh.post("/api/v1/goal-plans/preview", { assumptions: { ...NOV, close_rate: 1.2 } });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe("VALIDATION_FAILED");
    expect(Object.keys(r.json().error.field_errors)).toContain("assumptions.close_rate");
    const c = await minh.post("/api/v1/goal-plans", { period: "2026-12", assumptions: { ...NOV, close_rate: 1.2 }, metrics: FULL_METRICS }, idem("t26"));
    expect(c.statusCode).toBe(422);
    const z = await minh.post("/api/v1/goal-plans/preview", { assumptions: { ...NOV, revenue_target_minor: "0" } });
    expect(z.statusCode).toBe(422);
    expect(Object.keys(z.json().error.field_errors)).toContain("assumptions.revenue_target_minor");
    const zero = await minh.post("/api/v1/goal-plans/preview", { assumptions: { ...NOV, close_rate: 0 } });
    expect(zero.statusCode).toBe(422);
  });

  it("T27: CPA trần âm báo không khả thi, không cho scale; lưu nháp được nhưng không kích hoạt", async () => {
    const bad = { ...NOV, contribution_margin: 0.2, retained_contribution_per_customer_minor: "1500000" };
    const p = await minh.post("/api/v1/goal-plans/preview", { assumptions: bad });
    expect(p.statusCode).toBe(200);
    const d = p.json().data;
    expect(d.feasibility.feasible).toBe(false);
    expect(d.feasibility.issues.map((i: any) => i.code)).toContain("CPA_CEILING_NON_POSITIVE");
    expect(d.decomposition.budget_scale_allowed).toBe(false);
    expect(d.decomposition.qualified_lead_cost_ceiling_from_cpa_minor).toBeNull();
    expect(d.targets.cost_per_new_customer).toBeNull();
    const plansBefore = await count(t, "action_plans");
    const recsBefore = await count(t, "recommendations");
    const c = await minh.post("/api/v1/goal-plans", { period: "2026-12", name: "Kế hoạch tháng 12 không khả thi", assumptions: bad, metrics: FULL_METRICS }, idem("t27"));
    expect(c.statusCode).toBe(201);
    expect(c.json().data.state).toBe("draft");
    expect(c.json().data.activated).toBe(false);
    const id = c.json().data.id;
    const g = (await minh.get(`/api/v1/goal-plans/${id}`)).json().data;
    const v = await minh.post(`/api/v1/goal-plans/${id}/validate`, { version: g.plan.version }, idem("t27v"));
    expect(v.statusCode).toBe(200);
    expect(v.json().data.state).toBe("draft");
    expect(v.json().data.passed).toBe(false);
    const act = await khanh.post(`/api/v1/goal-plans/${id}/activate`, {}, idem("t27a"));
    expect(act.statusCode).toBe(422);
    expect(await count(t, "action_plans")).toBe(plansBefore);
    expect(await count(t, "recommendations")).toBe(recsBefore);
  });

  it("T25: KPI không có nguồn doanh thu không được kích hoạt", async () => {
    const r = await khanh.get("/api/v1/goal-plans/gp_2026_12_draft");
    expect(r.json().data.feasibility.activation_reasons).toContain("Chưa có nguồn doanh thu cho KPI");
    const v = await khanh.post("/api/v1/goal-plans/gp_2026_12_draft/validate", {}, idem("t25v"));
    expect(v.statusCode).toBe(200);
    expect(v.json().data.state).toBe("draft");
    expect(v.json().data.feasibility.activation_reasons).toContain("Chưa có nguồn doanh thu cho KPI");
    const ap = await khanh.post("/api/v1/goal-plans/gp_2026_12_draft/approve", {}, idem("t25p"));
    expect(ap.statusCode).toBe(409);
    const act = await khanh.post("/api/v1/goal-plans/gp_2026_12_draft/activate", {}, idem("t25a"));
    expect(act.statusCode).toBe(422);
    expect(act.json().error.details.reasons).toContain("Chưa có nguồn doanh thu cho KPI");
    // Doanh thu thuần không được lấy từ số nền tảng
    const plat = await minh.post("/api/v1/goal-plans", { period: "2026-12", assumptions: NOV, metrics: [{ metric_key: "revenue_net", basis: "platform", source_id: "src_meta", priority: 1 }] }, idem("t25b"));
    expect(plat.statusCode).toBe(422);
  });

  it("Thiếu Idempotency-Key cho thao tác ghi bị từ chối", async () => {
    const r = await minh.post("/api/v1/goal-plans", { period: "2026-12", assumptions: NOV, metrics: FULL_METRICS });
    expect(r.statusCode).toBe(422);
  });

  let newNov = "";
  it("Luồng tạo → kiểm tra → duyệt → kích hoạt; plan active cũ chuyển superseded và ghi effective_from", async () => {
    const c = await minh.post("/api/v1/goal-plans", { period: "2026-11", name: "Kế hoạch tháng 11/2026 (điều chỉnh)", assumptions: NOV, metrics: FULL_METRICS, natural_input: "Tháng 11 doanh thu 720 triệu" }, idem("flow"));
    expect(c.statusCode).toBe(201);
    newNov = c.json().data.id;
    expect(c.json().data.plan_version).toBe(3);
    const v = await minh.post(`/api/v1/goal-plans/${newNov}/validate`, {}, idem("flowv"));
    expect(v.json().data.state).toBe("validated");
    // marketing lead không có quyền duyệt KPI
    const denied = await minh.post(`/api/v1/goal-plans/${newNov}/approve`, {}, idem("flowd"));
    expect(denied.statusCode).toBe(403);
    // chưa duyệt thì không kích hoạt
    const early = await khanh.post(`/api/v1/goal-plans/${newNov}/activate`, {}, idem("flowe"));
    expect(early.statusCode).toBe(422);
    const ap = await khanh.post(`/api/v1/goal-plans/${newNov}/approve`, { reason: "Đủ dữ liệu" }, idem("flowa"));
    expect(ap.statusCode).toBe(200);
    expect(ap.json().data.state).toBe("approved");
    const act = await khanh.post(`/api/v1/goal-plans/${newNov}/activate`, {}, idem("flowact"));
    expect(act.statusCode).toBe(200);
    expect(act.json().data.superseded_ids).toContain("gp_2026_11");
    const old = (await minh.get("/api/v1/goal-plans/gp_2026_11")).json().data.plan;
    expect(old.state).toBe("superseded");
    const cur = (await minh.get(`/api/v1/goal-plans/${newNov}`)).json().data.plan;
    expect(cur.state).toBe("active");
    expect(cur.effective_from).toBeTruthy();
    expect(Math.abs(new Date(cur.effective_from).getTime() - t.clock.now().getTime())).toBeLessThan(60_000);
  });

  it("Sửa plan active tạo phiên bản nháp mới (supersedes_id), plan active giữ nguyên", async () => {
    const cur = (await minh.get(`/api/v1/goal-plans/${newNov}`)).json().data.plan;
    const r = await minh.patch(`/api/v1/goal-plans/${newNov}`, { assumptions: { ...NOV, close_rate: 0.12 }, reason: "Tỷ lệ chốt thực tế cao hơn", version: cur.version }, idem("edit"));
    expect(r.statusCode).toBe(201);
    expect(r.json().data.supersedes_id).toBe(newNov);
    expect(r.json().data.state).toBe("draft");
    const nv = (await minh.get(`/api/v1/goal-plans/${r.json().data.id}`)).json().data;
    expect(nv.decomposition.required_qualified_leads).toBe(1000);
    expect((await minh.get(`/api/v1/goal-plans/${newNov}`)).json().data.plan.state).toBe("active");
    // Phiên bản cũ (version lệch) bị từ chối
    const stale = await minh.patch(`/api/v1/goal-plans/${newNov}`, { assumptions: NOV, version: cur.version - 1 }, idem("edit2"));
    expect(stale.statusCode).toBe(409);
  });

  it("T49: người lập không tự duyệt khi bật bốn mắt; sửa sau duyệt làm duyệt cũ mất hiệu lực", async () => {
    const c = await khanh.post("/api/v1/goal-plans", { period: "2026-12", name: "Kế hoạch tháng 12/2026", assumptions: NOV, metrics: FULL_METRICS }, idem("t49"));
    expect(c.statusCode).toBe(201);
    const id = c.json().data.id;
    await khanh.post(`/api/v1/goal-plans/${id}/validate`, {}, idem("t49v"));
    const self = await khanh.post(`/api/v1/goal-plans/${id}/approve`, {}, idem("t49s"));
    expect(self.statusCode).toBe(403);
    expect(self.json().error.code).toBe("SELF_APPROVAL_FORBIDDEN");
    const hanh = await t.login("hanh@example.com");
    const ok = await hanh.post(`/api/v1/goal-plans/${id}/approve`, {}, idem("t49h"));
    expect(ok.statusCode).toBe(200);
    const g = (await khanh.get(`/api/v1/goal-plans/${id}`)).json().data.plan;
    const e = await khanh.patch(`/api/v1/goal-plans/${id}`, { assumptions: { ...NOV, aov_minor: "6500000" }, version: g.version }, idem("t49e"));
    expect(e.statusCode).toBe(200);
    expect(e.json().data.state).toBe("draft");
    expect(e.json().data.approvals_revoked).toBe(1);
    const after = (await khanh.get(`/api/v1/goal-plans/${id}`)).json().data;
    expect(after.approvals[0].revoked).toBe(true);
  });
});

describe("S12 Trung tâm cảnh báo", () => {
  let t: TestApp;
  let minh: Agent;
  let lan: Agent;
  beforeAll(async () => {
    t = await createTestApp();
    minh = await t.login("minhanh@example.com");
    lan = await t.login("lan@example.com");
  });
  afterAll(async () => t?.close());

  it("Danh sách theo mức độ, gộp nguyên nhân giả định, không gồm cảnh báo đã xử lý", async () => {
    const r = await minh.get("/api/v1/alerts");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.items.map((i: any) => i.severity)).toEqual([...d.items.map((i: any) => i.severity)].sort());
    expect(d.items.some((i: any) => i.state === "resolved")).toBe(false);
    const cpa = d.items.find((i: any) => i.id === "alt_tt_cpa");
    expect(cpa.caused_by_alert_id).toBe("alt_tt_tracking");
    const tracking = d.items.find((i: any) => i.id === "alt_tt_tracking");
    expect(tracking.effects_open).toBe(1);
    expect(d.counts.by_severity.P1).toBe(2);
    const det = (await minh.get("/api/v1/alerts/alt_tt_tracking")).json().data;
    expect(det.effects.map((e: any) => e.id)).toContain("alt_tt_cpa");
    expect(det.evidence[0].href).toBe("/data-sources?id=src_tiktok_conv");
    expect(det.diagnosis.missing_evidence.length).toBeGreaterThan(0);
    expect(det.diagnosis.recommended_next_step).toBeTruthy();
    expect(det.timeline.length).toBe(4);
    expect(det.count).toBe(3);
    expect(det.related_recommendations.map((x: any) => x.id)).toContain("rec_tiktok_scale");
  });

  it("Hợp đồng cho màn di động: state nhận danh sách phân tách bằng dấu phẩy", async () => {
    const r = await minh.get("/api/v1/alerts?state=open,acknowledged,investigating");
    const items = r.json().data.items;
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) {
      expect(["open", "acknowledged", "investigating"]).toContain(i.state);
      for (const k of ["id", "title", "summary", "severity", "category", "state", "count", "first_seen", "last_seen", "account_id", "caused_by_alert_id"]) expect(i).toHaveProperty(k);
    }
    const all = await minh.get("/api/v1/alerts?state=all");
    expect(all.json().data.items.some((i: any) => i.state === "resolved")).toBe(true);
    const p1 = await minh.get("/api/v1/alerts?severity=P1&category=data");
    expect(p1.json().data.items.map((i: any) => i.id)).toEqual(["alt_tt_tracking"]);
  });

  it("Phạm vi: người chỉ có brand AI Business Systems không thấy cảnh báo brand khác hay toàn doanh nghiệp", async () => {
    const mai = await t.login("mai@example.com");
    const ids = (await mai.get("/api/v1/alerts?state=all")).json().data.items.map((i: any) => i.id);
    expect(ids).toContain("alt_tt_tracking");
    expect(ids).not.toContain("alt_gg_missing");
    expect(ids).not.toContain("alt_spend_pacing");
    expect((await mai.get("/api/v1/alerts/alt_gg_missing")).statusCode).toBe(404);
  });

  it("S12: cùng fingerprint lặp ba lần tăng count thay vì tạo ba cảnh báo", async () => {
    const before = await count(t, "alerts");
    for (let i = 0; i < 3; i++) {
      await t.db.tenantTx(T1, (q) => writeOutbox(q, { tenant_id: T1, topic: "data_quality.failed", aggregate_id: "src_webhook", payload: { sync_job_id: `sync_test_${i}`, state: "partial", accepted: 10, rejected: 4 }, correlation_id: `corr_test_${i}`, at: t.clock.nowIso() }));
      await t.drain();
    }
    expect(await count(t, "alerts")).toBe(before + 1);
    const items = (await minh.get("/api/v1/alerts?q=Webhook")).json().data.items;
    expect(items).toHaveLength(1);
    expect(items[0].count).toBe(3);
    const det = (await minh.get(`/api/v1/alerts/${items[0].id}`)).json().data;
    expect(det.timeline).toHaveLength(3);
  });

  it("Nhận xử lý cập nhật trạng thái + timeline + audit, không tự chạy đề xuất", async () => {
    const plansBefore = await count(t, "action_plans");
    const recStates = await t.db.tq<{ id: string; state: string }>(T1, "SELECT id, state FROM recommendations ORDER BY id");
    const cur = (await lan.get("/api/v1/alerts/alt_tt_cpa")).json().data;
    const r = await lan.patch("/api/v1/alerts/alt_tt_cpa", { action: "acknowledge", version: cur.version }, idem("ack"));
    expect(r.statusCode).toBe(200);
    expect(r.json().data.state).toBe("acknowledged");
    expect(r.json().data.assignee_id).toBe("usr_lan");
    expect(r.json().data.recommendations_executed).toBe(0);
    const det = (await lan.get("/api/v1/alerts/alt_tt_cpa")).json().data;
    expect(det.timeline.at(-1).text).toContain("Nhận xử lý");
    expect(det.audit[0].action).toBe("alert.acknowledge");
    expect(await count(t, "action_plans")).toBe(plansBefore);
    expect(await t.db.tq(T1, "SELECT id, state FROM recommendations ORDER BY id")).toEqual(recStates);
    // version cũ → 409
    const stale = await lan.patch("/api/v1/alerts/alt_tt_cpa", { action: "investigate", version: cur.version }, idem("stale"));
    expect(stale.statusCode).toBe(409);
    // CEO không có quyền xử lý cảnh báo
    const khanh = await t.login("nguyenkhanh@example.com", T1);
    expect((await khanh.patch("/api/v1/alerts/alt_tt_cpa", { action: "investigate", version: det.version }, idem("ceo"))).statusCode).toBe(403);
  });

  it("Phân công: chỉ thành viên active có alert.read và trong phạm vi", async () => {
    const det = (await lan.get("/api/v1/alerts/alt_gg_missing")).json().data;
    expect(det.assignable.map((x: any) => x.id)).not.toContain("usr_mai");
    const outScope = await lan.patch("/api/v1/alerts/alt_gg_missing", { action: "assign", assignee_id: "usr_mai", version: det.version }, idem("as1"));
    expect(outScope.statusCode).toBe(422);
    const noPerm = await lan.patch("/api/v1/alerts/alt_gg_missing", { action: "assign", assignee_id: "usr_quang", version: det.version }, idem("as2"));
    expect(noPerm.statusCode).toBe(422);
    const otherTenant = await lan.patch("/api/v1/alerts/alt_gg_missing", { action: "assign", assignee_id: "usr_thanh", version: det.version }, idem("as3"));
    expect(otherTenant.statusCode).toBe(422);
    const ok = await lan.patch("/api/v1/alerts/alt_gg_missing", { action: "assign", assignee_id: "usr_hoang", version: det.version }, idem("as4"));
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.assignee_id).toBe("usr_hoang");
    expect(ok.json().data.state).toBe("open");
  });

  it("Tạm ẩn bắt buộc có hạn ở tương lai", async () => {
    const det = (await lan.get("/api/v1/alerts/alt_offer_expiring")).json().data;
    const none = await lan.patch("/api/v1/alerts/alt_offer_expiring", { action: "snooze", version: det.version }, idem("sn1"));
    expect(none.statusCode).toBe(422);
    const past = await lan.patch("/api/v1/alerts/alt_offer_expiring", { action: "snooze", snooze_until: "2026-11-28T00:00:00Z", version: det.version }, idem("sn2"));
    expect(past.statusCode).toBe(422);
    const tooFar = await lan.patch("/api/v1/alerts/alt_offer_expiring", { action: "snooze", snooze_until: "2027-03-01T00:00:00Z", version: det.version }, idem("sn3"));
    expect(tooFar.statusCode).toBe(422);
    const ok = await lan.patch("/api/v1/alerts/alt_offer_expiring", { action: "snooze", snooze_until: "2026-11-30T02:00:00Z", reason: "Chờ ưu đãi tháng 12", version: det.version }, idem("sn4"));
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.state).toBe("snoozed");
    expect(ok.json().data.snoozed_until).toBe("2026-11-30T02:00:00.000Z");
  });

  it("Xử lý xong cần lý do hoặc bằng chứng tự xác minh; mở lại được", async () => {
    let det = (await lan.get("/api/v1/alerts/alt_tt_tracking")).json().data;
    expect(det.self_verify.ok).toBe(false);
    const noReason = await lan.patch("/api/v1/alerts/alt_tt_tracking", { action: "resolve", version: det.version }, idem("rs1"));
    expect(noReason.statusCode).toBe(422);
    // Nguồn chuyển đổi về lại: tự xác minh đạt
    await t.db.tq(T1, "UPDATE data_sources SET status = 'connected', watermark = $1 WHERE id = 'src_tiktok_conv'", [t.clock.nowIso()]);
    det = (await lan.get("/api/v1/alerts/alt_tt_tracking")).json().data;
    expect(det.self_verify.ok).toBe(true);
    const auto = await lan.patch("/api/v1/alerts/alt_tt_tracking", { action: "resolve", version: det.version }, idem("rs2"));
    expect(auto.statusCode).toBe(200);
    expect(auto.json().data.state).toBe("resolved");
    expect(auto.json().data.resolution_reason).toContain("Tự xác minh");
    const tok = (await lan.get("/api/v1/alerts/alt_tt_token")).json().data;
    const withReason = await lan.patch("/api/v1/alerts/alt_tt_token", { action: "resolve", reason: "Đã uỷ quyền lại kết nối TikTok Video", version: tok.version }, idem("rs3"));
    expect(withReason.statusCode).toBe(200);
    const re = await lan.patch("/api/v1/alerts/alt_tt_token", { action: "reopen", reason: "Đồng bộ vẫn lỗi", version: withReason.json().data.version }, idem("rs4"));
    expect(re.statusCode).toBe(200);
    expect(re.json().data.state).toBe("open");
  });
});

describe("S15/S28 Điều phối và mô phỏng phân bổ ngân sách", () => {
  let t: TestApp;
  let minh: Agent;
  let khanh: Agent;
  beforeAll(async () => {
    t = await createTestApp();
    minh = await t.login("minhanh@example.com");
    khanh = await t.login("nguyenkhanh@example.com", T1);
    await t.drain(); // đối soát lệnh timeout có sẵn trong dữ liệu minh hoạ
  });
  afterAll(async () => t?.close());

  async function scenario(vector: Record<string, string>, tag: string) {
    const c = await minh.post("/api/v1/allocation-scenarios", { base_scenario_id: "scn_current", name: `Phương án thử ${tag}`, vector }, idem(`c${tag}`));
    expect(c.statusCode).toBe(201);
    const id = c.json().data.id;
    const s = await minh.post(`/api/v1/allocation-scenarios/${id}/simulate`, {}, idem(`s${tag}`));
    expect(s.statusCode).toBe(200);
    expect(s.json().data.state).toBe("evaluated");
    const sub = await minh.post(`/api/v1/allocation-scenarios/${id}/submit`, {}, idem(`u${tag}`));
    expect(sub.statusCode).toBe(200);
    return { id, hash: sub.json().data.payload_hash as string };
  }

  it("S15: ngân sách 144 triệu, đã chi 120 triệu, ba kênh, saga gần nhất partial hiện từng operation", async () => {
    const r = await minh.get("/api/v1/allocations");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.envelope.id).toBe("env_2026_11");
    expect(d.envelope.ceiling_minor).toBe("144000000");
    expect(d.envelope.actual_spend_minor).toBe("120000000");
    expect(d.channels.map((c: any) => c.provider)).toEqual(["meta", "tiktok", "google"]);
    expect(d.baseline.id).toBe("scn_current");
    expect(d.test_reserve_minor).toBe("7200000");
    const f = d.baseline.forecast;
    expect(f.new_customers.low).toBeLessThanOrEqual(f.new_customers.mid);
    expect(f.new_customers.mid).toBeLessThanOrEqual(f.new_customers.high);
    expect(f.method_vi).toContain("Không phải cam kết");
    expect(d.latest_saga.id).toBe("ap_saga_partial");
    expect(d.latest_saga.state).toBe("partial");
    expect(d.latest_saga.operations.map((o: any) => [o.direction, o.state])).toEqual([["decrease", "VERIFIED"], ["increase", "FAILED"]]);
  });

  it("S28: tổng không vượt envelope, min/max từng kênh, kênh khoá giữ giá trị", async () => {
    const over = await minh.post("/api/v1/allocation-scenarios", { base_scenario_id: "scn_current", vector: { meta: "80000000", tiktok: "36000000", google: "36000000" } }, idem("over"));
    expect(over.statusCode).toBe(422);
    expect(over.json().error.details.errors.join(" ")).toContain("vượt ngân sách");
    const min = await minh.post("/api/v1/allocation-scenarios", { base_scenario_id: "scn_current", vector: { meta: "40000000", tiktok: "36000000", google: "36000000" } }, idem("min"));
    expect(min.statusCode).toBe(422);
    const locked = await minh.post("/api/v1/allocation-scenarios", { base_scenario_id: "scn_current", vector: { meta: "70000000", tiktok: "36000000", google: "38000000" }, locked: ["meta"] }, idem("lock"));
    expect(locked.statusCode).toBe(422);
    const lockedOk = await minh.post("/api/v1/allocation-scenarios", { base_scenario_id: "scn_current", vector: { meta: "72000000", tiktok: "34000000", google: "38000000" }, locked: ["meta"] }, idem("lock2"));
    expect(lockedOk.statusCode).toBe(201);
    // Người không có quyền điều phối không tạo được phương án
    const hoang = await t.login("hoang@example.com");
    expect((await hoang.post("/api/v1/allocation-scenarios", { vector: { meta: "72000000", tiktok: "36000000", google: "36000000" } }, idem("hoang"))).statusCode).toBe(403);
    // Gửi duyệt khi chưa mô phỏng bị chặn
    const notSim = await minh.post(`/api/v1/allocation-scenarios/${lockedOk.json().data.id}/submit`, {}, idem("nosim"));
    expect(notSim.statusCode).toBe(409);
  });

  it("S28: chi tiết so sánh Hiện tại / A / B, dự báo khoảng, năng lực sales, xem trước thao tác giảm trước tăng sau", async () => {
    const d = (await minh.get("/api/v1/allocation-scenarios/scn_a")).json().data;
    expect(d.baseline.id).toBe("scn_current");
    expect(d.compare.map((c: any) => c.id)).toContain("scn_b");
    expect(d.scenario.forecast.capacity.customers).toBe(135);
    const steps = d.plan_preview.steps;
    const firstIncrease = steps.findIndex((s: any) => BigInt(s.delta_minor) > 0n);
    const lastDecrease = steps.map((s: any) => BigInt(s.delta_minor) < 0n).lastIndexOf(true);
    expect(lastDecrease).toBeLessThan(firstIncrease);
    for (const s of steps) expect(Math.abs(Number(s.delta_minor))).toBeLessThanOrEqual(Number(s.before_minor) * 0.3);
    const inel = Object.fromEntries(d.plan_preview.ineligible.map((x: any) => [x.target_id, x.reason]));
    expect(inel.cmp_gg_yt_video).toContain("chưa xác định");
    expect(inel.cmp_meta_rmk_all).toMatch(/chỉ đọc/i);
    expect(inel.cmp_tt_main_hook).toContain("thử nghiệm");
    expect(d.plan_preview.assumption_vi).toContain("2 ngày còn lại");
  });

  it("T49: người tạo không tự duyệt phương án; sai payload hash bị từ chối", async () => {
    const { id, hash } = await scenario({ meta: "71000000", tiktok: "35000000", google: "38000000" }, "t49");
    const self = await minh.post(`/api/v1/allocation-scenarios/${id}/approve`, { payload_hash: hash }, idem("t49s"));
    expect(self.statusCode).toBe(403);
    expect(self.json().error.code).toBe("SELF_APPROVAL_FORBIDDEN");
    const wrong = await khanh.post(`/api/v1/allocation-scenarios/${id}/approve`, { payload_hash: "0".repeat(64) }, idem("t49w"));
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error.code).toBe("APPROVAL_INVALID");
    const rej = await khanh.post(`/api/v1/allocation-scenarios/${id}/reject`, { payload_hash: hash, reason: "Chưa đủ dữ liệu YouTube" }, idem("t49r"));
    expect(rej.statusCode).toBe(200);
  });

  it("T40: giảm Meta thành công, tăng Google lỗi → saga partial, hiện từng operation", async () => {
    await t.db.system.query("UPDATE demo_platform_state SET faults = faults || '{\"reject_increase\":\"permissions\"}'::jsonb WHERE provider = 'google'");
    const { id, hash } = await scenario({ meta: "70000000", tiktok: "36000000", google: "38000000" }, "t40");
    const ap = await khanh.post(`/api/v1/allocation-scenarios/${id}/approve`, { payload_hash: hash }, idem("t40a"));
    expect(ap.statusCode).toBe(202);
    const d = ap.json().data;
    expect(d.state).toBe("QUEUED");
    expect(d.saga).toBe(true);
    const deltas = d.steps.map((s: any) => BigInt(s.delta_minor));
    expect(deltas[0] < 0n).toBe(true);
    expect(deltas.at(-1)! > 0n).toBe(true);
    // Chưa áp dụng trước khi worker chạy
    expect((await t.db.tq<{ v: string }>(T1, "SELECT daily_budget_minor::text AS v FROM ad_entities WHERE id = 'cmp_meta_hn_lead'"))[0].v).toBe("2000000");
    await t.drain();
    const all = (await minh.get("/api/v1/allocations")).json().data;
    expect(all.latest_saga.id).toBe(d.operation_id);
    expect(all.latest_saga.state).toBe("partial");
    const ops = all.latest_saga.operations;
    expect(ops.filter((o: any) => o.provider === "meta").every((o: any) => o.state === "VERIFIED" && o.direction === "decrease")).toBe(true);
    expect(ops.filter((o: any) => o.provider === "google").every((o: any) => o.state === "FAILED" && o.direction === "increase")).toBe(true);
    expect((await t.db.tq<{ v: string }>(T1, "SELECT daily_budget_minor::text AS v FROM ad_entities WHERE id = 'cmp_meta_hn_lead'"))[0].v).toBe("1400000");
    expect((await t.db.tq<{ v: string }>(T1, "SELECT daily_budget_minor::text AS v FROM ad_entities WHERE id = 'cmp_gg_search_generic'"))[0].v).toBe("500000");
    const det = (await minh.get(`/api/v1/allocation-scenarios/${id}`)).json().data;
    expect(det.scenario.state).toBe("partial");
    expect(det.action_plan.saga_state).toBe("partial");
    await t.db.system.query("UPDATE demo_platform_state SET faults = faults - 'reject_increase' WHERE provider = 'google'");
  });

  it("T36: sửa phân bổ sau khi duyệt làm duyệt cũ mất hiệu lực, lệnh chưa gửi bị huỷ, cần đánh giá lại", async () => {
    const { id, hash } = await scenario({ meta: "72000000", tiktok: "34000000", google: "38000000" }, "t36");
    const ap = await khanh.post(`/api/v1/allocation-scenarios/${id}/approve`, { payload_hash: hash }, idem("t36a"));
    expect(ap.statusCode).toBe(202);
    const planId = ap.json().data.operation_id;
    const cur = (await minh.get(`/api/v1/allocation-scenarios/${id}`)).json().data.scenario;
    const ed = await minh.patch(`/api/v1/allocation-scenarios/${id}`, { vector: { meta: "72000000", tiktok: "33000000", google: "39000000" }, reason: "Đổi ý", version: cur.version }, idem("t36e"));
    expect(ed.statusCode).toBe(200);
    expect(ed.json().data.state).toBe("draft");
    expect(ed.json().data.approvals_revoked).toBe(1);
    expect(ed.json().data.operations_cancelled).toBeGreaterThan(0);
    expect(ed.json().data.payload_hash).not.toBe(hash);
    await t.drain();
    const states = await t.db.tq<{ state: string }>(T1, "SELECT state FROM action_operations WHERE plan_id = $1", [planId]);
    expect(states.every((s) => s.state === "CANCELLED")).toBe(true);
    // Duyệt lại bằng hash cũ bị từ chối; cần mô phỏng (evaluate) lại trước khi gửi duyệt
    const again = await khanh.post(`/api/v1/allocation-scenarios/${id}/approve`, { payload_hash: hash }, idem("t36b"));
    expect(again.statusCode).toBe(409);
    const sub = await minh.post(`/api/v1/allocation-scenarios/${id}/submit`, {}, idem("t36c"));
    expect(sub.statusCode).toBe(409);
    const det = (await minh.get(`/api/v1/allocation-scenarios/${id}`)).json().data;
    expect(det.approvals[0].revoked).toBe(true);
    expect(det.action_reasons.submit).toContain("mô phỏng");
  });

  it("T31: hai saga cùng tăng ngân sách trên một envelope không vượt phần khả dụng", async () => {
    const env = (await minh.get("/api/v1/allocations")).json().data.envelope;
    const avail = BigInt(env.available_minor);
    const target = 600_000n;
    await t.db.tq(T1, "UPDATE budget_envelopes SET safety_buffer_minor = safety_buffer_minor + $1 WHERE id = 'env_2026_11'", [(avail - target).toString()]);
    const a = await scenario({ meta: "52000000", tiktok: "36000000", google: "56000000" }, "t31a");
    const b = await scenario({ meta: "56000000", tiktok: "45000000", google: "36000000" }, "t31b");
    expect((await khanh.post(`/api/v1/allocation-scenarios/${a.id}/approve`, { payload_hash: a.hash }, idem("t31x"))).statusCode).toBe(202);
    expect((await khanh.post(`/api/v1/allocation-scenarios/${b.id}/approve`, { payload_hash: b.hash }, idem("t31y"))).statusCode).toBe(202);
    const before = (await t.db.tq<any>(T1, "SELECT committed_forecast_minor::text AS c, reserved_minor::text AS r FROM budget_envelopes WHERE id = 'env_2026_11'"))[0];
    await t.drain();
    const after = (await t.db.tq<any>(T1, "SELECT committed_forecast_minor::text AS c, reserved_minor::text AS r FROM budget_envelopes WHERE id = 'env_2026_11'"))[0];
    const used = BigInt(after.c) + BigInt(after.r) - BigInt(before.c) - BigInt(before.r);
    expect(used <= target).toBe(true);
    expect(used > 0n).toBe(true);
    const blocked = await t.db.tq<any>(T1, "SELECT o.id FROM action_operations o JOIN action_plans p ON p.id = o.plan_id WHERE p.proposal_id = ANY($1) AND o.state = 'BLOCKED' AND o.error_code = 'BUDGET_GUARD_REJECTED'", [[a.id, b.id]]);
    expect(blocked.length).toBeGreaterThan(0);
  });

  it("S25/S28: KPI không có kế hoạch đang áp dụng thì không kích hoạt điều phối danh mục", async () => {
    const c = await minh.post("/api/v1/allocation-scenarios", { base_scenario_id: "scn_current", vector: { meta: "72000000", tiktok: "35000000", google: "37000000" } }, idem("gate"));
    const id = c.json().data.id;
    await minh.post(`/api/v1/allocation-scenarios/${id}/simulate`, {}, idem("gates"));
    await t.db.tq(T1, "UPDATE goal_plans SET state = 'draft' WHERE id = 'gp_2026_11'");
    const sub = await minh.post(`/api/v1/allocation-scenarios/${id}/submit`, {}, idem("gateu"));
    expect(sub.statusCode).toBe(422);
    expect(sub.json().error.message_vi).toContain("không kích hoạt điều phối");
    await t.db.tq(T1, "UPDATE goal_plans SET state = 'active' WHERE id = 'gp_2026_11'");
  });
});
