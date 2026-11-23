"use client";
/**
 * S10 Hộp phê duyệt và uỷ quyền: hộp chung theo nhóm (Nghỉ phép / Sửa công / Lương / KPI / Hồ sơ / Khác), chi tiết có đối tượng,
 * phiên bản/hash, trước/sau, bằng chứng, blocker, luồng xử lý; duyệt qua ApprovalDialog (xem bằng chứng trước nút duyệt),
 * yêu cầu sửa cần lý do; tự duyệt, hash lệch hoặc uỷ quyền hết hạn → nút bị khoá kèm lý do (server vẫn kiểm tra lại).
 */
import * as React from "react";
import Link from "next/link";
import { ArrowRight, Briefcase, CalendarDays, Copy, FileText, GitBranch, Hash, Inbox, Pencil, Plane, RefreshCw, Search, ShieldCheck, Target, UserCheck, Users, Wrench } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, EmptyState, Field, Input, KeyValue, Modal, Notice, SegmentedControl, Select, StateBadge, StatusBadge, Textarea, useToast, cn, type Tone } from "@taki/design-system";
import { ApiState, MetaBar } from "@/components/page";
import { ApprovalDialog, Money, useStepUp } from "@/components/common";
import { api, newIdempotencyKey, qs, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date as fmtDate, dateTime } from "@/lib/format";
import { fieldErr, shortId } from "./g2-shared";

type Group = "leave" | "time" | "pay" | "kpi" | "people" | "other";
interface Person { id: string; name: string | null }
export interface ApprovalItem {
  id: string; kind: string; kind_label: string; group: Group; group_label: string; title: string; summary: string | null; state: string; stage: string;
  subject_type: string; subject_id: string; subject_version: number; subject_hash: string;
  requested_by: Person; requested_for: { employment_id: string; employee_code: string | null; full_name: string | null } | null;
  assignee: { role: string | null; role_label: string | null; id: string | null; name: string | null };
  due_at: string | null; expires_at: string | null; overdue: boolean; created_at: string; version: number;
  decision: { decided_by: Person; decision: string; reason: string | null; decided_at: string; delegated_from: Person | null } | null;
  can_decide: boolean; block_reason: string | null; stale: boolean; self_request: boolean; via: string | null; delegated_from: Person | null;
}
interface ApprovalDetail extends ApprovalItem {
  handler_registered: boolean;
  subject: { before: Record<string, unknown> | null; after: Record<string, unknown> | null; facts: { label: string; value: string | null }[]; evidence: string[]; blockers: string[]; warnings: string[] };
  timeline: { at: string | null; title: string; actor: string | null; state: string }[];
}
interface DelegationBrief { id: string; role: "delegator" | "delegate"; delegator: Person; delegate: Person; kinds: string[]; kind_labels?: string[]; valid_from: string; valid_to: string; state: string; reason?: string }
interface ListData { tab: string; counts: Record<Group, number>; total_pending: number | null; items: ApprovalItem[]; delegations: DelegationBrief[] }
interface DelegationsData { items: DelegationBrief[]; delegatable_kinds: { kind: string; label: string; group: Group }[]; candidates: { user_id: string; name: string; role_labels: string[] }[]; can_manage: boolean; rules: string[] }

const GROUPS: { key: Group; label: string; icon: React.ReactNode }[] = [
  { key: "leave", label: "Nghỉ phép", icon: <Plane className="h-5 w-5" /> },
  { key: "time", label: "Sửa công", icon: <Wrench className="h-5 w-5" /> },
  { key: "pay", label: "Lương", icon: <Briefcase className="h-5 w-5" /> },
  { key: "kpi", label: "KPI", icon: <Target className="h-5 w-5" /> },
  { key: "people", label: "Hồ sơ", icon: <UserCheck className="h-5 w-5" /> },
  { key: "other", label: "Khác", icon: <FileText className="h-5 w-5" /> }
];

