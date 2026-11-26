/**
 * Route của nhóm G3: lead, trùng/tranh chấp, attribution, đơn (M14, M15, M16, M17, M36). Xem docs/notes/g3.md.
 * - g3-leads.ts   POST /referrals, GET /referrals/options, GET /leads(/:code), POST /leads/:code/decisions, lead-cases
 * - g3-attr.ts    GET /attribution/:order, POST /attributions/:id/decisions, POST /orders/:id/coupon-claims, POST /orders/:id/attribution-reviews, GET /attribution-reviews
 * - g3-orders.ts  GET /orders, GET /orders/:id  (GET /orders/:id/calculation thuộc G4)
 * - g3-portal.ts  GET/POST /portal/referrals, GET /portal/referrals/options, GET /portal/orders/:id
 * Bộ xử lý sự kiện CRM LeadAccepted / LeadRejected đăng ký trong lib/g3-lead.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import "../../lib/g3-lead";
import * as leads from "./g3-leads";
import * as attr from "./g3-attr";
import * as orders from "./g3-orders";
import * as portal from "./g3-portal";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [leads, attr, orders, portal]) await m.register(app, deps);
}
