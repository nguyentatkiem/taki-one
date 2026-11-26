"use client";
/**
 * S08 Nghỉ việc và bàn giao: hồ sơ, tiến trình, bàn giao theo người nhận, thu hồi quyền theo trạng thái nhà cung cấp,
 * tài sản, khoản quyết toán (khoản xác định tách khoản tranh chấp), xem trước quyết toán bằng engine (chỉ khi có quyền lương),
 * đề xuất kỳ cuối cho người duyệt cuối, kế hoạch lưu trữ dữ liệu.
 */
import * as React from "react";
import { Archive, Briefcase, CalendarDays, Check, CircleAlert, ClipboardCheck, FileText, FolderOpen, KeyRound, Laptop, Plus, RefreshCcw, Trash2, TriangleAlert, Wallet } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog, Money } from "@/components/common";
import { EmployeeSelect, FormError, G1Badge, Redacted, Steps, d, useFieldErrors } from "./g1-shared";

interface Step { key: string; label: string; status: string; at: string | null }
interface Summary { id: string; employment_id: string; employee: { employee_code: string; full_name: string; status: string; unit_name: string | null; position_title: string | null } | null; reason_label: string; reason_note: string | null; notice_date: string; last_work_date: string; exit_date: string; days_to_last: number; status: string; progress: { done: number; total: number }; disputed_count: number; steps: Step[]; approval: { id: string; state: string; subject_hash: string; requested_by: string; requested_by_name: string | null } | null; version: number }
interface Task { id: string; kind: string; title: string; scope_note: string | null; owner_name: string | null; receiver: { employment_id: string; employee_code?: string; full_name?: string } | null; status: string; provider_state: string; provider_checked_at: string | null; due_date: string; completed_at: string | null; completed_by_name: string | null; note: string | null; overdue: boolean; version: number; can_edit: boolean }
interface Item { id: string; kind: string; label: string; amount: string | null; amount_redacted: boolean; direction: string; determination: string; status: string; note: string | null; version: number }
interface Detail extends Summary { tasks: Task[]; settlement_items: Item[]; retention: { rule_id: string; plan: { key: string; label: string; detail: string; action: string; until: string | null }[] }; blockers: string[]; hold_policy: string; final_run_id: string | null }
interface Preview { label: string; period: string; payment_date: string; time_source: string; assumptions: string[]; rule_pack: { id: string; verified: boolean }; totals: { gross: string; insurance_employee: string; pit: string; net: string }; lines: { code: string; label: string; category: string; amount: string }[]; determined_items: Item[]; disputed_items: Item[]; settlement: { engine_net: string; determined_payable: string; determined_deduction: string; payable_determined: string | null; payable_reason_null: string | null; disputed_total: string }; blockers: string[]; hold_policy: string }

const KIND_ICON: Record<string, React.ReactNode> = { handover: <Briefcase className="h-4 w-4" aria-hidden />, asset: <Laptop className="h-4 w-4" aria-hidden />, access: <KeyRound className="h-4 w-4" aria-hidden />, final_pay: <Wallet className="h-4 w-4" aria-hidden />, document: <FileText className="h-4 w-4" aria-hidden /> };
const ITEM_KIND: Record<string, string> = { salary: "Lương", allowance: "Phụ cấp", leave_payout: "Thanh toán phép", reimbursement: "Hoàn ứng", asset: "Tài sản", advance_recovery: "Thu hồi tạm ứng", other: "Khác" };

