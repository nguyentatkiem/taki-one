"use client";
/**
 * M16: ghi cuộc gọi mới (nháp trên thiết bị khi mất mạng) và khung "Bản ghi và hỗ trợ AI":
 * không có bản ghi âm được phép thì không có transcript; tóm tắt AI là nháp có nguồn + độ chắc chắn, người dùng xác nhận/sửa mới gắn hồ sơ.
 */
import * as React from "react";
import Link from "next/link";
import { CheckCircle2, ListPlus, Sparkles, Trash2 } from "lucide-react";
import { Button, Checkbox, Field, Input, KeyValue, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { SourceRef, VersionConflict } from "./common";
import { clearDraft, joinLocal, loadDraft, saveDraft, splitLocal, useLinkOptions, type ActivityItem } from "./g4-shared";

export interface CallDetail extends ActivityItem {
  recording_source: { status: string; label: string };
  ai: { available: boolean; reason: string | null };
}

interface NewCallDraft { opportunity_id: string; customer_id: string; contact_id: string; lead_id: string; date: string; time: string; duration: string; outcome: string; outcome_note: string; next_step: string; next_date: string; next_time: string; create_follow_up: boolean }

export function NewCallForm({ outcomes, tz, today, nowTime, init, onCreated, onCancel }: { outcomes: Record<string, string>; tz: string; today: string; nowTime: string; init: { lead_id?: string | null; opportunity_id?: string | null; customer_id?: string | null }; onCreated: (a: CallDetail) => void; onCancel: () => void }) {
  const toast = useToast();
  const online = useOnline();
  const opts = useLinkOptions(true);
  const key = "call:new";
  const blank = (): NewCallDraft => ({ opportunity_id: init.opportunity_id ?? "", customer_id: init.customer_id ?? "", contact_id: "", lead_id: init.lead_id ?? "", date: today, time: nowTime, duration: "", outcome: "connected", outcome_note: "", next_step: "", next_date: "", next_time: "", create_follow_up: true });
  const [f, setF] = React.useState<NewCallDraft>(blank);
  const [dirty, setDirty] = React.useState(false);
  React.useEffect(() => {
    const d = loadDraft<NewCallDraft>(key);
    if (d && (!init.lead_id || d.lead_id === init.lead_id) && (!init.opportunity_id || d.opportunity_id === init.opportunity_id)) {
      setF(d);
      setDirty(true);
    } else setF(blank());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [init.lead_id, init.opportunity_id, init.customer_id]);
  const set = (p: Partial<NewCallDraft>) => {
    setF((x) => {
      const n = { ...x, ...p };
      saveDraft(key, n);
      return n;
    });
    setDirty(true);
  };
  React.useEffect(() => {
    if (!opts || !f.opportunity_id) return;
    const o = opts.opportunities.find((x) => x.id === f.opportunity_id);
    if (o && f.customer_id !== o.customer_id) set({ customer_id: o.customer_id, contact_id: o.contact_id ?? "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts, f.opportunity_id]);
  const save = useAction(async (k) => api.post<CallDetail>("/calls", {
    opportunity_id: f.opportunity_id || null, customer_id: f.customer_id || null, contact_id: f.contact_id || null, lead_id: f.lead_id || null,
    started_at: joinLocal(f.date, f.time, tz) ?? undefined, duration_minutes: f.duration ? Number(f.duration) : undefined, outcome: f.outcome, outcome_note: f.outcome_note.trim() || null,
    next_step: f.next_step.trim() || null, next_step_due_at: f.next_step.trim() ? joinLocal(f.next_date, f.next_time || "09:00", tz) : null, create_follow_up: f.create_follow_up
  }, k), { silent: true });
  const submit = async () => {
    if (!online) {
      toast.push({ tone: "warning", title: "Chưa lưu: đang mất mạng", detail: "Cuộc gọi được giữ nháp trên thiết bị." });
      return;
    }
    const r = await save.run();
    if (r) {
      clearDraft(key);
      setDirty(false);
      toast.push({ tone: "success", title: "Đã lưu kết quả gọi", detail: r.data.attempt_only ? "Không kết nối: ghi là nỗ lực liên hệ." : undefined });
      onCreated(r.data);
    }
  };
  const contacts = (opts?.contacts ?? []).filter((c) => !f.customer_id || c.customer_id === f.customer_id);
  const fe = save.error?.fieldErrors ?? {};
  return (
    <div className="space-y-3">
      {dirty ? <StatusBadge tone="warning">Nháp trên thiết bị · chưa lưu</StatusBadge> : null}
      {save.error && !save.error.fieldErrors ? <Notice tone="danger">{save.error.message} (mã {save.error.code})</Notice> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Cơ hội" htmlFor="g4-nc-opp" error={fe.opportunity_id}>
          <Select id="g4-nc-opp" value={f.opportunity_id} onChange={(e) => set({ opportunity_id: e.target.value })}>
            <option value="">Không gắn cơ hội</option>
            {(opts?.opportunities ?? []).map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer_name}</option>)}
          </Select>
        </Field>
        <Field label="Khách hàng" htmlFor="g4-nc-cust" error={fe.customer_id}>
          <Select id="g4-nc-cust" value={f.customer_id} disabled={Boolean(f.opportunity_id)} onChange={(e) => set({ customer_id: e.target.value, contact_id: "" })}>
            <option value="">Không gắn khách</option>
            {(opts?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.display_name}</option>)}
          </Select>
        </Field>
        <Field label="Người liên hệ" htmlFor="g4-nc-ct" error={fe.contact_id}>
          <Select id="g4-nc-ct" value={f.contact_id} disabled={!f.customer_id} onChange={(e) => set({ contact_id: e.target.value })}>
            <option value="">Chưa chọn</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}
          </Select>
        </Field>
        <Field label="Lead" htmlFor="g4-nc-lead" error={fe.lead_id}>
          <Select id="g4-nc-lead" value={f.lead_id} onChange={(e) => set({ lead_id: e.target.value })}>
            <option value="">Không gắn lead</option>
            {(opts?.leads ?? []).map((l) => <option key={l.id} value={l.id}>{l.code} · {l.full_name}</option>)}
          </Select>
        </Field>
        <Field label="Kết quả" htmlFor="g4-nc-oc" required error={fe.outcome}>
          <Select id="g4-nc-oc" value={f.outcome} onChange={(e) => set({ outcome: e.target.value })}>
            {Object.entries(outcomes).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Thời lượng (phút)" htmlFor="g4-nc-du">
          <Input id="g4-nc-du" type="number" min={0} max={600} value={f.duration} onChange={(e) => set({ duration: e.target.value })} />
        </Field>
        <Field label="Thời điểm gọi" error={fe.started_at}>
          <div className="flex gap-2">
            <Input aria-label="Ngày gọi" type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} />
            <Input aria-label="Giờ gọi" type="time" value={f.time} onChange={(e) => set({ time: e.target.value })} className="w-32" />
          </div>
        </Field>
        <Field label="Bước tiếp" htmlFor="g4-nc-ns">
          <Input id="g4-nc-ns" value={f.next_step} onChange={(e) => set({ next_step: e.target.value })} placeholder="Ví dụ: Hoàn thiện báo giá" />
        </Field>
        <Field label="Hạn follow-up" error={fe.next_step_due_at}>
          <div className="flex gap-2">
            <Input aria-label="Ngày hạn follow-up" type="date" value={f.next_date} onChange={(e) => set({ next_date: e.target.value })} />
            <Input aria-label="Giờ hạn follow-up" type="time" value={f.next_time} onChange={(e) => set({ next_time: e.target.value })} className="w-32" />
          </div>
        </Field>
      </div>
      <Field label="Ghi chú tư vấn" htmlFor="g4-nc-note">
        <Textarea id="g4-nc-note" rows={4} value={f.outcome_note} onChange={(e) => set({ outcome_note: e.target.value })} />
      </Field>
      {f.next_step.trim() ? <Checkbox label="Tạo nhiệm vụ follow-up theo bước tiếp" checked={f.create_follow_up} onChange={(v) => set({ create_follow_up: v })} /> : null}
      <p className="text-xs text-muted">Cuộc gọi không kết nối được ghi là nỗ lực liên hệ, không tính là đã trao đổi với khách.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" loading={save.pending} disabledReason={!f.opportunity_id && !f.customer_id && !f.lead_id ? "Gắn lead, khách hoặc cơ hội" : f.next_step.trim() && !f.next_date ? "Bước tiếp cần ngày hạn" : null} onClick={submit}>Lưu kết quả gọi</Button>
        <Button variant="ghost" onClick={() => { clearDraft(key); onCancel(); }}>Huỷ</Button>
      </div>
    </div>
  );
}

export function CallAiPanel({ call, tz, onChanged }: { call: CallDetail; tz: string; onChanged: (c: CallDetail) => void }) {
  const toast = useToast();
  const s = call.ai_summary;
  const [text, setText] = React.useState(s?.text ?? "");
  React.useEffect(() => setText(s?.final_text ?? s?.text ?? ""), [s?.text, s?.final_text, call.id]);
  const summarize = useAction(async (k) => api.post<CallDetail>(`/calls/${call.id}/summarize`, {}, k));
  const confirm = useAction(async (k) => api.post<CallDetail>(`/calls/${call.id}/summary/confirm`, { text, expected_version: call.version }, k), { silent: true });
  const discard = useAction(async (k) => api.post<CallDetail>(`/calls/${call.id}/summary/discard`, {}, k));
  const followHref = `/activities?new=task${call.opportunity ? `&opportunity=${call.opportunity.id}` : ""}${call.lead ? `&lead=${call.lead.id}` : ""}${call.customer && !call.opportunity ? `&customer=${call.customer.id}` : ""}`;
  const aiReason = !call.ai.available ? call.ai.reason : call.status !== "done" ? "Lưu kết quả cuộc gọi trước khi tóm tắt" : !call.can_edit ? "Bạn chỉ có quyền xem cuộc gọi này" : null;
  return (
    <div className="space-y-4">
      {call.recording.has_recording ? (
        <Notice tone="info" title="Bản ghi âm được phép">{call.recording_source.label}</Notice>
      ) : (
        <Notice tone="warning">Chưa có bản ghi âm. Không có transcript của cuộc gọi này.</Notice>
      )}
      <KeyValue items={[
        { label: "Ghi chú", value: call.outcome_note ? "Do sales nhập" : "Chưa có" },
        { label: "Tóm tắt từ audio", value: call.recording.transcript_available ? "Có transcript được phép" : "Chưa khả dụng" },
        { label: "Tóm tắt AI", value: s ? (s.status === "confirmed" ? "Đã xác nhận" : s.status === "draft" ? "Bản nháp chờ xác nhận" : "Chưa đủ dữ liệu") : "Chưa tạo" }
      ]} />
      {call.transcript?.length ? (
        <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer text-sm font-semibold text-navy">Transcript ({call.transcript.length} lượt lời)</summary>
          <ul className="mt-2 space-y-1.5 text-sm">
            {call.transcript.map((l, i) => <li key={i}><span className="font-semibold text-navy">{l.speaker === "customer" ? "Khách" : "Sales"}:</span> {l.text}</li>)}
          </ul>
        </details>
      ) : null}
      {s && s.status !== "insufficient_data" ? (
        <div className="space-y-2 rounded-lg border border-ai/30 bg-ai-soft p-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="ai" icon={<Sparkles className="h-3 w-3" aria-hidden />}>{s.status === "confirmed" ? "Tóm tắt đã xác nhận" : "Bản nháp AI"}</StatusBadge>
            <span className="text-xs text-muted">Độ chắc chắn: {s.confidence}{s.confidence_reason ? ` · ${s.confidence_reason}` : ""}</span>
          </div>
          {s.flags.map((fl) => <Notice key={fl} tone="warning">{fl}</Notice>)}
          {s.status === "draft" ? (
            <Field label="Nội dung tóm tắt (sửa trước khi xác nhận)" htmlFor={`g4-ai-${call.id}`}>
              <Textarea id={`g4-ai-${call.id}`} rows={5} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
          ) : <p className="whitespace-pre-wrap text-sm text-text">{s.final_text ?? s.text}</p>}
          <div className="flex flex-wrap gap-1.5">
            {s.sources.map((src) => <SourceRef key={src.record_id} href={src.link} code={src.record_type === "activity" ? "Cuộc gọi" : src.record_type} label={src.label} asOf={src.as_of} />)}
          </div>
          {s.status === "confirmed" ? <p className="text-xs text-muted">Xác nhận bởi {s.confirmed_by?.display_name ?? "người dùng"}{s.confirmed_at ? ` lúc ${splitLocal(s.confirmed_at, tz).time} ${splitLocal(s.confirmed_at, tz).date.split("-").reverse().join("/")}` : ""}{s.edited_by_user ? " (đã sửa bản nháp)" : ""}</p> : null}
          {confirm.error?.code === "VERSION_CONFLICT" ? <VersionConflict onReload={() => api.get<CallDetail>(`/calls/${call.id}`).then((r) => onChanged(r.data))} /> : confirm.error ? <Notice tone="danger">{confirm.error.message}</Notice> : null}
          {s.status === "draft" ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" icon={<CheckCircle2 className="h-3.5 w-3.5" />} loading={confirm.pending} disabledReason={!text.trim() ? "Nội dung trống" : !call.can_edit ? "Bạn chỉ có quyền xem" : null} onClick={async () => { const r = await confirm.run(); if (r) { toast.push({ tone: "success", title: "Đã gắn tóm tắt vào hồ sơ" }); onChanged(r.data); } }}>Xác nhận và gắn vào hồ sơ</Button>
              <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5" />} loading={discard.pending} disabledReason={!call.can_edit ? "Bạn chỉ có quyền xem" : null} onClick={async () => { const r = await discard.run(); if (r) onChanged(r.data); }}>Bỏ bản nháp</Button>
            </div>
          ) : null}
        </div>
      ) : s?.status === "insufficient_data" ? <Notice tone="info" title="AI: chưa đủ dữ liệu">{s.missing.join(". ")}</Notice> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" icon={<Sparkles className="h-4 w-4" />} loading={summarize.pending} disabledReason={aiReason} onClick={async () => { const r = await summarize.run(); if (r) { toast.push({ tone: "info", title: "Đã tạo bản nháp tóm tắt", detail: "Kiểm tra nội dung trước khi xác nhận." }); onChanged(r.data); } }}>{s ? "Tóm tắt lại (nháp)" : "Tạo tóm tắt AI (nháp)"}</Button>
        <Link href={followHref} className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle"><ListPlus className="h-4 w-4" aria-hidden />Tạo việc tiếp theo</Link>
      </div>
      <p className="text-xs text-muted">AI chỉ soạn nháp từ dữ liệu của cuộc gọi này; không tự gửi khách, đổi giá hay chốt cơ hội.</p>
    </div>
  );
}
