"use client";
/** M26 · Hỏi AI có dẫn nguồn: câu hỏi → câu trả lời từ nguồn được phép, dẫn nguồn từng khẳng định, phần chưa có căn cứ, mâu thuẫn, phản hồi. */
import * as React from "react";
import Link from "next/link";
import { History, MessageSquarePlus, Send, Sparkles } from "lucide-react";
import { Button, Card, EmptyState, Field, KeyValue, Notice, Select, Textarea } from "@taki/design-system";
import { ANSWER_STATUS } from "@taki/contracts";
import { ApiState, PageHeader } from "@/components/page";
import { DemoDataBadge, StateChip, TimeText } from "@/components/common";
import { AnswerView, FeedbackControls, NoActionNote, type G5Answer, type G5Citation } from "@/components/g5-answer";
import { PlainSource, SourceDrawer } from "@/components/g5-source";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useRealtime, useOnline } from "@/lib/realtime";
import { useSession } from "@/lib/session";

interface ConvItem { id: string; code: string; title: string; agent_id: string | null; updated_at: string; turns: number; last_status: string | null }
interface ConvData { id: string; code: string; title: string; agent: { id: string; name: string } | null; turns: (G5Answer & { created_at: string })[]; revocation_note: string | null }
interface Agent { id: string; name: string; purpose: string; status: string }

const SAMPLES = ["Lead thiếu thông tin thì làm gì?", "SLA nhận lead chính xác là bao nhiêu phút?", "Có được nêu tên khách hàng trong bài truyền thông không?"];

