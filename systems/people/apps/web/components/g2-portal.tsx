"use client";
/**
 * S09 Cổng nhân viên: thẻ hôm nay / phép / yêu cầu / phiếu lương (riêng tư), hành động nhanh, lịch tháng, dòng thời gian hôm nay,
 * yêu cầu của tôi, tiện ích (xem công, xin nghỉ, mở phiếu lương, sửa hồ sơ, đổi tài khoản nhận lương có xác thực lại).
 * Trang tự xác định người dùng từ phiên; không có bộ lọc chọn nhân viên khác.
 */
import * as React from "react";
import Link from "next/link";
import { CalendarDays, ChevronLeft, ChevronRight, Clock, Eye, EyeOff, FileText, Landmark, Lock, MessageSquareText, Plane, Target, UserCog, Zap } from "lucide-react";
import { Button, Card, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StateBadge, StatusBadge, Textarea, useToast, cn, type Column } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { Money, useStepUp } from "@/components/common";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { date as fmtDate, dateTime, periodLabel, timeOf } from "@/lib/format";
import { PhoneFrame, ProofBadge, WEEKDAY_SHORT, fieldErr, useServerClock } from "./g2-shared";

interface ShiftBrief { code: string; name: string; color: string | null; start: string; end: string; start_local: string; end_local: string; expected_minutes: number }
interface DayRow { date: string; weekday: number; shift: ShiftBrief | null; leave: { id: string; name: string; status: string; part: "full" | "partial" } | null; trip: string | null; holiday: string | null }
interface MyRequest { id: string; kind: string; kind_label: string; title: string; status: string; pending: boolean; created_at: string | null; approval: { id: string; state: string } | null; link: string }
interface LeaveBal { leave_type_id: string; code: string; name: string; available_minutes: number; available_days: string; opening: number; accrual: number; taken: number; reserved: number; expired: number }
export interface Portal {
  self: { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; position_title: string | null; location: { id: string; name: string } | null; status: string; hire_date: string };
  today: { date: string; shift: ShiftBrief | null; leave: DayRow["leave"]; trip: string | null; holiday: string | null };
  week: DayRow[];
  attendance: { events: { id: string; occurred_at: string; direction: string; source: string; proof_state: string | null }[]; state: string; next_action: "in" | "out" };
  leave: { balances: LeaveBal[]; primary: LeaveBal | null; as_of: string };
  requests: { pending_count: number; total: number; items: MyRequest[] };
  payslips: { count: number; latest: { id: string; period: string; status: string; run_title: string } | null };
  kpi: { id: string; title: string; period: string; status: string; coverage: string | null; final_score: string | null; observed_subtotal: string | null; score_status: string | null } | null;
  profile: { version: number; preferred_name: string | null; phone_masked: string | null; personal_email_masked: string | null; address_masked: string | null };
  beneficiary: { current: { bank_name: string; account_last4: string; holder_name_masked: string; valid_from: string } | null; pending: { id: string; bank_name: string; account_last4: string; status: string }[] };
  notifications_unread: number;
  privacy_notice: string;
}
interface Slip { id: string; period: string; version: number; status: string; published_at: string | null; first_viewed_at: string | null; run_title: string; run_type: string; payment_date: string | null; payment_state: string; payment_state_label: string; open_tickets: number }
interface SlipDetail extends Slip { lines: { seq: number; code: string; label: string; category: string; amount: string | null }[]; totals: Record<string, string | number | null> | null; note: string }

const ATT_LABEL: Record<string, string> = { not_clocked: "Chưa chấm công hôm nay", clocked_in: "Đang trong ca", clocked_out: "Đã ra ca" };

function shiftText(s: ShiftBrief | null) {
  return s ? `${s.start_local} - ${s.end_local}` : "Không có ca";
}

function Tile({ icon, label, value, badge, tone = "primary" }: { icon: React.ReactNode; label: string; value: React.ReactNode; badge?: React.ReactNode; tone?: "primary" | "purple" | "success" | "ai" }) {
  const bg = tone === "purple" ? "bg-ai-soft text-ai" : tone === "success" ? "bg-success-soft text-success" : tone === "ai" ? "bg-ai-soft text-ai" : "bg-primary-soft text-primary";
  return (
    <div data-taki-kpi className="flex h-full gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      <span data-taki-kpi-icon className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-lg", bg)} aria-hidden>{icon}</span>
      <div className="min-w-0">
        <p data-taki-kpi-label className="text-sm font-semibold text-navy">{label}</p>
        <div data-taki-kpi-value className="mt-0.5 text-2xl font-extrabold tabular-nums text-navy">{value}</div>
        {badge ? <div className="mt-1">{badge}</div> : null}
      </div>
    </div>
  );
}

