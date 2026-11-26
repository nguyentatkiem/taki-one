"use client";
/**
 * S18 Làm thêm giờ và công tác: đề nghị, đồng ý, phê duyệt, thực tế, được trả là các cột riêng;
 * đối soát lấy khoảng làm từ log; vượt giới hạn hồ sơ → chuyển HR, không cắt giờ đã làm.
 * Công tác / làm từ xa là tab riêng, không trừ phép.
 */
import * as React from "react";
import { Briefcase, CheckCircle2, Clock, Gauge, Laptop, Plus, RefreshCw, Search, Settings2, UserCheck, Users } from "lucide-react";
import { Button, Card, DataTable, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Tabs, Textarea, cn, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ApprovalDialog, StatTile } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ErrorNotice, MinutesText, StatusTag, dmy, fieldErr, hm } from "./g3-shared";

interface OtItem {
  id: string; employment_id: string; employee_code: string; full_name: string; unit_name: string | null; business_date: string; requested_start: string; requested_end: string; requested_minutes: number; consent: string;
  approved_minutes: number | null; actual_minutes: number | null; payable_minutes: number | null; night_minutes: number | null; day_type: string; night: boolean; status: string; reason: string; escalation_reason: string | null;
  created_at: string; decided_at: string | null; reconciled_at: string | null; version: number;
  reconciliation: { actual_minutes: number; payable_minutes: number; night_minutes: number; intervals: { start: string; end: string }[]; limit_exceeded: boolean; outcome: string; created_at: string } | null;
  approval: { id: string; state: string; subject_hash: string; assignee_role: string | null; can_decide: boolean; can_decide_reason: string | null } | null;
}
interface Trip { id: string; employment_id: string; employee_code: string; full_name: string; unit_name: string | null; kind: string; date_from: string; date_to: string; destination: string | null; purpose: string; status: string; version: number; leave_deducted_entries: number; can_decide: boolean }
interface OtData { month: string; items: OtItem[]; trips: Trip[]; per_employee: { employment_id: string; employee_code: string; full_name: string; approved: number; actual: number; payable: number; limit_minutes: number | null; exceeded: boolean; remaining_minutes: number | null }[]; summary: Record<string, number>; policy: { name: string; monthly_limit_minutes: number | null; yearly_limit_minutes: number | null; verified: boolean; note: string; pay_note: string } | null; self_only: boolean }

const DAY_TYPE: Record<string, string> = { weekday: "Ngày thường", weekend: "Nghỉ hằng tuần", holiday: "Ngày lễ" };
const CONSENT: Record<string, string> = { given: "Đã đồng ý", pending: "Chờ đồng ý", declined: "Không đồng ý", not_required: "Không cần" };

