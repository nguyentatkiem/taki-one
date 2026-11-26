"use client";
/**
 * S04 Sản phẩm và ưu đãi (UI_04). Danh sách sản phẩm (giá, chi phí biến đổi, ưu đãi hiệu lực, năng lực) và chi tiết bên phải:
 * tổng quan, giá theo phiên bản, ưu đãi, năng lực phục vụ, bằng chứng (claim + mẫu bị chặn), lịch sử.
 * Sửa giá tạo phiên bản; ưu đãi mới là nháp; chỉ phát hành khi claim đã xác minh, còn hiệu lực và thời gian hợp lệ.
 */
import * as React from "react";
import Link from "next/link";
import { BadgePercent, Boxes, CheckCircle2, CircleDollarSign, Gift, Layers3, MoreVertical, Package, Plus, ShieldCheck, Tag, Users, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, CheckList, Field, Input, KeyValue, MetricCard, Modal, Notice, ProgressBar, Select, StatusBadge, Tabs, Textarea, useToast, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ClaimStatusBadge, fmtDay, useToday, type ClaimItem, type ClaimStatus } from "@/components/groupA";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dateTime, money, moneyFull, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface ProductRow {
  id: string; sku: string; name: string; description: string | null; brand_id: string; brand_name: string; status: string; status_label: string; price_minor: string; variable_cost_minor: string; contribution_minor: string; contribution_margin: number | null;
  currency: string; capacity_daily: number | null; inventory: number | null; orders_in_period: number; capacity_utilization: number | null; active_offers: number; offers_total: number; nearest_offer_end: string | null; current_version: number; versions: number; created_at: string; version: number;
}
interface ListData {
  items: ProductRow[];
  summary: { total: number; avg_price_minor: string | null; avg_variable_cost_minor: string | null; currency: string; other_currency_products: number; active_offers: number; capacity_daily_total: number; capacity_period: number; orders_in_period: number; capacity_utilization: number | null; period: { label: string; days_elapsed: number; days_total: number }; definitions: Record<string, string> };
  brands: { id: string; name: string }[];
  can: { create: boolean; edit: boolean };
}
interface Offer { id: string; name: string; status: string; display: { code: string; label: string; tone: Tone }; start_at: string; end_at: string; conditions: string | null; discount_minor: string; claim_ids: string[]; claims: { id: string; subject: string; value: string; status: ClaimStatus }[]; publish_ready: boolean; publish_checks: { key: string; label: string; ok: boolean; detail: string }[]; version: number }
interface Issue { code: string; severity: "block" | "warn"; message: string; ref: string }
interface Detail extends Omit<ProductRow, "orders_in_period" | "capacity_utilization" | "active_offers" | "offers_total" | "nearest_offer_end" | "versions"> {
  capacity: { capacity_daily: number | null; period: { label: string; days_elapsed: number; days_total: number }; capacity_period: number | null; orders_in_period: number; utilization: number | null; remaining_in_period: number | null; projected_orders: number | null; projection_note: string; definition: string };
  updated_at: string;
  price_versions: { id: string; version_no: number; is_current: boolean; effective_at: string; price_minor: string | null; variable_cost_minor: string | null; source_claim_id: string | null; condition: string | null; reason: string | null; verified_by_name: string | null; created_at: string }[];
  offers: Offer[];
  evidence_claims: ClaimItem[];
  creative_evidence: { creative_id: string; name: string; format: string; creative_status: string; version_id: string; version_no: number; version_state: string; offer_id: string | null; claim_ids: string[]; blocked: boolean; issues: Issue[] }[];
  blocked_creatives: Detail["creative_evidence"];
  open_price_conflict_id: string | null;
  history: { at: string; action: string; actor: string | null; summary: string; object_type: string; object_id: string }[];
  can: { edit: boolean; edit_price_reason: string | null; create_offer: boolean; publish_offer: boolean };
}

const FILTERS = { status: "", id: "", tab: "overview" };
const STATUS_TONE: Record<string, Tone> = { active: "success", coming_soon: "warning", paused: "neutral", discontinued: "neutral" };
const TABS = [{ key: "overview", label: "Tổng quan" }, { key: "prices", label: "Giá & phiên bản" }, { key: "offers", label: "Ưu đãi" }, { key: "capacity", label: "Năng lực phục vụ" }, { key: "evidence", label: "Bằng chứng" }, { key: "history", label: "Lịch sử" }];

function errMsg(e: ApiError | null) {
  if (!e) return null;
  const fe = e.fieldErrors ? Object.values(e.fieldErrors).join("; ") : "";
  return fe && !e.message.includes(fe) ? `${e.message} (${fe})` : e.message;
}
const capText = (n: number | null) => (n === null ? "Không giới hạn" : `${number(n)}/ngày`);
/** "6.000.000" → "6000000"; chỉ nhận số nguyên không âm. */
const digits = (s: string) => s.replace(/[.\s,đ]/g, "");

