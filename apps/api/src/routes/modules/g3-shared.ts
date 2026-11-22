/**
 * Tiện ích dùng chung của nhóm G3 (content factory + xuất bản): quyền, tên người dùng, nạp nội dung,
 * tạo revision bất biến (kèm vô hiệu hoá approval cũ), và cổng chất lượng S16.
 * Không có "AI detector" hay quota số từ: điểm tổng chỉ hỗ trợ, blocker không bị che.
 */
import { z } from "zod";
import type { Queryable } from "@taki/db";
import { DomainError, type Permission } from "@taki/contracts";
import { assertTransition, bodyHash, claimGate, CONTENT_TRANSITIONS, newId, sanitizeHtml, similarity, summarizeGates, wordCount, type Block, type ContentBody, type GateResult } from "@taki/domain";
import type { Ctx } from "../../context";
import { iso } from "../../http";

export const AI_SERVICE_USER = "usr_ai_service";

export function requireAny(ctx: Ctx, ...perms: Permission[]) {
  if (!perms.some((p) => ctx.has(p))) throw new DomainError("FORBIDDEN_SCOPE", "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: perms.join(" | ") } });
}

export async function rows<T extends Record<string, any> = Record<string, any>>(q: Queryable, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await q.query<T>(sql, params)).rows;
}

/** Tên người dùng (bảng users là bảng hệ thống, không chứa dữ liệu tenant). */
export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  const m = new Map<string, string>();
  if (!list.length) return m;
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  for (const u of r.rows) m.set(u.id, u.name);
  for (const id of list) if (!m.has(id)) m.set(id, id.startsWith("A") && id.length <= 3 ? `Agent ${id}` : id);
  return m;
}

/** Thành viên đang hoạt động có quyền với dự án hiện tại, kèm vai trò theo dự án. */
export async function projectMembers(ctx: Ctx): Promise<{ id: string; name: string; roles: string[] }[]> {
  const p = ctx.requireProject();
  const mem = await ctx.q<{ user_id: string; roles: string[]; project_ids: string[] | null; project_roles: Record<string, string[]> }>("SELECT user_id, roles, project_ids, project_roles FROM memberships WHERE status = 'active'");
  const allowed = mem.filter((m) => !m.project_ids || m.project_ids.includes(p.id));
  const names = await userNames(ctx, allowed.map((m) => m.user_id));
  return allowed
    .map((m) => ({ id: m.user_id, name: names.get(m.user_id) ?? m.user_id, roles: m.project_roles?.[p.id]?.length ? m.project_roles[p.id] : m.roles }))
    .filter((m) => !m.roles.includes("ai_service"))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

// ---------- Thân bài theo block ----------
const BLOCK_TYPES = ["heading", "paragraph", "list", "quote", "faq", "cta"] as const;
export const zBlock = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, "id block chỉ gồm chữ, số, - và _"),
  type: z.enum(BLOCK_TYPES),
  text: z.string().max(20_000),
  claim_ids: z.array(z.string().min(1).max(80)).max(20).optional()
});
export const zContentBody = z.strictObject({ blocks: z.array(zBlock).min(1).max(300) });

/** Làm sạch text block (chống stored XSS) và kiểm tra id block không trùng. */
export function cleanBody(body: ContentBody): ContentBody {
  const seen = new Set<string>();
  const blocks: Block[] = body.blocks.map((b) => {
    if (seen.has(b.id)) throw new DomainError("VALIDATION_FAILED", `Block ${b.id} bị trùng id`, { fieldErrors: { "body.blocks": `Trùng id ${b.id}` } });
    seen.add(b.id);
    // eslint-disable-next-line no-control-regex
    const text = sanitizeHtml(b.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ""));
    // Giữ nguyên hình dạng block (kể cả claim_ids rỗng) để hash không đổi khi nội dung không đổi
    return b.claim_ids !== undefined ? { id: b.id, type: b.type, text, claim_ids: [...new Set(b.claim_ids)] } : { id: b.id, type: b.type, text };
  });
  return { blocks };
}

