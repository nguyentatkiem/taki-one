"use client";
/**
 * S23 Chẩn đoán URL chi tiết (/technical/urls/:id, docs/spec/ui/SEO_23.jpg).
 * Identity raw/normalized/fetched/canonical khai báo/canonical Google tách riêng; quan sát crawler khác trạng thái Google.
 * Kiểm tra lại = crawl execute 1 URL; đề xuất sửa canonical/redirect chỉ tạo changeset rủi ro cao (không tự áp dụng).
 */
import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowRight, Code2, FileSearch, FolderOpen, RefreshCw, Sparkles } from "lucide-react";
import { ApprovalDiff, AuditTimeline, Button, Card, Drawer, EmptyState, EvidencePanel, Field, Input, KeyValue, Notice, SegmentedControl, Select, StateBadge, StatusBadge, Tabs, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ChangesetNotice, CwvChip, IssueStatusBadge, JOB_LABEL, RiskBadge, SevBadge, UrlLink, fmtMs, useJobWatch } from "@/components/g4-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

interface SD { raw: string; type: string | null; syntax: { ok: boolean; errors: string[] }; semantic: { ok: boolean | null; mismatches: string[]; note?: string }; eligibility: { status: string; note: string } }
interface Obs { id: string; crawl_run_id: string; status: number | null; blocked_reason: string | null; redirect_chain: { url: string; status: number }[]; headers: Record<string, string | null>; timing_ms: number | null; bytes: number | null; content_hash: string | null; title: string | null; h1: string | null; meta_robots: string | null; canonical: string | null; hreflang: { hreflang: string; href: string }[]; links: string[]; structured_data: SD[]; word_count: number | null; injection_flags: string[]; fetched_at: string; run_state: string; fetcher: string; render: { available: boolean; reason: string } }
interface PerfRow { id: string; device: string; kind: string; source: string; lcp_ms: number | null; inp_ms: number | null; cls: number | null; ttfb_ms: number | null; perf_score: number | null; field_window: string | null; sample_available: boolean; environment: string | null; measured_at: string; ratings: { lcp: string | null; inp: string | null; cls: string | null }; reason_null: string | null }
interface Detail {
  url: { id: string; site_id: string; normalized_url: string; path: string; http_status: number | null; indexability: string; index_state: string; inspected_at: string | null; page_type: string; template: string | null; title: string | null; in_sitemap: boolean; last_crawled_at: string | null; word_count: number | null; locale: string | null };
  site: { id: string; domain: string; allowed_hosts: string[] };
  identity: { raw_url: string; normalized_url: string; fetched_url: string | null; declared_canonical: string | null; google_canonical: string | null; google_canonical_source: string | null; canonical_match: boolean | null; url_policy_version: string; lineage_from: { id: string; normalized_url: string } | null };
  latest_observation: Obs | null;
  observations: { id: string; crawl_run_id: string; run_state: string; status: number | null; blocked_reason: string | null; redirect_hops: number; title: string | null; canonical: string | null; meta_robots: string | null; content_hash: string | null; fetched_at: string; recheck: boolean }[];
  inspections: { id: string; method: string; coverage_state: string; indexing_state: string | null; google_canonical: string | null; user_canonical: string | null; last_crawl_time: string | null; robots_txt_state: string | null; page_fetch_state: string | null; inspected_at: string; note: string | null }[];
  performance: { field: PerfRow[]; lab: PerfRow[] };
  links: { inlinks: { url: string; path: string; url_id: string | null; title: string | null }[]; outlinks: { url: string; path: string; internal: boolean; url_id: string | null; http_status: number | null; indexability: string | null }[]; source_run_id: string | null; inventory_inlinks: number | null; inventory_outlinks: number | null };
  issues: { id: string; category: string; title: string; severity: string; status: string; remediation: string; verify_method: string; observed_at: string }[];
  changesets: { id: string; operation: string; title: string; risk: string; status: string; created_at: string; created_by_name: string }[];
  submissions: { id: string; method: string; status: string; note: string; submitted_at: string }[];
  rechecks: { id: string; state: string; job_id: string | null; created_at: string; finished_at: string | null }[];
  checks: { key: string; label: string; crawler: string; google: string | null; status: "pass" | "warn" | "fail" | "unknown" }[];
  timeline: { at: string; kind: string; title: string; detail: string; ref: string }[];
  approval_hint: { canonical: { approvers: number; roles: string[]; forbidSelf: boolean }; redirect: { approvers: number; roles: string[]; forbidSelf: boolean } };
  capabilities: { recheck: boolean; propose: boolean; fetcher: string; live_http_reason: string | null };
}

