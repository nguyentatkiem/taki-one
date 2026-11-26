"use client";
/**
 * Design system TAKI Enterprise Light (design_tokens.json). Không gradient, không neon.
 * Nhãn trạng thái luôn có chữ + icon, không chỉ màu. Nút disabled luôn có lý do.
 */
import * as React from "react";
import { AlertTriangle, BarChart3, BookOpen, CheckCircle2, CircleDashed, ClipboardCheck, Clock3, FileText, Info, Loader2, Lock, MinusCircle, ShieldAlert, ShieldCheck, Sparkles, Users, XCircle } from "lucide-react";

export function cn(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(" ");
}

type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "warning" | "link";
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant;
  size?: "sm" | "md" | "lg";
  icon?: React.ReactNode;
  loading?: boolean;
  /** Bắt buộc khi disabled: giải thích vì sao không bấm được. */
  disabledReason?: string | null;
}

const BTN: Record<BtnVariant, string> = {
  primary: "bg-primary text-white hover:bg-primary-strong border border-primary",
  secondary: "bg-surface text-navy border border-border-strong hover:bg-subtle",
  ghost: "bg-transparent text-navy border border-transparent hover:bg-subtle",
  danger: "bg-danger text-white border border-danger hover:brightness-95",
  warning: "bg-warning text-white border border-warning hover:brightness-95",
  link: "bg-transparent text-primary border border-transparent hover:underline px-0"
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "secondary", size = "md", icon, loading, disabledReason, disabled, className, children, ...rest }, ref) {
  const isDisabled = Boolean(disabled || loading || disabledReason);
  const id = React.useId();
  // Lớp bố cục (độ rộng, hiển thị/ẩn theo breakpoint, co giãn) áp cho phần bọc để `hidden md:inline-flex`, `w-full md:w-auto`
  // hoạt động đúng; nút bên trong lấp đầy phần bọc. Lớp hiển thị không tiền tố thì bỏ inline-flex mặc định (tránh bị ghi đè).
  const tokens = (className ?? "").split(/\s+/).filter(Boolean);
  const isLayout = (t: string) => /^(?:(?:sm|md|lg|xl|2xl):)?(?:w-|min-w-|max-w-|hidden$|block$|inline-flex$|inline-block$|flex$|flex-1$|flex-auto$|flex-none$|grow|shrink|self-|order-|basis-|col-span-|justify-self-)/.test(t);
  const layout = tokens.filter(isLayout);
  const own = tokens.filter((t) => !isLayout(t));
  const hasDisplay = layout.some((t) => /^(hidden|block|inline-flex|inline-block|flex)$/.test(t));
  const hasWidth = layout.some((t) => /(^|:)(w-|flex-1|grow|basis-)/.test(t));
  return (
    <span className={cn("relative group/btn", hasDisplay ? "" : "inline-flex", ...layout)}>
      <button
        ref={ref}
        type={rest.type ?? "button"}
        data-taki-btn={variant}
        data-taki-size={size}
        disabled={isDisabled}
        aria-disabled={isDisabled}
        aria-describedby={disabledReason ? `${id}-why` : undefined}
        className={cn(
          "inline-flex items-center justify-center gap-2 rounded-md font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-55 whitespace-nowrap",
          size === "sm" ? "h-8 px-3 text-[13px]" : size === "lg" ? "h-12 px-5 text-[15px]" : "h-10 px-4 text-sm",
          BTN[variant],
          hasWidth && "w-full",
          ...own
        )}
        {...rest}
      >
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : icon}
        {children}
      </button>
      {disabledReason ? (
        <span id={`${id}-why`} role="tooltip" className="pointer-events-none absolute left-1/2 top-full z-40 mt-1 hidden w-max max-w-[280px] -translate-x-1/2 rounded-md bg-navy px-2.5 py-1.5 text-xs font-normal text-white shadow-lg group-hover/btn:block group-focus-within/btn:block">
          {disabledReason}
        </span>
      ) : null}
    </span>
  );
});

