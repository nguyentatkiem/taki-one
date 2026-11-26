/**
 * Bộ tính lương xác định (docs/01_product.md mục 11-12, docs/02_data_api.md mục 9).
 * - Thư viện thuần: không gọi mạng, không gọi LLM, không đọc đồng hồ hệ thống. Cùng input + engine version → cùng output hash (T060).
 * - Decimal độ chính xác cao; làm tròn theo policy ở stage dòng (line), tổng tính từ dòng đã làm tròn nên luôn khớp (T057).
 * - Không hằng số 26 ngày: chuẩn công lấy từ lịch kỳ của người đó theo strategy (T051); thay lương giữa kỳ chia đoạn hiệu lực (T050).
 * - Rule pack chưa xác minh: chặn ở chế độ live, chạy được ở demo với nhãn rõ (T055).
 * - Net âm tạo blocker, không tạo khoản chi âm (T058). Khoản thưởng chưa duyệt không vào payable (T072).
 * - Reimbursement không là lương chịu thuế (T054); phụ cấp tách treatment thuế/BH (T053).
 */
import { D, dstr, dsum, roundTo, type Decimal, type RoundingMode } from "./decimal";
import { hashPayload } from "./hash";
import { segmentPeriod, type DateRange } from "./temporal";

export const ENGINE_VERSION = "people-payroll-engine@1.0.0";

export interface PitBracket {
  /** Ngưỡng trên của bậc (thu nhập tính thuế/tháng), null = không giới hạn. */
  upto: string | null;
  rate: string;
}

export interface RulePackData {
  id: string;
  version: number;
  status: "draft" | "validated" | "reviewed" | "active" | "retired" | "needs_review";
  /** Đã được chuyên viên xác minh nguồn, đối tượng, hiệu lực. */
  verified: boolean;
  jurisdiction: string;
  effective_from: string;
  effective_to: string | null;
  basis: "payment_date" | "earning_period";
  pit: {
    personal_relief: string;
    dependant_relief: string;
    brackets: PitBracket[];
    non_resident_rate: string;
    /** Phần chênh lệch tiền OT so với giờ thường không tính thuế. */
    ot_premium_exempt: boolean;
  };
  insurance: {
    employee: { code: string; label: string; rate: string }[];
    employer: { code: string; label: string; rate: string }[];
    base_cap: string | null;
    base_floor: string | null;
  };
  overtime: { weekday: string; weekend: string; holiday: string; night_premium: string; night_ot_extra: string };
}

export interface PayPolicyData {
  id: string;
  version: number;
  /** monthly_calendar: lương tháng × phút trả / phút chuẩn theo lịch kỳ; monthly_fixed_divisor: chia số ngày cố định được duyệt; hourly: theo giờ. */
  strategy: "monthly_calendar" | "monthly_fixed_divisor" | "hourly";
  divisor_days?: string | null;
  minutes_per_day: number;
  rounding: { stage: "line"; unit: string; mode: RoundingMode };
  ot_base: "base_only" | "base_plus_insurable_allowance";
}

export interface AllowanceInput {
  code: string;
  label: string;
  amount: string;
  taxable: boolean;
  insurable: boolean;
  /** true: chia theo tỷ lệ công; false: trả đủ nếu có hiệu lực ngày cuối kỳ. */
  prorate: boolean;
}

export interface CompSegmentInput extends DateRange {
  id: string;
  pay_basis: "monthly" | "hourly";
  base: string;
  allowances: AllowanceInput[];
}

export interface TimeDayInput {
  date: string;
  /** Phút chuẩn theo lịch (đã gồm ngày lễ có hưởng lương). */
  standard_minutes: number;
  /** Phút được trả: công thường + nghỉ hưởng lương + lễ. */
  paid_minutes: number;
  unpaid_minutes: number;
  night_regular_minutes: number;
  ot: { minutes: number; day_type: "weekday" | "weekend" | "holiday"; night: boolean }[];
}

export interface VariableItemInput {
  id: string;
  code: string;
  label: string;
  category: "bonus" | "commission" | "reimbursement" | "deduction" | "advance_recovery" | "adjustment";
  amount: string;
  taxable: boolean;
  insurable: boolean;
  approved: boolean;
  source_ref: string;
}

