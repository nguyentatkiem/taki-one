import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";
import * as core from "./core";
import * as files from "./files";
import * as integration from "./integration";
import * as g1 from "./modules/g1";
import * as g2 from "./modules/g2";
import * as g3 from "./modules/g3";
import * as g4 from "./modules/g4";
import * as g5 from "./modules/g5";
import * as g6 from "./modules/g6";
import * as g7 from "./modules/g7";

/**
 * Lõi + route của 7 nhóm màn: G1 chat, G2 tệp/tài liệu/tìm kiếm/thông báo/danh bạ, G3 công việc/dự án/phê duyệt,
 * G4 lịch/họp, G5 bảng tin/cộng đồng/thông báo bắt buộc, G6 hiệu suất/đánh giá, G7 AI/quản trị/cá nhân.
 */
export async function registerModuleRoutes(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [core, files, g1, g2, g3, g4, g5, g6, g7, integration]) await m.register(app, deps);
}
