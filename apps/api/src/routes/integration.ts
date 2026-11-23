/**
 * Ghép nối giữa các nhóm qua outbox (consumer idempotent theo inbox_receipts).
 * - message.created → thông báo "Nhắc đến tôi" cho người được nhắc tên (kể cả khi đã tắt thông báo nhóm);
 *   @all chỉ báo cho thành viên không tắt hẳn thông báo nhóm.
 * Lỗi gửi thông báo không làm mất bản ghi gốc (consumer chạy sau commit).
 */
import type { FastifyInstance } from "fastify";
import { plainText } from "@taki/domain";
import { registerConsumer } from "@taki/runtime";
import { notify } from "../lib/notify";
import type { ServerDeps } from "../server";

registerConsumer({
  name: "mention-notify",
  types: ["message.created"],
  async handle(q, e, now) {
    const p = e.payload as { conversation_id: string; seq: number; sender_member_id: string | null; mentions: string[]; mention_all: boolean; thread_root_id: string | null };
    if (!p.sender_member_id || (!p.mentions?.length && !p.mention_all)) return;
    const msg = (await q.query<{ id: string; body: string }>("SELECT id, body FROM messages WHERE conversation_id = $1 AND seq = $2", [p.conversation_id, p.seq])).rows[0];
    const conv = (await q.query<{ name: string | null; kind: string }>("SELECT name, kind FROM conversations WHERE id = $1", [p.conversation_id])).rows[0];
    const sender = (await q.query<{ display_name: string }>("SELECT display_name FROM members WHERE id = $1", [p.sender_member_id])).rows[0];
    if (!msg || !conv || !sender) return;
    const members = (await q.query<{ member_id: string; notify_level: string; muted_until: Date | null }>("SELECT member_id, notify_level, muted_until FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [p.conversation_id])).rows;
    const active = new Set(members.map((m) => m.member_id));
    const direct = (p.mentions ?? []).filter((m) => active.has(m));
    const all = p.mention_all ? members.filter((m) => m.notify_level !== "none" && !(m.muted_until && new Date(m.muted_until).getTime() > Date.parse(now))).map((m) => m.member_id) : [];
    const where = conv.kind === "dm" ? "trong tin nhắn riêng" : `trong nhóm ${conv.name ?? ""}`.trim();
    const link = p.thread_root_id ? `/chat/${p.conversation_id}/threads?thread=${p.thread_root_id}&focus=${msg.id}` : `/chat/${p.conversation_id}?focus=${msg.id}`;
    await notify(q, { tenant_id: e.tenant_id, member_ids: [...new Set([...direct, ...all])], category: "mention", kind: "mention", title: `${sender.display_name} đã nhắc đến bạn ${where}`, body: plainText(msg.body, 160), link, object_type: "message", object_id: msg.id, actor_member_id: p.sender_member_id, at: now });
  }
});

export async function register(_app: FastifyInstance, _deps: ServerDeps) {}
