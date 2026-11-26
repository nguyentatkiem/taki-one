import { AlertTriangle, Clock3, Construction, Inbox, Lock, RefreshCw, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx, formatRelative } from './format';
import { Button } from './primitives';

/** Lỗi hiển thị thống nhất (khớp phong bì lỗi API). */
export type UiError = { status?: number; code?: string; message: string; retryable?: boolean; field_errors?: Record<string, string> };

export function EmptyState({ title = 'Chưa có dữ liệu', description, action, icon, className }: { title?: ReactNode; description?: ReactNode; action?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-col items-center justify-center gap-2 px-6 py-12 text-center', className)}>
      <div className="mb-1 rounded-full bg-slate-100 p-3 text-muted">{icon ?? <Inbox className="size-6" aria-hidden />}</div>
      <p className="text-[15px] font-semibold text-ink">{title}</p>
      {description && <p className="max-w-md text-[13px] text-muted">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: UiError | Error | null | undefined; onRetry?: () => void; className?: string }) {
  const e = (error ?? { message: 'Lỗi không rõ' }) as UiError;
  if (e.status === 403) return <ForbiddenState message={e.message} className={className} />;
  const offline = e.status === 0 || /network|fetch/i.test(e.message);
  return (
    <div role="alert" className={cx('flex flex-col items-center gap-2 px-6 py-10 text-center', className)}>
      <div className="rounded-full bg-red-50 p-3 text-danger">{offline ? <WifiOff className="size-6" /> : <AlertTriangle className="size-6" />}</div>
      <p className="text-[15px] font-semibold text-ink">{offline ? 'Mất kết nối tới máy chủ' : e.status === 404 ? 'Không tìm thấy trong phạm vi của bạn' : 'Không tải được dữ liệu'}</p>
      <p className="max-w-md text-[13px] text-muted">{e.message}</p>
      {onRetry && (e.retryable !== false || offline) && (
        <Button size="sm" icon={<RefreshCw className="size-4" />} onClick={onRetry}>
          Thử lại
        </Button>
      )}
    </div>
  );
}

export function ForbiddenState({ message, className }: { message?: string; className?: string }) {
  return (
    <div className={cx('flex flex-col items-center gap-2 px-6 py-10 text-center', className)}>
      <div className="rounded-full bg-amber-50 p-3 text-warning"><Lock className="size-6" /></div>
      <p className="text-[15px] font-semibold text-ink">Bạn không có quyền xem mục này</p>
      <p className="max-w-md text-[13px] text-muted">{message ?? 'Liên hệ chủ sở hữu workspace để được cấp quyền.'}</p>
    </div>
  );
}

export function LoadingState({ rows = 5, className }: { rows?: number; className?: string }) {
  return (
    <div className={cx('space-y-3 p-5', className)} aria-busy="true" aria-label="Đang tải">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-10 animate-pulse rounded-input bg-slate-100" style={{ opacity: 1 - i * 0.12 }} />
      ))}
    </div>
  );
}

/** Dữ liệu cũ: hiển thị khi đang dùng bản cache hoặc lần đồng bộ đã lâu. */
export function StaleNotice({ syncedAt, onRefresh, refreshing }: { syncedAt?: string | Date | null; onRefresh?: () => void; refreshing?: boolean }) {
  return (
    <div className="flex items-center gap-2 rounded-input border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-warning">
      <Clock3 className="size-4 shrink-0" />
      <span>Dữ liệu có thể đã cũ{syncedAt ? ` (cập nhật ${formatRelative(syncedAt)})` : ''}.</span>
      {onRefresh && (
        <button type="button" className="ml-auto font-medium underline" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? 'Đang tải…' : 'Tải lại'}
        </button>
      )}
    </div>
  );
}

/** Chức năng chưa triển khai: nói rõ lý do, không có nút giả thành công. */
export function NotImplemented({ title = 'Chưa triển khai', reason, className }: { title?: string; reason: ReactNode; className?: string }) {
  return (
    <div className={cx('flex items-start gap-3 rounded-card border border-dashed border-line bg-slate-50 px-4 py-3 text-[13px] text-muted', className)}>
      <Construction className="mt-0.5 size-4 shrink-0" />
      <div>
        <p className="font-medium text-ink">{title}</p>
        <p>{reason}</p>
      </div>
    </div>
  );
}

export function DemoBadge({ className, label = 'Demo' }: { className?: string; label?: string }) {
  return (
    <span className={cx('inline-flex items-center rounded-md border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[11px] font-semibold text-violet-700', className)} title="Dữ liệu mô phỏng, không phải số liệu thật">
      {label}
    </span>
  );
}

/**
 * Bọc kết quả truy vấn: loading, lỗi, mất quyền, rỗng, có dữ liệu, dữ liệu cũ.
 */
export function QueryState<T>({
  query,
  isEmpty,
  empty,
  loading,
  children,
}: {
  query: { data?: T; error?: unknown; isLoading?: boolean; isPending?: boolean; isFetching?: boolean; isError?: boolean; refetch?: () => unknown; isStale?: boolean; dataUpdatedAt?: number; isRefetchError?: boolean };
  isEmpty?: (d: T) => boolean;
  empty?: ReactNode;
  loading?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending && query.data === undefined) return <>{loading ?? <LoadingState />}</>;
  if (query.isError && query.data === undefined) return <ErrorState error={query.error as UiError} onRetry={() => query.refetch?.()} />;
  const d = query.data as T;
  return (
    <>
      {query.isRefetchError && <div className="px-5 pt-3"><StaleNotice syncedAt={query.dataUpdatedAt ? new Date(query.dataUpdatedAt) : null} onRefresh={() => query.refetch?.()} /></div>}
      {isEmpty && isEmpty(d) ? <>{empty ?? <EmptyState />}</> : children(d)}
    </>
  );
}
