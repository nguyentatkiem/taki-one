"use client";
/**
 * M28 Cổng hồ sơ khách hàng: đơn của tôi, hợp đồng được chia sẻ, yêu cầu thu, hỗ trợ. Chỉ dữ liệu theo grant của khách;
 * không hiển thị dữ liệu nội bộ hay số lượng hồ sơ của khách khác. Số liệu lấy từ API cổng khách.
 */
import * as React from "react";
import { money, moneyShort, dmy } from "@/lib/format";
import { ActionChip, DocChip, PortalApiState, SupportDialog, useOpenPortalDoc, usePortal, usePortalApi, type PortalOrderSummary } from "@/components/g5-portal";

function Tile({ title, big, children, sub }: { title: string; big: React.ReactNode; children?: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <section className="flex min-h-[200px] flex-col rounded-xl border border-border bg-surface p-5 shadow-card md:min-h-[244px] md:px-6 md:py-6">
      <h2 className="text-base font-bold text-navy md:text-[17px]">{title}</h2>
      <p className="mt-5 text-[24px] font-extrabold leading-tight text-navy md:mt-8 md:text-[26px]">{big}</p>
      {sub ? <p className="mt-2 text-sm text-muted">{sub}</p> : null}
      <div className="mt-auto flex flex-wrap gap-2 pt-5">{children}</div>
    </section>
  );
}

function OrderTiles({ o, openDoc, busy, onSupport }: { o: PortalOrderSummary; openDoc: (id: string) => void; busy: string | null; onSupport: () => void }) {
  const canPay = o.scopes.includes("pay");
  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-x-11 md:gap-y-8">
      <Tile title={o.code} big={money(o.obligation, o.currency)} sub={`${o.payment_label} · còn lại ${money(o.remaining, o.currency)}`}>
        <ActionChip href={`/portal/orders/${o.id}`}>Đã trả {moneyShort(o.paid, o.currency)}</ActionChip>
      </Tile>
      {o.contract ? (
        <Tile title={`${o.contract.code}${o.contract.version ? ` v${o.contract.version}` : ""}`} big={o.contract.label} sub={o.contract.sign_deadline ? `Hạn ký ${dmy(o.contract.sign_deadline)}` : o.contract.shared ? null : "Tài liệu sẽ được chia sẻ khi sẵn sàng để ký"}>
          {o.contract.document_id ? <DocChip doc={{ id: o.contract.document_id, label: "Xem tài liệu", sensitive: true, is_simulated: true }} onOpen={openDoc} busy={busy === o.contract.document_id} /> : <ActionChip disabledReason="Hợp đồng chưa được chia sẻ hoặc bạn không có quyền xem tài liệu">Xem tài liệu</ActionChip>}
        </Tile>
      ) : (
        <Tile title="Hợp đồng" big="Không có hợp đồng riêng" sub="Giao dịch áp dụng điều khoản chung theo chính sách" />
      )}
      {o.next_group ? (
        <Tile title={o.next_group.label} big={`Còn ${money(o.next_group.remaining, o.currency)}`} sub={o.next_group.status_label}>
          {canPay && o.next_group.payment_request_id ? <ActionChip href={`/portal/pay/${o.next_group.payment_request_id}`}>Xem yêu cầu thu</ActionChip> : <ActionChip disabledReason={canPay ? "Chưa có yêu cầu thu cho đợt này" : "Bạn không có quyền thanh toán cho đơn này"}>Xem yêu cầu thu</ActionChip>}
        </Tile>
      ) : (
        <Tile title="Thanh toán" big="Đã thanh toán đủ" sub="Không còn đợt nào cần thanh toán" />
      )}
      <Tile title="Hỗ trợ" big="Đầu mối phụ trách" sub={o.support?.name ? `${o.support.name}${o.support.title ? ` · ${o.support.title}` : ""}` : "Gửi yêu cầu trong cổng"}>
        {o.support ? <ActionChip onClick={onSupport}>Tạo yêu cầu</ActionChip> : <ActionChip disabledReason="Bạn không có quyền gửi yêu cầu hỗ trợ cho đơn này">Tạo yêu cầu</ActionChip>}
      </Tile>
    </div>
  );
}

export default function PortalHome() {
  const { me } = usePortal();
  const s = usePortalApi<{ items: PortalOrderSummary[] }>("/orders");
  const doc = useOpenPortalDoc();
  const [support, setSupport] = React.useState<string | null>(null);
  return (
    <>
      <p className="text-xs font-bold uppercase tracking-wide text-primary md:hidden">M28 · {me?.tenant.is_demo ? "Dữ liệu mô phỏng" : "Cổng khách"}</p>
      <h1 className="mt-1 text-[28px] font-extrabold leading-tight text-navy md:mt-8 md:text-[36px]">{me ? `Chào ${me.customer.name}` : "Hồ sơ của tôi"}</h1>
      <p className="mt-2 text-muted md:mt-3 md:text-[17px]">Đơn hàng, hợp đồng và chứng từ trong một hồ sơ.</p>
      <div className="mt-6 md:mt-12">
        <PortalApiState state={s}>
          {(d) => d.items.length === 0 ? (
            <div className="rounded-xl border border-border bg-surface p-6 text-navy shadow-card">
              <p className="text-lg font-bold">Chưa có hồ sơ nào được chia sẻ với bạn</p>
              <p className="mt-1 text-muted">Khi đầu mối TAKI chia sẻ đơn hàng, hồ sơ sẽ hiện ở đây.</p>
            </div>
          ) : (
            <div className="space-y-10">
              {d.items.map((o) => (
                <div key={o.id}>
                  {d.items.length > 1 ? <h2 className="mb-3 text-lg font-bold text-navy">{o.code} · {o.relations.map((r) => r.label).join(", ")}</h2> : <p className="sr-only">Quan hệ của bạn với đơn: {o.relations.map((r) => r.label).join(", ")}</p>}
                  <OrderTiles o={o} openDoc={doc.open} busy={doc.busy} onSupport={() => setSupport(o.id)} />
                </div>
              ))}
              <SupportDialog open={Boolean(support)} onClose={() => setSupport(null)} orders={d.items.filter((o) => o.support).map((o) => ({ id: o.id, code: o.code }))} defaultOrderId={support ?? undefined} onSent={s.reload} />
            </div>
          )}
        </PortalApiState>
      </div>
      {doc.dialog}
    </>
  );
}
