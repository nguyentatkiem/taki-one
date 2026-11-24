/** Route của nhóm G1 (xem docs/DEV_GUIDE.md mục "Phân nhóm"). Nhóm có thể tách thêm file g1-*.ts và import ở đây. */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";

export async function register(_app: FastifyInstance, _deps: ServerDeps) {}
