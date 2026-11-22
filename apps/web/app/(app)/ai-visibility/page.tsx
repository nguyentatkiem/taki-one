"use client";
/**
 * S34 Hiện diện trên tìm kiếm AI (/ai-visibility) · nhóm G5. Ảnh tham chiếu docs/spec/ui/SEO_34.jpg.
 * Ba tab tách biệt: Báo cáo nền tảng / Bộ câu hỏi mẫu / Traffic giới thiệu. Tỷ lệ trong mẫu = có citation /
 * response hợp lệ (T028: 5/16, lỗi ngoài mẫu số). Không gộp surface thành "độ phủ AI"; so kỳ chỉ khi tương thích.
 */
import * as React from "react";
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, ExternalLink, GitCompare, Layers, MessageSquare, Play, Target, Upload } from "lucide-react";
import { AIResponse, Button, Card, DataTable, EmptyState, Field, IntervalBar, KeyValue, Modal, Notice, Select, StatusBadge, Tabs, useToast, type Column } from "@taki/design-system";
import type { RatioResult } from "@taki/domain";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ModuleOffState, SiteSelect, Stat, isModuleOff, shortUrl, useSiteSelection, type ModuleOff } from "@/components/g5-common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money, number, percent, signedPercent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Counts { requested: number; collected: number; eligible: number; errors: number; skipped: number; unsupported: number; cited: number; rate: RatioResult; mentions: number; mention_only: number; mention_rate: RatioResult; interval: { low: number; high: number; method: string; n: number } | null; interval_note: string | null; definition: string }
interface Run { id: string; surface: string; surface_label: string; provider: string; model: string | null; collection_method: string; method_version: string; prompt_set_id: string; prompt_set_version: string; locale: string; geography: string | null; repetitions: number; status: string; started_at: string | null; finished_at: string | null; created_by: string | null; counts: Counts }
interface Resp { id: string; prompt_item_id: string; stage: string; stage_label: string; exact_prompt: string; repetition: number; status: string; error: string | null; excerpt: string | null; brand_mentioned: boolean; site_cited: boolean; collected_at: string; citations: { kind: string; url: string | null; domain: string | null; name: string | null; position: number | null; is_own: boolean }[] }
interface Detail {
  run: Run; responses: Resp[];
  stages: { stage: string; label: string; requested: number; eligible: number; errors: number; cited: number; rate: RatioResult }[];
  cited_pages: { url: string; citations: number }[]; competitor_citations: { domain: string; citations: number }[];
  comparison: { previous_run_id: string; previous: { prompt_set_version: string; method_version: string; model: string | null; finished_at: string | null; counts: Counts }; comparable: boolean; reasons: string[]; warnings: string[]; delta: number | null; delta_reason_null: string | null } | null;
  hypotheses: { text: string; evidence: string; hypothesis: true }[];
}
interface AiData {
  module_enabled: true;
  site: { id: string; domain: string };
  layers: {
    first_party: { label: string; platforms: { platform: string; connection: string | null; connection_status: string; capability: string; status: string; note: string | null; data: null }[]; import: { enabled: boolean; disabled_reason: string } };
    referral: { label: string; available: boolean; reason?: string; period?: { start: string; end: string; prev_start: string; prev_end: string }; source_system?: string; definition?: string; data_through?: string | null; totals: { sessions: number; engaged_sessions: number; key_events: number; previous_sessions: number } | null; by_referrer: { referrer: string; sessions: number; engaged_sessions: number; key_events: number; previous_sessions: number | null; change: number | null; change_reason_null: string | null }[]; landing_pages: { referrer: string; landing_page: string | null; sessions: number; key_events: number }[]; note?: string };
  };
  surfaces: { surface: string; label: string; runs: number; latest_run_id: string | null; latest: Counts | null }[];
  runs: Run[];
  selected: Detail | null;
  prompt_sets: { id: string; name: string; version: string; locale: string; geography: string | null; purpose: string; locked: boolean; items: { id: string; stage: string; stage_label: string; exact_prompt: string }[] }[];
  run_form: { capability: { status: string; connection: string | null }; supported_surfaces: string[]; unsupported_surfaces: Record<string, string>; budget: { id: string; currency: string; period_month: string; cap_minor: string | null; available_minor: string | null; unit_cost_minor: string | null; visible: boolean } | null };
}

