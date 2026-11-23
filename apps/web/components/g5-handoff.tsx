"use client";
/**
 * M27 thành phần: ngăn "Checklist bàn giao" của một đơn (cổng ký/thu/tranh chấp/người nhận, quyền lợi, người nhận, mốc,
 * checklist, yêu cầu bàn giao với gửi/tra soát/nghiệm thu, biên bản, cổng khách, yêu cầu hỗ trợ).
 * Gửi bàn giao có xem trước (RiskConfirm). Gửi thành công ≠ cấp quyền thành công: hiển thị đúng trạng thái từ hệ thống đích.
 */
import * as React from "react";
import { CheckCircle2, ClipboardCheck, Copy, FileSearch, KeyRound, Link2, PackageCheck, Send, XCircle } from "lucide-react";
import { Button, CheckList, Drawer, Field, Input, Modal, Notice, SegmentedControl, StatusBadge, Textarea, useToast, type Tone } from "@taki/design-system";
import { api, useAction, useApi, type ApiError } from "@/lib/api";
import { dmy, money, timeOf } from "@/lib/format";
import { useRealtime } from "@/lib/realtime";
import { DatasetBadge, FourStatus, MissingList, RiskConfirm, TimeText, VersionConflict } from "@/components/common";

interface Gate { key: string; label: string; ok: boolean; detail: string }
interface ReqAction { can_send: boolean; send_reason: string | null; can_reconcile: boolean; can_complete: boolean }
interface FulReq {
  id: string; code: string; target: string; target_label: string; order_version: number; stale_version: boolean; status: string; label: string; tone: string;
  request_key: string; external_id: string | null; accepted_at: string | null; completed_at: string | null; last_checked_at: string | null; error: string | null;
  requested_by: { display_name: string } | null; executed_by: { display_name: string } | null; created_at: string; version: number;
  calls: { operation: string; outcome: string; external_id: string | null; error: string | null; at: string }[];
  actions: ReqAction;
}
interface HandoffDetail {
  order: { id: string; code: string; version: number; status: string; channel: string; dataset: string; customer_name: string; legal_entity_name: string; buyer_legal_name: string | null };
  owner: { display_name: string; title?: string | null } | null;
  axes: { status: string; contract_status: string; effective_status: string | null; payment_status: string; fulfillment_status: string };
  contract: { label: string } | null;
  money: { obligation: string; net_allocated: string; receivable: string };
  gates: Gate[];
  eligible: boolean;
  gates_label: string;
  entitlements: { seq: number; sku: string; name: string; quantity: string; unit: string; entitlement: Record<string, unknown> }[];
  recipient: { name: string | null; title: string | null; org: string | null; email: string | null; phone_masked: string | null; role: string; complete: boolean };
  milestones: { key: string; title: string; due_date: string | null; status: string; owner_label: string | null; evidence_ref: string | null; source: string }[];
  checklist: { key: string; label: string; done: boolean; done_by: { display_name: string } | null; done_at: string | null; evidence_ref: string | null; persisted: boolean }[];
  minutes: { done: boolean; evidence_ref: string | null; done_at: string | null };
  requests: FulReq[];
  support_requests: { id: string; subject: string; body: string; status: string; customer_contact: string; created_at: string }[];
  next: { suggested_target: "lms" | "operations"; existing: { lms: string | null; operations: string | null }; send_reason: string | null; will_execute: boolean };
  permissions: { can_request: boolean; can_execute: boolean; can_issue_portal_link: boolean };
}

const ENT_LABEL: Record<string, string> = { scope: "Phạm vi", participants: "Số người", sessions: "Số buổi", seats: "Số chỗ học", access_days: "Thời hạn truy cập (ngày)", duration_months: "Thời hạn (tháng)", schedule: "Lịch", transfer_policy: "Chuyển/hoãn" };
const MILESTONE_LABEL: Record<string, string> = { preparing: "Đang chuẩn bị", not_due: "Chưa đến hạn", due: "Đến hạn", done: "Đã xong", overdue: "Quá hạn", waived: "Miễn" };
const OUTCOME_LABEL: Record<string, string> = { ok: "Thành công", timeout: "Hết thời gian chờ", error: "Lỗi", lookup_found: "Tra cứu: có bản ghi", lookup_not_found: "Tra cứu: chưa có" };

