/**
 * Nhóm G3 · DNA doanh nghiệp (đặc tả mục 6, 21; master prompt mục 6). Logic thuần + nạp dữ liệu có kiểm quyền.
 * - Tuyên bố DNA chỉ là nguồn chính thức khi Hiện hành (verified: có người xác nhận + nguồn/bằng chứng, ràng buộc CHECK ở DB).
 * - Độ đầy đủ trụ cột = số câu hỏi đã có tuyên bố hiện hành / tổng câu hỏi của trụ cột (luôn kèm tử, mẫu số). Không suy đoán.
 * - Nguồn của tuyên bố: chỉ hiện tên tài liệu/đoạn khi người xem đọc được tài liệu đó (lib/access); nếu không, che tên nguồn.
 * - Kế thừa Công ty → thương hiệu → phòng ban → mục đích agent: trường khoá/luật cấm không bị tầng dưới nới lỏng;
 *   trường "bổ sung" cộng dồn; mọi ô luôn có giá trị hiệu lực + tầng gốc + phần ngoại lệ.
 * - "AI chuẩn hoá" là chuẩn hoá TẤT ĐỊNH (không gọi mạng, không tự xác nhận): chỉ dọn câu chữ, gắn cờ, tạo tuyên bố Chờ xác minh.
 * Gọi các hàm nạp dữ liệu NGOÀI ctx.tx (PGlite một kết nối).
 */
import type { Queryable } from "@taki/db";
import { DNA_STATUS, DomainError, OVERRIDE_MODE, permissionsForRoles, type Tone } from "@taki/contracts";
import { detectPromptInjection, fold, ratio } from "@taki/domain";
import type { Ctx } from "../context";
import { canDocument, canSeeNonCurrent, loadDocuments, visibleDocuments, type DocRow } from "./access";
import { isRevoked } from "./serving";
import { lite, membersLite, type MemberLite } from "./common";
import { dateStr, iso } from "../http";

// ------------------------------------------------------------------ nhãn

export const LEVEL_LABEL: Record<string, string> = { company: "Công ty", brand: "Thương hiệu / đơn vị", department: "Phòng ban", agent_purpose: "Mục đích agent" };
export const ORIGIN_LABEL: Record<string, string> = { manual: "Nhập trực tiếp", interview: "Từ phỏng vấn", ai_normalized: "AI chuẩn hoá (tất định) từ câu trả lời", document: "Từ tài liệu đã duyệt" };
export const OVERRIDE_STATUS: Record<string, { label: string; tone: Tone }> = {
  active: { label: "Đang áp dụng", tone: "success" },
  blocked: { label: "Bị chặn", tone: "danger" },
  proposed_exception: { label: "Bị chặn · chờ người có thẩm quyền", tone: "warning" },
  approved_exception: { label: "Ngoại lệ đã duyệt", tone: "info" },
  rejected: { label: "Đề xuất bị từ chối", tone: "neutral" }
};
export const BASIS_LABEL: Record<string, string> = { scope: "Phạm vi áp dụng", authority: "Thẩm quyền ban hành", effective_period: "Thời gian hiệu lực", owner_decision: "Quyết định của chủ sở hữu" };
export const CONFLICT_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: "Đang mâu thuẫn · chờ chủ sở hữu", tone: "danger" },
  resolved: { label: "Đã giải quyết", tone: "success" },
  dismissed: { label: "Không phải mâu thuẫn", tone: "neutral" }
};
export const CHANGE_REQUEST_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: "Chờ chủ sở hữu rà soát", tone: "pending" },
  accepted: { label: "Đã chấp nhận", tone: "success" },
  rejected: { label: "Không chấp nhận", tone: "neutral" }
};
export const UNCONFIRMED = "Chưa xác nhận";
export const MASKED_SOURCE = "Nguồn ngoài phạm vi của bạn";

export function statusOf(s: string): { key: string; label: string; tone: Tone } {
  const d = DNA_STATUS[s] ?? { label: s, tone: "neutral" as Tone };
  return { key: s, label: d.label, tone: d.tone };
}

