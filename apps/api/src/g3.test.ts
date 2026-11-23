/**
 * Test nhóm G3: ca, xếp ca/đổi ca, ngoại lệ + sửa công, phép (ledger), OT/công tác, bảng công, khoá kỳ + điều chỉnh hồi tố.
 * Mã ca nghiệm thu T0xx ghi trong tên test. Hai app độc lập: `t` (luồng nghiệp vụ chung) và `t2` (luồng khoá kỳ 11).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeOutbox } from "@taki/runtime";
import { createTestApp, idem, type Agent, type TestApp } from "./testkit";

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t?.close();
});

const json = (r: { json: () => any }) => r.json();

/** Giả lập G2: ghi log gốc (append-only) + outbox AttendanceEventAccepted trong cùng transaction. */
async function deliverEvent(app: TestApp, e: { id: string; employment_id: string; business_date: string; occurred_at: string; direction: "in" | "out"; received_at?: string }) {
  await app.db.tenantTx("tn_taki", async (q) => {
    await q.query(
      `INSERT INTO attendance_events (id, tenant_id, legal_entity_id, source, source_key, connector_id, device_id, device_event_id, employment_id, device_user_code, occurred_at, received_at, direction, timezone, geofence_result, source_hash, status, batch_id)
       VALUES ($1,'tn_taki','le_taki','device',$2,'con_dev_hn','dev_hn_01',$3,$4,'X',$5,$6,$7,'Asia/Ho_Chi_Minh','not_collected',$8,'accepted','replay_test')`,
      [e.id, `con_dev_hn:${e.id}`, e.id, e.employment_id, e.occurred_at, e.received_at ?? app.clock.nowIso(), e.direction, `src:${e.id}`]
    );
    await writeOutbox(q, { tenant_id: "tn_taki", legal_entity_id: "le_taki", aggregate_type: "attendance_event", aggregate_id: e.id, type: "AttendanceEventAccepted", payload: { employment_id: e.employment_id, business_date: e.business_date, event_id: e.id }, correlation_id: "trc_test", at: app.clock.nowIso() });
  });
  await app.drain();
}

async function sql<T = any>(app: TestApp, text: string, params: unknown[] = []): Promise<T[]> {
  return app.db.tenantTx("tn_taki", async (q) => (await q.query(text, params)).rows as T[]);
}

// ======================================================================= S13
describe("S13 Thư viện ca và mô phỏng", () => {
  it("T029 ca 08:30-17:30 nghỉ trưa 12-13 không trả = 480 phút, chấm sớm/muộn không tự sinh OT", async () => {
    const a = await t.login("lan@example.com");
    const r = await a.post("/api/v1/shift-simulations", { shift_template_id: "st_hc_1", business_date: "2026-11-10", events: [{ time: "08:28", direction: "in" }, { time: "17:31", direction: "out" }] }, idem());
    expect(r.statusCode).toBe(200);
    const d = json(r).data;
    expect(d.shift.expected_minutes).toBe(480);
    expect(d.totals.regular).toBe(480);
    expect(d.totals.scheduled).toBe(480);
    expect(d.totals.ot_actual).toBe(0);
    expect(d.totals.ot_payable).toBe(0);
    expect(d.totals.outside_schedule).toBeGreaterThan(0);
    expect(d.notes.join(" ")).toContain("không phát sinh làm thêm");
  });

  it("T028 ca đêm 22:00-06:00: ngày nghiệp vụ là ngày bắt đầu, phút tách theo ngày địa phương và khung đêm", async () => {
    const a = await t.login("lan@example.com");
    const r = await a.post("/api/v1/shift-simulations", { shift_template_id: "st_dem_1", business_date: "2026-11-23", events: [{ time: "21:55", direction: "in" }, { time: "06:04", day: 1, direction: "out" }] }, idem());
    const d = json(r).data;
    expect(d.business_date).toBe("2026-11-23");
    expect(d.shift.cross_midnight).toBe(true);
    expect(d.totals.regular).toBe(480);
    expect(d.segments).toEqual([
      { local_date: "2026-11-23", minutes: 120, night_minutes: 120 },
      { local_date: "2026-11-24", minutes: 360, night_minutes: 360 }
    ]);
  });

  it("T030 hai lần vào thiếu giờ ra: ngoại lệ, không tự đặt giờ ra theo giờ kết thúc ca", async () => {
    const a = await t.login("lan@example.com");
    const d = json(await a.post("/api/v1/shift-simulations", { shift_template_id: "st_hc_1", business_date: "2026-11-10", events: [{ time: "08:25", direction: "in" }, { time: "08:27", direction: "in" }] }, idem())).data;
    const cats = d.exceptions.map((x: { category: string }) => x.category);
    expect(cats).toContain("DOUBLE_IN");
    expect(cats).toContain("MISSING_OUT");
    expect(d.intervals).toHaveLength(0);
    expect(d.totals.regular).toBe(0);
    expect(d.totals.unresolved).toBe(480);
  });

  it("T031 ca gãy: ghép đúng hai khoảng làm, không first-in/last-out xuyên nghỉ", async () => {
    const a = await t.login("lan@example.com");
    const d = json(await a.post("/api/v1/shift-simulations", { shift_template_id: "st_gay_1", business_date: "2026-11-10", events: [{ time: "07:58", direction: "in" }, { time: "12:02", direction: "out" }, { time: "16:57", direction: "in" }, { time: "21:03", direction: "out" }] }, idem())).data;
    expect(d.intervals).toHaveLength(2);
    expect(d.intervals[0].end_local.time).toBe("12:02");
    expect(d.intervals[1].start_local.time).toBe("16:57");
    expect(d.totals.regular).toBe(480);
    expect(d.totals.outside_schedule).toBeLessThan(20);
  });

  it("T045 nghỉ phép và công thực tế cùng phút: tạo ngoại lệ xung đột, phút chỉ tính một lần", async () => {
    const a = await t.login("lan@example.com");
    const d = json(await a.post("/api/v1/shift-simulations", { shift_template_id: "st_hc_1", business_date: "2026-11-10", events: [{ time: "08:28", direction: "in" }, { time: "17:31", direction: "out" }], leave: [{ from: { time: "13:00" }, to: { time: "17:30" }, paid: true }] }, idem())).data;
    expect(d.exceptions.map((x: { category: string }) => x.category)).toContain("LEAVE_WORK_CONFLICT");
    expect(d.totals.regular).toBe(480);
    expect(d.totals.paid_leave).toBe(0);
    expect(d.totals.regular + d.totals.paid_leave).toBeLessThanOrEqual(d.totals.scheduled);
  });

  it("sửa mẫu ca tạo phiên bản mới có hiệu lực tương lai; không hồi tố; người không có quyền bị chặn", async () => {
    const lan = await t.login("lan@example.com");
    const list = json(await lan.get("/api/v1/shift-templates")).data;
    const hc = list.templates.find((x: { code: string }) => x.code === "HC");
    expect(hc.paid_minutes).toBe(480);
    expect(hc.timeline.map((x: { kind: string }) => x.kind)).toEqual(["work", "break_unpaid", "work"]);
    const base = { name: "Hành chính 08:00-17:00", blocks: [{ start: "08:00", end: "17:00" }], breaks: [{ start: "12:00", end: "13:00", paid: false }], window_before_min: 120, window_after_min: 300, max_interval_min: 960, grace_min: 5, required_skills: [], reason: "Điều chỉnh giờ làm từ năm 2027 theo nội quy mới" };
    const past = await lan.post("/api/v1/shift-templates/st_hc_1/revisions", { ...base, expected_version: hc.version, valid_from: "2026-12-01" }, idem());
    expect(past.statusCode).toBe(422);
    const nam = await t.login("nam@example.com");
    expect((await nam.post("/api/v1/shift-templates/st_hc_1/revisions", { ...base, expected_version: hc.version, valid_from: "2027-01-01" }, idem())).statusCode).toBe(403);
    const r = await lan.post("/api/v1/shift-templates/st_hc_1/revisions", { ...base, expected_version: hc.version, valid_from: "2027-01-01" }, idem());
    expect(r.statusCode).toBe(201);
    expect(json(r).data.revision).toBe(2);
    expect(json(r).data.impact.past_results_changed).toBe(0);
    // ngày trước hiệu lực vẫn dùng phiên bản 1; kết quả cũ không đổi
    const sim = json(await lan.post("/api/v1/shift-simulations", { shift_template_id: "st_hc_1", business_date: "2026-12-10", events: [] }, idem())).data;
    expect(sim.template.revision).toBe(1);
    const sim2 = json(await lan.post("/api/v1/shift-simulations", { shift_template_id: "st_hc_1", business_date: "2027-01-05", events: [] }, idem())).data;
    expect(sim2.template.revision).toBe(2);
    const stale = await lan.post("/api/v1/shift-templates/st_hc_1/revisions", { ...base, expected_version: hc.version, valid_from: "2027-02-01" }, idem());
    expect(stale.statusCode).toBe(409);
  });
});

