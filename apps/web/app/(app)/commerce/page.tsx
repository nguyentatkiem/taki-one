"use client";
/**
 * S30 SEO sản phẩm và trang mẫu (/commerce) · nhóm G5. Ảnh tham chiếu docs/spec/ui/SEO_30.jpg.
 * Catalog từ nguồn chính thức (giá, tồn kho, biến thể, độ mới), template có quality gate, preview edge case,
 * canary URL cụ thể trước rollout, facet là quyết định có lý do. Không nhân bản trang chỉ đổi địa danh.
 */
import * as React from "react";
import { Copy, Eye, FlaskConical, Folder, Package, Rocket, RotateCcw, ScanSearch, Tag, TriangleAlert } from "lucide-react";
import { Button, Card, CheckList, Checkbox, ConfirmDialog, DataTable, EmptyState, Field, Input, KeyValue, Modal, Notice, RingProgress, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ModuleOffState, SiteSelect, Stat, isModuleOff, shortUrl, useSiteSelection, type ModuleOff } from "@/components/g5-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money, moneyFull } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Product {
  id: string; sku: string; name: string; url: string; category: string; price_minor: string | null; sale_price_minor: string | null; currency: string; price_reason_null: string | null;
  availability: string; variants: number; has_image: boolean; unique_content: boolean; missing_specs: string[]; specs: Record<string, string>;
  source: { feed: string; updated_at: string | null; version: string | null; age_hours: number; fresh: boolean }; template_version: string; issues: { code: string; label: string; severity: string }[]; blockers: string[];
}
interface Template {
  id: string; template: string; version: string; description: string; status: string; canary_urls: number; canary: { id: string; name: string; url: string; source_version: string | null; blockers: string[] }[];
  quality_gates: { key: string; label: string; ok: boolean; detail: string }[]; gates_passed: number; gates_total: number;
  blockers: { failed_gates: { code: string; label: string; detail: string }[]; products_with_blockers: { id: string; name: string; blockers: string[] }[]; can_propose_rollout: boolean };
  rollout_proposed_by: string | null; rollout_proposed_at: string | null; decision_note: string | null; row_version: number;
}
interface Facet { id: string; facet: string; example_values: string; policy: string; reason: string; demand_evidence: string | null; inventory_note: string | null; decided_by: string | null; decided_at: string | null; version: number }
interface CommerceData {
  module_enabled: true;
  site: { id: string; domain: string };
  source: { connection_id: string; label: string; status: string; data_through: string | null; last_sync_at: string | null } | null;
  summary: { products: number; in_stock: number; out_of_stock: number; no_price: number; stale_source: number; no_image: number; not_unique: number; missing_specs: number };
  categories: { name: string; count: number; children: { name: string; path: string; count: number }[] }[];
  items: Product[]; templates: Template[]; facets: Facet[]; rules: string[];
}
interface PreviewItem { product_id: string; name: string; url: string; title: string; price_display: string | null; price_minor: string | null; original_price_minor: string | null; currency: string; availability_text: string; schema_offer: Record<string, unknown> | null; specs_table: { k: string; v: string }[]; warnings: string[]; eligible_for_canary: boolean }
interface Preview { template: { id: string; template: string; version: string; status: string }; edge_cases: { case: string; preview: PreviewItem | null; missing_reason: string | null }[]; selected: PreviewItem[]; duplicate_check: { checked: number; not_unique: { id: string; name: string; reason: string }[]; duplicate_pairs: { a: string; b: string; reason: string }[]; passed: boolean; method: string }; note: string }

