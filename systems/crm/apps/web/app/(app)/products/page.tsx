"use client";
/**
 * M19 Danh mục sản phẩm và bảng giá: CRM đọc danh mục chuẩn (mã, gói, phiên bản giá, hiệu lực, quyền lợi, tiền tệ, điều kiện bán).
 * Hành động chính: Đề xuất cập nhật giá (đi qua phê duyệt). Báo giá đã phát hành giữ snapshot giá, không đổi ngầm.
 */
import * as React from "react";
import Link from "next/link";
import { Send, Tag } from "lucide-react";
import { Button, Card, DataTable, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, Money, StatusPill, type MemberLite } from "@/components/common";
import { G5SubNav, dateTimeText, pctText, type Policy } from "@/components/g5-common";
import { api, newIdempotencyKey, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dmy } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";

interface Price { id: string; product_id: string; price_version: number; price: string; currency: string; tax_state: string; tax_rate: string | null; tax_note: string | null; effective_from: string; effective_to: string | null; status: string }
interface Change { id: string; proposed_price: string | null; currency: string; effective_from: string | null; reason: string; status: string; status_label: string; requested_by: string; requested_at: string | null; decided_at: string | null; decision_reason: string | null; approval_id: string | null; requested_by_member: MemberLite | null; decided_by_member: MemberLite | null }
interface Product { id: string; sku: string; name: string; kind: string; segment: string; description: string | null; benefits: string[]; unit: string; duration_months: number | null; sale_conditions: string | null; active: boolean; catalog_source: string; catalog_ref: string | null; catalog_synced_at: string | null; current_price: Price | null; scheduled_prices: Price[]; prices: Price[]; price_changes: Change[]; pending_change: Change | null }
interface Data { items: Product[]; policy: Policy; can_propose: boolean; can_approve: boolean; today: string }

const KIND: Record<string, string> = { course: "Khoá học", coaching: "Coaching", service: "Dịch vụ", software: "Phần mềm", membership: "Thành viên" };
const SEGMENT: Record<string, string> = { b2c: "Cá nhân", b2b: "Doanh nghiệp", both: "Cá nhân và doanh nghiệp" };
const PRICE_STATUS: Record<string, string> = { active: "Đang hiệu lực", scheduled: "Chờ hiệu lực", retired: "Hết hiệu lực" };

