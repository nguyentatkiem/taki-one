"use client";
/**
 * S37 Năng lực, đào tạo và kế hoạch phát triển: khoảng trống kỹ năng theo rubric + bằng chứng (chưa đánh giá không phải yếu),
 * kế hoạch học tập → thực hành → bằng chứng công việc → đánh giá lại; hoàn thành khoá học không tự nâng mức;
 * PIP là kế hoạch hỗ trợ có phê duyệt của con người, không phải cơ chế tự động chấm dứt; ghi chú coaching riêng tư.
 */
import * as React from "react";
import { Activity, Briefcase, CalendarDays, CheckCircle2, Circle, ClipboardCheck, GraduationCap, Info, Lock, NotebookPen, Plus, RefreshCw, Target, UserRound, Users } from "lucide-react";
import { AuditTimeline, Button, Card, Checkbox, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Tabs, Textarea, useToast, cn } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { date, dateTime } from "@/lib/format";
import { ConflictBanner, InfoTile, LabeledSelect, RuleNotice, errorText } from "./g6-shared";

interface Action { id: string; plan_id: string; skill_id: string | null; skill_name: string | null; kind: string; title: string; success_criteria: string | null; due_date: string; status: string; evidence_ids: string[]; completed_at: string | null; version: number }
interface Plan { id: string; kind: "development" | "pip"; title: string; goal: string; period_from: string; period_to: string; owner_name: string | null; support: string | null; checkin_cadence: string | null; status: string; approved_by_name: string | null; approved_at: string | null; employee_ack_at: string | null; decision_note: string | null; version: number; actions: Action[] }
interface Resp {
  skills: { id: string; code: string; name: string; category: string }[];
  selectable: { employment_id: string; employee_code: string | null; full_name: string | null }[];
  employee: { employment_id: string; employee_code: string; full_name: string; unit_name: string | null; position_title: string | null; is_self: boolean } | null;
  matrix: { skill_id: string; name: string; category: string | null; required_level: number; observed_level: number | null; gap: number | null; status: string; suggested_action: string; last_assessed_at: string | null; note: string | null }[];
  assessments: { id: string; skill_name: string; previous_level: number | null; level: number | null; proposed_level: number | null; course_completed: boolean; work_evidence_assessed: boolean; method: string; reason: string; assessed_by_name: string; assessed_at: string | null }[];
  plans: Plan[];
  coaching: { coach_name: string | null; cadence: string | null; last_session: string | null; next_session: string | null } | null;
  notes: { id: string; author_name: string | null; body: string; session_date: string; next_session: string | null; created_at: string | null }[];
  evidence: { id: string; kind: string; title: string; source: string; status: string }[];
  permissions: { can_manage: boolean; can_approve_pip: boolean; can_complete: boolean };
}

const KIND: Record<string, string> = { training: "Đào tạo", coaching: "Coaching", practice: "Thực hành", work_evidence: "Bằng chứng công việc", pip_goal: "Mục tiêu cải thiện" };
const ACT_STATUS: Record<string, { tone: "success" | "info" | "neutral" | "warning" | "pending"; label: string }> = { completed: { tone: "success", label: "Hoàn thành" }, in_progress: { tone: "info", label: "Đang triển khai" }, not_started: { tone: "neutral", label: "Chưa bắt đầu" }, submitted: { tone: "warning", label: "Đã nộp, chờ đánh giá" }, cancelled: { tone: "neutral", label: "Đã huỷ" } };

function LevelBox({ v, req }: { v: number | null; req: number }) {
  if (v === null) return <span className="inline-block rounded bg-subtle px-2 py-1 text-xs text-muted">Chưa đánh giá</span>;
  return <span className={cn("inline-block rounded px-2 py-1 text-sm font-bold tabular-nums", v >= req ? "bg-success-soft text-success" : req - v >= 2 ? "bg-danger-soft text-danger" : "bg-warning-soft text-warning")}>{v}/5</span>;
}

