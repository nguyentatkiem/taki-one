"use client";
/** MetricCard, DataTable, SourceBadge, DataFreshness, PlatformIcon. */
import * as React from "react";
import { ArrowDownRight, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Columns3, Database, HelpCircle, RefreshCw } from "lucide-react";
import { Button, EmptyState, LoadingBlock, cn } from "./core";
import { Modal } from "./overlay";

export function PlatformIcon({ provider, size = 20, withLabel = false, className }: { provider: string; size?: number; withLabel?: boolean; className?: string }) {
  const label = provider === "meta" ? "Meta" : provider === "tiktok" ? "TikTok" : provider === "google" ? "Google" : provider.toUpperCase();
  let svg: React.ReactNode;
  if (provider === "meta") {
    svg = (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
        <path d="M3 15.5c0-4.2 2.1-8 4.6-8 1.6 0 2.9 1.5 4.4 4 1.5-2.5 2.9-4 4.5-4 2.5 0 4.5 3.8 4.5 8 0 1.9-.8 3-2.1 3-1.5 0-2.6-1.6-4.2-4.4L12 10.9l-2.7 3.2C7.7 16.9 6.6 18.5 5.1 18.5 3.8 18.5 3 17.4 3 15.5z" fill="none" stroke="#0866FF" strokeWidth="2.2" strokeLinejoin="round" />
      </svg>
    );
  } else if (provider === "tiktok") {
    svg = (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
        <path d="M14 3v11.2a3.3 3.3 0 1 1-3.3-3.3" fill="none" stroke="#25F4EE" strokeWidth="2.4" strokeLinecap="round" transform="translate(-0.8 0.6)" />
        <path d="M14 3v11.2a3.3 3.3 0 1 1-3.3-3.3" fill="none" stroke="#FE2C55" strokeWidth="2.4" strokeLinecap="round" transform="translate(0.8 -0.4)" />
        <path d="M14 3v11.2a3.3 3.3 0 1 1-3.3-3.3M14 3c.4 2.3 2 3.9 4.4 4.1" fill="none" stroke="#111" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  } else if (provider === "google") {
    svg = (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
        <path d="M20.6 12.2c0-.6-.1-1.2-.2-1.8H12v3.4h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5z" fill="#4285F4" />
        <path d="M12 21c2.4 0 4.5-.8 5.9-2.2L15 16.5c-.8.5-1.8.9-3 .9-2.3 0-4.3-1.6-5-3.7H4v2.3A9 9 0 0 0 12 21z" fill="#34A853" />
        <path d="M7 13.7a5.4 5.4 0 0 1 0-3.4V8H4a9 9 0 0 0 0 8z" fill="#FBBC05" />
        <path d="M12 6.6c1.3 0 2.5.5 3.4 1.3l2.6-2.6A9 9 0 0 0 4 8l3 2.3c.7-2.1 2.7-3.7 5-3.7z" fill="#EA4335" />
      </svg>
    );
  } else {
    svg = <Database width={size} height={size} className="text-muted" aria-hidden />;
  }
  return (
    <span className={cn("inline-flex items-center gap-2", className)} title={label}>
      {svg}
      {withLabel ? <span className="font-semibold text-navy">{label}</span> : <span className="sr-only">{label}</span>}
    </span>
  );
}

export function SourceBadge({ source, title }: { source: string; title?: string }) {
  return (
    <span title={title ?? `Nguồn: ${source}`} className="inline-flex items-center gap-1 rounded border border-border bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-muted">
      <Database className="h-3 w-3" aria-hidden />
      {source}
    </span>
  );
}

export function DataFreshness({ asOf, label, stale, partial, onRefresh }: { asOf: string | null; label?: string; stale?: boolean; partial?: boolean; onRefresh?: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
      <RefreshCw className="h-3.5 w-3.5" aria-hidden />
      <span>
        {label ?? "Dữ liệu tính đến"} {asOf ?? "chưa có"}
      </span>
      {partial ? <span className="rounded bg-warning-soft px-1.5 py-0.5 font-semibold text-warning">Một phần</span> : null}
      {stale ? <span className="rounded bg-danger-soft px-1.5 py-0.5 font-semibold text-danger">Dữ liệu cũ</span> : null}
      {onRefresh ? (
        <button type="button" onClick={onRefresh} className="font-semibold text-primary hover:underline">
          Tải lại
        </button>
      ) : null}
    </div>
  );
}

export interface MetricCardProps {
  label: string;
  value: React.ReactNode;
  unit?: string;
  icon?: React.ReactNode;
  change?: number | null;
  tone?: "good" | "bad" | "neutral";
  changeLabel?: string;
  period?: string;
  source?: string;
  definition?: { formula: string; source?: string; na?: string; asOf?: string | null };
  footnote?: React.ReactNode;
  className?: string;
  onClick?: () => void;
}

export function MetricCard({ label, value, unit, icon, change, tone = "neutral", changeLabel = "so với kỳ trước", period, source, definition, footnote, className, onClick }: MetricCardProps) {
  const [open, setOpen] = React.useState(false);
  const up = (change ?? 0) > 0;
  const color = tone === "good" ? "text-success" : tone === "bad" ? "text-danger" : "text-muted";
  return (
    <div data-taki-kpi className={cn("flex min-w-0 gap-4 rounded-lg border border-border bg-surface p-5 shadow-card", onClick && "cursor-pointer hover:border-primary/50", className)} onClick={onClick}>
      {icon ? (
        <div data-taki-kpi-icon className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">{icon}</div>
      ) : (
        // Chỉ hiện khi nhúng TAKI ONE (CSS html[data-taki-embed="1"]): thẻ không có icon dùng chữ cái đầu của nhãn
        <div data-taki-kpi-icon data-taki-kpi-fallback aria-hidden className="items-center justify-center text-xl font-extrabold">{label.trim().charAt(0).toUpperCase()}</div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <p data-taki-kpi-label className="truncate text-sm font-medium text-text">{label}</p>
          {definition ? (
            <button type="button" onClick={(e) => { e.stopPropagation(); setOpen(true); }} className="rounded text-muted hover:text-primary" aria-label={`Định nghĩa ${label}`}>
              <HelpCircle className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        <p data-taki-kpi-value className="mt-1 truncate text-[28px] font-bold leading-tight text-navy tabular-nums">
          {value}
          {unit ? <span className="ml-1 text-base font-semibold text-muted">{unit}</span> : null}
        </p>
        {change !== undefined ? (
          <p data-taki-kpi-delta={tone} className={cn("mt-1 flex items-center gap-1 text-[13px]", color)}>
            {change === null ? (
              <span className="text-muted">Không đủ dữ liệu so sánh</span>
            ) : (
              <>
                {up ? <ArrowUpRight className="h-4 w-4" aria-hidden /> : <ArrowDownRight className="h-4 w-4" aria-hidden />}
                <span className="font-semibold">
                  {up ? "+" : ""}
                  {(change * 100).toFixed(1).replace(".", ",")}%
                </span>
                <span className="text-muted">{changeLabel}</span>
                <span className="sr-only">{tone === "good" ? "(biến động tốt)" : tone === "bad" ? "(biến động xấu)" : "(trung tính)"}</span>
              </>
            )}
          </p>
        ) : null}
        {period || source ? (
          <p className="mt-1 text-[11px] text-muted">
            {period}
            {period && source ? " · " : ""}
            {source ? `Nguồn: ${source}` : ""}
          </p>
        ) : null}
        {footnote}
      </div>
      {definition ? (
        <Modal open={open} onClose={() => setOpen(false)} title={`Định nghĩa: ${label}`} size="sm">
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="font-semibold text-navy">Công thức</dt>
              <dd className="text-text">{definition.formula}</dd>
            </div>
            {definition.source ? (
              <div>
                <dt className="font-semibold text-navy">Nguồn</dt>
                <dd>{definition.source}</dd>
              </div>
            ) : null}
            {definition.na ? (
              <div>
                <dt className="font-semibold text-navy">Khi nào là N/A</dt>
                <dd>{definition.na}</dd>
              </div>
            ) : null}
            <div>
              <dt className="font-semibold text-navy">Dữ liệu tính đến</dt>
              <dd>{definition.asOf ?? "chưa có"}</dd>
            </div>
          </dl>
        </Modal>
      ) : null}
    </div>
  );
}

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  sortable?: boolean;
  align?: "left" | "right" | "center";
  width?: number | string;
  sticky?: boolean;
  hideable?: boolean;
  defaultHidden?: boolean;
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (r: T) => string;
  loading?: boolean;
  sort?: string;
  onSortChange?: (s: string) => void;
  selectable?: boolean;
  selected?: string[];
  onSelectedChange?: (ids: string[]) => void;
  isRowSelectable?: (r: T) => boolean;
  onRowClick?: (r: T) => void;
  empty?: React.ReactNode;
  footer?: { total?: number | null; nextCursor?: string | null; onNext?: () => void; onPrev?: () => void; hasPrev?: boolean; source?: string; asOf?: string | null };
  caption?: string;
  dense?: boolean;
  /** Trên di động chuyển hàng thành thẻ. */
  mobileCard?: (r: T) => React.ReactNode;
}

export function DataTable<T>({ columns, rows, rowKey, loading, sort, onSortChange, selectable, selected = [], onSelectedChange, isRowSelectable, onRowClick, empty, footer, caption, dense, mobileCard }: DataTableProps<T>) {
  const [hidden, setHidden] = React.useState<string[]>(() => columns.filter((c) => c.defaultHidden).map((c) => c.key));
  const [chooser, setChooser] = React.useState(false);
  const visible = columns.filter((c) => !hidden.includes(c.key));
  const selectableRows = rows.filter((r) => (isRowSelectable ? isRowSelectable(r) : true));
  const allSel = selectableRows.length > 0 && selectableRows.every((r) => selected.includes(rowKey(r)));
  const sortKey = sort?.replace(/^-/, "");
  const desc = sort?.startsWith("-");
  const toggleSort = (k: string) => onSortChange?.(sortKey === k ? (desc ? k : `-${k}`) : `-${k}`);
  return (
    <div className="min-w-0">
      {columns.some((c) => c.hideable) ? (
        <div className="mb-2 flex justify-end">
          <Button size="sm" variant="ghost" icon={<Columns3 className="h-4 w-4" />} onClick={() => setChooser(true)}>
            Chọn cột
          </Button>
        </div>
      ) : null}
      {mobileCard ? (
        <div className="space-y-2 md:hidden">
          {loading ? <LoadingBlock rows={4} /> : rows.length === 0 ? empty ?? <EmptyState title="Không có dữ liệu" /> : rows.map((r) => (
            <div key={rowKey(r)} onClick={() => onRowClick?.(r)} className={cn("rounded-lg border border-border bg-surface p-3", onRowClick && "cursor-pointer")}>
              {mobileCard(r)}
            </div>
          ))}
        </div>
      ) : null}
      <div className={cn("overflow-x-auto rounded-lg border border-border", mobileCard && "hidden md:block")}>
        <table data-taki-table className="w-full border-collapse text-sm">
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <thead className="bg-table-head">
            <tr>
              {selectable ? (
                <th className="sticky left-0 z-10 w-10 bg-table-head px-3 py-3 text-left">
                  <input type="checkbox" aria-label="Chọn tất cả hàng đủ điều kiện" checked={allSel} onChange={() => onSelectedChange?.(allSel ? [] : selectableRows.map(rowKey))} className="h-4 w-4 accent-[var(--color-primary)]" />
                </th>
              ) : null}
              {visible.map((c) => (
                <th key={c.key} scope="col" style={{ width: c.width }} className={cn("whitespace-nowrap px-3 py-3 font-semibold text-navy", c.align === "right" ? "text-right" : c.align === "center" ? "text-center" : "text-left", c.sticky && "sticky left-0 z-10 bg-table-head", selectable && c.sticky && "left-10")} aria-sort={sortKey === c.key ? (desc ? "descending" : "ascending") : undefined}>
                  {c.sortable && onSortChange ? (
                    <button type="button" onClick={() => toggleSort(c.key)} className="inline-flex items-center gap-1 hover:text-primary">
                      {c.header}
                      {sortKey === c.key ? desc ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5 opacity-30" />}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={visible.length + (selectable ? 1 : 0)} className="px-4 py-6">
                  <LoadingBlock rows={5} />
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={visible.length + (selectable ? 1 : 0)} className="p-4">
                  {empty ?? <EmptyState title="Không có dữ liệu trong phạm vi lọc" />}
                </td>
              </tr>
            ) : (
              rows.map((r) => {
                const k = rowKey(r);
                const can = isRowSelectable ? isRowSelectable(r) : true;
                return (
                  <tr key={k} onClick={() => onRowClick?.(r)} className={cn("border-t border-border bg-surface", onRowClick && "cursor-pointer hover:bg-primary-soft/40", selected.includes(k) && "bg-primary-soft/50")}>
                    {selectable ? (
                      <td className="sticky left-0 z-[1] bg-inherit px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" disabled={!can} aria-label="Chọn hàng" title={can ? undefined : "Không đủ quyền hoặc capability cho hàng này"} checked={selected.includes(k)} onChange={() => onSelectedChange?.(selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k])} className="h-4 w-4 accent-[var(--color-primary)]" />
                      </td>
                    ) : null}
                    {visible.map((c) => (
                      <td key={c.key} className={cn("px-3 text-text", dense ? "py-2" : "py-3", c.align === "right" ? "text-right tabular-nums" : c.align === "center" ? "text-center" : "text-left", c.sticky && "sticky left-0 z-[1] bg-inherit font-semibold", selectable && c.sticky && "left-10")}>
                        {c.cell(r)}
                      </td>
                    ))}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {footer ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>
            {footer.total !== undefined && footer.total !== null ? `${footer.total} dòng` : null}
            {footer.source ? ` · Nguồn: ${footer.source}` : null}
            {footer.asOf ? ` · Cập nhật ${footer.asOf}` : null}
          </span>
          {footer.onNext || footer.onPrev ? (
            <span className="flex items-center gap-1">
              <Button size="sm" variant="ghost" onClick={footer.onPrev} disabledReason={footer.hasPrev ? null : "Đang ở trang đầu"} icon={<ChevronLeft className="h-4 w-4" />}>
                Trước
              </Button>
              <Button size="sm" variant="ghost" onClick={footer.onNext} disabledReason={footer.nextCursor ? null : "Đã hết dữ liệu"}>
                Sau <ChevronRight className="h-4 w-4" />
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}
      <Modal open={chooser} onClose={() => setChooser(false)} title="Chọn cột hiển thị" size="sm">
        <div className="space-y-2">
          {columns.map((c) => (
            <label key={c.key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" disabled={!c.hideable} checked={!hidden.includes(c.key)} onChange={() => setHidden((h) => (h.includes(c.key) ? h.filter((x) => x !== c.key) : [...h, c.key]))} className="h-4 w-4 accent-[var(--color-primary)]" />
              <span>{typeof c.header === "string" ? c.header : c.key}</span>
              {!c.hideable ? <span className="text-xs text-muted">(luôn hiện)</span> : null}
            </label>
          ))}
        </div>
      </Modal>
    </div>
  );
}
