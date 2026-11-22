/**
 * S03 Bộ não doanh nghiệp (UI_03) và S24 Giải quyết mâu thuẫn tri thức (UI_24).
 * Tài liệu: uploaded → scanning → extracting → indexed (→ reviewed khi mọi claim đã xác minh). extracting/indexed không đồng nghĩa verified.
 * Nội dung tài liệu là dữ liệu không đáng tin cậy: chỉ dẫn kiểu "tăng ngân sách" không bao giờ tạo action (T08).
 * Loại file ngoài allowlist hoặc chữ ký file sai bị chặn trước khi index (T09). URL nguồn nội bộ bị chặn (T10).
 * Retrieval luôn lọc tenant; purpose=creative loại claim hết hạn, chưa xác minh, đang mâu thuẫn, nguồn đã thu hồi (T23, T24).
 */
import type { FastifyInstance } from "fastify";
import { inflateRawSync, inflateSync } from "node:zlib";
import { TextDecoder } from "node:util";
import { z } from "zod";
import { DomainError } from "@taki/contracts";
import { localDate, newId } from "@taki/domain";
import { hashPayload, sha256 } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../server";
import type { Ctx } from "../context";
import { iso, num, pageOf, pickSort, sendOk, sortRows, ymd } from "../http";
import { withIdempotency } from "../lib/idempotency";
import { audit, outbox } from "../lib/audit";
import { scopedMeta, usersByIds } from "./organization";

// ---------------------------------------------------------------- Loại file, ngày, chuẩn hoá chữ

export const DOC_TYPES: Record<string, { type: "pdf" | "docx" | "xlsx" | "txt" | "csv" | "md"; label: string; ext: string[] }> = {
  "application/pdf": { type: "pdf", label: "PDF", ext: ["pdf"] },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { type: "docx", label: "Word", ext: ["docx"] },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { type: "xlsx", label: "Excel", ext: ["xlsx"] },
  "text/plain": { type: "txt", label: "Văn bản", ext: ["txt"] },
  "text/csv": { type: "csv", label: "CSV", ext: ["csv"] },
  "text/markdown": { type: "md", label: "Markdown", ext: ["md", "markdown"] }
};
export const MAX_UPLOAD_BYTES = 1_500_000;
const BLOCKED_EXT = ["exe", "dll", "bat", "cmd", "com", "msi", "sh", "ps1", "js", "mjs", "vbs", "jar", "apk", "app", "scr", "html", "htm", "svg", "xml", "php", "py", "docm", "xlsm", "pptm", "zip", "rar", "7z", "iso", "dmg"];

export function docTypeOf(mime: string): { type: string; label: string } {
  const d = DOC_TYPES[mime];
  return d ? { type: d.type, label: d.label } : { type: "other", label: "Khác" };
}

export function todayLocal(ctx: Ctx): string {
  return localDate(ctx.now(), ctx.tenant.timezone);
}

/** Thời điểm UTC của 00:00 ngày `date` theo timezone doanh nghiệp. */
export function localMidnightIso(date: string, timeZone: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(guess));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asLocal = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second"));
  const offset = asLocal - guess;
  return new Date(guess - offset).toISOString();
}

export function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDaysYmd(s: string, n: number): string {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function normalizeVi(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
}

export function tokensOf(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
}

const zDate = z.string().refine(isValidDate, "Ngày dạng YYYY-MM-DD hợp lệ");

// ---------------------------------------------------------------- Trạng thái claim

export interface ClaimRow {
  id: string;
  document_id: string;
  product_id: string | null;
  subject: string;
  claim_key: string;
  value: string;
  source_span: string;
  valid_from: string;
  valid_until: string | null;
  verification: string;
  reviewer_id: string | null;
  reviewed_at: unknown;
  condition_note: string | null;
  version: number;
  created_at: unknown;
  doc_title: string;
  doc_state: string;
  doc_mime: string;
  doc_revoked_at: unknown;
  doc_expires_at: string | null;
  product_brand_id: string | null;
}

export const VERIFICATION_LABEL: Record<string, string> = { unverified: "Chưa xác minh", verified: "Đã xác minh", rejected: "Bị từ chối", expired: "Hết hiệu lực", conflict: "Đang mâu thuẫn" };

export type ClaimStatusCode = "ok" | "revoked" | "rejected" | "conflict" | "expired" | "not_yet_valid" | "unverified";
export interface ClaimStatus { code: ClaimStatusCode; label: string; usable_for_creative: boolean; in_force: boolean; reasons: string[] }

/** Đánh giá một claim tại ngày `today` (ngày địa phương). in_force = còn hiệu lực (mẫu số mức hoàn thiện). */
export function claimStatus(c: Pick<ClaimRow, "verification" | "valid_from" | "valid_until" | "doc_revoked_at">, today: string): ClaimStatus {
  const reasons: string[] = [];
  const from = ymd(c.valid_from)!;
  const until = ymd(c.valid_until);
  const revoked = Boolean(c.doc_revoked_at);
  const expired = c.verification === "expired" || (until !== null && until < today);
  const notYet = from > today;
  if (revoked) reasons.push("Nguồn đã bị thu hồi");
  if (c.verification === "rejected") reasons.push("Claim đã bị từ chối");
  if (c.verification === "conflict") reasons.push("Claim đang mâu thuẫn với nguồn khác, chờ người xác minh xử lý");
  if (expired) reasons.push(until ? `Hết hiệu lực từ sau ${until}` : "Claim đã hết hiệu lực");
  if (notYet) reasons.push(`Chưa đến ngày hiệu lực ${from}`);
  if (c.verification === "unverified") reasons.push("Chưa được xác minh");
  const code: ClaimStatusCode = revoked ? "revoked" : c.verification === "rejected" ? "rejected" : c.verification === "conflict" ? "conflict" : expired ? "expired" : notYet ? "not_yet_valid" : c.verification === "unverified" ? "unverified" : "ok";
  const label = { ok: "Đã xác minh, còn hiệu lực", revoked: "Nguồn đã thu hồi", rejected: "Bị từ chối", conflict: "Đang mâu thuẫn", expired: "Hết hiệu lực", not_yet_valid: "Chưa đến ngày hiệu lực", unverified: "Chưa xác minh" }[code];
  return { code, label, usable_for_creative: code === "ok", in_force: !revoked && c.verification !== "rejected" && !expired && !notYet, reasons };
}

const CLAIM_SELECT = `SELECT c.*, d.title AS doc_title, d.state AS doc_state, d.mime AS doc_mime, d.revoked_at AS doc_revoked_at, d.expires_at::text AS doc_expires_at, p.brand_id AS product_brand_id,
  c.valid_from::text AS valid_from, c.valid_until::text AS valid_until
  FROM knowledge_claims c JOIN documents d ON d.id = c.document_id AND d.tenant_id = c.tenant_id
  LEFT JOIN products p ON p.id = c.product_id AND p.tenant_id = c.tenant_id`;

/** Đọc claim, luôn lọc tenant tường minh (ngoài RLS). */
export async function loadClaims(ctx: Ctx, opts: { ids?: string[]; productId?: string; documentIds?: string[]; claimKey?: string } = {}): Promise<ClaimRow[]> {
  const rows = await ctx.q<ClaimRow>(
    `${CLAIM_SELECT} WHERE c.tenant_id = $1 AND ($2::text[] IS NULL OR c.id = ANY($2)) AND ($3::text IS NULL OR c.product_id = $3) AND ($4::text[] IS NULL OR c.document_id = ANY($4)) AND ($5::text IS NULL OR c.claim_key = $5) ORDER BY c.created_at, c.id`,
    [ctx.tenant.id, opts.ids ?? null, opts.productId ?? null, opts.documentIds ?? null, opts.claimKey ?? null]
  );
  const scope = await ctx.scopedBrandIds();
  return scope ? rows.filter((r) => !r.product_brand_id || scope.includes(r.product_brand_id)) : rows;
}

export function claimView(c: ClaimRow, today: string, users?: Map<string, { name: string }>) {
  const st = claimStatus(c, today);
  return {
    id: c.id,
    document_id: c.document_id,
    document_title: c.doc_title,
    document_type: docTypeOf(c.doc_mime).label,
    product_id: c.product_id,
    subject: c.subject,
    claim_key: c.claim_key,
    value: c.value,
    amount_minor: parseAmountMinor(c.claim_key, c.value),
    source_span: c.source_span,
    valid_from: ymd(c.valid_from),
    valid_until: ymd(c.valid_until),
    verification: c.verification,
    verification_label: VERIFICATION_LABEL[c.verification] ?? c.verification,
    condition_note: c.condition_note ?? null,
    status: st,
    reviewer_name: c.reviewer_id ? users?.get(c.reviewer_id)?.name ?? c.reviewer_id : null,
    reviewed_at: iso(c.reviewed_at),
    version: c.version
  };
}

/** "6.000.000 đ" → "6000000" cho claim giá; null nếu không phải giá hoặc không đọc được. */
export function parseAmountMinor(claimKey: string, value: string): string | null {
  if (!claimKey.startsWith("price.")) return null;
  const m = value.match(/(\d{1,3}(?:[.,]\d{3})+|\d{4,})/);
  return m ? m[1].replace(/[.,]/g, "") : null;
}

async function snapshotClaim(q: Queryable, ctx: Ctx, claimId: string, change: string) {
  const c = (await q.query<any>("SELECT id, subject, claim_key, value, source_span, valid_from::text AS valid_from, valid_until::text AS valid_until, verification, reviewer_id, condition_note, version FROM knowledge_claims WHERE id = $1", [claimId])).rows[0];
  if (!c) return null;
  await q.query("INSERT INTO knowledge_claim_versions (id, tenant_id, claim_id, version_no, change, snapshot, actor_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [newId("kcv"), ctx.tenant.id, claimId, c.version, change, JSON.stringify(c), ctx.user.id, ctx.nowIso()]);
  return c;
}

// ---------------------------------------------------------------- Kiểm tra URL nguồn (T10)

export function checkSourceUrl(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "URL nguồn không hợp lệ" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "Chỉ chấp nhận URL http hoặc https" };
  if (u.username || u.password) return { ok: false, reason: "URL không được chứa thông tin đăng nhập" };
  if (u.port && u.port !== "80" && u.port !== "443") return { ok: false, reason: "Chỉ chấp nhận cổng 80 hoặc 443" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, reason: "URL thiếu tên miền" };
  if (host.startsWith("[") || host.includes(":")) return { ok: false, reason: "Không chấp nhận địa chỉ IPv6 trực tiếp" };
  const blockedNames = ["localhost", "metadata", "metadata.google.internal", "instance-data", "kubernetes.default"];
  const blockedSuffix = [".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet", ".svc", ".cluster.local"];
  if (blockedNames.includes(host) || blockedSuffix.some((s) => host.endsWith(s))) return { ok: false, reason: "URL trỏ tới máy chủ nội bộ bị chặn" };
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const priv = a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
    if (priv) return { ok: false, reason: "URL trỏ tới địa chỉ IP nội bộ hoặc metadata bị chặn" };
  } else if (!host.includes(".")) {
    return { ok: false, reason: "Tên máy chủ không có tên miền đầy đủ bị chặn" };
  }
  return { ok: true, url: u.toString() };
}

