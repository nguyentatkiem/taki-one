/**
 * Test nhóm G6 (S35-S40): doanh thu và attribution (T023-T027), thử nghiệm + bài học (T091-T093), agent,
 * policy (T094, T095), vận hành (jobs cách ly tenant, dead letter dry-run), trợ lý (abstain + trích dẫn), lịch báo cáo.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

/** Đăng nhập một lần cho mỗi email (API giới hạn 10 lần đăng nhập/10 phút/email). */
const sessions = new Map<string, Agent>();
async function as(email: string): Promise<Agent> {
  const hit = sessions.get(email);
  if (hit) return hit;
  const a = await t.login(email, email === "bao@example.com" ? { tenantId: "tn_taki" } : {});
  sessions.set(email, a);
  return a;
}

const data = (r: { body: string }) => JSON.parse(r.body).data;
const body = (r: { body: string }) => JSON.parse(r.body);

describe("S35 doanh thu và attribution", () => {
  it("T026/T027: mẫu số cohort đúng, tách tỷ lệ theo đơn và theo khách mới", async () => {
    const lan = await as("lan@example.com");
    const r = await lan.get("/api/v1/revenue");
    expect(r.statusCode).toBe(200);
    const d = data(r);
    expect(d.cohort.valid_leads).toBe(400);
    expect(d.cohort.qualified_leads).toBe(320);
    expect(d.cohort.qualified_rate).toMatchObject({ numerator: 320, denominator: 400 });
    expect(d.cohort.qualified_rate.value).toBeCloseTo(0.8, 10);
    expect(d.cohort.close_rate).toMatchObject({ numerator: 80, denominator: 320 });
    expect(d.cohort.close_rate.value).toBeCloseTo(0.25, 10);
    expect(d.cohort.close_rate.label).toContain("đơn");
    // Khách mới là chỉ số khác (72 khách mới), không gọi là tỷ lệ theo khách khi đếm đơn
    expect(d.cohort.new_customers).toBe(72);
    expect(d.cohort.new_customer_rate.denominator).toBe(320);
    expect(d.cohort.new_customer_rate.label).toContain("khách");
    expect(d.sessions.value).toBe(42000);
    expect(d.attribution.attributed_by_currency.VND).toBe("480000000");
    expect(d.identity).toMatchObject({ valid_leads: 400, with_landing_page: 250 });
    expect(d.contribution.value).toBeNull();
    expect(d.contribution.reason_null).toContain("COGS");
  });

  it("T024: đơn có credit xung đột (tổng 1,2) bị loại và liệt kê ở đối soát", async () => {
    const lan = await as("lan@example.com");
    const d = data(await lan.get("/api/v1/revenue"));
    expect(d.attribution.conflicts).toHaveLength(1);
    expect(d.attribution.conflicts[0]).toMatchObject({ order_id: "CRM-O00082" });
    expect(d.attribution.conflicts[0].total).toBeCloseTo(1.2, 6);
    const rec = data(await lan.get("/api/v1/attribution-reconciliation"));
    expect(rec.excluded.conflicts.map((c: { order_id: string }) => c.order_id)).toEqual(["CRM-O00082"]);
    expect(rec.checks.find((c: { key: string }) => c.key === "credit_le_one").ok).toBe(false);
    expect(rec.attributed_by_currency.VND).toBe("480000000");
    const conflictOrders = data(await lan.get("/api/v1/revenue/orders?filter=conflict"));
    expect(conflictOrders.items.map((o: { order_id: string }) => o.order_id)).toEqual(["CRM-O00082"]);
    expect(conflictOrders.items[0].attributed_minor).toBe("0");
  });

  it("T023: đơn hoàn tiền sau kỳ giữ revision cũ, doanh thu dùng revision hiện hành", async () => {
    const lan = await as("lan@example.com");
    const o = data(await lan.get("/api/v1/revenue/orders/CRM-O00081"));
    expect(o.revisions).toHaveLength(2);
    expect(o.revisions[0]).toMatchObject({ revision: 1, status: "confirmed", is_current: false, net_minor: "6000000" });
    expect(o.revisions[1]).toMatchObject({ revision: 2, status: "refunded", is_current: true, net_minor: "0" });
    expect(o.current_revision).toBe(2);
    const d = data(await lan.get("/api/v1/revenue"));
    expect(d.refund_adjustments.find((a: { order_id: string }) => a.order_id === "CRM-O00081")).toMatchObject({ previous_status: "confirmed", status: "refunded", revision: 2 });
    // 80 đơn × giá đã định = 480 triệu: đơn hoàn tiền không cộng vào doanh thu phân bổ
    expect(d.attribution.attributed_by_currency.VND).toBe("480000000");
    const raw = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM crm_orders WHERE external_id = 'CRM-O00081'");
    expect(raw[0].n).toBe(2);
  });

  it("T025: chi phí USD không cộng vào VND; tỷ lệ đặt đúng tên, không phải ROI", async () => {
    const lan = await as("lan@example.com");
    const d = data(await lan.get("/api/v1/revenue"));
    expect(d.cost.by_currency).toEqual({ USD: "4900", VND: "90000000" });
    expect(d.cost.usd_excluded.minor).toBe("4900");
    expect(d.cost.revenue_to_cost.label).toContain("không phải ROI");
    expect(d.cost.revenue_to_cost.value).toBeCloseTo(480 / 90, 6);
    expect(d.cost.revenue_to_cost.denominator).toBe(90_000_000);
    expect(d.cohorts[0].seo_cost_by_currency.VND).toBe("90000000");
  });

  it("chi phí ẩn khi thiếu cost.read; PII che khi thiếu pii.read; viewer không vào được", async () => {
    const minh = await as("minh@example.com");
    const d = data(await minh.get("/api/v1/revenue"));
    expect(d.cost).toBeNull();
    expect(d.cohorts[0].seo_cost_by_currency).toBeNull();
    const orders = data(await minh.get("/api/v1/revenue/orders?limit=5"));
    expect(orders.items[0].customer).toContain("•••");
    const huy = await as("huy@example.com");
    expect((await huy.get("/api/v1/revenue")).statusCode).toBe(403);
  });

  it("chọn mô hình tuyến tính tách organic assisted; chạy lại attribution trả 202 + job, tính lại không đổi", async () => {
    const linh = await as("linh@example.com");
    const lin = data(await linh.get("/api/v1/revenue?model=demo_linear_v1"));
    expect(lin.model.version).toBe("demo_linear_v1");
    expect(lin.attribution.conflicts).toHaveLength(0);
    expect(lin.attribution.organic_assisted.orders).toBeGreaterThan(0);
    expect((await linh.get("/api/v1/revenue?model=khong_ton_tai")).statusCode).toBe(422);
    const r = await linh.post("/api/v1/attribution-runs", { model_version: "demo_last_non_direct_v1" }, idem());
    expect(r.statusCode).toBe(202);
    const out = data(r);
    expect(out.result.changed).toBe(false);
    expect(out.result.attributed_by_currency.VND).toBe("480000000");
    const job = data(await linh.get(out.status_url));
    expect(job.state).toBe("done");
    const lan = await as("lan@example.com");
    expect((await lan.post("/api/v1/attribution-runs", { model_version: "demo_last_non_direct_v1" }, idem())).statusCode).toBe(403);
  });
});

