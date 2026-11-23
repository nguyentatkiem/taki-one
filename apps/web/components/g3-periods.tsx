"use client";
/**
 * S20 Khoá kỳ công và điều chỉnh hồi tố: quy trình chốt kỳ (kiểm tra điều kiện → khoá snapshot → phát sinh muộn),
 * khoá chỉ khi 0 lỗi chặn; snapshot bất biến cho lương; phát sinh sau khoá tạo điều chỉnh vào kỳ sau, không ghi đè kỳ đã chốt.
 */
import * as React from "react";
import { AlertCircle, CheckCircle2, ClipboardCheck, Database, History, Layers, Lock, LockOpen, PenLine, PlayCircle, ShieldCheck, Users, XCircle } from "lucide-react";
import { Button, Card, Checkbox, CheckList, ConfirmDialog, Drawer, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ApprovalDialog, StatTile } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ErrorNotice, StatusTag, dmy, fieldErr, hm } from "./g3-shared";

interface Item { code: string; severity: string; message: string; employment_id?: string | null; ref?: string | null; category?: string }
interface Preflight { time_period_id: string; period: string; status: string; ready: boolean; population: number; ready_count: number; unresolved_people: number; blockers: Item[]; warnings: Item[]; checks: { key: string; label: string; ok: boolean; value: string; severity: string }[]; sources: { device_id: string; name: string; status: string; coverage_until: string | null; complete: boolean }[]; roster_versions: string[]; event_watermark: string | null; timesheet_version: number; confirmations: { confirmed: number; disputed: number; required: boolean } }
interface Adj { id: string; employment_id: string; employee_code: string; full_name: string; business_date: string; source_period_id: string; target_period: string; delta: Record<string, number | string>; reason: string; status: string; created_by: string; created_at: string; approval: { id: string; state: string; subject_hash: string; can_decide: boolean } | null }
interface PeriodRow { id: string; period: string; status: string; date_from: string; date_to: string; cutoff_at: string; timesheet_version: number; locked_at: string | null; lock_hash: string | null; snapshot_id: string | null; version: number }
interface Data {
  periods: PeriodRow[];
  selected: { period: PeriodRow; preflight: Preflight; snapshots: { id: string; kind: string; timesheet_version: number; lock_hash: string; totals: Record<string, number>; created_by: string; created_at: string; superseded_at: string | null; superseded_reason: string | null }[]; adjustments: Adj[]; log: { id: string; action: string; from_status: string | null; to_status: string | null; timesheet_version: number | null; snapshot_id: string | null; reason: string | null; actor_id: string; created_at: string }[]; payroll_runs: { id: string; title: string; status: string; time_snapshot_id: string | null }[]; can: { lock: boolean; lock_reason: string | null; reopen: boolean; reopen_reason: string | null; adjust: boolean } } | null;
}

const DELTA_LABEL: Record<string, string> = { regular_minutes: "Công thường", paid_leave_minutes: "Nghỉ hưởng lương", unpaid_leave_minutes: "Nghỉ không lương", night_minutes: "Phút đêm", ot_payable_minutes: "OT được trả", unresolved_minutes: "Chưa giải trình", holiday_minutes: "Lễ" };
const ACTION_LABEL: Record<string, string> = { preflight: "Kiểm tra điều kiện", lock: "Khoá kỳ", reopen: "Mở lại", recalculate: "Tính lại", review: "Rà soát" };

function deltaText(delta: Record<string, number | string>) {
  return Object.entries(delta).filter(([k, v]) => typeof v === "number" && DELTA_LABEL[k]).map(([k, v]) => `${DELTA_LABEL[k]} ${(v as number) > 0 ? "+" : ""}${v} phút`).join(", ");
}

