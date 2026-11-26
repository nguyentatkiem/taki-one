"use client";
/**
 * M39 Hiệu suất và AI trên điện thoại (/me/performance): tab Hiệu suất (vòng kết quả tổng, chênh lệch so kỳ trước, thanh từng KPI,
 * dữ liệu thiếu, minh chứng & kết quả nổi bật, CTA Cập nhật) và tab Trợ lý AI (gợi ý của trợ lý hiệu suất có nguồn; hỏi trợ lý
 * qua /assistant/ask khi sẵn sàng). Gợi ý chỉ dựa trên mục tiêu, kết quả và bằng chứng.
 */
import * as React from "react";
import Link from "next/link";
import { BarChart3, CheckCircle2, ChevronRight, FileText, Info, Pencil, Send, Sparkles } from "lucide-react";
import { Button, Card, EmptyState, Input, Notice, RingProgress, StatusBadge, cn } from "@taki/design-system";
import { api, ApiError, qs, useApi, useUrlState } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { ApiState } from "./page";
import { CalcDialog, EvidenceFiles, KpiUpdateDialog, PeriodSelect, VERIFY_LABEL, deltaPoints, pct, type GoalsView } from "./g6-shared";

interface SuggestionDto { run_id: string; period: { code: string; label: string }; items: { kind: string; text: string }[]; basis: string; sources: { kind: string; id: string; title: string; completion: number | null; reason_null: string | null; verified: boolean; has_evidence: boolean; link: string }[] }
interface AskMsg { role: "user" | "assistant"; text: string; lines?: string[]; limits?: string[]; sources?: { title: string; ref?: string }[] }

export function MobilePerformance() {
  const [url, setUrl] = useUrlState({ tab: "perf", period: "" });
  const tab = url.tab === "ai" ? "ai" : "perf";
  return (
    <div className="mx-auto max-w-[640px] space-y-4">
      <h1 className="text-[24px] font-extrabold text-navy">Hiệu suất và AI</h1>
      <div role="tablist" aria-label="Hiệu suất và trợ lý" className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface p-1">
        {([["perf", "Hiệu suất", BarChart3], ["ai", "Trợ lý AI", Sparkles]] as const).map(([k, label, Icon]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setUrl({ tab: k === "perf" ? null : k })} className={cn("flex min-h-[44px] items-center justify-center gap-2 rounded-md text-sm font-semibold", tab === k ? "bg-primary text-white" : "text-navy hover:bg-subtle")}>
            <Icon className="h-4 w-4" aria-hidden />{label}
          </button>
        ))}
      </div>
      {tab === "perf" ? <PerfTab period={url.period} onPeriod={(p) => setUrl({ period: p })} onAskAi={() => setUrl({ tab: "ai" })} /> : <AiTab period={url.period} />}
    </div>
  );
}

