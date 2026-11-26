"use client";
/**
 * S24 Lập chỉ mục và sitemap (/technical/indexing, docs/spec/ui/SEO_24.jpg).
 * Tách: URL đã phát hiện, trong sitemap, đã gửi thông báo, kết quả URL Inspection, trạng thái index quan sát.
 * IndexNow/sitemap chỉ "đã nhận" (không phải đã index). Inspection là bản trong index, không phải live test.
 * Google Indexing API chỉ cho JobPosting/BroadcastEvent: trang khác not_eligible kèm lý do.
 */
import * as React from "react";
import Link from "next/link";
import { BellRing, FileSearch, Network, Send, Upload } from "lucide-react";
import { Button, Card, DataTable, Drawer, EmptyState, Field, Input, KeyValue, MetricCard, Notice, ProgressBar, RingProgress, Select, StatusBadge, useToast, type Column } from "@taki/design-system";
import type { RatioResult } from "@taki/domain";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ExternalSource, SiteSelect, UrlLink, useSiteParam } from "@/components/g4-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Row {
  id: string; url: string; path: string; title: string | null; page_type: string;
  discovery: { discovered: boolean; source: string; last_crawled_at: string | null; http_status: number | null; indexability: string };
  in_sitemap: boolean;
  last_submission: { id: string; method: string; status: string; submitted_at: string; note: string } | null;
  inspection: { id: string; method: string; coverage_state: string; indexing_state: string | null; google_canonical: string | null; user_canonical: string | null; last_crawl_time: string | null; inspected_at: string; note: string } | null;
  index_state: string; observed_at: string | null; state: string; state_label: string;
  indexing_api: { eligible: boolean; reason: string };
}
interface Data {
  summary: { discovered: number; in_sitemap: number; notified: number; inspected: number; observed_indexed: number; observed_excluded: number; observed_not_indexed: number; unknown: number; indexed_ratio: RatioResult; note: string };
  items: Row[];
  state_counts: Record<string, number>;
  sitemaps: { id: string; url: string; kind: string; url_count: number; last_generated_at: string | null; last_submitted_at: string | null; errors: number; warnings: number; status: string; last_submission: { id: string; status: string; response_code: number | null; submitted_at: string; note: string } | null }[];
  sitemap_reports: { id: string; url: string; summary: string; observed_at: string }[];
  submissions: { id: string; method: string; urls: string[]; paths: string[]; status: string; response_code: number | null; note: string; submitted_at: string; submitted_by_name: string; meaning: string }[];
  quota: { date: string; timezone: string; inspection: { used: number; limit: number; remaining: number; unit: string }; indexnow: { used: number; limit: number; remaining: number; unit: string } };
  capabilities: { inspection: { available: boolean; reason: string | null }; sitemap_submit: { available: boolean; reason: string | null }; indexnow: { available: boolean; reason: string | null }; indexing_api: { available: boolean; eligible_urls: number; reason: string } };
  can: { submit: boolean };
}

const STATE_TONE: Record<string, "success" | "warning" | "danger" | "info" | "neutral" | "pending"> = { indexed: "success", excluded: "warning", not_indexed: "neutral", submitted_pending: "info", not_inspected: "pending" };
const METHOD_LABEL: Record<string, string> = { indexnow: "IndexNow", gsc_sitemap_submit: "Gửi sitemap (Search Console)", sitemap_ping: "Ping sitemap", indexing_api: "Google Indexing API" };
const SUB_STATUS: Record<string, string> = { received: "Đã nhận", queued: "Trong hàng đợi", rejected: "Bị từ chối", error: "Lỗi", not_eligible: "Không đủ điều kiện" };

