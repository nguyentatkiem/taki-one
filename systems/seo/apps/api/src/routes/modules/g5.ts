/**
 * Route của nhóm màn G5 (xem docs/DEV_GUIDE.md). Chỉ nhóm G5 sửa file này và các file routes/modules/g5-*.ts.
 * S29 /international, S30 /commerce, S31 /local, S32 /authority, S33 /rankings, S34 /ai-visibility.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as ai from "./g5-ai";
import * as authority from "./g5-authority";
import * as commerce from "./g5-commerce";
import * as international from "./g5-international";
import * as local from "./g5-local";
import * as rankings from "./g5-rankings";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  for (const m of [international, commerce, local, authority, rankings, ai]) await m.register(app);
}
