/**
 * G2 · Tìm kiếm toàn cục (M09, đặc tả mục 15, AC04): Tin nhắn, Tệp (gồm tài liệu), Người, Bài viết, Công việc.
 * Quyền áp TRƯỚC khi đếm và trả kết quả:
 * - Tin nhắn: chỉ hội thoại đọc được (readableConversations), seq >= history_from_seq, chưa thu hồi. Thành viên bị xoá khỏi
 *   nhóm không còn trong danh sách nên không tìm được tin mới (AC04).
 * - Tệp: fileReadable; tài liệu: cùng điều kiện với documentAccess.
 * - Bài viết: postReadable. Công việc: taskVisibilitySql. Người: chỉ nhân viên.
 * - Khách: 403 với Người/Bài viết; chỉ tìm trong hội thoại, công việc, tệp của mình. Số đếm từng tab chỉ trên kết quả đã lọc.
 * Không dấu/có dấu: so khớp trên search_text đã bỏ dấu.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { fold, plainText, snippet } from "@taki/domain";
import { hashPayload } from "@taki/domain/hash";
import { iso, pageOf, sendOk } from "../../http";
import { conversationAccess, fileReadable, postReadable, readableConversations, taskVisibilitySql } from "../../lib/access";
import { lite, membersLite, type MemberLite } from "../../lib/common";
import { extOf } from "../../lib/storage";
import { batchDocAccess, CATEGORY_LABEL, docVisibilitySql, type DocRow } from "./g2-docs";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

export type SearchTab = "messages" | "files" | "people" | "posts" | "tasks";
const TABS: SearchTab[] = ["messages", "files", "people", "posts", "tasks"];
/** Giới hạn ứng viên mỗi loại trước khi lọc quyền (bảo vệ thời gian phản hồi). */
const CAP = 300;

export interface SearchItem {
  type: "message" | "file" | "document" | "person" | "post" | "task";
  tab: SearchTab;
  id: string;
  title: string;
  title_highlights: [number, number][];
  snippet: { text: string; highlights: [number, number][] };
  source: { kind: string; id: string | null; label: string } | null;
  actor: MemberLite | null;
  at: string | null;
  link: string | null;
  meta: Record<string, unknown>;
  score: number;
}

function likePatterns(words: string[]): string[] {
  return words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);
}

function relevance(title: string, body: string, q: string, words: string[], at: string | null, now: number): number {
  const ft = fold(title);
  const fb = fold(body);
  const fq = fold(q);
  let s = 0;
  if (fq && ft.includes(fq)) s += 8;
  if (fq && fb.includes(fq)) s += 5;
  for (const w of words) {
    if (ft.includes(w)) s += 2;
    if (fb.includes(w)) s += 1;
  }
  if (at) s += Math.max(0, 1 - (now - Date.parse(at)) / (90 * 86_400_000));
  return s;
}

function hl(text: string, q: string): [number, number][] {
  // Tiêu đề ngắn: tô sáng trên toàn chuỗi (radius đủ lớn để không cắt)
  const s = snippet(text, q, 400);
  return s.text === text ? s.highlights : [];
}

interface Range { from: string | null; to: string | null }

function dateRange(from?: string, to?: string): Range {
  return { from: from ? `${from}T00:00:00+07:00` : null, to: to ? `${to}T23:59:59.999+07:00` : null };
}

function addRange(col: string, r: Range, params: unknown[]): string {
  let s = "";
  if (r.from) { params.push(r.from); s += ` AND ${col} >= $${params.length}::timestamptz`; }
  if (r.to) { params.push(r.to); s += ` AND ${col} <= $${params.length}::timestamptz`; }
  return s;
}

