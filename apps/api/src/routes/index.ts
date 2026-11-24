import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";
import "../lib/engine";
import * as core from "./core";
import * as integration from "./integration";
import * as g1 from "./modules/g1";
import * as g2 from "./modules/g2";
import * as g3 from "./modules/g3";
import * as g4 from "./modules/g4";
import * as g5 from "./modules/g5";
import * as g6 from "./modules/g6";

/**
 * Lõi + route của 6 nhóm màn (đặc tả mục 18):
 * G1 đối tác, hồ sơ, thẩm định, membership, thoả thuận (M02-M06, M34) · G2 chương trình, chính sách, cấp bậc, chiến dịch, tài nguyên, link, coupon (M07-M13, M35)
 * G3 lead, trùng, attribution, đơn (M14-M17, M36) · G4 tính hoa hồng, sổ, hoàn, kỳ đối soát, bảng kê (M18-M22, M37, M38)
 * G5 khiếu nại, chi trả, rủi ro, tài khoản nhận tiền, hỗ trợ (M23-M27, M39, M40) · G6 tổng quan, hiệu quả, xếp hạng, AI, quyền, kết nối, trang chủ cổng (M01, M28-M33)
 */
export async function registerModuleRoutes(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [core, g1, g2, g3, g4, g5, g6, integration]) await m.register(app, deps);
}
