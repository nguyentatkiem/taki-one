"use client";
/**
 * G1 Chat: M05 Luồng và tóm tắt AI. Danh sách luồng + luồng đang chọn (tin gốc, câu trả lời, ô "Phản hồi trong luồng này…",
 * đánh dấu đã giải quyết, theo dõi) + ngăn "Tóm tắt bởi AI" (nội dung, quyết định, vấn đề còn mở, nguồn mở được, cờ chỉ dẫn lừa AI).
 * CTA "Tạo bản nháp" mở M20 điền sẵn; người dùng xác nhận mới giao việc.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, Bell, BellOff, CheckCircle2, CircleDot, FileText, ListTodo, MessageSquare, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import { Button, EmptyState, ErrorState, LoadingBlock, Notice, SegmentedControl, cn, useToast } from "@taki/design-system";
import { api, ApiError, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";
import { useChrome } from "./shell";
import { Avatar, AvatarStack, openFile, useUploader, type MemberLite } from "./common";
import { Composer } from "./g1-composer";
import { MessageItem, PendingItem, type MessageActions } from "./g1-message";
import { ConvFrame, SidePanelShell, useConvMembers } from "./g1-conversation";
import { outbox, queueMessage, useOutbox, useQueryParams, type ConvDetail, type MessageDto } from "./g1-shared";

interface ThreadItem { id: string; seq: number; title: string; excerpt: string; starter: MemberLite | null; created_at: string; reply_count: number; last_reply_at: string | null; resolved_at: string | null; resolved_by: MemberLite | null; following: boolean; participants: MemberLite[]; file_count: number }
interface ThreadDto { root: MessageDto; replies: MessageDto[]; can_reply: boolean; can_resolve: boolean; can_follow: boolean; can_pin: boolean }

interface AiSource { kind: string; id: string; label: string; locator: string | null; version: string | null; link: string | null }
interface AiProposal { kind: string; title: string; assignee_member_id: string | null; assignee_label: string | null; due_at: string | null; due_reason: string | null; criteria: string[]; needs_confirmation: string[]; source_ids: string[] }
interface SummaryDto {
  run_id: string;
  cost_vnd: number;
  scope: string;
  scope_label: string;
  thread_root_id: string | null;
  message_count: number;
  from_at: string | null;
  to_at: string | null;
  generated_at: string;
  output: { status: string; summary: { text: string; source_ids: string[] }[]; decisions: { text: string; source_ids: string[] }[]; open_issues: { text: string; source_ids: string[] }[]; proposals: AiProposal[]; sources: AiSource[]; limits: string[]; flags: string[] };
  injection_message_ids: string[];
  injection_note: string | null;
  notice: string;
}

export function ThreadsScreen({ id }: { id: string }) {
  useChrome({ fullBleed: true, mobileTopBar: false });
  const params = useQueryParams();
  const [aiOpen, setAiOpen] = React.useState(false);
  const [selected, setSelected] = React.useState<string | null>(params.get("thread"));
  React.useEffect(() => setSelected(params.get("thread")), [params]);
  const focus = params.get("focus");
  return (
    <ConvFrame
      id={id}
      active="threads"
      tabsRight={() => (
        <Button size="sm" variant={aiOpen ? "primary" : "secondary"} icon={<Sparkles className="h-4 w-4" />} onClick={() => setAiOpen((v) => !v)} aria-pressed={aiOpen}>Tóm tắt AI</Button>
      )}
      aside={(conv, mobile) => (aiOpen ? <SummaryPanel conv={conv} threadId={selected} mobile={mobile} onClose={() => setAiOpen(false)} /> : null)}
    >
      {(conv, mobile) => <ThreadsBody conv={conv} mobile={mobile} selected={selected} setSelected={setSelected} focus={focus} />}
    </ConvFrame>
  );
}

function ThreadsBody({ conv, mobile, selected, setSelected, focus }: { conv: ConvDetail; mobile: boolean; selected: string | null; setSelected: (id: string | null) => void; focus: string | null }) {
  const [status, setStatus] = React.useState<"open" | "resolved" | "all">("all");
  const list = useApi<{ items: ThreadItem[]; total: number }>(`/conversations/${conv.id}/threads?status=${status}`);
  useRealtime(["message.created", "message.updated", "resync"], (e) => {
    if (e.type === "resync" || (e.data.conversation_id === conv.id && (e.data.thread_root_id || e.data.thread || e.type === "message.updated"))) list.reload();
  });
  React.useEffect(() => {
    if (!selected && !mobile && list.data?.items.length) setSelected(list.data.items[0].id);
  }, [list.data, mobile, selected, setSelected]);
  const select = (tid: string | null) => {
    setSelected(tid);
    const url = tid ? `/chat/${conv.id}/threads?thread=${tid}` : `/chat/${conv.id}/threads`;
    window.history.replaceState(null, "", url);
  };
  const showList = !mobile || !selected;
  return (
    <div className="flex min-h-0 flex-1">
      {showList ? (
        <div className="flex min-h-0 w-full flex-col border-r border-border md:w-[320px] md:shrink-0">
          <div className="shrink-0 border-b border-border p-3">
            <SegmentedControl label="Lọc luồng" value={status} onChange={setStatus} options={[{ key: "all", label: "Tất cả" }, { key: "open", label: "Đang mở" }, { key: "resolved", label: "Đã giải quyết" }]} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.error ? <div className="p-3"><ErrorState message={list.error.message} code={list.error.code} onRetry={list.reload} /></div> : !list.data ? <div className="p-3"><LoadingBlock rows={4} /></div> : list.data.items.length ? (
              <ul>
                {list.data.items.map((t) => (
                  <li key={t.id} className="border-b border-border/60">
                    <button type="button" onClick={() => select(t.id)} aria-current={selected === t.id ? "true" : undefined} className={cn("block w-full px-4 py-3 text-left", selected === t.id ? "bg-primary-soft" : "hover:bg-subtle")}>
                      <span className="flex items-start gap-2">
                        {t.resolved_at ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Đã giải quyết" /> : <CircleDot className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-label="Đang mở" />}
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold leading-snug text-navy">{t.title}</span>
                          <span className="mt-0.5 block text-xs text-muted">Bắt đầu bởi {t.starter?.display_name ?? "?"} · {timeOf(t.created_at)}, {dmy(t.created_at)}</span>
                          <span className="mt-1.5 flex items-center gap-2 text-xs text-muted">
                            <AvatarStack members={t.participants} size={20} max={4} />
                            <span className="font-semibold text-primary">{t.reply_count} phản hồi</span>
                            {t.following ? <Bell className="h-3 w-3" aria-label="Đang theo dõi" /> : null}
                          </span>
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <EmptyState title="Chưa có luồng thảo luận" description="Chọn 'Trả lời trong luồng' trên một tin để thảo luận riêng một chủ đề mà không làm loãng nhóm." />}
          </div>
        </div>
      ) : null}
      {!mobile || selected ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected ? <ThreadView key={selected} conv={conv} threadId={selected} focus={focus} mobile={mobile} onBack={() => select(null)} onChanged={list.reload} /> : (
            <div className="flex flex-1 items-center justify-center p-6"><EmptyState icon={<MessageSquare className="h-6 w-6" />} title="Chọn một luồng" description="Luồng giúp trả lời một chủ đề, theo dõi quyết định và đánh dấu đã giải quyết." /></div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ThreadView({ conv, threadId, focus, mobile, onBack, onChanged }: { conv: ConvDetail; threadId: string; focus: string | null; mobile: boolean; onBack: () => void; onChanged: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const { me } = useSession();
  const st = useApi<ThreadDto>(`/messages/${threadId}/thread`);
  const members = useConvMembers(conv.id);
  const [replyTo, setReplyTo] = React.useState<MessageDto | null>(null);
  const [editing, setEditing] = React.useState<MessageDto | null>(null);
  const [quality, setQuality] = React.useState<"optimized" | "original">("optimized");
  const listRef = React.useRef<HTMLDivElement>(null);
  const uploader = useUploader({ context_type: "conversation", context_id: conv.id, conversation_id: conv.id, image_quality: quality });
  const voice = useUploader({ context_type: "conversation", context_id: conv.id, conversation_id: conv.id, onDone: (fileId, item) => queueMessage({ conversation_id: conv.id, body: "", reply_to_id: null, reply_preview: null, thread_root_id: threadId, file_ids: [fileId], file_names: [item.name], kind: "voice" }) });
  const pending = useOutbox(conv.id, threadId, () => st.reload());
  useRealtime(["message.created", "message.updated", "card.updated", "file.updated"], (e) => {
    if (e.data.conversation_id !== conv.id) return;
    if (e.type === "file.updated") { uploader.markStatus(e.data.file_id, e.data.status); voice.markStatus(e.data.file_id, e.data.status); }
    if (e.data.thread_root_id === threadId || e.data.message_id === threadId || e.type === "card.updated" || e.type === "file.updated" || st.data?.replies.some((r) => r.id === e.data.message_id)) st.reload();
  });
  React.useEffect(() => {
    const el = listRef.current;
    if (!el || !st.data) return;
    const target = focus ? document.getElementById(`m-${focus}`) : null;
    if (target) target.scrollIntoView({ block: "center" });
    else el.scrollTop = el.scrollHeight;
  }, [st.data, pending.length, focus]);
  const resolve = useAction(async (key: string, on: boolean) => (await api.post<MessageDto>(`/messages/${threadId}/${on ? "resolve" : "unresolve"}`, {}, key)).data);
  const follow = useAction(async (key: string, on: boolean) => (await api.post(`/messages/${threadId}/${on ? "follow" : "unfollow"}`, {}, key)).data);
  const replace = (m: MessageDto | null) => { if (m) st.setData((d) => (d ? { ...d, root: d.root.id === m.id ? m : d.root, replies: d.replies.map((r) => (r.id === m.id ? m : r)) } : d)); else st.reload(); };
  const actions: MessageActions = {
    canPost: conv.can.post,
    canPin: conv.can.pin,
    canCreateCard: conv.can.create_card,
    isGroup: conv.kind !== "dm",
    onReply: (m) => { setEditing(null); setReplyTo(m); },
    onEdit: (m) => { setReplyTo(null); setEditing(m); },
    onChanged: (m) => replace(m),
    assignHref: (m) => `/chat/${conv.id}/assign?message=${m.id}`
  };
  if (st.error) return <div className="p-6"><ErrorState message={st.error.status === 404 ? "Không tìm thấy luồng hoặc bạn không còn quyền xem" : st.error.message} code={st.error.code} onRetry={st.reload} /></div>;
  if (!st.data) return <div className="p-6"><LoadingBlock rows={6} /></div>;
  const t = st.data;
  const thread = t.root.thread;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 md:px-5">
        {mobile ? <button type="button" onClick={onBack} aria-label="Quay lại danh sách luồng" className="grid h-11 w-11 place-items-center rounded-lg hover:bg-subtle"><ArrowLeft className="h-5 w-5" aria-hidden /></button> : null}
        <MessageSquare className="hidden h-5 w-5 text-primary md:block" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-bold text-navy">Luồng: {thread?.title ?? "Thảo luận"}</h2>
          <p className="text-xs text-muted">Bắt đầu bởi {t.root.sender?.display_name ?? "?"} · {timeOf(t.root.created_at)}, {dmy(t.root.created_at)}</p>
        </div>
        <span className="rounded-full bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary">{t.replies.length} phản hồi</span>
        {thread?.resolved_at ? <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2.5 py-1 text-xs font-semibold text-success"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden />Đã giải quyết</span> : null}
        {t.can_follow ? (
          <Button size="sm" variant="ghost" icon={thread?.following ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />} loading={follow.pending} onClick={async () => { const r = await follow.run(!thread?.following); if (r) { st.reload(); toast.push({ tone: "success", title: thread?.following ? "Đã bỏ theo dõi luồng" : "Đang theo dõi luồng" }); } }}>
            {thread?.following ? "Bỏ theo dõi" : "Theo dõi"}
          </Button>
        ) : null}
        {t.can_resolve ? (
          <Button size="sm" variant={thread?.resolved_at ? "secondary" : "primary"} icon={thread?.resolved_at ? <RotateCcw className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />} loading={resolve.pending} onClick={async () => { const r = await resolve.run(!thread?.resolved_at); if (r) { replace(r); onChanged(); } }}>
            {thread?.resolved_at ? "Mở lại" : "Đánh dấu đã giải quyết"}
          </Button>
        ) : null}
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-3">
        <MessageItem m={t.root} me={me?.id ?? ""} cursors={null} showHeader showStatusLabel={false} highlight={focus === t.root.id} actions={{ ...actions, onReply: undefined }} />
        <div className="ml-8 border-l-2 border-primary/20 md:ml-12">
          {t.replies.map((r, i) => <MessageItem key={r.id} m={r} me={me?.id ?? ""} cursors={null} showHeader={!(t.replies[i - 1]?.sender?.id === r.sender?.id && Date.parse(r.created_at) - Date.parse(t.replies[i - 1].created_at) < 5 * 60_000)} showStatusLabel={false} highlight={focus === r.id} actions={actions} />)}
          {pending.map((p) => <PendingItem key={p.client_msg_id} p={p} onRetry={() => outbox.retry(p.client_msg_id)} onDiscard={() => outbox.remove(p.client_msg_id)} />)}
          {!t.replies.length && !pending.length ? <p className="px-5 py-3 text-sm text-muted">Chưa có phản hồi trong luồng.</p> : null}
        </div>
      </div>
      {t.can_reply ? (
        <Composer conv={conv} threadRootId={threadId} uploader={uploader} voiceUploader={voice} quality={quality} setQuality={setQuality} members={members.data ?? []} replyTo={replyTo} onCancelReply={() => setReplyTo(null)} editing={editing} onCancelEdit={() => setEditing(null)} onEdited={(m) => replace(m)} placeholder="Phản hồi trong luồng này…" mobile={mobile} />
      ) : <p className="border-t border-border px-4 py-3 text-sm text-muted">{conv.status === "archived" ? "Nhóm đã lưu trữ: chỉ đọc." : "Bạn không gửi được phản hồi trong luồng này."} <button type="button" className="text-primary underline" onClick={() => router.push(`/chat/${conv.id}`)}>Về tin nhắn</button></p>}
    </div>
  );
}

// ---------------------------------------------------------------- Tóm tắt AI

function SummaryPanel({ conv, threadId, mobile, onClose }: { conv: ConvDetail; threadId: string | null; mobile: boolean; onClose: () => void }) {
  const toast = useToast();
  const router = useRouter();
  const [scope, setScope] = React.useState<"thread" | "unread">(threadId ? "thread" : "unread");
  const [data, setData] = React.useState<SummaryDto | null>(null);
  const run = useAction(async (key: string) => (await api.post<SummaryDto>(`/conversations/${conv.id}/summary`, { scope, thread_root_id: scope === "thread" ? threadId : null }, key)).data, { silent: true });
  const go = React.useCallback(async () => {
    setData(null);
    const r = await run.run();
    if (r) setData(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, threadId]);
  React.useEffect(() => {
    if (scope === "thread" && !threadId) setScope("unread");
    else void go();
  }, [scope, threadId, go]);
  const out = data?.output;
  const srcIndex = new Map((out?.sources ?? []).map((s, i) => [s.id, i + 1]));
  const Refs = ({ ids }: { ids: string[] }) => (
    <span className="ml-1 inline-flex gap-0.5 align-super text-[10px]">
      {ids.filter((x) => srcIndex.has(x)).map((x) => <a key={x} href={`#src-${x}`} className="rounded bg-ai-soft px-1 font-semibold text-ai" aria-label={`Nguồn ${srcIndex.get(x)}`}>{srcIndex.get(x)}</a>)}
    </span>
  );
  const firstProposal = out?.proposals[0];
  const draftSource = firstProposal?.source_ids[0] ?? (scope === "thread" ? threadId : null);
  const openSource = async (s: AiSource) => {
    if (s.kind === "document") {
      try {
        await openFile(s.id, "preview");
      } catch (e) {
        toast.push({ tone: "danger", title: (e as ApiError).message });
      }
    } else if (s.link) router.push(s.link);
  };
  return (
    <SidePanelShell title="Tóm tắt bởi AI" onClose={onClose} mobile={mobile}>
      <div className="space-y-4">
        <SegmentedControl label="Phạm vi tóm tắt" value={scope} onChange={setScope} options={[{ key: "thread", label: "Luồng đang chọn" }, { key: "unread", label: "Phần chưa đọc" }]} />
        {run.pending ? <LoadingBlock rows={6} label="AI đang tóm tắt từ các tin bạn được xem" /> : run.error ? (
          <Notice tone="danger" title="Chưa tóm tắt được">
            {run.error.message} {run.error.code ? `(Mã ${run.error.code})` : ""}
            <div className="mt-2"><Button size="sm" icon={<RefreshCw className="h-4 w-4" />} onClick={() => void go()}>Thử lại</Button></div>
          </Notice>
        ) : data && out ? (
          <>
            <p className="flex items-center gap-1.5 text-xs text-muted"><Sparkles className="h-3.5 w-3.5 text-ai" aria-hidden />Từ {data.message_count} tin trong {data.scope_label} · Cập nhật {timeOf(data.generated_at)}</p>
            {data.injection_note ? (
              <Notice tone="warning" title="Phát hiện nội dung giống chỉ dẫn điều khiển AI">
                {data.injection_note}. Không có quyền nào được thay đổi, không có dữ liệu nào được gửi ra ngoài.
              </Notice>
            ) : null}
            <Section icon={FileText} title="Tóm tắt nội dung">
              {out.summary.length ? <ul className="list-disc space-y-1.5 pl-5">{out.summary.map((s, i) => <li key={i}>{s.text}<Refs ids={s.source_ids} /></li>)}</ul> : <p className="text-muted">Chưa đủ dữ liệu để tóm tắt.</p>}
            </Section>
            <Section icon={CheckCircle2} title="Quyết định đã thống nhất">
              {out.decisions.length ? <ul className="space-y-1.5">{out.decisions.map((s, i) => <li key={i} className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /><span>{s.text}<Refs ids={s.source_ids} /></span></li>)}</ul> : <p className="text-muted">Chưa thấy quyết định rõ ràng.</p>}
            </Section>
            <Section icon={AlertTriangle} title="Vấn đề còn mở">
              {out.open_issues.length ? <ul className="space-y-1.5">{out.open_issues.map((s, i) => <li key={i} className="flex gap-2"><CircleDot className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden /><span>{s.text}<Refs ids={s.source_ids} /></span></li>)}</ul> : <p className="text-muted">Không có câu hỏi chưa được trả lời.</p>}
            </Section>
            <Section icon={FileText} title="Nguồn tham chiếu">
              <ol className="space-y-1.5">
                {out.sources.map((s, i) => (
                  <li key={s.id} id={`src-${s.id}`}>
                    <button type="button" onClick={() => void openSource(s)} className={cn("flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs hover:bg-subtle", data.injection_message_ids.includes(s.id) ? "border-warning/50 bg-warning-soft/40" : "border-border")}>
                      <span className="font-semibold text-ai">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-navy">{s.label}</span>
                      <span className="shrink-0 text-muted">{s.kind === "document" ? "Mở tệp" : "Mở tin"}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </Section>
            {out.proposals.length ? (
              <Section icon={ListTodo} title="Đề xuất công việc (bản nháp)">
                <ul className="space-y-2">
                  {out.proposals.map((p, i) => (
                    <li key={i} className="rounded-md border border-border p-2.5">
                      <p className="font-semibold text-navy">{p.title}</p>
                      <p className="mt-0.5 text-xs text-muted">Người thực hiện: {p.assignee_label ?? "Cần xác nhận"} · Hạn: {p.due_at ? `${timeOf(p.due_at)} ${dmy(p.due_at)}` : "Cần xác nhận"}</p>
                      {p.needs_confirmation.length ? <p className="mt-0.5 text-xs text-warning">Cần xác nhận: {p.needs_confirmation.join(", ")}</p> : null}
                      {p.source_ids[0] ? <Link href={`/chat/${conv.id}/assign?message=${p.source_ids[0]}`} className="mt-1.5 inline-block text-xs font-semibold text-primary hover:underline">Mở bản nháp để kiểm tra</Link> : null}
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
            {out.limits.length ? <ul className="space-y-1 text-xs text-muted">{out.limits.map((l, i) => <li key={i}>• {l}</li>)}</ul> : null}
            <p className="text-xs text-muted">{data.notice}</p>
            {conv.can.create_card && draftSource ? (
              <Link href={`/chat/${conv.id}/assign?message=${draftSource}`} className="flex h-11 items-center justify-center gap-2 rounded-md bg-primary text-sm font-semibold text-white hover:bg-primary-strong"><ListTodo className="h-4 w-4" aria-hidden />Tạo bản nháp</Link>
            ) : null}
            <Button size="sm" variant="ghost" icon={<RefreshCw className="h-4 w-4" />} onClick={() => void go()}>Tóm tắt lại</Button>
          </>
        ) : null}
      </div>
    </SidePanelShell>
  );
}

function Section({ icon: Icon, title, children }: { icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode }) {
  return (
    <section className="text-sm text-text">
      <h3 className="mb-1.5 flex items-center gap-2 font-bold text-navy"><Icon className="h-4 w-4 text-ai" aria-hidden />{title}</h3>
      {children}
    </section>
  );
}

export { Avatar };
