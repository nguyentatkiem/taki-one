"use client";
/**
 * S18 Lịch biên tập và xuất bản (/calendar) · nhóm G3 (docs/spec/ui/SEO_18.jpg).
 * Lịch tháng/tuần + danh sách. Giờ địa phương + timezone + UTC do server tính; giờ không tồn tại hoặc trùng do DST
 * phải chọn rõ. Kéo lịch chỉ đổi lịch dự kiến; "Lên lịch thật" tạo changeset content.schedule qua gateway.
 * Lịch dự kiến và lịch CMS đã xác nhận là hai trạng thái (CMS xác nhận suy ra từ lệnh + xác minh của worker).
 */
import * as React from "react";
import Link from "next/link";
import { CalendarPlus, ChevronLeft, ChevronRight, Send, XCircle } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, SegmentedControl, Select, StateBadge, StatusBadge, cn, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ProblemNotice, fmtLocal, fmtUtc } from "@/components/g3-shared";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";

interface Item { id: string; content_id: string; title: string; content_state: string; author: string | null; expert_name: string | null; local_datetime: string; timezone: string; utc_at: string; date: string; state: string; effective_state: string; derived_from_command: boolean; remote_confirmed: boolean; changeset_id: string | null; changeset_status: string | null; command_state: string | null; content_ready: boolean; review_deadline: string | null; created_by_name: string; cancelled_by_name: string | null; cancel_reason: string | null; version: number; conflicts: string[] }
interface Data { month: string; grid_start: string; grid_end: string; today: string; items: Item[]; week_queue: Item[]; unscheduled: { id: string; title: string; state: string; author: string | null; ready: boolean; site_id: string }[]; sites: { id: string; domain: string; timezone: string }[]; can: { manage: boolean; commit: boolean } }

const TZS = ["Asia/Ho_Chi_Minh", "Asia/Bangkok", "Asia/Singapore", "Asia/Tokyo", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "UTC"];
const DOW = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];