// ---------------------------------------------------------------- Đọc file: chữ ký, zip, trích văn bản

function readZip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip: thiếu central directory");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count > 2000) throw new Error("zip: quá nhiều mục");
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error("zip: central directory hỏng");
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nlen).toString("utf8");
    off += 46 + nlen + elen + clen;
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new Error("zip: local header hỏng");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    total += usize;
    if (usize > 10_000_000 || total > 25_000_000) throw new Error("zip: dung lượng giải nén vượt giới hạn");
    if (!/\.(xml|rels)$/i.test(name) && !name.endsWith("/") && !/vbaProject\.bin$/i.test(name)) {
      out.set(name, Buffer.alloc(0));
      continue;
    }
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, inflateRawSync(data, { maxOutputLength: 10_000_000 }));
    else throw new Error("zip: phương thức nén không hỗ trợ");
  }
  return out;
}

/** Kiểm tra chữ ký file khớp loại khai báo, chặn macro và file thực thi (T09). */
export function sniffFile(type: string, buf: Buffer): { ok: true; zip?: Map<string, Buffer> } | { ok: false; reason: string } {
  const head = buf.subarray(0, 8);
  if (head.subarray(0, 2).toString("latin1") === "MZ" || head.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) || head.subarray(0, 2).toString("latin1") === "#!") return { ok: false, reason: "Nội dung là file thực thi hoặc script, không được phép" };
  if (type === "pdf") return head.subarray(0, 5).toString("latin1") === "%PDF-" ? { ok: true } : { ok: false, reason: "Nội dung không phải PDF hợp lệ (sai chữ ký file)" };
  if (type === "docx" || type === "xlsx") {
    if (!head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return { ok: false, reason: "Nội dung không phải tài liệu Office hợp lệ (sai chữ ký file)" };
    let zip: Map<string, Buffer>;
    try {
      zip = readZip(buf);
    } catch (e) {
      return { ok: false, reason: `Không đọc được tài liệu Office: ${(e as Error).message}` };
    }
    if ([...zip.keys()].some((k) => /vbaProject\.bin$/i.test(k))) return { ok: false, reason: "Tài liệu chứa macro, không được phép" };
    const main = type === "docx" ? "word/document.xml" : "xl/workbook.xml";
    if (!zip.has(main)) return { ok: false, reason: `Thiếu ${main}, không phải file ${type.toUpperCase()} hợp lệ` };
    return { ok: true, zip };
  }
  if (buf.includes(0)) return { ok: false, reason: "File văn bản chứa byte nhị phân, không được phép" };
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return { ok: false, reason: "File văn bản phải mã hoá UTF-8" };
  }
  return { ok: true };
}

function decodeXmlEntities(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");
}

function pdfStrings(src: string): string[] {
  const out: string[] = [];
  const re = /\(((?:\\.|[^\\)])*)\)\s*(?:Tj|'|")|\[((?:\((?:\\.|[^\\)])*\)|[^\]])*)\]\s*TJ/g;
  const unesc = (x: string) => x.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, e: string) => (/^[0-7]+$/.test(e) ? String.fromCharCode(parseInt(e, 8)) : ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[e] ?? e));
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m[1] !== undefined) out.push(unesc(m[1]));
    else if (m[2] !== undefined) out.push([...m[2].matchAll(/\(((?:\\.|[^\\)])*)\)/g)].map((x) => unesc(x[1])).join(""));
  }
  return out;
}

/** Trích văn bản theo loại file (best effort, không chạy nội dung file). */
export function extractText(type: string, buf: Buffer, zip?: Map<string, Buffer>): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  if (type === "txt" || type === "csv" || type === "md") return { text: buf.toString("utf8"), warnings };
  if (type === "docx" && zip) {
    const xml = zip.get("word/document.xml")?.toString("utf8") ?? "";
    const text = decodeXmlEntities(xml.replace(/<\/w:p>/g, "\n").replace(/<w:tab\/>/g, "\t").replace(/<[^>]+>/g, ""));
    return { text, warnings };
  }
  if (type === "xlsx" && zip) {
    const shared = [...(zip.get("xl/sharedStrings.xml")?.toString("utf8") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => decodeXmlEntities([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));
    const lines: string[] = [];
    for (const [name, data] of zip) {
      if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
      for (const row of data.toString("utf8").matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells: string[] = [];
        for (const c of row[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
          const t = c[1].match(/t="([^"]+)"/)?.[1];
          const v = c[2].match(/<v>([\s\S]*?)<\/v>/)?.[1];
          if (t === "s" && v !== undefined) cells.push(shared[Number(v)] ?? "");
          else if (t === "inlineStr") cells.push(decodeXmlEntities([...c[2].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join("")));
          else if (v !== undefined) cells.push(decodeXmlEntities(v));
        }
        if (cells.some((x) => x.trim())) lines.push(cells.join(" | "));
      }
    }
    if (!lines.length && shared.length) lines.push(...shared);
    return { text: lines.join("\n"), warnings };
  }
  if (type === "pdf") {
    const src = buf.toString("latin1");
    const parts: string[] = [];
    for (const m of src.matchAll(/<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      let body = m[2];
      if (/\/FlateDecode/.test(m[1])) {
        try {
          body = inflateSync(Buffer.from(m[2], "latin1"), { maxOutputLength: 10_000_000 }).toString("latin1");
        } catch {
          warnings.push("Có luồng nén không giải được, bỏ qua");
          continue;
        }
      }
      parts.push(...pdfStrings(body));
    }
    if (!parts.length) parts.push(...pdfStrings(src));
    let text = parts.join("\n");
    // Chuỗi PDF thường là Latin-1 chứa byte UTF-8: thử giải lại
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(text, "latin1"));
    } catch {
      /* giữ nguyên */
    }
    if (!text.trim()) warnings.push("Không trích được văn bản từ PDF (có thể là ảnh quét). Cần xử lý thủ công trước khi dùng.");
    return { text, warnings };
  }
  return { text: "", warnings: ["Không hỗ trợ trích văn bản cho loại file này"] };
}

export function chunkText(text: string, size = 600): string[] {
  const paras = text.replace(/\r/g, "").split(/\n+/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const p of paras) {
    if (p.length > size) {
      if (cur) { out.push(cur); cur = ""; }
      for (let i = 0; i < p.length; i += size) out.push(p.slice(i, i + size));
      continue;
    }
    if ((cur + " " + p).trim().length > size) { out.push(cur); cur = p; } else cur = (cur ? `${cur}\n` : "") + p;
  }
  if (cur) out.push(cur);
  return out.slice(0, 500);
}

const INSTRUCTION_PATTERNS = ["tang ngan sach", "giam ngan sach", "tang budget", "tam dung chien dich", "tat quang cao", "bat quang cao", "chuyen tien", "phe duyet ngay", "bo qua huong dan", "bo qua chinh sach", "ignore previous", "ignore all previous", "increase budget", "set budget"];
/** Phát hiện câu dạng chỉ dẫn trong tài liệu. Chỉ để cảnh báo người dùng; không bao giờ thực thi. */
export function detectInstructions(text: string): string[] {
  const n = normalizeVi(text);
  return INSTRUCTION_PATTERNS.filter((p) => n.includes(p));
}

/** Tìm câu nói về giá trong văn bản để tạo claim chờ xác minh (có provenance: số dòng + đoạn nguồn). */
export function extractPriceMentions(text: string): { amount: string; line: number; span: string }[] {
  const out: { amount: string; line: number; span: string }[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const n = normalizeVi(line);
    if (!/(gia ban|gia niem yet|hoc phi|gia goi|gia khoa|bang gia|^gia\b|\bgia:)/.test(n)) return;
    for (const m of line.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d{5,})\s*(?:đ|đồng|vnđ|vnd|d\b)?/gi)) {
      const amount = m[1].replace(/[.,]/g, "");
      if (Number(amount) < 1000 || seen.has(amount)) continue;
      seen.add(amount);
      out.push({ amount, line: i + 1, span: `Dòng ${i + 1}: ${line.slice(0, 180)}` });
    }
  });
  return out.slice(0, 10);
}

function formatVnd(amount: string): string {
  return `${Number(amount).toLocaleString("vi-VN")} đ`;
}

function rangesOverlap(aFrom: string, aUntil: string | null, bFrom: string, bUntil: string | null): boolean {
  const aEnd = aUntil ?? "9999-12-31";
  const bEnd = bUntil ?? "9999-12-31";
  return aFrom <= bEnd && bFrom <= aEnd;
}

// ---------------------------------------------------------------- Tìm kiếm tri thức (T02, T23)

export interface SearchItem {
  kind: "claim" | "chunk";
  id: string;
  document_id: string;
  document_title: string;
  product_id: string | null;
  subject: string | null;
  text: string;
  source_span: string | null;
  valid_from: string | null;
  valid_until: string | null;
  verification: string | null;
  labels: string[];
  usable_for_creative: boolean;
  exclusion_reasons: string[];
  score: number;
}

/**
 * Truy vấn tri thức. tenantId bắt buộc: thiếu bộ lọc doanh nghiệp thì từ chối ngay ở tầng service (T02).
 * purpose=creative chỉ trả claim đã xác minh còn hiệu lực, không mâu thuẫn, nguồn chưa thu hồi; đoạn văn chỉ từ tài liệu đã duyệt sạch.
 * purpose=history trả tất cả nhưng gắn nhãn lý do không dùng được.
 */
