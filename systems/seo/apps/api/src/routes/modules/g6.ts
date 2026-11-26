/**
 * Route của nhóm màn G6 (xem docs/DEV_GUIDE.md). Chỉ nhóm G6 sửa file này và các file routes/modules/g6-*.ts.
 * S35 doanh thu (g6-revenue), S36 thử nghiệm + bài học (g6-experiments), S37 agent (g6-agents),
 * S38 policy + ngân sách (g6-policies), S39 vận hành (g6-operations), S40 trợ lý + báo cáo (g6-assistant).
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as revenue from "./g6-revenue";
import * as experiments from "./g6-experiments";
import * as agents from "./g6-agents";
import * as policies from "./g6-policies";
import * as operations from "./g6-operations";
import * as assistant from "./g6-assistant";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  for (const m of [revenue, experiments, agents, policies, operations, assistant]) await m.register(app);
}
