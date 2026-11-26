/**
 * G1 Chat: hẹn giờ gửi (đặc tả mục 5, AC15). Tin hẹn giờ lưu múi giờ; sửa/huỷ trước giờ gửi.
 * Đến giờ (registerSchedulerTick) kiểm tra lại: người gửi còn hoạt động, còn là thành viên, nhóm chưa lưu trữ, còn quyền @all nếu có.
 * Không đạt → status 'stopped' + stop_reason (không gửi thay người đã nghỉ/bị khoá).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { newId, parseMentions } from "@taki/domain";
import { registerSchedulerTick, writeAudit, type RuntimeDeps } from "@taki/runtime";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { requireConversationPost, requireConversationRead } from "../../lib/access";
import { assertVersion } from "../../lib/common";
import { appendMessage } from "../../lib/messages";
import type { Ctx } from "../../context";
import { capabilities, flushSystemEvents, systemCtx } from "./g1-common";

function validTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function view(r: any) {
  return { id: r.id, conversation_id: r.conversation_id, body: r.body, send_at: iso(r.send_at), timezone: r.timezone, repeat_rule: r.repeat_rule, status: r.status, stop_reason: r.stop_reason, sent_message_id: r.sent_message_id, created_at: iso(r.created_at), updated_at: iso(r.updated_at), version: r.version };
}

async function loadOwn(ctx: Ctx, conversationId: string, sid: string) {
  const r = (await ctx.q<any>("SELECT * FROM scheduled_messages WHERE id = $1 AND conversation_id = $2", [sid, conversationId]))[0];
  if (!r || r.sender_member_id !== ctx.member.id) throw new DomainError("NOT_FOUND");
  return r;
}

const zWhen = z.string().datetime({ offset: true });

export async function registerScheduledRoutes(app: FastifyInstance) {
  app.get("/api/v1/conversations/:id/scheduled", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    await requireConversationRead(ctx, id);
    const rows = await ctx.q<any>("SELECT * FROM scheduled_messages WHERE conversation_id = $1 AND sender_member_id = $2 ORDER BY (status = 'scheduled') DESC, send_at DESC LIMIT 30", [id, ctx.member.id]);
    return sendOk(reply, rows.map(view), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/conversations/:id/scheduled", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/scheduled", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ body: z.string().trim().min(1, "Nhập nội dung").max(8000), send_at: zWhen, timezone: z.string().max(60).default("Asia/Ho_Chi_Minh"), repeat_rule: z.enum(["none", "daily", "weekly"]).default("none") }).parse(req.body ?? {});
      const a = await requireConversationPost(ctx, id);
      if (!validTz(body.timezone)) throw new DomainError("VALIDATION_FAILED", "Múi giờ không hợp lệ", { fieldErrors: { timezone: "Không hợp lệ" } });
      const at = Date.parse(body.send_at);
      if (at < ctx.now().getTime() + 60_000) throw new DomainError("VALIDATION_FAILED", "Thời điểm gửi phải sau hiện tại ít nhất 1 phút", { fieldErrors: { send_at: "Chọn thời điểm trong tương lai" } });
      if (at > ctx.now().getTime() + 366 * 86_400_000) throw new DomainError("VALIDATION_FAILED", "Chỉ hẹn giờ trong vòng 12 tháng", { fieldErrors: { send_at: "Quá xa" } });
      if (parseMentions(body.body).all && !capabilities(ctx, a).announce_all) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền nhắc toàn nhóm (@all)");
      const sid = newId("sch");
      const now = ctx.nowIso();
      await ctx.tx((q) => q.query("INSERT INTO scheduled_messages (id, tenant_id, conversation_id, sender_member_id, body, send_at, timezone, repeat_rule, status, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'scheduled',$9,$9,1)", [sid, ctx.tenant.id, id, ctx.member.id, body.body, new Date(at).toISOString(), body.timezone, body.repeat_rule, now]));
      const r = (await ctx.q<any>("SELECT * FROM scheduled_messages WHERE id = $1", [sid]))[0];
      return { status: 201, body: { data: view(r), meta: ctx.meta() } };
    })
  );

  app.patch("/api/v1/conversations/:id/scheduled/:sid", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /conversations/:id/scheduled/:sid", async () => {
      const ctx = req.ctx;
      const { id, sid } = req.params as { id: string; sid: string };
      const body = z.strictObject({ body: z.string().trim().min(1).max(8000).optional(), send_at: zWhen.optional(), timezone: z.string().max(60).optional(), repeat_rule: z.enum(["none", "daily", "weekly"]).optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const a = await requireConversationPost(ctx, id);
      const cur = await loadOwn(ctx, id, sid);
      if (cur.status !== "scheduled" || new Date(cur.send_at).getTime() <= ctx.now().getTime()) throw new DomainError("CONFLICT", "Tin đã gửi, đã huỷ hoặc đã dừng: không sửa được");
      assertVersion(cur.version, body.expected_version, "Tin hẹn giờ");
      if (body.timezone && !validTz(body.timezone)) throw new DomainError("VALIDATION_FAILED", "Múi giờ không hợp lệ", { fieldErrors: { timezone: "Không hợp lệ" } });
      const at = body.send_at ? Date.parse(body.send_at) : new Date(cur.send_at).getTime();
      if (body.send_at && at < ctx.now().getTime() + 60_000) throw new DomainError("VALIDATION_FAILED", "Thời điểm gửi phải sau hiện tại ít nhất 1 phút", { fieldErrors: { send_at: "Chọn thời điểm trong tương lai" } });
      if (body.body && parseMentions(body.body).all && !capabilities(ctx, a).announce_all) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền nhắc toàn nhóm (@all)");
      const r = await ctx.tx((q) =>
        q.query<any>("UPDATE scheduled_messages SET body = $2, send_at = $3, timezone = $4, repeat_rule = $5, updated_at = $6, version = version + 1 WHERE id = $1 AND version = $7 AND status = 'scheduled' RETURNING *", [sid, body.body ?? cur.body, new Date(at).toISOString(), body.timezone ?? cur.timezone, body.repeat_rule ?? cur.repeat_rule, ctx.nowIso(), body.expected_version])
      );
      if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Tin hẹn giờ vừa thay đổi", { currentVersion: cur.version });
      return { status: 200, body: { data: view(r.rows[0]), meta: ctx.meta() } };
    })
  );

  app.delete("/api/v1/conversations/:id/scheduled/:sid", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /conversations/:id/scheduled/:sid", async () => {
      const ctx = req.ctx;
      const { id, sid } = req.params as { id: string; sid: string };
      await requireConversationRead(ctx, id);
      const cur = await loadOwn(ctx, id, sid);
      if (cur.status === "cancelled") return { status: 200, body: { data: view(cur), meta: ctx.meta() } };
      if (cur.status !== "scheduled") throw new DomainError("CONFLICT", "Tin đã gửi hoặc đã dừng: không huỷ được");
      const r = await ctx.tx((q) => q.query<any>("UPDATE scheduled_messages SET status = 'cancelled', updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'scheduled' RETURNING *", [sid, ctx.nowIso()]));
      if (!r.rows[0]) throw new DomainError("CONFLICT", "Tin vừa được gửi");
      return { status: 200, body: { data: view(r.rows[0]), meta: ctx.meta() } };
    })
  );
}

/** Gửi tin hẹn giờ đến hạn (mỗi ~30 giây trong demo; test gọi tickScheduler trực tiếp). */
export async function sendDueScheduled(deps: RuntimeDeps): Promise<{ sent: number; stopped: number }> {
  let sent = 0;
  let stopped = 0;
  const tenants = (await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active'")).rows;
  const now = deps.clock.nowIso();
  for (const t of tenants) {
    const due = await deps.db.tq<any>(t.id, "SELECT * FROM scheduled_messages WHERE status = 'scheduled' AND send_at <= $1 ORDER BY send_at LIMIT 50", [now]);
    for (const s of due) {
      const member = (await deps.db.tq<{ status: string; display_name: string }>(t.id, "SELECT status, display_name FROM members WHERE id = $1", [s.sender_member_id]))[0];
      const ms = (await deps.db.tq<{ status: string; roles: string[]; valid_to: string | null }>(t.id, "SELECT status, roles, valid_to::text AS valid_to FROM memberships WHERE tenant_id = $1 AND member_id = $2", [t.id, s.sender_member_id]))[0];
      const cm = (await deps.db.tq<{ role: string }>(t.id, "SELECT role FROM conversation_members WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL", [s.conversation_id, s.sender_member_id]))[0];
      const conv = (await deps.db.tq<{ status: string; kind: string; policy: Record<string, string[]> }>(t.id, "SELECT status, kind, policy FROM conversations WHERE id = $1", [s.conversation_id]))[0];
      let reason: string | null = null;
      if (!member || member.status !== "active" || !ms || ms.status !== "active" || (ms.valid_to && ms.valid_to.slice(0, 10) <= now.slice(0, 10))) reason = "Người gửi đã nghỉ việc hoặc bị khoá: tin hẹn giờ dừng, không gửi";
      else if (!cm) reason = "Người gửi không còn là thành viên hội thoại: tin hẹn giờ dừng";
      else if (!conv || conv.status !== "active") reason = "Hội thoại đã lưu trữ: tin hẹn giờ dừng";
      else if (parseMentions(s.body).all) {
        const allowed = conv.kind !== "dm" && (conv.policy?.announce_all ?? ["owner", "admin"]).includes(cm.role) && permissionsForRoles(ms.roles).has("chat.mention_all");
        if (!allowed) reason = "Người gửi không còn quyền nhắc toàn nhóm: tin hẹn giờ dừng";
      }
      if (reason) {
        const r = await deps.db.tenantTx(t.id, async (q) => {
          const u = await q.query("UPDATE scheduled_messages SET status = 'stopped', stop_reason = $2, updated_at = $3, version = version + 1 WHERE id = $1 AND status = 'scheduled' RETURNING id", [s.id, reason, now]);
          if (u.rows[0]) await writeAudit(q, { tenant_id: t.id, actor_id: "system", actor_type: "system", action: "chat.scheduled_stopped", object_type: "conversation", object_id: s.conversation_id, summary: `Dừng tin hẹn giờ của ${member?.display_name ?? "người gửi"}: ${reason}`, trace_id: `trc_sched_${s.id}`, at: now });
          return u.rows.length;
        });
        stopped += r;
        continue;
      }
      const sctx = systemCtx(deps, t.id, s.sender_member_id);
      const ok = await deps.db.tenantTx(t.id, async (q) => {
        const lock = await q.query("UPDATE scheduled_messages SET updated_at = $2 WHERE id = $1 AND status = 'scheduled' RETURNING id", [s.id, now]);
        if (!lock.rows[0]) return false;
        const occurrence = new Date(s.send_at).toISOString();
        const m = await appendMessage(sctx, q, { conversation_id: s.conversation_id, sender_member_id: s.sender_member_id, body: s.body, client_msg_id: `sched:${s.id}:${occurrence}`, scheduled_message_id: s.id, at: now });
        if (s.repeat_rule === "none") await q.query("UPDATE scheduled_messages SET status = 'sent', sent_message_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [s.id, m.id, now]);
        else {
          const step = s.repeat_rule === "daily" ? 86_400_000 : 7 * 86_400_000;
          let next = new Date(s.send_at).getTime() + step;
          while (next <= Date.parse(now)) next += step;
          await q.query("UPDATE scheduled_messages SET send_at = $2, sent_message_id = $3, updated_at = $4, version = version + 1 WHERE id = $1", [s.id, new Date(next).toISOString(), m.id, now]);
        }
        return true;
      });
      if (ok) sent++;
      await flushSystemEvents(deps.db, t.id, sctx);
    }
  }
  return { sent, stopped };
}

registerSchedulerTick(async (deps) => {
  await sendDueScheduled(deps);
});
