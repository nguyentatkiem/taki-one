"use client";
/**
 * Chi tiết đơn của chính đối tác (cổng): thu, hoàn, hoa hồng theo bucket, lý do giữ, policy đã ghim, bút toán của mình.
 * Đơn không ghi nhận cho đối tác của phiên → 404 nhất quán (không lộ tồn tại hay số dư).
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ErrorState, LoadingBlock } from "@taki/design-system";
import { vnd } from "@taki/domain";
import { BucketRows, NoteBox, TimeText } from "@/components/common";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { collectionText, commissionText, type PortalOrder } from "@/components/g3-portal";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface PortalOrderDetail extends PortalOrder {
  attribution: { state: string; state_label: string; rule_label: string | null; policy_label: string | null; rate_bps: number | null; decided_at: string | null };
  maturity: { service_eligible: boolean; hold_until: string | null; note: string | null };
  receipts: { payment_ref: string; amount: string; reconciled_at: string | null }[];
  refunds: { refund_ref: string; amount: string; confirmed_at: string | null }[];
  entries: { code: string; type: string; type_label: string; amount: string; from_bucket: string | null; to_bucket: string | null; source_ref: string | null; occurred_at: string | null }[];
  note: string;
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 text-base">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-semibold text-navy">{value}</dd>
    </div>
  );
}

export default function PortalOrderPage() {
  const { order } = useParams<{ order: string }>();
  const router = useRouter();
  const state = useApi<PortalOrderDetail>(`/portal/orders/${encodeURIComponent(order)}`);
  useRealtime(["commission.updated", "attribution.updated"], () => state.reload());
  const d = state.data;
  return (
    <div>
      <PortalHeader code="M36" title={`Đơn ${d?.order_id ?? order}`} />
      {state.error ? (
        state.error.status === 404 ? (
          <PortalCard><p className="text-base text-navy">Không tìm thấy đơn trong phạm vi của bạn.</p><Link href="/p/referrals" className="mt-4 inline-flex min-h-11 items-center text-base font-semibold text-primary">Về danh sách đơn</Link></PortalCard>
        ) : <ErrorState message={state.error.message} code={state.error.code} requestId={state.error.requestId} onRetry={state.reload} />
      ) : !d ? (
        <PortalCard><LoadingBlock rows={5} /></PortalCard>
      ) : (
        <>
          <PortalCard>
            <h2 className="text-[22px] font-bold text-navy">{d.order_id} · {d.customer_code}</h2>
            <p className="mt-1 text-base text-muted">{collectionText(d)}</p>
            <p className="mt-0.5 text-[15px] text-primary">{commissionText(d)}</p>
            <dl className="mt-4 divide-y divide-border">
              <Row label="Xác nhận đơn" value={<TimeText iso={d.confirmed_at} />} />
              <Row label="Ghi nhận" value={`${d.attribution.state_label}${d.attribution.rule_label ? ` · ${d.attribution.rule_label}` : ""}`} />
              <Row label="Chính sách" value={d.attribution.policy_label ? `${d.attribution.policy_label}${d.attribution.rate_bps !== null ? ` · ${(d.attribution.rate_bps / 100).toLocaleString("vi-VN")}%` : ""}` : "Chưa ghim"} />
              <Row label="Đã thu" value={vnd(d.collected)} />
              <Row label="Đã hoàn" value={vnd(d.refunded)} />
              <Row label="Hoa hồng ròng" value={vnd(d.commission.earned_net)} />
            </dl>
          </PortalCard>
          <PortalCard className="mt-5">
            <h3 className="text-lg font-bold text-navy">Hoa hồng theo trạng thái</h3>
            <div className="mt-2"><BucketRows balances={d.commission} /></div>
            {d.commission.holding !== "0" ? <p className="mt-2 text-[15px] text-muted">Lý do giữ: {d.maturity.note ?? (d.maturity.service_eligible ? "Chưa hết thời gian giữ" : "Dịch vụ chưa đạt điều kiện")}{d.maturity.hold_until ? ` · tới ` : ""}{d.maturity.hold_until ? <TimeText iso={d.maturity.hold_until} /> : null}</p> : null}
          </PortalCard>
          {d.receipts.length || d.refunds.length || d.entries.length ? (
            <PortalCard className="mt-5">
              <h3 className="text-lg font-bold text-navy">Nguồn tiền và bút toán</h3>
              <ul className="mt-2 divide-y divide-border text-[15px]">
                {d.receipts.map((r) => <li key={r.payment_ref} className="flex justify-between gap-3 py-2.5"><span>Thu {r.payment_ref}<span className="block text-sm text-muted"><TimeText iso={r.reconciled_at} /></span></span><span className="font-semibold text-navy">{vnd(r.amount)}</span></li>)}
                {d.refunds.map((r) => <li key={r.refund_ref} className="flex justify-between gap-3 py-2.5"><span>Hoàn {r.refund_ref}<span className="block text-sm text-muted"><TimeText iso={r.confirmed_at} /></span></span><span className="font-semibold text-danger">−{vnd(r.amount)}</span></li>)}
                {d.entries.map((e) => <li key={e.code} className="flex justify-between gap-3 py-2.5"><span>{e.type_label} {e.code}<span className="block text-sm text-muted">{e.from_bucket ?? "Mới"} → {e.to_bucket ?? "Giảm"}</span></span><span className="font-semibold text-navy">{vnd(e.amount)}</span></li>)}
              </ul>
            </PortalCard>
          ) : null}
          <div className="mt-6"><NoteBox tone="info"><span className="text-base">{d.note}</span></NoteBox></div>
          <PortalPrimary onClick={() => router.push(`/p/support?order=${encodeURIComponent(d.order_id)}`)}>Mở yêu cầu hỗ trợ cho đơn này</PortalPrimary>
        </>
      )}
    </div>
  );
}
