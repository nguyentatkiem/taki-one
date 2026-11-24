"use client";
/**
 * M36 · Khách và đơn giới thiệu (cổng đối tác, 390px): đơn được ghi nhận cho chính đối tác của phiên (mã khách che KH-***01,
 * trạng thái thu, trạng thái hoa hồng), lead đã gửi (chỉ kết quả công bố). Đối tác lấy từ phiên, không từ URL.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, UserPlus } from "lucide-react";
import { ErrorState, LoadingBlock } from "@taki/design-system";
import { NoteBox } from "@/components/common";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { collectionText, commissionText, type PortalLead, type PortalOrder } from "@/components/g3-portal";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy } from "@/lib/format";

export default function PortalReferralsPage() {
  const router = useRouter();
  const state = useApi<{ leads: PortalLead[]; orders: PortalOrder[]; note: string }>("/portal/referrals");
  useRealtime(["lead.updated", "attribution.updated", "commission.updated"], () => state.reload());
  const d = state.data;
  const focus = d ? d.orders.find((o) => o.commission_status === "holding") ?? d.orders[0] ?? null : null;
  return (
    <div>
      <PortalHeader code="M36" title="Khách và đơn giới thiệu" />
      {state.error ? (
        <ErrorState message={state.error.status === 404 ? "Không tìm thấy dữ liệu trong phạm vi của bạn" : state.error.message} code={state.error.code} requestId={state.error.requestId} onRetry={state.reload} />
      ) : !d ? (
        <PortalCard><LoadingBlock rows={4} /></PortalCard>
      ) : (
        <>
          <PortalCard>
            <h2 className="text-[22px] font-bold text-navy">Đơn được ghi nhận</h2>
            {d.orders.length ? (
              <ul className="mt-5 space-y-1">
                {d.orders.map((o) => (
                  <li key={o.order_id}>
                    <Link href={`/p/referrals/${o.order_id}`} className="flex min-h-[64px] items-center justify-between gap-3 rounded-lg py-2.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                      <span className="min-w-0">
                        <span className="block text-[18px] font-bold text-navy">{o.order_id} · {o.customer_code}</span>
                        <span className="mt-1 block text-base text-muted">{collectionText(o)}</span>
                        <span className="mt-0.5 block text-[15px] text-primary">{commissionText(o)}</span>
                      </span>
                      <ChevronRight className="h-5 w-5 shrink-0 text-muted" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-base text-muted">Chưa có đơn nào được ghi nhận cho bạn. Đơn chỉ hiện khi đã có quyết định ghi nhận theo nguồn giới thiệu.</p>
            )}
          </PortalCard>
          <div className="mt-6"><NoteBox tone="info"><span className="text-base">{d.note}</span></NoteBox></div>
          <PortalPrimary disabledReason={focus ? null : "Chưa có đơn để xem"} onClick={() => focus && router.push(`/p/referrals/${focus.order_id}`)}>{focus ? `Xem đơn ${focus.order_id.replace("-", " ")}` : "Xem đơn"}</PortalPrimary>

          <PortalCard className="mt-8">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[20px] font-bold text-navy">Khách đã giới thiệu</h2>
              <Link href="/p/referrals/new" className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-base font-semibold text-primary"><UserPlus className="h-5 w-5" aria-hidden />Giới thiệu</Link>
            </div>
            {d.leads.length ? (
              <ul className="mt-4 divide-y divide-border">
                {d.leads.map((l) => (
                  <li key={l.code} className="py-3">
                    <p className="text-base font-bold text-navy">{l.code} · {l.customer_code}</p>
                    <p className="mt-0.5 text-[15px] text-muted">{l.need ?? "Chưa ghi nhu cầu"}{l.occurred_at ? ` · ${dmy(l.occurred_at)}` : ""}</p>
                    <p className="mt-0.5 text-[15px] text-primary">{l.public_result_label}{l.protected_until ? ` · bảo vệ tới ${dmy(l.protected_until)}` : ""}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-3 text-base text-muted">Bạn chưa gửi lead nào.</p>}
          </PortalCard>
        </>
      )}
    </div>
  );
}