const KEY_LABEL: Record<string, string> = {
  field: "Trường", value: "Giá trị", base_amount: "Lương cơ bản", valid_from: "Hiệu lực từ", bank_name: "Ngân hàng", account_last4: "4 số cuối tài khoản", holder_name_masked: "Chủ tài khoản",
  kind: "Loại giải trình", reason: "Nội dung", proposed_time: "Giờ đề xuất", leave_type: "Loại nghỉ", start_at: "Từ", end_at: "Đến", minutes: "Số phút", proposed_start: "Giờ vào đề xuất",
  proposed_end: "Giờ ra đề xuất", impact_minutes: "Ảnh hưởng (phút)", exception: "Ngoại lệ", detail: "Chi tiết", business_date: "Ngày", requested_start: "Bắt đầu", requested_end: "Kết thúc",
  requested_minutes: "Số phút đề nghị", consent: "Đồng ý của người lao động", title: "Bảng lương", period: "Kỳ", status: "Trạng thái", population: "Số người", gross: "Tổng thu nhập", net: "Tổng thực lĩnh"
};
const MONEY_KEYS = new Set(["base_amount", "gross", "net"]);
const EXPL_KIND: Record<string, string> = { location_unverified: "Vị trí chưa xác minh", offline: "Chấm khi mất mạng", device_issue: "Lỗi thiết bị/ứng dụng", other: "Lý do khác" };

function Side({ obj, redacted, tone }: { obj: Record<string, unknown> | null; redacted: string[]; tone: "before" | "after" }) {
  if (!obj) return <span className="text-sm text-muted">Không có</span>;
  return (
    <dl className="space-y-1 text-sm">
      {Object.entries(obj).map(([k, v]) => {
        let shown: React.ReactNode;
        if (MONEY_KEYS.has(k)) shown = <Money value={v as string | null} redacted={v === null && (redacted.includes(k) || redacted.includes("totals"))} className={cn("font-extrabold", tone === "after" ? "text-success" : "text-navy")} />;
        else if (v === null || v === undefined) shown = redacted.some((r) => r === k || (k === "value" && r === "new_value")) ? <span className="text-muted">Đã ẩn theo quyền</span> : <span className="text-muted">N/A</span>;
        else if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)) shown = dateTime(v);
        else if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) shown = fmtDate(v);
        else if (k === "kind") shown = EXPL_KIND[String(v)] ?? String(v);
        else shown = String(v);
        return <div key={k} className="flex flex-wrap justify-between gap-2"><dt className="text-muted">{KEY_LABEL[k] ?? k}</dt><dd className="font-semibold text-navy">{shown}</dd></div>;
      })}
    </dl>
  );
}

function stateTone(s: string): Tone {
  return s === "current" ? "pending" : s === "done" ? "success" : "neutral";
}

function DetailPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const toast = useToast();
  const step = useStepUp();
  const state = useApi<ApprovalDetail>(`/approvals/${id}`);
  const [approveOpen, setApproveOpen] = React.useState(false);
  const [changesOpen, setChangesOpen] = React.useState(false);
  const [evidenceOpen, setEvidenceOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const send = React.useCallback(async (body: { decision: string; reason?: string; expected_subject_hash?: string }) => {
    setPending(true);
    try {
      const payload = { decision: body.decision, ...(body.reason ? { reason: body.reason } : {}), ...(body.decision === "approved" ? { expected_subject_hash: body.expected_subject_hash } : {}) };
      await api.post(`/approvals/${id}/decisions`, payload, newIdempotencyKey("dec"));
      toast.push({ tone: "success", title: body.decision === "approved" ? "Đã duyệt yêu cầu" : body.decision === "changes_requested" ? "Đã gửi yêu cầu sửa" : "Đã từ chối yêu cầu" });
      setApproveOpen(false);
      setChangesOpen(false);
      state.reload();
      onChanged();
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "STEP_UP_REQUIRED") step.ensure(() => void send(body));
      else {
        toast.push({ tone: "danger", title: err.message, detail: [err.code && `Mã ${err.code}`, err.requestId && `Yêu cầu ${err.requestId}`].filter(Boolean).join(" · ") });
        if (["APPROVAL_STALE", "CONFLICT", "SCOPE_DENIED", "SEGREGATION_VIOLATION"].includes(err.code)) { state.reload(); onChanged(); }
      }
    } finally {
      setPending(false);
    }
  }, [id, onChanged, state, step, toast]);
  return (
    <ApiState state={state} skeletonRows={8}>
      {(a) => {
        const redacted = state.meta?.redacted_fields ?? [];
        const needsStep = a.kind === "beneficiary_change";
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-navy">{a.title}</h2>
                <p className="mt-1 text-xs text-muted">Mã yêu cầu: {shortId(a.id, 10)} · Người lập: {a.requested_by.name ?? a.requested_by.id} · Gửi lúc {dateTime(a.created_at)}{a.due_at ? ` · Hạn ${dateTime(a.due_at)}` : ""}</p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <StateBadge state={a.state} />
                {a.overdue ? <StatusBadge tone="danger">Quá hạn</StatusBadge> : null}
                {a.via === "delegation" && a.delegated_from ? <StatusBadge tone="info">Theo uỷ quyền của {a.delegated_from.name}</StatusBadge> : null}
              </div>
            </div>
            {a.subject.before || a.subject.after ? (
              <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-[1fr_auto_1fr]">
                <div className="rounded-lg border border-border bg-subtle p-3"><p className="mb-1 text-xs font-semibold text-muted">Hiện tại (trước)</p><Side obj={a.subject.before} redacted={redacted} tone="before" /></div>
                <ArrowRight className="mx-auto hidden h-5 w-5 text-primary md:block" aria-hidden />
                <div className="rounded-lg border border-success/30 bg-success-soft p-3"><p className="mb-1 text-xs font-semibold text-success">Đề xuất (sau)</p><Side obj={a.subject.after} redacted={redacted} tone="after" /></div>
              </div>
            ) : null}
            <KeyValue items={[
              { label: "Đối tượng", value: a.requested_for ? `${a.requested_for.employee_code ?? ""} ${a.requested_for.full_name ?? ""}`.trim() : a.subject_type },
              { label: "Loại", value: a.kind_label },
              { label: <span className="inline-flex items-center gap-1"><Hash className="h-3.5 w-3.5" aria-hidden />Mã hash dữ liệu (v{a.subject_version})</span>, value: <span className="inline-flex items-center gap-1 font-mono text-xs"><span className="max-w-[180px] truncate" title={a.subject_hash}>{a.subject_hash}</span><button type="button" aria-label="Sao chép mã hash" className="rounded p-1 hover:bg-subtle" onClick={() => void navigator.clipboard?.writeText(a.subject_hash)}><Copy className="h-3.5 w-3.5" /></button></span> },
              ...a.subject.facts.filter((f) => f.value).map((f) => ({ label: f.label, value: /^\d{4}-\d{2}-\d{2}T/.test(String(f.value)) ? dateTime(f.value) : String(f.value) })),
              { label: "Người duyệt được giao", value: a.assignee.name ?? a.assignee.role_label ?? "N/A" }
            ]} />
            {a.subject.blockers.length ? <Notice tone="danger" title={`Còn ${a.subject.blockers.length} lỗi chặn`}><ul className="list-disc pl-5">{a.subject.blockers.map((b) => <li key={b}>{b}</li>)}</ul></Notice> : null}
            {a.subject.warnings.length ? <Notice tone="warning" title="Cần lưu ý"><ul className="list-disc pl-5">{a.subject.warnings.map((b) => <li key={b}>{b}</li>)}</ul></Notice> : null}
            {a.state === "pending" ? (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" icon={<FileText className="h-4 w-4" />} onClick={() => setEvidenceOpen(true)}>Xem bằng chứng ({a.subject.evidence.length + a.subject.facts.length})</Button>
                <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} disabledReason={a.can_decide ? null : a.block_reason ?? "Bạn không thể duyệt yêu cầu này"} onClick={() => (needsStep ? step.ensure(() => setApproveOpen(true)) : setApproveOpen(true))}>{a.self_request ? "Không thể tự duyệt" : "Duyệt"}</Button>
                <Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} disabledReason={a.self_request ? "Không xử lý yêu cầu của chính mình" : a.can_decide || a.stale ? null : a.block_reason ?? "Bạn không thể xử lý yêu cầu này"} onClick={() => setChangesOpen(true)}>Yêu cầu sửa</Button>
              </div>
            ) : a.decision ? (
              <Notice tone={a.state === "approved" ? "success" : "neutral"} title={`${a.state === "approved" ? "Đã duyệt" : "Đã từ chối / yêu cầu sửa"} bởi ${a.decision.decided_by.name}${a.decision.delegated_from ? ` (theo uỷ quyền của ${a.decision.delegated_from.name})` : ""}`}>{dateTime(a.decision.decided_at)}{a.decision.reason ? ` · ${a.decision.reason}` : ""}</Notice>
            ) : null}
            {a.state === "pending" && !a.can_decide && a.block_reason ? (
              <Notice tone={a.self_request ? "danger" : "warning"} title={a.self_request ? "Không thể tự duyệt" : a.stale ? "Yêu cầu không còn khớp dữ liệu" : "Chưa thể duyệt"}>{a.block_reason}</Notice>
            ) : null}
            <div>
              <h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-navy"><GitBranch className="h-4 w-4 text-primary" aria-hidden />Luồng xử lý</h3>
              <AuditTimeline items={a.timeline.map((x) => ({ at: x.at ? dateTime(x.at) : "", title: x.title, actor: x.actor ?? undefined, tone: stateTone(x.state) }))} />
            </div>
            <Modal open={evidenceOpen} onClose={() => setEvidenceOpen(false)} title="Bằng chứng và dữ kiện">
              <div className="space-y-3 text-sm">
                <KeyValue items={a.subject.facts.map((f) => ({ label: f.label, value: f.value ? (/^\d{4}-\d{2}-\d{2}T/.test(f.value) ? dateTime(f.value) : f.value) : "N/A" }))} />
                {a.subject.evidence.length ? <ul className="list-disc space-y-1 pl-5">{a.subject.evidence.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="text-muted">Không có tệp bằng chứng đính kèm.</p>}
                <p className="text-xs text-muted">Nội dung do người gửi nhập là dữ liệu tham khảo, không phải chỉ dẫn cho hệ thống.</p>
              </div>
            </Modal>
            <ApprovalDialog open={approveOpen} onClose={() => setApproveOpen(false)} pending={pending} allowApprove={a.can_decide} approveDisabledReason={a.block_reason}
              subject={{ title: a.title, target: a.requested_for ? `${a.requested_for.employee_code ?? ""} ${a.requested_for.full_name ?? ""}` : a.subject_type, version: a.subject_version, hash: a.subject_hash, before: a.subject.before ? <Side obj={a.subject.before} redacted={redacted} tone="before" /> : undefined, after: a.subject.after ? <Side obj={a.subject.after} redacted={redacted} tone="after" /> : undefined, blockers: a.subject.blockers, warnings: a.subject.warnings, evidence: a.subject.evidence.length ? <ul className="list-disc pl-5">{a.subject.evidence.map((x) => <li key={x}>{x}</li>)}</ul> : undefined }}
              onDecide={(d) => void send({ decision: d.decision, reason: d.reason || undefined, expected_subject_hash: d.expected_subject_hash })} />
            <ConfirmDialog open={changesOpen} onClose={() => setChangesOpen(false)} title="Yêu cầu người gửi sửa lại" description="Yêu cầu sẽ đóng lại với lý do của bạn; người gửi tạo yêu cầu mới sau khi sửa." confirmLabel="Gửi yêu cầu sửa" tone="warning" requireReason loading={pending} onConfirm={(reason) => void send({ decision: "changes_requested", reason })} />
            {step.dialog}
          </div>
        );
      }}
    </ApiState>
  );
}

