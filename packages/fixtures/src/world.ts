/**
 * Thế giới minh hoạ: 1 tenant chính (2 pháp nhân) + 1 tenant cách ly. Pháp nhân chính 120 người đang làm việc,
 * bốn khối 24/36/30/30, 12 người bán thời gian 0,5 FTE (FTE 114), 2 người vào và 2 người nghỉ trong tháng 11.
 * Tên, mã, số tiền đều là dữ liệu giả định; không phải thông tin nhân sự thật của TAKI hay bất kỳ ai.
 */
import { pad, rng, int, pick, token, vn, type Row } from "./util";

export interface Emp {
  employment_id: string;
  person_id: string;
  code: string;
  name: string;
  entity: string;
  unit_id: string;
  position_id: string;
  manager_id: string | null;
  fte: string;
  type: "full_time" | "part_time" | "intern" | "contractor";
  work_status: "probation" | "official" | "notice";
  hire_date: string;
  probation_end: string | null;
  exit_date: string | null;
  last_work_date: string | null;
  status: "prehire" | "active" | "exiting" | "ended";
  shift: "HC" | "SANG" | "CHIEU" | "DEM" | "GAY" | "HALF";
  location_id: string;
  device: "dev_hn_01" | "dev_hcm_01" | "mobile";
  base: number;
  allowances: { code: string; label: string; amount: string; taxable: boolean; insurable: boolean; prorate: boolean }[];
  comp_changes?: { from: string; base: number; reason: string }[];
  dependants: number;
  insurance_mode: "rule_pack" | "confirmed_amount" | "not_applicable";
  pit_mode: "progressive" | "flat";
  email?: string;
  role_hint: string;
}

export const T = "tn_taki";
export const BETA = "tn_beta";
export const LE = "le_taki";
export const LE_LAB = "le_lab";
export const LE_BETA = "le_beta";

const HO = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Huỳnh", "Phan", "Vũ", "Võ", "Đặng", "Bùi", "Đỗ", "Hồ", "Ngô", "Dương", "Lý", "Trịnh", "Mai", "Đinh", "Tạ"];
const DEM = ["Văn", "Thị", "Minh", "Thu", "Hải", "Quốc", "Ngọc", "Thanh", "Đức", "Phương", "Anh", "Bảo", "Gia", "Khánh", "Hoài", "Tuấn", "Thảo", "Quang", "Hồng", "Kim"];
const TEN = ["An", "Bình", "Châu", "Dũng", "Giang", "Hà", "Hiếu", "Hoà", "Khoa", "Lâm", "Linh", "Long", "Mai", "Nga", "Ngân", "Nhi", "Phong", "Phúc", "Quân", "Sơn", "Tâm", "Thắng", "Trang", "Trung", "Tú", "Uyên", "Vân", "Việt", "Xuân", "Yến", "Hạnh", "Huệ", "Kiên", "Lộc", "My", "Nam", "Oanh", "Quỳnh", "Thư", "Vy"];

export interface UnitDef { id: string; code: string; name: string; parent: string | null; kind: string; cost_center: string; location: string; entity: string }

export const UNITS: UnitDef[] = [
  { id: "u_root", code: "TAKI", name: "Công ty Minh hoạ TAKI People", parent: null, kind: "company", cost_center: "CC000", location: "loc_hn", entity: LE },
  { id: "u_mkt", code: "MKT", name: "Khối Marketing", parent: "u_root", kind: "department", cost_center: "CC100", location: "loc_hn", entity: LE },
  { id: "u_sales", code: "SAL", name: "Khối Kinh doanh", parent: "u_root", kind: "department", cost_center: "CC200", location: "loc_hn", entity: LE },
  { id: "u_sales_hn", code: "SAL-HN", name: "Kinh doanh Hà Nội", parent: "u_sales", kind: "team", cost_center: "CC210", location: "loc_hn", entity: LE },
  { id: "u_sales_hcm", code: "SAL-HCM", name: "Kinh doanh TP.HCM", parent: "u_sales", kind: "team", cost_center: "CC220", location: "loc_hcm", entity: LE },
  { id: "u_edu", code: "EDU", name: "Khối Đào tạo", parent: "u_root", kind: "department", cost_center: "CC300", location: "loc_hn", entity: LE },
  { id: "u_ops", code: "OPS", name: "Khối Vận hành", parent: "u_root", kind: "department", cost_center: "CC400", location: "loc_hn", entity: LE },
  { id: "u_lab_root", code: "LAB", name: "Phòng nghiên cứu AI (pháp nhân minh hoạ 2)", parent: null, kind: "company", cost_center: "LB000", location: "loc_hn", entity: LE_LAB },
  { id: "u_beta_root", code: "BETA", name: "Công ty Beta (kiểm thử cách ly)", parent: null, kind: "company", cost_center: "BT000", location: "loc_beta", entity: LE_BETA }
];

export interface PosDef { id: string; unit: string; code: string; title: string; family: string; grade: string; budget: number; fte_budget: number; band: [number, number] }

