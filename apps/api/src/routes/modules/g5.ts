/**
 * Route nhóm G5 (xem docs/DEV_GUIDE.md mục Phân nhóm): tìm kiếm có phân quyền, hỏi AI có dẫn nguồn, phản hồi và khoảng trống,
 * gói tri thức cho AI Agent, Agent Runtime retrieve, bộ kiểm thử chất lượng AI (M25–M29, M34, M37).
 * Chỉ nhóm G5 sửa file này và các file routes/modules/g5-*.ts. Import lib/g5-bundles để đăng ký approval handler "bundle" + consumer.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import "../../lib/g5-bundles";
import * as search from "./g5-search";
import * as answers from "./g5-answers";
import * as feedback from "./g5-feedback";
import * as bundles from "./g5-bundles";
import * as evals from "./g5-eval";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [search, answers, feedback, bundles, evals]) await m.register(app, deps);
}
