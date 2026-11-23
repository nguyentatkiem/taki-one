"use client";
/**
 * S14 Xếp ca và đổi ca: lịch tuần theo đơn vị (cột nhân sự cố định, cuộn ngang), bản nháp/đã công bố,
 * kéo thả hoặc bấm ô để xếp ca (kiểm tra trước khi lưu), gợi ý lịch tất định, kế hoạch phủ ca, yêu cầu đổi ca, công bố.
 * Bản nháp không ảnh hưởng chấm công/payroll; công bố chặn khi còn trùng ca hoặc thiếu người.
 */
import * as React from "react";
import { AlertTriangle, ArrowLeftRight, ChevronLeft, ChevronRight, FilePlus2, Info, Layers, Megaphone, Move, Sparkles } from "lucide-react";
import { Button, Card, ConfirmDialog, Drawer, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ApprovalDialog } from "@/components/common";
import { api, newIdempotencyKey, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ErrorNotice, ShiftPill, StatusTag, WD, dmy, weekdayOf } from "./g3-shared";

interface CellItem { assignment_id: string; shift_template_id: string; code: string; name: string; color: string | null; start: string | null; end: string | null; kind: "day" | "night"; source: string; changed: boolean; conflict: boolean; warning: boolean }
interface Row { employment_id: string; employee_code: string; full_name: string; title: string | null; skills: string[]; cells: Record<string, { items: CellItem[]; leave: string | null; employed: boolean }> }
interface Issue { code: string; severity: string; message: string; employment_id?: string; business_date?: string; shift_code?: string; assignment_ids?: string[] }
interface Coverage { date: string; shift_code: string; required: number; assigned: number; gap: number; skill: string | null; on_gap: string }
interface Swap { id: string; business_date: string; from: { employment_id: string; code: string; name: string; assignment_id: string }; to: { employment_id: string; code: string; name: string; assignment_id: string | null }; reason: string | null; status: string; checks: { warnings?: Issue[]; coverage?: Coverage[] }; coverage_gap: boolean; proposal_hash: string; created_at: string; version: number; approval: { id: string; state: string; assignee_role: string | null; subject_hash: string; can_decide: boolean; can_decide_reason: string | null } | null; can_respond: boolean }
interface RosterData {
  units: { id: string; name: string; has_draft: boolean }[]; unit_id: string; week_start: string; week_dates: string[];
  versions: { id: string; period_from: string; period_to: string; version_no: number; status: string; published_hash: string | null; published_at: string | null; note: string | null; version: number }[];
  selected_version: { id: string; status: string; version_no: number; version: number; period_from: string; period_to: string; published_hash: string | null; note: string | null };
  templates: { id: string; code: string; name: string; color: string | null; start: string; end: string; cross_midnight: boolean; required_skills: string[] }[];
  rows: Row[]; coverage: Coverage[]; simulation: { blockers: Issue[]; warnings: Issue[]; blockers_in_week: number; counts: { blockers: number; warnings: number } };
  swaps: Swap[]; criteria: string; today: string;
  can: { edit: boolean; edit_reason: string | null; publish: boolean; publish_reason: string | null; create_draft: boolean; create_draft_reason: string | null; swap: boolean };
}
interface Suggestion { action: "remove" | "assign"; employment_id: string; employee_code: string; business_date: string; shift_code: string; shift_template_id: string | null; assignment_id?: string; reason: string }

