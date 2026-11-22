/**
 * Tiện ích dùng chung của nhóm G6 (S35-S40): tên người dùng, job ghi nhận tất định, ngày, quyền vận hành.
 * Không phải file dùng chung toàn hệ thống: chỉ route modules/g6-*.ts import.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { enqueueJob, type Queue } from "@taki/runtime";
import { sha256 } from "@taki/domain/hash";
import type { Ctx } from "../../context";
import { connectionFreshness, PERIOD, todayLocal } from "../../lib/metrics";

/** Tên hiển thị của user (bảng hệ thống). Agent service identity hiển thị là AI service. */
export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return {};
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  const out: Record<string, string> = {};
  for (const u of r.rows) out[u.id] = u.name;
  for (const id of list) if (!out[id]) out[id] = /^A\d{2}$/.test(id) ? `Agent ${id}` : id;
  return out;
}

/**
 * Ghi nhận job cho tác vụ tính lại tất định (attribution, đánh giá thí nghiệm, dựng báo cáo) và đóng job ngay trong
 * cùng transaction. Runtime hiện chưa có worker cho hàng đợi report/evaluator; phép tính ở đây chỉ là truy vấn SQL
 * + hàm thuần (không gọi LLM, không gọi mạng) nên chạy trong request vẫn giữ hợp đồng 202 + job_id + status_url.
 */
export async function recordInlineJob(q: Queryable, ctx: Ctx, j: { queue: Queue; kind: string; payload: Record<string, unknown>; dedupe_key: string; result: unknown }) {
  const p = ctx.requireProject();
  const job = await enqueueJob(q, { tenant_id: ctx.tenant.id, project_id: p.id, queue: j.queue, kind: j.kind, payload: j.payload, dedupe_key: j.dedupe_key, correlation_id: ctx.traceId, run_after: ctx.nowIso(), created_by: ctx.user.id, max_attempts: 1 });
  await q.query("UPDATE jobs SET state = 'done', attempts = 1, result = $2, updated_at = $3 WHERE id = $1 AND tenant_id = $4", [job.id, JSON.stringify(j.result ?? null), ctx.nowIso(), ctx.tenant.id]);
  return job;
}

/** Ngày dữ liệu đầy đủ gần nhất của site (GSC) để tính số ngày quan sát; thiếu → kỳ chuẩn. */
export async function siteDataThrough(ctx: Ctx, siteId: string): Promise<string> {
  const f = await connectionFreshness(ctx, siteId, "gsc");
  return f.data_through ?? PERIOD.end;
}

export function daysBetweenInclusive(start: string, end: string): number {
  const d = Math.round((Date.parse(`${end.slice(0, 10)}T00:00:00Z`) - Date.parse(`${start.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
  return d < 0 ? 0 : d + 1;
}

export function addDays(ymd: string, n: number): string {
  return new Date(Date.parse(`${ymd.slice(0, 10)}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export { todayLocal };

/** Thao tác vận hành (xác nhận cảnh báo, giao sự cố, phát lại dead letter): người có quyền dừng tự động hoá. */
export function requireOperator(ctx: Ctx) {
  ctx.require("operations.read");
  if (!ctx.has("automation.freeze")) throw new DomainError("FORBIDDEN_SCOPE", "Thao tác vận hành cần vai trò được phép dừng tự động hoá (Owner, SEO Lead, Technical SEO)", { context: { missing_permission: "automation.freeze" } });
}

/** Hash danh sách người nhận báo cáo (chữ thường, bỏ trùng, sắp xếp); trùng công thức với fixtures G6. */
export function recipientsHash(list: string[]): string {
  return `sha256:${sha256(JSON.stringify([...new Set(list.map((x) => x.trim().toLowerCase()))].sort()))}`;
}

/** Che mã khách hàng/lead khi không có quyền pii.read: giữ 2 ký tự cuối để đối chiếu nội bộ. */
export function maskId(v: string | null | undefined, canPii: boolean): string | null {
  if (!v) return null;
  if (canPii) return v;
  return `${v.slice(0, 4)}•••${v.slice(-2)}`;
}

export function bigSum(values: (string | number | bigint | null | undefined)[]): bigint {
  let t = 0n;
  for (const v of values) if (v !== null && v !== undefined && v !== "") t += BigInt(typeof v === "number" ? Math.trunc(v) : v);
  return t;
}

/** Đọc query string an toàn (chuỗi đơn). */
export function qstr(query: unknown, key: string, max = 120): string | null {
  const v = (query as Record<string, unknown> | undefined)?.[key];
  if (typeof v !== "string" || !v.trim()) return null;
  return v.trim().slice(0, max);
}

export function qint(query: unknown, key: string, def: number, min = 1, max = 200): number {
  const v = Number((query as Record<string, unknown> | undefined)?.[key]);
  if (!Number.isFinite(v)) return def;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}