describe("S36 thử nghiệm và bài học", () => {
  it("T091: thử nghiệm ngày 9/28 → insufficient_evidence, không tuyên bố thắng", async () => {
    const linh = await as("linh@example.com");
    const e = data(await linh.get("/api/v1/experiments/exp_title_benefit"));
    expect(e.observed_days).toBe(9);
    const r = await linh.post("/api/v1/experiments/exp_title_benefit/evaluate", { expected_version: e.version }, idem());
    expect(r.statusCode).toBe(202);
    const out = data(r);
    expect(out.result.verdict).toBe("insufficient_evidence");
    expect(out.result.reasons.join(" ")).toContain("9/28");
    expect(out.status).toBe("running");
    expect((await linh.post("/api/v1/experiments/exp_title_benefit/evaluate", { expected_version: e.version }, idem())).statusCode).toBe(409);
  });

  it("T092: chỉ trước/sau → kết luận quan sát, có biến nhiễu, không cho phép claim nhân quả", async () => {
    const linh = await as("linh@example.com");
    const e = data(await linh.get("/api/v1/experiments/exp_faq_prepost"));
    const out = data(await linh.post("/api/v1/experiments/exp_faq_prepost/evaluate", { expected_version: e.version }, idem()));
    expect(out.result.method).toContain("trước/sau");
    expect(out.result.causal_claim_allowed).toBe(false);
    expect(out.result.reasons.join(" ")).toContain("Không có nhóm đối chứng");
  });

  it("đăng ký thử nghiệm theo zExperimentInput; không mặc định 7 ngày; nhóm trùng URL bị từ chối", async () => {
    const linh = await as("linh@example.com");
    const base = { site_id: "site_academy", name: "Thử nghiệm FAQ nhóm CRM", hypothesis: "FAQ cuối bài tăng clicks nhóm bài CRM", primary_metric: "gsc_clicks", unit_type: "page", treatment_ids: ["/blog/crm-cho-doanh-nghiep-nho/"], comparison_ids: ["/blog/kpi-okr-cho-sme/"], baseline_snapshot_ids: ["snap_overview_nov"], analysis_plan: "So sánh chênh lệch clicks trung bình mỗi URL", assignment: "Ghép cặp hai bài cùng template", min_units: 1, cooldown_days: 14 };
    expect((await linh.post("/api/v1/experiments", base, idem())).statusCode).toBe(422); // thiếu observation_days
    const bad = await linh.post("/api/v1/experiments", { ...base, observation_days: 21, comparison_ids: ["/blog/crm-cho-doanh-nghiep-nho/"] }, idem());
    expect(bad.statusCode).toBe(422);
    const extra = await linh.post("/api/v1/experiments", { ...base, observation_days: 21, tenant_id: "tn_beta" }, idem());
    expect(extra.statusCode).toBe(422);
    const ok = await linh.post("/api/v1/experiments", { ...base, observation_days: 21 }, idem());
    expect(ok.statusCode).toBe(201);
    const d = data(await linh.get(`/api/v1/experiments/${data(ok).id}`));
    expect(d.status).toBe("draft");
    expect(d.observation_days).toBe(21);
    expect(d.units.find((u: { arm: string }) => u.arm === "treatment").baseline_value).toBeGreaterThan(0);
  });

  it("bài học: người đề xuất không tự duyệt; chuyển trạng thái sai bị từ chối; scope không vượt thử nghiệm", async () => {
    const lan = await as("lan@example.com");
    const list = data(await lan.get("/api/v1/lessons")).items;
    const own = list.find((l: { id: string }) => l.id === "les_cta_position");
    const self = await lan.post("/api/v1/lessons/les_cta_position/review", { action: "review", expected_version: own.version }, idem());
    expect(self.statusCode).toBe(403);
    expect(body(self).code).toBe("SELF_APPROVAL_FORBIDDEN");
    const cand = list.find((l: { id: string }) => l.id === "les_title_benefit");
    const jump = await lan.post("/api/v1/lessons/les_title_benefit/review", { action: "activate", expected_version: cand.version, expires_at: "2027-03-31" }, idem());
    expect(jump.statusCode).toBe(409);
    const rev = await lan.post("/api/v1/lessons/les_title_benefit/review", { action: "review", expected_version: cand.version, note: "Đã đọc bằng chứng" }, idem());
    expect(rev.statusCode).toBe(200);
    // Quy tắc hai người: Lan vừa xem xét thì không tự phê duyệt
    const twice = await lan.post("/api/v1/lessons/les_title_benefit/review", { action: "approve", expected_version: cand.version + 1 }, idem());
    expect(twice.statusCode).toBe(403);
    const bao = await as("bao@example.com");
    const wide = await bao.post("/api/v1/lessons/les_title_benefit/review", { action: "approve", expected_version: cand.version + 1, scope: { site_ids: ["site_academy", "site_remin"] } }, idem());
    expect(wide.statusCode).toBe(422);
    const ok = await bao.post("/api/v1/lessons/les_title_benefit/review", { action: "approve", expected_version: cand.version + 1, scope: { site_ids: ["site_academy"], locale: "vi-VN" } }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).state).toBe("approved");
  });
});

