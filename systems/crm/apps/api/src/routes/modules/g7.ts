/**
 * Route của nhóm G7 (xem docs/DEV_GUIDE.md): AI Sales (M29/M40), Agent và tự động hoá (M30), vai trò và phân quyền (M31),
 * kết nối và nhật ký hệ thống (M32), trung tâm quản trị /admin, và API dùng chung: chia sẻ bản ghi, xuất dữ liệu, nghỉ việc/khoá.
 * Chỉ nhóm G7 sửa file này và các file routes/modules/g7-*.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { setG7Config } from "./g7-shared";
import { registerAssistant } from "./g7-assistant";
import { registerAgents } from "./g7-agents";
import { registerAdmin } from "./g7-admin";
import { registerExports } from "./g7-exports";
import { registerOps } from "./g7-ops";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  setG7Config(deps.config);
  await registerAssistant(app, deps);
  await registerAgents(app, deps);
  await registerAdmin(app, deps);
  await registerExports(app, deps);
  await registerOps(app, deps);
}
