import { STATUS_LABELS, CAPABILITY_LABELS, PLATFORM_LABELS, type StatusKind, type Tone } from '@tva/contracts';
import { ArrowDownRight, ArrowUpRight, BarChart3, CheckCircle2, CircleDashed, Info, Minus, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx, formatDateTime, formatMoney, formatRelative, NO_DATA } from './format';
import { Button, Checkbox } from './primitives';
import { EmptyState, ErrorState, LoadingState, type UiError } from './states';

const TONES: Record<Tone, string> = {
  neutral: 'bg-slate-100 text-slate-700 border-slate-200',
  info: 'bg-blue-50 text-blue-700 border-blue-200',
  success: 'bg-green-50 text-success border-green-200',
  warning: 'bg-amber-50 text-warning border-amber-200',
  danger: 'bg-red-50 text-danger border-red-200',
  muted: 'bg-slate-50 text-muted border-slate-200',
};
const DOT: Record<Tone, string> = { neutral: 'bg-slate-400', info: 'bg-blue-500', success: 'bg-green-600', warning: 'bg-amber-500', danger: 'bg-red-600', muted: 'bg-slate-300' };

export function Badge({ tone = 'neutral', children, className, dot }: { tone?: Tone; children: ReactNode; className?: string; dot?: boolean }) {
  return (
    <span data-taki-badge={tone} className={cx('inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[12px] font-medium whitespace-nowrap', TONES[tone], className)}>
      {dot && <span className={cx('size-1.5 rounded-full', DOT[tone])} aria-hidden />}
      {children}
    </span>
  );
}

/** Trạng thái luôn có chữ, không chỉ thể hiện bằng màu. */
export function StatusBadge({ kind, status, className }: { kind: StatusKind; status: string | null | undefined; className?: string }) {
  if (!status) return <Badge tone="muted" className={className}>-</Badge>;
  const m = STATUS_LABELS[kind]?.[status] ?? { label: status, tone: 'neutral' as Tone };
  return (
    <Badge tone={m.tone} dot className={className}>
      {m.label}
    </Badge>
  );
}

export function PlatformBadge({ platform, className }: { platform: string; className?: string }) {
  const color = platform === 'tiktok' ? 'bg-black text-white' : platform === 'facebook' ? 'bg-[#1877F2] text-white' : platform === 'youtube' ? 'bg-[#FF0000] text-white' : 'bg-slate-200 text-slate-700';
  return <span className={cx('inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold', color, className)}>{PLATFORM_LABELS[platform] ?? platform}</span>;
}

export function CapabilityBadge({ capability, supported, verified, message }: { capability: string; supported?: boolean; verified?: boolean; message?: string }) {
  const ok = supported && verified;
  const Icon = ok ? CheckCircle2 : supported ? CircleDashed : XCircle;
  return (
    <span
      title={message}
      className={cx('inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px]', ok ? 'border-green-200 bg-green-50 text-success' : supported ? 'border-amber-200 bg-amber-50 text-warning' : 'border-slate-200 bg-slate-50 text-muted')}
    >
      <Icon className="size-3.5" aria-hidden />
      {CAPABILITY_LABELS[capability] ?? capability}
      <span className="sr-only">{ok ? 'đã xác minh' : supported ? 'chưa xác minh' : 'không hỗ trợ'}</span>
    </span>
  );
}

/**
 * Thẻ KPI: giá trị null hiển thị "Chưa có dữ liệu"; có thời điểm đồng bộ và mức bao phủ.
 * delta chỉ hiển thị khi có mẫu so sánh tương đương.
 */
