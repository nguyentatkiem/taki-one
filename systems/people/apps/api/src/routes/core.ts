/**
 * Route lõi dùng chung: trạng thái job, tìm kiếm toàn cục theo phạm vi, danh mục tham chiếu cho bộ lọc,
 * danh bạ rút gọn (không trường nhạy cảm), thông báo (không chứa số tiền).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { sendOk, iso } from "../http";
import { employeeDirectory } from "../lib/scope";
import { withIdempotency } from "../lib/idempotency";
import type { ServerDeps } from "../server";

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  /** Trạng thái job (202): chỉ job của tenant hiện tại; người tạo hoặc người có quyền vận hành xem được. */
  app.get("/api/v1/jobs/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = await ctx.db.system.query<{ id: string; tenant_id: string; queue: string; kind: string; state: string; attempts: number; last_error: string | null; result: unknown; created_by: string | null; created_at: Date; updated_at: Date }>("SELECT id, tenant_id, queue, kind, state, attempts, last_error, result, created_by, created_at, updated_at FROM jobs WHERE id = $1", [id]);
    const j = r.rows[0];
    if (!j || j.tenant_id !== ctx.tenant.id) throw new DomainError("NOT_FOUND");
    if (j.created_by && j.created_by !== ctx.user.id && !ctx.has("settings.read") && !ctx.has("payroll.read") && !ctx.has("audit.read")) throw new DomainError("NOT_FOUND");
    return sendOk(reply, { id: j.id, queue: j.queue, kind: j.kind, state: j.state, attempts: j.attempts, error: j.last_error, result: j.result, created_at: iso(j.created_at), updated_at: iso(j.updated_at), done: ["done", "failed", "dead", "cancelled", "invalid_scope", "blocked"].includes(j.state) }, ctx.meta({ as_of: iso(j.updated_at) }));
  });

  /** Tìm kiếm toàn cục (thanh tìm kiếm trên header): nhân sự trong phạm vi + điều hướng màn hình. Không trả lương/định danh (T006). */
  app.get("/api/v1/search", async (req, reply) => {
    const ctx = req.ctx;
    const { q } = z.object({ q: z.string().trim().max(100).default("") }).parse(req.query ?? {});
    if (!ctx.entity || !ctx.has("employee.read")) return sendOk(reply, { employees: [], screens: [] }, ctx.meta());
    const term = q.toLowerCase();
    const dir = term.length >= 2 ? (await employeeDirectory(ctx)).filter((e) => e.employee_code.toLowerCase().includes(term) || e.full_name.toLowerCase().includes(term)).slice(0, 8) : [];
    return sendOk(reply, { employees: dir.map((e) => ({ employment_id: e.employment_id, employee_code: e.employee_code, full_name: e.full_name, unit_name: e.unit_name, position_title: e.position_title })), screens: [] }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Danh mục tham chiếu cho bộ lọc và form (đơn vị, vị trí, ca, loại nghỉ, nhóm lương). */
  app.get("/api/v1/reference", async (req, reply) => {
    const ctx = req.ctx;
    const e = ctx.requireEntity();
    const today = ctx.today();
    const units = await ctx.q<{ id: string; code: string; kind: string; name: string; parent_id: string | null; cost_center: string | null }>(
      `SELECT u.id, u.code, u.kind, r.name, r.parent_id, r.cost_center FROM org_units u JOIN org_unit_revisions r ON r.unit_id = u.id AND r.valid_from <= $2 AND (r.valid_to IS NULL OR r.valid_to > $2)
        WHERE u.legal_entity_id = $1 AND u.status = 'active' ORDER BY u.code`, [e.id, today]);
    const visibleUnits = ctx.scope.mode === "units" ? units.filter((u) => ctx.scope.unit_ids?.includes(u.id)) : ctx.scope.mode === "self" ? [] : units;
    const positions = ctx.scope.mode === "self" ? [] : await ctx.q("SELECT id, code, title, unit_id, job_family, grade FROM positions WHERE legal_entity_id = $1 AND status <> 'closed' ORDER BY code", [e.id]);
    const shifts = await ctx.q("SELECT id, code, name, color, expected_minutes, cross_midnight FROM shift_templates WHERE legal_entity_id = $1 AND status = 'active' ORDER BY code", [e.id]);
    const leaveTypes = await ctx.q("SELECT id, code, name, paid, privacy_level FROM leave_types WHERE legal_entity_id = $1 AND status = 'active' ORDER BY code", [e.id]);
    const payGroups = ctx.has("payroll.read") ? await ctx.q("SELECT id, code, name FROM pay_groups WHERE legal_entity_id = $1 ORDER BY code", [e.id]) : [];
    const locations = await ctx.q("SELECT id, code, name, timezone FROM locations WHERE legal_entity_id = $1 ORDER BY code", [e.id]);
    return sendOk(reply, { units: visibleUnits, positions, shifts, leave_types: leaveTypes, pay_groups: payGroups, locations, today }, ctx.meta({ as_of: today }));
  });

  /** Danh bạ rút gọn cho bộ chọn người (không trường nhạy cảm), trong phạm vi. */
  app.get("/api/v1/directory", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny("employee.read", "self.portal");
    const { q, unit_id } = z.object({ q: z.string().trim().max(100).optional(), unit_id: z.string().max(80).optional() }).parse(req.query ?? {});
    let rows = await employeeDirectory(ctx);
    if (unit_id) rows = rows.filter((r) => r.unit_id === unit_id);
    if (q) rows = rows.filter((r) => r.employee_code.toLowerCase().includes(q.toLowerCase()) || r.full_name.toLowerCase().includes(q.toLowerCase()));
    return sendOk(reply, rows.slice(0, 300), ctx.meta({ as_of: ctx.today() }));
  });

  app.get("/api/v1/notifications", async (req, reply) => {
    const ctx = req.ctx;
    const rows = await ctx.q("SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30", [ctx.user.id]);
    return sendOk(reply, rows.map((r) => ({ ...r, read_at: iso(r.read_at), created_at: iso(r.created_at) })), ctx.meta());
  });

  app.post("/api/v1/notifications/:id/read", async (req, reply) =>
    withIdempotency(req, reply, "POST /notifications/:id/read", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const r = await ctx.q("UPDATE notifications SET read_at = COALESCE(read_at, $3) WHERE id = $1 AND user_id = $2 RETURNING id", [id, ctx.user.id, ctx.nowIso()]);
      if (!r.length) throw new DomainError("NOT_FOUND");
      return { status: 200, body: { data: { id, read: true }, meta: ctx.meta() } };
    })
  );
}
