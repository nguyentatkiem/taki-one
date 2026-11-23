/**
 * Route nhóm G2: S09 cổng nhân viên (/me/...), S10 hộp phê duyệt + uỷ quyền, S11 tổng quan chấm công + đồng bộ thiết bị,
 * S12 nhật ký log gốc + đối soát + mô hình lệch giờ, S15 chấm công di động; nhận log thiết bị qua webhook ký HMAC.
 * Approval handler đăng ký khi import: profile_change, beneficiary_change (g2-portal), clock_explanation (g2-clock).
 * Job handler: import:g2.device_sync (g2-attendance).
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as portal from "./g2-portal";
import * as approvals from "./g2-approvals";
import * as attendance from "./g2-attendance";
import * as clock from "./g2-clock";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await portal.register(app, deps);
  await approvals.register(app, deps);
  await attendance.register(app, deps);
  await clock.register(app, deps);
}
