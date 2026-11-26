"use client";
/**
 * M11 Bảng tin công ty + M35 bố cục điện thoại (<768px).
 * Tabs Tất cả/Công ty/Phòng ban/Cộng đồng/Đang theo dõi, sắp xếp Mới nhất/Quan trọng (không dùng thuật toán tối đa hoá thời gian lướt),
 * vùng riêng "Cần xác nhận" cho thông báo bắt buộc, bài ghim, cột phải Cộng đồng, CTA Viết bài.
 */
import * as React from "react";
import Link from "next/link";
import { PenSquare, Plus, RefreshCw, Users } from "lucide-react";
import { Button, EmptyState, SegmentedControl, Tabs, cn } from "@taki/design-system";
import { api, useApi, qs } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { ApiState, PageHeader } from "./page";
import { CommunityIcon, PendingAnnouncements, PinnedNotice, PostCard, errorText, useQueryState, type CommunityView, type FeedData, type PendingAnnouncement, type PostView } from "./g5-shared";

type Tab = "all" | "company" | "department" | "community" | "following";
const TABS: { key: Tab; label: string }[] = [
  { key: "all", label: "Tất cả" },
  { key: "company", label: "Công ty" },
  { key: "department", label: "Phòng ban" },
  { key: "community", label: "Cộng đồng" },
  { key: "following", label: "Đang theo dõi" }
];

const EMPTY: Record<Tab, string> = {
  all: "Chưa có bài viết nào trong phạm vi bạn được xem.",
  company: "Chưa có bài viết toàn công ty.",
  department: "Phòng ban của bạn chưa có bài viết.",
  community: "Tham gia cộng đồng để xem bài viết chuyên môn.",
  following: "Bài bạn viết, lưu, bình luận hoặc bày tỏ cảm xúc sẽ hiện ở đây."
};

