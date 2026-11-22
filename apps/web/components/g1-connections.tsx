"use client";
/**
 * S04 Kết nối và chất lượng dữ liệu (docs/spec/ui/SEO_04.jpg).
 * Không hiển thị token; secret_ref chỉ hiện với người quản trị kết nối. Capability unknown không bao giờ
 * hiển thị như supported. Token hết hạn: chặn ghi nhưng vẫn đọc snapshot cũ có nhãn stale.
 */
import * as React from "react";
import Link from "next/link";
import { KeyRound, Link2, RefreshCw, ShieldCheck, ShieldOff } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Drawer, EmptyState, KeyValue, MetricCard, Notice, PlatformIcon, Select, StateBadge, StatusBadge, Tabs, useToast, type Column } from "@taki/design-system";
import type { RatioResult } from "@taki/domain";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";
import { ConnBadge, DemoTag, FreshBadge, MiniBar } from "@/components/g1-common";

interface Cap { id: string; capability: string; status: string; write: boolean; documentation_ref: string | null; test_result: string | null; note: string | null; checked_at: string | null; api_version: string | null; account_scope: string | null }
interface Conn {
  id: string; provider: string; provider_name: string; label: string; mode: string; status: string; account_ref: string | null; scopes: string[]; api_version: string | null; site_id: string | null; site_domain: string | null;
  last_sync_at: string | null; hours_since_sync: number | null; data_through: string | null; expected_lag_days: number; freshness: string; completeness: string; limitations: string[]; last_error: string | null;
  has_secret: boolean; secret_ref?: string | null; revoked_at: string | null; revoked_reason: string | null; version: number; connect_method: string; capabilities: Cap[]; write_capabilities: number; write_ready: boolean; write_note: string;
  can: { sync: boolean; check: boolean; connect: boolean; revoke: boolean }; disabled_reason: { sync: string | null; connect: string | null; revoke: string | null };
}
interface SyncJob { id: string; connection_id: string; provider: string | null; source: string; partition_key: string; state: string; watermark: string | null; checkpoint: Record<string, unknown>; row_count: number | null; data_through: string | null; error: string | null; retry_after: string | null; started_at: string | null; finished_at: string | null; created_at: string }
interface Partition { id: string; connection_id: string; provider: string | null; partition_key: string; revision: number; row_count: number; checksum: string; schema_hash: string; state: string; data_through: string | null; note: string | null; ingested_at: string }
interface Dq { id: string; connection_id: string; provider: string | null; check_type: string; status: string; detail: string; observed_at: string }
interface Data {
  project: { id: string; name: string };
  connections: Conn[];
  not_configured: { provider: string; provider_name: string; status: string; connect_method: string }[];
  sync_jobs: SyncJob[]; partitions: Partition[]; quality_checks: Dq[];
  quality: { completeness: RatioResult; consistency: RatioResult; on_time: RatioResult; open_issues: number; checks: { pass: number; warn: number; fail: number }; definitions: Record<string, string> };
  issues: { kind: string; severity: string; title: string; connection_id: string | null; action: string }[];
  oauth: { providers: string[]; redirect_allowlist: string[] | null; mode: string };
  sites: { id: string; domain: string; verified: boolean; cms_type: string }[];
}

const SYNC_LABEL: Record<string, string> = { queued: "Trong hàng đợi", running: "Đang chạy", succeeded: "Thành công", failed: "Thất bại", needs_reauth: "Cần cấp quyền lại", rate_limited: "Bị giới hạn tần suất", quarantined: "Bị cách ly" };
const SYNC_STATE: Record<string, string> = { queued: "queued", running: "running", succeeded: "succeeded", failed: "failed", needs_reauth: "manual_review", rate_limited: "paused", quarantined: "invalidated" };
const METHOD_LABEL: Record<string, string> = { oauth: "OAuth", secret: "Secret/API key (vault)", import: "Nhập file" };
const DQ_TONE: Record<string, "success" | "warning" | "danger"> = { pass: "success", warn: "warning", fail: "danger" };
const DQ_LABEL: Record<string, string> = { pass: "Đạt", warn: "Cảnh báo", fail: "Không đạt" };
const OAUTH_ERR: Record<string, string> = { state_invalid: "State không hợp lệ hoặc không thuộc phiên của bạn: đã từ chối, không lưu token", state_used: "State đã dùng: đã từ chối", state_expired: "State hết hạn (10 phút): bắt đầu lại", session_required: "Cần đăng nhập trong cùng trình duyệt", denied: "Bạn đã từ chối cấp quyền", code_invalid: "Mã ủy quyền không hợp lệ", live_not_configured: "Chưa cấu hình trao đổi token live" };