export function bodyText(b: ContentBody): string {
  return b.blocks.map((x) => x.text).join("\n");
}

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ---------- Nội dung ----------
export interface ContentRow {
  id: string; tenant_id: string; project_id: string; site_id: string; brief_id: string | null; title: string; slug: string; locale: string; target_url: string;
  content_type: string; state: string; author_user_id: string | null; author_display: string | null; reviewer_user_id: string | null; expert_user_id: string | null;
  current_revision_id: string | null; approved_revision_id: string | null; published_revision_id: string | null; cms_resource_id: string | null;
  primary_keyword_id: string | null; cluster_id: string | null; meta_title: string | null; meta_description: string | null; cta: string | null;
  word_count: number | null; quality_score: number | null; last_published_at: unknown; last_verified_at: unknown; refresh_reason: string | null; version: number; created_at: unknown; updated_at: unknown;
}
export interface RevisionRow { id: string; content_id: string; revision_no: number; base_revision_id: string | null; body: ContentBody; body_hash: string; title: string; slug: string; meta_title: string | null; meta_description: string | null; author_id: string; source: string; rationale: string | null; created_at: unknown }

export async function loadContent(q: Queryable, projectId: string, id: string, lock = false): Promise<ContentRow> {
  const r = (await rows<ContentRow>(q, `SELECT * FROM content_items WHERE id = $1 AND project_id = $2${lock ? " FOR UPDATE" : ""}`, [id, projectId]))[0];
  if (!r) throw new DomainError("NOT_FOUND");
  return r;
}

export async function loadRevision(q: Queryable, contentId: string, revId: string | null): Promise<RevisionRow | null> {
  if (!revId) return null;
  return (await rows<RevisionRow>(q, "SELECT * FROM content_revisions WHERE id = $1 AND content_id = $2", [revId, contentId]))[0] ?? null;
}

export function revisionView(r: RevisionRow | null) {
  if (!r) return null;
  return { id: r.id, revision_no: r.revision_no, base_revision_id: r.base_revision_id, body: r.body, body_hash: r.body_hash, title: r.title, slug: r.slug, meta_title: r.meta_title, meta_description: r.meta_description, author_id: r.author_id, source: r.source, rationale: r.rationale, created_at: iso(r.created_at), word_count: wordCount(r.body) };
}

/** Trạng thái cho phép sửa thân bài; trạng thái chuyển sang drafting khi sửa. */
const EDIT_TO_DRAFTING = new Set(["brief_approved", "approved", "refresh_candidate"]);
const EDIT_KEEP = new Set(["idea", "brief_draft", "drafting", "changes_requested", "factual_review", "editorial_review"]);

export function editBlockedReason(state: string): string | null {
  if (EDIT_TO_DRAFTING.has(state) || EDIT_KEEP.has(state)) return null;
  if (state === "scheduled") return "Bài đã lên lịch: huỷ lịch trước khi sửa";
  if (state === "publishing") return "Bài đang xuất bản: chờ đối soát xong rồi mới sửa";
  if (state === "published_verified" || state === "monitoring") return "Bài đã đăng: đưa vào làm mới (refresh) trước khi sửa bản mới";
  if (state === "archived") return "Bài đã lưu trữ nội bộ";
  return `Không sửa được khi bài ở trạng thái ${state}`;
}

export interface NewRevisionInput {
  body: ContentBody;
  title?: string;
  slug?: string;
  meta_title?: string | null;
  meta_description?: string | null;
  cta?: string | null;
  source: "user" | "ai_patch" | "restore" | "autosave" | "import";
  rationale?: string | null;
  base_revision_id: string | null;
}

/**
 * Tạo revision mới (bất biến). Base phải là revision hiện tại (không last-write-wins).
 * Hệ quả: approval nội dung của bản cũ mất hiệu lực, patch đề xuất trên bản cũ thành stale,
 * changeset đang chờ dùng bản cũ bị vô hiệu (T053).
 */
