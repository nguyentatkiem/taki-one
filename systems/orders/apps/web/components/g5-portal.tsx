"use client";
/**
 * Cổng khách (G5): client API riêng (/api/v1/portal/*, cookie "taki_portal_sid"), phiên khách, khung trang riêng (không dùng AppShell,
 * không lộ menu nội bộ), xác thực tăng cường cho tài liệu nhạy cảm, nút mở tài liệu bằng link ký ngắn hạn, hộp gửi yêu cầu hỗ trợ.
 * Hết phiên → chuyển /portal/login (không chuyển về trang đăng nhập nhân viên).
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, Lock, LogOut, ShieldCheck } from "lucide-react";
import { Button, Field, Input, Modal, Select, Textarea, cn, useToast } from "@taki/design-system";
import { initials } from "@taki/domain";
import { ApiError, newIdempotencyKey } from "@/lib/api";

// ---------------------------------------------------------------- Kiểu dữ liệu

export interface PortalMe {
  user: { id: string; display_name: string; email_masked: string | null };
  customer: { name: string };
  tenant: { short_name: string; is_demo: boolean };
  session: { expires_at: string; step_up_valid_until: string | null };
  order_count: number;
  today: string;
  scope_note: string;
}

export interface PortalDoc { id: string; kind: string; label: string; file_name: string; sensitive: boolean; is_simulated: boolean }

export interface PortalOrderSummary {
  id: string;
  code: string;
  customer_name: string;
  seller: string;
  currency: string;
  relations: { key: string; label: string }[];
  scopes: string[];
  obligation: string;
  paid: string;
  remaining: string;
  payment_status: string;
  payment_label: string;
  contract: { id: string; code: string; kind: string; version: number | null; label: string; shared: boolean; sign_deadline: string | null; document_id: string | null } | null;
  next_group: { label: string; remaining: string; due_date: string | null; overdue_days: number | null; status_label: string; payment_request_id: string | null } | null;
  support: { name: string | null; title: string | null; channel: string } | null;
}

// ---------------------------------------------------------------- Gọi API cổng khách

function toLogin() {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/portal/login")) return;
  window.location.href = `/portal/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
}

export async function portalFetch<T>(path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<{ data: T; status: number }> {
  const headers: Record<string, string> = { accept: "application/json", ...(init.headers as Record<string, string>) };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.idempotencyKey) headers["idempotency-key"] = init.idempotencyKey;
  const res = await fetch(`/api/v1/portal${path}`, { ...init, headers, credentials: "same-origin", cache: "no-store" });
  const requestId = res.headers.get("x-request-id");
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 401 && (!body?.code || body.code === "AUTH_REQUIRED") && !path.startsWith("/auth/")) toLogin();
  if (!res.ok) throw new ApiError(res.status, body, requestId);
  return { data: body?.data, status: res.status };
}

export const portalApi = {
  get: <T,>(path: string) => portalFetch<T>(path, { method: "GET" }),
  post: <T,>(path: string, body?: unknown, idempotencyKey?: string) => portalFetch<T>(path, { method: "POST", body: JSON.stringify(body ?? {}), idempotencyKey })
};

export interface PortalState<T> { data: T | null; error: ApiError | null; loading: boolean; reload: () => void }

export function usePortalApi<T>(path: string | null): PortalState<T> {
  const [data, setData] = React.useState<T | null>(null);
  const [error, setError] = React.useState<ApiError | null>(null);
  const [loading, setLoading] = React.useState(Boolean(path));
  const [tick, setTick] = React.useState(0);
  const last = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!path) return setLoading(false);
    let alive = true;
    if (last.current !== path) {
      setData(null);
      setLoading(true);
      last.current = path;
    }
    portalApi
      .get<T>(path)
      .then((r) => { if (alive) { setData(r.data); setError(null); } })
      .catch((e: ApiError) => { if (alive) setError(e); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [path, tick]);
  return { data, error, loading, reload: React.useCallback(() => setTick((x) => x + 1), []) };
}

/** Thao tác ghi của khách: Idempotency-Key dùng chung cho lần bấm lặp, không tự gửi lại khi lỗi mạng. */
export function usePortalAction<A extends unknown[], R>(fn: (key: string, ...args: A) => Promise<R>, opts: { silent?: boolean } = {}) {
  const toast = useToast();
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const inflight = React.useRef<Promise<R> | null>(null);
  const run = React.useCallback(async (...args: A): Promise<R | null> => {
    if (inflight.current) return inflight.current;
    setPending(true);
    setError(null);
    const p = fn(newIdempotencyKey("portal"), ...args);
    inflight.current = p;
    try {
      return await p;
    } catch (e) {
      const err = e as ApiError;
      setError(err);
      if (!opts.silent && err?.status !== 401) toast.push({ tone: "danger", title: err?.message ?? "Thao tác không thành công", detail: err?.requestId ? `Mã yêu cầu ${err.requestId}` : undefined });
      return null;
    } finally {
      inflight.current = null;
      setPending(false);
    }
  }, [fn, opts.silent, toast]);
  return { run, pending, error, setError };
}

