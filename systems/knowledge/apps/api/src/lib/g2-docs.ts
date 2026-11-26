/**
 * Nhóm G2 · vòng đời tài liệu: tiện ích đọc phiên bản, quyền thấy bản chưa hiện hành, so sánh theo mục §, phạm vi ảnh hưởng, sẵn sàng AI.
 * Mọi hàm nhận ctx gọi NGOÀI ctx.tx (PGlite một kết nối). Quyền bản ghi đi qua lib/access; trạng thái phục vụ đọc từ con trỏ hiện hành.
 */
import type { Queryable } from "@taki/db";
import { DomainError } from "@taki/contracts";
import { aiReadiness, reviewState, splitSections, type AiReadiness } from "@taki/domain";
import type { Ctx } from "../context";
import { iso } from "../http";
import { aclSnapshot, canSeeNonCurrent, decideFor, memberPrincipal, requireDocument, type DocRow } from "./access";
import { lite, membersLite, type MemberLite } from "./common";

export const asQ = (ctx: Ctx): Queryable => ({ query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) });

export interface VersionRow {
  id: string;
  document_id: string;
  version_no: number;
  label: string;
  revision: number;
  content: string;
  content_hash: string;
  content_state: string;
  processing_state: string;
  index_state: string;
  processing_note: string | null;
  author_member_id: string | null;
  change_reason: string | null;
  material_change: boolean;
  restored_from_version_id: string | null;
  source_artifact_id: string | null;
  import_id: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  effective_from: string | null;
  effective_to: string | null;
  replaced_by_version_id: string | null;
  created_at: string;
  updated_at: string;
}

const VERSION_COLS = "id, document_id, version_no, label, revision, content, content_hash, content_state, processing_state, index_state, processing_note, author_member_id, change_reason, material_change, restored_from_version_id, source_artifact_id, import_id, submitted_at, approved_at, effective_from, effective_to, replaced_by_version_id, created_at, updated_at";

function normalizeVersion(r: VersionRow): VersionRow {
  return { ...r, submitted_at: iso(r.submitted_at), approved_at: iso(r.approved_at), effective_from: iso(r.effective_from), effective_to: iso(r.effective_to), created_at: iso(r.created_at)!, updated_at: iso(r.updated_at)! };
}

export async function loadVersions(ctx: Ctx, documentId: string): Promise<VersionRow[]> {
  return (await ctx.q<VersionRow>(`SELECT ${VERSION_COLS} FROM document_versions WHERE document_id = $1 ORDER BY version_no DESC`, [documentId])).map(normalizeVersion);
}

export async function loadVersion(ctx: Ctx, versionId: string): Promise<VersionRow> {
  const v = (await ctx.q<VersionRow>(`SELECT ${VERSION_COLS} FROM document_versions WHERE id = $1`, [versionId]))[0];
  if (!v) throw new DomainError("NOT_FOUND");
  return normalizeVersion(v);
}

/** Phiên bản + tài liệu (kiểm quyền `action` trên tài liệu chứa phiên bản; ngoài quyền đọc → 404). */
export async function requireVersion(ctx: Ctx, versionId: string, action: "read" | "edit" | "submit" | "review" | "publish" | "revoke" = "read"): Promise<{ doc: DocRow; v: VersionRow }> {
  const v = (await ctx.q<{ document_id: string }>("SELECT document_id FROM document_versions WHERE id = $1", [versionId]))[0];
  if (!v) throw new DomainError("NOT_FOUND");
  const doc = await requireDocument(ctx, v.document_id, action);
  return { doc, v: await loadVersion(ctx, versionId) };
}

/** Trạng thái người đọc thường được thấy (lịch sử đã phát hành). Nháp/chờ duyệt/đã duyệt chưa hiệu lực chỉ cho người biên soạn, duyệt, chủ sở hữu (AC15). */
export const PUBLISHED_STATES = new Set(["current", "superseded", "archived", "revoked"]);
export const WORKING_STATES = ["draft", "in_review", "rejected"];

