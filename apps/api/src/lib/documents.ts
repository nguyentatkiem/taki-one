/**
 * Tài liệu (đặc tả mục 6, 11, 17): mỗi lần cấp link và mỗi lần tải đều kiểm tra quyền đối tượng chủ (đơn, hợp đồng, khoản thu...).
 * Link ký HMAC 5 phút gắn người dùng; tài liệu bị cách ly (quarantined) hoặc chặn quét không tải được.
 * Nhóm sở hữu đối tượng đăng ký kiểm tra quyền: registerDocumentAccess(object_type, fn) và (tuỳ chọn) bộ kết xuất nội dung
 * cho khoá "generated:<kind>:..." bằng registerDocumentRenderer(kind, fn). Bản demo kết xuất văn bản có dấu MÔ PHỎNG.
 */
import { DomainError } from "@taki/contracts";
import type { Ctx } from "../context";

export interface DocumentRow {
  id: string;
  kind: string;
  object_type: string;
  object_id: string;
  file_name: string;
  mime: string;
  sha256: string;
  storage_key: string;
  scan_status: string;
  quarantined: boolean;
  legal_hold: boolean;
  is_simulated: boolean;
  legal_entity_id: string | null;
  deleted_at: string | null;
}

type AccessFn = (ctx: Ctx, objectId: string) => Promise<boolean>;
type RenderFn = (ctx: Ctx, doc: DocumentRow) => Promise<{ mime: string; body: string | Buffer }>;
const ACCESS = new Map<string, AccessFn>();
const RENDER = new Map<string, RenderFn>();

export function registerDocumentAccess(objectType: string, fn: AccessFn) {
  ACCESS.set(objectType, fn);
}
export function registerDocumentRenderer(kind: string, fn: RenderFn) {
  RENDER.set(kind, fn);
}

export async function checkDocumentAccess(ctx: Ctx, id: string): Promise<DocumentRow> {
  const doc = (await ctx.q<DocumentRow>("SELECT id, kind, object_type, object_id, file_name, mime, sha256, storage_key, scan_status, quarantined, legal_hold, is_simulated, legal_entity_id, deleted_at FROM documents WHERE id = $1", [id]))[0];
  if (!doc || doc.deleted_at) throw new DomainError("NOT_FOUND");
  if (doc.legal_entity_id && !ctx.inLegalEntity(doc.legal_entity_id)) throw new DomainError("NOT_FOUND");
  const fn = ACCESS.get(doc.object_type);
  if (!fn || !(await fn(ctx, doc.object_id))) throw new DomainError("NOT_FOUND");
  if (doc.quarantined || doc.scan_status === "blocked") throw new DomainError("SCOPE_DENIED", "Tài liệu đang bị cách ly để kiểm tra, chưa tải được");
  return doc;
}

export async function renderDocument(ctx: Ctx, doc: DocumentRow): Promise<{ mime: string; body: string | Buffer }> {
  const m = /^generated:([a-z_]+):/.exec(doc.storage_key);
  const fn = m ? RENDER.get(m[1]) : undefined;
  if (fn) return fn(ctx, doc);
  return { mime: "text/plain; charset=utf-8", body: `TÀI LIỆU MÔ PHỎNG · ${doc.file_name}\nLoại: ${doc.kind}\nHash: ${doc.sha256}\nKhông phải bản gốc có giá trị pháp lý hoặc kế toán.\n` };
}
