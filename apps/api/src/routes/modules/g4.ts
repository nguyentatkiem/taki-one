/**
 * Route của nhóm G4 (xem docs/DEV_GUIDE.md): M15/M37 hoạt động, M16 cuộc gọi, M17/M38 hộp thư, M18 chuỗi chăm sóc.
 * Chỉ nhóm G4 sửa file này và các file routes/modules/g4-*.ts.
 * - g4-activities.ts: /activities (ngày/tuần theo múi giờ, tạo có kiểm trùng lịch, đổi lịch/huỷ giữ event_id, hoàn thành có version)
 * - g4-calls.ts: /calls (ghi cuộc gọi, transcript chỉ khi được phép, tóm tắt AI nháp chờ xác nhận)
 * - g4-inbox.ts: /inbox (hội thoại, gửi có kiểm quyền liên hệ + connector, chống trùng client_msg_id, job xác nhận phát)
 * - g4-sequences.ts: /sequences (bước, duyệt, bật/tạm dừng/dừng, ghi danh, scheduler chạy bước có kiểm tra trước mỗi bước)
 */
import type { FastifyInstance } from "fastify";
import { registerSchedulerTick } from "@taki/runtime";
import type { ServerDeps } from "../../server";
import { registerActivities } from "./g4-activities";
import { registerCalls } from "./g4-calls";
import { registerInbox, registerInboxJobs } from "./g4-inbox";
import { registerSequences, runSequenceTick } from "./g4-sequences";

registerInboxJobs();
// Chuỗi chăm sóc + nhắc lịch chạy theo nhịp scheduler (đăng ký một lần khi nạp module)
registerSchedulerTick(async (deps) => {
  await runSequenceTick(deps);
});

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await registerActivities(app, deps);
  await registerCalls(app, deps);
  await registerInbox(app, deps);
  await registerSequences(app, deps);
}