function PerfTab({ period, onPeriod, onAskAi }: { period: string; onPeriod: (p: string) => void; onAskAi: () => void }) {
  const state = useApi<GoalsView>(`/performance/goals${qs({ period: period || null })}`);
  useRealtime(["performance.updated", "notification.created", "resync"], () => state.reload());
  const [calc, setCalc] = React.useState(false);
  const [upd, setUpd] = React.useState(false);
  const [allEvidence, setAllEvidence] = React.useState(false);
  return (
    <ApiState state={state} skeletonRows={5}>
      {(v) => {
        const kpis = v.goals.flatMap((g) => g.kpis);
        const s = v.summary;
        const delta = deltaPoints(s.delta_points);
        const highlights = v.updates.filter((u) => u.status === "verified");
        const canUpdate = v.goals.some((g) => g.can.update);
        return (
          <div className="space-y-4">
            <div className="flex justify-end"><PeriodSelect value={v.period.code} periods={v.periods} onChange={onPeriod} id="g6-m-period" /></div>
            <Card bodyClassName="p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-1.5 font-bold text-navy">KPI cá nhân ({v.period.label})</h2>
                <button type="button" className="grid h-11 w-11 place-items-center rounded-full text-muted hover:bg-subtle" aria-label="Cách tính kết quả" onClick={() => setCalc(true)}><Info className="h-5 w-5" /></button>
              </div>
              {!kpis.length ? <EmptyState title="Chưa có mục tiêu trong kỳ" description="Trao đổi với quản lý để thống nhất mục tiêu và KPI." /> : (
                <>
                  <Link href={`/performance/goals${qs({ period: v.period.code })}`} className="mt-2 flex items-center gap-4 rounded-lg p-1 hover:bg-subtle">
                    <RingProgress value={s.total === null ? null : Math.min(1, s.total)} size={124} label="Điểm hiệu suất" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-muted">Điểm hiệu suất</p>
                      <p className={cn("font-extrabold tabular-nums", s.total === null ? "text-base text-warning" : "text-3xl text-navy")}>{pct(s.total)}</p>
                      {delta ? <p className={cn("text-sm font-semibold", delta.tone === "success" ? "text-success" : delta.tone === "danger" ? "text-danger" : "text-muted")}>{delta.text} <span className="font-normal text-muted">so với {s.previous?.label.toLowerCase()}</span></p> : <p className="text-xs text-muted">{s.delta_note}</p>}
                    </div>
                    <ChevronRight className="h-5 w-5 shrink-0 text-muted" aria-hidden />
                  </Link>
                  <ul className="mt-3 space-y-3">
                    {kpis.map((k) => (
                      <li key={k.id}>
                        <div className="flex items-start justify-between gap-2 text-sm">
                          <span className="min-w-0 font-medium text-navy">{k.title}</span>
                          <span className={cn("shrink-0 font-semibold tabular-nums", k.score.completion === null ? "text-warning" : "text-navy")}>{k.score.completion === null ? "N/A" : pct(k.score.completion)}</span>
                        </div>
                        <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-subtle" role="progressbar" aria-label={`Tiến độ ${k.title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={k.score.completion === null ? undefined : Math.round(Math.min(1, k.score.completion) * 100)}>
                          <div className="h-full rounded-full bg-primary" style={{ width: `${k.score.completion === null ? 0 : Math.min(1, k.score.completion) * 100}%` }} />
                        </div>
                        <p className="mt-0.5 text-xs text-muted">{k.value_text} · trọng số {k.weight}% · {VERIFY_LABEL[k.verification] ?? k.verification}</p>
                        {k.score.completion === null ? <p className="text-xs font-semibold text-warning">Chưa đủ dữ liệu: {k.score.reason_null}</p> : null}
                      </li>
                    ))}
                  </ul>
                  {s.total === null ? <Notice tone="warning" className="mt-3">{s.band.text}</Notice> : null}
                </>
              )}
            </Card>

            <Card bodyClassName="p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-bold text-navy">Minh chứng & kết quả nổi bật ({s.evidence_count + highlights.length})</h2>
                {s.evidence_count + highlights.length > 2 ? <button type="button" className="min-h-[44px] px-2 text-sm font-semibold text-primary" onClick={() => setAllEvidence((x) => !x)}>{allEvidence ? "Thu gọn" : "Xem tất cả"}</button> : null}
              </div>
              <ul className="mt-2 space-y-2">
                {(allEvidence ? highlights : highlights.slice(0, 2)).map((u) => (
                  <li key={u.id} className="flex items-start gap-3 rounded-lg border border-border p-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary-soft text-primary"><FileText className="h-4 w-4" aria-hidden /></span>
                    <div className="min-w-0 flex-1"><p className="text-sm font-semibold text-navy">{u.kpi_title}</p><p className="line-clamp-2 text-xs text-muted">{u.note}</p></div>
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-label="Đã xác minh" />
                  </li>
                ))}
              </ul>
              {allEvidence || !highlights.length ? <div className="mt-2"><EvidenceFiles ids={v.evidence_file_ids} compact empty="Chưa có tệp bằng chứng" /></div> : null}
            </Card>

            <button type="button" onClick={onAskAi} className="flex min-h-[52px] w-full items-center gap-3 rounded-lg border border-ai/25 bg-ai-soft px-4 py-3 text-left text-sm font-semibold text-ai">
              <Sparkles className="h-5 w-5 shrink-0" aria-hidden /><span className="flex-1">Hỏi AI để gợi ý cách cải thiện hiệu suất?</span><ChevronRight className="h-5 w-5 shrink-0" aria-hidden />
            </button>
            <div className="[&>span]:flex [&>span]:w-full"><Button variant="primary" size="lg" className="w-full" icon={<Pencil className="h-4 w-4" />} onClick={() => setUpd(true)} disabledReason={canUpdate ? null : "Chưa có mục tiêu đang mở để cập nhật"}>Cập nhật kết quả</Button></div>
            <p className="text-xs text-muted">{v.definition.principles.join(" ")}</p>
            <CalcDialog open={calc} onClose={() => setCalc(false)} view={v} />
            <KpiUpdateDialog open={upd} onClose={() => setUpd(false)} goal={v.goals[0] ?? null} kpis={v.goals.filter((g) => g.can.update).flatMap((g) => g.kpis)} onDone={state.reload} />
          </div>
        );
      }}
    </ApiState>
  );
}