const AVAIL: Record<string, { t: string; tone: "success" | "danger" | "warning" | "neutral" | "info" }> = { in_stock: { t: "Còn hàng", tone: "success" }, out_of_stock: { t: "Hết hàng", tone: "danger" }, preorder: { t: "Đặt trước", tone: "info" }, discontinued: { t: "Ngừng bán", tone: "neutral" }, unknown: { t: "Chưa rõ", tone: "warning" } };
const TPL: Record<string, { t: string; tone: "success" | "warning" | "neutral" | "danger" | "info" }> = { draft: { t: "Nháp", tone: "neutral" }, canary: { t: "Đang canary", tone: "warning" }, rolled_out: { t: "Đang sử dụng", tone: "success" }, rolled_back: { t: "Đã rollback", tone: "danger" } };
const POLICY: Record<string, { t: string; tone: "success" | "warning" | "neutral" }> = { index_follow: { t: "Cho lập chỉ mục", tone: "success" }, noindex_follow: { t: "Noindex, follow", tone: "warning" }, no_url: { t: "Không tạo URL", tone: "neutral" } };
const ISSUES = [["", "Tất cả"], ["no_price", "Chưa có giá"], ["stale_source", "Nguồn cũ"], ["unknown_stock", "Tồn kho chưa rõ"], ["no_image", "Thiếu ảnh"], ["not_unique", "Mô tả không riêng"], ["missing_specs", "Thiếu thông số"]];

function Price({ p }: { p: Product }) {
  if (p.price_minor === null) return <span className="text-xs text-muted" title={p.price_reason_null ?? undefined}>Chưa có giá</span>;
  if (p.sale_price_minor) return <span className="tabular-nums"><b className="text-navy">{moneyFull(p.sale_price_minor, p.currency)}</b> <s className="text-xs text-muted">{moneyFull(p.price_minor, p.currency)}</s></span>;
  return <span className="tabular-nums font-semibold text-navy">{moneyFull(p.price_minor, p.currency)}</span>;
}

function Stepper({ status }: { status: string }) {
  const steps = ["Chuẩn bị", "Đánh giá canary", "Đề xuất rollout", "Triển khai"];
  const at = status === "draft" ? 0 : status === "canary" ? 1 : status === "rolled_out" ? 3 : 0;
  return (
    <ol className="flex flex-wrap items-center gap-2 text-xs" aria-label="Các bước rollout">
      {steps.map((s, i) => (
        <li key={s} className={`rounded-full border px-2.5 py-1 ${i <= at && status !== "rolled_back" ? "border-primary bg-primary-soft font-semibold text-primary" : "border-border text-muted"}`} aria-current={i === at ? "step" : undefined}>{i + 1}. {s}</li>
      ))}
    </ol>
  );
}

