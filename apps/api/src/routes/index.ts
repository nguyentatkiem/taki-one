import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";
import * as core from "./core";
import * as integration from "./integration";
import * as g1 from "./modules/g1";
import * as g2 from "./modules/g2";
import * as g3 from "./modules/g3";
import * as g4 from "./modules/g4";
import * as g5 from "./modules/g5";
import * as g6 from "./modules/g6";
import * as g7 from "./modules/g7";

/**
 * Lõi + route của 7 nhóm màn: G1 lead/nhập/chia/điểm, G2 khách hàng 360/doanh nghiệp/phân khúc/tái mua/tìm kiếm,
 * G3 pipeline/cơ hội/cấu hình/chốt, G4 hoạt động/cuộc gọi/hộp thư/chuỗi chăm sóc, G5 sản phẩm/báo giá/duyệt/đơn hàng/thanh toán,
 * G6 tổng quan/bàn làm việc/dự báo/hiệu suất/nguồn marketing, G7 AI/Agent/phân quyền/kết nối/nhật ký.
 */
export async function registerModuleRoutes(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [core, g1, g2, g3, g4, g5, g6, g7, integration]) await m.register(app, deps);
}
