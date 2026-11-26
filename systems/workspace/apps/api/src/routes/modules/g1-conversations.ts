/**
 * G1 Chat: hội thoại (M02 hộp thư, M06 tạo và quản lý nhóm, ngăn phải M03/M04, M07 tệp, tìm trong hội thoại).
 * - DM: lấy hoặc tạo theo dm_key duy nhất; khách chỉ nhắn người cùng hội thoại.
 * - Nhóm/kênh: quyền tách biệt theo policy; chủ sở hữu cuối phải chuyển giao trước khi rời; nhóm lưu trữ chỉ đọc.
 * - Xoá thành viên: ghi left_at; người bị xoá không đọc dữ liệu mới qua mọi đường (AC04, kiểm tra ở lib/access).
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, PRIORITY_LABELS, STATE_LABELS } from "@taki/contracts";
import { fold, newId, plainText, snippet } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { conversationAccess, requireConversationPost, requireConversationRead, taskVisibilitySql, type ConvAccess } from "../../lib/access";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { appendMessage } from "../../lib/messages";
import { resolveCards } from "../../lib/cards";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import { capabilities, chatFileView, CONV_ICON_DEFAULT, dmPeer, foldQuery, seqRangeSql } from "./g1-common";

const POLICY_ACTIONS = ["add_member", "remove_member", "edit_info", "pin", "create_card", "announce_all", "archive"] as const;
export const POLICY_DEFAULT: Record<(typeof POLICY_ACTIONS)[number], string[]> = { add_member: ["owner", "admin"], remove_member: ["owner", "admin"], edit_info: ["owner", "admin"], pin: ["owner", "admin", "member"], create_card: ["owner", "admin", "member"], announce_all: ["owner", "admin"], archive: ["owner"] };
const KIND_LABEL: Record<string, string> = { dm: "Tin nhắn riêng", group: "Nhóm làm việc", public_channel: "Kênh công khai", private_channel: "Kênh riêng tư", meeting: "Chat cuộc họp" };

async function requireActiveMember(ctx: Ctx, id: string): Promise<ConvAccess> {
  const a = await requireConversationRead(ctx, id);
  if (a.via !== "member") throw new DomainError("NOT_MEMBER", "Bạn chưa tham gia hội thoại này");
  return a;
}

function denyUnless(ok: boolean, msg = "Vai trò của bạn trong nhóm không có quyền này") {
  if (!ok) throw new DomainError("SCOPE_DENIED", msg);
}

function notArchived(a: ConvAccess) {
  if (a.conv.status === "archived") throw new DomainError("CONFLICT", "Nhóm đã lưu trữ, chỉ đọc. Khôi phục nhóm trước khi thay đổi.");
}

/** Tin hệ thống trong hội thoại (người tạo/được thêm/rời nhóm...). */
async function systemMessage(ctx: Ctx, q: any, conversationId: string, body: string) {
  return appendMessage(ctx, q, { conversation_id: conversationId, sender_member_id: null, kind: "system", body });
}

