/**
 * Kiểm tra quyền đối tượng dùng chung (đặc tả mục 14, AC04, AC07, AC13). Áp cho UI, API, tìm kiếm, URL tải và trợ lý AI.
 * - Hội thoại: thành viên đang hoạt động; kênh công khai: nhân viên (không phải khách) được đọc và tham gia.
 *   Chính sách lịch sử "từ lúc tham gia": chỉ thấy tin có seq >= history_from_seq.
 *   Bị xoá khỏi nhóm: không đọc dữ liệu mới (tin có seq > seq lúc rời) qua mọi đường.
 * - CEO/Quản trị kỹ thuật không tự có quyền đọc chat riêng; truy cập điều tra chỉ qua access_grants đã duyệt, còn hạn.
 * - Tệp: chỉ người tải lên xem được khi chưa kiểm tra xong; người khác cần status = ready và quyền theo ngữ cảnh.
 * - Bài viết: đúng đối tượng xem (công ty/phòng ban/cộng đồng/danh sách); khách không đọc bảng tin.
 * Tất cả hàm đọc dùng ctx.q: KHÔNG gọi bên trong ctx.tx.
 */
import { DomainError } from "@taki/contracts";
import type { Ctx } from "../context";

export interface ConvAccess {
  conv: { id: string; kind: string; name: string | null; status: string; owner_member_id: string | null; history_policy: string; policy: Record<string, string[]>; last_seq: number; allow_guests: boolean; department_id: string | null; project_id: string | null; meeting_id: string | null; version: number };
  membership: { id: string; role: string; joined_at: string; left_at: string | null; history_from_seq: number; last_read_seq: number; notify_level: string; muted_until: string | null } | null;
  /** Được đọc nội dung (thành viên đang hoạt động, kênh công khai với nhân viên, hoặc quyền điều tra còn hạn). */
  canRead: boolean;
  /** Được gửi tin (thành viên đang hoạt động, nhóm chưa lưu trữ). */
  canPost: boolean;
  /** seq nhỏ nhất được xem. */
  minSeq: number;
  /** seq lớn nhất được xem (thành viên đã rời: seq tại thời điểm rời). null = không giới hạn. */
  maxSeq: number | null;
  role: string | null;
  via: "member" | "public" | "investigation" | "former" | null;
}

export async function conversationAccess(ctx: Ctx, conversationId: string): Promise<ConvAccess | null> {
  const conv = (await ctx.q<ConvAccess["conv"]>("SELECT id, kind, name, status, owner_member_id, history_policy, policy, last_seq::int AS last_seq, allow_guests, department_id, project_id, meeting_id, version FROM conversations WHERE id = $1", [conversationId]))[0];
  if (!conv) return null;
  const m = (await ctx.q<NonNullable<ConvAccess["membership"]> & { left_seq: number | null }>(
    "SELECT id, role, joined_at, left_at, history_from_seq::int AS history_from_seq, last_read_seq::int AS last_read_seq, notify_level, muted_until, (SELECT max(seq)::int FROM messages WHERE conversation_id = cm.conversation_id AND created_at <= cm.left_at) AS left_seq FROM conversation_members cm WHERE conversation_id = $1 AND member_id = $2",
    [conversationId, ctx.member.id]
  ))[0];
  const active = Boolean(m && !m.left_at);
  const archived = conv.status === "archived";
  if (active) return { conv, membership: m!, canRead: true, canPost: !archived, minSeq: m!.history_from_seq, maxSeq: null, role: m!.role, via: "member" };
  if (conv.kind === "public_channel" && !ctx.isGuest) return { conv, membership: m ?? null, canRead: true, canPost: false, minSeq: 1, maxSeq: null, role: null, via: "public" };
  if (await hasInvestigationGrant(ctx, conversationId)) return { conv, membership: m ?? null, canRead: true, canPost: false, minSeq: 1, maxSeq: null, role: null, via: "investigation" };
  if (m && m.left_at) return { conv, membership: m, canRead: false, canPost: false, minSeq: m.history_from_seq, maxSeq: m.left_seq ?? 0, role: null, via: "former" };
  return { conv, membership: null, canRead: false, canPost: false, minSeq: 1, maxSeq: null, role: null, via: null };
}

