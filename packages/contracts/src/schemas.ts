/** Schema zod dùng chung cho body của API. DTO theo module nằm trong route tương ứng. */
import { z } from "zod";

export const zLogin = z.object({ email: z.string().trim().email("Email chưa đúng định dạng").max(200), return_to: z.string().max(500).optional() });
export const zSelectTenant = z.object({ tenant_id: z.string().min(1).max(64) });
export const zSelectProject = z.object({ project_id: z.string().min(1).max(64) });
export const zId = z.string().min(1).max(80).regex(/^[\w:.-]+$/, "Mã không hợp lệ");
export const zVersion = z.number().int().min(0);
export const zReason = z.string().trim().min(5, "Cần ghi lý do tối thiểu 5 ký tự").max(2000);
export const zListQuery = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), sort: z.string().max(40).optional(), q: z.string().max(200).optional() });
