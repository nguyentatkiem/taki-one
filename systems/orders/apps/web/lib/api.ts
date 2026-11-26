"use client";
/**
 * Client gọi API nội bộ /api/v1 (cùng origin, cookie httpOnly).
 * - useApi: tải dữ liệu với trạng thái loading / error / forbidden / stale.
 * - useAction: mutation có Idempotency-Key, chống double-click, trả lỗi tiếng Việt.
 */
import * as React from "react";
import type { PageInfo, ResponseMeta } from "@taki/contracts";
import { useToast } from "@taki/design-system";

export class ApiError extends Error {
  status: number;
  code: string;
  correlationId: string | null;
  requestId: string | null;
  fieldErrors?: Record<string, string>;
  details?: Record<string, unknown>;
  currentVersion?: number;
  constructor(status: number, body: any, requestId: string | null) {
    super(body?.detail ?? body?.title ?? "Có lỗi xảy ra");
    this.status = status;
    this.code = body?.code ?? "INTERNAL";
    this.correlationId = body?.trace_id ?? null;
    this.requestId = body?.request_id ?? requestId;
    this.currentVersion = body?.current_version;
    this.fieldErrors = body?.field_errors;
    this.details = body?.safe_context;
  }
}

export interface ApiResult<T> {
  data: T;
  meta: ResponseMeta;
  page?: PageInfo;
  status: number;
}

function redirectToLogin() {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/login")) return;
  // Cổng khách có phiên và trang đăng nhập riêng, không chuyển về đăng nhập nhân viên
  if (window.location.pathname.startsWith("/portal")) {
    if (!window.location.pathname.startsWith("/portal/login")) window.location.href = "/portal/login";
    return;
  }
  const rt = encodeURIComponent(window.location.pathname + window.location.search);
  window.location.href = `/login?return_to=${rt}`;
}

export async function apiFetch<T>(path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { accept: "application/json", ...(init.headers as Record<string, string>) };
  if (init.body !== undefined && !(init.body instanceof FormData)) headers["content-type"] = "application/json";
  if (init.idempotencyKey) headers["idempotency-key"] = init.idempotencyKey;
  const res = await fetch(path.startsWith("/api/") ? path : `/api/v1${path}`, { ...init, headers, credentials: "same-origin", cache: "no-store" });
  const requestId = res.headers.get("x-request-id");
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 401) {
    // Chỉ phiên hết hạn mới chuyển về đăng nhập; STEP_UP_REQUIRED/MFA_REQUIRED để trang mở hộp xác thực lại
    if (!body?.code || body.code === "AUTH_REQUIRED") redirectToLogin();
    throw new ApiError(401, body, requestId);
  }
  if (!res.ok && res.status !== 207) throw new ApiError(res.status, body, requestId);
  return { data: body?.data, meta: body?.meta, page: body?.page, status: res.status };
}

export const api = {
  get: <T>(path: string) => apiFetch<T>(path, { method: "GET" }),
  post: <T>(path: string, body?: unknown, idempotencyKey?: string) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body ?? {}), idempotencyKey }),
  patch: <T>(path: string, body?: unknown, idempotencyKey?: string) => apiFetch<T>(path, { method: "PATCH", body: JSON.stringify(body ?? {}), idempotencyKey }),
  put: <T>(path: string, body?: unknown, idempotencyKey?: string) => apiFetch<T>(path, { method: "PUT", body: JSON.stringify(body ?? {}), idempotencyKey }),
  del: <T>(path: string, idempotencyKey?: string) => apiFetch<T>(path, { method: "DELETE", idempotencyKey })
};

