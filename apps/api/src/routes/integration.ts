/**
 * Ghép nối giữa các nhóm qua outbox (consumer idempotent theo inbox_receipts, giao hàng ít nhất một lần).
 * Nhóm đăng ký consumer của mình trong file route của nhóm (registerConsumer). File này dành cho phần ghép nối sau cùng.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../server";

export async function register(_app: FastifyInstance, _deps: ServerDeps) {}
