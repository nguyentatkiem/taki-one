"use client";
/**
 * G1 Chat: kiểu dữ liệu, tiện ích dùng chung của các màn chat (M02-M07, M20, M33, M34).
 * - Hàng đợi gửi ngoại tuyến (localStorage): tin chờ gửi giữ lại khi mất mạng, gửi lại MỘT lần cùng client_msg_id khi có mạng (AC02).
 * - Văn bản tin nhắn render như văn bản thuần (không HTML): nhắc tên @[Tên](mem_id), liên kết http(s) mở tab mới.
 */
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BookOpen, Building2, FileText, Hash, Lock, MessageSquare, Rocket, User, Users, Video } from "lucide-react";
import { cn } from "@taki/design-system";
import { api, ApiError, newIdempotencyKey } from "@/lib/api";
import { useSession } from "@/lib/session";
import type { CardDto, FileViewDto, MemberLite } from "./common";

// ---------------------------------------------------------------- Kiểu dữ liệu

export interface ConvListItem {
  id: string;
  kind: string;
  kind_label: string;
  name: string;
  icon: string;
  peer: MemberLite | null;
  status: string;
  member_count: number;
  has_guests: boolean;
  last_message_at: string | null;
  last_message_preview: string | null;
  last_sender: MemberLite | null;
  last_sender_is_me: boolean;
  unread_count: number;
  last_seq: number;
  last_delivered_seq: number;
  marked_unread: boolean;
  mentioned: boolean;
  draft: string | null;
  pinned: boolean;
  notify_level: string;
  muted: boolean;
  role: string;
}

export interface PinItem { id: string; kind: string; message_id: string | null; seq: number | null; object_type: string | null; object_id: string | null; title: string; detail: string | null; pinned_by: MemberLite | null; pinned_at: string }
export interface ConvTab { id: string; kind: string; title: string; url: string; created_by: string; created_at: string }
export interface ConvCaps { read: boolean; post: boolean; join: boolean; leave: boolean; edit_info: boolean; add_member: boolean; remove_member: boolean; pin: boolean; create_card: boolean; announce_all: boolean; archive: boolean; manage_policy: boolean; transfer_owner: boolean }

export interface ConvDetail {
  id: string;
  kind: string;
  kind_label: string;
  name: string;
  raw_name: string | null;
  description: string | null;
  purpose: string | null;
  conventions: string | null;
  icon: string;
  status: string;
  archived_at: string | null;
  history_policy: "since_join" | "full";
  allow_guests: boolean;
  policy: Record<string, string[]>;
  owner: MemberLite | null;
  version: number;
  last_seq: number;
  member_count: number;
  guest_count: number;
  peer: MemberLite | null;
  project: { id: string; code: string; name: string; color: string | null } | null;
  created_at: string;
  my: { role: string | null; notify_level: string | null; muted_until: string | null; pinned: boolean; last_read_seq: number; last_delivered_seq: number; history_from_seq: number; marked_unread: boolean; draft: string | null; joined_at: string | null; via: string | null };
  can: ConvCaps;
  pinned_items: PinItem[];
  tabs: ConvTab[];
  settings: { edit_window_minutes: number; mention_all_limit_per_hour: number; max_file_mb: number };
}

export interface MessageStatusDto { status: "sent" | "delivered" | "read"; read_count: number; delivered_count: number; recipients: number }

export interface MessageDto {
  id: string;
  conversation_id: string;
  seq: number;
  kind: string;
  sender: MemberLite | null;
  mine: boolean;
  body: string | null;
  mentions: string[];
  mention_all: boolean;
  reply_to: { id: string; seq: number | null; sender_name: string | null; excerpt: string; unavailable: boolean } | null;
  thread_root_id: string | null;
  thread: { title: string; reply_count: number; last_reply_at: string | null; resolved_at: string | null; resolved_by: MemberLite | null; following: boolean } | null;
  files: (FileViewDto & { readable?: boolean })[];
  card: (CardDto & { denied?: boolean }) | null;
  reactions: { emoji: string; count: number; mine: boolean; names: string[] }[];
  edited_at: string | null;
  recalled: boolean;
  recalled_at: string | null;
  forwarded_from: { message_id: string | null; conversation_id: string; conversation_name: string; sender_name: string; created_at: string | null; files_omitted?: string[] } | null;
  created_at: string;
  client_msg_id: string | null;
  status: MessageStatusDto | null;
  pinned: boolean;
  saved: boolean;
  scheduled: boolean;
  can_edit: boolean;
  can_recall: boolean;
  edit_deadline: string | null;
}

