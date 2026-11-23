"use client";
/**
 * G4 · S23 Kỳ tính lương và bảng lương tổng: danh sách kỳ, wizard tạo kỳ (snapshot, chính sách, bộ quy tắc), tính/tính lại (job 202),
 * bảng tổng theo người (lương che theo quyền ở server), ngoại lệ, so sánh lần chạy, dữ liệu đầu vào, gửi kiểm tra.
 */
import * as React from "react";
import Link from "next/link";
import { ArrowLeft, ArrowLeftRight, Calculator, CalendarDays, Coins, Play, Plus, Search, Send, Wallet } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, SegmentedControl, Select, StatusBadge, Tabs, useToast, type Column } from "@taki/design-system";
import { PageHeader, ApiState, MetaBar } from "@/components/page";
import { Money } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date, dateTime, periodLabel } from "@/lib/format";
import { BigMoney, DemoRuleBadge, Hash, ISSUE_LABEL, IssueStatus, JobBanner, RunStatus, SeverityBadge, useJob } from "./g4-common";

export interface Totals { population: number | null; gross: string | null; deductions: string | null; net: string | null; payable: string | null; insurance_employee: string | null; insurance_employer: string | null; pit: string | null; other_deductions: string | null; reimbursements: string | null; employer_cost: string | null }
export interface RunSummary {
  id: string; title: string; period: string; run_type: string; version: number; status: string; status_label: string; pay_group_id: string;
  earning_from: string; earning_to: string; payment_date: string; snapshot: { id: string; kind: string | null; locked: boolean } | null; calc_scope: string;
  policy_id: string; rule_packs: { id: string; revision: number; verified: boolean; status: string }[]; demo_unverified: boolean; population_count: number; totals: Totals | null;
  input_hash: string | null; run_hash: string | null; beneficiary_hash: string | null; totals_hash: string | null; engine_version: string | null; calc_mode: string;
  superseded_by: string | null; supersedes_id: string | null; maker: { id: string; name: string }; checker: { id: string; name: string } | null; approver: { id: string; name: string } | null;
  calculated_at: string | null; checked_at: string | null; approved_at: string | null; locked_at: string | null; created_at: string; updated_at: string;
  open_issues: { blocker: number; warning: number }; approvals: { id: string; kind: string; state: string; stage: string; subject_hash: string; expires_at: string | null }[];
  calc_job: { id: string; state: string | null } | null; failure_reason: string | null; payment_note: string;
}
interface Emp { calculation_id: string; employment_id: string; employee_code: string; full_name: string; unit_id: string | null; unit_name: string | null; gross: string | null; deductions: string | null; net: string | null; payable: string | null; employer_cost: string | null; status: "ok" | "warning" | "blocker"; issue_codes: string[] }
interface Issue { id: string; calculation_id: string | null; employment_id: string | null; employee_code: string | null; full_name: string | null; severity: string; code: string; message: string; status: string; waivable: boolean; resolution: string | null }
interface RunDetail {
  run: RunSummary; employees: Emp[]; issues: Issue[]; units: { id: string; name: string }[];
  inputs: { snapshot: { id: string; kind: string; lock_hash: string; period: string | null } | null; policy: { id: string; name: string; revision: number; strategy: string; divisor_days: string | null; minutes_per_day: number; rounding: { unit: string; mode: string }; status: string } | null; rule_packs: { id: string; name: string; revision: number; status: string; verified: boolean; basis: string; effective_from: string }[]; earnings_by_state: { state: string; n: number }[]; manifest: Record<string, unknown> };
  versions: { id: string; version: number; status: string; superseded_by: string | null; run_hash: string | null; calculated_at: string | null; created_at: string | null }[];
}

const STRATEGY: Record<string, string> = { monthly_calendar: "Lương tháng theo lịch công chuẩn của kỳ", monthly_fixed_divisor: "Chia ngày cố định (có lý do)", hourly: "Theo giờ" };

export function PayrollRunsScreen() {
  const [f, setF] = useUrlState({ run: "", q: "", unit: "", st: "", tab: "issues", old: "" });
  const [pendingJob, setPendingJob] = React.useState<string | null>(null);
  if (!f.run) return <RunList showOld={f.old === "1"} onToggleOld={(v) => setF({ old: v ? "1" : null })} onOpen={(id, job) => { setPendingJob(job ?? null); setF({ run: id, q: null, unit: null, st: null }); }} />;
  return <RunDetailView key={f.run} runId={f.run} f={f} setF={setF} initialJob={pendingJob} onBack={() => setF({ run: null, q: null, unit: null, st: null })} onOpen={(id, job) => { setPendingJob(job ?? null); setF({ run: id }); }} />;
}