function H({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return <h3 className="mb-2 flex items-center gap-2 text-[15px] font-bold text-navy">{icon}{children}</h3>;
}

// ---------------------------------------------------------------- Checklist

function ChecklistRow({ orderId, item, canEdit, onSaved }: { orderId: string; item: HandoffDetail["checklist"][number]; canEdit: boolean; onSaved: () => void }) {
  const [edit, setEdit] = React.useState(false);
  const [evidence, setEvidence] = React.useState(item.evidence_ref ?? "");
  const act = useAction(async (key, done: boolean) => api.patch(`/handoff/${orderId}/checklist/${item.key}`, { done, evidence_ref: evidence.trim() || null }, key), { silent: true });
  const toggle = async (done: boolean) => {
    if (done && item.key === "acceptance_minutes" && !evidence.trim()) {
      setEdit(true);
      return;
    }
    const r = await act.run(done);
    if (r) { setEdit(false); onSaved(); }
  };
  return (
    <li className="py-2.5">
      <div className="flex items-start gap-3">
        <input type="checkbox" checked={item.done} disabled={!canEdit || act.pending} onChange={(e) => toggle(e.target.checked)} aria-label={`${item.done ? "Bỏ đánh dấu" : "Đánh dấu xong"}: ${item.label}`} title={canEdit ? undefined : "Chỉ vận hành cập nhật checklist"} className="mt-1 h-5 w-5 accent-[var(--color-primary)]" />
        <div className="min-w-0 flex-1">
          <p className={item.done ? "font-semibold text-navy" : "text-navy"}>{item.label}</p>
          <p className="text-xs text-muted">{item.done ? `Xong${item.done_by ? ` · ${item.done_by.display_name}` : ""}${item.done_at ? ` · ${dmy(item.done_at)} ${timeOf(item.done_at)}` : ""}` : "Chưa xong"}{item.evidence_ref ? ` · Bằng chứng: ${item.evidence_ref}` : ""}</p>
          {edit ? (
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <Input aria-label={`Bằng chứng cho ${item.label}`} placeholder={item.key === "acceptance_minutes" ? "Số/tên biên bản nghiệm thu (bắt buộc)" : "Tham chiếu bằng chứng (tuỳ chọn)"} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
              <Button size="sm" variant="primary" loading={act.pending} disabledReason={item.key === "acceptance_minutes" && !evidence.trim() ? "Cần số/tên biên bản" : null} onClick={() => toggle(true)}>Lưu</Button>
            </div>
          ) : canEdit && !item.done ? <button type="button" className="mt-1 text-xs font-semibold text-primary hover:underline" onClick={() => setEdit(true)}>Thêm bằng chứng</button> : null}
          {act.error ? <p role="alert" className="mt-1 text-xs text-danger">{act.error.fieldErrors?.evidence_ref ?? act.error.message}</p> : null}
        </div>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- Cổng khách: link đăng nhập (demo, không gửi email)

interface PortalUsers { can_issue: boolean; note: string; users: { id: string; display_name: string; email_masked: string | null; status: string; grants: { id: string; relation_label: string; scopes: string[]; active: boolean; revoked_at: string | null }[]; links: { id: string; created_at: string; expires_at: string; state: string; created_by: { display_name: string } | null }[] }[] }

function PortalAccessPanel({ orderId }: { orderId: string }) {
  const toast = useToast();
  const s = useApi<PortalUsers>(`/portal-users?order_id=${encodeURIComponent(orderId)}`);
  const [issued, setIssued] = React.useState<{ url: string; expires_at: string; name: string } | null>(null);
  const [revokeGrant, setRevokeGrant] = React.useState<{ id: string; label: string } | null>(null);
  const issue = useAction(async (key, uid: string) => api.post<{ url: string; expires_at: string; portal_user: { display_name: string } }>("/portal-links", { portal_user_id: uid }, key));
  const revokeLink = useAction(async (key, id: string) => api.post(`/portal-links/${id}/revoke`, {}, key));
  const revoke = useAction(async (key, id: string, reason: string) => api.post(`/portal-grants/${id}/revoke`, { reason }, key));
  if (s.error) return <p className="text-muted">{s.error.status === 404 ? "Không có quyền xem cổng khách của đơn này." : s.error.message}</p>;
  if (!s.data) return <p className="text-muted">Đang tải…</p>;
  const d = s.data;
  return (
    <div className="space-y-3">
      {d.users.length === 0 ? <p className="text-muted">Chưa cấp quyền cổng khách cho đơn này.</p> : null}
      {d.users.map((u) => (
        <div key={u.id} className="rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-navy">{u.display_name} <span className="font-normal text-muted">· {u.email_masked}</span></p>
              <ul className="mt-1 flex flex-wrap gap-1.5">{u.grants.map((g) => <li key={g.id}><StatusBadge tone={g.active ? "info" : "neutral"} icon={false}>{g.relation_label}{g.active ? "" : " · đã thu hồi"}</StatusBadge></li>)}</ul>
            </div>
            <Button size="sm" icon={<Link2 className="h-4 w-4" />} disabledReason={d.can_issue ? (u.status === "active" ? null : "Tài khoản khách đang khoá") : "Chỉ người phụ trách đơn hoặc quản trị cổng khách"} loading={issue.pending} onClick={async () => { const r = await issue.run(u.id); if (r) { setIssued({ url: r.data.url, expires_at: r.data.expires_at, name: r.data.portal_user.display_name }); s.reload(); } }}>Tạo link đăng nhập</Button>
          </div>
          {d.can_issue && u.links.length ? (
            <ul className="mt-2 space-y-1 text-xs text-muted">
              {u.links.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-2">
                  <span>Link {dmy(l.created_at)} {timeOf(l.created_at)} · hết hạn {timeOf(l.expires_at)} · {l.state === "active" ? "còn hiệu lực" : l.state === "used" ? "đã dùng" : l.state === "revoked" ? "đã thu hồi" : "hết hạn"}{l.created_by ? ` · ${l.created_by.display_name}` : ""}</span>
                  {l.state === "active" ? <button type="button" className="font-semibold text-danger hover:underline" onClick={async () => { if (await revokeLink.run(l.id)) { toast.push({ tone: "success", title: "Đã thu hồi link" }); s.reload(); } }}>Thu hồi</button> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {d.can_issue ? u.grants.filter((g) => g.active).map((g) => <button key={g.id} type="button" className="mt-2 mr-3 text-xs font-semibold text-danger hover:underline" onClick={() => setRevokeGrant({ id: g.id, label: `${u.display_name} · ${g.relation_label}` })}>Thu hồi quyền {g.relation_label.toLowerCase()}</button>) : null}
        </div>
      ))}
      <p className="text-xs text-muted">{d.note}</p>
      <Modal open={Boolean(issued)} onClose={() => setIssued(null)} title="Link đăng nhập cổng khách" size="md">
        {issued ? (
          <div className="space-y-3 text-sm">
            <p className="text-navy">Link cho <strong>{issued.name}</strong>: dùng một lần, hết hạn lúc {timeOf(issued.expires_at)} ({dmy(issued.expires_at)}). Chỉ hash của link được lưu trên hệ thống.</p>
            <p className="break-all rounded-md bg-subtle px-3 py-2 font-mono text-xs text-navy">{issued.url}</p>
            <Notice tone="warning">Bản demo KHÔNG gửi email. Chuyển link cho đúng người qua kênh đã xác minh; không dán vào nhóm chat chung.</Notice>
            <Button icon={<Copy className="h-4 w-4" />} onClick={() => navigator.clipboard?.writeText(issued.url).then(() => toast.push({ tone: "success", title: "Đã sao chép link" })).catch(() => undefined)}>Sao chép link</Button>
          </div>
        ) : null}
      </Modal>
      <RiskConfirm open={Boolean(revokeGrant)} onClose={() => setRevokeGrant(null)} title="Thu hồi quyền cổng khách" tone="danger" requireReason confirmLabel="Thu hồi" loading={revoke.pending}
        items={[{ label: "Người dùng · quan hệ", value: revokeGrant?.label ?? "" }, { label: "Hiệu lực", value: "Ngay ở yêu cầu tiếp theo của khách" }]}
        onConfirm={async (reason) => { if (revokeGrant && (await revoke.run(revokeGrant.id, reason))) { toast.push({ tone: "success", title: "Đã thu hồi quyền" }); setRevokeGrant(null); s.reload(); } }} />
    </div>
  );
}

// ---------------------------------------------------------------- Yêu cầu bàn giao

function RequestCard({ r, detail, onChanged }: { r: FulReq; detail: HandoffDetail; onChanged: () => void }) {
  const toast = useToast();
  const [confirmSend, setConfirmSend] = React.useState(false);
  const [complete, setComplete] = React.useState(false);
  const [minutes, setMinutes] = React.useState("");
  const [evidence, setEvidence] = React.useState("");
  const [note, setNote] = React.useState("");
  const send = useAction(async (key) => api.post<{ outcome: string; message: string }>(`/fulfillment-requests/${r.id}/send`, { expected_version: r.version }, key), { silent: true });
  const rec = useAction(async (key) => api.post<{ outcome: string; message: string }>(`/fulfillment-requests/${r.id}/reconcile`, {}, key), { silent: true });
  const done = useAction(async (key) => api.post(`/fulfillment-requests/${r.id}/complete`, { expected_version: r.version, minutes_ref: minutes.trim(), evidence_ref: evidence.trim() || undefined, note: note.trim() || undefined }, key), { silent: true });
  const err: ApiError | null = send.error ?? rec.error ?? done.error;
  const toastOutcome = (o: { outcome: string; message: string }) => toast.push({ tone: o.outcome === "accepted" || o.outcome === "completed" ? "success" : o.outcome === "unknown" || o.outcome === "not_found" ? "warning" : o.outcome === "failed" ? "danger" : "info", title: o.outcome === "unknown" ? "Chưa rõ kết quả" : o.outcome === "not_found" ? "Hệ thống đích chưa nhận" : "Đã cập nhật bàn giao", detail: o.message });
  return (
    <li className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-navy">{r.code}</span>
        <StatusBadge tone={(r.tone as Tone) ?? "neutral"}>{r.label}</StatusBadge>
        <span className="text-xs text-muted">{r.target_label} · đơn v{r.order_version}</span>
        {r.stale_version ? <StatusBadge tone="warning" icon={false}>Đơn đã sang v{detail.order.version}</StatusBadge> : null}
      </div>
      <p className="mt-1 text-xs text-muted">
        Mã nguồn {r.external_id ?? "chưa có"}{r.accepted_at ? ` · tiếp nhận ${dmy(r.accepted_at)} ${timeOf(r.accepted_at)}` : ""}{r.completed_at ? ` · hoàn tất ${dmy(r.completed_at)}` : ""} · khoá <span className="font-mono">{r.request_key}</span>
      </p>
      {r.status === "unknown" ? <Notice tone="warning" className="mt-2">Gửi đi không đồng nghĩa đã cấp quyền. Chưa rõ hệ thống đích đã nhận hay chưa: tra soát theo khoá trước, không gửi lại mù.</Notice> : null}
      {r.error ? <p className="mt-2 text-xs text-danger">{r.error}</p> : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {["ready", "failed"].includes(r.status) ? <Button size="sm" variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={r.actions.can_send ? null : r.actions.send_reason ?? "Không gửi được"} onClick={() => setConfirmSend(true)}>{r.status === "failed" ? "Gửi lại cùng khoá" : "Gửi tới hệ thống đích"}</Button> : null}
        {r.actions.can_reconcile ? <Button size="sm" icon={<FileSearch className="h-4 w-4" />} loading={rec.pending} onClick={async () => { const x = await rec.run(); if (x) toastOutcome(x.data); onChanged(); }}>{["unknown", "sent"].includes(r.status) ? "Tra soát theo khoá" : "Cập nhật từ hệ thống đích"}</Button> : null}
        {r.actions.can_complete ? <Button size="sm" icon={<ClipboardCheck className="h-4 w-4" />} onClick={() => setComplete(true)}>Nghiệm thu</Button> : null}
      </div>
      {err?.code === "VERSION_CONFLICT" ? <div className="mt-2"><VersionConflict onReload={onChanged} /></div> : err ? <div className="mt-2"><MissingList title={err.message} items={(err.details?.missing as Gate[] | undefined) ?? []} />{(err.details?.missing as unknown[] | undefined)?.length ? null : <p role="alert" className="text-xs text-danger">{err.message}</p>}</div> : null}
      {r.calls.length ? (
        <details className="mt-2 text-xs text-muted">
          <summary className="cursor-pointer font-semibold text-navy">Lời gọi hệ thống đích ({r.calls.length})</summary>
          <ul className="mt-1 space-y-1">{r.calls.map((c, i) => <li key={i}><TimeText iso={c.at} /> · <span className="font-mono">{c.operation}</span> · {OUTCOME_LABEL[c.outcome] ?? c.outcome}{c.external_id ? ` · ${c.external_id}` : ""}{c.error ? ` · ${c.error}` : ""}</li>)}</ul>
        </details>
      ) : null}
      <RiskConfirm open={confirmSend} onClose={() => setConfirmSend(false)} loading={send.pending} title={`Gửi ${r.code} tới ${r.target_label}`} confirmLabel="Gửi"
        items={[{ label: "Đơn · phiên bản", value: `${detail.order.code} v${r.order_version}` }, { label: "Hệ thống đích", value: `${r.target_label} (mô phỏng)` }, { label: "Người nhận", value: `${detail.recipient.name ?? "chưa có"}${detail.recipient.org ? ` · ${detail.recipient.org}` : ""}` }, { label: "Quyền lợi", value: detail.entitlements.map((e) => e.name).join("; ") }, { label: "Cổng bàn giao", value: `${detail.gates.filter((g) => g.ok).length}/${detail.gates.length} đạt (kiểm tra lại lúc gửi)` }, { label: "Khoá yêu cầu", value: <span className="font-mono text-xs">{r.request_key}</span> }]}
        onConfirm={async () => { const x = await send.run(); setConfirmSend(false); if (x) toastOutcome(x.data); onChanged(); }} />
      <Modal open={complete} onClose={() => setComplete(false)} title={`Nghiệm thu ${r.code}`} size="md" footer={<><Button onClick={() => setComplete(false)}>Huỷ</Button><Button variant="primary" loading={done.pending} disabledReason={minutes.trim().length < 3 ? "Ghi số/tên biên bản nghiệm thu" : null} onClick={async () => { const x = await done.run(); if (x) { toast.push({ tone: "success", title: `${r.code} đã nghiệm thu` }); setComplete(false); onChanged(); } }}>Xác nhận nghiệm thu</Button></>}>
        <div className="space-y-3">
          <Notice tone="info">Nghiệm thu chỉ sau khi hệ thống đích đã tiếp nhận. Các mục checklist khác phải xong; biên bản nghiệm thu được ghi vào checklist.</Notice>
          <Field label="Biên bản nghiệm thu" htmlFor={`min-${r.id}`} required error={done.error?.fieldErrors?.minutes_ref}><Input id={`min-${r.id}`} value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="Ví dụ: BB-NT-203 ký ngày 26/11" /></Field>
          <Field label="Bằng chứng (tuỳ chọn)" htmlFor={`ev-${r.id}`}><Input id={`ev-${r.id}`} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Tham chiếu tệp, email xác nhận…" /></Field>
          <Field label="Ghi chú" htmlFor={`nt-${r.id}`}><Textarea id={`nt-${r.id}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          {done.error && done.error.code !== "VALIDATION_FAILED" ? <MissingList title={done.error.message} items={(done.error.details?.missing as Gate[] | undefined) ?? []} /> : null}
        </div>
      </Modal>
    </li>
  );
}

// ---------------------------------------------------------------- Ngăn chi tiết

export function HandoffDrawer({ orderId, onClose, onChanged }: { orderId: string | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const s = useApi<HandoffDetail>(orderId ? `/handoff/${encodeURIComponent(orderId)}` : null);
  const [target, setTarget] = React.useState<"lms" | "operations">("operations");
  const [confirm, setConfirm] = React.useState(false);
  React.useEffect(() => { if (s.data) setTarget(s.data.next.suggested_target); }, [s.data?.order.id, s.data?.next.suggested_target]); // eslint-disable-line react-hooks/exhaustive-deps
  useRealtime(["fulfillment.updated", "resync"], (e: any) => { if (!e?.data?.order_id || e.data.order_id === orderId) s.reload(); });
  const reload = () => { s.reload(); onChanged(); };
  const create = useAction(async (key) => api.post<{ outcome: string; message: string; request: { code: string } }>("/fulfillment-requests", { order_id: orderId, target, expected_order_version: s.data?.order.version }, key), { silent: true });
  const d = s.data;
  const existing = d ? d.next.existing[target] : null;
  const sendReason = !d ? "Đang tải" : !d.permissions.can_request ? "Bạn không có quyền đề nghị hoặc thực hiện bàn giao" : existing ? `Đã có ${existing} cho phiên bản đơn v${d.order.version} (mỗi phiên bản một yêu cầu)` : !d.eligible ? `Chưa đủ điều kiện: ${d.gates.filter((g) => !g.ok).map((g) => g.label.toLowerCase()).join("; ")}` : null;
  const submit = async () => {
    const r = await create.run();
    setConfirm(false);
    if (r) toast.push({ tone: r.data.outcome === "accepted" || r.data.outcome === "requested" ? "success" : r.data.outcome === "unknown" ? "warning" : "danger", title: `${r.data.request.code}: ${r.data.outcome === "requested" ? "đã lập, chờ vận hành gửi" : r.data.outcome === "accepted" ? "đã tiếp nhận" : r.data.outcome === "unknown" ? "chưa rõ kết quả" : "lỗi"}`, detail: r.data.message });
    reload();
  };
  const gateErr = create.error?.code === "GATE_FAILED" ? (create.error.details?.missing as Gate[] | undefined) ?? [] : [];
  return (
    <Drawer open={Boolean(orderId)} onClose={onClose} width={760} title={d ? `Checklist bàn giao ${d.order.code}` : "Checklist bàn giao"}>
      {s.error ? <p role="alert" className="text-danger">{s.error.status === 404 ? "Không tìm thấy đơn trong phạm vi bàn giao của bạn" : s.error.message}</p> : !d ? <p className="text-muted">Đang tải…</p> : (
        <div className="space-y-6 text-sm">
          <div>
            <p className="text-navy"><strong>{d.order.customer_name}</strong> · {d.order.legal_entity_name} · đơn v{d.order.version}{d.owner ? ` · phụ trách ${d.owner.display_name}` : ""} <DatasetBadge dataset={d.order.dataset} /></p>
            <div className="mt-2"><FourStatus axes={d.axes} /></div>
            <p className="mt-2 text-muted">Nghĩa vụ {money(d.money.obligation)} · thu ròng phân bổ {money(d.money.net_allocated)} · còn phải thu {money(d.money.receivable)}{d.contract ? ` · ${d.contract.label}` : ""}</p>
          </div>

          <section>
            <H icon={<PackageCheck className="h-4 w-4 text-primary" />}>Cổng bàn giao (kiểm tra lại ngay trước khi gửi)</H>
            <CheckList items={d.gates.map((g) => ({ label: g.label, ok: g.ok, detail: g.detail }))} />
          </section>

          <section className="rounded-lg border border-border p-4">
            <H icon={<Send className="h-4 w-4 text-primary" />}>{d.next.will_execute ? "Gửi bàn giao" : "Đề nghị bàn giao"}</H>
            <div className="flex flex-wrap items-center gap-3">
              <SegmentedControl label="Hệ thống đích" value={target} onChange={setTarget} options={[{ key: "operations", label: "Vận hành" }, { key: "lms", label: "LMS (quyền học)" }]} />
              <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={sendReason} onClick={() => setConfirm(true)}>{d.next.will_execute ? "Gửi bàn giao" : "Đề nghị bàn giao"}</Button>
            </div>
            <p className="mt-2 text-xs text-muted">{d.next.will_execute ? "Vận hành gửi trực tiếp tới hệ thống đích (mô phỏng)." : "Sales lập yêu cầu ở trạng thái Sẵn sàng; vận hành kiểm tra lại cổng và gửi."} Chỉ một yêu cầu cho cùng phiên bản đơn và hệ thống đích.</p>
            {gateErr.length ? <div className="mt-3"><MissingList title="Chưa đủ điều kiện: không gửi, không cấp quyền" items={gateErr} /></div> : create.error ? <p role="alert" className="mt-2 text-danger">{create.error.message}</p> : null}
          </section>

          {d.requests.length ? (
            <section>
              <H icon={<ClipboardCheck className="h-4 w-4 text-primary" />}>Yêu cầu bàn giao</H>
              <ul className="space-y-3">{d.requests.map((r) => <RequestCard key={r.id} r={r} detail={d} onChanged={reload} />)}</ul>
            </section>
          ) : null}

          <section>
            <H>Quyền lợi</H>
            <ul className="space-y-2">
              {d.entitlements.map((e) => (
                <li key={e.seq} className="rounded-lg border border-border p-3">
                  <p className="font-semibold text-navy">{e.name} · {Number(e.quantity).toLocaleString("vi-VN")} {e.unit}</p>
                  <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2">
                    {Object.entries(e.entitlement ?? {}).map(([k, v]) => <div key={k} className="flex gap-1"><dt className="text-muted">{ENT_LABEL[k] ?? k}:</dt><dd className="text-navy">{String(v)}</dd></div>)}
                  </dl>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <H>Người nhận</H>
            <p className="text-navy">{d.recipient.name ?? "Chưa có"}{d.recipient.title ? ` · ${d.recipient.title}` : ""}{d.recipient.org ? ` · ${d.recipient.org}` : ""}</p>
            <p className="text-xs text-muted">{d.recipient.role} · {d.recipient.email ?? "chưa có email"}{d.recipient.phone_masked ? ` · ${d.recipient.phone_masked}` : ""} · {d.recipient.complete ? <span className="text-success">đủ thông tin</span> : <span className="text-danger">thiếu thông tin</span>}</p>
          </section>

          <section>
            <H>Mốc</H>
            {d.milestones.length ? (
              <ul className="divide-y divide-border">{d.milestones.map((m) => <li key={m.key} className="flex flex-wrap items-center justify-between gap-2 py-2"><span className="text-navy">{m.title}<span className="block text-xs text-muted">{m.source}{m.owner_label ? ` · ${m.owner_label}` : ""}</span></span><span className="text-xs text-muted">{m.due_date ? dmy(m.due_date) : "Chưa xác định hạn"} · {MILESTONE_LABEL[m.status] ?? m.status}</span></li>)}</ul>
            ) : <p className="text-muted">Chưa có mốc từ hợp đồng.</p>}
          </section>

          <section>
            <H icon={<CheckCircle2 className="h-4 w-4 text-primary" />}>Checklist</H>
            <ul className="divide-y divide-border">{d.checklist.map((c) => <ChecklistRow key={c.key} orderId={d.order.id} item={c} canEdit={d.permissions.can_execute} onSaved={reload} />)}</ul>
          </section>

          <section>
            <H>Biên bản nghiệm thu</H>
            <p className="flex items-center gap-2 text-navy">{d.minutes.done ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden /> : <XCircle className="h-4 w-4 text-muted" aria-hidden />}{d.minutes.done ? `Đã có: ${d.minutes.evidence_ref ?? ""}${d.minutes.done_at ? ` (${dmy(d.minutes.done_at)})` : ""}` : "Chưa có biên bản"}</p>
          </section>

          <section>
            <H icon={<KeyRound className="h-4 w-4 text-primary" />}>Cổng khách</H>
            <PortalAccessPanel orderId={d.order.id} />
          </section>

          {d.support_requests.length ? (
            <section>
              <H>Yêu cầu hỗ trợ từ khách</H>
              <ul className="divide-y divide-border">{d.support_requests.map((x) => <li key={x.id} className="py-2"><p className="font-semibold text-navy">{x.subject}</p><p className="whitespace-pre-line text-muted">{x.body}</p><p className="text-xs text-muted">{x.customer_contact} · <TimeText iso={x.created_at} /> · {x.status === "open" ? "Chờ phản hồi" : x.status}</p></li>)}</ul>
            </section>
          ) : null}

          <RiskConfirm open={confirm} onClose={() => setConfirm(false)} loading={create.pending} onConfirm={submit} title={d.next.will_execute ? "Gửi bàn giao tới hệ thống đích" : "Đề nghị bàn giao"} confirmLabel={d.next.will_execute ? "Gửi" : "Lập yêu cầu"}
            items={[{ label: "Đơn · phiên bản", value: `${d.order.code} v${d.order.version}` }, { label: "Hệ thống đích", value: target === "lms" ? "LMS (quyền học, mô phỏng)" : "Vận hành (mô phỏng)" }, { label: "Người nhận", value: `${d.recipient.name ?? "chưa có"}${d.recipient.org ? ` · ${d.recipient.org}` : ""}` }, { label: "Quyền lợi", value: d.entitlements.map((e) => e.name).join("; ") }, { label: "Cổng bàn giao", value: `${d.gates.filter((g) => g.ok).length}/${d.gates.length} đạt` }]}
            note={<Notice tone="info">Máy chủ kiểm tra lại quyền và cổng ngay trước khi gửi. Gửi thành công chưa phải đã cấp quyền: chờ hệ thống đích xác nhận.</Notice>} />
        </div>
      )}
    </Drawer>
  );
}
