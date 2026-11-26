"use client";
/**
 * G1 Chat: ô soạn tin (M03/M04/M05/M34): nhiều dòng, Enter gửi / Shift+Enter xuống dòng (theo cài đặt cá nhân), @ nhắc tên,
 * emoji, đính kèm nhiều tệp (tải từng phần), ảnh nguyên chất lượng/tối ưu, chụp ảnh (điện thoại), tin thoại, menu + (Tệp, Ảnh,
 * Khảo sát, Công việc, Lịch họp, Hẹn giờ gửi), trả lời trích dẫn, sửa tin, bản nháp (giữ khi mất mạng).
 */
import * as React from "react";
import Link from "next/link";
import { CalendarPlus, Camera, Clock, File as FileIcon, Image as ImageIcon, ListChecks, ListTodo, Mic, Paperclip, Plus, Send, Smile, Square, Trash2, X } from "lucide-react";
import { Button, Checkbox, Field, Input, Modal, Select, Textarea, cn, useToast } from "@taki/design-system";
import { fold, localParts, localToUtc } from "@taki/domain";
import { api, ApiError, newIdempotencyKey, useAction } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useOnline } from "@/lib/realtime";
import { fileSize } from "@/lib/format";
import { Avatar, FileTypeIcon, type MemberLite, type UploadItem, type useUploader } from "./common";
import { decodeMentions, encodeMentions, EMOJI_BASIC, plain, queueMessage, safeLocal, useServerNow, type ConvDetail, type ConvMember, type MessageDto } from "./g1-shared";

type Uploader = ReturnType<typeof useUploader>;

export interface ComposerProps {
  conv: ConvDetail;
  threadRootId?: string | null;
  uploader: Uploader;
  quality: "optimized" | "original";
  setQuality: (q: "optimized" | "original") => void;
  voiceUploader: Uploader;
  members: ConvMember[];
  replyTo: MessageDto | null;
  onCancelReply: () => void;
  editing: MessageDto | null;
  onCancelEdit: () => void;
  onEdited: (m: MessageDto) => void;
  onQueued?: () => void;
  placeholder?: string;
  mobile?: boolean;
}

const LIVE_STATES: UploadItem["state"][] = ["hashing", "uploading", "paused", "completing"];