function RunList({ onOpen, showOld, onToggleOld }: { onOpen: (id: string, job?: string) => void; showOld: boolean; onToggleOld: (v: boolean) => void }) {
  const { can } = useSession();
  const state = useApi<{ runs: RunSummary[] }>(`/payroll-runs${qs({ include_superseded: showOld ? "1" : null })}`);
  const [wizard, setWizard] = React.useState(false);
  const columns: Column<RunSummary>[] = [
    { key: "title", header: "Kỳ lương", sticky: true, cell: (r) => <div><p className="font-semibold text-navy">{r.title}</p><p className="text-xs text-muted">{periodLabel(r.period)} · v{r.version} · {r.run_type === "regular" ? "Lương chính" : "Ngoài chu kỳ"}</p></div> },
    { key: "status", header: "Trạng thái", cell: (r) => <div className="flex flex-wrap gap-1"><RunStatus status={r.status} superseded={Boolean(r.superseded_by)} /><DemoRuleBadge show={r.demo_unverified} /></div> },
    { key: "population", header: "Số người", align: "right", cell: (r) => r.population_count },
    { key: "gross", header: "Tổng gross", align: "right", cell: (r) => <Money value={r.totals?.gross} short /> },
    { key: "net", header: "Tổng thực lĩnh", align: "right", cell: (r) => <Money value={r.totals?.net} short /> },
    { key: "issues", header: "Vấn đề mở", cell: (r) => <span className="text-xs">{r.open_issues.blocker ? <StatusBadge tone="danger">{r.open_issues.blocker} chặn</StatusBadge> : null} {r.open_issues.warning ? <StatusBadge tone="warning">{r.open_issues.warning} cảnh báo</StatusBadge> : null}{!r.open_issues.blocker && !r.open_issues.warning ? <span className="text-muted">Không</span> : null}</span> },
    { key: "source", header: "Nguồn công", cell: (r) => r.calc_scope === "variable_only" ? <span className="text-xs text-muted">Không dùng (chỉ khoản biến đổi)</span> : r.snapshot?.locked ? <StatusBadge tone="success">Đã khoá</StatusBadge> : <StatusBadge tone="warning">Xem trước</StatusBadge> },
    { key: "updated", header: "Cập nhật", cell: (r) => <span className="text-xs text-muted">{dateTime(r.calculated_at ?? r.updated_at)}</span> }
  ];
  return (
    <div className="space-y-5">
      <PageHeader title="Kỳ tính lương và bảng lương tổng" subtitle="Tính payroll từ snapshot, hồ sơ hiệu lực và dữ liệu biến đổi đã duyệt." actions={<Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setWizard(true)} disabledReason={can("payroll.calculate") ? null : "Chỉ C&B (người lập bảng lương) được tạo kỳ"}>Tạo kỳ lương</Button>} />
      <Notice tone="info" title="Quy tắc">Tính lại tạo phiên bản mới; không coi bảng đã duyệt hay đã khoá là đã chuyển tiền.</Notice>
      <ApiState state={state}>
        {(d) => (
          <Card title="Danh sách kỳ" subtitle="Mỗi dòng là một phiên bản; phiên bản cũ ẩn mặc định" actions={<label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={showOld} onChange={(e) => onToggleOld(e.target.checked)} />Hiện phiên bản đã thay thế</label>}>
            <DataTable columns={columns} rows={d.runs} rowKey={(r) => r.id} onRowClick={(r) => onOpen(r.id)} empty={<EmptyState title="Chưa có kỳ lương" description="Tạo kỳ từ snapshot bảng công đã khoá (hoặc bản xem trước có nhãn ở chế độ minh hoạ)." />} mobileCard={(r) => <div><p className="font-semibold text-navy">{r.title}</p><div className="mt-1 flex flex-wrap gap-1"><RunStatus status={r.status} superseded={Boolean(r.superseded_by)} /><DemoRuleBadge show={r.demo_unverified} /></div><p className="mt-1 text-sm">Thực lĩnh <Money value={r.totals?.net} short /></p></div>} />
            <div className="mt-2"><MetaBar meta={state.meta} onRefresh={state.reload} /></div>
          </Card>
        )}
      </ApiState>
      <CreateRunDialog open={wizard} onClose={() => setWizard(false)} onCreated={(id, job) => { setWizard(false); onOpen(id, job); }} />
    </div>
  );
}

interface Options { period: string; payment_date: string; pay_groups: { id: string; code: string; name: string }[]; snapshots: { id: string; kind: string; period_status: string; created_at: string }[]; policies: { id: string; name: string; revision: number; strategy: string; status: string; usable: boolean }[]; rule_packs: { id: string; name: string; revision: number; status: string; verified: boolean; basis: string; selected: boolean }[]; schemes: { id: string; code: string; name: string; status: string }[]; existing: { id: string; run_type: string; version: number; status: string }[]; app_mode: string }

