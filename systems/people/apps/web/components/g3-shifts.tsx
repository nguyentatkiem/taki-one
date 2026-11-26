"use client";
/**
 * S13 Thư viện ca và quy tắc công: thư viện mẫu ca (có phiên bản), trình xem ca với timeline làm việc/nghỉ,
 * cửa sổ ghép log, mô phỏng tính công bằng đúng engine (ca biên: đêm, gãy, thiếu giờ ra), quy tắc công.
 * Sửa ca = lưu phiên bản mới hiệu lực tương lai; không đổi ca lịch sử đang được bảng công/payroll tham chiếu.
 */
import * as React from "react";
import { BookOpen, Clock, Moon, Play, Plus, Save, Search, Settings2, Sun, Trash2 } from "lucide-react";
import { Button, Card, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, cn } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { api, useAction, useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useToast } from "@taki/design-system";
import { ErrorNotice, dmy, fieldErr } from "./g3-shared";
import type { ApiError } from "@/lib/api";

interface TimelinePart { kind: "work" | "break_paid" | "break_unpaid"; start: string; end: string; start_date: string; end_date: string; minutes: number }
interface Template {
  id: string; code: string; name: string; revision: number; status: string; valid_from: string; valid_to: string | null; version: number; current: boolean;
  blocks: { start: string; end: string }[]; breaks: { start: string; end: string; paid: boolean }[]; window_before_min: number; window_after_min: number; max_interval_min: number; grace_min: number;
  cross_midnight: boolean; paid_minutes: number; unpaid_break_minutes: number; required_skills: string[]; color: string | null; timeline: TimelinePart[]; window_local: { start: string; end: string };
  usage: { future: number; past: number }; revisions: { id: string; revision: number; valid_from: string; valid_to: string | null; status: string; paid_minutes: number }[];
}
interface Preset { key: string; label: string; shift_code: string; events: { time: string; day: number; direction: "in" | "out" }[] }
interface Library { timezone: string; today: string; templates: Template[]; rules: string[]; presets: Preset[]; locked_periods: string[]; policy: { name: string; min_rest_minutes: number; ot_monthly_limit_minutes: number; verified: boolean; note: string } | null }
interface SimResult {
  business_date: string; timezone: string; template: { code: string; name: string; revision: number | null };
  shift: { cross_midnight: boolean; expected_minutes: number; window: { start_local: { date: string; time: string }; end_local: { date: string; time: string } } };
  events: { id: string; local: { date: string; time: string }; direction: string; in_window: boolean }[];
  intervals: { start_local: { date: string; time: string }; end_local: { date: string; time: string }; minutes: number; confidence: string }[];
  totals: Record<string, number>; segments: { local_date: string; minutes: number; night_minutes: number }[]; exceptions: { category: string; detail: string; impact_minutes: number }[]; notes: string[];
}

const KIND_STYLE: Record<TimelinePart["kind"], string> = { work: "bg-primary text-white", break_paid: "bg-primary/60 text-white", break_unpaid: "bg-subtle text-navy border border-dashed border-border-strong" };
const KIND_LABEL: Record<TimelinePart["kind"], string> = { work: "Làm việc", break_paid: "Nghỉ có trả", break_unpaid: "Nghỉ không trả" };

