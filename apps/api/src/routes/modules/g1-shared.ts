/**
 * Tiện ích dùng chung cho route nhóm G1 (S02-S08): đọc cây đơn vị theo hiệu lực, org version, mốc kỳ đã khoá,
 * tên người dùng/nhân sự, thay đổi phân công có hiệu lực (đóng bản cũ, mở bản mới; không sửa hồi tố kỳ khoá).
 * Quy ước: đọc trước bằng ctx.q, ghi trong ctx.tx bằng q (PGlite một kết nối).
 */
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { addDays, findManagerCycle, isIsoDate } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import { dateStr } from "../../http";
import { decideApproval } from "../../lib/approvals";

/** Đọc dữ liệu bằng ctx.q (ngoài transaction) hoặc q.query (trong transaction) với cùng một hàm. */
export type Src = Ctx | Queryable;
export type Reader = <T extends Record<string, any> = Record<string, any>>(sql: string, params?: unknown[]) => Promise<T[]>;
export function readerOf(src: Src): Reader {
  if ("tenant" in src) return (sql, p) => (src as Ctx).q(sql, p);
  return async (sql, p) => (await (src as Queryable).query(sql, p)).rows as any[];
}

export const zDate = z.string().refine(isIsoDate, "Ngày phải có dạng YYYY-MM-DD");
export const zId = z.string().trim().min(1).max(80).regex(/^[\w.:-]+$/, "Mã không hợp lệ");
export const zMoney = z.string().trim().regex(/^\d{1,15}(\.\d{1,2})?$/, "Số tiền là chuỗi số thập phân không âm (VND)");
export const zReason = z.string().trim().min(5, "Ghi lý do tối thiểu 5 ký tự").max(1000);
export const zDecision = z.strictObject({
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().trim().max(1000).optional().nullable(),
  expected_subject_hash: z.string().trim().max(200).optional().nullable()
});
export const zExpectedVersion = z.number().int().min(1);

export interface UnitNode {
  id: string;
  code: string;
  kind: string;
  status: string;
  revision_id: string;
  name: string;
  parent_id: string | null;
  cost_center: string | null;
  head_employment_id: string | null;
  location_id: string | null;
  valid_from: string;
  valid_to: string | null;
  org_version: number;
}

/** Cây đơn vị của pháp nhân theo bản hiệu lực tại ngày (đọc ngoài transaction hoặc bằng q trong transaction). */
export async function loadUnits(src: Src, entityId: string, asOf: string): Promise<UnitNode[]> {
  const sql = `SELECT u.id, u.code, u.kind, u.status, r.id AS revision_id, r.name, r.parent_id, r.cost_center, r.head_employment_id, r.location_id,
                      r.valid_from::text AS valid_from, r.valid_to::text AS valid_to, r.org_version
                 FROM org_units u JOIN org_unit_revisions r ON r.unit_id = u.id AND r.valid_from <= $2 AND (r.valid_to IS NULL OR r.valid_to > $2)
                WHERE u.legal_entity_id = $1 ORDER BY u.code`;
  const rows = await readerOf(src)<UnitNode>(sql, [entityId, asOf]);
  return rows.map((r) => ({ ...r, org_version: Number(r.org_version) }));
}

/** Đơn vị và mọi đơn vị con (theo cây đã nạp). */
export function descendants(units: { id: string; parent_id: string | null }[], rootId: string): string[] {
  const kids = new Map<string, string[]>();
  for (const u of units) if (u.parent_id) (kids.get(u.parent_id) ?? kids.set(u.parent_id, []).get(u.parent_id)!).push(u.id);
  const out: string[] = [];
  const stack = [rootId];
  while (stack.length) {
    const x = stack.pop()!;
    if (out.includes(x)) continue;
    out.push(x);
    stack.push(...(kids.get(x) ?? []));
  }
  return out;
}

export function ancestors(units: { id: string; parent_id: string | null }[], unitId: string): string[] {
  const parent = new Map(units.map((u) => [u.id, u.parent_id]));
  const out: string[] = [];
  let cur = parent.get(unitId) ?? null;
  for (let i = 0; cur && i < units.length + 1; i++) {
    out.push(cur);
    cur = parent.get(cur) ?? null;
  }
  return out;
}

