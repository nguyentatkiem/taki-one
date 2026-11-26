/**
 * Route nhóm G1 · Đối tác, hồ sơ đăng ký, thẩm định, membership, thoả thuận (M02-M06, M34). Xem docs/notes/g1.md.
 * Tách file: g1-partners (M02, M05, mời), g1-applications (M03, M04), g1-memberships (vòng đời), g1-agreements (M06), g1-portal (M34, chấp thuận).
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as partners from "./g1-partners";
import * as applications from "./g1-applications";
import * as memberships from "./g1-memberships";
import * as agreements from "./g1-agreements";
import * as portal from "./g1-portal";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  for (const m of [partners, applications, memberships, agreements, portal]) await m.register(app, deps);
}