export type InsuranceInput =
  | { mode: "rule_pack"; base_override?: string | null }
  | { mode: "confirmed_amount"; employee_amount: string; employer_amount?: string | null }
  | { mode: "not_applicable"; reason: string };

export type PitInput = { mode: "progressive" } | { mode: "flat"; rate: string } | { mode: "none"; reason: string };

export interface PayrollCalcInput {
  employment_id: string;
  employee_code: string;
  period: { from: string; to: string; payment_date: string };
  calc_mode: "demo" | "live";
  policy: PayPolicyData;
  rule_pack: RulePackData;
  comp_segments: CompSegmentInput[];
  /** Lịch chuẩn của kỳ (dùng làm mẫu số), độc lập với việc người đó vào/ra giữa kỳ. */
  standard_days: { date: string; standard_minutes: number }[];
  time_days: TimeDayInput[];
  variable_items: VariableItemInput[];
  statutory: { resident: boolean; dependants: number; insurance: InsuranceInput; pit: PitInput };
  /** Nguồn dữ liệu công đã đủ (snapshot locked hoặc preview có nhãn). */
  time_source: { snapshot_id: string | null; locked: boolean };
  /** full: lương + phụ cấp + công + khoản biến đổi; variable_only: kỳ ngoài chu kỳ chỉ chi khoản biến đổi đã duyệt. */
  calc_scope?: "full" | "variable_only";
}

export type LineCategory = "earning" | "reimbursement" | "insurance_employee" | "insurance_employer" | "tax" | "deduction" | "info";

export interface CalcLine {
  seq: number;
  code: string;
  label: string;
  category: LineCategory;
  amount: string;
  raw: string;
  formula: string;
  inputs: Record<string, string>;
  taxable: boolean;
  insurable: boolean;
  source_refs: string[];
  segment?: { from: string; to: string };
}

export interface CalcIssue {
  severity: "blocker" | "warning" | "info";
  code: string;
  message: string;
}

export interface CalcTotals {
  gross: string;
  taxable_gross: string;
  insurance_base: string;
  insurance_employee: string;
  insurance_employer: string;
  personal_relief: string;
  taxable_income: string;
  pit: string;
  deductions: string;
  reimbursements: string;
  net: string;
  /** null khi net âm hoặc còn blocker: không tạo khoản chi. */
  payable: string | null;
  employer_cost: string;
  standard_minutes: number;
  paid_minutes: number;
}

export interface CalcResult {
  employment_id: string;
  employee_code: string;
  engine_version: string;
  lines: CalcLine[];
  totals: CalcTotals;
  issues: CalcIssue[];
  input_hash: string;
  output_hash: string;
  rule_pack: { id: string; version: number; verified: boolean };
  demo_unverified: boolean;
}

export class RulePackUnverifiedError extends Error {
  constructor(public rulePackId: string) {
    super(`Rule pack ${rulePackId} chưa được xác minh; chặn tính lương ở chế độ live`);
  }
}

export class GrossUpError extends Error {
  constructor(message: string, public trace: { iteration: number; gross: string; net: string }[]) {
    super(message);
  }
}

/** Thuế TNCN luỹ tiến theo bậc tháng. Thu nhập tính thuế ≤ 0 → 0. */
export function progressivePit(taxableIncome: Decimal, brackets: PitBracket[]): { tax: Decimal; parts: { from: string; to: string | null; rate: string; tax: string }[] } {
  let prev = D(0);
  let tax = D(0);
  const parts: { from: string; to: string | null; rate: string; tax: string }[] = [];
  if (taxableIncome.lte(0)) return { tax, parts };
  for (const b of brackets) {
    const upper = b.upto === null ? null : D(b.upto);
    const top = upper === null ? taxableIncome : (upper.lt(taxableIncome) ? upper : taxableIncome);
    if (top.gt(prev)) {
      const t = top.minus(prev).mul(D(b.rate));
      tax = tax.plus(t);
      parts.push({ from: dstr(prev), to: upper === null ? null : dstr(upper), rate: b.rate, tax: dstr(t) });
    }
    if (upper === null || upper.gte(taxableIncome)) break;
    prev = upper;
  }
  return { tax, parts };
}

