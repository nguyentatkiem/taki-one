/**
 * G2 · Tài liệu (M08, đặc tả mục 7, 14): kho tài liệu theo quyền, xem trước, phiên bản (bản mới không làm mất bản cũ),
 * khoá khi sửa, bình luận theo phiên bản, quyền đọc/sửa/tải/quản lý, liên kết chia sẻ (nội bộ yêu cầu đăng nhập; ra ngoài
 * tắt mặc định), chia sẻ vào hội thoại bằng thẻ tài liệu.
 * Quyền đối tượng luôn đọc lại từ DB ở mỗi truy cập: thu hồi có hiệu lực ở truy cập mới; không thu hồi được bản đã tải về.
 */
import type { FastifyInstance } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { detectPromptInjection, newId, parseMentions, plainText, searchText } from "@taki/domain";
import { formatDate } from "@taki/domain/format";
import { dateStr, iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { conversationAccess, documentAccess, readableProjectIds, requireConversationPost, type DocAccess } from "../../lib/access";
import { assertVersion, lite, membersLite } from "../../lib/common";
import { registerCardResolver, type CardView } from "../../lib/cards";
import { emitCardUpdated, postCard } from "../../lib/messages";
import { notify } from "../../lib/notify";
import { extOf } from "../../lib/storage";
import { fileView } from "../files";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

export const CATEGORY_LABEL: Record<string, string> = { policy: "Quy chế, quy định", plan: "Kế hoạch", guide: "Hướng dẫn", report: "Báo cáo", brief: "Đề cương, brief", other: "Khác" };
const VISIBILITY_LABEL: Record<string, string> = { restricted: "Bị hạn chế", department: "Phòng ban", company: "Toàn công ty" };
const PRINCIPAL_TYPES = ["member", "department", "conversation", "project", "company"] as const;

export interface DocRow {
  id: string; title: string; code: string | null; category: string; owner_member_id: string; current_version_no: number; current_file_id: string | null; project_id: string | null; conversation_id: string | null;
  visibility: string; department_id: string | null; external_share_enabled: boolean; locked_by: string | null; locked_at: string | null; effective_from: string | null; valid_until: string | null; status: string;
  created_at: string; updated_at: string; version: number;
}

interface PermRow { id: string; document_id: string; principal_type: string; principal_id: string | null; can_read: boolean; can_edit: boolean; can_download: boolean; can_manage: boolean | null; granted_by: string; granted_at: string; revoked_at: string | null }

// ---------------------------------------------------------------- Quyền

/**
 * Quyền của người xem trên tài liệu: helper dùng chung documentAccess + quyền quản lý cấp riêng cho thành viên (can_manage).
 * Gọi ngoài transaction.
 */
export async function docAccess(ctx: Ctx, id: string): Promise<{ doc: DocRow; access: DocAccess } | null> {
  const r = await documentAccess(ctx, id);
  if (!r) return null;
  const access = { ...r.access };
  if (!access.manage) {
    const g = await ctx.q("SELECT 1 FROM document_permissions WHERE document_id = $1 AND revoked_at IS NULL AND can_manage = true AND principal_type = 'member' AND principal_id = $2", [id, ctx.member.id]);
    if (g.length) Object.assign(access, { read: true, edit: true, download: true, manage: true, via: access.via ?? "member" });
  }
  return { doc: r.doc as DocRow, access };
}

/** Điều kiện SQL tài liệu đọc được cho alias (dùng cho danh sách, tìm kiếm; khớp logic documentAccess). */
export function docVisibilitySql(ctx: Ctx, alias: string, params: unknown[]): string {
  params.push(ctx.member.id);
  const me = `$${params.length}`;
  params.push(ctx.isGuest);
  const guest = `$${params.length}::boolean`;
  params.push(ctx.member.department_id ?? "");
  const dept = `$${params.length}`;
  return ` AND (${alias}.owner_member_id = ${me}
    OR (NOT ${guest} AND (${alias}.visibility = 'company' OR (${alias}.visibility = 'department' AND ${alias}.department_id = ${dept})))
    OR EXISTS (SELECT 1 FROM document_permissions p WHERE p.document_id = ${alias}.id AND p.revoked_at IS NULL AND (p.can_read OR p.can_manage) AND (
      (p.principal_type = 'member' AND p.principal_id = ${me})
      OR (p.principal_type = 'department' AND NOT ${guest} AND p.principal_id = ${dept})
      OR (p.principal_type = 'company' AND NOT ${guest})
      OR (p.principal_type = 'conversation' AND EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = p.principal_id AND cm.member_id = ${me} AND cm.left_at IS NULL))
      OR (p.principal_type = 'project' AND EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.principal_id AND pm.member_id = ${me}))
    )))`;
}

/** Tính quyền cho nhiều tài liệu một lượt (danh sách, tìm kiếm). Cùng logic với documentAccess + can_manage. */
export async function batchDocAccess(ctx: Ctx, docs: DocRow[]): Promise<Map<string, DocAccess>> {
  const out = new Map<string, DocAccess>();
  if (!docs.length) return out;
  const perms = await ctx.q<PermRow>("SELECT * FROM document_permissions WHERE document_id = ANY($1) AND revoked_at IS NULL", [docs.map((d) => d.id)]);
  const convIds = [...new Set(perms.filter((p) => p.principal_type === "conversation").map((p) => p.principal_id!))];
  const projIds = [...new Set(perms.filter((p) => p.principal_type === "project").map((p) => p.principal_id!))];
  const myConvs = new Set(convIds.length ? (await ctx.q<{ conversation_id: string }>("SELECT conversation_id FROM conversation_members WHERE member_id = $1 AND left_at IS NULL AND conversation_id = ANY($2)", [ctx.member.id, convIds])).map((r) => r.conversation_id) : []);
  const myProjs = new Set(projIds.length ? (await ctx.q<{ project_id: string }>("SELECT project_id FROM project_members WHERE member_id = $1 AND project_id = ANY($2)", [ctx.member.id, projIds])).map((r) => r.project_id) : []);
  const me = ctx.member.id;
  for (const doc of docs) {
    if (doc.owner_member_id === me) { out.set(doc.id, { read: true, edit: true, download: true, manage: true, via: "owner" }); continue; }
    const acc: DocAccess = { read: false, edit: false, download: false, manage: false, via: null };
    for (const p of perms.filter((x) => x.document_id === doc.id)) {
      const hit = (p.principal_type === "member" && p.principal_id === me) || (p.principal_type === "department" && !ctx.isGuest && p.principal_id === ctx.member.department_id) || (p.principal_type === "conversation" && myConvs.has(p.principal_id!)) || (p.principal_type === "project" && myProjs.has(p.principal_id!)) || (p.principal_type === "company" && !ctx.isGuest);
      if (!hit) continue;
      acc.read ||= p.can_read;
      acc.edit ||= p.can_edit;
      acc.download ||= p.can_download && p.can_read;
      acc.via ??= p.principal_type;
      if (p.can_manage && p.principal_type === "member") Object.assign(acc, { read: true, edit: true, download: true, manage: true });
    }
    if (!ctx.isGuest && (doc.visibility === "company" || (doc.visibility === "department" && doc.department_id === ctx.member.department_id))) {
      acc.read = true;
      acc.download = true;
      acc.via ??= doc.visibility;
    }
    out.set(doc.id, acc);
  }
  return out;
}

function scopeOf(doc: DocRow, acc: DocAccess, me: string): "mine" | "shared" | "department" | "company" {
  if (doc.owner_member_id === me) return "mine";
  if (acc.via === "member" || acc.via === "conversation" || acc.via === "project") return "shared";
  if (acc.via === "department") return "department";
  return "company";
}
const SCOPE_LABEL = { mine: "Của tôi", shared: "Được chia sẻ", department: "Phòng ban", company: "Công ty" } as const;

async function requireDoc(ctx: Ctx, id: string, need: keyof Omit<DocAccess, "via"> = "read") {
  const a = await docAccess(ctx, id);
  if (!a || !a.access.read) throw new DomainError("NOT_FOUND");
  if (!a.access[need]) {
    const msg = need === "edit" ? "Bạn chỉ có quyền xem tài liệu này, không được sửa" : need === "download" ? "Bạn chỉ có quyền xem tài liệu này, không được tải xuống" : "Chỉ người quản lý tài liệu được thực hiện thao tác này";
    throw new DomainError("SCOPE_DENIED", msg, { context: { required: need } });
  }
  return a;
}

/** Tóm tắt phạm vi chia sẻ theo người xem: không lộ tên hội thoại/dự án mà người xem không tham gia. */
async function shareSummary(ctx: Ctx, doc: DocRow, manage: boolean): Promise<{ restricted: boolean; text: string; principals: { type: string; label: string }[] }> {
  const perms = await ctx.q<PermRow>("SELECT * FROM document_permissions WHERE document_id = $1 AND revoked_at IS NULL AND can_read = true ORDER BY granted_at", [doc.id]);
  const labels = await principalLabels(ctx, perms);
  const myConvs = new Set((await ctx.q<{ conversation_id: string }>("SELECT conversation_id FROM conversation_members WHERE member_id = $1 AND left_at IS NULL", [ctx.member.id])).map((r) => r.conversation_id));
  const principals: { type: string; label: string }[] = [];
  let hiddenGroups = 0;
  let people = 0;
  for (const p of perms) {
    if (p.principal_type === "member") { people++; if (manage) principals.push({ type: "member", label: labels.get(`member:${p.principal_id}`) ?? "Thành viên" }); continue; }
    if (p.principal_type === "conversation" && !manage && !myConvs.has(p.principal_id!)) { hiddenGroups++; continue; }
    principals.push({ type: p.principal_type, label: labels.get(`${p.principal_type}:${p.principal_id}`) ?? "Toàn công ty" });
  }
  if (doc.visibility === "company") return { restricted: false, text: "Mọi nhân viên trong doanh nghiệp có thể xem và tải xuống tài liệu này (cần đăng nhập).", principals };
  const dept = doc.visibility === "department" ? (await ctx.q<{ name: string }>("SELECT name FROM departments WHERE id = $1", [doc.department_id]))[0]?.name ?? "phòng ban" : null;
  const parts: string[] = [];
  if (dept) parts.push(`nhân viên phòng ${dept}`);
  for (const p of principals.filter((x) => x.type !== "member")) parts.push(p.type === "conversation" ? `thành viên nhóm ${p.label}` : p.type === "department" ? `phòng ${p.label}` : p.type === "project" ? `thành viên dự án ${p.label}` : p.label.toLowerCase());
  if (hiddenGroups) parts.push(`${hiddenGroups} nhóm khác`);
  if (people) parts.push(`${people} người được cấp riêng`);
  const who = parts.length ? parts.join(", ") : "chủ sở hữu";
  return { restricted: true, text: `Chỉ ${who} mới có thể xem tài liệu này. Quyền tải xuống theo từng người.`, principals };
}

async function principalLabels(ctx: Ctx, perms: { principal_type: string; principal_id: string | null }[]): Promise<Map<string, string>> {
  const ids = (t: string) => [...new Set(perms.filter((p) => p.principal_type === t && p.principal_id).map((p) => p.principal_id!))];
  const out = new Map<string, string>();
  const mem = ids("member");
  if (mem.length) for (const r of await ctx.q<{ id: string; full_name: string }>("SELECT id, full_name FROM members WHERE id = ANY($1)", [mem])) out.set(`member:${r.id}`, r.full_name);
  const dep = ids("department");
  if (dep.length) for (const r of await ctx.q<{ id: string; name: string }>("SELECT id, name FROM departments WHERE id = ANY($1)", [dep])) out.set(`department:${r.id}`, r.name);
  const conv = ids("conversation");
  if (conv.length) for (const r of await ctx.q<{ id: string; name: string | null; kind: string }>("SELECT id, name, kind FROM conversations WHERE id = ANY($1)", [conv])) out.set(`conversation:${r.id}`, r.name ?? (r.kind === "dm" ? "Tin nhắn riêng" : "Hội thoại"));
  const proj = ids("project");
  if (proj.length) for (const r of await ctx.q<{ id: string; name: string }>("SELECT id, name FROM projects WHERE id = ANY($1)", [proj])) out.set(`project:${r.id}`, r.name);
  out.set("company:null", "Toàn công ty");
  return out;
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function fileRow(ctx: Ctx, id: string | null) {
  if (!id) return null;
  return (await ctx.q<any>("SELECT * FROM files WHERE id = $1", [id]))[0] ?? null;
}

/** Tệp tải lên cho tài liệu: chính người dùng tải, đã hoàn tất (đang kiểm tra hoặc sẵn sàng). */
async function requireOwnUploadedFile(ctx: Ctx, fileId: string) {
  const f = await fileRow(ctx, fileId);
  if (!f || f.owner_member_id !== ctx.member.id) throw new DomainError("NOT_FOUND", "Không tìm thấy tệp đã tải lên");
  if (f.status === "blocked") throw new DomainError("FILE_BLOCKED");
  if (!["ready", "scanning"].includes(f.status)) throw new DomainError("FILE_NOT_READY", "Tệp chưa tải xong");
  return f;
}

function docSearchText(title: string, code: string | null, content: string | null, fileName: string | null) {
  return searchText(title, code, fileName, (content ?? "").slice(0, 4000));
}

// ---------------------------------------------------------------- Thẻ tài liệu trong chat

registerCardResolver("document", async (ctx, ids) => {
  const out = new Map<string, CardView | null>();
  for (const id of ids) {
    const a = await docAccess(ctx, id);
    if (!a || !a.access.read) { out.set(id, null); continue; }
    const d = a.doc;
    const v = (await ctx.q<{ created_by: string; created_at: string; note: string | null }>("SELECT created_by, created_at, note FROM document_versions WHERE document_id = $1 AND version_no = $2", [id, d.current_version_no]))[0];
    const f = await fileRow(ctx, d.current_file_id);
    const map = await membersLite(ctx, [d.owner_member_id, v?.created_by, d.locked_by]);
    const fields: CardView["fields"] = [];
    if (f) fields.push({ label: "Tệp", value: `${f.name} · ${sizeText(Number(f.size_bytes))}`, icon: "file" });
    fields.push({ label: "Cập nhật", value: `${formatDate(iso(v?.created_at ?? d.updated_at))} bởi ${lite(map, v?.created_by ?? d.owner_member_id)?.display_name ?? "N/A"}`, icon: "clock" });
    fields.push({ label: "Quyền của bạn", value: a.access.edit ? "Xem, sửa" + (a.access.download ? ", tải" : "") : a.access.download ? "Xem và tải xuống" : "Chỉ xem", icon: "users" });
    if (d.locked_by) fields.push({ label: "Đang sửa", value: lite(map, d.locked_by)?.display_name ?? "Thành viên", tone: "warning", icon: "user" });
    const actions: CardView["actions"] = [{ key: "view", label: "Xem", tone: "primary", method: "POST", endpoint: `/api/v1/documents/${id}`, href: `/documents/${id}` }];
    if (a.access.download) actions.push({ key: "download", label: "Tải", tone: "secondary", method: "POST", endpoint: `/api/v1/documents/${id}/link`, href: `/documents/${id}?action=download` });
    actions.push({ key: "versions", label: "Xem phiên bản", tone: "secondary", method: "POST", endpoint: `/api/v1/documents/${id}`, href: `/documents/${id}?tab=versions` });
    out.set(id, {
      type: "document", object_id: id, version: Number(d.version), code: d.code, title: d.title, subtitle: CATEGORY_LABEL[d.category] ?? null,
      status: d.status === "expired" ? "expired" : "active", status_label: d.status === "expired" ? "Hết hiệu lực" : `Phiên bản v${d.current_version_no}`, status_tone: d.status === "expired" ? "warning" : "info",
      owner: lite(map, d.owner_member_id), fields, notice: v?.note ? `Ghi chú phiên bản: ${plainText(v.note, 140)}` : null, actions, link: `/documents/${id}`
    });
  }
  return out;
});

function sizeText(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  return `${(b / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

// ---------------------------------------------------------------- Route

const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export async function registerDocs(app: FastifyInstance, _deps: ServerDeps) {
  /** Kho tài liệu đọc được: của tôi, được chia sẻ, phòng ban, công ty; lọc loại/người sở hữu/thời gian/tìm. */
  app.get("/api/v1/documents", async (req, reply) => {
    const ctx = req.ctx;
    const qp = z.object({
      q: z.string().max(200).optional(), scope: z.enum(["all", "mine", "shared", "department", "company"]).default("all"), category: z.enum(["policy", "plan", "guide", "report", "brief", "other"]).optional(),
      owner_id: z.string().max(80).optional(), from: zDate.optional(), to: zDate.optional(), status: z.enum(["active", "expired", "all"]).default("all"), sort: z.enum(["updated", "title", "oldest"]).default("updated"),
      cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).optional()
    }).parse(req.query ?? {});
    const params: unknown[] = [];
    let where = "d.status <> 'archived'" + docVisibilitySql(ctx, "d", params);
    if (qp.q?.trim()) {
      const words = searchText(qp.q).split(" ").filter(Boolean).map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);
      params.push(words);
      where += ` AND d.search_text LIKE ALL($${params.length}::text[])`;
    }
    if (qp.category) { params.push(qp.category); where += ` AND d.category = $${params.length}`; }
    if (qp.owner_id) { params.push(qp.owner_id); where += ` AND d.owner_member_id = $${params.length}`; }
    if (qp.status !== "all") { params.push(qp.status); where += ` AND d.status = $${params.length}`; }
    if (qp.from) { params.push(`${qp.from}T00:00:00+07:00`); where += ` AND d.updated_at >= $${params.length}::timestamptz`; }
    if (qp.to) { params.push(`${qp.to}T23:59:59.999+07:00`); where += ` AND d.updated_at <= $${params.length}::timestamptz`; }
    const rows = await ctx.q<DocRow & { v_created_by: string | null; file_name: string | null; file_size: string | null; file_mime: string | null; comments: number }>(
      `SELECT d.*, v.created_by AS v_created_by, f.name AS file_name, f.size_bytes AS file_size, f.mime AS file_mime,
              (SELECT count(*)::int FROM document_comments c WHERE c.document_id = d.id) AS comments
       FROM documents d LEFT JOIN document_versions v ON v.document_id = d.id AND v.version_no = d.current_version_no LEFT JOIN files f ON f.id = d.current_file_id
       WHERE ${where} ORDER BY d.updated_at DESC LIMIT 1000`,
      params
    );
    const accMap = await batchDocAccess(ctx, rows);
    const readable = rows.filter((r) => accMap.get(r.id)?.read);
    const counts = { all: readable.length, mine: 0, shared: 0, department: 0, company: 0 };
    for (const r of readable) counts[scopeOf(r, accMap.get(r.id)!, ctx.member.id)]++;
    let list = qp.scope === "all" ? readable : readable.filter((r) => scopeOf(r, accMap.get(r.id)!, ctx.member.id) === qp.scope);
    if (qp.sort === "title") list = [...list].sort((a, b) => a.title.localeCompare(b.title, "vi"));
    if (qp.sort === "oldest") list = [...list].reverse();
    const { items, page } = pageOf(list, qp.cursor, qp.limit ?? 30, `docs:${ctx.member.id}:${JSON.stringify({ ...qp, cursor: undefined, limit: undefined })}`);
    const map = await membersLite(ctx, items.flatMap((r) => [r.owner_member_id, r.v_created_by, r.locked_by]));
    const owners = await membersLite(ctx, [...new Set(readable.map((r) => r.owner_member_id))]);
    return sendOk(reply, {
      items: items.map((r) => {
        const acc = accMap.get(r.id)!;
        const scope = scopeOf(r, acc, ctx.member.id);
        return {
          id: r.id, title: r.title, code: r.code, category: r.category, category_label: CATEGORY_LABEL[r.category] ?? r.category, owner: lite(map, r.owner_member_id), visibility: r.visibility, visibility_label: VISIBILITY_LABEL[r.visibility],
          scope, scope_label: SCOPE_LABEL[scope], access: { read: acc.read, edit: acc.edit, download: acc.download, manage: acc.manage }, current_version_no: r.current_version_no, status: r.status,
          effective_from: dateStr(r.effective_from), valid_until: dateStr(r.valid_until), updated_at: iso(r.updated_at), updated_by: lite(map, r.v_created_by), locked_by: lite(map, r.locked_by),
          file: r.file_name ? { name: r.file_name, ext: extOf(r.file_name), size_bytes: Number(r.file_size), mime: r.file_mime } : null, comments_count: r.comments
        };
      }),
      counts,
      owners: [...owners.values()],
      categories: Object.entries(CATEGORY_LABEL).map(([key, label]) => ({ key, label }))
    }, ctx.meta({ as_of: ctx.nowIso() }), { page });
  });

  /** Chi tiết tài liệu + phiên bản đang xem (mặc định hiện tại) + danh sách phiên bản + quyền của người xem. */
  app.get("/api/v1/documents/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { version } = z.object({ version: z.coerce.number().int().min(1).optional() }).parse(req.query ?? {});
    const { doc, access } = await requireDoc(ctx, id);
    const versions = await ctx.q<{ id: string; version_no: number; file_id: string | null; note: string | null; content_text: string | null; page_count: number | null; created_by: string; created_at: string; file_name: string | null; file_size: string | null; file_status: string | null }>(
      "SELECT v.*, f.name AS file_name, f.size_bytes AS file_size, f.status AS file_status FROM document_versions v LEFT JOIN files f ON f.id = v.file_id WHERE v.document_id = $1 ORDER BY v.version_no DESC",
      [id]
    );
    const viewNo = version ?? doc.current_version_no;
    const v = versions.find((x) => x.version_no === viewNo);
    if (!v) throw new DomainError("NOT_FOUND", "Không có phiên bản này");
    const commentCounts = new Map((await ctx.q<{ version_no: number; n: number }>("SELECT version_no, count(*)::int AS n FROM document_comments WHERE document_id = $1 GROUP BY version_no", [id])).map((r) => [r.version_no, r.n]));
    const f = await fileRow(ctx, v.file_id);
    const file = f ? await fileView(ctx, f) : null;
    if (file) {
      // Quyền tải theo tài liệu (không chỉ theo tệp): chỉ xem thì không có nút tải
      file.can_download = file.can_download && access.download;
      file.can_preview = file.can_preview && access.read;
    }
    const map = await membersLite(ctx, [doc.owner_member_id, doc.locked_by, ...versions.map((x) => x.created_by)]);
    const share = await shareSummary(ctx, doc, access.manage);
    // Văn bản xem trước: nội dung trích của phiên bản; tệp văn bản thuần quét xong sau khi tạo phiên bản thì lấy bản trích của tệp
    const contentText: string | null = v.content_text ?? (f?.preview_kind === "text" && f?.status === "ready" ? f.preview_text ?? null : null);
    const flags = contentText ? detectPromptInjection(contentText) : [];
    const dept = doc.department_id ? (await ctx.q<{ id: string; name: string }>("SELECT id, name FROM departments WHERE id = $1", [doc.department_id]))[0] ?? null : null;
    const externalAllowed = Boolean(ctx.setting("external_share_allowed", false));
    return sendOk(reply, {
      document: {
        id: doc.id, title: doc.title, code: doc.code, category: doc.category, category_label: CATEGORY_LABEL[doc.category] ?? doc.category, owner: lite(map, doc.owner_member_id), department: dept,
        visibility: doc.visibility, visibility_label: VISIBILITY_LABEL[doc.visibility], status: doc.status, effective_from: dateStr(doc.effective_from), valid_until: dateStr(doc.valid_until),
        current_version_no: doc.current_version_no, version: Number(doc.version), created_at: iso(doc.created_at), updated_at: iso(doc.updated_at), conversation_id: doc.conversation_id, project_id: doc.project_id
      },
      access: { read: access.read, edit: access.edit, download: access.download, manage: access.manage, via: access.via },
      viewing: {
        version_no: v.version_no, is_current: v.version_no === doc.current_version_no, note: v.note, created_by: lite(map, v.created_by), created_at: iso(v.created_at), page_count: v.page_count,
        content_text: contentText, content_flags: flags, file
      },
      versions: versions.map((x) => ({
        version_no: x.version_no, note: x.note, created_by: lite(map, x.created_by), created_at: iso(x.created_at), is_current: x.version_no === doc.current_version_no, comments_count: commentCounts.get(x.version_no) ?? 0,
        file: x.file_name ? { name: x.file_name, ext: extOf(x.file_name), size_bytes: Number(x.file_size), status: x.file_status } : null
      })),
      comments_count: [...commentCounts.values()].reduce((a, b) => a + b, 0),
      lock: { locked_by: lite(map, doc.locked_by), locked_at: iso(doc.locked_at), mine: doc.locked_by === ctx.member.id },
      share: { ...share, visibility: doc.visibility, external_share_allowed: externalAllowed, external_share_enabled: doc.external_share_enabled, can_share_external: externalAllowed && access.manage && ctx.has("docs.share_external") },
      reasons: {
        download: access.download ? null : "Bạn chỉ có quyền xem tài liệu này",
        edit: access.edit ? null : "Bạn không có quyền sửa tài liệu này",
        manage: access.manage ? null : "Chỉ chủ sở hữu hoặc người quản lý tài liệu được đổi quyền",
        external: externalAllowed ? (ctx.has("docs.share_external") ? null : "Bạn chưa được cấp quyền chia sẻ ra ngoài") : "Chia sẻ ra ngoài đang tắt theo cấu hình doanh nghiệp"
      }
    }, ctx.meta({ as_of: iso(doc.updated_at) }));
  });

  /** URL ngắn hạn xem/tải một phiên bản: kiểm tra quyền tài liệu (đọc để xem, tải để tải) rồi cấp URL 5 phút. */
  app.post("/api/v1/documents/:id/link", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/link", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ purpose: z.enum(["preview", "download"]), version_no: z.number().int().min(1).optional(), expected_version: z.number().int().optional() }).parse(req.body ?? {});
      const { doc } = await requireDoc(ctx, id, body.purpose === "download" ? "download" : "read");
      const v = (await ctx.q<{ file_id: string | null }>("SELECT file_id FROM document_versions WHERE document_id = $1 AND version_no = $2", [id, body.version_no ?? doc.current_version_no]))[0];
      if (!v) throw new DomainError("NOT_FOUND", "Không có phiên bản này");
      const f = await fileRow(ctx, v.file_id);
      if (!f || f.status === "revoked") throw new DomainError("NOT_FOUND", "Phiên bản này không có tệp");
      if (f.status === "blocked") throw new DomainError("FILE_BLOCKED");
      if (f.status !== "ready") throw new DomainError("FILE_NOT_READY", "Tệp đang được kiểm tra an toàn, chưa xem hoặc tải được");
      const sid = newId("sgn");
      const expires = new Date(ctx.now().getTime() + 5 * 60_000).toISOString();
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO signed_urls (id, tenant_id, file_id, member_id, purpose, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [sid, ctx.tenant.id, f.id, ctx.member.id, body.purpose, expires, ctx.nowIso()]);
        if (body.purpose === "download") await ctx.audit(q, { action: "document.download", object_type: "document", object_id: id, summary: `Tải ${doc.title} (v${body.version_no ?? doc.current_version_no})` });
      });
      return { status: 200, body: { data: { url: `/api/v1/files/raw/${sid}`, expires_at: expires, purpose: body.purpose, file_name: f.name, mime: f.mime, preview_kind: f.preview_kind }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Tạo tài liệu từ tệp đã tải lên. Phạm vi mặc định bị hạn chế (chỉ chủ sở hữu); phòng ban lấy từ hồ sơ, không nhận từ client. */
  app.post("/api/v1/documents", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents", async () => {
      const ctx = req.ctx;
      ctx.require("files.use");
      const body = z.strictObject({
        file_id: z.string().max(80), title: z.string().trim().min(2).max(200).optional(), code: z.string().trim().max(40).nullable().optional(), category: z.enum(["policy", "plan", "guide", "report", "brief", "other"]).default("other"),
        visibility: z.enum(["restricted", "department", "company"]).default("restricted"), note: z.string().trim().max(300).optional(), share_conversation_id: z.string().max(80).nullable().optional(), project_id: z.string().max(80).nullable().optional()
      }).parse(req.body ?? {});
      if (ctx.isGuest && body.visibility !== "restricted") throw new DomainError("SCOPE_DENIED", "Khách chỉ tạo được tài liệu phạm vi hạn chế");
      // Tài liệu toàn công ty: chỉ vai trò được đăng nội dung toàn công ty (nhân sự, truyền thông, ban giám đốc)
      if (body.visibility === "company") ctx.requireAny("feed.post_company", "announcement.manage");
      const f = await requireOwnUploadedFile(ctx, body.file_id);
      if (body.share_conversation_id) await requireConversationPost(ctx, body.share_conversation_id);
      if (body.project_id && !(await readableProjectIds(ctx)).some((p) => p.id === body.project_id)) throw new DomainError("NOT_FOUND", "Không tìm thấy dự án");
      const id = newId("doc");
      const now = ctx.nowIso();
      const title = body.title ?? String(f.name).replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " ");
      const content = f.preview_text ?? null;
      await ctx.tx(async (q) => {
        await q.query(
          `INSERT INTO documents (id, tenant_id, title, code, category, owner_member_id, current_version_no, current_file_id, project_id, conversation_id, visibility, department_id, created_at, updated_at, version, search_text)
           VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11,$12,$12,1,$13)`,
          [id, ctx.tenant.id, title, body.code ?? null, body.category, ctx.member.id, f.id, body.project_id ?? null, body.share_conversation_id ?? null, body.visibility, ctx.member.department_id, now, docSearchText(title, body.code ?? null, content, f.name)]
        );
        await q.query("INSERT INTO document_versions (id, tenant_id, document_id, version_no, file_id, note, content_text, created_by, created_at) VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8)", [newId("dv"), ctx.tenant.id, id, f.id, body.note ?? "Phiên bản đầu", content, ctx.member.id, now]);
        await q.query("UPDATE files SET context_type = 'document', context_id = $2 WHERE id = $1 AND (context_id IS NULL OR context_type <> 'document')", [f.id, id]);
        if (body.share_conversation_id) await q.query("INSERT INTO document_permissions (id, tenant_id, document_id, principal_type, principal_id, can_read, can_edit, can_download, can_manage, granted_by, granted_at) VALUES ($1,$2,$3,'conversation',$4,true,false,true,false,$5,$6)", [newId("dp"), ctx.tenant.id, id, body.share_conversation_id, ctx.member.id, now]);
        await ctx.audit(q, { action: "document.created", object_type: "document", object_id: id, summary: `Tạo tài liệu ${title}`, after: { visibility: body.visibility, file_id: f.id } });
        await ctx.outbox(q, { aggregate_type: "document", aggregate_id: id, aggregate_version: 1, type: "document.created", payload: { document_id: id } });
      });
      return { status: 201, body: { data: { id, title, version: 1, current_version_no: 1, link: `/documents/${id}` }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Phiên bản mới: giữ nguyên bản cũ; đang bị người khác khoá → CONFLICT; lệch expected_version → VERSION_CONFLICT. */
  app.post("/api/v1/documents/:id/versions", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/versions", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ file_id: z.string().max(80), note: z.string().trim().min(3, "Nhập ghi chú phiên bản (ít nhất 3 ký tự)").max(300), expected_version: z.number().int() }).parse(req.body ?? {});
      const { doc } = await requireDoc(ctx, id, "edit");
      if (doc.locked_by && doc.locked_by !== ctx.member.id) {
        const who = (await membersLite(ctx, [doc.locked_by])).get(doc.locked_by);
        throw new DomainError("CONFLICT", `${who?.display_name ?? "Thành viên khác"} đang chỉnh sửa tài liệu này (đã khoá lúc ${formatDate(iso(doc.locked_at))}). Đợi mở khoá rồi tải lại.`, { context: { locked_by: doc.locked_by, locked_at: iso(doc.locked_at) } });
      }
      assertVersion(doc.version, body.expected_version, "Tài liệu");
      const f = await requireOwnUploadedFile(ctx, body.file_id);
      if ((await ctx.q("SELECT 1 FROM document_versions WHERE document_id = $1 AND file_id = $2", [id, f.id])).length) throw new DomainError("CONFLICT", "Tệp này đã là một phiên bản của tài liệu");
      const now = ctx.nowIso();
      const nextNo = doc.current_version_no + 1;
      const content = f.preview_text ?? null;
      const watchers = (await ctx.q<{ principal_id: string }>("SELECT principal_id FROM document_permissions WHERE document_id = $1 AND revoked_at IS NULL AND principal_type = 'member' AND (can_edit OR can_manage)", [id])).map((r) => r.principal_id);
      const result = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>(
          "UPDATE documents SET current_version_no = $2, current_file_id = $3, updated_at = $4, version = version + 1, locked_by = CASE WHEN locked_by = $5 THEN NULL ELSE locked_by END, locked_at = CASE WHEN locked_by = $5 THEN NULL ELSE locked_at END, search_text = $6 WHERE id = $1 AND version = $7 AND (locked_by IS NULL OR locked_by = $5) RETURNING version",
          [id, nextNo, f.id, now, ctx.member.id, docSearchText(doc.title, doc.code, content, f.name), body.expected_version]
        );
        if (!u.rows[0]) throw new DomainError("VERSION_CONFLICT", "Tài liệu vừa được người khác cập nhật hoặc khoá. Tải lại trước khi gửi phiên bản mới.");
        await q.query("INSERT INTO document_versions (id, tenant_id, document_id, version_no, file_id, note, content_text, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [newId("dv"), ctx.tenant.id, id, nextNo, f.id, body.note, content, ctx.member.id, now]);
        await q.query("UPDATE files SET context_type = 'document', context_id = $2 WHERE id = $1", [f.id, id]);
        await ctx.audit(q, { action: "document.version_added", object_type: "document", object_id: id, summary: `Tải phiên bản v${nextNo} của ${doc.title}`, reason: body.note });
        await ctx.outbox(q, { aggregate_type: "document", aggregate_id: id, aggregate_version: u.rows[0].version, type: "document.version_added", payload: { document_id: id, version_no: nextNo } });
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [doc.owner_member_id, ...watchers], category: "system", kind: "document.version", title: `${ctx.member.display_name} đã tải phiên bản mới: ${doc.title} (v${nextNo})`, body: plainText(body.note, 200), link: `/documents/${id}`, object_type: "document", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `document.version:${id}:${nextNo}`, at: now });
        return u.rows[0].version;
      });
      await emitCardUpdated(ctx, "document", id, Number(result));
      return { status: 201, body: { data: { id, version_no: nextNo, version: Number(result), previous_versions_kept: doc.current_version_no }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Khoá khi sửa (check-out): chỉ người có quyền sửa; người khác đang khoá → CONFLICT. Không đổi phiên bản nội dung. */
  app.post("/api/v1/documents/:id/lock", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/lock", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      z.strictObject({ expected_version: z.number().int().optional() }).parse(req.body ?? {});
      const { doc } = await requireDoc(ctx, id, "edit");
      const now = ctx.nowIso();
      const r = await ctx.tx(async (q) => {
        const u = await q.query("UPDATE documents SET locked_by = $2, locked_at = $3 WHERE id = $1 AND (locked_by IS NULL OR locked_by = $2) RETURNING id", [id, ctx.member.id, now]);
        if (u.rows[0]) await ctx.audit(q, { action: "document.locked", object_type: "document", object_id: id, summary: `Khoá để chỉnh sửa ${doc.title}` });
        return Boolean(u.rows[0]);
      });
      if (!r) {
        const cur = (await ctx.q<{ locked_by: string; locked_at: string }>("SELECT locked_by, locked_at FROM documents WHERE id = $1", [id]))[0];
        const who = (await membersLite(ctx, [cur?.locked_by])).get(cur?.locked_by ?? "");
        throw new DomainError("CONFLICT", `${who?.display_name ?? "Thành viên khác"} đang chỉnh sửa tài liệu này`, { context: { locked_by: cur?.locked_by ?? null, locked_at: iso(cur?.locked_at) } });
      }
      await emitCardUpdated(ctx, "document", id, Number(doc.version));
      return { status: 200, body: { data: { id, locked_by: ctx.member.id, locked_at: now }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mở khoá: người đang khoá, hoặc người quản lý tài liệu (bắt buộc lý do, ghi nhật ký). */
  app.post("/api/v1/documents/:id/unlock", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/unlock", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ reason: z.string().trim().max(300).optional(), expected_version: z.number().int().optional() }).parse(req.body ?? {});
      const { doc, access } = await requireDoc(ctx, id, "read");
      if (!doc.locked_by) return { status: 200, body: { data: { id, locked_by: null }, meta: ctx.meta() } };
      const mine = doc.locked_by === ctx.member.id;
      if (!mine && !access.manage) throw new DomainError("SCOPE_DENIED", "Chỉ người đang khoá hoặc người quản lý tài liệu được mở khoá");
      if (!mine && (!body.reason || body.reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Nhập lý do mở khoá thay người khác", { fieldErrors: { reason: "Ít nhất 5 ký tự" } });
      await ctx.tx(async (q) => {
        await q.query("UPDATE documents SET locked_by = NULL, locked_at = NULL WHERE id = $1 AND locked_by = $2", [id, doc.locked_by]);
        await ctx.audit(q, { action: mine ? "document.unlocked" : "document.force_unlocked", object_type: "document", object_id: id, summary: mine ? `Mở khoá ${doc.title}` : `Mở khoá thay người khác: ${doc.title}`, reason: body.reason ?? null, before: { locked_by: doc.locked_by } });
        if (!mine) await notify(q, { tenant_id: ctx.tenant.id, member_ids: [doc.locked_by!], category: "system", kind: "document.unlocked", title: `${ctx.member.display_name} đã mở khoá tài liệu ${doc.title}`, body: body.reason ?? null, link: `/documents/${id}`, object_type: "document", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `document.unlock:${id}:${ctx.nowIso()}`, at: ctx.nowIso() });
      });
      await emitCardUpdated(ctx, "document", id, Number(doc.version));
      return { status: 200, body: { data: { id, locked_by: null }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Bình luận theo phiên bản (nội dung là văn bản thuần, không HTML). */
  app.get("/api/v1/documents/:id/comments", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { version } = z.object({ version: z.coerce.number().int().min(1).optional() }).parse(req.query ?? {});
    await requireDoc(ctx, id);
    const params: unknown[] = [id];
    let where = "document_id = $1";
    if (version) { params.push(version); where += ` AND version_no = $2`; }
    const rows = await ctx.q<{ id: string; version_no: number; member_id: string; body: string; page: number | null; parent_id: string | null; created_at: string; resolved_at: string | null }>(`SELECT * FROM document_comments WHERE ${where} ORDER BY created_at ASC`, params);
    const map = await membersLite(ctx, rows.map((r) => r.member_id));
    return sendOk(reply, rows.map((r) => ({ id: r.id, version_no: r.version_no, author: lite(map, r.member_id), body: r.body, page: r.page, parent_id: r.parent_id, created_at: iso(r.created_at), resolved_at: iso(r.resolved_at), mine: r.member_id === ctx.member.id })), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/documents/:id/comments", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/comments", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ body: z.string().trim().min(1, "Nhập nội dung bình luận").max(2000), version_no: z.number().int().min(1).optional(), page: z.number().int().min(1).max(10000).nullable().optional(), parent_id: z.string().max(80).nullable().optional() }).parse(req.body ?? {});
      const { doc } = await requireDoc(ctx, id);
      const versionNo = body.version_no ?? doc.current_version_no;
      if (!(await ctx.q("SELECT 1 FROM document_versions WHERE document_id = $1 AND version_no = $2", [id, versionNo])).length) throw new DomainError("NOT_FOUND", "Không có phiên bản này");
      let parentAuthor: string | null = null;
      if (body.parent_id) {
        const p = (await ctx.q<{ member_id: string }>("SELECT member_id FROM document_comments WHERE id = $1 AND document_id = $2", [body.parent_id, id]))[0];
        if (!p) throw new DomainError("NOT_FOUND", "Không tìm thấy bình luận gốc");
        parentAuthor = p.member_id;
      }
      const cid = newId("dcm");
      const now = ctx.nowIso();
      const mentions = parseMentions(body.body).member_ids;
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO document_comments (id, tenant_id, document_id, version_no, member_id, body, page, parent_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [cid, ctx.tenant.id, id, versionNo, ctx.member.id, body.body, body.page ?? null, body.parent_id ?? null, now]);
        // Thông báo không chép nội dung đầy đủ; khi mở, quyền tài liệu được kiểm tra lại
        await notify(q, { tenant_id: ctx.tenant.id, member_ids: [doc.owner_member_id, ...(parentAuthor ? [parentAuthor] : [])].filter((m) => !mentions.includes(m)), category: "system", kind: "document.comment", title: `${ctx.member.display_name} bình luận trong ${doc.title} (v${versionNo})`, body: plainText(body.body, 140), link: `/documents/${id}?tab=comments`, object_type: "document", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `document.comment:${cid}`, at: now });
        if (mentions.length) await notify(q, { tenant_id: ctx.tenant.id, member_ids: mentions, category: "mention", kind: "mention.document", title: `${ctx.member.display_name} đã nhắc đến bạn trong tài liệu ${doc.title}`, body: plainText(body.body, 140), link: `/documents/${id}?tab=comments`, object_type: "document", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `document.mention:${cid}`, at: now });
      });
      const map = await membersLite(ctx, [ctx.member.id]);
      return { status: 201, body: { data: { id: cid, version_no: versionNo, author: lite(map, ctx.member.id), body: body.body, page: body.page ?? null, parent_id: body.parent_id ?? null, created_at: now, resolved_at: null, mine: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Danh sách quyền (chỉ người quản lý). Kèm lịch sử thu hồi gần đây. */
  app.get("/api/v1/documents/:id/permissions", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    const { doc } = await requireDoc(ctx, id, "manage");
    const rows = await ctx.q<PermRow & { revoked_by: string | null }>("SELECT * FROM document_permissions WHERE document_id = $1 ORDER BY granted_at DESC", [id]);
    const labels = await principalLabels(ctx, rows);
    const map = await membersLite(ctx, [doc.owner_member_id, ...rows.flatMap((r) => [r.granted_by, r.revoked_by])]);
    const view = (r: PermRow & { revoked_by: string | null }) => ({
      id: r.id, principal_type: r.principal_type, principal_id: r.principal_id, label: labels.get(`${r.principal_type}:${r.principal_id}`) ?? (r.principal_type === "company" ? "Toàn công ty" : "Không xác định"),
      can_read: r.can_read, can_edit: r.can_edit, can_download: r.can_download, can_manage: Boolean(r.can_manage), granted_by: lite(map, r.granted_by), granted_at: iso(r.granted_at), revoked_at: iso(r.revoked_at), revoked_by: lite(map, r.revoked_by)
    });
    return sendOk(reply, {
      document_id: id, version: Number(doc.version), visibility: doc.visibility, owner: lite(map, doc.owner_member_id),
      grants: rows.filter((r) => !r.revoked_at).map(view), history: rows.filter((r) => r.revoked_at).slice(0, 20).map(view)
    }, ctx.meta({ as_of: ctx.nowIso() }));
  });

  /** Đặt lại quyền (chỉ người quản lý). Thu hồi = đánh dấu revoked_at, có hiệu lực ở truy cập mới. Ghi nhật ký kèm lý do. */
  app.put("/api/v1/documents/:id/permissions", async (req, reply) =>
    withIdempotency(req, reply, "PUT /documents/:id/permissions", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({
        visibility: z.enum(["restricted", "department", "company"]),
        grants: z.array(z.strictObject({ principal_type: z.enum(PRINCIPAL_TYPES), principal_id: z.string().max(80).nullable().optional(), can_read: z.boolean().default(true), can_edit: z.boolean().default(false), can_download: z.boolean().default(true), can_manage: z.boolean().default(false) })).max(100),
        expected_version: z.number().int(),
        reason: z.string().trim().max(300).optional()
      }).parse(req.body ?? {});
      const { doc } = await requireDoc(ctx, id, "manage");
      assertVersion(doc.version, body.expected_version, "Tài liệu");
      if (body.visibility === "company" && doc.visibility !== "company") ctx.requireAny("feed.post_company", "announcement.manage");
      // Kiểm tra đối tượng được cấp (không tin dữ liệu client)
      const projects = new Set((await readableProjectIds(ctx)).map((p) => p.id));
      const wanted = new Map<string, { principal_type: string; principal_id: string | null; can_read: boolean; can_edit: boolean; can_download: boolean; can_manage: boolean }>();
      for (const g of body.grants) {
        const pid = g.principal_type === "company" ? null : g.principal_id ?? null;
        if (g.principal_type !== "company" && !pid) throw new DomainError("VALIDATION_FAILED", "Thiếu đối tượng được cấp quyền", { fieldErrors: { grants: "principal_id bắt buộc" } });
        if (g.principal_type === "member") {
          const m = (await ctx.q<{ status: string }>("SELECT status FROM members WHERE id = $1", [pid]))[0];
          if (!m) throw new DomainError("NOT_FOUND", "Không tìm thấy thành viên");
          if (m.status !== "active") throw new DomainError("MEMBER_INACTIVE", "Thành viên đã nghỉ việc hoặc bị khoá");
        } else if (g.principal_type === "department") {
          if (!(await ctx.q("SELECT 1 FROM departments WHERE id = $1", [pid])).length) throw new DomainError("NOT_FOUND", "Không tìm thấy phòng ban");
        } else if (g.principal_type === "conversation") {
          const a = await conversationAccess(ctx, pid!);
          if (!a?.canRead) throw new DomainError("NOT_FOUND", "Không tìm thấy hội thoại");
        } else if (g.principal_type === "project") {
          if (!projects.has(pid!)) throw new DomainError("NOT_FOUND", "Không tìm thấy dự án");
        }
        if (g.principal_type === "member" && pid === doc.owner_member_id) continue;
        const read = g.can_read || g.can_edit || g.can_manage;
        wanted.set(`${g.principal_type}:${pid}`, { principal_type: g.principal_type, principal_id: pid, can_read: read, can_edit: g.can_edit || g.can_manage, can_download: read && (g.can_download || g.can_manage), can_manage: g.principal_type === "member" && g.can_manage });
      }
      const existing = await ctx.q<PermRow>("SELECT * FROM document_permissions WHERE document_id = $1 AND revoked_at IS NULL", [id]);
      const same = (a: PermRow, b: { can_read: boolean; can_edit: boolean; can_download: boolean; can_manage: boolean }) => a.can_read === b.can_read && a.can_edit === b.can_edit && a.can_download === b.can_download && Boolean(a.can_manage) === b.can_manage;
      const toRevoke = existing.filter((e) => { const w = wanted.get(`${e.principal_type}:${e.principal_id}`); return !w || !same(e, w); });
      const toAdd = [...wanted.values()].filter((w) => { const e = existing.find((x) => `${x.principal_type}:${x.principal_id}` === `${w.principal_type}:${w.principal_id}`); return !e || !same(e, w); });
      const newMembers = toAdd.filter((w) => w.principal_type === "member" && !existing.some((e) => e.principal_type === "member" && e.principal_id === w.principal_id)).map((w) => w.principal_id!);
      const now = ctx.nowIso();
      const version = await ctx.tx(async (q) => {
        const u = await q.query<{ version: number }>("UPDATE documents SET visibility = $2, department_id = COALESCE(department_id, $3), updated_at = updated_at, version = version + 1 WHERE id = $1 AND version = $4 RETURNING version", [id, body.visibility, ctx.member.department_id, body.expected_version]);
        if (!u.rows[0]) throw new DomainError("VERSION_CONFLICT", "Quyền tài liệu vừa được người khác thay đổi. Tải lại trước khi lưu.");
        if (toRevoke.length) await q.query("UPDATE document_permissions SET revoked_at = $2, revoked_by = $3 WHERE id = ANY($1)", [toRevoke.map((r) => r.id), now, ctx.member.id]);
        for (const w of toAdd) await q.query("INSERT INTO document_permissions (id, tenant_id, document_id, principal_type, principal_id, can_read, can_edit, can_download, can_manage, granted_by, granted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [newId("dp"), ctx.tenant.id, id, w.principal_type, w.principal_id, w.can_read, w.can_edit, w.can_download, w.can_manage, ctx.member.id, now]);
        await ctx.audit(q, { action: "document.permissions_changed", object_type: "document", object_id: id, summary: `Đổi quyền ${doc.title}: thêm ${toAdd.length}, thu hồi ${toRevoke.length}${doc.visibility !== body.visibility ? `, phạm vi ${VISIBILITY_LABEL[doc.visibility]} → ${VISIBILITY_LABEL[body.visibility]}` : ""}`, reason: body.reason ?? null, before: { visibility: doc.visibility, grants: existing.map((e) => ({ t: e.principal_type, id: e.principal_id, r: e.can_read, e: e.can_edit, d: e.can_download, m: Boolean(e.can_manage) })) }, after: { visibility: body.visibility, grants: [...wanted.values()] } });
        await ctx.outbox(q, { aggregate_type: "document", aggregate_id: id, aggregate_version: u.rows[0].version, type: "document.permissions_changed", payload: { document_id: id, added: toAdd.length, revoked: toRevoke.length } });
        if (newMembers.length) await notify(q, { tenant_id: ctx.tenant.id, member_ids: newMembers, category: "system", kind: "document.shared", title: `${ctx.member.display_name} đã chia sẻ tài liệu ${doc.title}`, body: null, link: `/documents/${id}`, object_type: "document", object_id: id, actor_member_id: ctx.member.id, dedupe_key: `document.shared:${id}:${now}`, at: now });
        return u.rows[0].version;
      });
      await emitCardUpdated(ctx, "document", id, Number(version));
      return { status: 200, body: { data: { id, version: Number(version), visibility: body.visibility, added: toAdd.length, revoked: toRevoke.length, note: "Thu hồi có hiệu lực ở lần truy cập mới; không thu hồi được bản người khác đã tải về." }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Liên kết chia sẻ: nội bộ (yêu cầu đăng nhập + quyền tài liệu) hoặc ra ngoài (tắt mặc định; cần quyền, đối tượng, hạn dùng, nhật ký). */
  app.post("/api/v1/documents/:id/share-links", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/share-links", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ scope: z.enum(["internal", "external"]), audience: z.string().trim().max(200).optional(), expires_at: z.string().datetime({ offset: true }).optional(), reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
      const { doc, access } = await requireDoc(ctx, id, "read");
      const now = ctx.now();
      if (body.scope === "external") {
        if (!ctx.setting("external_share_allowed", false)) throw new DomainError("CAPABILITY_UNAVAILABLE", "Chia sẻ ra ngoài đang tắt theo cấu hình doanh nghiệp");
        ctx.require("docs.share_external");
        if (!access.manage) throw new DomainError("SCOPE_DENIED", "Chỉ người quản lý tài liệu được tạo liên kết ra ngoài");
        const fe: Record<string, string> = {};
        if (!body.audience || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.audience)) fe.audience = "Nhập email người nhận bên ngoài";
        if (!body.expires_at) fe.expires_at = "Bắt buộc có hạn dùng";
        else if (Date.parse(body.expires_at) <= now.getTime() || Date.parse(body.expires_at) > now.getTime() + 30 * 86_400_000) fe.expires_at = "Hạn dùng trong 30 ngày tới";
        if (!body.reason || body.reason.length < 5) fe.reason = "Nhập lý do chia sẻ ra ngoài";
        if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Thiếu thông tin chia sẻ ra ngoài", { fieldErrors: fe });
      } else if (body.expires_at && Date.parse(body.expires_at) <= now.getTime()) throw new DomainError("VALIDATION_FAILED", "Hạn dùng phải sau thời điểm hiện tại", { fieldErrors: { expires_at: "Không hợp lệ" } });
      const token = randomBytes(24).toString("base64url");
      const lid = newId("shl");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO share_links (id, tenant_id, document_id, scope, audience, token_hash, expires_at, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [lid, ctx.tenant.id, id, body.scope, body.audience ?? (body.scope === "internal" ? "Thành viên có quyền trong doanh nghiệp" : null), tokenHash(token), body.expires_at ?? null, ctx.member.id, ctx.nowIso()]);
        if (body.scope === "external") await q.query("UPDATE documents SET external_share_enabled = true WHERE id = $1", [id]);
        await ctx.audit(q, { action: body.scope === "external" ? "document.share_external" : "document.share_internal", object_type: "document", object_id: id, summary: body.scope === "external" ? `Tạo liên kết ra ngoài cho ${body.audience}, hạn ${body.expires_at}` : `Tạo liên kết nội bộ cho ${doc.title}`, reason: body.reason ?? null });
      });
      const url = body.scope === "internal" ? `/documents/${id}?link=${token}` : `/share/${token}`;
      return { status: 201, body: { data: { id: lid, scope: body.scope, url, expires_at: body.expires_at ?? null, requires_login: body.scope === "internal", note: body.scope === "internal" ? "Người mở cần đăng nhập và có quyền đọc tài liệu" : "Chỉ hiển thị một lần; liên kết có hạn và được ghi nhật ký" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.get("/api/v1/documents/:id/share-links", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = req.params as { id: string };
    await requireDoc(ctx, id, "manage");
    const rows = await ctx.q<{ id: string; scope: string; audience: string | null; expires_at: string | null; created_by: string; created_at: string; revoked_at: string | null; access_count: number }>("SELECT id, scope, audience, expires_at, created_by, created_at, revoked_at, access_count FROM share_links WHERE document_id = $1 ORDER BY created_at DESC", [id]);
    const map = await membersLite(ctx, rows.map((r) => r.created_by));
    return sendOk(reply, rows.map((r) => ({ id: r.id, scope: r.scope, audience: r.audience, expires_at: iso(r.expires_at), created_by: lite(map, r.created_by), created_at: iso(r.created_at), revoked_at: iso(r.revoked_at), access_count: r.access_count, active: !r.revoked_at && (!r.expires_at || Date.parse(iso(r.expires_at)!) > ctx.now().getTime()) })), ctx.meta());
  });

  app.post("/api/v1/documents/:id/share-links/:linkId/revoke", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/share-links/:linkId/revoke", async () => {
      const ctx = req.ctx;
      const { id, linkId } = req.params as { id: string; linkId: string };
      const { access } = await requireDoc(ctx, id, "read");
      const l = (await ctx.q<{ id: string; created_by: string; revoked_at: string | null; scope: string }>("SELECT id, created_by, revoked_at, scope FROM share_links WHERE id = $1 AND document_id = $2", [linkId, id]))[0];
      if (!l) throw new DomainError("NOT_FOUND");
      if (l.created_by !== ctx.member.id && !access.manage) throw new DomainError("SCOPE_DENIED", "Chỉ người tạo hoặc người quản lý tài liệu được thu hồi liên kết");
      await ctx.tx(async (q) => {
        await q.query("UPDATE share_links SET revoked_at = COALESCE(revoked_at, $2) WHERE id = $1", [linkId, ctx.nowIso()]);
        if (l.scope === "external") await q.query("UPDATE documents SET external_share_enabled = EXISTS (SELECT 1 FROM share_links WHERE document_id = $1 AND scope = 'external' AND revoked_at IS NULL) WHERE id = $1", [id]);
        await ctx.audit(q, { action: "document.share_link_revoked", object_type: "document", object_id: id, summary: `Thu hồi liên kết chia sẻ ${linkId}` });
      });
      return { status: 200, body: { data: { id: linkId, revoked: true }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Mở liên kết nội bộ: yêu cầu đăng nhập và quyền đọc tài liệu (liên kết không tự cấp quyền). */
  app.get("/api/v1/share-links/:token", async (req, reply) => {
    const ctx = req.ctx;
    const { token } = req.params as { token: string };
    const l = (await ctx.q<{ id: string; document_id: string; scope: string; expires_at: string | null; revoked_at: string | null }>("SELECT id, document_id, scope, expires_at, revoked_at FROM share_links WHERE token_hash = $1", [tokenHash(token)]))[0];
    if (!l || l.scope !== "internal" || l.revoked_at || (l.expires_at && Date.parse(iso(l.expires_at)!) <= ctx.now().getTime())) throw new DomainError("NOT_FOUND", "Liên kết đã hết hạn, bị thu hồi hoặc không hợp lệ");
    await requireDoc(ctx, l.document_id);
    await ctx.tx((q) => q.query("UPDATE share_links SET access_count = access_count + 1 WHERE id = $1", [l.id]));
    return sendOk(reply, { document_id: l.document_id, link: `/documents/${l.document_id}` }, ctx.meta());
  });

  /**
   * Chia sẻ vào hội thoại: phát thẻ tài liệu. Chỉ người quản lý tài liệu mới thêm quyền đọc cho hội thoại;
   * người khác chia sẻ thì thành viên chưa được cấp quyền thấy thẻ "không có quyền".
   */
  app.post("/api/v1/documents/:id/share-to-conversation", async (req, reply) =>
    withIdempotency(req, reply, "POST /documents/:id/share-to-conversation", async () => {
      const ctx = req.ctx;
      const { id } = req.params as { id: string };
      const body = z.strictObject({ conversation_id: z.string().max(80), note: z.string().trim().max(500).optional(), allow_download: z.boolean().default(true) }).parse(req.body ?? {});
      const { doc, access } = await requireDoc(ctx, id, "read");
      await requireConversationPost(ctx, body.conversation_id);
      const already = (await ctx.q("SELECT 1 FROM document_permissions WHERE document_id = $1 AND principal_type = 'conversation' AND principal_id = $2 AND revoked_at IS NULL AND can_read", [id, body.conversation_id])).length > 0;
      const grant = access.manage && !already && doc.visibility !== "company";
      const now = ctx.nowIso();
      const msg = await ctx.tx(async (q) => {
        if (grant) await q.query("INSERT INTO document_permissions (id, tenant_id, document_id, principal_type, principal_id, can_read, can_edit, can_download, can_manage, granted_by, granted_at) VALUES ($1,$2,$3,'conversation',$4,true,false,$5,false,$6,$7)", [newId("dp"), ctx.tenant.id, id, body.conversation_id, body.allow_download, ctx.member.id, now]);
        const m = await postCard(ctx, q, body.conversation_id, { type: "document", object_id: id, version: Number(doc.version), body: body.note ?? "" });
        await ctx.audit(q, { action: "document.shared_to_conversation", object_type: "document", object_id: id, summary: `Chia sẻ ${doc.title} vào hội thoại${grant ? " (cấp quyền đọc cho thành viên hội thoại)" : " (không cấp thêm quyền)"}`, after: { conversation_id: body.conversation_id, granted: grant } });
        await ctx.outbox(q, { aggregate_type: "document", aggregate_id: id, aggregate_version: Number(doc.version), type: "document.shared", payload: { document_id: id, conversation_id: body.conversation_id, granted: grant } });
        return m;
      });
      return {
        status: 201,
        body: {
          data: { message_id: msg.id, conversation_id: body.conversation_id, granted_read: grant || already || doc.visibility === "company", notice: grant ? "Đã cấp quyền đọc cho thành viên hội thoại" : already || doc.visibility === "company" ? "Thành viên hội thoại đã có quyền đọc" : "Bạn không quản lý tài liệu này: người chưa được cấp quyền sẽ thấy thẻ không có quyền xem" },
          meta: ctx.meta()
        }
      };
    }, { required: true })
  );
}