export function MetricCard({ label, value, icon, delta, deltaLabel, invertDelta, syncedAt, coverage, reason, onClick, className }: {
  label: ReactNode;
  value: ReactNode | null | undefined;
  icon?: ReactNode;
  delta?: number | null;
  deltaLabel?: string;
  invertDelta?: boolean;
  syncedAt?: string | Date | null;
  coverage?: number | null;
  reason?: string | null;
  onClick?: () => void;
  className?: string;
}) {
  const missing = value == null || value === '';
  const good = delta != null && (invertDelta ? delta < 0 : delta > 0);
  const Wrapper = onClick ? 'button' : 'div';
  return (
    <Wrapper onClick={onClick} data-taki-kpi className={cx('flex flex-col gap-1 rounded-card border border-line bg-surface p-4 text-left', onClick && 'hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary', className)}>
      <div data-taki-kpi-head className="flex items-center gap-2 text-[13px] text-muted">
        {icon ? (
          <span data-taki-kpi-icon className="rounded-lg bg-blue-50 p-1.5 text-primary">{icon}</span>
        ) : (
          <span data-taki-kpi-icon data-taki-kpi-fallback className="hidden" aria-hidden><BarChart3 className="size-6" /></span>
        )}
        <span data-taki-kpi-label>{label}</span>
      </div>
      <div data-taki-kpi-value className={cx('mt-1 font-bold tracking-tight', missing ? 'text-base text-muted' : 'text-2xl text-ink')} title={missing ? reason ?? undefined : undefined}>
        {missing ? NO_DATA : value}
      </div>
      {missing && reason && <p className="text-[12px] text-muted">{reason}</p>}
      {delta != null && !missing && (
        <p data-taki-kpi-delta={good ? 'up' : delta === 0 ? 'flat' : 'down'} className={cx('flex items-center gap-1 text-[12px]', good ? 'text-success' : delta === 0 ? 'text-muted' : 'text-danger')}>
          {delta > 0 ? <ArrowUpRight className="size-3.5" /> : delta < 0 ? <ArrowDownRight className="size-3.5" /> : <Minus className="size-3.5" />}
          {(delta > 0 ? '+' : '') + Math.round(delta * 100)}% {deltaLabel ?? 'so với kỳ trước'}
        </p>
      )}
      {(syncedAt || coverage != null) && (
        <p className="mt-auto pt-1 text-[11px] text-muted">
          {syncedAt ? `Đồng bộ ${formatRelative(syncedAt)}` : 'Chưa đồng bộ'}
          {coverage != null && ` · bao phủ ${Math.round(coverage * 100)}%`}
        </p>
      )}
    </Wrapper>
  );
}

export type Column<T> = {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  /** ẩn ở dạng thẻ trên điện thoại */
  hideOnMobile?: boolean;
  align?: 'left' | 'right' | 'center';
};

/**
 * Bảng dữ liệu: loading, rỗng, lỗi, chọn nhiều; trên điện thoại chuyển bảng thành thẻ.
 */
