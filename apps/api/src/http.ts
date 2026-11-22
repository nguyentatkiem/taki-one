import { randomUUID } from 'node:crypto';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, type ZodType } from 'zod';
import { DomainError } from '@tva/domain';
import type { ApiErrorBody, ApiMeta, FieldErrors } from '@tva/contracts';

/** Phản hồi thành công chuẩn {data, meta:{request_id, next_cursor}} (đặc tả mục 17). */
export function ok<T>(req: FastifyRequest, reply: FastifyReply, data: T, meta: Partial<ApiMeta> = {}, status = 200) {
  return reply.status(status).send({ data, meta: { request_id: req.id, ...meta } });
}

/** Validate đầu vào bằng zod; lỗi trả field_errors theo trường. */
export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input ?? {});
  if (r.success) return r.data;
  throw zodToDomain(r.error);
}

export function zodToDomain(err: ZodError): DomainError {
  const fieldErrors: FieldErrors = {};
  for (const i of err.issues) {
    const k = i.path.join('.') || '_';
    if (!fieldErrors[k]) fieldErrors[k] = i.message;
  }
  return new DomainError('validation_failed', 'Dữ liệu chưa hợp lệ', { fieldErrors });
}

export function genRequestId() {
  return 'req_' + randomUUID().replace(/-/g, '').slice(0, 20);
}

export function installErrorHandling(app: FastifyInstance) {
  app.setErrorHandler((error: FastifyError | Error, req, reply) => {
    let de: DomainError;
    if (error instanceof DomainError) de = error;
    else if (error instanceof ZodError) de = zodToDomain(error);
    else if ((error as FastifyError).validation) de = new DomainError('validation_failed', 'Dữ liệu chưa hợp lệ');
    else if ((error as FastifyError).statusCode === 413) de = new DomainError('bad_request', 'Tệp vượt giới hạn dung lượng cấu hình ở server');
    else if ((error as FastifyError).statusCode && (error as FastifyError).statusCode! < 500) {
      de = new DomainError('bad_request', 'Yêu cầu không hợp lệ');
    } else if ((error as any).code === '23505') {
      de = new DomainError('conflict', 'Bản ghi đã tồn tại (trùng khoá duy nhất)');
    } else if ((error as any).code === '23503') {
      de = new DomainError('not_found', 'Liên kết tới bản ghi không tồn tại trong phạm vi');
    } else if ((error as any).code === '22P02') {
      de = new DomainError('not_found', 'Mã không hợp lệ');
    } else {
      req.log.error({ err: error, request_id: req.id }, 'Lỗi không lường trước');
      de = new DomainError('internal', 'Lỗi hệ thống, vui lòng thử lại', { retryable: true });
    }
    const body: ApiErrorBody = {
      error: { code: de.code, message: de.message, field_errors: de.fieldErrors, retryable: de.retryable, details: de.details },
      request_id: req.id,
    };
    reply.status(de.status).send(body);
  });
  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send({ error: { code: 'not_found', message: 'Không tìm thấy đường dẫn', retryable: false }, request_id: req.id });
  });
}

/* ============ Phân trang cursor (limit mặc định 25, tối đa 100) ============ */
export function encodeCursor(v: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(v)).toString('base64url');
}
export function decodeCursor<T = Record<string, any>>(c?: string | null): T | null {
  if (!c) return null;
  try {
    return JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as T;
  } catch {
    throw new DomainError('bad_request', 'Cursor không hợp lệ');
  }
}

/**
 * Trang theo (created_at desc, id desc). Truyền alias bảng; trả về mệnh đề và tham số bổ sung.
 * Dùng: const { where, params, finish } = keyset(query.cursor, query.limit, baseParams, 't')
 */
export function keyset(cursor: string | undefined, limit: number, params: unknown[], alias = '', col = 'created_at') {
  const c = decodeCursor<{ t: string; id: string }>(cursor);
  const a = alias ? alias + '.' : '';
  let where = '';
  const p = [...params];
  if (c) {
    p.push(c.t, c.id);
    where = ` and (${a}${col}, ${a}id) < ($${p.length - 1}::timestamptz, $${p.length}::uuid)`;
  }
  p.push(limit + 1);
  const limitSql = ` order by ${a}${col} desc, ${a}id desc limit $${p.length}`;
  const finish = <R extends { id: string }>(rows: R[]) => {
    const has = rows.length > limit;
    const page = has ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1] as any;
    return { rows: page, next_cursor: has && last ? encodeCursor({ t: new Date(last[col]).toISOString(), id: last.id }) : null };
  };
  return { where, limitSql, params: p, finish };
}
