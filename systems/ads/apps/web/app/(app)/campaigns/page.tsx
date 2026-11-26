"use client";
/**
 * S09 Quản lý chiến dịch (UI_09). Bảng đa nền tảng: chọn hàng, cột ghim tên, chọn cột, bộ lọc trên URL, sort allowlist, phân trang cursor.
 * "Chuẩn bị tạm dừng" chỉ tạo đề xuất chờ duyệt (không gửi nền tảng), rồi chuyển tới hàng đợi duyệt.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, FlaskConical, Pause, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { Button, Card, DataTable, Input, Modal, Notice, PlatformIcon, Select, StatusBadge, Textarea, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CapChip, NA, OwnerBadge, PeriodSelect, ProviderBars, Val, deliveryTone, moneyOrNA, type BulkResult, type CampaignList, type CampaignRow } from "@/components/groupC";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money, moneyFull, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

const STATUS_OPTIONS = [
  { key: "", label: "Trạng thái: Tất cả" },
  { key: "active", label: "Đang phân phối" },
  { key: "paused", label: "Tạm dừng" },
  { key: "unknown", label: "Chưa rõ trạng thái" }
];
const OWNER_OPTIONS = [
  { key: "", label: "Người điều khiển: Tất cả" },
  { key: "human", label: "Người vận hành" },
  { key: "rule", label: "Quy tắc tự động" },
  { key: "native", label: "Tự động của nền tảng" }
];
const LIST_QS_KEY = "taki.campaigns.qs";

export default function CampaignsPage() {
  const router = useRouter();
  const toast = useToast();
  const { session, can } = useSession();
  const [f, setF] = useUrlState({ period: "", provider: "", account_id: "", status: "", owner: "", q: "", sort: "", limit: "10" });
  const [cursors, setCursors] = React.useState<string[]>([]);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [qDraft, setQDraft] = React.useState(f.q);
  const cursor = cursors[cursors.length - 1] ?? "";
  const state = useApi<CampaignList>(`/campaigns${qs({ period: f.period, provider: f.provider, account_id: f.account_id, status: f.status, owner: f.owner, q: f.q, sort: f.sort, limit: f.limit, cursor })}`);
  const known = React.useRef(new Map<string, CampaignRow>());
  const accounts = React.useRef<CampaignList["accounts"]>([]);
  if (state.data) {
    for (const r of state.data.items) known.current.set(r.id, r);
    accounts.current = state.data.accounts;
  }
  const [confirm, setConfirm] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [result, setResult] = React.useState<BulkResult | null>(null);

  // Đổi bộ lọc: xoá lựa chọn và về trang đầu
  const setFilter = (patch: Record<string, string | null>) => {
    setSelected([]);
    setCursors([]);
    setF(patch);
  };
  React.useEffect(() => {
    try {
      sessionStorage.setItem(LIST_QS_KEY, window.location.search);
    } catch {
      /* không lưu được thì quay lại danh sách mặc định */
    }
  }, [f]);

  const bulk = useAction(async (key: string, ids: string[], why: string) => (await api.post<BulkResult>("/campaigns/bulk-proposals", { target_ids: ids, kind: "PAUSE_ENTITY", reason: why }, key)).data);
  const selRows = selected.map((id) => known.current.get(id)).filter((x): x is CampaignRow => Boolean(x));
  const willCreate = selRows.filter((r) => r.pause.eligible);
  const willSkip = selRows.filter((r) => !r.pause.eligible);
  const pauseDenied = !can("recommendation.create") ? "Bạn không có quyền tạo đề xuất" : selected.length === 0 ? "Chọn ít nhất một chiến dịch" : null;

  const limit = Number(f.limit) || 10;
  const offset = cursors.length * limit;

  const cols: Column<CampaignRow>[] = [
    {
      key: "name", header: "Chiến dịch", sticky: true, sortable: true, cell: (r) => (
        <div className="min-w-[220px] max-w-[280px]">
          <Link href={`/campaigns/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-navy hover:text-primary">{r.name}</Link>
          <p className="mt-0.5 truncate text-xs font-normal text-muted" title={`${r.account_name} · ${r.external_id}`}>{r.account_name}</p>
          {r.experiment_lock_id ? <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-normal text-warning"><FlaskConical className="h-3 w-3" aria-hidden />Khoá thử nghiệm</p> : null}
        </div>
      )
    },
    { key: "provider", header: "Nền tảng", cell: (r) => <PlatformIcon provider={r.provider} withLabel size={18} /> },
    { key: "account", header: "Tài khoản", hideable: true, defaultHidden: true, cell: (r) => <span className="text-xs">{r.account_name}<br /><span className="text-muted">{r.connection_label}</span></span> },
    { key: "objective", header: "Mục tiêu", hideable: true, cell: (r) => <span className="text-xs">{r.objective ?? <NA reason="Nền tảng không trả mục tiêu" />}</span> },
    { key: "campaign_type", header: "Loại", hideable: true, defaultHidden: true, cell: (r) => <span className="text-xs">{r.campaign_type ?? "N/A"}</span> },
    { key: "daily_budget_minor", header: "Ngân sách ngày", sortable: true, align: "right", hideable: true, cell: (r) => <Val v={r.daily_budget_minor} reason="Ngân sách đặt ở cấp khác" fmt={(v) => moneyFull(v)} /> },
    { key: "spend_minor", header: "Chi tiêu", sortable: true, align: "right", cell: (r) => (
      <span className="inline-flex flex-col items-end">
        <Val v={r.spend_minor} reason={r.spend_na_reason} fmt={(v) => moneyFull(v)} />
        {r.data.partial && r.spend_minor !== null ? <span className="text-[11px] font-semibold text-warning" title={r.data.note ?? undefined}>Thiếu {r.data.missing_days} ngày</span> : null}
      </span>
    ) },
    { key: "impressions", header: "Hiển thị", sortable: true, align: "right", hideable: true, defaultHidden: true, cell: (r) => <Val v={r.impressions} reason={r.spend_na_reason} fmt={(v) => number(v)} /> },
    { key: "link_clicks", header: "Click liên kết", sortable: true, align: "right", hideable: true, defaultHidden: true, cell: (r) => <Val v={r.link_clicks} reason={r.spend_na_reason} fmt={(v) => number(v)} /> },
    { key: "ctr", header: "CTR liên kết", sortable: true, align: "right", hideable: true, cell: (r) => <Val v={r.ctr} reason={r.ctr_na_reason} fmt={(v) => percent(v, 2)} /> },
    { key: "platform_leads", header: "Lead nền tảng", sortable: true, align: "right", hideable: true, defaultHidden: true, cell: (r) => <Val v={r.platform_leads} reason={r.platform_leads_na_reason} fmt={(v) => number(v)} /> },
    { key: "qualified_leads", header: "Lead đạt", sortable: true, align: "right", cell: (r) => number(r.qualified_leads) },
    { key: "new_customers", header: "Khách mới", sortable: true, align: "right", cell: (r) => number(r.new_customers, 1) },
    { key: "cost_per_qualified_lead_minor", header: "Chi phí lead đạt", sortable: true, align: "right", hideable: true, cell: (r) => <Val v={r.cost_per_qualified_lead_minor} reason={r.cpql_na_reason} fmt={(v) => moneyFull(v)} /> },
    { key: "cpa_minor", header: "CPA", sortable: true, align: "right", cell: (r) => <Val v={r.cpa_minor} reason={r.cpa_na_reason} fmt={(v) => moneyFull(v)} /> },
    { key: "owner", header: "Người điều khiển ngân sách", hideable: true, cell: (r) => <OwnerBadge owner={r.owner} /> },
    { key: "learning", header: "Trạng thái học", hideable: true, defaultHidden: true, cell: (r) => r.learning_label ? <StatusBadge tone={r.learning_state === "learning" ? "warning" : "neutral"}>{r.learning_label}</StatusBadge> : <NA reason="Nền tảng không trả trạng thái học" /> },
    { key: "experiment", header: "Khoá thử nghiệm", hideable: true, defaultHidden: true, cell: (r) => r.experiment_lock_id ? <StatusBadge tone="warning">{r.experiment_lock_id}</StatusBadge> : <span className="text-xs text-muted">Không</span> },
    { key: "write", header: "Quyền ghi", hideable: true, cell: (r) => (
      <div className="flex min-w-[170px] flex-col items-start gap-1">
        <CapChip label="Ngân sách" cap={r.capabilities.update_budget} />
        <CapChip label="Tạm dừng" cap={r.capabilities.pause_entity} />
      </div>
    ) },
    { key: "delivery", header: "Trạng thái phân phối", cell: (r) => <StatusBadge tone={deliveryTone(r.delivery_status)}>{r.delivery_label}</StatusBadge> },
    { key: "actions", header: "Thao tác", cell: (r) => (
      <Link href={`/campaigns/${r.id}`} onClick={(e) => e.stopPropagation()} className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md border border-border-strong px-3 text-[13px] font-semibold text-primary hover:bg-primary-soft">
        Xem chi tiết <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
      </Link>
    ) }
  ];

  const resolvedPeriod = state.data?.period.key;
  return (
    <>
      <PageHeader
        title="Quản lý chiến dịch"
        subtitle="Quản lý, theo dõi và tối ưu chiến dịch quảng cáo đa nền tảng."
        actions={
          <>
            <PeriodSelect value={f.period} resolved={resolvedPeriod} nowIso={session?.now} onChange={(v) => setFilter({ period: v })} />
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => router.push("/campaign-builder")} disabledReason={can("campaign_draft.manage") ? null : "Bạn không có quyền tạo chiến dịch"}>
              Tạo chiến dịch
            </Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />

      {state.data ? (
        <div className="mt-4 grid grid-cols-1 gap-5 xl:grid-cols-2">
          <Card title="Chi tiêu theo nền tảng" subtitle={`${state.data.period.label} · ${state.data.by_provider_note}`}>
            <ProviderBars rows={state.data.by_provider.map((p) => ({ provider: p.provider, label: p.label, value: Number(p.spend_minor) }))} format={(v) => money(String(v))} summary={state.data.by_provider.map((p) => `${p.label} ${money(p.spend_minor)}`).join(", ")} />
          </Card>
          <Card title="Lead đạt theo nền tảng" subtitle={`${state.data.period.label} · CRM, theo ngày tạo lead`}>
            <ProviderBars rows={state.data.by_provider.map((p) => ({ provider: p.provider, label: p.label, value: p.qualified_leads }))} format={(v) => number(v)} summary={state.data.by_provider.map((p) => `${p.label} ${number(p.qualified_leads)} lead đạt`).join(", ")} />
          </Card>
        </div>
      ) : null}

      <form
        className="mt-5 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-3 shadow-card"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter({ q: qDraft.trim() || null });
        }}
        aria-label="Bộ lọc chiến dịch"
      >
        <SlidersHorizontal className="h-4 w-4 text-muted" aria-hidden />
        <label className="sr-only" htmlFor="flt-provider">Nền tảng</label>
        <Select id="flt-provider" className="w-44" value={f.provider} onChange={(e) => setFilter({ provider: e.target.value || null, account_id: null })}>
          <option value="">Nền tảng: Tất cả</option>
          <option value="meta">Meta</option>
          <option value="tiktok">TikTok</option>
          <option value="google">Google</option>
        </Select>
        <label className="sr-only" htmlFor="flt-account">Tài khoản</label>
        <Select id="flt-account" className="w-56" value={f.account_id} onChange={(e) => setFilter({ account_id: e.target.value || null })}>
          <option value="">Tài khoản: Tất cả</option>
          {accounts.current.filter((a) => !f.provider || a.provider === f.provider).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
        <label className="sr-only" htmlFor="flt-status">Trạng thái phân phối</label>
        <Select id="flt-status" className="w-48" value={f.status} onChange={(e) => setFilter({ status: e.target.value || null })}>
          {STATUS_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
        <label className="sr-only" htmlFor="flt-owner">Người điều khiển ngân sách</label>
        <Select id="flt-owner" className="w-56" value={f.owner} onChange={(e) => setFilter({ owner: e.target.value || null })}>
          {OWNER_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
        <label className="sr-only" htmlFor="flt-q">Tìm chiến dịch</label>
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input id="flt-q" value={qDraft} maxLength={80} onChange={(e) => setQDraft(e.target.value)} placeholder="Tên hoặc mã chiến dịch" className="pl-9" />
        </div>
        <Button type="submit" variant="primary" icon={<Search className="h-4 w-4" />}>Lọc</Button>
        <Button
          variant="ghost"
          icon={<X className="h-4 w-4" />}
          disabledReason={f.provider || f.account_id || f.status || f.owner || f.q ? null : "Chưa có bộ lọc nào"}
          onClick={() => {
            setQDraft("");
            setFilter({ provider: null, account_id: null, status: null, owner: null, q: null });
          }}
        >
          Xoá bộ lọc
        </Button>
      </form>

      <div className="mt-4 rounded-lg border border-border bg-surface p-3 shadow-card sm:p-4">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <span className="text-sm text-navy">{selected.length ? `Đã chọn ${selected.length} chiến dịch` : "Chưa chọn chiến dịch"}</span>
          <Button icon={<Pause className="h-4 w-4" />} disabledReason={pauseDenied} onClick={() => { setReason(""); setConfirm(true); }}>
            Chuẩn bị tạm dừng
          </Button>
          {selected.length ? <Button variant="ghost" size="sm" onClick={() => setSelected([])}>Bỏ chọn</Button> : null}
          <span className="text-xs text-muted">Chọn hàng không thay đổi gì trên nền tảng. Tạm dừng chỉ thực thi sau khi đề xuất được duyệt.</span>
        </div>
        <ApiState state={state}>
          {(d) => (
            <>
              <DataTable
                caption="Danh sách chiến dịch đa nền tảng"
                columns={cols}
                rows={d.items}
                rowKey={(r) => r.id}
                selectable={can("recommendation.create")}
                selected={selected}
                onSelectedChange={(ids) => setSelected([...new Set([...selected.filter((s) => !d.items.some((i) => i.id === s)), ...ids])])}
                sort={f.sort || `-${d.sort.key}`}
                onSortChange={(s) => setFilter({ sort: s })}
                onRowClick={(r) => router.push(`/campaigns/${r.id}`)}
                dense
                empty={
                  <div className="py-8 text-center text-sm text-muted">
                    Không có chiến dịch trong phạm vi lọc.{" "}
                    {f.provider || f.account_id || f.status || f.owner || f.q ? <button type="button" className="font-semibold text-primary hover:underline" onClick={() => { setQDraft(""); setFilter({ provider: null, account_id: null, status: null, owner: null, q: null }); }}>Xoá bộ lọc</button> : <Link href="/ad-accounts" className="font-semibold text-primary hover:underline">Kiểm tra tài khoản quảng cáo</Link>}
                  </div>
                }
                footer={{ total: state.page?.total ?? d.items.length, nextCursor: state.page?.next_cursor ?? null, onNext: () => state.page?.next_cursor && setCursors([...cursors, state.page.next_cursor]), onPrev: () => setCursors(cursors.slice(0, -1)), hasPrev: cursors.length > 0, source: "Nền tảng quảng cáo + CRM + phân bổ nội bộ", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                mobileCard={(r) => (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2"><PlatformIcon provider={r.provider} withLabel size={16} /><StatusBadge tone={deliveryTone(r.delivery_status)}>{r.delivery_label}</StatusBadge></div>
                    <p className="font-semibold text-navy">{r.name}</p>
                    <p className="text-xs text-muted">{r.account_name}</p>
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <span>Chi tiêu<br /><b className="text-navy"><Val v={r.spend_minor} reason={r.spend_na_reason} fmt={(v) => money(v)} /></b></span>
                      <span>Lead đạt<br /><b className="text-navy">{number(r.qualified_leads)}</b></span>
                      <span>CPA<br /><b className="text-navy"><Val v={r.cpa_minor} reason={r.cpa_na_reason} fmt={(v) => money(v)} /></b></span>
                    </div>
                  </div>
                )}
              />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm">
                <div className="flex items-center gap-2">
                  <label htmlFor="page-size" className="text-muted">Hiển thị</label>
                  <Select id="page-size" className="w-20" value={f.limit} onChange={(e) => setFilter({ limit: e.target.value })}>
                    {["10", "25", "50"].map((n) => <option key={n} value={n}>{n}</option>)}
                  </Select>
                  <span className="text-muted">trên mỗi trang</span>
                </div>
                <span className="text-muted">{d.items.length ? `${offset + 1}-${offset + d.items.length} của ${state.page?.total ?? d.items.length} chiến dịch` : "0 chiến dịch"}</span>
              </div>
              <section aria-label="Tổng trong phạm vi lọc" className="mt-3 rounded-lg border border-primary/20 bg-primary-soft/60 px-4 py-3">
                <p className="text-sm font-semibold text-navy">Tổng trong phạm vi lọc ({d.totals.rows} chiến dịch, {d.period.label})</p>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3 xl:grid-cols-7">
                  <div><dt className="text-xs text-muted">Chi tiêu</dt><dd className="font-semibold tabular-nums text-navy"><Val v={d.totals.spend_minor} reason={d.totals.money_na_reason} fmt={(v) => money(v)} /></dd></div>
                  <div><dt className="text-xs text-muted">Hiển thị</dt><dd className="font-semibold tabular-nums text-navy">{number(d.totals.impressions)}</dd></div>
                  <div><dt className="text-xs text-muted">Click liên kết</dt><dd className="font-semibold tabular-nums text-navy">{number(d.totals.link_clicks)}</dd></div>
                  <div><dt className="text-xs text-muted">CTR tổng</dt><dd className="font-semibold tabular-nums text-navy"><Val v={d.totals.ctr} reason="Không có lượt hiển thị" fmt={(v) => percent(v, 2)} /></dd></div>
                  <div><dt className="text-xs text-muted">Lead đạt</dt><dd className="font-semibold tabular-nums text-navy">{number(d.totals.qualified_leads)}</dd></div>
                  <div><dt className="text-xs text-muted">Khách mới</dt><dd className="font-semibold tabular-nums text-navy">{number(d.totals.new_customers, 1)}</dd></div>
                  <div><dt className="text-xs text-muted">CPA tổng</dt><dd className="font-semibold tabular-nums text-navy"><Val v={d.totals.cpa_minor} reason={d.totals.money_na_reason ?? "0 khách mới trong phạm vi lọc"} fmt={(v) => moneyFull(v)} /></dd></div>
                </dl>
                <p className="mt-2 text-xs text-muted">{d.totals.note}{d.totals.partial_rows ? ` ${d.totals.partial_rows} chiến dịch thiếu ngày số liệu nên tổng là một phần.` : ""}</p>
              </section>
            </>
          )}
        </ApiState>
      </div>

      <Modal
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Chuẩn bị tạm dừng ${selRows.length} chiến dịch`}
        footer={
          <>
            <Button onClick={() => setConfirm(false)}>Huỷ</Button>
            <Button
              variant="warning"
              icon={<Pause className="h-4 w-4" />}
              loading={bulk.pending}
              disabledReason={reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : selRows.length === 0 ? "Chưa chọn chiến dịch" : null}
              onClick={async () => {
                const r = await bulk.run(selRows.map((x) => x.id), reason.trim());
                setConfirm(false);
                if (r) {
                  setResult(r);
                  setSelected([]);
                  state.reload();
                  toast.push({ tone: r.created === 0 ? "warning" : r.rejected ? "warning" : "success", title: `Đã tạo ${r.created}/${r.results.length} đề xuất chờ duyệt`, detail: "Chưa có thay đổi nào được gửi tới nền tảng." });
                } else if (bulk.error) toast.push({ tone: "danger", title: bulk.error.message, detail: bulk.error.requestId ? `Mã yêu cầu ${bulk.error.requestId}` : undefined });
              }}
            >
              Tạo đề xuất tạm dừng
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <Notice tone="info" title="Chưa thay đổi gì trên nền tảng">
            Hệ thống tạo một đề xuất chờ duyệt cho từng chiến dịch hợp lệ. Mỗi chiến dịch được kiểm tra lại quyền phạm vi, quyền ghi của tài khoản, capability tạm dừng và khoá thử nghiệm ở máy chủ.
          </Notice>
          {willCreate.length ? (
            <div>
              <p className="font-semibold text-navy">Dự kiến tạo đề xuất ({willCreate.length})</p>
              <ul className="mt-1 space-y-1">
                {willCreate.map((r) => <li key={r.id} className="flex items-center gap-2"><PlatformIcon provider={r.provider} size={14} /> {r.name} <span className="text-xs text-muted">· ngân sách {moneyOrNA(r.daily_budget_minor)}/ngày</span></li>)}
              </ul>
            </div>
          ) : null}
          {willSkip.length ? (
            <div>
              <p className="font-semibold text-danger">Dự kiến bị loại ({willSkip.length})</p>
              <ul className="mt-1 space-y-1">
                {willSkip.map((r) => <li key={r.id}><b className="text-navy">{r.name}</b>: <span className="text-muted">{r.pause.reason}</span></li>)}
              </ul>
            </div>
          ) : null}
          <label className="block">
            <span className="font-semibold text-navy">Lý do</span>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} placeholder="Ví dụ: chi phí lead đạt vượt trần 7 ngày, cần rà soát mẫu" className="mt-1" />
          </label>
        </div>
      </Modal>

      <Modal
        open={Boolean(result)}
        onClose={() => setResult(null)}
        title="Kết quả chuẩn bị tạm dừng"
        footer={
          <>
            <Button onClick={() => setResult(null)}>Đóng</Button>
            <Button variant="primary" disabledReason={result?.next ? null : "Không có đề xuất nào được tạo"} onClick={() => result?.next && router.push(result.next)}>Mở hàng đợi duyệt</Button>
          </>
        }
      >
        {result ? (
          <div className="space-y-2 text-sm">
            <p>{result.note}</p>
            <ul className="space-y-1.5">
              {result.results.map((x) => (
                <li key={x.target_id} className="flex flex-wrap items-center gap-2 rounded border border-border px-3 py-2">
                  <StatusBadge tone={x.ok ? "success" : "danger"}>{x.ok ? "Đã tạo đề xuất" : "Bị loại"}</StatusBadge>
                  <span className="font-semibold text-navy">{x.name ?? x.target_id}</span>
                  {x.ok && x.recommendation_id ? <Link className="text-primary hover:underline" href={`/recommendations/${x.recommendation_id}`}>Xem đề xuất</Link> : <span className="text-muted">{x.message_vi}</span>}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