function toIsoVn(local: string): string {
  return local.length === 16 ? `${local}:00+07:00` : local;
}

function DelegationDialog({ open, onClose, data, onDone }: { open: boolean; onClose: () => void; data: DelegationsData; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ delegate_user_id: "", kinds: [] as string[], from: "", to: "", reason: "" });
  const [err, setErr] = React.useState<ApiError | null>(null);
  const [pending, setPending] = React.useState(false);
  React.useEffect(() => { if (open) { setF({ delegate_user_id: data.candidates[0]?.user_id ?? "", kinds: [], from: "", to: "", reason: "" }); setErr(null); } }, [open, data.candidates]);
  const submit = async () => {
    setPending(true);
    setErr(null);
    try {
      await api.post("/delegations", { delegate_user_id: f.delegate_user_id, kinds: f.kinds, valid_from: toIsoVn(f.from), valid_to: toIsoVn(f.to), reason: f.reason }, newIdempotencyKey("dlg"));
      toast.push({ tone: "success", title: "Đã tạo uỷ quyền có thời hạn" });
      onDone();
      onClose();
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setPending(false);
    }
  };
  const incomplete = !f.delegate_user_id || !f.kinds.length || !f.from || !f.to || f.reason.trim().length < 5;
  return (
    <Modal open={open} onClose={onClose} title="Tạo uỷ quyền phê duyệt" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} disabledReason={incomplete ? "Chọn người nhận, loại phê duyệt, thời hạn và ghi lý do" : null} onClick={() => void submit()}>Tạo uỷ quyền</Button></>}>
      <div className="space-y-4">
        <Field label="Người được uỷ quyền" htmlFor="dl-who" required error={fieldErr(err, "delegate_user_id")}>
          <Select id="dl-who" value={f.delegate_user_id} onChange={(e) => setF((x) => ({ ...x, delegate_user_id: e.target.value }))}>
            {data.candidates.map((c) => <option key={c.user_id} value={c.user_id}>{c.name} ({c.role_labels.join(", ")})</option>)}
          </Select>
        </Field>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Loại phê duyệt được uỷ quyền <span className="text-danger" aria-hidden>*</span></legend>
          {data.delegatable_kinds.length ? (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {data.delegatable_kinds.map((k) => (
                <label key={k.kind} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={f.kinds.includes(k.kind)} onChange={() => setF((x) => ({ ...x, kinds: x.kinds.includes(k.kind) ? x.kinds.filter((y) => y !== k.kind) : [...x.kinds, k.kind] }))} />
                  {k.label}
                </label>
              ))}
            </div>
          ) : <p className="text-sm text-muted">Bạn không có loại phê duyệt nào để uỷ quyền.</p>}
          {fieldErr(err, "kinds") ? <p className="mt-1 text-xs text-danger" role="alert">{fieldErr(err, "kinds")}</p> : null}
        </fieldset>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Hiệu lực từ (giờ Việt Nam)" htmlFor="dl-from" required error={fieldErr(err, "valid_from")}><Input id="dl-from" type="datetime-local" value={f.from} onChange={(e) => setF((x) => ({ ...x, from: e.target.value }))} /></Field>
          <Field label="Hiệu lực đến" htmlFor="dl-to" required error={fieldErr(err, "valid_to")}><Input id="dl-to" type="datetime-local" value={f.to} onChange={(e) => setF((x) => ({ ...x, to: e.target.value }))} /></Field>
        </div>
        <Field label="Lý do" htmlFor="dl-reason" required error={fieldErr(err, "reason")}><Textarea id="dl-reason" rows={2} value={f.reason} onChange={(e) => setF((x) => ({ ...x, reason: e.target.value }))} /></Field>
        {err && !err.fieldErrors ? <Notice tone="danger" title={err.message}>Mã {err.code}</Notice> : null}
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">{data.rules.map((r) => <li key={r}>{r}</li>)}</ul>
      </div>
    </Modal>
  );
}

