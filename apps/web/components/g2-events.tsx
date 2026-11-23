"use client";
/**
 * S12 Nhật ký chấm công gốc: bảng log bất biến (giờ thiết bị khác giờ hệ thống nhận), lọc theo nguồn/thiết bị/hướng/cờ,
 * chi tiết chỉ đọc với payload đã che, lệch giờ hiển thị giờ gốc + mô hình hiệu chỉnh có phiên bản, chuỗi xử lý,
 * đối soát log về muộn. Không có nút sửa/xoá log gốc.
 */
import * as React from "react";
import Link from "next/link";
import { Clock3, Code2, FileText, Filter, GitBranch, List, Lock, PencilOff, RefreshCw, Smartphone, Server } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, KeyValue, Modal, Notice, SegmentedControl, Select, StateBadge, StatusBadge, Textarea, useToast, cn, type Column } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { api, newIdempotencyKey, qs, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date as fmtDate, dateTime } from "@/lib/format";
import { DirectionBadge, GeofenceBadge, ProofBadge, fieldErr, shortId } from "./g2-shared";

interface EventItem {
  id: string; employment_id: string | null; employee_code: string | null; full_name: string | null; direction: string; occurred_at: string; received_at: string; delay_seconds: number; late: boolean;
  source: string; device_id: string | null; device_name: string | null; connector_id: string | null; device_event_id: string | null; accuracy_m: number | null; geofence_result: string | null; proof_state: string | null;
  status: string; reject_reason: string | null; batch_id: string | null; correction_id: string | null; possible_duplicate: boolean;
  drift: { model_id: string; version: number; status: string; drift_seconds: number; corrected_occurred_at: string | null } | null;
}
interface EventsData { from: string; to: string; basis: string; summary: { total: number; by_source: Record<string, number>; possible_duplicates: number; late: number; unmapped: number }; items: EventItem[]; devices: { id: string; name: string; kind: string; clock_drift_sec: number; status: string }[] }
interface ModelBrief { id: string; version: number; drift_seconds: number; evidence: string; valid_from: string }
interface EventDetail extends EventItem {
  timezone: string; source_hash: string; masked_payload: Record<string, string | null>;
  device: { id: string; name: string; kind: string; clock_drift_sec: number; direction_mode: string; timezone: string } | null;
  correction: { raw_occurred_at: string; raw_kept: boolean; approved_model: ModelBrief | null; proposed_model: ModelBrief | null; corrected_occurred_at: string | null; preview_corrected_at: string | null; note: string | null };
  proof: { proof_state: string; geofence_result: string; location_status: string; distance_m: number | null; accuracy_m: number | null; radius_m: number | null; accuracy_threshold_m: number; offline: boolean; client_claim_inside: boolean | null; review_reasons: string[] } | null;
  processing: { intervals: { id: string; business_date: string; start_at: string; end_at: string }[]; exceptions: { id: string; business_date: string; category: string; status: string; detail: string }[]; adjustments: { id: string; target_period: string; status: string; reason: string }[] };
  nearby: { id: string; occurred_at: string; direction: string; source: string; device_id: string | null }[];
  timeline: { at: string | null; title: string; state: string }[];
  editable: false; edit_disabled_reason: string;
}
interface Recs { items: { id: string; kind: string; device_id: string | null; window_from: string; window_to: string; status: string; stats: Record<string, number>; reason: string; created_by: string; created_at: string }[]; late_candidates: { event_id: string; employee_code: string | null; device_id: string | null; direction: string; occurred_at: string; received_at: string; period: string | null; period_status: string | null; after_lock: boolean; adjustment: { id: string; status: string; target_period: string } | null }[] }

const SOURCE_LABEL: Record<string, string> = { device: "Máy chấm công", mobile: "Di động", qr: "QR", csv: "Tệp CSV", correction: "Sửa công" };

function delayText(sec: number): string {
  if (sec < 60) return `${sec} giây`;
  if (sec < 3600) return `${Math.round(sec / 60)} phút`;
  if (sec < 86400) return `${Math.round(sec / 3600)} giờ`;
  return `${Math.round(sec / 86400)} ngày`;
}

