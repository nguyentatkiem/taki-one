"use client";
/**
 * S22 Thu thập và kiểm toán kỹ thuật (/technical/crawls, docs/spec/ui/SEO_22.jpg).
 * Crawl có phạm vi, ngân sách và lý do bị chặn; bảng issue có lọc trên URL, đổi trạng thái cần bằng chứng/lý do.
 * Audit score là chỉ số nội bộ có công thức versioned, không phải điểm Google; crawl một phần không đại diện toàn site.
 */
import * as React from "react";
import { CircleStop, Filter, FolderTree, Pause, Play, Plus, ShieldCheck, Wrench } from "lucide-react";
import { Button, Card, Checkbox, ConfirmDialog, DataTable, Drawer, EmptyState, EvidencePanel, Field, Input, KeyValue, Notice, ProgressBar, RingProgress, SegmentedControl, Select, StateBadge, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CATEGORY_LABEL, ISSUE_STATUS_LABEL, IssueStatusBadge, JOB_LABEL, SEVERITY_LABEL, SevBadge, SiteSelect, UrlLink, useJobWatch, useSiteParam } from "@/components/g4-shared";
import { api, useAction, useApi, type ApiError, type UseApiState } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Run {
  id: string; mode: string; fetcher: string; seeds: string[]; allowed_hosts: string[]; excluded_paths: string[]; max_urls: number; max_depth: number; requests_per_second: number; render_budget: number; byte_budget: string; time_budget_s: number;
  state: string; partial: boolean; urls_discovered: number; urls_fetched: number; urls_blocked: number; bytes_fetched: string; issues_found: number; job_id: string | null; created_by_name: string; started_at: string | null; finished_at: string | null; created_at: string; version: number; frontier_size: number; is_recheck: boolean;
  blocked_reasons: { reason: string; count: number }[];
}
interface CrawlData {
  site: { id: string; domain: string; allowed_hosts: string[]; verified: boolean };
  runs: Run[];
  latest_full_run_id: string | null;
  status_distribution: Record<string, number>;
  blocked_samples: { url: string; blocked_reason: string }[];
  architecture: { total_urls: number; segments: { segment: string; urls: number; indexable: number; errors: number }[] };
  defaults: { seeds: string[]; excluded_paths: string[]; max_urls: number; requests_per_second: number; render_budget: number; max_rps: number };
  policy: { ssrf_guard: string; robots: string; user_agent: string };
  capabilities: { fetcher: string; live_http: boolean; live_http_reason: string | null; render: boolean; render_reason: string };
}
interface Issue {
  id: string; crawl_run_id: string | null; url_id: string | null; url: string | null; path: string | null; category: string; issue_type: string; title: string; severity: string; scope_count: number; confidence: string; evidence: Record<string, unknown>; remediation: string; verify_method: string; status: string; observed_at: string; resolved_at: string | null; resolution_proof: Record<string, unknown> | null; version: number; assignee: { id: string; name: string } | null; status_reason: string | null; status_changed_by_name: string | null; status_changed_at: string | null; allowed_transitions: string[];
}
interface IssueData {
  items: Issue[];
  facets: { category: Record<string, number>; severity: Record<string, number>; status: Record<string, number> };
  totals: { all: number; active: number };
  audit_score: { version: string; formula: string; value: number; penalty: number; counted_issues: number; partial: boolean; note: string };
  coverage: { crawl_run_id: string | null; state: string | null; partial: boolean; urls_fetched: number | null; urls_blocked: number | null; urls_discovered: number | null; inventory_urls: number; finished_at: string | null; note: string };
  assignees: { id: string; name: string; roles: string[] }[];
  can: { change: boolean; accept_risk: boolean };
}

const RUN_STATE_LABEL: Record<string, string> = { planned: "Lên kế hoạch", running: "Đang chạy", pausing: "Đang tạm dừng", paused: "Tạm dừng", completed: "Hoàn tất", cancelled: "Đã huỷ", failed: "Thất bại" };
const CONF_LABEL: Record<string, string> = { high: "Cao", medium: "Trung bình", low: "Thấp" };

