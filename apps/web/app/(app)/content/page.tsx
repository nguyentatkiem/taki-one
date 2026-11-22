"use client";
/**
 * S20 Kho nội dung và vòng đời URL (/content) · nhóm G3 (docs/spec/ui/SEO_20.jpg).
 * Bảng nội dung theo site: trạng thái vòng đời, URL, tác giả, revision hiện tại/đã duyệt/đã đăng, xác minh lúc nào,
 * clicks GSC cấp trang (thiếu dữ liệu = N/A, không phải 0). Batch phải xem trước URL và tác động trước khi áp dụng.
 * Archived là lưu trữ nội bộ, không xoá trang trên website. Không xoá chỉ vì 0 clicks.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, Download, GitMerge, RefreshCw } from "lucide-react";
import { Button, Card, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, cn, useToast, type Column } from "@taki/design-system";
import { CONTENT_STATES } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CONTENT_TYPE_LABEL, INTENT_LABEL, ProblemNotice } from "@/components/g3-shared";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Row {
  id: string; site_id: string; title: string; slug: string; locale: string; target_url: string; content_type: string; state: string; author_display: string | null; quality_score: number | null; last_published_at: string | null; last_verified_at: string | null; refresh_reason: string | null; updated_at: string; version: number; brief_id: string | null;
  current_no: number | null; approved_no: number | null; published_no: number | null; cluster_name: string | null; keyword: string | null; intent: string | null; expert_name: string | null;
  url_id: string | null; http_status: number | null; indexability: string | null; index_state: string | null; declared_canonical: string | null; google_canonical: string | null; lineage_from_url: string | null;
  clicks: number | null; clicks_prev: number | null; clicks_reason_null: string | null; bucket: string;
}
interface ListData { items: Row[]; counts: Record<string, number>; total: number; sites: { id: string; domain: string }[]; period: { start: string; end: string } }
interface Preview { action: string; items: { id: string; title: string; url: string; state: string; allowed: boolean; reason: string | null; impact: string }[]; allowed: number; blocked: number; preview_hash: string }

const BUCKET_LABEL: Record<string, string> = { published: "Đã đăng", needs_review: "Cần duyệt", decaying: "Cần làm mới", draft: "Nháp", approved: "Đã duyệt, chờ đăng", archived: "Lưu trữ nội bộ" };

export default function ContentInventoryPage() {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ bucket: "", state: "", locale: "", type: "", q: "", site_id: "", sort: "-updated_at" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [history, setHistory] = React.useState<string[]>([]);
  const [search, setSearch] = React.useState(f.q);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [open, setOpen] = React.useState<Row | null>(null);
  const [batch, setBatch] = React.useState<{ action: "refresh_candidate" | "archived"; preview: Preview | null; error: ApiError | null } | null>(null);
  const [reason, setReason] = React.useState("");
  const query = qs({ bucket: f.bucket, state: f.state, locale: f.locale, type: f.type, q: f.q, site_id: f.site_id, sort: f.sort, cursor, limit: 25 });
  const state = useApi<ListData>(`/content${query}`);
  const filterKey = JSON.stringify([f.bucket, f.state, f.locale, f.type, f.q, f.site_id, f.sort]);
  React.useEffect(() => { setSelected([]); setCursor(null); setHistory([]); }, [filterKey]);
  const canBatch = can("content.edit") || can("brief.manage") || can("review.decide");

  const openPreview = async (action: "refresh_candidate" | "archived") => {
    setReason("");
    setBatch({ action, preview: null, error: null });
    try {
      const r = await api.post<Preview>("/content-batch-previews", { action, content_ids: selected });
      setBatch({ action, preview: r.data, error: null });
    } catch (e) {
      setBatch({ action, preview: null, error: e as ApiError });
    }
  };
  const apply = useAction(async (key) => {
    const b = batch!;
    const r = await api.post<{ applied: number; skipped: number; status: string }>("/content-batch", { action: b.action, content_ids: selected, preview_hash: b.preview!.preview_hash, reason: reason.trim() }, key);
    toast.push({ tone: r.data.status === "succeeded" ? "success" : "warning", title: `Áp dụng ${r.data.applied}/${r.data.applied + r.data.skipped} nội dung`, detail: r.data.skipped ? `${r.data.skipped} mục bỏ qua vì không chuyển trạng thái được` : undefined });
    setBatch(null);
    setSelected([]);
    state.reload();
    return r;
  });

  const columns: Column<Row>[] = [
    { key: "title", header: "Nội dung", sticky: true, sortable: true, cell: (r) => <div className="min-w-[220px]"><Link href={`/content/${r.id}/edit`} onClick={(e) => e.stopPropagation()} className="font-semibold text-primary hover:underline">{r.title}</Link><p className="truncate text-xs text-muted">{r.target_url.replace(/^https?:\/\/[^/]+/, "")}</p></div> },
    { key: "content_type", header: "Loại", cell: (r) => CONTENT_TYPE_LABEL[r.content_type] ?? r.content_type },
    { key: "intent", header: "Ý định", hideable: true, cell: (r) => (r.intent ? INTENT_LABEL[r.intent] ?? r.intent : <span className="text-muted">N/A</span>) },
    { key: "state", header: "Trạng thái", sortable: true, cell: (r) => <StateBadge state={r.state} /> },
    { key: "revs", header: "Rev hiện tại / duyệt / đăng", hideable: true, cell: (r) => <span className="tabular-nums">{r.current_no ?? "N/A"} / {r.approved_no ?? "N/A"} / {r.published_no ?? "N/A"}</span> },
    { key: "author", header: "Tác giả", hideable: true, cell: (r) => r.author_display ?? <span className="text-danger">Thiếu tác giả</span> },
    { key: "clicks", header: "Clicks 28 ngày", align: "right", sortable: true, cell: (r) => (r.clicks === null ? <span className="text-muted" title={r.clicks_reason_null ?? undefined}>N/A</span> : <span title={r.clicks_prev !== null ? `Kỳ trước ${number(r.clicks_prev)}` : undefined}>{number(r.clicks)}</span>) },
    { key: "last_verified_at", header: "Xác minh đăng", sortable: true, hideable: true, cell: (r) => (r.last_verified_at ? dateTime(r.last_verified_at) : <span className="text-muted">Chưa</span>) },
    { key: "cluster", header: "Cụm", hideable: true, defaultHidden: true, cell: (r) => r.cluster_name ?? "N/A" },
    { key: "quality_score", header: "Điểm nội bộ", align: "right", sortable: true, hideable: true, cell: (r) => r.quality_score ?? "N/A" },
    { key: "http", header: "URL", hideable: true, cell: (r) => (r.url_id ? <span className={cn("text-xs", r.http_status && r.http_status !== 200 ? "text-danger" : "text-muted")}>{r.http_status ?? "Chưa crawl"} · {r.indexability}</span> : <span className="text-xs text-muted">Chưa có trong kho URL</span>) },
    { key: "updated_at", header: "Cập nhật", sortable: true, hideable: true, cell: (r) => dateTime(r.updated_at) }
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Kho nội dung và vòng đời URL"
        subtitle="Bài, trang sản phẩm và URL theo trạng thái vòng đời. Lưu trữ là nội bộ; không xoá trang chỉ vì ít clicks."
        actions={<a href={`/api/v1/content/export.csv${qs({ bucket: f.bucket, state: f.state, locale: f.locale, type: f.type, q: f.q, site_id: f.site_id })}`} aria-disabled={!can("content.read")}><Button icon={<Download className="h-4 w-4" />}>Xuất CSV theo bộ lọc</Button></a>}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      {state.data ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          {Object.entries(BUCKET_LABEL).map(([k, v]) => (
            <button key={k} type="button" onClick={() => setF({ bucket: f.bucket === k ? null : k, state: null })} aria-pressed={f.bucket === k} className={cn("rounded-lg border bg-surface px-4 py-3 text-left shadow-card transition-colors hover:border-primary", f.bucket === k ? "border-primary ring-2 ring-primary/20" : "border-border")}>
              <p className="text-xs text-muted">{v}</p>
              <p className="text-2xl font-extrabold text-navy tabular-nums">{state.data!.counts[k] ?? 0}</p>
            </button>
          ))}
        </div>
      ) : null}
      <Card>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <Field label="Trạng thái" htmlFor="ci-state"><Select id="ci-state" value={f.state} onChange={(e) => setF({ state: e.target.value || null, bucket: null })}><option value="">Tất cả</option>{CONTENT_STATES.map((s) => <option key={s} value={s}>{s}</option>)}</Select></Field>
          <Field label="Loại" htmlFor="ci-type"><Select id="ci-type" value={f.type} onChange={(e) => setF({ type: e.target.value || null })}><option value="">Tất cả</option>{Object.entries(CONTENT_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Ngôn ngữ" htmlFor="ci-locale"><Select id="ci-locale" value={f.locale} onChange={(e) => setF({ locale: e.target.value || null })}><option value="">Tất cả</option><option value="vi-VN">vi-VN</option><option value="en-US">en-US</option></Select></Field>
          <Field label="Website" htmlFor="ci-site"><Select id="ci-site" value={f.site_id} onChange={(e) => setF({ site_id: e.target.value || null })}><option value="">Tất cả website của dự án</option>{state.data?.sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select></Field>
          <form className="flex items-end gap-2 sm:col-span-2" onSubmit={(e) => { e.preventDefault(); setF({ q: search.trim() || null }); }}>
            <Field label="Tìm tiêu đề hoặc slug" htmlFor="ci-q" className="flex-1"><Input id="ci-q" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
            <Button type="submit">Lọc</Button>
          </form>
        </div>
      </Card>
      {selected.length ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary-soft px-4 py-2.5 text-sm" role="region" aria-label="Thao tác hàng loạt">
          <span className="font-semibold text-navy">Đã chọn {selected.length} nội dung (trên trang này)</span>
          <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} disabledReason={canBatch ? null : "Cần quyền sửa nội dung, quản lý brief hoặc duyệt"} onClick={() => openPreview("refresh_candidate")}>Đưa vào làm mới</Button>
          <Button size="sm" icon={<Archive className="h-4 w-4" />} disabledReason={canBatch ? null : "Cần quyền sửa nội dung, quản lý brief hoặc duyệt"} onClick={() => openPreview("archived")}>Lưu trữ nội bộ</Button>
          <Button size="sm" icon={<GitMerge className="h-4 w-4" />} disabledReason="Gộp cần mapping nội dung + changeset redirect được duyệt; chưa hỗ trợ ở màn này">Đề xuất gộp</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected([])}>Bỏ chọn</Button>
        </div>
      ) : null}
      <ApiState state={state}>
        {(d) => (
          <DataTable
            columns={columns}
            rows={d.items}
            rowKey={(r) => r.id}
            sort={f.sort}
            onSortChange={(s) => setF({ sort: s })}
            selectable
            selected={selected}
            onSelectedChange={setSelected}
            onRowClick={(r) => setOpen(r)}
            caption="Kho nội dung"
            empty={<EmptyState title="Không có nội dung trong bộ lọc" description="Bỏ bớt bộ lọc hoặc tạo nội dung từ một brief đã duyệt." action={<Link href="/briefs" className="text-sm font-semibold text-primary">Mở danh sách brief</Link>} />}
            footer={{ total: d.total, source: `GSC cấp trang ${d.period.start}..${d.period.end} · kho URL`, nextCursor: state.page?.next_cursor ?? null, hasPrev: history.length > 0, onNext: () => { if (state.page?.next_cursor) { setHistory((h) => [...h, cursor ?? ""]); setCursor(state.page.next_cursor); setSelected([]); } }, onPrev: () => { const h = [...history]; const prev = h.pop(); setHistory(h); setCursor(prev || null); setSelected([]); } }}
            mobileCard={(r) => (
              <div className="space-y-1">
                <p className="font-semibold text-navy">{r.title}</p>
                <p className="truncate text-xs text-muted">{r.target_url}</p>
                <div className="flex flex-wrap items-center gap-2 text-xs"><StateBadge state={r.state} /><span>Clicks: {r.clicks === null ? "N/A" : number(r.clicks)}</span></div>
              </div>
            )}
          />
        )}
      </ApiState>

      <Drawer open={Boolean(open)} onClose={() => setOpen(null)} title={open?.title ?? ""} footer={open ? <><Button onClick={() => setOpen(null)}>Đóng</Button><Button variant="primary" onClick={() => router.push(`/content/${open.id}/edit`)}>Mở trình biên tập</Button></> : undefined}>
        {open ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2"><StateBadge state={open.state} /><StatusBadge tone="neutral">{CONTENT_TYPE_LABEL[open.content_type]}</StatusBadge><StatusBadge tone="neutral">{open.locale}</StatusBadge></div>
            {open.refresh_reason ? <Notice tone="warning" title="Lý do làm mới">{open.refresh_reason}</Notice> : null}
            <KeyValue items={[
              { label: "URL đích", value: <a href={open.target_url} target="_blank" rel="noreferrer noopener" className="break-all text-primary hover:underline">{open.target_url}</a> },
              { label: "Tác giả", value: open.author_display ?? "Thiếu" },
              { label: "Chuyên gia", value: open.expert_name ?? "Chưa giao" },
              { label: "Revision hiện tại / duyệt / đăng", value: `${open.current_no ?? "N/A"} / ${open.approved_no ?? "N/A"} / ${open.published_no ?? "N/A"}` },
              { label: "Xác minh đăng", value: open.last_verified_at ? dateTime(open.last_verified_at) : "Chưa xác minh" },
              { label: "Clicks 28 ngày", value: open.clicks === null ? `N/A (${open.clicks_reason_null})` : `${number(open.clicks)} (kỳ trước ${number(open.clicks_prev)})` },
              { label: "Từ khoá / cụm", value: `${open.keyword ?? "N/A"} / ${open.cluster_name ?? "N/A"}` }
            ]} />
            <div>
              <h3 className="mb-1 text-sm font-bold text-navy">Vòng đời URL</h3>
              {open.url_id ? (
                <KeyValue items={[
                  { label: "HTTP", value: open.http_status ?? "Chưa crawl" },
                  { label: "Indexability", value: open.indexability ?? "N/A" },
                  { label: "Trạng thái index", value: open.index_state ?? "N/A" },
                  { label: "Canonical khai báo", value: open.declared_canonical ?? "N/A" },
                  { label: "Canonical Google chọn", value: open.google_canonical ?? "N/A" },
                  { label: "URL cũ (lineage)", value: open.lineage_from_url ?? "Không có" }
                ]} />
              ) : <p className="text-sm text-muted">URL chưa có trong kho URL (chưa crawl hoặc chưa đăng).</p>}
            </div>
            <div className="flex flex-wrap gap-2 text-sm">
              {open.brief_id ? <Link href={`/briefs/${open.brief_id}`} className="text-primary hover:underline">Mở brief</Link> : null}
              <Link href={`/reviews/${open.id}`} className="text-primary hover:underline">Kiểm duyệt</Link>
              <Link href="/refresh" className="text-primary hover:underline">Phân tích suy giảm</Link>
            </div>
          </div>
        ) : null}
      </Drawer>

      <Modal open={Boolean(batch)} onClose={() => setBatch(null)} size="lg" title={batch?.action === "archived" ? "Xem trước: lưu trữ nội bộ" : "Xem trước: đưa vào danh sách làm mới"} footer={<>
        <Button onClick={() => setBatch(null)}>Huỷ</Button>
        <Button variant={batch?.action === "archived" ? "warning" : "primary"} loading={apply.pending} disabledReason={!batch?.preview ? "Đang xem trước" : batch.preview.allowed === 0 ? "Không mục nào chuyển được" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null} onClick={() => apply.run()}>Áp dụng cho {batch?.preview?.allowed ?? 0} mục</Button>
      </>}>
        {batch ? (
          <div className="space-y-3">
            <ProblemNotice error={batch.error ?? apply.error} />
            {batch.action === "archived" ? <Notice tone="warning">Lưu trữ là trạng thái nội bộ: trang trên website giữ nguyên. Gỡ trang khỏi website là quy trình khác cần quyền và changeset.</Notice> : <Notice tone="info">Đưa vào danh sách làm mới không tự viết lại hay xuất bản.</Notice>}
            {batch.preview ? (
              <>
                <p className="text-sm"><b>{batch.preview.allowed}</b> mục áp dụng được, <b>{batch.preview.blocked}</b> mục bị bỏ qua.</p>
                <ul className="max-h-72 space-y-1.5 overflow-y-auto">
                  {batch.preview.items.map((i) => (
                    <li key={i.id} className={cn("rounded-md border px-3 py-2 text-sm", i.allowed ? "border-border" : "border-danger/30 bg-danger-soft/40")}>
                      <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-navy">{i.title}</span><StateBadge state={i.state} /></div>
                      <p className="break-all text-xs text-muted">{i.url}</p>
                      <p className={cn("text-xs", i.allowed ? "text-muted" : "text-danger")}>{i.allowed ? i.impact : i.reason}</p>
                    </li>
                  ))}
                </ul>
                <Field label="Lý do" required htmlFor="ci-reason"><Textarea id="ci-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              </>
            ) : !batch.error ? <p className="text-sm text-muted">Đang tính tác động…</p> : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
