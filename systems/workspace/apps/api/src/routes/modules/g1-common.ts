/**
 * G1 Chat: tiện ích dùng chung của các route chat (dựng view tin nhắn, hội thoại, tệp trong chat, ngữ cảnh hệ thống cho job).
 * Mọi hàm đọc dùng ctx.q (gọi NGOÀI ctx.tx).
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { fold, messageStatus, plainText, withinEditWindow, type ReceiptCursor } from "@taki/domain";
import { writeOutbox } from "@taki/runtime";
import type { Ctx } from "../../context";
import { iso } from "../../http";
import { conversationAccess, groupCan, type ConvAccess } from "../../lib/access";
import { resolveCards } from "../../lib/cards";
import { lite, membersLite, type MemberLite } from "../../lib/common";
import { extOf } from "../../lib/storage";
import { realtime } from "../../realtime";

export const MSG_COLS =
  "m.id, m.conversation_id, m.seq::int AS seq, m.sender_member_id, m.kind, m.body, m.mentions, m.mention_all, m.reply_to_id, m.thread_root_id, m.thread_title, m.thread_reply_count, m.thread_last_reply_at, m.thread_resolved_at, m.thread_resolved_by, m.file_ids, m.card_type, m.card_object_id, m.card_version, m.forwarded_from, m.client_msg_id, m.edited_at, m.recalled_at, m.recalled_by, m.scheduled_message_id, m.created_at";

export interface MsgRow {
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
  thread_title: string | null;
  thread_reply_count: number;
  thread_last_reply_at: Date | string | null;
  thread_resolved_at: Date | string | null;
  thread_resolved_by: string | null;
  file_ids: string[];
  card_type: string | null;
  card_object_id: string | null;
  card_version: number | null;
  forwarded_from: Record<string, unknown> | null;
  client_msg_id: string | null;
  edited_at: Date | string | null;
  recalled_at: Date | string | null;
  recalled_by: string | null;
  scheduled_message_id: string | null;
  created_at: Date | string;
}

/** Điều kiện seq trong phạm vi được xem (chính sách lịch sử, thành viên đã rời). */
export function seqRangeSql(a: ConvAccess, params: unknown[], alias = "m"): string {
  params.push(a.minSeq);
  let s = ` AND ${alias}.seq >= $${params.length}`;
  if (a.maxSeq !== null) {
    params.push(a.maxSeq);
    s += ` AND ${alias}.seq <= $${params.length}`;
  }
  return s;
}

export function inRange(a: ConvAccess, seq: number): boolean {
  return seq >= a.minSeq && (a.maxSeq === null || seq <= a.maxSeq);
}

