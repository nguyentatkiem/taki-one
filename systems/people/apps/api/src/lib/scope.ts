/**
 * Tiện ích dùng chung cho route: optimistic concurrency, che trường nhạy cảm ở server, danh bạ nhân sự theo phạm vi,
 * job 202, kiểm tra freeze, ngưỡng riêng tư.
 */
import type { FastifyReply } from "fastify";
import { DomainError } from "@taki/contracts";
import { enqueueJob, type Queue } from "@taki/runtime";
import type { Queryable } from "@taki/db";
import type { Ctx, SensitiveField } from "../context";
import { sendOk } from "../http";

/** So expected_version với version hiện tại; lệch → VERSION_CONFLICT kèm current_version (không last-write-wins). */
export function assertVersion(current: number, expected: number | undefined | null, what = "Bản ghi") {
  if (expected === undefined || expected === null) throw new DomainError("VALIDATION_FAILED", "Thiếu expected_version (không hỗ trợ ghi đè mù)", { fieldErrors: { expected_version: "Bắt buộc" } });
  if (Number(current) !== Number(expected)) throw new DomainError("VERSION_CONFLICT", `${what} đã thay đổi (phiên bản hiện tại ${current}, bạn sửa từ ${expected})`, { currentVersion: Number(current), context: { current_version: Number(current) } });
}

/** Che trường theo quyền: trường không được xem bị đặt null và ghi tên vào redacted (để UI hiển thị "đã ẩn theo quyền"). */
export function redactFields<T extends Record<string, unknown>>(ctx: Ctx, row: T, spec: Partial<Record<SensitiveField, string[]>>, redacted?: Set<string>): T {
  const out: Record<string, unknown> = { ...row };
  for (const [field, keys] of Object.entries(spec) as [SensitiveField, string[]][]) {
    if (ctx.canSeeField(field)) continue;
    for (const k of keys) {
      if (k in out) {
        out[k] = null;
        redacted?.add(k);
      }
    }
  }
  return out as T;
}

export interface EmployeeBrief {
  employment_id: string;
  employee_code: string;
  full_name: string;
  status: string;
  employment_type: string;
  work_status: string;
  hire_date: string;
  exit_date: string | null;
  unit_id: string | null;
  unit_name: string | null;
  position_id: string | null;
  position_title: string | null;
  job_family: string | null;
  manager_employment_id: string | null;
  fte: string | null;
  location_id: string | null;
}

/**
 * Danh bạ nhân sự trong phạm vi (không chứa lương/định danh/ngân hàng). asOf mặc định hôm nay.
 * ids: lọc thêm theo danh sách (vẫn giao với phạm vi).
 */
export async function employeeDirectory(ctx: Ctx, opts: { ids?: string[]; asOf?: string; includeEnded?: boolean } = {}): Promise<EmployeeBrief[]> {
  const e = ctx.requireEntity();
  const asOf = opts.asOf ?? ctx.today();
  const params: unknown[] = [e.id, asOf];
  let where = "em.legal_entity_id = $1";
  if (!opts.includeEnded) where += " AND em.status <> 'ended'";
  if (opts.ids) {
    params.push(opts.ids);
    where += ` AND em.id = ANY($${params.length})`;
  }
  where += await ctx.empFilter("em.id", params);
  const rows = await ctx.q<EmployeeBrief>(
    `SELECT em.id AS employment_id, em.employee_code, p.full_name, em.status, em.employment_type, em.work_status, em.hire_date::text, em.exit_date::text,
            a.unit_id, ur.name AS unit_name, a.position_id, pos.title AS position_title, pos.job_family, a.manager_employment_id, a.fte::text AS fte, em.location_id
       FROM employments em
       JOIN persons p ON p.id = em.person_id
       LEFT JOIN LATERAL (
         SELECT * FROM assignments x WHERE x.employment_id = em.id AND x.valid_from <= $2 AND (x.valid_to IS NULL OR x.valid_to > $2)
         ORDER BY x.valid_from DESC LIMIT 1) a0 ON true
       LEFT JOIN LATERAL (
         SELECT * FROM assignments y WHERE y.employment_id = em.id ORDER BY y.valid_from DESC LIMIT 1) alast ON true
       LEFT JOIN LATERAL (SELECT COALESCE(a0.unit_id, alast.unit_id) AS unit_id, COALESCE(a0.position_id, alast.position_id) AS position_id, COALESCE(a0.manager_employment_id, alast.manager_employment_id) AS manager_employment_id, COALESCE(a0.fte, alast.fte) AS fte) a ON true
       LEFT JOIN LATERAL (SELECT name FROM org_unit_revisions r WHERE r.unit_id = a.unit_id AND r.valid_from <= $2 AND (r.valid_to IS NULL OR r.valid_to > $2) ORDER BY r.valid_from DESC LIMIT 1) ur ON true
       LEFT JOIN positions pos ON pos.id = a.position_id
      WHERE ${where}
      ORDER BY em.employee_code`,
    params
  );
  return rows;
}

/** Trả 202 + job_id + status_url; không trả success cho kết quả chưa có. */
export async function acceptJob(reply: FastifyReply, ctx: Ctx, q: Queryable, j: { queue: Queue; kind: string; payload: Record<string, unknown>; dedupe_key: string; priority?: number }, extra: Record<string, unknown> = {}) {
  const job = await enqueueJob(q, { tenant_id: ctx.tenant.id, legal_entity_id: ctx.entity?.id ?? null, queue: j.queue, kind: j.kind, payload: { ...j.payload, requested_by: ctx.user.id }, dedupe_key: j.dedupe_key, correlation_id: ctx.traceId, run_after: ctx.nowIso(), priority: j.priority, created_by: ctx.user.id });
  return { status: 202, body: { data: { job_id: job.id, status_url: `/api/v1/jobs/${job.id}`, state: "queued", deduplicated: !job.created, ...extra }, meta: ctx.meta() } };
}

export function sendAccepted(reply: FastifyReply, ctx: Ctx, jobId: string, extra: Record<string, unknown> = {}) {
  return sendOk(reply, { job_id: jobId, status_url: `/api/v1/jobs/${jobId}`, state: "queued", ...extra }, ctx.meta(), { status: 202 });
}

/** Freeze AI/tự động hoá chặn mutation mới do agent/automation khởi tạo (T103). */
export async function assertNotFrozen(ctx: Ctx, agentKey?: string | null) {
  const f = await ctx.isFrozen(agentKey);
  if (f.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${f.reason}`, { context: { freeze_id: f.freeze_id } });
}

/** Ngưỡng riêng tư của tenant (mặc định 5): nhóm nhỏ hơn → ẩn/gộp. */
export function privacyThreshold(ctx: Ctx): number {
  return ctx.tenant.privacy_threshold || 5;
}

export function actorOf(ctx: Ctx) {
  return { id: ctx.user.id, name: ctx.user.name, roles: ctx.roles };
}
