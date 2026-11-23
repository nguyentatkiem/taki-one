/**
 * G5 bảng tin (đặc tả mục 11, AC07): bảng tin theo phạm vi, soạn bài bắt buộc chọn đối tượng xem, nhãn phạm vi + số người,
 * kiểm tra phạm vi khi nội dung lấy từ nhóm riêng (không sao chép im lặng ra bảng tin, mục 7), hẹn giờ đăng,
 * phản ứng, bình luận theo luồng, lưu, báo cáo, kiểm duyệt có lý do + nhật ký + báo tác giả, đề nghị xem xét, đăng ký sự kiện.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, permissionsForRoles } from "@taki/contracts";
import { assertTransition, newId, parseMentions, searchText } from "@taki/domain";
import { registerSchedulerTick, writeAudit, writeOutbox } from "@taki/runtime";
import { pageOf, sendOk, iso } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, membersLite, lite } from "../../lib/common";
import { conversationAccess, fileReadable, type FileRow } from "../../lib/access";
import { notify } from "../../lib/notify";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import {
  REACTION_KEYS, assertAudienceAllowed, audienceInfo, audienceMemberIds, buildPostViews, canModerate, communityManagerIds, loadPost, moderatorIds, notifyModerators,
  requirePostRead, POST_COLS, type AudienceType, type PostRow
} from "./g5-lib";

const zWhen = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "Thời điểm không hợp lệ");
const zAudience = z.strictObject({ type: z.enum(["company", "department", "community", "members"]), ids: z.array(z.string().max(80)).max(200).default([]) });
const zEvent = z.strictObject({
  start_at: zWhen,
  end_at: zWhen,
  location: z.string().trim().max(200).nullable().optional(),
  mode: z.enum(["online", "offline", "hybrid"]).default("offline"),
  registration_open: z.boolean().default(true),
  audience_note: z.string().trim().max(200).nullable().optional(),
  agenda_note: z.string().trim().max(200).nullable().optional()
});
const zIds = z.array(z.string().max(80)).max(10).default([]);

export const zPostCreate = z.strictObject({
  title: z.string().trim().min(1, "Nhập tiêu đề").max(200),
  body: z.string().trim().min(1, "Nhập nội dung").max(20000),
  kind: z.enum(["post", "event", "question", "training", "announcement"]).default("post"),
  audience: zAudience,
  file_ids: zIds,
  image_file_ids: zIds,
  allow_comments: z.boolean().default(true),
  important: z.boolean().optional(),
  scheduled_at: zWhen.nullable().optional(),
  event: zEvent.nullable().optional(),
  source_conversation_id: z.string().max(80).nullable().optional(),
  confirm_scope: z.boolean().optional(),
  status: z.enum(["draft", "publish"]).default("publish")
});

const zPostPatch = z.strictObject({
  expected_version: z.number().int(),
  title: z.string().trim().min(1, "Nhập tiêu đề").max(200).optional(),
  body: z.string().trim().min(1, "Nhập nội dung").max(20000).optional(),
  kind: z.enum(["post", "event", "question", "training", "announcement"]).optional(),
  audience: zAudience.optional(),
  file_ids: z.array(z.string().max(80)).max(10).optional(),
  image_file_ids: z.array(z.string().max(80)).max(10).optional(),
  allow_comments: z.boolean().optional(),
  important: z.boolean().optional(),
  scheduled_at: zWhen.nullable().optional(),
  event: zEvent.nullable().optional(),
  confirm_scope: z.boolean().optional(),
  status: z.enum(["draft", "publish"]).optional()
});

const MOD_LABEL: Record<string, string> = { pin: "ghim", unpin: "bỏ ghim", close_comments: "đóng bình luận", open_comments: "mở lại bình luận", hide: "ẩn", unhide: "hiện lại" };

// ---------------------------------------------------------------- Kiểm tra tệp đính kèm và phạm vi nguồn

interface AttachmentCheck { files: (FileRow & { preview_kind: string })[]; sourceConversations: string[] }

async function checkAttachments(ctx: Ctx, fileIds: string[], imageIds: string[]): Promise<AttachmentCheck> {
  const all = [...new Set([...fileIds, ...imageIds])];
  if (!all.length) return { files: [], sourceConversations: [] };
  const rows = await ctx.q<FileRow & { preview_kind: string }>("SELECT * FROM files WHERE id = ANY($1)", [all]);
  const out: AttachmentCheck = { files: [], sourceConversations: [] };
  for (const id of all) {
    const f = rows.find((r) => r.id === id);
    if (!f || !(await fileReadable(ctx, f))) throw new DomainError("NOT_FOUND", "Không tìm thấy tệp đính kèm trong phạm vi của bạn", { fieldErrors: { file_ids: id } });
    if (f.status === "blocked") throw new DomainError("FILE_BLOCKED");
    if (f.status === "revoked" || f.status === "failed") throw new DomainError("VALIDATION_FAILED", "Tệp đã thu hồi hoặc tải lỗi", { fieldErrors: { file_ids: id } });
    if (f.status !== "ready" && f.owner_member_id !== ctx.member.id) throw new DomainError("FILE_NOT_READY");
    if (imageIds.includes(id) && f.preview_kind !== "image") throw new DomainError("VALIDATION_FAILED", "Ảnh bài viết phải là tệp ảnh", { fieldErrors: { image_file_ids: id } });
    const conv = f.conversation_id ?? (f.context_type === "conversation" ? f.context_id : null);
    if (conv && !out.sourceConversations.includes(conv)) out.sourceConversations.push(conv);
    out.files.push(f);
  }
  return out;
}

/**
 * Nội dung/tệp lấy từ hội thoại riêng mà đối tượng xem rộng hơn thành viên hội thoại → SCOPE_CHECK_REQUIRED,
 * trừ khi người viết xác nhận (confirm_scope) và đọc được nguồn. Kênh công khai không tính là nguồn riêng.
 */
