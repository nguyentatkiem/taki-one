import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";
import * as core from "./core";
import * as approvals from "./approvals";
import * as integration from "./integration";
import * as g1 from "./modules/g1";
import * as g2 from "./modules/g2";
import * as g3 from "./modules/g3";
import * as g4 from "./modules/g4";
import * as g5 from "./modules/g5";
import * as g6 from "./modules/g6";

/**
 * Lõi + route của 6 nhóm màn:
 * G1 đơn hàng (M03-M07, M34, M35) · G2 hợp đồng và ký (M08-M11, M13-M15, M36) · G3 lịch thu, yêu cầu thu, khoản thu, phân bổ (M16-M20, M37, M38)
 * G4 đối soát, công nợ, nhắc thu, hoàn, tranh chấp (M21-M25, M39, M40) · G5 hoá đơn, bàn giao, cổng khách (M18 trang khách, M26-M28)
 * G6 tổng quan, bàn làm việc, phê duyệt, báo cáo, AI, quản trị, kết nối (M01, M02, M12, M29-M33).
 */
export async function registerModuleRoutes(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [core, approvals, g1, g2, g3, g4, g5, g6, integration]) await m.register(app, deps);
}
