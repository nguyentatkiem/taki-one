import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";
import * as overview from "./overview";
import * as recommendations from "./recommendations";
import * as organization from "./organization";
import * as knowledge from "./knowledge";
import * as products from "./products";
import * as onboarding from "./onboarding";
import * as settings from "./settings";
import * as accounts from "./accounts";
import * as data from "./data";
import * as campaigns from "./campaigns";
import * as goals from "./goals";
import * as revenue from "./revenue";
import * as alerts from "./alerts";
import * as allocation from "./allocation";
import * as automation from "./automation";
import * as operations from "./operations";
import * as experiments from "./experiments";
import * as creatives from "./creatives";
import * as builder from "./builder";
import * as assistant from "./assistant";
import * as takiOne from "./taki-one";

/** Mỗi module một file, tự đăng ký route của mình dưới /api/v1. */
export async function registerModuleRoutes(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [overview, recommendations, organization, knowledge, products, onboarding, settings, accounts, data, campaigns, goals, revenue, alerts, allocation, automation, operations, experiments, creatives, builder, assistant, takiOne]) {
    await m.register(app, deps);
  }
}
