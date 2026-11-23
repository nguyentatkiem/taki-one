"use client";
/**
 * Trang xem báo giá cho khách qua link (đặc tả mục 11): token ngẫu nhiên có hạn, thu hồi được, chỉ phiên bản đã phát hành hoặc đã chấp nhận.
 * Không dùng khung ứng dụng, không cần đăng nhập; không hiển thị mã nội bộ hay người phụ trách. Link sai/hết hạn/thu hồi trả cùng một thông báo.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { money } from "@/lib/format";

interface Line { product_name: string; unit: string | null; quantity: string; unit_price: string; line_subtotal: string; line_discount: string; order_discount_alloc: string; line_net: string; tax_rate: string | null; line_tax: string | null }
interface PublicQuote { quote_code: string; version_no: number; status: string; status_label: string; customer_name: string; currency: string; lines: Line[]; subtotal: string; discount_total: string; net_before_tax: string; tax_state: string; tax_amount: string | null; total: string | null; valid_until: string | null; payment_terms: string | null; terms: string | null; issued_at: string | null; link_expires_at: string; note: string }

function dmy(d: string | null) {
  if (!d) return "";
  const [y, m, day] = d.slice(0, 10).split("-");
  return `${day}/${m}/${y}`;
}

export default function PublicQuotePage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = React.useState<PublicQuote | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    fetch(`/api/v1/public/quotes/${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (r) => {
        const b = await r.json().catch(() => null);
        if (!r.ok) throw new Error(b?.detail ?? "Link không tồn tại, đã hết hạn hoặc đã bị thu hồi");
        setData(b.data);
      })
      .catch((e) => setError((e as Error).message));
  }, [token]);
  return (
    <main className="mx-auto min-h-screen max-w-3xl bg-bg px-4 py-10">
      <p className="leading-none"><span className="block text-3xl font-extrabold text-primary">TAKI</span><span className="mt-1 block text-xs font-bold tracking-wide text-navy">BÁO GIÁ</span></p>
      {error ? (
        <div role="alert" className="mt-10 rounded-xl border border-border bg-surface p-6 text-navy">{error}</div>
      ) : !data ? (
        <p className="mt-10 text-muted" aria-busy="true">Đang tải báo giá…</p>
      ) : (
        <section className="mt-8 rounded-xl border border-border bg-surface p-6 shadow-card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-extrabold text-navy">{data.quote_code} · phiên bản {data.version_no}</h1>
              <p className="mt-1 text-muted">Gửi {data.customer_name}</p>
            </div>
            <span className="rounded-md bg-primary-soft px-2.5 py-1 text-sm font-semibold text-primary">{data.status_label}</span>
          </div>
          <div className="mt-6 overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <caption className="sr-only">Dòng hàng báo giá</caption>
              <thead className="bg-table-head text-muted"><tr><th className="px-3 py-2">Sản phẩm</th><th className="px-3 py-2 text-right">Số lượng</th><th className="px-3 py-2 text-right">Đơn giá</th><th className="px-3 py-2 text-right">Giảm</th><th className="px-3 py-2 text-right">Thành tiền trước thuế</th></tr></thead>
              <tbody>
                {data.lines.map((l, i) => (
                  <tr key={i} className="border-t border-border">
                    <td className="px-3 py-2 font-medium text-navy">{l.product_name}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{Number(l.quantity)} {l.unit ?? ""}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(l.unit_price, data.currency)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(String(Number(l.line_discount) + Number(l.order_discount_alloc)), data.currency)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(l.line_net, data.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <dl className="mt-6 ml-auto max-w-sm space-y-1.5 text-sm">
            <div className="flex justify-between"><dt className="text-muted">Trước giảm</dt><dd className="tabular-nums">{money(data.subtotal, data.currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Giảm giá</dt><dd className="tabular-nums">{money(data.discount_total, data.currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Giá sau giảm trước thuế</dt><dd className="font-semibold tabular-nums">{money(data.net_before_tax, data.currency)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Thuế</dt><dd className="tabular-nums">{data.tax_state === "configured" ? money(data.tax_amount, data.currency) : "Chưa cấu hình thuế"}</dd></div>
            <div className="flex justify-between border-t border-border pt-1.5 text-base"><dt className="font-semibold text-navy">Tổng thanh toán</dt><dd className="font-extrabold tabular-nums text-navy">{data.total ? money(data.total, data.currency) : "Chưa xác định"}</dd></div>
          </dl>
          <div className="mt-6 space-y-1 text-sm text-muted">
            {data.valid_until ? <p>Hiệu lực đến {dmy(data.valid_until)}.</p> : null}
            {data.payment_terms ? <p>Điều kiện thanh toán: {data.payment_terms}</p> : null}
            {data.terms ? <p>Điều khoản: {data.terms}</p> : null}
            <p>Link xem hết hạn {dmy(data.link_expires_at)}. {data.note}</p>
          </div>
        </section>
      )}
    </main>
  );
}