/** Ném NOT_FOUND khi không có quyền đọc (không lộ hội thoại tồn tại). */
export async function requireConversationRead(ctx: Ctx, conversationId: string): Promise<ConvAccess> {
  const a = await conversationAccess(ctx, conversationId);
  if (!a || !a.canRead) throw new DomainError("NOT_FOUND");
  return a;
}

export async function requireConversationPost(ctx: Ctx, conversationId: string): Promise<ConvAccess> {
  const a = await conversationAccess(ctx, conversationId);
  if (!a || (!a.canRead && a.via !== "former")) throw new DomainError("NOT_FOUND");
  if (a.via === "former") throw new DomainError("NOT_MEMBER");
  if (a.conv.status === "archived") throw new DomainError("CONFLICT", "Nhóm đã lưu trữ, chỉ đọc");
  if (!a.canPost) throw new DomainError("NOT_MEMBER", "Tham gia kênh để gửi tin");
  return a;
}

/** Quyền theo vai trò trong nhóm: policy[action] chứa vai trò được phép (owner/admin/member). */
export function groupCan(a: ConvAccess, action: "add_member" | "remove_member" | "edit_info" | "pin" | "create_card" | "announce_all" | "archive"): boolean {
  if (!a.role) return false;
  if (a.conv.kind === "dm") return action === "pin" || action === "create_card";
  const allowed = a.conv.policy?.[action] ?? (action === "pin" || action === "create_card" ? ["owner", "admin", "member"] : ["owner", "admin"]);
  return allowed.includes(a.role);
}

/** Hội thoại người dùng đọc được (để lọc tìm kiếm, tệp, AI). Kèm khoảng seq được xem. */
export async function readableConversations(ctx: Ctx): Promise<{ id: string; min_seq: number; via: string }[]> {
  const rows = await ctx.q<{ id: string; min_seq: number; via: string }>(
    `SELECT c.id, cm.history_from_seq::int AS min_seq, 'member' AS via FROM conversations c JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.member_id = $1 AND cm.left_at IS NULL
     UNION
     SELECT c.id, 1 AS min_seq, 'public' AS via FROM conversations c WHERE c.kind = 'public_channel' AND $2::boolean = false
       AND NOT EXISTS (SELECT 1 FROM conversation_members x WHERE x.conversation_id = c.id AND x.member_id = $1 AND x.left_at IS NULL)`,
    [ctx.member.id, ctx.isGuest]
  );
  const grants = await investigationTargets(ctx);
  for (const g of grants) if (!rows.some((r) => r.id === g)) rows.push({ id: g, min_seq: 1, via: "investigation" });
  return rows;
}

async function investigationTargets(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.q<{ target_ids: string[] }>("SELECT target_ids FROM access_grants WHERE requester_member_id = $1 AND status = 'approved' AND scope = 'conversation' AND starts_at <= $2 AND expires_at > $2", [ctx.member.id, ctx.nowIso()]);
  return rows.flatMap((r) => r.target_ids);
}

async function hasInvestigationGrant(ctx: Ctx, conversationId: string): Promise<boolean> {
  return (await investigationTargets(ctx)).includes(conversationId);
}

// ---------------------------------------------------------------- Công việc

export interface TaskAccessRow { id: string; project_id: string | null; assignee_member_id: string | null; reviewer_member_id: string | null; created_by: string; collaborator_ids: string[] }

/** Dự án người dùng là thành viên hoặc quản lý (và dự án công khai trong phòng/công ty). */
export async function readableProjectIds(ctx: Ctx): Promise<{ id: string; role: string }[]> {
  return ctx.q<{ id: string; role: string }>(
    `SELECT p.id, COALESCE(pm.role, 'viewer') AS role FROM projects p LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.member_id = $1
     WHERE pm.member_id IS NOT NULL OR (NOT $3::boolean AND (p.visibility = 'company' OR (p.visibility = 'department' AND p.department_id = $2)))`,
    [ctx.member.id, ctx.member.department_id, ctx.isGuest]
  );
}

