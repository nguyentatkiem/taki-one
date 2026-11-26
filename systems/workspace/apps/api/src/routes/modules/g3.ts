/**
 * Route nhóm G3: công việc (M17, M19, M36), dự án + Kanban (M18), trung tâm phê duyệt (M28).
 * Thẻ "task" và "approval" trong chat đăng ký resolver khi import module; nhắc việc quá hạn đăng ký tick định kỳ.
 */
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../../server";
import * as tasks from "./g3-tasks";
import * as projects from "./g3-projects";
import * as approvals from "./g3-approvals";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  await tasks.register(app, deps);
  await projects.register(app, deps);
  await approvals.register(app, deps);
}