export default function CommercePage() {
  const { can } = useSession();
  const toast = useToast();
  const site = useSiteSelection();
  const [f, setF] = useUrlState({ category: "", issue: "", q: "", product: "", template: "" });
  const state = useApi<CommerceData | ModuleOff>(`/products${qs({ site_id: site.siteId || null, category: f.category || null, issue: f.issue || null, q: f.q || null })}`);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [previewTab, setPreviewTab] = React.useState<"cases" | "dup">("cases");
  const [canaryOpen, setCanaryOpen] = React.useState(false);
  const [canaryIds, setCanaryIds] = React.useState<string[]>([]);
  const [rollbackOpen, setRollbackOpen] = React.useState(false);
  const [facet, setFacet] = React.useState<Facet | null>(null);
  const [facetForm, setFacetForm] = React.useState({ policy: "noindex_follow", reason: "" });
  const [search, setSearch] = React.useState(f.q);
  const prevAct = useAction(async (key: string, tplId: string) => api.post<Preview>("/template-previews", { template_version_id: tplId }, key));
  const rollAct = useAction(async (key: string, body: Record<string, unknown>) => api.post<{ status: string }>("/commerce-rollouts", body, key));
  const facetAct = useAction(async (key: string, id: string, body: Record<string, unknown>) => api.post<{ policy: string }>(`/facet-policies/${id}`, body, key));
  const canManage = can("specialty.manage");

  const cd = state.data && !isModuleOff(state.data) ? state.data : null;
  const tpl = cd ? cd.templates.find((t) => t.id === f.template) ?? cd.templates.find((t) => t.status === "canary") ?? cd.templates.find((t) => t.status === "draft") ?? cd.templates[0] : undefined;
  const draft = cd?.templates.find((t) => t.status === "draft");
  const openPreview = async (tab: "cases" | "dup") => {
    if (!tpl) return;
    const r = await prevAct.run(tpl.id);
    if (r) { setPreview(r.data); setPreviewTab(tab); }
  };
  const proposeReason = !canManage ? "Cần quyền quản lý SEO chuyên ngành" : !tpl ? "Chưa có template" : tpl.status !== "canary" ? "Cần chạy canary trước khi đề xuất rollout" : tpl.blockers.failed_gates.length ? `Còn blocker: ${tpl.blockers.failed_gates.map((g) => g.label).join("; ")}` : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="SEO sản phẩm và trang mẫu"
        subtitle="Quản lý SEO danh mục, sản phẩm và template có dữ liệu riêng."
        actions={
          <>
            <SiteSelect value={site.siteId} onChange={site.setSiteId} sites={site.sites} />
            {cd ? (
              <>
                <Button icon={<Eye className="h-4 w-4" />} loading={prevAct.pending} disabledReason={tpl ? null : "Chưa có template"} onClick={() => openPreview("cases")}>Preview template</Button>
                <Button icon={<ScanSearch className="h-4 w-4" />} disabledReason={tpl ? null : "Chưa có template"} onClick={() => openPreview("dup")}>Kiểm tra trùng</Button>
                <Button icon={<FlaskConical className="h-4 w-4" />} disabledReason={!canManage ? "Cần quyền quản lý SEO chuyên ngành" : !draft ? "Không có template nháp; canary chỉ chọn cho template ở trạng thái nháp" : null} onClick={() => { setCanaryIds([]); setCanaryOpen(true); }}>Chọn canary</Button>
                <Button variant="primary" icon={<Rocket className="h-4 w-4" />} loading={rollAct.pending} disabledReason={proposeReason}
                  onClick={async () => { if (!tpl) return; const r = await rollAct.run({ template_version_id: tpl.id, action: "propose_rollout", expected_version: tpl.row_version }); if (r) { toast.push({ tone: "success", title: "Đã ghi đề xuất rollout", detail: "Triển khai qua staging/PR sau khi duyệt" }); state.reload(); } }}>Đề xuất rollout</Button>
              </>
            ) : null}
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(raw) => {
          if (isModuleOff(raw)) return <ModuleOffState data={raw} />;
          const d = raw;
          const product = d.items.find((p) => p.id === f.product) ?? d.items[0];
          const columns: Column<Product>[] = [
            { key: "name", header: "Sản phẩm", sticky: true, width: 240, cell: (p) => <button type="button" className="text-left" onClick={() => setF({ product: p.id })}><span className="font-semibold text-navy hover:text-primary">{p.name}</span><span className="block text-xs text-muted">{p.sku} · {p.category}</span></button> },
            { key: "price", header: "Giá (nguồn)", cell: (p) => <Price p={p} /> },
            { key: "stock", header: "Tồn kho", cell: (p) => <StatusBadge tone={AVAIL[p.availability]?.tone ?? "neutral"}>{AVAIL[p.availability]?.t ?? p.availability}</StatusBadge> },
            { key: "variants", header: "Biến thể", align: "right", hideable: true, cell: (p) => p.variants },
            { key: "fresh", header: "Độ mới nguồn", cell: (p) => <span className={p.source.fresh ? "text-success" : "font-semibold text-danger"}>{p.source.age_hours < 48 ? `${Math.round(p.source.age_hours)} giờ` : `${Math.round(p.source.age_hours / 24)} ngày`}</span> },
            { key: "issues", header: "Vấn đề", cell: (p) => (p.issues.length ? <span className="flex flex-wrap gap-1">{p.issues.map((i) => <StatusBadge key={i.code} tone={i.severity === "high" ? "danger" : "warning"} icon={false}>{i.label.split(":")[0]}</StatusBadge>)}</span> : <StatusBadge tone="success">Đủ dữ kiện</StatusBadge>) },
            { key: "tpl", header: "Template", hideable: true, defaultHidden: true, cell: (p) => p.template_version }
          ];
          return (
            <>
              <Notice tone={d.source ? "info" : "warning"} title={d.source ? `Nguồn catalog: ${d.source.label}` : "Chưa nối nguồn catalog chính thức"}>
                {d.source ? `Trạng thái ${d.source.status === "connected" ? "đã kết nối" : d.source.status} · dữ liệu tới ${d.source.data_through ?? "chưa rõ"} · đồng bộ ${d.source.last_sync_at ? dateTime(d.source.last_sync_at) : "chưa rõ"}. Hết hàng hoặc đổi giá phải cập nhật nguồn trước schema và nội dung.` : "Giá và tồn kho để trống (không tự điền). Kết nối nguồn catalog ở trang Kết nối trước khi canary hoặc rollout."}
              </Notice>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
                <Stat label="Sản phẩm trong catalog" value={d.summary.products} hint={`${d.summary.in_stock} còn hàng · ${d.summary.out_of_stock} hết hàng`} icon={<Package className="h-5 w-5" />} />
                <Stat label="Chưa có giá" value={d.summary.no_price} tone={d.summary.no_price ? "bad" : "neutral"} hint="Không hiển thị giá ước đoán" icon={<Tag className="h-5 w-5" />} />
                <Stat label="Nguồn cũ > 48 giờ" value={d.summary.stale_source} tone={d.summary.stale_source ? "bad" : "neutral"} icon={<TriangleAlert className="h-5 w-5" />} />
                <Stat label="Mô tả không riêng" value={d.summary.not_unique} tone={d.summary.not_unique ? "warn" : "neutral"} icon={<Copy className="h-5 w-5" />} />
                <Stat label="Thiếu ảnh / thông số" value={`${d.summary.no_image} / ${d.summary.missing_specs}`} tone={d.summary.no_image + d.summary.missing_specs ? "warn" : "neutral"} />
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-4">
                <Card title="Cây danh mục" className="xl:col-span-1">
                  <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); setF({ q: search || null, product: null }); }}>
                    <Input aria-label="Tìm sản phẩm" placeholder="Tìm tên hoặc SKU" value={search} onChange={(e) => setSearch(e.target.value)} />
                    <Button type="submit" size="md">Tìm</Button>
                  </form>
                  <ul className="space-y-1 text-sm" aria-label="Danh mục">
                    <li><button type="button" onClick={() => setF({ category: null, product: null })} className={`flex w-full justify-between rounded px-2 py-1.5 ${!f.category ? "bg-primary-soft font-semibold text-primary" : "hover:bg-subtle"}`}><span>Tất cả</span><span className="tabular-nums">{d.summary.products}</span></button></li>
                    {d.categories.map((c) => (
                      <li key={c.name}>
                        <button type="button" onClick={() => setF({ category: c.name, product: null })} className={`flex w-full items-center justify-between rounded px-2 py-1.5 ${f.category === c.name ? "bg-primary-soft font-semibold text-primary" : "hover:bg-subtle"}`}><span className="inline-flex items-center gap-1.5"><Folder className="h-4 w-4" aria-hidden />{c.name}</span><span className="tabular-nums">{c.count}</span></button>
                        <ul className="ml-5 mt-0.5 space-y-0.5">
                          {c.children.map((ch) => <li key={ch.path}><button type="button" onClick={() => setF({ category: ch.path, product: null })} className={`flex w-full justify-between rounded px-2 py-1 ${f.category === ch.path ? "bg-primary-soft font-semibold text-primary" : "text-muted hover:bg-subtle"}`}><span>{ch.name}</span><span className="tabular-nums">{ch.count}</span></button></li>)}
                        </ul>
                      </li>
                    ))}
                  </ul>
                  <Field label="Lọc theo vấn đề" className="mt-4">
                    <Select value={f.issue} onChange={(e) => setF({ issue: e.target.value || null, product: null })}>{ISSUES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
                  </Field>
                </Card>
                <div className="space-y-5 xl:col-span-3">
                  <Card title="Sản phẩm" subtitle="Giá, tồn kho, biến thể lấy từ nguồn chính thức kèm độ mới">
                    <DataTable columns={columns} rows={d.items} rowKey={(p) => p.id} caption="Sản phẩm" onRowClick={(p) => setF({ product: p.id })} dense
                      empty={<EmptyState title="Không có sản phẩm trong phạm vi lọc" />}
                      footer={{ total: d.items.length, source: d.source?.label ?? "Nhập tay (chưa có nguồn chính thức)", asOf: d.source?.data_through ?? null }}
                      mobileCard={(p) => <div className="space-y-1 text-sm"><p className="font-semibold text-navy">{p.name}</p><Price p={p} /><div className="flex flex-wrap gap-1"><StatusBadge tone={AVAIL[p.availability]?.tone ?? "neutral"}>{AVAIL[p.availability]?.t}</StatusBadge>{p.issues.map((i) => <StatusBadge key={i.code} tone="warning" icon={false}>{i.label.split(":")[0]}</StatusBadge>)}</div></div>} />
                  </Card>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <div className="space-y-5">
                  {product ? (
                    <Card title={`Dữ liệu SEO: ${product.name}`} subtitle={`${shortUrl(product.url)} · template ${product.template_version}`}>
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-1">
                        <div>
                          <p className="mb-2 text-sm font-semibold text-navy">Thông số (từ nguồn)</p>
                          <table className="w-full text-sm"><caption className="sr-only">Thông số sản phẩm</caption><tbody>
                            {Object.entries(product.specs).map(([k, v]) => <tr key={k} className="border-t border-border"><th scope="row" className="py-1.5 pr-3 text-left font-normal text-muted">{k}</th><td className="py-1.5 text-navy">{v}</td></tr>)}
                            {product.missing_specs.map((k) => <tr key={k} className="border-t border-border"><th scope="row" className="py-1.5 pr-3 text-left font-normal text-muted">{k}</th><td className="py-1.5 text-danger">Chưa có dữ liệu</td></tr>)}
                          </tbody></table>
                        </div>
                        <div className="space-y-2 text-sm">
                          <KeyValue items={[
                            { label: "Giá", value: <Price p={product} /> },
                            { label: "Tồn kho", value: AVAIL[product.availability]?.t ?? product.availability },
                            { label: "Biến thể", value: product.variants },
                            { label: "Nguồn", value: product.source.feed },
                            { label: "Phiên bản nguồn", value: product.source.version ?? "N/A" },
                            { label: "Cập nhật nguồn", value: product.source.updated_at ? dateTime(product.source.updated_at) : "N/A" }
                          ]} />
                          <CheckList items={[
                            { label: "Có ảnh sản phẩm", ok: product.has_image },
                            { label: "Nội dung riêng (không chép nhà cung cấp)", ok: product.unique_content },
                            { label: "Đủ thông số bắt buộc", ok: !product.missing_specs.length },
                            { label: "Giá và tồn kho từ nguồn < 48 giờ", ok: product.source.fresh && product.price_minor !== null }
                          ]} />
                        </div>
                      </div>
                    </Card>
                  ) : null}
                </div>
                <div className="contents">
                  <Card title="Quality gate SEO" subtitle={tpl ? `${tpl.template} · ${tpl.version}` : "Chưa có template"}>
                    {tpl ? (
                      <div className="space-y-3">
                        <Field label="Template">
                          <Select value={tpl.id} onChange={(e) => setF({ template: e.target.value })}>{d.templates.map((t) => <option key={t.id} value={t.id}>{t.template} · {t.version} ({TPL[t.status]?.t ?? t.status})</option>)}</Select>
                        </Field>
                        <div className="flex items-center gap-3">
                          <RingProgress value={tpl.gates_total ? tpl.gates_passed / tpl.gates_total : null} size={110} sublabel={`${tpl.gates_passed}/${tpl.gates_total} cổng`} label="Cổng chất lượng đạt" />
                          <StatusBadge tone={TPL[tpl.status]?.tone ?? "neutral"}>{TPL[tpl.status]?.t ?? tpl.status}</StatusBadge>
                        </div>
                        <p className="text-xs text-muted">{tpl.description}</p>
                        <CheckList items={tpl.quality_gates.map((g) => ({ label: g.label, ok: g.ok, detail: g.detail }))} />
                        {tpl.decision_note ? <p className="text-xs text-muted">Ghi chú quyết định: {tpl.decision_note}</p> : null}
                      </div>
                    ) : <EmptyState title="Chưa có template" />}
                  </Card>
                  {tpl ? (
                    <Card title={`Canary (${tpl.canary.length} URL)`} subtitle="URL cụ thể có phiên bản nguồn">
                      {tpl.canary.length ? <ul className="space-y-1.5 text-sm">{tpl.canary.map((c) => <li key={c.id} className="flex items-start justify-between gap-2"><span className="min-w-0"><span className="block truncate font-medium text-navy">{c.name}</span><span className="block truncate text-xs text-muted">{shortUrl(c.url)} · {c.source_version ?? "N/A"}</span></span>{c.blockers.length ? <StatusBadge tone="warning" icon={false}>{c.blockers.length} blocker</StatusBadge> : <StatusBadge tone="success" icon={false}>Đạt</StatusBadge>}</li>)}</ul> : <p className="text-sm text-muted">Chưa chọn URL canary</p>}
                      <div className="mt-4"><Stepper status={tpl.status} /></div>
                      {tpl.rollout_proposed_at ? <p className="mt-2 text-xs text-muted">Đã đề xuất rollout {dateTime(tpl.rollout_proposed_at)} bởi {tpl.rollout_proposed_by}</p> : null}
                      <div className="mt-3"><Button variant="danger" size="sm" icon={<RotateCcw className="h-4 w-4" />} disabledReason={!canManage ? "Cần quyền quản lý SEO chuyên ngành" : !["canary", "rolled_out"].includes(tpl.status) ? "Chỉ rollback template đang canary hoặc đã rollout" : null} onClick={() => setRollbackOpen(true)}>Rollback</Button></div>
                    </Card>
                  ) : null}
                </div>
              </div>
              <Card title="Chính sách lập chỉ mục facet" subtitle="Facet là quyết định có lý do: nhu cầu tìm kiếm, tồn kho và chi phí crawl">
                <DataTable rows={d.facets} rowKey={(x) => x.id} caption="Chính sách facet" columns={[
                  { key: "facet", header: "Facet", cell: (x) => <span className="font-semibold text-navy">{x.facet}</span> },
                  { key: "ex", header: "Ví dụ giá trị", cell: (x) => x.example_values },
                  { key: "policy", header: "Chính sách", cell: (x) => <StatusBadge tone={POLICY[x.policy]?.tone ?? "neutral"} icon={false}>{POLICY[x.policy]?.t ?? x.policy}</StatusBadge> },
                  { key: "reason", header: "Lý do", cell: (x) => <span className="block max-w-[360px] text-xs">{x.reason}{x.demand_evidence ? ` · Bằng chứng: ${x.demand_evidence}` : ""}</span> },
                  { key: "by", header: "Quyết định", hideable: true, cell: (x) => <span className="text-xs text-muted">{x.decided_by ?? ""} · {x.decided_at ? dateTime(x.decided_at) : ""}</span> },
                  { key: "act", header: "", cell: (x) => <Button size="sm" disabledReason={canManage ? null : "Cần quyền quản lý SEO chuyên ngành"} onClick={() => { setFacet(x); setFacetForm({ policy: x.policy, reason: "" }); }}>Đổi chính sách</Button> }
                ]} empty={<EmptyState title="Chưa có chính sách facet" description="Facet chưa có chính sách thì không tạo URL lập chỉ mục." />}
                  mobileCard={(x) => <div className="text-sm"><p className="font-semibold text-navy">{x.facet}</p><StatusBadge tone={POLICY[x.policy]?.tone ?? "neutral"} icon={false}>{POLICY[x.policy]?.t}</StatusBadge><p className="mt-1 text-xs">{x.reason}</p></div>} />
                <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-muted">{d.rules.map((r) => <li key={r}>{r}</li>)}</ul>
              </Card>

              <Modal open={Boolean(preview)} onClose={() => setPreview(null)} size="lg" title={preview ? `Xem trước ${preview.template.template} ${preview.template.version}` : ""}>
                {preview ? (
                  <div className="space-y-3 text-sm">
                    <div className="flex gap-2"><Button size="sm" variant={previewTab === "cases" ? "primary" : "secondary"} onClick={() => setPreviewTab("cases")}>Edge case</Button><Button size="sm" variant={previewTab === "dup" ? "primary" : "secondary"} onClick={() => setPreviewTab("dup")}>Kiểm tra trùng</Button></div>
                    {previewTab === "cases" ? (
                      <div className="space-y-3">
                        {preview.edge_cases.map((c) => (
                          <div key={c.case} className="rounded-md border border-border p-3">
                            <p className="font-semibold text-navy">{c.case}</p>
                            {c.preview ? (
                              <div className="mt-1 space-y-1">
                                <p><b>{c.preview.title}</b></p>
                                <p>Giá: {c.preview.price_minor ? `${money(c.preview.price_minor, c.preview.currency)}${c.preview.original_price_minor ? ` (gốc ${money(c.preview.original_price_minor, c.preview.currency)})` : ""}` : c.preview.price_display} · {c.preview.availability_text}</p>
                                <p className="text-xs text-muted">Schema Offer: {c.preview.schema_offer ? JSON.stringify(c.preview.schema_offer) : "Không xuất (thiếu dữ kiện)"}</p>
                                <ul className="list-disc pl-5 text-xs">{c.preview.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                                <StatusBadge tone={c.preview.eligible_for_canary ? "success" : "warning"}>{c.preview.eligible_for_canary ? "Đủ điều kiện canary" : "Chưa đủ điều kiện canary"}</StatusBadge>
                              </div>
                            ) : <p className="text-xs text-muted">{c.missing_reason}</p>}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <Notice tone={preview.duplicate_check.passed ? "success" : "warning"} title={preview.duplicate_check.passed ? "Không phát hiện trùng" : "Có nội dung không riêng"}>{preview.duplicate_check.method}. Đã kiểm {preview.duplicate_check.checked} sản phẩm.</Notice>
                        <ul className="list-disc pl-5">{preview.duplicate_check.not_unique.map((x) => <li key={x.id}>{x.name}: {x.reason}</li>)}{preview.duplicate_check.duplicate_pairs.map((x) => <li key={`${x.a}-${x.b}`}>{x.a} và {x.b}: {x.reason}</li>)}</ul>
                      </div>
                    )}
                    <p className="text-xs text-muted">{preview.note}</p>
                  </div>
                ) : null}
              </Modal>

              <Modal open={canaryOpen && Boolean(draft)} onClose={() => setCanaryOpen(false)} size="md" title={draft ? `Chọn canary cho ${draft.template} ${draft.version}` : ""}
                footer={<><Button onClick={() => setCanaryOpen(false)}>Huỷ</Button><span className="w-3" /><Button variant="primary" loading={rollAct.pending} disabledReason={!canaryIds.length ? "Chọn 1-10 URL" : null}
                  onClick={async () => { if (!draft) return; const r = await rollAct.run({ template_version_id: draft.id, action: "start_canary", canary_product_ids: canaryIds, expected_version: draft.row_version }); if (r) { toast.push({ tone: "success", title: `Đã bắt đầu canary ${canaryIds.length} URL` }); setCanaryOpen(false); state.reload(); } }}>Bắt đầu canary</Button></>}>
                <div className="space-y-2">
                  {d.items.map((p) => {
                    const why = p.blockers.length ? `Còn blocker: ${p.issues.map((i) => i.label).join("; ")}` : !p.has_image ? "Thiếu ảnh" : null;
                    return <div key={p.id} title={why ?? undefined}><Checkbox label={`${p.name} (${p.sku})`} description={why ?? `Nguồn ${p.source.version ?? "N/A"}`} disabled={Boolean(why) || (!canaryIds.includes(p.id) && canaryIds.length >= 10)} checked={canaryIds.includes(p.id)} onChange={(v) => setCanaryIds(v ? [...canaryIds, p.id] : canaryIds.filter((x) => x !== p.id))} /></div>;
                  })}
                  <Notice tone="info">Canary chỉ áp template cho nhóm nhỏ URL cụ thể. Triển khai thật do Developer làm qua staging/PR; hệ thống ghi quyết định và theo dõi.</Notice>
                </div>
              </Modal>

              <ConfirmDialog open={rollbackOpen} onClose={() => setRollbackOpen(false)} tone="danger" requireReason title={tpl ? `Rollback ${tpl.template} ${tpl.version}` : "Rollback"} confirmLabel="Rollback" loading={rollAct.pending}
                description="Ghi quyết định rollback template. Developer hoàn tác trên staging/PR; URL đã có giữ nguyên."
                onConfirm={async (reason) => { if (!tpl) return; const r = await rollAct.run({ template_version_id: tpl.id, action: "rollback", expected_version: tpl.row_version, note: reason }); if (r) { toast.push({ tone: "success", title: "Đã ghi rollback" }); setRollbackOpen(false); state.reload(); } }} />

              <Modal open={Boolean(facet)} onClose={() => setFacet(null)} size="sm" title={facet ? `Chính sách facet: ${facet.facet}` : ""}
                footer={<><Button onClick={() => setFacet(null)}>Huỷ</Button><span className="w-3" /><Button variant="primary" loading={facetAct.pending} disabledReason={facetForm.reason.trim().length < 10 ? "Ghi lý do ít nhất 10 ký tự (nhu cầu, tồn kho, crawl)" : facet && facetForm.policy === facet.policy ? "Chưa đổi chính sách" : null}
                  onClick={async () => { if (!facet) return; const r = await facetAct.run(facet.id, { policy: facetForm.policy, reason: facetForm.reason.trim(), expected_version: facet.version }); if (r) { toast.push({ tone: "success", title: "Đã cập nhật chính sách facet" }); setFacet(null); state.reload(); } }}>Lưu</Button></>}>
                <div className="space-y-3">
                  <Field label="Chính sách" htmlFor="fc-policy"><Select id="fc-policy" value={facetForm.policy} onChange={(e) => setFacetForm({ ...facetForm, policy: e.target.value })}>{Object.entries(POLICY).map(([k, v]) => <option key={k} value={k}>{v.t}</option>)}</Select></Field>
                  <Field label="Lý do" htmlFor="fc-reason" required><Textarea id="fc-reason" rows={3} value={facetForm.reason} onChange={(e) => setFacetForm({ ...facetForm, reason: e.target.value })} /></Field>
                </div>
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
