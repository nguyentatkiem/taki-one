"use client";
/**
 * S19 Trợ lý AI và báo cáo (UI_19). Hội thoại tiếng Việt trái, câu trả lời phân tích giữa, thẻ nguồn phải.
 * Trợ lý chế độ demo (không gọi LLM thật): chỉ đọc dữ liệu qua tool allowlist, mọi số liệu có nguồn,
 * phần suy luận gắn nhãn giả thuyết, câu đổi ngân sách mơ hồ được hỏi lại, không bao giờ thực thi thay đổi.
 * Báo cáo tạo theo quyền, PII che khi thiếu pii.export, tải bằng URL ký có hạn 10 phút.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, BarChart3, Bot, CalendarDays, CheckCircle2, Database, Download, ExternalLink, FileBarChart, FileText, Lightbulb, ListChecks, Plus, RefreshCw, Send, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { ApprovalDiff, Button, Card, Checkbox, EmptyState, Field, Input, LineChart, Modal, Notice, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dateTime, money, moneyFull, number, percent, signedPercent } from "@/lib/format";
import { useSession } from "@/lib/session";
import { DonutAmount, SourceLink } from "@/components/groupF";

interface SourceRef { ref: string; kind: string; label: string; detail?: string | null; href?: string | null; as_of?: string | null }
interface Kpi { metric_key: string; scope: string; label: string; unit: "money" | "count" | "ratio"; value: string | number | null; previous: string | number | null; change: number | null; tone: "good" | "bad" | "neutral" }
interface Statement { text: string; source_refs: string[]; label: string }
interface Answer {
  kind: "analysis" | "clarification" | "draft_proposal" | "summary" | "refusal" | "fallback"; intent: string; title: string; summary: string; hypothesis: boolean; kpis: Kpi[];
  series: null | { labels: string[]; cpa: (number | null)[]; ctr: (number | null)[]; source_ref: string; note: string };
  facts: Statement[]; hypotheses: Statement[];
  decomposition: null | { parts: { key: string; label: string; share: number; change: number | null }[]; note: string };
  actions: { title: string; impact_vi: string; priority: "high" | "medium" | "low"; href: string | null; source_refs: string[] }[];
  action_draft: null | { target_id: string; target_name: string; provider: string; before: { daily_budget_minor: string }; after: { daily_budget_minor: string }; delta_minor: string; delta_pct: number | null; policy_note: string; within_policy: boolean; status: string; next_step_vi: string };
  clarification: null | { question: string; options: { label: string; text: string }[] };
  table: null | { columns: string[]; rows: (string | number | null)[][]; source_ref: string };
  citations: SourceRef[]; limitations: string[]; mode_label: string; scope: { period: string; period_label: string; as_of: string | null; snapshot_id: string | null };
}
interface Msg { id: string; role: "user" | "assistant"; content: { text?: string; answer?: Answer; ai_run_id?: string; state?: string }; created_at: string; ai_run?: null | { id: string; state: string; model_id: string; tool_calls: { name: string; blocked: boolean; ok: boolean; code: string | null }[] } }
interface ThreadDetail { id: string; title: string; messages: Msg[]; mode_label: string }
interface ReportRow { id: string; title: string; scope: Record<string, any>; format: string; schedule: string | null; include_pii: boolean; state: string; requester_name: string | null; created_at: string; has_file: boolean }

const PERIODS = [{ key: "2026-11", label: "Tháng 11, 2026" }, { key: "2026-10", label: "Tháng 10, 2026" }];
const SUGGESTIONS = ["Tại sao CPA TikTok tăng trong tháng 11 so với tháng 10?", "Tóm tắt hiệu quả chi tiêu theo kênh tháng này", "Có cảnh báo nào đang mở cần xử lý?", "Tăng mạnh ngân sách quảng cáo cho tôi"];
const PRIORITY: Record<string, { label: string; tone: "danger" | "warning" | "neutral" }> = { high: { label: "Cao", tone: "danger" }, medium: { label: "Trung bình", tone: "warning" }, low: { label: "Thấp", tone: "neutral" } };
const KIND_ICON: Record<string, React.ReactNode> = { alert: <AlertTriangle className="h-5 w-5 text-warning" />, data_source: <Database className="h-5 w-5 text-primary" />, metric_snapshot: <BarChart3 className="h-5 w-5 text-primary" />, recommendation: <ListChecks className="h-5 w-5 text-primary" />, policy: <ShieldCheck className="h-5 w-5 text-primary" />, claim: <FileText className="h-5 w-5 text-primary" />, conflict: <AlertTriangle className="h-5 w-5 text-danger" /> };

function fmt(v: string | number | null, unit: string) {
  if (v === null || v === undefined) return "N/A";
  if (unit === "money") return moneyFull(String(v));
  if (unit === "ratio") return percent(Number(v), 2);
  return number(Number(v));
}

function exportAnswer(a: Answer) {
  const lines = [`${a.title}`, "", a.summary, "", `Kỳ: ${a.scope.period_label} · Snapshot: ${a.scope.snapshot_id ?? "N/A"} · ${a.mode_label}`, "", ...a.kpis.map((k) => `- ${k.label}: ${fmt(k.value, k.unit)} (kỳ trước ${fmt(k.previous, k.unit)}, ${signedPercent(k.change)})`), "", "Dữ kiện:", ...a.facts.map((f) => `- ${f.text} [${f.source_refs.join(", ")}]`), "", "Giả thuyết (cần kiểm chứng):", ...a.hypotheses.map((h) => `- ${h.text} [${h.source_refs.join(", ")}]`), "", "Nguồn:", ...a.citations.map((c) => `- ${c.ref}: ${c.label}`), "", "Giới hạn:", ...a.limitations.map((l) => `- ${l}`)];
  const blob = new Blob([`﻿${lines.join("\n")}\n`], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const el = document.createElement("a");
  el.href = url;
  el.download = "tra-loi-tro-ly-ai.txt";
  el.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function AssistantPage() {
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ thread: "", period: "2026-11", report: "", sim: "" });
  const threads = useApi<{ items: { id: string; title: string; messages: number; last_message_at: string | null }[]; mode_label: string }>("/assistant/threads");
  const threadId = f.thread === "new" ? "" : f.thread || threads.data?.items[0]?.id || "";
  const thread = useApi<ThreadDetail>(threadId ? `/assistant/threads/${threadId}` : null);
  const reports = useApi<{ items: ReportRow[]; can_create: boolean; can_export: boolean; can_pii: boolean; scopes: { key: string; label: string }[] }>(can("report.create") || can("report.export") ? "/reports" : null);
  const [text, setText] = React.useState("");
  const [selectedMsg, setSelectedMsg] = React.useState<string | null>(null);
  const [lastFailed, setLastFailed] = React.useState<{ text: string; error: ApiError } | null>(null);
  const [reportOpen, setReportOpen] = React.useState(false);
  React.useEffect(() => {
    if (f.report) setReportOpen(true);
  }, [f.report]);
  const lastQ = React.useRef("");
  const ask = useAction(async (key: string, q: string, simulate: boolean) => (await api.post<{ thread_id: string; assistant_message: Msg }>("/assistant/messages", { thread_id: threadId || undefined, text: q, period: f.period, ...(simulate ? { simulate: "timeout" } : {}) }, key)).data);
  const send = async (q: string, simulate = f.sim === "timeout") => {
    if (q.trim().length < 2) return;
    setLastFailed(null);
    lastQ.current = q.trim();
    const r = await ask.run(q.trim(), simulate);
    if (r) {
      setText("");
      setSelectedMsg(r.assistant_message.id);
      if (r.thread_id !== threadId) setF({ thread: r.thread_id });
      thread.reload();
      threads.reload();
    }
  };
  React.useEffect(() => {
    if (ask.error) {
      setLastFailed({ text: lastQ.current, error: ask.error });
      const tid = ask.error.details?.thread_id;
      if (typeof tid === "string" && tid !== threadId) setF({ thread: tid });
      else thread.reload();
      threads.reload();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask.error]);
  const msgs = thread.data?.messages ?? [];
  const answers = msgs.filter((m) => m.role === "assistant" && m.content.answer);
  const current = answers.find((m) => m.id === selectedMsg) ?? answers[answers.length - 1] ?? null;
  const a = current?.content.answer ?? null;

  return (
    <>
      <PageHeader
        title="Trợ lý AI và báo cáo"
        subtitle="Hỏi đáp dữ liệu, phân tích nguyên nhân, đề xuất hành động và tạo báo cáo."
        badges={<StatusBadge tone="ai" icon={<Sparkles className="h-3.5 w-3.5" aria-hidden />}>Trợ lý chế độ demo</StatusBadge>}
        actions={
          <div className="relative">
            <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <label htmlFor="as-period" className="sr-only">Kỳ dữ liệu</label>
            <Select id="as-period" className="w-52 pl-9" value={f.period} onChange={(e) => setF({ period: e.target.value })}>{PERIODS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</Select>
          </div>
        }
      />
      <MetaBar meta={threads.meta} onRefresh={() => { threads.reload(); thread.reload(); }} />
      <div className="mt-3 grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Hội thoại */}
        <Card className="xl:col-span-3" bodyClassName="flex flex-col gap-3 p-4" title={<span className="inline-flex items-center gap-2"><Sparkles className="h-4 w-4 text-ai" aria-hidden />Hội thoại với Trợ lý AI</span>} actions={<Button size="sm" variant="ghost" aria-label="Hội thoại mới" icon={<Plus className="h-4 w-4" />} onClick={() => { setF({ thread: "new" }); setSelectedMsg(null); }}>Mới</Button>}>
          <ApiState state={threads} skeletonRows={3}>
            {(t) => (
              <>
                <label htmlFor="thr" className="sr-only">Chọn hội thoại</label>
                <Select id="thr" value={f.thread === "new" ? "new" : threadId} onChange={(e) => { setF({ thread: e.target.value }); setSelectedMsg(null); }}>
                  {f.thread === "new" ? <option value="new">Hội thoại mới</option> : null}
                  {t.items.map((x) => <option key={x.id} value={x.id}>{x.title} ({x.messages})</option>)}
                </Select>
              </>
            )}
          </ApiState>
          <div className="max-h-[560px] min-h-[240px] space-y-3 overflow-y-auto pr-1" aria-live="polite">
            {f.thread !== "new" && thread.loading ? <p className="text-sm text-muted">Đang tải hội thoại...</p> : null}
            {(f.thread === "new" || msgs.length === 0) && !thread.loading ? (
              <div className="space-y-2">
                <p className="text-sm text-muted">Gợi ý câu hỏi:</p>
                {SUGGESTIONS.map((s) => <button key={s} type="button" onClick={() => send(s)} disabled={ask.pending} className="block w-full rounded-md border border-border px-3 py-2 text-left text-sm hover:border-primary hover:text-primary disabled:opacity-60">{s}</button>)}
              </div>
            ) : null}
            {f.thread !== "new" && msgs.map((m) => m.role === "user" ? (
              <div key={m.id} className="flex gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-white" aria-hidden>Bạn</span>
                <div className="min-w-0"><p className="text-xs text-muted">Bạn · {dateTime(m.created_at)}</p><p className="mt-1 rounded-lg bg-primary-soft px-3 py-2 text-sm text-navy">{m.content.text}</p></div>
              </div>
            ) : (
              <div key={m.id} className="flex gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ai-soft text-ai" aria-hidden><Bot className="h-4 w-4" /></span>
                <button type="button" onClick={() => setSelectedMsg(m.id)} className={`min-w-0 flex-1 rounded-lg border px-3 py-2 text-left text-sm ${current?.id === m.id ? "border-ai/40 bg-ai-soft/60" : "border-border hover:border-ai/30"}`} aria-pressed={current?.id === m.id}>
                  <p className="text-xs text-muted">Trợ lý AI · {dateTime(m.created_at)}</p>
                  <p className="mt-1 font-semibold text-navy">{m.content.answer?.title}</p>
                  <ul className="mt-1.5 space-y-0.5 text-xs text-muted">
                    {m.content.answer?.kpis.length ? <li>• Tóm tắt kết luận</li> : null}
                    {m.content.answer?.series || m.content.answer?.table ? <li>• Phân tích chi tiết & biểu đồ</li> : null}
                    {m.content.answer?.citations.length ? <li>• Nguồn dữ liệu ({m.content.answer.citations.length})</li> : null}
                    {m.content.answer?.actions.length || m.content.answer?.action_draft ? <li>• Đề xuất hành động</li> : null}
                    {m.content.answer?.clarification ? <li>• Cần làm rõ</li> : null}
                  </ul>
                </button>
              </div>
            ))}
            {ask.pending ? <p className="flex items-center gap-2 text-sm text-ai"><Sparkles className="h-4 w-4 animate-pulse" aria-hidden />Trợ lý đang đọc dữ liệu và soạn câu trả lời...</p> : null}
          </div>
          {lastFailed ? (
            <Notice tone="danger" title="Trợ lý chưa trả lời được">
              <p>{lastFailed.error.message}{lastFailed.error.code ? ` (mã ${lastFailed.error.code})` : ""}. Dữ liệu và hội thoại cũ vẫn xem được; không có thay đổi nào được thực hiện.</p>
              <Button size="sm" className="mt-2" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={ask.pending} onClick={() => { setF({ sim: null }); void send(lastFailed.text, false); }}>Thử lại</Button>
            </Notice>
          ) : null}
          <form className="space-y-2 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
            <label htmlFor="ask" className="sr-only">Câu hỏi</label>
            <textarea id="ask" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder="Hỏi về KPI, chiến dịch, nội dung hoặc yêu cầu tạo báo cáo..." className="w-full rounded-md border border-border-strong px-3 py-2 text-sm focus:border-primary focus:outline-none" onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(text); } }} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Checkbox checked={f.sim === "timeout"} onChange={(v) => setF({ sim: v ? "timeout" : null })} label={<span className="text-xs font-normal text-muted">Mô phỏng AI hết thời gian (demo)</span>} />
              <Button type="submit" variant="primary" icon={<Send className="h-4 w-4" />} loading={ask.pending} disabledReason={can("assistant.use") ? (text.trim().length < 2 ? "Nhập câu hỏi" : null) : "Bạn không có quyền dùng trợ lý"}>Hỏi dữ liệu</Button>
            </div>
          </form>
        </Card>

        {/* Trả lời & phân tích */}
        <Card
          className="xl:col-span-6"
          title={<span className="inline-flex items-center gap-2"><Sparkles className="h-4 w-4 text-ai" aria-hidden />Trả lời & phân tích</span>}
          actions={
            <>
              <Button size="sm" icon={<ExternalLink className="h-3.5 w-3.5" />} disabledReason={a?.citations[0]?.href ? null : "Câu trả lời chưa có nguồn để mở"} onClick={() => { const h = a?.citations.find((c) => c.href)?.href; if (h) window.location.assign(h); }}>Mở nguồn</Button>
              <Button size="sm" icon={<FileBarChart className="h-3.5 w-3.5" />} disabledReason={can("report.create") ? null : "Bạn không có quyền tạo báo cáo"} onClick={() => setReportOpen(true)}>Tạo báo cáo</Button>
              <Button size="sm" icon={<Download className="h-3.5 w-3.5" />} disabledReason={a ? null : "Chưa có câu trả lời"} onClick={() => a && exportAnswer(a)}>Xuất tài liệu</Button>
            </>
          }
        >
          {!a ? <EmptyState icon={<Bot className="h-8 w-8" />} title="Chưa có câu trả lời" description="Đặt câu hỏi ở khung hội thoại. Trợ lý chỉ dùng dữ liệu đã đồng bộ trong phạm vi quyền của bạn và luôn kèm nguồn." /> : <AnswerView a={a} onAsk={send} pending={ask.pending} toolCalls={current?.ai_run?.tool_calls ?? []} />}
        </Card>

        {/* Nguồn, hành động, báo cáo */}
        <div className="space-y-5 xl:col-span-3">
          <Card title={`Nguồn tham khảo (${a?.citations.length ?? 0})`} icon={<Database className="h-5 w-5" />}>
            {a?.citations.length ? (
              <ul className="space-y-2.5">
                {a.citations.map((c) => (
                  <li key={c.ref} className="flex items-start gap-2.5 rounded-md border border-border p-2.5">
                    <span className="mt-0.5" aria-hidden>{KIND_ICON[c.kind] ?? <FileText className="h-5 w-5 text-primary" />}</span>
                    <div className="min-w-0 flex-1 text-sm">
                      <SourceLink href={c.href}><span className="font-semibold">{c.label}</span></SourceLink>
                      {c.detail ? <p className="text-xs text-muted">{c.detail}</p> : null}
                      <p className="font-mono text-[11px] text-muted">{c.ref}{c.as_of ? ` · ${dateTime(c.as_of)}` : ""}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">Câu trả lời hiện tại không viện dẫn nguồn (ví dụ yêu cầu làm rõ).</p>}
          </Card>
          <Card title={`Hành động cần duyệt (${a?.action_draft ? 1 : a?.actions.length ?? 0})`} icon={<ShieldCheck className="h-5 w-5" />} subtitle="Trợ lý chỉ chuẩn bị; mọi thay đổi cần đề xuất chính thức và người có quyền duyệt">
            {a?.action_draft ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2"><p className="font-semibold text-navy">{a.action_draft.target_name}</p><StatusBadge tone="pending">Bản nháp, chưa thực thi</StatusBadge></div>
                <ApprovalDiff before={`${money(a.action_draft.before.daily_budget_minor)}/ngày`} after={`${money(a.action_draft.after.daily_budget_minor)}/ngày`} />
                <p className={`text-xs ${a.action_draft.within_policy ? "text-muted" : "text-danger"}`}>{a.action_draft.policy_note}</p>
                <p className="text-xs text-muted">{a.action_draft.next_step_vi}</p>
                <Link href="/recommendations" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">Chuẩn bị đề xuất chính thức <ExternalLink className="h-3.5 w-3.5" aria-hidden /></Link>
              </div>
            ) : a?.actions.length ? (
              <ul className="space-y-2">
                {a.actions.map((x) => (
                  <li key={x.title} className="rounded-md border border-border p-2.5 text-sm">
                    <div className="flex items-start justify-between gap-2"><p className="font-semibold text-navy">{x.title}</p><StatusBadge tone={PRIORITY[x.priority].tone} icon={false}>{PRIORITY[x.priority].label}</StatusBadge></div>
                    <p className="mt-1 text-xs text-muted">{x.impact_vi}</p>
                    {x.href ? <Link href={x.href} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">Xem chi tiết <ExternalLink className="h-3 w-3" aria-hidden /></Link> : <span className="mt-1 block text-xs text-muted">Cần người phụ trách tạo đề xuất</span>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">Không có hành động đề xuất.</p>}
          </Card>
          <Card title="Báo cáo định kỳ" icon={<CalendarDays className="h-5 w-5" />}>
            {reports.data === null && !reports.loading && !reports.error ? <p className="text-sm text-muted">Bạn không có quyền xem báo cáo.</p> : (
              <ApiState state={reports} skeletonRows={3}>
                {(r) => <ReportList rows={r.items} canExport={r.can_export} />}
              </ApiState>
            )}
            <Button className="mt-3 w-full" icon={<Plus className="h-4 w-4" />} disabledReason={can("report.create") ? null : "Bạn không có quyền tạo báo cáo"} onClick={() => setReportOpen(true)}>Tạo báo cáo định kỳ</Button>
          </Card>
        </div>
      </div>
      <ReportModal open={reportOpen} onClose={() => { setReportOpen(false); if (f.report) setF({ report: null }); }} initialKind={f.report || "overview"} period={f.period} canPii={Boolean(reports.data?.can_pii)} onDone={() => { reports.reload(); toast.push({ tone: "success", title: "Đã tạo báo cáo" }); }} />
    </>
  );
}

function AnswerView({ a, onAsk, pending, toolCalls }: { a: Answer; onAsk: (q: string) => void; pending: boolean; toolCalls: { name: string; blocked: boolean; ok: boolean; code: string | null }[] }) {
  return (
    <div className="space-y-5">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-lg font-bold text-navy">{a.title}</h3>
          {a.hypothesis ? <StatusBadge tone="ai" icon={<Lightbulb className="h-3.5 w-3.5" aria-hidden />}>Có phần giả thuyết</StatusBadge> : null}
        </div>
        <p className="mt-1 text-sm text-text">{a.summary}</p>
        <p className="mt-1 text-xs text-muted">{a.mode_label} · {a.scope.period_label}{a.scope.snapshot_id ? ` · snapshot ${a.scope.snapshot_id}` : ""}{a.scope.as_of ? ` · dữ liệu tính đến ${dateTime(a.scope.as_of)}` : ""}</p>
      </div>
      {a.kpis.length ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {a.kpis.map((k) => {
            const up = (k.change ?? 0) > 0;
            const cls = k.tone === "bad" ? "text-danger" : k.tone === "good" ? "text-success" : "text-muted";
            return (
              <div key={k.metric_key} className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted">{k.label}</p>
                <p className="mt-1 text-lg font-bold text-navy tabular-nums">{fmt(k.value, k.unit)}</p>
                <p className={`text-xs font-semibold ${cls}`}>{k.change === null ? "N/A" : `${up ? "▲" : "▼"} ${signedPercent(k.change)}`} <span className="font-normal text-muted">so với {fmt(k.previous, k.unit)}</span></p>
              </div>
            );
          })}
        </div>
      ) : null}
      {a.series ? (
        <div>
          <p className="mb-1 font-semibold text-navy">Diễn biến CPA và các yếu tố liên quan</p>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2"><LineChart height={220} labels={a.series.labels} yFormat={(v) => `${Math.round(v / 1000)}k`} yLabel="CPA (đ, theo ngày)" series={[{ key: "cpa", label: "CPA", color: "#0176D3", values: a.series.cpa }]} summary={`CPA theo ngày, nguồn ${a.series.source_ref}`} /></div>
            <div><LineChart height={220} labels={a.series.labels} yFormat={(v) => `${(v * 100).toFixed(1)}%`} yLabel="CTR liên kết" series={[{ key: "ctr", label: "CTR", color: "#14B8C4", values: a.series.ctr }]} summary="CTR theo ngày" /></div>
          </div>
          <p className="mt-1 text-xs text-muted">{a.series.note} Nguồn: {a.series.source_ref}.</p>
        </div>
      ) : null}
      {a.table ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-table-head text-left text-navy"><tr>{a.table.columns.map((c) => <th key={c} className="px-3 py-2">{c}</th>)}</tr></thead>
            <tbody className="divide-y divide-border">{a.table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className="px-3 py-2">{c === null ? "N/A" : String(c)}</td>)}</tr>)}</tbody>
          </table>
          <p className="mt-1 text-xs text-muted">Nguồn: {a.table.source_ref}</p>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {a.facts.length ? (
          <div className="rounded-lg border border-border p-4">
            <p className="mb-2 flex items-center gap-2 font-semibold text-navy"><CheckCircle2 className="h-4 w-4 text-primary" aria-hidden />Dữ kiện quan sát</p>
            <ul className="space-y-1.5 text-sm">{a.facts.map((x) => <li key={x.text}>{x.text} <span className="font-mono text-[11px] text-muted">[{x.source_refs.join(", ")}]</span></li>)}</ul>
          </div>
        ) : null}
        {a.hypotheses.length ? (
          <div className="rounded-lg border border-ai/25 bg-ai-soft/40 p-4">
            <p className="mb-2 flex items-center gap-2 font-semibold text-navy"><Lightbulb className="h-4 w-4 text-ai" aria-hidden />Giả thuyết cần kiểm chứng</p>
            <ul className="space-y-1.5 text-sm">{a.hypotheses.map((x) => <li key={x.text}><StatusBadge tone="ai" icon={false} className="mr-1">Giả thuyết</StatusBadge>{x.text} <span className="font-mono text-[11px] text-muted">[{x.source_refs.join(", ")}]</span></li>)}</ul>
          </div>
        ) : null}
      </div>
      {a.decomposition ? (
        <div className="flex flex-wrap items-center gap-5 rounded-lg border border-border p-4">
          <DonutAmount size={130} center={signedPercent(a.kpis.find((k) => k.metric_key === "cpa_platform")?.change ?? null)} sub="CPA" parts={a.decomposition.parts.map((p, i) => ({ key: p.key, label: p.label, value: Math.max(0.001, Math.abs(p.share)), color: i === 0 ? "#0176D3" : "#14B8C4" }))} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-navy">Phân rã biến động minh hoạ</p>
            <ul className="mt-1 space-y-1 text-sm">{a.decomposition.parts.map((p) => <li key={p.key}>{p.label}: {signedPercent(p.change)} (≈ {percent(p.share, 0)} biến động)</li>)}</ul>
            <p className="mt-1 text-xs text-muted">{a.decomposition.note}</p>
          </div>
        </div>
      ) : null}
      {a.clarification ? (
        <div className="rounded-lg border border-warning/30 bg-warning-soft p-4">
          <p className="font-semibold text-navy">{a.clarification.question}</p>
          <div className="mt-2 flex flex-wrap gap-2">{a.clarification.options.map((o) => <Button key={o.text} size="sm" disabledReason={pending ? "Đang trả lời" : null} onClick={() => onAsk(o.text)}>{o.label}</Button>)}</div>
          <p className="mt-2 text-xs text-muted">Chọn một phương án chỉ tạo bản nháp trong hội thoại, không gửi lệnh lên nền tảng.</p>
        </div>
      ) : null}
      {a.actions.length ? (
        <div>
          <p className="mb-1 flex items-center gap-2 font-semibold text-navy"><Zap className="h-4 w-4 text-primary" aria-hidden />Đề xuất hành động</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Hành động</th><th className="px-3 py-2">Căn cứ / tác động</th><th className="px-3 py-2">Ưu tiên</th></tr></thead>
              <tbody className="divide-y divide-border">{a.actions.map((x) => <tr key={x.title}><td className="px-3 py-2">{x.href ? <Link href={x.href} className="text-primary hover:underline">{x.title}</Link> : x.title}</td><td className="px-3 py-2 text-xs text-muted">{x.impact_vi}</td><td className="px-3 py-2"><StatusBadge tone={PRIORITY[x.priority].tone} icon={false}>{PRIORITY[x.priority].label}</StatusBadge></td></tr>)}</tbody>
            </table>
          </div>
        </div>
      ) : null}
      {a.kind === "refusal" || a.kind === "fallback" ? <Notice tone={a.kind === "refusal" ? "warning" : "info"} title={a.kind === "refusal" ? "Yêu cầu bị chặn bởi tool gateway" : "Trả lời dự phòng"}>{a.limitations.join("; ") || a.summary}</Notice> : null}
      {a.limitations.length && a.kind !== "refusal" && a.kind !== "fallback" ? <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">{a.limitations.map((l) => <li key={l}>{l}</li>)}</ul> : null}
      {toolCalls.length ? <details className="text-xs text-muted"><summary className="cursor-pointer">Tool đã gọi ({toolCalls.length})</summary><ul className="mt-1 space-y-0.5">{toolCalls.map((t, i) => <li key={i} className="font-mono">{t.name} · {t.blocked ? `bị chặn (${t.code})` : t.ok ? "ok" : `lỗi (${t.code})`}</li>)}</ul></details> : null}
    </div>
  );
}

function ReportList({ rows, canExport }: { rows: ReportRow[]; canExport: boolean }) {
  const toast = useToast();
  const dl = useAction(async (_key: string, id: string) => (await api.get<{ url: string; expires_at: string }>(`/reports/${id}/download-url`)).data);
  if (!rows.length) return <p className="text-sm text-muted">Chưa có báo cáo.</p>;
  return (
    <ul className="divide-y divide-border">
      {rows.map((r) => (
        <li key={r.id} className="flex items-start gap-2.5 py-2.5">
          <FileText className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold text-navy">{r.title}</p>
            <p className="text-xs text-muted">{r.schedule ? `Gửi ${r.schedule}` : `Tạo ${dateTime(r.created_at)}`} · {r.format.toUpperCase()} · {r.requester_name ?? ""}{r.scope?.pii_redacted ? " · PII đã che" : ""}</p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <StatusBadge tone={r.state === "ready" ? "success" : r.state === "failed" ? "danger" : "pending"}>{r.schedule ? "Đang bật" : r.state === "ready" ? "Sẵn sàng" : r.state}</StatusBadge>
            <Button size="sm" variant="link" icon={<Download className="h-3.5 w-3.5" />} disabledReason={canExport ? (r.state !== "ready" ? "Báo cáo chưa sẵn sàng" : null) : "Bạn không có quyền tải báo cáo (report.export)"} onClick={async () => {
              const u = await dl.run(r.id);
              if (u) window.location.assign(u.url);
              else if (dl.error) toast.push({ tone: "danger", title: "Không tạo được liên kết tải", detail: dl.error.message });
            }}>Tải</Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ReportModal({ open, onClose, initialKind, period, canPii, onDone }: { open: boolean; onClose: () => void; initialKind: string; period: string; canPii: boolean; onDone: () => void }) {
  const [title, setTitle] = React.useState("");
  const [kind, setKind] = React.useState("overview");
  const [format, setFormat] = React.useState<"csv" | "html">("html");
  const [p, setP] = React.useState(period);
  const [pii, setPii] = React.useState(false);
  const [schedule, setSchedule] = React.useState("");
  React.useEffect(() => {
    if (!open) return;
    const k = ["overview", "channels", "campaigns", "customers"].includes(initialKind) ? initialKind : "overview";
    setKind(k);
    setP(period);
    setTitle(k === "overview" ? `Báo cáo tổng quan ${PERIODS.find((x) => x.key === period)?.label ?? period}` : "");
    setPii(false);
    setSchedule("");
  }, [open, initialKind, period]);
  const create = useAction(async (key: string) => (await api.post<{ id: string; pii_redacted: boolean; warnings: string[]; rows: number }>("/reports", { title, format, scope: { kind, period: p }, include_pii: pii, schedule: schedule || null }, key)).data);
  const [done, setDone] = React.useState<null | { pii_redacted: boolean; warnings: string[]; rows: number }>(null);
  React.useEffect(() => { if (open) setDone(null); }, [open]);
  return (
    <Modal open={open} onClose={onClose} title="Tạo báo cáo" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<FileBarChart className="h-4 w-4" />} loading={create.pending} disabledReason={title.trim().length < 3 ? "Nhập tên báo cáo" : null} onClick={async () => {
      const r = await create.run();
      if (r) { setDone(r); onDone(); }
    }}>Tạo báo cáo</Button></>}>
      <div className="space-y-3">
        <Field label="Tên báo cáo" required htmlFor="r-title" error={create.error?.fieldErrors?.title ?? null}><Input id="r-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Phạm vi" htmlFor="r-kind"><Select id="r-kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="overview">Tổng quan điều hành</option><option value="channels">Hiệu quả theo kênh</option><option value="campaigns">Chiến dịch</option><option value="customers">Khách hàng mới</option></Select></Field>
          <Field label="Kỳ" htmlFor="r-period"><Select id="r-period" value={p} onChange={(e) => setP(e.target.value)}>{PERIODS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</Select></Field>
          <Field label="Định dạng" htmlFor="r-format"><Select id="r-format" value={format} onChange={(e) => setFormat(e.target.value as "csv" | "html")}><option value="html">HTML</option><option value="csv">CSV</option></Select></Field>
        </div>
        <Field label="Lịch gửi định kỳ" htmlFor="r-sch" hint="Lưu cấu hình lịch; bản demo tạo ngay một bản từ snapshot hiện tại"><Select id="r-sch" value={schedule} onChange={(e) => setSchedule(e.target.value)}><option value="">Không lặp lại</option><option>Thứ Hai 08:00</option><option>Ngày 1 hằng tháng</option><option>Thứ Sáu 17:00</option></Select></Field>
        <Checkbox checked={pii} onChange={setPii} label="Kèm dữ liệu cá nhân khách hàng (PII)" description={canPii ? "Bạn có quyền xuất PII" : "Bạn không có quyền pii.export: thông tin cá nhân sẽ được che theo chính sách"} />
        {create.error ? <Notice tone="danger">{create.error.message}</Notice> : null}
        {done ? <Notice tone={done.pii_redacted ? "warning" : "success"} title={`Đã tạo báo cáo (${done.rows} dòng)`}>{done.warnings.join(" ") || "Tải từ danh sách báo cáo; liên kết tải có hạn 10 phút."}</Notice> : null}
      </div>
    </Modal>
  );
}
