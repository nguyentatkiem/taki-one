/**
 * Route của nhóm G5 (M23-M27, M39, M40): khiếu nại + điều chỉnh có duyệt, lập/duyệt/gửi/theo dõi đợt chi qua App 05 mô phỏng,
 * gian lận và tạm giữ, tài khoản nhận tiền, hỗ trợ và khiếu nại trên cổng. Bộ xử lý webhook app05 và approval handler đăng ký
 * khi nạp lib/g5-handlers. Ghi chú bàn giao: docs/notes/g5.md.
 */
import type { FastifyInstance } from "fastify";
import "../../lib/g5-handlers";
import { receiveWebhook } from "../../lib/webhook";
import type { ServerDeps } from "../../server";
import { registerDisputeRoutes } from "./g5-disputes";
import { registerPayoutRoutes } from "./g5-payouts";
import { registerProfileRoutes } from "./g5-profiles";
import { registerRiskRoutes } from "./g5-risk";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  // Route tĩnh cho callback App 05: lib/webhook chặn tên nguồn có chữ số (regex ^[a-z_]{2,40}$) nên "app05" bị 404.
  // Dùng CHÍNH receiveWebhook (chữ ký HMAC + timestamp ±5 phút, inbox trước ACK). Xem "Cần ghép" trong docs/notes/g5.md.
  app.post("/api/v1/webhooks/app05", async (req, reply) => receiveWebhook(req, reply, deps, "app05"));
  await registerPayoutRoutes(app, deps);
  await registerProfileRoutes(app, deps);
  await registerDisputeRoutes(app, deps);
  await registerRiskRoutes(app, deps);
}