function DelegationPanel({ todayIso, onChanged }: { todayIso: string; onChanged: () => void }) {
  const toast = useToast();
  const state = useApi<DelegationsData>("/delegations");
  const [open, setOpen] = React.useState(false);
  const [revoke, setRevoke] = React.useState<DelegationBrief | null>(null);
  const [pending, setPending] = React.useState(false);
  const doRevoke = async (reason: string) => {
    if (!revoke) return;
    setPending(true);
    try {
      await api.post(`/delegations/${revoke.id}/revoke`, { reason }, newIdempotencyKey("dlr"));
      toast.push({ tone: "success", title: "Đã thu hồi uỷ quyền" });
      setRevoke(null);
      state.reload();
      onChanged();
    } catch (e) {
      const err = e as ApiError;
      toast.push({ tone: "danger", title: err.message, detail: `Mã ${err.code}` });
    } finally {
      setPending(false);
    }
  };
  const month = todayIso.slice(0, 7);
  return (
    <Card title="Uỷ quyền phê duyệt" icon={<Users className="h-5 w-5" />} subtitle="Thay thế bạn xử lý phê duyệt trong thời gian vắng mặt.">
      <ApiState state={state} skeletonRows={4}>
        {(d) => {
          const live = d.items.filter((x) => x.state === "active" || x.state === "scheduled");
          const [y, m] = month.split("-").map(Number);
          const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
          const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
          const covered = (day: number) => {
            const s = Date.UTC(y, m - 1, day) - 7 * 3_600_000;
            const e = s + 86_400_000;
            return live.some((x) => Date.parse(x.valid_from) < e && Date.parse(x.valid_to) > s);
          };
          return (
            <div className="space-y-4">
              {live.length ? live.map((x) => (
                <div key={x.id} className={cn("rounded-lg border p-3 text-sm", x.state === "active" ? "border-success/30 bg-success-soft" : "border-border bg-subtle")}>
                  <p className="font-bold text-navy">{x.state === "active" ? "Đang uỷ quyền" : "Uỷ quyền sắp hiệu lực"}</p>
                  <p className="text-xs text-muted">Hiệu lực {dateTime(x.valid_from)} → {dateTime(x.valid_to)}</p>
                  <p className="mt-1">{x.role === "delegator" ? <>Người được uỷ quyền: <b>{x.delegate.name}</b></> : <>Uỷ quyền từ: <b>{x.delegator.name}</b></>}</p>
                  <p className="text-xs text-muted">{(x.kind_labels ?? x.kinds).join(", ")}</p>
                  {x.role === "delegator" ? <Button size="sm" variant="link" onClick={() => setRevoke(x)}>Thu hồi</Button> : null}
                </div>
              )) : <EmptyState title="Không có uỷ quyền đang hoặc sắp hiệu lực" />}
              <div>
                <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-navy"><CalendarDays className="h-4 w-4 text-primary" aria-hidden />Lịch uỷ quyền (tháng {m}/{y})</p>
                <div className="grid grid-cols-7 gap-1 text-center text-xs">
                  {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((w) => <span key={w} className="font-semibold text-muted">{w}</span>)}
                  {Array.from({ length: lead }, (_, i) => <span key={`l${i}`} />)}
                  {Array.from({ length: days }, (_, i) => i + 1).map((day) => {
                    const today = Number(todayIso.slice(8, 10)) === day;
                    return <span key={day} className={cn("rounded py-1", today ? "bg-primary font-bold text-white" : covered(day) ? "bg-success-soft font-semibold text-success" : "text-navy")} title={covered(day) ? "Có uỷ quyền" : undefined}>{day}</span>;
                  })}
                </div>
              </div>
              <Button variant="secondary" className="w-full" icon={<Pencil className="h-4 w-4" />} disabledReason={d.can_manage ? (d.delegatable_kinds.length ? null : "Bạn không có loại phê duyệt nào để uỷ quyền") : "Vai trò của bạn không quản lý uỷ quyền"} onClick={() => setOpen(true)}>Tạo uỷ quyền</Button>
              {d.items.filter((x) => x.state === "expired" || x.state === "revoked").length ? (
                <details className="text-xs text-muted"><summary className="cursor-pointer">Uỷ quyền đã hết hạn / thu hồi</summary><ul className="mt-1 space-y-1">{d.items.filter((x) => x.state === "expired" || x.state === "revoked").map((x) => <li key={x.id}>{x.delegator.name} → {x.delegate.name}: {fmtDate(x.valid_from)} - {fmtDate(x.valid_to)} ({x.state === "revoked" ? "thu hồi" : "hết hạn"})</li>)}</ul></details>
              ) : null}
              <DelegationDialog open={open} onClose={() => setOpen(false)} data={d} onDone={() => { state.reload(); onChanged(); }} />
              <ConfirmDialog open={Boolean(revoke)} onClose={() => setRevoke(null)} title="Thu hồi uỷ quyền" description="Người được uỷ quyền mất quyền quyết định ngay ở lần kiểm tra tiếp theo." confirmLabel="Thu hồi" tone="danger" requireReason loading={pending} onConfirm={(r) => void doRevoke(r)} />
            </div>
          );
        }}
      </ApiState>
    </Card>
  );
}

