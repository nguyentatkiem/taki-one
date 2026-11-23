"use client";
/**
 * M07 Điều chỉnh và huỷ đơn: giá trị trước/sau, lý do, phụ lục liên kết, ảnh hưởng lịch thu (xem trước rebalance từ máy chủ),
 * quyền lợi, hoàn tiền liên quan (chỉ hiển thị: hoàn là nghiệp vụ riêng). "Gửi duyệt thay đổi" qua RiskConfirm; người lập không tự duyệt.
 * Huỷ đơn chỉ khi chưa có khoản thu/phân bổ; đơn đã có tiền dùng "Huỷ phần còn lại".
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Send, Trash2 } from "lucide-react";
import { Button, Card, Field, Input, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { PageHeader, ApiState } from "@/components/page";
import { MissingList, Money, NoteBox, RiskConfirm, TimeText, useOfflineDraft } from "@/components/common";
import { ActionError, OrderSubNav, vndShort, type OrderDetail } from "@/components/g1-orders";
import { api, qs, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, money } from "@/lib/format";

type Kind = "decrease" | "increase" | "cancel_partial" | "cancel_remaining";
const KINDS: { key: Kind; label: string; hint: string }[] = [
  { key: "decrease", label: "Giảm phạm vi", hint: "Bớt sản phẩm/quyền lợi, giảm nghĩa vụ" },
  { key: "increase", label: "Tăng phạm vi", hint: "Bổ sung sản phẩm/quyền lợi, tăng nghĩa vụ" },
  { key: "cancel_partial", label: "Huỷ một phần", hint: "Huỷ phần chưa thực hiện theo số tiền" },
  { key: "cancel_remaining", label: "Huỷ phần còn lại", hint: "Giảm nghĩa vụ về đúng số đã thu ròng; giữ lịch sử, không xoá giao dịch" }
];

interface Preview {
  ok: boolean;
  code: string | null;
  error: string | null;
  as_of: string;
  obligation_before: string;
  obligation_after: string;
  delta: string;
  net_allocated: string;
  receivable_before: string;
  receivable_after: string;
  credit_after: string;
  schedule_version: number | null;
  schedule_before: { id: string; seq: number; label: string | null; due_date: string | null; amount: string; remaining: string }[];
  schedule_after: { seq: number; label: string | null; due_date: string | null; amount: string; remaining: string; changed: boolean }[];
  changes: string[];
  refunds: { code: string; amount: string; status: string; reason: string }[];
  entitlements: { sku: string; name: string; quantity: string; unit: string; entitlement: Record<string, unknown> }[];
  refund_note: string;
}

const ADJ_TONE: Record<string, "pending" | "success" | "danger" | "neutral"> = { pending_approval: "pending", approved: "success", rejected: "danger", withdrawn: "neutral", draft: "neutral" };
const REFUND_LABEL: Record<string, string> = { succeeded: "đã hoàn", pending_approval: "chờ duyệt", approved: "đã duyệt, chưa hoàn", processing: "đang xử lý", unknown: "chưa rõ kết quả", failed: "thất bại", rejected: "bị từ chối", cancelled: "đã huỷ", draft: "nháp" };

function ImpactItem({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 border-b border-border py-4 last:border-b-0">
      <span className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-hidden />
      <div className="min-w-0 text-[16px] md:text-sm">
        <p className="font-bold text-navy">{title}</p>
        <div className="mt-0.5 text-muted">{children}</div>
      </div>
    </li>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-border py-4 sm:grid-cols-[200px_1fr] sm:gap-4">
      <dt className="text-[16px] text-muted md:text-sm">{label}</dt>
      <dd className="text-[16px] font-bold text-navy md:text-sm">{children}</dd>
    </div>
  );
}

export default function OrderChangesPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const state = useApi<OrderDetail>(`/orders/${encodeURIComponent(id)}`);
  useRealtime(["order.updated", "approval.updated", "refund.updated", "schedule.updated", "resync"], () => state.reload());
  const [kind, setKind] = React.useState<Kind>("decrease");
  const [amount, setAmount] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  const [reason, setReason, clearReason] = useOfflineDraft(`g1-adj-reason:${id}`);
  const [amendment, setAmendment] = React.useState("");
  const [entImpact, setEntImpact] = React.useState("");
  const [invoiceNote, setInvoiceNote] = React.useState("");
  const [dialog, setDialog] = React.useState<null | "submit" | "cancel">(null);
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(amount), 300);
    return () => clearTimeout(t);
  }, [amount]);

  const d = state.data;
  const confirmed = d?.status === "confirmed";
  const amountOk = /^\d{1,15}$/.test(debounced) && debounced !== "0" && !/^0+$/.test(debounced);
  const delta = kind === "cancel_remaining" ? null : amountOk ? (kind === "increase" ? debounced : `-${debounced}`) : null;
  const previewPath = confirmed && (kind === "cancel_remaining" || delta) ? `/orders/${encodeURIComponent(id)}/adjustment-preview${qs({ kind, delta })}` : null;
  const preview = useApi<Preview>(previewPath);
  const pv = previewPath ? preview.data : null;

  const submit = useAction(async (key, od: OrderDetail, p: Preview) =>
    api.post<{ code: string; approval: { code: string } }>("/order-adjustments", {
      order_id: od.id,
      kind,
      delta: p.delta,
      reason: reason.trim(),
      ...(amendment ? { amendment_contract_id: amendment } : {}),
      impact: { ...(entImpact.trim() ? { entitlement: entImpact.trim() } : {}), ...(invoiceNote.trim() ? { invoice: invoiceNote.trim() } : {}) },
      expected_version: od.version
    }, key));
  const cancel = useAction(async (key, od: OrderDetail, why: string) => api.post(`/orders/${od.id}/cancel`, { reason: why, expected_version: od.version }, key));

  const doSubmit = async (od: OrderDetail, p: Preview) => {
    const r = await submit.run(od, p);
    setDialog(null);
    if (r) {
      toast.push({ tone: "success", title: `Đã gửi duyệt ${r.data.code}`, detail: `Yêu cầu ${r.data.approval.code}; nghĩa vụ chỉ đổi sau khi được duyệt` });
      clearReason();
      setAmount("");
      setEntImpact("");
      setInvoiceNote("");
      state.reload();
    }
  };

  return (
    <ApiState state={state}>
      {(od) => {
        const L = od.money.ledger;
        const amendments = od.contracts.filter((c) => c.kind === "amendment");
        const kindLabel = KINDS.find((k) => k.key === kind)!.label;
        const submitReason = od.actions.adjust ?? (!pv ? (kind === "cancel_remaining" ? "Đang tính phần còn lại" : "Nhập số tiền thay đổi") : !pv.ok ? pv.error ?? "Chưa áp dụng được" : reason.trim().length < 5 ? "Ghi lý do tối thiểu 5 ký tự" : null);
        const pendingAdj = od.adjustments.find((a) => a.status === "pending_approval");
        return (
          <>
            <PageHeader
              code="M07"
              title="Điều chỉnh và hủy đơn"
              subtitle="Giá trị trước sau · Phạm vi được cấp quyền"
              breadcrumb={[{ href: "/orders", label: "Đơn hàng" }, { href: `/orders/${od.id}`, label: od.code }, { href: `/orders/${od.id}/changes`, label: "Điều chỉnh" }]}
              actions={<Button variant="primary" size="lg" className="min-h-[44px] w-full md:w-auto" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={submitReason} onClick={() => setDialog("submit")}>Gửi duyệt thay đổi</Button>}
            />
            <OrderSubNav id={od.id} code={od.code} />
            <div className="space-y-4">
              <ActionError error={submit.error ?? cancel.error} onReload={state.reload} />
              {od.status === "draft" || od.status === "pending_approval" ? (
                <Notice tone="info" title="Đơn chưa xác nhận">Đơn nháp sửa trực tiếp ở <Link href={`/orders/${od.id}/lines`} className="font-semibold text-primary underline">Dòng hàng</Link>; điều chỉnh có duyệt chỉ áp dụng cho đơn đã xác nhận.</Notice>
              ) : null}
              {pendingAdj ? <Notice tone="warning" title={`${pendingAdj.code} đang chờ duyệt${pendingAdj.approval_code ? ` (${pendingAdj.approval_code})` : ""}`}>Chờ quyết định hoặc rút yêu cầu trước khi lập điều chỉnh mới. {pendingAdj.approval_id ? <Link href={`/approvals/${pendingAdj.approval_id}`} className="font-semibold text-primary underline">Mở yêu cầu duyệt</Link> : null}</Notice> : null}

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
                <Card title={`Điều chỉnh ${kindLabel.toLowerCase()} · ${od.code}`}>
                  <dl>
                    <Row label="Nghĩa vụ trước"><Money value={pv?.obligation_before ?? L.obligation} currency={od.currency} /></Row>
                    <Row label={kind === "increase" ? "Tăng phạm vi" : kind === "cancel_remaining" ? "Huỷ phần còn lại" : "Giảm phạm vi"}>{pv ? <Money value={pv.delta} currency={od.currency} /> : <span className="font-normal text-muted">Nhập số tiền</span>}</Row>
                    <Row label="Nghĩa vụ sau">{pv ? <Money value={pv.obligation_after} currency={od.currency} /> : <span className="font-normal text-muted">Chưa tính</span>}</Row>
                    <Row label="Hoàn tiền liên quan">{od.refunds.length ? od.refunds.map((r) => `${r.code} · ${money(r.amount, od.currency)} (${REFUND_LABEL[r.status] ?? r.status})`).join("; ") : od.explain.refunds_hidden ? "Ẩn theo quyền" : "Không có"}</Row>
                  </dl>

                  <fieldset className="mt-5 space-y-4" disabled={!confirmed}>
                    <legend className="sr-only">Nội dung điều chỉnh</legend>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <Field label="Loại thay đổi" htmlFor="adj-kind" hint={KINDS.find((k) => k.key === kind)!.hint}>
                        <Select id="adj-kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)} className="h-11 text-[16px] md:h-10 md:text-sm">
                          {KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
                        </Select>
                      </Field>
                      <Field label="Số tiền thay đổi (đ, trước dấu)" htmlFor="adj-amount" hint={kind === "cancel_remaining" ? `Tự tính bằng phần còn phải thu ${money(L.receivable, od.currency)}` : "Nhập số dương; hệ thống áp dấu theo loại"}>
                        <Input id="adj-amount" inputMode="numeric" value={kind === "cancel_remaining" ? L.receivable : amount} readOnly={kind === "cancel_remaining"} onChange={(e) => setAmount(e.target.value.replace(/[.\s,]/g, ""))} className="text-[16px] md:text-sm" />
                      </Field>
                    </div>
                    <Field label="Lý do" htmlFor="adj-reason" required hint="Giữ nháp trên máy khi mất mạng; không tự gửi">
                      <Textarea id="adj-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: Giảm phạm vi được hai bên thống nhất" className="text-[16px] md:text-sm" />
                    </Field>
                    <Field label="Tài liệu (phụ lục liên kết)" htmlFor="adj-amend" hint="Phụ lục là tài liệu có luồng ký riêng; chữ ký phụ lục không tự cập nhật số tiền">
                      <Select id="adj-amend" value={amendment} onChange={(e) => setAmendment(e.target.value)} className="h-11 text-[16px] md:h-10 md:text-sm">
                        <option value="">Không gắn phụ lục</option>
                        {amendments.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.legal_status_label ?? a.legal_status}</option>)}
                      </Select>
                    </Field>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <Field label="Quyền lợi thay đổi" htmlFor="adj-ent">
                        <Textarea id="adj-ent" rows={2} value={entImpact} onChange={(e) => setEntImpact(e.target.value)} placeholder="Ví dụ: Bớt 1 buổi coaching" className="text-[16px] md:text-sm" />
                      </Field>
                      <Field label="Ghi chú hoá đơn" htmlFor="adj-inv">
                        <Textarea id="adj-inv" rows={2} value={invoiceNote} onChange={(e) => setInvoiceNote(e.target.value)} placeholder="Kế toán kiểm tra hoá đơn điều chỉnh" className="text-[16px] md:text-sm" />
                      </Field>
                    </div>
                  </fieldset>
                  {pv && !pv.ok ? <div className="mt-4"><MissingList title="Chưa áp dụng được điều chỉnh" items={[{ key: "plan", label: pv.error ?? "Không hợp lệ" }]} />{pv.code === "INSUFFICIENT_AVAILABLE" ? <p className="mt-2 text-sm"><Link href={`/refunds?order=${od.id}`} className="font-semibold text-primary underline">Mở Hoàn tiền</Link> để lập yêu cầu hoàn riêng.</p> : null}</div> : null}
                  <div className="mt-5 md:hidden">
                    <Button variant="primary" size="lg" className="min-h-[44px] w-full text-[16px]" icon={<Send className="h-5 w-5" />} loading={submit.pending} disabledReason={submitReason} onClick={() => setDialog("submit")}>Gửi duyệt thay đổi</Button>
                  </div>
                </Card>

                <aside className="min-w-0 space-y-5">
                  <Card title="Ảnh hưởng thay đổi" subtitle={pv ? `Tính tới ngày ${dmy(pv.as_of)}` : "Xem trước sau khi nhập số tiền"}>
                    <ul>
                      <ImpactItem title="Lịch thu">
                        {pv ? (pv.changes.length ? pv.changes.map((c) => <span key={c} className="block">{c}</span>) : pv.schedule_version ? "Không đổi các đợt" : "Đơn chưa có lịch thu đang hiệu lực") : `Lịch v${od.money.schedule_version ?? "?"}: ${od.money.installments.map((i) => `${i.label} ${vndShort(i.amount)}`).join(", ") || "chưa có"}`}
                        {pv?.schedule_after.length ? <span className="mt-1 block text-xs">Lịch mới (phiên bản kế tiếp của v{pv.schedule_version ?? "?"}) kích hoạt khi duyệt; tổng các đợt = nghĩa vụ sau. Đề xuất lịch đang chờ dựa trên nghĩa vụ cũ sẽ hết hiệu lực.</span> : null}
                      </ImpactItem>
                      <ImpactItem title="Hoàn tiền">{pv?.refund_note ?? "Không tự chuyển tiền hoàn; hoàn tiền là nghiệp vụ riêng"}{od.refunds.length ? <span className="block">{od.refunds.map((r) => `${r.code} ${REFUND_LABEL[r.status] ?? r.status} ${vndShort(r.amount)}`).join("; ")} riêng</span> : null}</ImpactItem>
                      <ImpactItem title="Công nợ">{pv ? <>Còn phải thu {vndShort(pv.receivable_before)} → {vndShort(pv.receivable_after)}{pv.credit_after !== "0" ? `; dư có ${vndShort(pv.credit_after)}` : ""}</> : <>Còn phải thu {vndShort(L.receivable)}</>}</ImpactItem>
                      <ImpactItem title="Hoá đơn">{invoiceNote.trim() || "Tạo yêu cầu kiểm tra điều chỉnh (kế toán xác nhận)"}</ImpactItem>
                      <ImpactItem title="Quyền lợi">{entImpact.trim() || (pv?.entitlements.length ? `${pv.entitlements.length} dòng quyền lợi hiện tại; ghi rõ phần thay đổi` : "Ghi rõ phần quyền lợi thay đổi")}</ImpactItem>
                    </ul>
                  </Card>
                  {pv?.schedule_after.length ? (
                    <Card title="Lịch thu trước / sau">
                      <ul className="divide-y divide-border text-[16px] md:text-sm">
                        {pv.schedule_after.map((a, i) => {
                          const b = pv.schedule_before[i];
                          return (
                            <li key={a.seq} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                              <span className="font-semibold text-navy">{a.label}{a.due_date ? <span className="font-normal text-muted"> · hạn {dmy(a.due_date)}</span> : null}</span>
                              <span className="tabular-nums">{b && b.amount !== a.amount ? <><s className="text-muted">{money(b.amount, od.currency)}</s> → </> : null}<strong className={a.changed ? "text-primary" : "text-navy"}>{money(a.amount, od.currency)}</strong></span>
                            </li>
                          );
                        })}
                      </ul>
                    </Card>
                  ) : null}
                </aside>
              </div>

              <Card title="Điều chỉnh của đơn" subtitle="Bản đã xác nhận giữ lịch sử; mỗi điều chỉnh là chứng từ riêng có duyệt">
                {od.adjustments.length ? (
                  <ul className="divide-y divide-border">
                    {od.adjustments.map((a) => (
                      <li key={a.id} className="grid grid-cols-1 gap-2 py-3 md:grid-cols-[minmax(0,1fr)_auto]">
                        <div className="min-w-0 text-[16px] md:text-sm">
                          <p className="font-bold text-navy">{a.code} · {a.kind_label} <Money value={a.delta} currency={od.currency} /></p>
                          <p className="text-muted">{a.reason}</p>
                          <p className="text-xs text-muted">{a.amendment_code ? `Phụ lục ${a.amendment_code} · ` : ""}Lập bởi {a.requested_by?.display_name ?? "không rõ"} · <TimeText iso={a.created_at} />{a.effective_date ? ` · hiệu lực ${dmy(a.effective_date)}` : ""}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 md:justify-end">
                          <StatusBadge tone={ADJ_TONE[a.status] ?? "neutral"}>{a.status_label}</StatusBadge>
                          {a.approval_id ? <Link href={`/approvals/${a.approval_id}`} className="text-sm font-semibold text-primary hover:underline">{a.approval_code ?? "Phê duyệt"}</Link> : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-[16px] text-muted md:text-sm">Chưa có điều chỉnh.</p>}
              </Card>

              <Card title="Huỷ đơn" subtitle="Chỉ huỷ khi chưa có khoản thu/phân bổ; huỷ có lý do và audit">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-[16px] text-muted md:text-sm">{od.actions.cancel ?? "Đơn chưa có tiền: có thể huỷ toàn bộ. Yêu cầu thu đang hiệu lực phải thu hồi trước."}</p>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    {od.actions.cancel && confirmed && L.receivable !== "0" ? <Button size="lg" className="min-h-[44px]" onClick={() => setKind("cancel_remaining")}>Chọn Huỷ phần còn lại</Button> : null}
                    <Button size="lg" className="min-h-[44px]" variant="danger" icon={<Trash2 className="h-4 w-4" />} loading={cancel.pending} disabledReason={od.actions.cancel} onClick={() => setDialog("cancel")}>Huỷ đơn</Button>
                  </div>
                </div>
              </Card>
              <NoteBox>Hủy/giảm nghĩa vụ không tự chuyển tiền hoàn. Nghĩa vụ, lịch thu và số liệu công nợ chỉ đổi sau khi yêu cầu được duyệt đúng phiên bản; người lập không tự duyệt.</NoteBox>
            </div>

            {pv ? (
              <RiskConfirm
                open={dialog === "submit"}
                onClose={() => setDialog(null)}
                loading={submit.pending}
                title={`Gửi duyệt ${kindLabel.toLowerCase()} ${od.code}`}
                confirmLabel="Gửi duyệt thay đổi"
                items={[
                  { label: "Đơn / phiên bản", value: `${od.code} · v${od.version}` },
                  { label: "Thay đổi", value: money(pv.delta, od.currency) },
                  { label: "Nghĩa vụ", value: `${money(pv.obligation_before, od.currency)} → ${money(pv.obligation_after, od.currency)}` },
                  { label: "Lịch thu sau", value: pv.schedule_after.length ? pv.schedule_after.map((s) => `${s.label} ${vndShort(s.amount)}`).join(", ") : "Không đổi" },
                  { label: "Phụ lục", value: amendments.find((a) => a.id === amendment)?.code ?? "Không gắn" },
                  { label: "Người duyệt", value: "Trưởng tài chính (đến 50 triệu) hoặc Giám đốc (trên 50 triệu)" }
                ]}
                note={<p className="text-sm text-muted">Lý do: {reason.trim()}</p>}
                onConfirm={() => doSubmit(od, pv)}
              />
            ) : null}
            <RiskConfirm
              open={dialog === "cancel"}
              onClose={() => setDialog(null)}
              loading={cancel.pending}
              tone="danger"
              requireReason
              title={`Huỷ đơn ${od.code}`}
              confirmLabel="Huỷ đơn"
              items={[{ label: "Trạng thái", value: od.status_label ?? od.status }, { label: "Giá trị", value: money(od.totals.total, od.currency) }, { label: "Khoản thu", value: "Chưa có khoản thu/phân bổ" }]}
              onConfirm={async (why) => { const r = await cancel.run(od, why); setDialog(null); if (r) { toast.push({ tone: "success", title: `Đã huỷ ${od.code}` }); router.push(`/orders/${od.id}`); } }}
            />
          </>
        );
      }}
    </ApiState>
  );
}