function AiTab({ period }: { period: string }) {
  const st = useApi<SuggestionDto>(`/performance/suggestions${qs({ period: period || null })}`);
  const [q, setQ] = React.useState("");
  const [msgs, setMsgs] = React.useState<AskMsg[]>([]);
  const [thread, setThread] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [unavailable, setUnavailable] = React.useState<string | null>(null);
  const ask = async () => {
    const question = q.trim();
    if (question.length < 3 || pending) return;
    setPending(true);
    setMsgs((m) => [...m, { role: "user", text: question }]);
    setQ("");
    try {
      const r = await api.post<{ thread_id: string; message: { output: { status?: string; summary?: { text: string }[]; limits?: string[]; sources?: { title?: string; label?: string; ref?: string; id?: string }[] } } }>("/assistant/ask", { question, ...(thread ? { thread_id: thread } : {}) }, `ask-${Date.now()}`);
      setThread(r.data.thread_id);
      const out = r.data.message?.output ?? {};
      setMsgs((m) => [...m, { role: "assistant", text: out.status === "insufficient_data" ? "Chưa đủ dữ liệu được phép truy cập để trả lời." : "", lines: (out.summary ?? []).map((x) => x.text), limits: out.limits ?? [], sources: (out.sources ?? []).map((s) => ({ title: s.title ?? s.label ?? s.id ?? "Nguồn", ref: s.ref })) }]);
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 404 || err.code === "CAPABILITY_UNAVAILABLE") {
        setUnavailable("Trợ lý hỏi đáp chưa sẵn sàng. Bên dưới là gợi ý của trợ lý hiệu suất dựa trên mục tiêu và kết quả của bạn.");
        setMsgs((m) => m.slice(0, -1));
      } else setMsgs((m) => [...m, { role: "assistant", text: err.message ?? "Không trả lời được, thử lại sau." }]);
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="space-y-4">
      <ApiState state={st} skeletonRows={4}>
        {(s) => (
          <Card bodyClassName="p-4">
            <div className="flex items-center gap-2"><Sparkles className="h-5 w-5 text-ai" aria-hidden /><h2 className="font-bold text-navy">Gợi ý cải thiện ({s.period.label})</h2><StatusBadge tone="ai" icon={false} className="ml-auto">AI đề xuất</StatusBadge></div>
            <ul className="mt-3 space-y-2">
              {s.items.map((it, i) => (
                <li key={i} className={cn("rounded-lg px-3 py-2.5 text-sm", it.kind === "missing_data" || it.kind === "missing_evidence" ? "bg-warning-soft" : it.kind === "support" || it.kind === "unverified" ? "bg-primary-soft" : "bg-subtle")}>{it.text}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs font-semibold text-navy">Nguồn đã dùng</p>
            <ul className="mt-1 space-y-1">
              {s.sources.map((x) => <li key={x.id}><Link href={x.link} className="flex min-h-[36px] items-center justify-between gap-2 text-sm text-primary hover:underline"><span className="truncate">KPI: {x.title}</span><span className="shrink-0 text-xs text-muted">{x.completion === null ? "Chưa đủ dữ liệu" : pct(x.completion)}{x.verified ? " · đã xác minh" : " · chưa xác minh"}</span></Link></li>)}
            </ul>
            <p className="mt-3 text-xs text-muted">{s.basis}</p>
          </Card>
        )}
      </ApiState>
      <Card bodyClassName="p-4">
        <h2 className="font-bold text-navy">Hỏi trợ lý</h2>
        {unavailable ? <Notice tone="info" className="mt-2">{unavailable}</Notice> : <p className="mt-1 text-xs text-muted">Trợ lý chỉ dùng tài liệu bạn được phép xem và luôn nêu nguồn. Câu trả lời là đề xuất, không phải đánh giá chính thức.</p>}
        {msgs.length ? (
          <ul className="mt-3 space-y-2">
            {msgs.map((m, i) => (
              <li key={i} className={cn("rounded-lg px-3 py-2 text-sm", m.role === "user" ? "ml-8 bg-primary text-white" : "mr-4 bg-ai-soft text-text")}>
                {m.text ? <p className="whitespace-pre-wrap">{m.text}</p> : null}
                {m.lines?.length ? <ul className="list-disc space-y-1 pl-4">{m.lines.map((l, j) => <li key={j}>{l}</li>)}</ul> : null}
                {m.sources?.length ? <p className="mt-1 text-xs text-muted">Nguồn: {m.sources.map((x) => x.title).join(", ")}</p> : null}
                {m.limits?.length ? <p className="mt-1 text-xs text-muted">Giới hạn: {m.limits.join("; ")}</p> : null}
              </li>
            ))}
          </ul>
        ) : null}
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <Input aria-label="Câu hỏi cho trợ lý" placeholder="Ví dụ: Làm sao tăng lượt tiếp cận tự nhiên?" value={q} onChange={(e) => setQ(e.target.value)} disabled={Boolean(unavailable)} className="min-h-[44px]" />
          <Button type="submit" variant="primary" icon={<Send className="h-4 w-4" />} loading={pending} disabledReason={unavailable ? "Trợ lý hỏi đáp chưa sẵn sàng" : q.trim().length < 3 ? "Nhập câu hỏi" : null} aria-label="Gửi câu hỏi">Gửi</Button>
        </form>
      </Card>
    </div>
  );
}
