/**
 * Route nhóm G1 (S02-S08): tổ chức, danh sách và hồ sơ nhân sự, tiếp nhận, hợp đồng, thu nhập, nghỉ việc.
 * Mỗi file con đăng ký route + approval handler (org_change, onboarding_confirm, contract, compensation, offboarding) khi import.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as org from "./g1-org";
import * as employees from "./g1-employees";
import * as onboarding from "./g1-onboarding";
import * as contracts from "./g1-contracts";
import * as comp from "./g1-comp";
import * as offboarding from "./g1-offboarding";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [org, employees, onboarding, contracts, comp, offboarding]) await m.register(app, deps);
}