export function Composer(props: ComposerProps) {
  const { conv, threadRootId = null, uploader, members, replyTo, editing, mobile } = props;
  const toast = useToast();
  const { session, me } = useSession();
  const online = useOnline();
  const enterToSend = session?.current?.prefs?.enter_to_send ?? true;
  const draftKey = `taki.g1.draft.${me?.id ?? "anon"}.${conv.id}${threadRootId ? `.${threadRootId}` : ""}`;
  const [text, setText] = React.useState("");
  const picked = React.useRef(new Map<string, string>());
  const [suggest, setSuggest] = React.useState<{ q: string; start: number; index: number } | null>(null);
  const [emojiOpen, setEmojiOpen] = React.useState(false);
  const [plusOpen, setPlusOpen] = React.useState(false);
  const [pollOpen, setPollOpen] = React.useState(false);
  const [schedOpen, setSchedOpen] = React.useState(false);
  const ta = React.useRef<HTMLTextAreaElement>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const imageInput = React.useRef<HTMLInputElement>(null);
  const cameraInput = React.useRef<HTMLInputElement>(null);
  const lastTyping = React.useRef(0);
  const draftTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const plusRef = React.useRef<HTMLDivElement>(null);

  // Bản nháp: ưu tiên bản trên máy (giữ khi mất mạng), sau đó bản lưu ở máy chủ
  React.useEffect(() => {
    const local = safeLocal(() => window.localStorage.getItem(draftKey), null);
    const initial = local ?? (!threadRootId ? conv.my.draft ?? "" : "");
    const d = decodeMentions(initial);
    picked.current = d.picked;
    setText(d.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  React.useEffect(() => {
    if (!editing) return;
    const d = decodeMentions(editing.body ?? "");
    picked.current = d.picked;
    setText(d.text);
    ta.current?.focus();
  }, [editing]);

  React.useEffect(() => {
    if (replyTo) ta.current?.focus();
  }, [replyTo]);

  React.useEffect(() => {
    if (!plusOpen) return;
    const h = (e: MouseEvent) => { if (plusRef.current && !plusRef.current.contains(e.target as Node)) setPlusOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [plusOpen]);

  // Tự giãn chiều cao
  React.useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const saveDraft = (value: string) => {
    if (editing) return;
    safeLocal(() => (value ? window.localStorage.setItem(draftKey, value) : window.localStorage.removeItem(draftKey)), undefined);
    if (threadRootId || !conv.can.post) return;
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      if (!navigator.onLine) return;
      void api.put(`/conversations/${conv.id}/draft`, { body: encodeMentions(value, picked.current) }, newIdempotencyKey("draft")).catch(() => undefined);
    }, 1200);
  };

  const typing = () => {
    const now = Date.now();
    if (now - lastTyping.current < 3000 || !navigator.onLine) return;
    lastTyping.current = now;
    void api.post(`/conversations/${conv.id}/typing`, { thread_root_id: threadRootId }, newIdempotencyKey("typ")).catch(() => undefined);
  };

  const onChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const v = e.target.value;
    setText(v);
    saveDraft(v);
    if (v.trim()) typing();
    const caret = e.target.selectionStart ?? v.length;
    const before = v.slice(0, caret);
    const mm = /(^|\s)@([^\s@]{0,30})$/.exec(before);
    setSuggest(mm ? { q: mm[2], start: caret - mm[2].length - 1, index: 0 } : null);
  };

  const candidates = React.useMemo(() => {
    if (!suggest) return [];
    const list: { id: string; name: string; member?: MemberLite; all?: boolean }[] = [];
    if (conv.can.announce_all && conv.kind !== "dm" && (!suggest.q || "all".startsWith(fold(suggest.q)) || "tat ca".startsWith(fold(suggest.q)))) list.push({ id: "all", name: "all", all: true });
    for (const m of members) {
      if (m.is_me || !m.member) continue;
      const hay = fold(`${m.member.display_name} ${m.member.full_name}`);
      if (!suggest.q || fold(suggest.q).split(" ").every((w) => hay.includes(w))) list.push({ id: m.member_id, name: m.member.display_name, member: m.member });
    }
    return list.slice(0, 8);
  }, [suggest, members, conv.can.announce_all, conv.kind]);

  const pick = (c: { id: string; name: string; all?: boolean }) => {
    if (!suggest) return;
    const caret = ta.current?.selectionStart ?? text.length;
    const insert = c.all ? "@all " : `@${c.name} `;
    const next = text.slice(0, suggest.start) + insert + text.slice(caret);
    if (!c.all) picked.current.set(c.name, c.id);
    setText(next);
    saveDraft(next);
    setSuggest(null);
    requestAnimationFrame(() => {
      const pos = suggest.start + insert.length;
      ta.current?.focus();
      ta.current?.setSelectionRange(pos, pos);
    });
  };

  const insertText = (s: string) => {
    const el = ta.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + s + text.slice(end);
    setText(next);
    saveDraft(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + s.length, start + s.length);
    });
  };

  const attachable = uploader.items.filter((i) => i.file_id && (i.state === "ready" || i.state === "scanning"));
  const uploading = uploader.items.some((i) => LIVE_STATES.includes(i.state));
  const canPost = conv.can.post;

  const edit = useAction(async (key: string, body: string) => (await api.patch<MessageDto>(`/messages/${editing!.id}`, { body }, key)).data);

  const send = async () => {
    if (!canPost) return;
    const body = encodeMentions(text.trim() ? text : "", picked.current).trim();
    if (editing) {
      const r = await edit.run(body);
      if (r) {
        props.onEdited(r);
        setText("");
        picked.current = new Map();
        props.onCancelEdit();
      }
      return;
    }
    if (uploading) {
      toast.push({ tone: "warning", title: "Tệp đang tải lên", detail: "Chờ tải xong rồi gửi, hoặc bỏ tệp khỏi hàng đợi" });
      return;
    }
    if (!body && !attachable.length) return;
    queueMessage({
      conversation_id: conv.id,
      body,
      reply_to_id: replyTo?.id ?? null,
      reply_preview: replyTo ? { sender_name: replyTo.sender?.display_name ?? null, excerpt: plain(replyTo.body, 80) || "Tệp đính kèm" } : null,
      thread_root_id: threadRootId,
      file_ids: attachable.map((i) => i.file_id!),
      file_names: attachable.map((i) => i.name),
      kind: "text"
    });
    for (const i of attachable) void uploader.cancel(i.key);
    setText("");
    picked.current = new Map();
    safeLocal(() => window.localStorage.removeItem(draftKey), undefined);
    if (draftTimer.current) clearTimeout(draftTimer.current);
    props.onCancelReply();
    props.onQueued?.();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggest && candidates.length) {
      if (e.key === "ArrowDown") { e.preventDefault(); setSuggest({ ...suggest, index: (suggest.index + 1) % candidates.length }); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setSuggest({ ...suggest, index: (suggest.index - 1 + candidates.length) % candidates.length }); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(candidates[suggest.index]); return; }
      if (e.key === "Escape") { setSuggest(null); return; }
    }
    if (e.key === "Escape" && (editing || replyTo)) { editing ? props.onCancelEdit() : props.onCancelReply(); return; }
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const modifier = e.ctrlKey || e.metaKey;
    if ((enterToSend && !e.shiftKey && !modifier && !mobile) || (!enterToSend && modifier)) {
      e.preventDefault();
      void send();
    }
  };

  const addFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const max = conv.settings.max_file_mb * 1024 * 1024;
    const ok = [...files].filter((f) => f.size <= max);
    if (ok.length < files.length) toast.push({ tone: "warning", title: `Có tệp vượt giới hạn ${conv.settings.max_file_mb} MB, không tải lên` });
    if (ok.length) uploader.add(ok);
  };

  const recorder = useVoiceRecorder((file) => props.voiceUploader.add([file]));
  const disabledReason = !canPost ? (conv.status === "archived" ? "Nhóm đã lưu trữ, chỉ đọc" : "Tham gia hội thoại để gửi tin") : null;
  const placeholder = disabledReason ?? props.placeholder ?? (conv.kind === "dm" ? `Nhập tin nhắn cho ${conv.name}…` : `Nhập tin nhắn vào ${conv.name}…`);
  const hasContent = Boolean(text.trim() || attachable.length);
  const btn = "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted hover:bg-subtle hover:text-primary disabled:opacity-40 md:h-9 md:w-9";

  return (
    <div className="border-t border-border bg-surface px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 md:px-4">
      {!online ? <p className="mb-1.5 rounded-md bg-warning-soft px-3 py-1.5 text-xs text-warning" role="status">Mất mạng: bản nháp và tin chờ gửi được giữ lại, tự gửi một lần khi có kết nối.</p> : null}
      {replyTo || editing ? (
        <div className="mb-2 flex items-start gap-2 rounded-md border-l-[3px] border-primary bg-primary-soft px-3 py-1.5 text-sm">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-primary">{editing ? `Đang sửa tin (trong ${conv.settings.edit_window_minutes} phút sau khi gửi)` : `Trả lời ${replyTo!.sender?.display_name ?? ""}`}</p>
            <p className="truncate text-muted">{plain((editing ?? replyTo)!.body, 120) || "Tệp đính kèm"}</p>
          </div>
          <button type="button" onClick={editing ? props.onCancelEdit : props.onCancelReply} aria-label={editing ? "Huỷ sửa" : "Huỷ trả lời"} className="grid h-8 w-8 place-items-center rounded hover:bg-surface"><X className="h-4 w-4" aria-hidden /></button>
        </div>
      ) : null}
      <AttachTray uploader={uploader} voice={props.voiceUploader} quality={props.quality} setQuality={props.setQuality} />
      {recorder.state === "recording" ? (
        <div className="mb-2 flex items-center gap-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="status">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-danger" aria-hidden />Đang ghi âm {Math.floor(recorder.seconds / 60)}:{String(recorder.seconds % 60).padStart(2, "0")}
          <span className="ml-auto flex gap-2">
            <Button size="sm" onClick={recorder.cancel} icon={<Trash2 className="h-4 w-4" />}>Huỷ</Button>
            <Button size="sm" variant="primary" onClick={recorder.stop} icon={<Square className="h-4 w-4" />}>Dừng và gửi</Button>
          </span>
        </div>
      ) : null}
      <div className="relative flex items-end gap-1">
        <div ref={plusRef} className="relative">
          <button type="button" className={btn} onClick={() => setPlusOpen((v) => !v)} disabled={!canPost || Boolean(editing)} aria-haspopup="menu" aria-expanded={plusOpen} aria-label="Thêm: tệp, ảnh, khảo sát, công việc, lịch họp, hẹn giờ">
            <Plus className="h-5 w-5" aria-hidden />
          </button>
          {plusOpen ? (
            <div role="menu" className="absolute bottom-full left-0 z-40 mb-2 w-60 rounded-lg border border-border bg-surface p-1.5 shadow-lg">
              <MenuBtn icon={FileIcon} label="Tệp" onClick={() => { fileInput.current?.click(); setPlusOpen(false); }} />
              <MenuBtn icon={ImageIcon} label="Ảnh" onClick={() => { imageInput.current?.click(); setPlusOpen(false); }} />
              <MenuBtn icon={ListChecks} label="Khảo sát" disabled={!conv.can.create_card || conv.kind === "dm"} reason={conv.kind === "dm" ? "Khảo sát dùng trong nhóm" : "Vai trò không có quyền tạo thẻ"} onClick={() => { setPollOpen(true); setPlusOpen(false); }} />
              {conv.can.create_card ? <MenuLink icon={ListTodo} label="Công việc" href={`/chat/${conv.id}/assign`} /> : <MenuBtn icon={ListTodo} label="Công việc" disabled reason="Vai trò không có quyền tạo thẻ" onClick={() => undefined} />}
              <MenuLink icon={CalendarPlus} label="Lịch họp" href={`/meetings/new?conversation=${conv.id}`} />
              <MenuBtn icon={Clock} label="Hẹn giờ gửi" disabled={Boolean(threadRootId)} reason="Hẹn giờ dùng cho tin chính của hội thoại" onClick={() => { setSchedOpen(true); setPlusOpen(false); }} />
            </div>
          ) : null}
        </div>
        <div className="relative min-w-0 flex-1">
          {suggest && candidates.length ? (
            <ul role="listbox" aria-label="Gợi ý nhắc tên" className="absolute bottom-full left-0 z-40 mb-2 max-h-64 w-72 max-w-full overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg">
              {candidates.map((c, i) => (
                <li key={c.id} role="option" aria-selected={i === suggest.index}>
                  <button type="button" onMouseDown={(e) => { e.preventDefault(); pick(c); }} className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm", i === suggest.index ? "bg-primary-soft" : "hover:bg-subtle")}>
                    {c.all ? <span className="grid h-7 w-7 place-items-center rounded-full bg-warning-soft text-xs font-bold text-warning">@</span> : <Avatar member={c.member} size={28} />}
                    <span className="min-w-0 flex-1 truncate font-medium text-navy">{c.all ? "all (nhắc toàn nhóm, có giới hạn)" : c.name}</span>
                    {c.member?.title ? <span className="truncate text-xs text-muted">{c.member.title}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <label htmlFor={`composer-${conv.id}-${threadRootId ?? "main"}`} className="sr-only">Soạn tin nhắn</label>
          <textarea
            id={`composer-${conv.id}-${threadRootId ?? "main"}`}
            ref={ta}
            rows={1}
            value={text}
            onChange={onChange}
            onKeyDown={onKeyDown}
            onBlur={() => setTimeout(() => setSuggest(null), 150)}
            disabled={!canPost}
            placeholder={placeholder}
            aria-describedby={`composer-hint-${conv.id}`}
            className="block max-h-40 min-h-11 w-full resize-none rounded-2xl border border-border bg-bg px-4 py-2.5 text-[15px] outline-none focus:border-primary focus:bg-surface disabled:cursor-not-allowed md:min-h-10 md:text-sm"
          />
          <span id={`composer-hint-${conv.id}`} className="sr-only">{enterToSend ? "Enter để gửi, Shift Enter để xuống dòng" : "Ctrl Enter để gửi, Enter để xuống dòng"}. Gõ @ để nhắc tên.</span>
          {emojiOpen ? (
            <div className="absolute bottom-full right-0 z-40 mb-2 grid w-64 grid-cols-8 gap-0.5 rounded-lg border border-border bg-surface p-2 shadow-lg" role="dialog" aria-label="Chọn biểu tượng cảm xúc">
              {EMOJI_BASIC.map((e) => <button key={e} type="button" onClick={() => { insertText(e); setEmojiOpen(false); }} className="grid h-8 w-8 place-items-center rounded text-lg hover:bg-subtle" aria-label={`Chèn ${e}`}>{e}</button>)}
            </div>
          ) : null}
        </div>
        {!mobile ? (
          <>
            <button type="button" className={btn} onClick={() => setEmojiOpen((v) => !v)} disabled={!canPost} aria-label="Biểu tượng cảm xúc" aria-expanded={emojiOpen}><Smile className="h-5 w-5" aria-hidden /></button>
            <button type="button" className={btn} onClick={() => fileInput.current?.click()} disabled={!canPost || Boolean(editing)} aria-label="Đính kèm tệp"><Paperclip className="h-5 w-5" aria-hidden /></button>
          </>
        ) : (
          <>
            <button type="button" className={btn} onClick={() => imageInput.current?.click()} disabled={!canPost || Boolean(editing)} aria-label="Gửi ảnh"><ImageIcon className="h-5 w-5" aria-hidden /></button>
            <button type="button" className={btn} onClick={() => cameraInput.current?.click()} disabled={!canPost || Boolean(editing)} aria-label="Chụp ảnh"><Camera className="h-5 w-5" aria-hidden /></button>
          </>
        )}
        {!hasContent && !editing ? (
          <button type="button" className={btn} onClick={recorder.start} disabled={!canPost || !recorder.supported || recorder.state === "recording"} aria-label={recorder.supported ? "Ghi âm tin thoại" : "Trình duyệt không hỗ trợ ghi âm"} title={recorder.supported ? "Ghi âm tin thoại" : "Trình duyệt không hỗ trợ ghi âm"}>
            <Mic className="h-5 w-5" aria-hidden />
          </button>
        ) : null}
        <button type="button" onClick={() => void send()} disabled={!canPost || (!hasContent && !editing) || edit.pending} aria-label={editing ? "Lưu tin đã sửa" : "Gửi"} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary text-white hover:bg-primary-strong disabled:opacity-40 md:h-10 md:w-10">
          <Send className="h-5 w-5" aria-hidden />
        </button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} aria-hidden tabIndex={-1} />
        <input ref={imageInput} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} aria-hidden tabIndex={-1} />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} aria-hidden tabIndex={-1} />
      </div>
      {recorder.error ? <p className="mt-1 text-xs text-danger">{recorder.error}</p> : null}
      <PollDialog open={pollOpen} onClose={() => setPollOpen(false)} conversationId={conv.id} />
      <ScheduleDialog open={schedOpen} onClose={() => setSchedOpen(false)} conv={conv} initialBody={encodeMentions(text, picked.current)} onScheduled={() => { setText(""); saveDraft(""); }} />
    </div>
  );
}

function MenuBtn({ icon: Icon, label, onClick, disabled, reason }: { icon: React.ComponentType<{ className?: string }>; label: string; onClick: () => void; disabled?: boolean; reason?: string }) {
  return (
    <button type="button" role="menuitem" onClick={onClick} disabled={disabled} title={disabled ? reason : undefined} className="flex min-h-10 w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-50">
      <Icon className="h-4 w-4 text-primary" aria-hidden />{label}
      {disabled && reason ? <span className="sr-only">: {reason}</span> : null}
    </button>
  );
}

function MenuLink({ icon: Icon, label, href }: { icon: React.ComponentType<{ className?: string }>; label: string; href: string }) {
  return (
    <Link role="menuitem" href={href} className="flex min-h-10 w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm hover:bg-subtle">
      <Icon className="h-4 w-4 text-primary" aria-hidden />{label}
    </Link>
  );
}

/** Khay tệp chờ gửi: tiến độ, tạm dừng/tiếp tục, trạng thái kiểm tra, bị chặn (không gửi). */
function AttachTray({ uploader, voice, quality, setQuality }: { uploader: Uploader; voice: Uploader; quality: "optimized" | "original"; setQuality: (q: "optimized" | "original") => void }) {
  const items = [...uploader.items, ...voice.items.filter((i) => i.state !== "ready" && i.state !== "scanning")];
  if (!items.length) return null;
  const label: Record<UploadItem["state"], string> = { hashing: "Đang chuẩn bị", uploading: "Đang tải", paused: "Tạm dừng", completing: "Đang xác minh", scanning: "Đang kiểm tra an toàn", ready: "Sẵn sàng gửi", blocked: "Bị chặn, không gửi được", failed: "Thất bại", error: "Lỗi" };
  const hasImage = uploader.items.some((i) => i.file.type.startsWith("image/"));
  return (
    <div className="mb-2 rounded-lg border border-border bg-bg p-2" aria-label="Tệp chờ gửi">
      <ul className="space-y-1.5">
        {items.map((it) => {
          const u = uploader.items.includes(it) ? uploader : voice;
          return (
            <li key={it.key} className="flex items-center gap-2 text-sm">
              <FileTypeIcon ext={it.name.split(".").pop() ?? ""} className="h-8 w-8" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-navy">{it.name} <span className="font-normal text-muted">({fileSize(it.size)})</span></p>
                {["uploading", "paused", "hashing"].includes(it.state) ? (
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuenow={it.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`Tiến độ ${it.name}`}>
                    <div className="h-full rounded-full bg-primary" style={{ width: `${it.progress}%` }} />
                  </div>
                ) : null}
                {it.error ? <p className="text-xs text-danger">{it.error}</p> : null}
              </div>
              <span className={cn("shrink-0 text-xs font-semibold", it.state === "ready" ? "text-success" : it.state === "blocked" || it.state === "error" || it.state === "failed" ? "text-danger" : it.state === "scanning" ? "text-warning" : "text-muted")}>
                {it.state === "uploading" ? `${it.progress}%` : label[it.state]}
              </span>
              {it.state === "uploading" ? <button type="button" onClick={() => u.pause(it.key)} className="rounded px-1.5 py-1 text-xs text-primary hover:bg-subtle">Tạm dừng</button> : null}
              {it.state === "paused" || it.state === "error" ? <button type="button" onClick={() => u.resume(it.key)} className="rounded px-1.5 py-1 text-xs text-primary hover:bg-subtle">{it.state === "error" ? "Thử lại" : "Tiếp tục"}</button> : null}
              <button type="button" onClick={() => void u.cancel(it.key)} aria-label={`Bỏ ${it.name}`} className="grid h-8 w-8 place-items-center rounded hover:bg-subtle"><X className="h-4 w-4" aria-hidden /></button>
            </li>
          );
        })}
      </ul>
      {hasImage ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Ảnh gửi đi:</span>
          {(["optimized", "original"] as const).map((q) => (
            <button key={q} type="button" onClick={() => setQuality(q)} aria-pressed={quality === q} className={cn("rounded-full border px-2.5 py-1", quality === q ? "border-primary bg-primary-soft text-primary" : "border-border")}>
              {q === "optimized" ? "Tối ưu dung lượng" : "Nguyên chất lượng"}
            </button>
          ))}
          <span>(áp dụng cho ảnh thêm tiếp theo)</span>
        </div>
      ) : null}
    </div>
  );
}

/** Ghi âm tin thoại bằng MediaRecorder; dừng thì tải lên như tệp rồi gửi tin thoại. */
function useVoiceRecorder(onFile: (f: File) => void) {
  const [state, setState] = React.useState<"idle" | "recording">("idle");
  const [seconds, setSeconds] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const rec = React.useRef<MediaRecorder | null>(null);
  const chunks = React.useRef<Blob[]>([]);
  const cancelled = React.useRef(false);
  const timer = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const [supported, setSupported] = React.useState(false);
  React.useEffect(() => setSupported(typeof window !== "undefined" && "MediaRecorder" in window && Boolean(navigator.mediaDevices?.getUserMedia)), []);
  const cleanup = () => {
    if (timer.current) clearInterval(timer.current);
    rec.current?.stream.getTracks().forEach((t) => t.stop());
    rec.current = null;
    setState("idle");
  };
  const start = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : "";
      const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      cancelled.current = false;
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      r.onstop = () => {
        const type = r.mimeType || "audio/webm";
        const blob = new Blob(chunks.current, { type });
        cleanup();
        if (cancelled.current || !blob.size) return;
        const ext = type.includes("mp4") ? "m4a" : "webm";
        const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
        onFile(new File([blob], `Tin_nhan_thoai_${stamp}.${ext}`, { type }));
      };
      rec.current = r;
      r.start();
      setSeconds(0);
      setState("recording");
      timer.current = setInterval(() => setSeconds((s) => {
        if (s + 1 >= 300) rec.current?.stop();
        return s + 1;
      }), 1000);
    } catch {
      setError("Không truy cập được micro. Kiểm tra quyền micro của trình duyệt.");
      cleanup();
    }
  };
  return { state, seconds, error, supported, start, stop: () => rec.current?.stop(), cancel: () => { cancelled.current = true; rec.current?.stop(); } };
}

