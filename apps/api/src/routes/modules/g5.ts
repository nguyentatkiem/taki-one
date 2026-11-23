/**
 * Route nhóm G5 (xem docs/DEV_GUIDE.md): S26 thưởng/hoa hồng, S28 phê duyệt và khoá lương, S29 chi trả và đối soát, S30 phiếu lương và khiếu nại.
 * Approval handler đăng ký khi import module: payroll_approve, variable_pay, payment_retry.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerApprovalRoutes } from "./g5-approval";
import { registerPaymentRoutes } from "./g5-payments";
import { registerPayslipRoutes } from "./g5-payslips";
import { registerVariableRoutes } from "./g5-variable";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerVariableRoutes(app, deps);
  await registerApprovalRoutes(app, deps);
  await registerPaymentRoutes(app, deps);
  await registerPayslipRoutes(app, deps);
}