function fileType(f: { preview_kind: string; name: string }): string {
  const ext = (f.name.split(".").pop() ?? "").toLowerCase();
  if (f.preview_kind === "image" || /^(png|jpe?g|gif|webp|svg|heic)$/.test(ext)) return "image";
  if (f.preview_kind === "video" || /^(mp4|mov|webm|mkv)$/.test(ext)) return "video";
  if (f.preview_kind === "audio" || /^(mp3|m4a|wav|ogg|webm)$/.test(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  if (/^(xls|xlsx|csv|ods)$/.test(ext)) return "sheet";
  if (/^(doc|docx|txt|md|ppt|pptx|odt|rtf)$/.test(ext)) return "doc";
  if (/^(zip|rar|7z|tar|gz)$/.test(ext)) return "archive";
  return "other";
}

export async function registerConversationRoutes(app: FastifyInstance) {
  /** M02/M33: hộp thư của tôi. Ghim trước rồi theo tin cuối; số chưa đọc tính theo history_from_seq. */
  app.get("/api/v1/conversations", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("chat.use");
    const qp = z.object({ filter: z.enum(["all", "unread", "dm", "group"]).optional(), q: z.string().max(100).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>(
      `SELECT c.id, c.kind, c.name, c.icon, c.status, c.description, c.last_seq::int AS last_seq, c.last_message_at, c.last_message_preview, c.last_sender_member_id, c.created_at, c.project_id,
              cm.role, cm.last_read_seq::int AS last_read_seq, cm.last_delivered_seq::int AS last_delivered_seq, cm.history_from_seq::int AS history_from_seq, cm.marked_unread, cm.notify_level, cm.muted_until, cm.pinned_at, cm.draft_body, cm.draft_updated_at,
              (SELECT count(*)::int FROM conversation_members x WHERE x.conversation_id = c.id AND x.left_at IS NULL) AS member_count,
              (SELECT x.member_id FROM conversation_members x WHERE c.kind = 'dm' AND x.conversation_id = c.id AND x.member_id <> $1 ORDER BY x.joined_at LIMIT 1) AS peer_id,
              EXISTS (SELECT 1 FROM messages mm WHERE mm.conversation_id = c.id AND mm.seq > GREATEST(cm.last_read_seq, cm.history_from_seq - 1) AND mm.recalled_at IS NULL
                      AND mm.sender_member_id IS DISTINCT FROM $1 AND ($1 = ANY(mm.mentions) OR mm.mention_all)) AS mentioned,
              EXISTS (SELECT 1 FROM conversation_members g WHERE g.conversation_id = c.id AND g.left_at IS NULL AND g.role = 'guest') AS has_guests
       FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
       WHERE cm.member_id = $1 AND cm.left_at IS NULL AND c.kind <> 'meeting'`,
      [ctx.member.id]
    );
    const people = await membersLite(ctx, [...rows.map((r) => r.peer_id), ...rows.map((r) => r.last_sender_member_id)]);
    const now = ctx.now().getTime();
    let items = rows.map((r) => {
      const unread = Math.max(0, r.last_seq - Math.max(r.last_read_seq, r.history_from_seq - 1));
      const peer = lite(people, r.peer_id);
      const visiblePreview = r.last_seq >= r.history_from_seq;
      return {
        id: r.id,
        kind: r.kind,
        kind_label: KIND_LABEL[r.kind] ?? r.kind,
        name: r.kind === "dm" ? peer?.display_name ?? "Tin nhắn riêng" : r.name ?? "Nhóm chưa đặt tên",
        icon: r.icon ?? CONV_ICON_DEFAULT[r.kind] ?? "users",
        peer,
        status: r.status,
        member_count: r.member_count,
        has_guests: Boolean(r.has_guests),
        last_message_at: iso(r.last_message_at),
        last_message_preview: visiblePreview ? r.last_message_preview : null,
        last_sender: visiblePreview ? lite(people, r.last_sender_member_id) : null,
        last_sender_is_me: r.last_sender_member_id === ctx.member.id,
        unread_count: unread,
        last_seq: r.last_seq,
        last_delivered_seq: r.last_delivered_seq,
        marked_unread: Boolean(r.marked_unread),
        mentioned: Boolean(r.mentioned),
        draft: r.draft_body ? plainText(r.draft_body, 120) : null,
        pinned: Boolean(r.pinned_at),
        pinned_at: iso(r.pinned_at),
        notify_level: r.notify_level,
        muted: r.notify_level === "none" || Boolean(r.muted_until && new Date(r.muted_until).getTime() > now),
        role: r.role,
        sort_at: iso(r.last_message_at ?? r.created_at)
      };
    });
    const counts = {
      all: items.length,
      unread: items.filter((i) => i.unread_count > 0 || i.marked_unread).length,
      dm: items.filter((i) => i.kind === "dm").length,
      group: items.filter((i) => i.kind !== "dm").length
    };
    const f = qp.filter ?? "all";
    if (f === "unread") items = items.filter((i) => i.unread_count > 0 || i.marked_unread);
    if (f === "dm") items = items.filter((i) => i.kind === "dm");
    if (f === "group") items = items.filter((i) => i.kind !== "dm");
    const words = foldQuery(qp.q);
    if (words.length) items = items.filter((i) => { const t = fold(`${i.name} ${i.peer?.full_name ?? ""}`); return words.every((w) => t.includes(w)); });
    items.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) return String(b.pinned_at).localeCompare(String(a.pinned_at));
      if (a.status !== b.status) return a.status === "archived" ? 1 : -1;
      return String(b.sort_at).localeCompare(String(a.sort_at));
    });
    return sendOk(reply, { items, counts }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Lấy hoặc tạo DM (nút Nhắn tin ở danh bạ M16, /chat/new). Khách chỉ nhắn người cùng hội thoại. */
  app.post("/api/v1/conversations/dm", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/dm", async () => {
      const ctx = req.ctx;
      ctx.require("chat.use");
      const body = z.strictObject({ member_id: z.string().trim().min(1).max(80) }).parse(req.body ?? {});
      const me = ctx.member.id;
      if (body.member_id === me) throw new DomainError("VALIDATION_FAILED", "Không thể nhắn tin cho chính mình", { fieldErrors: { member_id: "Chọn người khác" } });
      const target = (await ctx.q<{ id: string; status: string; kind: string }>("SELECT id, status, kind FROM members WHERE id = $1", [body.member_id]))[0];
      if (!target) throw new DomainError("NOT_FOUND");
      if (ctx.isGuest || target.kind === "guest") {
        const shared = await ctx.q("SELECT 1 FROM conversation_members a JOIN conversation_members b ON a.conversation_id = b.conversation_id WHERE a.member_id = $1 AND b.member_id = $2 AND a.left_at IS NULL AND b.left_at IS NULL LIMIT 1", [me, target.id]);
        if (!shared.length) throw new DomainError("NOT_FOUND");
      }
      const key = [me, target.id].sort().join(":");
      const existing = (await ctx.q<{ id: string }>("SELECT id FROM conversations WHERE dm_key = $1", [key]))[0];
      if (existing) return { status: 200, body: { data: { id: existing.id, created: false }, meta: ctx.meta() } };
      if (target.status !== "active") throw new DomainError("MEMBER_INACTIVE", "Người này đã nghỉ việc hoặc bị khoá, không bắt đầu được cuộc trò chuyện mới");
      const id = newId("cv");
      const now = ctx.nowIso();
      const created = await ctx.tx(async (q) => {
        const r = await q.query<{ id: string }>(
          `INSERT INTO conversations (id, tenant_id, kind, dm_key, name, owner_member_id, history_policy, status, policy, allow_guests, last_seq, created_by, created_at, updated_at, version)
           VALUES ($1,$2,'dm',$3,NULL,$4,'full','active',$5,false,0,$4,$6,$6,1) ON CONFLICT (tenant_id, dm_key) DO NOTHING RETURNING id`,
          [id, ctx.tenant.id, key, me, JSON.stringify(POLICY_DEFAULT), now]
        );
        if (!r.rows[0]) return null;
        for (const mid of [me, target.id]) {
          await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq) VALUES ($1,$2,$3,$4,$5,$6,1)", [newId("cm"), ctx.tenant.id, id, mid, target.kind === "guest" && mid === target.id ? "guest" : ctx.isGuest && mid === me ? "guest" : "member", now]);
        }
        await ctx.outbox(q, { aggregate_type: "conversation", aggregate_id: id, type: "conversation.created", payload: { conversation_id: id, kind: "dm" } });
        return id;
      });
      const finalId = created ?? (await ctx.q<{ id: string }>("SELECT id FROM conversations WHERE dm_key = $1", [key]))[0]?.id;
      if (created) ctx.emit({ to: [me, target.id], type: "conversation.updated", data: { conversation_id: id, created: true } });
      return { status: created ? 201 : 200, body: { data: { id: finalId, created: Boolean(created) }, meta: ctx.meta() } };
    })
  );

  /** M06 /chat/new-group: tạo nhóm làm việc hoặc kênh (quyền chat.create_group / chat.create_channel). */
  app.post("/api/v1/conversations", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations", async () => {
      const ctx = req.ctx;
      const body = z
        .strictObject({
          kind: z.enum(["group", "public_channel", "private_channel"]),
          name: z.string().trim().min(2, "Tên nhóm cần ít nhất 2 ký tự").max(80),
          description: z.string().trim().max(200, "Mô tả tối đa 200 ký tự").nullable().optional(),
          purpose: z.string().trim().max(200).nullable().optional(),
          conventions: z.string().trim().max(1000).nullable().optional(),
          icon: z.string().trim().max(30).nullable().optional(),
          member_ids: z.array(z.string().trim().max(80)).max(199).default([]),
          history_policy: z.enum(["since_join", "full"]).default("since_join"),
          allow_guests: z.boolean().optional()
        })
        .parse(req.body ?? {});
      ctx.require(body.kind === "group" ? "chat.create_group" : "chat.create_channel");
      const allowGuests = body.kind !== "public_channel" && Boolean(body.allow_guests);
      const ids = [...new Set(body.member_ids.filter((m) => m !== ctx.member.id))];
      const found = ids.length ? await ctx.q<{ id: string; kind: string; status: string }>("SELECT id, kind, status FROM members WHERE id = ANY($1)", [ids]) : [];
      const bad = ids.filter((id) => { const m = found.find((x) => x.id === id); return !m || m.status !== "active" || (m.kind === "guest" && !allowGuests); });
      if (bad.length) throw new DomainError("VALIDATION_FAILED", "Có thành viên không hợp lệ (đã nghỉ, không tồn tại hoặc là khách khi nhóm không cho phép khách)", { fieldErrors: { member_ids: `Không thêm được ${bad.length} người` }, context: { invalid_member_ids: bad } });
      const id = newId("cv");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO conversations (id, tenant_id, kind, name, description, purpose, conventions, icon, owner_member_id, history_policy, status, department_id, policy, allow_guests, last_seq, created_by, created_at, updated_at, version)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$12,$13,0,$9,$14,$14,1)`,
          [id, ctx.tenant.id, body.kind, body.name, body.description || null, body.purpose || null, body.conventions || null, body.icon || null, ctx.member.id, body.history_policy, body.kind === "public_channel" ? ctx.member.department_id : null, JSON.stringify(POLICY_DEFAULT), allowGuests, now]
        );
        await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq) VALUES ($1,$2,$3,$4,'owner',$5,1)", [newId("cm"), ctx.tenant.id, id, ctx.member.id, now]);
        for (const mid of ids) {
          const kind = found.find((x) => x.id === mid)!.kind;
          await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq) VALUES ($1,$2,$3,$4,$5,$6,1)", [newId("cm"), ctx.tenant.id, id, mid, kind === "guest" ? "guest" : "member", now]);
        }
        const label = body.kind === "group" ? "nhóm" : "kênh";
        const sys = await systemMessage(ctx, q, id, `${ctx.member.display_name} đã tạo ${label} ${body.name}`);
        await q.query("UPDATE conversation_members SET last_read_seq = $3, last_delivered_seq = $3 WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id, sys.seq]);
        await ctx.audit(q, { action: "chat.conversation_created", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} tạo ${label} "${body.name}" với ${ids.length + 1} thành viên`, after: { kind: body.kind, history_policy: body.history_policy, allow_guests: allowGuests, member_count: ids.length + 1 } });
        await ctx.outbox(q, { aggregate_type: "conversation", aggregate_id: id, type: "conversation.created", payload: { conversation_id: id, kind: body.kind } });
        if (ids.length) await notify(q, { tenant_id: ctx.tenant.id, member_ids: ids, category: "system", kind: "conversation_added", title: `${ctx.member.display_name} đã thêm bạn vào ${label} ${body.name}`, link: `/chat/${id}`, object_type: "conversation", object_id: id, actor_member_id: ctx.member.id, at: now });
      });
      ctx.emit({ to: [ctx.member.id, ...ids], type: "conversation.updated", data: { conversation_id: id, created: true } });
      return { status: 201, body: { data: { id, created: true }, meta: ctx.meta() } };
    })
  );

  /** Chi tiết hội thoại cho header, ngăn phải và M06: quyền của người xem, ghim, tab, dự án. */
  app.get("/api/v1/conversations/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const a = await requireConversationRead(ctx, id);
    const c = (await ctx.q<any>("SELECT * FROM conversations WHERE id = $1", [id]))[0];
    const my = (await ctx.q<any>("SELECT role, notify_level, muted_until, pinned_at, last_read_seq::int AS last_read_seq, last_delivered_seq::int AS last_delivered_seq, history_from_seq::int AS history_from_seq, marked_unread, draft_body, joined_at FROM conversation_members WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL", [id, ctx.member.id]))[0] ?? null;
    const counts = (await ctx.q<{ members: number; guests: number }>("SELECT count(*)::int AS members, count(*) FILTER (WHERE role = 'guest')::int AS guests FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [id]))[0];
    const peer = c.kind === "dm" ? await dmPeer(ctx, id) : null;
    const params: unknown[] = [id];
    const range = seqRangeSql(a, params, "m");
    const pins = await ctx.q<any>(
      `SELECT p.id, p.kind, p.message_id, p.object_type, p.object_id, p.title, p.detail, p.pinned_by, p.pinned_at, m.seq::int AS seq
       FROM pinned_items p LEFT JOIN messages m ON m.id = p.message_id
       WHERE p.conversation_id = $1 AND p.unpinned_at IS NULL AND (p.message_id IS NULL OR (m.recalled_at IS NULL ${range}))
       ORDER BY p.pinned_at DESC LIMIT 20`,
      params
    );
    const tabs = await ctx.q<any>("SELECT id, kind, title, url, created_by, created_at FROM conversation_tabs WHERE conversation_id = $1 ORDER BY created_at", [id]);
    const project = c.project_id ? (await ctx.q<any>("SELECT id, code, name, color FROM projects WHERE id = $1", [c.project_id]))[0] ?? null : null;
    const people = await membersLite(ctx, [c.owner_member_id, ...pins.map((p) => p.pinned_by)]);
    return sendOk(
      reply,
      {
        id: c.id,
        kind: c.kind,
        kind_label: KIND_LABEL[c.kind] ?? c.kind,
        name: c.kind === "dm" ? peer?.display_name ?? "Tin nhắn riêng" : c.name,
        raw_name: c.name,
        description: c.description,
        purpose: c.purpose,
        conventions: c.conventions,
        icon: c.icon ?? CONV_ICON_DEFAULT[c.kind] ?? "users",
        status: c.status,
        archived_at: iso(c.archived_at),
        history_policy: c.history_policy,
        allow_guests: c.allow_guests,
        policy: { ...POLICY_DEFAULT, ...(c.policy ?? {}) },
        owner: lite(people, c.owner_member_id),
        version: c.version,
        last_seq: Number(c.last_seq),
        member_count: counts?.members ?? 0,
        guest_count: counts?.guests ?? 0,
        peer,
        project,
        created_at: iso(c.created_at),
        my: my
          ? { role: my.role, notify_level: my.notify_level, muted_until: iso(my.muted_until), pinned: Boolean(my.pinned_at), last_read_seq: my.last_read_seq, last_delivered_seq: my.last_delivered_seq, history_from_seq: my.history_from_seq, marked_unread: my.marked_unread, draft: my.draft_body, joined_at: iso(my.joined_at), via: a.via }
          : { role: null, notify_level: null, muted_until: null, pinned: false, last_read_seq: 0, last_delivered_seq: 0, history_from_seq: a.minSeq, marked_unread: false, draft: null, joined_at: null, via: a.via },
        can: capabilities(ctx, a),
        pinned_items: pins.map((p) => ({ id: p.id, kind: p.kind, message_id: p.message_id, seq: p.seq, object_type: p.object_type, object_id: p.object_id, title: p.title, detail: p.detail, pinned_by: lite(people, p.pinned_by), pinned_at: iso(p.pinned_at) })),
        tabs: tabs.map((t) => ({ ...t, created_at: iso(t.created_at) })),
        settings: { edit_window_minutes: Number(ctx.setting("edit_window_minutes", 15)), mention_all_limit_per_hour: Number(ctx.setting("mention_all_limit_per_hour", 2)), max_file_mb: Number(ctx.setting("max_file_mb", 250)) }
      },
      ctx.meta({ as_of: ctx.nowIso() })
    );
  });

  /** M06 Thông tin chung: tên, quyền riêng tư, mô tả, mục đích, quy ước, chính sách lịch sử (expected_version). */
  app.patch("/api/v1/conversations/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /conversations/:id", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z
        .strictObject({
          name: z.string().trim().min(2).max(80).optional(),
          description: z.string().trim().max(200, "Mô tả tối đa 200 ký tự").nullable().optional(),
          purpose: z.string().trim().max(200).nullable().optional(),
          conventions: z.string().trim().max(1000).nullable().optional(),
          icon: z.string().trim().max(30).nullable().optional(),
          history_policy: z.enum(["since_join", "full"]).optional(),
          allow_guests: z.boolean().optional(),
          kind: z.enum(["group", "public_channel", "private_channel"]).optional(),
          expected_version: z.number().int()
        })
        .parse(req.body ?? {});
      const a = await requireActiveMember(ctx, id);
      if (a.conv.kind === "dm" || a.conv.kind === "meeting") throw new DomainError("SCOPE_DENIED", "Không sửa được thông tin của hội thoại này");
      notArchived(a);
      denyUnless(capabilities(ctx, a).edit_info);
      const before = (await ctx.q<any>("SELECT name, description, purpose, conventions, icon, history_policy, allow_guests, kind, version FROM conversations WHERE id = $1", [id]))[0];
      assertVersion(before.version, body.expected_version, "Thông tin nhóm");
      const guests = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL AND role = 'guest'", [id]))[0].n;
      const kind = body.kind ?? before.kind;
      if (body.kind && body.kind !== before.kind) {
        if (body.kind === "public_channel" && (guests > 0 || body.allow_guests)) throw new DomainError("CONFLICT", "Nhóm có khách không chuyển thành kênh công khai được");
        if (body.kind !== "group") ctx.require("chat.create_channel");
      }
      const allowGuests = kind === "public_channel" ? false : body.allow_guests ?? before.allow_guests;
      if (!allowGuests && guests > 0) throw new DomainError("CONFLICT", "Còn khách trong nhóm: xoá khách trước khi tắt quyền cho khách");
      const next = {
        name: body.name ?? before.name,
        description: body.description === undefined ? before.description : body.description || null,
        purpose: body.purpose === undefined ? before.purpose : body.purpose || null,
        conventions: body.conventions === undefined ? before.conventions : body.conventions || null,
        icon: body.icon === undefined ? before.icon : body.icon || null,
        history_policy: body.history_policy ?? before.history_policy,
        allow_guests: allowGuests,
        kind
      };
      const out = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>(
          "UPDATE conversations SET name = $2, description = $3, purpose = $4, conventions = $5, icon = $6, history_policy = $7, allow_guests = $8, kind = $9, updated_at = $10, version = version + 1 WHERE id = $1 AND version = $11 RETURNING version",
          [id, next.name, next.description, next.purpose, next.conventions, next.icon, next.history_policy, next.allow_guests, next.kind, ctx.nowIso(), body.expected_version]
        );
        if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Thông tin nhóm vừa được người khác sửa", { currentVersion: before.version });
        const changed = Object.keys(next).filter((k) => (next as any)[k] !== before[k]);
        if (next.name !== before.name) await systemMessage(ctx, q, id, `${ctx.member.display_name} đã đổi tên nhóm thành ${next.name}`);
        if (next.history_policy !== before.history_policy) await systemMessage(ctx, q, id, `${ctx.member.display_name} đã đổi chính sách xem lịch sử cho thành viên mới: ${next.history_policy === "full" ? "xem toàn bộ lịch sử" : "chỉ xem từ khi tham gia"}`);
        await ctx.audit(q, { action: "chat.conversation_updated", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} cập nhật thông tin nhóm (${changed.join(", ") || "không đổi"})`, before, after: next });
        return r.rows[0].version;
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, version: out } });
      return { status: 200, body: { data: { id, version: out, ...next }, meta: ctx.meta() } };
    })
  );

  /** Tuỳ chọn cá nhân trong hội thoại: mức thông báo, tắt tiếng, ghim hội thoại. */
  app.patch("/api/v1/conversations/:id/preferences", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /conversations/:id/preferences", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ notify_level: z.enum(["all", "mentions", "none"]).optional(), muted_until: z.string().datetime().nullable().optional(), pinned: z.boolean().optional() }).parse(req.body ?? {});
      await requireActiveMember(ctx, id);
      const now = ctx.nowIso();
      const r = await ctx.tx((q) =>
        q.query<any>(
          `UPDATE conversation_members SET notify_level = COALESCE($3, notify_level), muted_until = CASE WHEN $4::boolean THEN $5::timestamptz ELSE muted_until END,
             pinned_at = CASE WHEN $6::boolean IS NULL THEN pinned_at WHEN $6 THEN COALESCE(pinned_at, $7::timestamptz) ELSE NULL END
           WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL RETURNING notify_level, muted_until, pinned_at`,
          [id, ctx.member.id, body.notify_level ?? null, body.muted_until !== undefined, body.muted_until ?? null, body.pinned ?? null, now]
        )
      );
      const row = r.rows[0];
      ctx.emit({ to: [ctx.member.id], type: "conversation.updated", data: { conversation_id: id } });
      return { status: 200, body: { data: { notify_level: row.notify_level, muted_until: iso(row.muted_until), pinned: Boolean(row.pinned_at) }, meta: ctx.meta() } };
    })
  );

  /** Thành viên hội thoại (M06, ngăn phải, chọn người nhắc tên; G4 tự điền người tham gia họp). */
  app.get("/api/v1/conversations/:id/members", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { include_left } = z.object({ include_left: z.enum(["0", "1"]).optional() }).parse(req.query ?? {});
    const a = await requireConversationRead(ctx, id);
    const caps = capabilities(ctx, a);
    const rows = await ctx.q<any>(`SELECT member_id, role, joined_at, left_at, removed_by FROM conversation_members WHERE conversation_id = $1 ${include_left === "1" && caps.remove_member ? "" : "AND left_at IS NULL"} ORDER BY joined_at`, [id]);
    const people = await membersLite(ctx, [...rows.map((r) => r.member_id), ...rows.map((r) => r.removed_by)]);
    const order: Record<string, number> = { owner: 0, admin: 1, member: 2, guest: 3 };
    const items = rows
      .map((r) => ({ member: lite(people, r.member_id), member_id: r.member_id, role: r.role, joined_at: iso(r.joined_at), left_at: iso(r.left_at), removed_by: lite(people, r.removed_by), is_me: r.member_id === ctx.member.id }))
      .filter((x) => x.member)
      .sort((x, y) => (x.left_at ? 1 : 0) - (y.left_at ? 1 : 0) || order[x.role] - order[y.role] || x.member!.display_name.localeCompare(y.member!.display_name, "vi"));
    return sendOk(reply, items, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Thêm thành viên (quyền add_member). Khách chỉ khi nhóm cho phép khách. Lịch sử theo chính sách nhóm. */
  app.post("/api/v1/conversations/:id/members", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/members", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ member_ids: z.array(z.string().trim().min(1).max(80)).min(1).max(50) }).parse(req.body ?? {});
      const a = await requireActiveMember(ctx, id);
      if (a.conv.kind === "dm" || a.conv.kind === "meeting") throw new DomainError("SCOPE_DENIED", "Không thêm người vào hội thoại này; hãy tạo nhóm mới");
      notArchived(a);
      denyUnless(capabilities(ctx, a).add_member);
      const ids = [...new Set(body.member_ids)];
      const found = await ctx.q<{ id: string; kind: string; status: string; display_name: string }>("SELECT id, kind, status, display_name FROM members WHERE id = ANY($1)", [ids]);
      const existing = await ctx.q<{ member_id: string; left_at: Date | null }>("SELECT member_id, left_at FROM conversation_members WHERE conversation_id = $1 AND member_id = ANY($2)", [id, ids]);
      const errors: string[] = [];
      for (const mid of ids) {
        const m = found.find((x) => x.id === mid);
        if (!m || m.status !== "active") errors.push(`${mid}: không tồn tại hoặc đã nghỉ`);
        else if (m.kind === "guest" && (!a.conv.allow_guests || a.conv.kind === "public_channel")) errors.push(`${m.display_name}: nhóm không cho phép khách`);
      }
      if (errors.length) throw new DomainError("VALIDATION_FAILED", errors.join("; "), { fieldErrors: { member_ids: errors.join("; ") } });
      const toAdd = ids.filter((mid) => !existing.some((e) => e.member_id === mid && !e.left_at));
      if (!toAdd.length) return { status: 200, body: { data: { added: [] }, meta: ctx.meta() } };
      const now = ctx.nowIso();
      const names = toAdd.map((mid) => found.find((x) => x.id === mid)!.display_name);
      await ctx.tx(async (q) => {
        const last = (await q.query<{ last_seq: number }>("SELECT last_seq::int AS last_seq FROM conversations WHERE id = $1", [id])).rows[0].last_seq;
        const from = a.conv.history_policy === "full" || a.conv.kind === "public_channel" ? 1 : last + 1;
        for (const mid of toAdd) {
          const role = found.find((x) => x.id === mid)!.kind === "guest" ? "guest" : "member";
          if (existing.some((e) => e.member_id === mid)) {
            await q.query("UPDATE conversation_members SET left_at = NULL, removed_by = NULL, role = $3, joined_at = $4, history_from_seq = $5, last_read_seq = GREATEST(last_read_seq, $6), last_delivered_seq = GREATEST(last_delivered_seq, $6), marked_unread = false WHERE conversation_id = $1 AND member_id = $2", [id, mid, role, now, from, from - 1]);
          } else {
            await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq, last_read_seq, last_delivered_seq) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)", [newId("cm"), ctx.tenant.id, id, mid, role, now, from, from - 1]);
          }
        }
        await systemMessage(ctx, q, id, `${ctx.member.display_name} đã thêm ${names.join(", ")} vào nhóm`);
        await ctx.audit(q, { action: "chat.member_added", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} thêm ${names.join(", ")} (lịch sử: ${from === 1 ? "toàn bộ" : "từ khi tham gia"})`, after: { member_ids: toAdd, history_from_seq: from } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: toAdd, category: "system", kind: "conversation_added", title: `${ctx.member.display_name} đã thêm bạn vào nhóm ${a.conv.name ?? ""}`.trim(), link: `/chat/${id}`, object_type: "conversation", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `conversation_added:${id}:${now}`, at: now });
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, members_changed: true } });
      return { status: 200, body: { data: { added: toAdd }, meta: ctx.meta() } };
    })
  );

  /** Xoá thành viên (AC04): ghi left_at; từ đó không đọc dữ liệu mới qua UI/API/tìm kiếm/URL tải/AI. */
  app.delete("/api/v1/conversations/:id/members/:memberId", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /conversations/:id/members/:memberId", async () => {
      const ctx = req.ctx;
      const { id, memberId } = req.params as { id: string; memberId: string };
      const a = await requireActiveMember(ctx, id);
      notArchived(a);
      denyUnless(capabilities(ctx, a).remove_member);
      if (memberId === ctx.member.id) throw new DomainError("VALIDATION_FAILED", "Dùng Rời nhóm để tự rời");
      const target = (await ctx.q<{ role: string }>("SELECT role FROM conversation_members WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL", [id, memberId]))[0];
      if (!target) throw new DomainError("NOT_FOUND", "Người này không còn trong nhóm");
      if (target.role === "owner") throw new DomainError("OWNER_TRANSFER_REQUIRED", "Không xoá được chủ sở hữu; cần chuyển quyền chủ sở hữu trước");
      if (target.role === "admin" && a.role !== "owner") throw new DomainError("SCOPE_DENIED", "Chỉ chủ sở hữu được xoá quản trị viên");
      const name = (await membersLite(ctx, [memberId])).get(memberId)?.display_name ?? "thành viên";
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE conversation_members SET left_at = $3, removed_by = $4, draft_body = NULL WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL", [id, memberId, now, ctx.member.id]);
        await systemMessage(ctx, q, id, `${ctx.member.display_name} đã xoá ${name} khỏi nhóm`);
        await q.query("DELETE FROM thread_follows WHERE member_id = $1 AND root_message_id IN (SELECT id FROM messages WHERE conversation_id = $2)", [memberId, id]);
        await ctx.audit(q, { action: "chat.member_removed", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} xoá ${name} khỏi nhóm`, before: { member_id: memberId, role: target.role } });
        await ctx.outbox(q, { aggregate_type: "conversation", aggregate_id: id, type: "conversation.member_removed", payload: { conversation_id: id, member_id: memberId } });
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, members_changed: true } });
      ctx.emit({ to: [memberId], type: "conversation.updated", data: { conversation_id: id, removed: true } });
      return { status: 200, body: { data: { removed: memberId }, meta: ctx.meta() } };
    })
  );

  /** Đổi vai trò (chỉ chủ sở hữu): quản trị viên / thành viên. */
  app.patch("/api/v1/conversations/:id/members/:memberId", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /conversations/:id/members/:memberId", async () => {
      const ctx = req.ctx;
      const { id, memberId } = req.params as { id: string; memberId: string };
      const body = z.strictObject({ role: z.enum(["admin", "member"]) }).parse(req.body ?? {});
      const a = await requireActiveMember(ctx, id);
      notArchived(a);
      denyUnless(a.role === "owner" && a.conv.kind !== "dm", "Chỉ chủ sở hữu được đổi vai trò");
      const target = (await ctx.q<{ role: string }>("SELECT role FROM conversation_members WHERE conversation_id = $1 AND member_id = $2 AND left_at IS NULL", [id, memberId]))[0];
      if (!target) throw new DomainError("NOT_FOUND");
      if (target.role === "owner") throw new DomainError("CONFLICT", "Dùng Chuyển chủ sở hữu để đổi chủ sở hữu");
      if (target.role === "guest") throw new DomainError("CONFLICT", "Khách giữ vai trò Khách");
      if (target.role === body.role) return { status: 200, body: { data: { member_id: memberId, role: body.role }, meta: ctx.meta() } };
      const name = (await membersLite(ctx, [memberId])).get(memberId)?.display_name ?? "";
      await ctx.tx(async (q) => {
        await q.query("UPDATE conversation_members SET role = $3 WHERE conversation_id = $1 AND member_id = $2", [id, memberId, body.role]);
        await ctx.audit(q, { action: "chat.member_role_changed", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} đổi vai trò ${name}: ${target.role === "admin" ? "Quản trị viên" : "Thành viên"} → ${body.role === "admin" ? "Quản trị viên" : "Thành viên"}`, before: { role: target.role }, after: { role: body.role } });
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, members_changed: true } });
      return { status: 200, body: { data: { member_id: memberId, role: body.role }, meta: ctx.meta() } };
    })
  );

  /** Rời nhóm. Chủ sở hữu còn thành viên khác phải chuyển quyền trước (OWNER_TRANSFER_REQUIRED). */
  app.post("/api/v1/conversations/:id/leave", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/leave", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const a = await requireActiveMember(ctx, id);
      if (a.conv.kind === "dm") throw new DomainError("CONFLICT", "Không rời được tin nhắn riêng");
      const others = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL AND member_id <> $2", [id, ctx.member.id]))[0].n;
      if (a.role === "owner" && others > 0) throw new DomainError("OWNER_TRANSFER_REQUIRED", "Bạn là chủ sở hữu: chuyển quyền chủ sở hữu cho thành viên khác trước khi rời nhóm", { context: { other_members: others } });
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        if (a.conv.status === "active") await systemMessage(ctx, q, id, `${ctx.member.display_name} đã rời nhóm`);
        await q.query("UPDATE conversation_members SET left_at = $3, removed_by = $2, draft_body = NULL, pinned_at = NULL WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id, now]);
        if (a.role === "owner" && others === 0) await q.query("UPDATE conversations SET status = 'archived', archived_at = $2, version = version + 1 WHERE id = $1", [id, now]);
        await ctx.audit(q, { action: "chat.member_left", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} rời nhóm${a.role === "owner" && others === 0 ? " (thành viên cuối, nhóm được lưu trữ)" : ""}` });
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, members_changed: true } });
      ctx.emit({ to: [ctx.member.id], type: "conversation.updated", data: { conversation_id: id, removed: true } });
      return { status: 200, body: { data: { left: true }, meta: ctx.meta() } };
    })
  );

  app.post("/api/v1/conversations/:id/transfer-owner", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/transfer-owner", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ member_id: z.string().trim().min(1).max(80), expected_version: z.number().int().optional() }).parse(req.body ?? {});
      const a = await requireActiveMember(ctx, id);
      denyUnless(a.role === "owner" && a.conv.kind !== "dm", "Chỉ chủ sở hữu được chuyển quyền");
      if (body.expected_version !== undefined) assertVersion(a.conv.version, body.expected_version, "Nhóm");
      const target = (await ctx.q<{ role: string; kind: string; status: string }>("SELECT cm.role, m.kind, m.status FROM conversation_members cm JOIN members m ON m.id = cm.member_id WHERE cm.conversation_id = $1 AND cm.member_id = $2 AND cm.left_at IS NULL", [id, body.member_id]))[0];
      if (!target || body.member_id === ctx.member.id) throw new DomainError("NOT_FOUND", "Người nhận phải là thành viên khác của nhóm");
      if (target.kind === "guest") throw new DomainError("CONFLICT", "Không chuyển quyền chủ sở hữu cho khách");
      if (target.status !== "active") throw new DomainError("MEMBER_INACTIVE");
      const name = (await membersLite(ctx, [body.member_id])).get(body.member_id)?.display_name ?? "";
      const version = await ctx.tx(async (q) => {
        await q.query("UPDATE conversation_members SET role = 'admin' WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id]);
        await q.query("UPDATE conversation_members SET role = 'owner' WHERE conversation_id = $1 AND member_id = $2", [id, body.member_id]);
        const r = await q.query<{ version: number }>("UPDATE conversations SET owner_member_id = $2, version = version + 1, updated_at = $3 WHERE id = $1 RETURNING version", [id, body.member_id, ctx.nowIso()]);
        await systemMessage(ctx, q, id, `${ctx.member.display_name} đã chuyển quyền chủ sở hữu cho ${name}`);
        await ctx.audit(q, { action: "chat.owner_transferred", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} chuyển quyền chủ sở hữu cho ${name}`, before: { owner: ctx.member.id }, after: { owner: body.member_id } });
        return r.rows[0].version;
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, version } });
      return { status: 200, body: { data: { owner_member_id: body.member_id, version }, meta: ctx.meta() } };
    })
  );

  for (const action of ["archive", "restore"] as const) {
    app.post(`/api/v1/conversations/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /conversations/:id/${action}`, async () => {
        const ctx = req.ctx;
        const { id } = req.params as { id: string };
        const body = z.strictObject({ reason: z.string().trim().max(500).nullable().optional(), expected_version: z.number().int().optional() }).parse(req.body ?? {});
        const a = await requireActiveMember(ctx, id);
        if (a.conv.kind === "dm") throw new DomainError("CONFLICT", "Không lưu trữ được tin nhắn riêng");
        denyUnless(capabilities(ctx, a).archive, "Vai trò của bạn không có quyền lưu trữ hoặc khôi phục nhóm");
        if (body.expected_version !== undefined) assertVersion(a.conv.version, body.expected_version, "Nhóm");
        const want = action === "archive" ? "archived" : "active";
        if (a.conv.status === want) throw new DomainError("CONFLICT", action === "archive" ? "Nhóm đã được lưu trữ" : "Nhóm đang hoạt động");
        const now = ctx.nowIso();
        const version = await ctx.tx(async (q) => {
          if (action === "archive") await systemMessage(ctx, q, id, `${ctx.member.display_name} đã lưu trữ nhóm. Nhóm chỉ đọc từ thời điểm này.`);
          const r = await q.query<{ version: number }>("UPDATE conversations SET status = $2, archived_at = $3, updated_at = $4, version = version + 1 WHERE id = $1 RETURNING version", [id, want, action === "archive" ? now : null, now]);
          if (action === "restore") await systemMessage(ctx, q, id, `${ctx.member.display_name} đã khôi phục nhóm`);
          await ctx.audit(q, { action: `chat.conversation_${action}d`, object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} ${action === "archive" ? "lưu trữ" : "khôi phục"} nhóm`, reason: body.reason ?? null });
          return r.rows[0].version;
        });
        ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, status: want, version } });
        return { status: 200, body: { data: { status: want, version }, meta: ctx.meta() } };
      })
    );
  }

  /** Tham gia kênh công khai (nhân viên; khách không tham gia kênh công khai). */
  app.post("/api/v1/conversations/:id/join", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/join", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const a = await conversationAccess(ctx, id);
      if (!a || a.conv.kind !== "public_channel" || ctx.isGuest) throw new DomainError("NOT_FOUND");
      if (a.via === "member") return { status: 200, body: { data: { joined: true }, meta: ctx.meta() } };
      notArchived(a);
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        const ex = (await q.query("SELECT id FROM conversation_members WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id])).rows[0];
        if (ex) await q.query("UPDATE conversation_members SET left_at = NULL, removed_by = NULL, role = 'member', joined_at = $3, history_from_seq = 1 WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id, now]);
        else await q.query("INSERT INTO conversation_members (id, tenant_id, conversation_id, member_id, role, joined_at, history_from_seq) VALUES ($1,$2,$3,$4,'member',$5,1)", [newId("cm"), ctx.tenant.id, id, ctx.member.id, now]);
        const sys = await systemMessage(ctx, q, id, `${ctx.member.display_name} đã tham gia kênh`);
        await q.query("UPDATE conversation_members SET last_read_seq = $3, last_delivered_seq = $3 WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id, sys.seq]);
        await ctx.audit(q, { action: "chat.channel_joined", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} tham gia kênh` });
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, members_changed: true } });
      return { status: 200, body: { data: { joined: true }, meta: ctx.meta() } };
    })
  );

  /** Ma trận quyền trong nhóm (chỉ chủ sở hữu). Chủ sở hữu luôn có mọi quyền. */
  app.put("/api/v1/conversations/:id/policy", async (req, reply) =>
    withIdempotency(req, reply, "PUT /conversations/:id/policy", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const roles = z.array(z.enum(["owner", "admin", "member"])).max(3);
      const body = z.strictObject({ policy: z.strictObject(Object.fromEntries(POLICY_ACTIONS.map((k) => [k, roles])) as Record<(typeof POLICY_ACTIONS)[number], typeof roles>), expected_version: z.number().int() }).parse(req.body ?? {});
      const a = await requireActiveMember(ctx, id);
      notArchived(a);
      denyUnless(capabilities(ctx, a).manage_policy, "Chỉ chủ sở hữu được sửa quyền hạn trong nhóm");
      assertVersion(a.conv.version, body.expected_version, "Quyền hạn nhóm");
      const policy = Object.fromEntries(POLICY_ACTIONS.map((k) => [k, ["owner", ...new Set(body.policy[k].filter((r) => r !== "owner"))]]));
      const version = await ctx.tx(async (q) => {
        const r = await q.query<{ version: number }>("UPDATE conversations SET policy = $2, version = version + 1, updated_at = $3 WHERE id = $1 AND version = $4 RETURNING version", [id, JSON.stringify(policy), ctx.nowIso(), body.expected_version]);
        if (!r.rows[0]) throw new DomainError("VERSION_CONFLICT", "Quyền hạn vừa được thay đổi", { currentVersion: a.conv.version });
        await ctx.audit(q, { action: "chat.policy_updated", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} cập nhật quyền hạn trong nhóm`, before: a.conv.policy, after: policy });
        return r.rows[0].version;
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id, version } });
      return { status: 200, body: { data: { policy, version }, meta: ctx.meta() } };
    })
  );

  /** Lịch sử hoạt động nhóm (nhật ký quản trị của hội thoại, chỉ thành viên). */
  app.get("/api/v1/conversations/:id/activity", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    await requireActiveMember(ctx, id);
    const rows = await ctx.q<any>("SELECT id, actor_id, actor_name, actor_type, action, summary, reason, occurred_at FROM audit_events WHERE object_type = 'conversation' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 100", [id]);
    return sendOk(reply, rows.map((r) => ({ id: r.id, at: iso(r.occurred_at), actor_name: r.actor_name ?? (r.actor_type === "system" ? "Hệ thống" : null), action: r.action, summary: r.summary, reason: r.reason })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Bản nháp (giữ khi mất mạng ở client; server lưu để hiện "Bản nháp:" ở hộp thư). */
  app.put("/api/v1/conversations/:id/draft", async (req, reply) =>
    withIdempotency(req, reply, "PUT /conversations/:id/draft", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ body: z.string().max(8000) }).parse(req.body ?? {});
      await requireActiveMember(ctx, id);
      const text = body.body.trim() ? body.body : null;
      await ctx.tx((q) => q.query("UPDATE conversation_members SET draft_body = $3, draft_updated_at = $4 WHERE conversation_id = $1 AND member_id = $2", [id, ctx.member.id, text, text ? ctx.nowIso() : null]));
      return { status: 200, body: { data: { draft: text }, meta: ctx.meta() } };
    })
  );

  /** Đang soạn tin: chỉ phát sự kiện, không lưu. */
  app.post("/api/v1/conversations/:id/typing", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/typing", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ thread_root_id: z.string().max(80).nullable().optional() }).parse(req.body ?? {});
      await requireConversationPost(ctx, id);
      ctx.emit({ to: { conversation: id }, type: "typing", data: { conversation_id: id, member_id: ctx.member.id, display_name: ctx.member.display_name, thread_root_id: body.thread_root_id ?? null } });
      return { status: 200, body: { data: { ok: true }, meta: ctx.meta() } };
    })
  );

  /** Con trỏ đã nhận/đã đọc của thành viên (UI tính trạng thái ✓✓ cho tin của mình). */
  app.get("/api/v1/conversations/:id/receipts", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    await requireActiveMember(ctx, id);
    const rows = await ctx.q<any>("SELECT member_id, last_delivered_seq::int AS last_delivered_seq, last_read_seq::int AS last_read_seq FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [id]);
    return sendOk(reply, rows, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Tìm trong hội thoại (bỏ dấu), chỉ tin trong phạm vi được xem, bỏ tin đã thu hồi. */
  app.get("/api/v1/conversations/:id/search", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { q } = z.object({ q: z.string().max(120).optional() }).parse(req.query ?? {});
    const a = await requireConversationRead(ctx, id);
    const words = foldQuery(q);
    if (!words.length) return sendOk(reply, { items: [], total: 0 }, ctx.meta());
    const params: unknown[] = [id];
    let where = "m.conversation_id = $1 AND m.recalled_at IS NULL";
    for (const w of words) {
      params.push(`%${w}%`);
      where += ` AND m.search_text LIKE $${params.length}`;
    }
    where += seqRangeSql(a, params, "m");
    const rows = await ctx.q<any>(`SELECT m.id, m.seq::int AS seq, m.sender_member_id, m.body, m.thread_root_id, m.created_at FROM messages m WHERE ${where} ORDER BY m.seq DESC LIMIT 50`, params);
    const people = await membersLite(ctx, rows.map((r) => r.sender_member_id));
    return sendOk(reply, { items: rows.map((r) => ({ id: r.id, seq: r.seq, sender: lite(people, r.sender_member_id), created_at: iso(r.created_at), thread_root_id: r.thread_root_id, snippet: snippet(plainText(r.body, 2000), q ?? "") })), total: rows.length }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** M07: tệp trong hội thoại (tin trong phạm vi được xem + tham chiếu + tệp mình đang tải lên). */
  app.get("/api/v1/conversations/:id/files", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const qp = z.object({ type: z.enum(["all", "image", "video", "audio", "pdf", "doc", "sheet", "archive", "other"]).optional(), sender: z.string().max(80).optional(), sort: z.enum(["newest", "oldest", "name", "size"]).optional(), q: z.string().max(120).optional() }).parse(req.query ?? {});
    const a = await requireConversationRead(ctx, id);
    const params: unknown[] = [id];
    const range = seqRangeSql(a, params, "m");
    const att = await ctx.q<{ message_id: string; seq: number; sent_at: Date; file_id: string }>(`SELECT m.id AS message_id, m.seq::int AS seq, m.created_at AS sent_at, unnest(m.file_ids) AS file_id FROM messages m WHERE m.conversation_id = $1 AND m.recalled_at IS NULL AND cardinality(m.file_ids) > 0 ${range} ORDER BY m.seq DESC`, params);
    const refs = await ctx.q<{ file_id: string; created_at: Date }>("SELECT file_id, created_at FROM file_refs WHERE target_type = 'conversation' AND target_id = $1 AND revoked_at IS NULL", [id]);
    const own = await ctx.q<{ id: string }>("SELECT id FROM files WHERE conversation_id = $1 AND owner_member_id = $2 AND status NOT IN ('failed')", [id, ctx.member.id]);
    const ids = [...new Set([...att.map((x) => x.file_id), ...refs.map((x) => x.file_id), ...own.map((x) => x.id)])];
    const rows = ids.length ? await ctx.q<any>("SELECT * FROM files WHERE id = ANY($1)", [ids]) : [];
    const people = await membersLite(ctx, rows.map((r) => r.owner_member_id));
    let items = rows
      .filter((f) => f.owner_member_id === ctx.member.id || f.status !== "revoked")
      .map((f) => {
        const m = att.find((x) => x.file_id === f.id);
        return { ...chatFileView(ctx, f, people), type: fileType(f), message_id: m?.message_id ?? null, seq: m?.seq ?? null, sent_at: iso(m?.sent_at ?? f.created_at), unsent: !m && !refs.some((r) => r.file_id === f.id) };
      });
    const typeCounts: Record<string, number> = {};
    for (const i of items) typeCounts[i.type] = (typeCounts[i.type] ?? 0) + 1;
    const senders = [...new Map(items.filter((i) => i.owner).map((i) => [i.owner!.id, i.owner!])).values()];
    if (qp.type && qp.type !== "all") items = items.filter((i) => i.type === qp.type);
    if (qp.sender) items = items.filter((i) => i.owner?.id === qp.sender);
    const words = foldQuery(qp.q);
    if (words.length) items = items.filter((i) => words.every((w) => fold(i.name).includes(w)));
    const sort = qp.sort ?? "newest";
    items.sort((x, y) => (sort === "name" ? x.name.localeCompare(y.name, "vi") : sort === "size" ? y.size_bytes - x.size_bytes : sort === "oldest" ? String(x.sent_at).localeCompare(String(y.sent_at)) : String(y.sent_at).localeCompare(String(x.sent_at))));
    return sendOk(reply, { items, total: items.length, all_count: rows.length, senders, type_counts: typeCounts }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /**
   * Ngăn phải: công việc liên quan (đọc bảng tasks của G3 qua taskVisibilitySql), lịch nhóm (cuộc họp người xem đọc được), số liệu nhóm.
   * Người xem việc không đương nhiên đọc chat nguồn và ngược lại: mỗi phía lọc theo quyền của mình.
   */
  app.get("/api/v1/conversations/:id/related", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const a = await requireConversationRead(ctx, id);
    const rp: unknown[] = [id];
    const range = seqRangeSql(a, rp, "m");
    const cardRows = await ctx.q<{ card_type: string; card_object_id: string }>(`SELECT DISTINCT m.card_type, m.card_object_id FROM messages m WHERE m.conversation_id = $1 AND m.card_type IN ('task','meeting') AND m.recalled_at IS NULL ${range}`, rp);
    const taskCardIds = cardRows.filter((r) => r.card_type === "task").map((r) => r.card_object_id);
    const meetingCardIds = cardRows.filter((r) => r.card_type === "meeting").map((r) => r.card_object_id);
    const peer = a.conv.kind === "dm" ? await dmPeer(ctx, id) : null;
    const params: unknown[] = [id, taskCardIds, a.conv.project_id ?? "", peer?.id ?? "", ctx.member.id];
    let where = `(t.source_conversation_id = $1 OR t.id = ANY($2) OR (t.project_id = $3 AND $3 <> '')
      OR ($4 <> '' AND t.status NOT IN ('done','cancelled') AND ((t.assignee_member_id = $4 AND t.created_by = $5) OR (t.assignee_member_id = $5 AND t.created_by = $4))))`;
    where += await taskVisibilitySql(ctx, "t", params);
    const tasks = await ctx.q<any>(
      `SELECT t.id, t.code, t.title, t.status, t.priority, t.due_at, t.progress, t.assignee_member_id, t.project_id, p.name AS project_name, t.version
       FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE ${where}
       ORDER BY (t.status IN ('done','cancelled')), t.due_at NULLS LAST LIMIT 50`,
      params
    );
    const people = await membersLite(ctx, tasks.map((t) => t.assignee_member_id));
    const openTasks = tasks.filter((t) => !["done", "cancelled"].includes(t.status));
    const cards = openTasks.length ? await resolveCards(ctx, openTasks.slice(0, 8).map((t) => ({ type: "task", id: t.id, version: null }))) : new Map();
    const meetings = await ctx.q<any>(
      `SELECT m.id, m.title, m.start_at, m.end_at, m.status FROM meetings m
       WHERE (m.source_conversation_id = $1 OR m.id = ANY($2)) AND (m.organizer_member_id = $3 OR EXISTS (SELECT 1 FROM meeting_attendees x WHERE x.meeting_id = m.id AND x.member_id = $3))
       ORDER BY (m.end_at < $4), m.start_at LIMIT 10`,
      [id, meetingCardIds, ctx.member.id, ctx.nowIso()]
    );
    const fp: unknown[] = [id];
    const frange = seqRangeSql(a, fp, "m");
    const fileCount = (await ctx.q<{ n: number }>(`SELECT count(DISTINCT f)::int AS n FROM messages m, unnest(m.file_ids) f WHERE m.conversation_id = $1 AND m.recalled_at IS NULL ${frange}`, fp))[0]?.n ?? 0;
    const memberCount = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [id]))[0]?.n ?? 0;
    return sendOk(
      reply,
      {
        tasks: tasks.map((t) => ({ id: t.id, code: t.code, title: t.title, status: t.status, status_label: STATE_LABELS[t.status] ?? t.status, priority: t.priority, priority_label: PRIORITY_LABELS[t.priority] ?? t.priority, due_at: iso(t.due_at), progress: t.progress, assignee: lite(people, t.assignee_member_id), project_name: t.project_name, version: t.version, card: cards.get(`task:${t.id}`) ?? null })),
        open_task_count: openTasks.length,
        meetings: meetings.map((m) => ({ id: m.id, title: m.title, start_at: iso(m.start_at), end_at: iso(m.end_at), status: m.status, status_label: STATE_LABELS[m.status] ?? m.status })),
        file_count: fileCount,
        member_count: memberCount
      },
      ctx.meta({ as_of: ctx.nowIso() })
    );
  });

  /** Tab ghim (biểu mẫu/liên kết công cụ): chỉ URL https, mở ở tab mới, không nhận quyền rộng hơn tài khoản. */
  app.post("/api/v1/conversations/:id/tabs", async (req, reply) =>
    withIdempotency(req, reply, "POST /conversations/:id/tabs", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ title: z.string().trim().min(2).max(60), url: z.string().trim().max(500), kind: z.enum(["form", "link", "tool"]).default("link") }).parse(req.body ?? {});
      let u: URL;
      try {
        u = new URL(body.url);
      } catch {
        throw new DomainError("VALIDATION_FAILED", "Liên kết không hợp lệ", { fieldErrors: { url: "Nhập địa chỉ https đầy đủ" } });
      }
      if (u.protocol !== "https:" || u.username || u.password) throw new DomainError("VALIDATION_FAILED", "Chỉ chấp nhận liên kết https không kèm thông tin đăng nhập", { fieldErrors: { url: "Chỉ chấp nhận https" } });
      const a = await requireActiveMember(ctx, id);
      notArchived(a);
      denyUnless(capabilities(ctx, a).edit_info || (a.conv.kind === "dm" && a.canPost));
      const tabId = newId("ctab");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO conversation_tabs (id, tenant_id, conversation_id, kind, title, url, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [tabId, ctx.tenant.id, id, body.kind, body.title, u.toString(), ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "chat.tab_added", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} ghim tab "${body.title}" (${u.host})` });
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id } });
      return { status: 201, body: { data: { id: tabId, title: body.title, url: u.toString(), kind: body.kind }, meta: ctx.meta() } };
    })
  );

  app.delete("/api/v1/conversations/:id/tabs/:tabId", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /conversations/:id/tabs/:tabId", async () => {
      const ctx = req.ctx;
      const { id, tabId } = req.params as { id: string; tabId: string };
      const a = await requireActiveMember(ctx, id);
      const tab = (await ctx.q<any>("SELECT id, title, created_by FROM conversation_tabs WHERE id = $1 AND conversation_id = $2", [tabId, id]))[0];
      if (!tab) throw new DomainError("NOT_FOUND");
      denyUnless(capabilities(ctx, a).edit_info || tab.created_by === ctx.member.id);
      await ctx.tx(async (q) => {
        await q.query("DELETE FROM conversation_tabs WHERE id = $1", [tabId]);
        await ctx.audit(q, { action: "chat.tab_removed", object_type: "conversation", object_id: id, summary: `${ctx.member.display_name} bỏ tab "${tab.title}"` });
      });
      ctx.emit({ to: { conversation: id }, type: "conversation.updated", data: { conversation_id: id } });
      return { status: 200, body: { data: { removed: tabId }, meta: ctx.meta() } };
    })
  );
}