// ---------------------------------------------------------------- Phiên khách

interface PortalCtxValue { me: PortalMe | null; loading: boolean; reload: () => void }
const Ctx = React.createContext<PortalCtxValue>({ me: null, loading: true, reload: () => undefined });

export function PortalProvider({ children }: { children: React.ReactNode }) {
  const path = usePathname() ?? "";
  const anonymous = path.startsWith("/portal/login");
  const s = usePortalApi<PortalMe>(anonymous ? null : "/me");
  const value = React.useMemo(() => ({ me: s.data, loading: s.loading, reload: s.reload }), [s.data, s.loading, s.reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePortal() {
  return React.useContext(Ctx);
}

// ---------------------------------------------------------------- Khung trang

/**
 * Điện thoại (< 768px) trong cổng khách: chữ ≥ 16px, vùng chạm ≥ 44px (M37). Gốc rem của app là 14px nên chỉ trong phạm vi cổng
 * khách (lớp g5-portal trên <html>, áp cả hộp thoại render ở body) mới nâng gốc lên 16px và đặt sàn cỡ chữ cho các lớp nhỏ.
 */
const PORTAL_MOBILE_CSS = `@media (max-width: 767px) {
  html.g5-portal { font-size: 16px; }
  html.g5-portal .text-xs, html.g5-portal .text-sm, html.g5-portal .text-\\[13px\\], html.g5-portal .text-\\[14px\\], html.g5-portal .text-\\[15px\\] { font-size: 16px; line-height: 1.45; }
  html.g5-portal button, html.g5-portal input:not([type=checkbox]):not([type=radio]), html.g5-portal select, html.g5-portal [role=button] { min-height: 44px; }
  html.g5-portal .rounded-full.whitespace-nowrap { white-space: normal; text-align: left; }
}`;

export function PortalFrame({ children }: { children: React.ReactNode }) {
  const path = usePathname() ?? "";
  const { me } = usePortal();
  React.useEffect(() => {
    document.documentElement.classList.add("g5-portal");
    return () => document.documentElement.classList.remove("g5-portal");
  }, []);
  const anonymous = path.startsWith("/portal/login");
  const pay = path.startsWith("/portal/pay");
  const [leaving, setLeaving] = React.useState(false);
  const logout = async () => {
    setLeaving(true);
    try {
      await portalApi.post("/auth/logout", {});
    } catch {
      // vẫn chuyển về trang đăng nhập
    }
    window.location.href = "/portal/login";
  };
  return (
    <div className="flex min-h-screen flex-col bg-bg text-base md:text-[15px]">
      <style>{PORTAL_MOBILE_CSS}</style>
      <a href="#portal-main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">Bỏ qua tới nội dung</a>
      <header className="border-b border-border bg-surface md:border-0 md:bg-transparent">
        <div className="mx-auto flex max-w-[1240px] items-center justify-between gap-3 px-4 py-3 md:px-8 md:pb-2 md:pt-10">
          <Link href={anonymous ? "/portal/login" : "/portal"} className="flex min-h-[44px] items-baseline gap-3 md:block" aria-label="TAKI, về hồ sơ của tôi">
            <span className="block text-[30px] font-extrabold leading-none tracking-tight text-primary md:text-[38px]">TAKI</span>
            <span className="text-[13px] font-bold uppercase tracking-wide text-navy md:mt-2.5 md:block md:text-xs md:text-muted">
              <span className="md:hidden">{pay ? "Thanh toán" : "Hồ sơ"}</span>
              <span className="hidden md:inline">{pay ? "Cổng thanh toán khách hàng" : "Hồ sơ giao dịch của bạn"}</span>
            </span>
          </Link>
          <div className="flex items-center gap-2 md:gap-3">
            {me?.tenant.is_demo || anonymous ? <span className="hidden rounded-md bg-primary-soft px-3 py-1.5 text-xs font-bold tracking-wide text-primary sm:inline">{pay ? "BẢN MÔ PHỎNG" : "DỮ LIỆU MÔ PHỎNG"}</span> : null}
            {me ? (
              <>
                <span className="hidden text-right text-sm lg:block">
                  <span className="block font-semibold text-navy">{me.user.display_name}</span>
                  <span className="block text-xs text-muted">{me.customer.name}</span>
                </span>
                <span aria-hidden className="grid h-11 w-11 place-items-center rounded-full bg-primary-soft text-sm font-bold text-primary md:h-12 md:w-12" title={me.customer.name}>{initials(me.customer.name.replace(/^Công ty\s+/i, ""))}</span>
                <Button variant="ghost" onClick={logout} loading={leaving} icon={<LogOut className="h-4 w-4" />} className="h-11 px-3" aria-label="Đăng xuất khỏi cổng khách">
                  <span className="hidden sm:inline">Đăng xuất</span>
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </header>
      <main id="portal-main" className="mx-auto w-full max-w-[1240px] flex-1 px-4 pb-10 pt-5 md:px-8 md:pt-6">{children}</main>
      <footer className="mx-auto w-full max-w-[1240px] px-4 pb-8 text-sm text-muted md:px-8">
        <p>Phạm vi khách hàng · Không hiển thị dữ liệu nội bộ hoặc hồ sơ khách khác.{me?.tenant.is_demo || anonymous ? " Cổng khách · Không có giao dịch thật." : ""}</p>
      </footer>
    </div>
  );
}

/** Trạng thái tải chung cho trang cổng khách (không lộ chi tiết; 404 giống hệt cho mọi hồ sơ không thuộc bạn). */
export function PortalApiState<T>({ state, children }: { state: PortalState<T>; children: (d: T) => React.ReactNode }) {
  if (state.error) {
    const notFound = state.error.status === 404;
    return (
      <div role="alert" className="rounded-xl border border-border bg-surface p-6 text-navy shadow-card">
        <p className="text-lg font-bold">{notFound ? "Không tìm thấy hồ sơ trong phạm vi của bạn" : "Chưa tải được dữ liệu"}</p>
        <p className="mt-1 text-muted">{notFound ? "Đường dẫn không đúng hoặc hồ sơ không được chia sẻ với bạn." : state.error.message}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {notFound ? <Link href="/portal" className="inline-flex min-h-[44px] items-center rounded-md bg-primary px-4 font-semibold text-white">Về hồ sơ của tôi</Link> : <Button size="lg" onClick={state.reload}>Thử lại</Button>}
        </div>
        {state.error.requestId ? <p className="mt-3 text-xs text-muted">Mã yêu cầu {state.error.requestId}</p> : null}
      </div>
    );
  }
  if (state.loading || state.data === null) {
    return (
      <div role="status" aria-live="polite" className="space-y-3 rounded-xl border border-border bg-surface p-6">
        <span className="sr-only">Đang tải hồ sơ</span>
        {[0, 1, 2, 3].map((i) => <div key={i} className={cn("h-5 animate-pulse rounded bg-subtle", i % 2 ? "w-2/3" : "w-full")} />)}
      </div>
    );
  }
  return <>{children(state.data)}</>;
}

// ---------------------------------------------------------------- Xác thực tăng cường + mở tài liệu

export function PortalStepUpDialog({ open, onClose, onVerified, demo }: { open: boolean; onClose: () => void; onVerified: () => void; demo: boolean }) {
  const [code, setCode] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  React.useEffect(() => { if (open) { setCode(""); setErr(null); } }, [open]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setErr(null);
    try {
      await portalApi.post("/auth/step-up", { code: code.trim() });
      onVerified();
      onClose();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Xác thực để mở tài liệu hợp đồng" size="sm">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-muted">Tài liệu hợp đồng là tài liệu nhạy cảm. Nhập mã xác thực để mở trong 10 phút.{demo ? " Bản demo: nhập mã 246810." : ""}</p>
        <Field label="Mã xác thực" htmlFor="portal-step-up" error={err}>
          <Input id="portal-step-up" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} invalid={Boolean(err)} className="h-12 text-base" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" size="lg" onClick={onClose}>Huỷ</Button>
          <Button type="submit" size="lg" variant="primary" loading={pending} icon={<ShieldCheck className="h-4 w-4" />}>Xác thực</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Mở tài liệu qua link ký 5 phút (kiểm tra quyền lại khi tải). Tài liệu nhạy cảm yêu cầu xác thực tăng cường. */
export function useOpenPortalDoc() {
  const toast = useToast();
  const { me, reload } = usePortal();
  const [stepUp, setStepUp] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [fallback, setFallback] = React.useState<{ url: string; name: string } | null>(null);
  const pendingDoc = React.useRef<string | null>(null);
  const open = React.useCallback(async (docId: string) => {
    setBusy(docId);
    const w = window.open("", "_blank");
    try {
      const r = await portalApi.get<{ url: string; file_name: string }>(`/documents/${encodeURIComponent(docId)}/link`);
      if (w) {
        w.opener = null;
        w.location.href = r.data.url;
      } else setFallback({ url: r.data.url, name: r.data.file_name });
    } catch (e) {
      w?.close();
      const err = e as ApiError;
      if (err.code === "STEP_UP_REQUIRED") {
        pendingDoc.current = docId;
        setStepUp(true);
      } else toast.push({ tone: "danger", title: err.message ?? "Không mở được tài liệu" });
    } finally {
      setBusy(null);
    }
  }, [toast]);
  const dialog = (
    <>
      <PortalStepUpDialog open={stepUp} onClose={() => setStepUp(false)} demo={Boolean(me?.tenant.is_demo)} onVerified={() => { reload(); const d = pendingDoc.current; pendingDoc.current = null; if (d) void open(d); }} />
      <Modal open={Boolean(fallback)} onClose={() => setFallback(null)} title="Tài liệu sẵn sàng" size="sm">
        <p className="text-muted">Trình duyệt chặn cửa sổ mới. Bấm để mở tài liệu (link hết hạn sau 5 phút).</p>
        {fallback ? <a href={fallback.url} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-md bg-primary px-4 font-semibold text-white"><FileText className="h-4 w-4" aria-hidden />Mở {fallback.name}</a> : null}
      </Modal>
    </>
  );
  return { open, busy, dialog };
}

export function DocChip({ doc, onOpen, busy }: { doc: Pick<PortalDoc, "id" | "label" | "sensitive" | "is_simulated">; onOpen: (id: string) => void; busy?: boolean }) {
  return (
    <button type="button" onClick={() => onOpen(doc.id)} disabled={busy} className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-primary-soft px-3 text-left text-sm font-semibold text-primary hover:bg-primary/15 disabled:opacity-60 md:min-h-[36px]">
      {doc.sensitive ? <Lock className="h-4 w-4 shrink-0" aria-label="Cần xác thực" /> : <FileText className="h-4 w-4 shrink-0" aria-hidden />}
      <span>{doc.label}</span>
    </button>
  );
}

// ---------------------------------------------------------------- Yêu cầu hỗ trợ

export function SupportDialog({ open, onClose, orders, defaultOrderId, onSent }: { open: boolean; onClose: () => void; orders: { id: string; code: string }[]; defaultOrderId?: string; onSent?: () => void }) {
  const toast = useToast();
  const [orderId, setOrderId] = React.useState(defaultOrderId ?? orders[0]?.id ?? "");
  const [subject, setSubject] = React.useState("");
  const [body, setBody] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setOrderId(defaultOrderId ?? orders[0]?.id ?? "");
      setSubject("");
      setBody("");
    }
  }, [open, defaultOrderId, orders]);
  const act = usePortalAction(async (key) => portalApi.post<{ id: string }>("/support", { order_id: orderId, subject: subject.trim(), body: body.trim() }, key), { silent: true });
  const fe = act.error?.fieldErrors ?? {};
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await act.run();
    if (r) {
      toast.push({ tone: "success", title: "Đã gửi yêu cầu hỗ trợ", detail: "Đầu mối phụ trách sẽ phản hồi trong giờ làm việc." });
      onSent?.();
      onClose();
    }
  };
  const blocked = subject.trim().length < 3 ? "Nhập tiêu đề tối thiểu 3 ký tự" : body.trim().length < 5 ? "Nhập nội dung tối thiểu 5 ký tự" : !orderId ? "Chọn đơn hàng" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo yêu cầu hỗ trợ" size="md">
      <form onSubmit={submit} className="space-y-4">
        {orders.length > 1 ? (
          <Field label="Đơn hàng" htmlFor="sup-order" required>
            <Select id="sup-order" value={orderId} onChange={(e) => setOrderId(e.target.value)} className="h-12 text-base">
              {orders.map((o) => <option key={o.id} value={o.id}>{o.code}</option>)}
            </Select>
          </Field>
        ) : null}
        <Field label="Tiêu đề" htmlFor="sup-subject" required error={fe.subject}>
          <Input id="sup-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} className="h-12 text-base" />
        </Field>
        <Field label="Nội dung" htmlFor="sup-body" required error={fe.body} hint="Không gửi mật khẩu, mã OTP hay số thẻ qua kênh này.">
          <Textarea id="sup-body" rows={5} value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} className="text-base" />
        </Field>
        {act.error && !Object.keys(fe).length ? <p role="alert" className="text-sm text-danger">{act.error.message}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" size="lg" onClick={onClose}>Huỷ</Button>
          <Button type="submit" size="lg" variant="primary" loading={act.pending} disabledReason={blocked}>Gửi yêu cầu</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Chip hành động như ảnh M28 (nền xanh nhạt, chữ xanh); vùng chạm 44px trên điện thoại. */
export function ActionChip({ href, onClick, children, disabledReason }: { href?: string; onClick?: () => void; children: React.ReactNode; disabledReason?: string | null }) {
  const cls = "inline-flex min-h-[44px] items-center rounded-md bg-primary-soft px-3 text-sm font-semibold text-primary hover:bg-primary/15 md:min-h-[32px] md:px-2.5 md:text-[13px]";
  if (disabledReason) return <span className={cn(cls, "cursor-not-allowed opacity-60")} title={disabledReason} aria-disabled>{children}</span>;
  if (href) return <Link href={href} className={cls}>{children}</Link>;
  return <button type="button" onClick={onClick} className={cls}>{children}</button>;
}
