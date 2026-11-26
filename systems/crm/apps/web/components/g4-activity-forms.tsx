"use client";
/**
 * Biểu mẫu hoạt động G4: tạo lịch hẹn/cuộc gọi/nhiệm vụ/ghi chú (kiểm trùng lịch → xác nhận), đổi lịch, huỷ,
 * lưu kết quả (AC25: nháp trên thiết bị, máy chủ kiểm version trước khi ghi), sửa ghi chú có version.
 */
import * as React from "react";
import { CloudOff, Save } from "lucide-react";
import { Button, Checkbox, ConfirmDialog, Field, Input, Modal, Notice, SegmentedControl, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { MemberPicker, VersionConflict, type MemberLite } from "./common";
import {
  ConflictList, TZ_OPTIONS, addMinutesToTime, clearDraft, joinLocal, loadDraft, saveDraft, splitLocal, useLinkOptions, type ActivityItem, type Conflict
} from "./g4-shared";

type Kind = "meeting" | "call" | "task" | "note";

export interface NewActivityInit { kind?: Kind; opportunity_id?: string | null; lead_id?: string | null; customer_id?: string | null; contact_id?: string | null; subject?: string; date?: string; time?: string; due?: string | null }

const KIND_OPTIONS: { key: Kind; label: string }[] = [
  { key: "meeting", label: "Cuộc hẹn" },
  { key: "call", label: "Cuộc gọi" },
  { key: "task", label: "Nhiệm vụ" },
  { key: "note", label: "Ghi chú" }
];

function errText(e: ApiError | null): string | null {
  if (!e) return null;
  return `${e.message}${e.code ? ` (mã ${e.code}${e.requestId ? `, yêu cầu ${e.requestId}` : ""})` : ""}`;
}

export function ActivityFormModal({ open, onClose, init, tz, today, onCreated }: { open: boolean; onClose: () => void; init: NewActivityInit; tz: string; today: string; onCreated: (a: ActivityItem) => void }) {
  const toast = useToast();
  const opts = useLinkOptions(open);
  const [kind, setKind] = React.useState<Kind>(init.kind ?? "meeting");
  const [subject, setSubject] = React.useState(init.subject ?? "");
  const [oppId, setOppId] = React.useState(init.opportunity_id ?? "");
  const [custId, setCustId] = React.useState(init.customer_id ?? "");
  const [contactId, setContactId] = React.useState(init.contact_id ?? "");
  const [leadId, setLeadId] = React.useState(init.lead_id ?? "");
  const [date, setDate] = React.useState(init.date ?? today);
  const [start, setStart] = React.useState(init.time ?? "14:00");
  const [end, setEnd] = React.useState(addMinutesToTime(init.time ?? "14:00", 60));
  const [zone, setZone] = React.useState(tz);
  const [people, setPeople] = React.useState<MemberLite[]>([]);
  const [reminder, setReminder] = React.useState("30");
  const [location, setLocation] = React.useState("");
  const [external, setExternal] = React.useState("");
  const [body, setBody] = React.useState("");
  const [priv, setPriv] = React.useState(false);
  const [conflicts, setConflicts] = React.useState<Conflict[]>([]);
  const [fe, setFe] = React.useState<Record<string, string>>({});
  const [err, setErr] = React.useState<string | null>(null);
  const initKey = JSON.stringify(init);

  React.useEffect(() => {
    if (!open) return;
    setKind(init.kind ?? "meeting");
    setSubject(init.subject ?? "");
    setOppId(init.opportunity_id ?? "");
    setCustId(init.customer_id ?? "");
    setLeadId(init.lead_id ?? "");
    setContactId(init.contact_id ?? "");
    setDate(init.date ?? today);
    setStart(init.time ?? "14:00");
    setEnd(addMinutesToTime(init.time ?? "14:00", 60));
    setPeople([]);
    setBody("");
    setConflicts([]);
    setFe({});
    setErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initKey, today]);

  React.useEffect(() => {
    if (!opts || !oppId) return;
    const o = opts.opportunities.find((x) => x.id === oppId);
    if (o) {
      setCustId(o.customer_id);
      if (!contactId && o.contact_id) setContactId(o.contact_id);
      if (!subject) setSubject(`${kind === "call" ? "Gọi" : kind === "task" ? "Việc" : "Họp"} ${o.customer_name} (${o.code})`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts, oppId]);

  const contacts = (opts?.contacts ?? []).filter((c) => !custId || c.customer_id === custId);

  const payload = (confirm: boolean) => {
    const base: Record<string, unknown> = {
      kind, subject: subject.trim(), body: body.trim() || null, opportunity_id: oppId || null, customer_id: custId || null, contact_id: contactId || null, lead_id: leadId || null, timezone: zone,
      participant_ids: people.map((p) => p.id), is_private: kind === "note" || kind === "task" ? priv : false
    };
    if (kind === "meeting" || kind === "call") {
      base.start_at = joinLocal(date, start, zone);
      base.end_at = joinLocal(date, kind === "call" ? addMinutesToTime(start, 15) : end, zone);
      base.reminder_minutes = reminder ? Number(reminder) : null;
    }
    if (kind === "meeting") {
      base.location = location.trim() || null;
      base.external_attendees = external.split("\n").map((s) => s.trim()).filter(Boolean).map((name) => ({ name }));
    }
    if (kind === "task") base.due_at = joinLocal(date, start, zone);
    if (confirm) base.confirm_conflict = true;
    return base;
  };

  const submit = useAction(async (key, confirm: boolean) => api.post<ActivityItem>("/activities", payload(confirm), key), { silent: true });
  const run = async (confirm: boolean) => {
    setErr(null);
    setFe({});
    const r = await submit.run(confirm);
    if (r) {
      toast.push({ tone: "success", title: "Đã lưu hoạt động", detail: r.data.workspace_sync_label ?? undefined });
      onCreated(r.data);
      onClose();
    }
  };
  React.useEffect(() => {
    const e = submit.error;
    if (!e) return;
    if (e.code === "CONFLICT" && Array.isArray((e.details as any)?.conflicts)) setConflicts((e.details as any).conflicts);
    else if (e.fieldErrors) setFe(e.fieldErrors);
    if (!(e.code === "CONFLICT")) setErr(errText(e));
  }, [submit.error]);

  const needsLink = kind === "call" && !oppId && !custId && !leadId;
  return (
    <Modal open={open} onClose={onClose} size="lg" title="Tạo hoạt động" footer={
      <>
        <Button variant="ghost" onClick={onClose}>Đóng</Button>
        {conflicts.length ? <Button variant="warning" loading={submit.pending} onClick={() => run(true)}>Vẫn tạo (xác nhận trùng lịch)</Button> : null}
        <Button variant="primary" loading={submit.pending} disabledReason={!subject.trim() ? "Nhập tiêu đề" : needsLink ? "Cuộc gọi cần gắn lead, khách hoặc cơ hội" : null} onClick={() => run(false)}>{kind === "meeting" ? "Tạo lịch hẹn" : "Lưu"}</Button>
      </>
    }>
      <div className="space-y-4">
        <SegmentedControl label="Loại hoạt động" options={KIND_OPTIONS} value={kind} onChange={(k) => { setKind(k); setConflicts([]); }} />
        {err ? <Notice tone="danger">{err}</Notice> : null}
        <ConflictList conflicts={conflicts} tz={zone} />
        <Field label="Tiêu đề" required htmlFor="g4-subject" error={fe.subject}>
          <Input id="g4-subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Ví dụ: Họp discovery với khách" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Cơ hội liên kết" htmlFor="g4-opp" error={fe.opportunity_id}>
            <Select id="g4-opp" value={oppId} onChange={(e) => setOppId(e.target.value)}>
              <option value="">Không gắn cơ hội</option>
              {(opts?.opportunities ?? []).map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer_name}</option>)}
            </Select>
          </Field>
          <Field label="Khách hàng" htmlFor="g4-cust" error={fe.customer_id}>
            <Select id="g4-cust" value={custId} disabled={Boolean(oppId)} onChange={(e) => { setCustId(e.target.value); setContactId(""); }}>
              <option value="">Không gắn khách</option>
              {(opts?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.display_name}</option>)}
            </Select>
          </Field>
          <Field label="Người liên hệ" htmlFor="g4-contact" error={fe.contact_id}>
            <Select id="g4-contact" value={contactId} onChange={(e) => setContactId(e.target.value)} disabled={!custId}>
              <option value="">Chưa chọn</option>
              {contacts.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}
            </Select>
          </Field>
          <Field label="Lead" htmlFor="g4-lead" error={fe.lead_id}>
            <Select id="g4-lead" value={leadId} onChange={(e) => setLeadId(e.target.value)}>
              <option value="">Không gắn lead</option>
              {(opts?.leads ?? []).map((l) => <option key={l.id} value={l.id}>{l.code} · {l.full_name}</option>)}
            </Select>
          </Field>
        </div>
        {kind !== "note" ? (
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label={kind === "task" ? "Ngày hạn" : "Ngày"} htmlFor="g4-date" error={fe.start_at ?? fe.due_at}>
              <Input id="g4-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label={kind === "task" ? "Giờ hạn" : "Bắt đầu"} htmlFor="g4-start">
              <Input id="g4-start" type="time" value={start} onChange={(e) => { setStart(e.target.value); if (kind === "meeting" && e.target.value >= end) setEnd(addMinutesToTime(e.target.value, 60)); }} />
            </Field>
            {kind === "meeting" ? (
              <Field label="Kết thúc" htmlFor="g4-end" error={fe.end_at}>
                <Input id="g4-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
              </Field>
            ) : <div className="hidden sm:block" />}
            <Field label="Múi giờ" htmlFor="g4-tz" error={fe.timezone}>
              <Select id="g4-tz" value={zone} onChange={(e) => setZone(e.target.value)}>
                {TZ_OPTIONS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </Select>
            </Field>
          </div>
        ) : null}
        {kind === "meeting" || kind === "call" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Người tham gia nội bộ" hint="Hệ thống kiểm tra trùng lịch và nghỉ phép trước khi xác nhận" error={fe.participant_ids}>
              <MemberPicker value={people} onChange={setPeople} multiple label="Người tham gia nội bộ" />
            </Field>
            <Field label="Nhắc trước" htmlFor="g4-rem">
              <Select id="g4-rem" value={reminder} onChange={(e) => setReminder(e.target.value)}>
                <option value="">Không nhắc</option>
                <option value="10">10 phút</option>
                <option value="15">15 phút</option>
                <option value="30">30 phút</option>
                <option value="60">1 giờ</option>
                <option value="1440">1 ngày</option>
              </Select>
            </Field>
          </div>
        ) : null}
        {kind === "meeting" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Địa điểm" htmlFor="g4-loc">
              <Input id="g4-loc" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Văn phòng khách hoặc họp trực tuyến" />
            </Field>
            <Field label="Khách tham dự (mỗi dòng một người)" htmlFor="g4-ext" hint="Chỉ ghi nhận; CRM không gửi lời mời ra ngoài">
              <Textarea id="g4-ext" rows={2} value={external} onChange={(e) => setExternal(e.target.value)} />
            </Field>
          </div>
        ) : null}
        <Field label={kind === "note" ? "Nội dung ghi chú" : "Ghi chú chuẩn bị"} htmlFor="g4-body">
          <Textarea id="g4-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
        </Field>
        {kind === "note" || kind === "task" ? <Checkbox label="Riêng tư" description="Chỉ bạn đọc được; trưởng nhóm và giám đốc không thấy nội dung" checked={priv} onChange={setPriv} /> : null}
        <p className="text-xs text-muted">Workspace chưa kết nối: lịch lưu trong CRM theo UTC và múi giờ {zone}; không gửi lời mời hay đồng bộ ra ngoài.</p>
      </div>
    </Modal>
  );
}

