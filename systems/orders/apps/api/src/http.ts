/**
 * Envelope { data, page?, meta } và lỗi Problem Details (docs/02_data_api.md mục 4).
 * Không trả token, raw stack hoặc nội dung tenant khác.
 */
import type { FastifyReply } from "fastify";
import { DomainError, ERROR_CODES, type ApiResponse, type ErrorCode, type PageInfo, type ProblemDetails, type ResponseMeta } from "@taki/contracts";
import { TransitionError } from "@taki/domain";
import { ZodError } from "zod";

export function bigintReplacer(_k: string, v: unknown) {
  return typeof v === "bigint" ? v.toString() : v;
}

export function sendOk<T>(reply: FastifyReply, data: T, meta: ResponseMeta, opts: { page?: PageInfo; status?: number } = {}) {
  const body: ApiResponse<T> = { data, meta, ...(opts.page ? { page: opts.page } : {}) };
  return reply.status(opts.status ?? 200).send(body);
}

export function problem(code: ErrorCode, traceId: string, detail?: string, fieldErrors?: Record<string, string>, context?: Record<string, unknown>, currentVersion?: number, requestId?: string): ProblemDetails {
  const def = ERROR_CODES[code];
  return {
    type: `https://taki-ocp.local/problems/${code.toLowerCase()}`,
    title: def.title,
    status: def.http,
    code,
    detail: detail ?? def.title,
    request_id: requestId ?? traceId.replace(/^trc_/, "req_"),
    trace_id: traceId,
    retryable: def.retryable,
    ...(fieldErrors ? { field_errors: fieldErrors } : {}),
    ...(currentVersion !== undefined ? { current_version: currentVersion } : {}),
    ...(context ? { safe_context: context } : {})
  };
}

export function mapError(err: unknown): { status: number; code: ErrorCode; detail?: string; fieldErrors?: Record<string, string>; context?: Record<string, unknown>; currentVersion?: number } {
  if (err instanceof DomainError) return { status: ERROR_CODES[err.code].http, code: err.code, detail: err.message, fieldErrors: err.fieldErrors, context: err.context, currentVersion: err.currentVersion };
  if (err instanceof TransitionError) return { status: 409, code: "CONFLICT", detail: err.message, context: { from: err.from, to: err.to, machine: err.machine } };
  if (err instanceof ZodError) {
    const fe: Record<string, string> = {};
    for (const i of err.issues) fe[i.path.join(".") || "_"] = i.message;
    return { status: 422, code: "VALIDATION_FAILED", fieldErrors: fe };
  }
  const e = err as { code?: string; statusCode?: number; message?: string };
  // Bất biến tiền ở tầng DB (constraint trigger) là chốt chặn cuối: không vượt số dư, lịch khớp nghĩa vụ
  if (typeof e?.message === "string" && e.message.includes("TAKI_INVARIANT")) {
    const msg = e.message.replace(/^.*TAKI_INVARIANT:\s*/, "");
    if (/lịch thu/.test(msg)) return { status: 422, code: "SCHEDULE_MISMATCH", detail: msg };
    if (/sửa|khôi phục|đảo/.test(msg)) return { status: 409, code: "CONFLICT", detail: msg };
    return { status: 422, code: "INSUFFICIENT_AVAILABLE", detail: msg };
  }
  if (e?.code === "23505") return { status: 409, code: "CONFLICT", detail: "Bản ghi trùng khoá duy nhất (đã tồn tại hoặc đang được xử lý)" };
  if (e?.code === "23514") return { status: 422, code: "VALIDATION_FAILED", detail: "Dữ liệu vi phạm ràng buộc nghiệp vụ" };
  if (e?.statusCode === 400 || e?.statusCode === 415) return { status: 422, code: "VALIDATION_FAILED", detail: "Yêu cầu không hợp lệ" };
  if (e?.statusCode === 404) return { status: 404, code: "NOT_FOUND" };
  if (e?.statusCode === 413) return { status: 422, code: "VALIDATION_FAILED", detail: "Nội dung gửi lên quá lớn" };
  return { status: 500, code: "INTERNAL" };
}

/** Cursor opaque gắn với scope + hash bộ lọc; dùng cursor của scope khác → lỗi. */
export function encodeCursor(offset: number, scopeKey: string): string {
  return Buffer.from(JSON.stringify({ o: offset, s: scopeKey })).toString("base64url");
}
export function decodeCursor(c: string | undefined | null, scopeKey: string): number {
  if (!c) return 0;
  let v: { o?: unknown; s?: unknown };
  try {
    v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
  } catch {
    throw new DomainError("VALIDATION_FAILED", "Cursor không hợp lệ");
  }
  if (v.s !== scopeKey) throw new DomainError("SCOPE_DENIED", "Cursor thuộc phạm vi hoặc bộ lọc khác");
  return Number.isInteger(v.o) && (v.o as number) >= 0 ? (v.o as number) : 0;
}

export function pageOf<T>(rows: T[], cursor: string | undefined, limit: number | undefined, scopeKey: string, maxLimit = 200): { items: T[]; page: PageInfo } {
  const off = decodeCursor(cursor, scopeKey);
  const lim = Math.min(Math.max(1, limit || 25), maxLimit);
  const items = rows.slice(off, off + lim);
  return { items, page: { next_cursor: off + lim < rows.length ? encodeCursor(off + lim, scopeKey) : null, limit: lim, total: rows.length } };
}

/** Sort theo allowlist. "-key" = giảm dần. */
export function pickSort<T extends string>(requested: string | undefined, allowed: readonly T[], fallback: T, fallbackDir: "asc" | "desc" = "desc"): { key: T; dir: "asc" | "desc" } {
  const raw = (requested ?? "").trim();
  const desc = raw.startsWith("-");
  const key = (desc ? raw.slice(1) : raw) as T;
  if (!allowed.includes(key)) return { key: fallback, dir: fallbackDir };
  return { key, dir: desc ? "desc" : "asc" };
}

export function sortRows<T extends Record<string, any>>(rows: T[], key: string, dir: "asc" | "desc"): T[] {
  const m = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    const na = va === null || va === undefined;
    const nb = vb === null || vb === undefined;
    if (na && nb) return String(a.id ?? "").localeCompare(String(b.id ?? ""));
    if (na) return 1;
    if (nb) return -1;
    const ca = typeof va === "bigint" || typeof va === "number" ? Number(va) : String(va);
    const cb = typeof vb === "bigint" || typeof vb === "number" ? Number(vb) : String(vb);
    if (ca < cb) return -1 * m;
    if (ca > cb) return 1 * m;
    return String(a.id ?? "").localeCompare(String(b.id ?? ""));
  });
}

export function ymd(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

export function iso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number") return new Date(v).toISOString();
  return new Date(String(v)).toISOString();
}

/** Số (count/rate) từ DB; null giữ nguyên null. */
export function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  return Number(v);
}

export function num(v: unknown): number {
  return v === null || v === undefined ? 0 : Number(v);
}

/** Tiền từ DB (numeric) → chuỗi decimal chuẩn hoá ('20000000', '1234.5'); null giữ nguyên null (không thay bằng 0). */
export function money(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = typeof v === "bigint" ? v.toString() : String(v);
  if (!s.includes(".")) return s;
  const t = s.replace(/0+$/, "").replace(/\.$/, "");
  return t === "-0" ? "0" : t;
}

/** Ngày date của Postgres → YYYY-MM-DD (PGlite trả Date ở UTC 00:00). */
export function dateStr(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}
