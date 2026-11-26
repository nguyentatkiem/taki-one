"use client";
/**
 * M37 · Hoa hồng của tôi (cổng đối tác, 390px): hoa hồng ròng = Đang giữ + Khả dụng + Reserved + Đã chi (− Phải thu hồi nếu có);
 * các bucket loại trừ nhau, không cộng gross với số đã phân bổ. "Xem nguồn tính" mở từng đơn: thu, hoàn, tỷ lệ đã ghim, target, bút toán.
 * Đối tác lấy từ phiên; khách hiển thị mã đã che.
 */
import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp } from "lucide-react";
import { ErrorState, LoadingBlock } from "@taki/design-system";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { Money, NoteBox, TimeText } from "@/components/common";
import { EntryType, joinMoney, rateLabel, type Calc } from "@/components/g4-ui";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";

interface LineSummary { order_id: string; line_id: string; customer_code: string; product_name: string; confirmed_at: string | null; collected_minor: string; refunded_minor: string; rate_bps: number | null; policy: string | null; target_minor: string | null; recorded_minor: string; balances: Record<string, string>; state: { key: string; label: string }; blocking: string | null; maturity_reason: string }
interface Data { partner: { code: string; name: string }; net_minor: string; holding_minor: string; available_minor: string; reserved_minor: string; paid_minor: string; recoverable_minor: string; gross_earned_minor: string; reversed_minor: string; recovered_minor: string; identity_ok: boolean; lines: LineSummary[]; pending_lines: LineSummary[]; recoverables: { code: string; refund_ref: string | null; amount_minor: string; order_id: string | null; state: string }[]; as_of: string }

function Row({ label, children, strong }: { label: React.ReactNode; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 border-b border-border py-3 text-[16px] last:border-b-0">
      <span className="text-muted">{label}</span>
      <span className={strong === false ? "text-navy" : "font-bold text-navy"}>{children}</span>
    </div>
  );
}

