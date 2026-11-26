"use client";
/**
 * G5 dùng chung: kiểu dữ liệu bảng tin, hiển thị văn bản ký hiệu nhẹ an toàn (không HTML), phản ứng, sự kiện, ảnh banner,
 * thẻ bài viết, khảo sát trong bài, vùng thông báo bắt buộc cần xác nhận.
 */
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Award, Bookmark, BookmarkCheck, Bot, Building2, Calendar, CheckCircle2, ChevronDown, Clock, Cpu, Ellipsis, Flag, GraduationCap, Heart, Lightbulb, Lock, MapPin, Megaphone, MessageCircle, Monitor,
  PartyPopper, Pin, Share2, ShieldAlert, ThumbsUp, Users
} from "lucide-react";
import { Button, StatusBadge, cn, useToast } from "@taki/design-system";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Avatar, AvatarStack, FileChip, openFile, useFiles, type MemberLite } from "./common";

// ---------------------------------------------------------------- Kiểu dữ liệu

export type ReactionKey = "like" | "love" | "celebrate" | "insightful";

export interface PostEvent {
  start_at: string;
  end_at: string;
  location?: string | null;
  mode?: "online" | "offline" | "hybrid";
  registration_open?: boolean;
  audience_note?: string | null;
  agenda_note?: string | null;
  registered: boolean;
  registrations: number;
  can_register: boolean;
  register_disabled_reason: string | null;
  ended: boolean;
}

export interface PostView {
  id: string;
  kind: string;
  title: string | null;
  body: string;
  status: string;
  version: number;
  author: MemberLite | null;
  author_department: string | null;
  author_community_role: string | null;
  community: { id: string; name: string; color: string | null; icon: string | null } | null;
  audience: { type: string; ids: string[]; label: string; count: number };
  file_ids: string[];
  image_file_ids: string[];
  event: PostEvent | null;
  poll_id: string | null;
  recognition: { id: string; to: MemberLite | null; from: MemberLite | null; contribution: string; culture_value: string; cheers: number; cheered_by_me: boolean; cheerers: MemberLite[] } | null;
  allow_comments: boolean;
  comments_closed: boolean;
  pinned: boolean;
  pinned_at: string | null;
  important: boolean;
  published_at: string | null;
  scheduled_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  hidden_reason: string | null;
  reactions: Record<ReactionKey, number>;
  reactions_total: number;
  my_reaction: ReactionKey | null;
  comments_count: number;
  saved: boolean;
  latest_comment: { id: string; member: MemberLite | null; body: string; created_at: string | null; likes: number; liked_by_me: boolean } | null;
  source_conversation_id: string | null;
  can: { edit: boolean; moderate: boolean; comment: boolean; comment_disabled_reason: string | null; report: boolean; appeal: boolean };
}

export interface FeedData { pinned: PostView[]; items: PostView[] }

export interface PendingAnnouncement { id: string; title: string; display_title: string; version_no: number; issuer_department: string | null; published_at: string | null; ack_deadline: string | null; overdue: boolean; viewed: boolean }

export interface CommunityView {
  id: string;
  name: string;
  description: string | null;
  topics: string[];
  icon: string | null;
  color: string | null;
  join_policy: "open" | "request" | "invite";
  member_count: number;
  post_count: number;
  my_status: "active" | "pending" | null;
  my_role: string | null;
  managers: MemberLite[];
  pending_count: number | null;
  can_manage: boolean;
  join_disabled_reason: string | null;
  version: number;
}

export interface PollView {
  id: string;
  question: string;
  anonymous: boolean;
  multiple: boolean;
  results_visibility: string;
  closes_at: string | null;
  closed: boolean;
  version: number;
  voted: boolean;
  my_option_ids: string[];
  total_voters: number | null;
  results_visible: boolean;
  results_hidden_reason: string | null;
  identity_note: string;
  can_vote: boolean;
  vote_disabled_reason: string | null;
  created_by: MemberLite | null;
  options: { id: string; label: string; votes: number | null; percent: number | null; mine: boolean; voters: MemberLite[] | null }[];
}

// ---------------------------------------------------------------- Bộ lọc trên URL

/**
 * Trạng thái trên URL dựa trên useSearchParams (đúng cả khi điều hướng phía client bằng Link, giữ khi quay lại).
 * Trang dùng hook này bọc trong <Suspense> ở page.tsx.
 */
