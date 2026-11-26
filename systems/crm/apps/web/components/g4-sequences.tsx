"use client";
/**
 * M18 chuỗi chăm sóc: soạn bước (kênh, chờ, mẫu, điểm dừng, quota, nhóm khách), xem trước khách hợp lệ/không hợp lệ + lý do,
 * gửi duyệt / duyệt (người soạn không tự duyệt), bật/tạm dừng/dừng, xem khách đang chờ bước và lý do dừng.
 */
import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Checkbox, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction, useApi } from "@/lib/api";
import { StatusPill, type MemberLite } from "./common";
import { useLinkOptions, type Connector } from "./g4-shared";

export interface SeqStep { step_no: number; channel: string; action: "send" | "task"; wait_hours: number; template_id: string | null; task_title: string | null; note: string | null; channel_label?: string; template?: { id: string; name: string; body: string; purpose: string } | null; delivery?: { mode: string; label: string } }
export interface SeqRun { id: string; step_no: number; status: string; status_label: string; reason: string | null; message_id: string | null; activity_id: string | null; ran_at: string }
export interface SeqEnrollment { id: string; customer: { id: string; code: string; name: string; link: string }; contact: { id: string; name: string | null } | null; owner: MemberLite | null; current_step: number; status: string; status_label: string; next_run_at: string | null; stop_reason: string | null; stopped_at: string | null; enrolled_at: string; runs: SeqRun[] }
export interface SequenceDetail {
  id: string; name: string; purpose: string; purpose_label: string; status: string; status_label: string;
  segment: { id: string; name: string; match_count: number | null } | null;
  steps: SeqStep[]; stop_rules: { on_reply: boolean; on_opt_out: boolean; on_owner_change: boolean; on_opportunity_closed: boolean };
  daily_quota: number; sent_today: number; owner: MemberLite | null; approver: MemberLite | null; submitted_at: string | null; approved_at: string | null; stopped_reason: string | null;
  approval: { id: string; status: string; requested_by: MemberLite | null; requested_at: string; approvers: MemberLite[]; decided_at: string | null; decision_reason: string | null; invalidated_reason: string | null; decisions: { decision: string; reason: string | null; decided_by: MemberLite | null; decided_at: string }[] } | null;
  freeze: { frozen: boolean; reason: string | null };
  counts: Record<string, number>;
  enrollments: SeqEnrollment[];
  can: { edit: boolean; submit: boolean; approve: boolean; activate: boolean; pause: boolean; stop: boolean; enroll: boolean; duplicate: boolean };
  reasons: { approve: string | null; activate: string | null; manage: string | null };
  version: number;
}
interface Options { templates: { id: string; name: string; channel: string; purpose: string; purpose_label: string; channel_label: string }[]; segments: { id: string; name: string; match_count: number | null }[]; connectors: Record<string, Connector>; purposes: Record<string, string>; channels: Record<string, string> }

export function waitLabel(h: number): string {
  if (!h) return "Ngay khi đến lượt";
  if (h % 24 === 0) return `Chờ ${h / 24} ngày`;
  return `Chờ ${h} giờ`;
}

interface EditorState { name: string; purpose: string; segment_id: string; daily_quota: string; on_reply: boolean; on_owner_change: boolean; on_opportunity_closed: boolean; steps: SeqStep[] }

