/** Route nhóm G3 (xem docs/DEV_GUIDE.md mục Phân nhóm). Chỉ nhóm G3 sửa file này và các file routes/modules/g3-*.ts. */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as dna from "./g3-dna";
import * as inheritance from "./g3-inheritance";
import * as conflicts from "./g3-conflicts";

/**
 * G3 · DNA doanh nghiệp: M14 /dna, M15 /dna/questionnaire, M16 /dna/statements/[id], M17 /dna/inheritance
 * + sổ mâu thuẫn nguồn /conflicts (AC20, AC21, AC22 phía DNA). Chi tiết: docs/notes/g3.md.
 */
export async function register(app: FastifyInstance, deps: ServerDeps) {
  await dna.register(app, deps);
  await inheritance.register(app, deps);
  await conflicts.register(app, deps);
}