export function useQueryState<T extends Record<string, string>>(defaults: T): [T, (patch: Partial<Record<keyof T, string | null>>) => void] {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const key = sp.toString();
  const values = React.useMemo(() => {
    const out: Record<string, string> = { ...defaults };
    const cur = new URLSearchParams(key);
    for (const k of Object.keys(defaults)) {
      const v = cur.get(k);
      if (v !== null) out[k] = v;
    }
    return out as T;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = React.useCallback((patch: Partial<Record<keyof T, string | null>>) => {
    const next = new URLSearchParams(typeof window !== "undefined" ? window.location.search : key);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || v === "") next.delete(k);
      else next.set(k, String(v));
    }
    const q = next.toString();
    router.replace(`${pathname}${q ? `?${q}` : ""}`, { scroll: false });
  }, [router, pathname, key]);
  return [values, set];
}

// ---------------------------------------------------------------- Thời gian

const TZ = "Asia/Ho_Chi_Minh";
function partsOf(iso: string) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { y: g("year"), m: g("month"), d: g("day"), hh: g("hour") === "24" ? "00" : g("hour"), mm: g("minute"), date: `${g("year")}-${g("month")}-${g("day")}` };
}

/** "09:30, 12 tháng 11 năm 2026" */
export function longTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = partsOf(iso);
  return `${p.hh}:${p.mm}, ${Number(p.d)} tháng ${Number(p.m)} năm ${p.y}`;
}

/** "Hôm nay lúc 09:20", "Hôm qua lúc 16:40" hoặc thời điểm đầy đủ. Mốc "hôm nay" theo đồng hồ máy chủ (bản demo neo giờ). */
export function smartTime(iso: string | null | undefined, nowIso: string | null | undefined): string {
  if (!iso) return "";
  const a = partsOf(iso);
  const n = partsOf(nowIso ?? new Date().toISOString());
  if (a.date === n.date) return `Hôm nay lúc ${a.hh}:${a.mm}`;
  const y = new Date(Date.parse(`${n.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (a.date === y) return `Hôm qua lúc ${a.hh}:${a.mm}`;
  return longTime(iso);
}

/** "20 tháng 11 năm 2026" */
export function longDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = partsOf(iso);
  return `${Number(p.d)} tháng ${Number(p.m)} năm ${p.y}`;
}

export function hm(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = partsOf(iso);
  return `${p.hh}:${p.mm}`;
}

export function dmyOf(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = partsOf(iso);
  return `${p.d}/${p.m}/${p.y}`;
}

export function useServerNow(): string | null {
  const { session } = useSession();
  return session?.now ?? null;
}

// ---------------------------------------------------------------- Văn bản ký hiệu nhẹ (render an toàn, không HTML)

const SAFE_URL = /^(https?:\/\/|mailto:|\/(?!\/))/i;

function inline(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\s]+\)|@\[[^\]\n]+\]\(mem_[\w-]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${keyBase}-${i++}`;
    if (tok.startsWith("**")) out.push(<strong key={k} className="font-semibold text-navy">{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("__")) out.push(<span key={k} className="underline">{tok.slice(2, -2)}</span>);
    else if (tok.startsWith("~~")) out.push(<s key={k}>{tok.slice(2, -2)}</s>);
    else if (tok.startsWith("@[")) {
      const name = tok.slice(2, tok.indexOf("]"));
      out.push(<span key={k} className="font-semibold text-primary">@{name}</span>);
    } else if (tok.startsWith("[")) {
      const label = tok.slice(1, tok.indexOf("]"));
      const href = tok.slice(tok.indexOf("(") + 1, -1);
      if (SAFE_URL.test(href)) {
        const external = /^https?:/i.test(href);
        out.push(<a key={k} href={href} className="text-primary underline" {...(external ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})}>{label}</a>);
      } else out.push(label);
    } else if (tok.startsWith("*")) out.push(<em key={k}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Hiển thị văn bản có ký hiệu nhẹ: **đậm**, *nghiêng*, __gạch chân__, ~~gạch ngang~~, "- " danh sách, "1. " danh sách số, "> " trích dẫn, [liên kết](https://…). */
export function RichText({ text, className, clamp }: { text: string; className?: string; clamp?: number }) {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let n = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const key = `b${n++}`;
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*•]\s+/, ""));
      blocks.push(<ul key={key} className="list-disc space-y-0.5 pl-5">{items.map((t, j) => <li key={j}>{inline(t, `${key}-${j}`)}</li>)}</ul>);
    } else if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ""));
      blocks.push(<ol key={key} className="list-decimal space-y-0.5 pl-5">{items.map((t, j) => <li key={j}>{inline(t, `${key}-${j}`)}</li>)}</ol>);
    } else if (/^\s*>\s?/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) items.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push(<blockquote key={key} className="border-l-4 border-primary/40 bg-primary-soft/50 py-1.5 pl-3 pr-2 text-navy">{items.map((t, j) => <p key={j}>{inline(t, `${key}-${j}`)}</p>)}</blockquote>);
    } else {
      // Điều kiện dừng phải trùng điều kiện nhận diện khối ở trên ("**đậm**" đầu dòng không phải danh sách),
      // và luôn tiến ít nhất một dòng để không lặp vô hạn
      const para: string[] = [lines[i++]];
      while (i < lines.length && lines[i].trim() && !/^\s*[-*•]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i]) && !/^\s*>\s?/.test(lines[i])) para.push(lines[i++]);
      blocks.push(<p key={key}>{para.map((t, j) => <React.Fragment key={j}>{j ? <br /> : null}{inline(t, `${key}-${j}`)}</React.Fragment>)}</p>);
    }
  }
  return <div className={cn("space-y-2 break-words text-[15px] leading-relaxed text-text", className)} style={clamp ? { display: "-webkit-box", WebkitLineClamp: clamp, WebkitBoxOrient: "vertical", overflow: "hidden" } : undefined}>{blocks}</div>;
}

