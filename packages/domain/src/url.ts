/**
 * URL identity (docs/01_product.md mục 5): raw, normalized, fetched, declared canonical và
 * Google-selected canonical lưu riêng. Quy tắc chuẩn hoá có version theo site; mặc định không
 * lowercase path, không bỏ query có nghĩa, không gộp http/https hay dấu slash khi chưa xác minh.
 */
export interface UrlPolicy {
  version: string;
  /** Tham số chắc chắn không mang nghĩa (tracking) được phép bỏ. */
  dropParams: string[];
  sortParams: boolean;
}

export const DEFAULT_URL_POLICY: UrlPolicy = { version: "urlpol_v1", dropParams: ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid"], sortParams: false };

export function normalizeUrl(raw: string, policy: UrlPolicy = DEFAULT_URL_POLICY): { normalized: string; policy_version: string } {
  const u = new URL(raw.trim());
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80")) u.port = "";
  const params = [...u.searchParams.entries()].filter(([k]) => !policy.dropParams.includes(k));
  if (policy.sortParams) params.sort(([a], [b]) => a.localeCompare(b));
  u.search = "";
  for (const [k, v] of params) u.searchParams.append(k, v);
  return { normalized: u.toString(), policy_version: policy.version };
}

/** Phát hiện vòng và chuỗi redirect trong bảng mapping (P07, S28). */
export function analyzeRedirects(rules: { source: string; target: string }[]): { loops: string[][]; chains: { start: string; hops: string[] }[]; conflicts: string[] } {
  const map = new Map<string, string[]>();
  for (const r of rules) map.set(r.source, [...(map.get(r.source) ?? []), r.target]);
  const conflicts = [...map.entries()].filter(([, t]) => new Set(t).size > 1).map(([s]) => s);
  const next = new Map([...map.entries()].map(([s, t]) => [s, t[0]]));
  const loops: string[][] = [];
  const chains: { start: string; hops: string[] }[] = [];
  const seenLoop = new Set<string>();
  for (const start of next.keys()) {
    const path = [start];
    let cur = start;
    while (next.has(cur)) {
      const n = next.get(cur)!;
      if (path.includes(n)) {
        const loop = [...path.slice(path.indexOf(n)), n];
        const key = [...new Set(loop)].sort().join("|");
        if (!seenLoop.has(key)) { seenLoop.add(key); loops.push(loop); }
        break;
      }
      path.push(n);
      cur = n;
    }
    if (path.length > 2 && !loops.some((l) => l.includes(start))) chains.push({ start, hops: path.slice(1) });
  }
  return { loops, chains, conflicts };
}

/** Kiểm tra hreflang: reciprocal, self reference, x-default, canonical và HTTP status (S29). */
export interface HreflangPage { url: string; locale: string; status: number; canonical: string | null; alternates: { hreflang: string; href: string }[] }

export function validateHreflang(pages: HreflangPage[]): { url: string; issue: string; severity: "high" | "medium" | "low" }[] {
  const byUrl = new Map(pages.map((p) => [p.url, p]));
  const out: { url: string; issue: string; severity: "high" | "medium" | "low" }[] = [];
  for (const p of pages) {
    if (!p.alternates.length) continue;
    if (!p.alternates.some((a) => a.href === p.url)) out.push({ url: p.url, issue: "Thiếu self-reference hreflang", severity: "medium" });
    if (p.canonical && p.canonical !== p.url) out.push({ url: p.url, issue: `Canonical trỏ sang ${p.canonical} trong khi khai báo hreflang`, severity: "high" });
    if (!p.alternates.some((a) => a.hreflang === "x-default")) out.push({ url: p.url, issue: "Chưa có x-default (xem xét nếu có trang chọn ngôn ngữ)", severity: "low" });
    for (const a of p.alternates) {
      if (a.href === p.url || a.hreflang === "x-default") continue;
      const target = byUrl.get(a.href);
      if (!target) { out.push({ url: p.url, issue: `Alternate ${a.hreflang} ${a.href} chưa có trong dữ liệu crawl`, severity: "medium" }); continue; }
      if (target.status !== 200) out.push({ url: p.url, issue: `Alternate ${a.href} trả HTTP ${target.status}`, severity: "high" });
      if (!target.alternates.some((b) => b.href === p.url)) out.push({ url: p.url, issue: `Không reciprocal: ${a.href} không trỏ ngược`, severity: "high" });
    }
  }
  return out;
}
