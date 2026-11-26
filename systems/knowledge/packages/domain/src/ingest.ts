/**
 * Tiếp nhận an toàn (đặc tả mục 4, AC06, AC07, AC10): kiểm kiểu tệp theo byte, mẫu mã độc kiểm thử, chặn SSRF,
 * cắt đoạn có neo nguồn (section/page/offset/hash) và đánh dấu chỗ OCR thiếu thay vì đoán dữ kiện.
 * Hàm thuần, không gọi mạng: phân giải DNS được truyền vào (adapter thật phải kiểm lại IP ngay lúc kết nối).
 */
import { fold } from "./text";

export const ALLOWED_MIME = ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "text/plain", "text/markdown", "image/png", "image/jpeg"] as const;
export type AllowedMime = (typeof ALLOWED_MIME)[number];

const EXT_MIME: Record<string, AllowedMime> = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", txt: "text/plain", md: "text/markdown", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };

/** Nhận diện kiểu tệp theo chữ ký byte (không tin phần mở rộng hay MIME client khai báo). */
export function sniffMime(bytes: Uint8Array): string {
  const b = bytes;
  const starts = (sig: number[]) => sig.every((x, i) => b[i] === x);
  if (starts([0x25, 0x50, 0x44, 0x46])) return "application/pdf";
  if (starts([0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x50, 0x4b, 0x03, 0x04])) {
    const head = new TextDecoder("latin1").decode(b.slice(0, Math.min(b.length, 4000)));
    return head.includes("word/") || head.includes("[Content_Types].xml") ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/zip";
  }
  if (starts([0x4d, 0x5a])) return "application/x-msdownload";
  if (starts([0x7f, 0x45, 0x4c, 0x46])) return "application/x-elf";
  // Văn bản UTF-8 hợp lệ không chứa byte điều khiển
  try {
    const t = new TextDecoder("utf-8", { fatal: true }).decode(b.slice(0, Math.min(b.length, 65536)));
    if (!/[\x00-\x08\x0e-\x1f]/.test(t)) return /^#|\n#{1,6} /.test(t) ? "text/markdown" : "text/plain";
  } catch {
    /* không phải UTF-8 */
  }
  return "application/octet-stream";
}

export function mimeFromName(fileName: string): AllowedMime | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return EXT_MIME[ext] ?? null;
}

/** Chuỗi kiểm thử chống mã độc chuẩn (EICAR) — mô phỏng máy quét. Bản thật dùng dịch vụ quét của hạ tầng. */
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

export interface FileCheck {
  ok: boolean;
  detected_mime: string;
  reasons: { code: "too_large" | "mime_not_allowed" | "mime_mismatch" | "malware" | "macro" | "empty"; message: string }[];
}

/** Kiểm MIME/kích thước/mã độc. Lỗi → cách ly, KHÔNG phân tích, KHÔNG lập chỉ mục (AC06). */
export function checkFile(args: { bytes: Uint8Array; file_name: string; declared_mime?: string | null; max_bytes: number }): FileCheck {
  const reasons: FileCheck["reasons"] = [];
  const detected = sniffMime(args.bytes);
  if (!args.bytes.length) reasons.push({ code: "empty", message: "Tệp rỗng" });
  if (args.bytes.length > args.max_bytes) reasons.push({ code: "too_large", message: `Tệp ${Math.ceil(args.bytes.length / 1024)} KB vượt giới hạn ${Math.floor(args.max_bytes / 1024)} KB` });
  const latin = new TextDecoder("latin1").decode(args.bytes);
  if (latin.includes(EICAR)) reasons.push({ code: "malware", message: "Máy quét phát hiện mẫu mã độc (chuỗi kiểm thử EICAR)" });
  if (/vbaProject\.bin|AutoOpen|Document_Open/i.test(latin)) reasons.push({ code: "macro", message: "Tệp chứa macro; hệ thống không thực thi macro và không nhận tệp có macro" });
  const byName = mimeFromName(args.file_name);
  if (!(ALLOWED_MIME as readonly string[]).includes(detected)) reasons.push({ code: "mime_not_allowed", message: `Kiểu tệp thực tế "${detected}" không được hỗ trợ` });
  else if ((byName && byName !== detected && !(byName === "text/markdown" && detected === "text/plain") && !(byName === "text/plain" && detected === "text/markdown")) || (args.declared_mime && args.declared_mime !== detected && !(args.declared_mime.startsWith("text/") && detected.startsWith("text/")))) {
    reasons.push({ code: "mime_mismatch", message: `Phần mở rộng/MIME khai báo (${args.declared_mime ?? byName}) không khớp nội dung thực tế (${detected})` });
  }
  return { ok: reasons.length === 0, detected_mime: detected, reasons };
}