const INDEX_STATE_LABEL: Record<string, string> = { indexed: "Đã quan sát trong index", not_indexed: "Quan sát: chưa trong index", excluded: "Quan sát: bị loại khỏi index", unknown: "Chưa có quan sát của Google" };
const INDEXABILITY_LABEL: Record<string, string> = { indexable: "Cho phép lập chỉ mục", noindex: "noindex", blocked_robots: "Bị robots.txt chặn", redirect: "Redirect", error: "Lỗi HTTP", unknown: "Chưa xác định" };
const CHECK_TONE = { pass: "success", warn: "warning", fail: "danger", unknown: "neutral" } as const;
const CHECK_LABEL = { pass: "Hợp lệ", warn: "Cần xem", fail: "Không khớp (cần sửa)", unknown: "Chưa đủ dữ liệu" } as const;
type Tab = "response" | "html" | "rendered" | "links";

export default function UrlDiagnosticPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? "";
  const state = useApi<Detail>(id ? `/technical/urls/${encodeURIComponent(id)}` : null);
  const { can } = useSession();
  const toast = useToast();
  const [tab, setTab] = React.useState<Tab>("response");
  const [proposeOpen, setProposeOpen] = React.useState(false);
  const [evidenceOpen, setEvidenceOpen] = React.useState(false);
  const watcher = useJobWatch(() => state.reload());
  const recheck = useAction(async (key: string, d: Detail) => {
    const r = await api.post<{ id: string; job_id: string | null }>("/crawl-runs", { site_id: d.url.site_id, seeds: [d.url.normalized_url], allowed_hosts: d.site.allowed_hosts, max_urls: 1, requests_per_second: 1, render_budget: 0, respect_robots: true, mode: "execute" }, key);
    toast.push({ tone: "success", title: `Đã yêu cầu kiểm tra lại (${r.data.id})`, detail: "Observation cũ được giữ trong lịch sử" });
    if (r.data.job_id) watcher.watch(r.data.job_id);
    return r;
  });
  const d = state.data;
  return (
    <div className="space-y-5">
      <PageHeader
        title="Chẩn đoán URL chi tiết"
        breadcrumb={[{ href: "/technical/crawls", label: "Thu thập và kiểm toán" }, { href: `/technical/urls/${id}`, label: d?.url.path ?? id }]}
        actions={d ? (
          <>
            <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} loading={recheck.pending} onClick={() => void recheck.run(d)} disabledReason={can("technical.run") ? null : "Cần quyền chạy kỹ thuật để kiểm tra lại"}>Kiểm tra lại</Button>
            <Button icon={<Code2 className="h-4 w-4" />} disabledReason={d.latest_observation?.render.reason ?? "Chưa có quan sát"}>So sánh HTML</Button>
            <Button icon={<FolderOpen className="h-4 w-4" />} onClick={() => setEvidenceOpen(true)} disabledReason={d.observations.length ? null : "Chưa có chứng cứ crawler"}>Mở chứng cứ</Button>
            <Button variant="primary" icon={<Sparkles className="h-4 w-4" />} onClick={() => setProposeOpen(true)} disabledReason={can("publish.request") ? null : "Cần quyền tạo changeset"}>Tạo đề xuất</Button>
          </>
        ) : null}
      />
      <UrlPicker currentId={id} siteId={d?.url.site_id ?? null} />
      <MetaBar meta={state.meta} onRefresh={state.reload} label="Quan sát crawler" />
      {watcher.job ? <Notice tone={watcher.job.state === "done" ? "success" : ["failed", "dead", "invalid_scope"].includes(watcher.job.state) ? "danger" : "info"} title={`Kiểm tra lại: ${JOB_LABEL[watcher.job.state] ?? watcher.job.state}`}>{watcher.job.error ?? "Crawl 1 URL trên worker; trang tự cập nhật khi xong. Lần kiểm tra mới không ghi đè observation cũ."}</Notice> : null}
      <ApiState state={state}>
        {(d) => {
          const o = d.latest_observation;
          return (
            <>
              <Banner d={d} />
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Danh tính URL" subtitle={`Quy tắc chuẩn hoá ${d.identity.url_policy_version}; các giá trị lưu riêng, không gộp`} className="xl:col-span-2">
                  <KeyValue items={[
                    { label: "URL gốc (raw)", value: <span className="break-all font-normal">{d.identity.raw_url}</span> },
                    { label: "URL chuẩn hoá", value: <span className="break-all font-normal">{d.identity.normalized_url}</span> },
                    { label: "URL fetch cuối", value: <span className="break-all font-normal">{d.identity.fetched_url ?? "Chưa fetch"}</span> },
                    { label: "Dòng dõi (lineage)", value: d.identity.lineage_from ? <UrlLink id={d.identity.lineage_from.id} path={d.identity.lineage_from.normalized_url} /> : "Không có" }
                  ]} />
                  <div className="mt-4 grid grid-cols-1 items-stretch gap-3 md:grid-cols-[1fr_auto_1fr]">
                    <div className={`rounded-lg border p-3 ${d.identity.canonical_match === false ? "border-danger/30 bg-danger-soft" : "border-border bg-subtle/60"}`}>
                      <p className="text-xs font-semibold text-navy">Canonical khai báo (quan sát crawler)</p>
                      <p className="mt-1 break-all text-sm">{d.identity.declared_canonical ?? "Không khai báo"}</p>
                    </div>
                    <div className="hidden items-center text-muted md:flex" aria-hidden><ArrowRight className="h-5 w-5" /></div>
                    <div className={`rounded-lg border p-3 ${d.identity.canonical_match === false ? "border-warning/30 bg-warning-soft" : "border-success/30 bg-success-soft"}`}>
                      <p className="text-xs font-semibold text-navy">Canonical Google chọn (quan sát index)</p>
                      <p className="mt-1 break-all text-sm">{d.identity.google_canonical ?? "Chưa có dữ liệu"}</p>
                      <p className="mt-1 text-xs text-muted">{d.identity.google_canonical_source ?? "Chưa kiểm tra bằng URL Inspection"}</p>
                    </div>
                  </div>
                </Card>
                <Card title="Chứng cứ lần kiểm tra" subtitle="Quan sát crawler, không phải trạng thái Google">
                  {o ? (
                    <EvidencePanel snapshotId={o.crawl_run_id} asOf={dateTime(o.fetched_at)} items={[
                      { label: "HTTP status", value: o.blocked_reason ? "Không fetch" : o.status ?? "N/A", source: o.fetcher === "fixture" ? "site minh hoạ" : "HTTP" },
                      { label: "Robots", value: o.blocked_reason === "robots.txt Disallow" ? "robots.txt Disallow" : o.meta_robots ?? "Cho phép (không có meta robots)" },
                      { label: "Render (JavaScript)", value: o.render.available ? "Có bản render" : "Chưa có", note: o.render.reason },
                      { label: "Indexability", value: INDEXABILITY_LABEL[d.url.indexability] ?? d.url.indexability }
                    ]} />
                  ) : <EmptyState title="Chưa có quan sát crawler" description="Bấm Kiểm tra lại để crawl URL này (1 URL, tôn trọng robots)." />}
                </Card>
              </div>

              <Card title="URL Inspector" subtitle={o ? `Fetch lúc ${dateTime(o.fetched_at)} · lần ${o.crawl_run_id}` : "Chưa có dữ liệu"}>
                <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ key: "response", label: "Response" }, { key: "html", label: "HTML" }, { key: "rendered", label: "Rendered" }, { key: "links", label: "Links", badge: <span className="text-xs">{d.links.inlinks.length}/{d.links.outlinks.length}</span> }]} />
                <div className="mt-4">
                  {!o ? <EmptyState title="Chưa có quan sát" /> : tab === "response" ? <ResponseTab o={o} /> : tab === "html" ? <HtmlTab o={o} /> : tab === "rendered" ? (
                    <Notice tone="info" title="Chưa có bản render JavaScript">{o.render.reason}. HTML thô lúc {dateTime(o.fetched_at)} được dùng cho mọi kết luận; không giả nội dung render.</Notice>
                  ) : <LinksTab d={d} />}
                </div>
              </Card>

              <Card title="Đối chiếu và kết luận" subtitle="Quan sát crawler là kết quả kỹ thuật tại thời điểm fetch; trạng thái Google có thể cập nhật muộn">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-sm">
                    <caption className="sr-only">Đối chiếu crawler và Google</caption>
                    <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Tiêu chí</th><th className="px-3 py-2">Quan sát crawler</th><th className="px-3 py-2">Trạng thái Google (quan sát)</th><th className="px-3 py-2">Kết luận</th></tr></thead>
                    <tbody>
                      {d.checks.map((c) => (
                        <tr key={c.key} className="border-t border-border">
                          <td className="px-3 py-2 font-semibold text-navy">{c.label}</td>
                          <td className="break-all px-3 py-2">{c.crawler}</td>
                          <td className="break-all px-3 py-2">{c.google ?? <span className="text-muted">Chưa có dữ liệu</span>}</td>
                          <td className="px-3 py-2"><StatusBadge tone={CHECK_TONE[c.status]}>{CHECK_LABEL[c.status]}</StatusBadge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Quan sát index" subtitle="URL Inspection: bản trong index tại thời điểm kiểm tra, không phải live test" actions={<Link className="text-sm font-semibold text-primary" href="/technical/indexing">Lập chỉ mục</Link>}>
                  <p className="mb-2 text-sm">Trạng thái quan sát: <strong>{INDEX_STATE_LABEL[d.url.index_state] ?? d.url.index_state}</strong>{d.url.inspected_at ? ` · ${dateTime(d.url.inspected_at)}` : ""}</p>
                  {d.inspections.length ? (
                    <ul className="divide-y divide-border text-sm">
                      {d.inspections.map((i) => (
                        <li key={i.id} className="py-2">
                          <span className="font-medium text-navy">{i.coverage_state}</span>
                          <span className="block text-xs text-muted">{i.method === "url_inspection_api" ? "URL Inspection" : i.method} · {dateTime(i.inspected_at)}{i.last_crawl_time ? ` · Google crawl ${dateTime(i.last_crawl_time)}` : ""}{i.google_canonical ? ` · canonical ${i.google_canonical}` : ""}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Chưa kiểm tra URL bằng Search Console" />}
                  {d.submissions.length ? <p className="mt-2 text-xs text-muted">Đã gửi thông báo: {d.submissions.map((s) => `${s.method} ${s.status} ${dateTime(s.submitted_at)}`).join(" · ")} (đã nhận, không phải đã index)</p> : null}
                </Card>
                <Card title="Hiệu suất" subtitle="Field (CrUX) và lab (Lighthouse) tách riêng" actions={<Link className="text-sm font-semibold text-primary" href="/technical/performance">Core Web Vitals</Link>}>
                  <PerfMini rows={d.performance} />
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Issue liên quan" subtitle={`${d.issues.length} issue gắn URL này`}>
                  {d.issues.length ? (
                    <ul className="space-y-2">
                      {d.issues.map((i) => (
                        <li key={i.id} className="rounded-md border border-border p-3 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-navy">{i.title}</span><span className="flex gap-1"><SevBadge severity={i.severity} /><IssueStatusBadge status={i.status} /></span></div>
                          <p className="mt-1 text-xs text-muted">Sửa: {i.remediation}</p>
                          <p className="text-xs text-muted">Kiểm chứng: {i.verify_method}</p>
                          <Link href={`/technical/crawls?issue=${i.id}&status=all`} className="text-xs font-semibold text-primary hover:underline">Cập nhật trạng thái</Link>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Không có issue" />}
                </Card>
                <Card title="Dòng thời gian" subtitle="Crawler, index, issue, changeset, thông báo">
                  {d.timeline.length ? <AuditTimeline items={d.timeline.slice(0, 15).map((e) => ({ at: dateTime(e.at), title: e.title, detail: e.detail, tone: e.kind === "issue" ? "warning" : e.kind === "changeset" ? "info" : e.kind === "index" ? "ai" : "neutral" }))} /> : <EmptyState title="Chưa có sự kiện" />}
                </Card>
              </div>

              {d.changesets.length ? (
                <Card title="Changeset liên quan" subtitle="Đề xuất sửa đi qua gateway; chưa áp dụng cho tới khi duyệt và xác minh">
                  <ul className="divide-y divide-border text-sm">
                    {d.changesets.map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <Link href={`/publishing/${c.id}`} className="font-medium text-primary hover:underline">{c.title}</Link>
                        <span className="flex items-center gap-2"><RiskBadge risk={c.risk} /><StateBadge state={c.status} /><span className="text-xs text-muted">{c.created_by_name} · {dateTime(c.created_at)}</span></span>
                      </li>
                    ))}
                  </ul>
                </Card>
              ) : null}

              <ProposalDrawer open={proposeOpen} onClose={() => setProposeOpen(false)} d={d} onCreated={() => state.reload()} />
              <Drawer open={evidenceOpen} onClose={() => setEvidenceOpen(false)} title="Chứng cứ crawler theo thời gian" width={560}>
                <p className="mb-2 text-sm text-muted">Mỗi lần kiểm tra là một snapshot riêng; lần mới không thay observation cũ.</p>
                <ul className="divide-y divide-border text-sm">
                  {d.observations.map((x) => (
                    <li key={x.id} className="py-2">
                      <span className="font-medium text-navy">{dateTime(x.fetched_at)}</span> · {x.blocked_reason ? `bỏ qua: ${x.blocked_reason}` : `HTTP ${x.status ?? "N/A"}`}{x.redirect_hops ? ` · ${x.redirect_hops} redirect` : ""}
                      <span className="block text-xs text-muted">Lần {x.crawl_run_id} ({x.run_state}{x.recheck ? ", kiểm tra lại" : ""}) · canonical {x.canonical ?? "không có"} · hash {x.content_hash?.slice(0, 19) ?? "N/A"}</span>
                    </li>
                  ))}
                </ul>
                {d.rechecks.length ? <p className="mt-3 text-xs text-muted">Kiểm tra lại gần đây: {d.rechecks.map((r) => `${r.id} (${r.state})`).join(", ")}</p> : null}
              </Drawer>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function Banner({ d }: { d: Detail }) {
  const o = d.latest_observation;
  if (o && (o.status ?? 0) >= 400) return <Notice tone="danger" title={`URL trả HTTP ${o.status}`}>{d.url.in_sitemap ? "URL vẫn nằm trong sitemap. " : ""}Xem issue liên quan để bỏ khỏi sitemap hoặc đề xuất redirect có duyệt.</Notice>;
  if (d.identity.canonical_match === false) return <Notice tone="danger" title="Canonical Google chọn khác canonical khai báo">Google đang chọn {d.identity.google_canonical}. Canonical là tín hiệu; sửa canonical không bảo đảm Google đổi lựa chọn ngay.</Notice>;
  if (o?.meta_robots?.includes("noindex")) return <Notice tone="warning" title="Trang đang noindex">Robots kiểm soát crawl, noindex kiểm soát lập chỉ mục; kiểm tra đây có phải chủ ý.</Notice>;
  if (o?.blocked_reason) return <Notice tone="warning" title="Crawler không fetch nội dung">{o.blocked_reason}. Robots.txt chặn crawl không bảo đảm URL bị loại khỏi index.</Notice>;
  return null;
}

function ResponseTab({ o }: { o: Obs }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <KeyValue items={[
        { label: "Trạng thái", value: o.blocked_reason ? `Không fetch (${o.blocked_reason})` : o.status === null ? "N/A" : <StatusBadge tone={(o.status ?? 0) >= 400 ? "danger" : "success"}>{`${o.status}`}</StatusBadge> },
        { label: "Content-Type", value: o.headers["content-type"] ?? "N/A" },
        { label: "Kích thước", value: o.bytes === null ? "N/A" : `${(o.bytes / 1024).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} KB` },
        { label: "Thời gian phản hồi", value: o.timing_ms === null ? "N/A" : fmtMs(o.timing_ms) },
        { label: "Content hash", value: <span className="break-all text-xs font-normal">{o.content_hash ?? "N/A"}</span> }
      ]} />
      <div>
        <p className="text-sm font-semibold text-navy">Chuỗi redirect</p>
        {o.redirect_chain.length ? (
          <ol className="mt-2 space-y-1 text-sm">
            {o.redirect_chain.map((h, i) => <li key={i} className="break-all"><StatusBadge tone="warning">{h.status}</StatusBadge> {h.url}</li>)}
            <li className="text-xs text-muted">Đích cuối trả HTTP {o.status ?? "N/A"}</li>
          </ol>
        ) : <p className="mt-1 text-sm text-muted">Không có redirect</p>}
      </div>
    </div>
  );
}

function HtmlTab({ o }: { o: Obs }) {
  return (
    <div className="space-y-4">
      {o.injection_flags.length ? <Notice tone="warning" title="Nội dung trang có câu lệnh nhắm vào AI">Hiển thị như dữ liệu, không thực thi. Mẫu khớp: {o.injection_flags.join(" | ")}</Notice> : null}
      <KeyValue items={[
        { label: "Title", value: o.title ?? "Thiếu" },
        { label: "H1", value: o.h1 ?? "Thiếu" },
        { label: "Meta robots", value: o.meta_robots ?? "Không có" },
        { label: "Canonical", value: <span className="break-all font-normal">{o.canonical ?? "Không khai báo"}</span> },
        { label: "Hreflang", value: o.hreflang.length ? <span className="font-normal">{o.hreflang.map((h) => `${h.hreflang} → ${h.href.replace(/^https?:\/\/[^/]+/, "")}`).join(", ")}</span> : "Không có" },
        { label: "Số từ", value: number(o.word_count) }
      ]} />
      <div>
        <p className="text-sm font-semibold text-navy">Dữ liệu có cấu trúc ({o.structured_data.length})</p>
        {o.structured_data.length ? o.structured_data.map((s, i) => (
          <div key={i} className="mt-2 rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">{s.type ?? "Không rõ loại"}</span>
              <StatusBadge tone={s.syntax.ok ? "success" : "danger"}>Cú pháp: {s.syntax.ok ? "hợp lệ" : "lỗi"}</StatusBadge>
              <StatusBadge tone={s.semantic.ok === null ? "neutral" : s.semantic.ok ? "success" : "danger"}>Nội dung: {s.semantic.ok === null ? "chưa đối chiếu" : s.semantic.ok ? "khớp" : "không khớp"}</StatusBadge>
              <StatusBadge tone="info">Điều kiện: {s.eligibility.status === "possible" ? "có thể" : s.eligibility.status === "not_applicable" ? "không áp dụng" : "chưa rõ"}</StatusBadge>
            </div>
            {s.syntax.errors.length ? <ul className="mt-1 list-inside list-disc text-xs text-danger">{s.syntax.errors.map((e) => <li key={e}>{e}</li>)}</ul> : null}
            {s.semantic.note ? <p className="mt-1 text-xs text-muted">{s.semantic.note}</p> : null}
            <pre className="mt-2 max-h-48 overflow-auto rounded bg-subtle p-2 text-xs">{s.raw}</pre>
          </div>
        )) : <p className="text-sm text-muted">Không có JSON-LD.</p>}
        <Link href="/technical/schema" className="mt-2 inline-block text-sm font-semibold text-primary hover:underline">Mở màn Schema</Link>
      </div>
    </div>
  );
}

function LinksTab({ d }: { d: Detail }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div>
        <p className="text-sm font-semibold text-navy">Link vào ({d.links.inlinks.length} theo lần crawl {d.links.source_run_id ?? "N/A"}; inventory {d.links.inventory_inlinks ?? "N/A"})</p>
        {d.links.inlinks.length ? <ul className="mt-2 space-y-1 text-sm">{d.links.inlinks.map((l) => <li key={l.url}><UrlLink id={l.url_id} path={l.path} url={l.url} /></li>)}</ul> : <p className="mt-1 text-sm text-warning">Không có link nội bộ trỏ vào (trang có thể mồ côi). <Link className="text-primary hover:underline" href="/links/internal">Đề xuất link</Link></p>}
      </div>
      <div>
        <p className="text-sm font-semibold text-navy">Link ra ({d.links.outlinks.length})</p>
        <ul className="mt-2 space-y-1 text-sm">
          {d.links.outlinks.map((l) => (
            <li key={l.url} className="flex flex-wrap items-center gap-2">
              {l.internal ? <UrlLink id={l.url_id} path={l.path} url={l.url} /> : <span className="break-all text-muted">{l.url}</span>}
              {!l.internal ? <StatusBadge tone="neutral">Ngoài site</StatusBadge> : l.indexability && l.indexability !== "indexable" ? <StatusBadge tone="warning">{INDEXABILITY_LABEL[l.indexability] ?? l.indexability}</StatusBadge> : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function PerfMini({ rows }: { rows: { field: PerfRow[]; lab: PerfRow[] } }) {
  if (!rows.field.length && !rows.lab.length) return <EmptyState title="Chưa có dữ liệu hiệu suất cho URL này" />;
  return (
    <div className="space-y-3 text-sm">
      {rows.field.slice(0, 2).map((f) => (
        <div key={f.id} className="flex flex-wrap items-center gap-2">
          <span className="w-40 text-muted">Field {f.device === "mobile" ? "di động" : "máy tính"} · {f.field_window}</span>
          <span>LCP</span><CwvChip kind="ms" value={f.lcp_ms} rating={f.ratings.lcp} reason={f.reason_null} />
          <span>INP</span><CwvChip kind="ms" value={f.inp_ms} rating={f.ratings.inp} reason={f.reason_null} />
          <span>CLS</span><CwvChip kind="cls" value={f.cls} rating={f.ratings.cls} reason={f.reason_null} />
        </div>
      ))}
      {rows.lab.slice(0, 2).map((l) => (
        <p key={l.id} className="text-xs text-muted">Lab {l.device} {dateTime(l.measured_at)}: điểm {l.perf_score ?? "N/A"}, LCP {fmtMs(l.lcp_ms)} · {l.environment} (chẩn đoán, không phải thứ hạng)</p>
      ))}
    </div>
  );
}

function UrlPicker({ currentId, siteId }: { currentId: string; siteId: string | null }) {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  const list = useApi<{ id: string; path: string; title: string | null; http_status: number | null }[]>(siteId ? `/technical/urls?site_id=${encodeURIComponent(siteId)}${query ? `&q=${encodeURIComponent(query)}` : ""}` : null);
  return (
    <form className="flex flex-wrap items-end gap-2" role="search" aria-label="Chọn URL" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
      <Field label="URL" htmlFor="url-pick" className="min-w-[240px] flex-1">
        <Select id="url-pick" value={currentId} onChange={(e) => router.push(`/technical/urls/${e.target.value}`)}>
          {!list.data?.some((u) => u.id === currentId) ? <option value={currentId}>{currentId}</option> : null}
          {(list.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.path}{u.http_status ? ` (HTTP ${u.http_status})` : " (chưa crawl)"}</option>)}
        </Select>
      </Field>
      <Field label="Lọc danh sách" htmlFor="url-q"><Input id="url-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="đường dẫn hoặc tiêu đề" /></Field>
      <Button type="submit" icon={<FileSearch className="h-4 w-4" />}>Tìm</Button>
    </form>
  );
}

function ProposalDrawer({ open, onClose, d, onCreated }: { open: boolean; onClose: () => void; d: Detail; onCreated: () => void }) {
  const toast = useToast();
  const [kind, setKind] = React.useState<"canonical" | "redirect">("canonical");
  const [target, setTarget] = React.useState("");
  const [code, setCode] = React.useState("301");
  const [reason, setReason] = React.useState("");
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [result, setResult] = React.useState<{ changeset_id: string; risk: string; status: string; approval_requirement: { approvers: number; roles: string[]; forbidSelf: boolean }; warnings: string[]; note: string } | null>(null);
  React.useEffect(() => {
    if (!open) return;
    setTarget(d.identity.canonical_match === false && d.identity.google_canonical ? d.identity.google_canonical : "");
    setReason("");
    setErr(null);
    setResult(null);
  }, [open, d.identity.canonical_match, d.identity.google_canonical]);
  const submit = useAction(async (key: string) => {
    setErr(null);
    try {
      const r = await api.post<NonNullable<typeof result>>("/technical-proposals", { url_id: d.url.id, kind, target_url: target.trim(), reason: reason.trim(), ...(kind === "redirect" ? { status_code: Number(code) } : {}) }, key);
      setResult(r.data);
      toast.push({ tone: "success", title: `Đã tạo changeset ${r.data.changeset_id} (chưa áp dụng)` });
      onCreated();
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  const req = kind === "canonical" ? d.approval_hint.canonical : d.approval_hint.redirect;
  const invalid = !target.trim() ? "Nhập URL đích" : reason.trim().length < 10 ? "Nhập lý do ít nhất 10 ký tự" : null;
  return (
    <Drawer open={open} onClose={onClose} title="Tạo đề xuất sửa kỹ thuật" width={560}
      footer={<><Button onClick={onClose}>Đóng</Button><Button variant="warning" loading={submit.pending} disabledReason={result ? "Đã tạo changeset" : invalid} onClick={() => void submit.run()}>Tạo changeset (không tự áp dụng)</Button></>}>
      <div className="space-y-4 text-sm">
        <Notice tone="warning" title="Thay đổi rủi ro cao">Canonical và redirect cần người duyệt cấp cao khác người tạo ({req.approvers} người: {req.roles.join(", ")}). Không có gì thay đổi trên website cho tới khi changeset được duyệt, thực thi và xác minh.</Notice>
        <SegmentedControl label="Loại đề xuất" value={kind} onChange={setKind} options={[{ key: "canonical", label: "Sửa canonical" }, { key: "redirect", label: "Redirect" }]} />
        <Field label="URL đích" htmlFor="pp-target" required hint={`Đường dẫn tương đối hoặc URL trên ${d.site.allowed_hosts.join(", ")}`}><Input id="pp-target" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="/blog/..." /></Field>
        {kind === "redirect" ? <Field label="Mã redirect" htmlFor="pp-code"><Select id="pp-code" value={code} onChange={(e) => setCode(e.target.value)}><option value="301">301 (vĩnh viễn)</option><option value="308">308 (vĩnh viễn, giữ method)</option><option value="302">302 (tạm thời)</option><option value="307">307 (tạm thời, giữ method)</option></Select></Field> : null}
        <Field label="Lý do và bằng chứng" htmlFor="pp-reason" required><Textarea id="pp-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div>
          <p className="mb-1 font-semibold text-navy">Khác biệt (phạm vi: 1 URL)</p>
          <ApprovalDiff beforeLabel={kind === "canonical" ? "Canonical hiện tại" : "URL hiện tại"} before={<span className="break-all text-sm">{kind === "canonical" ? d.identity.declared_canonical ?? "Không có" : d.url.path}</span>} afterLabel={kind === "canonical" ? "Canonical đề xuất" : `Redirect ${code} tới`} after={<span className="break-all text-sm">{target || "?"}</span>} note="Hệ quả: tín hiệu canonical/redirect thay đổi; Google tự quyết định URL chuẩn, không bảo đảm thứ hạng." />
        </div>
        {err ? <Notice tone="danger" title={err.code === "HARD_BLOCKER" ? "Bị chặn" : err.code === "SCOPE_UNSAFE" ? "Đích ngoài phạm vi an toàn" : err.message}>{err.message} · Mã {err.code}{err.requestId ? ` · yêu cầu ${err.requestId}` : ""}</Notice> : null}
        {result ? <><ChangesetNotice result={result} />{result.warnings.length ? <ul className="list-inside list-disc text-xs text-warning">{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}</> : null}
      </div>
    </Drawer>
  );
}