async function searchMessages(ctx: Ctx, q: string, words: string[], r: Range, convFilter: string | null): Promise<SearchItem[]> {
  let readable = await readableConversations(ctx);
  if (convFilter) readable = readable.filter((c) => c.id === convFilter);
  if (!readable.length) return [];
  const params: unknown[] = [readable.map((c) => c.id), readable.map((c) => c.min_seq), likePatterns(words)];
  const where = `m.recalled_at IS NULL AND m.kind <> 'system' AND m.search_text LIKE ALL($3::text[])` + addRange("m.created_at", r, params);
  const rows = await ctx.q<{ id: string; conversation_id: string; seq: number; sender_member_id: string | null; body: string; created_at: string; thread_root_id: string | null; kind: string; card_type: string | null }>(
    `SELECT m.id, m.conversation_id, m.seq::int AS seq, m.sender_member_id, m.body, m.created_at, m.thread_root_id, m.kind, m.card_type
     FROM messages m JOIN unnest($1::text[], $2::int[]) AS r(cid, min_seq) ON r.cid = m.conversation_id AND m.seq >= r.min_seq
     WHERE ${where} ORDER BY m.created_at DESC LIMIT ${CAP}`,
    params
  );
  if (!rows.length) return [];
  const convIds = [...new Set(rows.map((x) => x.conversation_id))];
  const convs = new Map((await ctx.q<{ id: string; kind: string; name: string | null }>("SELECT id, kind, name FROM conversations WHERE id = ANY($1)", [convIds])).map((c) => [c.id, c]));
  const dmIds = convIds.filter((id) => convs.get(id)?.kind === "dm");
  const dmOther = new Map((dmIds.length ? await ctx.q<{ conversation_id: string; member_id: string }>("SELECT conversation_id, member_id FROM conversation_members WHERE conversation_id = ANY($1) AND member_id <> $2", [dmIds, ctx.member.id]) : []).map((x) => [x.conversation_id, x.member_id]));
  const map = await membersLite(ctx, [...rows.map((x) => x.sender_member_id), ...dmOther.values()]);
  const now = ctx.now().getTime();
  return rows.map((m) => {
    const c = convs.get(m.conversation_id);
    const label = !c ? "Hội thoại" : c.kind === "dm" ? `Tin nhắn riêng với ${lite(map, dmOther.get(c.id))?.display_name ?? "đồng nghiệp"}` : c.kind === "group" ? `trong nhóm ${c.name}` : c.kind === "meeting" ? `trong cuộc họp ${c.name ?? ""}`.trim() : `trong kênh ${c.name}`;
    const text = plainText(m.body, 5000);
    const sender = lite(map, m.sender_member_id);
    const title = sender?.display_name ?? c?.name ?? "Tin nhắn";
    return {
      type: "message", tab: "messages", id: m.id, title, title_highlights: [], snippet: snippet(text, q), source: { kind: c?.kind ?? "conversation", id: m.conversation_id, label }, actor: sender, at: iso(m.created_at),
      link: `/chat/${m.conversation_id}?focus=${m.id}${m.thread_root_id ? `&thread=${m.thread_root_id}` : ""}`, meta: { conversation_id: m.conversation_id, seq: m.seq, thread_root_id: m.thread_root_id, conversation_name: c?.name ?? null },
      score: relevance("", text, q, words, iso(m.created_at), now)
    } satisfies SearchItem;
  });
}

