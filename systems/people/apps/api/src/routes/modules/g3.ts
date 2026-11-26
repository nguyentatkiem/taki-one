/**
 * Route nhóm G3: ca, xếp ca/đổi ca, ngoại lệ công, phép, OT/công tác, bảng công, khoá kỳ (S13, S14, S16-S20).
 * Import các file g3-* cũng đăng ký approval handler (time_correction, leave, overtime, roster_publish, time_adjustment),
 * job handler time:timesheet_calculate và consumer outbox AttendanceEventAccepted.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerShiftRoutes } from "./g3-shifts";
import { registerRosterRoutes } from "./g3-rosters";
import { registerExceptionRoutes } from "./g3-exceptions";
import { registerLeaveRoutes } from "./g3-leave";
import { registerOvertimeRoutes } from "./g3-overtime";
import { registerTimesheetRoutes } from "./g3-timesheets";
import { registerPeriodRoutes } from "./g3-periods";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerShiftRoutes(app);
  await registerRosterRoutes(app);
  await registerExceptionRoutes(app);
  await registerLeaveRoutes(app);
  await registerOvertimeRoutes(app);
  await registerTimesheetRoutes(app);
  await registerPeriodRoutes(app);
}