function CommunitiesAside() {
  const { can } = useSession();
  const st = useApi<{ items: CommunityView[]; total: number }>("/communities");
  return (
    <section className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-labelledby="feed-communities">
      <div className="flex items-center justify-between">
        <h2 id="feed-communities" className="font-bold text-navy">Cộng đồng</h2>
        <Link href="/communities" className="text-sm font-semibold text-primary hover:underline">Xem tất cả</Link>
      </div>
      {st.data ? (
        <ul className="mt-3 space-y-3">
          {st.data.items.slice(0, 5).map((c) => (
            <li key={c.id}>
              <Link href={`/communities?community=${c.id}`} className="flex items-center gap-3 rounded-md p-1 hover:bg-subtle">
                <CommunityIcon icon={c.icon} color={c.color} size={36} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-navy">{c.name}</span>
                  <span className="block text-xs text-muted">{c.member_count.toLocaleString("vi-VN")} thành viên{c.my_status === "active" ? " · Đã tham gia" : c.my_status === "pending" ? " · Chờ duyệt" : ""}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : st.error ? (
        <p className="mt-3 text-sm text-muted">{errorText(st.error)}</p>
      ) : (
        <div className="mt-3 h-40 animate-pulse rounded-md bg-subtle" />
      )}
      <div className="mt-4">
        {can("community.create") ? (
          <Link href="/communities?create=1" className="flex h-10 w-full items-center justify-center gap-2 rounded-md border border-primary/40 text-sm font-semibold text-primary hover:bg-primary-soft"><Plus className="h-4 w-4" aria-hidden />Tạo cộng đồng</Link>
        ) : (
          <div className="[&>span]:flex [&>span]:w-full"><Button className="w-full" icon={<Plus className="h-4 w-4" />} disabledReason="Chỉ người có quyền quản lý cộng đồng (truyền thông nội bộ, nhân sự) được tạo cộng đồng">Tạo cộng đồng</Button></div>
        )}
      </div>
    </section>
  );
}

export function FeedScreen() {
  const { can } = useSession();
  const [f, setF] = useQueryState({ tab: "all", sort: "latest" });
  const tab = (TABS.some((t) => t.key === f.tab) ? f.tab : "all") as Tab;
  const sort = f.sort === "important" ? "important" : "latest";
  const path = `/feed${qs({ tab, sort })}`;
  const st = useApi<FeedData>(path);
  const pending = useApi<PendingAnnouncement[]>("/announcements/pending");
  const [more, setMore] = React.useState<PostView[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [fresh, setFresh] = React.useState(false);
  const [moreError, setMoreError] = React.useState<string | null>(null);

  // Mỗi lần tải trang đầu (đổi bộ lọc hoặc tải lại) thì bỏ các trang đã nối thêm; cập nhật tại chỗ một bài không làm mất trang
  React.useEffect(() => {
    setMore([]);
    setCursor(st.page?.next_cursor ?? null);
    setFresh(false);
  }, [st.page, path]);

  const shown = React.useMemo(() => [...(st.data?.items ?? []), ...more], [st.data, more]);
  const replace = React.useCallback((p: PostView) => {
    st.setData((d) => (d ? { pinned: d.pinned.map((x) => (x.id === p.id ? p : x)), items: d.items.map((x) => (x.id === p.id ? p : x)) } : d));
    setMore((xs) => xs.map((x) => (x.id === p.id ? p : x)));
  }, [st]);

  useRealtime(["post.updated", "resync"], (e) => {
    const id = e.data?.id as string | undefined;
    if (e.type === "resync") { st.reload(); pending.reload(); return; }
    if (!id) return;
    const known = shown.some((p) => p.id === id) || st.data?.pinned.some((p) => p.id === id);
    if (known) api.get<PostView>(`/posts/${id}`).then((r) => replace(r.data)).catch(() => st.reload());
    else if (e.data?.change === "created") setFresh(true);
  });
  useRealtime(["card.updated", "notification.created"], () => pending.reload());

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const r = await api.get<FeedData>(`${path}&cursor=${encodeURIComponent(cursor)}`);
      setMore((xs) => [...xs, ...r.data.items]);
      setCursor(r.page?.next_cursor ?? null);
    } catch (e) {
      setMoreError(errorText(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const canPost = can("feed.post");
  const compose = canPost ? (
    <Link href="/feed/compose" className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-strong"><PenSquare className="h-4 w-4" aria-hidden />Viết bài</Link>
  ) : (
    <Button variant="primary" icon={<PenSquare className="h-4 w-4" />} disabledReason="Tài khoản của bạn chưa có quyền đăng bài">Viết bài</Button>
  );

  return (
    <div className="-mx-4 -mt-4 md:mx-0 md:mt-0">
      {/* Máy tính / máy tính bảng */}
      <div className="hidden md:block">
        <PageHeader title="Bảng tin công ty" subtitle="Tin công ty, phòng ban và cộng đồng chuyên môn trong phạm vi bạn được xem" actions={compose} />
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <Tabs tabs={TABS} value={tab} onChange={(v) => setF({ tab: v === "all" ? null : v })} className="min-w-0 flex-1" />
          <SegmentedControl label="Sắp xếp bảng tin" options={[{ key: "latest", label: "Mới nhất" }, { key: "important", label: "Quan trọng" }]} value={sort} onChange={(v) => setF({ sort: v === "latest" ? null : v })} />
        </div>
      </div>
      {/* Điện thoại (M35) */}
      <div className="bg-primary px-4 pb-3 pt-1 text-white md:hidden">
        <div className="flex items-center justify-between">
          <h1 className="text-[22px] font-extrabold">Bảng tin</h1>
          <Link href="/communities" className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-2 text-sm font-semibold text-white/90"><Users className="h-5 w-5" aria-hidden />Cộng đồng</Link>
        </div>
      </div>
      <div className="taki-sticky-top sticky top-14 z-20 flex gap-2 overflow-x-auto border-b border-border bg-surface px-4 py-2.5 md:hidden" role="tablist" aria-label="Lọc bảng tin">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setF({ tab: t.key === "all" ? null : t.key })} className={cn("min-h-[40px] shrink-0 rounded-full border px-4 text-sm font-semibold", tab === t.key ? "border-primary bg-primary text-white" : "border-border-strong bg-surface text-navy")}>
            {t.label}
          </button>
        ))}
        <button type="button" onClick={() => setF({ sort: sort === "latest" ? "important" : null })} className="min-h-[40px] shrink-0 rounded-full border border-border-strong px-4 text-sm font-semibold text-navy" aria-label={`Sắp xếp: ${sort === "latest" ? "Mới nhất" : "Quan trọng"}, bấm để đổi`}>
          {sort === "latest" ? "Mới nhất" : "Quan trọng"}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_300px] lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-0 md:space-y-4">
          {pending.data?.length ? <PendingAnnouncements items={pending.data} /> : null}
          {fresh ? (
            <button type="button" onClick={() => st.reload()} className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary-soft py-2.5 text-sm font-semibold text-primary"><RefreshCw className="h-4 w-4" aria-hidden />Có bài viết mới, bấm để tải</button>
          ) : null}
          <ApiState state={st}>
            {(d) => (
              <>
                {d.pinned.map((p) =>
                  p.kind === "announcement" ? (
                    <div key={p.id} className="px-4 py-3 md:p-0"><PinnedNotice post={p} /></div>
                  ) : (
                    <div key={p.id} className="mt-2 md:mt-0"><PostCard post={p} /></div>
                  )
                )}
                {shown.length ? (
                  shown.map((p) => <div key={p.id} className="mt-2 md:mt-0"><PostCard post={p} /></div>)
                ) : !d.pinned.length ? (
                  <div className="rounded-lg border border-border bg-surface">
                    <EmptyState title="Chưa có bài viết" description={EMPTY[tab]} action={tab === "community" ? <Link href="/communities" className="text-sm font-semibold text-primary">Khám phá cộng đồng</Link> : canPost ? <Link href="/feed/compose" className="text-sm font-semibold text-primary">Viết bài đầu tiên</Link> : undefined} />
                  </div>
                ) : null}
                {cursor ? (
                  <div className="flex flex-col items-center gap-1 py-3">
                    <Button onClick={loadMore} loading={loadingMore}>Tải thêm bài viết</Button>
                    {moreError ? <p className="text-xs text-danger" role="alert">{moreError}</p> : null}
                  </div>
                ) : shown.length ? (
                  <p className="py-3 text-center text-xs text-muted">Bạn đã xem hết bài viết trong mục này.</p>
                ) : null}
              </>
            )}
          </ApiState>
        </div>
        <aside className="hidden space-y-4 md:block">
          <CommunitiesAside />
        </aside>
      </div>

      {canPost ? (
        <Link href="/feed/compose" className="fixed bottom-20 right-4 z-30 grid h-14 w-14 place-items-center rounded-full bg-primary text-white shadow-lg md:hidden" aria-label="Viết bài">
          <PenSquare className="h-6 w-6" aria-hidden />
        </Link>
      ) : null}
    </div>
  );
}
