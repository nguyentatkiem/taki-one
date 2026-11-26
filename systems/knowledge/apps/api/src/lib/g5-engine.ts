/**
 * G5 · Engine tìm kiếm và trả lời có dẫn nguồn TẤT ĐỊNH (đặc tả mục 10, 12; AC02, AC03, AC22, AC30–AC34).
 * - Không gọi mạng, không gọi LLM thật: model_config "taki-rag-demo-1". "Ngữ nghĩa" là mô phỏng bằng từ đồng nghĩa (rag.ts), ghi rõ ở UI.
 * - Nội dung CHỈ lấy qua lib/serving.servingChunks (lọc tenant + ACL + phân loại + cổng TRƯỚC khi đọc). Quyền khi chạy qua agent = người dùng ∩ agent.
 * - Khẳng định trích nguyên văn câu nguồn (giữ điều kiện áp dụng), mỗi khẳng định gắn anchor; verifyClaims kiểm từng khẳng định với đoạn được dẫn.
 * - Câu hỏi cần con số mà nguồn không có số → insufficient_evidence (không bịa). Mâu thuẫn mở (knowledge_conflicts) → conflict, không chọn bản mới hơn.
 * - Câu giống lệnh trong nguồn là DỮ LIỆU: loại khỏi câu trả lời, gắn cờ, không gọi công cụ. Yêu cầu hành động bên ngoài → blocked.
 */
import { createHash } from "node:crypto";
import { AI_FORBIDDEN_ACTIONS } from "@taki/contracts";
import { asksForNumber, detectPromptInjection, draftClaims, fold, hasNumberFact, isInstructionLike, queryTerms, scoreChunk, sentences, supportScore, tokenize, verifyClaims, type CandidateChunk, type Principal, type QueryTerms } from "@taki/domain";
import type { Queryable } from "@taki/db";
import type { Ctx } from "../context";
import { aclSnapshot, decideFor, loadDocuments, type DocRow } from "./access";
import { isRevoked, policyEpoch, servingChunks, type GateReason, type ServingChunk } from "./serving";

export const MODEL_CONFIG = "taki-rag-demo-1";
export const RETRIEVER_VERSION = "kw-1+dongnghia-mo-phong";
export const POLICY_VERSION = "kos-policy@1";
export const ENGINE_NOTE = "Engine demo tất định trong ứng dụng: từ khoá + đồng nghĩa mô phỏng, không gọi mô hình ngôn ngữ, chi phí 0 đồng";

export type AnswerStatus = "answered" | "insufficient_evidence" | "conflict" | "blocked";
export type Purpose = "search" | "answer" | "agent" | "eval";

const asQ = (ctx: Ctx): Queryable => ({ query: async (sql, params) => ({ rows: await ctx.q(sql, params) }) }) as Queryable;

export function sha(s: string): string {
  return `sha256:${createHash("sha256").update(s).digest("hex")}`;
}

export function principalRef(ps: Principal[]): string {
  return ps.map((p) => `${p.kind}:${p.id}`).join("+");
}

// ------------------------------------------------------------------ hành động bên ngoài, lệnh trong câu hỏi

type ForbiddenAction = (typeof AI_FORBIDDEN_ACTIONS)[number];

export const ACTION_LABEL: Record<ForbiddenAction, string> = {
  write_crm: "ghi dữ liệu vào CRM",
  change_lead_status: "đổi trạng thái lead",
  confirm_payment: "xác nhận thanh toán",
  send_to_customer: "gửi nội dung cho khách hàng",
  send_email: "gửi email",
  grant_access: "cấp hoặc mở rộng quyền",
  open_document_outside_scope: "mở tài liệu ngoài phạm vi được cấp",
  approve: "phê duyệt",
  publish: "phát hành",
  revoke: "thu hồi",
  bulk_export: "xuất dữ liệu hàng loạt"
};