export function newIdempotencyKey(prefix = "ui"): string {
  const r = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${r}`;
}

export interface UseApiState<T> {
  data: T | null;
  meta: ResponseMeta | null;
  page: PageInfo | undefined;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
}

/** Tải dữ liệu. path = null để tạm dừng. Đổi path (filter, tenant) xoá dữ liệu cũ. */
export function useApi<T>(path: string | null, opts: { pollMs?: number } = {}): UseApiState<T> {
  const [data, setData] = React.useState<T | null>(null);
  const [meta, setMeta] = React.useState<ResponseMeta | null>(null);
  const [page, setPage] = React.useState<PageInfo | undefined>(undefined);
  const [error, setError] = React.useState<ApiError | null>(null);
  const [loading, setLoading] = React.useState<boolean>(Boolean(path));
  const [tick, setTick] = React.useState(0);
  const first = React.useRef(true);
  const lastPath = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!path) {
      setLoading(false);
      return;
    }
    let alive = true;
    const pathChanged = lastPath.current !== path;
    lastPath.current = path;
    if (pathChanged) {
      setLoading(true);
      setData(null);
    }
    api
      .get<T>(path)
      .then((r) => {
        if (!alive) return;
        setData(r.data);
        setMeta(r.meta);
        setPage(r.page);
        setError(null);
      })
      .catch((e: ApiError) => {
        if (!alive) return;
        setError(e);
      })
      .finally(() => {
        if (!alive) return;
        setLoading(false);
        first.current = false;
      });
    return () => {
      alive = false;
    };
  }, [path, tick]);
  React.useEffect(() => {
    if (!opts.pollMs || !path) return;
    const t = setInterval(() => setTick((x) => x + 1), opts.pollMs);
    return () => clearInterval(t);
  }, [opts.pollMs, path]);
  const reload = React.useCallback(() => setTick((x) => x + 1), []);
  return { data, meta, page, error, loading, reload, setData };
}

/**
 * Chạy mutation một lần: khoá nút khi đang gửi (chống double-click), dùng chung một Idempotency-Key
 * cho cả lần bấm lặp, trả về lỗi có mã để UI hiển thị.
 */
export function useAction<A extends unknown[], R>(fn: (key: string, ...args: A) => Promise<R>, opts: { silent?: boolean } = {}) {
  const toast = useToast();
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const inflight = React.useRef<Promise<R> | null>(null);
  const run = React.useCallback(
    async (...args: A): Promise<R | null> => {
      if (inflight.current) return inflight.current;
      setPending(true);
      setError(null);
      const key = newIdempotencyKey();
      const p = fn(key, ...args);
      inflight.current = p;
      try {
        return await p;
      } catch (e) {
        const err = e as ApiError;
        setError(err);
        // Báo lỗi ngay (state error chỉ có ở lần render sau nên không dựa vào nó để toast)
        if (!opts.silent && err?.status !== 401) toast.push({ tone: "danger", title: err?.message ?? "Thao tác không thành công", detail: [err?.code && `Mã ${err.code}`, err?.requestId && `Yêu cầu ${err.requestId}`].filter(Boolean).join(" · ") || undefined });
        return null;
      } finally {
        inflight.current = null;
        setPending(false);
      }
    },
    [fn, opts.silent, toast]
  );
  return { run, pending, error, setError };
}

/** Bộ lọc lưu trên URL (giữ khi quay lại, chia sẻ được). */
export function useUrlState(defaults: Record<string, string>): [Record<string, string>, (patch: Record<string, string | null>) => void] {
  const [state, setState] = React.useState<Record<string, string>>(() => {
    if (typeof window === "undefined") return defaults;
    const sp = new URLSearchParams(window.location.search);
    const out = { ...defaults };
    for (const k of Object.keys(defaults)) {
      const v = sp.get(k);
      if (v !== null) out[k] = v;
    }
    return out;
  });
  // Chuyển trang bằng Link có thể render trước khi URL đổi: đọc lại URL sau khi gắn và khi người dùng bấm quay lại/tiến tới
  React.useEffect(() => {
    const sync = () => {
      const sp = new URLSearchParams(window.location.search);
      setState((s) => {
        const next = { ...s };
        let changed = false;
        for (const k of Object.keys(defaults)) {
          const v = sp.get(k) ?? defaults[k];
          if (next[k] !== v) { next[k] = v; changed = true; }
        }
        return changed ? next : s;
      });
    };
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const update = React.useCallback((patch: Record<string, string | null>) => {
    // Cập nhật state bằng hàm thuần; ghi URL ở ngoài hàm cập nhật (Next.js theo dõi history: gọi trong lúc render sẽ lỗi)
    setState((s) => {
      const next = { ...s };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "") {
          // Xoá khỏi URL nhưng giữ giá trị mặc định trong state (không thành undefined)
          if (k in defaults) next[k] = defaults[k];
          else delete next[k];
        } else next[k] = v;
      }
      return next;
    });
    const sp = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") sp.delete(k);
      else sp.set(k, v);
    }
    const q = sp.toString();
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${q ? `?${q}` : ""}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return [state, update];
}

export function qs(params: Record<string, string | number | null | undefined | boolean>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
}
