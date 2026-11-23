/**
 * S40 Quản trị, tích hợp và bảo vệ dữ liệu.
 * - Vai trò và quyền (ROLES), mô phỏng truy cập theo vai trò + phạm vi + chính sách trường (không trả dữ liệu đích).
 * - Cấp quyền tạm qua phê duyệt người khác (approval kind access_grant), tự thu hồi khi hết hạn.
 * - Kết nối: capability registry; chưa xác minh → chỉ giả lập/xuất nháp; kiểm tra kết nối là giả lập, không tự đặt verified.
 * - Nhật ký audit (chỉ auditor đọc toàn bộ; IT xem nhóm kỹ thuật), trước/sau đã lọc.
 * - Yêu cầu dữ liệu cá nhân: tách phần được xoá / phải giữ kèm lý do, legal hold, không xoá audit/tính lương (T011; approval kind privacy_request).
 * - Báo lỗi trình duyệt lưu sau scrubTelemetry (T012). Diễn tập sao lưu/khôi phục: đếm + hash + bất biến, đo RPO/RTO thực tế (T117).
 * - Sức khoẻ hàng đợi/outbox/dead letter (T109/T110), phiên bản ứng dụng.
 */
import type { FastifyInstance } from "fastify";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { DomainError, ROLES, permissionsForRoles, zId, zReason, zVersion, type Permission } from "@taki/contracts";
import { balanceOf, newId, redactPii, scrubTelemetry } from "@taki/domain";
import { hashPayload, stableStringify } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import { registerJobHandler, registerSchedulerTick, stillOwns, writeAudit, type ClaimedJob, type JobOutcome, type RuntimeDeps } from "@taki/runtime";
import { expandUnits, entityAllowed, membershipActive, type Ctx, type MembershipRow } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { acceptJob, assertVersion } from "../../lib/scope";
import { createApproval, decideApproval, registerApprovalHandler } from "../../lib/approvals";
import type { ServerDeps } from "../../server";
import { ctxForJob } from "./g7-shared";

const APP_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(resolve(import.meta.dirname, "../../../package.json"), "utf8")).version as string;
  } catch {
    return "0.1.0";
  }
})();

// ---------- Ma trận quyền ----------

export const FIELD_GROUPS = ["profile_basic", "pii", "comp", "bank", "time", "leave", "payslip", "performance"] as const;
type FieldGroup = (typeof FIELD_GROUPS)[number];
const FIELD_LABEL: Record<FieldGroup, string> = { profile_basic: "Hồ sơ cơ bản", pii: "Hồ sơ nhạy cảm (CCCD, địa chỉ, giấy tờ)", comp: "Bảng lương, thu nhập", bank: "Tài khoản nhận lương (token, 4 số cuối)", time: "Chấm công và ca làm", leave: "Nghỉ phép", payslip: "Phiếu lương cá nhân", performance: "KPI và đánh giá" };
const ACTIONS = ["read", "export", "edit"] as const;
type Action = (typeof ACTIONS)[number];

/** Quyền cần cho (nhóm trường, hành động) khi xem người khác; self = quyền khi xem chính mình. */
const FIELD_RULES: Record<FieldGroup, Record<Action, { any: Permission[]; self?: Permission[]; also?: Permission[] }>> = {
  profile_basic: { read: { any: ["employee.read"], self: ["self.portal"] }, export: { any: ["employee.read"], also: ["report.export"] }, edit: { any: ["employee.edit"] } },
  pii: { read: { any: ["pii.read"], self: ["self.portal"] }, export: { any: ["pii.export"] }, edit: { any: ["employee.edit"], also: ["pii.read"] } },
  comp: { read: { any: ["comp.read", "payroll.read"] }, export: { any: ["comp.read"], also: ["report.export"] }, edit: { any: ["comp.propose"] } },
  bank: { read: { any: ["bank.read"] }, export: { any: ["payroll.export"] }, edit: { any: ["beneficiary.change"] } },
  time: { read: { any: ["time.read"], self: ["self.portal"] }, export: { any: ["time.read"], also: ["report.export"] }, edit: { any: ["time.review"] } },
  leave: { read: { any: ["time.read", "leave.approve"], self: ["self.portal"] }, export: { any: ["time.read"], also: ["report.export"] }, edit: { any: ["leave.approve"] } },
  payslip: { read: { any: ["payroll.read"], self: ["self.portal"] }, export: { any: ["payroll.export"] }, edit: { any: [] } },
  performance: { read: { any: ["performance.read"], self: ["self.portal"] }, export: { any: ["performance.read"], also: ["report.export"] }, edit: { any: ["scorecard.manage", "review.manage"] } }
};

function fieldDenyKey(f: FieldGroup): string | null {
  return f === "comp" || f === "payslip" ? "comp" : f === "pii" ? "pii" : f === "bank" ? "bank" : null;
}

function roleMatrix() {
  return FIELD_GROUPS.map((f) => ({
    field: f,
    label: FIELD_LABEL[f],
    roles: Object.fromEntries(Object.entries(ROLES).map(([key, r]) => {
      const perms = new Set(r.permissions);
      const rule = FIELD_RULES[f].read;
      const others = rule.any.some((p) => perms.has(p));
      const self = (rule.self ?? []).some((p) => perms.has(p));
      const scope = r.default_scope === "entity" ? "all" : r.default_scope === "units" ? "team" : "self";
      return [key, others ? scope : self ? "self" : "none"];
    }))
  }));
}

// ---------- Cấp quyền tạm ----------

async function applyGrant(q: Queryable, tenantId: string, userId: string, role: string, add: boolean, rolesBefore?: string[] | null) {
  const m = (await q.query<{ id: string; roles: string[] }>("SELECT id, roles FROM memberships WHERE user_id = $1 AND tenant_id = $2", [userId, tenantId])).rows[0];
  if (!m) throw new DomainError("NOT_FOUND", "Người dùng không thuộc doanh nghiệp");
  const roles = add ? [...new Set([...m.roles, role])] : m.roles.filter((r) => r !== role || (rolesBefore ?? []).includes(r));
  await q.query("UPDATE memberships SET roles = $2, version = version + 1 WHERE id = $1", [m.id, roles]);
  return m.roles;
}

registerApprovalHandler("access_grant", {
  permission: "approval.decide",
  currentHash: async (_ctx, q, a) => {
    const g = (await q.query("SELECT id, user_id, role, valid_to, reason FROM access_grants WHERE id = $1", [a.subject_id])).rows[0];
    return g ? `grant:${hashPayload({ id: g.id, user: g.user_id, role: g.role, to: new Date(g.valid_to).toISOString(), reason: g.reason }).slice(0, 40)}` : null;
  },
  apply: async (ctx, q, a, d) => {
    const g = (await q.query<{ id: string; user_id: string; role: string; valid_to: Date }>("SELECT id, user_id, role, valid_to FROM access_grants WHERE id = $1", [a.subject_id])).rows[0];
    if (!g) throw new DomainError("NOT_FOUND");
    if (d.decision === "rejected") {
      await q.query("UPDATE access_grants SET status = 'rejected', decided_by = $2, updated_at = $3, version = version + 1 WHERE id = $1", [g.id, ctx.user.id, ctx.nowIso()]);
      return { grant_status: "rejected" };
    }
    if (new Date(g.valid_to).getTime() <= ctx.now().getTime()) throw new DomainError("APPROVAL_STALE", "Quyền tạm đã quá hạn trước khi duyệt");
    const before = await applyGrant(q, ctx.tenant.id, g.user_id, g.role, true);
    await q.query("UPDATE access_grants SET status = 'active', decided_by = $2, roles_before = $3, valid_from = $4, updated_at = $4, version = version + 1 WHERE id = $1", [g.id, ctx.user.id, before, ctx.nowIso()]);
    return { grant_status: "active", valid_to: new Date(g.valid_to).toISOString() };
  }
});

