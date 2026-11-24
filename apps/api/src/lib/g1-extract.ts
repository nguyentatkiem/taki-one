/**
 * Trích xuất văn bản từ tệp đã qua kiểm tra (đặc tả mục 4). Chạy trong job, KHÔNG thực thi macro/script trong tệp.
 * - TXT/Markdown: giải mã UTF-8 (kiểm lỗi mã hoá tiếng Việt).
 * - DOCX: đọc word/document.xml trong gói zip (giải nén bằng zlib), giữ tiêu đề Heading thành "## ".
 * - PDF: lấy chuỗi văn bản trong toán tử Tj/TJ (luồng thường hoặc FlateDecode). Không có lớp chữ → ghi THIẾU, cần OCR.
 * - Ảnh PNG/JPEG: dịch vụ OCR chưa kết nối → ghi THIẾU toàn trang, không đoán nội dung.
 * Đánh dấu thiếu dạng [[THIẾU: nhãn | trang N | x,y,w,h]] giữ nguyên để người kiểm tra xử lý (AC10).
 */
import { inflateRawSync, inflateSync } from "node:zlib";
import { looksMojibake, type OcrGap } from "@taki/domain";

export interface Extraction {
  text: string;
  method: "utf8" | "docx" | "pdf_text" | "html" | "none";
  warnings: string[];
  /** Luôn rỗng: chỗ thiếu được ghi thành đánh dấu [[THIẾU: ...]] trong văn bản và tìm bằng findOcrGaps (một nguồn duy nhất). */
  gaps: OcrGap[];
}

function unzipEntry(buf: Buffer, name: string): Buffer | null {
  // Tìm End Of Central Directory (0x06054b50) từ cuối tệp
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < count && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const fname = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    if (fname === name) {
      if (buf.readUInt32LE(local) !== 0x04034b50) return null;
      const lnlen = buf.readUInt16LE(local + 26);
      const lxlen = buf.readUInt16LE(local + 28);
      const start = local + 30 + lnlen + lxlen;
      const data = buf.subarray(start, start + csize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      return null;
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}

function xmlDecode(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&");
}

export function docxToText(buf: Buffer): string | null {
  const xml = unzipEntry(buf, "word/document.xml");
  if (!xml) return null;
  const s = xml.toString("utf8");
  const paras = s.split(/<\/w:p>/);
  const out: string[] = [];
  for (const p of paras) {
    const texts = [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => xmlDecode(m[1]));
    const line = texts.join("").trim();
    if (!line) continue;
    const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] ?? "";
    if (/^(Heading|Tieude|Title)1$/i.test(style) || /^Title$/i.test(style)) out.push(`# ${line}`);
    else if (/^Heading[2-3]$/i.test(style)) out.push(`## ${line}`);
    else out.push(line);
  }
  return out.join("\n\n");
}

function pdfStrings(chunk: string): string[] {
  const out: string[] = [];
  for (const m of chunk.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)) out.push(m[1]);
  for (const m of chunk.matchAll(/\[((?:\\.|[^\]])*)\]\s*TJ/g)) {
    const parts = [...m[1].matchAll(/\(((?:\\.|[^\\)])*)\)/g)].map((x) => x[1]);
    out.push(parts.join(""));
  }
  return out.map((t) => t.replace(/\\n/g, "\n").replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\"));
}

/** Lớp chữ của PDF (nếu có). PDF chỉ có ảnh scan trả chuỗi rỗng. */
export function pdfToText(buf: Buffer): string {
  const raw = buf.toString("latin1");
  const parts: string[] = [];
  const streams = raw.matchAll(/<<([^]*?)>>\s*stream\r?\n([^]*?)\r?\nendstream/g);
  for (const s of streams) {
    let body = s[2];
    if (/FlateDecode/.test(s[1])) {
      try {
        body = inflateSync(Buffer.from(body, "latin1")).toString("latin1");
      } catch {
        continue;
      }
    }
    parts.push(...pdfStrings(body));
  }
  const text = parts.join("\n").trim();
  // Chuỗi PDF là byte; thử đọc lại như UTF-8 cho tiếng Việt
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(text, "latin1"));
  } catch {
    return text;
  }
}

/** HTML → văn bản thuần (bỏ script/style, KHÔNG thực thi). Tiêu đề h1-h3 thành Markdown. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[^]*?<\/script>/gi, "")
    .replace(/<style[^]*?<\/style>/gi, "")
    .replace(/<h1[^>]*>([^]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h[23][^>]*>([^]*?)<\/h[23]>/gi, "\n## $1\n")
    .replace(/<\/(p|div|li|tr)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractText(bytes: Buffer, mime: string, sourceHint: "upload" | "url" = "upload"): Extraction {
  const warnings: string[] = [];
  const gaps: OcrGap[] = [];
  if (mime === "text/plain" || mime === "text/markdown") {
    let text = bytes.toString("utf8").replace(/^﻿/, "");
    const looksHtml = sourceHint === "url" && /<\/?(html|body|p|h1|div)[\s>]/i.test(text);
    if (looksHtml) text = htmlToText(text);
    if (looksMojibake(text)) warnings.push("Nghi lỗi mã hoá tiếng Việt (chữ có dấu bị vỡ); cần người kiểm tra đối chiếu bản gốc");
    return { text, method: looksHtml ? "html" : "utf8", warnings, gaps };
  }
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const text = docxToText(bytes);
    if (text === null) {
      return { text: "[[THIẾU: Toàn bộ nội dung DOCX]]", method: "none", warnings: ["Không đọc được nội dung DOCX"], gaps };
    }
    if (looksMojibake(text)) warnings.push("Nghi lỗi mã hoá tiếng Việt");
    return { text, method: "docx", warnings, gaps };
  }
  if (mime === "application/pdf") {
    const text = pdfToText(bytes);
    if (!text) {
      return { text: "[[THIẾU: Văn bản trang scan (cần OCR) | trang 1]]", method: "none", warnings: ["PDF không có lớp chữ; dịch vụ OCR chưa kết nối nên không đoán nội dung"], gaps };
    }
    return { text, method: "pdf_text", warnings, gaps };
  }
  if (mime === "image/png" || mime === "image/jpeg") {
    return { text: "[[THIẾU: Nội dung ảnh (cần OCR) | trang 1]]", method: "none", warnings: ["Ảnh cần OCR; dịch vụ OCR chưa kết nối nên không đoán nội dung"], gaps };
  }
  return { text: "", method: "none", warnings: [`Kiểu ${mime} chưa hỗ trợ trích xuất`], gaps };
}
