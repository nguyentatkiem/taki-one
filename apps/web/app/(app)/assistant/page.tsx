"use client";
/**
 * S40 Trợ lý CEO và báo cáo di động (/assistant, docs/spec/ui/SEO_40.jpg). Mobile-first (390px): KPI và việc chờ duyệt
 * lên trước, mỗi việc chỉ có "Xem chứng cứ" (không duyệt mù). Câu trả lời là số tính bằng code kèm nguồn + ngày dữ liệu;
 * câu hỏi ngoài dữ liệu được từ chối rõ ràng. Báo cáo tuần có bằng chứng; lịch gửi cần người nhận được duyệt; gửi email
 * thật chưa hỗ trợ nên chỉ lưu cấu hình.
 */
import * as React from "react";
import Link from "next/link";
import { Bell, CalendarClock, Download, FileText, MessageSquare, Printer, Send, Smartphone } from "lucide-react";
import { AIResponse, Button, Card, Checkbox, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, useToast, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ActionError, Chip, JobWatcher, MiniTable, labelOfDate } from "@/components/g6-ui";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { dateTime, money, number, percent, signedPercent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Fact { key: string; label: string; value: number | string | null; display: string; source: string; data_through: string | null; snapshot_id: string | null; definition?: string }
interface Answer { text: string; facts: Fact[]; citations: { source: string; snapshot_id: string | null; data_through: string | null }[]; hypotheses: string[]; abstain_reason?: string; intent: string; items?: { title: string; detail: string; evidence: string[]; href: string | null }[] }
interface QueryRow { id: string; question: string; answer: Answer; status: "answered" | "abstained" | "failed"; created_at: string }
interface Approval { type: string; id: string; title: string; summary: string; risk: string | null; created_at: string | null; href: string; evidence: string[] }
interface Schedule { id: string; name: string; kind: string | null; schedule_cron: string | null; timezone: string; status: string; version: number; metric_scope: { site_id?: string; metrics?: string[] }; recipients: string[] | null; recipients_count: number; recipients_approved: boolean; recipients_approved_by_name: string | null; recipients_approved_at: string | null; created_by: string; created_by_name: string; delivery: { email: string; reason: string } }
interface Home {
  site: { id: string; domain: string };
  period: { start: string; end: string };
  snapshot: { id: string; data_through: string | null; created_at: string } | null;
  kpis: { clicks: { value: number; change: number | null; reason_null: string | null; source: string; data_through: string | null } | null; impressions: { value: number; change: number | null; reason_null: string | null; source: string; data_through: string | null } | null; ctr: { value: number | null } | null; sessions: { value: number; change: number | null } | null; qualified_leads: { value: number; valid: number; rate: number | null; cohort: string }; attributed_revenue: { by_currency: Record<string, string>; model_version: string } | null; open_alerts: number };
  approvals: Approval[];
  reports: { id: string; kind: string; status: string; title: string; created_by_name: string; created_at: string; period_start: string | null; period_end: string | null }[];
  schedules: Schedule[];
  history: QueryRow[];
  can: { ask: boolean; report: boolean; approve_recipients: boolean; revenue: boolean };
}
interface ReportDetail { id: string; kind: string; status: string; created_by_name: string; created_at: string; period_start: string | null; period_end: string | null; content: { title: string; period: { start: string; end: string; previous?: { start: string; end: string } }; metrics: { key: string; label: string; value: number | null; previous: number | null; change?: { change: number | null; reason_null: string | null }; source: string; data_through: string | null; snapshot_id: string | null }[]; highlights: { kind: string; text: string; evidence: string[] }[]; notes: string[] }; evidence: { type: string; id: string; data_through?: string | null }[]; export: { pdf: string; reason: string } }

const SUGGEST = ["Tuần này SEO cần ưu tiên gì?", "Clicks và CTR 28 ngày qua?", "Lead đủ chuẩn tháng này bao nhiêu?", "Có việc gì chờ tôi duyệt?", "Đối thủ X doanh thu bao nhiêu?"];
const TYPE_LABEL: Record<string, string> = { changeset: "Thay đổi website", goal: "KPI", policy: "Policy tự động", lesson: "Bài học" };
const SCHED_STATUS: Record<string, { label: string; tone: Tone }> = { draft: { label: "Nháp", tone: "neutral" }, active: { label: "Đã kích hoạt", tone: "success" }, paused: { label: "Tạm dừng", tone: "warning" } };
const KIND_LABEL: Record<string, string> = { weekly_seo: "SEO tổng hợp", leads_crm: "Lead và CRM", technical: "Kỹ thuật" };
const METRIC_OPTIONS: Record<string, string> = { gsc_clicks: "Clicks GSC", gsc_impressions: "Impressions GSC", gsc_ctr: "CTR GSC", qualified_leads: "Lead đủ chuẩn", confirmed_orders: "Đơn xác nhận", attributed_revenue: "Doanh thu phân bổ", technical_issues: "Lỗi kỹ thuật", open_alerts: "Cảnh báo mở" };
const CRON_PRESET: Record<string, string> = { "0 8 * * 1": "Thứ Hai hằng tuần, 08:00", "0 8 1 * *": "Ngày 1 hằng tháng, 08:00", "0 8 * * *": "Hằng ngày, 08:00" };

function humanCron(c: string | null) {
  if (!c) return "Chưa đặt";
  return CRON_PRESET[c] ?? c;
}

export default function AssistantPage() {
  const { session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ report: "", evidence: "" });
  const [siteId, setSiteId] = React.useState<string>("");
  const home = useApi<Home>(`/assistant/home${qs({ site_id: siteId || null })}`);
  const report = useApi<ReportDetail>(url.report ? `/reports/${url.report}` : null);
  const [question, setQuestion] = React.useState("");
  const [latest, setLatest] = React.useState<QueryRow | null>(null);
  const [mobile, setMobile] = React.useState(false);
  const [sched, setSched] = React.useState<Schedule | "new" | null>(null);
  const [reportJob, setReportJob] = React.useState<string | null>(null);
  const ask = useAction(async (key: string, q: string) => api.post<QueryRow>("/assistant/queries", { question: q, ...(siteId ? { site_id: siteId } : {}) }, key));
  const mkReport = useAction(async (key: string) => api.post<{ report_run_id: string; job_id: string; title: string }>("/reports", { kind: "weekly_seo", definition_id: "rpt_def_weekly_seo", ...(siteId ? { site_id: siteId } : {}) }, key));
  const schedAct = useAction(async (key: string, s: Schedule, action: string) => api.post<{ status: string }>(`/report-schedules/${s.id}/${action}`, { expected_version: s.version }, key));
  const sites = session?.current?.sites ?? [];

  const submit = async (q: string) => {
    const text = q.trim();
    if (text.length < 3) return;
    const r = await ask.run(text);
    if (r) {
      setLatest(r.data);
      setQuestion("");
      home.reload();
    }
  };
  const evidenceOf = (a: Answer | undefined) => a?.citations ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Trợ lý CEO và báo cáo di động"
        subtitle="Hỏi đáp có nguồn, báo cáo định kỳ và duyệt theo quyền trên di động."
        actions={
          <>
            <Button icon={<CalendarClock className="h-4 w-4" />} disabledReason={home.data && !home.data.can.report ? "Cần quyền quản lý báo cáo" : null} onClick={() => setSched("new")}>Soạn lịch báo cáo</Button>
            <Button icon={<Download className="h-4 w-4" />} disabledReason="Xuất PDF phía máy chủ chưa hỗ trợ; mở báo cáo và dùng In của trình duyệt">Xuất PDF</Button>
            <Button variant="primary" icon={<Smartphone className="h-4 w-4" />} onClick={() => setMobile(true)}>Xem mobile</Button>
          </>
        }
      />
      <MetaBar meta={home.meta} onRefresh={home.reload} />
      <ApiState state={home}>
        {(h) => {
          const conv = [...h.history].reverse();
          const shown = latest ?? h.history[0] ?? null;
          return (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
              <div className="order-first space-y-5 xl:order-last">
                <MobileSummary h={h} />
              </div>
              <div className="space-y-5 xl:col-span-2">
                <Card title="Trợ lý CEO" subtitle="Trả lời bằng số tính từ dữ liệu nguồn; câu hỏi ngoài dữ liệu sẽ được từ chối" icon={<MessageSquare className="h-4 w-4" />} actions={
                  <><label htmlFor="as-site" className="sr-only">Website</label><Select id="as-site" className="h-9 w-52" value={siteId || h.site.id} onChange={(e) => { setSiteId(e.target.value); setLatest(null); }}>{sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select></>
                }>
                  <div className="max-h-[420px] space-y-3 overflow-y-auto pr-1" aria-live="polite">
                    {conv.length ? conv.map((q) => <Exchange key={q.id} q={q} onEvidence={() => setUrl({ evidence: q.id })} />) : <EmptyState title="Chưa có câu hỏi" description="Hỏi về clicks, CTR, lead đủ chuẩn, doanh thu phân bổ, cảnh báo, việc chờ duyệt hoặc ưu tiên tuần này." />}
                    {latest && !h.history.some((x) => x.id === latest.id) ? <Exchange q={latest} onEvidence={() => setUrl({ evidence: latest.id })} /> : null}
                  </div>
                  <form className="mt-4 space-y-2" onSubmit={(e) => { e.preventDefault(); void submit(question); }}>
                    <label htmlFor="as-q" className="text-sm font-semibold text-navy">Câu hỏi</label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input id="as-q" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ví dụ: Tuần này SEO cần ưu tiên gì?" maxLength={500} />
                      <Button type="submit" variant="primary" icon={<Send className="h-4 w-4" />} loading={ask.pending} disabledReason={question.trim().length < 3 ? "Nhập câu hỏi ít nhất 3 ký tự" : null}>Hỏi AI</Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">{SUGGEST.map((s) => <button key={s} type="button" onClick={() => void submit(s)} className="rounded-full border border-border bg-surface px-3 py-1 text-xs text-navy hover:border-primary focus-visible:outline-2 focus-visible:outline-primary">{s}</button>)}</div>
                    <ActionError error={ask.error} />
                  </form>
                  {shown ? <p className="mt-2 text-xs text-muted">Câu trả lời gần nhất có {shown.answer.citations.length} nguồn · <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setUrl({ evidence: shown.id })}>Mở bằng chứng</button></p> : null}
                </Card>

                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <Card title="Báo cáo đã tạo" subtitle="Nội dung kèm bằng chứng và ngày dữ liệu" actions={<Button size="sm" variant="primary" icon={<FileText className="h-4 w-4" />} loading={mkReport.pending} disabledReason={h.can.report ? null : "Cần quyền quản lý báo cáo"} onClick={async () => { const r = await mkReport.run(); if (r) { setReportJob(r.data.job_id); toast.push({ tone: "success", title: r.data.title }); home.reload(); setUrl({ report: r.data.report_run_id }); } }}>Tạo báo cáo tuần</Button>}>
                    <JobWatcher jobId={reportJob} label="Dựng báo cáo" />
                    <ul className="mt-2 divide-y divide-border">
                      {h.reports.map((r) => (
                        <li key={r.id} className="flex items-center justify-between gap-2 py-2.5">
                          <span className="min-w-0"><span className="block truncate text-sm font-semibold text-navy">{r.title}</span><span className="block text-xs text-muted">{r.created_by_name} · {dateTime(r.created_at)}</span></span>
                          <Button size="sm" onClick={() => setUrl({ report: r.id })}>Xem</Button>
                        </li>
                      ))}
                      {!h.reports.length ? <li className="py-4 text-sm text-muted">Chưa có báo cáo</li> : null}
                    </ul>
                    <ActionError error={mkReport.error} />
                  </Card>
                  <Card title="Báo cáo định kỳ" subtitle="Người nhận phải được duyệt; gửi email thật chưa hỗ trợ">
                    <ul className="space-y-3">
                      {h.schedules.map((s) => (
                        <li key={s.id} className="rounded-lg border border-border p-3 text-sm">
                          <p className="flex flex-wrap items-center gap-1.5"><span className="font-semibold text-navy">{s.name}</span><StatusBadge tone={SCHED_STATUS[s.status]?.tone ?? "neutral"}>{SCHED_STATUS[s.status]?.label ?? s.status}</StatusBadge>{s.recipients_approved ? <Chip tone="success">Người nhận đã duyệt</Chip> : <Chip tone="warning">Người nhận chưa duyệt</Chip>}</p>
                          <p className="mt-1 text-xs text-muted">{humanCron(s.schedule_cron)} · {s.recipients ? s.recipients.join(", ") : `${s.recipients_count} người nhận`}{s.recipients_approved_by_name ? ` · duyệt bởi ${s.recipients_approved_by_name}` : ""}</p>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <Button size="sm" disabledReason={!h.can.approve_recipients ? "Chỉ Owner hoặc quản trị thành viên duyệt người nhận" : s.recipients_approved ? "Danh sách hiện tại đã được duyệt" : null} onClick={async () => { const r = await schedAct.run(s, "approve-recipients"); if (r) { toast.push({ tone: "success", title: "Đã duyệt người nhận" }); home.reload(); } }}>Duyệt người nhận</Button>
                            <Button size="sm" variant="primary" disabledReason={!h.can.report ? "Cần quyền quản lý báo cáo" : !s.recipients_approved ? "Người nhận chưa được duyệt bởi người có quyền" : s.status === "active" ? "Đã kích hoạt" : null} onClick={async () => { const r = await schedAct.run(s, "activate"); if (r) { toast.push({ tone: "success", title: "Đã kích hoạt lịch", detail: "Chỉ lưu cấu hình; gửi email thật chưa hỗ trợ" }); home.reload(); } }}>Kích hoạt</Button>
                            <Button size="sm" disabledReason={!h.can.report ? "Cần quyền quản lý báo cáo" : s.status !== "active" ? "Lịch chưa kích hoạt" : null} onClick={async () => { const r = await schedAct.run(s, "pause"); if (r) { toast.push({ tone: "success", title: "Đã tạm dừng lịch" }); home.reload(); } }}>Tạm dừng</Button>
                            <Button size="sm" variant="ghost" disabledReason={h.can.report ? null : "Cần quyền quản lý báo cáo"} onClick={() => setSched(s)}>Sửa</Button>
                            <Button size="sm" variant="ghost" icon={<Send className="h-3.5 w-3.5" />} disabledReason={s.delivery.reason}>Gửi ngay</Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                    <ActionError error={schedAct.error} />
                  </Card>
                </div>
                <Notice tone="info">AI luôn kèm nguồn và thời điểm dữ liệu. Báo cáo không được gửi ra ngoài khi chưa cấu hình và duyệt người nhận. Không cam kết thứ hạng hay doanh thu.</Notice>
              </div>
            </div>
          );
        }}
      </ApiState>

      <Drawer open={Boolean(url.evidence)} onClose={() => setUrl({ evidence: null })} title="Bằng chứng và nguồn" width={460}>
        {(() => {
          const q = latest?.id === url.evidence ? latest : home.data?.history.find((x) => x.id === url.evidence);
          if (!q) return <EmptyState title="Không tìm thấy câu trả lời" />;
          return (
            <div className="space-y-3 text-sm">
              <p className="font-semibold text-navy">{q.question}</p>
              {evidenceOf(q.answer).length ? evidenceOf(q.answer).map((c) => (
                <div key={`${c.source}-${c.data_through}`} className="rounded-lg border border-border px-3 py-2">
                  <p className="font-semibold text-navy">{c.source}</p>
                  <p className="text-xs text-muted">Dữ liệu tới {labelOfDate(c.data_through)}{c.snapshot_id ? ` · snapshot ${c.snapshot_id}` : ""}</p>
                </div>
              )) : <Notice tone="warning">Không có nguồn: câu hỏi đã được từ chối vì thiếu dữ liệu.</Notice>}
              {q.answer.facts.length ? <KeyValue items={q.answer.facts.map((f) => ({ label: f.label, value: <span title={f.definition}>{f.display}</span> }))} /> : null}
              <p className="text-xs text-muted">Hỏi lúc {dateTime(q.created_at)}</p>
            </div>
          );
        })()}
      </Drawer>

      <Drawer open={Boolean(url.report)} onClose={() => setUrl({ report: null })} title="Báo cáo" width={640}>
        <ApiState state={report}>
          {(r) => (
            <div className="space-y-4 text-sm print:text-black">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><p className="text-lg font-bold text-navy">{r.content.title}</p><p className="text-xs text-muted">{r.created_by_name} · {dateTime(r.created_at)} · so với {labelOfDate(r.content.period.previous?.start)} đến {labelOfDate(r.content.period.previous?.end)}</p></div>
                <div className="flex gap-2 print:hidden"><Button size="sm" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>In báo cáo</Button><Button size="sm" disabledReason={r.export.reason}>Xuất PDF</Button></div>
              </div>
              <MiniTable caption="Chỉ số báo cáo" rowKey={(m) => m.key} rows={r.content.metrics} dense columns={[
                { key: "l", header: "Chỉ số", cell: (m) => m.label },
                { key: "v", header: "Tuần này", align: "right", cell: (m) => (m.key === "gsc_ctr" ? percent(m.value, 2) : number(m.value)) },
                { key: "p", header: "Tuần trước", align: "right", cell: (m) => (m.previous === null ? "N/A" : m.key === "gsc_ctr" ? percent(m.previous, 2) : number(m.previous)) },
                { key: "c", header: "Thay đổi", align: "right", cell: (m) => (m.change ? (m.change.change === null ? <span className="text-xs text-muted">{m.change.reason_null}</span> : signedPercent(m.change.change)) : "N/A") },
                { key: "s", header: "Nguồn", cell: (m) => <span className="text-xs">{m.source} · tới {labelOfDate(m.data_through)}{m.snapshot_id ? ` · ${m.snapshot_id}` : ""}</span> }
              ]} />
              <section>
                <h3 className="font-semibold text-navy">Điểm chính</h3>
                <ul className="mt-1 space-y-1">{r.content.highlights.map((x) => <li key={x.text} className="flex flex-wrap items-center gap-1.5"><Chip tone={x.kind === "hypothesis" ? "ai" : "info"}>{x.kind === "hypothesis" ? "Giả thuyết" : "Sự thật"}</Chip><span>{x.text}</span><span className="text-xs text-muted">({x.evidence.join(", ")})</span></li>)}</ul>
              </section>
              <section>
                <h3 className="font-semibold text-navy">Bằng chứng</h3>
                <ul className="mt-1 text-xs text-muted">{r.evidence.map((e) => <li key={`${e.type}-${e.id}`}>• {e.type}: {e.id}{e.data_through ? ` · dữ liệu tới ${labelOfDate(e.data_through)}` : ""}</li>)}</ul>
              </section>
              <ul className="text-xs text-muted">{r.content.notes.map((n) => <li key={n}>• {n}</li>)}</ul>
            </div>
          )}
        </ApiState>
      </Drawer>

      <Modal open={mobile} onClose={() => setMobile(false)} title="Xem báo cáo trên mobile" size="md">
        <div className="mx-auto w-full max-w-[390px] rounded-[28px] border-4 border-navy/80 bg-bg p-3">
          {home.data ? <MobileSummary h={home.data} compact /> : null}
        </div>
        <p className="mt-2 text-center text-xs text-muted">Giao diện duyệt trên di động luôn mở chứng cứ trước khi quyết định.</p>
      </Modal>

      {sched && home.data ? <ScheduleModal s={sched === "new" ? null : sched} siteId={siteId || home.data.site.id} sites={sites} onClose={() => setSched(null)} onDone={() => { setSched(null); home.reload(); }} /> : null}
    </div>
  );
}

function Exchange({ q, onEvidence }: { q: QueryRow; onEvidence: () => void }) {
  return (
    <div className="space-y-2">
      <div className="flex justify-end"><p className="max-w-[85%] rounded-lg bg-primary-soft px-3 py-2 text-sm text-navy">{q.question}</p></div>
      <AIResponse sources={q.answer.citations.map((c) => ({ label: `${c.source} · tới ${labelOfDate(c.data_through)}`, ref: `${q.id}-${c.source}-${c.data_through}`, onOpen: onEvidence }))}>
        {q.status === "abstained" ? <p className="font-semibold text-warning">Không trả lời: {q.answer.abstain_reason}</p> : null}
        <p>{q.answer.text}</p>
        {q.answer.items?.length ? (
          <ol className="mt-2 space-y-1.5">
            {q.answer.items.map((it) => (
              <li key={it.title} className="rounded-md border border-border bg-surface px-3 py-2">
                <p className="font-semibold text-navy">{it.href ? <Link href={it.href} className="hover:underline">{it.title}</Link> : it.title}</p>
                <p className="text-xs text-muted">{it.detail}</p>
                <p className="text-[11px] text-muted">Bằng chứng: {it.evidence.join(", ")}</p>
              </li>
            ))}
          </ol>
        ) : null}
        <p className="mt-1 text-[11px] text-muted">{dateTime(q.created_at)}</p>
      </AIResponse>
    </div>
  );
}

function MobileSummary({ h, compact }: { h: Home; compact?: boolean }) {
  const k = h.kpis;
  const rev = k.attributed_revenue?.by_currency.VND;
  const tiles = [
    { label: "Clicks", value: k.clicks ? number(k.clicks.value) : "N/A", change: k.clicks?.change ?? null, note: k.clicks ? null : "Chưa có GSC" },
    { label: "Impressions", value: k.impressions ? number(k.impressions.value) : "N/A", change: k.impressions?.change ?? null, note: null },
    { label: "Lead đủ chuẩn (CRM)", value: number(k.qualified_leads.value), change: null, note: `${percent(k.qualified_leads.rate)} của ${number(k.qualified_leads.valid)}` },
    { label: "Doanh thu phân bổ", value: rev ? money(rev) : h.can.revenue ? "N/A" : "Ẩn", change: null, note: h.can.revenue ? "Theo mô hình, không phải gia tăng" : "Cần quyền xem doanh thu" },
    { label: "Cảnh báo mở", value: number(k.open_alerts), change: null, note: null }
  ];
  return (
    <>
      <Card title={compact ? "Báo cáo SEO" : "Tóm tắt KPI"} subtitle={`${labelOfDate(h.period.start)} đến ${labelOfDate(h.period.end)} · ${h.site.domain}`} bodyClassName="p-3">
        <ul className="grid grid-cols-2 gap-2">
          {tiles.map((t) => (
            <li key={t.label} className="rounded-md border border-border px-3 py-2">
              <p className="text-xs text-muted">{t.label}</p>
              <p className="text-lg font-bold text-navy tabular-nums">{t.value}</p>
              {t.change !== null ? <p className={`text-xs ${t.change >= 0 ? "text-success" : "text-danger"}`}>{signedPercent(t.change)} so kỳ trước</p> : t.note ? <p className="text-[11px] text-muted">{t.note}</p> : null}
            </li>
          ))}
        </ul>
        {h.snapshot ? <p className="mt-2 text-[11px] text-muted">Snapshot {h.snapshot.id} · dữ liệu tới {labelOfDate(h.snapshot.data_through)}</p> : null}
      </Card>
      <Card title={`Việc cần duyệt (${h.approvals.length})`} subtitle="Mở chứng cứ trước khi quyết định; không duyệt trên màn này" icon={<Bell className="h-4 w-4" />} bodyClassName="p-3">
        {h.approvals.length ? (
          <ul className="space-y-2">
            {h.approvals.map((a) => (
              <li key={`${a.type}-${a.id}`} className="rounded-md border border-border px-3 py-2">
                <p className="flex flex-wrap items-center gap-1.5"><Chip tone="info">{TYPE_LABEL[a.type] ?? a.type}</Chip>{a.risk ? <Chip tone={a.risk === "high" || a.risk === "critical" ? "danger" : "warning"}>Rủi ro {a.risk}</Chip> : null}</p>
                <p className="mt-1 text-sm font-semibold text-navy">{a.title}</p>
                <p className="text-xs text-muted">{a.summary}</p>
                <p className="text-[11px] text-muted">Chứng cứ: {a.evidence.join(", ")}</p>
                <Link href={a.href} className="mt-1.5 inline-flex h-9 w-full items-center justify-center rounded-md border border-border-strong bg-surface text-sm font-semibold text-navy hover:bg-subtle">Xem chứng cứ và chi tiết</Link>
              </li>
            ))}
          </ul>
        ) : <EmptyState title="Không có việc chờ duyệt trong phạm vi quyền của bạn" />}
      </Card>
    </>
  );
}

function ScheduleModal({ s, siteId, sites, onClose, onDone }: { s: Schedule | null; siteId: string; sites: { id: string; domain: string }[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState(() => ({
    name: s?.name ?? "",
    kind: s?.kind ?? "weekly_seo",
    metrics: s?.metric_scope.metrics ?? ["gsc_clicks", "gsc_impressions", "qualified_leads"],
    site_id: s?.metric_scope.site_id ?? siteId,
    recipients: (s?.recipients ?? []).join("\n"),
    cron: s?.schedule_cron ?? "0 8 * * 1",
    timezone: s?.timezone ?? "Asia/Ho_Chi_Minh"
  }));
  const recipients = f.recipients.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
  const act = useAction(async (key: string) => api.post<{ id: string; note?: string | null }>("/report-schedules", { ...(s ? { id: s.id, expected_version: s.version } : {}), name: f.name, kind: f.kind, metrics: f.metrics, site_id: f.site_id, recipients, schedule_cron: f.cron, timezone: f.timezone }, key), { silent: true });
  const invalid = f.name.trim().length < 3 ? "Tên tối thiểu 3 ký tự" : !f.metrics.length ? "Chọn ít nhất một chỉ số" : !recipients.length ? "Cần ít nhất một người nhận" : null;
  return (
    <Modal open onClose={onClose} title={s ? "Sửa lịch báo cáo" : "Soạn lịch báo cáo"} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={invalid} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu lịch báo cáo", detail: r.data.note ?? "Chờ duyệt người nhận trước khi kích hoạt" }); onDone(); } }}>Lưu cấu hình</Button></>}>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Tên báo cáo" required htmlFor="sc-n"><Input id="sc-n" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Loại" required htmlFor="sc-k"><Select id="sc-k" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Website" required htmlFor="sc-s"><Select id="sc-s" value={f.site_id} onChange={(e) => setF({ ...f, site_id: e.target.value })}>{sites.map((x) => <option key={x.id} value={x.id}>{x.domain}</option>)}</Select></Field>
        <Field label="Tần suất" required htmlFor="sc-c" hint="Cron 5 trường theo múi giờ báo cáo"><Select id="sc-c" value={CRON_PRESET[f.cron] ? f.cron : "custom"} onChange={(e) => setF({ ...f, cron: e.target.value === "custom" ? "" : e.target.value })}>{Object.entries(CRON_PRESET).map(([k, v]) => <option key={k} value={k}>{v}</option>)}<option value="custom">Tuỳ chỉnh</option></Select></Field>
        {!CRON_PRESET[f.cron] ? <Field label="Cron tuỳ chỉnh" htmlFor="sc-cc"><Input id="sc-cc" value={f.cron} onChange={(e) => setF({ ...f, cron: e.target.value })} placeholder="0 8 * * 1" /></Field> : null}
        <Field label="Múi giờ" htmlFor="sc-tz"><Input id="sc-tz" value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></Field>
        <fieldset className="md:col-span-2"><legend className="mb-1 text-sm font-semibold text-navy">Chỉ số</legend><div className="flex flex-wrap gap-4">{Object.entries(METRIC_OPTIONS).map(([k, v]) => <Checkbox key={k} label={v} checked={f.metrics.includes(k)} onChange={(c) => setF({ ...f, metrics: c ? [...f.metrics, k] : f.metrics.filter((x) => x !== k) })} />)}</div></fieldset>
        <Field label="Người nhận (email, mỗi dòng một địa chỉ)" required htmlFor="sc-r" className="md:col-span-2" hint="Đổi người nhận sau khi duyệt sẽ tạm dừng lịch và cần duyệt lại"><Textarea id="sc-r" rows={3} value={f.recipients} onChange={(e) => setF({ ...f, recipients: e.target.value })} /></Field>
      </div>
      <div className="mt-3 space-y-2">
        <Notice tone="warning" title="Gửi email thật chưa hỗ trợ">Hệ thống chỉ lưu cấu hình lịch và người nhận; không gửi báo cáo ra ngoài.</Notice>
        <ActionError error={act.error} />
      </div>
    </Modal>
  );
}