function monthsAround(today = new Date()): string[] {
  const out: string[] = [];
  for (let i = -1; i <= 3; i++) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

function CreateRunDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string, job?: string) => void }) {
  const { session } = useSession();
  const months = React.useMemo(() => monthsAround(session ? new Date(session.now) : new Date()), [session]);
  const [period, setPeriod] = React.useState(months[2] ?? months[0]);
  const opts = useApi<Options>(open ? `/payroll-runs/options${qs({ period })}` : null);
  const [form, setForm] = React.useState({ run_type: "regular", pay_group_id: "", snapshot_id: "", policy: "", pack: "", payment_date: "", calc_mode: "demo", schemes: [] as string[] });
  React.useEffect(() => {
    const o = opts.data;
    if (!o) return;
    setForm((f) => ({ ...f, pay_group_id: o.pay_groups[0]?.id ?? "", snapshot_id: o.snapshots[0]?.id ?? "", policy: o.policies.find((p) => p.usable)?.id ?? "", pack: o.rule_packs.find((p) => p.selected)?.id ?? "", payment_date: o.payment_date, calc_mode: o.app_mode === "live" ? "live" : "demo" }));
  }, [opts.data]);
  const act = useAction(async (key: string) => api.post<{ run_id: string; job_id: string; version: number }>("/payroll-runs", { pay_group_id: form.pay_group_id, earning_period: period, payment_date: form.payment_date, snapshot_id: form.run_type === "regular" ? form.snapshot_id || null : null, policy_revision_id: form.policy, rule_pack_revision_ids: [form.pack], run_type: form.run_type, calc_mode: form.calc_mode, variable_scheme_ids: form.run_type === "off_cycle" ? form.schemes : undefined, calculate: true }, key));
  const snap = opts.data?.snapshots.find((s) => s.id === form.snapshot_id);
  const pack = opts.data?.rule_packs.find((p) => p.id === form.pack);
  const missing = !form.pay_group_id ? "Chọn nhóm lương" : form.run_type === "regular" && !form.snapshot_id ? "Chưa có snapshot bảng công cho kỳ này" : !form.policy ? "Chưa có chính sách đang hiệu lực" : !form.pack ? "Chọn bộ quy tắc" : form.run_type === "off_cycle" && !form.schemes.length ? "Chọn ít nhất một quy chế" : null;
  return (
    <Modal open={open} onClose={onClose} title="Tạo kỳ lương" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" icon={<Calculator className="h-4 w-4" />} loading={act.pending} disabledReason={missing} onClick={async () => { const r = await act.run(); if (r) onCreated(r.data.run_id, r.data.job_id); }}>Tạo và tính (job)</Button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Field label="Kỳ hưởng" htmlFor="g4-period"><Select id="g4-period" value={period} onChange={(e) => setPeriod(e.target.value)}>{months.map((m) => <option key={m} value={m}>{periodLabel(m)}</option>)}</Select></Field>
          <Field label="Loại kỳ" htmlFor="g4-type"><Select id="g4-type" value={form.run_type} onChange={(e) => setForm({ ...form, run_type: e.target.value })}><option value="regular">Lương chính</option><option value="off_cycle">Ngoài chu kỳ (chỉ khoản biến đổi)</option></Select></Field>
          <Field label="Ngày trả" htmlFor="g4-pay"><Input id="g4-pay" type="date" value={form.payment_date} onChange={(e) => setForm({ ...form, payment_date: e.target.value })} /></Field>
        </div>
        {opts.loading ? <p className="text-sm text-muted">Đang tải lựa chọn…</p> : opts.error ? <Notice tone="danger">{opts.error.message}</Notice> : opts.data ? (
          <>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Field label="Nhóm lương" htmlFor="g4-pg"><Select id="g4-pg" value={form.pay_group_id} onChange={(e) => setForm({ ...form, pay_group_id: e.target.value })}>{opts.data.pay_groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select></Field>
              {form.run_type === "regular" ? (
                <Field label="Snapshot bảng công" htmlFor="g4-snap" hint={snap ? (snap.kind === "locked" ? "Đã khoá: đủ điều kiện chạy thật" : "Bản xem trước: chỉ tính thử có nhãn; không gửi duyệt được") : "Chưa có snapshot"}>
                  <Select id="g4-snap" value={form.snapshot_id} onChange={(e) => setForm({ ...form, snapshot_id: e.target.value })}>{opts.data.snapshots.length ? opts.data.snapshots.map((s) => <option key={s.id} value={s.id}>{s.kind === "locked" ? "Đã khoá" : "Xem trước"} · {s.id} · {dateTime(s.created_at)}</option>) : <option value="">Chưa có</option>}</Select>
                </Field>
              ) : (
                <fieldset className="rounded-md border border-border p-3"><legend className="px-1 text-sm font-semibold text-navy">Quy chế khoản biến đổi</legend>{opts.data.schemes.map((s) => <label key={s.id} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={form.schemes.includes(s.id)} onChange={(e) => setForm({ ...form, schemes: e.target.checked ? [...form.schemes, s.id] : form.schemes.filter((x) => x !== s.id) })} />{s.name}</label>)}</fieldset>
              )}
              <Field label="Chính sách lương" htmlFor="g4-pol" hint="Bản nháp chỉ dùng để so sánh trong chạy thử, không dùng cho kỳ lương">
                <Select id="g4-pol" value={form.policy} onChange={(e) => setForm({ ...form, policy: e.target.value })}>{opts.data.policies.map((p) => <option key={p.id} value={p.id} disabled={!p.usable}>{p.name} (r{p.revision}{p.usable ? "" : ` · ${p.status === "draft" ? "nháp" : "không hiệu lực"}`})</option>)}</Select>
              </Field>
              <Field label="Bộ quy tắc thuế/BH" htmlFor="g4-pack" hint={pack ? `Chọn theo ${pack.basis === "payment_date" ? "ngày chi trả" : "kỳ hưởng"}${pack.verified ? "" : " · chưa xác minh: chỉ minh hoạ"}` : undefined}>
                <Select id="g4-pack" value={form.pack} onChange={(e) => setForm({ ...form, pack: e.target.value })}>{opts.data.rule_packs.map((p) => <option key={p.id} value={p.id} disabled={p.status === "draft" || p.status === "needs_review"}>{p.name} (r{p.revision}, {p.status}{p.selected ? ", đúng hiệu lực" : ""})</option>)}</Select>
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-semibold text-navy">Chế độ tính</span>
              <SegmentedControl label="Chế độ tính" value={form.calc_mode as "demo" | "live"} onChange={(v) => setForm({ ...form, calc_mode: v })} options={[{ key: "demo", label: "Minh hoạ (có nhãn)" }, { key: "live", label: "Chạy thật (kiểm tra chặt)" }]} />
            </div>
            {form.calc_mode === "live" ? <Notice tone="warning" title="Chạy thật">Máy chủ sẽ từ chối nếu bảng công chưa khoá hoặc bộ quy tắc chưa được chuyên viên xác minh.</Notice> : <Notice tone="info">Chế độ minh hoạ: kết quả gắn nhãn khi bộ quy tắc chưa xác minh hoặc bảng công chưa khoá.</Notice>}
            {opts.data.existing.length ? <p className="text-xs text-muted">Kỳ hiện có: {opts.data.existing.map((x) => `${x.run_type === "regular" ? "chính" : "ngoài chu kỳ"} v${x.version} (${x.status})`).join(", ")}. Tạo kỳ chính mới sẽ thay thế phiên bản chưa khoá và làm mất hiệu lực phê duyệt của nó.</p> : null}
          </>
        ) : null}
        <p className="text-xs text-muted">Danh sách người và đầu vào (input manifest) được dựng ở máy chủ; không nhập số tiền từ trình duyệt.</p>
      </div>
    </Modal>
  );
}

function RunDetailView({ runId, f, setF, onBack, onOpen, initialJob }: { runId: string; f: Record<string, string>; setF: (p: Record<string, string | null>) => void; onBack: () => void; onOpen: (id: string, job?: string) => void; initialJob: string | null }) {
  const { can } = useSession();
  const toast = useToast();
  const state = useApi<RunDetail>(`/payroll-runs/${runId}`);
  const [jobId, setJobId] = React.useState<string | null>(initialJob);
  React.useEffect(() => {
    const r = state.data?.run;
    if (r && r.status === "calculating" && r.calc_job?.id && !jobId) setJobId(r.calc_job.id);
  }, [state.data, jobId]);
  const job = useJob(jobId, (j) => { state.reload(); toast.push({ tone: j.state === "done" ? "success" : "danger", title: j.state === "done" ? "Đã tính xong kỳ lương" : "Tính kỳ không thành công", detail: j.error ?? undefined }); });
  const [compare, setCompare] = React.useState(false);
  const [submit, setSubmit] = React.useState(false);
  const calc = useAction(async (key: string, r: RunSummary) => api.post<{ run_id: string; job_id: string; version: number }>(`/payroll-runs/${r.id}/calculate`, { expected_version: r.version }, key), { silent: true });
  const send = useAction(async (key: string, r: RunSummary, note: string) => api.post<{ approval_id: string }>(`/payroll-runs/${r.id}/submit`, { expected_version: r.version, expected_run_hash: r.run_hash, note: note || undefined }, key));
  const onCalc = async (r: RunSummary) => {
    const res = await calc.run(r);
    if (res) {
      if (res.data.run_id !== r.id) {
        toast.push({ tone: "info", title: `Đang tính phiên bản v${res.data.version}`, detail: "Phiên bản cũ bị thay thế, phê duyệt cũ mất hiệu lực" });
        onOpen(res.data.run_id, res.data.job_id);
      } else setJobId(res.data.job_id);
      return;
    }
  };
  const err = calc.error as ApiError | null;
  return (
    <div className="space-y-5">
      <ApiState state={state}>
        {(d) => {
          const r = d.run;
          const pendingCheck = r.approvals.find((a) => a.kind === "payroll_check" && a.state === "pending");
          const calcReason = !can("payroll.calculate") ? "Chỉ C&B được tính" : r.superseded_by ? "Đã có phiên bản mới" : r.status === "locked" ? "Kỳ đã khoá: dùng yêu cầu điều chỉnh (delta)" : r.status === "calculating" ? "Đang tính" : r.status === "cancelled" ? "Kỳ đã huỷ" : null;
          const submitReason = !can("payroll.calculate") ? "Chỉ người lập được gửi kiểm tra" : r.superseded_by ? "Đã có phiên bản mới" : r.status !== "calculated" ? `Chỉ gửi khi kỳ ở trạng thái Đã tính (hiện: ${r.status_label})` : pendingCheck ? "Đang chờ người kiểm tra" : null;
          const filtered = d.employees.filter((e) => (!f.q || `${e.employee_code} ${e.full_name}`.toLowerCase().includes(f.q.toLowerCase())) && (!f.unit || e.unit_id === f.unit) && (!f.st || e.status === f.st));
          const redacted = (state.meta?.redacted_fields ?? []).includes("gross");
          const openIssues = d.issues.filter((i) => i.status === "open");
          return (
            <>
              <PageHeader
                title="Kỳ tính lương và bảng lương tổng"
                subtitle="Tính payroll từ snapshot, hồ sơ hiệu lực và dữ liệu biến đổi đã duyệt."
                actions={<>
                  <Button icon={<Play className="h-4 w-4" />} loading={calc.pending} disabledReason={calcReason} onClick={() => onCalc(r)}>{r.status === "draft" || r.status === "failed" ? "Tính thử" : "Tính lại (phiên bản mới)"}</Button>
                  <Button icon={<ArrowLeftRight className="h-4 w-4" />} onClick={() => setCompare(true)} disabledReason={r.totals ? null : "Chưa có kết quả tính"}>So sánh lần chạy</Button>
                  <Button variant="primary" icon={<Send className="h-4 w-4" />} disabledReason={submitReason} onClick={() => setSubmit(true)}>Gửi kiểm tra</Button>
                </>}
              />
              <button type="button" onClick={onBack} className="-mt-3 inline-flex items-center gap-1.5 text-sm text-muted hover:text-primary"><ArrowLeft className="h-4 w-4" aria-hidden />Danh sách kỳ tính lương</button>
              {err && err.status !== 401 ? (
                <Notice tone="danger" title={err.message}>
                  Mã {err.code}{err.requestId ? ` · yêu cầu ${err.requestId}` : ""}.
                  {typeof err.details?.current_run_id === "string" ? <Button size="sm" variant="link" onClick={() => onOpen(String(err.details!.current_run_id))}> Mở phiên bản mới</Button> : null}
                </Notice>
              ) : null}
              <JobBanner job={job} label={`Tính kỳ ${r.title}`} />
              {r.superseded_by ? <Notice tone="warning" title="Phiên bản này đã bị thay thế">Mọi phê duyệt gắn với phiên bản này đã mất hiệu lực. <Button size="sm" variant="link" onClick={() => onOpen(r.superseded_by!)}>Mở phiên bản mới</Button></Notice> : null}
              {r.status === "failed" ? <Notice tone="danger" title="Lần tính gần nhất không thành công">{r.failure_reason ?? "Không rõ lý do"}. Chưa có kết quả nào được ghi; có thể tính lại.</Notice> : null}
              <section className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-surface p-5 shadow-card lg:grid-cols-[1.3fr_1fr_1fr_1fr]">
                <div className="flex items-start gap-3">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary"><CalendarDays className="h-6 w-6" aria-hidden /></span>
                  <div className="min-w-0">
                    <p className="text-lg font-extrabold text-navy">{r.title}</p>
                    <p className="text-sm text-muted">{r.run_type === "regular" ? "Lương chính" : "Ngoài chu kỳ"} · {r.population_count} nhân sự · v{r.version}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1"><RunStatus status={r.status} superseded={Boolean(r.superseded_by)} /><DemoRuleBadge show={r.demo_unverified} />{r.calc_mode === "live" ? <StatusBadge tone="info">Chạy thật</StatusBadge> : <StatusBadge tone="neutral">Minh hoạ</StatusBadge>}</div>
                  </div>
                </div>
                <BigMoney label="Tổng lương gross" icon={<Coins className="h-5 w-5" aria-hidden />}><Money value={r.totals?.gross} /></BigMoney>
                <BigMoney label="Tổng khấu trừ (BH NLĐ + thuế + khác)" icon={<Wallet className="h-5 w-5" aria-hidden />}><Money value={r.totals?.deductions} /></BigMoney>
                <BigMoney label="Tổng thực lĩnh" tone="primary" icon={<Wallet className="h-5 w-5" aria-hidden />}><Money value={r.totals?.net} /></BigMoney>
              </section>
              <section className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-surface px-5 py-4 text-sm md:grid-cols-3 xl:grid-cols-6">
                <div><p className="text-muted">Kỳ lương</p><p className="font-semibold text-navy">{periodLabel(r.period)}</p></div>
                <div><p className="text-muted">Ngày công tính lương</p><p className="font-semibold text-navy">{date(r.earning_from)} đến {date(r.earning_to)}</p></div>
                <div><p className="text-muted">Nguồn dữ liệu</p><p className="font-semibold text-navy">{r.calc_scope === "variable_only" ? "Khoản biến đổi đã duyệt" : r.snapshot?.locked ? "Snapshot bảng công đã khoá" : "Snapshot xem trước (chưa khoá)"}</p></div>
                <div><p className="text-muted">Chi phí doanh nghiệp</p><p className="font-semibold text-navy"><Money value={r.totals?.employer_cost} short /></p><p className="text-[11px] text-muted">Gồm BH doanh nghiệp đóng; khác thực lĩnh</p></div>
                <div><p className="text-muted">Phiên bản</p><p className="font-semibold text-navy">v{r.version}{r.superseded_by ? "" : " (mới nhất)"}</p></div>
                <div><p className="text-muted">Cập nhật lần cuối</p><p className="font-semibold text-navy">{dateTime(r.calculated_at ?? r.updated_at)}</p></div>
              </section>
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <Card>
                <Tabs value={(f.tab || "issues") as "issues" | "diff" | "inputs"} onChange={(v) => setF({ tab: v })} tabs={[{ key: "issues", label: `Ngoại lệ (${openIssues.length})` }, { key: "diff", label: "Chênh lệch" }, { key: "inputs", label: "Dữ liệu đầu vào" }]} />
                <div className="mt-4 space-y-3">
                  <Notice tone="info" title="Quy tắc">Tính lại tạo phiên bản mới; không coi bảng đã duyệt là đã chuyển tiền. {r.payment_note}.</Notice>
                  {f.tab === "diff" ? <CompareBody runId={r.id} /> : f.tab === "inputs" ? <InputsTab d={d} /> : <IssuesList issues={d.issues} runId={r.id} />}
                </div>
              </Card>
              <Card title={`Danh sách nhân sự (${filtered.length}/${d.employees.length})`} subtitle={redacted ? "Số tiền cá nhân đã ẩn theo quyền của bạn (máy chủ không gửi)" : "Bấm một dòng để mở phiếu tính và giải thích công thức"} actions={
                <div className="flex flex-wrap gap-2">
                  <label className="relative block"><span className="sr-only">Tìm nhân sự</span><Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden /><Input className="w-56 pl-8" placeholder="Tìm nhân sự trong bảng lương" value={f.q} onChange={(e) => setF({ q: e.target.value })} /></label>
                  <Select aria-label="Lọc đơn vị" className="w-44" value={f.unit} onChange={(e) => setF({ unit: e.target.value })}><option value="">Tất cả đơn vị</option>{d.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>
                  <Select aria-label="Lọc trạng thái dữ liệu" className="w-44" value={f.st} onChange={(e) => setF({ st: e.target.value })}><option value="">Tất cả trạng thái</option><option value="ok">Hợp lệ</option><option value="warning">Cần kiểm tra</option><option value="blocker">Bị chặn</option></Select>
                </div>
              }>
                <DataTable
                  rows={filtered}
                  rowKey={(e) => e.calculation_id}
                  columns={[
                    { key: "code", header: "Mã nhân sự", sticky: true, cell: (e) => <Link className="font-semibold text-primary hover:underline" href={`/payroll/runs/${r.id}/employees/${e.employment_id}`}>{e.employee_code}</Link> },
                    { key: "name", header: "Họ và tên", cell: (e) => e.full_name },
                    { key: "unit", header: "Đơn vị", cell: (e) => e.unit_name ?? "N/A" },
                    { key: "gross", header: "Lương gross", align: "right", cell: (e) => <Money value={e.gross} redacted={redacted} /> },
                    { key: "ded", header: "Khấu trừ", align: "right", cell: (e) => <Money value={e.deductions} redacted={redacted} /> },
                    { key: "net", header: "Thực nhận", align: "right", cell: (e) => <Money value={e.net} redacted={redacted} className={e.net && Number(e.net) < 0 ? "font-bold text-danger" : undefined} /> },
                    { key: "st", header: "Trạng thái dữ liệu", cell: (e) => e.status === "ok" ? <StatusBadge tone="success">Hợp lệ</StatusBadge> : e.status === "warning" ? <StatusBadge tone="warning" title={e.issue_codes.join(", ")}>Cần kiểm tra</StatusBadge> : <StatusBadge tone="danger" title={e.issue_codes.join(", ")}>Bị chặn</StatusBadge> }
                  ]}
                  mobileCard={(e) => <Link href={`/payroll/runs/${r.id}/employees/${e.employment_id}`} className="block"><p className="font-semibold text-navy">{e.employee_code} · {e.full_name}</p><p className="text-sm">Thực nhận <Money value={e.net} redacted={redacted} /></p></Link>}
                  footer={{ total: filtered.length, source: `Engine ${r.engine_version ?? "chưa tính"}`, asOf: r.calculated_at ? dateTime(r.calculated_at) : null }}
                  empty={<EmptyState title={r.status === "draft" ? "Kỳ chưa được tính" : "Không có nhân sự khớp bộ lọc"} description={r.status === "draft" ? "Bấm Tính thử để chạy engine (job xử lý nền)." : undefined} />}
                />
              </Card>
              <Drawer open={compare} onClose={() => setCompare(false)} title="So sánh lần chạy" width={720}><CompareBody runId={r.id} full /></Drawer>
              <ConfirmDialog open={submit} onClose={() => setSubmit(false)} title="Gửi kiểm tra bảng lương" confirmLabel="Gửi người kiểm tra" loading={send.pending} onConfirm={async (note) => { const res = await send.run(r, note); if (res) { setSubmit(false); toast.push({ tone: "success", title: "Đã gửi kiểm tra", detail: "Người kiểm tra duyệt tại màn Đối soát và kiểm tra bảng lương" }); state.reload(); } }} description={
                <div className="space-y-2">
                  <KeyValue items={[{ label: "Kỳ", value: `${r.title} (v${r.version})` }, { label: "Mã phiên bản", value: <Hash value={r.run_hash} /> }, { label: "Tổng thực lĩnh", value: <Money value={r.totals?.net} /> }, { label: "Vấn đề mở", value: `${r.open_issues.blocker} chặn · ${r.open_issues.warning} cảnh báo` }]} />
                  {r.open_issues.blocker || r.open_issues.warning ? <Notice tone="warning">Người kiểm tra không duyệt được khi còn lỗi chặn hoặc cảnh báo chưa xử lý.</Notice> : null}
                  <p className="text-xs text-muted">Người lập không được tự kiểm tra; phê duyệt gắn với mã phiên bản này, tính lại sẽ làm mất hiệu lực.</p>
                </div>
              } />
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function IssuesList({ issues, runId }: { issues: Issue[]; runId: string }) {
  if (!issues.length) return <EmptyState title="Không có ngoại lệ" />;
  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {issues.slice(0, 50).map((i) => (
        <li key={i.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-sm">
          <div className="min-w-0">
            <p className="font-semibold text-navy">{ISSUE_LABEL[i.code] ?? i.code}{i.employee_code ? ` · ${i.employee_code} ${i.full_name ?? ""}` : " · cả kỳ"}</p>
            <p className="text-muted">{i.message}</p>
            {i.resolution ? <p className="text-xs text-muted">Xử lý: {i.resolution}</p> : null}
          </div>
          <div className="flex items-center gap-2"><SeverityBadge severity={i.severity} /><IssueStatus status={i.status} />{i.employment_id ? <Link className="text-xs font-semibold text-primary hover:underline" href={`/payroll/runs/${runId}/employees/${i.employment_id}`}>Mở trace</Link> : null}</div>
        </li>
      ))}
      {issues.length > 50 ? <li className="px-4 py-2 text-xs text-muted">Còn {issues.length - 50} mục; xem đầy đủ ở màn Đối soát và kiểm tra.</li> : null}
    </ul>
  );
}

function InputsTab({ d }: { d: RunDetail }) {
  const i = d.inputs;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <KeyValue items={[
        { label: "Snapshot bảng công", value: i.snapshot ? <span>{i.snapshot.id} · {i.snapshot.kind === "locked" ? "đã khoá" : "xem trước"}</span> : "Không dùng" },
        { label: "Mã khoá bảng công", value: <Hash value={i.snapshot?.lock_hash} /> },
        { label: "Chính sách", value: i.policy ? `${i.policy.name} (r${i.policy.revision})` : "N/A" },
        { label: "Cách tính", value: i.policy ? `${STRATEGY[i.policy.strategy] ?? i.policy.strategy}; làm tròn ${i.policy.rounding.unit} đ (${i.policy.rounding.mode}) ở từng dòng` : "N/A" },
        { label: "Bộ quy tắc", value: i.rule_packs.map((p) => `${p.id} r${p.revision}${p.verified ? "" : " (chưa xác minh)"}`).join(", ") },
        { label: "Mã đầu vào", value: <Hash value={d.run.input_hash} /> },
        { label: "Mã phiên bản bảng lương", value: <Hash value={d.run.run_hash} /> },
        { label: "Mã người nhận", value: <Hash value={d.run.beneficiary_hash} /> }
      ]} />
      <div className="space-y-3">
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Khoản biến đổi trong kỳ theo trạng thái</p>
          <ul className="text-sm">{i.earnings_by_state.map((e) => <li key={e.state}>{e.state === "approved" ? "Đã duyệt (được tính)" : e.state === "paid" ? "Đã chi ở kỳ khác" : e.state === "earned" ? "Phát sinh, chưa duyệt (không tính)" : e.state}: {e.n}</li>)}</ul>
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold text-navy">Lịch sử phiên bản</p>
          <ul className="space-y-1 text-sm">{d.versions.map((v) => <li key={v.id} className="flex flex-wrap items-center gap-2"><span className="font-semibold">v{v.version}</span><RunStatus status={v.status} superseded={Boolean(v.superseded_by)} /><Hash value={v.run_hash} /><span className="text-xs text-muted">{dateTime(v.calculated_at ?? v.created_at)}</span></li>)}</ul>
        </div>
      </div>
    </div>
  );
}

interface CompareData { base: { id: string; title: string; version: number; period: string } | null; target: { id: string; title: string; version: number }; components: { code: string; label: string; category: string; base_amount: string | null; target_amount: string | null; delta: string }[]; totals: { key: string; base: string | null; target: string | null; delta: string | null }[]; employees: { employment_id: string; employee_code: string; base_net: string | null; target_net: string | null; delta_net: string }[] }
const TOTAL_LABEL: Record<string, string> = { gross: "Gross", net: "Thực lĩnh", insurance_employee: "BH người lao động", pit: "Thuế TNCN", employer_cost: "Chi phí doanh nghiệp", payable: "Phải trả" };

function CompareBody({ runId, full }: { runId: string; full?: boolean }) {
  const state = useApi<CompareData>(`/payroll-runs/${runId}/compare`);
  return (
    <ApiState state={state}>
      {(c) => !c.base ? <EmptyState title="Chưa có lần chạy hoặc kỳ trước để so sánh" /> : (
        <div className="space-y-4">
          <p className="text-sm text-muted">So sánh <b>{c.target.title} v{c.target.version}</b> với <b>{c.base.title} v{c.base.version}</b> theo thành phần (không chỉ tổng gross).</p>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="bg-table-head"><tr><th className="px-3 py-2 text-left">Thành phần</th><th className="px-3 py-2 text-right">Lần trước</th><th className="px-3 py-2 text-right">Lần này</th><th className="px-3 py-2 text-right">Chênh lệch</th></tr></thead>
              <tbody>
                {c.totals.map((x) => <tr key={x.key} className="border-t border-border bg-subtle/40 font-semibold"><td className="px-3 py-2">{TOTAL_LABEL[x.key] ?? x.key}</td><td className="px-3 py-2 text-right"><Money value={x.base} /></td><td className="px-3 py-2 text-right"><Money value={x.target} /></td><td className="px-3 py-2 text-right"><Money value={x.delta} /></td></tr>)}
                {c.components.filter((x) => full || x.delta !== "0").map((x) => <tr key={x.code} className="border-t border-border"><td className="px-3 py-2">{x.label} <span className="text-xs text-muted">({x.code})</span></td><td className="px-3 py-2 text-right"><Money value={x.base_amount} /></td><td className="px-3 py-2 text-right"><Money value={x.target_amount} /></td><td className="px-3 py-2 text-right"><Money value={x.delta} /></td></tr>)}
              </tbody>
            </table>
          </div>
          {full ? (
            state.meta?.redacted_fields?.includes("employees") ? <p className="text-xs text-muted">Chênh lệch theo người đã ẩn theo quyền.</p> : (
              <div>
                <p className="mb-1 text-sm font-semibold text-navy">Người chênh nhiều nhất (thực lĩnh)</p>
                <ul className="divide-y divide-border rounded-lg border border-border text-sm">{c.employees.map((e) => <li key={e.employment_id} className="flex justify-between px-3 py-2"><span>{e.employee_code}</span><span><Money value={e.base_net} /> → <Money value={e.target_net} /> (<Money value={e.delta_net} />)</span></li>)}</ul>
              </div>
            )
          ) : null}
        </div>
      )}
    </ApiState>
  );
}
