"use client";
/**
 * Tiện ích giao diện dùng chung của nhóm G7 (M29-M32, M40).
 * - g7Api: gọi API có Idempotency-Key; lỗi 401 STEP_UP_REQUIRED KHÔNG chuyển về trang đăng nhập (chỉ AUTH_REQUIRED mới chuyển),
 *   để mở hộp thoại xác thực lại rồi thử lại đúng thao tác.
 * - useMutate: chạy thao tác ghi, chống bấm lặp, xác thực lại khi cần, báo lỗi có mã; 409 gọi onConflict để tải lại (không ghi đè).
 * - Đồng hồ máy chủ: thời hạn xác thực lại so với giờ máy chủ (bản demo neo giờ), không so với giờ máy người dùng.
 */
import * as React from "react";
import { Bot, Brain, CalendarClock, ClipboardList, FileBarChart2, Headset, LineChart, Megaphone, MessagesSquare, Sparkles, Users } from "lucide-react";
import { useToast } from "@taki/design-system";
import { ApiError, newIdempotencyKey } from "@/lib/api";
import { useSession } from "@/lib/session";
import { StepUpDialog } from "@/components/common";

export async function g7Api<T = any>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown, key?: string): Promise<{ data: T; meta: any; page?: any; status: number }> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined && method !== "GET" && method !== "DELETE") headers["content-type"] = "application/json";
  if (key) headers["idempotency-key"] = key;
  const res = await fetch(path.startsWith("/api/") ? path : `/api/v1${path}`, { method, headers, body: body !== undefined && method !== "GET" && method !== "DELETE" ? JSON.stringify(body) : undefined, credentials: "same-origin", cache: "no-store" });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok) {
    if (res.status === 401 && json?.code !== "STEP_UP_REQUIRED" && typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
      window.location.href = `/login?return_to=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    }
    throw new ApiError(res.status, json, res.headers.get("x-request-id"));
  }
  return { data: json?.data, meta: json?.meta, page: json?.page, status: res.status };
}

/** Giờ máy chủ ước lượng (bản demo neo đồng hồ khác giờ máy). */
export function useServerNow(): () => number {
  const { session } = useSession();
  const offset = React.useMemo(() => (session?.now ? Date.parse(session.now) - Date.now() : 0), [session?.now]);
  return React.useCallback(() => Date.now() + offset, [offset]);
}

export interface MutateOpts {
  success?: string;
  onConflict?: () => void;
  /** Trả true để tự xử lý lỗi (không hiện toast). */
  handle?: (e: ApiError) => boolean;
}

export function useMutate() {
  const toast = useToast();
  const { session, reload } = useSession();
  const serverNow = useServerNow();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [stepOpen, setStepOpen] = React.useState(false);
  const retry = React.useRef<(() => void) | null>(null);
  const inflight = React.useRef(new Set<string>());

  const run = React.useCallback(
    async function run<R>(tag: string, fn: (key: string) => Promise<R>, opts: MutateOpts = {}, needStepUp = false): Promise<R | null> {
      if (inflight.current.has(tag)) return null;
      const stepValid = Boolean(session?.current?.step_up_valid_until && Date.parse(session.current.step_up_valid_until) > serverNow() + 15_000);
      if (needStepUp && !stepValid) {
        retry.current = () => { void run(tag, fn, opts, false); };
        setStepOpen(true);
        return null;
      }
      inflight.current.add(tag);
      setBusy(tag);
      try {
        const r = await fn(newIdempotencyKey("g7"));
        if (opts.success) toast.push({ tone: "success", title: opts.success });
        return r;
      } catch (e) {
        const err = e as ApiError;
        if (err?.code === "STEP_UP_REQUIRED") {
          retry.current = () => { void run(tag, fn, opts, false); };
          setStepOpen(true);
          return null;
        }
        if (opts.handle?.(err)) return null;
        if (err?.code === "VERSION_CONFLICT" || err?.code === "CARD_STALE" || err?.code === "ALREADY_DECIDED") opts.onConflict?.();
        if (err?.status !== 401) {
          const conflict = err?.code === "VERSION_CONFLICT";
          toast.push({ tone: conflict ? "warning" : "danger", title: conflict ? `${err.message}. Đã tải lại dữ liệu mới nhất, vui lòng kiểm tra rồi thao tác lại.` : err?.message ?? "Thao tác không thành công", detail: [err?.code && `Mã ${err.code}`, err?.requestId && `Yêu cầu ${err.requestId}`].filter(Boolean).join(" · ") || undefined });
        }
        return null;
      } finally {
        inflight.current.delete(tag);
        setBusy(null);
      }
    },
    [toast, session, serverNow]
  );

  const dialog = (
    <StepUpDialog
      open={stepOpen}
      onClose={() => { setStepOpen(false); retry.current = null; }}
      onVerified={() => {
        reload();
        const r = retry.current;
        retry.current = null;
        setTimeout(() => r?.(), 50);
      }}
    />
  );
  return { run, busy, dialog };
}

export function vnd(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "Chưa đủ dữ liệu";
  return `${Math.round(n).toLocaleString("vi-VN")} đ`;
}

export function pctOf(r: number | null | undefined, digits = 0): string {
  if (r === null || r === undefined || Number.isNaN(r)) return "Chưa đủ dữ liệu";
  return `${(r * 100).toLocaleString("vi-VN", { maximumFractionDigits: digits })}%`;
}

export function signedPct(r: number | null | undefined): string {
  if (r === null || r === undefined) return "Chưa có tháng trước để so sánh";
  const v = Math.round(r * 100);
  return `${v > 0 ? "+" : ""}${v}%`;
}

const AGENT_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  conversation: MessagesSquare,
  task: ClipboardList,
  knowledge: Brain,
  meeting: CalendarClock,
  performance: LineChart,
  report: FileBarChart2,
  hr: Users,
  marketing: Megaphone,
  it: Headset,
  assistant: Sparkles
};

export function AgentIcon({ k, className }: { k: string; className?: string }) {
  const Icon = AGENT_ICONS[k] ?? Bot;
  return <Icon className={className ?? "h-5 w-5"} aria-hidden />;
}

export function durationText(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} giây`;
  const m = s / 60;
  if (m < 60) return `${m.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} phút`;
  return `${(m / 60).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} giờ`;
}

export function minutesText(min: number | null | undefined): string {
  if (min === null || min === undefined) return "Chưa đo";
  if (min < 1) return `${Math.round(min * 60).toLocaleString("vi-VN")} giây`;
  if (min < 60) return `${min.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} phút`;
  return `${(min / 60).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} giờ`;
}
