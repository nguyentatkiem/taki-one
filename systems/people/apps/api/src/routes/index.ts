import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";
import * as core from "./core";
import * as integration from "./integration";
import * as takiOne from "./taki-one";
import * as g1 from "./modules/g1";
import * as g2 from "./modules/g2";
import * as g3 from "./modules/g3";
import * as g4 from "./modules/g4";
import * as g5 from "./modules/g5";
import * as g6 from "./modules/g6";
import * as g7 from "./modules/g7";

/** Lõi + route của 7 nhóm màn (G1 hồ sơ/tổ chức, G2 cổng nhân viên/duyệt/log công, G3 ca/phép/bảng công, G4 lương/quy tắc, G5 thưởng/duyệt/chi trả/phiếu, G6 hiệu suất/phát triển, G7 tổng quan/phân tích/AI/quản trị). */
export async function registerModuleRoutes(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [core, g1, g2, g3, g4, g5, g6, g7, integration, takiOne]) await m.register(app, deps);
}
