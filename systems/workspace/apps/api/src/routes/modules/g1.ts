/**
 * Route nhóm G1 Chat (xem docs/DEV_GUIDE.md): hội thoại, tin nhắn, luồng, tệp trong hội thoại, trợ lý hội thoại, hẹn giờ gửi.
 * Màn: M02 hộp thư, M03/M04 chat, M05 luồng + tóm tắt AI, M06 quản lý nhóm, M07 tệp, M20 giao việc từ tin nhắn, M33/M34 mobile.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerConversationRoutes } from "./g1-conversations";
import { registerMessageRoutes } from "./g1-messages";
import { registerAiRoutes } from "./g1-ai";
import { registerScheduledRoutes } from "./g1-scheduled";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerConversationRoutes(app);
  await registerMessageRoutes(app);
  await registerAiRoutes(app);
  await registerScheduledRoutes(app);
}
