"use client";
/** M34 · Tìm tài liệu trên di động: cùng API và quyền với M25. Không lưu nội dung tài liệu trên máy (không cache ngoại tuyến). */
import * as React from "react";
import { Search as SearchIcon } from "lucide-react";
import { Button, EmptyState, ErrorState, ForbiddenState, LoadingBlock, Notice, cn } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { NotReadyCard, ResultCard, useSearch } from "@/components/g5-search";
import { SourceDrawer } from "@/components/g5-source";
import { useUrlState } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

export default function MobileSearchPage() {
  const online = useOnline();
  const [st, setSt] = useUrlState({ q: "", type: "" });
  const [input, setInput] = React.useState(st.q);
  const [drawer, setDrawer] = React.useState<string | null>(null);
  React.useEffect(() => setInput(st.q), [st.q]);
  const filters = React.useMemo(() => (st.type ? { document_type: [st.type] } : {}), [st.type]);
  const s = useSearch(online ? st.q : "", filters, "hybrid", 10);
  const first = s.data?.results[0];
  return (
    <div className="mx-auto max-w-md">
      <PageHeader code="M34" title="Tìm tài liệu" subtitle="Chỉ tài liệu bạn được phép xem" />
      <form role="search" onSubmit={(e) => { e.preventDefault(); setSt({ q: input.trim() || null }); }} className="mb-4 space-y-3">
        <label htmlFor="m-search-q" className="sr-only">Từ khoá</label>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden />
          <input id="m-search-q" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ví dụ: tiếp nhận lead" autoComplete="off" className="h-12 w-full rounded-lg border border-border bg-surface pl-11 pr-3 text-base text-navy outline-none focus:border-primary" />
        </div>
        <Button type="submit" variant="primary" size="lg" className="w-full" disabledReason={!online ? "Đang ngoại tuyến" : input.trim() ? undefined : "Nhập từ khoá"}>Tìm kiếm</Button>
      </form>
      {!online ? <Notice tone="warning" title="Đang ngoại tuyến" className="mb-4">Không tìm khi mất mạng. Nội dung tài liệu không được lưu trên máy theo chính sách bảo mật.</Notice> : null}
      {s.data?.facets.doc_type.length ? (
        <div className="-mx-1 mb-4 flex gap-2 overflow-x-auto px-1 pb-1" role="group" aria-label="Lọc theo loại">
          <button type="button" aria-pressed={!st.type} onClick={() => setSt({ type: null })} className={cn("min-h-11 shrink-0 rounded-full border px-4 text-base", !st.type ? "border-primary bg-primary-soft font-semibold text-primary" : "border-border bg-surface text-navy")}>Tất cả</button>
          {s.data.facets.doc_type.map((f) => (
            <button key={f.key} type="button" aria-pressed={st.type === f.key} onClick={() => setSt({ type: st.type === f.key ? null : f.key })} className={cn("min-h-11 shrink-0 rounded-full border px-4 text-base", st.type === f.key ? "border-primary bg-primary-soft font-semibold text-primary" : "border-border bg-surface text-navy")}>{f.label} ({f.count})</button>
          ))}
        </div>
      ) : null}
      <div className="space-y-3" aria-live="polite">
        {!st.q ? (
          <EmptyState title="Tìm trong phạm vi được phép" description="Tài liệu không có quyền không xuất hiện, kể cả tên hay số lượng." />
        ) : s.error ? (
          s.error.status === 403 ? <ForbiddenState message={s.error.message} /> : <ErrorState message={s.error.message} code={s.error.code} requestId={s.error.requestId} onRetry={s.reload} />
        ) : s.loading && !s.data ? (
          <LoadingBlock rows={4} label="Đang tìm" />
        ) : s.data ? (
          <>
            <p className="text-base text-muted"><span className="font-semibold text-navy">{s.data.total}</span> kết quả · trong phạm vi bạn được xem</p>
            {s.data.not_ready.map((n) => <NotReadyCard key={n.document_id} n={n} />)}
            {s.data.results.length ? s.data.results.map((r) => <ResultCard key={r.document_id} r={r} onOpen={setDrawer} mobile />) : <EmptyState title="Không có kết quả trong phạm vi bạn được xem" />}
            {s.page?.next_cursor ? <Button size="lg" className="w-full" loading={s.more} onClick={() => void s.loadMore()}>Xem thêm</Button> : null}
          </>
        ) : null}
      </div>
      <div className="mt-5">
        <Button variant="primary" size="lg" className="w-full" onClick={() => first && setDrawer(first.anchor_id)} disabledReason={first ? undefined : "Chưa có kết quả"}>Mở kết quả đầu</Button>
      </div>
      <SourceDrawer anchorId={drawer} onClose={() => setDrawer(null)} title="Tài liệu nguồn" />
    </div>
  );
}
