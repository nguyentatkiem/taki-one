"use client";
/** M37 · Hỏi AI trên di động: giữ dẫn nguồn và cảnh báo thiếu dữ liệu; khẳng định là câu nguồn đầy đủ (không rút gọn mất điều kiện áp dụng). */
import * as React from "react";
import { Send } from "lucide-react";
import { Button, Card, EmptyState, Field, Notice, Textarea } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { AnswerView, FeedbackControls, NoActionNote, type G5Answer, type G5Citation } from "@/components/g5-answer";
import { SourceDrawer } from "@/components/g5-source";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useOnline } from "@/lib/realtime";

interface ConvData { id: string; code: string; turns: G5Answer[]; revocation_note: string | null }

export default function MobileAskPage() {
  const online = useOnline();
  const [url, setUrl] = useUrlState({ conv: "" });
  const [question, setQuestion] = React.useState("");
  const [drawer, setDrawer] = React.useState<string | null>(null);
  const [fresh, setFresh] = React.useState<Record<string, G5Answer>>({});
  const conv = useApi<ConvData>(url.conv ? `/conversations/${encodeURIComponent(url.conv)}` : null);
  const ask = useAction(async (key, q: string) => api.post<G5Answer>("/answers", { question: q, scope: {}, conversation_id: url.conv || null, channel: "mobile" }, key));
  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = question.trim();
    if (q.length < 3) return;
    const r = await ask.run(q);
    if (!r) return;
    setFresh((m) => ({ ...m, [r.data.answer_id]: r.data }));
    setQuestion("");
    if (url.conv !== r.data.conversation_id) setUrl({ conv: r.data.conversation_id ?? null });
    else conv.reload();
  };
  const turns = (conv.data?.turns ?? []).map((t) => (fresh[t.answer_id] && !t.masked ? { ...t, warnings: fresh[t.answer_id].warnings, related_gap: fresh[t.answer_id].related_gap, blocked_action: fresh[t.answer_id].blocked_action, dropped_context: fresh[t.answer_id].dropped_context, revocation_note: fresh[t.answer_id].revocation_note } : t));
  const last = turns[turns.length - 1];
  const firstSource: G5Citation | undefined = last?.citations.find((c) => !c.blocked);
  return (
    <div className="mx-auto max-w-md">
      <PageHeader code="M37" title="Hỏi AI trên di động" subtitle="Nguồn rõ · Phiên bản đúng · Đúng quyền" />
      {!online ? <Notice tone="warning" title="Đang ngoại tuyến" className="mb-4">Không gửi câu hỏi khi mất mạng; câu hỏi không được xếp hàng gửi lại tự động.</Notice> : null}
      {url.conv ? (
        <ApiState state={conv} skeletonRows={4}>
          {() => (
            <div className="space-y-4">
              {turns.map((t) => (
                <Card key={t.answer_id} title="Câu trả lời có nguồn">
                  <div className="space-y-4">
                    <div className="rounded-lg bg-primary-soft px-4 py-4 text-base font-bold text-navy">{t.question}</div>
                    <AnswerView a={t} mobile onOpenCitation={(c) => setDrawer(c.anchor_id)} />
                    <FeedbackControls answer={t} mobile onDone={() => conv.reload()} />
                  </div>
                </Card>
              ))}
              <NoActionNote />
            </div>
          )}
        </ApiState>
      ) : (
        <EmptyState title="Hỏi về quy trình, chính sách hoặc DNA" description="Câu trả lời trích nguyên văn nguồn được phép và nói rõ phần chưa có căn cứ." />
      )}
      <form onSubmit={submit} className="mt-5 space-y-3">
        <Field label={url.conv ? "Hỏi tiếp" : "Câu hỏi"} htmlFor="m-ask-q">
          <Textarea id="m-ask-q" rows={3} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ví dụ: Lead thiếu thông tin thì làm gì?" className="text-base" />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" icon={<Send className="h-4 w-4" />} loading={ask.pending} disabledReason={!online ? "Đang ngoại tuyến" : question.trim().length < 3 ? "Nhập câu hỏi (tối thiểu 3 ký tự)" : undefined}>Hỏi</Button>
        {url.conv ? <Button size="lg" className="w-full" onClick={() => setUrl({ conv: null })}>Hội thoại mới</Button> : null}
      </form>
      <div className="mt-4">
        <Button variant="primary" size="lg" className="w-full" onClick={() => firstSource && setDrawer(firstSource.anchor_id)} disabledReason={firstSource ? undefined : "Chưa có nguồn để xem"}>Xem nguồn</Button>
      </div>
      <SourceDrawer anchorId={drawer} onClose={() => setDrawer(null)} />
    </div>
  );
}
