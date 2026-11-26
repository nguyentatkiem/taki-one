/**
 * Route của nhóm màn G4 (xem docs/DEV_GUIDE.md). Chỉ nhóm G4 sửa file này và các file routes/modules/g4-*.ts.
 * S22 crawl + issue (g4-crawl), S23 chẩn đoán URL + đề xuất kỹ thuật (g4-urls), S24 index/sitemap (g4-indexing),
 * S25 hiệu suất (g4-perf), S26 liên kết nội bộ (g4-links), S27 schema (g4-schema), S28 migration (g4-migrations).
 * Tạo/tạm dừng/tiếp tục/huỷ crawl dùng API có sẵn ở routes/runtime.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerCrawl } from "./g4-crawl";
import { registerUrls } from "./g4-urls";
import { registerIndexing } from "./g4-indexing";
import { registerPerformance } from "./g4-perf";
import { registerLinks } from "./g4-links";
import { registerSchema } from "./g4-schema";
import { registerMigrations } from "./g4-migrations";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerCrawl(app);
  await registerUrls(app);
  await registerIndexing(app);
  await registerPerformance(app);
  await registerLinks(app);
  await registerSchema(app);
  await registerMigrations(app);
}