export function SequenceEditor({ open, onClose, existing, onSaved }: { open: boolean; onClose: () => void; existing: SequenceDetail | null; onSaved: (s: SequenceDetail) => void }) {
  const toast = useToast();
  const opts = useApi<Options>(open ? "/sequences/options" : null);
  const init = (): EditorState => existing ? {
    name: existing.name, purpose: existing.purpose, segment_id: existing.segment?.id ?? "", daily_quota: String(existing.daily_quota), on_reply: existing.stop_rules.on_reply, on_owner_change: existing.stop_rules.on_owner_change, on_opportunity_closed: existing.stop_rules.on_opportunity_closed,
    steps: existing.steps.map((s) => ({ step_no: s.step_no, channel: s.channel, action: s.action, wait_hours: s.wait_hours, template_id: s.template_id, task_title: s.task_title, note: s.note }))
  } : { name: "", purpose: "care", segment_id: "", daily_quota: "50", on_reply: true, on_owner_change: true, on_opportunity_closed: true, steps: [{ step_no: 1, channel: "email", action: "send", wait_hours: 0, template_id: null, task_title: null, note: null }] };
  const [f, setF] = React.useState<EditorState>(init);
  React.useEffect(() => { if (open) setF(init()); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, existing?.id]);
  const setStep = (i: number, p: Partial<SeqStep>) => setF((x) => ({ ...x, steps: x.steps.map((s, k) => (k === i ? { ...s, ...p } : s)) }));
  const body = () => ({
    name: f.name.trim(), purpose: f.purpose, segment_id: f.segment_id || null, daily_quota: Number(f.daily_quota) || 0,
    stop_rules: { on_reply: f.on_reply, on_opt_out: true, on_owner_change: f.on_owner_change, on_opportunity_closed: f.on_opportunity_closed },
    steps: f.steps.map((s, i) => ({ step_no: i + 1, channel: s.channel, action: s.action, wait_hours: Number(s.wait_hours) || 0, template_id: s.action === "send" ? s.template_id : null, task_title: s.action === "task" ? s.task_title : null, note: s.note || null }))
  });
  const save = useAction(async (k) => existing ? api.patch<SequenceDetail>(`/sequences/${existing.id}`, { ...body(), expected_version: existing.version }, k) : api.post<SequenceDetail>("/sequences", body(), k), { silent: true });
  const fe = save.error?.fieldErrors ?? {};
  const o = opts.data;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={existing ? `Sửa chuỗi: ${existing.name}` : "Tạo chuỗi chăm sóc"} footer={
      <>
        <Button variant="ghost" onClick={onClose}>Đóng</Button>
        <Button variant="primary" loading={save.pending} disabledReason={f.name.trim().length < 3 ? "Tên tối thiểu 3 ký tự" : !f.steps.length ? "Cần ít nhất một bước" : null} onClick={async () => { const r = await save.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu bản nháp chuỗi", detail: "Chuỗi cần được duyệt trước khi chạy." }); onSaved(r.data); } }}>Lưu bản nháp</Button>
      </>
    }>
      <div className="space-y-4">
        {existing?.status === "pending_approval" ? <Notice tone="warning">Chuỗi đang chờ duyệt. Lưu thay đổi sẽ huỷ yêu cầu duyệt hiện tại và đưa về bản nháp.</Notice> : null}
        {save.error && !save.error.fieldErrors ? <Notice tone="danger">{save.error.message}</Notice> : save.error?.code === "VALIDATION_FAILED" ? <Notice tone="danger">{save.error.message}</Notice> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tên chuỗi" htmlFor="g4-sq-name" required error={fe.name}><Input id="g4-sq-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Mục đích" htmlFor="g4-sq-purpose" hint="Tiếp thị cần khách đồng ý rõ ràng; kiểm tra lại trước mỗi bước">
            <Select id="g4-sq-purpose" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value, steps: f.steps.map((s) => ({ ...s, template_id: null })) })}>
              {Object.entries(o?.purposes ?? { care: "Chăm sóc", transactional: "Giao dịch", marketing: "Tiếp thị" }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="Nhóm khách (phân khúc)" htmlFor="g4-sq-seg" error={fe.segment_id}>
            <Select id="g4-sq-seg" value={f.segment_id} onChange={(e) => setF({ ...f, segment_id: e.target.value })}>
              <option value="">Chọn khách thủ công khi ghi danh</option>
              {(o?.segments ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.match_count !== null ? ` (${s.match_count})` : ""}</option>)}
            </Select>
          </Field>
          <Field label="Hạn mức gửi mỗi ngày" htmlFor="g4-sq-quota" error={fe.daily_quota}><Input id="g4-sq-quota" type="number" min={1} max={5000} value={f.daily_quota} onChange={(e) => setF({ ...f, daily_quota: e.target.value })} /></Field>
        </div>
        <div className="space-y-3">
          <p className="text-sm font-bold text-navy">Các bước</p>
          {f.steps.map((s, i) => {
            const conn = s.channel !== "phone" ? o?.connectors?.[s.channel] : null;
            const tpls = (o?.templates ?? []).filter((t) => t.channel === s.channel && t.purpose === f.purpose);
            return (
              <div key={i} className="rounded-lg border border-border p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-semibold text-navy">Bước {i + 1}</span>
                  <Button size="sm" variant="ghost" aria-label={`Xoá bước ${i + 1}`} icon={<Trash2 className="h-3.5 w-3.5" />} disabledReason={f.steps.length === 1 ? "Chuỗi cần ít nhất một bước" : null} onClick={() => setF({ ...f, steps: f.steps.filter((_, k) => k !== i) })} />
                </div>
                <div className="grid gap-2 sm:grid-cols-4">
                  <Field label="Hành động" htmlFor={`g4-st-a-${i}`}>
                    <Select id={`g4-st-a-${i}`} value={s.action} onChange={(e) => setStep(i, { action: e.target.value as "send" | "task", channel: e.target.value === "task" ? "phone" : "email" })}>
                      <option value="send">Gửi tin theo mẫu</option>
                      <option value="task">Tạo việc nội bộ</option>
                    </Select>
                  </Field>
                  <Field label="Kênh" htmlFor={`g4-st-c-${i}`}>
                    <Select id={`g4-st-c-${i}`} value={s.channel} onChange={(e) => setStep(i, { channel: e.target.value, template_id: null })}>
                      {s.action === "task" ? <option value="phone">Điện thoại (việc gọi)</option> : <><option value="email">Email</option><option value="zalo">Zalo OA</option><option value="sms">SMS</option></>}
                    </Select>
                  </Field>
                  <Field label="Chờ trước bước (giờ)" htmlFor={`g4-st-w-${i}`} error={fe[`steps.${i}.wait_hours`]}>
                    <Input id={`g4-st-w-${i}`} type="number" min={0} max={1440} value={s.wait_hours} onChange={(e) => setStep(i, { wait_hours: Number(e.target.value) })} />
                  </Field>
                  {s.action === "send" ? (
                    <Field label="Mẫu đã duyệt" htmlFor={`g4-st-t-${i}`} error={fe[`steps.${i}.template_id`]}>
                      <Select id={`g4-st-t-${i}`} value={s.template_id ?? ""} onChange={(e) => setStep(i, { template_id: e.target.value || null })}>
                        <option value="">Chọn mẫu</option>
                        {tpls.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </Select>
                    </Field>
                  ) : (
                    <Field label="Tên việc" htmlFor={`g4-st-tt-${i}`} error={fe[`steps.${i}.task_title`]}>
                      <Input id={`g4-st-tt-${i}`} value={s.task_title ?? ""} onChange={(e) => setStep(i, { task_title: e.target.value })} />
                    </Field>
                  )}
                </div>
                <Field label="Ghi chú điều kiện" htmlFor={`g4-st-n-${i}`} className="mt-2"><Input id={`g4-st-n-${i}`} value={s.note ?? ""} onChange={(e) => setStep(i, { note: e.target.value })} placeholder="Ví dụ: không phản hồi thì tạo việc gọi" /></Field>
                {s.action === "send" && conn && !conn.can_send ? <p className="mt-1 text-xs text-warning">{conn.name} chưa kết nối: bước này sẽ thành việc gửi thủ công, không giả đã gửi.</p> : null}
              </div>
            );
          })}
          <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} disabledReason={f.steps.length >= 12 ? "Tối đa 12 bước" : null} onClick={() => setF({ ...f, steps: [...f.steps, { step_no: f.steps.length + 1, channel: "phone", action: "task", wait_hours: 48, template_id: null, task_title: "Gọi chăm sóc", note: null }] })}>Thêm bước</Button>
        </div>
        <div className="space-y-2 rounded-lg bg-subtle p-3">
          <p className="text-sm font-bold text-navy">Điểm dừng (đánh giá lại trước mỗi bước)</p>
          <Checkbox label="Khách từ chối liên hệ hoặc vào danh sách chặn" description="Luôn bật: dừng ngay, ghi lý do" checked disabled onChange={() => undefined} />
          <Checkbox label="Khách trả lời" checked={f.on_reply} onChange={(v) => setF({ ...f, on_reply: v })} />
          <Checkbox label="Đổi người phụ trách" checked={f.on_owner_change} onChange={(v) => setF({ ...f, on_owner_change: v })} />
          <Checkbox label="Cơ hội đã đóng" checked={f.on_opportunity_closed} onChange={(v) => setF({ ...f, on_opportunity_closed: v })} />
        </div>
      </div>
    </Modal>
  );
}

