"use client";
/**
 * G6 · thành phần dùng chung cho Tổng quan (M02), Bàn làm việc (M03/M33), Dự báo (M26), Hiệu suất đội (M27), Nguồn marketing (M28), /reports.
 * Kiểu dữ liệu bám đúng response của apps/api/src/routes/modules/g6-*.ts. Số liệu luôn lấy từ API; null hiển thị "Chưa có dữ liệu"
 * hoặc "Chưa đủ dữ liệu" kèm lý do, không thay bằng 0. Mỗi chỉ số mở danh sách nguồn cùng bộ lọc (drill-down).
 */
import * as React from "react";
import Link from "next/link";
import { ChevronRight, HelpCircle, Info } from "lucide-react";
import { Button, Drawer, EmptyState, ErrorState, LoadingBlock, Modal, Notice, SegmentedControl, Select, StatusBadge, cn, type Tone } from "@taki/design-system";
import { api, qs, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dmy, money, timeOf } from "@/lib/format";
import type { MemberLite } from "@/components/common";

// ---------------------------------------------------------------- Kiểu dữ liệu chung

export type Kind = "month" | "week" | "quarter";
export interface Filters { period: string; kind: Kind; tz: string; team: string | null; member: string | null; currency: string; from: string; to: string; from_date: string; to_date: string; label: string; is_current: boolean; level: "self" | "team" | "org" | null }
export interface TeamOpt { id: string; code: string; name: string }
export interface Risk { key: string; label: string }
export interface Ratio { value: number | null; numerator: number; denominator: number; reason_null?: string | null }
export interface Definition { label: string; formula: string; na: string; source: string }

// ---------------------------------------------------------------- Định dạng

export function moneyText(v: string | null | undefined, currency = "VND", empty = "Chưa có dữ liệu"): string {
  return money(v ?? null, currency, { short: true, empty });
}

export function moneyFull(v: string | null | undefined, currency = "VND", empty = "Chưa có dữ liệu"): string {
  return money(v ?? null, currency, { empty });
}

export function pctText(v: number | null | undefined, empty = "Chưa có dữ liệu"): string {
  if (v === null || v === undefined || Number.isNaN(v)) return empty;
  return `${(v * 100).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%`;
}

export function ratioText(r: Ratio | null | undefined): string {
  if (!r) return "Chưa có dữ liệu";
  return r.denominator === 0 ? "Chưa có dữ liệu" : `${pctText(r.value)} (${r.numerator}/${r.denominator})`;
}

export function hm(iso: string | null | undefined): string {
  return iso ? timeOf(iso) : "--:--";
}

export function toneOf(t: string | null | undefined): Tone {
  return t === "danger" ? "danger" : t === "warning" ? "warning" : t === "success" ? "success" : t === "neutral" ? "neutral" : "info";
}

// ---------------------------------------------------------------- Bộ lọc báo cáo (lưu trên URL)

const TZ_OPTIONS = [
  { value: "Asia/Ho_Chi_Minh", label: "Asia/Ho_Chi_Minh (GMT+7)" },
  { value: "UTC", label: "UTC (GMT+0)" },
  { value: "Asia/Bangkok", label: "Asia/Bangkok (GMT+7)" },
  { value: "Asia/Singapore", label: "Asia/Singapore (GMT+8)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo (GMT+9)" },
  { value: "Europe/London", label: "Europe/London" },
  { value: "America/New_York", label: "America/New_York" }
];

export function useReportFilters(extra: Record<string, string> = {}) {
  const [state, set] = useUrlState({ period: "", kind: "month", tz: "", team: "", ...extra });
  const query = qs({ period: state.period, kind: state.kind, tz: state.tz, team: state.team });
  return { state, set, query };
}

