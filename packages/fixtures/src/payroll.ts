/**
 * Bảng lương minh hoạ tính bằng chính engine xác định:
 * - Kỳ 10/2026 (regular) đã khoá, đã chi đủ, phiếu lương đã phát; NV001 = fixture vàng (gross 20tr, net 17.979.500).
 * - Kỳ ngoài chu kỳ "Hoa hồng quý III": 10 người × thực lĩnh 10tr; lô chi 8 đã chi, 1 thất bại, 1 chưa rõ (T076, T081).
 * - Kỳ 11/2026 (regular) đã tính thử trên bảng công chưa khoá, đang chờ kiểm tra; có blocker net âm và cảnh báo biến động.
 * Rule pack thuế/BH là dữ liệu minh hoạ CHƯA được chuyên viên xác minh (verified = false).
 */
import { aggregateRun, assemblePayrollInput, beneficiaryHash, calculatePayroll, D, dstr, proposalHash, runHash, totalsHash, type CalcResult, type RulePackRow, type PolicyRow, type StatutoryRow } from "@taki/domain";
import { BETA, LE, LE_BETA, T, type Emp } from "./world";
import type { TimeModel } from "./time";
import { int, rng, shortHash, token, vn, type Row } from "./util";

export const RULE_PACK_DATA_H2 = {
  pit: {
    personal_relief: "15500000",
    dependant_relief: "6200000",
    brackets: [
      { upto: "10000000", rate: "0.05" },
      { upto: "30000000", rate: "0.10" },
      { upto: "60000000", rate: "0.20" },
      { upto: "100000000", rate: "0.30" },
      { upto: null, rate: "0.35" }
    ],
    non_resident_rate: "0.20",
    ot_premium_exempt: true
  },
  insurance: {
    employee: [{ code: "BHXH", label: "BHXH", rate: "0.08" }, { code: "BHYT", label: "BHYT", rate: "0.015" }, { code: "BHTN", label: "BHTN", rate: "0.01" }],
    employer: [{ code: "BHXH", label: "BHXH (gồm quỹ TNLĐ-BNN)", rate: "0.175" }, { code: "BHYT", label: "BHYT", rate: "0.03" }, { code: "BHTN", label: "BHTN", rate: "0.01" }],
    base_cap: "46800000",
    base_floor: null
  },
  overtime: { weekday: "1.5", weekend: "2", holiday: "3", night_premium: "0.3", night_ot_extra: "0.2" }
};

export const RULE_PACK_DATA_H1 = {
  ...RULE_PACK_DATA_H2,
  pit: {
    ...RULE_PACK_DATA_H2.pit,
    brackets: [
      { upto: "5000000", rate: "0.05" }, { upto: "10000000", rate: "0.10" }, { upto: "18000000", rate: "0.15" }, { upto: "32000000", rate: "0.20" },
      { upto: "52000000", rate: "0.25" }, { upto: "80000000", rate: "0.30" }, { upto: null, rate: "0.35" }
    ]
  }
};

const SOURCES = [
  { ref: "R03", title: "Cách tính thuế TNCN từ tiền lương, tiền công (Cổng Chính phủ)", url: "https://xaydungchinhsach.chinhphu.vn/cach-tinh-thue-thu-nhap-ca-nhan-tu-tien-luong-tien-cong-119260623094516526.htm", checked_at: "2026-11-22" },
  { ref: "R04", title: "Luật 109/2025/QH15 (metadata hiệu lực 01/07/2026)", url: "https://vanban.chinhphu.vn/?classid=1&docid=216495&pageid=27160&typegroupid=3", checked_at: "2026-11-22" },
  { ref: "R05", title: "Luật BHXH 41/2024/QH15 (metadata)", url: "https://vanban.chinhphu.vn/?classid=1&docid=211199&orggroupid=1&pageid=27160", checked_at: "2026-11-22" },
  { ref: "R06", title: "Nghị định 293/2025/NĐ-CP lương tối thiểu", url: "https://chinhphu.vn/?docid=215832&pageid=27160", checked_at: "2026-11-22" }
];

export const RULE_PACKS: RulePackRow[] = [
  { id: "rp_vn_2026_h1", revision: 1, status: "retired", verified: false, jurisdiction: "VN", effective_from: "2026-01-01", effective_to: "2026-07-01", basis: "payment_date", data: RULE_PACK_DATA_H1 },
  { id: "rp_vn_2026_h2", revision: 2, status: "reviewed", verified: false, jurisdiction: "VN", effective_from: "2026-07-01", effective_to: null, basis: "payment_date", data: RULE_PACK_DATA_H2 }
];

export const POLICY: PolicyRow = { id: "pol_monthly_1", revision: 1, strategy: "monthly_calendar", divisor_days: null, minutes_per_day: 480, rounding: { stage: "line", unit: "1", mode: "half_up" }, ot_base: "base_only" };

function statutoryOf(e: Emp): StatutoryRow {
  return {
    resident: true,
    dependants: e.dependants,
    insurance_mode: e.insurance_mode,
    confirmed_ins_employee: e.insurance_mode === "confirmed_amount" ? "1890000" : null,
    confirmed_ins_employer: e.insurance_mode === "confirmed_amount" ? "3870000" : null,
    insurance_na_reason: e.insurance_mode === "not_applicable" ? "Hợp đồng thực tập (minh hoạ)" : null,
    pit_mode: e.pit_mode,
    pit_flat_rate: e.pit_mode === "flat" ? "0.10" : null
  };
}

function compOf(e: Emp) {
  const changes = e.comp_changes ?? [];
  const rows = [{ id: `comp_${e.employment_id}_1`, pay_basis: "monthly" as const, base_amount: String(e.base), allowances: e.allowances, valid_from: e.hire_date, valid_to: changes[0]?.from ?? null, status: changes.length ? "superseded" : "active" }];
  changes.forEach((c, i) => rows.push({ id: `comp_${e.employment_id}_${i + 2}`, pay_basis: "monthly", base_amount: String(c.base), allowances: e.allowances, valid_from: c.from, valid_to: changes[i + 1]?.from ?? null, status: "active" }));
  return rows;
}

interface Earning { id: string; employment_id: string; period: string; code: string; label: string; category: "bonus" | "commission" | "reimbursement" | "deduction" | "advance_recovery" | "adjustment"; amount: string; taxable: boolean; insurable: boolean; state: string; source_ref: string; scheme_id: string | null; run?: string }

