"use client";
/** M25 · Tìm kiếm có phân quyền: từ khoá + ngữ nghĩa (mô phỏng), trạng thái, trích đoạn tô sáng, bộ lọc, facet và tổng số CHỈ trong quyền. */
import * as React from "react";
import { Search as SearchIcon, X } from "lucide-react";
import { Button, Card, EmptyState, ErrorState, Field, ForbiddenState, Input, LoadingBlock, Notice, SegmentedControl, cn } from "@taki/design-system";
import { PageHeader } from "@/components/page";
import { DemoDataBadge } from "@/components/common";
import { NotReadyCard, ResultCard, useSearch, useSuggest, type Facet, type SearchFilters } from "@/components/g5-search";
import { SourceDrawer } from "@/components/g5-source";
import { useUrlState } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { useSession } from "@/lib/session";

function FacetGroup({ title, items, selected, onToggle }: { title: string; items: Facet[]; selected: string[]; onToggle: (k: string) => void }) {
  if (!items.length) return null;
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1 text-xs font-bold uppercase tracking-wide text-muted">{title}</legend>
      {items.map((f) => {
        const on = selected.includes(f.key);
        return (
          <button key={f.key} type="button" aria-pressed={on} onClick={() => onToggle(f.key)} className={cn("flex min-h-9 w-full items-center justify-between rounded-md px-2.5 text-left text-sm", on ? "bg-primary-soft font-semibold text-primary" : "text-navy hover:bg-subtle")}>
            <span className="truncate">{f.label}</span>
            <span className="ml-2 text-xs text-muted">{f.count}</span>
          </button>
        );
      })}
    </fieldset>
  );
}

const split = (s: string) => (s ? s.split(",").filter(Boolean) : []);