function LineCalc({ id }: { id: string }) {
  const s = useApi<Calc>(`/portal/commission/lines/${encodeURIComponent(id)}`);
  if (s.error) return <ErrorState message={s.error.message} code={s.error.code} requestId={s.error.requestId} onRetry={s.reload} />;
  if (!s.data) return <LoadingBlock rows={3} />;
  const c = s.data;
  return (
    <div className="mt-3 space-y-2 rounded-xl bg-subtle p-3 text-[15px]">
      <Row label="E · Giá trị đủ điều kiện" strong={false}><Money minor={c.eligible_minor} /></Row>
      <Row label="C · Tiền thu đủ điều kiện" strong={false}><Money minor={c.collected_minor} /></Row>
      <Row label="R · Hoàn đủ điều kiện" strong={false}><Money minor={c.refunded_minor} /></Row>
      <Row label="B = max(0, min(E,C) − R)" strong={false}><Money minor={c.basis_minor} /></Row>
      <Row label={`Target = B × ${rateLabel(c.rate_bps)}`}><Money minor={c.target_minor} /></Row>
      {c.steps.length ? (
        <div className="pt-2">
          <p className="mb-1 text-sm font-semibold text-navy">Từng lần thu, hoàn</p>
          <ul className="space-y-1 text-sm">
            {c.steps.map((st, i) => (
              <li key={i} className="flex justify-between gap-2">
                <span className="text-muted">{st.kind === "receipt" ? "Thu" : st.kind === "refund" ? "Hoàn" : "Điều chỉnh"} {st.ref}</span>
                <span className="font-semibold text-navy"><Money minor={st.posted ? st.posted_delta : st.formula_delta} signed /></span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {c.entries.length ? (
        <div className="pt-2">
          <p className="mb-1 text-sm font-semibold text-navy">Bút toán</p>
          <ul className="space-y-1 text-sm">
            {c.entries.map((e) => <li key={e.code} className="flex justify-between gap-2"><span className="text-muted">{e.code} · <EntryType e={e} /></span><Money minor={e.amount_minor} /></li>)}
          </ul>
        </div>
      ) : null}
      <p className="pt-1 text-sm text-muted">{c.policy ? `${c.policy.code} v${c.policy.version}${c.policy.demo_only ? " (tỷ lệ mẫu)" : ""}` : "Chưa ghim chính sách"} · {c.maturity.reason}</p>
    </div>
  );
}

function LineCard({ l }: { l: LineSummary }) {
  const [open, setOpen] = React.useState(false);
  return (
    <li className="rounded-xl border border-border bg-surface p-4">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex min-h-11 w-full items-start justify-between gap-3 text-left">
        <span>
          <span className="block font-bold text-navy">{l.order_id} · {l.customer_code}</span>
          <span className="block text-sm text-muted">Thu <Money minor={l.collected_minor} />{l.refunded_minor !== "0" ? <> · Hoàn <Money minor={l.refunded_minor} /></> : null} · {rateLabel(l.rate_bps)}</span>
          <span className="block text-sm text-muted">{l.blocking ?? l.state.label}</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="font-bold text-navy"><Money minor={l.blocking ? null : l.recorded_minor} /></span>
          {open ? <ChevronUp className="h-5 w-5 text-muted" aria-hidden /> : <ChevronDown className="h-5 w-5 text-muted" aria-hidden />}
        </span>
      </button>
      {open ? <LineCalc id={l.line_id} /> : null}
    </li>
  );
}

export default function PortalCommissionPage() {
  const state = useApi<Data>("/portal/commission");
  const [show, setShow] = React.useState(false);
  useRealtime(["commission.updated", "statement.updated"], () => state.reload());
  return (
    <div>
      <PortalHeader code="M37" title="Hoa hồng của tôi" />
      {state.error ? <ErrorState message={state.error.message} code={state.error.code} requestId={state.error.requestId} onRetry={state.reload} /> : !state.data ? <PortalCard><LoadingBlock rows={5} /></PortalCard> : (() => {
        const d = state.data;
        const parts = [d.holding_minor, d.available_minor, d.reserved_minor, d.paid_minor];
        const eq = `${joinMoney([d.net_minor], "")} = ${joinMoney(parts, " + ")}${d.recoverable_minor !== "0" ? ` − ${joinMoney([d.recoverable_minor], "")}` : ""} đồng.`;
        return (
          <>
            <PortalCard>
              <p className="text-[17px] text-muted">Hoa hồng ròng</p>
              <p className="mt-3 text-[34px] font-extrabold leading-none text-navy tabular-nums"><Money minor={d.net_minor} /></p>
              <div className="mt-5">
                <Row label="Đang giữ"><Money minor={d.holding_minor} /></Row>
                <Row label="Khả dụng"><Money minor={d.available_minor} /></Row>
                <Row label="Reserved"><Money minor={d.reserved_minor} /></Row>
                <Row label="Đã chi"><Money minor={d.paid_minor} /></Row>
                {d.recoverable_minor !== "0" ? <Row label="Phải thu hồi sau chi"><Money minor={d.recoverable_minor} /></Row> : null}
              </div>
            </PortalCard>
            <div className="mt-5"><NoteBox><span className="text-[16px]">{eq}</span></NoteBox></div>
            {!d.identity_ok ? <div className="mt-3"><NoteBox tone="warning">Số dư đang được đối soát lại; vui lòng tải lại sau.</NoteBox></div> : null}
            <PortalPrimary onClick={() => setShow((v) => !v)} aria-expanded={show}>{show ? "Ẩn nguồn tính" : "Xem nguồn tính"}</PortalPrimary>
            {show ? (
              <div className="mt-6 space-y-5">
                <PortalCard>
                  <p className="font-bold text-navy">Ghi nhận và hoàn (không cộng với các dòng trên)</p>
                  <Row label="Tổng ghi nhận trước hoàn"><Money minor={d.gross_earned_minor} /></Row>
                  <Row label="Đảo do hoàn"><Money minor={d.reversed_minor === "0" ? "0" : `-${d.reversed_minor}`} /></Row>
                  {d.recovered_minor !== "0" ? <Row label="Phải thu hồi do hoàn sau chi"><Money minor={d.recovered_minor} /></Row> : null}
                </PortalCard>
                <div>
                  <p className="mb-3 text-[17px] font-bold text-navy">Đơn đã ghi nhận ({d.lines.length})</p>
                  {d.lines.length ? <ul className="space-y-3">{d.lines.map((l) => <LineCard key={l.line_id} l={l} />)}</ul> : <p className="text-muted">Chưa có đơn được ghi nhận hoa hồng.</p>}
                </div>
                {d.pending_lines.length ? (
                  <div>
                    <p className="mb-3 text-[17px] font-bold text-navy">Đã thu nhưng chưa ghi nhận ({d.pending_lines.length})</p>
                    <ul className="space-y-3">{d.pending_lines.map((l) => <LineCard key={l.line_id} l={l} />)}</ul>
                  </div>
                ) : null}
                {d.recoverables.length ? (
                  <PortalCard>
                    <p className="font-bold text-navy">Khoản phải thu hồi sau chi</p>
                    {d.recoverables.map((r) => <Row key={r.code} label={`${r.code} · ${r.order_id ?? ""} · ${r.refund_ref ?? ""}`}><Money minor={r.amount_minor} /></Row>)}
                    <p className="mt-2 text-sm text-muted">Không tự trừ vào tài khoản của bạn; xử lý theo thoả thuận (bù trừ kỳ sau hoặc thu hồi) sau khi được thông báo.</p>
                  </PortalCard>
                ) : null}
              </div>
            ) : null}
            <Link href="/p/statement" className="mt-4 flex min-h-11 items-center text-[16px] font-semibold text-primary hover:underline">Bảng kê và xác nhận theo kỳ</Link>
            <p className="mt-2 text-sm text-muted">Số liệu tính đến <TimeText iso={d.as_of} />.</p>
          </>
        );
      })()}
    </div>
  );
}
