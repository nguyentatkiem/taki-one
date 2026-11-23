/**
 * G5 dùng chung: đối tượng xem (nhãn phạm vi + số người), quyền đọc/kiểm duyệt bài viết, dựng PostView cho bảng tin/chi tiết.
 * Mọi hàm đọc dùng ctx.q: KHÔNG gọi bên trong ctx.tx.
 */
import { DomainError, ROLES } from "@taki/contracts";
import type { Queryable } from "@taki/db";
import { notify } from "../../lib/notify";
import { membersLite, lite, type MemberLite } from "../../lib/common";
import { audienceIncludes } from "../../lib/access";
import { iso } from "../../http";
import type { Ctx } from "../../context";

export const REACTION_KEYS = ["like", "love", "celebrate", "insightful"] as const;
export type ReactionKey = (typeof REACTION_KEYS)[number];
export type AudienceType = "company" | "department" | "community" | "members";

export interface PostRow {
  id: string;
  author_member_id: string;
  kind: string;
  title: string | null;
  body: string;
  audience_type: AudienceType;
  audience_ids: string[];
  audience_label: string;
  community_id: string | null;
  file_ids: string[];
  image_file_ids: string[];
  event: Record<string, any> | null;
  poll_id: string | null;
  recognition_id: string | null;
  allow_comments: boolean;
  comments_closed: boolean;
  pinned: boolean;
  pinned_at: string | null;
  important: boolean;
  status: string;
  scheduled_at: string | null;
  published_at: string | null;
  hidden_reason: string | null;
  hidden_by: string | null;
  source_conversation_id: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export const POST_COLS = "p.id, p.author_member_id, p.kind, p.title, p.body, p.audience_type, p.audience_ids, p.audience_label, p.community_id, p.file_ids, p.image_file_ids, p.event, p.poll_id, p.recognition_id, p.allow_comments, p.comments_closed, p.pinned, p.pinned_at, p.important, p.status, p.scheduled_at, p.published_at, p.hidden_reason, p.hidden_by, p.source_conversation_id, p.created_at, p.updated_at, p.version";

export async function loadPost(ctx: Ctx, id: string): Promise<PostRow | null> {
  return (await ctx.q<PostRow>(`SELECT ${POST_COLS} FROM posts p WHERE p.id = $1`, [id]))[0] ?? null;
}

// ---------------------------------------------------------------- Đối tượng xem

function deptLabel(name: string): string {
  return /^(Ban|Phòng)\s/i.test(name) ? name : `Phòng ${name}`;
}

/** Danh sách người thuộc đối tượng xem (thành viên đang hoạt động; khách không thuộc đối tượng công ty/phòng/cộng đồng). */
export async function audienceMemberIds(ctx: Ctx, type: AudienceType, ids: string[]): Promise<string[]> {
  switch (type) {
    case "company":
      return (await ctx.q<{ id: string }>("SELECT id FROM members WHERE kind = 'employee' AND status = 'active'")).map((r) => r.id);
    case "department":
      return (await ctx.q<{ id: string }>("SELECT id FROM members WHERE kind = 'employee' AND status = 'active' AND department_id = ANY($1)", [ids])).map((r) => r.id);
    case "community":
      return (await ctx.q<{ id: string }>("SELECT m.id FROM community_members cm JOIN members m ON m.id = cm.member_id WHERE cm.community_id = ANY($1) AND cm.status = 'active' AND m.status = 'active' AND m.kind = 'employee'", [ids])).map((r) => r.id);
    case "members":
      return (await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = ANY($1) AND status = 'active'", [ids])).map((r) => r.id);
    default:
      return [];
  }
}

/** Nhãn phạm vi hiển thị trước khi xuất bản (đặc tả mục 11) + số người. */
export async function audienceInfo(ctx: Ctx, type: AudienceType, ids: string[]): Promise<{ type: AudienceType; ids: string[]; label: string; count: number; member_ids: string[] }> {
  const members = await audienceMemberIds(ctx, type, ids);
  let label = "";
  if (type === "company") label = "Toàn công ty";
  else if (type === "department") {
    const deps = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM departments WHERE id = ANY($1) ORDER BY code", [ids]);
    label = deps.map((d) => deptLabel(d.name)).join(", ");
  } else if (type === "community") {
    const c = await ctx.q<{ name: string }>("SELECT name FROM communities WHERE id = ANY($1)", [ids]);
    label = `Cộng đồng: ${c.map((x) => x.name).join(", ")}`;
  } else label = `Danh sách ${members.length} người`;
  return { type, ids, label, count: members.length, member_ids: members };
}

/** Kiểm tra quyền chọn đối tượng xem (server, không tin tên phòng ban trình duyệt gửi lên). */
export async function assertAudienceAllowed(ctx: Ctx, type: AudienceType, ids: string[]): Promise<void> {
  if (type === "company") {
    if (!ctx.has("feed.post_company")) throw new DomainError("SCOPE_DENIED", "Bạn chưa có quyền đăng bài cho toàn công ty", { context: { missing_permission: "feed.post_company" } });
    return;
  }
  if (!ids.length) throw new DomainError("VALIDATION_FAILED", "Chọn đối tượng xem", { fieldErrors: { "audience.ids": "Bắt buộc" } });
  if (type === "department") {
    const found = await ctx.q<{ id: string }>("SELECT id FROM departments WHERE id = ANY($1)", [ids]);
    if (found.length !== new Set(ids).size) throw new DomainError("VALIDATION_FAILED", "Phòng ban không hợp lệ", { fieldErrors: { "audience.ids": "Không tìm thấy phòng ban" } });
    const outside = ids.filter((d) => d !== ctx.member.department_id);
    if (outside.length && !ctx.has("feed.post_company")) throw new DomainError("SCOPE_DENIED", "Bạn chỉ đăng được cho phòng ban của mình", { context: { department_ids: outside } });
    return;
  }
  if (type === "community") {
    if (ids.length !== 1) throw new DomainError("VALIDATION_FAILED", "Chọn một cộng đồng", { fieldErrors: { "audience.ids": "Chọn đúng một cộng đồng" } });
    const m = await ctx.q("SELECT 1 FROM community_members cm JOIN communities c ON c.id = cm.community_id WHERE cm.community_id = $1 AND cm.member_id = $2 AND cm.status = 'active' AND c.archived_at IS NULL", [ids[0], ctx.member.id]);
    if (!m.length) throw new DomainError("NOT_MEMBER", "Tham gia cộng đồng trước khi đăng bài");
    return;
  }
  if (type === "members") {
    const found = await ctx.q<{ id: string }>("SELECT id FROM members WHERE id = ANY($1) AND status = 'active' AND kind = 'employee'", [ids]);
    if (found.length !== new Set(ids).size) throw new DomainError("VALIDATION_FAILED", "Danh sách người xem có người không hợp lệ hoặc đã nghỉ việc", { fieldErrors: { "audience.ids": "Người không hợp lệ" } });
  }
}

// ---------------------------------------------------------------- Quyền bài viết

export async function isCommunityManager(ctx: Ctx, communityId: string | null): Promise<boolean> {
  if (!communityId) return false;
  return (await ctx.q("SELECT 1 FROM community_members WHERE community_id = $1 AND member_id = $2 AND role = 'manager' AND status = 'active'", [communityId, ctx.member.id])).length > 0;
}

export async function canModerate(ctx: Ctx, p: Pick<PostRow, "community_id">): Promise<boolean> {
  if (ctx.isGuest) return false;
  return ctx.has("feed.moderate") || (await isCommunityManager(ctx, p.community_id));
}

/**
 * Quyền đọc bài: tác giả; bài đã đăng và đúng đối tượng xem; người kiểm duyệt (hoặc quản lý cộng đồng) xem được bài đã ẩn để xử lý.
 * Khách không đọc bảng tin. Ngoài quyền → route trả 404 (không lộ tồn tại, AC07).
 */
export async function postAccess(ctx: Ctx, p: PostRow): Promise<{ read: boolean; moderator: boolean; author: boolean }> {
  const author = p.author_member_id === ctx.member.id;
  const moderator = await canModerate(ctx, p);
  if (author) return { read: true, moderator, author };
  if (ctx.isGuest) return { read: false, moderator: false, author };
  if (moderator && (p.status === "hidden" || p.status === "published")) return { read: true, moderator, author };
  if (p.status !== "published") return { read: false, moderator, author };
  return { read: await audienceIncludes(ctx, p.audience_type, p.audience_ids, p.community_id), moderator, author };
}

export async function requirePostRead(ctx: Ctx, id: string): Promise<{ post: PostRow; access: { read: boolean; moderator: boolean; author: boolean } }> {
  ctx.require("feed.read");
  const post = await loadPost(ctx, id);
  if (!post) throw new DomainError("NOT_FOUND");
  const access = await postAccess(ctx, post);
  if (!access.read) throw new DomainError("NOT_FOUND");
  return { post, access };
}

/** Thành viên có quyền kiểm duyệt bảng tin (để báo khi có báo cáo nội dung, đề nghị xem xét). */
export async function moderatorIds(ctx: Ctx): Promise<string[]> {
  const roles = Object.entries(ROLES).filter(([, r]) => r.permissions.includes("feed.moderate")).map(([k]) => k);
  if (!roles.length) return [];
  const rows = await ctx.q<{ member_id: string }>("SELECT ms.member_id FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.status = 'active' AND m.status = 'active' AND ms.roles && $1::text[]", [roles]);
  return rows.map((r) => r.member_id);
}

export async function communityManagerIds(ctx: Ctx, communityId: string | null): Promise<string[]> {
  if (!communityId) return [];
  return (await ctx.q<{ member_id: string }>("SELECT member_id FROM community_members WHERE community_id = $1 AND role = 'manager' AND status = 'active'", [communityId])).map((r) => r.member_id);
}

// ---------------------------------------------------------------- Dựng PostView

export interface PostView {
  id: string;
  kind: string;
  title: string | null;
  body: string;
  status: string;
  version: number;
  author: MemberLite | null;
  author_department: string | null;
  author_community_role: string | null;
  community: { id: string; name: string; color: string | null; icon: string | null } | null;
  audience: { type: AudienceType; ids: string[]; label: string; count: number };
  file_ids: string[];
  image_file_ids: string[];
  event: (Record<string, any> & { registered: boolean; registrations: number; can_register: boolean; register_disabled_reason: string | null; ended: boolean }) | null;
  poll_id: string | null;
  recognition: { id: string; to: MemberLite | null; from: MemberLite | null; contribution: string; culture_value: string; cheers: number; cheered_by_me: boolean; cheerers: MemberLite[] } | null;
  allow_comments: boolean;
  comments_closed: boolean;
  pinned: boolean;
  pinned_at: string | null;
  important: boolean;
  published_at: string | null;
  scheduled_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  hidden_reason: string | null;
  reactions: Record<ReactionKey, number>;
  reactions_total: number;
  my_reaction: ReactionKey | null;
  comments_count: number;
  saved: boolean;
  latest_comment: { id: string; member: MemberLite | null; body: string; created_at: string | null; likes: number; liked_by_me: boolean } | null;
  source_conversation_id: string | null;
  can: { edit: boolean; moderate: boolean; comment: boolean; comment_disabled_reason: string | null; report: boolean; appeal: boolean };
}

const audienceCountCache = new WeakMap<Ctx, Map<string, number>>();

async function audienceCount(ctx: Ctx, type: AudienceType, ids: string[]): Promise<number> {
  let cache = audienceCountCache.get(ctx);
  if (!cache) audienceCountCache.set(ctx, (cache = new Map()));
  const key = `${type}:${[...ids].sort().join(",")}`;
  if (!cache.has(key)) cache.set(key, (await audienceMemberIds(ctx, type, ids)).length);
  return cache.get(key)!;
}

export async function buildPostViews(ctx: Ctx, rows: PostRow[]): Promise<PostView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const me = ctx.member.id;
  const commIds = rows.map((r) => r.community_id).filter(Boolean) as string[];
  // PGlite một kết nối: truy vấn tuần tự (không Promise.all)
  const reactions = await ctx.q<{ post_id: string; emoji: ReactionKey; n: number }>("SELECT post_id, emoji, count(*)::int AS n FROM post_reactions WHERE post_id = ANY($1) GROUP BY post_id, emoji", [ids]);
  const mine = await ctx.q<{ post_id: string; emoji: ReactionKey }>("SELECT post_id, emoji FROM post_reactions WHERE post_id = ANY($1) AND member_id = $2", [ids, me]);
  const comments = await ctx.q<{ post_id: string; n: number }>("SELECT post_id, count(*)::int AS n FROM post_comments WHERE post_id = ANY($1) AND deleted_at IS NULL GROUP BY post_id", [ids]);
  const saved = await ctx.q<{ object_id: string }>("SELECT object_id FROM saved_items WHERE member_id = $1 AND object_type = 'post' AND object_id = ANY($2)", [me, ids]);
  const latest = await ctx.q<{ id: string; post_id: string; member_id: string; body: string; created_at: string; likes: number; liked: boolean }>(
    `SELECT DISTINCT ON (c.post_id) c.id, c.post_id, c.member_id, c.body, c.created_at,
            (SELECT count(*)::int FROM comment_likes l WHERE l.comment_id = c.id) AS likes,
            EXISTS (SELECT 1 FROM comment_likes l WHERE l.comment_id = c.id AND l.member_id = $2) AS liked
     FROM post_comments c WHERE c.post_id = ANY($1) AND c.deleted_at IS NULL ORDER BY c.post_id, c.created_at DESC, c.id DESC`,
    [ids, me]
  );
  const regs = await ctx.q<{ post_id: string; n: number; mine: boolean }>("SELECT post_id, count(*)::int AS n, bool_or(member_id = $2) AS mine FROM post_event_registrations WHERE post_id = ANY($1) GROUP BY post_id", [ids, me]);
  const communities = commIds.length ? await ctx.q<{ id: string; name: string; color: string | null; icon: string | null }>("SELECT id, name, color, icon FROM communities WHERE id = ANY($1)", [commIds]) : [];
  const roles = commIds.length ? await ctx.q<{ community_id: string; member_id: string; role: string }>("SELECT community_id, member_id, role FROM community_members WHERE community_id = ANY($1) AND member_id = ANY($2) AND status = 'active'", [commIds, rows.map((r) => r.author_member_id)]) : [];
  const recIds = rows.map((r) => r.recognition_id).filter(Boolean) as string[];
  const recs = recIds.length
    ? await ctx.q<{ id: string; from_member_id: string; to_member_id: string; contribution: string; culture_value: string; cheers: number; cheered: boolean; cheerers: string[] }>(
        `SELECT r.id, r.from_member_id, r.to_member_id, r.contribution, r.culture_value,
                (SELECT count(*)::int FROM recognition_cheers c WHERE c.recognition_id = r.id) AS cheers,
                EXISTS (SELECT 1 FROM recognition_cheers c WHERE c.recognition_id = r.id AND c.member_id = $2) AS cheered,
                ARRAY(SELECT c.member_id FROM recognition_cheers c WHERE c.recognition_id = r.id ORDER BY c.created_at DESC LIMIT 3) AS cheerers
         FROM recognitions r WHERE r.id = ANY($1)`,
        [recIds, me]
      )
    : [];
  const mapIds = [...rows.map((r) => r.author_member_id), ...latest.map((l) => l.member_id), ...recs.flatMap((r) => [r.from_member_id, r.to_member_id, ...r.cheerers])];
  const people = await membersLite(ctx, mapIds);
  const moderatorGlobal = ctx.has("feed.moderate");
  const myManaged = new Set((await ctx.q<{ community_id: string }>("SELECT community_id FROM community_members WHERE member_id = $1 AND role = 'manager' AND status = 'active'", [me])).map((r) => r.community_id));
  const out: PostView[] = [];
  for (const p of rows) {
    const counts = Object.fromEntries(REACTION_KEYS.map((k) => [k, 0])) as Record<ReactionKey, number>;
    for (const r of reactions) if (r.post_id === p.id) counts[r.emoji] = r.n;
    const lc = latest.find((l) => l.post_id === p.id);
    const reg = regs.find((r) => r.post_id === p.id);
    const com = communities.find((c) => c.id === p.community_id) ?? null;
    const rec = recs.find((r) => r.id === p.recognition_id);
    const author = p.author_member_id === me;
    const moderate = !ctx.isGuest && (moderatorGlobal || (p.community_id ? myManaged.has(p.community_id) : false));
    let event: PostView["event"] = null;
    if (p.event) {
      const ended = Boolean(p.event.end_at && Date.parse(p.event.end_at) < ctx.now().getTime());
      const registered = Boolean(reg?.mine);
      const reason = p.status !== "published" ? "Bài chưa được đăng" : ended ? "Sự kiện đã kết thúc" : p.event.registration_open === false ? "Sự kiện chưa mở đăng ký" : null;
      event = { ...p.event, registered, registrations: reg?.n ?? 0, can_register: !reason, register_disabled_reason: reason, ended };
    }
    const commentReason = p.status !== "published" ? "Bài chưa được đăng" : !p.allow_comments ? "Tác giả đã tắt bình luận" : p.comments_closed ? "Bình luận đã đóng theo quyết định kiểm duyệt" : null;
    const authorLite = lite(people, p.author_member_id);
    out.push({
      id: p.id,
      kind: p.kind,
      title: p.title,
      body: p.body,
      status: p.status,
      version: Number(p.version),
      author: authorLite,
      author_department: authorLite?.department_name ?? null,
      author_community_role: p.community_id ? roles.find((r) => r.community_id === p.community_id && r.member_id === p.author_member_id)?.role ?? null : null,
      community: com,
      audience: { type: p.audience_type, ids: p.audience_ids, label: p.audience_label, count: await audienceCount(ctx, p.audience_type, p.audience_ids) },
      file_ids: p.file_ids ?? [],
      image_file_ids: p.image_file_ids ?? [],
      event,
      poll_id: p.poll_id,
      recognition: rec
        ? { id: rec.id, to: lite(people, rec.to_member_id), from: lite(people, rec.from_member_id), contribution: rec.contribution, culture_value: rec.culture_value, cheers: rec.cheers, cheered_by_me: rec.cheered, cheerers: rec.cheerers.map((id) => lite(people, id)).filter(Boolean) as MemberLite[] }
        : null,
      allow_comments: p.allow_comments,
      comments_closed: p.comments_closed,
      pinned: p.pinned,
      pinned_at: iso(p.pinned_at),
      important: p.important,
      published_at: iso(p.published_at),
      scheduled_at: iso(p.scheduled_at),
      created_at: iso(p.created_at),
      updated_at: iso(p.updated_at),
      hidden_reason: author || moderate ? p.hidden_reason : null,
      reactions: counts,
      reactions_total: Object.values(counts).reduce((a, b) => a + b, 0),
      my_reaction: mine.find((m) => m.post_id === p.id)?.emoji ?? null,
      comments_count: comments.find((c) => c.post_id === p.id)?.n ?? 0,
      saved: saved.some((s) => s.object_id === p.id),
      latest_comment: lc ? { id: lc.id, member: lite(people, lc.member_id), body: lc.body, created_at: iso(lc.created_at), likes: lc.likes, liked_by_me: lc.liked } : null,
      source_conversation_id: author ? p.source_conversation_id : null,
      can: {
        edit: author,
        moderate,
        comment: !commentReason,
        comment_disabled_reason: commentReason,
        report: !author && p.status === "published",
        appeal: author && (p.status === "hidden" || p.comments_closed)
      }
    });
  }
  return out;
}

/** Báo người có quyền kiểm duyệt (trong transaction). */
export async function notifyModerators(ctx: Ctx, q: Queryable, memberIds: string[], n: { kind: string; title: string; body?: string; link: string; object_id: string; dedupe_key: string }) {
  await notify(q, { tenant_id: ctx.tenant.id, member_ids: memberIds, category: "system", kind: n.kind, title: n.title, body: n.body ?? null, link: n.link, object_type: "post", object_id: n.object_id, actor_member_id: ctx.member.id, dedupe_key: n.dedupe_key, at: ctx.nowIso() });
}

export function isoOrNull(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
