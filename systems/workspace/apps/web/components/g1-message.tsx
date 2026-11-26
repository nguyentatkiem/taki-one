"use client";
/**
 * G1 Chat: hiển thị một tin nhắn (bong bóng, tệp, thẻ, trích dẫn, luồng, phản ứng, trạng thái) + menu thao tác
 * (trả lời, luồng, phản ứng, sửa/thu hồi trong cửa sổ, chuyển tiếp, ghim, lưu, đánh dấu chưa đọc, sao chép liên kết, tạo việc).
 */
import * as React from "react";
import Link from "next/link";
import {
  AlertCircle, Bookmark, BookmarkCheck, Check, CheckCheck, Clock, Copy, CornerUpLeft, Download, Eye, Forward, ListTodo, Loader2, MessageSquareReply, MoreHorizontal, Pause, Pencil, Pin, PinOff,
  Play, RotateCcw, Share2, ShieldAlert, SmilePlus, Trash2, Undo2
} from "lucide-react";
import { Button, ConfirmDialog, Modal, cn, useToast } from "@taki/design-system";
import { fold, messageStatus } from "@taki/domain";
import { api, ApiError, useAction } from "@/lib/api";
import { duration, fileSize, timeOf } from "@/lib/format";
import { Avatar, FILE_STATUS, FileChip, FileTypeIcon, InteractiveCard, openFile, type CardDto, type FileViewDto } from "./common";
import { ConvIcon, RichText, REACTION_EMOJI, plain, signedUrl, useSignedPreview, type ConvListItem, type MessageDto, type PendingMsg, type ReceiptCursor } from "./g1-shared";

// ---------------------------------------------------------------- Tệp trong tin

export function ImageTile({ file, className, compact }: { file: FileViewDto; className?: string; compact?: boolean }) {
  const toast = useToast();
  const { url, ref } = useSignedPreview(file.id, file.can_preview && file.status === "ready");
  const open = async () => {
    try {
      await openFile(file.id, "preview");
    } catch (e) {
      toast.push({ tone: "danger", title: (e as ApiError).message });
    }
  };
  return (
    <button
      type="button"
      ref={ref as React.Ref<HTMLButtonElement>}
      onClick={open}
      disabled={!file.can_preview}
      aria-label={`Xem ảnh ${file.name}`}
      className={cn("group relative block overflow-hidden rounded-lg border border-border bg-subtle text-left", compact ? "h-32 w-full" : "h-44 w-full max-w-[320px]", className)}
      style={{ background: url ? undefined : file.thumbnail_color ?? undefined }}
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={file.name} className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <span className="grid h-full w-full place-items-center text-white/90"><FileTypeIcon ext={file.ext} className="bg-white/20" /></span>
      )}
      <span className="absolute inset-x-0 bottom-0 truncate bg-navy/70 px-2 py-1 text-xs text-white">{file.name} · {fileSize(file.size_bytes)}</span>
      {file.status !== "ready" ? <span className="absolute left-2 top-2 rounded bg-surface px-1.5 py-0.5 text-[11px] font-semibold text-warning">{FILE_STATUS[file.status]?.label}</span> : null}
    </button>
  );
}

export function VideoTile({ file, className }: { file: FileViewDto; className?: string }) {
  const toast = useToast();
  return (
    <button
      type="button"
      disabled={!file.can_preview}
      onClick={() => openFile(file.id, "preview").catch((e) => toast.push({ tone: "danger", title: (e as ApiError).message }))}
      aria-label={`Xem video ${file.name}`}
      className={cn("relative flex h-40 w-full max-w-[320px] items-center justify-center overflow-hidden rounded-lg border border-border text-white", className)}
      style={{ background: file.thumbnail_color ?? "#3D5A80" }}
    >
      <span className="grid h-12 w-12 place-items-center rounded-full bg-white/25"><Play className="h-6 w-6" aria-hidden /></span>
      {file.duration_seconds ? <span className="absolute bottom-2 right-2 rounded bg-navy/80 px-1.5 py-0.5 text-[11px] font-semibold">{duration(file.duration_seconds)}</span> : null}
      <span className="absolute bottom-2 left-2 max-w-[70%] truncate text-xs">{file.name}</span>
    </button>
  );
}

