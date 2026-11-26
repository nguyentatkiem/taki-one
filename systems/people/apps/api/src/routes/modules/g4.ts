/**
 * Route nhóm G4 (xem docs/DEV_GUIDE.md): S21 chính sách lương, S22 rule pack thuế/BH, S23 kỳ tính lương,
 * S24 phiếu tính + trace/replay/điều chỉnh, S25 kiểm tra/đối soát bảng lương, S27 hồ sơ thuế/BH/tờ khai nháp.
 * Approval handler: payroll_check, rule_pack, pay_policy, payroll_adjustment. Job: payroll:calculate_run.
 * Handler đăng ký khi import các file g4-*.ts (side effect ở cấp module).
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerRuns } from "./g4-runs";
import { registerCalcs } from "./g4-calcs";
import { registerPolicies } from "./g4-policies";
import { registerRules } from "./g4-rules";
import { registerValidation } from "./g4-validation";
import { registerStatutory } from "./g4-statutory";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerRuns(app, deps);
  await registerCalcs(app, deps);
  await registerPolicies(app, deps);
  await registerRules(app, deps);
  await registerValidation(app, deps);
  await registerStatutory(app, deps);
}