export default function CrawlsPage() {
  const { can } = useSession();
  const { state, setState, siteId, sites, qsSite } = useSiteParam({ run: "", category: "", severity: "", status: "active", q: "", sort: "severity_rank", issue: "" });
  const crawl = useApi<CrawlData>(`/crawl-runs?${qsSite}`);
  const [cursor, setCursor] = React.useState<string[]>([]);
  const issueQs = new URLSearchParams({ ...(qsSite ? { site_id: siteId } : {}), ...(state.category ? { category: state.category } : {}), ...(state.severity ? { severity: state.severity } : {}), status: state.status || "active", ...(state.q ? { q: state.q } : {}), sort: state.sort || "severity_rank", limit: "25", ...(cursor.length ? { cursor: cursor[cursor.length - 1] } : {}) }).toString();
  const issues = useApi<IssueData>(`/technical-issues?${issueQs}`);
  const [formOpen, setFormOpen] = React.useState(false);
  const [confirmCancel, setConfirmCancel] = React.useState<Run | null>(null);
  const [runDetail, setRunDetail] = React.useState<string | null>(null);
  const toast = useToast();
  const reloadAll = React.useCallback(() => { crawl.reload(); issues.reload(); }, [crawl, issues]);
  const watcher = useJobWatch(reloadAll);
  const setFilter = (patch: Record<string, string | null>) => { setCursor([]); setState({ ...patch, issue: null }); };

  const control = useAction(async (key: string, run: Run, action: "pause" | "resume" | "cancel") => {
    const r = await api.post<{ id: string; state: string }>(`/crawl-runs/${run.id}/${action}`, {}, key);
    toast.push({ tone: "success", title: action === "pause" ? "Đã yêu cầu tạm dừng (giữ checkpoint)" : action === "resume" ? "Đã tiếp tục crawl" : "Đã huỷ crawl, giữ observation đã thu" });
    crawl.reload();
    return r;
  });
  const runDenied = can("technical.run") ? null : "Cần quyền chạy kỹ thuật (Technical SEO, SEO Lead, Developer)";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Thu thập và kiểm toán kỹ thuật"
        subtitle="Thu thập dữ liệu website trong phạm vi đã duyệt, kiểm toán lỗi kỹ thuật và đề xuất cách xử lý có kiểm chứng."
        actions={
          <>
            <SiteSelect value={siteId} sites={sites} onChange={(id) => { setCursor([]); setState({ site: id, run: null, issue: null }); }} />
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setFormOpen(true)} disabledReason={runDenied}>Chạy crawl</Button>
          </>
        }
      />
      <MetaBar meta={crawl.meta} onRefresh={reloadAll} label="Lần crawl gần nhất" />
      <ApiState state={crawl}>
        {(d) => {
          const selected = d.runs.find((r) => r.id === state.run) ?? d.runs.find((r) => ["running", "pausing", "paused", "planned"].includes(r.state) && !r.is_recheck) ?? d.runs.find((r) => r.id === d.latest_full_run_id) ?? d.runs[0] ?? null;
          return (
            <>
              <section aria-label="Chính sách crawl" className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-border bg-surface px-4 py-3 text-sm">
                <span className="inline-flex items-center gap-2 font-bold text-navy"><ShieldCheck className="h-5 w-5 text-primary" aria-hidden />Chính sách crawl</span>
                <span title={d.policy.ssrf_guard}>✓ Chặn SSRF và URL ngoài phạm vi</span>
                <span title={d.policy.robots}>✓ Tôn trọng robots.txt (bắt buộc)</span>
                <span title={d.policy.user_agent}>✓ Tôn trọng rate đã duyệt (tối đa {d.defaults.max_rps} req/s)</span>
                <StatusBadge tone={d.capabilities.live_http ? "success" : "neutral"} title={d.capabilities.live_http_reason ?? undefined}>{d.capabilities.live_http ? "Fetcher HTTP thật" : "Fetcher site minh hoạ"}</StatusBadge>
              </section>
              {watcher.job ? (
                <Notice tone={watcher.job.state === "done" ? "success" : ["failed", "dead", "invalid_scope"].includes(watcher.job.state) ? "danger" : "info"} title={`Job crawl ${watcher.job.id}: ${JOB_LABEL[watcher.job.state] ?? watcher.job.state}`}>
                  {watcher.job.error ?? (watcher.job.state === "done" ? "Đã cập nhật danh sách crawl và issue." : "Đang chạy trên worker; trang tự cập nhật khi xong.")}
                </Notice>
              ) : null}

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
                <Card title="Điều khiển crawl" subtitle={selected ? `Lần ${selected.id} · tạo ${dateTime(selected.created_at)} bởi ${selected.created_by_name}` : "Chưa có lần crawl"} className="xl:col-span-3">
                  {selected ? (
                    <RunConsole run={selected} capabilities={d.capabilities} onPause={() => control.run(selected, "pause")} onResume={() => control.run(selected, "resume")} onCancel={() => setConfirmCancel(selected)} onDetail={() => setRunDetail(selected.id)} pending={control.pending} denied={runDenied} />
                  ) : (
                    <EmptyState title="Chưa có lần crawl nào" description="Chạy crawl đầu tiên với seed sitemap và trang chủ; phạm vi giới hạn trong host đã xác minh." action={<Button variant="primary" onClick={() => setFormOpen(true)} disabledReason={runDenied}>Chạy crawl</Button>} />
                  )}
                </Card>
                <div className="space-y-5 xl:col-span-2">
                  <Card title="Vấn đề kỹ thuật (nhóm chính)" subtitle="Issue đang mở theo nhóm; bấm để lọc bảng">
                    <IssueFacets data={issues.data} onPick={(category) => setFilter({ category, status: "active" })} />
                  </Card>
                  <Card title="Trạng thái tuân thủ" subtitle={selected ? `Theo lần ${selected.id}` : undefined}>
                    {selected ? (
                      <ul className="space-y-2 text-sm">
                        <ComplianceRow ok label={`Robots.txt: ${selected.blocked_reasons.find((b) => b.reason === "robots.txt Disallow")?.count ?? 0} URL bị Disallow, không fetch nội dung`} />
                        <ComplianceRow ok={selected.requests_per_second <= d.defaults.max_rps} label={`Rate: ${selected.requests_per_second.toLocaleString("vi-VN")} req/s (giới hạn ${d.defaults.max_rps})`} />
                        <ComplianceRow ok={selected.allowed_hosts.every((h) => d.site.allowed_hosts.includes(h))} label={`Phạm vi: ${selected.allowed_hosts.length} host đã xác minh (${selected.allowed_hosts.join(", ")})`} />
                        <ComplianceRow ok label={`Loại trừ: ${selected.excluded_paths.length ? selected.excluded_paths.join(", ") : "không"}`} />
                        <ComplianceRow ok label="SSRF và URL ngoài phạm vi: chặn trước khi fetch, kiểm lại sau mỗi redirect" />
                      </ul>
                    ) : <p className="text-sm text-muted">Chưa có dữ liệu.</p>}
                  </Card>
                </div>
              </div>

              <Card title="Lịch sử crawl" subtitle="Ngân sách URL/byte/thời gian/render, trạng thái và kết quả của từng lần">
                <DataTable<Run>
                  caption="Lịch sử crawl"
                  rows={d.runs}
                  rowKey={(r) => r.id}
                  onRowClick={(r) => setState({ run: r.id })}
                  columns={[
                    { key: "id", header: "Lần crawl", cell: (r) => <span><span className="font-semibold text-navy">{r.id}</span><span className="block text-xs text-muted">{dateTime(r.created_at)}{r.is_recheck ? " · kiểm tra lại 1 URL" : ""}</span></span> },
                    { key: "mode", header: "Chế độ", cell: (r) => <span>{r.mode === "dry_run" ? "Dry run" : "Thực thi"}<span className="block text-xs text-muted">{r.fetcher === "fixture" ? "Site minh hoạ" : "HTTP"}</span></span> },
                    { key: "budget", header: "Ngân sách", cell: (r) => <span className="text-xs">{number(r.max_urls)} URL · {Math.round(Number(r.byte_budget) / 1048576)} MB · {Math.round(r.time_budget_s / 60)} phút · render {r.render_budget}</span>, hideable: true },
                    { key: "rate", header: "Rate", align: "right", cell: (r) => `${r.requests_per_second.toLocaleString("vi-VN")} req/s`, hideable: true },
                    { key: "state", header: "Trạng thái", cell: (r) => <span className="flex flex-wrap gap-1"><StateBadge state={r.state} label={RUN_STATE_LABEL[r.state]} />{r.partial ? <StatusBadge tone="warning" title="Chạm giới hạn hoặc bị dừng giữa chừng">Một phần</StatusBadge> : null}</span> },
                    { key: "fetched", header: "Đã fetch / bị chặn", align: "right", cell: (r) => <span>{number(r.urls_fetched)} / {number(r.urls_blocked)}</span> },
                    { key: "issues", header: "Issue", align: "right", cell: (r) => number(r.issues_found) },
                    { key: "act", header: <span className="sr-only">Chi tiết</span>, cell: (r) => <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setRunDetail(r.id); }}>Observation</Button> }
                  ]}
                  mobileCard={(r) => (
                    <div className="space-y-1 text-sm">
                      <div className="flex items-center justify-between gap-2"><span className="font-semibold text-navy">{r.id}</span><StateBadge state={r.state} label={RUN_STATE_LABEL[r.state]} /></div>
                      <p className="text-xs text-muted">{dateTime(r.created_at)} · {r.mode === "dry_run" ? "Dry run" : "Thực thi"}{r.partial ? " · một phần" : ""}</p>
                      <p>Fetch {number(r.urls_fetched)}/{number(r.max_urls)} URL · chặn {number(r.urls_blocked)} · {number(r.issues_found)} issue</p>
                    </div>
                  )}
                  empty={<EmptyState title="Chưa có lần crawl" />}
                  footer={{ total: d.runs.length, source: "crawl_runs", asOf: d.runs[0] ? dateTime(d.runs[0].created_at) : null }}
                />
              </Card>

              <IssuesSection data={issues} state={state} setFilter={setFilter} setState={setState} cursor={cursor} setCursor={setCursor} />

              <Card title="Cấu trúc website theo inventory" subtitle={`${number(d.architecture.total_urls)} URL đã biết (không phải toàn bộ URL tồn tại trên website)`} icon={<FolderTree className="h-5 w-5 text-primary" aria-hidden />}>
                {d.architecture.segments.length ? (
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    {d.architecture.segments.map((s) => (
                      <li key={s.segment} className="rounded-md border border-border px-3 py-2 text-sm">
                        <span className="font-semibold text-navy">{s.segment}</span>
                        <span className="block text-xs text-muted">{number(s.urls)} URL · {number(s.indexable)} indexable{s.errors ? ` · ${s.errors} lỗi HTTP` : ""}</span>
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Chưa có URL trong inventory" description="Chạy crawl hoặc nối CMS để lập inventory." />}
              </Card>

              <CrawlForm open={formOpen} onClose={() => setFormOpen(false)} data={d} onStarted={(jobId) => { setFormOpen(false); if (jobId) watcher.watch(jobId); crawl.reload(); }} />
              <RunDrawer runId={runDetail} onClose={() => setRunDetail(null)} />
              <ConfirmDialog open={Boolean(confirmCancel)} onClose={() => setConfirmCancel(null)} tone="danger" title="Huỷ lần crawl" confirmLabel="Huỷ crawl" loading={control.pending}
                description={<>Huỷ ngăn fetch mới. Observation và issue đã thu được <strong>giữ lại</strong>; kết quả đánh dấu một phần, không đại diện toàn site.</>}
                onConfirm={() => { if (confirmCancel) void control.run(confirmCancel, "cancel").then(() => setConfirmCancel(null)); }} />
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function ComplianceRow({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className="flex items-start justify-between gap-3">
      <span>{label}</span>
      <StatusBadge tone={ok ? "success" : "danger"}>{ok ? "Đạt" : "Không đạt"}</StatusBadge>
    </li>
  );
}

function RunConsole({ run, capabilities, onPause, onResume, onCancel, onDetail, pending, denied }: { run: Run; capabilities: CrawlData["capabilities"]; onPause: () => void; onResume: () => void; onCancel: () => void; onDetail: () => void; pending: boolean; denied: string | null }) {
  const progress = run.max_urls ? run.urls_fetched / run.max_urls : null;
  const canPause = run.state === "running";
  const canResume = run.state === "paused";
  const canCancel = ["planned", "running", "pausing", "paused"].includes(run.state);
  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-[180px_1fr]">
      <div className="flex flex-col items-center">
        <RingProgress value={progress} label={`${number(run.urls_fetched)}`} sublabel={`/ ${number(run.max_urls)} URL`} />
        <span className="mt-2"><StateBadge state={run.state} label={RUN_STATE_LABEL[run.state]} /></span>
        {run.partial ? <span className="mt-1 text-center text-xs text-warning">Kết quả một phần: không đại diện toàn site</span> : null}
      </div>
      <div>
        <KeyValue items={[
          { label: "Phạm vi", value: <span>{run.allowed_hosts.length} host<span className="block text-xs font-normal text-muted">{run.allowed_hosts.join(", ")}</span></span> },
          { label: "Seed", value: <span className="block max-w-[320px] break-all text-xs font-normal">{run.seeds.join(", ")}</span> },
          { label: "Ngân sách URL", value: `${number(run.max_urls)} URL · độ sâu ${run.max_depth}` },
          { label: "Byte / thời gian", value: `${(Number(run.bytes_fetched) / 1048576).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} / ${Math.round(Number(run.byte_budget) / 1048576)} MB · ${Math.round(run.time_budget_s / 60)} phút` },
          { label: "Tốc độ (rate)", value: `${run.requests_per_second.toLocaleString("vi-VN")} req/s` },
          { label: "Render budget", value: <span title={capabilities.render_reason}>{run.render_budget} URL{run.render_budget ? " (chưa thực thi render)" : ""}</span> },
          { label: "Tiến độ", value: progress === null ? "N/A" : `${percent(progress)} · phát hiện ${number(run.urls_discovered)} · chặn ${number(run.urls_blocked)}` },
          { label: "Bắt đầu / kết thúc", value: `${run.started_at ? dateTime(run.started_at) : "Chưa chạy"} · ${run.finished_at ? dateTime(run.finished_at) : "Chưa xong"}` }
        ]} />
        <div className="mt-2"><ProgressBar value={progress} label="Tiến độ ngân sách URL" tone={run.partial ? "warning" : "info"} /></div>
        {run.blocked_reasons.length ? (
          <p className="mt-2 text-xs text-muted">Bỏ qua: {run.blocked_reasons.map((b) => `${b.reason} (${b.count})`).join(" · ")}</p>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          {canResume ? (
            <Button icon={<Play className="h-4 w-4" />} onClick={onResume} loading={pending} disabledReason={denied}>Tiếp tục</Button>
          ) : (
            <Button icon={<Pause className="h-4 w-4" />} onClick={onPause} loading={pending} disabledReason={denied ?? (canPause ? null : `Chỉ tạm dừng khi đang chạy (hiện ${RUN_STATE_LABEL[run.state] ?? run.state})`)}>Tạm dừng crawl</Button>
          )}
          <Button variant="danger" icon={<CircleStop className="h-4 w-4" />} onClick={onCancel} disabledReason={denied ?? (canCancel ? null : "Lần crawl đã kết thúc")}>Huỷ</Button>
          <Button variant="ghost" onClick={onDetail}>Xem observation</Button>
        </div>
      </div>
    </div>
  );
}

function IssueFacets({ data, onPick }: { data: IssueData | null; onPick: (category: string) => void }) {
  if (!data) return <p className="text-sm text-muted">Đang tải…</p>;
  const entries = Object.entries(data.facets.category).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return <EmptyState title="Không có issue đang mở" />;
  return (
    <ul className="space-y-2">
      {entries.slice(0, 6).map(([cat, n]) => (
        <li key={cat}>
          <button type="button" onClick={() => onPick(cat)} className="flex w-full items-center justify-between rounded-md border border-border px-3 py-2 text-left text-sm hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary">
            <span className="font-medium text-navy">{CATEGORY_LABEL[cat] ?? cat}</span>
            <span className="rounded-md bg-warning-soft px-2 py-0.5 font-bold tabular-nums text-warning">{n}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function IssuesSection({ data, state, setFilter, setState, cursor, setCursor }: { data: UseApiState<IssueData>; state: Record<string, string>; setFilter: (p: Record<string, string | null>) => void; setState: (p: Record<string, string | null>) => void; cursor: string[]; setCursor: React.Dispatch<React.SetStateAction<string[]>> }) {
  const [q, setQ] = React.useState(state.q);
  const current = data.data?.items.find((i) => i.id === state.issue) ?? null;
  const columns: Column<Issue>[] = [
    { key: "title", header: "Vấn đề", cell: (i) => <span><span className="font-semibold text-navy">{i.title}</span>{i.path ? <span className="block text-xs"><UrlLink id={i.url_id} path={i.path} url={i.url ?? undefined} /></span> : <span className="block text-xs text-muted">Toàn site / không gắn URL</span>}</span> },
    { key: "category", header: "Nhóm", sortable: true, cell: (i) => CATEGORY_LABEL[i.category] ?? i.category, hideable: true },
    { key: "severity_rank", header: "Mức độ", sortable: true, cell: (i) => <SevBadge severity={i.severity} /> },
    { key: "scope_count", header: "Phạm vi", sortable: true, align: "right", cell: (i) => `${number(i.scope_count)} URL` },
    { key: "confidence", header: "Độ tin cậy", cell: (i) => CONF_LABEL[i.confidence] ?? i.confidence, hideable: true },
    { key: "status", header: "Trạng thái", sortable: true, cell: (i) => <IssueStatusBadge status={i.status} /> },
    { key: "assignee", header: "Người xử lý", cell: (i) => i.assignee?.name ?? <span className="text-muted">Chưa giao</span>, hideable: true },
    { key: "observed_at", header: "Quan sát", sortable: true, cell: (i) => dateTime(i.observed_at), hideable: true, defaultHidden: true }
  ];
  return (
    <Card title="Kết quả kiểm toán kỹ thuật" subtitle="Mỗi issue có bằng chứng, cách sửa và cách kiểm chứng">
      <ApiState state={data} skeletonRows={4}>
        {(d) => (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="rounded-lg border border-border p-4">
                <p className="text-sm text-muted">Điểm kiểm toán nội bộ <span className="text-xs">({d.audit_score.version})</span></p>
                <p className="mt-1 text-3xl font-extrabold tabular-nums text-navy">{d.audit_score.value.toLocaleString("vi-VN")}<span className="text-base font-semibold text-muted">/100</span></p>
                <p className="mt-1 text-xs text-muted">{d.audit_score.note}</p>
                <details className="mt-2 text-xs"><summary className="cursor-pointer font-semibold text-primary">Công thức</summary><p className="mt-1 text-muted">{d.audit_score.formula} Trừ {d.audit_score.penalty.toLocaleString("vi-VN")} điểm từ {d.audit_score.counted_issues} issue.</p></details>
              </div>
              <div className="rounded-lg border border-border p-4 lg:col-span-2">
                <p className="text-sm font-semibold text-navy">Độ phủ của kết quả</p>
                <p className="mt-1 text-sm">{d.coverage.note}</p>
                {d.coverage.partial ? <Notice tone="warning" className="mt-2">Lần crawl {d.coverage.crawl_run_id ?? ""} là kết quả một phần: số issue không phải tổng của toàn site.</Notice> : <p className="mt-1 text-xs text-muted">Lần crawl {d.coverage.crawl_run_id} hoàn tất {dateTime(d.coverage.finished_at)}; {number(d.coverage.urls_blocked)} URL bị bỏ qua có lý do.</p>}
              </div>
            </div>
            <form className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5" onSubmit={(e) => { e.preventDefault(); setFilter({ q: q.trim() || null }); }} role="search" aria-label="Lọc issue">
              <Field label="Tìm" htmlFor="iss-q"><Input id="iss-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tiêu đề hoặc URL" /></Field>
              <Field label="Nhóm" htmlFor="iss-cat"><Select id="iss-cat" value={state.category} onChange={(e) => setFilter({ category: e.target.value || null })}><option value="">Tất cả</option>{Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
              <Field label="Mức độ" htmlFor="iss-sev"><Select id="iss-sev" value={state.severity} onChange={(e) => setFilter({ severity: e.target.value || null })}><option value="">Tất cả</option>{Object.entries(SEVERITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
              <Field label="Trạng thái" htmlFor="iss-st"><Select id="iss-st" value={state.status} onChange={(e) => setFilter({ status: e.target.value })}><option value="active">Cần xử lý (mở, đang xử lý, mở lại)</option><option value="all">Tất cả</option>{Object.entries(ISSUE_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
              <div className="flex items-end gap-2"><Button type="submit" icon={<Filter className="h-4 w-4" />}>Lọc lỗi</Button><Button variant="ghost" onClick={() => { setQ(""); setFilter({ category: null, severity: null, status: "active", q: null }); }}>Xoá lọc</Button></div>
            </form>
            <DataTable<Issue>
              caption="Danh sách issue kỹ thuật"
              rows={d.items}
              rowKey={(i) => i.id}
              columns={columns}
              sort={state.sort}
              onSortChange={(s) => { setCursor([]); setState({ sort: s }); }}
              onRowClick={(i) => setState({ issue: i.id })}
              mobileCard={(i) => (
                <div className="space-y-1 text-sm">
                  <div className="flex items-start justify-between gap-2"><span className="font-semibold text-navy">{i.title}</span><SevBadge severity={i.severity} /></div>
                  {i.path ? <p className="text-xs"><UrlLink id={i.url_id} path={i.path} /></p> : null}
                  <p className="flex flex-wrap items-center gap-2 text-xs text-muted"><IssueStatusBadge status={i.status} />{CATEGORY_LABEL[i.category]} · {i.scope_count} URL</p>
                </div>
              )}
              empty={<EmptyState title="Không có issue khớp bộ lọc" description="Thử bỏ bớt bộ lọc hoặc chọn trạng thái Tất cả." />}
              footer={{ total: data.page?.total ?? d.items.length, source: `technical_issues · ${d.totals.active} cần xử lý / ${d.totals.all} tổng`, nextCursor: data.page?.next_cursor ?? null, hasPrev: cursor.length > 0, onNext: data.page?.next_cursor ? () => setCursor((c) => [...c, data.page!.next_cursor!]) : undefined, onPrev: cursor.length ? () => setCursor((c) => c.slice(0, -1)) : undefined }}
            />
            <IssueDrawer issue={current} data={d} onClose={() => setState({ issue: null })} onSaved={() => data.reload()} />
          </div>
        )}
      </ApiState>
    </Card>
  );
}

function IssueDrawer({ issue, data, onClose, onSaved }: { issue: Issue | null; data: IssueData; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [status, setStatus] = React.useState("");
  const [assignee, setAssignee] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [proofMethod, setProofMethod] = React.useState("crawl_run");
  const [proofRef, setProofRef] = React.useState("");
  const [proofNote, setProofNote] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    setStatus("");
    setAssignee(issue?.assignee?.id ?? "");
    setReason("");
    setProofMethod("crawl_run");
    setProofRef(data.coverage.crawl_run_id ?? "");
    setProofNote("");
    setErr(null);
  }, [issue?.id, issue?.version, issue?.assignee?.id, data.coverage.crawl_run_id]);
  const save = useAction(async (key: string) => {
    if (!issue) return null;
    const body: Record<string, unknown> = { expected_version: issue.version };
    if (status) body.status = status;
    if ((assignee || null) !== (issue.assignee?.id ?? null)) body.assignee_user_id = assignee || null;
    if (status === "resolved") body.resolution_proof = { method: proofMethod, ...(proofRef ? { ref: proofRef } : {}), note: proofNote };
    if (reason.trim()) body.reason = reason.trim();
    try {
      const r = await api.patch(`/technical-issues/${issue.id}`, body, key);
      toast.push({ tone: "success", title: status ? `Đã chuyển sang "${ISSUE_STATUS_LABEL[status]}"` : "Đã cập nhật người xử lý" });
      onSaved();
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  if (!issue) return <Drawer open={false} onClose={onClose} title="">{null}</Drawer>;
  const needsReason = status === "accepted_risk" || status === "reopened";
  const changed = Boolean(status) || (assignee || null) !== (issue.assignee?.id ?? null);
  const blocked = !data.can.change ? "Bạn chỉ có quyền xem issue" : !changed ? "Chọn trạng thái mới hoặc người xử lý" : status === "resolved" && proofNote.trim().length < 5 ? "Nhập ghi chú bằng chứng (ít nhất 5 ký tự)" : needsReason && reason.trim().length < 5 ? "Nhập lý do (ít nhất 5 ký tự)" : status === "accepted_risk" && !data.can.accept_risk ? "Chấp nhận rủi ro cần Technical SEO, SEO Lead hoặc Owner" : null;
  const evidence = Object.entries(issue.evidence ?? {});
  return (
    <Drawer open onClose={onClose} title={issue.title} width={560}
      footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<Wrench className="h-4 w-4" />} loading={save.pending} disabledReason={blocked} onClick={() => void save.run()}>Lưu</Button></>}>
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2"><SevBadge severity={issue.severity} /><IssueStatusBadge status={issue.status} /><StatusBadge tone="neutral">{CATEGORY_LABEL[issue.category] ?? issue.category}</StatusBadge><span className="text-xs text-muted">v{issue.version}</span></div>
        {issue.path ? <p>URL: <UrlLink id={issue.url_id} path={issue.path} url={issue.url ?? undefined} /></p> : null}
        <EvidencePanel asOf={dateTime(issue.observed_at)} snapshotId={issue.crawl_run_id} items={[
          { label: "Loại", value: issue.issue_type },
          { label: "Phạm vi", value: `${issue.scope_count} URL` },
          { label: "Độ tin cậy", value: CONF_LABEL[issue.confidence] ?? issue.confidence },
          ...evidence.map(([k, v]) => ({ label: k, value: <span className="break-all">{typeof v === "object" ? JSON.stringify(v) : String(v)}</span>, source: "crawler" }))
        ]} />
        <div><p className="font-semibold text-navy">Cách sửa</p><p>{issue.remediation}</p></div>
        <div><p className="font-semibold text-navy">Cách kiểm chứng</p><p>{issue.verify_method}</p></div>
        {issue.status_reason ? <p className="text-xs text-muted">Lần đổi gần nhất: {issue.status_changed_by_name ?? "hệ thống"} · {dateTime(issue.status_changed_at)} · {issue.status_reason}</p> : null}
        {issue.resolution_proof ? <p className="text-xs text-muted">Bằng chứng đã ghi: {JSON.stringify(issue.resolution_proof)}</p> : null}
        <hr className="border-border" />
        <Field label="Chuyển trạng thái" htmlFor="iss-next" hint={issue.allowed_transitions.length ? undefined : "Không có bước chuyển hợp lệ"}>
          <Select id="iss-next" value={status} onChange={(e) => setStatus(e.target.value)} disabled={!data.can.change}>
            <option value="">Giữ nguyên ({ISSUE_STATUS_LABEL[issue.status]})</option>
            {issue.allowed_transitions.map((s) => <option key={s} value={s}>{ISSUE_STATUS_LABEL[s] ?? s}</option>)}
          </Select>
        </Field>
        <Field label="Giao sửa cho" htmlFor="iss-assignee">
          <Select id="iss-assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)} disabled={!data.can.change}>
            <option value="">Chưa giao</option>
            {data.assignees.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </Field>
        {status === "resolved" ? (
          <fieldset className="space-y-3 rounded-md border border-border p-3">
            <legend className="px-1 text-sm font-semibold text-navy">Bằng chứng đã sửa (bắt buộc)</legend>
            <Field label="Phương pháp" htmlFor="proof-m" required>
              <Select id="proof-m" value={proofMethod} onChange={(e) => setProofMethod(e.target.value)}>
                <option value="crawl_run">Crawl lại (mã crawl run)</option>
                <option value="url_inspection">URL Inspection</option>
                <option value="changeset">Changeset đã xác minh</option>
                <option value="manual_check">Kiểm tra tay có ghi chú</option>
              </Select>
            </Field>
            <Field label="Mã tham chiếu" htmlFor="proof-r" hint={proofMethod === "crawl_run" ? "Crawl run phải hoàn tất và thuộc dự án" : undefined}><Input id="proof-r" value={proofRef} onChange={(e) => setProofRef(e.target.value)} /></Field>
            <Field label="Ghi chú kiểm chứng" htmlFor="proof-n" required><Textarea id="proof-n" rows={2} value={proofNote} onChange={(e) => setProofNote(e.target.value)} /></Field>
          </fieldset>
        ) : null}
        {needsReason ? <Field label="Lý do" htmlFor="iss-reason" required hint={status === "accepted_risk" ? "Ghi rõ vì sao chấp nhận và ai chịu trách nhiệm" : undefined}><Textarea id="iss-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field> : null}
        {err ? <Notice tone="danger" title={err.message}>Mã {err.code}{err.requestId ? ` · yêu cầu ${err.requestId}` : ""}{err.fieldErrors ? ` · ${Object.values(err.fieldErrors).join("; ")}` : ""}</Notice> : null}
      </div>
    </Drawer>
  );
}

function CrawlForm({ open, onClose, data, onStarted }: { open: boolean; onClose: () => void; data: CrawlData; onStarted: (jobId: string | null) => void }) {
  const toast = useToast();
  const [seeds, setSeeds] = React.useState(data.defaults.seeds.join("\n"));
  const [hosts, setHosts] = React.useState(data.site.allowed_hosts.join("\n"));
  const [excluded, setExcluded] = React.useState(data.defaults.excluded_paths.join("\n"));
  const [maxUrls, setMaxUrls] = React.useState(String(data.defaults.max_urls));
  const [rps, setRps] = React.useState(String(data.defaults.requests_per_second));
  const [render, setRender] = React.useState(String(data.defaults.render_budget));
  const [mode, setMode] = React.useState<"dry_run" | "execute">("execute");
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    if (!open) return;
    setSeeds(data.defaults.seeds.join("\n"));
    setHosts(data.site.allowed_hosts.join("\n"));
    setErr(null);
  }, [open, data.defaults.seeds, data.site.allowed_hosts]);
  const lines = (s: string) => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const nMax = Number(maxUrls);
  const nRps = Number(rps);
  const nRender = Number(render);
  const invalid = !lines(seeds).length ? "Cần ít nhất 1 seed" : !lines(hosts).length ? "Cần ít nhất 1 host" : !Number.isInteger(nMax) || nMax < 1 ? "Ngân sách URL phải là số nguyên ≥ 1" : !(nRps > 0 && nRps <= data.defaults.max_rps) ? `Rate phải trong (0; ${data.defaults.max_rps}] req/s` : !Number.isInteger(nRender) || nRender < 0 ? "Render budget phải là số nguyên ≥ 0" : null;
  const submit = useAction(async (key: string) => {
    setErr(null);
    try {
      const r = await api.post<{ id: string; job_id: string | null; state: string }>("/crawl-runs", { site_id: data.site.id, seeds: lines(seeds), allowed_hosts: lines(hosts), excluded_paths: lines(excluded), max_urls: nMax, requests_per_second: nRps, render_budget: nRender, respect_robots: true, mode }, key);
      toast.push({ tone: "success", title: mode === "dry_run" ? `Đã lập kế hoạch crawl ${r.data.id} (dry run, chưa fetch)` : `Đã đưa crawl ${r.data.id} vào hàng đợi` });
      onStarted(r.data.job_id);
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  return (
    <Drawer open={open} onClose={onClose} title="Chạy crawl mới" width={560}
      footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<Play className="h-4 w-4" />} loading={submit.pending} disabledReason={invalid} onClick={() => void submit.run()}>{mode === "dry_run" ? "Lập kế hoạch (dry run)" : "Chạy crawl"}</Button></>}>
      <div className="space-y-4">
        {err ? (
          <Notice tone="danger" title={err.code === "SCOPE_UNSAFE" ? "Phạm vi không an toàn, đã chặn" : err.message}>
            {err.code === "SCOPE_UNSAFE" ? <>{err.message}{err.details?.seed ? <span className="block break-all text-xs">Seed: {String(err.details.seed)}</span> : null}<span className="block text-xs">Chỉ crawl host đã xác minh của website; không crawl localhost, IP nội bộ, metadata hay URL có userinfo. Sự kiện đã ghi audit.</span></> : null}
            <span className="block text-xs">Mã {err.code}{err.requestId ? ` · yêu cầu ${err.requestId}` : ""}{err.fieldErrors ? ` · ${Object.entries(err.fieldErrors).map(([k, v]) => `${k}: ${v}`).join("; ")}` : ""}</span>
          </Notice>
        ) : null}
        <SegmentedControl label="Chế độ" value={mode} onChange={setMode} options={[{ key: "execute", label: "Thực thi" }, { key: "dry_run", label: "Dry run (chỉ lập kế hoạch)" }]} />
        <Field label="Seed (mỗi dòng một URL)" htmlFor="cr-seeds" required hint="Sitemap hoặc URL trong phạm vi"><Textarea id="cr-seeds" rows={3} value={seeds} onChange={(e) => setSeeds(e.target.value)} /></Field>
        <Field label="Host được phép" htmlFor="cr-hosts" required hint={`Phải thuộc host đã xác minh: ${data.site.allowed_hosts.join(", ")}`}><Textarea id="cr-hosts" rows={2} value={hosts} onChange={(e) => setHosts(e.target.value)} /></Field>
        <Field label="Loại trừ đường dẫn" htmlFor="cr-ex" hint="Admin, tài khoản, giỏ hàng, URL đăng xuất không được crawl"><Textarea id="cr-ex" rows={2} value={excluded} onChange={(e) => setExcluded(e.target.value)} /></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Ngân sách URL" htmlFor="cr-max" required><Input id="cr-max" type="number" min={1} value={maxUrls} onChange={(e) => setMaxUrls(e.target.value)} /></Field>
          <Field label="Rate (req/s)" htmlFor="cr-rps" required hint={`Tối đa ${data.defaults.max_rps}`}><Input id="cr-rps" type="number" step="0.5" min={0.5} max={data.defaults.max_rps} value={rps} onChange={(e) => setRps(e.target.value)} /></Field>
          <Field label="Render budget" htmlFor="cr-render" hint="Ghi nhận; sandbox render chưa bật"><Input id="cr-render" type="number" min={0} value={render} onChange={(e) => setRender(e.target.value)} /></Field>
        </div>
        <Checkbox label="Tôn trọng robots.txt" checked onChange={() => undefined} disabled description="Bắt buộc: URL bị Disallow không được fetch nội dung" />
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold text-navy">Fetcher:</span>
          <StatusBadge tone={data.capabilities.live_http ? "success" : "neutral"}>{data.capabilities.live_http ? "HTTP thật" : "Site minh hoạ (fixture)"}</StatusBadge>
          {!data.capabilities.live_http ? <Button size="sm" variant="ghost" disabledReason={data.capabilities.live_http_reason}>Dùng HTTP thật</Button> : null}
        </div>
        <section aria-label="Xem trước phạm vi" className="rounded-md border border-primary/30 bg-primary-soft/40 p-3 text-sm">
          <p className="font-semibold text-navy">Xem trước trước khi chạy</p>
          <ul className="mt-1 list-inside list-disc text-text">
            <li>Phạm vi: {lines(hosts).join(", ") || "chưa có"} · {lines(seeds).length} seed</li>
            <li>Ngân sách: tối đa {Number.isFinite(nMax) ? number(nMax) : "?"} URL, 50 MB, 15 phút, độ sâu 5</li>
            <li>Rate: {Number.isFinite(nRps) ? nRps.toLocaleString("vi-VN") : "?"} req/s · render {Number.isFinite(nRender) ? nRender : "?"} URL</li>
            <li>{mode === "dry_run" ? "Dry run: chỉ ghi kế hoạch, không fetch" : "Thực thi: chạy trên worker, có thể tạm dừng/huỷ (giữ observation đã thu)"}</li>
          </ul>
        </section>
        <p className="text-xs text-muted">Kiểm tra lại một URL đơn lẻ: mở URL từ bảng issue, dùng nút Kiểm tra lại ở màn Chẩn đoán URL.</p>
      </div>
    </Drawer>
  );
}

interface RunDetail { run: Run; observations: { id: string; url: string; url_id: string | null; depth: number; status: number | null; blocked_reason: string | null; redirect_hops: number; timing_ms: number | null; title: string | null; meta_robots: string | null; injection_flags: string[]; fetched_at: string }[] }
function RunDrawer({ runId, onClose }: { runId: string | null; onClose: () => void }) {
  const st = useApi<RunDetail>(runId ? `/crawl-runs/${runId}` : null);
  const [filter, setFilter] = React.useState<"all" | "blocked" | "error">("all");
  return (
    <Drawer open={Boolean(runId)} onClose={onClose} title={`Observation của ${runId ?? ""}`} width={640}>
      <ApiState state={st} skeletonRows={5}>
        {(d) => {
          const rows = d.observations.filter((o) => filter === "all" ? true : filter === "blocked" ? Boolean(o.blocked_reason) : (o.status ?? 0) >= 400 || (!o.blocked_reason && o.status === null));
          return (
            <div className="space-y-3">
              {d.run.partial ? <Notice tone="warning">Lần crawl một phần ({RUN_STATE_LABEL[d.run.state]}): observation dưới đây là phần đã thu, được giữ lại.</Notice> : null}
              <SegmentedControl label="Lọc observation" value={filter} onChange={setFilter} options={[{ key: "all", label: `Tất cả (${d.observations.length})` }, { key: "blocked", label: "Bị bỏ qua" }, { key: "error", label: "Lỗi" }]} />
              <ul className="divide-y divide-border text-sm">
                {rows.map((o) => (
                  <li key={o.id} className="py-2">
                    <div className="flex items-start justify-between gap-2">
                      <UrlLink id={o.url_id} path={o.url.replace(/^https?:\/\/[^/]+/, "") || "/"} url={o.url} />
                      {o.blocked_reason ? <StatusBadge tone="neutral">Bỏ qua</StatusBadge> : <StatusBadge tone={(o.status ?? 0) >= 400 ? "danger" : o.redirect_hops ? "warning" : "success"}>{o.status === null ? "N/A" : `HTTP ${o.status}`}</StatusBadge>}
                    </div>
                    <p className="text-xs text-muted">
                      {o.blocked_reason ? `Lý do: ${o.blocked_reason} (không fetch nội dung)` : `${o.title ?? "Không có title"}${o.redirect_hops ? ` · ${o.redirect_hops} redirect` : ""}${o.meta_robots ? ` · robots ${o.meta_robots}` : ""}${o.timing_ms ? ` · ${o.timing_ms} ms` : ""}`}
                    </p>
                    {o.injection_flags.length ? <p className="text-xs text-warning">Nội dung có câu lệnh nhắm vào AI: hiển thị như dữ liệu, không thực thi ({o.injection_flags.length} mẫu)</p> : null}
                  </li>
                ))}
              </ul>
              {!rows.length ? <EmptyState title="Không có observation khớp" /> : null}
            </div>
          );
        }}
      </ApiState>
    </Drawer>
  );
}
