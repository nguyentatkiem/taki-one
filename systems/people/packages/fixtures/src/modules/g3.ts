/**
 * Fixtures bổ sung của nhóm G3 (ca, xếp ca, đổi ca, OT, khoá kỳ). Dữ liệu minh hoạ, không phải nhân sự thật.
 * - Lịch đã công bố tháng 12 kéo dài tới 31/12 (xương sống chỉ xếp tới 11/12) để đơn nghỉ cuối năm tính được theo ca.
 * - Bản nháp rv_u_ops_202612_2: sao chép bản đang hiệu lực + thay đổi tuần 07-13/12 có 1 ca trùng (NV105 ngày 08/12, T037)
 *   và 1 vị trí thiếu (ca chiều 09/12) → chưa công bố được. Bản nháp không ảnh hưởng mobile/payroll (T038).
 * - Nhu cầu phủ ca + kỹ năng có bằng chứng (không dùng thuộc tính nhạy cảm), hồ sơ quy tắc công (trần OT 40 giờ/tháng minh hoạ).
 * - 1 yêu cầu đổi ca chờ duyệt, approval cho điều chỉnh hồi tố tadj_nv050_1030, nhật ký khoá kỳ 10.
 */
import { dateList, dayOfWeek, proposalHash } from "@taki/domain";
import { buildEmployees, LE, T, type Emp } from "../world";
import { vn, type Row } from "../util";

export const extraOrder: string[] = [
  "time_rule_profiles", "shift_coverage_requirements", "shift_skill_evidence", "roster_simulations", "shift_swap_requests",
  "timesheet_confirmations", "time_period_log", "overtime_reconciliations"
];

const isWeekday = (d: string) => ![0, 6].includes(dayOfWeek(d));
const stId = (e: Emp) => `st_${e.shift.toLowerCase()}_1`;
const employedOn = (e: Emp, d: string) => d >= e.hire_date && (!e.last_work_date || d <= e.last_work_date);

