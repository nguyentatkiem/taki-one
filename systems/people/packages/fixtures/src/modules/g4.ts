/**
 * Fixtures bổ sung của nhóm G4: người phụ thuộc (token hoá, có một ca trùng nội bộ), lịch sử validate rule pack,
 * lần kiểm tra bảng lương tháng 11. Toàn bộ là dữ liệu minh hoạ; định danh người phụ thuộc chỉ ở dạng token.
 */
import { buildEmployees, T } from "../world";
import { token, vn, type Row } from "../util";

export const extraOrder: string[] = [
  "payroll_calc_inputs",
  "pay_policy_tests",
  "rule_pack_validations",
  "payroll_validation_runs",
  "parallel_run_imports",
  "parallel_run_lines",
  "gross_up_requests",
  "filing_reconciliations"
];

const CHILD_NAMES = ["Con thứ nhất (minh hoạ)", "Con thứ hai (minh hoạ)", "Con thứ ba (minh hoạ)"];

export function tables(): Record<string, Row[]> {
  const emps = buildEmployees();
  const byCode = new Map(emps.map((e) => [e.code, e]));
  const deps: Row[] = [];
  const add = (code: string, i: number, p: { from: string; status: string; dup?: boolean; tok?: string; label?: string; note?: string }) => {
    const e = byCode.get(code);
    if (!e) return;
    deps.push({
      id: `dep_${code.toLowerCase()}_${i + 1}`,
      tenant_id: T,
      employment_id: e.employment_id,
      dependant_token: p.tok ?? token("dep", `${code}:${i}`),
      dependant_label: p.label ?? CHILD_NAMES[i] ?? `Người phụ thuộc ${i + 1} (minh hoạ)`,
      relation: "con",
      eligible_from: p.from,
      eligible_to: null,
      status: p.status,
      evidence_file_id: null,
      internal_duplicate: Boolean(p.dup),
      created_at: vn(`${p.from}-05`, "10:00"),
      version: 1,
      evidence_note: p.note ?? "Giấy khai sinh bản sao (minh hoạ)",
      created_by: "usr_trang",
      decided_by: p.status === "active" ? "usr_trang" : null
    });
  };
  // Đăng ký khớp số người phụ thuộc trong hồ sơ thuế (NV003, NV004, NV005)
  for (const code of ["NV003", "NV004", "NV005"]) {
    const n = byCode.get(code)?.dependants ?? 0;
    for (let i = 0; i < n; i++) add(code, i, { from: "2026-02", status: "active" });
  }
  // NV002: khai báo mới đang chờ xác minh (hồ sơ thuế chưa tính người phụ thuộc)
  add("NV002", 0, { from: "2026-12", status: "pending", note: "Đã nộp bản sao giấy khai sinh, chờ C&B đối chiếu" });
  // NV014 và NV052 khai cùng một người phụ thuộc (trùng nội bộ; không phải kiểm tra toàn quốc)
  const shared = token("dep", "shared:NV014:NV052");
  const n14 = byCode.get("NV014")?.dependants ?? 0;
  for (let i = 0; i < n14; i++) add("NV014", i, { from: "2026-01", status: "active", dup: i === 0, tok: i === 0 ? shared : undefined });
  add("NV052", 0, { from: "2026-11", status: "pending", dup: true, tok: shared, label: "Cháu (minh hoạ)", note: "Khai báo người phụ thuộc là cháu ruột" });

  const validations: Row[] = [
    { id: "rpv_h2_20261122", tenant_id: T, rule_pack_id: "rp_vn_2026_h2", revision: 2, cases: { cases: [{ name: "Fixture NV001", taxable_income: "2610000", expected_pit: "130500", actual_pit: "130500", status: "pass" }, { name: "Thu nhập tính thuế 45tr", taxable_income: "45000000", expected_pit: "5500000", actual_pit: "5500000", status: "pass" }], structural: [] }, passed: 2, failed: 0, completeness: { ok: true, missing: [] }, outcome: "informational", ran_by: "usr_trang", ran_at: "2026-11-22T03:00:00.000Z" },
    { id: "rpv_2027_20261201", tenant_id: T, rule_pack_id: "rp_vn_2027_draft", revision: 3, cases: { cases: [], structural: [] }, passed: 0, failed: 1, completeness: { ok: false, missing: ["Nguồn văn bản (URL, ngày kiểm tra)", "Đối tượng áp dụng (cư trú, loại hợp đồng)", "Bộ regression cases"] }, outcome: "needs_review", ran_by: "usr_trang", ran_at: "2026-12-01T02:00:00.000Z" }
  ];
  const valRuns: Row[] = [
    { id: "pvr_nov_1", tenant_id: T, run_id: "run_2026_11_reg_1", run_version: 1, run_hash: null, checks: { note: "Kiểm tra khi tính thử kỳ 11 trên bảng công xem trước", codes: ["NET_NEGATIVE", "VARIANCE_HIGH", "TIMESHEET_PREVIEW", "RULE_PACK_UNVERIFIED"] }, blockers: 1, warnings: 7, ran_by: "usr_trang", ran_at: vn("2026-12-01", "16:02") }
  ];
  return { dependent_registrations: deps, rule_pack_validations: validations, payroll_validation_runs: valRuns };
}
