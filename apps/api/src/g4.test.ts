/**
 * Test G4: chính sách lương, rule pack, kỳ tính (job 202), phiếu tính/trace/replay, kiểm tra bảng lương, điều chỉnh, thuế/BH.
 * Các test chạy tuần tự trên cùng một DB (thứ tự có chủ đích: đọc fixture trước, tạo phiên bản mới sau).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
const TN = "tn_taki";

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

async function sql<T extends Record<string, any> = Record<string, any>>(q: string, p: unknown[] = []): Promise<T[]> {
  return t.db.tenantTx(TN, async (x) => (await x.query<T>(q, p)).rows);
}

/** Giả lập G3 khoá kỳ công tháng 11: snapshot locked có cùng dòng với bản xem trước. */
async function lockNovemberSnapshot(): Promise<string> {
  const id = "tss_2026_11_locked_g4test";
  const ex = await sql("SELECT id FROM time_snapshots WHERE id = $1", [id]);
  if (ex.length) return id;
  await t.db.tenantTx(TN, async (q) => {
    await q.query("INSERT INTO time_snapshots (id, tenant_id, time_period_id, timesheet_version, kind, lock_hash, manifest, totals, created_by, created_at) SELECT $1, tenant_id, time_period_id, 2, 'locked', 'lock:g4test', manifest, totals, 'usr_lan', '2026-12-02T02:00:00Z' FROM time_snapshots WHERE id = 'tss_2026_11_preview'", [id]);
    await q.query("INSERT INTO time_snapshot_rows (id, tenant_id, snapshot_id, employment_id, standard_minutes, scheduled_minutes, regular_minutes, paid_leave_minutes, unpaid_leave_minutes, holiday_minutes, night_minutes, ot_payable, unresolved_minutes, days, row_hash) SELECT 'g4l_' || employment_id, tenant_id, $1, employment_id, standard_minutes, scheduled_minutes, regular_minutes, paid_leave_minutes, unpaid_leave_minutes, holiday_minutes, night_minutes, ot_payable, 0, days, row_hash FROM time_snapshot_rows WHERE snapshot_id = 'tss_2026_11_preview'", [id]);
  });
  return id;
}

async function runOf(a: Agent, id: string) {
  const r = await a.get(`/api/v1/payroll-runs/${id}`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data;
}

async function calcOf(a: Agent, runId: string, employmentId: string) {
  const r = await a.get(`/api/v1/payroll-runs/${runId}/employees/${employmentId}`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data;
}

const NOV_BODY = (snapshot: string, extra: Record<string, unknown> = {}) => ({ pay_group_id: "pg_main", earning_period: "2026-11", payment_date: "2026-12-10", snapshot_id: snapshot, policy_revision_id: "pol_monthly_1", rule_pack_revision_ids: ["rp_vn_2026_h2"], run_type: "regular", ...extra });

describe("G4 · quyền và cách ly", () => {
  it("T003 IT admin không xem được bảng lương, phiếu tính, hồ sơ thuế/BH, chính sách", async () => {
    const huy = await t.login("huy@example.com");
    expect((await huy.get("/api/v1/payroll-runs")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/payroll-runs/run_2026_10_reg_1")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/payroll-calculations/pc_run_2026_10_reg_1_nv001")).statusCode).toBe(404);
    expect((await huy.get("/api/v1/payroll-runs/run_2026_10_reg_1/employees/emp_nv001")).statusCode).toBe(404);
    expect((await huy.get("/api/v1/statutory-profiles")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/payroll-validations")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/pay-policies")).statusCode).toBe(403);
    expect((await huy.get("/api/v1/filing-drafts")).statusCode).toBe(403);
  });

  it("quản lý không xem số tiền cá nhân; CEO chỉ thấy tổng; người kiểm tra thấy từng người", async () => {
    const nam = await t.login("nam@example.com");
    expect((await nam.get("/api/v1/payroll-runs")).statusCode).toBe(403);
    expect((await nam.get("/api/v1/payroll-runs/run_2026_10_reg_1/employees/emp_nv003")).statusCode).toBe(404);
    const bao = await t.login("bao@example.com");
    const list = (await bao.get("/api/v1/payroll-runs")).json().data;
    const oct = list.runs.find((r: { id: string }) => r.id === "run_2026_10_reg_1");
    expect(oct.totals.gross).toBeTruthy();
    const det = await bao.get("/api/v1/payroll-runs/run_2026_10_reg_1");
    expect(det.statusCode).toBe(200);
    expect(det.json().data.employees.every((e: { gross: string | null; net: string | null }) => e.gross === null && e.net === null)).toBe(true);
    expect(det.json().meta.redacted_fields).toContain("gross");
    expect((await bao.get("/api/v1/payroll-calculations/pc_run_2026_10_reg_1_nv001")).statusCode).toBe(404);
    const minh = await t.login("minh@example.com");
    const md = (await minh.get("/api/v1/payroll-runs/run_2026_10_reg_1")).json().data;
    expect(md.employees.find((e: { employee_code: string }) => e.employee_code === "NV001").net).toBe("17979500");
  });

  it("T004 nhân viên chỉ xem phiếu tính của mình khi đã công bố; người khác hoặc kỳ chưa công bố → 404", async () => {
    const linh = await t.login("linh@example.com");
    const own = await linh.get("/api/v1/payroll-runs/run_2026_10_reg_1/employees/emp_nv001");
    expect(own.statusCode).toBe(200);
    expect(own.json().data.totals.net).toBe("17979500");
    expect(own.json().data.viewer).toBe("self");
    expect((await linh.get("/api/v1/payroll-runs/run_2026_11_reg_1/employees/emp_nv001")).statusCode).toBe(404);
    expect((await linh.get("/api/v1/payroll-runs/run_2026_10_reg_1/employees/emp_nv002")).statusCode).toBe(404);
    expect((await linh.get("/api/v1/payroll-runs")).statusCode).toBe(403);
  });

  it("T001 cách ly tenant: Beta không thấy kỳ lương/phiếu tính của TAKI", async () => {
    const th = await t.login("thanh@example.com");
    expect((await th.get("/api/v1/payroll-runs/run_2026_10_reg_1")).statusCode).toBe(404);
    expect((await th.get("/api/v1/payroll-calculations/pc_run_2026_10_reg_1_nv001")).statusCode).toBe(404);
    const runs = (await th.get("/api/v1/payroll-runs")).json().data.runs;
    expect(runs.map((r: { id: string }) => r.id)).toEqual(["run_beta_2026_10"]);
  });
});