export interface MessagesPage { items: MessageDto[]; has_more: boolean; last_seq: number; min_seq: number; read_only: boolean }

export interface ReceiptCursor { member_id: string; last_read_seq: number; last_delivered_seq: number }

export interface RelatedDto {
  tasks: { id: string; code: string; title: string; status: string; status_label: string; priority: string; priority_label: string; due_at: string | null; progress: number; assignee: MemberLite | null; project_name: string | null; version: number; card: CardDto | null }[];
  open_task_count: number;
  meetings: { id: string; title: string; start_at: string; end_at: string; status: string; status_label: string }[];
  file_count: number;
  member_count: number;
}

export interface ConvMember { member: MemberLite; member_id: string; role: string; joined_at: string; left_at: string | null; removed_by: MemberLite | null; is_me: boolean }

export const ROLE_LABEL: Record<string, string> = { owner: "Chủ sở hữu", admin: "Quản trị viên", member: "Thành viên", guest: "Khách" };

// ---------------------------------------------------------------- Đồng hồ máy chủ (demo neo 24/11/2026)

/** Thời điểm hiện tại theo máy chủ (đồng hồ demo), không dùng đồng hồ trình duyệt cho nhãn "Hôm nay". */
export function useServerNow(tickMs = 30_000): string {
  const { session } = useSession();
  const base = React.useRef<{ server: number; local: number } | null>(null);
  if (session?.now && !base.current) base.current = { server: Date.parse(session.now), local: Date.now() };
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), tickMs);
    return () => clearInterval(t);
  }, [tickMs]);
  const b = base.current;
  return new Date(b ? b.server + (Date.now() - b.local) : Date.now()).toISOString();
}

// ---------------------------------------------------------------- Bố cục

/** Điện thoại (<768px): danh sách và hội thoại là hai trang riêng, ngăn phải thành trang chi tiết. */
export function useIsMobile(): boolean {
  const [m, setM] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}

export function useMinWidth(px: number): boolean {
  const [m, setM] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${px}px)`);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [px]);
  return m;
}

/** Chiều cao vùng chat tràn viền: trừ thanh trên (máy tính) hoặc thanh 5 mục dưới đáy (điện thoại). */
export const CHAT_HEIGHT = "taki-fill h-[calc(100dvh-5rem)] md:h-[calc(100dvh-3.5rem)]";

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = { users: Users, rocket: Rocket, building: Building2, lock: Lock, hash: Hash, file: FileText, video: Video, book: BookOpen, user: User };

/** Ảnh đại diện hội thoại: DM dùng avatar người kia; nhóm/kênh dùng biểu tượng. */
export function ConvIcon({ icon, kind, size = 40, className }: { icon: string; kind: string; size?: number; className?: string }) {
  const Icon = ICONS[icon] ?? (kind === "public_channel" ? Hash : kind === "private_channel" ? Lock : MessageSquare);
  return (
    <span className={cn("grid shrink-0 place-items-center rounded-full bg-primary-soft text-primary", className)} style={{ width: size, height: size }} aria-hidden>
      <Icon className={size >= 40 ? "h-5 w-5" : "h-4 w-4"} />
    </span>
  );
}

// ---------------------------------------------------------------- Văn bản tin nhắn

const TOKEN_RE = /@\[([^\]]{1,80})\]\((mem_[\w-]{1,60})\)|(^|\s)(@all|@tất cả|@tatca)(?=\s|$|[.,!?])|(https?:\/\/[^\s<>"']{3,500})/gi;

/** Văn bản thuần + nhắc tên + liên kết (không chạy HTML do người gửi tạo). */
export function RichText({ text, className }: { text: string; className?: string }) {
  const { me } = useSession();
  const parts: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const re = new RegExp(TOKEN_RE.source, "gi");
  let k = 0;
  while ((m = re.exec(text))) {
    const start = m.index + (m[3] ? m[3].length : 0);
    if (start > last) parts.push(text.slice(last, start));
    if (m[1]) {
      const self = m[2] === me?.id;
      parts.push(<span key={k++} className={cn("rounded px-0.5 font-semibold", self ? "bg-warning-soft text-warning" : "text-primary")}>@{m[1]}</span>);
    } else if (m[4]) {
      parts.push(<span key={k++} className="rounded bg-primary-soft px-0.5 font-semibold text-primary">{m[4]}</span>);
    } else if (m[5]) {
      const url = m[5].replace(/[.,!?)]+$/, "");
      parts.push(<a key={k++} href={url} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-primary underline">{url}</a>);
      if (url.length < m[5].length) parts.push(m[5].slice(url.length));
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <span className={cn("whitespace-pre-wrap break-words", className)}>{parts}</span>;
}

/** Chuyển "@Tên" đã chọn từ gợi ý thành token @[Tên](mem_id) trước khi gửi. */
export function encodeMentions(text: string, picked: Map<string, string>): string {
  let out = text;
  for (const [name, id] of [...picked.entries()].sort((a, b) => b[0].length - a[0].length)) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|\\s)@${esc}(?=$|[\\s.,!?])`, "g"), (_x, pre) => `${pre}@[${name}](${id})`);
  }
  return out;
}

