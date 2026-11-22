/**
 * Route của nhóm màn G1 (xem docs/DEV_GUIDE.md). Chỉ nhóm G1 sửa file này và các file routes/modules/g1-*.ts.
 * S02 Danh mục website, S03 Khởi tạo dự án, S04 Kết nối và chất lượng dữ liệu, S05 Bộ não doanh nghiệp,
 * S06 Nguồn, bằng chứng và claim, S07 KPI và năng lực triển khai.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerProjects } from "./g1-projects";
import { registerConnections } from "./g1-connections";
import { registerKnowledge } from "./g1-knowledge";
import { registerClaims } from "./g1-claims";
import { registerGoals } from "./g1-goals";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerProjects(app, deps);
  await registerConnections(app, deps);
  await registerKnowledge(app, deps);
  await registerClaims(app, deps);
  await registerGoals(app, deps);
}