export async function createRevision(ctx: Ctx, q: Queryable, item: ContentRow, input: NewRevisionInput): Promise<{ revision: RevisionRow; state: string; invalidated_approvals: number; stale_patches: number; invalidated_changesets: string[] }> {
  const now = ctx.nowIso();
  if (item.current_revision_id !== input.base_revision_id) {
    const cur = await loadRevision(q, item.id, item.current_revision_id);
    throw new DomainError("VERSION_CONFLICT", "Bài đã có bản mới hơn bản bạn đang sửa. Mở so sánh để gộp, không ghi đè.", {
      context: { current_revision_id: item.current_revision_id, current_revision_no: cur?.revision_no ?? null, current_version: item.version, current_title: cur?.title ?? item.title, current_body: cur?.body ?? null, current_author_id: cur?.author_id ?? null, current_created_at: cur ? iso(cur.created_at) : null }
    });
  }
  const blocked = editBlockedReason(item.state);
  if (blocked) throw new DomainError("CONFLICT", blocked);
  const body = cleanBody(input.body);
  const slug = input.slug ?? item.slug;
  if (!SLUG_RE.test(slug)) throw new DomainError("VALIDATION_FAILED", "Slug chỉ gồm chữ thường không dấu, số và dấu gạch nối", { fieldErrors: { slug: "Slug không hợp lệ" } });
  if (slug !== item.slug) {
    if (item.published_revision_id) throw new DomainError("CONFLICT", "Đổi slug bài đã đăng cần quy trình redirect riêng (changeset redirect), không đổi trong trình biên tập");
    const dup = await rows(q, "SELECT id FROM content_items WHERE site_id = $1 AND locale = $2 AND slug = $3 AND id <> $4", [item.site_id, item.locale, slug, item.id]);
    if (dup.length) throw new DomainError("CONFLICT", `Slug "${slug}" đã được bài khác dùng`, { fieldErrors: { slug: "Slug trùng" } });
  }
  const claimIds = [...new Set(body.blocks.flatMap((b) => b.claim_ids ?? []))];
  if (claimIds.length) {
    const found = await rows<{ id: string }>(q, "SELECT id FROM claims WHERE id = ANY($1) AND project_id = $2", [claimIds, item.project_id]);
    const missing = claimIds.filter((c) => !found.some((f) => f.id === c));
    if (missing.length) throw new DomainError("VALIDATION_FAILED", `Claim không tồn tại trong dự án: ${missing.join(", ")}`, { fieldErrors: { "body.blocks": "Claim không hợp lệ" } });
  }
  const cur = await loadRevision(q, item.id, item.current_revision_id);
  const hash = bodyHash(body);
  const title = (input.title ?? cur?.title ?? item.title).trim();
  if (title.length < 3) throw new DomainError("VALIDATION_FAILED", "Tiêu đề quá ngắn", { fieldErrors: { title: "Tối thiểu 3 ký tự" } });
  const no = (await rows<{ n: number }>(q, "SELECT coalesce(max(revision_no), 0)::int + 1 AS n FROM content_revisions WHERE content_id = $1", [item.id]))[0].n;
  const id = newId("rev");
  const authorId = ctx.user.id;
  const metaTitle = input.meta_title === undefined ? item.meta_title : input.meta_title;
  const metaDesc = input.meta_description === undefined ? item.meta_description : input.meta_description;
  await q.query(
    "INSERT INTO content_revisions (id, tenant_id, content_id, revision_no, base_revision_id, body, body_hash, title, slug, meta_title, meta_description, author_id, source, rationale, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)",
    [id, ctx.tenant.id, item.id, no, input.base_revision_id, JSON.stringify(body), hash, title, slug, metaTitle, metaDesc, authorId, input.source, input.rationale ?? null, now]
  );
  let state = item.state;
  if (EDIT_TO_DRAFTING.has(state)) {
    assertTransition("content", CONTENT_TRANSITIONS, state, "drafting");
    state = "drafting";
  }
  // Approval nội dung của bản khác (trừ bản đang đăng, giữ làm lịch sử) mất hiệu lực
  const inv = await rows(q, "UPDATE content_approvals SET state = 'invalidated' WHERE content_id = $1 AND state = 'approved' AND revision_id <> $2 AND revision_id IS DISTINCT FROM $3 RETURNING id", [item.id, id, item.published_revision_id]);
  // Bản đã duyệt chỉ giữ khi đó cũng là bản đang đăng (lịch sử); bản duyệt chưa đăng mất hiệu lực cùng approval
  const approvedStillValid = item.approved_revision_id !== null && item.approved_revision_id === item.published_revision_id;
  const stale = await rows(q, "UPDATE content_patches SET status = 'stale' WHERE content_id = $1 AND status = 'proposed' AND base_revision_id <> $2 RETURNING id", [item.id, id]);
  // Changeset đang chờ dùng revision cũ: vô hiệu, approval changeset mất hiệu lực
  const cs = await rows<{ id: string }>(q, "SELECT id FROM changesets WHERE content_id = $1 AND status IN ('draft','preflight_failed','ready','awaiting_approval','approved') AND content_revision_id IS DISTINCT FROM $2", [item.id, id]);
  if (cs.length) {
    const ids = cs.map((c) => c.id);
    await q.query("UPDATE changeset_approvals SET state = 'invalidated' WHERE changeset_id = ANY($1) AND state IN ('approved','pending')", [ids]);
    await q.query("UPDATE changesets SET status = 'invalidated', updated_at = $2, version = version + 1 WHERE id = ANY($1)", [ids, now]);
  }
  await q.query(
    "UPDATE content_items SET current_revision_id = $2, title = $3, slug = $4, meta_title = $5, meta_description = $6, cta = $7, word_count = $8, state = $9, approved_revision_id = $10, target_url = $11, updated_at = $12, version = version + 1 WHERE id = $1",
    [item.id, id, title, slug, metaTitle, metaDesc, input.cta === undefined ? item.cta : input.cta, wordCount(body), state, approvedStillValid ? item.approved_revision_id : null, slug !== item.slug ? item.target_url.replace(`/${item.slug}/`, `/${slug}/`) : item.target_url, now]
  );
  // Đồng bộ liên kết claim theo block của bản mới
  const pairs = new Set(body.blocks.flatMap((b) => (b.claim_ids ?? []).map((c) => `${b.id}|${c}`)));
  const links = await rows<{ id: string; claim_id: string; block_id: string | null }>(q, "SELECT id, claim_id, block_id FROM content_claim_links WHERE content_id = $1", [item.id]);
  for (const l of links) if (l.block_id && !pairs.has(`${l.block_id}|${l.claim_id}`)) await q.query("DELETE FROM content_claim_links WHERE id = $1", [l.id]);
  for (const pair of pairs) {
    const [blockId, claimId] = pair.split("|");
    if (!links.some((l) => l.block_id === blockId && l.claim_id === claimId)) await q.query("INSERT INTO content_claim_links (id, tenant_id, claim_id, content_id, brief_id, block_id) VALUES ($1,$2,$3,$4,NULL,$5)", [newId("ccl"), ctx.tenant.id, claimId, item.id, blockId]);
  }
  await ctx.audit(q, {
    action: `content.revision_${input.source}`,
    object_type: "content",
    object_id: item.id,
    summary: `Revision ${no} (${input.source})${inv.length ? `; ${inv.length} approval nội dung mất hiệu lực` : ""}${cs.length ? `; ${cs.length} changeset bị vô hiệu` : ""}`,
    before: { revision_id: item.current_revision_id, state: item.state },
    after: { revision_id: id, body_hash: hash, state }
  });
  await ctx.outbox(q, { aggregate_type: "content", aggregate_id: item.id, aggregate_version: item.version + 1, type: "ContentRevised", payload: { revision_id: id, source: input.source } });
  const revision = (await loadRevision(q, item.id, id))!;
  return { revision, state, invalidated_approvals: inv.length, stale_patches: stale.length, invalidated_changesets: cs.map((c) => c.id) };
}