/** Ngược lại: token → "@Tên" để sửa trong ô soạn. */
export function decodeMentions(text: string): { text: string; picked: Map<string, string> } {
  const picked = new Map<string, string>();
  const out = text.replace(/@\[([^\]]{1,80})\]\((mem_[\w-]{1,60})\)/g, (_x, name, id) => {
    picked.set(name, id);
    return `@${name}`;
  });
  return { text: out, picked };
}

export function plain(text: string | null | undefined, max = 120): string {
  const s = (text ?? "").replace(/@\[([^\]]+)\]\((mem_[\w-]+)\)/g, "@$1").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// ---------------------------------------------------------------- Xác nhận đã nhận (thiết bị người nhận)

const acked = new Map<string, number>();
const ackTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Báo máy chủ thiết bị này đã nhận tới seq (gộp trong 600ms). "Đã nhận" chỉ xuất hiện khi có xác nhận này. */
export function ackDelivered(conversationId: string, seq: number) {
  if (!seq || (acked.get(conversationId) ?? 0) >= seq) return;
  acked.set(conversationId, seq);
  const t = ackTimers.get(conversationId);
  if (t) clearTimeout(t);
  ackTimers.set(
    conversationId,
    setTimeout(() => {
      ackTimers.delete(conversationId);
      void api.post(`/conversations/${conversationId}/receipts`, { delivered_seq: acked.get(conversationId) }, newIdempotencyKey("dlv")).catch(() => acked.delete(conversationId));
    }, 600)
  );
}

const readSent = new Map<string, number>();
export function ackRead(conversationId: string, seq: number): Promise<unknown> | null {
  if (!seq || (readSent.get(conversationId) ?? 0) >= seq) return null;
  readSent.set(conversationId, seq);
  acked.set(conversationId, Math.max(acked.get(conversationId) ?? 0, seq));
  return api.post(`/conversations/${conversationId}/receipts`, { read_seq: seq, delivered_seq: seq }, newIdempotencyKey("rd")).catch(() => readSent.delete(conversationId));
}
export function resetReadAck(conversationId: string) {
  readSent.delete(conversationId);
}

// ---------------------------------------------------------------- Hàng đợi gửi ngoại tuyến

export interface PendingMsg {
  client_msg_id: string;
  conversation_id: string;
  body: string;
  reply_to_id: string | null;
  reply_preview: { sender_name: string | null; excerpt: string } | null;
  thread_root_id: string | null;
  file_ids: string[];
  file_names: string[];
  kind: "text" | "voice";
  created_at: string;
  state: "sending" | "waiting" | "failed";
  error: string | null;
  code: string | null;
  attempts: number;
}

