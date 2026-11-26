/**
 * G4 · lõi tính lương dùng chung (job tính kỳ, replay, chạy thử chính sách, điều chỉnh delta):
 * đọc bản ghi DB → assemblePayrollInput → calculatePayroll → aggregateRun/runHash → ghi kết quả.
 * Không tự cộng tiền ngoài engine; mọi số tiền đi qua @taki/domain (Decimal).
 * Mọi hàm nhận `q` (Queryable) để chạy được trong transaction của route hoặc job.
 */
import type { Queryable } from "@taki/db";
import {
  ENGINE_VERSION, addDays, aggregateRun, assemblePayrollInput, beneficiaryHash, calculatePayroll, D, dstr, dsum, newId, runHash, selectRulePack, totalsHash,
  type CalcResult, type CompRow, type EarningRow, type PayrollCalcInput, type PolicyRow, type RulePackRow, type RunTotals, type SnapshotDay, type StatutoryRow
} from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { dateStr, iso, money as normMoney } from "../../http";

/** Kỳ ngoài chu kỳ chỉ chi khoản biến đổi: BH tính ở kỳ chính, khấu trừ thuế tỷ lệ cố định (giả định minh hoạ như fixture quý III). */
export const OFF_CYCLE_OVERRIDE: Partial<StatutoryRow> = {
  insurance_mode: "not_applicable",
  insurance_na_reason: "Kỳ ngoài chu kỳ: BH tính ở kỳ lương chính (minh hoạ, cần xác nhận)",
  pit_mode: "flat",
  pit_flat_rate: "0.10"
};

export const RULE_PACK_SELECTABLE = ["active", "reviewed", "validated", "retired"];

export interface RunRow {
  id: string;
  legal_entity_id: string;
  pay_group_id: string;
  period: string;
  run_type: "regular" | "off_cycle" | "adjustment" | "final_pay";
  version: number;
  title: string;
  status: string;
  earning_from: string;
  earning_to: string;
  payment_date: string;
  time_snapshot_id: string | null;
  time_snapshot_locked: boolean;
  policy_id: string;
  rule_pack_ids: string[];
  population: string[];
  input_manifest: Record<string, any>;
  input_hash: string | null;
  run_hash: string | null;
  beneficiary_hash: string | null;
  totals: RunTotals | null;
  engine_version: string | null;
  calc_mode: "demo" | "live";
  superseded_by: string | null;
  supersedes_id: string | null;
  maker_id: string;
  checker_id: string | null;
  approver_id: string | null;
  calculated_at: string | null;
  checked_at: string | null;
  approved_at: string | null;
  locked_at: string | null;
  created_at: string;
  updated_at: string;
  calc_job_id: string | null;
  failure_reason: string | null;
}

export const RUN_COLS = "id, legal_entity_id, pay_group_id, period, run_type, version, title, status, earning_from, earning_to, payment_date, time_snapshot_id, time_snapshot_locked, policy_id, rule_pack_ids, population, input_manifest, input_hash, run_hash, beneficiary_hash, totals, engine_version, calc_mode, superseded_by, supersedes_id, maker_id, checker_id, approver_id, calculated_at, checked_at, approved_at, locked_at, created_at, updated_at, calc_job_id, failure_reason";

export function normRun(r: Record<string, any>): RunRow {
  return {
    ...(r as RunRow),
    version: Number(r.version),
    earning_from: dateStr(r.earning_from)!,
    earning_to: dateStr(r.earning_to)!,
    payment_date: dateStr(r.payment_date)!,
    population: (r.population ?? []) as string[],
    rule_pack_ids: (r.rule_pack_ids ?? []) as string[],
    input_manifest: (r.input_manifest ?? {}) as Record<string, any>,
    calculated_at: iso(r.calculated_at),
    checked_at: iso(r.checked_at),
    approved_at: iso(r.approved_at),
    locked_at: iso(r.locked_at),
    created_at: iso(r.created_at)!,
    updated_at: iso(r.updated_at)!
  };
}

export async function loadRun(q: Queryable, id: string): Promise<RunRow | null> {
  const r = (await q.query(`SELECT ${RUN_COLS} FROM payroll_runs WHERE id = $1`, [id])).rows[0];
  return r ? normRun(r) : null;
}

/** Kỳ hưởng [from, to) theo định dạng engine + ngày trả. */
export function runPeriod(run: Pick<RunRow, "earning_from" | "earning_to" | "payment_date">) {
  return { from: run.earning_from, to: addDays(run.earning_to, 1), payment_date: run.payment_date };
}

export function monthBounds(period: string): { from: string; last: string; toExcl: string } {
  const [y, m] = period.split("-").map(Number);
  const from = `${period}-01`;
  const toExcl = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { from, last: addDays(toExcl, -1), toExcl };
}

