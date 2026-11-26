/**
 * Nhóm G6: Tổng quan (M01), Bàn làm việc (M02/M33), Trung tâm phê duyệt (M12/M36), Báo cáo + chốt kỳ + xuất (M29),
 * Trợ lý AI (M30), Quy tắc và phân quyền (M31), Kết nối và nhật ký (M32), consumer snapshot CRM.
 * Mọi tổng/đếm chỉ trên bản ghi trong quyền + pháp nhân (lib/access.ts); mutation có Idempotency-Key bắt buộc;
 * audit + outbox cùng transaction. Chi tiết: docs/notes/g6.md.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerDashboardRoutes } from "./g6-dashboard";
import { registerApprovalCenterRoutes } from "./g6-approvals";
import { registerReportRoutes } from "./g6-reports";
import { registerAiRoutes } from "./g6-ai";
import { registerAdminRoutes } from "./g6-admin";
import { registerCrmRoutes } from "./g6-crm";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerDashboardRoutes(app);
  await registerApprovalCenterRoutes(app);
  await registerReportRoutes(app);
  await registerAiRoutes(app);
  await registerAdminRoutes(app, deps);
  await registerCrmRoutes(app);
}