export function buildPayroll(emps: Emp[], time: TimeModel): Record<string, Row[]> {
  const r = rng(4242);
  const tables: Record<string, Row[]> = {};
  const add = (t: string, rows: Row[]) => (tables[t] ??= []).push(...rows);
  const taki = emps.filter((e) => e.entity === LE && e.status !== "prehire");
  const byCode = new Map(taki.map((e) => [e.code, e]));

  add("pay_groups", [
    { id: "pg_main", tenant_id: T, legal_entity_id: LE, code: "MAIN", name: "Lương tháng TAKI DEMO", frequency: "monthly", population_rule: { legal_entity_id: LE, employment_types: ["full_time", "part_time", "intern"] }, payment_day: 5, policy_id: POLICY.id, status: "active" },
    { id: "pg_lab", tenant_id: T, legal_entity_id: "le_lab", code: "LAB", name: "Lương tháng TAKI LAB", frequency: "monthly", population_rule: { legal_entity_id: "le_lab" }, payment_day: 5, policy_id: POLICY.id, status: "active" },
    { id: "pg_beta", tenant_id: BETA, legal_entity_id: LE_BETA, code: "BETA", name: "Lương tháng Beta", frequency: "monthly", population_rule: {}, payment_day: 5, policy_id: "pol_beta_1", status: "active" }
  ]);
  const catalog = [
    { code: "BASE", label: "Lương cơ bản", classification: "earning", taxable: true, insurable: true },
    { code: "ALW_MEAL", label: "Phụ cấp ăn ca", classification: "earning", taxable: false, insurable: false },
    { code: "ALW_PHONE", label: "Phụ cấp điện thoại", classification: "earning", taxable: true, insurable: false },
    { code: "ALW_RESP", label: "Phụ cấp trách nhiệm", classification: "earning", taxable: true, insurable: true },
    { code: "ALW_SHIFT", label: "Phụ cấp ca", classification: "earning", taxable: true, insurable: false },
    { code: "OT", label: "Làm thêm giờ", classification: "earning", taxable: "phần giờ thường", insurable: false },
    { code: "COMMISSION", label: "Hoa hồng", classification: "variable", taxable: true, insurable: false },
    { code: "BONUS", label: "Thưởng", classification: "variable", taxable: true, insurable: false },
    { code: "REIMB", label: "Hoàn ứng chi phí", classification: "reimbursement", taxable: false, insurable: false },
    { code: "ADV_RECOVERY", label: "Thu hồi tạm ứng", classification: "deduction", taxable: false, insurable: false }
  ];
  add("pay_policies", [
    { id: POLICY.id, tenant_id: T, legal_entity_id: LE, code: "MONTHLY", name: "Lương tháng theo lịch công chuẩn của kỳ", revision: 1, strategy: "monthly_calendar", divisor_days: null, minutes_per_day: 480, rounding: POLICY.rounding, ot_base: "base_only", component_catalog: catalog, status: "active", approved_hash: `pol:${shortHash(catalog)}`, approved_by: "usr_hung", valid_from: "2026-01-01", valid_to: null, created_by: "usr_trang", created_at: vn("2025-12-15"), version: 3 },
    { id: "pol_monthly_2", tenant_id: T, legal_entity_id: LE, code: "MONTHLY", name: "Dự thảo: chia ngày cố định 26 (chỉ để so sánh, chưa duyệt)", revision: 2, strategy: "monthly_fixed_divisor", divisor_days: "26", minutes_per_day: 480, rounding: POLICY.rounding, ot_base: "base_only", component_catalog: catalog, status: "draft", approved_hash: null, approved_by: null, valid_from: "2027-01-01", valid_to: null, created_by: "usr_trang", created_at: vn("2026-11-20"), version: 1 },
    { id: "pol_beta_1", tenant_id: BETA, legal_entity_id: LE_BETA, code: "MONTHLY", name: "Lương tháng Beta", revision: 1, strategy: "monthly_calendar", divisor_days: null, minutes_per_day: 480, rounding: POLICY.rounding, ot_base: "base_only", component_catalog: [], status: "active", approved_hash: "pol:beta", approved_by: "usr_thanh", valid_from: "2026-01-01", valid_to: null, created_by: "usr_thanh", created_at: vn("2025-12-15"), version: 1 }
  ]);
  const rp = (tid: string, x: RulePackRow, extra: Row = {}) => ({ id: x.id, tenant_id: tid, jurisdiction: "VN", code: "VN_PIT_SI", name: x.id.endsWith("h1") ? "Thuế TNCN và BH bắt buộc 6 tháng đầu 2026 (minh hoạ)" : "Thuế TNCN và BH bắt buộc từ 01/07/2026 (minh hoạ, chờ xác minh)", revision: x.id.endsWith("h1") ? 1 : 2, status: x.status, verified: false, demo_only: true, effective_from: x.effective_from, effective_to: x.effective_to, basis: x.basis, data: x.data, sources: SOURCES, subject_scope: { residency: "resident", contract: ["full_time", "part_time"], note: "Người cư trú có HĐLĐ từ 3 tháng; đối tượng khác cần profile riêng" }, regression_cases: [{ name: "Fixture NV001", taxable_income: "2610000", expected_pit: "130500" }, { name: "Thu nhập tính thuế 45tr", taxable_income: "45000000", expected_pit: x.id.endsWith("h1") ? "8000000" : "5500000" }], validation_result: { passed: 2, failed: 0, ran_at: "2026-11-22T03:00:00Z", note: "Chỉ kiểm tra số học, không phải xác minh pháp lý" }, created_by: "usr_trang", reviewed_by: x.status === "reviewed" ? "usr_minh" : null, reviewed_at: x.status === "reviewed" ? vn("2026-06-25") : null, activated_by: null, activated_at: null, created_at: vn(x.effective_from), version: 1, ...extra });
  add("rule_packs", [
    { ...rp(T, RULE_PACKS[0]), code: "VN_PIT_SI", revision: 1 },
    { ...rp(T, RULE_PACKS[1]), code: "VN_PIT_SI", revision: 2 },
    { id: "rp_vn_2027_draft", tenant_id: T, jurisdiction: "VN", code: "VN_PIT_SI", name: "Dự thảo cập nhật lương cơ sở và trần đóng BH 2027 (cần xem xét)", revision: 3, status: "needs_review", verified: false, demo_only: true, effective_from: "2027-01-01", effective_to: null, basis: "payment_date", data: { ...RULE_PACK_DATA_H2, insurance: { ...RULE_PACK_DATA_H2.insurance, base_cap: null } }, sources: [], subject_scope: {}, regression_cases: [], validation_result: { passed: 0, failed: 1, ran_at: "2026-12-01T02:00:00Z", note: "Thiếu nguồn cho trần đóng BH; chưa có văn bản chính thức được chọn" }, created_by: "usr_trang", reviewed_by: null, reviewed_at: null, activated_by: null, activated_at: null, created_at: vn("2026-12-01"), version: 1 },
    { ...rp(BETA, RULE_PACKS[1]), id: "rp_beta_2026", code: "VN_PIT_SI", revision: 1 }
  ]);

  // ---------- khoản biến đổi ----------
  add("variable_pay_schemes", [
    { id: "vps_commission", tenant_id: T, legal_entity_id: LE, code: "COMM_SALES", name: "Hoa hồng doanh thu đã thu (Kinh doanh)", kind: "commission", revision: 2, rules: { basis: "collected_revenue", rate: "0.03", clawback: "Đơn hoàn trả trừ theo giao dịch gốc, không trừ hai lần", source: "CRM (giả lập)" }, cap: "30000000", source: "Quy chế hoa hồng 2026 v2 (minh hoạ)", status: "active", valid_from: "2026-07-01", valid_to: null, created_at: vn("2026-06-20"), version: 1 },
    { id: "vps_kpi", tenant_id: T, legal_entity_id: LE, code: "KPI_BONUS", name: "Thưởng KPI theo scorecard chốt", kind: "kpi_bonus", revision: 1, rules: { basis: "final_score", threshold: "90", formula: "base × tỷ lệ theo bậc điểm; chỉ từ scorecard final, không từ điểm tạm tính" }, cap: "20000000", source: "Quy chế thưởng KPI 2026 (minh hoạ)", status: "active", valid_from: "2026-01-01", valid_to: null, created_at: vn("2025-12-20"), version: 1 },
    { id: "vps_q3", tenant_id: T, legal_entity_id: LE, code: "COMM_Q3", name: "Hoa hồng vượt chỉ tiêu quý III", kind: "commission", revision: 1, rules: { basis: "collected_revenue_q3" }, cap: null, source: "Quyết định chi hoa hồng quý III (minh hoạ)", status: "active", valid_from: "2026-07-01", valid_to: "2026-10-01", created_at: vn("2026-10-10"), version: 1 }
  ]);
  const earnings: Earning[] = [];
  const sales = taki.filter((e) => e.unit_id.startsWith("u_sales"));
  for (const e of sales) {
    if (e.code !== "NV001") earnings.push({ id: `ee_comm_${e.code}_10`, employment_id: e.employment_id, period: "2026-10", code: "COMMISSION", label: "Hoa hồng tháng 10 (doanh thu đã thu)", category: "commission", amount: String(int(r, 5, 40) * 100_000), taxable: true, insurable: false, state: "approved", source_ref: `crm:collected:${e.code}:2026-10`, scheme_id: "vps_commission", run: "run_2026_10_reg_1" });
    if (e.status !== "ended" || e.code === "NV121") earnings.push({ id: `ee_comm_${e.code}_11`, employment_id: e.employment_id, period: "2026-11", code: "COMMISSION", label: "Hoa hồng tháng 11 (doanh thu đã thu)", category: "commission", amount: String((e.code === "NV007" || e.code === "NV026" ? int(r, 120, 160) : int(r, 5, 45)) * 100_000), taxable: true, insurable: false, state: "approved", source_ref: `crm:collected:${e.code}:2026-11`, scheme_id: "vps_commission" });
  }
  earnings.push({ id: "ee_bonus_NV001_10", employment_id: "emp_nv001", period: "2026-10", code: "BONUS", label: "Thưởng đã duyệt", category: "bonus", amount: "1000000", taxable: true, insurable: false, state: "approved", source_ref: "decision:bonus:2026-10:NV001", scheme_id: null, run: "run_2026_10_reg_1" });
  // Thưởng KPI tháng 11 Marketing: đã phát sinh nhưng chưa duyệt → không vào bảng lương (T072)
  for (const e of taki.filter((x) => x.unit_id === "u_mkt" && x.type === "full_time").slice(0, 8)) earnings.push({ id: `ee_kpi_${e.code}_11`, employment_id: e.employment_id, period: "2026-11", code: "BONUS_KPI", label: "Thưởng KPI tháng 11 (chờ duyệt)", category: "bonus", amount: String(int(r, 10, 30) * 100_000), taxable: true, insurable: false, state: "earned", source_ref: `scorecard:${e.code}:2026-11`, scheme_id: "vps_kpi" });
  // Hoàn ứng công tác phí (không chịu thuế, không là lương)
  for (const code of ["NV020", "NV021", "NV022", "NV005"]) earnings.push({ id: `ee_reimb_${code}_11`, employment_id: byCode.get(code)!.employment_id, period: "2026-11", code: "REIMB", label: "Hoàn ứng công tác phí", category: "reimbursement", amount: String(int(r, 3, 15) * 100_000), taxable: false, insurable: false, state: "approved", source_ref: `expense:${code}:2026-11`, scheme_id: null });
  // Thu hồi tạm ứng của người nghỉ việc lớn hơn lương kỳ cuối → net âm (T058)
  earnings.push({ id: "ee_adv_NV122_11", employment_id: "emp_nv122", period: "2026-11", code: "ADV_RECOVERY", label: "Thu hồi tạm ứng (theo cam kết ký 03/2026)", category: "advance_recovery", amount: "12000000", taxable: false, insurable: false, state: "approved", source_ref: "advance:NV122:2026-03", scheme_id: null });
  // Hoa hồng quý III: 10 người Kinh doanh HN, gross-up minh hoạ 11.111.111 → khấu trừ 10% → thực lĩnh 10.000.000
  const q3 = ["NV003", "NV004", "NV006", "NV007", "NV008", "NV009", "NV011", "NV013", "NV016", "NV017"];
  for (const code of q3) earnings.push({ id: `ee_q3_${code}`, employment_id: byCode.get(code)!.employment_id, period: "2026-11", code: "COMM_Q3", label: "Hoa hồng vượt chỉ tiêu quý III", category: "commission", amount: "11111111", taxable: true, insurable: false, state: "approved", source_ref: `crm:q3:${code}`, scheme_id: "vps_q3", run: "run_2026_11_q3_1" });

  // ---------- tính các kỳ ----------
  const calcRows: Row[] = [];
  const lineRows: Row[] = [];
  const issueRows: Row[] = [];
  const results: Record<string, CalcResult[]> = {};
  const runs: Row[] = [];
  const calcRun = (run: { id: string; period: string; type: "regular" | "off_cycle"; from: string; to: string; payment: string; snapshot: { id: string; locked: boolean; rows: Map<string, { days: unknown[] }> } | null; population: Emp[]; earningsFilter: (x: Earning) => boolean; scope: "full" | "variable_only"; statutoryOverride?: Partial<StatutoryRow>; calculated_at: string }) => {
    const out: CalcResult[] = [];
    const rule = RULE_PACKS[1];
    for (const e of run.population) {
      const snapRow = run.snapshot?.rows.get(e.employment_id);
      const input = assemblePayrollInput({
        employment: { id: e.employment_id, employee_code: e.code },
        period: { from: run.from, to: run.to, payment_date: run.payment },
        calc_mode: "demo",
        policy: POLICY,
        rule_pack: rule,
        comp: compOf(e),
        statutory: { ...statutoryOf(e), ...(run.statutoryOverride ?? {}) },
        snapshot: { id: run.snapshot?.id ?? null, locked: run.snapshot?.locked ?? false, days: (snapRow?.days ?? []) as never },
        // khoản đã chi ở kỳ này được đọc với trạng thái lúc tính (approved); khoản chưa duyệt giữ nguyên để engine loại (T072)
        earnings: earnings.filter((x) => x.employment_id === e.employment_id && run.earningsFilter(x)).map((x) => ({ ...x, state: x.run ? "approved" : x.state })),
        calc_scope: run.scope
      });
      const res = calculatePayroll(input);
      out.push(res);
      const calcId = `pc_${run.id}_${e.code.toLowerCase()}`;
      calcRows.push({ id: calcId, tenant_id: T, run_id: run.id, employment_id: e.employment_id, employee_code: e.code, input_hash: res.input_hash, output_hash: res.output_hash, engine_version: res.engine_version, input_manifest: { snapshot_id: input.time_source.snapshot_id, snapshot_locked: input.time_source.locked, comp_ids: input.comp_segments.map((c) => c.id), earning_ids: input.variable_items.map((v) => v.id), rule_pack: `${rule.id}@${rule.revision}`, policy: `${POLICY.id}@${POLICY.revision}`, statutory: `stp_${e.employment_id}_1`, calc_scope: run.scope, statutory_override: run.statutoryOverride ?? null }, totals: res.totals, issues: res.issues, demo_unverified: res.demo_unverified, created_at: run.calculated_at });
      for (const l of res.lines) lineRows.push({ id: `pcl_${calcId}_${l.seq}`, tenant_id: T, calculation_id: calcId, seq: l.seq, code: l.code, label: l.label, category: l.category, amount: l.amount, raw: l.raw, formula: l.formula, inputs: l.inputs, taxable: l.taxable, insurable: l.insurable, source_refs: l.source_refs, segment: l.segment ?? null });
    }
    results[run.id] = out;
    return out;
  };

  const octPop = taki.filter((e) => e.hire_date < "2026-11-01" && (!e.last_work_date || e.last_work_date >= "2026-10-01"));
  const novPop = taki.filter((e) => e.hire_date < "2026-12-01" && (!e.last_work_date || e.last_work_date >= "2026-11-01"));
  const octRes = calcRun({ id: "run_2026_10_reg_1", period: "2026-10", type: "regular", from: "2026-10-01", to: "2026-11-01", payment: "2026-11-05", snapshot: { id: time.snapshots.oct.id, locked: true, rows: time.snapshots.oct.rows }, population: octPop, earningsFilter: (x) => x.period === "2026-10", scope: "full", calculated_at: vn("2026-11-03", "11:00") });
  const q3Pop = q3.map((c) => byCode.get(c)!);
  const q3Res = calcRun({ id: "run_2026_11_q3_1", period: "2026-11", type: "off_cycle", from: "2026-11-01", to: "2026-12-01", payment: "2026-11-25", snapshot: null, population: q3Pop, earningsFilter: (x) => x.code === "COMM_Q3", scope: "variable_only", statutoryOverride: { insurance_mode: "not_applicable", insurance_na_reason: "Hoa hồng không thuộc tiền lương đóng BH (minh hoạ, cần xác nhận)", pit_mode: "flat", pit_flat_rate: "0.10" }, calculated_at: vn("2026-11-20", "15:00") });
  const novRes = calcRun({ id: "run_2026_11_reg_1", period: "2026-11", type: "regular", from: "2026-11-01", to: "2026-12-01", payment: "2026-12-10", snapshot: { id: time.snapshots.nov.id, locked: false, rows: time.snapshots.nov.rows }, population: novPop, earningsFilter: (x) => x.period === "2026-11" && x.code !== "COMM_Q3", scope: "full", calculated_at: vn("2026-12-01", "16:00") });

  const benefOf = (e: Emp) => ({ employment_id: e.employment_id, beneficiary_version_id: `ben_${e.employment_id}_1`, token: tokenFor(e) });
  const tokenFor = (e: Emp) => `tok_acct_${e.employment_id}`;
  void tokenFor;
  const mkRun = (id: string, p: { period: string; type: string; title: string; status: string; from: string; to: string; payment: string; snapshot: string | null; locked: boolean; res: CalcResult[]; maker: string; checker: string | null; approver: string | null; calculated: string; checked: string | null; approved: string | null; lockedAt: string | null; pop: Emp[] }) => {
    const totals = aggregateRun(p.res);
    const rh = runHash({ run_id: id, version: 1, results: p.res, totals, rule_pack_versions: ["rp_vn_2026_h2@2"], policy_version: `${POLICY.id}@1`, snapshot_id: p.snapshot });
    const bh = beneficiaryHash(p.pop.map(benefOf));
    runs.push({ id, tenant_id: T, legal_entity_id: LE, pay_group_id: "pg_main", period: p.period, run_type: p.type, version: 1, title: p.title, status: p.status, earning_from: p.from, earning_to: prevDay(p.to), payment_date: p.payment, time_snapshot_id: p.snapshot, time_snapshot_locked: p.locked, policy_id: POLICY.id, rule_pack_ids: ["rp_vn_2026_h2"], population: p.pop.map((e) => e.employment_id), input_manifest: { snapshot: p.snapshot, policy: `${POLICY.id}@1`, rule_packs: ["rp_vn_2026_h2@2"], calc_scope: p.type === "off_cycle" ? "variable_only" : "full" }, input_hash: `in:${shortHash(p.res.map((x) => x.input_hash), 32)}`, run_hash: rh, beneficiary_hash: bh, totals, engine_version: "people-payroll-engine@1.0.0", calc_mode: "demo", superseded_by: null, maker_id: p.maker, checker_id: p.checker, approver_id: p.approver, calculated_at: p.calculated, checked_at: p.checked, approved_at: p.approved, locked_at: p.lockedAt, created_at: p.calculated, updated_at: p.lockedAt ?? p.approved ?? p.checked ?? p.calculated });
    return { totals, rh, bh };
  };
  const oct = mkRun("run_2026_10_reg_1", { period: "2026-10", type: "regular", title: "Lương tháng 10/2026", status: "locked", from: "2026-10-01", to: "2026-11-01", payment: "2026-11-05", snapshot: time.snapshots.oct.id, locked: true, res: octRes, maker: "usr_trang", checker: "usr_minh", approver: "usr_hung", calculated: vn("2026-11-03", "11:00"), checked: vn("2026-11-03", "14:00"), approved: vn("2026-11-03", "16:30"), lockedAt: vn("2026-11-03", "16:45"), pop: octPop });
  const q3r = mkRun("run_2026_11_q3_1", { period: "2026-11", type: "off_cycle", title: "Hoa hồng vượt chỉ tiêu quý III/2026", status: "locked", from: "2026-11-01", to: "2026-12-01", payment: "2026-11-25", snapshot: null, locked: false, res: q3Res, maker: "usr_trang", checker: "usr_minh", approver: "usr_hung", calculated: vn("2026-11-20", "15:00"), checked: vn("2026-11-21", "10:00"), approved: vn("2026-11-24", "09:00"), lockedAt: vn("2026-11-24", "09:10"), pop: q3Pop });
  const nov = mkRun("run_2026_11_reg_1", { period: "2026-11", type: "regular", title: "Lương tháng 11/2026", status: "calculated", from: "2026-11-01", to: "2026-12-01", payment: "2026-12-10", snapshot: time.snapshots.nov.id, locked: false, res: novRes, maker: "usr_trang", checker: null, approver: null, calculated: vn("2026-12-01", "16:00"), checked: null, approved: null, lockedAt: null, pop: novPop });
  add("payroll_runs", runs);
  add("payroll_calculations", calcRows);
  add("payroll_calc_lines", lineRows);

  // Vấn đề của kỳ 11: cấp kỳ + từng người (blocker net âm, cảnh báo biến động > 30% so với kỳ 10)
  const prevNet = new Map(octRes.map((x) => [x.employment_id, x.totals.net]));
  issueRows.push({ id: "pi_nov_preview", tenant_id: T, run_id: "run_2026_11_reg_1", calculation_id: null, employment_id: null, severity: "warning", code: "TIMESHEET_PREVIEW", message: "Tính thử trên bảng công tháng 11 chưa khoá (còn 8 ngoại lệ). Cần khoá bảng công và tính lại trước khi duyệt.", status: "open", waivable: false, resolution: null, resolved_by: null, resolved_at: null, created_at: vn("2026-12-01", "16:00"), version: 1 });
  issueRows.push({ id: "pi_nov_rulepack", tenant_id: T, run_id: "run_2026_11_reg_1", calculation_id: null, employment_id: null, severity: "warning", code: "RULE_PACK_UNVERIFIED", message: "Rule pack thuế/BH rp_vn_2026_h2 chưa được chuyên viên xác minh; kết quả chỉ để minh hoạ.", status: "open", waivable: false, resolution: null, resolved_by: null, resolved_at: null, created_at: vn("2026-12-01", "16:00"), version: 1 });
  for (const res of novRes) {
    const calcId = `pc_run_2026_11_reg_1_${res.employee_code.toLowerCase()}`;
    for (const i of res.issues.filter((x) => x.severity === "blocker")) issueRows.push({ id: `pi_${calcId}_${i.code.toLowerCase()}`, tenant_id: T, run_id: "run_2026_11_reg_1", calculation_id: calcId, employment_id: res.employment_id, severity: "blocker", code: i.code, message: i.message, status: "open", waivable: false, resolution: null, resolved_by: null, resolved_at: null, created_at: vn("2026-12-01", "16:00"), version: 1 });
    const prev = prevNet.get(res.employment_id);
    if (prev && D(prev).gt(0)) {
      const delta = D(res.totals.net).minus(prev).div(prev);
      if (delta.abs().gt(0.3)) issueRows.push({ id: `pi_${calcId}_variance`, tenant_id: T, run_id: "run_2026_11_reg_1", calculation_id: calcId, employment_id: res.employment_id, severity: "warning", code: "VARIANCE_HIGH", message: `Thực lĩnh thay đổi ${delta.mul(100).toDecimalPlaces(1).toFixed()}% so với kỳ 10 (cần xem trace: hoa hồng, công, thay lương)`, status: "open", waivable: true, resolution: null, resolved_by: null, resolved_at: null, created_at: vn("2026-12-01", "16:00"), version: 1 });
    }
    if (D(res.totals.paid_minutes).lt(D(res.totals.standard_minutes)) && Number(time.snapshots.nov.rows.get(res.employment_id)?.days.reduce((a, d) => a + (d.unpaid ?? 0), 0) ?? 0) > 0) {
      // phút chưa giải trình làm giảm lương tạm tính: cảnh báo để C&B không chốt trước khi xử lý ngoại lệ
    }
  }
  add("payroll_issues", issueRows);

  // ---------- earning events (trạng thái sau cùng) ----------
  add("earning_events", earnings.map((x) => ({ id: x.id, tenant_id: T, employment_id: x.employment_id, scheme_id: x.scheme_id, period: x.period, code: x.code, label: x.label, category: x.category, source_ref: x.source_ref, amount: x.amount, currency: "VND", state: x.run ? "paid" : x.state, taxable: x.taxable, insurable: x.insurable, attribution_version: 1, reverses_id: null, approved_by: x.state === "approved" ? "usr_hung" : null, approved_at: x.state === "approved" ? vn(x.period === "2026-10" ? "2026-10-31" : "2026-11-30", "17:00") : null, payroll_run_id: x.run ?? null, created_at: vn(x.period === "2026-10" ? "2026-10-31" : "2026-11-30", "10:00"), version: 1 })));

  // ---------- phê duyệt ----------
  const approvals: Row[] = [];
  const decisions: Row[] = [];
  const mkApproval = (id: string, a: Row, decs: { by: string; decision: "approved" | "rejected"; at: string; stage?: string }[] = []) => {
    approvals.push({ tenant_id: T, legal_entity_id: LE, subject_version: 1, beneficiary_hash: null, totals_hash: null, summary: null, scope: { legal_entity_id: LE }, requested_for_employment_id: null, assignee_id: null, stage: "approve", due_at: null, expires_at: null, created_at: a.created_at, updated_at: a.created_at, version: 1, ...a, id });
    decs.forEach((d) => decisions.push({ id: `apd_${id}`, tenant_id: T, request_id: id, decided_by: d.by, decision: d.decision, reason: null, subject_hash: a.subject_hash, delegated_from: null, decided_at: d.at }));
  };
  mkApproval("apr_run_10_check", { kind: "payroll_check", subject_type: "payroll_run", subject_id: "run_2026_10_reg_1", subject_hash: oct.rh, beneficiary_hash: oct.bh, totals_hash: totalsHash(oct.totals as never), title: "Kiểm tra bảng lương tháng 10/2026", requested_by: "usr_trang", assignee_role: "checker", stage: "check", state: "approved", created_at: vn("2026-11-03", "11:05") }, [{ by: "usr_minh", decision: "approved", at: vn("2026-11-03", "14:00") }]);
  mkApproval("apr_run_10_approve", { kind: "payroll_approve", subject_type: "payroll_run", subject_id: "run_2026_10_reg_1", subject_hash: oct.rh, beneficiary_hash: oct.bh, totals_hash: totalsHash(oct.totals as never), title: "Duyệt bảng lương tháng 10/2026", requested_by: "usr_minh", assignee_role: "final_approver", state: "approved", expires_at: vn("2026-11-10", "23:59"), created_at: vn("2026-11-03", "14:01") }, [{ by: "usr_hung", decision: "approved", at: vn("2026-11-03", "16:30") }]);
  mkApproval("apr_run_q3_check", { kind: "payroll_check", subject_type: "payroll_run", subject_id: "run_2026_11_q3_1", subject_hash: q3r.rh, beneficiary_hash: q3r.bh, totals_hash: totalsHash(q3r.totals as never), title: "Kiểm tra kỳ hoa hồng quý III", requested_by: "usr_trang", assignee_role: "checker", stage: "check", state: "approved", created_at: vn("2026-11-20", "15:05") }, [{ by: "usr_minh", decision: "approved", at: vn("2026-11-21", "10:00") }]);
  mkApproval("apr_run_q3_approve", { kind: "payroll_approve", subject_type: "payroll_run", subject_id: "run_2026_11_q3_1", subject_hash: q3r.rh, beneficiary_hash: q3r.bh, totals_hash: totalsHash(q3r.totals as never), title: "Duyệt kỳ hoa hồng quý III", requested_by: "usr_minh", assignee_role: "final_approver", state: "approved", expires_at: vn("2026-12-01", "23:59"), created_at: vn("2026-11-21", "10:01") }, [{ by: "usr_hung", decision: "approved", at: vn("2026-11-24", "09:00") }]);
  mkApproval("apr_run_11_check", { kind: "payroll_check", subject_type: "payroll_run", subject_id: "run_2026_11_reg_1", subject_hash: nov.rh, beneficiary_hash: nov.bh, totals_hash: totalsHash(nov.totals as never), title: "Kiểm tra bảng lương tháng 11/2026", summary: "Đã tính thử trên bảng công chưa khoá; còn blocker và cảnh báo cần rà soát", requested_by: "usr_trang", assignee_role: "checker", stage: "check", state: "pending", due_at: vn("2026-12-05", "17:00"), created_at: vn("2026-12-01", "16:05") });
  // Sửa công chờ duyệt (5), đơn nghỉ (3), OT (1), thay đổi lương (1)
  const timeTables = time.tables;
  for (const c of (timeTables.time_corrections ?? []).filter((x) => x.status === "proposed")) {
    const e = taki.find((x) => x.employment_id === c.employment_id)!;
    const mgr = e.unit_id === "u_sales_hn" ? { role: "manager", id: "usr_nam" } : e.unit_id === "u_mkt" ? { role: "manager", id: "usr_my" } : { role: "hr_ops", id: null };
    mkApproval(`apr_${c.id}`, { kind: "time_correction", subject_type: "time_correction", subject_id: c.id, subject_hash: c.proposal_hash, title: `Sửa công ${e.code} ngày ${String(c.business_date).split("-").reverse().join("/")}`, summary: String(c.reason), requested_by: String(c.created_by), requested_for_employment_id: e.employment_id, assignee_role: mgr.role, assignee_id: mgr.id, state: "pending", due_at: vn("2026-12-03", "17:00"), created_at: c.created_at });
  }
  for (const l of (timeTables.leave_requests ?? []).filter((x) => x.status === "submitted")) {
    const e = taki.find((x) => x.employment_id === l.employment_id)!;
    mkApproval(`apr_${l.id}`, { kind: "leave", subject_type: "leave_request", subject_id: l.id, subject_hash: proposalHash({ id: l.id, start: l.start_at, end: l.end_at, minutes: l.minutes, revision: 1 }), title: `Nghỉ phép năm ${e.code} (${Number(l.minutes) / 480} ngày)`, requested_by: String(l.created_by), requested_for_employment_id: e.employment_id, assignee_role: "manager", assignee_id: e.unit_id === "u_mkt" ? "usr_my" : "usr_nam", state: "pending", due_at: vn("2026-12-04", "17:00"), created_at: l.created_at });
  }
  mkApproval("apr_ot_nv110_1205", { kind: "overtime", subject_type: "overtime_request", subject_id: "ot_nv110_1205", subject_hash: proposalHash({ id: "ot_nv110_1205", minutes: 240 }), title: "Làm thêm giờ thứ Bảy 05/12 (NV110, 240 phút)", requested_by: "usr_lan", requested_for_employment_id: "emp_nv110", assignee_role: "hr_ops", state: "pending", due_at: vn("2026-12-04", "12:00"), created_at: vn("2026-12-01", "14:00") });
  add("compensation_revisions", [{ id: "comp_emp_nv037_2", tenant_id: T, employment_id: "emp_nv037", pay_basis: "monthly", base_amount: String(byCode.get("NV037")!.base + 4_000_000), currency: "VND", allowances: byCode.get("NV037")!.allowances, valid_from: "2027-01-01", valid_to: null, status: "pending", reason: "Điều chỉnh lương năm 2027 theo kết quả đánh giá (đề xuất)", contract_revision_id: "ctr_emp_nv037_1", approval_hash: null, approved_by: null, approved_at: null, created_by: "usr_trang", created_at: vn("2026-11-28", "10:00"), version: 1 }]);
  mkApproval("apr_comp_nv037_2027", { kind: "compensation", subject_type: "compensation_revision", subject_id: "comp_emp_nv037_2", subject_hash: proposalHash({ id: "comp_emp_nv037_2", base: byCode.get("NV037")!.base + 4_000_000, from: "2027-01-01" }), title: "Điều chỉnh lương NV037 từ 01/01/2027", requested_by: "usr_trang", requested_for_employment_id: "emp_nv037", assignee_role: "final_approver", state: "pending", due_at: vn("2026-12-15", "17:00"), created_at: vn("2026-11-28", "10:05") });
  add("approval_requests", approvals);
  add("approval_decisions", decisions);
  add("delegations", [{ id: "dlg_nam_to_lan", tenant_id: T, delegator_id: "usr_nam", delegate_id: "usr_lan", kinds: ["leave", "time_correction"], valid_from: vn("2026-12-20", "00:00"), valid_to: vn("2026-12-27", "23:59"), reason: "Quản lý nghỉ phép cuối năm", status: "active", created_at: vn("2026-11-30", "10:00") }]);

  // ---------- chi trả ----------
  const obligations: Row[] = [];
  const batches: Row[] = [];
  const instr: Row[] = [];
  const obs: Row[] = [];
  const recs: Row[] = [];
  const mkBatch = (batchId: string, runId: string, res: CalcResult[], pop: Emp[], p: { title: string; exported_at: string; outcome: (i: number) => "settled" | "failed" | "unknown"; observed_at: string; bh: string }) => {
    let total = D(0);
    let n = 0;
    res.forEach((x, i) => {
      if (!x.totals.payable || D(x.totals.payable).lte(0)) return;
      const e = pop[i];
      const ob = `ob_${runId}_${e.code.toLowerCase()}`;
      const amount = x.totals.payable;
      const outcome = p.outcome(n);
      n++;
      total = total.plus(amount);
      obligations.push({ id: ob, tenant_id: T, run_id: runId, calculation_id: `pc_${runId}_${e.code.toLowerCase()}`, employment_id: e.employment_id, amount, currency: "VND", status: outcome === "settled" ? "settled" : "open", created_at: p.exported_at });
      const ref = `PAY-${runId.replace(/run_|_reg|_1$/g, "").replace(/_/g, "")}-${e.code}`;
      const pid = `pi_${runId}_${e.code.toLowerCase()}_1`;
      const tok = `tok_acct_${e.employment_id}`;
      instr.push({ id: pid, tenant_id: T, batch_id: batchId, obligation_id: ob, attempt_no: 1, previous_instruction_id: null, employment_id: e.employment_id, amount, currency: "VND", payment_ref: ref, beneficiary_version_id: `ben_${e.employment_id}_1`, beneficiary_token: tok, state: outcome, failure_reason: outcome === "failed" ? "Ngân hàng trả lỗi: tài khoản nhận đã đóng" : null, settled_at: outcome === "settled" ? p.observed_at : null, created_at: p.exported_at, updated_at: outcome === "settled" || outcome === "failed" ? p.observed_at : p.exported_at, version: outcome === "settled" || outcome === "failed" ? 2 : 1 });
      if (outcome !== "unknown") {
        const oid = `bo_${runId}_${e.code.toLowerCase()}`;
        obs.push({ id: oid, tenant_id: T, import_id: `imp_stmt_${runId}`, external_ref: `BANK-${shortHash(pid, 10).toUpperCase()}`, payment_ref: ref, amount, currency: "VND", beneficiary_token: tok, beneficiary_name_masked: e.name.split(" ").map((w, j, a) => (j === a.length - 1 ? w : `${w[0]}.`)).join(" "), observed_state: outcome, observed_at: p.observed_at, raw_hash: `raw:${shortHash(oid)}`, created_at: p.observed_at });
        recs.push({ id: `rec_${pid}`, tenant_id: T, instruction_id: pid, observation_id: oid, decision: outcome, method: "auto_exact", reason: outcome === "settled" ? "Khớp đúng mã tham chiếu, số tiền, token người nhận, loại tiền" : "Ngân hàng xác nhận thất bại kèm mã lỗi", decided_by: "system", created_at: p.observed_at });
      }
    });
    const allSettled = p.outcome.length === 0;
    void allSettled;
    batches.push({ id: batchId, tenant_id: T, legal_entity_id: LE, run_id: runId, title: p.title, bank_schema: "generic_csv_v1", file_id: `file_${batchId}`, checksum: `sha256:${shortHash(batchId + total.toFixed(), 64)}`, line_count: n, total_amount: dstr(total), status: "exported", beneficiary_hash: p.bh, approval_id: runId === "run_2026_10_reg_1" ? "apr_run_10_approve" : "apr_run_q3_approve", exported_by: "usr_minh", exported_at: p.exported_at, file_expires_at: new Date(Date.parse(p.exported_at) + 2 * 86_400_000).toISOString(), created_by: "usr_minh", created_at: p.exported_at, version: 2 });
  };
  mkBatch("pb_2026_10_main", "run_2026_10_reg_1", octRes, octPop, { title: "Chi lương tháng 10/2026", exported_at: vn("2026-11-04", "09:00"), outcome: () => "settled", observed_at: vn("2026-11-05", "11:00"), bh: oct.bh });
  mkBatch("pb_2026_11_q3", "run_2026_11_q3_1", q3Res, q3Pop, { title: "Chi hoa hồng quý III/2026", exported_at: vn("2026-11-25", "09:30"), outcome: (i) => (i === 8 ? "failed" : i === 9 ? "unknown" : "settled"), observed_at: vn("2026-11-26", "10:00"), bh: q3r.bh });
  // trạng thái lô: kỳ 10 đã chi đủ; quý III chi một phần
  batches[0].status = "settled";
  batches[1].status = "partially_settled";
  add("payment_obligations", obligations);
  add("payment_batches", batches);
  add("payment_instructions", instr);
  add("bank_observations", obs);
  add("reconciliations", recs);
  add("import_batches", [
    { id: "imp_stmt_run_2026_10_reg_1", tenant_id: T, legal_entity_id: LE, kind: "bank_statement", file_name: "sao-ke-minh-hoa-2026-11-05.csv", file_hash: "sha256:stmt1105", mapping_version: "bank_generic_v1", date_format: "DD/MM/YYYY", status: "committed", total_rows: obs.filter((o) => String(o.id).includes("2026_10")).length, ok_rows: obs.filter((o) => String(o.id).includes("2026_10")).length, error_rows: 0, errors: [], preview: [], created_by: "usr_minh", created_at: vn("2026-11-05", "10:55"), committed_at: vn("2026-11-05", "11:00") },
    { id: "imp_stmt_run_2026_11_q3_1", tenant_id: T, legal_entity_id: LE, kind: "bank_statement", file_name: "sao-ke-minh-hoa-2026-11-26.csv", file_hash: "sha256:stmt1126", mapping_version: "bank_generic_v1", date_format: "DD/MM/YYYY", status: "committed", total_rows: 9, ok_rows: 9, error_rows: 0, errors: [], preview: [], created_by: "usr_minh", created_at: vn("2026-11-26", "09:55"), committed_at: vn("2026-11-26", "10:00") }
  ]);
  // Người nhận có giao dịch thất bại đã đổi tài khoản (chờ xác minh độc lập): cần approval mới trước khi chi lại (P06)
  const failedEmp = q3Pop[8];
  add("beneficiary_versions", [{ id: `ben_${failedEmp.employment_id}_2`, tenant_id: T, employment_id: failedEmp.employment_id, bank_code: "NHB", bank_name: "Ngân hàng B (minh hoạ)", account_token: token("acct", `${failedEmp.code}:new`), account_last4: "8821", holder_name_masked: failedEmp.name.split(" ").map((w, j, a) => (j === a.length - 1 ? w : `${w[0]}.`)).join(" "), valid_from: "2026-11-27", valid_to: null, status: "pending_verification", verified_by: null, verified_at: null, change_request_id: "chg_benef_q3", created_at: vn("2026-11-27", "09:00"), version: 1 }]);

  // ---------- phiếu lương ----------
  const slips: Row[] = [];
  const mkSlips = (runId: string, res: CalcResult[], pop: Emp[], period: string, published: string) => res.forEach((x, i) => {
    const e = pop[i];
    slips.push({ id: `ps_${runId}_${e.code.toLowerCase()}`, tenant_id: T, run_id: runId, calculation_id: `pc_${runId}_${e.code.toLowerCase()}`, employment_id: e.employment_id, period, version: 1, status: e.code === "NV001" || i % 3 === 0 ? "viewed" : "published", calc_hash: x.output_hash, published_at: published, first_viewed_at: e.code === "NV001" || i % 3 === 0 ? new Date(Date.parse(published) + (2 + (i % 20)) * 3600_000).toISOString() : null, superseded_by: null, created_at: published });
  });
  mkSlips("run_2026_10_reg_1", octRes, octPop, "2026-10", vn("2026-11-05", "08:00"));
  mkSlips("run_2026_11_q3_1", q3Res, q3Pop, "2026-11", vn("2026-11-25", "08:00"));
  add("payslips", slips);
  add("payroll_tickets", [
    { id: "tkt_nv012_10", tenant_id: T, employment_id: "emp_nv012", payslip_id: "ps_run_2026_10_reg_1_nv012", line_code: "BASE", subject: "Hỏi về ngày 08/10 trên phiếu lương", body: "Em làm ở văn phòng khách hàng ngày 08/10, phiếu lương có tính đủ công ngày này không ạ?", status: "resolved", assigned_to: "usr_trang", resolution: "Đã tính đủ 480 phút theo đề nghị sửa công được duyệt 09/10 (có biên bản làm việc). Không phát sinh điều chỉnh.", adjustment_id: null, created_by: "emp:emp_nv012", created_at: vn("2026-11-05", "20:00"), updated_at: vn("2026-11-06", "10:00"), version: 3 },
    { id: "tkt_nv050_10", tenant_id: T, employment_id: "emp_nv050", payslip_id: "ps_run_2026_10_reg_1_nv050", line_code: "BASE", subject: "Thiếu 30 phút ngày 30/10", body: "Ngày 30/10 em về lúc 17:41 nhưng phiếu lương trừ 30 phút.", status: "in_progress", assigned_to: "usr_trang", resolution: null, adjustment_id: null, created_by: "emp:emp_nv050", created_at: vn("2026-11-21", "09:00"), updated_at: vn("2026-11-21", "11:00"), version: 2 }
  ]);
  add("filing_drafts", [
    { id: "fd_pit_2026_10", tenant_id: T, legal_entity_id: LE, kind: "pit_monthly", period: "2026-10", status: "exported", source_run_ids: ["run_2026_10_reg_1"], totals: { pit: oct.totals.pit, population: oct.totals.population }, checksum: `sha256:${shortHash("pit10", 64)}`, file_id: null, receipt_ref: null, created_by: "usr_minh", created_at: vn("2026-11-10", "10:00"), version: 2 },
    { id: "fd_si_2026_10", tenant_id: T, legal_entity_id: LE, kind: "insurance_monthly", period: "2026-10", status: "draft", source_run_ids: ["run_2026_10_reg_1"], totals: { insurance_employee: oct.totals.insurance_employee, insurance_employer: oct.totals.insurance_employer }, checksum: null, file_id: null, receipt_ref: null, created_by: "usr_minh", created_at: vn("2026-11-10", "10:30"), version: 1 }
  ]);
  void q3r;

  // ---------- tenant Beta: kỳ 10 đã khoá (đích kiểm thử cách ly) ----------
  const betaEmps = emps.filter((e) => e.entity === LE_BETA);
  const betaCalcs: Row[] = [];
  const betaLines: Row[] = [];
  const betaRes = betaEmps.map((e) => {
    const res = calculatePayroll(assemblePayrollInput({ employment: { id: e.employment_id, employee_code: e.code }, period: { from: "2026-10-01", to: "2026-11-01", payment_date: "2026-11-05" }, calc_mode: "demo", policy: { ...POLICY, id: "pol_beta_1" }, rule_pack: { ...RULE_PACKS[1], id: "rp_beta_2026" }, comp: compOf(e), statutory: statutoryOf(e), snapshot: { id: "tss_beta_2026_10", locked: true, days: dateDays() }, earnings: [] }));
    const id = `pc_beta_${e.code.toLowerCase()}`;
    betaCalcs.push({ id, tenant_id: BETA, run_id: "run_beta_2026_10", employment_id: e.employment_id, employee_code: e.code, input_hash: res.input_hash, output_hash: res.output_hash, engine_version: res.engine_version, input_manifest: {}, totals: res.totals, issues: res.issues, demo_unverified: true, created_at: vn("2026-11-02", "10:00") });
    res.lines.forEach((l) => betaLines.push({ id: `pcl_${id}_${l.seq}`, tenant_id: BETA, calculation_id: id, seq: l.seq, code: l.code, label: l.label, category: l.category, amount: l.amount, raw: l.raw, formula: l.formula, inputs: l.inputs, taxable: l.taxable, insurable: l.insurable, source_refs: l.source_refs, segment: l.segment ?? null }));
    return res;
  });
  add("payroll_runs", [{ id: "run_beta_2026_10", tenant_id: BETA, legal_entity_id: LE_BETA, pay_group_id: "pg_beta", period: "2026-10", run_type: "regular", version: 1, title: "Lương tháng 10/2026 (Beta)", status: "locked", earning_from: "2026-10-01", earning_to: "2026-10-31", payment_date: "2026-11-05", time_snapshot_id: "tss_beta_2026_10", time_snapshot_locked: true, policy_id: "pol_beta_1", rule_pack_ids: ["rp_beta_2026"], population: betaEmps.map((e) => e.employment_id), input_manifest: {}, input_hash: "in:beta", run_hash: "run:beta", beneficiary_hash: "ben:beta", totals: aggregateRun(betaRes), engine_version: "people-payroll-engine@1.0.0", calc_mode: "demo", superseded_by: null, maker_id: "usr_thanh", checker_id: "usr_thanh_checker", approver_id: "usr_thanh_approver", calculated_at: vn("2026-11-02", "10:00"), checked_at: vn("2026-11-02", "11:00"), approved_at: vn("2026-11-02", "12:00"), locked_at: vn("2026-11-02", "12:10"), created_at: vn("2026-11-02", "10:00"), updated_at: vn("2026-11-02", "12:10") }]);
  add("payroll_calculations", betaCalcs);
  add("payroll_calc_lines", betaLines);
  add("payslips", betaEmps.map((e, i) => ({ id: `ps_beta_${e.code.toLowerCase()}`, tenant_id: BETA, run_id: "run_beta_2026_10", calculation_id: `pc_beta_${e.code.toLowerCase()}`, employment_id: e.employment_id, period: "2026-10", version: 1, status: "published", calc_hash: betaRes[i].output_hash, published_at: vn("2026-11-05", "08:00"), first_viewed_at: null, superseded_by: null, created_at: vn("2026-11-05", "08:00") })));
  return tables;
}

function dateDays() {
  const out = [];
  for (let d = Date.parse("2026-10-01T00:00:00Z"); d < Date.parse("2026-11-01T00:00:00Z"); d += 86_400_000) {
    const s = new Date(d).toISOString().slice(0, 10);
    const w = new Date(d).getUTCDay();
    if (w === 0 || w === 6) continue;
    out.push({ d: s, std: 480, paid: 480, unpaid: 0, night: 0, ot: [] });
  }
  return out;
}

function prevDay(d: string): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}