function ReconcileDialog({ open, onClose, devices, defaults, onDone }: { open: boolean; onClose: () => void; devices: EventsData["devices"]; defaults: { from: string; to: string }; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ kind: "late_events", device_id: "", from: defaults.from, to: defaults.to, expected: "", reason: "" });
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [res, setRes] = React.useState<{ status: string; stats: Record<string, number> } | null>(null);
  const [pending, setPending] = React.useState(false);
  React.useEffect(() => { if (open) { setF({ kind: "late_events", device_id: "", from: defaults.from, to: defaults.to, expected: "", reason: "" }); setErr(null); setRes(null); } }, [open, defaults.from, defaults.to]);
  const submit = async () => {
    setPending(true);
    setErr(null);
    try {
      const r = await api.post<{ status: string; stats: Record<string, number> }>("/event-reconciliations", { kind: f.kind, device_id: f.device_id || null, from: f.from, to: f.to, expected_count: f.expected === "" ? null : Number(f.expected), reason: f.reason }, newIdempotencyKey("rec"));
      setRes(r.data);
      toast.push({ tone: "success", title: "Đã ghi phiên đối soát", detail: "Log gốc không bị thay đổi." });
      onDone();
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Đối soát log chấm công" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={pending} disabledReason={f.reason.trim().length < 5 ? "Nhập lý do tối thiểu 5 ký tự" : null} onClick={() => void submit()}>Ghi phiên đối soát</Button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Loại đối soát" htmlFor="rc-kind"><Select id="rc-kind" value={f.kind} onChange={(e) => setF((x) => ({ ...x, kind: e.target.value }))}><option value="late_events">Log về muộn</option><option value="device_window">Đếm log theo cửa sổ thiết bị</option></Select></Field>
          <Field label="Thiết bị" htmlFor="rc-dev"><Select id="rc-dev" value={f.device_id} onChange={(e) => setF((x) => ({ ...x, device_id: e.target.value }))}><option value="">Tất cả</option>{devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          <Field label="Từ ngày" htmlFor="rc-from" error={fieldErr(err, "from")}><Input id="rc-from" type="date" value={f.from} onChange={(e) => setF((x) => ({ ...x, from: e.target.value }))} /></Field>
          <Field label="Đến ngày" htmlFor="rc-to" error={fieldErr(err, "to")}><Input id="rc-to" type="date" value={f.to} onChange={(e) => setF((x) => ({ ...x, to: e.target.value }))} /></Field>
        </div>
        <Field label="Số log thiết bị báo (nếu có)" htmlFor="rc-exp" hint="Để trống nếu không có số đếm từ thiết bị" error={fieldErr(err, "expected_count")}><Input id="rc-exp" type="number" min={0} value={f.expected} onChange={(e) => setF((x) => ({ ...x, expected: e.target.value }))} /></Field>
        <Field label="Lý do" htmlFor="rc-reason" required error={fieldErr(err, "reason")}><Textarea id="rc-reason" rows={2} value={f.reason} onChange={(e) => setF((x) => ({ ...x, reason: e.target.value }))} /></Field>
        {err && !err.fieldErrors ? <Notice tone="danger" title={err.message}>Mã {err.code}</Notice> : null}
        {res ? (
          <Notice tone={res.status === "matched" || res.status === "reviewed" ? "success" : "warning"} title={`Kết quả: ${res.status === "matched" ? "khớp" : res.status === "mismatch" ? "lệch số đếm" : res.status === "needs_adjustment" ? "cần điều chỉnh hồi tố" : "đã rà soát"}`}>
            {res.stats.stored_count} log đã lưu, {res.stats.late_count} về muộn, {res.stats.after_lock_count} sau khoá kỳ ({res.stats.needs_adjustment} chưa có điều chỉnh), {res.stats.possible_duplicates} nghi trùng.
          </Notice>
        ) : null}
      </div>
    </Modal>
  );
}

function EventDetailPanel({ id, showPayload, onChanged }: { id: string; showPayload: boolean; onChanged: () => void }) {
  const toast = useToast();
  const { can } = useSession();
  const state = useApi<EventDetail>(`/attendance-events/${id}`);
  const [approve, setApprove] = React.useState<ModelBrief | null>(null);
  const [pending, setPending] = React.useState(false);
  const doApprove = async (reason: string) => {
    if (!approve) return;
    setPending(true);
    try {
      await api.post(`/clock-correction-models/${approve.id}/approve`, { expected_version: approve.version, reason }, newIdempotencyKey("ccm"));
      toast.push({ tone: "success", title: "Đã duyệt mô hình hiệu chỉnh", detail: "Giờ gốc giữ nguyên; giờ hiệu chỉnh hiển thị theo mô hình." });
      setApprove(null);
      state.reload();
      onChanged();
    } catch (e) {
      const err = e as ApiError;
      toast.push({ tone: "danger", title: err.message, detail: `Mã ${err.code}` });
    } finally {
      setPending(false);
    }
  };
  return (
    <ApiState state={state} skeletonRows={8}>
      {(e) => (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-bold text-navy"><FileText className="h-5 w-5 text-primary" aria-hidden />Chi tiết sự kiện (bất biến)</h2>
            <StatusBadge tone="success" icon={<Lock className="h-3.5 w-3.5" />}>Sự kiện gốc - Bất biến</StatusBadge>
          </div>
          <KeyValue items={[
            { label: "Mã sự kiện", value: <span className="font-mono text-xs">{shortId(e.id, 10)}</span> },
            { label: "Nhân viên", value: e.employee_code ? `${e.employee_code} ${e.full_name ?? ""}` : "Chưa ánh xạ" },
            { label: "Hướng", value: <DirectionBadge direction={e.direction} /> },
            { label: "Thời gian từ thiết bị", value: dateTime(e.occurred_at) },
            { label: "Thời gian hệ thống (đã nhận)", value: `${dateTime(e.received_at)}${e.delay_seconds > 59 ? ` (sau ${delayText(e.delay_seconds)})` : ""}` },
            { label: "Nguồn", value: `${SOURCE_LABEL[e.source] ?? e.source}${e.device ? ` · ${e.device.name}` : ""}` },
            { label: "Trùng lặp", value: e.possible_duplicate ? <StatusBadge tone="warning">Nghi trùng (cùng hướng trong 5 phút)</StatusBadge> : <StatusBadge tone="success">Không</StatusBadge> },
            { label: "Trạng thái", value: e.status === "accepted" ? <StatusBadge tone="success">Đã nhận</StatusBadge> : <StatusBadge tone="warning">{e.reject_reason ?? e.status}</StatusBadge> },
            { label: "Hash nguồn", value: <span className="break-all font-mono text-[11px]">{e.source_hash}</span> }
          ]} />
          {e.correction.approved_model || e.correction.proposed_model || (e.device?.clock_drift_sec ?? 0) !== 0 ? (
            <div className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
              <p className="flex items-center gap-2 font-bold text-warning"><Clock3 className="h-4 w-4" aria-hidden />Độ lệch đồng hồ thiết bị: {(e.correction.approved_model ?? e.correction.proposed_model)?.drift_seconds ?? e.device?.clock_drift_sec} giây</p>
              <p className="mt-1">Giờ gốc giữ nguyên: <b>{dateTime(e.correction.raw_occurred_at)}</b>{e.correction.corrected_occurred_at ? <> · Giờ hiệu chỉnh: <b>{dateTime(e.correction.corrected_occurred_at)}</b></> : e.correction.preview_corrected_at ? <> · Nếu duyệt mô hình: {dateTime(e.correction.preview_corrected_at)}</> : null}</p>
              {e.correction.approved_model ? <p className="text-xs text-muted">Mô hình v{e.correction.approved_model.version} đã duyệt · {e.correction.approved_model.evidence}</p> : null}
              {e.correction.proposed_model ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted">Mô hình v{e.correction.proposed_model.version} chờ duyệt · {e.correction.proposed_model.evidence}</span>
                  <Button size="sm" variant="secondary" disabledReason={can("time.close") ? null : "Cần quyền khoá/duyệt công"} onClick={() => setApprove(e.correction.proposed_model)}>Duyệt mô hình hiệu chỉnh</Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {e.proof ? (
            <div className="rounded-lg border border-border p-3 text-sm">
              <p className="mb-1 font-semibold text-navy">Bằng chứng chấm di động</p>
              <div className="flex flex-wrap gap-2"><GeofenceBadge result={e.proof.geofence_result} /><ProofBadge state={e.proof.proof_state} /></div>
              <p className="mt-1 text-xs text-muted">Sai số {e.proof.accuracy_m ?? "N/A"} m (ngưỡng {e.proof.accuracy_threshold_m} m) · khoảng cách {e.proof.distance_m ?? "N/A"} m / bán kính {e.proof.radius_m ?? "N/A"} m · máy chủ tự tính{e.proof.client_claim_inside !== null ? ` · ứng dụng tự báo ${e.proof.client_claim_inside ? "trong vùng" : "ngoài vùng"} (không dùng để kết luận)` : ""}</p>
              {e.proof.review_reasons.length ? <ul className="mt-1 list-disc pl-5 text-xs">{e.proof.review_reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
            </div>
          ) : null}
          {showPayload ? (
            <div className="rounded-lg border border-border bg-subtle p-3">
              <p className="mb-1 flex items-center gap-2 text-sm font-semibold text-navy"><Code2 className="h-4 w-4" aria-hidden />Payload đã che</p>
              <pre className="overflow-x-auto whitespace-pre-wrap text-[11px] text-navy">{JSON.stringify(e.masked_payload, null, 2)}</pre>
            </div>
          ) : null}
          <div>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-navy"><GitBranch className="h-4 w-4 text-primary" aria-hidden />Dòng thời gian xử lý</h3>
            <AuditTimeline items={e.timeline.map((t) => ({ at: t.at ? dateTime(t.at) : "", title: t.title, tone: t.state === "done" ? "success" : "pending" }))} />
            {e.processing.exceptions.length ? <p className="mt-2 text-xs">Ngoại lệ: {e.processing.exceptions.map((x) => `${x.category} (${x.status})`).join(", ")} · <Link href="/attendance/exceptions" className="text-primary hover:underline">Mở ngoại lệ</Link></p> : null}
            {e.processing.adjustments.length ? <p className="mt-1 text-xs">Điều chỉnh hồi tố: {e.processing.adjustments.map((x) => `${x.id} → kỳ ${x.target_period} (${x.status})`).join(", ")}</p> : null}
          </div>
          {e.nearby.length ? <p className="text-xs text-muted">Log gần thời điểm này của cùng người: {e.nearby.map((n) => `${dateTime(n.occurred_at)} ${n.direction === "in" ? "VÀO" : n.direction === "out" ? "RA" : "?"}`).join("; ")}</p> : null}
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
            <Button variant="secondary" icon={<PencilOff className="h-4 w-4" />} disabledReason={e.edit_disabled_reason}>Chỉnh sửa log gốc</Button>
            <p className="text-xs text-muted">Không thể chỉnh sửa log gốc. Nếu cần điều chỉnh, tạo <Link href="/attendance/exceptions" className="text-primary hover:underline">đề nghị sửa công</Link>.</p>
          </div>
          <ConfirmDialog open={Boolean(approve)} onClose={() => setApprove(null)} title="Duyệt mô hình hiệu chỉnh lệch giờ" description={`Áp dụng hiệu chỉnh ${approve?.drift_seconds ?? 0} giây cho thiết bị từ ${approve ? dateTime(approve.valid_from) : ""}. Log gốc không bị sửa; người đề xuất không tự duyệt.`} confirmLabel="Duyệt mô hình" requireReason loading={pending} onConfirm={(r) => void doApprove(r)} />
        </div>
      )}
    </ApiState>
  );
}

export function EventsLog() {
  const { session, canAny } = useSession();
  const today = (session?.now ?? new Date().toISOString()).slice(0, 10);
  const [f, setF] = useUrlState({ basis: "occurred", from: "", to: "", source: "", device: "", direction: "", flag: "", id: "" });
  // Từ khoá tìm người không đưa lên URL (tránh lộ tên trong lịch sử trình duyệt)
  const [q, setQ] = React.useState("");
  const [cursors, setCursors] = React.useState<string[]>([]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const [showFilters, setShowFilters] = React.useState(false);
  const [payload, setPayload] = React.useState(false);
  const [rec, setRec] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const path = `/attendance-events${qs({ basis: f.basis, from: f.from || null, to: f.to || null, source: f.source || null, device_id: f.device || null, direction: f.direction || null, flag: f.flag || null, q: q || null, cursor, limit: 50 })}`;
  const state = useApi<EventsData>(path);
  const recs = useApi<Recs>("/event-reconciliations");
  const upd = (p: Record<string, string | null>) => { setCursors([]); setF({ ...p, id: null }); };
  React.useEffect(() => { const t = setTimeout(() => { if (search !== q) { setQ(search); setCursors([]); setF({ id: null }); } }, 350); return () => clearTimeout(t); }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols: Column<EventItem>[] = [
    { key: "id", header: "Mã sự kiện", cell: (r) => <span className="font-mono text-xs">{shortId(r.id, 8)}</span> },
    { key: "emp", header: "Nhân viên", sticky: true, cell: (r) => <span><b className="text-navy">{r.employee_code ?? "Chưa ánh xạ"}</b><span className="block max-w-[140px] truncate text-xs text-muted">{r.full_name ?? ""}</span></span> },
    { key: "direction", header: "Hướng", cell: (r) => <DirectionBadge direction={r.direction} /> },
    { key: "occurred_at", header: <span>Thời gian sự kiện<span className="block text-[11px] font-normal">(từ thiết bị)</span></span>, cell: (r) => <span className="tabular-nums">{dateTime(r.occurred_at)}{r.drift ? <span className="block text-[11px] text-warning">lệch {r.drift.drift_seconds}s ({r.drift.status === "approved" ? "đã hiệu chỉnh" : "chờ duyệt"})</span> : null}</span> },
    { key: "received_at", header: <span>Thời gian hệ thống<span className="block text-[11px] font-normal">(đã nhận)</span></span>, cell: (r) => <span className="tabular-nums">{dateTime(r.received_at)}{r.late ? <span className="block text-[11px] text-warning">về muộn {delayText(r.delay_seconds)}</span> : null}</span> },
    { key: "source", header: "Nguồn", cell: (r) => <span className="inline-flex items-center gap-1">{r.source === "mobile" ? <Smartphone className="h-4 w-4" aria-hidden /> : <Server className="h-4 w-4" aria-hidden />}{SOURCE_LABEL[r.source] ?? r.source}</span> },
    { key: "device", header: "Thiết bị", cell: (r) => <span className="text-xs">{r.device_id ?? "N/A"}</span>, hideable: true },
    { key: "dup", header: "Trùng lặp", cell: (r) => (r.possible_duplicate ? <StatusBadge tone="warning">Nghi trùng</StatusBadge> : <StatusBadge tone="success" icon={false}>Không</StatusBadge>) }
  ];
  return (
    <div className="space-y-4">
      <Notice tone="info">Không sửa/xoá log gốc để làm đẹp bảng công; điều chỉnh là sự kiện mới có phê duyệt.</Notice>
      <div className="flex flex-wrap items-end gap-2">
        <Button variant="secondary" icon={<Filter className="h-4 w-4" />} aria-expanded={showFilters} onClick={() => setShowFilters((x) => !x)}>Lọc sự kiện</Button>
        <Button variant={payload ? "primary" : "secondary"} icon={<Code2 className="h-4 w-4" />} aria-pressed={payload} onClick={() => setPayload((x) => !x)} disabledReason={f.id ? null : "Chọn một sự kiện trong bảng trước"}>Xem payload đã che</Button>
        <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} onClick={() => setRec(true)} disabledReason={canAny("time.close", "time.ingest") ? null : "Cần quyền khoá công hoặc nhập log để ghi đối soát"}>Đối soát</Button>
        <div className="ml-auto"><SegmentedControl label="Lọc theo" value={f.basis as "occurred" | "received"} onChange={(v) => upd({ basis: v })} options={[{ key: "occurred", label: "Giờ thiết bị" }, { key: "received", label: "Giờ hệ thống nhận" }]} /></div>
      </div>
      {showFilters ? (
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Từ ngày" htmlFor="ev-from"><Input id="ev-from" type="date" max={today} value={f.from} onChange={(e) => upd({ from: e.target.value || null })} /></Field>
          <Field label="Đến ngày" htmlFor="ev-to"><Input id="ev-to" type="date" max={today} value={f.to} onChange={(e) => upd({ to: e.target.value || null })} /></Field>
          <Field label="Nguồn" htmlFor="ev-src"><Select id="ev-src" value={f.source} onChange={(e) => upd({ source: e.target.value || null })}><option value="">Tất cả</option>{Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Thiết bị" htmlFor="ev-dev"><Select id="ev-dev" value={f.device} onChange={(e) => upd({ device: e.target.value || null })}><option value="">Tất cả</option>{(state.data?.devices ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          <Field label="Hướng" htmlFor="ev-dir"><Select id="ev-dir" value={f.direction} onChange={(e) => upd({ direction: e.target.value || null })}><option value="">Tất cả</option><option value="in">Vào</option><option value="out">Ra</option><option value="unknown">Không rõ hướng</option></Select></Field>
          <Field label="Cờ" htmlFor="ev-flag"><Select id="ev-flag" value={f.flag} onChange={(e) => upd({ flag: e.target.value || null })}><option value="">Không lọc</option><option value="duplicate">Nghi trùng</option><option value="late">Về muộn</option><option value="drift">Lệch giờ thiết bị</option><option value="needs_review">Chờ xác minh vị trí</option><option value="unmapped">Chưa ánh xạ</option></Select></Field>
          <Field label="Mã hoặc tên nhân viên" htmlFor="ev-q"><Input id="ev-q" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
          <div className="flex items-end"><Button variant="ghost" onClick={() => { setSearch(""); setQ(""); upd({ from: null, to: null, source: null, device: null, direction: null, flag: null }); }}>Xoá bộ lọc</Button></div>
        </div>
      ) : null}
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <div className="grid grid-cols-1 gap-5 2xl:grid-cols-[minmax(0,1fr)_480px]">
        <Card title="Danh sách sự kiện gốc (raw log)" icon={<List className="h-5 w-5" />} subtitle={state.data ? `${fmtDate(state.data.from)} → ${fmtDate(state.data.to)} · ${state.data.summary.total} sự kiện · ${state.data.summary.possible_duplicates} nghi trùng · ${state.data.summary.late} về muộn` : undefined}>
          <ApiState state={state} skeletonRows={8}>
            {(d) => (
              <DataTable<EventItem> columns={cols} rows={d.items} rowKey={(r) => r.id} dense onRowClick={(r) => { setPayload(false); setF({ id: r.id }); }} empty={<EmptyState title="Không có log trong khoảng lọc" description="Đổi khoảng ngày hoặc cách lọc (giờ thiết bị / giờ hệ thống nhận)." />}
                mobileCard={(r) => <div className="text-sm"><div className="flex items-center justify-between gap-2"><b>{r.employee_code ?? "Chưa ánh xạ"}</b><DirectionBadge direction={r.direction} /></div><p className="text-xs text-muted">Thiết bị: {dateTime(r.occurred_at)} · Nhận: {dateTime(r.received_at)}</p><p className="text-xs">{SOURCE_LABEL[r.source] ?? r.source}{r.possible_duplicate ? " · nghi trùng" : ""}{r.late ? " · về muộn" : ""}</p></div>}
                footer={{ total: state.page?.total ?? null, source: "attendance_events (append-only)", nextCursor: state.page?.next_cursor ?? null, hasPrev: cursors.length > 0, onNext: () => state.page?.next_cursor && setCursors((c) => [...c, state.page!.next_cursor!]), onPrev: () => setCursors((c) => c.slice(0, -1)) }} />
            )}
          </ApiState>
        </Card>
        <Card className="min-w-0">
          {f.id ? <EventDetailPanel key={f.id} id={f.id} showPayload={payload} onChanged={state.reload} /> : <EmptyState title="Chọn một sự kiện để xem chi tiết" description="Chi tiết chỉ đọc: giờ gốc, giờ nhận, hash nguồn, lệch giờ và chuỗi xử lý." />}
        </Card>
      </div>
      <Card title="Log về muộn và đối soát" icon={<Clock3 className="h-5 w-5" />} subtitle="Log nhận sau thời điểm xảy ra hơn 12 giờ trong 60 ngày; log về sau khoá kỳ cần điều chỉnh hồi tố, không sửa kỳ đã khoá.">
        <ApiState state={recs} skeletonRows={4}>
          {(r) => (
            <div className="space-y-4">
              {r.late_candidates.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-sm">
                    <caption className="sr-only">Log về muộn</caption>
                    <thead className="bg-table-head"><tr>{["Nhân viên", "Hướng", "Xảy ra", "Nhận", "Kỳ công", "Điều chỉnh"].map((h) => <th key={h} scope="col" className="px-3 py-2 text-left font-semibold text-navy">{h}</th>)}</tr></thead>
                    <tbody>
                      {r.late_candidates.map((x) => (
                        <tr key={x.event_id} className="cursor-pointer border-t border-border hover:bg-primary-soft/40" onClick={() => setF({ id: x.event_id })}>
                          <td className="px-3 py-2 font-semibold">{x.employee_code ?? "N/A"}</td>
                          <td className="px-3 py-2"><DirectionBadge direction={x.direction} /></td>
                          <td className="px-3 py-2 tabular-nums">{dateTime(x.occurred_at)}</td>
                          <td className="px-3 py-2 tabular-nums">{dateTime(x.received_at)}</td>
                          <td className="px-3 py-2">{x.period ?? "N/A"} {x.period_status ? <StateBadge state={x.period_status} /> : null}{x.after_lock ? <span className="ml-1 text-xs text-warning">về sau khoá</span> : null}</td>
                          <td className="px-3 py-2">{x.adjustment ? <span className="text-xs">{x.adjustment.id} → kỳ {x.adjustment.target_period} <StateBadge state={x.adjustment.status} /></span> : x.after_lock ? <StatusBadge tone="danger">Chưa có điều chỉnh</StatusBadge> : <span className="text-xs text-muted">Tính lại trong kỳ mở</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <EmptyState title="Không có log về muộn trong 60 ngày" />}
              {r.items.length ? (
                <div>
                  <p className="mb-1 text-sm font-semibold text-navy">Phiên đối soát đã ghi</p>
                  <ul className="space-y-1 text-sm">{r.items.map((x) => <li key={x.id} className={cn("rounded-md border border-border p-2")}><StateBadge state={x.status === "matched" ? "completed" : x.status === "needs_adjustment" ? "needs_review" : x.status === "mismatch" ? "failed" : "reviewed"} label={x.status === "matched" ? "Khớp" : x.status === "needs_adjustment" ? "Cần điều chỉnh" : x.status === "mismatch" ? "Lệch số đếm" : "Đã rà soát"} /> <span className="ml-1">{fmtDate(x.window_from)} → {fmtDate(x.window_to)}{x.device_id ? ` · ${x.device_id}` : ""} · {x.stats.stored_count} log, {x.stats.late_count} về muộn · {x.created_by} · {dateTime(x.created_at)}</span></li>)}</ul>
                </div>
              ) : null}
            </div>
          )}
        </ApiState>
      </Card>
      {state.data ? <ReconcileDialog open={rec} onClose={() => setRec(false)} devices={state.data.devices} defaults={{ from: state.data.from, to: state.data.to }} onDone={() => { recs.reload(); state.reload(); }} /> : null}
    </div>
  );
}