function addDays(ymd: string, n: number) {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
function shiftMonth(m: string, n: number) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

function Chip({ it, onOpen, draggable }: { it: Item; onOpen: () => void; draggable: boolean }) {
  const cancelled = ["cancelled", "failed"].includes(it.state);
  return (
    <button type="button" draggable={draggable} onDragStart={(e) => { e.dataTransfer.setData("text/plain", it.id); e.dataTransfer.effectAllowed = "move"; }} onClick={onOpen}
      className={cn("block w-full truncate rounded px-1.5 py-1 text-left text-[11px] font-semibold", it.remote_confirmed ? "border border-success/50 bg-success-soft text-success" : cancelled ? "border border-border bg-subtle text-muted line-through" : it.state === "scheduled_local" ? "border border-primary/40 bg-primary-soft text-primary" : "border border-dashed border-border-strong bg-surface text-navy", it.conflicts.length > 0 && !cancelled && "ring-1 ring-warning")}
      title={`${it.title} · ${it.local_datetime.slice(11)} ${it.timezone}${it.conflicts.length ? ` · ${it.conflicts.join("; ")}` : ""}`}>
      {it.local_datetime.slice(11)} {it.title}
    </button>
  );
}

export default function CalendarPage() {
  const toast = useToast();
  const [f, setF] = useUrlState({ month: "", view: "month", site_id: "", week: "" });
  const state = useApi<Data>(`/calendar${qs({ month: f.month, site_id: f.site_id })}`);
  const [open, setOpen] = React.useState<Item | null>(null);
  const [form, setForm] = React.useState<{ mode: "create" | "move"; schedule?: Item; content_id: string; local: string; timezone: string; candidates: string[] | null; utc_choice: string; error: ApiError | null } | null>(null);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const d0 = state.data;

  const submitForm = useAction(async (key) => {
    const fm = form!;
    const body: Record<string, unknown> = { local_datetime: fm.local, timezone: fm.timezone, ...(fm.utc_choice ? { utc_choice: fm.utc_choice } : {}) };
    try {
      const r = fm.mode === "create" ? await api.post<{ state: string; utc_at: string }>("/schedules", { content_id: fm.content_id, ...body }, key) : await api.patch<{ state: string; utc_at: string }>(`/schedules/${fm.schedule!.id}`, { expected_version: fm.schedule!.version, ...body }, key);
      toast.push({ tone: "success", title: fm.mode === "create" ? (r.data.state === "planned" ? "Đã thêm lịch dự kiến (bài chưa duyệt, không tự đăng)" : "Đã đặt lịch cho bản đã duyệt") : "Đã đổi lịch dự kiến", detail: `UTC ${fmtUtc(r.data.utc_at)}` });
      setForm(null);
      setOpen(null);
      state.reload();
      return r;
    } catch (e) {
      const err = e as ApiError;
      const cand = (err.details?.candidates as string[] | undefined) ?? null;
      setForm((x) => (x ? { ...x, error: err, candidates: err.details?.issue === "ambiguous" ? cand : null } : x));
      throw e;
    }
  }, { silent: true });
  const commit = useAction(async (key, it: Item) => {
    const r = await api.post<{ changeset_id: string }>(`/schedules/${it.id}/commit`, { expected_version: it.version }, key);
    toast.push({ tone: "success", title: "Đã tạo changeset lên lịch", detail: "Cần preflight và duyệt theo hash trước khi gửi CMS" });
    setOpen(null);
    state.reload();
    return r;
  });
  const cancel = useAction(async (key, reason: string) => {
    const r = await api.post<{ note: string }>(`/schedules/${open!.id}/cancel`, { expected_version: open!.version, reason }, key);
    toast.push({ tone: "success", title: "Đã huỷ lịch", detail: r.data.note });
    setCancelOpen(false);
    setOpen(null);
    state.reload();
    return r;
  });
  const dropMove = async (scheduleId: string, date: string) => {
    const it = d0?.items.find((x) => x.id === scheduleId);
    if (!it || it.date === date) return;
    if (!["planned", "approved"].includes(it.state)) {
      toast.push({ tone: "warning", title: "Lịch đã gửi CMS không kéo trực tiếp được", detail: "Đổi lịch cần changeset mới" });
      return;
    }
    setForm({ mode: "move", schedule: it, content_id: it.content_id, local: `${date}T${it.local_datetime.slice(11)}`, timezone: it.timezone, candidates: null, utc_choice: "", error: null });
  };

  const listColumns: Column<Item>[] = [
    { key: "time", header: "Giờ địa phương", cell: (i) => <span className="tabular-nums">{fmtLocal(i.local_datetime)} <span className="text-xs text-muted">{i.timezone}</span></span> },
    { key: "utc", header: "UTC", hideable: true, cell: (i) => <span className="text-xs tabular-nums text-muted">{fmtUtc(i.utc_at)}</span> },
    { key: "title", header: "Nội dung", cell: (i) => <Link href={`/content/${i.content_id}/edit`} onClick={(e) => e.stopPropagation()} className="font-semibold text-primary hover:underline">{i.title}</Link> },
    { key: "stage", header: "Giai đoạn bài", cell: (i) => <StateBadge state={i.content_state} /> },
    { key: "state", header: "Lịch", cell: (i) => <span className="flex flex-wrap gap-1"><StateBadge state={i.effective_state} />{i.derived_from_command ? <span className="text-[11px] text-muted">(theo lệnh CMS)</span> : null}</span> },
    { key: "deadline", header: "Hạn duyệt", hideable: true, cell: (i) => (i.review_deadline ? fmtLocal(`${i.review_deadline}T`).trim() : <span className="text-success">Đã duyệt</span>) },
    { key: "conflicts", header: "Xung đột", cell: (i) => (i.conflicts.length ? <span className="text-xs text-warning">{i.conflicts.join("; ")}</span> : <span className="text-muted">Không</span>) }
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Lịch biên tập và xuất bản"
        subtitle="Điều phối sản xuất, chuyên gia duyệt và lịch đăng. Lịch dự kiến khác lịch CMS đã xác nhận."
        actions={<Button variant="primary" icon={<CalendarPlus className="h-4 w-4" />} disabledReason={d0?.can.manage ? null : "Cần quyền quản lý lịch"} onClick={() => setForm({ mode: "create", content_id: d0?.unscheduled[0]?.id ?? "", local: `${addDays(d0?.today ?? "2026-12-01", 3)}T09:00`, timezone: d0?.sites.find((s) => s.id === d0?.unscheduled[0]?.site_id)?.timezone ?? "Asia/Ho_Chi_Minh", candidates: null, utc_choice: "", error: null })}>Đặt lịch</Button>}
      />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button size="sm" aria-label="Tháng trước" icon={<ChevronLeft className="h-4 w-4" />} onClick={() => setF({ month: shiftMonth(d0?.month ?? "2026-11", -1) })} />
            <span className="min-w-[120px] text-center text-base font-bold text-navy">Tháng {d0 ? `${d0.month.slice(5)}/${d0.month.slice(0, 4)}` : ""}</span>
            <Button size="sm" aria-label="Tháng sau" icon={<ChevronRight className="h-4 w-4" />} onClick={() => setF({ month: shiftMonth(d0?.month ?? "2026-11", 1) })} />
          </div>
          <SegmentedControl label="Chế độ xem" value={f.view as "month" | "week" | "list"} onChange={(v) => setF({ view: v })} options={[{ key: "month", label: "Tháng" }, { key: "week", label: "Tuần" }, { key: "list", label: "Danh sách" }]} />
          {d0 && d0.sites.length > 1 ? <Select aria-label="Website" value={f.site_id} onChange={(e) => setF({ site_id: e.target.value || null })} className="w-auto"><option value="">Tất cả website</option>{d0.sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select> : null}
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted" aria-label="Chú giải">
            <span className="inline-flex items-center gap-1"><span className="h-3 w-5 rounded border border-dashed border-border-strong" />Dự kiến</span>
            <span className="inline-flex items-center gap-1"><span className="h-3 w-5 rounded border border-primary/40 bg-primary-soft" />Đã lên lịch nội bộ</span>
            <span className="inline-flex items-center gap-1"><span className="h-3 w-5 rounded border border-success/50 bg-success-soft" />CMS đã xác nhận</span>
          </div>
        </div>
      </Card>
      <ApiState state={state}>
        {(d) => {
          const days = Array.from({ length: 42 }, (_, i) => addDays(d.grid_start, i));
          const weekStart = f.week || addDays(d.today, -((new Date(`${d.today}T00:00:00Z`).getUTCDay() + 6) % 7));
          const byDate = (day: string) => d.items.filter((i) => i.date === day);
          const drag = d.can.manage;
          return (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              <div className="min-w-0 xl:col-span-9">
                {f.view === "list" ? (
                  <DataTable columns={listColumns} rows={d.items} rowKey={(i) => i.id} onRowClick={setOpen} caption="Danh sách lịch" empty={<EmptyState title="Chưa có lịch trong tháng" />} footer={{ total: d.items.length, source: "schedules + lệnh xuất bản" }} mobileCard={(i) => <div className="space-y-1"><p className="font-semibold text-navy">{i.title}</p><p className="text-xs text-muted">{fmtLocal(i.local_datetime)} {i.timezone}</p><StateBadge state={i.effective_state} /></div>} />
                ) : f.view === "week" ? (
                  <Card title={`Tuần ${fmtLocal(`${weekStart}T`).trim()}`} actions={<><Button size="sm" aria-label="Tuần trước" icon={<ChevronLeft className="h-4 w-4" />} onClick={() => setF({ week: addDays(weekStart, -7), month: addDays(weekStart, -7).slice(0, 7) })} /><Button size="sm" aria-label="Tuần sau" icon={<ChevronRight className="h-4 w-4" />} onClick={() => setF({ week: addDays(weekStart, 7), month: addDays(weekStart, 7).slice(0, 7) })} /></>}>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-7">
                      {Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((day, i) => (
                        <div key={day} onDragOver={(e) => drag && e.preventDefault()} onDrop={(e) => { e.preventDefault(); void dropMove(e.dataTransfer.getData("text/plain"), day); }} className={cn("min-h-[140px] rounded-md border p-2", day === d.today ? "border-primary" : "border-border")}>
                          <p className="mb-1 text-xs font-semibold text-muted">{DOW[i]} {day.slice(8)}/{day.slice(5, 7)}</p>
                          <div className="space-y-1">{byDate(day).map((it) => <Chip key={it.id} it={it} draggable={drag && ["planned", "approved"].includes(it.state)} onOpen={() => setOpen(it)} />)}</div>
                        </div>
                      ))}
                    </div>
                    {!d.items.some((i) => i.date >= weekStart && i.date <= addDays(weekStart, 6)) ? <p className="mt-2 text-sm text-muted">Tuần này chưa có lịch (dữ liệu tải theo tháng {d.month}).</p> : null}
                  </Card>
                ) : (
                  <Card bodyClassName="p-3">
                    <div className="space-y-2 md:hidden">
                      {d.items.length ? d.items.map((it) => <button key={it.id} type="button" onClick={() => setOpen(it)} className="block w-full rounded-md border border-border p-2 text-left text-sm"><span className="font-semibold text-navy">{it.title}</span><span className="block text-xs text-muted">{fmtLocal(it.local_datetime)} {it.timezone}</span><StateBadge state={it.effective_state} /></button>) : <EmptyState title="Chưa có lịch trong tháng" />}
                    </div>
                    <div className="hidden md:block">
                      <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-muted">{DOW.map((x) => <div key={x} className="py-1">{x}</div>)}</div>
                      <div className="grid grid-cols-7 gap-1">
                        {days.map((day) => {
                          const inMonth = day.slice(0, 7) === d.month;
                          return (
                            <div key={day} onDragOver={(e) => drag && e.preventDefault()} onDrop={(e) => { e.preventDefault(); void dropMove(e.dataTransfer.getData("text/plain"), day); }} className={cn("min-h-[96px] rounded-md border p-1", inMonth ? "border-border bg-surface" : "border-transparent bg-subtle/50", day === d.today && "border-primary ring-1 ring-primary/30")} aria-label={`Ngày ${day}`}>
                              <p className={cn("mb-1 text-right text-[11px] font-semibold", inMonth ? "text-navy" : "text-muted")}>{Number(day.slice(8))}</p>
                              <div className="space-y-1">{byDate(day).map((it) => <Chip key={it.id} it={it} draggable={drag && ["planned", "approved"].includes(it.state)} onOpen={() => setOpen(it)} />)}</div>
                            </div>
                          );
                        })}
                      </div>
                      <p className="mt-2 text-xs text-muted">Kéo thẻ lịch dự kiến sang ngày khác để đổi kế hoạch; bài chưa duyệt không bao giờ tự đăng.</p>
                    </div>
                  </Card>
                )}
              </div>
              <div className="space-y-5 xl:col-span-3">
                <Card title="Hàng chờ 7 ngày tới">
                  {d.week_queue.length ? <ul className="space-y-2 text-sm">{d.week_queue.map((it) => <li key={it.id}><button type="button" onClick={() => setOpen(it)} className="w-full text-left"><span className="font-semibold text-navy">{it.title}</span><span className="block text-xs text-muted">{fmtLocal(it.local_datetime)} · <StateBadge state={it.effective_state} /></span>{it.conflicts.length ? <span className="block text-xs text-warning">{it.conflicts.join("; ")}</span> : null}</button></li>)}</ul> : <p className="text-sm text-muted">Không có lịch trong 7 ngày tới.</p>}
                </Card>
                <Card title="Chưa có lịch">
                  {d.unscheduled.length ? (
                    <ul className="space-y-2 text-sm">
                      {d.unscheduled.map((c) => (
                        <li key={c.id} className="flex items-start justify-between gap-2">
                          <span className="min-w-0"><span className="block truncate font-semibold text-navy">{c.title}</span><StateBadge state={c.state} />{!c.ready ? <span className="ml-1 text-[11px] text-muted">chỉ lịch dự kiến</span> : null}</span>
                          <Button size="sm" disabledReason={d.can.manage ? null : "Cần quyền quản lý lịch"} onClick={() => setForm({ mode: "create", content_id: c.id, local: `${addDays(d.today, 3)}T09:00`, timezone: d.sites.find((s) => s.id === c.site_id)?.timezone ?? "Asia/Ho_Chi_Minh", candidates: null, utc_choice: "", error: null })}>Đặt lịch</Button>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Mọi bài đang làm đều đã có lịch.</p>}
                </Card>
              </div>
            </div>
          );
        }}
      </ApiState>

      <Drawer open={Boolean(open)} onClose={() => setOpen(null)} title={open?.title ?? ""} footer={open ? <>
        <Button icon={<XCircle className="h-4 w-4" />} variant="danger" disabledReason={!d0?.can.manage ? "Cần quyền quản lý lịch" : ["cancelled", "failed"].includes(open.state) ? "Lịch đã kết thúc" : open.remote_confirmed ? "CMS đã nhận: cần changeset huỷ lịch và đối soát remote" : null} onClick={() => setCancelOpen(true)}>Huỷ lịch</Button>
        <Button disabledReason={!d0?.can.manage ? "Cần quyền quản lý lịch" : !["planned", "approved"].includes(open.state) ? "Lịch đã gửi CMS: đổi lịch cần changeset mới" : null} onClick={() => setForm({ mode: "move", schedule: open, content_id: open.content_id, local: open.local_datetime, timezone: open.timezone, candidates: null, utc_choice: "", error: null })}>Đổi lịch</Button>
        <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={commit.pending} disabledReason={!d0?.can.commit ? "Cần quyền quản lý lịch và tạo changeset" : !["planned", "approved"].includes(open.state) ? "Đã lên lịch thật" : !open.content_ready ? "Bài chưa được duyệt cuối cho bản hiện tại: chỉ là lịch dự kiến" : null} onClick={() => commit.run(open)}>Lên lịch thật</Button>
      </> : undefined}>
        {open ? (
          <div className="space-y-4">
            <ProblemNotice error={commit.error} />
            <div className="flex flex-wrap gap-2"><StateBadge state={open.effective_state} />{open.derived_from_command ? <StatusBadge tone="neutral">Theo lệnh CMS + xác minh</StatusBadge> : null}<StateBadge state={open.content_state} /></div>
            {open.conflicts.length ? <Notice tone="warning" title="Xung đột">{open.conflicts.join("; ")}</Notice> : null}
            <KeyValue items={[
              { label: "Giờ địa phương", value: `${fmtLocal(open.local_datetime)} (${open.timezone})` },
              { label: "UTC", value: fmtUtc(open.utc_at) },
              { label: "Hạn duyệt (ước tính)", value: open.review_deadline ? fmtLocal(`${open.review_deadline}T`).trim() : "Đã duyệt" },
              { label: "Tác giả", value: open.author ?? "N/A" },
              { label: "Chuyên gia", value: open.expert_name ?? "Không yêu cầu" },
              { label: "Tạo bởi", value: open.created_by_name },
              { label: "Changeset", value: open.changeset_id ? <Link href={`/publishing/${open.changeset_id}`} className="text-primary hover:underline">{open.changeset_id} ({open.changeset_status}{open.command_state ? `, lệnh ${open.command_state}` : ""})</Link> : "Chưa tạo" }
            ]} />
            {open.cancel_reason ? <Notice tone="neutral" title={`Đã huỷ bởi ${open.cancelled_by_name ?? "N/A"}`}>{open.cancel_reason}</Notice> : null}
            <p className="text-xs text-muted">Lên lịch thật chỉ tạo changeset; bài chỉ là "đã đăng" khi bước xác minh đọc lại CMS thành công.</p>
            <Link href={`/content/${open.content_id}/edit`} className="text-sm text-primary hover:underline">Mở nội dung</Link>
          </div>
        ) : null}
      </Drawer>

      <ConfirmDialog open={cancelOpen} onClose={() => setCancelOpen(false)} onConfirm={(reason) => cancel.run(reason)} title="Huỷ lịch đăng" tone="danger" confirmLabel="Huỷ lịch" requireReason loading={cancel.pending} description={open?.state === "scheduled_local" ? "Changeset lên lịch chưa gửi CMS sẽ bị huỷ cùng. Nếu CMS đã nhận lệnh, hệ thống sẽ từ chối và yêu cầu đối soát remote." : "Huỷ lịch dự kiến; không ảnh hưởng website."}>
        <ProblemNotice error={cancel.error} />
      </ConfirmDialog>

      <Modal open={Boolean(form)} onClose={() => setForm(null)} title={form?.mode === "move" ? "Đổi lịch dự kiến" : "Đặt lịch đăng"} footer={<>
        <Button onClick={() => setForm(null)}>Huỷ</Button>
        <Button variant="primary" loading={submitForm.pending} disabledReason={!form?.content_id ? "Chọn nội dung" : !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(form?.local ?? "") ? "Nhập ngày giờ" : form?.candidates && !form.utc_choice ? "Chọn một trong hai thời điểm UTC" : null} onClick={() => submitForm.run()}>{form?.mode === "move" ? "Đổi lịch" : "Đặt lịch"}</Button>
      </>}>
        {form ? (
          <div className="space-y-4">
            {form.error && !form.candidates ? <ProblemNotice error={form.error} /> : null}
            {form.mode === "create" ? (
              <Field label="Nội dung" required htmlFor="s-content" hint="Bài chưa duyệt chỉ tạo lịch dự kiến, không tự đăng">
                <Select id="s-content" value={form.content_id} onChange={(e) => setForm({ ...form, content_id: e.target.value })}>
                  <option value="">Chọn bài…</option>
                  {d0?.unscheduled.map((c) => <option key={c.id} value={c.id}>{c.title}{c.ready ? " (đã duyệt)" : ""}</option>)}
                </Select>
              </Field>
            ) : <p className="text-sm font-semibold text-navy">{form.schedule?.title}</p>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Ngày giờ địa phương" required htmlFor="s-local"><Input id="s-local" type="datetime-local" value={form.local} onChange={(e) => setForm({ ...form, local: e.target.value.slice(0, 16), candidates: null, utc_choice: "", error: null })} /></Field>
              <Field label="Múi giờ đăng" required htmlFor="s-tz" hint="Lấy theo website, không theo trình duyệt"><Select id="s-tz" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value, candidates: null, utc_choice: "", error: null })}>{[...new Set([form.timezone, ...TZS])].map((z) => <option key={z} value={z}>{z}</option>)}</Select></Field>
            </div>
            {form.candidates ? (
              <fieldset className="rounded-md border border-warning/50 bg-warning-soft/40 p-3">
                <legend className="px-1 text-sm font-semibold text-warning">Giờ này xảy ra hai lần do lùi giờ: chọn rõ</legend>
                {form.candidates.map((c) => (
                  <label key={c} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="utc-choice" value={c} checked={form.utc_choice === c} onChange={() => setForm({ ...form, utc_choice: c })} className="accent-[var(--color-primary)]" />
                    {fmtUtc(c)}
                  </label>
                ))}
              </fieldset>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