function OtForm({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const { can, session } = useSession();
  const toast = useToast();
  const dir = useApi<{ employment_id: string; employee_code: string; full_name: string }[]>(open && can("overtime.approve") ? "/directory" : null);
  const [emp, setEmp] = React.useState("");
  const [date, setDate] = React.useState("");
  const [start, setStart] = React.useState("17:30");
  const [end, setEnd] = React.useState("19:30");
  const [reason, setReason] = React.useState("");
  const [consent, setConsent] = React.useState("pending");
  React.useEffect(() => { if (open) { setEmp(""); setDate(""); setReason(""); setConsent("pending"); } }, [open]);
  const save = useAction(async (key) => {
    const r = await api.post<{ escalated_to_hr: boolean; requested_minutes: number }>("/overtime-requests", { ...(emp ? { employment_id: emp } : {}), business_date: date, start, end, end_day: end <= start ? 1 : 0, reason: reason.trim(), consent }, key);
    toast.push({ tone: r.data.escalated_to_hr ? "warning" : "success", title: `Đã gửi đề nghị ${r.data.requested_minutes} phút`, detail: r.data.escalated_to_hr ? "Dự kiến vượt giới hạn tháng: chuyển HR duyệt" : "Phút đề nghị chưa phải phút được trả" });
    onSaved();
    onClose();
    return r;
  });
  const err = save.error;
  return (
    <Modal open={open} onClose={onClose} title="Đề nghị làm thêm giờ" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={!date ? "Chọn ngày" : reason.trim().length < 5 ? "Nhập nội dung (tối thiểu 5 ký tự)" : !emp && !session?.current?.self ? "Chọn nhân sự" : null} onClick={() => void save.run()}>Gửi đề nghị</Button></>}>
      <div className="space-y-3">
        {can("overtime.approve") ? (
          <Field label="Nhân sự" htmlFor="ot-emp" hint="Để trống = đề nghị cho chính tôi">
            <Select id="ot-emp" value={emp} onChange={(e) => setEmp(e.target.value)}><option value="">Chính tôi</option>{(dir.data ?? []).map((x) => <option key={x.employment_id} value={x.employment_id}>{x.employee_code} {x.full_name}</option>)}</Select>
          </Field>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Ngày làm thêm" htmlFor="ot-d" required error={fieldErr(err, "business_date")}><Input id="ot-d" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Từ" htmlFor="ot-s" error={fieldErr(err, "start")}><Input id="ot-s" type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Đến (nhỏ hơn = hôm sau)" htmlFor="ot-e" error={fieldErr(err, "end")}><Input id="ot-e" type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        {emp ? <Field label="Sự đồng ý của người lao động" htmlFor="ot-c"><Select id="ot-c" value={consent} onChange={(e) => setConsent(e.target.value)}><option value="pending">Chờ người lao động đồng ý</option><option value="given">Người lao động đã đồng ý</option><option value="not_required">Không cần theo quy chế</option></Select></Field> : null}
        <Field label="Nội dung" htmlFor="ot-r" required error={fieldErr(err, "reason")}><Textarea id="ot-r" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorNotice err={err} />
      </div>
    </Modal>
  );
}

function TripForm({ open, onClose, kind, onSaved }: { open: boolean; onClose: () => void; kind: "business_trip" | "remote"; onSaved: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const dir = useApi<{ employment_id: string; employee_code: string; full_name: string }[]>(open && (can("leave.approve") || can("overtime.approve")) ? "/directory" : null);
  const [emp, setEmp] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [dest, setDest] = React.useState("");
  const [purpose, setPurpose] = React.useState("");
  React.useEffect(() => { if (open) { setEmp(""); setFrom(""); setTo(""); setDest(""); setPurpose(""); } }, [open]);
  const save = useAction(async (key) => {
    const r = await api.post("/business-trips", { ...(emp ? { employment_id: emp } : {}), kind, date_from: from, date_to: to || from, destination: dest.trim() || undefined, purpose: purpose.trim() }, key);
    toast.push({ tone: "success", title: "Đã gửi, chờ quản lý duyệt (không trừ phép)" });
    onSaved();
    onClose();
    return r;
  });
  return (
    <Modal open={open} onClose={onClose} title={kind === "remote" ? "Đăng ký làm việc từ xa" : "Đăng ký công tác"} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} disabledReason={!from ? "Chọn ngày" : purpose.trim().length < 5 ? "Nhập mục đích (tối thiểu 5 ký tự)" : null} onClick={() => void save.run()}>Gửi</Button></>}>
      <div className="space-y-3">
        {dir.data ? <Field label="Nhân sự" htmlFor="tr-emp"><Select id="tr-emp" value={emp} onChange={(e) => setEmp(e.target.value)}><option value="">Chính tôi</option>{dir.data.map((x) => <option key={x.employment_id} value={x.employment_id}>{x.employee_code} {x.full_name}</option>)}</Select></Field> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Từ ngày" htmlFor="tr-f" required><Input id="tr-f" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Đến ngày" htmlFor="tr-t"><Input id="tr-t" type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        {kind === "business_trip" ? <Field label="Nơi đến" htmlFor="tr-d"><Input id="tr-d" value={dest} onChange={(e) => setDest(e.target.value)} /></Field> : null}
        <Field label="Mục đích" htmlFor="tr-p" required error={fieldErr(save.error, "purpose")}><Textarea id="tr-p" rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)} /></Field>
        <ErrorNotice err={save.error} />
      </div>
    </Modal>
  );
}

