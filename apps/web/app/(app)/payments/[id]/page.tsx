"use client";
/**
 * M38 Kiểm tra khoản thu (điện thoại) / chi tiết khoản thu (máy tính) (G3).
 * Thông tin cần kiểm tra: trạng thái, số tiền (thông báo), bằng chứng hiện có, kết luận. "Mở đối chiếu": bằng chứng, tài liệu (bản che theo
 * quyền), tra cứu ngân hàng gắn vào đúng khoản, xác nhận chỉ khi có nguồn tin cậy (không bằng ảnh chuyển khoản), loại thông báo.
 * Khoản đã xác nhận: số dư, sổ phân bổ, chuyển phân bổ nhầm đơn, đảo khoản thu. Mất mạng không xếp hàng lệnh tiền.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowRightLeft, FileSearch, Split, Undo2 } from "lucide-react";
import { Button, Card, Drawer, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { DatasetBadge, Money, MoneyRows, NoteBox, RiskConfirm, TimeText } from "@/components/common";
import { ActionErrorBox, CardLine, Chip, OfflineBanner, RECEIPT_TONE, ResponsiveTable, useMoneyAction, useMoneyOnline, useStepUpGuard } from "@/components/g3-money";
import { ReconcilePanel, TransferModal, type ReceiptDetail } from "@/components/g3-receipts";
import { api, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, money } from "@/lib/format";

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] gap-3 border-b border-border py-4 last:border-b-0 md:grid-cols-[220px_1fr]">
      <dt className="text-base text-muted md:text-[15px]">{label}</dt>
      <dd className="text-base font-bold text-navy md:text-[15px]">{children}</dd>
    </div>
  );
}

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const { session } = useSession();
  const state = useApi<ReceiptDetail>(`/payments/${id}`);
  const { online, offlineReason } = useMoneyOnline(state.reload);
  const step = useStepUpGuard();
  const [panel, setPanel] = React.useState(false);
  const [transfer, setTransfer] = React.useState<ReceiptDetail["ledger"][number] | null>(null);
  const [reverse, setReverse] = React.useState(false);
  useRealtime(["receipt.updated", "allocation.updated", "resync"], (e: any) => {
    if (!e?.data?.id || e.data.id === id || e.data.receipt_id === id || e.type === "resync") state.reload();
  });
  const rev = useMoneyAction(async (key, reason: string) => api.post(`/receipts/${id}/reverse`, { reason, expected_version: state.data!.version }, key));
  const d = state.data;
  const today = session?.now ? dmy(session.now) : "";
  return (
    <>
      <PageHeader
        code="M38"
        title={<><span className="md:hidden">Kiểm tra khoản thu</span><span className="hidden md:inline">{d ? `Khoản thu ${d.code}` : "Kiểm tra khoản thu"}</span></>}
        subtitle={`Ngày ${today} · Theo quyền được cấp`}
        breadcrumb={d ? [{ href: "/payments", label: "Thu tiền" }, { href: `/payments/${d.id}`, label: d.code }] : undefined}
        badges={d ? <><Chip tone={RECEIPT_TONE[d.status]}>{d.status_label}</Chip><DatasetBadge dataset={d.dataset} /></> : null}
        actions={d && d.status === "confirmed" ? (
          <Link href={`/payments/${d.id}/allocate`} aria-disabled={!d.actions.can_allocate} className={`inline-flex h-12 w-full items-center justify-center gap-2 rounded-md px-5 text-[15px] font-semibold md:w-auto ${d.actions.can_allocate && online ? "bg-primary text-white hover:bg-primary-strong" : "pointer-events-none bg-subtle text-muted"}`} title={d.actions.cannot_allocate_reason ?? offlineReason ?? undefined}><Split className="h-5 w-5" aria-hidden />Phân bổ vào đơn</Link>
        ) : null}
      />
      <OfflineBanner online={online} />
      <ApiState state={state}>
        {(d) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-5">
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <Card title="Thông tin cần kiểm tra">
                <dl>
                  <InfoRow label={d.code}>{d.status_label}</InfoRow>
                  <InfoRow label={d.amount_label}><Money value={d.amount} currency={d.currency} /></InfoRow>
                  <InfoRow label="Bằng chứng hiện có">{d.evidence_summary}</InfoRow>
                  <InfoRow label="Kết luận">{d.conclusion}</InfoRow>
                </dl>
                <dl className="mt-2 hidden md:block">
                  <InfoRow label="Nguồn · pháp nhân">{d.source_label} · {d.legal_entity.short_name}</InfoRow>
                  <InfoRow label="Ngày giao dịch">{dmy(d.txn_date)}</InfoRow>
                  <InfoRow label="Khách · đơn gợi ý">{d.customer_name ?? "Chưa rõ khách"}{d.order_hint?.code ? ` · ${d.order_hint.code}` : ""}</InfoRow>
                  {d.gateway_fee !== "0" ? <InfoRow label="Phí cổng thu">{money(d.gateway_fee, d.currency)}</InfoRow> : null}
                </dl>
                {d.notes ? <p className="mt-3 text-sm text-muted">{d.notes}</p> : null}
                {d.fee_note ? <div className="mt-3"><NoteBox>{d.fee_note}</NoteBox></div> : null}
              </Card>

              {d.status === "pending_verification" ? (
                <NoteBox tone="warning">{d.confirm_check.only_customer_evidence ? "Ảnh chuyển khoản của khách đang chờ đối chiếu. Cần kiểm tra giao dịch nguồn để xác nhận khoản thu." : "Khoản thu đang chờ kiểm tra. Cần bằng chứng từ nguồn tin cậy (sao kê, webhook đã xác thực, tra cứu ngân hàng) hoặc phiếu thu đã kiểm quỹ để xác nhận."}</NoteBox>
              ) : null}
              {d.status === "reversed" || d.status === "rejected" ? <NoteBox tone="warning">{d.status === "reversed" ? "Đã đảo" : "Đã loại"} lúc <TimeText iso={d.reversed_at} /> bởi {d.reversed_by?.display_name ?? "Chưa rõ"}: {d.reversal_reason}. Bản gốc và bút toán giữ nguyên để truy vết.</NoteBox> : null}

              <Button variant="primary" size="lg" className="h-12 w-full text-base md:w-auto" icon={<FileSearch className="h-5 w-5" />} onClick={() => setPanel(true)}>Mở đối chiếu</Button>

              {d.status !== "pending_verification" ? (
                <Card title="Sổ phân bổ" subtitle="Bút toán bất biến: phân bổ (+), đảo (−), hoàn (−). Chuyển nhầm đơn dùng cặp đảo và ghi mới.">
                  <ResponsiveTable
                    caption={`Sổ phân bổ của ${d.code}`}
                    head={["Bút toán", "Đơn · đợt", "Loại", "Số tiền", "Trạng thái", "Lý do", ""]}
                    align={["left", "left", "left", "right", "left", "left", "left"]}
                    empty={<p className="py-4 text-center text-sm text-muted">Chưa phân bổ: số tiền giữ chưa phân bổ, không cộng vào đơn tùy ý.</p>}
                    rows={d.ledger.map((e) => ({
                      key: e.id,
                      cells: [
                        <span key="c">{e.code}<span className="block text-xs font-normal text-muted">{dmy(e.effective_date)}</span></span>,
                        <span key="o">{e.order.id ? <Link href={`/orders/${e.order.id}/schedule`} className="font-semibold text-primary hover:underline">{e.order.code}</Link> : e.order.code}{e.installment_label ? <span className="block text-xs text-muted">{e.installment_label}</span> : null}</span>,
                        <span key="t">{e.entry_label}{e.reversal_of ? <span className="block text-xs text-muted">Đảo {e.reversal_of}</span> : null}{e.transfer_group_id ? <span className="block text-xs text-muted">Nhóm chuyển {e.transfer_group_id.slice(-6)}</span> : null}</span>,
                        <Money key="a" value={e.entry_type === "allocate" ? e.amount : `-${e.amount}`} currency={d.currency} strong />,
                        <span key="s"><Chip tone={e.status === "posted" ? "success" : e.status === "proposed" ? "pending" : "neutral"}>{e.status_label}</Chip>{e.reversed ? <span className="block text-xs text-muted">Đã có bút toán đảo</span> : null}{e.approval_code ? <span className="block text-xs text-muted">{e.approval_code}</span> : null}</span>,
                        <span key="r" className="text-sm">{e.reason}<span className="block text-xs text-muted">{e.posted_by?.display_name ?? e.proposed_by?.display_name ?? ""}</span></span>,
                        e.can_transfer ? <Button key="x" size="sm" icon={<ArrowRightLeft className="h-4 w-4" />} disabledReason={offlineReason} onClick={() => setTransfer(e)}>Chuyển đơn</Button> : <span key="x" />
                      ],
                      card: (
                        <div className="space-y-1">
                          <div className="flex justify-between gap-2"><span className="font-bold text-navy">{e.code} · {e.entry_label}</span><Chip tone={e.status === "posted" ? "success" : "pending"}>{e.status_label}</Chip></div>
                          <CardLine label="Đơn">{e.order.code}</CardLine>
                          <CardLine label="Số tiền" strong><Money value={e.entry_type === "allocate" ? e.amount : `-${e.amount}`} currency={d.currency} /></CardLine>
                          {e.reason ? <p className="text-sm text-muted">{e.reason}</p> : null}
                          {e.can_transfer ? <Button className="mt-2 h-11 w-full" icon={<ArrowRightLeft className="h-4 w-4" />} disabledReason={offlineReason} onClick={() => setTransfer(e)}>Chuyển đơn</Button> : null}
                        </div>
                      )
                    }))}
                  />
                </Card>
              ) : null}
            </div>

            <div className="min-w-0 space-y-5">
              {d.balance ? (
                <Card title="Số dư khoản thu">
                  <p className="text-[30px] font-extrabold leading-none text-primary tabular-nums"><Money value={d.balance.available} currency={d.currency} /></p>
                  <p className="mt-2 text-sm text-muted">Số dư hiện tại khả dụng để phân bổ</p>
                  <MoneyRows currency={d.currency} rows={[
                    { label: "Đã xác nhận (khách trả)", value: d.balance.captured },
                    { label: "Đã phân bổ ròng", value: d.balance.allocated },
                    { label: "Đề xuất đang giữ chỗ", value: d.balance.proposed },
                    { label: "Đã hoàn", value: d.balance.refunded },
                    { label: "Hoàn đang xử lý (giữ chỗ)", value: d.balance.refund_in_flight },
                    { label: "Chưa phân bổ", value: d.balance.unallocated, emphasis: true }
                  ]} />
                </Card>
              ) : null}
              <Card title="Đơn gợi ý" subtitle="Chỉ theo tham chiếu đã kiểm soát, đơn khách đã báo hoặc cùng khách đã xác định">
                {d.suggestions.length ? (
                  <ul className="space-y-3">
                    {d.suggestions.map((s) => (
                      <li key={s.order_id} className="rounded-lg border border-border p-3 text-sm">
                        <p className="font-semibold text-navy">{s.order_code} · {s.customer_name}</p>
                        <p className="text-muted">{s.reason}</p>
                        {s.receivable !== null ? <p className="text-muted">Còn phải thu {money(s.receivable, d.currency)}</p> : null}
                        {d.status === "confirmed" && d.actions.can_allocate ? <Link className="mt-1 inline-block font-semibold text-primary hover:underline" href={`/payments/${d.id}/allocate?order=${encodeURIComponent(s.order_id)}`}>Phân bổ vào {s.order_code}</Link> : null}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Không có gợi ý theo tham chiếu đã kiểm soát. Không gán chỉ vì tên gần giống; xác minh khách trước khi phân bổ.</p>}
              </Card>
              {d.notices.length || d.refunds.length ? (
                <Card title="Liên quan">
                  <ul className="space-y-2 text-sm">
                    {d.notices.map((n) => <li key={n.id}>Khách báo đã chuyển {money(n.amount_claimed, d.currency)}{n.pr_code ? ` theo ${n.pr_code}` : ""} · <TimeText iso={n.created_at} />{n.note ? <span className="block text-muted">{n.note}</span> : null}</li>)}
                    {d.refunds.map((r) => <li key={r.id}>Hoàn {r.code}: {money(r.amount, d.currency)} · {r.status}</li>)}
                  </ul>
                </Card>
              ) : null}
              {d.status === "confirmed" ? (
                <Card title="Đảo khoản thu">
                  <p className="mb-3 text-sm text-muted">Dùng khi ngân hàng báo ghi có nhầm. Hệ thống ghi bút toán đảo cho mọi phân bổ trong một giao dịch; bản gốc giữ nguyên, có liên kết.</p>
                  <Button variant="danger" icon={<Undo2 className="h-4 w-4" />} disabledReason={!d.actions.can_reverse ? "Cần quyền đảo khoản thu" : d.actions.cannot_reverse_reason ?? offlineReason} onClick={() => setReverse(true)}>Đảo khoản thu</Button>
                </Card>
              ) : null}
            </div>

            <Drawer open={panel} onClose={() => setPanel(false)} title={`Đối chiếu ${d.code}`} width={560}>
              <ReconcilePanel d={d} onChanged={state.reload} />
            </Drawer>
            <TransferModal receipt={d} entry={transfer} open={Boolean(transfer)} onClose={() => setTransfer(null)} onDone={state.reload} />
            <RiskConfirm
              open={reverse}
              onClose={() => { setReverse(false); rev.setError(null); }}
              title={`Đảo ${d.code}`}
              tone="danger"
              requireReason
              confirmLabel="Đảo khoản thu"
              loading={rev.pending}
              items={[
                { label: "Khoản thu", value: `${d.code} · ${d.legal_entity.short_name}` },
                { label: "Số tiền", value: money(d.amount, d.currency) },
                { label: "Đơn bị ảnh hưởng", value: [...new Set(d.ledger.filter((e) => e.entry_type === "allocate" && e.status === "posted" && !e.reversed).map((e) => e.order.code))].join(", ") || "Không có" },
                { label: "Phân bổ sẽ đảo", value: money(d.balance?.allocated ?? "0", d.currency) }
              ]}
              note={<div className="space-y-2"><p className="text-sm text-muted">Cần xác thực lại. Không thể khôi phục khoản đã đảo.</p><ActionErrorBox error={rev.error} onReload={state.reload} /></div>}
              onConfirm={(reason) => step.guard(true, async () => {
                const r = await rev.run(reason);
                if (r.ok) {
                  setReverse(false);
                  toast.push({ tone: "success", title: `Đã đảo ${d.code}` });
                  state.reload();
                }
                return r;
              })}
            />
            {step.dialog}
          </div>
        )}
      </ApiState>
    </>
  );
}