function rateCard(r: RatioResult) {
  return r.value === null ? "N/A" : percent(r.value, 1);
}

export function ConnectionsScreen() {
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ site_id: "", tab: "capability", oauth: "", reason: "", connection_id: "" });
  const state = useApi<Data>(`/connections${qs({ site_id: f.site_id || null })}`);
  const [detailId, setDetailId] = React.useState<string | null>(null);
  const [revokeId, setRevokeId] = React.useState<string | null>(null);
  const conns = state.data?.connections ?? [];
  const detail = conns.find((c) => c.id === detailId) ?? null;
  const revoking = conns.find((c) => c.id === revokeId) ?? null;

  const check = useAction(async (key, id: string) => {
    const r = await api.post<{ checked: number; changes: unknown[]; invalidated: { changesets: number } }>(`/connections/${id}/check`, {}, key);
    toast.push({ tone: "success", title: `Đã kiểm tra ${r.data.checked} capability`, detail: `${r.data.changes.length} thay đổi. unknown giữ nguyên cho tới khi có contract test thật${r.data.invalidated.changesets ? `; vô hiệu ${r.data.invalidated.changesets} changeset` : ""}` });
    state.reload();
    return r;
  });
  const sync = useAction(async (key, id: string) => {
    const r = await api.post<{ sync_job_id: string; job_id: string }>("/sync-jobs", { connection_id: id }, key);
    toast.push({ tone: "info", title: "Đã tạo job đồng bộ", detail: `Job ${r.data.job_id}: kết quả cập nhật ở Lịch sử đồng bộ` });
    state.reload();
    return r;
  });
  const connect = useAction(async (key, arg: { connection_id?: string; provider?: string }) => {
    const r = await api.post<{ authorize_url: string; authorize_label: string }>("/connections/auth/start", { ...arg, ...(arg.provider && f.site_id ? { site_id: f.site_id } : {}) }, key);
    toast.push({ tone: "info", title: "Chuyển tới URL ủy quyền minh hoạ", detail: r.data.authorize_label });
    window.location.href = r.data.authorize_url;
    return r;
  });
  const revoke = useAction(async (key, reason: string) => {
    if (!revoking) return null;
    const r = await api.post<{ invalidated_changesets: number; cancelled_syncs: number; cancelled_commands: number }>(`/connections/${revoking.id}/revoke`, { expected_version: revoking.version, reason }, key);
    toast.push({ tone: "success", title: `Đã thu hồi ${revoking.label}`, detail: `Dừng ${r.data.cancelled_syncs} đồng bộ, vô hiệu ${r.data.invalidated_changesets} changeset và ${r.data.cancelled_commands} lệnh ghi. Dữ liệu lịch sử được giữ.` });
    setRevokeId(null);
    state.reload();
    return r;
  });

  const syncCols: Column<SyncJob>[] = [
    { key: "provider", header: "Nguồn", cell: (s) => <PlatformIcon provider={s.provider ?? s.source} withLabel /> },
    { key: "partition", header: "Partition", cell: (s) => <span className="font-mono text-xs">{s.partition_key}</span> },
    { key: "state", header: "Trạng thái", cell: (s) => <StateBadge state={SYNC_STATE[s.state] ?? s.state} label={SYNC_LABEL[s.state] ?? s.state} /> },
    { key: "through", header: "Dữ liệu tới", cell: (s) => s.data_through?.split("-").reverse().join("/") ?? "N/A" },
    { key: "rows", header: "Bản ghi", align: "right", cell: (s) => (s.row_count === null ? "N/A" : number(s.row_count)) },
    { key: "checkpoint", header: "Checkpoint", hideable: true, cell: (s) => <span className="font-mono text-xs">{Object.keys(s.checkpoint ?? {}).length ? JSON.stringify(s.checkpoint) : "N/A"}</span> },
    { key: "retry", header: "Thử lại sau", hideable: true, cell: (s) => (s.retry_after ? dateTime(s.retry_after) : "N/A") },
    { key: "error", header: "Lỗi", hideable: true, cell: (s) => <span className="text-xs text-danger">{s.error ?? ""}</span> },
    { key: "time", header: "Lần đồng bộ", cell: (s) => dateTime(s.finished_at ?? s.started_at ?? s.created_at) }
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Kết nối và chất lượng dữ liệu"
        subtitle="Quản lý kết nối GSC, GA4, CMS, CRM và nhà cung cấp nghiên cứu. Kiểm tra quyền, đồng bộ và theo dõi chất lượng dữ liệu."
        actions={state.data && state.data.sites.length > 1 ? (
          <Select aria-label="Website" value={f.site_id} onChange={(e) => setF({ site_id: e.target.value || null })} className="w-56">
            <option value="">Mọi website của dự án</option>
            {state.data.sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}
          </Select>
        ) : state.data?.sites[0] ? <span className="rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-navy">{state.data.sites[0].domain}</span> : null}
      />
      {f.oauth === "success" ? <Notice tone="success" title="Đã cấp quyền (minh hoạ)">Kết nối chuyển sang Đã kết nối ở chế độ demo, không có token thật. Capability giữ unknown tới khi có contract test.</Notice> : null}
      {f.oauth === "error" ? <Notice tone="danger" title="Callback OAuth bị từ chối">{OAUTH_ERR[f.reason] ?? f.reason}. Không có token nào được lưu.</Notice> : null}
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => (
          <>
            <Card title="Trung tâm kết nối" subtitle={`${d.connections.length} kết nối của ${d.project.name}${d.oauth.mode === "demo" ? " · chế độ minh hoạ, không gọi API thật" : ""}`}>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {d.connections.map((c) => (
                  <article key={c.id} className="rounded-lg border border-border p-4" aria-label={c.label}>
                    <div className="flex flex-wrap items-start gap-3">
                      <PlatformIcon provider={c.provider} size={40} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-bold text-navy">{c.provider_name}</h3><ConnBadge status={c.status} /><DemoTag show={c.mode === "demo"} /></div>
                        <p className="truncate text-[13px] text-muted" title={c.label}>{c.account_ref ?? c.label}</p>
                        <p className="mt-1 flex items-center gap-1.5 text-xs text-text">{c.write_ready ? <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden /> : <ShieldOff className="h-3.5 w-3.5 text-muted" aria-hidden />}{c.write_note}</p>
                        <p className="mt-1 text-xs text-muted">Quyền: {c.scopes.length ? c.scopes.join(", ") : "chưa có"} · Lần đồng bộ: {c.last_sync_at ? dateTime(c.last_sync_at) : "chưa đồng bộ"}</p>
                        <div className="mt-1.5 flex flex-wrap gap-1.5"><FreshBadge freshness={c.freshness} through={c.data_through} />{c.completeness !== "complete" && c.completeness !== "unknown" ? <StatusBadge tone="warning">Đầy đủ: {c.completeness === "partial" ? "một phần" : "thiếu"}</StatusBadge> : null}</div>
                        {c.last_error ? <p className="mt-1 text-xs text-danger">{c.last_error}</p> : null}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" loading={check.pending} disabledReason={c.can.check ? null : c.status === "revoked" ? "Kết nối đã thu hồi" : "Cần quyền đồng bộ hoặc quản trị kết nối"} onClick={() => void check.run(c.id)}>Kiểm tra quyền</Button>
                      <Button size="sm" variant="primary" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={sync.pending} disabledReason={c.disabled_reason.sync} onClick={() => void sync.run(c.id)}>Đồng bộ</Button>
                      {c.status !== "connected" ? <Button size="sm" icon={<Link2 className="h-3.5 w-3.5" />} loading={connect.pending} disabledReason={c.disabled_reason.connect} onClick={() => void connect.run({ connection_id: c.id })}>Kết nối</Button> : null}
                      <Button size="sm" variant="ghost" onClick={() => setDetailId(c.id)}>Chi tiết</Button>
                      <Button size="sm" variant="ghost" className="text-danger" disabledReason={c.disabled_reason.revoke} onClick={() => setRevokeId(c.id)}>Thu hồi</Button>
                    </div>
                  </article>
                ))}
                {d.not_configured.map((n) => (
                  <article key={n.provider} className="rounded-lg border border-dashed border-border-strong p-4" aria-label={n.provider_name}>
                    <div className="flex items-start gap-3">
                      <PlatformIcon provider={n.provider} size={40} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-bold text-navy">{n.provider_name}</h3><ConnBadge status="not_configured" /></div>
                        <p className="text-xs text-muted">Cách kết nối: {METHOD_LABEL[n.connect_method] ?? n.connect_method}. Không hiển thị như đã kết nối.</p>
                      </div>
                    </div>
                    <div className="mt-3">
                      <Button size="sm" variant="primary" icon={<Link2 className="h-3.5 w-3.5" />} loading={connect.pending} disabledReason={!can("connection.manage") ? "Cần quyền quản trị kết nối (Tenant Admin)" : n.connect_method !== "oauth" ? (n.connect_method === "import" ? "Nguồn nhập theo file: chưa có luồng nhập trên màn này" : "Cần vault production để nhận secret/API key; bản demo không nhận secret") : null} onClick={() => void connect.run({ provider: n.provider })}>Kết nối</Button>
                    </div>
                  </article>
                ))}
              </div>
            </Card>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
              <Card title="Lịch sử đồng bộ dữ liệu" className="min-w-0 xl:col-span-3">
                <DataTable columns={syncCols} rows={d.sync_jobs} rowKey={(s) => s.id} dense caption="Lịch sử đồng bộ" empty={<EmptyState title="Chưa có lần đồng bộ" description="Bấm Đồng bộ ở một kết nối đã nối để tạo job." />} footer={{ total: d.sync_jobs.length, source: "sync_jobs" }}
                  mobileCard={(s) => (<div className="space-y-1"><div className="flex items-center justify-between gap-2"><PlatformIcon provider={s.provider ?? s.source} withLabel /><StateBadge state={SYNC_STATE[s.state] ?? s.state} label={SYNC_LABEL[s.state] ?? s.state} /></div><p className="font-mono text-xs">{s.partition_key}</p><p className="text-xs text-muted">{dateTime(s.finished_at ?? s.created_at)}{s.error ? ` · ${s.error}` : ""}</p></div>)} />
              </Card>
              <Card title="Độ tươi dữ liệu theo nguồn" subtitle="Giờ từ lần đồng bộ gần nhất; ngày dữ liệu thật hiển thị riêng" className="min-w-0 xl:col-span-2">
                <ul className="space-y-3">
                  {d.connections.filter((c) => c.status === "connected" || c.status === "expired").map((c) => {
                    const h = c.hours_since_sync;
                    const tone = h === null ? "danger" : h <= 6 ? "success" : h <= 24 ? "warning" : "danger";
                    return (
                      <li key={c.id} className="grid grid-cols-[110px_1fr_auto] items-center gap-3 text-sm">
                        <span className="truncate font-semibold text-navy" title={c.label}>{c.provider_name}</span>
                        <MiniBar value={h === null ? 48 : Math.max(0, 48 - h)} max={48} tone={tone} label={`${c.provider_name}: ${h === null ? "chưa đồng bộ" : `${h} giờ trước`}`} />
                        <span className="whitespace-nowrap text-xs text-muted">{h === null ? "chưa đồng bộ" : `${number(h, 1)} giờ trước`} · tới {c.data_through?.split("-").reverse().join("/") ?? "N/A"}</span>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-3 text-xs text-muted">Chú giải: xanh ≤ 6 giờ, vàng 6 đến 24 giờ, đỏ &gt; 24 giờ. Đồng bộ thành công không có nghĩa dữ liệu hôm nay đã đầy đủ.</p>
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:col-span-3">
                <MetricCard label="Đầy đủ" value={rateCard(d.quality.completeness)} source={d.quality.completeness.value === null ? d.quality.completeness.reason_null ?? "" : `${d.quality.completeness.numerator}/${d.quality.completeness.denominator} nguồn`} definition={{ formula: d.quality.definitions.completeness, na: d.quality.completeness.reason_null ?? undefined }} />
                <MetricCard label="Nhất quán" value={rateCard(d.quality.consistency)} source={`${d.quality.checks.pass} đạt · ${d.quality.checks.warn} cảnh báo · ${d.quality.checks.fail} không đạt`} definition={{ formula: d.quality.definitions.consistency, na: d.quality.consistency.reason_null ?? undefined }} />
                <MetricCard label="Đúng hạn" value={rateCard(d.quality.on_time)} source={d.quality.on_time.value === null ? d.quality.on_time.reason_null ?? "" : `${d.quality.on_time.numerator}/${d.quality.on_time.denominator} nguồn trong độ trễ kỳ vọng`} definition={{ formula: d.quality.definitions.on_time, na: d.quality.on_time.reason_null ?? undefined }} />
                <MetricCard label="Cần xử lý" value={number(d.quality.open_issues)} source="Kiểm tra cảnh báo/không đạt + kết nối hết hạn/lỗi" />
              </div>
              <Card title="Vấn đề dữ liệu cần xử lý" subtitle="Tối đa 6 mục ưu tiên" className="min-w-0 xl:col-span-2">
                {d.issues.length ? (
                  <ul className="space-y-2">
                    {d.issues.slice(0, 6).map((i, idx) => {
                      const c = d.connections.find((x) => x.id === i.connection_id);
                      return (
                        <li key={`${i.kind}-${idx}`} className="flex flex-wrap items-center gap-2 text-sm">
                          <StatusBadge tone={i.severity === "high" ? "danger" : i.severity === "medium" ? "warning" : "neutral"}>{i.severity === "high" ? "Cao" : i.severity === "medium" ? "Trung bình" : "Thấp"}</StatusBadge>
                          <span className="min-w-0 flex-1">{i.title}</span>
                          {c && i.action === "check" ? <Button size="sm" disabledReason={c.can.check ? null : "Không có quyền"} onClick={() => void check.run(c.id)}>Kiểm tra quyền</Button> : null}
                          {c && i.action === "sync" ? <Button size="sm" disabledReason={c.disabled_reason.sync} onClick={() => void sync.run(c.id)}>Đồng bộ</Button> : null}
                          {c && i.action === "connect" ? <Button size="sm" disabledReason={c.disabled_reason.connect} onClick={() => void connect.run({ connection_id: c.id })}>Cấp quyền lại</Button> : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : <EmptyState title="Không có vấn đề dữ liệu" />}
              </Card>
            </div>

            <Card title="Capability, partition và kiểm tra chất lượng" className="min-w-0">
              <Tabs tabs={[{ key: "capability", label: "Ma trận capability" }, { key: "partitions", label: `Partition nguồn (${d.partitions.length})` }, { key: "quality", label: `Kiểm tra chất lượng (${d.quality_checks.length})` }]} value={(f.tab as "capability" | "partitions" | "quality") || "capability"} onChange={(v) => setF({ tab: v })} />
              <div className="mt-3">
                {f.tab === "partitions" ? (
                  <DataTable<Partition> columns={[
                    { key: "p", header: "Nguồn", cell: (x) => <PlatformIcon provider={x.provider ?? ""} withLabel /> },
                    { key: "k", header: "Partition", cell: (x) => <span className="font-mono text-xs">{x.partition_key}</span> },
                    { key: "r", header: "Revision", align: "right", cell: (x) => x.revision },
                    { key: "s", header: "Trạng thái", cell: (x) => <StateBadge state={x.state === "active" ? "active" : x.state === "superseded" ? "superseded" : "invalidated"} label={x.state === "active" ? "Đang dùng" : x.state === "superseded" ? "Bị thay thế" : "Cách ly"} /> },
                    { key: "n", header: "Bản ghi", align: "right", cell: (x) => number(x.row_count) },
                    { key: "t", header: "Dữ liệu tới", cell: (x) => x.data_through?.split("-").reverse().join("/") ?? "N/A" },
                    { key: "c", header: "Checksum", hideable: true, cell: (x) => <span className="font-mono text-[11px]">{x.checksum.slice(0, 22)}…</span> },
                    { key: "note", header: "Ghi chú", cell: (x) => <span className="text-xs">{x.note ?? ""}</span> }
                  ]} rows={d.partitions} rowKey={(x) => x.id} dense caption="Partition nguồn" empty={<EmptyState title="Chưa có partition" />} />
                ) : f.tab === "quality" ? (
                  <DataTable<Dq> columns={[
                    { key: "p", header: "Nguồn", cell: (x) => <PlatformIcon provider={x.provider ?? ""} withLabel /> },
                    { key: "t", header: "Kiểm tra", cell: (x) => <span className="font-mono text-xs">{x.check_type}</span> },
                    { key: "s", header: "Kết quả", cell: (x) => <StatusBadge tone={DQ_TONE[x.status]}>{DQ_LABEL[x.status] ?? x.status}</StatusBadge> },
                    { key: "d", header: "Chi tiết", cell: (x) => x.detail },
                    { key: "o", header: "Lúc", cell: (x) => dateTime(x.observed_at) }
                  ]} rows={d.quality_checks} rowKey={(x) => x.id} dense caption="Kiểm tra chất lượng dữ liệu" empty={<EmptyState title="Chưa có kiểm tra chất lượng" />} />
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Ma trận capability theo kết nối</caption>
                      <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2.5">Kết nối</th><th className="px-3 py-2.5">Capability</th><th className="px-3 py-2.5">Ghi</th><th className="px-3 py-2.5">Trạng thái</th><th className="px-3 py-2.5">Tài liệu</th><th className="px-3 py-2.5">Kiểm tra lúc</th><th className="px-3 py-2.5">Kết quả kiểm tra</th></tr></thead>
                      <tbody>
                        {d.connections.flatMap((c) => c.capabilities.map((k) => (
                          <tr key={k.id} className="border-t border-border">
                            <td className="px-3 py-2"><PlatformIcon provider={c.provider} withLabel /></td>
                            <td className="px-3 py-2 font-mono text-xs">{k.capability}</td>
                            <td className="px-3 py-2">{k.write ? "Ghi" : "Đọc"}</td>
                            <td className="px-3 py-2"><StateBadge state={k.status} label={k.status === "unknown" ? "Chưa xác minh" : undefined} /></td>
                            <td className="px-3 py-2 text-xs">{k.documentation_ref ?? "N/A"}</td>
                            <td className="px-3 py-2 text-xs">{k.checked_at ? dateTime(k.checked_at) : "Chưa kiểm tra"}</td>
                            <td className="px-3 py-2 text-xs">{k.test_result ?? ""}{k.note ? ` · ${k.note}` : ""}</td>
                          </tr>
                        )))}
                      </tbody>
                    </table>
                    {!d.connections.some((c) => c.capabilities.length) ? <div className="p-4"><EmptyState title="Chưa có capability" description="Bấm Kiểm tra quyền để tạo ma trận capability (mặc định unknown)." /></div> : null}
                  </div>
                )}
              </div>
              <p className="mt-3 text-xs text-muted">unknown hiển thị là "Chưa xác minh" và không bao giờ được coi là hỗ trợ. Khả năng ghi phải được xác minh riêng bằng contract test.</p>
            </Card>
          </>
        )}
      </ApiState>

      <Drawer open={Boolean(detail)} onClose={() => setDetailId(null)} title={detail ? `${detail.provider_name}: chi tiết` : ""} width={560}>
        {detail ? (
          <div className="space-y-4">
            <KeyValue items={[
              { label: "Trạng thái", value: <ConnBadge status={detail.status} /> },
              { label: "Chế độ", value: detail.mode === "demo" ? "Minh hoạ (demo)" : "Live" },
              { label: "Tài khoản / property", value: detail.account_ref ?? "N/A" },
              { label: "Website", value: detail.site_domain ?? "Cấp dự án" },
              { label: "Quyền (scope)", value: detail.scopes.join(", ") || "chưa có" },
              { label: "API version", value: detail.api_version ?? "N/A" },
              { label: "Credential", value: detail.has_secret ? (detail.secret_ref !== undefined ? <span className="inline-flex items-center gap-1 font-mono text-xs"><KeyRound className="h-3.5 w-3.5" aria-hidden />{detail.secret_ref}</span> : "Có (ẩn với vai trò của bạn)") : "Không có" },
              { label: "Dữ liệu tới", value: <FreshBadge freshness={detail.freshness} through={detail.data_through} /> },
              { label: "Độ trễ kỳ vọng", value: `${detail.expected_lag_days} ngày` },
              { label: "Lần đồng bộ", value: detail.last_sync_at ? dateTime(detail.last_sync_at) : "chưa đồng bộ" },
              ...(detail.revoked_at ? [{ label: "Thu hồi", value: `${dateTime(detail.revoked_at)}: ${detail.revoked_reason ?? ""}` }] : [])
            ]} />
            {detail.limitations.length ? <Notice tone="info" title="Giới hạn nguồn"><ul className="list-disc pl-5">{detail.limitations.map((l) => <li key={l}>{l}</li>)}</ul></Notice> : null}
            <div>
              <p className="mb-2 text-sm font-semibold text-navy">Capability ({detail.capabilities.length})</p>
              <ul className="space-y-1.5">
                {detail.capabilities.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm">
                    <span className="font-mono text-xs">{k.capability}{k.write ? " (ghi)" : ""}</span>
                    <StateBadge state={k.status} label={k.status === "unknown" ? "Chưa xác minh" : undefined} />
                  </li>
                ))}
              </ul>
            </div>
            <Link href="/policies" className="text-sm font-semibold text-primary">Chính sách tự động hoá</Link>
          </div>
        ) : null}
      </Drawer>

      <ConfirmDialog
        open={Boolean(revoking)}
        onClose={() => setRevokeId(null)}
        onConfirm={(reason) => void revoke.run(reason)}
        title={`Thu hồi ${revoking?.label ?? ""}`}
        tone="danger"
        confirmLabel="Thu hồi kết nối"
        requireReason
        loading={revoke.pending}
        description={
          <ul className="list-disc space-y-1 pl-5">
            <li>Xoá tham chiếu credential, capability chuyển sang suy giảm.</li>
            <li>Dừng đồng bộ đang chờ; {revoking && ["wordpress", "shopify", "webflow"].includes(revoking.provider) ? "vô hiệu mọi changeset và lệnh ghi chưa thực thi của website" : "không ảnh hưởng thao tác ghi CMS"}.</li>
            <li>Không xoá dữ liệu lịch sử; snapshot cũ gắn nhãn stale.</li>
          </ul>
        }
      />
    </div>
  );
}
