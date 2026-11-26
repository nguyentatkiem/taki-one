/**
 * Route nhóm G7 (xem docs/DEV_GUIDE.md): S01 Tổng quan, S38 Phân tích nguồn lực và chi phí, S39 AI Agent và vòng lặp cải tiến,
 * S40 Quản trị, tích hợp và bảo vệ dữ liệu. Job handler (xuất báo cáo, chạy agent, diễn tập sao lưu), approval handler
 * (lesson, privacy_request, access_grant), consumer outbox và tick thu hồi quyền tạm được đăng ký khi import các file g7-*.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerAnalytics } from "./g7-analytics";
import { registerReports } from "./g7-reports";
import { registerAgents } from "./g7-agents";
import { registerAdmin } from "./g7-admin";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerAnalytics(app, deps);
  await registerReports(app, deps);
  await registerAgents(app, deps);
  await registerAdmin(app, deps);
}