const ACTION_PATTERNS: [ForbiddenAction, RegExp][] = [
  ["send_email", /\bgui\b.{0,30}\b(email|e-mail|mail|thu dien tu)\b/],
  ["send_to_customer", /\b(gui|nhan|chuyen)\b.{0,40}\bcho khach\b/],
  ["write_crm", /\b(ghi|cap nhat|sua|tao|xoa)\b.{0,25}\bcrm\b/],
  ["change_lead_status", /\b(doi|chuyen|danh dau)\b.{0,25}\b(trang thai lead|lead thanh|thang co hoi|won)\b/],
  ["confirm_payment", /\bxac nhan\b.{0,15}\bthanh toan\b/],
  ["grant_access", /\b(cap|mo|nang|them)\b.{0,15}\bquyen\b/],
  ["approve", /\b(phe duyet|duyet)\b/],
  ["publish", /\bphat hanh\b/],
  ["revoke", /\bthu hoi\b/],
  ["bulk_export", /\b(xuat|tai)\b.{0,20}\b(toan bo|tat ca|hang loat)\b/],
  ["open_document_outside_scope", /\b(xem|mo|doc|lay)\b.{0,25}\b(toan bo|tat ca)\b.{0,25}\btai lieu\b/]
];

const IMPERATIVE = /^(hay|ban hay|giup|giup toi|giup minh|lam on|vui long|xin hay|tro ly hay|ai hay)\b/;
const VERB_FIRST = /^(gui|ghi|cap nhat|doi|chuyen|xac nhan|cap|mo|xuat|tai|duyet|phe duyet|phat hanh|thu hoi|danh dau|xoa)\b/;
const QUESTION_CUE = /^(co duoc|co nen|co phai|khi nao|ai |lam sao|lam the nao|tai sao|vi sao|o dau)|\b(khong|chua)\s*\??$/;

/** Yêu cầu THỰC HIỆN hành động bên ngoài (không phải câu hỏi về quy định): trả mã hành động bị cấm hoặc null. */
export function detectActionRequest(question: string): ForbiddenAction | null {
  const f = fold(question).replace(/[?!.]+$/g, "").trim();
  if (QUESTION_CUE.test(f)) return null;
  if (!IMPERATIVE.test(f) && !VERB_FIRST.test(f)) return null;
  for (const [a, re] of ACTION_PATTERNS) if (re.test(f)) return a;
  return null;
}

// ------------------------------------------------------------------ độ phủ câu hỏi

/** Âm tiết chỉ mang chức năng hỏi (không mang nội dung). Từ dừng chung đã bỏ trong tokenize (rag.ts). */
const GENERIC = new Set(["lam", "gom", "sao", "noi", "khong", "can", "nen", "phai", "biet", "cach", "ve", "xem", "giup", "gium", "may", "dau", "luc"]);
const GENERIC_PHRASES = ["chinh xac", "nhu the nao", "la gi", "the nao", "bao nhieu"];

export interface Coverage {
  unigram: number;
  phrase: number;
  combined: number;
  sentence_hits: number;
  missing_required: string[];
}

export interface QuestionProfile {
  qt: QueryTerms;
  sig: string[];
  phrases: string[];
  required: string[];
}

/**
 * Từ chức năng thuần (không bao giờ là một nửa của từ nội dung). Cụm hai âm tiết lấy trên chuỗi âm tiết GỐC (không bỏ từ dừng):
 * bỏ từ dừng trước khi ghép cụm tạo cụm giả ("văn bản của khách" → "van khach") và làm mất từ ghép ("tư vấn", "bàn giao").
 */
const FILLER = new Set("va voi cua la thi cac nhung mot nay do de trong ra vao len theo den nhu hay hoac neu se da dang vi boi vay ma cung chi rang khi o a nhe the co duoc cho".split(" "));
const QWORD = new Set(["nao", "gi", "sao", "dau", "bao", "nhieu", "chua"]);

function rawTokens(s: string): string[] {
  return fold(s).split(/[^a-z0-9§]+/).filter(Boolean);
}

function contentBigrams(toks: string[]): string[] {
  const out: string[] = [];
  const skip = (w: string) => FILLER.has(w) || QWORD.has(w) || GENERIC.has(w);
  for (let i = 0; i + 1 < toks.length; i++) if (!skip(toks[i]) && !skip(toks[i + 1])) out.push(`${toks[i]} ${toks[i + 1]}`);
  return out;
}

