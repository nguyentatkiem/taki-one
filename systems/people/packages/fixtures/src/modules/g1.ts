/**
 * Fixtures bổ sung của nhóm G1 (S02-S08): đề xuất thay đổi tổ chức, ứng viên trùng hồ sơ, lô nhập xem trước,
 * mẫu và hồ sơ tiếp nhận (NV123 chờ nhận việc, NV119/NV120 thử việc), hợp đồng nháp/phụ lục, hồ sơ nghỉ việc
 * (NV087 đang báo trước, NV121/NV122 đã nghỉ). Toàn bộ là dữ liệu giả định, nhất quán với xương sống world/payroll.
 */
import { proposalHash } from "@taki/domain";
import { buildEmployees, LE, T } from "../world";
import { sha, vn, type Row } from "../util";

export const extraOrder: string[] = [
  "org_changes",
  "employee_changes",
  "duplicate_candidates",
  "employee_exports",
  "onboarding_templates",
  "onboarding_cases",
  "onboarding_tasks",
  "offboarding_cases",
  "offboarding_tasks",
  "offboarding_settlement_items"
];

export interface TemplateTask {
  key: string;
  title: string;
  description: string;
  category: "document" | "account" | "asset" | "policy" | "training" | "probation_review" | "other";
  stage: "prepare" | "day1" | "week1" | "review";
  owner_role: "hr_ops" | "it_admin" | "manager";
  /** Hạn so với ngày nhận việc (âm = trước ngày nhận việc). probation_review: tính từ ngày kết thúc thử việc. */
  offset_days: number;
  depends_on: string[];
}

const OFFICE_TASKS: TemplateTask[] = [
  { key: "doc_profile", title: "Hồ sơ nhân sự và giấy tờ", description: "Hoàn tất hồ sơ cá nhân, giấy tờ tuỳ thân (lưu hạn chế).", category: "document", stage: "prepare", owner_role: "hr_ops", offset_days: -3, depends_on: [] },
  { key: "contract_probation", title: "Hợp đồng thử việc", description: "Chuẩn bị và ký hợp đồng thử việc; lưu bản quét trong hệ thống.", category: "document", stage: "prepare", owner_role: "hr_ops", offset_days: -2, depends_on: ["doc_profile"] },
  { key: "account_email", title: "Tài khoản làm việc", description: "Tạo và kích hoạt email, các hệ thống nội bộ.", category: "account", stage: "prepare", owner_role: "it_admin", offset_days: -1, depends_on: [] },
  { key: "asset_laptop", title: "Laptop và thiết bị", description: "Bàn giao thiết bị, cấu hình cơ bản, biên bản nhận tài sản.", category: "asset", stage: "prepare", owner_role: "it_admin", offset_days: -1, depends_on: [] },
  { key: "day1_welcome", title: "Đón tiếp ngày đầu", description: "Đón tiếp, giới thiệu đội, bàn giao chỗ ngồi và tài khoản.", category: "other", stage: "day1", owner_role: "manager", offset_days: 0, depends_on: ["account_email"] },
  { key: "policy_read", title: "Đọc và xác nhận nội quy", description: "Đọc nội quy lao động, chính sách bảo mật và xác nhận đã đọc.", category: "policy", stage: "day1", owner_role: "hr_ops", offset_days: 0, depends_on: [] },
  { key: "training_rules", title: "Đào tạo quy chế", description: "Hoàn thành học phần quy định, chính sách công ty.", category: "training", stage: "week1", owner_role: "hr_ops", offset_days: 5, depends_on: ["policy_read"] },
  { key: "training_role", title: "Hướng dẫn chuyên môn", description: "Người hướng dẫn kèm việc chuyên môn tuần đầu.", category: "training", stage: "week1", owner_role: "manager", offset_days: 7, depends_on: ["day1_welcome"] },
  { key: "goals_probation", title: "Giao mục tiêu thử việc", description: "Thống nhất mục tiêu thử việc làm căn cứ đánh giá.", category: "other", stage: "week1", owner_role: "manager", offset_days: 7, depends_on: [] },
  { key: "probation_review", title: "Đánh giá thử việc", description: "Người phụ trách đánh giá theo rubric; quyết định chính thức cần người duyệt riêng.", category: "probation_review", stage: "review", owner_role: "manager", offset_days: -3, depends_on: ["goals_probation"] }
];

