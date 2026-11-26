/** G3 · tiện ích dùng chung cho route ca/phép/OT/bảng công/khoá kỳ (chỉ nhóm G3 dùng). */
import { DomainError, type Permission } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import type { CalcEnv } from "./g3-time-calc";

export function envOf(ctx: Ctx): CalcEnv {
  const e = ctx.requireEntity();
  return { tenant_id: ctx.tenant.id, legal_entity_id: e.id, timezone: e.timezone || ctx.tenant.timezone, today: ctx.today(), now: ctx.nowIso(), actor_id: ctx.user.id, actor_name: ctx.user.name, trace_id: ctx.traceId };
}

/**
 * Lọc theo phạm vi cho màn có cả người quản lý và nhân viên tự phục vụ:
 * có một trong các quyền nghiệp vụ → phạm vi membership (empFilter); chỉ có self.portal → chỉ hồ sơ của mình.
 */
export async function scopeFilter(ctx: Ctx, column: string, params: unknown[], perms: Permission[]): Promise<{ sql: string; selfOnly: boolean }> {
  if (perms.some((p) => ctx.has(p))) return { sql: await ctx.empFilter(column, params), selfOnly: ctx.scope.mode === "self" };
  if (ctx.has("self.portal") && ctx.scope.employment_id) {
    params.push(ctx.scope.employment_id);
    return { sql: ` AND ${column} = $${params.length}`, selfOnly: true };
  }
  throw new DomainError("SCOPE_DENIED", "Bạn không có quyền xem dữ liệu này");
}

/** Truy cập một người: có quyền nghiệp vụ → kiểm tra phạm vi; chỉ tự phục vụ → phải là chính mình (ngoài phạm vi → 404). */
export async function assertCanSee(ctx: Ctx, employmentId: string, perms: Permission[]): Promise<{ self: boolean }> {
  const self = employmentId === ctx.scope.employment_id;
  if (perms.some((p) => ctx.has(p))) {
    await ctx.assertEmploymentVisible(employmentId);
    return { self };
  }
  if (ctx.has("self.portal") && self) {
    await ctx.assertEmploymentVisible(employmentId);
    return { self: true };
  }
  throw new DomainError("NOT_FOUND");
}

/** Mảnh SQL gắn mã/tên/đơn vị cho bảng có cột employment_id (alias em = employments). */
export const EMP_COLS = "em.employee_code, p.full_name, ua.unit_id, un.name AS unit_name";
export const EMP_JOIN = (col: string) => `
  JOIN employments em ON em.id = ${col}${EMP_JOIN_ON_EM}`;
/** Như EMP_JOIN nhưng khi bảng employments em đã có trong FROM. */
export const EMP_JOIN_ON_EM = `
  JOIN persons p ON p.id = em.person_id
  LEFT JOIN LATERAL (SELECT a.unit_id, a.fte FROM assignments a WHERE a.employment_id = em.id ORDER BY a.valid_from DESC LIMIT 1) ua ON true
  LEFT JOIN LATERAL (SELECT r.name FROM org_unit_revisions r WHERE r.unit_id = ua.unit_id ORDER BY r.valid_from DESC LIMIT 1) un ON true`;

export async function unitOf(q: Queryable, employmentId: string, date: string): Promise<string | null> {
  const r = await q.query<{ unit_id: string }>("SELECT unit_id FROM assignments WHERE employment_id = $1 AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC LIMIT 1", [employmentId, date]);
  if (r.rows[0]) return r.rows[0].unit_id;
  const last = await q.query<{ unit_id: string }>("SELECT unit_id FROM assignments WHERE employment_id = $1 ORDER BY valid_from DESC LIMIT 1", [employmentId]);
  return last.rows[0]?.unit_id ?? null;
}

/**
 * Người duyệt theo đơn vị: quản lý trực tiếp (membership vai trò manager được giao đúng đơn vị) nếu không phải chính người được duyệt
 * hoặc người gửi; ngược lại chuyển HR nghiệp vụ (vai trò hr_ops).
 */
