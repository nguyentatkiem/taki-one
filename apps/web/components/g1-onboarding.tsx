"use client";
/**
 * S05 Tiếp nhận và thử việc: bảng theo giai đoạn (Chuẩn bị / Ngày đầu / Tuần đầu / Chờ đánh giá), checklist có owner + hạn + phụ thuộc,
 * tài khoản/tài sản/chính sách/học phần/đánh giá thử việc có trạng thái độc lập.
 * Hoàn thành checklist không tự chuyển chính thức; đánh giá thử việc là quyết định riêng có người duyệt.
 */
import * as React from "react";
import { BookOpen, CalendarDays, ClipboardCheck, FileText, Info, KeyRound, Laptop, Plus, Send, Sprout, Star, UserCheck, Users } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, KeyValue, Modal, Notice, ProgressBar, Select, StatusBadge, Tabs, Textarea, useToast } from "@taki/design-system";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog } from "@/components/common";
import { EmployeeSelect, FormError, G1Badge, d, useFieldErrors } from "./g1-shared";

interface Task { id: string; key: string; title: string; description: string | null; category: string; stage: string; owner_role: string; owner_user_id: string | null; owner_name: string | null; due_date: string; depends_on: string[]; status: string; completed_at: string | null; completed_by_name: string | null; note: string | null; overdue: boolean; blocked_by: string[]; version: number; can_edit: boolean }
interface CaseSummary {
  id: string; employment_id: string; employee: { employee_code: string; full_name: string; status: string; work_status: string; unit_name: string | null; position_title: string | null; location_name: string | null } | null;
  template: { id: string; revision: number; name: string | null; code: string | null }; start_date: string; probation_end: string | null; status: string; stage: string;
  progress: { done: number; total: number; ratio: string | null }; checklist_complete: boolean; overdue: number; probation_status: string;
  probation_reviewer: { user_id: string; name: string | null } | null; approval: { id: string; state: string; subject_hash: string; requested_by: string; requested_by_name: string | null; assignee_role: string | null } | null; version: number;
}
interface CaseDetail extends CaseSummary { tasks: Task[]; probation_review: { rubric: { criterion: string; score: number }[]; recommendation: string; new_probation_end: string | null; note: string; submitted_at: string } | null; contract: { contract_no: string; status: string } | null; created_by_name: string | null }
interface Template { id: string; code: string; name: string; revision: number; task_count: number }

const STAGES: { key: string; label: string; desc: string; icon: React.ReactNode; tone: string }[] = [
  { key: "prepare", label: "Chuẩn bị", desc: "Hoàn tất hồ sơ, tài liệu, tài khoản trước ngày nhận việc.", icon: <ClipboardCheck className="h-5 w-5" aria-hidden />, tone: "bg-primary-soft" },
  { key: "day1", label: "Ngày đầu", desc: "Đón tiếp, bàn giao tài khoản, thiết bị, hướng dẫn hội nhập.", icon: <CalendarDays className="h-5 w-5" aria-hidden />, tone: "bg-success-soft" },
  { key: "week1", label: "Tuần đầu", desc: "Theo dõi hội nhập, hoàn thành đào tạo và công việc đầu tiên.", icon: <Sprout className="h-5 w-5" aria-hidden />, tone: "bg-ai-soft" },
  { key: "review", label: "Chờ đánh giá", desc: "Hoàn tất đánh giá thử việc và quyết định tiếp theo.", icon: <Star className="h-5 w-5" aria-hidden />, tone: "bg-warning-soft" }
];
const CAT_ICON: Record<string, React.ReactNode> = { account: <KeyRound className="h-4 w-4" aria-hidden />, asset: <Laptop className="h-4 w-4" aria-hidden />, document: <FileText className="h-4 w-4" aria-hidden />, policy: <BookOpen className="h-4 w-4" aria-hidden />, training: <BookOpen className="h-4 w-4" aria-hidden />, probation_review: <Star className="h-4 w-4" aria-hidden />, other: <Users className="h-4 w-4" aria-hidden /> };
const ROLE_LABEL: Record<string, string> = { hr_ops: "HR", it_admin: "IT", manager: "Quản lý trực tiếp" };
const REC_LABEL: Record<string, string> = { confirm: "Đề nghị xác nhận đạt", extend: "Đề nghị gia hạn thử việc", not_pass: "Đề nghị ghi nhận không đạt" };

function CreateModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const tpls = useApi<Template[]>(open ? "/onboarding-templates" : null);
  const [f, setF] = React.useState<Record<string, string>>({});
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setF({}); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (k) => api.post<CaseDetail>("/onboarding-cases", { employment_id: f.employment_id, ...(f.template_id ? { template_id: f.template_id } : {}), ...(f.start_date ? { start_date: f.start_date } : {}) }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open={open} onClose={onClose} title="Tạo checklist tiếp nhận" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={f.employment_id ? null : "Chọn nhân sự"} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: `Đã tạo checklist từ mẫu ${r.data.template.code} (bản ${r.data.template.revision})` }); onDone(r.data.id); onClose(); } }}>Tạo checklist</Button></>}>
      <div className="grid grid-cols-1 gap-3">
        <Field label="Nhân sự mới" htmlFor="ob-emp" required error={fe.f("employment_id")}><EmployeeSelect id="ob-emp" value={f.employment_id ?? ""} onChange={(v) => setF((x) => ({ ...x, employment_id: v }))} filter={(e) => e.status === "prehire" || e.status === "active"} /></Field>
        <Field label="Mẫu checklist" htmlFor="ob-tpl" hint="Bỏ trống: hệ thống chọn theo chức danh, địa điểm, loại hợp đồng" error={fe.f("template_id")}><Select id="ob-tpl" value={f.template_id ?? ""} onChange={(e) => setF((x) => ({ ...x, template_id: e.target.value }))}><option value="">Tự chọn theo chức danh</option>{(tpls.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name} (bản {t.revision}, {t.task_count} việc)</option>)}</Select></Field>
        <Field label="Ngày nhận việc" htmlFor="ob-start" hint="Mặc định theo ngày vào của hồ sơ" error={fe.f("start_date")}><Input id="ob-start" type="date" value={f.start_date ?? ""} onChange={(e) => setF((x) => ({ ...x, start_date: e.target.value }))} /></Field>
        <FormError error={fe.err} />
      </div>
    </Modal>
  );
}