/** Đọc một tin trong hội thoại đọc được; ngoài phạm vi hoặc không có quyền → NOT_FOUND. */
export async function loadReadableMessage(ctx: Ctx, messageId: string): Promise<{ msg: MsgRow; access: ConvAccess }> {
  const msg = (await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE m.id = $1`, [messageId]))[0];
  if (!msg) throw new DomainError("NOT_FOUND");
  const a = await conversationAccess(ctx, msg.conversation_id);
  if (!a || !a.canRead || !inRange(a, msg.seq)) throw new DomainError("NOT_FOUND");
  return { msg, access: a };
}

/** Tệp hiển thị trong chat (cùng dạng fileView của routes/files.ts): đã được xác định đọc được qua tin nhắn trong phạm vi. */
export function chatFileView(ctx: Ctx, f: any, owners: Map<string, MemberLite>) {
  const mine = f.owner_member_id === ctx.member.id;
  const readable = mine || f.status !== "revoked";
  return {
    id: f.id,
    name: f.name,
    mime: f.mime,
    size_bytes: Number(f.size_bytes),
    ext: extOf(f.name),
    status: f.status,
    blocked_reason: f.status === "blocked" ? f.blocked_reason : null,
    preview_kind: f.preview_kind,
    thumbnail_color: f.thumbnail_color ?? null,
    width: f.width ?? null,
    height: f.height ?? null,
    duration_seconds: f.duration_seconds ?? null,
    image_quality: f.image_quality ?? null,
    owner: lite(owners, f.owner_member_id),
    context_type: f.context_type,
    context_id: f.context_id,
    conversation_id: f.conversation_id,
    created_at: iso(f.created_at),
    ready_at: iso(f.ready_at),
    can_preview: readable && (f.status === "ready" || mine) && f.status !== "blocked" && f.status !== "revoked" && f.preview_kind !== "none",
    can_download: readable && f.status === "ready",
    readable
  };
}
export type ChatFileView = ReturnType<typeof chatFileView>;

export function editWindow(ctx: Ctx) {
  const edit = Number(ctx.setting("edit_window_minutes", 15));
  const recall = Number(ctx.setting("recall_window_minutes", edit));
  return { edit, recall };
}

export function excerptOf(m: { body: string; kind: string; file_ids?: string[]; card_type?: string | null; recalled_at?: unknown }, max = 120): string {
  if (m.recalled_at) return "Tin nhắn đã được thu hồi";
  const t = plainText(m.body, max);
  if (t) return t;
  if (m.kind === "voice") return "[Tin nhắn thoại]";
  if (m.card_type) return "[Thẻ tương tác]";
  if (m.file_ids?.length) return "[Tệp đính kèm]";
  return "";
}

export async function receiptCursors(ctx: Ctx, conversationId: string): Promise<ReceiptCursor[]> {
  return ctx.q<ReceiptCursor>("SELECT member_id, last_delivered_seq::int AS last_delivered_seq, last_read_seq::int AS last_read_seq FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [conversationId]);
}

/** Dựng view cho một trang tin nhắn (người gửi, trích dẫn, luồng, tệp, thẻ, phản ứng, trạng thái của tin mình gửi). */
export async function buildMessageViews(ctx: Ctx, a: ConvAccess, rows: MsgRow[]) {
  if (!rows.length) return [];
  const me = ctx.member.id;
  const ids = rows.map((r) => r.id);
  const live = rows.filter((r) => !r.recalled_at);
  const fileIds = [...new Set(live.flatMap((r) => r.file_ids ?? []))];
  const files = fileIds.length ? await ctx.q<any>("SELECT * FROM files WHERE id = ANY($1)", [fileIds]) : [];
  const reactions = await ctx.q<{ message_id: string; emoji: string; member_id: string }>("SELECT message_id, emoji, member_id FROM message_reactions WHERE message_id = ANY($1) ORDER BY created_at", [ids]);
  const replyIds = [...new Set(rows.map((r) => r.reply_to_id).filter(Boolean) as string[])];
  const replies = replyIds.length ? await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE m.id = ANY($1) AND m.conversation_id = $2`, [replyIds, a.conv.id]) : [];
  const pinned = new Set((await ctx.q<{ message_id: string }>("SELECT message_id FROM pinned_items WHERE conversation_id = $1 AND message_id = ANY($2) AND unpinned_at IS NULL", [a.conv.id, ids])).map((r) => r.message_id));
  const saved = new Set((await ctx.q<{ object_id: string }>("SELECT object_id FROM saved_items WHERE member_id = $1 AND object_type = 'message' AND object_id = ANY($2)", [me, ids])).map((r) => r.object_id));
  const follows = new Set((await ctx.q<{ root_message_id: string }>("SELECT root_message_id FROM thread_follows WHERE member_id = $1 AND root_message_id = ANY($2)", [me, ids])).map((r) => r.root_message_id));
  const cursors = rows.some((r) => r.sender_member_id === me) ? await receiptCursors(ctx, a.conv.id) : [];
  const owners = await membersLite(ctx, [...rows.map((r) => r.sender_member_id), ...replies.map((r) => r.sender_member_id), ...reactions.map((r) => r.member_id), ...files.map((f) => f.owner_member_id), ...rows.map((r) => r.thread_resolved_by)]);
  const fileMap = new Map(files.map((f) => [f.id, chatFileView(ctx, f, owners)]));
  const cardRefs = live.filter((r) => r.card_type && r.card_object_id).map((r) => ({ type: r.card_type!, id: r.card_object_id!, version: r.card_version }));
  const cards = cardRefs.length ? await resolveCards(ctx, cardRefs) : new Map();
  const win = editWindow(ctx);
  const now = ctx.nowIso();
  return rows.map((r) => {
    const mine = r.sender_member_id === me;
    const recalled = Boolean(r.recalled_at);
    const rx = new Map<string, { emoji: string; count: number; mine: boolean; names: string[] }>();
    for (const x of reactions.filter((x) => x.message_id === r.id)) {
      const cur = rx.get(x.emoji) ?? { emoji: x.emoji, count: 0, mine: false, names: [] };
      cur.count++;
      cur.mine ||= x.member_id === me;
      const n = owners.get(x.member_id)?.display_name;
      if (n) cur.names.push(n);
      rx.set(x.emoji, cur);
    }
    const rep = r.reply_to_id ? replies.find((x) => x.id === r.reply_to_id) : null;
    const created = iso(r.created_at)!;
    const isRoot = !r.thread_root_id && (Number(r.thread_reply_count) > 0 || Boolean(r.thread_title));
    let card: any = null;
    if (!recalled && r.card_type && r.card_object_id) {
      const c = cards.get(`${r.card_type}:${r.card_object_id}`);
      card = c ?? { denied: true, type: r.card_type, object_id: r.card_object_id };
    }
    const kindEditable = r.kind === "text" || r.kind === "file";
    return {
      id: r.id,
      conversation_id: r.conversation_id,
      seq: r.seq,
      kind: r.kind,
      sender: lite(owners, r.sender_member_id),
      mine,
      body: recalled ? null : r.body,
      mentions: recalled ? [] : r.mentions ?? [],
      mention_all: recalled ? false : Boolean(r.mention_all),
      reply_to: r.reply_to_id
        ? rep && inRange(a, rep.seq)
          ? { id: rep.id, seq: rep.seq, sender_name: lite(owners, rep.sender_member_id)?.display_name ?? "Hệ thống", excerpt: excerptOf(rep, 140), unavailable: false }
          : { id: r.reply_to_id, seq: null, sender_name: null, excerpt: "Tin gốc không còn hiển thị với bạn", unavailable: true }
        : null,
      thread_root_id: r.thread_root_id,
      thread: isRoot
        ? { title: r.thread_title ?? excerptOf(r, 80), reply_count: Number(r.thread_reply_count), last_reply_at: iso(r.thread_last_reply_at), resolved_at: iso(r.thread_resolved_at), resolved_by: lite(owners, r.thread_resolved_by), following: follows.has(r.id) }
        : null,
      files: recalled ? [] : (r.file_ids ?? []).map((id) => fileMap.get(id)).filter(Boolean),
      card,
      reactions: [...rx.values()],
      edited_at: iso(r.edited_at),
      recalled,
      recalled_at: iso(r.recalled_at),
      forwarded_from: r.forwarded_from ?? null,
      created_at: created,
      client_msg_id: mine ? r.client_msg_id : null,
      status: mine ? messageStatus(r.seq, me, cursors) : null,
      pinned: pinned.has(r.id),
      saved: saved.has(r.id),
      scheduled: Boolean(r.scheduled_message_id),
      can_edit: mine && !recalled && kindEditable && a.canPost && withinEditWindow(created, now, win.edit),
      can_recall: mine && !recalled && r.kind !== "system" && a.canPost && withinEditWindow(created, now, win.recall),
      edit_deadline: mine && !recalled ? new Date(Date.parse(created) + win.edit * 60_000).toISOString() : null
    };
  });
}
export type MessageView = Awaited<ReturnType<typeof buildMessageViews>>[number];

