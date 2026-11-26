/**
 * Route nhóm G6 (xem docs/DEV_GUIDE.md mục Phân nhóm): điều hành, quyền, kết nối, vận hành.
 * - g6-overview.ts: GET /dashboard (M01), /my-work (M02), /health (M30), /m/home (M33)
 * - g6-acl.ts: GET /admin/permissions, /admin/acl/inspect, /admin/acl/grants; POST /admin/acl/grants, /admin/acl/grants/:id/revoke; GET /audit (M31)
 * - g6-ops.ts: GET /admin/integrations + pause/resume (M32); GET /admin/ops, POST /admin/flags/:key (runbook); GET /admin/retention,
 *   POST /documents/:id/legal-hold(/release), /documents/:id/delete-request (AC38); POST /admin/backups, /admin/restore-drills (AC39)
 * Chỉ nhóm G6 sửa file này và các file routes/modules/g6-*.ts, lib/g6-*.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerOverview } from "./g6-overview";
import { registerAcl } from "./g6-acl";
import { registerOps } from "./g6-ops";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerOverview(app, deps);
  await registerAcl(app, deps);
  await registerOps(app, deps);
}