export function tables(): Record<string, Row[]> {
  const emps = buildEmployees().filter((e) => e.entity === LE);
  const created = vn("2026-01-05");
  const out: Record<string, Row[]> = {};
  const add = (t: string, rows: Row[]) => (out[t] ??= []).push(...rows);

  // ---------- hồ sơ quy tắc công ----------
  add("time_rule_profiles", [{
    id: "trp_taki_default", tenant_id: T, legal_entity_id: LE, code: "DEFAULT", name: "Quy tắc công mặc định (minh hoạ)",
    min_rest_minutes: 720, max_daily_minutes: 720, ot_monthly_limit_minutes: 2400, ot_yearly_limit_minutes: 18000,
    employee_confirmation_required: false, night_start: "22:00", night_end: "06:00", verified: false,
    note: "Tham số minh hoạ có thể cấu hình (nghỉ giữa hai ca 12 giờ, trần OT 40 giờ/tháng). Cần đối chiếu quy định hiện hành và nội quy trước khi dùng thật.",
    valid_from: "2026-01-01", valid_to: null, created_at: created, version: 1
  }]);

  // ---------- nhu cầu phủ ca (Vận hành) ----------
  add("shift_coverage_requirements", [
    { id: "scr_ops_sang", tenant_id: T, legal_entity_id: LE, unit_id: "u_ops", shift_code: "SANG", weekdays: [1, 2, 3, 4, 5], required_count: 5, skill_code: "cskh", on_gap: "escalate", valid_from: "2026-01-01", valid_to: null, created_at: created },
    { id: "scr_ops_chieu", tenant_id: T, legal_entity_id: LE, unit_id: "u_ops", shift_code: "CHIEU", weekdays: [1, 2, 3, 4, 5], required_count: 5, skill_code: "cskh", on_gap: "block", valid_from: "2026-01-01", valid_to: null, created_at: created },
    { id: "scr_ops_dem", tenant_id: T, legal_entity_id: LE, unit_id: "u_ops", shift_code: "DEM", weekdays: [1, 2, 3, 4, 5], required_count: 2, skill_code: "van_hanh_he_thong", on_gap: "block", valid_from: "2026-01-01", valid_to: null, created_at: created },
    { id: "scr_edu_gay", tenant_id: T, legal_entity_id: LE, unit_id: "u_edu", shift_code: "GAY", weekdays: [1, 2, 3, 4, 5], required_count: 5, skill_code: "giang_day", on_gap: "escalate", valid_from: "2026-01-01", valid_to: null, created_at: created }
  ]);

  // ---------- kỹ năng có bằng chứng ----------
  const skills: Row[] = [];
  for (const e of emps) {
    const s: { code: string; evidence: string }[] = [];
    if (e.position_id === "pos_ops_cs") s.push({ code: "cskh", evidence: "Hoàn thành khoá chăm sóc khách hàng nội bộ (minh hoạ)" });
    if (["emp_nv100", "emp_nv101", "emp_nv102", "emp_nv103"].includes(e.employment_id)) s.push({ code: "van_hanh_he_thong", evidence: "Chứng nhận vận hành hệ thống trực đêm (minh hoạ)" });
    if (e.shift === "GAY") s.push({ code: "giang_day", evidence: "Đạt đánh giá giảng thử (minh hoạ)" });
    s.forEach((x) => skills.push({ id: `sse_${e.code.toLowerCase()}_${x.code}`, tenant_id: T, employment_id: e.employment_id, skill_code: x.code, evidence: x.evidence, valid_from: e.hire_date, valid_to: null, verified_by: "usr_lan", created_at: created }));
  }
  add("shift_skill_evidence", skills);

  // ---------- lịch đã công bố tháng 12: bổ sung 14/12 → 31/12 ----------
  const extra: Row[] = [];
  for (const e of emps) {
    for (const d of dateList("2026-12-14", "2027-01-01")) {
      if (!isWeekday(d) || !employedOn(e, d)) continue;
      extra.push({ id: `sa_${e.code}_${d}`, tenant_id: T, roster_version_id: `rv_${e.unit_id}_202612_1`, employment_id: e.employment_id, business_date: d, shift_template_id: stId(e), location_id: e.location_id, status: "planned", created_at: vn("2026-11-25", "16:00") });
    }
  }
  add("shift_assignments", extra);

  // ---------- bản nháp Vận hành tháng 12 (chưa công bố) ----------
  const ops = emps.filter((e) => e.unit_id === "u_ops");
  const draft: Row[] = [];
  for (const e of ops) {
    const from = e.hire_date > "2026-12-01" ? e.hire_date : "2026-12-01";
    for (const d of dateList(from, "2027-01-01")) {
      if (!isWeekday(d) || !employedOn(e, d)) continue;
      // 09/12: NV113 nghỉ ca chiều trong bản nháp → ca chiều thiếu 1 người
      if (e.code === "NV113" && d === "2026-12-09") continue;
      // 08/12: NV112 được đổi ra nghỉ, NV105 nhận thêm ca chiều (trùng với ca sáng của chính NV105)
      if (e.code === "NV112" && d === "2026-12-08") continue;
      draft.push({ id: `sa_v2_${e.code}_${d}`, tenant_id: T, roster_version_id: "rv_u_ops_202612_2", employment_id: e.employment_id, business_date: d, shift_template_id: stId(e), location_id: e.location_id, status: "planned", created_at: vn("2026-12-01", "15:00") });
    }
  }
  const nv105 = ops.find((e) => e.code === "NV105")!;
  draft.push({ id: "sa_v2_NV105_2026-12-08_chieu", tenant_id: T, roster_version_id: "rv_u_ops_202612_2", employment_id: nv105.employment_id, business_date: "2026-12-08", shift_template_id: "st_chieu_1", location_id: nv105.location_id, status: "planned", created_at: vn("2026-12-01", "15:05") });
  add("shift_assignments", draft);

  // ---------- yêu cầu đổi ca chờ duyệt (NV106 ca sáng ↔ NV111 ca chiều ngày 10/12) ----------
  const nv106 = ops.find((e) => e.code === "NV106")!;
  const nv111 = ops.find((e) => e.code === "NV111")!;
  const swapProp = { roster_version_id: "rv_u_ops_202612_1", business_date: "2026-12-10", from: nv106.employment_id, from_assignment: "sa_NV106_2026-12-10", to: nv111.employment_id, to_assignment: "sa_NV111_2026-12-10" };
  const swapHash = proposalHash(swapProp);
  add("shift_swap_requests", [{
    id: "swp_nv106_nv111_1210", tenant_id: T, legal_entity_id: LE, unit_id: "u_ops", roster_version_id: "rv_u_ops_202612_1", business_date: "2026-12-10",
    from_employment_id: nv106.employment_id, from_assignment_id: "sa_NV106_2026-12-10", to_employment_id: nv111.employment_id, to_assignment_id: "sa_NV111_2026-12-10",
    reason: "Đổi ca để đi khám định kỳ buổi sáng (lý do riêng chỉ người duyệt xem)", status: "pending_approval",
    checks: { blockers: [], warnings: [{ code: "REST_SHORT", message: "Nghỉ giữa hai ca 8 giờ, thấp hơn 12 giờ theo quy tắc minh hoạ (NV106 ngày 10-11/12; NV111 ngày 09-10/12)" }], coverage: [] },
    coverage_gap: false, proposal_hash: swapHash, approval_id: "apr_swp_nv106_nv111_1210", requested_by: `emp:${nv106.employment_id}`,
    recipient_response: "accepted", responded_by: `emp:${nv111.employment_id}`, responded_at: vn("2026-12-01", "17:20"),
    decided_by: null, decided_at: null, decision_reason: null, created_at: vn("2026-12-01", "16:40"), version: 2
  }]);

  // ---------- phê duyệt bổ sung ----------
  const tadjDelta = { regular_minutes: 30, unresolved_minutes: -30, reason_code: "LATE_EVENT_AFTER_LOCK" };
  add("approval_requests", [
    { id: "apr_swp_nv106_nv111_1210", tenant_id: T, legal_entity_id: LE, kind: "roster_publish", subject_type: "shift_swap", subject_id: "swp_nv106_nv111_1210", subject_version: 2, subject_hash: swapHash, beneficiary_hash: null, totals_hash: null, title: "Đổi ca NV106 ⇄ NV111 ngày 10/12/2026 (sáng ⇄ chiều)", summary: "Cảnh báo nghỉ giữa hai ca thấp hơn quy tắc; không thiếu người", scope: { legal_entity_id: LE }, requested_by: `emp:${nv106.employment_id}`, requested_for_employment_id: nv106.employment_id, assignee_role: "hr_ops", assignee_id: null, stage: "approve", state: "pending", due_at: vn("2026-12-08", "17:00"), expires_at: null, created_at: vn("2026-12-01", "17:21"), updated_at: vn("2026-12-01", "17:21"), version: 1 },
    { id: "apr_tadj_nv050_1030", tenant_id: T, legal_entity_id: LE, kind: "time_adjustment", subject_type: "time_adjustment", subject_id: "tadj_nv050_1030", subject_version: 1, subject_hash: proposalHash({ id: "tadj_nv050_1030", delta: tadjDelta, target_period: "2026-12" }), beneficiary_hash: null, totals_hash: null, title: "Điều chỉnh hồi tố NV050 ngày 30/10/2026 (+30 phút vào kỳ 12/2026)", summary: "Log giờ ra gốc về sau khi khoá kỳ 10; kỳ gốc giữ nguyên", scope: { legal_entity_id: LE }, requested_by: "system", requested_for_employment_id: "emp_nv050", assignee_role: "hr_ops", assignee_id: null, stage: "approve", state: "pending", due_at: vn("2026-12-10", "17:00"), expires_at: null, created_at: vn("2026-11-20", "10:15"), updated_at: vn("2026-11-20", "10:15"), version: 1 }
  ]);

  // ---------- nhật ký kỳ công ----------
  add("time_period_log", [
    { id: "tpl_2026_10_lock", tenant_id: T, time_period_id: "tp_2026_10", action: "lock", from_status: "reviewed", to_status: "locked", timesheet_version: 1, snapshot_id: "tss_2026_10_locked", reason: "Khoá kỳ 10/2026 để tính lương", result: { blockers: 0 }, actor_id: "usr_lan", created_at: vn("2026-11-03", "10:00") },
    { id: "tpl_2026_11_review", tenant_id: T, time_period_id: "tp_2026_11", action: "review", from_status: "calculated", to_status: "reviewed", timesheet_version: 1, snapshot_id: "tss_2026_11_preview", reason: "Rà soát lần 1, còn 8 ngoại lệ chặn", result: { blockers: 8 }, actor_id: "usr_lan", created_at: vn("2026-12-01", "15:30") }
  ]);

  return out;
}
