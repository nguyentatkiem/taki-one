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

/**
 * Lõi + route của 6 nhóm màn (đặc tả mục 22):
 * G1 kho và nhập nguồn (M03-M08, M38) · G2 vòng đời tài liệu: đọc, biên soạn, so sánh, phê duyệt, phát hành, thu hồi (M09-M13, M39)
 * G3 DNA doanh nghiệp (M14-M17) · G4 SOP, lượt chạy, đọc bắt buộc và đào tạo (M18-M24, M35, M36)
 * G5 tìm kiếm, hỏi AI, phản hồi, gói agent, đánh giá (M25-M29, M34, M37, M40) · G6 tổng quan, bàn làm việc, sức khoẻ, quyền, kết nối, vận hành (M01, M02, M30-M33)
 */
export async function registerModuleRoutes(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [core, g1, g2, g3, g4, g5, g6, integration]) await m.register(app, deps);
}