const SALES_TASKS: TemplateTask[] = [
  ...OFFICE_TASKS.slice(0, 4),
  { key: "account_crm", title: "Tài khoản CRM", description: "Cấp quyền CRM theo khu vực được giao (không xem khách khu vực khác).", category: "account", stage: "prepare", owner_role: "it_admin", offset_days: -1, depends_on: ["account_email"] },
  ...OFFICE_TASKS.slice(4)
];

const PART_TASKS: TemplateTask[] = OFFICE_TASKS.filter((t) => !["asset_laptop", "training_role"].includes(t.key));

export const ONBOARDING_TEMPLATES = [
  { id: "tpl_onb_office", code: "ONB-OFFICE", name: "Tiếp nhận khối văn phòng (toàn thời gian)", criteria: { employment_types: ["full_time", "intern"], job_families: ["Marketing", "Đào tạo", "Vận hành", "Nhân sự", "Tài chính", "Công nghệ", "Pháp chế"], location_ids: ["loc_hn", "loc_hcm"] }, tasks: OFFICE_TASKS },
  { id: "tpl_onb_sales", code: "ONB-SALES", name: "Tiếp nhận khối Kinh doanh (có tài khoản CRM)", criteria: { employment_types: ["full_time"], job_families: ["Kinh doanh"], location_ids: ["loc_hn", "loc_hcm"] }, tasks: SALES_TASKS },
  { id: "tpl_onb_part", code: "ONB-PART", name: "Tiếp nhận bán thời gian / cộng tác", criteria: { employment_types: ["part_time", "collaborator", "contractor"], job_families: [], location_ids: [] }, tasks: PART_TASKS }
];