/** Thu hồi quyền tạm hết hạn (chạy theo scheduler). */
export async function expireGrants(deps: RuntimeDeps) {
  const now = deps.clock.nowIso();
  const tenants = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active'")).rows;
  for (const t of tenants) {
    await deps.db.tenantTx(t.id, async (q) => {
      const due = (await q.query<{ id: string; user_id: string; role: string; roles_before: string[] | null }>("SELECT id, user_id, role, roles_before FROM access_grants WHERE status = 'active' AND valid_to <= $1", [now])).rows;
      for (const g of due) {
        await applyGrant(q, t.id, g.user_id, g.role, false, g.roles_before);
        await q.query("UPDATE access_grants SET status = 'expired', updated_at = $2, version = version + 1 WHERE id = $1", [g.id, now]);
        await writeAudit(q, { tenant_id: t.id, actor_id: "system", actor_name: "Hệ thống", actor_type: "system", action: "access.grant_expired", object_type: "access_grant", object_id: g.id, summary: `Hết hạn quyền tạm ${g.role}; đã thu hồi`, trace_id: `trc_grant_${g.id}`, at: now });
      }
    });
  }
}
registerSchedulerTick(expireGrants);

// ---------- Yêu cầu dữ liệu cá nhân ----------

interface PrivacyItem { category: string; label: string; object_type: string; object_count: number; action: "erase" | "retain" | "restrict"; reason: string; legal_hold_id: string | null; retention_rule_id: string | null }

async function privacyPreview(ctx: Ctx, employmentId: string, kind: "erasure" | "access"): Promise<PrivacyItem[]> {
  const e = ctx.requireEntity();
  const em = (await ctx.q<{ id: string; status: string; person_id: string }>("SELECT id, status, person_id FROM employments WHERE id = $1 AND legal_entity_id = $2", [employmentId, e.id]))[0];
  if (!em) throw new DomainError("NOT_FOUND");
  const rules = await ctx.q<{ id: string; category: string; label: string; erasable_on_request: boolean; note: string | null }>("SELECT id, category, label, erasable_on_request, note FROM retention_rules");
  const holds = (await ctx.q<{ id: string; title: string; categories: string[]; employment_ids: string[] | null }>("SELECT id, title, categories, employment_ids FROM legal_holds WHERE status = 'active' AND legal_entity_id = $1", [e.id])).filter((h) => !h.employment_ids || h.employment_ids.includes(employmentId));
  const count = async (sql: string, p: unknown[]) => Number((await ctx.q<{ n: number }>(sql, p))[0]?.n ?? 0);
  const otherActive = await count("SELECT count(*)::int AS n FROM employments WHERE person_id = $1 AND id <> $2 AND status IN ('active','exiting','prehire')", [em.person_id, em.id]);
  const items: { category: string; object_type: string; n: number }[] = [
    { category: "contact", object_type: "persons(phone,personal_email,address)", n: await count("SELECT count(*)::int AS n FROM persons WHERE id = $1 AND (phone IS NOT NULL OR personal_email IS NOT NULL OR address IS NOT NULL)", [em.person_id]) },
    { category: "sensitive", object_type: "personal_documents", n: await count("SELECT count(*)::int AS n FROM personal_documents WHERE employment_id = $1", [em.id]) },
    { category: "profile", object_type: "employments, assignments, contract_revisions", n: 1 + (await count("SELECT count(*)::int AS n FROM assignments WHERE employment_id = $1", [em.id])) + (await count("SELECT count(*)::int AS n FROM contract_revisions WHERE employment_id = $1", [em.id])) },
    { category: "time", object_type: "attendance_events, timesheet_days, time_snapshot_rows", n: (await count("SELECT count(*)::int AS n FROM attendance_events WHERE employment_id = $1", [em.id])) + (await count("SELECT count(*)::int AS n FROM time_snapshot_rows WHERE employment_id = $1", [em.id])) },
    { category: "payroll", object_type: "payroll_calculations, payslips, payment_instructions", n: (await count("SELECT count(*)::int AS n FROM payroll_calculations WHERE employment_id = $1", [em.id])) + (await count("SELECT count(*)::int AS n FROM payslips WHERE employment_id = $1", [em.id])) + (await count("SELECT count(*)::int AS n FROM payment_instructions WHERE employment_id = $1", [em.id])) },
    { category: "audit", object_type: "audit_events", n: await count("SELECT count(*)::int AS n FROM audit_events WHERE object_id = $1", [em.id]) }
  ];
  return items.map((it) => {
    const rule = rules.find((r) => r.category === it.category);
    const hold = holds.find((h) => h.categories.includes(it.category));
    const label = rule?.label ?? it.category;
    if (kind === "access") return { category: it.category, label, object_type: it.object_type, object_count: it.n, action: "retain" as const, reason: "Yêu cầu truy cập: cung cấp bản sao qua tác vụ xuất có kiểm soát, không thay đổi dữ liệu", legal_hold_id: null, retention_rule_id: rule?.id ?? null };
    if (hold) return { category: it.category, label, object_type: it.object_type, object_count: it.n, action: "retain" as const, reason: `Đang có legal hold: ${hold.title}`, legal_hold_id: hold.id, retention_rule_id: rule?.id ?? null };
    if (it.category === "audit") return { category: it.category, label, object_type: it.object_type, object_count: it.n, action: "retain" as const, reason: "Nhật ký kiểm toán append-only là bằng chứng truy vết; không xoá theo yêu cầu", legal_hold_id: null, retention_rule_id: rule?.id ?? null };
    if (it.category === "payroll" || it.category === "time" || it.category === "profile") return { category: it.category, label, object_type: it.object_type, object_count: it.n, action: "retain" as const, reason: `Căn cứ giải trình lương/thuế/BH và quan hệ lao động (${rule?.note ?? "chờ phê duyệt chính sách lưu trữ"}); không xoá kết quả tính lương`, legal_hold_id: null, retention_rule_id: rule?.id ?? null };
    if (em.status !== "ended" || otherActive) return { category: it.category, label, object_type: it.object_type, object_count: it.n, action: "restrict" as const, reason: "Người lao động còn quan hệ lao động; chỉ hạn chế truy cập, chưa xoá", legal_hold_id: null, retention_rule_id: rule?.id ?? null };
    if (rule && !rule.erasable_on_request) return { category: it.category, label, object_type: it.object_type, object_count: it.n, action: "retain" as const, reason: rule.note ?? "Quy tắc lưu trữ không cho xoá theo yêu cầu", legal_hold_id: null, retention_rule_id: rule.id };
    return { category: it.category, label, object_type: it.object_type, object_count: it.n, action: "erase" as const, reason: rule?.note ?? "Hết mục đích sử dụng, không có legal hold", legal_hold_id: null, retention_rule_id: rule?.id ?? null };
  });
}