const STATUS_TONE: Record<string, "success" | "danger" | "warning" | "neutral"> = { ok: "success", error: "danger", skipped: "neutral", unsupported: "warning" };
const STATUS_TEXT: Record<string, string> = { ok: "Hợp lệ", error: "Lỗi", skipped: "Bỏ qua", unsupported: "Không hỗ trợ" };
const pct2 = (v: number | null | undefined) => percent(v ?? null, 2);

export default function AiVisibilityPage() {
  const { can } = useSession();
  const toast = useToast();
  const site = useSiteSelection();
  const [f, setF] = useUrlState({ tab: "sampled", run: "", resp: "" });
  const state = useApi<AiData | ModuleOff>(`/visibility-results${qs({ site_id: site.siteId || null, run_id: f.run || null })}`);
  const [runOpen, setRunOpen] = React.useState(false);
  const [cmpOpen, setCmpOpen] = React.useState(false);
  const [form, setForm] = React.useState({ prompt_set_id: "", surface: "model_api", repetitions: "2" });
  const runAct = useAction(async (key: string, body: Record<string, unknown>) => api.post<{ run_id: string; status: string; requested: number; eligible: number; errors: number; note: string }>("/visibility-runs", body, key));

  return (
    <div className="space-y-5">
      <PageHeader
        title="Hiện diện trên tìm kiếm AI"
        subtitle="Đo mức được nhắc tên, được dẫn nguồn (citation) và traffic giới thiệu từ nền tảng AI theo từng nguồn có thể kiểm chứng."
        actions={<SiteSelect value={site.siteId} onChange={site.setSiteId} sites={site.sites} />}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(raw) => {
          if (isModuleOff(raw)) return <ModuleOffState data={raw} />;
          const d = raw;
          const sel = d.selected;
          const c = sel?.run.counts;
          const resp = sel?.responses ?? [];
          const idx = Math.max(0, resp.findIndex((r) => r.id === f.resp));
          const cur = resp[idx] ?? null;
          const sets = d.prompt_sets.filter((s) => s.locked);
          const setChosen = d.prompt_sets.find((s) => s.id === (form.prompt_set_id || sets[0]?.id));
          const requested = setChosen ? setChosen.items.length * Number(form.repetitions || 1) : 0;
          const unit = d.run_form.budget?.unit_cost_minor ? BigInt(d.run_form.budget.unit_cost_minor) : null;
          const est = unit !== null ? unit * BigInt(requested) : null;
          const avail = d.run_form.budget?.available_minor ? BigInt(d.run_form.budget.available_minor) : null;
          const runDisabled = !can("ai_visibility.run") ? "Cần quyền chạy đo hiện diện AI" : !d.run_form.budget ? "Chưa có ngân sách nhóm ai_visibility cho tháng này" : !sets.length ? "Chưa có bộ câu hỏi đã khoá" : null;
          const columns: Column<Resp>[] = [
            { key: "n", header: "#", cell: (r) => <span className="text-muted">{resp.indexOf(r) + 1}</span> },
            { key: "prompt", header: "Prompt (câu hỏi mẫu)", cell: (r) => <span className="block max-w-[320px]"><span className="font-medium text-navy">{r.exact_prompt}</span><span className="block text-xs text-muted">{r.stage_label} · lần {r.repetition}</span></span> },
            { key: "status", header: "Trạng thái", cell: (r) => <StatusBadge tone={STATUS_TONE[r.status] ?? "neutral"} title={r.error ?? undefined}>{STATUS_TEXT[r.status] ?? r.status}</StatusBadge> },
            { key: "citation", header: "Citation", align: "center", cell: (r) => (r.status !== "ok" ? <span className="text-xs text-muted">Ngoài mẫu số</span> : r.site_cited ? <StatusBadge tone="success">Có</StatusBadge> : <StatusBadge tone="neutral" icon={false}>Không</StatusBadge>) },
            { key: "mention", header: "Nhắc tên", align: "center", hideable: true, cell: (r) => (r.status !== "ok" ? "" : r.brand_mentioned ? "Có" : "Không") },
            { key: "evidence", header: "Bằng chứng", cell: (r) => { const own = r.citations.find((x) => x.kind === "citation" && x.is_own); return own?.url ? <span className="inline-flex max-w-[200px] items-center gap-1 truncate text-primary"><ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />{shortUrl(own.url)}</span> : <span className="text-muted">Không có</span>; } }
          ];
          return (
            <>
              <Tabs
                tabs={[{ key: "first_party", label: d.layers.first_party.label }, { key: "sampled", label: "Bộ câu hỏi mẫu" }, { key: "referral", label: d.layers.referral.label }]}
                value={(["first_party", "sampled", "referral"].includes(f.tab) ? f.tab : "sampled") as "first_party" | "sampled" | "referral"}
                onChange={(v) => setF({ tab: v })}
              />

              {f.tab === "first_party" ? (
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                  <Card title="Báo cáo nền tảng" subtitle="Lớp đo first-party: chỉ hiển thị khi API/định dạng đã kiểm chứng" className="xl:col-span-2" actions={<Button icon={<Upload className="h-4 w-4" />} disabledReason={d.layers.first_party.import.disabled_reason}>Nhập báo cáo nguồn</Button>}>
                    <ul className="space-y-3">
                      {d.layers.first_party.platforms.map((p) => (
                        <li key={p.platform} className="rounded-md border border-border p-4">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-semibold text-navy">{p.platform}</p>
                            <StatusBadge tone={p.status === "supported" ? "success" : p.status === "unsupported" ? "danger" : "warning"}>Capability: {p.status === "unknown" ? "chưa xác minh" : p.status}</StatusBadge>
                          </div>
                          <p className="mt-1 text-sm text-muted">Kết nối: {p.connection ?? "chưa có"} ({p.connection_status === "connected" ? "đã kết nối" : p.connection_status === "not_connected" ? "chưa kết nối" : p.connection_status})</p>
                          <p className="mt-1 text-sm text-text">{p.note}</p>
                          <p className="mt-2 text-sm font-semibold text-navy">Dữ liệu: N/A (chưa có nguồn kiểm chứng, không hiển thị 0)</p>
                        </li>
                      ))}
                    </ul>
                  </Card>
                  <Card title="Vì sao chưa có số" icon={<AlertCircle className="h-5 w-5" aria-hidden />}>
                    <p className="text-sm text-text">Giao diện nền tảng có báo cáo không đồng nghĩa API đã cung cấp mọi trường. Hệ thống không tự suy endpoint; khi capability được kiểm chứng, số liệu sẽ hiện với nguồn, kỳ và phạm vi riêng.</p>
                    <Notice tone="info" className="mt-3">Báo cáo nền tảng, bộ câu hỏi mẫu và traffic giới thiệu là ba lớp đo khác nhau, không cộng thành một chỉ số.</Notice>
                  </Card>
                </div>
              ) : null}

              {f.tab === "referral" ? (
                d.layers.referral.available && d.layers.referral.totals ? (
                  <div className="space-y-5">
                    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                      <Stat label="Phiên từ trợ lý AI" value={number(d.layers.referral.totals.sessions)} hint={`Kỳ trước ${number(d.layers.referral.totals.previous_sessions)}`} />
                      <Stat label="Phiên tương tác" value={number(d.layers.referral.totals.engaged_sessions)} />
                      <Stat label="Sự kiện chính" value={number(d.layers.referral.totals.key_events)} />
                      <Stat label="Dữ liệu tới" value={d.layers.referral.data_through?.split("-").reverse().join("/") ?? "N/A"} hint={d.layers.referral.source_system} />
                    </div>
                    <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                      <Card title="Theo nguồn giới thiệu" subtitle={d.layers.referral.definition}>
                        <DataTable rows={d.layers.referral.by_referrer} rowKey={(r) => r.referrer} caption="Traffic giới thiệu theo nguồn" columns={[
                          { key: "ref", header: "Nguồn", cell: (r) => <span className="font-semibold text-navy">{r.referrer}</span> },
                          { key: "s", header: "Phiên", align: "right", cell: (r) => number(r.sessions) },
                          { key: "k", header: "Sự kiện chính", align: "right", cell: (r) => number(r.key_events) },
                          { key: "c", header: "So kỳ trước", align: "right", cell: (r) => (r.change === null ? <span className="text-xs text-muted" title={r.change_reason_null ?? undefined}>N/A</span> : signedPercent(r.change)) }
                        ]} footer={{ source: d.layers.referral.source_system, asOf: d.layers.referral.data_through ?? null }} />
                      </Card>
                      <Card title="Trang đích" subtitle={d.layers.referral.note}>
                        <DataTable rows={d.layers.referral.landing_pages} rowKey={(r) => `${r.referrer}-${r.landing_page}`} caption="Trang đích từ trợ lý AI" columns={[
                          { key: "p", header: "Trang", cell: (r) => <span className="block max-w-[260px] truncate">{shortUrl(r.landing_page)}</span> },
                          { key: "r", header: "Nguồn", cell: (r) => r.referrer },
                          { key: "s", header: "Phiên", align: "right", cell: (r) => number(r.sessions) }
                        ]} />
                      </Card>
                    </div>
                  </div>
                ) : <EmptyState title="Chưa có dữ liệu traffic giới thiệu" description={d.layers.referral.reason} />
              ) : null}

              {f.tab === "sampled" || !["first_party", "referral"].includes(f.tab) ? (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-end gap-3">
                    <Field label="Lần chạy" className="min-w-[260px] flex-1 sm:flex-none">
                      <Select value={sel?.run.id ?? ""} onChange={(e) => setF({ run: e.target.value, resp: null })}>
                        {d.runs.map((r) => <option key={r.id} value={r.id}>{r.surface_label} · {r.prompt_set_version}/{r.method_version} · {r.finished_at ? dateTime(r.finished_at) : r.status}</option>)}
                      </Select>
                    </Field>
                    <Button variant="primary" icon={<Play className="h-4 w-4" />} disabledReason={runDisabled} onClick={() => { setForm({ prompt_set_id: sets[0]?.id ?? "", surface: "model_api", repetitions: "2" }); setRunOpen(true); }}>Chạy mẫu</Button>
                    <Button icon={<MessageSquare className="h-4 w-4" />} disabledReason={resp.length ? null : "Lần chạy chưa có câu trả lời"} onClick={() => document.getElementById("ai-answer")?.scrollIntoView({ behavior: "smooth" })}>Xem câu trả lời</Button>
                    <Button icon={<GitCompare className="h-4 w-4" />} disabledReason={sel?.comparison ? null : "Chưa có lần chạy trước cùng surface để so sánh"} onClick={() => setCmpOpen(true)}>So sánh</Button>
                    <Button icon={<Upload className="h-4 w-4" />} disabledReason={d.layers.first_party.import.disabled_reason}>Nhập báo cáo nguồn</Button>
                  </div>
                  {sel && c ? (
                    <>
                      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
                        <Stat label="Tổng số yêu cầu" value={c.requested} hint={`${sel.run.repetitions} lần lặp · bộ ${sel.run.prompt_set_version}`} icon={<MessageSquare className="h-5 w-5" />} />
                        <Stat label="Hợp lệ (mẫu số)" value={c.eligible} hint={`${percent(c.requested ? c.eligible / c.requested : null)} số yêu cầu`} tone="good" icon={<CheckCircle2 className="h-5 w-5" />} />
                        <Stat label="Lỗi" value={c.errors} hint={`Ngoài mẫu số${c.unsupported ? ` · ${c.unsupported} không hỗ trợ` : ""}`} tone={c.errors ? "bad" : "neutral"} icon={<AlertCircle className="h-5 w-5" />} />
                        <Stat label="Có trích dẫn" value={c.cited} hint={`Nhắc tên: ${c.mentions} (${c.mention_only} chỉ nhắc, không dẫn URL)`} icon={<Layers className="h-5 w-5" />} />
                        <Stat label="Tỷ lệ trong mẫu" value={pct2(c.rate.value)} hint={c.rate.value === null ? c.rate.reason_null ?? "N/A" : `= ${c.rate.numerator} / ${c.rate.denominator} (trên số hợp lệ)`} icon={<Target className="h-5 w-5" />} />
                      </div>
                      <Notice tone="info" title={`${sel.run.surface_label} · ${sel.run.provider}${sel.run.model ? ` · ${sel.run.model}` : ""} · ${sel.run.method_version}`}>
                        {c.definition} {c.interval ? `Khoảng tin cậy ${c.interval.method}: ${pct2(c.interval.low)} đến ${pct2(c.interval.high)} (n = ${c.interval.n}).` : c.interval_note ?? ""} Kết quả của một surface, không đại diện toàn thị trường.
                      </Notice>
                      {c.interval ? <div className="max-w-xl"><IntervalBar low={c.interval.low} mid={c.rate.value ?? undefined} high={c.interval.high} min={0} max={1} format={(v) => percent(v, 1)} label="Khoảng tin cậy tỷ lệ citation trong mẫu" /></div> : null}
                      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                        <Card title={`Câu trả lời trong mẫu (${resp.length})`} subtitle="Bấm một dòng để xem trích đoạn và nguồn được dẫn" className="xl:col-span-3">
                          <DataTable columns={columns} rows={resp} rowKey={(r) => r.id} caption="Câu trả lời trong mẫu" onRowClick={(r) => setF({ resp: r.id })} dense
                            footer={{ total: resp.length, source: `${sel.run.provider} · ${sel.run.collection_method}`, asOf: sel.run.finished_at ? dateTime(sel.run.finished_at) : null }}
                            mobileCard={(r) => (
                              <div className="space-y-1 text-sm">
                                <p className="font-medium text-navy">{r.exact_prompt}</p>
                                <div className="flex flex-wrap gap-2"><StatusBadge tone={STATUS_TONE[r.status] ?? "neutral"}>{STATUS_TEXT[r.status]}</StatusBadge>{r.status === "ok" ? <StatusBadge tone={r.site_cited ? "success" : "neutral"} icon={false}>{r.site_cited ? "Có citation" : "Không citation"}</StatusBadge> : null}</div>
                              </div>
                            )} />
                        </Card>
                        <Card id="ai-answer" title="Câu trả lời từ nguồn AI" className="xl:col-span-2"
                          actions={resp.length ? (
                            <span className="inline-flex items-center gap-1 text-sm">
                              <Button size="sm" variant="ghost" aria-label="Câu trước" disabledReason={idx <= 0 ? "Đang ở câu đầu" : null} onClick={() => setF({ resp: resp[idx - 1].id })} icon={<ChevronLeft className="h-4 w-4" />} />
                              <span className="tabular-nums">{idx + 1} / {resp.length}</span>
                              <Button size="sm" variant="ghost" aria-label="Câu sau" disabledReason={idx >= resp.length - 1 ? "Đang ở câu cuối" : null} onClick={() => setF({ resp: resp[idx + 1].id })} icon={<ChevronRight className="h-4 w-4" />} />
                            </span>
                          ) : null}>
                          {cur ? (
                            <div className="space-y-3 text-sm">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-navy">{sel.run.surface_label}</span>
                                <StatusBadge tone={STATUS_TONE[cur.status] ?? "neutral"}>{STATUS_TEXT[cur.status]}</StatusBadge>
                              </div>
                              <p className="text-xs text-muted">{cur.stage_label} · lần {cur.repetition} · thu thập {dateTime(cur.collected_at)}</p>
                              <div className="rounded-md bg-subtle p-3"><p className="text-xs font-semibold text-navy">Câu hỏi chính xác</p><p className="mt-1">{cur.exact_prompt}</p></div>
                              {cur.status === "ok" ? (
                                <div className="rounded-md border border-border p-3"><p className="text-xs font-semibold text-navy">Trích đoạn câu trả lời</p><p className="mt-1 italic">{cur.excerpt ?? "Không lưu trích đoạn"}</p></div>
                              ) : <Notice tone="danger" title="Không có câu trả lời hợp lệ">{cur.error ?? "Không rõ lỗi"}. Response này nằm ngoài mẫu số.</Notice>}
                              <div>
                                <p className="text-xs font-semibold text-navy">Nguồn và nhắc tên ({cur.citations.length})</p>
                                {cur.citations.length ? (
                                  <ul className="mt-1 space-y-1">
                                    {cur.citations.map((x, i) => (
                                      <li key={i} className="flex items-center justify-between gap-2 rounded border border-border px-2 py-1.5">
                                        <span className="min-w-0 truncate">{x.kind === "citation" ? (x.url ? <a href={x.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">{shortUrl(x.url)}</a> : x.domain) : <>Nhắc tên: {x.name}</>}</span>
                                        <StatusBadge tone={x.kind === "citation" ? (x.is_own ? "success" : "info") : "neutral"} icon={false}>{x.kind === "citation" ? (x.is_own ? "Citation site" : "Citation đối thủ") : "Mention"}</StatusBadge>
                                      </li>
                                    ))}
                                  </ul>
                                ) : <p className="mt-1 text-muted">Không có nguồn được dẫn</p>}
                              </div>
                              <p className="text-xs text-muted">Câu trả lời do nền tảng tạo tại thời điểm đo, thay đổi theo thời gian, mô hình và ngữ cảnh. Khác biệt giữa các lần không phải lỗi phần mềm.</p>
                            </div>
                          ) : <EmptyState title="Chưa có câu trả lời" />}
                        </Card>
                      </div>
                      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                        <Card title="Theo giai đoạn câu hỏi" subtitle="Tỷ lệ trên response hợp lệ của từng nhóm">
                          <ul className="space-y-2 text-sm">
                            {sel.stages.map((s) => (
                              <li key={s.stage} className="flex items-center justify-between gap-2">
                                <span>{s.label}</span>
                                <span className="tabular-nums text-navy"><b>{s.rate.value === null ? "N/A" : pct2(s.rate.value)}</b> <span className="text-xs text-muted">({s.cited}/{s.eligible}{s.errors ? `, ${s.errors} lỗi` : ""})</span></span>
                              </li>
                            ))}
                          </ul>
                        </Card>
                        <Card title="Trang của site được dẫn" subtitle="Trong response hợp lệ">
                          {sel.cited_pages.length ? <ul className="space-y-1.5 text-sm">{sel.cited_pages.map((p) => <li key={p.url} className="flex justify-between gap-2"><a href={p.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-primary hover:underline">{shortUrl(p.url)}</a><b className="tabular-nums">{p.citations}</b></li>)}</ul> : <EmptyState title="Chưa có trang được dẫn" />}
                        </Card>
                        <Card title="Đối thủ được dẫn" subtitle="Domain khác được dẫn trong cùng mẫu">
                          {sel.competitor_citations.length ? <ul className="space-y-1.5 text-sm">{sel.competitor_citations.map((p) => <li key={p.domain} className="flex justify-between gap-2"><span className="truncate">{p.domain}</span><b className="tabular-nums">{p.citations}</b></li>)}</ul> : <EmptyState title="Không ghi nhận đối thủ được dẫn" />}
                        </Card>
                      </div>
                      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                        <Card title="So sánh với kỳ trước" subtitle="Chỉ so khi cùng surface, bộ mẫu, phiên bản và phương pháp">
                          {sel.comparison ? (
                            <div className="space-y-2 text-sm">
                              <StatusBadge tone={sel.comparison.comparable ? "success" : "warning"}>{sel.comparison.comparable ? "So sánh được" : "Không so sánh được"}</StatusBadge>
                              <KeyValue items={[
                                { label: "Kỳ này", value: `${pct2(c.rate.value)} (${c.cited}/${c.eligible}) · ${sel.run.prompt_set_version}/${sel.run.method_version}` },
                                { label: "Kỳ trước", value: `${pct2(sel.comparison.previous.counts.rate.value)} (${sel.comparison.previous.counts.cited}/${sel.comparison.previous.counts.eligible}) · ${sel.comparison.previous.prompt_set_version}/${sel.comparison.previous.method_version}` },
                                { label: "Chênh lệch", value: sel.comparison.delta === null ? sel.comparison.delta_reason_null ?? "N/A" : `${sel.comparison.delta > 0 ? "+" : ""}${(sel.comparison.delta * 100).toLocaleString("vi-VN", { maximumFractionDigits: 2 })} điểm %` }
                              ]} />
                              {sel.comparison.reasons.length ? <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">{sel.comparison.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
                            </div>
                          ) : <EmptyState title="Chưa có kỳ trước cùng surface" />}
                        </Card>
                        <Card title="Đề xuất tối ưu (giả thuyết)" subtitle="Dựa trên mẫu đo; cần thử nghiệm và đo lại trên bộ mẫu tương thích">
                          {sel.hypotheses.length ? (
                            <div className="space-y-2">
                              {sel.hypotheses.map((h) => <AIResponse key={h.text} hypothesis sources={[{ label: h.evidence, ref: sel.run.id }]}>{h.text}</AIResponse>)}
                            </div>
                          ) : <EmptyState title="Chưa đủ dữ liệu để nêu giả thuyết" />}
                        </Card>
                      </div>
                      <Card title="Các surface đo riêng" subtitle="Model API, SERP provider, giao diện người dùng và báo cáo nền tảng là các nguồn khác nhau; không cộng thành độ phủ chung">
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          {d.surfaces.map((s) => (
                            <button key={s.surface} type="button" onClick={() => s.latest_run_id && setF({ run: s.latest_run_id, resp: null })} className="rounded-md border border-border p-3 text-left hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary">
                              <p className="font-semibold text-navy">{s.label}</p>
                              <p className="text-sm text-muted">{s.runs} lần chạy · gần nhất: {s.latest ? `${pct2(s.latest.rate.value)} (${s.latest.cited}/${s.latest.eligible} hợp lệ, ${s.latest.errors} lỗi${s.latest.unsupported ? `, ${s.latest.unsupported} không hỗ trợ` : ""})` : "chưa có"}</p>
                            </button>
                          ))}
                        </div>
                      </Card>
                    </>
                  ) : <EmptyState title="Chưa có lần chạy mẫu" description="Tạo và khoá bộ câu hỏi, đặt ngân sách ai_visibility rồi bấm Chạy mẫu." />}
                  <Card title="Bộ câu hỏi mẫu" subtitle="Phiên bản, trạng thái khoá và câu hỏi chính xác theo giai đoạn">
                    {d.prompt_sets.length ? (
                      <div className="space-y-4">
                        {d.prompt_sets.map((s) => (
                          <details key={s.id} className="rounded-md border border-border p-3" open={s.id === sel?.run.prompt_set_id}>
                            <summary className="cursor-pointer text-sm font-semibold text-navy">{s.name} · {s.version} · {s.locale}{s.geography ? ` · ${s.geography}` : ""} <StatusBadge tone={s.locked ? "success" : "warning"} className="ml-2">{s.locked ? "Đã khoá" : "Chưa khoá"}</StatusBadge></summary>
                            <p className="mt-2 text-xs text-muted">{s.purpose}</p>
                            <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">{s.items.map((i) => <li key={i.id}><span className="text-xs font-semibold text-primary">{i.stage_label}</span> {i.exact_prompt}</li>)}</ol>
                          </details>
                        ))}
                      </div>
                    ) : <EmptyState title="Chưa có bộ câu hỏi" />}
                  </Card>
                </div>
              ) : null}

              <Modal open={cmpOpen} onClose={() => setCmpOpen(false)} title="So sánh hai kỳ đo" size="md">
                {sel?.comparison ? (
                  <div className="space-y-3 text-sm">
                    <Notice tone={sel.comparison.comparable ? "success" : "warning"} title={sel.comparison.comparable ? "Hai kỳ tương thích" : "Không so sánh được"}>
                      {sel.comparison.comparable ? "Cùng surface, bộ mẫu, phiên bản và phương pháp." : "Bộ mẫu hoặc phương pháp khác nhau nên chênh lệch tỷ lệ không có ý nghĩa; không hiển thị biến động."}
                    </Notice>
                    <ul className="list-disc space-y-1 pl-5">{sel.comparison.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                    <p className="text-xs text-muted">Kỳ trước: {sel.comparison.previous_run_id} · {sel.comparison.previous.finished_at ? dateTime(sel.comparison.previous.finished_at) : ""}</p>
                  </div>
                ) : null}
              </Modal>

              <Modal open={runOpen} onClose={() => setRunOpen(false)} title="Chạy bộ câu hỏi mẫu" size="md"
                footer={<><Button onClick={() => setRunOpen(false)}>Huỷ</Button><span className="w-3" /><Button variant="primary" loading={runAct.pending}
                  disabledReason={!setChosen ? "Chọn bộ câu hỏi đã khoá" : est !== null && avail !== null && est > avail ? "Ước tính vượt phần ngân sách còn lại; không tự nâng hạn mức" : null}
                  onClick={async () => {
                    if (!setChosen || !d.run_form.budget) return;
                    const r = await runAct.run({ site_id: d.site.id, prompt_set_id: setChosen.id, prompt_set_version: setChosen.version, surface: form.surface, collection_method: form.surface === "model_api" ? "api_sampling" : "serp_ai_overview_capture", locale: setChosen.locale, ...(setChosen.geography ? { geography: setChosen.geography } : {}), repetitions: Number(form.repetitions), budget_id: d.run_form.budget.id });
                    if (r) {
                      toast.push({ tone: "success", title: `Đã chạy mẫu: ${r.data.eligible}/${r.data.requested} hợp lệ, ${r.data.errors} lỗi`, detail: r.data.note });
                      setRunOpen(false);
                      setF({ run: r.data.run_id, resp: null, tab: "sampled" });
                    }
                  }}>Chạy mẫu</Button></>}>
                <div className="space-y-3">
                  <Field label="Bộ câu hỏi (đã khoá)" htmlFor="ai-set" required>
                    <Select id="ai-set" value={form.prompt_set_id || sets[0]?.id || ""} onChange={(e) => setForm({ ...form, prompt_set_id: e.target.value })}>
                      {sets.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.version} ({s.items.length} câu)</option>)}
                    </Select>
                  </Field>
                  <Field label="Surface" htmlFor="ai-surface" hint="Mỗi surface đo riêng; model API không đồng nhất với giao diện người dùng">
                    <Select id="ai-surface" value={form.surface} onChange={(e) => setForm({ ...form, surface: e.target.value })}>
                      <option value="model_api">Model API</option>
                      <option value="serp_provider">SERP provider (AI Overview)</option>
                      <option value="consumer_ui" disabled>Giao diện người dùng: {d.run_form.unsupported_surfaces.consumer_ui}</option>
                      <option value="first_party_report" disabled>Báo cáo nền tảng: {d.run_form.unsupported_surfaces.first_party_report}</option>
                    </Select>
                  </Field>
                  <Field label="Số lần lặp mỗi câu" htmlFor="ai-rep">
                    <Select id="ai-rep" value={form.repetitions} onChange={(e) => setForm({ ...form, repetitions: e.target.value })}>{["1", "2", "3", "4", "5"].map((n) => <option key={n} value={n}>{n}</option>)}</Select>
                  </Field>
                  <KeyValue items={[
                    { label: "Số yêu cầu", value: requested },
                    { label: "Ước tính chi phí", value: est !== null ? money(est.toString(), d.run_form.budget?.currency) : "Không có quyền xem chi phí" },
                    { label: "Ngân sách còn lại tháng", value: avail !== null ? money(avail.toString(), d.run_form.budget?.currency) : "Không có quyền xem chi phí" },
                    { label: "Capability model API", value: d.run_form.capability.status === "supported" ? "Đã xác minh" : d.run_form.capability.status }
                  ]} />
                  <Notice tone="info">Hệ thống giữ chỗ ngân sách trước khi chạy và hoàn phần dư cho yêu cầu lỗi. Vượt hạn mức sẽ bị chặn, không tự nâng hạn mức.</Notice>
                </div>
              </Modal>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
