/**
 * Route của nhóm G5 (thương mại): M19 sản phẩm/bảng giá, M20 soạn báo giá + danh sách /quotes, M21/M39 duyệt giảm giá và ngoại lệ
 * (route quyết định chung POST /api/v1/approvals/:id/decide), M23 đơn hàng và bàn giao, M24 thanh toán và công nợ liên kết.
 * Import các file g5-*.ts cũng đăng ký handler duyệt (quote_version, price_change), consumer OpportunityWon, bộ xử lý webhook
 * (finance, orders), job đối soát đơn và việc định kỳ (hết hạn báo giá, bật giá đến ngày hiệu lực).
 * Chỉ nhóm G5 sửa file này và các file routes/modules/g5-*.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerApprovals } from "./g5-approvals";
import { registerOrders } from "./g5-orders";
import { registerPayments } from "./g5-payments";
import { registerProducts } from "./g5-products";
import { registerQuotes } from "./g5-quotes";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerProducts(app, deps);
  await registerQuotes(app, deps);
  await registerApprovals(app, deps);
  await registerOrders(app, deps);
  await registerPayments(app, deps);
}