export async function currentOrgVersion(src: Src, entityId: string): Promise<{ version_no: number; effective_from: string | null }> {
  const rows = await readerOf(src)<{ version_no: number; effective_from: string }>("SELECT version_no, effective_from::text AS effective_from FROM org_versions WHERE legal_entity_id = $1 ORDER BY version_no DESC LIMIT 1", [entityId]);
  return rows[0] ? { version_no: Number(rows[0].version_no), effective_from: rows[0].effective_from } : { version_no: 0, effective_from: null };
}

/**
 * Ngày cuối đã khoá (bao gồm) của pháp nhân: kỳ công đã khoá và kỳ lương thường đã khoá.
 * Thay đổi hiệu lực từ ngày ≤ mốc này bị chặn PERIOD_LOCKED (T020: không sửa phân bổ chi phí kỳ đã khoá).
 */
export async function lockedThrough(src: Src, entityId: string): Promise<string | null> {
  const rd = readerOf(src);
  const tp = await rd<{ d: string | null }>("SELECT max(date_to)::text AS d FROM time_periods WHERE legal_entity_id = $1 AND status = 'locked'", [entityId]);
  const pr = await rd<{ d: string | null }>("SELECT max(earning_to)::text AS d FROM payroll_runs WHERE legal_entity_id = $1 AND status = 'locked' AND run_type = 'regular'", [entityId]);
  const ds = [tp[0]?.d, pr[0]?.d].filter((x): x is string => Boolean(x)).sort();
  return ds.length ? ds[ds.length - 1] : null;
}

export async function assertNotLocked(src: Src, entityId: string, effectiveFrom: string, field = "effective_from") {
  const lt = await lockedThrough(src, entityId);
  if (lt && effectiveFrom <= lt) {
    throw new DomainError("PERIOD_LOCKED", `Ngày hiệu lực ${vnDate(effectiveFrom)} thuộc kỳ đã khoá (đến hết ${vnDate(lt)}). Dùng điều chỉnh ở kỳ mở thay vì sửa hồi tố.`, { fieldErrors: { [field]: `Phải sau ${vnDate(lt)}` }, context: { locked_through: lt } });
  }
  return lt;
}

export function vnDate(d: string | null | undefined): string {
  if (!d) return "N/A";
  const s = String(d).slice(0, 10).split("-");
  return `${s[2]}/${s[1]}/${s[0]}`;
}

/** Tên người dùng theo id (bảng users là bảng hệ thống, chỉ lấy tên hiển thị). */
export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  return new Map(r.rows.map((x) => [x.id, x.name]));
}

/** Tên + mã nhân sự theo employment (chỉ danh tính hiển thị, không trường nhạy cảm). */
export async function employmentNames(src: Src, ids: (string | null | undefined)[]): Promise<Map<string, { employee_code: string; full_name: string }>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const rows = await readerOf(src)<{ id: string; employee_code: string; full_name: string }>("SELECT em.id, em.employee_code, p.full_name FROM employments em JOIN persons p ON p.id = em.person_id WHERE em.id = ANY($1)", [list]);
  return new Map(rows.map((r) => [r.id, { employee_code: r.employee_code, full_name: r.full_name }]));
}

/** Người dùng gắn với hồ sơ (để giao việc cho quản lý trực tiếp). */
export async function usersForEmployments(src: Src, empIds: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(empIds.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const rows = await readerOf(src)<{ user_id: string; employment_id: string }>("SELECT user_id, employment_id FROM memberships WHERE employment_id = ANY($1) AND status = 'active'", [list]);
  return new Map(rows.map((r) => [r.employment_id, r.user_id]));
}

/** Quyết định phê duyệt qua engine chung (đọc phạm vi trước khi mở transaction để canDecide không gọi lồng). */
export async function decideVia(ctx: Ctx, approvalId: string | null, body: z.infer<typeof zDecision>) {
  if (!approvalId) throw new DomainError("CONFLICT", "Chưa có yêu cầu duyệt cho đối tượng này");
  await ctx.visibleEmploymentIds();
  return ctx.tx((q) => decideApproval(ctx, q, approvalId, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash ?? null }));
}

export interface AssignmentRow {
  id: string;
  position_id: string | null;
  unit_id: string;
  manager_employment_id: string | null;
  fte: string;
  cost_center: string | null;
  valid_from: string;
  valid_to: string | null;
  version: number;
}

