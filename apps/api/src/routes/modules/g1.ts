/**
 * Route của nhóm G1 (xem docs/DEV_GUIDE.md): lead (M04, M05, M34), nhập CSV và xử lý trùng (M06), chia lead và SLA (M07),
 * chấm điểm (M08), webhook lead_form (AC01). Chỉ nhóm G1 sửa file này và các file routes/modules/g1-*.ts.
 */
import type { FastifyInstance } from "fastify";
import { registerSchedulerTick } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import { registerLeadRoutes } from "./g1-leads";
import { registerLeadActionRoutes } from "./g1-lead-actions";
import { registerImportRoutes } from "./g1-import";
import { registerRoutingRoutes, runSlaTick } from "./g1-routing";
import { registerScoringRoutes } from "./g1-scoring";
import { registerWebhookRoutes } from "./g1-webhook";

// Tick SLA đăng ký một lần khi nạp module (worker nhúng gọi ~30 giây/lần trong demo)
registerSchedulerTick(async (deps) => {
  await runSlaTick(deps);
});

export async function register(app: FastifyInstance, deps: ServerDeps) {
  // Route tĩnh (check-duplicates, bulk, merge) đăng ký trước route có tham số để rõ ràng; Fastify vẫn ưu tiên route tĩnh.
  await registerLeadRoutes(app, deps);
  await registerLeadActionRoutes(app, deps);
  await registerImportRoutes(app, deps);
  await registerRoutingRoutes(app, deps);
  await registerScoringRoutes(app, deps);
  await registerWebhookRoutes(app, deps);
}
