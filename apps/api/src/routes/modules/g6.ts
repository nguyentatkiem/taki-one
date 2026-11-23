/**
 * Route nhóm G6 (hiệu suất): M25 mục tiêu và KPI cá nhân, M26 hiệu suất và tải đội nhóm, M27 đánh giá định kỳ,
 * M39 hiệu suất và AI trên điện thoại (dùng lại API M25 + gợi ý của trợ lý hiệu suất). Xem docs/DEV_GUIDE.md.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerGoals } from "./g6-goals";
import { registerTeam } from "./g6-team";
import { registerReviews } from "./g6-reviews";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerGoals(app);
  await registerTeam(app);
  await registerReviews(app);
}
