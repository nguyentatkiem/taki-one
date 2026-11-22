"use client";
/**
 * S16 Xưởng nội dung (UI_16). Thư viện mẫu dạng lưới (thumbnail dựng bằng CSS/SVG), bộ lọc hook/thông điệp/sản phẩm/
 * trạng thái/định dạng trên URL, số liệu hiệu quả, panel AI Brief (chỉ claim đã xác minh), tải tài sản (không tự duyệt),
 * so sánh biến thể và gửi duyệt.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpDown, BarChart3, ClipboardCheck, FileText, GitCompare, LayoutGrid, Lightbulb, List, Megaphone, MessageSquare, Package, RefreshCw, Send, Sparkles, Target, Upload } from "lucide-react";
import { Button, Card, Checkbox, DataTable, EmptyState, Field, HBarCompare, Input, Modal, Notice, PlatformIcon, Select, StatusBadge, Tabs, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";
import { CreativeStatusBadge, CreativeThumb, FormatIcon, fileToBase64, fmtDuration, type CreativeItem } from "@/components/groupF";

interface Facet { value: string; count: number; label?: string }
interface ListData {
  items: CreativeItem[];
  counts: Record<string, number>;
  facets: { hooks: Facet[]; messages: Facet[]; formats: Facet[]; statuses: Facet[]; products: { id: string; name: string }[]; offers: { id: string; name: string; product_id: string; usable: boolean; note: string }[] };
  hook_performance: { period: string; period_label: string; source: string; items: { hook: string; impressions: number; link_clicks: number; spend_minor: string; ctr: number | null; creatives: string[] }[] };
  can_edit: boolean;
  can_approve: boolean;
}
interface Idea { key: string; angle: string; hook: string; headline: string; body: string; cta: string; script: string[]; claim_ids: string[]; offer_id: string | null; needs_verification: string[] }
interface BriefResult { id: string; product_id: string; product_name: string; ideas: Idea[]; used_claim_ids: string[]; excluded: { id: string; reason: string }[]; warnings: string[]; offer_used: string | null; mode_label: string }
interface BriefRow { id: string; product_id: string; product_name: string; audience: string; objective: string; pain_point: string | null; offer_name: string | null; evidence: { id: string; subject: string; value: string }[]; ideas: Idea[]; excluded: { id: string; reason: string }[]; warnings: string[]; created_by_name: string | null; created_at: string }

const OBJECTIVES = ["Tăng đăng ký tư vấn", "Tăng lead đạt", "Giới thiệu chương trình", "Nhắc lại ưu đãi"];
const AUDIENCES = ["Chủ doanh nghiệp SME 30-50 tuổi", "Quản lý vận hành doanh nghiệp", "Chủ doanh nghiệp đã truy cập trang đích"];
const TABS = [
  { key: "library", label: "Thư viện ảnh video" },
  { key: "briefs", label: "Ý tưởng & brief" },
  { key: "review", label: "Duyệt nội dung" }
];

function assetLine(c: CreativeItem): string {
  if (!c.asset) return c.format === "text" ? "Văn bản · không có tài sản" : "Chưa gắn tài sản";
  if (c.asset.kind === "video") return `Video · ${fmtDuration(c.asset.duration_s)}${c.asset.width ? ` · ${c.asset.width} × ${c.asset.height}` : ""}`;
  return `Ảnh${c.asset.width ? ` · ${c.asset.width} × ${c.asset.height}` : ""}`;
}

export default function CreativesPage() {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ tab: "library", hook: "", message: "", product: "", status: "", format: "", sort: "", view: "grid" });
  const state = useApi<ListData>(`/creatives${qs({ hook: f.hook, message: f.message, product: f.product, status: f.status, format: f.format, sort: f.sort, limit: 60 })}`);
  const briefs = useApi<{ items: BriefRow[]; can_create: boolean }>(f.tab === "briefs" ? "/creative-briefs" : null);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [upload, setUpload] = React.useState(false);
  const [compare, setCompare] = React.useState(false);
  const briefRef = React.useRef<HTMLSelectElement | null>(null);
  React.useEffect(() => setSelected([]), [f.hook, f.message, f.product, f.status, f.format]);
  const editDenied = can("creative.edit") ? null : "Bạn không có quyền soạn nội dung (creative.edit)";
  const items = state.data?.items ?? [];
  const sel = items.filter((i) => selected.includes(i.id));
  const compareRows = sel.length ? sel : items.filter((i) => i.metrics.has_data).slice(0, 3);
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= 4 ? s : [...s, id]));

  const submitMany = useAction(async (key: string, rows: CreativeItem[]) => {
    const out: { id: string; ok: boolean; msg: string }[] = [];
    let i = 0;
    for (const r of rows) {
      try {
        const res = await api.post<{ blocking: unknown[] }>(`/creatives/${r.id}/submit`, { version_no: r.current_version }, `${key}-${i++}`);
        out.push({ id: r.id, ok: true, msg: res.data.blocking.length ? `${res.data.blocking.length} lỗi chặn cần sửa trước khi duyệt` : "Đã gửi duyệt" });
      } catch (e) {
        out.push({ id: r.id, ok: false, msg: (e as Error).message });
      }
    }
    return out;
  });
  const drafts = sel.filter((s) => s.status === "draft");

  return (
    <>
      <PageHeader
        title="Xưởng nội dung"
        subtitle="Thư viện ảnh, video và sản xuất nội dung quảng cáo với AI."
        actions={
          <>
            <Button icon={<Lightbulb className="h-4 w-4" />} disabledReason={editDenied} onClick={() => { setF({ tab: "library" }); setTimeout(() => briefRef.current?.focus(), 50); }}>Tạo ý tưởng</Button>
            <Button icon={<FileText className="h-4 w-4" />} onClick={() => setF({ tab: "briefs" })}>Tạo brief</Button>
            <Button variant="primary" icon={<Upload className="h-4 w-4" />} disabledReason={editDenied} onClick={() => setUpload(true)}>Tải tài sản</Button>
          </>
        }
      />
      <Tabs className="mb-4" tabs={TABS.map((t) => ({ key: t.key, label: t.label, badge: t.key === "review" && state.data?.counts.in_review ? <span className="rounded-full bg-primary-soft px-1.5 text-xs text-primary">{state.data.counts.in_review}</span> : null }))} value={f.tab} onChange={(v) => setF({ tab: v })} />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <div className="mt-3 grid grid-cols-1 gap-5 xl:grid-cols-4">
        <div className="min-w-0 space-y-5 xl:col-span-3">
          {f.tab === "library" ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                {[
                  { k: "hook", label: "Hook", icon: <Target className="h-5 w-5" />, all: "Tất cả hook", opts: (state.data?.facets.hooks ?? []).map((h) => ({ v: h.value, l: `${h.value} (${h.count})` })) },
                  { k: "message", label: "Thông điệp", icon: <MessageSquare className="h-5 w-5" />, all: "Tất cả thông điệp", opts: (state.data?.facets.messages ?? []).map((h) => ({ v: h.value, l: `${h.value} (${h.count})` })) },
                  { k: "product", label: "Sản phẩm", icon: <Package className="h-5 w-5" />, all: "Tất cả sản phẩm", opts: (state.data?.facets.products ?? []).map((p) => ({ v: p.id, l: p.name })) },
                  { k: "status", label: "Trạng thái", icon: <ClipboardCheck className="h-5 w-5" />, all: "Tất cả trạng thái", opts: (state.data?.facets.statuses ?? []).map((s) => ({ v: s.value, l: `${s.label} (${s.count})` })) },
                  { k: "format", label: "Định dạng", icon: <LayoutGrid className="h-5 w-5" />, all: "Tất cả định dạng", opts: [{ v: "image", l: "Ảnh" }, { v: "video", l: "Video" }, { v: "text", l: "Văn bản" }] }
                ].map((x) => (
                  <div key={x.k} className="flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 shadow-card">
                    <span className="text-muted">{x.icon}</span>
                    <div className="min-w-0 flex-1">
                      <label htmlFor={`flt-${x.k}`} className="block text-xs font-semibold text-navy">{x.label}</label>
                      <Select id={`flt-${x.k}`} className="mt-0.5 h-8 text-[13px]" value={(f as Record<string, string>)[x.k]} onChange={(e) => setF({ [x.k]: e.target.value })}>
                        <option value="">{x.all}</option>
                        {x.opts.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                      </Select>
                    </div>
                  </div>
                ))}
              </div>
              <Card
                title={<>Thư viện ảnh video <span className="font-normal text-muted">({items.length} mẫu)</span></>}
                actions={
                  <>
                    <label htmlFor="sort" className="sr-only">Sắp xếp</label>
                    <div className="relative">
                      <ArrowUpDown className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                      <Select id="sort" className="h-9 w-48 pl-8 text-[13px]" value={f.sort} onChange={(e) => setF({ sort: e.target.value })}>
                        <option value="">Sắp xếp: Mới nhất</option>
                        <option value="-ctr_sort">CTR cao nhất</option>
                        <option value="-leads_sort">Lead đạt nhiều nhất</option>
                        <option value="name">Tên A-Z</option>
                      </Select>
                    </div>
                    <div className="inline-flex rounded-md border border-border-strong" role="group" aria-label="Kiểu hiển thị">
                      <button type="button" aria-pressed={f.view !== "list"} onClick={() => setF({ view: "grid" })} className={`rounded-l-md px-2.5 py-1.5 ${f.view !== "list" ? "bg-primary text-white" : "text-muted"}`} aria-label="Dạng lưới"><LayoutGrid className="h-4 w-4" /></button>
                      <button type="button" aria-pressed={f.view === "list"} onClick={() => setF({ view: "list" })} className={`rounded-r-md px-2.5 py-1.5 ${f.view === "list" ? "bg-primary text-white" : "text-muted"}`} aria-label="Dạng danh sách"><List className="h-4 w-4" /></button>
                    </div>
                  </>
                }
              >
                <ApiState state={state} skeletonRows={8}>
                  {(d) =>
                    d.items.length === 0 ? (
                      <EmptyState title="Không có mẫu phù hợp bộ lọc" description="Bỏ bớt bộ lọc hoặc tạo ý tưởng mới từ panel AI Brief." action={<Button onClick={() => setF({ hook: "", message: "", product: "", status: "", format: "" })}>Xoá bộ lọc</Button>} />
                    ) : f.view === "list" ? (
                      <CreativeTable rows={d.items} selected={selected} onSelected={setSelected} onOpen={(id) => router.push(`/creatives/${id}`)} />
                    ) : (
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-3">
                        {d.items.map((c) => (
                          <article key={c.id} className="group overflow-hidden rounded-lg border border-border bg-surface transition-shadow hover:shadow-md">
                            <Link href={`/creatives/${c.id}`} className="block focus-visible:outline-2 focus-visible:outline-primary" aria-label={`Mở mẫu ${c.name}`}>
                              <CreativeThumb style={c.thumbnail_style} format={c.format} durationS={c.asset?.duration_s} status={c.status} statusLabel={c.status_label} />
                            </Link>
                            <div className="space-y-1.5 p-3">
                              <div className="flex items-start justify-between gap-2">
                                <Link href={`/creatives/${c.id}`} className="line-clamp-1 font-semibold text-navy hover:text-primary">{c.name}</Link>
                                <input type="checkbox" checked={selected.includes(c.id)} onChange={() => toggle(c.id)} aria-label={`Chọn ${c.name} để so sánh`} className="mt-1 h-4 w-4 accent-[var(--color-primary)]" />
                              </div>
                              <p className="flex items-center gap-1.5 text-xs text-muted"><FormatIcon format={c.format} />{c.asset?.name ?? c.format_label} · {assetLine(c)}</p>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {c.platforms.map((p) => <PlatformIcon key={p} provider={p} size={14} />)}
                                {c.hook_tag ? <StatusBadge tone="neutral" icon={false}>{c.hook_tag}</StatusBadge> : null}
                                <span className="text-[11px] text-muted">v{c.current_version}{c.approved_version && c.approved_version !== c.current_version ? ` · bản duyệt v${c.approved_version}` : ""}</span>
                              </div>
                              <p className="text-xs text-text">{c.metrics.has_data ? <>CTR <b>{percent(c.metrics.ctr, 2)}</b> · Lead đạt <b>{number(c.metrics.qualified_leads)}</b> · Chi phí lead đạt <b>{money(c.metrics.cost_per_qualified_lead_minor)}</b></> : <span className="text-muted">Chưa có số liệu chạy</span>}</p>
                            </div>
                          </article>
                        ))}
                      </div>
                    )
                  }
                </ApiState>
              </Card>
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <Card title={<>Hiệu quả nhóm nội dung <span className="font-normal text-muted">({state.data?.hook_performance.period_label ?? "..."})</span></>} icon={<BarChart3 className="h-5 w-5" />} subtitle={state.data ? `Nguồn: ${state.data.hook_performance.source}` : undefined}>
                  {state.data?.hook_performance.items.length ? (
                    <HBarCompare
                      rows={state.data.hook_performance.items.map((h) => ({ label: <>Hook: {h.hook} <span className="font-normal text-muted">· CTR {percent(h.ctr, 2)}</span></>, values: [{ key: "i", label: "Hiển thị", value: h.impressions, color: "#0176D3" }, { key: "c", label: "Click", value: h.link_clicks, color: "#14B8C4" }] }))}
                      format={(v) => number(v)}
                      summary={`Lượt hiển thị và click liên kết theo nhóm hook trong ${state.data.hook_performance.period_label}`}
                    />
                  ) : <p className="text-sm text-muted">{state.loading ? "Đang tải..." : "Chưa có số liệu cấp mẫu trong kỳ."}</p>}
                </Card>
                <Card
                  title="So sánh biến thể"
                  icon={<GitCompare className="h-5 w-5" />}
                  subtitle={sel.length ? `${sel.length} mẫu đã chọn` : "Chọn tối đa 4 mẫu ở thư viện; mặc định 3 mẫu có số liệu"}
                >
                  <DataTable
                    dense
                    columns={[
                      { key: "n", header: "Biến thể", cell: (r: CreativeItem) => <span className="flex items-center gap-1.5"><FormatIcon format={r.format} className="text-muted" /><Link href={`/creatives/${r.id}`} className="font-medium text-navy hover:text-primary">{r.name}</Link></span> },
                      { key: "f", header: "Định dạng", cell: (r: CreativeItem) => r.format_label },
                      { key: "ctr", header: "CTR", align: "right", cell: (r: CreativeItem) => percent(r.metrics.ctr, 2) },
                      { key: "ql", header: "Lead đạt", align: "right", cell: (r: CreativeItem) => number(r.metrics.qualified_leads) },
                      { key: "cpl", header: "Chi phí lead đạt", align: "right", cell: (r: CreativeItem) => money(r.metrics.cost_per_qualified_lead_minor) },
                      { key: "s", header: "Trạng thái", cell: (r: CreativeItem) => <CreativeStatusBadge status={r.status} label={r.status_label} /> }
                    ] as Column<CreativeItem>[]}
                    rows={compareRows}
                    rowKey={(r) => r.id}
                    empty={<p className="py-4 text-center text-sm text-muted">Chưa có mẫu để so sánh.</p>}
                    footer={{ source: "Số liệu mẫu (creatives.metrics)", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                  />
                  <div className="mt-3 flex flex-wrap justify-end gap-2">
                    <Button icon={<GitCompare className="h-4 w-4" />} disabledReason={compareRows.length < 2 ? "Chọn ít nhất 2 mẫu" : null} onClick={() => setCompare(true)}>So sánh biến thể</Button>
                    <Button
                      variant="primary"
                      icon={<Send className="h-4 w-4" />}
                      loading={submitMany.pending}
                      disabledReason={editDenied ?? (drafts.length === 0 ? "Chọn ít nhất một mẫu ở trạng thái Bản nháp" : null)}
                      onClick={async () => {
                        const r = await submitMany.run(drafts);
                        if (r) {
                          r.forEach((x) => toast.push({ tone: x.ok ? "success" : "danger", title: `${items.find((i) => i.id === x.id)?.name ?? x.id}`, detail: x.msg }));
                          setSelected([]);
                          state.reload();
                        }
                      }}
                    >
                      Gửi duyệt{drafts.length ? ` (${drafts.length})` : ""}
                    </Button>
                  </div>
                </Card>
              </div>
            </>
          ) : f.tab === "briefs" ? (
            <ApiState state={briefs}>{(d) => <BriefList rows={d.items} canCreate={d.can_create} onCreated={(id) => router.push(`/creatives/${id}`)} />}</ApiState>
          ) : (
            <Card title="Mẫu chờ duyệt" icon={<ClipboardCheck className="h-5 w-5" />} subtitle="Người duyệt phải khác người tạo phiên bản; duyệt gắn với mã nội dung.">
              <ApiState state={state}>
                {(d) => {
                  const rows = d.items.filter((i) => i.status === "in_review");
                  return rows.length ? <CreativeTable rows={rows} selected={[]} onSelected={() => undefined} onOpen={(id) => router.push(`/creatives/${id}`)} /> : <EmptyState title="Không có mẫu chờ duyệt" description="Mẫu được gửi duyệt sẽ xuất hiện ở đây." />;
                }}
              </ApiState>
            </Card>
          )}
        </div>
        <BriefPanel data={state.data} selectRef={briefRef} editDenied={editDenied} onCreated={(id) => router.push(`/creatives/${id}`)} />
      </div>
      <UploadModal open={upload} onClose={() => setUpload(false)} onDone={() => state.reload()} />
      <Modal open={compare} onClose={() => setCompare(false)} title="So sánh biến thể" size="lg">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {compareRows.map((c) => (
            <div key={c.id} className="space-y-2 rounded-lg border border-border p-3">
              <CreativeThumb style={c.thumbnail_style} format={c.format} durationS={c.asset?.duration_s} compact />
              <p className="font-semibold text-navy">{c.name}</p>
              <p className="text-xs text-muted">{c.headline}</p>
              <dl className="grid grid-cols-2 gap-1 text-xs">
                <dt className="text-muted">CTR</dt><dd className="text-right font-semibold">{percent(c.metrics.ctr, 2)}</dd>
                <dt className="text-muted">Lead đạt</dt><dd className="text-right font-semibold">{number(c.metrics.qualified_leads)}</dd>
                <dt className="text-muted">Chi tiêu</dt><dd className="text-right font-semibold">{money(c.metrics.spend_minor)}</dd>
                <dt className="text-muted">Chi phí lead đạt</dt><dd className="text-right font-semibold">{money(c.metrics.cost_per_qualified_lead_minor)}</dd>
              </dl>
              <CreativeStatusBadge status={c.status} label={c.status_label} />
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">So sánh quan sát, không phải thử nghiệm ngẫu nhiên; khác biệt có thể do ngân sách, vị trí hoặc thời gian chạy. Dùng màn Thử nghiệm để kết luận.</p>
      </Modal>
    </>
  );
}

function CreativeTable({ rows, selected, onSelected, onOpen }: { rows: CreativeItem[]; selected: string[]; onSelected: (ids: string[]) => void; onOpen: (id: string) => void }) {
  const cols: Column<CreativeItem>[] = [
    { key: "name", header: "Mẫu", sticky: true, cell: (r) => <div className="flex min-w-[220px] items-center gap-3"><div className="w-24 shrink-0"><CreativeThumb style={r.thumbnail_style} format={r.format} compact /></div><div><p className="font-semibold text-navy">{r.name}</p><p className="text-xs text-muted">{r.headline}</p></div></div> },
    { key: "hook", header: "Hook / thông điệp", cell: (r) => <span className="text-xs">{r.hook_tag ?? "N/A"} · {r.message_tag ?? "N/A"}</span> },
    { key: "pl", header: "Kênh", cell: (r) => <span className="flex gap-1">{r.platforms.map((p) => <PlatformIcon key={p} provider={p} size={16} />)}</span> },
    { key: "ctr", header: "CTR", align: "right", cell: (r) => percent(r.metrics.ctr, 2) },
    { key: "ql", header: "Lead đạt", align: "right", cell: (r) => number(r.metrics.qualified_leads) },
    { key: "v", header: "Phiên bản", cell: (r) => `v${r.current_version}${r.approved_version ? ` (duyệt v${r.approved_version})` : ""}` },
    { key: "s", header: "Trạng thái", cell: (r) => <CreativeStatusBadge status={r.status} label={r.status_label} /> }
  ];
  return (
    <DataTable
      columns={cols}
      rows={rows}
      rowKey={(r) => r.id}
      selectable
      selected={selected}
      onSelectedChange={onSelected}
      onRowClick={(r) => onOpen(r.id)}
      mobileCard={(r) => <div className="space-y-1.5"><CreativeThumb style={r.thumbnail_style} format={r.format} compact /><p className="font-semibold text-navy">{r.name}</p><CreativeStatusBadge status={r.status} label={r.status_label} /></div>}
    />
  );
}

function ideaToCreative(idea: Idea, productId: string, productName: string) {
  return {
    name: `${idea.angle}: ${idea.headline}`.slice(0, 150),
    product_id: productId,
    format: "image",
    hook_tag: idea.angle,
    message_tag: "Từ brief AI",
    platforms: ["meta", "tiktok"],
    headline: idea.headline.slice(0, 200),
    body: idea.body.slice(0, 1000) || idea.hook,
    cta: idea.cta,
    landing_url: "https://example.com/ai-business-systems",
    claim_ids: idea.claim_ids,
    offer_id: idea.offer_id,
    thumbnail_style: { kicker: idea.angle.toUpperCase().slice(0, 40), title: idea.headline.slice(0, 80), sub: productName.slice(0, 80), tone: idea.offer_id ? "orange" : "blue" }
  };
}

function BriefPanel({ data, selectRef, editDenied, onCreated }: { data: ListData | null; selectRef: React.MutableRefObject<HTMLSelectElement | null>; editDenied: string | null; onCreated: (id: string) => void }) {
  const toast = useToast();
  const [product, setProduct] = React.useState("prd_abs");
  const [objective, setObjective] = React.useState(OBJECTIVES[0]);
  const [audience, setAudience] = React.useState(AUDIENCES[0]);
  const [pain, setPain] = React.useState("");
  const [offer, setOffer] = React.useState("");
  const [result, setResult] = React.useState<BriefResult | null>(null);
  const [picked, setPicked] = React.useState<string[]>([]);
  const gen = useAction(async (key: string) => (await api.post<BriefResult>("/creative-briefs", { product_id: product, objective, audience, pain_point: pain || undefined, offer_id: offer || null }, key)).data);
  const make = useAction(async (key: string, ideas: Idea[]) => {
    const ids: string[] = [];
    let i = 0;
    for (const idea of ideas) ids.push((await api.post<{ id: string }>("/creatives", ideaToCreative(idea, result!.product_id, result!.product_name), `${key}-${i++}`)).data.id);
    return ids;
  });
  const offers = (data?.facets.offers ?? []).filter((o) => o.product_id === product);
  return (
    <div className="space-y-4">
      <Card title={<span className="inline-flex items-center gap-2"><Sparkles className="h-5 w-5 text-ai" aria-hidden />AI Brief</span>} subtitle="Trợ lý chế độ demo · chỉ dùng claim đã xác minh còn hiệu lực">
        <div className="space-y-3">
          <Field label="Sản phẩm" required htmlFor="b-product">
            <Select id="b-product" ref={selectRef} value={product} onChange={(e) => { setProduct(e.target.value); setOffer(""); }}>
              {(data?.facets.products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Mục tiêu nội dung" required htmlFor="b-obj">
            <Select id="b-obj" value={objective} onChange={(e) => setObjective(e.target.value)}>{OBJECTIVES.map((o) => <option key={o}>{o}</option>)}</Select>
          </Field>
          <Field label="Đối tượng" required htmlFor="b-aud">
            <Select id="b-aud" value={audience} onChange={(e) => setAudience(e.target.value)}>{AUDIENCES.map((o) => <option key={o}>{o}</option>)}</Select>
          </Field>
          <Field label="Nỗi đau khách hàng" htmlFor="b-pain" hint="Con số chưa có nguồn sẽ được đánh dấu cần xác minh">
            <Input id="b-pain" value={pain} maxLength={200} onChange={(e) => setPain(e.target.value)} placeholder="Ví dụ: Mất nhiều giờ tổng hợp báo cáo" />
          </Field>
          <Field label="Ưu đãi" htmlFor="b-offer" hint="Ưu đãi hết hạn hoặc nháp không dùng cho nội dung mới">
            <Select id="b-offer" value={offer} onChange={(e) => setOffer(e.target.value)}>
              <option value="">Không dùng ưu đãi</option>
              {offers.map((o) => <option key={o.id} value={o.id} disabled={!o.usable}>{o.name}{o.usable ? "" : ` (${o.note})`}</option>)}
            </Select>
          </Field>
          <Button variant="primary" className="w-full" icon={<Sparkles className="h-4 w-4" />} loading={gen.pending} disabledReason={editDenied} onClick={async () => {
            const r = await gen.run();
            if (r) {
              setResult(r);
              setPicked(r.ideas.slice(0, 1).map((i) => i.key));
            } else if (gen.error) toast.push({ tone: "danger", title: "Không tạo được brief", detail: gen.error.message });
          }}>Tạo brief với AI</Button>
          {gen.error ? <p className="text-xs text-danger" role="alert">{gen.error.message}</p> : null}
        </div>
      </Card>
      {result ? (
        <Card title="Hook gợi ý (AI)" actions={<Button size="sm" variant="ghost" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={gen.pending} onClick={async () => { const r = await gen.run(); if (r) { setResult(r); setPicked([]); } }}>Làm mới</Button>}>
          {result.warnings.map((w) => <Notice key={w} tone="warning" className="mb-2">{w}</Notice>)}
          {result.ideas.length === 0 ? <p className="text-sm text-muted">Không có ý tưởng: cần xác minh tri thức sản phẩm trước.</p> : (
            <ul className="space-y-2">
              {result.ideas.map((i) => (
                <li key={i.key} className="rounded-md border border-border p-2.5">
                  <Checkbox checked={picked.includes(i.key)} onChange={(v) => setPicked((p) => (v ? [...p, i.key] : p.filter((x) => x !== i.key)))} label={i.hook} description={`${i.angle} · nguồn: ${i.claim_ids.join(", ") || "không"}`} />
                  {i.needs_verification.length ? <p className="ml-6 mt-1 text-xs text-warning">{i.needs_verification.join("; ")}</p> : null}
                </li>
              ))}
            </ul>
          )}
          {result.excluded.length ? <details className="mt-2 text-xs text-muted"><summary className="cursor-pointer">Không dùng {result.excluded.length} thông tin (chưa xác minh, mâu thuẫn, hết hạn)</summary><ul className="mt-1 list-disc pl-5">{result.excluded.map((e) => <li key={e.id}>{e.id}: {e.reason}</li>)}</ul></details> : null}
          <Button className="mt-3 w-full" variant="primary" icon={<Megaphone className="h-4 w-4" />} loading={make.pending} disabledReason={editDenied ?? (picked.length === 0 ? "Chọn ít nhất một hook" : null)} onClick={async () => {
            const ids = await make.run(result.ideas.filter((i) => picked.includes(i.key)));
            if (ids?.length) {
              toast.push({ tone: "success", title: `Đã tạo ${ids.length} mẫu nháp`, detail: "Mẫu ở trạng thái Bản nháp, cần gửi duyệt" });
              onCreated(ids[0]);
            } else if (make.error) toast.push({ tone: "danger", title: "Không tạo được mẫu", detail: make.error.message });
          }}>Tạo mẫu nháp từ hook đã chọn</Button>
        </Card>
      ) : null}
    </div>
  );
}

function BriefList({ rows, canCreate, onCreated }: { rows: BriefRow[]; canCreate: boolean; onCreated: (id: string) => void }) {
  const toast = useToast();
  const make = useAction(async (key: string, b: BriefRow, idea: Idea) => (await api.post<{ id: string }>("/creatives", ideaToCreative(idea, b.product_id, b.product_name), key)).data.id);
  if (!rows.length) return <EmptyState title="Chưa có brief" description="Dùng panel AI Brief để tạo brief từ tri thức đã xác minh." />;
  return (
    <div className="space-y-4">
      {rows.map((b) => (
        <Card key={b.id} title={`Brief ${b.product_name}`} subtitle={`${b.objective} · ${b.audience} · ${b.created_by_name ?? ""} · ${dateTime(b.created_at)}`} icon={<FileText className="h-5 w-5" />}>
          {b.pain_point ? <p className="mb-2 text-sm"><b>Nỗi đau:</b> {b.pain_point}</p> : null}
          <p className="mb-3 text-xs text-muted">Bằng chứng đã xác minh: {b.evidence.map((e) => `${e.subject} (${e.id})`).join(", ") || "không có"}{b.offer_name ? ` · Ưu đãi: ${b.offer_name}` : ""}</p>
          {b.warnings.map((w) => <Notice key={w} tone="warning" className="mb-2">{w}</Notice>)}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {b.ideas.map((i) => (
              <div key={i.key} className="rounded-md border border-border p-3">
                <p className="text-xs font-semibold uppercase text-ai">{i.angle}</p>
                <p className="mt-1 font-semibold text-navy">{i.hook}</p>
                {i.script.length ? <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-xs text-text">{i.script.map((s) => <li key={s}>{s}</li>)}</ol> : null}
                {i.needs_verification.length ? <p className="mt-2 text-xs text-warning">Cần xác minh: {i.needs_verification.join("; ")}</p> : null}
                <Button size="sm" className="mt-2" disabledReason={canCreate ? null : "Bạn không có quyền soạn nội dung"} loading={make.pending} onClick={async () => {
                  const id = await make.run(b, i);
                  if (id) onCreated(id);
                  else if (make.error) toast.push({ tone: "danger", title: "Không tạo được mẫu", detail: make.error.message });
                }}>Tạo mẫu nháp</Button>
              </div>
            ))}
          </div>
        </Card>
      ))}
    </div>
  );
}

const ALLOWED = ["image/png", "image/jpeg", "image/webp", "video/mp4"];
const MAX_BYTES = 1_000_000;

function UploadModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = React.useState<File | null>(null);
  const [license, setLicense] = React.useState("Sở hữu nội bộ");
  const [owner, setOwner] = React.useState("TAKI Design");
  const [expires, setExpires] = React.useState("");
  const [result, setResult] = React.useState<null | { id: string; name: string; scan_state: string; scan_history: string[]; note?: string; duplicate: boolean }>(null);
  React.useEffect(() => {
    if (open) {
      setFile(null);
      setResult(null);
    }
  }, [open]);
  const localErr = file ? (!ALLOWED.includes(file.type) ? `Loại file ${file.type || "không rõ"} không được phép` : file.size > MAX_BYTES ? `File ${(file.size / 1_000_000).toFixed(2)} MB vượt giới hạn 1 MB của bản demo` : null) : null;
  const up = useAction(async (key: string) => {
    const data = await fileToBase64(file!);
    return (await api.post<{ id: string; name: string; scan_state: string; scan_history: string[]; note?: string; duplicate: boolean }>("/assets", { name: file!.name.replace(/[^\p{L}\p{N} ._()-]/gu, "-").slice(0, 120), mime: file!.type, data_base64: data, license_scope: license, owner, expires_at: expires || null }, key)).data;
  });
  return (
    <Modal open={open} onClose={onClose} title="Tải tài sản" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<Upload className="h-4 w-4" />} loading={up.pending} disabledReason={!file ? "Chọn file" : localErr ?? (license.trim().length < 3 ? "Nhập phạm vi quyền" : owner.trim().length < 2 ? "Nhập chủ sở hữu" : null)} onClick={async () => {
      const r = await up.run();
      if (r) {
        setResult(r);
        onDone();
        toast.push({ tone: r.scan_state === "clean" ? "success" : "warning", title: r.duplicate ? "Tài sản đã tồn tại" : `Đã tải lên, kết quả quét: ${r.scan_state === "clean" ? "sạch" : r.scan_state}`, detail: "Tài sản không tự được duyệt" });
      }
    }}>Tải lên</Button></>}>
      <div className="space-y-3">
        <Notice tone="info">Chỉ nhận PNG, JPG, WEBP, MP4, tối đa 1 MB (giới hạn bản demo). File được quét trước khi xem trước; tải lên không tự duyệt mẫu nào.</Notice>
        <Field label="File" required htmlFor="up-file" error={localErr}>
          <input id="up-file" type="file" accept={ALLOWED.join(",")} onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm" />
        </Field>
        <Field label="Phạm vi quyền sử dụng" required htmlFor="up-lic"><Input id="up-lic" value={license} onChange={(e) => setLicense(e.target.value)} /></Field>
        <Field label="Chủ sở hữu" required htmlFor="up-owner"><Input id="up-owner" value={owner} onChange={(e) => setOwner(e.target.value)} /></Field>
        <Field label="Quyền hết hạn" htmlFor="up-exp" hint="Để trống nếu không thời hạn"><Input id="up-exp" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
        {up.error ? <Notice tone="danger" title="Không tải được">{up.error.message}</Notice> : null}
        {result ? <Notice tone={result.scan_state === "clean" ? "success" : "warning"} title={result.name}>Trạng thái quét: {result.scan_history.join(" → ")}. {result.note ?? ""}</Notice> : null}
      </div>
    </Modal>
  );
}

