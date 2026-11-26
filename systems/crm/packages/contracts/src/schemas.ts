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
/** Nội dung ghi chú/tin nhắn: văn bản thuần, không HTML. */
export const zBody = z.string().max(20000);
/** Tiền: chuỗi decimal không âm, tối đa 2 chữ số thập phân (VND hiển thị số nguyên). */
export const zMoney = z.string().trim().regex(/^\d{1,15}(\.\d{1,2})?$/, "Số tiền dạng chuỗi số, tối đa 2 chữ số thập phân");
export const zCurrency = z.string().regex(/^[A-Z]{3}$/, "Mã tiền tệ 3 chữ cái").default("VND");
export const zPercent = z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/, "Phần trăm dạng chuỗi số").refine((v) => Number(v) <= 100, "Không vượt 100%");
