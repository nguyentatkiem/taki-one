import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useBlocker, useSearchParams } from 'react-router';

/**
 * Bộ lọc lưu trên URL (đặc tả mục 02): không mất khi quay lại danh sách.
 * Bộ lọc toàn cục: brand, channel, period. Bộ lọc trang dùng khoá riêng.
 */
export const GLOBAL_KEYS = ['brand', 'channel', 'period'] as const;

export function useUrlState<T extends Record<string, string>>(defaults: T) {
  const [sp, setSp] = useSearchParams();
  const state = useMemo(() => {
    const out: Record<string, string> = { ...defaults };
    for (const k of Object.keys(defaults)) {
      const v = sp.get(k);
      if (v != null) out[k] = v;
    }
    return out as T;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp]);
  const set = useCallback(
    (patch: Partial<T>) => {
      setSp(
        (prev) => {
          const n = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v == null || v === '' || v === (defaults as any)[k]) n.delete(k);
            else n.set(k, String(v));
          }
          n.delete('cursor');
          return n;
        },
        { replace: true },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setSp],
  );
  return [state, set] as const;
}

/** Bộ lọc toàn cục hiện hành, dùng để ghép vào query API. */
export function useGlobalFilters() {
  const [sp] = useSearchParams();
  const brand = sp.get('brand') ?? '';
  const channel = sp.get('channel') ?? '';
  const period = sp.get('period') ?? '7d';
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (brand) p.set('brand_id', brand);
    if (channel) p.set('channel_id', channel);
    if (period) p.set('period', period);
    return p.toString();
  }, [brand, channel, period]);
  return { brand, channel, period, qs };
}

/** Giữ bộ lọc toàn cục khi chuyển trang. */
export function useKeepGlobal() {
  const [sp] = useSearchParams();
  return useCallback(
    (to: string) => {
      const [path, query = ''] = to.split('?');
      const n = new URLSearchParams(query);
      for (const k of GLOBAL_KEYS) {
        const v = sp.get(k);
        if (v && !n.has(k)) n.set(k, v);
      }
      const s = n.toString();
      return s ? `${path}?${s}` : path;
    },
    [sp],
  );
}

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/*
 * Cảnh báo chưa lưu khi rời trang hoặc đóng tab.
 * React Router chỉ cho một blocker mỗi lúc, nên các form chỉ đăng ký trạng thái "chưa lưu" vào sổ chung;
 * một bộ chặn duy nhất (UnsavedChangesGuard, đặt trong AppShell) hỏi xác nhận khi chuyển trang.
 */
const dirtyForms = new Map<symbol, string>();

export function useUnsavedChanges(dirty: boolean, message = 'Bạn có thay đổi chưa lưu. Rời trang sẽ mất các thay đổi này.') {
  const id = useRef<symbol>(Symbol('form')).current;
  useEffect(() => {
    if (dirty) dirtyForms.set(id, message);
    else dirtyForms.delete(id);
    return () => {
      dirtyForms.delete(id);
    };
  }, [dirty, message, id]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
}

export function UnsavedChangesGuard() {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirtyForms.size > 0 && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    const msg = [...dirtyForms.values()][0] ?? 'Bạn có thay đổi chưa lưu.';
    if (window.confirm(msg)) {
      dirtyForms.clear();
      blocker.proceed();
    } else blocker.reset();
  }, [blocker]);
  return null;
}
