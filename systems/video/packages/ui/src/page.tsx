import { ChevronRight, Home } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from './format';

export type Crumb = { label: ReactNode; to?: string };

/**
 * Đầu trang dùng chung: breadcrumb, tiêu đề, mã màn hình, mô tả ngắn, thao tác chính.
 * renderLink cho phép app truyền <Link> của router (giữ bộ lọc URL).
 */
export function PageHeader({ title, code, description, actions, crumbs, icon, renderLink, extra }: {
  title: ReactNode;
  code?: string;
  description?: ReactNode;
  actions?: ReactNode;
  crumbs?: Crumb[];
  icon?: ReactNode;
  extra?: ReactNode;
  renderLink?: (to: string, children: ReactNode) => ReactNode;
}) {
  return (
    <div data-taki-hero className="mb-5 flex flex-col gap-3">
      {crumbs && crumbs.length > 0 && (
        <nav aria-label="Breadcrumb" data-taki-hero-crumbs className="flex flex-wrap items-center gap-1 text-[13px] text-muted">
          <Home className="size-3.5" aria-hidden />
          {crumbs.map((c, i) => (
            <span key={i} className="flex items-center gap-1">
              <ChevronRight className="size-3.5" aria-hidden />
              {c.to && renderLink ? renderLink(c.to, c.label) : <span className={cx(i === crumbs.length - 1 && 'text-ink')}>{c.label}</span>}
            </span>
          ))}
        </nav>
      )}
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          {icon && <div className="hidden rounded-card bg-primary p-2.5 text-white sm:block">{icon}</div>}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 data-taki-hero-title className="text-[22px] leading-tight font-bold text-ink md:text-2xl">{title}</h1>
              {code && <span data-taki-hero-code className="rounded-md bg-blue-50 px-2 py-0.5 text-[12px] font-semibold text-primary">{code}</span>}
            </div>
            {description && <p data-taki-hero-desc className="mt-1 text-[14px] text-muted">{description}</p>}
          </div>
        </div>
        {actions && <div data-taki-hero-actions className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {extra}
    </div>
  );
}

export function Section({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section data-taki-card className={cx('rounded-card border border-line bg-surface', className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
          {title && <h2 data-taki-card-title className="min-w-0 text-[15px] font-semibold text-ink">{title}</h2>}
          {actions && <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div>{children}</div>
    </section>
  );
}

/** Thanh thao tác cố định đáy màn hình trên điện thoại (thao tác quan trọng). */
export function MobileActionBar({ children }: { children: ReactNode }) {
  return <div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap gap-2 border-t border-line bg-surface p-3 md:hidden [&>*]:min-w-0 [&>*]:flex-1">{children}</div>;
}
