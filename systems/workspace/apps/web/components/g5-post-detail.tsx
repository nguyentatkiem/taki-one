"use client";
/**
 * M13 Chi tiết bài và bình luận: bài đầy đủ (tác giả + vai trò cộng đồng, sự kiện, tệp PDF), tổng phản ứng + số bình luận,
 * Thích/Bình luận/Chia sẻ/Lưu/Báo cáo, bình luận theo luồng (Thích, Trả lời, sắp xếp), ô viết bình luận;
 * cột phải Đối tượng xem, Đã lưu, Báo cáo; menu kiểm duyệt có lý do cho người có quyền; đề nghị xem xét cho tác giả.
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Building2, Flag, Lock, MessageCircle, MessageSquareOff, Pin, Send, ShieldAlert, ThumbsUp, Users } from "lucide-react";
import { AuditTimeline, Button, ConfirmDialog, Notice, Select, StatusBadge, cn, useToast } from "@taki/design-system";
import { api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useRealtime } from "@/lib/realtime";
import { Avatar, FileChip, useFiles, type MemberLite } from "./common";
import { ApiState } from "./page";
import { BannerImage, EventBox, PollBox, ReactionButton, ReactionSummary, RecognitionBlock, RichText, SaveButton, ShareButton, smartTime, useServerNow, type PostView } from "./g5-shared";

interface PostDetail extends PostView {
  moderation: { id: string; action: string; reason: string | null; actor: MemberLite | null; created_at: string | null }[];
  open_reports: number | null;
  my_report: { id: string; status: string } | null;
}
interface CommentView { id: string; parent_id: string | null; member: MemberLite | null; body: string; deleted: boolean; created_at: string | null; likes: number; liked_by_me: boolean; mine: boolean; replies: CommentView[] }

const MOD_ACTIONS: Record<string, string> = { pin: "Ghim bài", unpin: "Bỏ ghim", close_comments: "Đóng bình luận", open_comments: "Mở lại bình luận", hide: "Ẩn bài", unhide: "Hiện lại bài", appeal: "Tác giả đề nghị xem xét", appeal_resolved: "Đã xử lý đề nghị xem xét" };
const ROLE_LABEL: Record<string, string> = { manager: "Quản trị viên cộng đồng", member: "Thành viên cộng đồng" };

function CommentItem({ c, onReply, onLiked, depth = 0, canReply }: { c: CommentView; onReply: (c: CommentView) => void; onLiked: (id: string, liked: boolean, likes: number) => void; depth?: number; canReply: boolean }) {
  const now = useServerNow();
  const like = useAction(async (key: string) => api.post<{ liked: boolean; likes: number }>(`/comments/${c.id}/like`, {}, key));
  return (
    <li id={c.id} className={cn("flex gap-2.5", depth ? "mt-3" : "")}>
      <Avatar member={c.member} size={depth ? 30 : 36} />
      <div className="min-w-0 flex-1">
        <div className="rounded-lg bg-subtle px-3 py-2">
          <p className="text-sm"><span className="font-semibold text-navy">{c.deleted ? "Bình luận đã xoá" : c.member?.display_name}</span> <span className="text-xs text-muted">{smartTime(c.created_at, now)}</span></p>
          {!c.deleted ? <p className="whitespace-pre-wrap break-words text-[14px] text-text">{c.body}</p> : null}
        </div>
        {!c.deleted ? (
          <div className="mt-0.5 flex items-center gap-3 pl-1 text-xs">
            <button type="button" disabled={like.pending} onClick={async () => { const r = await like.run(); if (r) onLiked(c.id, r.data.liked, r.data.likes); }} className={cn("min-h-[32px] font-semibold", c.liked_by_me ? "text-primary" : "text-muted hover:text-navy")} aria-pressed={c.liked_by_me}>
              {c.liked_by_me ? "Đã thích" : "Thích"}
            </button>
            {canReply ? <button type="button" onClick={() => onReply(c)} className="min-h-[32px] font-semibold text-muted hover:text-navy">Trả lời</button> : null}
            <span className="inline-flex items-center gap-1 text-muted"><ThumbsUp className="h-3 w-3" aria-hidden />{c.likes} lượt thích</span>
          </div>
        ) : null}
        {c.replies.length ? <ul className="border-l-2 border-border pl-3">{c.replies.map((r) => <CommentItem key={r.id} c={r} onReply={() => onReply(c)} onLiked={onLiked} depth={depth + 1} canReply={canReply} />)}</ul> : null}
      </div>
    </li>
  );
}

function Comments({ post, onCount }: { post: PostDetail; onCount: (n: number) => void }) {
  const [sort, setSort] = React.useState<"latest" | "oldest">("latest");
  const st = useApi<{ items: CommentView[]; total: number }>(`/posts/${post.id}/comments?sort=${sort}`);
  const [text, setText] = React.useState("");
  const [replyTo, setReplyTo] = React.useState<CommentView | null>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const toast = useToast();
  const { me } = useSession();
  const send = useAction(async (key: string) => api.post<CommentView>(`/posts/${post.id}/comments`, { body: text.trim(), parent_id: replyTo?.id ?? null }, key));
  useRealtime(["post.updated"], (e) => { if (e.data?.id === post.id && e.data?.change === "comment") st.reload(); });
  React.useEffect(() => { if (st.data) onCount(st.data.total); }, [st.data, onCount]);
  React.useEffect(() => {
    if (typeof window !== "undefined" && window.location.hash === "#viet-binh-luan") inputRef.current?.focus();
  }, []);
  const liked = (id: string, isLiked: boolean, likes: number) => {
    const fix = (xs: CommentView[]): CommentView[] => xs.map((x) => (x.id === id ? { ...x, liked_by_me: isLiked, likes } : { ...x, replies: fix(x.replies) }));
    st.setData((d) => (d ? { ...d, items: fix(d.items) } : d));
  };
  const submit = async () => {
    if (!text.trim()) return;
    const r = await send.run();
    if (r) { setText(""); setReplyTo(null); st.reload(); toast.push({ tone: "success", title: "Đã gửi bình luận" }); }
  };
  const reason = post.can.comment ? null : post.can.comment_disabled_reason;
  return (
    <section id="binh-luan" className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-labelledby="comments-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="comments-title" className="font-bold text-navy">Bình luận ({st.data?.total ?? post.comments_count})</h2>
        <label className="flex items-center gap-2 text-sm text-muted">
          <span className="sr-only">Sắp xếp bình luận</span>
          <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="h-9 w-auto">
            <option value="latest">Mới nhất</option>
            <option value="oldest">Cũ nhất</option>
          </Select>
        </label>
      </div>
      {reason ? <p className="mt-3 flex items-center gap-2 rounded-md bg-subtle px-3 py-2 text-sm text-muted"><MessageSquareOff className="h-4 w-4" aria-hidden />{reason}</p> : null}
      <div className="mt-3">
        <ApiState state={st} skeletonRows={4}>
          {(d) => (d.items.length ? <ul className="space-y-4">{d.items.map((c) => <CommentItem key={c.id} c={c} onReply={(x) => { setReplyTo(x); inputRef.current?.focus(); }} onLiked={liked} canReply={post.can.comment} />)}</ul> : <p className="py-4 text-center text-sm text-muted">Chưa có bình luận. Hãy là người đầu tiên chia sẻ ý kiến.</p>)}
        </ApiState>
      </div>
      {post.can.comment ? (
        <form className="mt-4 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {replyTo ? (
            <p className="mb-1.5 flex items-center gap-2 text-xs text-muted">Đang trả lời <strong className="text-navy">{replyTo.member?.display_name}</strong><button type="button" onClick={() => setReplyTo(null)} className="font-semibold text-primary">Huỷ</button></p>
          ) : null}
          <div className="flex items-end gap-2">
            <Avatar member={me} size={34} />
            <label htmlFor="viet-binh-luan" className="sr-only">Viết bình luận</label>
            <textarea
              ref={inputRef}
              id="viet-binh-luan"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}
              rows={1}
              maxLength={4000}
              placeholder="Viết bình luận…"
              className="min-h-[44px] flex-1 resize-y rounded-lg border border-border-strong px-3 py-2.5 text-sm focus:border-primary focus:outline-none"
            />
            <Button type="submit" variant="primary" loading={send.pending} disabledReason={text.trim() ? null : "Nhập nội dung bình luận"} aria-label="Gửi bình luận" icon={<Send className="h-4 w-4" />} className="h-11 w-11 px-0" />
          </div>
        </form>
      ) : null}
    </section>
  );
}

export function PostDetailScreen() {
  const { id } = useParams<{ id: string }>();
  const st = useApi<PostDetail>(`/posts/${id}`);
  const toast = useToast();
  const now = useServerNow();
  const [mod, setMod] = React.useState<string | null>(null);
  const [reportOpen, setReportOpen] = React.useState(false);
  const [appealOpen, setAppealOpen] = React.useState(false);
  const moderate = useAction(async (key: string, action: string, reason: string, version: number) => api.post<PostView>(`/posts/${id}/moderate`, { action, reason, expected_version: version }, key));
  const report = useAction(async (key: string, reason: string) => api.post<{ duplicate: boolean }>(`/posts/${id}/report`, { reason }, key));
  const appeal = useAction(async (key: string, reason: string) => api.post(`/posts/${id}/appeal`, { reason }, key));
  useRealtime(["post.updated", "resync"], (e) => { if (e.type === "resync" || (e.data?.id === id && e.data?.change !== "comment")) st.reload(); });
  const setData = st.setData;
  const setCount = React.useCallback((n: number) => setData((d) => (d && d.comments_count !== n ? { ...d, comments_count: n } : d)), [setData]);
  const patch = (p: Partial<PostDetail>) => st.setData((d) => (d ? { ...d, ...p } : d));
  const filesState = useFiles(st.data?.file_ids ?? []);

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        <Link href="/feed" className="grid h-10 w-10 place-items-center rounded-md text-navy hover:bg-subtle" aria-label="Quay lại bảng tin"><ArrowLeft className="h-5 w-5" aria-hidden /></Link>
        <h1 className="text-[22px] font-extrabold text-navy md:text-[26px]">Chi tiết bài viết</h1>
      </div>
      <ApiState state={st}>
        {(p) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0 space-y-4">
              {p.status === "hidden" ? (
                <Notice tone="danger" title="Bài viết đã bị ẩn">
                  Lý do: {p.hidden_reason ?? "Không ghi lý do"}. Chỉ tác giả và người kiểm duyệt thấy bài này.
                  {p.can.appeal ? <span className="ml-2"><Button size="sm" variant="secondary" onClick={() => setAppealOpen(true)}>Gửi đề nghị xem xét</Button></span> : null}
                </Notice>
              ) : null}
              {p.status === "draft" || p.status === "scheduled" ? (
                <Notice tone="info" title={p.status === "draft" ? "Bản nháp, chưa đăng" : `Hẹn đăng ${smartTime(p.scheduled_at, now)}`}>
                  Chỉ bạn thấy bài này. <Link href={`/feed/compose?draft=${p.id}`} className="font-semibold text-primary">Tiếp tục soạn</Link>
                </Notice>
              ) : null}
              <article className="rounded-lg border border-border bg-surface p-4 shadow-card md:p-5" aria-labelledby="post-title">
                <header className="flex items-start gap-3">
                  <Avatar member={p.author} size={46} />
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="text-[15px] font-semibold text-navy">{p.author?.display_name}</span>
                      {p.author_community_role ? <StatusBadge tone="info" icon={false}>{ROLE_LABEL[p.author_community_role] ?? p.author_community_role}</StatusBadge> : null}
                      {p.pinned ? <StatusBadge tone="info" icon={<Pin className="h-3.5 w-3.5" aria-hidden />}>Đã ghim</StatusBadge> : null}
                    </p>
                    <p className="text-xs text-muted">
                      {p.community ? <>Cộng đồng: <Link href={`/communities?community=${p.community.id}`} className="font-semibold text-navy hover:underline">{p.community.name}</Link></> : p.author_department ? `Phòng ${p.author_department}` : null}
                      {" · "}{smartTime(p.published_at ?? p.updated_at, now)}
                    </p>
                  </div>
                </header>
                <h2 id="post-title" className="mt-3 text-[20px] font-bold leading-snug text-navy">{p.title}</h2>
                {p.recognition ? <div className="mt-3"><RecognitionBlock rec={p.recognition} /></div> : null}
                <RichText text={p.body} className="mt-2" />
                {p.image_file_ids.length ? <div className="mt-3 space-y-2">{p.image_file_ids.map((f) => <BannerImage key={f} fileId={f} alt={`Ảnh bài viết ${p.title ?? ""}`} />)}</div> : null}
                {p.event ? <div className="mt-3"><EventBox post={p} detailed onChange={(ev) => patch({ event: ev })} /></div> : null}
                {filesState.files.length ? <div className="mt-3 grid gap-2 sm:grid-cols-2">{filesState.files.map((f) => <FileChip key={f.id} file={f} />)}</div> : null}
                {p.file_ids.length > filesState.files.length && filesState.files.length ? <p className="mt-1 text-xs text-muted">Một số tệp không hiển thị vì bạn không có quyền xem.</p> : null}
                {p.poll_id ? <div className="mt-3"><PollBox pollId={p.poll_id} /></div> : null}
                {p.status === "published" ? (
                  <>
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                      <ReactionSummary post={p} />
                      <a href="#binh-luan" className="text-sm text-muted hover:underline">{p.comments_count} bình luận</a>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 pt-1.5">
                      <ReactionButton post={p} onChange={(r) => patch(r)} />
                      <a href="#viet-binh-luan" onClick={() => setTimeout(() => document.getElementById("viet-binh-luan")?.focus(), 50)} className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold text-muted hover:bg-subtle"><MessageCircle className="h-4 w-4" aria-hidden />Bình luận</a>
                      <ShareButton post={p} />
                      <SaveButton post={p} onChange={(saved) => patch({ saved })} />
                      {p.can.report ? (
                        <button type="button" onClick={() => setReportOpen(true)} disabled={p.my_report?.status === "open"} title={p.my_report?.status === "open" ? "Bạn đã báo cáo bài này, đang chờ xử lý" : undefined} className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold text-muted hover:bg-subtle disabled:opacity-55">
                          <Flag className="h-4 w-4" aria-hidden />{p.my_report?.status === "open" ? "Đã báo cáo" : "Báo cáo"}
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </article>
              {p.status === "published" || p.comments_count ? <Comments post={p} onCount={setCount} /> : null}
            </div>

            <aside className="space-y-4">
              <section className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-labelledby="aud-title">
                <h2 id="aud-title" className="font-bold text-navy">Đối tượng xem</h2>
                <p className="mt-2 flex items-center gap-3">
                  <span className="grid h-10 w-10 place-items-center rounded-full bg-primary-soft text-primary">{p.audience.type === "company" ? <Building2 className="h-5 w-5" aria-hidden /> : <Users className="h-5 w-5" aria-hidden />}</span>
                  <span><span className="block text-sm font-semibold text-navy">{p.audience.label}</span><span className="block text-xs text-muted">{p.audience.count.toLocaleString("vi-VN")} người</span></span>
                </p>
                <p className="mt-2 flex items-start gap-1.5 text-xs text-muted"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />Người ngoài phạm vi không đọc được bài, bình luận hoặc tệp, kể cả qua liên kết trực tiếp.</p>
                {p.status === "published" ? (
                  <div className="mt-3 space-y-1 border-t border-border pt-2">
                    <SaveButton post={p} onChange={(saved) => patch({ saved })} />
                    {p.can.report ? <button type="button" onClick={() => setReportOpen(true)} disabled={p.my_report?.status === "open"} className="flex min-h-[40px] items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold text-muted hover:bg-subtle disabled:opacity-55"><Flag className="h-4 w-4" aria-hidden />{p.my_report?.status === "open" ? "Đã báo cáo, chờ xử lý" : "Báo cáo bài viết"}</button> : null}
                  </div>
                ) : null}
              </section>

              {p.can.moderate ? (
                <section className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-labelledby="mod-title">
                  <h2 id="mod-title" className="flex items-center gap-2 font-bold text-navy"><ShieldAlert className="h-4 w-4 text-primary" aria-hidden />Kiểm duyệt</h2>
                  {p.open_reports ? <p className="mt-1 text-sm font-semibold text-danger">{p.open_reports} báo cáo đang chờ xử lý</p> : <p className="mt-1 text-xs text-muted">Mọi thao tác cần ghi lý do, được lưu nhật ký và báo cho tác giả.</p>}
                  <div className="mt-3 grid gap-2">
                    {p.status === "published" ? <Button size="sm" onClick={() => setMod(p.pinned ? "unpin" : "pin")}>{p.pinned ? "Bỏ ghim" : "Ghim bài"}</Button> : null}
                    <Button size="sm" onClick={() => setMod(p.comments_closed ? "open_comments" : "close_comments")}>{p.comments_closed ? "Mở lại bình luận" : "Đóng bình luận"}</Button>
                    {p.status === "published" ? <Button size="sm" variant="danger" onClick={() => setMod("hide")}>Ẩn bài</Button> : p.status === "hidden" ? <Button size="sm" onClick={() => setMod("unhide")}>Hiện lại bài</Button> : null}
                  </div>
                </section>
              ) : null}

              {p.moderation.length ? (
                <section className="rounded-lg border border-border bg-surface p-4 shadow-card" aria-labelledby="modlog-title">
                  <h2 id="modlog-title" className="mb-3 font-bold text-navy">Nhật ký kiểm duyệt</h2>
                  <AuditTimeline items={p.moderation.map((m) => ({ at: smartTime(m.created_at, now), actor: m.actor?.display_name, title: MOD_ACTIONS[m.action] ?? m.action, detail: m.reason ? `Lý do: ${m.reason}` : undefined, tone: m.action === "hide" ? "danger" : m.action === "appeal" ? "warning" : undefined }))} />
                  {p.can.appeal && p.status !== "hidden" ? <Button size="sm" className="mt-3" onClick={() => setAppealOpen(true)}>Gửi đề nghị xem xét</Button> : null}
                </section>
              ) : null}
            </aside>

            <ConfirmDialog
              open={Boolean(mod)}
              onClose={() => setMod(null)}
              title={mod ? MOD_ACTIONS[mod] : ""}
              description={mod === "hide" ? "Bài sẽ bị ẩn với mọi người trừ tác giả và người kiểm duyệt. Tác giả nhận thông báo kèm lý do và có thể đề nghị xem xét." : "Thao tác được ghi nhật ký và thông báo cho tác giả."}
              confirmLabel="Xác nhận"
              tone={mod === "hide" ? "danger" : "primary"}
              requireReason
              loading={moderate.pending}
              onConfirm={async (reason) => {
                const r = await moderate.run(mod!, reason, p.version);
                if (r) { setMod(null); toast.push({ tone: "success", title: `${MOD_ACTIONS[mod!]}: đã ghi nhận` }); st.reload(); }
                else st.reload();
              }}
            />
            <ConfirmDialog
              open={reportOpen}
              onClose={() => setReportOpen(false)}
              title="Báo cáo bài viết"
              description="Người kiểm duyệt sẽ xem xét. Tác giả không thấy tên người báo cáo."
              confirmLabel="Gửi báo cáo"
              tone="danger"
              requireReason
              loading={report.pending}
              onConfirm={async (reason) => {
                const r = await report.run(reason);
                if (r) { setReportOpen(false); toast.push({ tone: "success", title: r.data.duplicate ? "Bạn đã báo cáo bài này trước đó" : "Đã gửi báo cáo cho người kiểm duyệt" }); st.reload(); }
              }}
            />
            <ConfirmDialog
              open={appealOpen}
              onClose={() => setAppealOpen(false)}
              title="Đề nghị xem xét lại"
              description="Nêu lý do để người kiểm duyệt xem xét lại quyết định."
              confirmLabel="Gửi đề nghị"
              requireReason
              loading={appeal.pending}
              onConfirm={async (reason) => {
                const r = await appeal.run(reason);
                if (r) { setAppealOpen(false); toast.push({ tone: "success", title: "Đã gửi đề nghị xem xét" }); st.reload(); }
              }}
            />
          </div>
        )}
      </ApiState>
    </div>
  );
}