registerApprovalHandler("privacy_request", {
  permission: "privacy.manage",
  currentHash: async (_ctx, q, a) => {
    const r = (await q.query<{ subject_hash: string }>("SELECT subject_hash FROM privacy_requests WHERE id = $1", [a.subject_id])).rows[0];
    return r?.subject_hash ?? null;
  },
  apply: async (ctx, q, a, d) => {
    const r = (await q.query<{ id: string; employment_id: string; kind: string; preview: PrivacyItem[] }>("SELECT id, employment_id, kind, preview FROM privacy_requests WHERE id = $1", [a.subject_id])).rows[0];
    if (!r) throw new DomainError("NOT_FOUND");
    const now = ctx.nowIso();
    if (d.decision === "rejected") {
      await q.query("UPDATE privacy_requests SET status = 'rejected', decided_by = $2, updated_at = $3, version = version + 1 WHERE id = $1", [r.id, ctx.user.id, now]);
      return { status: "rejected" };
    }
    const erased: string[] = [];
    for (const it of r.preview) {
      if (it.action !== "erase") continue;
      if (it.category === "contact") {
        await q.query("UPDATE persons SET phone = NULL, personal_email = NULL, address = NULL, updated_at = $2, version = version + 1 WHERE id = (SELECT person_id FROM employments WHERE id = $1)", [r.employment_id, now]);
        erased.push("contact");
      } else if (it.category === "sensitive") {
        await q.query("DELETE FROM personal_documents WHERE employment_id = $1", [r.employment_id]);
        erased.push("sensitive");
      }
    }
    await q.query("UPDATE privacy_request_items SET executed_at = $2 WHERE request_id = $1 AND action = 'erase'", [r.id, now]);
    await q.query("UPDATE privacy_requests SET status = 'completed', decided_by = $2, completed_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [r.id, ctx.user.id, now]);
    return { status: "completed", erased_categories: erased, retained: r.preview.filter((i) => i.action !== "erase").map((i) => ({ category: i.category, reason: i.reason })) };
  }
});

// ---------- Diễn tập sao lưu/khôi phục ----------

const DRILL_TABLES: { key: string; label: string; table: string; group: "snapshot" | "ledger" | "payment" | "payroll" | "audit" }[] = [
  { key: "time_snapshots", label: "Ảnh chụp bảng công", table: "time_snapshots", group: "snapshot" },
  { key: "time_snapshot_rows", label: "Dòng ảnh chụp bảng công", table: "time_snapshot_rows", group: "snapshot" },
  { key: "leave_ledger", label: "Sổ phép", table: "leave_ledger", group: "ledger" },
  { key: "payroll_runs", label: "Kỳ lương", table: "payroll_runs", group: "payroll" },
  { key: "payroll_calculations", label: "Dòng tính lương", table: "payroll_calculations", group: "payroll" },
  { key: "payment_instructions", label: "Lệnh chi", table: "payment_instructions", group: "payment" },
  { key: "bank_observations", label: "Kết quả ngân hàng", table: "bank_observations", group: "payment" },
  { key: "reconciliations", label: "Đối soát", table: "reconciliations", group: "payment" },
  { key: "audit_events", label: "Nhật ký kiểm toán", table: "audit_events", group: "audit" }
];

function digest(rows: Record<string, unknown>[]): string {
  return hashPayload(rows.map((r) => stableStringify(r)));
}

function invariants(data: Record<string, Record<string, any>[]>) {
  const checks: { key: string; label: string; ok: boolean; detail: string }[] = [];
  const snaps = data.time_snapshots ?? [];
  const rows = data.time_snapshot_rows ?? [];
  const lockedEmpty = snaps.filter((s) => s.kind === "locked" && !rows.some((r) => r.snapshot_id === s.id));
  checks.push({ key: "snapshot_rows", label: "Ảnh chụp đã khoá có đủ dòng", ok: lockedEmpty.length === 0, detail: `${snaps.length} ảnh chụp, ${rows.length} dòng; ${lockedEmpty.length} ảnh khoá không có dòng` });
  const ledger = (data.leave_ledger ?? []) as { employment_id: string; leave_type_id: string; kind: string; minutes: number; source_type: string; source_id: string; operation: string; revision: number; effective_date: string }[];
  const groups = new Map<string, typeof ledger>();
  for (const l of ledger) { const k = `${l.employment_id}|${l.leave_type_id}`; groups.set(k, [...(groups.get(k) ?? []), l]); }
  let negReserved = 0;
  for (const g of groups.values()) if (balanceOf(g.map((x) => ({ ...x, effective_date: String(x.effective_date).slice(0, 10) })) as never).reserved < 0) negReserved++;
  checks.push({ key: "ledger_balance", label: "Sổ phép tính lại số dư hợp lệ", ok: negReserved === 0, detail: `${groups.size} số dư; ${negReserved} số dư giữ chỗ âm` });
  const instr = (data.payment_instructions ?? []) as { id: string; obligation_id: string; state: string }[];
  const active = new Map<string, number>();
  for (const i of instr) if (!["superseded", "cancelled", "failed"].includes(i.state)) active.set(i.obligation_id, (active.get(i.obligation_id) ?? 0) + 1);
  const dup = [...active.values()].filter((n) => n > 1).length;
  const recon = (data.reconciliations ?? []) as { instruction_id: string; decision: string }[];
  const settledNoRecon = instr.filter((i) => i.state === "settled" && !recon.some((r) => r.instruction_id === i.id && r.decision === "settled")).length;
  checks.push({ key: "payment_single_active", label: "Mỗi nghĩa vụ chi tối đa một lệnh hiệu lực", ok: dup === 0, detail: `${instr.length} lệnh chi; ${dup} nghĩa vụ có hai lệnh hiệu lực` });
  checks.push({ key: "payment_settled_reconciled", label: "Lệnh đã chi có đối soát", ok: settledNoRecon === 0, detail: `${settledNoRecon} lệnh settled thiếu đối soát` });
  return checks;
}

export async function runBackupDrill(deps: RuntimeDeps, job: ClaimedJob): Promise<JobOutcome> {
  const drillId = String(job.payload.drill_id ?? "");
  let ctx: Ctx;
  try {
    ctx = await ctxForJob(deps, job);
    ctx.require("settings.manage");
  } catch (e) {
    await deps.db.tenantTx(job.tenant_id, (q) => q.query("UPDATE backup_drills SET status = 'failed', note = note || ' · Quyền người yêu cầu đã thay đổi', finished_at = $2 WHERE id = $1", [drillId, deps.clock.nowIso()]));
    return { state: "invalid_scope", error: (e as Error).message };
  }
  const drill = (await ctx.q<{ id: string; status: string; simulate_corruption: boolean }>("SELECT id, status, simulate_corruption FROM backup_drills WHERE id = $1", [drillId]))[0];
  if (!drill || drill.status !== "queued") return { state: "done", result: { skipped: true } };
  await ctx.q("UPDATE backup_drills SET status = 'running', started_at = $2 WHERE id = $1", [drillId, ctx.nowIso()]);
  // 1) Sao lưu: đọc trong MỘT transaction (ảnh nhất quán) dữ liệu của tenant
  const backupPoint = ctx.nowIso();
  const source = await deps.db.tenantTx(job.tenant_id, async (q) => {
    const out: Record<string, Record<string, any>[]> = {};
    for (const t of DRILL_TABLES) out[t.key] = (await q.query(`SELECT * FROM ${t.table} ORDER BY id`)).rows;
    const last = (await q.query<{ at: Date | null }>("SELECT max(occurred_at) AS at FROM audit_events")).rows[0]?.at ?? null;
    return { tables: out, last_write: last ? new Date(last).toISOString() : null };
  });
  const archive = JSON.stringify({ tenant_id: job.tenant_id, backup_point: backupPoint, tables: source.tables });
  // Dạng chuẩn hoá (JSON) của nguồn để so hash với bản khôi phục
  const normalized = JSON.parse(archive) as { tables: Record<string, Record<string, any>[]> };
  const sourceHashes = Object.fromEntries(DRILL_TABLES.map((t) => [t.key, { count: normalized.tables[t.key].length, hash: digest(normalized.tables[t.key]) }]));
  // 2) Khôi phục vào vùng cách ly (bộ nhớ của worker) và đo thời gian thực
  const t0 = performance.now();
  const restored = JSON.parse(archive) as { tables: Record<string, Record<string, any>[]> };
  if (drill.simulate_corruption && restored.tables.payment_instructions?.length) restored.tables.payment_instructions[0] = { ...restored.tables.payment_instructions[0], amount: "1" };
  const tables = DRILL_TABLES.map((t) => {
    const rows = restored.tables[t.key] ?? [];
    const h = digest(rows);
    return { key: t.key, label: t.label, group: t.group, source_count: sourceHashes[t.key].count, restored_count: rows.length, source_hash: sourceHashes[t.key].hash.slice(0, 16), restored_hash: h.slice(0, 16), ok: rows.length === sourceHashes[t.key].count && h === sourceHashes[t.key].hash };
  });
  const checks = invariants(restored.tables);
  const rtoMs = Math.max(1, Math.round(performance.now() - t0));
  const rpoSeconds = source.last_write ? Math.max(0, (Date.parse(backupPoint) - Date.parse(source.last_write)) / 1000) : 0;
  const passed = tables.every((t) => t.ok) && checks.every((c) => c.ok);
  if (!(await stillOwns(deps, job))) return { state: "failed", error: "Mất lease; không ghi kết quả diễn tập" };
  const results = {
    tables,
    invariants: checks,
    archive_bytes: Buffer.byteLength(archive),
    backup_point: backupPoint,
    last_committed_write: source.last_write,
    rpo_definition: "Khoảng cách giữa giao dịch cuối đã ghi và điểm sao lưu; ảnh đọc trong một transaction nên không mất giao dịch đã ghi trước điểm sao lưu",
    rto_definition: "Thời gian thực (đồng hồ máy) để khôi phục vào vùng cách ly và kiểm tra toàn vẹn",
    targets: { rpo_seconds: 3600, rto_seconds: 14400, note: "Mục tiêu thiết kế (RPO ≤ 1 giờ, RTO ≤ 4 giờ), chưa phải cam kết SLA" },
    scope_note: "Diễn tập trên dữ liệu demo của tenant, khôi phục vào bộ nhớ cách ly; không phải sao lưu hạ tầng hay khôi phục thật của cơ sở dữ liệu production",
    simulate_corruption: drill.simulate_corruption
  };
  await ctx.tx(async (q) => {
    await q.query("UPDATE backup_drills SET status = $2, results = $3, rpo_seconds = $4, rto_ms = $5, backup_point = $6, finished_at = $7 WHERE id = $1", [drillId, passed ? "passed" : "failed", JSON.stringify(results), rpoSeconds, rtoMs, backupPoint, ctx.nowIso()]);
    await ctx.audit(q, { action: "backup.drill", object_type: "backup_drill", object_id: drillId, summary: `Diễn tập sao lưu/khôi phục ${passed ? "đạt" : "phát hiện sai lệch"}: RPO ${rpoSeconds} giây, RTO ${rtoMs} ms (dữ liệu demo)`, actor_type: "system" });
  });
  return { state: "done", result: { drill_id: drillId, passed, rpo_seconds: rpoSeconds, rto_ms: rtoMs } };
}

registerJobHandler("report", "g7_backup_drill", runBackupDrill);

/** Cài đặt mặc định an toàn (vị trí chỉ khi chấm công, sinh trắc học tắt, xuất có watermark) cho tenant chưa cấu hình. */
async function ensurePrivacySettings(ctx: Ctx) {
  const has = (await ctx.q("SELECT 1 FROM tenant_privacy_settings")).length;
  if (has) return;
  await ctx.q("INSERT INTO tenant_privacy_settings (tenant_id, updated_at) VALUES ($1, $2) ON CONFLICT DO NOTHING", [ctx.tenant.id, ctx.nowIso()]);
}

// ---------- Route ----------

const TECH_OBJECTS = ["connector", "access_grant", "access_simulation", "automation_freeze", "membership", "backup_drill", "client_error", "privacy_settings", "agent_run"];

export async function registerAdmin(app: FastifyInstance, deps: ServerDeps) {
  app.get("/api/v1/access-policies", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("settings.read", "access.manage", "audit.read");
    const e = ctx.requireEntity();
    const mem = await ctx.q<{ user_id: string; roles: string[]; scope_mode: string; unit_ids: string[] | null; legal_entity_ids: string[] | null; status: string; valid_to: string | null; field_denies: string[] }>("SELECT user_id, roles, scope_mode, unit_ids, legal_entity_ids, status, valid_to::text, field_denies FROM memberships WHERE tenant_id = $1 ORDER BY user_id", [ctx.tenant.id]);
    const users = mem.length ? (await ctx.db.system.query<{ id: string; name: string; email: string; is_service: boolean }>("SELECT id, name, email, is_service FROM users WHERE id = ANY($1)", [mem.map((m) => m.user_id)])).rows : [];
    const grants = await ctx.q("SELECT g.id, g.user_id, g.role, g.reason, g.valid_from, g.valid_to, g.status, g.approval_id, a.subject_hash, g.requested_by, g.created_at, g.version FROM access_grants g LEFT JOIN approval_requests a ON a.id = g.approval_id ORDER BY g.created_at DESC LIMIT 50");
    const maskEmail = (s: string) => s.replace(/^(.).*(@.*)$/, "$1***$2");
    return sendOk(reply, {
      roles: Object.entries(ROLES).map(([key, r]) => ({ key, label: r.label, description: r.description, default_scope: r.default_scope, permissions: r.permissions })),
      field_groups: FIELD_GROUPS.map((f) => ({ key: f, label: FIELD_LABEL[f] })),
      matrix: roleMatrix(),
      members: mem.filter((m) => entityAllowed(m as unknown as MembershipRow, e.id)).map((m) => {
        const u = users.find((x) => x.id === m.user_id);
        return { user_id: m.user_id, name: u?.name ?? m.user_id, email: u ? (ctx.has("access.manage") ? u.email : maskEmail(u.email)) : null, roles: m.roles, role_labels: m.roles.map((r) => ROLES[r]?.label ?? r), scope_mode: m.scope_mode, unit_ids: m.unit_ids, entity_ids: m.legal_entity_ids, status: m.status, valid_to: m.valid_to, field_denies: m.field_denies };
      }),
      grants: grants.map((g) => ({ ...g, valid_from: iso(g.valid_from), valid_to: iso(g.valid_to), created_at: iso(g.created_at) })),
      agent_principal: { label: "AI service principal", note: "Chỉ dùng tool allowlist theo nhiệm vụ; không tự cấp quyền, không duyệt kết quả", forbidden: ["approve_payroll", "submit_bank_transfer", "change_role", "grant_access"] },
      can: { manage: ctx.has("access.manage"), simulate: ctx.has("access.manage") || ctx.has("audit.read") }
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Mô phỏng: người X có (đọc/xuất/sửa) được nhóm trường Y của hồ sơ Z không; giải thích theo vai trò + phạm vi + chính sách trường. */
  app.post("/api/v1/access-simulations", async (req, reply) =>
    withIdempotency(req, reply, "POST /access-simulations", async () => {
      const ctx = req.ctx;
      ctx.requireAny("access.manage", "audit.read");
      const e = ctx.requireEntity();
      const body = z.strictObject({ user_id: zId, employment_id: zId, field: z.enum(FIELD_GROUPS), action: z.enum(ACTIONS).default("read") }).parse(req.body ?? {});
      const target = (await ctx.q<{ id: string; employee_code: string; status: string }>("SELECT id, employee_code, status FROM employments WHERE id = $1 AND legal_entity_id = $2", [body.employment_id, e.id]))[0];
      if (!target) throw new DomainError("NOT_FOUND", "Không có hồ sơ này trong pháp nhân đang chọn");
      const m = (await ctx.q<MembershipRow>("SELECT id, roles, legal_entity_ids, scope_mode, unit_ids, employment_id, field_denies, status, valid_from::text, valid_to::text FROM memberships WHERE user_id = $1 AND tenant_id = $2", [body.user_id, ctx.tenant.id]))[0];
      if (!m) throw new DomainError("NOT_FOUND", "Người dùng không thuộc doanh nghiệp");
      const today = ctx.today();
      const steps: { key: string; label: string; ok: boolean; detail: string }[] = [];
      const active = membershipActive(m, today);
      steps.push({ key: "membership", label: "Thành viên còn hiệu lực", ok: active, detail: active ? "Membership đang hoạt động" : "Membership đã thu hồi hoặc hết hạn" });
      const ent = entityAllowed(m, e.id);
      steps.push({ key: "entity", label: "Pháp nhân", ok: ent, detail: ent ? "Pháp nhân nằm trong phạm vi được giao" : "Pháp nhân ngoài phạm vi được giao" });
      const perms = permissionsForRoles(m.roles);
      const self = m.employment_id === body.employment_id;
      const rule = FIELD_RULES[body.field][body.action];
      const roleOk = self && rule.self ? rule.self.some((p) => perms.has(p)) : rule.any.some((p) => perms.has(p)) && (rule.also ?? []).every((p) => perms.has(p));
      steps.push({ key: "role", label: "Vai trò", ok: roleOk, detail: `${m.roles.map((r) => ROLES[r]?.label ?? r).join(", ")} ${roleOk ? "có" : "không có"} quyền ${self && rule.self ? rule.self.join("/") : [rule.any.join(" hoặc "), ...(rule.also ?? [])].filter(Boolean).join(" + ") || "(không có quyền nào cho thao tác này)"}` });
      let scopeOk = false;
      let scopeDetail = "";
      if (self) { scopeOk = true; scopeDetail = "Hồ sơ của chính người dùng"; }
      else if (m.scope_mode === "entity") { scopeOk = true; scopeDetail = "Phạm vi cả pháp nhân"; }
      else if (m.scope_mode === "self") { scopeOk = false; scopeDetail = "Phạm vi chỉ hồ sơ của chính mình"; }
      else {
        const units = await expandUnits((sql, p) => ctx.q(sql, p), m.unit_ids ?? [], today);
        const a = (await ctx.q<{ unit_id: string }>("SELECT unit_id FROM assignments WHERE employment_id = $1 AND valid_from <= $2 AND (valid_to IS NULL OR valid_to > $2) ORDER BY valid_from DESC LIMIT 1", [body.employment_id, today]))[0];
        scopeOk = Boolean(a && units.includes(a.unit_id));
        scopeDetail = scopeOk ? `Hồ sơ thuộc đơn vị được giao (${a!.unit_id})` : `Hồ sơ ngoài đơn vị được giao (${(m.unit_ids ?? []).join(", ")})`;
      }
      steps.push({ key: "scope", label: "Phạm vi dữ liệu", ok: scopeOk, detail: scopeDetail });
      const denyKey = fieldDenyKey(body.field);
      const fieldOk = !denyKey || !(m.field_denies ?? []).includes(denyKey);
      steps.push({ key: "field", label: "Chính sách trường", ok: fieldOk, detail: fieldOk ? (denyKey ? `Trường ${denyKey} không bị chặn thêm` : "Không có chặn trường riêng") : `Trường ${denyKey} bị chặn thêm cho người này` });
      const allowed = steps.every((s) => s.ok);
      const id = newId("asim");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO access_simulations (id, tenant_id, legal_entity_id, subject_user_id, target_employment_id, field, action, allowed, explanation, simulated_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [id, ctx.tenant.id, e.id, body.user_id, body.employment_id, body.field, body.action, allowed, JSON.stringify(steps), ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "access.simulate", object_type: "access_simulation", object_id: id, summary: `Mô phỏng quyền ${body.action} ${FIELD_LABEL[body.field]} của ${target.employee_code} cho ${body.user_id}: ${allowed ? "được phép" : "bị từ chối"}` });
      });
      return { status: 200, body: { data: { id, allowed, user_id: body.user_id, target: { employment_id: target.id, employee_code: target.employee_code }, field: body.field, field_label: FIELD_LABEL[body.field], action: body.action, steps, note: "Mô phỏng chỉ giải thích quyền; không trả dữ liệu của hồ sơ đích" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/access-grants", async (req, reply) =>
    withIdempotency(req, reply, "POST /access-grants", async () => {
      const ctx = req.ctx;
      ctx.require("access.manage");
      ctx.requireEntity();
      ctx.requireStepUp();
      const body = z.strictObject({ user_id: zId, role: z.enum(Object.keys(ROLES) as [string, ...string[]]), reason: zReason, valid_to: z.string().datetime({ offset: true }) }).parse(req.body ?? {});
      if (body.user_id === ctx.user.id) throw new DomainError("SEGREGATION_VIOLATION", "Không tự cấp quyền cho chính mình");
      const to = new Date(body.valid_to).getTime();
      if (to <= ctx.now().getTime() || to - ctx.now().getTime() > 30 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Quyền tạm có hạn trong 30 ngày tới", { fieldErrors: { valid_to: "Trong 30 ngày" } });
      const m = (await ctx.q<{ roles: string[] }>("SELECT roles FROM memberships WHERE user_id = $1 AND tenant_id = $2 AND status = 'active'", [body.user_id, ctx.tenant.id]))[0];
      if (!m) throw new DomainError("NOT_FOUND", "Người dùng không thuộc doanh nghiệp");
      if (m.roles.includes(body.role)) throw new DomainError("CONFLICT", "Người dùng đã có vai trò này");
      const id = newId("agr");
      const validTo = new Date(body.valid_to).toISOString();
      const hash = `grant:${hashPayload({ id, user: body.user_id, role: body.role, to: validTo, reason: body.reason }).slice(0, 40)}`;
      const aid = await ctx.tx(async (q) => {
        await q.query("INSERT INTO access_grants (id, tenant_id, user_id, role, reason, valid_from, valid_to, status, requested_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$6,$6,1)", [id, ctx.tenant.id, body.user_id, body.role, body.reason, ctx.nowIso(), validTo, ctx.user.id]);
        const a = await createApproval(ctx, q, { kind: "access_grant", subject_type: "access_grant", subject_id: id, subject_hash: hash, title: `Cấp quyền tạm ${ROLES[body.role]?.label ?? body.role} cho ${body.user_id}`, summary: body.reason, assignee_role: "ceo", expires_at: validTo });
        await q.query("UPDATE access_grants SET approval_id = $2 WHERE id = $1", [id, a]);
        await ctx.audit(q, { action: "access.grant_requested", object_type: "access_grant", object_id: id, summary: `Đề nghị cấp quyền tạm ${body.role} tới ${validTo}`, reason: body.reason });
        return a;
      });
      return { status: 201, body: { data: { id, status: "pending", approval_id: aid, subject_hash: hash }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/access-grants/:id/decision", async (req, reply) =>
    withIdempotency(req, reply, "POST /access-grants/:id/decision", async () => {
      const ctx = req.ctx;
      ctx.require("approval.decide");
      ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(2000).optional(), expected_subject_hash: z.string().max(200).optional() }).parse(req.body ?? {});
      const g = (await ctx.q<{ approval_id: string | null }>("SELECT approval_id FROM access_grants WHERE id = $1", [id]))[0];
      if (!g?.approval_id) throw new DomainError("NOT_FOUND");
      await ctx.visibleEmploymentIds();
      const r = await ctx.tx((q) => decideApproval(ctx, q, g.approval_id!, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash ?? null }));
      return { status: 200, body: { data: { id, approval: r.approval, result: r.result }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/access-grants/:id/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /access-grants/:id/revoke", async () => {
      const ctx = req.ctx;
      ctx.require("access.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason }).parse(req.body ?? {});
      const g = (await ctx.q<{ id: string; user_id: string; role: string; status: string; roles_before: string[] | null }>("SELECT id, user_id, role, status, roles_before FROM access_grants WHERE id = $1", [id]))[0];
      if (!g) throw new DomainError("NOT_FOUND");
      if (g.status !== "active" && g.status !== "pending") throw new DomainError("CONFLICT", `Quyền tạm đang ${g.status}`);
      await ctx.tx(async (q) => {
        if (g.status === "active") await applyGrant(q, ctx.tenant.id, g.user_id, g.role, false, g.roles_before);
        await q.query("UPDATE access_grants SET status = 'revoked', updated_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        await q.query("UPDATE approval_requests SET state = 'cancelled', updated_at = $2, version = version + 1 WHERE subject_type = 'access_grant' AND subject_id = $1 AND state = 'pending'", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "access.grant_revoked", object_type: "access_grant", object_id: id, summary: `Thu hồi quyền tạm ${g.role}`, reason: body.reason });
      });
      return { status: 200, body: { data: { id, status: "revoked" }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---- Kết nối ----
  app.get("/api/v1/connectors", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("settings.read", "connector.manage", "audit.read");
    const rows = await ctx.q("SELECT id, legal_entity_id, kind, name, provider, mode, verified, capability, status, secret_ref, owner, last_test_at, last_sync_at, checkpoint, created_at, version FROM connectors ORDER BY kind, name");
    return sendOk(reply, rows.map((c) => ({ ...c, secret_ref: undefined, has_secret: Boolean(c.secret_ref), last_test_at: iso(c.last_test_at), last_sync_at: iso(c.last_sync_at), created_at: iso(c.created_at), live_allowed: c.verified && c.mode === "live", usage_note: c.verified ? (c.mode === "live" ? "Đang chạy thật" : "Đã xác minh capability; chạy giả lập/tệp") : "Chưa xác minh: chỉ giả lập hoặc xuất bản nháp" })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/connectors", async (req, reply) =>
    withIdempotency(req, reply, "POST /connectors", async () => {
      const ctx = req.ctx;
      ctx.require("connector.manage");
      const e = ctx.requireEntity();
      const body = z.strictObject({ kind: z.enum(["attendance_device", "sso", "crm", "erp", "bank_file", "bank_api", "e_sign", "tax", "insurance", "lms", "csv_import"]), name: z.string().trim().min(3).max(120), provider: z.string().trim().min(2).max(120), mode: z.enum(["mock", "file"]).default("mock") }).parse(req.body ?? {});
      const id = newId("con");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO connectors (id, tenant_id, legal_entity_id, kind, name, provider, mode, verified, capability, status, owner, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,false,$8,'not_configured',$9,$10,1)", [id, ctx.tenant.id, e.id, body.kind, body.name, body.provider, body.mode, JSON.stringify({ note: "Chưa kiểm tra capability" }), ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "connector.create", object_type: "connector", object_id: id, summary: `Thêm kết nối ${body.name} (${body.kind}, ${body.mode}, chưa xác minh)` });
      });
      return { status: 201, body: { data: { id, verified: false, status: "not_configured", note: "Kết nối mới chỉ chạy giả lập/xuất nháp tới khi xác minh capability và hợp đồng nhà cung cấp" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/connectors/:id/test", async (req, reply) =>
    withIdempotency(req, reply, "POST /connectors/:id/test", async () => {
      const ctx = req.ctx;
      ctx.require("connector.manage");
      const { id } = req.params as { id: string };
      const body = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const c = (await ctx.q<{ id: string; name: string; mode: string; verified: boolean; capability: Record<string, unknown>; status: string; version: number; last_sync_at: Date | null }>("SELECT id, name, mode, verified, capability, status, version, last_sync_at FROM connectors WHERE id = $1", [id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      assertVersion(c.version, body.expected_version, "Kết nối");
      const checks = Object.entries(c.capability ?? {}).filter(([k]) => k !== "note").map(([k, v]) => ({ capability: k, declared: v, result: !c.verified ? "chưa xác minh (chỉ giả lập)" : v === false ? "không hỗ trợ" : c.status === "offline" ? "không phản hồi" : "giả lập đạt" }));
      const ok = c.verified && c.status !== "offline" && c.status !== "not_configured";
      const message = !c.verified ? "Chưa xác minh nhà cung cấp; kiểm tra chỉ chạy giả lập, không bật chế độ thật" : c.status === "offline" ? `Thiết bị/kết nối không phản hồi${c.last_sync_at ? ` từ ${new Date(c.last_sync_at).toISOString()}` : ""}; đánh dấu nguồn chưa đủ, không tự giảm công` : "Kiểm tra giả lập đạt cho các capability đã khai báo";
      await ctx.tx(async (q) => {
        await q.query("UPDATE connectors SET last_test_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "connector.test", object_type: "connector", object_id: id, summary: `Kiểm tra kết nối ${c.name}: ${ok ? "đạt" : "chưa đạt"} (giả lập)` });
      });
      return { status: 200, body: { data: { id, ok, simulated: true, verified: c.verified, mode: c.mode, checks, message }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---- Audit ----
  app.get("/api/v1/audit-events", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("audit.read", "settings.read");
    const e = ctx.requireEntity();
    const q = z.object({ action: z.string().max(80).optional(), object_type: z.string().max(60).optional(), actor_id: z.string().max(80).optional(), outcome: z.enum(["allowed", "denied"]).optional(), from: z.string().max(30).optional(), to: z.string().max(30).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query ?? {});
    const params: unknown[] = [e.id];
    let where = "(legal_entity_id = $1 OR legal_entity_id IS NULL)";
    const add = (sql: string, v: unknown) => { params.push(v); where += ` AND ${sql.replace("?", `$${params.length}`)}`; };
    if (q.action) add("action LIKE ?", `${q.action}%`);
    if (q.object_type) add("object_type = ?", q.object_type);
    if (q.actor_id) add("actor_id = ?", q.actor_id);
    if (q.outcome) add("outcome = ?", q.outcome);
    if (q.from) add("occurred_at >= ?", q.from);
    if (q.to) add("occurred_at <= ?", q.to);
    const full = ctx.has("audit.read");
    if (!full) add("object_type = ANY(?)", TECH_OBJECTS);
    const rows = await ctx.q(`SELECT id, actor_id, actor_name, actor_type, action, object_type, object_id, summary, reason, before_redacted, after_redacted, outcome, trace_id, occurred_at FROM audit_events WHERE ${where} ORDER BY occurred_at DESC, id DESC LIMIT 2000`, params);
    const p = pageOf(rows.map((r) => ({ ...r, summary: redactPii(String(r.summary)), reason: r.reason ? redactPii(String(r.reason)) : null, before_redacted: scrubTelemetry(r.before_redacted), after_redacted: scrubTelemetry(r.after_redacted), occurred_at: iso(r.occurred_at) })), q.cursor, q.limit ?? 50, `${e.id}:${JSON.stringify({ ...q, cursor: undefined, limit: undefined, full })}`);
    return sendOk(reply, p.items, ctx.meta({ as_of: ctx.nowIso(), warnings: full ? [] : ["Bạn chỉ xem nhật ký nhóm kỹ thuật (kết nối, quyền, tự động hoá); nhật ký nghiệp vụ cần quyền kiểm toán"] }), { page: p.page });
  });

  // ---- Lưu trữ, legal hold, yêu cầu dữ liệu ----
  app.get("/api/v1/retention-rules", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("settings.read", "privacy.manage", "audit.read");
    const rows = await ctx.q("SELECT * FROM retention_rules ORDER BY category");
    return sendOk(reply, rows, ctx.meta({ as_of: ctx.nowIso(), warnings: ["Thời hạn lưu trữ cụ thể chờ đơn vị phụ trách phê duyệt; hệ thống không xoá theo thời hạn mặc định"] }));
  });

  app.get("/api/v1/legal-holds", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("privacy.manage", "audit.read");
    const e = ctx.requireEntity();
    const rows = await ctx.q("SELECT * FROM legal_holds WHERE legal_entity_id = $1 ORDER BY placed_at DESC", [e.id]);
    return sendOk(reply, rows.map((h) => ({ ...h, placed_at: iso(h.placed_at), released_at: iso(h.released_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/legal-holds", async (req, reply) =>
    withIdempotency(req, reply, "POST /legal-holds", async () => {
      const ctx = req.ctx;
      ctx.require("privacy.manage");
      const e = ctx.requireEntity();
      const body = z.strictObject({ title: z.string().trim().min(5).max(200), reason: zReason, categories: z.array(z.enum(["profile", "contact", "time", "location", "payroll", "sensitive", "audit"])).min(1), employment_ids: z.array(zId).max(500).optional() }).parse(req.body ?? {});
      for (const id of body.employment_ids ?? []) await ctx.assertEmploymentVisible(id);
      const id = newId("lh");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO legal_holds (id, tenant_id, legal_entity_id, title, reason, categories, employment_ids, status, placed_by, placed_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,1)", [id, ctx.tenant.id, e.id, body.title, body.reason, body.categories, body.employment_ids ?? null, ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "legal_hold.place", object_type: "legal_hold", object_id: id, summary: `Đặt legal hold: ${body.title}`, reason: body.reason });
      });
      return { status: 201, body: { data: { id, status: "active" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/legal-holds/:id/release", async (req, reply) =>
    withIdempotency(req, reply, "POST /legal-holds/:id/release", async () => {
      const ctx = req.ctx;
      ctx.require("privacy.manage");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: zReason, expected_version: zVersion }).parse(req.body ?? {});
      const h = (await ctx.q<{ id: string; status: string; version: number; title: string }>("SELECT id, status, version, title FROM legal_holds WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!h) throw new DomainError("NOT_FOUND");
      assertVersion(h.version, body.expected_version, "Legal hold");
      if (h.status !== "active") throw new DomainError("CONFLICT", "Legal hold đã gỡ");
      await ctx.tx(async (q) => {
        await q.query("UPDATE legal_holds SET status = 'released', released_at = $2, version = version + 1 WHERE id = $1", [id, ctx.nowIso()]);
        await ctx.audit(q, { action: "legal_hold.release", object_type: "legal_hold", object_id: id, summary: `Gỡ legal hold: ${h.title}`, reason: body.reason });
      });
      return { status: 200, body: { data: { id, status: "released" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/privacy-requests", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("privacy.manage", "employee.edit", "audit.read");
    const e = ctx.requireEntity();
    const params: unknown[] = [e.id];
    const f = await ctx.empFilter("r.employment_id", params);
    const rows = await ctx.q(`SELECT r.*, em.employee_code FROM privacy_requests r JOIN employments em ON em.id = r.employment_id WHERE r.legal_entity_id = $1${f} ORDER BY r.created_at DESC LIMIT 50`, params);
    return sendOk(reply, rows.map((r) => ({ ...r, created_at: iso(r.created_at), updated_at: iso(r.updated_at), completed_at: iso(r.completed_at), can_decide: r.status === "pending_approval" && ctx.has("privacy.manage") && r.requested_by !== ctx.user.id })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Tạo yêu cầu: tính sẵn danh sách được xoá / phải giữ kèm lý do; chưa thực hiện tới khi người khác duyệt (T011). */
  app.post("/api/v1/privacy-requests", async (req, reply) =>
    withIdempotency(req, reply, "POST /privacy-requests", async () => {
      const ctx = req.ctx;
      ctx.requireAny("privacy.manage", "employee.edit");
      const e = ctx.requireEntity();
      const body = z.strictObject({ employment_id: zId, kind: z.enum(["erasure", "access"]), reason: zReason }).parse(req.body ?? {});
      await ctx.assertEmploymentVisible(body.employment_id);
      const preview = await privacyPreview(ctx, body.employment_id, body.kind);
      const id = newId("prq");
      const hash = `privacy:${hashPayload({ id, employment: body.employment_id, kind: body.kind, preview }).slice(0, 40)}`;
      const aid = await ctx.tx(async (q) => {
        await q.query("INSERT INTO privacy_requests (id, tenant_id, legal_entity_id, employment_id, kind, reason, status, preview, subject_hash, requested_by, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,'pending_approval',$7,$8,$9,$10,$10,1)", [id, ctx.tenant.id, e.id, body.employment_id, body.kind, body.reason, JSON.stringify(preview), hash, ctx.user.id, ctx.nowIso()]);
        for (const it of preview) await q.query("INSERT INTO privacy_request_items (id, tenant_id, request_id, category, label, object_type, object_count, action, reason, legal_hold_id, retention_rule_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [newId("pri"), ctx.tenant.id, id, it.category, it.label, it.object_type, it.object_count, it.action, it.reason, it.legal_hold_id, it.retention_rule_id, ctx.nowIso()]);
        const a = await createApproval(ctx, q, { kind: "privacy_request", subject_type: "privacy_request", subject_id: id, subject_hash: hash, title: `${body.kind === "erasure" ? "Yêu cầu xoá dữ liệu cá nhân" : "Yêu cầu truy cập dữ liệu cá nhân"}`, summary: `${preview.filter((p) => p.action === "erase").length} nhóm được xoá, ${preview.filter((p) => p.action !== "erase").length} nhóm phải giữ/hạn chế`, requested_for_employment_id: body.employment_id, assignee_role: "auditor", expires_at: new Date(ctx.now().getTime() + 30 * 86_400_000).toISOString() });
        await q.query("UPDATE privacy_requests SET approval_id = $2 WHERE id = $1", [id, a]);
        await ctx.audit(q, { action: "privacy.request", object_type: "privacy_request", object_id: id, summary: `Tạo yêu cầu dữ liệu cá nhân (${body.kind}); chờ người bảo vệ dữ liệu duyệt`, reason: body.reason });
        return a;
      });
      return { status: 201, body: { data: { id, status: "pending_approval", approval_id: aid, subject_hash: hash, preview }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/privacy-requests/:id/decision", async (req, reply) =>
    withIdempotency(req, reply, "POST /privacy-requests/:id/decision", async () => {
      const ctx = req.ctx;
      ctx.require("privacy.manage");
      const e = ctx.requireEntity();
      const { id } = req.params as { id: string };
      const body = z.strictObject({ decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(2000).optional(), expected_subject_hash: z.string().max(200).optional() }).parse(req.body ?? {});
      const r = (await ctx.q<{ approval_id: string | null }>("SELECT approval_id FROM privacy_requests WHERE id = $1 AND legal_entity_id = $2", [id, e.id]))[0];
      if (!r?.approval_id) throw new DomainError("NOT_FOUND");
      await ctx.visibleEmploymentIds();
      const out = await ctx.tx((q) => decideApproval(ctx, q, r.approval_id!, { decision: body.decision, reason: body.reason ?? null, expected_subject_hash: body.expected_subject_hash ?? null }));
      return { status: 200, body: { data: { id, approval: out.approval, result: out.result }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---- Cài đặt riêng tư và thông báo ----
  app.get("/api/v1/privacy-settings", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("settings.read", "privacy.manage", "audit.read");
    await ensurePrivacySettings(ctx);
    const s = (await ctx.q("SELECT * FROM tenant_privacy_settings"))[0];
    return sendOk(reply, { ...s, updated_at: iso(s.updated_at), biometric_capability: false, biometric_note: "Sinh trắc học là tích hợp tuỳ chọn, mặc định tắt; chưa có kết nối được xác minh", watermark_note: "Xuất dữ liệu luôn có watermark và hạn tải" }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.patch("/api/v1/privacy-settings", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /privacy-settings", async () => {
      const ctx = req.ctx;
      ctx.require("settings.manage");
      const body = z.strictObject({ expected_version: zVersion, location_mode: z.enum(["checkin_only", "off"]).optional(), biometric_enabled: z.boolean().optional(), notify_access_anomaly: z.boolean().optional(), notify_connector: z.boolean().optional(), notify_retention: z.boolean().optional() }).parse(req.body ?? {});
      await ensurePrivacySettings(ctx);
      const s = (await ctx.q<{ version: number }>("SELECT version FROM tenant_privacy_settings"))[0];
      if (!s) throw new DomainError("NOT_FOUND");
      assertVersion(s.version, body.expected_version, "Cài đặt");
      if (body.biometric_enabled) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chưa có kết nối sinh trắc học được xác minh; không bật thu thập sinh trắc học");
      const sets: string[] = [];
      const params: unknown[] = [];
      for (const k of ["location_mode", "biometric_enabled", "notify_access_anomaly", "notify_connector", "notify_retention"] as const) if (body[k] !== undefined) { params.push(body[k]); sets.push(`${k} = $${params.length}`); }
      params.push(ctx.user.id, ctx.nowIso());
      await ctx.tx(async (q) => {
        await q.query(`UPDATE tenant_privacy_settings SET ${[...sets, `updated_by = $${params.length - 1}`, `updated_at = $${params.length}`, "version = version + 1"].join(", ")}`, params);
        await ctx.audit(q, { action: "privacy_settings.update", object_type: "privacy_settings", object_id: ctx.tenant.id, summary: "Cập nhật cài đặt riêng tư/thông báo", after: { ...body, expected_version: undefined } });
      });
      const ns = (await ctx.q("SELECT * FROM tenant_privacy_settings"))[0];
      return { status: 200, body: { data: { ...ns, updated_at: iso(ns.updated_at) }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---- Diễn tập sao lưu ----
  app.get("/api/v1/backup-drills", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("settings.read", "audit.read");
    const rows = await ctx.q("SELECT * FROM backup_drills ORDER BY created_at DESC LIMIT 20");
    return sendOk(reply, rows.map((d) => ({ ...d, rpo_seconds: d.rpo_seconds === null ? null : Number(d.rpo_seconds), created_at: iso(d.created_at), started_at: iso(d.started_at), finished_at: iso(d.finished_at), backup_point: iso(d.backup_point) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/backup-drills", async (req, reply) =>
    withIdempotency(req, reply, "POST /backup-drills", async () => {
      const ctx = req.ctx;
      ctx.require("settings.manage");
      ctx.requireEntity();
      const body = z.strictObject({ note: z.string().trim().max(500).optional(), simulate_corruption: z.boolean().default(false) }).parse(req.body ?? {});
      const id = newId("bkd");
      return ctx.tx(async (q) => {
        await q.query("INSERT INTO backup_drills (id, tenant_id, status, simulate_corruption, note, requested_by, created_at) VALUES ($1,$2,'queued',$3,$4,$5,$6)", [id, ctx.tenant.id, body.simulate_corruption, body.note ?? "Diễn tập sao lưu/khôi phục trên dữ liệu demo", ctx.user.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "backup.drill_requested", object_type: "backup_drill", object_id: id, summary: `Yêu cầu diễn tập sao lưu/khôi phục${body.simulate_corruption ? " (có giả lập hỏng dữ liệu để kiểm tra bộ phát hiện)" : ""}` });
        const r = await acceptJob(reply, ctx, q, { queue: "report", kind: "g7_backup_drill", payload: { drill_id: id }, dedupe_key: `g7_drill:${id}` }, { drill_id: id });
        await q.query("UPDATE backup_drills SET job_id = $2 WHERE id = $1", [id, (r.body.data as { job_id: string }).job_id]);
        return r;
      });
    }, { required: true })
  );

  // ---- Telemetry lỗi trình duyệt (T012) ----
  const zCtxVal = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);
  app.post("/api/v1/client-errors", async (req, reply) =>
    withIdempotency(req, reply, "POST /client-errors", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ route: z.string().max(200), component: z.string().max(120).optional(), message: z.string().max(2000), stack: z.string().max(8000).optional(), context: z.record(z.string().max(60), zCtxVal).refine((o) => Object.keys(o).length <= 30, "Tối đa 30 khoá").default({}) }).parse(req.body ?? {});
      const clean = scrubTelemetry(body) as { route: string; component?: string; message: string; stack?: string; context: Record<string, unknown> };
      const id = newId("cer");
      await ctx.q("INSERT INTO client_error_reports (id, tenant_id, user_id, route, component, message, stack, context, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [id, ctx.tenant.id, ctx.user.id, String(clean.route).split("?")[0], clean.component ?? null, clean.message, clean.stack ?? null, JSON.stringify(clean.context ?? {}), ctx.nowIso()]);
      return { status: 201, body: { data: { id, stored: { route: String(clean.route).split("?")[0], message: clean.message, context: clean.context } }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/client-errors", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("settings.read", "audit.read");
    const rows = await ctx.q("SELECT id, user_id, route, component, message, context, created_at FROM client_error_reports ORDER BY created_at DESC LIMIT 50");
    return sendOk(reply, rows.map((r) => ({ ...r, created_at: iso(r.created_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  // ---- Sức khoẻ vận hành ----
  app.get("/api/v1/ops/health", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("settings.read", "audit.read");
    const tid = ctx.tenant.id;
    const now = ctx.nowIso();
    const jobs = (await ctx.db.system.query<{ queue: string; state: string; n: number }>("SELECT queue, state, count(*)::int AS n FROM jobs WHERE tenant_id = $1 GROUP BY queue, state ORDER BY queue, state", [tid])).rows;
    const expired = (await ctx.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM jobs WHERE tenant_id = $1 AND state = 'running' AND lease_until < $2", [tid, now])).rows[0]?.n ?? 0;
    const outbox = (await ctx.db.system.query<{ n: number; oldest: Date | null }>("SELECT count(*)::int AS n, min(occurred_at) AS oldest FROM outbox_events WHERE tenant_id = $1 AND published_at IS NULL", [tid])).rows[0];
    const published = (await ctx.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id = $1 AND published_at IS NOT NULL", [tid])).rows[0]?.n ?? 0;
    const receipts = (await ctx.db.system.query<{ n: number }>("SELECT count(*)::int AS n FROM inbox_receipts r JOIN outbox_events e ON e.id = r.event_id WHERE e.tenant_id = $1", [tid])).rows[0]?.n ?? 0;
    const dead = (await ctx.db.system.query<{ id: string; source: string; error_class: string; created_at: Date; resolved_at: Date | null }>("SELECT id, source, error_class, created_at, resolved_at FROM dead_letters WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 20", [tid])).rows;
    const drill = (await ctx.q("SELECT id, status, rpo_seconds, rto_ms, finished_at FROM backup_drills ORDER BY created_at DESC LIMIT 1"))[0] ?? null;
    return sendOk(reply, {
      app: { name: "TAKI PEOPLE OS", version: APP_VERSION, mode: ctx.config.appMode, db: ctx.db.kind, ai_provider: deps.config.aiProvider, now },
      jobs,
      expired_leases: expired,
      outbox: { unpublished: outbox?.n ?? 0, oldest_unpublished_at: iso(outbox?.oldest ?? null), published, consumer_receipts: receipts, note: "Consumer ghi biên nhận (event, consumer) trước khi xử lý; sự kiện lặp không xử lý hai lần" },
      dead_letters: dead.map((d) => ({ ...d, created_at: iso(d.created_at), resolved_at: iso(d.resolved_at) })),
      last_backup_drill: drill ? { ...drill, rpo_seconds: drill.rpo_seconds === null ? null : Number(drill.rpo_seconds), finished_at: iso(drill.finished_at) } : null,
      worker_note: "Worker dùng lease + fence token: worker hết lease không ghi được kết quả cũ"
    }, ctx.meta({ as_of: now, freshness: "fresh" }));
  });
}
