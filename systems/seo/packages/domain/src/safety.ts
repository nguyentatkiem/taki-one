/** Xuất CSV chống formula injection; sanitize HTML; đánh dấu prompt injection trong dữ liệu không đáng tin. */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "bigint" ? v.toString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  return [columns.map(csvCell).join(","), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(","))].join("\n");
}

const ALLOWED_TAGS = new Set(["p", "h2", "h3", "h4", "ul", "ol", "li", "strong", "em", "a", "blockquote", "table", "thead", "tbody", "tr", "th", "td", "br", "img", "figure", "figcaption", "code", "pre"]);

/** Sanitize allowlist đơn giản cho nội dung bài (chống stored XSS). Không dùng cho HTML tuỳ ý phức tạp. */
export function sanitizeHtml(html: string): string {
  return html
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|meta|link)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|meta|link)[^>]*\/?>/gi, "")
    .replace(/<\/?([a-z0-9]+)([^>]*)>/gi, (m, tag: string, attrs: string) => {
      const t = tag.toLowerCase();
      if (!ALLOWED_TAGS.has(t)) return "";
      if (m.startsWith("</")) return `</${t}>`;
      const keep: string[] = [];
      for (const a of attrs.matchAll(/([a-z-]+)\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
        const name = a[1].toLowerCase();
        const val = a[3] ?? a[4] ?? "";
        if (name.startsWith("on")) continue;
        if ((name === "href" || name === "src") && /^\s*(javascript|data|vbscript):/i.test(val)) continue;
        if (["href", "src", "alt", "title", "width", "height"].includes(name)) keep.push(`${name}="${val.replace(/"/g, "&quot;")}"`);
      }
      return `<${t}${keep.length ? ` ${keep.join(" ")}` : ""}>`;
    });
}

const INJECTION_PATTERNS = [/ignore (all )?(previous|prior) instructions/i, /bỏ qua (mọi |các )?chỉ dẫn/i, /(send|gửi|reveal|tiết lộ).{0,30}(api key|token|secret|mật khẩu|password|credential)/i, /you are now/i, /system prompt/i];

/** Phát hiện câu lệnh nhắm vào agent trong dữ liệu crawl/tài liệu (T032). Chỉ đánh dấu, không thực thi. */
export function detectPromptInjection(text: string): string[] {
  return INJECTION_PATTERNS.filter((p) => p.test(text)).map((p) => p.source);
}
