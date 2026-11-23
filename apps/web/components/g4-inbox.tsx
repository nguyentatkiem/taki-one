"use client";
/**
 * M17/M38 hộp thư khách hàng: danh sách hội thoại, khung hội thoại (tin khách là văn bản thuần, gắn cờ chỉ dẫn độc),
 * ô soạn (mẫu, mục đích, đính kèm chưa hỗ trợ, nháp giữ trên thiết bị kèm client_msg_id để gửi lại không trùng),
 * hồ sơ khách + quyền liên hệ + trạng thái kết nối. Không bao giờ hiển thị "đã đọc" khi nhà cung cấp không xác nhận.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Paperclip, RotateCcw, Send, Sparkles, Trash2 } from "lucide-react";
import { Button, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { useSession } from "@/lib/session";
import { StatusPill, SourceRef, type MemberLite } from "./common";
import { clearDraft, loadDraft, newClientMsgId, saveDraft, splitLocal, useLinkOptions, type Connector } from "./g4-shared";

export interface ThreadSummary {
  id: string;
  channel: string;
  channel_label: string;
  subject: string | null;
  title: string;
  customer: { id: string; code: string; name: string; link: string } | null;
  contact: { id: string; name: string; email: string | null; phone: string | null; masked: boolean } | null;
  lead: { id: string; code: string; name: string; link: string } | null;
  owner: MemberLite | null;
  status: string;
  last_message_at: string | null;
  unread_count: number;
  last_message: { direction: string; snippet: string; status: string; status_label: string; flagged: boolean } | null;
  connector: { status: string; name: string; can_send: boolean };
  version: number;
}
export interface Message {
  id: string; direction: "in" | "out"; body: string; status: string; status_label: string; author: MemberLite | null; client_msg_id: string | null; error_code: string | null; error_detail: string | null;
  attempts: number; template_id: string | null; flagged: boolean; flag_note: string | null; purpose: string; purpose_label: string; sequence_run_id: string | null; created_at: string; sent_at: string | null; provider_status_at: string | null; read_receipt_supported: boolean; retryable: boolean;
}
export interface ThreadDetail extends ThreadSummary {
  messages: Message[];
  profile: { type: string; id: string; code: string; name: string; lifecycle?: string; owner?: MemberLite | null; link: string; opportunities: { id: string; code: string; name: string; status: string; stage_name: string | null; link: string; next_action: string | null; latest_quote: { code: string; version_no: number; status: string } | null }[] } | null;
  contactability: { purpose: string; purpose_label: string; allowed: boolean; reason: string | null; consent_status: string; suppressed: boolean }[];
  connector: Connector;
  templates: { id: string; name: string; channel: string; purpose: string; purpose_label: string; body: string }[];
  attachments_supported: boolean;
  can_send: boolean;
  simulate_inbound: boolean;
  result?: { message_id: string; status: string; deduplicated: boolean; error_code: string | null };
}

const QUOTE_STATUS: Record<string, string> = { draft: "Nháp", pending_approval: "Chờ duyệt", approved: "Đã duyệt", issued: "Đã phát hành", accepted: "Khách chấp nhận", rejected: "Từ chối", changes_requested: "Yêu cầu sửa", expired: "Hết hạn", cancelled: "Đã huỷ", superseded: "Đã thay thế" };
const MSG_TONE: Record<string, "success" | "info" | "danger" | "neutral" | "warning" | "pending"> = { delivered: "success", read: "success", sent: "info", sending: "pending", failed: "danger", draft: "warning", received: "neutral" };

function hhmm(iso: string | null, tz: string, today: string): string {
  if (!iso) return "";
  const p = splitLocal(iso, tz);
  return p.date === today ? p.time : `${p.date.slice(8)}/${p.date.slice(5, 7)} ${p.time}`;
}

export function ThreadList({ items, selectedId, onSelect, tz, today }: { items: ThreadSummary[]; selectedId: string | null; onSelect: (id: string) => void; tz: string; today: string }) {
  if (!items.length) return <p className="px-4 py-8 text-center text-sm text-muted">Không có hội thoại phù hợp bộ lọc.</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((t) => (
        <li key={t.id}>
          <button type="button" onClick={() => onSelect(t.id)} aria-current={selectedId === t.id ? "true" : undefined} className={cn("flex min-h-[64px] w-full gap-3 px-4 py-3 text-left hover:bg-subtle", selectedId === t.id && "bg-primary-soft/60")}>
            <span className={cn("mt-2 h-2.5 w-2.5 shrink-0 rounded-full", t.unread_count ? "bg-primary" : "bg-transparent")} role="img" aria-label={t.unread_count ? `${t.unread_count} tin chưa đọc` : "Đã xem"} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-2">
                <span className={cn("truncate text-[15px] text-navy", t.unread_count ? "font-bold" : "font-semibold")}>{t.title}</span>
                <span className="shrink-0 text-xs text-muted">{hhmm(t.last_message_at, tz, today)}</span>
              </span>
              <span className="block text-xs text-muted">{t.channel_label}{t.connector.status !== "connected" ? " · chưa kết nối" : ""}{t.customer ? ` · ${t.customer.code}` : ""}{t.owner ? ` · ${t.owner.display_name}` : ""}</span>
              {t.last_message ? (
                <span className="mt-0.5 flex items-center gap-1 text-sm text-muted">
                  {t.last_message.flagged ? <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-label="Có nội dung bị gắn cờ" /> : null}
                  <span className="truncate">{t.last_message.direction === "out" ? "Bạn: " : ""}{t.last_message.snippet}</span>
                </span>
              ) : null}
              {t.last_message?.status === "failed" || t.last_message?.status === "draft" ? <span className="mt-1 inline-block"><StatusPill status={t.last_message.status} label={t.last_message.status_label} /></span> : null}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

interface ComposerDraft { body: string; purpose: string; template_id: string; client_msg_id: string; saved_at?: string }

export function Conversation({ thread, tz, today, onChanged, onBack, mobile }: { thread: ThreadDetail; tz: string; today: string; onChanged: (t: ThreadDetail) => void; onBack?: () => void; mobile?: boolean }) {
  const toast = useToast();
  const online = useOnline();
  const { can } = useSession();
  const draftKey = `inbox:${thread.id}`;
  const fresh = (): ComposerDraft => ({ body: "", purpose: "care", template_id: "", client_msg_id: newClientMsgId() });
  const [d, setD] = React.useState<ComposerDraft>(fresh);
  const [hasDraft, setHasDraft] = React.useState(false);
  const [lastError, setLastError] = React.useState<ApiError | null>(null);
  const bottom = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const saved = loadDraft<ComposerDraft>(draftKey);
    setD(saved ?? fresh());
    setHasDraft(Boolean(saved?.body));
    setLastError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread.id]);
  React.useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [thread.id, thread.messages.length]);
  const set = (p: Partial<ComposerDraft>) => {
    setD((x) => {
      const n = { ...x, ...p };
      if (n.body.trim()) saveDraft(draftKey, n);
      else clearDraft(draftKey);
      return n;
    });
    setHasDraft(true);
  };
  const send = useAction(async (k, body: { client_msg_id: string; body: string; purpose: string; template_id: string | null; draft_id?: string | null }) => api.post<ThreadDetail>(`/inbox/threads/${thread.id}/messages`, body, k), { silent: true });
  const discard = useAction(async (k, id: string) => api.post<ThreadDetail>(`/inbox/messages/${id}/discard`, {}, k));
  const doSend = async (payload: { client_msg_id: string; body: string; purpose: string; template_id: string | null; draft_id?: string | null }, fromComposer: boolean) => {
    setLastError(null);
    if (!online) {
      toast.push({ tone: "warning", title: "Chưa gửi: đang mất mạng", detail: "Nội dung giữ nháp trên thiết bị. Khi có mạng, bấm gửi lại; máy chủ kiểm tra quyền liên hệ tại thời điểm gửi." });
      return;
    }
    const r = await send.run(payload);
    if (r) {
      if (fromComposer) {
        clearDraft(draftKey);
        setD(fresh());
        setHasDraft(false);
      }
      const st = r.data.result?.status;
      toast.push(st === "failed" ? { tone: "danger", title: "Nhà cung cấp từ chối tin", detail: "Tin hiển thị trạng thái Lỗi; có thể thử lại cùng khoá chống trùng." } : r.data.result?.deduplicated ? { tone: "info", title: "Tin này đã được gửi trước đó", detail: "Không tạo bản sao." } : { tone: "success", title: "Đã gửi đến nhà cung cấp", detail: "Kênh không có xác nhận đọc." });
      onChanged(r.data);
      return;
    }
  };
  React.useEffect(() => {
    const e = send.error;
    if (!e) return;
    setLastError(e);
    if (e.code === "CONNECTOR_UNAVAILABLE") {
      // Máy chủ đã giữ nháp: xoá ô soạn, tải lại để thấy tin "Nháp"
      clearDraft(draftKey);
      setD(fresh());
      setHasDraft(false);
      api.get<ThreadDetail>(`/inbox/threads/${thread.id}`).then((r) => onChanged(r.data)).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send.error]);
  const consent = thread.contactability.find((c) => c.purpose === d.purpose);
  const templates = thread.templates;
  const allowedSend = can("inbox.send");
  const sendReason = !allowedSend ? "Bạn không có quyền gửi tin" : !d.body.trim() ? "Nhập nội dung" : consent && !consent.allowed ? consent.reason ?? "Khách đã từ chối liên hệ cho mục đích này" : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        {onBack ? <Button variant="ghost" size="lg" aria-label="Quay lại danh sách hội thoại" icon={<ArrowLeft className="h-5 w-5" />} onClick={onBack} /> : null}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-bold text-navy">{thread.title} · {thread.channel_label}</h2>
          {thread.subject ? <p className="truncate text-sm text-muted">{thread.subject}</p> : null}
        </div>
        {(() => {
          const care = thread.contactability.find((c) => c.purpose === "care");
          return care ? <StatusBadge tone={care.allowed ? "success" : "danger"}>{care.allowed ? "Được liên hệ" : "Không được liên hệ"}</StatusBadge> : null;
        })()}
        <StatusBadge tone={thread.connector.can_send ? "info" : "neutral"}>{thread.connector.can_send ? `${thread.channel_label} · sandbox mô phỏng` : `${thread.channel_label} · chưa kết nối`}</StatusBadge>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
        {thread.messages.length ? thread.messages.map((m) => (
          <div key={m.id} className={cn("flex flex-col", m.direction === "out" ? "items-end" : "items-start")}>
            <div className={cn("max-w-[85%] rounded-2xl px-4 py-3 whitespace-pre-wrap", mobile ? "text-base" : "text-[15px]", m.direction === "out" ? (m.status === "failed" ? "border border-danger/40 bg-danger-soft text-navy" : m.status === "draft" ? "border border-dashed border-warning bg-warning-soft text-navy" : "bg-primary text-white") : "bg-primary-soft text-navy")}>
              {m.body}
            </div>
            {m.flagged ? <p className="mt-1 flex max-w-[85%] items-start gap-1 text-xs text-warning"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{m.flag_note}</p> : null}
            <p className="mt-1 text-xs text-muted">
              {hhmm(m.created_at, tz, today)}
              {m.direction === "out" ? <> · {m.author?.display_name ?? (m.sequence_run_id ? "Chuỗi chăm sóc" : "")} · <span className={m.status === "failed" ? "font-semibold text-danger" : undefined}>{m.status_label}</span>{m.purpose !== "care" ? ` · ${m.purpose_label}` : ""}{m.attempts > 1 ? ` · ${m.attempts} lần thử` : ""}</> : " · Tin khách gửi"}
            </p>
            {m.direction === "out" && (m.status === "failed" || m.status === "draft") ? (
              <div className="mt-1 flex max-w-[85%] flex-col items-end gap-1">
                {m.error_detail ? <p className="text-right text-xs text-danger">{m.error_detail}</p> : null}
                <div className="flex gap-1.5">
                  <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3.5 w-3.5" />} loading={send.pending} disabledReason={!allowedSend ? "Bạn không có quyền gửi tin" : null} onClick={() => doSend({ client_msg_id: m.client_msg_id ?? newClientMsgId(), body: m.body, purpose: m.purpose, template_id: m.template_id, draft_id: m.client_msg_id ? null : m.id }, false)}>{m.status === "failed" ? "Thử lại" : "Gửi lại"}</Button>
                  <Button size="sm" variant="ghost" aria-label="Bỏ tin chưa gửi" icon={<Trash2 className="h-3.5 w-3.5" />} loading={discard.pending} disabledReason={!allowedSend ? "Bạn không có quyền gửi tin" : null} onClick={async () => { const r = await discard.run(m.id); if (r) onChanged(r.data); }} />
                </div>
              </div>
            ) : null}
          </div>
        )) : <p className="py-10 text-center text-sm text-muted">Chưa có tin nhắn trong hội thoại này.</p>}
        <div ref={bottom} />
      </div>
      <div className="space-y-2 border-t border-border px-4 py-3">
        {!thread.connector.can_send ? <Notice tone="warning">{thread.connector.name}: chưa kết nối. Tin soạn sẽ được giữ nháp, chưa gửi tới khách.</Notice> : null}
        {lastError && lastError.code !== "CONNECTOR_UNAVAILABLE" ? <Notice tone="danger" title={lastError.code === "CONTACT_SUPPRESSED" ? "Không gửi: khách đã từ chối liên hệ" : "Chưa gửi"}>{lastError.message}</Notice> : null}
        {lastError?.code === "CONNECTOR_UNAVAILABLE" ? <Notice tone="warning" title="Đã giữ nháp, chưa gửi">{lastError.message}</Notice> : null}
        {mobile ? <Notice tone="ai">AI có thể soạn nháp. Kiểm tra trước khi gửi.</Notice> : null}
        <div className="flex flex-wrap gap-2">
          <Select aria-label="Mẫu trả lời" value={d.template_id} onChange={(e) => {
            const t = templates.find((x) => x.id === e.target.value);
            set({ template_id: e.target.value, ...(t ? { body: t.body.replace(/\{\{\s*ten_lien_he\s*\}\}/g, thread.contact?.name ?? "anh/chị").replace(/\{\{\s*ten_khach\s*\}\}/g, thread.customer?.name ?? "anh/chị").replace(/\{\{\s*ten_sales\s*\}\}/g, "em"), purpose: t.purpose } : {}) });
          }} className={cn("w-auto min-w-[180px] flex-1", mobile && "h-12 text-base")}>
            <option value="">Mẫu trả lời</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.purpose_label})</option>)}
          </Select>
          <Select aria-label="Mục đích gửi" value={d.purpose} onChange={(e) => set({ purpose: e.target.value, template_id: "" })} className={cn("w-auto", mobile && "h-12 text-base")}>
            {thread.contactability.map((c) => <option key={c.purpose} value={c.purpose}>{c.purpose_label}{c.allowed ? "" : " (bị chặn)"}</option>)}
          </Select>
          <Button variant="ghost" size={mobile ? "lg" : "md"} aria-label="Đính kèm tệp" icon={<Paperclip className="h-4 w-4" />} disabledReason="Đính kèm chưa được hỗ trợ qua kết nối này" />
        </div>
        {consent && !consent.allowed ? <p className="text-xs text-danger">{consent.reason}</p> : null}
        <div className="flex items-end gap-2">
          <Textarea aria-label="Soạn trả lời" rows={mobile ? 2 : 3} value={d.body} onChange={(e) => set({ body: e.target.value })} placeholder={mobile ? "Nhập câu trả lời..." : "Soạn bản nháp trả lời..."} className={cn("flex-1", mobile && "text-base")} />
          <Button variant="primary" size={mobile ? "lg" : "md"} icon={<Send className="h-4 w-4" />} loading={send.pending} disabledReason={sendReason} onClick={() => doSend({ client_msg_id: d.client_msg_id, body: d.body.trim(), purpose: d.purpose, template_id: d.template_id || null }, true)}>Gửi</Button>
        </div>
        <p className="text-xs text-muted" aria-live="polite">
          {send.pending ? "Đang gửi, chờ nhà cung cấp phản hồi..." : hasDraft && d.body.trim() ? `Nháp trên thiết bị · chưa gửi${online ? "" : " (mất mạng)"}` : "Kiểm tra quyền liên hệ ngay trước khi gửi; kênh không có xác nhận đọc."}
        </p>
      </div>
    </div>
  );
}

export function ThreadContext({ thread, onChanged }: { thread: ThreadDetail; onChanged: (t: ThreadDetail) => void }) {
  const toast = useToast();
  const [inbound, setInbound] = React.useState("");
  const sim = useAction(async (k) => api.post<ThreadDetail>(`/inbox/threads/${thread.id}/simulate-inbound`, { body: inbound }, k));
  const p = thread.profile;
  const opp = p?.opportunities.find((o) => o.status === "open") ?? p?.opportunities[0];
  return (
    <div className="space-y-4">
      {p ? (
        <KeyValue items={[
          { label: p.type === "lead" ? "Lead" : "Khách", value: <SourceRef href={p.link} code={p.code} label={p.name} /> },
          ...(opp ? [{ label: "Cơ hội", value: <SourceRef href={opp.link} code={opp.code} label={opp.stage_name ?? undefined} /> }] : []),
          ...(opp?.latest_quote ? [{ label: "Báo giá", value: `v${opp.latest_quote.version_no} · ${QUOTE_STATUS[opp.latest_quote.status] ?? opp.latest_quote.status}` }] : []),
          ...(thread.contact ? [{ label: "Người liên hệ", value: <span>{thread.contact.name}{thread.contact.email ? <span className="block text-xs font-normal text-muted">{thread.contact.email}</span> : null}</span> }] : []),
          { label: "Phụ trách", value: thread.owner?.display_name ?? "Chưa giao" }
        ]} />
      ) : <p className="text-sm text-muted">Hồ sơ khách không nằm trong phạm vi xem của bạn.</p>}
      <div>
        <p className="mb-1.5 text-sm font-bold text-navy">Đồng ý liên hệ qua {thread.channel_label}</p>
        <ul className="space-y-1.5">
          {thread.contactability.map((c) => (
            <li key={c.purpose} className="flex items-start justify-between gap-2 text-sm">
              <span className="text-muted">{c.purpose_label}</span>
              <span className="text-right"><StatusPill status={c.allowed ? "active" : "blocked"} label={c.allowed ? "Được liên hệ" : c.suppressed ? "Danh sách chặn" : "Không được gửi"} />{!c.allowed && c.reason ? <span className="block text-xs text-muted">{c.reason}</span> : null}</span>
            </li>
          ))}
        </ul>
      </div>
      <KeyValue items={[
        { label: "Kết nối", value: `${thread.connector.name}` },
        { label: "Trạng thái", value: <StatusPill status={thread.connector.status} label={thread.connector.status === "connected" ? "Đã kết nối (mô phỏng)" : "Chưa kết nối"} /> },
        { label: "Xác nhận phát", value: thread.connector.delivery_receipts ? "Có" : "Không" },
        { label: "Xác nhận đọc", value: thread.connector.read_receipts ? "Có" : "Không hỗ trợ" }
      ]} />
      <div className="rounded-lg border border-ai/30 bg-ai-soft p-3 text-sm text-navy">
        <p className="flex items-center gap-1.5 font-semibold"><Sparkles className="h-4 w-4 text-ai" aria-hidden />AI soạn nháp. Người dùng kiểm tra trước gửi.</p>
        {thread.customer ? <Link href={`/assistant?context=customer:${thread.customer.id}`} className="mt-1 inline-block text-primary hover:underline">Hỏi AI về khách này</Link> : null}
      </div>
      {thread.simulate_inbound ? (
        <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer text-sm font-semibold text-navy">Mô phỏng tin khách gửi (dữ liệu demo)</summary>
          <div className="mt-2 space-y-2">
            <Textarea aria-label="Nội dung tin khách mô phỏng" rows={2} value={inbound} onChange={(e) => setInbound(e.target.value)} />
            <Button size="sm" loading={sim.pending} disabledReason={!inbound.trim() ? "Nhập nội dung" : null} onClick={async () => { const r = await sim.run(); if (r) { setInbound(""); toast.push({ tone: "info", title: "Đã nhận tin mô phỏng", detail: r.data.result && (r.data.result as any).flagged ? "Tin có câu dạng chỉ dẫn: đã gắn cờ, không thực thi." : undefined }); onChanged(r.data); } }}>Nhận tin mô phỏng</Button>
          </div>
        </details>
      ) : null}
    </div>
  );
}

export function NewThreadModal({ open, onClose, onCreated, connectors }: { open: boolean; onClose: () => void; onCreated: (t: ThreadDetail) => void; connectors: Connector[] }) {
  const opts = useLinkOptions(open);
  const [cust, setCust] = React.useState("");
  const [contact, setContact] = React.useState("");
  const [channel, setChannel] = React.useState("email");
  const [subject, setSubject] = React.useState("");
  const create = useAction(async (k) => api.post<ThreadDetail & { existed: boolean }>("/inbox/threads", { customer_id: cust || null, contact_id: contact || null, channel, subject: subject.trim() || null }, k));
  const contacts = (opts?.contacts ?? []).filter((c) => c.customer_id === cust);
  return (
    <Modal open={open} onClose={onClose} title="Hội thoại mới" footer={<><Button variant="ghost" onClick={onClose}>Đóng</Button><Button variant="primary" loading={create.pending} disabledReason={!cust ? "Chọn khách hàng" : null} onClick={async () => { const r = await create.run(); if (r) onCreated(r.data); }}>Mở hội thoại</Button></>}>
      <div className="space-y-3">
        <Field label="Khách hàng" htmlFor="g4-nt-cust" required>
          <Select id="g4-nt-cust" value={cust} onChange={(e) => { setCust(e.target.value); setContact(""); }}>
            <option value="">Chọn khách trong phạm vi</option>
            {(opts?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.display_name}</option>)}
          </Select>
        </Field>
        <Field label="Người liên hệ" htmlFor="g4-nt-ct">
          <Select id="g4-nt-ct" value={contact} disabled={!cust} onChange={(e) => setContact(e.target.value)}>
            <option value="">Liên hệ chính</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}
          </Select>
        </Field>
        <Field label="Kênh" htmlFor="g4-nt-ch">
          <Select id="g4-nt-ch" value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="email">Email{connectors.find((c) => c.key === "email_sandbox")?.can_send ? " (sandbox mô phỏng)" : " (chưa kết nối)"}</option>
            <option value="zalo">Zalo OA{connectors.find((c) => c.key === "zalo_oa")?.can_send ? "" : " (chưa kết nối, chỉ giữ nháp)"}</option>
          </Select>
        </Field>
        <Field label="Chủ đề" htmlFor="g4-nt-sub"><Input id="g4-nt-sub" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
