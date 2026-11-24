"use client";
/**
 * M33 Tri thức trên di động: tài liệu gần đây, việc của tôi, tìm kiếm, bộ sưu tập. Cùng quyền và nguồn dữ liệu với máy tính
 * (GET /m/home); không có kho riêng. Cột tối đa max-w-md, chữ ≥16px, vùng chạm ≥44px, nút chính ở đáy nội dung.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, FolderOpen, Search } from "lucide-react";
import { Button, Card, StatusBadge } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, NoteBox } from "@/components/common";
import { toneOf, type MobileHome } from "@/components/g6-common";
import { useApi } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

export default function MobileHomePage() {
  const router = useRouter();
  const state = useApi<MobileHome>("/m/home");
  const online = useOnline();
  const [q, setQ] = React.useState("");
  useRealtime(["document.updated", "release.updated", "reading.updated", "approval.updated", "resync"], () => state.reload());
  return (
    <div className="mx-auto max-w-md text-base">
      <PageHeader code="M33" title="Tri thức trên di động" subtitle="Nguồn rõ · Phiên bản đúng · Đúng quyền" />
      {!online && state.data ? <p role="status" className="mb-3 rounded-lg bg-warning-soft px-4 py-3 text-base text-warning">Đang ngoại tuyến: hiển thị dữ liệu đã tải lúc {timeOf(state.data.as_of)} {dmy(state.data.as_of)}. Không xếp hàng thao tác duyệt hay thu hồi.</p> : null}
      <ApiState state={state} skeletonRows={6}>
        {(d) => (
          <div className="space-y-4">
            <Card title="Thông tin đang xem" bodyClassName="px-5 py-2">
              <dl className="divide-y divide-border">
                {d.recent.map((r) => (
                  <div key={r.document_id} className="py-3">
                    <dt className="text-base text-muted">{r.title}</dt>
                    <dd>
                      <Link href={`/documents/${r.document_id}`} className="flex min-h-[44px] items-center justify-between gap-2 text-lg font-bold text-navy hover:text-primary">
                        <span>{r.version_label} · {r.space_name}</span>
                        <ChevronRight className="h-5 w-5 text-muted" aria-hidden />
                      </Link>
                      <span className="text-sm text-muted">{r.code} · {r.reason}</span>
                    </dd>
                  </div>
                ))}
                {!d.recent.length ? <div className="py-3 text-base text-muted">Chưa có tài liệu hiện hành trong phạm vi của bạn</div> : null}
                <div className="py-3">
                  <dt className="text-base text-muted">Việc cần làm</dt>
                  <dd className="text-lg font-bold text-navy">{d.work.items[0]?.title ?? "Không có việc đang chờ bạn"}</dd>
                  {d.work.total > 1 ? <dd className="text-sm text-muted">và {d.work.total - 1} việc khác</dd> : null}
                </div>
                {d.demo ? (
                  <div className="py-3">
                    <dt className="text-base text-muted">Ghi chú</dt>
                    <dd className="text-lg font-bold text-navy">Dữ liệu mô phỏng</dd>
                  </div>
                ) : null}
              </dl>
            </Card>

            <form role="search" onSubmit={(e) => { e.preventDefault(); router.push(`/m/search${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`); }} className="relative">
              <label htmlFor="m-search" className="sr-only">Tìm tài liệu trong phạm vi của bạn</label>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden />
              <input id="m-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm tài liệu, SOP trong phạm vi của bạn" className="h-12 w-full rounded-lg border border-border bg-surface pl-10 pr-3 text-base outline-none focus:border-primary" />
            </form>

            {d.work.items.length ? (
              <Card title="Việc của tôi" bodyClassName="px-5 py-1">
                <ul className="divide-y divide-border">
                  {d.work.items.map((w) => (
                    <li key={w.id}>
                      <Link href={w.href} className="flex min-h-[56px] items-center justify-between gap-3 py-2">
                        <span className="min-w-0">
                          <span className="block text-base font-semibold text-navy">{w.title}</span>
                          <span className="block text-sm text-muted">{w.detail}</span>
                        </span>
                        <StatusBadge tone={toneOf(w.tone)}>{w.status_label}</StatusBadge>
                      </Link>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}

            <Card title="Bộ sưu tập" bodyClassName="px-5 py-1">
              {d.collections.length ? (
                <ul className="divide-y divide-border">
                  {d.collections.map((c) => (
                    <li key={c.id}>
                      <Link href={`/collections?id=${c.id}`} className="flex min-h-[52px] items-center gap-3 text-base text-navy hover:text-primary">
                        <FolderOpen className="h-5 w-5 shrink-0 text-primary" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{c.name}</span>
                        <span className="shrink-0 text-sm text-muted">{c.documents_in_scope} tài liệu</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyHint title="Chưa có bộ sưu tập trong phạm vi" />
              )}
            </Card>

            <NoteBox>{d.note}</NoteBox>
            <Button variant="primary" size="lg" className="w-full text-base" onClick={() => router.push("/my-work")}>Mở việc của tôi</Button>
          </div>
        )}
      </ApiState>
    </div>
  );
}
