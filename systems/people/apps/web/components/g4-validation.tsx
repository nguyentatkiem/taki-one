"use client";
/**
 * G4 · S25 Đối soát và kiểm tra bảng lương: kiểm tra đủ người/thành phần/hiệu lực/ngân hàng/biến động/net âm/đầu vào đổi,
 * đối soát tổng, danh sách vấn đề (blocker không bỏ qua được; cảnh báo chấp nhận có lý do), giao xử lý, chạy lại kiểm tra,
 * quyết định kiểm tra của checker (người lập không tự kiểm tra), chạy song song với hệ thống cũ.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Download, FileUp, Layers, ListChecks, MinusCircle, RefreshCw, Scale, ShieldCheck, UserPlus, Users } from "lucide-react";
import { Button, Card, CheckList, DataTable, Drawer, EmptyState, Field, Input, KeyValue, Modal, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog, Money, useStepUp } from "@/components/common";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dateTime, percent, periodLabel } from "@/lib/format";
import { DemoRuleBadge, Hash, ISSUE_LABEL, IssueStatus, RunStatus, SeverityBadge, downloadFile } from "./g4-common";
import type { RunSummary } from "./g4-runs";

interface VIssue { id: string; calculation_id: string | null; employment_id: string | null; employee_code: string | null; full_name: string | null; severity: string; code: string; message: string; status: string; waivable: boolean; resolution: string | null; resolved_by: string | null; resolved_at: string | null; assigned_to: { id: string; name: string } | null; expected: string | null; actual: string | null; version: number }
interface VView {
  run: RunSummary;
  runs: { id: string; title: string; period: string; version: number; status: string; run_type: string }[];
  population: { total: number; passed: number; blocked: number; warned: number; pass_rate: number | null };
  checks: { code: string; label: string; status: "pass" | "warn" | "fail"; open: number; accepted: number; total: number; severity: string }[];
  reconciliation: { prior: { run_id: string; period: string; gross: string | null; net: string | null } | null; current: { gross: string | null; net: string | null }; delta_gross: string | null; balance: { gross: string; reimbursements: string; insurance_employee: string; pit: string; deductions: string; net: string; computed_net: string; matches: boolean; totals_match: boolean } };
  issue_groups: { code: string; severity: string; open: number; total: number; message: string }[];
  issues: VIssue[];
  approval: { check: { id: string; state: string; subject_hash: string; requested_by: string } | null; approve: { id: string; state: string } | null; blocked_reasons: string[] };
  steps: { key: string; label: string; state: "done" | "current" | "pending"; detail: string }[];
  last_validation: { id: string; ran_at: string; ran_by: string; blockers: number; warnings: number; run_version: number } | null;
  assignees: { id: string; name: string; roles: string[] }[];
}

export function ValidationScreen() {
  const [f, setF] = useUrlState({ run: "", sev: "open" });
  const { can, session } = useSession();
  const toast = useToast();
  const state = useApi<VView | { run: null; runs: [] }>(`/payroll-validations${qs({ run_id: f.run || null })}`);
  const stepUp = useStepUp();
  const [decide, setDecide] = React.useState(false);
  const [accept, setAccept] = React.useState<VIssue | null>(null);
  const [assign, setAssign] = React.useState<VIssue | null>(null);
  const rerun = useAction(async (key: string, r: RunSummary) => api.post<{ result: { inserted: number; resolved: number; drift: number; invalidated: number } }>("/payroll-validations", { run_id: r.id, expected_version: r.version }, key));
  const check = useAction(async (key: string, r: RunSummary, decision: "approved" | "rejected", reason: string) => api.post(`/payroll-runs/${r.id}/check`, { decision, expected_run_hash: r.run_hash, reason: reason || undefined }, key));
  return (
    <div className="space-y-5">
      <ApiState state={state}>
        {(v) => {
          if (!v.run) return <><PageHeader title="Đối soát và kiểm tra bảng lương" /><EmptyState title="Chưa có kỳ lương để kiểm tra" description="Tạo và tính kỳ ở màn Kỳ tính lương." /></>;
          const r = v.run;
          const isMaker = r.maker.id === session?.user.id;
          const pending = v.approval.check?.state === "pending";
          const blocked = v.approval.blocked_reasons;
          const approveReason = !can("payroll.check") ? "Chỉ người kiểm tra (kế toán) được quyết định" : isMaker ? "Người lập không được tự kiểm tra" : !pending ? (r.status === "checked" ? "Đã kiểm tra; chờ người duyệt cuối" : "Kỳ chưa được gửi kiểm tra") : null;
          const rerunReason = !(can("payroll.calculate") || can("payroll.check")) ? "Thiếu quyền" : r.superseded_by ? "Đã có phiên bản mới" : !["calculated", "checked", "approved"].includes(r.status) ? `Không chạy lại ở trạng thái ${r.status_label}` : null;
          const shown = v.issues.filter((i) => (f.sev === "open" ? i.status === "open" : f.sev === "blocker" ? i.severity === "blocker" : f.sev === "warning" ? i.severity === "warning" : true));
          const openGroups = v.issue_groups.filter((g) => g.open > 0);
          const doRerun = async () => {
            const res = await rerun.run(r);
            if (res) {
              toast.push({ tone: res.data.result.invalidated ? "warning" : "success", title: "Đã chạy lại kiểm tra", detail: `${res.data.result.inserted} vấn đề mới, ${res.data.result.resolved} tự đóng${res.data.result.drift ? `, ${res.data.result.drift} người đổi đầu vào (cần tính lại)` : ""}` });
              state.reload();
            }
          };
          return (
            <>
              <PageHeader
                title="Đối soát và kiểm tra bảng lương"
                subtitle="Phát hiện sai khác, thiếu đầu vào và kiểm tra tổng; chuyên viên xử lý ngoại lệ."
                badges={<DemoRuleBadge show={r.demo_unverified} />}
                actions={<>
                  <Select aria-label="Chọn kỳ lương" className="w-64" value={r.id} onChange={(e) => setF({ run: e.target.value })}>{v.runs.map((x) => <option key={x.id} value={x.id}>{x.title} · v{x.version} ({x.status})</option>)}</Select>
                  <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} loading={rerun.pending} disabledReason={rerunReason} onClick={doRerun}>Chạy lại kiểm tra</Button>
                </>}
              />
              <Notice tone="warning" title="Cảnh báo không tự sửa;">blocker chặn duyệt nhưng không âm thầm xoá nhân viên khỏi kỳ.</Notice>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                <Tile icon={<Users className="h-6 w-6" />} label="Số nhân sự trong kỳ" value={v.population.total} sub={periodLabel(r.period)} />
                <Tile icon={<CheckCircle2 className="h-6 w-6" />} tone="success" label="Đạt kiểm tra" value={v.population.passed} sub={v.population.pass_rate === null ? "N/A" : percent(v.population.pass_rate)} />
                <Tile icon={<MinusCircle className="h-6 w-6" />} tone="danger" label="Bị chặn (blocker)" value={v.population.blocked} sub={v.population.total ? percent(v.population.blocked / v.population.total) : "N/A"} />
                <Tile icon={<Layers className="h-6 w-6" />} tone="ai" label="Vấn đề phát hiện" value={openGroups.reduce((a, g) => a + g.open, 0)} sub={`${openGroups.length} loại vấn đề`} />
                <div className="flex flex-col justify-center gap-2 rounded-lg border border-border bg-surface p-4 shadow-card">
                  <Button variant="primary" icon={<ShieldCheck className="h-4 w-4" />} disabledReason={approveReason} onClick={() => setDecide(true)}>Quyết định kiểm tra</Button>
                  <p className="text-center text-xs text-muted">{pending ? (blocked.length ? `Đang bị chặn bởi ${blocked.length} vấn đề` : "Sẵn sàng duyệt kiểm tra") : r.status === "checked" ? "Chờ người duyệt cuối" : "Chưa gửi kiểm tra"}</p>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card title="Đối soát tổng quỹ lương (Gross)" icon={<Scale className="h-5 w-5" />}>
                  <KeyValue items={[{ label: v.reconciliation.prior ? `Tổng gross kỳ trước (${periodLabel(v.reconciliation.prior.period)})` : "Tổng gross kỳ trước", value: <Money value={v.reconciliation.prior?.gross} short /> }, { label: `Tổng gross kỳ này (${periodLabel(r.period)})`, value: <Money value={v.reconciliation.current.gross} short /> }]} />
                  <div className="mt-2 flex items-center justify-between rounded-md bg-primary-soft px-3 py-2 font-bold"><span className="text-navy">Chênh lệch</span><span className="text-primary"><Money value={v.reconciliation.delta_gross} short /></span></div>
                </Card>
                <Card title="Kiểm tra tổng (Cân đối)" icon={<ListChecks className="h-5 w-5" />}>
                  {v.reconciliation.balance.matches && v.reconciliation.balance.totals_match ? (
                    <div className="flex items-start gap-3 rounded-lg border border-success/30 bg-success-soft p-4"><CheckCircle2 className="h-8 w-8 text-success" aria-hidden /><div><p className="text-lg font-bold text-success">Khớp (reconcile)</p><p className="text-sm text-text">Tổng Gross + hoàn ứng − BH − thuế − khấu trừ khác = Tổng thực lĩnh; tổng kỳ bằng tổng từng người.</p></div></div>
                  ) : (
                    <div className="flex items-start gap-3 rounded-lg border border-danger/30 bg-danger-soft p-4"><AlertTriangle className="h-8 w-8 text-danger" aria-hidden /><div><p className="text-lg font-bold text-danger">Không khớp</p><p className="text-sm">Thực lĩnh tính lại <Money value={v.reconciliation.balance.computed_net} /> khác tổng <Money value={v.reconciliation.balance.net} />.</p></div></div>
                  )}
                </Card>
                <Card title="Tiến trình kiểm tra" icon={<Layers className="h-5 w-5" />}>
                  <ol className="space-y-3">
                    {v.steps.map((s) => (
                      <li key={s.key} className="flex items-start gap-3">
                        <span className={cn("mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2", s.state === "done" ? "border-success bg-success text-white" : s.state === "current" ? "border-primary text-primary" : "border-border-strong text-muted")} aria-hidden>{s.state === "done" ? "✓" : ""}</span>
                        <div><p className={cn("font-semibold", s.state === "pending" ? "text-muted" : "text-navy")}>{s.label}</p><p className="text-xs text-muted">{s.detail}</p></div>
                      </li>
                    ))}
                  </ol>
                </Card>
              </div>
              <Card title="Danh mục kiểm tra" subtitle={v.last_validation ? `Lần chạy gần nhất ${dateTime(v.last_validation.ran_at)} bởi ${v.last_validation.ran_by}` : "Kiểm tra lúc tính kỳ"}>
                <CheckList items={v.checks.map((c) => ({ ok: c.status === "pass", label: `${c.label}${c.status === "warn" ? " (cảnh báo)" : ""}`, detail: c.total ? `${c.open} đang mở · ${c.accepted} chấp nhận có lý do · ${c.total} phát hiện` : "Không phát hiện" }))} />
              </Card>
              <Card title={`Các vấn đề cần xử lý (${v.issues.filter((i) => i.status === "open").length})`} icon={<AlertTriangle className="h-5 w-5" />} actions={<>
                <Select aria-label="Lọc vấn đề" className="w-44" value={f.sev} onChange={(e) => setF({ sev: e.target.value })}><option value="open">Đang mở</option><option value="blocker">Lỗi chặn</option><option value="warning">Cảnh báo</option><option value="all">Tất cả</option></Select>
                <Link href={`/payroll/runs?run=${r.id}&tab=diff`} className="inline-flex h-10 items-center rounded-md border border-border-strong px-4 text-sm font-semibold text-navy hover:bg-subtle">Mở sai khác</Link>
                <Button icon={<RefreshCw className="h-4 w-4" />} loading={rerun.pending} disabledReason={rerunReason} onClick={doRerun}>Chạy lại kiểm tra</Button>
              </>}>
                <DataTable
                  rows={shown}
                  rowKey={(i) => i.id}
                  columns={[
                    { key: "issue", header: "Vấn đề", sticky: true, cell: (i) => <div className="min-w-[220px]"><p className="font-semibold text-navy">{ISSUE_LABEL[i.code] ?? i.code}</p><p className="text-xs text-muted">{i.message}</p>{i.resolution ? <p className="text-xs text-muted">Xử lý: {i.resolution}{i.resolved_by ? ` (${i.resolved_by})` : ""}</p> : null}</div> },
                    { key: "who", header: "Nhân sự", cell: (i) => i.employment_id ? <Link className="text-primary hover:underline" href={`/payroll/runs/${r.id}/employees/${i.employment_id}`}>{i.employee_code} {i.full_name}</Link> : <span className="text-muted">Cả kỳ</span> },
                    { key: "sev", header: "Mức độ", cell: (i) => <SeverityBadge severity={i.severity} /> },
                    { key: "ea", header: "Kỳ vọng / thực tế", align: "right", cell: (i) => i.expected || i.actual ? <span className="text-xs"><Money value={i.expected} /> / <Money value={i.actual} /></span> : <span className="text-muted">N/A</span> },
                    { key: "st", header: "Trạng thái", cell: (i) => <div className="space-y-1"><IssueStatus status={i.status} />{i.assigned_to ? <p className="text-[11px] text-muted">Giao: {i.assigned_to.name}</p> : null}</div> },
                    { key: "act", header: "Hành động", cell: (i) => (
                      <div className="flex flex-wrap gap-1">
                        <Button size="sm" icon={<UserPlus className="h-3.5 w-3.5" />} onClick={() => setAssign(i)} disabledReason={!(can("payroll.calculate") || can("payroll.check")) ? "Thiếu quyền" : i.status !== "open" ? "Đã xử lý" : null}>Giao xử lý</Button>
                        <Button size="sm" onClick={() => setAccept(i)} disabledReason={!can("payroll.check") ? "Chỉ người kiểm tra chấp nhận cảnh báo" : i.status !== "open" ? "Đã xử lý" : i.severity === "blocker" ? "Lỗi chặn không bỏ qua được; sửa đầu vào rồi tính lại" : !i.waivable ? "Cảnh báo này không được chấp nhận bằng lý do; cần sửa đầu vào" : null}>Chấp nhận có lý do</Button>
                      </div>
                    ) }
                  ]}
                  mobileCard={(i) => <div><p className="font-semibold text-navy">{ISSUE_LABEL[i.code] ?? i.code} · {i.employee_code ?? "Cả kỳ"}</p><p className="text-xs text-muted">{i.message}</p><div className="mt-1 flex gap-1"><SeverityBadge severity={i.severity} /><IssueStatus status={i.status} /></div></div>}
                  empty={<EmptyState title="Không có vấn đề trong bộ lọc" />}
                  footer={{ total: shown.length, source: "Kiểm tra bảng lương (engine + dữ liệu nguồn)", asOf: v.last_validation ? dateTime(v.last_validation.ran_at) : null }}
                />
                {blocked.length ? <p className="mt-2 text-sm text-muted">Có {blocked.length} nhóm vấn đề đang chặn phê duyệt: {blocked.join(", ")}.</p> : null}
              </Card>
              <ParallelRunCard run={r} />
              <MetaBar meta={state.meta} onRefresh={state.reload} />
              <ApprovalDialog
                open={decide}
                onClose={() => setDecide(false)}
                pending={check.pending}
                allowApprove={!approveReason}
                approveDisabledReason={approveReason}
                subject={{ title: `Kiểm tra ${r.title}`, target: `${r.population_count} nhân sự · ${periodLabel(r.period)}`, version: r.version, hash: r.run_hash ?? "", totals: [{ label: "Tổng gross", value: <Money value={r.totals?.gross} short /> }, { label: "Tổng khấu trừ", value: <Money value={r.totals?.deductions} short /> }, { label: "Tổng thực lĩnh", value: <Money value={r.totals?.net} short /> }, { label: "Chi phí doanh nghiệp", value: <Money value={r.totals?.employer_cost} short /> }], blockers: blocked, warnings: r.demo_unverified ? ["Bộ quy tắc minh hoạ chưa xác minh"] : [], evidence: <span>Người lập {r.maker.name} · tính lúc {dateTime(r.calculated_at)} · mã người nhận <Hash value={r.beneficiary_hash} /></span> }}
                onDecide={(dec) => stepUp.ensure(async () => { const res = await check.run(r, dec.decision, dec.reason); if (res) { setDecide(false); toast.push({ tone: "success", title: dec.decision === "approved" ? "Đã kiểm tra: chuyển người duyệt cuối" : "Đã trả lại người lập" }); state.reload(); } })}
              />
              <AcceptDialog issue={accept} onClose={() => setAccept(null)} onDone={() => { setAccept(null); state.reload(); }} />
              <AssignDialog issue={assign} assignees={v.assignees} onClose={() => setAssign(null)} onDone={() => { setAssign(null); state.reload(); }} />
              {stepUp.dialog}
            </>
          );
        }}
      </ApiState>
    </div>
  );
}

function Tile({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "success" | "danger" | "ai" }) {
  return (
    <div data-taki-kpi className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      <span data-taki-kpi-icon className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-lg", tone === "success" ? "bg-success-soft text-success" : tone === "danger" ? "bg-danger-soft text-danger" : tone === "ai" ? "bg-ai-soft text-ai" : "bg-primary-soft text-primary")} aria-hidden>{icon}</span>
      <div><p data-taki-kpi-label className="text-sm font-semibold text-navy">{label}</p><p data-taki-kpi-value className="text-3xl font-extrabold tabular-nums text-navy">{value}</p>{sub ? <p className="text-xs text-muted">{sub}</p> : null}</div>
    </div>
  );
}

function AcceptDialog({ issue, onClose, onDone }: { issue: VIssue | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = React.useState("");
  React.useEffect(() => setReason(""), [issue]);
  const act = useAction(async (key: string, i: VIssue) => api.post(`/payroll-issues/${i.id}/resolve`, { resolution: "accept_with_reason", reason, expected_version: i.version }, key));
  return (
    <Modal open={Boolean(issue)} onClose={onClose} title="Chấp nhận cảnh báo có lý do" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="warning" loading={act.pending} disabledReason={reason.trim().length < 10 ? "Lý do tối thiểu 10 ký tự" : null} onClick={async () => { if (issue && (await act.run(issue))) onDone(); }}>Chấp nhận, không sửa số</Button></>}>
      {issue ? (
        <div className="space-y-3 text-sm">
          <p><b>{ISSUE_LABEL[issue.code] ?? issue.code}</b>{issue.employee_code ? ` · ${issue.employee_code}` : ""}: {issue.message}</p>
          <Notice tone="info">Chấp nhận chỉ ghi nhận lý do và người quyết định; số tiền không bị sửa tự động. Lỗi chặn không chấp nhận được bằng ghi chú.</Notice>
          <Field label="Lý do và chứng cứ" htmlFor="acc-reason" required><Textarea id="acc-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
      ) : null}
    </Modal>
  );
}

function AssignDialog({ issue, assignees, onClose, onDone }: { issue: VIssue | null; assignees: { id: string; name: string; roles: string[] }[]; onClose: () => void; onDone: () => void }) {
  const [who, setWho] = React.useState("");
  const [note, setNote] = React.useState("");
  React.useEffect(() => { setWho(issue?.assigned_to?.id ?? assignees[0]?.id ?? ""); setNote(""); }, [issue, assignees]);
  const act = useAction(async (key: string, i: VIssue) => api.post(`/payroll-issues/${i.id}/assign`, { assignee_id: who, expected_version: i.version, note: note || undefined }, key));
  return (
    <Modal open={Boolean(issue)} onClose={onClose} title="Giao xử lý vấn đề" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={who ? null : "Chọn người xử lý"} onClick={async () => { if (issue && (await act.run(issue))) onDone(); }}>Giao</Button></>}>
      <div className="space-y-3">
        <Field label="Người xử lý" htmlFor="as-who"><Select id="as-who" value={who} onChange={(e) => setWho(e.target.value)}>{assignees.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.roles.includes("checker") ? "kiểm tra" : "C&B"})</option>)}</Select></Field>
        <Field label="Ghi chú" htmlFor="as-note"><Input id="as-note" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- chạy song song (T120)

interface PImport { id: string; legacy_system: string; file_name: string; status: string; total_rows: number; error_rows: number; matched: number; mismatched: number; missing_in_new: number; missing_in_legacy: number; created_by: string; created_by_name: string; created_at: string; signed_off_by_name: string | null; signed_off_at: string | null; version: number }
interface PLine { id: string; employee_code: string; component: string; legacy_amount: string | null; new_amount: string | null; delta: string | null; status: string; exception_note: string | null }

function ParallelRunCard({ run }: { run: RunSummary }) {
  const { can } = useSession();
  const state = useApi<PImport[]>(`/payroll-runs/${run.id}/parallel-imports`);
  const [importOpen, setImportOpen] = React.useState(false);
  const [open, setOpen] = React.useState<PImport | null>(null);
  return (
    <Card title="Chạy song song với hệ thống cũ" subtitle="Đối chiếu từng người, từng thành phần với số liệu hệ thống cũ; có sổ ngoại lệ và ký xác nhận" actions={<Button icon={<FileUp className="h-4 w-4" />} onClick={() => setImportOpen(true)} disabledReason={!(can("payroll.calculate") || can("payroll.check")) ? "Thiếu quyền" : !run.totals ? "Kỳ chưa có kết quả tính" : null}>Nhập số liệu hệ thống cũ</Button>}>
      <ApiState state={state} skeletonRows={2}>
        {(rows) => rows.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {rows.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div><p className="font-semibold text-navy">{x.legacy_system} · {x.file_name}</p><p className="text-xs text-muted">{x.matched} khớp · {x.mismatched} chênh · {x.missing_in_new} không có ở hệ thống mới · {x.missing_in_legacy} thiếu ở hệ thống cũ · {x.error_rows} dòng lỗi · nhập bởi {x.created_by_name} {dateTime(x.created_at)}</p></div>
                <div className="flex items-center gap-2">{x.status === "signed_off" ? <StatusBadge tone="success">Đã ký xác nhận</StatusBadge> : <StatusBadge tone="warning">Chờ xác nhận</StatusBadge>}<Button size="sm" onClick={() => setOpen(x)}>Mở</Button></div>
              </li>
            ))}
          </ul>
        ) : <EmptyState title="Chưa chạy song song" description="Nhập tệp CSV (employee_code, component, amount) từ hệ thống cũ để đối chiếu." />}
      </ApiState>
      <ImportDialog open={importOpen} runId={run.id} onClose={() => setImportOpen(false)} onDone={() => { setImportOpen(false); state.reload(); }} />
      <ImportDrawer imp={open} onClose={() => { setOpen(null); state.reload(); }} />
    </Card>
  );
}

function ImportDialog({ open, runId, onClose, onDone }: { open: boolean; runId: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = React.useState({ legacy_system: "Excel lương cũ", file_name: "", csv: "", tolerance: "0" });
  React.useEffect(() => { if (open) setF({ legacy_system: "Excel lương cũ", file_name: "", csv: "", tolerance: "0" }); }, [open]);
  const act = useAction(async (key: string) => api.post<{ matched: number; mismatched: number; error_rows: number }>(`/payroll-runs/${runId}/parallel-imports`, f, key));
  return (
    <Modal open={open} onClose={onClose} title="Nhập số liệu hệ thống cũ" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!f.csv.trim() ? "Chọn tệp hoặc dán nội dung CSV" : f.file_name.trim().length < 3 ? "Nhập tên tệp" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã đối chiếu", detail: `${r.data.matched} khớp, ${r.data.mismatched} chênh, ${r.data.error_rows} dòng lỗi` }); onDone(); } }}>Đối chiếu</Button></>}>
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Field label="Hệ thống cũ" htmlFor="pi-sys"><Input id="pi-sys" value={f.legacy_system} onChange={(e) => setF({ ...f, legacy_system: e.target.value })} /></Field>
          <Field label="Tên tệp" htmlFor="pi-name"><Input id="pi-name" value={f.file_name} onChange={(e) => setF({ ...f, file_name: e.target.value })} /></Field>
          <Field label="Dung sai (VND)" htmlFor="pi-tol"><Input id="pi-tol" inputMode="numeric" value={f.tolerance} onChange={(e) => setF({ ...f, tolerance: e.target.value })} /></Field>
        </div>
        <Field label="Tệp CSV" htmlFor="pi-file" hint="Cột bắt buộc: employee_code, component, amount. Thành phần: GROSS, NET, PIT, INS_EMPLOYEE, INS_EMPLOYER, EMPLOYER_COST hoặc mã dòng (BASE, ALW_MEAL...). Số tiền không có dấu phân cách hàng nghìn.">
          <input id="pi-file" type="file" accept=".csv,text/csv" className="block w-full text-sm" onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; const text = await file.text(); setF((x) => ({ ...x, csv: text, file_name: x.file_name || file.name })); }} />
        </Field>
        <Field label="Hoặc dán nội dung" htmlFor="pi-csv"><Textarea id="pi-csv" rows={6} className="font-mono text-xs" value={f.csv} onChange={(e) => setF({ ...f, csv: e.target.value })} placeholder={"employee_code,component,amount\nNV001,NET,17979500"} /></Field>
      </div>
    </Modal>
  );
}

function ImportDrawer({ imp, onClose }: { imp: PImport | null; onClose: () => void }) {
  const { can, session } = useSession();
  const toast = useToast();
  const stepUp = useStepUp();
  const state = useApi<{ import: PImport & { sign_off_note: string | null }; lines: PLine[] }>(imp ? `/parallel-imports/${imp.id}` : null);
  const [notes, setNotes] = React.useState<Record<string, string>>({});
  const [signNote, setSignNote] = React.useState("");
  const [filter, setFilter] = React.useState("problem");
  const save = useAction(async (key: string, line: PLine) => api.post(`/parallel-imports/${imp!.id}/lines/${line.id}/note`, { note: notes[line.id] }, key));
  const sign = useAction(async (key: string, version: number) => api.post(`/parallel-imports/${imp!.id}/sign-off`, { expected_version: version, note: signNote }, key));
  return (
    <Drawer open={Boolean(imp)} onClose={onClose} title={imp ? `Đối chiếu: ${imp.file_name}` : ""} width={860}>
      <ApiState state={state}>
        {(d) => {
          const lines = d.lines.filter((l) => (filter === "problem" ? l.status !== "match" : filter === "all" ? true : l.status === filter));
          const redacted = (state.meta?.redacted_fields ?? []).length > 0;
          const mine = d.import.created_by === session?.user.id;
          return (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label="Lọc dòng" className="w-56" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="problem">Chênh lệch và thiếu</option><option value="mismatch">Chênh lệch</option><option value="missing_new">Không có ở hệ thống mới</option><option value="missing_legacy">Thiếu ở hệ thống cũ</option><option value="match">Khớp</option><option value="all">Tất cả</option></Select>
                <Button icon={<Download className="h-4 w-4" />} disabledReason={redacted ? "Cần quyền xem lương" : null} onClick={() => stepUp.ensure(async () => { try { await downloadFile(`/api/v1/parallel-imports/${d.import.id}/export.csv`, `doi-chieu-${d.import.id}.csv`); } catch (e) { toast.push({ tone: "danger", title: (e as Error).message }); } })}>Xuất danh sách (CSV an toàn)</Button>
              </div>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-table-head"><tr><th className="px-2 py-2 text-left">Mã NV</th><th className="px-2 py-2 text-left">Thành phần</th><th className="px-2 py-2 text-right">Hệ thống cũ</th><th className="px-2 py-2 text-right">Hệ thống mới</th><th className="px-2 py-2 text-right">Chênh</th><th className="px-2 py-2 text-left">Trạng thái</th><th className="px-2 py-2 text-left">Sổ ngoại lệ</th></tr></thead>
                  <tbody>{lines.slice(0, 300).map((l) => (
                    <tr key={l.id} className="border-t border-border align-top">
                      <td className="px-2 py-1.5">{l.employee_code}</td><td className="px-2 py-1.5">{l.component}</td>
                      <td className="px-2 py-1.5 text-right"><Money value={l.legacy_amount} redacted={redacted} /></td><td className="px-2 py-1.5 text-right"><Money value={l.new_amount} redacted={redacted} /></td><td className="px-2 py-1.5 text-right"><Money value={l.delta} redacted={redacted} /></td>
                      <td className="px-2 py-1.5"><StatusBadge tone={l.status === "match" ? "success" : l.status === "mismatch" ? "danger" : "warning"}>{l.status === "match" ? "Khớp" : l.status === "mismatch" ? "Chênh" : l.status === "missing_new" ? "Không có ở mới" : "Thiếu ở cũ"}</StatusBadge></td>
                      <td className="px-2 py-1.5">{l.status === "match" ? null : d.import.status === "signed_off" ? <span className="text-xs">{l.exception_note ?? ""}</span> : (
                        <div className="flex gap-1"><Input aria-label={`Giải trình ${l.employee_code} ${l.component}`} className="h-8 w-48 text-xs" value={notes[l.id] ?? l.exception_note ?? ""} onChange={(e) => setNotes({ ...notes, [l.id]: e.target.value })} /><Button size="sm" loading={save.pending} disabledReason={(notes[l.id] ?? "").trim().length < 5 ? "Tối thiểu 5 ký tự" : null} onClick={async () => { if (await save.run(l)) state.reload(); }}>Lưu</Button></div>
                      )}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {d.import.status === "signed_off" ? <Notice tone="success" title="Đã ký xác nhận">{d.import.sign_off_note}</Notice> : (
                <div className="space-y-2 rounded-lg border border-border p-3">
                  <Field label="Ý kiến ký xác nhận" htmlFor="so-note"><Textarea id="so-note" rows={2} value={signNote} onChange={(e) => setSignNote(e.target.value)} /></Field>
                  <Button variant="primary" loading={sign.pending} disabledReason={!can("payroll.check") ? "Chỉ người kiểm tra ký xác nhận" : mine ? "Người nhập số liệu không tự ký xác nhận" : signNote.trim().length < 10 ? "Ý kiến tối thiểu 10 ký tự" : null} onClick={async () => { if (await sign.run(d.import.version)) { toast.push({ tone: "success", title: "Đã ký xác nhận đối chiếu" }); state.reload(); } }}>Ký xác nhận đối chiếu</Button>
                </div>
              )}
              {stepUp.dialog}
            </div>
          );
        }}
      </ApiState>
    </Drawer>
  );
}