export default function ProductsPage() {
  const state = useApi<Data>("/products");
  const [url, setUrl] = useUrlState({ product: "" });
  const [proposeOpen, setProposeOpen] = React.useState(false);
  useRealtime(["approval.updated"], () => state.reload());
  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        code="M19"
        title="Danh mục sản phẩm và bảng giá"
        subtitle="Mã sản phẩm · Theo quyền và phạm vi được cấp"
        actions={<Button variant="primary" size="lg" icon={<Send className="h-4 w-4" />} disabledReason={!state.data ? "Đang tải danh mục" : state.data.can_propose ? null : "Vai trò của bạn không có quyền đề xuất giá (trưởng nhóm hoặc giám đốc kinh doanh)"} onClick={() => setProposeOpen(true)}>Đề xuất cập nhật giá</Button>}
      />
      <G5SubNav />
      <ApiState state={state}>
        {(d) => {
          const sel = d.items.find((p) => p.id === url.product) ?? null;
          const cols: Column<Product>[] = [
            { key: "sku", header: "Mã", cell: (p) => <span className="font-mono font-semibold text-navy">{p.sku}</span> },
            { key: "name", header: "Sản phẩm", cell: (p) => <span><span className="font-semibold text-navy">{p.name}</span><span className="block text-xs text-muted">{KIND[p.kind] ?? p.kind} · {SEGMENT[p.segment] ?? p.segment}{p.active ? "" : " · Ngừng bán"}</span></span> },
            { key: "unit", header: "Đơn vị", cell: (p) => p.unit },
            { key: "price", header: "Giá trước thuế", align: "right", cell: (p) => (p.current_price ? <Money value={p.current_price.price} currency={p.current_price.currency} /> : <span className="text-muted">Chưa có giá hiệu lực</span>) },
            { key: "tax", header: "Thuế", cell: (p) => (p.current_price?.tax_state === "configured" ? `${pctText(p.current_price.tax_rate)} (cấu hình)` : <StatusPill status="not_configured" label="Chưa cấu hình thuế" tone="warning" />) },
            { key: "version", header: "Phiên bản giá", cell: (p) => (p.current_price ? <span>v{p.current_price.price_version}<span className="block text-xs text-muted">từ {dmy(p.current_price.effective_from)}</span></span> : "Chưa có") },
            { key: "change", header: "Đề xuất", cell: (p) => (p.pending_change ? <StatusPill status="pending" label={`Chờ duyệt: ${Number(p.pending_change.proposed_price).toLocaleString("vi-VN")} đ`} /> : p.scheduled_prices.length ? <StatusPill status="queued" label={`Giá mới từ ${dmy(p.scheduled_prices[0].effective_from)}`} /> : <span className="text-xs text-muted">Không có</span>) }
          ];
          return (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
              <div className="min-w-0 space-y-5">
                <Card title="Danh mục chuẩn · Chế độ đọc" subtitle={`Nguồn: ${d.items[0]?.catalog_source === "catalog_demo" ? "danh mục mô phỏng" : d.items[0]?.catalog_source ?? "chưa rõ"}`} icon={<Tag className="h-5 w-5" />}>
                  <DataTable
                    columns={cols}
                    rows={d.items}
                    rowKey={(p) => p.id}
                    onRowClick={(p) => setUrl({ product: p.id })}
                    caption="Danh mục sản phẩm và giá đang hiệu lực"
                    mobileCard={(p) => (
                      <div className="space-y-1">
                        <p className="flex justify-between gap-2"><span className="font-semibold text-navy">{p.name}</span><span className="font-mono text-xs text-muted">{p.sku}</span></p>
                        <p className="text-sm">{p.current_price ? <Money value={p.current_price.price} currency={p.current_price.currency} /> : "Chưa có giá"} · v{p.current_price?.price_version ?? "?"}</p>
                        {p.current_price?.tax_state !== "configured" ? <StatusPill status="not_configured" label="Chưa cấu hình thuế" tone="warning" /> : null}
                      </div>
                    )}
                    footer={{ total: d.items.length, source: "Danh mục chuẩn (mô phỏng)", asOf: dateTimeText(d.items[0]?.catalog_synced_at) }}
                  />
                  {state.meta?.warnings?.length ? <Notice tone="warning" className="mt-4">Giá là dữ liệu thiết kế mô phỏng, không phải bảng giá bán chính thức.</Notice> : null}
                  <div className="mt-3"><MetaBar meta={state.meta} onRefresh={state.reload} label="Đồng bộ danh mục" /></div>
                </Card>
                <Card title="Quy tắc phiên bản">
                  <ul className="divide-y divide-border">
                    <li className="flex items-start justify-between gap-3 py-3"><span><span className="font-semibold text-navy">Báo giá đã phát hành giữ giá cũ</span><span className="block text-sm text-muted">Dòng báo giá lưu đơn giá, tên và phiên bản giá tại lúc soạn; không cập nhật ngầm theo danh mục mới.</span></span><StatusBadge tone="info">Snapshot</StatusBadge></li>
                    <li className="flex items-start justify-between gap-3 py-3"><span><span className="font-semibold text-navy">Cập nhật giá chuyển cho chủ danh mục</span><span className="block text-sm text-muted">CRM không tự sửa nguồn chuẩn; đề xuất giá cần giám đốc kinh doanh duyệt, người đề xuất không tự duyệt.</span></span><StatusBadge tone="warning">Cần duyệt</StatusBadge></li>
                  </ul>
                </Card>
              </div>
              <div className="min-w-0 space-y-5">
                {sel ? <ProductDetail p={sel} /> : <Card><EmptyHint icon={<Tag className="h-6 w-6" />} title="Chọn sản phẩm" description="Xem quyền lợi, điều kiện bán, lịch sử phiên bản giá và đề xuất giá." /></Card>}
                <Card title="Hạn mức giảm giá đang dùng" subtitle={d.policy.is_illustrative ? "Chính sách minh hoạ, cần chủ quy trình duyệt" : undefined}>
                  <ul className="space-y-2 text-sm">
                    {d.policy.tiers.map((t) => (
                      <li key={t.max_pct} className="flex justify-between gap-3"><span className="text-muted">Giảm đến {pctText(t.max_pct)}</span><span className="font-semibold text-navy">{t.label}</span></li>
                    ))}
                  </ul>
                </Card>
              </div>
              <ProposeModal open={proposeOpen} onClose={() => setProposeOpen(false)} products={d.items} initial={sel?.id ?? ""} today={d.today} onDone={() => { setProposeOpen(false); state.reload(); }} />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}

function ProductDetail({ p }: { p: Product }) {
  return (
    <Card title={p.name} subtitle={`${p.sku}${p.catalog_ref ? ` · ${p.catalog_ref}` : ""}`}>
      {p.description ? <p className="text-sm text-text">{p.description}</p> : null}
      <h3 className="mt-4 text-sm font-bold text-navy">Quyền lợi</h3>
      {p.benefits.length ? <ul className="mt-1 list-disc pl-5 text-sm">{p.benefits.map((b) => <li key={b}>{b}</li>)}</ul> : <p className="text-sm text-muted">Chưa có</p>}
      <h3 className="mt-4 text-sm font-bold text-navy">Điều kiện bán</h3>
      <p className="text-sm">{p.sale_conditions ?? "Chưa có"}</p>
      {p.current_price?.tax_note ? <Notice tone={p.current_price.tax_state === "configured" ? "info" : "warning"} className="mt-3">{p.current_price.tax_note}</Notice> : null}
      <h3 className="mt-4 text-sm font-bold text-navy">Phiên bản giá</h3>
      <ul className="mt-1 divide-y divide-border text-sm">
        {p.prices.map((x) => (
          <li key={x.id} className="flex items-center justify-between gap-2 py-2">
            <span>v{x.price_version} · <Money value={x.price} currency={x.currency} /><span className="block text-xs text-muted">{dmy(x.effective_from)}{x.effective_to ? ` đến ${dmy(x.effective_to)}` : " trở đi"}</span></span>
            <StatusPill status={x.status === "scheduled" ? "queued" : x.status === "retired" ? "expired" : "active"} label={PRICE_STATUS[x.status] ?? x.status} />
          </li>
        ))}
      </ul>
      <h3 className="mt-4 text-sm font-bold text-navy">Đề xuất cập nhật giá</h3>
      {p.price_changes.length ? (
        <ul className="mt-1 divide-y divide-border text-sm">
          {p.price_changes.map((c) => (
            <li key={c.id} className="py-2">
              <span className="flex items-center justify-between gap-2"><span><Money value={c.proposed_price} currency={c.currency} /> từ {dmy(c.effective_from)}</span><StatusPill status={c.status === "withdrawn" ? "cancelled" : c.status} label={c.status_label} /></span>
              <span className="block text-xs text-muted">{c.requested_by_member?.display_name ?? c.requested_by} · {dateTimeText(c.requested_at)} · {c.reason}</span>
              {c.decision_reason ? <span className="block text-xs text-muted">Quyết định: {c.decision_reason}</span> : null}
              {c.approval_id ? <Link href={`/approvals/${c.approval_id}`} className="text-xs font-semibold text-primary hover:underline">Xem yêu cầu duyệt</Link> : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">Chưa có đề xuất.</p>}
    </Card>
  );
}

function ProposeModal({ open, onClose, products, initial, today, onDone }: { open: boolean; onClose: () => void; products: Product[]; initial: string; today: string; onDone: () => void }) {
  const toast = useToast();
  const [form, setForm] = React.useState({ product_id: initial, proposed_price: "", effective_from: today, reason: "" });
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [pending, setPending] = React.useState(false);
  const key = React.useRef(newIdempotencyKey("pcr"));
  React.useEffect(() => {
    if (open) { setForm({ product_id: initial, proposed_price: "", effective_from: today, reason: "" }); setErr(null); key.current = newIdempotencyKey("pcr"); }
  }, [open, initial, today]);
  const cur = products.find((p) => p.id === form.product_id);
  const submit = async () => {
    if (pending) return;
    setErr(null);
    setPending(true);
    try {
      // Cùng một lần mở hộp thoại dùng chung Idempotency-Key: bấm lặp không tạo hai đề xuất
      await api.post(`/products/${form.product_id}/price-proposals`, { proposed_price: form.proposed_price.replace(/\D/g, ""), effective_from: form.effective_from, reason: form.reason }, key.current);
      toast.push({ tone: "success", title: "Đã gửi đề xuất giá", detail: "Chờ giám đốc kinh doanh duyệt" });
      onDone();
    } catch (e) {
      setErr(e as ApiError);
      key.current = newIdempotencyKey("pcr");
    } finally {
      setPending(false);
    }
  };
  const fe = err?.fieldErrors ?? {};
  return (
    <Modal open={open} onClose={onClose} title="Đề xuất cập nhật giá" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} onClick={submit} disabledReason={!form.product_id ? "Chọn sản phẩm" : !form.proposed_price ? "Nhập giá đề xuất" : form.reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : null}>Gửi đề xuất</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Đề xuất không đổi danh mục ngay. Giám đốc kinh doanh duyệt; người đề xuất không tự duyệt. Báo giá đã soạn giữ giá cũ.</Notice>
        {err && !Object.keys(fe).length ? <Notice tone="danger">{err.message}{err.code ? ` (mã ${err.code})` : ""}</Notice> : null}
        <Field label="Sản phẩm" htmlFor="pcr-product" required>
          <Select id="pcr-product" value={form.product_id} onChange={(e) => setForm({ ...form, product_id: e.target.value })}>
            <option value="">Chọn sản phẩm</option>
            {products.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
          </Select>
        </Field>
        {cur?.current_price ? <p className="text-sm text-muted">Giá hiện hành v{cur.current_price.price_version}: <Money value={cur.current_price.price} currency={cur.current_price.currency} /></p> : null}
        <Field label="Giá đề xuất trước thuế (VND)" htmlFor="pcr-price" required error={fe.proposed_price}>
          <Input id="pcr-price" inputMode="numeric" value={form.proposed_price} onChange={(e) => setForm({ ...form, proposed_price: e.target.value })} invalid={Boolean(fe.proposed_price)} suffix="đ" />
        </Field>
        <Field label="Hiệu lực từ" htmlFor="pcr-from" required error={fe.effective_from}>
          <Input id="pcr-from" type="date" min={today} value={form.effective_from} onChange={(e) => setForm({ ...form, effective_from: e.target.value })} invalid={Boolean(fe.effective_from)} />
        </Field>
        <Field label="Lý do" htmlFor="pcr-reason" required error={fe.reason}>
          <Textarea id="pcr-reason" rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} invalid={Boolean(fe.reason)} />
        </Field>
      </div>
    </Modal>
  );
}