export async function messageViewById(ctx: Ctx, a: ConvAccess, id: string): Promise<MessageView | null> {
  const r = (await ctx.q<MsgRow>(`SELECT ${MSG_COLS} FROM messages m WHERE m.id = $1 AND m.conversation_id = $2`, [id, a.conv.id]))[0];
  if (!r || !inRange(a, r.seq)) return null;
  return (await buildMessageViews(ctx, a, [r]))[0] ?? null;
}

// ---------------------------------------------------------------- Hội thoại

export const CONV_ICON_DEFAULT: Record<string, string> = { group: "users", public_channel: "hash", private_channel: "lock", dm: "user", meeting: "video" };

/** Quyền theo vai trò của người xem trong hội thoại (để UI ẩn/khoá nút; server luôn kiểm tra lại). */
export function capabilities(ctx: Ctx, a: ConvAccess) {
  const active = a.via === "member";
  const archived = a.conv.status === "archived";
  const isDm = a.conv.kind === "dm";
  return {
    read: a.canRead,
    post: a.canPost,
    join: !active && a.conv.kind === "public_channel" && !ctx.isGuest && !archived,
    leave: active && !isDm,
    edit_info: active && !isDm && groupCan(a, "edit_info"),
    add_member: active && !isDm && !archived && groupCan(a, "add_member"),
    remove_member: active && !isDm && !archived && groupCan(a, "remove_member"),
    pin: active && !archived && groupCan(a, "pin"),
    create_card: active && !archived && groupCan(a, "create_card"),
    announce_all: active && !isDm && !archived && groupCan(a, "announce_all") && ctx.has("chat.mention_all"),
    archive: active && !isDm && groupCan(a, "archive"),
    manage_policy: active && !isDm && a.role === "owner",
    transfer_owner: active && !isDm && a.role === "owner"
  };
}