describe("S37 agent", () => {
  it("12 agent, A08 cần hồi quy, chi phí ẩn khi thiếu cost.read, DAG không vòng", async () => {
    const lan = await as("lan@example.com");
    const d = data(await lan.get("/api/v1/agents"));
    expect(d.agents).toHaveLength(12);
    expect(d.agents.find((a: { code: string }) => a.code === "A08").state).toBe("regression_required");
    expect(d.agents.find((a: { code: string }) => a.code === "A10").launchable).toBe(false);
    expect(d.dag.cycle).toBeNull();
    expect(d.dag.edges.length).toBeGreaterThan(0);
    expect(d.budget.actual_minor ?? d.budget.settled_minor).toBeDefined();
    const minh = await as("minh@example.com");
    const runs = data(await minh.get("/api/v1/agent-runs?limit=50"));
    expect(runs.every((r: { cost_actual_minor: string | null }) => r.cost_actual_minor === null)).toBe(true);
  });

  it("tạm dừng/tiếp tục cần quyền, có expected_version; A08 tiếp tục quay về cần hồi quy", async () => {
    const lan = await as("lan@example.com");
    expect((await lan.patch("/api/v1/agents/A08", { status: "paused", expected_version: 1, reason: "Thử quyền" }, idem())).statusCode).toBe(403);
    const bao = await as("bao@example.com");
    const p1 = await bao.patch("/api/v1/agents/A08", { status: "paused", expected_version: 1, reason: "Chờ bộ hồi quy mới" }, idem());
    expect(p1.statusCode).toBe(200);
    expect((await bao.patch("/api/v1/agents/A08", { status: "active", expected_version: 1, reason: "Phiên bản cũ" }, idem())).statusCode).toBe(409);
    const p2 = await bao.patch("/api/v1/agents/A08", { status: "active", expected_version: 2, reason: "Mở lại sau kiểm tra" }, idem());
    expect(data(p2).status).toBe("regression_required");
    const a = await t.db.tq("tn_taki", "SELECT 1 FROM audit_events WHERE action IN ('agent.pause','agent.resume') AND object_id = 'A08'");
    expect(a.length).toBe(2);
  });
});