export function G6Development() {
  const toast = useToast();
  const { session } = useSession();
  const [f, setF] = useUrlState({ emp: "", tab: "pip" });
  const state = useApi<Resp>(`/skills${f.emp ? `?employment_id=${f.emp}` : ""}`);
  const [openPlan, setOpenPlan] = React.useState(false);
  const [openAssign, setOpenAssign] = React.useState(false);
  const [openAssess, setOpenAssess] = React.useState(false);
  const [openNote, setOpenNote] = React.useState(false);
  const [conflict, setConflict] = React.useState<ApiError | null>(null);
  const d = state.data;
  const devPlan = d?.plans.find((p) => p.kind === "development") ?? null;
  const pip = d?.plans.find((p) => p.kind === "pip") ?? null;
  const redactedPip = state.meta?.redacted_fields?.includes("plans.pip") ?? false;
  const redactedNotes = state.meta?.redacted_fields?.includes("coaching_notes") ?? false;
  const guard = <T,>(p: Promise<T>) => p.catch((e: ApiError) => { if (e.code === "VERSION_CONFLICT") setConflict(e); throw e; });
  const complete = useAction(async (key: string, a: Action) => guard(api.post<{ status: string; note: string }>(`/development-actions/${a.id}/complete`, { expected_version: a.version, evidence_ids: ["work_evidence", "practice"].includes(a.kind) ? a.evidence_ids : [] }, key)));
  const approvePip = useAction(async (key: string, p: Plan) => guard(api.post(`/development-plans/${p.id}/approve`, { expected_version: p.version }, key)));
  const canManage = d?.permissions.can_manage ?? false;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Năng lực, đào tạo và kế hoạch phát triển"
        subtitle="Liên kết khoảng trống kỹ năng với học tập, coaching và mục tiêu cải thiện."
        actions={
          <>
            {d?.selectable.length ? <LabeledSelect label="Nhân sự" value={d.employee?.employment_id ?? ""} onChange={(v) => setF({ emp: v })} options={d.selectable.map((s) => ({ value: s.employment_id, label: `${s.employee_code} · ${s.full_name}` }))} className="w-64" /> : null}
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setOpenPlan(true)} disabledReason={canManage ? null : d?.employee?.is_self ? "Kế hoạch chính thức do quản lý hoặc coach lập" : "Bạn không có quyền lập kế hoạch"}>Lập kế hoạch</Button>
            <Button icon={<GraduationCap className="h-4 w-4" />} onClick={() => setOpenAssign(true)} disabledReason={!canManage ? "Bạn không có quyền giao học phần" : !d?.plans.length ? "Chưa có kế hoạch để giao học phần" : null}>Giao học phần</Button>
            <Button icon={<RefreshCw className="h-4 w-4" />} onClick={() => setOpenAssess(true)} disabledReason={canManage ? null : "Đánh giá chính thức do quản lý hoặc coach thực hiện"}>Đánh giá lại</Button>
          </>
        }
      />
      <ConflictBanner error={conflict} onReload={() => { setConflict(null); state.reload(); }} />
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(data) =>
          !data.employee ? (
            <EmptyState title="Chọn nhân sự để xem năng lực và kế hoạch" />
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                <InfoTile label="Nhân sự" value={data.employee.full_name} icon={<UserRound className="h-5 w-5" />} hint={data.employee.employee_code} />
                <InfoTile label="Chức danh / Vai trò" value={data.employee.position_title ?? "N/A"} icon={<Briefcase className="h-5 w-5" />} hint={data.employee.unit_name ?? undefined} />
                <InfoTile label="Mục tiêu phát triển" value={devPlan?.goal ?? "Chưa có kế hoạch"} icon={<Target className="h-5 w-5" />} />
                <InfoTile label="Thời gian kế hoạch" value={devPlan ? `${date(devPlan.period_from)} đến ${date(devPlan.period_to)}` : "N/A"} icon={<CalendarDays className="h-5 w-5" />} />
                <InfoTile label="Trạng thái tổng quan" value={devPlan ? <StatusBadge tone={devPlan.status === "active" ? "success" : "neutral"}>{devPlan.status === "active" ? "Đang triển khai" : devPlan.status}</StatusBadge> : "N/A"} icon={<Activity className="h-5 w-5" />} />
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <Card title={`Ma trận năng lực (${data.matrix.length} kỹ năng × 5 mức)`} icon={<ClipboardCheck className="h-5 w-5" />} subtitle={`Vai trò: ${data.employee.position_title ?? "N/A"}`}>
                  {data.matrix.length ? (
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full min-w-[560px] text-sm">
                        <caption className="sr-only">Ma trận năng lực</caption>
                        <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Kỹ năng</th><th className="px-3 py-2 text-center">Mức yêu cầu (vai trò)</th><th className="px-3 py-2 text-center">Mức quan sát</th><th className="px-3 py-2 text-center">Khoảng trống</th><th className="px-3 py-2">Hành động ưu tiên</th></tr></thead>
                        <tbody>
                          {data.matrix.map((m, i) => (
                            <tr key={m.skill_id} className="border-t border-border">
                              <td className="px-3 py-2 text-muted">{i + 1}</td>
                              <td className="px-3 py-2"><span className="font-medium text-navy">{m.name}</span>{m.note ? <span className="block text-[11px] text-muted">{m.note}</span> : null}</td>
                              <td className="px-3 py-2 text-center tabular-nums">{m.required_level}/5</td>
                              <td className="px-3 py-2 text-center"><LevelBox v={m.observed_level} req={m.required_level} /></td>
                              <td className="px-3 py-2 text-center">{m.gap === null ? <span className="text-xs text-muted">Chưa có dữ liệu</span> : m.gap === 0 ? <span className="text-success">Đạt yêu cầu</span> : `${m.gap} mức`}</td>
                              <td className="px-3 py-2 text-xs"><StatusBadge tone={m.gap === null ? "neutral" : m.gap >= 2 ? "warning" : "info"} icon={false}>{m.suggested_action}</StatusBadge></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : <EmptyState title="Vị trí chưa có yêu cầu năng lực" description="HR thiết lập khung năng lực cho vị trí trước." />}
                  <p className="mt-3 flex items-start gap-2 rounded-md border border-primary/25 bg-primary-soft p-2 text-xs text-navy"><Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />Hoàn thành khoá học không tự chứng minh thành thạo; cần bằng chứng công việc. Kỹ năng chưa đánh giá là chưa có dữ liệu, không phải yếu.</p>
                </Card>

                <Card title={devPlan ? devPlan.title : "Kế hoạch phát triển"} icon={<CalendarDays className="h-5 w-5" />} subtitle={devPlan ? `Phụ trách: ${devPlan.owner_name ?? "N/A"} · ${devPlan.support ?? ""}` : undefined}>
                  {devPlan ? (
                    <div className="space-y-4">
                      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        {devPlan.actions.slice(0, 3).map((a, i) => (
                          <li key={a.id} className="flex items-start gap-2 rounded-md border border-border p-2 text-xs">
                            {a.status === "completed" ? <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-label="Hoàn thành" /> : <Circle className="h-5 w-5 shrink-0 text-primary" aria-label="Chưa hoàn thành" />}
                            <span><b className="block text-navy">Mốc {i + 1} · đến {date(a.due_date)}</b>{KIND[a.kind]}</span>
                          </li>
                        ))}
                      </ol>
                      <ActionTable plan={devPlan} canComplete={data.permissions.can_complete} onComplete={async (a) => { const r = await complete.run(a); if (r) { toast.push({ tone: "success", title: r.data.status === "submitted" ? "Đã nộp sản phẩm, chờ đánh giá lại" : "Đã ghi hoàn thành", detail: "Mức năng lực không tự thay đổi" }); state.reload(); } }} pending={complete.pending} />
                    </div>
                  ) : <EmptyState title="Chưa có kế hoạch phát triển" description="Lập kế hoạch nối khoảng trống kỹ năng với học tập, thực hành và bằng chứng." />}
                </Card>
              </div>

              <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
                <div className="space-y-5">
                  <Card title="Coaching 1:1" icon={<Users className="h-5 w-5" />} actions={<StatusBadge tone="neutral" icon={<Lock className="h-3.5 w-3.5" />}>Ghi chú riêng tư (chỉ người liên quan)</StatusBadge>}>
                    {data.coaching ? (
                      <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                        <div><dt className="text-xs text-muted">Coach</dt><dd className="font-semibold text-navy">{data.coaching.coach_name ?? "N/A"}</dd></div>
                        <div><dt className="text-xs text-muted">Tần suất</dt><dd className="font-semibold text-navy">{data.coaching.cadence ?? "N/A"}</dd></div>
                        <div><dt className="text-xs text-muted">Phiên gần nhất</dt><dd className="font-semibold text-navy">{data.coaching.last_session ? date(data.coaching.last_session) : redactedNotes ? "Đã ẩn" : "Chưa có"}</dd></div>
                        <div><dt className="text-xs text-muted">Phiên tiếp theo</dt><dd className="font-semibold text-navy">{data.coaching.next_session ? date(data.coaching.next_session) : redactedNotes ? "Đã ẩn" : "Chưa hẹn"}</dd></div>
                      </dl>
                    ) : <p className="text-sm text-muted">Chưa có kế hoạch coaching.</p>}
                  </Card>
                  <Card title="Ghi chú coaching" icon={<NotebookPen className="h-5 w-5" />} actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setOpenNote(true)} disabledReason={canManage ? null : "Ghi chú do coach hoặc quản lý ghi"}>Thêm ghi chú</Button>}>
                    {data.notes.length ? (
                      <ul className="space-y-3">{data.notes.map((n) => <li key={n.id} className="rounded-lg border border-border bg-subtle/60 p-3 text-sm"><p className="text-xs text-muted">{date(n.session_date)} · {n.author_name}{n.next_session ? ` · hẹn tiếp ${date(n.next_session)}` : ""}</p><p className="mt-1 whitespace-pre-line break-words">{n.body}</p></li>)}</ul>
                    ) : redactedNotes ? <Notice tone="info" title="Ghi chú riêng tư">Ghi chú coaching chỉ hiển thị cho người viết, nhân viên và quản lý trực tiếp. Máy chủ không gửi nội dung về trình duyệt của bạn.</Notice> : <EmptyState title="Chưa có ghi chú coaching" />}
                  </Card>
                </div>
                <Card bodyClassName="p-0">
                  <div className="px-5 pt-3"><Tabs value={f.tab as "pip" | "goals" | "history"} onChange={(v) => setF({ tab: v })} tabs={[{ key: "pip", label: "PIP (Kế hoạch cải thiện)" }, { key: "goals", label: "Mục tiêu phát triển" }, { key: "history", label: "Lịch sử đánh giá" }]} /></div>
                  <div className="p-5">
                    {f.tab === "pip" ? (
                      pip ? (
                        <div className="space-y-4">
                          <p className="flex items-start gap-2 rounded-md border border-ai/25 bg-ai-soft/50 p-3 text-sm text-navy"><Info className="mt-0.5 h-4 w-4 shrink-0 text-ai" aria-hidden />{pip.decision_note}</p>
                          <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
                            <div><dt className="text-xs text-muted">Trạng thái PIP</dt><dd><StatusBadge tone={pip.status === "active" ? "info" : pip.status === "draft" ? "pending" : "neutral"}>{pip.status === "active" ? "Đang triển khai" : pip.status === "draft" ? "Chờ phê duyệt" : pip.status}</StatusBadge></dd></div>
                            <div><dt className="text-xs text-muted">Phê duyệt</dt><dd className="font-semibold text-navy">{pip.approved_by_name ? `${pip.approved_by_name} · ${date(pip.approved_at)}` : "Chưa duyệt"}</dd></div>
                            <div><dt className="text-xs text-muted">Thời gian</dt><dd className="font-semibold text-navy">{date(pip.period_from)} đến {date(pip.period_to)}</dd></div>
                            <div><dt className="text-xs text-muted">Hình thức hỗ trợ</dt><dd className="font-semibold text-navy">{pip.support}</dd></div>
                          </dl>
                          <div className="overflow-x-auto rounded-lg border border-border">
                            <table className="w-full text-sm">
                              <caption className="sr-only">Mục tiêu cải thiện</caption>
                              <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Mục tiêu</th><th className="px-3 py-2">Tiêu chí đạt</th><th className="px-3 py-2">Thời hạn</th><th className="px-3 py-2">Trạng thái</th></tr></thead>
                              <tbody>{pip.actions.map((a, i) => <tr key={a.id} className="border-t border-border"><td className="px-3 py-2 text-muted">{i + 1}</td><td className="px-3 py-2">{a.title}</td><td className="px-3 py-2 text-xs">{a.success_criteria}</td><td className="px-3 py-2">{date(a.due_date)}</td><td className="px-3 py-2"><StatusBadge tone={ACT_STATUS[a.status]?.tone ?? "neutral"}>{ACT_STATUS[a.status]?.label ?? a.status}</StatusBadge></td></tr>)}</tbody>
                            </table>
                          </div>
                          {pip.status === "draft" ? <Button variant="primary" loading={approvePip.pending} disabledReason={data.permissions.can_approve_pip ? null : "Chỉ HR hiệu suất (không phải người lập) phê duyệt PIP"} onClick={async () => { const r = await approvePip.run(pip); if (r) { toast.push({ tone: "success", title: "Đã phê duyệt PIP" }); state.reload(); } }}>Phê duyệt PIP</Button> : null}
                        </div>
                      ) : redactedPip ? <Notice tone="info" title="Đã ẩn theo quyền">Kế hoạch cải thiện hiệu suất chỉ hiển thị cho nhân viên, quản lý trực tiếp và HR phụ trách.</Notice> : <EmptyState title="Không có PIP" description="PIP chỉ lập khi cần hỗ trợ cải thiện, có mục tiêu, hỗ trợ, thời hạn và phê duyệt của con người." />
                    ) : f.tab === "goals" ? (
                      data.plans.filter((p) => p.kind === "development").length ? (
                        <ul className="space-y-3">{data.plans.filter((p) => p.kind === "development").map((p) => <li key={p.id} className="rounded-lg border border-border p-3 text-sm"><p className="font-semibold text-navy">{p.title}</p><p className="text-muted">{p.goal}</p><p className="text-xs text-muted">{date(p.period_from)} đến {date(p.period_to)} · {p.actions.length} hành động · phụ trách {p.owner_name}</p></li>)}</ul>
                      ) : <EmptyState title="Chưa có mục tiêu phát triển" />
                    ) : data.assessments.length ? (
                      <AuditTimeline items={data.assessments.map((a) => ({ at: dateTime(a.assessed_at), actor: a.assessed_by_name, title: `${a.skill_name}: ${a.previous_level ?? "chưa có"} → ${a.level ?? "chưa có"}${a.proposed_level && a.proposed_level !== a.level ? ` (đề xuất ${a.proposed_level} chưa áp dụng)` : ""}`, detail: a.reason, tone: a.proposed_level && a.proposed_level !== a.level ? "warning" : "success" }))} />
                    ) : <EmptyState title="Chưa có lịch sử đánh giá năng lực" />}
                  </div>
                </Card>
              </div>
            </>
          )
        }
      </ApiState>
      <RuleNotice title="Nguyên tắc">Hoàn thành khoá học không tự chứng minh thành thạo; quyết định lao động nằm ngoài tự động hoá.</RuleNotice>
      {d?.employee ? <PlanDialog open={openPlan} onClose={() => setOpenPlan(false)} data={d} selfEmp={session?.current?.self?.employment_id ?? null} onDone={() => { setOpenPlan(false); state.reload(); }} /> : null}
      {d?.employee ? <AssignDialog open={openAssign} onClose={() => setOpenAssign(false)} data={d} onDone={() => { setOpenAssign(false); state.reload(); }} onConflict={setConflict} /> : null}
      {d?.employee ? <AssessDialog open={openAssess} onClose={() => setOpenAssess(false)} data={d} onDone={() => { setOpenAssess(false); state.reload(); }} /> : null}
      {d?.employee ? <NoteDialog open={openNote} onClose={() => setOpenNote(false)} data={d} onDone={() => { setOpenNote(false); state.reload(); }} /> : null}
    </div>
  );
}