// ---------------------------------------------------------------- Khảo sát (API G5)

function PollDialog({ open, onClose, conversationId }: { open: boolean; onClose: () => void; conversationId: string }) {
  const toast = useToast();
  const [question, setQuestion] = React.useState("");
  const [options, setOptions] = React.useState(["", ""]);
  const [anonymous, setAnonymous] = React.useState(false);
  const [multiple, setMultiple] = React.useState(false);
  React.useEffect(() => {
    if (open) { setQuestion(""); setOptions(["", ""]); setAnonymous(false); setMultiple(false); }
  }, [open]);
  const clean = options.map((o) => o.trim()).filter(Boolean);
  const act = useAction(async (key: string) => (await api.post("/polls", { question: question.trim(), options: clean, anonymous, multiple, results_visibility: "after_vote", context_type: "conversation", context_id: conversationId }, key)).data);
  const reason = question.trim().length < 3 ? "Nhập câu hỏi" : clean.length < 2 ? "Cần ít nhất 2 phương án" : new Set(clean).size < clean.length ? "Phương án bị trùng" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo khảo sát trong hội thoại" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={reason} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo khảo sát" }); onClose(); } }}>Tạo khảo sát</Button></>}>
      <div className="space-y-3">
        <Field label="Câu hỏi" htmlFor="poll-q" required><Input id="poll-q" value={question} maxLength={200} onChange={(e) => setQuestion(e.target.value)} /></Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-navy">Phương án</legend>
          {options.map((o, i) => (
            <div key={i} className="flex gap-2">
              <Input aria-label={`Phương án ${i + 1}`} value={o} maxLength={100} onChange={(e) => setOptions((xs) => xs.map((x, j) => (j === i ? e.target.value : x)))} />
              {options.length > 2 ? <button type="button" onClick={() => setOptions((xs) => xs.filter((_, j) => j !== i))} aria-label={`Bỏ phương án ${i + 1}`} className="grid h-10 w-10 place-items-center rounded hover:bg-subtle"><X className="h-4 w-4" aria-hidden /></button> : null}
            </div>
          ))}
          {options.length < 10 ? <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} onClick={() => setOptions((xs) => [...xs, ""])}>Thêm phương án</Button> : null}
        </fieldset>
        <Checkbox label="Ẩn danh" description="Ghi rõ trên thẻ trước khi bỏ phiếu: không hiển thị ai chọn phương án nào." checked={anonymous} onChange={setAnonymous} />
        <Checkbox label="Cho chọn nhiều phương án" checked={multiple} onChange={setMultiple} />
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Hẹn giờ gửi

