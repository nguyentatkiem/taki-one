"use client";
/**
 * Trình soạn phiên bản báo giá (M20): dòng hàng từ danh mục (đơn giá snapshot theo bảng giá đang hiệu lực, không nhập tay),
 * số lượng, giảm theo dòng hoặc toàn đơn, hiệu lực, điều khoản. Tính thử ngay bằng calculateQuote (decimal) trên trình duyệt;
 * máy chủ tính lại và là nguồn chuẩn khi lưu. Mất mạng: giữ nháp trên máy (taki_crm_draft:quote:<id>), nhãn "chưa lưu".
 */
import * as React from "react";
import { Plus, Save, Trash2 } from "lucide-react";
import { approvalTierFor, calculateQuote, type DiscountTier, type QuoteLineInput, type QuoteResult } from "@taki/domain";
import { Button, Card, Field, Input, Notice, Select, Textarea, cn } from "@taki/design-system";
import { Money, VersionConflict } from "@/components/common";
import { TotalsCard, pctText, type Policy, type QuoteVersion } from "@/components/g5-common";
import { api, newIdempotencyKey, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

export interface CatalogItem { id: string; sku: string; name: string; unit: string | null; kind: string; price: { price_version: number; price: string; currency: string; tax_state: string; tax_rate: string | null } | null }

type Mode = "none" | "pct" | "amount";
interface DraftLine { product_id: string; quantity: string; mode: Mode; value: string }
interface Draft { lines: DraftLine[]; order_mode: Mode; order_value: string; valid_until: string; payment_terms: string; terms: string; discount_reason: string; base_version: number }

const NUM = /^\d{1,15}(\.\d{1,2})?$/;
const draftKey = (quoteId: string) => `taki_crm_draft:quote:${quoteId}`;

function fromVersion(v: QuoteVersion | null, quoteVersion: number, today: string): Draft {
  const lines: DraftLine[] = (v?.lines ?? []).map((l) => ({ product_id: l.product_id, quantity: l.quantity ?? "1", mode: l.line_discount_pct ? "pct" : l.line_discount_amount ? "amount" : "none", value: l.line_discount_pct ?? l.line_discount_amount ?? "" }));
  return {
    lines: lines.length ? lines : [{ product_id: "", quantity: "1", mode: "none", value: "" }],
    order_mode: v?.order_discount_pct ? "pct" : v?.order_discount_amount ? "amount" : "none",
    order_value: v?.order_discount_pct ?? v?.order_discount_amount ?? "",
    valid_until: v?.valid_until && v.valid_until >= today ? v.valid_until : today,
    payment_terms: v?.payment_terms ?? "",
    terms: v?.terms ?? "",
    discount_reason: v?.discount_reason ?? "",
    base_version: quoteVersion
  };
}

function readDraft(quoteId: string): Draft | null {
  try {
    const raw = window.localStorage.getItem(draftKey(quoteId));
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

export function QuoteEditor({ quoteId, quoteCode, quoteVersion, currency, base, catalog, policy, today, onSaved, onCancel }: { quoteId: string; quoteCode: string; quoteVersion: number; currency: string; base: QuoteVersion | null; catalog: CatalogItem[]; policy: Policy; today: string; onSaved: (versionId: string) => void; onCancel: () => void }) {
  const online = useOnline();
  const [draft, setDraft] = React.useState<Draft>(() => fromVersion(base, quoteVersion, today));
  const [saved, setSaved] = React.useState<Draft | null>(null);
  const [dirty, setDirty] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const [pending, setPending] = React.useState(false);
  const key = React.useRef(newIdempotencyKey("qv"));
  React.useEffect(() => {
    const d = readDraft(quoteId);
    if (d) setSaved(d);
  }, [quoteId]);
  React.useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => {
      try { window.localStorage.setItem(draftKey(quoteId), JSON.stringify(draft)); } catch { /* bộ nhớ trình duyệt không khả dụng */ }
    }, 300);
    return () => clearTimeout(t);
  }, [draft, dirty, quoteId]);
  const update = (patch: Partial<Draft>) => { setDraft((d) => ({ ...d, ...patch })); setDirty(true); key.current = newIdempotencyKey("qv"); };
  const setLine = (i: number, patch: Partial<DraftLine>) => update({ lines: draft.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });

  // Tính thử phía trình duyệt (decimal); lỗi nhập hiển thị cạnh trường, máy chủ vẫn kiểm tra lại
  const local: Record<string, string> = {};
  const inputs: QuoteLineInput[] = [];
  draft.lines.forEach((l, i) => {
    const c = catalog.find((x) => x.id === l.product_id);
    if (!l.product_id) local[`lines.${i}.product_id`] = "Chọn sản phẩm";
    else if (!c?.price) local[`lines.${i}.product_id`] = "Sản phẩm chưa có giá hiệu lực";
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(l.quantity) || Number(l.quantity) <= 0) local[`lines.${i}.quantity`] = "Số lượng phải lớn hơn 0";
    if (l.mode !== "none" && !NUM.test(l.value)) local[`lines.${i}.discount`] = "Nhập số hợp lệ";
    if (c?.price && !local[`lines.${i}.quantity`] && !local[`lines.${i}.discount`]) {
      inputs.push({ product_id: c.id, product_version: c.price.price_version, product_name: c.name, quantity: l.quantity, unit_price: c.price.price, line_discount_pct: l.mode === "pct" ? l.value : null, line_discount_amount: l.mode === "amount" ? l.value : null, tax_rate: c.price.tax_state === "configured" ? c.price.tax_rate : null, tax_configured: c.price.tax_state === "configured" });
    }
  });
  if (draft.order_mode !== "none" && !NUM.test(draft.order_value)) local.order_discount = "Nhập số hợp lệ";
  let calc: QuoteResult | null = null;
  if (inputs.length === draft.lines.length && !local.order_discount) {
    try {
      calc = calculateQuote({ currency, lines: inputs, order_discount_pct: draft.order_mode === "pct" ? draft.order_value : null, order_discount_amount: draft.order_mode === "amount" ? draft.order_value : null });
      Object.assign(local, calc.errors);
    } catch {
      calc = null;
    }
  }
  const tier = calc ? approvalTierFor(calc.discount_pct, policy.tiers as DiscountTier[]) : null;
  const tierLabel = tier ? policy.tiers.find((t) => t.approver === tier)?.label ?? tier : null;
  if (tier && tier !== "none" && draft.discount_reason.trim().length < 5) local.discount_reason = "Giảm vượt hạn mức tự quyết cần lý do (tối thiểu 5 ký tự)";
  if (draft.payment_terms.trim().length < 3) local.payment_terms = "Nhập điều kiện thanh toán";
  if (draft.valid_until < today) local.valid_until = "Hiệu lực phải từ hôm nay trở đi";
  const server = error?.fieldErrors ?? {};
  const fe = (k: string) => server[k] ?? local[k] ?? null;
  const blocked = Object.keys(local).length > 0;

  const save = async () => {
    if (pending || blocked) return;
    setPending(true);
    setError(null);
    try {
      const body = {
        lines: draft.lines.map((l) => ({ product_id: l.product_id, quantity: l.quantity, ...(l.mode === "pct" ? { line_discount_pct: l.value } : {}), ...(l.mode === "amount" ? { line_discount_amount: l.value } : {}) })),
        ...(draft.order_mode === "pct" ? { order_discount_pct: draft.order_value } : {}),
        ...(draft.order_mode === "amount" ? { order_discount_amount: draft.order_value } : {}),
        valid_until: draft.valid_until,
        payment_terms: draft.payment_terms,
        terms: draft.terms.trim() || null,
        discount_reason: draft.discount_reason.trim() || null,
        expected_version: draft.base_version
      };
      const r = await api.post<{ version_id: string }>(`/quotes/${quoteId}/versions`, body, key.current);
      try { window.localStorage.removeItem(draftKey(quoteId)); } catch { /* bỏ qua */ }
      setDirty(false);
      onSaved(r.data.version_id);
    } catch (e) {
      setError(e as ApiError);
      key.current = newIdempotencyKey("qv");
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
      <Card title={`${quoteCode} · Phiên bản mới`} subtitle="Sửa giá, dòng hàng hoặc điều khoản luôn tạo phiên bản mới; yêu cầu duyệt chờ của bản cũ hết hiệu lực" actions={dirty ? <span className="rounded bg-warning-soft px-2 py-0.5 text-xs font-semibold text-warning">Chưa lưu</span> : null}>
        <div className="space-y-4">
          {saved && !dirty ? (
            <Notice tone="info" title="Có bản nháp chưa lưu trên máy này">
              <span className="flex flex-wrap items-center gap-2">
                Soạn từ phiên bản báo giá {saved.base_version}.
                <Button size="sm" onClick={() => { setDraft({ ...saved, base_version: quoteVersion }); setDirty(true); setSaved(null); }}>Khôi phục</Button>
                <Button size="sm" variant="ghost" onClick={() => { try { window.localStorage.removeItem(draftKey(quoteId)); } catch { /* bỏ qua */ } setSaved(null); }}>Bỏ bản nháp</Button>
              </span>
            </Notice>
          ) : null}
          {!online ? <Notice tone="warning" title="Mất kết nối mạng">Bản nháp được giữ trên máy này và chưa lưu lên hệ thống. Lưu lại khi có mạng.</Notice> : null}
          {error?.code === "VERSION_CONFLICT" ? <VersionConflict message="Báo giá vừa có phiên bản mới từ người khác. Tải bản mới nhất rồi soạn lại; bản nháp của bạn vẫn giữ trên máy." onReload={onCancel} /> : null}
          {error && error.code !== "VERSION_CONFLICT" && !Object.keys(server).length ? <Notice tone="danger">{error.message}{error.code ? ` (mã ${error.code})` : ""}</Notice> : null}

          <div className="space-y-3">
            {draft.lines.map((l, i) => {
              const c = catalog.find((x) => x.id === l.product_id);
              const preview = calc?.lines[i];
              return (
                <div key={i} className="rounded-lg border border-border p-3">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_110px_auto]">
                    <Field label={`Sản phẩm dòng ${i + 1}`} htmlFor={`ql-p-${i}`} error={fe(`lines.${i}.product_id`)}>
                      <Select id={`ql-p-${i}`} value={l.product_id} onChange={(e) => setLine(i, { product_id: e.target.value })} invalid={Boolean(fe(`lines.${i}.product_id`))}>
                        <option value="">Chọn từ danh mục</option>
                        {catalog.map((p) => <option key={p.id} value={p.id} disabled={!p.price}>{p.sku} · {p.name}{p.price ? "" : " (chưa có giá)"}</option>)}
                      </Select>
                    </Field>
                    <Field label="Số lượng" htmlFor={`ql-q-${i}`} error={fe(`lines.${i}.quantity`)}>
                      <Input id={`ql-q-${i}`} inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value.trim() })} invalid={Boolean(fe(`lines.${i}.quantity`))} />
                    </Field>
                    <div className="flex items-end">
                      <Button variant="ghost" icon={<Trash2 className="h-4 w-4" />} aria-label={`Xoá dòng ${i + 1}`} disabledReason={draft.lines.length <= 1 ? "Báo giá cần ít nhất một dòng" : null} onClick={() => update({ lines: draft.lines.filter((_, j) => j !== i) })}>Xoá</Button>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-[180px_160px_minmax(0,1fr)]">
                    <Field label="Giảm theo dòng" htmlFor={`ql-m-${i}`}>
                      <Select id={`ql-m-${i}`} value={l.mode} onChange={(e) => setLine(i, { mode: e.target.value as Mode, value: "" })}>
                        <option value="none">Không giảm</option>
                        <option value="pct">Theo phần trăm</option>
                        <option value="amount">Theo số tiền</option>
                      </Select>
                    </Field>
                    {l.mode !== "none" ? (
                      <Field label={l.mode === "pct" ? "Phần trăm" : "Số tiền"} htmlFor={`ql-v-${i}`} error={fe(`lines.${i}.discount`) ?? fe(`lines.${i}.line_discount_pct`) ?? fe(`lines.${i}.line_discount_amount`)}>
                        <Input id={`ql-v-${i}`} inputMode="decimal" value={l.value} onChange={(e) => setLine(i, { value: e.target.value.trim() })} suffix={l.mode === "pct" ? "%" : "đ"} />
                      </Field>
                    ) : <span />}
                    <div className="text-sm md:text-right">
                      <p className="text-muted">Đơn giá snapshot {c?.price ? `v${c.price.price_version}` : ""}</p>
                      <p className="font-semibold text-navy">{c?.price ? <Money value={c.price.price} currency={c.price.currency} /> : "Chưa có"}</p>
                      {preview ? <p className="text-xs text-muted">Sau giảm dòng và phân bổ giảm toàn đơn: <Money value={preview.line_net} currency={currency} /></p> : null}
                      {c?.price && c.price.tax_state !== "configured" ? <p className="text-xs font-semibold text-warning">Chưa cấu hình thuế</p> : null}
                    </div>
                  </div>
                </div>
              );
            })}
            <Button icon={<Plus className="h-4 w-4" />} disabledReason={draft.lines.length >= 50 ? "Tối đa 50 dòng" : null} onClick={() => update({ lines: [...draft.lines, { product_id: "", quantity: "1", mode: "none", value: "" }] })}>Thêm dòng từ danh mục</Button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Field label="Giảm toàn đơn" htmlFor="q-order-mode" hint="Tính sau giảm theo dòng, phân bổ về các dòng">
              <Select id="q-order-mode" value={draft.order_mode} onChange={(e) => update({ order_mode: e.target.value as Mode, order_value: "" })}>
                <option value="none">Không giảm</option>
                <option value="pct">Theo phần trăm</option>
                <option value="amount">Theo số tiền</option>
              </Select>
            </Field>
            {draft.order_mode !== "none" ? (
              <Field label={draft.order_mode === "pct" ? "Phần trăm giảm" : "Số tiền giảm"} htmlFor="q-order-value" error={fe("order_discount") ?? fe("order_discount_pct") ?? fe("order_discount_amount")}>
                <Input id="q-order-value" inputMode="decimal" value={draft.order_value} onChange={(e) => update({ order_value: e.target.value.trim() })} suffix={draft.order_mode === "pct" ? "%" : "đ"} />
              </Field>
            ) : <span />}
            <Field label="Hiệu lực đến" htmlFor="q-valid" required error={fe("valid_until")}>
              <Input id="q-valid" type="date" min={today} value={draft.valid_until} onChange={(e) => update({ valid_until: e.target.value })} invalid={Boolean(fe("valid_until"))} />
            </Field>
          </div>
          <Field label="Lý do giảm giá" htmlFor="q-reason" error={fe("discount_reason")} hint={tier && tier !== "none" ? `Bắt buộc: mức giảm cần ${tierLabel?.toLowerCase()}` : "Không bắt buộc khi trong hạn mức tự quyết"}>
            <Textarea id="q-reason" rows={2} value={draft.discount_reason} onChange={(e) => update({ discount_reason: e.target.value })} invalid={Boolean(fe("discount_reason"))} />
          </Field>
          <Field label="Điều kiện thanh toán" htmlFor="q-pay" required error={fe("payment_terms")}>
            <Input id="q-pay" value={draft.payment_terms} onChange={(e) => update({ payment_terms: e.target.value })} invalid={Boolean(fe("payment_terms"))} />
          </Field>
          <Field label="Điều kiện và phạm vi" htmlFor="q-terms" error={fe("terms")}>
            <Textarea id="q-terms" rows={4} value={draft.terms} onChange={(e) => update({ terms: e.target.value })} />
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={onCancel}>Huỷ soạn</Button>
            <Button variant="primary" icon={<Save className="h-4 w-4" />} loading={pending} disabledReason={!online ? "Mất mạng: chưa lưu được, bản nháp giữ trên máy" : blocked ? Object.values(local)[0] : null} onClick={save}>Lưu phiên bản mới</Button>
          </div>
        </div>
      </Card>
      <div className="space-y-5">
        {calc ? (
          <TotalsCard v={{ subtotal: calc.subtotal, discount_total: calc.discount_total, discount_pct: calc.discount_pct, net_before_tax: calc.net_before_tax, tax_state: calc.tax_state, tax_amount: calc.tax_amount, total: calc.total, currency, version_no: (base?.version_no ?? 0) + 1 }} quoteCode={quoteCode} title="Tính thử" preview>
            <p className={cn("text-sm", tier && tier !== "none" ? "text-warning" : "text-success")}>Giảm {pctText(calc.discount_pct)}: {tierLabel}</p>
          </TotalsCard>
        ) : (
          <Card title="Tính thử"><p className="text-sm text-muted">Hoàn thiện dòng hàng để xem tổng.</p></Card>
        )}
      </div>
    </div>
  );
}
