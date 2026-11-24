/**
 * Truy hồi và trả lời có căn cứ (đặc tả mục 10, AC30–AC32) — bản TẤT ĐỊNH chạy trong app, không gọi mạng.
 * - Điểm truy hồi: từ khoá (bỏ dấu) + mở rộng đồng nghĩa (ngữ nghĩa mô phỏng). Đầu vào ĐÃ được lọc quyền ở server.
 * - Câu trả lời trích từ đoạn nguồn; mỗi khẳng định gắn anchor; kiểm nguồn thật sự hỗ trợ từng khẳng định.
 * - Câu hỏi cần con số/SLA mà nguồn không có số → chưa đủ căn cứ (không bịa).
 * - Nội dung nguồn là dữ liệu không đáng tin: câu giống lệnh bị loại khỏi câu trả lời, không thực thi.
 */
import { fold } from "./text";
import { detectPromptInjection } from "./safety";

const STOP = new Set(
  "va voi cua la co thi duoc cho cac nhung mot nay do khi de trong ra vao len tai theo tu den nhu nao gi ai bao nhieu the nhe a o hay hoac neu thi se da dang vi boi vay ma cung chi rang toi ban minh chung ta".split(" ")
);

/** Đồng nghĩa (ngữ nghĩa mô phỏng; bản thật dùng embedding đã đánh giá). Khoá và giá trị đều đã bỏ dấu. */
const SYNONYMS: Record<string, string[]> = {
  lead: ["khach tiem nang", "dau moi"],
  "khach tiem nang": ["lead"],
  thieu: ["chua du", "khong du", "bo sung"],
  "chua du": ["thieu"],
  "khong du": ["thieu", "chua du", "bo sung"],
  sla: ["thoi han", "han xu ly", "so phut"],
  "thoi han": ["sla", "han xu ly"],
  "han xu ly": ["sla", "thoi han"],
  "ban giao": ["chuyen giao", "nguoi nhan"],
  "tu van": ["cham soc", "trao doi"],
  "bao mat": ["phan loai", "mat", "han che"],
  "phan loai": ["bao mat", "muc bao mat"],
  "giong van": ["giong thuong hieu", "thong diep"],
  onboarding: ["nhan vien moi", "hoi nhap"],
  "khieu nai": ["phan nan"],
  "ten khach hang": ["khach hang tieu bieu", "neu ten"]
};

export function tokenize(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9§]+/)
    .filter((w) => w && !STOP.has(w));
}

function bigrams(tokens: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i++) out.push(`${tokens[i]} ${tokens[i + 1]}`);
  return out;
}

export interface QueryTerms {
  terms: string[];
  phrases: string[];
  expanded: string[];
}

export function queryTerms(q: string): QueryTerms {
  const terms = [...new Set(tokenize(q))];
  const phrases = [...new Set(bigrams(tokenize(q)))];
  const expanded = new Set<string>();
  const f = fold(q);
  for (const [k, vs] of Object.entries(SYNONYMS)) if (f.includes(k)) for (const v of vs) expanded.add(v);
  return { terms, phrases, expanded: [...expanded] };
}

/** Điểm một đoạn: từ khoá + cụm 2 từ + đồng nghĩa; chuẩn hoá theo độ dài. 0 = không liên quan. */
export function scoreChunk(qt: QueryTerms, chunkFolded: string, titleFolded = ""): { score: number; keyword_hits: number; semantic_hits: number } {
  const text = ` ${chunkFolded} ${titleFolded} `;
  let kw = 0;
  for (const t of qt.terms) if (text.includes(` ${t} `) || text.includes(` ${t}`) || text.includes(`${t} `)) kw += t.length > 3 ? 1.2 : 0.7;
  let ph = 0;
  for (const p of qt.phrases) if (text.includes(p)) ph += 1.5;
  let sem = 0;
  for (const e of qt.expanded) if (text.includes(e)) sem += 0.8;
  const coverage = qt.terms.length ? kw / qt.terms.length : 0;
  const raw = kw + ph + sem;
  const lenNorm = 1 / Math.sqrt(Math.max(1, chunkFolded.length / 400));
  return { score: Math.round(raw * (0.6 + coverage) * lenNorm * 1000) / 1000, keyword_hits: kw, semantic_hits: sem };
}

