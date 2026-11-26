/** Tiện ích dùng chung cho route: kiểm phiên bản, job 202, dừng tự động hoá, thông tin rút gọn thành viên. */
import type { FastifyReply } from "fastify";
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { enqueueJob, type Queue } from "@taki/runtime";
import type { Ctx } from "../context";
import { realtime } from "../realtime";
import { iso, sendOk } from "../http";

/** Optimistic concurrency: thiếu expected_version → 422; lệch → 409 VERSION_CONFLICT (không ghi đè mù). */
export function assertVersion(current: number, expected: number | undefined | null, what = "Bản ghi") {
  if (expected === undefined || expected === null) throw new DomainError("VALIDATION_FAILED", "Thiếu expected_version (không hỗ trợ ghi đè mù)", { fieldErrors: { expected_version: "Bắt buộc" } });
  if (Number(current) !== Number(expected)) throw new DomainError("VERSION_CONFLICT", `${what} đã thay đổi (phiên bản hiện tại ${current}, bạn sửa từ ${expected})`, { currentVersion: Number(current), context: { current_version: Number(current) } });
}

export async function acceptJob(ctx: Ctx, q: Queryable, j: { queue: Queue; kind: string; payload: Record<string, unknown>; dedupe_key: string; priority?: number; run_after?: string }, extra: Record<string, unknown> = {}) {
  const job = await enqueueJob(q, { tenant_id: ctx.tenant.id, queue: j.queue, kind: j.kind, payload: { ...j.payload, requested_by: ctx.member.id }, dedupe_key: j.dedupe_key, correlation_id: ctx.traceId, run_after: j.run_after ?? ctx.nowIso(), priority: j.priority, created_by: ctx.member.id });
  return { status: 202, body: { data: { job_id: job.id, status_url: `/api/v1/jobs/${job.id}`, state: "queued", deduplicated: !job.created, ...extra }, meta: ctx.meta() } };
}

export function sendAccepted(reply: FastifyReply, ctx: Ctx, jobId: string, extra: Record<string, unknown> = {}) {
  return sendOk(reply, { job_id: jobId, status_url: `/api/v1/jobs/${jobId}`, state: "queued", ...extra }, ctx.meta(), { status: 202 });
}

/** Dừng tự động hoá/AI (nút Dừng ở M30) chặn lần chạy mới do agent/quy tắc khởi tạo. */
export async function isFrozen(ctx: Ctx, scope: { agent_id?: string | null; rule_id?: string | null } = {}): Promise<{ frozen: boolean; reason: string | null; freeze_id: string | null }> {
  const rows = await ctx.q<{ id: string; reason: string }>(
    "SELECT id, reason FROM automation_freezes WHERE active AND (scope_type = 'tenant' OR (scope_type = 'agent' AND scope_id = $1) OR (scope_type = 'rule' AND scope_id = $2)) ORDER BY frozen_at DESC LIMIT 1",
    [scope.agent_id ?? "", scope.rule_id ?? ""]
  );
  return rows[0] ? { frozen: true, reason: rows[0].reason, freeze_id: rows[0].id } : { frozen: false, reason: null, freeze_id: null };
}

export async function assertNotFrozen(ctx: Ctx, scope: { agent_id?: string | null; rule_id?: string | null } = {}) {
  const f = await isFrozen(ctx, scope);
  if (f.frozen) throw new DomainError("AUTOMATION_FROZEN", `Tự động hoá đang dừng: ${f.reason}`, { context: { freeze_id: f.freeze_id } });
}

export interface MemberLite {
  id: string;
  display_name: string;
  full_name: string;
  title: string | null;
  department_id: string | null;
  department_name: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
  kind: "employee" | "guest";
  status: string;
  presence: string;
  online: boolean;
}

/**
 * Thông tin rút gọn của thành viên để hiển thị (tên, chức danh, phòng, trạng thái liên hệ). Không có dữ liệu nhạy cảm.
 * Gọi NGOÀI ctx.tx (PGlite một kết nối).
 */
export async function membersLite(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, MemberLite>> {
  const uniq = [...new Set(ids.filter(Boolean) as string[])];
  const out = new Map<string, MemberLite>();
  if (!uniq.length) return out;
  const rows = await ctx.q<MemberLite>(
    "SELECT m.id, m.display_name, m.full_name, m.title, m.department_id, d.name AS department_name, m.avatar_color, m.avatar_url, m.kind, m.status, m.presence FROM members m LEFT JOIN departments d ON d.id = m.department_id WHERE m.id = ANY($1)",
    [uniq]
  );
  for (const r of rows) out.set(r.id, { ...r, online: realtime.isOnline(ctx.tenant.id, r.id) || ["online", "busy", "in_meeting", "focus"].includes(r.presence) && r.presence !== "offline" });
  return out;
}

export function lite(map: Map<string, MemberLite>, id: string | null | undefined): MemberLite | null {
  return id ? map.get(id) ?? null : null;
}

/** Ngày giờ ISO an toàn cho response. */
export { iso };