export async function versionVisible(ctx: Ctx, doc: DocRow, v: Pick<VersionRow, "content_state" | "author_member_id">, nonCurrent?: boolean): Promise<boolean> {
  if (PUBLISHED_STATES.has(v.content_state)) return true;
  return nonCurrent ?? (await canSeeNonCurrent(ctx, doc, v.author_member_id));
}

export async function revokedVersionIds(ctx: Ctx, documentId: string): Promise<{ all: boolean; ids: Set<string>; rows: { code: string; version_id: string | null; reason: string; kind: string; revoked_at: string | null }[] }> {
  const rows = (await ctx.q<{ code: string; version_id: string | null; reason: string; kind: string; revoked_at: Date }>("SELECT code, version_id, reason, kind, revoked_at FROM revocations WHERE document_id = $1 ORDER BY revoked_at", [documentId])).map((r) => ({ ...r, revoked_at: iso(r.revoked_at) }));
  return { all: rows.some((r) => !r.version_id), ids: new Set(rows.filter((r) => r.version_id).map((r) => r.version_id!)), rows };
}

/** Lý do không trả nội dung (thu hồi, chặn phục vụ). null = được hiển thị. */
export function withheldReason(doc: DocRow, v: Pick<VersionRow, "id" | "content_state">, revoked: { all: boolean; ids: Set<string> }): string | null {
  if (v.content_state === "revoked" || revoked.all || revoked.ids.has(v.id)) return "Phiên bản đã bị thu hồi; nội dung không mở lại qua ứng dụng";
  if (doc.serving_blocked_reason && PUBLISHED_STATES.has(v.content_state)) return "Tài liệu đang bị chặn phục vụ; nội dung không hiển thị";
  return null;
}

export interface PointerRow { version_id: string | null; release_id: string | null; serving_generation_id: string | null; revision: number }

export async function pointerOf(ctx: Ctx, documentId: string): Promise<PointerRow | null> {
  return (await ctx.q<PointerRow>("SELECT version_id, release_id, serving_generation_id, revision FROM current_pointers WHERE document_id = $1 AND scope_key = 'default'", [documentId]))[0] ?? null;
}

/** Mức sẵn sàng AI của một phiên bản: phát hành và sẵn sàng AI là hai trục riêng (M13, AC16). */
export async function readinessOf(ctx: Ctx, doc: DocRow, v: Pick<VersionRow, "id" | "content_state" | "index_state">, ptr: PointerRow | null, revoked: { all: boolean; ids: Set<string> }): Promise<AiReadiness> {
  const snap = await aclSnapshot(ctx);
  const pol = snap.policies.get(doc.classification);
  return aiReadiness({
    content_state: v.content_state,
    index_state: v.index_state,
    serving_generation: Boolean(ptr && ptr.version_id === v.id && ptr.serving_generation_id),
    blocked: Boolean(doc.serving_blocked_reason) || doc.lifecycle !== "active",
    revoked: revoked.all || revoked.ids.has(v.id),
    ai_allowed: pol?.ai_allowed !== false
  });
}

export function reviewStateOf(ctx: Ctx, doc: DocRow) {
  return reviewState(doc.review_due_at, ctx.today(), Number(ctx.setting("review_window_days", 14)));
}

export async function orgNames(ctx: Ctx): Promise<Map<string, string>> {
  const rows = await ctx.q<{ id: string; name: string }>("SELECT id, name FROM org_units");
  return new Map(rows.map((r) => [r.id, r.name]));
}

export function docSummary(doc: DocRow, people: Map<string, MemberLite>, orgs: Map<string, string>) {
  return {
    id: doc.id,
    code: doc.code,
    title: doc.title,
    type: doc.type,
    classification: doc.classification,
    owner: lite(people, doc.owner_member_id),
    deputy: lite(people, doc.deputy_member_id),
    org_unit: doc.org_unit_id ? { id: doc.org_unit_id, name: orgs.get(doc.org_unit_id) ?? null } : null,
    applies_to: doc.applies_to,
    language: doc.language,
    labels: doc.labels,
    origin: doc.origin,
    review_cycle_days: doc.review_cycle_days,
    review_due_at: doc.review_due_at,
    lifecycle: doc.lifecycle,
    legal_hold: doc.legal_hold,
    serving_blocked_reason: doc.serving_blocked_reason,
    current_version_id: doc.current_version_id,
    version: doc.version
  };
}

