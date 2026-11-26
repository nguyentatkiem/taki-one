/**
 * G1 Chat: tin nhắn (M03/M04/M34), luồng (M05), xác nhận đã nhận/đã đọc, sửa/thu hồi trong cửa sổ, phản ứng, ghim, lưu, chuyển tiếp.
 * - Gửi lại cùng client_msg_id không tạo bản trùng (AC01, AC02); "Đã đọc" chỉ sau xác nhận đọc (receipts).
 * - Tin thu hồi để lại dấu vết, không trả nội dung; bản cũ lưu ở message_edits (chỉ quản trị có quyền riêng mới xem).
 * - Chuyển tiếp giữ nhãn nguồn, KHÔNG cấp quyền tệp gốc: chỉ kèm tệp (và tạo file_refs) khi người chuyển là chủ tệp.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { mentionAllAllowed, newId, parseMentions, plainText, searchText, withinEditWindow } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { requireConversationPost, requireConversationRead, type ConvAccess } from "../../lib/access";
import { lite, membersLite } from "../../lib/common";
import { appendMessage } from "../../lib/messages";
import type { Ctx } from "../../context";
import { buildMessageViews, capabilities, editWindow, excerptOf, inRange, loadReadableMessage, messageViewById, MSG_COLS, seqRangeSql, type MsgRow } from "./g1-common";

export const REACTION_EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🎉", "✅", "🙏", "👏", "🔥", "👀", "💯"];

export const zSendMessage = z.strictObject({
  client_msg_id: z.string().trim().min(6).max(80).regex(/^[\w:.-]+$/, "client_msg_id chỉ gồm chữ, số, : . _ -"),
  body: z.string().max(8000, "Tin nhắn tối đa 8.000 ký tự").default(""),
  reply_to_id: z.string().max(80).nullable().optional(),
  thread_root_id: z.string().max(80).nullable().optional(),
  file_ids: z.array(z.string().max(80)).max(10).default([]),
  kind: z.enum(["text", "voice"]).optional()
});

/** Nhắc toàn nhóm: cần quyền theo vai trò + giới hạn tần suất (đặc tả mục 6). */
async function assertMentionAll(ctx: Ctx, a: ConvAccess) {
  if (!capabilities(ctx, a).announce_all) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền nhắc toàn nhóm (@all) trong hội thoại này");
  const since = new Date(ctx.now().getTime() - 60 * 60_000).toISOString();
  const recent = await ctx.q<{ created_at: Date }>("SELECT created_at FROM messages WHERE conversation_id = $1 AND sender_member_id = $2 AND mention_all AND recalled_at IS NULL AND created_at >= $3", [a.conv.id, ctx.member.id, since]);
  const limit = Number(ctx.setting("mention_all_limit_per_hour", 2));
  if (!mentionAllAllowed(recent.map((r) => new Date(r.created_at).toISOString()), ctx.nowIso(), limit, 60)) throw new DomainError("RATE_LIMITED", `Đã nhắc toàn nhóm ${limit} lần trong 60 phút qua. Vui lòng thử lại sau.`);
}

async function updatePreviewIfLatest(q: any, conversationId: string, messageId: string, preview: string) {
  await q.query(
    "UPDATE conversations SET last_message_preview = $3 WHERE id = $1 AND $2 = (SELECT id FROM messages WHERE conversation_id = $1 AND thread_root_id IS NULL ORDER BY seq DESC LIMIT 1)",
    [conversationId, messageId, preview]
  );
}

function requireCanPost(a: ConvAccess) {
  if (a.conv.status === "archived") throw new DomainError("CONFLICT", "Nhóm đã lưu trữ, chỉ đọc");
  if (!a.canPost) throw new DomainError("NOT_MEMBER", "Tham gia hội thoại để thực hiện thao tác này");
}

