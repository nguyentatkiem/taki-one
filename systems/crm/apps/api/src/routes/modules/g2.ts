/**
 * Route của nhóm G2 (xem docs/DEV_GUIDE.md): khách hàng 360 (M09/M35), doanh nghiệp và người liên hệ (M10),
 * phân khúc (M11), tái mua và gia hạn (M25), tìm kiếm toàn cục. Chỉ nhóm G2 sửa file này và các file routes/modules/g2-*.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as customers from "./g2-customers";
import * as contacts from "./g2-contacts";
import * as segments from "./g2-segments";
import * as renewals from "./g2-renewals";
import * as search from "./g2-search";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [customers, contacts, segments, renewals, search]) await m.register(app, deps);
}
