"use client";
/**
 * S08 Kho từ khoá và nhu cầu (docs/spec/ui/SEO_08.jpg). Bảng từ khoá theo website + locale, lọc trên URL, sort,
 * phân trang cursor; volume là ước tính có nguồn/quốc gia/kỳ/khoảng, thiếu là N/A (không phải 0 nhu cầu).
 * Hành động: nhập CSV (xem trước), tìm từ khoá mở rộng (giữ chỗ ngân sách), gắn nhãn, đưa vào cụm, xuất CSV.
 * Bố cục TAKI ONE J02 (components/j02-layout.tsx): hero + tab, KPI, chip cụm, bảng, bản đồ chủ đề, tiến độ theo cụm.
 */
import * as React from "react";
import { Download, FolderInput, Search, SlidersHorizontal, Tag, Upload } from "lucide-react";
import { Button, Card, DataTable, EmptyState, HBarCompare, Input, Notice, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ClusterChips, ClusterProgress, J02Hero, J02Kpis, PillarMap, j02Columns } from "@/components/j02-layout";
import type { ClusterList } from "@/components/g2-clusters";
import { BulkDialog, ImportDialog, KeywordDrawer, ResearchDialog, keywordColumns, type Keyword, type KeywordList } from "@/components/g2-keywords";
import { FilterSelect, INTENT_LABEL, KW_STATUS_LABEL, SiteSelect } from "@/components/g2-shared";
import { api, qs, useApi, useUrlState } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

const DEFAULTS = { site_id: "", locale: "", intent: "", brand: "", cluster_id: "", status: "", volume: "", label: "", q: "", sort: "-volume_point", id: "" };