export default function ProductsPage() {
  const toast = useToast();
  const [raw, setF] = useUrlState(FILTERS);
  const f = { ...FILTERS, ...raw };
  const list = useApi<ListData>(`/products${qs({ status: f.status })}`);
  const items = list.data?.items ?? [];
  const selectedId = items.some((p) => p.id === f.id) ? f.id : items[0]?.id ?? "";
  const detail = useApi<Detail>(selectedId ? `/products/${selectedId}` : null);
  const [modal, setModal] = React.useState<null | "create" | "price" | "offer">(null);
  const d = detail.data;
  const reloadAll = () => { list.reload(); detail.reload(); };
  const manageReason = list.data && !list.data.can.edit ? "Bạn không có quyền quản lý sản phẩm" : null;

  return (
    <>
      <PageHeader
        title="Sản phẩm và ưu đãi"
        subtitle="Quản lý danh mục sản phẩm, giá bán, chi phí, ưu đãi và năng lực phục vụ."
        actions={
          <>
            <Button icon={<Tag className="h-4 w-4" />} onClick={() => setModal("price")} disabledReason={!d ? "Chọn một sản phẩm" : d.can.edit_price_reason}>Sửa giá theo phiên bản</Button>
            <Button icon={<Gift className="h-4 w-4" />} onClick={() => setModal("offer")} disabledReason={!d ? "Chọn một sản phẩm" : d.can.create_offer ? null : "Bạn không có quyền tạo ưu đãi"}>Tạo ưu đãi</Button>
            <Button icon={<ShieldCheck className="h-4 w-4" />} onClick={() => setF({ tab: "evidence" })} disabledReason={!d ? "Chọn một sản phẩm" : null}>Kiểm tra bằng chứng</Button>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setModal("create")} disabledReason={!list.data ? "Đang tải" : manageReason}>Thêm sản phẩm</Button>
          </>
        }
      />
      <div className="mb-3"><MetaBar meta={list.meta} onRefresh={reloadAll} /></div>
      <ApiState state={list} skeletonRows={10}>
        {(l) => (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <MetricCard label="Tổng sản phẩm" value={number(l.summary.total)} icon={<Boxes className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">Trong phạm vi bạn được xem</p>} />
              <MetricCard label="Giá bán TB" value={money(l.summary.avg_price_minor)} icon={<Tag className="h-6 w-6" />} definition={{ formula: l.summary.definitions.avg_price, source: "Danh mục sản phẩm", asOf: null }} footnote={l.summary.other_currency_products ? <p className="mt-1 text-xs text-warning">{l.summary.other_currency_products} sản phẩm khác tiền tệ không cộng</p> : null} />
              <MetricCard label="Chi phí biến đổi TB" value={money(l.summary.avg_variable_cost_minor)} icon={<Layers3 className="h-6 w-6" />} definition={{ formula: "Trung bình cộng chi phí biến đổi mỗi đơn của các sản phẩm cùng tiền tệ báo cáo", source: "Danh mục sản phẩm", asOf: null }} />
              <MetricCard label="Ưu đãi đang hiệu lực" value={number(l.summary.active_offers)} icon={<BadgePercent className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">Đã phát hành và trong thời gian áp dụng</p>} />
              <MetricCard label="Năng lực phục vụ" value={`${number(l.summary.capacity_daily_total)}`} unit="KH/ngày" icon={<Users className="h-6 w-6" />} definition={{ formula: l.summary.definitions.capacity_utilization, source: "Năng lực sản phẩm và đơn hàng CRM", asOf: null }} footnote={<p className="mt-1 text-xs text-muted">Đang sử dụng {number(l.summary.orders_in_period)}/{number(l.summary.capacity_period)} ({percent(l.summary.capacity_utilization)}) trong {l.summary.period.label.toLowerCase()}</p>} />
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <Card className="xl:col-span-5" title={`Danh sách sản phẩm (${l.items.length})`} icon={<Package className="h-5 w-5" />} actions={
                <>
                  <label htmlFor="pr-status" className="sr-only">Trạng thái</label>
                  <Select id="pr-status" className="w-44" value={f.status} onChange={(e) => setF({ status: e.target.value, id: null })}>
                    <option value="">Tất cả trạng thái</option><option value="active">Đang bán</option><option value="coming_soon">Sắp ra mắt</option><option value="paused">Tạm ngưng</option><option value="discontinued">Ngừng bán</option>
                  </Select>
                </>
              } bodyClassName="space-y-3 p-3">
                {l.items.length ? l.items.map((p) => (
                  <button key={p.id} type="button" onClick={() => setF({ id: p.id })} aria-pressed={p.id === selectedId} className={`block w-full rounded-lg border p-4 text-left transition-colors ${p.id === selectedId ? "border-primary ring-2 ring-primary/15" : "border-border hover:border-primary/40"}`}>
                    <div className="flex items-start gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary"><Layers3 className="h-5 w-5" aria-hidden /></span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="truncate text-base font-bold text-navy">{p.name}</p>
                          <StatusBadge tone={STATUS_TONE[p.status] ?? "neutral"}>{p.status_label}</StatusBadge>
                        </div>
                        <p className="truncate text-[13px] text-muted">{p.sku} · {p.brand_name}{p.description ? ` · ${p.description}` : ""}</p>
                      </div>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                      <div><dt className="text-xs text-muted">Giá bán</dt><dd className="font-bold text-navy">{money(p.price_minor)}</dd></div>
                      <div><dt className="text-xs text-muted">Chi phí biến đổi</dt><dd className="font-bold text-navy">{money(p.variable_cost_minor)}</dd></div>
                      <div><dt className="text-xs text-muted">Ưu đãi hiệu lực</dt><dd className="font-bold text-navy">{p.active_offers}</dd></div>
                      <div><dt className="text-xs text-muted">Năng lực phục vụ</dt><dd className="font-bold text-navy">{capText(p.capacity_daily)}</dd></div>
                    </dl>
                  </button>
                )) : (
                  <div className="py-8 text-center text-sm text-muted">Không có sản phẩm khớp bộ lọc. {l.can.create ? <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setModal("create")}>Thêm sản phẩm</button> : null}</div>
                )}
              </Card>

              <div className="xl:col-span-7">
                {!selectedId ? <Card><p className="text-sm text-muted">Chọn một sản phẩm để xem chi tiết.</p></Card> : (
                  <ApiState state={detail} skeletonRows={10}>
                    {(p) => <ProductDetail p={p} tab={f.tab} onTab={(t) => setF({ tab: t })} onReload={reloadAll} />}
                  </ApiState>
                )}
              </div>
            </div>
            <CreateProductModal open={modal === "create"} onClose={() => setModal(null)} brands={l.brands} onDone={(id) => { setModal(null); toast.push({ tone: "success", title: "Đã thêm sản phẩm", detail: "Phiên bản giá 1 đã được tạo." }); setF({ id }); reloadAll(); }} />
          </div>
        )}
      </ApiState>
      {d ? (
        <>
          <PriceModal open={modal === "price"} p={d} onClose={() => setModal(null)} onDone={(v) => { setModal(null); toast.push({ tone: "success", title: `Đã tạo phiên bản giá v${v}`, detail: "Lịch sử giá cũ vẫn được giữ." }); reloadAll(); }} />
          <OfferModal open={modal === "offer"} p={d} onClose={() => setModal(null)} onDone={() => { setModal(null); toast.push({ tone: "success", title: "Đã tạo ưu đãi nháp", detail: "Ưu đãi chỉ phát hành được khi claim đã xác minh và thời gian hợp lệ." }); setF({ tab: "offers" }); reloadAll(); }} />
        </>
      ) : null}
    </>
  );
}