describe("G4 · phiếu tính, trace, replay trên dữ liệu đã khoá", () => {
  it("T049 tính lại kỳ 10 cho NV001 qua API → gross 20.000.000, BH 1.890.000, PIT 130.500, net 17.979.500", async () => {
    const trang = await t.login("trang@example.com");
    const c = await calcOf(trang, "run_2026_10_reg_1", "emp_nv001");
    expect(c.totals).toMatchObject({ gross: "20000000", insurance_employee: "1890000", pit: "130500", net: "17979500" });
    expect(c.pit).toMatchObject({ taxable_income: "2610000", personal_relief: "15500000", dependants: 0 });
    const r = await trang.post("/api/v1/payroll-calculations/pc_run_2026_10_reg_1_nv001/replay", {}, idem());
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.mode).toBe("reconstructed");
    expect(d.replay.totals.net).toBe("17979500");
    expect(d.output_hash_match).toBe(true);
    expect(d.lines_match).toBe(true);
  });

  it("T051 công chuẩn lấy từ lịch kỳ (22 ngày tháng 10), bản nháp chia 26 chỉ để so sánh và không dùng được cho kỳ lương", async () => {
    const trang = await t.login("trang@example.com");
    const r = await trang.post("/api/v1/pay-policy-tests", { policy_ids: ["pol_monthly_1", "pol_monthly_2"], period: "2026-10", employment_ids: ["emp_nv001"] }, idem());
    expect(r.statusCode, r.body).toBe(200);
    const s = r.json().data.samples[0];
    expect(s.by_policy.pol_monthly_1.base).toBe("18000000");
    expect(s.by_policy.pol_monthly_1.standard_minutes).toBe(10560);
    expect(s.by_policy.pol_monthly_2.base).toBe("15230769");
    expect(s.delta_base).toBe("-2769231");
    expect(r.json().data.applied).toBe(false);
    const g = r.json().data.golden.find((x: { name: string; policy_id: string }) => x.policy_id === "pol_monthly_1" && x.name.startsWith("Fixture NV001"));
    expect(g.status).toBe("pass");
    const run = await trang.post("/api/v1/payroll-runs", { ...NOV_BODY("tss_2026_11_preview"), policy_revision_id: "pol_monthly_2" }, idem());
    expect(run.statusCode).toBe(409);
  });

  it("T056 chọn bộ quy tắc theo ngày chi trả (basis) và chuyển tiếp giữa hai biểu thuế", async () => {
    const trang = await t.login("trang@example.com");
    const a = (await trang.get("/api/v1/rule-packs/resolve?period=2026-06&payment_date=2026-06-30")).json().data;
    const b = (await trang.get("/api/v1/rule-packs/resolve?period=2026-06&payment_date=2026-07-05")).json().data;
    expect(a.selected.id).toBe("rp_vn_2026_h1");
    expect(b.selected.id).toBe("rp_vn_2026_h2");
    expect(b.selected.basis_date).toBe("2026-07-05");
    expect(a.selected.brackets.length).not.toBe(b.selected.brackets.length);
    expect(b.selected.sources.length).toBeGreaterThan(0);
  });

  it("T069 kỳ đã khoá không tính lại hay tạo phiên bản mới (dùng điều chỉnh)", async () => {
    const trang = await t.login("trang@example.com");
    const c = await trang.post("/api/v1/payroll-runs/run_2026_10_reg_1/calculate", { expected_version: 1 }, idem());
    expect(c.statusCode).toBe(409);
    expect(c.json().code).toBe("PERIOD_LOCKED");
    const n = await trang.post("/api/v1/payroll-runs", { pay_group_id: "pg_main", earning_period: "2026-10", payment_date: "2026-11-05", snapshot_id: "tss_2026_10_locked", policy_revision_id: "pol_monthly_1", rule_pack_revision_ids: ["rp_vn_2026_h2"], run_type: "regular" }, idem());
    expect(n.statusCode).toBe(409);
    expect(n.json().code).toBe("PERIOD_LOCKED");
  });

  it("T070 điều chỉnh kỳ đã trả: chỉ delta có tham chiếu kỳ gốc, không nhân đôi gross; kỳ gốc giữ nguyên", async () => {
    const trang = await t.login("trang@example.com");
    const before = await runOf(trang, "run_2026_10_reg_1");
    const r = await trang.post("/api/v1/payroll-adjustment-requests", { calculation_id: "pc_run_2026_10_reg_1_nv001", reason: "Bổ sung thưởng dự án tháng 10 bị sót (quyết định 15/11)", lines: [{ code: "BONUS_ADJ", label: "Thưởng bổ sung tháng 10", category: "bonus", amount: "1000000", taxable: true }] }, idem());
    expect(r.statusCode, r.body).toBe(201);
    const d = r.json().data;
    expect(d.original_run_id).toBe("run_2026_10_reg_1");
    expect(d.delta_totals.gross).toBe("1000000");
    expect(d.delta_totals.pit).toBe("50000");
    expect(d.delta_net).toBe("950000");
    const after = await runOf(trang, "run_2026_10_reg_1");
    expect(after.run.run_hash).toBe(before.run.run_hash);
    expect(after.run.totals.gross).toBe(before.run.totals.gross);
    // checker → người duyệt cuối; người lập không tự duyệt
    expect((await trang.post(`/api/v1/payroll-adjustment-requests/${d.id}/decision`, { decision: "approved", expected_subject_hash: d.subject_hash }, idem())).statusCode).toBe(403);
    const minh = await t.login("minh@example.com");
    const c1 = await minh.post(`/api/v1/payroll-adjustment-requests/${d.id}/decision`, { decision: "approved", expected_subject_hash: d.subject_hash }, idem());
    expect(c1.statusCode, c1.body).toBe(200);
    expect(c1.json().data.result.status).toBe("checked");
    const hung = await t.login("hung@example.com", { stepUp: true });
    const c2 = await hung.post(`/api/v1/payroll-adjustment-requests/${d.id}/decision`, { decision: "approved", expected_subject_hash: d.subject_hash }, idem());
    expect(c2.statusCode, c2.body).toBe(200);
    expect(c2.json().data.result.status).toBe("approved");
  });
});