async function scopeCheck(ctx: Ctx, audienceMembers: string[], sources: string[], confirm: boolean): Promise<{ conversation_id: string; name: string; outside_count: number }[]> {
  const expanded: { conversation_id: string; name: string; outside_count: number }[] = [];
  for (const cid of sources) {
    const a = await conversationAccess(ctx, cid);
    if (!a || !a.canRead) throw new DomainError("NOT_FOUND", "Không tìm thấy hội thoại nguồn trong phạm vi của bạn");
    if (a.conv.kind === "public_channel") continue;
    const members = new Set((await ctx.q<{ member_id: string }>("SELECT member_id FROM conversation_members WHERE conversation_id = $1 AND left_at IS NULL", [cid])).map((r) => r.member_id));
    const outside = audienceMembers.filter((m) => !members.has(m)).length;
    if (outside > 0) expanded.push({ conversation_id: cid, name: a.conv.name ?? "Tin nhắn riêng", outside_count: outside });
  }
  if (expanded.length && !confirm) {
    const first = expanded[0];
    throw new DomainError("SCOPE_CHECK_REQUIRED", `Nội dung lấy từ "${first.name}" (nhóm riêng tư). Đối tượng xem có thêm ${first.outside_count} người không thuộc nhóm nguồn. Xác nhận phạm vi trước khi đăng.`, { context: { sources: expanded } });
  }
  return expanded;
}

function statusFor(body: { status?: "draft" | "publish"; scheduled_at?: string | null }, now: Date): "draft" | "scheduled" | "published" {
  if (body.status === "draft") return "draft";
  if (body.scheduled_at && Date.parse(body.scheduled_at) > now.getTime() + 60_000) return "scheduled";
  return "published";
}

function validateEvent(ev: z.infer<typeof zEvent> | null | undefined) {
  if (!ev) return null;
  if (Date.parse(ev.end_at) < Date.parse(ev.start_at)) throw new DomainError("VALIDATION_FAILED", "Thời gian kết thúc phải sau thời gian bắt đầu", { fieldErrors: { "event.end_at": "Phải sau thời gian bắt đầu" } });
  return { ...ev, start_at: new Date(Date.parse(ev.start_at)).toISOString(), end_at: new Date(Date.parse(ev.end_at)).toISOString() };
}

async function attachFiles(ctx: Ctx, q: Parameters<Parameters<Ctx["tx"]>[0]>[0], postId: string, files: AttachmentCheck["files"]) {
  for (const f of files) {
    if (f.owner_member_id === ctx.member.id && f.context_type === "post" && !f.context_id) {
      await q.query("UPDATE files SET context_id = $2 WHERE id = $1 AND context_id IS NULL", [f.id, postId]);
    } else if (!(f.context_type === "post" && f.context_id === postId)) {
      const ex = await q.query("SELECT 1 FROM file_refs WHERE file_id = $1 AND target_type = 'post' AND target_id = $2 AND revoked_at IS NULL", [f.id, postId]);
      if (!ex.rows.length) await q.query("INSERT INTO file_refs (id, tenant_id, file_id, target_type, target_id, shared_by, mode, created_at) VALUES ($1,$2,$3,'post',$4,$5,'reference',$6)", [newId("frf"), ctx.tenant.id, f.id, postId, ctx.member.id, ctx.nowIso()]);
    }
  }
}

async function postViewOne(ctx: Ctx, id: string) {
  const p = await loadPost(ctx, id);
  return p ? (await buildPostViews(ctx, [p]))[0] : null;
}

// ---------------------------------------------------------------- Bình luận

interface CommentRow { id: string; post_id: string; parent_id: string | null; member_id: string; body: string; created_at: string; edited_at: string | null; deleted_at: string | null; likes: number; liked: boolean }

async function commentTree(ctx: Ctx, postId: string, sort: "latest" | "oldest") {
  const rows = await ctx.q<CommentRow>(
    `SELECT c.id, c.post_id, c.parent_id, c.member_id, c.body, c.created_at, c.edited_at, c.deleted_at,
            (SELECT count(*)::int FROM comment_likes l WHERE l.comment_id = c.id) AS likes,
            EXISTS (SELECT 1 FROM comment_likes l WHERE l.comment_id = c.id AND l.member_id = $2) AS liked
     FROM post_comments c WHERE c.post_id = $1 ORDER BY c.created_at, c.id`,
    [postId, ctx.member.id]
  );
  const people = await membersLite(ctx, rows.map((r) => r.member_id));
  const view = (r: CommentRow) => ({
    id: r.id,
    parent_id: r.parent_id,
    member: r.deleted_at ? null : lite(people, r.member_id),
    body: r.deleted_at ? "" : r.body,
    deleted: Boolean(r.deleted_at),
    created_at: iso(r.created_at),
    edited_at: iso(r.edited_at),
    likes: r.likes,
    liked_by_me: r.liked,
    mine: r.member_id === ctx.member.id,
    replies: [] as any[]
  });
  const top = rows.filter((r) => !r.parent_id).map(view);
  const byId = new Map(top.map((t) => [t.id, t]));
  for (const r of rows.filter((x) => x.parent_id)) {
    const parent = byId.get(r.parent_id!);
    if (parent) parent.replies.push(view(r));
  }
  if (sort === "latest") top.reverse();
  return { items: top, total: rows.filter((r) => !r.deleted_at).length };
}

// ---------------------------------------------------------------- Hẹn giờ đăng

