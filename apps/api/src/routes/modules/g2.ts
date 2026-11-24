/**
 * Route nhóm G2 · vòng đời tài liệu (docs/DEV_GUIDE.md mục Phân nhóm): đọc có nguồn (M09), biên soạn và cộng tác (M10), so sánh phiên bản (M11),
 * hàng chờ phê duyệt (M12), phát hành và hiệu lực + thu hồi (M13), duyệt trên di động (M39), báo lỗi (M40).
 * Chỉ nhóm G2 sửa file này và các file routes/modules/g2-*.ts, lib/g2-*.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as read from "./g2-read";
import * as edit from "./g2-edit";
import * as approvals from "./g2-approvals";
import * as releases from "./g2-releases";
import * as change from "./g2-change";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  for (const m of [read, edit, approvals, releases, change]) await m.register(app);
}
