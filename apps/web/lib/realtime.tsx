"use client";
/**
 * Kết nối thời gian thực (SSE /api/v1/stream) dùng chung một kết nối cho cả tab.
 * - Mất mạng: hiện banner, giữ bản nháp; EventSource tự nối lại; khi nối lại phát sự kiện "resync" để trang tải lại theo cursor.
 * - Sự kiện chỉ chứa id; trang tự tải lại dữ liệu qua API (quyền được kiểm tra lại).
 * Dùng: useRealtime(["order.updated"], (e) => ...).
 */
import * as React from "react";

export interface RtEvent {
  type: string;
  data: Record<string, any>;
}

type Handler = (e: RtEvent) => void;

interface RtCtx {
  subscribe(types: string[], fn: Handler): () => void;
  status: "connecting" | "open" | "offline";
}

const Ctx = React.createContext<RtCtx | null>(null);

const KNOWN = [
  "ready", "notification.created", "approval.updated", "badge.changed", "order.updated", "contract.updated", "signature.updated", "schedule.updated",
  "payment_request.updated", "receipt.updated", "allocation.updated", "reconciliation.updated", "exception.updated", "refund.updated", "dispute.updated",
  "reminder.updated", "invoice.updated", "fulfillment.updated", "ai.run_updated", "integration.updated", "report.updated"
];

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const listeners = React.useRef(new Map<string, Set<Handler>>());
  const [status, setStatus] = React.useState<RtCtx["status"]>("connecting");
  const wasOpen = React.useRef(false);

  React.useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const dispatch = (type: string, data: any) => {
      for (const fn of listeners.current.get(type) ?? []) fn({ type, data });
      for (const fn of listeners.current.get("*") ?? []) fn({ type, data });
    };
    const open = () => {
      if (stopped) return;
      es = new EventSource("/api/v1/stream", { withCredentials: true });
      for (const t of KNOWN) {
        es.addEventListener(t, (ev) => {
          let data: any = {};
          try {
            data = JSON.parse((ev as MessageEvent).data);
          } catch {
            data = {};
          }
          if (t === "ready") {
            setStatus("open");
            if (wasOpen.current) dispatch("resync", {});
            wasOpen.current = true;
            return;
          }
          dispatch(t, data);
        });
      }
      es.onerror = () => {
        setStatus(navigator.onLine ? "connecting" : "offline");
        if (es && es.readyState === EventSource.CLOSED) {
          es.close();
          retry = setTimeout(open, 3000);
        }
      };
    };
    open();
    const online = () => {
      setStatus("connecting");
      if (!es || es.readyState === EventSource.CLOSED) open();
    };
    const offline = () => setStatus("offline");
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      es?.close();
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, []);

  const subscribe = React.useCallback((types: string[], fn: Handler) => {
    for (const t of types) {
      if (!listeners.current.has(t)) listeners.current.set(t, new Set());
      listeners.current.get(t)!.add(fn);
    }
    return () => {
      for (const t of types) listeners.current.get(t)?.delete(fn);
    };
  }, []);

  const value = React.useMemo(() => ({ subscribe, status }), [subscribe, status]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Đăng ký sự kiện; handler luôn dùng bản mới nhất (không cần useCallback). "resync" phát khi kết nối lại. */
export function useRealtime(types: string[], handler: Handler) {
  const ctx = React.useContext(Ctx);
  const ref = React.useRef(handler);
  ref.current = handler;
  const key = types.join(",");
  React.useEffect(() => {
    if (!ctx) return;
    return ctx.subscribe(key.split(","), (e) => ref.current(e));
  }, [ctx, key]);
}

export function useRealtimeStatus(): RtCtx["status"] {
  return React.useContext(Ctx)?.status ?? "connecting";
}

/** Trạng thái mạng của trình duyệt (để giữ bản nháp, hiện banner mất mạng). */
export function useOnline(): boolean {
  const [on, setOn] = React.useState(true);
  React.useEffect(() => {
    setOn(navigator.onLine);
    const a = () => setOn(true);
    const b = () => setOn(false);
    window.addEventListener("online", a);
    window.addEventListener("offline", b);
    return () => {
      window.removeEventListener("online", a);
      window.removeEventListener("offline", b);
    };
  }, []);
  return on;
}
