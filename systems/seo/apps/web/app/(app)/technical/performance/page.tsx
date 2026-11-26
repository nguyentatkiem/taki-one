"use client";
/**
 * S25 Hiệu suất và Core Web Vitals (/technical/performance, docs/spec/ui/SEO_25.jpg).
 * Hai vùng tách riêng: dữ liệu thực địa (CrUX p75, 28 ngày, URL/origin/template, thiết bị) và lab (Lighthouse, môi trường).
 * Thiếu mẫu field = N/A có lý do, không tô đỏ; origin fallback ghi rõ không phải số của URL; điểm lab không phải thứ hạng.
 */
import * as React from "react";
import Link from "next/link";
import { Bell, FlaskConical, Layers, Play, Users, Wrench } from "lucide-react";
import { Button, Card, Drawer, EmptyState, Field, LineChart, Notice, SegmentedControl, Select, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CwvChip, IssueStatusBadge, SevBadge, SiteSelect, UrlLink, fmtCls, fmtMs, useSiteParam } from "@/components/g4-shared";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dateTime, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Metric { p75: number | null; rating: string | null; reason_null: string | null }
interface FieldRow { id: string; url: string; path: string; url_id?: string | null; title?: string | null; scope: string; scope_label: string; template: string | null; device: string; source: string; field_window: string | null; sample_available: boolean; threshold_version: string; measured_at: string; metrics: { lcp: Metric; inp: Metric; cls: Metric }; assessment: "pass" | "fail" | null; assessment_note: string | null; fallback: { scope: string; label: string; lcp: Metric; inp: Metric; cls: Metric; measured_at: string } | null }
interface LabRow { id: string; url: string; path: string; url_id: string | null; template: string | null; device: string; source: string; environment: string | null; perf_score: number | null; lcp_ms: number | null; cls: number | null; ttfb_ms: number | null; measured_at: string; ratings: { lcp: string | null; cls: string | null }; previous: { perf_score: number | null; lcp_ms: number | null; environment: string | null; measured_at: string; comparable: boolean; warning: string | null } | null; note: string }
interface Data {
  device: string;
  thresholds: { version: string; lcp_ms: { good: number; poor: number }; inp_ms: { good: number; poor: number }; cls: { good: number; poor: number } };
  field: { source: string; definition: string; origin: FieldRow | null; trend: { measured_at: string; lcp_ms: number | null; inp_ms: number | null; cls: number | null }[]; urls: FieldRow[]; templates: FieldRow[] };
  lab: { source: string; definition: string; runs: LabRow[]; environments: string[] };
  templates: { template: string; field: FieldRow | null; lab: LabRow[]; urls_with_field: number; urls_without_sample: number; lab_environments: (string | null)[] }[];
  issues: { id: string; title: string; severity: string; status: string; path: string | null; assignee_user_id: string | null; version: number; remediation: string; verify_method: string }[];
  urls: { id: string; url: string; path: string; template: string | null; title: string | null }[];
  capabilities: { lab_run: boolean; lab_run_reason: string | null; monitor: boolean; monitor_reason: string };
  can: { run: boolean; assign: boolean };
}
const TEMPLATE_LABEL: Record<string, string> = { course_landing_v2: "Landing khoá học", blog_post_v3: "Bài viết", page_v1: "Trang chung" };