/** Đoạn SQL lọc việc đọc được cho alias t. params nối tiếp. Người xem việc không đương nhiên đọc chat nguồn. */
export async function taskVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): Promise<string> {
  params.push(ctx.member.id);
  const me = `$${params.length}`;
  if (ctx.isGuest) return ` AND (${alias}.assignee_member_id = ${me} OR ${me} = ANY(${alias}.collaborator_ids) OR ${alias}.reviewer_member_id = ${me} OR ${alias}.created_by = ${me})`;
  const projects = (await readableProjectIds(ctx)).map((p) => p.id);
  params.push(projects);
  return ` AND (${alias}.assignee_member_id = ${me} OR ${me} = ANY(${alias}.collaborator_ids) OR ${alias}.reviewer_member_id = ${me} OR ${alias}.created_by = ${me} OR ${alias}.project_id = ANY($${params.length}))`;
}

export async function canReadTask(ctx: Ctx, t: TaskAccessRow): Promise<boolean> {
  const me = ctx.member.id;
  if (t.assignee_member_id === me || t.reviewer_member_id === me || t.created_by === me || (t.collaborator_ids ?? []).includes(me)) return true;
  if (ctx.isGuest || !t.project_id) return false;
  return (await readableProjectIds(ctx)).some((p) => p.id === t.project_id);
}

export async function isProjectManager(ctx: Ctx, projectId: string | null): Promise<boolean> {
  if (!projectId) return false;
  const r = await ctx.q<{ ok: boolean }>("SELECT (EXISTS (SELECT 1 FROM project_members WHERE project_id = $1 AND member_id = $2 AND role = 'manager') OR EXISTS (SELECT 1 FROM projects WHERE id = $1 AND owner_member_id = $2)) AS ok", [projectId, ctx.member.id]);
  return Boolean(r[0]?.ok);
}

// ---------------------------------------------------------------- Tài liệu

export interface DocAccess { read: boolean; edit: boolean; download: boolean; manage: boolean; via: string | null }

export async function documentAccess(ctx: Ctx, documentId: string): Promise<{ doc: any; access: DocAccess } | null> {
  const doc = (await ctx.q("SELECT * FROM documents WHERE id = $1", [documentId]))[0];
  if (!doc) return null;
  const me = ctx.member.id;
  if (doc.owner_member_id === me) return { doc, access: { read: true, edit: true, download: true, manage: true, via: "owner" } };
  const perms = await ctx.q<{ principal_type: string; principal_id: string | null; can_read: boolean; can_edit: boolean; can_download: boolean; can_manage: boolean | null }>("SELECT principal_type, principal_id, can_read, can_edit, can_download, can_manage FROM document_permissions WHERE document_id = $1 AND revoked_at IS NULL", [documentId]);
  const convIds = perms.filter((p) => p.principal_type === "conversation").map((p) => p.principal_id!);
  const projIds = perms.filter((p) => p.principal_type === "project").map((p) => p.principal_id!);
  const myConvs = convIds.length ? (await ctx.q<{ conversation_id: string }>("SELECT conversation_id FROM conversation_members WHERE member_id = $1 AND left_at IS NULL AND conversation_id = ANY($2)", [me, convIds])).map((r) => r.conversation_id) : [];
  const myProjs = projIds.length ? (await ctx.q<{ project_id: string }>("SELECT project_id FROM project_members WHERE member_id = $1 AND project_id = ANY($2)", [me, projIds])).map((r) => r.project_id) : [];
  const acc: DocAccess = { read: false, edit: false, download: false, manage: false, via: null };
  for (const p of perms) {
    const hit =
      (p.principal_type === "member" && p.principal_id === me) ||
      (p.principal_type === "department" && !ctx.isGuest && p.principal_id === ctx.member.department_id) ||
      (p.principal_type === "conversation" && myConvs.includes(p.principal_id!)) ||
      (p.principal_type === "project" && myProjs.includes(p.principal_id!)) ||
      (p.principal_type === "company" && !ctx.isGuest);
    if (!hit) continue;
    // Quyền quản lý tài liệu cấp riêng cho một thành viên (G2): đọc, sửa, tải, đổi quyền
    if (p.can_manage && p.principal_type === "member") Object.assign(acc, { read: true, edit: true, download: true, manage: true });
    acc.read ||= p.can_read;
    acc.edit ||= p.can_edit;
    acc.download ||= p.can_download && p.can_read;
    acc.via ??= p.principal_type;
  }
  if (!ctx.isGuest && (doc.visibility === "company" || (doc.visibility === "department" && doc.department_id === ctx.member.department_id))) {
    acc.read = true;
    acc.download = true;
    acc.via ??= doc.visibility;
  }
  return { doc, access: acc };
}