export default function IndexingPage() {
  const { can } = useSession();
  const toast = useToast();
  const { state, setState, siteId, sites } = useSiteParam({ state: "all", q: "", url: "" });
  const [cursor, setCursor] = React.useState<string[]>([]);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [q, setQ] = React.useState(state.q);
  const [lastInspection, setLastInspection] = React.useState<{ url_id: string; coverage_state: string; inspected_at: string; note: string; google_canonical: string | null } | null>(null);
  const qs = new URLSearchParams({ ...(siteId ? { site_id: siteId } : {}), state: state.state || "all", ...(state.q ? { q: state.q } : {}), limit: "25", ...(cursor.length ? { cursor: cursor[cursor.length - 1] } : {}) }).toString();
  const data = useApi<Data>(`/indexing?${qs}`);
  const setFilter = (patch: Record<string, string | null>) => { setCursor([]); setSelected([]); setState(patch); };
  const submitDenied = can("index.submit") ? null : "Cần quyền gửi index (Technical SEO, SEO Lead, Publisher)";

  const inspect = useAction(async (key: string, urlId: string) => {
    const r = await api.post<{ url_id: string; coverage_state: string; inspected_at: string; note: string; google_canonical: string | null }>("/inspections", { site_id: siteId, url_id: urlId }, key);
    setLastInspection(r.data);
    toast.push({ tone: "success", title: `URL Inspection: ${r.data.coverage_state}`, detail: "Bản trong index, không phải live test" });
    data.reload();
    return r;
  });
  const indexnow = useAction(async (key: string, ids: string[]) => {
    const r = await api.post<{ status: string; urls: string[]; note: string; warnings: string[] }>("/indexnow-submissions", { site_id: siteId, url_ids: ids }, key);
    toast.push({ tone: "success", title: `IndexNow đã nhận ${r.data.urls.length} URL`, detail: "Đã nhận không có nghĩa đã lập chỉ mục" });
    setSelected([]);
    data.reload();
    return r;
  });
  const sitemap = useAction(async (key: string, id: string) => {
    const r = await api.post<{ status: string; note: string }>("/sitemap-submissions", { sitemap_id: id }, key);
    toast.push({ tone: "success", title: "Search Console đã nhận sitemap", detail: r.data.note });
    data.reload();
    return r;
  });

  const columns: Column<Row>[] = [
    { key: "url", header: "URL", cell: (r) => <span><UrlLink id={r.id} path={r.path} url={r.url} /><span className="block text-xs text-muted">{r.title ?? ""}</span></span> },
    { key: "discovery", header: "Phát hiện", cell: (r) => <span className="text-xs">{r.discovery.source}{r.discovery.http_status ? ` · HTTP ${r.discovery.http_status}` : " · chưa crawl"}</span>, hideable: true },
    { key: "sitemap", header: "Sitemap", cell: (r) => r.in_sitemap ? <StatusBadge tone="info">Có</StatusBadge> : <span className="text-muted">Không</span> },
    { key: "submission", header: "Thông báo gần nhất", cell: (r) => r.last_submission ? <span className="text-xs">{METHOD_LABEL[r.last_submission.method] ?? r.last_submission.method}: {SUB_STATUS[r.last_submission.status] ?? r.last_submission.status}<span className="block text-muted">{dateTime(r.last_submission.submitted_at)}</span></span> : <span className="text-xs text-muted">Chưa gửi</span>, hideable: true },
    { key: "inspection", header: "URL Inspection", cell: (r) => r.inspection ? <span className="text-xs">{r.inspection.coverage_state}<span className="block text-muted">{dateTime(r.inspection.inspected_at)}</span></span> : <span className="text-xs text-muted">Chưa kiểm tra</span> },
    { key: "state", header: "Trạng thái quan sát", cell: (r) => <StatusBadge tone={STATE_TONE[r.state] ?? "neutral"}>{r.state_label}</StatusBadge> },
    { key: "api", header: "Indexing API", cell: (r) => <span title={r.indexing_api.reason} className="cursor-help text-xs text-muted">{r.indexing_api.eligible ? "Đủ điều kiện" : "Không áp dụng"}</span>, hideable: true, defaultHidden: true },
    { key: "act", header: <span className="sr-only">Hành động</span>, cell: (r) => (
      <span className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" icon={<FileSearch className="h-3.5 w-3.5" />} loading={inspect.pending} disabledReason={submitDenied ?? (data.data?.capabilities.inspection.available ? null : data.data?.capabilities.inspection.reason ?? "Không khả dụng") ?? (data.data && data.data.quota.inspection.remaining <= 0 ? "Hết quota kiểm tra hôm nay" : null)} onClick={() => void inspect.run(r.id)}>Kiểm tra URL</Button>
        <ExternalSource href={r.url} />
      </span>
    ) }
  ];

  return (
    <div className="space-y-5">
      <PageHeader title="Lập chỉ mục và sitemap" subtitle="Theo dõi URL được phát hiện, gửi sitemap, kiểm tra index và lỗi lập chỉ mục." actions={<SiteSelect value={siteId} sites={sites} onChange={(id) => { setCursor([]); setSelected([]); setState({ site: id, url: null }); }} />} />
      <MetaBar meta={data.meta} onRefresh={data.reload} label="Lần kiểm tra index gần nhất" />
      <ApiState state={data}>
        {(d) => {
          const detail = d.items.find((r) => r.id === state.url) ?? null;
          return (
            <>
              <Card title="Indexing console" subtitle="Mỗi cột là một nguồn độc lập, không nối thành phễu">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-6">
                  <MetricCard label="Đã phát hiện" value={number(d.summary.discovered)} source="Inventory URL (crawl, CMS, nội dung)" />
                  <MetricCard label="Trong sitemap" value={number(d.summary.in_sitemap)} source="Sitemap membership" />
                  <MetricCard label="Đã gửi thông báo" value={number(d.summary.notified)} source="IndexNow / Indexing API: đã nhận" />
                  <MetricCard label="Đã kiểm tra" value={number(d.summary.inspected)} source="URL Inspection (bản trong index)" />
                  <MetricCard label="Quan sát trong index" value={number(d.summary.observed_indexed)} source={`${number(d.summary.observed_excluded)} bị loại · ${number(d.summary.observed_not_indexed)} chưa index · ${number(d.summary.unknown)} chưa rõ`} />
                  <div className="flex flex-col items-center justify-center rounded-lg border border-border p-3">
                    <RingProgress value={d.summary.indexed_ratio.value} size={110} label={percent(d.summary.indexed_ratio.value)} sublabel={`${number(d.summary.observed_indexed)}/${number(d.summary.discovered)}`} />
                    <p className="mt-1 text-center text-xs text-muted">Tỷ lệ quan sát, không bảo đảm toàn bộ URL</p>
                  </div>
                </div>
                <p className="mt-3 text-xs text-muted">{d.summary.note}</p>
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Hành động nhanh" className="xl:col-span-2">
                  <div className="flex flex-wrap gap-2">
                    <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={sitemap.pending} disabledReason={submitDenied ?? (d.capabilities.sitemap_submit.available ? (d.sitemaps.length ? null : "Chưa có sitemap") : d.capabilities.sitemap_submit.reason)} onClick={() => d.sitemaps[0] && void sitemap.run(d.sitemaps[0].id)}>Gửi sitemap chính</Button>
                    <Button icon={<BellRing className="h-4 w-4" />} loading={indexnow.pending} disabledReason={submitDenied ?? (!d.capabilities.indexnow.available ? d.capabilities.indexnow.reason : !selected.length ? "Chọn URL trong bảng để thông báo" : selected.length > d.quota.indexnow.remaining ? `Vượt hạn mức còn ${d.quota.indexnow.remaining} URL hôm nay` : null)} onClick={() => void indexnow.run(selected)}>Thông báo IndexNow ({selected.length})</Button>
                    <Button icon={<Upload className="h-4 w-4" />} disabledReason={d.capabilities.indexing_api.reason}>Google Indexing API</Button>
                  </div>
                  <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <p className="text-sm font-semibold text-navy">Hạn mức URL Inspection hôm nay</p>
                      <p className="text-xs text-muted">{d.quota.inspection.used}/{d.quota.inspection.limit} {d.quota.inspection.unit} · ngày {d.quota.date} ({d.quota.timezone})</p>
                      <div className="mt-1"><ProgressBar value={d.quota.inspection.used} max={d.quota.inspection.limit} tone={d.quota.inspection.remaining ? "info" : "danger"} label="Quota URL Inspection" /></div>
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-navy">Hạn mức IndexNow hôm nay</p>
                      <p className="text-xs text-muted">{d.quota.indexnow.used}/{d.quota.indexnow.limit} {d.quota.indexnow.unit}; dùng cho URL quan trọng</p>
                      <div className="mt-1"><ProgressBar value={d.quota.indexnow.used} max={d.quota.indexnow.limit} label="Quota IndexNow" /></div>
                    </div>
                  </div>
                  {lastInspection ? (
                    <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div className="rounded-md border border-primary/30 bg-primary-soft/40 p-3 text-sm">
                        <p className="font-semibold text-navy">URL Inspection (bản trong index)</p>
                        <p>{lastInspection.coverage_state}</p>
                        <p className="text-xs text-muted">{dateTime(lastInspection.inspected_at)} · {lastInspection.note}</p>
                      </div>
                      <div className="rounded-md border border-border p-3 text-sm">
                        <p className="font-semibold text-navy">Fetch trực tiếp của hệ thống</p>
                        <p className="text-xs text-muted">Không gộp với kết quả Google. Dùng Kiểm tra lại ở màn chẩn đoán để có quan sát crawler mới.</p>
                        <Link href={`/technical/urls/${lastInspection.url_id}`} className="text-sm font-semibold text-primary hover:underline">Mở chẩn đoán URL</Link>
                      </div>
                    </div>
                  ) : null}
                </Card>
                <Notice tone="warning" title="Gửi URL không bảo đảm lập chỉ mục">
                  Công cụ tìm kiếm tự đánh giá và quyết định có lập chỉ mục hay không. Sitemap và IndexNow chỉ xác nhận đã nhận. Không dùng Google Indexing API đại trà: chỉ cho trang JobPosting hoặc BroadcastEvent.
                </Notice>
              </div>

              <Card title="Danh sách URL theo trạng thái" subtitle="Chọn URL để thông báo IndexNow; kiểm tra URL dùng quota ngày">
                <form className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-3" role="search" aria-label="Lọc URL" onSubmit={(e) => { e.preventDefault(); setFilter({ q: q.trim() || null }); }}>
                  <Field label="Trạng thái" htmlFor="ix-state">
                    <Select id="ix-state" value={state.state} onChange={(e) => setFilter({ state: e.target.value })}>
                      <option value="all">Tất cả</option>
                      <option value="indexed">Đã quan sát trong index ({d.state_counts.indexed ?? 0})</option>
                      <option value="submitted_pending">Đã gửi, chờ kiểm tra ({d.state_counts.submitted_pending ?? 0})</option>
                      <option value="not_inspected">Chưa kiểm tra ({d.state_counts.not_inspected ?? 0})</option>
                      <option value="excluded">Bị loại khỏi index ({d.state_counts.excluded ?? 0})</option>
                      <option value="not_indexed">Chưa trong index ({d.state_counts.not_indexed ?? 0})</option>
                      <option value="in_sitemap">Trong sitemap</option>
                    </Select>
                  </Field>
                  <Field label="Tìm URL" htmlFor="ix-q"><Input id="ix-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="/blog/..." /></Field>
                  <div className="flex items-end"><Button type="submit">Lọc</Button></div>
                </form>
                <DataTable<Row>
                  caption="URL theo trạng thái lập chỉ mục"
                  rows={d.items}
                  rowKey={(r) => r.id}
                  columns={columns}
                  selectable={can("index.submit")}
                  selected={selected}
                  onSelectedChange={setSelected}
                  onRowClick={(r) => setState({ url: r.id })}
                  mobileCard={(r) => (
                    <div className="space-y-1 text-sm">
                      <div className="flex items-start justify-between gap-2"><UrlLink id={r.id} path={r.path} /><StatusBadge tone={STATE_TONE[r.state] ?? "neutral"}>{r.state_label}</StatusBadge></div>
                      <p className="text-xs text-muted">{r.in_sitemap ? "Trong sitemap" : "Ngoài sitemap"} · {r.inspection ? `${r.inspection.coverage_state} (${dateTime(r.inspection.inspected_at)})` : "chưa kiểm tra"}</p>
                    </div>
                  )}
                  empty={<EmptyState title="Không có URL khớp bộ lọc" />}
                  footer={{ total: data.page?.total ?? d.items.length, source: "site_urls + index_observations + index_submissions", nextCursor: data.page?.next_cursor ?? null, hasPrev: cursor.length > 0, onNext: data.page?.next_cursor ? () => { setSelected([]); setCursor((c) => [...c, data.page!.next_cursor!]); } : undefined, onPrev: cursor.length ? () => { setSelected([]); setCursor((c) => c.slice(0, -1)); } : undefined }}
                />
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Sitemap" icon={<Network className="h-5 w-5 text-primary" aria-hidden />}>
                  {d.sitemaps.length ? (
                    <ul className="space-y-3">
                      {d.sitemaps.map((s) => (
                        <li key={s.id} className="rounded-md border border-border p-3 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="break-all font-semibold text-navy">{s.url}</span>
                            <StatusBadge tone={s.errors ? "danger" : s.warnings ? "warning" : "success"}>{s.errors ? `${s.errors} lỗi` : s.warnings ? `${s.warnings} cảnh báo` : "Hợp lệ"}</StatusBadge>
                          </div>
                          <KeyValue className="mt-1" items={[
                            { label: "URL trong sitemap", value: number(s.url_count) },
                            { label: "Tạo lần cuối", value: dateTime(s.last_generated_at) },
                            { label: "Lần gửi gần nhất", value: s.last_submission ? `${SUB_STATUS[s.last_submission.status] ?? s.last_submission.status} · ${dateTime(s.last_submission.submitted_at)}` : "Chưa gửi" }
                          ]} />
                          <Button size="sm" className="mt-2" icon={<Send className="h-3.5 w-3.5" />} loading={sitemap.pending} disabledReason={submitDenied ?? (d.capabilities.sitemap_submit.available ? null : d.capabilities.sitemap_submit.reason)} onClick={() => void sitemap.run(s.id)}>Gửi sitemap</Button>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Chưa có sitemap" description="Khai báo sitemap trong robots.txt hoặc kết nối CMS." />}
                  {d.sitemap_reports.length ? <p className="mt-3 text-xs text-muted">Báo cáo sitemap gần nhất: {d.sitemap_reports[0].summary} ({dateTime(d.sitemap_reports[0].observed_at)})</p> : null}
                </Card>
                <Card title="Lịch sử gửi" subtitle="Đã nhận khác đã lập chỉ mục">
                  {d.submissions.length ? (
                    <ul className="divide-y divide-border text-sm">
                      {d.submissions.map((s) => (
                        <li key={s.id} className="py-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-navy">{METHOD_LABEL[s.method] ?? s.method}</span>
                            <StatusBadge tone={s.status === "received" ? "info" : s.status === "not_eligible" ? "neutral" : "danger"}>{SUB_STATUS[s.status] ?? s.status}{s.response_code ? ` (${s.response_code})` : ""}</StatusBadge>
                          </div>
                          <p className="text-xs text-muted">{s.paths.join(", ")} · {s.submitted_by_name} · {dateTime(s.submitted_at)}</p>
                          <p className="text-xs">{s.note}</p>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Chưa gửi thông báo nào" />}
                </Card>
              </div>

              <Drawer open={Boolean(detail)} onClose={() => setState({ url: null })} title={detail?.path ?? ""} width={600}>
                {detail ? (
                  <div className="space-y-4 text-sm">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <section className="rounded-md border border-primary/30 p-3" aria-label="Kết quả URL Inspection">
                        <p className="font-semibold text-navy">URL Inspection (bản trong index)</p>
                        {detail.inspection ? (
                          <KeyValue items={[
                            { label: "Coverage", value: detail.inspection.coverage_state },
                            { label: "Indexing", value: detail.inspection.indexing_state ?? "N/A" },
                            { label: "Canonical Google", value: <span className="break-all font-normal">{detail.inspection.google_canonical ?? "N/A"}</span> },
                            { label: "Google crawl", value: dateTime(detail.inspection.last_crawl_time) },
                            { label: "Kiểm tra lúc", value: dateTime(detail.inspection.inspected_at) }
                          ]} />
                        ) : <p className="text-muted">Chưa kiểm tra.</p>}
                        <p className="mt-1 text-xs text-muted">Không phải live test.</p>
                      </section>
                      <section className="rounded-md border border-border p-3" aria-label="Quan sát crawler">
                        <p className="font-semibold text-navy">Fetch của hệ thống (crawler)</p>
                        <KeyValue items={[
                          { label: "HTTP", value: detail.discovery.http_status ?? "Chưa crawl" },
                          { label: "Indexability", value: detail.discovery.indexability },
                          { label: "Crawl lần cuối", value: dateTime(detail.discovery.last_crawled_at) },
                          { label: "Sitemap", value: detail.in_sitemap ? "Có" : "Không" }
                        ]} />
                        <Link href={`/technical/urls/${detail.id}`} className="text-sm font-semibold text-primary hover:underline">Chẩn đoán chi tiết</Link>
                      </section>
                    </div>
                    <Notice tone="info" title="Google Indexing API">{detail.indexing_api.reason}</Notice>
                    {detail.last_submission ? <p className="text-xs text-muted">Thông báo gần nhất: {METHOD_LABEL[detail.last_submission.method]} {SUB_STATUS[detail.last_submission.status]} · {dateTime(detail.last_submission.submitted_at)}. {detail.last_submission.note}</p> : null}
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary" icon={<FileSearch className="h-4 w-4" />} loading={inspect.pending} disabledReason={submitDenied ?? (d.capabilities.inspection.available ? (d.quota.inspection.remaining > 0 ? null : "Hết quota kiểm tra hôm nay") : d.capabilities.inspection.reason)} onClick={() => void inspect.run(detail.id)}>Kiểm tra URL</Button>
                      <Button icon={<BellRing className="h-4 w-4" />} loading={indexnow.pending} disabledReason={submitDenied ?? (d.capabilities.indexnow.available ? null : d.capabilities.indexnow.reason)} onClick={() => void indexnow.run([detail.id])}>Thông báo IndexNow</Button>
                      <ExternalSource href={detail.url} />
                    </div>
                    {inspect.error ? <ErrorLine e={inspect.error} /> : null}
                  </div>
                ) : null}
              </Drawer>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function ErrorLine({ e }: { e: ApiError }) {
  return <Notice tone={e.code === "RATE_LIMITED" ? "warning" : "danger"} title={e.message}>Mã {e.code}{e.requestId ? ` · yêu cầu ${e.requestId}` : ""}</Notice>;
}
