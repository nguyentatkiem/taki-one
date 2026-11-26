"use client";
/**
 * M26 thành phần: hộp tạo yêu cầu hoá đơn, ngăn chi tiết yêu cầu (người mua, dòng hàng, thuế, chứng từ XML/PDF từ nguồn,
 * gửi phát hành có xác nhận, tra soát khi Chưa rõ kết quả, gửi lại cùng khoá, bổ sung thông tin).
 * Yêu cầu hoá đơn KHÁC hoá đơn đã phát hành; chứng từ mô phỏng luôn ghi MÔ PHỎNG, không hiển thị như chính thức.
 */
import * as React from "react";
import { Download, FileSearch, RefreshCw, Send } from "lucide-react";
import { AuditTimeline, Button, Drawer, Field, Input, KeyValue, Modal, Notice, SegmentedControl, Select, StatusBadge, Textarea, useToast, type Tone } from "@taki/design-system";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dmy, money, timeOf } from "@/lib/format";
import { DatasetBadge, MissingList, NotConnected, RiskConfirm, SimpleTable, TimeText, VersionConflict } from "@/components/common";

export interface InvoiceRow {
  id: string;
  code: string;
  kind: string;
  kind_label: string;
  order: { id: string; code: string; customer_name: string; version: number; current_version: number; legal_entity_id: string; legal_entity_name: string };
  dataset: string;
  content_label: string;
  status: string;
  status_label: string;
  issue_label: string;
  tone: string;
  missing_fields: { key: string; label: string }[];
  buyer: { legal_name: string | null; tax_code: string | null; address: string | null; invoice_email: string | null };
  lines: { seq: number; sku: string | null; name: string; quantity: string | null; unit_price: string | null; net: string | null; tax_rate: string | null; tax_amount: string | null; total: string | null; is_adjustment: boolean }[];
  totals: { net: string | null; tax: string | null; total: string | null };
  tax: { state: string; rates: string[]; note: string };
  related_invoice: { id: string; invoice_no: string | null; request_code: string; status: string } | null;
  document: { id: string; external_id: string; invoice_no: string | null; series: string | null; status: string; issued_at: string | null; received_at: string | null; is_simulated: boolean; official: boolean; source_label: string; xml_document_id: string | null; pdf_document_id: string | null } | null;
  provider_request_key: string;
  requested_by: { display_name: string } | null;
  submitted_by: { display_name: string } | null;
  submitted_at: string | null;
  last_checked_at: string | null;
  failure_reason: string | null;
  note: string | null;
  created_at: string;
  version: number;
  actions: { can_submit: boolean; submit_reason: string | null; submit_blockers: { key: string; label: string }[]; can_reconcile: boolean; reconcile_reason: string | null; can_supplement: boolean; resend_same_key: boolean };
}

interface InvoiceDetail extends InvoiceRow {
  connector_calls: { operation: string; outcome: string; external_id: string | null; error: string | null; actor: { display_name: string } | null; at: string }[];
  timeline: { action: string; summary: string; actor_name: string | null; at: string }[];
  integration: { label: string; last_sync_at: string | null; note: string | null };
}

export interface CreateOptions {
  orders: { id: string; code: string; customer_name: string; channel: string; legal_entity_id: string; existing_original: { id: string; code: string; status: string } | null; issued_invoices: { id: string; invoice_no: string | null; request_code: string }[]; tax_unknown_lines: number }[];
}

const pct = (r: string | null) => (r === null || r === undefined ? "Chưa xác định" : `${(Number(r) * 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })}%`);
const OUTCOME_LABEL: Record<string, string> = { ok: "Thành công", timeout: "Hết thời gian chờ", error: "Lỗi", lookup_found: "Tra cứu: có bản ghi", lookup_not_found: "Tra cứu: chưa có" };

async function openDocument(id: string, onError: (m: string) => void) {
  const w = window.open("", "_blank");
  try {
    const r = await api.post<{ url: string }>(`/documents/${id}/link`, {}, `doc-${id}-${Date.now()}`);
    if (w) {
      w.opener = null;
      w.location.href = r.data.url;
    } else window.location.href = r.data.url;
  } catch (e) {
    w?.close();
    onError((e as ApiError).message);
  }
}

// ---------------------------------------------------------------- Tạo yêu cầu

