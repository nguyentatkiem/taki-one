/**
 * Nhóm G5: Hoá đơn và chứng từ (M26), Bàn giao và nghiệm thu (M27), Cổng khách (M18, M28, M37).
 * - g5-invoices.ts: yêu cầu hoá đơn, gửi phát hành/tra soát (AC31), webhook invoice_sandbox, quyền tải chứng từ hoá đơn.
 * - g5-handoff.ts: cổng bàn giao, yêu cầu bàn giao LMS/vận hành (AC32, AC33), checklist, nghiệm thu, webhook lms_sandbox, consumer outbox.
 * - g5-portal.ts: cổng khách (định danh riêng, magic link, grant theo đơn, AC17, AC34) + link đăng nhập do nhân viên tạo.
 * Xem docs/notes/g5.md.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerHandoffRoutes } from "./g5-handoff";
import { registerInvoiceRoutes } from "./g5-invoices";
import { registerPortalRoutes } from "./g5-portal";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerInvoiceRoutes(app, deps);
  await registerHandoffRoutes(app, deps);
  await registerPortalRoutes(app, deps);
}