export async function assignmentsOf(src: Src, employmentId: string): Promise<AssignmentRow[]> {
  return readerOf(src)<AssignmentRow>("SELECT id, position_id, unit_id, manager_employment_id, fte::text AS fte, cost_center, valid_from::text AS valid_from, valid_to::text AS valid_to, version FROM assignments WHERE employment_id = $1 ORDER BY valid_from", [employmentId]);
}

export interface AssignmentChange {
  employment_id: string;
  effective_from: string;
  unit_id?: string;
  position_id?: string | null;
  /** undefined = giữ quản lý hiện tại; null = bỏ quản lý; chuỗi = quản lý mới. */
  manager_employment_id?: string | null;
  fte?: string;
  source_change_id: string;
}

export interface AssignmentPlan {
  before: AssignmentRow;
  after: { unit_id: string; position_id: string | null; manager_employment_id: string | null; fte: string; cost_center: string | null; valid_from: string; valid_to: string | null };
  inPlace: boolean;
}

/**
 * Lập kế hoạch thay đổi phân công tại ngày hiệu lực (chưa ghi). Kiểm tra: có phân công hiệu lực, không có thay đổi
 * đã lên lịch sau ngày đó (TEMPORAL_OVERLAP), vị trí thuộc đơn vị hoặc đơn vị cha, không tạo vòng lặp quản lý.
 */
export async function planAssignmentChange(src: Src, entityId: string, ch: AssignmentChange, units: UnitNode[]): Promise<AssignmentPlan> {
  const rd = readerOf(src);
  const rows = await assignmentsOf(src, ch.employment_id);
  const eff = ch.effective_from;
  const cur = rows.find((r) => r.valid_from <= eff && (r.valid_to === null || r.valid_to > eff));
  if (!cur) throw new DomainError("VALIDATION_FAILED", `Không có phân công hiệu lực tại ngày ${vnDate(eff)} (ngoài thời gian làm việc)`, { fieldErrors: { effective_from: "Ngoài khoảng làm việc" } });
  const later = rows.filter((r) => r.valid_from > eff);
  if (later.length) throw new DomainError("TEMPORAL_OVERLAP", `Đã có thay đổi phân công khác từ ${vnDate(later[0].valid_from)}; xử lý thay đổi đó trước`, { context: { conflicts: later.map((r) => ({ id: r.id, from: r.valid_from, to: r.valid_to })) } });
  const unitId = ch.unit_id ?? cur.unit_id;
  const unit = units.find((u) => u.id === unitId);
  if (!unit) throw new DomainError("VALIDATION_FAILED", "Đơn vị không tồn tại hoặc chưa hiệu lực tại ngày này", { fieldErrors: { unit_id: "Không hợp lệ" } });
  const positionId = ch.position_id === undefined ? cur.position_id : ch.position_id;
  if (positionId && ch.position_id !== undefined) {
    const pos = (await rd<{ unit_id: string; status: string }>("SELECT unit_id, status FROM positions WHERE id = $1 AND legal_entity_id = $2", [positionId, entityId]))[0];
    const allowed = [unitId, ...ancestors(units, unitId)];
    if (!pos || pos.status === "closed" || !allowed.includes(pos.unit_id)) throw new DomainError("VALIDATION_FAILED", "Vị trí không thuộc đơn vị đích (hoặc đơn vị cha)", { fieldErrors: { position_id: "Không thuộc đơn vị" } });
  }
  let manager = ch.manager_employment_id === undefined ? (ch.unit_id && ch.unit_id !== cur.unit_id ? defaultManager(units, unitId, ch.employment_id) : cur.manager_employment_id) : ch.manager_employment_id;
  if (manager === ch.employment_id) manager = null;
  if (manager) {
    const m = (await rd<{ id: string; status: string }>("SELECT id, status FROM employments WHERE id = $1 AND legal_entity_id = $2", [manager, entityId]))[0];
    if (!m || m.status === "ended") throw new DomainError("VALIDATION_FAILED", "Quản lý trực tiếp không hợp lệ hoặc đã nghỉ", { fieldErrors: { manager_employment_id: "Không hợp lệ" } });
    const mgrRows = await rd<{ employment_id: string; manager_id: string | null }>(
      `SELECT a.employment_id, a.manager_employment_id AS manager_id FROM assignments a JOIN employments em ON em.id = a.employment_id
        WHERE em.legal_entity_id = $1 AND a.valid_from <= $2 AND (a.valid_to IS NULL OR a.valid_to > $2)`, [entityId, eff]);
    const cycle = findManagerCycle(mgrRows, { employment_id: ch.employment_id, manager_id: manager });
    if (cycle) {
      const names = await employmentNames(src, cycle);
      throw new DomainError("VALIDATION_FAILED", `Tạo vòng lặp quản lý: ${cycle.map((x) => names.get(x)?.employee_code ?? x).join(" → ")}`, { fieldErrors: { manager_employment_id: "Vòng lặp quản lý" }, context: { cycle } });
    }
  }
  return {
    before: cur,
    after: { unit_id: unitId, position_id: positionId, manager_employment_id: manager ?? null, fte: ch.fte ?? cur.fte, cost_center: unit.cost_center, valid_from: eff, valid_to: cur.valid_to },
    inPlace: cur.valid_from === eff
  };
}

