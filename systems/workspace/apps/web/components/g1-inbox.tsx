"use client";
/**
 * G1 Chat: M02 hộp thư (máy tính: danh sách ~300px + hội thoại gần nhất ở giữa) và M33 (điện thoại: chỉ danh sách, header xanh "Hộp thư").
 * Bộ lọc Tất cả / Chưa đọc (n) / Cá nhân / Nhóm, tìm nhanh (bỏ dấu), bản nháp, nhắc tên, ghim, tắt tiếng; CTA Tin nhắn mới.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AtSign, BellOff, MessageSquarePlus, Pin, Search, Users, UsersRound } from "lucide-react";
import { Button, EmptyState, ErrorState, LoadingBlock, cn } from "@taki/design-system";
import { useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { chatTime } from "@/lib/format";
import { useChrome } from "./shell";
import { Avatar } from "./common";
import { ConversationView } from "./g1-conversation";
import { G02Card, G02Hero, G02TaskPanel, useIsLg } from "./g02-layout";
import { ackDelivered, CHAT_HEIGHT, ConvIcon, lastConversationKey, safeLocal, useIsMobile, useServerNow, type ConvListItem } from "./g1-shared";

type Filter = "all" | "unread" | "dm" | "group";

export function InboxList({ selectedId, onSelect, mobile }: { selectedId: string | null; onSelect: (c: ConvListItem) => void; mobile: boolean }) {
  const { can, session } = useSession();
  const now = useServerNow();
  const [filter, setFilter] = React.useState<Filter>(() => safeLocal(() => (window.sessionStorage.getItem("taki.g1.filter") as Filter) || "all", "all"));
  const [q, setQ] = React.useState("");
  const [dq, setDq] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  React.useEffect(() => safeLocal(() => window.sessionStorage.setItem("taki.g1.filter", filter), undefined), [filter]);
  const st = useApi<{ items: ConvListItem[]; counts: { all: number; unread: number; dm: number; group: number } }>(`/conversations?filter=${filter}${dq ? `&q=${encodeURIComponent(dq)}` : ""}`);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const reload = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => st.reload(), 300);
  };
  useRealtime(["message.created", "message.updated", "conversation.updated", "receipt.updated", "resync"], (e) => {
    if (e.type === "message.created" && e.data.sender_member_id !== session?.current?.member.id && e.data.conversation_id) ackDelivered(e.data.conversation_id, Number(e.data.seq));
    if (e.type === "receipt.updated" && e.data.member_id !== session?.current?.member.id) return;
    reload();
  });
  // Thiết bị này đã nhận các tin mới trong danh sách
  React.useEffect(() => {
    for (const c of st.data?.items ?? []) if (c.last_seq > c.last_delivered_seq) ackDelivered(c.id, c.last_seq);
  }, [st.data]);
  const counts = st.data?.counts;
  const chips: { key: Filter; label: string }[] = [
    { key: "all", label: "Tất cả" },
    { key: "unread", label: `Chưa đọc${counts ? ` (${counts.unread})` : ""}` },
    { key: "dm", label: "Cá nhân" },
    { key: "group", label: "Nhóm" }
  ];
  const canGroup = can("chat.create_group") || can("chat.create_channel");
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {mobile ? (
        <div className="shrink-0 bg-primary px-4 pb-4 pt-[max(env(safe-area-inset-top),12px)] text-white">
          <div className="flex items-center justify-between">
            <h1 className="text-[22px] font-extrabold">Hộp thư</h1>
            <div className="flex items-center">
              {canGroup ? <Link href="/chat/new-group" className="grid h-11 w-11 place-items-center rounded-lg hover:bg-white/10" aria-label="Tạo nhóm hoặc kênh"><UsersRound className="h-5 w-5" aria-hidden /></Link> : null}
              <Link href="/chat/new" className="grid h-11 w-11 place-items-center rounded-lg hover:bg-white/10" aria-label="Tin nhắn mới"><MessageSquarePlus className="h-5 w-5" aria-hidden /></Link>
            </div>
          </div>
          <label className="relative mt-2 block">
            <span className="sr-only">Tìm kiếm cuộc trò chuyện, thành viên</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm kiếm cuộc trò chuyện, thành viên…" className="h-11 w-full rounded-xl bg-surface pl-9 pr-3 text-[15px] text-text outline-none" />
          </label>
        </div>
      ) : (
        <div className="shrink-0 space-y-3 border-b border-border px-4 pb-3 pt-4">
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-extrabold text-navy">Chat</h1>
            <div className="flex items-center gap-1">
              {canGroup ? <Link href="/chat/new-group" className="grid h-9 w-9 place-items-center rounded-lg text-navy hover:bg-subtle" aria-label="Tạo nhóm hoặc kênh" title="Tạo nhóm hoặc kênh"><UsersRound className="h-5 w-5" aria-hidden /></Link> : null}
              <Link href="/chat/new" className="grid h-9 w-9 place-items-center rounded-lg text-navy hover:bg-subtle" aria-label="Tin nhắn mới" title="Tin nhắn mới"><MessageSquarePlus className="h-5 w-5" aria-hidden /></Link>
            </div>
          </div>
          <label className="relative block">
            <span className="sr-only">Tìm kiếm cuộc trò chuyện, thành viên</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm kiếm cuộc trò chuyện, thành viên…" className="h-10 w-full rounded-lg border border-border bg-bg pl-9 pr-3 text-sm outline-none focus:border-primary focus:bg-surface" />
          </label>
        </div>
      )}
      <div className="flex shrink-0 gap-2 overflow-x-auto px-4 py-3" role="tablist" aria-label="Lọc hội thoại">
        {chips.map((c) => (
          <button key={c.key} type="button" role="tab" aria-selected={filter === c.key} onClick={() => setFilter(c.key)} className={cn("h-11 shrink-0 rounded-full border px-3.5 text-sm font-semibold md:h-8", filter === c.key ? "border-primary bg-primary text-white" : "border-border bg-surface text-navy hover:bg-subtle")}>
            {c.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {st.error ? <div className="p-4"><ErrorState message={st.error.message} code={st.error.code} requestId={st.error.requestId} onRetry={st.reload} /></div> : !st.data ? <div className="p-4"><LoadingBlock rows={6} label="Đang tải hộp thư" /></div> : st.data.items.length ? (
          <ul aria-label="Danh sách hội thoại">
            {st.data.items.map((c) => <InboxRow key={c.id} c={c} now={now} active={c.id === selectedId} onSelect={onSelect} mobile={mobile} />)}
          </ul>
        ) : (
          <EmptyState
            title={dq ? "Không tìm thấy hội thoại" : filter === "unread" ? "Bạn đã đọc hết tin nhắn" : "Chưa có cuộc trò chuyện"}
            description={dq ? "Thử tên khác, có dấu hoặc không dấu." : "Bắt đầu nhắn tin với đồng nghiệp hoặc tạo nhóm làm việc."}
            action={<Link href="/chat/new" className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-semibold text-white">Tin nhắn mới</Link>}
          />
        )}
      </div>
    </div>
  );
}

function InboxRow({ c, now, active, onSelect, mobile }: { c: ConvListItem; now: string; active: boolean; onSelect: (c: ConvListItem) => void; mobile: boolean }) {
  const unread = c.unread_count > 0 || c.marked_unread;
  const sender = c.kind !== "dm" && c.last_sender ? (c.last_sender_is_me ? "Bạn" : c.last_sender.display_name) : c.last_sender_is_me ? "Bạn" : null;
  const preview = c.last_message_preview ? `${sender ? `${sender}: ` : ""}${c.last_message_preview}` : c.status === "archived" ? "Nhóm đã lưu trữ" : "Chưa có tin nhắn";
  const href = `/chat/${c.id}`;
  const body = (
    <>
      {mobile ? <span className={cn("mt-5 h-2 w-2 shrink-0 rounded-full", unread ? "bg-primary" : "bg-transparent")} aria-hidden /> : null}
      {c.kind === "dm" ? <Avatar member={c.peer} size={mobile ? 48 : 42} showPresence /> : <ConvIcon icon={c.icon} kind={c.kind} size={mobile ? 48 : 42} />}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={cn("min-w-0 flex-1 truncate text-[15px] text-navy", unread ? "font-bold" : "font-semibold")}>{c.name}</span>
          {c.pinned ? <Pin className="h-3.5 w-3.5 shrink-0 text-muted" aria-label="Đã ghim" /> : null}
          {c.muted || c.notify_level !== "all" ? <BellOff className="h-3.5 w-3.5 shrink-0 text-muted" aria-label="Đã tắt thông báo" /> : null}
          <time className={cn("shrink-0 text-xs", unread ? "font-semibold text-primary" : "text-muted")} dateTime={c.last_message_at ?? undefined}>{chatTime(c.last_message_at, now)}</time>
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <span className={cn("min-w-0 flex-1 text-[13px]", mobile ? "line-clamp-2" : "truncate", unread ? "text-text" : "text-muted")}>
            {c.draft ? <><span className="font-semibold text-danger">Bản nháp: </span>{c.draft}</> : preview}
          </span>
          {c.mentioned ? <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-warning text-white" aria-label="Có nhắc tên bạn"><AtSign className="h-3 w-3" aria-hidden /></span> : null}
          {unread ? <span className="min-w-[20px] shrink-0 rounded-full bg-primary px-1.5 text-center text-[11px] font-bold leading-5 text-white" aria-label={`${c.unread_count || 1} tin chưa đọc`}>{c.unread_count > 99 ? "99+" : c.unread_count || 1}</span> : null}
        </span>
        {c.kind !== "dm" && (c.has_guests || c.status === "archived") ? (
          <span className="mt-0.5 flex gap-1.5 text-[10px] font-semibold">
            {c.has_guests ? <span className="rounded bg-warning-soft px-1.5 text-warning">Có khách</span> : null}
            {c.status === "archived" ? <span className="rounded bg-subtle px-1.5 text-muted">Đã lưu trữ</span> : null}
          </span>
        ) : null}
      </span>
    </>
  );
  const cls = cn("flex w-full items-start gap-3 px-4 py-3 text-left", active ? "bg-primary-soft" : "hover:bg-subtle");
  return (
    <li className="border-b border-border/60 last:border-0">
      {mobile ? (
        <Link href={href} className={cls} aria-label={`${c.name}${unread ? `, ${c.unread_count || 1} chưa đọc` : ""}`}>{body}</Link>
      ) : (
        <button type="button" onClick={() => onSelect(c)} aria-current={active ? "true" : undefined} className={cls}>{body}</button>
      )}
    </li>
  );
}

/** /chat: máy tính 2 cột (danh sách + hội thoại gần nhất), điện thoại chỉ danh sách. */
export function ChatHome() {
  useChrome({ fullBleed: true, mobileTopBar: false });
  const mobile = useIsMobile();
  const router = useRouter();
  const { me, session } = useSession();
  const lg = useIsLg();
  const [selected, setSelected] = React.useState<string | null>(null);
  const first = useApi<{ items: ConvListItem[] }>(mobile ? null : "/conversations?filter=all");
  React.useEffect(() => {
    if (mobile || selected) return;
    const last = safeLocal(() => window.localStorage.getItem(lastConversationKey(me?.id)), null);
    const items = first.data?.items;
    if (!items) return;
    setSelected(items.find((c) => c.id === last)?.id ?? items[0]?.id ?? null);
  }, [first.data, mobile, me?.id, selected]);
  const onSelect = (c: ConvListItem) => {
    if (mobile) router.push(`/chat/${c.id}`);
    else {
      setSelected(c.id);
      safeLocal(() => window.localStorage.setItem(lastConversationKey(me?.id), c.id), undefined);
    }
  };
  if (lg && !mobile) {
    return (
      <div className={cn("flex min-h-0 w-full flex-col gap-4 bg-[#f3f6fc] p-4", CHAT_HEIGHT)}>
        <G02Hero workspace={session?.current?.tenant.short_name ?? null} />
        <div className="grid min-h-0 flex-1 grid-cols-[290px_minmax(0,1fr)_330px] gap-4 xl:grid-cols-[320px_minmax(0,1fr)_380px]">
          <G02Card><InboxList selectedId={selected} onSelect={onSelect} mobile={false} /></G02Card>
          <G02Card>
            {selected ? (
              <ConversationView key={selected} id={selected} embedded />
            ) : first.data && !first.data.items.length ? (
              <div className="flex flex-1 items-center justify-center p-8">
                <EmptyState icon={<Users className="h-6 w-6" />} title="Chưa có cuộc trò chuyện nào" description="Nhắn tin cho đồng nghiệp hoặc tạo nhóm làm việc để bắt đầu trao đổi." action={<div className="flex gap-2"><Link href="/chat/new"><Button variant="primary">Tin nhắn mới</Button></Link><Link href="/chat/new-group"><Button>Tạo nhóm</Button></Link></div>} />
              </div>
            ) : (
              <div className="flex-1 p-6"><LoadingBlock rows={6} /></div>
            )}
          </G02Card>
          {selected ? <G02TaskPanel key={selected} convId={selected} /> : <G02Card><div className="p-6"><LoadingBlock rows={4} /></div></G02Card>}
        </div>
      </div>
    );
  }
  return (
    <div className={cn("flex min-h-0 w-full", CHAT_HEIGHT)}>
      <div className="h-full w-full shrink-0 md:w-[300px] md:border-r md:border-border lg:w-[320px]">
        <InboxList selectedId={selected} onSelect={onSelect} mobile={mobile} />
      </div>
      {!mobile ? (
        <div className="hidden min-w-0 flex-1 md:flex">
          {selected ? (
            <ConversationView key={selected} id={selected} embedded />
          ) : first.data && !first.data.items.length ? (
            <div className="flex flex-1 items-center justify-center p-8">
              <EmptyState icon={<Users className="h-6 w-6" />} title="Chưa có cuộc trò chuyện nào" description="Nhắn tin cho đồng nghiệp hoặc tạo nhóm làm việc để bắt đầu trao đổi." action={<div className="flex gap-2"><Link href="/chat/new"><Button variant="primary">Tin nhắn mới</Button></Link><Link href="/chat/new-group"><Button>Tạo nhóm</Button></Link></div>} />
            </div>
          ) : (
            <div className="flex-1 p-6"><LoadingBlock rows={6} /></div>
          )}
        </div>
      ) : null}
    </div>
  );
}