// ---------- Cổng chất lượng (S16) ----------
const BRAND_RULES: [RegExp, string][] = [
  [/(lên|đạt|vào|giữ|cam kết|đảm bảo|bảo đảm)\s+top\s*(1|một|đầu|google|10)?/giu, "Hứa thứ hạng TOP"],
  [/top\s*1\s*google/giu, "Hứa thứ hạng TOP"],
  [/(cam kết|đảm bảo|bảo đảm|chắc chắn)\s+(tăng\s+)?(thu nhập|doanh thu|lợi nhuận|kết quả|có lead|có đơn|ra đơn)/giu, "Cam kết kết quả hoặc thu nhập"],
  [/(kiếm|thu nhập|thu về)\s+(\d+[\d.,]*|hàng)\s*(triệu|tỷ)/giu, "Hứa thu nhập cụ thể"],
  [/(bao|đảm bảo)\s+(đậu|thành công|hiệu quả)/giu, "Cam kết thành công"],
  [/(100% thành công|không hiệu quả hoàn tiền|hoàn tiền 100%)/giu, "Cam kết tuyệt đối"],
  [/(chắc chắn|đảm bảo|bảo đảm)\s+(được\s+)?(index|xuất hiện)/giu, "Hứa index hoặc xuất hiện trong AI"]
];

