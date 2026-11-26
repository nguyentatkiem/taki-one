"use client";
/**
 * S06 Tài khoản quảng cáo (UI_06). Bảng 9 tài khoản Meta, TikTok, Google; trạng thái kết nối; quyền đọc/ghi;
 * mức tự động; lần đồng bộ; capability snapshot mở trong Drawer. Bộ lọc lưu trên URL.
 * Tài khoản chỉ đọc không có nút ghi hoạt động; server vẫn chặn khi gọi API trực tiếp.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Eye, Layers, PanelRight, PencilLine, PenOff, Plus, RefreshCw, Search, Settings2, ShieldCheck, Unlink, Users, XCircle } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, DataTable, Drawer, ErrorState, Input, KeyValue, LoadingBlock, MetricCard, Notice, PlatformIcon, Select, StatusBadge, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CapabilityList, Donut, RatioRow, connectionTone, failToast, type AccountDetail, type AccountItem, type AccountsData } from "@/components/groupB";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, percent, relative } from "@/lib/format";
import { useSession } from "@/lib/session";

const PLATFORM_COLOR: Record<string, string> = { meta: "var(--color-meta)", tiktok: "var(--color-tiktok)", google: "var(--color-google)" };

function SyncCell({ a, nowIso }: { a: AccountItem; nowIso: string }) {
  if (a.sync_status === "failed")
    return (
      <span className="flex items-start gap-1.5 text-xs">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden />
        <span>
          <b className="text-danger">Cần đồng bộ</b>
          <br />
          <span className="text-muted">Lần cuối {a.last_sync_at ? dateTime(a.last_sync_at) : "chưa có"}</span>
        </span>
      </span>
    );
  return (
    <span className="flex items-start gap-1.5 text-xs">
      {a.sync_status === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />}
      <span>
        <b className={a.sync_status === "ok" ? "text-navy" : "text-warning"}>{a.sync_status === "ok" ? "Đã đồng bộ" : a.sync_status === "never" ? "Chưa đồng bộ" : "Dữ liệu cũ"}</b>
        <br />
        <span className="text-muted">{a.last_sync_at ? relative(a.last_sync_at, nowIso) : "Chưa có lần nào"}</span>
      </span>
    </span>
  );
}

export default function AdAccountsPage() {
  const router = useRouter();
  const toast = useToast();
  const { can, session } = useSession();
  const [f, setF] = useUrlState({ provider: "", status: "", access: "", autonomy: "", q: "", sort: "", account: "" });
  const [search, setSearch] = React.useState(f.q);
  React.useEffect(() => {
    const h = setTimeout(() => {
      if (search !== f.q) setF({ q: search });
    }, 300);
    return () => clearTimeout(h);
  }, [search, f.q, setF]);
  const state = useApi<AccountsData>(`/ad-accounts${qs({ provider: f.provider, status: f.status, access: f.access, autonomy: f.autonomy, q: f.q, sort: f.sort })}`);
  const detail = useApi<AccountDetail>(f.account ? `/ad-accounts/${f.account}` : null);
  const [revokeFor, setRevokeFor] = React.useState<AccountItem | null>(null);
  const [disconnectFor, setDisconnectFor] = React.useState<AccountItem | null>(null);
  const nowIso = session?.now ?? new Date().toISOString();

  const reloadAll = () => {
    state.reload();
    if (f.account) detail.reload();
  };

  const probe = useAction(async (key: string, a: AccountItem) => (await api.post<{ snapshot: { supported: number; total: number; unknown: number; requires_access: number } }>(`/ad-accounts/${a.id}/probe`, {}, key).catch(failToast(toast, `Không kiểm tra được quyền ${a.name}`))).data);
  const revoke = useAction(async (key: string, a: AccountItem, reason: string) => (await api.post<{ cancelled_operations: unknown[] }>(`/ad-accounts/${a.id}/revoke-write`, { reason, version: a.version }, key).catch(failToast(toast, "Không thu hồi được quyền ghi"))).data);
  const disconnect = useAction(async (key: string, connectionId: string, reason: string, version?: number) => (await api.post<{ accounts: unknown[]; cancelled_operations: unknown[] }>(`/connections/${connectionId}/disconnect`, { reason, version }, key).catch(failToast(toast, "Không ngắt được kết nối"))).data);

  const runProbe = async (a: AccountItem) => {
    const r = await probe.run(a);
    if (r) {
      toast.push({ tone: "success", title: `Đã kiểm tra quyền ${a.name}`, detail: `${r.snapshot.supported}/${r.snapshot.total} khả năng hỗ trợ, ${r.snapshot.unknown} chưa rõ, ${r.snapshot.requires_access} cần cấp quyền. Khả năng chưa rõ không được dùng cho thao tác.` });
      reloadAll();
    }
  };

  const cols: Column<AccountItem>[] = [
    {
      key: "name",
      header: "Tài khoản quảng cáo",
      sortable: true,
      sticky: true,
      cell: (a) => (
        <div className="min-w-[200px]">
          <p className="font-semibold text-navy">{a.name}</p>
          <p className="text-xs text-muted">ID: {a.external_id}</p>
        </div>
      )
    },
    { key: "provider_rank", header: "Nền tảng", sortable: true, cell: (a) => <PlatformIcon provider={a.provider} withLabel /> },
    { key: "connection_state", header: "Trạng thái", sortable: true, cell: (a) => <StatusBadge tone={connectionTone(a.connection_state)}>{a.connection_state_label}</StatusBadge> },
    {
      key: "access",
      header: "Quyền",
      cell: (a) =>
        a.write_enabled ? (
          <StatusBadge tone="info" icon={<PencilLine className="h-3.5 w-3.5" aria-hidden />}>Đọc & ghi</StatusBadge>
        ) : (
          <StatusBadge tone="neutral" icon={<Eye className="h-3.5 w-3.5" aria-hidden />}>Chỉ đọc</StatusBadge>
        )
    },
    {
      key: "autonomy",
      header: "Mức tự động",
      sortable: true,
      cell: (a) => (
        <span className="text-sm">
          <b className="text-navy">{a.autonomy_label}</b>
          {a.autonomy_effective !== a.autonomy ? <span className="block text-[11px] text-muted">Hiệu lực: Quan sát (không có quyền ghi)</span> : null}
        </span>
      )
    },
    { key: "last_sync_at", header: "Đồng bộ", sortable: true, cell: (a) => <SyncCell a={a} nowIso={nowIso} /> },
    {
      key: "capability",
      header: "Capability",
      hideable: true,
      cell: (a) =>
        a.capability.expired ? (
          <StatusBadge tone="warning" title="Snapshot hết hạn: mọi khả năng coi là chưa rõ cho tới khi kiểm tra lại">Snapshot hết hạn</StatusBadge>
        ) : (
          <span className="text-xs">
            <b className="text-success">{a.capability.supported}/{a.capability.total}</b> hỗ trợ
            {a.capability.unknown ? <span className="text-muted"> · {a.capability.unknown} chưa rõ</span> : null}
            {a.capability.requires_access ? <span className="text-warning"> · {a.capability.requires_access} cần quyền</span> : null}
          </span>
        )
    },
    {
      key: "admin",
      header: "Thông tin quản trị",
      hideable: true,
      cell: (a) => (
        <span className="text-xs">
          <span className="flex items-center gap-1 text-navy"><Users className="h-3.5 w-3.5 text-muted" aria-hidden />{a.connected_by?.email ?? "Chưa rõ"}</span>
          <span className="text-muted">{a.brand_name ?? a.brand_id} · {a.connection_label}</span>
        </span>
      )
    },
    {
      key: "actions",
      header: "Thao tác",
      cell: (a) => (
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" aria-label={`Kiểm tra quyền ${a.name}`} title="Kiểm tra quyền" icon={<ShieldCheck className="h-4 w-4" />} loading={probe.pending} disabledReason={a.can_probe_reason} onClick={() => runProbe(a)} />
          <Button size="sm" variant="ghost" aria-label={`Mở chi tiết ${a.name}`} title="Mở chi tiết" icon={<PanelRight className="h-4 w-4" />} onClick={() => setF({ account: a.id })} />
          <Button size="sm" variant="ghost" aria-label={`Thu hồi quyền ghi ${a.name}`} title="Thu hồi quyền ghi" icon={<PenOff className="h-4 w-4" />} disabledReason={a.can_revoke_write_reason} onClick={() => setRevokeFor(a)} />
          <Button size="sm" variant="ghost" className="text-danger" aria-label={`Ngắt kết nối ${a.connection_label}`} title="Ngắt kết nối" icon={<Unlink className="h-4 w-4" />} disabledReason={a.can_disconnect_reason} onClick={() => setDisconnectFor(a)} />
        </div>
      )
    }
  ];

  const connectReason = can("account.connect") ? null : "Bạn không có quyền kết nối tài khoản";
  const roleLabel = session?.current?.role_labels.join(", ");

  return (
    <>
      <PageHeader
        title="Tài khoản quảng cáo"
        subtitle="Quản lý, kết nối và phân quyền tài khoản Meta, TikTok, Google."
        actions={
          <>
            {roleLabel ? (
              <span className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm text-muted">
                <Users className="h-4 w-4" aria-hidden /> Quyền: <b className="text-navy">{roleLabel}</b>
              </span>
            ) : null}
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={connectReason} onClick={() => router.push("/connections/new")}>
              Kết nối tài khoản
            </Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <div className="mt-3">
        <ApiState state={state}>
          {(d) => {
            const s = d.summary;
            return (
              <div className="space-y-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <MetricCard
                    label="Tổng tài khoản"
                    value={s.total}
                    icon={<Layers className="h-6 w-6" />}
                    definition={{ formula: "Số tài khoản quảng cáo trong phạm vi của bạn (không lọc)", source: "Kết nối Meta, TikTok, Google", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    footnote={
                      <p className="mt-1 flex flex-wrap items-center gap-3 text-sm">
                        {(["meta", "tiktok", "google"] as const).map((p) => (
                          <span key={p} className="inline-flex items-center gap-1 font-semibold text-navy"><PlatformIcon provider={p} size={16} /> {s.by_provider[p] ?? 0}</span>
                        ))}
                      </p>
                    }
                  />
                  <MetricCard label="Hoạt động tốt" value={s.healthy} icon={<CheckCircle2 className="h-6 w-6" />} footnote={<p className="mt-1 text-[13px] font-semibold text-success">{percent(s.healthy_ratio)} tổng số</p>} />
                  <MetricCard label="Hết hạn / cần xử lý" value={s.needs_attention} icon={<AlertTriangle className="h-6 w-6" />} footnote={<p className="mt-1 text-[13px] font-semibold text-danger">{percent(s.needs_attention_ratio)} tổng số</p>} />
                  <MetricCard label="Chỉ có quyền đọc" value={s.read_only} icon={<Eye className="h-6 w-6" />} footnote={<p className="mt-1 text-[13px] text-muted">{percent(s.read_only_ratio)} · không có thao tác ghi</p>} />
                </div>

                <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                  <Card title="Phân bổ theo nền tảng">
                    <div className="flex flex-wrap items-center gap-5">
                      <Donut centerValue={s.total} centerLabel="tài khoản" parts={(["meta", "tiktok", "google"] as const).map((p) => ({ key: p, label: p, value: s.by_provider[p] ?? 0, color: PLATFORM_COLOR[p] }))} />
                      <ul className="min-w-[150px] flex-1 space-y-2 text-sm">
                        {(["meta", "tiktok", "google"] as const).map((p) => (
                          <li key={p} className="flex items-center justify-between gap-3">
                            <PlatformIcon provider={p} withLabel size={18} />
                            <span className="font-semibold text-navy tabular-nums">{s.by_provider[p] ?? 0} <span className="font-normal text-muted">({percent(s.total ? (s.by_provider[p] ?? 0) / s.total : null)})</span></span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </Card>
                  <Card title="Tình trạng kết nối">
                    <RatioRow icon={<CheckCircle2 className="h-4 w-4 text-success" aria-hidden />} label="Hoạt động tốt" value={s.healthy} ratio={s.healthy_ratio} tone="info" />
                    <RatioRow icon={<XCircle className="h-4 w-4 text-danger" aria-hidden />} label="Hết hạn / lỗi" value={(s.by_state.expired ?? 0) + (s.by_state.error ?? 0)} ratio={s.total ? ((s.by_state.expired ?? 0) + (s.by_state.error ?? 0)) / s.total : null} tone="danger" />
                    <RatioRow icon={<Eye className="h-4 w-4 text-primary" aria-hidden />} label="Chỉ đọc" value={s.by_state.read_only ?? 0} ratio={s.total ? (s.by_state.read_only ?? 0) / s.total : null} tone="info" />
                    {s.by_state.revoked ? <RatioRow icon={<Unlink className="h-4 w-4 text-muted" aria-hidden />} label="Đã thu hồi" value={s.by_state.revoked} ratio={s.total ? s.by_state.revoked / s.total : null} tone="neutral" /> : null}
                  </Card>
                  <Card title="Quyền và mức tự động">
                    <RatioRow icon={<PencilLine className="h-4 w-4 text-muted" aria-hidden />} label="Có quyền ghi" value={s.write_enabled} ratio={s.write_enabled_ratio} />
                    <RatioRow icon={<Eye className="h-4 w-4 text-muted" aria-hidden />} label="Chỉ đọc" value={s.read_only_total} ratio={s.total ? s.read_only_total / s.total : null} />
                    <p className="mt-3 flex items-center gap-2 text-sm text-text">
                      <Settings2 className="h-4 w-4 text-muted" aria-hidden />
                      Tự động trong hạn mức: <b className="text-navy">{s.bounded_effective} tài khoản</b>
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      Quan sát {s.by_autonomy.observation ?? 0} · Đề xuất {s.by_autonomy.recommend ?? 0} · Trong hạn mức {s.by_autonomy.bounded ?? 0} · Danh mục {s.by_autonomy.portfolio ?? 0}
                    </p>
                  </Card>
                </div>

                <Card bodyClassName="p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <div>
                      <label htmlFor="flt-provider" className="mb-1 block text-xs font-semibold text-muted">Nền tảng</label>
                      <Select id="flt-provider" value={f.provider} onChange={(e) => setF({ provider: e.target.value })}>
                        <option value="">Tất cả nền tảng</option>
                        <option value="meta">Meta</option>
                        <option value="tiktok">TikTok</option>
                        <option value="google">Google</option>
                      </Select>
                    </div>
                    <div>
                      <label htmlFor="flt-status" className="mb-1 block text-xs font-semibold text-muted">Trạng thái</label>
                      <Select id="flt-status" value={f.status} onChange={(e) => setF({ status: e.target.value })}>
                        <option value="">Tất cả trạng thái</option>
                        <option value="healthy">Hoạt động</option>
                        <option value="expired">Token hết hạn</option>
                        <option value="read_only">Chỉ đọc</option>
                        <option value="revoked">Đã thu hồi</option>
                        <option value="error">Lỗi kết nối</option>
                      </Select>
                    </div>
                    <div>
                      <label htmlFor="flt-access" className="mb-1 block text-xs font-semibold text-muted">Quyền</label>
                      <Select id="flt-access" value={f.access} onChange={(e) => setF({ access: e.target.value })}>
                        <option value="">Tất cả quyền</option>
                        <option value="read_write">Đọc & ghi</option>
                        <option value="read">Chỉ đọc</option>
                      </Select>
                    </div>
                    <div>
                      <label htmlFor="flt-autonomy" className="mb-1 block text-xs font-semibold text-muted">Mức tự động</label>
                      <Select id="flt-autonomy" value={f.autonomy} onChange={(e) => setF({ autonomy: e.target.value })}>
                        <option value="">Tất cả mức</option>
                        <option value="observation">Quan sát</option>
                        <option value="recommend">Đề xuất</option>
                        <option value="bounded">Tự động trong hạn mức</option>
                        <option value="portfolio">Điều phối danh mục</option>
                      </Select>
                    </div>
                    <div>
                      <label htmlFor="flt-q" className="mb-1 block text-xs font-semibold text-muted">Tìm kiếm</label>
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                        <Input id="flt-q" className="pl-9" placeholder="Tên tài khoản, ID..." value={search} onChange={(e) => setSearch(e.target.value)} />
                      </div>
                    </div>
                  </div>
                </Card>

                <DataTable
                  columns={cols}
                  rows={d.items}
                  rowKey={(a) => a.id}
                  sort={f.sort}
                  onSortChange={(v) => setF({ sort: v })}
                  onRowClick={(a) => setF({ account: a.id })}
                  caption="Danh sách tài khoản quảng cáo"
                  footer={{ total: d.items.length, source: "Kết nối nền tảng (adapter demo)", asOf: s.last_sync_at ? dateTime(s.last_sync_at) : null }}
                  empty={
                    <div className="py-6 text-center text-sm text-muted">
                      Không có tài khoản khớp bộ lọc.{" "}
                      {f.provider || f.status || f.access || f.autonomy || f.q ? (
                        <button type="button" className="font-semibold text-primary hover:underline" onClick={() => { setSearch(""); setF({ provider: null, status: null, access: null, autonomy: null, q: null }); }}>
                          Xoá bộ lọc
                        </button>
                      ) : connectReason ? null : (
                        <button type="button" className="font-semibold text-primary hover:underline" onClick={() => router.push("/connections/new")}>Kết nối tài khoản đầu tiên</button>
                      )}
                    </div>
                  }
                  mobileCard={(a) => (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <PlatformIcon provider={a.provider} withLabel />
                        <StatusBadge tone={connectionTone(a.connection_state)}>{a.connection_state_label}</StatusBadge>
                      </div>
                      <p className="font-semibold text-navy">{a.name}</p>
                      <p className="text-xs text-muted">ID: {a.external_id} · {a.access_label} · {a.autonomy_label}</p>
                    </div>
                  )}
                />

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-xs text-muted">
                  <span className="flex items-center gap-1.5">
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                    Dữ liệu tài khoản đồng bộ theo lịch nguồn. Lần cuối: {s.last_sync_at ? dateTime(s.last_sync_at) : "chưa có"}
                  </span>
                  <span className="flex flex-wrap items-center gap-4">
                    <span className="inline-flex items-center gap-1"><ShieldCheck className="h-3.5 w-3.5" aria-hidden /> Kiểm tra quyền</span>
                    <span className="inline-flex items-center gap-1"><PanelRight className="h-3.5 w-3.5" aria-hidden /> Mở chi tiết</span>
                    <span className="inline-flex items-center gap-1"><PenOff className="h-3.5 w-3.5" aria-hidden /> Thu hồi quyền ghi</span>
                    <span className="inline-flex items-center gap-1 text-danger"><Unlink className="h-3.5 w-3.5" aria-hidden /> Ngắt kết nối</span>
                  </span>
                </div>
              </div>
            );
          }}
        </ApiState>
      </div>

      <Drawer
        open={Boolean(f.account)}
        onClose={() => setF({ account: null })}
        width={600}
        title={detail.data ? <span className="flex items-center gap-2"><PlatformIcon provider={detail.data.provider} />{detail.data.name}</span> : "Chi tiết tài khoản"}
        footer={
          detail.data ? (
            <>
              <Button icon={<ShieldCheck className="h-4 w-4" />} loading={probe.pending} disabledReason={detail.data.can_probe_reason} onClick={() => runProbe(detail.data!)}>Kiểm tra quyền</Button>
              <Button icon={<PenOff className="h-4 w-4" />} disabledReason={detail.data.can_revoke_write_reason} onClick={() => setRevokeFor(detail.data)}>Thu hồi quyền ghi</Button>
              <Button variant="danger" icon={<Unlink className="h-4 w-4" />} disabledReason={detail.data.can_disconnect_reason} onClick={() => setDisconnectFor(detail.data)}>Ngắt kết nối</Button>
            </>
          ) : null
        }
      >
        {detail.error ? (
          <ErrorState message={detail.error.status === 404 ? "Không tìm thấy tài khoản trong phạm vi của bạn" : detail.error.message} code={detail.error.code} requestId={detail.error.requestId} onRetry={detail.reload} />
        ) : !detail.data ? (
          <LoadingBlock rows={8} />
        ) : (
          <AccountDetailBody d={detail.data} />
        )}
      </Drawer>

      <ConfirmDialog
        open={Boolean(revokeFor)}
        onClose={() => setRevokeFor(null)}
        title="Thu hồi quyền ghi"
        tone="danger"
        confirmLabel="Thu hồi quyền ghi"
        requireReason
        loading={revoke.pending}
        description={
          revokeFor ? (
            <div className="space-y-2">
              <p>Tài khoản <b>{revokeFor.name}</b> chuyển sang chỉ đọc ngay. Hệ thống sẽ không gửi thêm thay đổi ngân sách, tạm dừng hay tạo chiến dịch lên nền tảng.</p>
              <p>{revokeFor.queued_operations ? <b className="text-danger">{revokeFor.queued_operations} thao tác chưa gửi sẽ bị huỷ.</b> : "Hiện không có thao tác chưa gửi."} Thao tác đã gửi vẫn được đối soát đến khi có kết quả.</p>
              <p className="text-muted">Dữ liệu báo cáo vẫn đọc bình thường. Muốn ghi lại cần kết nối và uỷ quyền lại.</p>
            </div>
          ) : null
        }
        onConfirm={async (reason) => {
          if (!revokeFor) return;
          const r = await revoke.run(revokeFor, reason);
          if (r) {
            toast.push({ tone: "success", title: `Đã thu hồi quyền ghi ${revokeFor.name}`, detail: `Huỷ ${r.cancelled_operations.length} thao tác chưa gửi. Tài khoản vẫn xem được dữ liệu.` });
            setRevokeFor(null);
            reloadAll();
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(disconnectFor)}
        onClose={() => setDisconnectFor(null)}
        title="Ngắt kết nối"
        tone="danger"
        confirmLabel="Ngắt kết nối"
        requireReason
        loading={disconnect.pending}
        description={
          disconnectFor ? (
            <DisconnectSummary a={disconnectFor} data={state.data} />
          ) : null
        }
        onConfirm={async (reason) => {
          if (!disconnectFor) return;
          const conn = state.data?.connections.find((c) => c.id === disconnectFor.connection_id);
          const r = await disconnect.run(disconnectFor.connection_id, reason, conn?.version);
          if (r) {
            toast.push({ tone: "success", title: `Đã ngắt ${disconnectFor.connection_label}`, detail: `${r.accounts.length} tài khoản chuyển sang đã thu hồi, huỷ ${r.cancelled_operations.length} thao tác chưa gửi.` });
            setDisconnectFor(null);
            reloadAll();
          }
        }}
      />
    </>
  );
}

function DisconnectSummary({ a, data }: { a: AccountItem; data: AccountsData | null }) {
  const conn = data?.connections.find((c) => c.id === a.connection_id);
  const names = data?.items.filter((x) => x.connection_id === a.connection_id).map((x) => x.name) ?? [a.name];
  return (
    <div className="space-y-2">
      <p>
        Ngắt kết nối <b>{a.connection_label}</b> ảnh hưởng {conn?.account_count ?? names.length} tài khoản{names.length ? `: ${names.join(", ")}` : ""}.
      </p>
      <p>Quyền ghi nội bộ bị vô hiệu ngay, tham chiếu token bị xoá, các thao tác chưa gửi bị huỷ và nguồn dữ liệu của kết nối dừng đồng bộ.</p>
      <p className="text-muted">Dữ liệu lịch sử vẫn xem được. Kết nối lại cần uỷ quyền chính thức từ đầu.</p>
    </div>
  );
}

function AccountDetailBody({ d }: { d: AccountDetail }) {
  return (
    <div className="space-y-5">
      {d.connection_state === "revoked" ? <Notice tone="neutral" title="Kết nối đã bị ngắt">Dữ liệu lịch sử vẫn xem được, không có thao tác ghi.</Notice> : null}
      {d.connection_state === "expired" ? <Notice tone="danger" title="Token hết hạn">Nền tảng không trả số liệu mới cho tài khoản này. Cần uỷ quyền lại.</Notice> : null}
      {!d.write_enabled && d.connection_state !== "revoked" && d.connection_state !== "expired" ? <Notice tone="info" title="Tài khoản chỉ đọc">Không có thao tác ghi nào được gửi tới nền tảng; server chặn cả khi gọi API trực tiếp.</Notice> : null}
      <KeyValue
        items={[
          { label: "ID nền tảng", value: d.external_id },
          { label: "Thương hiệu", value: d.brand_name ?? d.brand_id },
          { label: "Tiền tệ / múi giờ", value: `${d.currency} · ${d.timezone}` },
          { label: "Kết nối", value: <span className="inline-flex flex-wrap items-center justify-end gap-1.5">{d.connection.label}<StatusBadge tone={connectionTone(d.connection.status)}>{d.connection.status_label}</StatusBadge></span> },
          { label: "Phạm vi OAuth đã cấp", value: d.connection.granted_scopes.length ? d.connection.granted_scopes.join(", ") : "Không có" },
          { label: "Quyền", value: d.access_label },
          { label: "Mức tự động", value: d.autonomy_effective !== d.autonomy ? `${d.autonomy_label} (hiệu lực: Quan sát)` : d.autonomy_label },
          { label: "Đồng bộ gần nhất", value: d.last_sync_at ? dateTime(d.last_sync_at) : "Chưa có" },
          { label: "Thao tác chưa gửi", value: d.queued_operations }
        ]}
      />
      <section>
        <h3 className="text-sm font-bold text-navy">Capability snapshot</h3>
        <p className="mt-0.5 text-xs text-muted">
          API {d.capability.api_version ?? "chưa có"} · kiểm tra {d.capability.checked_at ? dateTime(d.capability.checked_at) : "chưa có"} · hết hạn {d.capability.expires_at ? dateTime(d.capability.expires_at) : "chưa có"}
        </p>
        {d.capability.expired ? <Notice tone="warning" className="mt-2" title="Snapshot đã hết hạn">Mọi khả năng được coi là chưa rõ cho tới khi kiểm tra quyền lại. Chưa rõ không bao giờ được coi là hỗ trợ.</Notice> : null}
        <div className="mt-2">
          <CapabilityList items={d.capabilities} expired={d.capability.expired} />
        </div>
      </section>
      {d.snapshot_history.length > 1 ? (
        <section>
          <h3 className="text-sm font-bold text-navy">Lịch sử kiểm tra quyền</h3>
          <ul className="mt-2 space-y-1 text-xs">
            {d.snapshot_history.map((h) => (
              <li key={h.id} className="flex flex-wrap justify-between gap-2 border-b border-border py-1.5">
                <span>{h.checked_at ? dateTime(h.checked_at) : "?"} · {h.api_version}</span>
                <span className="text-muted">{h.supported} hỗ trợ · {h.unknown} chưa rõ · {h.requires_access} cần quyền · {h.unsupported} không hỗ trợ{h.expired ? " · hết hạn" : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h3 className="text-sm font-bold text-navy">Thao tác đang chờ</h3>
        {d.pending_operations.length ? (
          <ul className="mt-2 space-y-1 text-xs">
            {d.pending_operations.map((o) => (
              <li key={o.id} className="flex justify-between gap-2 border-b border-border py-1.5">
                <span>{o.op_kind} · {o.target_name ?? o.target_id}</span>
                <StatusBadge tone="pending">{o.state === "QUEUED" ? "Trong hàng đợi" : o.state}</StatusBadge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-xs text-muted">Không có thao tác chưa hoàn tất.</p>
        )}
      </section>
      {d.audit.length ? (
        <section>
          <h3 className="mb-2 text-sm font-bold text-navy">Nhật ký gần đây</h3>
          <AuditTimeline items={d.audit.map((a) => ({ at: a.occurred_at ? dateTime(a.occurred_at) : "", title: a.summary, actor: a.actor_name ?? undefined, tone: /revoked|cancel/.test(a.action) ? "warning" : "info" }))} />
        </section>
      ) : null}
    </div>
  );
}
