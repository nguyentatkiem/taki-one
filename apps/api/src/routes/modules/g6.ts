/**
 * Route của nhóm G6 (xem docs/DEV_GUIDE.md): M02 Tổng quan sales, M03/M33 Bàn làm việc, M26 Dự báo doanh số, M27 Hiệu suất đội sales,
 * M28 Nguồn lead và đóng góp marketing, trung tâm báo cáo /reports. Chỉ đọc bảng nhóm khác qua lib/access.ts + reportMemberScope;
 * ghi bảng của G6 (forecast_snapshots, forecast_commits). Chỉ nhóm G6 sửa file này và các file routes/modules/g6-*.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as dashboard from "./g6-dashboard";
import * as workspace from "./g6-workspace";
import * as forecast from "./g6-forecast";
import * as reports from "./g6-reports";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  await dashboard.register(app);
  await workspace.register(app);
  await forecast.register(app);
  await reports.register(app);
}
