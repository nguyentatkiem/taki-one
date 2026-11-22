"use client";
/**
 * S07 Nguồn dữ liệu (UI_07). Lưới kết nối Meta, TikTok, Google, GA4, CRM, ERP đơn hàng, webhook; trạng thái, watermark,
 * lịch đồng bộ, phiên bản ánh xạ; sơ đồ nguồn vào kho. Đồng bộ lại tạo job có checkpoint; webhook test ghi biên nhận,
 * gửi lại cùng event id chỉ tạo một bản ghi. Không hiển thị secret.
 */
import * as React from "react";
import { ArrowRight, CalendarClock, CheckCircle2, Clock3, Database, GitBranch, Link2, MoreHorizontal, Plus, RefreshCw, Send, Shuffle, Trash2, Webhook, XCircle } from "lucide-react";
import { Button, Card, DataTable, Drawer, ErrorState, Field, Input, LoadingBlock, MetricCard, Modal, Notice, Select, StatusBadge, useToast, type Column } from "@taki/design-system";
import { localDate } from "@taki/domain/format";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { FIELD_COMPAT, FIELD_TYPE_LABEL, FlowDiagram, failToast, SourceDetailDrawer, SourceIcon, SyncJobTable, cadenceLabel, sourceStatusTone, syncTone, type SourceDetail, type SourceItem, type SourcesData, type SyncJob } from "@/components/groupB";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { dateTime, number } from "@/lib/format";
import { useSession } from "@/lib/session";

const CADENCES = [5, 15, 30, 60, 120, 240, 720, 1440];