export default function KeywordsPage() {
  const { can } = useSession();
  const [f, setF] = useUrlState(DEFAULTS);
  const [cursors, setCursors] = React.useState<string[]>([]);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [dialog, setDialog] = React.useState<null | "import" | "research" | "label" | "cluster">(null);
  const [search, setSearch] = React.useState(f.q);
  const [detail, setDetail] = React.useState<Keyword | null>(null);
  const filters = { site_id: f.site_id, locale: f.locale, intent: f.intent, brand: f.brand, cluster_id: f.cluster_id, status: f.status, volume: f.volume, label: f.label, q: f.q, sort: f.sort };
  const cursor = cursors.at(-1) ?? null;
  const state = useApi<KeywordList>(`/keywords${qs({ ...filters, cursor, limit: 25 })}`);
  const clusters = useApi<ClusterList>(`/clusters${qs({ site_id: f.site_id, locale: f.locale })}`);
  const opps = useApi<{ summary: { open: number; needs_review: number } }>(can("opportunity.read") ? `/opportunities${qs({ site_id: f.site_id })}` : null);
  const [moreFilters, setMoreFilters] = React.useState(false);
  const filterKey = JSON.stringify(filters);
  React.useEffect(() => { setSelected([]); setCursors([]); }, [filterKey]);
  const setFilter = (patch: Record<string, string | null>) => setF(patch);
  React.useEffect(() => {
    const t = setTimeout(() => { if (search !== f.q) setFilter({ q: search || null }); }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  // Deep link ?id= mở ngăn chi tiết (kể cả khi từ khoá không nằm trong trang hiện tại)
  React.useEffect(() => {
    if (!f.id) { setDetail(null); return; }
    const inPage = state.data?.items.find((k) => k.id === f.id);
    if (inPage) { setDetail(inPage); return; }
    api.get<Keyword>(`/keywords/${f.id}`).then((r) => setDetail(r.data)).catch(() => setDetail(null));
  }, [f.id, state.data]);

  const canManage = can("keyword.manage");
  const canExport = canManage || can("report.manage");
  const d = state.data;
  const selRows = d ? d.items.filter((k) => selected.includes(k.id)) : [];
  const exportHref = `/api/v1/keywords/export.csv${qs(filters)}`;

  return (
    <div className="space-y-5">
      <J02Hero domain={state.data?.site.domain ?? null} actions={
          <>
            <Button icon={<Upload className="h-4 w-4" />} onClick={() => setDialog("import")} disabledReason={canManage ? (d ? null : "Đang tải dữ liệu") : "Cần quyền quản lý từ khoá"}>Nhập CSV</Button>
            <Button variant="primary" icon={<Search className="h-4 w-4" />} onClick={() => setDialog("research")} disabledReason={canManage ? (d ? null : "Đang tải dữ liệu") : "Cần quyền quản lý từ khoá"}>Tìm từ khóa</Button>
            <Button icon={<Tag className="h-4 w-4" />} onClick={() => setDialog("label")} disabledReason={!canManage ? "Cần quyền quản lý từ khoá" : selected.length ? null : "Chọn từ khoá trong bảng trước"}>Gắn nhãn{selected.length ? ` (${selected.length})` : ""}</Button>
            <Button icon={<FolderInput className="h-4 w-4" />} onClick={() => setDialog("cluster")} disabledReason={!canManage ? "Cần quyền quản lý từ khoá" : selected.length ? null : "Chọn từ khoá trong bảng trước"}>Đưa vào cụm</Button>
            <a href={canExport ? exportHref : undefined} aria-disabled={!canExport} onClick={(e) => { if (!canExport) e.preventDefault(); }}>
              <Button icon={<Download className="h-4 w-4" />} disabledReason={canExport ? null : "Cần quyền quản lý từ khoá hoặc báo cáo để xuất dữ liệu"}>Xuất CSV</Button>
            </a>
          </>
        } />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Cập nhật gần nhất" />
      <ApiState state={state}>
        {(data) => {
          const intents = Object.entries(data.summary.by_intent);
          return (
            <>
              <J02Kpis data={data} clusters={clusters.data} opps={opps.data?.summary ?? null} />
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(340px,0.6fr)]">
                <div className="min-w-0 space-y-5">
                  <ClusterChips clusters={data.facets.clusters} active={f.cluster_id} onPick={(id) => setFilter({ cluster_id: id || null })} counts={Object.fromEntries((clusters.data?.clusters ?? []).map((c) => [c.id, c.keyword_count]))} />
                  <Card
                    title={`Danh sách từ khóa (${number(data.summary.filtered)})`}
                    subtitle="Volume và độ khó là ước tính của nhà cung cấp; thứ hạng lấy từ GSC. Bấm một dòng để xem chi tiết."
                  >
                    <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(200px,1.4fr)_repeat(3,minmax(0,1fr))_auto] xl:items-end">
                      <div><label htmlFor="kw-q" className="mb-1 block text-xs font-semibold text-navy">Tìm từ khóa</label><Input id="kw-q" placeholder="Tìm từ khóa, chủ đề…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
                      <FilterSelect label="Cụm chủ đề" value={f.cluster_id} onChange={(v) => setFilter({ cluster_id: v || null })} options={[...data.facets.clusters.map((c) => ({ value: c.id, label: `${c.name} (${c.locale})` })), { value: "none", label: "Chưa vào cụm" }]} />
                      <FilterSelect label="Ý định" value={f.intent} onChange={(v) => setFilter({ intent: v || null })} options={[...data.facets.intents.map((i) => ({ value: i, label: INTENT_LABEL[i] ?? i })), { value: "none", label: "Chưa phân loại" }]} />
                      <FilterSelect label="Trạng thái" value={f.status} onChange={(v) => setFilter({ status: v || null })} options={data.facets.statuses.map((s) => ({ value: s, label: KW_STATUS_LABEL[s] ?? s }))} />
                      <Button icon={<SlidersHorizontal className="h-4 w-4" />} onClick={() => setMoreFilters((v) => !v)} aria-expanded={moreFilters}>Bộ lọc khác</Button>
                    </div>
                    {moreFilters ? (
                      <div className="mb-3 rounded-2xl bg-[#f5f8fe] p-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                          <SiteSelect value={f.site_id} onChange={(v) => setFilter({ site_id: v || null, cluster_id: null, id: null })} />
                          <FilterSelect label="Locale" value={f.locale} onChange={(v) => setFilter({ locale: v || null })} options={data.facets.locales.map((l) => ({ value: l, label: l }))} />
                          <FilterSelect label="Loại từ khoá" value={f.brand} onChange={(v) => setFilter({ brand: v || null })} options={[{ value: "brand", label: "Brand" }, { value: "non_brand", label: "Non-brand" }]} allLabel="Brand và non-brand" />
                          <FilterSelect label="Volume" value={f.volume} onChange={(v) => setFilter({ volume: v || null })} options={[{ value: "has", label: "Có volume" }, { value: "none", label: "Không có volume (N/A)" }]} />
                          <FilterSelect label="Nhãn" value={f.label} onChange={(v) => setFilter({ label: v || null })} options={data.facets.labels.map((l) => ({ value: l, label: l }))} />
                        </div>
                      </div>
                    ) : null}
                    {selected.length ? <p className="mb-2 text-sm text-navy">Đã chọn {selected.length} từ khoá trong trang này</p> : null}
                <DataTable<Keyword>
                  caption="Danh sách từ khoá"
                  rows={data.items}
                  rowKey={(k) => k.id}
                  columns={j02Columns(keywordColumns((k) => setFilter({ id: k.id })))}
                  sort={f.sort}
                  onSortChange={(s) => setFilter({ sort: s })}
                  selectable={canManage}
                  selected={selected}
                  onSelectedChange={setSelected}
                  onRowClick={(k) => setFilter({ id: k.id })}
                  empty={<EmptyState title="Không có từ khoá trong bộ lọc" description="Đổi bộ lọc, nhập CSV hoặc chạy tìm từ khoá mở rộng." />}
                  mobileCard={(k) => (
                    <div className="space-y-1">
                      <p className="font-semibold text-navy">{k.text}</p>
                      <p className="text-xs text-muted">{k.locale} · {k.intent ? INTENT_LABEL[k.intent] : "Chưa phân loại"} · Volume {k.volume.available ? number(k.volume.point ?? k.volume.low) : "N/A"} · {k.cluster?.name ?? "Chưa vào cụm"}</p>
                      <StatusBadge tone={k.status === "active" ? "success" : k.status === "review" ? "warning" : "neutral"}>{KW_STATUS_LABEL[k.status] ?? k.status}</StatusBadge>
                    </div>
                  )}
                  footer={{ total: state.page?.total ?? null, nextCursor: state.page?.next_cursor ?? null, hasPrev: cursors.length > 0, onNext: () => state.page?.next_cursor && setCursors((c) => [...c, state.page!.next_cursor!]), onPrev: () => setCursors((c) => c.slice(0, -1)), source: "Keyword provider (mock) + GSC + nhập tay", asOf: state.meta?.data_through ?? null }}
                />
                  </Card>
                  <Card title="Lần tìm từ khoá gần đây" subtitle="Mỗi lần chạy giữ chỗ ngân sách 'keyword', settle theo số gợi ý thật, lỗi provider được hoàn">
                    {data.research.runs.length ? (
                      <ul className="divide-y divide-border text-sm">
                        {data.research.runs.map((r) => (
                          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                            <span><span className="font-semibold text-navy">{(r.params.seeds ?? []).join(", ")}</span> <span className="text-xs text-muted">{r.params.locale} · {dateTime(r.created_at)}</span></span>
                            <span className="flex items-center gap-2 text-xs">
                              {r.state === "done" ? <StatusBadge tone="success">{r.result?.suggestions ?? 0} gợi ý · {r.result?.created ?? 0} mới</StatusBadge> : <StatusBadge tone="danger">{r.error ?? r.state}</StatusBadge>}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : <EmptyState title="Chưa chạy tìm từ khoá" />}
                  </Card>

                </div>
                <div className="min-w-0 space-y-5">
                  <PillarMap state={clusters} domain={data.site.domain} onPick={(id) => setFilter({ cluster_id: id })} />
                  <ClusterProgress state={clusters} />
                <Card title="Nhu cầu theo intent" subtitle="Ước tính từ nhà cung cấp · minh hoạ">
                  {intents.length ? (
                    <HBarCompare rows={intents.map(([k, v]) => ({ label: `${INTENT_LABEL[k] ?? "Chưa phân loại"} · ${v.count} từ khoá${v.na ? `, ${v.na} N/A` : ""}`, values: [{ key: "vol", label: "Volume", value: v.volume, color: "#0176D3" }] }))} format={(v) => number(v)} summary={`Tổng volume ước tính theo intent: ${intents.map(([k, v]) => `${INTENT_LABEL[k] ?? k} ${v.volume}`).join(", ")}; từ khoá N/A không cộng vào tổng`} />
                  ) : <EmptyState title="Không có từ khoá trong bộ lọc" />}
                  <p className="mt-3 text-xs text-muted">Chuỗi nhu cầu theo tháng: N/A (provider minh hoạ chưa trả dữ liệu theo mùa).</p>
                </Card>
                </div>
              </div>

              <Notice tone="info">Volume, difficulty là ước tính theo nhà cung cấp, không là số Google xác nhận. Cùng chữ khác locale là hai từ khoá riêng.</Notice>

              <ImportDialog open={dialog === "import"} onClose={() => setDialog(null)} siteId={data.site.id} defaultLocale={f.locale || data.site.default_locale} onDone={state.reload} />
              <ResearchDialog open={dialog === "research"} onClose={() => setDialog(null)} siteId={data.site.id} defaultLocale={f.locale || data.site.default_locale} research={data.research} onDone={state.reload} />
              <BulkDialog mode={dialog === "cluster" ? "cluster" : "label"} open={dialog === "label" || dialog === "cluster"} onClose={() => setDialog(null)} rows={selRows} clusters={data.facets.clusters} labels={data.facets.labels} onDone={() => { setSelected([]); state.reload(); }} />
              <KeywordDrawer keyword={detail} onClose={() => setFilter({ id: null })} canManage={canManage} clusters={data.facets.clusters} onSaved={(k) => { setDetail(k); state.reload(); }} />
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