function ActionTable({ plan, canComplete, onComplete, pending }: { plan: Plan; canComplete: boolean; onComplete: (a: Action) => void; pending: boolean }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[560px] text-sm">
        <caption className="sr-only">Hành động trong kế hoạch</caption>
        <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Hạng mục</th><th className="px-3 py-2">Nội dung triển khai</th><th className="px-3 py-2">Thời hạn</th><th className="px-3 py-2">Trạng thái</th><th className="px-3 py-2" /></tr></thead>
        <tbody>
          {plan.actions.map((a) => (
            <tr key={a.id} className="border-t border-border align-top">
              <td className="px-3 py-2 font-semibold text-navy">{KIND[a.kind] ?? a.kind}</td>
              <td className="px-3 py-2">{a.title}{a.success_criteria ? <span className="block text-xs text-muted">Tiêu chí: {a.success_criteria}</span> : null}</td>
              <td className="px-3 py-2">{date(a.due_date)}</td>
              <td className="px-3 py-2"><StatusBadge tone={ACT_STATUS[a.status]?.tone ?? "neutral"}>{ACT_STATUS[a.status]?.label ?? a.status}</StatusBadge></td>
              <td className="px-3 py-2">{["completed", "submitted", "cancelled"].includes(a.status) ? null : <Button size="sm" loading={pending} onClick={() => onComplete(a)} disabledReason={!canComplete ? "Bạn không có quyền cập nhật" : ["work_evidence", "practice"].includes(a.kind) && !a.evidence_ids.length ? "Cần đính kèm sản phẩm công việc (bổ sung ở màn Check-in)" : null}>{a.kind === "work_evidence" || a.kind === "practice" ? "Nộp sản phẩm" : "Ghi hoàn thành"}</Button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface ActDraft { kind: string; title: string; skill_id: string; success_criteria: string; due_date: string }

function PlanDialog({ open, onClose, data, selfEmp, onDone }: { open: boolean; onClose: () => void; data: Resp; selfEmp: string | null; onDone: () => void }) {
  const toast = useToast();
  const [kind, setKind] = React.useState<"development" | "pip">("development");
  const [title, setTitle] = React.useState("");
  const [goal, setGoal] = React.useState("");
  const [pf, setPf] = React.useState("2026-12-07");
  const [pt, setPt] = React.useState("2027-03-06");
  const [support, setSupport] = React.useState("");
  const [cadence, setCadence] = React.useState("2 tuần/lần");
  const [acts, setActs] = React.useState<ActDraft[]>([{ kind: "training", title: "", skill_id: "", success_criteria: "", due_date: "2027-01-15" }]);
  React.useEffect(() => { if (open) { setTitle(""); setGoal(""); setSupport(""); setKind("development"); setActs([{ kind: "training", title: "", skill_id: "", success_criteria: "", due_date: "2027-01-15" }]); } }, [open]);
  const act = useAction(async (key: string) => api.post<{ status: string }>("/development-plans", { employment_id: data.employee!.employment_id, kind, title, goal, period_from: pf, period_to: pt, owner_employment_id: selfEmp ?? data.employee!.employment_id, support: support || null, checkin_cadence: cadence || null, actions: acts.map((a) => ({ kind: kind === "pip" ? "pip_goal" : a.kind, title: a.title, skill_id: a.skill_id || null, success_criteria: a.success_criteria || null, due_date: a.due_date })) }, key));
  return (
    <Modal open={open} onClose={onClose} title={`Lập kế hoạch cho ${data.employee?.full_name}`} size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!title || goal.length < 10 ? "Nhập tiêu đề và mục tiêu" : acts.some((a) => a.title.length < 5) ? "Mỗi hành động cần nội dung" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: kind === "pip" ? "Đã lập PIP nháp, chờ HR phê duyệt" : "Đã lập kế hoạch phát triển" }); onDone(); } }}>Lưu kế hoạch</Button></>}>
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Loại kế hoạch" htmlFor="pl-kind"><Select id="pl-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="development">Phát triển năng lực</option><option value="pip">Kế hoạch cải thiện hiệu suất (PIP)</option></Select></Field>
          <Field label="Tiêu đề" htmlFor="pl-title"><Input id="pl-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label="Mục tiêu" htmlFor="pl-goal" className="sm:col-span-2"><Textarea id="pl-goal" rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} /></Field>
          <Field label="Từ ngày" htmlFor="pl-pf"><Input id="pl-pf" type="date" value={pf} onChange={(e) => setPf(e.target.value)} /></Field>
          <Field label="Đến ngày" htmlFor="pl-pt"><Input id="pl-pt" type="date" value={pt} onChange={(e) => setPt(e.target.value)} /></Field>
          <Field label={`Hình thức hỗ trợ${kind === "pip" ? " (bắt buộc)" : ""}`} htmlFor="pl-sup"><Input id="pl-sup" value={support} onChange={(e) => setSupport(e.target.value)} /></Field>
          <Field label={`Lịch check-in${kind === "pip" ? " (bắt buộc)" : ""}`} htmlFor="pl-cad"><Input id="pl-cad" value={cadence} onChange={(e) => setCadence(e.target.value)} /></Field>
        </div>
        {kind === "pip" ? <Notice tone="info" title="PIP là kế hoạch hỗ trợ">Cần mục tiêu khả thi, hỗ trợ, thời hạn, check-in và phê duyệt của HR (người khác người lập). Không phải cơ chế tự động chấm dứt; quyết định lao động nằm ngoài hệ thống tự động.</Notice> : null}
        {acts.map((a, i) => (
          <div key={i} className="grid grid-cols-1 gap-2 rounded-md border border-border p-3 sm:grid-cols-4">
            {kind === "development" ? <Field label="Loại" htmlFor={`pa-k-${i}`}><Select id={`pa-k-${i}`} value={a.kind} onChange={(e) => setActs(acts.map((x, j) => (j === i ? { ...x, kind: e.target.value } : x)))}><option value="training">Đào tạo</option><option value="coaching">Coaching</option><option value="practice">Thực hành</option><option value="work_evidence">Bằng chứng công việc</option></Select></Field> : <p className="text-xs font-semibold text-muted">Mục tiêu cải thiện {i + 1}</p>}
            <Field label="Nội dung" htmlFor={`pa-t-${i}`} className="sm:col-span-3"><Input id={`pa-t-${i}`} value={a.title} onChange={(e) => setActs(acts.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} /></Field>
            <Field label="Kỹ năng" htmlFor={`pa-s-${i}`}><Select id={`pa-s-${i}`} value={a.skill_id} onChange={(e) => setActs(acts.map((x, j) => (j === i ? { ...x, skill_id: e.target.value } : x)))}><option value="">Không gắn</option>{data.skills.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            <Field label="Tiêu chí đạt" htmlFor={`pa-c-${i}`} className="sm:col-span-2"><Input id={`pa-c-${i}`} value={a.success_criteria} onChange={(e) => setActs(acts.map((x, j) => (j === i ? { ...x, success_criteria: e.target.value } : x)))} /></Field>
            <Field label="Thời hạn" htmlFor={`pa-d-${i}`}><Input id={`pa-d-${i}`} type="date" value={a.due_date} onChange={(e) => setActs(acts.map((x, j) => (j === i ? { ...x, due_date: e.target.value } : x)))} /></Field>
          </div>
        ))}
        <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setActs([...acts, { kind: "practice", title: "", skill_id: "", success_criteria: "", due_date: pt }])} disabledReason={acts.length >= 12 ? "Tối đa 12 hành động" : null}>Thêm hành động</Button>
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function AssignDialog({ open, onClose, data, onDone, onConflict }: { open: boolean; onClose: () => void; data: Resp; onDone: () => void; onConflict: (e: ApiError) => void }) {
  const toast = useToast();
  const plans = data.plans.filter((p) => !["completed", "cancelled"].includes(p.status));
  const [plan, setPlan] = React.useState(plans[0]?.id ?? "");
  const [kind, setKind] = React.useState("training");
  const [title, setTitle] = React.useState("");
  const [skill, setSkill] = React.useState("");
  const [crit, setCrit] = React.useState("");
  const [due, setDue] = React.useState("");
  React.useEffect(() => { if (open) { setPlan(plans[0]?.id ?? ""); setTitle(""); setCrit(""); setDue(plans[0]?.period_to ?? ""); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const p = plans.find((x) => x.id === plan);
  const act = useAction(async (key: string) => api.post(`/development-plans/${plan}/actions`, { expected_version: p!.version, kind, title, skill_id: skill || null, success_criteria: crit || null, due_date: due }, key).catch((e: ApiError) => { if (e.code === "VERSION_CONFLICT") { onConflict(e); onClose(); } throw e; }));
  return (
    <Modal open={open} onClose={onClose} title="Giao học phần / hành động" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!p ? "Chọn kế hoạch" : title.length < 5 ? "Nhập nội dung" : !due ? "Chọn thời hạn" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã giao học phần" }); onDone(); } }}>Giao</Button></>}>
      <div className="space-y-3">
        <Field label="Kế hoạch" htmlFor="as-plan"><Select id="as-plan" value={plan} onChange={(e) => setPlan(e.target.value)}>{plans.map((x) => <option key={x.id} value={x.id}>{x.title} ({x.kind === "pip" ? "PIP" : "phát triển"})</option>)}</Select></Field>
        <Field label="Loại" htmlFor="as-kind"><Select id="as-kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="training">Đào tạo (học phần)</option><option value="coaching">Coaching</option><option value="practice">Thực hành</option><option value="work_evidence">Bằng chứng công việc</option></Select></Field>
        <Field label="Nội dung" htmlFor="as-title"><Input id="as-title" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Kỹ năng" htmlFor="as-skill"><Select id="as-skill" value={skill} onChange={(e) => setSkill(e.target.value)}><option value="">Không gắn</option>{data.skills.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Tiêu chí đạt" htmlFor="as-crit"><Input id="as-crit" value={crit} onChange={(e) => setCrit(e.target.value)} /></Field>
        <Field label="Thời hạn" htmlFor="as-due" hint={p ? `Trong ${date(p.period_from)} đến ${date(p.period_to)}` : undefined}><Input id="as-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function AssessDialog({ open, onClose, data, onDone }: { open: boolean; onClose: () => void; data: Resp; onDone: () => void }) {
  const toast = useToast();
  const [skill, setSkill] = React.useState(data.matrix[0]?.skill_id ?? "");
  const [level, setLevel] = React.useState("3");
  const [course, setCourse] = React.useState(false);
  const [ev, setEv] = React.useState<string[]>([]);
  const [assessed, setAssessed] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [result, setResult] = React.useState<{ previous_level: number | null; level: number | null; level_changed: boolean; blocked_reason: string | null } | null>(null);
  React.useEffect(() => { if (open) { setSkill(data.matrix[0]?.skill_id ?? ""); setEv([]); setAssessed(false); setCourse(false); setReason(""); setResult(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useAction(async (key: string) => { const r = await api.post<NonNullable<typeof result>>("/skill-assessments", { employment_id: data.employee!.employment_id, skill_id: skill, proposed_level: Number(level), course_completed: course, work_evidence_ids: ev, work_evidence_assessed: assessed, reason }, key); setResult(r.data); return r; });
  return (
    <Modal open={open} onClose={onClose} title={`Đánh giá lại năng lực: ${data.employee?.full_name}`} size="md" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" loading={act.pending} disabledReason={result ? "Đã ghi; mở lại để đánh giá kỹ năng khác" : reason.trim().length < 10 ? "Ghi căn cứ đánh giá" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: r.data.level_changed ? "success" : "warning", title: r.data.level_changed ? "Đã cập nhật mức năng lực" : "Giữ nguyên mức năng lực", detail: r.data.blocked_reason ?? undefined }); onDone(); } }}>Ghi đánh giá</Button></>}>
      <div className="space-y-3">
        <Field label="Kỹ năng" htmlFor="sa-skill"><Select id="sa-skill" value={skill} onChange={(e) => setSkill(e.target.value)}>{(data.matrix.length ? data.matrix.map((m) => ({ id: m.skill_id, name: m.name })) : data.skills).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Mức đề xuất (1-5)" htmlFor="sa-level"><Select id="sa-level" value={level} onChange={(e) => setLevel(e.target.value)}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
        <Checkbox label="Đã hoàn thành khoá học liên quan" checked={course} onChange={setCourse} description="Hoàn thành khoá học không đủ để nâng mức" />
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-navy">Bằng chứng công việc</legend>
          <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-border p-2">
            {data.evidence.length ? data.evidence.map((e) => <label key={e.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={ev.includes(e.id)} onChange={() => setEv((s) => (s.includes(e.id) ? s.filter((x) => x !== e.id) : [...s, e.id]))} /><span>{e.title} <span className="text-xs text-muted">({e.kind === "course_certificate" ? "chứng nhận khoá học, không tính là bằng chứng công việc" : e.source})</span></span></label>) : <p className="text-xs text-muted">Chưa có bằng chứng.</p>}
          </div>
        </fieldset>
        <Checkbox label="Tôi đã đánh giá trực tiếp sản phẩm công việc này" checked={assessed} onChange={setAssessed} />
        <Field label="Căn cứ đánh giá" htmlFor="sa-reason"><Textarea id="sa-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {result ? <Notice tone={result.level_changed ? "success" : "warning"} title={`Mức: ${result.previous_level ?? "chưa có"} → ${result.level ?? "chưa có"}`}>{result.blocked_reason ?? "Đã cập nhật dựa trên bằng chứng công việc được đánh giá."}</Notice> : null}
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function NoteDialog({ open, onClose, data, onDone }: { open: boolean; onClose: () => void; data: Resp; onDone: () => void }) {
  const toast = useToast();
  const [body, setBody] = React.useState("");
  const [sd, setSd] = React.useState("2026-12-02");
  const [nd, setNd] = React.useState("");
  React.useEffect(() => { if (open) { setBody(""); setNd(""); } }, [open]);
  const plan = data.plans.find((p) => p.kind === "development");
  const act = useAction(async (key: string) => api.post("/coaching-notes", { employment_id: data.employee!.employment_id, plan_id: plan?.id ?? null, body, session_date: sd, next_session: nd || null }, key));
  return (
    <Modal open={open} onClose={onClose} title="Thêm ghi chú coaching (riêng tư)" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={body.trim().length < 10 ? "Nội dung tối thiểu 10 ký tự" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã lưu ghi chú coaching" }); onDone(); } }}>Lưu ghi chú</Button></>}>
      <div className="space-y-3">
        <p className="flex items-center gap-1.5 text-xs text-muted"><Lock className="h-3.5 w-3.5" aria-hidden />Chỉ người viết, nhân viên và quản lý trực tiếp xem được. Nhật ký hệ thống không ghi nội dung.</p>
        <Field label="Ngày phiên" htmlFor="cn-sd"><Input id="cn-sd" type="date" value={sd} onChange={(e) => setSd(e.target.value)} /></Field>
        <Field label="Nội dung" htmlFor="cn-body"><Textarea id="cn-body" rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Tiến độ, điểm cần hỗ trợ, hành động thống nhất" /></Field>
        <Field label="Phiên tiếp theo" htmlFor="cn-nd"><Input id="cn-nd" type="date" value={nd} onChange={(e) => setNd(e.target.value)} /></Field>
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}