export function versionMeta(v: VersionRow, people: Map<string, MemberLite>) {
  return {
    id: v.id,
    document_id: v.document_id,
    version_no: v.version_no,
    label: v.label,
    revision: v.revision,
    content_hash: v.content_hash,
    content_state: v.content_state,
    processing_state: v.processing_state,
    index_state: v.index_state,
    processing_note: v.processing_note,
    author: lite(people, v.author_member_id),
    change_reason: v.change_reason,
    material_change: v.material_change,
    restored_from_version_id: v.restored_from_version_id,
    submitted_at: v.submitted_at,
    approved_at: v.approved_at,
    effective_from: v.effective_from,
    effective_to: v.effective_to,
    replaced_by_version_id: v.replaced_by_version_id,
    updated_at: v.updated_at
  };
}

// ------------------------------------------------------------------ so sánh theo mục §

export interface SectionBlock {
  path: string;
  title: string;
  text: string;
}

/** Gộp các phần của cùng một mục § (splitSections tách mục dài thành nhiều đoạn tìm kiếm). */
export function sectionBlocks(content: string): SectionBlock[] {
  const out: SectionBlock[] = [];
  for (const s of splitSections(content)) {
    const last = out[out.length - 1];
    if (last && last.path === s.section_path) last.text = `${last.text}\n\n${s.text}`;
    else out.push({ path: s.section_path, title: s.section_title ?? s.section_path, text: s.text });
  }
  return out;
}

function lcs<T>(a: T[], b: T[]): { kind: "same" | "removed" | "added"; value: T }[] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { kind: "same" | "removed" | "added"; value: T }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", value: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ kind: "removed", value: a[i++] });
    else out.push({ kind: "added", value: b[j++] });
  }
  while (i < n) out.push({ kind: "removed", value: a[i++] });
  while (j < m) out.push({ kind: "added", value: b[j++] });
  return out;
}

const sentences = (p: string) => p.split(/(?<=[.!?;])\s+/).map((s) => s.trim()).filter(Boolean);
const paragraphs = (t: string) => t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

export interface ParagraphChange {
  kind: "same" | "added" | "removed" | "modified";
  a: string | null;
  b: string | null;
  added_sentences?: string[];
  removed_sentences?: string[];
}

export interface SectionChange {
  path: string;
  title: string;
  change: "added" | "removed" | "modified" | "unchanged";
  a_text: string | null;
  b_text: string | null;
  paragraphs: ParagraphChange[];
}