/** Tên hiển thị: DM = tên người kia. */
export async function dmPeer(ctx: Ctx, conversationId: string): Promise<MemberLite | null> {
  const r = await ctx.q<{ member_id: string }>("SELECT member_id FROM conversation_members WHERE conversation_id = $1 AND member_id <> $2 ORDER BY joined_at LIMIT 1", [conversationId, ctx.member.id]);
  if (!r[0]) return null;
  return (await membersLite(ctx, [r[0].member_id])).get(r[0].member_id) ?? null;
}

export function foldQuery(q: string | undefined | null): string[] {
  return fold(q ?? "").split(" ").filter(Boolean).slice(0, 8);
}

// ---------------------------------------------------------------- Ngữ cảnh hệ thống (job định kỳ)

/**
 * Ngữ cảnh tối thiểu để appendMessage chạy trong job định kỳ (không có request): tenant, đồng hồ, outbox, emit đệm.
 * Sau commit gọi flushSystemEvents để phát realtime cho thành viên đang hoạt động.
 */
export function systemCtx(deps: { clock: { now(): Date; nowIso(): string } }, tenantId: string, actorId: string | null) {
  const pending: { to: string[] | { conversation: string }; type: string; data: Record<string, unknown> }[] = [];
  const traceId = `trc_sched_${Date.now().toString(36)}`;
  const ctx = {
    tenant: { id: tenantId },
    member: { id: actorId ?? "system" },
    traceId,
    now: () => deps.clock.now(),
    nowIso: () => deps.clock.nowIso(),
    outbox: (q: Queryable, e: { aggregate_type: string; aggregate_id: string; aggregate_version?: number; type: string; payload: unknown }) =>
      writeOutbox(q, { tenant_id: tenantId, aggregate_type: e.aggregate_type, aggregate_id: e.aggregate_id, aggregate_version: e.aggregate_version ?? 1, type: e.type, payload: e.payload, correlation_id: traceId, actor_ref: actorId ?? "system", at: deps.clock.nowIso() }),
    emit: (e: (typeof pending)[number]) => pending.push(e),
    pendingEvents: pending
  };
  return ctx as unknown as Ctx & { pendingEvents: typeof pending };
}

export async function flushSystemEvents(db: { tq: <T extends Record<string, any>>(t: string, sql: string, p?: unknown[]) => Promise<T[]> }, tenantId: string, ctx: { pendingEvents: { to: string[] | { conversation: string }; type: string; data: Record<string, unknown> }[]; nowIso(): string }) {
  for (const e of ctx.pendingEvents.splice(0)) {
    const to = Array.isArray(e.to) ? e.to : (await db.tq<{ member_id: string }>(tenantId, "SELECT member_id FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [e.to.conversation])).map((r) => r.member_id);
    realtime.publish(tenantId, to, { type: e.type, data: e.data, at: ctx.nowIso() });
  }
}