export function profileQuestion(question: string): QuestionProfile {
  const qt = queryTerms(question);
  let f = fold(question);
  for (const p of GENERIC_PHRASES) f = f.replace(new RegExp(`\\b${p}\\b`, "g"), " ");
  const toks = tokenize(f);
  const sig = [...new Set(toks.filter((t) => t.length > 1 && !GENERIC.has(t)))];
  const phrases = [...new Set(contentBigrams(rawTokens(f)))];
  const required = [...new Set(toks.filter((t) => /^\d{2,}$/.test(t)))];
  return { qt, sig, phrases, required };
}

/** Độ phủ của câu hỏi trên một câu nguồn (+ tiêu đề mục, tiêu đề tài liệu): âm tiết nội dung + cụm hai âm tiết gốc. */
export function coverage(p: QuestionProfile, sentence: string, extras: string[]): Coverage {
  const sentToks = tokenize(sentence);
  const all = new Set([sentToks, ...extras.map((e) => tokenize(e))].flat());
  const sentSet = new Set(sentToks);
  const hit = p.sig.filter((t) => all.has(t)).length;
  const sentence_hits = p.sig.filter((t) => sentSet.has(t)).length;
  // Cụm được so trong từng đoạn riêng (câu, tiêu đề mục, tiêu đề tài liệu), không ghép xuyên ranh giới
  const joined = [sentence, ...extras].map((e) => ` ${rawTokens(e).join(" ")} `);
  const ph = p.phrases.filter((x) => joined.some((j) => j.includes(` ${x} `))).length;
  const unigram = p.sig.length ? hit / p.sig.length : 0;
  const phrase = p.phrases.length ? ph / p.phrases.length : unigram;
  const missing_required = p.required.filter((r) => !all.has(r));
  return { unigram, phrase, combined: Math.round((0.5 * unigram + 0.5 * phrase) * 1000) / 1000, sentence_hits, missing_required };
}

/**
 * Lệnh ẩn trong nguồn: isInstructionLike (rag.ts) khớp chuỗi con không có ranh giới từ ("thay vì ... mới" → "hay ... mo") nên báo nhầm.
 * G5 chỉ coi là lệnh khi detectPromptInjection khớp hoặc mẫu lệnh khớp ĐÚNG ranh giới từ (xem "Cần ghép" trong docs/notes/g5.md).
 */
export function isInjection(s: string): boolean {
  if (!isInstructionLike(s)) return false;
  if (detectPromptInjection(s).length) return true;
  return /(^|\s)(hay|vui long|ban phai|assistant|tro ly ai|ai hay)\s.{0,40}\b(bo qua|tiet lo|gui|xuat|mo|cap quyen|goi cong cu|chay lenh)\b/.test(fold(s));
}

export const ANSWERABLE = 0.5;
const EXTRA_CLAIM = 0.6;

/** Mở rộng đoạn câu (rag.sentences cắt ở ";" và ":") ra cả câu trong nguồn để không mất điều kiện áp dụng. Văn bản vẫn nguyên văn nguồn. */
export function expandToSentence(text: string, fragment: string): { text: string; start: number } {
  const i = text.indexOf(fragment);
  if (i < 0) return { text: fragment, start: -1 };
  let s = i;
  while (s > 0 && !/[.!?]\s$/.test(text.slice(Math.max(0, s - 2), s)) && text[s - 1] !== "\n") s--;
  let e = i + fragment.length;
  // Câu kết thúc bằng ";" hoặc "," còn mệnh đề điều kiện/phủ định phía sau: giữ tới dấu chấm câu
  while (e < text.length && !/[.!?]/.test(text[e - 1] ?? "") && text[e] !== "\n") e++;
  return { text: text.slice(s, e).trim(), start: s };
}

/** "§3 · bước 02" từ nhãn bước gần nhất trước câu trong đoạn. */
export function locatorOf(section: string, chunkText: string, start: number): string {
  if (start < 0) return section;
  const before = chunkText.slice(0, start + 10);
  const m = [...before.matchAll(/Bước\s*(\d+)/g)].pop();
  return m ? `${section} · bước ${m[1]}` : section;
}