export default function SearchPage() {
  const { session } = useSession();
  const online = useOnline();
  const [st, setSt] = useUrlState({ q: "", mode: "hybrid", type: "", org: "", owner: "", state: "", due: "", eff: "" });
  const [input, setInput] = React.useState(st.q);
  const [focused, setFocused] = React.useState(false);
  const [drawer, setDrawer] = React.useState<string | null>(null);
  React.useEffect(() => setInput(st.q), [st.q]);
  const filters: SearchFilters = React.useMemo(() => ({
    ...(st.type ? { document_type: split(st.type) } : {}),
    ...(st.org ? { org_unit_ids: split(st.org) } : {}),
    ...(st.owner ? { owner_ids: split(st.owner) } : {}),
    ...(st.state ? { states: split(st.state) } : {}),
    ...(st.due ? { review_due_before: st.due } : {}),
    ...(st.eff ? { effective_from_after: st.eff } : {})
  }), [st.type, st.org, st.owner, st.state, st.due, st.eff]);
  const s = useSearch(online ? st.q : "", filters, st.mode === "keyword" ? "keyword" : "hybrid");
  const sug = useSuggest(focused ? input : "");
  const toggle = (k: "type" | "org" | "owner" | "state", v: string) => {
    const cur = split(st[k]);
    setSt({ [k]: (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]).join(",") || null });
  };
  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    setFocused(false);
    setSt({ q: input.trim() || null });
  };
  const anyFilter = Boolean(st.type || st.org || st.owner || st.state || st.due || st.eff);
  const first = s.data?.results[0];
  return (
    <div>
      <PageHeader
        code="M25"
        title="Tìm kiếm có phân quyền"
        subtitle="Từ khoá · Theo quyền được cấp"
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={<Button variant="primary" className="w-full md:w-auto" onClick={() => first && setDrawer(first.anchor_id)} disabledReason={first ? undefined : "Chưa có kết quả để mở"}>Mở tài liệu nguồn</Button>}
      />
      <form role="search" onSubmit={submit} className="relative mb-5 rounded-xl border border-border bg-surface p-3 shadow-card">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <label htmlFor="search-q" className="sr-only">Từ khoá tìm kiếm</label>
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden />
            <input id="search-q" value={input} onChange={(e) => setInput(e.target.value)} onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 150)} placeholder="Ví dụ: tiếp nhận lead thiếu thông tin" autoComplete="off" className="h-12 w-full rounded-lg border border-transparent bg-transparent pl-11 pr-3 text-lg text-navy outline-none focus:border-primary" />
            {focused && sug.length ? (
              <ul role="listbox" aria-label="Gợi ý trong phạm vi bạn được xem" className="absolute left-0 right-0 top-full z-40 mt-1 rounded-lg border border-border bg-surface p-1 shadow-lg">
                {sug.map((x) => (
                  <li key={`${x.kind}-${x.anchor_id ?? x.document_id}`} role="option" aria-selected={false}>
                    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { if (x.anchor_id) setDrawer(x.anchor_id); else { setInput(x.label.split(" · ")[1] ?? x.code); setSt({ q: x.label.split(" · ")[1] ?? x.code }); } setFocused(false); }} className="flex w-full items-center rounded-md px-3 py-2 text-left text-sm hover:bg-subtle">{x.label}</button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <Button type="submit" variant="primary" size="lg" className="w-full md:w-40" disabledReason={!online ? "Đang ngoại tuyến" : input.trim() ? undefined : "Nhập từ khoá"}>Tìm kiếm</Button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-border pt-3">
          <SegmentedControl label="Cách tìm" value={st.mode === "keyword" ? "keyword" : "hybrid"} onChange={(v) => setSt({ mode: v === "hybrid" ? null : v })} options={[{ key: "hybrid", label: "Từ khoá + ngữ nghĩa" }, { key: "keyword", label: "Chỉ từ khoá" }]} />
          <span className="text-xs text-muted">{s.data?.mode_note ?? "Ngữ nghĩa là mô phỏng bằng từ đồng nghĩa, chưa dùng embedding"}</span>
        </div>
      </form>
      {!online ? <Notice tone="warning" title="Đang ngoại tuyến" className="mb-4">Không tìm kiếm khi mất mạng; nội dung tài liệu không được lưu trên máy.</Notice> : null}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="space-y-4" aria-label="Bộ lọc">
          <Card title="Bộ lọc" subtitle="Số đếm chỉ tính tài liệu bạn được xem" actions={anyFilter ? <Button size="sm" variant="ghost" icon={<X className="h-4 w-4" />} onClick={() => setSt({ type: null, org: null, owner: null, state: null, due: null, eff: null })}>Xoá lọc</Button> : undefined}>
            <div className="space-y-5">
              <FacetGroup title="Loại" items={s.data?.facets.doc_type ?? []} selected={split(st.type)} onToggle={(k) => toggle("type", k)} />
              <FacetGroup title="Phòng ban" items={s.data?.facets.org_unit ?? []} selected={split(st.org)} onToggle={(k) => toggle("org", k)} />
              <FacetGroup title="Chủ sở hữu" items={s.data?.facets.owner ?? []} selected={split(st.owner)} onToggle={(k) => toggle("owner", k)} />
              <FacetGroup title="Rà soát" items={s.data?.facets.review_state ?? []} selected={split(st.state)} onToggle={(k) => toggle("state", k)} />
              <Field label="Hiệu lực từ ngày" htmlFor="f-eff"><Input id="f-eff" type="date" value={st.eff} onChange={(e) => setSt({ eff: e.target.value || null })} /></Field>
              <Field label="Hạn rà soát trước ngày" htmlFor="f-due"><Input id="f-due" type="date" value={st.due} onChange={(e) => setSt({ due: e.target.value || null })} /></Field>
              {!s.data ? <p className="text-xs text-muted">Nhập từ khoá để thấy bộ lọc theo kết quả.</p> : null}
            </div>
          </Card>
        </aside>
        <section className="min-w-0 space-y-4" aria-live="polite">
          {!st.q ? (
            <Card><EmptyState title="Tìm tài liệu, DNA, SOP trong phạm vi của bạn" description="Chỉ tài liệu hiện hành bạn có quyền xem mới xuất hiện; tài liệu không có quyền không lộ tên, số lượng hay trích đoạn." /></Card>
          ) : s.error ? (
            s.error.status === 403 ? <ForbiddenState message={s.error.message} /> : <ErrorState message={s.error.message} code={s.error.code} requestId={s.error.requestId} onRetry={s.reload} />
          ) : s.loading && !s.data ? (
            <Card><LoadingBlock rows={6} label="Đang tìm trong phạm vi được phép" /></Card>
          ) : s.data ? (
            <>
              <p className="text-sm text-muted"><span className="font-semibold text-navy">{s.data.total}</span> kết quả cho &quot;{s.data.query}&quot; · {s.data.total_note}</p>
              {s.data.not_ready.map((n) => <NotReadyCard key={n.document_id} n={n} />)}
              {s.data.results.length ? s.data.results.map((r) => <ResultCard key={r.document_id} r={r} onOpen={setDrawer} />) : <Card><EmptyState title="Không có kết quả trong phạm vi bạn được xem" description={anyFilter ? "Thử bỏ bớt bộ lọc." : "Thử từ khoá khác hoặc hỏi AI để được chỉ nguồn phù hợp."} /></Card>}
              {s.page?.next_cursor ? <Button className="w-full" loading={s.more} onClick={() => void s.loadMore()}>Xem thêm kết quả</Button> : null}
            </>
          ) : null}
        </section>
      </div>
      <SourceDrawer anchorId={drawer} onClose={() => setDrawer(null)} title="Tài liệu nguồn" />
    </div>
  );
}
