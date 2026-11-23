/** Test G6 · Hiệu suất và phát triển (S31-S37): KPI, scorecard, check-in, đánh giá 360, hiệu chỉnh, khiếu nại, năng lực. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type TestApp } from "./testkit";
import { forbiddenFactors } from "./routes/modules/g6-common";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const item = (sc: any, code: string) => sc.items.find((i: any) => i.code === code);

describe("S32 Thư viện KPI", () => {
  it("thư viện có hướng tốt, tử/mẫu, nguồn, mẫu tối thiểu, trần; bản sửa nháp không thay bản đang dùng", async () => {
    const a = await t.login("lan@example.com");
    const r = await a.get("/api/v1/metric-definitions");
    expect(r.statusCode).toBe(200);
    const items = r.json().data.items;
    const rev = items.find((x: any) => x.id === "md_revenue");
    expect(rev).toMatchObject({ direction: "higher_better", status: "active", cap: "120", missing_policy: "null_with_coverage" });
    expect(rev.usage_count).toBeGreaterThan(0);
    const q = items.find((x: any) => x.id === "md_quality");
    expect(q).toMatchObject({ min_sample: 30, numerator: expect.any(String), denominator: expect.any(String) });
    expect(items.find((x: any) => x.id === "md_revenue_r2")).toMatchObject({ status: "draft", supersedes_id: "md_revenue", revision: 2 });
  });

  it("không cho định nghĩa KPI từ số tin nhắn/click/giờ online", async () => {
    const a = await t.login("lan@example.com");
    const r = await a.post("/api/v1/metric-definitions", { code: "KPI-MSG", name: "Số tin nhắn gửi khách mỗi ngày", unit: "count", direction: "higher_better", aggregation: "sum", source: "Zalo", window_desc: "Tháng", frequency: "monthly", data_lag_days: 0, min_sample: null, owner: "Trưởng nhóm", cap: "120", missing_policy: "null_with_coverage", quality_gate: "Không", formula: "Đếm tin nhắn", measure_kind: "outcome", job_families: ["Kinh doanh"] }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("VALIDATION_FAILED");
  });

  it("tạo KPI nháp, người tạo không tự duyệt, bản sửa được duyệt thì bản cũ ngừng giao mới", async () => {
    const lan = await t.login("lan@example.com");
    const body = { code: "KPI-NPS", name: "Chỉ số giới thiệu học viên (NPS)", unit: "count", direction: "higher_better", aggregation: "mean", source: "Khảo sát học viên", window_desc: "Quý", frequency: "quarterly", data_lag_days: 7, min_sample: 30, owner: "Trưởng khối Đào tạo", cap: "110", missing_policy: "null_with_coverage", quality_gate: "Mỗi học viên một phiếu", formula: "Điểm = thực tế / mục tiêu × 100", measure_kind: "quality", job_families: ["Đào tạo"] };
    const c = await lan.post("/api/v1/metric-definitions", body, idem());
    expect(c.statusCode).toBe(201);
    const id = c.json().data.id;
    expect(c.json().data.status).toBe("draft");
    const self = await lan.post(`/api/v1/metric-definitions/${id}/approve`, { expected_version: 1 }, idem());
    expect(self.statusCode).toBe(403);
    expect(self.json().code).toBe("SEGREGATION_VIOLATION");
    const bao = await t.login("bao@example.com");
    expect((await bao.post(`/api/v1/metric-definitions/${id}/approve`, { expected_version: 1 }, idem())).json().data.status).toBe("active");
    const v2 = await lan.post("/api/v1/metric-definitions", { ...body, name: "NPS học viên (bản sửa)", supersedes_id: id }, idem());
    expect(v2.statusCode).toBe(201);
    expect(v2.json().data.revision).toBe(2);
    await bao.post(`/api/v1/metric-definitions/${v2.json().data.id}/approve`, { expected_version: 1 }, idem());
    const list = (await lan.get("/api/v1/metric-definitions")).json().data.items;
    expect(list.find((x: any) => x.id === id).status).toBe("retired");
    expect(list.find((x: any) => x.id === v2.json().data.id).status).toBe("active");
  });

  it("kiểm tra công thức: thực tế 0 theo zero policy, thiếu là N/A, vượt trần bị chặn, mẫu nhỏ tạm tính", async () => {
    const a = await t.login("lan@example.com");
    const r = await a.post("/api/v1/metric-validations", { metric_definition_id: "md_complaint", target: "0.02" });
    expect(r.statusCode).toBe(200);
    const cases = r.json().data.cases;
    const zero = cases.find((c: any) => c.label === "Thực tế = 0");
    expect(zero).toMatchObject({ status: "scored", score: "120" });
    expect(cases.find((c: any) => c.label === "Thiếu dữ liệu")).toMatchObject({ status: "missing", score: null });
    expect(cases.find((c: any) => c.label === "Vượt trần")).toMatchObject({ capped: true, score: "120" });
    expect(cases.find((c: any) => c.label.startsWith("Mẫu nhỏ")).status).toBe("provisional");
    expect(r.json().data.checks.find((c: any) => c.code === "ZERO_POLICY").ok).toBe(true);
  });
});

describe("S33 Scorecard và chấm điểm", () => {
  it("T087 NV001 thực tế 110/90/100, trọng số 50/30/20 → 102 điểm", async () => {
    const a = await t.login("linh@example.com");
    const r = await a.get("/api/v1/scorecards/sc_nv001_2026_11");
    expect(r.statusCode).toBe(200);
    const sc = r.json().data;
    expect(sc).toMatchObject({ final_score: "102", coverage: "1", score_status: "final", weights_total: "1" });
    expect(item(sc, "KPI-REV").score).toBe("110");
    expect(item(sc, "KPI-QA").score).toBe("90");
    expect(item(sc, "KPI-OT").score).toBe("100");
  });

  it("T088 thiếu KPI trọng số 30% → coverage 70%, final null, subtotal 75; không thành 0", async () => {
    const a = await t.login("lan@example.com");
    const sc = (await a.get("/api/v1/scorecards/sc_nv003_2026_11")).json();
    expect(sc.data).toMatchObject({ coverage: "0.7", final_score: null, observed_subtotal: "75", score_status: "incomplete" });
    expect(item(sc.data, "KPI-QA")).toMatchObject({ status: "missing", score: null, contribution: null });
    expect(item(sc.data, "KPI-QA").observation.missing_reason).toBeTruthy();
    expect(sc.meta.missing_reasons["KPI-QA"]).toBeTruthy();
  });

  it("T089 thực tế 0 quan sát được khác thiếu dữ liệu", async () => {
    const a = await t.login("lan@example.com");
    const sc = (await a.get("/api/v1/scorecards/sc_nv013_2026_11")).json().data;
    expect(item(sc, "KPI-REV")).toMatchObject({ status: "scored", score: "0" });
    expect(item(sc, "KPI-REV").observation.value).toBe("0");
    expect(sc.coverage).toBe("1");
    expect(sc.final_score).not.toBeNull();
  });

  it("T090 KPI thấp hơn tốt có thực tế 0 dùng zero policy, không chia 0", async () => {
    const a = await t.login("lan@example.com");
    const sc = (await a.get("/api/v1/scorecards/sc_nv108_2026_11")).json().data;
    expect(item(sc, "KPI-CR")).toMatchObject({ status: "scored", score: "120" });
    expect(sc.score_status).toBe("final");
  });

  it("T091 mẫu nhỏ hơn min_sample → tạm tính, không chốt điểm", async () => {
    const a = await t.login("lan@example.com");
    const sc = (await a.get("/api/v1/scorecards/sc_nv004_2026_11")).json().data;
    expect(item(sc, "KPI-QA").status).toBe("provisional");
    expect(item(sc, "KPI-QA").reason).toContain("Mẫu 10");
    expect(sc).toMatchObject({ score_status: "provisional", final_score: null });
  });

  it("kỳ 11/2026: 43/50 scorecard đủ dữ liệu → tỷ lệ 0,86 (số cho Tổng quan)", async () => {
    const a = await t.login("lan@example.com");
    const r = (await a.get("/api/v1/scorecards?period=2026-11&limit=200")).json();
    expect(r.data.summary).toMatchObject({ total: 50, final_count: 43, incomplete_count: 3, provisional_count: 4, complete_ratio: "0.86" });
    expect(r.meta.completeness).toBe("partial");
  });

  it("phạm vi: nhân viên chỉ thấy scorecard của mình, my@ chỉ Marketing, IT admin không thấy của người khác", async () => {
    const linh = await t.login("linh@example.com");
    const l = (await linh.get("/api/v1/scorecards?period=2026-11")).json().data;
    expect(l.items.map((x: any) => x.employee_code)).toEqual(["NV001"]);
    expect((await linh.get("/api/v1/scorecards/sc_nv003_2026_11")).statusCode).toBe(404);
    const my = await t.login("my@example.com");
    const m = (await my.get("/api/v1/scorecards?period=2026-11&limit=200")).json().data;
    expect(m.items).toHaveLength(16);
    expect(m.items.every((x: any) => x.unit_id === "u_mkt")).toBe(true);
    expect((await my.get("/api/v1/scorecards/sc_nv001_2026_11")).statusCode).toBe(404);
    const huy = await t.login("huy@example.com");
    expect((await huy.get("/api/v1/scorecards?period=2026-11")).json().data.items).toHaveLength(0);
  });

  it("T085 trọng số 50/30/20: gửi duyệt → HR duyệt đúng hash → kích hoạt; nhân viên xác nhận riêng", async () => {
    const nam = await t.login("nam@example.com");
    const c = await nam.post("/api/v1/scorecards", { employment_id: "emp_nv001", period: "2027-01", template_code: "TPL-SALES", effective_from: "2027-01-01", acknowledgement_policy: "required" }, idem());
    expect(c.statusCode).toBe(201);
    const sc = c.json().data;
    expect(sc).toMatchObject({ status: "draft", weights_total: "1", weights_ok: true });
    const s = await nam.post(`/api/v1/scorecards/${sc.id}/submit`, { expected_version: 1 }, idem());
    expect(s.statusCode).toBe(200);
    const { approval_id, subject_hash } = s.json().data;
    const selfDecide = await nam.post(`/api/v1/performance-approvals/${approval_id}/decisions`, { decision: "approved", expected_subject_hash: subject_hash }, idem());
    expect(selfDecide.statusCode).toBe(403);
    const lan = await t.login("lan@example.com");
    const d = await lan.post(`/api/v1/performance-approvals/${approval_id}/decisions`, { decision: "approved", expected_subject_hash: subject_hash }, idem());
    expect(d.statusCode).toBe(200);
    expect(d.json().data.result.scorecard_status).toBe("reviewed");
    const act = await nam.post(`/api/v1/scorecards/${sc.id}/activate`, { expected_version: 2, effective_from: "2027-01-01", acknowledgement_policy: "required" }, idem());
    expect(act.statusCode).toBe(200);
    expect(act.json().data).toMatchObject({ status: "active", acknowledged_at: null });
    const linh = await t.login("linh@example.com");
    const ack = await linh.post(`/api/v1/scorecards/${sc.id}/acknowledge`, { expected_version: 3 }, idem());
    expect(ack.statusCode).toBe(200);
    expect(ack.json().data.acknowledged_at).toBeTruthy();
    expect((await linh.post(`/api/v1/scorecards/${sc.id}/acknowledge`, { expected_version: 4 }, idem())).statusCode).toBe(409);
  });

  it("T086 tổng trọng số 90% bị chặn kích hoạt và gửi duyệt; không tự chia lại trọng số", async () => {
    const nam = await t.login("nam@example.com");
    const r = await nam.post("/api/v1/scorecards/sc_nv012_2026_12/activate", { expected_version: 1, effective_from: "2026-12-02", acknowledgement_policy: "required" }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().detail).toContain("90%");
    const s = await nam.post("/api/v1/scorecards/sc_nv012_2026_12/submit", { expected_version: 1 }, idem());
    expect(s.statusCode).toBe(422);
    const w = await t.db.tq("tn_taki", "SELECT sum(weight)::text AS total FROM scorecard_metrics WHERE scorecard_id = 'sc_nv012_2026_12'");
    expect(Number(w[0].total)).toBeCloseTo(0.9);
    const st = await t.db.tq("tn_taki", "SELECT status FROM scorecards WHERE id = 'sc_nv012_2026_12'");
    expect(st[0].status).toBe("draft");
  });

  it("VERSION_CONFLICT khi kích hoạt bằng phiên bản cũ; đúng phiên bản thì kích hoạt được", async () => {
    const nam = await t.login("nam@example.com");
    const r = await nam.post("/api/v1/scorecards/sc_nv006_2026_12/activate", { expected_version: 1, effective_from: "2026-12-01", acknowledgement_policy: "required" }, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ code: "VERSION_CONFLICT", current_version: 2 });
    const ok = await nam.post("/api/v1/scorecards/sc_nv006_2026_12/activate", { expected_version: 2, effective_from: "2026-12-01", acknowledgement_policy: "required" }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.status).toBe("active");
  });

  it("idempotency: cùng khoá gửi lại không tạo scorecard trùng", async () => {
    const nam = await t.login("nam@example.com");
    const h = idem("sc");
    const body = { employment_id: "emp_nv008", period: "2027-01", template_code: "TPL-SALES", effective_from: "2027-01-01", acknowledgement_policy: "required" };
    const r1 = await nam.post("/api/v1/scorecards", body, h);
    const r2 = await nam.post("/api/v1/scorecards", body, h);
    expect(r1.statusCode).toBe(201);
    expect(r2.headers["idempotent-replay"]).toBe("true");
    expect(r2.json().data.id).toBe(r1.json().data.id);
    const n = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM scorecards WHERE employment_id = 'emp_nv008' AND period = '2027-01'");
    expect(n[0].n).toBe(1);
    expect((await nam.post("/api/v1/scorecards", body, idem())).statusCode).toBe(409);
  });

  it("approval scorecard: hash sai → APPROVAL_STALE; hash của fixture khớp thì duyệt được", async () => {
    const lan = await t.login("lan@example.com");
    const list = (await lan.get("/api/v1/performance-approvals?kind=scorecard")).json().data;
    const a = list.find((x: any) => x.subject_id === "sc_nv005_2026_12");
    expect(a.can_decide).toBe(true);
    const bad = await lan.post(`/api/v1/performance-approvals/${a.id}/decisions`, { decision: "approved", expected_subject_hash: "prop:sai" }, idem());
    expect(bad.statusCode).toBe(409);
    expect(bad.json().code).toBe("APPROVAL_STALE");
    const ok = await lan.post(`/api/v1/performance-approvals/${a.id}/decisions`, { decision: "approved", expected_subject_hash: a.subject_hash }, idem());
    expect(ok.statusCode).toBe(200);
    const st = await t.db.tq("tn_taki", "SELECT status FROM scorecards WHERE id = 'sc_nv005_2026_12'");
    expect(st[0].status).toBe("reviewed");
  });

  it("T092 đổi mục tiêu hồi tố bị chặn; hiệu lực tương lai tạo yêu cầu, duyệt xong giữ bản cũ", async () => {
    const nam = await t.login("nam@example.com");
    const sc = (await nam.get("/api/v1/scorecards/sc_nv001_2026_12")).json().data;
    const quality = item(sc, "KPI-QA");
    const retro = await nam.post("/api/v1/scorecards/sc_nv001_2026_12/target-changes", { scorecard_metric_id: quality.scorecard_metric_id, proposed_target: "0.97", effective_from: "2026-11-20", reason: "Nâng chuẩn chất lượng theo quy định mới", expected_version: sc.version }, idem());
    expect(retro.statusCode).toBe(422);
    expect(retro.json().detail).toContain("hồi tố");
    const fut = await nam.post("/api/v1/scorecards/sc_nv001_2026_12/target-changes", { scorecard_metric_id: quality.scorecard_metric_id, proposed_target: "0.97", effective_from: "2026-12-20", reason: "Nâng chuẩn chất lượng theo quy định mới", expected_version: sc.version }, idem());
    expect(fut.statusCode).toBe(201);
    const lan = await t.login("lan@example.com");
    const d = await lan.post(`/api/v1/performance-approvals/${fut.json().data.approval_id}/decisions`, { decision: "approved", expected_subject_hash: fut.json().data.subject_hash }, idem());
    expect(d.statusCode).toBe(200);
    expect(d.json().data.result.state).toBe("applied");
    const rows = await t.db.tq("tn_taki", "SELECT target::text, effective_from::text, effective_to::text FROM scorecard_metrics WHERE scorecard_id = 'sc_nv001_2026_12' AND metric_definition_id = 'md_quality' ORDER BY effective_from");
    expect(rows).toHaveLength(2);
    expect(Number(rows[0].target)).toBeCloseTo(0.95);
    expect(rows[0].effective_to).toBe("2026-12-20");
    expect(Number(rows[1].target)).toBeCloseTo(0.97);
    // yêu cầu có sẵn trong fixture (doanh thu 100tr → 110tr từ 15/12) khớp hash và duyệt được
    const fx = (await lan.get("/api/v1/performance-approvals?kind=target_change")).json().data.find((x: any) => x.subject_id === "tcr_nv001_2026_12_rev");
    const d2 = await lan.post(`/api/v1/performance-approvals/${fx.id}/decisions`, { decision: "approved", expected_subject_hash: fx.subject_hash }, idem());
    expect(d2.statusCode).toBe(200);
  });

  it("T093 giao dịch CRM nhập trùng được khử trùng theo nguồn + cửa sổ; sửa số cần lý do và giữ lịch sử", async () => {
    const lan = await t.login("lan@example.com");
    const sc = (await lan.get("/api/v1/scorecards/sc_nv001_2026_12")).json().data;
    const rev = item(sc, "KPI-REV");
    const body = { scorecard_metric_id: rev.scorecard_metric_id, scorecard_version: sc.version, value: "30000000", source: "CRM", source_ref: "crm_tx_batch_1201", source_snapshot_id: "snap_crm_2026_12_01", window_from: "2026-12-01", window_to: "2026-12-01", source_status: "fresh" };
    const r1 = await lan.post("/api/v1/metric-observations", body, idem());
    expect(r1.statusCode).toBe(201);
    const r2 = await lan.post("/api/v1/metric-observations", body, idem());
    expect(r2.statusCode).toBe(200);
    expect(r2.json().data.deduplicated).toBe(true);
    const n = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM metric_observations WHERE source_key = $1", [r1.json().data.source_key]);
    expect(n[0].n).toBe(1);
    const diff = await lan.post("/api/v1/metric-observations", { ...body, value: "32000000" }, idem());
    expect(diff.statusCode).toBe(422);
    const fix = await lan.post("/api/v1/metric-observations", { ...body, value: "32000000", reason: "CRM bổ sung giao dịch thu tiền muộn cùng ngày" }, idem());
    expect(fix.statusCode).toBe(201);
    expect(fix.json().data.revision).toBe(2);
    const missing = await lan.post("/api/v1/metric-observations", { ...body, source_ref: "crm_other", value: null, source_status: "fresh" }, idem());
    expect(missing.statusCode).toBe(422);
  });

  it("P08 phản biện số liệu: KPI chuyển tạm tính, giữ bản gốc, điểm cuối chưa chốt", async () => {
    const lan = await t.login("lan@example.com");
    const before = (await lan.get("/api/v1/scorecards/sc_nv014_2026_11")).json().data;
    expect(before.score_status).toBe("final");
    const obs = item(before, "KPI-REV").observation;
    const r = await lan.post("/api/v1/performance-comments", { employment_id: "emp_nv014", scorecard_id: "sc_nv014_2026_11", observation_id: obs.id, kind: "dispute", body: "Nhân viên báo thiếu một giao dịch đã thu ngày 30/11, đang đối chiếu CRM" }, idem());
    expect(r.statusCode).toBe(201);
    const after = (await lan.get("/api/v1/scorecards/sc_nv014_2026_11")).json().data;
    expect(after.score_status).toBe("provisional");
    expect(after.final_score).toBeNull();
    expect(item(after, "KPI-REV").observation.source_status).toBe("disputed");
    const hist = await t.db.tq("tn_taki", "SELECT revision, source_status FROM metric_observations WHERE source_key = (SELECT source_key FROM metric_observations WHERE id = $1) ORDER BY revision", [obs.id]);
    expect(hist.map((h: any) => h.source_status)).toEqual(["fresh", "disputed"]);
  });

  it("chốt điểm cuối: thiếu dữ liệu → SCORE_INCOMPLETE; đề xuất thưởng chỉ từ scorecard final, không trùng", async () => {
    const lan = await t.login("lan@example.com");
    const inc = await lan.post("/api/v1/scorecards/sc_nv003_2026_11/finalize", { expected_version: 3 }, idem());
    expect(inc.statusCode).toBe(422);
    expect(inc.json().code).toBe("SCORE_INCOMPLETE");
    const fin = await lan.post("/api/v1/scorecards/sc_nv001_2026_11/finalize", { expected_version: 3 }, idem());
    expect(fin.statusCode).toBe(200);
    expect(fin.json().data.status).toBe("reviewed_final");
    expect((await lan.post("/api/v1/kpi-bonus-proposals", { period: "2026-11" }, idem())).statusCode).toBe(403);
    const trang = await t.login("trang@example.com");
    const p = await trang.post("/api/v1/kpi-bonus-proposals", { period: "2026-11" }, idem());
    expect(p.statusCode).toBe(200);
    const d = p.json().data;
    expect(d.created.map((x: any) => x.employee_code)).toContain("NV001");
    expect(d.created.find((x: any) => x.employee_code === "NV001").amount).toBe("2000000");
    expect(d.skipped.find((x: any) => x.employee_code === "NV003").reason).toContain("Thiếu nguồn");
    expect(d.skipped.find((x: any) => x.employee_code === "NV004").reason).toContain("tạm tính");
    expect(d.skipped.find((x: any) => x.employee_code === "NV014").score_status).toBe("provisional");
    const ee = await t.db.tq("tn_taki", "SELECT employment_id, state FROM earning_events WHERE code = 'BONUS_KPI' AND period = '2026-11' AND employment_id IN ('emp_nv001','emp_nv003','emp_nv004','emp_nv014')");
    expect(ee).toEqual([{ employment_id: "emp_nv001", state: "earned" }]);
    const again = (await trang.post("/api/v1/kpi-bonus-proposals", { period: "2026-11" }, idem())).json().data;
    expect(again.created).toHaveLength(0);
    expect(again.existing.map((x: any) => x.employee_code)).toContain("NV001");
  });
});

describe("S34 Check-in và bằng chứng", () => {
  it("nhân viên xem check-in của mình; quản lý có gợi ý coaching (nhãn AI) không dùng thuộc tính nhạy cảm", async () => {
    const linh = await t.login("linh@example.com");
    const r = (await linh.get("/api/v1/performance-checkins")).json().data;
    expect(r.scorecard.id).toBe("sc_nv001_2026_11");
    expect(r.checkins.length).toBeGreaterThanOrEqual(4);
    expect(r.evidence.some((x: any) => x.status === "missing")).toBe(true);
    expect(r.coaching).toBeNull();
    const nam = await t.login("nam@example.com");
    const m = (await nam.get("/api/v1/performance-checkins?employment_id=emp_nv003")).json();
    expect(m.data.coaching.label).toContain("AI");
    expect(forbiddenFactors(m.data.coaching.features_used)).toEqual([]);
    expect(m.data.gaps.find((g: any) => g.code === "KPI-QA").gap_note).toBe("Chưa đủ dữ liệu");
    expect((await nam.get("/api/v1/performance-checkins?employment_id=emp_nv040")).statusCode).toBe(404);
  });

  it("gửi check-in có bằng chứng; gửi trùng tuần bị chặn; nhân viên không ghi coaching", async () => {
    const linh = await t.login("linh@example.com");
    const sc = (await linh.get("/api/v1/scorecards/sc_nv001_2026_12")).json().data;
    const body = { scorecard_id: "sc_nv001_2026_12", scorecard_version: sc.version, week_from: "2026-11-30", week_to: "2026-12-06", summary: "Tuần đầu tháng 12: đã gặp 4 khách hàng mới", blocker: null, confidence: "medium", evidence_ids: ["ev_nv001_crm_11"] };
    expect((await linh.post("/api/v1/performance-checkins", { ...body, scorecard_version: sc.version - 1 }, idem())).statusCode).toBe(409);
    const r = await linh.post("/api/v1/performance-checkins", body, idem());
    expect(r.statusCode).toBe(201);
    expect((await linh.post("/api/v1/performance-checkins", body, idem())).statusCode).toBe(409);
    const c = await linh.post("/api/v1/performance-comments", { employment_id: "emp_nv001", kind: "coaching", body: "Tự ghi coaching cho mình" }, idem());
    expect(c.statusCode).toBe(403);
  });
});

describe("S35 Đánh giá định kỳ và 360", () => {
  it("self, quản lý, đồng nghiệp tách riêng; nhân viên không thấy điểm quản lý trước khi chốt", async () => {
    const linh = await t.login("linh@example.com");
    const r = (await linh.get("/api/v1/review-cycles")).json();
    const s = r.data.subject;
    expect(s.self_status).toBe("submitted");
    expect(s.manager_status).toBe("pending");
    expect(s.peer).toMatchObject({ submitted: 3, threshold: 5, visible: false });
    expect(s.proposed_rating).toBeNull();
    expect(JSON.stringify(s)).not.toMatch(/average|trung_binh/);
    expect(r.meta.warnings.join(" ")).toContain("Không cam kết ẩn danh tuyệt đối");
    expect((await linh.get("/api/v1/review-cycles?employment_id=emp_nv003")).statusCode).toBe(404);
  });

  it("T094 đồng nghiệp 3 phản hồi < ngưỡng 5: ẩn tổng hợp và nội dung thô, xuất tệp không vượt ngưỡng", async () => {
    const linh = await t.login("linh@example.com");
    const a = (await linh.post("/api/v1/review-aggregations", { cycle_id: "rc_2026_h2", employment_id: "emp_nv001" })).json().data;
    expect(a).toMatchObject({ visible: false, aggregate: null, raw: null, responses_received: 3, threshold: 5 });
    const lan = await t.login("lan@example.com");
    const b = (await lan.post("/api/v1/review-aggregations", { cycle_id: "rc_2026_h2", employment_id: "emp_nv001", include_raw: true })).json().data;
    expect(b).toMatchObject({ visible: false, aggregate: null, raw: null });
    const bao = await t.login("bao@example.com");
    const csv = await bao.post("/api/v1/review-aggregations", { cycle_id: "rc_2026_h2", employment_id: "emp_nv001", format: "csv" });
    expect(csv.statusCode).toBe(403);
    expect(csv.json().code).toBe("PRIVACY_THRESHOLD");
    const ok = (await lan.post("/api/v1/review-aggregations", { cycle_id: "rc_2026_h2", employment_id: "emp_nv003", include_raw: true })).json().data;
    expect(ok.visible).toBe(true);
    expect(ok.aggregate).toHaveLength(5);
    expect(Array.isArray(ok.raw)).toBe(true);
    const nam = await t.login("nam@example.com");
    const mgr = (await nam.post("/api/v1/review-aggregations", { cycle_id: "rc_2026_h2", employment_id: "emp_nv003", include_raw: true })).json().data;
    expect(mgr.raw).toBeNull();
    expect(mgr.raw_withheld_reason).toBeTruthy();
  });

  it("gửi đánh giá khoá phiên bản: đồng nghiệp không chấm điểm tổng, gửi lại bị chặn; quản lý gửi → hồ sơ submitted", async () => {
    const linh = await t.login("linh@example.com");
    const ratings = ["ket_qua", "hop_tac", "giai_quyet", "chu_dong", "hoc_hoi"].map((c) => ({ criterion: c, rating: 4, evidence: null }));
    const bad = await linh.post("/api/v1/reviews", { assignment_id: "ras_nv004_peer_nv001", ratings, overall_rating: "4" }, idem());
    expect(bad.statusCode).toBe(422);
    const missing = await linh.post("/api/v1/reviews", { assignment_id: "ras_nv004_peer_nv001", ratings: ratings.map((r, i) => (i === 0 ? { ...r, rating: null } : r)) }, idem());
    expect(missing.statusCode).toBe(422);
    const ok = await linh.post("/api/v1/reviews", { assignment_id: "ras_nv004_peer_nv001", ratings }, idem());
    expect(ok.statusCode).toBe(201);
    expect(ok.json().data.locked).toBe(true);
    expect((await linh.post("/api/v1/reviews", { assignment_id: "ras_nv004_peer_nv001", ratings }, idem())).statusCode).toBe(409);
    expect((await linh.post("/api/v1/reviews", { assignment_id: "ras_nv003_mgr", ratings, overall_rating: "4" }, idem())).statusCode).toBe(404);
    const nam = await t.login("nam@example.com");
    const m = await nam.post("/api/v1/reviews", { assignment_id: "ras_nv001_mgr", ratings: ratings.map((r) => ({ ...r, evidence: "Đối chiếu scorecard và check-in tuần" })), overall_rating: "4", comment: "Hoàn thành tốt mục tiêu doanh thu" }, idem());
    expect(m.statusCode).toBe(201);
    const st = await t.db.tq("tn_taki", "SELECT status, proposed_rating::text FROM reviews WHERE id = 'rv_nv001_2026h2'");
    expect(st[0].status).toBe("submitted");
    expect(Number(st[0].proposed_rating)).toBe(4);
  });
});

describe("S36 Hiệu chỉnh và khiếu nại", () => {
  it("T104 không dùng thai sản, sức khoẻ, giới tính hoặc nghỉ hợp lệ làm căn cứ hiệu chỉnh", async () => {
    const lan = await t.login("lan@example.com");
    const ver = (await t.db.tq("tn_taki", "SELECT version FROM reviews WHERE id = 'rv_nv003_2026h2'"))[0].version;
    for (const f of [["pregnancy"], ["health"], ["approved_leave"], ["gender", "kpi_scorecard"]]) {
      const r = await lan.post("/api/v1/calibration-decisions", { review_id: "rv_nv003_2026h2", to_rating: "3", reason: "Điều chỉnh theo bối cảnh nhóm", evidence_ids: [], factors: f, expected_version: ver }, idem());
      expect(r.statusCode).toBe(422);
      expect(r.json().field_errors.factors).toBeTruthy();
    }
    expect(forbiddenFactors(["maternity", "kpi_scorecard", "sick_leave"])).toEqual(["maternity", "sick_leave"]);
    const n = await t.db.tq("tn_taki", "SELECT count(*)::int AS n FROM calibration_decisions WHERE review_id = 'rv_nv003_2026h2'");
    expect(n[0].n).toBe(0);
  });

  it("T095 hiệu chỉnh đổi điểm không có lý do/bằng chứng thì không chốt; có đủ thì qua phê duyệt và người chịu trách nhiệm chốt", async () => {
    const lan = await t.login("lan@example.com");
    const ver = (await t.db.tq("tn_taki", "SELECT version FROM reviews WHERE id = 'rv_nv006_2026h2'"))[0].version;
    const noReason = await lan.post("/api/v1/calibration-decisions", { review_id: "rv_nv006_2026h2", to_rating: "3.5", reason: "", evidence_ids: [], factors: ["kpi_scorecard"], expected_version: ver }, idem());
    expect(noReason.statusCode).toBe(422);
    const noEvidence = await lan.post("/api/v1/calibration-decisions", { review_id: "rv_nv006_2026h2", to_rating: "3.5", reason: "Kết quả quý 4 tốt hơn đánh giá ban đầu", evidence_ids: [], factors: ["kpi_scorecard"], expected_version: ver }, idem());
    expect(noEvidence.statusCode).toBe(422);
    expect(noEvidence.json().field_errors.evidence_ids).toBeTruthy();
    const rv0 = await t.db.tq("tn_taki", "SELECT status, final_rating, version FROM reviews WHERE id = 'rv_nv006_2026h2'");
    expect(rv0[0]).toMatchObject({ status: "submitted", final_rating: null });
    const ev = await lan.post("/api/v1/performance-evidence", { employment_id: "emp_nv006", kind: "document", title: "Báo cáo doanh thu quý 4 đã đối chiếu CRM" }, idem());
    const ok = await lan.post("/api/v1/calibration-decisions", { review_id: "rv_nv006_2026h2", to_rating: "3.5", reason: "Kết quả quý 4 tốt hơn đánh giá ban đầu, đối chiếu CRM", evidence_ids: [ev.json().data.id], factors: ["kpi_scorecard", "manager_evidence"], expected_version: ver }, idem());
    expect(ok.statusCode).toBe(201);
    const bao = await t.login("bao@example.com");
    const d = await bao.post(`/api/v1/performance-approvals/${ok.json().data.approval_id}/decisions`, { decision: "approved", expected_subject_hash: ok.json().data.subject_hash }, idem());
    expect(d.statusCode).toBe(200);
    const rv = (await t.db.tq("tn_taki", "SELECT status, final_rating::text, version FROM reviews WHERE id = 'rv_nv006_2026h2'"))[0];
    expect(rv.status).toBe("calibrated");
    expect(Number(rv.final_rating)).toBe(3.5);
    const direct = await lan.post("/api/v1/reviews/rv_nv006_2026h2/finalize", { expected_version: rv.version, final_rating: "4", reason: "Chốt điểm sau buổi hiệu chỉnh" }, idem());
    expect(direct.statusCode).toBe(422);
    const fin = await lan.post("/api/v1/reviews/rv_nv006_2026h2/finalize", { expected_version: rv.version, final_rating: "3.5", reason: "Chốt điểm sau buổi hiệu chỉnh nhóm Kinh doanh" }, idem());
    expect(fin.statusCode).toBe(200);
    const after = (await t.db.tq("tn_taki", "SELECT status, final_reviewer_id FROM reviews WHERE id = 'rv_nv006_2026h2'"))[0];
    expect(after).toEqual({ status: "finalized", final_reviewer_id: "usr_lan" });
  });

  it("T096 nhân viên khiếu nại điểm cuối: mở quy trình, giữ lịch sử, không xoá được", async () => {
    const lan = await t.login("lan@example.com");
    const rv = (await t.db.tq("tn_taki", "SELECT version FROM reviews WHERE id = 'rv_nv001_2026h2'"))[0];
    const fin = await lan.post("/api/v1/reviews/rv_nv001_2026h2/finalize", { expected_version: rv.version, final_rating: "4", reason: "Chốt theo đánh giá quản lý, đủ bằng chứng" }, idem());
    expect(fin.statusCode).toBe(200);
    const linh = await t.login("linh@example.com");
    const my = (await linh.get("/api/v1/performance-appeals")).json().data.my_review;
    expect(my).toMatchObject({ status: "finalized", can_appeal: true });
    const ap = await linh.post("/api/v1/performance-appeals", { review_id: "rv_nv001_2026h2", reason: "Đề nghị xem xét lại vì kết quả tháng 11 vượt mục tiêu doanh thu 10%", evidence_ids: ["ev_nv001_crm_11"] }, idem());
    expect(ap.statusCode).toBe(201);
    const id = ap.json().data.id;
    expect((await linh.post("/api/v1/performance-appeals", { review_id: "rv_nv001_2026h2", reason: "Gửi thêm một khiếu nại nữa cho cùng đánh giá này", evidence_ids: [] }, idem())).statusCode).toBe(409);
    expect((await linh.del(`/api/v1/performance-appeals/${id}`, idem())).statusCode).toBe(404);
    await expect(t.db.tq("tn_taki", "DELETE FROM performance_appeals WHERE id = $1", [id])).rejects.toThrow();
    const self = await linh.post(`/api/v1/performance-appeals/${id}/resolve`, { expected_version: 1, outcome: "upheld", resolution: "Tự kết luận khiếu nại của mình" }, idem());
    expect(self.statusCode).toBe(403);
    const res = await lan.post(`/api/v1/performance-appeals/${id}/resolve`, { expected_version: 1, outcome: "upheld", resolution: "Giữ nguyên: điểm 4/5 đã phản ánh vượt mục tiêu doanh thu" }, idem());
    expect(res.statusCode).toBe(200);
    const row = (await t.db.tq("tn_taki", "SELECT state, reason, rating_at_appeal::text, outcome FROM performance_appeals WHERE id = $1", [id]))[0];
    expect(row).toMatchObject({ state: "resolved", outcome: "upheld" });
    expect(row.reason).toContain("vượt mục tiêu");
    expect(Number(row.rating_at_appeal)).toBe(4);
    const items = (await linh.get("/api/v1/performance-appeals")).json().data.items;
    expect(items.find((x: any) => x.id === id).state).toBe("resolved");
  });

  it("bảng hiệu chỉnh: cùng job family, phân phối mô tả (không ép chuẩn), quản lý ngoài phạm vi không thấy", async () => {
    const lan = await t.login("lan@example.com");
    const r = (await lan.get("/api/v1/calibrations")).json();
    expect(r.data.job_family).toBe("Kinh doanh");
    expect(r.data.rows.every((x: any) => x.job_family === "Kinh doanh")).toBe(true);
    const total = r.data.distribution.reduce((s: number, b: any) => s + b.count, 0);
    expect(total).toBe(r.data.rows.filter((x: any) => x.current_rating !== null).length);
    expect(r.data.distribution_note).toContain("không ép");
    expect(r.data.appeals.find((a: any) => a.id === "apl_nv007_1")).toBeTruthy();
    expect(JSON.stringify(r.data)).not.toMatch(/gender|birth_date|pregnan|health/);
    const my = await t.login("my@example.com");
    expect((await my.get("/api/v1/calibrations")).json().data.rows).toHaveLength(0);
  });
});

describe("S31 OKR", () => {
  it("cây mục tiêu công ty → đơn vị → cá nhân; KR tính tiến độ riêng, không cộng thô khác đơn vị", async () => {
    const lan = await t.login("lan@example.com");
    const r = (await lan.get("/api/v1/objectives?period=2026-Q4")).json();
    const co = r.data.items.find((o: any) => o.id === "obj_company_growth");
    expect(co.key_results.map((k: any) => [k.code, k.progress, k.health])).toEqual([["KR1", "0.6", "on_track"], ["KR2", "0.78", "ahead"], ["KR3", "0.52", "at_risk"]]);
    expect(co.progress_method).toContain("không cộng");
    expect(co.children).toEqual(expect.arrayContaining(["obj_sales_hn", "obj_ops_quality", "obj_mkt_mql"]));
    const mkt = r.data.items.find((o: any) => o.id === "obj_mkt_mql");
    expect(mkt.key_results[0]).toMatchObject({ progress: null, health: "no_data" });
    const linh = await t.login("linh@example.com");
    const l = (await linh.get("/api/v1/objectives")).json().data.items.map((o: any) => o.id);
    expect(l).toEqual(expect.arrayContaining(["obj_company_growth", "obj_sales_hn", "obj_nv001_clients"]));
    expect(l).not.toContain("obj_nv105_csat");
  });

  it("tạo mục tiêu và duyệt kỳ: replay không tạo trùng, người tạo không tự duyệt, sai phiên bản bị chặn", async () => {
    const my = await t.login("my@example.com");
    const h = idem("obj");
    const body = { parent_id: "obj_mkt_mql", level: "individual", alignment_type: "contribute", title: "Đóng góp 200 MQL từ nội dung", period: "2026-Q4", owner_employment_id: "emp_nv038", unit_id: "u_mkt", key_results: [{ title: "MQL từ kênh nội dung", unit_label: "lead", direction: "increase", baseline: "0", target: "200", source: "CRM" }] };
    const r1 = await my.post("/api/v1/objectives", body, h);
    const r2 = await my.post("/api/v1/objectives", body, h);
    expect(r1.statusCode).toBe(201);
    expect(r2.json().data.id).toBe(r1.json().data.id);
    expect((await my.post(`/api/v1/objectives/${r1.json().data.id}/approve`, { expected_version: 1 }, idem())).statusCode).toBe(403);
    const lan = await t.login("lan@example.com");
    const stale = await lan.post("/api/v1/objectives/obj_mkt_mql/approve", { expected_version: 9 }, idem());
    expect(stale.json().code).toBe("VERSION_CONFLICT");
    const ok = await lan.post("/api/v1/objectives/obj_mkt_mql/approve", { expected_version: 1 }, idem());
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.baseline_hash).toMatch(/^base:/);
    const nam = await t.login("nam@example.com");
    expect((await nam.post("/api/v1/objectives", { ...body, unit_id: "u_mkt", owner_employment_id: "emp_nv038" }, idem())).statusCode).toBe(404);
  });
});

describe("S37 Năng lực và phát triển", () => {
  it("T105 hoàn thành khoá học nhưng thiếu bằng chứng công việc: không nâng mức; có bằng chứng được đánh giá thì nâng", async () => {
    const my = await t.login("my@example.com");
    const r = await my.post("/api/v1/skill-assessments", { employment_id: "emp_nv038", skill_id: "sk_campaign_analytics", proposed_level: 3, course_completed: true, work_evidence_ids: [], work_evidence_assessed: false, reason: "Đã hoàn thành khoá e-learning" }, idem());
    expect(r.statusCode).toBe(201);
    expect(r.json().data).toMatchObject({ previous_level: 2, level: 2, level_changed: false });
    expect(r.json().data.blocked_reason).toBeTruthy();
    const cert = await my.post("/api/v1/skill-assessments", { employment_id: "emp_nv038", skill_id: "sk_campaign_analytics", proposed_level: 3, course_completed: true, work_evidence_ids: ["ev_nv038_cert"], work_evidence_assessed: true, reason: "Chỉ có chứng nhận khoá học" }, idem());
    expect(cert.json().data.level).toBe(2);
    const ok = await my.post("/api/v1/skill-assessments", { employment_id: "emp_nv038", skill_id: "sk_campaign_analytics", proposed_level: 3, course_completed: true, work_evidence_ids: ["ev_nv038_campaign_1"], work_evidence_assessed: true, reason: "Mentor đánh giá báo cáo chiến dịch thực tế" }, idem());
    expect(ok.json().data).toMatchObject({ level: 3, level_changed: true });
    const m = (await my.get("/api/v1/skills?employment_id=emp_nv038")).json().data.matrix;
    expect(m.find((x: any) => x.skill_id === "sk_campaign_analytics").observed_level).toBe(3);
  });

  it("hoàn thành học phần không tự đổi mức; kỹ năng chưa đánh giá là chưa có dữ liệu, không phải yếu", async () => {
    const linh = await t.login("linh@example.com");
    const d = (await linh.get("/api/v1/skills")).json().data;
    const com = d.matrix.find((x: any) => x.skill_id === "sk_communication");
    expect(com).toMatchObject({ observed_level: null, gap: null, status: "not_assessed" });
    const act = d.plans.find((p: any) => p.id === "dp_nv001_q4").actions.find((a: any) => a.id === "da_nv001_1");
    const r = await linh.post("/api/v1/development-actions/da_nv001_1/complete", { expected_version: act.version, evidence_ids: [] }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.skill_level_changed).toBe(false);
    const after = (await linh.get("/api/v1/skills")).json().data.matrix.find((x: any) => x.skill_id === "sk_consult");
    expect(after.observed_level).toBe(3);
  });

  it("PIP cần hỗ trợ, lịch check-in và phê duyệt của người khác; CEO không thấy PIP; ghi chú coaching riêng tư", async () => {
    const my = await t.login("my@example.com");
    const base = { employment_id: "emp_nv050", kind: "pip", title: "Kế hoạch cải thiện MQL", goal: "Đưa số MQL đủ điều kiện về mức yêu cầu của vị trí", period_from: "2026-12-07", period_to: "2027-02-28", owner_employment_id: "emp_nv037", actions: [{ kind: "pip_goal", title: "Khôi phục ánh xạ nguồn lead", success_criteria: "Nguồn lead được duyệt và đồng bộ", due_date: "2027-01-15" }] };
    expect((await my.post("/api/v1/development-plans", base, idem())).statusCode).toBe(422);
    const c = await my.post("/api/v1/development-plans", { ...base, support: "Coaching hằng tuần và hỗ trợ kỹ thuật CRM", checkin_cadence: "Hằng tuần" }, idem());
    expect(c.statusCode).toBe(201);
    expect(c.json().data).toMatchObject({ status: "draft" });
    expect(c.json().data.decision_note).toContain("không phải cơ chế tự động chấm dứt");
    expect((await my.post(`/api/v1/development-plans/${c.json().data.id}/approve`, { expected_version: 1 }, idem())).statusCode).toBe(403);
    const lan = await t.login("lan@example.com");
    expect((await lan.post(`/api/v1/development-plans/${c.json().data.id}/approve`, { expected_version: 1 }, idem())).json().data.status).toBe("active");
    const bao = await t.login("bao@example.com");
    const b = (await bao.get("/api/v1/skills?employment_id=emp_nv049")).json();
    expect(b.data.plans.some((p: any) => p.kind === "pip")).toBe(false);
    expect(b.meta.redacted_fields).toContain("plans.pip");
    const mine = (await my.get("/api/v1/skills?employment_id=emp_nv038")).json().data;
    expect(mine.notes).toHaveLength(1);
    const hr = (await lan.get("/api/v1/skills?employment_id=emp_nv038")).json();
    expect(hr.data.notes).toHaveLength(0);
    expect(hr.meta.redacted_fields).toContain("coaching_notes");
  });
});

describe("Tải màn theo vai trò", () => {
  it("7 màn G6 tải được với HR, quản lý, nhân viên, CEO; IT admin chỉ thấy dữ liệu của mình", async () => {
    const paths = ["/api/v1/objectives", "/api/v1/metric-definitions", "/api/v1/scorecards?period=2026-12", "/api/v1/scorecard-templates", "/api/v1/performance-checkins", "/api/v1/review-cycles", "/api/v1/calibrations", "/api/v1/performance-appeals", "/api/v1/skills", "/api/v1/performance-approvals"];
    for (const email of ["lan@example.com", "nam@example.com", "my@example.com", "linh@example.com", "bao@example.com"]) {
      const a = await t.login(email);
      for (const p of paths) {
        const r = await a.get(p);
        if (p === "/api/v1/scorecard-templates" && email === "linh@example.com") expect(r.statusCode).toBe(403);
        else expect([email, p, r.statusCode]).toEqual([email, p, 200]);
      }
    }
    const my = await t.login("my@example.com");
    const dev = (await my.get("/api/v1/skills")).json().data;
    expect(dev.employee.employee_code).toBe("NV038");
    const huy = await t.login("huy@example.com");
    expect((await huy.get("/api/v1/skills?employment_id=emp_nv038")).statusCode).toBe(404);
    expect((await huy.get("/api/v1/performance-checkins?employment_id=emp_nv001")).statusCode).toBe(404);
  });
});

describe("Cách ly tenant", () => {
  it("tenant Beta không thấy scorecard, OKR, đánh giá của tenant chính; không xác nhận ID tồn tại", async () => {
    const b = await t.login("thanh@example.com");
    expect((await b.get("/api/v1/scorecards?period=2026-11")).json().data.items).toHaveLength(0);
    expect((await b.get("/api/v1/scorecards/sc_nv001_2026_11")).statusCode).toBe(404);
    expect((await b.get("/api/v1/objectives")).json().data.items).toHaveLength(0);
    expect((await b.post("/api/v1/review-aggregations", { cycle_id: "rc_2026_h2", employment_id: "emp_nv001" })).statusCode).toBe(404);
    expect((await b.post("/api/v1/performance-approvals/apr_tcr_nv001_2026_12_rev/decisions", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(404);
  });
});
