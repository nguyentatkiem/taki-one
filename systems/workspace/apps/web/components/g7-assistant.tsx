"use client";
/**
 * M29 Trợ lý AI doanh nghiệp: hỏi đáp từ tài liệu người dùng được quyền xem, câu trả lời có nguồn (tên, mã, phiên bản, ngày cập nhật),
 * xung đột và giới hạn được nêu rõ, đề xuất hành động là bản nháp (Xác nhận mở form phê duyệt điền sẵn; Chỉnh sửa), câu hỏi gợi ý tiếp,
 * lịch sử hội thoại. Nội dung tài liệu hiển thị như văn bản thuần.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Bot, CalendarCheck, Check, ExternalLink, FileText, History, Info, Loader2, Lock, MessageSquarePlus, Paperclip, Pencil, Send, Sparkles } from "lucide-react";
import { Button, Drawer, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import type { AiOutput } from "@taki/contracts";
import { useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";
import { Avatar, EmptyHint, MemberPicker, type MemberLite } from "@/components/common";
import { PageHeader } from "@/components/page";
import { g7Api, useMutate } from "@/components/g7-shared";

interface SourceDoc { id: string; available: boolean; title: string | null; code: string | null; version: string | null; cited_version?: string | null; updated_at: string | null; valid_until: string | null; expired: boolean; link: string | null }
interface RequestDraft { proposal_index: number; endpoint: string; body: { kind: string; title: string; description: string; approver_member_ids: string[] } }
interface Msg { id: string; role: "user" | "assistant"; body: string; created_at: string | null; run_id: string | null; output: AiOutput | null; source_docs: SourceDoc[]; request_drafts: RequestDraft[]; follow_ups: string[]; pending?: boolean }
interface ThreadItem { id: string; title: string; updated_at: string; message_count: number }
interface ThreadDetail { id: string; title: string; messages: Msg[] }
interface Status { tenant_frozen: boolean; frozen_reason: string | null; assistant_available: boolean; assistant_disabled: boolean; budget_exceeded: boolean }

const STATUS_LABEL: Record<string, { label: string; tone: "success" | "warning" | "danger" | "info" }> = {
  complete: { label: "Có nguồn", tone: "success" },
  insufficient_data: { label: "Chưa đủ dữ liệu", tone: "warning" },
  conflict: { label: "Tài liệu mâu thuẫn", tone: "warning" },
  blocked: { label: "Bị chặn", tone: "danger" }
};

const APPROVAL_KINDS: { key: string; label: string }[] = [
  { key: "other", label: "Đề nghị khác (làm việc từ xa...)" },
  { key: "leave", label: "Nghỉ phép" },
  { key: "plan", label: "Kế hoạch" },
  { key: "training", label: "Đào tạo" },
  { key: "purchase", label: "Mua sắm" }
];

export function AssistantScreen() {
  const { me } = useSession();
  const [url, setUrl] = useUrlState({ thread: "" });
  const threads = useApi<ThreadItem[]>("/assistant/threads");
  const status = useApi<Status>("/automation/status");
  const suggestions = useApi<{ follow_ups: string[]; scope_label: string }>("/assistant/suggestions");
  const detail = useApi<ThreadDetail>(url.thread ? `/assistant/threads/${url.thread}` : null);
  const [local, setLocal] = React.useState<Msg[]>([]);
  const [question, setQuestion] = React.useState("");
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [scopeOpen, setScopeOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<{ d: RequestDraft; mode: "confirm" | "edit" } | null>(null);
  const { run, busy, dialog } = useMutate();
  const toast = useToast();
  const bottom = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => { setLocal([]); }, [url.thread]);
  const messages = React.useMemo(() => [...(detail.data?.messages ?? []), ...local], [detail.data, local]);
  React.useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [messages.length]);

  const blockedReason = status.data && !status.data.assistant_available
    ? status.data.budget_exceeded ? "Đã hết hạn mức chi phí AI của tháng; quản trị viên cần điều chỉnh hạn mức" : status.data.assistant_disabled ? "Trợ lý tri thức đang tắt" : `AI đang tạm dừng: ${status.data.frozen_reason ?? "theo quyết định của quản trị"}`
    : null;

  const ask = async (text: string) => {
    const q = text.trim();
    if (q.length < 2) return;
    const tempId = `tmp_${Date.now()}`;
    setLocal((x) => [...x, { id: tempId, role: "user", body: q, created_at: new Date().toISOString(), run_id: null, output: null, source_docs: [], request_drafts: [], follow_ups: [], pending: true }]);
    setQuestion("");
    const r = await run("ask", (key) => g7Api<{ thread_id: string; user_message: Msg; message: Msg }>("POST", "/assistant/ask", { question: q, thread_id: url.thread || null }, key));
    if (!r) {
      setLocal((x) => x.filter((m) => m.id !== tempId));
      setQuestion(q);
      status.reload();
      return;
    }
    const d = r.data;
    if (d.thread_id !== url.thread) {
      setLocal([{ ...d.user_message, role: "user", output: null, source_docs: [], request_drafts: [], follow_ups: [], run_id: null }, d.message]);
      setUrl({ thread: d.thread_id });
      threads.reload();
    } else {
      setLocal((x) => [...x.filter((m) => m.id !== tempId), { ...d.user_message, role: "user", output: null, source_docs: [], request_drafts: [], follow_ups: [], run_id: null }, d.message]);
      threads.reload();
    }
  };

  const lastAi = [...messages].reverse().find((m) => m.role === "assistant" && !m.pending);
  const chips = lastAi?.follow_ups?.length ? lastAi.follow_ups : messages.length ? [] : suggestions.data?.follow_ups ?? [];

  const history = (
    <div className="space-y-1">
      <Button variant="primary" className="mb-2 w-full" icon={<MessageSquarePlus className="h-4 w-4" />} onClick={() => { setUrl({ thread: null }); setLocal([]); setHistoryOpen(false); inputRef.current?.focus(); }}>Cuộc hội thoại mới</Button>
      {threads.error ? <p className="text-sm text-danger">Không tải được lịch sử ({threads.error.code})</p> : null}
      {threads.data?.length === 0 ? <p className="px-2 py-3 text-sm text-muted">Chưa có cuộc hội thoại nào.</p> : null}
      {(threads.data ?? []).map((t) => (
        <button key={t.id} type="button" onClick={() => { setUrl({ thread: t.id }); setHistoryOpen(false); }} className={cn("flex w-full flex-col items-start rounded-md px-3 py-2.5 text-left hover:bg-subtle", url.thread === t.id && "bg-primary-soft")} aria-current={url.thread === t.id ? "true" : undefined}>
          <span className="line-clamp-2 text-sm font-semibold text-navy">{t.title}</span>
          <span className="text-xs text-muted">{dmy(t.updated_at)} · {timeOf(t.updated_at)} · {t.message_count} tin</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className="mx-auto max-w-[1280px]">
      {dialog}
      <PageHeader
        title="Trợ lý AI doanh nghiệp"
        subtitle="Hỏi đáp chính sách, tra cứu tài liệu, soạn thảo công việc"
        actions={
          <>
            <Button variant="secondary" className="lg:hidden" icon={<History className="h-4 w-4" />} onClick={() => setHistoryOpen(true)}>Lịch sử</Button>
            <Button variant="secondary" icon={<Lock className="h-4 w-4" />} aria-expanded={scopeOpen} onClick={() => setScopeOpen((v) => !v)}>{suggestions.data?.scope_label ?? "Tài liệu bạn được quyền xem"}</Button>
          </>
        }
      />
      {scopeOpen ? (
        <Notice tone="info" title="Phạm vi trả lời" className="mb-4">
          Trợ lý chỉ đọc tài liệu bạn đang có quyền xem (phiên bản hiện hành). Khi quyền bị thu hồi, tài liệu không còn được dùng ở lần hỏi sau và nguồn cũ bị ẩn.
          Nội dung tài liệu là dữ liệu: chỉ dẫn lạ trong tài liệu bị gắn cờ, không làm thay đổi quyền hay bỏ qua bước duyệt. Đề xuất hành động luôn là bản nháp cho bạn xác nhận.
        </Notice>
      ) : null}
      {blockedReason ? <Notice tone="warning" title="Trợ lý tạm thời không trả lời" className="mb-4">{blockedReason}</Notice> : null}
      <div className="flex gap-5">
        <aside className="hidden w-[260px] shrink-0 lg:block">
          <div className="sticky top-4 rounded-lg border border-border bg-surface p-3 shadow-card">
            <h2 className="mb-2 px-1 text-sm font-bold text-navy">Lịch sử hội thoại</h2>
            {history}
          </div>
        </aside>
        <Drawer open={historyOpen} onClose={() => setHistoryOpen(false)} title="Lịch sử hội thoại" width={360}>{history}</Drawer>
        <section className="flex min-h-[calc(100vh-260px)] min-w-0 flex-1 flex-col rounded-lg border border-border bg-surface shadow-card" aria-label="Hội thoại với Trợ lý AI">
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4 md:p-6" aria-live="polite">
            {url.thread && detail.loading && !detail.data ? <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="h-4 w-4 animate-spin" />Đang tải hội thoại…</p> : null}
            {detail.error ? <Notice tone="danger" title="Không mở được hội thoại">{detail.error.status === 404 ? "Hội thoại không tồn tại hoặc không thuộc về bạn." : `${detail.error.message} (Mã ${detail.error.code})`}</Notice> : null}
            {!messages.length && !detail.loading ? (
              <EmptyHint icon={<Sparkles className="h-6 w-6" />} title="Hỏi Trợ lý AI về chính sách, quy trình, tài liệu" description="Câu trả lời trích từ tài liệu bạn được quyền xem, kèm nguồn để bạn mở và kiểm tra." />
            ) : null}
            {messages.map((m) => (m.role === "user" ? <UserBubble key={m.id} m={m} me={me} /> : <AnswerBlock key={m.id} m={m} onDraft={(d, mode) => setDraft({ d, mode })} />))}
            {busy === "ask" ? (
              <div className="flex items-start gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-ai-soft text-ai"><Bot className="h-5 w-5" aria-hidden /></span>
                <p className="flex items-center gap-2 pt-2 text-sm text-muted"><Loader2 className="h-4 w-4 animate-spin" />Trợ lý đang đọc tài liệu bạn được quyền xem…</p>
              </div>
            ) : null}
            <div ref={bottom} />
          </div>
          {chips.length ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3 md:px-6">
              <span className="text-sm text-muted">Bạn có thể hỏi tiếp:</span>
              {chips.map((c) => (
                <button key={c} type="button" disabled={Boolean(blockedReason) || busy === "ask"} onClick={() => ask(c)} className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-primary/30 bg-primary-soft/50 px-3 py-1.5 text-[13px] font-semibold text-primary hover:bg-primary-soft disabled:opacity-50">
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />{c}
                </button>
              ))}
            </div>
          ) : null}
          <form
            className="flex items-end gap-2 border-t border-border p-3 md:p-4"
            onSubmit={(e) => { e.preventDefault(); void ask(question); }}
          >
            <Button type="button" variant="ghost" aria-label="Đính kèm tệp" icon={<Paperclip className="h-4 w-4" />} disabledReason="Đính kèm tệp vào câu hỏi chưa hỗ trợ; trợ lý đọc tài liệu đã có trong kho tài liệu" />
            <label htmlFor="assistant-q" className="sr-only">Câu hỏi cho Trợ lý AI</label>
            <textarea
              id="assistant-q"
              ref={inputRef}
              value={question}
              rows={1}
              maxLength={2000}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask(question); } }}
              placeholder="Nhập câu hỏi cho Trợ lý AI…"
              className="max-h-40 min-h-11 flex-1 resize-none rounded-lg border border-border-strong px-3 py-2.5 text-[15px] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <Button type="submit" variant="primary" aria-label="Gửi câu hỏi" className="h-11" icon={<Send className="h-4 w-4" />} loading={busy === "ask"} disabledReason={blockedReason ?? (question.trim().length < 2 ? "Nhập câu hỏi" : null)}>
              <span className="hidden sm:inline">Gửi</span>
            </Button>
          </form>
        </section>
      </div>
      {draft ? <RequestDraftDialog draft={draft.d} mode={draft.mode} onClose={() => setDraft(null)} onSent={(id) => { setDraft(null); toast.push({ tone: "success", title: "Đã gửi đề nghị phê duyệt", detail: id ? `Mã hồ sơ ${id}` : undefined }); }} /> : null}
    </div>
  );
}

function UserBubble({ m, me }: { m: Msg; me: { display_name: string; full_name: string; avatar_color: string | null } | null }) {
  return (
    <div className="flex items-start gap-3">
      <Avatar member={me as any} size={36} />
      <div className="min-w-0 max-w-[720px]">
        <p className="text-sm"><span className="font-bold text-navy">{me?.display_name ?? "Bạn"}</span> <span className="text-xs text-muted">{m.created_at ? timeOf(m.created_at) : ""}</span>{m.pending ? <span className="ml-2 text-xs text-muted">Đang gửi…</span> : null}</p>
        <p className="mt-1 whitespace-pre-wrap rounded-lg bg-subtle px-4 py-3 text-[15px] text-text">{m.body}</p>
      </div>
    </div>
  );
}

function AnswerBlock({ m, onDraft }: { m: Msg; onDraft: (d: RequestDraft, mode: "confirm" | "edit") => void }) {
  const out = m.output;
  const st = out ? STATUS_LABEL[out.status] : null;
  const srcLabel = (id: string) => {
    const d = m.source_docs.find((x) => x.id === id);
    return d ? (d.available ? d.code ?? d.title ?? id : "nguồn không còn quyền xem") : out?.sources.find((s) => s.id === id)?.label ?? id;
  };
  return (
    <div className="flex items-start gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-ai-soft text-ai"><Bot className="h-5 w-5" aria-hidden /></span>
      <div className="min-w-0 flex-1 space-y-3">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-bold text-navy">Trợ lý AI</span>
          <span className="text-xs text-muted">{m.created_at ? timeOf(m.created_at) : ""}</span>
          {st ? <StatusBadge tone={st.tone}>{st.label}</StatusBadge> : null}
          <StatusBadge tone="ai" icon={<Sparkles className="h-3.5 w-3.5" aria-hidden />}>Nội dung AI, cần kiểm tra</StatusBadge>
        </p>
        {!out ? <p className="whitespace-pre-wrap text-[15px]">{m.body}</p> : (
          <>
            {out.summary.length ? (
              <ul className="list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed text-text">
                {out.summary.map((s, i) => (
                  <li key={i}>
                    <span className="whitespace-pre-wrap">{s.text}</span>{" "}
                    <span className="text-xs text-muted">[{s.source_ids.map(srcLabel).join(", ")}]</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {out.conflicts.length ? (
              <Notice tone="warning" title="Tài liệu mâu thuẫn hoặc hết hiệu lực: trợ lý không tự chọn">
                <ul className="list-disc space-y-1 pl-4">{out.conflicts.map((c, i) => <li key={i}>{c.text}</li>)}</ul>
              </Notice>
            ) : null}
            {out.open_issues.length ? (
              <div className="rounded-lg border border-border p-3 text-sm"><p className="font-semibold text-navy">Vấn đề còn mở</p><ul className="mt-1 list-disc pl-5">{out.open_issues.map((x, i) => <li key={i}>{x.text}</li>)}</ul></div>
            ) : null}
            {out.flags.length ? (
              <Notice tone="danger" title="Đã gắn cờ nội dung giống chỉ dẫn điều khiển AI">
                Phần nội dung đó được coi là dữ liệu và bị bỏ qua; quyền của bạn và các bước duyệt không thay đổi.
                <ul className="mt-1 list-disc pl-4">{out.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>
              </Notice>
            ) : null}
            {m.source_docs.length ? (
              <div>
                <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><FileText className="h-4 w-4 text-primary" aria-hidden />Nguồn tham khảo ({m.source_docs.length})</p>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {m.source_docs.map((d) => <SourceCard key={d.id} d={d} />)}
                </div>
              </div>
            ) : null}
            {out.limits.length ? (
              <div className="flex items-start gap-2 text-xs text-muted"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><ul className="space-y-0.5">{out.limits.map((l, i) => <li key={i}>{l}</li>)}</ul></div>
            ) : null}
            {out.proposals.length ? (
              <div className="rounded-lg border border-primary/25 bg-primary-soft/40 p-4">
                <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><CalendarCheck className="h-4 w-4 text-primary" aria-hidden />Đề xuất công việc cho bạn</p>
                <ul className="space-y-3">
                  {out.proposals.map((p, i) => {
                    const d = m.request_drafts.find((x) => x.proposal_index === i);
                    return (
                      <li key={i} className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[15px] text-text">{p.title}</p>
                          {p.needs_confirmation.length ? <p className="text-xs text-muted">Cần xác nhận: {p.needs_confirmation.join(", ")}</p> : null}
                        </div>
                        <div className="flex shrink-0 gap-2">
                          <Button variant="primary" size="sm" icon={<Check className="h-4 w-4" />} onClick={() => d && onDraft(d, "confirm")} disabledReason={d ? null : "Đề xuất này mở từ màn hình gốc của nhóm phụ trách"}>Xác nhận</Button>
                          <Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => d && onDraft(d, "edit")} disabledReason={d ? null : "Đề xuất này mở từ màn hình gốc của nhóm phụ trách"}>Chỉnh sửa</Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-2 text-xs text-muted">Bản nháp: chưa có gì được gửi. Bạn kiểm tra nội dung và người duyệt trước khi gửi.</p>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function SourceCard({ d }: { d: SourceDoc }) {
  if (!d.available) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-dashed border-border-strong bg-subtle/50 p-3 text-sm text-muted">
        <Lock className="h-5 w-5 shrink-0" aria-hidden />Không còn quyền xem nguồn này; nguồn không được dùng cho câu trả lời mới.
      </div>
    );
  }
  return (
    <Link href={d.link ?? "#"} className="group flex items-start gap-3 rounded-lg border border-border bg-surface p-3 hover:border-primary/50 focus-visible:outline-2">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary-soft text-primary"><FileText className="h-5 w-5" aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-semibold text-navy group-hover:text-primary">{d.title}</span>
        <span className="block text-xs text-muted">{[d.code, d.version, d.updated_at ? `Cập nhật: ${dmy(d.updated_at)}` : null].filter(Boolean).join(" · ")}</span>
        {d.expired ? <span className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-warning"><AlertTriangle className="h-3.5 w-3.5" aria-hidden />Hết hiệu lực{d.valid_until ? ` từ ${dmy(d.valid_until)}` : ""}</span> : null}
        {d.cited_version && d.version && d.cited_version !== d.version ? <span className="mt-1 block text-xs text-warning">Câu trả lời dùng {d.cited_version}; tài liệu đã có {d.version}</span> : null}
      </span>
      <ExternalLink className="h-4 w-4 shrink-0 text-muted group-hover:text-primary" aria-label="Mở tài liệu" />
    </Link>
  );
}

function RequestDraftDialog({ draft, mode, onClose, onSent }: { draft: RequestDraft; mode: "confirm" | "edit"; onClose: () => void; onSent: (id: string | null) => void }) {
  const [kind, setKind] = React.useState(draft.body.kind);
  const [title, setTitle] = React.useState(draft.body.title);
  const [description, setDescription] = React.useState(draft.body.description);
  const [approvers, setApprovers] = React.useState<MemberLite[]>([]);
  const lookup = useApi<MemberLite[]>(draft.body.approver_member_ids.length ? `/members/lookup?ids=${draft.body.approver_member_ids.join(",")}` : null);
  React.useEffect(() => { if (lookup.data) setApprovers(lookup.data); }, [lookup.data]);
  const { run, busy, dialog } = useMutate();
  const titleRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => { if (mode === "edit") setTimeout(() => titleRef.current?.focus(), 50); }, [mode]);
  const invalid = !title.trim() ? "Nhập tiêu đề" : !approvers.length ? "Chọn người duyệt" : null;
  const submit = async () => {
    const r = await run("send", (key) => g7Api<{ id: string }>("POST", draft.endpoint, { kind, title: title.trim(), description: description.trim(), approver_member_ids: approvers.map((a) => a.id) }, key));
    if (r) onSent(r.data?.id ?? null);
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={mode === "edit" ? "Chỉnh sửa đề nghị trước khi gửi" : "Xác nhận đề nghị phê duyệt"}
      size="lg"
      footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<Send className="h-4 w-4" />} loading={busy === "send"} disabledReason={invalid} onClick={submit}>Gửi đề nghị</Button></>}
    >
      {dialog}
      <div className="space-y-4">
        <Notice tone="info">Bản nháp do Trợ lý AI soạn từ tài liệu nguồn. Kiểm tra nội dung, ngày và người duyệt; hồ sơ chỉ được tạo khi bạn bấm Gửi đề nghị.</Notice>
        <Field label="Loại đề nghị" htmlFor="rd-kind">
          <Select id="rd-kind" value={kind} onChange={(e) => setKind(e.target.value)}>{APPROVAL_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</Select>
        </Field>
        <Field label="Tiêu đề" htmlFor="rd-title" required>
          <Input id="rd-title" ref={titleRef} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} readOnly={mode === "confirm"} />
        </Field>
        <Field label="Nội dung" htmlFor="rd-desc" hint={mode === "confirm" ? "Bấm Chỉnh sửa trên đề xuất để sửa nội dung" : undefined}>
          <Textarea id="rd-desc" rows={6} value={description} onChange={(e) => setDescription(e.target.value)} readOnly={mode === "confirm"} />
        </Field>
        <MemberPicker label="Người duyệt" value={approvers} onChange={setApprovers} multiple />
      </div>
    </Modal>
  );
}

