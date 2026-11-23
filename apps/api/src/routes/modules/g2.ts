/**
 * Route nhóm G2 (xem docs/DEV_GUIDE.md): tài liệu (M08), tìm kiếm toàn cục (M09), thông báo (M10, M38), danh bạ và hồ sơ (M16).
 * Thẻ "document" trong chat được đăng ký ở g2-docs.ts (registerCardResolver khi module được import).
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerDocs } from "./g2-docs";
import { registerSearch } from "./g2-search";
import { registerNotifications } from "./g2-notifications";
import { registerDirectory } from "./g2-directory";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerDocs(app, deps);
  await registerSearch(app, deps);
  await registerNotifications(app, deps);
  await registerDirectory(app, deps);
}