// ------------------------------------------------------------------ Chặn SSRF

function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  if (p.some((x) => x > 255)) return null;
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

const PRIVATE_V4: [string, number][] = [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]];

/** IP nội bộ / loopback / link-local (gồm metadata 169.254.169.254) / multicast / IPv6 nội bộ. */
export function isPrivateIp(ip: string): boolean {
  const v4 = ipv4ToInt(ip);
  if (v4 !== null) {
    return PRIVATE_V4.some(([base, bits]) => {
      const b = ipv4ToInt(base)!;
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (v4 & mask) >>> 0 === (b & mask) >>> 0;
    });
  }
  const s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (s === "::" || s === "::1") return true;
  if (s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe8") || s.startsWith("fe9") || s.startsWith("fea") || s.startsWith("feb")) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return isPrivateIp(mapped[1]);
  return false;
}

export interface UrlCheck {
  ok: boolean;
  code: "ok" | "bad_url" | "scheme" | "credentials" | "not_allowlisted" | "private_host" | "private_ip" | "dns_failed" | "port";
  message: string;
  host: string | null;
  ips: string[];
}

/**
 * Kiểm URL trước khi fetch (AC07): chỉ http/https, không kèm thông tin đăng nhập, host thuộc allowlist, không localhost/.local/.internal,
 * MỌI IP phân giải đều công khai. Adapter fetch phải gọi lại hàm này cho từng bước chuyển hướng và kiểm lại IP lúc kết nối.
 */
export function checkUrl(raw: string, opts: { allowlist: string[]; resolve: (host: string) => string[] | null; allowed_ports?: number[] }): UrlCheck {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, code: "bad_url", message: "URL không hợp lệ", host: null, ips: [] };
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, code: "scheme", message: `Giao thức ${u.protocol} không được phép`, host, ips: [] };
  if (u.username || u.password) return { ok: false, code: "credentials", message: "URL không được chứa thông tin đăng nhập", host, ips: [] };
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (!(opts.allowed_ports ?? [80, 443]).includes(port)) return { ok: false, code: "port", message: `Cổng ${port} không được phép`, host, ips: [] };
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") return { ok: false, code: "private_host", message: `Host nội bộ "${host}" bị chặn`, host, ips: [] };
  if (ipv4ToInt(host) !== null || host.includes(":")) {
    if (isPrivateIp(host)) return { ok: false, code: "private_ip", message: `Địa chỉ nội bộ ${host} bị chặn`, host, ips: [host] };
  }
  const inList = opts.allowlist.some((a) => host === a || host.endsWith(`.${a}`));
  if (!inList) return { ok: false, code: "not_allowlisted", message: `Host "${host}" không thuộc danh sách nguồn được phép`, host, ips: [] };
  const ips = ipv4ToInt(host) !== null ? [host] : opts.resolve(host);
  if (!ips || !ips.length) return { ok: false, code: "dns_failed", message: `Không phân giải được ${host}`, host, ips: [] };
  const bad = ips.filter(isPrivateIp);
  if (bad.length) return { ok: false, code: "private_ip", message: `${host} phân giải ra địa chỉ nội bộ (${bad.join(", ")})`, host, ips };
  return { ok: true, code: "ok", message: "Hợp lệ", host, ips };
}

// ------------------------------------------------------------------ Cắt đoạn có neo nguồn

export interface Section {
  anchor_key: string;
  section_path: string;
  section_title: string;
  page: number | null;
  start_offset: number;
  end_offset: number;
  text: string;
  /** Tiêu đề + câu dẫn của mục cha giữ cùng chunk để không cắt mất điều kiện/phủ định. */
  context_prefix: string;
}

export interface OcrGap {
  field_label: string;
  page: number | null;
  bbox: { x: number; y: number; w: number; h: number } | null;
  marker: string;
}

/** Đánh dấu thiếu trong văn bản trích xuất: [[THIẾU: Thời hạn xử lý | trang 3 | 120,340,200,40]] */
const GAP_RE = /\[\[THIẾU:\s*([^|\]]+?)\s*(?:\|\s*trang\s*(\d+)\s*)?(?:\|\s*(\d+),(\d+),(\d+),(\d+)\s*)?\]\]/g;