function sumMinutes(days: { standard_minutes?: number; paid_minutes?: number }[], key: "standard_minutes" | "paid_minutes"): number {
  return days.reduce((a, d) => a + (d[key] ?? 0), 0);
}

export function calculatePayroll(input: PayrollCalcInput): CalcResult {
  const { policy, rule_pack: rp } = input;
  if (input.calc_mode === "live" && (!rp.verified || rp.status !== "active")) throw new RulePackUnverifiedError(rp.id);

  const issues: CalcIssue[] = [];
  const lines: CalcLine[] = [];
  const unit = D(policy.rounding.unit);
  const mode = policy.rounding.mode;
  const R = (v: Decimal) => roundTo(v, unit, mode);
  let seq = 0;
  const push = (l: Omit<CalcLine, "seq" | "amount" | "raw"> & { raw: Decimal }) => {
    const rounded = R(l.raw);
    lines.push({ ...l, seq: ++seq, raw: dstr(l.raw), amount: dstr(rounded) });
    return rounded;
  };

  const variableOnly = input.calc_scope === "variable_only";
  if (!input.time_source.locked && !variableOnly) {
    if (input.calc_mode === "live") issues.push({ severity: "blocker", code: "TIMESHEET_NOT_LOCKED", message: "Bảng công chưa khoá; chế độ live chỉ đọc snapshot đã khoá" });
    else issues.push({ severity: "warning", code: "TIMESHEET_PREVIEW", message: "Tính thử trên bảng công chưa khoá (chỉ dùng cho demo/xem trước)" });
  }
  if (!rp.verified) issues.push({ severity: "warning", code: "RULE_PACK_UNVERIFIED", message: `Rule pack ${rp.id} v${rp.version} chưa được chuyên viên xác minh; kết quả chỉ để minh hoạ` });

  const standardMinutes = sumMinutes(input.standard_days, "standard_minutes");
  const timeByDate = new Map(input.time_days.map((d) => [d.date, d]));

  let segments: ReturnType<typeof segmentPeriod<CompSegmentInput>> = [];
  try {
    segments = variableOnly ? [] : segmentPeriod(input.period.from, input.period.to, input.comp_segments);
  } catch (e) {
    issues.push({ severity: "blocker", code: "TEMPORAL_OVERLAP", message: (e as Error).message });
  }
  if (!variableOnly && !segments.length && !issues.some((i) => i.code === "TEMPORAL_OVERLAP")) issues.push({ severity: "blocker", code: "COMPONENT_MISSING", message: "Không có cơ cấu thu nhập hiệu lực trong kỳ" });
  if (!variableOnly && standardMinutes <= 0) issues.push({ severity: "blocker", code: "CALENDAR_MISSING", message: "Lịch chuẩn của kỳ không có phút làm việc" });
  if (!variableOnly && !input.time_days.length && segments.some((s) => s.item.pay_basis === "hourly" || policy.strategy !== "monthly_fixed_divisor")) {
    issues.push({ severity: "blocker", code: "SOURCE_INCOMPLETE", message: "Thiếu dữ liệu công của kỳ" });
  }

  // 1. Lương cơ bản và phụ cấp theo từng đoạn hiệu lực
  let otRateBase = D(0);
  const lastDay = input.period.to;
  for (const seg of segments) {
    const days = input.time_days.filter((d) => d.date >= seg.from && d.date < seg.to);
    const paid = sumMinutes(days, "paid_minutes");
    const base = D(seg.item.base);
    let raw: Decimal;
    let formula: string;
    const inputs: Record<string, string> = { base: seg.item.base, paid_minutes: String(paid) };
    if (seg.item.pay_basis === "hourly" || policy.strategy === "hourly") {
      raw = base.mul(paid).div(60);
      formula = "đơn giá giờ × phút được trả / 60";
    } else if (policy.strategy === "monthly_fixed_divisor") {
      const div = D(policy.divisor_days ?? "0");
      if (div.lte(0)) {
        issues.push({ severity: "blocker", code: "POLICY_INVALID", message: "Policy chia ngày cố định thiếu divisor đã duyệt" });
        raw = D(0);
      } else {
        raw = base.div(div).mul(D(paid).div(policy.minutes_per_day));
      }
      inputs.divisor_days = dstr(div);
      formula = "lương tháng / số ngày chia (policy) × ngày được trả";
    } else {
      raw = standardMinutes > 0 ? base.mul(paid).div(standardMinutes) : D(0);
      inputs.standard_minutes = String(standardMinutes);
      formula = "lương tháng × phút được trả / phút chuẩn của kỳ";
    }
    push({ code: "BASE", label: segments.length > 1 ? `Lương cơ bản ${seg.from} → ${seg.to}` : "Lương cơ bản", category: "earning", raw, formula, inputs, taxable: true, insurable: true, source_refs: [`comp:${seg.item.id}`], segment: { from: seg.from, to: seg.to } });
    if (seg.to === lastDay || seg === segments[segments.length - 1]) {
      otRateBase = base;
      if (policy.ot_base === "base_plus_insurable_allowance") otRateBase = otRateBase.plus(dsum(seg.item.allowances.filter((a) => a.insurable).map((a) => a.amount)));
    }
    for (const a of seg.item.allowances) {
      let araw: Decimal;
      let af: string;
      if (a.prorate) {
        araw = standardMinutes > 0 ? D(a.amount).mul(paid).div(standardMinutes) : D(0);
        af = "phụ cấp × phút được trả / phút chuẩn";
      } else {
        const coversEnd = seg.to === input.period.to;
        araw = coversEnd ? D(a.amount) : D(0);
        af = coversEnd ? "phụ cấp cố định, có hiệu lực ngày cuối kỳ" : "không hiệu lực ngày cuối kỳ";
      }
      if (araw.isZero() && !a.prorate) continue;
      push({ code: a.code, label: a.label, category: "earning", raw: araw, formula: af, inputs: { amount: a.amount, paid_minutes: String(paid), standard_minutes: String(standardMinutes) }, taxable: a.taxable, insurable: a.insurable, source_refs: [`comp:${seg.item.id}`], segment: { from: seg.from, to: seg.to } });
    }
  }

  // 2. Làm thêm giờ và phụ cấp ca đêm (hệ số lấy từ rule pack, không nhân một hệ số chung)
  const hourly = standardMinutes > 0 ? otRateBase.mul(60).div(standardMinutes) : D(0);
  const otBuckets = new Map<string, number>();
  let nightRegular = 0;
  for (const d of input.time_days) {
    nightRegular += d.night_regular_minutes;
    for (const o of d.ot) {
      const key = `${o.day_type}${o.night ? "_night" : ""}`;
      otBuckets.set(key, (otBuckets.get(key) ?? 0) + o.minutes);
    }
  }
  let otExempt = D(0);
  for (const [key, minutes] of [...otBuckets.entries()].sort()) {
    if (!minutes) continue;
    const night = key.endsWith("_night");
    const type = key.replace("_night", "") as "weekday" | "weekend" | "holiday";
    let mult = D(rp.overtime[type]);
    if (night) mult = mult.plus(D(rp.overtime.night_premium)).plus(D(rp.overtime.night_ot_extra));
    const raw = hourly.mul(minutes).div(60).mul(mult);
    const rounded = push({ code: `OT_${key.toUpperCase()}`, label: `Làm thêm giờ ${type === "weekday" ? "ngày thường" : type === "weekend" ? "ngày nghỉ hằng tuần" : "ngày lễ"}${night ? " ban đêm" : ""}`, category: "earning", raw, formula: "đơn giá giờ × phút OT được duyệt / 60 × hệ số rule pack", inputs: { hourly_rate: dstr(hourly), minutes: String(minutes), multiplier: dstr(mult) }, taxable: true, insurable: false, source_refs: ["time_snapshot"] });
    if (rp.pit.ot_premium_exempt) {
      const normal = R(hourly.mul(minutes).div(60));
      otExempt = otExempt.plus(rounded.minus(normal));
    }
  }
  if (nightRegular > 0) {
    const raw = hourly.mul(nightRegular).div(60).mul(D(rp.overtime.night_premium));
    push({ code: "NIGHT_PREMIUM", label: "Phụ trội làm việc ban đêm", category: "earning", raw, formula: "đơn giá giờ × phút đêm / 60 × tỷ lệ phụ trội", inputs: { hourly_rate: dstr(hourly), minutes: String(nightRegular), premium: rp.overtime.night_premium }, taxable: true, insurable: false, source_refs: ["time_snapshot"] });
  }

  // 3. Khoản biến đổi: chỉ khoản đã duyệt
  for (const v of input.variable_items) {
    if (!v.approved) {
      issues.push({ severity: "info", code: "VARIABLE_NOT_APPROVED", message: `${v.label} chưa được duyệt nên không đưa vào bảng lương` });
      continue;
    }
    const cat: LineCategory = v.category === "reimbursement" ? "reimbursement" : v.category === "deduction" || v.category === "advance_recovery" ? "deduction" : "earning";
    push({ code: v.code, label: v.label, category: cat, raw: D(v.amount), formula: "khoản đã duyệt theo quy chế", inputs: { amount: v.amount }, taxable: cat === "earning" ? v.taxable : false, insurable: cat === "earning" ? v.insurable : false, source_refs: [v.source_ref] });
  }

  const sumCat = (pred: (l: CalcLine) => boolean) => dsum(lines.filter(pred).map((l) => l.amount));
  const gross = sumCat((l) => l.category === "earning");
  const taxableGross = sumCat((l) => l.category === "earning" && l.taxable).minus(otExempt);
  const reimbursements = sumCat((l) => l.category === "reimbursement");

  // 4. Bảo hiểm: nền tính từ lương hợp đồng đoạn cuối + phụ cấp đóng BH, áp sàn/trần của rule pack
  let insBase = D(0);
  let insEmployee = D(0);
  let insEmployer = D(0);
  const lastSeg = segments[segments.length - 1];
  const ins = input.statutory.insurance;
  if (ins.mode === "not_applicable") {
    issues.push({ severity: "info", code: "INSURANCE_NA", message: `Không tham gia BH bắt buộc: ${ins.reason}` });
  } else if (ins.mode === "confirmed_amount") {
    insEmployee = push({ code: "INS_EMPLOYEE", label: "BH người lao động (số đã xác nhận)", category: "insurance_employee", raw: D(ins.employee_amount), formula: "đầu vào BH đã được C&B xác nhận", inputs: { amount: ins.employee_amount }, taxable: false, insurable: false, source_refs: ["statutory_profile"] });
    if (ins.employer_amount) insEmployer = push({ code: "INS_EMPLOYER", label: "BH doanh nghiệp đóng (số đã xác nhận)", category: "insurance_employer", raw: D(ins.employer_amount), formula: "đầu vào BH đã được C&B xác nhận", inputs: { amount: ins.employer_amount }, taxable: false, insurable: false, source_refs: ["statutory_profile"] });
  } else if (variableOnly) {
    issues.push({ severity: "info", code: "INSURANCE_SKIPPED", message: "Kỳ chỉ chi khoản biến đổi: BH tính ở kỳ lương chính" });
  } else if (lastSeg) {
    const contractual = ins.base_override ? D(ins.base_override) : D(lastSeg.item.base).plus(dsum(lastSeg.item.allowances.filter((a) => a.insurable).map((a) => a.amount)));
    insBase = contractual;
    if (rp.insurance.base_floor && insBase.lt(D(rp.insurance.base_floor))) insBase = D(rp.insurance.base_floor);
    if (rp.insurance.base_cap && insBase.gt(D(rp.insurance.base_cap))) insBase = D(rp.insurance.base_cap);
    for (const r of rp.insurance.employee) {
      insEmployee = insEmployee.plus(push({ code: `INS_EE_${r.code}`, label: `${r.label} (người lao động)`, category: "insurance_employee", raw: insBase.mul(D(r.rate)), formula: "nền đóng × tỷ lệ rule pack", inputs: { base: dstr(insBase), rate: r.rate }, taxable: false, insurable: false, source_refs: [`rule_pack:${rp.id}@${rp.version}`] }));
    }
    for (const r of rp.insurance.employer) {
      insEmployer = insEmployer.plus(push({ code: `INS_ER_${r.code}`, label: `${r.label} (doanh nghiệp)`, category: "insurance_employer", raw: insBase.mul(D(r.rate)), formula: "nền đóng × tỷ lệ rule pack", inputs: { base: dstr(insBase), rate: r.rate }, taxable: false, insurable: false, source_refs: [`rule_pack:${rp.id}@${rp.version}`] }));
    }
  }

  // 5. Thuế TNCN
  const pitMode = input.statutory.pit;
  let relief = D(0);
  let taxableIncome = D(0);
  let pit = D(0);
  if (pitMode.mode === "none") {
    issues.push({ severity: "info", code: "PIT_NONE", message: `Không khấu trừ thuế: ${pitMode.reason}` });
  } else if (pitMode.mode === "flat") {
    taxableIncome = taxableGross;
    pit = push({ code: "PIT", label: "Thuế TNCN khấu trừ (tỷ lệ cố định)", category: "tax", raw: taxableGross.mul(D(pitMode.rate)), formula: "thu nhập chịu thuế × tỷ lệ", inputs: { taxable_gross: dstr(taxableGross), rate: pitMode.rate }, taxable: false, insurable: false, source_refs: [`rule_pack:${rp.id}@${rp.version}`] });
  } else if (!input.statutory.resident) {
    taxableIncome = taxableGross;
    pit = push({ code: "PIT", label: "Thuế TNCN (không cư trú)", category: "tax", raw: taxableGross.mul(D(rp.pit.non_resident_rate)), formula: "thu nhập chịu thuế × thuế suất không cư trú", inputs: { taxable_gross: dstr(taxableGross), rate: rp.pit.non_resident_rate }, taxable: false, insurable: false, source_refs: [`rule_pack:${rp.id}@${rp.version}`] });
  } else {
    relief = D(rp.pit.personal_relief).plus(D(rp.pit.dependant_relief).mul(input.statutory.dependants));
    const ti = taxableGross.minus(insEmployee).minus(relief);
    taxableIncome = ti.gt(0) ? ti : D(0);
    const p = progressivePit(taxableIncome, rp.pit.brackets);
    pit = push({ code: "PIT", label: "Thuế TNCN (biểu luỹ tiến)", category: "tax", raw: p.tax, formula: "Σ (phần thu nhập tính thuế trong bậc × thuế suất bậc)", inputs: { taxable_gross: dstr(taxableGross), insurance_employee: dstr(insEmployee), relief: dstr(relief), taxable_income: dstr(taxableIncome), brackets: JSON.stringify(p.parts) }, taxable: false, insurable: false, source_refs: [`rule_pack:${rp.id}@${rp.version}`] });
  }

  const deductions = sumCat((l) => l.category === "deduction");
  const net = gross.minus(insEmployee).minus(pit).minus(deductions).plus(reimbursements);
  if (net.lt(0)) issues.push({ severity: "blocker", code: "NET_NEGATIVE", message: "Thực lĩnh âm; cần xử lý khoản khấu trừ/điều chỉnh, không tạo khoản chi âm" });
  const blocked = issues.some((i) => i.severity === "blocker");
  const totals: CalcTotals = {
    gross: dstr(gross),
    taxable_gross: dstr(taxableGross),
    insurance_base: dstr(insBase),
    insurance_employee: dstr(insEmployee),
    insurance_employer: dstr(insEmployer),
    personal_relief: dstr(relief),
    taxable_income: dstr(taxableIncome),
    pit: dstr(pit),
    deductions: dstr(deductions),
    reimbursements: dstr(reimbursements),
    net: dstr(net),
    payable: blocked || net.lt(0) ? null : dstr(net),
    employer_cost: dstr(gross.plus(insEmployer)),
    standard_minutes: standardMinutes,
    paid_minutes: sumMinutes(input.time_days, "paid_minutes")
  };
  void timeByDate;
  const { calc_mode: _m, ...hashable } = input;
  const input_hash = hashPayload({ engine: ENGINE_VERSION, input: hashable });
  const output_hash = hashPayload({ engine: ENGINE_VERSION, input_hash, lines: lines.map((l) => [l.code, l.amount, l.raw, l.segment ?? null]), totals, issues: issues.map((i) => [i.severity, i.code]) });
  return {
    employment_id: input.employment_id,
    employee_code: input.employee_code,
    engine_version: ENGINE_VERSION,
    lines,
    totals,
    issues,
    input_hash,
    output_hash,
    rule_pack: { id: rp.id, version: rp.version, verified: rp.verified },
    demo_unverified: !rp.verified
  };
}