function AdjustDialog({ open, onClose, period, onSaved }: { open: boolean; onClose: () => void; period: PeriodRow; onSaved: () => void }) {
  const toast = useToast();
  const dir = useApi<{ employment_id: string; employee_code: string; full_name: string }[]>(open ? "/directory" : null);
  const [emp, setEmp] = React.useState("");
  const [date, setDate] = React.useState("");
  const [kind, setKind] = React.useState("regular_minutes");
  const [minutes, setMinutes] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) { setEmp(""); setDate(period.date_from); setKind("regular_minutes"); setMinutes(""); setReason(""); } }, [open, period.date_from]);
  const save = useAction(async (key) => {
    const m = Number(minutes);
    const r = await api.post<{ target_period: string }>("/time-adjustments", { employment_id: emp, business_date: date, delta: { [kind]: m, ...(kind === "regular_minutes" || kind === "paid_leave_minutes" ? { unresolved_minutes: -m } : {}) }, reason: reason.trim() }, key);
    toast.push({ tone: "success", title: `Đã đề xuất điều chỉnh vào kỳ ${r.data.target_period}`, detail: "Kỳ đã chốt và snapshot giữ nguyên" });
    onSaved();
    onClose();
    return r;
  });
  return (
    <Modal open={open} onClose={onClose} title={`Tạo điều chỉnh hồi tố cho kỳ ${period.period}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={!emp ? "Chọn nhân sự" : !minutes || Number(minutes) === 0 ? "Nhập số phút khác 0" : reason.trim().length < 10 ? "Lý do tối thiểu 10 ký tự" : null} onClick={() => void save.run()}>Đề xuất điều chỉnh</Button></>}>
      <div className="space-y-3">
        <Notice tone="info">Điều chỉnh là delta có lý do, vào kỳ xử lý tiếp theo; không ghi đè kỳ đã khoá và không làm đổi phiếu lương đã phát.</Notice>
        <Field label="Nhân sự" htmlFor="ad-emp" required error={fieldErr(save.error, "employment_id")}><Select id="ad-emp" value={emp} onChange={(e) => setEmp(e.target.value)}><option value="">Chọn nhân sự</option>{(dir.data ?? []).map((x) => <option key={x.employment_id} value={x.employment_id}>{x.employee_code} {x.full_name}</option>)}</Select></Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Ngày công gốc" htmlFor="ad-date" required error={fieldErr(save.error, "business_date")}><Input id="ad-date" type="date" min={period.date_from} max={period.date_to} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Loại phút" htmlFor="ad-kind"><Select id="ad-kind" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(DELTA_LABEL).filter(([k]) => k !== "holiday_minutes").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Số phút (+/−)" htmlFor="ad-min" required><Input id="ad-min" type="number" min={-1440} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
        </div>
        <Field label="Lý do và bằng chứng" htmlFor="ad-rs" required error={fieldErr(save.error, "reason")}><Textarea id="ad-rs" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorNotice err={save.error} />
      </div>
    </Modal>
  );
}

export function PeriodClose() {
  const { can, session } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ period: "" });
  const state = useApi<Data>(`/time-periods${qs({ period: f.period || null })}`);
  const [ack, setAck] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [blockersOpen, setBlockersOpen] = React.useState(false);
  const [adjOpen, setAdjOpen] = React.useState(false);
  const [reopen, setReopen] = React.useState(false);
  const [decide, setDecide] = React.useState<Adj | null>(null);
  const [pre, setPre] = React.useState<Preflight | null>(null);
  React.useEffect(() => { setPre(null); setAck(false); }, [f.period]);
  const runPre = useAction(async (key, id: string) => {
    const r = await api.post<Preflight>(`/time-periods/${id}/preflight`, {}, key);
    setPre(r.data);
    toast.push({ tone: r.data.ready ? "success" : "warning", title: r.data.ready ? "Đủ điều kiện khoá kỳ" : `Còn ${r.data.blockers.length} điều kiện chặn` });
    state.reload();
    return r;
  });
  const lock = useAction(async (key, p: PeriodRow) => {
    const r = await api.post<{ snapshot_id: string; lock_hash: string; population: number }>(`/time-periods/${p.id}/lock`, { expected_version: p.version, confirm: true, note: note.trim() || undefined }, key);
    toast.push({ tone: "success", title: `Đã khoá kỳ ${p.period}: snapshot ${r.data.snapshot_id} (${r.data.population} người)`, detail: `Mã khoá ${r.data.lock_hash}` });
    setAck(false);
    setPre(null);
    state.reload();
    return r;
  });
  const doReopen = useAction(async (key, p: PeriodRow, reason: string) => {
    const r = await api.post<{ dependent_payroll_runs: string[] }>(`/time-periods/${p.id}/reopen`, { expected_version: p.version, reason }, key);
    toast.push({ tone: "warning", title: `Đã mở lại kỳ ${p.period}`, detail: r.data.dependent_payroll_runs.length ? `Kỳ lương phụ thuộc phải tính lại: ${r.data.dependent_payroll_runs.join(", ")}` : "Cần tính lại bảng công trước khi khoá lại" });
    setReopen(false);
    state.reload();
    return r;
  });
  const doDecide = useAction(async (key, a: Adj, dec: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => {
    const r = await api.post(`/time-adjustments/${a.id}/decide`, dec, key);
    toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã duyệt điều chỉnh hồi tố" : "Đã từ chối điều chỉnh" });
    setDecide(null);
    state.reload();
    return r;
  });
  return (
    <div className="space-y-4">
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => {
          if (!d.selected) return <Notice tone="info" title="Chưa có kỳ công">Pháp nhân chưa có kỳ công nào.</Notice>;
          const s = d.selected;
          const p = s.period;
          const pf = pre && pre.time_period_id === p.id ? pre : s.preflight;
          const ready = pf.ready && s.can.lock;
          const step = p.status === "locked" ? 3 : pf.ready ? 2 : 1;
          const pct = (n: number) => (pf.population ? `${((n / pf.population) * 100).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%` : "N/A");
          const byCat = pf.blockers.reduce<Record<string, number>>((m, b) => ((m[b.code] = (m[b.code] ?? 0) + 1), m), {});
          const late = s.adjustments.filter((a) => a.source_period_id === p.id);
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <Field label="Kỳ công" htmlFor="tp-period"><Select id="tp-period" className="w-60" value={p.period} onChange={(e) => setF({ period: e.target.value })}>{d.periods.map((x) => <option key={x.id} value={x.period}>Tháng {x.period.slice(5)}/{x.period.slice(0, 4)} · {x.status === "locked" ? "đã khoá" : x.status === "reopened" ? "mở lại" : x.status === "collecting" ? "đang thu thập" : x.status === "calculated" ? "đã tính" : "đã rà soát"}</option>)}</Select></Field>
                <div className="flex flex-wrap gap-2">
                  <Button variant="ghost" icon={<LockOpen className="h-4 w-4" />} disabledReason={s.can.reopen ? null : s.can.reopen_reason} onClick={() => setReopen(true)}>Mở lại kỳ</Button>
                </div>
              </div>
              <Notice tone="info" title="Quy tắc nghiệp vụ">Bảng lương tham chiếu snapshot bất biến; dữ liệu muộn không âm thầm làm đổi phiếu lương đã phát.</Notice>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <StatTile label={`Tổng số nhân sự kỳ ${p.period.slice(5)}/${p.period.slice(0, 4)}`} value={pf.population} icon={<Users className="h-5 w-5" />} />
                <StatTile label="Đủ điều kiện khoá kỳ" value={<span>{pf.ready_count} <span className="text-sm font-semibold text-success">{pct(pf.ready_count)}</span></span>} icon={<CheckCircle2 className="h-5 w-5" />} tone="good" />
                <StatTile label="Chưa đủ điều kiện" value={<span>{pf.unresolved_people} <span className="text-sm font-semibold text-danger">{pct(pf.unresolved_people)}</span></span>} icon={<AlertCircle className="h-5 w-5" />} tone={pf.unresolved_people ? "bad" : "good"} />
              </div>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_380px]">
                <Card title="Quy trình chốt kỳ" icon={<Lock className="h-5 w-5" />} actions={<StatusTag status={p.status} />}>
                  <ol className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="Các bước chốt kỳ">
                    {[["1", "Kiểm tra điều kiện", "Rà soát dữ liệu và phát sinh"], ["2", "Khoá kỳ (chốt snapshot)", "Tạo phiên bản bất biến"], ["3", "Phát sinh muộn và điều chỉnh", "Tạo delta, hạch toán kỳ sau"]].map(([n, t, sub]) => (
                      <li key={n} className={cn("flex items-start gap-2 rounded-lg border p-2", Number(n) === step ? "border-primary bg-primary-soft" : "border-border")} aria-current={Number(n) === step ? "step" : undefined}>
                        <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold", Number(n) <= step ? "bg-primary text-white" : "bg-subtle text-muted")}>{n}</span>
                        <span><b className="block text-sm text-navy">{t}</b><span className="text-xs text-muted">{sub}</span></span>
                      </li>
                    ))}
                  </ol>
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_280px]">
                    <div className="rounded-lg border border-border p-3">
                      <p className="mb-2 font-semibold text-navy">Kết quả kiểm tra điều kiện · Tháng {p.period.slice(5)}/{p.period.slice(0, 4)}</p>
                      <CheckList items={pf.checks.map((c) => ({ label: c.label, ok: c.ok, detail: c.value }))} />
                      {pf.blockers.length ? <Button size="sm" variant="secondary" className="mt-3" onClick={() => setBlockersOpen(true)}>Xem {pf.blockers.length} trường hợp chặn</Button> : null}
                      {pf.warnings.length ? <ul className="mt-3 space-y-1 text-xs text-warning">{pf.warnings.slice(0, 4).map((w, i) => <li key={i}>• {w.message}</li>)}</ul> : null}
                    </div>
                    <div className="space-y-2">
                      <div className={cn("rounded-lg border p-3 text-sm", pf.ready ? "border-success/30 bg-success-soft" : "border-warning/30 bg-warning-soft")}>
                        {pf.ready ? <p className="font-semibold text-success">Đủ điều kiện khoá kỳ.</p> : <p className="font-semibold text-navy">Còn {pf.blockers.length} điều kiện chặn.</p>}
                        {Object.entries(byCat).map(([k, n]) => <p key={k} className="text-xs text-muted">{k === "EXCEPTION_OPEN" ? "Ngoại lệ chưa xử lý" : k === "SOURCE_INCOMPLETE" ? "Nguồn chưa đủ" : k}: {n}</p>)}
                      </div>
                      <Button variant="primary" className="w-full" icon={<PlayCircle className="h-4 w-4" />} loading={runPre.pending} disabledReason={can("time.close") ? null : "Cần quyền chốt kỳ công"} onClick={() => void runPre.run(p.id)}>Kiểm tra điều kiện</Button>
                      <Button variant="secondary" className="w-full" icon={<Lock className="h-4 w-4" />} loading={lock.pending} disabledReason={p.status === "locked" ? "Kỳ đã khoá" : !ready ? s.can.lock_reason ?? `Chưa thể khoá vì còn ${pf.blockers.length} điều kiện chặn` : !ack ? "Đánh dấu xác nhận ở khung bên phải" : null} onClick={() => void lock.run(p)}>Khoá kỳ</Button>
                      <Button variant="secondary" className="w-full" icon={<Layers className="h-4 w-4" />} disabledReason={p.status !== "locked" ? "Chỉ tạo điều chỉnh hồi tố cho kỳ đã khoá; kỳ chưa khoá dùng sửa công" : s.can.adjust ? null : "Cần quyền rà soát hoặc chốt công"} onClick={() => setAdjOpen(true)}>Tạo điều chỉnh</Button>
                    </div>
                  </div>
                  <ErrorNotice err={lock.error ?? runPre.error} />
                </Card>
                <Card title="Xác nhận và ký khoá kỳ" icon={<PenLine className="h-5 w-5" />}>
                  <div className="space-y-3 text-sm">
                    <p className="rounded-md bg-subtle p-3">Tôi xác nhận đã rà soát dữ liệu chấm công tháng {p.period.slice(5)}/{p.period.slice(0, 4)}, đồng ý khoá kỳ để tạo snapshot phục vụ tính lương. Dữ liệu phát sinh muộn sau khi khoá sẽ được ghi nhận dưới dạng điều chỉnh ở kỳ sau, không sửa trực tiếp kỳ đã chốt.</p>
                    <Checkbox label={`Tôi xác nhận và đồng ý khoá kỳ ${p.period} với cơ chế điều chỉnh hồi tố`} checked={ack} onChange={setAck} disabled={p.status === "locked"} />
                    <KeyValue items={[{ label: "Người xác nhận", value: session?.user.name ?? "" }, { label: "Thời điểm", value: session?.now ? `${dmy(session.now)} ${hm(session.now)}` : "" }, { label: "Phiên bản bảng công", value: `v${p.timesheet_version}` }, { label: "Mốc chốt dữ liệu", value: `${dmy(p.cutoff_at)} ${hm(p.cutoff_at)}` }]} />
                    <Field label="Ghi chú (tuỳ chọn)" htmlFor="tp-note" hint={`${note.length}/500`}><Textarea id="tp-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} disabled={p.status === "locked"} /></Field>
                    {p.status === "locked" ? <Notice tone="success" title="Kỳ đã khoá">Snapshot {p.snapshot_id} · {p.lock_hash} · {p.locked_at ? `${dmy(p.locked_at)} ${hm(p.locked_at)}` : ""}</Notice> : null}
                  </div>
                </Card>
              </div>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Card title="Phiên bản dữ liệu" icon={<Database className="h-5 w-5" />} className="min-w-0" bodyClassName="p-0 overflow-x-auto">
                  <table className="w-full min-w-[420px] text-sm">
                    <caption className="sr-only">Phiên bản dữ liệu của kỳ</caption>
                    <thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Phiên bản</th><th className="px-3 py-2 text-left">Trạng thái</th><th className="px-3 py-2 text-left">Thời điểm</th><th className="px-3 py-2 text-left">Ghi chú</th></tr></thead>
                    <tbody>
                      {p.status !== "locked" ? <tr className="border-t border-border"><td className="px-3 py-2">Snapshot khoá</td><td className="px-3 py-2"><StatusBadge tone="info">Dự kiến</StatusBadge></td><td className="px-3 py-2">-</td><td className="px-3 py-2 text-xs text-muted">Sẽ tạo khi khoá kỳ</td></tr> : null}
                      {s.snapshots.slice().reverse().map((x) => <tr key={x.id} className="border-t border-border"><td className="px-3 py-2"><span className="font-mono text-xs">{x.id}</span><span className="block text-xs text-muted">bảng công v{x.timesheet_version}</span></td><td className="px-3 py-2">{x.superseded_at ? <StatusBadge tone="neutral">Bị thay thế</StatusBadge> : x.kind === "locked" ? <StatusBadge tone="success">Đã khoá</StatusBadge> : <StatusBadge tone="warning">Xem trước</StatusBadge>}</td><td className="px-3 py-2 text-xs">{dmy(x.created_at)} {hm(x.created_at)}</td><td className="px-3 py-2 text-xs text-muted">{x.totals.population ?? 0} người{x.superseded_reason ? ` · ${x.superseded_reason}` : ""}</td></tr>)}
                      <tr className="border-t border-border"><td className="px-3 py-2">Bảng công làm việc v{p.timesheet_version}</td><td className="px-3 py-2"><StatusBadge tone="success">Hiện hành</StatusBadge></td><td className="px-3 py-2 text-xs">-</td><td className="px-3 py-2 text-xs text-muted">Lịch: {pf.roster_versions.length} bản công bố · nguồn tới {pf.event_watermark ? `${dmy(pf.event_watermark)} ${hm(pf.event_watermark)}` : "N/A"}</td></tr>
                    </tbody>
                  </table>
                  {s.payroll_runs.length ? <p className="px-3 py-2 text-xs text-muted">Kỳ lương liên quan: {s.payroll_runs.map((r) => `${r.title} (${r.status}${r.time_snapshot_id ? `, ${r.time_snapshot_id}` : ""})`).join("; ")}</p> : null}
                </Card>
                <Card title="Phát sinh muộn và điều chỉnh (delta)" icon={<History className="h-5 w-5" />}>
                  {late.length || s.adjustments.length ? (
                    <ul className="space-y-2 text-sm">
                      {s.adjustments.slice(0, 6).map((a) => (
                        <li key={a.id} className="rounded-lg border border-border p-3">
                          <div className="flex items-start justify-between gap-2"><span><b className="text-navy">{a.employee_code} · {dmy(a.business_date)}</b><span className="block text-xs text-muted">Kỳ gốc {a.source_period_id} → kỳ xử lý {a.target_period}</span></span><StatusTag status={a.status} /></div>
                          <p className="mt-1"><StatusBadge tone="ai">{deltaText(a.delta) || "Không đổi phút"}</StatusBadge></p>
                          <p className="mt-1 text-xs text-muted">{a.reason}</p>
                          {a.approval?.state === "pending" ? <Button size="sm" variant="secondary" className="mt-2" disabledReason={a.approval.can_decide ? null : "Bạn không thể duyệt điều chỉnh này"} onClick={() => setDecide(a)}>Xem và duyệt</Button> : null}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có phát sinh muộn cho kỳ này. Log về sau khi khoá sẽ tự tạo điều chỉnh đề xuất vào kỳ sau, không ghi đè kỳ đã chốt.</p>}
                </Card>
              </div>
              <Card title="Nhật ký kỳ công" icon={<ClipboardCheck className="h-5 w-5" />}>
                <ul className="space-y-1 text-sm">{s.log.map((l) => <li key={l.id} className="flex flex-wrap gap-2"><span className="text-xs text-muted">{dmy(l.created_at)} {hm(l.created_at)}</span><b className="text-navy">{ACTION_LABEL[l.action] ?? l.action}</b>{l.from_status && l.to_status && l.from_status !== l.to_status ? <span className="text-xs">{l.from_status} → {l.to_status}</span> : null}{l.snapshot_id ? <span className="font-mono text-xs">{l.snapshot_id}</span> : null}{l.reason ? <span className="text-xs text-muted">{l.reason}</span> : null}</li>)}</ul>
                {!s.log.length ? <p className="text-sm text-muted">Chưa có nhật ký.</p> : null}
              </Card>
              <Drawer open={blockersOpen} onClose={() => setBlockersOpen(false)} title={`Điều kiện chặn khoá kỳ ${p.period}`}>
                <ul className="space-y-2 text-sm">{pf.blockers.map((b, i) => <li key={i} className="flex gap-2 rounded-md border border-border p-2"><XCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden /><span>{b.message}{b.employment_id ? <span className="block text-xs text-muted">{b.employment_id}</span> : null}</span></li>)}</ul>
                <p className="mt-3 text-xs text-muted">Xử lý ngoại lệ tại màn “Ngoại lệ và giải trình”; đơn/đề nghị chờ duyệt tại Hộp phê duyệt hoặc màn tương ứng.</p>
                <a href={`/attendance/exceptions?period=${p.period}`} className="mt-2 inline-flex text-sm font-semibold text-primary hover:underline">Mở danh sách ngoại lệ kỳ {p.period}</a>
              </Drawer>
              <AdjustDialog open={adjOpen} onClose={() => setAdjOpen(false)} period={p} onSaved={state.reload} />
              <ConfirmDialog open={reopen} onClose={() => setReopen(false)} title={`Mở lại kỳ ${p.period}`} confirmLabel="Mở lại kỳ" tone="danger" requireReason loading={doReopen.pending}
                description={<span>Snapshot {p.snapshot_id} giữ nguyên nhưng bị đánh dấu thay thế; phê duyệt của kỳ lương dùng snapshot này mất hiệu lực. Cần tính lại bảng công và khoá lại để tạo phiên bản mới.</span>}
                onConfirm={(reason) => void doReopen.run(p, reason)}>
                <ErrorNotice err={doReopen.error} />
              </ConfirmDialog>
              {decide?.approval ? (
                <ApprovalDialog open onClose={() => setDecide(null)} pending={doDecide.pending} allowApprove={decide.approval.can_decide}
                  subject={{ title: `Duyệt điều chỉnh hồi tố ${decide.employee_code}`, target: `Ngày ${dmy(decide.business_date)} · kỳ gốc ${decide.source_period_id}`, version: 1, hash: decide.approval.subject_hash,
                    before: <span className="text-sm">Kỳ gốc giữ nguyên (snapshot không đổi)</span>, after: <span className="text-sm">{deltaText(decide.delta)} vào kỳ {decide.target_period}</span>, evidence: <span>{decide.reason}</span> }}
                  onDecide={(x) => void doDecide.run(decide, x)} />
              ) : null}
              <p className="flex items-center gap-1 text-xs text-muted"><ShieldCheck className="h-4 w-4" aria-hidden />Khoá kỳ cần quyền chốt công; mọi thao tác được ghi nhật ký.</p>
            </div>
          );
        }}
      </ApiState>
    </div>
  );
}