export function RescheduleModal({ activity, tz, onClose, onDone }: { activity: ActivityItem | null; tz: string; onClose: () => void; onDone: (a: ActivityItem) => void }) {
  const toast = useToast();
  const zone = activity?.timezone ?? tz;
  const s = splitLocal(activity?.start_at ?? activity?.due_at, zone);
  const e0 = splitLocal(activity?.end_at, zone);
  const [date, setDate] = React.useState(s.date);
  const [start, setStart] = React.useState(s.time);
  const [end, setEnd] = React.useState(e0.time);
  const [reason, setReason] = React.useState("");
  const [conflicts, setConflicts] = React.useState<Conflict[]>([]);
  React.useEffect(() => {
    setDate(s.date);
    setStart(s.time);
    setEnd(e0.time);
    setReason("");
    setConflicts([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity?.id]);
  const act = useAction(async (key, confirm: boolean) => {
    const a = activity!;
    const body: Record<string, unknown> = { reason: reason.trim() || null, expected_version: a.version, timezone: zone };
    if (a.start_at) {
      body.start_at = joinLocal(date, start, zone);
      if (a.end_at) body.end_at = joinLocal(date, end, zone);
    } else body.due_at = joinLocal(date, start, zone);
    if (confirm) body.confirm_conflict = true;
    return api.post<ActivityItem>(`/activities/${a.id}/reschedule`, body, key);
  }, { silent: true });
  React.useEffect(() => {
    if (act.error?.code === "CONFLICT" && Array.isArray((act.error.details as any)?.conflicts)) setConflicts((act.error.details as any).conflicts);
  }, [act.error]);
  const go = async (confirm: boolean) => {
    const r = await act.run(confirm);
    if (r) {
      toast.push({ tone: "success", title: "Đã đổi lịch", detail: `Giữ nguyên mã lịch ${r.data.event_id ?? ""}` });
      onDone(r.data);
    }
  };
  if (!activity) return null;
  return (
    <Modal open onClose={onClose} title={`Đổi lịch: ${activity.subject}`} footer={
      <>
        <Button variant="ghost" onClick={onClose}>Đóng</Button>
        {conflicts.length ? <Button variant="warning" loading={act.pending} onClick={() => go(true)}>Vẫn đổi (xác nhận trùng lịch)</Button> : null}
        <Button variant="primary" loading={act.pending} onClick={() => go(false)}>Lưu lịch mới</Button>
      </>
    }>
      <div className="space-y-3">
        {act.error && act.error.code !== "CONFLICT" ? (act.error.code === "VERSION_CONFLICT" ? <VersionConflict onReload={onClose} /> : <Notice tone="danger">{errText(act.error)}</Notice>) : null}
        <ConflictList conflicts={conflicts} tz={zone} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Ngày" htmlFor="g4-rs-date"><Input id="g4-rs-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label={activity.start_at ? "Bắt đầu" : "Giờ hạn"} htmlFor="g4-rs-start"><Input id="g4-rs-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          {activity.end_at ? <Field label="Kết thúc" htmlFor="g4-rs-end"><Input id="g4-rs-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field> : null}
        </div>
        <Field label="Lý do đổi lịch" htmlFor="g4-rs-reason"><Input id="g4-rs-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ví dụ: khách xin dời lịch" /></Field>
        <p className="text-xs text-muted">Cập nhật cùng mã lịch {activity.event_id ?? "(chưa có)"}; lịch sử thay đổi được lưu. Múi giờ: {zone}.</p>
      </div>
    </Modal>
  );
}

export function CancelActivityDialog({ activity, onClose, onDone }: { activity: ActivityItem | null; onClose: () => void; onDone: (a: ActivityItem) => void }) {
  const toast = useToast();
  const act = useAction(async (key, reason: string) => api.post<ActivityItem>(`/activities/${activity!.id}/cancel`, { reason, expected_version: activity!.version }, key));
  return (
    <ConfirmDialog
      open={Boolean(activity)}
      onClose={onClose}
      title="Huỷ hoạt động"
      description={activity ? `Huỷ "${activity.subject}". Lịch giữ cùng mã ${activity.event_id ?? ""} và lịch sử; Workspace chưa kết nối nên không gửi thông báo ra ngoài.` : null}
      confirmLabel="Huỷ lịch"
      tone="danger"
      requireReason
      loading={act.pending}
      onConfirm={async (reason) => {
        const r = await act.run(reason);
        if (r) {
          toast.push({ tone: "success", title: "Đã huỷ" });
          onDone(r.data);
        }
      }}
    />
  );
}

interface OutcomeDraft { outcome: string; outcome_note: string; next_step: string; next_date: string; next_time: string; duration: string; create_follow_up: boolean; expected_version: number; saved_at?: string }

/**
 * Lưu kết quả (cuộc gọi/cuộc hẹn/nhiệm vụ). Nháp lưu trên thiết bị theo từng thay đổi (nhãn "chưa lưu");
 * mất mạng không giả đã lưu; khi gửi, máy chủ kiểm expected_version (AC25) → 409 hiện bản mới nhất, giữ nháp.
 */
export function OutcomeForm({ activity, outcomes, tz, onSaved, onReload, submitLabel = "Lưu kết quả", large }: { activity: ActivityItem; outcomes: Record<string, string>; tz: string; onSaved: (a: ActivityItem) => void; onReload: () => void; submitLabel?: string; large?: boolean }) {
  const toast = useToast();
  const online = useOnline();
  const key = `activity:${activity.id}:result`;
  const defaults = (): OutcomeDraft => {
    const n = splitLocal(activity.next_step_due_at, tz);
    return { outcome: Object.keys(outcomes)[0] ?? "", outcome_note: activity.outcome_note ?? "", next_step: activity.next_step ?? "", next_date: n.date, next_time: n.time, duration: activity.duration_minutes ? String(activity.duration_minutes) : "", create_follow_up: true, expected_version: activity.version };
  };
  const [form, setForm] = React.useState<OutcomeDraft>(defaults);
  const [dirty, setDirty] = React.useState(false);
  const [localSaved, setLocalSaved] = React.useState<string | null>(null);
  React.useEffect(() => {
    const d = loadDraft<OutcomeDraft>(key);
    setForm(d ?? defaults());
    setDirty(Boolean(d));
    setLocalSaved(d?.saved_at ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity.id]);
  const set = (p: Partial<OutcomeDraft>) => {
    setForm((f) => {
      const next = { ...f, ...p };
      saveDraft(key, next);
      return next;
    });
    setDirty(true);
    setLocalSaved(new Date().toISOString());
  };
  const save = useAction(async (k) => api.post<ActivityItem>(`/activities/${activity.id}/complete`, {
    outcome: form.outcome, outcome_note: form.outcome_note.trim() || null, next_step: form.next_step.trim() || null, next_step_due_at: form.next_step.trim() ? joinLocal(form.next_date, form.next_time || "09:00", tz) : null,
    duration_minutes: activity.kind === "call" && form.duration ? Number(form.duration) : null, create_follow_up: form.create_follow_up, expected_version: form.expected_version
  }, k), { silent: true });
  const submit = async () => {
    if (!online) {
      saveDraft(key, form);
      toast.push({ tone: "warning", title: "Chưa lưu: đang mất mạng", detail: "Kết quả được giữ nháp trên thiết bị. Kết nối lại rồi bấm lưu để máy chủ kiểm tra phiên bản." });
      return;
    }
    const r = await save.run();
    if (r) {
      clearDraft(key);
      setDirty(false);
      toast.push({ tone: "success", title: "Máy chủ đã xác nhận kết quả", detail: r.data.attempt_only ? "Cuộc gọi không kết nối được ghi là nỗ lực liên hệ, không phải đã trao đổi." : undefined });
      onSaved(r.data);
    }
  };
  const conflict = save.error?.code === "VERSION_CONFLICT";
  const done = activity.status !== "planned";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        {save.pending ? <StatusBadge tone="pending">Đang chờ máy chủ xác nhận</StatusBadge> : dirty ? <StatusBadge tone="warning" icon={<CloudOff className="h-3 w-3" aria-hidden />}>Nháp trên thiết bị · chưa lưu{localSaved ? ` (${splitLocal(localSaved, tz).time})` : ""}</StatusBadge> : null}
        {!online ? <StatusBadge tone="danger">Mất mạng</StatusBadge> : null}
      </div>
      {conflict ? (
        <VersionConflict message={`Hoạt động đã thay đổi trên máy chủ (phiên bản ${save.error?.currentVersion ?? "mới"}). Nháp của bạn vẫn giữ trên thiết bị; tải bản mới nhất, xem lại rồi lưu lại.`} onReload={() => { set({ expected_version: save.error?.currentVersion ?? form.expected_version }); save.setError(null); onReload(); }} />
      ) : save.error ? <Notice tone="danger">{errText(save.error)}</Notice> : null}
      {done ? <Notice tone="info">Hoạt động đã {activity.status === "done" ? "có kết quả" : "huỷ"}. {dirty ? "Nháp trên thiết bị không còn áp dụng." : ""}</Notice> : null}
      <div className={large ? "space-y-3" : "grid gap-3 sm:grid-cols-2"}>
        <Field label="Kết quả" htmlFor={`g4-oc-${activity.id}`} error={save.error?.fieldErrors?.outcome} required>
          <Select id={`g4-oc-${activity.id}`} value={form.outcome} disabled={done} onChange={(e) => set({ outcome: e.target.value })} className={large ? "h-12 text-base" : undefined}>
            {Object.entries(outcomes).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        {activity.kind === "call" ? (
          <Field label="Thời lượng (phút)" htmlFor={`g4-du-${activity.id}`}>
            <Input id={`g4-du-${activity.id}`} type="number" min={0} max={600} inputMode="numeric" value={form.duration} disabled={done} onChange={(e) => set({ duration: e.target.value })} className={large ? "h-12 text-base" : undefined} />
          </Field>
        ) : null}
        <Field label="Bước tiếp" htmlFor={`g4-ns-${activity.id}`} error={save.error?.fieldErrors?.next_step}>
          <Input id={`g4-ns-${activity.id}`} value={form.next_step} disabled={done} onChange={(e) => set({ next_step: e.target.value })} placeholder="Ví dụ: Hoàn thiện báo giá" className={large ? "h-12 text-base" : undefined} />
        </Field>
        <Field label="Hạn follow-up" error={save.error?.fieldErrors?.next_step_due_at} hint={`Múi giờ ${tz}`}>
          <div className="flex gap-2">
            <Input aria-label="Ngày hạn follow-up" type="date" value={form.next_date} disabled={done} onChange={(e) => set({ next_date: e.target.value })} className={large ? "h-12 text-base" : undefined} />
            <Input aria-label="Giờ hạn follow-up" type="time" value={form.next_time} disabled={done} onChange={(e) => set({ next_time: e.target.value })} className={large ? "h-12 w-32 text-base" : "w-32"} />
          </div>
        </Field>
      </div>
      <Field label="Ghi chú tư vấn" htmlFor={`g4-nt-${activity.id}`}>
        <Textarea id={`g4-nt-${activity.id}`} rows={large ? 4 : 3} value={form.outcome_note} disabled={done} onChange={(e) => set({ outcome_note: e.target.value })} className={large ? "text-base" : undefined} />
      </Field>
      {form.next_step.trim() ? <Checkbox label="Tạo nhiệm vụ follow-up theo bước tiếp" checked={form.create_follow_up} onChange={(v) => set({ create_follow_up: v })} disabled={done} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size={large ? "lg" : "md"} className={large ? "w-full" : undefined} icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={done ? "Hoạt động không còn ở trạng thái lên lịch" : !activity.can_edit ? "Bạn chỉ có quyền xem hoạt động này" : !form.outcome ? "Chọn kết quả" : form.next_step.trim() && !form.next_date ? "Bước tiếp cần ngày hạn" : null} onClick={submit}>{submitLabel}</Button>
        {dirty && !save.pending ? <Button variant="ghost" onClick={() => { clearDraft(key); setForm(defaults()); setDirty(false); save.setError(null); }}>Bỏ nháp</Button> : null}
      </div>
    </div>
  );
}

/** Sửa ghi chú (nội dung/ghi chú kết quả) có version; giữ nháp trên thiết bị khi mất mạng. */
export function NoteEditor({ activity, onSaved, onReload }: { activity: ActivityItem; onSaved: (a: ActivityItem) => void; onReload: () => void }) {
  const toast = useToast();
  const online = useOnline();
  const field = activity.status === "done" && activity.kind !== "note" ? "outcome_note" : "body";
  const key = `activity:${activity.id}:note`;
  const initial = (field === "outcome_note" ? activity.outcome_note : activity.body) ?? "";
  const [text, setText] = React.useState(initial);
  const [version, setVersion] = React.useState(activity.version);
  const [dirty, setDirty] = React.useState(false);
  React.useEffect(() => {
    const d = loadDraft<{ text: string; version: number }>(key);
    setText(d?.text ?? initial);
    setVersion(d?.version ?? activity.version);
    setDirty(Boolean(d));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity.id, activity.version]);
  const save = useAction(async (k) => api.patch<ActivityItem>(`/activities/${activity.id}`, { [field]: text.trim() || null, expected_version: version }, k), { silent: true });
  const go = async () => {
    if (!online) {
      toast.push({ tone: "warning", title: "Chưa lưu: đang mất mạng", detail: "Ghi chú giữ nháp trên thiết bị." });
      return;
    }
    const r = await save.run();
    if (r) {
      clearDraft(key);
      setDirty(false);
      toast.push({ tone: "success", title: "Đã lưu ghi chú" });
      onSaved(r.data);
    }
  };
  return (
    <div className="space-y-2">
      <Field label="Ghi chú" htmlFor={`g4-note-${activity.id}`}>
        <Textarea id={`g4-note-${activity.id}`} rows={3} value={text} onChange={(e) => { setText(e.target.value); setDirty(true); saveDraft(key, { text: e.target.value, version }); }} />
      </Field>
      {save.error?.code === "VERSION_CONFLICT" ? <VersionConflict onReload={() => { setVersion(save.error?.currentVersion ?? version); save.setError(null); onReload(); }} /> : save.error ? <Notice tone="danger">{errText(save.error)}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" loading={save.pending} disabledReason={!activity.can_edit ? "Bạn chỉ có quyền xem" : !dirty ? "Chưa có thay đổi" : null} onClick={go}>Lưu ghi chú</Button>
        {dirty ? <StatusBadge tone="warning">Nháp trên thiết bị · chưa lưu</StatusBadge> : null}
      </div>
    </div>
  );
}
