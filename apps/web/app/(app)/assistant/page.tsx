"use client";
/**
 * M29 Trợ lý AI Sales (máy tính) và M40 Mobile trợ lý AI (<768px).
 * Hỏi đáp có nguồn CRM + thời điểm + phạm vi; danh sách ưu tiên có lý do; bản nháp hành động chờ người xác nhận.
 * AI chỉ dùng bản ghi người hỏi có quyền tại lúc hỏi; chỉ dẫn trong tin khách không thay quyền công cụ; chưa xác nhận thì chưa thực thi.
 * Đọc ?context=customer:<id>|opportunity:<id>|lead:<id> (nút "Hỏi AI về khách này" ở màn khác). Mất mạng: giữ câu hỏi nháp.
 */
import * as React from "react";
import Link from "next/link";
import { History, MessageSquarePlus, Send, Sparkles, WifiOff, X } from "lucide-react";
import { Button, Card, EmptyState, Notice, Select, Textarea, cn } from "@taki/design-system";
import type { AiOutput } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { AiAnswer, DraftsPanel, type DraftView } from "@/components/g7-ai";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useOnline, useRealtime } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { dmy, timeOf } from "@/lib/format";

interface Meta {
  suggestions: string[];
  context: { type: string; id: string; label: string } | null;
  scope: { scope: string; member: string; description: string };
  ai: { available: boolean; reason: string | null; model: string; agent_version: string | null; budget_month: { limit_vnd: string; spent_vnd: string } | null };
  can_confirm: { task: boolean; message: boolean };
}
interface ThreadRow { id: string; title: string; updated_at: string; messages: number; context_type: string | null }
interface Msg { id: string; role: "user" | "assistant"; content?: string; output?: AiOutput | null; created_at: string; drafts?: DraftView[] }
interface ThreadDetail { thread: { id: string; title: string; context_type: string | null; context_id: string | null }; messages: Msg[] }

const DRAFT_KEY = "taki_crm_draft:assistant";

function useIsMobile() {
  const [m, setM] = React.useState(false);
  React.useEffect(() => {
    const q = window.matchMedia("(max-width: 767px)");
    const f = () => setM(q.matches);
    f();
    q.addEventListener("change", f);
    return () => q.removeEventListener("change", f);
  }, []);
  return m;
}

function longDate(iso: string | undefined): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
}