/** Tìm cụm từ cấm; bỏ qua khi câu đang phủ định ("không có ... bảo đảm"). */
export function brandViolations(text: string): { phrase: string; rule: string }[] {
  const out: { phrase: string; rule: string }[] = [];
  for (const [re, rule] of BRAND_RULES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const before = text.slice(Math.max(0, start - 45), start);
      const sentence = before.slice(Math.max(before.lastIndexOf("."), before.lastIndexOf("\n")) + 1).toLowerCase();
      if (/(không|chẳng|chưa|đừng|tránh)/u.test(sentence)) continue;
      out.push({ phrase: m[0], rule });
    }
  }
  return out;
}

export interface GateContext {
  item: ContentRow;
  rev: RevisionRow;
  today: string;
  domain: string;
}

export interface GateDetails {
  gates: GateResult[];
  summary: ReturnType<typeof summarizeGates>;
  claims: { id: string; assertion: string; status: string; importance: string; block_ids: string[]; evidence: { document_id: string; title: string | null; rights: string | null; state: string | null; locator: string | null }[] }[];
  assets: { usage_id: string; asset_id: string; filename: string; block_id: string | null; rights_status: string; scan_status: string; license_type: string; license_expires: string | null; alt_text: string | null; decorative: boolean; problem: string | null }[];
  similar: { content_id: string; title: string; similarity: number }[];
}