export async function routeApprover(q: Queryable, employmentId: string, date: string, requesterUserId: string): Promise<{ assignee_role: string; assignee_id: string | null; unit_id: string | null }> {
  const unit = await unitOf(q, employmentId, date);
  if (unit) {
    const m = (await q.query<{ user_id: string; employment_id: string | null }>("SELECT user_id, employment_id FROM memberships WHERE status = 'active' AND 'manager' = ANY(roles) AND $1 = ANY(unit_ids) ORDER BY user_id LIMIT 1", [unit])).rows[0];
    if (m && m.employment_id !== employmentId && m.user_id !== requesterUserId) return { assignee_role: "manager", assignee_id: m.user_id, unit_id: unit };
  }
  return { assignee_role: "hr_ops", assignee_id: null, unit_id: unit };
}

/** Tìm approval đang chờ của một đối tượng. */
export async function pendingApproval(q: Queryable, subjectType: string, subjectId: string): Promise<{ id: string; subject_hash: string; assignee_role: string | null; assignee_id: string | null; requested_by: string; state: string } | null> {
  const r = await q.query<{ id: string; subject_hash: string; assignee_role: string | null; assignee_id: string | null; requested_by: string; state: string }>("SELECT id, subject_hash, assignee_role, assignee_id, requested_by, state FROM approval_requests WHERE subject_type = $1 AND subject_id = $2 ORDER BY (state = 'pending') DESC, created_at DESC LIMIT 1", [subjectType, subjectId]);
  return r.rows[0] ?? null;
}

/** "HH:MM" địa phương hoặc ISO → ISO UTC theo ngày nghiệp vụ (day_offset cho ca qua đêm). */
export function hhmmPattern() {
  return /^([01]\d|2[0-3]):[0-5]\d$/;
}

export function dmy(d: string): string {
  return d.split("-").reverse().join("/");
}

export function monthBounds(period: string): { from: string; toExcl: string } {
  const [y, m] = period.split("-").map(Number);
  const from = `${y}-${String(m).padStart(2, "0")}-01`;
  const toExcl = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { from, toExcl };
}

export const CATEGORY_LABELS: Record<string, string> = {
  MISSING_IN: "Thiếu giờ vào", MISSING_OUT: "Thiếu giờ ra", NO_LOG: "Không có log", DOUBLE_IN: "Trùng chấm công (hai lần vào)",
  AMBIGUOUS_DIRECTION: "Không rõ hướng vào/ra", INTERVAL_INVALID: "Khoảng làm bất thường", SOURCE_INCOMPLETE: "Nguồn chưa đủ dữ liệu",
  LEAVE_WORK_CONFLICT: "Nghỉ trùng giờ làm", LATE_IN: "Đi muộn", EARLY_OUT: "Về sớm", OT_EXCEEDS_LIMIT: "OT vượt giới hạn", SHIFT_MISMATCH: "Sai ca"
};

export const CATEGORY_GROUP: Record<string, "missing" | "wrong_shift" | "duplicate" | "other"> = {
  MISSING_IN: "missing", MISSING_OUT: "missing", NO_LOG: "missing", SHIFT_MISMATCH: "wrong_shift", DOUBLE_IN: "duplicate"
};

export const STATUS_CODE_LABELS: Record<string, string> = {
  X: "Đủ công", "X-": "Thiếu giờ", "?": "Còn ngoại lệ", P: "Nghỉ phép", "X/P": "Làm + nghỉ phép", KL: "Nghỉ không lương", "Ô": "Nghỉ ốm (lý do riêng)",
  R: "Nghỉ riêng có lương", "X/R": "Làm + nghỉ riêng", CT: "Công tác", TX: "Làm từ xa", OT: "Làm thêm ngày nghỉ", L: "Nghỉ lễ", N: "Không còn lịch"
};