export const POSITIONS: PosDef[] = [
  { id: "pos_mkt_head", unit: "u_mkt", code: "MKT-01", title: "Trưởng khối Marketing", family: "Marketing", grade: "M3", budget: 1, fte_budget: 1, band: [38, 42] },
  { id: "pos_mkt_content", unit: "u_mkt", code: "MKT-02", title: "Chuyên viên nội dung", family: "Marketing", grade: "P2", budget: 9, fte_budget: 8, band: [13, 19] },
  { id: "pos_mkt_ads", unit: "u_mkt", code: "MKT-03", title: "Chuyên viên quảng cáo", family: "Marketing", grade: "P2", budget: 7, fte_budget: 7, band: [15, 22] },
  { id: "pos_mkt_design", unit: "u_mkt", code: "MKT-04", title: "Thiết kế đồ hoạ", family: "Marketing", grade: "P2", budget: 6, fte_budget: 5, band: [12, 18] },
  { id: "pos_mkt_intern", unit: "u_mkt", code: "MKT-05", title: "Thực tập sinh Marketing", family: "Marketing", grade: "I1", budget: 3, fte_budget: 3, band: [4, 4] },
  { id: "pos_sales_head", unit: "u_sales", code: "SAL-01", title: "Giám đốc kinh doanh", family: "Kinh doanh", grade: "M4", budget: 1, fte_budget: 1, band: [45, 45] },
  { id: "pos_sales_lead", unit: "u_sales", code: "SAL-02", title: "Trưởng nhóm kinh doanh", family: "Kinh doanh", grade: "M2", budget: 2, fte_budget: 2, band: [26, 30] },
  { id: "pos_sales_rep", unit: "u_sales", code: "SAL-03", title: "Chuyên viên tư vấn", family: "Kinh doanh", grade: "P2", budget: 36, fte_budget: 36, band: [12, 18] },
  { id: "pos_edu_head", unit: "u_edu", code: "EDU-01", title: "Trưởng khối Đào tạo", family: "Đào tạo", grade: "M3", budget: 1, fte_budget: 1, band: [40, 40] },
  { id: "pos_edu_trainer", unit: "u_edu", code: "EDU-02", title: "Giảng viên", family: "Đào tạo", grade: "P3", budget: 12, fte_budget: 11, band: [18, 26] },
  { id: "pos_edu_coord", unit: "u_edu", code: "EDU-03", title: "Điều phối lớp học", family: "Đào tạo", grade: "P1", budget: 10, fte_budget: 9, band: [10, 14] },
  { id: "pos_edu_assist", unit: "u_edu", code: "EDU-04", title: "Trợ giảng", family: "Đào tạo", grade: "P1", budget: 9, fte_budget: 7, band: [9, 12] },
  { id: "pos_ops_head", unit: "u_ops", code: "OPS-01", title: "Giám đốc vận hành và tài chính", family: "Vận hành", grade: "M4", budget: 1, fte_budget: 1, band: [48, 48] },
  { id: "pos_ops_hr", unit: "u_ops", code: "OPS-02", title: "Chuyên viên nhân sự", family: "Nhân sự", grade: "P2", budget: 3, fte_budget: 3, band: [15, 20] },
  { id: "pos_ops_cb", unit: "u_ops", code: "OPS-03", title: "Chuyên viên C&B", family: "Nhân sự", grade: "P3", budget: 2, fte_budget: 2, band: [20, 22] },
  { id: "pos_ops_acc", unit: "u_ops", code: "OPS-04", title: "Kế toán", family: "Tài chính", grade: "P2", budget: 3, fte_budget: 3, band: [16, 22] },
  { id: "pos_ops_it", unit: "u_ops", code: "OPS-05", title: "Kỹ sư hệ thống", family: "Công nghệ", grade: "P3", budget: 5, fte_budget: 5, band: [20, 28] },
  { id: "pos_ops_privacy", unit: "u_ops", code: "OPS-06", title: "Phụ trách bảo vệ dữ liệu", family: "Pháp chế", grade: "P3", budget: 1, fte_budget: 1, band: [24, 24] },
  { id: "pos_ops_cs", unit: "u_ops", code: "OPS-07", title: "Chăm sóc khách hàng", family: "Vận hành", grade: "P1", budget: 16, fte_budget: 14, band: [9, 12] },
  { id: "pos_ops_admin", unit: "u_ops", code: "OPS-08", title: "Hành chính", family: "Vận hành", grade: "P1", budget: 3, fte_budget: 3, band: [9, 11] },
  { id: "pos_lab_eng", unit: "u_lab_root", code: "LAB-01", title: "Kỹ sư nghiên cứu", family: "Công nghệ", grade: "P3", budget: 6, fte_budget: 6, band: [30, 35] },
  { id: "pos_beta_staff", unit: "u_beta_root", code: "BT-01", title: "Nhân viên", family: "Vận hành", grade: "P1", budget: 5, fte_budget: 5, band: [10, 12] }
];

/** Người dùng demo có tên cố định (gắn với hồ sơ trong 120 người khi có). */
const NAMED: Record<string, { name: string; email: string; role_hint: string }> = {
  NV001: { name: "Hoàng Mai Linh", email: "linh@example.com", role_hint: "employee" },
  NV002: { name: "Vũ Hải Nam", email: "nam@example.com", role_hint: "manager" },
  NV037: { name: "Đặng Thảo My", email: "my@example.com", role_hint: "manager" },
  NV091: { name: "Phạm Quốc Hùng", email: "hung@example.com", role_hint: "final_approver" },
  NV092: { name: "Nguyễn Lan Anh", email: "lan@example.com", role_hint: "hr_ops" },
  NV095: { name: "Lê Thu Trang", email: "trang@example.com", role_hint: "cb_maker" },
  NV097: { name: "Đỗ Văn Minh", email: "minh@example.com", role_hint: "checker" },
  NV100: { name: "Bùi Đức Huy", email: "huy@example.com", role_hint: "it_admin" },
  NV104: { name: "Ngô Thanh Hoa", email: "hoa@example.com", role_hint: "auditor" }
};

function nameFor(i: number, r: () => number, used: Set<string>): string {
  for (let k = 0; k < 50; k++) {
    const n = `${pick(r, HO)} ${pick(r, DEM)} ${pick(r, TEN)}`;
    if (!used.has(n)) {
      used.add(n);
      return n;
    }
  }
  return `Nhân viên ${i}`;
}

