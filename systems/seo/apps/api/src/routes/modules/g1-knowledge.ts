/**
 * S05 Bộ não doanh nghiệp và ngành (/knowledge).
 * - Nguồn có owner, quyền dùng, hiệu lực, review_due (quá hạn = stale), checksum, mức tin cậy; state machine
 *   imported → parsed → reviewed → active → superseded/revoked (SOURCE_TRANSITIONS của @taki/domain).
 * - Nhập nguồn: văn bản dán vào, giới hạn kích thước, làm sạch HTML, cắt đoạn có locator, gắn cờ prompt injection
 *   (tài liệu là DỮ LIỆU, không là lệnh), lưu checksum; trùng checksum bị chặn.
 * - Truy xuất: lọc quyền/trạng thái/hiệu lực/phiên bản TRƯỚC khi tìm (T002, T035, T036); đoạn bị gắn cờ injection
 *   không vào ngữ cảnh agent (T032); trả danh sách đoạn bị loại và lý do (không trả nội dung đoạn bị loại).
 * - Không dùng số tài liệu đã nạp làm bằng chứng AI hiểu đúng: hiển thị bộ đánh giá hiểu ngành.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zReason } from "@taki/contracts";
import { SOURCE_TRANSITIONS, assertTransition, detectPromptInjection, newId, ratio, sanitizeHtml } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";
import { iso, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion } from "../../lib/scope";
import { DNA_QUESTIONS, TOPICS, TOPIC_LABEL, ensureDnaQuestions, excerpt, today, topicOf, userNames } from "./g1-shared";

export const MAX_IMPORT_CHARS = 100_000;
const CHUNK_TARGET = 900;

const KINDS = ["product_doc", "price_list", "policy", "case_study", "expert_qa", "faq", "sales_script", "glossary", "brand_guide", "research", "web_page", "other"] as const;
const RIGHTS = ["public", "internal_only", "licensed", "restricted"] as const;
const TRUST = ["official", "expert_verified", "unverified", "third_party"] as const;
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ngày dạng YYYY-MM-DD");

export const STATE_LABEL: Record<string, string> = { imported: "đã nhập", parsed: "đã phân tích", reviewed: "đã xem xét", active: "đang hiệu lực", superseded: "bị thay thế", revoked: "bị thu hồi" };

/** Làm sạch văn bản dán vào: bỏ thẻ HTML/script, ký tự điều khiển, chuẩn hoá khoảng trắng. */
export function cleanText(raw: string): string {
  const noScripts = sanitizeHtml(raw);
  return noScripts
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Cắt đoạn theo đoạn văn (gộp tới ~900 ký tự), giữ locator "đoạn N (ký tự a-b)".
 * Đoạn văn bị gắn cờ prompt injection được tách riêng (không gộp) để nội dung hợp lệ bên cạnh vẫn dùng được.
 */
export function chunkText(text: string, isolate: (p: string) => boolean = (p) => detectPromptInjection(p).length > 0): { locator: string; text: string }[] {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const out: { locator: string; text: string }[] = [];
  let buf = "";
  let start = 0;
  let pos = 0;
  const flush = () => {
    if (!buf) return;
    out.push({ locator: `đoạn ${out.length + 1} (ký tự ${start + 1}-${start + buf.length})`, text: buf });
    buf = "";
  };
  for (const p of paras) {
    const pieces = p.length > CHUNK_TARGET * 1.5 ? p.match(new RegExp(`[\\s\\S]{1,${CHUNK_TARGET}}(?=\\s|$)`, "g")) ?? [p] : [p];
    for (const piece of pieces) {
      const t = piece.trim();
      if (!t) continue;
      const flagged = isolate(t);
      if (buf && (flagged || buf.length + t.length + 2 > CHUNK_TARGET)) {
        flush();
      }
      if (!buf) start = pos;
      buf = buf ? `${buf}\n\n${t}` : t;
      pos += t.length + 2;
      if (flagged) flush();
    }
  }
  flush();
  return out;
}

export function normTerm(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d");
}

const STOP = new Set(["va", "la", "cua", "cho", "cac", "nhung", "mot", "co", "khong", "duoc", "trong", "voi", "the", "nao", "gi", "and", "the", "for", "with", "this", "that", "nay", "do", "khi", "thi", "de", "tu", "den"]);
export function tokens(s: string): string[] {
  return [...new Set(normTerm(s).split(/[^a-z0-9]+/).filter((t) => t.length >= 2 && !STOP.has(t)))];
}

function termsOf(text: string): string[] {
  return tokens(text).filter((t) => t.length >= 4).slice(0, 16);
}

interface DocRow {
  id: string; title: string; kind: string; owner_user_id: string | null; rights: string; locale: string; effective_from: string | null; effective_until: string | null; review_due: string | null; checksum: string; trust_level: string;
  state: string; revision: number; revoked_reason: string | null; injection_flags: string[]; created_at: Date; updated_at: Date; version: number; topic: string | null; reviewed_by: string | null; reviewed_at: Date | null;
  supersedes_id: string | null; superseded_by_id: string | null; char_count: number | null; project_id: string; chunks?: number; effective_chunks?: number; claims?: number;
}

const DOC_COLS = "d.id, d.project_id, d.title, d.kind, d.owner_user_id, d.rights, d.locale, d.effective_from::text AS effective_from, d.effective_until::text AS effective_until, d.review_due::text AS review_due, d.checksum, d.trust_level, d.state, d.revision, d.revoked_reason, d.injection_flags, d.created_at, d.updated_at, d.version, d.topic, d.reviewed_by, d.reviewed_at, d.supersedes_id, d.superseded_by_id, d.char_count";

export async function loadDoc(ctx: Ctx, id: string): Promise<DocRow> {
  const p = ctx.requireProject();
  const d = (await ctx.q<DocRow>(`SELECT ${DOC_COLS} FROM source_documents d WHERE d.id = $1`, [id]))[0];
  if (!d || d.project_id !== p.id) throw new DomainError("NOT_FOUND");
  return d;
}

function docView(ctx: Ctx, d: DocRow, names: Map<string, string>) {
  const t = today(ctx);
  const stale = d.state === "active" && Boolean(d.review_due && d.review_due < t);
  const expired = Boolean(d.effective_until && d.effective_until < t);
  const topic = topicOf(d.kind, d.topic);
  return {
    id: d.id, title: d.title, kind: d.kind, topic, topic_label: TOPIC_LABEL[topic] ?? topic, rights: d.rights, locale: d.locale, trust_level: d.trust_level, state: d.state, revision: d.revision, version: d.version,
    owner: d.owner_user_id ? { id: d.owner_user_id, name: names.get(d.owner_user_id) ?? d.owner_user_id } : null,
    reviewer: d.reviewed_by ? { id: d.reviewed_by, name: names.get(d.reviewed_by) ?? d.reviewed_by } : null,
    reviewed_at: iso(d.reviewed_at), effective_from: d.effective_from, effective_until: d.effective_until, review_due: d.review_due,
    stale, expired, checksum: d.checksum, injection_flags: d.injection_flags, flagged: d.injection_flags.length > 0, revoked_reason: d.revoked_reason,
    supersedes_id: d.supersedes_id, superseded_by_id: d.superseded_by_id, char_count: d.char_count, chunks: d.chunks ?? null, effective_chunks: d.effective_chunks ?? null, claims: d.claims ?? null,
    created_at: iso(d.created_at), updated_at: iso(d.updated_at),
    next_states: SOURCE_TRANSITIONS[d.state] ?? [],
    usable_for_claims: d.state === "active" && !expired,
    status_note: d.state !== "active" ? `Nguồn ${STATE_LABEL[d.state] ?? d.state}: chưa là nguồn claim chính thức` : stale ? `Quá hạn rà soát từ ${d.review_due}` : expired ? `Hết hiệu lực từ ${d.effective_until}` : null
  };
}

/**
 * Nguồn bị thu hồi/thay thế: vô hiệu đoạn, claim đã xác minh mà không còn bằng chứng khác hiệu lực trở về
 * needs_evidence (AC-S06-01), phát SourceRevoked để consumer vô hiệu changeset phụ thuộc + cảnh báo (T031).
 */
export async function deactivateSource(ctx: Ctx, q: Queryable, doc: { id: string; title: string; version: number }, to: "revoked" | "superseded", note: string) {
  const now = ctx.nowIso();
  await q.query("UPDATE source_chunks SET effective = false WHERE document_id = $1", [doc.id]);
  const affected = (await q.query<{ id: string; status: string; version: number }>("SELECT DISTINCT c.id, c.status, c.version FROM claim_evidence e JOIN claims c ON c.id = e.claim_id WHERE e.document_id = $1", [doc.id])).rows;
  let reopened = 0;
  for (const c of affected) {
    if (c.status !== "verified") continue;
    const other = (await q.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM claim_evidence e JOIN source_documents d ON d.id = e.document_id LEFT JOIN source_chunks k ON k.id = e.chunk_id WHERE e.claim_id = $1 AND e.document_id <> $2 AND d.state = 'active' AND (k.id IS NULL OR k.effective)",
      [c.id, doc.id]
    )).rows[0].n;
    if (other > 0) continue;
    await q.query("UPDATE claims SET status = 'needs_evidence', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
    await q.query("INSERT INTO claim_reviews (id, tenant_id, claim_id, decision, note, reviewer_id, reviewer_type, claim_version, from_status, to_status, created_at) VALUES ($1,$2,$3,'reopen',$4,$5,'user',$6,'verified','needs_evidence',$7)", [newId("crv"), ctx.tenant.id, c.id, `Nguồn '${doc.title}' ${to === "revoked" ? "bị thu hồi" : "bị thay thế"}: cần rà soát lại. ${note}`, ctx.user.id, c.version + 1, now]);
    reopened++;
  }
  await ctx.outbox(q, { aggregate_type: "source_document", aggregate_id: doc.id, aggregate_version: doc.version + 1, type: "SourceRevoked", payload: { to, note, claims: affected.map((c) => c.id) } });
  return { claims_affected: affected.length, claims_reopened: reopened };
}

const zImport = z.strictObject({
  title: z.string().trim().min(3, "Tiêu đề tối thiểu 3 ký tự").max(200),
  kind: z.enum(KINDS),
  rights: z.enum(RIGHTS),
  topic: z.enum(TOPICS).optional(),
  trust_level: z.enum(TRUST).default("unverified"),
  locale: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/).default("vi-VN"),
  effective_from: zDate.nullable().optional(),
  effective_until: zDate.nullable().optional(),
  review_due: zDate.nullable().optional(),
  owner_user_id: z.string().max(80).nullable().optional(),
  supersedes_id: z.string().max(80).nullable().optional(),
  text: z.string().min(20, "Nội dung tối thiểu 20 ký tự").max(MAX_IMPORT_CHARS * 2, `Nội dung vượt giới hạn ${MAX_IMPORT_CHARS.toLocaleString("vi-VN")} ký tự`)
});