export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "ai" | "pending";
const TONE_CLASS: Record<Tone, string> = {
  success: "bg-success-soft text-success border-success/25",
  warning: "bg-warning-soft text-warning border-warning/25",
  danger: "bg-danger-soft text-danger border-danger/25",
  info: "bg-primary-soft text-primary border-primary/25",
  neutral: "bg-subtle text-muted border-border",
  ai: "bg-ai-soft text-ai border-ai/25",
  pending: "bg-subtle text-navy border-border-strong"
};
const TONE_ICON: Record<Tone, React.ComponentType<{ className?: string }>> = {
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: XCircle,
  info: Info,
  neutral: MinusCircle,
  ai: Info,
  pending: Clock3
};

export function StatusBadge({ tone = "neutral", children, icon, className, title }: { tone?: Tone; children: React.ReactNode; icon?: React.ReactNode | false; className?: string; title?: string }) {
  const Ico = TONE_ICON[tone];
  return (
    <span title={title} data-taki-badge={tone} className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold", TONE_CLASS[tone], className)}>
      {icon === false ? null : icon ?? <Ico className="h-3.5 w-3.5" aria-hidden />}
      {children}
    </span>
  );
}

export function DemoBadge() {
  return (
    <span data-taki-demo-badge className="inline-flex items-center rounded-full border border-primary/30 bg-primary-soft px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-primary" title="Số liệu là dữ liệu minh hoạ, không phải tài khoản thật">
      Dữ liệu minh hoạ
    </span>
  );
}

export function Card({ title, subtitle, actions, children, className, bodyClassName, icon, id }: { title?: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; className?: string; bodyClassName?: string; icon?: React.ReactNode; id?: string }) {
  return (
    <section id={id} data-taki-card className={cn("min-w-0 rounded-lg border border-border bg-surface shadow-card", className)}>
      {title || actions ? (
        <header data-taki-card-head className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex min-w-0 items-start gap-2.5">
            {icon ? <span className="mt-0.5 text-primary">{icon}</span> : null}
            <div className="min-w-0">
              {title ? <h2 data-taki-card-title className="text-base font-bold text-navy">{title}</h2> : null}
              {subtitle ? <p className="mt-0.5 text-[13px] text-muted">{subtitle}</p> : null}
            </div>
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cn("p-5", bodyClassName)}>{children}</div>
    </section>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-md bg-subtle", className)} />;
}

export function LoadingBlock({ rows = 3, label = "Đang tải dữ liệu" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className={cn("h-5", i % 3 === 0 ? "w-3/4" : i % 3 === 1 ? "w-full" : "w-1/2")} />
      ))}
    </div>
  );
}