// ------------------------------------------------------------------ logic thuần

const OPINION = /^(?:theo\s+(?:tôi|em|mình|anh|chị|ý\s+(?:tôi|em|mình))|(?:tôi|em|mình|anh|chị)\s+(?:nghĩ|thấy|cho\s+rằng|tin)(?:\s+là)?|chắc\s+là|chắc|hình\s+như|kiểu\s+như|nói\s+chung\s+là|nói\s+chung|thật\s+ra\s+thì|thật\s+ra)\s*[,:]?\s*/iu;
const TAIL = /\s*(?:ạ|à|nhé|nha|nhỉ|á|đó|thôi)\s*[.!?…]*\s*$/iu;

/**
 * "AI chuẩn hoá" tất định: gộp khoảng trắng, bỏ cụm ý kiến cá nhân ở đầu câu và tiểu từ cuối câu, viết hoa chữ đầu, bỏ dấu câu cuối.
 * KHÔNG thêm nội dung, KHÔNG suy đoán số liệu, KHÔNG xác nhận. Câu giống chỉ thị chỉ gắn cờ (không thực thi).
 */
export function normalizeClaim(raw: string): { claim: string; notes: string[]; flags: string[] } {
  const notes: string[] = [];
  const flags: string[] = [];
  let s = String(raw ?? "").replace(/\s+/g, " ").trim();
  let opinion = false;
  for (let i = 0; i < 4; i++) {
    const m = s.match(OPINION);
    if (!m || !m[0].trim()) break;
    s = s.slice(m[0].length).trim();
    opinion = true;
    notes.push(`Bỏ cụm ý kiến cá nhân "${m[0].trim().replace(/[,:]$/, "")}"`);
  }
  const tail = s.match(TAIL);
  if (tail && tail[0].trim()) {
    s = s.slice(0, s.length - tail[0].length).trim();
    notes.push("Bỏ tiểu từ cuối câu");
  }
  s = s.replace(/[.!?…;,\s]+$/u, "").trim();
  if (s) s = s.charAt(0).toLocaleUpperCase("vi-VN") + s.slice(1);
  if (opinion) notes.push("Câu trả lời mang tính ý kiến cá nhân: cần nguồn hoặc bằng chứng trước khi xác nhận");
  if (/\d/.test(s)) notes.push("Có con số: phải lấy từ nguồn có thẩm quyền, không tự tổng hợp số liệu");
  if (detectPromptInjection(raw).length) {
    flags.push("instruction_like");
    notes.push("Có câu giống chỉ thị: lưu như văn bản thuần, không thực thi");
  }
  return { claim: s.slice(0, 1000), notes, flags };
}

/** Độ đầy đủ: câu hỏi của trụ cột đã có ít nhất một tuyên bố Hiện hành. Mẫu số 0 → ratio null (Chưa có dữ liệu). */
export function pillarCompleteness(questionIds: string[], statements: { question_id: string | null; status: string }[]): { numerator: number; denominator: number; ratio: number | null; answered_question_ids: string[] } {
  const qids = new Set(questionIds);
  const answered = new Set(statements.filter((s) => s.status === "verified" && s.question_id && qids.has(s.question_id)).map((s) => s.question_id as string));
  return { numerator: answered.size, denominator: qids.size, ratio: ratio(answered.size, qids.size), answered_question_ids: [...answered] };
}

export function pillarState(c: { numerator: number; denominator: number }, counts: { verified: number; pending: number; conflict: number }): { key: string; label: string; tone: Tone } {
  if (counts.conflict > 0) return { key: "conflict", label: "Có mâu thuẫn chờ xử lý", tone: "danger" };
  if (c.denominator > 0 && c.numerator === c.denominator) return { key: "complete", label: "Đủ câu hỏi đã xác nhận", tone: "success" };
  if (c.numerator > 0) return { key: "partial", label: "Đã xác nhận một phần", tone: "info" };
  if (counts.pending > 0) return { key: "pending", label: `${UNCONFIRMED} · có tuyên bố chờ xác minh`, tone: "pending" };
  return { key: "unconfirmed", label: UNCONFIRMED, tone: "neutral" };
}

