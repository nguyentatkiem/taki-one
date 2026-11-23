/**
 * Route lõi dùng chung: trạng thái job, luồng sự kiện (SSE), tra cứu/bộ chọn thành viên, danh mục tham chiếu, thông báo,
 * bộ lọc lưu, đếm cho thanh điều hướng. Mọi số đếm tính SAU khi lọc quyền (không rò rỉ số lượng bản ghi cấm).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { fold, newId } from "@taki/domain";
import { sendOk, iso } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { membersLite } from "../lib/common";
import { activityVisibilitySql, leadVisibilitySql, threadVisibilitySql } from "../lib/access";
import { realtime } from "../realtime";
import type { ServerDeps } from "../server";

export async function register(app: FastifyInstance, deps: ServerDeps) {
  app.get("/api/v1/jobs/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const r = await ctx.db.system.query<{ id: string; tenant_id: string; queue: string; kind: string; state: string; attempts: number; last_error: string | null; result: unknown; created_by: string | null; created_at: Date; updated_at: Date }>("SELECT id, tenant_id, queue, kind, state, attempts, last_error, result, created_by, created_at, updated_at FROM jobs WHERE id = $1", [id]);
    const j = r.rows[0];
    if (!j || j.tenant_id !== ctx.tenant.id) throw new DomainError("NOT_FOUND");
    if (j.created_by && j.created_by !== ctx.member.id && !ctx.has("audit.read")) throw new DomainError("NOT_FOUND");
    return sendOk(reply, { id: j.id, queue: j.queue, kind: j.kind, state: j.state, attempts: j.attempts, error: j.last_error, result: j.result, created_at: iso(j.created_at), updated_at: iso(j.updated_at), done: ["done", "failed", "dead", "cancelled", "invalid_scope", "blocked"].includes(j.state) }, ctx.meta({ as_of: iso(j.updated_at) }));
  });

  /** Luồng sự kiện (SSE). Sự kiện chỉ mang id; client tải lại bản ghi qua API (quyền kiểm tra lại). */
  app.get("/api/v1/stream", async (req, reply) => {
    const ctx = req.ctx;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write(`retry: 3000\n`);
    res.write(`event: ready\ndata: ${JSON.stringify({ member_id: ctx.member.id, at: ctx.nowIso() })}\n\n`);
    const unsub = realtime.subscribe(ctx.tenant.id, ctx.member.id, (e) => {
      res.write(`event: ${e.type}\ndata: ${JSON.stringify({ ...e.data, at: e.at })}\n\n`);
    });
    const ping = setInterval(() => res.write(`: ping ${Date.now()}\n\n`), 20_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      unsub();
    });
  });

  /** Thông tin rút gọn của danh sách thành viên (tên, chức danh, đội, trạng thái). */
  app.get("/api/v1/members/lookup", async (req, reply) => {
    const ctx = req.ctx;
    const { ids } = z.object({ ids: z.string().max(4000) }).parse(req.query ?? {});
    const map = await membersLite(ctx, ids.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200));
    return sendOk(reply, [...map.values()], ctx.meta());
  });

  /**
   * Bộ chọn người (phân công, người tham gia, người nhận bàn giao). team=<id> lọc theo đội; assignable=1 chỉ người đang nhận lead
   * (không nghỉ việc/khoá; trạng thái nghỉ phép trả kèm để UI cảnh báo, máy chủ vẫn kiểm tra lại khi phân công).
   */
  app.get("/api/v1/members/picker", async (req, reply) => {
    const ctx = req.ctx;
    const { q, team, assignable } = z.object({ q: z.string().max(100).optional(), team: z.string().max(80).optional(), assignable: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = "m.status IN ('active','on_leave') AND m.kind = 'employee'";
    if (team) {
      params.push(team);
      where += ` AND (m.team_id = $${params.length} OR m.id IN (SELECT member_id FROM team_memberships WHERE team_id = $${params.length}))`;
    }
    if (assignable === "1") where += " AND m.accepts_leads";
    if (q && q.trim()) {
      params.push(`%${fold(q)}%`);
      where += ` AND m.search_text LIKE $${params.length}`;
    }
    const rows = await ctx.q<{ id: string; accepts_leads: boolean; lead_capacity: number }>(`SELECT m.id, m.accepts_leads, m.lead_capacity FROM members m WHERE ${where} ORDER BY m.display_name LIMIT 50`, params);
    const ids = rows.map((r) => r.id);
    const map = await membersLite(ctx, ids);
    const leave = new Set((await ctx.q<{ member_id: string }>("SELECT member_id FROM member_leaves WHERE member_id = ANY($1) AND starts_on <= $2 AND ends_on >= $2", [ids, ctx.today()])).map((r) => r.member_id));
    const open = new Map((await ctx.q<{ owner_id: string; n: number }>("SELECT owner_id, count(*)::int AS n FROM leads WHERE owner_id = ANY($1) AND status IN ('assigned','verifying','qualified','nurturing') GROUP BY owner_id", [ids])).map((r) => [r.owner_id, r.n]));
    return sendOk(reply, rows.map((r) => ({ ...map.get(r.id)!, accepts_leads: r.accepts_leads, lead_capacity: r.lead_capacity, open_leads: open.get(r.id) ?? 0, on_leave: leave.has(r.id) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Danh mục tham chiếu cho bộ lọc và biểu mẫu (đội, pipeline + giai đoạn, sản phẩm, lý do mất, chiến dịch). */
  app.get("/api/v1/reference", async (req, reply) => {
    const ctx = req.ctx;
    const teams = await ctx.q("SELECT id, code, name, kind, lead_member_id, timezone FROM teams ORDER BY code");
    const pipelines = await ctx.q("SELECT id, code, name, kind, require_next_action, config_version FROM pipelines WHERE active ORDER BY code");
    const stages = await ctx.q("SELECT id, pipeline_id, key, name, position, probability::text AS probability, entry_criteria, is_won, is_lost FROM pipeline_stages WHERE active ORDER BY pipeline_id, position");
    const products = await ctx.q("SELECT p.id, p.sku, p.name, p.kind, p.segment, p.unit, pp.price::text AS price, pp.price_version, pp.currency, pp.tax_state, pp.tax_rate::text AS tax_rate FROM products p LEFT JOIN product_prices pp ON pp.product_id = p.id AND pp.status = 'active' WHERE p.active ORDER BY p.name");
    const loss_reasons = await ctx.q("SELECT code, label, requires_competitor FROM loss_reasons WHERE active ORDER BY position");
    const campaigns = await ctx.q("SELECT id, code, name, channel FROM campaigns ORDER BY started_on DESC NULLS LAST");
    return sendOk(reply, { teams, pipelines: pipelines.map((p) => ({ ...p, stages: stages.filter((s) => s.pipeline_id === p.id) })), products, loss_reasons, campaigns, today: ctx.today(), timezone: ctx.member.timezone, currency: ctx.setting("default_currency", "VND") }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Thông báo của tôi. */
  app.get("/api/v1/notifications", async (req, reply) => {
    const ctx = req.ctx;
    const { unread } = z.object({ unread: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q(`SELECT id, kind, title, body, link, object_type, object_id, priority, read_at, created_at FROM notifications WHERE member_id = $1 ${unread === "1" ? "AND read_at IS NULL" : ""} ORDER BY created_at DESC LIMIT 100`, [ctx.member.id]);
    return sendOk(reply, rows.map((r) => ({ ...r, created_at: iso(r.created_at), read_at: iso(r.read_at) })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/notifications/read", async (req, reply) =>
    withIdempotency(req, reply, "POST /notifications/read", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ ids: z.array(z.string().max(80)).max(200).optional(), all: z.boolean().optional() }).parse(req.body ?? {});
      await ctx.tx((q) => body.all ? q.query("UPDATE notifications SET read_at = $2 WHERE member_id = $1 AND read_at IS NULL", [ctx.member.id, ctx.nowIso()]) : q.query("UPDATE notifications SET read_at = $3 WHERE member_id = $1 AND id = ANY($2) AND read_at IS NULL", [ctx.member.id, body.ids ?? [], ctx.nowIso()]));
      ctx.emit({ to: [ctx.member.id], type: "badge.changed", data: {} });
      return { status: 200, body: { data: { ok: true }, meta: ctx.meta() } };
    })
  );

  /** Bộ lọc lưu theo cá nhân hoặc dùng chung cho đội (chỉ trưởng đội tạo bộ lọc dùng chung). */
  app.get("/api/v1/saved-filters", async (req, reply) => {
    const ctx = req.ctx;
    const { page } = z.object({ page: z.string().max(60) }).parse(req.query ?? {});
    const rows = await ctx.q("SELECT id, page, name, params, shared_team_id, member_id, created_at, version FROM saved_filters WHERE page = $1 AND (member_id = $2 OR shared_team_id = ANY($3)) ORDER BY name", [page, ctx.member.id, ctx.teamIds]);
    return sendOk(reply, rows.map((r) => ({ ...r, mine: r.member_id === ctx.member.id, created_at: iso(r.created_at) })), ctx.meta());
  });

  app.post("/api/v1/saved-filters", async (req, reply) =>
    withIdempotency(req, reply, "POST /saved-filters", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ page: z.string().min(1).max(60), name: z.string().trim().min(1).max(80), params: z.record(z.string(), z.string().max(200)), share_with_team_id: z.string().max(80).nullable().optional() }).parse(req.body ?? {});
      if (body.share_with_team_id && !ctx.ledTeamIds.includes(body.share_with_team_id) && ctx.scope !== "tenant") throw new DomainError("SCOPE_DENIED", "Chỉ trưởng đội chia sẻ bộ lọc cho đội");
      const id = newId("sf");
      await ctx.tx((q) => q.query("INSERT INTO saved_filters (id, tenant_id, member_id, page, name, params, shared_team_id, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1)", [id, ctx.tenant.id, ctx.member.id, body.page, body.name, JSON.stringify(body.params), body.share_with_team_id ?? null, ctx.nowIso()]));
      return { status: 201, body: { data: { id }, meta: ctx.meta() } };
    })
  );

  app.delete("/api/v1/saved-filters/:id", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /saved-filters/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const n = await ctx.tx(async (q) => (await q.query("DELETE FROM saved_filters WHERE id = $1 AND member_id = $2 RETURNING id", [id, ctx.member.id])).rows.length);
      if (!n) throw new DomainError("NOT_FOUND");
      return { status: 200, body: { data: { ok: true }, meta: ctx.meta() } };
    })
  );

  /** Số đếm cho thanh điều hướng (sau khi lọc quyền). */
  app.get("/api/v1/badges", async (req, reply) => {
    const ctx = req.ctx;
    const now = ctx.nowIso();
    const lp: unknown[] = [ctx.member.id];
    const leadsToAccept = ctx.has("lead.accept") ? (await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM leads l WHERE l.owner_id = $1 AND l.status = 'assigned' AND l.accepted_at IS NULL AND ${leadVisibilitySql(ctx, "l", lp)}`, lp))[0]?.n ?? 0 : 0;
    const qp: unknown[] = [];
    const queue = ctx.has("lead.assign") ? (await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM leads l WHERE l.owner_id IS NULL AND l.status IN ('new','needs_info') AND ${leadVisibilitySql(ctx, "l", qp)}`, qp))[0]?.n ?? 0 : 0;
    const approvals = ctx.has("quote.approve") || ctx.has("price.approve") || ctx.has("sequence.approve") ? (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM approval_requests WHERE status = 'pending' AND $1 = ANY(approver_member_ids) AND requested_by <> $1", [ctx.member.id]))[0]?.n ?? 0 : 0;
    const ap: unknown[] = [ctx.member.id, now];
    const overdue = ctx.has("activity.use") ? (await ctx.q<{ n: number }>(`SELECT count(*)::int AS n FROM activities a WHERE a.owner_id = $1 AND a.status = 'planned' AND COALESCE(a.due_at, a.start_at) < $2 AND ${activityVisibilitySql(ctx, "a", ap)}`, ap))[0]?.n ?? 0 : 0;
    const tp: unknown[] = [];
    const inbox = ctx.has("inbox.read") ? (await ctx.q<{ n: number }>(`SELECT COALESCE(sum(t.unread_count), 0)::int AS n FROM inbox_threads t WHERE t.status <> 'closed' AND ${threadVisibilitySql(ctx, "t", tp)}`, tp))[0]?.n ?? 0 : 0;
    const ntf = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE member_id = $1 AND read_at IS NULL", [ctx.member.id]))[0]?.n ?? 0;
    return sendOk(reply, { leads_to_accept: leadsToAccept, lead_queue: queue, approvals_pending: approvals, activities_overdue: overdue, inbox_unread: inbox, notifications: ntf }, ctx.meta({ as_of: now }));
  });
}