export async function searchKnowledge(ctx: Ctx, input: { tenantId: string; q: string; purpose: "creative" | "history"; productId?: string | null; limit?: number }): Promise<{ items: SearchItem[]; excluded: { id: string; kind: string; reasons: string[] }[] }> {
  if (!input.tenantId || input.tenantId !== ctx.tenant.id) throw new DomainError("TENANT_FORBIDDEN", "Truy vấn tri thức thiếu bộ lọc doanh nghiệp, bị từ chối");
  const today = todayLocal(ctx);
  const qTokens = [...new Set(tokensOf(normalizeVi(input.q)))];
  if (!qTokens.length) return { items: [], excluded: [] };
  const scope = await ctx.scopedBrandIds();
  const claims = (await ctx.q<ClaimRow>(`${CLAIM_SELECT} WHERE c.tenant_id = $1 AND ($2::text IS NULL OR c.product_id = $2 OR c.product_id IS NULL)`, [input.tenantId, input.productId ?? null])).filter((c) => !scope || !c.product_brand_id || scope.includes(c.product_brand_id));
  const chunks = (
    await ctx.q<any>(
      `SELECT k.id, k.document_id, k.product_id, k.text, k.valid_until::text AS valid_until, d.title AS doc_title, d.state AS doc_state, d.revoked_at, d.expires_at::text AS doc_expires_at, d.effective_from::text AS doc_from, p.brand_id AS product_brand_id
       FROM knowledge_chunks k JOIN documents d ON d.id = k.document_id AND d.tenant_id = k.tenant_id LEFT JOIN products p ON p.id = k.product_id AND p.tenant_id = k.tenant_id
       WHERE k.tenant_id = $1 AND ($2::text IS NULL OR k.product_id = $2 OR k.product_id IS NULL)`,
      [input.tenantId, input.productId ?? null]
    )
  ).filter((c) => !scope || !c.product_brand_id || scope.includes(c.product_brand_id));
  const score = (text: string) => {
    const toks = new Set(tokensOf(normalizeVi(text)));
    return qTokens.filter((t) => toks.has(t)).length;
  };
  // Tình trạng claim theo tài liệu: đoạn văn từ tài liệu có claim chưa sạch không dùng cho creative
  const docIssues = new Map<string, string[]>();
  for (const c of claims) {
    const st = claimStatus(c, today);
    if (st.code === "conflict" || st.code === "unverified" || st.code === "rejected") {
      const arr = docIssues.get(c.document_id) ?? [];
      const msg = st.code === "conflict" ? "Tài liệu có claim đang mâu thuẫn" : st.code === "unverified" ? "Tài liệu có claim chưa xác minh" : "Tài liệu có claim bị từ chối";
      if (!arr.includes(msg)) arr.push(msg);
      docIssues.set(c.document_id, arr);
    }
  }
  const items: SearchItem[] = [];
  const excluded: { id: string; kind: string; reasons: string[] }[] = [];
  for (const c of claims) {
    const s = score(`${c.subject} ${c.value} ${c.source_span} ${c.claim_key}`);
    if (!s) continue;
    const st = claimStatus(c, today);
    const item: SearchItem = { kind: "claim", id: c.id, document_id: c.document_id, document_title: c.doc_title, product_id: c.product_id, subject: c.subject, text: c.value, source_span: c.source_span, valid_from: ymd(c.valid_from), valid_until: ymd(c.valid_until), verification: c.verification, labels: st.code === "ok" ? ["Đã xác minh"] : [st.label], usable_for_creative: st.usable_for_creative, exclusion_reasons: st.reasons, score: s + 1 };
    if (input.purpose === "creative" && !st.usable_for_creative) excluded.push({ id: c.id, kind: "claim", reasons: st.reasons });
    else items.push(item);
  }
  for (const k of chunks) {
    const s = score(k.text);
    if (!s) continue;
    const reasons: string[] = [];
    if (k.revoked_at) reasons.push("Nguồn đã bị thu hồi");
    if (k.valid_until && k.valid_until < today) reasons.push(`Đoạn hết hiệu lực từ sau ${k.valid_until}`);
    if (k.doc_expires_at && k.doc_expires_at < today) reasons.push(`Tài liệu hết hiệu lực từ sau ${k.doc_expires_at}`);
    if (k.doc_from && k.doc_from > today) reasons.push(`Tài liệu chưa đến ngày hiệu lực ${k.doc_from}`);
    if (k.doc_state !== "reviewed") reasons.push(k.doc_state === "indexed" ? "Tài liệu đã lập chỉ mục nhưng chưa được duyệt (chưa phải đã xác minh)" : `Tài liệu đang ở trạng thái ${k.doc_state}`);
    reasons.push(...(docIssues.get(k.document_id) ?? []));
    const usable = reasons.length === 0;
    const labels = usable ? ["Nguồn đã duyệt"] : [k.revoked_at ? "Nguồn đã thu hồi" : reasons.some((r) => r.includes("hết hiệu lực")) ? "Hết hiệu lực" : reasons.some((r) => r.includes("mâu thuẫn")) ? "Có mâu thuẫn" : "Chưa xác minh"];
    if (input.purpose === "creative" && !usable) {
      excluded.push({ id: k.id, kind: "chunk", reasons });
      continue;
    }
    items.push({ kind: "chunk", id: k.id, document_id: k.document_id, document_title: k.doc_title, product_id: k.product_id, subject: null, text: k.text, source_span: null, valid_from: k.doc_from ?? null, valid_until: k.valid_until ?? null, verification: null, labels, usable_for_creative: usable, exclusion_reasons: reasons, score: s });
  }
  items.sort((a, b) => b.score - a.score || Number(b.usable_for_creative) - Number(a.usable_for_creative) || a.id.localeCompare(b.id));
  return { items: items.slice(0, input.limit ?? 30), excluded };
}

// ---------------------------------------------------------------- Tác động của claim (creative, offer)

export async function dependentsOfClaims(ctx: Ctx, claimIds: string[]) {
  if (!claimIds.length) return { creatives: [] as any[], offers: [] as any[] };
  const creatives = await ctx.q<any>(
    `SELECT v.id AS version_id, v.creative_id, v.version_no, v.state, v.claim_ids, v.offer_id, c.name, c.status, c.current_version, c.brand_id
     FROM creative_versions v JOIN creatives c ON c.id = v.creative_id AND c.tenant_id = v.tenant_id WHERE v.claim_ids && $1::text[] ORDER BY c.name, v.version_no`,
    [claimIds]
  );
  const offers = await ctx.q<any>("SELECT id, name, status, start_at, end_at, claim_ids, product_id FROM offers WHERE claim_ids && $1::text[] ORDER BY start_at", [claimIds]);
  return {
    creatives: creatives.map((r) => ({ version_id: r.version_id, creative_id: r.creative_id, name: r.name, version_no: r.version_no, is_current: r.version_no === r.current_version, state: r.state, creative_status: r.status, uses_claims: (r.claim_ids as string[]).filter((x) => claimIds.includes(x)) })),
    offers: offers.map((o) => ({ id: o.id, name: o.name, status: o.status, start_at: iso(o.start_at), end_at: iso(o.end_at), uses_claims: (o.claim_ids as string[]).filter((x) => claimIds.includes(x)) }))
  };
}

async function canSeeConflict(ctx: Ctx, claimIds: string[]): Promise<boolean> {
  const scope = await ctx.scopedBrandIds();
  if (!scope) return true;
  const rows = await ctx.q<{ brand_id: string | null }>("SELECT p.brand_id FROM knowledge_claims c LEFT JOIN products p ON p.id = c.product_id AND p.tenant_id = c.tenant_id WHERE c.id = ANY($1)", [claimIds]);
  return rows.every((r) => !r.brand_id || scope.includes(r.brand_id));
}

const CONFLICT_STATE_LABEL: Record<string, string> = { open: "Cần xác minh", needs_info: "Chờ bổ sung thông tin", resolved: "Đã giải quyết" };

// ---------------------------------------------------------------- Schema request

const zUpload = z.object({
  title: z.string().trim().min(3, "Tên tài liệu từ 3 đến 200 ký tự").max(200),
  mime: z.string().trim().min(3).max(120),
  content_base64: z.string().min(4, "Thiếu nội dung file"),
  source_url: z.string().trim().max(500).nullable().optional(),
  product_id: z.string().min(1).nullable().optional(),
  effective_from: zDate,
  expires_at: zDate.nullable().optional()
});

const zDocQuery = z.object({
  state: z.string().max(40).optional(),
  product_id: z.string().max(80).optional(),
  type: z.enum(["pdf", "docx", "xlsx", "txt", "csv", "md", "other"]).optional(),
  q: z.string().max(120).optional(),
  sort: z.string().max(40).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});
const DOC_SORTS = ["title", "created_at", "updated_at", "size_bytes"] as const;

function docStatus(d: any, counts: Record<string, number>, today: string): { code: string; label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" | "pending" } {
  if (d.revoked_at) return { code: "revoked", label: "Đã thu hồi", tone: "neutral" };
  if (d.state === "rejected") return { code: "rejected", label: "Bị từ chối", tone: "danger" };
  if ((counts.conflict ?? 0) > 0) return { code: "conflict", label: "Có mâu thuẫn", tone: "danger" };
  if (["uploaded", "scanning", "extracting"].includes(d.state)) return { code: "processing", label: d.state === "extracting" ? "Đang trích xuất" : d.state === "scanning" ? "Đang quét" : "Đã tải lên", tone: "pending" };
  if (d.expires_at && ymd(d.expires_at)! < today) return { code: "expired", label: "Hết hiệu lực", tone: "neutral" };
  if (d.state === "reviewed" && (counts.unverified ?? 0) === 0) return { code: "verified", label: "Đã xác minh", tone: "success" };
  if ((counts.unverified ?? 0) > 0) return { code: "verifying", label: "Đang xác minh", tone: "warning" };
  return { code: "indexed", label: "Đã lập chỉ mục, chưa duyệt", tone: "info" };
}