export interface LayerRow { id: string; level: string; ordinal: number; name: string; org_unit_id: string | null; parent_layer_id: string | null; agent_id: string | null }
export interface FieldRow { key: string; pillar: string; label: string; override_mode: "locked" | "append" | "override"; is_prohibition: boolean; description: string }
export interface InhStatement { id: string; code: string; field_key: string | null; layer_id: string | null; claim: string; status: string; scope_label: string; owner_member_id: string | null }
export interface OverrideRow { id: string; layer_id: string; field_key: string; mode: "append" | "override"; value: string; status: string; blocked_reason: string | null; proposal_reason: string | null; decision_reason: string | null; proposed_by: string; decided_by: string | null; decided_at: string | null; created_at: string; version: number }

export function isLockedField(f: Pick<FieldRow, "override_mode" | "is_prohibition">): boolean {
  return f.override_mode === "locked" || f.is_prohibition;
}

export function ruleOf(f: Pick<FieldRow, "override_mode" | "is_prohibition">): { key: string; label: string; tone: Tone } {
  if (f.is_prohibition) return { key: "prohibition", label: "Luật cấm · kế thừa bắt buộc", tone: "danger" };
  const d = OVERRIDE_MODE[f.override_mode] ?? { label: f.override_mode, tone: "neutral" as Tone };
  return { key: f.override_mode, label: d.label, tone: d.tone };
}