function addDays(d: string, n: number) {
  return new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

export default function DataSourcesPage() {
  const toast = useToast();
  const { session } = useSession();
  const [f, setF] = useUrlState({ source: "", mapping: "", history: "" });
  const state = useApi<SourcesData>("/data-sources");
  const [historyPoll, setHistoryPoll] = React.useState(false);
  const history = useApi<{ items: SyncJob[] }>("/sync-jobs?limit=6", { pollMs: historyPoll ? 4000 : undefined });
  React.useEffect(() => setHistoryPoll(Boolean(history.data?.items.some((j) => j.state === "queued" || j.state === "running"))), [history.data]);
  const [modal, setModal] = React.useState<null | "add" | "sync" | "webhook">(null);
  const [syncSource, setSyncSource] = React.useState("");
  const tz = session?.current?.tenant.timezone ?? "Asia/Ho_Chi_Minh";
  const today = localDate(session?.now ?? new Date().toISOString(), tz);
  const manageReason = state.data && !state.data.can_manage ? "Bạn không có quyền quản lý nguồn dữ liệu (cần data.manage)" : null;

  const reloadAll = () => {
    state.reload();
    history.reload();
  };

  const cols: Column<SourceItem>[] = [
    {
      key: "name",
      header: "Nguồn dữ liệu",
      sticky: true,
      cell: (s) => (
        <span className="flex min-w-[170px] items-center gap-2">
          <SourceIcon providerKey={s.provider_key} />
          <span>
            <b className="block text-navy">{s.type_label}</b>
            <span className="text-xs text-muted">{s.name}</span>
          </span>
        </span>
      )
    },
    { key: "data_label", header: "Loại dữ liệu", hideable: true, cell: (s) => <span className="text-xs">{s.data_label}</span> },
    { key: "status", header: "Trạng thái", cell: (s) => <StatusBadge tone={sourceStatusTone(s.status)}>{s.status_label}</StatusBadge> },
    {
      key: "watermark",
      header: "Đồng bộ gần nhất",
      cell: (s) => (
        <span className="text-xs">
          <span className="block whitespace-nowrap text-navy">{s.watermark ? dateTime(s.watermark) : "Chưa có"}</span>
          {s.has_active_job ? <StatusBadge tone="pending">Đang chờ chạy</StatusBadge> : s.last_job ? <StatusBadge tone={syncTone(s.last_job.state)}>{s.last_job.state_label}</StatusBadge> : null}
        </span>
      )
    },
    { key: "records", header: "Bản ghi (24h)", align: "right", cell: (s) => (s.stats_24h.jobs ? <span>{number(s.stats_24h.accepted)}{s.stats_24h.rejected ? <span className="block text-[11px] text-warning">loại {number(s.stats_24h.rejected)}</span> : null}</span> : <span className="text-muted">N/A</span>) },
    { key: "cadence", header: "Lịch", hideable: true, cell: (s) => <span className="whitespace-nowrap text-xs">{cadenceLabel(s.cadence_minutes)}</span> },
    { key: "mapping_version", header: "Ánh xạ", cell: (s) => <span className="whitespace-nowrap text-xs">v{s.mapping_version}{s.mapping_complete ? "" : <b className="ml-1 text-primary">thiếu {s.mapping_missing.length}</b>}</span> },
    {
      key: "actions",
      header: "Thao tác",
      cell: (s) => (
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" icon={<GitBranch className="h-3.5 w-3.5" />} onClick={() => setF({ mapping: s.id })}>Ánh xạ trường</Button>
          <Button size="sm" variant="ghost" aria-label={`Đồng bộ lại ${s.name}`} title="Đồng bộ lại" icon={<RefreshCw className="h-4 w-4" />} disabledReason={manageReason ?? (s.status === "disconnected" ? "Nguồn đã ngắt kết nối" : s.status === "needs_mapping" ? "Cần ánh xạ đủ trường trước" : s.has_active_job ? "Đang có lần đồng bộ chờ chạy" : null)} onClick={() => { setSyncSource(s.id); setModal("sync"); }} />
          <Button size="sm" variant="ghost" aria-label={`Chi tiết ${s.name}`} title="Chi tiết và lịch sử" icon={<MoreHorizontal className="h-4 w-4" />} onClick={() => setF({ source: s.id })} />
        </div>
      )
    }
  ];

  return (
    <>
      <PageHeader title="Nguồn dữ liệu" subtitle="Kết nối, đồng bộ và quản lý dữ liệu từ Meta, TikTok, Google, GA4, CRM và ERP." />
      <MetaBar meta={state.meta} onRefresh={reloadAll} />
      <div className="mt-3">
        <ApiState state={state}>
          {(d) => (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard label="Nguồn đã kết nối" value={`${d.summary.connected}/${d.summary.total}`} icon={<Link2 className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">{d.summary.needs_mapping ? `${d.summary.needs_mapping} cần ánh xạ` : "Đủ ánh xạ"}{d.summary.delayed ? ` · ${d.summary.delayed} trễ` : ""}</p>} />
                <MetricCard label="Đồng bộ thành công (24h)" value={`${d.summary.success_24h}/${d.summary.jobs_24h}`} icon={<RefreshCw className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">{d.summary.partial_24h} một phần · {d.summary.failed_24h} thất bại</p>} />
                <MetricCard label="Bản ghi đã đồng bộ (24h)" value={number(d.summary.accepted_24h)} icon={<Database className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">Bị loại {number(d.summary.rejected_24h)} bản ghi</p>} definition={{ formula: "Tổng số bản ghi nhận (accepted) của các lần đồng bộ tạo trong 24 giờ qua", source: "Bảng sync_jobs", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }} />
                <MetricCard label="Cập nhật gần nhất" value={<span className="text-[22px]">{d.summary.last_update ? dateTime(d.summary.last_update) : "Chưa có"}</span>} icon={<Clock3 className="h-6 w-6" />} footnote={<p className="mt-1 text-xs text-muted">Watermark mới nhất của các nguồn</p>} />
              </div>

              <div className="grid grid-cols-1 gap-5">
                <Card
                  title="Danh sách kết nối dữ liệu"
                  actions={
                    <>
                      <Button variant="primary" size="sm" icon={<Plus className="h-4 w-4" />} disabledReason={manageReason} onClick={() => setModal("add")}>Thêm kết nối</Button>
                      <Button size="sm" icon={<RefreshCw className="h-4 w-4" />} disabledReason={manageReason} onClick={() => { setSyncSource(""); setModal("sync"); }}>Đồng bộ lại</Button>
                      <Button size="sm" icon={<Webhook className="h-4 w-4" />} disabledReason={manageReason ?? (d.items.some((s) => s.supports_webhook_test) ? null : "Chưa có nguồn webhook đang hoạt động")} onClick={() => setModal("webhook")}>Kiểm tra webhook</Button>
                    </>
                  }
                >
                  <DataTable
                    columns={cols}
                    rows={d.items}
                    rowKey={(s) => s.id}
                    onRowClick={(s) => setF({ source: s.id })}
                    caption="Danh sách nguồn dữ liệu"
                    footer={{ total: d.items.length, source: "Bảng data_sources, sync_jobs", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                    empty={<div className="py-6 text-center text-sm text-muted">Chưa có nguồn dữ liệu. {manageReason ? null : <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setModal("add")}>Thêm kết nối đầu tiên</button>}</div>}
                    mobileCard={(s) => (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 font-semibold text-navy"><SourceIcon providerKey={s.provider_key} />{s.type_label}</span><StatusBadge tone={sourceStatusTone(s.status)}>{s.status_label}</StatusBadge></div>
                        <p className="text-xs text-muted">{s.watermark ? dateTime(s.watermark) : "Chưa đồng bộ"} · {cadenceLabel(s.cadence_minutes)} · ánh xạ v{s.mapping_version}</p>
                      </div>
                    )}
                  />
                </Card>
                <Card title="Sơ đồ nguồn vào kho dữ liệu">
                  <FlowDiagram sources={d.items} onOpen={(id) => setF({ source: id })} />
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 2xl:grid-cols-4">
                <ScheduleCard items={d.items} manageReason={manageReason} onSaved={reloadAll} />
                <MappingPreviewCard items={d.items} onOpen={(id) => setF({ mapping: id })} />
                <Card title="Lịch sử đồng bộ gần đây" icon={<Clock3 className="h-5 w-5" />} actions={<Button size="sm" variant="link" onClick={() => setF({ history: "1" })}>Xem lịch sử đầy đủ <ArrowRight className="h-3.5 w-3.5" /></Button>}>
                  {history.error ? (
                    <ErrorState message={history.error.message} code={history.error.code} requestId={history.error.requestId} onRetry={history.reload} />
                  ) : !history.data ? (
                    <LoadingBlock rows={4} />
                  ) : (
                    <ul className="divide-y divide-border text-sm">
                      {history.data.items.map((j) => (
                        <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5 font-semibold text-navy"><SourceIcon providerKey={j.provider_key} size={14} />{j.source_name}</span>
                            <span className="text-xs text-muted">{j.created_at ? dateTime(j.created_at) : ""}</span>
                          </span>
                          <span className="text-right text-xs">
                            <StatusBadge tone={syncTone(j.state)}>{j.state_label}</StatusBadge>
                            <span className="mt-0.5 block text-muted">{j.state === "queued" || j.state === "running" ? "Đang chờ worker" : `nhận ${number(j.accepted)} · loại ${number(j.rejected)}`}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
                <Card title="Dữ liệu đã về kho" icon={<Database className="h-5 w-5" />} subtitle={`Ngày ${d.warehouse_sample.date.split("-").reverse().join("/")} (ngày đầy đủ gần nhất)`}>
                  <ul className="divide-y divide-border text-sm">
                    {d.warehouse_sample.rows.map((r) => (
                      <li key={r.key} className="flex items-center justify-between gap-2 py-2">
                        <span className="flex items-center gap-2"><SourceIcon providerKey={r.key} size={16} /><span><b className="text-navy">{r.label}</b><span className="block text-[11px] text-muted">{r.kind}</span></span></span>
                        <span className="font-semibold tabular-nums text-navy">{number(r.count)}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              </div>

              {modal === "add" ? <AddSourceModal data={d} onClose={() => setModal(null)} onCreated={(id, needsMapping) => { setModal(null); reloadAll(); if (needsMapping) setF({ mapping: id }); }} /> : null}
              {modal === "sync" ? <SyncModal items={d.items} initial={syncSource} today={today} onClose={() => setModal(null)} onQueued={() => { setModal(null); reloadAll(); }} /> : null}
              {modal === "webhook" ? <WebhookModal items={d.items.filter((s) => s.supports_webhook_test)} onClose={() => { setModal(null); reloadAll(); }} /> : null}
            </div>
          )}
        </ApiState>
      </div>

      <SourceDetailDrawer sourceId={f.source || null} onClose={() => setF({ source: null })} />
      <MappingDrawer sourceId={f.mapping || null} onClose={() => setF({ mapping: null })} onSaved={() => { reloadAll(); toast.push({ tone: "success", title: "Đã lưu ánh xạ", detail: "Phiên bản ánh xạ tăng 1. Lần đồng bộ sau dùng ánh xạ mới." }); }} />
      <FullHistoryDrawer open={f.history === "1"} items={state.data?.items ?? []} onClose={() => setF({ history: null })} />
    </>
  );
}

function ScheduleCard({ items, manageReason, onSaved }: { items: SourceItem[]; manageReason: string | null; onSaved: () => void }) {
  const toast = useToast();
  const live = items.filter((s) => s.status !== "disconnected");
  const [id, setId] = React.useState(live[0]?.id ?? "");
  const src = live.find((s) => s.id === id) ?? live[0];
  const [cadence, setCadence] = React.useState(src?.cadence_minutes ?? 60);
  React.useEffect(() => setCadence(src?.cadence_minutes ?? 60), [src?.id, src?.cadence_minutes]);
  const save = useAction(async (key: string) => (await api.patch<{ cadence_minutes: number }>(`/data-sources/${src!.id}/schedule`, { version: src!.version, cadence_minutes: cadence }, key).catch(failToast(toast, "Không lưu được lịch"))).data);
  if (!src) return <Card title="Thiết lập lịch đồng bộ"><p className="text-sm text-muted">Chưa có nguồn đang hoạt động.</p></Card>;
  return (
    <Card title="Thiết lập lịch đồng bộ" icon={<CalendarClock className="h-5 w-5" />}>
      <div className="space-y-3">
        <Field label="Nguồn" htmlFor="sch-src">
          <Select id="sch-src" value={src.id} onChange={(e) => setId(e.target.value)}>
            {live.map((s) => <option key={s.id} value={s.id}>{s.type_label} · {s.name}</option>)}
          </Select>
        </Field>
        <Field label="Tần suất đồng bộ" htmlFor="sch-cad" hint="Số liệu nền tảng có độ trễ riêng: không gắn nhãn thời gian thực.">
          <Select id="sch-cad" value={String(cadence)} onChange={(e) => setCadence(Number(e.target.value))}>
            {[...new Set([...CADENCES, src.cadence_minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{cadenceLabel(m)}</option>)}
          </Select>
        </Field>
        <p className="flex items-center gap-2 rounded-md bg-subtle px-3 py-2 text-xs text-muted">
          <Clock3 className="h-3.5 w-3.5" aria-hidden />
          {src.status === "connected" ? `Lần chạy tiếp theo: ${src.next_run_at ? dateTime(src.next_run_at) : "khi worker rảnh"}` : `Lịch tự động chỉ chạy khi nguồn ở trạng thái Đã kết nối (hiện: ${src.status_label})`}
        </p>
        <Button
          variant="primary"
          size="sm"
          loading={save.pending}
          disabledReason={manageReason ?? (cadence === src.cadence_minutes ? "Chưa thay đổi tần suất" : null)}
          onClick={async () => {
            const r = await save.run();
            if (r) {
              toast.push({ tone: "success", title: "Đã lưu lịch đồng bộ", detail: `${src.name}: ${cadenceLabel(r.cadence_minutes).toLowerCase()}` });
              onSaved();
            }
          }}
        >
          Lưu lịch
        </Button>
      </div>
    </Card>
  );
}

function MappingPreviewCard({ items, onOpen }: { items: SourceItem[]; onOpen: (id: string) => void }) {
  const editable = items.filter((s) => s.mapping_editable && s.status !== "disconnected");
  const preferred = editable.find((s) => !s.mapping_complete) ?? editable[0] ?? items[0];
  const [id, setId] = React.useState(preferred?.id ?? "");
  const d = useApi<SourceDetail>(id ? `/data-sources/${id}` : null);
  const m = d.data?.mapping;
  return (
    <Card
      title="Ánh xạ trường"
      icon={<GitBranch className="h-5 w-5" />}
      actions={
        <>
          <label htmlFor="map-prev" className="sr-only">Nguồn</label>
          <Select id="map-prev" className="h-8 w-40 text-xs" value={id} onChange={(e) => setId(e.target.value)}>
            {items.map((s) => <option key={s.id} value={s.id}>{s.type_label}</option>)}
          </Select>
        </>
      }
    >
      {d.error ? (
        <ErrorState message={d.error.message} code={d.error.code} requestId={d.error.requestId} onRetry={d.reload} />
      ) : !m ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted">{d.data!.type_label} → Kho dữ liệu · v{m.mapping_version}{m.from_default ? " (mặc định)" : ""}</p>
          {m.rows.length ? (
            <ul className="divide-y divide-border text-xs">
              {m.rows.slice(0, 6).map((r) => (
                <li key={`${r.source_field}-${r.target_field}`} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="font-mono">{r.source_field}</span>
                  <ArrowRight className="h-3.5 w-3.5 text-muted" aria-hidden />
                  <span className="flex-1 font-mono">{r.target_field}</span>
                  {r.compatible ? <CheckCircle2 className="h-4 w-4 text-success" aria-label="Kiểu tương thích" /> : <XCircle className="h-4 w-4 text-danger" aria-label="Kiểu không tương thích" />}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">Chưa có trường nào được ánh xạ.</p>
          )}
          {m.missing_required.length ? <Notice tone="warning">Thiếu trường bắt buộc: {m.missing_required.join(", ")}</Notice> : null}
          <Button size="sm" variant="secondary" onClick={() => onOpen(id)}>{m.editable ? "Cấu hình đầy đủ" : "Xem ánh xạ"}</Button>
        </div>
      )}
    </Card>
  );
}

function errorFor(err: ApiError | null, k: string): string | null {
  return err?.fieldErrors?.[k] ?? null;
}

function AddSourceModal({ data, onClose, onCreated }: { data: SourcesData; onClose: () => void; onCreated: (id: string, needsMapping: boolean) => void }) {
  const toast = useToast();
  const { session } = useSession();
  const [type, setType] = React.useState(data.connector_types.find((t) => t.key === "erp_orders")?.key ?? data.connector_types[0]?.key ?? "");
  const def = data.connector_types.find((t) => t.key === type);
  const [name, setName] = React.useState("");
  const [cadence, setCadence] = React.useState(def?.default_cadence_minutes ?? 60);
  const [currency, setCurrency] = React.useState(session?.current?.tenant.currency ?? "VND");
  const [timezone, setTimezone] = React.useState(session?.current?.tenant.timezone ?? "Asia/Ho_Chi_Minh");
  const conns = data.connections.filter((c) => !def?.connection_provider || c.provider === def.connection_provider);
  const [conn, setConn] = React.useState("");
  React.useEffect(() => {
    setCadence(def?.default_cadence_minutes ?? 60);
    setConn("");
  }, [type, def?.default_cadence_minutes]);
  const create = useAction(async (key: string) => (await api.post<{ id: string; status: string; status_label: string; next_step: string }>("/data-sources", { connector_type: type, name, cadence_minutes: cadence, currency: currency.trim().toUpperCase(), timezone: timezone.trim(), connection_id: conn || null }, key)).data);
  const err = create.error;
  return (
    <Modal
      open
      onClose={onClose}
      title="Thêm kết nối dữ liệu"
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button
            variant="primary"
            loading={create.pending}
            disabledReason={name.trim().length < 2 ? "Nhập tên nguồn" : def?.needs_connection && !conn ? "Chọn kết nối nền tảng" : null}
            onClick={async () => {
              const r = await create.run();
              if (r) {
                toast.push({ tone: "success", title: `Đã thêm nguồn ${name}`, detail: r.status === "needs_mapping" ? "Tiếp theo: ánh xạ trường trước khi đồng bộ." : "Lịch đồng bộ sẽ tự chạy theo tần suất đã chọn." });
                onCreated(r.id, r.status === "needs_mapping");
              }
            }}
          >
            Thêm nguồn
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {err && !err.fieldErrors ? <Notice tone="danger">{err.message}</Notice> : null}
        <Field label="Loại nguồn" htmlFor="add-type" required error={errorFor(err, "connector_type")}>
          <Select id="add-type" value={type} onChange={(e) => setType(e.target.value)}>
            {data.connector_types.map((t) => <option key={t.key} value={t.key}>{t.label} · {t.data_label}</option>)}
          </Select>
        </Field>
        <Field label="Tên nguồn" htmlFor="add-name" required error={errorFor(err, "name")}>
          <Input id="add-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: ERP chi nhánh TP HCM" />
        </Field>
        {def?.needs_connection ? (
          <Field label="Kết nối nền tảng" htmlFor="add-conn" required error={errorFor(err, "connection_id")} hint="Chỉ kết nối đã uỷ quyền (khoẻ hoặc chỉ đọc). Không nhập token ở đây.">
            <Select id="add-conn" value={conn} onChange={(e) => setConn(e.target.value)}>
              <option value="">Chọn kết nối</option>
              {conns.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          </Field>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Tần suất" htmlFor="add-cad" required error={errorFor(err, "cadence_minutes")}>
            <Select id="add-cad" value={String(cadence)} onChange={(e) => setCadence(Number(e.target.value))}>
              {CADENCES.map((m) => <option key={m} value={m}>{cadenceLabel(m)}</option>)}
            </Select>
          </Field>
          <Field label="Tiền tệ" htmlFor="add-cur" required error={errorFor(err, "currency")}>
            <Input id="add-cur" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value)} />
          </Field>
          <Field label="Múi giờ" htmlFor="add-tz" required error={errorFor(err, "timezone")}>
            <Input id="add-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} />
          </Field>
        </div>
        <p className="text-xs text-muted">Tiền tệ và múi giờ bắt buộc để biên ngày và tổng tiền đúng. Secret của nguồn (nếu có) do quản trị đặt trong kho bí mật, không hiển thị trên giao diện.</p>
      </div>
    </Modal>
  );
}

function SyncModal({ items, initial, today, onClose, onQueued }: { items: SourceItem[]; initial: string; today: string; onClose: () => void; onQueued: () => void }) {
  const toast = useToast();
  const usable = items.filter((s) => !["disconnected", "needs_mapping"].includes(s.status));
  const [src, setSrc] = React.useState(initial && usable.some((s) => s.id === initial) ? initial : usable[0]?.id ?? "");
  const [start, setStart] = React.useState(addDays(today, -2));
  const [end, setEnd] = React.useState(today);
  const [reason, setReason] = React.useState("");
  const s = usable.find((x) => x.id === src);
  const run = useAction(async (key: string) => (await api.post<{ sync_job_id: string; window_start: string; window_end: string }>("/sync-jobs", { source_id: src, window_start: start, window_end: end, reason: reason.trim() || undefined }, key)).data);
  const err = run.error;
  return (
    <Modal
      open
      onClose={onClose}
      title="Đồng bộ lại nguồn"
      footer={
        <>
          <Button onClick={onClose}>Huỷ</Button>
          <Button
            variant="primary"
            icon={<RefreshCw className="h-4 w-4" />}
            loading={run.pending}
            disabledReason={!s ? "Chọn nguồn" : s.has_active_job ? "Nguồn đang có lần đồng bộ chờ chạy" : start > end ? "Ngày bắt đầu phải trước ngày kết thúc" : end > today ? "Không đồng bộ ngày tương lai" : null}
            onClick={async () => {
              const r = await run.run();
              if (r) {
                toast.push({ tone: "success", title: "Đã xếp hàng đồng bộ", detail: `${s!.name}: ${r.window_start} đến ${r.window_end}. Worker sẽ chạy, kết quả hiện ở lịch sử.` });
                onQueued();
              }
            }}
          >
            Xếp hàng đồng bộ
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {err && !err.fieldErrors ? <Notice tone="danger">{err.message}</Notice> : null}
        <Field label="Nguồn" htmlFor="sync-src" required>
          <Select id="sync-src" value={src} onChange={(e) => setSrc(e.target.value)}>
            {usable.map((x) => <option key={x.id} value={x.id}>{x.type_label} · {x.name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Từ ngày" htmlFor="sync-start" required error={errorFor(err, "window_start")}>
            <Input id="sync-start" type="date" value={start} max={today} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="Đến ngày" htmlFor="sync-end" required error={errorFor(err, "window_end")}>
            <Input id="sync-end" type="date" value={end} max={today} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <Field label="Lý do (tuỳ chọn)" htmlFor="sync-reason">
          <Input id="sync-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: nạp lại sau khi nền tảng sửa số liệu" />
        </Field>
        <p className="text-xs text-muted">Đồng bộ ghi đè theo khoá tự nhiên nên chạy lại không cộng trùng. Job trả thành công, một phần hoặc thất bại kèm số bản ghi nhận và loại.</p>
      </div>
    </Modal>
  );
}

function WebhookModal({ items, onClose }: { items: SourceItem[]; onClose: () => void }) {
  const [src, setSrc] = React.useState(items[0]?.id ?? "");
  const newEvent = () => `form_evt_test_${Date.now().toString(36)}`;
  const [eventId, setEventId] = React.useState(newEvent);
  const [log, setLog] = React.useState<{ receipt_id: string; event_id: string; duplicate: boolean; receipts_for_event: number; records_for_event: number; received_at: string }[]>([]);
  const send = useAction(async (key: string, ev: string) => (await api.post<{ receipt_id: string; event_id: string; duplicate: boolean; receipts_for_event: number; records_for_event: number; received_at: string }>(`/data-sources/${src}/webhook-test`, { event_id: ev }, key)).data);
  const fire = async (ev: string) => {
    const r = await send.run(ev);
    if (r) setLog((l) => [r, ...l].slice(0, 10));
  };
  const last = log[0];
  return (
    <Modal
      open
      onClose={onClose}
      title="Kiểm tra webhook"
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Đóng</Button>
          <Button icon={<RefreshCw className="h-4 w-4" />} loading={send.pending} disabledReason={last ? null : "Gửi một sự kiện trước"} onClick={() => fire(last!.event_id)}>Gửi lại cùng event id</Button>
          <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={send.pending} disabledReason={!src ? "Chọn nguồn webhook" : /^[\w.:-]{3,100}$/.test(eventId) ? null : "Event id 3-100 ký tự chữ, số, . _ : -"} onClick={() => fire(eventId)}>Gửi sự kiện thử</Button>
        </>
      }
    >
      <div className="space-y-3">
        {send.error ? <Notice tone="danger">{send.error.message}</Notice> : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Nguồn webhook" htmlFor="wh-src" required>
            <Select id="wh-src" value={src} onChange={(e) => setSrc(e.target.value)}>
              {items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Event id" htmlFor="wh-ev" required hint="Event id ổn định: nền tảng gửi lại cùng id khi retry.">
            <div className="flex gap-2">
              <Input id="wh-ev" value={eventId} onChange={(e) => setEventId(e.target.value)} />
              <Button size="md" variant="ghost" aria-label="Tạo event id mới" title="Tạo event id mới" icon={<Shuffle className="h-4 w-4" />} onClick={() => setEventId(newEvent())} />
            </div>
          </Field>
        </div>
        <Notice tone="info">Sự kiện thử đi qua đúng đường nhận webhook: ghi biên nhận cho mỗi lần gửi, khử trùng theo nguồn và event id. Gửi lại cùng event id không tạo thêm bản ghi nghiệp vụ.</Notice>
        {log.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {log.map((r) => (
              <li key={r.receipt_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  <span className="font-mono text-xs">{r.event_id}</span>
                  <span className="block text-[11px] text-muted">{dateTime(r.received_at)} · biên nhận {r.receipt_id}</span>
                </span>
                <span className="flex items-center gap-2 text-xs">
                  {r.duplicate ? <StatusBadge tone="neutral">Trùng, đã bỏ qua</StatusBadge> : <StatusBadge tone="success">Tạo 1 bản ghi</StatusBadge>}
                  <span className="text-muted">{r.receipts_for_event} biên nhận · {r.records_for_event} bản ghi</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Chưa gửi sự kiện nào trong phiên này.</p>
        )}
      </div>
    </Modal>
  );
}

interface Row { source_field: string; target_field: string }

function MappingDrawer({ sourceId, onClose, onSaved }: { sourceId: string | null; onClose: () => void; onSaved: () => void }) {
  const d = useApi<SourceDetail>(sourceId ? `/data-sources/${sourceId}` : null);
  const [rows, setRows] = React.useState<Row[]>([]);
  const [eventId, setEventId] = React.useState("");
  const m = d.data?.mapping;
  React.useEffect(() => {
    if (!m) return;
    setRows(m.rows.length ? m.rows.map((r) => ({ source_field: r.source_field, target_field: r.target_field })) : m.target_fields.filter((t) => t.required).map((t) => ({ source_field: "", target_field: t.key })));
    setEventId(m.event_id_field ?? "");
  }, [m]);
  const save = useAction(async (key: string) => (await api.patch<{ mapping_version: number }>(`/data-sources/${sourceId}/mapping`, { version: d.data!.version, fields: rows.filter((r) => r.source_field && r.target_field), event_id_field: eventId || null }, key)).data);
  const fe = save.error?.fieldErrors ?? {};
  const canManage = Boolean(d.data?.can_manage);
  const typeOf = (list: { key: string; type: string }[] | undefined, k: string) => list?.find((x) => x.key === k)?.type ?? null;
  const missing = m ? m.target_fields.filter((t) => t.required && !rows.some((r) => r.target_field === t.key && r.source_field)).map((t) => t.key) : [];
  const evDef = m?.source_fields.find((s) => s.key === eventId);
  return (
    <Drawer
      open={Boolean(sourceId)}
      onClose={onClose}
      width={680}
      title={d.data ? `Ánh xạ trường · ${d.data.name}` : "Ánh xạ trường"}
      footer={
        m?.editable ? (
          <>
            <Button onClick={onClose}>Đóng</Button>
            <Button
              variant="primary"
              loading={save.pending}
              disabledReason={!canManage ? "Bạn không có quyền quản lý nguồn dữ liệu" : missing.length ? `Thiếu trường bắt buộc: ${missing.join(", ")}` : null}
              onClick={async () => {
                const r = await save.run();
                if (r) {
                  onSaved();
                  d.reload();
                }
              }}
            >
              Lưu ánh xạ (v{(m.mapping_version ?? 0) + 1})
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Đóng</Button>
        )
      }
    >
      {d.error ? (
        <ErrorState message={d.error.message} code={d.error.code} requestId={d.error.requestId} onRetry={d.reload} />
      ) : !m ? (
        <LoadingBlock rows={8} />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted">{d.data!.type_label} → Kho dữ liệu TAKI · phiên bản hiện tại v{m.mapping_version}{m.from_default ? " (mặc định của loại nguồn)" : ""}</p>
          {!m.editable ? <Notice tone="info">{m.editable_reason}</Notice> : null}
          {save.error && !save.error.fieldErrors ? <Notice tone="danger">{save.error.message}</Notice> : null}
          {save.error?.fieldErrors ? <Notice tone="danger" title="Ánh xạ chưa hợp lệ">{Object.values(save.error.fieldErrors).join(". ")}</Notice> : null}
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="bg-table-head text-left text-navy">
                <tr>
                  <th className="px-3 py-2 font-semibold">Trường nguồn</th>
                  <th className="px-1 py-2" aria-hidden />
                  <th className="px-3 py-2 font-semibold">Trường đích (kho)</th>
                  <th className="px-3 py-2 font-semibold">Kiểu</th>
                  {m.editable ? <th className="px-2 py-2"><span className="sr-only">Xoá</span></th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const st = typeOf(m.source_fields, r.source_field);
                  const tt = typeOf(m.target_fields, r.target_field);
                  const ok = st && tt ? (FIELD_COMPAT[st] ?? []).includes(tt) : null;
                  const err = fe[`fields.${i}.source_field`] ?? fe[`fields.${i}.target_field`];
                  return (
                    <tr key={i} className="border-t border-border align-top">
                      <td className="px-3 py-2">
                        {m.editable ? (
                          <Select aria-label={`Trường nguồn dòng ${i + 1}`} className="h-9" value={r.source_field} onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, source_field: e.target.value } : y)))}>
                            <option value="">Chọn trường</option>
                            {m.source_fields.map((s) => <option key={s.key} value={s.key}>{s.key} ({FIELD_TYPE_LABEL[s.type] ?? s.type}){s.pii ? " · dữ liệu cá nhân" : ""}</option>)}
                          </Select>
                        ) : (
                          <span className="font-mono">{r.source_field}</span>
                        )}
                      </td>
                      <td className="px-1 py-3 text-muted"><ArrowRight className="h-4 w-4" aria-hidden /></td>
                      <td className="px-3 py-2">
                        {m.editable ? (
                          <Select aria-label={`Trường đích dòng ${i + 1}`} className="h-9" value={r.target_field} onChange={(e) => setRows((x) => x.map((y, j) => (j === i ? { ...y, target_field: e.target.value } : y)))}>
                            <option value="">Chọn trường</option>
                            {m.target_fields.map((t) => <option key={t.key} value={t.key}>{t.key}{t.required ? " *" : ""} ({FIELD_TYPE_LABEL[t.type] ?? t.type})</option>)}
                          </Select>
                        ) : (
                          <span className="font-mono">{r.target_field}</span>
                        )}
                        {err ? <p className="mt-1 text-xs text-danger" role="alert">{err}</p> : null}
                      </td>
                      <td className="px-3 py-3 text-xs">
                        {ok === null ? <span className="text-muted">N/A</span> : ok ? <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="h-4 w-4" aria-hidden />Tương thích</span> : <span className="inline-flex items-center gap-1 text-danger"><XCircle className="h-4 w-4" aria-hidden />{FIELD_TYPE_LABEL[st!]} → {FIELD_TYPE_LABEL[tt!]}</span>}
                      </td>
                      {m.editable ? (
                        <td className="px-2 py-2">
                          <Button size="sm" variant="ghost" aria-label={`Xoá dòng ${i + 1}`} icon={<Trash2 className="h-4 w-4" />} onClick={() => setRows((x) => x.filter((_, j) => j !== i))} />
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {m.editable ? (
            <>
              <Button size="sm" icon={<Plus className="h-4 w-4" />} disabledReason={rows.length >= 50 ? "Tối đa 50 trường" : null} onClick={() => setRows((x) => [...x, { source_field: "", target_field: "" }])}>Thêm dòng</Button>
              <Field label="Trường event id (khử trùng khi nguồn gửi lại)" htmlFor="map-ev" required error={fe.event_id_field ?? null} hint={evDef ? (evDef.stable ? "Ổn định giữa các lần gửi lại" : evDef.note ?? "Không ổn định: không dùng làm event id") : "Chọn trường mà nguồn giữ nguyên khi gửi lại"}>
                <Select id="map-ev" value={eventId} onChange={(e) => setEventId(e.target.value)}>
                  <option value="">Chọn trường</option>
                  {m.source_fields.map((s) => <option key={s.key} value={s.key}>{s.key}{s.stable ? " (ổn định)" : ""}</option>)}
                </Select>
              </Field>
              {missing.length ? <Notice tone="warning">Thiếu trường đích bắt buộc: {missing.join(", ")}</Notice> : null}
              {fe.required ? <Notice tone="danger">{fe.required}</Notice> : null}
            </>
          ) : null}
          {Object.keys(m.constants).length ? <p className="text-xs text-muted">Hằng số: {Object.entries(m.constants).map(([k, v]) => `${k} = ${v}`).join(", ")}</p> : null}
        </div>
      )}
    </Drawer>
  );
}

function FullHistoryDrawer({ open, items, onClose }: { open: boolean; items: SourceItem[]; onClose: () => void }) {
  const [src, setSrc] = React.useState("");
  const [state, setState] = React.useState("");
  const q = new URLSearchParams({ limit: "50", ...(src ? { source_id: src } : {}), ...(state ? { state } : {}) }).toString();
  const d = useApi<{ items: SyncJob[] }>(open ? `/sync-jobs?${q}` : null);
  return (
    <Drawer open={open} onClose={onClose} width={760} title="Lịch sử đồng bộ">
      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Nguồn" htmlFor="hist-src">
          <Select id="hist-src" value={src} onChange={(e) => setSrc(e.target.value)}>
            <option value="">Tất cả nguồn</option>
            {items.map((s) => <option key={s.id} value={s.id}>{s.type_label} · {s.name}</option>)}
          </Select>
        </Field>
        <Field label="Trạng thái" htmlFor="hist-state">
          <Select id="hist-state" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Tất cả</option>
            <option value="success">Thành công</option>
            <option value="partial">Một phần</option>
            <option value="failed">Thất bại</option>
            <option value="queued">Chờ chạy</option>
          </Select>
        </Field>
      </div>
      {d.error ? <ErrorState message={d.error.message} code={d.error.code} requestId={d.error.requestId} onRetry={d.reload} /> : !d.data ? <LoadingBlock rows={6} /> : <SyncJobTable jobs={d.data.items} />}
    </Drawer>
  );
}