/** So sánh hai nội dung theo mục §: Thêm / Sửa / Bỏ; mỗi mục sửa có chi tiết đoạn + câu thêm/bỏ. */
export function diffSections(aContent: string, bContent: string): { sections: SectionChange[]; summary: { added: number; removed: number; modified: number; unchanged: number } } {
  const A = sectionBlocks(aContent);
  const B = sectionBlocks(bContent);
  const aMap = new Map(A.map((s) => [s.path, s]));
  const bPaths = new Set(B.map((s) => s.path));
  const sections: SectionChange[] = [];
  for (const b of B) {
    const a = aMap.get(b.path);
    if (!a) {
      sections.push({ path: b.path, title: b.title, change: "added", a_text: null, b_text: b.text, paragraphs: paragraphs(b.text).map((p) => ({ kind: "added", a: null, b: p })) });
      continue;
    }
    if (a.text === b.text && a.title === b.title) {
      sections.push({ path: b.path, title: b.title, change: "unchanged", a_text: a.text, b_text: b.text, paragraphs: [] });
      continue;
    }
    const ops = lcs(paragraphs(a.text), paragraphs(b.text));
    const paras: ParagraphChange[] = [];
    for (let k = 0; k < ops.length; k++) {
      const o = ops[k];
      const next = ops[k + 1];
      if (o.kind === "removed" && next?.kind === "added") {
        const s = lcs(sentences(o.value), sentences(next.value));
        paras.push({ kind: "modified", a: o.value, b: next.value, added_sentences: s.filter((x) => x.kind === "added").map((x) => x.value), removed_sentences: s.filter((x) => x.kind === "removed").map((x) => x.value) });
        k++;
      } else paras.push({ kind: o.kind, a: o.kind === "added" ? null : o.value, b: o.kind === "removed" ? null : o.value });
    }
    sections.push({ path: b.path, title: b.title, change: "modified", a_text: a.text, b_text: b.text, paragraphs: paras });
  }
  for (const a of A) if (!bPaths.has(a.path)) sections.push({ path: a.path, title: a.title, change: "removed", a_text: a.text, b_text: null, paragraphs: paragraphs(a.text).map((p) => ({ kind: "removed", a: p, b: null })) });
  const summary = { added: 0, removed: 0, modified: 0, unchanged: 0 };
  for (const s of sections) summary[s.change]++;
  return { sections, summary };
}

// ------------------------------------------------------------------ phạm vi ảnh hưởng (chỉ đọc bảng của nhóm khác)

export interface Impact {
  sops: { id: string; code: string; version_label: string; version_id: string; state: string; title: string; uses_version: boolean }[];
  runs: { id: string; code: string; state: string; sop_code: string; sop_version_label: string; version_id: string; uses_version: boolean }[];
  readings: { id: string; code: string; title: string; state: string; version_id: string; version_label: string; targets: number; acknowledged: number; due_at: string | null; uses_version: boolean }[];
  bundles: { bundle_id: string; code: string; bundle_state: string; version_no: number; state: string; version_id: string | null; source_label: string | null; agent_name: string | null; uses_version: boolean }[];
  download_links_active: number;
  version_id: string | null;
  version_label: string | null;
  as_of: string;
}

