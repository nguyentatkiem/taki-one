"use client";
/**
 * Thành phần dùng chung của nhóm G6 (M01, M02, M30-M33): kiểu dữ liệu API, biểu đồ thanh ngang vòng đời, danh sách cần chú ý,
 * danh sách việc, ô tỷ lệ có tử/mẫu số. Số liệu luôn lấy từ API; chỉ nhãn là cố định.
 */
import * as React from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { KpiIcon, StatusBadge, cn, type Tone } from "@taki/design-system";
import type { MemberLite } from "./common";
import { dmy, dueHint } from "@/lib/format";

// ---------------------------------------------------------------- kiểu dữ liệu

export interface Bucket { key: string; label: string; tone: string; count: number }
export interface Attention { key: string; title: string; detail: string; tone: string; href: string }

export interface DashboardData {
  as_of: string;
  today: string;
  demo: boolean;
  scope: { label: string; governance: boolean; readable_documents: number; documents: number; versions: number; hidden_unpublished: number };
  lifecycle: { total: number; documents: number; buckets: Bucket[]; note: string };
  cards: {
    current: { count: number; ai_ready: number; hint: string };
    pending_review: { count: number; hint: string };
    review_due: { count: number; of_current: number; overdue: number; codes: string[]; hint: string };
    eval: { datasets: number; cases: number; state: string; last_run: { code: string; state: string; finished_at: string | null } | null; passed: number | null; total_measured: number | null; score: number | null; gate_passed: boolean | null; null_reason: string | null };
  };
  attention: Attention[];
  attention_total: number;
  path: { step: number; title: string; detail: string; count: number | null; count_label?: string; href: string }[];
  flags: Record<string, boolean>;
}

export interface WorkItem {
  id: string;
  kind: string;
  group: string;
  title: string;
  detail: string;
  status_label: string;
  tone: string;
  due_at: string | null;
  href: string;
  actionable: boolean;
  priority: number;
  object: { type: string; id: string; code?: string | null; version?: string | null };
  people: { role: string; member: MemberLite | null }[];
  note?: string | null;
}

export interface MyWorkData {
  as_of: string;
  counts: { total: number; actionable: number; to_approve: number; review_due: number; review_due_codes: string[]; gaps: number; waiting_on_others: number };
  groups: { key: string; label: string; count: number }[];
  items: WorkItem[];
  priority_item_id: string | null;
  responsibilities: { role: string; member: MemberLite | null; note: string | null }[];
  note: string;
}

export interface HealthMetric { key: string; label: string; numerator: number; denominator: number; unit: string; ratio: number | null; items: string[]; note: string | null; null_reason: string | null }

export interface HealthData {
  as_of: string;
  demo: boolean;
  scope: { label: string; governance: boolean; documents: number; versions: number };
  totals: { versions: number; documents: number; current: number };
  metrics: HealthMetric[];
  freshness: { not_due: number; due: number; overdue: number; unknown: number; of_current: number; labels: Record<string, { label: string }> };
  approval_time: { decided: number; avg_hours: number | null; median_hours: number | null; null_reason: string | null };
  usage: { window_days: number; views: number; by_document: { document_id: string; code: string; title: string; views: number; viewers: number }[]; note: string };
  review_queue: { document_id: string; code: string; title: string; reason: string; reason_label: string; detail: string; href: string }[];
  gaps: { id: string; code: string; title: string; status: string; status_label: string }[];
  note: string;
}

export interface MobileHome {
  as_of: string;
  demo: boolean;
  recent: { document_id: string; code: string; title: string; version_label: string; space_name: string; classification: string; reason: string; at: string | null; ai_readiness: string | null }[];
  work: { total: number; items: { id: string; title: string; detail: string; status_label: string; tone: string; href: string; due_at: string | null }[] };
  collections: { id: string; name: string; audience_label: string | null; documents_in_scope: number }[];
  note: string;
}

// ---------------------------------------------------------------- tiện ích

export function toneOf(t: string | null | undefined): Tone {
  return (["success", "warning", "danger", "info", "neutral", "ai", "pending"].includes(String(t)) ? t : "neutral") as Tone;
}

const BAR_COLOR: Record<string, string> = {
  current: "bg-primary",
  pending_review: "bg-warning",
  draft: "bg-muted",
  ingestion_error: "bg-danger",
  archived: "bg-muted",
  revoked: "bg-danger",
  approved: "bg-primary/60",
  superseded: "bg-border-strong",
  rejected: "bg-danger/70"
};

const DOT_COLOR: Record<string, string> = { danger: "bg-danger", warning: "bg-warning", pending: "bg-primary", info: "bg-primary", success: "bg-success", neutral: "bg-muted" };

/** Tỷ lệ 0..1 → "50%"; null → lý do (không thay bằng 0). */
export function ratioText(r: number | null, reason?: string | null): string {
  if (r === null || r === undefined) return reason ?? "Chưa có dữ liệu";
  return `${(r * 100).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%`;
}

// ---------------------------------------------------------------- biểu đồ vòng đời (M01)