describe("S38 policy và ngân sách", () => {
  it("T094: policy do agent đề xuất nâng hạn mức bị đánh dấu và không duyệt/kích hoạt được (có audit)", async () => {
    const bao = await as("bao@example.com");
    const list = data(await bao.get("/api/v1/policies")).items;
    const ag = list.find((p: { id: string }) => p.id === "pol_academy_v4_agent");
    expect(ag.violations.length).toBeGreaterThanOrEqual(2);
    const r = await bao.post("/api/v1/policies/pol_academy_v4_agent/approve", { expected_version: ag.version }, idem());
    expect(r.statusCode).toBe(422);
    expect(body(r).code).toBe("POLICY_REJECTED");
    const a = await t.db.tq("tn_taki", "SELECT 1 FROM audit_events WHERE action = 'policy.escalation_blocked' AND object_id = 'pol_academy_v4_agent'");
    expect(a.length).toBe(1);
    const still = (await t.db.tq<{ state: string }>("tn_taki", "SELECT state FROM automation_policies WHERE id = 'pol_academy_v4_agent'"))[0];
    expect(still.state).toBe("draft");
  });

  it("người đề xuất không tự duyệt; vòng đời đề xuất → duyệt → kích hoạt tạo revision, bản cũ superseded", async () => {
    const lan = await as("lan@example.com");
    const active = data(await lan.get("/api/v1/policies")).items.find((p: { id: string }) => p.id === "pol_academy_v3");
    const input = { site_id: "site_academy", name: "Xuất bản có duyệt v4 · giảm hạn mức", autonomy_level: "reviewed_publish", allow_operations: ["content.create", "content.update", "content.schedule", "links.patch", "schema.patch"], allowed_paths: ["/blog/*", "/khoa-hoc/*", "/en/*"], blocked_paths: ["/gio-hang*", "/tai-khoan*", "/thanh-toan*", "/wp-admin*"], max_changed_urls_per_day: 10, monthly_ai_budget_minor: 8_000_000, currency: "VND", required_approver_roles: ["seo_lead", "owner"] };
    expect((await lan.post("/api/v1/policies", { ...input, expected_version: active.version - 1 }, idem())).statusCode).toBe(409);
    const c = await lan.post("/api/v1/policies", { ...input, expected_version: active.version }, idem());
    expect(c.statusCode).toBe(201);
    const id = data(c).id;
    expect((await lan.post(`/api/v1/policies/${id}/approve`, { expected_version: 1 }, idem())).statusCode).toBe(403); // thiếu policy.approve
    const bao = await as("bao@example.com");
    expect((await bao.post(`/api/v1/policies/${id}/activate`, { expected_version: 1 }, idem())).statusCode).toBe(409); // chưa duyệt
    expect((await bao.post(`/api/v1/policies/${id}/approve`, { expected_version: 1 }, idem())).statusCode).toBe(200);
    expect((await bao.post(`/api/v1/policies/${id}/activate`, { expected_version: 2 }, idem())).statusCode).toBe(200);
    const rows = await t.db.tq<{ id: string; state: string }>("tn_taki", "SELECT id, state FROM automation_policies WHERE id IN ('pol_academy_v3', $1) ORDER BY id", [id]);
    expect(rows.find((x) => x.id === "pol_academy_v3")!.state).toBe("superseded");
    expect(rows.find((x) => x.id === id)!.state).toBe("active");
    const revs = await t.db.tq("tn_taki", "SELECT 1 FROM policy_revisions WHERE policy_id = $1", [id]);
    expect(revs.length).toBe(1);
  });

  it("Owner tự đề xuất rồi tự duyệt bị chặn (SELF_APPROVAL_FORBIDDEN)", async () => {
    const bao = await as("bao@example.com");
    const active = data(await bao.get("/api/v1/policies?site_id=site_academy")).items.find((p: { state: string }) => p.state === "active");
    const c = await bao.post("/api/v1/policies", { site_id: "site_academy", name: "Academy chỉ nháp (Owner đề xuất)", autonomy_level: "draft", allow_operations: ["content.create"], allowed_paths: ["/blog/*"], blocked_paths: ["/gio-hang*"], max_changed_urls_per_day: 3, monthly_ai_budget_minor: 2_000_000, currency: "VND", required_approver_roles: ["seo_lead"], expected_version: active.version }, idem());
    expect(c.statusCode).toBe(201);
    const r = await bao.post(`/api/v1/policies/${data(c).id}/approve`, { expected_version: 1 }, idem());
    expect(r.statusCode).toBe(403);
    expect(body(r).code).toBe("SELF_APPROVAL_FORBIDDEN");
  });

  it("mô phỏng chạy policy engine, không ghi gì; robots luôn rủi ro tối đa", async () => {
    const lan = await as("lan@example.com");
    const before = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM audit_events");
    const r = await lan.post("/api/v1/policies/pol_academy_v3/simulate", {});
    expect(r.statusCode).toBe(200);
    const d = data(r);
    expect(d.results.find((x: { operation: string }) => x.operation === "robots.patch").risk).toBe("critical");
    expect(d.results.find((x: { operation: string; label: string }) => x.label.includes("giỏ hàng")).allowed).toBe(false);
    const after = await t.db.tq<{ n: number }>("tn_taki", "SELECT count(*)::int AS n FROM audit_events");
    expect(after[0].n).toBe(before[0].n);
  });

  it("T095: reserved không cộng vào actual", async () => {
    const lan = await as("lan@example.com");
    const d = data(await lan.get("/api/v1/budgets?month=2026-11"));
    const llm = d.items.find((b: { category: string }) => b.category === "llm");
    const raw = (await t.db.tq<{ s: string; r: string }>("tn_taki", "SELECT settled_minor::text AS s, reserved_minor::text AS r FROM budgets WHERE id = 'bud_academy_llm'"))[0];
    expect(llm.actual_minor).toBe(raw.s);
    expect(llm.reserved_minor).toBe(raw.r);
    expect(BigInt(llm.available_minor)).toBe(BigInt(llm.cap_minor) - BigInt(raw.s) - BigInt(raw.r));
    const minh = await as("minh@example.com");
    const hidden = data(await minh.get("/api/v1/budgets?month=2026-11"));
    expect(hidden.cost_hidden).toBe(true);
    expect(hidden.items[0].cap_minor).toBeNull();
  });
});