export default function AssistantPage() {
  const { session, can } = useSession();
  const mobile = useIsMobile();
  const online = useOnline();
  const [url, setUrl] = useUrlState({ thread: "", context: "" });
  const meta = useApi<Meta>(`/assistant/meta${qs({ context: url.context })}`);
  const threads = useApi<ThreadRow[]>("/assistant/threads");
  const detail = useApi<ThreadDetail>(url.thread ? `/assistant/threads/${url.thread}` : null);
  const drafts = useApi<DraftView[]>("/ai/drafts?status=draft");
  const [question, setQuestion] = React.useState("");
  const [unsaved, setUnsaved] = React.useState(false);
  const endRef = React.useRef<HTMLDivElement>(null);
  useRealtime(["ai.run_updated", "activity.updated", "inbox.updated"], () => drafts.reload());

  React.useEffect(() => {
    try {
      const v = window.localStorage.getItem(DRAFT_KEY);
      if (v) { setQuestion(v); setUnsaved(true); }
    } catch { /* trình duyệt chặn lưu cục bộ */ }
  }, []);
  const keep = (v: string) => {
    setQuestion(v);
    try {
      if (v) window.localStorage.setItem(DRAFT_KEY, v);
      else window.localStorage.removeItem(DRAFT_KEY);
      setUnsaved(Boolean(v));
    } catch { /* bỏ qua */ }
  };

  const ctxParam = meta.data?.context ? { type: meta.data.context.type, id: meta.data.context.id } : null;
  const ask = useAction(async (key: string, q: string) => {
    const r = await api.post<{ thread_id: string }>("/assistant/ask", { question: q, thread_id: url.thread || null, context: url.thread ? null : ctxParam }, key);
    keep("");
    if (r.data.thread_id !== url.thread) setUrl({ thread: r.data.thread_id });
    else detail.reload();
    threads.reload();
    drafts.reload();
    return r.data;
  });
  React.useEffect(() => { endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [detail.data?.messages.length]);

  const send = (q?: string) => {
    const text = (q ?? question).trim();
    if (!text || !online) return;
    void ask.run(text);
  };
  const ctaQuestion = meta.data?.context ? `Soạn follow-up cho ${meta.data.context.label.split(" · ")[0]}` : "Hôm nay nên ưu tiên cơ hội nào?";
  const aiOff = meta.data && !meta.data.ai.available ? meta.data.ai.reason ?? "Trợ lý AI chưa sẵn sàng" : null;
  const sendBlocked = !online ? "Mất mạng: câu hỏi được giữ ở máy, gửi khi có mạng" : aiOff ?? (!question.trim() ? "Nhập câu hỏi" : null);
  const scopeText = meta.data ? `Phạm vi: ${meta.data.scope.description} của ${meta.data.scope.member}.` : null;

  const chat = (
    <Card
      title={mobile ? undefined : "Trợ lý AI Sales"}
      actions={mobile ? undefined : (
        <div className="flex items-center gap-2">
          <label htmlFor="g7-thread" className="sr-only">Hội thoại</label>
          <Select id="g7-thread" value={url.thread} onChange={(e) => setUrl({ thread: e.target.value || null })} className="h-9 max-w-[260px]">
            <option value="">Hội thoại mới</option>
            {(threads.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </Select>
          <Button size="sm" variant="ghost" icon={<MessageSquarePlus className="h-4 w-4" />} onClick={() => setUrl({ thread: null })} aria-label="Hội thoại mới">Mới</Button>
        </div>
      )}
      className={cn(mobile && "border-0 bg-transparent shadow-none")}
      bodyClassName={cn(mobile ? "p-0" : "p-5")}
    >
      {meta.data?.context ? (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-subtle px-3 py-2 text-sm">
          <span className="text-muted">Ngữ cảnh:</span>
          <span className="font-semibold text-navy">{meta.data.context.label}</span>
          <button type="button" aria-label="Bỏ ngữ cảnh" className="ml-auto rounded p-1 hover:bg-white" onClick={() => setUrl({ context: null })}><X className="h-4 w-4" /></button>
        </div>
      ) : url.context && meta.data && !meta.data.context ? (
        <Notice tone="warning" className="mb-3">Không tìm thấy bản ghi ngữ cảnh trong phạm vi bạn được xem. AI chỉ trả lời trên dữ liệu bạn có quyền.</Notice>
      ) : null}
      {aiOff ? <Notice tone="warning" title="Trợ lý AI chưa sẵn sàng" className="mb-3">{aiOff}</Notice> : null}
      <div className="space-y-4" aria-live="polite">
        {url.thread ? (
          <ApiState state={detail} skeletonRows={4}>
            {(d) => (
              <>
                {d.messages.map((m) =>
                  m.role === "user" ? (
                    <div key={m.id} className="flex justify-end">
                      <p className={cn("max-w-[85%] whitespace-pre-line rounded-2xl bg-primary px-4 py-3 text-white", mobile ? "text-[17px]" : "text-[15px]")}>{m.content}</p>
                    </div>
                  ) : m.output ? (
                    <div key={m.id}>
                      <AiAnswer output={m.output} asOf={m.created_at} scopeText={scopeText} mobile={mobile} />
                    </div>
                  ) : (
                    <p key={m.id} className="text-sm text-muted">Nội dung trả lời không còn hiển thị được.</p>
                  )
                )}
              </>
            )}
          </ApiState>
        ) : (
          <div>
            <EmptyState icon={<Sparkles className="h-6 w-6" />} title="Hỏi về khách hàng, cơ hội hoặc việc cần làm" description="AI chỉ dùng bản ghi bạn được phép xem, ghi rõ nguồn và thời điểm; đề xuất là bản nháp chờ bạn xác nhận." />
            <div className="mt-2 flex flex-wrap justify-center gap-2">
              {(meta.data?.suggestions ?? []).map((s) => (
                <button key={s} type="button" disabled={Boolean(sendBlocked && sendBlocked !== "Nhập câu hỏi")} onClick={() => send(s)} className="min-h-11 rounded-full border border-border bg-surface px-3.5 py-2 text-sm text-navy hover:border-primary hover:text-primary disabled:opacity-50">{s}</button>
              ))}
            </div>
          </div>
        )}
        {ask.pending ? <p className="text-sm text-muted">Đang đọc dữ liệu trong phạm vi quyền của bạn…</p> : null}
        <div ref={endRef} />
      </div>
      <form className="mt-5" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label htmlFor="g7-question" className="sr-only">Câu hỏi cho Trợ lý AI</label>
        <div className="flex items-end gap-2">
          <Textarea id="g7-question" rows={mobile ? 2 : 2} value={question} maxLength={1000} placeholder="Hỏi về khách hàng, cơ hội hoặc bước tiếp…" onChange={(e) => keep(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} className={cn("min-h-12", mobile && "text-[16px]")} />
          <Button type="submit" variant="primary" size="lg" icon={<Send className="h-4 w-4" />} loading={ask.pending} disabledReason={sendBlocked} aria-label="Gửi câu hỏi">{mobile ? null : "Hỏi"}</Button>
        </div>
        <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted">
          {!online ? <span className="inline-flex items-center gap-1 text-warning"><WifiOff className="h-3.5 w-3.5" aria-hidden />Mất mạng</span> : null}
          {unsaved && question ? <span>Câu hỏi chưa gửi được giữ trên máy này (chưa lưu lên hệ thống)</span> : null}
          {meta.data?.ai.agent_version ? <span>Phiên bản Trợ lý {meta.data.ai.agent_version} · quy tắc tất định, không gọi mạng</span> : null}
        </p>
      </form>
    </Card>
  );

  const draftsCard = (
    <Card title={mobile ? "Bản nháp công việc" : "Xem trước hành động"} subtitle={mobile ? undefined : "Bản nháp do AI soạn, chưa thực hiện"}>
      <ApiState state={drafts} skeletonRows={3}>
        {(list) => <DraftsPanel drafts={list} onChanged={() => { drafts.reload(); if (url.thread) detail.reload(); }} mobile={mobile} canTask={meta.data?.can_confirm.task ?? false} canMessage={meta.data?.can_confirm.message ?? false} />}
      </ApiState>
    </Card>
  );

  if (!can("ai.use")) {
    return (
      <div className="mx-auto max-w-[1400px]">
        <PageHeader code="M29" title="Trợ lý AI Sales" subtitle="Hỏi đáp · Theo quyền và phạm vi được cấp" />
        <Notice tone="warning" title="Bạn chưa được cấp quyền dùng Trợ lý AI">Quyền đọc nội dung khách hàng qua AI phải được cấp riêng theo vai trò.</Notice>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        code={mobile ? "M40 · SALES DI ĐỘNG" : "M29"}
        title={mobile ? "Trợ lý AI" : "Trợ lý AI Sales"}
        subtitle={mobile ? longDate(session?.now) : "Hỏi đáp · Theo quyền và phạm vi được cấp"}
        actions={mobile ? undefined : (
          <Button variant="primary" size="lg" icon={<Sparkles className="h-4 w-4" />} loading={ask.pending} disabledReason={!online ? "Mất mạng" : aiOff} onClick={() => send(ctaQuestion)}>Tạo bản nháp hành động</Button>
        )}
      />
      {mobile ? (
        <div className="space-y-4">
          {chat}
          {detail.data?.messages.length ? (
            <p className="flex flex-wrap gap-2 text-sm">
              {(detail.data.messages.filter((m) => m.output).slice(-1)[0]?.output?.sources ?? []).slice(0, 3).map((s) => (
                <Link key={s.record_id} href={s.link ?? "#"} className="rounded-lg bg-primary-soft px-3 py-2 font-semibold text-primary">{s.label.split(" · ")[0]}</Link>
              ))}
              {detail.data.messages.length ? <span className="rounded-lg bg-subtle px-3 py-2 font-semibold text-muted">{timeOf(detail.data.messages[detail.data.messages.length - 1].created_at)}</span> : null}
            </p>
          ) : null}
          {draftsCard}
          {(threads.data ?? []).length ? (
            <details className="rounded-lg border border-border bg-surface p-3">
              <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-[16px] font-semibold text-navy"><History className="h-4 w-4" aria-hidden />Hội thoại trước</summary>
              <ul className="mt-2 divide-y divide-border">
                {(threads.data ?? []).map((t) => (
                  <li key={t.id}><button type="button" className="flex min-h-11 w-full items-center justify-between gap-2 py-2 text-left text-[15px]" onClick={() => setUrl({ thread: t.id })}><span className="truncate">{t.title}</span><span className="shrink-0 text-xs text-muted">{dmy(t.updated_at)}</span></button></li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_420px]">
          {chat}
          <div className="space-y-5">
            {draftsCard}
            {meta.data?.ai.budget_month ? (
              <p className="px-1 text-xs text-muted">Chi phí AI tháng này được theo dõi theo hạn mức doanh nghiệp; mỗi lần hỏi lưu lịch sử chạy, nguồn và chi phí.</p>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