export interface RunTotals {
  population: number;
  gross: string;
  net: string;
  payable: string;
  insurance_employee: string;
  insurance_employer: string;
  pit: string;
  employer_cost: string;
  reimbursements: string;
  deductions: string;
  blockers: number;
  warnings: number;
}

export function aggregateRun(results: CalcResult[]): RunTotals {
  const s = (k: keyof CalcTotals) => dstr(dsum(results.map((r) => (r.totals[k] as string | null) ?? "0")));
  return {
    population: results.length,
    gross: s("gross"),
    net: s("net"),
    payable: dstr(dsum(results.map((r) => r.totals.payable ?? "0"))),
    insurance_employee: s("insurance_employee"),
    insurance_employer: s("insurance_employer"),
    pit: s("pit"),
    employer_cost: s("employer_cost"),
    reimbursements: s("reimbursements"),
    deductions: s("deductions"),
    blockers: results.reduce((a, r) => a + r.issues.filter((i) => i.severity === "blocker").length, 0),
    warnings: results.reduce((a, r) => a + r.issues.filter((i) => i.severity === "warning").length, 0)
  };
}

/** Hash phiên bản bảng lương: gắn population, output từng người, totals, rule/policy version (approval bind vào hash này). */
export function runHash(p: { run_id: string; version: number; results: { employment_id: string; output_hash: string }[]; totals: RunTotals; rule_pack_versions: string[]; policy_version: string; snapshot_id: string | null }): string {
  return `run:${hashPayload({
    run_id: p.run_id,
    version: p.version,
    population: [...p.results].sort((a, b) => a.employment_id.localeCompare(b.employment_id)).map((r) => [r.employment_id, r.output_hash]),
    totals: p.totals,
    rules: [...p.rule_pack_versions].sort(),
    policy: p.policy_version,
    snapshot: p.snapshot_id
  }).slice(0, 40)}`;
}

