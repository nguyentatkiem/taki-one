/** Schema zod dùng chung cho body của API. DTO theo module nằm trong route tương ứng. */
import { z } from "zod";

export const zLogin = z.object({
  email: z.string().trim().email("Email chưa đúng định dạng").max(200),
  password: z.string().min(1, "Nhập mật khẩu").max(200),
  tenant_hint: z.string().max(64).optional(),
  remember: z.boolean().optional(),
  return_to: z.string().max(500).optional()
});
export const zMfa = z.strictObject({ code: z.string().trim().min(6).max(8) });
export const zSelectTenant = z.object({ tenant_id: z.string().min(1).max(64) });
export const zId = z.string().min(1).max(80).regex(/^[\w:.-]+$/, "Mã không hợp lệ");
export const zVersion = z.number().int().min(0);
export const zReason = z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(2000);
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");
export const zIsoTime = z.string().datetime({ offset: true, message: "Thời điểm dạng ISO 8601" });
export const zPeriod = z.string().regex(/^\d{4}-\d{2}$/, "Kỳ dạng YYYY-MM");
export const zListQuery = z.object({ cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), sort: z.string().max(40).optional(), q: z.string().max(200).optional() });
/** Nội dung tin nhắn/bài viết: văn bản thuần + nhắc tên dạng @[Tên](mem_id); không HTML. */
export const zBody = z.string().max(20000);
export const zNote = z.string().trim().max(2000);

export const zExpectedVersion = z.number().int().min(0);
export const zContentHash = z.string().regex(/^sha256:[0-9a-f]{64}$/, "Hash nội dung dạng sha256:<64 hex>");
export const zClassification = z.enum(["public", "internal", "restricted", "secret"]);
export const zDocType = z.enum(["knowledge", "policy", "dna", "sop", "checklist", "faq"]);
export const zAclAction = z.enum(["read", "edit", "submit", "review", "publish", "revoke", "export", "manage"]);
/** Phạm vi chỉ GIỚI HẠN trong quyền auth, không mở rộng quyền (api_contract.yaml). */
export const zScope = z.strictObject({ organization_ids: z.array(z.string().min(1).max(80)).max(50).optional(), collection_ids: z.array(z.string().min(1).max(80)).max(50).optional() });