// ---------------------------------------------------------------- Phản ứng

export const REACTIONS: { key: ReactionKey; emoji: string; label: string; icon: React.ComponentType<{ className?: string }>; cls: string }[] = [
  { key: "like", emoji: "👍", label: "Thích", icon: ThumbsUp, cls: "bg-primary text-white" },
  { key: "love", emoji: "❤️", label: "Yêu thích", icon: Heart, cls: "bg-danger text-white" },
  { key: "celebrate", emoji: "🎉", label: "Chúc mừng", icon: PartyPopper, cls: "bg-warning text-white" },
  { key: "insightful", emoji: "💡", label: "Hữu ích", icon: Lightbulb, cls: "bg-success text-white" }
];

export function ReactionSummary({ post }: { post: Pick<PostView, "reactions" | "reactions_total"> }) {
  const used = REACTIONS.filter((r) => post.reactions[r.key] > 0);
  if (!used.length) return <span className="text-sm text-muted">Chưa có phản ứng</span>;
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm text-muted" aria-label={`Tổng ${post.reactions_total} phản ứng`}>
      {used.map((r) => (
        <span key={r.key} className="inline-flex items-center gap-1" title={r.label}>
          <span className={cn("grid h-5 w-5 place-items-center rounded-full", r.cls)} aria-hidden><r.icon className="h-3 w-3" /></span>
          <span className="tabular-nums text-text">{post.reactions[r.key]}</span>
          <span className="sr-only">{r.label}</span>
        </span>
      ))}
    </span>
  );
}

