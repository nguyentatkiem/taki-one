/**
 * Ghép input cho engine từ các bản ghi dạng DB (dùng chung cho fixtures và API để không lệch nhau).
 * - Chỉ cơ cấu thu nhập đã duyệt (approved/active/superseded) mới vào lương; bản nháp/chờ duyệt không ảnh hưởng (T016).
 * - Rule pack chọn theo ngày trả hoặc kỳ hưởng theo basis của pack (T056); không hardcode một phiên bản.
 * - Thời gian đọc từ dòng snapshot (bất biến) của kỳ công.
 */
import type { PayPolicyData, PayrollCalcInput, RulePackData, TimeDayInput, VariableItemInput } from "./payroll";

export interface CompRow {
  id: string;
  pay_basis: "monthly" | "hourly";
  base_amount: string | number;
  allowances: { code: string; label: string; amount: string | number; taxable: boolean; insurable: boolean; prorate?: boolean }[] | string;
  valid_from: string;
  valid_to: string | null;
  status: string;
}

export interface StatutoryRow {
  resident: boolean;
  dependants: number;
  insurance_mode: "rule_pack" | "confirmed_amount" | "not_applicable";
  insurance_base_override?: string | number | null;
  confirmed_ins_employee?: string | number | null;
  confirmed_ins_employer?: string | number | null;
  insurance_na_reason?: string | null;
  pit_mode: "progressive" | "flat" | "none";
  pit_flat_rate?: string | number | null;
  pit_none_reason?: string | null;
}

export interface SnapshotDay {
  d: string;
  std: number;
  paid: number;
  unpaid: number;
  night: number;
  ot: { minutes: number; day_type: "weekday" | "weekend" | "holiday"; night: boolean }[];
}

export interface EarningRow {
  id: string;
  code: string;
  label: string;
  category: VariableItemInput["category"];
  amount: string | number;
  taxable: boolean;
  insurable: boolean;
  state: string;
  source_ref: string;
}

export interface RulePackRow {
  id: string;
  revision: number;
  status: RulePackData["status"];
  verified: boolean;
  jurisdiction: string;
  effective_from: string;
  effective_to: string | null;
  basis: RulePackData["basis"];
  data: Pick<RulePackData, "pit" | "insurance" | "overtime"> | string;
}

export interface PolicyRow {
  id: string;
  revision: number;
  strategy: PayPolicyData["strategy"];
  divisor_days: string | number | null;
  minutes_per_day: number;
  rounding: PayPolicyData["rounding"] | string;
  ot_base: PayPolicyData["ot_base"];
}

const PAYABLE_COMP = new Set(["approved", "active", "superseded"]);

const str = (v: string | number | null | undefined) => (v === null || v === undefined ? null : String(v));
const json = <T>(v: T | string): T => (typeof v === "string" ? (JSON.parse(v) as T) : v);
const ymd = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export function toRulePack(r: RulePackRow): RulePackData {
  const d = json(r.data);
  return { id: r.id, version: r.revision, status: r.status, verified: r.verified, jurisdiction: r.jurisdiction, effective_from: ymd(r.effective_from)!, effective_to: ymd(r.effective_to), basis: r.basis, pit: d.pit, insurance: d.insurance, overtime: d.overtime };
}

export function toPolicy(p: PolicyRow): PayPolicyData {
  return { id: p.id, version: p.revision, strategy: p.strategy, divisor_days: str(p.divisor_days), minutes_per_day: p.minutes_per_day, rounding: json(p.rounding), ot_base: p.ot_base };
}

/** Chọn rule pack theo basis: payment_date dùng ngày trả; earning_period dùng ngày cuối kỳ hưởng. */
export function selectRulePack(packs: RulePackRow[], period: { to: string; payment_date: string }, opts: { allowStatuses?: string[] } = {}): RulePackRow | null {
  const allowed = new Set(opts.allowStatuses ?? ["active", "reviewed", "validated"]);
  const hits = packs.filter((p) => {
    if (!allowed.has(p.status)) return false;
    const lastEarning = new Date(Date.parse(`${period.to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const date = p.basis === "payment_date" ? period.payment_date : lastEarning;
    const from = ymd(p.effective_from)!;
    const to = ymd(p.effective_to);
    return from <= date && (to === null || date < to);
  });
  // ưu tiên pack active, rồi revision mới nhất
  return hits.sort((a, b) => (a.status === "active" ? -1 : 0) - (b.status === "active" ? -1 : 0) || b.revision - a.revision)[0] ?? null;
}

export function assemblePayrollInput(p: {
  employment: { id: string; employee_code: string };
  period: { from: string; to: string; payment_date: string };
  calc_mode: "demo" | "live";
  policy: PolicyRow;
  rule_pack: RulePackRow;
  comp: CompRow[];
  statutory: StatutoryRow;
  snapshot: { id: string | null; locked: boolean; days: SnapshotDay[] | string };
  earnings: EarningRow[];
  calc_scope?: "full" | "variable_only";
}): PayrollCalcInput {
  const days = json(p.snapshot.days);
  const comp = p.comp
    .filter((c) => PAYABLE_COMP.has(c.status))
    .map((c) => ({
      id: c.id,
      from: ymd(c.valid_from)!,
      to: ymd(c.valid_to),
      pay_basis: c.pay_basis,
      base: String(c.base_amount),
      allowances: json(c.allowances).map((a) => ({ code: a.code, label: a.label, amount: String(a.amount), taxable: a.taxable, insurable: a.insurable, prorate: a.prorate ?? false }))
    }));
  const s = p.statutory;
  const insurance: PayrollCalcInput["statutory"]["insurance"] =
    s.insurance_mode === "confirmed_amount"
      ? { mode: "confirmed_amount", employee_amount: String(s.confirmed_ins_employee ?? "0"), employer_amount: str(s.confirmed_ins_employer) }
      : s.insurance_mode === "not_applicable"
        ? { mode: "not_applicable", reason: s.insurance_na_reason ?? "Không thuộc đối tượng" }
        : { mode: "rule_pack", base_override: str(s.insurance_base_override) };
  const pit: PayrollCalcInput["statutory"]["pit"] = s.pit_mode === "flat" ? { mode: "flat", rate: String(s.pit_flat_rate ?? "0.1") } : s.pit_mode === "none" ? { mode: "none", reason: s.pit_none_reason ?? "Không khấu trừ" } : { mode: "progressive" };
  const time_days: TimeDayInput[] = days.map((d) => ({ date: d.d, standard_minutes: d.std, paid_minutes: d.paid, unpaid_minutes: d.unpaid, night_regular_minutes: d.night, ot: d.ot }));
  return {
    employment_id: p.employment.id,
    employee_code: p.employment.employee_code,
    period: p.period,
    calc_mode: p.calc_mode,
    policy: toPolicy(p.policy),
    rule_pack: toRulePack(p.rule_pack),
    comp_segments: comp,
    standard_days: days.map((d) => ({ date: d.d, standard_minutes: d.std })),
    time_days,
    variable_items: p.earnings.filter((e) => e.state !== "reversed" && e.state !== "rejected" && e.state !== "paid").map((e) => ({ id: e.id, code: e.code, label: e.label, category: e.category, amount: String(e.amount), taxable: e.taxable, insurable: e.insurable, approved: e.state === "approved", source_ref: e.source_ref })),
    statutory: { resident: s.resident, dependants: s.dependants, insurance, pit },
    time_source: { snapshot_id: p.snapshot.id, locked: p.snapshot.locked },
    calc_scope: p.calc_scope ?? "full"
  };
}