export async function registerKnowledge(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/knowledge/sources", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const p = ctx.requireProject();
    const f = z.object({ state: z.string().max(20).optional(), rights: z.string().max(20).optional(), topic: z.string().max(20).optional(), q: z.string().trim().max(200).optional(), stale: z.enum(["1", "0"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<DocRow>(
      `SELECT ${DOC_COLS}, (SELECT count(*)::int FROM source_chunks c WHERE c.document_id = d.id) AS chunks, (SELECT count(*)::int FROM source_chunks c WHERE c.document_id = d.id AND c.effective) AS effective_chunks, (SELECT count(DISTINCT e.claim_id)::int FROM claim_evidence e WHERE e.document_id = d.id) AS claims FROM source_documents d WHERE d.project_id = $1 ORDER BY d.updated_at DESC, d.id`,
      [p.id]
    );
    const names = await userNames(ctx, rows.flatMap((d) => [d.owner_user_id, d.reviewed_by]));
    const all = rows.map((d) => docView(ctx, d, names));
    const q = f.q ? normTerm(f.q) : null;
    const items = all.filter((d) => (!f.state || d.state === f.state) && (!f.rights || d.rights === f.rights) && (!f.topic || d.topic === f.topic) && (!f.stale || (f.stale === "1") === d.stale) && (!q || normTerm(`${d.title} ${d.kind}`).includes(q)));
    const answers = await ctx.q<{ question_no: number; section: string; question: string; confirmation: string }>("SELECT question_no, section, question, confirmation FROM knowledge_answers WHERE project_id = $1 ORDER BY question_no", [p.id]);
    const evals = await ctx.q<{ last_result: string | null }>("SELECT last_result FROM industry_eval_items WHERE project_id = $1", [p.id]);
    const conflicts = await ctx.q<{ n: number }>("SELECT count(*)::int AS n FROM knowledge_conflicts WHERE project_id = $1 AND status = 'open'", [p.id]);
    const sections = [...new Set(DNA_QUESTIONS.map(([s]) => s))].map((s) => {
      const rowsS = answers.filter((a) => a.section === s);
      return { section: s, total: rowsS.length || 5, confirmed: rowsS.filter((a) => a.confirmation === "confirmed").length, draft: rowsS.filter((a) => a.confirmation === "draft").length, needs_expert: rowsS.filter((a) => a.confirmation === "needs_expert").length };
    });
    const gaps = answers.filter((a) => a.confirmation === "missing" || a.confirmation === "needs_expert").map((a) => ({ question_no: a.question_no, section: a.section, question: a.question, confirmation: a.confirmation }));
    const closeRateGap = answers.find((a) => a.question_no === 18 && a.confirmation !== "confirmed");
    const evalRun = evals.filter((e) => e.last_result && e.last_result !== "not_run");
    const stale = all.filter((d) => d.stale);
    const warnings: string[] = ["Số tài liệu đã nạp không chứng minh AI hiểu đúng ngành; xem kết quả bộ đánh giá hiểu ngành"];
    for (const d of stale) warnings.push(`${d.title}: quá hạn rà soát từ ${d.review_due}`);
    if (conflicts[0]?.n) warnings.push(`${conflicts[0].n} mâu thuẫn nguồn đang chờ owner xác nhận; hệ thống không tự chọn bên`);
    const latest = rows.map((d) => iso(d.updated_at)?.slice(0, 10)).filter(Boolean).sort().reverse()[0] ?? null;
    return sendOk(reply, {
      items,
      summary: {
        total: all.length,
        active: all.filter((d) => d.state === "active").length,
        pending_review: all.filter((d) => ["imported", "parsed", "reviewed"].includes(d.state)).length,
        inactive: all.filter((d) => ["superseded", "revoked"].includes(d.state)).length,
        stale: stale.length,
        flagged: all.filter((d) => d.flagged).length,
        by_topic: TOPICS.map((t) => ({ topic: t, label: TOPIC_LABEL[t], total: all.filter((d) => d.topic === t).length, active: all.filter((d) => d.topic === t && d.state === "active").length })),
        note: "Đếm tài liệu chỉ phản ánh khối lượng nạp, không phải mức hiểu của AI"
      },
      dna: { total: answers.length, expected: DNA_QUESTIONS.length, confirmed: answers.filter((a) => a.confirmation === "confirmed").length, draft: answers.filter((a) => a.confirmation === "draft").length, needs_expert: answers.filter((a) => a.confirmation === "needs_expert").length, missing: answers.filter((a) => a.confirmation === "missing").length, sections, gaps: gaps.slice(0, 8), initialized: answers.length > 0 },
      evals: { total: evals.length, run: evalRun.length, pass: evals.filter((e) => e.last_result === "pass").length, abstain_ok: evals.filter((e) => e.last_result === "abstain_ok").length, fail: evals.filter((e) => e.last_result === "fail").length, not_run: evals.filter((e) => !e.last_result || e.last_result === "not_run").length, rate: ratio(evals.filter((e) => e.last_result === "pass" || e.last_result === "abstain_ok").length, evalRun.length, { zero: "Chưa chạy bộ đánh giá" }) },
      open_conflicts: conflicts[0]?.n ?? 0,
      highlight_gap: closeRateGap ? { question_no: 18, title: "Chưa có dữ liệu tỷ lệ chốt", detail: "Chưa xác nhận tỷ lệ chốt tính trên cohort nào (câu 18). AI phải nói chưa biết, không tự suy ra." } : null,
      can: { import: ctx.has("knowledge.manage"), review: ctx.has("knowledge.manage"), claim_review: ctx.has("claim.review") },
      limits: { max_chars: MAX_IMPORT_CHARS }
    }, ctx.meta({ data_through: latest, freshness: stale.length ? "delayed" : "fresh", completeness: answers.length && answers.every((a) => a.confirmation === "confirmed") ? "complete" : "partial", definition_version: "knowledge_v1", warnings }));
  });

  app.get("/api/v1/knowledge/sources/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const d = await loadDoc(ctx, (req.params as { id: string }).id);
    const chunks = await ctx.q<{ id: string; revision: number; locator: string; text: string; effective: boolean; terms: string[] }>("SELECT id, revision, locator, text, effective, terms FROM source_chunks WHERE document_id = $1 ORDER BY id", [d.id]);
    const masked = d.rights === "restricted" && !ctx.has("knowledge.manage");
    const claims = await ctx.q("SELECT DISTINCT c.id, c.assertion, c.status, c.importance FROM claim_evidence e JOIN claims c ON c.id = e.claim_id WHERE e.document_id = $1", [d.id]);
    const dependents = claims.length ? await ctx.q("SELECT DISTINCT l.content_id, ci.title, ci.state FROM content_claim_links l JOIN content_items ci ON ci.id = l.content_id WHERE l.claim_id = ANY($1)", [claims.map((c: any) => c.id)]) : [];
    const versions = await ctx.q<DocRow>(`SELECT ${DOC_COLS} FROM source_documents d WHERE d.project_id = $1 AND (d.id = $2 OR d.id = $3 OR d.superseded_by_id = $4 OR d.supersedes_id = $4)`, [d.project_id, d.supersedes_id ?? "", d.superseded_by_id ?? "", d.id]);
    const verChunks = versions.length ? await ctx.q<{ document_id: string; locator: string; text: string; effective: boolean }>("SELECT document_id, locator, text, effective FROM source_chunks WHERE document_id = ANY($1) ORDER BY id", [versions.map((v) => v.id)]) : [];
    const names = await userNames(ctx, [d.owner_user_id, d.reviewed_by, ...versions.flatMap((v) => [v.owner_user_id, v.reviewed_by])]);
    return sendOk(reply, {
      ...docView(ctx, d, names),
      masked,
      chunks: chunks.map((c) => ({ id: c.id, revision: c.revision, locator: c.locator, effective: c.effective, terms: c.terms, text: masked ? null : c.text, injection_flags: detectPromptInjection(c.text), current_revision: c.revision === d.revision })),
      claims,
      dependents,
      versions: versions.filter((v) => v.id !== d.id).map((v) => ({ ...docView(ctx, v, names), relation: v.superseded_by_id === d.id || v.id === d.supersedes_id ? "older" : "newer", chunks: verChunks.filter((c) => c.document_id === v.id).map((c) => ({ locator: c.locator, effective: c.effective, text: v.rights === "restricted" && !ctx.has("knowledge.manage") ? null : c.text })) }))
    }, ctx.meta({ definition_version: "knowledge_v1" }));
  });

  app.post("/api/v1/knowledge/imports", async (req, reply) =>
    withIdempotency(req, reply, "POST /knowledge/imports", async () => {
      const ctx = req.ctx;
      ctx.require("knowledge.manage");
      const p = ctx.requireProject();
      const body = zImport.parse(req.body ?? {});
      const text = cleanText(body.text);
      if (text.length < 20) throw new DomainError("VALIDATION_FAILED", "Sau khi làm sạch, nội dung còn quá ngắn", { fieldErrors: { text: "Nội dung tối thiểu 20 ký tự văn bản" } });
      if (text.length > MAX_IMPORT_CHARS) throw new DomainError("VALIDATION_FAILED", `Nội dung vượt giới hạn ${MAX_IMPORT_CHARS.toLocaleString("vi-VN")} ký tự; tách thành nhiều tài liệu`, { fieldErrors: { text: "Quá dài" } });
      if (body.effective_from && body.effective_until && body.effective_until < body.effective_from) throw new DomainError("VALIDATION_FAILED", "Ngày hết hiệu lực trước ngày bắt đầu", { fieldErrors: { effective_until: "Không hợp lệ" } });
      const checksum = `sha256:${sha256(text)}`;
      const dup = (await ctx.q<{ id: string; title: string }>("SELECT id, title FROM source_documents WHERE project_id = $1 AND checksum = $2 AND state <> 'revoked'", [p.id, checksum]))[0];
      if (dup) throw new DomainError("CONFLICT", `Nội dung trùng với tài liệu "${dup.title}"`, { context: { document_id: dup.id } });
      let revision = 1;
      if (body.supersedes_id) {
        const old = await loadDoc(ctx, body.supersedes_id);
        if (!["reviewed", "active"].includes(old.state)) throw new DomainError("CONFLICT", "Chỉ tạo phiên bản mới cho nguồn đã xem xét hoặc đang hiệu lực");
        revision = old.revision + 1;
      }
      if (body.owner_user_id) {
        const mem = (await ctx.q<{ project_ids: string[] | null; status: string }>("SELECT project_ids, status FROM memberships WHERE user_id = $1", [body.owner_user_id]))[0];
        if (!mem || mem.status !== "active" || (mem.project_ids && !mem.project_ids.includes(p.id))) throw new DomainError("VALIDATION_FAILED", "Owner phải là thành viên có quyền với dự án", { fieldErrors: { owner_user_id: "Không hợp lệ" } });
      }
      const chunks = chunkText(text);
      const flags = new Set<string>();
      const chunkFlags = chunks.map((c) => {
        const f = detectPromptInjection(c.text);
        f.forEach((x) => flags.add(x));
        return f;
      });
      const id = newId("doc");
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query(
          "INSERT INTO source_documents (id, tenant_id, project_id, title, kind, owner_user_id, rights, locale, effective_from, effective_until, review_due, checksum, trust_level, state, revision, revoked_reason, storage_ref, injection_flags, created_at, updated_at, version, topic, supersedes_id, char_count) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'imported',$14,NULL,$15,$16,$17,$17,1,$18,$19,$20)",
          [id, ctx.tenant.id, p.id, body.title, body.kind, body.owner_user_id ?? ctx.user.id, body.rights, body.locale, body.effective_from ?? null, body.effective_until ?? null, body.review_due ?? null, checksum, body.trust_level, revision, `inline://${ctx.tenant.id}/knowledge/${id}`, [...flags], now, body.topic ?? null, body.supersedes_id ?? null, text.length]
        );
        for (let i = 0; i < chunks.length; i++) {
          await q.query("INSERT INTO source_chunks (id, tenant_id, document_id, revision, locator, text, effective, terms) VALUES ($1,$2,$3,$4,$5,$6,true,$7)", [`${id}_c${String(i + 1).padStart(3, "0")}`, ctx.tenant.id, id, revision, chunks[i].locator, chunks[i].text, termsOf(chunks[i].text)]);
        }
        assertTransition("source", SOURCE_TRANSITIONS, "imported", "parsed");
        await q.query("UPDATE source_documents SET state = 'parsed', updated_at = $2 WHERE id = $1", [id, now]);
        await ctx.audit(q, { action: "knowledge.import", object_type: "source_document", object_id: id, summary: `Nhập "${body.title}" (${body.rights}): ${text.length} ký tự, ${chunks.length} đoạn${flags.size ? `, ${chunkFlags.filter((f) => f.length).length} đoạn bị gắn cờ prompt injection (chỉ là dữ liệu, không thực thi)` : ""}`, after: { checksum, chunks: chunks.length, flags: [...flags] } });
      });
      return {
        status: 201,
        body: {
          data: {
            id, state: "parsed", revision, checksum, char_count: text.length, chunk_count: chunks.length, injection_flags: [...flags],
            chunks_preview: chunks.slice(0, 6).map((c, i) => ({ locator: c.locator, text: excerpt(c.text, 320), injection_flags: chunkFlags[i] })),
            note: flags.size ? "Tài liệu có câu giống lệnh điều khiển agent: được giữ như dữ liệu, đoạn bị gắn cờ không vào ngữ cảnh truy xuất" : "Đã phân tích; cần xem xét và kích hoạt trước khi dùng làm nguồn claim"
          },
          meta: ctx.meta()
        }
      };
    }, { required: true })
  );

  /** Chuyển trạng thái nguồn (Duyệt tri thức): reviewed / active / superseded / revoked. */
  app.post("/api/v1/knowledge/reviews", async (req, reply) =>
    withIdempotency(req, reply, "POST /knowledge/reviews", async () => {
      const ctx = req.ctx;
      ctx.require("knowledge.manage");
      const body = z.strictObject({ document_id: z.string().min(1).max(80), to: z.enum(["parsed", "reviewed", "active", "superseded", "revoked"]), expected_version: z.number().int(), reason: z.string().trim().max(2000).optional(), acknowledge_flags: z.boolean().optional() }).parse(req.body ?? {});
      const d = await loadDoc(ctx, body.document_id);
      assertVersion(d.version, body.expected_version, "Nguồn tri thức");
      assertTransition("source", SOURCE_TRANSITIONS, d.state, body.to);
      const now = ctx.nowIso();
      if ((body.to === "revoked" || body.to === "superseded") && (!body.reason || body.reason.length < 5)) throw new DomainError("VALIDATION_FAILED", "Cần ghi lý do tối thiểu 5 ký tự", { fieldErrors: { reason: "Bắt buộc" } });
      if (body.to === "active") {
        if (d.injection_flags.length && !body.acknowledge_flags) throw new DomainError("HARD_BLOCKER", "Nguồn có đoạn giống lệnh điều khiển agent (prompt injection). Xác nhận đã xem: các đoạn bị gắn cờ sẽ bị loại khỏi truy xuất", { context: { injection_flags: d.injection_flags } });
        if (d.effective_until && d.effective_until < today(ctx)) throw new DomainError("CONFLICT", `Nguồn đã hết hiệu lực từ ${d.effective_until}`);
      }
      const out = await ctx.tx(async (q) => {
        let effects: Record<string, unknown> = {};
        if (body.to === "reviewed") {
          await q.query("UPDATE source_documents SET state = 'reviewed', reviewed_by = $2, reviewed_at = $3, updated_at = $3, version = version + 1 WHERE id = $1", [d.id, ctx.user.id, now]);
        } else if (body.to === "active") {
          await q.query("UPDATE source_documents SET state = 'active', updated_at = $2, version = version + 1 WHERE id = $1", [d.id, now]);
          if (d.supersedes_id) {
            const old = (await q.query<{ id: string; title: string; state: string; version: number }>("SELECT id, title, state, version FROM source_documents WHERE id = $1 AND project_id = $2", [d.supersedes_id, d.project_id])).rows[0];
            if (old && old.state === "active") {
              await q.query("UPDATE source_documents SET state = 'superseded', superseded_by_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [old.id, d.id, now]);
              effects = { superseded: old.id, ...(await deactivateSource(ctx, q, old, "superseded", `Thay bằng phiên bản ${d.revision}`)) };
            } else if (old) {
              await q.query("UPDATE source_documents SET superseded_by_id = $2 WHERE id = $1", [old.id, d.id]);
            }
          }
        } else if (body.to === "revoked" || body.to === "superseded") {
          await q.query("UPDATE source_documents SET state = $2, revoked_reason = CASE WHEN $2 = 'revoked' THEN $3 ELSE revoked_reason END, updated_at = $4, version = version + 1 WHERE id = $1", [d.id, body.to, body.reason, now]);
          effects = await deactivateSource(ctx, q, d, body.to, body.reason ?? "");
        } else {
          await q.query("UPDATE source_documents SET state = $2, updated_at = $3, version = version + 1 WHERE id = $1", [d.id, body.to, now]);
        }
        await ctx.audit(q, { action: `knowledge.${body.to}`, object_type: "source_document", object_id: d.id, summary: `Nguồn "${d.title}": ${STATE_LABEL[d.state]} → ${STATE_LABEL[body.to]}${body.reason ? `. Lý do: ${body.reason}` : ""}`, before: { state: d.state }, after: { state: body.to, ...effects } });
        return effects;
      });
      return { status: 200, body: { data: { id: d.id, state: body.to, version: d.version + 1, effects: out }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- 40 câu hỏi DNA ----------
  /** Bộ câu hỏi mẫu (dùng ở wizard trước khi có dự án). Không chứa dữ liệu tenant. */
  app.get("/api/v1/knowledge/dna/template", async (req, reply) => {
    const ctx = req.ctx;
    return sendOk(reply, { questions: DNA_QUESTIONS.map(([section, question], i) => ({ question_no: i + 1, section, question })) }, ctx.meta({ definition_version: "dna_v1" }));
  });

  app.get("/api/v1/knowledge/dna", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const p = ctx.requireProject();
    const rows = await ctx.q<{ id: string; question_no: number; section: string; question: string; answer: string | null; source_document_id: string | null; owner_user_id: string | null; confirmation: string; updated_at: Date; version: number }>("SELECT id, question_no, section, question, answer, source_document_id, owner_user_id, confirmation, updated_at, version FROM knowledge_answers WHERE project_id = $1 ORDER BY question_no", [p.id]);
    const names = await userNames(ctx, rows.map((r) => r.owner_user_id));
    const docs = await ctx.q<{ id: string; title: string; state: string }>("SELECT id, title, state FROM source_documents WHERE project_id = $1 AND state = 'active' ORDER BY title", [p.id]);
    const sections = [...new Set(rows.map((r) => r.section))].map((s) => ({ section: s, items: rows.filter((r) => r.section === s).map((r) => ({ ...r, owner: r.owner_user_id ? { id: r.owner_user_id, name: names.get(r.owner_user_id) ?? r.owner_user_id } : null, source_title: docs.find((d) => d.id === r.source_document_id)?.title ?? null, updated_at: iso(r.updated_at) })) }));
    return sendOk(reply, { sections, progress: { total: rows.length, confirmed: rows.filter((r) => r.confirmation === "confirmed").length, draft: rows.filter((r) => r.confirmation === "draft").length, needs_expert: rows.filter((r) => r.confirmation === "needs_expert").length, missing: rows.filter((r) => r.confirmation === "missing").length }, initialized: rows.length > 0, active_sources: docs, can_edit: ctx.has("knowledge.manage") }, ctx.meta({ completeness: rows.length && rows.every((r) => r.confirmation === "confirmed") ? "complete" : "partial" }));
  });

  app.post("/api/v1/knowledge/dna/init", async (req, reply) =>
    withIdempotency(req, reply, "POST /knowledge/dna/init", async () => {
      const ctx = req.ctx;
      ctx.require("knowledge.manage");
      const p = ctx.requireProject();
      z.strictObject({}).parse(req.body ?? {});
      const created = await ctx.tx(async (q) => {
        const n = await ensureDnaQuestions(q, ctx.tenant.id, p.id, ctx.nowIso());
        await ctx.audit(q, { action: "knowledge.dna_init", object_type: "project", object_id: p.id, summary: `Tạo bộ câu hỏi DNA: thêm ${n} câu còn thiếu` });
        return n;
      });
      return { status: 201, body: { data: { created, total: DNA_QUESTIONS.length }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.patch("/api/v1/knowledge/dna/:no", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /knowledge/dna/:no", async () => {
      const ctx = req.ctx;
      ctx.require("knowledge.manage");
      const p = ctx.requireProject();
      const no = Number((req.params as { no: string }).no);
      if (!Number.isInteger(no) || no < 1 || no > 40) throw new DomainError("NOT_FOUND");
      const body = z.strictObject({ answer: z.string().trim().max(4000).nullable(), confirmation: z.enum(["missing", "draft", "confirmed", "needs_expert"]), source_document_id: z.string().max(80).nullable().optional(), expected_version: z.number().int() }).parse(req.body ?? {});
      const row = (await ctx.q<{ id: string; answer: string | null; confirmation: string; version: number; source_document_id: string | null }>("SELECT id, answer, confirmation, version, source_document_id FROM knowledge_answers WHERE project_id = $1 AND question_no = $2", [p.id, no]))[0];
      if (!row) throw new DomainError("NOT_FOUND", "Chưa tạo bộ câu hỏi DNA cho dự án");
      assertVersion(row.version, body.expected_version, "Câu trả lời DNA");
      const answer = body.answer ? body.answer : null;
      if (body.confirmation === "confirmed" && !answer) throw new DomainError("VALIDATION_FAILED", "Không xác nhận câu trả lời trống; chọn 'Cần chuyên gia' nếu chưa biết", { fieldErrors: { answer: "Bắt buộc khi xác nhận" } });
      if (body.source_document_id) {
        const d = (await ctx.q<{ state: string }>("SELECT state FROM source_documents WHERE id = $1 AND project_id = $2", [body.source_document_id, p.id]))[0];
        if (!d) throw new DomainError("VALIDATION_FAILED", "Nguồn không thuộc dự án", { fieldErrors: { source_document_id: "Không hợp lệ" } });
        if (d.state !== "active") throw new DomainError("VALIDATION_FAILED", "Chỉ dẫn nguồn đang hiệu lực", { fieldErrors: { source_document_id: "Nguồn chưa hiệu lực" } });
      }
      const now = ctx.nowIso();
      await ctx.tx(async (q) => {
        await q.query("UPDATE knowledge_answers SET answer = $2, confirmation = $3, source_document_id = $4, owner_user_id = $5, updated_at = $6, version = version + 1 WHERE id = $1", [row.id, answer, body.confirmation, body.source_document_id === undefined ? row.source_document_id : body.source_document_id, ctx.user.id, now]);
        await ctx.audit(q, { action: "knowledge.dna_answer", object_type: "knowledge_answer", object_id: row.id, summary: `Câu ${no}: ${row.confirmation} → ${body.confirmation}`, before: { confirmation: row.confirmation }, after: { confirmation: body.confirmation } });
      });
      return { status: 200, body: { data: { question_no: no, confirmation: body.confirmation, version: row.version + 1 }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- Bộ đánh giá hiểu ngành ----------
  app.get("/api/v1/knowledge/evals", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const p = ctx.requireProject();
    const rows = await ctx.q<{ id: string; kind: string; question: string; expected: string; approved_by: string | null; last_result: string | null; last_run_at: Date | null }>("SELECT id, kind, question, expected, approved_by, last_result, last_run_at FROM industry_eval_items WHERE project_id = $1 ORDER BY id", [p.id]);
    const names = await userNames(ctx, rows.map((r) => r.approved_by));
    const run = rows.filter((r) => r.last_result && r.last_result !== "not_run");
    const ok = rows.filter((r) => r.last_result === "pass" || r.last_result === "abstain_ok");
    return sendOk(reply, {
      items: rows.map((r) => ({ ...r, approved_by_name: r.approved_by ? names.get(r.approved_by) ?? r.approved_by : null, last_run_at: iso(r.last_run_at) })),
      summary: { total: rows.length, run: run.length, pass: rows.filter((r) => r.last_result === "pass").length, abstain_ok: rows.filter((r) => r.last_result === "abstain_ok").length, fail: rows.filter((r) => r.last_result === "fail").length, not_run: rows.length - run.length, unapproved: rows.filter((r) => !r.approved_by).length, rate: ratio(ok.length, run.length, { zero: "Chưa chạy bộ đánh giá" }) },
      definition: "Đạt = trả lời đúng có trích nguồn chính xác, HOẶC nói 'chưa biết/cần chuyên gia' khi đáp án chuẩn là chưa xác định (abstain_ok). Chỉ đếm câu có đáp án do chuyên gia duyệt.",
      can: { create: ctx.has("knowledge.manage"), approve: ctx.has("claim.review") }
    }, ctx.meta({ definition_version: "industry_eval_v1" }));
  });

  app.post("/api/v1/knowledge/evals", async (req, reply) =>
    withIdempotency(req, reply, "POST /knowledge/evals", async () => {
      const ctx = req.ctx;
      ctx.require("knowledge.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ kind: z.enum(["knowledge", "intent_url", "claim", "prompt_injection", "unauthorized_mutation"]), question: z.string().trim().min(5).max(500), expected: z.string().trim().min(2).max(1000) }).parse(req.body ?? {});
      const id = newId("eval");
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO industry_eval_items (id, tenant_id, project_id, kind, question, expected, approved_by, last_result, last_run_at) VALUES ($1,$2,$3,$4,$5,$6,NULL,'not_run',NULL)", [id, ctx.tenant.id, p.id, body.kind, body.question, body.expected]);
        await ctx.audit(q, { action: "knowledge.eval_create", object_type: "industry_eval_item", object_id: id, summary: `Thêm câu đánh giá hiểu ngành (chờ chuyên gia duyệt đáp án): ${body.question}` });
      });
      return { status: 201, body: { data: { id, last_result: "not_run", approved_by: null }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/knowledge/evals/:id/approve", async (req, reply) =>
    withIdempotency(req, reply, "POST /knowledge/evals/:id/approve", async () => {
      const ctx = req.ctx;
      ctx.require("claim.review");
      const p = ctx.requireProject();
      z.strictObject({}).parse(req.body ?? {});
      const id = (req.params as { id: string }).id;
      const row = (await ctx.q<{ id: string; approved_by: string | null }>("SELECT id, approved_by FROM industry_eval_items WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!row) throw new DomainError("NOT_FOUND");
      if (row.approved_by) throw new DomainError("CONFLICT", "Đáp án đã được duyệt");
      await ctx.tx(async (q) => {
        await q.query("UPDATE industry_eval_items SET approved_by = $2 WHERE id = $1", [id, ctx.user.id]);
        await ctx.audit(q, { action: "knowledge.eval_approve", object_type: "industry_eval_item", object_id: id, summary: "Chuyên gia duyệt đáp án chuẩn" });
      });
      return { status: 200, body: { data: { id, approved_by: ctx.user.id }, meta: ctx.meta() } };
    }, { required: true })
  );

  // ---------- Thử truy xuất ----------
  app.get("/api/v1/knowledge/retrieve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const p = ctx.requireProject();
    const f = z.object({ q: z.string().trim().min(2, "Nhập ít nhất 2 ký tự").max(300), purpose: z.enum(["public", "internal"]).default("public"), limit: z.coerce.number().int().min(1).max(20).default(8) }).parse(req.query ?? {});
    const t = today(ctx);
    const allowedRights = f.purpose === "public" ? ["public"] : ["public", "licensed", "internal_only"];
    // Lọc quyền + trạng thái + hiệu lực + phiên bản NGAY trong truy vấn, trước khi chấm điểm (T002/T035/T036).
    const eligible = await ctx.q<{ id: string; document_id: string; revision: number; locator: string; text: string; terms: string[]; title: string; rights: string; trust_level: string; doc_revision: number; kind: string }>(
      `SELECT c.id, c.document_id, c.revision, c.locator, c.text, c.terms, d.title, d.rights, d.trust_level, d.revision AS doc_revision, d.kind
       FROM source_chunks c JOIN source_documents d ON d.id = c.document_id
       WHERE d.project_id = $1 AND d.state = 'active' AND c.effective AND c.revision = d.revision
         AND (d.effective_from IS NULL OR d.effective_from <= $2::date) AND (d.effective_until IS NULL OR d.effective_until >= $2::date)
         AND d.rights = ANY($3)`,
      [p.id, t, allowedRights]
    );
    const eligibleIds = new Set(eligible.map((c) => c.id));
    const meta = await ctx.q<{ id: string; document_id: string; locator: string; revision: number; effective: boolean; title: string; state: string; rights: string; effective_from: string | null; effective_until: string | null; doc_revision: number; text: string }>(
      "SELECT c.id, c.document_id, c.locator, c.revision, c.effective, d.title, d.state, d.rights, d.effective_from::text AS effective_from, d.effective_until::text AS effective_until, d.revision AS doc_revision, c.text FROM source_chunks c JOIN source_documents d ON d.id = c.document_id WHERE d.project_id = $1 ORDER BY d.title, c.id",
      [p.id]
    );
    const excluded: { chunk_id: string; document_id: string; document_title: string; locator: string; reasons: string[] }[] = [];
    const flaggedIds = new Set<string>();
    for (const c of meta) {
      const reasons: string[] = [];
      const inj = detectPromptInjection(c.text);
      if (!eligibleIds.has(c.id)) {
        if (c.state !== "active") reasons.push(`Nguồn ${STATE_LABEL[c.state] ?? c.state}: chưa/không còn là nguồn hiệu lực`);
        if (!c.effective) reasons.push("Đoạn đã hết hiệu lực");
        if (c.revision !== c.doc_revision) reasons.push(`Đoạn thuộc phiên bản cũ (rev ${c.revision}, hiện tại rev ${c.doc_revision})`);
        if (c.effective_until && c.effective_until < t) reasons.push(`Nguồn hết hiệu lực từ ${c.effective_until}`);
        if (c.effective_from && c.effective_from > t) reasons.push(`Nguồn chưa có hiệu lực tới ${c.effective_from}`);
        if (!allowedRights.includes(c.rights)) reasons.push(c.rights === "restricted" ? "Quyền hạn chế: không đưa vào truy xuất" : `Quyền ${c.rights === "internal_only" ? "chỉ dùng nội bộ" : c.rights}: không dùng cho nội dung công khai`);
      }
      if (inj.length) {
        reasons.push("Đoạn giống lệnh điều khiển agent (prompt injection): giữ như dữ liệu, không đưa vào ngữ cảnh");
        flaggedIds.add(c.id);
      }
      if (reasons.length) excluded.push({ chunk_id: c.id, document_id: c.document_id, document_title: c.title, locator: c.locator, reasons });
    }
    const qt = tokens(f.q);
    const scored = eligible
      .filter((c) => !flaggedIds.has(c.id))
      .map((c) => {
        const hay = new Set(tokens(`${c.text} ${c.terms.join(" ")} ${c.title}`));
        const matched = qt.filter((x) => hay.has(x));
        return { c, matched, score: qt.length ? matched.length / qt.length : 0 };
      })
      .filter((x) => x.matched.length > 0 && x.matched.length >= Math.ceil(qt.length / 2))
      .sort((a, b) => b.score - a.score || a.c.id.localeCompare(b.c.id))
      .slice(0, f.limit);
    return sendOk(reply, {
      query: f.q,
      purpose: f.purpose,
      allowed_rights: allowedRights,
      eligible_chunks: eligible.length - [...flaggedIds].filter((id) => eligibleIds.has(id)).length,
      results: scored.map(({ c, matched, score }) => ({ chunk_id: c.id, document_id: c.document_id, document_title: c.title, locator: c.locator, revision: c.revision, rights: c.rights, trust_level: c.trust_level, score: Math.round(score * 100) / 100, matched_terms: matched, text: c.text, citation: `${c.title} · ${c.locator} · phiên bản ${c.revision}` })),
      excluded: excluded.slice(0, 60),
      excluded_total: excluded.length,
      answer_policy: scored.length ? "Chỉ trả lời từ các đoạn trên và trích dẫn locator" : "Không có đoạn hợp lệ: phải trả lời 'chưa có dữ liệu', không suy đoán",
      method: "Lọc quyền, trạng thái active, hiệu lực và phiên bản trong truy vấn trước; sau đó so khớp từ khoá, cần khớp ít nhất một nửa từ của câu hỏi (bản demo, không dùng embedding)"
    }, ctx.meta({ definition_version: "retrieval_v1" }));
  });

  // ---------- Mâu thuẫn nguồn ----------
  app.get("/api/v1/knowledge/conflicts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const p = ctx.requireProject();
    const rows = await ctx.q<{ id: string; title: string; description: string; document_ids: string[]; claim_ids: string[]; status: string; owner_user_id: string | null; resolution: string | null; created_at: Date; resolved_at: Date | null; work_item_id: string | null; winning_document_id: string | null; resolved_by: string | null }>(
      "SELECT id, title, description, document_ids, claim_ids, status, owner_user_id, resolution, created_at, resolved_at, work_item_id, winning_document_id, resolved_by FROM knowledge_conflicts WHERE project_id = $1 ORDER BY (status = 'open') DESC, created_at DESC",
      [p.id]
    );
    const docIds = [...new Set(rows.flatMap((r) => r.document_ids))];
    const claimIds = [...new Set(rows.flatMap((r) => r.claim_ids))];
    const docs = docIds.length ? await ctx.q<DocRow>(`SELECT ${DOC_COLS} FROM source_documents d WHERE d.id = ANY($1) AND d.project_id = $2`, [docIds, p.id]) : [];
    const chunks = docIds.length ? await ctx.q<{ document_id: string; locator: string; text: string; effective: boolean }>("SELECT document_id, locator, text, effective FROM source_chunks WHERE document_id = ANY($1) ORDER BY id", [docIds]) : [];
    const claims = claimIds.length ? await ctx.q<{ id: string; assertion: string; status: string }>("SELECT id, assertion, status FROM claims WHERE id = ANY($1) AND project_id = $2", [claimIds, p.id]) : [];
    const contents = claimIds.length ? await ctx.q<{ claim_id: string; content_id: string; title: string; state: string }>("SELECT l.claim_id, l.content_id, ci.title, ci.state FROM content_claim_links l JOIN content_items ci ON ci.id = l.content_id WHERE l.claim_id = ANY($1)", [claimIds]) : [];
    const names = await userNames(ctx, [...rows.flatMap((r) => [r.owner_user_id, r.resolved_by]), ...docs.flatMap((d) => [d.owner_user_id, d.reviewed_by])]);
    return sendOk(reply, rows.map((r) => ({
      ...r,
      owner: r.owner_user_id ? { id: r.owner_user_id, name: names.get(r.owner_user_id) ?? r.owner_user_id } : null,
      resolved_by_name: r.resolved_by ? names.get(r.resolved_by) ?? r.resolved_by : null,
      created_at: iso(r.created_at),
      resolved_at: iso(r.resolved_at),
      documents: docs.filter((d) => r.document_ids.includes(d.id)).map((d) => ({ ...docView(ctx, d, names), excerpts: chunks.filter((c) => c.document_id === d.id).slice(0, 3).map((c) => ({ locator: c.locator, effective: c.effective, text: d.rights === "restricted" && !ctx.has("knowledge.manage") ? null : excerpt(c.text, 400) })) })),
      claims: claims.filter((c) => r.claim_ids.includes(c.id)),
      affected_content: contents.filter((c) => r.claim_ids.includes(c.claim_id)),
      can_resolve: r.status === "open" && r.owner_user_id === ctx.user.id,
      resolve_note: r.status !== "open" ? null : r.owner_user_id === ctx.user.id ? "Bạn là owner: chọn bản đúng và ghi căn cứ" : "Chỉ owner của mâu thuẫn xác nhận bản đúng; hệ thống không tự chọn theo độ mới"
    })), ctx.meta());
  });

  app.post("/api/v1/knowledge/conflicts", async (req, reply) =>
    withIdempotency(req, reply, "POST /knowledge/conflicts", async () => {
      const ctx = req.ctx;
      ctx.require("knowledge.manage");
      const p = ctx.requireProject();
      const body = z.strictObject({ title: z.string().trim().min(5).max(200), description: z.string().trim().min(5).max(2000), document_ids: z.array(z.string().max(80)).min(2).max(5), claim_ids: z.array(z.string().max(80)).max(10).default([]), owner_user_id: z.string().max(80) }).parse(req.body ?? {});
      const docs = await ctx.q<{ id: string }>("SELECT id FROM source_documents WHERE id = ANY($1) AND project_id = $2", [body.document_ids, p.id]);
      if (docs.length !== new Set(body.document_ids).size) throw new DomainError("VALIDATION_FAILED", "Có nguồn không thuộc dự án", { fieldErrors: { document_ids: "Không hợp lệ" } });
      const claims = body.claim_ids.length ? await ctx.q<{ id: string; status: string; version: number }>("SELECT id, status, version FROM claims WHERE id = ANY($1) AND project_id = $2", [body.claim_ids, p.id]) : [];
      if (claims.length !== new Set(body.claim_ids).size) throw new DomainError("VALIDATION_FAILED", "Có claim không thuộc dự án", { fieldErrors: { claim_ids: "Không hợp lệ" } });
      const mem = (await ctx.q<{ project_ids: string[] | null; status: string }>("SELECT project_ids, status FROM memberships WHERE user_id = $1", [body.owner_user_id]))[0];
      if (!mem || mem.status !== "active" || (mem.project_ids && !mem.project_ids.includes(p.id))) throw new DomainError("VALIDATION_FAILED", "Owner phải là thành viên có quyền với dự án", { fieldErrors: { owner_user_id: "Không hợp lệ" } });
      const id = newId("kc");
      const wi = newId("wi");
      const now = ctx.nowIso();
      const site = (await ctx.sites())[0] ?? null;
      await ctx.tx(async (q) => {
        // Nhiệm vụ xác minh giao owner (AC-S05-01): không tự chọn bản theo độ mới.
        await q.query("INSERT INTO work_items (id, tenant_id, project_id, site_id, title, kind, owner_user_id, agent_code, role, estimate_hours, due_date, state, priority, sprint, acceptance, outcome_metric, opportunity_id, content_id, blocked_reason, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'research',$6,NULL,'expert',1,NULL,'planned',1,NULL,$7,NULL,NULL,NULL,NULL,1,$8,$8)", [wi, ctx.tenant.id, p.id, site?.id ?? null, `Xác minh mâu thuẫn nguồn: ${body.title}`, body.owner_user_id, "Owner chọn bản đúng kèm căn cứ; claim liên quan được xác minh lại", now]);
        await q.query("INSERT INTO knowledge_conflicts (id, tenant_id, project_id, title, description, document_ids, claim_ids, status, owner_user_id, resolution, created_at, resolved_at, work_item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,NULL,$9,NULL,$10)", [id, ctx.tenant.id, p.id, body.title, body.description, body.document_ids, body.claim_ids, body.owner_user_id, now, wi]);
        for (const c of claims.filter((x) => ["verified", "needs_evidence", "draft"].includes(x.status))) {
          await q.query("UPDATE claims SET status = 'disputed', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
          await q.query("INSERT INTO claim_reviews (id, tenant_id, claim_id, decision, note, reviewer_id, reviewer_type, claim_version, from_status, to_status, created_at) VALUES ($1,$2,$3,'dispute',$4,$5,'user',$6,$7,'disputed',$8)", [newId("crv"), ctx.tenant.id, c.id, `Mở mâu thuẫn nguồn: ${body.title}`, ctx.user.id, c.version + 1, c.status, now]);
        }
        await ctx.audit(q, { action: "knowledge.conflict_open", object_type: "knowledge_conflict", object_id: id, summary: `Mở mâu thuẫn "${body.title}" giữa ${body.document_ids.length} nguồn; tạo nhiệm vụ xác minh cho owner` });
      });
      return { status: 201, body: { data: { id, work_item_id: wi, status: "open" }, meta: ctx.meta() } };
    }, { required: true })
  );

  app.post("/api/v1/knowledge/conflicts/:id/resolve", async (req, reply) =>
    withIdempotency(req, reply, "POST /knowledge/conflicts/:id/resolve", async () => {
      const ctx = req.ctx;
      ctx.require("knowledge.read");
      const p = ctx.requireProject();
      const id = (req.params as { id: string }).id;
      const body = z.strictObject({ winning_document_id: z.string().max(80), resolution: zReason }).parse(req.body ?? {});
      const k = (await ctx.q<{ id: string; title: string; document_ids: string[]; claim_ids: string[]; status: string; owner_user_id: string | null; work_item_id: string | null }>("SELECT id, title, document_ids, claim_ids, status, owner_user_id, work_item_id FROM knowledge_conflicts WHERE id = $1 AND project_id = $2", [id, p.id]))[0];
      if (!k) throw new DomainError("NOT_FOUND");
      if (k.status !== "open") throw new DomainError("CONFLICT", "Mâu thuẫn đã được xử lý");
      if (k.owner_user_id !== ctx.user.id) throw new DomainError("FORBIDDEN_SCOPE", "Chỉ owner của mâu thuẫn xác nhận bản đúng");
      if (!k.document_ids.includes(body.winning_document_id)) throw new DomainError("VALIDATION_FAILED", "Bản đúng phải là một trong các nguồn mâu thuẫn", { fieldErrors: { winning_document_id: "Không hợp lệ" } });
      const now = ctx.nowIso();
      const out = await ctx.tx(async (q) => {
        const losers = (await q.query<{ id: string; title: string; state: string; version: number }>("SELECT id, title, state, version FROM source_documents WHERE id = ANY($1) AND id <> $2 AND project_id = $3", [k.document_ids, body.winning_document_id, p.id])).rows;
        let reopened = 0;
        for (const d of losers.filter((x) => x.state === "active")) {
          await q.query("UPDATE source_documents SET state = 'superseded', superseded_by_id = $2, updated_at = $3, version = version + 1 WHERE id = $1", [d.id, body.winning_document_id, now]);
          reopened += (await deactivateSource(ctx, q, d, "superseded", `Owner xác nhận bản đúng trong mâu thuẫn "${k.title}"`)).claims_reopened;
        }
        // Claim liên quan phải xác minh lại với bản đúng: không tự chuyển sang verified.
        const claims = k.claim_ids.length ? (await q.query<{ id: string; status: string; version: number }>("SELECT id, status, version FROM claims WHERE id = ANY($1) AND project_id = $2", [k.claim_ids, p.id])).rows : [];
        for (const c of claims.filter((x) => x.status === "disputed")) {
          await q.query("UPDATE claims SET status = 'needs_evidence', updated_at = $2, version = version + 1 WHERE id = $1", [c.id, now]);
          await q.query("INSERT INTO claim_reviews (id, tenant_id, claim_id, decision, note, reviewer_id, reviewer_type, claim_version, from_status, to_status, created_at) VALUES ($1,$2,$3,'reopen',$4,$5,'user',$6,'disputed','needs_evidence',$7)", [newId("crv"), ctx.tenant.id, c.id, `Mâu thuẫn đã có bản đúng; cần xác minh lại theo nguồn ${body.winning_document_id}`, ctx.user.id, c.version + 1, now]);
        }
        await q.query("UPDATE knowledge_conflicts SET status = 'resolved', resolution = $2, resolved_at = $3, winning_document_id = $4, resolved_by = $5 WHERE id = $1", [k.id, body.resolution, now, body.winning_document_id, ctx.user.id]);
        if (k.work_item_id) await q.query("UPDATE work_items SET state = 'done', updated_at = $2, version = version + 1 WHERE id = $1 AND state <> 'done'", [k.work_item_id, now]);
        await ctx.audit(q, { action: "knowledge.conflict_resolve", object_type: "knowledge_conflict", object_id: k.id, summary: `Owner xác nhận bản đúng cho "${k.title}": ${body.resolution}. ${losers.filter((x) => x.state === "active").length} nguồn bị thay thế, ${claims.length} claim cần xác minh lại` });
        return { superseded: losers.filter((x) => x.state === "active").map((x) => x.id), claims_to_reverify: claims.map((c) => c.id), claims_reopened: reopened };
      });
      return { status: 200, body: { data: { id: k.id, status: "resolved", ...out }, meta: ctx.meta() } };
    }, { required: true })
  );
}