const MEAL = { code: "ALW_MEAL", label: "Phụ cấp ăn ca", amount: "730000", taxable: false, insurable: false, prorate: true };
const PHONE = { code: "ALW_PHONE", label: "Phụ cấp điện thoại", amount: "500000", taxable: true, insurable: false, prorate: false };
const RESP = (v: number) => ({ code: "ALW_RESP", label: "Phụ cấp trách nhiệm", amount: String(v), taxable: true, insurable: true, prorate: false });
const NIGHTALW = { code: "ALW_SHIFT", label: "Phụ cấp ca", amount: "600000", taxable: true, insurable: false, prorate: true };

/**
 * Phân bổ 124 hồ sơ pháp nhân chính:
 * NV001-NV024 Kinh doanh HN (18 người: NV001-NV018) + HCM (NV019-NV024 ... ), xem bảng chỉ số bên dưới.
 */
export function buildEmployees(): Emp[] {
  const r = rng(20261202);
  const used = new Set<string>(Object.values(NAMED).map((n) => n.name));
  const out: Emp[] = [];
  // [mã bắt đầu, số lượng, unit, position, shift, location, device]
  type Slot = { n: number; unit: string; pos: string; shift: Emp["shift"]; loc: string; dev: Emp["device"]; part?: boolean; intern?: boolean };
  const plan: Slot[] = [
    // Kinh doanh (36): HN 18 gồm trưởng nhóm NV002; HCM 17; giám đốc KD 1
    { n: 1, unit: "u_sales_hn", pos: "pos_sales_rep", shift: "HC", loc: "loc_hn", dev: "mobile" }, // NV001 Linh
    { n: 1, unit: "u_sales_hn", pos: "pos_sales_lead", shift: "HC", loc: "loc_hn", dev: "mobile" }, // NV002 Nam
    { n: 16, unit: "u_sales_hn", pos: "pos_sales_rep", shift: "HC", loc: "loc_hn", dev: "mobile" }, // NV003-NV018
    { n: 1, unit: "u_sales_hcm", pos: "pos_sales_lead", shift: "HC", loc: "loc_hcm", dev: "dev_hcm_01" }, // NV019
    { n: 16, unit: "u_sales_hcm", pos: "pos_sales_rep", shift: "HC", loc: "loc_hcm", dev: "dev_hcm_01" }, // NV020-NV035
    { n: 1, unit: "u_sales", pos: "pos_sales_head", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" }, // NV036
    // Marketing (24): trưởng khối NV025?? giữ thứ tự mã liên tục: NV037-NV060
    { n: 1, unit: "u_mkt", pos: "pos_mkt_head", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 8, unit: "u_mkt", pos: "pos_mkt_content", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 2, unit: "u_mkt", pos: "pos_mkt_content", shift: "HALF", loc: "loc_hn", dev: "dev_hn_01", part: true },
    { n: 7, unit: "u_mkt", pos: "pos_mkt_ads", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 2, unit: "u_mkt", pos: "pos_mkt_design", shift: "HALF", loc: "loc_hn", dev: "dev_hn_01", part: true },
    { n: 2, unit: "u_mkt", pos: "pos_mkt_design", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 2, unit: "u_mkt", pos: "pos_mkt_intern", shift: "HC", loc: "loc_hn", dev: "dev_hn_01", intern: true },
    // Đào tạo (30)
    { n: 1, unit: "u_edu", pos: "pos_edu_head", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 6, unit: "u_edu", pos: "pos_edu_trainer", shift: "GAY", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 4, unit: "u_edu", pos: "pos_edu_trainer", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 9, unit: "u_edu", pos: "pos_edu_coord", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 6, unit: "u_edu", pos: "pos_edu_assist", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" },
    { n: 4, unit: "u_edu", pos: "pos_edu_assist", shift: "HALF", loc: "loc_hn", dev: "dev_hn_01", part: true },
    // Vận hành (30)
    { n: 1, unit: "u_ops", pos: "pos_ops_head", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" }, // NV091 Hùng
    { n: 3, unit: "u_ops", pos: "pos_ops_hr", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" }, // NV092-094 (Lan NV092)
    { n: 2, unit: "u_ops", pos: "pos_ops_cb", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" }, // NV095 Trang, NV096
    { n: 3, unit: "u_ops", pos: "pos_ops_acc", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" }, // NV097 Minh
    { n: 2, unit: "u_ops", pos: "pos_ops_it", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" }, // NV100 Huy, NV101
    { n: 2, unit: "u_ops", pos: "pos_ops_it", shift: "DEM", loc: "loc_hn", dev: "dev_hn_01" }, // NV102-103 ca đêm
    { n: 1, unit: "u_ops", pos: "pos_ops_privacy", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" }, // NV104 Hoa
    { n: 5, unit: "u_ops", pos: "pos_ops_cs", shift: "SANG", loc: "loc_hn", dev: "dev_hn_01" }, // NV105-109
    { n: 5, unit: "u_ops", pos: "pos_ops_cs", shift: "CHIEU", loc: "loc_hn", dev: "dev_hn_01" }, // NV110-114
    { n: 4, unit: "u_ops", pos: "pos_ops_cs", shift: "HALF", loc: "loc_hn", dev: "dev_hn_01", part: true }, // NV115-118
    { n: 2, unit: "u_ops", pos: "pos_ops_admin", shift: "HC", loc: "loc_hn", dev: "dev_hn_01" } // NV119?? xem điều chỉnh bên dưới
  ];
  let code = 0;
  for (const s of plan) {
    for (let k = 0; k < s.n; k++) {
      code++;
      const c = `NV${pad(code)}`;
      const named = NAMED[c];
      const pos = POSITIONS.find((p) => p.id === s.pos)!;
      let base = int(r, pos.band[0], pos.band[1]) * 1_000_000 + int(r, 0, 9) * 100_000 + (s.intern ? 0 : 1_200_000);
      if (s.part) base = Math.round((int(r, 6, 8) * 1_000_000) / 100_000) * 100_000;
      const allowances = [MEAL];
      if (["pos_sales_rep", "pos_sales_lead", "pos_sales_head", "pos_mkt_ads"].includes(s.pos)) allowances.push(PHONE);
      if (pos.grade.startsWith("M")) allowances.push(RESP(pos.grade === "M4" ? 5_000_000 : pos.grade === "M3" ? 3_000_000 : 2_000_000));
      if (s.shift === "DEM" || s.shift === "CHIEU") allowances.push(NIGHTALW);
      const hireYear = int(r, 2019, 2025);
      const hire = `${hireYear}-${pad(int(r, 1, 12), 2)}-${pad(int(r, 1, 28), 2)}`;
      out.push({
        employment_id: `emp_${c.toLowerCase()}`,
        person_id: `per_${c.toLowerCase()}`,
        code: c,
        name: named?.name ?? nameFor(code, r, used),
        entity: LE,
        unit_id: s.unit,
        position_id: s.pos,
        manager_id: null,
        fte: s.part ? "0.5" : "1",
        type: s.intern ? "intern" : s.part ? "part_time" : "full_time",
        work_status: "official",
        hire_date: hire,
        probation_end: null,
        exit_date: null,
        last_work_date: null,
        status: "active",
        shift: s.shift,
        location_id: s.loc,
        device: s.dev,
        base,
        allowances: s.intern ? [MEAL] : allowances,
        dependants: s.intern || s.part ? 0 : int(r, 0, 2),
        insurance_mode: s.intern ? "not_applicable" : "rule_pack",
        pit_mode: s.intern ? "flat" : "progressive",
        email: named?.email,
        role_hint: named?.role_hint ?? "employee"
      });
    }
  }
  // Vận hành đang có 2 người hành chính ở vị trí 119-120 → chuyển thành nhân sự mới tháng 11 cho Marketing/Đào tạo theo kịch bản
  // Giữ đúng 24/36/30/30: tính lại sau khi sắp xếp mã.
  const byCode = new Map(out.map((e) => [e.code, e]));

  // Fixture NV001: lương cơ bản 18tr, phụ cấp chịu thuế 1tr (không chia theo công), BH xác nhận 1,89tr, không người phụ thuộc
  const nv1 = byCode.get("NV001")!;
  Object.assign(nv1, { base: 18_000_000, allowances: [{ code: "ALW_ROLE", label: "Phụ cấp chức danh (chịu thuế)", amount: "1000000", taxable: true, insurable: false, prorate: false }], dependants: 0, insurance_mode: "confirmed_amount", hire_date: "2023-03-06" });
  // Thay lương giữa kỳ (P04, T050): NV045 18tr → 20tr từ 16/11/2026
  const nv45 = byCode.get("NV045")!;
  Object.assign(nv45, { base: 18_000_000, comp_changes: [{ from: "2026-11-16", base: 20_000_000, reason: "Điều chỉnh lương theo đánh giá giữa năm (đã duyệt 10/11/2026)" }] });
  // Người vào làm trong tháng 11: NV119 (Hành chính → đổi sang Marketing), NV120 (Đào tạo)
  const nv119 = byCode.get("NV119")!;
  Object.assign(nv119, { unit_id: "u_ops", position_id: "pos_ops_admin", hire_date: "2026-11-03", work_status: "probation", probation_end: "2027-01-02", dependants: 0 });
  const nv120 = byCode.get("NV120")!;
  Object.assign(nv120, { unit_id: "u_ops", position_id: "pos_ops_admin", hire_date: "2026-11-16", work_status: "probation", probation_end: "2027-01-15", dependants: 0 });
  // Người đang trong thời gian báo trước nghỉ việc (offboarding): NV087
  Object.assign(byCode.get("NV087")!, { status: "exiting", work_status: "notice", last_work_date: "2026-12-15", exit_date: "2026-12-16" });

  // Hai người đã nghỉ trong tháng 11 (không tính headcount cuối kỳ): NV121, NV122
  const ended: Emp[] = [
    { ...out[25], employment_id: "emp_nv121", person_id: "per_nv121", code: "NV121", name: nameFor(121, r, used), unit_id: "u_sales_hcm", position_id: "pos_sales_rep", status: "ended", hire_date: "2024-05-13", exit_date: "2026-11-15", last_work_date: "2026-11-14", base: 14_000_000, allowances: [MEAL, PHONE], dependants: 0, email: undefined, role_hint: "employee", device: "dev_hcm_01", location_id: "loc_hcm", shift: "HC", comp_changes: undefined },
    { ...out[106], employment_id: "emp_nv122", person_id: "per_nv122", code: "NV122", name: nameFor(122, r, used), unit_id: "u_ops", position_id: "pos_ops_cs", status: "ended", hire_date: "2025-02-17", exit_date: "2026-11-29", last_work_date: "2026-11-28", base: 10_000_000, allowances: [MEAL], dependants: 0, email: undefined, role_hint: "employee", shift: "SANG", fte: "1", type: "full_time", comp_changes: undefined }
  ];
  // Người sắp vào làm (prehire, onboarding): NV123 nhận việc 07/12/2026
  const prehire: Emp = { ...out[40], employment_id: "emp_nv123", person_id: "per_nv123", code: "NV123", name: nameFor(123, r, used), unit_id: "u_mkt", position_id: "pos_mkt_content", status: "prehire", work_status: "probation", hire_date: "2026-12-07", probation_end: "2027-02-05", base: 15_000_000, allowances: [MEAL], dependants: 0, email: undefined, role_hint: "employee", shift: "HC", fte: "1", type: "full_time", comp_changes: undefined };
  // Pháp nhân 2 (4 người) và tenant Beta (3 người) để kiểm thử phạm vi
  const lab: Emp[] = [1, 2, 3, 4].map((i) => ({ ...out[0], employment_id: `emp_lab${pad(i, 2)}`, person_id: `per_lab${pad(i, 2)}`, code: `LAB${pad(i, 2)}`, name: nameFor(200 + i, r, used), entity: LE_LAB, unit_id: "u_lab_root", position_id: "pos_lab_eng", manager_id: null, base: 30_000_000 + i * 1_000_000, allowances: [MEAL], insurance_mode: "rule_pack", hire_date: "2025-09-01", email: undefined, role_hint: "employee", device: "dev_hn_01", comp_changes: undefined, dependants: 0, shift: "HC", fte: "1", type: "full_time" }));
  const beta: Emp[] = [1, 2, 3].map((i) => ({ ...out[0], employment_id: `emp_bt${pad(i, 2)}`, person_id: `per_bt${pad(i, 2)}`, code: `BT${pad(i, 2)}`, name: nameFor(300 + i, r, used), entity: LE_BETA, unit_id: "u_beta_root", position_id: "pos_beta_staff", manager_id: null, base: 11_000_000, allowances: [], insurance_mode: "rule_pack", hire_date: "2025-01-06", email: undefined, role_hint: "employee", location_id: "loc_beta", device: "dev_hn_01", comp_changes: undefined, dependants: 0, shift: "HC", fte: "1", type: "full_time" }));

  const all = [...out, ...ended, prehire, ...lab, ...beta];
  // Quản lý trực tiếp
  const headOf: Record<string, string> = { u_sales_hn: "emp_nv002", u_sales_hcm: "emp_nv019", u_sales: "emp_nv036", u_mkt: "emp_nv037", u_edu: "emp_nv061", u_ops: "emp_nv091" };
  for (const e of all) {
    if (e.entity !== LE) continue;
    const head = headOf[e.unit_id];
    if (head === e.employment_id) e.manager_id = e.unit_id.startsWith("u_sales_") ? "emp_nv036" : null;
    else e.manager_id = head ?? null;
  }
  return all;
}

/** Bảng chỉ số đơn vị → số người đang làm (kiểm tra 24/36/30/30). */
export function unitGroup(unitId: string): string {
  if (unitId.startsWith("u_sales")) return "u_sales";
  return unitId;
}

export function worldTables(emps: Emp[]) {
  const now = vn("2026-11-01", "08:00");
  const tables: Record<string, Row[]> = {};
  const add = (t: string, rows: Row[]) => (tables[t] ??= []).push(...rows);

  add("tenants", [
    { id: T, name: "TAKI GROUP (dữ liệu minh hoạ)", slug: "taki-demo", timezone: "Asia/Ho_Chi_Minh", currency: "VND", status: "active", is_demo: true, privacy_threshold: 5 },
    { id: BETA, name: "Công ty Beta (kiểm thử cách ly)", slug: "beta-demo", timezone: "Asia/Ho_Chi_Minh", currency: "VND", status: "active", is_demo: true, privacy_threshold: 5 }
  ]);
  add("legal_entities", [
    { id: LE, tenant_id: T, name: "Công ty Minh hoạ TAKI People", short_name: "TAKI DEMO", tax_code_masked: "01******89", country: "VN", currency: "VND", timezone: "Asia/Ho_Chi_Minh", address: "Hà Nội (địa chỉ minh hoạ)", payroll_enabled: true, status: "active", created_at: vn("2019-01-01") },
    { id: LE_LAB, tenant_id: T, name: "Phòng nghiên cứu AI (pháp nhân minh hoạ 2)", short_name: "TAKI LAB", tax_code_masked: "01******12", country: "VN", currency: "VND", timezone: "Asia/Ho_Chi_Minh", address: "Hà Nội (địa chỉ minh hoạ)", payroll_enabled: true, status: "active", created_at: vn("2025-08-01") },
    { id: LE_BETA, tenant_id: BETA, name: "Công ty Beta", short_name: "BETA", tax_code_masked: "03******45", country: "VN", currency: "VND", timezone: "Asia/Ho_Chi_Minh", address: "TP.HCM (minh hoạ)", payroll_enabled: true, status: "active", created_at: vn("2024-12-01") }
  ]);
  add("locations", [
    { id: "loc_hn", tenant_id: T, legal_entity_id: LE, code: "HN", name: "Văn phòng Hà Nội", address: "Hà Đông, Hà Nội (minh hoạ)", timezone: "Asia/Ho_Chi_Minh", geofence_lat: "20.980000", geofence_lng: "105.790000", geofence_radius_m: 150, status: "active" },
    { id: "loc_hcm", tenant_id: T, legal_entity_id: LE, code: "HCM", name: "Văn phòng TP.HCM", address: "Quận 3, TP.HCM (minh hoạ)", timezone: "Asia/Ho_Chi_Minh", geofence_lat: "10.780000", geofence_lng: "106.690000", geofence_radius_m: 120, status: "active" },
    { id: "loc_beta", tenant_id: BETA, legal_entity_id: LE_BETA, code: "BT", name: "Văn phòng Beta", address: "TP.HCM (minh hoạ)", timezone: "Asia/Ho_Chi_Minh", geofence_lat: null, geofence_lng: null, geofence_radius_m: null, status: "active" }
  ]);
  const tenantOf = (entity: string) => (entity === LE_BETA ? BETA : T);
  add("org_units", UNITS.map((u) => ({ id: u.id, tenant_id: tenantOf(u.entity), legal_entity_id: u.entity, code: u.code, kind: u.kind, status: "active", created_at: vn("2019-01-02") })));
  const head: Record<string, string> = { u_sales_hn: "emp_nv002", u_sales_hcm: "emp_nv019", u_sales: "emp_nv036", u_mkt: "emp_nv037", u_edu: "emp_nv061", u_ops: "emp_nv091" };
  add("org_unit_revisions", UNITS.map((u) => ({ id: `our_${u.id}_1`, tenant_id: tenantOf(u.entity), unit_id: u.id, parent_id: u.parent, name: u.name, cost_center: u.cost_center, head_employment_id: head[u.id] ?? null, location_id: u.location, valid_from: "2024-01-01", valid_to: null, org_version: 3, source_change_id: null, recorded_at: vn("2024-01-01") })));
  add("org_versions", [
    { id: "orgv_taki_3", tenant_id: T, legal_entity_id: LE, version_no: 3, effective_from: "2024-01-01", approved_by: "usr_bao", approved_at: vn("2023-12-20"), change_id: null, created_at: vn("2023-12-20") },
    { id: "orgv_lab_1", tenant_id: T, legal_entity_id: LE_LAB, version_no: 1, effective_from: "2025-09-01", approved_by: "usr_bao", approved_at: vn("2025-08-20"), change_id: null, created_at: vn("2025-08-20") },
    { id: "orgv_beta_1", tenant_id: BETA, legal_entity_id: LE_BETA, version_no: 1, effective_from: "2025-01-01", approved_by: "usr_thanh", approved_at: vn("2024-12-20"), change_id: null, created_at: vn("2024-12-20") }
  ]);
  add("positions", POSITIONS.map((p) => {
    const u = UNITS.find((x) => x.id === p.unit)!;
    return { id: p.id, tenant_id: tenantOf(u.entity), legal_entity_id: u.entity, unit_id: p.unit, code: p.code, title: p.title, job_family: p.family, grade: p.grade, headcount_budget: p.budget, fte_budget: String(p.fte_budget), status: "active", valid_from: "2024-01-01", valid_to: null };
  }));

  const r = rng(77);
  const persons: Row[] = [];
  const employments: Row[] = [];
  const assignments: Row[] = [];
  const contracts: Row[] = [];
  const comps: Row[] = [];
  const benefs: Row[] = [];
  const statutory: Row[] = [];
  const docs: Row[] = [];
  for (const e of emps) {
    const tid = tenantOf(e.entity);
    const phone = e.code === "NV014" || e.code === "NV052" ? "0912000014" : `09${pad(int(r, 10, 99), 2)}${pad(int(r, 100000, 999999), 6)}`; // T014: hai người trùng số điện thoại
    const nid = `0010${pad(int(r, 10000000, 99999999), 8)}`;
    persons.push({ id: e.person_id, tenant_id: tid, full_name: e.name, preferred_name: null, birth_date: `${int(r, 1975, 2003)}-${pad(int(r, 1, 12), 2)}-${pad(int(r, 1, 28), 2)}`, personal_email: null, phone, national_id_token: token("cccd", nid), national_id_masked: `********${nid.slice(-4)}`, address: "Địa chỉ minh hoạ", source: "import_2024", status: "active", created_at: vn(e.hire_date < "2024-01-01" ? "2024-01-01" : e.hire_date), updated_at: now, version: 1 });
    employments.push({ id: e.employment_id, tenant_id: tid, legal_entity_id: e.entity, person_id: e.person_id, employee_code: e.code, employment_type: e.type, work_status: e.work_status, pay_group_id: e.entity === LE ? "pg_main" : e.entity === LE_LAB ? "pg_lab" : "pg_beta", location_id: e.location_id, work_email: e.email ?? `${e.code.toLowerCase()}@demo.taki.invalid`, hire_date: e.hire_date, probation_end: e.probation_end, exit_date: e.exit_date, last_work_date: e.last_work_date, status: e.status, source: e.hire_date >= "2026-01-01" ? "manual" : "import_2024", created_at: vn(e.hire_date < "2024-01-01" ? "2024-01-01" : e.hire_date), updated_at: now, version: 1 });
    const pos = POSITIONS.find((p) => p.id === e.position_id)!;
    assignments.push({ id: `asg_${e.employment_id}_1`, tenant_id: tid, employment_id: e.employment_id, position_id: e.position_id, unit_id: e.unit_id, manager_employment_id: e.manager_id, fte: e.fte, cost_center: UNITS.find((u) => u.id === e.unit_id)!.cost_center, valid_from: e.hire_date, valid_to: e.exit_date, source_change_id: null, recorded_at: vn(e.hire_date < "2024-01-01" ? "2024-01-01" : e.hire_date), version: 1 });
    void pos;
    const kind = e.type === "intern" ? "fixed_term" : e.work_status === "probation" ? "probation" : e.hire_date < "2024-06-01" ? "indefinite" : "fixed_term";
    const cstatus = e.status === "prehire" ? "pending_signature" : e.status === "ended" ? "terminated" : "active";
    contracts.push({ id: `ctr_${e.employment_id}_1`, tenant_id: tid, employment_id: e.employment_id, contract_no: `HĐ-${e.code}-${e.hire_date.slice(0, 4)}`, kind, revision: 1, parent_contract_id: null, status: cstatus, effective_from: e.hire_date, effective_to: kind === "indefinite" ? e.exit_date : e.exit_date ?? `${Number(e.hire_date.slice(0, 4)) + 2}-${e.hire_date.slice(5)}`, signed_at: cstatus === "pending_signature" ? null : vn(e.hire_date, "08:00"), signature_provider: cstatus === "pending_signature" ? "e_sign_unconfigured" : "wet_ink_scan", signature_ref: cstatus === "pending_signature" ? null : `scan_${e.code}`, signer_name: cstatus === "pending_signature" ? null : "Phạm Quốc Hùng", document_file_id: null, terms_hash: `terms_${e.code}_${e.base}`, terms_summary: { base: String(e.base), position: e.position_id, fte: e.fte }, created_by: "usr_lan", created_at: vn(e.hire_date < "2024-01-01" ? "2024-01-01" : e.hire_date), version: 1 });
    // Cơ cấu thu nhập: bản gốc + thay đổi (nếu có)
    const changes = e.comp_changes ?? [];
    const firstTo = changes[0]?.from ?? null;
    comps.push({ id: `comp_${e.employment_id}_1`, tenant_id: tid, employment_id: e.employment_id, pay_basis: "monthly", base_amount: String(e.base), currency: "VND", allowances: e.allowances, valid_from: e.hire_date, valid_to: firstTo, status: firstTo ? "superseded" : "active", reason: "Theo hợp đồng", contract_revision_id: `ctr_${e.employment_id}_1`, approval_hash: `ap_${e.code}_1`, approved_by: "usr_hung", approved_at: vn(e.hire_date < "2024-01-01" ? "2024-01-01" : e.hire_date), created_by: "usr_trang", created_at: vn(e.hire_date < "2024-01-01" ? "2024-01-01" : e.hire_date), version: 1 });
    changes.forEach((c, i) => comps.push({ id: `comp_${e.employment_id}_${i + 2}`, tenant_id: tid, employment_id: e.employment_id, pay_basis: "monthly", base_amount: String(c.base), currency: "VND", allowances: e.allowances, valid_from: c.from, valid_to: changes[i + 1]?.from ?? null, status: "active", reason: c.reason, contract_revision_id: `ctr_${e.employment_id}_1`, approval_hash: `ap_${e.code}_${i + 2}`, approved_by: "usr_hung", approved_at: vn("2026-11-10", "15:00"), created_by: "usr_trang", created_at: vn("2026-11-09", "10:00"), version: 1 }));
    const acct = `${int(r, 1000, 9999)}${int(r, 100000, 999999)}`;
    benefs.push({ id: `ben_${e.employment_id}_1`, tenant_id: tid, employment_id: e.employment_id, bank_code: pick(r, ["NHA", "NHB", "NHC"]), bank_name: pick(r, ["Ngân hàng A (minh hoạ)", "Ngân hàng B (minh hoạ)", "Ngân hàng C (minh hoạ)"]), account_token: `tok_acct_${e.employment_id}`, account_last4: acct.slice(-4), holder_name_masked: e.name.split(" ").map((w, i, a) => (i === a.length - 1 ? w : `${w[0]}.`)).join(" "), valid_from: e.hire_date, valid_to: null, status: e.status === "prehire" ? "pending_verification" : "active", verified_by: e.status === "prehire" ? null : "usr_trang", verified_at: e.status === "prehire" ? null : vn(e.hire_date, "10:00"), change_request_id: null, created_at: vn(e.hire_date < "2024-01-01" ? "2024-01-01" : e.hire_date), version: 1 });
    statutory.push({ id: `stp_${e.employment_id}_1`, tenant_id: tid, employment_id: e.employment_id, resident: true, dependants: e.dependants, insurance_mode: e.insurance_mode, insurance_base_override: null, confirmed_ins_employee: e.insurance_mode === "confirmed_amount" ? "1890000" : null, confirmed_ins_employer: e.insurance_mode === "confirmed_amount" ? "3870000" : null, insurance_na_reason: e.insurance_mode === "not_applicable" ? "Hợp đồng thực tập, không thuộc đối tượng BH bắt buộc (minh hoạ, cần xác nhận)" : null, pit_mode: e.pit_mode, pit_flat_rate: e.pit_mode === "flat" ? "0.10" : null, pit_none_reason: null, tax_code_masked: `80******${pad(int(r, 10, 99), 2)}`, insurance_no_masked: `01******${pad(int(r, 10, 99), 2)}`, valid_from: e.hire_date, valid_to: null, evidence: e.insurance_mode === "confirmed_amount" ? "Số BH đã được C&B xác nhận cho kỳ (fixture NV001)" : null, status: "active", created_at: vn(e.hire_date < "2024-01-01" ? "2024-01-01" : e.hire_date), version: 1 });
    if (e.entity === LE && int(r, 0, 9) === 0) docs.push({ id: `doc_${e.employment_id}_cccd`, tenant_id: tid, employment_id: e.employment_id, kind: "national_id", title: "CCCD (bản chụp)", file_id: null, classification: "restricted", expires_on: null, status: "pending_review", created_at: now });
  }
  // Tái tuyển (T013): người NV045 từng có hợp đồng cũ đã kết thúc năm 2024 (cùng Person, Employment khác)
  employments.push({ id: "emp_nv045_old", tenant_id: T, legal_entity_id: LE, person_id: "per_nv045", employee_code: "NV2019-031", employment_type: "full_time", work_status: "official", pay_group_id: "pg_main", location_id: "loc_hn", work_email: null, hire_date: "2019-07-01", probation_end: null, exit_date: "2024-08-31", last_work_date: "2024-08-30", status: "ended", source: "import_2024", created_at: vn("2024-01-01"), updated_at: vn("2024-09-01"), version: 2 });
  assignments.push({ id: "asg_emp_nv045_old_1", tenant_id: T, employment_id: "emp_nv045_old", position_id: "pos_mkt_content", unit_id: "u_mkt", manager_employment_id: "emp_nv037", fte: "1", cost_center: "CC100", valid_from: "2019-07-01", valid_to: "2024-08-31", source_change_id: null, recorded_at: vn("2024-01-01"), version: 1 });

  add("persons", persons);
  add("employments", employments);
  add("assignments", assignments);
  add("contract_revisions", contracts);
  add("compensation_revisions", comps);
  add("beneficiary_versions", benefs);
  add("statutory_profiles", statutory);
  add("personal_documents", docs);
  return tables;
}

export interface DemoUser { id: string; name: string; email: string; tenant: string; roles: string[]; scope_mode: "entity" | "units" | "self"; unit_ids: string[] | null; entity_ids: string[] | null; employment_id: string | null; label: string }

export const DEMO_USERS: DemoUser[] = [
  { id: "usr_bao", name: "Trần Minh Bảo", email: "bao@example.com", tenant: T, roles: ["ceo"], scope_mode: "entity", unit_ids: null, entity_ids: null, employment_id: null, label: "CEO / Lãnh đạo (tổng hợp, không xem lương cá nhân)" },
  { id: "usr_lan", name: "Nguyễn Lan Anh", email: "lan@example.com", tenant: T, roles: ["hr_ops"], scope_mode: "entity", unit_ids: null, entity_ids: null, employment_id: "emp_nv092", label: "HR nghiệp vụ (hồ sơ, công, phép; không xem lương)" },
  { id: "usr_trang", name: "Lê Thu Trang", email: "trang@example.com", tenant: T, roles: ["cb_maker"], scope_mode: "entity", unit_ids: null, entity_ids: [LE], employment_id: "emp_nv095", label: "C&B người lập bảng lương (chỉ pháp nhân TAKI DEMO)" },
  { id: "usr_minh", name: "Đỗ Văn Minh", email: "minh@example.com", tenant: T, roles: ["checker"], scope_mode: "entity", unit_ids: null, entity_ids: [LE], employment_id: "emp_nv097", label: "Kế toán / người kiểm tra, xuất tệp, đối soát" },
  { id: "usr_hung", name: "Phạm Quốc Hùng", email: "hung@example.com", tenant: T, roles: ["final_approver"], scope_mode: "entity", unit_ids: null, entity_ids: [LE], employment_id: "emp_nv091", label: "Người duyệt cuối bảng lương" },
  { id: "usr_nam", name: "Vũ Hải Nam", email: "nam@example.com", tenant: T, roles: ["manager"], scope_mode: "units", unit_ids: ["u_sales_hn"], entity_ids: [LE], employment_id: "emp_nv002", label: "Quản lý nhóm Kinh doanh Hà Nội (18 người)" },
  { id: "usr_my", name: "Đặng Thảo My", email: "my@example.com", tenant: T, roles: ["manager"], scope_mode: "units", unit_ids: ["u_mkt"], entity_ids: [LE], employment_id: "emp_nv037", label: "Trưởng khối Marketing (24 người)" },
  { id: "usr_linh", name: "Hoàng Mai Linh", email: "linh@example.com", tenant: T, roles: ["employee"], scope_mode: "self", unit_ids: null, entity_ids: [LE], employment_id: "emp_nv001", label: "Nhân viên Kinh doanh (chỉ xem của mình)" },
  { id: "usr_huy", name: "Bùi Đức Huy", email: "huy@example.com", tenant: T, roles: ["it_admin"], scope_mode: "entity", unit_ids: null, entity_ids: null, employment_id: "emp_nv100", label: "IT / quản trị hệ thống (không xem lương)" },
  { id: "usr_hoa", name: "Ngô Thanh Hoa", email: "hoa@example.com", tenant: T, roles: ["auditor"], scope_mode: "entity", unit_ids: null, entity_ids: null, employment_id: "emp_nv104", label: "Kiểm toán / bảo vệ dữ liệu (chỉ đọc có mục đích)" },
  { id: "usr_thanh", name: "Lý Văn Thành", email: "thanh@example.com", tenant: BETA, roles: ["ceo", "hr_ops", "cb_maker"], scope_mode: "entity", unit_ids: null, entity_ids: null, employment_id: null, label: "Chủ doanh nghiệp Beta (kiểm thử cách ly)" }
];

export function userTables(): Record<string, Row[]> {
  const created = vn("2024-01-02");
  const users: Row[] = DEMO_USERS.map((u) => ({ id: u.id, name: u.name, email: u.email, status: "active", mfa_enabled: ["cb_maker", "checker", "final_approver", "it_admin"].some((r) => u.roles.includes(r)), is_service: false, created_at: created }));
  users.push({ id: "usr_ai_service", name: "AI service principal", email: "ai-service@demo.taki.invalid", status: "active", mfa_enabled: false, is_service: true, created_at: created });
  const memberships: Row[] = DEMO_USERS.map((u) => ({ id: `mem_${u.id}`, tenant_id: u.tenant, user_id: u.id, roles: u.roles, legal_entity_ids: u.entity_ids, scope_mode: u.scope_mode, unit_ids: u.unit_ids, employment_id: u.employment_id, field_denies: [], status: "active", valid_from: "2024-01-01", valid_to: null, created_at: created, updated_at: created, version: 1 }));
  return { users, memberships };
}

export const DEMO_LOGINS = DEMO_USERS.map((u) => ({ email: u.email, name: u.name, label: u.label, tenant: u.tenant === T ? "TAKI GROUP (minh hoạ)" : "Công ty Beta" }));