function MonthCalendar({ today }: { today: string }) {
  const [month, setMonth] = React.useState(today.slice(0, 7));
  const state = useApi<{ month: string; days: DayRow[] }>(`/me/schedule?month=${month}`);
  const shift = (delta: number) => {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    setMonth(d.toISOString().slice(0, 7));
  };
  return (
    <Card title="Lịch làm việc" icon={<CalendarDays className="h-5 w-5" />} actions={
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" aria-label="Tháng trước" onClick={() => shift(-1)} icon={<ChevronLeft className="h-4 w-4" />} />
        <span className="min-w-[110px] text-center text-sm font-semibold text-navy">{periodLabel(month)}</span>
        <Button size="sm" variant="ghost" aria-label="Tháng sau" onClick={() => shift(1)} icon={<ChevronRight className="h-4 w-4" />} />
      </div>
    }>
      <ApiState state={state} skeletonRows={5}>
        {(d) => {
          const first = d.days[0];
          const lead = first ? (first.weekday + 6) % 7 : 0;
          return (
            <div>
              <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-muted">
                {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((w) => <div key={w} className="py-1">{w}</div>)}
              </div>
              <div className="grid grid-cols-7 gap-1 text-center text-sm">
                {Array.from({ length: lead }, (_, i) => <div key={`e${i}`} />)}
                {d.days.map((x) => {
                  const isToday = x.date === today;
                  const title = [x.shift ? `${x.shift.name}` : "Không có ca", x.leave ? `${x.leave.name} (${x.leave.status === "approved" ? "đã duyệt" : "chờ duyệt"})` : null, x.trip, x.holiday].filter(Boolean).join(" · ");
                  return (
                    <div key={x.date} title={title} className={cn("flex h-10 flex-col items-center justify-center rounded-md border text-[13px]", isToday ? "border-primary bg-primary font-bold text-white" : x.leave ? "border-warning/40 bg-warning-soft text-navy" : x.shift ? "border-border bg-surface text-navy" : "border-transparent text-muted")}>
                      <span>{Number(x.date.slice(8))}</span>
                      {!isToday && (x.shift || x.leave) ? <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", x.leave ? "bg-warning" : "bg-primary")} /> : null}
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 flex flex-wrap gap-3 text-xs text-muted">
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary" aria-hidden />Có ca theo lịch đã công bố</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-warning" aria-hidden />Nghỉ (đã duyệt hoặc chờ duyệt)</span>
              </p>
            </div>
          );
        }}
      </ApiState>
    </Card>
  );
}

function TodayTimeline({ p }: { p: Portal }) {
  const s = p.today.shift;
  return (
    <Card title={`Hôm nay, ${fmtDate(p.today.date)}`} icon={<Clock className="h-5 w-5" />}>
      {!s ? (
        <EmptyState title="Hôm nay bạn không có ca theo lịch đã công bố" description={p.today.leave ? `Nghỉ: ${p.today.leave.name}` : p.today.holiday ?? undefined} />
      ) : (
        <ol className="space-y-3">
          <li className="flex items-center gap-3"><span className="h-3 w-3 shrink-0 rounded-full bg-primary" aria-hidden /><span className="w-24 font-bold text-navy">{s.start_local}</span><span className="flex-1 rounded-md bg-primary-soft px-3 py-2 text-sm">Bắt đầu ca làm</span></li>
          <li className="flex items-center gap-3"><span className="h-3 w-3 shrink-0 rounded-full border-2 border-primary bg-surface" aria-hidden /><span className="w-24 text-sm font-semibold text-navy">{shiftText(s)}</span><span className="flex-1 rounded-md bg-subtle px-3 py-2 text-sm">Ca làm: {s.name}</span></li>
          {p.attendance.events.map((e) => (
            <li key={e.id} className="flex items-center gap-3"><span className={cn("h-3 w-3 shrink-0 rounded-full", e.direction === "out" ? "bg-danger" : "bg-success")} aria-hidden /><span className="w-24 text-sm font-semibold text-navy">{timeOf(e.occurred_at)}</span><span className="flex flex-1 flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">{e.direction === "out" ? "Ra ca" : e.direction === "in" ? "Vào ca" : "Chấm công"} ({e.source === "mobile" ? "di động" : "máy chấm công"}) <ProofBadge state={e.proof_state ?? (e.source === "mobile" ? "recorded" : "device")} /></span></li>
          ))}
          <li className="flex items-center gap-3"><span className="h-3 w-3 shrink-0 rounded-full bg-primary" aria-hidden /><span className="w-24 font-bold text-navy">{s.end_local}</span><span className="flex-1 rounded-md bg-primary-soft px-3 py-2 text-sm">Kết thúc ca làm</span></li>
        </ol>
      )}
      <p className="mt-3 text-xs text-muted">{ATT_LABEL[p.attendance.state]}. Công chính thức tính theo bảng công sau khi đối soát, không theo màn hình này.</p>
    </Card>
  );
}

function PayslipDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const list = useApi<{ items: Slip[] }>(open ? "/me/payslips" : null);
  const [sel, setSel] = React.useState<string | null>(null);
  const detail = useApi<SlipDetail>(open && sel ? `/me/payslips/${sel}` : null);
  const [reveal, setReveal] = React.useState(false);
  React.useEffect(() => {
    // Riêng tư khi chuyển ứng dụng/tab: ẩn số tiền ngay
    const h = () => { if (document.visibilityState === "hidden") setReveal(false); };
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  }, []);
  React.useEffect(() => { if (!open) { setSel(null); setReveal(false); } }, [open]);
  return (
    <Drawer open={open} onClose={onClose} title={sel ? "Phiếu lương của tôi" : "Phiếu lương đã công bố"} width={560}>
      {!sel ? (
        <ApiState state={list} skeletonRows={4}>
          {(d) => d.items.length === 0 ? <EmptyState title="Chưa có phiếu lương được công bố" description="Phiếu xuất hiện ở đây sau khi bộ phận lương công bố." /> : (
            <ul className="space-y-2">
              {d.items.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => setSel(s.id)} className="flex w-full items-start justify-between gap-3 rounded-lg border border-border p-3 text-left hover:border-primary/50">
                    <span className="min-w-0">
                      <span className="block font-semibold text-navy">{s.run_title}</span>
                      <span className="block text-xs text-muted">{periodLabel(s.period)} · phiên bản {s.version} · ngày trả {fmtDate(s.payment_date)}</span>
                      <span className="mt-1 block text-xs text-muted">Chi trả: {s.payment_state_label}</span>
                    </span>
                    <span className="flex flex-col items-end gap-1"><StateBadge state={s.status} />{s.open_tickets ? <StatusBadge tone="warning">{s.open_tickets} câu hỏi</StatusBadge> : null}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </ApiState>
      ) : (
        <div className="space-y-4">
          <Button variant="link" onClick={() => setSel(null)} icon={<ChevronLeft className="h-4 w-4" />}>Danh sách phiếu</Button>
          <ApiState state={detail} skeletonRows={6}>
            {(s) => (
              <div className="space-y-4">
                <MetaBar meta={detail.meta} />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-bold text-navy">{s.run_title}</p>
                    <p className="text-xs text-muted">{periodLabel(s.period)} · phiên bản {s.version} · công bố {dateTime(s.published_at)}</p>
                  </div>
                  <Button size="sm" variant="secondary" icon={reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />} onClick={() => setReveal((x) => !x)} aria-pressed={reveal}>{reveal ? "Ẩn số tiền" : "Hiện số tiền"}</Button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="rounded-md border border-border p-3"><p className="text-xs text-muted">Trạng thái phiếu</p><StateBadge state={s.status} /></div>
                  <div className="rounded-md border border-border p-3"><p className="text-xs text-muted">Trạng thái chi trả (riêng)</p><p className="text-sm font-semibold text-navy">{s.payment_state_label}</p></div>
                </div>
                {s.totals ? (
                  <KeyValue items={[
                    { label: "Tổng thu nhập", value: reveal ? <Money value={s.totals.gross as string | null} /> : "••••••" },
                    { label: "BH người lao động", value: reveal ? <Money value={s.totals.insurance_employee as string | null} /> : "••••••" },
                    { label: "Thuế TNCN", value: reveal ? <Money value={s.totals.pit as string | null} /> : "••••••" },
                    { label: "Thực lĩnh", value: reveal ? <Money value={s.totals.net as string | null} /> : "••••••" }
                  ]} />
                ) : <Notice tone="warning" title="Chưa có dữ liệu tính lương gắn với phiếu" />}
                {reveal && s.lines.length ? (
                  <div className="overflow-x-auto rounded-md border border-border">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Các dòng của phiếu lương</caption>
                      <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2 text-left">Khoản</th><th scope="col" className="px-3 py-2 text-right">Số tiền</th></tr></thead>
                      <tbody>{s.lines.map((l) => <tr key={l.seq} className="border-t border-border"><td className="px-3 py-2">{l.label}</td><td className="px-3 py-2 text-right"><Money value={l.amount} /></td></tr>)}</tbody>
                    </table>
                  </div>
                ) : null}
                <Notice tone="info">{s.note}</Notice>
                <Link href="/payslips" className="text-sm font-semibold text-primary hover:underline">Gửi câu hỏi cho C&amp;B về phiếu này</Link>
              </div>
            )}
          </ApiState>
        </div>
      )}
    </Drawer>
  );
}

const FIELD_OPTIONS = [
  { key: "phone", label: "Số điện thoại", input: "tel" },
  { key: "personal_email", label: "Email cá nhân", input: "email" },
  { key: "address", label: "Địa chỉ liên hệ", input: "text" },
  { key: "preferred_name", label: "Tên thường gọi", input: "text" }
] as const;

function ProfileRequestDialog({ open, onClose, onDone, version }: { open: boolean; onClose: () => void; onDone: () => void; version: number }) {
  const toast = useToast();
  const [field, setField] = React.useState<(typeof FIELD_OPTIONS)[number]["key"]>("phone");
  const [value, setValue] = React.useState("");
  const [reason, setReason] = React.useState("");
  const act = useAction(async (key: string) => api.post<{ id: string }>("/me/profile-requests", { field, new_value: value, reason, expected_person_version: version }, key), { silent: true });
  React.useEffect(() => { if (open) { setValue(""); setReason(""); act.setError(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    const r = await act.run();
    if (r) {
      toast.push({ tone: "success", title: "Đã gửi yêu cầu sửa hồ sơ", detail: "HR sẽ duyệt; giá trị mới chỉ áp dụng sau khi được duyệt." });
      onDone();
      onClose();
    }
  };
  const opt = FIELD_OPTIONS.find((f) => f.key === field)!;
  const err = act.error as ApiError | null;
  return (
    <Modal open={open} onClose={onClose} title="Yêu cầu sửa thông tin hồ sơ" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!value.trim() || reason.trim().length < 5 ? "Nhập giá trị mới và lý do (tối thiểu 5 ký tự)" : null} onClick={submit}>Gửi yêu cầu</Button></>}>
      <div className="space-y-4">
        <Field label="Thông tin cần sửa" htmlFor="pr-field" required><Select id="pr-field" value={field} onChange={(e) => setField(e.target.value as typeof field)}>{FIELD_OPTIONS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</Select></Field>
        <Field label={`${opt.label} mới`} htmlFor="pr-value" required error={fieldErr(err, "new_value")}><Input id="pr-value" type={opt.input} value={value} onChange={(e) => setValue(e.target.value)} invalid={Boolean(fieldErr(err, "new_value"))} autoComplete="off" /></Field>
        <Field label="Lý do" htmlFor="pr-reason" required error={fieldErr(err, "reason")}><Textarea id="pr-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {err && !err.fieldErrors ? <Notice tone="danger" title={err.message}>{err.code === "VERSION_CONFLICT" ? "Hồ sơ vừa thay đổi; tải lại trang để xem bản mới trước khi gửi." : `Mã ${err.code}${err.requestId ? ` · Yêu cầu ${err.requestId}` : ""}`}</Notice> : null}
        <p className="text-xs text-muted">Yêu cầu chuyển tới HR nghiệp vụ. Bạn không thể tự duyệt yêu cầu của mình.</p>
      </div>
    </Modal>
  );
}

function BeneficiaryDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const step = useStepUp();
  const [f, setF] = React.useState({ bank_code: "", bank_name: "", account_number: "", holder_name: "", reason: "" });
  const act = useAction(async (key: string) => api.post<{ account_last4: string }>("/me/beneficiary-changes", f, key), { silent: true });
  React.useEffect(() => { if (open) { setF({ bank_code: "", bank_name: "", account_number: "", holder_name: "", reason: "" }); act.setError(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    const r = await act.run();
    if (r) {
      toast.push({ tone: "success", title: `Đã gửi yêu cầu đổi tài khoản (đuôi ${r.data.account_last4})`, detail: "C&B xác minh độc lập trước khi áp dụng; lương vẫn chi vào tài khoản cũ cho tới khi xác minh xong." });
      setF((x) => ({ ...x, account_number: "" }));
      onDone();
      onClose();
    }
  };
  const err = act.error as ApiError | null;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const incomplete = !f.bank_code || !f.bank_name || f.account_number.replace(/\D/g, "").length < 6 || !f.holder_name || f.reason.trim().length < 5;
  return (
    <Modal open={open} onClose={onClose} title="Đổi tài khoản nhận lương" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={incomplete ? "Điền đủ thông tin; số tài khoản 6-20 chữ số; lý do tối thiểu 5 ký tự" : null} onClick={() => step.ensure(() => void send())}>Xác thực lại và gửi</Button></>}>
      <div className="space-y-4">
        <Notice tone="warning" title="Thao tác nhạy cảm">Cần xác thực lại (mã MFA). Hệ thống chỉ lưu mã thay thế và 4 số cuối; C&amp;B xác minh độc lập trước khi áp dụng.</Notice>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Mã ngân hàng" htmlFor="bn-code" required error={fieldErr(err, "bank_code")}><Input id="bn-code" value={f.bank_code} onChange={set("bank_code")} autoComplete="off" /></Field>
          <Field label="Tên ngân hàng" htmlFor="bn-name" required error={fieldErr(err, "bank_name")}><Input id="bn-name" value={f.bank_name} onChange={set("bank_name")} autoComplete="off" /></Field>
        </div>
        <Field label="Số tài khoản" htmlFor="bn-acct" required error={fieldErr(err, "account_number")} hint="Không lưu số đầy đủ; chỉ hiển thị 4 số cuối sau khi gửi"><Input id="bn-acct" inputMode="numeric" value={f.account_number} onChange={set("account_number")} autoComplete="off" /></Field>
        <Field label="Tên chủ tài khoản" htmlFor="bn-holder" required error={fieldErr(err, "holder_name")}><Input id="bn-holder" value={f.holder_name} onChange={set("holder_name")} autoComplete="off" /></Field>
        <Field label="Lý do" htmlFor="bn-reason" required error={fieldErr(err, "reason")}><Textarea id="bn-reason" rows={2} value={f.reason} onChange={set("reason")} /></Field>
        {err && !err.fieldErrors ? <Notice tone="danger" title={err.message}>Mã {err.code}{err.requestId ? ` · Yêu cầu ${err.requestId}` : ""}</Notice> : null}
      </div>
      {step.dialog}
    </Modal>
  );
}

const reqColumns: Column<MyRequest>[] = [
  { key: "created_at", header: "Ngày tạo", cell: (r) => fmtDate(r.created_at) },
  { key: "kind", header: "Loại yêu cầu", cell: (r) => r.kind_label },
  { key: "title", header: "Nội dung", cell: (r) => <span className="line-clamp-2">{r.title}</span> },
  { key: "status", header: "Trạng thái", cell: (r) => <StateBadge state={r.status} /> },
  { key: "link", header: "Thao tác", cell: (r) => <Link href={r.link} className="font-semibold text-primary hover:underline">Xem</Link> }
];

function MobilePreview({ p, onOpenSlips }: { p: Portal; onOpenSlips: () => void }) {
  const clock = useServerClock(30_000);
  return (
    <PhoneFrame time={timeOf(new Date(clock.now).toISOString())}>
      <div className="flex items-center gap-2 bg-primary px-4 py-3 text-white"><span className="rounded bg-white px-1.5 font-black text-primary">T</span><span className="font-bold">TAKI People</span></div>
      <div className="space-y-3 p-4">
        <div><p className="text-lg font-extrabold text-navy">Cổng nhân viên</p><p className="text-xs text-muted">Xem lịch, công, phép, phiếu lương và yêu cầu của bạn</p></div>
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface text-sm">
          <li className="flex justify-between px-3 py-2.5"><span>Hôm nay</span><b className="text-navy">{shiftText(p.today.shift)}</b></li>
          <li className="flex justify-between px-3 py-2.5"><span>Phép còn</span><b className="text-navy">{p.leave.primary ? `${p.leave.primary.available_days} ngày` : "N/A"}</b></li>
          <li className="flex justify-between px-3 py-2.5"><span>Yêu cầu đang xử lý</span><b className="text-navy">{p.requests.pending_count}</b></li>
          <li><button type="button" onClick={onOpenSlips} className="flex w-full justify-between px-3 py-2.5 text-left"><span>Phiếu lương</span><b className="text-navy" aria-label="Riêng tư">••••</b></button></li>
        </ul>
        <div className="grid grid-cols-3 gap-2 text-center text-xs font-semibold text-primary">
          <Link href="/clock" className="rounded-lg bg-primary-soft px-2 py-3">Chấm công</Link>
          <Link href="/leave" className="rounded-lg bg-primary-soft px-2 py-3">Xin nghỉ</Link>
          <Link href="/clock#giai-trinh" className="rounded-lg bg-primary-soft px-2 py-3">Giải trình</Link>
        </div>
      </div>
    </PhoneFrame>
  );
}

export function PortalView() {
  const state = useApi<Portal>("/me/portal");
  const [slips, setSlips] = React.useState(false);
  const [profile, setProfile] = React.useState(false);
  const [bank, setBank] = React.useState(false);
  return (
    <ApiState state={state}>
      {(p) => (
        <div className="space-y-5">
          <MetaBar meta={state.meta} onRefresh={state.reload} />
          <Notice tone="info">{p.privacy_notice}</Notice>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
            <div className="min-w-0 space-y-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4">
                <Tile icon={<CalendarDays className="h-5 w-5" />} label={p.today.leave ? "Hôm nay (nghỉ)" : "Hôm nay (làm việc)"} value={shiftText(p.today.shift)} badge={p.today.shift ? <StatusBadge tone="success">Đã lên lịch</StatusBadge> : <StatusBadge tone="neutral">Không có ca</StatusBadge>} />
                <Tile icon={<Plane className="h-5 w-5" />} tone="purple" label="Số ngày phép còn" value={p.leave.primary ? `${p.leave.primary.available_days} ngày` : "N/A"} badge={<span className="text-xs text-muted">{p.leave.primary ? `Đã trừ ${p.leave.primary.reserved / 480} ngày đang giữ chỗ` : "Chưa có sổ phép"}</span>} />
                <Tile icon={<FileText className="h-5 w-5" />} tone="success" label="Yêu cầu của tôi" value={p.requests.total} badge={<StatusBadge tone="info">Đang xử lý: {p.requests.pending_count}</StatusBadge>} />
                <Tile icon={<Lock className="h-5 w-5" />} tone="ai" label="Phiếu lương" value={<span aria-label="Riêng tư">••••</span>} badge={<StatusBadge tone="neutral" icon={<Lock className="h-3 w-3" />}>Riêng tư · {p.payslips.count} phiếu</StatusBadge>} />
              </div>
              <Card title="Hành động nhanh" icon={<Zap className="h-5 w-5" />} bodyClassName="p-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Link href="/clock" className="flex h-12 items-center justify-center gap-2 rounded-md bg-primary font-semibold text-white hover:bg-primary-strong"><Clock className="h-5 w-5" aria-hidden />Chấm công</Link>
                  <Link href="/leave" className="flex h-12 items-center justify-center gap-2 rounded-md border border-primary font-semibold text-primary hover:bg-primary-soft"><Plane className="h-5 w-5" aria-hidden />Xin nghỉ</Link>
                  <Link href="/clock#giai-trinh" className="flex h-12 items-center justify-center gap-2 rounded-md border border-primary font-semibold text-primary hover:bg-primary-soft"><MessageSquareText className="h-5 w-5" aria-hidden />Giải trình</Link>
                </div>
              </Card>
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <MonthCalendar today={p.today.date} />
                <TodayTimeline p={p} />
              </div>
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
                <Card title="Yêu cầu của tôi" icon={<FileText className="h-5 w-5" />} subtitle={`${p.requests.pending_count} yêu cầu đang xử lý`}>
                  <DataTable columns={reqColumns} rows={p.requests.items} rowKey={(r) => r.id} empty={<EmptyState title="Bạn chưa có yêu cầu nào" description="Dùng Xin nghỉ hoặc Giải trình để tạo yêu cầu." />} mobileCard={(r) => (
                    <div className="space-y-1 text-sm"><div className="flex items-start justify-between gap-2"><b className="text-navy">{r.kind_label}</b><StateBadge state={r.status} /></div><p>{r.title}</p><p className="text-xs text-muted">{fmtDate(r.created_at)} · <Link href={r.link} className="font-semibold text-primary">Xem</Link></p></div>
                  )} />
                </Card>
                <Card title="Tiện ích của tôi" icon={<UserCog className="h-5 w-5" />} bodyClassName="space-y-2 p-4">
                  <Link href="/timesheets" className="flex h-11 items-center justify-between rounded-md border border-primary/50 px-3 font-semibold text-navy hover:bg-primary-soft">Xem công <ChevronRight className="h-4 w-4" aria-hidden /></Link>
                  <Link href="/leave" className="flex h-11 items-center justify-between rounded-md border border-primary/50 px-3 font-semibold text-navy hover:bg-primary-soft">Xin nghỉ <ChevronRight className="h-4 w-4" aria-hidden /></Link>
                  <button type="button" onClick={() => setSlips(true)} className="flex h-11 w-full items-center justify-between rounded-md border border-primary/50 px-3 font-semibold text-navy hover:bg-primary-soft">Mở phiếu lương <ChevronRight className="h-4 w-4" aria-hidden /></button>
                  <button type="button" onClick={() => setProfile(true)} className="flex h-11 w-full items-center justify-between rounded-md border border-border px-3 font-semibold text-navy hover:bg-subtle">Sửa thông tin hồ sơ <ChevronRight className="h-4 w-4" aria-hidden /></button>
                  <button type="button" onClick={() => setBank(true)} className="flex h-11 w-full items-center justify-between rounded-md border border-border px-3 font-semibold text-navy hover:bg-subtle"><span className="inline-flex items-center gap-2"><Landmark className="h-4 w-4" aria-hidden />Tài khoản nhận lương</span><ChevronRight className="h-4 w-4" aria-hidden /></button>
                  <div className="rounded-md bg-subtle p-3 text-xs text-muted">
                    {p.beneficiary.current ? <>Đang nhận lương: {p.beneficiary.current.bank_name}, đuôi <b className="text-navy">{p.beneficiary.current.account_last4}</b></> : "Chưa có tài khoản nhận lương đã xác minh"}
                    {p.beneficiary.pending.map((b) => <span key={b.id} className="mt-1 block">Chờ C&amp;B xác minh: {b.bank_name}, đuôi {b.account_last4}</span>)}
                  </div>
                </Card>
              </div>
              <Card title="KPI của tôi" icon={<Target className="h-5 w-5" />}>
                {p.kpi ? (
                  <KeyValue items={[
                    { label: "Thẻ điểm", value: p.kpi.title },
                    { label: "Kỳ", value: p.kpi.period },
                    { label: "Trạng thái", value: <StateBadge state={p.kpi.status} /> },
                    { label: "Độ phủ dữ liệu", value: p.kpi.coverage ? `${Math.round(Number(p.kpi.coverage) * 100)}%` : "N/A" },
                    { label: "Điểm cuối", value: p.kpi.final_score ?? "Chưa có (thiếu dữ liệu hoặc chưa chốt)" }
                  ]} />
                ) : <EmptyState title="Chưa có thẻ điểm KPI" description={state.meta?.missing_reasons?.kpi ?? "Quản lý chưa giao KPI cho bạn trong kỳ này."} action={<Link href="/performance/scorecards" className="text-sm font-semibold text-primary hover:underline">Mở trang KPI</Link>} />}
              </Card>
            </div>
            <aside className="hidden xl:block" aria-label="Xem trước ứng dụng di động">
              <div className="sticky top-4"><MobilePreview p={p} onOpenSlips={() => setSlips(true)} /></div>
            </aside>
          </div>
          <PayslipDrawer open={slips} onClose={() => setSlips(false)} />
          <ProfileRequestDialog open={profile} onClose={() => setProfile(false)} onDone={state.reload} version={p.profile.version} />
          <BeneficiaryDialog open={bank} onClose={() => setBank(false)} onDone={state.reload} />
        </div>
      )}
    </ApiState>
  );
}

export { WEEKDAY_SHORT };