/** SOP, lượt chạy, đợt đọc, gói agent đang dùng tài liệu (và bản `versionId`). Người xem đã được kiểm quyền đọc tài liệu trước khi gọi. */
export async function impactOf(ctx: Ctx, doc: DocRow, versionId: string | null): Promise<Impact> {
  const sops = await ctx.q<{ id: string; code: string; version_label: string; version_id: string; state: string; title: string }>("SELECT id, code, version_label, version_id, state, title FROM sop_definitions WHERE document_id = $1 ORDER BY code, version_label", [doc.id]);
  const runs = await ctx.q<{ id: string; code: string; state: string; sop_code: string; sop_version_label: string; version_id: string }>("SELECT r.id, r.code, r.state, s.code AS sop_code, s.version_label AS sop_version_label, s.version_id FROM process_runs r JOIN sop_definitions s ON s.id = r.sop_definition_id WHERE s.document_id = $1 AND r.state IN ('created','running','waiting') ORDER BY r.code", [doc.id]);
  const readings = await ctx.q<{ id: string; code: string; title: string; state: string; version_id: string; version_label: string; targets: number; acknowledged: number; due_at: Date | null }>(
    `SELECT a.id, a.code, a.title, a.state, a.version_id, v.label AS version_label, a.due_at,
            (SELECT count(*)::int FROM reading_targets t WHERE t.assignment_id = a.id AND t.state <> 'removed') AS targets,
            (SELECT count(*)::int FROM reading_targets t WHERE t.assignment_id = a.id AND t.state = 'acknowledged') AS acknowledged
       FROM reading_assignments a JOIN document_versions v ON v.id = a.version_id WHERE a.document_id = $1 AND a.state = 'active' ORDER BY a.created_at DESC`,
    [doc.id]
  );
  const bundles = await ctx.q<{ bundle_id: string; code: string; bundle_state: string; version_no: number; state: string; version_id: string | null; source_label: string | null; agent_name: string | null }>(
    `SELECT b.id AS bundle_id, b.code, b.state AS bundle_state, bv.version_no, bv.state, s->>'version_id' AS version_id, s->>'label' AS source_label, ag.name AS agent_name
       FROM bundle_versions bv CROSS JOIN LATERAL jsonb_array_elements(bv.sources) s JOIN knowledge_bundles b ON b.id = bv.bundle_id LEFT JOIN agents ag ON ag.id = b.agent_id
      WHERE s->>'document_id' = $1 AND bv.state IN ('draft','review','active','proposed_update','suspended') ORDER BY b.code, bv.version_no`,
    [doc.id]
  );
  const links = (await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM download_tokens WHERE document_id = $1 AND expires_at > $2", [doc.id, ctx.nowIso()]))[0]?.n ?? 0;
  const label = versionId ? (await ctx.q<{ label: string }>("SELECT label FROM document_versions WHERE id = $1", [versionId]))[0]?.label ?? null : null;
  return {
    sops: sops.map((s) => ({ ...s, uses_version: s.version_id === versionId })),
    runs: runs.map((r) => ({ ...r, uses_version: r.version_id === versionId })),
    readings: readings.map((r) => ({ ...r, due_at: iso(r.due_at), uses_version: r.version_id === versionId })),
    bundles: bundles.map((b) => ({ ...b, version_no: Number(b.version_no), uses_version: b.version_id === versionId })),
    download_links_active: Number(links),
    version_id: versionId,
    version_label: label,
    as_of: ctx.nowIso()
  };
}

// ------------------------------------------------------------------ người duyệt

/** Người có thể duyệt tài liệu: vai trò có approval.decide + grant review trên tài liệu (deny thắng). */
export async function eligibleReviewers(ctx: Ctx, doc: DocRow): Promise<string[]> {
  const rows = await ctx.q<{ id: string }>("SELECT m.id FROM members m JOIN memberships ms ON ms.member_id = m.id WHERE m.status = 'active' AND ms.status = 'active' AND (ms.roles && ARRAY['reviewer']::text[]) ORDER BY m.display_name");
  const snap = await aclSnapshot(ctx);
  const out: string[] = [];
  for (const r of rows) {
    const p = await memberPrincipal(ctx, r.id);
    if (decideFor(snap, [p], doc, "review").allowed) out.push(r.id);
  }
  return out;
}

export async function reviewerCheck(ctx: Ctx, doc: DocRow, memberId: string): Promise<string | null> {
  const m = (await ctx.q<{ id: string; status: string }>("SELECT id, status FROM members WHERE id = $1", [memberId]))[0];
  if (!m || m.status !== "active") return "Không có thành viên đang hoạt động này";
  const p = await memberPrincipal(ctx, memberId);
  if (!p.roles.includes("reviewer")) return "Người này không có vai trò người duyệt";
  const snap = await aclSnapshot(ctx);
  if (!decideFor(snap, [p], doc, "review").allowed) return "Người này không có quyền duyệt tài liệu (grant review)";
  return null;
}

/** Những người đã đóng góp nội dung cho phiên bản (tác giả + người đã lưu nháp). Dùng tách tác giả với người duyệt. */
export async function contributorsOf(ctx: Ctx, v: Pick<VersionRow, "id" | "author_member_id">): Promise<string[]> {
  const rows = await ctx.q<{ saved_by: string }>("SELECT DISTINCT saved_by FROM draft_revisions WHERE version_id = $1 AND outcome = 'saved'", [v.id]);
  return [...new Set([v.author_member_id, ...rows.map((r) => r.saved_by)].filter(Boolean) as string[])];
}

export async function peopleFor(ctx: Ctx, ids: (string | null | undefined)[]) {
  return membersLite(ctx, ids);
}

/** Giờ địa phương Asia/Ho_Chi_Minh dạng "25/11/2026 08:00" cho thông điệp. */
export function vnText(isoStr: string | null): string {
  if (!isoStr) return "Chưa đặt";
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(isoStr));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}/${g("month")}/${g("year")} ${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
}
