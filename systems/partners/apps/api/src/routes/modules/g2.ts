/**
 * Route của nhóm G2 (M07-M13, M35): chương trình, chính sách hoa hồng có phiên bản, cấp bậc, chiến dịch, kho nội dung, link + QR, coupon,
 * redirect công khai /api/v1/r/:token và cổng /api/v1/portal/{links,assets}. Ghi chú bàn giao: docs/notes/g2.md.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerPrograms } from "./g2-programs";
import { registerTools } from "./g2-tools";
import { registerPortal } from "./g2-portal";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerPrograms(app, deps);
  await registerTools(app, deps);
  await registerPortal(app, deps);
}