/** Tin thoại: phát qua URL ngắn hạn, sóng âm trang trí (không suy diễn gì từ âm thanh). */
export function VoicePlayer({ file, mine }: { file: FileViewDto; mine?: boolean }) {
  const toast = useToast();
  const audio = React.useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [pos, setPos] = React.useState(0);
  const total = file.duration_seconds ?? 0;
  React.useEffect(() => () => audio.current?.pause(), []);
  const toggle = async () => {
    if (playing) {
      audio.current?.pause();
      return;
    }
    try {
      setLoading(true);
      if (!audio.current) {
        const a = new Audio(await signedUrl(file.id));
        a.ontimeupdate = () => setPos(a.currentTime);
        a.onended = () => { setPlaying(false); setPos(0); };
        a.onpause = () => setPlaying(false);
        a.onplay = () => setPlaying(true);
        audio.current = a;
      }
      await audio.current.play();
    } catch (e) {
      toast.push({ tone: "danger", title: e instanceof ApiError ? e.message : "Không phát được tin thoại trên trình duyệt này" });
    } finally {
      setLoading(false);
    }
  };
  const bars = React.useMemo(() => Array.from({ length: 28 }, (_, i) => 6 + ((i * 37 + file.id.length * 11) % 17)), [file.id]);
  const progress = total ? Math.min(1, pos / total) : 0;
  return (
    <div className={cn("flex w-[260px] max-w-full items-center gap-3 rounded-2xl px-3 py-2", mine ? "bg-primary-soft" : "bg-subtle")}>
      <button type="button" onClick={toggle} disabled={!file.can_preview} aria-label={playing ? "Tạm dừng tin thoại" : "Phát tin thoại"} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary text-white disabled:opacity-50">
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : playing ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
      </button>
      <span className="flex h-6 flex-1 items-center gap-[2px]" aria-hidden>
        {bars.map((h, i) => <span key={i} className={cn("w-[3px] rounded-full", i / bars.length <= progress ? "bg-primary" : "bg-primary/35")} style={{ height: h }} />)}
      </span>
      <span className="text-xs tabular-nums text-muted">{duration(Math.round(playing ? pos : total))}</span>
      {!file.can_preview ? <span className="sr-only">{FILE_STATUS[file.status]?.label}</span> : null}
    </div>
  );
}

