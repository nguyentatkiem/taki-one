/**
 * Route lõi dùng chung: trạng thái job, luồng sự kiện thời gian thực (SSE), tra cứu thành viên rút gọn, bộ chọn người,
 * danh mục tham chiếu, trạng thái liên hệ, đếm chưa đọc cho thanh điều hướng.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { fold } from "@taki/domain";
import { sendOk, iso } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { membersLite } from "../lib/common";
import { readableProjectIds } from "../lib/access";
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

  /**
   * Luồng sự kiện (SSE). Client mở một kết nối cho mỗi tab; mất kết nối thì tự nối lại và đồng bộ lại theo cursor
   * (tải tin sau seq cuối đã có). Sự kiện không chứa nội dung tin nhắn, chỉ id để client tải lại theo quyền.
   */
  app.get("/api/v1/stream", async (req, reply) => {
    const ctx = req.ctx;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write(`retry: 3000\n`);
    res.write(`event: ready\ndata: ${JSON.stringify({ member_id: ctx.member.id, at: ctx.nowIso() })}\n\n`);
    const wasOnline = realtime.isOnline(ctx.tenant.id, ctx.member.id);
    const unsub = realtime.subscribe(ctx.tenant.id, ctx.member.id, (e) => {
      res.write(`event: ${e.type}\ndata: ${JSON.stringify({ ...e.data, at: e.at })}\n\n`);
    });
    if (!wasOnline) realtime.publish(ctx.tenant.id, realtime.onlineMembers(ctx.tenant.id), { type: "presence.changed", data: { member_id: ctx.member.id, online: true }, at: ctx.nowIso() });
    const ping = setInterval(() => res.write(`: ping ${Date.now()}\n\n`), 20_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      unsub();
      if (!realtime.isOnline(ctx.tenant.id, ctx.member.id)) realtime.publish(ctx.tenant.id, realtime.onlineMembers(ctx.tenant.id), { type: "presence.changed", data: { member_id: ctx.member.id, online: false }, at: deps.clock.nowIso() });
    });
  });

  /** Thông tin rút gọn của danh sách thành viên (tên, chức danh, phòng, trạng thái liên hệ). Khách chỉ tra được người cùng hội thoại. */
  app.get("/api/v1/members/lookup", async (req, reply) => {
    const ctx = req.ctx;
    const { ids } = z.object({ ids: z.string().max(4000) }).parse(req.query ?? {});
    let list = ids.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200);
    if (ctx.isGuest) {
      const allowed = new Set((await ctx.q<{ member_id: string }>("SELECT DISTINCT cm2.member_id FROM conversation_members cm JOIN conversation_members cm2 ON cm2.conversation_id = cm.conversation_id WHERE cm.member_id = $1 AND cm.left_at IS NULL", [ctx.member.id])).map((r) => r.member_id));
      list = list.filter((id) => allowed.has(id) || id === ctx.member.id);
    }
    const map = await membersLite(ctx, list);
    return sendOk(reply, [...map.values()], ctx.meta());
  });

  /**
   * Bộ chọn người cho ô nhắc tên, giao việc, mời họp. scope=conversation:<id> giới hạn trong thành viên hội thoại.
   * Khách không tìm được danh bạ toàn công ty.
   */
  app.get("/api/v1/members/picker", async (req, reply) => {
    const ctx = req.ctx;
    const { q, scope, include_guests } = z.object({ q: z.string().max(100).optional(), scope: z.string().max(120).optional(), include_guests: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = "m.status = 'active'";
    if (scope?.startsWith("conversation:")) {
      params.push(scope.slice("conversation:".length));
      where += ` AND m.id IN (SELECT member_id FROM conversation_members WHERE conversation_id = $${params.length} AND left_at IS NULL)`;
      params.push(ctx.member.id);
      where += ` AND EXISTS (SELECT 1 FROM conversation_members x WHERE x.conversation_id = $${params.length - 1} AND x.member_id = $${params.length} AND x.left_at IS NULL)`;
    } else if (ctx.isGuest) {
      params.push(ctx.member.id);
      where += ` AND m.id IN (SELECT cm2.member_id FROM conversation_members cm JOIN conversation_members cm2 ON cm2.conversation_id = cm.conversation_id WHERE cm.member_id = $${params.length} AND cm.left_at IS NULL)`;
    } else if (include_guests !== "1") where += " AND m.kind = 'employee'";
    if (q && q.trim()) {
      params.push(`%${fold(q)}%`);
      where += ` AND m.search_text LIKE $${params.length}`;
    }
    const rows = await ctx.q<{ id: string }>(`SELECT m.id FROM members m WHERE ${where} ORDER BY m.display_name LIMIT 30`, params);
    const map = await membersLite(ctx, rows.map((r) => r.id));
    return sendOk(reply, rows.map((r) => map.get(r.id)).filter(Boolean), ctx.meta());
  });

  /** Danh mục tham chiếu cho bộ lọc và form. */
  app.get("/api/v1/reference", async (req, reply) => {
    const ctx = req.ctx;
    const departments = ctx.isGuest ? [] : await ctx.q("SELECT id, code, name, color, head_member_id FROM departments ORDER BY code");
    const projIds = (await readableProjectIds(ctx)).map((p) => p.id);
    const projects = projIds.length ? await ctx.q("SELECT id, code, name, color, status, task_prefix FROM projects WHERE id = ANY($1) ORDER BY name", [projIds]) : [];
    const communities = ctx.isGuest ? [] : await ctx.q("SELECT c.id, c.name, c.join_policy, EXISTS (SELECT 1 FROM community_members cm WHERE cm.community_id = c.id AND cm.member_id = $1 AND cm.status = 'active') AS joined FROM communities c WHERE c.archived_at IS NULL ORDER BY c.name", [ctx.member.id]);
    return sendOk(reply, { departments, projects, communities, culture_values: ctx.setting("culture_values", []), today: ctx.today(), timezone: ctx.member.timezone, settings: { edit_window_minutes: ctx.setting("edit_window_minutes", 15), max_file_mb: ctx.setting("max_file_mb", 250) } }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Trạng thái liên hệ (chỉ thể hiện khả năng liên hệ, không dùng đo hiệu suất). */
  app.post("/api/v1/presence", async (req, reply) =>
    withIdempotency(req, reply, "POST /presence", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ presence: z.enum(["online", "away", "busy", "in_meeting", "offline", "focus"]), note: z.string().trim().max(120).nullable().optional() }).parse(req.body ?? {});
      await ctx.tx((q) => q.query("UPDATE members SET presence = $2, presence_note = $3, presence_updated_at = $4 WHERE id = $1", [ctx.member.id, body.presence, body.note ?? null, ctx.nowIso()]));
      ctx.emit({ to: realtime.onlineMembers(ctx.tenant.id), type: "presence.changed", data: { member_id: ctx.member.id, presence: body.presence } });
      return { status: 200, body: { data: { presence: body.presence, note: body.note ?? null }, meta: ctx.meta() } };
    })
  );

  /** Số chưa đọc cho thanh điều hướng: tin nhắn (theo hội thoại), thông báo theo loại. */
  app.get("/api/v1/badges", async (req, reply) => {
    const ctx = req.ctx;
    const chat = await ctx.q<{ conversations: number; messages: number }>(
      `SELECT count(*) FILTER (WHERE c.last_seq > GREATEST(cm.last_read_seq, cm.history_from_seq - 1) OR cm.marked_unread)::int AS conversations,
              COALESCE(sum(GREATEST(c.last_seq - GREATEST(cm.last_read_seq, cm.history_from_seq - 1), 0)), 0)::int AS messages
       FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
       WHERE cm.member_id = $1 AND cm.left_at IS NULL AND c.status = 'active' AND c.kind <> 'meeting'`,
      [ctx.member.id]
    );
    const ntf = await ctx.q<{ category: string; n: number }>("SELECT category, count(*)::int AS n FROM notifications WHERE member_id = $1 AND read_at IS NULL AND (snoozed_until IS NULL OR snoozed_until <= $2) GROUP BY category", [ctx.member.id, ctx.nowIso()]);
    const byCat = Object.fromEntries(ntf.map((r) => [r.category, r.n]));
    const tasksDue = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM tasks WHERE assignee_member_id = $1 AND status IN ('assigned','accepted','in_progress','blocked') AND due_at < $2", [ctx.member.id, ctx.nowIso()]);
    const approvals = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM approval_requests WHERE state = 'pending' AND $1 = ANY(approver_member_ids)", [ctx.member.id]);
    return sendOk(reply, { chat_conversations: chat[0]?.conversations ?? 0, chat_messages: chat[0]?.messages ?? 0, notifications: Object.values(byCat).reduce((a, b) => a + Number(b), 0), notifications_by_category: byCat, tasks_overdue: tasksDue[0]?.n ?? 0, approvals_pending: approvals[0]?.n ?? 0 }, ctx.meta({ as_of: ctx.nowIso() }));
  });
}