export function findOcrGaps(text: string): OcrGap[] {
  const out: OcrGap[] = [];
  for (const m of text.matchAll(GAP_RE)) out.push({ field_label: m[1].trim(), page: m[2] ? Number(m[2]) : null, bbox: m[3] ? { x: Number(m[3]), y: Number(m[4]), w: Number(m[5]), h: Number(m[6]) } : null, marker: m[0] });
  return out;
}

/** Văn bản hiển thị: thay đánh dấu thiếu bằng nhãn rõ ràng (không điền dữ kiện). */
export function renderGaps(text: string): string {
  return text.replace(GAP_RE, (_m, label: string) => `[Không đọc được: ${String(label).trim()}]`);
}

/**
 * Tách nội dung Markdown thành mục theo tiêu đề "## §n Tên" (hoặc "## n. Tên"); trang theo dấu <!-- trang N -->.
 * Mục dài tách theo đoạn văn, mỗi phần giữ context_prefix (tiêu đề mục + câu đầu) để không mất điều kiện.
 */
export function splitSections(content: string, maxChars = 900): Section[] {
  const lines = content.split("\n");
  const out: Section[] = [];
  let page: number | null = null;
  let offset = 0;
  let cur: { path: string; title: string; start: number; buf: string[]; page: number | null } | null = null;
  let n = 0;
  const flush = (endOffset: number) => {
    if (!cur) return;
    const body = cur.buf.join("\n").trim();
    if (body) {
      const paras = body.split(/\n\s*\n/);
      const lead = paras[0]?.split(/(?<=[.!?])\s/)[0] ?? "";
      let part = 0;
      let acc = "";
      let accStart = cur.start;
      const emit = (txt: string, s: number, e: number) => {
        part += 1;
        out.push({ anchor_key: part === 1 ? cur!.path : `${cur!.path}.${part}`, section_path: cur!.path, section_title: cur!.title, page: cur!.page, start_offset: s, end_offset: e, text: txt.trim(), context_prefix: part === 1 ? `${cur!.title}` : `${cur!.title}: ${lead}` });
      };
      let pos = cur.start;
      for (const p of paras) {
        if (acc && (acc.length + p.length) > maxChars) {
          emit(acc, accStart, pos);
          acc = "";
          accStart = pos;
        }
        acc = acc ? `${acc}\n\n${p}` : p;
        pos += p.length + 2;
      }
      if (acc) emit(acc, accStart, endOffset);
    }
    cur = null;
  };
  for (const line of lines) {
    const pm = /<!--\s*trang\s+(\d+)\s*-->/i.exec(line);
    if (pm) page = Number(pm[1]);
    const h = /^#{1,3}\s+(§\s*\d+(?:\.\d+)*|\d+(?:\.\d+)*\.?)\s*(.*)$/.exec(line);
    if (h) {
      flush(offset);
      n += 1;
      const num = h[1].replace(/\s+/g, "").replace(/\.$/, "").replace(/^§/, "");
      cur = { path: `§${num}`, title: `§${num} ${h[2].trim()}`.trim(), start: offset + line.length + 1, buf: [], page };
    } else if (/^#\s+/.test(line) && !cur) {
      // tiêu đề tài liệu: bỏ qua
    } else if (cur) {
      if (!pm) cur.buf.push(line);
    } else if (line.trim() && !pm) {
      n += 1;
      cur = { path: "§0", title: "§0 Mở đầu", start: offset, buf: [line], page };
    }
    offset += line.length + 1;
  }
  flush(offset);
  return out;
}

/** Nhãn ngắn cho trích dẫn: "§3 · trang 2". */
export function anchorLabel(a: { section_path: string; page?: number | null }): string {
  return a.page ? `${a.section_path} · trang ${a.page}` : a.section_path;
}

/** Kiểm encoding tiếng Việt: chuỗi mojibake phổ biến (UTF-8 đọc nhầm Latin-1). */
export function looksMojibake(text: string): boolean {
  return /Ã[\x80-\xBF]|Ä[\x80-\xBF]|Æ°|á»|áº/.test(text);
}

/** Mức giống nhau (Jaccard trên tập từ đã bỏ dấu) để GỢI Ý gần trùng; không tự gộp/xoá. */
export function similarity(a: string, b: string): number {
  const ta = new Set(fold(a).split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const tb = new Set(fold(b).split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  return inter / (ta.size + tb.size - inter);
}