/** Thanh bộ lọc: loại kỳ, kỳ, timezone, đội (ẩn khi chỉ xem số cá nhân). Máy chủ kiểm lại phạm vi. */
export function ReportFilterBar({ state, set, filters, teams, showTeam = true, extra }: { state: Record<string, string>; set: (p: Record<string, string | null>) => void; filters: Filters | null; teams?: TeamOpt[]; showTeam?: boolean; extra?: React.ReactNode }) {
  const kind = (state.kind || "month") as Kind;
  const period = state.period || filters?.period || "";
  const year = Number((period || filters?.period || "2026").slice(0, 4));
  const quarters = [year - 1, year, year + 1].flatMap((y) => [1, 2, 3, 4].map((q) => `${y}-Q${q}`));
  return (
    <div className="mb-5 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-3 shadow-card">
      <div>
        <span className="mb-1 block text-xs font-semibold text-muted">Loại kỳ</span>
        <SegmentedControl label="Loại kỳ báo cáo" value={kind} onChange={(k) => set({ kind: k, period: null })} options={[{ key: "month", label: "Tháng" }, { key: "week", label: "Tuần" }, { key: "quarter", label: "Quý" }]} />
      </div>
      <label className="block min-w-[150px]">
        <span className="mb-1 block text-xs font-semibold text-muted">Kỳ báo cáo</span>
        {kind === "quarter" ? (
          <Select value={period} onChange={(e) => set({ period: e.target.value })} aria-label="Quý">
            {quarters.map((q) => <option key={q} value={q}>{`Quý ${q.slice(6)}/${q.slice(0, 4)}`}</option>)}
          </Select>
        ) : (
          <input type={kind === "month" ? "month" : "date"} value={period} onChange={(e) => set({ period: e.target.value || null })} aria-label={kind === "month" ? "Tháng" : "Ngày trong tuần"} className="h-10 w-full rounded-md border border-border-strong bg-surface px-3 text-sm focus:border-primary focus:outline-none" />
        )}
      </label>
      <label className="block min-w-[200px]">
        <span className="mb-1 block text-xs font-semibold text-muted">Múi giờ của kỳ</span>
        <Select value={state.tz || filters?.tz || "Asia/Ho_Chi_Minh"} onChange={(e) => set({ tz: e.target.value })} aria-label="Múi giờ">
          {[...TZ_OPTIONS, ...(filters?.tz && !TZ_OPTIONS.some((o) => o.value === filters.tz) ? [{ value: filters.tz, label: filters.tz }] : [])].map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      </label>
      {showTeam && teams && teams.length && filters?.level !== "self" ? (
        <label className="block min-w-[180px]">
          <span className="mb-1 block text-xs font-semibold text-muted">Đội sales</span>
          <Select value={state.team} onChange={(e) => set({ team: e.target.value || null })} aria-label="Đội sales">
            <option value="">{filters?.level === "org" ? "Toàn doanh nghiệp" : "Toàn bộ đội phụ trách"}</option>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </label>
      ) : null}
      {extra}
      {filters ? (
        <p className="ml-auto text-xs text-muted">
          {filters.label} · {dmy(filters.from_date)} đến {dmy(addDaysStr(filters.to_date, -1))} · {filters.tz} · {filters.level === "self" ? "Số liệu cá nhân" : filters.level === "team" ? "Phạm vi đội" : filters.level === "org" ? "Phạm vi được cấp" : "Tổng hợp marketing"}
        </p>
      ) : null}
    </div>
  );
}

function addDaysStr(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- Ô chỉ số (bấm để mở danh sách nguồn)

export function KpiTile({ label, value, sub, onOpen, missing, definition, tone, openLabel }: { label: string; value: React.ReactNode; sub?: React.ReactNode; onOpen?: () => void; missing?: string | null; definition?: Definition | null; tone?: "neutral" | "warn" | "bad"; openLabel?: string }) {
  const [def, setDef] = React.useState(false);
  const body = (
    <>
      <span className={cn("block truncate text-[30px] font-extrabold leading-tight tabular-nums", missing ? "text-muted text-[24px]" : tone === "bad" ? "text-danger" : tone === "warn" ? "text-warning" : "text-navy")}>{value}</span>
      {sub ? <span className="mt-1.5 block text-[13px] text-muted">{sub}</span> : null}
      {missing ? <span className="mt-1 block text-xs text-warning">{missing}</span> : null}
    </>
  );
  // Nhãn + nút định nghĩa nằm ngoài vùng bấm chính (không lồng nút trong nút)
  return (
    <>
      <div className={cn("flex h-full min-w-0 flex-col rounded-xl border border-border bg-surface p-5 shadow-card", onOpen && "transition-colors hover:border-primary/50")}>
        <span className="flex items-center gap-1.5 text-sm text-muted">
          {label}
          {definition ? (
            <button type="button" aria-label={`Định nghĩa ${label}`} onClick={() => setDef(true)} className="rounded text-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-primary">
              <HelpCircle className="h-3.5 w-3.5" aria-hidden />
            </button>
          ) : null}
        </span>
        {onOpen ? (
          <button type="button" onClick={onOpen} aria-label={`${label}: ${typeof value === "string" ? value : ""}. ${openLabel ?? "Mở danh sách nguồn"}`} className="group mt-2 block w-full flex-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
            {body}
            <span className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary opacity-80 group-hover:opacity-100">{openLabel ?? "Xem danh sách nguồn"}<ChevronRight className="h-3.5 w-3.5" aria-hidden /></span>
          </button>
        ) : (
          <div className="mt-2">{body}</div>
        )}
      </div>
      {definition ? (
        <Modal open={def} onClose={() => setDef(false)} title={`Định nghĩa: ${definition.label}`} size="sm">
          <DefinitionBody d={definition} />
        </Modal>
      ) : null}
    </>
  );
}

export function DefinitionBody({ d }: { d: Definition }) {
  return (
    <dl className="space-y-3 text-sm">
      <div><dt className="font-semibold text-navy">Công thức</dt><dd>{d.formula}</dd></div>
      <div><dt className="font-semibold text-navy">Khi thiếu dữ liệu</dt><dd>{d.na}</dd></div>
      <div><dt className="font-semibold text-navy">Nguồn</dt><dd>{d.source}</dd></div>
    </dl>
  );
}

// ---------------------------------------------------------------- Bảng dữ liệu đơn giản (đi kèm biểu đồ)

export interface SimpleCol<T> { key: string; header: React.ReactNode; cell: (r: T) => React.ReactNode; align?: "left" | "right" }

export function SimpleTable<T>({ rows, cols, rowKey, caption, empty, footer }: { rows: T[]; cols: SimpleCol<T>[]; rowKey: (r: T) => string; caption: string; empty?: React.ReactNode; footer?: React.ReactNode }) {
  if (!rows.length) return <>{empty ?? <EmptyState title="Không có dữ liệu trong phạm vi lọc" />}</>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[520px] border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-table-head">
          <tr>{cols.map((c) => <th key={c.key} scope="col" className={cn("whitespace-nowrap px-3 py-2.5 font-semibold text-navy", c.align === "right" ? "text-right" : "text-left")}>{c.header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)} className="border-t border-border">
              {cols.map((c) => <td key={c.key} className={cn("px-3 py-2.5 text-text", c.align === "right" ? "text-right tabular-nums" : "text-left")}>{c.cell(r)}</td>)}
            </tr>
          ))}
        </tbody>
        {footer ? <tfoot className="border-t border-border-strong bg-subtle/60">{footer}</tfoot> : null}
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Drill-down M02 (cùng bộ lọc với màn tổng quan)

export interface DrillRow {
  id: string;
  code?: string | null;
  name?: string | null;
  subject?: string;
  customer_name?: string | null;
  owner?: MemberLite | null;
  amount?: string | null;
  currency?: string;
  closed_at?: string;
  closed_local_date?: string;
  occurred_at?: string;
  occurred_local_date?: string;
  due_at?: string;
  accept_due_at?: string | null;
  outcome?: string;
  stage_name?: string;
  next_action?: string | null;
  next_action_due_at?: string | null;
  kind?: string;
  counted?: boolean;
  risks?: Risk[];
  sla?: string;
  href?: string | null;
}

export interface DrillData { metric: string; label: string; definition: string; filters: Filters; total: { value: string | number | null; currency?: string; count?: number; numerator?: number; denominator?: number; reason_null?: string | null; excluded?: number; as_of?: string }; rows: DrillRow[] }

export function DrillDrawer({ metric, bucket, query, onClose }: { metric: string | null; bucket?: string | null; query: string; onClose: () => void }) {
  const path = metric ? `/dashboard/drilldown${query ? `${query}&` : "?"}metric=${encodeURIComponent(metric)}${bucket ? `&bucket=${encodeURIComponent(bucket)}` : ""}&limit=100` : null;
  const st = useApi<DrillData>(path);
  const [more, setMore] = React.useState<DrillRow[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  React.useEffect(() => { setMore([]); setCursor(st.page?.next_cursor ?? null); }, [st.page?.next_cursor, path]);
  const loadMore = async () => {
    if (!cursor || !path) return;
    setLoadingMore(true);
    try {
      const r = await api.get<DrillData>(`${path}&cursor=${encodeURIComponent(cursor)}`);
      setMore((m) => [...m, ...r.data.rows]);
      setCursor(r.page?.next_cursor ?? null);
    } finally {
      setLoadingMore(false);
    }
  };
  const d = st.data;
  const rows = d ? [...d.rows, ...more] : [];
  return (
    <DrawerShell open={Boolean(metric)} onClose={onClose} title={d?.label ?? "Danh sách nguồn"}>
      {st.error ? <ErrorState message={(st.error as ApiError).message} code={(st.error as ApiError).code} requestId={(st.error as ApiError).requestId} onRetry={st.reload} /> : !d ? <LoadingBlock rows={6} /> : (
        <div className="space-y-4">
          <p className="text-sm text-muted">{d.definition}</p>
          <div className="rounded-lg bg-primary-soft px-4 py-3 text-sm text-navy">
            <p className="font-semibold">Tổng: {totalText(d)}</p>
            <p className="mt-0.5 text-xs text-muted">{d.filters.label} · {d.filters.tz} · {st.page?.total ?? rows.length} bản ghi nguồn · cùng bộ lọc với màn tổng quan{d.total.excluded ? ` · ${d.total.excluded} bản ghi không cộng (thiếu giá trị hoặc khác tiền tệ)` : ""}</p>
          </div>
          {rows.length === 0 ? <EmptyState title="Không có bản ghi nguồn trong kỳ" description="Con số tương ứng là không có dữ liệu phát sinh trong phạm vi lọc." /> : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {rows.map((r) => (
                <li key={r.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-navy">
                      {r.href ? <Link href={r.href} className="hover:underline">{[r.code, r.name ?? r.subject].filter(Boolean).join(" · ")}</Link> : [r.code, r.name ?? r.subject].filter(Boolean).join(" · ")}
                    </p>
                    <p className="truncate text-xs text-muted">{drillSub(r)}</p>
                    {r.risks?.length ? <p className="mt-1 flex flex-wrap gap-1">{r.risks.map((x) => <StatusBadge key={x.key} tone={x.key.includes("overdue") || x.key === "no_next_action" ? "danger" : "warning"}>{x.label}</StatusBadge>)}</p> : null}
                  </div>
                  <div className="shrink-0 text-right text-sm tabular-nums">
                    {r.amount !== undefined ? <span className={cn("font-semibold", r.counted === false ? "text-muted line-through" : "text-navy")} title={r.counted === false ? "Không cộng vào tổng (thiếu giá trị hoặc khác tiền tệ)" : undefined}>{moneyFull(r.amount, r.currency)}</span> : null}
                    {r.outcome ? <span className="block"><StatusBadge tone={r.outcome === "won" ? "success" : "danger"}>{r.outcome === "won" ? "Thắng" : "Mất"}</StatusBadge></span> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {cursor ? <Button onClick={loadMore} loading={loadingMore}>Tải thêm</Button> : null}
        </div>
      )}
    </DrawerShell>
  );
}

function totalText(d: DrillData): string {
  if (d.metric === "win_rate") return d.total.denominator ? `${pctText(d.total.value as number | null)} (${d.total.numerator} thắng / ${d.total.denominator} đã đóng)` : "Chưa có dữ liệu: không có cơ hội thắng hoặc mất đóng trong kỳ";
  if (["closed_revenue", "cash_collected", "open_pipeline"].includes(d.metric)) return d.total.value === null ? d.total.reason_null ?? "Chưa có dữ liệu" : moneyFull(String(d.total.value), d.total.currency);
  return `${d.total.value ?? 0} bản ghi`;
}

function drillSub(r: DrillRow): string {
  const parts: (string | null | undefined)[] = [r.customer_name, r.owner?.display_name];
  if (r.closed_local_date) parts.push(`Đóng ${dmy(r.closed_local_date)} (giờ địa phương của kỳ)`);
  if (r.occurred_local_date) parts.push(`${r.kind === "refunded" ? "Hoàn" : "Giao dịch"} ${dmy(r.occurred_local_date)}`);
  if (r.stage_name) parts.push(r.stage_name);
  if (r.next_action) parts.push(`Bước tiếp: ${r.next_action}${r.next_action_due_at ? ` (${hm(r.next_action_due_at)} ${dmy(r.next_action_due_at)})` : ""}`);
  if (r.due_at) parts.push(`Hạn ${hm(r.due_at)} ${dmy(r.due_at)}`);
  if (r.accept_due_at) parts.push(`Hạn nhận ${hm(r.accept_due_at)}`);
  return parts.filter(Boolean).join(" · ");
}

/** Ngăn kéo bên phải dùng chung (danh sách nguồn, nguyên nhân, giao dịch). */
export function DrawerShell({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  return <Drawer open={open} onClose={onClose} title={title} footer={footer} width={600}>{children}</Drawer>;
}

// ---------------------------------------------------------------- Khác

export function InfoNote({ children, tone = "info" }: { children: React.ReactNode; tone?: Tone }) {
  return <Notice tone={tone}>{children}</Notice>;
}

export function MissingReasons({ reasons }: { reasons?: Record<string, string> | null }) {
  const list = Object.values(reasons ?? {});
  if (!list.length) return null;
  return (
    <ul className="space-y-1 text-xs text-muted">
      {list.map((r) => <li key={r} className="flex items-start gap-1.5"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{r}</li>)}
    </ul>
  );
}
