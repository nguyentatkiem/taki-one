/**
 * Route nhóm G1 · Kho và nhập nguồn (xem docs/DEV_GUIDE.md mục Phân nhóm, docs/notes/g1.md).
 * M03 thư viện, M04 không gian/bộ sưu tập (g1-library) · M05-M08 nạp, theo dõi, OCR, trùng (g1-imports)
 * · Drive mô phỏng + M38 góp tri thức (g1-sources). Job "import:import.process" đăng ký trong lib/g1-pipeline.
 * Chỉ nhóm G1 sửa file này và các file routes/modules/g1-*.ts.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as library from "./g1-library";
import * as imports from "./g1-imports";
import * as sources from "./g1-sources";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await library.register(app, deps);
  await imports.register(app, deps);
  await sources.register(app, deps);
}