/**
 * Gross-up: tìm gross để net = mục tiêu bằng tìm kiếm nhị phân trên số nguyên, có giới hạn vòng lặp và trace (T059).
 * Không hội tụ → ném GrossUpError kèm trace; không trả kết quả gần đúng im lặng.
 */
export function solveGrossUp(targetNet: string, netOf: (gross: Decimal) => Decimal, opts: { lo?: string; hi?: string; tolerance?: string; maxIterations?: number } = {}): { gross: string; net: string; iterations: number; trace: { iteration: number; gross: string; net: string }[] } {
  const target = D(targetNet);
  let lo = D(opts.lo ?? targetNet);
  let hi = D(opts.hi ?? target.mul(3).toFixed(0));
  const tol = D(opts.tolerance ?? "0");
  const max = opts.maxIterations ?? 80;
  const trace: { iteration: number; gross: string; net: string }[] = [];
  const hiNet = netOf(hi);
  trace.push({ iteration: 0, gross: dstr(hi), net: dstr(hiNet) });
  if (hiNet.lt(target.minus(tol))) throw new GrossUpError("Cận trên không đủ để đạt thực lĩnh mục tiêu; không hội tụ", trace);
  for (let i = 1; i <= max; i++) {
    const mid = lo.plus(hi).div(2).toDecimalPlaces(0, 1);
    const n = netOf(mid);
    trace.push({ iteration: i, gross: dstr(mid), net: dstr(n) });
    if (n.minus(target).abs().lte(tol)) return { gross: dstr(mid), net: dstr(n), iterations: i, trace };
    if (n.lt(target)) lo = mid.plus(1);
    else hi = mid;
    if (lo.gt(hi)) break;
  }
  const last = netOf(hi);
  if (last.minus(target).abs().lte(tol)) return { gross: dstr(hi), net: dstr(last), iterations: trace.length, trace };
  throw new GrossUpError(`Không hội tụ sau ${max} vòng với dung sai ${dstr(tol)}`, trace);
}
