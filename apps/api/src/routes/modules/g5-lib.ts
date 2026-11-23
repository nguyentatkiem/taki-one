/**
 * Tiện ích dùng chung của nhóm G5: người nhận (beneficiary) đã duyệt và hiện hành, blocker của kỳ lương,
 * approval gắn hash, trạng thái chi trả theo nghĩa vụ, CSV đơn giản (đọc), điều chỉnh delta.
 * Không gọi ctx.q bên trong transaction: hàm nhận Q (đọc ngoài tx bằng viaCtx, trong tx bằng viaTx).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { D, beneficiaryHash, checkBoundApproval, totalsHash, type ApprovalCheck, type BoundApproval, type InstructionLike, type InstructionState } from "@taki/domain";
import type { Ctx } from "../../context";
import { dateStr, iso, money } from "../../http";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Q = (sql: string, params?: unknown[]) => Promise<any[]>;
export const viaCtx = (ctx: Ctx): Q => (s, p) => ctx.q(s, p);
export const viaTx = (q: Queryable): Q => async (s, p) => (await q.query(s, p)).rows;

export const ACTIVE_INSTRUCTION_STATES = ["prepared", "exported", "submitted", "acknowledged", "settled", "unknown", "reconciling", "needs_review"] as const;
export const UNRESOLVED_STATES = ["unknown", "reconciling", "needs_review"] as const;

export function addMinutesIso(ctx: Ctx, minutes: number): string {
  return new Date(ctx.now().getTime() + minutes * 60_000).toISOString();
}

export function periodLabel(p: string | null | undefined): string {
  if (!p) return "N/A";
  const [y, m] = p.split("-");
  return m ? `tháng ${m}/${y}` : p;
}

export function maskName(name: string | null | undefined): string | null {
  if (!name) return null;
  const w = String(name).trim().split(/\s+/);
  return w.map((x, i) => (i === w.length - 1 ? x : `${x[0]}.`)).join(" ");
}

// ---------------------------------------------------------------- người nhận

export interface BenRow {
  id: string;
  employment_id: string;
  account_token: string;
  account_last4: string;
  bank_code: string;
  bank_name: string;
  holder_name_masked: string;
  valid_from: string;
  valid_to: string | null;
  status: string;
  created_at: string;
  verified_at: string | null;
}

export async function loadBeneficiaries(q: Q, employmentIds: string[]): Promise<BenRow[]> {
  if (!employmentIds.length) return [];
  const rows = await q("SELECT id, employment_id, account_token, account_last4, bank_code, bank_name, holder_name_masked, valid_from, valid_to, status, created_at, verified_at FROM beneficiary_versions WHERE employment_id = ANY($1)", [employmentIds]);
  return rows.map((r) => ({ ...r, valid_from: dateStr(r.valid_from)!, valid_to: dateStr(r.valid_to), created_at: iso(r.created_at)!, verified_at: iso(r.verified_at) }));
}

function latest(rows: BenRow[]): BenRow | null {
  return [...rows].sort((a, b) => b.valid_from.localeCompare(a.valid_from) || b.created_at.localeCompare(a.created_at))[0] ?? null;
}

/** Bản người nhận đang hiệu lực (đã xác minh) tại ngày asOf. */
export function currentBeneficiary(rows: BenRow[], employmentId: string, asOf: string): BenRow | null {
  return latest(rows.filter((r) => r.employment_id === employmentId && r.status === "active" && r.valid_from <= asOf && (!r.valid_to || r.valid_to > asOf)));
}

/** Bản người nhận đã có tại thời điểm duyệt (bản được approval bind). */
export function approvedBeneficiary(rows: BenRow[], employmentId: string, approvedAt: string | null): BenRow | null {
  if (!approvedAt) return null;
  const day = approvedAt.slice(0, 10);
  return latest(rows.filter((r) => r.employment_id === employmentId && (r.status === "active" || r.status === "superseded") && r.created_at <= approvedAt && r.valid_from <= day));
}

export function pendingBeneficiary(rows: BenRow[], employmentId: string): BenRow | null {
  return latest(rows.filter((r) => r.employment_id === employmentId && r.status === "pending_verification"));
}

/** Hash người nhận hiện hành của một tập nhân sự (cùng công thức với fixtures: phiên bản + token, không có số tài khoản). */
export function currentBeneficiaryHash(rows: BenRow[], employmentIds: string[], asOf: string): string {
  const items = employmentIds.map((id) => currentBeneficiary(rows, id, asOf)).filter((b): b is BenRow => Boolean(b)).map((b) => ({ employment_id: b.employment_id, beneficiary_version_id: b.id, token: b.account_token }));
  return beneficiaryHash(items);
}