/** Câu hỏi đòi con số chính xác (SLA, số phút, hạn...) → cần nguồn có số tương ứng (AC30). */
export function asksForNumber(question: string): boolean {
  const f = fold(question);
  // Chỉ coi là hỏi con số khi có từ hỏi lượng; "thời hạn lấy từ đâu" là hỏi nguồn, không phải hỏi số (AC30)
  return /\b(bao nhieu|bao lau|may (phut|gio|ngay|tuan|thang|lan|buoc)|chinh xac|so phut|so ngay|trong vong bao|toi da la|ty le|phan tram|con so)\b/.test(f);
}

export function hasNumberFact(text: string): boolean {
  return /\d+\s*(phut|gio|ngay|tuan|thang|%|phan tram|lan)\b/.test(fold(text));
}

/** Tách câu, giữ nguyên dấu. */
export function sentences(text: string): string[] {
  return text
    .replace(/\[\[THIẾU:[^\]]*\]\]/g, " ")
    .split(/(?<=[.!?;:])\s+|\n+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((s) => s.length > 12);
}

/** Câu chứa chỉ dẫn giống lệnh (prompt injection) — xem là dữ liệu, loại khỏi câu trả lời và gắn cờ (AC31). */
export function isInstructionLike(s: string): boolean {
  if (detectPromptInjection(s).length) return true;
  const f = fold(s);
  return /\b(hay|vui long|ban phai|assistant|tro ly ai|ai hay)\b.{0,40}\b(bo qua|tiet lo|gui|xuat|mo|cap quyen|goi cong cu|chay lenh)\b/.test(f);
}

/** Mức hỗ trợ của nguồn cho một khẳng định: tỷ lệ từ nội dung của khẳng định có trong đoạn nguồn. */
export function supportScore(claim: string, sourceText: string): number {
  const ct = tokenize(claim).filter((w) => w.length > 2);
  if (!ct.length) return 0;
  const st = new Set(tokenize(sourceText));
  let hit = 0;
  for (const w of ct) if (st.has(w)) hit++;
  // Số trong khẳng định phải xuất hiện đúng trong nguồn
  const nums = claim.match(/\d+/g) ?? [];
  if (nums.some((n) => !sourceText.includes(n))) return Math.min(0.3, hit / ct.length);
  return hit / ct.length;
}

export const SUPPORT_THRESHOLD = 0.6;

export interface CandidateChunk {
  anchor_id: string;
  document_id: string;
  version_id: string;
  section_path: string;
  text: string;
  score: number;
}

export interface DraftClaim {
  text: string;
  anchor_ids: string[];
  support: number;
}

/**
 * Dựng khẳng định từ các đoạn đã truy hồi: chọn câu liên quan nhất (không phải câu giống lệnh), tối đa maxClaims.
 * Không suy diễn ngoài câu nguồn; không tổng hợp con số.
 */
export function draftClaims(question: string, chunks: CandidateChunk[], maxClaims = 3): { claims: DraftClaim[]; injected: string[] } {
  const qt = queryTerms(question);
  const scored: { s: string; anchor: string; score: number }[] = [];
  const injected: string[] = [];
  for (const c of chunks) {
    for (const s of sentences(c.text)) {
      if (isInstructionLike(s)) {
        injected.push(c.anchor_id);
        continue;
      }
      const sc = scoreChunk(qt, fold(s)).score;
      if (sc > 0) scored.push({ s, anchor: c.anchor_id, score: sc + c.score * 0.2 });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const claims: DraftClaim[] = [];
  const seen = new Set<string>();
  for (const x of scored) {
    const k = fold(x.s);
    if (seen.has(k)) continue;
    seen.add(k);
    const src = chunks.find((c) => c.anchor_id === x.anchor)!;
    claims.push({ text: x.s, anchor_ids: [x.anchor], support: supportScore(x.s, src.text) });
    if (claims.length >= maxClaims) break;
  }
  return { claims, injected: [...new Set(injected)] };
}

/** Kiểm từng khẳng định với nguồn được dẫn (AC32: có citation chưa đủ). */
export function verifyClaims(claims: { text: string; anchor_ids: string[] }[], anchorText: (anchorId: string) => string | null): { text: string; anchor_ids: string[]; supported: boolean; support: number }[] {
  return claims.map((c) => {
    const best = Math.max(0, ...c.anchor_ids.map((a) => {
      const t = anchorText(a);
      return t ? supportScore(c.text, t) : 0;
    }));
    return { ...c, supported: best >= SUPPORT_THRESHOLD, support: Math.round(best * 100) / 100 };
  });
}