export function ScheduleDialog({ open, onClose, conv, initialBody, onScheduled, editing }: { open: boolean; onClose: () => void; conv: ConvDetail; initialBody: string; onScheduled?: () => void; editing?: { id: string; body: string; send_at: string; timezone: string; repeat_rule: string; version: number } | null }) {
  const toast = useToast();
  const { me } = useSession();
  const now = useServerNow();
  const tz = editing?.timezone ?? me?.timezone ?? "Asia/Ho_Chi_Minh";
  const [body, setBody] = React.useState("");
  const [date, setDate] = React.useState("");
  const [time, setTime] = React.useState("");
  const [repeat, setRepeat] = React.useState("none");
  React.useEffect(() => {
    if (!open) return;
    const base = editing ? editing.send_at : new Date(Date.parse(now) + 60 * 60_000).toISOString();
    const p = localParts(base, tz);
    setDate(p.date);
    setTime(`${String(p.hour).padStart(2, "0")}:${String(editing ? p.minute : 0).padStart(2, "0")}`);
    setBody(decodeMentions(editing?.body ?? initialBody).text);
    setRepeat(editing?.repeat_rule ?? "none");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const sendAt = date && time ? new Date(localToUtc(date, time, tz)).toISOString() : null;
  const reason = !body.trim() ? "Nhập nội dung" : !sendAt ? "Chọn ngày giờ" : Date.parse(sendAt) < Date.parse(now) + 60_000 ? "Thời điểm gửi phải ở tương lai" : null;
  const act = useAction(async (key: string) => {
    const payload = { body: encodeMentions(body, decodeMentions(editing?.body ?? initialBody).picked).trim(), send_at: sendAt, timezone: tz, repeat_rule: repeat };
    return editing ? (await api.patch(`/conversations/${conv.id}/scheduled/${editing.id}`, { ...payload, expected_version: editing.version }, key)).data : (await api.post(`/conversations/${conv.id}/scheduled`, payload, key)).data;
  });
  return (
    <Modal open={open} onClose={onClose} title={editing ? "Sửa tin hẹn giờ" : "Hẹn giờ gửi tin"} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<Clock className="h-4 w-4" />} loading={act.pending} disabledReason={reason} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: editing ? "Đã cập nhật tin hẹn giờ" : `Đã hẹn gửi lúc ${time} ngày ${date.split("-").reverse().join("/")}` }); onScheduled?.(); onClose(); } }}>{editing ? "Lưu" : "Hẹn giờ"}</Button></>}>
      <div className="space-y-3">
        <Field label="Nội dung" htmlFor="sched-body" required><Textarea id="sched-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} maxLength={8000} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Ngày gửi" htmlFor="sched-date" required><Input id="sched-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Giờ gửi" htmlFor="sched-time" required><Input id="sched-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
        </div>
        <Field label="Lặp lại" htmlFor="sched-repeat">
          <Select id="sched-repeat" value={repeat} onChange={(e) => setRepeat(e.target.value)}>
            <option value="none">Không lặp</option>
            <option value="daily">Hằng ngày</option>
            <option value="weekly">Hằng tuần</option>
          </Select>
        </Field>
        <p className="text-xs text-muted">Múi giờ: {tz}. Đến giờ, hệ thống kiểm tra lại bạn còn là thành viên và tài khoản còn hoạt động; nếu không, tin dừng và không được gửi. Bạn sửa hoặc huỷ được trước giờ gửi.</p>
      </div>
    </Modal>
  );
}

export { ApiError };
