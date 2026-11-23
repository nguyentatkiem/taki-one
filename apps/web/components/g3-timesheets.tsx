"use client";
/**
 * S19 Bảng công tháng và truy vết: lưới người × ngày (cột danh tính cố định, cuộn ngang trong vùng riêng),
 * mỗi ô mở drawer truy nguồn (log gốc, lịch ca + phiên bản, đơn nghỉ, OT, công tác, sửa công, điều chỉnh, công thức phút).
 * Tính lại là job 202 tạo phiên bản mới (chỉ khi kỳ chưa khoá); nhân viên xác nhận/phản hồi theo phiên bản.
 */
import * as React from "react";
import { CalendarCheck2, CircleAlert, Clock, Layers, MessageSquareWarning, PenSquare, RefreshCw, Search, Send, Timer, Umbrella, User } from "lucide-react";
import { Button, Card, Drawer, Field, Input, KeyValue, Modal, Notice, SegmentedControl, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { StatTile } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { CODE_LABEL, CodeChip, ErrorNotice, PeriodPicker, StatusTag, dmy, useJobPoll } from "./g3-shared";

interface DayCell { c: string; s: number; r: number; pl: number; ul: number; ot: number; u: number; x: number; v: number }
interface Row { id: string; employment_id: string; employee_code: string; full_name: string; unit_id: string | null; unit_name: string | null; totals: { scheduled: number; actual: number; paid_leave: number; unpaid_leave: number; ot: number; unresolved: number; exceptions: number }; days: Record<string, DayCell>; confirmation: { action: string; timesheet_version: number; at: string; current: boolean } | null }
interface Data {
  period: { id: string; period: string; date_from: string; date_to: string; status: string; timesheet_version: number; locked: boolean; snapshot_id: string | null; lock_hash: string | null };
  dates: { date: string; weekday: boolean }[]; legend: { code: string; label: string }[]; rows: Row[];
  selected: { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; totals: Row["totals"]; timesheet_id: string } | null;
  unresolved: { people: number; exceptions: number }; confirmations: { confirmed: number; disputed: number; population: number }; self_only: boolean;
  can: { recalculate: boolean; recalculate_reason: string | null; confirm: boolean; confirm_reason: string | null };
}
interface CellDetail {
  employee: { employee_code: string; full_name: string; unit_name: string | null } | null; date: string; period: { period: string; status: string; timesheet_version: number } | null;
  cell: (Record<string, any> & { label: string }) | null;
  history: { timesheet_version: number; status_code: string; regular_minutes: number; paid_leave_minutes: number; unresolved_minutes: number; ot_payable_minutes: number; calc_reason: string; calculated_at: string }[];
  shift: { code: string; name: string; revision: number; start: string; end: string; expected_minutes: number; cross_midnight: boolean } | null;
  events: { id: string; local_time: string; local_date: string; direction: string; source: string; device_id: string | null; used: boolean; superseded: boolean }[];
  intervals: { start: string; end: string; minutes: number; confidence: string }[];
  leaves: { id: string; label: string; minutes: number; status: string; start: string; end: string }[];
  overtime: { id: string; requested_minutes: number; approved_minutes: number | null; actual_minutes: number | null; payable_minutes: number | null; status: string; start: string; end: string }[];
  trips: { id: string; kind: string; date_from: string; date_to: string; status: string }[];
  corrections: { id: string; status: string; proposed_start: string | null; proposed_end: string | null; reason: string }[];
  adjustments: { id: string; target_period: string; delta: Record<string, number>; reason: string; status: string }[];
  exceptions: { id: string; category: string; status: string; impact_minutes: number; detail: string; resolution: string | null }[];
  formula: Record<string, { value: number; text: string }> & { check: boolean } | null;
  rule_version: { engine: string; shift_revision: string | null; profile: string | null; calendar: string };
  recompute_matches: boolean | null;
}

function CellDrawer({ target, onClose }: { target: { employment_id: string; date: string } | null; onClose: () => void }) {
  const st = useApi<CellDetail>(target ? `/timesheets/cell${qs({ employment_id: target.employment_id, date: target.date })}` : null);
  return (
    <Drawer open={target !== null} onClose={onClose} title={target ? `Chi tiết ô công ${dmy(target.date)}` : ""} width={640}>
      <ApiState state={st}>
        {(d) => (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <b className="text-navy">{d.employee?.employee_code} · {d.employee?.full_name}</b>
              {d.cell ? <><CodeChip code={d.cell.status_code} /><span>{d.cell.label}</span><StatusBadge tone="neutral">bảng công v{d.cell.timesheet_version}</StatusBadge></> : <StatusBadge tone="neutral">Không có dòng công</StatusBadge>}
            </div>
            {d.cell ? <KeyValue items={[{ label: "Theo lịch", value: `${d.cell.scheduled_minutes} phút` }, { label: "Công thường (thực tế)", value: `${d.cell.regular_minutes} phút` }, { label: "Nghỉ hưởng lương", value: `${d.cell.paid_leave_minutes} phút` }, { label: "Nghỉ không lương", value: `${d.cell.unpaid_leave_minutes} phút` }, { label: "Chưa giải trình", value: `${d.cell.unresolved_minutes} phút` }, { label: "OT được trả", value: `${d.cell.ot_payable_minutes} phút` }]} /> : null}
            <section>
              <h3 className="mb-1 font-semibold text-navy">Nhật ký chấm công</h3>
              {d.events.length ? (
                <table className="w-full"><caption className="sr-only">Log trong ngày</caption><thead className="bg-table-head"><tr><th className="px-2 py-1.5 text-left">Giờ</th><th className="px-2 py-1.5 text-left">Loại</th><th className="px-2 py-1.5 text-left">Nguồn</th><th className="px-2 py-1.5 text-left">Dùng tính</th></tr></thead>
                  <tbody>{d.events.map((e) => <tr key={e.id} className="border-t border-border"><td className="px-2 py-1.5 tabular-nums">{e.local_time}{e.local_date !== d.date ? ` (${dmy(e.local_date)})` : ""}</td><td className="px-2 py-1.5">{e.direction === "in" ? "Vào" : e.direction === "out" ? "Ra" : "Không rõ"}</td><td className="px-2 py-1.5">{e.source === "correction" ? "Sửa công" : e.device_id ?? e.source}</td><td className="px-2 py-1.5">{e.superseded ? "Bị thay bằng log gốc" : e.used ? "Có" : "Ngoài cửa sổ"}</td></tr>)}</tbody></table>
              ) : <p className="text-muted">Không có log.</p>}
              {d.intervals.length ? <p className="mt-1 text-xs text-muted">Khoảng làm đã ghép: {d.intervals.map((i) => `${i.start}-${i.end} (${i.minutes} phút)`).join("; ")}</p> : null}
            </section>
            <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border p-3"><h3 className="mb-1 font-semibold text-navy">Ca làm và nghỉ phép</h3>{d.shift ? <p>{d.shift.name} · {d.shift.start}-{d.shift.end} · {d.shift.expected_minutes} phút</p> : <p className="text-muted">Không có ca theo lịch đã công bố</p>}{d.leaves.length ? d.leaves.map((l) => <p key={l.id}>{l.label} {l.start}-{l.end} ({l.minutes} phút, {l.status === "approved" ? "đã duyệt" : "chờ duyệt"})</p>) : <p className="text-muted">Không có đơn nghỉ</p>}{d.trips.map((t) => <p key={t.id}>{t.kind === "remote" ? "Làm từ xa" : "Công tác"} ({t.status === "approved" ? "đã duyệt" : t.status}), không trừ phép</p>)}</div>
              <div className="rounded-lg border border-border p-3"><h3 className="mb-1 font-semibold text-navy">Phiên bản quy tắc</h3><p>Ca: {d.rule_version.shift_revision ?? "N/A"}</p><p>Engine: {d.rule_version.engine}</p><p>Hồ sơ: {d.rule_version.profile ?? "N/A"}</p><p>Lịch lễ: {d.rule_version.calendar}</p></div>
            </section>
            {d.overtime.length ? <section><h3 className="mb-1 font-semibold text-navy">Làm thêm giờ</h3>{d.overtime.map((o) => <p key={o.id}>{o.start}-{o.end}: đề nghị {o.requested_minutes}, duyệt {o.approved_minutes ?? "-"}, thực tế {o.actual_minutes ?? "-"}, được trả {o.payable_minutes ?? "-"} <StatusTag status={o.status} /></p>)}</section> : null}
            {d.exceptions.length || d.corrections.length || d.adjustments.length ? (
              <section className="space-y-1">
                <h3 className="font-semibold text-navy">Ngoại lệ, sửa công, điều chỉnh</h3>
                {d.exceptions.map((x) => <p key={x.id}><StatusTag status={x.status} /> {x.category}: {x.detail}{x.resolution ? ` · ${x.resolution}` : ""}</p>)}
                {d.corrections.map((c) => <p key={c.id}><StatusTag status={c.status} /> Sửa công {c.proposed_start ? `vào ${c.proposed_start}` : ""} {c.proposed_end ? `ra ${c.proposed_end}` : ""}: {c.reason}</p>)}
                {d.adjustments.map((a) => <p key={a.id}><StatusTag status={a.status} /> Điều chỉnh vào kỳ {a.target_period}: {Object.entries(a.delta).filter(([, v]) => typeof v === "number").map(([k, v]) => `${k} ${v > 0 ? "+" : ""}${v}`).join(", ")}</p>)}
              </section>
            ) : null}
            {d.formula ? (
              <section className="rounded-lg bg-subtle p-3">
                <h3 className="mb-1 font-semibold text-navy">Công thức phút</h3>
                <ul className="space-y-0.5 text-xs">{Object.entries(d.formula).filter(([k]) => k !== "check").map(([k, v]) => { const f = v as { value: number; text: string }; return <li key={k}><b className="tabular-nums">{f.value} phút</b> · {f.text}</li>; })}</ul>
                <p className={cn("mt-1 text-xs font-semibold", d.formula.check ? "text-success" : "text-warning")}>{d.formula.check ? "Kiểm tra: công thường + nghỉ + chưa giải trình = lịch (không cộng chồng)" : "Ngày công tác/làm thêm ngày nghỉ: tính theo quy tắc riêng"}</p>
                {d.recompute_matches === false ? <p className="text-xs text-warning">Dữ liệu nguồn đã đổi so với phiên bản đang lưu; chạy “Tính lại” để tạo phiên bản mới.</p> : null}
              </section>
            ) : null}
            {d.history.length > 1 ? <section><h3 className="mb-1 font-semibold text-navy">Lịch sử phiên bản ô công</h3><ul className="space-y-0.5 text-xs">{d.history.map((h) => <li key={h.timesheet_version}>v{h.timesheet_version}: {h.status_code} · công thường {h.regular_minutes} · {h.calc_reason}</li>)}</ul></section> : null}
          </div>
        )}
      </ApiState>
    </Drawer>
  );
}

export function TimesheetGrid() {
  const { can } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ period: "", unit: "", q: "", only: "all", emp: "" });
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [stack, setStack] = React.useState<string[]>([]);
  const state = useApi<Data>(`/timesheets${qs({ period: f.period || null, unit_id: f.unit || null, q: f.q || null, only: f.only !== "all" ? f.only : null, employment_id: f.emp || null, cursor, limit: 25 })}`);
  const ref = useApi<{ units: { id: string; name: string }[] }>("/reference");
  const [cell, setCell] = React.useState<{ employment_id: string; date: string } | null>(null);
  const [jobId, setJobId] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState(false);
  const [action, setAction] = React.useState<"confirm" | "dispute">("confirm");
  const [comment, setComment] = React.useState("");
  const job = useJobPoll(jobId, (j) => {
    if (j.state === "done") toast.push({ tone: "success", title: `Đã tính lại: phiên bản ${j.result?.timesheet_version}, ${j.result?.changed_days ?? 0} ngày thay đổi` });
    else toast.push({ tone: "danger", title: `Tính lại không hoàn tất (${j.state})`, detail: j.error ?? undefined });
    state.reload();
  });
  const recalc = useAction(async (key, periodId: string) => {
    const r = await api.post<{ job_id: string }>("/timesheet-calculations", { period_id: periodId, reason: "Tính lại từ màn bảng công" }, key);
    setJobId(r.data.job_id);
    return r;
  });
  const submit = useAction(async (key, d: Data) => {
    const r = await api.post(`/timesheets/${d.selected!.timesheet_id}/submit`, { action, comment: comment.trim() || undefined, expected_version: d.period.timesheet_version }, key);
    toast.push({ tone: "success", title: action === "confirm" ? "Đã xác nhận bảng công" : "Đã gửi phản hồi cho người chốt công" });
    setConfirm(false);
    setComment("");
    state.reload();
    return r;
  });
  const resetPage = (patch: Record<string, string | null>) => { setCursor(null); setStack([]); setF(patch); };
  const running = Boolean(jobId && !job?.done);
  return (
    <div className="space-y-4">
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => {
          const sel = d.selected;
          const selRow = d.rows.find((r) => r.employment_id === sel?.employment_id) ?? null;
          return (
            <>
              <div className="flex flex-wrap items-end justify-between gap-2">
                <PeriodPicker value={f.period} onChange={(v) => resetPage({ period: v, emp: null })} />
                <div className="flex items-center gap-2 text-xs text-muted">
                  <StatusTag status={d.period.status} /> Phiên bản bảng công v{d.period.timesheet_version}{d.period.snapshot_id ? ` · snapshot ${d.period.snapshot_id}` : ""}
                </div>
              </div>
              {sel ? (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
                  <StatTile label="NV đang chọn" value={sel.employee_code} hint={sel.unit_name ?? ""} icon={<User className="h-5 w-5" />} />
                  <StatTile label="Phút theo lịch" value={sel.totals.scheduled.toLocaleString("vi-VN")} icon={<CalendarCheck2 className="h-5 w-5" />} />
                  <StatTile label="Phút thực tế" value={sel.totals.actual.toLocaleString("vi-VN")} icon={<Clock className="h-5 w-5" />} tone="good" />
                  <StatTile label="Nghỉ hưởng lương" value={sel.totals.paid_leave.toLocaleString("vi-VN")} icon={<Umbrella className="h-5 w-5" />} />
                  <StatTile label="Nghỉ không lương" value={sel.totals.unpaid_leave.toLocaleString("vi-VN")} hint={`Chưa giải trình ${sel.totals.unresolved}`} icon={<Layers className="h-5 w-5" />} />
                  <StatTile label="OT được trả" value={sel.totals.ot.toLocaleString("vi-VN")} icon={<Timer className="h-5 w-5" />} />
                  <StatTile label="Ngoại lệ" value={`${sel.totals.exceptions} ô`} icon={<CircleAlert className="h-5 w-5" />} tone={sel.totals.exceptions ? "warn" : "good"} />
                </div>
              ) : null}
              <div className="flex flex-wrap items-end gap-2">
                {!d.self_only ? (
                  <>
                    <label className="relative"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" aria-hidden /><Input aria-label="Tìm theo mã, tên nhân sự" className="w-64 pl-9" placeholder="Tìm theo mã, tên nhân sự..." value={f.q} onChange={(e) => resetPage({ q: e.target.value || null })} /></label>
                    <Select aria-label="Đơn vị" className="w-52" value={f.unit} onChange={(e) => resetPage({ unit: e.target.value || null })}><option value="">Tất cả đơn vị</option>{(ref.data?.units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>
                    <SegmentedControl label="Lọc" value={f.only as "all" | "exceptions" | "unconfirmed"} onChange={(v) => resetPage({ only: v })} options={[{ key: "all", label: "Tất cả" }, { key: "exceptions", label: `Còn ngoại lệ (${d.unresolved.people})` }, { key: "unconfirmed", label: "Chưa xác nhận" }]} />
                  </>
                ) : null}
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button variant="secondary" icon={<PenSquare className="h-4 w-4" />} disabledReason={sel ? null : "Chưa chọn nhân sự"} onClick={() => sel && setCell({ employment_id: sel.employment_id, date: d.dates.find((x) => selRow?.days[x.date])?.date ?? d.period.date_from })}>Mở ô công</Button>
                  <Button variant="secondary" icon={<RefreshCw className={cn("h-4 w-4", running && "animate-spin")} />} loading={recalc.pending} disabledReason={running ? "Đang tính lại, chờ kết quả" : d.can.recalculate ? null : d.can.recalculate_reason} onClick={() => void recalc.run(d.period.id)}>Tính lại</Button>
                  <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={d.can.confirm ? null : d.can.confirm_reason ?? "Chỉ nhân viên xác nhận bảng công của chính mình"} onClick={() => setConfirm(true)}>Gửi xác nhận</Button>
                </div>
              </div>
              {running ? <Notice tone="info" title="Đang tính lại bảng công">Job {jobId?.slice(-6)} đang chạy; số liệu hiện tại là phiên bản v{d.period.timesheet_version} cho tới khi job hoàn tất.</Notice> : null}
              {!d.self_only ? <p className="text-xs text-muted">Người chốt công: còn {d.unresolved.people} người / {d.unresolved.exceptions} ô có ngoại lệ chưa giải quyết · {d.confirmations.confirmed}/{d.confirmations.population} người đã xác nhận phiên bản hiện tại{d.confirmations.disputed ? ` · ${d.confirmations.disputed} phản hồi chưa đồng ý` : ""}.</p> : null}
              <Card bodyClassName="p-0">
                <div className="overflow-x-auto" role="region" aria-label="Bảng công tháng (cuộn ngang)" tabIndex={0}>
                  <table className="w-max min-w-full border-collapse text-xs">
                    <caption className="sr-only">Bảng công {d.period.period}: mỗi ô là mã công của một ngày</caption>
                    <thead className="bg-table-head">
                      <tr>
                        <th scope="col" className="sticky left-0 z-20 w-[72px] bg-table-head px-2 py-2 text-left">Mã NV</th>
                        <th scope="col" className="sticky left-[72px] z-20 w-[170px] bg-table-head px-2 py-2 text-left">Họ và tên</th>
                        <th scope="col" className="px-2 py-2 text-left">Đơn vị</th>
                        {d.dates.map((x) => <th key={x.date} scope="col" className={cn("w-7 px-0.5 py-2 text-center font-semibold", !x.weekday && "text-muted")}>{Number(x.date.slice(8))}</th>)}
                        {["Theo lịch", "Thực tế", "Nghỉ HL", "Nghỉ KL", "OT", "Ngoại lệ", "Xác nhận"].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-2 py-2 text-right">{h}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {d.rows.map((r) => (
                        <tr key={r.employment_id} className={cn("border-t border-border", sel?.employment_id === r.employment_id ? "bg-primary-soft/60" : "bg-surface")}>
                          <th scope="row" className="sticky left-0 z-10 bg-inherit px-2 py-1.5 text-left font-semibold"><button type="button" className="text-navy hover:underline" onClick={() => setF({ emp: r.employment_id })}>{r.employee_code}</button></th>
                          <td className="sticky left-[72px] z-10 max-w-[170px] truncate bg-inherit px-2 py-1.5">{r.full_name}</td>
                          <td className="max-w-[120px] truncate px-2 py-1.5 text-muted">{r.unit_name}</td>
                          {d.dates.map((x) => {
                            const c = r.days[x.date];
                            return (
                              <td key={x.date} className={cn("px-0.5 py-1 text-center", !x.weekday && "bg-subtle/60")}>
                                {c ? <button type="button" aria-label={`${r.employee_code} ngày ${dmy(x.date)}: ${CODE_LABEL[c.c] ?? c.c}`} onClick={() => setCell({ employment_id: r.employment_id, date: x.date })}><CodeChip code={c.c} title={`${CODE_LABEL[c.c] ?? c.c} · công ${c.r}/${c.s} phút${c.x ? ` · ${c.x} ngoại lệ` : ""}`} /></button> : null}
                              </td>
                            );
                          })}
                          <td className="px-2 py-1.5 text-right tabular-nums">{r.totals.scheduled.toLocaleString("vi-VN")}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{r.totals.actual.toLocaleString("vi-VN")}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{r.totals.paid_leave.toLocaleString("vi-VN")}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{r.totals.unpaid_leave.toLocaleString("vi-VN")}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{r.totals.ot.toLocaleString("vi-VN")}</td>
                          <td className={cn("px-2 py-1.5 text-right tabular-nums", r.totals.exceptions > 0 && "font-bold text-warning")}>{r.totals.exceptions}</td>
                          <td className="px-2 py-1.5 text-right">{r.confirmation ? <StatusBadge tone={r.confirmation.action === "confirmed" && r.confirmation.current ? "success" : "warning"}>{r.confirmation.action === "confirmed" ? (r.confirmation.current ? "Đã xác nhận" : "Bản cũ") : "Phản hồi"}</StatusBadge> : <span className="text-muted">-</span>}</td>
                        </tr>
                      ))}
                      {!d.rows.length ? <tr><td colSpan={d.dates.length + 10} className="p-4 text-sm text-muted">Không có nhân sự trong phạm vi lọc.</td></tr> : null}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2 text-xs text-muted">
                  <span>{state.page?.total ?? d.rows.length} người · Nguồn: bảng công hiện hành v{d.period.timesheet_version} (log gốc + lịch đã công bố + đơn đã duyệt)</span>
                  <span className="flex gap-1">
                    <Button size="sm" variant="ghost" disabledReason={stack.length ? null : "Đang ở trang đầu"} onClick={() => { const prev = stack.slice(0, -1); setStack(prev); setCursor(prev[prev.length - 1] ?? null); }}>Trước</Button>
                    <Button size="sm" variant="ghost" disabledReason={state.page?.next_cursor ? null : "Đã hết dữ liệu"} onClick={() => { const n = state.page?.next_cursor ?? null; if (n) { setStack([...stack, n]); setCursor(n); } }}>Sau</Button>
                  </span>
                </div>
              </Card>
              <div className="flex flex-wrap gap-2 text-xs" aria-label="Chú giải mã công">{d.legend.map((l) => <span key={l.code} className="inline-flex items-center gap-1"><CodeChip code={l.code} /> {l.label}</span>)}</div>
              <Notice tone="info">Quy tắc: không cộng chồng làm việc và nghỉ phép cùng một phút; mỗi ô có nguồn truy vết. Ngày công là quy đổi hiển thị từ phút.</Notice>
              <Modal open={confirm} onClose={() => setConfirm(false)} title={`Xác nhận bảng công ${d.period.period}`} footer={<><Button onClick={() => setConfirm(false)}>Huỷ</Button><Button variant="primary" icon={action === "confirm" ? <Send className="h-4 w-4" /> : <MessageSquareWarning className="h-4 w-4" />} loading={submit.pending} disabledReason={action === "dispute" && comment.trim().length < 10 ? "Nội dung phản hồi tối thiểu 10 ký tự" : null} onClick={() => void submit.run(d)}>{action === "confirm" ? "Xác nhận" : "Gửi phản hồi"}</Button></>}>
                <div className="space-y-3">
                  <p className="text-sm">Phiên bản bảng công v{d.period.timesheet_version}. Nếu bảng công tính lại sau khi bạn xác nhận, hệ thống yêu cầu xác nhận lại.</p>
                  <SegmentedControl label="Hành động" value={action} onChange={setAction} options={[{ key: "confirm", label: "Đồng ý" }, { key: "dispute", label: "Có sai sót" }]} />
                  <Field label="Nội dung (bắt buộc khi phản hồi sai sót)" htmlFor="ts-cmt"><Textarea id="ts-cmt" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
                  <ErrorNotice err={submit.error} />
                </div>
              </Modal>
            </>
          );
        }}
      </ApiState>
      <CellDrawer target={cell} onClose={() => setCell(null)} />
    </div>
  );
}
