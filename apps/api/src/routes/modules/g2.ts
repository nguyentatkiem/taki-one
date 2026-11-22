/**
 * Route của nhóm màn G2 (xem docs/DEV_GUIDE.md). Chỉ nhóm G2 sửa file này và các file routes/modules/g2-*.ts.
 * S08 /keywords, S09 /keywords/clusters, S10 /topics, S11 /research/serp, S12 /opportunities, S13 /roadmap.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerKeywords } from "./g2-keywords";
import { registerClusters } from "./g2-clusters";
import { registerTopics } from "./g2-topics";
import { registerSerp } from "./g2-serp";
import { registerPlanning } from "./g2-planning";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerKeywords(app);
  await registerClusters(app);
  await registerTopics(app);
  await registerSerp(app);
  await registerPlanning(app);
}
