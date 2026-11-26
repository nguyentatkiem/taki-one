/**
 * Envelope và lỗi chuẩn cho /api/v1 (đặc tả mục 19): { data, page?, meta } hoặc { error }.
 * Không lộ token hay stack trace; message tiếng Việt; có correlation_id.
 */
import type { FastifyReply } from "fastify";
import { DomainError, ERROR_CODES, type ApiResponse, type ErrorCode, type PageInfo, type ResponseMeta } from "@taki/contracts";
import { ZodError } from "zod";

export function bigintReplacer(_k: string, v: unknown) {
  return typeof v === "bigint" ? v.toString() : v;
}

export function sendOk<T>(reply: FastifyReply, data: T, meta: ResponseMeta, opts: { page?: PageInfo; status?: number } = {}) {
  const body: ApiResponse<T> = { data, meta, ...(opts.page ? { page: opts.page } : {}) };
  return reply.status(opts.status ?? 200).send(body);
}

export function errorBody(code: ErrorCode, correlationId: string, message?: string, fieldErrors?: Record<string, string>, details?: Record<string, unknown>) {
  const def = ERROR_CODES[code];
  return {
    error: {
      code,
      message_vi: message ?? def.message_vi,
      retryable: def.retryable,
      correlation_id: correlationId,
      ...(fieldErrors ? { field_errors: fieldErrors } : {}),
      ...(details ? { details } : {})
    }
  };
}

export function mapError(err: unknown): { status: number; code: ErrorCode; message?: string; fieldErrors?: Record<string, string>; details?: Record<string, unknown> } {
  if (err instanceof DomainError) return { status: ERROR_CODES[err.code].http, code: err.code, message: err.message, fieldErrors: err.fieldErrors, details: err.details };
  if (err instanceof ZodError) {
    const fe: Record<string, string> = {};
    for (const i of err.issues) fe[i.path.join(".") || "_"] = i.message;
    return { status: 422, code: "VALIDATION_FAILED", fieldErrors: fe };
  }
  const e = err as { code?: string; statusCode?: number; message?: string };
  if (e?.code && e.code in ERROR_CODES) return { status: ERROR_CODES[e.code as ErrorCode].http, code: e.code as ErrorCode, message: e.message };
  if (e?.statusCode === 413) return { status: 422, code: "VALIDATION_FAILED", message: "Dữ liệu hoặc tệp gửi lên quá lớn" };
  if (e?.statusCode === 400 || e?.statusCode === 415) return { status: 422, code: "VALIDATION_FAILED", message: "Yêu cầu không hợp lệ" };
  if (e?.statusCode === 404) return { status: 404, code: "NOT_FOUND" };
  return { status: 500, code: "INTERNAL" };
}

/** Cursor ổn định: mã hoá offset trên thứ tự (sort, id) xác định. */
export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString("base64url");
}
export function decodeCursor(c: string | undefined | null): number {
  if (!c) return 0;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    return Number.isInteger(v.o) && v.o >= 0 ? v.o : 0;
  } catch {
    return 0;
  }
}

export function pageOf<T>(rows: T[], cursor: string | undefined, limit: number): { items: T[]; page: PageInfo } {
  const off = decodeCursor(cursor);
  const lim = Math.min(Math.max(1, limit || 25), 200);
  const items = rows.slice(off, off + lim);
  return { items, page: { next_cursor: off + lim < rows.length ? encodeCursor(off + lim) : null, limit: lim, total: rows.length } };
}

/** Chỉ cho sort theo allowlist. */
export function pickSort<T extends string>(requested: string | undefined, allowed: readonly T[], fallback: T): { key: T; dir: "asc" | "desc" } {
  const raw = (requested ?? "").trim();
  const desc = raw.startsWith("-");
  const key = (desc ? raw.slice(1) : raw) as T;
  if (!allowed.includes(key)) return { key: fallback, dir: "desc" };
  return { key, dir: desc ? "desc" : "asc" };
}

export function sortRows<T extends Record<string, any>>(rows: T[], key: string, dir: "asc" | "desc"): T[] {
  const m = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    const na = va === null || va === undefined;
    const nb = vb === null || vb === undefined;
    if (na && nb) return String(a.id).localeCompare(String(b.id));
    if (na) return 1;
    if (nb) return -1;
    const ca = typeof va === "bigint" || typeof va === "number" ? Number(va) : String(va);
    const cb = typeof vb === "bigint" || typeof vb === "number" ? Number(vb) : String(vb);
    if (ca < cb) return -1 * m;
    if (ca > cb) return 1 * m;
    return String(a.id).localeCompare(String(b.id));
  });
}

/** Chuyển date/Date về YYYY-MM-DD. */
export function ymd(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

export function iso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return new Date(String(v)).toISOString();
}

export function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  return Number(v);
}

export function minor(v: unknown): string {
  if (v === null || v === undefined) return "0";
  if (typeof v === "bigint") return v.toString();
  const s = String(v);
  return s.includes(".") ? s.split(".")[0] : s;
}
