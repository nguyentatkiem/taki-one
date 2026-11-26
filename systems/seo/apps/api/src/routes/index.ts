import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";
import * as core from "./core";
import * as gateway from "./gateway";
import * as runtime from "./runtime";
import * as g1 from "./modules/g1";
import * as g2 from "./modules/g2";
import * as g3 from "./modules/g3";
import * as g4 from "./modules/g4";
import * as g5 from "./modules/g5";
import * as g6 from "./modules/g6";

/** Lõi (core, gateway, runtime) + route của 6 nhóm màn. */
export async function registerModuleRoutes(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [core, gateway, runtime, g1, g2, g3, g4, g5, g6]) await m.register(app, deps);
}