export default function AskPage() {
  const { session } = useSession();
  const online = useOnline();
  const [url, setUrl] = useUrlState({ conv: "" });
  const [question, setQuestion] = React.useState("");
  const [agentId, setAgentId] = React.useState("");
  const [fresh, setFresh] = React.useState<Record<string, G5Answer>>({});
  const [active, setActive] = React.useState<G5Citation | null>(null);
  const [drawer, setDrawer] = React.useState<string | null>(null);
  const conv = useApi<ConvData>(url.conv ? `/conversations/${encodeURIComponent(url.conv)}` : null);
  const convs = useApi<ConvItem[]>("/conversations");
  const agents = useApi<Agent[]>("/agents");
  useRealtime(["answer.updated"], () => convs.reload());
  const ask = useAction(async (key, q: string) => api.post<G5Answer>("/answers", { question: q, scope: {}, conversation_id: url.conv || null, agent_id: url.conv ? null : agentId || null, channel: "web" }, key));
  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = question.trim();
    if (q.length < 3) return;
    const r = await ask.run(q);
    if (!r) return;
    setFresh((m) => ({ ...m, [r.data.answer_id]: r.data }));
    setActive(r.data.citations.find((c) => !c.blocked) ?? null);
    setQuestion("");
    if (url.conv !== r.data.conversation_id) setUrl({ conv: r.data.conversation_id ?? null });
    else conv.reload();
    convs.reload();
  };
  const turns: G5Answer[] = (conv.data?.turns ?? []).map((t) => ({ ...t, ...(fresh[t.answer_id] && !t.masked ? { warnings: fresh[t.answer_id].warnings, conflict: fresh[t.answer_id].conflict, related_gap: fresh[t.answer_id].related_gap, blocked_action: fresh[t.answer_id].blocked_action, dropped_context: fresh[t.answer_id].dropped_context, revocation_note: fresh[t.answer_id].revocation_note } : {}) }));
  const last = turns[turns.length - 1] ?? null;
  const cur = active ?? last?.citations.find((c) => !c.blocked) ?? null;
  const curIdx = cur && last ? Math.max(0, last.citations.findIndex((c) => c.anchor_id === cur.anchor_id)) : 0;
  const disabledAsk = !online ? "Mất kết nối mạng: không gửi câu hỏi khi ngoại tuyến" : question.trim().length < 3 ? "Nhập câu hỏi (tối thiểu 3 ký tự)" : undefined;
  return (
    <div>
      <PageHeader
        code="M26"
        title="Hỏi AI có dẫn nguồn"
        subtitle="Câu hỏi · Theo quyền được cấp"
        badges={<DemoDataBadge show={Boolean(session?.current?.tenant.is_demo)} />}
        actions={<Button variant="primary" className="w-full md:w-auto" onClick={() => cur && setDrawer(cur.anchor_id)} disabledReason={cur ? undefined : "Chưa có nguồn trả lời để mở"}>Mở nguồn trả lời</Button>}
      />
      {!online ? <Notice tone="warning" title="Đang ngoại tuyến" className="mb-4">Không gửi câu hỏi và không lưu câu trả lời trên máy khi mất mạng.</Notice> : null}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-5">
          <Card title="Hỏi trên tri thức được phép sử dụng" subtitle="AI chỉ trả lời từ nguồn hiện hành bạn có quyền; thiếu căn cứ sẽ nói rõ là chưa có thông tin" icon={<Sparkles className="h-5 w-5" />}
            actions={url.conv ? <Button size="sm" icon={<MessageSquarePlus className="h-4 w-4" />} onClick={() => { setUrl({ conv: null }); setActive(null); }}>Hội thoại mới</Button> : undefined}>
            {url.conv ? (
              <ApiState state={conv}>
                {(d) => (
                  <div className="space-y-6">
                    <p className="text-xs text-muted">{d.code}{d.agent ? ` · hỏi qua ${d.agent.name} (quyền của bạn ∩ agent)` : ""}</p>
                    {d.turns.length === 0 ? <EmptyState title="Hội thoại chưa có câu hỏi" /> : null}
                    {turns.map((t) => (
                      <article key={t.answer_id} className="space-y-3 border-b border-border pb-6 last:border-b-0 last:pb-0">
                        <div className="rounded-lg bg-primary-soft px-5 py-4 text-lg font-bold text-navy">{t.question}</div>
                        <h3 className="text-base font-bold text-navy">Hướng xử lý theo nguồn</h3>
                        <AnswerView a={t} onOpenCitation={(c) => setActive(c)} activeAnchor={cur?.anchor_id} />
                        <FeedbackControls answer={t} onDone={() => conv.reload()} />
                      </article>
                    ))}
                  </div>
                )}
              </ApiState>
            ) : (
              <EmptyState title="Đặt câu hỏi về quy trình, chính sách hoặc DNA" description="Câu trả lời trích nguyên văn nguồn, ghi rõ tài liệu, phiên bản, đoạn và phần chưa có căn cứ." />
            )}
            <form onSubmit={submit} className="mt-6 space-y-3 border-t border-border pt-5">
              {!url.conv ? (
                <Field label="Hỏi qua agent (tuỳ chọn)" htmlFor="ask-agent" hint="Khi hỏi qua agent, quyền = quyền của bạn ∩ phạm vi agent">
                  <Select id="ask-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                    <option value="">Hỏi trực tiếp theo quyền của tôi</option>
                    {(agents.data ?? []).filter((a) => a.status === "active").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </Select>
                </Field>
              ) : null}
              <Field label={url.conv ? "Hỏi tiếp trong hội thoại này" : "Câu hỏi"} htmlFor="ask-q" hint="Trước mỗi lượt mới, nguồn của các lượt trước được kiểm lại quyền và thu hồi">
                <Textarea id="ask-q" rows={3} value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(); }} placeholder="Ví dụ: Lead thiếu thông tin thì làm gì?" />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" variant="primary" icon={<Send className="h-4 w-4" />} loading={ask.pending} disabledReason={disabledAsk}>Hỏi</Button>
                {!url.conv ? SAMPLES.map((s) => <button key={s} type="button" onClick={() => setQuestion(s)} className="min-h-9 max-w-full rounded-md px-2.5 py-1.5 text-left text-sm font-semibold text-navy hover:bg-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">{s}</button>) : null}
              </div>
            </form>
          </Card>
        </div>
        <div className="min-w-0 space-y-5">
          <Card title="Nguồn trả lời">
            {cur && last ? (
              <div className="space-y-4">
                <p className="text-lg font-bold text-navy">[{curIdx + 1}] {cur.title}</p>
                <KeyValue items={[
                  { label: "Phiên bản", value: `${cur.version_label} · ${cur.stale ? "không còn hiện hành" : "hiện hành"}` },
                  { label: "Đoạn", value: cur.locator ?? cur.section },
                  { label: "Phạm vi", value: cur.applies_to ?? "Chưa có dữ liệu" },
                  { label: "Tình trạng", value: cur.reason_label ?? "Có quyền xem" },
                  { label: "Hiệu lực từ", value: <TimeText iso={cur.effective_from} /> }
                ]} />
                {cur.excerpt ? <div><p className="mb-1 text-xs font-semibold uppercase text-muted">Đoạn dẫn</p><PlainSource text={cur.excerpt} className="whitespace-pre-wrap rounded-lg border border-border bg-subtle/60 p-3 text-sm leading-relaxed" /></div> : null}
                <Button variant="secondary" className="w-full" onClick={() => setDrawer(cur.anchor_id)}>Mở nguồn trả lời</Button>
                {last.citations.length > 1 ? <p className="text-xs text-muted">Câu trả lời có {last.citations.length} nguồn; bấm nhãn [n] cạnh khẳng định để xem từng nguồn.</p> : null}
              </div>
            ) : (
              <p className="text-sm text-muted">Chưa có nguồn. Nguồn của câu trả lời sẽ hiện ở đây kèm phiên bản, đoạn và phạm vi.</p>
            )}
            <div className="mt-5"><NoActionNote /></div>
          </Card>
          <Card title="Hội thoại gần đây" icon={<History className="h-5 w-5" />} bodyClassName="p-0">
            <ApiState state={convs} skeletonRows={3}>
              {(list) => list.length ? (
                <ul className="divide-y divide-border">
                  {list.slice(0, 8).map((c) => (
                    <li key={c.id}>
                      <Link href={`/ask?conv=${c.id}`} onClick={(e) => { e.preventDefault(); setActive(null); setUrl({ conv: c.id }); }} className="flex min-h-12 flex-col gap-0.5 px-5 py-3 hover:bg-subtle" aria-current={url.conv === c.id ? "page" : undefined}>
                        <span className="truncate text-sm font-semibold text-navy">{c.title}</span>
                        <span className="flex flex-wrap items-center gap-2 text-xs text-muted">{c.code} · {c.turns} lượt · <TimeText iso={c.updated_at} />{c.last_status ? <StateChip map={ANSWER_STATUS} value={c.last_status} /> : null}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : <p className="px-5 py-4 text-sm text-muted">Chưa có hội thoại.</p>}
            </ApiState>
          </Card>
        </div>
      </div>
      <SourceDrawer anchorId={drawer} onClose={() => setDrawer(null)} />
    </div>
  );
}