/**
 * Người nhận của kỳ đã đổi so với lúc tính: hash hiện hành khác hash của run VÀ có bản người nhận được kích hoạt
 * (tạo hoặc xác minh) sau thời điểm tính. Điều kiện kép tránh báo sai khi công thức hash của nơi tạo run khác biệt.
 */
export function beneficiaryStale(rows: BenRow[], run: { population: string[]; beneficiary_hash: string | null; calculated_at: string | null; created_at: string }, asOf: string): boolean {
  if (!run.beneficiary_hash) return false;
  const now = currentBeneficiaryHash(rows, run.population, asOf);
  if (now === run.beneficiary_hash) return false;
  const since = run.calculated_at ?? run.created_at;
  const pop = new Set(run.population);
  return rows.some((r) => pop.has(r.employment_id) && r.status === "active" && (r.created_at > since || (r.verified_at !== null && r.verified_at > since)));
}

export interface BeneficiaryChange {
  employment_id: string;
  approved_version_id: string | null;
  current_version_id: string | null;
  pending_version_id: string | null;
  reason: string;
}

/** Người nhận đổi sau duyệt: bản hiện hành khác bản đã duyệt, hoặc có bản mới chờ xác minh tạo sau thời điểm tính/duyệt. */
export function beneficiaryChangeOf(rows: BenRow[], employmentId: string, boundVersionId: string | null, since: string | null, asOf: string): BeneficiaryChange | null {
  const cur = currentBeneficiary(rows, employmentId, asOf);
  const pend = pendingBeneficiary(rows, employmentId);
  if (boundVersionId && cur && cur.id !== boundVersionId) return { employment_id: employmentId, approved_version_id: boundVersionId, current_version_id: cur.id, pending_version_id: pend?.id ?? null, reason: "Tài khoản nhận đã đổi sau khi duyệt; cần phê duyệt mới (P06)" };
  if (boundVersionId && !cur) return { employment_id: employmentId, approved_version_id: boundVersionId, current_version_id: null, pending_version_id: pend?.id ?? null, reason: "Không còn tài khoản nhận đang hiệu lực" };
  if (pend && (!since || pend.created_at >= since)) return { employment_id: employmentId, approved_version_id: boundVersionId, current_version_id: cur?.id ?? null, pending_version_id: pend.id, reason: "Có yêu cầu đổi tài khoản nhận đang chờ xác minh độc lập" };
  return null;
}

// ---------------------------------------------------------------- kỳ lương và phê duyệt

export interface RunRow {
  id: string;
  legal_entity_id: string;
  pay_group_id: string;
  period: string;
  run_type: string;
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
  input_manifest: Record<string, unknown>;
  input_hash: string | null;
  run_hash: string | null;
  beneficiary_hash: string | null;
  totals: Record<string, string | number | null> | null;
  engine_version: string | null;
  calc_mode: string;
  maker_id: string;
  checker_id: string | null;
  approver_id: string | null;
  calculated_at: string | null;
  checked_at: string | null;
  approved_at: string | null;
  locked_at: string | null;
  created_at: string;
  updated_at: string;
}

const RUN_COLS = "id, legal_entity_id, pay_group_id, period, run_type, version, title, status, earning_from, earning_to, payment_date, time_snapshot_id, time_snapshot_locked, policy_id, rule_pack_ids, population, input_manifest, input_hash, run_hash, beneficiary_hash, totals, engine_version, calc_mode, maker_id, checker_id, approver_id, calculated_at, checked_at, approved_at, locked_at, created_at, updated_at";

function normRun(r: Record<string, unknown>): RunRow {
  return {
    ...(r as unknown as RunRow),
    earning_from: dateStr(r.earning_from)!,
    earning_to: dateStr(r.earning_to)!,
    payment_date: dateStr(r.payment_date)!,
    population: (r.population as string[]) ?? [],
    calculated_at: iso(r.calculated_at),
    checked_at: iso(r.checked_at),
    approved_at: iso(r.approved_at),
    locked_at: iso(r.locked_at),
    created_at: iso(r.created_at)!,
    updated_at: iso(r.updated_at)!
  };
}

