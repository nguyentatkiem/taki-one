"use client";
/**
 * Tìm kiếm toàn cục (ô "Tìm đối tác, đơn, bảng kê..." ở thanh trên): GET /search?q= theo đúng phạm vi quyền của người xem
 * (đối tác, đơn, bảng kê, đợt chi, khiếu nại, rủi ro, bút toán). Không lộ đối tượng ngoài phạm vi hay doanh nghiệp khác.
 */
import * as React from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button, LoadingBlock } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint } from "@/components/common";
import { G6Card } from "@/components/g6-ui";
import { qs, useApi } from "@/lib/api";

interface Result { q: string; total: number; hint?: string; groups: { key: string; label: string; items: { code: string; title: string; subtitle: string | null; href: string }[] }[] }

export default function SearchPage() {
  return (
    <React.Suspense fallback={<LoadingBlock rows={4} />}>
      <SearchInner />
    </React.Suspense>
  );
}

function SearchInner() {
  const router = useRouter();
  const sp = useSearchParams();
  const f = { q: sp.get("q") ?? "" };
  const setF = (patch: { q: string | null }) => router.push(patch.q ? `/search${qs({ q: patch.q })}` : "/search");
  const [text, setText] = React.useState(f.q);
  React.useEffect(() => setText(f.q), [f.q]);
  const state = useApi<Result>(f.q.trim().length >= 2 ? `/search${qs({ q: f.q.trim() })}` : null);
  return (
    <div>
      <PageHeader title="Tìm kiếm" subtitle="Đối tác, đơn, bảng kê · Theo phạm vi được cấp" />
      <form role="search" className="mb-6 flex gap-2" onSubmit={(e) => { e.preventDefault(); setF({ q: text.trim() || null }); }}>
        <label htmlFor="search-page-q" className="sr-only">Từ khoá tìm kiếm</label>
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <input id="search-page-q" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ví dụ: P-001, An Phát, O-004, ST-001, PB-001" className="h-11 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-[15px] outline-none focus:border-primary" />
        </div>
        <Button type="submit" variant="primary" disabledReason={text.trim().length < 2 ? "Nhập tối thiểu 2 ký tự" : null}>Tìm</Button>
      </form>
      {f.q.trim().length < 2 ? (
        <G6Card><EmptyHint icon={<Search className="h-5 w-5" aria-hidden />} title="Nhập từ khoá" description="Tìm theo mã hoặc tên (có dấu hoặc không dấu). Kết quả chỉ gồm dữ liệu trong phạm vi quyền của bạn." /></G6Card>
      ) : (
        <ApiState state={state}>
          {(d) => d.total === 0 ? (
            <G6Card><EmptyHint title="Không có kết quả trong phạm vi" description={`Không tìm thấy "${d.q}" trong dữ liệu bạn được xem.`} /></G6Card>
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {d.groups.map((g) => (
                <G6Card key={g.key} title={`${g.label} · ${g.items.length}`}>
                  <ul className="divide-y divide-border">
                    {g.items.map((i) => (
                      <li key={i.code}>
                        <Link href={i.href} className="flex min-h-11 flex-col justify-center rounded-md px-2 py-2.5 hover:bg-subtle">
                          <span className="font-semibold text-navy">{i.title}</span>
                          {i.subtitle ? <span className="text-sm text-muted">{i.subtitle}</span> : null}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </G6Card>
              ))}
            </div>
          )}
        </ApiState>
      )}
    </div>
  );
}