type OutboxListener = (e: { type: "changed" } | { type: "sent"; pending: PendingMsg; message: MessageDto }) => void;

const OUTBOX_KEY = "taki.g1.outbox.v1";

class Outbox {
  items: PendingMsg[] = [];
  listeners = new Set<OutboxListener>();
  loaded = false;
  inflight = new Set<string>();

  load() {
    if (this.loaded || typeof window === "undefined") return;
    this.loaded = true;
    try {
      const raw = window.localStorage.getItem(OUTBOX_KEY);
      const list = raw ? (JSON.parse(raw) as PendingMsg[]) : [];
      // Tab đóng khi đang gửi: chuyển sang chờ, gửi lại một lần cùng client_msg_id
      this.items = list.filter((x) => x && x.client_msg_id).map((x) => (x.state === "sending" ? { ...x, state: "waiting" as const } : x));
    } catch {
      this.items = [];
    }
    window.addEventListener("online", () => this.flushWaiting());
    if (navigator.onLine) setTimeout(() => this.flushWaiting(), 500);
  }
  save() {
    try {
      window.localStorage.setItem(OUTBOX_KEY, JSON.stringify(this.items));
    } catch {
      // Bộ nhớ trình duyệt đầy: vẫn giữ trong bộ nhớ phiên
    }
    for (const l of this.listeners) l({ type: "changed" });
  }
  list(conversationId: string, threadRootId: string | null = null) {
    return this.items.filter((x) => x.conversation_id === conversationId && (x.thread_root_id ?? null) === threadRootId);
  }
  add(p: PendingMsg) {
    this.items = [...this.items, p];
    this.save();
    void this.dispatch(p.client_msg_id);
  }
  patch(id: string, patch: Partial<PendingMsg>) {
    this.items = this.items.map((x) => (x.client_msg_id === id ? { ...x, ...patch } : x));
    this.save();
  }
  remove(id: string) {
    this.items = this.items.filter((x) => x.client_msg_id !== id);
    this.save();
  }
  retry(id: string) {
    this.patch(id, { state: "sending", error: null, code: null });
    void this.dispatch(id);
  }
  flushWaiting() {
    for (const p of this.items.filter((x) => x.state === "waiting")) {
      this.patch(p.client_msg_id, { state: "sending" });
      void this.dispatch(p.client_msg_id);
    }
  }
  async dispatch(id: string) {
    const p = this.items.find((x) => x.client_msg_id === id);
    if (!p || this.inflight.has(id)) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      this.patch(id, { state: "waiting", error: "Mất mạng: tin được giữ lại và tự gửi khi có kết nối" });
      return;
    }
    this.inflight.add(id);
    try {
      const r = await api.post<MessageDto>(`/conversations/${p.conversation_id}/messages`, { client_msg_id: p.client_msg_id, body: p.body, reply_to_id: p.reply_to_id, thread_root_id: p.thread_root_id, file_ids: p.file_ids, kind: p.kind }, newIdempotencyKey("msg"));
      this.items = this.items.filter((x) => x.client_msg_id !== id);
      this.save();
      for (const l of this.listeners) l({ type: "sent", pending: p, message: r.data });
    } catch (e) {
      const err = e as ApiError;
      const network = !(e instanceof ApiError) || err.status === 0;
      if (network) this.patch(id, { state: navigator.onLine ? "failed" : "waiting", attempts: p.attempts + 1, error: navigator.onLine ? "Không kết nối được máy chủ. Bấm Thử lại." : "Mất mạng: tin được giữ lại và tự gửi khi có kết nối", code: null });
      else this.patch(id, { state: "failed", attempts: p.attempts + 1, error: err.message, code: err.code });
    } finally {
      this.inflight.delete(id);
    }
  }
  subscribe(l: OutboxListener) {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  }
}

export const outbox = new Outbox();

export function newClientMsgId(): string {
  const r = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `c-${r}`;
}