async function searchFiles(ctx: Ctx, q: string, words: string[], r: Range, convFilter: string | null): Promise<SearchItem[]> {
  const now = ctx.now().getTime();
  // Tệp (không gồm tệp phiên bản tài liệu: tài liệu được trả riêng bên dưới)
  const params: unknown[] = [likePatterns(words), ctx.member.id];
  let where = `f.search_text LIKE ALL($1::text[]) AND f.context_type <> 'document' AND f.status <> 'revoked' AND (f.status = 'ready' OR f.owner_member_id = $2)` + addRange("f.created_at", r, params);
  if (convFilter) { params.push(convFilter); where += ` AND f.conversation_id = $${params.length}`; }
  const files = await ctx.q<any>(`SELECT f.* FROM files f WHERE ${where} ORDER BY f.created_at DESC LIMIT ${CAP}`, params);
  const readableFiles: any[] = [];
  for (const f of files) if (await fileReadable(ctx, f)) readableFiles.push(f);
  const convIds = [...new Set(readableFiles.map((f) => f.conversation_id).filter(Boolean))];
  const convs = new Map((convIds.length ? await ctx.q<{ id: string; kind: string; name: string | null }>("SELECT id, kind, name FROM conversations WHERE id = ANY($1)", [convIds]) : []).map((c) => [c.id, c]));
  // Tài liệu đọc được
  const dp: unknown[] = [likePatterns(words)];
  let dwhere = `d.status <> 'archived' AND d.search_text LIKE ALL($1::text[])` + docVisibilitySql(ctx, "d", dp) + addRange("d.updated_at", r, dp);
  if (convFilter) { dp.push(convFilter); dwhere += ` AND (d.conversation_id = $${dp.length} OR EXISTS (SELECT 1 FROM document_permissions x WHERE x.document_id = d.id AND x.revoked_at IS NULL AND x.principal_type = 'conversation' AND x.principal_id = $${dp.length}))`; }
  const docs = await ctx.q<DocRow & { content_text: string | null; file_name: string | null; file_size: string | null }>(
    `SELECT d.*, v.content_text, f.name AS file_name, f.size_bytes AS file_size FROM documents d LEFT JOIN document_versions v ON v.document_id = d.id AND v.version_no = d.current_version_no LEFT JOIN files f ON f.id = d.current_file_id WHERE ${dwhere} ORDER BY d.updated_at DESC LIMIT ${CAP}`,
    dp
  );
  const acc = await batchDocAccess(ctx, docs);
  const readableDocs = docs.filter((d) => acc.get(d.id)?.read);
  const map = await membersLite(ctx, [...readableFiles.map((f) => f.owner_member_id), ...readableDocs.map((d) => d.owner_member_id)]);
  const out: SearchItem[] = [];
  for (const f of readableFiles) {
    const c = f.conversation_id ? convs.get(f.conversation_id) : null;
    const body = plainText(f.preview_text ?? "", 5000);
    out.push({
      type: "file", tab: "files", id: f.id, title: f.name, title_highlights: hl(f.name, q), snippet: body ? snippet(body, q) : { text: "", highlights: [] },
      source: c ? { kind: c.kind, id: c.id, label: c.kind === "dm" ? "trong tin nhắn riêng" : `trong nhóm ${c.name}` } : { kind: f.context_type, id: f.context_id, label: "Tệp đính kèm" },
      actor: lite(map, f.owner_member_id), at: iso(f.created_at), link: f.conversation_id ? `/chat/${f.conversation_id}?tab=files&file=${f.id}` : null,
      meta: { file_id: f.id, ext: extOf(f.name), size_bytes: Number(f.size_bytes), status: f.status, preview_kind: f.preview_kind, can_preview: f.status === "ready" && f.preview_kind !== "none", can_download: f.status === "ready" },
      score: relevance(f.name, body, q, words, iso(f.created_at), now)
    });
  }
  for (const d of readableDocs) {
    const body = plainText(d.content_text ?? "", 8000);
    const title = d.code ? `${d.title}` : d.title;
    out.push({
      type: "document", tab: "files", id: d.id, title, title_highlights: hl(title, q), snippet: body ? snippet(body, q) : { text: d.file_name ?? "", highlights: [] },
      source: { kind: "document", id: d.id, label: `Tài liệu${d.code ? ` ${d.code}` : ""} · ${CATEGORY_LABEL[d.category] ?? "Khác"}` }, actor: lite(map, d.owner_member_id), at: iso(d.updated_at), link: `/documents/${d.id}`,
      meta: { code: d.code, version_no: d.current_version_no, status: d.status, ext: d.file_name ? extOf(d.file_name) : null, size_bytes: d.file_size ? Number(d.file_size) : null, can_download: acc.get(d.id)?.download ?? false },
      score: relevance(`${d.title} ${d.code ?? ""}`, body, q, words, iso(d.updated_at), now) + 1
    });
  }
  return out;
}

