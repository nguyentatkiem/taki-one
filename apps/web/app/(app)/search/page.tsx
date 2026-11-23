"use client";
/**
 * Tìm kiếm toàn cục (đặc tả mục 4): tên có hoặc không dấu, mã bản ghi, email hoặc điện thoại đã chuẩn hoá trên lead, khách hàng, cơ hội.
 * Máy chủ áp dụng quyền trước khi đếm và hiển thị; số đếm không gồm bản ghi bạn không được xem.
 */
import * as React from "react";
import Link from "next/link";
import { Building2, Columns3, Search, User } from "lucide-react";
import { Card, Notice, StatusBadge } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, Money, type MemberLite } from "@/components/common";
import { useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

interface Hit { type: string; id: string; code: string; title: string; subtitle: string | null; contact?: string | null; status: string; status_label: string; owner: MemberLite | null; amount?: string | null; currency?: string; is_test?: boolean; link: string }
interface Group { total: number; items: Hit[]; available: boolean; reason?: string }
interface Result { q: string; interpreted: { folded: string; phone: string | null; email: string | null; code: string | null }; total: number; groups: Record<string, Group> }

const GROUPS: { key: string; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: "customer", label: "Khách hàng", icon: Building2 },
  { key: "lead", label: "Lead", icon: User },
  { key: "opportunity", label: "Cơ hội", icon: Columns3 }
];

export default function SearchPage() {
  const { session } = useSession();
  const [url, setUrl] = useUrlState({ q: "", type: "" });
  const [q, setQ] = React.useState(url.q);
  React.useEffect(() => setQ(url.q), [url.q]);
  const ready = url.q.trim().length >= 2;
  const state = useApi<Result>(session?.current && ready ? `/search?q=${encodeURIComponent(url.q.trim())}&limit=20${url.type ? `&types=${url.type}` : ""}` : null);
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader code="Tìm kiếm" title="Tìm kiếm toàn cục" subtitle="Khách hàng, lead, cơ hội · Chỉ bản ghi bạn được xem" />
      <form role="search" className="mb-5 flex gap-2" onSubmit={(e) => { e.preventDefault(); setUrl({ q: q.trim() || null }); }}>
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden />
          <label htmlFor="g2-search" className="sr-only">Từ khoá tìm kiếm</label>
          <input id="g2-search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tên (có hoặc không dấu), mã KH/LD/OPP, email, số điện thoại" className="h-12 w-full rounded-lg border border-border-strong bg-surface pl-10 pr-3 text-base outline-none focus:border-primary" />
        </div>
        <button type="submit" className="h-12 rounded-lg bg-primary px-5 text-base font-semibold text-white">Tìm</button>
      </form>
      <div role="tablist" aria-label="Loại bản ghi" className="mb-4 flex flex-wrap gap-2">
        {[{ key: "", label: "Tất cả" }, ...GROUPS].map((g) => {
          const n = g.key ? state.data?.groups[g.key]?.total : state.data?.total;
          return <button key={g.key || "all"} role="tab" aria-selected={url.type === g.key} type="button" onClick={() => setUrl({ type: g.key || null })} className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${url.type === g.key ? "border-primary bg-primary-soft text-primary" : "border-border-strong text-muted"}`}>{g.label}{n !== undefined ? ` (${n})` : ""}</button>;
        })}
      </div>
      {!ready ? <Card><EmptyHint icon={<Search className="h-6 w-6" />} title="Nhập ít nhất 2 ký tự để tìm" description="Ví dụ: minh an, KH-001, 0912 000 101, an.pham@minhan.example" /></Card> : (
        <ApiState state={state}>
          {(d) => (
            <div className="space-y-5">
              {d.interpreted.phone || d.interpreted.email ? <p className="text-sm text-muted">Đã chuẩn hoá: {[d.interpreted.phone && `điện thoại ${d.interpreted.phone}`, d.interpreted.email && `email ${d.interpreted.email}`].filter(Boolean).join(" · ")}</p> : null}
              {d.total === 0 ? <Card><EmptyHint title="Không có kết quả trong phạm vi bạn được xem" description="Thử từ khoá khác hoặc số điện thoại/email đầy đủ." /></Card> : null}
              {GROUPS.filter((g) => d.groups[g.key] && (!url.type || url.type === g.key)).map((g) => {
                const grp = d.groups[g.key];
                const Icon = g.icon;
                if (!grp.available) return <Notice key={g.key} tone="info" title={`${g.label}: ${grp.reason ?? "không khả dụng"}`} />;
                if (!grp.total) return null;
                return (
                  <Card key={g.key} title={`${g.label} (${grp.total})`} icon={<Icon className="h-5 w-5" />} bodyClassName="p-0">
                    <ul className="divide-y divide-border">
                      {grp.items.map((h) => (
                        <li key={h.id}>
                          <Link href={h.link} className="flex min-h-14 flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-subtle">
                            <span className="min-w-0">
                              <span className="block font-semibold text-navy">{h.title}{h.is_test ? <span className="ml-2 text-xs font-normal text-muted">(kiểm thử)</span> : null}</span>
                              <span className="block text-sm text-muted">{h.code}{h.subtitle ? ` · ${h.subtitle}` : ""}{h.contact ? ` · ${h.contact}` : ""}{h.owner ? ` · ${h.owner.display_name}` : ""}</span>
                            </span>
                            <span className="flex items-center gap-2">{h.amount ? <Money value={h.amount} currency={h.currency} short /> : null}<StatusBadge tone="info">{h.status_label}</StatusBadge></span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                    {grp.total > grp.items.length ? <p className="border-t border-border px-4 py-2 text-xs text-muted">Hiển thị {grp.items.length}/{grp.total}. {g.key === "customer" ? <Link className="text-primary hover:underline" href={`/customers?q=${encodeURIComponent(d.q)}`}>Mở danh sách khách hàng</Link> : "Thu hẹp từ khoá để xem chính xác hơn."}</p> : null}
                  </Card>
                );
              })}
              <MetaBar meta={state.meta} />
            </div>
          )}
        </ApiState>
      )}
    </div>
  );
}