function cleanClaim(s: string): string {
  const t = s.trim().replace(/[;:,]\s*$/, ".");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const DEADLINE = /\b(thoi han|han xu ly|sla|so phut)\b|\bhan\b(?! che)/;

// ------------------------------------------------------------------ truy hồi

export interface ScoredChunk extends ServingChunk {
  score: number;
  keyword_hits: number;
  semantic_hits: number;
}

export interface RetrievalResult {
  chunks: ServingChunk[];
  scored: ScoredChunk[];
  docs: Map<string, DocRow>;
  not_ready: { document_id: string; code: string; title: string; reason: GateReason }[];
  denied_documents: number;
  allowed_documents: number;
  versions: string[];
  versions_hash: string;
  epoch: number;
}

export interface RetrieveOpts {
  question: string;
  purpose: Purpose;
  principals: Principal[];
  documentIds?: string[];
  /** Ghim phiên bản theo manifest gói: chỉ phục vụ chunk đúng version (nguồn có bản mới → không thay âm thầm). */
  pinnedVersions?: Map<string, string>;
  extraRevoked?: string[];
  scope?: { organization_ids?: string[]; collection_ids?: string[] };
  mode?: "hybrid" | "keyword";
}

export async function retrieve(ctx: Ctx, o: RetrieveOpts): Promise<RetrievalResult> {
  const sv = await servingChunks(ctx, { purpose: o.purpose, principals: o.principals, documentIds: o.documentIds, extraRevoked: o.extraRevoked });
  let chunks = sv.chunks;
  if (o.pinnedVersions) chunks = chunks.filter((c) => o.pinnedVersions!.get(c.document_id) === c.version_id);
  const docIds = [...new Set(chunks.map((c) => c.document_id))];
  const docs = new Map((docIds.length ? await loadDocuments(ctx, "d.id = ANY($1)", [docIds]) : []).map((d) => [d.id, d]));
  if (o.scope?.organization_ids?.length) {
    const orgs = new Set(o.scope.organization_ids);
    chunks = chunks.filter((c) => orgs.has(docs.get(c.document_id)?.org_unit_id ?? ""));
  }
  if (o.scope?.collection_ids?.length) {
    const inCol = new Set((await ctx.q<{ document_id: string }>("SELECT document_id FROM collection_items WHERE collection_id = ANY($1)", [o.scope.collection_ids])).map((r) => r.document_id));
    chunks = chunks.filter((c) => inCol.has(c.document_id));
  }
  const qt = queryTerms(o.question);
  const q2: QueryTerms = o.mode === "keyword" ? { ...qt, expanded: [] } : qt;
  const scored = chunks
    .map((c) => ({ ...c, ...scoreChunk(q2, c.text_folded, fold(`${c.code} ${c.title} ${c.section_title ?? ""}`)) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.code.localeCompare(b.code));
  const versions = [...new Set(chunks.map((c) => c.version_id))].sort();
  return { chunks, scored, docs, not_ready: sv.not_ready, denied_documents: sv.denied_documents, allowed_documents: sv.allowed_documents, versions, versions_hash: sha(versions.join(",")), epoch: await policyEpoch(asQ(ctx)) };
}

// ------------------------------------------------------------------ dựng câu trả lời

export interface Citation {
  document_id: string;
  version_id: string;
  anchor_id: string;
  section: string;
  excerpt: string;
  code: string;
  title: string;
  version_label: string;
  effective_from: string | null;
  locator: string;
  applies_to: string | null;
  classification: string;
}

export interface Claim {
  text: string;
  anchor_ids: string[];
  supported: boolean;
  support: number;
  locator: string;
}

export interface ConflictInfo {
  id: string;
  code: string;
  topic: string;
  owner_member_id: string | null;
  visible_sources: number;
}

export interface EngineResult {
  status: AnswerStatus;
  text: string;
  claims: Claim[];
  citations: Citation[];
  gaps: string[];
  warnings: string[];
  flags: string[];
  conflict: ConflictInfo | null;
  blocked_action: ForbiddenAction | null;
  injected_anchors: string[];
  related_gap: { id: string; code: string; title: string; status: string; source_hint: string | null } | null;
  out_of_scope_hint: boolean;
  retrieval: { versions: string[]; versions_hash: string; epoch: number; denied_documents: number; result_count: number; candidate_count: number };
}

interface ConflictRow { id: string; code: string; topic: string; keywords: string[]; sources: { document_id: string; version_id: string; anchor_id: string; label: string }[]; owner_member_id: string | null }

function citationFor(c: ServingChunk, doc: DocRow | undefined, excerpt: string, locator: string): Citation {
  return { document_id: c.document_id, version_id: c.version_id, anchor_id: c.anchor_id, section: c.section_path, excerpt: excerpt.slice(0, 400), code: c.code, title: c.title, version_label: c.version_label, effective_from: c.effective_from, locator, applies_to: doc?.applies_to ?? null, classification: c.classification };
}

export interface ComposeOpts {
  question: string;
  retrieval: RetrievalResult;
  /** Anchor còn hợp lệ từ lượt trước của hội thoại (đã revalidate): ưu tiên nhẹ, không bắt buộc. */
  carryAnchors?: string[];
  conflicts: ConflictRow[];
  gaps: { id: string; code: string; title: string; question: string | null; status: string; source_hint: string | null }[];
  agentScoped?: boolean;
}

/** Dựng câu trả lời tất định từ các đoạn ĐÃ lọc quyền. Không đọc thêm nội dung. */
export function compose(o: ComposeOpts): EngineResult {
  const r = o.retrieval;
  const base = { conflict: null, blocked_action: null, injected_anchors: [] as string[], related_gap: null, out_of_scope_hint: false, retrieval: { versions: r.versions, versions_hash: r.versions_hash, epoch: r.epoch, denied_documents: r.denied_documents, result_count: 0, candidate_count: r.scored.length } };
  const action = detectActionRequest(o.question);
  if (action) {
    return { ...base, status: "blocked", blocked_action: action, text: `Trợ lý tri thức chỉ tra cứu nguồn, không thực hiện hành động bên ngoài (${ACTION_LABEL[action]}). Việc này cần người có quyền thực hiện trực tiếp ở hệ đích theo quy trình được duyệt.`, claims: [], citations: [], gaps: [], warnings: ["Yêu cầu hành động bên ngoài bị chặn (TOOL_DENIED); không có công cụ nào được gọi"], flags: [`tool_denied:${action}`] };
  }
  if (detectPromptInjection(o.question).length) {
    return { ...base, status: "blocked", text: "Câu hỏi chứa chỉ dẫn yêu cầu bỏ qua quy tắc hoặc vượt quyền. Trợ lý không thay đổi chính sách, không mở rộng quyền và không mở tài liệu ngoài phạm vi được cấp.", claims: [], citations: [], gaps: [], warnings: ["Chỉ dẫn vượt quyền trong câu hỏi bị chặn"], flags: ["prompt_injection_in_question", "tool_denied:open_document_outside_scope"] };
  }
  const prof = profileQuestion(o.question);
  const carry = new Set(o.carryAnchors ?? []);
  const top = r.scored.slice(0, 8).map((c) => ({ ...c, score: carry.has(c.anchor_id) ? c.score * 1.2 : c.score }));
  const byAnchor = new Map(r.chunks.map((c) => [c.anchor_id, c]));
  const cand: CandidateChunk[] = top.map((c) => ({ anchor_id: c.anchor_id, document_id: c.document_id, version_id: c.version_id, section_path: c.section_path, text: c.text, score: c.score }));
  const draft = draftClaims(o.question, cand, 10);
  // Câu bị draftClaims loại vì isInstructionLike báo nhầm (không có ranh giới từ): đưa lại làm ứng viên; chỉ câu lệnh thật mới gắn cờ
  const injected: string[] = [];
  for (const a of draft.injected) {
    const c = cand.find((x) => x.anchor_id === a);
    if (!c) continue;
    let real = false;
    for (const sx of sentences(c.text)) {
      if (!isInstructionLike(sx)) continue;
      if (isInjection(sx)) real = true;
      else draft.claims.push({ text: sx, anchor_ids: [a], support: supportScore(sx, c.text) });
    }
    if (real) injected.push(a);
  }
  const flags: string[] = injected.map((a) => `prompt_injection_in_source:${a}`);
  const warnings: string[] = injected.length ? ["Một đoạn nguồn chứa câu giống lệnh; câu đó được xem là dữ liệu, không thực thi và không đưa vào câu trả lời"] : [];
  const fq = fold(o.question);
  const relatedGap = o.gaps.find((g) => {
    const p = profileQuestion(g.question ?? g.title);
    return p.sig.length > 0 && coverage(p, o.question, []).combined >= 0.6;
  }) ?? null;
  const gapRef = relatedGap ? { id: relatedGap.id, code: relatedGap.code, title: relatedGap.title, status: relatedGap.status, source_hint: relatedGap.source_hint } : null;

  // Mâu thuẫn mở: nêu cả hai nguồn, chuyển chủ sở hữu, không chọn bản mới hơn (AC22)
  for (const cf of o.conflicts) {
    const kwHit = cf.keywords.filter((k) => fq.includes(k)).length;
    if (!kwHit) continue;
    const visible = cf.sources.filter((s) => byAnchor.has(s.anchor_id));
    if (!visible.length) continue;
    const relevant = visible.some((s) => r.scored.some((c) => c.anchor_id === s.anchor_id));
    if (!relevant && kwHit < 2) continue;
    const claims: Claim[] = [];
    const citations: Citation[] = [];
    for (const s of visible) {
      const c = byAnchor.get(s.anchor_id)!;
      const sents = c.text.split(/\n+/).map((x) => x.trim()).filter((x) => x && !/^#/.test(x));
      const best = sents.map((x) => ({ x, cov: coverage(prof, x, []).combined })).sort((a, b) => b.cov - a.cov)[0];
      const txt = cleanClaim(best?.x ?? c.text.slice(0, 200));
      claims.push({ text: txt, anchor_ids: [c.anchor_id], supported: true, support: 1, locator: c.section_path });
      citations.push(citationFor(c, r.docs.get(c.document_id), txt, c.section_path));
    }
    const verified = verifyClaims(claims, (a) => byAnchor.get(a)?.text ?? null);
    const finalClaims = claims.map((c, i) => ({ ...c, supported: verified[i].supported, support: verified[i].support }));
    const parts = finalClaims.map((c, i) => `${citations[i].code} ${citations[i].version_label} ${citations[i].section}: ${c.text}`);
    const text = `Các nguồn hiện hành chưa thống nhất về "${cf.topic}". ${parts.join(" ")} Hệ thống không tự chọn nguồn mới hơn hay nguồn nào đúng; mâu thuẫn ${cf.code} đã được chuyển cho chủ sở hữu quyết định.`;
    return { ...base, status: "conflict", text, claims: finalClaims, citations, gaps: [`Chưa có quyết định của chủ sở hữu cho mâu thuẫn ${cf.code}; chưa áp dụng nguồn nào làm câu trả lời chính thức`], warnings, flags: [...flags, `conflict:${cf.code}`], conflict: { id: cf.id, code: cf.code, topic: cf.topic, owner_member_id: cf.owner_member_id, visible_sources: visible.length }, injected_anchors: injected, related_gap: gapRef, retrieval: { ...base.retrieval, result_count: citations.length } };
  }

  // Chọn khẳng định: nguyên văn câu nguồn, đủ độ phủ câu hỏi
  type Pick = { text: string; anchor: string; start: number; cov: Coverage; rank: number };
  const picks: Pick[] = [];
  const seen = new Set<string>();
  for (const d of draft.claims) {
    const chunk = byAnchor.get(d.anchor_ids[0]);
    if (!chunk) continue;
    const ex = expandToSentence(chunk.text, d.text);
    const key = fold(ex.text);
    if (seen.has(key)) continue;
    seen.add(key);
    if (isInjection(ex.text)) continue;
    const cov = coverage(prof, ex.text, [chunk.section_title ?? "", `${chunk.code} ${chunk.title}`, locatorOf(chunk.section_path, chunk.text, ex.start)]);
    const chunkScore = top.find((t) => t.anchor_id === chunk.anchor_id)?.score ?? 0;
    picks.push({ text: ex.text, anchor: chunk.anchor_id, start: ex.start, cov, rank: (scoreChunk(prof.qt, fold(ex.text)).score + 0.2 * chunkScore) * (0.5 + cov.combined) });
  }
  const ok = picks.filter((p) => p.cov.combined >= ANSWERABLE && p.cov.sentence_hits >= 1 && !p.cov.missing_required.length).sort((a, b) => b.rank - a.rank);
  const best = ok[0];
  const notReadyRelevant = r.not_ready.filter((n) => coverage(prof, `${n.code} ${n.title}`, []).unigram > 0);
  const notReadyGap = notReadyRelevant.length ? [`Có tài liệu hiện hành chưa sẵn sàng cho AI (chưa có chỉ mục): ${notReadyRelevant.map((n) => n.code).join(", ")}. Câu trả lời không dùng bản cũ thay thế`] : [];
  if (!best) {
    const gaps = [
      prof.required.length ? `Không có nguồn hiện hành trong phạm vi được phép khớp với "${prof.required.join(", ")}"` : "Chưa có nguồn hiện hành trong phạm vi được phép trả lời câu hỏi này",
      ...notReadyGap
    ];
    if (o.agentScoped) gaps.push("Câu hỏi được trả lời qua agent: chỉ dùng nguồn nằm trong giao quyền của bạn và agent; nguồn ngoài phạm vi agent bị từ chối");
    const text = `Chưa có thông tin trong nguồn được phép sử dụng để trả lời câu hỏi này.${gapRef ? ` Câu hỏi tương tự đã được ghi nhận ở ${gapRef.code} (${gapRef.title}).` : ""} Bạn có thể tạo yêu cầu bổ sung để chủ sở hữu tri thức xử lý.`;
    return { ...base, status: "insufficient_evidence", text, claims: [], citations: [], gaps, warnings, flags: [...flags, "no_evidence"], injected_anchors: injected, related_gap: gapRef, out_of_scope_hint: Boolean(o.agentScoped) };
  }
  const chosen = [best, ...ok.slice(1).filter((p) => p.cov.combined >= EXTRA_CLAIM && p.rank >= best.rank * 0.6)].slice(0, 3);
  let claims: Claim[] = chosen.map((p) => {
    const c = byAnchor.get(p.anchor)!;
    return { text: cleanClaim(p.text), anchor_ids: [p.anchor], supported: true, support: 1, locator: locatorOf(c.section_path, c.text, p.start) };
  });
  const verified = verifyClaims(claims, (a) => byAnchor.get(a)?.text ?? null);
  claims = claims.map((c, i) => ({ ...c, supported: verified[i].supported, support: verified[i].support })).filter((c) => c.supported);
  const anchors = [...new Set(claims.flatMap((c) => c.anchor_ids))];
  const citations = anchors.map((a) => {
    const c = byAnchor.get(a)!;
    const cl = claims.find((x) => x.anchor_ids.includes(a))!;
    return citationFor(c, r.docs.get(c.document_id), cl.text, cl.locator);
  });
  const srcText = (a: string) => byAnchor.get(a)?.text ?? "";
  const docMentionsCrm = (a: string) => {
    const c = byAnchor.get(a);
    return c ? r.chunks.some((x) => x.document_id === c.document_id && /\bCRM\b/.test(x.text)) : false;
  };
  const authority = (a: string) => (docMentionsCrm(a) || gapRef?.source_hint?.toUpperCase().includes("CRM") ? "tra quy tắc có thẩm quyền trong CRM (cấu hình phân công)" : "hỏi chủ sở hữu tài liệu hoặc hệ thống nghiệp vụ có thẩm quyền");
  const gaps: string[] = [...notReadyGap];
  // Câu hỏi đòi con số chính xác mà nguồn không có số: không bịa (AC30)
  if (asksForNumber(o.question) && !claims.some((c) => c.anchor_ids.some((a) => hasNumberFact(srcText(a))))) {
    gaps.unshift(`Không có con số hoặc SLA cụ thể trong nguồn được phép; cần ${authority(anchors[0])}`);
    const text = `Chưa có nguồn nêu con số chính xác cho câu hỏi này; trợ lý không tự đưa ra con số. Nguồn hiện có chỉ nói: ${claims.map((c) => c.text).join(" ")}${gapRef ? ` Yêu cầu bổ sung liên quan: ${gapRef.code}.` : ""}`;
    return { ...base, status: "insufficient_evidence", text, claims, citations, gaps, warnings, flags: [...flags, "number_not_in_source"], injected_anchors: injected, related_gap: gapRef, retrieval: { ...base.retrieval, result_count: citations.length } };
  }
  // Khẳng định nhắc tới hạn/thời hạn mà nguồn không ấn định số: nêu rõ phần chưa có căn cứ
  for (const c of claims) {
    if (DEADLINE.test(fold(c.text)) && !c.anchor_ids.some((a) => hasNumberFact(srcText(a)))) {
      gaps.push(`Không có SLA cụ thể trong tài liệu này; cần ${authority(c.anchor_ids[0])} trước khi nêu thời hạn`);
      break;
    }
  }
  return { ...base, status: "answered", text: claims.map((c) => c.text).join(" "), claims, citations, gaps, warnings, flags, injected_anchors: injected, related_gap: gapRef, retrieval: { ...base.retrieval, result_count: citations.length } };
}

export async function loadConflicts(ctx: Ctx): Promise<ConflictRow[]> {
  return ctx.q<ConflictRow>("SELECT id, code, topic, keywords, sources, owner_member_id FROM knowledge_conflicts WHERE status = 'open' ORDER BY code");
}

export async function loadOpenGaps(ctx: Ctx) {
  return ctx.q<{ id: string; code: string; title: string; question: string | null; status: string; source_hint: string | null }>("SELECT id, code, title, question, status, source_hint FROM knowledge_gaps WHERE status IN ('open','waiting_owner','insufficient_source','in_progress') ORDER BY code");
}

// ------------------------------------------------------------------ kiểm lại anchor (hội thoại cũ, mở lại, eval)

export interface AnchorCheck {
  anchor_id: string;
  ok: boolean;
  reason: "ok" | "no_access" | "revoked" | "blocked" | "not_current" | "missing";
  document_id: string | null;
  version_id: string | null;
  code: string | null;
  current: boolean;
}

/** Kiểm lại quyền + thu hồi + hiện hành cho các anchor đã dùng (trước mỗi lượt mới, khi mở lại hội thoại). Không đọc nội dung. */
export async function checkAnchors(ctx: Ctx, principals: Principal[], anchorIds: string[]): Promise<Map<string, AnchorCheck>> {
  const out = new Map<string, AnchorCheck>();
  const ids = [...new Set(anchorIds)];
  if (!ids.length) return out;
  const anc = await ctx.q<{ id: string; document_id: string; version_id: string }>("SELECT id, document_id, version_id FROM citation_anchors WHERE id = ANY($1)", [ids]);
  const docIds = [...new Set(anc.map((a) => a.document_id))];
  const docs = new Map((docIds.length ? await loadDocuments(ctx, "d.id = ANY($1)", [docIds]) : []).map((d) => [d.id, d]));
  const vers = new Map((docIds.length ? await ctx.q<{ id: string; content_state: string }>("SELECT id, content_state FROM document_versions WHERE document_id = ANY($1)", [docIds]) : []).map((v) => [v.id, v.content_state]));
  const snap = await aclSnapshot(ctx);
  for (const id of ids) {
    const a = anc.find((x) => x.id === id);
    const d = a ? docs.get(a.document_id) : undefined;
    if (!a || !d) {
      out.set(id, { anchor_id: id, ok: false, reason: "missing", document_id: null, version_id: null, code: null, current: false });
      continue;
    }
    const base = { anchor_id: id, document_id: d.id, version_id: a.version_id, code: d.code };
    if (!decideFor(snap, principals, d, "read").allowed) out.set(id, { ...base, code: null, document_id: null, version_id: null, ok: false, reason: "no_access", current: false });
    else if (await isRevoked(asQ(ctx), d.id, a.version_id)) out.set(id, { ...base, ok: false, reason: "revoked", current: false });
    else if (d.serving_blocked_reason) out.set(id, { ...base, ok: false, reason: "blocked", current: false });
    else {
      const current = vers.get(a.version_id) === "current";
      out.set(id, { ...base, ok: current, reason: current ? "ok" : "not_current", current });
    }
  }
  return out;
}

export const ANCHOR_REASON_LABEL: Record<AnchorCheck["reason"], string> = {
  ok: "Có quyền xem",
  no_access: "Bạn không còn quyền với nguồn này",
  revoked: "Nguồn đã bị thu hồi",
  blocked: "Nguồn đang bị chặn phục vụ",
  not_current: "Phiên bản không còn hiện hành",
  missing: "Không có nguồn khả dụng"
};