/** Thanh ngang "Vòng đời kho tri thức": nhóm loại trừ nhau; có bảng ẩn cho trình đọc màn hình. */
export function LifecycleBars({ buckets, total }: { buckets: Bucket[]; total: number }) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const summary = `Vòng đời ${total} phiên bản: ${buckets.map((b) => `${b.label} ${b.count}`).join(", ")}`;
  return (
    <figure className="min-w-0">
      <ul role="img" aria-label={summary} className="space-y-3.5">
        {buckets.map((b) => (
          <li key={b.key} className="grid grid-cols-[88px_1fr_32px] items-center gap-3 md:grid-cols-[120px_1fr_40px]">
            <span className="truncate text-sm text-muted">{b.label}</span>
            <span className="h-5 w-full overflow-hidden rounded-md bg-subtle">
              <span className={cn("block h-full rounded-md", BAR_COLOR[b.key] ?? "bg-muted")} style={{ width: `${b.count ? Math.max(4, (b.count / max) * 100) : 0}%` }} />
            </span>
            <span className="text-right text-sm font-bold tabular-nums text-navy">{b.count}</span>
          </li>
        ))}
      </ul>
      <div className="sr-only">
        <table>
          <caption>{summary}</caption>
          <thead><tr><th>Nhóm</th><th>Số phiên bản</th></tr></thead>
          <tbody>{buckets.map((b) => <tr key={b.key}><td>{b.label}</td><td>{b.count}</td></tr>)}</tbody>
        </table>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------- danh sách cần chú ý / việc

export function AttentionList({ items, empty = "Không có mục nào cần chú ý trong phạm vi của bạn" }: { items: Attention[]; empty?: string }) {
  if (!items.length) return <p className="py-6 text-center text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((a) => (
        <li key={a.key}>
          <Link href={a.href} className="group flex items-start gap-3 py-3.5 focus-visible:outline-2 focus-visible:outline-primary">
            <span className={cn("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", DOT_COLOR[a.tone] ?? "bg-primary")} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-navy group-hover:text-primary">{a.title}</span>
              <span className="mt-0.5 block text-[13px] text-muted">{a.detail}</span>
            </span>
            <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function WorkRow({ item, nowIso }: { item: WorkItem; nowIso: string }) {
  const due = item.due_at ? dueHint(item.due_at.length === 10 ? `${item.due_at}T10:00:00Z` : item.due_at, nowIso) : null;
  return (
    <li className="py-4">
      <div className="flex items-start gap-3">
        <span className={cn("mt-2 h-2.5 w-2.5 shrink-0 rounded-full", DOT_COLOR[item.tone] ?? "bg-primary")} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={item.href} className="font-semibold text-navy hover:text-primary hover:underline">{item.title}</Link>
            <StatusBadge tone={toneOf(item.tone)}>{item.status_label}</StatusBadge>
            {!item.actionable ? <StatusBadge tone="neutral" icon={false}>Chờ người khác</StatusBadge> : null}
          </div>
          <p className="mt-1 text-[13px] text-muted">{item.detail}</p>
          {item.note ? <p className="mt-1.5 rounded-md bg-subtle px-2.5 py-1.5 text-xs text-navy">{item.note}</p> : null}
          {due || item.due_at ? (
            <p className={cn("mt-1 text-xs", due?.tone === "danger" ? "text-danger" : due?.tone === "warning" ? "text-warning" : "text-muted")}>
              Hạn {dmy(item.due_at)}{due ? ` · ${due.text}` : ""}
            </p>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** Ô số liệu lớn kiểu M01/M02/M30 (nhãn, số, dòng phụ); có thể bấm để mở chi tiết. */
export function NumberTile({ label, value, hint, href, onClick, tone = "neutral" }: { label: string; value: React.ReactNode; hint?: React.ReactNode; href?: string; onClick?: () => void; tone?: "neutral" | "warn" | "bad" }) {
  const body = (
    <div data-taki-kpi className={cn("h-full rounded-xl border border-border bg-surface p-5 text-left shadow-card", (href || onClick) && "transition-colors hover:border-primary")}>
      <KpiIcon label={label} />
      <div data-taki-kpi-body>
        <p data-taki-kpi-label className="text-[15px] text-muted">{label}</p>
        <p data-taki-kpi-value className={cn("mt-3 text-[30px] font-extrabold leading-none tabular-nums md:text-[34px]", tone === "bad" ? "text-danger" : tone === "warn" ? "text-warning" : "text-navy")}>{value}</p>
        {hint ? <p data-taki-kpi-hint className="mt-3 text-sm text-muted">{hint}</p> : null}
      </div>
    </div>
  );
  if (href) return <Link href={href} className="block h-full rounded-xl focus-visible:outline-2 focus-visible:outline-primary">{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className="block h-full w-full rounded-xl focus-visible:outline-2 focus-visible:outline-primary">{body}</button>;
  return body;
}

export function MemberName({ member, fallback = "Chưa xác định" }: { member: MemberLite | null | undefined; fallback?: string }) {
  if (!member) return <span className="text-muted">{fallback}</span>;
  return <span title={member.full_name}>{member.display_name}{member.title ? <span className="block text-xs font-normal text-muted">{member.title}</span> : null}</span>;
}