function Timeline({ parts }: { parts: TimelinePart[] }) {
  const total = parts.reduce((s, p) => s + p.minutes, 0) || 1;
  return (
    <div>
      <div className="flex h-14 w-full overflow-hidden rounded-md" role="img" aria-label={parts.map((p) => `${KIND_LABEL[p.kind]} ${p.start}-${p.end} ${p.minutes} phút`).join(", ")}>
        {parts.map((p, i) => (
          <div key={i} className={cn("flex min-w-0 flex-col items-center justify-center px-1 text-center text-[11px] font-semibold", KIND_STYLE[p.kind])} style={{ width: `${(p.minutes / total) * 100}%` }}>
            <span className="truncate">{KIND_LABEL[p.kind]}</span>
            <span className="truncate tabular-nums">{p.minutes} phút</span>
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs tabular-nums text-muted">
        <span>{parts[0]?.start} {parts[0] && parts[0].start_date !== parts[parts.length - 1]?.end_date ? `(${dmy(parts[0].start_date)})` : ""}</span>
        <span>{parts[parts.length - 1]?.end} {parts[0] && parts[0].start_date !== parts[parts.length - 1]?.end_date ? `(${dmy(parts[parts.length - 1].end_date)})` : ""}</span>
      </div>
    </div>
  );
}

interface FormState { code: string; name: string; start: string; end: string; breaks: { start: string; end: string; paid: boolean }[]; split: boolean; start2: string; end2: string; window_before_min: string; window_after_min: string; max_interval_min: string; grace_min: string; skills: string; valid_from: string; reason: string }

function fromTemplate(t: Template | null, today: string): FormState {
  return {
    code: t?.code ?? "", name: t?.name ?? "", start: t?.blocks[0]?.start ?? "08:30", end: t?.blocks[0]?.end ?? "17:30", breaks: t?.breaks ?? [{ start: "12:00", end: "13:00", paid: false }],
    split: (t?.blocks.length ?? 1) > 1, start2: t?.blocks[1]?.start ?? "17:00", end2: t?.blocks[1]?.end ?? "21:00", window_before_min: String(t?.window_before_min ?? 120), window_after_min: String(t?.window_after_min ?? 240),
    max_interval_min: String(t?.max_interval_min ?? 960), grace_min: String(t?.grace_min ?? 5), skills: (t?.required_skills ?? []).join(", "), valid_from: t ? nextMonth(today) : today, reason: ""
  };
}
function nextMonth(today: string) {
  const [y, m] = today.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}
function rulesOf(f: FormState) {
  return {
    name: f.name.trim(),
    blocks: f.split ? [{ start: f.start, end: f.end }, { start: f.start2, end: f.end2 }] : [{ start: f.start, end: f.end }],
    breaks: f.breaks,
    window_before_min: Number(f.window_before_min), window_after_min: Number(f.window_after_min), max_interval_min: Number(f.max_interval_min), grace_min: Number(f.grace_min),
    required_skills: f.skills.split(",").map((x) => x.trim()).filter(Boolean)
  };
}

function TemplateForm({ open, onClose, base, today, onSaved }: { open: boolean; onClose: () => void; base: Template | null; today: string; onSaved: () => void }) {
  const [f, setF] = React.useState<FormState>(() => fromTemplate(base, today));
  const [preview, setPreview] = React.useState<SimResult | null>(null);
  const [perr, setPerr] = React.useState<ApiError | null>(null);
  const toast = useToast();
  React.useEffect(() => { if (open) { setF(fromTemplate(base, today)); setPreview(null); setPerr(null); } }, [open, base, today]);
  const set = (p: Partial<FormState>) => setF((x) => ({ ...x, ...p }));
  const save = useAction(async (key) => {
    const r = base
      ? await api.post<{ revision: number; valid_from: string }>(`/shift-templates/${base.id}/revisions`, { ...rulesOf(f), expected_version: base.version, valid_from: f.valid_from, reason: f.reason.trim() }, key)
      : await api.post<{ code: string }>("/shift-templates", { ...rulesOf(f), code: f.code.trim().toUpperCase(), valid_from: f.valid_from }, key);
    toast.push({ tone: "success", title: base ? `Đã lưu phiên bản ${(r.data as { revision: number }).revision}, hiệu lực từ ${dmy(f.valid_from)}` : "Đã tạo ca mới" });
    onSaved();
    onClose();
    return r;
  });
  const check = async () => {
    setPerr(null);
    try {
      const r = await api.post<SimResult>("/shift-simulations", { template: { code: (f.code || base?.code || "MOPHONG").slice(0, 16), ...rulesOf(f), name: undefined, required_skills: undefined }, business_date: today, events: [] });
      setPreview(r.data);
    } catch (e) {
      setPerr(e as ApiError);
    }
  };
  const err = save.error;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={base ? `Lưu phiên bản mới: ${base.code}` : "Tạo ca mới"} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="secondary" icon={<Play className="h-4 w-4" />} onClick={() => void check()}>Kiểm tra phút có trả</Button><Button variant="primary" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={base && f.reason.trim().length < 5 ? "Nhập lý do thay đổi (tối thiểu 5 ký tự)" : !f.name.trim() ? "Nhập tên ca" : !base && !/^[A-Z0-9_]{2,16}$/.test(f.code.trim().toUpperCase()) ? "Mã ca 2-16 ký tự in hoa/số" : null} onClick={() => void save.run()}>{base ? "Lưu phiên bản" : "Tạo ca"}</Button></>}>
      <div className="space-y-4">
        {base ? <Notice tone="info" title="Phiên bản mới chỉ có hiệu lực tương lai">Ngày trước hiệu lực vẫn dùng phiên bản {base.revision}; bảng công và kỳ đã khoá không đổi.</Notice> : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {!base ? <Field label="Mã ca" htmlFor="sf-code" required error={fieldErr(err, "code")}><Input id="sf-code" value={f.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} placeholder="VD: CA_TOI" /></Field> : null}
          <Field label="Tên ca" htmlFor="sf-name" required error={fieldErr(err, "name")}><Input id="sf-name" value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="Giờ bắt đầu" htmlFor="sf-start" required error={fieldErr(err, "blocks")}><Input id="sf-start" type="time" value={f.start} onChange={(e) => set({ start: e.target.value })} /></Field>
          <Field label="Giờ kết thúc (nhỏ hơn giờ bắt đầu = qua ngày)" htmlFor="sf-end" required><Input id="sf-end" type="time" value={f.end} onChange={(e) => set({ end: e.target.value })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.split} onChange={(e) => set({ split: e.target.checked })} className="h-4 w-4" /> Ca gãy (hai khoảng làm)</label>
        {f.split ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Khoảng 2 bắt đầu" htmlFor="sf-s2"><Input id="sf-s2" type="time" value={f.start2} onChange={(e) => set({ start2: e.target.value })} /></Field>
            <Field label="Khoảng 2 kết thúc" htmlFor="sf-e2"><Input id="sf-e2" type="time" value={f.end2} onChange={(e) => set({ end2: e.target.value })} /></Field>
          </div>
        ) : null}
        <div className="space-y-2">
          <p className="text-sm font-semibold text-navy">Nghỉ giữa ca</p>
          {f.breaks.map((b, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <Field label="Từ" htmlFor={`sf-b${i}s`}><Input id={`sf-b${i}s`} type="time" value={b.start} onChange={(e) => set({ breaks: f.breaks.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)) })} /></Field>
              <Field label="Đến" htmlFor={`sf-b${i}e`}><Input id={`sf-b${i}e`} type="time" value={b.end} onChange={(e) => set({ breaks: f.breaks.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)) })} /></Field>
              <Field label="Tính công" htmlFor={`sf-b${i}p`}><Select id={`sf-b${i}p`} value={b.paid ? "1" : "0"} onChange={(e) => set({ breaks: f.breaks.map((x, j) => (j === i ? { ...x, paid: e.target.value === "1" } : x)) })}><option value="0">Không trả lương</option><option value="1">Có trả lương</option></Select></Field>
              <Button variant="ghost" aria-label="Xoá nghỉ giữa ca" icon={<Trash2 className="h-4 w-4" />} onClick={() => set({ breaks: f.breaks.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} disabledReason={f.breaks.length >= 4 ? "Tối đa 4 khoảng nghỉ" : null} onClick={() => set({ breaks: [...f.breaks, { start: "12:00", end: "12:30", paid: false }] })}>Thêm nghỉ giữa ca</Button>
          {fieldErr(err, "breaks") ? <p className="text-xs text-danger">{fieldErr(err, "breaks")}</p> : null}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Ghép sớm (phút)" htmlFor="sf-wb"><Input id="sf-wb" type="number" min={0} max={360} value={f.window_before_min} onChange={(e) => set({ window_before_min: e.target.value })} /></Field>
          <Field label="Ghép muộn (phút)" htmlFor="sf-wa"><Input id="sf-wa" type="number" min={0} max={480} value={f.window_after_min} onChange={(e) => set({ window_after_min: e.target.value })} /></Field>
          <Field label="Khoảng tối đa (phút)" htmlFor="sf-mi"><Input id="sf-mi" type="number" min={60} max={1440} value={f.max_interval_min} onChange={(e) => set({ max_interval_min: e.target.value })} /></Field>
          <Field label="Ân hạn nhãn muộn (phút)" htmlFor="sf-gr"><Input id="sf-gr" type="number" min={0} max={60} value={f.grace_min} onChange={(e) => set({ grace_min: e.target.value })} /></Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Kỹ năng yêu cầu (mã, cách nhau dấu phẩy)" htmlFor="sf-sk" error={fieldErr(err, "required_skills")}><Input id="sf-sk" value={f.skills} onChange={(e) => set({ skills: e.target.value })} placeholder="cskh" /></Field>
          <Field label="Hiệu lực từ" htmlFor="sf-vf" required error={fieldErr(err, "valid_from")}><Input id="sf-vf" type="date" min={today} value={f.valid_from} onChange={(e) => set({ valid_from: e.target.value })} /></Field>
        </div>
        {base ? <Field label="Lý do thay đổi" htmlFor="sf-rs" required error={fieldErr(err, "reason")}><Textarea id="sf-rs" rows={2} value={f.reason} onChange={(e) => set({ reason: e.target.value })} /></Field> : null}
        {preview ? <Notice tone="success" title={`Phút có trả lương: ${preview.shift.expected_minutes} phút${preview.shift.cross_midnight ? " · ca qua ngày" : ""}`}>Cửa sổ ghép log {preview.shift.window.start_local.time} → {preview.shift.window.end_local.time} ({dmy(preview.shift.window.end_local.date)}).</Notice> : null}
        <ErrorNotice err={perr ?? err} />
      </div>
    </Modal>
  );
}

interface SimEvent { time: string; day: number; direction: "in" | "out" | "unknown" }

function Simulator({ lib, selected }: { lib: Library; selected: Template | null }) {
  const [tid, setTid] = React.useState(selected?.id ?? lib.templates[0]?.id ?? "");
  const [date, setDate] = React.useState("2026-11-10");
  const [events, setEvents] = React.useState<SimEvent[]>([{ time: "08:28", day: 0, direction: "in" }, { time: "17:31", day: 0, direction: "out" }]);
  const [res, setRes] = React.useState<SimResult | null>(null);
  React.useEffect(() => { if (selected) setTid(selected.id); }, [selected]);
  const run = useAction(async (key, evs: SimEvent[], t: string, d: string) => {
    const r = await api.post<SimResult>("/shift-simulations", { shift_template_id: t, business_date: d, events: evs }, key);
    setRes(r.data);
    return r;
  });
  const applyPreset = (p: Preset) => {
    const t = lib.templates.find((x) => x.code === p.shift_code);
    if (!t) return;
    setTid(t.id);
    setEvents(p.events);
    void run.run(p.events, t.id, date);
  };
  return (
    <Card title="Mô phỏng tính công" icon={<Play className="h-5 w-5" />} subtitle="Chạy đúng engine tính công: ghép log, trừ nghỉ, tách đoạn qua đêm" id="g3-simulator">
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Ca mô phỏng" htmlFor="sim-tpl"><Select id="sim-tpl" value={tid} onChange={(e) => setTid(e.target.value)}>{lib.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
          <Field label="Ngày mô phỏng" htmlFor="sim-date"><Input id="sim-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap gap-2" aria-label="Kịch bản mẫu">
          {lib.presets.map((p) => <Button key={p.key} size="sm" variant="ghost" onClick={() => applyPreset(p)}>{p.label}</Button>)}
        </div>
        <div className="space-y-2">
          <p className="text-sm font-semibold text-navy">Log giả định</p>
          {events.map((ev, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Input aria-label={`Giờ log ${i + 1}`} type="time" className="w-28" value={ev.time} onChange={(e) => setEvents(events.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)))} />
              <Select aria-label={`Ngày log ${i + 1}`} className="w-32" value={String(ev.day)} onChange={(e) => setEvents(events.map((x, j) => (j === i ? { ...x, day: Number(e.target.value) } : x)))}><option value="0">Cùng ngày</option><option value="1">Hôm sau</option></Select>
              <Select aria-label={`Hướng log ${i + 1}`} className="w-28" value={ev.direction} onChange={(e) => setEvents(events.map((x, j) => (j === i ? { ...x, direction: e.target.value as SimEvent["direction"] } : x)))}><option value="in">Vào</option><option value="out">Ra</option><option value="unknown">Không rõ</option></Select>
              <Button size="sm" variant="ghost" aria-label="Xoá log" icon={<Trash2 className="h-4 w-4" />} onClick={() => setEvents(events.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" icon={<Plus className="h-4 w-4" />} disabledReason={events.length >= 20 ? "Tối đa 20 log" : null} onClick={() => setEvents([...events, { time: "12:00", day: 0, direction: "out" }])}>Thêm log</Button>
            <Button size="sm" variant="primary" icon={<Play className="h-4 w-4" />} loading={run.pending} disabledReason={!tid ? "Chọn ca" : null} onClick={() => void run.run(events, tid, date)}>Chạy mô phỏng</Button>
          </div>
        </div>
        <ErrorNotice err={run.error} />
        {res ? (
          <div className="space-y-3 rounded-lg border border-success/30 bg-success-soft/40 p-3" aria-live="polite">
            <p className="font-semibold text-navy">Kết quả: thời gian tính công <span className="text-lg">{res.totals.regular} phút</span> / lịch {res.totals.scheduled} phút</p>
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              {[["Ngoài lịch", res.totals.outside_schedule], ["OT thực tế", res.totals.ot_actual], ["OT được trả", res.totals.ot_payable], ["Chưa giải trình", res.totals.unresolved], ["Nghỉ có lương", res.totals.paid_leave], ["Phút đêm", res.totals.night], ["Đi muộn (nhãn)", res.totals.late], ["Về sớm (nhãn)", res.totals.early_out]].map(([l, v]) => <div key={String(l)} className="rounded-md bg-surface p-2"><p className="text-xs text-muted">{l}</p><p className="font-bold tabular-nums text-navy">{v} phút</p></div>)}
            </div>
            {res.intervals.length ? <p className="text-sm">Khoảng làm đã ghép: {res.intervals.map((x) => `${x.start_local.time} → ${x.end_local.time} (${x.minutes} phút${x.confidence === "low" ? ", độ tin cậy thấp" : ""})`).join("; ")}</p> : <p className="text-sm text-muted">Không ghép được khoảng làm nào.</p>}
            {res.segments.length ? <p className="text-sm">Đoạn theo ngày địa phương: {res.segments.map((s) => `${dmy(s.local_date)}: ${s.minutes} phút (đêm ${s.night_minutes})`).join(" · ")}</p> : null}
            {res.exceptions.length ? <ul className="space-y-1 text-sm">{res.exceptions.map((x, i) => <li key={i}><StatusBadge tone="danger">{x.category}</StatusBadge> {x.detail}</li>)}</ul> : null}
            {res.notes.length ? <ul className="list-disc pl-5 text-xs text-muted">{res.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export function ShiftLibrary() {
  const { can } = useSession();
  const state = useApi<Library>("/shift-templates");
  const [sel, setSel] = React.useState<string | null>(null);
  const [q, setQ] = React.useState("");
  const [form, setForm] = React.useState<"create" | "revise" | null>(null);
  const canManage = can("shift.manage");
  return (
    <div className="space-y-4">
      <ApiState state={state}>
        {(lib) => {
          const selected = lib.templates.find((t) => t.id === sel) ?? lib.templates[0] ?? null;
          const list = lib.templates.filter((t) => !q || `${t.code} ${t.name}`.toLowerCase().includes(q.toLowerCase()));
          return (
            <>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={canManage ? null : "Bạn không có quyền quản lý mẫu ca"} onClick={() => setForm("create")}>Tạo ca</Button>
                <Button variant="secondary" icon={<Play className="h-4 w-4" />} onClick={() => document.getElementById("g3-simulator")?.scrollIntoView({ behavior: "smooth" })}>Mô phỏng</Button>
                <Button variant="secondary" icon={<Save className="h-4 w-4" />} disabledReason={!canManage ? "Bạn không có quyền quản lý mẫu ca" : !selected ? "Chọn một ca" : null} onClick={() => setForm("revise")}>Lưu phiên bản</Button>
              </div>
              <Notice tone="info" title="Quy tắc miễn">Không cố định mọi ngày là 8 giờ hoặc mọi tháng là 26 công; ca đêm được tách đoạn theo ngày.</Notice>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                <Card title="Thư viện ca" icon={<BookOpen className="h-5 w-5" />}>
                  <label className="relative mb-3 block">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" aria-hidden />
                    <Input aria-label="Tìm ca theo tên, mã" className="pl-9" placeholder="Tìm ca theo tên, mã..." value={q} onChange={(e) => setQ(e.target.value)} />
                  </label>
                  <ul className="space-y-2">
                    {list.map((t) => (
                      <li key={t.id}>
                        <button type="button" onClick={() => setSel(t.id)} aria-pressed={selected?.id === t.id} className={cn("flex w-full items-start gap-3 rounded-lg border p-3 text-left", selected?.id === t.id ? "border-primary bg-primary-soft" : "border-border hover:bg-subtle")}>
                          {t.cross_midnight ? <Moon className="mt-0.5 h-5 w-5 text-ai" aria-hidden /> : <Sun className="mt-0.5 h-5 w-5 text-warning" aria-hidden />}
                          <span className="min-w-0">
                            <span className="block font-semibold text-navy">{t.name}</span>
                            <span className="block text-xs text-muted">{t.blocks.map((b) => `${b.start}-${b.end}`).join(" + ")} · {t.paid_minutes} phút có trả · v{t.revision}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                    {!list.length ? <li className="text-sm text-muted">Không có ca phù hợp. {canManage ? "Bấm “Tạo ca” để thêm." : ""}</li> : null}
                  </ul>
                </Card>
                <div className="space-y-4 xl:col-span-2">
                  {selected ? (
                    <Card title={<span className="flex flex-wrap items-center gap-2">{selected.name} <StatusBadge tone="info">{selected.code}</StatusBadge> <StatusBadge tone={selected.current ? "success" : "neutral"}>{selected.current ? "Đang áp dụng" : `Hiệu lực ${dmy(selected.valid_from)}`}</StatusBadge></span>} subtitle={`Phiên bản ${selected.revision} · từ ${dmy(selected.valid_from)}${selected.valid_to ? ` đến ${dmy(selected.valid_to)}` : ""}`} icon={<Settings2 className="h-5 w-5" />}>
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[220px_1fr_160px]">
                        <KeyValue items={[
                          { label: "Giờ bắt đầu", value: selected.blocks[0].start },
                          { label: "Giờ kết thúc", value: `${selected.blocks[selected.blocks.length - 1].end}${selected.cross_midnight ? " (hôm sau)" : ""}` },
                          { label: "Nghỉ giữa ca", value: selected.breaks.length ? selected.breaks.map((b) => `${b.start}-${b.end} ${b.paid ? "có trả" : "không trả"}`).join("; ") : "Không" },
                          { label: "Kỹ năng", value: selected.required_skills.join(", ") || "Không yêu cầu" }
                        ]} />
                        <div>
                          <p className="mb-2 text-sm font-semibold text-navy">Timeline ca{selected.cross_midnight ? " (qua ngày)" : ""}</p>
                          <Timeline parts={selected.timeline} />
                        </div>
                        <div className="flex flex-col items-center justify-center rounded-lg bg-subtle p-3 text-center">
                          <p className="text-xs text-muted">Tổng thời gian làm việc</p>
                          <p className="text-3xl font-extrabold text-navy tabular-nums">{selected.paid_minutes}</p>
                          <p className="text-xs text-muted">phút có trả lương</p>
                        </div>
                      </div>
                      <div className="mt-4 overflow-x-auto">
                        <table className="w-full text-sm">
                          <caption className="sr-only">Các phiên bản của ca</caption>
                          <thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Phiên bản</th><th className="px-3 py-2 text-left">Hiệu lực</th><th className="px-3 py-2 text-right">Phút có trả</th><th className="px-3 py-2 text-left">Sử dụng</th></tr></thead>
                          <tbody>
                            {selected.revisions.map((r) => <tr key={r.id} className="border-t border-border"><td className="px-3 py-2">v{r.revision}</td><td className="px-3 py-2">{dmy(r.valid_from)} → {r.valid_to ? dmy(r.valid_to) : "nay"}</td><td className="px-3 py-2 text-right tabular-nums">{r.paid_minutes}</td><td className="px-3 py-2 text-xs text-muted">{r.id === selected.id ? `${selected.usage.past} ca đã qua, ${selected.usage.future} ca sắp tới` : "Giữ nguyên cho bảng công đã tính"}</td></tr>)}
                          </tbody>
                        </table>
                      </div>
                    </Card>
                  ) : null}
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {selected ? (
                      <Card title="Cửa sổ ghép log (quy tắc chấm công)" icon={<Clock className="h-5 w-5" />}>
                        <KeyValue items={[
                          { label: "Cho phép ghép log sớm", value: `${selected.window_before_min} phút` },
                          { label: "Cho phép ghép log muộn", value: `${selected.window_after_min} phút` },
                          { label: "Khoảng làm tối đa", value: `${selected.max_interval_min} phút` },
                          { label: "Ân hạn nhãn đi muộn/về sớm", value: `${selected.grace_min} phút (chỉ gắn nhãn, không trừ tiền)` },
                          { label: "Xử lý ngoài cửa sổ", value: "Không ghép log; tạo ngoại lệ sai ca nếu có log trong ngày" }
                        ]} />
                        <p className="mt-2 rounded-md bg-subtle p-2 text-xs text-muted">Ví dụ ca {selected.code}: nhận log từ {selected.window_local.start} đến {selected.window_local.end}.</p>
                      </Card>
                    ) : null}
                    <Card title="Quy tắc công" icon={<BookOpen className="h-5 w-5" />}>
                      <ul className="space-y-2 text-sm">{lib.rules.map((r) => <li key={r} className="flex gap-2"><span className="text-success" aria-hidden>✓</span>{r}</li>)}</ul>
                      {lib.policy ? <p className="mt-3 text-xs text-muted">{lib.policy.name}: nghỉ giữa hai ca tối thiểu {lib.policy.min_rest_minutes / 60} giờ, giới hạn OT {lib.policy.ot_monthly_limit_minutes / 60} giờ/tháng. {lib.policy.verified ? "" : lib.policy.note}</p> : null}
                    </Card>
                  </div>
                  <Simulator lib={lib} selected={selected} />
                </div>
              </div>
              <TemplateForm open={form !== null} onClose={() => setForm(null)} base={form === "revise" ? selected : null} today={lib.today} onSaved={state.reload} />
            </>
          );
        }}
      </ApiState>
    </div>
  );
}