// ======================================================================= S14
describe("S14 Xếp ca và đổi ca", () => {
  it("T037 bản nháp có ca trùng và thiếu người: mô phỏng báo chặn, công bố bị chặn", async () => {
    const lan = await t.login("lan@example.com");
    const r = json(await lan.get("/api/v1/rosters?unit_id=u_ops")).data;
    expect(r.selected_version.id).toBe("rv_u_ops_202612_2");
    expect(r.week_start).toBe("2026-12-07");
    const codes = r.simulation.blockers.map((b: { code: string }) => b.code);
    expect(codes).toContain("OVERLAP");
    expect(codes).toContain("COVERAGE_GAP");
    const overlap = r.simulation.blockers.find((b: { code: string }) => b.code === "OVERLAP");
    expect(overlap.employment_id).toBe("emp_nv105");
    expect(overlap.business_date).toBe("2026-12-08");
    expect(r.can.publish).toBe(false);
    const pub = await lan.post("/api/v1/rosters/rv_u_ops_202612_2/publish", { expected_version: r.selected_version.version }, idem());
    expect(pub.statusCode).toBe(422);
    expect(json(pub).code).toBe("BLOCKERS_OPEN");
    const sim = json(await lan.post("/api/v1/roster-simulations", { roster_version_id: "rv_u_ops_202612_2", propose: true }, idem())).data;
    expect(sim.suggestions.some((s: { action: string; employment_id: string }) => s.action === "remove" && s.employment_id === "emp_nv105")).toBe(true);
    expect(sim.suggestions.some((s: { action: string; business_date: string }) => s.action === "assign" && s.business_date === "2026-12-09")).toBe(true);
    expect(sim.criteria).toContain("Không dùng thuộc tính nhạy cảm");
  });

  it("T038 lịch nháp chưa công bố không ảnh hưởng lịch hiệu lực (mobile/payroll)", async () => {
    const lan = await t.login("lan@example.com");
    const e105 = json(await lan.get("/api/v1/rosters/effective?employment_id=emp_nv105&from=2026-12-08&to=2026-12-08")).data;
    expect(e105.shifts).toHaveLength(1);
    expect(e105.shifts[0].code).toBe("SANG");
    expect(e105.shifts[0].roster_version_id).toBe("rv_u_ops_202612_1");
    expect(e105.unpublished_drafts).toContain("rv_u_ops_202612_2");
    const e112 = json(await lan.get("/api/v1/rosters/effective?employment_id=emp_nv112&from=2026-12-08&to=2026-12-08")).data;
    expect(e112.shifts[0].code).toBe("CHIEU");
  });

  it("T039 đổi ca làm thiếu người: ca có chính sách chặn → từ chối; ca chính sách chuyển duyệt → HR duyệt, người gửi không tự duyệt", async () => {
    const lan = await t.login("lan@example.com");
    const blocked = await lan.post("/api/v1/shift-swaps", { from_assignment_id: "sa_NV110_2026-12-10", to_employment_id: "emp_nv101", to_assignment_id: "sa_NV101_2026-12-10", reason: "Đổi ca do việc gia đình", recipient_consent: true, acknowledge_warnings: true }, idem());
    expect(blocked.statusCode).toBe(422);
    expect(json(blocked).code).toBe("BLOCKERS_OPEN");
    expect(json(blocked).detail).toContain("CHIEU");
    const esc = await lan.post("/api/v1/shift-swaps", { from_assignment_id: "sa_NV105_2026-12-11", to_employment_id: "emp_nv119", to_assignment_id: "sa_NV119_2026-12-11", reason: "Đổi ca để học buổi sáng", recipient_consent: true, acknowledge_warnings: true }, idem());
    expect(esc.statusCode).toBe(201);
    const d = json(esc).data;
    expect(d.status).toBe("pending_approval");
    expect(d.coverage_gap).toBe(true);
    expect(d.escalated_to).toBe("hr_ops");
    expect(d.checks.coverage[0].shift_code).toBe("SANG");
    const self = await lan.post(`/api/v1/shift-swaps/${d.id}/decide`, { decision: "approved", expected_subject_hash: "x" }, idem());
    expect(self.statusCode).toBe(403);
    expect(json(self).code).toBe("SEGREGATION_VIOLATION");
  });

  it("đổi ca chờ duyệt được HR duyệt theo hash: lịch công bố có phiên bản/hash mới, bản nháp phản ánh", async () => {
    const lan = await t.login("lan@example.com");
    const before = json(await lan.get("/api/v1/rosters?unit_id=u_ops&week_start=2026-12-07&version_id=rv_u_ops_202612_1")).data;
    const swap = before.swaps.find((s: { id: string }) => s.id === "swp_nv106_nv111_1210");
    expect(swap.approval.can_decide).toBe(true);
    const r = await lan.post("/api/v1/shift-swaps/swp_nv106_nv111_1210/decide", { decision: "approved", expected_subject_hash: swap.approval.subject_hash }, idem());
    expect(r.statusCode).toBe(200);
    expect(json(r).data.result.status).toBe("applied");
    const e106 = json(await lan.get("/api/v1/rosters/effective?employment_id=emp_nv106&from=2026-12-10&to=2026-12-10")).data;
    expect(e106.shifts[0].code).toBe("CHIEU");
    const e111 = json(await lan.get("/api/v1/rosters/effective?employment_id=emp_nv111&from=2026-12-10&to=2026-12-10")).data;
    expect(e111.shifts[0].code).toBe("SANG");
    const after = json(await lan.get("/api/v1/rosters?unit_id=u_ops&week_start=2026-12-07&version_id=rv_u_ops_202612_1")).data;
    expect(after.selected_version.published_hash).not.toBe(before.selected_version.published_hash);
  });

  it("sửa bản nháp (validate trước khi lưu) rồi công bố: tạo phiên bản + hash, bản cũ bị thay thế", async () => {
    const lan = await t.login("lan@example.com");
    let v = json(await lan.get("/api/v1/rosters?unit_id=u_ops&version_id=rv_u_ops_202612_2&week_start=2026-12-07")).data.selected_version.version;
    const dry = json(await lan.post("/api/v1/rosters/rv_u_ops_202612_2/assignments", { employment_id: "emp_nv105", business_date: "2026-12-08", shift_template_id: null, replace_assignment_id: "sa_v2_NV105_2026-12-08_chieu", expected_version: v, dry_run: true }, idem())).data;
    expect(dry.dry_run).toBe(true);
    for (const body of [
      { employment_id: "emp_nv105", business_date: "2026-12-08", shift_template_id: null, replace_assignment_id: "sa_v2_NV105_2026-12-08_chieu" },
      { employment_id: "emp_nv112", business_date: "2026-12-08", shift_template_id: "st_chieu_1" },
      { employment_id: "emp_nv113", business_date: "2026-12-09", shift_template_id: "st_chieu_1" }
    ]) {
      const r = await lan.post("/api/v1/rosters/rv_u_ops_202612_2/assignments", { ...body, expected_version: v }, idem());
      expect(r.statusCode).toBe(200);
      v = json(r).data.version;
    }
    const past = await lan.post("/api/v1/rosters/rv_u_ops_202612_2/assignments", { employment_id: "emp_nv113", business_date: "2026-12-01", shift_template_id: null, expected_version: v }, idem());
    expect(past.statusCode).toBe(422);
    const pub = await lan.post("/api/v1/rosters/rv_u_ops_202612_2/publish", { expected_version: v, note: "Công bố lịch tháng 12 sau khi xử lý trùng ca" }, idem());
    expect(pub.statusCode).toBe(200);
    expect(json(pub).data.published_hash).toMatch(/^roster:/);
    expect(json(pub).data.superseded).toContain("rv_u_ops_202612_1");
    const e112 = json(await lan.get("/api/v1/rosters/effective?employment_id=emp_nv112&from=2026-12-08&to=2026-12-08")).data;
    expect(e112.shifts[0].roster_version_id).toBe("rv_u_ops_202612_2");
    // đổi ca đã duyệt ở test trước vẫn giữ trong bản mới (bản nháp đã phản ánh)
    const e106 = json(await lan.get("/api/v1/rosters/effective?employment_id=emp_nv106&from=2026-12-10&to=2026-12-10")).data;
    expect(e106.shifts[0].code).toBe("CHIEU");
  });

  it("quản lý chỉ xem/xếp đơn vị của mình", async () => {
    const nam = await t.login("nam@example.com");
    const r = json(await nam.get("/api/v1/rosters")).data;
    expect(r.units.map((u: { id: string }) => u.id)).toEqual(["u_sales_hn"]);
    expect((await nam.get("/api/v1/rosters?unit_id=u_ops")).statusCode).toBe(404);
  });
});

