/**
 * Kho dữ liệu JSON của vỏ TAKI ONE (không phụ thuộc thư viện): tri thức cho trợ lý AI, góp ý, bài học.
 * Ghi nguyên tử (file tạm + rename) để tắt máy giữa chừng không làm hỏng file.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

export function readJsonFile(file, fallback) {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback; } catch { return fallback; }
}
export function writeJsonFile(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}
export const newId = (p) => `${p}_${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

/** Bỏ dấu tiếng Việt + thường hoá để so khớp từ khoá. */
export function fold(s) {
  return String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "d").toLowerCase();
}
const STOP = new Set("la va cua co cho voi trong nhung cac mot nay do thi de khong duoc den tu khi nao gi bao nhieu the nhu ve ra vao lam hay hoi toi ban minh chung ta".split(" "));
export function tokens(s) {
  return fold(s).split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOP.has(t));
}

/** Xếp hạng mục theo số từ khoá trùng (có trọng số tiêu đề). Đủ dùng cho vài trăm mục. */
export function rank(items, query, limit = 12) {
  const q = [...new Set(tokens(query))];
  if (!q.length) return [];
  return items
    .map((it) => {
      const title = new Set(tokens(it.title)), body = tokens(it.text);
      const bodySet = new Set(body);
      let score = 0;
      for (const t of q) score += (title.has(t) ? 3 : 0) + (bodySet.has(t) ? 1 : 0);
      // bigram trùng (cụm 2 từ) cộng thêm
      const qs = q.join(" ");
      for (let i = 0; i < body.length - 1; i++) if (qs.includes(`${body[i]} ${body[i + 1]}`)) score += 0.5;
      return { it, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.it);
}
