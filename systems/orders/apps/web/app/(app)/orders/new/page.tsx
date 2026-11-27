"use client";
/**
 * M04 Tạo đơn từ CRM: chọn cơ hội thắng (mặc định ?opportunity=OPP-206), xem snapshot báo giá được chấp nhận, khách, pháp nhân bán,
 * tiền tệ, phạm vi, thuế từng dòng ("Cần kế toán xác định"), rồi "Lưu đơn nháp". Báo giá chờ duyệt/hết hạn hiện lý do chặn.
 * Gửi lại cùng cơ hội trả cùng đơn; cơ hội mở lại rồi chốt lại thì người dùng chọn điều chỉnh đơn hiện có hay tạo giao dịch mới (có lý do).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, CircleAlert, RefreshCw, Save } from "lucide-react";
import { Button, Card, Field, Modal, Notice, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { PageHeader, ApiState, MetaBar } from "@/components/page";
import { MissingList, Money, NoteBox, PersonLabel, SourceRef, type MemberLite } from "@/components/common";
import { ActionError, EntitlementText, TaxChip } from "@/components/g1-orders";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

interface OppLine { seq: number; sku: string; name: string; quantity: string; unit: string; unit_price: string; tax_state: "configured" | "exempt" | "unknown"; tax_rate: string | null; tax_label: string; net: string; tax_amount: string | null; total: string | null; entitlement: Record<string, unknown> }
interface Opp {
  id: string;
  opportunity_id: string;
  title: string;
  won_at: string | null;
  won_occurrence_id: string | null;
  source_key: string;
  customer: { id: string; code: string; display_name: string; legal_name: string; kind: string; tax_code: string | null };
  legal_entity: { id: string; code: string; short_name: string };
  owner: MemberLite | null;
  currency: string;
  quote: { code: string; version: number; status: string; valid_until: string | null; hash: string };
  lines: OppLine[];
  order_discount: string;
  totals: { subtotal: string; discount_total: string; tax_total: string | null; total: string | null; tax_complete: boolean };
  scope: string;
  crm_version: number;
  received_at: string | null;
  eligibility: { ok: boolean; code: string | null; reason: string | null };
  existing_order: { id: string | null; code: string; status: string; status_label: string | null } | null;
  other_orders: { id: string | null; code: string; status: string; status_label: string | null }[];
}
interface OppResponse { items: Opp[]; source: { status: string; sandbox: boolean; last_sync_at: string | null }; today: string }
interface CreateResult { order_id: string; code: string; status: string; replayed: boolean; tax_complete?: boolean; total?: string | null }

const QUOTE_STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" | "pending" | "neutral" }> = {
  accepted: { label: "Khách đã chấp nhận", tone: "success" },
  pending_approval: { label: "Đang chờ duyệt", tone: "warning" },
  expired: { label: "Hết hạn", tone: "danger" },
  draft: { label: "Nháp", tone: "neutral" },
  rejected: { label: "Bị từ chối", tone: "danger" }
};

function ReadField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-[16px] text-muted md:text-sm">{label}</p>
      <div className="flex min-h-[44px] items-center rounded-lg border border-border-strong bg-surface px-3 py-2 text-[16px] text-navy">{children}</div>
    </div>
  );
}

function CheckItem({ ok, title, detail }: { ok: boolean | null; title: string; detail: React.ReactNode }) {
  return (
    <li className="flex gap-3 border-b border-border py-4 last:border-b-0">
      {ok === null ? <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-hidden /> : ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-label="Đạt" /> : <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-label="Cần xử lý" />}
      <div className="min-w-0">
        <p className="text-[16px] font-bold text-navy">{title}</p>
        <p className="mt-0.5 text-[16px] text-muted md:text-sm">{detail}</p>
      </div>
    </li>
  );
}

export default function NewOrderPage() {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const [p, setP] = useUrlState({ opportunity: "" });
  const state = useApi<OppResponse>("/crm/opportunities");
  const [conflict, setConflict] = React.useState<{ orders: { id: string; code: string; status: string }[]; message: string } | null>(null);
  const [reason, setReason] = React.useState("");
  const [partnerRef, setPartnerRef] = React.useState("");

  const items = state.data?.items ?? [];
  const sel = items.find((o) => o.opportunity_id === p.opportunity || o.id === p.opportunity) ?? items.find((o) => o.eligibility.ok) ?? items[0] ?? null;

  const create = useAction(async (key, opp: Opp, force?: { reason: string }) =>
    api.post<CreateResult>("/orders/from-opportunity", { opportunity_id: opp.id, accepted_quote_version: opp.quote.version, customer_id: opp.customer.id, ...(opp.won_occurrence_id ? { won_occurrence_id: opp.won_occurrence_id } : {}), ...(force ? { force_new_transaction: true, reason: force.reason } : {}), ...(partnerRef.trim() ? { partner_ref: partnerRef.trim() } : {}) }, key), { silent: true });

  const save = async (force?: { reason: string }) => {
    if (!sel) return;
    setConflict(null);
    const r = await create.run(sel, force);
    if (!r) return;
    const d = r.data;
    if (d.replayed) toast.push({ tone: "info", title: `Cơ hội đã có đơn ${d.code}`, detail: "Gửi lại cùng cơ hội trả cùng đơn, không tạo trùng" });
    else toast.push({ tone: "success", title: `Đã lưu đơn nháp ${d.code}`, detail: d.tax_complete === false ? "Thuế chưa xác định: chờ kế toán trước khi gửi duyệt" : undefined });
    router.push(`/orders/${d.order_id}`);
  };

  React.useEffect(() => {
    const e = create.error;
    if (e?.code === "CONFLICT" && Array.isArray(e.details?.existing_orders)) setConflict({ orders: e.details!.existing_orders as { id: string; code: string; status: string }[], message: e.message });
  }, [create.error]);

  const blocked = !sel ? "Chọn cơ hội thắng" : !can("order.create") ? "Bạn không có quyền tạo đơn" : sel.existing_order ? `Đã có đơn ${sel.existing_order.code}` : !sel.eligibility.ok && sel.eligibility.code === "QUOTE_NOT_ACCEPTED" ? "Báo giá chưa hợp lệ để tạo đơn" : null;
  const taxUnknown = sel?.lines.some((l) => l.tax_state === "unknown") ?? false;

  const saveButton = (cls?: string) =>
    sel?.existing_order?.id ? (
      <Button variant="primary" size="lg" className={cls} onClick={() => router.push(`/orders/${sel.existing_order!.id}`)}>Mở đơn {sel.existing_order.code}</Button>
    ) : (
      <Button variant="primary" size="lg" className={cls} icon={<Save className="h-4 w-4" />} loading={create.pending} disabledReason={blocked} onClick={() => save()}>Lưu đơn nháp</Button>
    );

  return (
    <>
      <PageHeader code="M04" title="Tạo đơn từ CRM" subtitle="Cơ hội thắng · Phạm vi được cấp quyền" breadcrumb={[{ href: "/orders", label: "Đơn hàng" }, { href: "/orders/new", label: "Tạo đơn" }]} actions={saveButton("w-full md:w-auto")} />
      <ApiState state={state}>
        {(d) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-5">
              {d.source.status !== "connected" ? <Notice tone="info" title="CRM: Chưa kết nối thật · đang dùng nguồn mô phỏng">Chỉ đọc snapshot cơ hội và báo giá; app không sửa dữ liệu CRM. {d.source.last_sync_at ? `Cập nhật cuối ${timeOf(d.source.last_sync_at)} ${dmy(d.source.last_sync_at)}.` : ""}</Notice> : null}
              <Card title="Chọn cơ hội thắng" subtitle={`${d.items.length} cơ hội trong phạm vi của bạn`}>
                {d.items.length === 0 ? (
                  <p className="text-[16px] text-muted md:text-sm">Không có cơ hội thắng trong phạm vi của bạn.</p>
                ) : (
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Cơ hội thắng">
                    {d.items.map((o) => {
                      const active = sel?.id === o.id;
                      const tone = o.existing_order ? "info" : o.eligibility.ok ? "success" : o.eligibility.code === "REOPENED" ? "warning" : "danger";
                      const label = o.existing_order ? `Đã có ${o.existing_order.code}` : o.eligibility.ok ? "Hợp lệ" : o.eligibility.code === "REOPENED" ? "Mở lại, cần chọn" : QUOTE_STATUS[o.quote.status]?.label && o.quote.status !== "accepted" ? `Báo giá ${QUOTE_STATUS[o.quote.status].label.toLowerCase()}` : "Báo giá hết hạn";
                      return (
                        <li key={o.id}>
                          <button type="button" role="radio" aria-checked={active} onClick={() => setP({ opportunity: items.filter((x) => x.opportunity_id === o.opportunity_id).length > 1 ? o.id : o.opportunity_id })} className={cn("flex min-h-[64px] w-full flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors", active ? "border-primary bg-primary-soft" : "border-border hover:border-primary/60")}>
                            <span className="flex w-full flex-wrap items-center justify-between gap-2">
                              <span className="text-[16px] font-bold text-navy">{o.opportunity_id}{o.won_occurrence_id && o.won_occurrence_id !== "w1" ? ` (lần thắng ${o.won_occurrence_id})` : ""}</span>
                              <StatusBadge tone={tone}>{label}</StatusBadge>
                            </span>
                            <span className="text-[16px] text-navy md:text-sm">{o.customer.display_name} · {o.quote.code} v{o.quote.version}</span>
                            <span className="text-sm text-muted">{o.totals.total ? <Money value={o.totals.total} currency={o.currency} short /> : "Giá cuối chưa xác định"}{o.quote.valid_until ? ` · hiệu lực tới ${dmy(o.quote.valid_until)}` : ""}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>

              {sel ? (
                <Card title="Thông tin đơn nháp" subtitle={sel.title}>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <ReadField label="Nguồn CRM">{sel.opportunity_id} / {sel.quote.code} v{sel.quote.version}</ReadField>
                    <ReadField label="Khách hàng">{sel.customer.display_name}</ReadField>
                    <ReadField label="Pháp nhân bán">{sel.legal_entity.short_name}</ReadField>
                    <ReadField label="Tiền tệ">{sel.currency}</ReadField>
                    <ReadField label="Phạm vi">{sel.scope}</ReadField>
                    <ReadField label="Thuế">{taxUnknown ? <span className="font-semibold text-warning">Cần kế toán xác định</span> : "Theo cấu hình sản phẩm đã duyệt"}</ReadField>
                    <label className="block md:col-span-2" htmlFor="partner-ref">
                      <span className="text-[13px] font-semibold text-muted">Mã giới thiệu đối tác (tuỳ chọn)</span>
                      <input id="partner-ref" value={partnerRef} onChange={(e) => setPartnerRef(e.target.value)} maxLength={60} placeholder="Coupon hoặc mã link của đối tác, vd: AN-PHAT-10" className="mt-1 h-11 w-full rounded-lg border border-border bg-white px-3 text-[16px] md:text-sm" />
                      <span className="mt-1 block text-xs text-muted">Khi đơn được xác nhận, mã này gửi sang hệ Đối tác để ghi nhận đơn được giới thiệu theo chính sách hoa hồng.</span>
                    </label>
                  </div>

                  <h3 className="mt-6 text-[16px] font-bold text-navy">Sản phẩm trong báo giá được chấp nhận</h3>
                  <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
                    {sel.lines.map((l) => (
                      <li key={l.seq} className="grid grid-cols-1 gap-2 px-4 py-3 md:grid-cols-[1fr_auto]">
                        <div className="min-w-0">
                          <p className="text-[16px] font-semibold text-navy">{l.sku} · {l.name}</p>
                          <p className="text-[16px] text-muted md:text-sm">{l.quantity} {l.unit} × <Money value={l.unit_price} currency={sel.currency} /></p>
                          <div className="mt-1"><EntitlementText e={l.entitlement} /></div>
                        </div>
                        <div className="flex flex-row items-center justify-between gap-2 md:flex-col md:items-end">
                          <TaxChip l={l} />
                          <Money value={l.total} currency={sel.currency} strong />
                        </div>
                      </li>
                    ))}
                  </ul>
                  <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[16px] md:text-sm">
                    <dt className="text-muted">Tạm tính sau giảm</dt><dd className="text-right"><Money value={sel.totals.subtotal} currency={sel.currency} /></dd>
                    <dt className="text-muted">Thuế</dt><dd className="text-right">{sel.totals.tax_total === null ? <span className="text-warning">Chưa xác định</span> : <Money value={sel.totals.tax_total} currency={sel.currency} />}</dd>
                    <dt className="font-semibold text-navy">Tổng thanh toán cuối</dt><dd className="text-right">{sel.totals.total === null ? <span className="font-semibold text-warning">Chưa xác định (thuế)</span> : <Money value={sel.totals.total} currency={sel.currency} strong />}</dd>
                  </dl>

                  <div className="mt-5 space-y-3">
                    <NoteBox tone="warning">Chọn báo giá đã được khách chấp nhận. Hoàn thiện thông tin người mua, giá và thuế trước khi xác nhận đơn.{taxUnknown ? " Thuế chưa xác định: đơn chỉ lưu nháp, không mặc định 0%." : ""}</NoteBox>
                    {!sel.eligibility.ok && sel.eligibility.code === "QUOTE_NOT_ACCEPTED" ? <MissingList title="Chưa tạo được đơn từ báo giá này" items={[{ key: "quote", label: sel.eligibility.reason ?? "Báo giá chưa hợp lệ" }]} /> : null}
                    {sel.existing_order ? <Notice tone="info" title={`Đã có đơn ${sel.existing_order.code} từ lần thắng này`}>Gửi lại cùng cơ hội trả cùng đơn, không tạo trùng. {sel.existing_order.id ? <Link className="font-semibold text-primary underline" href={`/orders/${sel.existing_order.id}`}>Mở đơn {sel.existing_order.code}</Link> : null}</Notice> : null}
                    {sel.eligibility.code === "REOPENED" ? <Notice tone="warning" title="Cơ hội được mở lại rồi chốt lại">{sel.eligibility.reason}</Notice> : null}
                    {conflict ? null : <ActionError error={create.error} onReload={state.reload} />}
                  </div>

                  <div className="mt-5 flex flex-col gap-2 sm:flex-row">
                    <Button size="lg" className="min-h-[44px] w-full sm:w-auto" icon={<RefreshCw className="h-4 w-4" />} loading={state.loading} onClick={() => { state.reload(); toast.push({ tone: "info", title: "Đã kiểm tra lại với nguồn CRM", detail: "Trạng thái và hạn báo giá được đọc lại; nút lưu dùng kết quả mới nhất" }); }}>Kiểm tra thông tin</Button>
                    {saveButton("w-full sm:w-auto")}
                  </div>
                </Card>
              ) : null}
              <MetaBar meta={state.meta} onRefresh={state.reload} label="Nguồn CRM đọc lúc" />
            </div>

            <aside className="min-w-0">
              <Card title="Kiểm tra trước khi tiếp tục">
                {sel ? (
                  <ul>
                    <CheckItem ok={sel.eligibility.ok || Boolean(sel.existing_order)} title="Nguồn giao dịch" detail={sel.eligibility.ok ? `Đã liên kết hồ sơ CRM ${sel.opportunity_id}, báo giá ${sel.quote.code} v${sel.quote.version} ${QUOTE_STATUS[sel.quote.status]?.label.toLowerCase() ?? sel.quote.status}` : sel.existing_order ? `Đã có đơn ${sel.existing_order.code}` : sel.eligibility.reason ?? "Báo giá chưa hợp lệ"} />
                    <CheckItem ok={null} title="Thông tin bắt buộc" detail={`${sel.customer.legal_name}${sel.customer.tax_code ? ` · MST ${sel.customer.tax_code}` : " · chưa có mã số thuế"}. Thẩm quyền ký kiểm tra ở bước hợp đồng.`} />
                    <CheckItem ok={!taxUnknown} title="Thuế và giá cuối" detail={taxUnknown ? "Chờ kế toán xác định thuế; chưa có tổng thanh toán cuối" : <>Tổng <Money value={sel.totals.total} currency={sel.currency} /> theo báo giá đã chấp nhận</>} />
                    <CheckItem ok={null} title="Phiên bản nội dung" detail="Nháp · chưa phát hành. Khi xác nhận, đơn lưu snapshot bất biến kèm hash." />
                    <CheckItem ok={null} title="Người phụ trách" detail={sel.owner ? <PersonLabel member={sel.owner} size={24} /> : "Chưa có"} />
                  </ul>
                ) : (
                  <p className="text-[16px] text-muted md:text-sm">Chọn một cơ hội để kiểm tra.</p>
                )}
                {sel ? <div className="mt-3"><SourceRef code={`${sel.opportunity_id} · ${sel.won_occurrence_id ?? "chưa thắng"}`} label="khoá nguồn chống trùng" /></div> : null}
              </Card>
            </aside>
          </div>
        )}
      </ApiState>

      <Modal open={Boolean(conflict)} onClose={() => setConflict(null)} title="Cơ hội đã có đơn ở lần thắng trước" footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button size="lg" className="min-h-[44px]" onClick={() => setConflict(null)}>Để sau</Button>
          {conflict?.orders[0] ? <Button size="lg" className="min-h-[44px]" onClick={() => router.push(`/orders/${conflict.orders[conflict.orders.length - 1].id}/changes`)}>Điều chỉnh {conflict.orders[conflict.orders.length - 1].code}</Button> : null}
          <Button size="lg" className="min-h-[44px]" variant="primary" loading={create.pending} disabledReason={reason.trim().length < 5 ? "Ghi lý do tạo giao dịch mới (tối thiểu 5 ký tự)" : null} onClick={() => save({ reason: reason.trim() })}>Tạo giao dịch mới</Button>
        </div>
      }>
        <p className="text-[16px] text-navy md:text-sm">{conflict?.message}</p>
        <ul className="mt-3 space-y-1 text-[16px] md:text-sm">
          {conflict?.orders.map((o) => <li key={o.id}><Link className="font-semibold text-primary underline" href={`/orders/${o.id}`}>{o.code}</Link> · {o.status}</li>)}
        </ul>
        <Field label="Lý do tạo giao dịch mới" htmlFor="new-tx-reason" className="mt-4" required>
          <Textarea id="new-tx-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="text-[16px]" />
        </Field>
        <p className="mt-2 text-sm text-muted">Hệ thống không tự sinh đơn trùng: chọn điều chỉnh đơn hiện có (thay đổi phạm vi/giá) hoặc tạo giao dịch mới có lý do và audit.</p>
      </Modal>
    </>
  );
}
