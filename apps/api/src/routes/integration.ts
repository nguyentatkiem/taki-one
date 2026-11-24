/**
 * Ghép nối giữa các nhóm qua outbox (consumer idempotent theo inbox_receipts). Các nhóm đăng ký consumer của mình
 * trong file route nhóm; file này giữ consumer xuyên nhóm khi ghép nối (đọc docs/DEV_GUIDE.md mục Sự kiện).
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";

export async function register(_app: FastifyInstance, _deps: ServerDeps) {}