export function prevPeriod(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

const nm = (v: unknown): string | null => normMoney(v);

export function toPolicyRow(r: Record<string, any>): PolicyRow {
  return { id: r.id, revision: Number(r.revision), strategy: r.strategy, divisor_days: nm(r.divisor_days), minutes_per_day: Number(r.minutes_per_day), rounding: r.rounding, ot_base: r.ot_base };
}

export function toPackRow(r: Record<string, any>): RulePackRow {
  return { id: r.id, revision: Number(r.revision), status: r.status, verified: Boolean(r.verified), jurisdiction: r.jurisdiction, effective_from: dateStr(r.effective_from)!, effective_to: dateStr(r.effective_to), basis: r.basis, data: r.data };
}

function toCompRow(r: Record<string, any>): CompRow {
  return { id: r.id, pay_basis: r.pay_basis, base_amount: nm(r.base_amount) ?? "0", allowances: r.allowances ?? [], valid_from: dateStr(r.valid_from)!, valid_to: dateStr(r.valid_to), status: r.status };
}

function toStatutoryRow(r: Record<string, any>): StatutoryRow {
  return {
    resident: Boolean(r.resident),
    dependants: Number(r.dependants ?? 0),
    insurance_mode: r.insurance_mode,
    insurance_base_override: nm(r.insurance_base_override),
    confirmed_ins_employee: nm(r.confirmed_ins_employee),
    confirmed_ins_employer: nm(r.confirmed_ins_employer),
    insurance_na_reason: r.insurance_na_reason ?? null,
    pit_mode: r.pit_mode,
    pit_flat_rate: nm(r.pit_flat_rate),
    pit_none_reason: r.pit_none_reason ?? null
  };
}

function toEarningRow(r: Record<string, any>, stateOverride?: string): EarningRow & { scheme_id: string | null } {
  return { id: r.id, code: r.code, label: r.label, category: r.category, amount: nm(r.amount) ?? "0", taxable: Boolean(r.taxable), insurable: Boolean(r.insurable), state: stateOverride ?? r.state, source_ref: r.source_ref, scheme_id: r.scheme_id ?? null };
}

/** Thông số một lần tính (kỳ thật hoặc kỳ ảo cho chạy thử chính sách). */
export interface RunSpec {
  id: string;
  legal_entity_id: string;
  pay_group_id: string;
  period: string;
  run_type: RunRow["run_type"];
  version: number;
  earning_from: string;
  earning_to: string;
  payment_date: string;
  time_snapshot_id: string | null;
  policy_id: string;
  rule_pack_ids: string[];
  population: string[];
  calc_scope: "full" | "variable_only";
  variable_scheme_ids: string[];
  statutory_override: Partial<StatutoryRow> | null;
  calc_mode: "demo" | "live";
}

export function specOf(run: RunRow): RunSpec {
  const m = run.input_manifest ?? {};
  return {
    id: run.id,
    legal_entity_id: run.legal_entity_id,
    pay_group_id: run.pay_group_id,
    period: run.period,
    run_type: run.run_type,
    version: run.version,
    earning_from: run.earning_from,
    earning_to: run.earning_to,
    payment_date: run.payment_date,
    time_snapshot_id: run.time_snapshot_id,
    policy_id: run.policy_id,
    rule_pack_ids: run.rule_pack_ids,
    population: run.population,
    calc_scope: m.calc_scope === "variable_only" ? "variable_only" : "full",
    variable_scheme_ids: Array.isArray(m.variable_scheme_ids) ? m.variable_scheme_ids : [],
    statutory_override: m.statutory_override ?? null,
    calc_mode: run.calc_mode
  };
}

export interface SnapshotInfo { id: string; kind: "preview" | "locked"; lock_hash: string; time_period_id: string; period: string | null }

export async function loadSnapshot(q: Queryable, id: string): Promise<SnapshotInfo | null> {
  const r = (await q.query("SELECT s.id, s.kind, s.lock_hash, s.time_period_id, tp.period, tp.legal_entity_id FROM time_snapshots s LEFT JOIN time_periods tp ON tp.id = s.time_period_id WHERE s.id = $1", [id])).rows[0];
  return r ? { id: r.id, kind: r.kind, lock_hash: r.lock_hash, time_period_id: r.time_period_id, period: r.period ?? null } : null;
}

/** Các dòng/kỳ thuộc cùng chuỗi phiên bản (để khoản biến đổi đã "paid" bởi chính chuỗi này vẫn được tính lại). */
async function lineageIds(q: Queryable, spec: RunSpec): Promise<string[]> {
  const r = await q.query<{ id: string }>("SELECT id FROM payroll_runs WHERE pay_group_id = $1 AND period = $2 AND run_type = $3", [spec.pay_group_id, spec.period, spec.run_type]);
  return [...new Set([spec.id, ...r.rows.map((x) => x.id)])];
}

export interface Gathered {
  policy: PolicyRow;
  pack: RulePackRow;
  snapshot: SnapshotInfo | null;
  snapshotDays: Map<string, SnapshotDay[]>;
  employees: Map<string, { id: string; employee_code: string; person_id: string }>;
  comp: Map<string, CompRow[]>;
  statutory: Map<string, { id: string; row: StatutoryRow }>;
  earnings: Map<string, (EarningRow & { scheme_id: string | null })[]>;
  beneficiaries: Map<string, { id: string; token: string }>;
}

/** Đọc mọi nguồn cần cho một lần tính (bản ghi bất biến hoặc có hiệu lực), theo lô. */
export async function gatherInputs(q: Queryable, spec: RunSpec, employmentIds: string[]): Promise<Gathered> {
  const pol = (await q.query("SELECT id, revision, strategy, divisor_days, minutes_per_day, rounding, ot_base FROM pay_policies WHERE id = $1", [spec.policy_id])).rows[0];
  if (!pol) throw new Error(`Không tìm thấy chính sách ${spec.policy_id}`);
  const packRows = (await q.query("SELECT id, revision, status, verified, jurisdiction, effective_from, effective_to, basis, data FROM rule_packs WHERE id = ANY($1)", [spec.rule_pack_ids])).rows.map(toPackRow);
  if (!packRows.length) throw new Error("Kỳ lương chưa gắn bộ quy tắc thuế/BH");
  const period = runPeriod(spec);
  const pack = selectRulePack(packRows, { to: period.to, payment_date: spec.payment_date }, { allowStatuses: RULE_PACK_SELECTABLE }) ?? packRows[0];
  const snapshot = spec.time_snapshot_id ? await loadSnapshot(q, spec.time_snapshot_id) : null;
  const snapshotDays = new Map<string, SnapshotDay[]>();
  if (snapshot) {
    const rows = (await q.query<{ employment_id: string; days: SnapshotDay[] }>("SELECT employment_id, days FROM time_snapshot_rows WHERE snapshot_id = $1 AND employment_id = ANY($2)", [snapshot.id, employmentIds])).rows;
    for (const r of rows) snapshotDays.set(r.employment_id, r.days ?? []);
  }
  const employees = new Map<string, { id: string; employee_code: string; person_id: string }>();
  for (const r of (await q.query<{ id: string; employee_code: string; person_id: string }>("SELECT id, employee_code, person_id FROM employments WHERE id = ANY($1)", [employmentIds])).rows) employees.set(r.id, r);
  const comp = new Map<string, CompRow[]>();
  for (const r of (await q.query("SELECT id, employment_id, pay_basis, base_amount, allowances, valid_from, valid_to, status FROM compensation_revisions WHERE employment_id = ANY($1) ORDER BY valid_from, id", [employmentIds])).rows) {
    const arr = comp.get(r.employment_id) ?? [];
    arr.push(toCompRow(r));
    comp.set(r.employment_id, arr);
  }
  const statutory = new Map<string, { id: string; row: StatutoryRow }>();
  const lastDay = spec.earning_to;
  for (const r of (await q.query("SELECT * FROM statutory_profiles WHERE employment_id = ANY($1) AND status IN ('active','superseded') AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC, created_at DESC", [employmentIds, lastDay])).rows) {
    if (!statutory.has(r.employment_id)) statutory.set(r.employment_id, { id: r.id, row: toStatutoryRow(r) });
  }
  const lineage = new Set(await lineageIds(q, spec));
  // Khoản biến đổi đã gắn cho kỳ ngoài chu kỳ khác (chưa huỷ) không được tính thêm ở kỳ chính (tránh trả hai lần)
  const reserved = new Set<string>();
  if (spec.calc_scope === "full") {
    const oc = (await q.query<{ input_manifest: Record<string, any> }>("SELECT input_manifest FROM payroll_runs WHERE period = $1 AND run_type = 'off_cycle' AND status <> 'cancelled' AND superseded_by IS NULL AND legal_entity_id = $2", [spec.period, spec.legal_entity_id])).rows;
    for (const r of oc) for (const s of (r.input_manifest?.variable_scheme_ids ?? []) as string[]) reserved.add(s);
  }
  const earnings = new Map<string, (EarningRow & { scheme_id: string | null })[]>();
  const evRows = (await q.query("SELECT id, employment_id, scheme_id, period, code, label, category, source_ref, amount, state, taxable, insurable, payroll_run_id, created_at FROM earning_events WHERE employment_id = ANY($1) AND period = $2 ORDER BY created_at, id", [employmentIds, spec.period])).rows;
  for (const r of evRows) {
    if (spec.calc_scope === "variable_only" && !(r.scheme_id && spec.variable_scheme_ids.includes(r.scheme_id))) continue;
    if (spec.calc_scope === "full" && r.scheme_id && reserved.has(r.scheme_id)) continue;
    let state: string = r.state;
    if (state === "paid") {
      if (!r.payroll_run_id || !lineage.has(r.payroll_run_id)) continue;
      state = "approved";
    }
    if (state === "reversed" || state === "rejected") continue;
    const arr = earnings.get(r.employment_id) ?? [];
    arr.push(toEarningRow(r, state));
    earnings.set(r.employment_id, arr);
  }
  const beneficiaries = new Map<string, { id: string; token: string }>();
  for (const r of (await q.query("SELECT id, employment_id, account_token FROM beneficiary_versions WHERE employment_id = ANY($1) AND status = 'active' AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC, created_at DESC", [employmentIds, spec.payment_date])).rows) {
    if (!beneficiaries.has(r.employment_id)) beneficiaries.set(r.employment_id, { id: r.id, token: r.account_token });
  }
  return { policy: toPolicyRow(pol), pack, snapshot, snapshotDays, employees, comp, statutory, earnings, beneficiaries };
}

export interface ExtraIssue { severity: "blocker" | "warning"; code: string; message: string; waivable: boolean }

export interface EmployeeCalc {
  calc_id: string;
  employment_id: string;
  employee_code: string;
  person_id: string;
  input: PayrollCalcInput;
  result: CalcResult;
  manifest: Record<string, unknown>;
  extra: ExtraIssue[];
  beneficiary: { id: string; token: string } | null;
}

const DEFAULT_STATUTORY: StatutoryRow = { resident: true, dependants: 0, insurance_mode: "not_applicable", insurance_na_reason: "Thiếu hồ sơ thuế/BH hiệu lực", pit_mode: "none", pit_none_reason: "Thiếu hồ sơ thuế/BH hiệu lực" };

export function calcIdFor(runId: string, employeeCode: string): string {
  return `pc_${runId}_${employeeCode.toLowerCase()}`;
}

/** Tính một người bằng engine (không ghi DB). */
export function calcEmployee(spec: RunSpec, g: Gathered, employmentId: string): EmployeeCalc {
  const emp = g.employees.get(employmentId);
  if (!emp) throw new Error(`Không tìm thấy hồ sơ ${employmentId}`);
  const extra: ExtraIssue[] = [];
  const st = g.statutory.get(employmentId);
  if (!st) extra.push({ severity: "blocker", code: "STATUTORY_MISSING", message: "Thiếu hồ sơ thuế/BH có hiệu lực trong kỳ", waivable: false });
  const statutory: StatutoryRow = { ...(st?.row ?? DEFAULT_STATUTORY), ...(spec.statutory_override ?? {}) };
  const earnings = g.earnings.get(employmentId) ?? [];
  const input = assemblePayrollInput({
    employment: { id: emp.id, employee_code: emp.employee_code },
    period: runPeriod(spec),
    calc_mode: spec.calc_mode,
    policy: g.policy,
    rule_pack: g.pack,
    comp: g.comp.get(employmentId) ?? [],
    statutory,
    snapshot: { id: g.snapshot?.id ?? null, locked: g.snapshot?.kind === "locked", days: g.snapshotDays.get(employmentId) ?? [] },
    earnings,
    calc_scope: spec.calc_scope
  });
  const result = calculatePayroll(input);
  const ben = g.beneficiaries.get(employmentId) ?? null;
  const manifest = {
    snapshot_id: input.time_source.snapshot_id,
    snapshot_locked: input.time_source.locked,
    comp_ids: input.comp_segments.map((c) => c.id),
    earning_ids: input.variable_items.map((v) => v.id),
    earning_states: Object.fromEntries(earnings.map((e) => [e.id, e.state])),
    rule_pack: `${g.pack.id}@${g.pack.revision}`,
    rule_pack_state: { status: g.pack.status, verified: g.pack.verified, effective_from: g.pack.effective_from, effective_to: g.pack.effective_to },
    policy: `${g.policy.id}@${g.policy.revision}`,
    statutory: st?.id ?? null,
    calc_scope: spec.calc_scope,
    statutory_override: spec.statutory_override ?? null,
    beneficiary_version_id: ben?.id ?? null,
    engine_version: ENGINE_VERSION
  };
  return { calc_id: calcIdFor(spec.id, emp.employee_code), employment_id: emp.id, employee_code: emp.employee_code, person_id: emp.person_id, input, result, manifest, extra, beneficiary: ben };
}

export interface ComputedRun {
  calcs: EmployeeCalc[];
  totals: RunTotals;
  run_hash: string;
  input_hash: string;
  beneficiary_hash: string;
  totals_hash: string;
  policy_version: string;
  rule_pack_versions: string[];
  pack: RulePackRow;
}

/** Tính cả kỳ (đọc bằng q, không ghi). Ném RulePackUnverifiedError ở chế độ live nếu rule pack chưa xác minh. */
export async function computeRun(q: Queryable, spec: RunSpec): Promise<ComputedRun> {
  const g = await gatherInputs(q, spec, spec.population);
  const calcs = spec.population.filter((id) => g.employees.has(id)).map((id) => calcEmployee(spec, g, id));
  const results = calcs.map((c) => c.result);
  const totals = aggregateRun(results);
  const rule_pack_versions = [`${g.pack.id}@${g.pack.revision}`];
  const policy_version = `${g.policy.id}@${g.policy.revision}`;
  const run_hash = runHash({ run_id: spec.id, version: spec.version, results, totals, rule_pack_versions, policy_version, snapshot_id: spec.time_snapshot_id });
  const beneficiary_hash = beneficiaryHash(calcs.filter((c) => c.beneficiary).map((c) => ({ employment_id: c.employment_id, beneficiary_version_id: c.beneficiary!.id, token: c.beneficiary!.token })));
  const input_hash = `in:${hashPayload(results.map((x) => x.input_hash)).slice(0, 32)}`;
  return { calcs, totals, run_hash, input_hash, beneficiary_hash, totals_hash: totalsHash(totals as never), policy_version, rule_pack_versions, pack: g.pack };
}

/**
 * Hash người nhận hiện tại của population (để phát hiện đổi tài khoản sau khi duyệt, T067).
 * Cùng công thức với lúc tính: phiên bản người nhận active có hiệu lực tại ngày trả.
 */
export async function currentBeneficiaryHash(q: Queryable, run: Pick<RunRow, "population" | "payment_date">): Promise<string> {
  const rows = (await q.query("SELECT id, employment_id, account_token FROM beneficiary_versions WHERE employment_id = ANY($1) AND status = 'active' AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC, created_at DESC", [run.population, run.payment_date])).rows;
  const seen = new Map<string, { id: string; token: string }>();
  for (const r of rows) if (!seen.has(r.employment_id)) seen.set(r.employment_id, { id: r.id, token: r.account_token });
  return beneficiaryHash([...seen.entries()].map(([employment_id, b]) => ({ employment_id, beneficiary_version_id: b.id, token: b.token })));
}

// ---------- phát hiện vấn đề (dùng cho job tính và chạy lại kiểm tra) ----------

export interface CalcView {
  calc_id: string;
  employment_id: string;
  employee_code: string;
  person_id: string | null;
  totals: Record<string, any>;
  issues: { severity: string; code: string; message: string }[];
  manifest: Record<string, any>;
  has_beneficiary: boolean;
}

export interface DesiredIssue {
  id: string;
  calculation_id: string | null;
  employment_id: string | null;
  severity: "blocker" | "warning" | "info";
  code: string;
  message: string;
  waivable: boolean;
  expected?: string | null;
  actual?: string | null;
  evidence?: unknown;
}

const RUN_LEVEL_ENGINE = new Set(["TIMESHEET_PREVIEW", "RULE_PACK_UNVERIFIED", "TIMESHEET_NOT_LOCKED"]);

export async function previousNetByEmployment(q: Queryable, run: Pick<RunRow, "pay_group_id" | "period" | "run_type">): Promise<{ run_id: string | null; net: Map<string, string>; gross: string | null }> {
  if (run.run_type !== "regular") return { run_id: null, net: new Map(), gross: null };
  const prev = (await q.query<{ id: string; totals: Record<string, any> }>("SELECT id, totals FROM payroll_runs WHERE pay_group_id = $1 AND period = $2 AND run_type = 'regular' AND status = 'locked' ORDER BY version DESC LIMIT 1", [run.pay_group_id, prevPeriod(run.period)])).rows[0];
  if (!prev) return { run_id: null, net: new Map(), gross: null };
  const rows = (await q.query<{ employment_id: string; net: string }>("SELECT employment_id, totals->>'net' AS net FROM payroll_calculations WHERE run_id = $1", [prev.id])).rows;
  return { run_id: prev.id, net: new Map(rows.map((r) => [r.employment_id, r.net])), gross: prev.totals?.gross ?? null };
}

/** Danh sách vấn đề mong muốn của một kỳ từ kết quả tính (engine + kiểm tra dữ liệu). drift: các cảnh báo đầu vào đổi sau khi tính. */
export async function detectIssues(q: Queryable, run: RunRow, calcs: CalcView[], opts: { drift?: Map<string, string[]> } = {}): Promise<DesiredIssue[]> {
  const out: DesiredIssue[] = [];
  const runLevel = new Map<string, { severity: "blocker" | "warning"; message: string; count: number }>();
  const prev = await previousNetByEmployment(q, run);
  const persons = new Map<string, string[]>();
  for (const c of calcs) {
    if (c.person_id) persons.set(c.person_id, [...(persons.get(c.person_id) ?? []), c.employee_code]);
    for (const i of c.issues) {
      if (RUN_LEVEL_ENGINE.has(i.code)) {
        const cur = runLevel.get(i.code);
        runLevel.set(i.code, { severity: i.severity === "blocker" ? "blocker" : "warning", message: i.message, count: (cur?.count ?? 0) + 1 });
        continue;
      }
      if (i.severity === "blocker") out.push({ id: `pi_${c.calc_id}_${i.code.toLowerCase()}`, calculation_id: c.calc_id, employment_id: c.employment_id, severity: "blocker", code: i.code, message: i.message, waivable: false, actual: i.code === "NET_NEGATIVE" ? c.totals.net ?? null : null });
      else if (i.code === "VARIABLE_NOT_APPROVED") out.push({ id: `pi_${c.calc_id}_variable_not_approved`, calculation_id: c.calc_id, employment_id: c.employment_id, severity: "warning", code: "VARIABLE_NOT_APPROVED", message: `${i.message} (không tự đưa vào; cần duyệt theo quy chế rồi tính lại)`, waivable: true });
      else if (i.severity === "warning" && i.code !== "VARIABLE_NOT_APPROVED") out.push({ id: `pi_${c.calc_id}_${i.code.toLowerCase()}`, calculation_id: c.calc_id, employment_id: c.employment_id, severity: "warning", code: i.code, message: i.message, waivable: false });
    }
    const pv = prev.net.get(c.employment_id);
    if (pv && D(pv).gt(0) && c.totals.net !== undefined && c.totals.net !== null) {
      const delta = D(c.totals.net).minus(pv).div(pv);
      if (delta.abs().gt(0.3)) out.push({ id: `pi_${c.calc_id}_variance`, calculation_id: c.calc_id, employment_id: c.employment_id, severity: "warning", code: "VARIANCE_HIGH", message: `Thực lĩnh thay đổi ${delta.mul(100).toDecimalPlaces(1).toFixed()}% so với kỳ trước (cần xem trace: hoa hồng, công, thay lương)`, waivable: true, expected: pv, actual: c.totals.net });
    }
    if (c.totals.payable && D(c.totals.payable).gt(0) && !c.has_beneficiary) out.push({ id: `pi_${c.calc_id}_bank_missing`, calculation_id: c.calc_id, employment_id: c.employment_id, severity: "blocker", code: "BANK_MISSING", message: "Chưa có tài khoản nhận lương đã xác minh có hiệu lực tại ngày trả", waivable: false });
    if (c.manifest?.calc_scope !== "variable_only" && D(c.totals.gross ?? "0").isZero() && Number(c.totals.standard_minutes ?? 0) > 0) out.push({ id: `pi_${c.calc_id}_zero_gross`, calculation_id: c.calc_id, employment_id: c.employment_id, severity: "warning", code: "MIN_MAX_UNUSUAL", message: "Không phát sinh thu nhập trong kỳ dù có lịch chuẩn (kiểm tra ngày vào/ra, công)", waivable: true });
    const drift = opts.drift?.get(c.employment_id);
    if (drift?.length) out.push({ id: `pi_${c.calc_id}_input_changed`, calculation_id: c.calc_id, employment_id: c.employment_id, severity: "warning", code: "INPUT_CHANGED", message: `Đầu vào đã thay đổi sau khi tính: ${drift.join("; ")}. Cần tính lại (tạo phiên bản mới).`, waivable: false, evidence: drift });
  }
  for (const [pid, codes] of persons) if (codes.length > 1) out.push({ id: `pi_${run.id}_dup_${pid}`, calculation_id: null, employment_id: null, severity: "warning", code: "DUPLICATE_PERSON", message: `Một người có ${codes.length} hồ sơ trong cùng kỳ: ${codes.join(", ")}`, waivable: true });
  for (const [code, v] of runLevel) {
    const message = code === "TIMESHEET_PREVIEW" ? `Tính thử trên bảng công chưa khoá (${v.count} người). Cần khoá bảng công và tạo phiên bản mới trước khi duyệt.` : code === "RULE_PACK_UNVERIFIED" ? `${v.message}` : `Bảng công chưa khoá: chế độ chạy thật chỉ đọc snapshot đã khoá (${v.count} người)`;
    out.push({ id: `pi_${run.id}_${code.toLowerCase()}`, calculation_id: null, employment_id: null, severity: v.severity, code, message, waivable: false });
  }
  if (run.run_type === "regular" && run.time_snapshot_id && !run.time_snapshot_locked) {
    const snap = await loadSnapshot(q, run.time_snapshot_id);
    if (snap) {
      const locked = (await q.query<{ id: string }>("SELECT id FROM time_snapshots WHERE time_period_id = $1 AND kind = 'locked' ORDER BY created_at DESC LIMIT 1", [snap.time_period_id])).rows[0];
      if (locked) out.push({ id: `pi_${run.id}_snapshot_locked_available`, calculation_id: null, employment_id: null, severity: "warning", code: "SNAPSHOT_LOCKED_AVAILABLE", message: `Bảng công kỳ đã khoá (snapshot ${locked.id}); cần tạo phiên bản mới từ snapshot đã khoá`, waivable: false, evidence: { snapshot_id: locked.id } });
    }
  }
  const seen = new Set<string>();
  return out.filter((d) => {
    const k = `${d.calculation_id ?? ""}|${d.code}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Đồng bộ vấn đề: thêm mới, giữ quyết định đã chấp nhận, tự đóng vấn đề không còn phát hiện, mở lại vấn đề tái xuất hiện. */
export async function syncIssues(q: Queryable, tenantId: string, runId: string, desired: DesiredIssue[], actor: string, now: string): Promise<{ inserted: number; resolved: number; reopened: number }> {
  const existing = (await q.query("SELECT id, calculation_id, code, status, version FROM payroll_issues WHERE run_id = $1", [runId])).rows;
  const key = (calc: string | null, code: string) => `${calc ?? ""}|${code}`;
  const exMap = new Map(existing.map((e) => [key(e.calculation_id, e.code), e]));
  const want = new Set(desired.map((d) => key(d.calculation_id, d.code)));
  let inserted = 0;
  let resolved = 0;
  let reopened = 0;
  const toInsert: Record<string, unknown>[] = [];
  for (const d of desired) {
    const ex = exMap.get(key(d.calculation_id, d.code));
    if (!ex) {
      toInsert.push({ id: d.id, tenant_id: tenantId, run_id: runId, calculation_id: d.calculation_id, employment_id: d.employment_id, severity: d.severity, code: d.code, message: d.message, status: "open", waivable: d.waivable, resolution: null, resolved_by: null, resolved_at: null, created_at: now, version: 1, expected: d.expected ?? null, actual: d.actual ?? null, evidence: d.evidence === undefined ? null : JSON.stringify(d.evidence) });
      inserted++;
    } else if (ex.status === "resolved") {
      await q.query("UPDATE payroll_issues SET status = 'open', resolution = NULL, resolved_by = NULL, resolved_at = NULL, message = $2, expected = $3, actual = $4, version = version + 1 WHERE id = $1", [ex.id, d.message, d.expected ?? null, d.actual ?? null]);
      reopened++;
    } else if (ex.status === "open") {
      await q.query("UPDATE payroll_issues SET message = $2, expected = $3, actual = $4 WHERE id = $1", [ex.id, d.message, d.expected ?? null, d.actual ?? null]);
    }
  }
  if (toInsert.length) await insertMany(q, "payroll_issues", toInsert);
  for (const e of existing) {
    if (e.status === "open" && !want.has(key(e.calculation_id, e.code))) {
      await q.query("UPDATE payroll_issues SET status = 'resolved', resolution = $2, resolved_by = $3, resolved_at = $4, version = version + 1 WHERE id = $1", [e.id, "Không còn phát hiện khi chạy lại kiểm tra", actor, now]);
      resolved++;
    }
  }
  return { inserted, resolved, reopened };
}

/** Chèn nhiều dòng (giá trị object → JSON). */
export async function insertMany(q: Queryable, table: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const batch = Math.max(1, Math.floor(8000 / cols.length));
  for (let i = 0; i < rows.length; i += batch) {
    const chunk = rows.slice(i, i + batch);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${cols.map((c) => {
      const v = r[c];
      params.push(v === undefined ? null : v !== null && typeof v === "object" && !Array.isArray(v) ? JSON.stringify(v) : v);
      return `$${params.length}`;
    }).join(",")})`);
    await q.query(`INSERT INTO ${table} (${cols.map((c) => `"${c}"`).join(",")}) VALUES ${values.join(",")}`, params);
  }
}

export function calcViewFromComputed(c: EmployeeCalc): CalcView {
  return { calc_id: c.calc_id, employment_id: c.employment_id, employee_code: c.employee_code, person_id: c.person_id, totals: c.result.totals, issues: [...c.result.issues, ...c.extra], manifest: c.manifest, has_beneficiary: Boolean(c.beneficiary) };
}

/** Ghi kết quả tính vào DB (trong transaction). Kỳ phải đang 'calculating' đúng phiên bản (fence ở mức dòng). */
export async function persistComputed(q: Queryable, tenantId: string, run: RunRow, computed: ComputedRun, actor: string, now: string): Promise<boolean> {
  const upd = await q.query("UPDATE payroll_runs SET status = 'calculated', totals = $3, run_hash = $4, beneficiary_hash = $5, input_hash = $6, engine_version = $7, calculated_at = $8, updated_at = $8, failure_reason = NULL WHERE id = $1 AND version = $2 AND status = 'calculating' AND superseded_by IS NULL RETURNING id", [run.id, run.version, JSON.stringify(computed.totals), computed.run_hash, computed.beneficiary_hash, computed.input_hash, ENGINE_VERSION, now]);
  if (!upd.rows.length) return false;
  const calcRows: Record<string, unknown>[] = [];
  const inputRows: Record<string, unknown>[] = [];
  const lineRows: Record<string, unknown>[] = [];
  for (const c of computed.calcs) {
    calcRows.push({ id: c.calc_id, tenant_id: tenantId, run_id: run.id, employment_id: c.employment_id, employee_code: c.employee_code, input_hash: c.result.input_hash, output_hash: c.result.output_hash, engine_version: c.result.engine_version, input_manifest: c.manifest, totals: c.result.totals, issues: [...c.result.issues, ...c.extra], demo_unverified: c.result.demo_unverified, created_at: now });
    inputRows.push({ id: `pci_${c.calc_id}`, tenant_id: tenantId, calculation_id: c.calc_id, input: c.input, input_hash: c.result.input_hash, created_at: now });
    for (const l of c.result.lines) lineRows.push({ id: `pcl_${c.calc_id}_${l.seq}`, tenant_id: tenantId, calculation_id: c.calc_id, seq: l.seq, code: l.code, label: l.label, category: l.category, amount: l.amount, raw: l.raw, formula: l.formula, inputs: l.inputs, taxable: l.taxable, insurable: l.insurable, source_refs: l.source_refs, segment: l.segment ?? null });
  }
  // issues là mảng JSON: chuyển thành chuỗi thủ công để không bị coi là mảng Postgres
  await insertMany(q, "payroll_calculations", calcRows.map((r) => ({ ...r, issues: JSON.stringify(r.issues) })));
  await insertMany(q, "payroll_calc_inputs", inputRows);
  await insertMany(q, "payroll_calc_lines", lineRows);
  const views = computed.calcs.map(calcViewFromComputed);
  const desired = await detectIssues(q, { ...run, status: "calculated" }, views);
  await syncIssues(q, tenantId, run.id, desired, actor, now);
  return true;
}

// ---------- replay ----------

export interface ReplayResult {
  calculation_id: string;
  mode: "stored_input" | "reconstructed";
  engine_version: string;
  stored: { input_hash: string; output_hash: string };
  replay: { input_hash: string; output_hash: string; totals: Record<string, unknown> };
  output_hash_match: boolean;
  input_hash_match: boolean;
  lines_match: boolean;
  line_diffs: { seq: number; code: string; stored: string | null; replay: string | null }[];
  note: string;
}

/**
 * Replay (T060): chạy lại engine với input manifest đã lưu. Ưu tiên đầu vào nguyên văn (payroll_calc_inputs);
 * nếu chưa có (dữ liệu minh hoạ nạp sẵn) thì dựng lại từ các bản ghi bất biến được ghim trong manifest.
 */
export async function replayCalculation(q: Queryable, calcId: string): Promise<ReplayResult | null> {
  const calc = (await q.query("SELECT c.id, c.run_id, c.employment_id, c.employee_code, c.input_hash, c.output_hash, c.input_manifest, c.engine_version FROM payroll_calculations c WHERE c.id = $1", [calcId])).rows[0];
  if (!calc) return null;
  const stored = (await q.query<{ input: PayrollCalcInput }>("SELECT input FROM payroll_calc_inputs WHERE calculation_id = $1", [calcId])).rows[0];
  let input: PayrollCalcInput;
  let mode: ReplayResult["mode"];
  if (stored) {
    input = stored.input;
    mode = "stored_input";
  } else {
    const run = await loadRun(q, calc.run_id);
    if (!run) return null;
    input = await reconstructInput(q, run, calc);
    mode = "reconstructed";
  }
  const res = calculatePayroll(input);
  const storedLines = (await q.query<{ seq: number; code: string; amount: string }>("SELECT seq, code, amount FROM payroll_calc_lines WHERE calculation_id = $1 ORDER BY seq", [calcId])).rows;
  const diffs: ReplayResult["line_diffs"] = [];
  const max = Math.max(storedLines.length, res.lines.length);
  for (let i = 0; i < max; i++) {
    const s = storedLines[i];
    const r = res.lines[i];
    const sa = s ? normMoney(s.amount) : null;
    const ra = r ? r.amount : null;
    if (!s || !r || s.code !== r.code || sa !== ra) diffs.push({ seq: i + 1, code: r?.code ?? s?.code ?? "?", stored: sa, replay: ra });
  }
  return {
    calculation_id: calcId,
    mode,
    engine_version: res.engine_version,
    stored: { input_hash: calc.input_hash, output_hash: calc.output_hash },
    replay: { input_hash: res.input_hash, output_hash: res.output_hash, totals: res.totals as unknown as Record<string, unknown> },
    output_hash_match: res.output_hash === calc.output_hash,
    input_hash_match: res.input_hash === calc.input_hash,
    lines_match: diffs.length === 0,
    line_diffs: diffs,
    note: mode === "stored_input" ? "Chạy lại engine với đầu vào nguyên văn đã lưu khi tính" : "Dựng lại đầu vào từ các bản ghi được ghim trong manifest (bản ghi minh hoạ nạp sẵn)"
  };
}

async function reconstructInput(q: Queryable, run: RunRow, calc: Record<string, any>): Promise<PayrollCalcInput> {
  const m = (calc.input_manifest ?? {}) as Record<string, any>;
  const [polId] = String(m.policy ?? `${run.policy_id}@`).split("@");
  const [packId, packRev] = String(m.rule_pack ?? `${run.rule_pack_ids[0]}@`).split("@");
  const pol = (await q.query("SELECT id, revision, strategy, divisor_days, minutes_per_day, rounding, ot_base FROM pay_policies WHERE id = $1", [polId])).rows[0];
  const packRow = (await q.query("SELECT id, revision, status, verified, jurisdiction, effective_from, effective_to, basis, data FROM rule_packs WHERE id = $1", [packId])).rows[0];
  const pack = toPackRow(packRow);
  // Ghim đúng phiên bản đã dùng khi tính (id@revision và trạng thái tại thời điểm tính)
  if (packRev && Number.isFinite(Number(packRev))) pack.revision = Number(packRev);
  if (m.rule_pack_state) Object.assign(pack, { status: m.rule_pack_state.status, verified: m.rule_pack_state.verified, effective_from: m.rule_pack_state.effective_from, effective_to: m.rule_pack_state.effective_to });
  const compIds: string[] = m.comp_ids ?? [];
  const comp = compIds.length ? (await q.query("SELECT id, employment_id, pay_basis, base_amount, allowances, valid_from, valid_to, status FROM compensation_revisions WHERE id = ANY($1)", [compIds])).rows.map(toCompRow).map((c) => (["approved", "active", "superseded"].includes(c.status) ? c : { ...c, status: "active" })) : [];
  comp.sort((a, b) => compIds.indexOf(a.id) - compIds.indexOf(b.id));
  const st = m.statutory ? (await q.query("SELECT * FROM statutory_profiles WHERE id = $1", [m.statutory])).rows[0] : null;
  const statutory: StatutoryRow = { ...(st ? toStatutoryRow(st) : DEFAULT_STATUTORY), ...((m.statutory_override ?? {}) as Partial<StatutoryRow>) };
  const earningIds: string[] = m.earning_ids ?? [];
  const states: Record<string, string> = m.earning_states ?? {};
  const evRows = earningIds.length ? (await q.query("SELECT id, scheme_id, code, label, category, source_ref, amount, state, taxable, insurable FROM earning_events WHERE id = ANY($1)", [earningIds])).rows : [];
  const earnings = earningIds.map((id) => evRows.find((r) => r.id === id)).filter(Boolean).map((r) => toEarningRow(r!, states[r!.id] ?? "approved"));
  const days = m.snapshot_id ? ((await q.query<{ days: SnapshotDay[] }>("SELECT days FROM time_snapshot_rows WHERE snapshot_id = $1 AND employment_id = $2", [m.snapshot_id, calc.employment_id])).rows[0]?.days ?? []) : [];
  return assemblePayrollInput({
    employment: { id: calc.employment_id, employee_code: calc.employee_code },
    period: runPeriod(run),
    calc_mode: run.calc_mode,
    policy: toPolicyRow(pol),
    rule_pack: pack,
    comp,
    statutory,
    snapshot: { id: m.snapshot_id ?? null, locked: Boolean(m.snapshot_locked), days },
    earnings,
    calc_scope: m.calc_scope === "variable_only" ? "variable_only" : "full"
  });
}

/** Đầu vào engine của một phép tính đã lưu (nguyên văn nếu có, nếu không thì dựng lại từ manifest). */
export async function storedInputOf(q: Queryable, calcId: string): Promise<PayrollCalcInput | null> {
  const stored = (await q.query<{ input: PayrollCalcInput }>("SELECT input FROM payroll_calc_inputs WHERE calculation_id = $1", [calcId])).rows[0];
  if (stored) return stored.input;
  const calc = (await q.query("SELECT id, run_id, employment_id, employee_code, input_manifest FROM payroll_calculations WHERE id = $1", [calcId])).rows[0];
  if (!calc) return null;
  const run = await loadRun(q, calc.run_id);
  return run ? reconstructInput(q, run, calc) : null;
}

/** Tổng hợp theo thành phần (code) cho so sánh lần chạy. */
export async function componentTotals(q: Queryable, runId: string): Promise<Map<string, { label: string; category: string; amount: string; count: number }>> {
  const rows = (await q.query<{ code: string; label: string; category: string; amount: string; n: number }>("SELECT l.code, min(l.label) AS label, min(l.category) AS category, sum(l.amount)::text AS amount, count(*)::int AS n FROM payroll_calc_lines l JOIN payroll_calculations c ON c.id = l.calculation_id WHERE c.run_id = $1 GROUP BY l.code", [runId])).rows;
  return new Map(rows.map((r) => [r.code, { label: r.label, category: r.category, amount: normMoney(r.amount) ?? "0", count: Number(r.n) }]));
}

export function deductionsOf(t: Record<string, any> | null | undefined): string | null {
  if (!t) return null;
  return dstr(dsum([t.insurance_employee ?? "0", t.pit ?? "0", t.deductions ?? "0"]));
}

export { newId };
