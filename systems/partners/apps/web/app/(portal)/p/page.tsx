"use client";
/**
 * M33 · Trang chủ đối tác (390px). Thẻ số dư: Khả dụng (số lớn) + nhãn cam "CHƯA PHẢI SỐ THỰC NHẬN", Đang giữ, Đã chi, Đang chờ chi
 * (= Reserved); hộp vàng điều kiện số thực nhận; việc cần làm; nút "Xem hoa hồng" → /p/commission.
 * Dữ liệu GET /portal/home: chỉ đối tác của phiên (không nhận partner_id từ URL), CÙNG nguồn partner_balances với máy tính.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { ErrorState, LoadingBlock } from "@taki/design-system";
import { PortalCard, PortalHeader, PortalPrimary } from "@/components/portal-shell";
import { Money } from "@/components/common";
import { asOfLabel } from "@/components/g6-ui";
import { useApi } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

interface Home {
  partner: { code: string; name: string };
  balances: { available_minor: string; holding_minor: string; reserved_minor: string; paid_minor: string; recoverable_minor: string; net_earned_minor: string };
  labels: { reserved: string; not_net: string };
  holding_orders: string[];
  payout_settings_confirmed: boolean;
  net_payout_note: string;
  tasks: { key: string; title: string; subtitle: string | null; href: string; tone: "info" | "warning" }[];
  as_of: string;
  currency: string;
}

export default function PortalHomePage() {
  const router = useRouter();
  const online = useOnline();
  const state = useApi<Home>("/portal/home");
  const d = state.data;
  return (
    <div>
      <PortalHeader code="M33" title="Trang chủ đối tác" />
      {state.error ? (
        <PortalCard>
          <ErrorState message={state.error.status === 404 ? "Không tìm thấy dữ liệu trong phạm vi tài khoản của bạn" : state.error.message} code={state.error.code} requestId={state.error.requestId} onRetry={state.reload} />
        </PortalCard>
      ) : !d ? (
        <PortalCard><LoadingBlock rows={5} label="Đang tải số dư" /></PortalCard>
      ) : (
        <>
          <PortalCard>
            <p className="text-[17px] text-muted">Khả dụng</p>
            <p className="mt-4 text-[40px] font-extrabold leading-none tabular-nums text-navy"><Money minor={d.balances.available_minor} /></p>
            <p className="mt-5 inline-block rounded-md bg-warning-soft px-3 py-2 text-sm font-bold uppercase tracking-wide text-warning">{d.labels.not_net}</p>
            <dl className="mt-5 divide-y divide-border border-b border-border text-[16px]">
              <div className="flex items-center justify-between gap-3 py-4">
                <dt className="text-muted">Đang giữ</dt>
                <dd className="text-right font-bold text-navy"><Money minor={d.balances.holding_minor} />{d.holding_orders.length ? <span className="block text-xs font-normal text-muted">{d.holding_orders.join(", ")}</span> : null}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-4">
                <dt className="text-muted">Đã chi</dt>
                <dd className="font-bold text-navy"><Money minor={d.balances.paid_minor} /></dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-4">
                <dt className="text-muted">{d.labels.reserved}</dt>
                <dd className="font-bold text-navy"><Money minor={d.balances.reserved_minor} /></dd>
              </div>
              {d.balances.recoverable_minor !== "0" ? (
                <div className="flex items-center justify-between gap-3 py-4">
                  <dt className="text-muted">Phải thu hồi</dt>
                  <dd className="font-bold text-warning"><Money minor={d.balances.recoverable_minor} /></dd>
                </div>
              ) : null}
            </dl>
            <p className="mt-3 text-sm text-muted">Cập nhật {asOfLabel(d.as_of)} · {d.currency}{!online ? " · đang ngoại tuyến, số đã tải trước đó" : ""}</p>
          </PortalCard>

          <div className={`mt-6 rounded-xl border px-5 py-4 text-[16px] leading-relaxed ${d.payout_settings_confirmed ? "border-primary/20 bg-primary-soft text-navy" : "border-warning/40 bg-warning-soft text-warning"}`} role="note">
            {d.net_payout_note}
          </div>

          {d.tasks.length ? (
            <PortalCard className="mt-6">
              <h2 className="mb-2 text-lg font-bold text-navy">Việc cần làm</h2>
              <ul className="divide-y divide-border">
                {d.tasks.map((t) => (
                  <li key={t.key}>
                    <Link href={t.href} className="flex min-h-[56px] items-center justify-between gap-3 py-3">
                      <span className="min-w-0">
                        <span className="block font-semibold text-navy">{t.title}</span>
                        {t.subtitle ? <span className="mt-0.5 block text-sm text-muted">{t.subtitle}</span> : null}
                      </span>
                      <ChevronRight className="h-5 w-5 shrink-0 text-muted" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </PortalCard>
          ) : null}
        </>
      )}
      <PortalPrimary onClick={() => router.push("/p/commission")}>Xem hoa hồng</PortalPrimary>
      <nav aria-label="Lối tắt cổng đối tác" className="mt-6 grid grid-cols-2 gap-3 text-[15px]">
        <Link href="/p/referrals/new" className="flex min-h-[52px] items-center justify-center rounded-xl border border-border bg-surface px-3 text-center font-semibold text-navy hover:border-primary">Giới thiệu khách</Link>
        <Link href="/p/join" className="flex min-h-[52px] items-center justify-center rounded-xl border border-border bg-surface px-3 text-center font-semibold text-navy hover:border-primary">Tham gia chương trình</Link>
        <Link href="/p/join/terms" className="flex min-h-[52px] items-center justify-center rounded-xl border border-border bg-surface px-3 text-center font-semibold text-navy hover:border-primary">Điều khoản hợp tác</Link>
        <Link href="/p/statement" className="flex min-h-[52px] items-center justify-center rounded-xl border border-border bg-surface px-3 text-center font-semibold text-navy hover:border-primary">Bảng kê</Link>
      </nav>
    </div>
  );
}