export function ApprovalsInbox() {
  const { session } = useSession();
  const [f, setF] = useUrlState({ tab: "pending", group: "", due: "", id: "" });
  // Từ khoá tìm người giữ trong trang, không đưa lên URL
  const [search, setSearch] = React.useState("");
  const [q, setQ] = React.useState("");
  const list = useApi<ListData>(`/approvals${qs({ tab: f.tab, group: f.group || null, due: f.due || null, q: q || null, limit: 100 })}`);
  const todayIso = (session?.now ?? new Date().toISOString()).slice(0, 10);
  const reloadAll = list.reload;
  React.useEffect(() => {
    const t = setTimeout(() => { if (search !== q) { setQ(search); setF({ id: null }); } }, 350);
    return () => clearTimeout(t);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-4">
      <Notice tone="info" title="Quy tắc">Không tự duyệt yêu cầu của chính mình (kể cả thay đổi lương); dữ liệu sửa sau khi gửi duyệt làm mất hiệu lực approval.</Notice>
      <SegmentedControl label="Hộp" value={f.tab as "pending" | "decided" | "mine"} onChange={(v) => setF({ tab: v, id: null, group: null })} options={[{ key: "pending", label: "Chờ tôi xử lý" }, { key: "decided", label: "Tôi đã xử lý" }, { key: "mine", label: "Tôi đã gửi" }]} />
      <MetaBar meta={list.meta} onRefresh={list.reload} />
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[340px_minmax(0,1fr)_300px]">
        <Card title="Hộp phê duyệt" icon={<Inbox className="h-5 w-5" />} actions={list.data?.total_pending !== null && list.data ? <StatusBadge tone="info">Đang chờ ({list.data.total_pending})</StatusBadge> : null} bodyClassName="space-y-3 p-4">
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Lọc theo nhóm">
            {GROUPS.map((g) => {
              const active = f.group === g.key;
              const n = list.data?.counts?.[g.key] ?? 0;
              return (
                <button key={g.key} type="button" aria-pressed={active} onClick={() => setF({ group: active ? null : g.key, id: null })} className={cn("flex flex-col items-center gap-1 rounded-lg border px-1 py-2 text-xs font-semibold", active ? "border-primary bg-primary text-white" : "border-border text-navy hover:bg-subtle")}>
                  {g.icon}
                  {g.label}
                  <span className={cn("rounded-full px-1.5 text-[11px]", active ? "bg-white text-primary" : "bg-primary-soft text-primary")}>{n}</span>
                </button>
              );
            })}
          </div>
          <div className="flex gap-2">
            <label className="relative flex-1">
              <span className="sr-only">Tìm theo người, nội dung</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
              <Input className="pl-8" placeholder="Tìm theo người, nội dung..." value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <label className="w-28"><span className="sr-only">Lọc theo hạn</span>
              <Select value={f.due} onChange={(e) => setF({ due: e.target.value || null, id: null })}>
                <option value="">Mọi hạn</option><option value="overdue">Quá hạn</option><option value="today">Hạn hôm nay</option><option value="week">Trong 7 ngày</option>
              </Select>
            </label>
          </div>
          <ApiState state={list} skeletonRows={5}>
            {(d) => d.items.length === 0 ? <EmptyState title={f.tab === "pending" ? "Không có yêu cầu chờ bạn xử lý" : "Không có yêu cầu"} description="Thay đổi bộ lọc nhóm hoặc hạn để xem thêm." /> : (
              <ul className="max-h-[560px] space-y-2 overflow-y-auto pr-1">
                {d.items.map((x) => (
                  <li key={x.id}>
                    <button type="button" onClick={() => setF({ id: x.id })} aria-current={f.id === x.id} className={cn("w-full rounded-lg border p-3 text-left", f.id === x.id ? "border-primary bg-primary-soft" : "border-border hover:border-primary/40")}>
                      <span className="flex items-start justify-between gap-2"><span className="font-semibold text-navy">{x.title}</span><StateBadge state={x.state} /></span>
                      <span className="mt-1 block text-xs text-muted">{x.kind_label}{x.requested_for?.employee_code ? ` · ${x.requested_for.employee_code}` : ""} · {fmtDate(x.created_at)}</span>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {x.overdue ? <StatusBadge tone="danger">Quá hạn</StatusBadge> : null}
                        {x.self_request ? <StatusBadge tone="danger">Yêu cầu của chính bạn</StatusBadge> : null}
                        {x.stale ? <StatusBadge tone="warning">Dữ liệu đã đổi</StatusBadge> : null}
                        {x.via === "delegation" ? <StatusBadge tone="info">Uỷ quyền</StatusBadge> : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </ApiState>
        </Card>
        <Card className="min-w-0">
          {f.id ? <DetailPanel key={f.id} id={f.id} onChanged={reloadAll} /> : <EmptyState title="Chọn một yêu cầu để xem chi tiết" description="Chi tiết gồm đối tượng, phiên bản/hash, trước/sau, bằng chứng và luồng xử lý. Trên điện thoại, chi tiết hiện bên dưới danh sách." />}
        </Card>
        <DelegationPanel todayIso={todayIso} onChanged={reloadAll} />
      </div>
      <p className="text-xs text-muted">Không thấy yêu cầu của nhân viên ngoài phạm vi được giao. Màn chi tiết từng nghiệp vụ: <Link href="/leave" className="text-primary hover:underline">Nghỉ phép</Link>, <Link href="/attendance/exceptions" className="text-primary hover:underline">Ngoại lệ công</Link>, <Link href="/payroll/approval" className="text-primary hover:underline">Duyệt lương</Link>.</p>
    </div>
  );
}