export async function loadRun(q: Q, entityId: string, runId: string): Promise<RunRow | null> {
  const r = (await q(`SELECT ${RUN_COLS} FROM payroll_runs WHERE id = $1 AND legal_entity_id = $2`, [runId, entityId]))[0];
  return r ? normRun(r) : null;
}

export async function listRuns(q: Q, entityId: string): Promise<RunRow[]> {
  return (await q(`SELECT ${RUN_COLS} FROM payroll_runs WHERE legal_entity_id = $1 ORDER BY period DESC, created_at DESC`, [entityId])).map(normRun);
}

export interface Blocker { code: string; message: string; severity: "blocker" | "warning" }

/** Điều kiện chặn duyệt/khoá: snapshot công chưa khoá (kỳ thường), vấn đề còn mở (lỗi chặn và cảnh báo chưa xử lý). */
export async function runBlockers(q: Q, run: RunRow): Promise<Blocker[]> {
  const out: Blocker[] = [];
  if (run.run_type === "regular" && !run.time_snapshot_locked) out.push({ code: "SNAPSHOT_NOT_LOCKED", message: "Bảng công của kỳ chưa khoá (đang tính trên snapshot xem trước)", severity: "blocker" });
  const issues = await q("SELECT code, message, severity, count(*) OVER (PARTITION BY code, severity) AS n FROM payroll_issues WHERE run_id = $1 AND status = 'open' AND severity IN ('blocker','warning') ORDER BY severity, code", [run.id]);
  const seen = new Set<string>();
  for (const i of issues) {
    // Thống nhất với G4: rule pack chưa xác minh là NHÃN ở chế độ demo (kết quả minh hoạ), là điều kiện chặn ở chế độ live
    if (i.code === "RULE_PACK_UNVERIFIED" && run.calc_mode !== "live") continue;
    const k = `${i.severity}:${i.code}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const n = Number(i.n);
    out.push({ code: i.code, message: i.severity === "blocker" ? `${i.message}${n > 1 ? ` (${n} trường hợp)` : ""}` : `Cảnh báo chưa xử lý${n > 1 ? ` (${n} trường hợp)` : ""}: ${i.message}`, severity: i.severity === "blocker" ? "blocker" : "warning" });
  }
  return out;
}

export interface ApprovalWithDecision {
  id: string;
  kind: string;
  state: string;
  subject_type: string;
  subject_id: string;
  subject_hash: string;
  beneficiary_hash: string | null;
  totals_hash: string | null;
  title: string;
  summary: string | null;
  requested_by: string;
  requested_for_employment_id: string | null;
  assignee_role: string | null;
  assignee_id: string | null;
  stage: string;
  due_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  decided_by: string | null;
  decision: "approved" | "rejected" | null;
  decided_at: string | null;
  decision_reason: string | null;
}

export async function loadApprovalsFor(q: Q, subjectType: string, subjectIds: string[]): Promise<ApprovalWithDecision[]> {
  if (!subjectIds.length) return [];
  const rows = await q(
    `SELECT a.id, a.kind, a.state, a.subject_type, a.subject_id, a.subject_hash, a.beneficiary_hash, a.totals_hash, a.title, a.summary, a.requested_by, a.requested_for_employment_id, a.assignee_role, a.assignee_id, a.stage,
            a.due_at, a.expires_at, a.created_at, a.updated_at, a.version, d.decided_by, d.decision, d.decided_at, d.reason AS decision_reason
       FROM approval_requests a LEFT JOIN approval_decisions d ON d.request_id = a.id
      WHERE a.subject_type = $1 AND a.subject_id = ANY($2) ORDER BY a.created_at, a.id`,
    [subjectType, subjectIds]
  );
  return rows.map((r) => ({ ...r, due_at: iso(r.due_at), expires_at: iso(r.expires_at), created_at: iso(r.created_at)!, updated_at: iso(r.updated_at)!, decided_at: iso(r.decided_at) }));
}

export function toBound(a: ApprovalWithDecision): BoundApproval {
  return {
    id: a.id,
    subject_type: a.subject_type,
    subject_id: a.subject_id,
    subject_hash: a.subject_hash,
    beneficiary_hash: a.beneficiary_hash,
    totals_hash: a.totals_hash,
    decided_by: a.decided_by ?? "",
    decision: a.decision ?? "approved",
    state: a.state as BoundApproval["state"],
    expires_at: a.expires_at ?? "9999-12-31T00:00:00.000Z"
  };
}

export function runTotalsHash(run: RunRow): string | null {
  return run.totals ? totalsHash(run.totals) : null;
}

/** Kiểm tra approval duyệt cuối của run còn dùng được để khoá/xuất (hash, người nhận, tổng, hạn). */
export function checkRunApproval(a: ApprovalWithDecision | null, run: RunRow, now: string, benStale: boolean): ApprovalCheck {
  if (a && a.state === "approved" && a.decision !== "approved") return { valid: false, reason: "missing", message: "Chưa có quyết định duyệt" };
  const c = checkBoundApproval(a ? toBound(a) : null, { subject_hash: run.run_hash ?? "", beneficiary_hash: null, totals_hash: a?.totals_hash ? runTotalsHash(run) : null, now });
  if (c.valid && benStale) return { valid: false, reason: "stale_beneficiary", message: "Tài khoản nhận đã thay đổi sau khi duyệt" };
  return c;
}

export function latestApproval(list: ApprovalWithDecision[], kind: string, states?: string[]): ApprovalWithDecision | null {
  const f = list.filter((a) => a.kind === kind && (!states || states.includes(a.state)));
  return f.sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
}

// ---------------------------------------------------------------- chi trả

export interface InstrRow extends InstructionLike {
  batch_id: string;
  previous_instruction_id: string | null;
  employment_id: string;
  beneficiary_version_id: string;
  failure_reason: string | null;
  settled_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  review_owner: string | null;
  review_due_at: string | null;
  last_observation_id: string | null;
  blocked_reason: string | null;
  approval_id: string | null;
}

const INSTR_COLS = "pi.id, pi.batch_id, pi.obligation_id, pi.attempt_no, pi.previous_instruction_id, pi.employment_id, pi.amount, pi.currency, pi.payment_ref, pi.beneficiary_version_id, pi.beneficiary_token, pi.state, pi.failure_reason, pi.settled_at, pi.created_at, pi.updated_at, pi.version, pi.review_owner, pi.review_due_at, pi.last_observation_id, pi.blocked_reason, pi.approval_id";

export function normInstr(r: Record<string, unknown>): InstrRow {
  return {
    ...(r as unknown as InstrRow),
    amount: money(r.amount)!,
    attempt_no: Number(r.attempt_no),
    version: Number(r.version),
    state: r.state as InstructionState,
    settled_at: iso(r.settled_at),
    created_at: iso(r.created_at)!,
    updated_at: iso(r.updated_at)!,
    review_due_at: iso(r.review_due_at)
  };
}

/** Dòng chi trong pháp nhân (qua lô chi). */
export async function loadInstructions(q: Q, entityId: string, where: string, params: unknown[]): Promise<InstrRow[]> {
  const rows = await q(`SELECT ${INSTR_COLS} FROM payment_instructions pi JOIN payment_batches pb ON pb.id = pi.batch_id WHERE pb.legal_entity_id = $1 AND (${where}) ORDER BY pi.payment_ref, pi.attempt_no`, [entityId, ...params]);
  return rows.map(normInstr);
}

/** Attempt mới nhất (bỏ superseded/cancelled) của mỗi nghĩa vụ. */
export function latestByObligation(list: InstrRow[]): Map<string, InstrRow> {
  const m = new Map<string, InstrRow>();
  for (const i of list) {
    if (i.state === "superseded" || i.state === "cancelled") continue;
    const cur = m.get(i.obligation_id);
    if (!cur || i.attempt_no > cur.attempt_no) m.set(i.obligation_id, i);
  }
  return m;
}

/** Đường chuyển trạng thái hợp lệ tới đích (unknown → reconciling → đích). Trả null nếu không có đường. */
export function pathTo(from: InstructionState, to: InstructionState, transitions: Record<InstructionState, InstructionState[]>): InstructionState[] | null {
  if (from === to) return [];
  if (transitions[from]?.includes(to)) return [to];
  for (const mid of transitions[from] ?? []) if (transitions[mid]?.includes(to)) return [mid, to];
  return null;
}

// ---------------------------------------------------------------- CSV đọc (đơn giản, có ngoặc kép)

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQ = false;
      } else cell += c;
      continue;
    }
    if (c === '"') inQ = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

/** Bảng CSV có tiêu đề → danh sách bản ghi; kiểm tra đủ cột bắt buộc. */
export function csvRecords(text: string, required: string[]): { header: string[]; records: Record<string, string>[] } {
  const rows = parseCsv(text);
  if (!rows.length) throw new DomainError("VALIDATION_FAILED", "Tệp rỗng", { fieldErrors: { csv: "Không có dòng dữ liệu" } });
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const missing = required.filter((c) => !header.includes(c));
  if (missing.length) throw new DomainError("VALIDATION_FAILED", `Thiếu cột: ${missing.join(", ")}`, { fieldErrors: { csv: `Thiếu cột ${missing.join(", ")}` } });
  return { header, records: rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()]))) };
}

export const isIntString = (s: string) => /^-?\d+$/.test(s);
export const isIsoDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

// ---------------------------------------------------------------- điều chỉnh (adjustment)

export interface AdjustmentRow {
  id: string;
  original_run_id: string;
  target_run_id: string | null;
  employment_id: string;
  reason: string;
  delta_lines: { code?: string; label?: string; amount?: string | number }[];
  delta_net: string;
  status: string;
  source_ticket_id: string | null;
  created_by: string;
  created_at: string;
}

export async function loadAdjustment(q: Q, id: string): Promise<AdjustmentRow | null> {
  const r = (await q("SELECT id, original_run_id, target_run_id, employment_id, reason, delta_lines, delta_net, status, source_ticket_id, created_by, created_at FROM payroll_adjustments WHERE id = $1", [id]))[0];
  return r ? { ...r, delta_net: money(r.delta_net)!, delta_lines: Array.isArray(r.delta_lines) ? r.delta_lines : [], created_at: iso(r.created_at)! } : null;
}

/**
 * Điều chỉnh hợp lệ để gắn với phiếu/khiếu nại: cùng người, tham chiếu đúng kỳ gốc, chỉ là chênh lệch (delta),
 * không lặp lại toàn bộ thu nhập của kỳ gốc (T070).
 */
export async function assertAdjustmentFor(q: Q, adj: AdjustmentRow | null, p: { employment_id: string; run_id: string; calculation_id: string | null }): Promise<AdjustmentRow> {
  if (!adj) throw new DomainError("VALIDATION_FAILED", "Không tìm thấy điều chỉnh", { fieldErrors: { adjustment_id: "Không tồn tại trong phạm vi" } });
  if (adj.employment_id !== p.employment_id) throw new DomainError("VALIDATION_FAILED", "Điều chỉnh thuộc nhân sự khác", { fieldErrors: { adjustment_id: "Khác nhân sự của phiếu" } });
  if (adj.original_run_id !== p.run_id) throw new DomainError("VALIDATION_FAILED", "Điều chỉnh không tham chiếu kỳ gốc của phiếu lương", { fieldErrors: { adjustment_id: "Kỳ gốc khác" } });
  if (adj.status === "rejected") throw new DomainError("VALIDATION_FAILED", "Điều chỉnh đã bị từ chối", { fieldErrors: { adjustment_id: "Đã từ chối" } });
  if (p.calculation_id) {
    const calc = (await q("SELECT totals FROM payroll_calculations WHERE id = $1", [p.calculation_id]))[0];
    const t = (calc?.totals ?? {}) as Record<string, string | null>;
    const gross = D(t.gross ?? "0");
    const net = D(t.net ?? "0");
    const deltaGross = adj.delta_lines.reduce((a, l) => a.plus(D(l.amount ?? 0).abs()), D(0));
    if ((net.gt(0) && D(adj.delta_net).abs().gte(net)) || (gross.gt(0) && deltaGross.gte(gross))) {
      throw new DomainError("VALIDATION_FAILED", "Điều chỉnh phải là phần chênh lệch có tham chiếu kỳ gốc; không trả lại toàn bộ lương kỳ gốc (tránh nhân đôi)", { fieldErrors: { adjustment_id: "Không phải delta" } });
    }
  }
  return adj;
}

/** Tên người dùng cho hiển thị (bản ghi lịch sử, người duyệt). */
export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x) && !String(x).startsWith("emp:") && !String(x).startsWith("auto:") && x !== "system"))];
  const m = new Map<string, string>();
  if (!list.length) return m;
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  for (const u of r.rows) m.set(u.id, u.name);
  return m;
}

export function nameOf(m: Map<string, string>, id: string | null | undefined): string | null {
  if (!id) return null;
  if (id.startsWith("emp:")) return "Nhân viên";
  if (id.startsWith("auto:") || id === "system") return "Hệ thống (khớp tự động)";
  return m.get(id) ?? id;
}
