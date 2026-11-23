"use client";
/**
 * S11 Tổng quan chấm công: mẫu số là người được phân ca; các nhóm đếm rời nhau; thiết bị mất kết nối → "chưa đủ nguồn",
 * không tô thành vắng mặt; đồng bộ tạo job 202 và theo dõi trạng thái riêng (không spinner toàn màn).
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Building2, CalendarDays, CircleAlert, Filter, Info, Layers, Plane, RefreshCw, Server, UserCheck } from "lucide-react";
import { Button, Card, DataTable, Drawer, EmptyState, Field, Input, Modal, Notice, Select, StateBadge, StatusBadge, cn, type Column } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { StatTile } from "@/components/common";
import { api, newIdempotencyKey, qs, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date as fmtDate, dateTime, timeOf } from "@/lib/format";
import { WEEKDAY_SHORT, fieldErr, useJobPoll } from "./g2-shared";

interface Counts { scheduled_count: number; present_count: number; late_count: number; approved_leave_count: number; trip_count: number; not_started_count: number; source_incomplete_count: number; unresolved_count: number; absent_count: number | null }
interface PersonRow { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; location_name: string | null; shift_code: string; shift_start: string; category: string; note: string | null; source_devices: string[] }
interface DeviceRow { id: string; name: string; kind: string; location_name: string | null; connector_id: string | null; status: string; effective_status: string; last_heartbeat_at: string | null; event_watermark: string | null; heartbeat_overdue_minutes: number | null; clock_drift_sec: number; direction_mode: string; biometric_enabled: boolean; affected_people: number }
interface ConnectorRow { id: string; name: string; status: string; verified: boolean; replay: boolean; push_webhook: boolean; last_sync_at: string | null; checkpoint: string | null }
interface SyncRun { id: string; connector_id: string; status: string; new_count: number; duplicate_count: number; error: string | null; created_at: string; finished_at: string | null }
interface Summary {
  date: string; is_today: boolean; counts: Counts; sync_state: string; last_sync_at: string | null;
  by_location: (Counts & { location_id: string; name: string })[];
  heatmap: { date: string; weekday: number; cells: { location_id: string; present: number; scheduled: number; evaluable: number; source_incomplete: number; ratio: string | null; partial: boolean }[] }[];
  open_exceptions: number; people: PersonRow[]; late: { employee_code: string; full_name: string; shift_start: string; first_event_at: string; late_minutes: number }[];
  devices: DeviceRow[]; connectors: ConnectorRow[]; sync_runs: SyncRun[]; definitions: Record<string, string>;
}

const CAT: Record<string, { label: string; tone: "warning" | "danger" | "neutral" | "pending" }> = {
  source_incomplete: { label: "Chưa đủ nguồn (thiết bị)", tone: "warning" },
  unresolved: { label: "Chưa có log, cần kiểm tra", tone: "danger" },
  not_started: { label: "Chưa đến giờ vào ca", tone: "neutral" }
};

function heatClass(ratio: string | null, partial: boolean): string {
  if (ratio === null) return "bg-subtle text-muted";
  const r = Number(ratio);
  const base = r >= 0.95 ? "bg-success text-white" : r >= 0.9 ? "bg-success/70 text-white" : r >= 0.8 ? "bg-success/35 text-navy" : "bg-success-soft text-navy";
  return cn(base, partial && "ring-2 ring-warning ring-inset");
}

function SyncDialog({ open, onClose, connectors, devices, onFinished }: { open: boolean; onClose: () => void; connectors: ConnectorRow[]; devices: DeviceRow[]; onFinished: () => void }) {
  const usable = connectors.filter((c) => c.replay);
  const [conn, setConn] = React.useState(usable[0]?.id ?? "");
  const [device, setDevice] = React.useState("");
  const [overlap, setOverlap] = React.useState("30");
  const [jobId, setJobId] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [pending, setPending] = React.useState(false);
  const job = useJobPoll(jobId, () => onFinished());
  React.useEffect(() => { if (open) { setJobId(null); setErr(null); setDevice(""); setConn(usable[0]?.id ?? ""); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = async () => {
    setPending(true);
    setErr(null);
    try {
      const r = await api.post<{ job_id: string; deduplicated: boolean }>("/device-syncs", { connector_id: conn, device_id: device || null, overlap_minutes: Number(overlap) }, newIdempotencyKey("sync"));
      setJobId(r.data.job_id);
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  const res = job?.result as { status?: string; new?: number; duplicates?: number; unmapped?: number; error?: string | null } | null;
  return (
    <Modal open={open} onClose={onClose} title="Đồng bộ thiết bị chấm công" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} loading={pending || Boolean(jobId && !job?.done)} disabledReason={!conn ? "Không có kết nối hỗ trợ phát lại" : jobId && !job?.done ? "Đang xử lý lượt đồng bộ" : null} onClick={() => void start()}>{jobId && job?.done ? "Đồng bộ lại" : "Bắt đầu đồng bộ"}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-muted">Phát lại từ checkpoint có chồng lấn (overlap) để không mất log; log trùng được loại theo mã nguồn, không ghi hai lần.</p>
        <Field label="Kết nối" htmlFor="sy-conn" required error={fieldErr(err, "connector_id")}>
          <Select id="sy-conn" value={conn} onChange={(e) => { setConn(e.target.value); setDevice(""); }}>
            {usable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Thiết bị (để trống = tất cả thiết bị của kết nối)" htmlFor="sy-dev" error={fieldErr(err, "device_id")}>
          <Select id="sy-dev" value={device} onChange={(e) => setDevice(e.target.value)}>
            <option value="">Tất cả</option>
            {devices.filter((d) => d.connector_id === conn && d.kind !== "mobile").map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </Field>
        <Field label="Chồng lấn (phút)" htmlFor="sy-ov" hint="0-240 phút; mặc định 30" error={fieldErr(err, "overlap_minutes")}><Input id="sy-ov" type="number" min={0} max={240} value={overlap} onChange={(e) => setOverlap(e.target.value)} /></Field>
        {err ? <Notice tone="danger" title={err.message}>Mã {err.code}{err.requestId ? ` · Yêu cầu ${err.requestId}` : ""}</Notice> : null}
        {jobId ? (
          <div className="rounded-md border border-border p-3 text-sm" aria-live="polite">
            {!job || !job.done ? <p className="flex items-center gap-2 text-navy"><RefreshCw className="h-4 w-4 animate-spin" aria-hidden />Đang xử lý (job {jobId.slice(-6)}), chưa có kết quả</p> : job.state === "done" ? (
              <p className="text-success">Hoàn tất: {res?.new ?? 0} log mới, {res?.duplicates ?? 0} log trùng được bỏ qua{res?.unmapped ? `, ${res.unmapped} chưa ánh xạ` : ""}.{res?.status === "partial" ? ` Một số thiết bị chưa phản hồi: ${res.error ?? ""}` : ""}</p>
            ) : (
              <p className="text-danger">Không hoàn tất ({job.state === "blocked" ? "bị chặn" : job.state}): {job.error ?? "Thiết bị chưa phản hồi"}. Dữ liệu vẫn được đánh dấu một phần.</p>
            )}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

const peopleCols: Column<PersonRow>[] = [
  { key: "employee_code", header: "Nhân viên", sticky: true, cell: (r) => <span><b className="text-navy">{r.full_name}</b><span className="block text-xs text-muted">{r.employee_code} · {r.unit_name ?? ""}</span></span> },
  { key: "shift", header: "Ca", cell: (r) => `${r.shift_code} ${r.shift_start}` },
  { key: "location", header: "Chi nhánh", cell: (r) => r.location_name ?? "N/A" },
  { key: "category", header: "Tình trạng", cell: (r) => <StatusBadge tone={CAT[r.category]?.tone ?? "neutral"}>{CAT[r.category]?.label ?? r.category}</StatusBadge> },
  { key: "note", header: "Ghi chú", cell: (r) => <span className="text-xs text-muted">{r.note}</span> }
];

export function AttendanceOverview() {
  const { can, canAny } = useSession();
  const [f, setF] = useUrlState({ date: "", shift: "", unit: "" });
  const state = useApi<Summary>(`/attendance-summary${qs({ date: f.date || null, shift_code: f.shift || null, unit_id: f.unit || null })}`);
  const ref = useApi<{ shifts: { code: string; name: string }[]; units: { id: string; name: string }[]; today: string }>("/reference");
  const [missing, setMissing] = React.useState(false);
  const [sync, setSync] = React.useState(false);
  const [filters, setFilters] = React.useState(false);
  const canSync = canAny("time.ingest", "time.close");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex items-center gap-2 text-sm text-muted"><CalendarDays className="h-4 w-4" aria-hidden /><span className="sr-only">Ngày</span>
          <Input type="date" aria-label="Chọn ngày" className="w-44" value={f.date || ref.data?.today || ""} max={ref.data?.today} onChange={(e) => setF({ date: e.target.value || null })} />
        </label>
        <Button variant="secondary" icon={<Filter className="h-4 w-4" />} aria-expanded={filters} onClick={() => setFilters((x) => !x)}>Lọc ca{f.shift || f.unit ? " (đang lọc)" : ""}</Button>
        <Button variant="secondary" icon={<Layers className="h-4 w-4" />} onClick={() => setMissing(true)} disabledReason={state.data && state.data.people.filter((p) => p.category !== "not_started").length === 0 ? "Không có người thiếu log trong phạm vi" : null}>Mở thiếu log</Button>
        <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setSync(true)} disabledReason={canSync ? (state.data?.connectors.some((c) => c.replay) ? null : "Chưa có kết nối hỗ trợ phát lại") : "Bạn không có quyền đồng bộ thiết bị"}>Đồng bộ</Button>
      </div>
      {filters ? (
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-3">
          <Field label="Ca làm" htmlFor="at-shift"><Select id="at-shift" value={f.shift} onChange={(e) => setF({ shift: e.target.value || null })}><option value="">Tất cả ca</option>{(ref.data?.shifts ?? []).map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</Select></Field>
          <Field label="Đơn vị" htmlFor="at-unit"><Select id="at-unit" value={f.unit} onChange={(e) => setF({ unit: e.target.value || null })}><option value="">Toàn bộ phạm vi</option>{(ref.data?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
          <div className="flex items-end"><Button variant="ghost" onClick={() => setF({ shift: null, unit: null })}>Xoá bộ lọc</Button></div>
        </div>
      ) : null}
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => {
          const c = d.counts;
          const locs = d.by_location;
          const tot = d.by_location.reduce((a, x) => ({ s: a.s + x.scheduled_count, p: a.p + x.present_count, l: a.l + x.approved_leave_count + x.trip_count, i: a.i + x.source_incomplete_count, u: a.u + x.unresolved_count }), { s: 0, p: 0, l: 0, i: 0, u: 0 });
          const offline = d.devices.filter((x) => x.effective_status === "offline");
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                <StatTile label="Được phân ca" value={c.scheduled_count} hint="Mẫu số: số người được phân ca theo lịch đã công bố" icon={<CalendarDays className="h-5 w-5" />} />
                <StatTile label="Có mặt" value={c.present_count} tone="good" hint={`Đã có log hợp lệ theo ca${c.late_count ? `; ${c.late_count} người vào muộn` : ""}`} icon={<UserCheck className="h-5 w-5" />} />
                <StatTile label="Nghỉ có duyệt" value={c.approved_leave_count + c.trip_count} hint={`Nghỉ phép/ca được duyệt${c.trip_count ? `; ${c.trip_count} công tác` : ""}`} icon={<Plane className="h-5 w-5" />} />
                <StatTile label="Chưa đủ nguồn" value={c.source_incomplete_count} tone={c.source_incomplete_count ? "warn" : "neutral"} hint="Thiết bị chưa gửi đủ dữ liệu; không phải vắng" icon={<Server className="h-5 w-5" />} />
                <StatTile label="Chưa xử lý" value={c.unresolved_count} tone={c.unresolved_count ? "bad" : "neutral"} hint={`Thiếu log, cần kiểm tra${c.not_started_count ? `; ${c.not_started_count} chưa đến giờ ca` : ""}`} icon={<CircleAlert className="h-5 w-5" />} />
              </div>
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 shadow-card">
                <Server className="h-5 w-5 text-primary" aria-hidden />
                <span className="font-bold text-navy">Tình trạng thiết bị</span>
                {d.sync_state === "partial" ? <StatusBadge tone="warning">Đồng bộ một phần</StatusBadge> : <StatusBadge tone="success">Đủ dữ liệu</StatusBadge>}
                <span className="text-sm text-muted">Lần đồng bộ cuối: <b className="text-navy">{d.last_sync_at ? timeOf(d.last_sync_at) : "chưa có"}</b></span>
                {offline.length ? <span className="rounded-full bg-subtle px-3 py-1 text-xs text-navy">{offline.map((x) => x.name).join(", ")} chưa gửi đủ dữ liệu</span> : null}
                <span className="ml-auto"><Button size="sm" variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setSync(true)} disabledReason={canSync ? null : "Bạn không có quyền đồng bộ thiết bị"}>Đồng bộ</Button></span>
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title={`Công theo chi nhánh (${fmtDate(d.date)})`} icon={<Building2 className="h-5 w-5" />}>
                  {locs.length ? (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[520px] text-sm">
                        <caption className="sr-only">Số người theo chi nhánh</caption>
                        <thead className="bg-table-head"><tr>{["Chi nhánh", "Được phân ca", "Có mặt", "Nghỉ có duyệt", "Chưa đủ nguồn", "Chưa xử lý"].map((h, i) => <th key={h} scope="col" className={cn("px-3 py-2 font-semibold text-navy", i ? "text-right" : "text-left")}>{h}</th>)}</tr></thead>
                        <tbody>
                          {locs.map((x) => <tr key={x.location_id} className="border-t border-border"><td className="px-3 py-2">{x.name}</td><td className="px-3 py-2 text-right tabular-nums">{x.scheduled_count}</td><td className="px-3 py-2 text-right tabular-nums">{x.present_count}</td><td className="px-3 py-2 text-right tabular-nums">{x.approved_leave_count + x.trip_count}</td><td className="px-3 py-2 text-right tabular-nums">{x.source_incomplete_count}</td><td className="px-3 py-2 text-right tabular-nums">{x.unresolved_count}</td></tr>)}
                          <tr className="border-t border-border bg-primary-soft font-bold text-navy"><td className="px-3 py-2">Tổng cộng</td><td className="px-3 py-2 text-right">{tot.s}</td><td className="px-3 py-2 text-right">{tot.p}</td><td className="px-3 py-2 text-right">{tot.l}</td><td className="px-3 py-2 text-right">{tot.i}</td><td className="px-3 py-2 text-right">{tot.u}</td></tr>
                        </tbody>
                      </table>
                    </div>
                  ) : <EmptyState title="Không có người được phân ca trong phạm vi lọc" description="Kiểm tra lịch ca đã công bố ở màn Xếp ca." />}
                </Card>
                <Card title="Biểu đồ công theo ngày" subtitle="Tỷ lệ có mặt trên số người cần có log và đủ nguồn (đã trừ nghỉ có duyệt, chưa đến giờ, chưa đủ nguồn)" icon={<CalendarDays className="h-5 w-5" />}>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[480px] text-sm">
                      <caption className="sr-only">Tỷ lệ có mặt theo chi nhánh và ngày trong tuần</caption>
                      <thead><tr><th scope="col" className="px-2 py-2 text-left">Chi nhánh</th>{d.heatmap.map((h) => <th key={h.date} scope="col" className={cn("px-2 py-2 text-center", h.date === d.date && "text-primary")}>{fmtDate(h.date).slice(0, 5)}<span className="block text-xs font-normal text-muted">{WEEKDAY_SHORT[h.weekday]}</span></th>)}</tr></thead>
                      <tbody>
                        {locs.map((l) => (
                          <tr key={l.location_id}>
                            <th scope="row" className="px-2 py-1.5 text-left font-medium">{l.name}</th>
                            {d.heatmap.map((h) => {
                              const cell = h.cells.find((x) => x.location_id === l.location_id);
                              return <td key={h.date} className="px-1 py-1"><span className={cn("block rounded-md px-1 py-2 text-center text-xs font-semibold", heatClass(cell?.ratio ?? null, Boolean(cell?.partial)))} title={cell ? `${cell.present}/${cell.evaluable} người có nguồn đủ${cell.partial ? ` · ${cell.source_incomplete} người chưa đủ nguồn, không tính vào tỷ lệ` : ""}` : "Không có ca"}>{cell?.ratio ? `${Math.round(Number(cell.ratio) * 100)}%` : cell?.partial ? "Thiếu nguồn" : "N/A"}{cell?.partial && cell?.ratio ? "*" : ""}</span></td>;
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-3 flex flex-wrap gap-3 text-xs text-muted">
                    <span className="inline-flex items-center gap-1"><span className="h-3 w-5 rounded bg-success" aria-hidden />≥ 95%</span>
                    <span className="inline-flex items-center gap-1"><span className="h-3 w-5 rounded bg-success/70" aria-hidden />90% - 94%</span>
                    <span className="inline-flex items-center gap-1"><span className="h-3 w-5 rounded bg-success/35" aria-hidden />80% - 89%</span>
                    <span className="inline-flex items-center gap-1"><span className="h-3 w-5 rounded bg-success-soft" aria-hidden />&lt; 80%</span>
                    <span>* hoặc "Thiếu nguồn": có người thuộc thiết bị chưa gửi đủ dữ liệu, không tính là vắng</span>
                  </p>
                </Card>
              </div>
              {c.unresolved_count + c.source_incomplete_count > 0 ? (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3">
                  <AlertTriangle className="h-6 w-6 text-danger" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-danger">Chưa đủ log, chưa kết luận vắng.</p>
                    <p className="text-sm text-text">Có {c.unresolved_count + c.source_incomplete_count} người chưa có log trong ngày {fmtDate(d.date)} ({c.source_incomplete_count} do thiết bị chưa gửi đủ dữ liệu). Kiểm tra thiết bị hoặc mở danh sách thiếu log để xử lý.</p>
                  </div>
                  <Button variant="secondary" icon={<Layers className="h-4 w-4" />} onClick={() => setMissing(true)}>Mở thiếu log</Button>
                </div>
              ) : null}
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
                <Card title="Thiết bị và kết nối" icon={<Server className="h-5 w-5" />}>
                  <DataTable<DeviceRow> rows={d.devices} rowKey={(r) => r.id} columns={[
                    { key: "name", header: "Thiết bị", cell: (r) => <span><b className="text-navy">{r.name}</b><span className="block text-xs text-muted">{r.location_name ?? "Di động"} · {r.direction_mode === "unknown" ? "không có hướng vào/ra" : "có hướng vào/ra"}</span></span> },
                    { key: "status", header: "Trạng thái", cell: (r) => <StateBadge state={r.effective_status} /> },
                    { key: "hb", header: "Tín hiệu cuối", cell: (r) => (r.kind === "mobile" ? "Theo từng lần chấm" : r.last_heartbeat_at ? `${dateTime(r.last_heartbeat_at)}${r.heartbeat_overdue_minutes && r.heartbeat_overdue_minutes > 30 ? ` (${r.heartbeat_overdue_minutes} phút trước)` : ""}` : "N/A") },
                    { key: "drift", header: "Lệch giờ", cell: (r) => (r.clock_drift_sec ? <StatusBadge tone="warning">{r.clock_drift_sec > 0 ? "+" : ""}{r.clock_drift_sec} giây</StatusBadge> : "0") },
                    { key: "affected", header: "Người bị ảnh hưởng", align: "right", cell: (r) => r.affected_people }
                  ]} mobileCard={(r) => <div className="text-sm"><div className="flex justify-between gap-2"><b>{r.name}</b><StateBadge state={r.effective_status} /></div><p className="text-xs text-muted">Tín hiệu cuối {r.last_heartbeat_at ? dateTime(r.last_heartbeat_at) : "N/A"} · ảnh hưởng {r.affected_people} người</p></div>} />
                  <p className="mt-2 text-xs text-muted">Sinh trắc học: tắt ở mọi thiết bị. Lệch giờ được xử lý bằng mô hình hiệu chỉnh có phiên bản ở <Link href="/attendance/events" className="text-primary hover:underline">Nhật ký chấm công gốc</Link>.</p>
                </Card>
                <Card title="Lượt đồng bộ gần đây" icon={<RefreshCw className="h-5 w-5" />}>
                  {d.sync_runs.length ? (
                    <ul className="space-y-2 text-sm">
                      {d.sync_runs.map((r) => (
                        <li key={r.id} className="rounded-md border border-border p-2">
                          <div className="flex justify-between gap-2"><span className="font-semibold text-navy">{d.connectors.find((c) => c.id === r.connector_id)?.name ?? r.connector_id}</span><StateBadge state={r.status === "failed" ? "failed" : r.status} /></div>
                          <p className="text-xs text-muted">{dateTime(r.created_at)} · {r.new_count} mới, {r.duplicate_count} trùng{r.error ? ` · ${r.error}` : ""}</p>
                        </li>
                      ))}
                    </ul>
                  ) : <EmptyState title="Chưa có lượt đồng bộ" />}
                </Card>
              </div>
              <div className="flex items-start gap-2 rounded-lg border border-border bg-surface px-4 py-3 text-sm"><Info className="mt-0.5 h-4 w-4 text-muted" aria-hidden /><p><b>Lưu ý nghiệp vụ:</b> Chưa có log không đồng nghĩa vắng mặt; mẫu số là người được phân ca. {d.definitions.absent}.</p></div>
              <Drawer open={missing} onClose={() => setMissing(false)} title={`Người chưa có log (${fmtDate(d.date)})`} width={720}>
                <div className="space-y-3">
                  <Notice tone="warning">Danh sách để kiểm tra, không phải kết luận vắng mặt. Người thuộc thiết bị mất kết nối được đánh dấu "chưa đủ nguồn".</Notice>
                  <DataTable<PersonRow> rows={d.people} rowKey={(r) => r.employment_id} columns={peopleCols} empty={<EmptyState title="Không có ai thiếu log" />} mobileCard={(r) => <div className="text-sm"><b>{r.full_name}</b> <span className="text-xs text-muted">{r.employee_code}</span><div className="mt-1"><StatusBadge tone={CAT[r.category]?.tone ?? "neutral"}>{CAT[r.category]?.label ?? r.category}</StatusBadge></div><p className="text-xs text-muted">{r.note}</p></div>} />
                  {can("time.review") ? <Link href={`/attendance/exceptions${qs({ date: d.date })}`} className="inline-block text-sm font-semibold text-primary hover:underline">Mở danh sách ngoại lệ công để xử lý ({d.open_exceptions} ngoại lệ đang mở)</Link> : null}
                </div>
              </Drawer>
              <SyncDialog open={sync} onClose={() => setSync(false)} connectors={d.connectors} devices={d.devices} onFinished={state.reload} />
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
