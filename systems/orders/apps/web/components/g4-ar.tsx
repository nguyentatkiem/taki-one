"use client";
/**
 * G4 · thành phần Công nợ và Nhắc thu (M23, M24, M39): xem trước nhắc (kiểm tra lại ngay số dư, người nhận, quyền liên hệ,
 * tranh chấp, tần suất), ngăn chi tiết nhắc (gửi duyệt, duyệt, gửi mô phỏng, tạm dừng/tiếp tục/dừng có lý do), lập nhắc mới.
 */
import * as React from "react";
import { Ban, Check, Eye, Pause, Play, Send, Square } from "lucide-react";
import { Button, Drawer, Field, Input, Modal, Notice, Select, useToast } from "@taki/design-system";
import { DatasetBadge, Money, NoteBox, RiskConfirm, TimeText } from "@/components/common";
import { ApiError, api, newIdempotencyKey, useApi } from "@/lib/api";
import { money } from "@/lib/format";
import { CardLine, Chip, DecisionButtons, ErrorBox, fromLocalInput, toLocalInput, type ApprovalLite } from "./g4-ui";

export interface ReminderView {
  id: string; code: string; order: { id: string; code: string; customer: string }; dataset: string; installment_ids: string[]; amount_snapshot: string; remaining_now: string | null; due_label: string | null;
  installments: { id: string; label: string | null; due_date: string | null; remaining: string; due_label: string }[];
  channel: string; channel_label: string; recipient: { id: string; name: string; email_masked: string | null } | null; template_key: string; template_label: string; scheduled_at: string;
  status: string; status_label: string; status_tone: string; pause_reason: string | null; sent_at: string | null; dedupe_key: string; version: number; created_by: { display_name: string } | null;
  approval: ApprovalLite | null;
  live: { sendable: boolean; outcome: string; block_reason: string | null; dispute: { code: string; status: string } | null; snapshot_changed: boolean } | null;
  actions: Record<"submit" | "send" | "pause" | "resume" | "stop", { allowed: boolean; reason: string | null }>;
}

export interface PreviewView {
  reminder_id: string; code: string; status_label: string; checked_at: string; sendable: boolean; outcome: string; block_reason: string | null; remaining: string; snapshot_changed: boolean;
  checks: { key: string; label: string; ok: boolean; detail: string; blocking: boolean }[];
  message: { channel_label: string; to: string | null; subject: string; body: string };
  note: string;
}

export function PreviewPanel({ p }: { p: PreviewView }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={p.sendable ? "success" : p.outcome === "pause" ? "warning" : p.outcome === "stop" ? "neutral" : "danger"}>{p.sendable ? "Đủ điều kiện gửi" : p.outcome === "pause" ? "Sẽ tạm dừng" : p.outcome === "stop" ? "Sẽ dừng chuỗi" : "Bị chặn"}</Chip>
        <span className="text-xs text-muted">Kiểm tra lúc <TimeText iso={p.checked_at} /></span>
      </div>
      <ul className="space-y-1.5">
        {p.checks.map((c) => (
          <li key={c.key} className="flex gap-2 text-[15px]">
            {c.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <Ban className={`mt-0.5 h-4 w-4 shrink-0 ${c.blocking ? "text-danger" : "text-warning"}`} aria-hidden />}
            <span><span className="font-semibold text-navy">{c.label}</span><span className="sr-only">{c.ok ? ": đạt" : ": chưa đạt"}</span> · <span className="text-muted">{c.detail}</span></span>
          </li>
        ))}
      </ul>
      <section className="rounded-lg border border-border bg-subtle p-3">
        <p className="text-xs text-muted">{p.message.channel_label} tới {p.message.to ?? "chưa có người nhận"}</p>
        <p className="mt-1 font-semibold text-navy">{p.message.subject}</p>
        <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-[15px] text-text">{p.message.body}</pre>
      </section>
      <p className="text-xs text-muted">{p.note}</p>
    </div>
  );
}

