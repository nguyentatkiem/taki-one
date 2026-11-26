"use client";
/**
 * S23 Kết nối tài khoản và kiểm tra quyền (UI_23). Luồng OAuth mô phỏng (demo, không gọi mạng, không nhập mật khẩu):
 * chọn nền tảng và chế độ truy cập → màn uỷ quyền mô phỏng → callback kiểm state → chọn tài khoản nền tảng trả về
 * → kiểm tra quyền → xác nhận. Token không bao giờ ra trình duyệt; state chỉ giữ trong bộ nhớ trang.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Crown, Eye, ExternalLink, Layers, Lock, MinusCircle, PencilLine, RefreshCw, Search, ShieldCheck, ShieldPlus, XCircle } from "lucide-react";
import { Button, Card, Checkbox, DataTable, EmptyState, ErrorState, Input, LoadingBlock, Modal, Notice, PlatformIcon, Select, StatusBadge, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CAP_STATE_LABEL, OAUTH_PERMISSIONS, PLATFORM_OPTIONS, Stepper, capTone, connectionTone, failToast, type CapabilityItem, type ConnectionItem } from "@/components/groupB";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useSession } from "@/lib/session";

type Mode = "read" | "read_write";
interface StartResult { connection_id: string; provider: string; requested: Mode; requested_scopes: string[]; state: string; state_expires_at: string; consent: { title: string; note: string; options: ("read" | "read_write" | "denied")[] } }
interface CallbackResult { connection_id: string; status: string; connected: boolean; granted_access: Mode | null; granted_scopes?: string[]; write_denied: boolean; message_vi?: string }
interface DiscoverData {
  connection: ConnectionItem;
  accounts: { external_id: string; name: string; currency: string; timezone: string; already_connected: boolean; account_id: string | null }[];
  brands: { id: string; name: string }[];
  probe_preview: CapabilityItem[];
  source: string;
}
interface ProbeResult { granted_access: Mode; checked_at: string; api_version: string; results: { external_id: string; name: string; read_ok: boolean; write_ok: boolean; capabilities: CapabilityItem[] }[] }
interface AddResult { accounts: { id: string; name: string; external_id: string; access: Mode; snapshot: { supported: number; total: number; unknown: number; requires_access: number } }[] }

const KEY_CAPS = ["read_entities", "read_insights", "pause_entity", "update_budget"];

export default function NewConnectionPage() {
  const router = useRouter();
  const toast = useToast();
  const { can, session } = useSession();
  const [f, setF] = useUrlState({ provider: "meta", mode: "read" });
  const provider = (["meta", "tiktok", "google"].includes(f.provider) ? f.provider : "meta") as "meta" | "tiktok" | "google";
  const mode = (f.mode === "read_write" ? "read_write" : "read") as Mode;
  const conns = useApi<{ items: ConnectionItem[]; can_connect: boolean }>("/connections");

  // Trạng thái luồng chỉ giữ trong bộ nhớ (state OAuth không vào URL, không vào localStorage)
  const [flow, setFlow] = React.useState<StartResult | null>(null);
  const [granted, setGranted] = React.useState<CallbackResult | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [brandId, setBrandId] = React.useState("");
  const [probe, setProbe] = React.useState<ProbeResult | null>(null);
  const [added, setAdded] = React.useState<AddResult | null>(null);
  const [search, setSearch] = React.useState("");
  const discover = useApi<DiscoverData>(granted?.connected ? `/connections/${granted.connection_id}/discover` : null);

  const step = added ? 2 : granted?.connected ? (probe ? 2 : 1) : 0;
  const connectDenied = can("account.connect") ? null : "Bạn không có quyền kết nối tài khoản (cần quyền account.connect)";
  const locked = Boolean(flow || granted);

  const reset = () => {
    setFlow(null);
    setGranted(null);
    setSelected([]);
    setProbe(null);
    setAdded(null);
    setBrandId("");
  };

  const start = useAction(async (key: string, requested: Mode) => (await api.post<StartResult>("/connections/start", { provider, requested }, key).catch(failToast(toast, "Không bắt đầu được uỷ quyền"))).data);
  const callback = useAction(async (key: string, g: "read" | "read_write" | "denied") => (await api.post<CallbackResult>("/connections/callback", { connection_id: flow!.connection_id, state: flow!.state, granted: g }, key).catch((e: ApiError) => {
        // State sai hoặc hết hạn: server đã huỷ kết nối; giữ trạng thái chưa kết nối và nêu lý do
        setFailure(e.message);
        throw e;
      })).data);
  const check = useAction(async (_key: string, ids: string[]) => (await api.post<ProbeResult>(`/connections/${granted!.connection_id}/probe`, { external_ids: ids }).catch(failToast(toast, "Không kiểm tra được quyền"))).data);
  const confirm = useAction(async (key: string, ids: string[], brand: string) => (await api.post<AddResult>(`/connections/${granted!.connection_id}/accounts`, { external_ids: ids, brand_id: brand }, key).catch(failToast(toast, "Không thêm được tài khoản"))).data);

  const begin = async (requested: Mode) => {
    setFailure(null);
    const r = await start.run(requested);
    if (r) setFlow(r);
  };

  const answer = async (g: "read" | "read_write" | "denied") => {
    const r = await callback.run(g);
    setFlow(null);
    if (!r) {
      conns.reload();
      return;
    }
    if (!r.connected) {
      setFailure(r.message_vi ?? "Bạn đã từ chối uỷ quyền. Chưa có kết nối nào được tạo.");
      conns.reload();
      return;
    }
    setGranted(r);
    conns.reload();
    toast.push({ tone: r.write_denied ? "warning" : "success", title: r.granted_access === "read" ? "Đã kết nối chế độ chỉ đọc" : "Đã kết nối đọc và ghi", detail: r.write_denied ? "Nền tảng không cấp quyền ghi. Bạn vẫn kết nối đọc dữ liệu bình thường." : "Chọn tài khoản nền tảng trả về để tiếp tục." });
  };

  const runCheck = async () => {
    const r = await check.run(selected);
    if (r) setProbe(r);
  };

  const runConfirm = async () => {
    const r = await confirm.run(selected, brandId);
    if (r) {
      setAdded(r);
      conns.reload();
      toast.push({ tone: "success", title: `Đã thêm ${r.accounts.length} tài khoản`, detail: "Capability snapshot đã được tạo. Khả năng chưa rõ không được dùng cho thao tác." });
    }
  };

  const accounts = (discover.data?.accounts ?? []).filter((a) => !search.trim() || `${a.name} ${a.external_id}`.toLowerCase().includes(search.trim().toLowerCase()));
  const accCols: Column<DiscoverData["accounts"][number]>[] = [
    { key: "name", header: "Tên tài khoản", cell: (a) => <span className="flex items-center gap-2 font-semibold text-navy"><PlatformIcon provider={provider} size={16} />{a.name}</span> },
    { key: "external_id", header: "ID tài khoản", cell: (a) => <span className="font-mono text-xs">{a.external_id}</span> },
    { key: "currency", header: "Tiền tệ", cell: (a) => a.currency },
    { key: "timezone", header: "Múi giờ", hideable: true, cell: (a) => <span className="text-xs">{a.timezone}</span> },
    { key: "status", header: "Trạng thái", cell: (a) => (a.already_connected ? <StatusBadge tone="neutral">Đã kết nối</StatusBadge> : <StatusBadge tone="success">Sẵn sàng</StatusBadge>) }
  ];

  const writeCount = mode === "read_write" ? OAUTH_PERMISSIONS.filter((p) => p.write).length : 0;
  const readCount = OAUTH_PERMISSIONS.filter((p) => !p.write).length;
  const probeCaps = probe?.results[0]?.capabilities ?? discover.data?.probe_preview ?? [];
  const keyCaps = probeCaps.filter((c) => KEY_CAPS.includes(c.key));
  const readOk = keyCaps.filter((c) => ["read_entities", "read_insights"].includes(c.key)).every((c) => c.usable);
  const grantedLabel = granted?.granted_access === "read_write" ? "Đọc & ghi" : granted?.granted_access === "read" ? "Chỉ đọc" : mode === "read_write" ? "Đọc & ghi" : "Chỉ đọc";
  const roleLabel = session?.current?.role_labels.join(", ");

  return (
    <>
      <PageHeader
        title="Kết nối tài khoản và kiểm tra quyền"
        breadcrumb={[{ href: "/ad-accounts", label: "Tài khoản quảng cáo" }, { href: "/connections/new", label: "Kết nối tài khoản" }]}
        actions={roleLabel ? <span className="inline-flex h-10 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm text-muted"><Crown className="h-4 w-4" aria-hidden /> Vai trò: <b className="text-navy">{roleLabel}</b></span> : null}
      />
      <MetaBar meta={conns.meta} onRefresh={conns.reload} />
      <div className="mt-3">
        <ApiState state={conns}>
          {(cd) => (
            <div className="space-y-5">
              {connectDenied ? <Notice tone="warning" title="Chỉ xem">{connectDenied}. Các nút kết nối bị khoá.</Notice> : null}
              <Notice tone="info" title="Uỷ quyền mô phỏng (demo)">
                Bản demo không gọi mạng tới Meta, TikTok hay Google và không bao giờ hỏi mật khẩu nền tảng. Token chỉ lưu dạng tham chiếu trong kho bí mật phía server, không gửi về trình duyệt.
              </Notice>
              {failure ? <Notice tone="danger" title="Chưa kết nối">{failure}</Notice> : null}

              <Card bodyClassName="p-4">
                <div className="grid grid-cols-1 items-center gap-3 lg:grid-cols-[200px_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
                  <p className="text-sm font-bold text-navy">Chọn nền tảng để kết nối</p>
                  {PLATFORM_OPTIONS.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      role="radio"
                      aria-checked={provider === p.key}
                      disabled={locked}
                      title={locked ? "Đang trong một lần kết nối, bấm Kết nối mới để đổi nền tảng" : undefined}
                      onClick={() => setF({ provider: p.key })}
                      className={`flex items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${provider === p.key ? "border-primary bg-primary-soft/60 ring-1 ring-primary" : "border-border bg-surface hover:border-primary/40"}`}
                    >
                      <PlatformIcon provider={p.key} size={30} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-bold text-navy">{p.label}</span>
                        <span className="block text-xs text-muted">{p.sub}</span>
                      </span>
                      <span className={`h-5 w-5 rounded-full border-2 ${provider === p.key ? "border-primary bg-primary shadow-[inset_0_0_0_3px_white]" : "border-border-strong"}`} aria-hidden />
                    </button>
                  ))}
                </div>
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,0.8fr)]">
                <Card title="Uỷ quyền truy cập (OAuth)" icon={<ShieldCheck className="h-5 w-5" />}>
                  <div className="space-y-3">
                    {OAUTH_PERMISSIONS.map((p) => (
                      <Checkbox
                        key={p.key}
                        label={p.label}
                        description={p.write ? p.hint : `${p.hint} (bắt buộc)`}
                        checked={!p.write || mode === "read_write"}
                        disabled={!p.write || locked}
                        onChange={(v) => setF({ mode: v ? "read_write" : "read" })}
                      />
                    ))}
                  </div>
                </Card>
                <Card title="Chế độ truy cập" icon={<Layers className="h-5 w-5" />}>
                  <div role="radiogroup" aria-label="Chế độ truy cập" className="space-y-3">
                    {([
                      { key: "read", title: "Chỉ đọc (khuyến nghị)", desc: "Đọc dữ liệu, phân tích và đề xuất. Không thay đổi gì trên nền tảng.", badge: <StatusBadge tone="success" icon={<Eye className="h-3.5 w-3.5" aria-hidden />}>An toàn</StatusBadge> },
                      { key: "read_write", title: "Đọc & ghi", desc: "Cho phép đổi ngân sách, tạm dừng, tạo chiến dịch qua cổng duyệt và chính sách.", badge: <StatusBadge tone="warning" icon={<ShieldPlus className="h-3.5 w-3.5" aria-hidden />}>Mở rộng</StatusBadge> }
                    ] as const).map((o) => (
                      <button
                        key={o.key}
                        type="button"
                        role="radio"
                        aria-checked={mode === o.key}
                        disabled={locked}
                        onClick={() => setF({ mode: o.key })}
                        className={`flex w-full items-start gap-3 rounded-lg border px-4 py-3 text-left disabled:cursor-not-allowed disabled:opacity-60 ${mode === o.key ? "border-primary bg-primary-soft/60" : "border-border bg-surface hover:border-primary/40"}`}
                      >
                        <span className={`mt-0.5 h-5 w-5 shrink-0 rounded-full border-2 ${mode === o.key ? "border-primary bg-primary shadow-[inset_0_0_0_3px_white]" : "border-border-strong"}`} aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block font-bold text-navy">{o.title}</span>
                          <span className="block text-xs text-muted">{o.desc}</span>
                        </span>
                        {o.badge}
                      </button>
                    ))}
                  </div>
                </Card>
                <Card>
                  <dl className="space-y-4 text-sm">
                    <div className="flex items-center gap-3">
                      <PlatformIcon provider={provider} size={28} />
                      <div>
                        <dt className="text-xs text-muted">Nền tảng</dt>
                        <dd className="font-bold text-navy">{PLATFORM_OPTIONS.find((p) => p.key === provider)?.label}</dd>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <Layers className="h-6 w-6 text-muted" aria-hidden />
                      <div>
                        <dt className="text-xs text-muted">Phạm vi quyền {granted ? "đã cấp" : "xin cấp"}</dt>
                        <dd className="font-semibold text-navy">
                          {granted?.granted_scopes ? granted.granted_scopes.join(", ") : `${readCount} quyền đọc • ${writeCount} quyền ghi`}
                        </dd>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <Eye className="h-6 w-6 text-muted" aria-hidden />
                      <div>
                        <dt className="text-xs text-muted">Chế độ</dt>
                        <dd><StatusBadge tone={grantedLabel === "Chỉ đọc" ? "info" : "warning"} icon={false}>{grantedLabel}</StatusBadge></dd>
                      </div>
                    </div>
                  </dl>
                </Card>
              </div>

              <Card
                title="Chọn tài khoản quảng cáo"
                icon={<Layers className="h-5 w-5" />}
                subtitle={granted?.connected ? discover.data?.source : "Danh sách tài khoản chỉ có sau khi uỷ quyền, lấy từ nền tảng, không nhập tay."}
                actions={
                  granted?.connected ? (
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                      <label htmlFor="acc-search" className="sr-only">Tìm tài khoản</label>
                      <Input id="acc-search" className="w-64 pl-9" placeholder="Tìm theo tên hoặc ID..." value={search} onChange={(e) => setSearch(e.target.value)} />
                    </div>
                  ) : null
                }
              >
                {!granted?.connected ? (
                  <EmptyState title="Chưa uỷ quyền" description="Bấm Kết nối chỉ đọc (khuyến nghị) hoặc uỷ quyền đọc & ghi ở mục Bước tiếp theo để nền tảng trả về danh sách tài khoản." icon={<Lock className="h-8 w-8" aria-hidden />} />
                ) : discover.error ? (
                  <ErrorState message={discover.error.message} code={discover.error.code} requestId={discover.error.requestId} onRetry={discover.reload} />
                ) : !discover.data ? (
                  <LoadingBlock rows={4} />
                ) : (
                  <div className="space-y-3">
                    {granted.write_denied ? <Notice tone="warning" title="Nền tảng không cấp quyền ghi">Kết nối vẫn đọc được dữ liệu ở chế độ chỉ đọc. Mọi thao tác ghi sẽ bị chặn cho tới khi uỷ quyền lại.</Notice> : null}
                    <DataTable
                      columns={accCols}
                      rows={accounts}
                      rowKey={(a) => a.external_id}
                      selectable={!added}
                      selected={selected}
                      onSelectedChange={(ids) => { setSelected(ids); setProbe(null); }}
                      isRowSelectable={(a) => !a.already_connected}
                      caption="Tài khoản nền tảng trả về"
                      empty={<div className="py-6 text-center text-sm text-muted">Nền tảng không trả về tài khoản nào khớp.</div>}
                    />
                    <div className="max-w-sm">
                      <label htmlFor="brand" className="mb-1 block text-sm font-semibold text-navy">Thương hiệu sở hữu <span className="text-danger" aria-hidden>*</span></label>
                      <Select id="brand" value={brandId} disabled={Boolean(added)} onChange={(e) => setBrandId(e.target.value)}>
                        <option value="">Chọn thương hiệu</option>
                        {discover.data.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </Select>
                    </div>
                  </div>
                )}
              </Card>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title="Kết quả kiểm tra quyền" icon={<ShieldCheck className="h-5 w-5" />}>
                  {!granted?.connected ? (
                    <p className="text-sm text-muted">Chưa có kết quả. Kiểm tra quyền chạy sau khi nền tảng trả về tài khoản.</p>
                  ) : (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <div className={`rounded-lg border p-4 ${readOk ? "border-success/30 bg-success-soft" : "border-danger/30 bg-danger-soft"}`}>
                        <p className={`flex items-center gap-2 font-bold ${readOk ? "text-success" : "text-danger"}`}>
                          {readOk ? <CheckCircle2 className="h-5 w-5" aria-hidden /> : <XCircle className="h-5 w-5" aria-hidden />}
                          {probe ? (readOk ? "Đã kiểm tra quyền thành công" : "Thiếu quyền đọc") : "Kết quả dự kiến theo quyền đã cấp"}
                        </p>
                        <p className="mt-1 text-sm text-text">
                          {probe
                            ? `${probe.results.map((r) => r.name).join(", ")} có đủ quyền theo chế độ ${probe.granted_access === "read" ? "Chỉ đọc" : "Đọc & ghi"}.`
                            : "Chọn tài khoản rồi bấm Kiểm tra để xác nhận từng tài khoản."}
                        </p>
                        {probe ? <p className="mt-2 text-[11px] text-muted">API {probe.api_version} · {dateTime(probe.checked_at)} · chưa lưu cho tới khi xác nhận</p> : null}
                      </div>
                      <ul className="space-y-2 text-sm">
                        {keyCaps.map((c) => (
                          <li key={c.key} className="flex items-start gap-2">
                            {c.usable ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />}
                            <span>
                              {c.label} <StatusBadge tone={capTone(c.state)} className="ml-1" icon={false}>{CAP_STATE_LABEL[c.state]}</StatusBadge>
                              {!c.usable ? <span className="block text-xs text-muted">{c.reason}</span> : null}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </Card>

                <Card title="Bước tiếp theo" icon={<ExternalLink className="h-5 w-5" />}>
                  <Stepper steps={["Uỷ quyền", "Chọn tài khoản", "Xác nhận"]} current={step} />
                  {added ? (
                    <div className="mt-4 space-y-3">
                      <Notice tone="success" title="Đã kết nối">
                        {added.accounts.map((a) => `${a.name} (${a.access === "read" ? "chỉ đọc" : "đọc & ghi"}, ${a.snapshot.supported}/${a.snapshot.total} khả năng hỗ trợ)`).join("; ")}
                      </Notice>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="primary" onClick={() => router.push("/ad-accounts")}>Về danh sách tài khoản</Button>
                        <Button icon={<RefreshCw className="h-4 w-4" />} onClick={reset}>Kết nối mới</Button>
                      </div>
                    </div>
                  ) : granted?.connected ? (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button icon={<RefreshCw className="h-4 w-4" />} loading={check.pending} disabledReason={selected.length ? null : "Chọn ít nhất một tài khoản"} onClick={runCheck}>Kiểm tra</Button>
                      <Button
                        variant="primary"
                        icon={<CheckCircle2 className="h-4 w-4" />}
                        loading={confirm.pending}
                        disabledReason={!selected.length ? "Chọn ít nhất một tài khoản" : !brandId ? "Chọn thương hiệu sở hữu" : !probe ? "Bấm Kiểm tra trước khi xác nhận" : null}
                        onClick={runConfirm}
                      >
                        Xác nhận
                      </Button>
                      <Button variant="ghost" onClick={reset}>Bắt đầu lại</Button>
                    </div>
                  ) : (
                    <div className="mt-4 flex flex-wrap gap-2">
                      {mode === "read_write" ? (
                        <Button icon={<PencilLine className="h-4 w-4" />} loading={start.pending} disabledReason={connectDenied} onClick={() => begin("read_write")}>
                          Uỷ quyền đọc & ghi
                        </Button>
                      ) : null}
                      <Button variant="primary" size="lg" icon={<Eye className="h-4 w-4" />} loading={start.pending} disabledReason={connectDenied} onClick={() => begin("read")}>
                        Kết nối chỉ đọc{mode === "read" ? " (khuyến nghị)" : ""}
                      </Button>
                    </div>
                  )}
                </Card>
              </div>

              <Card title="Kết nối hiện có" subtitle="Trạng thái từng kết nối nền tảng. Không hiển thị token hay tham chiếu bí mật.">
                {cd.items.length ? (
                  <ul className="divide-y divide-border">
                    {cd.items.map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                        <span className="flex min-w-0 items-center gap-2">
                          <PlatformIcon provider={c.provider} size={18} />
                          <b className="truncate text-navy">{c.label}</b>
                          <span className="text-xs text-muted">{c.account_count ?? 0} tài khoản</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
                          {c.granted_access ? <span>{c.granted_access === "read" ? "Chỉ đọc" : "Đọc & ghi"}</span> : null}
                          <StatusBadge tone={connectionTone(c.status)}>{c.status_label}</StatusBadge>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title="Chưa có kết nối nền tảng" description="Bắt đầu bằng kết nối chỉ đọc để xem dữ liệu an toàn." />
                )}
              </Card>
            </div>
          )}
        </ApiState>
      </div>

      <Modal
        open={Boolean(flow)}
        onClose={() => {
          // Đóng màn uỷ quyền = từ chối: kết nối không được tạo
          if (!callback.pending) void answer("denied");
        }}
        title={flow?.consent.title ?? "Mô phỏng màn uỷ quyền của nền tảng (demo)"}
        footer={
          flow ? (
            <>
              <Button variant="ghost" loading={callback.pending} onClick={() => answer("denied")}>Từ chối</Button>
              {flow.consent.options.includes("read") ? (
                <Button variant={flow.requested === "read" ? "primary" : "secondary"} loading={callback.pending} onClick={() => answer("read")}>Chỉ cho phép đọc</Button>
              ) : null}
              {flow.consent.options.includes("read_write") ? (
                <Button variant="primary" loading={callback.pending} onClick={() => answer("read_write")}>Cho phép đọc và ghi</Button>
              ) : null}
            </>
          ) : null
        }
      >
        {flow ? (
          <div className="space-y-4 text-sm">
            <div className="flex items-center gap-3 rounded-lg border border-border bg-subtle/60 p-3">
              <PlatformIcon provider={flow.provider} size={32} />
              <div>
                <p className="font-bold text-navy">{PLATFORM_OPTIONS.find((p) => p.key === flow.provider)?.label} (mô phỏng)</p>
                <p className="text-xs text-muted">Ứng dụng TAKI ADS AI OS (demo) yêu cầu các quyền sau</p>
              </div>
            </div>
            <ul className="space-y-1.5">
              {OAUTH_PERMISSIONS.filter((p) => !p.write || flow.requested === "read_write").map((p) => (
                <li key={p.key} className="flex items-start gap-2">
                  {p.write ? <PencilLine className="mt-0.5 h-4 w-4 text-warning" aria-hidden /> : <Eye className="mt-0.5 h-4 w-4 text-primary" aria-hidden />}
                  <span>{p.label}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted">Phạm vi: {flow.requested_scopes.join(", ")} · phiên uỷ quyền hết hạn {dateTime(flow.state_expires_at)}</p>
            <Notice tone="info">{flow.consent.note}</Notice>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
