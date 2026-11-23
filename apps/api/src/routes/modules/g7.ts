/**
 * Route nhóm G7 (xem docs/DEV_GUIDE.md): M29 Trợ lý AI, M30 AI và tự động hoá, M31 Thành viên và quyền,
 * M32 Bảo mật và tích hợp, M40 Cá nhân và cài đặt. Động cơ quy tắc và việc định kỳ ở g7-engine.ts (đăng ký khi import).
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import "./g7-engine";
import { registerAiRoutes } from "./g7-ai";
import { registerAdminRoutes } from "./g7-admin";
import { registerSecurityRoutes } from "./g7-security";
import { registerMeRoutes } from "./g7-me";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerAiRoutes(app, deps);
  await registerAdminRoutes(app, deps);
  await registerSecurityRoutes(app, deps);
  await registerMeRoutes(app, deps);
}