describe("S39 vận hành", () => {
  it("danh sách job chỉ trong tenant + dự án, lỗi đã redact", async () => {
    const lan = await as("lan@example.com");
    const r = await lan.get("/api/v1/jobs?limit=200");
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("job_g6_beta_sync");
    expect(r.body).not.toContain("Beta: lỗi nội bộ");
    expect(r.body).not.toContain("DEMOSECRETVALUE");
    const ids = data(r).items.map((j: { id: string }) => j.id);
    expect(ids).toContain("job_g6_sync_drift");
    const dl = data(await lan.get("/api/v1/dead-letters"));
    expect(dl.items.map((x: { id: string }) => x.id)).not.toContain("dl_g6_beta");
    const thanh = await as("thanh@example.com");
    const beta = data(await thanh.get("/api/v1/jobs?limit=200"));
    expect(beta.items.map((j: { id: string }) => j.id)).toEqual(["job_g6_beta_sync"]);
  });

  it("dead letter replay dry-run không ghi gì; lệnh unknown bị chặn; replay thật tạo job + audit", async () => {
    const lan = await as("lan@example.com");
    const count = async () => (await t.db.system.query<{ j: number; a: number; k: number; d: number }>("SELECT (SELECT count(*)::int FROM jobs) AS j, (SELECT count(*)::int FROM audit_events) AS a, (SELECT count(*)::int FROM idempotency_keys) AS k, (SELECT count(*)::int FROM dead_letters WHERE replayed_at IS NOT NULL) AS d")).rows[0];
    const before = await count();
    const dry = await lan.post("/api/v1/dead-letters/dl_g6_sync_1127/replay", { dry_run: true });
    expect(dry.statusCode).toBe(200);
    expect(data(dry)).toMatchObject({ dry_run: true, allowed: true });
    const blocked = data(await lan.post("/api/v1/dead-letters/dl_g6_publish_unknown/replay", { dry_run: true }));
    expect(blocked.allowed).toBe(false);
    expect(blocked.blockers.join(" ")).toContain("đối soát");
    expect(await count()).toEqual(before);
    const real = await lan.post("/api/v1/dead-letters/dl_g6_sync_1127/replay", { dry_run: false, reason: "Lỗi DB tạm thời đã hết" }, idem());
    expect(real.statusCode).toBe(202);
    const after = await count();
    expect(after.j).toBe(before.j + 1);
    expect(after.d).toBe(before.d + 1);
    expect((await lan.post("/api/v1/dead-letters/dl_g6_sync_1127/replay", { dry_run: false, reason: "Thử lại lần hai" }, idem())).statusCode).toBe(409);
    expect((await lan.post("/api/v1/dead-letters/dl_g6_beta/replay", { dry_run: true })).statusCode).toBe(404);
  });

  it("xác nhận cảnh báo cần lý do + expected_version; viewer không thao tác được", async () => {
    const minh = await as("minh@example.com");
    const list = data(await minh.get("/api/v1/alerts?status=open")).items;
    const a = list.find((x: { id: string }) => x.id === "alr_ga4_drift");
    expect((await minh.post(`/api/v1/alerts/${a.id}/ack`, { expected_version: a.version, reason: "ok" }, idem())).statusCode).toBe(422);
    const ok = await minh.post(`/api/v1/alerts/${a.id}/ack`, { expected_version: a.version, reason: "Đang cập nhật mapping GA4" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).status).toBe("acknowledged");
    const duc = await as("duc@example.com");
    expect((await duc.post(`/api/v1/alerts/alr_kw_rate/ack`, { expected_version: 1, reason: "Thử quyền vận hành" }, idem())).statusCode).toBe(403);
  });

  it("audit CSV chống formula injection và ghi audit việc xuất", async () => {
    const bao = await as("bao@example.com");
    await t.db.tq("tn_taki", "INSERT INTO audit_events (id, tenant_id, project_id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, trace_id, occurred_at) VALUES ('aud_g6_formula','tn_taki','prj_academy','usr_lan','Phạm Ngọc Lan','user','test.formula','project','prj_academy','=HYPERLINK(\"http://x\")','trc_g6','2026-11-29T01:00:00Z')");
    const r = await bao.get("/api/v1/audit-events/export.csv?action=test");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("'=HYPERLINK");
    const a = await t.db.tq("tn_taki", "SELECT 1 FROM audit_events WHERE action = 'export.audit_csv'");
    expect(a.length).toBe(1);
    const nam = await as("nam@example.com");
    expect((await nam.get("/api/v1/audit-events")).statusCode).toBe(403);
  });
});