export function OvertimeCenter() {
  const { can } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ month: "", tab: "ot", sel: "", status: "", q: "" });
  const state = useApi<OtData>(`/overtime-requests${qs({ month: f.month || null, status: f.status || null, q: f.q || null })}`);
  const month = f.month || state.data?.month || "";
  const [form, setForm] = React.useState(false);
  const [trip, setTrip] = React.useState<"business_trip" | "remote" | null>(null);
  const [decide, setDecide] = React.useState<OtItem | null>(null);
  const recon = useAction(async (key, body: Record<string, string>) => {
    const r = await api.post<{ results: { id: string; actual_minutes?: number; payable_minutes?: number; status?: string; limit_exceeded?: boolean; skipped?: boolean }[] }>("/overtime-reconciliations", body, key);
    const esc = r.data.results.filter((x) => x.limit_exceeded).length;
    toast.push({ tone: esc ? "warning" : "success", title: `Đã đối soát ${r.data.results.length} đề nghị với log thực tế`, detail: esc ? `${esc} đề nghị vượt giới hạn: đã chuyển HR, giữ nguyên giờ đã làm` : undefined });
    state.reload();
    return r;
  });
  const doDecide = useAction(async (key, it: OtItem, dec: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => {
    const r = await api.post(`/overtime-requests/${it.id}/decide`, dec, key);
    toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã duyệt OT; phút được trả xác định sau khi đối soát" : "Đã từ chối đề nghị OT" });
    setDecide(null);
    state.reload();
    return r;
  });
  const consent = useAction(async (key, it: OtItem, v: "given" | "declined") => {
    const r = await api.post(`/overtime-requests/${it.id}/consent`, { consent: v, expected_version: it.version }, key);
    state.reload();
    return r;
  });
  const decideTrip = useAction(async (key, t: Trip, decision: "approved" | "rejected") => {
    const r = await api.post(`/business-trips/${t.id}/decide`, { decision, reason: decision === "rejected" ? "Không phù hợp kế hoạch công việc" : undefined, expected_version: t.version }, key);
    toast.push({ tone: "success", title: decision === "approved" ? "Đã duyệt; bảng công tính đủ theo lịch, không trừ phép" : "Đã từ chối" });
    state.reload();
    return r;
  });
  const cols: Column<OtItem>[] = [
    { key: "business_date", header: "Ngày", sticky: true, cell: (r) => <span><b className="text-navy">{dmy(r.business_date)}</b><span className="block text-xs text-muted">{r.employee_code} · {r.full_name}</span></span> },
    { key: "reason", header: "Nội dung", cell: (r) => <span className="line-clamp-2 max-w-[220px] text-sm">{r.reason}</span> },
    { key: "requested", header: "Đề nghị", align: "right", cell: (r) => <MinutesText v={r.requested_minutes} /> },
    { key: "consent", header: "Đồng ý", cell: (r) => <StatusBadge tone={r.consent === "given" || r.consent === "not_required" ? "success" : r.consent === "declined" ? "danger" : "warning"}>{CONSENT[r.consent] ?? r.consent}</StatusBadge> },
    { key: "approved", header: "Phê duyệt", align: "right", cell: (r) => <MinutesText v={r.approved_minutes} /> },
    { key: "actual", header: "Thực tế", align: "right", cell: (r) => <MinutesText v={r.actual_minutes} /> },
    { key: "payable", header: "Được trả", align: "right", cell: (r) => <MinutesText v={r.payable_minutes} /> },
    { key: "night", header: "Ban đêm", align: "right", cell: (r) => (r.night_minutes === null ? <span className="text-muted">-</span> : <MinutesText v={r.night_minutes} />) },
    { key: "status", header: "Trạng thái", cell: (r) => <StatusTag status={r.status} /> }
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Field label="Tháng" htmlFor="ot-month"><Input id="ot-month" type="month" className="w-44" value={month} onChange={(e) => setF({ month: e.target.value || null, sel: null })} /></Field>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={can("overtime.approve") || can("self.portal") ? null : "Bạn không có quyền đề nghị OT"} onClick={() => setForm(true)}>Đề nghị OT</Button>
          <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} loading={recon.pending} disabledReason={can("overtime.approve") || can("time.review") ? null : "Cần quyền duyệt OT hoặc rà soát công"} onClick={() => void recon.run(f.sel ? { overtime_request_id: f.sel } : { period: month })}>Đối soát thực tế{f.sel ? "" : " cả tháng"}</Button>
        </div>
      </div>
      <Tabs value={f.tab} onChange={(v) => setF({ tab: v })} tabs={[{ key: "ot", label: <span className="flex items-center gap-1.5"><Clock className="h-4 w-4" />Làm thêm giờ (OT)</span> }, { key: "trip", label: <span className="flex items-center gap-1.5"><Briefcase className="h-4 w-4" />Công tác</span> }, { key: "remote", label: <span className="flex items-center gap-1.5"><Laptop className="h-4 w-4" />Làm việc từ xa</span> }]} />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => {
          if (f.tab !== "ot") {
            const kind = f.tab === "remote" ? "remote" : "business_trip";
            const list = d.trips.filter((t) => t.kind === kind);
            return (
              <Card title={kind === "remote" ? "Làm việc từ xa" : "Công tác"} subtitle="Trạng thái công việc, không trừ phép; bảng công tính đủ theo lịch ca" icon={kind === "remote" ? <Laptop className="h-5 w-5" /> : <Briefcase className="h-5 w-5" />} actions={<Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setTrip(kind)}>Đăng ký</Button>}>
                {list.length ? (
                  <ul className="divide-y divide-border">
                    {list.map((t) => (
                      <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                        <span><b className="text-navy">{t.employee_code} {t.full_name}</b> · {dmy(t.date_from)} → {dmy(t.date_to)}{t.destination ? ` · ${t.destination}` : ""}<span className="block text-xs text-muted">{t.purpose} · {t.leave_deducted_entries ? "có bút toán phép trùng ngày (kiểm tra)" : "không trừ phép"}</span></span>
                        <span className="flex items-center gap-2"><StatusTag status={t.status} />{t.status === "submitted" ? <><Button size="sm" variant="primary" loading={decideTrip.pending} disabledReason={t.can_decide ? null : "Bạn không thể duyệt đăng ký này"} onClick={() => void decideTrip.run(t, "approved")}>Duyệt</Button><Button size="sm" variant="ghost" disabledReason={t.can_decide ? null : "Bạn không thể duyệt đăng ký này"} onClick={() => void decideTrip.run(t, "rejected")}>Từ chối</Button></> : null}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Chưa có đăng ký trong tháng.</p>}
              </Card>
            );
          }
          const sel = d.items.find((i) => i.id === f.sel) ?? d.items.find((i) => i.reconciliation) ?? d.items[0] ?? null;
          const lim = sel ? d.per_employee.find((p) => p.employment_id === sel.employment_id) : null;
          return (
            <div className="space-y-4">
              {sel ? (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                  <StatTile label="Đề nghị OT" value={`${sel.requested_minutes} phút`} hint="Đăng ký làm thêm" icon={<Clock className="h-5 w-5" />} />
                  <StatTile label="Đồng ý OT" value={sel.consent === "given" || sel.consent === "not_required" ? `${sel.requested_minutes} phút` : CONSENT[sel.consent]} hint="Người lao động đồng ý" icon={<Users className="h-5 w-5" />} tone={sel.consent === "given" ? "neutral" : "warn"} />
                  <StatTile label="Phê duyệt OT" value={sel.approved_minutes === null ? "Chưa duyệt" : `${sel.approved_minutes} phút`} hint="Người có quyền phê duyệt" icon={<CheckCircle2 className="h-5 w-5" />} />
                  <StatTile label="Thời gian thực tế" value={sel.actual_minutes === null ? "Chưa đối soát" : `${sel.actual_minutes} phút`} hint="Ghi nhận từ chấm công" icon={<Gauge className="h-5 w-5" />} />
                  <StatTile label="Thời gian được trả" value={sel.payable_minutes === null ? "N/A" : `${sel.payable_minutes} phút`} hint="Sau đối soát" icon={<UserCheck className="h-5 w-5" />} tone="good" />
                </div>
              ) : null}
              {sel ? (
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                  <Card title="Chi tiết đề nghị làm thêm giờ" icon={<Clock className="h-5 w-5" />} actions={<StatusTag status={sel.status} />}>
                    <KeyValue items={[
                      { label: "Mã đề nghị", value: sel.id },
                      { label: "Người làm thêm", value: `${sel.employee_code} · ${sel.full_name}` },
                      { label: "Đơn vị", value: sel.unit_name ?? "N/A" },
                      { label: "Ngày / loại ngày", value: `${dmy(sel.business_date)} · ${DAY_TYPE[sel.day_type] ?? sel.day_type}` },
                      { label: "Khung giờ", value: `${hm(sel.requested_start)} - ${hm(sel.requested_end)}` },
                      { label: "Nội dung", value: sel.reason }
                    ]} />
                    {sel.escalation_reason ? <Notice tone="warning" title="Vượt giới hạn, đã chuyển HR" className="mt-3">{sel.escalation_reason}</Notice> : null}
                    <div className="mt-3 flex flex-wrap gap-2">
                      {sel.approval?.state === "pending" ? <Button variant="primary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={sel.approval.can_decide ? null : sel.approval.can_decide_reason} onClick={() => setDecide(sel)}>Duyệt kết quả</Button> : null}
                      {d.self_only && ["submitted", "escalated"].includes(sel.status) && sel.consent === "pending" ? <><Button size="sm" variant="secondary" loading={consent.pending} onClick={() => void consent.run(sel, "given")}>Tôi đồng ý làm thêm</Button><Button size="sm" variant="ghost" loading={consent.pending} onClick={() => void consent.run(sel, "declined")}>Không đồng ý</Button></> : null}
                    </div>
                  </Card>
                  <Card title="Giới hạn và chính sách (có thể cấu hình)" icon={<Settings2 className="h-5 w-5" />}>
                    <KeyValue items={[
                      { label: "Giới hạn OT tháng", value: d.policy?.monthly_limit_minutes != null ? `${d.policy.monthly_limit_minutes} phút` : "Chưa cấu hình" },
                      { label: "Đã duyệt trong tháng", value: lim ? `${lim.approved} phút` : "N/A" },
                      { label: "Thực tế trong tháng", value: lim ? `${lim.actual} phút` : "N/A" },
                      { label: "Còn lại trong tháng", value: lim?.remaining_minutes != null ? `${lim.remaining_minutes} phút` : "N/A" }
                    ]} />
                    {lim?.exceeded ? <p className="mt-2 text-sm font-semibold text-danger">Đã vượt giới hạn: HR xử lý nghĩa vụ và quy trình; giờ đã làm vẫn ghi nhận đủ.</p> : null}
                    <p className="mt-2 text-xs text-muted">{d.policy?.pay_note} {d.policy && !d.policy.verified ? d.policy.note : ""}</p>
                  </Card>
                  <Card title="Quy trình và kết quả đối soát" icon={<RefreshCw className="h-5 w-5" />}>
                    <ol className="space-y-2 text-sm">
                      {[["Đề nghị", `${sel.requested_minutes} phút · ${dmy(sel.created_at)}`, true], ["Đồng ý", CONSENT[sel.consent] ?? sel.consent, sel.consent === "given" || sel.consent === "not_required"], ["Phê duyệt", sel.approved_minutes === null ? "Chưa duyệt" : `${sel.approved_minutes} phút${sel.decided_at ? ` · ${dmy(sel.decided_at)}` : ""}`, sel.approved_minutes !== null], ["Thực tế", sel.actual_minutes === null ? "Chưa đối soát" : `${sel.actual_minutes} phút${sel.reconciliation?.intervals.length ? ` · ghi nhận ${sel.reconciliation.intervals.map((x) => `${hm(x.start)}-${hm(x.end)}`).join(", ")}` : ""}`, sel.actual_minutes !== null]].map(([l, v, ok]) => (
                        <li key={String(l)} className="flex items-start gap-2"><span className={cn("mt-0.5 h-4 w-4 shrink-0 rounded-full border-2", ok ? "border-success bg-success" : "border-border-strong")} aria-hidden /><span><b className="text-navy">{l as string}</b><span className="block text-xs text-muted">{v as string}</span></span></li>
                      ))}
                    </ol>
                    <div className="mt-3 rounded-md bg-subtle p-2 text-xs">
                      <p>OT thường: <b>{(sel.payable_minutes ?? 0) - (sel.night_minutes ?? 0)} phút</b> · OT ban đêm: <b>{sel.night_minutes ?? 0} phút</b></p>
                      <p className="text-muted">Phút đề nghị không phải giờ đã làm; phút được trả chỉ tính phần thực tế trong khoảng đã duyệt.</p>
                    </div>
                  </Card>
                </div>
              ) : null}
              <Card title={`Danh sách làm thêm giờ tháng ${d.month.slice(5)}/${d.month.slice(0, 4)}`} icon={<Clock className="h-5 w-5" />}
                actions={<div className="flex flex-wrap gap-2"><Select aria-label="Lọc trạng thái" className="h-8 w-44" value={f.status} onChange={(e) => setF({ status: e.target.value || null })}><option value="">Tất cả trạng thái</option><option value="submitted">Chờ duyệt</option><option value="approved">Đã duyệt</option><option value="reconciled">Đã đối soát</option><option value="escalated">Vượt giới hạn</option><option value="rejected">Từ chối</option></Select><label className="relative"><Search className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-muted" aria-hidden /><Input aria-label="Tìm theo mã, nội dung" className="h-8 w-48 pl-8" placeholder="Tìm theo mã, nội dung..." value={f.q} onChange={(e) => setF({ q: e.target.value || null })} /></label></div>}>
                <DataTable columns={cols} rows={d.items} rowKey={(r) => r.id} onRowClick={(r) => setF({ sel: r.id })} selected={sel ? [sel.id] : []} dense
                  footer={{ total: d.items.length, source: "Đề nghị OT + đối soát log chấm công" }}
                  mobileCard={(r) => <div className="text-sm"><b className="text-navy">{dmy(r.business_date)} · {r.employee_code}</b><p className="text-xs text-muted">{r.reason}</p><p className="mt-1">Đề nghị {r.requested_minutes} · Duyệt {r.approved_minutes ?? "-"} · Thực tế {r.actual_minutes ?? "-"} · Trả {r.payable_minutes ?? "-"}</p><StatusTag status={r.status} /></div>} />
              </Card>
              <p className="text-xs text-muted">Lưu ý: OT đề nghị không phải giờ đã làm; tách riêng giới hạn OT, bước đồng ý và cách trả lương (trả tiền, nghỉ bù hoặc kết hợp) theo cấu hình của đơn vị.</p>
              {decide?.approval ? (
                <ApprovalDialog open onClose={() => setDecide(null)} pending={doDecide.pending} allowApprove={decide.approval.can_decide} approveDisabledReason={decide.approval.can_decide_reason}
                  subject={{ title: `Duyệt làm thêm giờ ${decide.employee_code}`, target: `${dmy(decide.business_date)} · ${hm(decide.requested_start)}-${hm(decide.requested_end)}`, version: decide.version, hash: decide.approval.subject_hash,
                    totals: [{ label: "Đề nghị", value: `${decide.requested_minutes} phút` }, { label: "Đồng ý", value: CONSENT[decide.consent] }, { label: "Loại ngày", value: DAY_TYPE[decide.day_type] ?? decide.day_type }],
                    blockers: decide.consent === "pending" || decide.consent === "declined" ? ["Người lao động chưa đồng ý làm thêm"] : [], warnings: decide.escalation_reason ? [decide.escalation_reason] : [] }}
                  onDecide={(x) => void doDecide.run(decide, x)} />
              ) : null}
            </div>
          );
        }}
      </ApiState>
      <OtForm open={form} onClose={() => setForm(false)} onSaved={state.reload} />
      <TripForm open={trip !== null} onClose={() => setTrip(null)} kind={trip ?? "business_trip"} onSaved={state.reload} />
    </div>
  );
}
