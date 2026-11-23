/**
 * Route nhóm G5 (xem docs/DEV_GUIDE.md): bảng tin, cộng đồng, ghi nhận, khảo sát, thông báo bắt buộc.
 * Thẻ poll/announcement (registerCardResolver) và việc hẹn giờ đăng (registerSchedulerTick) đăng ký khi import module.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerPostRoutes } from "./g5-posts";
import { registerCommunityRoutes } from "./g5-communities";
import { registerAnnouncementRoutes } from "./g5-announcements";
import { registerPollRoutes } from "./g5-polls";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  // /announcements/pending phải đăng ký trước /announcements/:id (Fastify ưu tiên route tĩnh, giữ thứ tự cho dễ đọc)
  await registerAnnouncementRoutes(app, deps);
  await registerPostRoutes(app, deps);
  await registerCommunityRoutes(app, deps);
  await registerPollRoutes(app, deps);
}
