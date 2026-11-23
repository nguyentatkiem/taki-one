"use client";
/**
 * G1 Chat: khung hội thoại M03 (cá nhân), M04 (nhóm), M34 (điện thoại).
 * Header (quay lại, tên, trạng thái/số thành viên, gọi/video, tìm, menu), tab nhóm, banner ghim, danh sách tin (phân cách ngày,
 * tải thêm khi cuộn lên, đồng bộ lại theo after_seq), tin chờ gửi, ô soạn, ngăn phải (thông tin nhóm / công việc liên quan / ...).
 * Đóng ngăn phải không làm mất vị trí đang đọc (danh sách không bị tháo khỏi cây).
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown, ArrowLeft, Bell, BellOff, CalendarDays, ChevronRight, Clock, ExternalLink, Eye, FileText, Hash, Info, ListTodo, Lock, MessageSquareReply, MoreVertical, Phone, Pin, PinOff,
  Search, Settings, Users, Video, X
} from "lucide-react";
import { Button, EmptyState, ErrorState, LoadingBlock, Notice, Toggle, cn, useToast } from "@taki/design-system";
import { api, ApiError, useAction, useApi, type UseApiState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dayLabel, dmy, dueHint, localDateOf, timeOf } from "@/lib/format";
import { Avatar, DropZone, InteractiveCard, PersonLabel, StatusPill, presenceOf, useUploader, type CardDto } from "./common";
import { Composer, ScheduleDialog } from "./g1-composer";
import { DaySeparator, MessageItem, PendingItem, type MessageActions } from "./g1-message";
import {
  ackDelivered, ackRead, CHAT_HEIGHT, ConvIcon, lastConversationKey, outbox, queueMessage, resetReadAck, ROLE_LABEL, safeLocal, useIsMobile, useMinWidth, useOutbox, useQueryParams, useServerNow,
  type ConvDetail, type ConvMember, type MessageDto, type MessagesPage, type ReceiptCursor, type RelatedDto
} from "./g1-shared";

// ---------------------------------------------------------------- Dữ liệu hội thoại

export function useConvDetail(id: string) {
  const router = useRouter();
  const toast = useToast();
  const state = useApi<ConvDetail>(`/conversations/${id}`);
  useRealtime(["conversation.updated", "resync"], (e) => {
    if (e.type === "resync" || e.data.conversation_id === id) {
      if (e.data.removed) {
        toast.push({ tone: "warning", title: "Bạn không còn là thành viên của hội thoại này" });
        router.push("/chat");
        return;
      }
      state.reload();
    }
  });
  return state;
}

export function useConvMembers(id: string, enabled = true) {
  const state = useApi<ConvMember[]>(enabled ? `/conversations/${id}/members` : null);
  useRealtime(["conversation.updated"], (e) => {
    if (e.data.conversation_id === id && e.data.members_changed) state.reload();
  });
  return state;
}

// ---------------------------------------------------------------- Header + tab

export function ConvHeader({ conv, embedded, mobile, onPanel, panelOpen, backHref = "/chat", title }: { conv: ConvDetail; embedded?: boolean; mobile: boolean; onPanel?: (mode: PanelMode) => void; panelOpen?: boolean; backHref?: string; title?: string }) {
  const toast = useToast();
  const router = useRouter();
  const [menu, setMenu] = React.useState(false);
  const [sched, setSched] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!menu) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [menu]);
  const prefs = useAction(async (key: string, body: Record<string, unknown>) => (await api.patch(`/conversations/${conv.id}/preferences`, body, key)).data);
  const markUnread = useAction(async (key: string) => (await api.post(`/conversations/${conv.id}/mark-unread`, {}, key)).data);
  const peer = conv.peer;
  const sub = conv.kind === "dm" ? (peer ? `${presenceOf(peer).label}${peer.title ? ` · ${peer.title}` : ""}` : "") : `${conv.member_count} thành viên${conv.guest_count ? ` · có ${conv.guest_count} khách` : ""}`;
  const isDm = conv.kind === "dm";
  const iconBtn = cn("grid h-11 w-11 place-items-center rounded-lg md:h-10 md:w-10", mobile ? "text-white hover:bg-white/10" : "text-navy hover:bg-subtle");
  const item = "flex min-h-10 w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm text-text hover:bg-subtle";
  return (
    <header className={cn("flex h-16 shrink-0 items-center gap-2 px-2 md:px-4", mobile ? "bg-primary pt-[env(safe-area-inset-top)] text-white" : "border-b border-border bg-surface")}>
      {!embedded ? (
        <Link href={backHref} aria-label="Quay lại" className={iconBtn}><ArrowLeft className="h-5 w-5" aria-hidden /></Link>
      ) : null}
      <button type="button" onClick={() => onPanel?.(isDm ? "tasks" : "info")} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 text-left" aria-label={`Thông tin ${isDm ? "người trò chuyện" : "nhóm"} ${conv.name}`}>
        {isDm ? <Avatar member={peer} size={40} showPresence /> : <ConvIcon icon={conv.icon} kind={conv.kind} size={40} className={mobile ? "bg-white/20 text-white" : ""} />}
        <span className="min-w-0">
          <span className={cn("flex items-center gap-1.5 truncate text-[16px] font-bold", mobile ? "text-white" : "text-navy")}>
            {conv.kind === "public_channel" ? <Hash className="h-4 w-4 shrink-0" aria-hidden /> : conv.kind === "private_channel" ? <Lock className="h-4 w-4 shrink-0" aria-hidden /> : null}
            <span className="truncate">{title ?? conv.name}</span>
            {conv.status === "archived" ? <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", mobile ? "bg-white/20" : "bg-subtle text-muted")}>Đã lưu trữ</span> : null}
            {peer?.kind === "guest" ? <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-bold text-warning">Khách</span> : null}
          </span>
          <span className={cn("block truncate text-xs", mobile ? "text-white/85" : "text-muted")}>{sub}</span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-0.5">
        <Link href={`/meetings/new?conversation=${conv.id}`} className={cn(iconBtn, "hidden sm:grid")} aria-label="Gọi video (tạo cuộc họp với hội thoại này)"><Video className="h-5 w-5" aria-hidden /></Link>
        <Link href={`/meetings/new?conversation=${conv.id}&audio=1`} className={iconBtn} aria-label="Gọi thoại (tạo cuộc họp với hội thoại này)"><Phone className="h-5 w-5" aria-hidden /></Link>
        {onPanel ? <button type="button" onClick={() => onPanel("search")} className={cn(iconBtn, "hidden sm:grid")} aria-label="Tìm trong hội thoại"><Search className="h-5 w-5" aria-hidden /></button> : null}
        {onPanel && !mobile ? <button type="button" onClick={() => onPanel(isDm ? "tasks" : "info")} aria-pressed={panelOpen} className={iconBtn} aria-label={panelOpen ? "Đóng ngăn thông tin" : "Mở ngăn thông tin"}><Info className="h-5 w-5" aria-hidden /></button> : null}
        <div ref={ref} className="relative">
          <button type="button" onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu} className={iconBtn} aria-label="Thêm tuỳ chọn hội thoại"><MoreVertical className="h-5 w-5" aria-hidden /></button>
          {menu ? (
            <div role="menu" className="absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-border bg-surface p-1.5 text-text shadow-lg">
              {onPanel ? <button type="button" role="menuitem" className={item} onClick={() => { onPanel("search"); setMenu(false); }}><Search className="h-4 w-4 text-muted" aria-hidden />Tìm trong hội thoại</button> : null}
              {onPanel ? <button type="button" role="menuitem" className={item} onClick={() => { onPanel("pins"); setMenu(false); }}><Pin className="h-4 w-4 text-muted" aria-hidden />Tin đã ghim ({conv.pinned_items.length})</button> : null}
              <Link role="menuitem" className={item} href={`/chat/${conv.id}/threads`}><MessageSquareReply className="h-4 w-4 text-muted" aria-hidden />Luồng thảo luận</Link>
              <Link role="menuitem" className={item} href={`/chat/${conv.id}/files`}><FileText className="h-4 w-4 text-muted" aria-hidden />Tệp trong hội thoại</Link>
              {conv.can.post ? <button type="button" role="menuitem" className={item} onClick={() => { setSched(true); setMenu(false); }}><Clock className="h-4 w-4 text-muted" aria-hidden />Hẹn giờ gửi tin</button> : null}
              {onPanel && conv.my.via === "member" ? <button type="button" role="menuitem" className={item} onClick={() => { onPanel("scheduled"); setMenu(false); }}><Clock className="h-4 w-4 text-muted" aria-hidden />Tin hẹn giờ của tôi</button> : null}
              {conv.my.via === "member" ? (
                <>
                  <button type="button" role="menuitem" className={item} onClick={async () => { const r = await prefs.run({ pinned: !conv.my.pinned }); if (r) toast.push({ tone: "success", title: conv.my.pinned ? "Đã bỏ ghim hội thoại" : "Đã ghim hội thoại lên đầu hộp thư" }); setMenu(false); }}>
                    {conv.my.pinned ? <PinOff className="h-4 w-4 text-muted" aria-hidden /> : <Pin className="h-4 w-4 text-muted" aria-hidden />}{conv.my.pinned ? "Bỏ ghim hội thoại" : "Ghim hội thoại"}
                  </button>
                  <button type="button" role="menuitem" className={item} onClick={async () => { const r = await prefs.run({ notify_level: conv.my.notify_level === "all" ? "mentions" : "all" }); if (r) toast.push({ tone: "success", title: conv.my.notify_level === "all" ? "Chỉ báo khi được nhắc tên, giao việc, yêu cầu duyệt" : "Đã bật lại thông báo" }); setMenu(false); }}>
                    {conv.my.notify_level === "all" ? <BellOff className="h-4 w-4 text-muted" aria-hidden /> : <Bell className="h-4 w-4 text-muted" aria-hidden />}{conv.my.notify_level === "all" ? "Tắt thông báo hội thoại" : "Bật thông báo hội thoại"}
                  </button>
                  <button type="button" role="menuitem" className={item} onClick={async () => { const r = await markUnread.run(); setMenu(false); if (r) { resetReadAck(conv.id); toast.push({ tone: "success", title: "Đã đánh dấu chưa đọc" }); router.push("/chat"); } }}><Eye className="h-4 w-4 text-muted" aria-hidden />Đánh dấu chưa đọc</button>
                </>
              ) : null}
              {!isDm ? <Link role="menuitem" className={item} href={`/chat/${conv.id}/settings`}><Settings className="h-4 w-4 text-muted" aria-hidden />Quản lý nhóm</Link> : null}
            </div>
          ) : null}
        </div>
      </div>
      <ScheduleDialog open={sched} onClose={() => setSched(false)} conv={conv} initialBody="" />
    </header>
  );
}

export type ConvTabKey = "messages" | "threads" | "files" | "tasks" | "calendar";

export function ConvTabs({ conv, active, onPanel, right }: { conv: ConvDetail; active: ConvTabKey; onPanel?: (m: PanelMode) => void; right?: React.ReactNode }) {
  if (conv.kind === "dm") return null;
  const tabs: { key: ConvTabKey; label: string; href: string; icon: React.ComponentType<{ className?: string }>; panel?: PanelMode }[] = [
    { key: "messages", label: "Tin nhắn", href: `/chat/${conv.id}`, icon: MessageSquareReply },
    { key: "threads", label: "Luồng", href: `/chat/${conv.id}/threads`, icon: Hash },
    { key: "files", label: "Tệp", href: `/chat/${conv.id}/files`, icon: FileText },
    { key: "tasks", label: "Công việc", href: `/chat/${conv.id}?panel=tasks`, icon: ListTodo, panel: "tasks" },
    { key: "calendar", label: "Lịch", href: `/chat/${conv.id}?panel=calendar`, icon: CalendarDays, panel: "calendar" }
  ];
  return (
    <nav aria-label="Tab hội thoại" className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-surface px-2 md:px-4">
      {tabs.map((t) => {
        const cls = cn("inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-semibold", active === t.key ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy");
        const Icon = t.icon;
        return t.panel && onPanel ? (
          <button key={t.key} type="button" className={cls} onClick={() => onPanel(t.panel!)}><Icon className="h-4 w-4" aria-hidden />{t.label}</button>
        ) : (
          <Link key={t.key} href={t.href} aria-current={active === t.key ? "page" : undefined} className={cls}><Icon className="h-4 w-4" aria-hidden />{t.label}</Link>
        );
      })}
      {right ? <div className="ml-auto shrink-0 py-1.5 pl-2">{right}</div> : null}
    </nav>
  );
}

function PinnedBanner({ conv, onJump, onAll }: { conv: ConvDetail; onJump: (id: string) => void; onAll: () => void }) {
  const p = conv.pinned_items[0];
  const key = `taki.g1.pinhide.${conv.id}.${p?.id ?? ""}`;
  const [hidden, setHidden] = React.useState(false);
  React.useEffect(() => setHidden(safeLocal(() => window.sessionStorage.getItem(key) === "1", false)), [key]);
  if (!p || hidden) return null;
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-border bg-primary-soft/60 px-3 py-2 md:px-5">
      <Pin className="h-4 w-4 shrink-0 text-primary" aria-hidden />
      <button type="button" onClick={() => (p.message_id ? onJump(p.message_id) : onAll())} className="min-w-0 flex-1 text-left">
        <span className="block text-xs font-semibold text-primary">Tin ghim{conv.pinned_items.length > 1 ? ` (1/${conv.pinned_items.length})` : ""}</span>
        <span className="block truncate text-sm text-navy">{p.title}</span>
      </button>
      {conv.pinned_items.length > 1 ? <button type="button" onClick={onAll} className="shrink-0 text-xs font-semibold text-primary hover:underline">Xem tất cả</button> : <button type="button" onClick={() => p.message_id && onJump(p.message_id)} className="hidden shrink-0 text-xs font-semibold text-primary hover:underline sm:inline">Xem chi tiết</button>}
      <button type="button" onClick={() => { setHidden(true); safeLocal(() => window.sessionStorage.setItem(key, "1"), undefined); }} aria-label="Ẩn banner tin ghim" className="grid h-11 w-11 shrink-0 place-items-center rounded hover:bg-surface md:h-9 md:w-9"><X className="h-4 w-4 text-muted" aria-hidden /></button>
    </div>
  );
}

// ---------------------------------------------------------------- Ngăn phải

export type PanelMode = "info" | "tasks" | "members" | "calendar" | "search" | "pins" | "scheduled";

export function SidePanelShell({ title, onClose, onBack, children, mobile }: { title: string; onClose: () => void; onBack?: () => void; children: React.ReactNode; mobile: boolean }) {
  return (
    <aside aria-label={title} className={cn("flex min-h-0 flex-col bg-surface", mobile ? "fixed inset-0 z-50" : "w-[340px] shrink-0 border-l border-border xl:w-[360px]")}>
      <div className={cn("flex h-14 shrink-0 items-center gap-2 border-b border-border px-3", mobile && "bg-primary pt-[env(safe-area-inset-top)] text-white")}>
        {mobile || onBack ? (
          <button type="button" onClick={onBack ?? onClose} aria-label="Quay lại" className={cn("grid h-11 w-11 place-items-center rounded-lg", mobile ? "hover:bg-white/10" : "hover:bg-subtle")}><ArrowLeft className="h-5 w-5" aria-hidden /></button>
        ) : null}
        <h2 className={cn("min-w-0 flex-1 truncate text-[15px] font-bold", mobile ? "text-white" : "text-navy")}>{title}</h2>
        {!mobile ? <button type="button" onClick={onClose} aria-label="Đóng ngăn" className="grid h-10 w-10 place-items-center rounded-lg hover:bg-subtle"><X className="h-5 w-5" aria-hidden /></button> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
    </aside>
  );
}

const PANEL_TITLE: Record<PanelMode, string> = { info: "Thông tin nhóm", tasks: "Công việc liên quan", members: "Thành viên", calendar: "Lịch nhóm", search: "Tìm trong hội thoại", pins: "Tin đã ghim", scheduled: "Tin hẹn giờ của tôi" };

function useRelated(id: string, enabled: boolean) {
  const st = useApi<RelatedDto>(enabled ? `/conversations/${id}/related` : null);
  useRealtime(["card.updated", "task.updated", "meeting.updated"], (e) => {
    if (!enabled) return;
    if (!e.data.conversation_id || e.data.conversation_id === id) st.reload();
  });
  return st;
}

export function ConvSidePanel({ conv, mode, setMode, onClose, onJump, members, mobile }: { conv: ConvDetail; mode: PanelMode; setMode: (m: PanelMode) => void; onClose: () => void; onJump: (id: string, threadRoot?: string | null) => void; members: UseApiState<ConvMember[]>; mobile: boolean }) {
  const related = useRelated(conv.id, mode === "info" || mode === "tasks" || mode === "calendar");
  const isDm = conv.kind === "dm";
  const title = mode === "info" && isDm ? "Thông tin" : mode === "tasks" && !isDm ? "Công việc của nhóm" : PANEL_TITLE[mode];
  const home: PanelMode = isDm ? "tasks" : "info";
  return (
    <SidePanelShell title={title} onClose={onClose} onBack={mode !== home && !mobile ? () => setMode(home) : mobile ? onClose : undefined} mobile={mobile}>
      {mode === "info" ? <InfoPanel conv={conv} related={related} setMode={setMode} /> : null}
      {mode === "tasks" ? <TasksPanel conv={conv} related={related} /> : null}
      {mode === "members" ? <MembersPanel conv={conv} members={members} /> : null}
      {mode === "calendar" ? <CalendarPanel conv={conv} related={related} /> : null}
      {mode === "search" ? <SearchPanel conv={conv} onJump={onJump} /> : null}
      {mode === "pins" ? <PinsPanel conv={conv} onJump={onJump} /> : null}
      {mode === "scheduled" ? <ScheduledPanel conv={conv} /> : null}
    </SidePanelShell>
  );
}

function PanelRow({ icon: Icon, label, onClick, href }: { icon: React.ComponentType<{ className?: string }>; label: React.ReactNode; onClick?: () => void; href?: string }) {
  const cls = "flex min-h-11 w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm text-navy hover:bg-subtle";
  const body = (<><Icon className="h-4 w-4 shrink-0 text-muted" aria-hidden /><span className="min-w-0 flex-1">{label}</span><ChevronRight className="h-4 w-4 text-muted" aria-hidden /></>);
  return href ? <Link href={href} className={cls}>{body}</Link> : <button type="button" onClick={onClick} className={cls}>{body}</button>;
}

function InfoPanel({ conv, related, setMode }: { conv: ConvDetail; related: UseApiState<RelatedDto>; setMode: (m: PanelMode) => void }) {
  const toast = useToast();
  const prefs = useAction(async (key: string, body: Record<string, unknown>) => (await api.patch(`/conversations/${conv.id}/preferences`, body, key)).data);
  const r = related.data;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <ConvIcon icon={conv.icon} kind={conv.kind} size={48} />
        <div className="min-w-0">
          <p className="truncate font-bold text-navy">{conv.name}</p>
          <p className="text-xs text-muted">{conv.kind_label} · {conv.member_count} thành viên</p>
        </div>
      </div>
      {conv.description ? (
        <p className="text-sm text-text">
          {conv.description}
          {conv.can.edit_info ? <Link href={`/chat/${conv.id}/settings`} className="ml-1 text-xs font-semibold text-primary hover:underline">Sửa</Link> : null}
        </p>
      ) : conv.can.edit_info ? <Link href={`/chat/${conv.id}/settings`} className="text-sm text-primary hover:underline">Thêm mô tả nhóm</Link> : null}
      {conv.purpose ? <p className="text-xs text-muted"><span className="font-semibold text-navy">Mục đích:</span> {conv.purpose}</p> : null}
      {conv.conventions ? <p className="rounded-md bg-subtle px-3 py-2 text-xs text-muted"><span className="font-semibold text-navy">Quy ước:</span> {conv.conventions}</p> : null}
      <div className="divide-y divide-border rounded-lg border border-border">
        <PanelRow icon={Users} label={`Thành viên (${conv.member_count})`} onClick={() => setMode("members")} />
        <PanelRow icon={ListTodo} label={`Công việc của nhóm${r ? ` (${r.open_task_count})` : ""}`} onClick={() => setMode("tasks")} />
        <PanelRow icon={FileText} label={`Tệp đã chia sẻ${r ? ` (${r.file_count})` : ""}`} href={`/chat/${conv.id}/files`} />
        <PanelRow icon={CalendarDays} label={`Lịch nhóm${r ? ` (${r.meetings.length})` : ""}`} onClick={() => setMode("calendar")} />
        <PanelRow icon={Pin} label={`Tin đã ghim (${conv.pinned_items.length})`} onClick={() => setMode("pins")} />
        {conv.my.via === "member" ? <PanelRow icon={Clock} label="Tin hẹn giờ của tôi" onClick={() => setMode("scheduled")} /> : null}
      </div>
      {conv.tabs.length ? (
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Tab ghim</p>
          <ul className="space-y-1">
            {conv.tabs.map((t) => (
              <li key={t.id}><a href={t.url} target="_blank" rel="noopener noreferrer" className="flex min-h-10 items-center gap-2 rounded-md px-2 text-sm text-primary hover:bg-subtle"><ExternalLink className="h-4 w-4" aria-hidden />{t.title}<span className="truncate text-xs text-muted">{safeHost(t.url)}</span></a></li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] text-muted">Mở ở tab mới bằng tài khoản của bạn; tab ghim không có quyền rộng hơn tài khoản.</p>
        </div>
      ) : null}
      {conv.my.via === "member" ? (
        <div className="rounded-lg border border-border p-3">
          <Toggle label="Thông báo" checked={conv.my.notify_level === "all"} onChange={async (v) => { const x = await prefs.run({ notify_level: v ? "all" : "mentions" }); if (x) toast.push({ tone: "success", title: v ? "Đã bật thông báo hội thoại" : "Chỉ báo khi được nhắc tên" }); }} />
          <p className="mt-1.5 text-xs text-muted">Tắt thông báo nhóm vẫn nhận nhắc tên, việc được giao và yêu cầu duyệt của bạn.</p>
        </div>
      ) : null}
      {conv.kind !== "dm" ? <Link href={`/chat/${conv.id}/settings`} className="flex min-h-10 items-center gap-2 text-sm font-semibold text-primary hover:underline"><Settings className="h-4 w-4" aria-hidden />Quản lý nhóm</Link> : null}
    </div>
  );
}

function safeHost(u: string) {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
}

function TasksPanel({ conv, related }: { conv: ConvDetail; related: UseApiState<RelatedDto> }) {
  const now = useServerNow();
  const r = related.data;
  return (
    <div className="space-y-3">
      {conv.kind === "dm" && conv.peer ? (
        <div className="rounded-lg border border-border p-3">
          <PersonLabel member={conv.peer} sub={[conv.peer.title, conv.peer.department_name].filter(Boolean).join(" · ")} size={40} href={`/directory/${conv.peer.id}`} />
        </div>
      ) : null}
      {related.error ? <ErrorState message={related.error.message} code={related.error.code} onRetry={related.reload} /> : !r ? <LoadingBlock rows={3} /> : r.tasks.length ? (
        <ul className="space-y-2.5">
          {r.tasks.map((t) =>
            t.card ? (
              <li key={t.id}><InteractiveCard card={t.card as CardDto} compact onChanged={related.reload} /></li>
            ) : (
              <li key={t.id} className="rounded-lg border border-border p-3">
                <div className="flex items-start justify-between gap-2">
                  <Link href={`/tasks/${t.id}`} className="font-semibold leading-snug text-navy hover:underline">{t.title}</Link>
                  <StatusPill status={t.status} label={t.status_label} />
                </div>
                <p className="mt-0.5 text-xs text-muted">{t.code}{t.project_name ? ` · ${t.project_name}` : ""}</p>
                <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs">
                  {t.due_at ? <span className={cn(dueHint(t.due_at, now)?.tone === "danger" ? "text-danger" : "text-muted")}>Hạn: {dmy(t.due_at)} {timeOf(t.due_at)}{dueHint(t.due_at, now) ? ` (${dueHint(t.due_at, now)!.text})` : ""}</span> : <span className="text-muted">Chưa có hạn</span>}
                  <span className="text-muted">Người thực hiện: {t.assignee?.display_name ?? "Chưa giao"}</span>
                </p>
              </li>
            )
          )}
        </ul>
      ) : (
        <EmptyState title="Chưa có công việc liên quan" description="Tạo việc từ một tin nhắn để có người chịu trách nhiệm, hạn và tiêu chí nghiệm thu." />
      )}
      {conv.can.create_card ? <Link href={`/chat/${conv.id}/assign`} className="flex h-10 items-center justify-center rounded-md bg-primary text-sm font-semibold text-white hover:bg-primary-strong">Tạo công việc</Link> : null}
    </div>
  );
}

function MembersPanel({ conv, members }: { conv: ConvDetail; members: UseApiState<ConvMember[]> }) {
  const router = useRouter();
  const toast = useToast();
  const dm = useAction(async (key: string, memberId: string) => (await api.post<{ id: string }>("/conversations/dm", { member_id: memberId }, key)).data);
  if (members.error) return <ErrorState message={members.error.message} code={members.error.code} onRetry={members.reload} />;
  if (!members.data) return <LoadingBlock rows={4} />;
  return (
    <div className="space-y-3">
      {conv.can.add_member ? <Link href={`/chat/${conv.id}/settings?tab=members`} className="flex h-10 items-center justify-center rounded-md border border-border-strong text-sm font-semibold text-navy hover:bg-subtle">Thêm thành viên</Link> : null}
      <ul className="space-y-1">
        {members.data.map((m) => (
          <li key={m.member_id} className="flex min-h-12 items-center gap-2 rounded-md px-1 hover:bg-subtle">
            <div className="min-w-0 flex-1"><PersonLabel member={m.member} sub={m.member.title ?? undefined} size={34} /></div>
            <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold", m.role === "owner" ? "bg-primary-soft text-primary" : m.role === "admin" ? "bg-ai-soft text-ai" : m.role === "guest" ? "bg-warning-soft text-warning" : "text-muted")}>{ROLE_LABEL[m.role]}</span>
            {!m.is_me ? (
              <button type="button" onClick={async () => { const r = await dm.run(m.member_id); if (r) router.push(`/chat/${r.id}`); else toast.push({ tone: "warning", title: "Không mở được tin nhắn riêng" }); }} aria-label={`Nhắn tin riêng cho ${m.member.display_name}`} className="grid h-9 w-9 shrink-0 place-items-center rounded hover:bg-surface"><MessageSquareReply className="h-4 w-4 text-muted" aria-hidden /></button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CalendarPanel({ conv, related }: { conv: ConvDetail; related: UseApiState<RelatedDto> }) {
  const r = related.data;
  return (
    <div className="space-y-3">
      {!r ? <LoadingBlock rows={3} /> : r.meetings.length ? (
        <ul className="space-y-2">
          {r.meetings.map((m) => (
            <li key={m.id}>
              <Link href={`/meetings/${m.id}`} className="block rounded-lg border border-border p-3 hover:bg-subtle">
                <p className="font-semibold text-navy">{m.title}</p>
                <p className="mt-0.5 text-xs text-muted">{dmy(m.start_at)} · {timeOf(m.start_at)} - {timeOf(m.end_at)} · {m.status_label}</p>
              </Link>
            </li>
          ))}
        </ul>
      ) : <EmptyState title="Chưa có lịch họp của nhóm" description="Lịch họp tạo từ hội thoại này sẽ hiện ở đây." />}
      <Link href={`/meetings/new?conversation=${conv.id}`} className="flex h-10 items-center justify-center rounded-md bg-primary text-sm font-semibold text-white hover:bg-primary-strong">Tạo lịch họp</Link>
    </div>
  );
}

function SearchPanel({ conv, onJump }: { conv: ConvDetail; onJump: (id: string, threadRoot?: string | null) => void }) {
  const [q, setQ] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const st = useApi<{ items: { id: string; seq: number; sender: { display_name: string } | null; created_at: string; thread_root_id: string | null; snippet: { text: string; highlights: [number, number][] } }[]; total: number }>(debounced.length >= 2 ? `/conversations/${conv.id}/search?q=${encodeURIComponent(debounced)}` : null);
  return (
    <div className="space-y-3">
      <label className="block">
        <span className="sr-only">Từ khoá</span>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm tin nhắn (có dấu hoặc không dấu)…" className="h-11 w-full rounded-lg border border-border-strong px-3 text-sm outline-none focus:border-primary" />
      </label>
      {debounced.length < 2 ? <p className="text-sm text-muted">Nhập ít nhất 2 ký tự. Kết quả chỉ gồm tin bạn được phép xem.</p> : st.loading ? <LoadingBlock rows={3} /> : st.data?.items.length ? (
        <ul className="space-y-1.5">
          {st.data.items.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onJump(r.id, r.thread_root_id)} className="block w-full rounded-md border border-border p-2.5 text-left hover:bg-subtle">
                <span className="flex justify-between text-xs text-muted"><span className="font-semibold text-navy">{r.sender?.display_name ?? "Hệ thống"}</span><span>{dmy(r.created_at)} {timeOf(r.created_at)}</span></span>
                <Highlighted text={r.snippet.text} hl={r.snippet.highlights} />
                {r.thread_root_id ? <span className="text-[11px] text-primary">Trong luồng</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">Không tìm thấy tin phù hợp.</p>}
    </div>
  );
}

function Highlighted({ text, hl }: { text: string; hl: [number, number][] }) {
  const chars = [...text];
  const out: React.ReactNode[] = [];
  let i = 0;
  hl.forEach(([s, e], k) => {
    if (s > i) out.push(chars.slice(i, s).join(""));
    out.push(<mark key={k} className="rounded bg-warning-soft px-0.5 text-navy">{chars.slice(s, e).join("")}</mark>);
    i = e;
  });
  if (i < chars.length) out.push(chars.slice(i).join(""));
  return <span className="mt-0.5 block text-sm text-text">{out}</span>;
}

function PinsPanel({ conv, onJump }: { conv: ConvDetail; onJump: (id: string) => void }) {
  const toast = useToast();
  const unpin = useAction(async (key: string, messageId: string) => (await api.post(`/messages/${messageId}/pin`, { pinned: false }, key)).data);
  if (!conv.pinned_items.length) return <EmptyState title="Chưa có tin ghim" description="Ghim thông báo, lịch họp, tài liệu hoặc quyết định quan trọng để cả nhóm dễ tìm." />;
  return (
    <ul className="space-y-2">
      {conv.pinned_items.map((p) => (
        <li key={p.id} className="rounded-lg border border-border p-3">
          <p className="text-xs font-semibold text-primary">{p.kind === "decision" ? "Quyết định" : p.kind === "announcement" ? "Thông báo" : p.kind === "meeting" ? "Lịch họp" : p.kind === "document" ? "Tài liệu" : "Tin nhắn"}</p>
          <p className="mt-0.5 text-sm text-navy">{p.title}</p>
          <p className="mt-1 text-xs text-muted">{p.detail ? `${p.detail} · ` : ""}Ghim bởi {p.pinned_by?.display_name ?? "?"} lúc {timeOf(p.pinned_at)} {dmy(p.pinned_at)}</p>
          <div className="mt-2 flex gap-2">
            {p.message_id ? <Button size="sm" onClick={() => onJump(p.message_id!)}>Xem tin</Button> : null}
            {conv.can.pin && p.message_id ? <Button size="sm" variant="ghost" icon={<PinOff className="h-4 w-4" />} loading={unpin.pending} onClick={async () => { const r = await unpin.run(p.message_id!); if (r) toast.push({ tone: "success", title: "Đã bỏ ghim" }); }}>Bỏ ghim</Button> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function ScheduledPanel({ conv }: { conv: ConvDetail }) {
  const toast = useToast();
  const st = useApi<{ id: string; body: string; send_at: string; timezone: string; repeat_rule: string; status: string; stop_reason: string | null; version: number }[]>(`/conversations/${conv.id}/scheduled`);
  const [editing, setEditing] = React.useState<NonNullable<typeof st.data>[number] | null>(null);
  const cancel = useAction(async (key: string, sid: string) => (await api.del(`/conversations/${conv.id}/scheduled/${sid}`, key)).data);
  const label: Record<string, string> = { scheduled: "Đã hẹn giờ", sent: "Đã gửi", cancelled: "Đã huỷ", stopped: "Đã dừng" };
  if (st.error) return <ErrorState message={st.error.message} code={st.error.code} onRetry={st.reload} />;
  if (!st.data) return <LoadingBlock rows={3} />;
  return (
    <div className="space-y-2">
      {st.data.length ? st.data.map((s) => (
        <div key={s.id} className="rounded-lg border border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <StatusPill status={s.status === "stopped" ? "failed" : s.status} label={label[s.status] ?? s.status} tone={s.status === "stopped" ? "danger" : s.status === "scheduled" ? "info" : "neutral"} />
            <span className="text-xs text-muted">{timeOf(s.send_at)} {dmy(s.send_at)}{s.repeat_rule !== "none" ? ` · ${s.repeat_rule === "daily" ? "hằng ngày" : "hằng tuần"}` : ""}</span>
          </div>
          <p className="mt-1.5 line-clamp-3 text-sm text-text">{s.body}</p>
          {s.stop_reason ? <p className="mt-1 text-xs text-danger">{s.stop_reason}</p> : null}
          {s.status === "scheduled" ? (
            <div className="mt-2 flex gap-2">
              <Button size="sm" onClick={() => setEditing(s)}>Sửa</Button>
              <Button size="sm" variant="ghost" loading={cancel.pending} onClick={async () => { const r = await cancel.run(s.id); if (r) { toast.push({ tone: "success", title: "Đã huỷ tin hẹn giờ" }); st.reload(); } }}>Huỷ</Button>
            </div>
          ) : null}
        </div>
      )) : <EmptyState title="Chưa có tin hẹn giờ" description="Dùng menu + trong ô soạn để hẹn giờ gửi." />}
      <ScheduleDialog open={Boolean(editing)} onClose={() => setEditing(null)} conv={conv} initialBody="" editing={editing} onScheduled={st.reload} />
    </div>
  );
}

// ---------------------------------------------------------------- Khung hội thoại

export interface ConversationViewProps {
  id: string;
  embedded?: boolean;
  focusId?: string | null;
  /** Thay nội dung ngăn phải (M20: Tạo công việc từ tin nhắn). Luôn mở. */
  sidePanel?: (ctx: { conv: ConvDetail; mobile: boolean; close: () => void }) => React.ReactNode;
}

