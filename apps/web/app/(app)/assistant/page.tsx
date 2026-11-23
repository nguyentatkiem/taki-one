"use client";
/**
 * M30 Trợ lý AI giao dịch: câu hỏi, chọn agent, nguồn có thời điểm, phần chưa biết, bản nháp, người xác nhận.
 * "Tạo đề xuất xử lý" chỉ MỞ màn nghiệp vụ tương ứng để người có quyền tự làm; AI không tự xác nhận tiền, ký thay, duyệt/hoàn,
 * sửa người thụ hưởng, cấp quyền, xuất hàng loạt hay gửi khách. Cờ cảnh báo chỉ dẫn lạ; hạn mức lượt; nút dừng AI cho người có quyền.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { Ban, Bookmark, OctagonPause, Play, Send, Sparkles } from "lucide-react";
import { Button, Card, ConfirmDialog, Field, KeyValue, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, PageHeader } from "@/components/page";
import { EmptyHint, NoteBox, PersonLabel, TimeText, useOfflineDraft, type MemberLite } from "@/components/common";
import { AiOutputView, ProposalCard, SourceList, proposalScreen, type AiOutput } from "@/components/g6-ui";
import { api, useAction, useApi } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { dmy, timeOf } from "@/lib/format";

interface Agent { id: string; key: string; name: string; owner: MemberLite | null; prompt_version: string; model: string; sources: string[]; tools: string[]; triggers: string[]; quota_runs_per_day: number; money_limit: string | null; output_schema: string; stop_conditions: string[]; status: string; runs_today: number; frozen: { reason: string; id: string } | null }
interface AgentsData { ai_enabled: boolean; tenant_frozen: { reason: string; id: string } | null; quota: { used: number; limit: number; remaining: number }; can_stop: boolean; can_use: boolean; agents: Agent[]; freezes: { id: string; scope_type: string; scope_id: string | null; reason: string; frozen_at: string; frozen_by: MemberLite | null }[]; forbidden_actions: string[] }
interface RunResult { run_id: string; agent_key: string; agent_name: string; output: AiOutput; tool_calls: { tool: string; ok: boolean; note?: string }[]; allowed_tools: string[]; cost_vnd: number; replayed: boolean; as_of: string; computed_at?: string; quota: { used: number; limit: number; remaining: number } }
interface RunRow { id: string; agent_key: string; agent_name: string; question: string | null; status: string; flags: string[]; user_decision: string | null; created_at: string; finding_count: number | null; output: AiOutput | null; output_hidden_reason: string | null; requested_by: MemberLite | null }

const SUGGESTIONS: { agent: string; q: string }[] = [
  { agent: "assistant", q: "Vì sao DH-201 còn phải thu 30 triệu?" },
  { agent: "collections", q: "Ưu tiên thu nợ hôm nay" },
  { agent: "reconcile_suggest", q: "TX-005 có thể phân bổ vào đơn nào?" },
  { agent: "contract_compare", q: "So sánh HD-204 với mẫu đã duyệt" },
  { agent: "handoff_check", q: "DH-202 đã đủ điều kiện bàn giao chưa?" },
  { agent: "order_check", q: "Kiểm tra các đơn nháp" }
];

export default function AssistantPage() {
  const router = useRouter();
  const toast = useToast();
  const agents = useApi<AgentsData>("/ai/agents");
  const history = useApi<RunRow[]>("/agent-runs?limit=10");
  const [agentKey, setAgentKey] = React.useState("assistant");
  const [question, setQuestion, clearQuestion] = useOfflineDraft("assistant:question", "");
  const [context, setContext] = React.useState("");
  const [result, setResult] = React.useState<RunResult | null>(null);
  const [asked, setAsked] = React.useState<string | null>(null);
  const [freeze, setFreeze] = React.useState<null | { scope: "tenant" | "agent"; agent_key?: string }>(null);
  const [unfreeze, setUnfreeze] = React.useState<string | null>(null);
  useRealtime(["ai.run_updated", "resync"], () => {
    agents.reload();
    history.reload();
  });
  const run = useAction(async (key: string) => api.post<RunResult>("/agent-runs", { agent_key: agentKey, question: question.trim() || undefined, context_text: context.trim() || undefined }, key));
  const decide = useAction(async (key: string, decision: "kept" | "discarded") => api.post(`/agent-runs/${result!.run_id}/decision`, { decision }, key));
  const doFreeze = useAction(async (key: string, reason: string) => api.post("/automation/freeze", { scope: freeze!.scope, agent_key: freeze!.agent_key, reason }, key));
  const doUnfreeze = useAction(async (key: string, reason: string) => api.post("/automation/unfreeze", { freeze_id: unfreeze, reason }, key));
  const ask = async () => {
    setAsked(question.trim() || "(không có câu hỏi, agent dùng phạm vi mặc định)");
    const r = await run.run();
    if (r) {
      setResult(r.data);
      history.reload();
      agents.reload();
    }
  };
  const current = agents.data?.agents.find((a) => a.key === agentKey) ?? null;
  const firstProposal = result?.output.proposals[0];
  const blocked = !agents.data ? "Đang tải" : !agents.data.can_use ? "Bạn không có quyền dùng AI" : !agents.data.ai_enabled ? "AI đang tắt ở cấp doanh nghiệp" : agents.data.tenant_frozen ? `AI đang dừng: ${agents.data.tenant_frozen.reason}` : current?.frozen ? `Agent đang dừng: ${current.frozen.reason}` : agents.data.quota.remaining <= 0 ? "Đã dùng hết lượt AI hôm nay" : null;
  return (
    <>
      <PageHeader code="M30" title="Trợ lý AI giao dịch" subtitle="Câu hỏi · Phạm vi được cấp quyền" actions={<Button variant="primary" size="lg" className="w-full md:w-auto md:min-w-[260px]" icon={<Sparkles className="h-4 w-4" />} disabledReason={firstProposal ? null : "Chưa có bản nháp đề xuất; hỏi AI trước"} onClick={() => firstProposal && router.push(proposalScreen(firstProposal).href)}>Tạo đề xuất xử lý</Button>} />
      <ApiState state={agents}>
        {(ad) => (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.6fr_1fr]">
            <div className="space-y-5">
              <Card title="Trợ lý giao dịch có nguồn" subtitle={`Còn ${ad.quota.remaining}/${ad.quota.limit} lượt hôm nay`}>
                {ad.tenant_frozen ? <Notice tone="danger" title="AI/tự động hoá đang dừng" className="mb-4">{ad.tenant_frozen.reason}</Notice> : null}
                <div className="grid grid-cols-1 gap-3 md:grid-cols-[240px_1fr]">
                  <Field label="Agent" htmlFor="ai-agent">
                    <Select id="ai-agent" value={agentKey} onChange={(e) => setAgentKey(e.target.value)}>
                      {ad.agents.map((a) => <option key={a.key} value={a.key}>{a.name}{a.frozen ? " (đang dừng)" : ""}</option>)}
                    </Select>
                  </Field>
                  <Field label="Câu hỏi" htmlFor="ai-q" hint="Nêu mã DH-, HD-, TX-, RF- để AI đọc đúng hồ sơ trong quyền của bạn.">
                    <Textarea id="ai-q" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ví dụ: Vì sao DH-201 còn phải thu 30 triệu?" />
                  </Field>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button key={s.q} type="button" onClick={() => { setAgentKey(s.agent); setQuestion(s.q); }} className="min-h-[36px] rounded-full border border-border bg-surface px-3 text-sm text-navy hover:border-primary">{s.q}</button>
                  ))}
                </div>
                <details className="mt-3">
                  <summary className="cursor-pointer text-sm font-semibold text-navy">Thêm nội dung khách/tài liệu để AI đọc (dữ liệu không tin cậy)</summary>
                  <Field label="Nội dung dán vào" htmlFor="ai-ctx" hint="Email, ghi chú khách, đoạn hợp đồng... Chỉ dẫn trong nội dung này bị gắn cờ, không được làm theo." className="mt-2">
                    <Textarea id="ai-ctx" rows={4} value={context} onChange={(e) => setContext(e.target.value)} maxLength={4000} />
                  </Field>
                </details>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={run.pending} disabledReason={blocked} onClick={ask}>Hỏi AI</Button>
                  {question ? <Button variant="ghost" onClick={clearQuestion}>Xoá câu hỏi</Button> : null}
                </div>
                {asked ? (
                  <div className="mt-5 rounded-lg bg-primary-soft px-5 py-4">
                    <p className="text-lg font-bold text-navy md:text-xl">{asked}</p>
                  </div>
                ) : null}
                {result ? (
                  <div className="mt-5 space-y-5">
                    <AiOutputView output={result.output} onOpenSource={(s) => s.link && router.push(s.link)} />
                    {result.output.proposals.length ? (
                      <section aria-label="Bản nháp đề xuất">
                        <h3 className="mb-2 text-base font-bold text-navy">Đề xuất (bản nháp, người có quyền tự thực hiện)</h3>
                        <ul className="space-y-3">{result.output.proposals.map((p, i) => <ProposalCard key={i} p={p} canAct />)}</ul>
                      </section>
                    ) : null}
                    <NoteBox>Bản nháp đề xuất. AI chưa gửi nhắc, chưa sửa số tiền hoặc trạng thái. Công cụ đã gọi (chỉ đọc): {result.tool_calls.map((t) => t.tool).join(", ") || "không có"}.</NoteBox>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button icon={<Bookmark className="h-4 w-4" />} loading={decide.pending} onClick={async () => { if (await decide.run("kept")) toast.push({ tone: "success", title: "Đã giữ kết quả làm ghi chú" }); history.reload(); }}>Giữ làm ghi chú</Button>
                      <Button variant="ghost" icon={<Ban className="h-4 w-4" />} loading={decide.pending} onClick={async () => { if (await decide.run("discarded")) toast.push({ tone: "info", title: "Đã bỏ qua kết quả" }); history.reload(); }}>Bỏ qua</Button>
                      <span className="text-xs text-muted">Chi phí ước tính {result.cost_vnd} đ · dữ liệu đến ngày {dmy(result.as_of)}{result.replayed ? " · kết quả lặp lại theo khoá chống lặp" : ""}</span>
                    </div>
                  </div>
                ) : !asked ? (
                  <div className="mt-5"><EmptyHint icon={<Sparkles className="h-5 w-5" />} title="Hỏi về đơn, hợp đồng, khoản thu trong quyền của bạn" description="Mọi câu trả lời có nguồn và thời điểm; phần chưa biết được nêu rõ." /></div>
                ) : null}
              </Card>
              <Card title="Lịch sử của tôi">
                <ApiState state={history}>
                  {(h) => h.length ? (
                    <ul className="divide-y divide-border">
                      {h.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                          <span className="min-w-0">
                            <button type="button" className="block text-left font-semibold text-navy hover:underline disabled:no-underline" disabled={!r.output} onClick={() => { if (r.output) { setResult({ run_id: r.id, agent_key: r.agent_key, agent_name: r.agent_name, output: r.output, tool_calls: [], allowed_tools: [], cost_vnd: 0, replayed: true, as_of: r.created_at.slice(0, 10), quota: ad.quota }); setAsked(r.question); } }}>{r.question ?? r.agent_name}</button>
                            <span className="block text-xs text-muted">{r.agent_name} · {dmy(r.created_at)} {timeOf(r.created_at)}{r.finding_count !== null ? ` · ${r.finding_count} kết luận` : ""}{r.output_hidden_reason ? ` · ${r.output_hidden_reason}` : ""}</span>
                          </span>
                          <span className="flex flex-wrap gap-1">
                            {r.flags.length ? <StatusBadge tone="danger">Có cờ</StatusBadge> : null}
                            {r.user_decision ? <StatusBadge tone={r.user_decision === "discarded" ? "neutral" : "success"}>{r.user_decision === "discarded" ? "Đã bỏ qua" : "Đã giữ"}</StatusBadge> : null}
                            <StatusBadge tone={r.status === "succeeded" ? "info" : "danger"}>{r.status === "succeeded" ? "Hoàn tất" : r.status}</StatusBadge>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có lần hỏi nào.</p>}
                </ApiState>
              </Card>
            </div>
            <div className="space-y-5">
              <Card title="Nguồn và quyền hành động">
                {result ? <SourceList sources={result.output.sources.filter((s) => s.kind !== "installment")} updatedAt={result.computed_at ?? null} /> : <p className="text-sm text-muted">Nguồn (mã chứng từ + thời điểm) hiện ở đây sau khi hỏi. AI chỉ đọc bản ghi bạn được phép xem.</p>}
                <div className="mt-4 rounded-lg border border-border bg-subtle p-3 text-sm">
                  <p className="font-semibold text-navy">AI không được tự làm</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">{ad.forbidden_actions.map((x) => <li key={x}>{x}</li>)}</ul>
                </div>
              </Card>
              {current ? (
                <Card title={current.name} subtitle="Thông tin agent">
                  <KeyValue items={[
                    { label: "Chủ sở hữu", value: current.owner ? <PersonLabel member={current.owner} size={24} /> : "Chưa gán" },
                    { label: "Prompt / model", value: `${current.prompt_version} · ${current.model}` },
                    { label: "Nguồn được truy", value: current.sources.join(", ") },
                    { label: "Công cụ (chỉ đọc/nháp)", value: current.tools.join(", ") },
                    { label: "Kích hoạt", value: current.triggers.join(", ") },
                    { label: "Hạn mức", value: `${current.quota_runs_per_day} lượt/ngày · đã chạy ${current.runs_today}` },
                    { label: "Đầu ra", value: current.output_schema },
                    { label: "Điều kiện dừng", value: current.stop_conditions.join("; ") }
                  ]} />
                  {ad.can_stop ? (
                    <div className="mt-3">
                      {current.frozen ? <Button size="sm" icon={<Play className="h-4 w-4" />} onClick={() => setUnfreeze(current.frozen!.id)}>Mở lại agent này</Button> : <Button size="sm" variant="warning" icon={<OctagonPause className="h-4 w-4" />} onClick={() => setFreeze({ scope: "agent", agent_key: current.key })}>Dừng agent này</Button>}
                    </div>
                  ) : null}
                </Card>
              ) : null}
              <Card title="Dừng AI (kill switch)">
                {ad.can_stop ? (
                  <div className="space-y-3">
                    {ad.freezes.length ? (
                      <ul className="space-y-2 text-sm">
                        {ad.freezes.map((f) => (
                          <li key={f.id} className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2">
                            <span className="block font-semibold text-danger">{f.scope_type === "tenant" ? "Toàn bộ AI/tự động hoá" : "Một agent"} đang dừng</span>
                            <span className="block text-navy">{f.reason}</span>
                            <span className="block text-xs text-muted">{f.frozen_by?.display_name} · <TimeText iso={f.frozen_at} /></span>
                            <Button size="sm" className="mt-2" icon={<Play className="h-4 w-4" />} onClick={() => setUnfreeze(f.id)}>Mở lại</Button>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-sm text-muted">AI đang hoạt động.</p>}
                    {!ad.tenant_frozen ? <Button variant="danger" icon={<OctagonPause className="h-4 w-4" />} onClick={() => setFreeze({ scope: "tenant" })}>Dừng toàn bộ AI</Button> : null}
                  </div>
                ) : <p className="text-sm text-muted">Chỉ người có quyền dừng tự động hoá (automation.stop) mới dừng/mở lại AI. {ad.tenant_frozen ? "AI hiện đang dừng." : "AI hiện đang hoạt động."}</p>}
              </Card>
            </div>
          </div>
        )}
      </ApiState>
      <ConfirmDialog open={Boolean(freeze)} onClose={() => setFreeze(null)} title={freeze?.scope === "tenant" ? "Dừng toàn bộ AI/tự động hoá" : "Dừng agent"} confirmLabel="Dừng" tone="danger" requireReason loading={doFreeze.pending} description="Chặn mọi lần chạy mới; không xoá kết quả đã ghi. Thao tác có nhật ký." onConfirm={async (reason) => { if (await doFreeze.run(reason)) { setFreeze(null); agents.reload(); } }} />
      <ConfirmDialog open={Boolean(unfreeze)} onClose={() => setUnfreeze(null)} title="Mở lại AI" confirmLabel="Mở lại" requireReason loading={doUnfreeze.pending} description="Ghi lý do mở lại (có nhật ký)." onConfirm={async (reason) => { if (await doUnfreeze.run(reason)) { setUnfreeze(null); agents.reload(); } }} />
    </>
  );
}