export function EmptyState({ title, description, action, icon }: { title: string; description?: string; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-subtle/40 px-6 py-10 text-center">
      <span className="text-muted">{icon ?? <CircleDashed className="h-8 w-8" aria-hidden />}</span>
      <p className="text-[15px] font-semibold text-navy">{title}</p>
      {description ? <p className="max-w-md text-sm text-muted">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ message, code, requestId, onRetry }: { message: string; code?: string; requestId?: string | null; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-lg border border-danger/30 bg-danger-soft px-5 py-4">
      <p className="flex items-center gap-2 font-semibold text-danger">
        <XCircle className="h-5 w-5" aria-hidden />
        {message}
      </p>
      <p className="text-xs text-muted">
        {code ? `Mã lỗi ${code}` : null}
        {requestId ? ` · Mã yêu cầu ${requestId}` : null}
      </p>
      {onRetry ? (
        <div>
          <Button size="sm" onClick={onRetry}>
            Thử lại
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function ForbiddenState({ message }: { message?: string }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-lg border border-border-strong bg-subtle px-5 py-6">
      <Lock className="mt-0.5 h-5 w-5 text-muted" aria-hidden />
      <div>
        <p className="font-semibold text-navy">Bạn không có quyền xem nội dung này</p>
        <p className="mt-1 text-sm text-muted">{message ?? "Liên hệ quản trị doanh nghiệp nếu cần được cấp quyền. Dữ liệu không được hiển thị."}</p>
      </div>
    </div>
  );
}

export function Notice({ tone = "info", title, children, className }: { tone?: Tone; title?: React.ReactNode; children?: React.ReactNode; className?: string }) {
  const Ico = tone === "danger" ? ShieldAlert : TONE_ICON[tone];
  return (
    <div className={cn("flex items-start gap-3 rounded-lg border px-4 py-3 text-sm", TONE_CLASS[tone], className)} role={tone === "danger" || tone === "warning" ? "alert" : "note"}>
      <Ico className="mt-0.5 h-4.5 w-4.5 shrink-0" aria-hidden />
      <div className="min-w-0 text-text">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className={cn(title ? "mt-0.5" : "", "text-[13px] leading-relaxed")}>{children}</div> : null}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: { key: T; label: React.ReactNode; badge?: React.ReactNode }[]; value: T; onChange: (v: T) => void; className?: string }) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div role="tablist" data-taki-tabs className={cn("flex max-w-full min-w-0 gap-1 overflow-x-auto border-b border-border", className)}>
      {tabs.map((t, i) => (
        <button
          key={t.key}
          ref={(el) => {
            refs.current[i] = el;
          }}
          role="tab"
          type="button"
          aria-selected={value === t.key}
          tabIndex={value === t.key ? 0 : -1}
          onClick={() => onChange(t.key)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              const n = (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
              refs.current[n]?.focus();
              onChange(tabs[n].key);
            }
          }}
          className={cn(
            "-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors",
            value === t.key ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy"
          )}
        >
          {t.label}
          {t.badge}
        </button>
      ))}
    </div>
  );
}

export function KeyValue({ items, className }: { items: { label: React.ReactNode; value: React.ReactNode }[]; className?: string }) {
  return (
    <dl className={cn("divide-y divide-border", className)}>
      {items.map((it, i) => (
        <div key={i} className="flex items-start justify-between gap-4 py-2.5 text-sm">
          <dt className="shrink-0 text-muted">{it.label}</dt>
          <dd className="min-w-0 text-right font-semibold text-navy [overflow-wrap:anywhere]">{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProgressBar({ value, max = 1, tone = "info", label }: { value: number | null; max?: number; tone?: Tone; label?: string }) {
  const pct = value === null ? 0 : Math.max(0, Math.min(1, value / max));
  const color = tone === "success" ? "bg-success" : tone === "warning" ? "bg-warning" : tone === "danger" ? "bg-danger" : "bg-primary";
  return (
    <div className="w-full" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)} aria-label={label}>
      <div className="h-2 w-full overflow-hidden rounded-full bg-subtle">
        <div className={cn("h-full rounded-full", color)} style={{ width: `${pct * 100}%` }} />
      </div>
    </div>
  );
}

/**
 * Ô icon của thẻ chỉ số. Chỉ hiện khi nhúng TAKI ONE (CSS `[data-taki-kpi-icon]` mặc định ẩn); chọn icon theo nghĩa của nhãn.
 * Màu gradient xoay vòng theo thứ tự thẻ do CSS đảm nhiệm.
 */
export function KpiIcon({ label }: { label: React.ReactNode }) {
  const t = typeof label === "string" ? label.toLowerCase() : "";
  const Ico = /duyệt|chờ/.test(t) ? ClipboardCheck : /hạn|trễ|quá|rà soát/.test(t) ? Clock3 : /ai|kiểm thử|agent/.test(t) ? Sparkles : /người|đọc|xác nhận|giao/.test(t) ? Users : /mâu thuẫn|cảnh báo|rủi ro|khoảng trống/.test(t) ? AlertTriangle : /dna|sức khoẻ|an toàn|tuyên bố/.test(t) ? ShieldCheck : /sop|quy trình/.test(t) ? BookOpen : /tài liệu|hiện hành|phiên bản/.test(t) ? FileText : BarChart3;
  return (
    <span data-taki-kpi-icon aria-hidden className="shrink-0">
      <Ico className="h-6 w-6" />
    </span>
  );
}