registerSchedulerTick(async (deps) => {
  const tenants = await deps.db.system.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active'");
  const now = deps.clock.nowIso();
  for (const t of tenants.rows) {
    await deps.db.tenantTx(t.id, async (q) => {
      const due = (await q.query<{ id: string; version: number; author_member_id: string; audience_type: string; audience_ids: string[]; community_id: string | null; title: string | null }>("SELECT id, version, author_member_id, audience_type, audience_ids, community_id, title FROM posts WHERE status = 'scheduled' AND scheduled_at <= $1 ORDER BY scheduled_at LIMIT 50", [now])).rows;
      for (const p of due) {
        // Kiểm tra lại quyền ngay trước khi đăng: tác giả còn hoạt động, còn quyền với đối tượng xem
        const m = (await q.query<{ status: string; department_id: string | null; roles: string[] | null; ms_status: string | null }>("SELECT m.status, m.department_id, ms.roles, ms.status AS ms_status FROM members m LEFT JOIN memberships ms ON ms.member_id = m.id WHERE m.id = $1", [p.author_member_id])).rows[0];
        const perms = permissionsForRoles(m?.roles ?? []);
        let ok = Boolean(m && m.status === "active" && m.ms_status === "active" && perms.has("feed.post"));
        if (ok && p.audience_type === "company") ok = perms.has("feed.post_company");
        if (ok && p.audience_type === "department") ok = perms.has("feed.post_company") || p.audience_ids.every((d) => d === m!.department_id);
        if (ok && p.audience_type === "community") ok = (await q.query("SELECT 1 FROM community_members WHERE community_id = $1 AND member_id = $2 AND status = 'active'", [p.community_id, p.author_member_id])).rows.length > 0;
        const at = deps.clock.nowIso();
        if (!ok) {
          await q.query("UPDATE posts SET status = 'draft', updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'scheduled'", [p.id, at]);
          await notify(q, { tenant_id: t.id, member_ids: [p.author_member_id], category: "system", kind: "post.schedule_failed", title: "Bài hẹn giờ chưa được đăng", body: `"${p.title ?? "Bài viết"}" đã chuyển về nháp vì quyền đăng với đối tượng xem đã thay đổi.`, link: `/feed/${p.id}`, object_type: "post", object_id: p.id, actor_member_id: null, dedupe_key: `post_schedule_failed:${p.id}:${p.version}`, at, skip_actor: false });
          continue;
        }
        const r = await q.query("UPDATE posts SET status = 'published', published_at = $2, updated_at = $2, version = version + 1 WHERE id = $1 AND status = 'scheduled' RETURNING version", [p.id, at]);
        if (!r.rows.length) continue;
        await writeAudit(q, { tenant_id: t.id, actor_id: "system", actor_name: "Hẹn giờ đăng", actor_type: "system", action: "post.publish_scheduled", object_type: "post", object_id: p.id, summary: `Đăng bài hẹn giờ "${p.title ?? ""}"`, trace_id: `trc_sched_${p.id}`, at });
        await writeOutbox(q, { tenant_id: t.id, aggregate_type: "post", aggregate_id: p.id, aggregate_version: Number(p.version) + 1, type: "post.published", payload: { post_id: p.id, audience_type: p.audience_type }, correlation_id: `trc_sched_${p.id}`, actor_ref: p.author_member_id, at });
      }
    });
  }
});

// ---------------------------------------------------------------- Routes