function ProductDetail({ p, tab, onTab, onReload }: { p: Detail; tab: string; onTab: (t: string) => void; onReload: () => void }) {
  const active = p.offers.filter((o) => o.display.code === "active" || o.display.code === "scheduled");
  const specs = p.evidence_claims.filter((c) => c.status.code === "ok");
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary"><Layers3 className="h-6 w-6" aria-hidden /></span>
          <div className="min-w-0">
            <h2 className="text-xl font-bold text-navy">Chi tiết sản phẩm: {p.name}</h2>
            <p className="text-sm text-muted">{p.description ?? `${p.sku} · ${p.brand_name}`}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge tone={STATUS_TONE[p.status] ?? "neutral"}>{p.status_label}</StatusBadge>
          <MoreVertical className="h-5 w-5 text-muted" aria-hidden />
        </div>
      </div>
      {p.open_price_conflict_id ? (
        <Notice tone="danger" className="mt-4" title="Giá sản phẩm đang có mâu thuẫn tri thức">
          Mẫu và ưu đãi có nhắc giá bị chặn xuất bản; sửa giá cũng bị khoá đến khi giải quyết. <Link href={`/knowledge/conflicts/${p.open_price_conflict_id}`} className="font-semibold text-primary hover:underline">Giải quyết mâu thuẫn</Link>
        </Notice>
      ) : null}
      <Tabs className="mt-4" value={tab} onChange={onTab} tabs={TABS.map((t) => ({ key: t.key, label: t.label, badge: t.key === "evidence" && p.blocked_creatives.length ? <span className="rounded-full bg-danger-soft px-1.5 text-xs font-bold text-danger">{p.blocked_creatives.length}</span> : t.key === "offers" ? <span className="rounded-full bg-subtle px-1.5 text-xs text-muted">{p.offers.length}</span> : undefined }))} />
      <div className="pt-4">
        {tab === "prices" ? <PriceTable p={p} /> : tab === "offers" ? <OffersPanel p={p} onReload={onReload} /> : tab === "capacity" ? <CapacityPanel p={p} /> : tab === "evidence" ? <EvidencePanel p={p} /> : tab === "history" ? (
          p.history.length ? <AuditTimeline items={p.history.map((h) => ({ at: dateTime(h.at), actor: h.actor ?? undefined, title: h.summary, detail: `${h.object_type === "offer" ? "Ưu đãi" : "Sản phẩm"} ${h.object_id}` }))} /> : <p className="text-sm text-muted">Chưa có thay đổi nào được ghi từ hệ thống. Lịch sử giá xem ở tab Giá và phiên bản.</p>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section className="rounded-lg border border-border p-4">
                <h3 className="mb-1 flex items-center gap-2 font-bold text-navy"><Package className="h-4 w-4 text-primary" aria-hidden />Thông tin chung</h3>
                <KeyValue items={[
                  { label: "Mã sản phẩm", value: p.sku },
                  { label: "Thương hiệu", value: p.brand_name },
                  { label: "Phiên bản giá hiện tại", value: `v${p.current_version}` },
                  { label: "Giá bán", value: moneyFull(p.price_minor) },
                  { label: "Chi phí biến đổi", value: moneyFull(p.variable_cost_minor) },
                  { label: "Đóng góp mỗi đơn", value: `${moneyFull(p.contribution_minor)} (${percent(p.contribution_margin)})` },
                  { label: "Tồn kho", value: p.inventory === null ? "Không quản lý tồn kho" : number(p.inventory) }
                ]} />
              </section>
              <section className="rounded-lg border border-border p-4">
                <h3 className="mb-2 flex items-center gap-2 font-bold text-navy"><ShieldCheck className="h-4 w-4 text-primary" aria-hidden />Thông số chính đã xác minh</h3>
                {specs.length ? (
                  <ul className="space-y-2 text-sm">
                    {specs.slice(0, 6).map((c) => <li key={c.id} className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /><span><b className="text-navy">{c.subject}:</b> {c.value}</span></li>)}
                  </ul>
                ) : <p className="text-sm text-muted">Chưa có thông tin nào được xác minh trong Bộ não doanh nghiệp.</p>}
                <Link href={`/knowledge?product=${p.id}`} className="mt-3 inline-block text-sm font-semibold text-primary hover:underline">Xem tri thức của sản phẩm</Link>
              </section>
            </div>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section className="rounded-lg border border-border p-4">
                <h3 className="mb-2 flex items-center gap-2 font-bold text-navy"><Tag className="h-4 w-4 text-primary" aria-hidden />Bảng giá theo phiên bản</h3>
                <PriceTable p={p} compact />
              </section>
              <section className="rounded-lg border border-border p-4">
                <h3 className="mb-2 flex items-center gap-2 font-bold text-navy"><Gift className="h-4 w-4 text-primary" aria-hidden />Ưu đãi còn hiệu lực ({active.length})</h3>
                {active.length ? (
                  <ul className="space-y-2">
                    {active.map((o) => (
                      <li key={o.id}>
                        <button type="button" onClick={() => onTab("offers")} className="flex w-full items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-left hover:bg-subtle">
                          <span className="min-w-0"><span className="block truncate text-sm font-semibold text-navy">{o.name}</span><span className="block text-xs text-muted">{o.conditions ?? "Không ghi điều kiện"}, đến {dateTime(o.end_at)}</span></span>
                          <StatusBadge tone={o.display.tone}>{o.display.label}</StatusBadge>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Không có ưu đãi đang hiệu lực.</p>}
              </section>
            </div>
            <CapacityPanel p={p} compact />
          </div>
        )}
      </div>
    </Card>
  );
}

function PriceTable({ p, compact }: { p: Detail; compact?: boolean }) {
  const rows = compact ? p.price_versions.slice(0, 4) : p.price_versions;
  return rows.length ? (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-table-head text-left text-navy">
          <tr><th scope="col" className="px-3 py-2 font-semibold">Phiên bản</th><th scope="col" className="px-3 py-2 font-semibold">Hiệu lực từ</th><th scope="col" className="px-3 py-2 text-right font-semibold">Giá bán</th><th scope="col" className="px-3 py-2 text-right font-semibold">Chi phí biến đổi</th>{!compact ? <><th scope="col" className="px-3 py-2 font-semibold">Lý do</th><th scope="col" className="px-3 py-2 font-semibold">Người xác minh</th></> : null}</tr>
        </thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.id} className={`border-t border-border ${v.is_current ? "bg-primary-soft" : ""}`}>
              <td className="px-3 py-2 font-semibold text-navy">v{v.version_no}{v.is_current ? <span className="ml-1.5 text-xs font-semibold text-primary">hiện tại</span> : null}</td>
              <td className="whitespace-nowrap px-3 py-2 text-[13px]">{dateTime(v.effective_at)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{money(v.price_minor)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{money(v.variable_cost_minor)}</td>
              {!compact ? <><td className="max-w-[220px] px-3 py-2 text-[13px] text-muted">{v.reason ?? "Không ghi"}{v.condition ? ` · Điều kiện: ${v.condition}` : ""}</td><td className="px-3 py-2 text-[13px]">{v.verified_by_name ?? "Chưa xác minh"}</td></> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : <p className="text-sm text-muted">Chưa có phiên bản giá.</p>;
}

function CapacityPanel({ p, compact }: { p: Detail; compact?: boolean }) {
  const c = p.capacity;
  return (
    <section className={compact ? "rounded-lg border border-border p-4" : ""}>
      <h3 className="mb-3 flex items-center gap-2 font-bold text-navy"><Users className="h-4 w-4 text-primary" aria-hidden />Năng lực phục vụ · {c.period.label}</h3>
      {c.capacity_daily === null ? <p className="text-sm text-muted">Sản phẩm chưa khai báo năng lực phục vụ.</p> : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="sm:col-span-1">
            <p className="text-sm">Đang sử dụng: <b className="text-navy">{number(c.orders_in_period)} / {number(c.capacity_daily * c.period.days_elapsed)}</b></p>
            <div className="mt-2"><ProgressBar value={c.utilization} tone={c.utilization !== null && c.utilization > 0.9 ? "danger" : c.utilization !== null && c.utilization > 0.75 ? "warning" : "info"} label="Tỷ lệ sử dụng năng lực" /></div>
            <p className="mt-1 text-xs font-semibold text-primary">{percent(c.utilization)}</p>
          </div>
          <div><p className="text-xs text-muted">Còn khả dụng trong kỳ</p><p className="text-lg font-bold text-navy">{number(c.remaining_in_period)} đơn</p><p className="text-xs text-muted">Năng lực {number(c.capacity_daily)}/ngày × {c.period.days_total} ngày</p></div>
          <div><p className="text-xs text-muted">Dự phóng cuối kỳ</p><p className="text-lg font-bold text-navy">≈ {number(c.projected_orders)} đơn</p><p className="text-xs text-muted">{c.projection_note}</p></div>
        </div>
      )}
      {!compact ? <p className="mt-3 text-xs text-muted">Định nghĩa: {c.definition}. Nguồn: đơn hàng CRM đã thanh toán.</p> : null}
    </section>
  );
}

function OffersPanel({ p, onReload }: { p: Detail; onReload: () => void }) {
  const toast = useToast();
  const { can } = useSession();
  const [confirm, setConfirm] = React.useState<Offer | null>(null);
  const publish = useAction(async (key: string, o: Offer) => (await api.post<{ status: string }>(`/offers/${o.id}/publish`, { version: o.version }, key)).data);
  return p.offers.length ? (
    <div className="space-y-3">
      {p.offers.map((o) => {
        const failed = o.publish_checks.filter((c) => !c.ok);
        const reason = !can("product.manage") ? "Bạn không có quyền phát hành ưu đãi" : o.status !== "draft" ? (o.display.code === "expired" ? "Ưu đãi đã hết hạn, không phát hành" : "Ưu đãi đã phát hành") : failed.length ? `Chưa đạt: ${failed.map((x) => x.label).join("; ")}` : null;
        return (
          <section key={o.id} className="rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-bold text-navy">{o.name}</p>
                <p className="text-xs text-muted">{dateTime(o.start_at)} đến {dateTime(o.end_at)}{BigInt(o.discount_minor) > 0n ? ` · giảm ${moneyFull(o.discount_minor)}` : ""}{o.conditions ? ` · ${o.conditions}` : ""}</p>
              </div>
              <StatusBadge tone={o.display.tone}>{o.display.label}</StatusBadge>
            </div>
            <div className="mt-3">
              <p className="mb-1 text-xs font-semibold text-muted">Claim bằng chứng</p>
              {o.claims.length ? <ul className="space-y-1 text-sm">{o.claims.map((c) => <li key={c.id} className="flex flex-wrap items-center justify-between gap-2"><span>{c.subject}: {c.value}</span><ClaimStatusBadge status={c.status} /></li>)}</ul> : <p className="text-sm text-warning">Chưa gắn claim nào.</p>}
            </div>
            {o.status === "draft" ? (
              <div className="mt-3 space-y-3">
                <CheckList items={o.publish_checks.map((c) => ({ label: c.label, ok: c.ok, detail: c.detail }))} />
                <Button variant="primary" size="sm" onClick={() => setConfirm(o)} disabledReason={reason}>Phát hành ưu đãi</Button>
              </div>
            ) : null}
          </section>
        );
      })}
      <Modal open={Boolean(confirm)} onClose={() => setConfirm(null)} size="sm" title="Phát hành ưu đãi" footer={<><Button onClick={() => setConfirm(null)}>Huỷ</Button><Button variant="primary" loading={publish.pending} onClick={async () => {
        const r = await publish.run(confirm!);
        if (r) { setConfirm(null); toast.push({ tone: "success", title: "Đã phát hành ưu đãi" }); onReload(); }
      }}>Phát hành</Button></>}>
        {confirm ? <p className="text-sm">Phát hành <b>{confirm.name}</b> từ {dateTime(confirm.start_at)} đến {dateTime(confirm.end_at)}. Hệ thống kiểm tra lại claim và thời gian ngay khi gửi.</p> : null}
        {publish.error ? <Notice tone="danger" className="mt-3">{errMsg(publish.error)}</Notice> : null}
      </Modal>
    </div>
  ) : <p className="text-sm text-muted">Sản phẩm chưa có ưu đãi nào.</p>;
}

function EvidencePanel({ p }: { p: Detail }) {
  return (
    <div className="space-y-5">
      {p.blocked_creatives.length ? (
        <Notice tone="danger" title={`${p.blocked_creatives.length} mẫu quảng cáo bị chặn xuất bản`}>Thư viện vẫn giữ mẫu và ảnh cũ, nhưng kiểm tra trước khi xuất bản sẽ chặn vì thông tin hết hạn, chưa xác minh hoặc đang mâu thuẫn.</Notice>
      ) : <Notice tone="success">Không có mẫu quảng cáo nào của sản phẩm bị chặn vì bằng chứng.</Notice>}
      <section>
        <h3 className="mb-2 font-bold text-navy">Kiểm tra mẫu quảng cáo dùng sản phẩm</h3>
        <ul className="space-y-2">
          {p.creative_evidence.map((c) => (
            <li key={c.version_id} className={`rounded-lg border p-3 ${c.blocked ? "border-danger/40 bg-danger-soft/40" : "border-border"}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/creatives/${c.creative_id}`} className="font-semibold text-navy hover:text-primary">{c.name} · v{c.version_no}</Link>
                {c.blocked ? <StatusBadge tone="danger" icon={<XCircle className="h-3.5 w-3.5" />}>Bị chặn</StatusBadge> : c.issues.length ? <StatusBadge tone="warning">Cần lưu ý</StatusBadge> : <StatusBadge tone="success">Đủ bằng chứng</StatusBadge>}
              </div>
              {c.issues.length ? <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[13px]">{c.issues.map((i) => <li key={`${i.code}-${i.ref}`} className={i.severity === "block" ? "text-danger" : "text-warning"}>{i.message}</li>)}</ul> : null}
            </li>
          ))}
          {!p.creative_evidence.length ? <li className="text-sm text-muted">Chưa có mẫu quảng cáo nào dùng sản phẩm này.</li> : null}
        </ul>
      </section>
      <section>
        <h3 className="mb-2 font-bold text-navy">Claim bằng chứng của sản phẩm ({p.evidence_claims.length})</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-table-head text-left text-navy"><tr><th scope="col" className="px-3 py-2 font-semibold">Nội dung</th><th scope="col" className="px-3 py-2 font-semibold">Nguồn</th><th scope="col" className="px-3 py-2 font-semibold">Hiệu lực</th><th scope="col" className="px-3 py-2 font-semibold">Trạng thái</th></tr></thead>
            <tbody>
              {p.evidence_claims.map((c) => (
                <tr key={c.id} className="border-t border-border">
                  <td className="px-3 py-2"><b className="text-navy">{c.subject}</b><span className="block text-[13px]">{c.value}</span></td>
                  <td className="px-3 py-2 text-[13px] text-muted">{c.document_title}<span className="block text-xs">{c.source_span}</span></td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs">{fmtDay(c.valid_from)}{c.valid_until ? ` → ${fmtDay(c.valid_until)}` : ""}</td>
                  <td className="px-3 py-2"><ClaimStatusBadge status={c.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function CreateProductModal({ open, onClose, brands, onDone }: { open: boolean; onClose: () => void; brands: { id: string; name: string }[]; onDone: (id: string) => void }) {
  const { session } = useSession();
  const currency = session?.current?.tenant.currency ?? "VND";
  const empty = { brand: "", sku: "", name: "", description: "", price: "", cost: "", capacity: "", inventory: "", status: "active" };
  const [v, setV] = React.useState(empty);
  React.useEffect(() => { if (open) setV({ ...empty, brand: brands[0]?.id ?? "" }); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  const intOrNull = (s: string) => (s.trim() === "" ? null : Number(s.trim()));
  const act = useAction(async (key: string) => (await api.post<{ id: string }>("/products", { brand_id: v.brand, sku: v.sku.trim(), name: v.name.trim(), description: v.description.trim() || null, price_minor: digits(v.price), variable_cost_minor: digits(v.cost || "0"), currency, capacity_daily: intOrNull(v.capacity), inventory: intOrNull(v.inventory), status: v.status }, key)).data);
  const isMoney = (s: string) => /^\d{1,18}$/.test(digits(s));
  const isInt = (s: string) => s.trim() === "" || /^\d+$/.test(s.trim());
  const why = !v.brand ? "Chọn thương hiệu" : !/^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/.test(v.sku.trim()) ? "SKU 2-40 ký tự: chữ, số, dấu chấm, gạch" : v.name.trim().length < 2 ? "Tên sản phẩm tối thiểu 2 ký tự" : !isMoney(v.price) ? "Giá bán là số nguyên không âm" : v.cost && !isMoney(v.cost) ? "Chi phí biến đổi là số nguyên không âm" : !isInt(v.capacity) || !isInt(v.inventory) ? "Năng lực và tồn kho là số nguyên không âm" : null;
  return (
    <Modal open={open} onClose={onClose} title="Thêm sản phẩm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) onDone(r.id); }}>Thêm sản phẩm</Button></>}>
      <div className="space-y-4">
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Thương hiệu" required htmlFor="np-brand" error={act.error?.fieldErrors?.brand_id}><Select id="np-brand" value={v.brand} onChange={set("brand")}>{brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
          <Field label="SKU" required htmlFor="np-sku" hint="Duy nhất trong doanh nghiệp, tự viết hoa" error={act.error?.fieldErrors?.sku}><Input id="np-sku" value={v.sku} maxLength={40} onChange={set("sku")} /></Field>
          <Field label="Tên sản phẩm" required htmlFor="np-name" className="sm:col-span-2" error={act.error?.fieldErrors?.name}><Input id="np-name" value={v.name} maxLength={160} onChange={set("name")} /></Field>
          <Field label="Giá bán" required htmlFor="np-price" hint={`Đơn vị ${currency}`} error={act.error?.fieldErrors?.price_minor}><Input id="np-price" inputMode="numeric" value={v.price} onChange={set("price")} suffix={currency} /></Field>
          <Field label="Chi phí biến đổi mỗi đơn" htmlFor="np-cost" error={act.error?.fieldErrors?.variable_cost_minor}><Input id="np-cost" inputMode="numeric" value={v.cost} onChange={set("cost")} suffix={currency} /></Field>
          <Field label="Năng lực phục vụ/ngày" htmlFor="np-cap" error={act.error?.fieldErrors?.capacity_daily}><Input id="np-cap" inputMode="numeric" value={v.capacity} onChange={set("capacity")} /></Field>
          <Field label="Tồn kho" htmlFor="np-inv" hint="Bỏ trống nếu là dịch vụ" error={act.error?.fieldErrors?.inventory}><Input id="np-inv" inputMode="numeric" value={v.inventory} onChange={set("inventory")} /></Field>
          <Field label="Trạng thái" htmlFor="np-status"><Select id="np-status" value={v.status} onChange={set("status")}><option value="active">Đang bán</option><option value="coming_soon">Sắp ra mắt</option><option value="paused">Tạm ngưng</option></Select></Field>
        </div>
        <Field label="Mô tả ngắn" htmlFor="np-desc"><Textarea id="np-desc" rows={2} maxLength={500} value={v.description} onChange={set("description")} /></Field>
      </div>
    </Modal>
  );
}

function PriceModal({ open, p, onClose, onDone }: { open: boolean; p: Detail; onClose: () => void; onDone: (v: number) => void }) {
  const [price, setPrice] = React.useState("");
  const [cost, setCost] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) { setPrice(p.price_minor); setCost(p.variable_cost_minor); setReason(""); } }, [open, p.price_minor, p.variable_cost_minor]);
  const act = useAction(async (key: string) => (await api.patch<{ current_version: number }>(`/products/${p.id}`, { version: p.version, price_minor: digits(price), variable_cost_minor: digits(cost), reason: reason.trim() }, key)).data);
  const isMoney = (s: string) => /^\d{1,18}$/.test(digits(s));
  const changed = digits(price) !== p.price_minor || digits(cost) !== p.variable_cost_minor;
  const why = p.can.edit_price_reason ?? (!isMoney(price) || !isMoney(cost) ? "Giá và chi phí là số nguyên không âm" : !changed ? "Chưa thay đổi giá hoặc chi phí" : reason.trim().length < 5 ? "Ghi lý do ít nhất 5 ký tự" : null);
  return (
    <Modal open={open} onClose={onClose} size="sm" title={`Sửa giá theo phiên bản: ${p.name}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) onDone(r.current_version); }}>Lưu phiên bản giá mới</Button></>}>
      <div className="space-y-4">
        <p className="text-sm">Phiên bản hiện tại v{p.current_version}: giá {moneyFull(p.price_minor)}, chi phí biến đổi {moneyFull(p.variable_cost_minor)}. Lưu sẽ tạo phiên bản mới, không ghi đè lịch sử.</p>
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <Field label="Giá bán mới" required htmlFor="pp-price"><Input id="pp-price" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} suffix={p.currency} /></Field>
        <Field label="Chi phí biến đổi mới" required htmlFor="pp-cost"><Input id="pp-cost" inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value)} suffix={p.currency} /></Field>
        <Field label="Lý do" required htmlFor="pp-reason" error={act.error?.fieldErrors?.reason}><Input id="pp-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function OfferModal({ open, p, onClose, onDone }: { open: boolean; p: Detail; onClose: () => void; onDone: () => void }) {
  const today = useToday();
  const [v, setV] = React.useState({ name: "", start: "", end: "", discount: "0", conditions: "" });
  const [claims, setClaims] = React.useState<string[]>([]);
  React.useEffect(() => { if (open) { setV({ name: "", start: today, end: "", discount: "0", conditions: "" }); setClaims([]); } }, [open, today]);
  const act = useAction(async (key: string) => (await api.post(`/products/${p.id}/offers`, { name: v.name.trim(), start_at: v.start, end_at: v.end, discount_minor: digits(v.discount || "0"), conditions: v.conditions.trim() || null, claim_ids: claims }, key)).data);
  const why = v.name.trim().length < 3 ? "Tên ưu đãi tối thiểu 3 ký tự" : !v.start || !v.end ? "Chọn ngày bắt đầu và kết thúc" : v.end < v.start ? "Ngày hết ưu đãi phải sau ngày bắt đầu" : v.end < today ? "Ngày kết thúc đã qua" : !/^\d{1,18}$/.test(digits(v.discount || "0")) ? "Mức giảm là số nguyên không âm" : BigInt(digits(v.discount || "0")) > BigInt(p.price_minor) ? "Mức giảm lớn hơn giá bán" : null;
  return (
    <Modal open={open} onClose={onClose} title={`Tạo ưu đãi cho ${p.name}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={why} onClick={async () => { const r = await act.run(); if (r) onDone(); }}>Tạo ưu đãi nháp</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Ưu đãi mới luôn là nháp. Chỉ phát hành được khi có claim bằng chứng đã xác minh, còn hiệu lực phủ hết thời gian ưu đãi và ngày kết thúc chưa qua.</Notice>
        {act.error ? <Notice tone="danger">{errMsg(act.error)}</Notice> : null}
        <Field label="Tên ưu đãi" required htmlFor="of-name" error={act.error?.fieldErrors?.name}><Input id="of-name" value={v.name} maxLength={160} onChange={(e) => setV((x) => ({ ...x, name: e.target.value }))} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Bắt đầu" required htmlFor="of-start" error={act.error?.fieldErrors?.start_at}><Input id="of-start" type="date" value={v.start} onChange={(e) => setV((x) => ({ ...x, start: e.target.value }))} /></Field>
          <Field label="Kết thúc" required htmlFor="of-end" error={act.error?.fieldErrors?.end_at}><Input id="of-end" type="date" value={v.end} onChange={(e) => setV((x) => ({ ...x, end: e.target.value }))} /></Field>
          <Field label="Mức giảm" htmlFor="of-disc" error={act.error?.fieldErrors?.discount_minor}><Input id="of-disc" inputMode="numeric" value={v.discount} onChange={(e) => setV((x) => ({ ...x, discount: e.target.value }))} suffix={p.currency} /></Field>
        </div>
        <Field label="Điều kiện áp dụng" htmlFor="of-cond"><Textarea id="of-cond" rows={2} maxLength={500} value={v.conditions} onChange={(e) => setV((x) => ({ ...x, conditions: e.target.value }))} /></Field>
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold text-navy">Claim bằng chứng</legend>
          {p.evidence_claims.length ? (
            <ul className="max-h-52 space-y-1.5 overflow-y-auto">
              {p.evidence_claims.map((c) => (
                <li key={c.id}>
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" checked={claims.includes(c.id)} onChange={(e) => setClaims((x) => (e.target.checked ? [...x, c.id] : x.filter((y) => y !== c.id)))} />
                    <span className="min-w-0 flex-1">{c.subject}: {c.value}</span>
                    <ClaimStatusBadge status={c.status} />
                  </label>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">Sản phẩm chưa có claim. Có thể tạo nháp và gắn bằng chứng sau khi nạp tài liệu.</p>}
        </fieldset>
        <p className="text-xs text-muted"><CircleDollarSign className="mr-1 inline h-3.5 w-3.5" aria-hidden />Ngày tính theo giờ doanh nghiệp: bắt đầu 00:00, kết thúc 23:59:59.</p>
      </div>
    </Modal>
  );
}