// ======================================================================= S16
describe("S16 Ngoại lệ và giải trình", () => {
  it("danh sách 8 ngoại lệ tháng 11 theo nhóm; quản lý chỉ thấy nhóm mình; nhân viên chỉ thấy của mình", async () => {
    const lan = await t.login("lan@example.com");
    const d = json(await lan.get("/api/v1/attendance-exceptions?period=2026-11")).data;
    expect(d.counts.total).toBe(8);
    expect(d.counts.missing).toBe(5);
    expect(d.counts.wrong_shift).toBe(2);
    expect(d.counts.duplicate).toBe(1);
    expect(d.counts.late_data).toBe(0);
    expect(d.counts.pending_corrections).toBe(5);
    const nam = await t.login("nam@example.com");
    const n = json(await nam.get("/api/v1/attendance-exceptions?period=2026-11")).data;
    expect(n.items.map((x: { employee_code: string }) => x.employee_code).sort()).toEqual(["NV010", "NV015"]);
    expect(n.items.every((x: { correction: { can_decide: boolean } }) => x.correction.can_decide)).toBe(true);
    const linh = await t.login("linh@example.com");
    expect(json(await linh.get("/api/v1/attendance-exceptions?period=2026-11")).data.items).toHaveLength(0);
    expect((await linh.get("/api/v1/attendance-exceptions/tex_nv010_20261124_1")).statusCode).toBe(404);
  });

  it("chi tiết có log gốc, lịch, đề xuất trước/sau và ghi chú không phạt tiền", async () => {
    const nam = await t.login("nam@example.com");
    const d = json(await nam.get("/api/v1/attendance-exceptions/tex_nv010_20261124_1")).data;
    expect(d.exception.category).toBe("MISSING_OUT");
    expect(d.shift.code).toBe("HC");
    expect(d.events.length).toBeGreaterThan(0);
    expect(d.events.every((e: { source: string }) => e.source !== "correction")).toBe(true);
    expect(d.corrections[0].proposed_end_local).toBe("17:35");
    expect(d.after.regular_minutes).toBe(480);
    expect(d.delta_minutes).toBe(480 - d.before.regular_minutes);
    expect(d.policy_note).toContain("không phạt tiền");
    expect(d.approval.can_decide).toBe(true);
  });

  it("phạm vi quản lý: nam không duyệt sửa công nhóm khác; nhân viên không có quyền duyệt", async () => {
    const nam = await t.login("nam@example.com");
    expect((await nam.post("/api/v1/time-corrections/tc_nv058_20261125/approve", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(404);
    const my = await t.login("my@example.com");
    expect((await my.post("/api/v1/time-corrections/tc_nv010_20261124/approve", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(404);
    const linh = await t.login("linh@example.com");
    expect((await linh.post("/api/v1/time-corrections/tc_nv010_20261124/approve", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(403);
  });

  it("T032 log về muộn trước chốt: tính lại phiên bản chỉ cho ngày đó, ngoại lệ tự đóng, đề nghị sửa công chờ mất hiệu lực", async () => {
    const [p0] = await sql(t, "SELECT timesheet_version FROM time_periods WHERE id = 'tp_2026_11'");
    const rowsBefore = await sql(t, "SELECT count(*)::int AS n FROM timesheet_days WHERE time_period_id = 'tp_2026_11'");
    await deliverEvent(t, { id: "ae_test_nv070_late_out", employment_id: "emp_nv070", business_date: "2026-11-26", occurred_at: "2026-11-26T10:31:00.000Z", direction: "out" });
    const [p1] = await sql(t, "SELECT timesheet_version FROM time_periods WHERE id = 'tp_2026_11'");
    expect(Number(p1.timesheet_version)).toBe(Number(p0.timesheet_version) + 1);
    const rowsAfter = await sql(t, "SELECT count(*)::int AS n FROM timesheet_days WHERE time_period_id = 'tp_2026_11'");
    expect(rowsAfter[0].n - rowsBefore[0].n).toBe(1);
    const [cur] = await sql(t, "SELECT * FROM timesheet_days_current WHERE employment_id = 'emp_nv070' AND business_date = '2026-11-26'");
    expect(Number(cur.timesheet_version)).toBe(Number(p1.timesheet_version));
    expect(cur.status_code).toBe("X");
    expect(Number(cur.unresolved_minutes)).toBe(0);
    const [x] = await sql(t, "SELECT status, resolution_kind FROM time_exceptions WHERE id = 'tex_nv070_20261126_1'");
    expect(x.status).toBe("resolved");
    expect(x.resolution_kind).toBe("auto_recalc");
    const [apr] = await sql(t, "SELECT state FROM approval_requests WHERE id = 'apr_tc_nv070_20261126'");
    expect(apr.state).toBe("invalidated");
    const lan = await t.login("lan@example.com");
    expect((await lan.post("/api/v1/time-corrections/tc_nv070_20261126/approve", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(409);
    // log gốc giữ nguyên, không có log sửa công
    const ev = await sql(t, "SELECT source FROM attendance_events WHERE employment_id = 'emp_nv070' AND occurred_at >= '2026-11-26T00:00:00Z' AND occurred_at < '2026-11-27T00:00:00Z'");
    expect(ev.every((e: { source: string }) => e.source !== "correction")).toBe(true);
  });

  it("log mới tạo ngoại lệ; đề nghị sửa công có bằng chứng → duyệt theo hash tạo log nguồn correction, giữ log gốc, đóng ngoại lệ", async () => {
    await deliverEvent(t, { id: "ae_test_nv004_extra_in", employment_id: "emp_nv004", business_date: "2026-11-30", occurred_at: "2026-11-30T11:30:00.000Z", direction: "in" });
    const nam = await t.login("nam@example.com");
    const list = json(await nam.get("/api/v1/attendance-exceptions?period=2026-11")).data.items;
    const x = list.find((i: { employee_code: string; business_date: string }) => i.employee_code === "NV004" && i.business_date === "2026-11-30");
    expect(x.category).toBe("MISSING_OUT");
    const rawBefore = await sql(t, "SELECT id FROM attendance_events WHERE employment_id = 'emp_nv004' AND occurred_at >= '2026-11-30T00:00:00Z' AND occurred_at < '2026-12-01T00:00:00Z'");
    const create = await nam.post("/api/v1/time-corrections", { exception_id: x.id, expected_version: x.version, proposed_end: "19:00", reason: "Ở lại họp khách hàng tới 19:00, quên chấm giờ ra", evidence_note: "Biên bản họp do quản lý xác nhận" }, idem());
    expect(create.statusCode).toBe(201);
    const c = json(create).data;
    expect(c.assignee_role).toBe("hr_ops");
    expect((await nam.post(`/api/v1/time-corrections/${c.id}/approve`, { decision: "approved", expected_subject_hash: c.proposal_hash }, idem())).statusCode).toBe(403);
    const lan = await t.login("lan@example.com");
    expect((await lan.post(`/api/v1/time-corrections/${c.id}/approve`, { decision: "approved", expected_subject_hash: "prop:sai" }, idem())).statusCode).toBe(409);
    const ok = await lan.post(`/api/v1/time-corrections/${c.id}/approve`, { decision: "approved", expected_subject_hash: c.proposal_hash }, idem());
    expect(ok.statusCode).toBe(200);
    expect(json(ok).data.result.status).toBe("applied");
    const rawAfter = await sql(t, "SELECT id, source FROM attendance_events WHERE employment_id = 'emp_nv004' AND occurred_at >= '2026-11-30T00:00:00Z' AND occurred_at < '2026-12-01T00:00:00Z'");
    expect(rawAfter.length).toBe(rawBefore.length + 1);
    expect(rawBefore.every((r) => rawAfter.some((a) => a.id === r.id))).toBe(true);
    expect(rawAfter.filter((r) => r.source === "correction")).toHaveLength(1);
    const [ex] = await sql(t, "SELECT status, resolution_kind FROM time_exceptions WHERE id = $1", [x.id]);
    expect(ex.status).toBe("resolved");
    expect(ex.resolution_kind).toBe("correction");
    expect((await lan.post(`/api/v1/time-corrections/${c.id}/approve`, { decision: "approved", expected_subject_hash: c.proposal_hash }, idem())).statusCode).toBe(409);
  });

  it("từ chối sửa công bắt buộc lý do; ngày có log gốc hợp lệ không nhận đề nghị sửa", async () => {
    const lan = await t.login("lan@example.com");
    const noReason = await lan.post("/api/v1/time-corrections/tc_nv072_20261120/approve", { decision: "rejected" }, idem());
    expect(noReason.statusCode).toBe(422);
    const nam = await t.login("nam@example.com");
    const clean = await nam.post("/api/v1/time-corrections", { employment_id: "emp_nv003", business_date: "2026-11-27", proposed_start: "08:00", proposed_end: "17:30", reason: "Muốn đổi giờ vào cho đẹp số liệu" }, idem());
    expect(clean.statusCode).toBe(422);
  });

  it("idempotency: cùng khoá + cùng nội dung trả lại kết quả, khác nội dung → 409", async () => {
    const lan = await t.login("lan@example.com");
    const h = idem("g3");
    const body = { shift_template_id: "st_hc_1", business_date: "2026-11-10", events: [{ time: "08:30", direction: "in" }] };
    const r1 = await lan.post("/api/v1/shift-simulations", body, h);
    const r2 = await lan.post("/api/v1/shift-simulations", body, h);
    expect(r2.headers["idempotent-replay"]).toBe("true");
    expect(json(r2).data).toEqual(json(r1).data);
    expect((await lan.post("/api/v1/shift-simulations", { ...body, business_date: "2026-11-11" }, h)).statusCode).toBe(409);
  });
});

// ======================================================================= S17
describe("S17 Nghỉ phép và số dư", () => {
  it("T044 số dư NV001 = 4 + 10 − 6 − 2 = 6 ngày từ ledger", async () => {
    const linh = await t.login("linh@example.com");
    const d = json(await linh.get("/api/v1/leave-balances")).data;
    const al = d.balances.find((b: { code: string }) => b.code === "AL");
    expect(al.minutes.available).toBe(2880);
    expect(al.days).toMatchObject({ opening: "4", accrual: "10", taken: "6", reserved: "2", available: "6" });
    expect(al.formula).toBe("4 + 10 − 6 − 2 = 6");
  });

  it("T040 xin nghỉ 240 phút trong ca 480: chỉ trừ phần giao với lịch có trả lương", async () => {
    const linh = await t.login("linh@example.com");
    const half = json(await linh.post("/api/v1/leave-requests/preview", { leave_type_id: "lt_al", date_from: "2026-12-10", date_to: "2026-12-10", start_time: "13:30", end_time: "17:30" }, idem())).data;
    expect(half.minutes).toBe(240);
    expect(half.days.find((x: { date: string }) => x.date === "2026-12-10").scheduled).toBe(480);
    const lunch = json(await linh.post("/api/v1/leave-requests/preview", { leave_type_id: "lt_al", date_from: "2026-12-10", date_to: "2026-12-10", start_time: "12:00", end_time: "17:30" }, idem())).data;
    expect(lunch.minutes).toBe(270);
    const full = json(await linh.post("/api/v1/leave-requests/preview", { leave_type_id: "lt_al", date_from: "2026-12-10", date_to: "2026-12-10", start_time: "07:00", end_time: "19:00" }, idem())).data;
    expect(full.minutes).toBe(480);
    const r = await linh.post("/api/v1/leave-requests", { leave_type_id: "lt_al", date_from: "2026-12-10", date_to: "2026-12-10", start_time: "13:30", end_time: "17:30", expected_minutes: 240, reason_private: "Việc riêng buổi chiều" }, idem());
    expect(r.statusCode).toBe(201);
    expect(json(r).data.minutes).toBe(240);
    expect(json(r).data.reserved_minutes).toBe(240);
    expect(json(r).data.assignee_id).toBe("usr_nam");
  });

  it("T041 khoảng nghỉ qua ngày không có ca không trừ thời lượng; hết phép không tự chuyển không lương", async () => {
    const linh = await t.login("linh@example.com");
    const weekend = json(await linh.post("/api/v1/leave-requests/preview", { leave_type_id: "lt_al", date_from: "2026-12-12", date_to: "2026-12-13" }, idem())).data;
    expect(weekend.minutes).toBe(0);
    expect(weekend.can_submit).toBe(false);
    const rej = await linh.post("/api/v1/leave-requests", { leave_type_id: "lt_al", date_from: "2026-12-12", date_to: "2026-12-13", expected_minutes: 0 }, idem());
    expect(rej.statusCode).toBe(422);
    const span = json(await linh.post("/api/v1/leave-requests/preview", { leave_type_id: "lt_al", date_from: "2026-12-11", date_to: "2026-12-14" }, idem())).data;
    expect(span.minutes).toBe(960);
    const big = await linh.post("/api/v1/leave-requests", { leave_type_id: "lt_al", date_from: "2026-12-23", date_to: "2026-12-31", expected_minutes: 3360 }, idem());
    expect(big.statusCode).toBe(422);
    expect(json(big).safe_context.shortfall_minutes).toBeGreaterThan(0);
    expect(json(big).safe_context.options[0].leave_type_id).toBe("lt_ul");
  });

  it("T042 hai lần duyệt cùng đơn (đồng thời) và người thứ hai: ledger chỉ ghi một lần", async () => {
    const nam = await t.login("nam@example.com");
    const list = json(await nam.get("/api/v1/leave-requests?month=2026-12")).data;
    const p = list.pending.find((x: { id: string }) => x.id === "lr_nv005_1210");
    expect(p.approval.can_decide).toBe(true);
    const body = { decision: "approved", expected_subject_hash: p.approval.subject_hash };
    const [a, b] = await Promise.all([nam.post("/api/v1/leave-requests/lr_nv005_1210/decide", body, idem()), nam.post("/api/v1/leave-requests/lr_nv005_1210/decide", body, idem())]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const lan = await t.login("lan@example.com");
    expect((await lan.post("/api/v1/leave-requests/lr_nv005_1210/decide", body, idem())).statusCode).toBe(409);
    const ledger = await sql(t, "SELECT operation, count(*)::int AS n FROM leave_ledger WHERE source_id = 'lr_nv005_1210' GROUP BY operation ORDER BY operation");
    expect(ledger).toEqual([{ operation: "release_on_approve", n: 1 }, { operation: "reserve", n: 1 }, { operation: "take", n: 1 }]);
  });

  it("phạm vi: nam chỉ duyệt đơn nhóm mình; quản lý không tự duyệt đơn của chính mình", async () => {
    const nam = await t.login("nam@example.com");
    expect((await nam.post("/api/v1/leave-requests/lr_nv044_1214/decide", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(404);
    const own = await nam.post("/api/v1/leave-requests", { leave_type_id: "lt_al", date_from: "2026-12-16", date_to: "2026-12-16", expected_minutes: 480 }, idem());
    expect(own.statusCode).toBe(201);
    expect(json(own).data.assignee_role).toBe("hr_ops");
    const self = await nam.post(`/api/v1/leave-requests/${json(own).data.id}/decide`, { decision: "approved", expected_subject_hash: json(own).data.subject_hash }, idem());
    expect(self.statusCode).toBe(403);
    expect(json(self).code).toBe("SEGREGATION_VIOLATION");
    const lan = await t.login("lan@example.com");
    expect((await lan.post(`/api/v1/leave-requests/${json(own).data.id}/decide`, { decision: "approved", expected_subject_hash: json(own).data.subject_hash }, idem())).statusCode).toBe(200);
  });

  it("T043 huỷ đơn đã giữ chỗ: giải phóng đúng lượng, replay không cộng số dư hai lần", async () => {
    const linh = await t.login("linh@example.com");
    const before = json(await linh.get("/api/v1/leave-balances")).data;
    const req = before.requests.find((r: { minutes: number; status: string; start_at: string }) => r.minutes === 240 && r.status === "submitted");
    const avail0 = before.balances[0].minutes.available;
    const h = idem("cancel");
    const r1 = await linh.post(`/api/v1/leave-requests/${req.id}/cancel`, { reason: "Không cần nghỉ nữa", expected_version: req.version }, h);
    expect(r1.statusCode).toBe(200);
    expect(json(r1).data.released_minutes).toBe(240);
    const r2 = await linh.post(`/api/v1/leave-requests/${req.id}/cancel`, { reason: "Không cần nghỉ nữa", expected_version: req.version }, h);
    expect(r2.headers["idempotent-replay"]).toBe("true");
    const r3 = await linh.post(`/api/v1/leave-requests/${req.id}/cancel`, { reason: "Không cần nghỉ nữa", expected_version: req.version + 1 }, idem());
    expect(r3.statusCode).toBe(409);
    const after = json(await linh.get("/api/v1/leave-balances")).data;
    expect(after.balances[0].minutes.available).toBe(avail0 + 240);
    const rel = await sql(t, "SELECT count(*)::int AS n FROM leave_ledger WHERE source_id = $1 AND kind = 'release'", [req.id]);
    expect(rel[0].n).toBe(1);
  });

  it("lịch nghỉ đội không lộ loại nghỉ ốm cho người không có quyền xem", async () => {
    const trang = await t.login("trang@example.com");
    const r = await trang.get("/api/v1/leave-requests?month=2026-11");
    const sick = json(r).data.items.filter((x: { employee_code: string }) => x.employee_code === "NV080");
    expect(sick.length).toBe(2);
    expect(sick.every((x: { type_code: string | null; label: string }) => x.type_code === null && x.label.includes("lý do riêng"))).toBe(true);
    expect(json(r).meta.redacted_fields).toContain("leave_type");
    const lan = await t.login("lan@example.com");
    const full = json(await lan.get("/api/v1/leave-requests?month=2026-11")).data.items.filter((x: { employee_code: string }) => x.employee_code === "NV080");
    expect(full[0].type_code).toBe("SICK");
  });
});

// ======================================================================= S18
describe("S18 Làm thêm giờ và công tác", () => {
  it("T046 OT đề nghị 120, duyệt 120, thực tế 90: ba giá trị riêng, được trả theo đối soát", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.post("/api/v1/overtime-reconciliations", { overtime_request_id: "ot_nv101_1118" }, idem());
    expect(r.statusCode).toBe(200);
    const x = json(r).data.results[0];
    expect(x).toMatchObject({ requested_minutes: 120, approved_minutes: 120, actual_minutes: 90, payable_minutes: 90, status: "reconciled" });
    const list = json(await lan.get("/api/v1/overtime-requests?month=2026-11")).data;
    const row = list.items.find((i: { id: string }) => i.id === "ot_nv101_1118");
    expect([row.requested_minutes, row.approved_minutes, row.actual_minutes, row.payable_minutes]).toEqual([120, 120, 90, 90]);
  });

  it("T047 OT vượt giới hạn hồ sơ: escalate cho HR, không cắt giờ thực tế", async () => {
    const lan = await t.login("lan@example.com");
    const r = json(await lan.post("/api/v1/overtime-reconciliations", { period: "2026-11", employment_id: "emp_nv098" }, idem())).data;
    const total = r.results.reduce((s: number, x: { actual_minutes: number }) => s + x.actual_minutes, 0);
    expect(total).toBe(2940);
    const last = r.results[r.results.length - 1];
    expect(last.status).toBe("escalated");
    expect(last.limit_exceeded).toBe(true);
    expect(last.actual_minutes).toBe(540);
    expect(last.payable_minutes).toBe(540);
    expect(last.escalation_reason).toContain("giữ nguyên giờ đã làm");
    expect(r.results.filter((x: { status: string }) => x.status === "escalated")).toHaveLength(1);
  });

  it("duyệt OT không biến thành phút được trả; người gửi không tự duyệt", async () => {
    const nam = await t.login("nam@example.com");
    const c = await nam.post("/api/v1/overtime-requests", { employment_id: "emp_nv004", business_date: "2026-12-05", start: "08:00", end: "12:00", reason: "Trực sự kiện khách hàng thứ Bảy", consent: "given" }, idem());
    expect(c.statusCode).toBe(201);
    const id = json(c).data.id;
    const lan = await t.login("lan@example.com");
    const list = json(await lan.get("/api/v1/overtime-requests?month=2026-12")).data;
    const row = list.items.find((i: { id: string }) => i.id === id);
    const ok = await lan.post(`/api/v1/overtime-requests/${id}/decide`, { decision: "approved", expected_subject_hash: row.approval.subject_hash }, idem());
    expect(ok.statusCode).toBe(200);
    const after = json(await lan.get("/api/v1/overtime-requests?month=2026-12")).data.items.find((i: { id: string }) => i.id === id);
    expect(after.approved_minutes).toBe(240);
    expect(after.payable_minutes).toBeNull();
    expect(after.actual_minutes).toBeNull();
    const fx = json(await lan.get("/api/v1/overtime-requests?month=2026-12")).data.items.find((i: { id: string }) => i.id === "ot_nv110_1205");
    const self = await lan.post("/api/v1/overtime-requests/ot_nv110_1205/decide", { decision: "approved", expected_subject_hash: fx.approval.subject_hash }, idem());
    expect(self.statusCode).toBe(403);
  });

  it("T048 công tác/làm từ xa được duyệt không trừ phép, dùng loại công tương ứng", async () => {
    const lan = await t.login("lan@example.com");
    const cell = json(await lan.get("/api/v1/timesheets/cell?employment_id=emp_nv005&date=2026-11-11")).data;
    expect(cell.cell.status_code).toBe("CT");
    expect(cell.cell.regular_minutes).toBe(480);
    expect(cell.cell.paid_leave_minutes).toBe(0);
    const ledger = await sql(t, "SELECT count(*)::int AS n FROM leave_ledger WHERE employment_id = 'emp_nv005' AND effective_date BETWEEN '2026-11-10' AND '2026-11-12'");
    expect(ledger[0].n).toBe(0);
    const nam = await t.login("nam@example.com");
    const c = await nam.post("/api/v1/business-trips", { employment_id: "emp_nv003", kind: "remote", date_from: "2026-11-30", date_to: "2026-11-30", purpose: "Làm việc từ xa hỗ trợ khách tỉnh" }, idem());
    expect(c.statusCode).toBe(201);
    const ledger0 = await sql(t, "SELECT count(*)::int AS n FROM leave_ledger WHERE employment_id = 'emp_nv003'");
    const d = await lan.post(`/api/v1/business-trips/${json(c).data.id}/decide`, { decision: "approved", expected_version: 1 }, idem());
    expect(d.statusCode).toBe(200);
    const ledger1 = await sql(t, "SELECT count(*)::int AS n FROM leave_ledger WHERE employment_id = 'emp_nv003'");
    expect(ledger1[0].n).toBe(ledger0[0].n);
    const cell2 = json(await lan.get("/api/v1/timesheets/cell?employment_id=emp_nv003&date=2026-11-30")).data;
    expect(cell2.cell.status_code).toBe("TX");
  });
});

// ======================================================================= S19
describe("S19 Bảng công tháng và truy vết", () => {
  it("lưới người × ngày theo phạm vi; NV001 tháng 10: lịch 10.560, thực tế 10.080, nghỉ hưởng lương 480, OT 0", async () => {
    const lan = await t.login("lan@example.com");
    const r = await lan.get("/api/v1/timesheets?period=2026-10&limit=20");
    expect(r.statusCode).toBe(200);
    const d = json(r).data;
    expect(json(r).page.total).toBe(120);
    expect(d.rows).toHaveLength(20);
    const nv1 = d.rows.find((x: { employee_code: string }) => x.employee_code === "NV001");
    expect(nv1.totals).toMatchObject({ scheduled: 10560, actual: 10080, paid_leave: 480, ot: 0 });
    expect(nv1.days["2026-10-15"].c).toBe("P");
    const linh = await t.login("linh@example.com");
    const own = json(await linh.get("/api/v1/timesheets?period=2026-10")).data;
    expect(own.rows.map((x: { employee_code: string }) => x.employee_code)).toEqual(["NV001"]);
    expect((await linh.get("/api/v1/timesheets/cell?employment_id=emp_nv002&date=2026-10-15")).statusCode).toBe(404);
  });

  it("drawer ô công: log, lịch (revision), đơn nghỉ, công thức phút khớp tính lại", async () => {
    const linh = await t.login("linh@example.com");
    const d = json(await linh.get("/api/v1/timesheets/cell?employment_id=emp_nv001&date=2026-10-15")).data;
    expect(d.cell.paid_leave_minutes).toBe(480);
    expect(d.leaves[0].code).toBe("AL");
    expect(d.shift.code).toBe("HC");
    expect(d.formula.check).toBe(true);
    expect(d.recompute_matches).toBe(true);
    expect(d.rule_version.engine).toBe("people-time@1.0.0");
  });

  it("tính lại kỳ chưa khoá (job 202) tạo phiên bản mới, không có thay đổi giả; kỳ đã khoá bị chặn", async () => {
    const lan = await t.login("lan@example.com");
    const [p0] = await sql(t, "SELECT timesheet_version FROM time_periods WHERE id = 'tp_2026_12'");
    const r = await lan.post("/api/v1/timesheet-calculations", { period_id: "tp_2026_12", reason: "Kiểm tra định kỳ" }, idem());
    expect(r.statusCode).toBe(202);
    await t.drain();
    const job = json(await lan.get(json(r).data.status_url)).data;
    expect(job.state).toBe("done");
    expect(job.result.timesheet_version).toBe(Number(p0.timesheet_version) + 1);
    expect(job.result.changed_days).toBe(0);
    const locked = await lan.post("/api/v1/timesheet-calculations", { period_id: "tp_2026_10" }, idem());
    expect(locked.statusCode).toBe(409);
    expect(json(locked).code).toBe("PERIOD_LOCKED");
    const linh = await t.login("linh@example.com");
    expect((await linh.post("/api/v1/timesheet-calculations", { period_id: "tp_2026_12" }, idem())).statusCode).toBe(403);
  });

  it("nhân viên xác nhận bảng công theo phiên bản; gửi lại hoặc sai phiên bản bị chặn", async () => {
    const linh = await t.login("linh@example.com");
    const d = json(await linh.get("/api/v1/timesheets?period=2026-11")).data;
    const id = d.selected.timesheet_id;
    const v = d.period.timesheet_version;
    expect((await linh.post(`/api/v1/timesheets/${id}/submit`, { action: "confirm", expected_version: v - 1 }, idem())).statusCode).toBe(409);
    expect((await linh.post(`/api/v1/timesheets/${id}/submit`, { action: "confirm", expected_version: v }, idem())).statusCode).toBe(200);
    expect((await linh.post(`/api/v1/timesheets/${id}/submit`, { action: "confirm", expected_version: v }, idem())).statusCode).toBe(409);
    expect((await linh.post(`/api/v1/timesheets/${id.replace("emp_nv001", "emp_nv002")}/submit`, { action: "confirm", expected_version: v }, idem())).statusCode).toBe(404);
  });
});

// ======================================================================= S20 + T033 (app chung)
describe("S20 điều chỉnh hồi tố và cách ly", () => {
  it("T033 log về muộn sau khi khoá kỳ: tạo điều chỉnh đề xuất, không sửa snapshot hay bảng công kỳ gốc", async () => {
    const [snap0] = await sql(t, "SELECT row_hash, days FROM time_snapshot_rows WHERE snapshot_id = 'tss_2026_10_locked' AND employment_id = 'emp_nv001'");
    const [p0] = await sql(t, "SELECT timesheet_version, lock_hash FROM time_periods WHERE id = 'tp_2026_10'");
    const rows0 = await sql(t, "SELECT count(*)::int AS n FROM timesheet_days WHERE time_period_id = 'tp_2026_10'");
    // NV001 nghỉ phép cả ngày 15/10 nhưng máy phát lại log làm buổi sáng (về sau khoá kỳ)
    await deliverEvent(t, { id: "ae_test_nv001_1015_in", employment_id: "emp_nv001", business_date: "2026-10-15", occurred_at: "2026-10-15T01:30:00.000Z", direction: "in" });
    await deliverEvent(t, { id: "ae_test_nv001_1015_out", employment_id: "emp_nv001", business_date: "2026-10-15", occurred_at: "2026-10-15T05:00:00.000Z", direction: "out" });
    const adj = await sql(t, "SELECT * FROM time_adjustments WHERE employment_id = 'emp_nv001' AND business_date = '2026-10-15'");
    expect(adj).toHaveLength(1);
    expect(adj[0].status).toBe("proposed");
    expect(adj[0].source_period_id).toBe("tp_2026_10");
    expect(adj[0].target_period).toBe("2026-12");
    expect(adj[0].delta.regular_minutes).toBe(210);
    expect(adj[0].delta.paid_leave_minutes).toBe(-210);
    const [snap1] = await sql(t, "SELECT row_hash FROM time_snapshot_rows WHERE snapshot_id = 'tss_2026_10_locked' AND employment_id = 'emp_nv001'");
    expect(snap1.row_hash).toBe(snap0.row_hash);
    const [p1] = await sql(t, "SELECT timesheet_version, lock_hash FROM time_periods WHERE id = 'tp_2026_10'");
    expect(p1).toEqual(p0);
    expect((await sql(t, "SELECT count(*)::int AS n FROM timesheet_days WHERE time_period_id = 'tp_2026_10'"))[0].n).toBe(rows0[0].n);
    // phát lại cùng sự kiện (inbox dedupe) không tạo điều chỉnh thứ hai
    await t.db.system.query("UPDATE outbox_events SET published_at = NULL WHERE aggregate_id = 'ae_test_nv001_1015_out'");
    await t.drain();
    expect(await sql(t, "SELECT id FROM time_adjustments WHERE employment_id = 'emp_nv001' AND business_date = '2026-10-15'")).toHaveLength(1);
    // HR duyệt điều chỉnh theo hash
    const lan = await t.login("lan@example.com");
    const per = json(await lan.get("/api/v1/time-periods?period=2026-10")).data.selected;
    const a = per.adjustments.find((x: { id: string }) => x.id === adj[0].id);
    const ok = await lan.post(`/api/v1/time-adjustments/${adj[0].id}/decide`, { decision: "approved", expected_subject_hash: a.approval.subject_hash }, idem());
    expect(ok.statusCode).toBe(200);
  });

  it("mở lại kỳ đã có bảng lương khoá bị chặn (dùng điều chỉnh); sửa công cho kỳ khoá → điều chỉnh hồi tố", async () => {
    const lan = await t.login("lan@example.com");
    const p = json(await lan.get("/api/v1/time-periods?period=2026-10")).data.selected;
    expect(p.can.reopen).toBe(false);
    const r = await lan.post("/api/v1/time-periods/tp_2026_10/reopen", { expected_version: p.period.version, reason: "Thử mở lại kỳ đã trả lương" }, idem());
    expect(r.statusCode).toBe(409);
    expect(json(r).code).toBe("PERIOD_LOCKED");
    const leave = await lan.post("/api/v1/time-adjustments", { employment_id: "emp_nv002", business_date: "2026-11-03", delta: { regular_minutes: 30 }, reason: "Kỳ 11 chưa khoá nên không cần điều chỉnh" }, idem());
    expect(leave.statusCode).toBe(422);
    const manual = await lan.post("/api/v1/time-adjustments", { employment_id: "emp_nv002", business_date: "2026-10-05", delta: { regular_minutes: 30, unresolved_minutes: -30 }, reason: "Bổ sung 30 phút họp ngoài văn phòng đã xác minh" }, idem());
    expect(manual.statusCode).toBe(201);
    expect(json(manual).data.snapshot_unchanged).toBe("tss_2026_10_locked");
  });

  it("cách ly tenant: người tenant Beta không thấy hay thao tác dữ liệu công của tenant chính", async () => {
    const b = await t.login("thanh@example.com");
    const list = json(await b.get("/api/v1/attendance-exceptions")).data;
    expect(list.items ?? []).toHaveLength(0);
    expect((await b.get("/api/v1/attendance-exceptions/tex_nv010_20261124_1")).statusCode).toBe(404);
    expect((await b.post("/api/v1/time-corrections/tc_nv015_20261127/approve", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(404);
    expect((await b.post("/api/v1/leave-requests/lr_nv044_1214/decide", { decision: "approved", expected_subject_hash: "x" }, idem())).statusCode).toBe(404);
    const periods = json(await b.get("/api/v1/time-periods")).data.periods.map((p: { id: string }) => p.id);
    expect(periods).toEqual(["tp_beta_2026_10"]);
    expect((await b.get("/api/v1/timesheets/cell?employment_id=emp_nv001&date=2026-10-15")).statusCode).toBe(404);
  });
});

// ======================================================================= smoke màn hình
describe("Smoke: các API màn G3 tải được theo vai trò (không lỗi 500, không lộ ngoài phạm vi)", () => {
  it("mọi endpoint đọc của 7 màn trả 200/403 đúng vai trò", async () => {
    const urls = ["/api/v1/shift-templates", "/api/v1/rosters", "/api/v1/attendance-exceptions", "/api/v1/time-corrections", "/api/v1/leave-balances", "/api/v1/leave-requests", "/api/v1/overtime-requests", "/api/v1/timesheets", "/api/v1/time-periods", "/api/v1/time-adjustments", "/api/v1/time-period-options", "/api/v1/rosters/effective?from=2026-12-01&to=2026-12-07"];
    const expect403: Record<string, string[]> = {
      "linh@example.com": ["/api/v1/rosters", "/api/v1/time-periods", "/api/v1/time-adjustments"],
      "huy@example.com": ["/api/v1/rosters", "/api/v1/time-periods", "/api/v1/time-adjustments"]
    };
    for (const email of ["lan@example.com", "nam@example.com", "my@example.com", "linh@example.com", "trang@example.com", "huy@example.com", "bao@example.com"]) {
      const a = await t.login(email);
      for (const u of urls) {
        const r = await a.get(u);
        expect(r.statusCode, `${email} ${u} ${r.body.slice(0, 200)}`).toBeLessThan(500);
        if (expect403[email]?.includes(u)) expect(r.statusCode, `${email} ${u}`).toBe(403);
      }
    }
    const nam = await t.login("nam@example.com");
    const ts = json(await nam.get("/api/v1/timesheets?period=2026-11&limit=50")).data;
    expect(ts.rows.length).toBe(18);
    const cell = await nam.get("/api/v1/timesheets/cell?employment_id=emp_nv010&date=2026-11-24");
    expect(cell.statusCode).toBe(200);
    expect((await nam.get("/api/v1/timesheets/cell?employment_id=emp_nv040&date=2026-11-19")).statusCode).toBe(404);
    const opt = json(await (await t.login("linh@example.com")).get("/api/v1/time-period-options")).data;
    expect(opt.options.map((o: { period: string }) => o.period)).toEqual(["2026-10", "2026-11", "2026-12"]);
  });
});

// ======================================================================= khoá kỳ 11 (app riêng)
describe("S20 Khoá kỳ công tháng 11", () => {
  let t2: TestApp;
  let lan: Agent;
  beforeAll(async () => {
    t2 = await createTestApp();
    lan = await t2.login("lan@example.com");
  });
  afterAll(async () => {
    await t2?.close();
  });

  it("T061 bảng công còn blocker: preflight nêu 8 ngoại lệ, không cho khoá", async () => {
    const pre = json(await lan.post("/api/v1/time-periods/tp_2026_11/preflight", {}, idem())).data;
    expect(pre.ready).toBe(false);
    expect(pre.population).toBe(122);
    expect(pre.blockers.filter((b: { code: string }) => b.code === "EXCEPTION_OPEN")).toHaveLength(8);
    expect(pre.sources.every((s: { complete: boolean }) => s.complete)).toBe(true);
    const p = json(await lan.get("/api/v1/time-periods?period=2026-11")).data.selected;
    expect(p.can.lock).toBe(false);
    const r = await lan.post("/api/v1/time-periods/tp_2026_11/lock", { expected_version: p.period.version, confirm: true }, idem());
    expect(r.statusCode).toBe(422);
    expect(json(r).code).toBe("BLOCKERS_OPEN");
    expect(json(r).safe_context.blockers.length).toBe(8);
    expect((await t2.db.tenantTx("tn_taki", (q) => q.query("SELECT count(*)::int AS n FROM time_snapshots WHERE time_period_id = 'tp_2026_11' AND kind = 'locked'"))).rows[0].n).toBe(0);
  });

  it("duyệt 5 sửa công + xử lý 3 ngoại lệ có lý do → khoá kỳ 11: snapshot locked 122 dòng, lock_hash, outbox TimesheetLocked", async () => {
    const nam = await t2.login("nam@example.com");
    const my = await t2.login("my@example.com");
    const who: Record<string, Agent> = { NV010: nam, NV015: nam, NV058: my, NV070: lan, NV072: lan };
    const items = json(await lan.get("/api/v1/attendance-exceptions?period=2026-11")).data.items;
    for (const x of items.filter((i: { correction: unknown }) => i.correction)) {
      const agent = who[x.employee_code];
      const scoped = json(await agent.get("/api/v1/attendance-exceptions?period=2026-11")).data.items.find((i: { id: string }) => i.id === x.id);
      const r = await agent.post(`/api/v1/time-corrections/${x.correction.id}/approve`, { decision: "approved", expected_subject_hash: scoped.correction.proposal_hash }, idem());
      expect(r.statusCode, `${x.employee_code} ${r.body}`).toBe(200);
    }
    const rest = json(await lan.get("/api/v1/attendance-exceptions?period=2026-11")).data.items;
    expect(rest.map((i: { employee_code: string }) => i.employee_code).sort()).toEqual(["NV040", "NV110", "NV111"]);
    for (const x of rest) {
      const action = x.category === "DOUBLE_IN" ? "confirm" : "dismiss";
      const r = await lan.post(`/api/v1/attendance-exceptions/${x.id}/resolve`, { action, reason: action === "confirm" ? "Hai lần quẹt thẻ liên tiếp, khoảng làm từ lần vào đầu là đúng" : "Đã xác minh với quản lý: làm ca khác theo thoả thuận miệng, chưa có căn cứ sửa công nên giữ phút chưa giải trình", expected_version: x.version }, idem());
      expect(r.statusCode, r.body).toBe(200);
    }
    const pre = json(await lan.post("/api/v1/time-periods/tp_2026_11/preflight", {}, idem())).data;
    expect(pre.blockers).toEqual([]);
    expect(pre.ready).toBe(true);
    expect(pre.ready_count).toBe(122);
    const p = json(await lan.get("/api/v1/time-periods?period=2026-11")).data.selected;
    expect(p.can.lock).toBe(true);
    const h = idem("lock");
    const r = await lan.post("/api/v1/time-periods/tp_2026_11/lock", { expected_version: p.period.version, confirm: true, note: "Khoá kỳ 11/2026 để tính lương" }, h);
    expect(r.statusCode, r.body).toBe(200);
    const d = json(r).data;
    expect(d.population).toBe(122);
    expect(d.lock_hash).toMatch(/^lock:/);
    expect((await lan.post("/api/v1/time-periods/tp_2026_11/lock", { expected_version: p.period.version, confirm: true, note: "Khoá kỳ 11/2026 để tính lương" }, h)).headers["idempotent-replay"]).toBe("true");
    expect((await lan.post("/api/v1/time-periods/tp_2026_11/lock", { expected_version: p.period.version, confirm: true }, idem())).statusCode).toBe(409);
    const q = (s: string, prm: unknown[] = []) => t2.db.tenantTx("tn_taki", async (qq) => (await qq.query(s, prm)).rows);
    const snap = (await q("SELECT * FROM time_snapshots WHERE id = $1", [d.snapshot_id]))[0];
    expect(snap.kind).toBe("locked");
    expect(snap.lock_hash).toBe(d.lock_hash);
    expect((await q("SELECT count(*)::int AS n FROM time_snapshot_rows WHERE snapshot_id = $1", [d.snapshot_id]))[0].n).toBe(122);
    const nv001 = (await q("SELECT * FROM time_snapshot_rows WHERE snapshot_id = $1 AND employment_id = 'emp_nv001'", [d.snapshot_id]))[0];
    expect(nv001.days).toHaveLength(21);
    expect(nv001.days[0]).toEqual({ d: "2026-11-02", std: 480, paid: 480, unpaid: 0, night: 0, ot: [] });
    expect(nv001.standard_minutes).toBe(10080);
    const nv119 = (await q("SELECT days FROM time_snapshot_rows WHERE snapshot_id = $1 AND employment_id = 'emp_nv119'", [d.snapshot_id]))[0];
    expect(nv119.days[0]).toEqual({ d: "2026-11-02", std: 480, paid: 0, unpaid: 0, night: 0, ot: [] });
    const nv010 = (await q("SELECT days FROM time_snapshot_rows WHERE snapshot_id = $1 AND employment_id = 'emp_nv010'", [d.snapshot_id]))[0];
    expect(nv010.days.find((x: { d: string }) => x.d === "2026-11-24").paid).toBe(480);
    const nv098 = (await q("SELECT ot_payable FROM time_snapshot_rows WHERE snapshot_id = $1 AND employment_id = 'emp_nv098'", [d.snapshot_id]))[0];
    expect(nv098.ot_payable.find((o: { date: string }) => o.date === "2026-11-28")).toMatchObject({ minutes: 540, day_type: "weekend", night: false });
    const per = (await q("SELECT status, snapshot_id, lock_hash FROM time_periods WHERE id = 'tp_2026_11'"))[0];
    expect(per).toEqual({ status: "locked", snapshot_id: d.snapshot_id, lock_hash: d.lock_hash });
    const ev = (await t2.db.system.query<{ payload: any }>("SELECT payload FROM outbox_events WHERE type = 'TimesheetLocked' AND aggregate_id = 'tp_2026_11'")).rows;
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ snapshot_id: d.snapshot_id, hash: d.lock_hash });
  });

  it("log về muộn sau khi khoá kỳ 11 → điều chỉnh đề xuất; mở lại kỳ (chưa khoá lương) tạo phiên bản mới, phải tính lại trước khi khoá lại", async () => {
    const q = (s: string, prm: unknown[] = []) => t2.db.tenantTx("tn_taki", async (qq) => (await qq.query(s, prm)).rows);
    await deliverEvent(t2, { id: "ae_t2_nv040_late", employment_id: "emp_nv040", business_date: "2026-11-27", occurred_at: "2026-11-27T12:30:00.000Z", direction: "in" });
    const p = json(await lan.get("/api/v1/time-periods?period=2026-11")).data.selected;
    expect(p.can.reopen).toBe(true);
    const r = await lan.post("/api/v1/time-periods/tp_2026_11/reopen", { expected_version: p.period.version, reason: "Bổ sung hồ sơ công tác chưa nhập trước khi tính lương" }, idem());
    expect(r.statusCode, r.body).toBe(200);
    const old = (await q("SELECT superseded_at FROM time_snapshots WHERE id = $1", [p.period.snapshot_id]))[0];
    expect(old.superseded_at).not.toBeNull();
    expect((await q("SELECT count(*)::int AS n FROM time_snapshot_rows WHERE snapshot_id = $1", [p.period.snapshot_id]))[0].n).toBe(122);
    const pre = json(await lan.post("/api/v1/time-periods/tp_2026_11/preflight", {}, idem())).data;
    expect(pre.blockers.map((b: { code: string }) => b.code)).toContain("RECALC_REQUIRED");
    const calc = await lan.post("/api/v1/timesheet-calculations", { period_id: "tp_2026_11", reason: "Tính lại sau khi mở lại kỳ" }, idem());
    expect(calc.statusCode).toBe(202);
    await t2.drain();
    const p2 = json(await lan.get("/api/v1/time-periods?period=2026-11")).data.selected;
    expect(p2.period.status).toBe("calculated");
    if (!p2.preflight.ready) {
      // log về muộn có thể sinh ngoại lệ mới khi tính lại: xử lý có lý do rồi khoá
      for (const x of json(await lan.get("/api/v1/attendance-exceptions?period=2026-11")).data.items) {
        await lan.post(`/api/v1/attendance-exceptions/${x.id}/resolve`, { action: "confirm", reason: "Log phát lại trùng, khoảng làm đã đúng theo lịch", expected_version: x.version }, idem());
      }
    }
    const p3 = json(await lan.get("/api/v1/time-periods?period=2026-11")).data.selected;
    const l2 = await lan.post("/api/v1/time-periods/tp_2026_11/lock", { expected_version: p3.period.version, confirm: true }, idem());
    expect(l2.statusCode, l2.body).toBe(200);
    expect(json(l2).data.snapshot_id).toBe("tss_2026_11_locked_r2");
  });
});
