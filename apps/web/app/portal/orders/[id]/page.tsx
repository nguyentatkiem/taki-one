"use client";
/**
 * Đơn của tôi (cổng khách): nghĩa vụ, đã trả (đã đối chiếu nguồn), còn lại theo đợt, yêu cầu thu, hợp đồng được chia sẻ,
 * chứng từ, thông báo "đã chuyển" của bạn và yêu cầu hỗ trợ. Đổi ID sang hồ sơ khác → "Không tìm thấy" giống hệt mọi ID lạ.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { StatusBadge, cn, type Tone } from "@taki/design-system";
import { dmy, money } from "@/lib/format";
import { ActionChip, DocChip, PortalApiState, SupportDialog, useOpenPortalDoc, usePortalApi, type PortalDoc, type PortalOrderSummary } from "@/components/g5-portal";

interface Group { group_no: number; label: string; amount: string; paid: string; remaining: string; due_date: string | null; overdue_days: number | null; status_label: string; tone: string; parts: { label: string; amount: string; paid: string; remaining: string; due_date: string | null; days_overdue: number | null }[] }
interface PortalOrderDetail extends PortalOrderSummary {
  confirmed_at: string | null;
  installments: Group[];
  payment_requests: { id: string; code: string; amount: string; currency: string; reference: string; expires_at: string; status: string; status_label: string; group_label: string | null; group_remaining: string }[];
  contracts: { id: string; code: string; kind: string; version: number | null; label: string; shared: boolean; sign_deadline: string | null; document_id: string | null }[];
  documents: PortalDoc[];
  payments: { date: string; amount: string; label: string }[];
  notices: { id: string; amount_claimed: string; note: string | null; created_at: string; status: string; status_label: string }[];
  support_requests: { id: string; subject: string; body: string; status: string; status_label: string; created_at: string }[];
}

function Section({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-xl border border-border bg-surface p-5 shadow-card md:p-6", className)}>
      <h2 className="text-lg font-bold text-navy">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default function PortalOrderPage() {
  const params = useParams<{ id: string }>();
  const s = usePortalApi<PortalOrderDetail>(params?.id ? `/orders/${encodeURIComponent(params.id)}` : null);
  const doc = useOpenPortalDoc();
  const [support, setSupport] = React.useState(false);
  return (
    <>
      <Link href="/portal" className="inline-flex min-h-[44px] items-center gap-1.5 text-primary hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden />Hồ sơ của tôi</Link>
      <PortalApiState state={s}>
        {(o) => (
          <div className="mt-2 space-y-5">
            <div>
              <h1 className="text-[28px] font-extrabold leading-tight text-navy md:text-[34px]">Đơn {o.code}</h1>
              <p className="mt-1 text-muted">{o.customer_name} · bên bán {o.seller}{o.confirmed_at ? ` · xác nhận ${dmy(o.confirmed_at)}` : ""}</p>
              <ul className="mt-2 flex flex-wrap gap-2" aria-label="Quan hệ của bạn với đơn">{o.relations.map((r) => <li key={r.key}><StatusBadge tone="info" icon={false}>{r.label}</StatusBadge></li>)}</ul>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {[{ l: "Tổng phải trả (theo đơn và điều chỉnh)", v: o.obligation }, { l: "Đã trả (đã đối chiếu nguồn)", v: o.paid }, { l: "Còn lại", v: o.remaining }].map((x) => (
                <div key={x.l} className="rounded-xl border border-border bg-surface p-4 shadow-card">
                  <p className="text-sm text-muted">{x.l}</p>
                  <p className="mt-2 text-[22px] font-extrabold tabular-nums text-navy">{money(x.v, o.currency)}</p>
                </div>
              ))}
            </div>
            <p className="text-sm text-muted">Trạng thái thanh toán: <strong className="text-navy">{o.payment_label}</strong>. Số đã trả chỉ gồm khoản đã đối chiếu với ngân hàng/cổng thu; thông báo &quot;đã chuyển&quot; chưa được tính.</p>

            <Section title="Lịch thanh toán">
              <ul className="divide-y divide-border">
                {o.installments.map((g) => {
                  const pr = o.payment_requests.find((p) => p.group_label?.split(", ").includes(g.label) && p.status === "active");
                  return (
                    <li key={g.group_no} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="font-semibold text-navy">{g.label} · {money(g.amount, o.currency)}</p>
                        <p className="text-sm text-muted">Đã trả {money(g.paid, o.currency)} · còn {money(g.remaining, o.currency)}{g.due_date ? ` · hạn ${dmy(g.due_date)}` : ""}</p>
                        {g.parts.length > 1 ? <p className="text-xs text-muted">{g.parts.map((p) => `${p.label}: ${money(p.amount, o.currency)}${p.due_date ? ` (hạn ${dmy(p.due_date)})` : ""}`).join(" · ")}</p> : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={(g.tone as Tone) ?? "info"}>{g.status_label}</StatusBadge>
                        {pr ? <ActionChip href={`/portal/pay/${pr.id}`}>Xem yêu cầu thu</ActionChip> : null}
                      </div>
                    </li>
                  );
                })}
                {o.installments.length === 0 ? <li className="py-3 text-muted">Chưa có lịch thanh toán.</li> : null}
              </ul>
            </Section>

            {o.scopes.includes("pay") ? (
              <Section title="Yêu cầu thanh toán">
                {o.payment_requests.length ? (
                  <ul className="divide-y divide-border">
                    {o.payment_requests.map((p) => (
                      <li key={p.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <p className="font-semibold text-navy">{p.code} · {p.group_label ?? "Đợt thanh toán"} · {money(p.amount, p.currency)}</p>
                          <p className="text-sm text-muted">Nội dung chuyển khoản: <span className="font-mono">{p.reference}</span> · hạn yêu cầu {dmy(p.expires_at)}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge tone={p.status === "fulfilled" ? "success" : p.status === "active" ? "info" : "neutral"}>{p.status_label}</StatusBadge>
                          <ActionChip href={`/portal/pay/${p.id}`}>Xem</ActionChip>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-muted">Chưa có yêu cầu thanh toán.</p>}
              </Section>
            ) : null}

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Section title="Hợp đồng">
                {o.contracts.length ? (
                  <ul className="space-y-3">
                    {o.contracts.map((c) => (
                      <li key={c.id} className="flex flex-col gap-2">
                        <p className="font-semibold text-navy">{c.code}{c.version ? ` v${c.version}` : ""} · {c.label}</p>
                        {c.sign_deadline ? <p className="text-sm text-muted">Hạn ký {dmy(c.sign_deadline)}. Ký trên hệ thống ký điện tử theo hướng dẫn đầu mối gửi.</p> : null}
                        {c.document_id ? <div><DocChip doc={{ id: c.document_id, label: "Xem tài liệu", sensitive: true, is_simulated: true }} onOpen={doc.open} busy={doc.busy === c.document_id} /></div> : null}
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-muted">Giao dịch không có hợp đồng riêng.</p>}
              </Section>
              <Section title="Chứng từ">
                {o.documents.length ? (
                  <ul className="flex flex-col gap-2">{o.documents.map((d) => <li key={d.id}><DocChip doc={d} onOpen={doc.open} busy={doc.busy === d.id} /></li>)}</ul>
                ) : <p className="text-muted">{o.scopes.includes("view_documents") ? "Chưa có chứng từ được chia sẻ." : "Bạn không có quyền xem tài liệu của đơn này."}</p>}
                <p className="mt-3 text-xs text-muted">Hoá đơn ghi MÔ PHỎNG là bản minh hoạ từ môi trường thử, không phải hoá đơn điện tử chính thức. Link tải có hạn 5 phút.</p>
              </Section>
            </div>

            {o.notices.length ? (
              <Section title="Thông báo đã chuyển của bạn">
                <ul className="divide-y divide-border">
                  {o.notices.map((n) => (
                    <li key={n.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <span className="text-navy">{money(n.amount_claimed, o.currency)} · {dmy(n.created_at)}{n.note ? ` · ${n.note}` : ""}</span>
                      <StatusBadge tone={n.status === "confirmed" ? "success" : "pending"}>{n.status_label}</StatusBadge>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            {o.payments.length ? (
              <Section title="Khoản thanh toán đã đối chiếu">
                <ul className="divide-y divide-border">{o.payments.map((p, i) => <li key={i} className="flex justify-between gap-3 py-2.5"><span className="text-muted">{dmy(p.date)} · {p.label}</span><span className="font-semibold tabular-nums text-navy">{money(p.amount, o.currency)}</span></li>)}</ul>
              </Section>
            ) : null}

            {o.support ? (
              <Section title="Hỗ trợ">
                <p className="text-navy">Đầu mối phụ trách: <strong>{o.support.name ?? "Đang phân công"}</strong>{o.support.title ? ` · ${o.support.title}` : ""}</p>
                <p className="text-sm text-muted">{o.support.channel}</p>
                <div className="mt-3"><ActionChip onClick={() => setSupport(true)}>Tạo yêu cầu</ActionChip></div>
                {o.support_requests.length ? (
                  <ul className="mt-4 divide-y divide-border">
                    {o.support_requests.map((r) => <li key={r.id} className="py-2.5"><p className="font-semibold text-navy">{r.subject}</p><p className="whitespace-pre-line text-sm text-muted">{r.body}</p><p className="text-xs text-muted">{dmy(r.created_at)} · {r.status_label}</p></li>)}
                  </ul>
                ) : null}
                <SupportDialog open={support} onClose={() => setSupport(false)} orders={[{ id: o.id, code: o.code }]} defaultOrderId={o.id} onSent={s.reload} />
              </Section>
            ) : null}
          </div>
        )}
      </PortalApiState>
      {doc.dialog}
    </>
  );
}
