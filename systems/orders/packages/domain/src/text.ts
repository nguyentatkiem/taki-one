/**
 * Văn bản tiếng Việt: tìm kiếm có dấu hoặc không dấu (đặc tả mục 4, 15), nhắc tên, đoạn trích có nguồn.
 */

/** "Đề cương ABS" → "de cuong abs". Bỏ dấu, đ → d, chữ thường, gộp khoảng trắng. */
export function fold(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Khớp truy vấn (có dấu hoặc không dấu) với văn bản: mọi từ của truy vấn đều có trong văn bản đã bỏ dấu. */
export function matches(text: string | null | undefined, query: string): boolean {
  const t = fold(text);
  const words = fold(query).split(" ").filter(Boolean);
  return words.length > 0 && words.every((w) => t.includes(w));
}

/** Chuỗi tìm kiếm lưu sẵn: nối các trường rồi bỏ dấu. */
export function searchText(...parts: (string | null | undefined)[]): string {
  return fold(parts.filter(Boolean).join(" "));
}

/**
 * Đoạn trích quanh vị trí khớp đầu tiên, giữ nguyên dấu của văn bản gốc.
 * Trả về các khoảng [start, end) cần tô sáng trong đoạn trích để UI hiển thị như M09.
 */
export function snippet(text: string, query: string, radius = 70): { text: string; highlights: [number, number][] } {
  const src = text ?? "";
  const foldedChars = [...src].map((c) => fold(c) || c.toLowerCase());
  const folded = foldedChars.join("");
  // Bản đồ vị trí trong chuỗi đã bỏ dấu → vị trí ký tự gốc (fold có thể đổi độ dài ký tự)
  const map: number[] = [];
  foldedChars.forEach((fc, i) => {
    for (let k = 0; k < fc.length; k++) map.push(i);
  });
  const q = fold(query);
  const words = q.split(" ").filter((w) => w.length > 0);
  const phraseAt = q ? folded.indexOf(q) : -1;
  let firstAt = phraseAt;
  if (firstAt < 0) for (const w of words) { const i = folded.indexOf(w); if (i >= 0 && (firstAt < 0 || i < firstAt)) firstAt = i; }
  const chars = [...src];
  const center = firstAt >= 0 ? map[firstAt] ?? 0 : 0;
  const start = Math.max(0, center - radius);
  const end = Math.min(chars.length, center + radius * 2);
  const piece = chars.slice(start, end).join("");
  const prefix = start > 0 ? "…" : "";
  const suffix = end < chars.length ? "…" : "";
  const out = `${prefix}${piece}${suffix}`;
  const highlights: [number, number][] = [];
  const pieceFolded = [...piece].map((c) => fold(c) || c.toLowerCase());
  const pf = pieceFolded.join("");
  const pmap: number[] = [];
  pieceFolded.forEach((fc, i) => { for (let k = 0; k < fc.length; k++) pmap.push(i); });
  const targets = phraseAt >= 0 ? [q] : words;
  for (const w of targets) {
    let from = 0;
    while (w && from < pf.length) {
      const i = pf.indexOf(w, from);
      if (i < 0) break;
      const s = pmap[i];
      const e = (pmap[i + w.length - 1] ?? s) + 1;
      highlights.push([s + prefix.length, e + prefix.length]);
      from = i + w.length;
    }
  }
  highlights.sort((a, b) => a[0] - b[0]);
  return { text: out, highlights };
}

/**
 * Nhắc tên dạng @[Tên hiển thị](mem_id) do ô soạn chèn vào; @all cho toàn nhóm (có giới hạn tần suất và quyền).
 * Trả về danh sách member id và cờ all.
 */
export function parseMentions(body: string): { member_ids: string[]; all: boolean } {
  const ids = new Set<string>();
  const re = /@\[[^\]]{1,80}\]\((mem_[\w-]{1,60})\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) ids.add(m[1]);
  const all = /(^|\s)@(all|tatca|tất cả)\b/i.test(body);
  return { member_ids: [...ids], all };
}

/** Văn bản thuần để hiển thị trong danh sách/thông báo: @[Tên](id) → @Tên. */
export function plainText(body: string | null | undefined, max = 160): string {
  const s = (body ?? "").replace(/@\[([^\]]+)\]\((mem_[\w-]+)\)/g, "@$1").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Tên viết tắt cho avatar: "Nguyễn Hoàng Nam" → "HN" (2 chữ cuối). */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[parts.length - 2][0] + parts[parts.length - 1][0]).toUpperCase();
}
