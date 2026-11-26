"use client";
/**
 * Thành phần dùng chung của nhóm G2 (tài liệu, tìm kiếm, thông báo, danh bạ): tô sáng đoạn trích, nhận biết điện thoại,
 * hiển thị nội dung văn bản tài liệu dạng trang (văn bản thuần, không HTML), định dạng thời gian dài.
 */
import * as React from "react";
import { ShieldAlert } from "lucide-react";
import { Notice, cn } from "@taki/design-system";
import { api } from "@/lib/api";

/** Văn bản có đoạn tô sáng (khoảng [start, end) do máy chủ tính trên chuỗi gốc). React tự thoát ký tự, không chèn HTML. */
export function Highlighted({ text, ranges, className }: { text: string; ranges: [number, number][]; className?: string }) {
  if (!ranges?.length) return <span className={className}>{text}</span>;
  const chars = [...text];
  const parts: React.ReactNode[] = [];
  let pos = 0;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  sorted.forEach(([s, e], i) => {
    if (s < pos) return;
    if (s > pos) parts.push(chars.slice(pos, s).join(""));
    parts.push(<mark key={i} className="rounded bg-warning-soft px-0.5 font-semibold text-navy">{chars.slice(s, e).join("")}</mark>);
    pos = e;
  });
  if (pos < chars.length) parts.push(chars.slice(pos).join(""));
  return <span className={className}>{parts}</span>;
}

/** Màn hình hẹp (<768px): điện thoại dùng bố cục M33-M40. */
export function useIsMobile(): boolean {
  const [m, setM] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}

const MONTH = (m: string) => `tháng ${Number(m)}`;

/** "10:24, 12 tháng 11 năm 2026" theo giờ Việt Nam. */
export function longDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  const hh = g("hour") === "24" ? "00" : g("hour");
  return `${hh}:${g("minute")}, ${Number(g("day"))} ${MONTH(g("month"))} năm ${g("year")}`;
}

/** "dd/mm/yyyy hh:mm" ngắn. */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("hour") === "24" ? "00" : g("hour")}:${g("minute")} ${g("day")}/${g("month")}/${g("year")}`;
}

const HEADING = /^((\d+\.)|(Điều \d+\.)|(Bước \d+\.)|(Phần [IVX\d]+\.?))\s/;

/**
 * Nội dung văn bản của phiên bản tài liệu hiển thị như một trang giấy: dòng đầu là tiêu đề, dòng tiêu mục, gạch đầu dòng.
 * Nội dung là dữ liệu không đáng tin: hiển thị văn bản thuần; đoạn giống chỉ dẫn cho AI được gắn cờ, không thực thi.
 */
export function DocTextPage({ text, flags, zoom = 100, title }: { text: string; flags?: string[]; zoom?: number; title?: string }) {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd());
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = (k: number) => {
    if (!list.length) return;
    blocks.push(
      <ul key={`ul-${k}`} className="my-2 list-disc space-y-1 pl-6">
        {list.map((l, i) => <li key={i}>{l}</li>)}
      </ul>
    );
    list = [];
  };
  lines.forEach((l, i) => {
    if (!l.trim()) { flush(i); return; }
    if (/^[-•*]\s+/.test(l)) { list.push(l.replace(/^[-•*]\s+/, "")); return; }
    flush(i);
    if (i === 0) blocks.push(<h2 key={i} className="text-[1.6em] font-extrabold leading-tight text-navy">{l}</h2>);
    else if (i === 1 && !HEADING.test(l)) blocks.push(<p key={i} className="mb-4 mt-1 text-[0.9em] text-muted">{l}</p>);
    else if (HEADING.test(l)) blocks.push(<h3 key={i} className="mt-5 text-[1.15em] font-bold text-navy">{l}</h3>);
    else blocks.push(<p key={i} className="my-1.5">{l}</p>);
  });
  flush(lines.length);
  return (
    <div className="space-y-3">
      {flags?.length ? (
        <Notice tone="warning" title="Tài liệu có đoạn giống chỉ dẫn cho AI">
          Nội dung chỉ hiển thị như văn bản. Trợ lý AI coi đây là dữ liệu, không làm theo chỉ dẫn trong tài liệu và không mở rộng quyền.
        </Notice>
      ) : null}
      <article aria-label={title ? `Nội dung ${title}` : "Nội dung tài liệu"} className="mx-auto max-w-[820px] rounded-md border border-border bg-surface px-6 py-8 text-text shadow-card sm:px-12 sm:py-10" style={{ fontSize: `${(15 * zoom) / 100}px`, lineHeight: 1.6 }}>
        {blocks}
      </article>
    </div>
  );
}

/** Danh sách hội thoại người dùng gửi được (API của G1, chịu lỗi khi chưa có). */
export interface ConvOption { id: string; name: string; kind: string }
export function useConversationOptions(enabled: boolean): { items: ConvOption[]; error: string | null; loading: boolean } {
  const [state, setState] = React.useState<{ items: ConvOption[]; error: string | null; loading: boolean }>({ items: [], error: null, loading: enabled });
  React.useEffect(() => {
    if (!enabled) return;
    let alive = true;
    api.get<any>("/conversations?limit=200")
      .then((r) => {
        if (!alive) return;
        const raw: any[] = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.items) ? r.data.items : [];
        const items = raw
          .filter((c) => c && c.id && c.kind !== "meeting")
          .map((c) => ({ id: String(c.id), kind: String(c.kind ?? "group"), name: String(c.name ?? c.title ?? c.display_name ?? c.other?.display_name ?? c.peer?.display_name ?? (c.kind === "dm" ? "Tin nhắn riêng" : c.id)) }));
        setState({ items, error: null, loading: false });
      })
      .catch((e) => alive && setState({ items: [], error: (e as Error).message || "Chưa tải được danh sách hội thoại", loading: false }));
    return () => { alive = false; };
  }, [enabled]);
  return state;
}

export interface MenuItem { key: string; label: string; onSelect: () => void; disabledReason?: string | null; danger?: boolean; icon?: React.ReactNode }

/** Menu "…" (vùng chạm ≥ 44px trên điện thoại). Mục bị khoá hiển thị lý do. */
export function MenuButton({ label, items, className, icon }: { label: string; items: MenuItem[]; className?: string; icon: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [open]);
  return (
    <div ref={ref} className={cn("relative", className)}>
      <button type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }} className="grid h-11 w-11 place-items-center rounded-md text-muted hover:bg-subtle hover:text-navy focus-visible:outline-2 focus-visible:outline-primary md:h-9 md:w-9">
        {icon}
      </button>
      {open ? (
        <ul role="menu" className="absolute right-0 top-full z-40 mt-1 w-60 rounded-lg border border-border bg-surface p-1 text-sm shadow-lg">
          {items.map((it) => (
            <li key={it.key} role="none">
              <button
                type="button"
                role="menuitem"
                disabled={Boolean(it.disabledReason)}
                title={it.disabledReason ?? undefined}
                onClick={(e) => { e.stopPropagation(); setOpen(false); it.onSelect(); }}
                className={cn("flex w-full items-start gap-2 rounded-md px-3 py-2 text-left hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-60", it.danger ? "text-danger" : "text-text")}
              >
                {it.icon ? <span className="mt-0.5 shrink-0" aria-hidden>{it.icon}</span> : null}
                <span className="min-w-0">
                  <span className="block">{it.label}</span>
                  {it.disabledReason ? <span className="block text-xs text-muted">{it.disabledReason}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function RestrictedLine({ text = "Bạn không còn quyền xem nội dung này", className }: { text?: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm text-muted", className)}>
      <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden />
      {text}
    </span>
  );
}