interface Candidate { customer_id: string; code: string | null; name: string | null; contact_name: string | null; valid: boolean; reason: string | null }

export function AudienceModal({ seq, open, onClose, onEnrolled }: { seq: SequenceDetail; open: boolean; onClose: () => void; onEnrolled: (s: SequenceDetail) => void }) {
  const toast = useToast();
  const opts = useLinkOptions(open);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [useSegment, setUseSegment] = React.useState(Boolean(seq.segment));
  const [preview, setPreview] = React.useState<{ valid: Candidate[]; invalid: Candidate[] } | null>(null);
  React.useEffect(() => { if (open) { setPicked([]); setPreview(null); setUseSegment(Boolean(seq.segment)); } }, [open, seq.segment]);
  const pv = useAction(async (k) => api.post<{ valid: Candidate[]; invalid: Candidate[] }>(`/sequences/${seq.id}/enroll`, { customer_ids: picked, from_segment: useSegment, preview: true }, k));
  const en = useAction(async (k) => api.post<{ enrolled: number; sequence: SequenceDetail }>(`/sequences/${seq.id}/enroll`, { customer_ids: picked, from_segment: useSegment }, k));
  return (
    <Modal open={open} onClose={onClose} size="lg" title="Xem trước và ghi danh khách" footer={
      <>
        <Button variant="ghost" onClick={onClose}>Đóng</Button>
        <Button loading={pv.pending} disabledReason={!picked.length && !useSegment ? "Chọn khách hoặc dùng phân khúc" : null} onClick={async () => { const r = await pv.run(); if (r) setPreview(r.data); }}>Xem trước</Button>
        <Button variant="primary" loading={en.pending} disabledReason={!preview ? "Xem trước số hợp lệ trước khi ghi danh" : !preview.valid.length ? "Không có khách hợp lệ" : null} onClick={async () => { const r = await en.run(); if (r) { toast.push({ tone: "success", title: `Đã ghi danh ${r.data.enrolled} khách` }); onEnrolled(r.data.sequence); } }}>Ghi danh {preview ? preview.valid.length : ""} khách hợp lệ</Button>
      </>
    }>
      <div className="space-y-3">
        {seq.segment ? <Checkbox label={`Lấy khách từ phân khúc "${seq.segment.name}"`} checked={useSegment} onChange={setUseSegment} /> : <p className="text-sm text-muted">Chuỗi chưa gắn phân khúc: chọn khách trong phạm vi của bạn.</p>}
        <Field label="Thêm khách cụ thể" htmlFor="g4-aud-pick">
          <Select id="g4-aud-pick" value="" onChange={(e) => { if (e.target.value && !picked.includes(e.target.value)) setPicked([...picked, e.target.value]); setPreview(null); }}>
            <option value="">Chọn khách</option>
            {(opts?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.display_name}</option>)}
          </Select>
        </Field>
        {picked.length ? (
          <div className="flex flex-wrap gap-1.5">
            {picked.map((id) => {
              const c = opts?.customers.find((x) => x.id === id);
              return <button key={id} type="button" onClick={() => { setPicked(picked.filter((x) => x !== id)); setPreview(null); }} className="rounded-full bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary" aria-label={`Bỏ ${c?.display_name ?? id}`}>{c?.display_name ?? id} ×</button>;
            })}
          </div>
        ) : null}
        {preview ? (
          <div className="space-y-2">
            <p className="text-sm font-semibold text-navy">{preview.valid.length} hợp lệ · {preview.invalid.length} không hợp lệ</p>
            <ul className="divide-y divide-border rounded-lg border border-border text-sm">
              {preview.valid.map((c) => <li key={c.customer_id} className="flex justify-between gap-2 px-3 py-2"><span>{c.code} · {c.name}{c.contact_name ? ` (${c.contact_name})` : ""}</span><StatusPill status="active" label="Hợp lệ" /></li>)}
              {preview.invalid.map((c, i) => <li key={`${c.customer_id}-${i}`} className="flex justify-between gap-2 px-3 py-2"><span>{c.name ? `${c.code} · ${c.name}` : "Khách ngoài phạm vi"}</span><span className="text-right text-xs text-danger">{c.reason}</span></li>)}
            </ul>
            <p className="text-xs text-muted">Danh sách hôm nay không phải quyền gửi ngày mai: quyền liên hệ được kiểm tra lại ngay trước mỗi bước.</p>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

export function StepTimeline({ steps }: { steps: SeqStep[] }) {
  return (
    <ol className="divide-y divide-border">
      {steps.map((s) => (
        <li key={s.step_no} className="flex gap-3 py-4">
          <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-navy">{s.step_no} · {waitLabel(s.wait_hours)} · {s.action === "send" ? `${s.channel_label}: ${s.template?.name ?? "chưa chọn mẫu"}` : s.task_title}</p>
            {s.note ? <p className="text-sm text-muted">{s.note}</p> : null}
            {s.delivery ? <p className="mt-1"><StatusBadge tone={s.delivery.mode === "send" ? "info" : "warning"}>{s.delivery.label}</StatusBadge></p> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