async function searchPeople(ctx: Ctx, q: string, words: string[], convFilter: string | null): Promise<SearchItem[]> {
  const params: unknown[] = [likePatterns(words)];
  let where = `m.kind = 'employee' AND m.status = 'active' AND m.search_text LIKE ALL($1::text[])`;
  if (convFilter) { params.push(convFilter); where += ` AND m.id IN (SELECT member_id FROM conversation_members WHERE conversation_id = $${params.length} AND left_at IS NULL)`; }
  const rows = await ctx.q<{ id: string; full_name: string; email: string; title: string | null; skills: string[] }>(`SELECT m.id, m.full_name, m.email, m.title, m.skills FROM members m WHERE ${where} ORDER BY m.display_name LIMIT ${CAP}`, params);
  const map = await membersLite(ctx, rows.map((x) => x.id));
  return rows.map((m) => {
    const p = lite(map, m.id)!;
    const line = [m.title, p.department_name, m.email, (m.skills ?? []).join(", ")].filter(Boolean).join(" · ");
    return {
      type: "person", tab: "people", id: m.id, title: m.full_name, title_highlights: hl(m.full_name, q), snippet: snippet(line, q, 120), source: p.department_name ? { kind: "department", id: p.department_id, label: `Phòng ${p.department_name}` } : null,
      actor: p, at: null, link: `/directory/${m.id}`, meta: { title: m.title, email: m.email }, score: relevance(m.full_name, line, q, words, null, 0)
    } satisfies SearchItem;
  });
}

async function searchPosts(ctx: Ctx, q: string, words: string[], r: Range): Promise<SearchItem[]> {
  const params: unknown[] = [likePatterns(words)];
  const where = `p.status = 'published' AND p.search_text LIKE ALL($1::text[])` + addRange("COALESCE(p.published_at, p.created_at)", r, params);
  const rows = await ctx.q<{ id: string; author_member_id: string; title: string | null; body: string; audience_label: string; published_at: string | null; created_at: string; kind: string }>(`SELECT p.id, p.author_member_id, p.title, p.body, p.audience_label, p.published_at, p.created_at, p.kind FROM posts p WHERE ${where} ORDER BY COALESCE(p.published_at, p.created_at) DESC LIMIT ${CAP}`, params);
  const ok: typeof rows = [];
  for (const p of rows) if (await postReadable(ctx, p.id)) ok.push(p);
  const map = await membersLite(ctx, ok.map((p) => p.author_member_id));
  const now = ctx.now().getTime();
  return ok.map((p) => {
    const body = plainText(p.body, 5000);
    const title = p.title ?? plainText(p.body, 80);
    return {
      type: "post", tab: "posts", id: p.id, title, title_highlights: hl(title, q), snippet: snippet(body, q), source: { kind: "post", id: p.id, label: `Bảng tin · ${p.audience_label}` }, actor: lite(map, p.author_member_id),
      at: iso(p.published_at ?? p.created_at), link: `/feed/${p.id}`, meta: { kind: p.kind }, score: relevance(title, body, q, words, iso(p.published_at ?? p.created_at), now)
    } satisfies SearchItem;
  });
}

const TASK_STATUS: Record<string, string> = { draft: "Nháp", assigned: "Chờ nhận", declined: "Từ chối", accepted: "Đã nhận", in_progress: "Đang làm", blocked: "Bị chặn", review: "Chờ nghiệm thu", done: "Hoàn thành", cancelled: "Đã huỷ" };

async function searchTasks(ctx: Ctx, q: string, words: string[], r: Range, convFilter: string | null): Promise<SearchItem[]> {
  const params: unknown[] = [likePatterns(words)];
  let where = `t.search_text LIKE ALL($1::text[])` + addRange("t.updated_at", r, params);
  if (convFilter) { params.push(convFilter); where += ` AND t.source_conversation_id = $${params.length}`; }
  where += await taskVisibilitySql(ctx, "t", params);
  const rows = await ctx.q<{ id: string; code: string; title: string; description: string | null; status: string; assignee_member_id: string | null; project_id: string | null; due_at: string | null; updated_at: string; project_name: string | null }>(
    `SELECT t.id, t.code, t.title, t.description, t.status, t.assignee_member_id, t.project_id, t.due_at, t.updated_at, p.name AS project_name FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE ${where} ORDER BY t.updated_at DESC LIMIT ${CAP}`,
    params
  );
  const map = await membersLite(ctx, rows.map((t) => t.assignee_member_id));
  const now = ctx.now().getTime();
  return rows.map((t) => {
    const body = plainText(t.description ?? "", 3000);
    return {
      type: "task", tab: "tasks", id: t.id, title: t.title, title_highlights: hl(t.title, q), snippet: body ? snippet(body, q) : { text: `${t.code} · ${TASK_STATUS[t.status] ?? t.status}`, highlights: [] },
      source: t.project_name ? { kind: "project", id: t.project_id, label: `Dự án ${t.project_name}` } : { kind: "task", id: null, label: "Công việc cá nhân" }, actor: lite(map, t.assignee_member_id), at: iso(t.updated_at), link: `/tasks/${t.id}`,
      meta: { code: t.code, status: t.status, status_label: TASK_STATUS[t.status] ?? t.status, due_at: iso(t.due_at) }, score: relevance(`${t.title} ${t.code}`, body, q, words, iso(t.updated_at), now)
    } satisfies SearchItem;
  });
}