function addDays(d: string, n: number) {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

interface EditTarget { employment_id: string; employee_code: string; business_date: string; replace?: CellItem | null; move_from?: { employment_id: string; business_date: string; item: CellItem } | null }

function AssignDialog({ target, data, onClose, onSaved }: { target: EditTarget | null; data: RosterData; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [tpl, setTpl] = React.useState<string>("");
  const [issues, setIssues] = React.useState<Issue[] | null>(null);
  const [err, setErr] = React.useState<ApiError | null>(null);
  React.useEffect(() => {
    if (target) {
      setTpl(target.move_from ? target.move_from.item.shift_template_id : target.replace?.shift_template_id ?? "");
      setIssues(null);
      setErr(null);
    }
  }, [target]);
  const body = (dry: boolean, version: number) => ({ employment_id: target!.employment_id, business_date: target!.business_date, shift_template_id: tpl || null, replace_assignment_id: target!.replace?.assignment_id ?? null, expected_version: version, dry_run: dry });
  const validate = async () => {
    setErr(null);
    try {
      const r = await api.post<{ issues: Issue[] }>(`/rosters/${data.selected_version.id}/assignments`, body(true, data.selected_version.version), newIdempotencyKey("dry"));
      setIssues(r.data.issues);
    } catch (e) {
      setErr(e as ApiError);
    }
  };
  React.useEffect(() => { if (target) void validate(); }, [tpl, target]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useAction(async (key) => {
    let v = data.selected_version.version;
    const r = await api.post<{ version: number }>(`/rosters/${data.selected_version.id}/assignments`, body(false, v), key);
    v = r.data.version;
    if (target!.move_from) await api.post(`/rosters/${data.selected_version.id}/assignments`, { employment_id: target!.move_from.employment_id, business_date: target!.move_from.business_date, shift_template_id: null, replace_assignment_id: target!.move_from.item.assignment_id, expected_version: v, dry_run: false }, `${key}-mv`);
    toast.push({ tone: "success", title: "Đã lưu vào bản nháp (chưa công bố)" });
    onSaved();
    onClose();
    return r;
  });
  if (!target) return null;
  const blockers = (issues ?? []).filter((i) => i.severity === "blocker");
  return (
    <Modal open onClose={onClose} title={`${target.move_from ? "Chuyển ca" : "Xếp ca"} ${target.employee_code} · ${dmy(target.business_date)}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={save.pending} onClick={() => void save.run()}>{tpl ? "Lưu vào bản nháp" : "Đặt nghỉ"}</Button></>}>
      <div className="space-y-3">
        {target.move_from ? <p className="text-sm text-muted">Từ {target.move_from.item.code} ngày {dmy(target.move_from.business_date)} sang ô đã chọn.</p> : null}
        <Field label="Ca" htmlFor="as-tpl">
          <Select id="as-tpl" value={tpl} onChange={(e) => setTpl(e.target.value)}>
            <option value="">Nghỉ (bỏ ca)</option>
            {data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <div aria-live="polite">
          {issues === null ? <p className="text-sm text-muted">Đang kiểm tra trước khi lưu...</p> : issues.length ? (
            <Notice tone={blockers.length ? "danger" : "warning"} title={blockers.length ? `Thay đổi gây ${blockers.length} lỗi chặn công bố` : "Có cảnh báo"}>
              <ul className="list-disc pl-5 text-sm">{issues.map((i, k) => <li key={k}>{i.message}</li>)}</ul>
              {blockers.length ? <p className="mt-1 text-xs">Vẫn có thể lưu vào bản nháp; lịch chỉ công bố được khi hết lỗi chặn.</p> : null}
            </Notice>
          ) : <Notice tone="success" title="Không có xung đột với ô này" />}
        </div>
        <ErrorNotice err={err ?? save.error} />
      </div>
    </Modal>
  );
}

function SwapDialog({ open, onClose, data, onSaved }: { open: boolean; onClose: () => void; data: RosterData; onSaved: () => void }) {
  const toast = useToast();
  const { can, session } = useSession();
  const manager = can("roster.manage");
  const selfId = session?.current?.self?.employment_id ?? null;
  const fromOpts = data.rows.flatMap((r) => data.week_dates.filter((d) => d > data.today).flatMap((d) => r.cells[d]?.items.filter((i) => i.source === "published").map((i) => ({ r, d, i })) ?? [])).filter((x) => manager || x.r.employment_id === selfId);
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [toAsg, setToAsg] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [consent, setConsent] = React.useState(false);
  const [ack, setAck] = React.useState(false);
  React.useEffect(() => { if (open) { setFrom(""); setTo(""); setToAsg(""); setReason(""); setConsent(false); setAck(false); } }, [open]);
  const f = fromOpts.find((x) => x.i.assignment_id === from);
  const toRow = data.rows.find((r) => r.employment_id === to);
  const toItems = f && toRow ? toRow.cells[f.d]?.items.filter((i) => i.source === "published") ?? [] : [];
  const save = useAction(async (key) => {
    const r = await api.post<{ id: string; status: string }>("/shift-swaps", { from_assignment_id: from, to_employment_id: to, to_assignment_id: toAsg || null, reason: reason.trim(), recipient_consent: manager && consent, acknowledge_warnings: ack }, key);
    toast.push({ tone: "success", title: r.data.status === "applied" ? "Đã đổi ca trên lịch đang công bố" : r.data.status === "pending_approval" ? "Đã gửi đề nghị, chờ phê duyệt" : "Đã gửi đề nghị, chờ người nhận đồng ý" });
    onSaved();
    onClose();
    return r;
  });
  const ctx = save.error?.details as { checks?: { blockers?: Issue[]; warnings?: Issue[] } } | undefined;
  return (
    <Modal open={open} onClose={onClose} size="lg" title="Tạo yêu cầu đổi ca" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<ArrowLeftRight className="h-4 w-4" />} loading={save.pending} disabledReason={!from ? "Chọn ca cần đổi" : !to ? "Chọn người nhận" : reason.trim().length < 5 ? "Nhập lý do (tối thiểu 5 ký tự)" : null} onClick={() => void save.run()}>Gửi đề nghị</Button></>}>
      <div className="space-y-3">
        <p className="text-sm text-muted">Chỉ đổi ca trên lịch đang công bố từ ngày mai. Hệ thống kiểm tra trùng ca, thời gian nghỉ, kỹ năng và số người phủ ca trước khi gửi.</p>
        <Field label="Ca cần đổi" htmlFor="sw-from" required>
          <Select id="sw-from" value={from} onChange={(e) => { setFrom(e.target.value); setToAsg(""); }}>
            <option value="">Chọn ca</option>
            {fromOpts.map((x) => <option key={x.i.assignment_id} value={x.i.assignment_id}>{x.r.employee_code} {x.r.full_name} · {WD[weekdayOf(x.d)]} {dmy(x.d)} · {x.i.code}</option>)}
          </Select>
        </Field>
        <Field label="Người nhận" htmlFor="sw-to" required>
          <Select id="sw-to" value={to} onChange={(e) => { setTo(e.target.value); setToAsg(""); }}>
            <option value="">Chọn người nhận</option>
            {data.rows.filter((r) => r.employment_id !== f?.r.employment_id).map((r) => <option key={r.employment_id} value={r.employment_id}>{r.employee_code} {r.full_name}{r.skills.length ? ` (${r.skills.join(", ")})` : ""}</option>)}
          </Select>
        </Field>
        <Field label="Ca của người nhận trong ngày (đổi chéo, để trống = nhận thêm ca)" htmlFor="sw-toasg">
          <Select id="sw-toasg" value={toAsg} onChange={(e) => setToAsg(e.target.value)} disabled={!toItems.length}>
            <option value="">Không đổi chéo</option>
            {toItems.map((i) => <option key={i.assignment_id} value={i.assignment_id}>{i.code} {i.start}-{i.end}</option>)}
          </Select>
        </Field>
        <Field label="Lý do" htmlFor="sw-reason" required><Textarea id="sw-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {manager ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="h-4 w-4" />Người nhận đã đồng ý (quản lý xác nhận thay)</label> : null}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="h-4 w-4" />Tôi đã xem cảnh báo nghỉ giữa ca/kỹ năng (nếu có)</label>
        {ctx?.checks?.blockers?.length || ctx?.checks?.warnings?.length ? (
          <Notice tone={ctx.checks.blockers?.length ? "danger" : "warning"} title="Kết quả kiểm tra">
            <ul className="list-disc pl-5 text-sm">{[...(ctx.checks.blockers ?? []), ...(ctx.checks.warnings ?? [])].map((i, k) => <li key={k}>{i.message}</li>)}</ul>
          </Notice>
        ) : null}
        <ErrorNotice err={save.error} />
      </div>
    </Modal>
  );
}

export function RosterBoard() {
  const { can } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ unit: "", week: "", version: "" });
  const state = useApi<RosterData>(`/rosters${qs({ unit_id: f.unit || null, week_start: f.week || null, version_id: f.version || null })}`);
  const [edit, setEdit] = React.useState(false);
  const [target, setTarget] = React.useState<EditTarget | null>(null);
  const [drag, setDrag] = React.useState<{ employment_id: string; business_date: string; item: CellItem } | null>(null);
  const [swapOpen, setSwapOpen] = React.useState(false);
  const [decide, setDecide] = React.useState<Swap | null>(null);
  const [publish, setPublish] = React.useState(false);
  const [sugg, setSugg] = React.useState<Suggestion[] | null>(null);
  const [covDate, setCovDate] = React.useState("");
  const propose = useAction(async (key, versionId: string) => {
    const r = await api.post<{ suggestions: Suggestion[] }>("/roster-simulations", { roster_version_id: versionId, propose: true }, key);
    setSugg(r.data.suggestions);
    return r;
  });
  const applySuggestion = useAction(async (key, s: Suggestion, d: RosterData) => {
    const r = await api.post("/rosters/" + d.selected_version.id + "/assignments", { employment_id: s.employment_id, business_date: s.business_date, shift_template_id: s.action === "assign" ? s.shift_template_id : null, replace_assignment_id: s.action === "remove" ? s.assignment_id : null, expected_version: d.selected_version.version, dry_run: false }, key);
    setSugg((x) => (x ? x.filter((y) => y !== s) : x));
    state.reload();
    return r;
  });
  const doPublish = useAction(async (key, d: RosterData, note: string) => {
    const r = await api.post<{ published_hash: string }>(`/rosters/${d.selected_version.id}/publish`, { expected_version: d.selected_version.version, note: note || undefined }, key);
    toast.push({ tone: "success", title: "Đã công bố lịch", detail: `Mã phiên bản ${r.data.published_hash}` });
    setPublish(false);
    setF({ version: null });
    state.reload();
    return r;
  });
  const createDraft = useAction(async (key, d: RosterData) => {
    const r = await api.post<{ id: string }>("/rosters", { unit_id: d.unit_id, period: d.selected_version.period_from.slice(0, 7) }, key);
    toast.push({ tone: "success", title: "Đã tạo bản nháp từ lịch đang công bố" });
    setF({ version: r.data.id });
    return r;
  });
  const decideSwap = useAction(async (key, s: Swap, dec: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => {
    const r = await api.post(`/shift-swaps/${s.id}/decide`, dec, key);
    toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã duyệt đổi ca, lịch công bố được cập nhật" : "Đã từ chối đổi ca" });
    setDecide(null);
    state.reload();
    return r;
  });
  const respond = useAction(async (key, s: Swap, accept: boolean) => {
    const r = await api.post(`/shift-swaps/${s.id}/respond`, { accept, expected_version: s.version }, key);
    state.reload();
    return r;
  });
  return (
    <ApiState state={state}>
      {(d) => {
        const isDraft = d.selected_version.status === "draft";
        const covDay = covDate && d.week_dates.includes(covDate) ? covDate : d.coverage.find((c) => c.gap > 0)?.date ?? d.week_dates[0];
        const cov = d.coverage.filter((c) => c.date === covDay);
        const versionsForWeek = d.versions.filter((v) => d.week_dates.some((x) => v.period_from <= x && x < v.period_to));
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Đơn vị" htmlFor="ro-unit"><Select id="ro-unit" value={d.unit_id} onChange={(e) => setF({ unit: e.target.value, version: null, week: null })}>{d.units.map((u) => <option key={u.id} value={u.id}>{u.name}{u.has_draft ? " (có bản nháp)" : ""}</option>)}</Select></Field>
                <div className="flex items-center gap-1">
                  <Button variant="ghost" aria-label="Tuần trước" icon={<ChevronLeft className="h-4 w-4" />} onClick={() => setF({ week: addDays(d.week_start, -7) })} />
                  <span className="min-w-[190px] text-center text-sm font-semibold text-navy">Tuần {dmy(d.week_dates[0])} - {dmy(d.week_dates[6])}</span>
                  <Button variant="ghost" aria-label="Tuần sau" icon={<ChevronRight className="h-4 w-4" />} onClick={() => setF({ week: addDays(d.week_start, 7) })} />
                </div>
                <Field label="Phiên bản" htmlFor="ro-ver"><Select id="ro-ver" value={d.selected_version.id} onChange={(e) => setF({ version: e.target.value })}>{versionsForWeek.map((v) => <option key={v.id} value={v.id}>v{v.version_no} · {v.status === "draft" ? "Nháp" : v.status === "published" ? "Đã công bố" : "Bị thay thế"} · {v.period_from.slice(0, 7)}</option>)}</Select></Field>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant={edit ? "primary" : "secondary"} icon={<Move className="h-4 w-4" />} aria-pressed={edit} disabledReason={d.can.edit ? null : d.can.edit_reason} onClick={() => setEdit((x) => !x)}>{edit ? "Đang kéo ca" : "Kéo ca"}</Button>
                <Button variant="secondary" icon={<Sparkles className="h-4 w-4" />} loading={propose.pending} disabledReason={isDraft ? null : "Gợi ý áp dụng cho bản nháp"} onClick={() => void propose.run(d.selected_version.id)}>Đề xuất lịch</Button>
                <Button variant="primary" icon={<Megaphone className="h-4 w-4" />} disabledReason={d.can.publish ? null : d.can.publish_reason} onClick={() => setPublish(true)}>Công bố lịch</Button>
              </div>
            </div>
            <Notice tone="info">Gợi ý chỉ là lịch nháp; công bố kiểm tra trùng ca, thời gian nghỉ và người có quyền. {d.criteria}</Notice>
            <MetaBar meta={state.meta} onRefresh={state.reload} />
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_360px]">
              <Card title={<span className="flex flex-wrap items-center gap-2">Lịch ca tuần <StatusTag status={d.selected_version.status} /> {d.simulation.counts.blockers ? <StatusBadge tone="danger">{d.simulation.counts.blockers} lỗi chặn</StatusBadge> : null}</span>} subtitle={d.selected_version.published_hash ? `Mã phiên bản ${d.selected_version.published_hash}` : "Bản nháp chưa công bố: không ảnh hưởng chấm công di động và bảng công"} icon={<Layers className="h-5 w-5" />} bodyClassName="p-0"
                actions={d.can.create_draft ? <Button size="sm" variant="secondary" icon={<FilePlus2 className="h-4 w-4" />} loading={createDraft.pending} onClick={() => void createDraft.run(d)}>Tạo bản nháp</Button> : null}>
                <div className="flex flex-wrap gap-2 px-4 pt-3 text-xs text-muted">
                  {d.templates.map((t) => <span key={t.id} className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5">{t.cross_midnight || Number(t.start.slice(0, 2)) >= 18 ? "☾" : "☀"} {t.code} {t.start}-{t.end}</span>)}
                  <span className="inline-flex items-center gap-1 rounded-full border border-danger px-2 py-0.5 text-danger">Trùng ca</span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-warning px-2 py-0.5">Khác bản công bố</span>
                </div>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full min-w-[820px] border-collapse text-sm">
                    <caption className="sr-only">Lịch ca tuần theo nhân sự</caption>
                    <thead className="bg-table-head">
                      <tr>
                        <th scope="col" className="sticky left-0 z-10 min-w-[190px] bg-table-head px-3 py-2 text-left">Nhân sự</th>
                        {d.week_dates.map((x) => <th key={x} scope="col" className={cn("px-2 py-2 text-center", [0, 6].includes(weekdayOf(x)) && "text-muted")}>{WD[weekdayOf(x)]}<span className="block text-xs font-normal">{dmy(x).slice(0, 5)}</span></th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {d.rows.map((r) => (
                        <tr key={r.employment_id} className="border-t border-border">
                          <th scope="row" className="sticky left-0 z-[1] bg-surface px-3 py-2 text-left font-normal">
                            <span className="block font-semibold text-navy">{r.full_name}</span>
                            <span className="block text-xs text-muted">{r.employee_code}{r.title ? ` · ${r.title}` : ""}</span>
                          </th>
                          {d.week_dates.map((x) => {
                            const c = r.cells[x];
                            const editable = edit && d.can.edit && x > d.today && c?.employed;
                            return (
                              <td key={x} className={cn("min-w-[92px] px-1.5 py-1.5 align-top", editable && "cursor-pointer hover:bg-primary-soft/40")}
                                onDragOver={(e) => { if (editable && drag) e.preventDefault(); }}
                                onDrop={(e) => { e.preventDefault(); if (editable && drag) { setTarget({ employment_id: r.employment_id, employee_code: r.employee_code, business_date: x, move_from: drag }); setDrag(null); } }}>
                                <div className="space-y-1">
                                  {c?.items.map((i) => (
                                    <div key={i.assignment_id} draggable={Boolean(editable)} onDragStart={() => setDrag({ employment_id: r.employment_id, business_date: x, item: i })}>
                                      {editable ? (
                                        <button type="button" className="w-full" aria-label={`Sửa ca ${i.code} của ${r.employee_code} ngày ${dmy(x)}`} onClick={() => setTarget({ employment_id: r.employment_id, employee_code: r.employee_code, business_date: x, replace: i })}>
                                          <ShiftPill code={i.code} name={`${i.name} ${i.start}-${i.end}`} kind={i.kind} conflict={i.conflict} changed={i.changed} />
                                        </button>
                                      ) : <ShiftPill code={i.code} name={`${i.name} ${i.start}-${i.end}`} kind={i.kind} conflict={i.conflict} changed={i.changed} />}
                                      {i.conflict ? <span className="mt-0.5 flex items-center justify-center gap-1 text-[10px] font-semibold text-danger"><AlertTriangle className="h-3 w-3" aria-hidden />Trùng ca</span> : null}
                                    </div>
                                  ))}
                                  {!c?.items.length ? (
                                    editable ? <button type="button" className="w-full rounded-md border border-dashed border-border-strong py-1 text-xs text-muted hover:border-primary" aria-label={`Xếp ca cho ${r.employee_code} ngày ${dmy(x)}`} onClick={() => setTarget({ employment_id: r.employment_id, employee_code: r.employee_code, business_date: x })}>+ Xếp ca</button>
                                      : <span className="block rounded-md bg-subtle py-1 text-center text-xs text-muted">{!c?.employed ? "Ngoài HĐ" : "Nghỉ"}</span>
                                  ) : null}
                                  {c?.leave ? <span className="block truncate text-center text-[10px] text-primary" title={c.leave}>{c.leave}</span> : null}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {edit ? <p className="px-4 py-2 text-xs text-muted">Kéo một ca sang ô khác hoặc bấm vào ô để xếp; mỗi thay đổi được kiểm tra trước khi lưu vào bản nháp. Ngày đã qua không sửa được.</p> : null}
              </Card>
              <div className="space-y-4">
                <Card title="Kế hoạch bao phủ ca" icon={<Layers className="h-5 w-5" />} actions={<Select aria-label="Ngày xem phủ ca" className="h-8 w-36" value={covDay} onChange={(e) => setCovDate(e.target.value)}>{d.week_dates.map((x) => <option key={x} value={x}>{WD[weekdayOf(x)]} {dmy(x)}</option>)}</Select>}>
                  {cov.length ? (
                    <ul className="space-y-2">
                      {cov.map((c) => (
                        <li key={c.shift_code} className="grid grid-cols-4 items-center gap-2 rounded-lg border border-border p-2 text-center text-sm">
                          <span className="text-left font-semibold text-navy">Ca {c.shift_code}{c.skill ? <span className="block text-[11px] font-normal text-muted">kỹ năng {c.skill}</span> : null}</span>
                          <span><span className="block text-xs text-muted">Cần</span><b>{c.required}</b></span>
                          <span><span className="block text-xs text-muted">Đã xếp</span><b>{c.assigned}</b></span>
                          <span className={cn("rounded-md py-1", c.gap ? "bg-danger-soft text-danger" : "bg-success-soft text-success")}><span className="block text-xs">{c.gap ? "Thiếu" : "Đủ"}</span><b>{c.gap || "✓"}</b></span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Đơn vị chưa khai báo nhu cầu phủ ca cho ngày này.</p>}
                </Card>
                <Card title="Yêu cầu đổi ca" icon={<ArrowLeftRight className="h-5 w-5" />} actions={<Button size="sm" variant="secondary" disabledReason={d.can.swap ? null : "Bạn không có quyền đổi ca"} onClick={() => setSwapOpen(true)}>Tạo đề nghị</Button>}>
                  {d.swaps.length ? (
                    <ul className="space-y-2">
                      {d.swaps.slice(0, 6).map((s) => (
                        <li key={s.id} className="rounded-lg border border-border p-3 text-sm">
                          <div className="flex items-start justify-between gap-2">
                            <span><b className="text-navy">{s.from.code}</b> ⇄ <b className="text-navy">{s.to.code}</b><span className="block text-xs text-muted">{dmy(s.business_date)}{s.coverage_gap ? " · thiếu người, chuyển HR" : ""}</span></span>
                            <StatusTag status={s.status} />
                          </div>
                          {s.checks?.warnings?.length ? <p className="mt-1 text-xs text-warning">{s.checks.warnings[0].message}</p> : null}
                          <div className="mt-2 flex flex-wrap gap-2">
                            {s.approval?.state === "pending" ? <Button size="sm" variant="primary" disabledReason={s.approval.can_decide ? null : s.approval.can_decide_reason} onClick={() => setDecide(s)}>Xem và duyệt</Button> : null}
                            {s.can_respond ? <><Button size="sm" variant="secondary" loading={respond.pending} onClick={() => void respond.run(s, true)}>Đồng ý nhận</Button><Button size="sm" variant="ghost" loading={respond.pending} onClick={() => void respond.run(s, false)}>Từ chối</Button></> : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-muted">Chưa có yêu cầu đổi ca.</p>}
                </Card>
                <Card title="Công bố lịch" icon={<Megaphone className="h-5 w-5" />}>
                  <Button variant="primary" className="w-full" icon={<Megaphone className="h-4 w-4" />} disabledReason={d.can.publish ? null : d.can.publish_reason} onClick={() => setPublish(true)}>Công bố lịch</Button>
                  {d.simulation.blockers.length ? (
                    <Notice tone="danger" title="Chưa thể công bố lịch" className="mt-3">
                      <ul className="list-disc pl-5 text-sm">{d.simulation.blockers.slice(0, 6).map((b, i) => <li key={i}>{b.message}</li>)}</ul>
                      {d.simulation.blockers.length > 6 ? <p className="text-xs">Và {d.simulation.blockers.length - 6} lỗi khác.</p> : null}
                    </Notice>
                  ) : isDraft ? <Notice tone="success" title="Không còn lỗi chặn" className="mt-3">{d.simulation.counts.warnings ? `${d.simulation.counts.warnings} cảnh báo cần xem trước khi công bố.` : "Sẵn sàng công bố."}</Notice> : <p className="mt-3 text-sm text-muted">Phiên bản đang xem đã công bố. Thay đổi dùng bản nháp mới hoặc đề nghị đổi ca.</p>}
                </Card>
              </div>
            </div>
            <AssignDialog target={target} data={d} onClose={() => setTarget(null)} onSaved={state.reload} />
            <SwapDialog open={swapOpen} onClose={() => setSwapOpen(false)} data={d} onSaved={state.reload} />
            <ConfirmDialog open={publish} onClose={() => setPublish(false)} title="Công bố lịch ca" confirmLabel="Công bố" requireReason loading={doPublish.pending} onConfirm={(note) => void doPublish.run(d, note)}
              description={<span>Công bố phiên bản v{d.selected_version.version_no} cho đơn vị. Bản đang hiệu lực cùng kỳ sẽ bị thay thế; chấm công di động và bảng công dùng phiên bản mới cho các ngày từ mai. {d.simulation.counts.warnings ? `Còn ${d.simulation.counts.warnings} cảnh báo.` : ""}</span>} />
            {decide ? (
              <ApprovalDialog open onClose={() => setDecide(null)} pending={decideSwap.pending} allowApprove={Boolean(decide.approval?.can_decide)} approveDisabledReason={decide.approval?.can_decide_reason}
                subject={{ title: `Duyệt đổi ca ${decide.from.code} ⇄ ${decide.to.code}`, target: `${dmy(decide.business_date)} · ${decide.reason ?? ""}`, version: decide.version, hash: decide.approval?.subject_hash ?? decide.proposal_hash,
                  before: <span className="text-sm">{decide.from.code}: ca của mình; {decide.to.code}: {decide.to.assignment_id ? "ca của mình" : "không có ca"}</span>,
                  after: <span className="text-sm">Hai người đổi ca cho nhau trên lịch đang công bố</span>,
                  warnings: [...(decide.checks?.warnings ?? []).map((w) => w.message), ...(decide.checks?.coverage ?? []).map((c) => `Ca ${c.shift_code} thiếu ${c.gap} người`)] }}
                onDecide={(x) => void decideSwap.run(decide, x)} />
            ) : null}
            <Drawer open={sugg !== null} onClose={() => setSugg(null)} title="Đề xuất lịch (bản nháp)" width={520}>
              <div className="space-y-3">
                <Notice tone="ai" title="Gợi ý theo quy tắc, không tự áp dụng"><span className="text-sm">{d.criteria}</span></Notice>
                {sugg?.length ? sugg.map((s, i) => (
                  <div key={i} className="rounded-lg border border-border p-3 text-sm">
                    <p className="font-semibold text-navy">{s.action === "remove" ? "Bỏ" : "Xếp"} ca {s.shift_code} · {s.employee_code} · {dmy(s.business_date)}</p>
                    <p className="text-xs text-muted">{s.reason}</p>
                    <Button size="sm" variant="secondary" className="mt-2" loading={applySuggestion.pending} disabledReason={d.can.edit ? null : d.can.edit_reason} onClick={() => void applySuggestion.run(s, d)}>Áp dụng vào bản nháp</Button>
                  </div>
                )) : <p className="text-sm text-muted"><Info className="mr-1 inline h-4 w-4" aria-hidden />Không có gợi ý: bản nháp không còn trùng ca hay thiếu người.</p>}
              </div>
            </Drawer>
          </div>
        );
      }}
    </ApiState>
  );
}