export async function computeGates(q: Queryable, g: GateContext): Promise<GateDetails> {
  const { item, rev } = g;
  const body = rev.body;
  const text = bodyText(body);
  const gates: GateResult[] = [];

  // 1. Ý định
  const brief = item.brief_id ? (await rows<{ intent: string; status: string; unique_value: string; cta: string | null }>(q, "SELECT intent, status, unique_value, cta FROM briefs WHERE id = $1", [item.brief_id]))[0] : null;
  if (!brief) gates.push({ gate: "intent", label: "Đúng ý định tìm kiếm", status: "warn", detail: "Chưa có brief để đối chiếu ý định và câu hỏi người đọc" });
  else {
    const salesPage = ["landing", "product", "category"].includes(item.content_type);
    const mismatch = (brief.intent === "informational" && salesPage) || (brief.intent === "transactional" && ["article", "guide", "faq"].includes(item.content_type));
    if (mismatch) gates.push({ gate: "intent", label: "Đúng ý định tìm kiếm", status: "warn", detail: `Brief có ý định ${brief.intent} nhưng loại trang là ${item.content_type}` });
    else if (brief.status !== "approved") gates.push({ gate: "intent", label: "Đúng ý định tìm kiếm", status: "warn", detail: "Brief chưa được duyệt (hoặc đã sửa sau duyệt)" });
    else gates.push({ gate: "intent", label: "Đúng ý định tìm kiếm", status: "pass", detail: `Loại trang ${item.content_type} khớp ý định ${brief.intent} của brief đã duyệt` });
  }

  // 2. Dữ kiện và claim
  const linkRows = await rows<{ claim_id: string; block_id: string | null }>(q, "SELECT claim_id, block_id FROM content_claim_links WHERE content_id = $1", [item.id]);
  const blockClaims = body.blocks.flatMap((b) => (b.claim_ids ?? []).map((c) => ({ claim_id: c, block_id: b.id as string | null })));
  const allLinks = [...linkRows, ...blockClaims];
  const claimIds = [...new Set(allLinks.map((l) => l.claim_id))];
  const claimRows = claimIds.length ? await rows<{ id: string; assertion: string; status: string; importance: "high" | "normal" }>(q, "SELECT id, assertion, status, importance FROM claims WHERE id = ANY($1)", [claimIds]) : [];
  const ev = claimIds.length ? await rows<{ claim_id: string; document_id: string; locator: string | null; title: string | null; rights: string | null; state: string | null }>(q, "SELECT e.claim_id, e.document_id, e.locator, d.title, d.rights, d.state FROM claim_evidence e LEFT JOIN source_documents d ON d.id = e.document_id WHERE e.claim_id = ANY($1)", [claimIds]) : [];
  const unknownClaims = claimIds.filter((c) => !claimRows.some((r) => r.id === c));
  const fg = claimGate(claimRows.map((c) => ({ id: c.id, text: c.assertion, status: c.status, importance: c.importance === "high" ? "high" : "normal" })));
  if (unknownClaims.length) gates.push({ gate: "factuality", label: "Dữ kiện và claim", status: "block", detail: `Claim không tồn tại trong registry: ${unknownClaims.join(", ")}` });
  else gates.push(fg);

  // 3. Giá trị riêng và trùng lặp nội bộ (similarity, không phải AI detector)
  const others = await rows<{ id: string; title: string; body: ContentBody }>(q, "SELECT i.id, i.title, r.body FROM content_items i JOIN content_revisions r ON r.id = i.current_revision_id WHERE i.site_id = $1 AND i.id <> $2 AND i.state <> 'archived'", [item.site_id, item.id]);
  const similar = others.map((o) => ({ content_id: o.id, title: o.title, similarity: Math.round(similarity(text, bodyText(o.body)) * 1000) / 1000 })).filter((s) => s.similarity > 0).sort((a, b) => b.similarity - a.similarity).slice(0, 5);
  const top = similar[0];
  if (!text.trim()) gates.push({ gate: "originality", label: "Giá trị riêng và trùng lặp", status: "block", detail: "Chưa có nội dung" });
  else if (top && top.similarity >= 0.5) gates.push({ gate: "originality", label: "Giá trị riêng và trùng lặp", status: "block", detail: `Trùng ${Math.round(top.similarity * 100)}% (shingle 5 từ) với "${top.title}": cần hợp nhất hoặc viết lại` });
  else if (top && top.similarity >= 0.25) gates.push({ gate: "originality", label: "Giá trị riêng và trùng lặp", status: "warn", detail: `Có đoạn giống "${top.title}" (${Math.round(top.similarity * 100)}%): xem lại đoạn trùng` });
  else if (brief && !brief.unique_value.trim()) gates.push({ gate: "originality", label: "Giá trị riêng và trùng lặp", status: "warn", detail: "Brief chưa ghi giá trị riêng để đối chiếu" });
  else gates.push({ gate: "originality", label: "Giá trị riêng và trùng lặp", status: "pass", detail: top ? `Mức giống cao nhất ${Math.round(top.similarity * 100)}% với bài khác cùng site` : "Không có đoạn trùng với bài khác cùng site" });

  // 4. Quyền nguồn: claim dựa trên tài liệu nội bộ không được công khai
  const internalEv = ev.filter((e) => e.rights && e.rights !== "public");
  if (internalEv.length) gates.push({ gate: "source_rights", label: "Quyền dùng nguồn", status: "block", detail: `Claim dựa trên tài liệu không công khai: ${[...new Set(internalEv.map((e) => e.title ?? e.document_id))].join("; ")}` });
  else gates.push({ gate: "source_rights", label: "Quyền dùng nguồn", status: "pass", detail: ev.length ? `${new Set(ev.map((e) => e.document_id)).size} tài liệu nguồn đều công khai` : "Không trích tài liệu nội bộ" });

  // 5. Quyền media
  const assetRows = await rows<{ usage_id: string; asset_id: string; block_id: string | null; filename: string; rights_status: string; scan_status: string; license_type: string; license_expires: string | null; alt_text: string | null; decorative: boolean }>(
    q,
    "SELECT u.id AS usage_id, a.id AS asset_id, u.block_id, a.filename, a.rights_status, a.scan_status, a.license_type, a.license_expires::text, a.alt_text, a.decorative FROM asset_usages u JOIN assets a ON a.id = u.asset_id WHERE u.content_id = $1 ORDER BY u.id",
    [item.id]
  );
  const assets = assetRows.map((a) => {
    const expired = a.license_expires !== null && a.license_expires < g.today;
    const problem = a.scan_status !== "clean" ? `Quét tệp: ${a.scan_status}` : a.rights_status !== "cleared" ? `Quyền: ${a.rights_status}` : expired ? `License hết hạn ${a.license_expires}` : a.license_type === "unknown" ? "Chưa rõ license" : null;
    return { ...a, problem };
  });
  const badAssets = assets.filter((a) => a.problem);
  if (badAssets.length) gates.push({ gate: "media_rights", label: "Quyền media", status: "block", detail: badAssets.map((a) => `${a.filename} (${a.problem})`).join("; ") });
  else gates.push({ gate: "media_rights", label: "Quyền media", status: "pass", detail: assets.length ? `${assets.length} ảnh đủ quyền sử dụng` : "Bài không dùng media" });

  // 6. Thương hiệu: từ cấm (hứa TOP, cam kết thu nhập...)
  const bv = brandViolations([rev.title, rev.meta_title ?? "", rev.meta_description ?? "", text].join("\n"));
  if (bv.length) gates.push({ gate: "brand", label: "Giọng thương hiệu và cam kết", status: "block", detail: `Cụm từ cấm: ${[...new Set(bv.map((v) => `"${v.phrase}" (${v.rule})`))].join("; ")}` });
  else gates.push({ gate: "brand", label: "Giọng thương hiệu và cam kết", status: "pass", detail: "Không hứa thứ hạng, thu nhập hay kết quả chắc chắn" });

  // 7. Khả năng tiếp cận: heading, alt (ảnh trang trí được alt rỗng, T051)
  const headings = body.blocks.filter((b) => b.type === "heading");
  const a11y: string[] = [];
  if (!headings.length) a11y.push("Chưa có heading");
  else if (body.blocks[0].type !== "heading") a11y.push("Bài không mở đầu bằng heading");
  const noAlt = assets.filter((a) => !a.decorative && (a.alt_text === null || !a.alt_text.trim()));
  if (noAlt.length) a11y.push(`Ảnh thiếu alt: ${noAlt.map((a) => a.filename).join(", ")}`);
  const stuffed = assets.filter((a) => {
    const words = (a.alt_text ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    const counts = new Map<string, number>();
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
    return [...counts.values()].some((n) => n >= 3);
  });
  if (stuffed.length) a11y.push(`Alt lặp từ (nghi nhồi từ khoá): ${stuffed.map((a) => a.filename).join(", ")}`);
  gates.push(a11y.length ? { gate: "accessibility", label: "Khả năng tiếp cận", status: "warn", detail: a11y.join("; ") } : { gate: "accessibility", label: "Khả năng tiếp cận", status: "pass", detail: `${headings.length} heading; ảnh có alt hoặc là ảnh trang trí` });

  // 8. Metadata (hướng dẫn, không phải quota)
  const meta: string[] = [];
  if (!rev.meta_title?.trim()) meta.push("Thiếu tiêu đề meta");
  else if (rev.meta_title.length > 65) meta.push(`Tiêu đề meta ${rev.meta_title.length} ký tự, có thể bị cắt khi hiển thị`);
  if (!rev.meta_description?.trim()) meta.push("Thiếu meta description");
  if (!item.cta?.trim() && !body.blocks.some((b) => b.type === "cta")) meta.push("Chưa có CTA");
  gates.push(meta.length ? { gate: "metadata", label: "Metadata và CTA", status: "warn", detail: meta.join("; ") } : { gate: "metadata", label: "Metadata và CTA", status: "pass", detail: "Có tiêu đề meta, mô tả và CTA" });

  // 9. Kỹ thuật: slug, URL đích, URL đã thuộc trang khác
  const tech: string[] = [];
  if (!SLUG_RE.test(rev.slug)) tech.push(`Slug "${rev.slug}" không hợp lệ`);
  let host = "";
  try {
    host = new URL(item.target_url).host;
  } catch {
    tech.push("URL đích không hợp lệ");
  }
  if (host && host !== g.domain) tech.push(`URL đích ngoài domain site (${host})`);
  const taken = await rows<{ id: string; content_id: string | null }>(q, "SELECT id, content_id FROM site_urls WHERE site_id = $1 AND normalized_url = $2 AND content_id IS NOT NULL AND content_id <> $3", [item.site_id, item.target_url, item.id]);
  if (taken.length) tech.push(`URL đích đang thuộc nội dung ${taken[0].content_id}`);
  gates.push(tech.length ? { gate: "technical", label: "Kỹ thuật (slug, URL)", status: "block", detail: tech.join("; ") } : { gate: "technical", label: "Kỹ thuật (slug, URL)", status: "pass", detail: `Slug hợp lệ, không trùng; URL ${item.target_url}` });

  // 10. Tác giả thật (T048)
  if (!item.author_display?.trim()) gates.push({ gate: "author", label: "Tác giả thật", status: "block", detail: "Thiếu tác giả thật" });
  else if (item.author_user_id === AI_SERVICE_USER) gates.push({ gate: "author", label: "Tác giả thật", status: "block", detail: "Tác giả là tài khoản AI: cần tác giả hoặc chuyên gia thật" });
  else gates.push({ gate: "author", label: "Tác giả thật", status: "pass", detail: item.author_display });

  const claims = claimRows.map((c) => ({
    id: c.id, assertion: c.assertion, status: c.status, importance: c.importance,
    block_ids: [...new Set(allLinks.filter((l) => l.claim_id === c.id && l.block_id).map((l) => l.block_id as string))],
    evidence: ev.filter((e) => e.claim_id === c.id).map((e) => ({ document_id: e.document_id, title: e.title, rights: e.rights, state: e.state, locator: e.locator }))
  }));
  return { gates, summary: summarizeGates(gates), claims, assets, similar };
}

export function todayIn(ctx: Ctx, tz?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz ?? ctx.tenant.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ctx.now());
}

