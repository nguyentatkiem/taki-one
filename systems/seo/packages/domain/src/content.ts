/**
 * Nội dung theo block: revision bất biến, patch theo block_id với base_revision. Chấp nhận một patch chỉ
 * sửa block đó (S15). Quality gates: blocker không bị che bởi điểm trung bình cao (S16).
 */
import { hashPayload } from "./hash";

export interface Block { id: string; type: "heading" | "paragraph" | "list" | "quote" | "faq" | "cta"; text: string; claim_ids?: string[] }
export interface ContentBody { blocks: Block[] }

export function bodyHash(b: ContentBody): string {
  return `sha256:${hashPayload(b)}`;
}

export interface Patch { id: string; block_id: string; base_revision_id: string; before: string; after: string; rationale: string; source: "ai" | "user"; citations?: string[] }

export type PatchResult = { ok: true; body: ContentBody } | { ok: false; code: "VERSION_CONFLICT" | "NOT_FOUND"; reason: string };

export function applyPatch(body: ContentBody, currentRevisionId: string, p: Patch): PatchResult {
  if (p.base_revision_id !== currentRevisionId) return { ok: false, code: "VERSION_CONFLICT", reason: `Patch dựa trên ${p.base_revision_id} nhưng bản hiện tại là ${currentRevisionId}` };
  const i = body.blocks.findIndex((b) => b.id === p.block_id);
  if (i < 0) return { ok: false, code: "NOT_FOUND", reason: `Không có block ${p.block_id}` };
  if (body.blocks[i].text !== p.before) return { ok: false, code: "VERSION_CONFLICT", reason: "Nội dung block đã đổi so với lúc AI đề xuất" };
  const blocks = body.blocks.map((b, j) => (j === i ? { ...b, text: p.after } : b));
  return { ok: true, body: { blocks } };
}

/** Diff từng block giữa hai bản. */
export function diffBodies(a: ContentBody, b: ContentBody): { block_id: string; kind: "added" | "removed" | "changed"; before?: string; after?: string }[] {
  const out: { block_id: string; kind: "added" | "removed" | "changed"; before?: string; after?: string }[] = [];
  const am = new Map(a.blocks.map((x) => [x.id, x]));
  const bm = new Map(b.blocks.map((x) => [x.id, x]));
  for (const x of a.blocks) {
    const y = bm.get(x.id);
    if (!y) out.push({ block_id: x.id, kind: "removed", before: x.text });
    else if (y.text !== x.text) out.push({ block_id: x.id, kind: "changed", before: x.text, after: y.text });
  }
  for (const y of b.blocks) if (!am.has(y.id)) out.push({ block_id: y.id, kind: "added", after: y.text });
  return out;
}

export function wordCount(b: ContentBody): number {
  return b.blocks.reduce((n, x) => n + x.text.trim().split(/\s+/).filter(Boolean).length, 0);
}

export interface GateResult { gate: string; label: string; status: "pass" | "warn" | "block"; detail: string }

/**
 * Cổng chất lượng: intent, factuality, originality, source rights, brand, accessibility, metadata, technical.
 * Tổng hợp: có blocker → không được duyệt, bất kể điểm.
 */
export function summarizeGates(gates: GateResult[]): { blocked: boolean; blockers: GateResult[]; warnings: GateResult[]; score: number } {
  const blockers = gates.filter((g) => g.status === "block");
  const warnings = gates.filter((g) => g.status === "warn");
  const score = gates.length ? Math.round((gates.reduce((a, g) => a + (g.status === "pass" ? 1 : g.status === "warn" ? 0.5 : 0), 0) / gates.length) * 100) : 0;
  return { blocked: blockers.length > 0, blockers, warnings, score };
}

/** Claim trong nội dung: thiếu nguồn hoặc nguồn bị thu hồi là blocker (T029, T031). */
export function claimGate(claims: { id: string; text: string; status: string; importance: "high" | "normal" }[]): GateResult {
  const bad = claims.filter((c) => ["needs_evidence", "revoked", "disputed", "expired", "draft"].includes(c.status));
  const hard = bad.filter((c) => c.importance === "high" || c.status === "revoked");
  if (hard.length) return { gate: "factuality", label: "Dữ kiện và claim", status: "block", detail: `${hard.length} claim quan trọng thiếu/thu hồi bằng chứng: ${hard.map((c) => c.id).join(", ")}` };
  if (bad.length) return { gate: "factuality", label: "Dữ kiện và claim", status: "warn", detail: `${bad.length} claim phụ cần bổ sung nguồn` };
  return { gate: "factuality", label: "Dữ kiện và claim", status: "pass", detail: `${claims.length} claim đều có bằng chứng hiệu lực` };
}

/** Jaccard theo shingle 5 từ để tìm đoạn trùng nội bộ (không phải "AI detector"). */
export function similarity(a: string, b: string, k = 5): number {
  const sh = (s: string) => {
    const w = s.toLowerCase().normalize("NFC").split(/\s+/).filter(Boolean);
    const set = new Set<string>();
    for (let i = 0; i + k <= w.length; i++) set.add(w.slice(i, i + k).join(" "));
    return set;
  };
  const A = sh(a);
  const B = sh(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
