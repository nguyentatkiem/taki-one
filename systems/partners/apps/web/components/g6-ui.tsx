"use client";
/**
 * Thành phần giao diện riêng nhóm G6 (M01, M28-M33, tìm kiếm). Bám ảnh mẫu: thẻ trắng bo 12px, tiêu đề navy đậm trong thẻ,
 * hàng bộ lọc dạng nút trắng viền, hộp ghi chú xanh nhạt. Số tiền là chuỗi số nguyên từ API (không float, không viết cứng).
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@taki/design-system";
import { toMinor, vnd } from "@taki/domain";
import { dmy, timeOf } from "@/lib/format";

/** Thẻ khối có tiêu đề trong thẻ (như "Cơ sở hoa hồng", "Hiệu quả theo đối tác"). */
export function G6Card({ title, actions, children, className, id }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} data-taki-card className={cn("min-w-0 rounded-xl border border-border bg-surface p-5 shadow-card md:p-6", className)}>
      {title || actions ? (
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          {title ? <h2 className="text-lg font-bold text-navy">{title}</h2> : <span />}
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Bộ lọc dạng nút trắng viền (ảnh M28/M29/M31/M32), là select thật để dùng bàn phím. */
export function FilterSelect({ label, value, onChange, options, id }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; id: string }) {
  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">{label}</label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full appearance-none rounded-lg border border-border bg-surface px-4 pr-9 text-[15px] font-semibold text-navy shadow-card outline-none focus:border-primary sm:w-auto"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <span aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted">▾</span>
    </div>
  );
}

export function FilterRow({ children }: { children: React.ReactNode }) {
  return <div className="mb-6 grid grid-cols-1 gap-3 sm:flex sm:flex-wrap">{children}</div>;
}

/** "2500000" → "2,5" (triệu, tối đa 2 chữ số thập phân, chỉ để hiển thị). */
export function millions(minor: string | null | undefined): string {
  if (minor === null || minor === undefined) return "Chưa xác định";
  const b = toMinor(minor);
  const neg = b < 0n;
  const a = neg ? -b : b;
  const whole = a / 1_000_000n;
  const frac = ((a % 1_000_000n) * 100n) / 1_000_000n;
  const f = frac ? `,${frac.toString().padStart(2, "0").replace(/0+$/, "")}` : "";
  return `${neg ? "−" : ""}${whole}${f}`;
}

/** "0" → "0 đồng" (văn bản câu). */
export function dongText(minor: string | null | undefined): string {
  if (minor === null || minor === undefined) return "Chưa xác định";
  return vnd(minor).replace(/ đ$/, " đồng");
}

export function asOfLabel(iso: string | null | undefined): string {
  if (!iso) return "Chưa rõ thời điểm";
  return `${dmy(iso)} · ${timeOf(iso)}`;
}

export function joinVi(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} và ${items[items.length - 1]}`;
}

/** Thanh ngang theo ảnh M01: nhãn trái, thanh màu, giá trị phải. */
export function BasisBars({ rows, summary }: { rows: { key: string; label: string; value: string | null; color: string; text: string }[]; summary: string }) {
  const max = rows.reduce((m, r) => (r.value !== null && toMinor(r.value) > m ? toMinor(r.value) : m), 1n);
  return (
    <div role="img" aria-label={summary} className="space-y-7 py-2">
      {rows.map((r) => {
        const v = r.value === null ? 0n : toMinor(r.value);
        const pct = Number((v * 1000n) / max) / 10;
        return (
          <div key={r.key} className="grid grid-cols-[110px_1fr_76px] items-center gap-3 sm:grid-cols-[170px_1fr_96px] sm:gap-4">
            <span className="text-[15px] text-muted">{r.label}</span>
            <div className="h-6 min-w-0">
              <div className="h-full rounded" style={{ width: `${Math.max(pct, v > 0n ? 2 : 0)}%`, background: r.color }} />
            </div>
            <span className="text-[15px] font-bold tabular-nums text-navy">{r.text}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Danh sách "Cần xử lý" chấm xanh, đường kẻ dưới mỗi mục. */
export function ActionList({ items, empty }: { items: { key: string; code: string; title: string; subtitle: string; detail?: string | null; href?: string | null }[]; empty: React.ReactNode }) {
  if (!items.length) return <>{empty}</>;
  return (
    <ul className="divide-y divide-border border-b border-border">
      {items.map((i) => {
        const body = (
          <span className="flex gap-3 py-4">
            <span aria-hidden className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" />
            <span className="min-w-0">
              <span className="block text-[15px] font-bold text-navy">{i.code} · {i.title}</span>
              <span className="mt-1.5 block text-sm text-muted">{i.subtitle}</span>
              {i.detail ? <span className="mt-0.5 block text-xs text-muted">{i.detail}</span> : null}
            </span>
          </span>
        );
        return <li key={i.key}>{i.href ? <Link href={i.href} className="block rounded-md hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary">{body}</Link> : body}</li>;
      })}
    </ul>
  );
}

/** Thẻ tab con của khu Quản trị (M31, M32). */
export function AdminTabs() {
  const path = usePathname();
  const tabs = [
    { href: "/admin/permissions", label: "Phân quyền và nhật ký", code: "M31" },
    { href: "/admin/integrations", label: "Kết nối và chất lượng dữ liệu", code: "M32" }
  ];
  return (
    <nav aria-label="Khu quản trị" className="mb-5 flex flex-wrap gap-2">
      {tabs.map((t) => {
        const active = path.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined} className={cn("inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-semibold", active ? "border-primary bg-primary-soft text-primary" : "border-border bg-surface text-navy hover:bg-subtle")}>
            {t.code} · {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Bảng đơn giản kiểu ảnh: đầu bảng nền xanh nhạt, hàng cao, chữ hàng đầu đậm; điện thoại cuộn ngang trong thẻ. */
export function G6Table({ head, rows, caption, minWidth = 640, empty }: { head: React.ReactNode[]; rows: { key: string; cells: React.ReactNode[] }[]; caption: string; minWidth?: number; empty?: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table data-taki-table className="w-full text-left text-[15px]" style={{ minWidth }}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="bg-table-head text-sm text-muted">
            {head.map((h, i) => <th key={i} scope="col" className="px-3 py-3.5 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-border border-b border-border">
          {rows.length ? rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, j) => <td key={j} className={cn("px-3 py-5 align-top", j === 0 && "font-bold text-navy")}>{c}</td>)}
            </tr>
          )) : (
            <tr><td colSpan={head.length} className="px-3 py-6">{empty ?? <span className="text-muted">Không có dữ liệu trong phạm vi lọc</span>}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