export function ConversationView({ id, embedded, focusId, sidePanel }: ConversationViewProps) {
  const detail = useConvDetail(id);
  const mobile = useIsMobile();
  if (detail.error) {
    return (
      <div className={cn("flex flex-1 flex-col items-center justify-center p-6", !embedded && CHAT_HEIGHT)}>
        <ErrorState message={detail.error.status === 404 ? "Không tìm thấy hội thoại hoặc bạn không còn quyền xem" : detail.error.message} code={detail.error.code} requestId={detail.error.requestId} onRetry={detail.error.status === 404 ? undefined : detail.reload} />
        <Link href="/chat" className="mt-4 text-sm font-semibold text-primary hover:underline">Về hộp thư</Link>
      </div>
    );
  }
  if (!detail.data) return <div className={cn("flex-1 p-6", !embedded && CHAT_HEIGHT)}><LoadingBlock rows={8} label="Đang tải hội thoại" /></div>;
  return <ConversationInner key={id} conv={detail.data} reloadConv={detail.reload} embedded={embedded} focusId={focusId} sidePanel={sidePanel} mobile={mobile} />;
}

function ConversationInner({ conv, reloadConv, embedded, focusId, sidePanel, mobile }: { conv: ConvDetail; reloadConv: () => void; embedded?: boolean; focusId?: string | null; sidePanel?: ConversationViewProps["sidePanel"]; mobile: boolean }) {
  const id = conv.id;
  const router = useRouter();
  const toast = useToast();
  const { me } = useSession();
  const now = useServerNow();
  const params = useQueryParams();
  const wide = useMinWidth(1280);
  const members = useConvMembers(id);
  const [msgs, setMsgs] = React.useState<MessageDto[]>([]);
  const [hasOlder, setHasOlder] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<ApiError | null>(null);
  const [latestSeq, setLatestSeq] = React.useState(conv.last_seq);
  const [cursors, setCursors] = React.useState<ReceiptCursor[] | null>(null);
  const [replyTo, setReplyTo] = React.useState<MessageDto | null>(null);
  const [editing, setEditing] = React.useState<MessageDto | null>(null);
  const [typing, setTyping] = React.useState<Record<string, { name: string; until: number }>>({});
  const [highlight, setHighlight] = React.useState<string | null>(focusId ?? null);
  const [newBelow, setNewBelow] = React.useState(0);
  const [panel, setPanel] = React.useState<PanelMode | null>(null);
  const [quality, setQuality] = React.useState<"optimized" | "original">("optimized");
  const listRef = React.useRef<HTMLDivElement>(null);
  const atBottom = React.useRef(true);
  const stick = React.useRef(true);
  const restore = React.useRef<{ h: number; t: number } | null>(null);
  const loadingOlder = React.useRef(false);
  const suppressRead = React.useRef(false);
  const lastSeqRef = React.useRef(0);
  const isMember = conv.my.via === "member";
  const isGroup = conv.kind !== "dm";

  // Ngăn phải mặc định: theo query ?panel=, hoặc mở sẵn trên màn rộng
  React.useEffect(() => {
    const p = params.get("panel") as PanelMode | null;
    if (p && PANEL_TITLE[p]) setPanel(p);
    else if (wide && !embedded && !sidePanel) setPanel(isGroup ? "info" : "tasks");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wide, params]);

  React.useEffect(() => {
    safeLocal(() => window.localStorage.setItem(lastConversationKey(me?.id), id), undefined);
  }, [id, me?.id]);

  const merge = React.useCallback((incoming: MessageDto[]) => {
    if (!incoming.length) return;
    setMsgs((cur) => {
      const map = new Map(cur.map((m) => [m.id, m]));
      for (const m of incoming) if (!m.thread_root_id) map.set(m.id, m);
      return [...map.values()].sort((a, b) => a.seq - b.seq);
    });
    const max = Math.max(...incoming.map((m) => m.seq));
    setLatestSeq((s) => Math.max(s, max));
  }, []);

  const replace = React.useCallback((m: MessageDto | null, mid: string) => {
    if (m) setMsgs((cur) => cur.map((x) => (x.id === mid ? m : x)));
    else void api.get<MessageDto>(`/messages/${mid}`).then((r) => setMsgs((cur) => cur.map((x) => (x.id === mid ? r.data : x)))).catch(() => setMsgs((cur) => cur.filter((x) => x.id !== mid)));
  }, []);

  const loadNewer = React.useCallback(async () => {
    let after = lastSeqRef.current;
    for (let i = 0; i < 5; i++) {
      const r = await api.get<MessagesPage>(`/conversations/${id}/messages?after_seq=${after}&limit=100`);
      merge(r.data.items);
      setLatestSeq((s) => Math.max(s, r.data.last_seq));
      if (!r.data.has_more || !r.data.items.length) break;
      after = r.data.items[r.data.items.length - 1].seq;
    }
  }, [id, merge]);

  React.useEffect(() => {
    lastSeqRef.current = msgs.length ? msgs[msgs.length - 1].seq : lastSeqRef.current;
  }, [msgs]);

  // Tải lần đầu (hoặc quanh tin được focus)
  React.useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        let page: MessagesPage;
        if (focusId) {
          const f = await api.get<MessageDto>(`/messages/${focusId}`).catch(() => null);
          if (f && f.data.thread_root_id) {
            router.replace(`/chat/${id}/threads?thread=${f.data.thread_root_id}&focus=${focusId}`);
            return;
          }
          page = (await api.get<MessagesPage>(`/conversations/${id}/messages?${f ? `before_seq=${f.data.seq + 1}&` : ""}limit=40`)).data;
          stick.current = !f;
        } else page = (await api.get<MessagesPage>(`/conversations/${id}/messages?limit=40`)).data;
        if (!alive) return;
        setMsgs(page.items);
        setHasOlder(page.has_more);
        setLatestSeq(page.last_seq);
        lastSeqRef.current = page.items.length ? page.items[page.items.length - 1].seq : 0;
        if (focusId) await loadNewer();
      } catch (e) {
        if (alive) setLoadError(e as ApiError);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    if (isMember) api.get<ReceiptCursor[]>(`/conversations/${id}/receipts`).then((r) => alive && setCursors(r.data)).catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, focusId]);

  // Cuộn: giữ đáy khi có tin mới; giữ vị trí khi tải tin cũ; đưa tin được focus vào giữa
  React.useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (restore.current) {
      el.scrollTop = el.scrollHeight - restore.current.h + restore.current.t;
      restore.current = null;
      return;
    }
    if (highlight && loading === false) {
      const target = document.getElementById(`m-${highlight}`);
      if (target && stick.current === false) {
        target.scrollIntoView({ block: "center" });
        stick.current = false;
        return;
      }
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs, loading, highlight]);

  React.useEffect(() => {
    if (!highlight) return;
    const t = setTimeout(() => setHighlight(null), 4000);
    return () => clearTimeout(t);
  }, [highlight]);

  const markRead = React.useCallback(() => {
    if (!isMember || suppressRead.current || document.visibilityState !== "visible" || !atBottom.current) return;
    void ackRead(id, latestSeq);
  }, [id, isMember, latestSeq]);

  React.useEffect(() => {
    if (!loading) markRead();
  }, [loading, latestSeq, markRead]);

  React.useEffect(() => {
    const on = () => markRead();
    document.addEventListener("visibilitychange", on);
    window.addEventListener("focus", on);
    return () => { document.removeEventListener("visibilitychange", on); window.removeEventListener("focus", on); };
  }, [markRead]);

  const onScroll = async () => {
    const el = listRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottom.current = bottom;
    stick.current = bottom;
    if (bottom) {
      setNewBelow(0);
      suppressRead.current = false;
      markRead();
    }
    if (el.scrollTop < 150 && hasOlder && !loadingOlder.current && msgs.length) {
      loadingOlder.current = true;
      try {
        const r = await api.get<MessagesPage>(`/conversations/${id}/messages?before_seq=${msgs[0].seq}&limit=40`);
        restore.current = { h: el.scrollHeight, t: el.scrollTop };
        setMsgs((cur) => {
          const map = new Map(cur.map((m) => [m.id, m]));
          for (const m of r.data.items) map.set(m.id, m);
          return [...map.values()].sort((a, b) => a.seq - b.seq);
        });
        setHasOlder(r.data.has_more);
      } catch (e) {
        toast.push({ tone: "danger", title: (e as ApiError).message });
      } finally {
        loadingOlder.current = false;
      }
    }
  };

  const jumpTo = React.useCallback(async (messageId: string, threadRoot?: string | null) => {
    if (threadRoot) {
      router.push(`/chat/${id}/threads?thread=${threadRoot}&focus=${messageId}`);
      return;
    }
    if (mobile) setPanel(null);
    if (document.getElementById(`m-${messageId}`)) {
      stick.current = false;
      setHighlight(messageId);
      document.getElementById(`m-${messageId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    try {
      const f = await api.get<MessageDto>(`/messages/${messageId}`);
      if (f.data.thread_root_id) {
        router.push(`/chat/${id}/threads?thread=${f.data.thread_root_id}&focus=${messageId}`);
        return;
      }
      const r = await api.get<MessagesPage>(`/conversations/${id}/messages?before_seq=${f.data.seq + 1}&limit=40`);
      stick.current = false;
      setMsgs(r.data.items);
      setHasOlder(r.data.has_more);
      lastSeqRef.current = r.data.items[r.data.items.length - 1]?.seq ?? 0;
      await loadNewer();
      setHighlight(messageId);
    } catch (e) {
      toast.push({ tone: "warning", title: "Không mở được tin này", detail: (e as ApiError).message });
    }
  }, [id, loadNewer, mobile, router, toast]);

  // Thời gian thực
  useRealtime(["message.created", "message.updated", "card.updated", "file.updated", "receipt.updated", "typing", "resync"], (e) => {
    const d = e.data;
    if (e.type === "resync") {
      void loadNewer();
      reloadConv();
      if (isMember) api.get<ReceiptCursor[]>(`/conversations/${id}/receipts`).then((r) => setCursors(r.data)).catch(() => undefined);
      return;
    }
    if (d.conversation_id !== id) return;
    if (e.type === "message.created") {
      setLatestSeq((s) => Math.max(s, Number(d.seq) || 0));
      if (d.sender_member_id !== me?.id) {
        ackDelivered(id, Number(d.seq));
        setTyping((t) => { const n = { ...t }; delete n[d.sender_member_id]; return n; });
      }
      if (d.thread_root_id) {
        if (msgs.some((m) => m.id === d.thread_root_id)) replace(null, d.thread_root_id);
        return;
      }
      if (!atBottom.current && d.sender_member_id !== me?.id) setNewBelow((n) => n + 1);
      void loadNewer();
    } else if (e.type === "message.updated") {
      if (msgs.some((m) => m.id === d.message_id)) replace(null, d.message_id);
      if (d.thread_root_id && msgs.some((m) => m.id === d.thread_root_id)) replace(null, d.thread_root_id);
    } else if (e.type === "card.updated") {
      for (const m of msgs.filter((x) => x.card?.object_id === d.object_id)) replace(null, m.id);
    } else if (e.type === "file.updated") {
      uploader.markStatus(d.file_id, d.status);
      voiceUploader.markStatus(d.file_id, d.status);
      for (const m of msgs.filter((x) => x.files.some((f) => f.id === d.file_id))) replace(null, m.id);
    } else if (e.type === "receipt.updated") {
      setCursors((cur) => {
        const list = [...(cur ?? [])];
        const i = list.findIndex((c) => c.member_id === d.member_id);
        const v = { member_id: d.member_id, last_read_seq: Number(d.last_read_seq), last_delivered_seq: Number(d.last_delivered_seq) };
        if (i >= 0) list[i] = v;
        else list.push(v);
        return list;
      });
    } else if (e.type === "typing" && d.member_id !== me?.id && !d.thread_root_id) {
      setTyping((t) => ({ ...t, [d.member_id]: { name: d.display_name, until: Date.now() + 5000 } }));
    }
  });

  React.useEffect(() => {
    if (!Object.keys(typing).length) return;
    const t = setInterval(() => setTyping((cur) => Object.fromEntries(Object.entries(cur).filter(([, v]) => v.until > Date.now()))), 1000);
    return () => clearInterval(t);
  }, [typing]);

  const pending = useOutbox(id, null, (m) => {
    stick.current = true;
    merge([m]);
  });

  const uploader = useUploader({ context_type: "conversation", context_id: id, conversation_id: id, image_quality: quality });
  const voiceUploader = useUploader({
    context_type: "conversation",
    context_id: id,
    conversation_id: id,
    onDone: (fileId, item) => {
      queueMessage({ conversation_id: id, body: "", reply_to_id: null, reply_preview: null, thread_root_id: null, file_ids: [fileId], file_names: [item.name], kind: "voice" });
      stick.current = true;
    }
  });

  const join = useAction(async (key: string) => (await api.post(`/conversations/${id}/join`, {}, key)).data);
  const markUnreadFrom = useAction(async (key: string) => (await api.post(`/conversations/${id}/mark-unread`, {}, key)).data);

  const actions: MessageActions = {
    canPost: conv.can.post,
    canPin: conv.can.pin,
    canCreateCard: conv.can.create_card,
    isGroup,
    onReply: (m) => { setEditing(null); setReplyTo(m); },
    onEdit: (m) => { setReplyTo(null); setEditing(m); },
    onThread: (m) => router.push(`/chat/${id}/threads?thread=${m.id}`),
    onChanged: replace,
    onJump: (mid) => void jumpTo(mid),
    onMarkUnread: async () => {
      const r = await markUnreadFrom.run();
      if (r) {
        suppressRead.current = true;
        resetReadAck(id);
        toast.push({ tone: "success", title: "Đã đánh dấu chưa đọc", detail: "Hội thoại hiện lại số chưa đọc trong hộp thư" });
      }
    },
    threadHref: (m) => `/chat/${id}/threads?thread=${m.id}`,
    assignHref: (m) => `/chat/${id}/assign?message=${m.id}`
  };

  const openPanel = (m: PanelMode) => setPanel((cur) => (cur === m && !mobile ? null : m));
  const typingNames = Object.values(typing).map((t) => t.name);
  const effectivePanel = sidePanel ? "custom" : panel;

  const list = (
    <div ref={listRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-surface py-3" role="log" aria-live="polite" aria-relevant="additions" aria-label={`Tin nhắn trong ${conv.name}`}>
      {loading ? <div className="p-4"><LoadingBlock rows={6} label="Đang tải tin nhắn" /></div> : loadError ? (
        <div className="p-6"><ErrorState message={loadError.message} code={loadError.code} requestId={loadError.requestId} onRetry={() => window.location.reload()} /></div>
      ) : (
        <>
          {hasOlder ? <p className="py-2 text-center text-xs text-muted">Cuộn lên để tải tin cũ hơn</p> : conv.my.history_from_seq > 1 && conv.history_policy === "since_join" ? <p className="mx-auto mb-2 max-w-md px-4 text-center text-xs text-muted">Bạn xem lịch sử từ khi tham gia nhóm (chính sách của nhóm).</p> : null}
          {!msgs.length && !pending.length ? <EmptyState title="Chưa có tin nhắn" description={conv.can.post ? "Gửi lời chào hoặc đính kèm tệp để bắt đầu." : "Hội thoại này chưa có tin nhắn."} /> : null}
          {msgs.map((m, i) => {
            const prev = msgs[i - 1];
            const newDay = !prev || localDateOf(prev.created_at) !== localDateOf(m.created_at);
            const grouped = prev && !newDay && prev.kind !== "system" && prev.sender?.id === m.sender?.id && Date.parse(m.created_at) - Date.parse(prev.created_at) < 5 * 60_000 && !m.reply_to && !m.forwarded_from;
            const lastMine = m.mine && !msgs.slice(i + 1).some((x) => x.mine);
            return (
              <React.Fragment key={m.id}>
                {newDay ? <DaySeparator label={dayLabel(m.created_at, now)} /> : null}
                <MessageItem m={m} me={me?.id ?? ""} cursors={cursors} showHeader={!grouped} showStatusLabel={lastMine} highlight={highlight === m.id} actions={actions} />
              </React.Fragment>
            );
          })}
          {pending.map((p) => <PendingItem key={p.client_msg_id} p={p} onRetry={() => outbox.retry(p.client_msg_id)} onDiscard={() => outbox.remove(p.client_msg_id)} />)}
          {typingNames.length ? <p className="px-5 pt-1 text-xs italic text-muted" aria-live="polite">{typingNames.slice(0, 2).join(", ")}{typingNames.length > 2 ? ` và ${typingNames.length - 2} người khác` : ""} đang soạn tin…</p> : null}
        </>
      )}
    </div>
  );

  const main = (
    <section className="relative flex min-w-0 flex-1 flex-col" aria-label={conv.name}>
      <ConvHeader conv={conv} embedded={embedded} mobile={mobile} onPanel={sidePanel ? undefined : openPanel} panelOpen={Boolean(panel)} />
      <ConvTabs conv={conv} active="messages" onPanel={sidePanel ? undefined : openPanel} />
      <PinnedBanner conv={conv} onJump={(mid) => void jumpTo(mid)} onAll={() => setPanel("pins")} />
      {conv.status === "archived" ? <Notice tone="warning" className="m-3">Nhóm đã lưu trữ: chỉ đọc. {conv.can.archive ? <Link href={`/chat/${id}/settings`} className="font-semibold underline">Khôi phục nhóm</Link> : null}</Notice> : null}
      {conv.can.join ? (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-primary-soft/60 px-4 py-2 text-sm">
          <span className="text-navy">Bạn đang xem kênh công khai. Tham gia để gửi tin và nhận thông báo.</span>
          <Button size="sm" variant="primary" loading={join.pending} onClick={async () => { const r = await join.run(); if (r) { reloadConv(); void loadNewer(); } }}>Tham gia kênh</Button>
        </div>
      ) : null}
      <DropZone onFiles={(f) => uploader.add(f)} disabled={!conv.can.post} className="flex min-h-0 flex-1 flex-col">
        {list}
        {newBelow > 0 ? (
          <button type="button" onClick={() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; setNewBelow(0); }} className="absolute bottom-24 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-lg">
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />{newBelow} tin mới
          </button>
        ) : null}
        <Composer
          conv={conv}
          uploader={uploader}
          voiceUploader={voiceUploader}
          quality={quality}
          setQuality={setQuality}
          members={members.data ?? []}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          editing={editing}
          onCancelEdit={() => setEditing(null)}
          onEdited={(m) => replace(m, m.id)}
          onQueued={() => { stick.current = true; suppressRead.current = false; const el = listRef.current; if (el) requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; }); }}
          mobile={mobile}
        />
      </DropZone>
    </section>
  );

  return (
    <div className={cn("flex min-h-0 w-full", embedded ? "h-full" : CHAT_HEIGHT)}>
      {main}
      {effectivePanel === "custom" ? sidePanel!({ conv, mobile, close: () => router.push(`/chat/${id}`) }) : panel ? (
        <ConvSidePanel conv={conv} mode={panel} setMode={setPanel} onClose={() => setPanel(null)} onJump={(mid, root) => void jumpTo(mid, root)} members={members} mobile={mobile} />
      ) : null}
    </div>
  );
}

/** Khung dùng cho M05/M07: header + tab + nội dung + ngăn phải tuỳ chọn. */
export function ConvFrame({ id, active, children, aside, tabsRight }: { id: string; active: ConvTabKey; children: (conv: ConvDetail, mobile: boolean) => React.ReactNode; aside?: (conv: ConvDetail, mobile: boolean) => React.ReactNode; tabsRight?: (conv: ConvDetail) => React.ReactNode }) {
  const detail = useConvDetail(id);
  const mobile = useIsMobile();
  if (detail.error) {
    return (
      <div className={cn("flex flex-col items-center justify-center p-6", CHAT_HEIGHT)}>
        <ErrorState message={detail.error.status === 404 ? "Không tìm thấy hội thoại hoặc bạn không còn quyền xem" : detail.error.message} code={detail.error.code} requestId={detail.error.requestId} onRetry={detail.error.status === 404 ? undefined : detail.reload} />
        <Link href="/chat" className="mt-4 text-sm font-semibold text-primary hover:underline">Về hộp thư</Link>
      </div>
    );
  }
  if (!detail.data) return <div className={cn("p-6", CHAT_HEIGHT)}><LoadingBlock rows={8} /></div>;
  const conv = detail.data;
  return (
    <div className={cn("flex min-h-0 w-full", CHAT_HEIGHT)}>
      <section className="flex min-w-0 flex-1 flex-col bg-surface">
        <ConvHeader conv={conv} mobile={mobile} backHref={`/chat/${id}`} />
        <ConvTabs conv={conv} active={active} right={tabsRight?.(conv)} />
        <div className="flex min-h-0 flex-1 flex-col">{children(conv, mobile)}</div>
      </section>
      {aside?.(conv, mobile)}
    </div>
  );
}