export function ReminderDrawer({ id, onClose, onChanged, offlineReason }: { id: string | null; onClose: () => void; onChanged: () => void; offlineReason: string | null }) {
  const toast = useToast();
  const state = useApi<ReminderView>(id ? `/reminders/${id}` : null);
  const r = state.data;
  const [preview, setPreview] = React.useState<PreviewView | null>(null);
  const [mode, setMode] = React.useState<"submit" | "send" | "pause" | "resume" | "stop" | null>(null);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  React.useEffect(() => { setPreview(null); setError(null); setMode(null); }, [id]);
  const reload = () => { state.reload(); onChanged(); };
  const doPreview = async () => {
    if (!r) return;
    setPending(true);
    setError(null);
    try {
      const x = await api.post<PreviewView>(`/reminders/${r.id}/preview`, {}, newIdempotencyKey("pv"));
      setPreview(x.data);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  const act = async (m: NonNullable<typeof mode>, reason: string) => {
    if (!r) return;
    setPending(true);
    setError(null);
    try {
      const payload = m === "send" ? {} : m === "submit" ? { expected_version: r.version } : { reason, expected_version: r.version };
      const x = await api.post<any>(`/reminders/${r.id}/${m}`, payload, newIdempotencyKey("rm"));
      if (m === "send") {
        const o = x.data.outcome as string;
        toast.push({ tone: o === "sent" ? "success" : "warning", title: o === "sent" ? `Đã gửi ${r.code} (mô phỏng, không gửi thật)` : o === "already_sent" ? `${r.code} đã gửi trước đó: không gửi lại` : o === "paused" ? `${r.code} tạm dừng: ${x.data.reason}` : `${r.code} dừng: ${x.data.reason}` });
      } else toast.push({ tone: "success", title: m === "submit" ? `Đã gửi duyệt ${r.code}` : m === "pause" ? `Đã tạm dừng ${r.code}` : m === "resume" ? `Đã tiếp tục ${r.code}` : `Đã dừng ${r.code}` });
      setMode(null);
      setPreview(null);
      reload();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  const items = r ? [{ label: "Đơn", value: `${r.order.code} · ${r.order.customer}` }, { label: "Người nhận", value: r.recipient ? `${r.recipient.name} · ${r.recipient.email_masked ?? ""}` : "Chưa có" }, { label: "Kênh · mẫu", value: `${r.channel_label} · ${r.template_label}` }, { label: "Số cần thu hiện tại", value: money(r.remaining_now) }, { label: "Lịch gửi", value: <TimeText iso={r.scheduled_at} /> }] : [];
  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={r ? `${r.code} · Nhắc ${r.order.code}` : "Nhắc thanh toán"} width={620}>
      {!r ? (state.error ? <ErrorBox error={state.error} /> : <p className="text-muted">Đang tải…</p>) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2"><Chip tone={r.status_tone}>{r.status_label}</Chip><DatasetBadge dataset={r.dataset} />{r.live?.dispute ? <Chip tone="warning">Tranh chấp {r.live.dispute.code}</Chip> : null}</div>
          {r.pause_reason ? <Notice tone="warning" title="Lý do">{r.pause_reason}</Notice> : null}
          <dl className="divide-y divide-border rounded-lg border border-border text-[15px]">
            {items.map((i) => <div key={i.label} className="grid grid-cols-[150px_1fr] gap-3 px-4 py-2.5"><dt className="text-muted">{i.label}</dt><dd className="font-semibold text-navy">{i.value}</dd></div>)}
          </dl>
          <section>
            <h3 className="mb-2 font-bold text-navy">Đợt được nhắc</h3>
            <ul className="space-y-1">{r.installments.map((i) => <li key={i.id} className="flex justify-between gap-2 text-[15px]"><span>{i.label} · {i.due_label}</span><Money value={i.remaining} strong /></li>)}</ul>
            {r.live?.snapshot_changed ? <p className="mt-1 text-sm text-warning">Số dư đã thay đổi từ khi lập ({money(r.amount_snapshot)}); nội dung gửi dùng số mới.</p> : null}
          </section>
          {r.approval?.state === "pending" ? (
            <section className="rounded-lg border border-primary/30 bg-primary-soft p-4">
              <p className="mb-2 text-[15px] font-semibold text-navy">Yêu cầu {r.approval.code} chờ duyệt nội dung, kênh, tần suất</p>
              <DecisionButtons approval={r.approval} items={items} offlineReason={offlineReason} approveLabel="Duyệt nhắc" onDone={reload} />
            </section>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button icon={<Eye className="h-4 w-4" />} loading={pending && !mode} onClick={doPreview}>Xem trước</Button>
            <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={offlineReason ?? (r.actions.submit.allowed ? null : r.actions.submit.reason)} onClick={() => setMode("submit")}>Gửi duyệt</Button>
            <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={offlineReason ?? (r.actions.send.allowed ? null : r.actions.send.reason)} onClick={async () => { await doPreview(); setMode("send"); }}>Gửi ngay</Button>
            <Button icon={<Pause className="h-4 w-4" />} disabledReason={offlineReason ?? (r.actions.pause.allowed ? null : r.actions.pause.reason)} onClick={() => setMode("pause")}>Tạm dừng</Button>
            <Button icon={<Play className="h-4 w-4" />} disabledReason={offlineReason ?? (r.actions.resume.allowed ? null : r.actions.resume.reason)} onClick={() => setMode("resume")}>Tiếp tục</Button>
            <Button variant="ghost" icon={<Square className="h-4 w-4" />} disabledReason={offlineReason ?? (r.actions.stop.allowed ? null : r.actions.stop.reason)} onClick={() => setMode("stop")}>Dừng</Button>
          </div>
          <ErrorBox error={error} onReload={reload} />
          {preview ? <PreviewPanel p={preview} /> : null}
          <p className="text-xs text-muted">Mã chống gửi lặp: {r.dedupe_key}. Gửi lại do thử lại không tạo tin thứ hai.</p>
        </div>
      )}
      {r ? (
        <RiskConfirm
          open={mode !== null}
          onClose={() => setMode(null)}
          title={mode === "send" ? `Gửi ${r.code} (mô phỏng)` : mode === "submit" ? `Gửi duyệt ${r.code}` : mode === "pause" ? `Tạm dừng ${r.code}` : mode === "resume" ? `Tiếp tục ${r.code}` : `Dừng ${r.code}`}
          items={items}
          requireReason={mode === "pause" || mode === "resume" || mode === "stop"}
          tone={mode === "stop" ? "danger" : "primary"}
          loading={pending}
          confirmLabel={mode === "send" ? "Gửi" : mode === "submit" ? "Gửi duyệt" : mode === "pause" ? "Tạm dừng" : mode === "resume" ? "Tiếp tục" : "Dừng"}
          note={mode === "send" ? (preview ? <PreviewPanel p={preview} /> : <NoteBox>Hệ thống kiểm tra lại số dư, tranh chấp, người nhận, tần suất ngay trước khi gửi.</NoteBox>) : mode === "submit" ? <NoteBox>Người duyệt xem đúng nội dung, kênh, người nhận và lịch gửi này.</NoteBox> : null}
          onConfirm={(reason) => act(mode!, reason)}
        />
      ) : null}
    </Drawer>
  );
}

/** "Xem trước lịch gửi": kiểm tra lại từng nhắc đang mở và hiển thị nội dung sẽ gửi hoặc lý do chặn. */
export function SchedulePreviewDrawer({ open, onClose, reminders }: { open: boolean; onClose: () => void; reminders: ReminderView[] }) {
  const [items, setItems] = React.useState<{ r: ReminderView; p: PreviewView | null; e: string | null }[]>([]);
  const [loading, setLoading] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    const list = reminders.filter((r) => ["draft", "pending_approval", "scheduled", "paused"].includes(r.status)).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
    setLoading(true);
    Promise.all(list.map((r) => api.post<PreviewView>(`/reminders/${r.id}/preview`, {}, newIdempotencyKey("pv")).then((x) => ({ r, p: x.data, e: null })).catch((e: ApiError) => ({ r, p: null, e: e.message }))))
      .then(setItems)
      .finally(() => setLoading(false));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Drawer open={open} onClose={onClose} title="Xem trước lịch gửi" width={680}>
      <p className="mb-4 text-sm text-muted">Kết quả kiểm tra tại thời điểm xem; khi gửi hệ thống kiểm tra lại toàn bộ. Bản demo không gửi email, Zalo hay SMS thật.</p>
      {loading ? <p className="text-muted">Đang kiểm tra lại số dư, tranh chấp, người nhận…</p> : null}
      <ol className="space-y-4">
        {items.map(({ r, p, e }) => (
          <li key={r.id} className="rounded-lg border border-border p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold text-navy">{r.code} · {r.order.code} · <TimeText iso={r.scheduled_at} /></p>
              <Chip tone={r.status_tone}>{r.status_label}</Chip>
            </div>
            {p ? <PreviewPanel p={p} /> : <p className="text-sm text-danger">{e}</p>}
          </li>
        ))}
        {!loading && !items.length ? <li className="text-[15px] text-muted">Không có nhắc đang mở.</li> : null}
      </ol>
    </Drawer>
  );
}

interface ContactsData { order: { id: string; code: string }; contacts: { id: string; name: string; title: string | null; email_masked: string | null; allowed: boolean; reason: string | null }[]; installments: { id: string; label: string | null; due_date: string | null; remaining: string; due_label: string }[] }

export function CreateReminderModal({ open, onClose, orders, templates, nowIso, onCreated }: { open: boolean; onClose: () => void; orders: { id: string; code: string; customer: string }[]; templates: { key: string; label: string }[]; nowIso: string; onCreated: (id: string) => void }) {
  const toast = useToast();
  const [orderId, setOrderId] = React.useState("");
  const ctx = useApi<ContactsData>(orderId ? `/receivables/orders/${orderId}/contacts` : null);
  const [inst, setInst] = React.useState<string[]>([]);
  const [contact, setContact] = React.useState("");
  const [template, setTemplate] = React.useState("overdue_first");
  const [at, setAt] = React.useState(toLocalInput(new Date(Date.parse(nowIso) + 86_400_000).toISOString()));
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  React.useEffect(() => { if (open) { setOrderId(orders[0]?.id ?? ""); setError(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { setInst([]); setContact(""); }, [orderId]);
  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      const r = await api.post<ReminderView>("/reminders", { order_id: orderId, installment_ids: inst, channel: "email", recipient_contact_id: contact, template_key: template, scheduled_at: fromLocalInput(at) }, newIdempotencyKey("rm"));
      toast.push({ tone: "success", title: `Đã lập ${r.data.code}`, detail: "Nhắc ở trạng thái nháp; gửi duyệt trước khi gửi" });
      onCreated(r.data.id);
      onClose();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  const d = ctx.data;
  return (
    <Modal open={open} onClose={onClose} title="Lập nhắc thanh toán" size="md" footer={<div className="flex justify-end gap-2"><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={!inst.length ? "Chọn ít nhất một đợt còn nợ" : !contact ? "Chọn người nhận có quyền liên hệ thanh toán" : null} onClick={submit}>Lập nhắc (nháp)</Button></div>}>
      <div className="space-y-4">
        <Field label="Đơn" htmlFor="cr-order">
          <Select id="cr-order" value={orderId} onChange={(e) => setOrderId(e.target.value)}>{orders.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.customer}</option>)}</Select>
        </Field>
        {d ? (
          <>
            <fieldset>
              <legend className="mb-1 text-sm font-semibold text-navy">Đợt còn phải thu</legend>
              <ul className="space-y-1">
                {d.installments.map((i) => (
                  <li key={i.id}>
                    <label className="flex min-h-11 items-center gap-2 text-[15px]">
                      <input type="checkbox" className="h-5 w-5 accent-[var(--color-primary)]" checked={inst.includes(i.id)} onChange={() => setInst((x) => (x.includes(i.id) ? x.filter((y) => y !== i.id) : [...x, i.id]))} />
                      <span className="flex-1">{i.label} · {i.due_label}</span>
                      <Money value={i.remaining} strong />
                    </label>
                  </li>
                ))}
                {!d.installments.length ? <li className="text-sm text-muted">Đơn không còn đợt phải thu.</li> : null}
              </ul>
            </fieldset>
            <Field label="Người nhận" htmlFor="cr-contact" hint="Chỉ người có quyền liên hệ mục đích thanh toán">
              <Select id="cr-contact" value={contact} onChange={(e) => setContact(e.target.value)}>
                <option value="">Chọn người nhận</option>
                {d.contacts.map((c) => <option key={c.id} value={c.id} disabled={!c.allowed}>{c.name}{c.title ? ` (${c.title})` : ""} · {c.email_masked ?? "không có email"}{c.allowed ? "" : ` · ${c.reason}`}</option>)}
              </Select>
            </Field>
          </>
        ) : ctx.error ? <ErrorBox error={ctx.error} /> : <p className="text-sm text-muted">Đang tải đợt và người nhận…</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Mẫu" htmlFor="cr-tpl"><Select id="cr-tpl" value={template} onChange={(e) => setTemplate(e.target.value)}>{templates.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></Field>
          <Field label="Kênh" htmlFor="cr-ch"><Input id="cr-ch" value="Email (theo chính sách)" readOnly /></Field>
        </div>
        <Field label="Thời điểm gửi dự kiến" htmlFor="cr-at"><Input id="cr-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}

export function ReminderCard({ r }: { r: ReminderView }) {
  return (
    <>
      <div className="flex items-center justify-between gap-2"><p className="font-bold text-navy">{r.order.code}</p><Chip tone={r.status_tone}>{r.status_label}</Chip></div>
      <CardLine label="Số cần thu" strong><Money value={r.remaining_now} /></CardLine>
      <CardLine label="Tình trạng">{r.due_label ?? "Chưa rõ"}</CardLine>
      <CardLine label="Kênh">{r.channel_label} · {r.recipient?.name ?? "chưa có người nhận"}</CardLine>
      {r.pause_reason ? <p className="mt-1 text-sm text-warning">{r.pause_reason}</p> : null}
    </>
  );
}