export function CreateInvoiceDialog({ open, onClose, options, onCreated }: { open: boolean; onClose: () => void; options: CreateOptions | null; onCreated: (id: string) => void }) {
  const toast = useToast();
  const orders = options?.orders ?? [];
  const [orderId, setOrderId] = React.useState("");
  const [kind, setKind] = React.useState<"original" | "adjustment" | "replacement">("original");
  const [related, setRelated] = React.useState("");
  const [note, setNote] = React.useState("");
  React.useEffect(() => {
    if (open) {
      const first = orders.find((o) => !o.existing_original) ?? orders[0];
      setOrderId(first?.id ?? "");
      setKind("original");
      setRelated("");
      setNote("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const o = orders.find((x) => x.id === orderId) ?? null;
  React.useEffect(() => { setRelated(o?.issued_invoices[0]?.id ?? ""); }, [orderId, kind, o?.issued_invoices]);
  const act = useAction(async (key) => api.post<InvoiceRow & { code: string }>("/invoice-requests", { order_id: orderId, kind, related_invoice_id: kind === "original" ? undefined : related || undefined, note: note.trim() || undefined }, key), { silent: true });
  const blocked = !o ? "Chọn đơn hàng" : o.tax_unknown_lines ? "Đơn có dòng thuế chưa xác định" : kind === "original" && o.existing_original ? `Đã có yêu cầu gốc ${o.existing_original.code}` : kind !== "original" && !o.issued_invoices.length ? "Đơn chưa có hoá đơn đã phát hành từ nguồn để điều chỉnh/thay thế" : null;
  const missing = (act.error?.details?.missing as { key: string; label: string }[] | undefined) ?? [];
  const submit = async () => {
    const r = await act.run();
    if (r) {
      toast.push({ tone: r.data.status === "needs_info" ? "warning" : "success", title: `Đã lập ${r.data.code}`, detail: r.data.status === "needs_info" ? `Cần bổ sung: ${r.data.missing_fields.map((m) => m.label).join(", ")}` : "Chờ kế toán gửi phát hành" });
      onCreated(r.data.id);
      onClose();
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Tạo yêu cầu hóa đơn" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={blocked} onClick={submit}>Lập yêu cầu</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Yêu cầu hoá đơn chỉ là đề nghị phát hành (snapshot người mua, dòng hàng, thuế). Không cần thu đủ mới lập. Chỉ khi hệ thống hoá đơn có thẩm quyền phát hành mới có chứng từ chính thức.</Notice>
        <Field label="Đơn hàng" htmlFor="inv-order" required>
          <Select id="inv-order" value={orderId} onChange={(e) => setOrderId(e.target.value)}>
            {orders.length === 0 ? <option value="">Không có đơn đã xác nhận trong phạm vi</option> : null}
            {orders.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.customer_name}{x.existing_original ? ` (đã có ${x.existing_original.code})` : ""}</option>)}
          </Select>
        </Field>
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Loại yêu cầu</p>
          <SegmentedControl label="Loại yêu cầu hoá đơn" value={kind} onChange={setKind} options={[{ key: "original", label: "Hoá đơn gốc" }, { key: "adjustment", label: "Điều chỉnh" }, { key: "replacement", label: "Thay thế" }]} />
        </div>
        {kind !== "original" ? (
          <Field label="Hoá đơn đã phát hành từ nguồn" htmlFor="inv-related" required error={act.error?.fieldErrors?.related_invoice_id}>
            <Select id="inv-related" value={related} onChange={(e) => setRelated(e.target.value)} disabled={!o?.issued_invoices.length}>
              {!o?.issued_invoices.length ? <option value="">Chưa có hoá đơn đã phát hành</option> : null}
              {o?.issued_invoices.map((d) => <option key={d.id} value={d.id}>{d.invoice_no ?? d.id} · {d.request_code}</option>)}
            </Select>
          </Field>
        ) : null}
        {o?.tax_unknown_lines ? <MissingList title="Thuế chưa xác định (chặn, không đưa vào 0)" items={[{ key: "tax", label: `${o.tax_unknown_lines} dòng chưa có cấu hình thuế từ kế toán` }]} /> : null}
        <Field label="Ghi chú cho kế toán" htmlFor="inv-note">
          <Textarea id="inv-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        {missing.length ? <MissingList title={act.error?.message} items={missing} /> : act.error ? <p role="alert" className="text-sm text-danger">{act.error.message}</p> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Chi tiết

function SupplementForm({ row, onSaved }: { row: InvoiceRow; onSaved: () => void }) {
  const toast = useToast();
  const keys = row.missing_fields.map((m) => m.key.replace(/^buyer\./, "")).filter((k) => ["legal_name", "tax_code", "address", "invoice_email"].includes(k));
  const [vals, setVals] = React.useState<Record<string, string>>({});
  const act = useAction(async (key) => api.post<InvoiceRow>(`/invoice-requests/${row.id}/supplement`, { expected_version: row.version, buyer: Object.fromEntries(Object.entries(vals).filter(([, v]) => v.trim())) }, key), { silent: true });
  if (!keys.length) return null;
  const LABEL: Record<string, string> = { legal_name: "Tên pháp lý bên mua", tax_code: "Mã số thuế bên mua", address: "Địa chỉ bên mua", invoice_email: "Email nhận hoá đơn" };
  const save = async () => {
    const r = await act.run();
    if (r) {
      toast.push({ tone: "success", title: "Đã bổ sung thông tin", detail: "Nhớ cập nhật cả ở CRM (nguồn chuẩn khách hàng)" });
      onSaved();
    }
  };
  return (
    <div className="rounded-lg border border-border p-4">
      <p className="font-semibold text-navy">Bổ sung thông tin</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {keys.map((k) => (
          <Field key={k} label={LABEL[k]} htmlFor={`sup-${k}`} error={act.error?.fieldErrors?.[`buyer.${k}`]}>
            <Input id={`sup-${k}`} value={vals[k] ?? ""} onChange={(e) => setVals((v) => ({ ...v, [k]: e.target.value }))} />
          </Field>
        ))}
      </div>
      {act.error?.code === "VERSION_CONFLICT" ? <VersionConflict onReload={onSaved} /> : act.error ? <p role="alert" className="mt-2 text-sm text-danger">{act.error.message}</p> : null}
      <Button className="mt-3" variant="primary" loading={act.pending} disabledReason={keys.some((k) => !(vals[k] ?? "").trim()) ? "Nhập đủ các trường còn thiếu" : null} onClick={save}>Lưu bổ sung</Button>
    </div>
  );
}

export function InvoiceDrawer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const s = useApi<InvoiceDetail>(id ? `/invoices/${id}` : null);
  const [confirm, setConfirm] = React.useState(false);
  const reload = () => { s.reload(); onChanged(); };
  const submit = useAction(async (key) => api.post<{ outcome: string; message: string }>(`/invoice-requests/${id}/submit`, { expected_version: s.data?.version }, key), { silent: true });
  const reconcile = useAction(async (key) => api.post<{ outcome: string; message: string }>(`/invoice-requests/${id}/reconcile`, {}, key), { silent: true });
  const runSubmit = async () => {
    const r = await submit.run();
    setConfirm(false);
    if (r) toast.push({ tone: r.data.outcome === "issued" ? "success" : r.data.outcome === "unknown" ? "warning" : "danger", title: r.data.outcome === "issued" ? "Đã nhận kết quả phát hành (mô phỏng)" : r.data.outcome === "unknown" ? "Chưa rõ kết quả" : "Nhà cung cấp báo lỗi", detail: r.data.message });
    reload();
  };
  const runReconcile = async () => {
    const r = await reconcile.run();
    if (r) toast.push({ tone: r.data.outcome === "issued" || r.data.outcome === "already_issued" ? "success" : "warning", title: "Đã tra soát theo khoá", detail: r.data.message });
    reload();
  };
  const err = submit.error ?? reconcile.error;
  const d = s.data;
  return (
    <Drawer open={Boolean(id)} onClose={onClose} width={720} title={d ? `${d.code} · ${d.kind_label}` : "Yêu cầu hoá đơn"}>
      {s.error ? <p role="alert" className="text-danger">{s.error.status === 404 ? "Không tìm thấy yêu cầu trong phạm vi của bạn" : s.error.message}</p> : !d ? <p className="text-muted">Đang tải…</p> : (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={(d.tone as Tone) ?? "neutral"}>{d.issue_label}</StatusBadge>
            <StatusBadge tone="neutral" icon={false}>{d.content_label}</StatusBadge>
            <DatasetBadge dataset={d.dataset} />
            <span className="text-muted">Đơn {d.order.code} · {d.order.customer_name} · {d.order.legal_entity_name}</span>
          </div>
          <NotConnected what="Hoá đơn điện tử" lastSync={d.integration.last_sync_at} reason={d.integration.note} sandbox />

          <section>
            <h3 className="mb-2 font-bold text-navy">Chứng từ từ nguồn có thẩm quyền</h3>
            {d.document ? (
              <div className="rounded-lg border border-border p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-navy">Số {d.document.invoice_no ?? "chưa có"} · ký hiệu {d.document.series ?? "chưa có"}</span>
                  {d.document.is_simulated ? <StatusBadge tone="warning">MÔ PHỎNG · không chính thức</StatusBadge> : <StatusBadge tone="success">Chính thức từ nguồn</StatusBadge>}
                </div>
                <p className="mt-1 text-muted">Mã nguồn {d.document.external_id} · nguồn xác nhận {d.document.issued_at ? `${dmy(d.document.issued_at)} ${timeOf(d.document.issued_at)}` : "chưa có"} · trạng thái nguồn {d.document.status}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {d.document.xml_document_id ? <Button size="sm" icon={<Download className="h-4 w-4" />} onClick={() => openDocument(d.document!.xml_document_id!, (m) => toast.push({ tone: "danger", title: m }))}>Tải XML</Button> : null}
                  {d.document.pdf_document_id ? <Button size="sm" icon={<Download className="h-4 w-4" />} onClick={() => openDocument(d.document!.pdf_document_id!, (m) => toast.push({ tone: "danger", title: m }))}>Tải bản đọc</Button> : null}
                </div>
              </div>
            ) : <p className="rounded-lg border border-dashed border-border-strong px-4 py-3 text-muted">Chưa có chứng từ. Yêu cầu chưa phải hoá đơn: chỉ trạng thái từ hệ thống hoá đơn có thẩm quyền mới được hiển thị chính thức.</p>}
          </section>

          {d.status === "unknown" ? (
            <Notice tone="warning" title="Chưa rõ kết quả phát hành">
              Lần gửi trước hết thời gian chờ. Không gửi lại khi chưa tra soát theo khoá <span className="font-mono">{d.provider_request_key}</span>; hệ thống sẽ không tạo hai hoá đơn.
              <div className="mt-2"><Button size="sm" variant="primary" icon={<FileSearch className="h-4 w-4" />} loading={reconcile.pending} disabledReason={d.actions.can_reconcile ? null : d.actions.reconcile_reason} onClick={runReconcile}>Tra soát theo khoá</Button></div>
            </Notice>
          ) : null}
          {d.status === "failed" ? (
            <Notice tone="danger" title="Chưa phát hành được">
              {d.failure_reason}
              {d.actions.resend_same_key ? <p className="mt-1">Gửi lại dùng CÙNG khoá <span className="font-mono">{d.provider_request_key}</span>.</p> : null}
            </Notice>
          ) : null}
          {d.missing_fields.length ? <MissingList title="Thiếu trường bắt buộc" items={d.missing_fields} /> : null}
          {d.actions.can_supplement && d.missing_fields.length ? <SupplementForm row={d} onSaved={reload} /> : null}
          {d.actions.submit_blockers.filter((b) => !b.key.startsWith("buyer.")).length && !d.missing_fields.length && !["issued", "cancelled"].includes(d.status) ? <MissingList title="Chưa gửi phát hành được" items={d.actions.submit_blockers} /> : null}

          <section>
            <h3 className="mb-2 font-bold text-navy">Thông tin người mua (snapshot)</h3>
            <KeyValue items={[{ label: "Tên pháp lý", value: d.buyer.legal_name ?? <span className="text-danger">Thiếu</span> }, { label: "Mã số thuế", value: d.buyer.tax_code ?? <span className="text-muted">Chưa có</span> }, { label: "Địa chỉ", value: d.buyer.address ?? <span className="text-muted">Chưa có</span> }, { label: "Email nhận hoá đơn", value: d.buyer.invoice_email ?? <span className="text-muted">Chưa có</span> }]} />
          </section>

          <section>
            <h3 className="mb-2 font-bold text-navy">Dòng hàng và thuế</h3>
            <SimpleTable caption="Dòng hàng của yêu cầu hoá đơn" head={["Dòng", "SL", "Đơn giá", "Thành tiền", "Thuế", "Cộng"]} rows={d.lines.map((l) => [l.name, l.quantity ?? "", l.unit_price ? money(l.unit_price) : "", l.net ? money(l.net) : "", l.is_adjustment ? "" : `${pct(l.tax_rate)} · ${money(l.tax_amount)}`, money(l.total)])} />
            <p className="mt-2 text-right font-semibold text-navy">Tổng cộng: {money(d.totals.total)}{d.totals.tax ? ` (thuế ${money(d.totals.tax)})` : ""}</p>
            <p className="mt-1 text-xs text-muted">Thuế: {d.tax.state === "configured" ? `đã cấu hình ${d.tax.rates.map((r) => pct(r)).join(", ")}` : d.tax.state === "exempt" ? "không chịu thuế" : "chưa xác định (chặn)"} · {d.tax.note}</p>
            {d.related_invoice ? <p className="mt-1 text-xs text-muted">Điều chỉnh/thay thế cho hoá đơn {d.related_invoice.invoice_no} ({d.related_invoice.request_code}, nguồn: {d.related_invoice.status}).</p> : null}
          </section>

          <section className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
            <Button variant="primary" icon={d.status === "failed" ? <RefreshCw className="h-4 w-4" /> : <Send className="h-4 w-4" />} disabledReason={d.actions.can_submit ? null : d.actions.submit_reason} onClick={() => setConfirm(true)}>{d.status === "failed" ? "Gửi lại cùng khoá" : "Gửi phát hành"}</Button>
            <span className="text-xs text-muted">Khoá yêu cầu <span className="font-mono">{d.provider_request_key}</span> · lập bởi {d.requested_by?.display_name ?? "chưa rõ"} {dmy(d.created_at)}</span>
          </section>
          {err?.code === "VERSION_CONFLICT" ? <VersionConflict onReload={reload} /> : err ? <MissingList title={err.message} items={(err.details?.missing as { key: string; label: string }[] | undefined) ?? []} /> : null}
          {err && !(err.details?.missing as unknown[] | undefined)?.length && err.code !== "VERSION_CONFLICT" ? <p role="alert" className="text-danger">{err.message}</p> : null}

          {d.connector_calls.length ? (
            <section>
              <h3 className="mb-2 font-bold text-navy">Lời gọi nhà cung cấp (mô phỏng)</h3>
              <ul className="space-y-1.5">{d.connector_calls.map((c, i) => <li key={i} className="flex flex-wrap gap-2"><TimeText iso={c.at} /> · <span className="font-mono">{c.operation}</span> · {OUTCOME_LABEL[c.outcome] ?? c.outcome}{c.external_id ? ` · ${c.external_id}` : ""}{c.error ? ` · ${c.error}` : ""}</li>)}</ul>
            </section>
          ) : null}
          {d.timeline.length ? (
            <section>
              <h3 className="mb-2 font-bold text-navy">Nhật ký</h3>
              <AuditTimeline items={d.timeline.map((x) => ({ at: `${dmy(x.at)} · ${timeOf(x.at)}`, title: x.summary, actor: x.actor_name ?? undefined }))} />
            </section>
          ) : null}

          <RiskConfirm open={confirm} onClose={() => setConfirm(false)} onConfirm={runSubmit} loading={submit.pending} title={d.status === "failed" ? "Gửi lại phát hành với cùng khoá" : "Gửi phát hành hoá đơn"} confirmLabel="Gửi nhà cung cấp"
            items={[
              { label: "Yêu cầu", value: `${d.code} · ${d.kind_label}` },
              { label: "Đơn hàng", value: `${d.order.code} (snapshot v${d.order.version})` },
              { label: "Người mua", value: `${d.buyer.legal_name ?? ""} · MST ${d.buyer.tax_code ?? "chưa có"}` },
              { label: "Tổng cộng", value: money(d.totals.total) },
              { label: "Nhà cung cấp", value: "Mô phỏng (chưa kết nối thật)" },
              { label: "Khoá yêu cầu", value: <span className="font-mono text-xs">{d.provider_request_key}</span> }
            ]}
            note={<Notice tone="info">Timeout sẽ giữ trạng thái Chưa rõ kết quả; tra soát theo khoá trước khi gửi lại, không tạo hoá đơn trùng.</Notice>} />
        </div>
      )}
    </Drawer>
  );
}

export function monthLabel(m: string) {
  const [y, mm] = m.split("-");
  return `Tháng ${Number(mm)}/${y}`;
}