/** Tin chờ gửi của một hội thoại (hoặc một luồng) + nhận tin đã gửi thành công. */
export function useOutbox(conversationId: string, threadRootId: string | null, onSent?: (m: MessageDto, p: PendingMsg) => void) {
  const [, setTick] = React.useState(0);
  const ref = React.useRef(onSent);
  ref.current = onSent;
  React.useEffect(() => {
    outbox.load();
    setTick((x) => x + 1);
    return outbox.subscribe((e) => {
      if (e.type === "sent" && e.pending.conversation_id === conversationId) ref.current?.(e.message, e.pending);
      setTick((x) => x + 1);
    });
  }, [conversationId]);
  return outbox.loaded ? outbox.list(conversationId, threadRootId) : [];
}

export function queueMessage(p: Omit<PendingMsg, "client_msg_id" | "created_at" | "state" | "error" | "code" | "attempts"> & { client_msg_id?: string }) {
  outbox.load();
  outbox.add({ ...p, client_msg_id: p.client_msg_id ?? newClientMsgId(), created_at: new Date().toISOString(), state: "sending", error: null, code: null, attempts: 0 });
}

// ---------------------------------------------------------------- Xem trước ảnh (URL ngắn hạn, quyền kiểm tra lại ở máy chủ)

const previewCache = new Map<string, { url: string; exp: number }>();

/** Lấy URL xem trước ngắn hạn khi phần tử hiển thị trong khung nhìn. */
export function useSignedPreview(fileId: string | null, enabled: boolean) {
  const [url, setUrl] = React.useState<string | null>(null);
  const ref = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    if (!fileId || !enabled) return;
    const cached = previewCache.get(fileId);
    if (cached && cached.exp > Date.now()) {
      setUrl(cached.url);
      return;
    }
    const el = ref.current;
    let alive = true;
    const load = () => {
      api
        .post<{ url: string; expires_at: string }>(`/files/${fileId}/link`, { purpose: "preview" }, newIdempotencyKey("pv"))
        .then((r) => {
          previewCache.set(fileId, { url: r.data.url, exp: Date.parse(r.data.expires_at) - 30_000 });
          if (alive) setUrl(r.data.url);
        })
        .catch(() => undefined);
    };
    if (!el || typeof IntersectionObserver === "undefined") {
      load();
      return () => { alive = false; };
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        load();
      }
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [fileId, enabled]);
  return { url, ref };
}

/** Tải URL ngắn hạn (âm thanh/video) khi người dùng bấm phát. */
export async function signedUrl(fileId: string): Promise<string> {
  const cached = previewCache.get(fileId);
  if (cached && cached.exp > Date.now()) return cached.url;
  const r = await api.post<{ url: string; expires_at: string }>(`/files/${fileId}/link`, { purpose: "preview" }, newIdempotencyKey("pv"));
  previewCache.set(fileId, { url: r.data.url, exp: Date.parse(r.data.expires_at) - 30_000 });
  return r.data.url;
}

// ---------------------------------------------------------------- Khác

export function lastConversationKey(memberId: string | undefined) {
  return `taki.g1.last.${memberId ?? "anon"}`;
}

export function safeLocal<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** Link quay lại hộp thư (giữ bộ lọc). */
export function BackToInbox({ className, label = "Quay lại hộp thư", children }: { className?: string; label?: string; children: React.ReactNode }) {
  return (
    <Link href="/chat" aria-label={label} className={className}>
      {children}
    </Link>
  );
}

/** Query string hiện tại (cập nhật cả khi điều hướng trong app). Trang dùng hook này bọc trong <Suspense>. */
export function useQueryParams(): URLSearchParams {
  const sp = useSearchParams();
  return React.useMemo(() => new URLSearchParams(sp?.toString() ?? ""), [sp]);
}

export const EMOJI_BASIC = ["😀", "😂", "😊", "😍", "🤔", "😮", "😢", "🙏", "👍", "👏", "🎉", "🔥", "❤️", "✅", "💯", "👀", "🚀", "📌", "📎", "⏰", "☕", "🌸", "🧧", "🎯"];
export const REACTION_EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🎉", "✅", "🙏", "👏", "🔥", "👀", "💯"];