// ---------------------------------------------------------------- Tệp

export interface FileRow { id: string; owner_member_id: string; status: string; context_type: string; context_id: string | null; conversation_id: string | null; created_at: string; name: string; mime: string; size_bytes: string | number }

/**
 * Quyền đọc tệp: người tải lên; thành viên hội thoại chứa tệp (tin nhắn trong phạm vi lịch sử được xem);
 * tham chiếu file_refs tới đối tượng đọc được; phiên bản tài liệu đọc được; tệp đính kèm bài viết/công việc/phê duyệt/họp đọc được.
 * Người khác chỉ tải khi status = ready (AC03). Tệp bị chặn không có nút tải.
 */
export async function fileReadable(ctx: Ctx, f: FileRow): Promise<boolean> {
  if (f.owner_member_id === ctx.member.id) return true;
  if (f.status === "revoked") return false;
  // Tin nhắn chứa tệp trong hội thoại đọc được
  const msgs = await ctx.q<{ conversation_id: string; seq: number }>("SELECT conversation_id, seq::int AS seq FROM messages WHERE $1 = ANY(file_ids) AND recalled_at IS NULL LIMIT 20", [f.id]);
  for (const m of msgs) {
    const a = await conversationAccess(ctx, m.conversation_id);
    if (a?.canRead && m.seq >= a.minSeq) return true;
  }
  const refs = await ctx.q<{ target_type: string; target_id: string }>("SELECT target_type, target_id FROM file_refs WHERE file_id = $1 AND revoked_at IS NULL", [f.id]);
  const targets: { type: string; id: string }[] = [...refs.map((r) => ({ type: r.target_type, id: r.target_id }))];
  if (f.context_id) targets.push({ type: f.context_type, id: f.context_id });
  for (const t of targets) if (await objectReadable(ctx, t.type, t.id)) return true;
  const docs = await ctx.q<{ document_id: string }>("SELECT document_id FROM document_versions WHERE file_id = $1", [f.id]);
  for (const d of docs) {
    const a = await documentAccess(ctx, d.document_id);
    if (a?.access.read) return true;
  }
  return false;
}

/**
 * Được TẢI tệp (khác với được xem): tệp là phiên bản của tài liệu thì cần quyền tải của tài liệu đó
 * (người chỉ có quyền xem không tải được), trừ người tải lên.
 */
export async function fileDownloadAllowed(ctx: Ctx, f: FileRow): Promise<boolean> {
  if (f.owner_member_id === ctx.member.id) return true;
  const docs = await ctx.q<{ document_id: string }>("SELECT DISTINCT document_id FROM document_versions WHERE file_id = $1", [f.id]);
  if (!docs.length) return fileReadable(ctx, f);
  for (const d of docs) if ((await documentAccess(ctx, d.document_id))?.access.download) return true;
  return false;
}

/** Đối tượng đọc được theo loại (dùng cho tệp đính kèm, tìm kiếm, thông báo). */
export async function objectReadable(ctx: Ctx, type: string, id: string): Promise<boolean> {
  switch (type) {
    case "message": {
      const m = (await ctx.q<{ conversation_id: string; seq: number; recalled_at: string | null }>("SELECT conversation_id, seq::int AS seq, recalled_at FROM messages WHERE id = $1", [id]))[0];
      if (!m || m.recalled_at) return false;
      const a = await conversationAccess(ctx, m.conversation_id);
      return Boolean(a?.canRead && m.seq >= a.minSeq && (a.maxSeq === null || m.seq <= a.maxSeq));
    }
    case "conversation": {
      const a = await conversationAccess(ctx, id);
      return Boolean(a?.canRead);
    }
    case "task": {
      const t = (await ctx.q<TaskAccessRow>("SELECT id, project_id, assignee_member_id, reviewer_member_id, created_by, collaborator_ids FROM tasks WHERE id = $1", [id]))[0];
      return Boolean(t && (await canReadTask(ctx, t)));
    }
    case "document":
      return Boolean((await documentAccess(ctx, id))?.access.read);
    case "post":
      return postReadable(ctx, id);
    case "announcement":
      return announcementReadable(ctx, id);
    case "meeting":
      return meetingReadable(ctx, id);
    case "approval": {
      const r = (await ctx.q<{ requester_member_id: string; approver_member_ids: string[]; decided_by: string | null }>("SELECT requester_member_id, approver_member_ids, decided_by FROM approval_requests WHERE id = $1", [id]))[0];
      return Boolean(r && (r.requester_member_id === ctx.member.id || r.approver_member_ids.includes(ctx.member.id) || r.decided_by === ctx.member.id));
    }
    case "review": {
      const r = (await ctx.q<{ member_id: string; manager_member_id: string }>("SELECT member_id, manager_member_id FROM reviews WHERE id = $1", [id]))[0];
      return Boolean(r && (r.member_id === ctx.member.id || r.manager_member_id === ctx.member.id || ctx.has("review.read_all")));
    }
    case "goal": {
      const g = (await ctx.q<{ owner_member_id: string; manager_member_id: string | null }>("SELECT owner_member_id, manager_member_id FROM goals WHERE id = $1", [id]))[0];
      return Boolean(g && (g.owner_member_id === ctx.member.id || g.manager_member_id === ctx.member.id));
    }
    case "profile":
      return !ctx.isGuest;
    default:
      return false;
  }
}

