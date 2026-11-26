"use client";
/**
 * S39 Cảnh báo và vận hành hệ thống (/operations, docs/spec/ui/SEO_39.jpg). Cảnh báo (lọc, xác nhận/xử lý/tạm hoãn có lý
 * do), sự cố (severity, owner, timeline, phạm vi), hàng đợi job (lỗi đã che), dead letter phát lại có chạy thử, kill switch
 * (không gỡ bài đã đăng, lệnh unknown vẫn đối soát), audit log có xuất CSV, sức khoẻ nguồn dữ liệu.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Download, Layers, OctagonX, RefreshCw, RotateCcw, UserCheck } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, Notice, Select, StateBadge, StatusBadge, Tabs, Textarea, useToast, type Tone } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ActionError, Chip, JobBadge, MiniTable, SEVERITY, Stat } from "@/components/g6-ui";
import { api, useAction, useApi, useUrlState, qs } from "@/lib/api";
import { PROVIDER_LABEL, dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

interface Summary {
  alerts_open: Record<string, number>; alerts_open_total: number; jobs_24h: Record<string, number>;
  backlog: { jobs: Record<string, number>; commands_waiting: number };
  reconcile: { id: string; changeset_id: string; title: string; operation: string; state: string; attempts: number; last_error: string | null; updated_at: string; retry_blocked_reason: string | null }[];
  freezes: { id: string; scope_type: string; scope_id: string; reason: string; frozen_by_name: string; frozen_at: string }[];
  automation: { frozen: boolean; agents_active: number; agents_total: number };
  sources: { id: string; provider: string; label: string; status: string; data_through: string | null; freshness: string; last_sync_at: string | null; completeness: string | null; last_error: string | null }[];
  sites: { id: string; domain: string }[];
  can: { operate: boolean; freeze: boolean; unfreeze: boolean; freeze_tenant: boolean; reconcile: boolean; audit: boolean };
  notes: string[];
}
interface Alert { id: string; site_id: string | null; kind: string; severity: string; title: string; detail: string | null; source: string; status: string; link: string | null; first_seen: string; last_seen: string; resolved_at: string | null; acknowledged_by_name: string | null; acknowledged_at: string | null; snoozed_until: string | null; status_reason: string | null; owner_name: string | null; version: number }
interface Incident { id: string; severity: string; title: string; status: string; owner_user_id: string | null; owner_name: string | null; affected_scope: Record<string, unknown>; timeline: { at: string; note: string; actor?: string }[]; opened_at: string; resolved_at: string | null; version: number }
interface Job { id: string; queue: string; kind: string; state: string; attempts: number; max_attempts: number; run_after: string; lease_owner: string | null; lease_until: string | null; lease_expired: boolean | null; fence_token: number; retry_class: string | null; last_error: string | null; payload: Record<string, unknown> | null; updated_at: string }
interface DeadLetter { id: string; source: string; error_class: string; redacted_payload: Record<string, unknown>; created_at: string; replayed_at: string | null; replayed_by_name: string | null; replay_job_id: string | null; replay_reason: string | null }
interface Audit { id: string; actor_name: string | null; actor_id: string; actor_type: string; action: string; object_type: string; object_id: string; summary: string; before_redacted: unknown; after_redacted: unknown; trace_id: string; occurred_at: string }
interface DryRun { allowed: boolean; blockers: string[]; warnings: string[]; would_create: { queue: string; kind: string; payload: unknown } | null; source: string; error_class: string; note: string }

const ALERT_STATUS: Record<string, { label: string; tone: Tone }> = { open: { label: "Đang mở", tone: "danger" }, acknowledged: { label: "Đã xác nhận", tone: "warning" }, snoozed: { label: "Tạm hoãn", tone: "neutral" }, resolved: { label: "Đã xử lý", tone: "success" } };
const INC_STATUS: Record<string, { label: string; tone: Tone }> = { open: { label: "Đang mở", tone: "danger" }, mitigated: { label: "Đã giảm thiểu", tone: "warning" }, resolved: { label: "Đã đóng", tone: "success" } };
const QUEUES = ["sync", "crawl", "publish", "agent", "report", "evaluator", "outbox"];
const JOB_STATES = ["queued", "running", "done", "failed", "dead", "cancelled", "blocked", "invalid_scope"];

export default function OperationsPage() {
  const { session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ tab: "alerts", sev: "", ast: "", kind: "", queue: "", jstate: "", actor: "", action: "", object_type: "" });
  const summary = useApi<Summary>("/operations/summary");
  const alerts = useApi<{ items: Alert[]; kinds: { kind: string; n: number }[]; can: { operate: boolean } }>(url.tab === "alerts" ? `/alerts${qs({ severity: url.sev || null, status: url.ast || null, kind: url.kind || null })}` : null);
  const incidents = useApi<{ items: Incident[]; assignees: { id: string; name: string; roles: string[] }[]; can: { operate: boolean } }>(url.tab === "alerts" ? "/incidents" : null);
  const [jc, setJc] = React.useState<string[]>([]);
  React.useEffect(() => setJc([]), [url.queue, url.jstate]);
  const jobs = useApi<{ items: Job[]; counts: { queue: string; state: string; n: number }[] }>(url.tab === "jobs" ? `/jobs${qs({ queue: url.queue || null, state: url.jstate || null, cursor: jc[jc.length - 1] ?? null, limit: 20 })}` : null);
  const dls = useApi<{ items: DeadLetter[]; can: { replay: boolean } }>(url.tab === "dead" ? "/dead-letters" : null);
  const [ac, setAc] = React.useState<string[]>([]);
  React.useEffect(() => setAc([]), [url.actor, url.action, url.object_type]);
  const auditFilters = { actor: url.actor || null, action: url.action || null, object_type: url.object_type || null };
  const audit = useApi<{ items: Audit[]; action_groups: string[] }>(url.tab === "audit" && session?.current?.permissions.includes("audit.read") ? `/audit-events${qs({ ...auditFilters, cursor: ac[ac.length - 1] ?? null, limit: 20 })}` : null);

  const [alertAct, setAlertAct] = React.useState<{ a: Alert; action: "ack" | "resolve" | "snooze" } | null>(null);
  const [incEdit, setIncEdit] = React.useState<Incident | null>(null);
  const [freezeOpen, setFreezeOpen] = React.useState(false);
  const [unfreeze, setUnfreeze] = React.useState<Summary["freezes"][number] | null>(null);
  const [dry, setDry] = React.useState<{ dl: DeadLetter; res: DryRun } | null>(null);
  const [scope, setScope] = React.useState("project");

  const reconcileAct = useAction(async (key: string, id: string) => api.post<{ job_id: string }>(`/commands/${id}/reconcile`, {}, key));
  const freezeAct = useAction(async (key: string, reason: string) => api.post("/automation/freeze", { scope_type: scope.startsWith("site:") ? "site" : scope, ...(scope.startsWith("site:") ? { scope_id: scope.slice(5) } : {}), reason }, key));
  const unfreezeAct = useAction(async (key: string, id: string, reason: string) => api.post("/automation/unfreeze", { freeze_id: id, reason }, key));
  const dryAct = useAction(async (_k: string, id: string) => api.post<DryRun>(`/dead-letters/${id}/replay`, { dry_run: true }));
  const replayAct = useAction(async (key: string, id: string, reason: string) => api.post<{ job_id: string; warnings: string[] }>(`/dead-letters/${id}/replay`, { dry_run: false, reason }, key));
  const reloadAll = () => { summary.reload(); alerts.reload(); incidents.reload(); jobs.reload(); dls.reload(); audit.reload(); };
  const isOwner = session?.current?.roles.includes("owner");

  return (
    <div className="space-y-5">
      <PageHeader title="Cảnh báo và vận hành hệ thống" subtitle="Giám sát lỗi, đồng bộ, xuất bản, audit và xử lý khẩn cấp cho các agent SEO." actions={<Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} onClick={reloadAll}>Làm mới</Button>} />
      <MetaBar meta={summary.meta} onRefresh={summary.reload} label="Cập nhật" />
      <ApiState state={summary} skeletonRows={3}>
        {(s) => (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <Stat label="Cảnh báo đang mở" value={s.alerts_open_total} sub={Object.entries(s.alerts_open).map(([k, v]) => `${v} ${SEVERITY[k]?.label.toLowerCase() ?? k}`).join(", ") || "Không có"} icon={<AlertTriangle className="h-5 w-5" />} tone="danger" />
              <Stat label="Job hoàn tất 24 giờ" value={number(s.jobs_24h.done ?? 0)} sub={`${s.jobs_24h.failed ?? 0} lỗi · ${s.jobs_24h.dead ?? 0} hết lượt thử`} icon={<CheckCircle2 className="h-5 w-5" />} tone="success" />
              <Stat label="Lệnh chưa rõ / đang đối soát" value={s.reconcile.filter((c) => ["unknown", "reconciling", "partial", "manual_review"].includes(c.state)).length} sub="Không retry trước khi đối soát" icon={<RotateCcw className="h-5 w-5" />} tone="warning" />
              <Stat label="Tự động hoá" value={`${s.automation.agents_active}/${s.automation.agents_total}`} sub={s.automation.frozen ? "Đang dừng (kill switch bật)" : "Agent hoạt động"} icon={<Layers className="h-5 w-5" />} tone={s.automation.frozen ? "danger" : undefined} />
            </div>

            <Tabs value={url.tab as "alerts"} onChange={(v) => setUrl({ tab: v === "alerts" ? null : v })} tabs={[{ key: "alerts", label: "Cảnh báo và sự cố" }, { key: "jobs", label: "Hàng đợi job" }, { key: "dead", label: "Dead letter" }, { key: "audit", label: "Nhật ký audit" }]} />

            {url.tab === "alerts" ? (
              <>
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                  <Card title="Dòng thời gian cảnh báo" className="xl:col-span-2" actions={
                    <div className="flex flex-wrap gap-2">
                      <label htmlFor="f-sev" className="sr-only">Mức độ</label>
                      <Select id="f-sev" className="h-9 w-36" value={url.sev} onChange={(e) => setUrl({ sev: e.target.value || null })}><option value="">Mọi mức độ</option>{Object.entries(SEVERITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select>
                      <label htmlFor="f-ast" className="sr-only">Trạng thái</label>
                      <Select id="f-ast" className="h-9 w-36" value={url.ast} onChange={(e) => setUrl({ ast: e.target.value || null })}><option value="">Mọi trạng thái</option>{Object.entries(ALERT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select>
                      <label htmlFor="f-kind" className="sr-only">Loại</label>
                      <Select id="f-kind" className="h-9 w-44" value={url.kind} onChange={(e) => setUrl({ kind: e.target.value || null })}><option value="">Mọi loại</option>{alerts.data?.kinds.map((k) => <option key={k.kind} value={k.kind}>{k.kind} ({k.n})</option>)}</Select>
                    </div>
                  }>
                    <ApiState state={alerts}>
                      {(al) => al.items.length ? (
                        <ul className="space-y-2">
                          {al.items.map((a) => {
                            const why = al.can.operate ? null : "Cần quyền vận hành (Owner, SEO Lead, Technical SEO)";
                            return (
                              <li key={a.id} className="rounded-lg border border-border px-3 py-2.5">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <p className="flex flex-wrap items-center gap-1.5"><StatusBadge tone={SEVERITY[a.severity]?.tone ?? "neutral"}>{SEVERITY[a.severity]?.label ?? a.severity}</StatusBadge><span className="font-semibold text-navy">{a.title}</span><StatusBadge tone={ALERT_STATUS[a.status]?.tone ?? "neutral"} icon={false}>{ALERT_STATUS[a.status]?.label ?? a.status}</StatusBadge></p>
                                    <p className="mt-0.5 text-xs text-muted">{a.detail} · {a.source} · lần cuối {dateTime(a.last_seen)}</p>
                                    {a.status_reason ? <p className="text-xs text-muted">Ghi chú: {a.status_reason}{a.acknowledged_by_name ? ` (${a.acknowledged_by_name})` : ""}{a.snoozed_until ? ` · hoãn tới ${dateTime(a.snoozed_until)}` : ""}</p> : null}
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {a.link ? <Link href={a.link} className="inline-flex h-8 items-center rounded-md px-2 text-[13px] font-semibold text-primary hover:underline">Mở bằng chứng</Link> : null}
                                    <Button size="sm" disabledReason={why ?? (["open", "snoozed"].includes(a.status) ? null : "Chỉ xác nhận cảnh báo đang mở hoặc đang hoãn")} onClick={() => setAlertAct({ a, action: "ack" })}>Xác nhận</Button>
                                    <Button size="sm" disabledReason={why ?? (["open", "acknowledged"].includes(a.status) ? null : "Chỉ hoãn cảnh báo đang mở hoặc đã xác nhận")} onClick={() => setAlertAct({ a, action: "snooze" })}>Tạm hoãn</Button>
                                    <Button size="sm" variant="secondary" disabledReason={why ?? (a.status === "resolved" ? "Đã xử lý" : null)} onClick={() => setAlertAct({ a, action: "resolve" })}>Đã xử lý</Button>
                                  </div>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      ) : <EmptyState title="Không có cảnh báo trong phạm vi lọc" />}
                    </ApiState>
                  </Card>
                  <div className="space-y-5">
                    <Card title="Xử lý khẩn cấp" className="border-danger/30">
                      <Button variant="danger" className="w-full" icon={<OctagonX className="h-4 w-4" />} disabledReason={s.can.freeze ? null : "Cần quyền dừng tự động hoá"} onClick={() => setFreezeOpen(true)}>Dừng tự động hoá</Button>
                      <ul className="mt-3 space-y-1 text-xs text-text">{s.notes.map((n) => <li key={n}>• {n}</li>)}</ul>
                      {s.freezes.length ? (
                        <ul className="mt-3 space-y-2">
                          {s.freezes.map((f) => (
                            <li key={f.id} className="rounded-md border border-danger/30 bg-danger-soft/60 px-3 py-2 text-xs">
                              <p className="font-semibold text-danger">Đang dừng · {f.scope_type === "tenant" ? "toàn doanh nghiệp" : f.scope_type === "project" ? "dự án" : s.sites.find((x) => x.id === f.scope_id)?.domain ?? f.scope_id}</p>
                              <p className="text-text">{f.reason}</p>
                              <p className="text-muted">{f.frozen_by_name} · {dateTime(f.frozen_at)}</p>
                              <Button size="sm" className="mt-1" disabledReason={s.can.unfreeze ? null : "Chỉ Owner mở lại tự động hoá"} onClick={() => setUnfreeze(f)}>Mở lại</Button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </Card>
                    <Card title="Tình trạng nguồn dữ liệu">
                      <ul className="divide-y divide-border text-sm">
                        {s.sources.map((c) => (
                          <li key={c.id} className="flex items-start justify-between gap-2 py-2">
                            <span className="min-w-0"><span className="block font-medium text-navy">{PROVIDER_LABEL[c.provider] ?? c.provider}</span><span className="block truncate text-xs text-muted" title={c.label}>{c.label}{c.data_through ? ` · tới ${c.data_through.split("-").reverse().join("/")}` : ""}</span>{c.last_error ? <span className="block text-xs text-danger">{c.last_error}</span> : null}</span>
                            <StatusBadge tone={c.status !== "connected" ? (c.status === "not_connected" ? "neutral" : "danger") : c.freshness === "fresh" || c.freshness === "not_applicable" ? "success" : c.freshness === "delayed" ? "warning" : c.freshness === "stale" ? "danger" : "neutral"} title={c.freshness === "not_applicable" ? "Nguồn không có ngày dữ liệu (CMS, provider theo yêu cầu)" : undefined}>{c.status !== "connected" ? (c.status === "not_connected" ? "Chưa kết nối" : c.status === "expired" ? "Hết hạn" : c.status) : c.freshness === "fresh" ? "Bình thường" : c.freshness === "not_applicable" ? "Hoạt động" : c.freshness === "delayed" ? "Trễ" : c.freshness === "stale" ? "Cũ" : "Chưa rõ"}</StatusBadge>
                          </li>
                        ))}
                      </ul>
                    </Card>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                  <Card title="Lệnh ghi chưa rõ kết quả" subtitle="Unknown không có retry trực tiếp; mở bằng chứng đối soát">
                    <MiniTable caption="Lệnh cần đối soát" rowKey={(c) => c.id} rows={s.reconcile} empty="Không có lệnh chờ đối soát" columns={[
                      { key: "t", header: "Lệnh", cell: (c) => <span><Link href={`/publishing/${c.changeset_id}`} className="font-semibold text-primary hover:underline">{c.title}</Link><span className="block text-xs text-muted">{c.operation} · lần thử {c.attempts} · {dateTime(c.updated_at)}</span></span> },
                      { key: "s", header: "Trạng thái", cell: (c) => <StateBadge state={c.state} /> },
                      { key: "a", header: "Thao tác", cell: (c) => (
                        <span className="flex flex-wrap gap-1.5">
                          <Button size="sm" variant="ghost" disabledReason={c.retry_blocked_reason ?? "Retry chỉ thực hiện từ màn changeset sau khi có kết quả"}>Retry</Button>
                          <Button size="sm" loading={reconcileAct.pending} disabledReason={!s.can.reconcile ? "Cần quyền thực thi xuất bản" : c.state === "unknown" || c.state === "reconciling" ? null : "Chỉ đối soát lệnh chưa rõ kết quả"} onClick={async () => { const r = await reconcileAct.run(c.id); if (r) { toast.push({ tone: "success", title: "Đã xếp job đối soát", detail: `Job ${r.data.job_id}: tìm marker trên CMS trước khi quyết định` }); summary.reload(); } }}>Đối soát</Button>
                        </span>
                      ) }
                    ]} />
                  </Card>
                  <Card title="Sự cố" subtitle="Xác nhận không giải quyết lỗi gốc">
                    <ApiState state={incidents}>
                      {(inc) => inc.items.length ? (
                        <ul className="space-y-3">
                          {inc.items.map((i) => (
                            <li key={i.id} className="rounded-lg border border-border p-3">
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <p className="flex flex-wrap items-center gap-1.5"><Chip tone={i.severity === "sev1" || i.severity === "sev2" ? "danger" : "warning"}>{i.severity.toUpperCase()}</Chip><span className="font-semibold text-navy">{i.title}</span><StatusBadge tone={INC_STATUS[i.status]?.tone ?? "neutral"}>{INC_STATUS[i.status]?.label ?? i.status}</StatusBadge></p>
                                <Button size="sm" icon={<UserCheck className="h-4 w-4" />} disabledReason={!inc.can.operate ? "Cần quyền vận hành" : i.status === "resolved" ? "Sự cố đã đóng" : null} onClick={() => setIncEdit(i)}>Giao xử lý</Button>
                              </div>
                              <p className="mt-1 text-xs text-muted">Người xử lý: {i.owner_name ?? "chưa giao"} · mở {dateTime(i.opened_at)} · phạm vi: {Object.entries(i.affected_scope).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join(", ") : String(v)}`).join("; ")}</p>
                              <div className="mt-2"><AuditTimeline items={[...i.timeline].reverse().slice(0, 4).map((t) => ({ at: dateTime(t.at), title: t.note, actor: t.actor }))} /></div>
                            </li>
                          ))}
                        </ul>
                      ) : <EmptyState title="Không có sự cố" />}
                    </ApiState>
                  </Card>
                </div>
              </>
            ) : null}

            {url.tab === "jobs" ? (
              <Card title="Hàng đợi job" subtitle="Chỉ job của dự án đang chọn; lỗi đã che secret" actions={
                <div className="flex flex-wrap gap-2">
                  <label htmlFor="j-q" className="sr-only">Hàng đợi</label>
                  <Select id="j-q" className="h-9 w-36" value={url.queue} onChange={(e) => setUrl({ queue: e.target.value || null })}><option value="">Mọi hàng đợi</option>{QUEUES.map((q) => <option key={q} value={q}>{q}</option>)}</Select>
                  <label htmlFor="j-s" className="sr-only">Trạng thái</label>
                  <Select id="j-s" className="h-9 w-36" value={url.jstate} onChange={(e) => setUrl({ jstate: e.target.value || null })}><option value="">Mọi trạng thái</option>{JOB_STATES.map((q) => <option key={q} value={q}>{q}</option>)}</Select>
                </div>
              }>
                <ApiState state={jobs}>
                  {(j) => (
                    <>
                      <p className="mb-2 flex flex-wrap gap-1.5 text-xs">{[...new Set(j.counts.map((c) => c.state))].map((st) => <Chip key={st}>{st}: {j.counts.filter((c) => c.state === st).reduce((a, c) => a + c.n, 0)}</Chip>)}</p>
                      <MiniTable caption="Job" rowKey={(x) => x.id} rows={j.items} dense columns={[
                        { key: "k", header: "Job", cell: (x) => <span><span className="font-mono text-xs text-navy">{x.id}</span><span className="block text-xs text-muted">{x.queue} · {x.kind}</span></span> },
                        { key: "s", header: "Trạng thái", cell: (x) => <JobBadge state={x.state} /> },
                        { key: "a", header: "Lần thử", align: "right", cell: (x) => `${x.attempts}/${x.max_attempts}` },
                        { key: "l", header: "Lease", cell: (x) => (x.lease_owner ? <span className="text-xs">{x.lease_owner} · tới {dateTime(x.lease_until)}{x.lease_expired ? <Chip tone="warning">hết hạn</Chip> : null} · fence {x.fence_token}</span> : <span className="text-xs text-muted">Không giữ</span>) },
                        { key: "e", header: "Lỗi (đã che)", cell: (x) => <span className="text-xs text-danger">{x.last_error ?? ""}</span> },
                        { key: "u", header: "Cập nhật", cell: (x) => dateTime(x.updated_at) }
                      ]} footer={
                        <span className="flex flex-wrap items-center gap-2">{jobs.page?.total ?? 0} job
                          <Button size="sm" variant="ghost" disabledReason={jc.length ? null : "Đang ở trang đầu"} onClick={() => setJc((c) => c.slice(0, -1))}>Trước</Button>
                          <Button size="sm" variant="ghost" disabledReason={jobs.page?.next_cursor ? null : "Đã hết dữ liệu"} onClick={() => jobs.page?.next_cursor && setJc((c) => [...c, jobs.page!.next_cursor!])}>Sau</Button>
                        </span>
                      } />
                    </>
                  )}
                </ApiState>
              </Card>
            ) : null}

            {url.tab === "dead" ? (
              <Card title="Dead letter" subtitle="Phát lại luôn chạy thử trước; lệnh chưa rõ kết quả phải đối soát trước">
                <ApiState state={dls}>
                  {(dl) => (
                    <MiniTable caption="Dead letter" rowKey={(x) => x.id} rows={dl.items} empty="Không có dead letter" columns={[
                      { key: "s", header: "Nguồn", cell: (x) => <span><span className="font-medium text-navy">{x.source}</span><span className="block text-xs text-muted">{x.id} · {dateTime(x.created_at)}</span></span> },
                      { key: "e", header: "Loại lỗi", cell: (x) => <Chip tone="danger">{x.error_class}</Chip> },
                      { key: "p", header: "Payload (đã che)", cell: (x) => <code className="block max-w-[280px] truncate text-[11px] text-muted" title={JSON.stringify(x.redacted_payload)}>{JSON.stringify(x.redacted_payload)}</code> },
                      { key: "r", header: "Phát lại", cell: (x) => (x.replayed_at ? <span className="text-xs">Đã phát lại · {x.replayed_by_name} · job {x.replay_job_id}</span> : <Button size="sm" loading={dryAct.pending} disabledReason={dl.can.replay ? null : "Cần quyền vận hành"} onClick={async () => { const r = await dryAct.run(x.id); if (r) setDry({ dl: x, res: r.data }); }}>Chạy thử phát lại</Button>) }
                    ]} />
                  )}
                </ApiState>
              </Card>
            ) : null}

            {url.tab === "audit" ? (
              <Card title="Nhật ký audit" subtitle="Trước/sau đã che dữ liệu nhạy cảm; bất biến" actions={
                s.can.audit ? <a href={`/api/v1/audit-events/export.csv${qs(auditFilters)}`} className="inline-flex h-9 items-center gap-2 rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-navy hover:bg-subtle"><Download className="h-4 w-4" aria-hidden />Xuất CSV</a> : <Button size="sm" disabledReason="Cần quyền xem audit (audit.read)">Xuất CSV</Button>
              }>
                {!s.can.audit ? <Notice tone="info" title="Không có quyền xem audit">Liên hệ Owner hoặc quản trị doanh nghiệp.</Notice> : (
                  <>
                    <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <Field label="Người thực hiện" htmlFor="a-actor"><Input id="a-actor" value={url.actor} onChange={(e) => setUrl({ actor: e.target.value || null })} placeholder="Tên hoặc mã" /></Field>
                      <Field label="Nhóm hành động" htmlFor="a-act"><Select id="a-act" value={url.action} onChange={(e) => setUrl({ action: e.target.value || null })}><option value="">Tất cả</option>{audit.data?.action_groups.map((g) => <option key={g} value={g}>{g}</option>)}</Select></Field>
                      <Field label="Loại đối tượng" htmlFor="a-obj"><Input id="a-obj" value={url.object_type} onChange={(e) => setUrl({ object_type: e.target.value || null })} placeholder="automation_policy, alert, ..." /></Field>
                    </div>
                    <ApiState state={audit}>
                      {(au) => (
                        <MiniTable caption="Nhật ký audit" rowKey={(x) => x.id} rows={au.items} dense columns={[
                          { key: "t", header: "Thời gian", cell: (x) => <span className="whitespace-nowrap text-xs">{dateTime(x.occurred_at)}</span> },
                          { key: "a", header: "Sự kiện", cell: (x) => <span className="font-mono text-xs">{x.action}</span> },
                          { key: "o", header: "Đối tượng", cell: (x) => <span className="text-xs">{x.object_type} · {x.object_id}</span> },
                          { key: "s", header: "Chi tiết", cell: (x) => <span className="text-xs">{x.summary}{x.after_redacted ? <code className="mt-0.5 block max-w-[320px] truncate text-[11px] text-muted" title={JSON.stringify(x.after_redacted)}>{JSON.stringify(x.after_redacted)}</code> : null}</span> },
                          { key: "u", header: "Người thực hiện", cell: (x) => <span className="text-xs">{x.actor_name ?? x.actor_id}{x.actor_type !== "user" ? ` (${x.actor_type})` : ""}</span> }
                        ]} footer={
                          <span className="flex flex-wrap items-center gap-2">{audit.page?.total ?? 0} sự kiện
                            <Button size="sm" variant="ghost" disabledReason={ac.length ? null : "Đang ở trang đầu"} onClick={() => setAc((c) => c.slice(0, -1))}>Trước</Button>
                            <Button size="sm" variant="ghost" disabledReason={audit.page?.next_cursor ? null : "Đã hết dữ liệu"} onClick={() => audit.page?.next_cursor && setAc((c) => [...c, audit.page!.next_cursor!])}>Sau</Button>
                          </span>
                        } />
                      )}
                    </ApiState>
                  </>
                )}
              </Card>
            ) : null}

            <ConfirmDialog
              open={freezeOpen}
              onClose={() => setFreezeOpen(false)}
              title="Dừng tự động hoá"
              tone="danger"
              requireReason
              loading={freezeAct.pending}
              confirmLabel="Dừng tự động hoá"
              description={<div className="space-y-2"><p>Chặn job mới và điểm ghi tiếp theo trong phạm vi chọn. <strong>Bài đã đăng không bị gỡ.</strong> Lệnh chưa rõ kết quả vẫn được đối soát.</p><p className="text-muted">Đang chờ: {Object.entries(s.backlog.jobs).map(([k, v]) => `${v} job ${k}`).join(", ") || "không có job"}; {s.backlog.commands_waiting} lệnh ghi trong hàng đợi.</p></div>}
              onConfirm={async (reason) => { const r = await freezeAct.run(reason); if (r) { toast.push({ tone: "warning", title: "Đã dừng tự động hoá", detail: "Bài đã đăng không bị gỡ" }); setFreezeOpen(false); summary.reload(); } }}
            >
              <Field label="Phạm vi" htmlFor="fz-scope" className="mt-3"><Select id="fz-scope" value={scope} onChange={(e) => setScope(e.target.value)}><option value="project">Toàn dự án {session?.current?.project?.name}</option>{s.sites.map((x) => <option key={x.id} value={`site:${x.id}`}>Website {x.domain}</option>)}<option value="tenant" disabled={!isOwner}>Toàn doanh nghiệp{isOwner ? "" : " (chỉ Owner)"}</option></Select></Field>
              <ActionError error={freezeAct.error} />
            </ConfirmDialog>
            <ConfirmDialog
              open={Boolean(unfreeze)}
              onClose={() => setUnfreeze(null)}
              title="Mở lại tự động hoá"
              tone="warning"
              requireReason
              loading={unfreezeAct.pending}
              confirmLabel="Mở lại"
              description={<div className="space-y-1"><p>Kiểm tra backlog trước khi mở: {Object.entries(s.backlog.jobs).map(([k, v]) => `${v} job ${k}`).join(", ") || "không có job chờ"}; {s.backlog.commands_waiting} lệnh ghi chờ; {s.reconcile.filter((c) => c.state === "unknown").length} lệnh chưa rõ kết quả.</p><p className="text-muted">Job trong hàng đợi sẽ chạy tiếp sau khi mở lại.</p></div>}
              onConfirm={async (reason) => { if (!unfreeze) return; const r = await unfreezeAct.run(unfreeze.id, reason); if (r) { toast.push({ tone: "success", title: "Đã mở lại tự động hoá" }); setUnfreeze(null); summary.reload(); } }}
            />
          </>
        )}
      </ApiState>

      {alertAct ? <AlertActionModal a={alertAct.a} action={alertAct.action} onClose={() => setAlertAct(null)} onDone={() => { setAlertAct(null); alerts.reload(); summary.reload(); }} /> : null}
      {incEdit && incidents.data ? <IncidentModal inc={incEdit} assignees={incidents.data.assignees} onClose={() => setIncEdit(null)} onDone={() => { setIncEdit(null); incidents.reload(); }} /> : null}
      {dry ? (
        <Modal open onClose={() => setDry(null)} title={`Chạy thử phát lại ${dry.dl.id}`} footer={<><Button onClick={() => setDry(null)}>Đóng</Button><ReplayButton dl={dry.dl} res={dry.res} run={replayAct.run} pending={replayAct.pending} onDone={() => { setDry(null); dls.reload(); jobs.reload(); }} /></>}>
          <div className="space-y-3 text-sm">
            <p className="text-muted">{dry.res.note}</p>
            {dry.res.allowed ? <Notice tone="success" title="Có thể phát lại">Sẽ tạo job {dry.res.would_create?.queue} · {dry.res.would_create?.kind}.</Notice> : <Notice tone="danger" title="Không thể phát lại"><ul>{dry.res.blockers.map((b) => <li key={b}>• {b}</li>)}</ul></Notice>}
            {dry.res.warnings.length ? <Notice tone="warning"><ul>{dry.res.warnings.map((w) => <li key={w}>• {w}</li>)}</ul></Notice> : null}
            {dry.res.would_create ? <code className="block break-all rounded bg-subtle p-2 text-[11px]">{JSON.stringify(dry.res.would_create.payload)}</code> : null}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function ReplayButton({ dl, res, run, pending, onDone }: { dl: DeadLetter; res: DryRun; run: (id: string, reason: string) => Promise<{ data: { job_id: string } } | null>; pending: boolean; onDone: () => void }) {
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button variant="primary" disabledReason={res.allowed ? null : "Chạy thử báo không thể phát lại"} onClick={() => setOpen(true)}>Phát lại</Button>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} title="Phát lại dead letter" tone="warning" requireReason loading={pending} confirmLabel="Phát lại" description={`${dl.source}: tạo job mới, ghi audit. Đồng bộ idempotent theo checksum.`} onConfirm={async (reason: string) => { const r = await run(dl.id, reason); if (r) { toast.push({ tone: "success", title: "Đã xếp job phát lại", detail: `Job ${r.data.job_id}` }); setOpen(false); onDone(); } }} />
    </>
  );
}

function AlertActionModal({ a, action, onClose, onDone }: { a: Alert; action: "ack" | "resolve" | "snooze"; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = React.useState("");
  const [until, setUntil] = React.useState("");
  const act = useAction(async (key: string) => api.post(`/alerts/${a.id}/${action}`, { expected_version: a.version, reason: reason.trim(), ...(action === "snooze" && until ? { until: new Date(until).toISOString() } : {}) }, key), { silent: true });
  const label = action === "ack" ? "Xác nhận cảnh báo" : action === "resolve" ? "Đánh dấu đã xử lý" : "Tạm hoãn cảnh báo";
  return (
    <Modal open onClose={onClose} title={label} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : action === "snooze" && !until ? "Chọn thời điểm hết hoãn" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: label }); onDone(); } }}>{label}</Button></>}>
      <div className="space-y-3 text-sm">
        <p><strong>{a.title}</strong></p>
        {action === "ack" ? <Notice tone="info">Xác nhận chỉ ghi nhận đã biết; không giải quyết lỗi gốc.</Notice> : null}
        <Field label="Lý do" required htmlFor="al-r"><Textarea id="al-r" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {action === "snooze" ? <Field label="Hoãn tới (tối đa 7 ngày)" required htmlFor="al-u"><Input id="al-u" type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} /></Field> : null}
        <ActionError error={act.error} />
      </div>
    </Modal>
  );
}

function IncidentModal({ inc, assignees, onClose, onDone }: { inc: Incident; assignees: { id: string; name: string; roles: string[] }[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [owner, setOwner] = React.useState(inc.owner_user_id ?? "");
  const [status, setStatus] = React.useState(inc.status);
  const [note, setNote] = React.useState("");
  const act = useAction(async (key: string) => api.post(`/incidents/${inc.id}/update`, { expected_version: inc.version, note: note.trim(), ...(owner && owner !== inc.owner_user_id ? { owner_user_id: owner } : {}), ...(status !== inc.status ? { status } : {}) }, key), { silent: true });
  return (
    <Modal open onClose={onClose} title={`Giao xử lý: ${inc.title}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={note.trim().length < 5 ? "Ghi chú ít nhất 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã cập nhật sự cố" }); onDone(); } }}>Lưu</Button></>}>
      <div className="space-y-3">
        <Field label="Người xử lý" htmlFor="in-o"><Select id="in-o" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Chưa giao</option>{assignees.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.roles.join(", ")})</option>)}</Select></Field>
        <Field label="Trạng thái" htmlFor="in-s"><Select id="in-s" value={status} onChange={(e) => setStatus(e.target.value)}>{Object.entries(INC_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select></Field>
        <Field label="Ghi chú vào timeline" required htmlFor="in-n"><Textarea id="in-n" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <ActionError error={act.error} />
      </div>
    </Modal>
  );
}