/** Thứ tự tầng: duyệt cây từ gốc (công ty) xuống; anh em theo ordinal rồi tên. Kèm độ sâu. */
export function layerOrder(layers: LayerRow[]): (LayerRow & { depth: number })[] {
  const byParent = new Map<string | null, LayerRow[]>();
  for (const l of layers) {
    const p = l.parent_layer_id && layers.some((x) => x.id === l.parent_layer_id) ? l.parent_layer_id : null;
    byParent.set(p, [...(byParent.get(p) ?? []), l]);
  }
  const out: (LayerRow & { depth: number })[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    const kids = (byParent.get(parent) ?? []).sort((a, b) => a.ordinal - b.ordinal || a.name.localeCompare(b.name, "vi"));
    for (const k of kids) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      out.push({ ...k, depth });
      walk(k.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Các tầng con cháu của một tầng (gồm chính nó). */
export function descendantLayerIds(layers: LayerRow[], rootId: string): string[] {
  const out = [rootId];
  for (let i = 0; i < out.length; i++) for (const l of layers) if (l.parent_layer_id === out[i] && !out.includes(l.id)) out.push(l.id);
  return out;
}

export interface Cell {
  layer_id: string;
  field_key: string;
  value: string | null;
  value_state: "confirmed" | "unconfirmed" | "conflict";
  origin_layer_id: string | null;
  inherited: boolean;
  statements: { id: string; code: string; status: string }[];
  appends: { override_id: string; layer_id: string; value: string }[];
  override: { override_id: string; layer_id: string; value: string } | null;
  exceptions: { override_id: string; value: string; status: string; blocked_reason: string | null }[];
  ignored: { id: string; code: string; reason: string }[];
}

export const cellKey = (layerId: string, fieldKey: string) => `${layerId}|${fieldKey}`;

/**
 * Giá trị hiệu lực theo tầng. Không chọn theo độ mới: hai tuyên bố hiện hành cùng trường/tầng hoặc tuyên bố mâu thuẫn → ô "Mâu thuẫn".
 * Trường khoá/luật cấm: tầng dưới luôn nhận giá trị tầng trên; tuyên bố/ghi đè ở tầng dưới bị bỏ qua và hiện ở phần ngoại lệ.
 */
export function computeInheritance(layers: LayerRow[], fields: FieldRow[], statements: InhStatement[], overrides: OverrideRow[]): Map<string, Cell> {
  const ordered = layerOrder(layers);
  const cells = new Map<string, Cell>();
  for (const f of fields) {
    const locked = isLockedField(f);
    for (const l of ordered) {
      const parent = l.parent_layer_id ? cells.get(cellKey(l.parent_layer_id, f.key)) ?? null : null;
      const own = statements.filter((s) => s.field_key === f.key && s.layer_id === l.id && (s.status === "verified" || s.status === "conflict"));
      const ownOv = overrides.filter((o) => o.layer_id === l.id && o.field_key === f.key);
      const exceptions = ownOv.filter((o) => o.status !== "active").map((o) => ({ override_id: o.id, value: o.value, status: o.status, blocked_reason: o.blocked_reason }));
      const base = (): Pick<Cell, "value" | "value_state" | "statements"> | null => {
        if (!own.length) return null;
        const verified = own.filter((s) => s.status === "verified");
        if (own.some((s) => s.status === "conflict") || verified.length > 1) return { value: null, value_state: "conflict", statements: own.map((s) => ({ id: s.id, code: s.code, status: s.status })) };
        return { value: verified[0].claim, value_state: "confirmed", statements: [{ id: verified[0].id, code: verified[0].code, status: "verified" }] };
      };
      let cell: Cell;
      if (!parent) {
        const b = base() ?? { value: null, value_state: "unconfirmed" as const, statements: [] };
        const active = ownOv.filter((o) => o.status === "active");
        cell = { layer_id: l.id, field_key: f.key, ...b, origin_layer_id: b.value_state === "unconfirmed" ? null : l.id, inherited: false, appends: active.filter((o) => o.mode === "append").map((o) => ({ override_id: o.id, layer_id: l.id, value: o.value })), override: null, exceptions, ignored: [] };
      } else if (locked) {
        // Tầng dưới không nới lỏng: mọi tuyên bố/ghi đè riêng ở tầng này không có hiệu lực
        const strayActive = ownOv.filter((o) => o.status === "active").map((o) => ({ override_id: o.id, value: o.value, status: "blocked", blocked_reason: "Trường khoá ở tầng trên: ghi đè không có hiệu lực" }));
        cell = { layer_id: l.id, field_key: f.key, value: parent.value, value_state: parent.value_state, statements: parent.statements, origin_layer_id: parent.origin_layer_id, inherited: true, appends: parent.appends, override: parent.override, exceptions: [...exceptions, ...strayActive], ignored: own.map((s) => ({ id: s.id, code: s.code, reason: "Trường khoá: tuyên bố tầng dưới không thay giá trị tầng trên" })) };
      } else {
        const b = base();
        const active = ownOv.filter((o) => o.status === "active");
        const appends = [...parent.appends, ...active.filter((o) => o.mode === "append").map((o) => ({ override_id: o.id, layer_id: l.id, value: o.value }))];
        const ovs = active.filter((o) => o.mode === "override");
        const wrongMode = f.override_mode === "append" ? ovs : [];
        const realOv = f.override_mode === "override" ? ovs : [];
        const exc = [...exceptions, ...wrongMode.map((o) => ({ override_id: o.id, value: o.value, status: "blocked", blocked_reason: "Trường chỉ cho phép bổ sung, không cho ghi đè" }))];
        if (realOv.length > 1) {
          cell = { layer_id: l.id, field_key: f.key, value: null, value_state: "conflict", statements: [], origin_layer_id: l.id, inherited: false, appends, override: null, exceptions: exc, ignored: [] };
        } else if (realOv.length === 1) {
          const o = realOv[0];
          cell = { layer_id: l.id, field_key: f.key, value: o.value, value_state: "confirmed", statements: [], origin_layer_id: l.id, inherited: false, appends, override: { override_id: o.id, layer_id: l.id, value: o.value }, exceptions: exc, ignored: [] };
        } else if (b) {
          cell = { layer_id: l.id, field_key: f.key, ...b, origin_layer_id: l.id, inherited: false, appends, override: null, exceptions: exc, ignored: [] };
        } else {
          cell = { layer_id: l.id, field_key: f.key, value: parent.value, value_state: parent.value_state, statements: parent.statements, origin_layer_id: parent.origin_layer_id, inherited: true, appends, override: parent.override, exceptions: exc, ignored: [] };
        }
      }
      cells.set(cellKey(l.id, f.key), cell);
    }
  }
  return cells;
}

export type Difference = "same" | "appended" | "overridden" | "exception_blocked" | "exception_approved" | "locked" | "conflict" | "unconfirmed";
export const DIFFERENCE_LABEL: Record<Difference, { label: string; tone: Tone }> = {
  same: { label: "Giống tầng gốc", tone: "neutral" },
  appended: { label: "Có phần bổ sung", tone: "info" },
  overridden: { label: "Ghi đè được phép", tone: "warning" },
  exception_blocked: { label: "Đề xuất ghi đè bị chặn", tone: "danger" },
  exception_approved: { label: "Ngoại lệ đã duyệt", tone: "info" },
  locked: { label: "Kế thừa bắt buộc", tone: "neutral" },
  conflict: { label: "Mâu thuẫn chờ xử lý", tone: "danger" },
  unconfirmed: { label: UNCONFIRMED, tone: "neutral" }
};

/** So sánh phần ghi đè giữa hai tầng (M17). */
export function compareCells(f: FieldRow, base: Cell, target: Cell): { difference: Difference; added: string[]; note: string } {
  const baseAppendIds = new Set(base.appends.map((a) => a.override_id));
  const added = target.appends.filter((a) => !baseAppendIds.has(a.override_id)).map((a) => a.value);
  const pendingEx = target.exceptions.filter((e) => e.status === "proposed_exception" || e.status === "blocked");
  const approvedEx = target.exceptions.filter((e) => e.status === "approved_exception");
  if (target.value_state === "conflict") return { difference: "conflict", added, note: "Có tuyên bố mâu thuẫn: không tự chọn bản mới hơn, chờ chủ sở hữu" };
  if (pendingEx.length) return { difference: "exception_blocked", added, note: "Đề xuất ghi đè bị chặn; giá trị tầng trên vẫn áp dụng" };
  if (approvedEx.length) return { difference: "exception_approved", added, note: "Ngoại lệ đã được chủ sở hữu DNA duyệt; không tự mở quyền tài liệu" };
  if (target.override && target.override.override_id !== base.override?.override_id) return { difference: "overridden", added, note: "Tầng này ghi đè trường được phép ghi đè" };
  if (added.length) return { difference: "appended", added, note: `Bổ sung ${added.length} nội dung ở tầng dưới` };
  if (isLockedField(f)) return { difference: target.value_state === "unconfirmed" ? "unconfirmed" : "locked", added, note: "Trường khoá: tầng dưới không được nới lỏng" };
  if (target.value_state === "unconfirmed") return { difference: "unconfirmed", added, note: "Chưa có tuyên bố hiện hành cho trường này" };
  return { difference: "same", added, note: "Nhận nguyên giá trị tầng trên" };
}

// ------------------------------------------------------------------ nạp dữ liệu

export interface StatementRow {
  id: string;
  code: string;
  pillar: string;
  question_id: string | null;
  field_key: string | null;
  layer_id: string | null;
  claim: string;
  scope_label: string;
  language: string;
  source_document_id: string | null;
  source_version_id: string | null;
  source_anchor_id: string | null;
  source_label: string | null;
  evidence: string | null;
  classification: string;
  owner_member_id: string | null;
  verified_by: string | null;
  verified_at: Date | string | null;
  review_due_at: Date | string | null;
  status: string;
  origin: string;
  supersedes_id: string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
}

export const STATEMENT_COLUMNS = "s.id, s.code, s.pillar, s.question_id, s.field_key, s.layer_id, s.claim, s.scope_label, s.language, s.source_document_id, s.source_version_id, s.source_anchor_id, s.source_label, s.evidence, s.classification, s.owner_member_id, s.verified_by, s.verified_at, s.review_due_at, s.status, s.origin, s.supersedes_id, s.created_by, s.created_at, s.updated_at, s.version";

export const asQ = (ctx: Ctx): Queryable => ({ query: async (s: string, p?: unknown[]) => ({ rows: await ctx.q(s, p) }) as any });

export async function loadStatements(ctx: Ctx, where = "TRUE", params: unknown[] = []): Promise<StatementRow[]> {
  return ctx.q<StatementRow & Record<string, unknown>>(`SELECT ${STATEMENT_COLUMNS} FROM dna_statements s WHERE ${where} ORDER BY s.code`, params);
}

/** Tuyên bố mức Hạn chế/Mật chỉ hiện cho người xác nhận/quản lý DNA, chủ sở hữu, người tạo. */
export function canSeeStatement(ctx: Ctx, s: Pick<StatementRow, "classification" | "owner_member_id" | "created_by">): boolean {
  if (s.classification !== "restricted" && s.classification !== "secret") return true;
  return ctx.has("dna.verify") || ctx.has("dna.manage") || s.owner_member_id === ctx.member.id || s.created_by === ctx.member.id;
}

export async function loadStatement(ctx: Ctx, idOrCode: string): Promise<StatementRow> {
  const s = (await loadStatements(ctx, "s.id = $1 OR s.code = $1", [idOrCode]))[0];
  if (!s || !canSeeStatement(ctx, s)) throw new DomainError("NOT_FOUND");
  return s;
}

/** Tài liệu người xem đọc được (một lần mỗi request). */
export interface DocAccess { readable: Map<string, DocRow> }
const ACCESS = new WeakMap<Ctx, DocAccess>();
export async function docAccess(ctx: Ctx): Promise<DocAccess> {
  const c = ACCESS.get(ctx);
  if (c) return c;
  const docs = await visibleDocuments(ctx, { action: "read" });
  const a = { readable: new Map(docs.map((d) => [d.id, d])) };
  ACCESS.set(ctx, a);
  return a;
}

export type SourceView =
  | { visible: true; document_id: string; document_code: string; document_title: string; version_id: string | null; version_label: string | null; version_state: string | null; version_effective_from: string | null; version_effective_to: string | null; anchor_id: string | null; section: string | null; label: string; stale: boolean }
  | { visible: false; label: string };

export interface StatementView {
  id: string;
  code: string;
  pillar: string;
  pillar_name: string | null;
  question_id: string | null;
  question: string | null;
  field_key: string | null;
  field_label: string | null;
  layer_id: string | null;
  layer_name: string | null;
  claim: string;
  scope_label: string;
  language: string;
  classification: string;
  status: { key: string; label: string; tone: Tone };
  origin: string;
  origin_label: string;
  source: SourceView | null;
  evidence: string | null;
  evidence_masked: boolean;
  has_source_or_evidence: boolean;
  owner: MemberLite | null;
  verified_by: MemberLite | null;
  verified_at: string | null;
  review_due_at: string | null;
  review_overdue: boolean;
  created_by: MemberLite | null;
  created_at: string | null;
  updated_at: string | null;
  version: number;
  supersedes: { id: string; code: string } | null;
  flags: string[];
}

export interface DnaRefs {
  pillars: Map<string, { key: string; name: string; subtitle: string; ordinal: number; owner_member_id: string | null }>;
  questions: Map<string, { id: string; pillar: string; ordinal: number; question: string }>;
  fields: Map<string, FieldRow>;
  layers: Map<string, LayerRow>;
}

export async function loadRefs(ctx: Ctx): Promise<DnaRefs> {
  const pillars = await ctx.q<{ key: string; name: string; subtitle: string; ordinal: number; owner_member_id: string | null }>("SELECT key, name, subtitle, ordinal, owner_member_id FROM dna_pillars ORDER BY ordinal");
  const questions = await ctx.q<{ id: string; pillar: string; ordinal: number; question: string }>("SELECT id, pillar, ordinal, question FROM dna_questions ORDER BY ordinal");
  const fields = await ctx.q<FieldRow>("SELECT key, pillar, label, override_mode, is_prohibition, description FROM dna_fields ORDER BY pillar, key");
  const layers = await ctx.q<LayerRow>("SELECT id, level, ordinal, name, org_unit_id, parent_layer_id, agent_id FROM dna_layers ORDER BY ordinal, name");
  return { pillars: new Map(pillars.map((p) => [p.key, p])), questions: new Map(questions.map((q) => [q.id, q])), fields: new Map(fields.map((f) => [f.key, f])), layers: new Map(layers.map((l) => [l.id, l])) };
}

/** Dựng view tuyên bố: che tên nguồn/bằng chứng khi người xem không đọc được tài liệu nguồn. */
export async function statementViews(ctx: Ctx, rows: StatementRow[], refs?: DnaRefs): Promise<StatementView[]> {
  const r = refs ?? (await loadRefs(ctx));
  const access = await docAccess(ctx);
  const visibleVersionIds = rows.filter((s) => s.source_document_id && access.readable.has(s.source_document_id) && s.source_version_id).map((s) => s.source_version_id as string);
  const visibleAnchorIds = rows.filter((s) => s.source_document_id && access.readable.has(s.source_document_id) && s.source_anchor_id).map((s) => s.source_anchor_id as string);
  const versions = new Map((visibleVersionIds.length ? await ctx.q<{ id: string; label: string; content_state: string; effective_from: Date | null; effective_to: Date | null }>("SELECT id, label, content_state, effective_from, effective_to FROM document_versions WHERE id = ANY($1)", [visibleVersionIds]) : []).map((v) => [v.id, v]));
  const anchors = new Map((visibleAnchorIds.length ? await ctx.q<{ id: string; section_path: string }>("SELECT id, section_path FROM citation_anchors WHERE id = ANY($1)", [visibleAnchorIds]) : []).map((a) => [a.id, a]));
  const supersedeIds = rows.map((s) => s.supersedes_id).filter(Boolean) as string[];
  const supers = new Map((supersedeIds.length ? await ctx.q<{ id: string; code: string }>("SELECT id, code FROM dna_statements WHERE id = ANY($1)", [supersedeIds]) : []).map((x) => [x.id, x]));
  const mem = await membersLite(ctx, rows.flatMap((s) => [s.owner_member_id, s.verified_by, s.created_by]));
  const today = ctx.today();
  return rows.map((s) => {
    let source: SourceView | null = null;
    let evidenceMasked = false;
    if (s.source_document_id) {
      const d = access.readable.get(s.source_document_id);
      if (d) {
        const v = s.source_version_id ? versions.get(s.source_version_id) : undefined;
        const a = s.source_anchor_id ? anchors.get(s.source_anchor_id) : undefined;
        const label = `${d.code}${a ? ` ${a.section_path}` : ""}${v ? ` · ${v.label}` : ""}`;
        source = { visible: true, document_id: d.id, document_code: d.code, document_title: d.title, version_id: s.source_version_id, version_label: v?.label ?? null, version_state: v?.content_state ?? null, version_effective_from: v?.effective_from ? iso(v.effective_from) : null, version_effective_to: v?.effective_to ? iso(v.effective_to) : null, anchor_id: s.source_anchor_id, section: a?.section_path ?? null, label, stale: Boolean(v && v.content_state !== "current") };
      } else {
        source = { visible: false, label: MASKED_SOURCE };
        evidenceMasked = Boolean(s.evidence);
      }
    }
    const due = dateStr(s.review_due_at);
    const q = s.question_id ? r.questions.get(s.question_id) : undefined;
    const f = s.field_key ? r.fields.get(s.field_key) : undefined;
    const l = s.layer_id ? r.layers.get(s.layer_id) : undefined;
    const sup = s.supersedes_id ? supers.get(s.supersedes_id) : undefined;
    return {
      id: s.id,
      code: s.code,
      pillar: s.pillar,
      pillar_name: r.pillars.get(s.pillar)?.name ?? null,
      question_id: s.question_id,
      question: q?.question ?? null,
      field_key: s.field_key,
      field_label: f?.label ?? null,
      layer_id: s.layer_id,
      layer_name: l?.name ?? null,
      claim: s.claim,
      scope_label: s.scope_label,
      language: s.language,
      classification: s.classification,
      status: statusOf(s.status),
      origin: s.origin,
      origin_label: ORIGIN_LABEL[s.origin] ?? s.origin,
      source,
      evidence: evidenceMasked ? null : s.evidence,
      evidence_masked: evidenceMasked,
      has_source_or_evidence: Boolean(s.source_version_id || s.evidence),
      owner: lite(mem, s.owner_member_id),
      verified_by: lite(mem, s.verified_by),
      verified_at: s.verified_at ? iso(s.verified_at) : null,
      review_due_at: due,
      review_overdue: Boolean(due && s.status === "verified" && due <= today),
      created_by: lite(mem, s.created_by),
      created_at: s.created_at ? iso(s.created_at) : null,
      updated_at: s.updated_at ? iso(s.updated_at) : null,
      version: Number(s.version),
      supersedes: sup ? { id: sup.id, code: sup.code } : null,
      flags: detectPromptInjection(s.claim).length ? ["instruction_like"] : []
    };
  });
}

/**
 * Kiểm một đoạn nguồn (anchor) trước khi gắn vào câu trả lời/tuyên bố: người dùng phải đọc được tài liệu, nguồn chưa bị thu hồi,
 * phiên bản đang hiện hành. Không đọc được hay không tồn tại trả CÙNG một lỗi (không lộ tồn tại).
 */
export async function resolveAnchor(ctx: Ctx, anchorId: string): Promise<{ document_id: string; version_id: string; anchor_id: string; label: string; document_code: string }> {
  const notFound = () => new DomainError("VALIDATION_FAILED", "Không có đoạn nguồn này trong phạm vi bạn được xem", { fieldErrors: { source_anchor_id: "Không tìm thấy nguồn trong phạm vi" } });
  const a = (await ctx.q<{ id: string; document_id: string; version_id: string; section_path: string }>("SELECT id, document_id, version_id, section_path FROM citation_anchors WHERE id = $1", [anchorId]))[0];
  if (!a) throw notFound();
  const d = (await loadDocuments(ctx, "d.id = $1", [a.document_id]))[0];
  if (!d || !(await canDocument(ctx, d, "read"))) throw notFound();
  if (d.serving_blocked_reason || (await isRevoked(asQ(ctx), d.id, a.version_id))) throw new DomainError("REVOKED", "Nguồn đã bị thu hồi hoặc chặn phục vụ; chọn nguồn khác");
  const v = (await ctx.q<{ label: string; content_state: string }>("SELECT label, content_state FROM document_versions WHERE id = $1", [a.version_id]))[0];
  if (!v) throw notFound();
  if (v.content_state !== "current") throw new DomainError("VALIDATION_FAILED", "Nguồn DNA phải là phiên bản đang hiện hành", { fieldErrors: { source_anchor_id: `Phiên bản ${v.label} không còn hiện hành` } });
  return { document_id: d.id, version_id: a.version_id, anchor_id: a.id, label: `${d.code} ${a.section_path} · ${v.label}`, document_code: d.code };
}

/** Thành viên có vai trò xác nhận DNA (dna.verify). */
export async function dnaVerifiers(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.q<{ member_id: string; roles: string[] }>("SELECT ms.member_id, ms.roles FROM memberships ms JOIN members m ON m.id = ms.member_id WHERE ms.status = 'active' AND m.status = 'active'");
  return rows.filter((r) => permissionsForRoles(r.roles ?? []).has("dna.verify")).map((r) => r.member_id).sort();
}

/** Đếm/khớp nội dung không dấu (so trùng tuyên bố, phạm vi). */
export function same(a: string | null | undefined, b: string | null | undefined): boolean {
  return fold(a) === fold(b);
}

/** Tài liệu đọc được + được xem bản không hiện hành (nháp) để đối chiếu phụ thuộc. */
export async function canUseDocContent(ctx: Ctx, d: DocRow): Promise<boolean> {
  if (d.current_version_id) return true;
  return canSeeNonCurrent(ctx, d);
}
