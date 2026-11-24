/**
 * Route nhóm G4 (xem docs/DEV_GUIDE.md mục Phân nhóm): SOP (M18-M21), lượt chạy và bàn giao việc (M22, M36),
 * ngoại lệ và cải tiến (M23), đọc bắt buộc và đào tạo (M24, M35). Chỉ nhóm G4 sửa file này và các file routes/modules/g4-*.ts.
 * Import các file con cũng đăng ký: submit guard "sop", approval handler "run_migration", consumer ReleaseActivated (SOP + đọc lại),
 * processor webhook crm (LeadAssigned) và workspace (TaskAccepted/TaskCompleted).
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerSopRoutes } from "./g4-sops";
import { registerRunRoutes } from "./g4-runs";
import { registerReadingRoutes } from "./g4-reading";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerSopRoutes(app, deps);
  await registerRunRoutes(app, deps);
  await registerReadingRoutes(app, deps);
}
