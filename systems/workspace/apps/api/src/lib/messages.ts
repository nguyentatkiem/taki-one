/**
 * Ghi tin nhắn dùng chung (chat, thẻ tương tác do nhóm khác phát, tin hệ thống, tin hẹn giờ).
 * - seq cấp bằng UPDATE conversations ... RETURNING (khoá dòng, đúng thứ tự trong hội thoại).
 * - client_msg_id chống trùng khi gửi lại: cùng người gửi + cùng client_msg_id → trả tin đã có (AC01, AC02).
 * - Sau commit: route gọi ctx.emit (đã làm sẵn trong appendMessage) để đẩy "message.created" tới thành viên.
 * Gọi trong ctx.tx với q của transaction.
 */
import type { Queryable } from "@taki/db";
import { newId, parseMentions, plainText, searchText } from "@taki/domain";
import type { Ctx } from "../context";

export interface AppendMessageInput {
  conversation_id: string;
  /** null = tin hệ thống */
  sender_member_id: string | null;
  kind?: "text" | "file" | "card" | "system" | "voice";
  body?: string;
  reply_to_id?: string | null;
  thread_root_id?: string | null;
  thread_title?: string | null;
  file_ids?: string[];
  card_type?: "task" | "meeting" | "approval" | "poll" | "document" | "announcement" | "report" | null;
  card_object_id?: string | null;
  card_version?: number | null;
  forwarded_from?: Record<string, unknown> | null;
  client_msg_id?: string | null;
  scheduled_message_id?: string | null;
  /** Mặc định ctx.nowIso() */
  at?: string;
  /** Không phát realtime (ví dụ trong job). */
  silent?: boolean;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  seq: number;
  sender_member_id: string | null;
  kind: string;
  body: string;
  mentions: string[];
  mention_all: boolean;
  reply_to_id: string | null;
  thread_root_id: string | null;
  file_ids: string[];
  card_type: string | null;
  card_object_id: string | null;
  card_version: number | null;
  client_msg_id: string | null;
  created_at: string;
  deduplicated?: boolean;
}