export default function PerformancePage() {
  const { state, setState, siteId, sites, qsSite } = useSiteParam({ device: "mobile" });
  const device = state.device === "desktop" ? "desktop" : "mobile";
  const data = useApi<Data>(`/performance?${qsSite}${qsSite ? "&" : ""}device=${device}`);
  const [labOpen, setLabOpen] = React.useState(false);
  const [assignOpen, setAssignOpen] = React.useState(false);
  return (
    <div className="space-y-5">
      <PageHeader
        title="Hiệu suất và Core Web Vitals"
        subtitle="Theo dõi trải nghiệm thực địa và chẩn đoán phòng thử nghiệm; hai nguồn không thay thế nhau."
        actions={
          <>
            <SiteSelect value={siteId} sites={sites} onChange={(id) => setState({ site: id })} />
            <SegmentedControl label="Thiết bị" value={device} onChange={(v) => setState({ device: v })} options={[{ key: "mobile", label: "Di động" }, { key: "desktop", label: "Máy tính" }]} />
          </>
        }
      />
      <MetaBar meta={data.meta} onRefresh={data.reload} label="Dữ liệu CrUX tới ngày" />
      <ApiState state={data}>
        {(d) => (
          <>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={() => setLabOpen(true)} disabledReason={!d.can.run ? "Cần quyền chạy kỹ thuật" : d.capabilities.lab_run ? null : d.capabilities.lab_run_reason}>Chạy lab</Button>
              <a href="#templates" className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><Layers className="h-4 w-4" aria-hidden />So sánh template</a>
              <Button icon={<Users className="h-4 w-4" />} onClick={() => setAssignOpen(true)} disabledReason={!d.can.assign ? "Cần quyền kỹ thuật để giao việc" : d.issues.some((i) => i.status !== "resolved") ? null : "Không có issue hiệu suất đang mở"}>Giao developer</Button>
              <Button icon={<Bell className="h-4 w-4" />} disabledReason={d.capabilities.monitor_reason}>Theo dõi</Button>
            </div>
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
              <Card title={`Dữ liệu thực địa · ${d.field.origin?.field_window ?? "28 ngày"}`} subtitle={`${d.field.source} · p75 · ${d.field.origin ? d.field.origin.scope_label : "origin"} · ${device === "mobile" ? "di động" : "máy tính"} · ngưỡng ${d.thresholds.version}`} className="xl:col-span-3" icon={<Users className="h-5 w-5 text-primary" aria-hidden />}>
                {d.field.origin ? (
                  <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <FieldMetric label="LCP" m={d.field.origin.metrics.lcp} kind="ms" threshold={`Tốt ≤ ${fmtMs(d.thresholds.lcp_ms.good)}`} />
                      <FieldMetric label="INP" m={d.field.origin.metrics.inp} kind="ms" threshold={`Tốt ≤ ${fmtMs(d.thresholds.inp_ms.good)}`} />
                      <FieldMetric label="CLS" m={d.field.origin.metrics.cls} kind="cls" threshold={`Tốt ≤ ${fmtCls(d.thresholds.cls.good)}`} />
                    </div>
                    <p className="mt-2 text-xs text-muted">Đánh giá origin: {d.field.origin.assessment === "pass" ? "đạt cả ba ngưỡng" : d.field.origin.assessment === "fail" ? "chưa đạt ít nhất một ngưỡng" : d.field.origin.assessment_note} · đo {dateTime(d.field.origin.measured_at)}. {d.field.definition}.</p>
                    {d.field.trend.length > 1 ? (
                      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <LineChart labels={d.field.trend.map((x) => shortDate(x.measured_at))} series={[{ key: "lcp", label: "LCP p75 (giây)", color: "#0176D3", values: d.field.trend.map((x) => (x.lcp_ms === null ? null : x.lcp_ms / 1000)), area: true }]} yFormat={(v) => `${v.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} s`} yLabel="LCP" summary={`LCP p75 origin qua ${d.field.trend.length} lần đọc CrUX, mới nhất ${fmtMs(d.field.trend[d.field.trend.length - 1].lcp_ms)}`} highlightLast height={180} />
                        <LineChart labels={d.field.trend.map((x) => shortDate(x.measured_at))} series={[{ key: "inp", label: "INP p75 (ms)", color: "#06A59A", values: d.field.trend.map((x) => x.inp_ms) }]} yFormat={(v) => `${Math.round(v)} ms`} yLabel="INP" summary={`INP p75 origin qua ${d.field.trend.length} lần đọc CrUX, mới nhất ${fmtMs(d.field.trend[d.field.trend.length - 1].inp_ms)}`} highlightLast height={180} />
                      </div>
                    ) : null}
                  </>
                ) : <EmptyState title="Chưa có dữ liệu thực địa" description="Kết nối CrUX/PageSpeed hoặc website chưa đủ lượt truy cập để có mẫu." />}
              </Card>
              <Card title="Lighthouse · lần chạy" subtitle="Kết quả phòng thử nghiệm (mô phỏng), không phải thứ hạng" className="xl:col-span-2" icon={<FlaskConical className="h-5 w-5 text-primary" aria-hidden />}>
                {d.lab.runs.length ? (
                  <ul className="space-y-3">
                    {d.lab.runs.map((l) => (
                      <li key={l.id} className="rounded-md border border-border p-3 text-sm">
                        <div className="flex items-start justify-between gap-3">
                          <span className="min-w-0"><UrlLink id={l.url_id} path={l.path} url={l.url} /><span className="block text-xs text-muted">{dateTime(l.measured_at)}</span></span>
                          <span className="text-right"><span className="text-2xl font-extrabold tabular-nums text-navy">{l.perf_score ?? "N/A"}</span><span className="text-xs text-muted">/100</span><span className="block text-xs text-muted">điểm lab</span></span>
                        </div>
                        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">LCP <CwvChip kind="ms" value={l.lcp_ms} rating={l.ratings.lcp} /> CLS <CwvChip kind="cls" value={l.cls} rating={l.ratings.cls} /> TTFB {fmtMs(l.ttfb_ms)}</p>
                        <p className="mt-1 text-xs text-muted">Môi trường: {l.environment ?? "không ghi"}</p>
                        {l.previous ? <p className={`mt-1 text-xs ${l.previous.comparable ? "text-muted" : "text-warning"}`}>Lần trước {dateTime(l.previous.measured_at)}: {l.previous.perf_score ?? "N/A"} điểm, LCP {fmtMs(l.previous.lcp_ms)}. {l.previous.warning ?? "Cùng môi trường, so sánh được."}</p> : null}
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Chưa có lần chạy lab" />}
                <Notice tone="info" className="mt-3">Điểm Lighthouse phản ánh kiểm thử trong môi trường lab, <strong>không phải thứ hạng trên Google</strong> và không thay dữ liệu thực địa.</Notice>
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <Card id="templates" title="So sánh theo template" subtitle="Field gộp URL cùng template; lab chỉ so trong cùng môi trường">
                {d.templates.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[520px] text-sm">
                      <caption className="sr-only">Core Web Vitals theo template</caption>
                      <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Template</th><th className="px-3 py-2">LCP</th><th className="px-3 py-2">INP</th><th className="px-3 py-2">CLS</th><th className="px-3 py-2">Lab</th></tr></thead>
                      <tbody>
                        {d.templates.map((t) => (
                          <tr key={t.template} className="border-t border-border">
                            <td className="px-3 py-2"><span className="font-medium text-navy">{TEMPLATE_LABEL[t.template] ?? t.template}</span><span className="block text-xs text-muted">{t.template} · {t.urls_with_field} URL có mẫu{t.urls_without_sample ? `, ${t.urls_without_sample} thiếu mẫu` : ""}</span></td>
                            <td className="px-3 py-2"><CwvChip kind="ms" value={t.field?.metrics.lcp.p75 ?? null} rating={t.field?.metrics.lcp.rating ?? null} reason={t.field?.metrics.lcp.reason_null ?? "Chưa có field theo template"} /></td>
                            <td className="px-3 py-2"><CwvChip kind="ms" value={t.field?.metrics.inp.p75 ?? null} rating={t.field?.metrics.inp.rating ?? null} reason={t.field?.metrics.inp.reason_null ?? "Chưa có field theo template"} /></td>
                            <td className="px-3 py-2"><CwvChip kind="cls" value={t.field?.metrics.cls.p75 ?? null} rating={t.field?.metrics.cls.rating ?? null} reason={t.field?.metrics.cls.reason_null ?? "Chưa có field theo template"} /></td>
                            <td className="px-3 py-2 text-xs">{t.lab.length ? t.lab.map((l) => `${l.perf_score ?? "N/A"} điểm`).join(", ") : "Chưa chạy"}{t.lab_environments.length > 1 ? <span className="block text-warning">Khác môi trường</span> : null}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <EmptyState title="Chưa có dữ liệu theo template" />}
              </Card>
              <Card title="URL tiêu biểu (thực địa)" subtitle="N/A = không đủ mẫu, không phải 0 và không kết luận chậm">
                {d.field.urls.length ? (
                  <ul className="divide-y divide-border">
                    {d.field.urls.map((u) => (
                      <li key={u.id} className="py-2 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <UrlLink id={u.url_id ?? null} path={u.path} url={u.url} />
                          <span className="flex flex-wrap items-center gap-1">
                            <CwvChip kind="ms" value={u.metrics.lcp.p75} rating={u.metrics.lcp.rating} reason={u.metrics.lcp.reason_null} />
                            <CwvChip kind="ms" value={u.metrics.inp.p75} rating={u.metrics.inp.rating} reason={u.metrics.inp.reason_null} />
                            <CwvChip kind="cls" value={u.metrics.cls.p75} rating={u.metrics.cls.rating} reason={u.metrics.cls.reason_null} />
                          </span>
                        </div>
                        <p className="text-xs text-muted">{u.scope_label} · {u.template ? TEMPLATE_LABEL[u.template] ?? u.template : "không rõ template"} · {u.assessment === "pass" ? "đạt" : u.assessment === "fail" ? "chưa đạt" : u.assessment_note}</p>
                        {u.fallback ? <p className="text-xs text-muted">Tham khảo {u.fallback.label}: LCP {fmtMs(u.fallback.lcp.p75)}, INP {fmtMs(u.fallback.inp.p75)}, CLS {fmtCls(u.fallback.cls.p75)}</p> : null}
                      </li>
                    ))}
                  </ul>
                ) : <EmptyState title="Chưa có dữ liệu URL-level" />}
                <p className="mt-2 text-xs text-muted">Thứ tự cột: LCP, INP, CLS. Di chuột lên N/A để xem lý do.</p>
              </Card>
            </div>

            <Card title="Chẩn đoán và hành động" subtitle="Issue hiệu suất từ field data; lab dùng để chẩn đoán trên staging">
              {d.issues.length ? (
                <ul className="space-y-2">
                  {d.issues.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-border p-3 text-sm">
                      <span className="min-w-0"><span className="font-semibold text-navy">{i.title}</span><span className="block text-xs text-muted">{i.path ?? ""} · Sửa: {i.remediation}</span><span className="block text-xs text-muted">Kiểm chứng: {i.verify_method}</span></span>
                      <span className="flex items-center gap-1"><SevBadge severity={i.severity} /><IssueStatusBadge status={i.status} /></span>
                    </li>
                  ))}
                </ul>
              ) : <EmptyState title="Không có issue hiệu suất" />}
              <p className="mt-3 text-xs text-muted">Không suy điểm hiệu suất thành thứ hạng. Kết quả sau khi sửa cần chờ cửa sổ CrUX 28 ngày tiếp theo.</p>
            </Card>
            <LabDrawer open={labOpen} onClose={() => setLabOpen(false)} d={d} siteId={siteId} device={device} onDone={() => data.reload()} />
            <AssignDrawer open={assignOpen} onClose={() => setAssignOpen(false)} d={d} siteId={siteId} onDone={() => data.reload()} />
          </>
        )}
      </ApiState>
    </div>
  );
}

function FieldMetric({ label, m, kind, threshold }: { label: string; m: Metric; kind: "ms" | "cls"; threshold: string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-sm font-semibold text-navy">{label} <span className="text-xs font-normal text-muted">p75</span></p>
      <div className="mt-1"><CwvChip kind={kind} value={m.p75} rating={m.rating} reason={m.reason_null} /></div>
      <p className="mt-1 text-xs text-muted">{threshold}</p>
    </div>
  );
}

function LabDrawer({ open, onClose, d, siteId, device, onDone }: { open: boolean; onClose: () => void; d: Data; siteId: string; device: string; onDone: () => void }) {
  const toast = useToast();
  const [urlId, setUrlId] = React.useState("");
  const [dev, setDev] = React.useState(device);
  const [result, setResult] = React.useState<{ run_id: string; result: { perf_score: number; lcp_ms: number; cls: number; ttfb_ms: number; environment: string }; note: string } | null>(null);
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => { if (open) { setUrlId(d.urls[0]?.id ?? ""); setDev(device); setResult(null); setErr(null); } }, [open, d.urls, device]);
  const run = useAction(async (key: string) => {
    setErr(null);
    try {
      const r = await api.post<NonNullable<typeof result>>("/performance-runs", { site_id: siteId, url_id: urlId, device: dev }, key);
      setResult(r.data);
      toast.push({ tone: "success", title: `Lab: ${r.data.result.perf_score} điểm (chẩn đoán)` });
      onDone();
      return r;
    } catch (e) {
      setErr(e as ApiError);
      throw e;
    }
  }, { silent: true });
  return (
    <Drawer open={open} onClose={onClose} title="Chạy đo lab" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={run.pending} disabledReason={urlId ? null : "Chọn URL"} onClick={() => void run.run()}>Chạy lab</Button></>}>
      <div className="space-y-4 text-sm">
        <Field label="URL" htmlFor="lab-url" required><Select id="lab-url" value={urlId} onChange={(e) => setUrlId(e.target.value)}>{d.urls.map((u) => <option key={u.id} value={u.id}>{u.path}</option>)}</Select></Field>
        <SegmentedControl label="Thiết bị" value={dev} onChange={setDev} options={[{ key: "mobile", label: "Di động" }, { key: "desktop", label: "Máy tính" }]} />
        <Notice tone="info">Lab chạy trong môi trường giả lập cố định; chỉ so sánh với lần chạy cùng môi trường. Không thay dữ liệu thực địa, không phải thứ hạng.</Notice>
        {err ? <Notice tone="danger" title={err.message}>Mã {err.code}</Notice> : null}
        {result ? (
          <div className="rounded-md border border-border p-3">
            <p className="font-semibold text-navy">Kết quả {result.run_id}</p>
            <p>Điểm {result.result.perf_score}/100 · LCP {fmtMs(result.result.lcp_ms)} · CLS {fmtCls(result.result.cls)} · TTFB {fmtMs(result.result.ttfb_ms)}</p>
            <p className="text-xs text-muted">{result.result.environment}. {result.note}</p>
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}

function AssignDrawer({ open, onClose, d, siteId, onDone }: { open: boolean; onClose: () => void; d: Data; siteId: string; onDone: () => void }) {
  const toast = useToast();
  const issues = d.issues.filter((i) => i.status !== "resolved");
  const members = useApi<{ assignees: { id: string; name: string; roles: string[] }[] }>(open && siteId ? `/technical-issues?site_id=${encodeURIComponent(siteId)}&status=all&limit=1` : null);
  const [issueId, setIssueId] = React.useState("");
  const [userId, setUserId] = React.useState("");
  React.useEffect(() => { if (open) { setIssueId(issues[0]?.id ?? ""); setUserId(""); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const devs = (members.data?.assignees ?? []).filter((m) => m.roles.includes("developer") || m.roles.includes("technical_seo"));
  const save = useAction(async (key: string) => {
    const iss = issues.find((i) => i.id === issueId);
    if (!iss) return null;
    const r = await api.patch(`/technical-issues/${iss.id}`, { expected_version: iss.version, assignee_user_id: userId, ...(iss.status === "open" || iss.status === "reopened" ? { status: "in_progress" } : {}) }, key);
    toast.push({ tone: "success", title: "Đã giao developer", detail: "Issue chuyển sang Đang xử lý" });
    onDone();
    onClose();
    return r;
  });
  return (
    <Drawer open={open} onClose={onClose} title="Giao developer" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<Wrench className="h-4 w-4" />} loading={save.pending} disabledReason={!issueId ? "Chọn issue" : !userId ? "Chọn người xử lý" : null} onClick={() => void save.run()}>Giao việc</Button></>}>
      <div className="space-y-4 text-sm">
        <Field label="Issue hiệu suất" htmlFor="as-issue" required><Select id="as-issue" value={issueId} onChange={(e) => setIssueId(e.target.value)}>{issues.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}</Select></Field>
        <Field label="Người xử lý" htmlFor="as-user" required hint="Developer hoặc Technical SEO của dự án"><Select id="as-user" value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">Chọn</option>{devs.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <p className="text-xs text-muted">Sửa trên staging, đo lab cùng môi trường, rồi theo dõi CrUX 28 ngày. Xem backlog tại <Link className="text-primary hover:underline" href="/roadmap">Lộ trình</Link>.</p>
        {members.error ? <StatusBadge tone="danger">Không tải được danh sách thành viên ({members.error.code})</StatusBadge> : null}
      </div>
    </Drawer>
  );
}