/** Nút Thích có bảng chọn 4 phản ứng; bấm lại phản ứng đang chọn để bỏ. */
export function ReactionButton({ post, onChange, size = "md" }: { post: Pick<PostView, "id" | "my_reaction" | "status">; onChange: (r: { reactions: Record<ReactionKey, number>; reactions_total: number; my_reaction: ReactionKey | null }) => void; size?: "sm" | "md" }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const act = useAction(async (key: string, emoji: ReactionKey | null) => (emoji ? api.put<any>(`/posts/${post.id}/reaction`, { emoji }, key) : api.del<any>(`/posts/${post.id}/reaction`, key)));
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const pick = async (k: ReactionKey | null) => {
    setOpen(false);
    const r = await act.run(k);
    if (r) onChange(r.data);
  };
  const mine = REACTIONS.find((r) => r.key === post.my_reaction);
  const Icon = mine?.icon ?? ThumbsUp;
  const disabled = post.status !== "published";
  return (
    <div ref={ref} className="relative flex items-center">
      <button
        type="button"
        disabled={disabled || act.pending}
        title={disabled ? "Bài chưa đăng hoặc đã bị ẩn" : undefined}
        onClick={() => (post.my_reaction ? pick(null) : pick("like"))}
        onContextMenu={(e) => { e.preventDefault(); setOpen(true); }}
        aria-pressed={Boolean(post.my_reaction)}
        className={cn("inline-flex min-h-[40px] items-center gap-1.5 rounded-l-md pl-2.5 pr-1.5 font-semibold transition-colors hover:bg-subtle disabled:opacity-50", size === "sm" ? "text-[13px]" : "text-sm", mine ? "text-primary" : "text-muted")}
      >
        <Icon className="h-4 w-4" aria-hidden />
        {mine ? mine.label : "Thích"}
      </button>
      <button type="button" onClick={() => setOpen((v) => !v)} disabled={disabled} aria-label="Chọn loại phản ứng" aria-expanded={open} className="grid min-h-[40px] w-7 place-items-center rounded-r-md text-muted hover:bg-subtle disabled:opacity-50">
        <ChevronDown className="h-3.5 w-3.5" aria-hidden />
      </button>
      {open ? (
        <div role="menu" aria-label="Chọn phản ứng" className="absolute bottom-full left-0 z-30 mb-1 flex gap-1 rounded-full border border-border bg-surface p-1 shadow-lg">
          {REACTIONS.map((r) => (
            <button key={r.key} type="button" role="menuitemradio" aria-checked={post.my_reaction === r.key} onClick={() => pick(post.my_reaction === r.key ? null : r.key)} className={cn("grid h-10 w-10 place-items-center rounded-full text-xl hover:bg-subtle", post.my_reaction === r.key && "bg-primary-soft")} title={r.label}>
              <span aria-hidden>{r.emoji}</span>
              <span className="sr-only">{r.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Lưu, chia sẻ

export function SaveButton({ post, onChange, withLabel = true }: { post: Pick<PostView, "id" | "saved">; onChange: (saved: boolean) => void; withLabel?: boolean }) {
  const act = useAction(async (key: string, save: boolean) => api.post<{ saved: boolean }>(`/posts/${post.id}/${save ? "save" : "unsave"}`, {}, key));
  const toast = useToast();
  const Icon = post.saved ? BookmarkCheck : Bookmark;
  return (
    <button
      type="button"
      disabled={act.pending}
      aria-pressed={post.saved}
      onClick={async () => {
        const r = await act.run(!post.saved);
        if (r) { onChange(r.data.saved); toast.push({ tone: "success", title: r.data.saved ? "Đã lưu bài viết" : "Đã bỏ lưu" }); }
      }}
      className={cn("inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold hover:bg-subtle", post.saved ? "text-primary" : "text-muted")}
      aria-label={withLabel ? undefined : post.saved ? "Bỏ lưu bài viết" : "Lưu bài viết"}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {withLabel ? (post.saved ? "Đã lưu" : "Lưu") : null}
    </button>
  );
}

/** Chia sẻ trong phạm vi: sao chép liên kết; người nhận chỉ mở được nếu thuộc đối tượng xem. */
export function ShareButton({ post }: { post: Pick<PostView, "id" | "audience" | "status"> }) {
  const toast = useToast();
  return (
    <button
      type="button"
      disabled={post.status !== "published"}
      onClick={async () => {
        const url = `${window.location.origin}/feed/${post.id}`;
        try {
          await navigator.clipboard.writeText(url);
          toast.push({ tone: "success", title: "Đã sao chép liên kết bài viết", detail: `Chỉ người thuộc "${post.audience.label}" mở được bài này.` });
        } catch {
          toast.push({ tone: "warning", title: "Không sao chép được tự động", detail: url });
        }
      }}
      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold text-muted hover:bg-subtle disabled:opacity-50"
    >
      <Share2 className="h-4 w-4" aria-hidden />
      Chia sẻ
    </button>
  );
}

// ---------------------------------------------------------------- Ảnh banner (URL ngắn hạn do máy chủ cấp)

export function BannerImage({ fileId, alt, className }: { fileId: string; alt: string; className?: string }) {
  const { files } = useFiles([fileId]);
  const f = files[0];
  const [url, setUrl] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (!f || !f.can_preview || f.preview_kind !== "image") return;
    let alive = true;
    api.post<{ url: string }>(`/files/${f.id}/link`, { purpose: "preview" }, `img-${f.id}-${Math.random().toString(36).slice(2)}`).then((r) => { if (alive) setUrl(r.data.url); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [f]);
  if (!f) return null;
  if (url && !failed) {
    return (
      <button type="button" onClick={() => openFile(f.id, "preview").catch(() => undefined)} className={cn("block w-full overflow-hidden rounded-lg border border-border bg-subtle", className)} aria-label={`Xem ảnh ${f.name}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={alt} className="h-auto max-h-[320px] w-full object-cover" onError={() => setFailed(true)} />
      </button>
    );
  }
  return (
    <div className={cn("grid min-h-[140px] place-items-center rounded-lg border border-border px-4 text-center text-sm font-semibold text-white", className)} style={{ background: f.thumbnail_color ?? "#1260E8" }} role="img" aria-label={alt}>
      {f.status !== "ready" ? "Ảnh đang được kiểm tra an toàn" : f.name}
    </div>
  );
}

// ---------------------------------------------------------------- Sự kiện

export function EventBox({ post, onChange, detailed }: { post: Pick<PostView, "id" | "event">; onChange: (ev: PostEvent) => void; detailed?: boolean }) {
  const ev = post.event;
  const act = useAction(async (key: string, reg: boolean) => api.post<PostEvent>(`/posts/${post.id}/${reg ? "register" : "unregister"}`, {}, key));
  const toast = useToast();
  if (!ev) return null;
  const sameDay = dmyOf(ev.start_at) === dmyOf(ev.end_at);
  const when = sameDay ? `${longDate(ev.start_at)}, ${hm(ev.start_at)} - ${hm(ev.end_at)}` : `${dmyOf(ev.start_at).slice(0, 5)} - ${dmyOf(ev.end_at)}`;
  const run = async (reg: boolean) => {
    const r = await act.run(reg);
    if (r) { onChange(r.data); toast.push({ tone: "success", title: reg ? "Đã đăng ký tham gia" : "Đã huỷ đăng ký" }); }
  };
  return (
    <div className="rounded-lg border border-border bg-subtle/60 p-3">
      <dl className={cn("grid gap-1.5 text-sm", detailed ? "" : "sm:grid-cols-2")}>
        <div className="flex items-start gap-2"><Calendar className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden /><dt className="sr-only">Thời gian</dt><dd><span className="font-semibold text-navy">{detailed ? "Thời gian: " : ""}</span>{when}</dd></div>
        {ev.location ? <div className="flex items-start gap-2">{ev.mode === "online" ? <Monitor className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden /> : <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />}<dt className="sr-only">Địa điểm</dt><dd><span className="font-semibold text-navy">{detailed ? "Hình thức: " : ""}</span>{ev.location}</dd></div> : null}
        {detailed && ev.audience_note ? <div className="flex items-start gap-2"><Users className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden /><dt className="sr-only">Đối tượng</dt><dd><span className="font-semibold text-navy">Đối tượng: </span>{ev.audience_note}</dd></div> : null}
        {detailed && ev.agenda_note ? <div className="flex items-start gap-2"><Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden /><dt className="sr-only">Nội dung</dt><dd><span className="font-semibold text-navy">Nội dung: </span>{ev.agenda_note}</dd></div> : null}
      </dl>
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted">{ev.registrations} người đã đăng ký</span>
        {ev.registered ? (
          <span className="flex items-center gap-2">
            <StatusBadge tone="success">Bạn đã đăng ký</StatusBadge>
            {!ev.ended ? <Button size="sm" variant="ghost" loading={act.pending} onClick={() => run(false)}>Huỷ đăng ký</Button> : null}
          </span>
        ) : (
          <Button size="sm" variant="primary" loading={act.pending} disabledReason={ev.can_register ? null : ev.register_disabled_reason} onClick={() => run(true)}>
            {ev.ended ? "Sự kiện đã diễn ra" : "Đăng ký tham gia"}
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Khảo sát trong bài

export function PollBox({ pollId, onVoted }: { pollId: string; onVoted?: () => void }) {
  const st = useApi<PollView>(`/polls/${pollId}`);
  const [picked, setPicked] = React.useState<string[]>([]);
  const toast = useToast();
  const vote = useAction(async (key: string, p: PollView) => api.post<PollView>(`/polls/${p.id}/vote`, { option_ids: picked, expected_version: p.version }, key));
  const p = st.data;
  if (st.error) return <p className="rounded-md bg-subtle px-3 py-2 text-sm text-muted"><Lock className="mr-1 inline h-4 w-4" aria-hidden />Không xem được khảo sát này.</p>;
  if (!p) return <div className="h-24 animate-pulse rounded-lg bg-subtle" aria-label="Đang tải khảo sát" />;
  const submit = async () => {
    const r = await vote.run(p);
    if (r) { st.setData(r.data); setPicked([]); toast.push({ tone: "success", title: "Đã gửi phiếu" }); onVoted?.(); }
    else st.reload();
  };
  return (
    <section id="khao-sat" className="rounded-lg border border-border bg-surface p-3.5" aria-label={`Khảo sát: ${p.question}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="font-semibold text-navy">{p.question}</p>
        <StatusBadge tone={p.anonymous ? "ai" : "info"} icon={<ShieldAlert className="h-3.5 w-3.5" aria-hidden />}>{p.anonymous ? "Ẩn danh" : "Định danh"}</StatusBadge>
      </div>
      <p className="mt-1 text-xs text-muted">{p.identity_note}{p.closes_at ? ` Hạn: ${hm(p.closes_at)} ${dmyOf(p.closes_at)}.` : ""}</p>
      <fieldset className="mt-3 space-y-2" disabled={!p.can_vote}>
        <legend className="sr-only">Chọn phương án</legend>
        {p.options.map((o) => {
          const checked = p.can_vote ? picked.includes(o.id) : o.mine;
          return (
            <label key={o.id} className={cn("relative flex min-h-[44px] cursor-pointer items-center gap-3 overflow-hidden rounded-md border px-3 py-2 text-sm", checked ? "border-primary" : "border-border", !p.can_vote && "cursor-default")}>
              {o.percent !== null ? <span className="absolute inset-y-0 left-0 bg-primary-soft" style={{ width: `${o.percent}%` }} aria-hidden /> : null}
              <input type={p.multiple ? "checkbox" : "radio"} name={`poll-${p.id}`} className="relative h-4 w-4 accent-[var(--color-primary)]" checked={checked} onChange={(e) => setPicked((xs) => (p.multiple ? (e.target.checked ? [...xs, o.id] : xs.filter((x) => x !== o.id)) : [o.id]))} />
              <span className="relative flex-1">{o.label}{o.mine ? <span className="ml-2 text-xs font-semibold text-primary">(lựa chọn của bạn)</span> : null}</span>
              {o.percent !== null ? <span className="relative text-xs font-semibold tabular-nums text-navy">{o.votes} phiếu · {o.percent}%</span> : null}
              {o.voters?.length ? <span className="relative hidden sm:inline"><AvatarStack members={o.voters} max={3} size={22} /></span> : null}
            </label>
          );
        })}
      </fieldset>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted">{p.results_visible ? `${p.total_voters ?? 0} người đã bỏ phiếu` : p.results_hidden_reason}</span>
        {p.can_vote ? (
          <Button size="sm" variant="primary" loading={vote.pending} disabledReason={picked.length ? null : "Chọn phương án trước khi gửi"} onClick={submit}>
            Gửi phiếu {p.anonymous ? "ẩn danh" : "định danh"}
          </Button>
        ) : (
          <span className="text-xs font-semibold text-muted">{p.vote_disabled_reason}</span>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- Cộng đồng

const COMMUNITY_ICON: Record<string, React.ComponentType<{ className?: string }>> = { bot: Bot, megaphone: Megaphone, heart: Heart, cpu: Cpu, lightbulb: Lightbulb, graduation: GraduationCap };

export function CommunityIcon({ icon, color, size = 40 }: { icon: string | null; color: string | null; size?: number }) {
  const Icon = (icon && COMMUNITY_ICON[icon]) || Users;
  return (
    <span className="grid shrink-0 place-items-center rounded-lg" style={{ width: size, height: size, background: `${color ?? "#1260E8"}1A`, color: color ?? "#1260E8" }} aria-hidden>
      <Icon className={size >= 40 ? "h-5 w-5" : "h-4 w-4"} />
    </span>
  );
}

// ---------------------------------------------------------------- Thẻ bài viết

const KIND_LABEL: Record<string, string> = { announcement: "Thông báo công ty", event: "Sự kiện", training: "Đào tạo", question: "Câu hỏi", recognition: "Ghi nhận", poll: "Khảo sát" };
const STATUS_LABEL: Record<string, { label: string; tone: "neutral" | "info" | "warning" | "danger" }> = { draft: { label: "Bản nháp", tone: "neutral" }, scheduled: { label: "Hẹn giờ", tone: "info" }, hidden: { label: "Đã bị ẩn", tone: "danger" } };

export function AudienceTag({ audience }: { audience: PostView["audience"] }) {
  const Icon = audience.type === "company" ? Building2 : Users;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted" title={`Đối tượng xem: ${audience.label} (${audience.count} người)`}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {audience.label}
    </span>
  );
}

export function RecognitionBlock({ rec }: { rec: NonNullable<PostView["recognition"]> }) {
  return (
    <div className="flex gap-3 rounded-lg border border-warning/25 bg-warning-soft/60 p-3">
      <span className="relative shrink-0">
        <Avatar member={rec.to} size={48} />
        <Award className="absolute -bottom-1 -right-1 h-5 w-5 rounded-full bg-surface p-0.5 text-warning" aria-hidden />
      </span>
      <div className="min-w-0">
        <p className="text-sm text-muted">Ghi nhận dành cho</p>
        <p className="font-semibold text-navy">{rec.to?.display_name}{rec.to?.department_name ? ` - ${rec.to.department_name}` : ""}</p>
        <StatusBadge tone="warning" icon={<Award className="h-3.5 w-3.5" aria-hidden />} className="mt-1">{rec.culture_value}</StatusBadge>
      </div>
    </div>
  );
}

/** Thẻ bài trên bảng tin (M11, M35, M14 "Bài viết của tôi"). */
export function PostCard({ post: initial }: { post: PostView }) {
  const [post, setPost] = React.useState(initial);
  React.useEffect(() => setPost(initial), [initial]);
  const now = useServerNow();
  const { files } = useFiles(post.file_ids);
  const update = (p: Partial<PostView>) => setPost((x) => ({ ...x, ...p }));
  const st = STATUS_LABEL[post.status];
  const long = post.body.length > 420;
  const [expanded, setExpanded] = React.useState(false);
  return (
    <article className="border-y border-border bg-surface px-4 py-3 md:rounded-lg md:border md:p-4 md:shadow-card" aria-labelledby={`post-${post.id}-title`}>
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar member={post.author} size={40} />
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold text-navy">
              {post.author?.display_name ?? "Người dùng"}
              {post.community ? <span className="font-normal text-muted"> trong <Link href={`/communities?community=${post.community.id}`} className="font-semibold text-navy hover:underline">{post.community.name}</Link></span> : null}
            </p>
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
              {post.author_department ? <span>Phòng {post.author_department}</span> : null}
              <span aria-hidden>·</span>
              <time dateTime={post.published_at ?? post.updated_at ?? undefined}>{post.status === "scheduled" ? `Hẹn đăng ${longTime(post.scheduled_at)}` : smartTime(post.published_at ?? post.updated_at, now)}</time>
              <span aria-hidden>·</span>
              <AudienceTag audience={post.audience} />
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {post.pinned ? <StatusBadge tone="info" icon={<Pin className="h-3.5 w-3.5" aria-hidden />}>Đã ghim</StatusBadge> : null}
          {st ? <StatusBadge tone={st.tone}>{st.label}</StatusBadge> : null}
          {KIND_LABEL[post.kind] ? <StatusBadge tone="neutral" icon={false} className="hidden sm:inline-flex">{KIND_LABEL[post.kind]}</StatusBadge> : null}
          <Link href={`/feed/${post.id}`} className="grid h-9 w-9 place-items-center rounded-md text-muted hover:bg-subtle" aria-label="Mở chi tiết bài viết"><Ellipsis className="h-5 w-5" aria-hidden /></Link>
        </div>
      </header>
      <div className="mt-3 space-y-3">
        {post.title ? <h2 id={`post-${post.id}-title`} className="text-[17px] font-bold leading-snug text-navy"><Link href={`/feed/${post.id}`} className="hover:underline">{post.title}</Link></h2> : null}
        {post.recognition ? <RecognitionBlock rec={post.recognition} /> : null}
        <RichText text={post.body} clamp={long && !expanded ? 6 : undefined} />
        {long ? <button type="button" onClick={() => setExpanded((v) => !v)} className="text-sm font-semibold text-primary">{expanded ? "Thu gọn" : "Xem thêm"}</button> : null}
        {post.image_file_ids[0] ? <BannerImage fileId={post.image_file_ids[0]} alt={`Ảnh bài viết: ${post.title ?? ""}`} /> : null}
        {post.event ? <EventBox post={post} onChange={(ev) => update({ event: ev })} /> : null}
        {files.length ? <div className="grid gap-2 sm:grid-cols-2">{files.map((f) => <FileChip key={f.id} file={f} compact />)}</div> : null}
        {post.poll_id ? <PollBox pollId={post.poll_id} /> : null}
        {post.status === "hidden" && post.hidden_reason ? <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger"><ShieldAlert className="mr-1 inline h-4 w-4" aria-hidden />Bài đã bị ẩn: {post.hidden_reason}</p> : null}
      </div>
      {post.status === "published" ? (
        <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
            <ReactionSummary post={post} />
            <Link href={`/feed/${post.id}#binh-luan`} className="text-sm text-muted hover:underline">{post.comments_count} bình luận</Link>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 pt-1.5">
            <ReactionButton post={post} onChange={(r) => update(r)} />
            <Link href={`/feed/${post.id}#viet-binh-luan`} className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold text-muted hover:bg-subtle"><MessageCircle className="h-4 w-4" aria-hidden />Bình luận</Link>
            <ShareButton post={post} />
            <SaveButton post={post} onChange={(saved) => update({ saved })} />
          </div>
          {post.latest_comment ? (
            <div className="mt-2 flex gap-2.5 rounded-md bg-subtle/70 p-2.5">
              <Avatar member={post.latest_comment.member} size={30} />
              <div className="min-w-0 text-sm">
                <p className="text-xs"><span className="font-semibold text-navy">{post.latest_comment.member?.display_name}</span> <span className="text-muted">{smartTime(post.latest_comment.created_at, now)}</span></p>
                <p className="line-clamp-2 text-text">{post.latest_comment.body}</p>
                <p className="mt-0.5 text-xs text-muted">{post.latest_comment.likes} lượt thích · <Link href={`/feed/${post.id}#binh-luan`} className="font-semibold text-primary hover:underline">Trả lời</Link></p>
              </div>
            </div>
          ) : null}
        </>
      ) : post.can.edit && (post.status === "draft" || post.status === "scheduled") ? (
        <div className="mt-3 flex justify-end">
          <Link href={`/feed/compose?draft=${post.id}`} className="inline-flex h-9 items-center rounded-md border border-border-strong px-3 text-sm font-semibold text-navy hover:bg-subtle">Tiếp tục soạn</Link>
        </div>
      ) : null}
    </article>
  );
}

/** Thẻ "Thông báo của công ty" (bài ghim loại thông báo). */
export function PinnedNotice({ post }: { post: PostView }) {
  return (
    <section className="rounded-lg border border-primary/25 bg-primary-soft/50 p-4" aria-label="Thông báo của công ty">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold text-navy"><Megaphone className="h-4 w-4 text-primary" aria-hidden />Thông báo của công ty</p>
        <StatusBadge tone="info" icon={<Pin className="h-3.5 w-3.5" aria-hidden />}>Đã ghim</StatusBadge>
      </div>
      <h2 className="mt-2 text-[17px] font-bold text-navy"><Link href={`/feed/${post.id}`} className="hover:underline">{post.title}</Link></h2>
      <RichText text={post.body} clamp={3} className="mt-1 text-sm" />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1"><Building2 className="h-3.5 w-3.5" aria-hidden />{post.author_department ?? post.author?.display_name}</span>
          <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" aria-hidden />{longTime(post.published_at)}</span>
        </span>
        <Link href={`/feed/${post.id}`} className="font-semibold text-primary hover:underline">Xem chi tiết</Link>
      </div>
    </section>
  );
}

/** Vùng riêng thông báo bắt buộc cần xác nhận (M11, M35). */
export function PendingAnnouncements({ items }: { items: PendingAnnouncement[] }) {
  const now = useServerNow();
  if (!items.length) return null;
  return (
    <section className="border-y border-danger/30 bg-danger-soft/60 px-4 py-3 md:rounded-lg md:border md:p-4" aria-label="Thông báo bắt buộc cần xác nhận">
      <p className="flex items-center gap-2 text-sm font-bold text-danger"><Flag className="h-4 w-4" aria-hidden />Cần xác nhận ({items.length})</p>
      <ul className="mt-2 space-y-2">
        {items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface p-3">
            <div className="min-w-0">
              <p className="font-semibold text-navy">{a.display_title}</p>
              <p className="text-xs text-muted">
                {a.issuer_department ? `${/^(Ban|Phòng)\s/.test(a.issuer_department) ? "" : "Phòng "}${a.issuer_department} · ` : ""}{smartTime(a.published_at, now)}
                {a.ack_deadline ? <span className={cn("ml-1 font-semibold", a.overdue ? "text-danger" : "text-warning")}> · {a.overdue ? "Đã quá hạn" : `Hạn ${hm(a.ack_deadline)} ${dmyOf(a.ack_deadline)}`}</span> : null}
                {a.viewed ? <span className="ml-1"> · Đã xem, chưa xác nhận</span> : null}
              </p>
            </div>
            <Link href={`/announcements/${a.id}`} className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-strong"><CheckCircle2 className="h-4 w-4" aria-hidden />Đọc và xác nhận</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function errorText(e: unknown): string {
  return (e as ApiError)?.message ?? "Có lỗi xảy ra";
}