function AssignModal({ open, onClose, c, onDone }: { open: boolean; onClose: () => void; c: CaseDetail; onDone: () => void }) {
  const toast = useToast();
  const [taskId, setTaskId] = React.useState("");
  const [owner, setOwner] = React.useState("");
  const [due, setDue] = React.useState("");
  const fe = useFieldErrors();
  const t = c.tasks.find((x) => x.id === taskId);
  React.useEffect(() => { if (open) { setTaskId(""); setOwner(""); setDue(""); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const users = [{ id: "usr_lan", name: "HR nghiệp vụ" }, { id: "usr_huy", name: "IT" }, ...(c.probation_reviewer ? [{ id: c.probation_reviewer.user_id, name: `${c.probation_reviewer.name ?? ""} (quản lý trực tiếp)` }] : [])];
  const act = useAction(async (k) => api.patch<CaseDetail>(`/onboarding-tasks/${taskId}`, { expected_version: t!.version, ...(owner ? { owner_user_id: owner } : {}), ...(due ? { due_date: due } : {}) }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open={open} onClose={onClose} title="Giao việc trong checklist" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!t ? "Chọn việc" : !owner && !due ? "Chọn người phụ trách hoặc hạn mới" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã giao việc" }); onDone(); onClose(); } }}>Lưu</Button></>}>
      <div className="grid grid-cols-1 gap-3">
        <Field label="Việc" htmlFor="as-task" required><Select id="as-task" value={taskId} onChange={(e) => setTaskId(e.target.value)}><option value="">Chọn việc</option>{c.tasks.filter((x) => x.status !== "done").map((x) => <option key={x.id} value={x.id}>{x.title} (hạn {d(x.due_date)}, {x.owner_name ?? "chưa giao"})</option>)}</Select></Field>
        <Field label="Người phụ trách" htmlFor="as-owner" error={fe.f("owner_user_id")}><Select id="as-owner" value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Giữ nguyên</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
        <Field label="Hạn mới (SLA)" htmlFor="as-due" error={fe.f("due_date")}><Input id="as-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <FormError error={fe.err} onReload={() => { onDone(); onClose(); }} />
      </div>
    </Modal>
  );
}

function ReviewModal({ open, onClose, c, onDone }: { open: boolean; onClose: () => void; c: CaseDetail; onDone: () => void }) {
  const toast = useToast();
  const [rubric, setRubric] = React.useState<{ criterion: string; score: number }[]>([]);
  const [rec, setRec] = React.useState("confirm");
  const [note, setNote] = React.useState("");
  const [ext, setExt] = React.useState("");
  const fe = useFieldErrors();
  React.useEffect(() => { if (open) { setRubric([{ criterion: "Hoàn thành mục tiêu thử việc", score: 3 }, { criterion: "Chất lượng công việc", score: 3 }, { criterion: "Tuân thủ quy định", score: 3 }, { criterion: "Phối hợp đội", score: 3 }]); setRec("confirm"); setNote(""); setExt(""); fe.clear(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (k) => api.post<CaseDetail>(`/onboarding-cases/${c.id}/probation-review`, { expected_version: c.version, rubric, recommendation: rec, note, ...(rec === "extend" ? { new_probation_end: ext } : {}) }, k), { silent: true });
  React.useEffect(() => { fe.setErr(act.error); }, [act.error]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open={open} onClose={onClose} title={`Đánh giá thử việc ${c.employee?.employee_code ?? ""}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<Send className="h-4 w-4" />} loading={act.pending} disabledReason={note.trim().length < 5 ? "Ghi nhận xét tối thiểu 5 ký tự" : rec === "extend" && !ext ? "Chọn ngày kết thúc thử việc mới" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã gửi đánh giá; chờ người duyệt quyết định" }); onDone(); onClose(); } }}>Gửi đánh giá</Button></>}>
      <Notice tone="info">Đánh giá theo rubric là đề xuất của người phụ trách. Xác nhận đạt, gia hạn hay không đạt là quyết định riêng của người duyệt; hệ thống và agent không tự xác nhận hay chấm dứt.</Notice>
      <div className="mt-3 space-y-3">
        {rubric.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_120px] items-end gap-3">
            <Field label="Tiêu chí" htmlFor={`rb-c-${i}`}><Input id={`rb-c-${i}`} value={r.criterion} onChange={(e) => setRubric((x) => x.map((y, j) => (j === i ? { ...y, criterion: e.target.value } : y)))} /></Field>
            <Field label="Điểm (1-5)" htmlFor={`rb-s-${i}`}><Select id={`rb-s-${i}`} value={String(r.score)} onChange={(e) => setRubric((x) => x.map((y, j) => (j === i ? { ...y, score: Number(e.target.value) } : y)))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
          </div>
        ))}
        <Field label="Đề nghị" htmlFor="rb-rec"><Select id="rb-rec" value={rec} onChange={(e) => setRec(e.target.value)}>{Object.entries(REC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        {rec === "extend" ? <Field label="Ngày kết thúc thử việc mới" htmlFor="rb-ext" required error={fe.f("new_probation_end")}><Input id="rb-ext" type="date" value={ext} onChange={(e) => setExt(e.target.value)} /></Field> : null}
        <Field label="Nhận xét" htmlFor="rb-note" required error={fe.f("note")}><Textarea id="rb-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <FormError error={fe.err} onReload={() => { onDone(); onClose(); }} />
      </div>
    </Modal>
  );
}

function TaskRow({ t, onToggle, pending }: { t: Task; onToggle: (t: Task, status: string) => void; pending: boolean }) {
  const isReview = t.category === "probation_review";
  const reason = !t.can_edit ? "Chỉ người phụ trách việc hoặc HR được cập nhật" : isReview ? "Đánh giá thử việc là quyết định riêng: dùng nút Gửi đánh giá" : t.blocked_by.length && t.status !== "done" ? `Chờ việc phụ thuộc: ${t.blocked_by.join(", ")}` : null;
  return (
    <li className="flex items-start gap-3 py-2.5">
      <input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--color-success)]" aria-label={`Đánh dấu ${t.title}`} checked={t.status === "done"} disabled={Boolean(reason) || pending} title={reason ?? undefined} onChange={() => onToggle(t, t.status === "done" ? "todo" : "done")} />
      <span className="mt-0.5 text-primary">{CAT_ICON[t.category]}</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-navy">{t.title}</p>
        <p className="text-xs text-muted">{t.description}</p>
        <p className="text-xs text-muted">{ROLE_LABEL[t.owner_role] ?? t.owner_role}: {t.owner_name ?? "chưa giao"} · hạn {d(t.due_date)}{t.overdue ? " · quá hạn" : ""}{t.blocked_by.length && t.status !== "done" ? ` · chờ ${t.blocked_by.join(", ")}` : ""}</p>
        {reason && !isReview && t.can_edit ? <p className="text-xs text-warning">{reason}</p> : null}
      </div>
      <G1Badge state={t.status} />
    </li>
  );
}

export function OnboardingScreen() {
  const { can, session } = useSession();
  const toast = useToast();
  const [url, setUrl] = useUrlState({ case: "", tab: "overview" });
  const list = useApi<{ items: CaseSummary[]; stages: Record<string, number>; total: number }>("/onboarding-cases");
  const caseId = url.case || list.data?.items.find((c) => c.stage === "review")?.id || list.data?.items[0]?.id || "";
  const detail = useApi<CaseDetail>(caseId ? `/onboarding-cases/${caseId}` : null);
  const [modal, setModal] = React.useState<"create" | "assign" | "review" | "decide" | null>(null);
  const toggle = useAction(async (k, t: Task, status: string) => api.patch<CaseDetail>(`/onboarding-tasks/${t.id}`, { expected_version: t.version, status }, k));
  const decide = useAction(async (k, b: { decision: string; reason: string; expected_subject_hash: string }) => api.post(`/onboarding-cases/${caseId}/probation-decision`, b, k));
  const reload = () => { list.reload(); detail.reload(); };
  const onToggle = async (t: Task, status: string) => { const r = await toggle.run(t, status); if (r) { detail.setData(r.data); list.reload(); } else detail.reload(); };
  const c = detail.data;
  const reviewReason = !c ? "Chọn hồ sơ" : !c.probation_end ? "Nhân sự không có thời gian thử việc" : c.probation_status === "submitted" ? "Đánh giá đã gửi, đang chờ duyệt" : ["confirmed", "not_passed"].includes(c.probation_status) ? "Thử việc đã có quyết định" : !(can("onboarding.manage") || c.probation_reviewer?.user_id === session?.user.id) ? "Chỉ người phụ trách đánh giá hoặc HR" : c.tasks.find((t) => t.category === "probation_review")?.blocked_by.length ? "Chưa xong việc cần trước đánh giá (giao mục tiêu thử việc)" : null;
  const tab = url.tab;
  return (
    <div>
      <PageHeader title="Tiếp nhận và thử việc" subtitle="Điều phối nhận việc, tài khoản, tài sản, tài liệu và đánh giá thử việc."
        actions={<>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal("create")} disabledReason={can("onboarding.manage") ? null : "Cần quyền quản lý tiếp nhận"}>Tạo checklist</Button>
          <Button icon={<Users className="h-4 w-4" />} onClick={() => setModal("assign")} disabledReason={!can("onboarding.manage") ? "Chỉ HR được giao việc" : !c ? "Chọn hồ sơ" : c.status !== "in_progress" ? "Hồ sơ đã đóng" : null}>Giao việc</Button>
          <Button variant="primary" icon={<Send className="h-4 w-4" />} onClick={() => setModal("review")} disabledReason={reviewReason}>Gửi đánh giá</Button>
        </>} />
      <ApiState state={list}>
        {(l) => (
          <div className="space-y-5">
            <MetaBar meta={list.meta} onRefresh={reload} />
            {l.items.length === 0 ? <EmptyState title="Chưa có hồ sơ tiếp nhận đang mở" description="Bấm Tạo checklist để bắt đầu từ mẫu theo chức danh." /> : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
                {STAGES.map((s) => {
                  const items = l.items.filter((x) => x.stage === s.key || (s.key === "review" && x.stage === "done"));
                  return (
                    <section key={s.key} className="rounded-lg border border-border bg-surface shadow-card" aria-label={s.label}>
                      <header className={`flex items-center justify-between rounded-t-lg px-4 py-3 ${s.tone}`}><span className="flex items-center gap-2 font-bold text-navy">{s.icon}{s.label}</span><StatusBadge tone="info" icon={false}>{items.length}</StatusBadge></header>
                      <p className="px-4 pt-2 text-xs text-muted">{s.desc}</p>
                      <ul className="space-y-2 p-3">
                        {items.map((x) => (
                          <li key={x.id}>
                            <button type="button" onClick={() => setUrl({ case: x.id })} aria-pressed={x.id === caseId} className={`w-full rounded-lg border p-3 text-left hover:border-primary/60 ${x.id === caseId ? "border-primary ring-2 ring-primary/25" : "border-border"}`}>
                              <div className="flex items-start justify-between gap-2"><span className="font-semibold text-navy">{x.employee?.employee_code}</span><G1Badge state={x.probation_status === "submitted" ? "submitted" : x.status === "completed" ? "completed" : x.overdue ? "blocked" : "in_progress"} label={x.probation_status === "submitted" ? "Chờ quyết định" : x.overdue ? `${x.overdue} việc quá hạn` : undefined} /></div>
                              <p className="text-sm text-text">{x.employee?.full_name}</p>
                              <p className="text-xs text-muted">{x.employee?.unit_name} · nhận việc {d(x.start_date)}</p>
                              <div className="mt-2"><ProgressBar value={x.progress.done} max={x.progress.total || 1} tone="success" label={`Tiến độ ${x.progress.done}/${x.progress.total}`} /></div>
                            </button>
                          </li>
                        ))}
                        {items.length === 0 ? <li className="px-1 py-3 text-xs text-muted">Không có hồ sơ</li> : null}
                      </ul>
                    </section>
                  );
                })}
              </div>
            )}
            {caseId ? (
              <ApiState state={detail}>
                {(cd) => {
                  const pct = cd.progress.total ? Math.round((cd.progress.done / cd.progress.total) * 100) : 0;
                  const byCat = (cats: string[]) => cd.tasks.filter((t) => cats.includes(t.category));
                  const review = cd.tasks.find((t) => t.category === "probation_review");
                  const canDecide = can("onboarding.manage") && cd.approval?.state === "pending";
                  return (
                    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
                      <Card>
                        <div className="flex flex-wrap items-start justify-between gap-4">
                          <div>
                            <div className="flex flex-wrap items-center gap-2"><h2 className="text-xl font-extrabold text-navy">{cd.employee?.employee_code}</h2><StatusBadge tone="info" icon={false}>{cd.employee?.unit_name}</StatusBadge><G1Badge state={cd.employee?.work_status ?? "probation"} /></div>
                            <p className="text-sm text-text">{cd.employee?.full_name} · {cd.employee?.position_title}</p>
                            <p className="text-xs text-muted">Nhận việc: {d(cd.start_date)}{cd.probation_end ? ` | Thử việc: ${d(cd.start_date)} - ${d(cd.probation_end)}` : ""} · mẫu {cd.template.code} bản {cd.template.revision}</p>
                          </div>
                          <div className="min-w-[200px] rounded-lg border border-border p-3"><p className="text-sm font-semibold text-navy">Tiến độ tiếp nhận</p><p className="text-sm"><b className="text-success">{cd.progress.done}/{cd.progress.total}</b> công việc ({pct}%)</p><div className="mt-1"><ProgressBar value={cd.progress.done} max={cd.progress.total || 1} tone="success" label="Tiến độ tiếp nhận" /></div></div>
                        </div>
                        <Tabs value={tab} onChange={(v) => setUrl({ tab: v })} className="mt-4" tabs={[{ key: "overview", label: "Tổng quan" }, { key: "tasks", label: "Công việc" }, { key: "assets", label: "Tài sản và tài khoản" }, { key: "docs", label: "Tài liệu" }, { key: "probation", label: "Thử việc và đánh giá" }]} />
                        <div className="mt-4">
                          {tab === "overview" ? (
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                              <div><h3 className="mb-2 font-bold text-navy">Lộ trình tiếp nhận</h3>
                                <ol className="space-y-3">{STAGES.map((s) => { const ts = cd.tasks.filter((t) => t.stage === s.key); const done = ts.every((t) => ["done", "not_applicable"].includes(t.status)); const last = ts.map((t) => t.due_date).sort().pop(); return <li key={s.key} className="flex gap-2"><span className={`mt-1 h-3 w-3 shrink-0 rounded-full ${done ? "bg-success" : "border-2 border-primary"}`} aria-hidden /><div><p className="text-sm font-semibold text-navy">{s.label} <span className="text-xs font-normal text-muted">{last ? d(last) : ""}</span></p><p className="text-xs text-muted">{ts.filter((t) => t.status === "done").length}/{ts.length} việc{done ? " · xong" : ""}</p></div></li>; })}</ol>
                              </div>
                              <div><h3 className="mb-2 font-bold text-navy">Thông tin thử việc</h3>
                                <KeyValue items={[{ label: "Thời gian thử việc", value: cd.probation_end ? `${d(cd.start_date)} - ${d(cd.probation_end)}` : "Không áp dụng" }, { label: "Người đánh giá (phụ trách)", value: cd.probation_reviewer?.name ?? "Chưa giao" }, { label: "Trạng thái đánh giá", value: <G1Badge state={cd.probation_status} /> }, { label: "Hợp đồng", value: cd.contract ? `${cd.contract.contract_no} (${cd.contract.status === "pending_signature" ? "chờ ký" : cd.contract.status})` : "Chưa có" }]} />
                                {cd.checklist_complete && !["confirmed", "not_passed"].includes(cd.probation_status) ? <Notice tone="info" className="mt-3">Checklist đã xong nhưng nhân sự vẫn ở trạng thái thử việc cho tới khi có quyết định đánh giá được duyệt.</Notice> : null}
                              </div>
                            </div>
                          ) : tab === "tasks" ? (
                            <ul className="divide-y divide-border">{cd.tasks.map((t) => <TaskRow key={t.id} t={t} onToggle={onToggle} pending={toggle.pending} />)}</ul>
                          ) : tab === "assets" ? (
                            <ul className="divide-y divide-border">{byCat(["account", "asset"]).map((t) => <TaskRow key={t.id} t={t} onToggle={onToggle} pending={toggle.pending} />)}</ul>
                          ) : tab === "docs" ? (
                            <ul className="divide-y divide-border">{byCat(["document", "policy", "training"]).map((t) => <TaskRow key={t.id} t={t} onToggle={onToggle} pending={toggle.pending} />)}</ul>
                          ) : (
                            <div className="space-y-3">
                              {cd.probation_review ? (
                                <div className="rounded-lg border border-border p-3">
                                  <p className="font-semibold text-navy">{REC_LABEL[cd.probation_review.recommendation] ?? cd.probation_review.recommendation}</p>
                                  <ul className="mt-1 text-sm">{cd.probation_review.rubric.map((r) => <li key={r.criterion}>{r.criterion}: <b>{r.score}/5</b></li>)}</ul>
                                  <p className="mt-1 text-sm text-muted">{cd.probation_review.note}</p>
                                </div>
                              ) : <EmptyState title="Chưa có đánh giá" description="Người phụ trách gửi đánh giá theo rubric khi đủ điều kiện." />}
                              {cd.approval ? <p className="text-sm">Yêu cầu duyệt: <G1Badge state={cd.approval.state} /> · gửi bởi {cd.approval.requested_by_name}</p> : null}
                            </div>
                          )}
                        </div>
                      </Card>
                      <div className="space-y-5">
                        <Card title="Checklist tiếp nhận" icon={<ClipboardCheck className="h-5 w-5" />} actions={<span className="font-bold text-success">{cd.progress.done}/{cd.progress.total} ({pct}%)</span>}>
                          <ul className="divide-y divide-border">{cd.tasks.filter((t) => t.category !== "probation_review").map((t) => <TaskRow key={t.id} t={t} onToggle={onToggle} pending={toggle.pending} />)}</ul>
                        </Card>
                        <Card title="Đánh giá thử việc" icon={<UserCheck className="h-5 w-5" />} actions={<G1Badge state={cd.probation_status} />}>
                          <p className="text-sm text-text">{cd.probation_status === "submitted" ? "Người phụ trách đã gửi đánh giá. Quyết định chính thức cần người duyệt khác người gửi." : cd.probation_status === "confirmed" ? "Đã xác nhận đạt thử việc theo quyết định được duyệt." : review?.status === "not_applicable" ? "Không áp dụng thử việc." : "Chưa có kết quả đánh giá. Người phụ trách cần đánh giá dựa trên mục tiêu thử việc đã giao."}</p>
                          {cd.approval?.state === "pending" ? <Button className="mt-3" variant="primary" onClick={() => setModal("decide")} disabledReason={canDecide ? (cd.approval.requested_by === session?.user.id ? "Người gửi không tự duyệt" : null) : "Cần quyền quản lý tiếp nhận (HR) để quyết định"}>Xem và quyết định</Button> : null}
                        </Card>
                      </div>
                      <AssignModal open={modal === "assign"} onClose={() => setModal(null)} c={cd} onDone={reload} />
                      <ReviewModal open={modal === "review"} onClose={() => setModal(null)} c={cd} onDone={reload} />
                      {modal === "decide" && cd.approval && cd.probation_review ? (
                        <ApprovalDialog open onClose={() => setModal(null)} pending={decide.pending}
                          subject={{ title: "Quyết định thử việc", target: `${cd.employee?.employee_code} ${cd.employee?.full_name}`, version: cd.version, hash: cd.approval.subject_hash, before: <span>Trạng thái: thử việc</span>, after: <span>{REC_LABEL[cd.probation_review.recommendation]}</span>, evidence: <div><p className="font-semibold">Rubric</p><ul>{cd.probation_review.rubric.map((r) => <li key={r.criterion}>{r.criterion}: {r.score}/5</li>)}</ul><p className="mt-1 text-muted">{cd.probation_review.note}</p></div> }}
                          onDecide={async (b) => { const r = await decide.run(b); if (r) { toast.push({ tone: "success", title: b.decision === "approved" ? "Đã ghi nhận quyết định thử việc" : "Đã trả lại đánh giá cho người phụ trách" }); setModal(null); reload(); } else reload(); }} />
                      ) : null}
                    </div>
                  );
                }}
              </ApiState>
            ) : null}
          </div>
        )}
      </ApiState>
      <CreateModal open={modal === "create"} onClose={() => setModal(null)} onDone={(id) => { setUrl({ case: id }); reload(); }} />
      <Notice tone="info" className="mt-5"><span className="inline-flex items-start gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span><b>Đánh giá thử việc cần người chịu trách nhiệm;</b> agent không tự xác nhận hoặc chấm dứt.</span></span></Notice>
    </div>
  );
}
