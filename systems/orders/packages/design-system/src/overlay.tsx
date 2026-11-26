"use client";
/** Modal, Drawer, ConfirmDialog, Toast: focus trap, Escape, trả focus về nút mở (T61). */
import * as React from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, Info, X, XCircle, AlertTriangle } from "lucide-react";
import { Button, cn } from "./core";

function useFocusTrap(open: boolean, onClose: () => void) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const focusables = () => (el ? Array.from(el.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),textarea,input:not([disabled]),select,[tabindex]:not([tabindex="-1"])')) : []);
    const first = focusables()[0];
    (first ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "Tab") {
        const f = focusables();
        if (!f.length) return;
        const i = f.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && (i <= 0)) {
          e.preventDefault();
          f[f.length - 1].focus();
        } else if (!e.shiftKey && i === f.length - 1) {
          e.preventDefault();
          f[0].focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open, onClose]);
  return ref;
}

export function Modal({ open, onClose, title, children, footer, size = "md", labelledBy }: { open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode; size?: "sm" | "md" | "lg"; labelledBy?: string }) {
  const ref = useFocusTrap(open, onClose);
  const id = React.useId();
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-navy/40 p-0 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={labelledBy ?? `${id}-t`} tabIndex={-1} className={cn("max-h-[92vh] w-full overflow-hidden rounded-t-xl bg-surface shadow-2xl outline-none sm:rounded-xl flex flex-col", size === "sm" ? "sm:max-w-md" : size === "lg" ? "sm:max-w-3xl" : "sm:max-w-xl")}>
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <h2 id={`${id}-t`} className="text-lg font-bold text-navy">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-md p-1.5 text-muted hover:bg-subtle" aria-label="Đóng">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-border bg-subtle/50 px-5 py-3">{footer}</div> : null}
      </div>
    </div>,
    document.body
  );
}

export function Drawer({ open, onClose, title, children, footer, width = 520 }: { open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode; width?: number }) {
  const ref = useFocusTrap(open, onClose);
  const id = React.useId();
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-[55] flex justify-end bg-navy/30" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={`${id}-t`} tabIndex={-1} className="flex h-full w-full flex-col bg-surface shadow-2xl outline-none" style={{ maxWidth: width }}>
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <h2 id={`${id}-t`} className="text-lg font-bold text-navy">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-md p-1.5 text-muted hover:bg-subtle" aria-label="Đóng">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3">{footer}</div> : null}
      </div>
    </div>,
    document.body
  );
}

/**
 * Xác nhận thao tác. Destructive: nút xác nhận tách khỏi nút huỷ, không focus mặc định vào nút nguy hiểm;
 * có thể yêu cầu gõ lại chuỗi xác nhận.
 */
export function ConfirmDialog({ open, onClose, onConfirm, title, description, confirmLabel, tone = "primary", requireText, requireReason, loading, children }: {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
  title: string;
  description?: React.ReactNode;
  confirmLabel: string;
  tone?: "primary" | "danger" | "warning";
  requireText?: string;
  requireReason?: boolean;
  loading?: boolean;
  children?: React.ReactNode;
}) {
  const [text, setText] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (open) {
      setText("");
      setReason("");
    }
  }, [open]);
  const blocked = (requireText && text.trim() !== requireText) || (requireReason && reason.trim().length < 5);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <span className="w-4" />
          <Button variant={tone} loading={loading} disabledReason={blocked ? (requireText ? `Gõ "${requireText}" để xác nhận` : "Nhập lý do ít nhất 5 ký tự") : null} onClick={() => onConfirm(reason.trim())}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {description ? <div className="text-sm text-text">{description}</div> : null}
      {children}
      {requireReason ? (
        <label className="mt-4 block text-sm">
          <span className="font-semibold text-navy">Lý do</span>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className="mt-1 w-full rounded-md border border-border-strong px-3 py-2 text-sm focus:border-primary focus:outline-none" />
        </label>
      ) : null}
      {requireText ? (
        <label className="mt-4 block text-sm">
          <span className="font-semibold text-navy">
            Gõ <code className="rounded bg-subtle px-1">{requireText}</code> để xác nhận
          </span>
          <input value={text} onChange={(e) => setText(e.target.value)} className="mt-1 h-10 w-full rounded-md border border-border-strong px-3 text-sm focus:border-primary focus:outline-none" />
        </label>
      ) : null}
    </Modal>
  );
}

type ToastItem = { id: number; tone: "success" | "danger" | "info" | "warning"; title: string; detail?: string };
const ToastCtx = React.createContext<{ push: (t: Omit<ToastItem, "id">) => void }>({ push: () => undefined });

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const push = React.useCallback((t: Omit<ToastItem, "id">) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { ...t, id }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 6000);
  }, []);
  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-[70] flex w-[min(380px,calc(100vw-32px))] flex-col gap-2">
        {items.map((t) => {
          const Ico = t.tone === "success" ? CheckCircle2 : t.tone === "danger" ? XCircle : t.tone === "warning" ? AlertTriangle : Info;
          return (
            <div key={t.id} role="status" className={cn("pointer-events-auto flex items-start gap-3 rounded-lg border bg-surface px-4 py-3 shadow-lg", t.tone === "success" ? "border-success/40" : t.tone === "danger" ? "border-danger/40" : t.tone === "warning" ? "border-warning/40" : "border-primary/40")}>
              <Ico className={cn("mt-0.5 h-5 w-5 shrink-0", t.tone === "success" ? "text-success" : t.tone === "danger" ? "text-danger" : t.tone === "warning" ? "text-warning" : "text-primary")} aria-hidden />
              <div className="min-w-0 text-sm">
                <p className="font-semibold text-navy">{t.title}</p>
                {t.detail ? <p className="mt-0.5 text-muted">{t.detail}</p> : null}
              </div>
            </div>
          );
        })}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  return React.useContext(ToastCtx);
}
