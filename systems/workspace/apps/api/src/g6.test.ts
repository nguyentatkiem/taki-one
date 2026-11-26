/**
 * Test nhóm G6 (hiệu suất): công thức KPI (AC11), khoá mục tiêu và phiên bản thay đổi, tỷ lệ đúng hạn và tải công việc,
 * quyền đọc đánh giá (AC13), quy trình đánh giá và yêu cầu xem xét giữ bản đã chốt, thẻ báo cáo, trợ lý hiệu suất.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, idem, type TestApp } from "./testkit";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

const kpiOf = (d: any, id: string) => d.goals.flatMap((g: any) => g.kpis).find((k: any) => k.id === id);

describe("M25 mục tiêu và KPI (AC11)", () => {
  it("ví dụ đặc tả: 60% × 90% + 40% × 80% = 86%, so với kỳ trước 80% (+6 điểm)", async () => {
    const minhanh = await t.login("minhanh@taki.demo");
    const r = await minhanh.get("/api/v1/performance/goals?period=2026-11");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.viewer_role).toBe("self");
    expect(d.goals[0].locked).toBe(true);
    const k1 = kpiOf(d, "kpi_minhanh_tet");
    const k2 = kpiOf(d, "kpi_minhanh_content");
    expect(k1.score.completion).toBeCloseTo(0.9, 6);
    expect(k1.score.contribution).toBeCloseTo(0.54, 6);
    expect(k2.score.completion).toBeCloseTo(0.8, 6);
    expect(k2.score.contribution).toBeCloseTo(0.32, 6);
    expect(d.summary.total).toBeCloseTo(0.86, 6);
    expect(d.summary.band.title).toBe("Đạt kỳ vọng");
    expect(d.summary.previous.total).toBeCloseTo(0.8, 6);
    expect(d.summary.delta_points).toBeCloseTo(0.06, 6);
    expect(d.goals[0].changes[0]).toMatchObject({ field: "target", version_no: 2 });
    expect(d.goals[0].changes[0].reason.length).toBeGreaterThan(5);
    expect(d.definition.principles.join(" ")).toContain("Không dùng số tin nhắn");
  });

  it("AC11: mục tiêu 0 chưa có quy tắc và thiếu số liệu trả null + lý do, không 0/100%, không lỗi chia 0", async () => {
    const nam = await t.login("nam@taki.demo");
    const vu = (await nam.get("/api/v1/performance/goals?period=2026-11&member_id=mem_quocvu")).json().data;
    const zero = kpiOf(vu, "kpi_quocvu_complaints");
    expect(zero.score.completion).toBeNull();
    expect(zero.score.contribution).toBeNull();
    expect(zero.score.reason_null).toContain("Mục tiêu bằng 0");
    expect(vu.summary.total).toBeNull();
    expect(vu.summary.reason_null).toContain("Chưa đủ dữ liệu");
    expect(vu.summary.band.title).toBe("Chưa đủ dữ liệu");
    expect(kpiOf(vu, "kpi_quocvu_kv").score.completion).toBe(1);

    const ha = (await nam.get("/api/v1/performance/goals?period=2026-11&member_id=mem_thuha")).json().data;
    const sched = kpiOf(ha, "kpi_thuha_schedule");
    expect(sched.score.completion).toBeNull();
    expect(sched.score.reason_null).toBe("Chưa có số liệu thực tế");
    expect(ha.summary.total).toBeNull();
    expect(ha.summary.missing.map((m: any) => m.kpi_id)).toContain("kpi_thuha_schedule");

    const kl = (await nam.get("/api/v1/performance/goals?period=2026-11&member_id=mem_khanhlinh")).json().data;
    const viol = kpiOf(kl, "kpi_khanhlinh_violations");
    expect(viol.score.completion).toBe(1);
    expect(viol.score.rule).toContain("Mục tiêu 0");
    // CPL thấp hơn mục tiêu: tính vượt trong trần 120% đã duyệt
    expect(kpiOf(kl, "kpi_khanhlinh_cpl").score.completion).toBeCloseTo(80_000 / 72_000, 6);
    expect(kl.summary.total).not.toBeNull();
    for (const body of [vu, ha, kl]) expect(JSON.stringify(body)).not.toMatch(/NaN|Infinity/);
  });

  it("tổng trọng số phải đúng 100%: điểm tổng để trống và không khoá được", async () => {
    const nam = await t.login("nam@taki.demo");
    const tu = (await nam.get("/api/v1/performance/goals?period=2026-11&member_id=mem_tuan")).json().data;
    expect(tu.goals[0].status).toBe("draft");
    expect(tu.goals[0].scorecard.total).toBeNull();
    expect(tu.goals[0].scorecard.reason_null).toContain("Tổng trọng số là 90%");
    expect(tu.goals[0].weight_error).toContain("cần đúng 100%");
    const lock = await nam.post(`/api/v1/performance/goals/${tu.goals[0].id}/lock`, { expected_version: tu.goals[0].version }, idem());
    expect(lock.statusCode).toBe(422);
    expect(lock.json().detail).toContain("100%");
    const self = await (await t.login("tuan@taki.demo")).post(`/api/v1/performance/goals/${tu.goals[0].id}/lock`, { expected_version: tu.goals[0].version }, idem());
    expect(self.statusCode).toBe(403);
  });

  it("mục tiêu đã khoá: đổi trọng số cần lý do, giữ tổng 100% và tạo phiên bản", async () => {
    const nam = await t.login("nam@taki.demo");
    const before = (await nam.get("/api/v1/performance/goals?period=2026-11&member_id=mem_khanhlinh")).json().data.goals[0];
    expect(before.locked).toBe(true);
    const url = `/api/v1/performance/goals/${before.id}/changes`;
    const noReason = await nam.post(url, { items: [{ kpi_id: "kpi_khanhlinh_cpl", field: "weight", new_value: 40 }, { kpi_id: "kpi_khanhlinh_leads", field: "weight", new_value: 40 }], expected_version: before.version }, idem());
    expect(noReason.statusCode).toBe(422);
    expect(noReason.json().field_errors.reason).toBeTruthy();
    const broken = await nam.post(url, { kpi_id: "kpi_khanhlinh_cpl", field: "weight", new_value: 40, reason: "Điều chỉnh ưu tiên khách tiềm năng", expected_version: before.version }, idem());
    expect(broken.statusCode).toBe(422);
    expect(broken.json().detail).toContain("cần đúng 100%");
    const owner = await (await t.login("khanhlinh@taki.demo")).post(url, { items: [{ kpi_id: "kpi_khanhlinh_cpl", field: "weight", new_value: 40 }, { kpi_id: "kpi_khanhlinh_leads", field: "weight", new_value: 40 }], reason: "Tự đổi trọng số", expected_version: before.version }, idem());
    expect(owner.statusCode).toBe(403);
    const okR = await nam.post(url, { items: [{ kpi_id: "kpi_khanhlinh_cpl", field: "weight", new_value: 40 }, { kpi_id: "kpi_khanhlinh_leads", field: "weight", new_value: 40 }], reason: "Ưu tiên số khách tiềm năng theo chỉ đạo họp phòng 20/11", expected_version: before.version }, idem());
    expect(okR.statusCode).toBe(200);
    expect(okR.json().data.version_no).toBe(2);
    expect(okR.json().data.weight_sum).toBe(100);
    const stale = await nam.post(url, { items: [{ kpi_id: "kpi_khanhlinh_cpl", field: "target", new_value: 75_000 }], reason: "Phiên bản cũ", expected_version: before.version }, idem());
    expect(stale.statusCode).toBe(409);
    const after = (await nam.get("/api/v1/performance/goals?period=2026-11&member_id=mem_khanhlinh")).json().data.goals[0];
    expect(after.definition_version).toBe(2);
    expect(after.changes.filter((c: any) => c.version_no === 2).map((c: any) => [c.kpi_id, c.old_value, c.new_value])).toEqual(expect.arrayContaining([["kpi_khanhlinh_cpl", "50", "40"], ["kpi_khanhlinh_leads", "30", "40"]]));
    expect(after.weight_sum).toBe(100);
  });

  it("cập nhật kết quả: chỉ chủ KPI, kiểm phiên bản; quản lý xác minh một lần, nhân viên không tự xác minh", async () => {
    const minhanh = await t.login("minhanh@taki.demo");
    const nam = await t.login("nam@taki.demo");
    const k = kpiOf((await minhanh.get("/api/v1/performance/goals?period=2026-11")).json().data, "kpi_minhanh_content");
    const url = "/api/v1/performance/kpis/kpi_minhanh_content/updates";
    expect((await minhanh.post(url, { value: 80_000, note: "Cập nhật", expected_version: k.version - 1 }, idem())).statusCode).toBe(409);
    expect((await nam.post(url, { value: 90_000, note: "Quản lý sửa hộ", expected_version: k.version }, idem())).statusCode).toBe(403);
    expect((await (await t.login("thuha@taki.demo")).post(url, { value: 1, note: "x", expected_version: k.version }, idem())).statusCode).toBe(404);
    const missing = await minhanh.post(url, { note: "Thiếu giá trị", expected_version: k.version }, idem());
    expect(missing.statusCode).toBe(422);
    const r = await minhanh.post(url, { value: 80_000, note: "Đối chiếu lại số liệu ngày 23/11", evidence_file_ids: ["fil_g6_content_report"], evidence_links: [{ label: "Báo cáo Fanpage", url: "https://example.com/report" }], expected_version: k.version }, idem());
    expect(r.statusCode).toBe(201);
    const updId = r.json().data.id;
    expect((await minhanh.post(`/api/v1/performance/kpi-updates/${updId}/verify`, {}, idem())).statusCode).toBe(403);
    expect((await nam.post(`/api/v1/performance/kpi-updates/${updId}/dispute`, { reason: "x" }, idem())).statusCode).toBe(422);
    expect((await nam.post(`/api/v1/performance/kpi-updates/${updId}/verify`, {}, idem())).statusCode).toBe(200);
    expect((await nam.post(`/api/v1/performance/kpi-updates/${updId}/verify`, {}, idem())).statusCode).toBe(409);
    const d = (await minhanh.get("/api/v1/performance/goals?period=2026-11")).json().data;
    expect(kpiOf(d, "kpi_minhanh_content").verification).toBe("verified");
    expect(d.summary.total).toBeCloseTo(0.86, 6);
  });

  it("quản lý chỉ thấy người mình quản lý trực tiếp; review.read_all không áp ở màn mục tiêu", async () => {
    const nam = await t.login("nam@taki.demo");
    expect((await nam.get("/api/v1/performance/goals?period=2026-11&member_id=mem_quynh")).statusCode).toBe(404);
    const minhanh = await t.login("minhanh@taki.demo");
    expect((await minhanh.get("/api/v1/performance/goals?period=2026-11&member_id=mem_quynh")).json().data.viewer_role).toBe("manager");
    const trung = await t.login("trung@taki.demo");
    expect((await trung.get("/api/v1/performance/goals?period=2026-11&member_id=mem_minhanh")).statusCode).toBe(404);
    expect((await (await t.login("ngoclinh@taki.demo")).get("/api/v1/performance/goals?member_id=mem_minhanh")).statusCode).toBe(404);
    expect((await (await t.login("huy@taki.demo")).get("/api/v1/performance/goals?member_id=mem_minhanh")).statusCode).toBe(404);
  });

  it("phản hồi sai lệch: nhân viên gửi, quản lý trả lời", async () => {
    const thuha = await t.login("thuha@taki.demo");
    const r = await thuha.post("/api/v1/performance/feedback", { object_type: "kpi", object_id: "kpi_thuha_content", body: "Bộ nội dung số 7 đã duyệt ngày 22/11 nhưng chưa được tính." }, idem());
    expect(r.statusCode).toBe(201);
    const id = r.json().data.id;
    expect((await thuha.post(`/api/v1/performance/feedback/${id}/respond`, { response: "Tự trả lời" }, idem())).statusCode).toBe(403);
    const nam = await t.login("nam@taki.demo");
    expect((await nam.post(`/api/v1/performance/feedback/${id}/respond`, { response: "Đã kiểm tra, sẽ cập nhật mốc 7/8." }, idem())).statusCode).toBe(200);
    const fb = (await thuha.get("/api/v1/performance/goals?period=2026-11")).json().data.feedback;
    expect(fb.find((f: any) => f.id === id)).toMatchObject({ status: "resolved", response: "Đã kiểm tra, sẽ cập nhật mốc 7/8." });
  });
});

describe("Thẻ báo cáo và trợ lý hiệu suất", () => {
  it("quản lý phát thẻ báo cáo vào hội thoại; nhân viên gửi số liệu thì thẻ chuyển Đã gửi", async () => {
    const nam = await t.login("nam@taki.demo");
    const r = await nam.post("/api/v1/performance/report-requests", { conversation_id: "cv_dm_nam_minhanh", member_id: "mem_minhanh", kpi_id: "kpi_minhanh_tet", period: "2026-11", due_at: "2026-11-25T10:00:00.000Z" }, idem());
    expect(r.statusCode).toBe(201);
    const { id, card } = r.json().data;
    expect(card).toMatchObject({ type: "report", status: "pending", status_label: "Chưa gửi" });
    expect(card.actions[0].href).toContain("/performance/goals");
    expect((await nam.post("/api/v1/performance/report-requests", { conversation_id: "cv_dm_nam_minhanh", member_id: "mem_minhanh", kpi_id: "kpi_minhanh_tet", period: "2026-11" }, idem())).statusCode).toBe(409);
    const minhanh = await t.login("minhanh@taki.demo");
    expect((await minhanh.post("/api/v1/performance/report-requests", { conversation_id: "cv_dm_nam_minhanh", member_id: "mem_minhanh", kpi_id: "kpi_minhanh_tet", period: "2026-11" }, idem())).statusCode).toBe(403);
    const k = kpiOf((await minhanh.get("/api/v1/performance/goals?period=2026-11")).json().data, "kpi_minhanh_tet");
    const u = await minhanh.post("/api/v1/performance/kpis/kpi_minhanh_tet/updates", { milestones_done: 9, note: "Báo cáo theo yêu cầu", expected_version: k.version }, idem());
    expect(u.statusCode).toBe(201);
    expect(u.json().data.report_requests_submitted).toContain(id);
    const row = (await t.db.tq<{ status: string; version: number }>("tn_taki", "SELECT status, version FROM report_requests WHERE id = $1", [id]))[0];
    expect(row).toMatchObject({ status: "submitted", version: 2 });
  });

  it("gợi ý của trợ lý chỉ dựa trên mục tiêu, kết quả và bằng chứng; ghi nhận lần chạy AI", async () => {
    const thuha = await t.login("thuha@taki.demo");
    const r = await thuha.get("/api/v1/performance/suggestions?period=2026-11");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.run_id).toMatch(/^air_/);
    expect(d.items.some((i: any) => i.kind === "missing_data" && i.text.includes("Tỷ lệ bài đăng đúng lịch"))).toBe(true);
    expect(d.basis).toContain("Không dựa trên số tin nhắn");
    const again = (await thuha.get("/api/v1/performance/suggestions?period=2026-11")).json().data;
    expect(again.run_id).toBe(d.run_id);
    const khoa = await t.login("khoa@partner.demo", { tenantId: "tn_taki" });
    expect((await khoa.get("/api/v1/performance/suggestions")).statusCode).toBe(404);
  });
});

describe("M26 hiệu suất và tải đội nhóm", () => {
  beforeAll(async () => {
    // Kỳ và việc riêng cho phòng Tài chính (tháng 6/2026) để kiểm công thức độc lập với dữ liệu nhóm khác
    const v = (d: string) => `${d}T03:00:00.000Z`;
    const tasks = [
      { id: "task_g6t_a", code: "G6T-1", assignee: "mem_tc1", status: "done", original: v("2026-06-10"), due: v("2026-06-15"), completed: v("2026-06-12"), cancelled: null, est: 8 },
      { id: "task_g6t_b", code: "G6T-2", assignee: "mem_tc1", status: "done", original: v("2026-06-20"), due: v("2026-06-20"), completed: v("2026-06-19"), cancelled: null, est: 4 },
      { id: "task_g6t_c", code: "G6T-3", assignee: "mem_tc2", status: "cancelled", original: v("2026-06-05"), due: v("2026-06-05"), completed: null, cancelled: v("2026-06-04"), est: 2 },
      { id: "task_g6t_d", code: "G6T-4", assignee: "mem_tc2", status: "in_progress", original: v("2026-06-08"), due: v("2026-06-08"), completed: null, cancelled: null, est: null },
      { id: "task_g6t_e", code: "G6T-5", assignee: "mem_tc2", status: "done", original: v("2026-06-25"), due: v("2026-06-25"), completed: v("2026-06-28"), cancelled: null, est: 6 }
    ];
    await t.db.tenantTx("tn_taki", async (q) => {
      await q.query("INSERT INTO goal_periods (id, tenant_id, code, label, start_date, end_date, status) VALUES ('per_g6t_2026_06','tn_taki','2026-06','Tháng 6/2026','2026-06-01','2026-06-30','closed')");
      for (const x of tasks) {
        await q.query(
          "INSERT INTO tasks (id, tenant_id, code, title, assignee_member_id, created_by, status, requires_review, original_due_at, due_at, completed_at, cancelled_at, estimate_hours, created_at, updated_at) VALUES ($1,'tn_taki',$2,$3,$4,'mem_thuy',$5,true,$6,$7,$8,$9,$10,$11,$11)",
          [x.id, x.code, `Việc kiểm thử ${x.code}`, x.assignee, x.status, x.original, x.due, x.completed, x.cancelled, x.est, "2026-06-01T02:00:00.000Z"]
        );
      }
    });
  });

  it("tỷ lệ đúng hạn dùng hạn gốc, luôn có mẫu số; việc huỷ không tính; báo việc đến hạn chưa xong", async () => {
    const thuy = await t.login("thuy@taki.demo");
    const r = await thuy.get("/api/v1/performance/team?department_id=dep_tc&period=2026-06");
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.mode).toBe("detail");
    expect(d.on_time.denominator).toBe(3);
    expect(d.on_time.numerator).toBe(1);
    expect(d.on_time.rate).toBeCloseTo(1 / 3, 6);
    expect(d.on_time.numerator_current_due).toBe(2);
    expect(d.on_time.excluded).toEqual(expect.arrayContaining([expect.objectContaining({ id: "task_g6t_c", reason: expect.stringContaining("huỷ") })]));
    expect(d.on_time.due_not_done.count).toBe(1);
    expect(d.on_time.due_not_done.items[0].id).toBe("task_g6t_d");
    expect(d.on_time.definition).toContain("hạn gốc");
    expect(d.stats.completed.value).toBe(3);
    expect(d.stats.total.value).toBe(4);
    expect(d.stats.overdue.value).toBe(1);
    expect(d.stats.completed.change).toBeNull();
    expect(d.breakdown.reduce((s: number, b: any) => s + b.count, 0)).toBe(d.stats.total.value);
    expect(d.notes.join(" ")).toContain("Không dùng số tin nhắn");
  });

  it("tải công việc: thiếu ước lượng hoặc năng lực → % null kèm lý do; có năng lực xác nhận mới quy ra %", async () => {
    const thuy = await t.login("thuy@taki.demo");
    const get = async () => (await thuy.get("/api/v1/performance/team?department_id=dep_tc&period=2026-06")).json().data.workload.rows;
    let rows = await get();
    const tc1 = rows.find((x: any) => x.member.id === "mem_tc1");
    const tc2 = rows.find((x: any) => x.member.id === "mem_tc2");
    expect(tc1).toMatchObject({ count: 2, estimated_hours: 12, percent: null, reason_null: "Chưa xác nhận năng lực khả dụng" });
    expect(tc2.count).toBe(2);
    expect(tc2.percent).toBeNull();
    expect(tc2.reason_null).toContain("chưa ước lượng");
    expect((await thuy.put("/api/v1/performance/capacity", { member_id: "mem_tc1", period: "2026-06", hours: 40 }, idem())).statusCode).toBe(200);
    expect((await thuy.put("/api/v1/performance/capacity", { member_id: "mem_tc2", period: "2026-06", hours: 40 }, idem())).statusCode).toBe(200);
    rows = await get();
    expect(rows.find((x: any) => x.member.id === "mem_tc1").percent).toBeCloseTo(12 / 40, 6);
    expect(rows.find((x: any) => x.member.id === "mem_tc2").percent).toBeNull();
    const nam = await t.login("nam@taki.demo");
    expect((await nam.put("/api/v1/performance/capacity", { member_id: "mem_tc1", period: "2026-06", hours: 10 }, idem())).statusCode).toBe(404);
  });

  it("phạm vi: trưởng phòng chỉ xem phòng mình; giám đốc xem tổng hợp không chi tiết từng người; HR không có quyền", async () => {
    const nam = await t.login("nam@taki.demo");
    expect((await nam.get("/api/v1/performance/team?department_id=dep_tc&period=2026-06")).statusCode).toBe(404);
    const own = (await nam.get("/api/v1/performance/team?period=2026-11")).json().data;
    expect(own.department.id).toBe("dep_mkt");
    expect(own.mode).toBe("detail");
    expect(own.workload.rows.length).toBe(own.department.member_count);
    expect(own.blockers.map((b: any) => b.title)).toEqual(expect.arrayContaining(["Chưa có tài nguyên thiết kế", "Chưa thống nhất thông điệp"]));
    const trung = await t.login("trung@taki.demo");
    const agg = (await trung.get("/api/v1/performance/team?department_id=dep_tc&period=2026-06")).json().data;
    expect(agg.mode).toBe("aggregate");
    expect(agg.workload.rows).toEqual([]);
    expect(agg.goals_summary).toEqual([]);
    expect(agg.on_time.denominator).toBe(3);
    expect((await (await t.login("ngoclinh@taki.demo")).get("/api/v1/performance/team")).statusCode).toBe(403);
    const causes = (await (await t.login("thuy@taki.demo")).get("/api/v1/performance/team/causes?kind=overdue&department_id=dep_tc&period=2026-06")).json().data;
    expect(causes.items.length + causes.hidden_count).toBe(1);
  });

  it("vướng mắc: thêm, cập nhật có phiên bản; người không liên quan không sửa được", async () => {
    const nam = await t.login("nam@taki.demo");
    const r = await nam.post("/api/v1/performance/blockers", { title: "Chưa chốt lịch KOL tuần 3", description: "Chờ phản hồi từ đối tác KOL.", related_type: "project", related_id: "prj_tet2027", owner_member_id: "mem_thuha", due_date: "2026-11-27" }, idem());
    expect(r.statusCode).toBe(201);
    const id = r.json().data.id;
    expect((await (await t.login("khanhlinh@taki.demo")).patch(`/api/v1/performance/blockers/${id}`, { status: "resolved", expected_version: 1 }, idem())).statusCode).toBe(403);
    const thuha = await t.login("thuha@taki.demo");
    expect((await thuha.patch(`/api/v1/performance/blockers/${id}`, { status: "in_progress", expected_version: 1 }, idem())).statusCode).toBe(200);
    expect((await thuha.patch(`/api/v1/performance/blockers/${id}`, { status: "resolved", expected_version: 1 }, idem())).statusCode).toBe(409);
    expect((await (await t.login("lananh@taki.demo")).patch(`/api/v1/performance/blockers/${id}`, { status: "resolved", expected_version: 2 }, idem())).statusCode).toBe(404);
  });
});

describe("M27 đánh giá định kỳ (AC13)", () => {
  it("AC13: quản trị kỹ thuật và khách không đọc được đánh giá cá nhân (404)", async () => {
    const huy = await t.login("huy@taki.demo");
    expect((await huy.get("/api/v1/performance/reviews/rev_minhanh_2026_11")).statusCode).toBe(404);
    expect((await huy.get("/api/v1/performance/reviews?tab=team")).json().data.team).toEqual([]);
    const khoa = await t.login("khoa@partner.demo", { tenantId: "tn_taki" });
    expect((await khoa.get("/api/v1/performance/reviews/rev_minhanh_2026_11")).statusCode).toBe(404);
    expect((await khoa.get("/api/v1/performance/reviews")).statusCode).toBe(404);
    expect((await (await t.login("thuha@taki.demo")).get("/api/v1/performance/reviews/rev_minhanh_2026_11")).statusCode).toBe(404);
  });

  it("Mai Phương thấy tiến độ chu kỳ theo số lượng nhưng không đọc nội dung; Ngọc Linh có quyền đọc riêng", async () => {
    const mp = await t.login("maiphuong@taki.demo");
    const p = await mp.get("/api/v1/performance/cycles/rc_2026_11/progress");
    expect(p.statusCode).toBe(200);
    const d = p.json().data;
    expect(d.total).toBeGreaterThanOrEqual(10);
    expect(d.by_stage.find((s: any) => s.stage === "discussion").count).toBeGreaterThanOrEqual(1);
    expect(d.content_access).toBe(false);
    expect(p.body).not.toContain("Minh Anh");
    expect(p.body).not.toContain("mem_minhanh");
    expect((await mp.get("/api/v1/performance/reviews/rev_minhanh_2026_11")).statusCode).toBe(404);
    expect((await mp.get("/api/v1/performance/reviews?tab=team")).json().data.team).toEqual([]);
    const nl = await t.login("ngoclinh@taki.demo");
    const rv = (await nl.get("/api/v1/performance/reviews/rev_minhanh_2026_11")).json().data;
    expect(rv.viewer_role).toBe("hr_reader");
    expect(rv.manager_assessment.score_pct).toBe(88);
    expect(rv.actions.save_manager.allowed).toBe(false);
    expect((await (await t.login("thuha@taki.demo")).get("/api/v1/performance/cycles/rc_2026_11/progress")).statusCode).toBe(403);
  });

  it("quản lý chỉ thấy đánh giá của người mình quản lý trực tiếp", async () => {
    const nam = await t.login("nam@taki.demo");
    const team = (await nam.get("/api/v1/performance/reviews?tab=team&cycle_id=rc_2026_11")).json().data.team.map((x: any) => x.id);
    expect(team).toContain("rev_minhanh_2026_11");
    expect(team).not.toContain("rev_quynh_2026_11");
    expect((await nam.get("/api/v1/performance/reviews/rev_quynh_2026_11")).statusCode).toBe(404);
    const minhanh = await t.login("minhanh@taki.demo");
    expect((await minhanh.get("/api/v1/performance/reviews?tab=team")).json().data.team.map((x: any) => x.id)).toContain("rev_quynh_2026_11");
    const mine = (await minhanh.get("/api/v1/performance/reviews?tab=mine")).json().data.mine;
    expect(mine).toMatchObject({ id: "rev_minhanh_2026_11", stage: "discussion" });
    expect(mine.self_assessment.score_pct).toBe(86);
    expect(mine.manager_assessment.score_pct).toBe(88);
    expect(mine.kpi_result.total).toBeCloseTo(0.86, 6);
  });

  it("nhân viên không sửa phần của quản lý và ngược lại; quy trình tự đánh giá → quản lý → trao đổi → xác nhận → chốt", async () => {
    const minhanh = await t.login("minhanh@taki.demo");
    const nam = await t.login("nam@taki.demo");
    const thuha = await t.login("thuha@taki.demo");
    const mv = (await minhanh.get("/api/v1/performance/reviews/rev_minhanh_2026_11")).json().data;
    expect((await minhanh.patch("/api/v1/performance/reviews/rev_minhanh_2026_11/manager", { score_pct: 100, expected_version: mv.version }, idem())).statusCode).toBe(403);
    let v = (await thuha.get("/api/v1/performance/reviews/rev_thuha_2026_11")).json().data;
    expect((await nam.patch("/api/v1/performance/reviews/rev_thuha_2026_11/self", { score_pct: 100, expected_version: v.version }, idem())).statusCode).toBe(403);
    // Nháp tự đánh giá chưa gửi: quản lý không xem được nội dung
    const draftForNam = (await nam.get("/api/v1/performance/reviews/rev_thuha_2026_11")).json().data;
    expect(draftForNam.self_assessment.hidden).toBe(true);
    expect((await nam.post("/api/v1/performance/reviews/rev_thuha_2026_11/submit-manager", { expected_version: v.version }, idem())).statusCode).toBe(409);

    let r = await thuha.patch("/api/v1/performance/reviews/rev_thuha_2026_11/self", { score_pct: 82, summary: "Hoàn thành 6/8 bộ nội dung, chờ số liệu lịch đăng.", improvements: ["Lên lịch sớm hơn 1 tuần"], expected_version: v.version }, idem());
    expect(r.statusCode).toBe(200);
    r = await thuha.post("/api/v1/performance/reviews/rev_thuha_2026_11/submit-self", { expected_version: r.json().data.version }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data.stage).toBe("manager_review");
    expect((await thuha.patch("/api/v1/performance/reviews/rev_thuha_2026_11/self", { summary: "Sửa sau khi gửi", expected_version: r.json().data.version }, idem())).statusCode).toBe(409);
    v = (await nam.get("/api/v1/performance/reviews/rev_thuha_2026_11")).json().data;
    expect(v.self_assessment.score_pct).toBe(82);
    r = await nam.patch("/api/v1/performance/reviews/rev_thuha_2026_11/manager", { score_pct: 84, summary: "Đúng kỳ vọng, cần chủ động hơn về số liệu.", strengths: ["Biên tập nhanh"], development_plan: [{ text: "Thiết lập bảng theo dõi lịch đăng", due_date: "2026-12-10" }], expected_version: v.version }, idem());
    expect(r.statusCode).toBe(200);
    expect((await thuha.get("/api/v1/performance/reviews/rev_thuha_2026_11")).json().data.manager_assessment.hidden).toBe(true);
    r = await nam.post("/api/v1/performance/reviews/rev_thuha_2026_11/submit-manager", { expected_version: r.json().data.version }, idem());
    expect(r.json().data.stage).toBe("discussion");
    r = await nam.post("/api/v1/performance/reviews/rev_thuha_2026_11/discussion", { notes: "Thống nhất kế hoạch tháng 12.", expected_version: r.json().data.version }, idem());
    expect(r.json().data.stage).toBe("confirmation");
    r = await thuha.post("/api/v1/performance/reviews/rev_thuha_2026_11/confirm", { expected_version: r.json().data.version }, idem());
    expect(r.json().data).toMatchObject({ stage: "confirmation", closed: false });
    expect((await thuha.post("/api/v1/performance/reviews/rev_thuha_2026_11/confirm", { expected_version: r.json().data.version }, idem())).statusCode).toBe(409);
    r = await nam.post("/api/v1/performance/reviews/rev_thuha_2026_11/confirm", { expected_version: r.json().data.version }, idem());
    expect(r.json().data).toMatchObject({ stage: "closed", closed: true });
    const closed = (await thuha.get("/api/v1/performance/reviews/rev_thuha_2026_11")).json().data;
    expect(closed.versions).toHaveLength(1);
    expect(closed.versions[0].manager_score).toBe(84);
    expect(closed.steps.every((s: any) => s.state === "done")).toBe(true);
  });

  it("yêu cầu xem xét mở phiên bản mới và giữ nguyên bản đã chốt", async () => {
    const minhanh = await t.login("minhanh@taki.demo");
    const nam = await t.login("nam@taki.demo");
    let v = (await minhanh.get("/api/v1/performance/reviews/rev_minhanh_2026_10")).json().data;
    expect(v.stage).toBe("closed");
    expect(v.versions.map((x: any) => x.version_no)).toEqual([1]);
    expect((await nam.post("/api/v1/performance/reviews/rev_minhanh_2026_10/appeal", { reason: "Quản lý tự yêu cầu xem xét", expected_version: v.version }, idem())).statusCode).toBe(403);
    expect((await minhanh.post("/api/v1/performance/reviews/rev_minhanh_2026_10/appeal", { reason: "ngắn", expected_version: v.version }, idem())).statusCode).toBe(422);
    let r = await minhanh.post("/api/v1/performance/reviews/rev_minhanh_2026_10/appeal", { reason: "Đề nghị tính thêm mốc đề cương số 9 đã nộp ngày 31/10.", expected_version: v.version }, idem());
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ stage: "appeal", version_no: 2 });
    v = (await nam.get("/api/v1/performance/reviews/rev_minhanh_2026_10")).json().data;
    expect(v.versions).toHaveLength(1);
    expect(v.versions[0].manager_score).toBe(80);
    expect(v.appeal.reason).toContain("mốc đề cương số 9");
    expect((await minhanh.post("/api/v1/performance/reviews/rev_minhanh_2026_10/resolve-appeal", { resolution: "Tự xử lý", expected_version: v.version }, idem())).statusCode).toBe(403);
    r = await nam.patch("/api/v1/performance/reviews/rev_minhanh_2026_10/manager", { score_pct: 84, summary: "Bổ sung mốc 9 sau đối chiếu.", expected_version: v.version }, idem());
    expect(r.statusCode).toBe(200);
    r = await nam.post("/api/v1/performance/reviews/rev_minhanh_2026_10/resolve-appeal", { resolution: "Đã đối chiếu, bổ sung mốc 9, điều chỉnh từ 80% lên 84%.", expected_version: r.json().data.version }, idem());
    expect(r.json().data).toMatchObject({ stage: "closed", version_no: 2 });
    const after = (await minhanh.get("/api/v1/performance/reviews/rev_minhanh_2026_10")).json().data;
    expect(after.versions.map((x: any) => [x.version_no, x.manager_score])).toEqual([[1, 80], [2, 84]]);
    expect(after.manager_assessment.score_pct).toBe(84);
    expect(after.appeal.resolution).toContain("84%");
  });
});