/** Bài viết đọc được: tác giả; đã đăng và đúng đối tượng; khách không đọc bảng tin. */
export async function postReadable(ctx: Ctx, postId: string): Promise<boolean> {
  const p = (await ctx.q<{ author_member_id: string; status: string; audience_type: string; audience_ids: string[]; community_id: string | null }>("SELECT author_member_id, status, audience_type, audience_ids, community_id FROM posts WHERE id = $1", [postId]))[0];
  if (!p) return false;
  if (p.author_member_id === ctx.member.id) return true;
  if (ctx.isGuest) return false;
  // Bài đã ẩn: người kiểm duyệt hoặc quản lý cộng đồng của bài vẫn đọc được (để xem xét, mở tệp, xử lý đề nghị)
  if (p.status === "hidden") {
    if (ctx.has("feed.moderate")) return true;
    if (p.community_id) return (await ctx.q("SELECT 1 FROM community_members WHERE community_id = $1 AND member_id = $2 AND role = 'manager' AND status = 'active'", [p.community_id, ctx.member.id])).length > 0;
    return false;
  }
  if (p.status !== "published") return false;
  return audienceIncludes(ctx, p.audience_type, p.audience_ids, p.community_id);
}

export async function audienceIncludes(ctx: Ctx, type: string, ids: string[], communityId: string | null = null): Promise<boolean> {
  if (ctx.isGuest) return type === "members" && ids.includes(ctx.member.id);
  switch (type) {
    case "company":
      return true;
    case "department":
      return Boolean(ctx.member.department_id && ids.includes(ctx.member.department_id));
    case "members":
      return ids.includes(ctx.member.id);
    case "community": {
      const cid = communityId ?? ids[0];
      const r = await ctx.q("SELECT 1 FROM community_members WHERE community_id = $1 AND member_id = $2 AND status = 'active'", [cid, ctx.member.id]);
      return r.length > 0;
    }
    default:
      return false;
  }
}

export async function announcementReadable(ctx: Ctx, id: string): Promise<boolean> {
  const a = (await ctx.q<{ issuer_member_id: string }>("SELECT issuer_member_id FROM announcements WHERE id = $1", [id]))[0];
  if (!a) return false;
  if (a.issuer_member_id === ctx.member.id || ctx.has("announcement.manage")) return true;
  return (await ctx.q("SELECT 1 FROM announcement_recipients WHERE announcement_id = $1 AND member_id = $2", [id, ctx.member.id])).length > 0;
}

export async function meetingReadable(ctx: Ctx, id: string): Promise<boolean> {
  const r = await ctx.q("SELECT 1 FROM meetings m WHERE m.id = $1 AND (m.organizer_member_id = $2 OR EXISTS (SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = m.id AND a.member_id = $2))", [id, ctx.member.id]);
  return r.length > 0;
}

/** Quản lý trực tiếp (để xem hiệu suất/đánh giá của nhân viên mình quản lý). */
export async function directReports(ctx: Ctx): Promise<string[]> {
  return (await ctx.q<{ id: string }>("SELECT id FROM members WHERE manager_id = $1 AND status <> 'offboarded'", [ctx.member.id])).map((r) => r.id);
}