export function MessageFiles({ files, mine, voice }: { files: FileViewDto[]; mine: boolean; voice?: boolean }) {
  if (!files.length) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {files.map((f) =>
        voice || (f.preview_kind === "audio" && /^audio\//.test(f.mime)) ? (
          <VoicePlayer key={f.id} file={f} mine={mine} />
        ) : f.preview_kind === "image" && f.status !== "blocked" && f.status !== "revoked" ? (
          <ImageTile key={f.id} file={f} />
        ) : f.preview_kind === "video" && f.status === "ready" ? (
          <VideoTile key={f.id} file={f} />
        ) : f.status === "revoked" ? (
          <p key={f.id} className="rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted">Tệp {f.name} đã được thu hồi</p>
        ) : (
          <div key={f.id} className="max-w-[360px]"><FileChip file={f} /></div>
        )
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Trạng thái tin của mình

export function statusOf(m: MessageDto, me: string, cursors: ReceiptCursor[] | null) {
  if (!m.mine) return null;
  if (cursors && cursors.length) return messageStatus(m.seq, me, cursors);
  return m.status;
}

function StatusMark({ status, group, showLabel }: { status: { status: string; read_count: number; recipients: number } | null; group: boolean; showLabel: boolean }) {
  if (!status) return null;
  const label = status.status === "read" ? (group ? "Mọi người đã đọc" : "Đã đọc") : status.status === "delivered" ? (group && status.read_count ? `Đã nhận · ${status.read_count}/${status.recipients} đã đọc` : "Đã nhận") : group && status.read_count ? `Đã gửi · ${status.read_count}/${status.recipients} đã đọc` : "Đã gửi";
  const Icon = status.status === "sent" ? Check : CheckCheck;
  return (
    <span className={cn("inline-flex items-center gap-1 text-[11px]", status.status === "read" ? "text-primary" : "text-muted")} title={label}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {showLabel ? label : <span className="sr-only">{label}</span>}
    </span>
  );
}

// ---------------------------------------------------------------- Một tin

export interface MessageActions {
  canPost: boolean;
  canPin: boolean;
  canCreateCard: boolean;
  isGroup: boolean;
  onReply?: (m: MessageDto) => void;
  onEdit?: (m: MessageDto) => void;
  onThread?: (m: MessageDto) => void;
  onChanged: (m: MessageDto | null, id: string) => void;
  onMarkUnread?: (m: MessageDto) => void;
  onJump?: (messageId: string) => void;
  threadHref?: (m: MessageDto) => string;
  assignHref?: (m: MessageDto) => string;
}

export function SystemLine({ m }: { m: MessageDto }) {
  return (
    <div className="my-2 flex justify-center px-4" data-seq={m.seq} id={`m-${m.id}`}>
      <span className="max-w-[90%] rounded-full bg-subtle px-3 py-1 text-center text-xs text-muted">{m.body} · {timeOf(m.created_at)}</span>
    </div>
  );
}

export function MessageItem({ m, me, cursors, showHeader, showStatusLabel, highlight, actions }: { m: MessageDto; me: string; cursors: ReceiptCursor[] | null; showHeader: boolean; showStatusLabel: boolean; highlight?: boolean; actions: MessageActions }) {
  if (m.kind === "system") return <SystemLine m={m} />;
  const mine = m.mine;
  const status = statusOf(m, me, cursors);
  return (
    <div id={`m-${m.id}`} data-seq={m.seq} className={cn("group/msg relative flex gap-2.5 px-3 py-1 md:px-5", mine ? "flex-row-reverse" : "", highlight && "rounded-lg bg-warning-soft/60 transition-colors")}>
      <div className="w-9 shrink-0">{showHeader ? <Avatar member={m.sender} size={36} /> : null}</div>
      <div className={cn("flex min-w-0 max-w-[min(640px,82%)] flex-col", mine ? "items-end" : "items-start")}>
        {showHeader ? (
          <p className={cn("mb-0.5 flex items-center gap-2 text-[13px]", mine && "flex-row-reverse")}>
            <span className="font-semibold text-navy">{m.sender?.display_name ?? "Hệ thống"}</span>
            {m.sender?.kind === "guest" ? <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-bold text-warning">Khách</span> : null}
            <time dateTime={m.created_at} className="text-xs text-muted">{timeOf(m.created_at)}</time>
            {m.scheduled ? <span className="inline-flex items-center gap-0.5 text-[11px] text-muted"><Clock className="h-3 w-3" aria-hidden />Hẹn giờ</span> : null}
          </p>
        ) : null}
        <MessageBody m={m} actions={actions} />
        {m.thread && !m.thread_root_id ? (
          actions.threadHref ? (
            <Link href={actions.threadHref(m)} className="mt-1 inline-flex min-h-11 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-semibold text-primary hover:bg-primary-soft md:min-h-0">
              <MessageSquareReply className="h-3.5 w-3.5" aria-hidden />
              {m.thread.reply_count ? `${m.thread.reply_count} phản hồi` : "Mở luồng"}
              {m.thread.last_reply_at ? <span className="font-normal text-muted">· lần cuối {timeOf(m.thread.last_reply_at)}</span> : null}
              {m.thread.resolved_at ? <span className="rounded bg-success-soft px-1.5 text-[10px] text-success">Đã giải quyết</span> : null}
            </Link>
          ) : null
        ) : null}
        {m.reactions.length ? <Reactions m={m} actions={actions} /> : null}
        {mine ? (
          <span className="mt-0.5 flex items-center gap-2">
            {m.pinned ? <Pin className="h-3 w-3 text-muted" aria-label="Đã ghim" /> : null}
            <StatusMark status={status} group={actions.isGroup} showLabel={showStatusLabel} />
          </span>
        ) : m.pinned ? <Pin className="mt-0.5 h-3 w-3 text-muted" aria-label="Đã ghim" /> : null}
      </div>
      {!m.recalled ? <MessageMenu m={m} actions={actions} /> : null}
    </div>
  );
}

function MessageBody({ m, actions }: { m: MessageDto; actions: MessageActions }) {
  const mine = m.mine;
  if (m.recalled) return <p className="rounded-2xl border border-dashed border-border px-3 py-2 text-sm italic text-muted">Tin nhắn đã được thu hồi</p>;
  if (m.card) {
    return (
      <div className="w-[min(420px,100%)]">
        {m.forwarded_from ? <ForwardLabel f={m.forwarded_from} /> : null}
        <InteractiveCard card={m.card as CardDto} compact onChanged={() => actions.onChanged(null, m.id)} />
      </div>
    );
  }
  const hasText = Boolean(m.body && m.body.trim());
  return (
    <div className={cn("flex min-w-0 flex-col", mine ? "items-end" : "items-start")}>
      {hasText || m.reply_to || m.forwarded_from ? (
        <div data-taki-bubble={mine ? "mine" : "other"} className={cn("min-w-0 rounded-2xl px-3.5 py-2 text-[14px] leading-relaxed text-text", mine ? "rounded-tr-md bg-primary-soft" : "rounded-tl-md bg-subtle")}>
          {m.forwarded_from ? <ForwardLabel f={m.forwarded_from} /> : null}
          {m.reply_to ? (
            <button type="button" onClick={() => m.reply_to && !m.reply_to.unavailable && actions.onJump?.(m.reply_to.id)} className="mb-1.5 block w-full rounded-md border-l-[3px] border-primary bg-surface/70 px-2 py-1 text-left text-xs">
              <span className="font-semibold text-navy">{m.reply_to.sender_name ?? "Tin gốc"}</span>
              <span className="line-clamp-2 text-muted">{m.reply_to.excerpt}</span>
            </button>
          ) : null}
          {hasText ? <RichText text={m.body!} /> : null}
          {m.edited_at ? <span className="ml-1.5 text-[11px] text-muted">(đã sửa)</span> : null}
        </div>
      ) : null}
      <MessageFiles files={m.files} mine={mine} voice={m.kind === "voice"} />
      {!hasText && m.edited_at ? <span className="text-[11px] text-muted">(đã sửa)</span> : null}
    </div>
  );
}

function ForwardLabel({ f }: { f: NonNullable<MessageDto["forwarded_from"]> }) {
  return (
    <p className="mb-1 flex flex-wrap items-center gap-1 text-[11px] text-muted">
      <Forward className="h-3 w-3" aria-hidden />Chuyển tiếp từ {f.conversation_name} · {f.sender_name}
      {f.files_omitted?.length ? <span className="w-full text-[11px] text-warning">Không kèm {f.files_omitted.length} tệp của người khác (chuyển tiếp không cấp quyền tệp gốc)</span> : null}
    </p>
  );
}

function Reactions({ m, actions }: { m: MessageDto; actions: MessageActions }) {
  const act = useAction(async (key: string, emoji: string, on: boolean) => (await api.post<MessageDto>(`/messages/${m.id}/reactions`, { emoji, on }, key)).data);
  return (
    <div className={cn("mt-1 flex flex-wrap gap-1", m.mine && "justify-end")}>
      {m.reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          disabled={!actions.canPost || act.pending}
          onClick={async () => { const x = await act.run(r.emoji, !r.mine); if (x) actions.onChanged(x, m.id); }}
          title={r.names.join(", ")}
          aria-label={`${r.emoji} ${r.count} người: ${r.names.join(", ")}${r.mine ? " (có bạn)" : ""}`}
          aria-pressed={r.mine}
          className={cn("inline-flex h-11 items-center gap-1 rounded-full border px-2.5 text-xs md:h-7 md:px-2", r.mine ? "border-primary bg-primary-soft text-primary" : "border-border bg-surface text-navy")}
        >
          <span aria-hidden>{r.emoji}</span>{r.count}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Menu thao tác

function MessageMenu({ m, actions }: { m: MessageDto; actions: MessageActions }) {
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [confirmRecall, setConfirmRecall] = React.useState(false);
  const [forwardOpen, setForwardOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [open]);
  const react = useAction(async (key: string, emoji: string, on: boolean) => (await api.post<MessageDto>(`/messages/${m.id}/reactions`, { emoji, on }, key)).data);
  const pin = useAction(async (key: string, pinned: boolean) => (await api.post(`/messages/${m.id}/pin`, { pinned }, key)).data);
  const save = useAction(async (key: string, saved: boolean) => (await api.post(`/messages/${m.id}/save`, { saved }, key)).data);
  const recall = useAction(async (key: string) => (await api.post<MessageDto>(`/messages/${m.id}/recall`, {}, key)).data);
  const close = () => setOpen(false);
  const item = "flex min-h-10 w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm hover:bg-subtle";
  const copyLink = async () => {
    const url = `${window.location.origin}/chat/${m.conversation_id}${m.thread_root_id ? `/threads?thread=${m.thread_root_id}&focus=${m.id}` : `?focus=${m.id}`}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.push({ tone: "success", title: "Đã sao chép liên kết", detail: "Người mở liên kết vẫn cần quyền xem hội thoại" });
    } catch {
      toast.push({ tone: "warning", title: "Không sao chép được", detail: url });
    }
    close();
  };
  return (
    <div ref={ref} className={cn("relative self-start", m.mine ? "order-first" : "")}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} aria-label="Thao tác với tin nhắn" className="grid h-11 w-9 place-items-center rounded-md text-muted opacity-70 hover:bg-subtle hover:text-navy focus:opacity-100 md:h-8 md:w-8 md:opacity-0 md:group-hover/msg:opacity-100">
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </button>
      {open ? (
        <div role="menu" className={cn("absolute top-full z-40 mt-1 w-60 rounded-lg border border-border bg-surface p-1.5 shadow-lg", m.mine ? "left-0" : "right-0")}>
          {actions.canPost && !m.card ? (
            <div className="mb-1 flex flex-wrap gap-0.5 border-b border-border pb-1.5" aria-label="Phản ứng nhanh">
              {REACTION_EMOJI.slice(0, 8).map((e) => {
                const on = m.reactions.some((r) => r.emoji === e && r.mine);
                return (
                  <button key={e} type="button" aria-label={`Phản ứng ${e}`} aria-pressed={on} onClick={async () => { const x = await react.run(e, !on); if (x) actions.onChanged(x, m.id); close(); }} className={cn("grid h-9 w-9 place-items-center rounded-md text-lg hover:bg-subtle", on && "bg-primary-soft")}>
                    {e}
                  </button>
                );
              })}
            </div>
          ) : null}
          {actions.canPost && actions.onReply ? <button type="button" role="menuitem" className={item} onClick={() => { actions.onReply!(m); close(); }}><CornerUpLeft className="h-4 w-4 text-muted" aria-hidden />Trả lời</button> : null}
          {actions.onThread && !m.thread_root_id ? <button type="button" role="menuitem" className={item} onClick={() => { actions.onThread!(m); close(); }}><MessageSquareReply className="h-4 w-4 text-muted" aria-hidden />Trả lời trong luồng</button> : null}
          {m.can_edit && actions.onEdit ? <button type="button" role="menuitem" className={item} onClick={() => { actions.onEdit!(m); close(); }}><Pencil className="h-4 w-4 text-muted" aria-hidden />Sửa tin</button> : null}
          <button type="button" role="menuitem" className={item} onClick={() => { setForwardOpen(true); close(); }}><Share2 className="h-4 w-4 text-muted" aria-hidden />Chuyển tiếp</button>
          <button type="button" role="menuitem" className={item} onClick={copyLink}><Copy className="h-4 w-4 text-muted" aria-hidden />Sao chép liên kết</button>
          {actions.canPin ? (
            <button type="button" role="menuitem" className={item} onClick={async () => { const r = await pin.run(!m.pinned); if (r) { toast.push({ tone: "success", title: m.pinned ? "Đã bỏ ghim" : "Đã ghim tin" }); actions.onChanged({ ...m, pinned: !m.pinned }, m.id); } close(); }}>
              {m.pinned ? <PinOff className="h-4 w-4 text-muted" aria-hidden /> : <Pin className="h-4 w-4 text-muted" aria-hidden />}{m.pinned ? "Bỏ ghim" : "Ghim tin"}
            </button>
          ) : null}
          <button type="button" role="menuitem" className={item} onClick={async () => { const r = await save.run(!m.saved); if (r) { toast.push({ tone: "success", title: m.saved ? "Đã bỏ lưu" : "Đã lưu vào mục cá nhân" }); actions.onChanged({ ...m, saved: !m.saved }, m.id); } close(); }}>
            {m.saved ? <BookmarkCheck className="h-4 w-4 text-primary" aria-hidden /> : <Bookmark className="h-4 w-4 text-muted" aria-hidden />}{m.saved ? "Bỏ lưu" : "Lưu tin"}
          </button>
          {actions.onMarkUnread && !m.mine ? <button type="button" role="menuitem" className={item} onClick={() => { actions.onMarkUnread!(m); close(); }}><Eye className="h-4 w-4 text-muted" aria-hidden />Đánh dấu chưa đọc</button> : null}
          {actions.canCreateCard && actions.assignHref && !m.card ? <Link role="menuitem" className={item} href={actions.assignHref(m)} onClick={close}><ListTodo className="h-4 w-4 text-muted" aria-hidden />Tạo công việc từ tin</Link> : null}
          {m.can_recall ? <button type="button" role="menuitem" className={cn(item, "text-danger")} onClick={() => { setConfirmRecall(true); close(); }}><Undo2 className="h-4 w-4" aria-hidden />Thu hồi</button> : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={confirmRecall}
        onClose={() => setConfirmRecall(false)}
        title="Thu hồi tin nhắn?"
        description="Tin sẽ hiển thị là 'Tin nhắn đã được thu hồi' với mọi người. Thu hồi không xoá được bản người khác đã tải về hoặc chụp lại."
        confirmLabel="Thu hồi"
        tone="danger"
        loading={recall.pending}
        onConfirm={async () => { const r = await recall.run(); if (r) { actions.onChanged(r, m.id); setConfirmRecall(false); } }}
      />
      <ForwardDialog open={forwardOpen} onClose={() => setForwardOpen(false)} message={m} />
    </div>
  );
}

// ---------------------------------------------------------------- Chuyển tiếp

export function ForwardDialog({ open, onClose, message }: { open: boolean; onClose: () => void; message: MessageDto }) {
  const toast = useToast();
  const [list, setList] = React.useState<ConvListItem[]>([]);
  const [q, setQ] = React.useState("");
  const [picked, setPicked] = React.useState<string[]>([]);
  const [note, setNote] = React.useState("");
  React.useEffect(() => {
    if (!open) return;
    setPicked([]);
    setNote("");
    api.get<{ items: ConvListItem[] }>("/conversations").then((r) => setList(r.data.items.filter((c) => c.status === "active"))).catch(() => setList([]));
  }, [open]);
  const act = useAction(async (key: string) => (await api.post<{ forwarded: unknown[]; files_omitted: string[] }>(`/messages/${message.id}/forward`, { conversation_ids: picked, note: note.trim() || null }, key)).data);
  const shown = list.filter((c) => !q.trim() || fold(c.name).includes(fold(q)));
  const othersFiles = message.files.filter((f) => !f.owner || !message.mine);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Chuyển tiếp tin nhắn"
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<Forward className="h-4 w-4" />} loading={act.pending} disabledReason={picked.length ? null : "Chọn ít nhất một hội thoại"} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã chuyển tiếp tới ${picked.length} hội thoại`, detail: r.files_omitted.length ? `Không kèm ${r.files_omitted.length} tệp của người khác` : undefined }); onClose(); } }}>Chuyển tiếp</Button></>}
    >
      <div className="space-y-3">
        <p className="rounded-md bg-subtle px-3 py-2 text-sm text-muted">{plain(message.body, 160) || (message.files[0]?.name ?? "Tin nhắn")}</p>
        {message.files.length ? (
          <p className="flex items-start gap-2 text-xs text-warning"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Chỉ tệp do bạn tải lên được chuyển kèm. Tệp của người khác không chuyển quyền cho người nhận mới{othersFiles.length ? "" : ""}; tin vẫn giữ nhãn nguồn.</p>
        ) : null}
        <label className="block text-sm">
          <span className="sr-only">Tìm hội thoại</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm hội thoại…" className="h-10 w-full rounded-md border border-border-strong px-3 text-sm outline-none focus:border-primary" />
        </label>
        <ul className="max-h-64 space-y-1 overflow-y-auto" aria-label="Hội thoại nhận">
          {shown.map((c) => {
            const on = picked.includes(c.id);
            return (
              <li key={c.id}>
                <label className={cn("flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-subtle", on && "bg-primary-soft")}>
                  <input type="checkbox" checked={on} onChange={() => setPicked((p) => (on ? p.filter((x) => x !== c.id) : p.length >= 10 ? p : [...p, c.id]))} className="h-4 w-4" />
                  {c.kind === "dm" ? <Avatar member={c.peer} size={30} /> : <ConvIcon icon={c.icon} kind={c.kind} size={30} />}
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-navy">{c.name}</span>
                  <span className="text-xs text-muted">{c.kind_label}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <label className="block text-sm">
          <span className="font-semibold text-navy">Lời nhắn kèm (không bắt buộc)</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} className="mt-1 w-full rounded-md border border-border-strong px-3 py-2 text-sm outline-none focus:border-primary" />
        </label>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Tin chờ gửi (client)

export function PendingItem({ p, onRetry, onDiscard }: { p: PendingMsg; onRetry: () => void; onDiscard: () => void }) {
  const failed = p.state === "failed";
  return (
    <div className="flex flex-row-reverse gap-2.5 px-3 py-1 md:px-5" aria-live="polite">
      <div className="w-9 shrink-0" />
      <div className="flex max-w-[min(640px,82%)] flex-col items-end">
        <div className={cn("rounded-2xl rounded-tr-md px-3.5 py-2 text-[14px]", failed ? "border border-danger/40 bg-danger-soft" : "bg-primary-soft opacity-80")}>
          {p.reply_preview ? <span className="mb-1 block rounded-md border-l-[3px] border-primary bg-surface/70 px-2 py-1 text-xs text-muted">{p.reply_preview.sender_name}: {p.reply_preview.excerpt}</span> : null}
          {p.body ? <RichText text={p.body} /> : null}
          {p.file_names.length ? <span className="mt-1 block text-xs text-muted">{p.kind === "voice" ? "Tin nhắn thoại" : `Tệp: ${p.file_names.join(", ")}`}</span> : null}
        </div>
        <span className={cn("mt-0.5 flex flex-wrap items-center justify-end gap-2 text-[11px]", failed ? "text-danger" : "text-muted")}>
          {failed ? <AlertCircle className="h-3.5 w-3.5" aria-hidden /> : p.state === "waiting" ? <Clock className="h-3.5 w-3.5" aria-hidden /> : <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
          {failed ? `Gửi lỗi${p.error ? `: ${p.error}` : ""}` : p.state === "waiting" ? "Chờ có mạng để gửi" : "Đang gửi"}
          {failed ? (
            <>
              <button type="button" onClick={onRetry} className="inline-flex min-h-11 items-center gap-1 rounded px-1.5 font-semibold text-primary hover:bg-primary-soft md:min-h-8"><RotateCcw className="h-3.5 w-3.5" aria-hidden />Thử lại</button>
              <button type="button" onClick={onDiscard} className="inline-flex min-h-11 items-center gap-1 rounded px-1.5 font-semibold text-danger hover:bg-danger-soft md:min-h-8"><Trash2 className="h-3.5 w-3.5" aria-hidden />Xoá bản chờ</button>
            </>
          ) : null}
        </span>
      </div>
    </div>
  );
}

export function DaySeparator({ label }: { label: string }) {
  return (
    <div className="my-3 flex justify-center" role="separator" aria-label={label}>
      <span className="rounded-full bg-subtle px-3 py-1 text-xs font-medium text-muted">{label}</span>
    </div>
  );
}

export { Download, SmilePlus };
