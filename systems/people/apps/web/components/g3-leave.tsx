"use client";
/**
 * S17 Nghỉ phép và số dư: số dư từ sổ phép (ledger) có công thức, lịch nghỉ đội theo tháng (không lộ lý do nhạy cảm),
 * form xin nghỉ tính thời lượng theo ca rồi mới gửi (nửa ngày chọn giờ cụ thể), duyệt/từ chối theo mã phiên bản, huỷ giải phóng giữ chỗ.
 * Hết phép không tự chuyển nghỉ không lương: người dùng phải chọn loại nghỉ khác.
 */
import * as React from "react";
import { BookOpen, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Database, Lock, Plane, Plus, Undo2 } from "lucide-react";
import { Button, Card, ConfirmDialog, Drawer, Field, Input, Notice, SegmentedControl, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ApprovalDialog, StatTile } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ErrorNotice, StatusTag, WD, dmy, fieldErr, hm } from "./g3-shared";

interface Balance { leave_type_id: string; code: string; name: string; minutes: { opening: number; accrual: number; carryover: number; adjustment: number; taken: number; reserved: number; expired: number; available: number }; days: Record<string, string>; formula: string }
interface LedgerRow { id: string; kind: string; minutes: number; signed_minutes: number; effective_date: string; source_type: string; source_id: string; operation: string; note: string | null; running_available_days: string }
interface MyRequest { id: string; type_name: string; type_code: string; start_at: string; end_at: string; minutes: number; days: string; status: string; reason_private: string | null; decision_reason: string | null; version: number; can_cancel: boolean }
interface BalanceData { employee: { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; minutes_per_day: number } | null; balances: Balance[]; ledger: LedgerRow[]; requests: MyRequest[]; leave_types: { id: string; code: string; name: string; paid: boolean; deducts_balance: boolean; requires_document: boolean }[]; message?: string }
interface CalItem { id: string; employment_id: string; employee_code: string; full_name: string; unit_name: string | null; type_code: string | null; label: string; start_at: string; end_at: string; minutes: number; status: string; reason_private: string | null; version: number; approval: { id: string; subject_hash: string; state: string; can_decide: boolean; can_decide_reason: string | null } | null }
interface CalData { month: string; items: CalItem[]; pending: CalItem[]; holidays: { date: string; name: string; paid: boolean }[]; self_only: boolean }
interface Preview { start_at: string; end_at: string; minutes: number; days: { date: string; shift_code: string | null; scheduled: number; minutes: number; note: string | null }[]; balance: { available_minutes: number; reserved_minutes: number; after_minutes: number } | null; sufficient: boolean; shortfall_minutes: number; overlaps: { id: string; status: string }[]; locked_dates: string[]; can_submit: boolean; blockers: string[] }

const KIND_LABEL: Record<string, string> = { opening: "Mở đầu", accrual: "Tích luỹ", carryover: "Chuyển năm", adjustment: "Điều chỉnh", taken: "Đã nghỉ", reserve: "Giữ chỗ", release: "Giải phóng", expire: "Hết hạn" };
const KIND_TONE: Record<string, "info" | "success" | "danger" | "ai" | "neutral" | "warning"> = { opening: "info", accrual: "success", taken: "danger", reserve: "ai", release: "neutral", adjustment: "warning", carryover: "info", expire: "neutral" };

function monthAdd(m: string, n: number) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
function calendarDays(month: string): string[] {
  const first = `${month}-01`;
  const wd = new Date(`${first}T00:00:00Z`).getUTCDay();
  const start = new Date(Date.parse(`${first}T00:00:00Z`) - ((wd + 6) % 7) * 86_400_000);
  return Array.from({ length: 42 }, (_, i) => new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10));
}
function localDate(iso: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(iso));
}

