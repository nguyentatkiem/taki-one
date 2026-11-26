/**
 * Route của nhóm màn G3 (xem docs/DEV_GUIDE.md). Chỉ nhóm G3 sửa file này và các file routes/modules/g3-*.ts.
 * Content factory + xuất bản: S14 brief, S15 trình biên tập, S16 kiểm duyệt, S17 media, S18 lịch,
 * S19 xuất bản (bổ sung cho API gateway), S20 kho nội dung, S21 suy giảm và làm mới.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerBriefs } from "./g3-briefs";
import { registerContent } from "./g3-content";
import { registerReviews } from "./g3-reviews";
import { registerAssets } from "./g3-assets";
import { registerCalendar } from "./g3-calendar";
import { registerPublishing } from "./g3-publishing";
import { registerRefresh } from "./g3-refresh";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await registerBriefs(app);
  await registerContent(app);
  await registerReviews(app);
  await registerAssets(app);
  await registerCalendar(app);
  await registerPublishing(app);
  await registerRefresh(app);
}