describe("S40 trợ lý và báo cáo", () => {
  it("câu hỏi về clicks → số tính bằng code kèm trích dẫn nguồn và ngày dữ liệu", async () => {
    const bao = await as("bao@example.com");
    const r = await bao.post("/api/v1/assistant/queries", { question: "Clicks 28 ngày qua là bao nhiêu?" }, idem());
    expect(r.statusCode).toBe(201);
    const d = data(r);
    expect(d.status).toBe("answered");
    const f = d.answer.facts.find((x: { key: string }) => x.key === "gsc_clicks");
    expect(f.value).toBe(48000);
    expect(f.data_through).toBe("2026-11-28");
    expect(d.answer.citations[0].source).toContain("GSC");
    const saved = await t.db.tq("tn_taki", "SELECT status FROM assistant_queries WHERE id = $1", [d.id]);
    expect(saved[0]).toMatchObject({ status: "answered" });
  });

  it("câu hỏi ngoài dữ liệu → abstain, không bịa số", async () => {
    const bao = await as("bao@example.com");
    for (const q of ["Đối thủ X doanh thu bao nhiêu?", "Bao giờ website lên TOP 1?"]) {
      const d = data(await bao.post("/api/v1/assistant/queries", { question: q }, idem()));
      expect(d.status).toBe("abstained");
      expect(d.answer.facts).toHaveLength(0);
      expect(d.answer.abstain_reason).toBeTruthy();
    }
  });

  it("tạo báo cáo tuần trả 202 + job, nội dung có evidence", async () => {
    const lan = await as("lan@example.com");
    const r = await lan.post("/api/v1/reports", { kind: "weekly_seo" }, idem());
    expect(r.statusCode).toBe(202);
    const rep = data(await lan.get(`/api/v1/reports/${data(r).report_run_id}`));
    expect(rep.status).toBe("ready");
    expect(rep.evidence.length).toBeGreaterThan(0);
    expect(rep.content.metrics.find((m: { key: string }) => m.key === "gsc_clicks").value).toBeGreaterThan(0);
    expect(rep.period_end).toBe("2026-11-28");
  });

  it("lịch gửi: người nhận chưa duyệt không kích hoạt; người có quyền duyệt rồi mới kích hoạt", async () => {
    const lan = await as("lan@example.com");
    const d = data(await lan.get("/api/v1/report-schedules")).find((x: { id: string }) => x.id === "rpt_def_technical");
    expect(d.recipients_approved).toBe(false);
    const r = await lan.post("/api/v1/report-schedules/rpt_def_technical/activate", { expected_version: d.version }, idem());
    expect(r.statusCode).toBe(422);
    expect(body(r).code).toBe("POLICY_REJECTED");
    expect((await lan.post("/api/v1/report-schedules/rpt_def_technical/approve-recipients", { expected_version: d.version }, idem())).statusCode).toBe(403);
    const bao = await as("bao@example.com");
    expect((await bao.post("/api/v1/report-schedules/rpt_def_technical/approve-recipients", { expected_version: d.version }, idem())).statusCode).toBe(200);
    const ok = await lan.post("/api/v1/report-schedules/rpt_def_technical/activate", { expected_version: d.version + 1 }, idem());
    expect(ok.statusCode).toBe(200);
    expect(data(ok).delivery.email).toBe("not_supported");
    // Đổi người nhận sau khi duyệt → lịch tạm dừng, phải duyệt lại
    const upd = await lan.post("/api/v1/report-schedules", { id: "rpt_def_technical", expected_version: d.version + 2, name: "Tình trạng kỹ thuật hàng tháng", kind: "technical", metrics: ["technical_issues"], site_id: "site_academy", recipients: ["bao@example.com", "nguoi-moi@example.com"], schedule_cron: "0 8 1 * *", timezone: "Asia/Ho_Chi_Minh" }, idem());
    expect(upd.statusCode).toBe(200);
    expect(data(upd)).toMatchObject({ status: "paused", recipients_approved: false });
  });

  it("trang chủ trợ lý: việc chờ duyệt có link chứng cứ, không có thao tác duyệt trực tiếp", async () => {
    const bao = await as("bao@example.com");
    const d = data(await bao.get("/api/v1/assistant/home"));
    expect(d.kpis.clicks.value).toBe(48000);
    expect(d.approvals.length).toBeGreaterThan(0);
    for (const a of d.approvals) expect(a.href).toMatch(/^\//);
    expect(d.schedules.find((s: { id: string }) => s.id === "rpt_def_weekly_seo").recipients_approved).toBe(true);
  });
});

describe("G6 smoke: mọi GET trả 200 đúng quyền, 403 khi thiếu quyền", () => {
  const paths = ["/api/v1/revenue", "/api/v1/revenue/orders?filter=adjusted", "/api/v1/attribution-reconciliation?model=demo_linear_v1", "/api/v1/experiments", "/api/v1/experiments/exp_meta_desc", "/api/v1/lessons", "/api/v1/agents", "/api/v1/agent-runs?agent_code=A09", "/api/v1/agent-runs/run_link_failed/trace", "/api/v1/policies", "/api/v1/policies/pol_academy_v4_agent", "/api/v1/budgets", "/api/v1/operations/summary", "/api/v1/alerts?severity=high", "/api/v1/incidents", "/api/v1/jobs?queue=sync", "/api/v1/dead-letters", "/api/v1/audit-events?action=policy", "/api/v1/assistant/home", "/api/v1/reports", "/api/v1/reports/rpt_run_w48", "/api/v1/report-schedules"];
  it("SEO Lead đọc được toàn bộ màn G6", async () => {
    const lan = await as("lan@example.com");
    for (const p of paths) {
      const r = await lan.get(p);
      expect(r.statusCode, `${p}: ${r.body.slice(0, 200)}`).toBe(200);
    }
  });
  it("viewer agency và writer bị chặn ở màn không có quyền", async () => {
    const nam = await as("nam@example.com");
    for (const p of ["/api/v1/policies", "/api/v1/operations/summary", "/api/v1/revenue", "/api/v1/experiments", "/api/v1/jobs"]) expect((await nam.get(p)).statusCode, p).toBe(403);
    expect((await nam.get("/api/v1/agents")).statusCode).toBe(200);
    expect((await nam.post("/api/v1/agent-runs", { agent_code: "A07", mission: "Viết thử bài mới" }, idem())).statusCode).toBe(403);
  });
  it("tóm tắt vận hành: nguồn hết hạn của dự án khác không lẫn vào; lệnh unknown không cho retry", async () => {
    const lan = await as("lan@example.com");
    const s = data(await lan.get("/api/v1/operations/summary"));
    expect(s.sources.every((x: { id: string }) => !x.id.includes("angia"))).toBe(true);
    const unknown = s.reconcile.find((c: { id: string }) => c.id === "cmd_publish_timeout");
    expect(unknown.retry_allowed).toBe(false);
    expect(s.notes.join(" ")).toContain("không gỡ bài đã đăng");
  });
});