function TaskModal({ t, onClose, onDone }: { t: Task; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [status, setStatus] = React.useState(t.status);
  const [provider, setProvider] = React.useState(t.provider_state);
  const [receiver, setReceiver] = React.useState(t.receiver?.employment_id ?? "");
  const [note, setNote] = React.useState(t.note ?? "");
  const fe = useFieldErrors();
  const act = useAction(async (k) => api.patch<Detail>(`/offboarding-tasks/${t.id}`, { expected_version: t.version, status, ...(t.kind === "access" && provider !== t.provider_state ? { provider_state: provider } : {}), ...(t.kind === "handover" && receiver !== (t.receiver?.employment_id ?? "") ? { receiver_employment_id: receiver || null } : {}), note: note || null }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const statuses = ["todo", "in_progress", "done", ...(t.kind === "asset" ? ["disputed"] : []), "not_applicable"];
  return (
    <Modal open onClose={onClose} title={`Cập nhật: ${t.title}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã cập nhật" }); onDone(); onClose(); } }}>Lưu</Button></>}>
      <div className="grid grid-cols-1 gap-3">
        <Field label="Trạng thái" htmlFor="ot-st" error={fe.f("status")}><Select id="ot-st" value={status} onChange={(e) => setStatus(e.target.value)}>{statuses.map((s) => <option key={s} value={s}>{s === "todo" ? "Chưa làm" : s === "in_progress" ? "Đang xử lý" : s === "done" ? "Hoàn thành" : s === "disputed" ? "Tranh chấp" : "Không áp dụng"}</option>)}</Select></Field>
        {t.kind === "access" ? <Field label="Trạng thái nhà cung cấp" htmlFor="ot-pv" hint="Chỉ coi là đã thu hồi khi nhà cung cấp xác nhận, không phải khi đã gửi yêu cầu" error={fe.f("provider_state")}><Select id="ot-pv" value={provider} onChange={(e) => setProvider(e.target.value)}><option value="not_sent">Chưa gửi</option><option value="sent">Đã gửi, chờ xác nhận</option><option value="confirmed">Nhà cung cấp đã xác nhận</option><option value="failed">Thất bại</option></Select></Field> : null}
        {t.kind === "handover" ? <Field label="Người nhận bàn giao" htmlFor="ot-rc" error={fe.f("receiver_employment_id")}><EmployeeSelect id="ot-rc" value={receiver} onChange={setReceiver} placeholder="Chọn người nhận" filter={(e) => e.status !== "ended"} /></Field> : null}
        <Field label="Ghi nhận" htmlFor="ot-note"><Textarea id="ot-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <FormError error={fe.err} onReload={() => { onDone(); onClose(); }} />
      </div>
    </Modal>
  );
}

function ItemModal({ c, onClose, onDone }: { c: Detail; onClose: () => void; onDone: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const [f, setF] = React.useState<Record<string, string>>({ kind: can("offboarding.manage") ? "asset" : "reimbursement", direction: "deduction", determination: "disputed" });
  const fe = useFieldErrors();
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  const act = useAction(async (k) => api.post<Detail>(`/offboarding-cases/${c.id}/settlement-items`, { kind: f.kind, label: f.label ?? "", amount: f.amount ?? "", direction: f.direction, determination: f.determination, note: f.note || null, expected_version: c.version }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const kindAllowed = (k: string) => (k === "asset" ? can("offboarding.manage") : can("comp.propose"));
  return (
    <Modal open onClose={onClose} title="Thêm khoản quyết toán" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!kindAllowed(f.kind) ? (f.kind === "asset" ? "Khoản tài sản do HR ghi nhận" : "Khoản lương/quyền lợi cần quyền C&B") : !f.label || !f.amount ? "Nhập nội dung và số tiền" : f.determination === "disputed" && !(f.note ?? "").trim() ? "Ghi nội dung tranh chấp" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã thêm khoản" }); onDone(); onClose(); } }}>Thêm</Button></>}>
      <Notice tone="warning">Khoản tranh chấp được tách riêng, không khấu trừ vào lương khi chưa có kết luận; phần đã xác định vẫn chi theo kỳ.</Notice>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Loại khoản" htmlFor="it-kind"><Select id="it-kind" value={f.kind} onChange={(e) => set("kind", e.target.value)}>{Object.entries(ITEM_KIND).map(([k, v]) => <option key={k} value={k} disabled={!kindAllowed(k)}>{v}</option>)}</Select></Field>
        <Field label="Chiều" htmlFor="it-dir"><Select id="it-dir" value={f.direction} onChange={(e) => set("direction", e.target.value)}><option value="payable">Công ty phải trả</option><option value="deduction">Khấu trừ/thu hồi</option></Select></Field>
        <Field label="Nội dung" htmlFor="it-label" required error={fe.f("label")} className="sm:col-span-2"><Input id="it-label" value={f.label ?? ""} onChange={(e) => set("label", e.target.value)} /></Field>
        <Field label="Số tiền (VND)" htmlFor="it-amt" required error={fe.f("amount")}><Input id="it-amt" inputMode="numeric" value={f.amount ?? ""} onChange={(e) => set("amount", e.target.value.replace(/[^\d]/g, ""))} /></Field>
        <Field label="Tình trạng" htmlFor="it-det"><Select id="it-det" value={f.determination} onChange={(e) => set("determination", e.target.value)}><option value="determined">Đã xác định</option><option value="disputed">Đang tranh chấp</option></Select></Field>
        <Field label="Ghi chú" htmlFor="it-note" error={fe.f("note")} className="sm:col-span-2"><Textarea id="it-note" rows={2} value={f.note ?? ""} onChange={(e) => set("note", e.target.value)} /></Field>
      </div>
      <div className="mt-3"><FormError error={fe.err} onReload={() => { onDone(); onClose(); }} /></div>
    </Modal>
  );
}

function CreateCaseModal({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = React.useState<Record<string, string>>({ reason_kind: "resignation" });
  const fe = useFieldErrors();
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  const act = useAction(async (k) => api.post<Detail>("/offboarding-cases", { employment_id: f.employment_id, reason_kind: f.reason_kind, reason_note: f.reason_note || null, notice_date: f.notice_date, last_work_date: f.last_work_date }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open onClose={onClose} title="Mở hồ sơ nghỉ việc" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!f.employment_id || !f.notice_date || !f.last_work_date ? "Điền nhân sự, ngày nộp đơn và ngày làm cuối" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã mở hồ sơ nghỉ việc", detail: "Nhân sự chuyển sang trạng thái đang nghỉ việc" }); onDone(r.data.id); onClose(); } }}>Mở hồ sơ</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Nhân sự" htmlFor="oc-emp" required error={fe.f("employment_id")} className="sm:col-span-2"><EmployeeSelect id="oc-emp" value={f.employment_id ?? ""} onChange={(v) => set("employment_id", v)} filter={(e) => e.status === "active"} /></Field>
        <Field label="Lý do" htmlFor="oc-reason"><Select id="oc-reason" value={f.reason_kind} onChange={(e) => set("reason_kind", e.target.value)}><option value="resignation">Nghỉ theo nguyện vọng</option><option value="mutual">Thoả thuận chấm dứt</option><option value="contract_end">Hết hạn hợp đồng</option><option value="termination">Đơn phương chấm dứt</option><option value="other">Khác</option></Select></Field>
        <Field label="Ghi chú lý do" htmlFor="oc-note"><Input id="oc-note" value={f.reason_note ?? ""} onChange={(e) => set("reason_note", e.target.value)} /></Field>
        <Field label="Ngày nộp đơn" htmlFor="oc-notice" required error={fe.f("notice_date")}><Input id="oc-notice" type="date" value={f.notice_date ?? ""} onChange={(e) => set("notice_date", e.target.value)} /></Field>
        <Field label="Ngày làm việc cuối" htmlFor="oc-last" required error={fe.f("last_work_date")}><Input id="oc-last" type="date" value={f.last_work_date ?? ""} onChange={(e) => set("last_work_date", e.target.value)} /></Field>
        <div className="sm:col-span-2"><FormError error={fe.err} /></div>
      </div>
    </Modal>
  );
}

function PreviewPanel({ c }: { c: Detail }) {
  const { can } = useSession();
  const [p, setP] = React.useState<Preview | null>(null);
  const act = useAction(async (_k) => api.post<Preview>("/final-pay-previews", { case_id: c.id }));
  React.useEffect(() => { setP(null); }, [c.id, c.version]);
  if (!can("comp.read")) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted"><Redacted label="Số tiền lương và quyền lợi đã ẩn theo quyền (chỉ C&B/người duyệt xem)" /></p>
        <ItemsTable items={c.settlement_items.filter((i) => i.determination === "determined")} title="Khoản đã xác định" />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">Xem trước bằng engine lương xác định; không phải quyết toán chính thức.</p>
        <Button size="sm" icon={<RefreshCcw className="h-4 w-4" />} loading={act.pending} onClick={async () => { const r = await act.run(); if (r) setP(r.data); }}>{p ? "Tính lại" : "Xem trước quyết toán"}</Button>
      </div>
      {p ? (
        <>
          <Notice tone="warning" title={p.label}><ul className="list-disc pl-5 text-xs"><li>Kỳ {p.period}, ngày trả dự kiến {d(p.payment_date)}. {p.time_source}.</li>{p.assumptions.map((a) => <li key={a}>{a}</li>)}{!p.rule_pack.verified ? <li>Bộ quy tắc thuế/BH {p.rule_pack.id} chưa được xác minh: chỉ minh hoạ.</li> : null}</ul></Notice>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <caption className="sr-only">Khoản cần thanh toán</caption>
              <thead className="bg-table-head text-left"><tr><th className="px-3 py-2">Khoản mục</th><th className="px-3 py-2 text-right">Số tiền (VND)</th></tr></thead>
              <tbody>
                {p.lines.filter((l) => l.category === "earning" || l.category === "reimbursement").map((l, i) => <tr key={`${l.code}-${i}`} className="border-t border-border"><td className="px-3 py-1.5">{l.label}</td><td className="px-3 py-1.5 text-right tabular-nums"><Money value={l.amount} /></td></tr>)}
                <tr className="border-t border-border"><td className="px-3 py-1.5">BH người lao động</td><td className="px-3 py-1.5 text-right tabular-nums">-<Money value={p.totals.insurance_employee} /></td></tr>
                <tr className="border-t border-border"><td className="px-3 py-1.5">Thuế TNCN</td><td className="px-3 py-1.5 text-right tabular-nums">-<Money value={p.totals.pit} /></td></tr>
                <tr className="border-t border-border"><td className="px-3 py-1.5">Thực lĩnh theo engine</td><td className="px-3 py-1.5 text-right tabular-nums"><Money value={p.settlement.engine_net} /></td></tr>
                {p.determined_items.map((i) => <tr key={i.id} className="border-t border-border"><td className="px-3 py-1.5">{i.label} <span className="text-xs text-muted">(đã xác định)</span></td><td className="px-3 py-1.5 text-right tabular-nums">{i.direction === "deduction" ? "-" : "+"}<Money value={i.amount} /></td></tr>)}
                <tr className="border-t-2 border-primary bg-primary-soft font-bold"><td className="px-3 py-2">Tổng cần thanh toán (khoản xác định)</td><td className="px-3 py-2 text-right tabular-nums">{p.settlement.payable_determined === null ? <span className="text-danger">{p.settlement.payable_reason_null}</span> : <Money value={p.settlement.payable_determined} />}</td></tr>
              </tbody>
            </table>
          </div>
          {p.blockers.length ? <Notice tone="danger" title="Lỗi chặn">{p.blockers.join("; ")}</Notice> : null}
          <div className="rounded-lg border border-danger/30 bg-danger-soft/40 p-3">
            <p className="flex items-center gap-1.5 font-semibold text-danger"><CircleAlert className="h-4 w-4" aria-hidden />Tài sản/khoản đang tranh chấp (tách riêng, không khấu trừ)</p>
            {p.disputed_items.length ? <ItemsTable items={p.disputed_items} title="" /> : <p className="text-sm text-muted">Không có khoản tranh chấp</p>}
            <p className="mt-1 text-xs text-muted">Tổng tranh chấp: <Money value={p.settlement.disputed_total} />. {p.hold_policy}.</p>
          </div>
        </>
      ) : <ItemsTable items={c.settlement_items} title="Khoản đã ghi nhận" />}
    </div>
  );
}

function ItemsTable({ items, title, onResolve }: { items: Item[]; title: string; onResolve?: (i: Item) => void }) {
  if (!items.length) return <p className="text-sm text-muted">Chưa có khoản nào</p>;
  return (
    <div>
      {title ? <p className="mb-1 text-sm font-semibold text-navy">{title}</p> : null}
      <ul className="divide-y divide-border rounded-md border border-border bg-surface">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
            <span><span className="text-xs text-muted">{ITEM_KIND[i.kind] ?? i.kind} · </span>{i.label}{i.note ? <span className="block text-xs text-muted">{i.note}</span> : null}</span>
            <span className="flex items-center gap-2">
              <span className="tabular-nums">{i.amount_redacted ? <Redacted /> : <>{i.direction === "deduction" ? "-" : "+"}<Money value={i.amount} /></>}</span>
              <G1Badge state={i.status === "open" ? (i.determination === "disputed" ? "disputed" : "determined") : i.status} label={i.status === "open" && i.determination === "disputed" ? "Đang xử lý" : undefined} />
              {onResolve && i.determination === "disputed" && i.status === "open" ? <Button size="sm" variant="ghost" onClick={() => onResolve(i)}>Kết luận</Button> : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ResolveModal({ item, onClose, onDone }: { item: Item; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [outcome, setOutcome] = React.useState("withdrawn");
  const [note, setNote] = React.useState("");
  const fe = useFieldErrors();
  const act = useAction(async (k) => api.post(`/offboarding-settlement-items/${item.id}/resolve`, { outcome, note, expected_version: item.version }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open onClose={onClose} title={`Kết luận tranh chấp: ${item.label}`} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={note.trim().length < 5 ? "Ghi căn cứ kết luận tối thiểu 5 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã ghi kết luận" }); onDone(); onClose(); } }}>Ghi kết luận</Button></>}>
      <div className="grid grid-cols-1 gap-3">
        <Field label="Kết luận" htmlFor="rs-out"><Select id="rs-out" value={outcome} onChange={(e) => setOutcome(e.target.value)}><option value="withdrawn">Rút bỏ (không thu)</option><option value="determined">Xác định là khoản phải thu</option></Select></Field>
        <Field label="Căn cứ" htmlFor="rs-note" required error={fe.f("note")}><Textarea id="rs-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <FormError error={fe.err} />
      </div>
    </Modal>
  );
}

export function OffboardingScreen() {
  const { can, session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ case: "" });
  const list = useApi<Summary[]>("/offboarding-cases");
  const caseId = url.case || list.data?.find((c) => c.status === "in_progress")?.id || list.data?.[0]?.id || "";
  const det = useApi<Detail>(caseId ? `/offboarding-cases/${caseId}` : null);
  const [modal, setModal] = React.useState<"create" | "check" | "item" | "approve" | null>(null);
  const [task, setTask] = React.useState<Task | null>(null);
  const [resolve, setResolve] = React.useState<Item | null>(null);
  const submit = useAction(async (k, c: Detail) => api.post<Detail>(`/offboarding-cases/${c.id}/submit-final`, { expected_version: c.version }, k));
  const approve = useAction(async (k, c: Detail, b: { decision: string; reason: string; expected_subject_hash: string }) => api.post(`/offboarding-cases/${c.id}/approve`, b, k));
  const close = useAction(async (k, c: Detail) => api.post<Detail>(`/offboarding-cases/${c.id}/close`, { expected_version: c.version }, k));
  const reload = () => { list.reload(); det.reload(); };
  const c = det.data;
  const isApprover = Boolean(c?.approval?.state === "pending" && can("payroll.approve") && c.approval.requested_by !== session?.user.id);
  const finalReason = !c ? "Chọn hồ sơ" : c.status !== "in_progress" ? (c.status === "final_pay_pending" ? "Kỳ cuối đã được duyệt" : "Hồ sơ đã đóng") : c.approval?.state === "pending" ? "Đề xuất kỳ cuối đang chờ duyệt" : c.blockers.length ? c.blockers.join("; ") : !can("offboarding.manage") ? "Cần quyền quản lý nghỉ việc" : null;
  return (
    <div>
      <PageHeader title="Nghỉ việc và bàn giao" subtitle="Bàn giao công việc, thu hồi quyền, tài sản và chốt các khoản cần thanh toán."
        actions={<>
          <Button icon={<FolderOpen className="h-4 w-4" />} onClick={() => setModal("create")} disabledReason={can("offboarding.manage") ? null : "Cần quyền quản lý nghỉ việc"}>Mở hồ sơ</Button>
          <Button icon={<Check className="h-4 w-4" />} onClick={() => setModal("check")} disabledReason={c ? null : "Chọn hồ sơ"}>Kiểm tra bàn giao</Button>
          {isApprover ? <Button variant="primary" icon={<Wallet className="h-4 w-4" />} onClick={() => setModal("approve")}>Duyệt kỳ cuối</Button>
            : <Button variant="primary" icon={<Wallet className="h-4 w-4" />} loading={submit.pending} disabledReason={finalReason} onClick={async () => { if (!c) return; const r = await submit.run(c); if (r) toast.push({ tone: "success", title: "Đã gửi đề xuất kỳ cuối cho người duyệt cuối" }); reload(); }}>Đề xuất kỳ cuối</Button>}
        </>} />
      <ApiState state={list}>
        {(rows) => rows.length === 0 ? <EmptyState title="Chưa có hồ sơ nghỉ việc" description="Bấm Mở hồ sơ khi nhận đơn nghỉ việc." /> : (
          <div className="space-y-5">
            <Field label="Hồ sơ nghỉ việc" htmlFor="of-case" className="max-w-xl"><Select id="of-case" value={caseId} onChange={(e) => setUrl({ case: e.target.value })}>{rows.map((r) => <option key={r.id} value={r.id}>{r.employee?.employee_code} · {r.employee?.full_name} · làm cuối {d(r.last_work_date)} · {r.status === "in_progress" ? "đang bàn giao" : r.status === "final_pay_pending" ? "chờ quyết toán" : "đã đóng"}</option>)}</Select></Field>
            {caseId ? (
              <ApiState state={det}>
                {(x) => {
                  const st = (s: Step) => (s.status === "done" ? "done" as const : ["in_progress", "disputed"].includes(s.status) ? "current" as const : "todo" as const);
                  const access = x.tasks.find((t) => t.kind === "access");
                  const checks = [
                    { label: "Rà soát mức độ hoàn tất bàn giao công việc (tài liệu, đầu việc, khách hàng)", ok: x.tasks.filter((t) => t.kind === "handover").every((t) => t.status === "done") },
                    { label: "Rà soát và thu hồi toàn bộ tài khoản, quyền truy cập (có xác nhận nhà cung cấp)", ok: access?.status === "done" && access.provider_state === "confirmed" },
                    { label: "Đối chiếu tài sản đã thu hồi và xử lý tài sản đang tranh chấp", ok: x.tasks.filter((t) => t.kind === "asset").every((t) => t.status === "done") },
                    { label: "Kiểm tra, xác nhận các khoản thanh toán cuối kỳ", ok: x.status !== "in_progress" }
                  ];
                  return (
                    <div className="space-y-5">
                      <Card bodyClassName="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr_1fr]">
                        <div className="flex items-center gap-3"><span aria-hidden className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-xl font-extrabold text-primary">{x.employee?.full_name.split(" ").pop()?.[0]}</span><div><p className="text-sm text-muted">Hồ sơ nghỉ việc: <StatusBadge tone="info" icon={false}>{x.employee?.employee_code}</StatusBadge></p><p className="text-lg font-extrabold text-navy">{x.employee?.full_name}</p><p className="text-xs text-muted">{x.employee?.unit_name} · {x.employee?.position_title}</p></div></div>
                        <div><p className="flex items-center gap-1 text-xs text-muted"><CalendarDays className="h-3.5 w-3.5" aria-hidden />Ngày nộp đơn</p><p className="font-bold text-navy">{d(x.notice_date)}</p></div>
                        <div><p className="flex items-center gap-1 text-xs text-muted"><CalendarDays className="h-3.5 w-3.5" aria-hidden />Ngày làm việc cuối</p><p className="font-bold text-navy">{d(x.last_work_date)}</p>{x.days_to_last >= 0 ? <p className="text-xs text-muted">còn {x.days_to_last} ngày</p> : null}</div>
                        <div><p className="flex items-center gap-1 text-xs text-muted"><FileText className="h-3.5 w-3.5" aria-hidden />Lý do nghỉ việc</p><p className="font-bold text-navy">{x.reason_note ?? x.reason_label}</p></div>
                        <div><p className="text-xs text-muted">Trạng thái hồ sơ</p><G1Badge state={x.status} label={x.status === "in_progress" ? "Đang bàn giao" : undefined} /></div>
                      </Card>
                      <MetaBar meta={det.meta} onRefresh={reload} />
                      <Card title="Tiến trình nghỉ việc" icon={<ClipboardCheck className="h-5 w-5" />}><Steps steps={x.steps.map((s) => ({ key: s.key, label: s.label, sub: s.status === "done" ? (s.at ? d(s.at) : "Xong") : s.status === "disputed" ? "Có tranh chấp" : s.status === "in_progress" ? "Đang xử lý" : "Chờ xử lý", state: st(s) }))} /></Card>
                      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                        <Card title="Bàn giao và thu hồi" icon={<Briefcase className="h-5 w-5" />} className="min-w-0">
                          <div className="relative overflow-x-auto">
                            <table className="w-full text-sm">
                              <caption className="sr-only">Việc bàn giao và thu hồi</caption>
                              <thead className="bg-table-head text-left"><tr><th className="px-2 py-2">Hạng mục</th><th className="px-2 py-2">Nội dung / phạm vi</th><th className="px-2 py-2">Trạng thái</th><th className="px-2 py-2">Ghi nhận</th><th className="px-2 py-2"><span className="sr-only">Thao tác</span></th></tr></thead>
                              <tbody>
                                {x.tasks.map((t) => (
                                  <tr key={t.id} className="border-t border-border align-top">
                                    <td className="px-2 py-2 font-semibold text-navy"><span className="flex items-center gap-1.5">{KIND_ICON[t.kind]}{t.title}</span></td>
                                    <td className="px-2 py-2 text-xs text-muted">{t.scope_note}{t.receiver ? <span className="block">Người nhận: {t.receiver.employee_code} {t.receiver.full_name}</span> : null}</td>
                                    <td className="px-2 py-2"><G1Badge state={t.status} />{t.kind === "access" ? <span className="mt-1 block"><G1Badge state={t.provider_state} /></span> : null}</td>
                                    <td className="px-2 py-2 text-xs">{t.status === "done" ? `${d(t.completed_at)}${t.completed_by_name ? ` bởi ${t.completed_by_name}` : ""}` : `Dự kiến ${d(t.due_date)}`}{t.note ? <span className="block text-muted">{t.note}</span> : null}</td>
                                    <td className="px-2 py-2"><Button size="sm" onClick={() => setTask(t)} disabledReason={!t.can_edit ? "Chỉ người phụ trách hoặc HR" : !["in_progress", "final_pay_pending"].includes(x.status) ? "Hồ sơ đã đóng" : null}>Cập nhật</Button></td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </Card>
                        <Card title="Thanh toán và tài sản" icon={<Wallet className="h-5 w-5" />} actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setModal("item")} disabledReason={x.status !== "in_progress" ? "Chỉ thêm khi hồ sơ đang xử lý" : can("offboarding.manage") || can("comp.propose") ? null : "Cần quyền nghỉ việc hoặc C&B"}>Thêm khoản</Button>}>
                          <PreviewPanel c={x} />
                          <div className="mt-3"><ItemsTable items={x.settlement_items.filter((i) => i.determination === "disputed")} title="Tài sản/khoản đang tranh chấp" onResolve={(i) => setResolve(i)} /></div>
                        </Card>
                      </div>
                      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                        <Card title="Lưu trữ hồ sơ và dữ liệu" icon={<Archive className="h-5 w-5" />}>
                          <ul className="space-y-3">{x.retention.plan.map((p) => <li key={p.key} className="flex items-start justify-between gap-3 rounded-md border border-border p-3"><span className="flex gap-2">{p.action === "retain" ? <Archive className="mt-0.5 h-5 w-5 text-success" aria-hidden /> : <Trash2 className="mt-0.5 h-5 w-5 text-danger" aria-hidden />}<span><b className="text-navy">{p.label}</b><span className="block text-xs text-muted">{p.detail}</span></span></span><StatusBadge tone={p.action === "retain" ? "success" : "info"}>{p.action === "retain" ? `Giữ tới ${d(p.until)}` : "Xoá sau khi chốt, cần rà soát"}</StatusBadge></li>)}</ul>
                        </Card>
                        <Card title="Danh sách kiểm tra rà soát" icon={<ClipboardCheck className="h-5 w-5" />}>
                          <ul className="space-y-2">{checks.map((k) => <li key={k.label} className="flex items-start gap-2 text-sm"><input type="checkbox" readOnly checked={k.ok} aria-label={k.label} className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" /><span className={k.ok ? "text-text" : "text-muted"}>{k.label}</span></li>)}</ul>
                          {x.status === "final_pay_pending" ? <Button className="mt-3" loading={close.pending} disabledReason={!can("offboarding.manage") ? "Cần quyền quản lý nghỉ việc" : x.exit_date > (det.meta?.as_of ?? "").slice(0, 10) ? `Chưa tới ngày nghỉ ${d(x.exit_date)}` : null} onClick={async () => { const r = await close.run(x); if (r) toast.push({ tone: "success", title: "Đã đóng hồ sơ nghỉ việc" }); reload(); }}>Đóng hồ sơ</Button> : null}
                        </Card>
                      </div>
                      {task ? <TaskModal t={task} onClose={() => setTask(null)} onDone={reload} /> : null}
                      {modal === "item" ? <ItemModal c={x} onClose={() => setModal(null)} onDone={reload} /> : null}
                      {resolve ? <ResolveModal item={resolve} onClose={() => setResolve(null)} onDone={reload} /> : null}
                      {modal === "check" ? (
                        <Modal open onClose={() => setModal(null)} title="Kiểm tra bàn giao">
                          {x.blockers.length ? <Notice tone="danger" title="Lỗi chặn đề xuất kỳ cuối">{x.blockers.join("; ")}</Notice> : <Notice tone="success" title="Không có lỗi chặn đề xuất kỳ cuối">Tranh chấp tài sản không chặn chi phần đã xác định.</Notice>}
                          <ul className="mt-3 space-y-1 text-sm">{x.tasks.map((t) => <li key={t.id} className="flex justify-between gap-2"><span>{t.title}</span><G1Badge state={t.status} /></li>)}</ul>
                          {x.disputed_count ? <p className="mt-2 flex items-center gap-1 text-sm text-warning"><TriangleAlert className="h-4 w-4" aria-hidden />{x.disputed_count} khoản tranh chấp xử lý theo quy trình riêng.</p> : null}
                        </Modal>
                      ) : null}
                      {modal === "approve" && x.approval ? (
                        <ApprovalDialog open onClose={() => setModal(null)} pending={approve.pending}
                          subject={{ title: "Duyệt quyết toán nghỉ việc", target: `${x.employee?.employee_code} ${x.employee?.full_name} · làm cuối ${d(x.last_work_date)}`, version: x.version, hash: x.approval.subject_hash, blockers: x.blockers, warnings: x.disputed_count ? [`${x.disputed_count} khoản tranh chấp tách riêng, không khấu trừ khi chưa kết luận`] : undefined, evidence: <ItemsTable items={x.settlement_items} title="Khoản quyết toán" /> }}
                          onDecide={async (b) => { const r = await approve.run(x, b); if (r) { toast.push({ tone: "success", title: b.decision === "approved" ? "Đã duyệt kỳ cuối" : "Đã trả lại đề xuất" }); setModal(null); } reload(); }} />
                      ) : null}
                    </div>
                  );
                }}
              </ApiState>
            ) : null}
          </div>
        )}
      </ApiState>
      {modal === "create" ? <CreateCaseModal onClose={() => setModal(null)} onDone={(id) => { setUrl({ case: id }); reload(); }} /> : null}
      <Notice tone="warning" className="mt-5"><b>Lưu ý theo quy trình:</b> Không tự giữ toàn bộ lương vì thiếu tài sản; khoản tranh chấp có quy trình riêng.</Notice>
    </div>
  );
}