describe("G4 · kiểm tra kỳ 11 (bản xem trước)", () => {
  it("T063 người lập tự kiểm tra kỳ mình lập → SEGREGATION_VIOLATION từ server", async () => {
    const trang = await t.login("trang@example.com");
    const run = await runOf(trang, "run_2026_11_reg_1");
    const r = await trang.post("/api/v1/payroll-runs/run_2026_11_reg_1/check", { decision: "approved", expected_run_hash: run.run.run_hash }, idem());
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe("SEGREGATION_VIOLATION");
  });

  it("T058 net âm NV122 → blocker có lý do, không tạo khoản chi, không waive được bằng ghi chú", async () => {
    const minh = await t.login("minh@example.com");
    const c = await calcOf(minh, "run_2026_11_reg_1", "emp_nv122");
    expect(Number(c.totals.net)).toBeLessThan(0);
    expect(c.totals.payable).toBeNull();
    const v = (await minh.get("/api/v1/payroll-validations?run_id=run_2026_11_reg_1")).json().data;
    const issue = v.issues.find((i: { code: string; employee_code: string }) => i.code === "NET_NEGATIVE" && i.employee_code === "NV122");
    expect(issue.severity).toBe("blocker");
    const r = await minh.post(`/api/v1/payroll-issues/${issue.id}/resolve`, { resolution: "accept_with_reason", reason: "Nhân viên đã nghỉ, chấp nhận âm", expected_version: issue.version }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("BLOCKERS_OPEN");
  });

  it("T071 cảnh báo biến động lớn có chứng cứ: người kiểm tra chấp nhận có lý do, số không bị sửa", async () => {
    const minh = await t.login("minh@example.com");
    const v = (await minh.get("/api/v1/payroll-validations?run_id=run_2026_11_reg_1")).json().data;
    const w = v.issues.find((i: { code: string; status: string }) => i.code === "VARIANCE_HIGH" && i.status === "open");
    const calcBefore = await calcOf(minh, "run_2026_11_reg_1", w.employment_id);
    const short = await minh.post(`/api/v1/payroll-issues/${w.id}/resolve`, { resolution: "accept_with_reason", reason: "ok", expected_version: w.version }, idem());
    expect(short.statusCode).toBe(422);
    const r = await minh.post(`/api/v1/payroll-issues/${w.id}/resolve`, { resolution: "accept_with_reason", reason: "Hoa hồng tháng 11 tăng do hợp đồng lớn đã thu tiền (đối chiếu CRM)", expected_version: w.version }, idem());
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.status).toBe("accepted_with_reason");
    const stale = await minh.post(`/api/v1/payroll-issues/${w.id}/resolve`, { resolution: "accept_with_reason", reason: "Lặp lại với phiên bản cũ của vấn đề", expected_version: w.version }, idem());
    expect(stale.statusCode).toBe(409);
    const calcAfter = await calcOf(minh, "run_2026_11_reg_1", w.employment_id);
    expect(calcAfter.totals.net).toBe(calcBefore.totals.net);
  });

  it("người kiểm tra không duyệt được khi còn blocker hoặc bảng công chưa khoá (BLOCKERS_OPEN)", async () => {
    const minh = await t.login("minh@example.com", { stepUp: true });
    const run = await runOf(minh, "run_2026_11_reg_1");
    const r = await minh.post("/api/v1/payroll-runs/run_2026_11_reg_1/check", { decision: "approved", expected_run_hash: run.run.run_hash }, idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("BLOCKERS_OPEN");
    expect(r.json().detail).toContain("NET_NEGATIVE");
  });

  it("T062 chế độ chạy thật: snapshot chưa khoá → preflight từ chối", async () => {
    const trang = await t.login("trang@example.com");
    const r = await trang.post("/api/v1/payroll-runs", NOV_BODY("tss_2026_11_preview", { calc_mode: "live" }), idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("SOURCE_INCOMPLETE");
  });

  it("T055 bộ quy tắc chưa xác minh: chặn chạy thật; minh hoạ chạy được có nhãn", async () => {
    const snap = await lockNovemberSnapshot();
    const trang = await t.login("trang@example.com");
    const r = await trang.post("/api/v1/payroll-runs", NOV_BODY(snap, { calc_mode: "live" }), idem());
    expect(r.statusCode).toBe(422);
    expect(r.json().code).toBe("RULE_PACK_UNVERIFIED");
    const fixture = await runOf(trang, "run_2026_11_reg_1");
    expect(fixture.run.demo_unverified).toBe(true);
    expect(fixture.issues.some((i: { code: string }) => i.code === "RULE_PACK_UNVERIFIED")).toBe(true);
  });
});

describe("G4 · kỳ 11 bản 2 trên bảng công đã khoá (job 202)", () => {
  let v2 = "";
  let v3 = "";

  it("tạo phiên bản 2 sau khi có snapshot khoá: 202 + job, bản 1 bị thay thế, approval kiểm tra cũ mất hiệu lực (T066)", async () => {
    const snap = await lockNovemberSnapshot();
    const trang = await t.login("trang@example.com");
    const r = await trang.post("/api/v1/payroll-runs", NOV_BODY(snap, { calculate: true }), idem());
    expect(r.statusCode, r.body).toBe(202);
    const d = r.json().data;
    expect(d.job_id).toBeTruthy();
    expect(d.version).toBe(2);
    v2 = d.run_id;
    const job0 = (await trang.get(`/api/v1/jobs/${d.job_id}`)).json().data;
    expect(job0.done).toBe(false);
    const pending = await runOf(trang, v2);
    expect(pending.run.status).toBe("calculating");
    await t.drain();
    const job = (await trang.get(`/api/v1/jobs/${d.job_id}`)).json().data;
    expect(job.state).toBe("done");
    expect(JSON.stringify(job.result)).not.toMatch(/gross|net"|17979500/);
    const run = await runOf(trang, v2);
    expect(run.run.status).toBe("calculated");
    expect(run.run.population_count).toBe(122);
    expect(run.run.snapshot.locked).toBe(true);
    const old = await runOf(trang, "run_2026_11_reg_1");
    expect(old.run.superseded_by).toBe(v2);
    expect(old.run.status).toBe("cancelled");
    const apr = await sql("SELECT state FROM approval_requests WHERE id = 'apr_run_11_check'");
    expect(apr[0].state).toBe("invalidated");
    const list = (await trang.get("/api/v1/payroll-runs?period=2026-11")).json().data.runs.map((x: { id: string }) => x.id);
    expect(list).toContain(v2);
    expect(list).not.toContain("run_2026_11_reg_1");
  });

  it("idempotency: cùng khoá + cùng nội dung trả lại kết quả cũ, không tạo kỳ trùng", async () => {
    const trang = await t.login("trang@example.com");
    const body = { pay_group_id: "pg_main", earning_period: "2026-11", payment_date: "2026-11-30", snapshot_id: null, policy_revision_id: "pol_monthly_1", rule_pack_revision_ids: ["rp_vn_2026_h2"], run_type: "off_cycle", variable_scheme_ids: ["vps_commission"] };
    const h = idem("g4run");
    const a = await trang.post("/api/v1/payroll-runs", body, h);
    const b = await trang.post("/api/v1/payroll-runs", body, h);
    expect(a.statusCode, a.body).toBe(201);
    expect(b.headers["idempotent-replay"]).toBe("true");
    expect(b.json().data.id).toBe(a.json().data.id);
    const n = await sql("SELECT count(*)::int AS n FROM payroll_runs WHERE run_type = 'off_cycle' AND period = '2026-11' AND superseded_by IS NULL AND status = 'draft'");
    expect(n[0].n).toBe(1);
  });

  it("T050 NV045 thay lương 18tr → 20tr từ 16/11: hai đoạn hiệu lực, chia theo phút chuẩn của kỳ, không chia đôi", async () => {
    const minh = await t.login("minh@example.com");
    const c = await calcOf(minh, v2, "emp_nv045");
    const base = c.lines.filter((l: { code: string }) => l.code === "BASE");
    expect(base).toHaveLength(2);
    expect(base[0].segment).toEqual({ from: "2026-11-01", to: "2026-11-16" });
    expect(base[1].segment).toEqual({ from: "2026-11-16", to: "2026-12-01" });
    for (const [l, amount] of [[base[0], 18_000_000], [base[1], 20_000_000]] as const) {
      expect(l.inputs.base).toBe(String(amount));
      const expected = Math.round((amount * Number(l.inputs.paid_minutes)) / Number(l.inputs.standard_minutes));
      expect(Number(l.amount)).toBe(expected);
    }
    expect(Number(base[0].amount) + Number(base[1].amount)).not.toBe(19_000_000);
  });

  it("T052 người vào giữa kỳ (NV120 từ 16/11): lương theo phút được trả / phút chuẩn cả kỳ", async () => {
    const minh = await t.login("minh@example.com");
    const c = await calcOf(minh, v2, "emp_nv120");
    const b = c.lines.find((l: { code: string }) => l.code === "BASE");
    expect(Number(b.inputs.paid_minutes)).toBeLessThan(Number(b.inputs.standard_minutes));
    expect(Number(b.inputs.standard_minutes)).toBe(10080);
    expect(Number(b.amount)).toBe(Math.round((Number(b.inputs.base) * Number(b.inputs.paid_minutes)) / 10080));
  });

  it("T053 phụ cấp khác treatment: phụ cấp ăn ca không chịu thuế, không vào nền BH", async () => {
    const minh = await t.login("minh@example.com");
    const c = await calcOf(minh, v2, "emp_nv045");
    const meal = c.lines.filter((l: { code: string }) => l.code === "ALW_MEAL");
    expect(meal.length).toBeGreaterThan(0);
    expect(meal.every((l: { taxable: boolean; insurable: boolean }) => !l.taxable && !l.insurable)).toBe(true);
    const mealSum = meal.reduce((a: number, l: { amount: string }) => a + Number(l.amount), 0);
    expect(Number(c.totals.taxable_gross)).toBe(Number(c.totals.gross) - mealSum);
    expect(c.totals.insurance_base).toBe("20000000");
  });

  it("T054 hoàn ứng (NV020) phân loại riêng: không vào gross, không chịu thuế, cộng vào thực lĩnh", async () => {
    const minh = await t.login("minh@example.com");
    const c = await calcOf(minh, v2, "emp_nv020");
    const re = c.lines.find((l: { code: string }) => l.code === "REIMB");
    expect(re.category).toBe("reimbursement");
    expect(re.taxable).toBe(false);
    const earn = c.lines.filter((l: { category: string }) => l.category === "earning").reduce((a: number, l: { amount: string }) => a + Number(l.amount), 0);
    expect(Number(c.totals.gross)).toBe(earn);
    expect(Number(c.totals.reimbursements)).toBe(Number(re.amount));
    expect(Number(c.totals.net)).toBe(Number(c.totals.gross) - Number(c.totals.insurance_employee) - Number(c.totals.pit) - Number(c.totals.deductions) + Number(re.amount));
  });

  it("T057 làm tròn ở từng dòng, giữ raw; tổng người và tổng kỳ khớp sau làm tròn", async () => {
    const rows = await sql<{ amount: string; raw: string }>("SELECT l.amount::text AS amount, l.raw FROM payroll_calc_lines l JOIN payroll_calculations c ON c.id = l.calculation_id WHERE c.run_id = $1", [v2]);
    expect(rows.every((r) => Number.isInteger(Number(r.amount)))).toBe(true);
    expect(rows.some((r) => r.raw.includes("."))).toBe(true);
    const calcs = await sql<{ net: string; gross: string }>("SELECT totals->>'net' AS net, totals->>'gross' AS gross FROM payroll_calculations WHERE run_id = $1", [v2]);
    const run = (await sql("SELECT totals FROM payroll_runs WHERE id = $1", [v2]))[0].totals;
    expect(calcs.reduce((a, c) => a + Number(c.gross), 0)).toBe(Number(run.gross));
    expect(calcs.reduce((a, c) => a + Number(c.net), 0)).toBe(Number(run.net));
    const minh = await t.login("minh@example.com");
    const v = (await minh.get(`/api/v1/payroll-validations?run_id=${v2}`)).json().data;
    expect(v.checks.find((c: { code: string }) => c.code === "balance").status).toBe("pass");
  });

  it("T060 replay cùng input manifest và engine version → output hash và từng dòng bằng nhau", async () => {
    const minh = await t.login("minh@example.com");
    const c = await calcOf(minh, v2, "emp_nv045");
    const r = await minh.post(`/api/v1/payroll-calculations/${c.calculation.id}/replay`, {}, idem());
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.mode).toBe("stored_input");
    expect(r.json().data.output_hash_match).toBe(true);
    expect(r.json().data.input_hash_match).toBe(true);
    expect(r.json().data.lines_match).toBe(true);
    const tr = await minh.get(`/api/v1/payroll-calculations/${c.calculation.id}/trace`);
    expect(tr.statusCode).toBe(200);
    expect(tr.json().data.output_hash).toBe(c.calculation.output_hash);
    expect(tr.json().data.sources.compensation).toHaveLength(2);
  });

  it("T058 kỳ mới vẫn giữ NV122 trong kỳ với blocker net âm (không âm thầm loại khỏi kỳ)", async () => {
    const minh = await t.login("minh@example.com");
    const run = await runOf(minh, v2);
    const e = run.employees.find((x: { employee_code: string }) => x.employee_code === "NV122");
    expect(e.status).toBe("blocker");
    expect(e.payable).toBeNull();
    expect(run.run.open_issues.blocker).toBeGreaterThan(0);
  });

  it("gửi kiểm tra: idempotent, approval payroll_check gắn run_hash; gửi lại khi đang chờ → 409", async () => {
    const trang = await t.login("trang@example.com");
    const run = await runOf(trang, v2);
    const h = idem("submit");
    const a = await trang.post(`/api/v1/payroll-runs/${v2}/submit`, { expected_version: 2, expected_run_hash: run.run.run_hash }, h);
    expect(a.statusCode, a.body).toBe(201);
    const b = await trang.post(`/api/v1/payroll-runs/${v2}/submit`, { expected_version: 2, expected_run_hash: run.run.run_hash }, h);
    expect(b.json().data.approval_id).toBe(a.json().data.approval_id);
    const c = await trang.post(`/api/v1/payroll-runs/${v2}/submit`, { expected_version: 2, expected_run_hash: run.run.run_hash }, idem());
    expect(c.statusCode).toBe(409);
    const apr = await sql("SELECT kind, subject_hash, assignee_role, state FROM approval_requests WHERE id = $1", [a.json().data.approval_id]);
    expect(apr[0]).toMatchObject({ kind: "payroll_check", subject_hash: run.run.run_hash, assignee_role: "checker", state: "pending" });
    const stale = await trang.post(`/api/v1/payroll-runs/${v2}/submit`, { expected_version: 1, expected_run_hash: run.run.run_hash }, idem());
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("VERSION_CONFLICT");
  });

  it("T066 đầu vào đổi sau khi tính: chạy lại kiểm tra phát hiện, approval cũ mất hiệu lực", async () => {
    // Giả lập: khoản thu hồi tạm ứng NV122 bị huỷ (G5), thưởng KPI một người được duyệt
    await sql("UPDATE earning_events SET state = 'rejected' WHERE id = 'ee_adv_NV122_11'");
    await sql("UPDATE earning_events SET state = 'approved' WHERE id = (SELECT id FROM earning_events WHERE code = 'BONUS_KPI' AND state = 'earned' ORDER BY id LIMIT 1)");
    const minh = await t.login("minh@example.com");
    const r = await minh.post("/api/v1/payroll-validations", { run_id: v2, expected_version: 2 }, idem());
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.result.drift).toBeGreaterThanOrEqual(2);
    expect(r.json().data.result.invalidated).toBeGreaterThanOrEqual(1);
    const issues = r.json().data.view.issues.filter((i: { code: string; status: string }) => i.code === "INPUT_CHANGED" && i.status === "open");
    expect(issues.length).toBeGreaterThanOrEqual(2);
    const apr = await sql("SELECT state FROM approval_requests WHERE kind = 'payroll_check' AND subject_id = $1", [v2]);
    expect(apr.every((a) => a.state === "invalidated")).toBe(true);
  });

  it("T065 hai lần tính lại đồng thời cùng phiên bản: một thành công, một VERSION_CONFLICT; duyệt bản cũ → APPROVAL_STALE", async () => {
    const trang = await t.login("trang@example.com");
    const old = await runOf(trang, v2);
    const [a, b] = await Promise.all([trang.post(`/api/v1/payroll-runs/${v2}/calculate`, { expected_version: 2 }, idem()), trang.post(`/api/v1/payroll-runs/${v2}/calculate`, { expected_version: 2 }, idem())]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([202, 409]);
    const ok = a.statusCode === 202 ? a : b;
    v3 = ok.json().data.run_id;
    expect(ok.json().data.version).toBe(3);
    await t.drain();
    const minh = await t.login("minh@example.com", { stepUp: true });
    const r = await minh.post(`/api/v1/payroll-runs/${v2}/check`, { decision: "approved", expected_run_hash: old.run.run_hash }, idem());
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("APPROVAL_STALE");
    const fresh = await runOf(trang, v3);
    expect(fresh.run.status).toBe("calculated");
    expect(fresh.run.run_hash).not.toBe(old.run.run_hash);
    const nv122 = fresh.employees.find((x: { employee_code: string }) => x.employee_code === "NV122");
    expect(nv122.status).not.toBe("blocker");
  });

  it("checker duyệt kiểm tra → kỳ 'Đã kiểm tra' + tạo approval payroll_approve cho người duyệt cuối (hợp đồng với G5)", async () => {
    const minh = await t.login("minh@example.com", { stepUp: true });
    // Xử lý cảnh báo được phép bỏ qua: chấp nhận có lý do
    const v = (await minh.get(`/api/v1/payroll-validations?run_id=${v3}`)).json().data;
    expect(v.issues.filter((i: { status: string; severity: string }) => i.status === "open" && i.severity === "blocker")).toHaveLength(0);
    for (const i of v.issues.filter((x: { status: string; waivable: boolean }) => x.status === "open" && x.waivable)) {
      const r = await minh.post(`/api/v1/payroll-issues/${i.id}/resolve`, { resolution: "accept_with_reason", reason: "Đã đối chiếu nguồn (CRM, quyết định thưởng) và chấp nhận biến động", expected_version: i.version }, idem());
      expect(r.statusCode, r.body).toBe(200);
    }
    const trang = await t.login("trang@example.com");
    const run = await runOf(trang, v3);
    const s = await trang.post(`/api/v1/payroll-runs/${v3}/submit`, { expected_version: 3, expected_run_hash: run.run.run_hash }, idem());
    expect(s.statusCode, s.body).toBe(201);
    const noStep = await t.login("minh@example.com");
    expect((await noStep.post(`/api/v1/payroll-runs/${v3}/check`, { decision: "approved", expected_run_hash: run.run.run_hash }, idem())).statusCode).toBe(401);
    const r = await minh.post(`/api/v1/payroll-runs/${v3}/check`, { decision: "approved", expected_run_hash: run.run.run_hash }, idem());
    expect(r.statusCode, r.body).toBe(200);
    const approveId = r.json().data.result.payroll_approve_approval_id;
    const checked = await runOf(trang, v3);
    expect(checked.run.status).toBe("checked");
    expect(checked.run.checker.id).toBe("usr_minh");
    const apr = (await sql("SELECT * FROM approval_requests WHERE id = $1", [approveId]))[0];
    expect(apr).toMatchObject({ kind: "payroll_approve", subject_type: "payroll_run", subject_id: v3, subject_version: 3, subject_hash: run.run.run_hash, beneficiary_hash: run.run.beneficiary_hash, totals_hash: run.run.totals_hash, assignee_role: "final_approver", stage: "approve", state: "pending", requested_by: "usr_minh" });
    expect(new Date(apr.expires_at).getTime() - t.clock.now().getTime()).toBe(7 * 86_400_000);
  });
});

describe("G4 · rule pack, chính sách, gross-up, chạy song song", () => {
  it("T055 rule pack: thiếu nguồn/đối tượng → needs_review chặn; chưa xác minh → không kích hoạt; xác minh + người khác rà soát → active, kỳ khoá không chạy lại", async () => {
    const trang = await t.login("trang@example.com");
    const v27 = await trang.post("/api/v1/rule-packs/rp_vn_2027_draft/validate", { expected_version: 1 }, idem());
    expect(v27.statusCode, v27.body).toBe(200);
    expect(v27.json().data.status).toBe("needs_review");
    const a27 = await trang.post("/api/v1/rule-packs/rp_vn_2027_draft/activate", { expected_version: 2, activate_from: "2027-01-01", reason: "Kích hoạt năm 2027" }, idem());
    expect(a27.json().code).toBe("RULE_PACK_UNVERIFIED");
    const list = (await trang.get("/api/v1/rule-packs")).json().data.packs;
    const h2 = list.find((p: { id: string }) => p.id === "rp_vn_2026_h2");
    expect(h2.badge).toBe("Chưa xác minh, chỉ minh hoạ");
    expect(h2.activation.allowed).toBe(false);
    const c = await trang.post("/api/v1/rule-pack-versions", { base_pack_id: "rp_vn_2026_h2", name: "Thuế TNCN và BH từ 01/2027 (thử nghiệm G4)", effective_from: "2027-01-01", basis: "payment_date", change_note: "Cập nhật trần đóng BH theo lương cơ sở mới", sources: [{ ref: "R05", title: "Luật BHXH 41/2024/QH15", url: "https://vanban.chinhphu.vn/?classid=1&docid=211199", checked_at: "2026-12-01" }], subject_scope: { residency: "resident", contract: ["full_time"] }, changes: { insurance_base_cap: "50000000" }, regression_cases: [{ name: "Fixture NV001", taxable_income: "2610000", expected_pit: "130500" }, { name: "45tr", taxable_income: "45000000", expected_pit: "5500000" }] }, idem());
    expect(c.statusCode, c.body).toBe(201);
    const id = c.json().data.id;
    const val = await trang.post(`/api/v1/rule-packs/${id}/validate`, { expected_version: 1 }, idem());
    expect(val.json().data.status).toBe("validated");
    expect(val.json().data.passed).toBe(2);
    const un = await trang.post(`/api/v1/rule-packs/${id}/activate`, { expected_version: 2, activate_from: "2027-01-01", reason: "Kích hoạt từ đầu năm" }, idem());
    expect(un.statusCode).toBe(422);
    expect(un.json().code).toBe("RULE_PACK_UNVERIFIED");
    // Chuyên viên xác minh (ngoài phạm vi demo): giả lập bằng cập nhật trực tiếp
    await sql("UPDATE rule_packs SET verified = true, demo_only = false WHERE id = $1", [id]);
    const before = (await sql("SELECT run_hash, rule_pack_ids FROM payroll_runs WHERE id = 'run_2026_10_reg_1'"))[0];
    const req = await trang.post(`/api/v1/rule-packs/${id}/activate`, { expected_version: 2, activate_from: "2027-01-01", reason: "Kích hoạt từ đầu năm" }, idem());
    expect(req.statusCode, req.body).toBe(201);
    expect((await trang.post(`/api/v1/rule-packs/${id}/review`, { decision: "approved", expected_subject_hash: req.json().data.subject_hash }, idem())).statusCode).toBe(403);
    const minh = await t.login("minh@example.com");
    const rv = await minh.post(`/api/v1/rule-packs/${id}/review`, { decision: "approved", expected_subject_hash: req.json().data.subject_hash }, idem());
    expect(rv.statusCode, rv.body).toBe(200);
    expect(rv.json().data.result.status).toBe("active");
    expect(rv.json().data.result.locked_runs_recalculated).toBe(0);
    const after = (await sql("SELECT run_hash, rule_pack_ids FROM payroll_runs WHERE id = 'run_2026_10_reg_1'"))[0];
    expect(after).toEqual(before);
  });

  it("chính sách: chia ngày cố định phải có lý do; gửi duyệt cần bộ mẫu đạt; người duyệt cuối kích hoạt, không hồi tố", async () => {
    const trang = await t.login("trang@example.com");
    const bad = await trang.post("/api/v1/pay-policies", { base_policy_id: "pol_monthly_1", name: "Chia 26 không lý do", strategy: "monthly_fixed_divisor", divisor_days: "26", minutes_per_day: 480, rounding: { unit: "1", mode: "half_up" }, ot_base: "base_only", valid_from: "2027-01-01" }, idem());
    expect(bad.statusCode).toBe(422);
    expect(bad.json().field_errors.divisor_reason).toBeTruthy();
    const cyc = await trang.post("/api/v1/pay-policies", { base_policy_id: "pol_monthly_1", name: "Công thức vòng lặp", strategy: "monthly_calendar", minutes_per_day: 480, rounding: { unit: "1", mode: "half_up" }, ot_base: "base_only", valid_from: "2027-01-01", formula_ast: { blocks: [{ id: "FS", kind: "FixedSalary", depends_on: ["TX"] }, { id: "TX", kind: "Tax", depends_on: ["FS"] }, { id: "NET", kind: "Net", depends_on: ["FS", "TX"] }] } }, idem());
    expect(cyc.statusCode).toBe(422);
    expect(cyc.json().field_errors.formula_ast).toMatch(/Vòng phụ thuộc|phụ thuộc/);
    const c = await trang.post("/api/v1/pay-policies", { base_policy_id: "pol_monthly_1", name: "Lương tháng theo lịch kỳ 2027", strategy: "monthly_calendar", minutes_per_day: 480, rounding: { unit: "1", mode: "half_up" }, ot_base: "base_only", valid_from: "2027-01-01" }, idem());
    expect(c.statusCode, c.body).toBe(201);
    const id = c.json().data.id;
    const noTest = await trang.post(`/api/v1/pay-policies/${id}/submit`, { expected_version: 1 }, idem());
    expect(noTest.json().code).toBe("BLOCKERS_OPEN");
    const test = await trang.post("/api/v1/pay-policy-tests", { policy_ids: ["pol_monthly_1", id], period: "2026-10" }, idem());
    expect(test.statusCode, test.body).toBe(200);
    expect(test.json().data.golden_failed).toBe(0);
    const s = await trang.post(`/api/v1/pay-policies/${id}/submit`, { expected_version: 1 }, idem());
    expect(s.statusCode, s.body).toBe(201);
    const hung = await t.login("hung@example.com", { stepUp: true });
    const d = await hung.post(`/api/v1/pay-policies/${id}/decision`, { decision: "approved", expected_subject_hash: s.json().data.subject_hash }, idem());
    expect(d.statusCode, d.body).toBe(200);
    const pols = (await trang.get("/api/v1/pay-policies")).json().data.policies;
    expect(pols.find((p: { id: string }) => p.id === id).status).toBe("active");
    const old = pols.find((p: { id: string }) => p.id === "pol_monthly_1");
    expect(old.status).toBe("active");
    expect(old.valid_to).toBe("2027-01-01");
  });

  it("T059 gross-up: hội tụ có trace; không hội tụ trả lỗi kèm trace, không trả số gần đúng", async () => {
    const trang = await t.login("trang@example.com");
    const ok = await trang.post("/api/v1/payroll/gross-up", { target_net: "20000000", insurance: "rule_pack" }, idem());
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.converged).toBe(true);
    expect(Math.abs(Number(ok.json().data.net) - 20_000_000)).toBeLessThanOrEqual(1);
    expect(Number(ok.json().data.gross)).toBeGreaterThan(20_000_000);
    const bad = await trang.post("/api/v1/payroll/gross-up", { target_net: "20000000", upper_bound: "15000000" }, idem());
    expect(bad.statusCode).toBe(422);
    expect(bad.json().safe_context.converged).toBe(false);
    expect(bad.json().safe_context.trace.length).toBeGreaterThan(0);
    expect(bad.json().detail).toMatch(/không hội tụ/i);
    const few = await trang.post("/api/v1/payroll/gross-up", { target_net: "20000000", tolerance: "0", max_iterations: 3 }, idem());
    expect(few.statusCode).toBe(422);
    const saved = await sql("SELECT converged FROM gross_up_requests ORDER BY created_at");
    expect(saved.map((x) => x.converged)).toEqual([true, false, false]);
  });

  it("T120 chạy song song với hệ thống cũ: đối chiếu từng người/thành phần, sổ ngoại lệ, ký xác nhận, xuất chống formula injection", async () => {
    const trang = await t.login("trang@example.com");
    const nv2 = await calcOf(trang, "run_2026_10_reg_1", "emp_nv002");
    const csv = ["employee_code,component,amount", "NV001,NET,17979500", "NV001,PIT,130500", `NV002,NET,${Number(nv2.totals.net) + 1000}`, "NV002,PIT," + nv2.totals.pit, "NV999,NET,10000000", "NV003,NET,1.234.567"].join("\n");
    const r = await trang.post("/api/v1/payroll-runs/run_2026_10_reg_1/parallel-imports", { legacy_system: "Excel lương cũ", file_name: "luong-10-2026.csv", csv }, idem());
    expect(r.statusCode, r.body).toBe(201);
    const d = r.json().data;
    expect(d).toMatchObject({ matched: 3, mismatched: 1, missing_in_new: 1, error_rows: 1 });
    const det = (await trang.get(`/api/v1/parallel-imports/${d.id}`)).json().data;
    const mm = det.lines.find((l: { status: string }) => l.status === "mismatch");
    expect(mm.delta).toBe("-1000");
    const self = await trang.post(`/api/v1/parallel-imports/${d.id}/sign-off`, { expected_version: 1, note: "Đã đối chiếu xong kỳ 10" }, idem());
    expect(self.statusCode).toBe(403);
    const minh = await t.login("minh@example.com", { stepUp: true });
    const open = await minh.post(`/api/v1/parallel-imports/${d.id}/sign-off`, { expected_version: 1, note: "Đã đối chiếu xong kỳ 10" }, idem());
    expect(open.json().code).toBe("BLOCKERS_OPEN");
    for (const l of det.lines.filter((x: { status: string }) => x.status === "mismatch" || x.status === "missing_new")) {
      const n = await trang.post(`/api/v1/parallel-imports/${d.id}/lines/${l.id}/note`, { note: l.status === "mismatch" ? "=HYPERLINK(\"http://x\") hệ thống cũ làm tròn nghìn" : "Mã cũ không còn trong hệ thống mới" }, idem());
      expect(n.statusCode).toBe(200);
    }
    const so = await minh.post(`/api/v1/parallel-imports/${d.id}/sign-off`, { expected_version: 1, note: "Đã đối chiếu xong kỳ 10, chênh lệch có giải trình" }, idem());
    expect(so.statusCode, so.body).toBe(200);
    const ex = await minh.get(`/api/v1/parallel-imports/${d.id}/export.csv`);
    expect(ex.statusCode).toBe(200);
    expect(ex.body).toContain("'=HYPERLINK");
    expect(ex.body).not.toMatch(/,=HYPERLINK/);
  });
});

describe("G4 · thuế, người phụ thuộc, tờ khai", () => {
  it("hồ sơ thuế/BH: C&B thấy số BH xác nhận; HR không xem lương thấy đã ẩn; người phụ thuộc trùng nội bộ được gắn cờ, không tuyên bố kiểm tra toàn quốc", async () => {
    const trang = await t.login("trang@example.com");
    const p = (await trang.get("/api/v1/statutory-profiles/emp_nv001")).json().data;
    expect(p.current.confirmed_ins_employee).toBe("1890000");
    const lan = await t.login("lan@example.com");
    const l = await lan.get("/api/v1/statutory-profiles/emp_nv001");
    expect(l.statusCode).toBe(200);
    expect(l.json().data.current.confirmed_ins_employee).toBeNull();
    expect(l.json().meta.redacted_fields).toContain("confirmed_ins_employee");
    const a = await trang.post("/api/v1/dependent-registrations", { employment_id: "emp_nv004", dependant_label: "Con (minh hoạ)", relation: "con", dependant_identifier: "079123456789", eligible_from: "2026-12", evidence_note: "Bản sao giấy khai sinh" }, idem());
    expect(a.statusCode, a.body).toBe(201);
    expect(a.json().data.internal_duplicate).toBe(false);
    const b = await trang.post("/api/v1/dependent-registrations", { employment_id: "emp_nv005", dependant_label: "Con (minh hoạ)", relation: "con", dependant_identifier: "079123456789", eligible_from: "2026-12", evidence_note: "Bản sao giấy khai sinh" }, idem());
    expect(b.json().data.internal_duplicate).toBe(true);
    expect(b.json().data.duplicate_check.national_check).toBe(false);
    const raw = await sql("SELECT dependant_token FROM dependent_registrations WHERE id = $1", [b.json().data.id]);
    expect(raw[0].dependant_token).not.toContain("079123456789");
    const det = (await trang.get("/api/v1/statutory-profiles/emp_nv005")).json().data;
    expect(JSON.stringify(det)).not.toContain("079123456789");
    expect(det.checks.find((c: { code: string }) => c.code === "DEPENDANT_DUPLICATE").ok).toBe(false);
  });

  it("hồ sơ thuế/BH mới theo hiệu lực, không sửa hồi tố; tờ khai: nháp → xuất (cần xác thực lại) → biên nhận → đối soát, không bao giờ 'đã nộp'", async () => {
    const trang = await t.login("trang@example.com");
    const cur = (await trang.get("/api/v1/statutory-profiles/emp_nv003")).json().data.current;
    const back = await trang.post("/api/v1/statutory-profiles", { employment_id: "emp_nv003", valid_from: "2020-01-01", resident: true, dependants: 2, insurance_mode: "rule_pack", pit_mode: "progressive", evidence: "Hồi tố thử", expected_current_version: cur.version }, idem());
    expect(back.json().code).toBe("TEMPORAL_OVERLAP");
    const ok = await trang.post("/api/v1/statutory-profiles", { employment_id: "emp_nv003", valid_from: "2027-01-01", resident: true, dependants: 3, insurance_mode: "rule_pack", pit_mode: "progressive", evidence: "Đăng ký thêm người phụ thuộc từ 2027", expected_current_version: cur.version }, idem());
    expect(ok.statusCode, ok.body).toBe(201);
    const minh = await t.login("minh@example.com");
    const fd = await minh.post("/api/v1/filing-drafts", { kind: "pit_monthly", period: "2026-10" }, idem());
    expect(fd.statusCode, fd.body).toBe(201);
    const dup = await minh.post("/api/v1/filing-drafts", { kind: "insurance_monthly", period: "2026-10" }, idem());
    expect(dup.statusCode).toBe(409);
    const id = fd.json().data.id;
    const noStep = await minh.post(`/api/v1/filing-drafts/${id}/export`, { expected_version: 1 }, idem());
    expect(noStep.statusCode).toBe(401);
    await minh.stepUp();
    const ex = await minh.post(`/api/v1/filing-drafts/${id}/export`, { expected_version: 1 }, idem());
    expect(ex.statusCode, ex.body).toBe(200);
    expect(ex.json().data).toMatchObject({ status: "exported", submitted: false });
    const rc = await minh.post("/api/v1/filing-reconciliations", { filing_draft_id: id, action: "record_receipt", outcome: "accepted", receipt_ref: "BN-2026-10-001", evidence: "Biên nhận điện tử (minh hoạ)", expected_version: 2 }, idem());
    expect(rc.json().data.status).toBe("accepted");
    const list = (await minh.get("/api/v1/filing-drafts?period=2026-10")).json().data.drafts;
    const fdRow = list.find((x: { id: string }) => x.id === id);
    const mm = await minh.post("/api/v1/filing-reconciliations", { filing_draft_id: id, action: "reconcile", evidence: "Đối chiếu tổng thuế", receipt_totals: { pit: "1" }, expected_version: 3 }, idem());
    expect(mm.json().data.matched).toBe(false);
    const rec = await minh.post("/api/v1/filing-reconciliations", { filing_draft_id: id, action: "reconcile", evidence: "Đối chiếu tổng thuế", receipt_totals: { pit: fdRow.totals.pit }, expected_version: 3 }, idem());
    expect(rec.json().data.status).toBe("reconciled");
  });
});
