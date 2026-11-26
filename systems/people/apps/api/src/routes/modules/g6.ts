/**
 * Route nhóm G6 · Hiệu suất và phát triển (S31-S37), xem docs/DEV_GUIDE.md.
 * - g6-okr.ts      S31 OKR: /objectives, /objectives/:id/approve, /objectives/:id/key-results
 * - g6-kpi.ts      S32-S33 KPI và scorecard: /metric-definitions, /metric-validations, /scorecards, /scorecards/:id/activate,
 *                  /metric-observations, /scorecards/:id/target-changes, /kpi-bonus-proposals, /performance-approvals
 * - g6-checkins.ts S34 check-in: /performance-checkins, /performance-comments, /performance-evidence
 * - g6-reviews.ts  S35-S36: /review-cycles, /reviews, /review-aggregations, /calibrations, /calibration-decisions, /performance-appeals
 * - g6-dev.ts      S37: /skills, /development-plans, /development-actions, /skill-assessments, /coaching-notes
 * Approval handler: scorecard, target_change, calibration.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerKpi, registerKpiApprovalHandlers } from "./g6-kpi";
import { registerOkr } from "./g6-okr";
import { registerCheckins } from "./g6-checkins";
import { registerReviews, registerReviewApprovalHandlers } from "./g6-reviews";
import { registerDev } from "./g6-dev";

registerKpiApprovalHandlers();
registerReviewApprovalHandlers();

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerOkr(app);
  await registerKpi(app);
  await registerCheckins(app);
  await registerReviews(app);
  await registerDev(app);
}