export async function registerMessageRoutes(app: FastifyInstance) {
  /** Trang tin nhắn (không gồm câu trả lời trong luồng). before_seq: cũ hơn; after_seq: mới hơn (đồng bộ lại sau mất mạng). */
  app.get("/api/v1/conversations/:id/messages", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qp = z.object({ before_seq: z.coerce.number().int().min(0).optional(), after_seq: z.coerce.number().int().min(0).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query ?? {});
    const a = await requireConversationRead(ctx, id);
    const limit = qp.limit ?? 40;
    const params: unknown[] = [id];
    let where = "m.conversation_id = $1 AND m.thread_root_id IS NULL" + seqRangeSql(a, params, "m");
    let order = "DESC";
    if (qp.before_seq !== undefined) {
      params.push(qp.before_seq);
      where += ` AND m.seq < $${params.length}`;
    } else if (qp.after_seq !== undefined) {
      params.push(qp.after_seq);
      where += ` AND m.seq > $${params.length}`;
      order = "ASC";
    }
    params.push(limit + 1);
    let rows = await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE ${where} ORDER BY m.seq ${order} LIMIT $${params.length}`, params);
    const hasMore = rows.length > limit;
    rows = rows.slice(0, limit);
    if (order === "DESC") rows.reverse();
    const items = await buildMessageViews(ctx, a, rows);
    const lastSeq = (await ctx.q<{ last_seq: number }>("SELECT last_seq::int AS last_seq FROM conversations WHERE id = $1", [id]))[0]?.last_seq ?? 0;
    return sendOk(reply, { items, has_more: hasMore, last_seq: a.maxSeq ?? lastSeq, min_seq: a.minSeq, read_only: !a.canPost }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Gửi tin. Gửi lại cùng client_msg_id trả tin đã có (không tạo bản trùng). */
  app.post("/api/v1/conversations/:id/messages", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/messages", async () => {
      const ctx = req.ctx;
      ctx.require("chat.use");
      const { id } = req.params as { id: string };
      const body = zSendMessage.parse(req.body ?? {});
      const a = await requireConversationPost(ctx, id);
      const dup = (await ctx.q<{ id: string }>("SELECT id FROM messages WHERE conversation_id = $1 AND sender_member_id = $2 AND client_msg_id = $3", [id, ctx.member.id, body.client_msg_id]))[0];
      if (dup) return { status: 200, body: { data: { ...(await messageViewById(ctx, a, dup.id)), deduplicated: true }, meta: ctx.meta() } };
      const fileIds = [...new Set(body.file_ids)];
      if (!body.body.trim() && !fileIds.length) throw new DomainError("VALIDATION_FAILED", "Tin nhắn trống", { fieldErrors: { body: "Nhập nội dung hoặc đính kèm tệp" } });
      const mentions = parseMentions(body.body);
      if (mentions.all) await assertMentionAll(ctx, a);
      if (body.reply_to_id) {
        const r = (await ctx.q<{ seq: number }>("SELECT seq::int AS seq FROM messages WHERE id = $1 AND conversation_id = $2", [body.reply_to_id, id]))[0];
        if (!r || !inRange(a, r.seq)) throw new DomainError("VALIDATION_FAILED", "Tin được trả lời không tồn tại trong hội thoại", { fieldErrors: { reply_to_id: "Không hợp lệ" } });
      }
      if (body.thread_root_id) {
        const r = (await ctx.q<{ seq: number; thread_root_id: string | null; recalled_at: Date | null; kind: string }>("SELECT seq::int AS seq, thread_root_id, recalled_at, kind FROM messages WHERE id = $1 AND conversation_id = $2", [body.thread_root_id, id]))[0];
        if (!r || !inRange(a, r.seq) || r.thread_root_id || r.recalled_at || r.kind === "system") throw new DomainError("VALIDATION_FAILED", "Không mở được luồng trên tin này", { fieldErrors: { thread_root_id: "Không hợp lệ" } });
      }
      if (fileIds.length) {
        const files = await ctx.q<{ id: string; owner_member_id: string; status: string; conversation_id: string | null; context_type: string; context_id: string | null }>("SELECT id, owner_member_id, status, conversation_id, context_type, context_id FROM files WHERE id = ANY($1)", [fileIds]);
        for (const fid of fileIds) {
          const f = files.find((x) => x.id === fid);
          if (!f || f.owner_member_id !== ctx.member.id || !(f.conversation_id === id || (f.context_type === "conversation" && f.context_id === id))) throw new DomainError("VALIDATION_FAILED", "Chỉ gửi được tệp bạn tải lên cho hội thoại này", { fieldErrors: { file_ids: "Tệp không hợp lệ" } });
          if (f.status === "uploading") throw new DomainError("FILE_NOT_READY", "Tệp chưa tải xong");
          if (f.status === "blocked") throw new DomainError("FILE_BLOCKED");
          if (f.status !== "ready" && f.status !== "scanning") throw new DomainError("VALIDATION_FAILED", "Tệp đã thất bại hoặc bị thu hồi", { fieldErrors: { file_ids: "Tệp không hợp lệ" } });
        }
      }
      const kind = body.kind === "voice" && fileIds.length ? "voice" : undefined;
      const msg = await ctx.tx(async (q) => {
        const m = await appendMessage(ctx, q, { conversation_id: id, sender_member_id: ctx.member.id, kind, body: body.body, reply_to_id: body.reply_to_id ?? null, thread_root_id: body.thread_root_id ?? null, file_ids: fileIds, client_msg_id: body.client_msg_id });
        if (!body.thread_root_id) await q.query("UPDATE conversation_members SET draft_body = NULL, draft_updated_at = NULL WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id]);
        if (kind === "voice" && !m.deduplicated) await q.query("UPDATE conversations SET last_message_preview = '[Tin nhắn thoại]' WHERE id = $1 AND last_sender_member_id = $2 AND $3::boolean", [id, ctx.member.id, !body.thread_root_id]);
        return m;
      });
      if (body.thread_root_id) ctx.emit({ to: { conversation: id }, type: "message.updated", data: { conversation_id: id, message_id: body.thread_root_id, thread_reply: msg.id } });
      const view = await messageViewById(ctx, a, msg.id);
      return { status: msg.deduplicated ? 200 : 201, body: { data: { ...view, deduplicated: Boolean(msg.deduplicated) }, meta: ctx.meta() } };
    })
  );

  /** Một tin (liên kết /chat/:id?focus=, thông báo, cập nhật khi có message.updated/card.updated). */
  app.get("/api/v1/messages/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
    const [view] = await buildMessageViews(ctx, access, [msg]);
    return sendOk(reply, view, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Xác nhận đã nhận/đã đọc từ thiết bị người nhận (AC01): chỉ tăng, không lùi. */
  app.post("/api/v1/conversations/:id/receipts", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/receipts", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ delivered_seq: z.number().int().min(0).optional(), read_seq: z.number().int().min(0).optional() }).parse(req.body ?? {});
      const a = await requireConversationRead(ctx, id);
      if (a.via !== "member") return { status: 200, body: { data: { ignored: true }, meta: ctx.meta() } };
      const last = (await ctx.q<{ last_seq: number }>("SELECT last_seq::int AS last_seq FROM conversations WHERE id = $1", [id]))[0].last_seq;
      const read = body.read_seq !== undefined ? Math.min(body.read_seq, last) : null;
      const delivered = Math.min(Math.max(body.delivered_seq ?? 0, read ?? 0), last);
      const before = (await ctx.q<{ r: number; d: number }>("SELECT last_read_seq::int AS r, last_delivered_seq::int AS d FROM conversation_members WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id]))[0];
      const r = await ctx.tx((q) =>
        q.query<{ last_read_seq: number; last_delivered_seq: number }>(
          `UPDATE conversation_members SET last_delivered_seq = GREATEST(last_delivered_seq, $3), last_read_seq = GREATEST(last_read_seq, COALESCE($4, 0)),
             last_read_at = CASE WHEN $4::bigint IS NOT NULL AND $4 > last_read_seq THEN $5::timestamptz ELSE last_read_at END,
             marked_unread = CASE WHEN $4::bigint IS NOT NULL THEN false ELSE marked_unread END
           WHERE conversation_id = $1 AND member_id = $2 RETURNING last_read_seq::int AS last_read_seq, last_delivered_seq::int AS last_delivered_seq`,
          [id, ctx.member.id, delivered, read, ctx.nowIso()]
        )
      );
      const cur = r.rows[0];
      if (cur.last_read_seq !== before.r || cur.last_delivered_seq !== before.d) ctx.emit({ to: { conversation: id }, type: "receipt.updated", data: { conversation_id: id, member_id: ctx.member.id, last_read_seq: cur.last_read_seq, last_delivered_seq: cur.last_delivered_seq } });
      return { status: 200, body: { data: cur, meta: ctx.meta() } };
    })
  );

  /** Đánh dấu chưa đọc (không lùi con trỏ đã đọc mà người gửi đã thấy). */
  app.post("/api/v1/conversations/:id/mark-unread", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/mark-unread", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      z.strictObject({ from_seq: z.number().int().min(0).optional() }).parse(req.body ?? {});
      const a = await requireConversationRead(ctx, id);
      if (a.via !== "member") throw new DomainError("NOT_MEMBER", "Tham gia hội thoại để đánh dấu chưa đọc");
      await ctx.tx((q) => q.query("UPDATE conversation_members SET marked_unread = true WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id]));
      ctx.emit({ to: [ctx.member.id], type: "conversation.updated", data: { conversation_id: id, marked_unread: true } });
      return { status: 200, body: { data: { marked_unread: true }, meta: ctx.meta() } };
    })
  );

  /** Sửa tin trong cửa sổ cấu hình (mặc định 15 phút); lưu bản cũ ở message_edits; tin đã sửa có nhãn. */
  app.patch("/api/v1/messages/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /messages/:id", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ body: z.string().max(8000) }).parse(req.body ?? {});
      const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
      if (msg.sender_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người gửi được sửa tin");
      requireCanPost(access);
      if (msg.recalled_at) throw new DomainError("CONFLICT", "Tin đã được thu hồi");
      if (msg.kind !== "text" && msg.kind !== "file") throw new DomainError("CONFLICT", "Loại tin này không sửa được");
      if (!withinEditWindow(new Date(msg.created_at).toISOString(), ctx.nowIso(), editWindow(ctx).edit)) throw new DomainError("EDIT_WINDOW_EXPIRED", `Chỉ sửa được trong ${editWindow(ctx).edit} phút sau khi gửi`);
      if (!body.body.trim() && !(msg.file_ids ?? []).length) throw new DomainError("VALIDATION_FAILED", "Tin nhắn trống", { fieldErrors: { body: "Nhập nội dung" } });
      if (body.body === msg.body) return { status: 200, body: { data: await messageViewById(ctx, access, msg.id), meta: ctx.meta() } };
      const mentions = parseMentions(body.body);
      if (mentions.all && !msg.mention_all) await assertMentionAll(ctx, access);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO message_edits (id, tenant_id, message_id, action, old_body, actor_member_id, at) VALUES ($1,$2,$3,'edit',$4,$5,$6)", [newId("med"), ctx.tenant.id, msg.id, msg.body, ctx.member.id, now]);
        await q.query("UPDATE messages SET body = $2, mentions = $3, mention_all = $4, search_text = $5, edited_at = $6 WHERE id = $1", [msg.id, body.body, mentions.member_ids, mentions.all, searchText(plainText(body.body, 5000)), now]);
        if (!msg.thread_root_id) await updatePreviewIfLatest(q, msg.conversation_id, msg.id, plainText(body.body, 120) || "[Tệp đính kèm]");
        await ctx.outbox(q, { aggregate_type: "message", aggregate_id: msg.id, type: "message.edited", payload: { conversation_id: msg.conversation_id, seq: msg.seq } });
      });
      ctx.emit({ to: { conversation: msg.conversation_id }, type: "message.updated", data: { conversation_id: msg.conversation_id, message_id: msg.id, thread_root_id: msg.thread_root_id } });
      return { status: 200, body: { data: await messageViewById(ctx, access, msg.id), meta: ctx.meta() } };
    })
  );

  /** Thu hồi trong cửa sổ: để lại dấu vết "Tin nhắn đã được thu hồi"; không bảo đảm xoá bản người khác đã tải hoặc chụp. */
  app.post("/api/v1/messages/:id/recall", async (req, reply) =>
    withIdempotency(req, reply, "POST /messages/:id/recall", async () => {
      const ctx = req.ctx;
      z.strictObject({ reason: z.string().max(300).nullable().optional() }).parse(req.body ?? {});
      const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
      if (msg.sender_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ người gửi được thu hồi tin");
      if (msg.recalled_at) return { status: 200, body: { data: await messageViewById(ctx, access, msg.id), meta: ctx.meta() } };
      requireCanPost(access);
      if (!withinEditWindow(new Date(msg.created_at).toISOString(), ctx.nowIso(), editWindow(ctx).recall)) throw new DomainError("EDIT_WINDOW_EXPIRED", `Chỉ thu hồi được trong ${editWindow(ctx).recall} phút sau khi gửi`);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO message_edits (id, tenant_id, message_id, action, old_body, actor_member_id, at) VALUES ($1,$2,$3,'recall',$4,$5,$6)", [newId("med"), ctx.tenant.id, msg.id, msg.body, ctx.member.id, now]);
        await q.query("UPDATE messages SET recalled_at = $2, recalled_by = $3, body = '', search_text = '', mentions = ARRAY[]::text[], mention_all = false WHERE id = $1", [msg.id, now, ctx.member.id]);
        await q.query("UPDATE pinned_items SET unpinned_at = $2 WHERE message_id = $1 AND unpinned_at IS NULL", [msg.id, now]);
        if (!msg.thread_root_id) await updatePreviewIfLatest(q, msg.conversation_id, msg.id, "Tin nhắn đã được thu hồi");
        await ctx.audit(q, { action: "chat.message_recalled", object_type: "message", object_id: msg.id, summary: `${ctx.member.display_name} thu hồi một tin nhắn` });
        await ctx.outbox(q, { aggregate_type: "message", aggregate_id: msg.id, type: "message.recalled", payload: { conversation_id: msg.conversation_id, seq: msg.seq } });
      });
      ctx.emit({ to: { conversation: msg.conversation_id }, type: "message.updated", data: { conversation_id: msg.conversation_id, message_id: msg.id, thread_root_id: msg.thread_root_id, recalled: true } });
      return { status: 200, body: { data: await messageViewById(ctx, access, msg.id), meta: ctx.meta() } };
    })
  );

  /** Phản ứng (đặt/bỏ theo `on`, mặc định đảo trạng thái). */
  app.post("/api/v1/messages/:id/reactions", async (req, reply) =>
    withIdempotency(req, reply, "POST /messages/:id/reactions", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ emoji: z.string().min(1).max(16), on: z.boolean().optional() }).parse(req.body ?? {});
      if (!REACTION_EMOJI.includes(body.emoji)) throw new DomainError("VALIDATION_FAILED", "Biểu tượng không nằm trong danh sách cho phép", { fieldErrors: { emoji: "Không hỗ trợ" } });
      const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
      requireCanPost(access);
      if (msg.recalled_at) throw new DomainError("CONFLICT", "Tin đã được thu hồi");
      const has = (await ctx.q("SELECT 1 FROM message_reactions WHERE message_id = $1 AND member_id = $2 AND emoji = $3", [msg.id, ctx.member.id, body.emoji])).length > 0;
      const on = body.on ?? !has;
      if (on !== has) {
        await ctx.tx((q) =>
          on
            ? q.query("INSERT INTO message_reactions (tenant_id, message_id, member_id, emoji, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [ctx.tenant.id, msg.id, ctx.member.id, body.emoji, ctx.nowIso()])
            : q.query("DELETE FROM message_reactions WHERE message_id = $1 AND member_id = $2 AND emoji = $3", [msg.id, ctx.member.id, body.emoji])
        );
        ctx.emit({ to: { conversation: msg.conversation_id }, type: "message.updated", data: { conversation_id: msg.conversation_id, message_id: msg.id, thread_root_id: msg.thread_root_id, reaction: true } });
      }
      return { status: 200, body: { data: await messageViewById(ctx, access, msg.id), meta: ctx.meta() } };
    })
  );

  /** Lưu cá nhân. */
  app.post("/api/v1/messages/:id/save", async (req, reply) =>
    withIdempotency(req, reply, "POST /messages/:id/save", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ saved: z.boolean() }).parse(req.body ?? {});
      const { msg } = await loadReadableMessage(ctx, (req.params as any).id);
      await ctx.tx((q) =>
        body.saved
          ? q.query("INSERT INTO saved_items (tenant_id, member_id, object_type, object_id, created_at) VALUES ($1,$2,'message',$3,$4) ON CONFLICT DO NOTHING", [ctx.tenant.id, ctx.member.id, msg.id, ctx.nowIso()])
          : q.query("DELETE FROM saved_items WHERE member_id = $1 AND object_type = 'message' AND object_id = $2", [ctx.member.id, msg.id])
      );
      return { status: 200, body: { data: { id: msg.id, saved: body.saved }, meta: ctx.meta() } };
    })
  );

  /** Tin đã lưu của tôi (chỉ tin còn đọc được). */
  app.get("/api/v1/saved/messages", async (req, reply) => {
    const ctx = req.ctx;
    const ids = (await ctx.q<{ object_id: string }>("SELECT object_id FROM saved_items WHERE member_id = $1 AND object_type = 'message' ORDER BY created_at DESC LIMIT 100", [ctx.member.id])).map((r) => r.object_id);
    const out: unknown[] = [];
    for (const mid of ids) {
      try {
        const { msg, access } = await loadReadableMessage(ctx, mid);
        if (msg.recalled_at) continue;
        out.push({ id: msg.id, conversation_id: msg.conversation_id, conversation_name: access.conv.name, excerpt: excerptOf(msg, 160), created_at: iso(msg.created_at), sender_member_id: msg.sender_member_id });
      } catch {
        // Mất quyền: bỏ qua, không lộ nội dung
      }
    }
    return sendOk(reply, out, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Ghim/bỏ ghim theo quyền nhóm (pin). Nội dung ghim: thông báo, lịch họp, tài liệu, quyết định, tin nhắn. */
  app.post("/api/v1/messages/:id/pin", async (req, reply) =>
    withIdempotency(req, reply, "POST /messages/:id/pin", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ pinned: z.boolean(), kind: z.enum(["message", "decision"]).optional() }).parse(req.body ?? {});
      const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
      requireCanPost(access);
      if (!capabilities(ctx, access).pin) throw new DomainError("SCOPE_DENIED", "Vai trò của bạn không có quyền ghim trong nhóm này");
      if (msg.recalled_at) throw new DomainError("CONFLICT", "Tin đã được thu hồi");
      const now = ctx.nowIso();
      const sender = msg.sender_member_id ? (await membersLite(ctx, [msg.sender_member_id])).get(msg.sender_member_id) : null;
      const cur = (await ctx.q<{ id: string }>("SELECT id FROM pinned_items WHERE message_id = $1 AND unpinned_at IS NULL", [msg.id]))[0];
      if (body.pinned && !cur) {
        const kind = msg.card_type === "meeting" ? "meeting" : msg.card_type === "announcement" ? "announcement" : msg.card_type === "document" ? "document" : body.kind ?? "message";
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO pinned_items (id, tenant_id, conversation_id, kind, message_id, object_type, object_id, title, detail, pinned_by, pinned_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("pin"), ctx.tenant.id, msg.conversation_id, kind, msg.id, msg.card_type, msg.card_object_id, excerptOf(msg, 140) || "Tin nhắn", sender ? `${sender.display_name}` : "Hệ thống", ctx.member.id, now]);
          await ctx.audit(q, { action: "chat.message_pinned", object_type: "conversation", object_id: msg.conversation_id, summary: `${ctx.member.display_name} ghim tin của ${sender?.display_name ?? "hệ thống"}` });
        });
      } else if (!body.pinned && cur) {
        await ctx.tx(async (q) => {
          await q.query("UPDATE pinned_items SET unpinned_at = $2 WHERE id = $1", [cur.id, now]);
          await ctx.audit(q, { action: "chat.message_unpinned", object_type: "conversation", object_id: msg.conversation_id, summary: `${ctx.member.display_name} bỏ ghim một tin` });
        });
      }
      ctx.emit({ to: { conversation: msg.conversation_id }, type: "conversation.updated", data: { conversation_id: msg.conversation_id, pins_changed: true } });
      ctx.emit({ to: { conversation: msg.conversation_id }, type: "message.updated", data: { conversation_id: msg.conversation_id, message_id: msg.id, thread_root_id: msg.thread_root_id } });
      return { status: 200, body: { data: { id: msg.id, pinned: body.pinned }, meta: ctx.meta() } };
    })
  );

  /** Chuyển tiếp: giữ nhãn nguồn; không cấp quyền tệp gốc cho người nhận mới (chỉ kèm tệp mình sở hữu, tạo file_refs). */
  app.post("/api/v1/messages/:id/forward", async (req, reply) =>
    withIdempotency(req, reply, "POST /messages/:id/forward", async () => {
      const ctx = req.ctx;
      const body = z.strictObject({ conversation_ids: z.array(z.string().trim().min(1).max(80)).min(1).max(10), note: z.string().trim().max(1000).nullable().optional() }).parse(req.body ?? {});
      const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
      if (msg.recalled_at || msg.kind === "system") throw new DomainError("CONFLICT", "Không chuyển tiếp được tin này");
      const targets = [...new Set(body.conversation_ids)];
      for (const t of targets) await requireConversationPost(ctx, t);
      const files = msg.file_ids?.length ? await ctx.q<{ id: string; owner_member_id: string; name: string; status: string }>("SELECT id, owner_member_id, name, status FROM files WHERE id = ANY($1)", [msg.file_ids]) : [];
      const own = files.filter((f) => f.owner_member_id === ctx.member.id && f.status !== "revoked");
      const omitted = files.filter((f) => !own.includes(f)).map((f) => f.name);
      const sender = msg.sender_member_id ? (await membersLite(ctx, [msg.sender_member_id])).get(msg.sender_member_id) : null;
      const srcName = access.conv.kind === "dm" ? "Tin nhắn riêng" : access.conv.name ?? "Hội thoại";
      const forwarded = { message_id: msg.id, conversation_id: msg.conversation_id, conversation_name: srcName, sender_name: sender?.display_name ?? "Hệ thống", created_at: iso(msg.created_at), files_omitted: omitted };
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const res: { conversation_id: string; message_id: string }[] = [];
        for (const t of targets) {
          const m = await appendMessage(ctx, q, { conversation_id: t, sender_member_id: ctx.member.id, body: msg.body, file_ids: own.map((f) => f.id), card_type: (msg.card_type as any) ?? null, card_object_id: msg.card_object_id, card_version: msg.card_version, kind: msg.card_type ? "card" : msg.kind === "voice" && own.length ? "voice" : undefined, forwarded_from: forwarded, client_msg_id: `fwd:${msg.id}:${t}` });
          if (!m.deduplicated) for (const f of own) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,'conversation',$4,$5,'reference',$6)", [newId("fref"), ctx.tenant.id, f.id, t, ctx.member.id, now]);
          if (body.note && !m.deduplicated) await appendMessage(ctx, q, { conversation_id: t, sender_member_id: ctx.member.id, body: body.note, client_msg_id: `fwdnote:${msg.id}:${t}` });
          res.push({ conversation_id: t, message_id: m.id });
        }
        await ctx.audit(q, { action: "chat.message_forwarded", object_type: "message", object_id: msg.id, summary: `${ctx.member.display_name} chuyển tiếp tin tới ${targets.length} hội thoại${omitted.length ? ` (không kèm ${omitted.length} tệp của người khác)` : ""}`, after: { targets } });
        return res;
      });
      return { status: 200, body: { data: { forwarded: out, files_omitted: omitted }, meta: ctx.meta() } };
    })
  );

  /** M05: danh sách luồng (tin gốc có câu trả lời hoặc có tiêu đề luồng) trong phạm vi được xem. */
  app.get("/api/v1/conversations/:id/threads", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qp = z.object({ status: z.enum(["open", "resolved", "all"]).optional(), following: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const a = await requireConversationRead(ctx, id);
    const params: unknown[] = [id];
    let where = "m.conversation_id = $1 AND m.thread_root_id IS NULL AND (m.thread_reply_count > 0 OR m.thread_title IS NOT NULL) AND m.recalled_at IS NULL" + seqRangeSql(a, params, "m");
    if (qp.status === "open") where += " AND m.thread_resolved_at IS NULL";
    if (qp.status === "resolved") where += " AND m.thread_resolved_at IS NOT NULL";
    if (qp.following === "1") {
      params.push(ctx.member.id);
      where += ` AND EXISTS (SELECT 1 FROM thread_follows f WHERE f.root_message_id = m.id AND f.member_id = $${params.length})`;
    }
    const roots = await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE ${where} ORDER BY COALESCE(m.thread_last_reply_at, m.created_at) DESC LIMIT 60`, params);
    const ids = roots.map((r) => r.id);
    const rp: unknown[] = [ids];
    const rrange = seqRangeSql(a, rp, "m");
    const replies = ids.length ? await ctx.q<{ thread_root_id: string; sender_member_id: string | null; n: number; last: Date }>(`SELECT m.thread_root_id, m.sender_member_id, count(*)::int AS n, max(m.created_at) AS last FROM messages m WHERE m.thread_root_id = ANY($1) AND m.recalled_at IS NULL ${rrange} GROUP BY m.thread_root_id, m.sender_member_id`, rp) : [];
    const follows = new Set(ids.length ? (await ctx.q<{ root_message_id: string }>("SELECT root_message_id FROM thread_follows WHERE member_id = $1 AND root_message_id = ANY($2)", [ctx.member.id, ids])).map((r) => r.root_message_id) : []);
    const people = await membersLite(ctx, [...roots.map((r) => r.sender_member_id), ...replies.map((r) => r.sender_member_id), ...roots.map((r) => r.thread_resolved_by)]);
    const items = roots.map((r) => {
      const rs = replies.filter((x) => x.thread_root_id === r.id);
      return {
        id: r.id,
        seq: r.seq,
        title: r.thread_title ?? excerptOf(r, 80),
        excerpt: excerptOf(r, 160),
        starter: lite(people, r.sender_member_id),
        created_at: iso(r.created_at),
        reply_count: rs.reduce((s, x) => s + x.n, 0),
        last_reply_at: iso(r.thread_last_reply_at),
        resolved_at: iso(r.thread_resolved_at),
        resolved_by: lite(people, r.thread_resolved_by),
        following: follows.has(r.id),
        participants: [...new Set(rs.map((x) => x.sender_member_id).filter(Boolean) as string[])].map((pid) => lite(people, pid)).filter(Boolean).slice(0, 6),
        file_count: (r.file_ids ?? []).length
      };
    });
    return sendOk(reply, { items, total: items.length }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** M05: một luồng (tin gốc + câu trả lời trong phạm vi được xem). */
  app.get("/api/v1/messages/:id/thread", async (req, reply) => {
    const ctx = req.ctx;
    const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
    if (msg.thread_root_id) throw new DomainError("VALIDATION_FAILED", "Tin này là câu trả lời trong luồng; mở tin gốc", { context: { thread_root_id: msg.thread_root_id } });
    const params: unknown[] = [msg.id];
    const rows = await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE m.thread_root_id = $1 ${seqRangeSql(access, params, "m")} ORDER BY m.seq LIMIT 300`, params);
    const views = await buildMessageViews(ctx, access, [msg, ...rows]);
    const caps = capabilities(ctx, access);
    return sendOk(reply, { root: views[0], replies: views.slice(1), can_reply: access.canPost && !msg.recalled_at, can_resolve: access.via === "member" && (msg.sender_member_id === ctx.member.id || access.role === "owner" || access.role === "admin" || access.conv.kind === "dm"), can_follow: access.via === "member", can_pin: caps.pin }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  for (const action of ["resolve", "unresolve"] as const) {
    app.post(`/api/v1/messages/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /messages/:id/${action}`, async () => {
        const ctx = req.ctx;
        const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
        if (msg.thread_root_id) throw new DomainError("VALIDATION_FAILED", "Chỉ đánh dấu được trên tin gốc của luồng");
        requireCanPost(access);
        const allowed = msg.sender_member_id === ctx.member.id || access.role === "owner" || access.role === "admin" || access.conv.kind === "dm";
        if (!allowed) throw new DomainError("SCOPE_DENIED", "Người mở luồng hoặc quản trị nhóm mới đánh dấu được");
        const now = ctx.nowIso();
        await ctx.tx(async (q) => {
          await q.query("UPDATE messages SET thread_resolved_at = $2, thread_resolved_by = $3 WHERE id = $1", [msg.id, action === "resolve" ? now : null, action === "resolve" ? ctx.member.id : null]);
          await ctx.audit(q, { action: `chat.thread_${action}d`, object_type: "conversation", object_id: msg.conversation_id, summary: `${ctx.member.display_name} ${action === "resolve" ? "đánh dấu đã giải quyết" : "mở lại"} luồng "${excerptOf(msg, 60)}"` });
        });
        ctx.emit({ to: { conversation: msg.conversation_id }, type: "message.updated", data: { conversation_id: msg.conversation_id, message_id: msg.id, thread: true } });
        return { status: 200, body: { data: await messageViewById(ctx, access, msg.id), meta: ctx.meta() } };
      })
    );
  }

  for (const action of ["follow", "unfollow"] as const) {
    app.post(`/api/v1/messages/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /messages/:id/${action}`, async () => {
        const ctx = req.ctx;
        const { msg, access } = await loadReadableMessage(ctx, (req.params as any).id);
        if (access.via !== "member") throw new DomainError("NOT_MEMBER", "Tham gia hội thoại để theo dõi luồng");
        if (msg.thread_root_id) throw new DomainError("VALIDATION_FAILED", "Chỉ theo dõi được tin gốc của luồng");
        await ctx.tx((q) =>
          action === "follow"
            ? q.query("INSERT INTO thread_follows (tenant_id, root_message_id, member_id, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [ctx.tenant.id, msg.id, ctx.member.id, ctx.nowIso()])
            : q.query("DELETE FROM thread_follows WHERE root_message_id = $1 AND member_id = $2", [msg.id, ctx.member.id])
        );
        return { status: 200, body: { data: { id: msg.id, following: action === "follow" }, meta: ctx.meta() } };
      })
    );
  }
}
