import type { ApiErrorBody, ApiMeta } from '@tva/contracts';
import { keepPreviousData, QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';

/** Lỗi API có mã, thông điệp tiếng Việt, lỗi từng trường và cờ thử lại. */
export class ApiError extends Error {
  status: number;
  code: string;
  field_errors?: Record<string, string>;
  retryable: boolean;
  details?: any;
  request_id?: string;
  constructor(status: number, body: Partial<ApiErrorBody> | null, fallback = 'Lỗi không rõ') {
    super(body?.error?.message ?? fallback);
    this.status = status;
    this.code = body?.error?.code ?? (status === 0 ? 'network' : 'internal');
    this.field_errors = body?.error?.field_errors;
    this.retryable = body?.error?.retryable ?? (status === 0 || status >= 500);
    this.details = body?.error?.details;
    this.request_id = body?.request_id;
  }
}

export type Envelope<T> = { data: T; meta: ApiMeta };

type Opts = { method?: string; body?: unknown; idempotencyKey?: string; signal?: AbortSignal; form?: FormData };

export async function request<T = any>(path: string, opts: Opts = {}): Promise<Envelope<T>> {
  const url = path.startsWith('/api/') ? path : `/api/v1${path}`;
  const headers: Record<string, string> = { 'x-tva-client': 'web' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? (opts.body !== undefined || opts.form ? 'POST' : 'GET'),
      credentials: 'same-origin',
      headers,
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, null, 'Không kết nối được máy chủ. Nội dung bạn đã nhập vẫn được giữ nguyên.');
  }
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    if (res.status === 401 && !url.endsWith('/auth/login') && !url.endsWith('/me')) {
      window.dispatchEvent(new CustomEvent('tva:unauthenticated'));
    }
    throw new ApiError(res.status, json);
  }
  return json as Envelope<T>;
}

export const api = {
  get: <T = any>(p: string, signal?: AbortSignal) => request<T>(p, { signal }).then((r) => r.data),
  getEnv: <T = any>(p: string, signal?: AbortSignal) => request<T>(p, { signal }),
  post: <T = any>(p: string, body?: unknown, idempotencyKey?: string) => request<T>(p, { method: 'POST', body: body ?? {}, idempotencyKey }).then((r) => r.data),
  put: <T = any>(p: string, body?: unknown) => request<T>(p, { method: 'PUT', body: body ?? {} }).then((r) => r.data),
  patch: <T = any>(p: string, body?: unknown) => request<T>(p, { method: 'PATCH', body: body ?? {} }).then((r) => r.data),
  del: <T = any>(p: string) => request<T>(p, { method: 'DELETE' }).then((r) => r.data),
  upload: <T = any>(p: string, form: FormData) => request<T>(p, { method: 'POST', form }).then((r) => r.data),
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (count, err) => (err instanceof ApiError ? err.retryable && count < 2 : count < 2),
      retryDelay: (n) => Math.min(8000, 800 * 2 ** n) + Math.random() * 300,
      refetchOnWindowFocus: false,
    },
  },
});

/** Truy vấn có giữ dữ liệu cũ khi đổi bộ lọc. */
export function useApi<T = any>(key: QueryKey, path: string | null, opts: { refetchInterval?: number | false | ((d: T | undefined) => number | false); enabled?: boolean } = {}) {
  return useQuery<T, ApiError>({
    queryKey: key,
    queryFn: ({ signal }) => api.get<T>(path!, signal),
    enabled: !!path && opts.enabled !== false,
    placeholderData: keepPreviousData,
    refetchInterval: typeof opts.refetchInterval === 'function' ? (q) => (opts.refetchInterval as any)(q.state.data) : opts.refetchInterval,
  });
}

/** Danh sách phân trang cursor (limit mặc định 25, tối đa 100). */
export function useApiList<T = any>(key: QueryKey, path: string | null, opts: { enabled?: boolean; refetchInterval?: number | false } = {}) {
  return useInfiniteQuery<Envelope<T[]>, ApiError>({
    queryKey: key,
    enabled: !!path && opts.enabled !== false,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const sep = path!.includes('?') ? '&' : '?';
      return request<T[]>(pageParam ? `${path}${sep}cursor=${encodeURIComponent(String(pageParam))}` : path!, { signal });
    },
    getNextPageParam: (last) => last.meta?.next_cursor ?? null,
    placeholderData: keepPreviousData,
    refetchInterval: opts.refetchInterval,
  });
}

export function flatPages<T>(data: { pages: Envelope<T[]>[] } | undefined): T[] | undefined {
  return data?.pages.flatMap((p) => p.data);
}

/** Mutation có huỷ cache liên quan sau khi thành công. */
export function useApiMutation<TVars = any, TRes = any>(fn: (v: TVars) => Promise<TRes>, invalidate: QueryKey[] = []) {
  const qc = useQueryClient();
  return useMutation<TRes, ApiError, TVars>({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of invalidate) qc.invalidateQueries({ queryKey: k });
    },
  });
}

export function newIdempotencyKey(prefix = 'k') {
  return `${prefix}-${crypto.randomUUID()}`;
}

/** Thông điệp lỗi kèm lỗi từng trường (dùng cho toast). */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const fe = e.field_errors ? Object.entries(e.field_errors).map(([k, v]) => `${k}: ${v}`).join('; ') : '';
    return fe ? `${e.message} (${fe})` : e.message;
  }
  return (e as Error)?.message ?? 'Lỗi không rõ';
}