export async function registerSearch(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/search", async (req, reply) => {
    const ctx = req.ctx;
    const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const qp = z.object({
      q: z.string().max(200).default(""), type: z.enum(["all", "messages", "files", "people", "posts", "tasks"]).default("all"), from: zDate.optional(), to: zDate.optional(),
      conversation_id: z.string().max(80).optional(), sort: z.enum(["relevance", "newest"]).default("relevance"), limit: z.coerce.number().int().min(1).max(100).optional(), cursor: z.string().max(400).optional()
    }).parse(req.query ?? {});
    // Khách (và người không có quyền tìm toàn công ty) không tìm người/bài viết toàn công ty
    const companyScope = !ctx.isGuest && ctx.has("search.company");
    const allowed: Record<SearchTab, boolean> = { messages: true, files: true, tasks: true, people: companyScope && ctx.has("directory.read"), posts: companyScope && ctx.has("feed.read") };
    if (qp.type !== "all" && !allowed[qp.type]) throw new DomainError("SCOPE_DENIED", "Tài khoản của bạn không tìm được người hoặc bài viết toàn công ty");
    let convFilter: string | null = null;
    if (qp.conversation_id) {
      const a = await conversationAccess(ctx, qp.conversation_id);
      if (!a?.canRead) throw new DomainError("NOT_FOUND");
      convFilter = qp.conversation_id;
    }
    const q = qp.q.trim();
    const words = fold(q).split(" ").filter(Boolean).slice(0, 8);
    const counts: Record<"all" | SearchTab, number | null> = { all: 0, messages: allowed.messages ? 0 : null, files: 0, people: allowed.people ? 0 : null, posts: allowed.posts ? 0 : null, tasks: 0 };
    const unavailable = TABS.filter((t) => !allowed[t]);
    const started = Date.now();
    if (!words.length) return sendOk(reply, { q, type: qp.type, sort: qp.sort, counts, unavailable, items: [], total: 0, capped: false, took_ms: 0 }, ctx.meta({ as_of: ctx.nowIso() }));
    const r = dateRange(qp.from, qp.to);
    const results: Record<SearchTab, SearchItem[]> = {
      messages: await searchMessages(ctx, q, words, r, convFilter),
      files: await searchFiles(ctx, q, words, r, convFilter),
      people: allowed.people && !qp.from && !qp.to ? await searchPeople(ctx, q, words, convFilter) : [],
      posts: allowed.posts && !convFilter ? await searchPosts(ctx, q, words, r) : [],
      tasks: await searchTasks(ctx, q, words, r, convFilter)
    };
    let capped = false;
    for (const t of TABS) {
      if (!allowed[t]) continue;
      counts[t] = results[t].length;
      counts.all = (counts.all ?? 0) + results[t].length;
      if (results[t].length >= CAP) capped = true;
    }
    let list = qp.type === "all" ? TABS.flatMap((t) => results[t]) : results[qp.type];
    list = [...list].sort((a, b) => (qp.sort === "newest" ? Date.parse(b.at ?? "1970-01-01") - Date.parse(a.at ?? "1970-01-01") : b.score - a.score || Date.parse(b.at ?? "1970-01-01") - Date.parse(a.at ?? "1970-01-01")));
    const scopeKey = `search:${ctx.member.id}:${hashPayload({ ...qp, cursor: undefined, limit: undefined })}`;
    const { items, page } = pageOf(list, qp.cursor, qp.limit ?? 20, scopeKey);
    return sendOk(reply, { q, type: qp.type, sort: qp.sort, counts, unavailable, items: items.map(({ score: _s, ...rest }) => rest), total: list.length, capped, took_ms: Date.now() - started }, ctx.meta({ as_of: ctx.nowIso(), completeness: capped ? "partial" : "complete" }), { page });
  });
}