export async function registerPostRoutes(app: FastifyInstance, _deps: ServerDeps) {
  /** Bảng tin theo phạm vi: chỉ bài đọc được; bài ghim lên đầu (trang đầu); khách → 403. */
  app.get("/api/v1/feed", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("feed.read");
    const qy = z.object({ tab: z.enum(["all", "company", "department", "community", "following", "mine"]).default("all"), sort: z.enum(["latest", "important"]).default("latest"), community_id: z.string().max(80).optional(), cursor: z.string().max(500).optional(), limit: z.coerce.number().int().min(1).max(50).optional() }).parse(req.query ?? {});
    const me = ctx.member.id;
    const comms = (await ctx.q<{ community_id: string }>("SELECT community_id FROM community_members WHERE member_id = $1 AND status = 'active'", [me])).map((r) => r.community_id);
    const params: unknown[] = [me, ctx.member.department_id, comms];
    let where: string;
    if (qy.tab === "mine") where = "p.author_member_id = $1";
    else {
      where = `p.status = 'published' AND (p.author_member_id = $1 OR p.audience_type = 'company' OR (p.audience_type = 'department' AND $2::text = ANY(p.audience_ids))
               OR (p.audience_type = 'members' AND $1 = ANY(p.audience_ids)) OR (p.audience_type = 'community' AND p.community_id = ANY($3::text[])))`;
      if (qy.tab === "company") where += " AND p.audience_type = 'company'";
      if (qy.tab === "department") where += " AND p.audience_type = 'department'";
      if (qy.tab === "community") where += " AND p.audience_type = 'community'";
      if (qy.tab === "following")
        where += ` AND (p.author_member_id = $1 OR EXISTS (SELECT 1 FROM saved_items s WHERE s.member_id = $1 AND s.object_type = 'post' AND s.object_id = p.id)
                   OR EXISTS (SELECT 1 FROM post_comments c WHERE c.post_id = p.id AND c.member_id = $1) OR EXISTS (SELECT 1 FROM post_reactions r WHERE r.post_id = p.id AND r.member_id = $1))`;
    }
    if (qy.community_id) {
      params.push(qy.community_id);
      where += ` AND p.community_id = $${params.length}`;
    }
    const order = qy.tab === "mine" ? "p.updated_at DESC, p.id" : qy.sort === "important" ? "(p.important OR p.kind = 'announcement') DESC, p.published_at DESC, p.id" : "p.published_at DESC, p.id";
    const rows = await ctx.q<PostRow>(`SELECT ${POST_COLS} FROM posts p WHERE ${where} ORDER BY ${order}`, params);
    const pinnedRows = qy.tab === "mine" ? [] : rows.filter((r) => r.pinned).sort((a, b) => String(b.pinned_at ?? "").localeCompare(String(a.pinned_at ?? "")));
    const rest = qy.tab === "mine" ? rows : rows.filter((r) => !r.pinned);
    const page = pageOf(rest, qy.cursor, qy.limit ?? 10, `feed:${me}:${qy.tab}:${qy.sort}:${qy.community_id ?? ""}`, 50);
    const items = await buildPostViews(ctx, page.items);
    const pinned = qy.cursor ? [] : await buildPostViews(ctx, pinnedRows);
    return sendOk(reply, { pinned, items }, ctx.meta({ as_of: ctx.nowIso() }), { page: page.page });
  });

  /** Xem trước nhãn phạm vi + số người + cảnh báo nguồn riêng tư (không ghi gì). */
  app.get("/api/v1/posts/audience-preview", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("feed.post");
    const qy = z.object({ type: z.enum(["company", "department", "community", "members"]), ids: z.string().max(4000).optional(), source_conversation_id: z.string().max(80).optional(), file_ids: z.string().max(2000).optional() }).parse(req.query ?? {});
    const ids = (qy.ids ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    let allowed = true;
    let deniedReason: string | null = null;
    try {
      await assertAudienceAllowed(ctx, qy.type, ids);
    } catch (e) {
      allowed = false;
      deniedReason = (e as Error).message;
    }
    const aud = await audienceInfo(ctx, qy.type, ids);
    const fileIds = (qy.file_ids ?? "").split(",").filter(Boolean);
    const att = fileIds.length ? await checkAttachments(ctx, fileIds, []) : { files: [], sourceConversations: [] };
    const sources = [...new Set([...(qy.source_conversation_id ? [qy.source_conversation_id] : []), ...att.sourceConversations])];
    const expanded = await scopeCheck(ctx, aud.member_ids, sources, true);
    return sendOk(reply, { type: aud.type, ids: aud.ids, label: aud.label, count: aud.count, allowed, denied_reason: deniedReason, scope_check_required: expanded.length > 0, sources: expanded }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Tạo bài: bắt buộc đối tượng xem, nhãn phạm vi tính sẵn, kiểm tra phạm vi nguồn riêng tư, hẹn giờ. */
  app.post("/api/v1/posts", async (req, reply) =>
    withIdempotency(req, reply, "POST /posts", async () => {
      const ctx = req.ctx;
      ctx.require("feed.post");
      const body = zPostCreate.parse(req.body ?? {});
      if (body.kind === "announcement" && !ctx.has("feed.post_company")) throw new DomainError("SCOPE_DENIED", "Chỉ người có quyền đăng toàn công ty được đăng thông báo công ty");
      if (body.important && !ctx.has("feed.post_company") && !ctx.has("feed.moderate")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền đánh dấu bài quan trọng");
      const type = body.audience.type as AudienceType;
      const ids = type === "company" ? [] : [...new Set(body.audience.ids)];
      await assertAudienceAllowed(ctx, type, ids);
      const aud = await audienceInfo(ctx, type, ids);
      const att = await checkAttachments(ctx, body.file_ids, body.image_file_ids);
      const sources = [...new Set([...(body.source_conversation_id ? [body.source_conversation_id] : []), ...att.sourceConversations])];
      const expanded = await scopeCheck(ctx, aud.member_ids, sources, Boolean(body.confirm_scope));
      const event = validateEvent(body.event);
      const status = statusFor(body, ctx.now());
      const now = ctx.nowIso();
      const id = newId("post");
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO posts (id, tenant_id, author_member_id, kind, title, body, audience_type, audience_ids, audience_label, community_id, file_ids, image_file_ids, event, allow_comments, comments_closed, pinned, important, status, scheduled_at, published_at, source_conversation_id, created_at, updated_at, version, search_text)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,false,false,$15,$16,$17,$18,$19,$20,$20,1,$21)`,
          [id, ctx.tenant.id, ctx.member.id, event && body.kind === "post" ? "event" : body.kind, body.title, body.body, type, ids, aud.label, type === "community" ? ids[0] : null, body.file_ids, body.image_file_ids, event ? JSON.stringify(event) : null, body.allow_comments, Boolean(body.important), status, status === "scheduled" ? new Date(Date.parse(body.scheduled_at!)).toISOString() : null, status === "published" ? now : null, body.source_conversation_id ?? null, now, searchText(body.title, body.body)]
        );
        await attachFiles(ctx, q, id, att.files);
        await ctx.audit(q, { action: status === "draft" ? "post.draft" : status === "scheduled" ? "post.schedule" : "post.publish", object_type: "post", object_id: id, summary: `${status === "draft" ? "Lưu nháp" : status === "scheduled" ? "Hẹn giờ đăng" : "Đăng"} bài "${body.title}" cho ${aud.label} (${aud.count} người)`, after: { audience: aud.label, count: aud.count, status } });
        if (expanded.length) await ctx.audit(q, { action: "post.scope_confirmed", object_type: "post", object_id: id, summary: `Xác nhận mở rộng phạm vi nội dung từ nhóm riêng tư: ${expanded.map((e) => e.name).join(", ")}`, reason: "Người viết đã xem cảnh báo phạm vi và xác nhận", after: { sources: expanded } });
        if (status === "published") {
          await ctx.outbox(q, { aggregate_type: "post", aggregate_id: id, type: "post.published", payload: { post_id: id, audience_type: type } });
          if (type === "members") await notify(q, { tenant_id: ctx.tenant.id, member_ids: aud.member_ids, category: "mention", kind: "post.shared_with_you", title: `${ctx.member.display_name} chia sẻ bài viết với bạn`, body: body.title, link: `/feed/${id}`, object_type: "post", object_id: id, actor_member_id: ctx.member.id, at: now });
        }
      });
      if (status === "published") ctx.emit({ to: aud.member_ids, type: "post.updated", data: { id, change: "created" } });
      const view = await postViewOne(ctx, id);
      return { status: 201, body: { data: { ...view, scope_confirmed_sources: expanded }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Chi tiết bài. Ngoài phạm vi → 404 (AC07). */
  app.get("/api/v1/posts/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { post, access } = await requirePostRead(ctx, (req.params as any).id);
    const [view] = await buildPostViews(ctx, [post]);
    let moderation: unknown[] = [];
    let openReports: number | null = null;
    if (access.author || access.moderator) {
      const acts = await ctx.q<{ id: string; action: string; reason: string | null; actor_member_id: string; created_at: string }>("SELECT id, action, reason, actor_member_id, created_at FROM moderation_actions WHERE object_type = 'post' AND object_id = $1 ORDER BY created_at DESC", [post.id]);
      const people = await membersLite(ctx, acts.map((a) => a.actor_member_id));
      moderation = acts.map((a) => ({ id: a.id, action: a.action, reason: a.reason, actor: lite(people, a.actor_member_id), created_at: iso(a.created_at) }));
    }
    if (access.moderator) openReports = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM content_reports WHERE object_type = 'post' AND object_id = $1 AND status = 'open'", [post.id]))[0]?.n ?? 0;
    const myReport = (await ctx.q<{ id: string; status: string }>("SELECT id, status FROM content_reports WHERE object_type = 'post' AND object_id = $1 AND reporter_member_id = $2 ORDER BY created_at DESC LIMIT 1", [post.id, ctx.member.id]))[0] ?? null;
    return sendOk(reply, { ...view, moderation, open_reports: openReports, my_report: myReport }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Sửa bài (tác giả, expected_version). Đổi/mở rộng phạm vi kiểm tra lại quyền và nguồn riêng tư. */
  app.patch("/api/v1/posts/:id", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /posts/:id", async () => {
      const ctx = req.ctx;
      const { post } = await requirePostRead(ctx, (req.params as any).id);
      if (post.author_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ tác giả được sửa bài");
      const body = zPostPatch.parse(req.body ?? {});
      assertVersion(post.version, body.expected_version, "Bài viết");
      if (body.kind === "announcement" && !ctx.has("feed.post_company")) throw new DomainError("SCOPE_DENIED", "Chỉ người có quyền đăng toàn công ty được đăng thông báo công ty");
      if (body.important && !ctx.has("feed.post_company") && !ctx.has("feed.moderate")) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền đánh dấu bài quan trọng");
      const type = (body.audience?.type ?? post.audience_type) as AudienceType;
      const ids = body.audience ? (type === "company" ? [] : [...new Set(body.audience.ids)]) : post.audience_ids;
      const audienceChanged = Boolean(body.audience) && (type !== post.audience_type || ids.slice().sort().join(",") !== post.audience_ids.slice().sort().join(","));
      if (audienceChanged) await assertAudienceAllowed(ctx, type, ids);
      const aud = await audienceInfo(ctx, type, ids);
      const fileIds = body.file_ids ?? post.file_ids;
      const imageIds = body.image_file_ids ?? post.image_file_ids;
      const att = await checkAttachments(ctx, fileIds, imageIds);
      const sources = [...new Set([...(post.source_conversation_id ? [post.source_conversation_id] : []), ...att.sourceConversations])];
      const expanded = audienceChanged || body.file_ids || body.image_file_ids ? await scopeCheck(ctx, aud.member_ids, sources, Boolean(body.confirm_scope)) : [];
      let status = post.status;
      let publishedAt = post.published_at;
      let scheduledAt = body.scheduled_at !== undefined ? (body.scheduled_at ? new Date(Date.parse(body.scheduled_at)).toISOString() : null) : post.scheduled_at;
      if (body.status) {
        const target = body.status === "draft" ? "draft" : scheduledAt && Date.parse(scheduledAt) > ctx.now().getTime() + 60_000 ? "scheduled" : "published";
        if (target !== post.status) {
          assertTransition("post", post.status, target);
          status = target;
          if (target === "published") publishedAt = ctx.nowIso();
          if (target !== "scheduled") scheduledAt = target === "draft" ? scheduledAt : null;
        }
      }
      const event = body.event !== undefined ? validateEvent(body.event) : post.event;
      const now = ctx.nowIso();
      const next = {
        title: body.title ?? post.title,
        body: body.body ?? post.body,
        kind: body.kind ?? post.kind,
        allow_comments: body.allow_comments ?? post.allow_comments,
        important: body.important ?? post.important
      };
      await ctx.tx(async (q) => {
        const r = await q.query(
          `UPDATE posts SET title = $3, body = $4, kind = $5, audience_type = $6, audience_ids = $7, audience_label = $8, community_id = $9, file_ids = $10, image_file_ids = $11, event = $12,
             allow_comments = $13, important = $14, status = $15, scheduled_at = $16, published_at = $17, updated_at = $18, version = version + 1, search_text = $19
           WHERE id = $1 AND version = $2 RETURNING version`,
          [post.id, post.version, next.title, next.body, next.kind, type, ids, aud.label, type === "community" ? ids[0] : null, fileIds, imageIds, event ? JSON.stringify(event) : null, next.allow_comments, next.important, status, status === "scheduled" || status === "draft" ? scheduledAt : null, publishedAt, now, searchText(next.title, next.body)]
        );
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Bài viết đã thay đổi, tải lại trước khi lưu", { currentVersion: post.version + 1 });
        await attachFiles(ctx, q, post.id, att.files);
        await ctx.audit(q, { action: "post.update", object_type: "post", object_id: post.id, summary: `Sửa bài "${next.title}"${audienceChanged ? ` (đổi đối tượng: ${post.audience_label} → ${aud.label})` : ""}${status !== post.status ? ` (trạng thái ${post.status} → ${status})` : ""}`, before: { audience: post.audience_label, status: post.status }, after: { audience: aud.label, status } });
        if (expanded.length) await ctx.audit(q, { action: "post.scope_confirmed", object_type: "post", object_id: post.id, summary: `Xác nhận mở rộng phạm vi nội dung từ nhóm riêng tư: ${expanded.map((e) => e.name).join(", ")}`, reason: "Người viết đã xem cảnh báo phạm vi và xác nhận", after: { sources: expanded } });
        if (status === "published" && post.status !== "published") await ctx.outbox(q, { aggregate_type: "post", aggregate_id: post.id, aggregate_version: post.version + 1, type: "post.published", payload: { post_id: post.id, audience_type: type } });
      });
      if (status === "published") ctx.emit({ to: aud.member_ids, type: "post.updated", data: { id: post.id, change: "updated" } });
      return { status: 200, body: { data: await postViewOne(ctx, post.id), meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Phản ứng

  app.put("/api/v1/posts/:id/reaction", async (req, reply) =>
    withIdempotency(req, reply, "PUT /posts/:id/reaction", async () => {
      const ctx = req.ctx;
      const { post } = await requirePostRead(ctx, (req.params as any).id);
      if (post.status !== "published") throw new DomainError("CONFLICT", "Bài chưa được đăng hoặc đã bị ẩn");
      const body = z.strictObject({ emoji: z.enum(REACTION_KEYS) }).parse(req.body ?? {});
      await ctx.tx((q) => q.query("INSERT INTO post_reactions (tenant_id, post_id, member_id, emoji, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (post_id, member_id) DO UPDATE SET emoji = EXCLUDED.emoji, created_at = EXCLUDED.created_at", [ctx.tenant.id, post.id, ctx.member.id, body.emoji, ctx.nowIso()]));
      const v = await postViewOne(ctx, post.id);
      return { status: 200, body: { data: { reactions: v!.reactions, reactions_total: v!.reactions_total, my_reaction: v!.my_reaction }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.delete("/api/v1/posts/:id/reaction", async (req, reply) =>
    withIdempotency(req, reply, "DELETE /posts/:id/reaction", async () => {
      const ctx = req.ctx;
      const { post } = await requirePostRead(ctx, (req.params as any).id);
      await ctx.tx((q) => q.query("DELETE FROM post_reactions WHERE post_id = $1 AND member_id = $2", [post.id, ctx.member.id]));
      const v = await postViewOne(ctx, post.id);
      return { status: 200, body: { data: { reactions: v!.reactions, reactions_total: v!.reactions_total, my_reaction: v!.my_reaction }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Bình luận

  app.get("/api/v1/posts/:id/comments", async (req, reply) => {
    const ctx = req.ctx;
    const { post } = await requirePostRead(ctx, (req.params as any).id);
    const { sort } = z.object({ sort: z.enum(["latest", "oldest"]).default("latest") }).parse(req.query ?? {});
    return sendOk(reply, await commentTree(ctx, post.id, sort), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/posts/:id/comments", async (req, reply) =>
    withIdempotency(req, reply, "POST /posts/:id/comments", async () => {
      const ctx = req.ctx;
      const { post } = await requirePostRead(ctx, (req.params as any).id);
      const body = z.strictObject({ body: z.string().trim().min(1, "Nhập nội dung bình luận").max(4000), parent_id: z.string().max(80).nullable().optional() }).parse(req.body ?? {});
      if (post.status !== "published") throw new DomainError("CONFLICT", "Bài chưa được đăng hoặc đã bị ẩn");
      if (!post.allow_comments) throw new DomainError("CONFLICT", "Tác giả đã tắt bình luận cho bài này");
      if (post.comments_closed) throw new DomainError("CONFLICT", "Bình luận đã đóng theo quyết định kiểm duyệt");
      let parentId: string | null = null;
      let parentAuthor: string | null = null;
      if (body.parent_id) {
        const parent = (await ctx.q<{ id: string; post_id: string; parent_id: string | null; member_id: string; deleted_at: string | null }>("SELECT id, post_id, parent_id, member_id, deleted_at FROM post_comments WHERE id = $1", [body.parent_id]))[0];
        if (!parent || parent.post_id !== post.id || parent.deleted_at) throw new DomainError("VALIDATION_FAILED", "Bình luận gốc không hợp lệ", { fieldErrors: { parent_id: "Không tìm thấy" } });
        parentId = parent.parent_id ?? parent.id;
        parentAuthor = parent.member_id;
      }
      const audience = await audienceMemberIds(ctx, post.audience_type, post.audience_ids);
      const mentioned = parseMentions(body.body).member_ids.filter((m) => audience.includes(m) || m === post.author_member_id);
      const id = newId("pcm");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO post_comments (id, tenant_id, post_id, parent_id, member_id, body, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [id, ctx.tenant.id, post.id, parentId, ctx.member.id, body.body, now]);
        const title = post.title ?? "bài viết";
        if (post.author_member_id !== ctx.member.id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [post.author_member_id], category: "mention", kind: "post.comment", title: `${ctx.member.display_name} đã bình luận bài viết của bạn`, body: title, link: `/feed/${post.id}#${id}`, object_type: "post", object_id: post.id, actor_member_id: ctx.member.id, dedupe_key: `post_comment:${id}`, at: now });
        if (parentAuthor && parentAuthor !== ctx.member.id && parentAuthor !== post.author_member_id) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [parentAuthor], category: "mention", kind: "post.reply", title: `${ctx.member.display_name} đã trả lời bình luận của bạn`, body: title, link: `/feed/${post.id}#${id}`, object_type: "post", object_id: post.id, actor_member_id: ctx.member.id, dedupe_key: `post_reply:${id}`, at: now });
        if (mentioned.length) await notify(q, { tenant_id: ctx.tenant.id, member_ids: mentioned, category: "mention", kind: "post.mention", title: `${ctx.member.display_name} đã nhắc đến bạn trong một bình luận`, body: title, link: `/feed/${post.id}#${id}`, object_type: "post", object_id: post.id, actor_member_id: ctx.member.id, dedupe_key: `post_mention:${id}`, at: now });
        await ctx.outbox(q, { aggregate_type: "post", aggregate_id: post.id, type: "post.commented", payload: { post_id: post.id, comment_id: id, parent_id: parentId } });
      });
      ctx.emit({ to: audience, type: "post.updated", data: { id: post.id, change: "comment" } });
      const tree = await commentTree(ctx, post.id, "oldest");
      const flat = tree.items.flatMap((t) => [t, ...t.replies]);
      return { status: 201, body: { data: flat.find((c) => c.id === id) ?? { id }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Thích / bỏ thích bình luận (bật tắt). */
  app.post("/api/v1/comments/:id/like", async (req, reply) =>
    withIdempotency(req, reply, "POST /comments/:id/like", async () => {
      const ctx = req.ctx;
      const c = (await ctx.q<{ id: string; post_id: string; deleted_at: string | null }>("SELECT id, post_id, deleted_at FROM post_comments WHERE id = $1", [(req.params as any).id]))[0];
      if (!c) throw new DomainError("NOT_FOUND");
      await requirePostRead(ctx, c.post_id);
      if (c.deleted_at) throw new DomainError("CONFLICT", "Bình luận đã bị xoá");
      const liked = await ctx.tx(async (q) => {
        const del = await q.query("DELETE FROM comment_likes WHERE comment_id = $1 AND member_id = $2 RETURNING comment_id", [c.id, ctx.member.id]);
        if (del.rows.length) return false;
        await q.query("INSERT INTO comment_likes (tenant_id, comment_id, member_id, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [ctx.tenant.id, c.id, ctx.member.id, ctx.nowIso()]);
        return true;
      });
      const n = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM comment_likes WHERE comment_id = $1", [c.id]))[0]?.n ?? 0;
      return { status: 200, body: { data: { id: c.id, liked, likes: n }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------------------------------------------------------------- Lưu cá nhân

  for (const action of ["save", "unsave"] as const) {
    app.post(`/api/v1/posts/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /posts/:id/${action}`, async () => {
        const ctx = req.ctx;
        const { post } = await requirePostRead(ctx, (req.params as any).id);
        await ctx.tx((q) =>
          action === "save"
            ? q.query("INSERT INTO saved_items (tenant_id, member_id, object_type, object_id, created_at) VALUES ($1,$2,'post',$3,$4) ON CONFLICT DO NOTHING", [ctx.tenant.id, ctx.member.id, post.id, ctx.nowIso()])
            : q.query("DELETE FROM saved_items WHERE member_id = $1 AND object_type = 'post' AND object_id = $2", [ctx.member.id, post.id])
        );
        return { status: 200, body: { data: { id: post.id, saved: action === "save" }, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  // ---------------------------------------------------------------- Đăng ký sự kiện

  for (const action of ["register", "unregister"] as const) {
    app.post(`/api/v1/posts/:id/${action}`, async (req, reply) =>
      withIdempotency(req, reply, `POST /posts/:id/${action}`, async () => {
        const ctx = req.ctx;
        const { post } = await requirePostRead(ctx, (req.params as any).id);
        if (!post.event) throw new DomainError("CONFLICT", "Bài viết không có sự kiện");
        const [view] = await buildPostViews(ctx, [post]);
        if (action === "register" && !view.event!.can_register) throw new DomainError("CONFLICT", view.event!.register_disabled_reason ?? "Không đăng ký được");
        await ctx.tx(async (q) => {
          if (action === "register") await q.query("INSERT INTO post_event_registrations (tenant_id, post_id, member_id, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [ctx.tenant.id, post.id, ctx.member.id, ctx.nowIso()]);
          else await q.query("DELETE FROM post_event_registrations WHERE post_id = $1 AND member_id = $2", [post.id, ctx.member.id]);
        });
        const v = await postViewOne(ctx, post.id);
        return { status: 200, body: { data: v!.event, meta: ctx.meta() } };
      }, { required: true })
    );
  }

  // ---------------------------------------------------------------- Báo cáo, kiểm duyệt, đề nghị xem xét

  app.post("/api/v1/posts/:id/report", async (req, reply) =>
    withIdempotency(req, reply, "POST /posts/:id/report", async () => {
      const ctx = req.ctx;
      const { post } = await requirePostRead(ctx, (req.params as any).id);
      const body = z.strictObject({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500) }).parse(req.body ?? {});
      if (post.author_member_id === ctx.member.id) throw new DomainError("CONFLICT", "Không tự báo cáo bài của mình");
      const existing = (await ctx.q<{ id: string; status: string }>("SELECT id, status FROM content_reports WHERE object_type = 'post' AND object_id = $1 AND reporter_member_id = $2 AND status = 'open'", [post.id, ctx.member.id]))[0];
      if (existing) return { status: 200, body: { data: { id: existing.id, status: existing.status, duplicate: true }, meta: ctx.meta() } };
      const recipients = [...new Set([...(await moderatorIds(ctx)), ...(await communityManagerIds(ctx, post.community_id))])].filter((m) => m !== post.author_member_id);
      const id = newId("rpt");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO content_reports (id, tenant_id, object_type, object_id, reporter_member_id, reason, status, created_at) VALUES ($1,$2,'post',$3,$4,$5,'open',$6)", [id, ctx.tenant.id, post.id, ctx.member.id, body.reason, ctx.nowIso()]);
        await ctx.audit(q, { action: "post.report", object_type: "post", object_id: post.id, summary: `Báo cáo bài "${post.title ?? ""}"`, reason: body.reason });
        await notifyModerators(ctx, q, recipients, { kind: "post.reported", title: "Có báo cáo nội dung cần xem xét", body: post.title ?? undefined, link: `/feed/${post.id}`, object_id: post.id, dedupe_key: `post_report:${id}` });
      });
      return { status: 201, body: { data: { id, status: "open", duplicate: false }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/posts/:id/moderate", async (req, reply) =>
    withIdempotency(req, reply, "POST /posts/:id/moderate", async () => {
      const ctx = req.ctx;
      const { post, access } = await requirePostRead(ctx, (req.params as any).id);
      if (!access.moderator && !(await canModerate(ctx, post))) throw new DomainError("SCOPE_DENIED", "Bạn không có quyền kiểm duyệt bài viết này");
      const body = z.strictObject({ action: z.enum(["pin", "unpin", "close_comments", "open_comments", "hide", "unhide"]), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(500), expected_version: z.number().int() }).parse(req.body ?? {});
      assertVersion(post.version, body.expected_version, "Bài viết");
      const now = ctx.nowIso();
      let set = "";
      switch (body.action) {
        case "pin":
          if (post.status !== "published") throw new DomainError("CONFLICT", "Chỉ ghim được bài đã đăng");
          set = "pinned = true, pinned_at = $3";
          break;
        case "unpin":
          set = "pinned = false, pinned_at = NULL";
          break;
        case "close_comments":
          set = "comments_closed = true";
          break;
        case "open_comments":
          set = "comments_closed = false";
          break;
        case "hide":
          assertTransition("post", post.status, "hidden");
          set = "status = 'hidden', hidden_reason = $4, hidden_by = $5, pinned = false, pinned_at = NULL";
          break;
        case "unhide":
          assertTransition("post", post.status, "published");
          set = "status = 'published', hidden_reason = NULL, hidden_by = NULL";
          break;
      }
      const label = MOD_LABEL[body.action];
      await ctx.tx(async (q) => {
        const r = await q.query(`UPDATE posts SET ${set}, updated_at = $3, version = version + 1 WHERE id = $1 AND version = $2 RETURNING version`, body.action === "hide" ? [post.id, post.version, now, body.reason, ctx.member.id] : [post.id, post.version, now]);
        if (!r.rows.length) throw new DomainError("VERSION_CONFLICT", "Bài viết đã thay đổi, tải lại trước khi xử lý", { currentVersion: post.version + 1 });
        await q.query("INSERT INTO moderation_actions (id, tenant_id, object_type, object_id, action, reason, actor_member_id, created_at) VALUES ($1,$2,'post',$3,$4,$5,$6,$7)", [newId("mod"), ctx.tenant.id, post.id, body.action, body.reason, ctx.member.id, now]);
        if (body.action === "hide") await q.query("UPDATE content_reports SET status = 'resolved', resolution = $2, resolved_by = $3, resolved_at = $4 WHERE object_type = 'post' AND object_id = $1 AND status = 'open'", [post.id, `Đã ẩn bài: ${body.reason}`, ctx.member.id, now]);
        await ctx.audit(q, { action: `post.moderate.${body.action}`, object_type: "post", object_id: post.id, summary: `Kiểm duyệt: ${label} bài "${post.title ?? ""}"`, reason: body.reason, before: { status: post.status, pinned: post.pinned, comments_closed: post.comments_closed } });
        await ctx.outbox(q, { aggregate_type: "post", aggregate_id: post.id, aggregate_version: post.version + 1, type: "post.moderated", payload: { post_id: post.id, action: body.action } });
        // Người viết nhận thông báo về xử lý và có kênh đề nghị xem xét (đặc tả mục 11)
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [post.author_member_id], category: "system", kind: "post.moderated", title: `Bài viết của bạn đã được ${label}`, body: `Lý do: ${body.reason}${["hide", "close_comments"].includes(body.action) ? ". Bạn có thể gửi đề nghị xem xét trong trang bài viết." : ""}`, link: `/feed/${post.id}`, object_type: "post", object_id: post.id, actor_member_id: ctx.member.id, priority: body.action === "hide" ? "high" : "normal", dedupe_key: `post_moderated:${post.id}:${post.version + 1}`, at: now });
      });
      ctx.emit({ to: await audienceMemberIds(ctx, post.audience_type, post.audience_ids), type: "post.updated", data: { id: post.id, change: "moderated" } });
      return { status: 200, body: { data: await postViewOne(ctx, post.id), meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/posts/:id/appeal", async (req, reply) =>
    withIdempotency(req, reply, "POST /posts/:id/appeal", async () => {
      const ctx = req.ctx;
      const { post } = await requirePostRead(ctx, (req.params as any).id);
      if (post.author_member_id !== ctx.member.id) throw new DomainError("SCOPE_DENIED", "Chỉ tác giả được gửi đề nghị xem xét");
      const body = z.strictObject({ reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(1000) }).parse(req.body ?? {});
      if (post.status !== "hidden" && !post.comments_closed) throw new DomainError("CONFLICT", "Bài viết không có quyết định kiểm duyệt cần xem xét");
      const pending = (await ctx.q<{ ok: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM moderation_actions a WHERE a.object_type = 'post' AND a.object_id = $1 AND a.action = 'appeal'
           AND a.created_at >= COALESCE((SELECT max(b.created_at) FROM moderation_actions b WHERE b.object_type = 'post' AND b.object_id = $1 AND b.action IN ('hide','close_comments')), '-infinity'::timestamptz)) AS ok`,
        [post.id]
      ))[0];
      if (pending?.ok) throw new DomainError("CONFLICT", "Bạn đã gửi đề nghị xem xét, vui lòng chờ người kiểm duyệt phản hồi");
      const recipients = [...new Set([...(await moderatorIds(ctx)), ...(await communityManagerIds(ctx, post.community_id))])].filter((m) => m !== ctx.member.id);
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO moderation_actions (id, tenant_id, object_type, object_id, action, reason, actor_member_id, created_at) VALUES ($1,$2,'post',$3,'appeal',$4,$5,$6)", [newId("mod"), ctx.tenant.id, post.id, body.reason, ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "post.appeal", object_type: "post", object_id: post.id, summary: `Đề nghị xem xét lại quyết định kiểm duyệt bài "${post.title ?? ""}"`, reason: body.reason });
        await notifyModerators(ctx, q, recipients, { kind: "post.appeal", title: `${ctx.member.display_name} đề nghị xem xét lại quyết định kiểm duyệt`, body: post.title ?? undefined, link: `/feed/${post.id}`, object_id: post.id, dedupe_key: `post_appeal:${post.id}:${post.version}` });
      });
      return { status: 201, body: { data: { id: post.id, appealed: true }, meta: ctx.meta() } };
    }, { required: true })
  );
}
