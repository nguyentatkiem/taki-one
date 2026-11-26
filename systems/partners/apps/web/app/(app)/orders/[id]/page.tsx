"use client";
/**
 * Chi tiết đơn từ đối tác: dòng hàng (snapshot App 05), ghi nhận (attribution), thu và hoàn theo phân bổ, số dư hoa hồng theo sổ,
 * lý do giữ / chặn (maturity), bút toán của dòng (cần quyền xem sổ), yêu cầu xem xét, hồ sơ trùng, rủi ro và khiếu nại liên quan.
 * Cách tính chi tiết (M18) thuộc G4 ở /orders/[id]/calculation.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Calculator, GitBranch } from "lucide-react";
import { Button, StatusBadge } from "@taki/design-system";
import { ATTRIBUTION_STATE } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { BucketRows, Money, NoteBox, SimpleTable, StateChip, StatTile, TimeText } from "@/components/common";
import { G3Card, LabelRows, shortMoney, type Commission, type PartnerLite } from "@/components/g3-ui";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useRouter } from "next/navigation";

interface LineDetail {
  line_id: string;
  line_no: number;
  product_name: string;
  eligible: string;
  collected: string;
  refunded: string;
  rate_bps: number | null;
  policy: { label: string } | null;
  attribution: { state: string; state_label: string; rule_label: string | null; revision: number | null; decided_at: string | null };
  partner: PartnerLite | null;
  allocation_state: string;
  maturity_note: string | null;
  hold_until: string | null;
  commission: Commission | null;
  status: { blocking: { code: string; label: string } | null; maturity: { matured: boolean; reason: string } } | null;
}

interface OrderDetail {
  order_id: string;
  customer_code: string;
  confirmed_at: string | null;
  order_status: string;
  program_code: string | null;
  period_code: string | null;
  partner: PartnerLite | null;
  eligible: string;
  collected: string;
  refunded: string;
  commission: Commission | null;
  category: string;
  category_label: string;
  lines: LineDetail[];
  receipts: { payment_ref: string; order_line_id: string; amount: string; reconciled_at: string | null; source_version: number }[];
  refunds: { refund_ref: string; order_line_id: string; amount: string; confirmed_at: string | null; source_version: number }[];
  entries: { code: string; partner: PartnerLite | null; order_line_id: string; type: string; type_label: string; amount: string; from_bucket: string | null; to_bucket: string | null; source_ref: string | null; period_code: string; period_of_origin: string | null; occurred_at: string | null }[];
  reviews: { code: string; state: string }[];
  lead_cases: { code: string; state: string }[];
  risk_cases: { code: string; state: string }[];
  disputes: { code: string; state: string }[];
}

export default function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const state = useApi<OrderDetail>(`/orders/${encodeURIComponent(id)}`);
  useRealtime(["commission.updated", "attribution.updated"], () => state.reload());
  return (
    <ApiState state={state}>
      {(d) => (
        <div>
          <PageHeader
            title={`Đơn ${d.order_id}`}
            subtitle={`Đơn · ${d.program_code ?? "Chưa ghim chương trình"} · ${d.period_code ? `kỳ ${d.period_code}` : "chưa có kỳ"}`}
            breadcrumb={[{ href: "/orders", label: "Đơn hàng từ đối tác" }, { href: `/orders/${d.order_id}`, label: d.order_id }]}
            badges={<StatusBadge tone={d.category === "earn" ? "success" : d.category === "review" ? "warning" : "neutral"}>{d.category_label}</StatusBadge>}
            actions={
              <>
                <Button variant="primary" size="lg" icon={<GitBranch className="h-4 w-4" />} onClick={() => router.push(`/attribution/${d.order_id}`)}>Dòng thời gian ghi nhận</Button>
                <Button size="lg" icon={<Calculator className="h-4 w-4" />} onClick={() => router.push(`/orders/${d.order_id}/calculation`)}>Cách tính</Button>
              </>
            }
          />
          <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile label="Giá trị đủ điều kiện" value={shortMoney(d.eligible)} hint={`Khách ${d.customer_code}`} />
            <StatTile label="Đã thu (phân bổ)" value={shortMoney(d.collected)} hint={`${d.receipts.length} chứng từ thu`} />
            <StatTile label="Hoàn đã xác nhận" value={shortMoney(d.refunded)} hint={`${d.refunds.length} chứng từ hoàn`} />
            <StatTile label="Hoa hồng ròng" value={d.commission ? <Money minor={d.commission.earned_net} /> : "Không có quyền xem"} hint={d.partner ? `${d.partner.code} · ${d.partner.name}` : "Chưa có người hưởng"} />
          </div>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <div className="space-y-5 lg:col-span-2">
              {d.lines.map((l) => (
                <G3Card key={l.line_id} title={`${l.line_id} · ${l.product_name}`}>
                  <LabelRows rows={[
                    { label: "Ghi nhận", value: <span className="flex flex-wrap items-center gap-2"><StateChip map={ATTRIBUTION_STATE} value={l.attribution.state} />{l.attribution.rule_label ? <span className="font-normal text-muted">{l.attribution.rule_label}{l.attribution.revision ? ` · revision ${l.attribution.revision}` : ""}</span> : null}</span> },
                    { label: "Người hưởng", value: l.partner ? `${l.partner.code} · ${l.partner.name}` : "Chưa có" },
                    { label: "Policy ghim", value: l.policy ? `${l.policy.label}${l.rate_bps !== null ? ` · ${(l.rate_bps / 100).toLocaleString("vi-VN")}%` : ""}` : "Chưa ghim" },
                    { label: "Giá trị / thu / hoàn", value: <span className="tabular-nums">{shortMoney(l.eligible)} / {shortMoney(l.collected)} / {shortMoney(l.refunded)}</span> },
                    { label: "Phân bổ tiền thu", value: l.allocation_state === "pending_data" ? "Chờ dữ liệu phân bổ (không chia đều)" : "Đã phân bổ theo dòng" },
                    { label: "Điều kiện chín", value: l.status ? <span className="font-normal">{l.status.blocking ? l.status.blocking.label : l.status.maturity.reason}</span> : "Chưa xác định" },
                    ...(l.maturity_note ? [{ label: "Ghi chú giữ", value: <span className="font-normal">{l.maturity_note}</span> }] : [])
                  ]} />
                  {l.commission ? <div className="mt-4"><BucketRows balances={l.commission} show={["holding", "available", "reserved", "paid", "recoverable"]} /></div> : null}
                </G3Card>
              ))}
              {d.entries.length || d.commission ? (
                <G3Card title="Bút toán của đơn">
                  {d.entries.length ? (
                    <SimpleTable caption="Bút toán" head={["Mã", "Loại", "Số tiền", "Bucket", "Nguồn"]} rows={d.entries.map((e) => [
                      e.code,
                      <span key="t">{e.type_label}{e.partner ? <span className="block text-xs text-muted">{e.partner.code}</span> : null}</span>,
                      <Money key="m" minor={e.amount} />,
                      <span key="b" className="text-sm">{e.from_bucket ?? "Mới"} → {e.to_bucket ?? "Giảm"}</span>,
                      <span key="s" className="text-sm">{e.source_ref ?? "Hệ thống"}<span className="block text-xs text-muted"><TimeText iso={e.occurred_at} /> · kỳ {e.period_code}{e.period_of_origin ? ` (gốc ${e.period_of_origin})` : ""}</span></span>
                    ])} />
                  ) : <p className="text-sm text-muted">Chưa có bút toán: đơn chưa phát sinh hoa hồng.</p>}
                </G3Card>
              ) : <NoteBox tone="info">Bút toán chỉ hiện cho người có quyền xem sổ hoa hồng.</NoteBox>}
            </div>
            <div className="space-y-5">
              <G3Card title="Thu và hoàn">
                {d.receipts.length || d.refunds.length ? (
                  <ul className="divide-y divide-border text-sm">
                    {d.receipts.map((r) => <li key={`${r.payment_ref}-${r.order_line_id}`} className="flex justify-between gap-2 py-2.5"><span>{r.payment_ref}<span className="block text-xs text-muted"><TimeText iso={r.reconciled_at} /> · v{r.source_version}</span></span><Money minor={r.amount} className="font-semibold text-navy" /></li>)}
                    {d.refunds.map((r) => <li key={`${r.refund_ref}-${r.order_line_id}`} className="flex justify-between gap-2 py-2.5"><span>{r.refund_ref}<span className="block text-xs text-muted"><TimeText iso={r.confirmed_at} /> · v{r.source_version}</span></span><span className="font-semibold text-danger">−<Money minor={r.amount} /></span></li>)}
                  </ul>
                ) : <p className="text-sm text-muted">Chưa có tiền thu đã đối soát cho đơn này.</p>}
              </G3Card>
              {d.commission ? <G3Card title="Số dư hoa hồng"><BucketRows balances={d.commission} /></G3Card> : null}
              <G3Card title="Liên quan">
                <ul className="space-y-2 text-sm">
                  {d.reviews.map((r) => <li key={r.code}>Yêu cầu xem xét <Link href={`/attribution/${d.order_id}`} className="font-semibold text-primary hover:underline">{r.code}</Link> · {r.state === "open" ? "đang chờ" : "đã xử lý"}</li>)}
                  {d.lead_cases.map((r) => <li key={r.code}>Hồ sơ trùng <Link href={`/lead-cases/${r.code}`} className="font-semibold text-primary hover:underline">{r.code}</Link> · {r.state === "open" ? "đang mở" : "đã quyết định"}</li>)}
                  {d.risk_cases.map((r) => <li key={r.code}>Rủi ro <Link href={`/risk/${r.code}`} className="font-semibold text-primary hover:underline">{r.code}</Link> · {r.state}</li>)}
                  {d.disputes.map((r) => <li key={r.code}>Khiếu nại <Link href={`/disputes/${r.code}`} className="font-semibold text-primary hover:underline">{r.code}</Link> · {r.state}</li>)}
                  {!d.reviews.length && !d.lead_cases.length && !d.risk_cases.length && !d.disputes.length ? <li className="text-muted">Không có hồ sơ liên quan.</li> : null}
                </ul>
              </G3Card>
            </div>
          </div>
          <div className="mt-4"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
        </div>
      )}
    </ApiState>
  );
}
