"use client";
/**
 * G5 · Tìm kiếm có phân quyền (M25, M34): gọi POST /search (kết quả, trích đoạn, facet, tổng số chỉ trong quyền), gợi ý cùng quyền,
 * thẻ kết quả có tô sáng. Trích đoạn là văn bản thuần; tô sáng bằng <mark> theo vị trí máy chủ trả về.
 */
import * as React from "react";
import { FileText } from "lucide-react";
import { StatusBadge, cn } from "@taki/design-system";
import type { PageInfo } from "@taki/contracts";
import { api, type ApiError } from "@/lib/api";

export interface SearchResult {
  document_id: string;
  code: string;
  title: string;
  doc_type: string;
  doc_type_label: string;
  classification: string;
  version_id: string;
  version_label: string;
  effective_from: string | null;
  anchor_id: string;
  section: string;
  section_title: string | null;
  excerpt: string;
  highlights: [number, number][];
  match: "keyword" | "semantic" | "both";
  review_state: string;
  review_label: string;
  review_due_at: string | null;
  org_name: string | null;
  owner: { id: string; display_name: string } | null;
  applies_to: string;
  more_sections: { anchor_id: string; section: string; section_title: string | null }[];
}

export interface Facet { key: string; label: string; count: number }
export interface SearchData {
  query: string;
  mode: string;
  mode_note: string;
  results: SearchResult[];
  not_ready: { document_id: string; code: string; title: string; label: string }[];
  facets: { doc_type: Facet[]; org_unit: Facet[]; review_state: Facet[]; owner: Facet[] };
  total: number;
  total_note: string;
}

export interface SearchFilters {
  document_type?: string[];
  states?: string[];
  org_unit_ids?: string[];
  owner_ids?: string[];
  review_due_before?: string;
  effective_from_after?: string;
}

export function useSearch(query: string, filters: SearchFilters, mode: "hybrid" | "keyword", limit = 20) {
  const [data, setData] = React.useState<SearchData | null>(null);
  const [page, setPage] = React.useState<PageInfo | undefined>(undefined);
  const [error, setError] = React.useState<ApiError | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const [tick, setTick] = React.useState(0);
  const key = JSON.stringify([query.trim(), filters, mode, limit]);
  React.useEffect(() => {
    if (!query.trim()) {
      setData(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    api
      .post<SearchData>("/search", { query: query.trim(), mode, filters, limit })
      .then((r) => {
        if (!alive) return;
        setData(r.data);
        setPage(r.page);
        setError(null);
      })
      .catch((e: ApiError) => alive && setError(e))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  const loadMore = async () => {
    if (!page?.next_cursor || !data) return;
    setMore(true);
    try {
      const r = await api.post<SearchData>("/search", { query: query.trim(), mode, filters, limit, cursor: page.next_cursor });
      setData({ ...r.data, results: [...data.results, ...r.data.results] });
      setPage(r.page);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setMore(false);
    }
  };
  return { data, page, error, loading, more, loadMore, reload: () => setTick((x) => x + 1) };
}

export function useSuggest(q: string) {
  const [items, setItems] = React.useState<{ kind: string; document_id: string; code: string; anchor_id?: string; label: string }[]>([]);
  React.useEffect(() => {
    if (q.trim().length < 2) {
      setItems([]);
      return;
    }
    const t = setTimeout(() => {
      api.get<{ suggestions: typeof items }>(`/search/suggest?q=${encodeURIComponent(q.trim())}`).then((r) => setItems(r.data.suggestions)).catch(() => setItems([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  return items;
}

/** Văn bản thuần có tô sáng theo khoảng [start, end) (vị trí ký tự Unicode). */
export function Highlighted({ text, highlights }: { text: string; highlights: [number, number][] }) {
  const chars = [...text];
  const parts: React.ReactNode[] = [];
  let pos = 0;
  const hs = [...highlights].sort((a, b) => a[0] - b[0]);
  hs.forEach(([s, e], i) => {
    if (s < pos) return;
    if (s > pos) parts.push(chars.slice(pos, s).join(""));
    parts.push(<mark key={i} className="rounded bg-warning-soft px-0.5 text-navy">{chars.slice(s, e).join("")}</mark>);
    pos = e;
  });
  if (pos < chars.length) parts.push(chars.slice(pos).join(""));
  return <>{parts}</>;
}

const MATCH_LABEL = { keyword: "Khớp từ khoá", semantic: "Khớp ngữ nghĩa (mô phỏng)", both: "Từ khoá + ngữ nghĩa" } as const;

export function ResultCard({ r, onOpen, mobile }: { r: SearchResult; onOpen: (anchorId: string) => void; mobile?: boolean }) {
  const review = r.review_state === "due" || r.review_state === "overdue";
  return (
    <article className="rounded-xl border border-border bg-surface p-5 shadow-card md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button type="button" onClick={() => onOpen(r.anchor_id)} className={cn("min-h-11 text-left font-bold text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary", mobile ? "text-lg" : "text-xl")}>
          {r.code} · {r.title}
        </button>
        <div className="flex flex-wrap gap-1.5">
          <StatusBadge tone="success">Hiện hành</StatusBadge>
          {review ? <StatusBadge tone={r.review_state === "overdue" ? "danger" : "warning"}>{r.review_state === "overdue" ? "Quá hạn rà soát" : "Cần rà soát"}</StatusBadge> : null}
        </div>
      </div>
      <p className={cn("mt-1 text-muted", mobile ? "text-base" : "text-sm")}>
        {r.version_label} · {r.section}{r.section_title ? ` ${r.section_title}` : ""} · {r.org_name ?? r.applies_to} · {r.doc_type_label}
      </p>
      <p className={cn("mt-3 whitespace-pre-wrap break-words text-text", mobile ? "text-base leading-relaxed" : "text-[15px] leading-relaxed")}>
        <Highlighted text={r.excerpt} highlights={r.highlights} />
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted">
        <span>{MATCH_LABEL[r.match]}</span>
        {r.owner ? <span>· Chủ sở hữu {r.owner.display_name}</span> : null}
        {r.more_sections.length ? <span>· Mục khác cùng khớp:</span> : null}
        {r.more_sections.map((m) => (
          <button key={m.anchor_id} type="button" onClick={() => onOpen(m.anchor_id)} className="inline-flex min-h-8 items-center rounded bg-primary-soft px-2 font-semibold text-primary hover:underline">{m.section}{m.section_title ? ` ${m.section_title}` : ""}</button>
        ))}
      </div>
    </article>
  );
}

export function NotReadyCard({ n }: { n: { document_id: string; code: string; title: string; label: string } }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning-soft px-5 py-4">
      <FileText className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-navy">{n.code} · {n.title}</p>
        <p className="text-warning">{n.label}</p>
      </div>
    </div>
  );
}
