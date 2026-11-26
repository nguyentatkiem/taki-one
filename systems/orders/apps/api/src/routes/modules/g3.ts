/**
 * Nhóm G3 · Thu tiền: lịch thu (M16), yêu cầu thu (M17), khoản thu (M19, M38), phân bổ (M20), tài khoản nhận.
 * Handler phê duyệt: schedule_version, receiving_account_version, allocation. Webhook: bank_demo, gateway_demo. Tài liệu: receipt.
 * Ghi chú thiết kế, giới hạn và việc cần ghép: docs/notes/g3.md.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import { registerScheduleHandlers, registerScheduleRoutes } from "./g3-schedule";
import { registerRequestHandlers, registerRequestRoutes } from "./g3-requests";
import { registerReceiptHandlers, registerReceiptRoutes } from "./g3-receipts";
import { registerAllocationHandlers, registerAllocationRoutes } from "./g3-allocations";

let handlersReady = false;
export function registerG3Handlers() {
  if (handlersReady) return;
  handlersReady = true;
  registerScheduleHandlers();
  registerRequestHandlers();
  registerReceiptHandlers();
  registerAllocationHandlers();
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  registerG3Handlers();
  await registerScheduleRoutes(app);
  await registerRequestRoutes(app);
  await registerReceiptRoutes(app);
  await registerAllocationRoutes(app);
}