/** Quản lý mặc định khi chuyển vào đơn vị: trưởng đơn vị; nếu chính là trưởng đơn vị thì lấy trưởng đơn vị cha. */
export function defaultManager(units: UnitNode[], unitId: string, employmentId: string): string | null {
  let u = units.find((x) => x.id === unitId);
  for (let i = 0; u && i < units.length + 1; i++) {
    if (u.head_employment_id && u.head_employment_id !== employmentId) return u.head_employment_id;
    u = u.parent_id ? units.find((x) => x.id === u!.parent_id) : undefined;
  }
  return null;
}

/** Ghi thay đổi phân công trong transaction: đóng bản hiện tại tại ngày hiệu lực và mở bản mới (giữ lịch sử). */
export async function writeAssignmentChange(ctx: Ctx, q: Queryable, plan: AssignmentPlan, ch: AssignmentChange): Promise<string> {
  const now = ctx.nowIso();
  const a = plan.after;
  if (plan.inPlace) {
    const r = await q.query("UPDATE assignments SET unit_id = $2, position_id = $3, manager_employment_id = $4, fte = $5, cost_center = $6, source_change_id = $7, recorded_at = $8, version = version + 1 WHERE id = $1 AND version = $9 RETURNING id", [plan.before.id, a.unit_id, a.position_id, a.manager_employment_id, a.fte, a.cost_center, ch.source_change_id, now, plan.before.version]);
    if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Phân công đã thay đổi trong lúc xử lý");
    return plan.before.id;
  }
  const closed = await q.query("UPDATE assignments SET valid_to = $2, version = version + 1 WHERE id = $1 AND version = $3 RETURNING id", [plan.before.id, a.valid_from, plan.before.version]);
  if (!closed.rows.length) throw new DomainError("VERSION_CONFLICT", "Phân công đã thay đổi trong lúc xử lý");
  const id = `asg_${ch.employment_id}_${ch.source_change_id.slice(-10)}`;
  await q.query(
    "INSERT INTO assignments (id, tenant_id, employment_id, position_id, unit_id, manager_employment_id, fte, cost_center, valid_from, valid_to, source_change_id, recorded_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1)",
    [id, ctx.tenant.id, ch.employment_id, a.position_id, a.unit_id, a.manager_employment_id, a.fte, a.cost_center, a.valid_from, a.valid_to, ch.source_change_id, now]
  );
  return id;
}

/** Người duyệt theo đơn vị: quản lý có phạm vi đơn vị (membership units) bao phủ đơn vị này. */
export async function unitApprovers(ctx: Ctx, units: UnitNode[], unitId: string): Promise<string[]> {
  const mems = await ctx.q<{ user_id: string; unit_ids: string[] | null; roles: string[] }>("SELECT user_id, unit_ids, roles FROM memberships WHERE scope_mode = 'units' AND status = 'active'");
  const chain = [unitId, ...ancestors(units, unitId)];
  const ids = mems.filter((m) => (m.unit_ids ?? []).some((u) => chain.includes(u))).map((m) => m.user_id);
  const names = await userNames(ctx, ids);
  return ids.map((i) => `${names.get(i) ?? i} (quản lý đơn vị)`);
}

export function dstrOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

export { addDays, dateStr };