export function DataTable<T extends { id: string }>({
  columns,
  rows,
  loading,
  error,
  onRetry,
  empty,
  onRowClick,
  selectable,
  selected,
  onSelectedChange,
  rowClassName,
  footer,
  mobileTitle,
}: {
  columns: Column<T>[];
  rows: T[] | undefined;
  loading?: boolean;
  error?: UiError | null;
  onRetry?: () => void;
  empty?: ReactNode;
  onRowClick?: (row: T) => void;
  selectable?: boolean;
  selected?: Set<string>;
  onSelectedChange?: (s: Set<string>) => void;
  rowClassName?: (row: T) => string | undefined;
  footer?: ReactNode;
  mobileTitle?: (row: T) => ReactNode;
}) {
  if (loading && !rows) return <LoadingState />;
  if (error && !rows) return <ErrorState error={error} onRetry={onRetry} />;
  if (!rows?.length) return <>{empty ?? <EmptyState />}</>;
  const sel = selected ?? new Set<string>();
  const allSel = rows.every((r) => sel.has(r.id));
  const toggle = (id: string) => {
    const n = new Set(sel);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    onSelectedChange?.(n);
  };
  return (
    <div>
      <div className="hidden overflow-x-auto md:block">
        <table data-taki-table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-slate-50/70 text-left text-[12px] font-medium text-muted">
              {selectable && (
                <th className="w-10 px-3 py-2.5">
                  <Checkbox aria-label="Chọn tất cả" checked={allSel} onChange={() => onSelectedChange?.(allSel ? new Set() : new Set(rows.map((r) => r.id)))} />
                </th>
              )}
              {columns.map((c) => (
                <th key={c.key} className={cx('px-3 py-2.5 font-medium', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.className)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                className={cx('border-b border-line last:border-0', onRowClick && 'cursor-pointer hover:bg-blue-50/40', sel.has(r.id) && 'bg-blue-50/60', rowClassName?.(r))}
              >
                {selectable && (
                  <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                    <Checkbox aria-label="Chọn dòng" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />
                  </td>
                )}
                {columns.map((c) => (
                  <td key={c.key} className={cx('px-3 py-2.5 align-middle', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.className)}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="divide-y divide-line md:hidden">
        {rows.map((r) => (
          <li key={r.id} className={cx('flex gap-3 px-4 py-3', sel.has(r.id) && 'bg-blue-50/60')} onClick={onRowClick ? () => onRowClick(r) : undefined}>
            {selectable && (
              <div onClick={(e) => e.stopPropagation()} className="pt-0.5">
                <Checkbox aria-label="Chọn" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-1.5">
              {mobileTitle && <div className="font-medium text-ink">{mobileTitle(r)}</div>}
              {columns.filter((c) => !c.hideOnMobile).map((c) => (
                <div key={c.key} className="flex items-start justify-between gap-3 text-[13px]">
                  <span className="shrink-0 text-muted">{c.header}</span>
                  <span className="min-w-0 text-right">{c.cell(r)}</span>
                </div>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {footer}
    </div>
  );
}

export function LoadMore({ hasMore, loading, onClick, shown, total }: { hasMore: boolean; loading?: boolean; onClick: () => void; shown?: number; total?: number | null }) {
  return (
    <div className="flex items-center justify-between border-t border-line px-4 py-3 text-[13px] text-muted">
      <span>{shown != null ? `Hiển thị ${shown}${total != null ? ` / ${total}` : ''}` : ''}</span>
      {hasMore && (
        <Button size="sm" onClick={onClick} loading={loading}>
          Tải thêm
        </Button>
      )}
    </div>
  );
}

export function FilterBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('flex flex-wrap items-end gap-3', className)}>{children}</div>;
}

/** Tổng chi phí theo từng loại tiền; khoản ước tính gắn nhãn rõ. */
export function CostSummary({ totals, hasEstimate, compact }: { totals: { currency: string; actual: number; reserved_open?: number; committed?: number }[]; hasEstimate?: boolean; compact?: boolean }) {
  if (!totals?.length) return <span className="text-[13px] text-muted">Chưa phát sinh chi phí</span>;
  return (
    <div className={cx('flex flex-col gap-1', compact ? 'text-[13px]' : 'text-sm')}>
      {totals.map((t) => (
        <div key={t.currency} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <span className="font-semibold text-ink">{formatMoney(t.actual, t.currency)}</span>
          {!!t.reserved_open && <span className="text-[12px] text-muted">đang giữ {formatMoney(t.reserved_open, t.currency)}</span>}
        </div>
      ))}
      {hasEstimate && (
        <span className="inline-flex items-center gap-1 text-[12px] text-warning">
          <Info className="size-3.5" /> Có khoản ghi theo ước tính (nhà cung cấp không trả chi phí thực)
        </span>
      )}
    </div>
  );
}

export type ActivityItem = { id: string; action: string; actor_name?: string | null; actor_type?: string; entity_type?: string; created_at: string; summary?: ReactNode };

export function ActivityLog({ items, empty }: { items: ActivityItem[] | undefined; empty?: ReactNode }) {
  if (!items?.length) return <>{empty ?? <EmptyState title="Chưa có hoạt động" />}</>;
  return (
    <ol className="space-y-3">
      {items.map((i) => (
        <li key={i.id} className="flex gap-3 text-[13px]">
          <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary/60" aria-hidden />
          <div className="min-w-0">
            <p className="text-ink">
              <span className="font-medium">{i.actor_name ?? (i.actor_type === 'worker' ? 'Worker' : 'Hệ thống')}</span> · {i.summary ?? i.action}
            </p>
            <p className="text-[12px] text-muted" title={formatDateTime(i.created_at)}>
              {formatRelative(i.created_at)}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function KeyValue({ items, className }: { items: { label: ReactNode; value: ReactNode }[]; className?: string }) {
  return (
    <dl className={cx('grid grid-cols-[minmax(110px,40%)_1fr] gap-x-3 gap-y-2.5 text-[13px]', className)}>
      {items.map((it, i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{it.label}</dt>
          <dd className="min-w-0 break-words text-ink">{it.value ?? '-'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProgressBar({ value, tone = 'info', label }: { value: number | null; tone?: Tone; label?: string }) {
  if (value == null) return <span className="text-[12px] text-muted">{NO_DATA}</span>;
  const pct = Math.max(0, Math.min(100, value * 100));
  const bar = tone === 'success' ? 'bg-success' : tone === 'warning' ? 'bg-amber-500' : tone === 'danger' ? 'bg-danger' : 'bg-primary';
  return (
    <div className="flex items-center gap-2" aria-label={label}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
        <div className={cx('h-full rounded-full', bar)} style={{ width: `${pct}%` }} />
      </div>
      <span className="w-10 text-right text-[12px] text-muted">{Math.round(pct)}%</span>
    </div>
  );
}