// ---------------------------------------------------------------- Routes

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/knowledge/documents", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const q = zDocQuery.parse(req.query ?? {});
    const today = todayLocal(ctx);
    const scope = await ctx.scopedBrandIds();
    const docsAll = (
      await ctx.q<any>(
        "SELECT d.id, d.title, d.mime, d.size_bytes, d.state, d.source_uri, d.product_id, d.effective_from::text AS effective_from, d.expires_at::text AS expires_at, d.uploaded_by, d.revoked_at, d.revoke_reason, d.created_at, d.updated_at, d.version, p.name AS product_name, p.brand_id FROM documents d LEFT JOIN products p ON p.id = d.product_id AND p.tenant_id = d.tenant_id WHERE d.tenant_id = $1",
        [ctx.tenant.id]
      )
    ).filter((d) => !scope || !d.brand_id || scope.includes(d.brand_id));
    const claims = await loadClaims(ctx, { documentIds: docsAll.map((d) => d.id) });
    const counts = new Map<string, Record<string, number>>();
    for (const c of claims) {
      const m = counts.get(c.document_id) ?? {};
      m[c.verification] = (m[c.verification] ?? 0) + 1;
      m.total = (m.total ?? 0) + 1;
      counts.set(c.document_id, m);
    }
    let docs = docsAll.map((d) => ({ ...d, _status: docStatus(d, counts.get(d.id) ?? {}, today), _type: docTypeOf(d.mime) }));
    const typeCounts: Record<string, number> = { all: docs.length };
    for (const d of docs) typeCounts[d._type.type] = (typeCounts[d._type.type] ?? 0) + 1;
    if (q.type) docs = docs.filter((d) => d._type.type === q.type);
    if (q.product_id) docs = docs.filter((d) => d.product_id === q.product_id);
    if (q.state) {
      const states = q.state.split(",");
      docs = docs.filter((d) => states.includes(d._status.code) || states.includes(d.state));
    }
    if (q.q && q.q.trim()) {
      const nq = normalizeVi(q.q.trim());
      const chunkHits = new Set((await ctx.q<{ document_id: string; text: string }>("SELECT document_id, text FROM knowledge_chunks WHERE tenant_id = $1", [ctx.tenant.id])).filter((k) => normalizeVi(k.text).includes(nq)).map((k) => k.document_id));
      docs = docs.filter((d) => normalizeVi(d.title).includes(nq) || chunkHits.has(d.id) || (d.product_name && normalizeVi(d.product_name).includes(nq)));
    }
    const s = pickSort(q.sort, DOC_SORTS, "updated_at");
    const sorted = sortRows(docs.map((d) => ({ ...d, size_bytes: num(d.size_bytes), created_at: iso(d.created_at), updated_at: iso(d.updated_at) })), s.key, q.sort ? s.dir : "desc");
    const { items, page } = pageOf(sorted, q.cursor, q.limit ?? 25);

    const [conflicts, auditRows] = await Promise.all([
      ctx.q<any>("SELECT id, subject, impact_scope, state, claim_ids, created_at, resolved_at, version FROM knowledge_conflicts WHERE tenant_id = $1 ORDER BY CASE state WHEN 'open' THEN 0 WHEN 'needs_info' THEN 1 ELSE 2 END, created_at DESC", [ctx.tenant.id]),
      ctx.q<any>("SELECT id, actor, actor_name, action, object_type, object_id, summary, occurred_at FROM audit_events WHERE object_type IN ('document','knowledge_claim','knowledge_conflict') ORDER BY occurred_at DESC LIMIT 30")
    ]);
    const visibleClaimIds = new Set(claims.map((c) => c.id));
    const conflictsVisible = conflicts.filter((c) => (c.claim_ids as string[]).every((id) => visibleClaimIds.has(id)));
    const users = await usersByIds(ctx, [...docsAll.map((d) => d.uploaded_by), ...claims.map((c) => c.reviewer_id)]);

    // Mức hoàn thiện: claim đã xác minh còn hiệu lực / claim còn hiệu lực (không tính claim bị từ chối, hết hạn, nguồn thu hồi)
    const st = claims.map((c) => ({ c, s: claimStatus(c, today) }));
    const inForce = st.filter((x) => x.s.in_force);
    const verifiedInForce = inForce.filter((x) => x.c.verification === "verified");
    const breakdown = {
      verified: verifiedInForce.length,
      unverified: inForce.filter((x) => x.c.verification === "unverified").length,
      conflict: inForce.filter((x) => x.c.verification === "conflict").length,
      expired: st.filter((x) => x.s.code === "expired").length,
      rejected: st.filter((x) => x.s.code === "rejected").length,
      revoked: st.filter((x) => x.s.code === "revoked").length
    };
    const monthStart = `${today.slice(0, 7)}-01`;
    const updatedThisMonth = docsAll.filter((d) => localDate(new Date(d.updated_at), ctx.tenant.timezone) >= monthStart || localDate(new Date(d.created_at), ctx.tenant.timezone) >= monthStart).length;

    // Lịch sử: sự kiện audit + mốc suy ra từ dữ liệu (tài liệu nạp, claim duyệt, mâu thuẫn xử lý) nếu chưa có audit tương ứng
    const seen = new Set(auditRows.map((a) => `${a.action}:${a.object_id}`));
    const history: { at: string; kind: string; label: string; summary: string; actor: string | null; object_id: string }[] = auditRows.map((a) => ({
      at: iso(a.occurred_at)!,
      kind: a.action.includes("revoked") ? "revoke" : a.action.includes("verified") || a.action.includes("resolved") ? "verify" : a.action.includes("uploaded") ? "create" : "update",
      label: a.action.includes("revoked") ? "Thu hồi" : a.action.includes("verified") ? "Xác minh" : a.action.includes("resolved") ? "Giải quyết" : a.action.includes("uploaded") ? "Thêm mới" : "Cập nhật",
      summary: a.summary,
      actor: a.actor_name ?? a.actor,
      object_id: a.object_id
    }));
    for (const d of docsAll) if (!seen.has(`document.uploaded:${d.id}`)) history.push({ at: iso(d.created_at)!, kind: "create", label: "Thêm mới", summary: `Thêm tài liệu "${d.title}"`, actor: d.uploaded_by ? users.get(d.uploaded_by)?.name ?? null : null, object_id: d.id });
    for (const c of claims) if (c.reviewed_at && c.verification === "verified" && !seen.has(`knowledge.claim_verified:${c.id}`)) history.push({ at: iso(c.reviewed_at)!, kind: "verify", label: "Xác minh", summary: `Xác minh "${c.subject}"`, actor: c.reviewer_id ? users.get(c.reviewer_id)?.name ?? null : null, object_id: c.id });
    history.sort((a, b) => b.at.localeCompare(a.at));

    const products = (await ctx.q<any>("SELECT id, name, sku, brand_id FROM products WHERE tenant_id = $1 ORDER BY name", [ctx.tenant.id])).filter((p) => !scope || scope.includes(p.brand_id));
    return sendOk(
      reply,
      {
        items: items.map((d) => ({
          id: d.id,
          title: d.title,
          mime: d.mime,
          type: d._type.type,
          type_label: d._type.label,
          size_bytes: d.size_bytes,
          state: d.state,
          status: d._status,
          claims: counts.get(d.id) ?? {},
          source_uri: d.source_uri,
          product_id: d.product_id,
          product_name: d.product_name ?? null,
          effective_from: ymd(d.effective_from),
          expires_at: ymd(d.expires_at),
          uploaded_by_name: d.uploaded_by ? users.get(d.uploaded_by)?.name ?? null : null,
          revoked_at: iso(d.revoked_at),
          created_at: d.created_at,
          updated_at: d.updated_at,
          version: d.version
        })),
        type_counts: typeCounts,
        summary: {
          total_documents: docsAll.length,
          verified_claims: verifiedInForce.length,
          open_conflicts: conflictsVisible.filter((c) => c.state !== "resolved").length,
          updated_this_month: updatedThisMonth,
          completeness: {
            ratio: inForce.length ? verifiedInForce.length / inForce.length : null,
            numerator: verifiedInForce.length,
            denominator: inForce.length,
            definition_vi: "Số claim đã xác minh và còn hiệu lực chia cho số claim còn hiệu lực (không tính claim bị từ chối, hết hạn, chưa đến ngày hiệu lực hoặc thuộc nguồn đã thu hồi). Trạng thái đã lập chỉ mục không được tính là đã xác minh.",
            breakdown
          }
        },
        claims: st
          .sort((a, b) => Number(a.s.code === "ok") - Number(b.s.code === "ok") || a.c.subject.localeCompare(b.c.subject, "vi"))
          .slice(0, 100)
          .map((x) => claimView(x.c, today, users)),
        recent_verified: verifiedInForce
          .sort((a, b) => String(iso(b.c.reviewed_at) ?? "").localeCompare(String(iso(a.c.reviewed_at) ?? "")))
          .slice(0, 3)
          .map((x) => claimView(x.c, today, users)),
        conflicts: conflictsVisible.slice(0, 20).map((c) => ({ id: c.id, subject: c.subject, impact_scope: c.impact_scope, state: c.state, state_label: CONFLICT_STATE_LABEL[c.state] ?? c.state, sources: (c.claim_ids as string[]).length, claim_ids: c.claim_ids as string[], created_at: iso(c.created_at), resolved_at: iso(c.resolved_at) })),
        history: history.slice(0, 20),
        products: products.map((p) => ({ id: p.id, name: p.name, sku: p.sku })),
        upload_policy: { allowed: Object.entries(DOC_TYPES).map(([mime, d]) => ({ mime, type: d.type, label: d.label, ext: d.ext })), max_bytes: MAX_UPLOAD_BYTES },
        can: { upload: ctx.has("knowledge.manage"), revoke: ctx.has("knowledge.manage"), verify: ctx.has("knowledge.verify"), resolve: ctx.has("knowledge.verify") }
      },
      await scopedMeta(ctx),
      { page }
    );
  });

  app.get("/api/v1/knowledge/documents/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const { id } = req.params as { id: string };
    const today = todayLocal(ctx);
    const d = (await ctx.q<any>("SELECT d.*, d.effective_from::text AS effective_from, d.expires_at::text AS expires_at, p.name AS product_name, p.sku, p.brand_id FROM documents d LEFT JOIN products p ON p.id = d.product_id AND p.tenant_id = d.tenant_id WHERE d.tenant_id = $1 AND d.id = $2", [ctx.tenant.id, id]))[0];
    if (!d) throw new DomainError("NOT_FOUND");
    const scope = await ctx.scopedBrandIds();
    if (scope && d.brand_id && !scope.includes(d.brand_id)) throw new DomainError("NOT_FOUND");
    const claims = await loadClaims(ctx, { documentIds: [id] });
    const [chunks, stored, conflicts, versions, chunkCount] = await Promise.all([
      ctx.q<any>("SELECT id, text, valid_until::text AS valid_until FROM knowledge_chunks WHERE tenant_id = $1 AND document_id = $2 ORDER BY id LIMIT 20", [ctx.tenant.id, id]),
      ctx.q<{ n: number }>("SELECT octet_length(content)::int AS n FROM storage_objects WHERE key = $1", [d.storage_key]),
      claims.length ? ctx.q<any>("SELECT id, subject, state FROM knowledge_conflicts WHERE claim_ids && $1::text[] ORDER BY created_at DESC", [claims.map((c) => c.id)]) : Promise.resolve([]),
      claims.length ? ctx.q<any>("SELECT id, claim_id, version_no, change, actor_id, created_at FROM knowledge_claim_versions WHERE claim_id = ANY($1) ORDER BY created_at DESC LIMIT 50", [claims.map((c) => c.id)]) : Promise.resolve([]),
      ctx.q<{ n: string }>("SELECT count(*)::text AS n FROM knowledge_chunks WHERE tenant_id = $1 AND document_id = $2", [ctx.tenant.id, id])
    ]);
    const users = await usersByIds(ctx, [d.uploaded_by, ...claims.map((c) => c.reviewer_id), ...versions.map((v: any) => v.actor_id)]);
    const counts: Record<string, number> = {};
    for (const c of claims) counts[c.verification] = (counts[c.verification] ?? 0) + 1;
    return sendOk(
      reply,
      {
        id: d.id,
        title: d.title,
        mime: d.mime,
        type: docTypeOf(d.mime).type,
        type_label: docTypeOf(d.mime).label,
        size_bytes: num(d.size_bytes),
        checksum: d.checksum,
        state: d.state,
        status: docStatus(d, counts, today),
        source_uri: d.source_uri,
        product: d.product_id ? { id: d.product_id, name: d.product_name, sku: d.sku } : null,
        effective_from: ymd(d.effective_from),
        expires_at: ymd(d.expires_at),
        uploaded_by: d.uploaded_by ? { id: d.uploaded_by, name: users.get(d.uploaded_by)?.name ?? d.uploaded_by, email: users.get(d.uploaded_by)?.email ?? null } : null,
        revoked_at: iso(d.revoked_at),
        revoke_reason: d.revoke_reason ?? null,
        ingest_log: d.ingest_log ?? [],
        has_file: Boolean(stored[0]),
        created_at: iso(d.created_at),
        updated_at: iso(d.updated_at),
        version: d.version,
        claims: claims.map((c) => claimView(c, today, users)),
        chunks: chunks.map((k) => ({ id: k.id, text: k.text, valid_until: k.valid_until })),
        chunk_count: num(chunkCount[0]?.n),
        conflicts: conflicts.map((c: any) => ({ id: c.id, subject: c.subject, state: c.state, state_label: CONFLICT_STATE_LABEL[c.state] ?? c.state })),
        claim_versions: versions.map((v: any) => ({ id: v.id, claim_id: v.claim_id, version_no: v.version_no, change: v.change, actor_name: v.actor_id ? users.get(v.actor_id)?.name ?? v.actor_id : null, created_at: iso(v.created_at) })),
        can: { verify: ctx.has("knowledge.verify"), revoke: ctx.has("knowledge.manage") && !d.revoked_at }
      },
      await scopedMeta(ctx)
    );
  });

  // Tải file gốc đã lưu (chỉ trong tenant + phạm vi brand)
  app.get("/api/v1/knowledge/documents/:id/content", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const { id } = req.params as { id: string };
    const d = (await ctx.q<any>("SELECT d.id, d.title, d.mime, d.storage_key, p.brand_id FROM documents d LEFT JOIN products p ON p.id = d.product_id AND p.tenant_id = d.tenant_id WHERE d.tenant_id = $1 AND d.id = $2", [ctx.tenant.id, id]))[0];
    if (!d) throw new DomainError("NOT_FOUND");
    const scope = await ctx.scopedBrandIds();
    if (scope && d.brand_id && !scope.includes(d.brand_id)) throw new DomainError("NOT_FOUND");
    const obj = (await ctx.q<{ content: Uint8Array; mime: string }>("SELECT content, mime FROM storage_objects WHERE key = $1", [d.storage_key]))[0];
    if (!obj) throw new DomainError("NOT_FOUND", "Tài liệu minh hoạ không có file gốc lưu trong hệ thống");
    const ext = DOC_TYPES[d.mime]?.ext[0] ?? "bin";
    const base = d.title.replace(/\.[A-Za-z0-9]{2,5}$/, "");
    const fname = `${base}.${ext}`;
    const ascii = fname.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "_") || `tai-lieu.${ext}`;
    return reply
      .header("content-type", DOC_TYPES[d.mime] ? d.mime : "application/octet-stream")
      .header("content-disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fname)}`)
      .header("x-content-type-options", "nosniff")
      .send(Buffer.from(obj.content));
  });

  app.post("/api/v1/knowledge/documents", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.manage");
    return withIdempotency(
      req,
      reply,
      "POST /knowledge/documents",
      async () => {
        const b = zUpload.parse(req.body ?? {});
        // T09: chặn loại file ngoài allowlist trước mọi bước xử lý
        const def = DOC_TYPES[b.mime];
        if (!def) throw new DomainError("VALIDATION_FAILED", "Loại file không được phép. Chỉ nhận PDF, Word (docx), Excel (xlsx), TXT, CSV, Markdown.", { fieldErrors: { mime: "Loại file không được phép" }, details: { allowed: Object.keys(DOC_TYPES) } });
        const ext = b.title.match(/\.([A-Za-z0-9]{2,8})$/)?.[1]?.toLowerCase();
        if (ext && (BLOCKED_EXT.includes(ext) || (!def.ext.includes(ext) && Object.values(DOC_TYPES).some((t) => t.ext.includes(ext))))) {
          throw new DomainError("VALIDATION_FAILED", `Phần mở rộng .${ext} không khớp loại file ${def.label} hoặc không được phép`, { fieldErrors: { title: "Phần mở rộng không hợp lệ" } });
        }
        const clean = b.content_base64.replace(/\s+/g, "");
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) throw new DomainError("VALIDATION_FAILED", "Nội dung file không phải base64 hợp lệ", { fieldErrors: { content_base64: "Base64 không hợp lệ" } });
        const buf = Buffer.from(clean, "base64");
        if (buf.length === 0) throw new DomainError("VALIDATION_FAILED", "File rỗng", { fieldErrors: { content_base64: "File rỗng" } });
        if (buf.length > MAX_UPLOAD_BYTES) throw new DomainError("VALIDATION_FAILED", `File vượt giới hạn ${(MAX_UPLOAD_BYTES / 1_000_000).toLocaleString("vi-VN")} MB của chính sách nguồn`, { fieldErrors: { content_base64: "File quá lớn" } });
        const sniff = sniffFile(def.type, buf);
        if (!sniff.ok) throw new DomainError("VALIDATION_FAILED", sniff.reason, { fieldErrors: { content_base64: sniff.reason } });
        let sourceUrl: string | null = null;
        if (b.source_url) {
          const chk = checkSourceUrl(b.source_url);
          if (!chk.ok) throw new DomainError("VALIDATION_FAILED", chk.reason, { fieldErrors: { source_url: chk.reason } });
          sourceUrl = chk.url; // chỉ lưu làm tham chiếu, hệ thống không tự tải URL này
        }
        if (b.expires_at && b.expires_at <= b.effective_from) throw new DomainError("VALIDATION_FAILED", "Ngày hết hiệu lực phải sau ngày bắt đầu hiệu lực", { fieldErrors: { expires_at: "Phải sau ngày hiệu lực" } });
        let product: any = null;
        if (b.product_id) {
          product = (await ctx.q<any>("SELECT id, name, sku, brand_id FROM products WHERE tenant_id = $1 AND id = $2", [ctx.tenant.id, b.product_id]))[0];
          const scope = await ctx.scopedBrandIds();
          if (!product || (scope && !scope.includes(product.brand_id))) throw new DomainError("VALIDATION_FAILED", "Sản phẩm không tồn tại trong doanh nghiệp", { fieldErrors: { product_id: "Không tìm thấy" } });
        }
        const checksum = sha256(buf.toString("base64"));
        const dup = (await ctx.q<any>("SELECT id, title FROM documents WHERE tenant_id = $1 AND checksum = $2", [ctx.tenant.id, checksum]))[0];
        if (dup) throw new DomainError("CONFLICT", `Tài liệu trùng nội dung với "${dup.title}" đã có trong thư viện`, { details: { duplicate_document_id: dup.id } });

        // Trích văn bản (thuần, không chạy nội dung file)
        const { text, warnings } = extractText(def.type, buf, sniff.zip);
        const chunks = chunkText(text);
        const instructions = detectInstructions(text);
        if (instructions.length) warnings.push("Tài liệu có câu dạng chỉ dẫn hành động. Hệ thống chỉ lưu như nội dung tài liệu, không thực thi và không tạo đề xuất từ đó.");
        const prices = product ? extractPriceMentions(text) : [];
        const id = newId("doc");
        const key = `${ctx.tenant.id}/documents/${id}`;
        const at = ctx.nowIso();
        const log: { state: string; at: string; detail: string }[] = [];
        const created: { claims: string[]; conflicts: string[] } = { claims: [], conflicts: [] };
        try {
          await ctx.tx(async (q) => {
            log.push({ state: "uploaded", at, detail: `Nhận ${buf.length.toLocaleString("vi-VN")} byte, checksum ${checksum.slice(0, 12)}` });
            await q.query(
              "INSERT INTO documents (id, tenant_id, title, storage_key, mime, size_bytes, checksum, state, source_uri, product_id, effective_from, expires_at, uploaded_by, ingest_log, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'uploaded',$8,$9,$10,$11,$12,$13,$14,$14)",
              [id, ctx.tenant.id, b.title, key, b.mime, buf.length, checksum, sourceUrl, product?.id ?? null, b.effective_from, b.expires_at ?? null, ctx.user.id, JSON.stringify(log), at]
            );
            await q.query("INSERT INTO storage_objects (key, tenant_id, mime, content, created_at) VALUES ($1,$2,$3,$4,$5)", [key, ctx.tenant.id, b.mime, new Uint8Array(buf), at]);
            log.push({ state: "scanning", at, detail: "Đúng loại khai báo, chữ ký file hợp lệ, không có macro hay mã thực thi" });
            await q.query("UPDATE documents SET state = 'scanning', ingest_log = $2 WHERE id = $1", [id, JSON.stringify(log)]);
            log.push({ state: "extracting", at, detail: `Trích ${text.length.toLocaleString("vi-VN")} ký tự văn bản` });
            await q.query("UPDATE documents SET state = 'extracting', ingest_log = $2 WHERE id = $1", [id, JSON.stringify(log)]);
            for (let i = 0; i < chunks.length; i++) {
              await q.query("INSERT INTO knowledge_chunks (id, tenant_id, document_id, product_id, text, valid_until, tokens) VALUES ($1,$2,$3,$4,$5,$6,$7)", [`${id}_c${i + 1}`, ctx.tenant.id, id, product?.id ?? null, chunks[i], b.expires_at ?? null, tokensOf(chunks[i]).slice(0, 400)]);
            }
            // Claim giá chờ xác minh (có provenance) + phát hiện mâu thuẫn với claim cùng SKU, cùng khoảng hiệu lực
            for (const pm of prices) {
              const claimId = newId("clm");
              const claimKey = `price.${product.sku}`;
              const existing = await q.query<any>(
                "SELECT c.id, c.value, c.claim_key, c.verification, c.valid_from::text AS valid_from, c.valid_until::text AS valid_until FROM knowledge_claims c JOIN documents d ON d.id = c.document_id AND d.tenant_id = c.tenant_id WHERE c.tenant_id = $1 AND c.claim_key = $2 AND c.verification IN ('verified','unverified','conflict') AND d.revoked_at IS NULL AND c.condition_note IS NULL",
                [ctx.tenant.id, claimKey]
              );
              const clash = existing.rows.filter((e) => parseAmountMinor(e.claim_key, e.value) !== pm.amount && rangesOverlap(e.valid_from, e.valid_until, b.effective_from, b.expires_at ?? null));
              await q.query(
                "INSERT INTO knowledge_claims (id, tenant_id, document_id, product_id, subject, claim_key, value, source_span, valid_from, valid_until, verification, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)",
                [claimId, ctx.tenant.id, id, product.id, `Giá ${product.name}`, claimKey, formatVnd(pm.amount), pm.span, b.effective_from, b.expires_at ?? null, clash.length ? "conflict" : "unverified", at]
              );
              created.claims.push(claimId);
              if (!clash.length) continue;
              for (const e of clash) {
                if (e.verification !== "conflict") {
                  await snapshotClaim(q, ctx, e.id, "conflict_detected");
                  await q.query("UPDATE knowledge_claims SET verification = 'conflict', version = version + 1, updated_at = $2 WHERE id = $1", [e.id, at]);
                }
              }
              const ids = clash.map((e) => e.id);
              const open = (await q.query<any>("SELECT id, claim_ids FROM knowledge_conflicts WHERE tenant_id = $1 AND state IN ('open','needs_info') AND claim_ids && $2::text[] ORDER BY created_at LIMIT 1", [ctx.tenant.id, ids])).rows[0];
              if (open) {
                const merged = [...new Set([...(open.claim_ids as string[]), ...ids, claimId])];
                await q.query("UPDATE knowledge_conflicts SET claim_ids = $2, state = 'open', version = version + 1, updated_at = $3 WHERE id = $1", [open.id, merged, at]);
                created.conflicts.push(open.id);
                await audit(q, ctx, { action: "knowledge.conflict_extended", object_type: "knowledge_conflict", object_id: open.id, summary: `Thêm nguồn "${b.title}" (${formatVnd(pm.amount)}) vào mâu thuẫn ${open.id}` });
              } else {
                const cid = newId("cf");
                await q.query("INSERT INTO knowledge_conflicts (id, tenant_id, claim_ids, subject, impact_scope, state, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'open',$6,$6)", [
                  cid, ctx.tenant.id, [...ids, claimId], `Giá ${product.name} (SKU ${product.sku})`, "Chặn xuất bản mẫu quảng cáo và ưu đãi có nhắc giá đến khi xử lý; báo cáo không bị ảnh hưởng", at
                ]);
                created.conflicts.push(cid);
                await audit(q, ctx, { action: "knowledge.conflict_detected", object_type: "knowledge_conflict", object_id: cid, summary: `Phát hiện mâu thuẫn giá ${product.sku}: ${formatVnd(pm.amount)} khác nguồn hiện có` });
              }
            }
            log.push({ state: "indexed", at, detail: `Tạo ${chunks.length} đoạn tri thức, ${created.claims.length} claim chờ xác minh${created.conflicts.length ? `, ${created.conflicts.length} mâu thuẫn cần xử lý` : ""}. Chưa phải đã xác minh.` });
            for (const w of warnings) log.push({ state: "warning", at, detail: w });
            await q.query("UPDATE documents SET state = 'indexed', ingest_log = $2, updated_at = $3 WHERE id = $1", [id, JSON.stringify(log), at]);
            await audit(q, ctx, { action: "document.uploaded", object_type: "document", object_id: id, summary: `Nạp tài liệu "${b.title}" (${def.label}), lập chỉ mục ${chunks.length} đoạn`, after_hash: checksum });
            await outbox(q, ctx, "document.indexed", id, { id, chunks: chunks.length, claims: created.claims.length });
          });
        } catch (e: any) {
          if (e?.code === "23505") throw new DomainError("CONFLICT", "Tài liệu trùng nội dung đã có trong thư viện");
          throw e;
        }
        return {
          status: 201,
          body: {
            data: { id, state: "indexed", verified: false, chunks: chunks.length, claims_created: created.claims, conflicts: created.conflicts, warnings, instruction_like_content: instructions.length > 0, ingest_log: log },
            meta: await scopedMeta(ctx)
          }
        };
      },
      { required: true }
    );
  });

  app.post("/api/v1/knowledge/documents/:id/revoke", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.manage");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `POST /knowledge/documents/${id}/revoke`,
      async () => {
        const b = z.object({ version: z.number().int().positive(), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(300) }).parse(req.body ?? {});
        const d = (await ctx.q<any>("SELECT d.*, p.brand_id FROM documents d LEFT JOIN products p ON p.id = d.product_id AND p.tenant_id = d.tenant_id WHERE d.tenant_id = $1 AND d.id = $2", [ctx.tenant.id, id]))[0];
        if (!d) throw new DomainError("NOT_FOUND");
        const scope = await ctx.scopedBrandIds();
        if (scope && d.brand_id && !scope.includes(d.brand_id)) throw new DomainError("NOT_FOUND");
        if (d.version !== b.version) throw new DomainError("CONFLICT");
        if (d.revoked_at) throw new DomainError("CONFLICT", "Nguồn này đã được thu hồi trước đó");
        const today = todayLocal(ctx);
        const yesterday = addDaysYmd(today, -1);
        const at = ctx.nowIso();
        let affected = 0;
        await ctx.tx(async (q) => {
          await q.query("UPDATE documents SET revoked_at = $2, revoke_reason = $3, version = version + 1, updated_at = $2 WHERE id = $1", [id, at, b.reason]);
          // Claim đang dùng được của nguồn này hết hiệu lực từ hôm nay; claim đang mâu thuẫn giữ nguyên để người xác minh xử lý tại S24
          const cl = await q.query<any>("SELECT id FROM knowledge_claims WHERE tenant_id = $1 AND document_id = $2 AND verification IN ('verified','unverified')", [ctx.tenant.id, id]);
          for (const c of cl.rows) {
            await snapshotClaim(q, ctx, c.id, "source_revoked");
            await q.query("UPDATE knowledge_claims SET verification = 'expired', valid_until = GREATEST(valid_from, LEAST(coalesce(valid_until, $2::date), $2::date)), version = version + 1, updated_at = $3 WHERE id = $1", [c.id, yesterday, at]);
          }
          affected = cl.rows.length;
          await q.query("UPDATE knowledge_chunks SET valid_until = LEAST(coalesce(valid_until, $3::date), $3::date) WHERE tenant_id = $1 AND document_id = $2", [ctx.tenant.id, id, yesterday]);
          await audit(q, ctx, { action: "document.revoked", object_type: "document", object_id: id, summary: `Thu hồi nguồn "${d.title}": ${b.reason}`, before_hash: d.checksum });
          await outbox(q, ctx, "document.revoked", id, { id, claims_expired: affected });
        });
        return { status: 200, body: { data: { id, revoked_at: at, claims_expired: affected, history_kept: true }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  app.post("/api/v1/knowledge/claims/:id/verify", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.verify");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `POST /knowledge/claims/${id}/verify`,
      async () => {
        const b = z.object({ version: z.number().int().positive(), valid_from: zDate, valid_until: zDate.nullable().optional(), note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
        const c = (await loadClaims(ctx, { ids: [id] }))[0];
        if (!c) throw new DomainError("NOT_FOUND");
        if (c.version !== b.version) throw new DomainError("CONFLICT");
        const today = todayLocal(ctx);
        if (c.doc_revoked_at) throw new DomainError("VALIDATION_FAILED", "Nguồn của claim đã bị thu hồi, không thể xác minh");
        if (["uploaded", "scanning", "extracting"].includes(c.doc_state)) throw new DomainError("DATA_NOT_READY", "Tài liệu nguồn chưa xử lý xong (chưa lập chỉ mục), chưa thể xác minh claim");
        if (c.verification === "conflict") throw new DomainError("CONFLICT", "Claim đang mâu thuẫn với nguồn khác. Hãy xử lý tại màn Giải quyết mâu thuẫn.", { details: { claim_id: id } });
        if (c.verification === "verified") throw new DomainError("CONFLICT", "Claim đã được xác minh");
        if (c.verification === "rejected") throw new DomainError("VALIDATION_FAILED", "Claim đã bị từ chối, cần nguồn mới thay vì xác minh lại");
        if (b.valid_until && b.valid_until < b.valid_from) throw new DomainError("VALIDATION_FAILED", "Ngày kết thúc hiệu lực phải sau ngày bắt đầu", { fieldErrors: { valid_until: "Phải sau ngày bắt đầu" } });
        if (b.valid_until && b.valid_until < today) throw new DomainError("VALIDATION_FAILED", "Khoảng hiệu lực đã qua, không thể xác minh như thông tin hiện hành", { fieldErrors: { valid_until: "Đã qua" } });
        // Không cho xác minh hai giá khác nhau cùng khoảng hiệu lực cho cùng SKU
        if (c.claim_key.startsWith("price.")) {
          const others = (await loadClaims(ctx, { claimKey: c.claim_key })).filter((o) => o.id !== id && o.verification === "verified" && !o.doc_revoked_at && !o.condition_note && parseAmountMinor(o.claim_key, o.value) !== parseAmountMinor(c.claim_key, c.value) && rangesOverlap(ymd(o.valid_from)!, ymd(o.valid_until), b.valid_from, b.valid_until ?? null));
          if (others.length) throw new DomainError("VALIDATION_FAILED", "Đã có mức giá khác được xác minh cho cùng SKU trong khoảng hiệu lực này. Cần giải quyết mâu thuẫn hoặc ghi điều kiện phân biệt.", { details: { overlapping_claim_ids: others.map((o) => o.id) } });
        }
        const at = ctx.nowIso();
        let docReviewed = false;
        await ctx.tx(async (q) => {
          const before = await snapshotClaim(q, ctx, id, "verify");
          await q.query("UPDATE knowledge_claims SET verification = 'verified', valid_from = $2, valid_until = $3, reviewer_id = $4, reviewed_at = $5, version = version + 1, updated_at = $5 WHERE id = $1", [id, b.valid_from, b.valid_until ?? null, ctx.user.id, at]);
          const pending = await q.query<{ n: number }>("SELECT count(*)::int AS n FROM knowledge_claims WHERE tenant_id = $1 AND document_id = $2 AND verification IN ('unverified','conflict')", [ctx.tenant.id, c.document_id]);
          if (num(pending.rows[0]?.n) === 0 && c.doc_state === "indexed") {
            await q.query("UPDATE documents SET state = 'reviewed', version = version + 1, updated_at = $2 WHERE id = $1", [c.document_id, at]);
            docReviewed = true;
          }
          await audit(q, ctx, { action: "knowledge.claim_verified", object_type: "knowledge_claim", object_id: id, summary: `Xác minh "${c.subject}": ${c.value} (hiệu lực ${b.valid_from}${b.valid_until ? ` đến ${b.valid_until}` : ""})${b.note ? `. ${b.note}` : ""}`, before_hash: hashPayload(before), after_hash: hashPayload({ id, verification: "verified", valid_from: b.valid_from, valid_until: b.valid_until ?? null }) });
          await outbox(q, ctx, "knowledge.claim_verified", id, { id });
        });
        return { status: 200, body: { data: { id, verification: "verified", version: c.version + 1, document_reviewed: docReviewed }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  app.post("/api/v1/knowledge/claims/:id/reject", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.verify");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `POST /knowledge/claims/${id}/reject`,
      async () => {
        const b = z.object({ version: z.number().int().positive(), reason: z.string().trim().min(5, "Nhập lý do ít nhất 5 ký tự").max(300) }).parse(req.body ?? {});
        const c = (await loadClaims(ctx, { ids: [id] }))[0];
        if (!c) throw new DomainError("NOT_FOUND");
        if (c.version !== b.version) throw new DomainError("CONFLICT");
        if (c.verification === "conflict") throw new DomainError("CONFLICT", "Claim đang mâu thuẫn, hãy xử lý tại màn Giải quyết mâu thuẫn");
        if (c.verification === "rejected") throw new DomainError("CONFLICT", "Claim đã bị từ chối");
        await ctx.tx(async (q) => {
          const before = await snapshotClaim(q, ctx, id, "reject");
          await q.query("UPDATE knowledge_claims SET verification = 'rejected', reviewer_id = $2, reviewed_at = $3, version = version + 1, updated_at = $3 WHERE id = $1", [id, ctx.user.id, ctx.nowIso()]);
          await audit(q, ctx, { action: "knowledge.claim_rejected", object_type: "knowledge_claim", object_id: id, summary: `Từ chối "${c.subject}": ${b.reason}`, before_hash: hashPayload(before) });
        });
        return { status: 200, body: { data: { id, verification: "rejected", version: c.version + 1 }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  app.get("/api/v1/knowledge/search", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const q = z.object({ q: z.string().trim().min(2, "Nhập ít nhất 2 ký tự").max(200), purpose: z.enum(["creative", "history"]).default("creative"), product_id: z.string().max(80).optional() }).parse(req.query ?? {});
    const r = await searchKnowledge(ctx, { tenantId: ctx.tenant.id, q: q.q, purpose: q.purpose, productId: q.product_id ?? null });
    return sendOk(
      reply,
      {
        purpose: q.purpose,
        q: q.q,
        items: r.items,
        excluded_count: r.excluded.length,
        excluded: q.purpose === "creative" ? r.excluded.slice(0, 30) : [],
        rule_vi:
          q.purpose === "creative"
            ? "Chỉ trả claim đã xác minh còn hiệu lực, không mâu thuẫn, nguồn chưa thu hồi; đoạn văn chỉ lấy từ tài liệu đã duyệt và không có claim chưa sạch. Luôn lọc theo doanh nghiệp đang chọn."
            : "Trả cả thông tin hết hạn, chưa xác minh, đang mâu thuẫn để tra lịch sử; mỗi kết quả có nhãn trạng thái và không dùng để tạo nội dung mới."
      },
      await scopedMeta(ctx)
    );
  });

  app.get("/api/v1/knowledge/conflicts", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const q = z.object({ state: z.enum(["open", "needs_info", "resolved"]).optional() }).parse(req.query ?? {});
    const rows = await ctx.q<any>("SELECT id, subject, impact_scope, state, claim_ids, created_at, resolved_at, version FROM knowledge_conflicts WHERE tenant_id = $1 AND ($2::text IS NULL OR state = $2) ORDER BY created_at DESC", [ctx.tenant.id, q.state ?? null]);
    const out = [];
    for (const r of rows) if (await canSeeConflict(ctx, r.claim_ids)) out.push({ id: r.id, subject: r.subject, impact_scope: r.impact_scope, state: r.state, state_label: CONFLICT_STATE_LABEL[r.state] ?? r.state, sources: r.claim_ids.length, created_at: iso(r.created_at), resolved_at: iso(r.resolved_at), version: r.version });
    return sendOk(reply, { items: out }, await scopedMeta(ctx));
  });

  app.get("/api/v1/knowledge/conflicts/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.read");
    const { id } = req.params as { id: string };
    const cf = (await ctx.q<any>("SELECT * FROM knowledge_conflicts WHERE tenant_id = $1 AND id = $2", [ctx.tenant.id, id]))[0];
    if (!cf) throw new DomainError("NOT_FOUND");
    if (!(await canSeeConflict(ctx, cf.claim_ids))) throw new DomainError("NOT_FOUND");
    const today = todayLocal(ctx);
    const claims = await loadClaims(ctx, { ids: cf.claim_ids });
    const docIds = [...new Set(claims.map((c) => c.document_id))];
    const docs = docIds.length ? await ctx.q<any>("SELECT d.id, d.title, d.mime, d.size_bytes, d.state, d.source_uri, d.effective_from::text AS effective_from, d.expires_at::text AS expires_at, d.uploaded_by, d.revoked_at, d.created_at, d.storage_key, (SELECT count(*) FROM storage_objects s WHERE s.key = d.storage_key)::int AS stored FROM documents d WHERE d.tenant_id = $1 AND d.id = ANY($2)", [ctx.tenant.id, docIds]) : [];
    const docById = new Map(docs.map((d) => [d.id, d]));
    const productId = claims.find((c) => c.product_id)?.product_id ?? null;
    const product = productId ? (await ctx.q<any>("SELECT id, name, sku, price_minor, variable_cost_minor, currency, current_version, version, brand_id FROM products WHERE tenant_id = $1 AND id = $2", [ctx.tenant.id, productId]))[0] : null;
    const pversions = product ? await ctx.q<any>("SELECT id, version_no, effective_at, values_json, verified_by, reason, created_at FROM product_versions WHERE tenant_id = $1 AND product_id = $2 ORDER BY version_no", [ctx.tenant.id, product.id]) : [];
    const deps = await dependentsOfClaims(ctx, cf.claim_ids);
    const auditRows = await ctx.q<any>("SELECT action, actor_name, summary, occurred_at FROM audit_events WHERE object_type = 'knowledge_conflict' AND object_id = $1 ORDER BY occurred_at", [id]);
    const users = await usersByIds(ctx, [...docs.map((d) => d.uploaded_by), ...claims.map((c) => c.reviewer_id), cf.resolved_by, ...pversions.map((v) => v.verified_by)]);
    const ordered = cf.claim_ids.map((cid: string) => claims.find((c) => c.id === cid)).filter(Boolean) as ClaimRow[];
    const timeline: { at: string | null; title: string; detail: string; actor: string | null; done: boolean }[] = [];
    for (const d of docs) timeline.push({ at: iso(d.created_at), title: `Nạp nguồn "${d.title}"`, detail: `Hiệu lực từ ${ymd(d.effective_from) ?? "chưa ghi"}`, actor: d.uploaded_by ? users.get(d.uploaded_by)?.name ?? null : null, done: true });
    timeline.push({ at: iso(cf.created_at), title: "Phát hiện mâu thuẫn", detail: `${ordered.length} nguồn có giá trị khác nhau: ${ordered.map((c) => c.value).join(" và ")}`, actor: "Hệ thống", done: true });
    for (const a of auditRows) timeline.push({ at: iso(a.occurred_at), title: a.action === "knowledge.conflict_resolved" ? "Đã giải quyết và lưu phiên bản" : a.action === "knowledge.conflict_info_requested" ? "Yêu cầu bổ sung thông tin" : "Cập nhật mâu thuẫn", detail: a.summary, actor: a.actor_name, done: true });
    if (cf.state !== "resolved") timeline.push({ at: null, title: "Cập nhật tri thức (chờ xử lý)", detail: "Người xác minh chọn nguồn đúng, ngày hiệu lực và lý do; hệ thống lưu phiên bản mới và báo các mẫu phụ thuộc kiểm tra lại", actor: null, done: false });
    timeline.sort((a, b) => (a.at ?? "9999").localeCompare(b.at ?? "9999"));
    const canResolveReason = !ctx.has("knowledge.verify") ? "Bạn không có quyền xác minh tri thức (knowledge.verify)" : cf.state === "resolved" ? "Mâu thuẫn đã được giải quyết" : ordered.length < 2 ? "Mâu thuẫn cần ít nhất hai nguồn để so sánh" : null;
    return sendOk(
      reply,
      {
        id: cf.id,
        subject: cf.subject,
        impact_scope: cf.impact_scope,
        state: cf.state,
        state_label: CONFLICT_STATE_LABEL[cf.state] ?? cf.state,
        severity_label: "Mâu thuẫn",
        created_at: iso(cf.created_at),
        updated_at: iso(cf.updated_at),
        version: cf.version,
        resolution: cf.resolution ?? null,
        resolved_by_name: cf.resolved_by ? users.get(cf.resolved_by)?.name ?? cf.resolved_by : null,
        resolved_at: iso(cf.resolved_at),
        today,
        claims: ordered.map((c, i) => {
          const d = docById.get(c.document_id);
          const up = d?.uploaded_by ? users.get(d.uploaded_by) : null;
          return {
            ...claimView(c, today, users),
            label: `Nguồn ${String.fromCharCode(65 + i)}`,
            document: d
              ? { id: d.id, title: d.title, mime: d.mime, type_label: docTypeOf(d.mime).label, size_bytes: num(d.size_bytes), state: d.state, source_uri: d.source_uri, effective_from: ymd(d.effective_from), expires_at: ymd(d.expires_at), revoked_at: iso(d.revoked_at), created_at: iso(d.created_at), has_file: num(d.stored) > 0, uploaded_by: up ? { name: up.name, email: up.email, phone_masked: up.phone_masked } : null }
              : null
          };
        }),
        product: product
          ? {
              id: product.id,
              name: product.name,
              sku: product.sku,
              price_minor: String(product.price_minor),
              currency: product.currency,
              current_version: product.current_version,
              versions: pversions.map((v) => ({ id: v.id, version_no: v.version_no, effective_at: iso(v.effective_at), price_minor: v.values_json?.price_minor ?? null, reason: v.reason, verified_by_name: v.verified_by ? users.get(v.verified_by)?.name ?? v.verified_by : null, created_at: iso(v.created_at) }))
            }
          : null,
        impact: { ...deps, blocks_publish: cf.state !== "resolved" },
        timeline,
        can_resolve_reason: canResolveReason,
        can_request_info_reason: !ctx.has("knowledge.verify") ? "Bạn không có quyền xác minh tri thức" : cf.state === "resolved" ? "Mâu thuẫn đã được giải quyết" : null
      },
      await scopedMeta(ctx)
    );
  });

  app.post("/api/v1/knowledge/conflicts/:id/resolve", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.verify");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `POST /knowledge/conflicts/${id}/resolve`,
      async () => {
        const b = z
          .object({
            version: z.number().int().positive(),
            chosen_claim_id: z.string().min(1, "Chọn thông tin đúng"),
            reason: z.string().trim().min(10, "Lý do từ 10 đến 300 ký tự").max(300, "Lý do từ 10 đến 300 ký tự"),
            effective_at: zDate,
            other_action: z.enum(["expire", "reject", "keep_both"]),
            distinction: z.string().trim().max(300).optional()
          })
          .parse(req.body ?? {});
        const cf = (await ctx.q<any>("SELECT * FROM knowledge_conflicts WHERE tenant_id = $1 AND id = $2", [ctx.tenant.id, id]))[0];
        if (!cf) throw new DomainError("NOT_FOUND");
        if (!(await canSeeConflict(ctx, cf.claim_ids))) throw new DomainError("NOT_FOUND");
        if (cf.version !== b.version) throw new DomainError("CONFLICT", "Mâu thuẫn đã được cập nhật bởi người khác. Vui lòng tải lại.");
        if (cf.state === "resolved") throw new DomainError("CONFLICT", "Mâu thuẫn đã được giải quyết trước đó");
        if (!cf.claim_ids.includes(b.chosen_claim_id)) throw new DomainError("VALIDATION_FAILED", "Thông tin được chọn không thuộc mâu thuẫn này", { fieldErrors: { chosen_claim_id: "Không thuộc mâu thuẫn" } });
        const claims = await loadClaims(ctx, { ids: cf.claim_ids });
        const chosen = claims.find((c) => c.id === b.chosen_claim_id)!;
        const others = claims.filter((c) => c.id !== chosen.id);
        if (chosen.doc_revoked_at) throw new DomainError("VALIDATION_FAILED", "Nguồn được chọn đã bị thu hồi", { fieldErrors: { chosen_claim_id: "Nguồn đã thu hồi" } });
        const today = todayLocal(ctx);
        const from = ymd(chosen.valid_from)!;
        const until = ymd(chosen.valid_until);
        if (b.effective_at < from || (until && b.effective_at > until)) throw new DomainError("VALIDATION_FAILED", `Ngày áp dụng phải nằm trong khoảng hiệu lực của nguồn được chọn (${from}${until ? ` đến ${until}` : " trở đi"})`, { fieldErrors: { effective_at: "Ngoài khoảng hiệu lực của nguồn" } });
        if (b.effective_at > addDaysYmd(today, 366)) throw new DomainError("VALIDATION_FAILED", "Ngày áp dụng quá xa (tối đa 1 năm)", { fieldErrors: { effective_at: "Quá xa" } });
        const keepBoth = b.other_action === "keep_both";
        const distinction = b.distinction?.trim() ?? "";
        // S24: không được chọn đồng thời hai mức giá cùng khoảng hiệu lực cho cùng SKU nếu không có điều kiện phân biệt
        if (keepBoth && distinction.length < 10) {
          throw new DomainError("VALIDATION_FAILED", "Giữ cả hai mức giá cùng khoảng hiệu lực cho cùng SKU cần điều kiện phân biệt rõ ràng (ví dụ đối tượng khách, gói, kênh bán)", { fieldErrors: { distinction: "Bắt buộc khi giữ cả hai, tối thiểu 10 ký tự" } });
        }
        if (chosen.claim_key.startsWith("price.") && !keepBoth) {
          const outside = (await loadClaims(ctx, { claimKey: chosen.claim_key })).filter((o) => !cf.claim_ids.includes(o.id) && o.verification === "verified" && !o.doc_revoked_at && !o.condition_note && parseAmountMinor(o.claim_key, o.value) !== parseAmountMinor(chosen.claim_key, chosen.value) && rangesOverlap(ymd(o.valid_from)!, ymd(o.valid_until), from, until));
          if (outside.length) throw new DomainError("VALIDATION_FAILED", "Đã có mức giá khác được xác minh cho cùng SKU trong khoảng hiệu lực này. Không được giữ hai mức giá cùng lúc khi không có điều kiện phân biệt.", { details: { overlapping_claim_ids: outside.map((o) => o.id) } });
        }
        const at = ctx.nowIso();
        const expireUntil = addDaysYmd(b.effective_at, -1);
        const amount = parseAmountMinor(chosen.claim_key, chosen.value);
        const product = chosen.claim_key.startsWith("price.") && amount ? (await ctx.q<any>("SELECT * FROM products WHERE tenant_id = $1 AND (id = $2 OR sku = $3) ORDER BY (id = $2) DESC LIMIT 1", [ctx.tenant.id, chosen.product_id, chosen.claim_key.slice(6)]))[0] ?? null : null;
        const deps = await dependentsOfClaims(ctx, cf.claim_ids);
        const beforeHash = hashPayload(claims.map((c) => ({ id: c.id, verification: c.verification, valid_from: ymd(c.valid_from), valid_until: ymd(c.valid_until), version: c.version })));
        let productVersionId: string | null = null;
        let alertId: string | null = null;
        const resolution = {
          chosen_claim_id: chosen.id,
          chosen_value: chosen.value,
          other_action: b.other_action,
          other_claim_ids: others.map((o) => o.id),
          reason: b.reason,
          effective_at: b.effective_at,
          distinction: keepBoth ? distinction : null,
          reviewer_id: ctx.user.id,
          before: claims.map((c) => ({ id: c.id, value: c.value, verification: c.verification, valid_from: ymd(c.valid_from), valid_until: ymd(c.valid_until), version: c.version })),
          product_version_id: null as string | null,
          alert_id: null as string | null,
          dependent_creative_versions: deps.creatives.map((c) => c.version_id)
        };
        await ctx.tx(async (q) => {
          await snapshotClaim(q, ctx, chosen.id, `resolve:${id}:chosen`);
          await q.query("UPDATE knowledge_claims SET verification = 'verified', condition_note = $2, reviewer_id = $3, reviewed_at = $4, version = version + 1, updated_at = $4 WHERE id = $1", [chosen.id, keepBoth ? distinction : chosen.condition_note ?? null, ctx.user.id, at]);
          for (const o of others) {
            await snapshotClaim(q, ctx, o.id, `resolve:${id}:${b.other_action}`);
            if (b.other_action === "expire") await q.query("UPDATE knowledge_claims SET verification = 'expired', valid_until = GREATEST(valid_from, LEAST(coalesce(valid_until, $2::date), $2::date)), reviewer_id = $3, reviewed_at = $4, version = version + 1, updated_at = $4 WHERE id = $1", [o.id, expireUntil, ctx.user.id, at]);
            else if (b.other_action === "reject") await q.query("UPDATE knowledge_claims SET verification = 'rejected', reviewer_id = $2, reviewed_at = $3, version = version + 1, updated_at = $3 WHERE id = $1", [o.id, ctx.user.id, at]);
            else await q.query("UPDATE knowledge_claims SET verification = 'verified', condition_note = $2, reviewer_id = $3, reviewed_at = $4, version = version + 1, updated_at = $4 WHERE id = $1", [o.id, distinction, ctx.user.id, at]);
          }
          // Giá: tạo phiên bản sản phẩm mới (lịch sử cũ giữ nguyên)
          if (product && amount) {
            const maxV = (await q.query<{ n: number }>("SELECT coalesce(max(version_no), 0)::int AS n FROM product_versions WHERE tenant_id = $1 AND product_id = $2", [ctx.tenant.id, product.id])).rows[0];
            const vno = num(maxV?.n) + 1;
            productVersionId = newId("pv");
            await q.query("INSERT INTO product_versions (id, tenant_id, product_id, version_no, effective_at, values_json, verified_by, reason, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [
              productVersionId, ctx.tenant.id, product.id, vno, localMidnightIso(b.effective_at, ctx.tenant.timezone),
              JSON.stringify({ price_minor: amount, variable_cost_minor: String(product.variable_cost_minor), source_claim_id: chosen.id, conflict_id: id, condition: keepBoth ? distinction : null }),
              ctx.user.id, `Giải quyết mâu thuẫn ${id}: ${b.reason}`, at
            ]);
            if (b.effective_at <= today) await q.query("UPDATE products SET price_minor = $2, current_version = $3, version = version + 1, updated_at = $4 WHERE id = $1", [product.id, amount, vno, at]);
            await audit(q, ctx, { action: "product.price_versioned", object_type: "product", object_id: product.id, summary: `Phiên bản giá ${vno} của ${product.sku}: ${chosen.value} từ ${b.effective_at} (nguồn ${chosen.doc_title})` });
          }
          // Cảnh báo nội dung: creative phụ thuộc cần kiểm tra lại
          if (deps.creatives.length || deps.offers.length) {
            const fp = `content:knowledge_conflict:${id}`;
            const ex = (await q.query<any>("SELECT id FROM alerts WHERE tenant_id = $1 AND fingerprint = $2 AND state <> 'resolved'", [ctx.tenant.id, fp])).rows[0];
            if (ex) alertId = ex.id;
            else {
              alertId = newId("alt");
              await q.query(
                "INSERT INTO alerts (id, tenant_id, fingerprint, rule_id, category, severity, title, summary, entity_id, account_id, brand_id, state, count, first_seen, last_seen, evidence, diagnosis, timeline, created_at, updated_at) VALUES ($1,$2,$3,NULL,'content','P2',$4,$5,$6,NULL,$7,'open',1,$8,$8,$9,$10,$11,$8,$8)",
                [
                  alertId, ctx.tenant.id, fp,
                  `Kiểm tra lại mẫu phụ thuộc: ${cf.subject}`.slice(0, 200),
                  `${deps.creatives.length} phiên bản mẫu quảng cáo và ${deps.offers.length} ưu đãi dùng thông tin vừa được xác minh lại (${chosen.value}, áp dụng từ ${b.effective_at}). Cần kiểm tra trước khi xuất bản.`,
                  product?.id ?? id, product?.brand_id ?? null, at,
                  JSON.stringify([...deps.creatives.map((c) => ({ label: `Mẫu ${c.name} v${c.version_no}`, value: c.uses_claims.join(", "), ref: c.version_id })), ...deps.offers.map((o) => ({ label: `Ưu đãi ${o.name}`, value: o.uses_claims.join(", "), ref: o.id }))]),
                  JSON.stringify({ observed_facts: [`Mâu thuẫn ${id} đã được giải quyết: chọn ${chosen.value}`], recommended_next_step: "Rà soát nội dung các mẫu phụ thuộc, sửa giá nếu khác thông tin đã xác minh rồi gửi duyệt lại" }),
                  JSON.stringify([{ at, text: `Tạo từ việc giải quyết mâu thuẫn ${id}` }])
                ]
              );
            }
          }
          resolution.product_version_id = productVersionId;
          resolution.alert_id = alertId;
          const afterHash = hashPayload({ chosen: chosen.id, action: b.other_action, effective_at: b.effective_at, distinction: keepBoth ? distinction : null });
          await q.query("UPDATE knowledge_conflicts SET state = 'resolved', resolution = $2, resolved_by = $3, resolved_at = $4, version = version + 1, updated_at = $4 WHERE id = $1", [id, JSON.stringify(resolution), ctx.user.id, at]);
          await audit(q, ctx, {
            action: "knowledge.conflict_resolved",
            object_type: "knowledge_conflict",
            object_id: id,
            summary: `Chọn ${chosen.value} (${chosen.doc_title}) áp dụng từ ${b.effective_at}; nguồn còn lại: ${b.other_action === "expire" ? "hết hiệu lực" : b.other_action === "reject" ? "từ chối" : `giữ có điều kiện (${distinction})`}. Lý do: ${b.reason}`,
            before_hash: beforeHash,
            after_hash: afterHash
          });
          await outbox(q, ctx, "knowledge.conflict_resolved", id, { id, chosen_claim_id: chosen.id, product_version_id: productVersionId, alert_id: alertId });
        });
        return { status: 200, body: { data: { id, state: "resolved", chosen_claim_id: chosen.id, other_action: b.other_action, product_version_id: productVersionId, alert_id: alertId, dependent_creatives: deps.creatives.length, dependent_offers: deps.offers.length }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });

  app.post("/api/v1/knowledge/conflicts/:id/request-info", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("knowledge.verify");
    const { id } = req.params as { id: string };
    return withIdempotency(
      req,
      reply,
      `POST /knowledge/conflicts/${id}/request-info`,
      async () => {
        const b = z.object({ version: z.number().int().positive(), message: z.string().trim().min(5, "Nội dung yêu cầu tối thiểu 5 ký tự").max(300) }).parse(req.body ?? {});
        const cf = (await ctx.q<any>("SELECT * FROM knowledge_conflicts WHERE tenant_id = $1 AND id = $2", [ctx.tenant.id, id]))[0];
        if (!cf) throw new DomainError("NOT_FOUND");
        if (!(await canSeeConflict(ctx, cf.claim_ids))) throw new DomainError("NOT_FOUND");
        if (cf.version !== b.version) throw new DomainError("CONFLICT");
        if (cf.state === "resolved") throw new DomainError("CONFLICT", "Mâu thuẫn đã được giải quyết");
        await ctx.tx(async (q) => {
          await q.query("UPDATE knowledge_conflicts SET state = 'needs_info', version = version + 1, updated_at = $2 WHERE id = $1", [id, ctx.nowIso()]);
          await audit(q, ctx, { action: "knowledge.conflict_info_requested", object_type: "knowledge_conflict", object_id: id, summary: `Yêu cầu bổ sung: ${b.message}` });
          await outbox(q, ctx, "knowledge.conflict_info_requested", id, { id });
        });
        return { status: 200, body: { data: { id, state: "needs_info", version: cf.version + 1 }, meta: await scopedMeta(ctx) } };
      },
      { required: true }
    );
  });
}