function LeaveForm({ data, empId, onSaved }: { data: BalanceData; empId: string | null; onSaved: () => void }) {
  const toast = useToast();
  const { session } = useSession();
  const today = session?.now ? localDate(session.now) : "";
  const types = data.leave_types;
  const [type, setType] = React.useState(types.find((t) => t.code === "AL")?.id ?? types[0]?.id ?? "");
  const [mode, setMode] = React.useState<"full" | "hours">("full");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [st, setSt] = React.useState("13:30");
  const [et, setEt] = React.useState("17:30");
  const [reason, setReason] = React.useState("");
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [perr, setPerr] = React.useState<ApiError | null>(null);
  const body = React.useMemo(() => ({ leave_type_id: type, ...(empId && empId !== session?.current?.self?.employment_id ? { employment_id: empId } : {}), date_from: from, date_to: mode === "hours" ? from : to || from, ...(mode === "hours" ? { start_time: st, end_time: et } : {}) }), [type, empId, from, to, mode, st, et, session]);
  React.useEffect(() => {
    if (!from || !type) { setPreview(null); return; }
    let alive = true;
    const t = setTimeout(() => {
      api.post<Preview>("/leave-requests/preview", body).then((r) => { if (alive) { setPreview(r.data); setPerr(null); } }).catch((e) => { if (alive) { setPreview(null); setPerr(e as ApiError); } });
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [body, from, type]);
  const submit = useAction(async (key) => {
    const r = await api.post<{ minutes: number }>("/leave-requests", { ...body, expected_minutes: preview?.minutes ?? 0, reason_private: reason.trim() || undefined }, key);
    toast.push({ tone: "success", title: `Đã gửi đơn ${r.data.minutes} phút, đang giữ chỗ chờ duyệt` });
    setFrom(""); setTo(""); setReason(""); setPreview(null);
    onSaved();
    return r;
  });
  const sel = types.find((t) => t.id === type);
  const err = submit.error ?? perr;
  const ctxOpts = (submit.error?.details as { options?: { leave_type_id: string; label: string }[] } | undefined)?.options;
  return (
    <div className="space-y-3">
      <Field label="Loại nghỉ" htmlFor="lv-type" required error={fieldErr(err, "leave_type_id")}>
        <Select id="lv-type" value={type} onChange={(e) => setType(e.target.value)}>{types.map((t) => <option key={t.id} value={t.id}>{t.name}{t.deducts_balance ? "" : " (không trừ phép)"}</option>)}</Select>
      </Field>
      <SegmentedControl label="Hình thức nghỉ" value={mode} onChange={setMode} options={[{ key: "full", label: "Theo ngày" }, { key: "hours", label: "Theo giờ (nửa ngày)" }]} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={mode === "hours" ? "Ngày nghỉ" : "Từ ngày"} htmlFor="lv-from" required error={fieldErr(err, "date_from")}><Input id="lv-from" type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        {mode === "full" ? <Field label="Đến ngày" htmlFor="lv-to" error={fieldErr(err, "date_to")}><Input id="lv-to" type="date" min={from || today} value={to} onChange={(e) => setTo(e.target.value)} /></Field> : (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Từ giờ" htmlFor="lv-st"><Input id="lv-st" type="time" value={st} onChange={(e) => setSt(e.target.value)} /></Field>
            <Field label="Đến giờ" htmlFor="lv-et" error={fieldErr(err, "end_time")}><Input id="lv-et" type="time" value={et} onChange={(e) => setEt(e.target.value)} /></Field>
          </div>
        )}
      </div>
      <Field label="Thời lượng (tính theo lịch ca, không tự đoán theo buổi)" htmlFor="lv-min"><Input id="lv-min" readOnly value={preview ? `${preview.minutes} phút` : ""} placeholder="Chọn ngày để tính" suffix="phút" /></Field>
      <Field label="Ghi chú riêng tư (chỉ người duyệt và HR có quyền xem)" htmlFor="lv-rs"><Textarea id="lv-rs" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      {preview ? (
        <div className="rounded-lg border border-border bg-subtle/50 p-3 text-sm" aria-live="polite">
          <p className="mb-1 flex items-center gap-2 font-semibold text-navy"><CalendarDays className="h-4 w-4" aria-hidden />Kiểm tra trùng lịch {preview.blockers.length ? <StatusBadge tone="danger">Chưa gửi được</StatusBadge> : <StatusBadge tone="success">Hợp lệ</StatusBadge>}</p>
          <ul className="space-y-0.5 text-xs">
            {preview.days.map((d) => <li key={d.date}>{WD[new Date(`${d.date}T00:00:00Z`).getUTCDay()]} {dmy(d.date)}: {d.shift_code ? `ca ${d.shift_code} (${d.scheduled} phút) → nghỉ ${d.minutes} phút` : "không có ca"}{d.note ? ` · ${d.note}` : ""}</li>)}
          </ul>
          {preview.balance ? <p className="mt-1 text-xs">Khả dụng {preview.balance.available_minutes} phút → sau đơn {preview.balance.after_minutes} phút.</p> : <p className="mt-1 text-xs">Loại nghỉ này không trừ số dư phép.</p>}
          {preview.blockers.map((b) => <p key={b} className="mt-1 text-xs text-danger">{b}</p>)}
        </div>
      ) : null}
      {ctxOpts?.length ? <Notice tone="warning" title="Không đủ số dư">Bạn có thể chọn: {ctxOpts.map((o) => <Button key={o.leave_type_id} size="sm" variant="link" onClick={() => setType(o.leave_type_id)}>{o.label}</Button>)}</Notice> : null}
      {sel?.requires_document ? <p className="text-xs text-muted">Loại nghỉ này cần giấy tờ; hồ sơ được lưu riêng, không hiển thị trên lịch đội.</p> : null}
      <ErrorNotice err={err} />
      <Button variant="primary" className="w-full" icon={<Plane className="h-4 w-4" />} loading={submit.pending} disabledReason={!from ? "Chọn ngày nghỉ" : !preview ? "Đang tính thời lượng" : !preview.can_submit ? preview.blockers[0] ?? "Chưa hợp lệ" : null} onClick={() => void submit.run()}>Xin nghỉ</Button>
    </div>
  );
}

export function LeaveCenter() {
  const { can, session } = useSession();
  const toast = useToast();
  const isApprover = can("leave.approve");
  const [f, setF] = useUrlState({ month: "", emp: "" });
  const nowMonth = session?.now ? localDate(session.now).slice(0, 7) : "";
  const month = f.month || nowMonth;
  const bal = useApi<BalanceData>(`/leave-balances${qs({ employment_id: f.emp || null })}`);
  const cal = useApi<CalData>(month ? `/leave-requests${qs({ month })}` : null);
  const dir = useApi<{ employment_id: string; employee_code: string; full_name: string }[]>(isApprover || can("time.read") ? "/directory" : null);
  const [decide, setDecide] = React.useState<CalItem | null>(null);
  const [cancel, setCancel] = React.useState<MyRequest | null>(null);
  const [ledgerOpen, setLedgerOpen] = React.useState(false);
  const [pendingOpen, setPendingOpen] = React.useState(false);
  const reload = () => { bal.reload(); cal.reload(); };
  const doDecide = useAction(async (key, item: CalItem, dec: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => {
    const r = await api.post(`/leave-requests/${item.id}/decide`, dec, key);
    toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã duyệt đơn nghỉ, sổ phép ghi một lần" : "Đã từ chối và giải phóng giữ chỗ" });
    setDecide(null);
    reload();
    return r;
  });
  const doCancel = useAction(async (key, r0: MyRequest, reason: string) => {
    const r = await api.post<{ released_minutes: number; reversed_minutes: number }>(`/leave-requests/${r0.id}/cancel`, { reason, expected_version: r0.version }, key);
    toast.push({ tone: "success", title: `Đã huỷ đơn: giải phóng ${r.data.released_minutes} phút giữ chỗ${r.data.reversed_minutes ? `, hoàn ${r.data.reversed_minutes} phút` : ""}` });
    setCancel(null);
    reload();
    return r;
  });
  return (
    <div className="space-y-4">
      {isApprover || can("time.read") ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Xem sổ phép của" htmlFor="lv-emp">
            <Select id="lv-emp" className="w-72" value={f.emp} onChange={(e) => setF({ emp: e.target.value || null })}>
              <option value="">{session?.current?.self ? `Của tôi (${session.current.self.employee_code})` : "Chọn nhân sự"}</option>
              {(dir.data ?? []).map((x) => <option key={x.employment_id} value={x.employment_id}>{x.employee_code} {x.full_name}</option>)}
            </Select>
          </Field>
        </div>
      ) : null}
      <MetaBar meta={bal.meta} onRefresh={bal.reload} />
      <ApiState state={bal}>
        {(b) => {
          if (!b.employee) return <Notice tone="info" title="Chưa chọn nhân sự">{b.message}</Notice>;
          const al = b.balances.find((x) => x.code === "AL") ?? b.balances[0];
          return (
            <>
              {al ? (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                  <StatTile label="Số dư đầu kỳ" value={`${al.days.opening} ngày`} icon={<Database className="h-5 w-5" />} />
                  <StatTile label="Tích luỹ trong kỳ" value={`${al.days.accrual} ngày`} icon={<Plus className="h-5 w-5" />} />
                  <StatTile label="Đã sử dụng" value={`${al.days.taken} ngày`} icon={<CheckCircle2 className="h-5 w-5" />} />
                  <StatTile label="Đang giữ chỗ" value={`${al.days.reserved} ngày`} icon={<Lock className="h-5 w-5" />} />
                  <StatTile label="Số dư khả dụng" value={`${al.days.available} ngày`} hint={`= ${al.formula.split("=")[0].trim()} · ${al.minutes.available} phút`} tone="good" icon={<BookOpen className="h-5 w-5" />} />
                </div>
              ) : null}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_400px]">
                <div className="space-y-4">
                  <Card title={`Lịch nghỉ ${month ? `tháng ${month.slice(5)}/${month.slice(0, 4)}` : ""}`} icon={<CalendarDays className="h-5 w-5" />}
                    actions={<div className="flex items-center gap-1"><Button size="sm" variant="ghost" aria-label="Tháng trước" icon={<ChevronLeft className="h-4 w-4" />} onClick={() => setF({ month: monthAdd(month, -1) })} /><Button size="sm" variant="secondary" onClick={() => setF({ month: null })}>Hôm nay</Button><Button size="sm" variant="ghost" aria-label="Tháng sau" icon={<ChevronRight className="h-4 w-4" />} onClick={() => setF({ month: monthAdd(month, 1) })} /></div>}>
                    <ApiState state={cal} skeletonRows={4}>
                      {(c) => {
                        const hol = new Map(c.holidays.map((h) => [h.date, h]));
                        return (
                          <div>
                            <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border border-border bg-border text-xs">
                              {["Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ Nhật"].map((w, i) => <div key={w} className={cn("bg-table-head px-1 py-1.5 text-center font-semibold", i >= 5 && "text-danger")}>{w}</div>)}
                              {calendarDays(month).map((d) => {
                                const inMonth = d.slice(0, 7) === month;
                                const items = c.items.filter((x) => localDate(x.start_at) <= d && d <= localDate(new Date(Date.parse(x.end_at) - 1).toISOString()));
                                const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
                                return (
                                  <div key={d} className={cn("min-h-[64px] bg-surface p-1", !inMonth && "bg-subtle/60 text-muted", (wd === 0 || wd === 6) && "bg-subtle/40", hol.has(d) && "bg-danger-soft")}>
                                    <p className={cn("text-[11px] font-semibold", wd === 0 && "text-danger")}>{dmy(d).slice(0, 5)}</p>
                                    {hol.has(d) ? <p className="truncate text-[10px] text-danger">{hol.get(d)!.name}</p> : null}
                                    {items.slice(0, 3).map((x) => <p key={x.id} title={`${x.employee_code} ${x.label}`} className={cn("mt-0.5 truncate rounded px-1 text-[10px]", x.status === "approved" ? "bg-primary-soft text-primary" : "bg-ai-soft text-ai")}>{c.self_only ? "" : `${x.employee_code} · `}{x.minutes < 480 ? "½ " : ""}{x.status === "approved" ? x.label : "Chờ duyệt"}</p>)}
                                    {items.length > 3 ? <p className="text-[10px] text-muted">+{items.length - 3}</p> : null}
                                  </div>
                                );
                              })}
                            </div>
                            <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted">
                              <span className="flex items-center gap-1"><span className="h-3 w-3 rounded bg-primary-soft" aria-hidden />Nghỉ đã duyệt</span>
                              <span className="flex items-center gap-1"><span className="h-3 w-3 rounded bg-ai-soft" aria-hidden />Giữ chỗ (chờ duyệt)</span>
                              <span className="flex items-center gap-1"><span className="h-3 w-3 rounded bg-danger-soft" aria-hidden />Ngày lễ có lương</span>
                              <span className="flex items-center gap-1"><span className="h-3 w-3 rounded bg-subtle" aria-hidden />Không làm việc</span>
                            </div>
                            {!c.self_only ? <p className="mt-1 text-xs text-muted">Lịch đội chỉ hiện tình trạng vắng; loại nghỉ nhạy cảm hiển thị “lý do riêng”.</p> : null}
                          </div>
                        );
                      }}
                    </ApiState>
                  </Card>
                  <Card title={`Sổ phép (ledger) · ${b.employee.employee_code} ${b.employee.full_name}`} icon={<BookOpen className="h-5 w-5" />} actions={<Button size="sm" variant="secondary" onClick={() => setLedgerOpen(true)}>Xem sổ phép</Button>} bodyClassName="p-0">
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <caption className="sr-only">Bút toán sổ phép gần nhất</caption>
                        <thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Ngày hiệu lực</th><th className="px-3 py-2 text-left">Loại giao dịch</th><th className="px-3 py-2 text-left">Nguồn</th><th className="px-3 py-2 text-right">Biến động</th><th className="px-3 py-2 text-right">Khả dụng</th></tr></thead>
                        <tbody>{b.ledger.slice(0, 6).map((l) => <tr key={l.id} className="border-t border-border"><td className="px-3 py-2">{dmy(l.effective_date)}</td><td className="px-3 py-2"><StatusBadge tone={KIND_TONE[l.kind] ?? "neutral"}>{KIND_LABEL[l.kind] ?? l.kind}</StatusBadge></td><td className="px-3 py-2 text-xs text-muted">{l.note ?? `${l.source_type} · ${l.operation}`}</td><td className={cn("px-3 py-2 text-right tabular-nums", l.signed_minutes < 0 ? "text-danger" : "text-success")}>{l.signed_minutes > 0 ? "+" : ""}{l.signed_minutes} phút</td><td className="px-3 py-2 text-right font-semibold tabular-nums">{l.running_available_days} ngày</td></tr>)}</tbody>
                      </table>
                    </div>
                  </Card>
                  <Card title="Đơn nghỉ của nhân sự" icon={<Plane className="h-5 w-5" />} bodyClassName="p-0">
                    <ul className="divide-y divide-border">
                      {b.requests.slice(0, 8).map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                          <span><b className="text-navy">{r.type_name}</b> · {dmy(localDate(r.start_at))} {hm(r.start_at)} → {dmy(localDate(r.end_at))} {hm(r.end_at)} · {r.minutes} phút ({r.days} ngày)</span>
                          <span className="flex items-center gap-2"><StatusTag status={r.status} />{r.can_cancel ? <Button size="sm" variant="ghost" icon={<Undo2 className="h-4 w-4" />} onClick={() => setCancel(r)}>Huỷ đơn</Button> : null}</span>
                        </li>
                      ))}
                      {!b.requests.length ? <li className="px-4 py-3 text-sm text-muted">Chưa có đơn nghỉ.</li> : null}
                    </ul>
                  </Card>
                </div>
                <div className="space-y-4">
                  <Card title="Tạo yêu cầu nghỉ phép" icon={<Plane className="h-5 w-5" />}>
                    <LeaveForm data={b} empId={f.emp || null} onSaved={reload} />
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <Button variant="secondary" icon={<CheckCircle2 className="h-4 w-4" />} disabledReason={isApprover ? (cal.data?.pending.length ? null : "Không có đơn chờ duyệt trong phạm vi") : "Bạn không có quyền duyệt nghỉ"} onClick={() => setPendingOpen(true)}>Duyệt nghỉ{cal.data?.pending.length ? ` (${cal.data.pending.length})` : ""}</Button>
                      <Button variant="secondary" icon={<BookOpen className="h-4 w-4" />} onClick={() => setLedgerOpen(true)}>Xem sổ phép</Button>
                    </div>
                  </Card>
                  <Notice tone="info" title="Lưu ý nghiệp vụ">Số dư là sổ phép; nghỉ trùng ca chỉ trừ phần thời gian tương ứng, không trừ hai lần. Hết phép không tự chuyển sang nghỉ không lương.</Notice>
                </div>
              </div>
              <Drawer open={ledgerOpen} onClose={() => setLedgerOpen(false)} title={`Sổ phép · ${b.employee.employee_code}`} width={640}>
                {b.balances.map((x) => <p key={x.leave_type_id} className="mb-2 text-sm"><b>{x.name}:</b> {x.formula} ngày ({x.minutes.available} phút)</p>)}
                <table className="w-full text-sm">
                  <caption className="sr-only">Toàn bộ bút toán sổ phép</caption>
                  <thead className="bg-table-head"><tr><th className="px-2 py-2 text-left">Ngày</th><th className="px-2 py-2 text-left">Loại</th><th className="px-2 py-2 text-left">Khoá nguồn</th><th className="px-2 py-2 text-right">Biến động</th><th className="px-2 py-2 text-right">Khả dụng</th></tr></thead>
                  <tbody>{b.ledger.map((l) => <tr key={l.id} className="border-t border-border"><td className="px-2 py-1.5">{dmy(l.effective_date)}</td><td className="px-2 py-1.5">{KIND_LABEL[l.kind] ?? l.kind}</td><td className="px-2 py-1.5 font-mono text-[11px] text-muted">{l.source_id} · {l.operation}</td><td className="px-2 py-1.5 text-right tabular-nums">{l.signed_minutes}</td><td className="px-2 py-1.5 text-right tabular-nums">{l.running_available_days}</td></tr>)}</tbody>
                </table>
                <p className="mt-2 text-xs text-muted">Mỗi bút toán có khoá nguồn duy nhất (nguồn + mã + thao tác + phiên bản): duyệt hay huỷ lặp lại không ghi hai lần.</p>
              </Drawer>
              <Drawer open={pendingOpen} onClose={() => setPendingOpen(false)} title="Đơn nghỉ chờ duyệt" width={560}>
                <ul className="space-y-2">
                  {(cal.data?.pending ?? []).map((p) => (
                    <li key={p.id} className="rounded-lg border border-border p-3 text-sm">
                      <p className="font-semibold text-navy">{p.employee_code} {p.full_name} · {p.label}</p>
                      <p className="text-xs text-muted">{dmy(localDate(p.start_at))} {hm(p.start_at)} → {dmy(localDate(p.end_at))} {hm(p.end_at)} · {p.minutes} phút</p>
                      {p.reason_private ? <p className="mt-1 rounded bg-subtle p-1.5 text-xs">{p.reason_private}</p> : null}
                      <Button size="sm" variant="primary" className="mt-2" disabledReason={p.approval?.can_decide ? null : p.approval?.can_decide_reason ?? "Không có yêu cầu duyệt"} onClick={() => setDecide(p)}>Xem và quyết định</Button>
                    </li>
                  ))}
                  {!cal.data?.pending.length ? <li className="text-sm text-muted">Không có đơn chờ duyệt.</li> : null}
                </ul>
              </Drawer>
              {decide?.approval ? (
                <ApprovalDialog open onClose={() => setDecide(null)} pending={doDecide.pending} allowApprove={decide.approval.can_decide} approveDisabledReason={decide.approval.can_decide_reason}
                  subject={{ title: `Duyệt nghỉ ${decide.employee_code}`, target: `${decide.full_name} · ${decide.label}`, version: decide.version, hash: decide.approval.subject_hash,
                    before: <span className="text-sm">Đang giữ chỗ {decide.minutes} phút</span>, after: <span className="text-sm">Ghi “đã nghỉ” {decide.minutes} phút, giải phóng giữ chỗ (một lần)</span>,
                    totals: [{ label: "Từ", value: `${dmy(localDate(decide.start_at))} ${hm(decide.start_at)}` }, { label: "Đến", value: `${dmy(localDate(decide.end_at))} ${hm(decide.end_at)}` }, { label: "Thời lượng", value: `${decide.minutes} phút` }] }}
                  onDecide={(x) => void doDecide.run(decide, x)} />
              ) : null}
              <ConfirmDialog open={cancel !== null} onClose={() => setCancel(null)} title="Huỷ đơn nghỉ" confirmLabel="Huỷ đơn" tone="warning" requireReason loading={doCancel.pending}
                description={cancel ? `Huỷ đơn ${cancel.type_name} ${cancel.minutes} phút. ${cancel.status === "approved" ? "Đơn đã duyệt: hoàn lại phút đã trừ nếu kỳ công chưa khoá." : "Giải phóng đúng lượng đang giữ chỗ."}` : ""}
                onConfirm={(reason) => { if (cancel) void doCancel.run(cancel, reason); }}>
                <ErrorNotice err={doCancel.error} />
              </ConfirmDialog>
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
