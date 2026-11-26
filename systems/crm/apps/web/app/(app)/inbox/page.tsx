"use client";
/**
 * M17 Hộp thư khách hàng (máy tính: 3 cột hội thoại / khung chat / ngữ cảnh) và M38 Mobile hộp thư (<768px: danh sách → hội thoại).
 * ?id=<thread> mở hội thoại. Marketing và tài chính không có quyền đọc hội thoại (máy chủ trả 403).
 */
import * as React from "react";
import { MessageSquarePlus } from "lucide-react";
import { Button, Card, SegmentedControl, Select, StatusBadge } from "@taki/design-system";
import type { ResponseMeta } from "@taki/contracts";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { EmptyHint, SearchBox } from "@/components/common";
import { Conversation, NewThreadModal, ThreadContext, ThreadList, type ThreadDetail, type ThreadSummary } from "@/components/g4-inbox";
import { OfflineBanner, longDate, splitLocal, useIsMobile, type Connector } from "@/components/g4-shared";
import { useBadges, useChrome } from "@/components/shell";
import { api, qs, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface ListData { items: ThreadSummary[]; counts: { total: number; unread: number }; connectors: Connector[] }

export default function InboxPage() {
  const mobile = useIsMobile();
  const online = useOnline();
  const { session, can } = useSession();
  const { refresh: refreshBadges } = useBadges();
  const [url, setUrl] = useUrlState({ id: "", channel: "", filter: "all", q: "" });
  const tz = session?.current?.member.timezone || "Asia/Ho_Chi_Minh";
  const now = session?.now ?? new Date().toISOString();
  const today = splitLocal(now, tz).date;
  const canRead = can("inbox.read");
  useChrome(mobile && url.id ? { mobileBottomTabs: false } : {});
  const list = useApi<ListData>(session && canRead ? `/inbox/threads${qs({ channel: url.channel || null, owner: url.filter === "mine" ? "mine" : null, unread: url.filter === "unread" ? "1" : null, q: url.q || null })}` : null);
  const detail = useApi<ThreadDetail>(url.id && canRead ? `/inbox/threads/${url.id}` : null);
  const [creating, setCreating] = React.useState(false);
  useRealtime(["inbox.updated", "resync"], (e) => {
    list.reload();
    if (url.id && (!(e as any)?.data?.id || (e as any).data.id === url.id)) detail.reload();
  });
  // Mở hội thoại có tin chưa đọc → đánh dấu đã xem (badge hộp thư)
  const unread = detail.data?.unread_count ?? 0;
  React.useEffect(() => {
    if (!url.id || !unread) return;
    api.post(`/inbox/threads/${url.id}/read`, {}, `read-${url.id}-${Date.now()}`).then(() => { list.reload(); refreshBadges(); }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url.id, unread]);
  const changed = (t: ThreadDetail) => {
    detail.setData(t);
    list.reload();
  };

  if (session && !canRead) {
    return (
      <div>
        <PageHeader code={mobile ? "M38 · SALES DI ĐỘNG" : "M17"} title="Hộp thư khách hàng" />
        <Card><EmptyHint title="Bạn không có quyền đọc hội thoại khách hàng" description="Marketing và tài chính xem số liệu tổng hợp theo quyền; nội dung hội thoại chỉ dành cho người được giao xử lý khách." /></Card>
      </div>
    );
  }

  const filters = (
    <div className="space-y-2 border-b border-border px-4 py-3">
      <SearchBox value={url.q} onChange={(v) => setUrl({ q: v || null })} placeholder="Tìm tên, mã khách, nội dung" label="Tìm hội thoại" />
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl label="Lọc hội thoại" value={url.filter as "all" | "unread" | "mine"} onChange={(v) => setUrl({ filter: v === "all" ? null : v })} options={[{ key: "all", label: "Tất cả" }, { key: "unread", label: "Chưa đọc" }, { key: "mine", label: "Của tôi" }]} />
        <Select aria-label="Kênh" value={url.channel} onChange={(e) => setUrl({ channel: e.target.value || null })} className="h-9 w-auto">
          <option value="">Mọi kênh</option>
          <option value="email">Email</option>
          <option value="zalo">Zalo OA</option>
        </Select>
      </div>
    </div>
  );

  const header = (
    <PageHeader
      code={mobile ? "M38 · SALES DI ĐỘNG" : "M17"}
      title="Hộp thư khách hàng"
      subtitle={mobile ? longDate(today) : "Kênh · Theo quyền và phạm vi được cấp"}
      actions={can("inbox.send") ? <Button variant="primary" icon={<MessageSquarePlus className="h-4 w-4" />} onClick={() => setCreating(true)}>Hội thoại mới</Button> : null}
    />
  );

  if (mobile) {
    return (
      <div>
        {url.id ? null : header}
        <OfflineBanner online={online} />
        {url.id ? (
          <ApiState state={detail}>
            {(t) => (
              <div data-taki-fill className="-mx-4 -my-5 flex h-[calc(100dvh-64px)] flex-col bg-surface">
                <div className="flex flex-wrap gap-2 px-4 pt-3">
                  <StatusBadge tone="info">{t.title}</StatusBadge>
                  <StatusBadge tone="neutral">{t.channel_label} · {t.connector.can_send ? "Demo" : "Chưa kết nối"}</StatusBadge>
                </div>
                <Conversation thread={t} tz={tz} today={today} onChanged={changed} onBack={() => setUrl({ id: null })} mobile />
              </div>
            )}
          </ApiState>
        ) : (
          <Card bodyClassName="p-0">
            {filters}
            <ApiState state={list}>{(d) => <ThreadList items={d.items} selectedId={null} onSelect={(id) => setUrl({ id })} tz={tz} today={today} />}</ApiState>
          </Card>
        )}
        <NewThreadModal open={creating} onClose={() => setCreating(false)} connectors={list.data?.connectors ?? []} onCreated={(t) => { setCreating(false); setUrl({ id: t.id }); list.reload(); }} />
      </div>
    );
  }

  return (
    <div>
      {header}
      <div className="mb-4 space-y-2">
        <OfflineBanner online={online} />
        <MetaBar meta={list.meta as ResponseMeta | null} onRefresh={list.reload} label="Hộp thư tính đến" />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)_320px]">
        <Card title={`Hội thoại${list.data ? ` (${list.data.counts.total})` : ""}`} subtitle={list.data?.counts.unread ? `${list.data.counts.unread} tin chưa đọc` : undefined} bodyClassName="p-0">
          {filters}
          <div className="max-h-[calc(100vh-330px)] min-h-[320px] overflow-y-auto">
            <ApiState state={list}>{(d) => <ThreadList items={d.items} selectedId={url.id || null} onSelect={(id) => setUrl({ id })} tz={tz} today={today} />}</ApiState>
          </div>
        </Card>
        <Card bodyClassName="p-0" className="min-h-[560px]">
          {url.id ? (
            <ApiState state={detail}>{(t) => <div className="flex h-[calc(100vh-260px)] min-h-[560px] flex-col"><Conversation thread={t} tz={tz} today={today} onChanged={changed} /></div>}</ApiState>
          ) : <EmptyHint title="Chọn một hội thoại" description="Tin khách hiển thị dạng văn bản thuần; câu dạng chỉ dẫn được gắn cờ và không thực thi." />}
        </Card>
        <Card title="Ngữ cảnh" className="lg:col-span-2 xl:col-span-1">
          {url.id && detail.data ? <ThreadContext thread={detail.data} onChanged={changed} /> : <p className="text-sm text-muted">Hồ sơ khách, cơ hội, báo giá và quyền liên hệ hiển thị khi chọn hội thoại.</p>}
        </Card>
      </div>
      <NewThreadModal open={creating} onClose={() => setCreating(false)} connectors={list.data?.connectors ?? []} onCreated={(t) => { setCreating(false); setUrl({ id: t.id }); list.reload(); }} />
    </div>
  );
}