// ---------- Approval nội dung ----------
export const STAGES = ["factual", "editorial", "expert", "final"] as const;
export type Stage = (typeof STAGES)[number];

export interface ContentApprovalRow { id: string; revision_id: string; body_hash: string; stage: Stage; reviewer_user_id: string; reviewer_role: string; decision: string; comment: string | null; state: string; block_id: string | null; expires_at: unknown; created_at: unknown }

export function requiredStages(item: Pick<ContentRow, "expert_user_id">): Stage[] {
  return item.expert_user_id ? ["factual", "editorial", "expert", "final"] : ["factual", "editorial", "final"];
}

export function approvalValid(a: ContentApprovalRow, rev: Pick<RevisionRow, "id" | "body_hash"> | null, now: string): boolean {
  if (!rev) return false;
  if (a.decision !== "approve" || a.state !== "approved") return false;
  if (a.revision_id !== rev.id || a.body_hash !== rev.body_hash) return false;
  if (a.expires_at && Date.parse(String(iso(a.expires_at))) <= Date.parse(now)) return false;
  return true;
}

export async function loadApprovalState(q: Queryable, item: ContentRow, rev: RevisionRow | null, now: string) {
  const list = await rows<ContentApprovalRow>(q, "SELECT id, revision_id, body_hash, stage, reviewer_user_id, reviewer_role, decision, comment, state, block_id, expires_at, created_at FROM content_approvals WHERE content_id = $1 ORDER BY created_at", [item.id]);
  const required = requiredStages(item);
  const valid: Partial<Record<Stage, ContentApprovalRow>> = {};
  for (const a of list) if (approvalValid(a, rev, now)) valid[a.stage] = a;
  const next = required.find((s) => !valid[s]) ?? null;
  return { list, required, valid, next };
}