function addDays(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function approvalRow(id: string, a: Row): Row {
  return { id, tenant_id: T, legal_entity_id: LE, subject_version: 1, beneficiary_hash: null, totals_hash: null, summary: null, scope: { legal_entity_id: LE }, requested_for_employment_id: null, assignee_id: null, stage: "approve", due_at: null, expires_at: null, updated_at: a.created_at, version: 1, ...a };
}

/** Hash đề xuất tổ chức: cùng công thức với API (routes/modules/g1-org.ts orgChangeHash). */
export function orgChangeHash(c: { id: string; kind: string; payload: unknown; effective_from: string; base_org_version: number }): string {
  return proposalHash({ id: c.id, kind: c.kind, payload: c.payload, effective_from: c.effective_from, base_org_version: c.base_org_version });
}

export function tables(): Record<string, Row[]> {
  const emps = buildEmployees();
  const by = new Map(emps.map((e) => [e.code, e]));
  const out: Record<string, Row[]> = {};
  const add = (t: string, rows: Row[]) => (out[t] ??= []).push(...rows);

  // ---------- S02: đề xuất điều chuyển chờ duyệt ----------
  const nv050 = by.get("NV050")!;
  const transferPayload = { employment_id: "emp_nv050", to_unit_id: "u_sales_hn", to_position_id: "pos_sales_rep", manager_employment_id: "emp_nv002" };
  const transfer = { id: "orgc_transfer_nv050", kind: "transfer", payload: transferPayload, effective_from: "2026-12-16", base_org_version: 3 };
  const transferHash = orgChangeHash(transfer);
  add("org_changes", [
    {
      id: transfer.id, tenant_id: T, legal_entity_id: LE, kind: "transfer", title: `Điều chuyển ${nv050.code} từ Khối Marketing sang Kinh doanh Hà Nội`, payload: transferPayload, effective_from: transfer.effective_from, base_org_version: 3,
      impact: {
        employees: [{ employment_id: "emp_nv050", employee_code: nv050.code, full_name: nv050.name }],
        unit: { before: { id: "u_mkt", name: "Khối Marketing" }, after: { id: "u_sales_hn", name: "Kinh doanh Hà Nội" } },
        position: { before: { id: nv050.position_id, title: nv050.position_id === "pos_mkt_ads" ? "Chuyên viên quảng cáo" : "Chuyên viên nội dung" }, after: { id: "pos_sales_rep", title: "Chuyên viên tư vấn" } },
        manager: { before: { employment_id: "emp_nv037", name: "Đặng Thảo My" }, after: { employment_id: "emp_nv002", name: "Vũ Hải Nam" } },
        cost_center: { before: "CC100", after: "CC210" },
        approvers: { before: ["Đặng Thảo My (quản lý đơn vị)"], after: ["Vũ Hải Nam (quản lý đơn vị)"] },
        headcount: [{ unit_id: "u_mkt", unit_name: "Khối Marketing", before: 24, after: 23 }, { unit_id: "u_sales_hn", unit_name: "Kinh doanh Hà Nội", before: 18, after: 19 }],
        permissions: ["Quản lý mới chỉ thấy hồ sơ từ ngày hiệu lực 16/12/2026; không mở quyền xem lương hay dữ liệu trước đó", "Quản lý cũ mất quyền xem hồ sơ từ ngày hiệu lực"],
        payroll: "Kỳ đã khoá không bị sửa; phân bổ chi phí theo cost center mới từ ngày hiệu lực.",
        roster: "Lịch ca từ ngày hiệu lực cần xếp lại theo đơn vị mới.",
        warnings: []
      },
      proposal_hash: transferHash, status: "pending", approval_id: "apr_orgc_transfer_nv050", reason: "Bổ sung nhân sự tư vấn cho Kinh doanh Hà Nội theo kế hoạch quý I/2027", applied_org_version: null,
      created_by: "usr_lan", created_at: vn("2026-12-01", "10:00"), decided_by: null, decided_at: null, version: 1
    }
  ]);

  // ---------- S03: lô nhập xem trước + ứng viên trùng (T014) ----------
  const previewRows = [
    { row_no: 2, values: { full_name: "Nguyễn Văn An", birth_date: "1998-04-12", phone: "0903111201", personal_email: null, unit_code: "MKT", position_code: "MKT-02", hire_date: "2026-12-14", employment_type: "full_time" }, status: "ok", errors: [] },
    { row_no: 3, values: { full_name: "Trần Thị Bình", birth_date: "1996-09-03", phone: "0912000014", personal_email: null, unit_code: "SAL-HN", position_code: "SAL-03", hire_date: "2026-12-14", employment_type: "full_time" }, status: "duplicate", errors: [] },
    { row_no: 4, values: { full_name: "Lê Minh Chi", birth_date: "1999-01-20", phone: "0903111203", personal_email: null, unit_code: "EDU", position_code: "EDU-03", hire_date: "2026-12-14", employment_type: "full_time" }, status: "ok", errors: [] },
    { row_no: 5, values: { full_name: "Phạm Quốc Dũng", birth_date: "1994-06-30", phone: "0903111204", personal_email: null, unit_code: "OPS", position_code: "OPS-07", hire_date: "2026-12-14", employment_type: "full_time" }, status: "ok", errors: [] },
    { row_no: 6, values: { full_name: "Hoàng Thu Hà", birth_date: "1997-11-11", phone: "0948137997", personal_email: null, unit_code: "EDU", position_code: "EDU-04", hire_date: "2026-12-14", employment_type: "part_time" }, status: "duplicate", errors: [] },
    { row_no: 7, values: { full_name: "Vũ Hải Long", birth_date: "1995-02-14", phone: "0903111206", personal_email: null, unit_code: "OPS", position_code: "OPS-05", hire_date: "2026-12-14", employment_type: "full_time" }, status: "ok", errors: [] },
    { row_no: 8, values: { full_name: "Đỗ Ngọc Minh", birth_date: "2000-03-08", phone: "0903111207", personal_email: null, unit_code: "MKT", position_code: "MKT-03", hire_date: "2026-12-14", employment_type: "full_time" }, status: "ok", errors: [] },
    { row_no: 9, values: { full_name: "Bùi Thu Trang", birth_date: "1993-07-22", phone: "0903111208", personal_email: null, unit_code: "OPS", position_code: "OPS-02", hire_date: "2026-12-14", employment_type: "full_time" }, status: "ok", errors: [] }
  ];
  const content = "minh-hoa:DS_nhan_su_12-2026.csv";
  add("import_batches", [
    { id: "imb_g1_demo_1", tenant_id: T, legal_entity_id: LE, kind: "employees", file_name: "DS_nhan_su_12-2026.csv", file_hash: sha(content), mapping_version: "employees_v1", date_format: "YYYY-MM-DD", status: "preview", total_rows: 8, ok_rows: 6, error_rows: 0, errors: [], preview: previewRows, created_by: "usr_lan", created_at: vn("2026-12-01", "15:00"), committed_at: null }
  ]);
  add("duplicate_candidates", [
    { id: "dup_imb_g1_r3_nv014", tenant_id: T, legal_entity_id: LE, source: "import", import_batch_id: "imb_g1_demo_1", row_no: 3, person_id: "per_nv014", other_person_id: null, match_on: ["phone"], incoming: { full_name: "Trần Thị Bình", phone_masked: "******0014" }, resolution: "pending", resolved_by: null, resolved_at: null, note: null, created_at: vn("2026-12-01", "15:00"), version: 1 },
    { id: "dup_imb_g1_r3_nv052", tenant_id: T, legal_entity_id: LE, source: "import", import_batch_id: "imb_g1_demo_1", row_no: 3, person_id: "per_nv052", other_person_id: null, match_on: ["phone"], incoming: { full_name: "Trần Thị Bình", phone_masked: "******0014" }, resolution: "pending", resolved_by: null, resolved_at: null, note: null, created_at: vn("2026-12-01", "15:00"), version: 1 },
    { id: "dup_imb_g1_r6_nv001", tenant_id: T, legal_entity_id: LE, source: "import", import_batch_id: "imb_g1_demo_1", row_no: 6, person_id: "per_nv001", other_person_id: null, match_on: ["phone"], incoming: { full_name: "Hoàng Thu Hà", phone_masked: "******7997" }, resolution: "pending", resolved_by: null, resolved_at: null, note: null, created_at: vn("2026-12-01", "15:00"), version: 1 },
    // Hai hồ sơ đang có trùng số điện thoại (NV014, NV052): chỉ là ứng viên chờ HR đối soát, không tự gộp
    { id: "dup_scan_nv014_nv052", tenant_id: T, legal_entity_id: LE, source: "scan", import_batch_id: null, row_no: null, person_id: "per_nv014", other_person_id: "per_nv052", match_on: ["phone"], incoming: {}, resolution: "pending", resolved_by: null, resolved_at: null, note: "Phát hiện khi rà soát định kỳ", created_at: vn("2026-11-20", "08:00"), version: 1 }
  ]);

  // ---------- S05: mẫu và hồ sơ tiếp nhận ----------
  add("onboarding_templates", ONBOARDING_TEMPLATES.map((t) => ({ id: t.id, tenant_id: T, legal_entity_id: LE, code: t.code, name: t.name, revision: 1, criteria: t.criteria, tasks: t.tasks, status: "active", created_at: vn("2026-01-05"), version: 1 })));
  const ownerOf = (role: string, managerUser: string) => (role === "hr_ops" ? "usr_lan" : role === "it_admin" ? "usr_huy" : managerUser);
  const cases: Row[] = [];
  const tasks: Row[] = [];
  const mkCase = (id: string, emp: string, tplId: string, start: string, probEnd: string, reviewer: string, done: Record<string, string>, inProgress: string[], extra: Row = {}) => {
    const tpl = ONBOARDING_TEMPLATES.find((t) => t.id === tplId)!;
    cases.push({ id, tenant_id: T, legal_entity_id: LE, employment_id: emp, template_id: tplId, template_revision: 1, start_date: start, probation_end: probEnd, status: "in_progress", probation_status: "not_started", probation_reviewer_id: reviewer, probation_review: null, probation_approval_id: null, note: null, created_by: "usr_lan", created_at: vn(addDays(start, -7), "09:00"), updated_at: vn("2026-12-01", "17:00"), version: 1, ...extra });
    for (const t of tpl.tasks) {
      const due = t.category === "probation_review" ? addDays(probEnd, t.offset_days) : addDays(start, t.offset_days);
      const doneAt = done[t.key];
      tasks.push({ id: `obt_${id.replace(/^obc_/, "")}_${t.key}`, tenant_id: T, case_id: id, key: t.key, title: t.title, description: t.description, category: t.category, stage: t.stage, owner_role: t.owner_role, owner_user_id: ownerOf(t.owner_role, reviewer), due_date: due, depends_on: t.depends_on, status: doneAt ? "done" : inProgress.includes(t.key) ? "in_progress" : "todo", completed_at: doneAt ? vn(doneAt, "16:00") : null, completed_by: doneAt ? ownerOf(t.owner_role, reviewer) : null, note: null, version: doneAt ? 2 : 1 });
    }
  };
  // NV123: chuẩn bị (nhận việc 07/12), hợp đồng thử việc đang chờ ký
  mkCase("obc_nv123", "emp_nv123", "tpl_onb_office", "2026-12-07", "2027-02-05", "usr_my", { doc_profile: "2026-11-30" }, ["contract_probation", "account_email"]);
  // NV120: tuần đầu (nhận việc 16/11)
  mkCase("obc_nv120", "emp_nv120", "tpl_onb_office", "2026-11-16", "2027-01-15", "usr_hung", { doc_profile: "2026-11-12", contract_probation: "2026-11-14", account_email: "2026-11-14", asset_laptop: "2026-11-14", day1_welcome: "2026-11-16", policy_read: "2026-11-16", training_rules: "2026-11-20" }, ["training_role"]);
  // NV119: chờ đánh giá thử việc (nhận việc 03/11): checklist xong 9/10, đánh giá đã gửi, chờ HR duyệt xác nhận chính thức
  const review119 = { reviewer_id: "usr_hung", submitted_at: vn("2026-12-01", "11:00"), rubric: [{ criterion: "Hoàn thành mục tiêu thử việc", score: 4 }, { criterion: "Chất lượng công việc", score: 4 }, { criterion: "Tuân thủ quy định", score: 5 }, { criterion: "Phối hợp đội", score: 4 }], recommendation: "confirm", new_probation_end: null, note: "Đạt mục tiêu thử việc tháng 11/2026; đề nghị ký hợp đồng chính thức." };
  mkCase("obc_nv119", "emp_nv119", "tpl_onb_office", "2026-11-03", "2027-01-02", "usr_hung", { doc_profile: "2026-10-30", contract_probation: "2026-11-01", account_email: "2026-11-02", asset_laptop: "2026-11-02", day1_welcome: "2026-11-03", policy_read: "2026-11-03", training_rules: "2026-11-07", training_role: "2026-11-10", goals_probation: "2026-11-09" }, ["probation_review"], { probation_status: "submitted", probation_review: review119, probation_approval_id: "apr_obc_nv119_confirm", version: 3 });
  add("onboarding_cases", cases);
  add("onboarding_tasks", tasks);

  // ---------- S08: hồ sơ nghỉ việc ----------
  const retention = (closeDate: string) => [
    { key: "legal_records", label: "Giữ lại hồ sơ pháp lý", detail: "Hợp đồng, quyết định nghỉ việc, chứng từ lương lưu theo quy định nội bộ và pháp luật (có thời hạn lưu trữ).", action: "retain", until: `${Number(closeDate.slice(0, 4)) + 10}${closeDate.slice(4)}` },
    { key: "personal_data", label: "Xoá dữ liệu cá nhân không cần thiết", detail: "Liên hệ khẩn cấp, ảnh, giấy tờ không còn mục đích quản trị: xoá sau khi chốt hồ sơ, cần người rà soát xác nhận.", action: "delete_after_close", until: null }
  ];
  add("offboarding_cases", [
    { id: "ofc_nv087", tenant_id: T, legal_entity_id: LE, employment_id: "emp_nv087", reason_kind: "resignation", reason_note: "Cá nhân (chuyển nơi ở)", notice_date: "2026-11-16", last_work_date: "2026-12-15", exit_date: "2026-12-16", status: "in_progress", final_run_id: null, final_pay_hash: null, approval_id: null, retention_rule_id: "ret_hr_standard", retention_plan: retention("2026-12-16"), created_by: "usr_lan", created_at: vn("2026-11-16", "10:00"), updated_at: vn("2026-12-01", "16:00"), version: 4 },
    { id: "ofc_nv122", tenant_id: T, legal_entity_id: LE, employment_id: "emp_nv122", reason_kind: "resignation", reason_note: "Cá nhân", notice_date: "2026-10-29", last_work_date: "2026-11-28", exit_date: "2026-11-29", status: "final_pay_pending", final_run_id: "run_2026_11_reg_1", final_pay_hash: proposalHash({ case_id: "ofc_nv122", version: 5 }), approval_id: "apr_ofc_nv122_final", retention_rule_id: "ret_hr_standard", retention_plan: retention("2026-11-29"), created_by: "usr_lan", created_at: vn("2026-10-29", "09:00"), updated_at: vn("2026-11-30", "10:00"), version: 5 },
    { id: "ofc_nv121", tenant_id: T, legal_entity_id: LE, employment_id: "emp_nv121", reason_kind: "contract_end", reason_note: "Không gia hạn theo thoả thuận", notice_date: "2026-10-15", last_work_date: "2026-11-14", exit_date: "2026-11-15", status: "closed", final_run_id: "run_2026_11_reg_1", final_pay_hash: proposalHash({ case_id: "ofc_nv121", version: 6 }), approval_id: null, retention_rule_id: "ret_hr_standard", retention_plan: retention("2026-11-15"), created_by: "usr_lan", created_at: vn("2026-10-15", "09:00"), updated_at: vn("2026-11-20", "10:00"), version: 6 }
  ]);
  const ot = (caseId: string, kind: string, title: string, scope: string, owner_role: string, owner: string | null, status: string, due: string, extra: Row = {}) => ({ id: `oft_${caseId.replace(/^ofc_/, "")}_${kind}`, tenant_id: T, case_id: caseId, kind, title, scope_note: scope, owner_role, owner_user_id: owner, receiver_employment_id: null, status, provider_state: kind === "access" ? "not_sent" : "not_applicable", provider_checked_at: null, due_date: due, completed_at: status === "done" ? vn(due, "16:00") : null, completed_by: status === "done" ? owner : null, note: null, version: 1, ...extra });
  const offTasks: Row[] = [
    ot("ofc_nv087", "handover", "Bàn giao công việc", "Tài liệu lớp học, lịch trợ giảng, danh sách học viên đang kèm", "manager", null, "done", "2026-11-28", { receiver_employment_id: "emp_nv088", note: "Đã bàn giao cho trợ giảng NV088, trưởng khối xác nhận", version: 2 }),
    ot("ofc_nv087", "asset", "Thu hồi tài sản", "Laptop, thẻ ra vào, tai nghe chống ồn", "it_admin", "usr_huy", "disputed", "2026-12-15", { note: "Đã nhận laptop và thẻ; còn 1 tai nghe đang tranh chấp (nhân viên báo đã trả)", version: 3 }),
    ot("ofc_nv087", "access", "Thu hồi tài khoản và quyền", "Email, TAKI PEOPLE OS, Drive, VPN", "it_admin", "usr_huy", "in_progress", "2026-12-15", { provider_state: "sent", provider_checked_at: vn("2026-12-01", "17:00"), note: "Đã gửi yêu cầu khoá tài khoản hiệu lực 18:00 ngày 15/12; chưa có xác nhận từ nhà cung cấp", version: 2 }),
    ot("ofc_nv087", "final_pay", "Chốt lương và khoản cuối kỳ", "Lương đến ngày làm cuối, phụ cấp, hoàn ứng; khoản tranh chấp xử lý riêng", "hr_ops", "usr_lan", "todo", "2026-12-16"),
    ot("ofc_nv087", "document", "Quyết định nghỉ việc và hồ sơ BHXH", "Quyết định chấm dứt, xác nhận thời gian đóng BH", "hr_ops", "usr_lan", "todo", "2026-12-16"),
    ...["handover", "asset", "access", "final_pay", "document"].map((k) => ot("ofc_nv122", k, k === "handover" ? "Bàn giao công việc" : k === "asset" ? "Thu hồi tài sản" : k === "access" ? "Thu hồi tài khoản và quyền" : k === "final_pay" ? "Chốt lương và khoản cuối kỳ" : "Quyết định nghỉ việc và hồ sơ BHXH", "Theo checklist chuẩn", k === "asset" || k === "access" ? "it_admin" : "hr_ops", k === "asset" || k === "access" ? "usr_huy" : "usr_lan", k === "final_pay" ? "in_progress" : "done", "2026-11-28", k === "access" ? { provider_state: "confirmed", provider_checked_at: vn("2026-11-28", "18:30") } : {})),
    ...["handover", "asset", "access", "final_pay", "document"].map((k) => ot("ofc_nv121", k, k === "handover" ? "Bàn giao công việc" : k === "asset" ? "Thu hồi tài sản" : k === "access" ? "Thu hồi tài khoản và quyền" : k === "final_pay" ? "Chốt lương và khoản cuối kỳ" : "Quyết định nghỉ việc và hồ sơ BHXH", "Theo checklist chuẩn", k === "asset" || k === "access" ? "it_admin" : "hr_ops", k === "asset" || k === "access" ? "usr_huy" : "usr_lan", "done", "2026-11-14", k === "access" ? { provider_state: "confirmed", provider_checked_at: vn("2026-11-14", "18:30") } : {}))
  ];
  add("offboarding_tasks", offTasks);
  add("offboarding_settlement_items", [
    { id: "osi_nv087_headset", tenant_id: T, case_id: "ofc_nv087", kind: "asset", label: "Tai nghe chống ồn chưa hoàn trả", amount: "2500000", direction: "deduction", determination: "disputed", status: "open", source_ref: "asset:TS-HN-0412", note: "Nhân viên báo đã trả tại quầy lễ tân; đang xác minh sổ giao nhận. Không khấu trừ khi chưa có kết luận.", created_by: "usr_huy", created_at: vn("2026-12-01", "15:00"), version: 1 },
    { id: "osi_nv087_reimb", tenant_id: T, case_id: "ofc_nv087", kind: "reimbursement", label: "Hoàn ứng chi phí in tài liệu lớp học", amount: "350000", direction: "payable", determination: "determined", status: "open", source_ref: "expense:NV087:2026-11", note: "Đã có hoá đơn, trưởng khối xác nhận", created_by: "usr_trang", created_at: vn("2026-11-30", "10:00"), version: 1 },
    { id: "osi_nv122_advance", tenant_id: T, case_id: "ofc_nv122", kind: "advance_recovery", label: "Thu hồi tạm ứng (cam kết ký 03/2026)", amount: "12000000", direction: "deduction", determination: "determined", status: "open", source_ref: "advance:NV122:2026-03", note: "Khoản thu hồi lớn hơn lương kỳ cuối: kỳ lương tạo blocker net âm, không tạo khoản chi âm", created_by: "usr_trang", created_at: vn("2026-11-25", "10:00"), version: 1 }
  ]);

  // ---------- S06: hợp đồng nháp / phụ lục (không thay điều khoản payroll, T016) ----------
  const nv001 = by.get("NV001")!;
  const nv003 = by.get("NV003")!;
  add("contract_revisions", [
    { id: "ctr_emp_nv001_2", tenant_id: T, employment_id: "emp_nv001", contract_no: "PL-NV001-2026-01", kind: "appendix", revision: 2, parent_contract_id: "ctr_emp_nv001_1", status: "draft", effective_from: "2026-12-16", effective_to: null, signed_at: null, signature_provider: null, signature_ref: null, signer_name: null, document_file_id: null, terms_hash: `terms_NV001_appendix_${20_000_000}`, terms_summary: { base: "20000000", position: nv001.position_id, fte: "1", note: "Phụ lục điều chỉnh lương (dự thảo, chưa ký)" }, created_by: "usr_lan", created_at: vn("2026-12-01", "09:30"), version: 1 },
    { id: "ctr_emp_nv003_2", tenant_id: T, employment_id: "emp_nv003", contract_no: "HĐ-NV003-2026-GH", kind: "fixed_term", revision: 2, parent_contract_id: "ctr_emp_nv003_1", status: "draft", effective_from: "2026-12-27", effective_to: "2028-12-27", signed_at: null, signature_provider: null, signature_ref: null, signer_name: null, document_file_id: null, terms_hash: `terms_NV003_renew_${nv003.base}`, terms_summary: { base: String(nv003.base), position: nv003.position_id, fte: "1", note: "Gia hạn hợp đồng xác định thời hạn 24 tháng (giữ nguyên lương)" }, created_by: "usr_lan", created_at: vn("2026-11-27", "14:00"), version: 2 }
  ]);
  add("files", [
    { id: "file_ctr_nv001_scan", tenant_id: T, legal_entity_id: LE, owner_type: "contract_revision", owner_id: "ctr_emp_nv001_1", name: "HDLD_NV001_ban_quet.pdf", mime: "application/pdf", size_bytes: 482113, checksum: sha("file_ctr_nv001_scan"), classification: "restricted", retention_policy: "hr_contract_10y", storage_key: "demo/contracts/file_ctr_nv001_scan.pdf", scan_status: "clean", encrypted: true, expires_at: null, created_by: "usr_lan", created_at: vn("2023-03-06", "10:00") }
  ]);

  // ---------- phê duyệt G1 chờ / đã có ----------
  add("approval_requests", [
    approvalRow("apr_orgc_transfer_nv050", { kind: "org_change", subject_type: "org_change", subject_id: "orgc_transfer_nv050", subject_hash: transferHash, title: `Điều chuyển ${nv050.code} sang Kinh doanh Hà Nội từ 16/12/2026`, summary: "Đổi đơn vị, vị trí, quản lý trực tiếp và cost center theo hiệu lực", requested_by: "usr_lan", requested_for_employment_id: "emp_nv050", assignee_role: "ceo", state: "pending", due_at: vn("2026-12-10", "17:00"), created_at: vn("2026-12-01", "10:00") }),
    approvalRow("apr_obc_nv119_confirm", { kind: "onboarding_confirm", subject_type: "onboarding_case", subject_id: "obc_nv119", subject_version: 3, subject_hash: proposalHash({ case_id: "obc_nv119", version: 3, review: review119 }), title: "Xác nhận đạt thử việc NV119", summary: "Người phụ trách đề nghị xác nhận đạt; quyết định chính thức cần HR duyệt", requested_by: "usr_hung", requested_for_employment_id: "emp_nv119", assignee_role: "hr_ops", state: "pending", due_at: vn("2026-12-20", "17:00"), created_at: vn("2026-12-01", "11:00") }),
    approvalRow("apr_ctr_nv003_2", { kind: "contract", subject_type: "contract_revision", subject_id: "ctr_emp_nv003_2", subject_version: 2, subject_hash: proposalHash({ id: "ctr_emp_nv003_2", version: 2, terms_hash: `terms_NV003_renew_${nv003.base}`, effective_from: "2026-12-27", effective_to: "2028-12-27" }), title: "Gia hạn hợp đồng NV003 từ 27/12/2026", summary: "Hợp đồng xác định thời hạn 24 tháng, giữ nguyên điều khoản lương", requested_by: "usr_lan", requested_for_employment_id: "emp_nv003", assignee_role: "final_approver", state: "pending", due_at: vn("2026-12-20", "17:00"), created_at: vn("2026-11-27", "14:05") }),
    approvalRow("apr_ofc_nv122_final", { kind: "offboarding", subject_type: "offboarding_case", subject_id: "ofc_nv122", subject_version: 4, subject_hash: proposalHash({ case_id: "ofc_nv122", version: 4 }), title: "Quyết toán nghỉ việc NV122", summary: "Khoản thu hồi tạm ứng xác định; kỳ lương 11 xử lý net âm theo blocker", requested_by: "usr_lan", requested_for_employment_id: "emp_nv122", assignee_role: "final_approver", state: "approved", created_at: vn("2026-11-29", "10:00") })
  ]);
  add("approval_decisions", [
    { id: "apd_apr_ofc_nv122_final", tenant_id: T, request_id: "apr_ofc_nv122_final", decided_by: "usr_hung", decision: "approved", reason: null, subject_hash: proposalHash({ case_id: "ofc_nv122", version: 4 }), delegated_from: null, decided_at: vn("2026-11-30", "10:00") }
  ]);
  return out;
}
