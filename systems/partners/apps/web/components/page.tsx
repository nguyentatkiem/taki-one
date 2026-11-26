"use client";
/**
 * Khung trang: PageHeader (dòng nhóm, tiêu đề, breadcrumb, hành động) và ApiState
 * (loading skeleton / error có mã yêu cầu + retry / forbidden không lộ dữ liệu / stale có nhãn thời điểm).
 */
import * as React from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { DataFreshness, ErrorState, ForbiddenState, LoadingBlock, Notice } from "@taki/design-system";
import type { ResponseMeta } from "@taki/contracts";
import type { ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";

/**
 * Đầu trang theo ảnh mẫu: dòng nhỏ "APP 10 · ĐỐI TÁC / CỘNG TÁC VIÊN / AFFILIATE" (điện thoại: "Mxx · DỮ LIỆU MÔ PHỎNG"),
 * tiêu đề lớn màu navy, phụ đề, nút chính bên phải. `code` là mã màn (M09...).
 */
export function PageHeader({ code, title, subtitle, actions, breadcrumb, badges }: { code?: string; title: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; breadcrumb?: { href: string; label: string }[]; badges?: React.ReactNode }) {
  const { session } = useSession();
  const demo = Boolean(session?.current?.tenant.is_demo);
  return (
    <div data-taki-hero className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div data-taki-hero-main className="min-w-0">
        <p data-taki-hero-eyebrow className="hidden text-xs font-bold uppercase tracking-wide text-primary md:block">App 10 · Đối tác / Cộng tác viên / Affiliate</p>
        <p data-taki-hero-eyebrow className="text-xs font-bold uppercase tracking-wide text-primary md:hidden">{code ? `${code} · ` : ""}{demo ? "Dữ liệu mô phỏng" : "Đối tác"}</p>
        {breadcrumb?.length ? (
          <nav aria-label="Breadcrumb" data-taki-hero-crumb className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-muted">
            <Link href={breadcrumb[0].href} className="inline-flex items-center gap-1 hover:text-primary" aria-label={`Quay lại ${breadcrumb[0].label}`}>
              <ArrowLeft className="h-4 w-4" aria-hidden />
            </Link>
            {breadcrumb.map((b, i) => (
              <React.Fragment key={b.href}>
                {i > 0 ? <span aria-hidden>/</span> : null}
                {i < breadcrumb.length - 1 ? <Link href={b.href} className="hover:text-primary">{b.label}</Link> : <span className="text-text">{b.label}</span>}
              </React.Fragment>
            ))}
          </nav>
        ) : null}
        <div className="mt-1.5 flex flex-wrap items-center gap-3">
          <h1 data-taki-hero-title className="text-[28px] font-extrabold leading-tight text-navy md:text-[32px]">{title}</h1>
          {badges}
        </div>
        {subtitle ? <p data-taki-hero-sub className="mt-1.5 text-[15px] text-muted">{subtitle}</p> : null}
      </div>
      {actions ? <div data-taki-hero-actions className="flex w-full flex-wrap items-center gap-2 md:w-auto">{actions}</div> : null}
    </div>
  );
}

/** Hiển thị trạng thái chung cho dữ liệu tải từ API. Trả children khi có dữ liệu. */
export function ApiState<T>({ state, children, skeletonRows = 6 }: { state: { data: T | null; error: ApiError | null; loading: boolean; reload: () => void }; children: (data: T) => React.ReactNode; skeletonRows?: number }) {
  if (state.error) {
    if (state.error.status === 403) return <ForbiddenState message={state.error.message} />;
    if (state.error.status === 404) return <ErrorState message="Không tìm thấy dữ liệu trong phạm vi đang chọn" code={state.error.code} requestId={state.error.requestId} />;
    return <ErrorState message={state.error.message} code={state.error.code} requestId={state.error.requestId ?? state.error.correlationId} onRetry={state.reload} />;
  }
  if (state.loading || state.data === null) {
    return (
      <div className="rounded-lg border border-border bg-surface p-6">
        <LoadingBlock rows={skeletonRows} />
      </div>
    );
  }
  return <>{children(state.data)}</>;
}

const FRESH_LABEL: Record<string, string> = { fresh: "Mới", delayed: "Trễ", stale: "Cũ", unknown: "Chưa rõ" };

function asOfText(v: string | null): string | null {
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split("-").reverse().join("/");
  const d = new Date(v);
  return new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}

/** Nhãn nguồn/thời điểm dữ liệu, phạm vi, trường bị ẩn theo quyền. Stale/partial chặn hành động phụ thuộc ở từng trang. */
export function MetaBar({ meta, onRefresh, label }: { meta: ResponseMeta | null; onRefresh?: () => void; label?: string }) {
  if (!meta) return null;
  const stale = meta.freshness === "stale";
  const partial = meta.completeness === "partial" || meta.completeness === "incomplete";
  return (
    <div className="space-y-2">
      {stale ? (
        <Notice tone="warning" title="Dữ liệu chưa cập nhật">
          Số liệu chỉ tới {asOfText(meta.as_of) ?? "chưa rõ"}. Hành động phụ thuộc dữ liệu mới bị chặn cho tới khi đồng bộ lại.
        </Notice>
      ) : null}
      <DataFreshness asOf={meta.as_of ? `${asOfText(meta.as_of)}${meta.freshness !== "unknown" ? ` · ${FRESH_LABEL[meta.freshness] ?? meta.freshness}` : ""}` : null} partial={partial} stale={stale} onRefresh={onRefresh} label={label ?? "Dữ liệu tính đến"} />
      {meta.redacted_fields?.length ? <p className="text-xs text-muted">Một số trường đã được ẩn theo quyền của bạn (máy chủ không gửi về trình duyệt).</p> : null}
      {meta.warnings?.length ? (
        <ul className="space-y-0.5 text-xs text-muted">
          {meta.warnings.map((w) => (
            <li key={w}>• {w}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SectionGrid({ children, cols = "lg:grid-cols-3" }: { children: React.ReactNode; cols?: string }) {
  return <div className={`grid grid-cols-1 gap-5 ${cols}`}>{children}</div>;
}

/** Nút chưa hỗ trợ: luôn disabled kèm lý do (không có nút giả). */
export function notSupported(reason: string) {
  return reason;
}
