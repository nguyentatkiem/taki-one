"use client";
/**
 * M06 Dòng hàng và quyền lợi: SKU, tên tại giao dịch, số lượng, đơn vị, đơn giá, giảm, thuế (chưa xác định hiển thị rõ, không 0%),
 * tổng dòng, quyền lợi (phạm vi, số người, số buổi, lịch, thời hạn, điều kiện chuyển/hoãn).
 * Đơn nháp: sửa được, "Lưu bản nháp" có optimistic concurrency (409 → so sánh bản của bạn với bản hiện tại, không ghi đè).
 * Kế toán xác định thuế từng dòng. Đơn đã xác nhận: chỉ đọc snapshot + hash; thay đổi qua yêu cầu điều chỉnh.
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ChevronDown, Plus, Save, Trash2 } from "lucide-react";
import { Button, Card, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { calculateOrder, type OrderTotals as CalcTotals } from "@taki/domain";
import { PageHeader, ApiState } from "@/components/page";
import { HashText, Money, MoneyRows, NoteBox, VersionConflict } from "@/components/common";
import { ActionError, LinesReadTable, OrderSubNav, SnapshotBadge, TaxChip, type LineView, type OrderDetail } from "@/components/g1-orders";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dmy, money, timeOf } from "@/lib/format";

interface Product { id: string; sku: string; name: string; version: number; kind: string; unit: string; default_tax_state: "configured" | "exempt" | "unknown"; default_tax_rate: string | null }
interface Reference { products: Product[] }

interface Row {
  key: string;
  product_id: string | null;
  sku: string;
  name: string;
  quantity: string;
  unit: string;
  unit_price: string;
  line_discount: string;
  tax_state: "configured" | "exempt" | "unknown";
  tax_rate: string | null;
  seq: number | null;
  entitlement: Record<string, string>;
  open: boolean;
}

const ENT_FIELDS: { key: string; label: string; hint?: string }[] = [
  { key: "scope", label: "Phạm vi" },
  { key: "participants", label: "Số người tham gia" },
  { key: "sessions", label: "Số buổi" },
  { key: "schedule", label: "Lịch cung cấp" },
  { key: "duration_months", label: "Thời hạn quyền lợi (tháng)" },
  { key: "transfer_policy", label: "Điều kiện chuyển/hoãn" }
];
const NUM = /^\d{1,10}(\.\d{1,4})?$/;
const MONEY = /^\d{1,15}(\.\d{1,2})?$/;

let keySeq = 0;
function toRows(lines: LineView[]): Row[] {
  return lines.map((l) => ({ key: `r${++keySeq}`, product_id: l.product_id, sku: l.sku, name: l.name, quantity: l.quantity, unit: l.unit, unit_price: l.unit_price, line_discount: l.line_discount, tax_state: l.tax_state, tax_rate: l.tax_rate, seq: l.seq, entitlement: Object.fromEntries(Object.entries(l.entitlement ?? {}).map(([k, v]) => [k, v === null || v === undefined ? "" : String(v)])), open: false }));
}

function preview(rows: Row[], discount: string, currency: string): { t: CalcTotals | null; error: string | null } {
  if (rows.some((r) => !NUM.test(r.quantity) || !MONEY.test(r.unit_price) || (r.line_discount && !MONEY.test(r.line_discount)))) return { t: null, error: "Số lượng/đơn giá/giảm chưa đúng định dạng số" };
  if (discount && !MONEY.test(discount)) return { t: null, error: "Giảm toàn đơn chưa đúng định dạng số" };
  try {
    return { t: calculateOrder({ currency, lines: rows.map((r, i) => ({ key: String(i + 1), quantity: r.quantity, unit_price: r.unit_price, line_discount: r.line_discount || "0", tax_state: r.tax_state, tax_rate: r.tax_rate })), order_discount: discount || "0" }), error: null };
  } catch {
    return { t: null, error: "Không tính được tổng" };
  }
}

function entPayload(e: Record<string, string>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(e)) {
    const s = v.trim();
    if (!s) continue;
    out[k] = /^(participants|sessions|duration_months|seats|access_days)$/.test(k) && /^\d+$/.test(s) ? Number(s) : s;
  }
  return out;
}

function ConflictCompare({ mine, current, currency }: { mine: Row[]; current: { lines: LineView[]; order_discount: string; total: string | null } | null; currency: string }) {
  if (!current) return null;
  const n = Math.max(mine.length, current.lines.length);
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-warning/40 bg-surface">
      <table className="w-full min-w-[520px] text-left text-sm text-navy">
        <caption className="sr-only">So sánh bản của bạn với bản hiện tại</caption>
        <thead><tr className="bg-table-head text-muted"><th scope="col" className="px-3 py-2">Dòng</th><th scope="col" className="px-3 py-2">Bản của bạn (chưa lưu)</th><th scope="col" className="px-3 py-2">Bản hiện tại</th></tr></thead>
        <tbody className="divide-y divide-border">
          {Array.from({ length: n }).map((_, i) => {
            const a = mine[i];
            const b = current.lines[i];
            const fmt = (x: { sku: string; name: string; quantity: string; unit: string; unit_price: string } | undefined) => (x ? `${x.sku} · ${x.name} · ${x.quantity} ${x.unit} × ${money(x.unit_price, currency)}` : "Không có");
            const diff = fmt(a) !== fmt(b);
            return (
              <tr key={i} className={diff ? "bg-warning-soft/60" : ""}>
                <td className="px-3 py-2 font-semibold">{i + 1}</td>
                <td className="px-3 py-2">{fmt(a)}</td>
                <td className="px-3 py-2">{fmt(b)}</td>
              </tr>
            );
          })}
          <tr><td className="px-3 py-2 font-semibold">Giảm toàn đơn / Tổng</td><td className="px-3 py-2">Chưa lưu</td><td className="px-3 py-2">{money(current.order_discount, currency)} / {money(current.total, currency)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

export default function OrderLinesPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const state = useApi<OrderDetail>(`/orders/${encodeURIComponent(id)}`);
  const ref = useApi<Reference>("/reference");
  const [rows, setRows] = React.useState<Row[]>([]);
  const [discount, setDiscount] = React.useState("0");
  const [dirty, setDirty] = React.useState(false);
  const [loadedVersion, setLoadedVersion] = React.useState<number | null>(null);
  const [conflict, setConflict] = React.useState<ApiError | null>(null);
  const [taxFor, setTaxFor] = React.useState<LineView | null>(null);
  const [addProduct, setAddProduct] = React.useState("");
  useRealtime(["order.updated", "resync"], () => { if (!dirty) state.reload(); });

  const d = state.data;
  React.useEffect(() => {
    if (!d) return;
    if (!dirty || loadedVersion === null) {
      setRows(toRows(d.lines));
      setDiscount(d.totals.order_discount);
      setLoadedVersion(d.version);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d]);

  const reloadFresh = () => {
    setDirty(false);
    setConflict(null);
    setLoadedVersion(null);
    state.reload();
  };

  const save = useAction(async (key) => api.put<{ version: number }>(`/orders/${encodeURIComponent(id)}/lines`, { expected_version: loadedVersion, order_discount: discount || "0", lines: rows.map((r) => ({ ...(r.product_id ? { product_id: r.product_id } : {}), sku: r.sku.trim(), name: r.name.trim(), quantity: r.quantity.trim(), unit: r.unit.trim(), unit_price: r.unit_price.trim(), line_discount: (r.line_discount || "0").trim(), entitlement: entPayload(r.entitlement) })) }, key), { silent: true });
  const setTax = useAction(async (key, seq: number, body: { tax_state: string; tax_rate: string | null; note: string }) => api.put(`/orders/${encodeURIComponent(id)}/lines/${seq}/tax`, { expected_version: d?.version, ...body }, key));

  const onSave = async () => {
    setConflict(null);
    const r = await save.run();
    if (r) {
      toast.push({ tone: "success", title: "Đã lưu bản nháp", detail: `Phiên bản ${r.data.version}` });
      for (const w of r.meta?.warnings ?? []) toast.push({ tone: "warning", title: w });
      reloadFresh();
    }
  };
  React.useEffect(() => {
    if (save.error?.code === "VERSION_CONFLICT") setConflict(save.error);
    else if (save.error) toast.push({ tone: "danger", title: save.error.message, detail: save.error.code });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save.error]);

  const update = (key: string, patch: Partial<Row>) => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const products = ref.data?.products ?? [];
  const addLine = () => {
    const p = products.find((x) => x.id === addProduct);
    setRows((rs) => [...rs, { key: `r${++keySeq}`, product_id: p?.id ?? null, sku: p?.sku ?? "", name: p?.name ?? "", quantity: "1", unit: p?.unit ?? "gói", unit_price: "0", line_discount: "0", tax_state: p?.default_tax_state ?? "unknown", tax_rate: p?.default_tax_rate ?? null, seq: null, entitlement: {}, open: true }]);
    setAddProduct("");
    setDirty(true);
  };

  return (
    <ApiState state={state}>
      {(od) => {
        const draft = od.status === "draft";
        const pv = preview(rows, discount, od.currency);
        const fieldErr = save.error?.fieldErrors ?? {};
        const confirmedV = od.versions.find((v) => v.kind === "confirmed");
        const L = od.money.ledger;
        const saveReason = !draft ? "Đơn đã gửi duyệt/xác nhận: chỉ đọc snapshot; thay đổi qua yêu cầu điều chỉnh" : od.actions.edit ? od.actions.edit : !online ? "Đang ngoại tuyến: không gửi được, giữ nguyên trên màn hình" : !dirty ? "Chưa có thay đổi" : pv.error ? pv.error : rows.length === 0 ? "Đơn cần ít nhất một dòng" : null;
        return (
          <>
            <PageHeader
              code="M06"
              title="Dòng hàng và quyền lợi"
              subtitle="SKU · Phạm vi được cấp quyền"
              breadcrumb={[{ href: "/orders", label: "Đơn hàng" }, { href: `/orders/${od.id}`, label: od.code }, { href: `/orders/${od.id}/lines`, label: "Dòng hàng" }]}
              actions={<Button variant="primary" size="lg" className="min-h-[44px] w-full md:w-auto" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={saveReason} onClick={onSave}>Lưu bản nháp</Button>}
            />
            <OrderSubNav id={od.id} code={od.code} />
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <StatusBadge tone="neutral">{od.code}</StatusBadge>
              <StatusBadge tone={draft ? "pending" : "info"}>{draft ? `Bản nháp v${od.version}` : confirmedV ? "Bản gốc trước điều chỉnh (snapshot xác nhận)" : od.status_label ?? od.status}</StatusBadge>
              <StatusBadge tone="neutral">{od.currency}</StatusBadge>
              {!draft ? <SnapshotBadge d={od} /> : null}
              <span className="ml-auto text-sm text-muted">Cập nhật {dmy(od.updated_at).slice(0, 5)} · {timeOf(od.updated_at)}</span>
            </div>

            {conflict ? (
              <div className="mb-4">
                <VersionConflict onReload={reloadFresh} message={conflict.message}>
                  <ConflictCompare mine={rows} current={(conflict.details?.current as { lines: LineView[]; order_discount: string; total: string | null }) ?? null} currency={od.currency} />
                  <p className="mt-2 text-sm text-navy">Thay đổi của bạn vẫn hiển thị bên dưới. Tải bản mới nhất sẽ bỏ thay đổi chưa lưu; nhập lại nếu vẫn cần.</p>
                </VersionConflict>
              </div>
            ) : null}
            <div className="mb-4"><ActionError error={setTax.error} onReload={reloadFresh} /></div>

            <Card title="Dòng hàng và quyền lợi theo gói" subtitle={draft ? "Sửa số lượng, đơn giá, giảm và quyền lợi; thuế do kế toán xác định" : "Giữ snapshot dòng hàng tại thời điểm xác nhận"}>
              {draft ? (
                <div className="space-y-3">
                  {rows.map((r, i) => {
                    const calc = pv.t?.lines[i];
                    const err = (k: string) => fieldErr[`lines.${i}.${k}`] ?? (k === "quantity" && !NUM.test(r.quantity) ? "Số lượng dạng số" : k === "unit_price" && !MONEY.test(r.unit_price) ? "Đơn giá dạng số" : null);
                    const saved = od.lines.find((l) => l.seq === r.seq && l.sku === r.sku) ?? null;
                    return (
                      <div key={r.key} className="rounded-lg border border-border p-3 md:p-4">
                        <div className="grid grid-cols-2 gap-3 md:grid-cols-[140px_minmax(0,1fr)_100px_100px_150px_130px]">
                          <Field label="SKU" htmlFor={`${r.key}-sku`} error={fieldErr[`lines.${i}.sku`]}>
                            <Input id={`${r.key}-sku`} value={r.sku} readOnly={Boolean(r.product_id)} onChange={(e) => update(r.key, { sku: e.target.value })} className="text-[16px] md:text-sm" />
                          </Field>
                          <Field label="Tên tại giao dịch" htmlFor={`${r.key}-name`} className="col-span-2 md:col-span-1" error={fieldErr[`lines.${i}.name`]}>
                            <Input id={`${r.key}-name`} value={r.name} onChange={(e) => update(r.key, { name: e.target.value })} className="text-[16px] md:text-sm" />
                          </Field>
                          <Field label="Số lượng" htmlFor={`${r.key}-qty`} error={err("quantity")}>
                            <Input id={`${r.key}-qty`} inputMode="decimal" value={r.quantity} invalid={Boolean(err("quantity"))} onChange={(e) => update(r.key, { quantity: e.target.value.replace(",", ".") })} className="text-[16px] md:text-sm" />
                          </Field>
                          <Field label="Đơn vị" htmlFor={`${r.key}-unit`}>
                            <Input id={`${r.key}-unit`} value={r.unit} onChange={(e) => update(r.key, { unit: e.target.value })} className="text-[16px] md:text-sm" />
                          </Field>
                          <Field label="Đơn giá (đ)" htmlFor={`${r.key}-price`} error={err("unit_price")}>
                            <Input id={`${r.key}-price`} inputMode="numeric" value={r.unit_price} invalid={Boolean(err("unit_price"))} onChange={(e) => update(r.key, { unit_price: e.target.value.replace(/[.\s]/g, "") })} className="text-[16px] md:text-sm" />
                          </Field>
                          <Field label="Giảm dòng (đ)" htmlFor={`${r.key}-disc`}>
                            <Input id={`${r.key}-disc`} inputMode="numeric" value={r.line_discount} onChange={(e) => update(r.key, { line_discount: e.target.value.replace(/[.\s]/g, "") })} className="text-[16px] md:text-sm" />
                          </Field>
                        </div>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <TaxChip l={r} />
                            {r.tax_state === "unknown" ? <span className="text-sm text-warning">Chặn xác nhận cho tới khi kế toán xác định</span> : null}
                            {saved && saved.tax_state === "unknown" ? <Button size="sm" disabledReason={od.actions.set_tax ?? (dirty ? "Lưu thay đổi dòng trước khi xác định thuế" : null)} onClick={() => setTaxFor(saved)}>Xác định thuế</Button> : null}
                          </div>
                          <p className="text-[16px] md:text-sm">
                            <span className="text-muted">Sau giảm </span><Money value={calc?.net ?? null} currency={od.currency} />
                            <span className="text-muted"> · Thành tiền </span>{calc?.total ? <Money value={calc.total} currency={od.currency} strong /> : <span className="font-semibold text-warning">Chưa xác định</span>}
                          </p>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <Button size="sm" variant="ghost" aria-expanded={r.open} icon={<ChevronDown className={cn("h-4 w-4 transition-transform", r.open && "rotate-180")} />} onClick={() => update(r.key, { open: !r.open })} className="min-h-[44px] md:min-h-0">Quyền lợi đi kèm</Button>
                          <Button size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4" />} aria-label={`Xoá dòng ${r.sku || i + 1}`} disabledReason={rows.length <= 1 ? "Đơn cần ít nhất một dòng" : null} onClick={() => { setRows((rs) => rs.filter((x) => x.key !== r.key)); setDirty(true); }} className="min-h-[44px] md:min-h-0">Xoá dòng</Button>
                        </div>
                        {r.open ? (
                          <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg bg-subtle/60 p-3 md:grid-cols-3">
                            {ENT_FIELDS.map((f) => (
                              <Field key={f.key} label={f.label} htmlFor={`${r.key}-ent-${f.key}`} className={f.key === "scope" || f.key === "transfer_policy" ? "md:col-span-3" : ""}>
                                <Input id={`${r.key}-ent-${f.key}`} value={r.entitlement[f.key] ?? ""} onChange={(e) => update(r.key, { entitlement: { ...r.entitlement, [f.key]: e.target.value } })} className="text-[16px] md:text-sm" />
                              </Field>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                  <div className="flex flex-col gap-2 rounded-lg border border-dashed border-border-strong p-3 sm:flex-row sm:items-end">
                    <Field label="Thêm dòng từ danh mục sản phẩm" htmlFor="add-product" className="flex-1">
                      <Select id="add-product" value={addProduct} onChange={(e) => setAddProduct(e.target.value)} className="h-11 text-[16px] md:h-10 md:text-sm">
                        <option value="">Dòng tự do (thuế chưa xác định)</option>
                        {products.map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
                      </Select>
                    </Field>
                    <Button size="lg" className="min-h-[44px]" icon={<Plus className="h-4 w-4" />} onClick={addLine}>Thêm dòng</Button>
                  </div>
                </div>
              ) : (
                <LinesReadTable lines={od.lines} currency={od.currency} />
              )}

              <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_420px]">
                <div>
                  {draft ? (
                    <Field label="Giảm toàn đơn (đ)" htmlFor="order-discount" hint="Phân bổ xuống dòng theo phần dư lớn nhất; tổng dòng luôn bằng tổng đơn" error={fieldErr.order_discount}>
                      <Input id="order-discount" inputMode="numeric" value={discount} onChange={(e) => { setDiscount(e.target.value.replace(/[.\s]/g, "")); setDirty(true); }} className="max-w-xs text-[16px] md:text-sm" />
                    </Field>
                  ) : null}
                </div>
                {draft ? (
                  <MoneyRows currency={od.currency} rows={[
                    { label: "Tạm tính trước giảm", value: pv.t?.subtotal_gross ?? null },
                    { label: "Tổng giảm (dòng + toàn đơn)", value: pv.t?.discount_total ?? null },
                    { label: "Thuế", value: pv.t?.tax_total ?? null, hint: pv.t && !pv.t.tax_complete ? "Có dòng thuế chưa xác định" : undefined },
                    { label: dirty ? "Tổng đơn (xem trước, chưa lưu)" : "Tổng đơn", value: pv.t?.total ?? null, emphasis: true }
                  ]} />
                ) : (
                  <MoneyRows currency={od.currency} rows={[
                    { label: "Tổng gốc theo đơn", value: L.original, emphasis: true },
                    { label: "Điều chỉnh giảm đã duyệt", value: L.adjustments_down },
                    ...(L.adjustments_up !== "0" ? [{ label: "Điều chỉnh tăng đã duyệt", value: L.adjustments_up }] : []),
                    { label: "Nghĩa vụ hiện tại", value: L.obligation, emphasis: true }
                  ]} />
                )}
              </div>
              <div className="mt-4">
                {draft ? (
                  <NoteBox>Thuế chưa xác định chặn xác nhận, không mặc định 0%. Sau khi lưu, gửi duyệt ở trang chi tiết đơn. {pv.error ? <strong className="text-danger"> {pv.error}.</strong> : null}</NoteBox>
                ) : (
                  <NoteBox>Thông tin quyền lợi được giữ theo giao dịch. Thay đổi phạm vi hoặc giá cần tạo yêu cầu điều chỉnh. <Link href={`/orders/${od.id}/changes`} className="font-semibold text-primary underline">Tạo yêu cầu thay đổi</Link></NoteBox>
                )}
              </div>
              {confirmedV ? <p className="mt-3 text-sm text-muted">Snapshot xác nhận v{confirmedV.version} · <HashText hash={confirmedV.content_hash} /> · {confirmedV.created_by?.display_name ?? ""} lúc {timeOf(confirmedV.created_at)} {dmy(confirmedV.created_at)}</p> : null}
            </Card>

            <Modal open={Boolean(taxFor)} onClose={() => setTaxFor(null)} title={`Xác định thuế dòng ${taxFor?.sku ?? ""}`} footer={null}>
              {taxFor ? <TaxForm line={taxFor} pending={setTax.pending} onCancel={() => setTaxFor(null)} onSubmit={async (b) => { const r = await setTax.run(taxFor.seq, b); if (r) { setTaxFor(null); toast.push({ tone: "success", title: `Đã xác định thuế dòng ${taxFor.sku}` }); reloadFresh(); } }} /> : null}
            </Modal>
            {!draft ? <div className="mt-4"><Button size="lg" className="min-h-[44px]" onClick={() => router.push(`/orders/${od.id}`)}>Về chi tiết đơn</Button></div> : null}
            {draft && od.readiness && !od.readiness.ok && !dirty ? <div className="mt-4"><Notice tone="warning" title="Điều kiện xác nhận còn thiếu">{od.readiness.issues.map((i) => `${i.label}: ${i.detail}`).join("; ")}</Notice></div> : null}
          </>
        );
      }}
    </ApiState>
  );
}

function TaxForm({ line, pending, onSubmit, onCancel }: { line: LineView; pending: boolean; onSubmit: (b: { tax_state: string; tax_rate: string | null; note: string }) => void; onCancel: () => void }) {
  const [stateV, setStateV] = React.useState<"configured" | "exempt">("configured");
  const [rate, setRate] = React.useState("0.1");
  const [note, setNote] = React.useState("");
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSubmit({ tax_state: stateV, tax_rate: stateV === "configured" ? rate : null, note: note.trim() }); }}>
      <p className="text-sm text-muted">{line.name} · sau giảm {money(line.net)}. Thuế suất và thời điểm lập hoá đơn do kế toán xác nhận theo quy định áp dụng.</p>
      <Field label="Trạng thái thuế" htmlFor="tax-state">
        <Select id="tax-state" value={stateV} onChange={(e) => setStateV(e.target.value as "configured" | "exempt")} className="h-11 text-[16px]">
          <option value="configured">Chịu thuế</option>
          <option value="exempt">Không chịu thuế (kế toán xác nhận)</option>
        </Select>
      </Field>
      {stateV === "configured" ? (
        <Field label="Thuế suất" htmlFor="tax-rate">
          <Select id="tax-rate" value={rate} onChange={(e) => setRate(e.target.value)} className="h-11 text-[16px]">
            <option value="0">0%</option>
            <option value="0.05">5%</option>
            <option value="0.08">8%</option>
            <option value="0.1">10%</option>
          </Select>
        </Field>
      ) : null}
      <Field label="Căn cứ xác định" htmlFor="tax-note" required>
        <Textarea id="tax-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} className="text-[16px]" />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>Huỷ</Button>
        <Button type="submit" variant="primary" loading={pending} disabledReason={note.trim().length < 5 ? "Ghi căn cứ tối thiểu 5 ký tự" : null}>Lưu thuế</Button>
      </div>
    </form>
  );
}