export async function appendMessage(ctx: Ctx, q: Queryable, input: AppendMessageInput): Promise<MessageRow> {
  const at = input.at ?? ctx.nowIso();
  if (input.client_msg_id && input.sender_member_id) {
    const ex = (await q.query<MessageRow>("SELECT id, conversation_id, seq::int AS seq, sender_member_id, kind, body, mentions, mention_all, reply_to_id, thread_root_id, file_ids, card_type, card_object_id, card_version, client_msg_id, created_at FROM messages WHERE conversation_id = $1 AND sender_member_id = $2 AND client_msg_id = $3", [input.conversation_id, input.sender_member_id, input.client_msg_id])).rows[0];
    if (ex) return { ...ex, deduplicated: true };
  }
  const body = input.body ?? "";
  const mentions = parseMentions(body);
  const seqRow = (await q.query<{ last_seq: number }>("UPDATE conversations SET last_seq = last_seq + 1, updated_at = $2 WHERE id = $1 RETURNING last_seq::int AS last_seq", [input.conversation_id, at])).rows[0];
  if (!seqRow) throw new Error(`Không có hội thoại ${input.conversation_id}`);
  const seq = seqRow.last_seq;
  const id = newId("msg");
  const kind = input.kind ?? (input.card_type ? "card" : input.file_ids?.length ? "file" : input.sender_member_id ? "text" : "system");
  await q.query(
    `INSERT INTO messages (id, tenant_id, conversation_id, seq, sender_member_id, kind, body, mentions, mention_all, reply_to_id, thread_root_id, thread_title, file_ids, card_type, card_object_id, card_version, forwarded_from, client_msg_id, scheduled_message_id, created_at, search_text)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [id, ctx.tenant.id, input.conversation_id, seq, input.sender_member_id, kind, body, mentions.member_ids, mentions.all, input.reply_to_id ?? null, input.thread_root_id ?? null, input.thread_title ?? null, input.file_ids ?? [], input.card_type ?? null, input.card_object_id ?? null, input.card_version ?? null, input.forwarded_from ? JSON.stringify(input.forwarded_from) : null, input.client_msg_id ?? null, input.scheduled_message_id ?? null, at, searchText(plainText(body, 5000))]
  );
  const preview = kind === "card" ? `[${cardLabel(input.card_type)}] ${plainText(body, 80)}`.trim() : kind === "file" && !body ? "[Tệp đính kèm]" : plainText(body, 120);
  if (input.thread_root_id) {
    await q.query("UPDATE messages SET thread_reply_count = thread_reply_count + 1, thread_last_reply_at = $2 WHERE id = $1", [input.thread_root_id, at]);
    if (input.sender_member_id) await q.query("INSERT INTO thread_follows (tenant_id, root_message_id, member_id, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [ctx.tenant.id, input.thread_root_id, input.sender_member_id, at]);
  } else {
    await q.query("UPDATE conversations SET last_message_at = $2, last_message_preview = $3, last_sender_member_id = $4 WHERE id = $1", [input.conversation_id, at, preview, input.sender_member_id]);
  }
  if (input.sender_member_id) await q.query("UPDATE conversation_members SET last_read_seq = GREATEST(last_read_seq, $3), last_delivered_seq = GREATEST(last_delivered_seq, $3), last_read_at = $4, marked_unread = false WHERE conversation_id = $1 AND member_id = $2", [input.conversation_id, input.sender_member_id, seq, at]);
  await ctx.outbox(q, { aggregate_type: "message", aggregate_id: id, type: "message.created", payload: { conversation_id: input.conversation_id, seq, sender_member_id: input.sender_member_id, mentions: mentions.member_ids, mention_all: mentions.all, thread_root_id: input.thread_root_id ?? null, card_type: input.card_type ?? null } });
  if (!input.silent) ctx.emit({ to: { conversation: input.conversation_id }, type: "message.created", data: { conversation_id: input.conversation_id, message_id: id, seq, thread_root_id: input.thread_root_id ?? null, sender_member_id: input.sender_member_id } });
  return { id, conversation_id: input.conversation_id, seq, sender_member_id: input.sender_member_id, kind, body, mentions: mentions.member_ids, mention_all: mentions.all, reply_to_id: input.reply_to_id ?? null, thread_root_id: input.thread_root_id ?? null, file_ids: input.file_ids ?? [], card_type: input.card_type ?? null, card_object_id: input.card_object_id ?? null, card_version: input.card_version ?? null, client_msg_id: input.client_msg_id ?? null, created_at: at };
}

export function cardLabel(t: string | null | undefined): string {
  return ({ task: "Công việc", meeting: "Cuộc họp", approval: "Phê duyệt", poll: "Khảo sát", document: "Tài liệu", announcement: "Thông báo", report: "Báo cáo" } as Record<string, string>)[t ?? ""] ?? "Thẻ";
}

/** Phát thẻ tương tác vào hội thoại (người phát = thành viên hiện tại). Trả message id. */
export async function postCard(ctx: Ctx, q: Queryable, conversationId: string, card: { type: NonNullable<AppendMessageInput["card_type"]>; object_id: string; version: number; body?: string }): Promise<MessageRow> {
  return appendMessage(ctx, q, { conversation_id: conversationId, sender_member_id: ctx.member.id, kind: "card", body: card.body ?? "", card_type: card.type, card_object_id: card.object_id, card_version: card.version });
}

/**
 * Thẻ của một bản ghi đã đổi trạng thái/phiên bản: báo các hội thoại có thẻ đó tải lại thẻ (đặc tả mục 8: thẻ cập nhật thời gian thực).
 * Gọi NGOÀI transaction (đọc danh sách hội thoại) hoặc truyền sẵn conversationIds.
 */
export async function emitCardUpdated(ctx: Ctx, type: string, objectId: string, version: number) {
  const convs = await ctx.q<{ conversation_id: string }>("SELECT DISTINCT conversation_id FROM messages WHERE card_type = $1 AND card_object_id = $2", [type, objectId]);
  for (const c of convs) ctx.emit({ to: { conversation: c.conversation_id }, type: "card.updated", data: { card_type: type, object_id: objectId, version, conversation_id: c.conversation_id } });
}
