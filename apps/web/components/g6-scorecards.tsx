"use client";
/**
 * S33 Giao KPI và cam kết mục tiêu: scorecard cá nhân (trọng số 100%, mục tiêu chốt trước kỳ), phê duyệt và xác nhận của nhân viên tách riêng,
 * đổi mục tiêu giữa kỳ chỉ hiệu lực tương lai (có diff), mô phỏng điểm, chốt điểm cuối và đề xuất thưởng chỉ từ scorecard final.
 */
import * as React from "react";
import { ArrowLeftRight, BadgeCheck, CalendarClock, CheckCircle2, Circle, ClipboardList, Gift, Layers, Lock, Play, PenLine, Scale, Send, Target } from "lucide-react";
import { Button, Card, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, Notice, Select, StatusBadge, Textarea, useToast, cn, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { ApprovalDialog, StatTile } from "@/components/common";
import { api, useAction, useApi, useUrlState, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dateTime, date, moneyFull, number, percent, periodLabel } from "@/lib/format";
import { ConflictBanner, CoverageBar, FinalScore, LabeledSelect, MetricStatusBadge, PERIOD_OPTIONS, RuleNotice, ScoreStatusBadge, ScorecardStatusBadge, errorText, fmtMetric, fmtScore, fmtTarget, pctOf, type ScoreItem, type ScorecardDTO } from "./g6-shared";

interface Row { id: string; employment_id: string; employee_code: string | null; full_name: string | null; unit_name: string | null; position_title: string | null; status: string; version: number; coverage: string; final_score: string | null; score_status: string; score_reason: string | null; weights_total: string; weights_ok: boolean; acknowledged_at: string | null; acknowledgement_policy: string; missing_metrics: string[]; provisional_metrics: string[] }
interface ListResp { items: Row[]; summary: { period: string; total: number; final_count: number; incomplete_count: number; provisional_count: number; complete_ratio: string | null; avg_coverage: string | null; unacknowledged: number } }
interface Approval { id: string; kind: string; title: string; summary: string | null; state: string; subject_hash: string; requested_by_name: string; assignee_role: string | null; created_at: string | null; due_at: string | null; decided_by_name: string | null; decided_at: string | null; decision: string | null }
interface TargetChange { id: string; scorecard_metric_id: string; metric_definition_id: string; current_target: string | null; proposed_target: string; effective_from: string; reason: string; state: string; approval_id: string | null; requested_by_name: string; created_at: string | null; decided_at: string | null }
interface Detail extends ScorecardDTO { employee: { employee_code: string; full_name: string; unit_name: string | null; position_title: string | null } | null; subject_hash: string | null; created_by_name: string; activated_by_name: string | null; finalized_by_name: string | null; approvals: Approval[]; pending_approval_id: string | null; target_changes: TargetChange[]; metric_history: { id: string; name: string; target: string | null; effective_from: string; effective_to: string | null; change_request_id: string | null }[]; bonus: { id: string; state: string; amount: string | null }[]; is_self: boolean; acknowledged_by?: string | null }
interface PendingApproval { id: string; kind: string; subject_id: string; subject_hash: string; title: string; summary: string | null; can_decide: boolean; cannot_reason: string | null }
interface Template { code: string; name: string; family: string; weights_total: string; items: { metric_id: string; weight: string; target: string | null; note: string; metric: { name: string; unit: string; direction: string } | null }[] }

const ROLE_LABEL: Record<string, string> = { hr_ops: "HR hiệu suất", manager: "Quản lý trực tiếp", ceo: "Lãnh đạo" };

export function G6Scorecards() {
  const { can, canAny, session } = useSession();
  const toast = useToast();
  const [f, setF] = useUrlState({ period: "2026-11", id: "", status: "" });
  const list = useApi<ListResp>(`/scorecards?period=${f.period}&limit=200${f.status ? `&score_status=${f.status}` : ""}`);
  const selfId = session?.current?.self?.employment_id ?? null;
  const rows = list.data?.items ?? [];
  const selectedId = f.id && rows.some((r) => r.id === f.id) ? f.id : rows.find((r) => r.employment_id === selfId)?.id ?? rows[0]?.id ?? null;
  const detail = useApi<Detail>(selectedId ? `/scorecards/${selectedId}` : null);
  const pend = useApi<PendingApproval[]>("/performance-approvals");
  const [conflict, setConflict] = React.useState<ApiError | null>(null);
  const [openCreate, setOpenCreate] = React.useState(false);
  const [openSim, setOpenSim] = React.useState(false);
  const [openSubmit, setOpenSubmit] = React.useState(false);
  const [openActivate, setOpenActivate] = React.useState(false);
  const [openFinalize, setOpenFinalize] = React.useState<null | "freeze" | "finalize">(null);
  const [openBonus, setOpenBonus] = React.useState(false);
  const [decide, setDecide] = React.useState<PendingApproval | null>(null);
  const reloadAll = () => { list.reload(); detail.reload(); pend.reload(); };

  const guard = <T,>(p: Promise<T>) => p.catch((e: ApiError) => { if (e.code === "VERSION_CONFLICT" || e.code === "APPROVAL_STALE") setConflict(e); throw e; });
  const submit = useAction(async (key: string, d: Detail, note: string) => guard(api.post<{ approval_id: string }>(`/scorecards/${d.id}/submit`, { expected_version: d.version, note: note || undefined }, key)));
  const ack = useAction(async (key: string, d: Detail) => guard(api.post(`/scorecards/${d.id}/acknowledge`, { expected_version: d.version }, key)));
  const freeze = useAction(async (key: string, d: Detail, mode: "freeze" | "finalize", reason: string) => guard(api.post(`/scorecards/${d.id}/${mode}`, mode === "finalize" ? { expected_version: d.version, reason: reason || undefined } : { expected_version: d.version }, key)));
  const decideAct = useAction(async (key: string, a: PendingApproval, body: { decision: "approved" | "rejected"; reason: string; expected_subject_hash: string }) => guard(api.post(`/performance-approvals/${a.id}/decisions`, { decision: body.decision, reason: body.reason || undefined, expected_subject_hash: body.expected_subject_hash }, key)));

  const d = detail.data;
  const myPending = (pend.data ?? []).filter((a) => d && (a.subject_id === d.id || d.target_changes.some((t) => t.id === a.subject_id)));
  const periodEnded = d ? `${d.period}-31` < (session?.now ?? "").slice(0, 10) || d.period < (session?.now ?? "").slice(0, 7) : false;

  const columns: Column<Row>[] = [
    { key: "employee_code", header: "Nhân sự", sticky: true, cell: (r) => <span><span className="block font-semibold text-navy">{r.full_name}</span><span className="text-xs text-muted">{r.employee_code} · {r.unit_name}</span></span> },
    { key: "status", header: "Trạng thái", cell: (r) => <ScorecardStatusBadge status={r.status} /> },
    { key: "weights_total", header: "Tổng trọng số", align: "right", cell: (r) => <span className={r.weights_ok ? "" : "font-bold text-danger"}>{pctOf(r.weights_total)}</span> },
    { key: "coverage", header: "Độ phủ dữ liệu", cell: (r) => <CoverageBar coverage={r.coverage} /> },
    { key: "final_score", header: "Điểm cuối", align: "right", cell: (r) => (r.final_score === null ? <span className="text-xs text-muted">Chưa đủ dữ liệu</span> : <b>{fmtScore(r.final_score)}</b>) },
    { key: "score_status", header: "Dữ liệu", cell: (r) => <span title={r.score_reason ?? undefined}><ScoreStatusBadge status={r.score_status} /></span> },
    { key: "ack", header: "Nhân viên xác nhận", cell: (r) => (r.acknowledged_at ? <StatusBadge tone="success">Đã xác nhận</StatusBadge> : r.acknowledgement_policy === "required" && ["active", "frozen", "reviewed_final"].includes(r.status) ? <StatusBadge tone="warning">Chưa xác nhận</StatusBadge> : <span className="text-xs text-muted">Chưa áp dụng</span>) }
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Giao KPI và cam kết mục tiêu"
        subtitle="Giao bộ mục tiêu theo vai trò, trọng số và phiên bản được xác nhận."
        actions={
          <>
            <Button icon={<Layers className="h-4 w-4" />} onClick={() => setOpenCreate(true)} disabledReason={can("scorecard.manage") ? null : "Chỉ quản lý hoặc HR giao KPI"}>Chọn bộ mẫu</Button>
            <Button icon={<Play className="h-4 w-4" />} onClick={() => setOpenSim(true)} disabledReason={d ? null : "Chọn scorecard để mô phỏng"}>Mô phỏng điểm</Button>
            <Button variant="primary" icon={<Send className="h-4 w-4" />} onClick={() => setOpenSubmit(true)} disabledReason={!can("scorecard.manage") ? "Chỉ quản lý hoặc HR gửi duyệt" : !d ? "Chọn scorecard" : d.status !== "draft" ? "Chỉ gửi xác nhận scorecard đang soạn" : !d.weights_ok ? d.weights_message ?? "Tổng trọng số phải bằng 100%" : d.pending_approval_id ? "Scorecard đang chờ duyệt" : null}>Gửi xác nhận</Button>
          </>
        }
      />
      <ConflictBanner error={conflict} onReload={() => { setConflict(null); reloadAll(); }} />

      <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface p-4 shadow-card sm:grid-cols-2 xl:grid-cols-4">
        <LabeledSelect label="Nhân sự" value={selectedId ?? ""} onChange={(v) => setF({ id: v })} options={rows.length ? rows.map((r) => ({ value: r.id, label: `${r.employee_code} · ${r.full_name}` })) : [{ value: "", label: "Không có scorecard trong phạm vi" }]} />
        <div className="text-xs font-semibold text-muted">Vai trò / Chức danh<div className="mt-1 flex h-10 items-center rounded-md border border-border bg-subtle px-3 text-sm font-normal text-navy">{d?.employee?.position_title ?? "N/A"}</div></div>
        <LabeledSelect label="Kỳ đánh giá" value={f.period} onChange={(v) => setF({ period: v, id: null })} options={PERIOD_OPTIONS.map((p) => ({ value: p, label: periodLabel(p) }))} />
        <div className="text-xs font-semibold text-muted">Phiên bản mục tiêu<div className="mt-1 flex h-10 items-center justify-between gap-2 rounded-md border border-border bg-subtle px-3 text-sm font-normal text-navy">{d ? <>v{d.version}<ScorecardStatusBadge status={d.status} /></> : "N/A"}</div></div>
      </div>

      <MetaBar meta={detail.meta ?? list.meta} onRefresh={reloadAll} />
      {!selectedId && !list.loading ? (
        <EmptyState title="Chưa có scorecard trong kỳ và phạm vi đang chọn" description="Chọn bộ mẫu để giao KPI cho nhân sự trong phạm vi của bạn." />
      ) : (
        <ApiState state={detail}>
          {(sc) => (
            <>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <Card className="xl:col-span-2" title="Bộ mục tiêu (Scorecard cá nhân)" icon={<Target className="h-5 w-5" />} actions={<StatusBadge tone={sc.weights_ok ? "info" : "danger"} icon={false}>{sc.items.length} KPI · Tổng trọng số: {pctOf(sc.weights_total)}</StatusBadge>}>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full min-w-[760px] text-sm">
                      <caption className="sr-only">Bộ mục tiêu của {sc.employee?.full_name}</caption>
                      <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2.5">#</th><th className="px-3 py-2.5">KPI</th><th className="px-3 py-2.5">Chỉ tiêu / Mục tiêu</th><th className="px-3 py-2.5 text-right">Trọng số</th><th className="px-3 py-2.5 text-right">Thực tế</th><th className="px-3 py-2.5 text-right">Điểm</th><th className="px-3 py-2.5">Ghi chú</th></tr></thead>
                      <tbody>
                        {sc.items.map((it, i) => (
                          <tr key={it.scorecard_metric_id} className="border-t border-border align-top">
                            <td className="px-3 py-3 text-muted">{i + 1}</td>
                            <td className="px-3 py-3"><span className="block font-semibold text-navy">{it.name}</span><span className="text-xs text-muted">{it.code} · nguồn {it.source}</span></td>
                            <td className="px-3 py-3 tabular-nums">{fmtTarget(it)}{it.effective_to ? <span className="block text-xs text-muted">đến {date(it.effective_to)}</span> : null}</td>
                            <td className="px-3 py-3 text-right font-semibold tabular-nums">{pctOf(it.weight)}</td>
                            <td className="px-3 py-3 text-right tabular-nums">{it.observation?.value !== null && it.observation?.value !== undefined ? fmtMetric(it.observation.value, it.unit) : <span className="text-muted">N/A</span>}<span className="mt-1 block"><MetricStatusBadge status={it.status} source={it.observation?.source_status} /></span></td>
                            <td className="px-3 py-3 text-right font-bold tabular-nums">{it.score === null ? <span className="text-xs font-normal text-muted">Chưa đủ dữ liệu</span> : fmtScore(it.score)}{it.capped ? <span className="block text-[11px] font-normal text-warning">chạm trần {it.cap}</span> : null}</td>
                            <td className="px-3 py-3 text-xs text-muted">{it.note}{it.reason ? <span className="mt-1 block text-warning">{it.reason}</span> : null}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className={cn("border-t border-border font-bold", sc.weights_ok ? "bg-primary-soft text-navy" : "bg-danger-soft text-danger")}>
                          <td className="px-3 py-3" colSpan={3}>Tổng trọng số</td>
                          <td className="px-3 py-3 text-right tabular-nums">{pctOf(sc.weights_total)}</td>
                          <td className="px-3 py-3" colSpan={3}>{sc.weights_ok ? "Đủ 100%" : `${sc.weights_message}. Không thể kích hoạt.`}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Độ phủ dữ liệu (theo trọng số)</p><CoverageBar coverage={sc.coverage} /></div>
                    <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Điểm cuối</p><FinalScore value={sc.final_score} status={sc.score_status} subtotal={sc.observed_subtotal} coverage={sc.coverage} /></div>
                    <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Trạng thái dữ liệu</p><ScoreStatusBadge status={sc.score_status} />{sc.score_reason ? <p className="mt-1 text-xs text-muted">{sc.score_reason}</p> : null}</div>
                  </div>
                  {sc.bonus.length ? <p className="mt-3 text-xs text-muted">Đề xuất thưởng KPI: {sc.bonus.map((b) => `${b.state === "earned" ? "chờ duyệt" : b.state}${b.amount ? ` · ${moneyFull(b.amount)}` : " · số tiền ẩn theo quyền"}`).join("; ")}</p> : null}
                </Card>

                <div className="space-y-5">
                  <Card title="Phê duyệt mục tiêu" icon={<ClipboardList className="h-5 w-5" />}>
                    <ol className="space-y-3">
                      <Step done title={<>Người giao KPI <span className="font-normal text-muted">({sc.created_by_name})</span></>} sub={`Tạo ngày ${dateTime(sc.created_at)}`} />
                      {sc.approvals.filter((a) => a.kind === "scorecard").map((a) => (
                        <Step key={a.id} done={a.state === "approved"} warn={a.state === "pending"} title={<>Phê duyệt cấp tiếp theo <span className="font-normal text-muted">({ROLE_LABEL[a.assignee_role ?? ""] ?? a.assignee_role})</span></>} sub={a.state === "pending" ? `Chờ phê duyệt · gửi bởi ${a.requested_by_name}` : `${a.decision === "approved" ? "Đã phê duyệt" : "Từ chối"} · ${a.decided_by_name ?? ""} · ${dateTime(a.decided_at)}`} />
                      ))}
                      <Step done={Boolean(sc.activated_at)} title="Kích hoạt" sub={sc.activated_at ? `${sc.activated_by_name ?? ""} · hiệu lực từ ${date(sc.effective_from)}` : "Chưa kích hoạt"} />
                      {sc.finalized_at ? <Step done title="Chốt điểm cuối" sub={`${sc.finalized_by_name ?? ""} · ${dateTime(sc.finalized_at)}`} /> : null}
                    </ol>
                    <div className="mt-4 flex flex-wrap gap-2">
                      {myPending.map((a) => (
                        <Button key={a.id} size="sm" variant="primary" icon={<BadgeCheck className="h-4 w-4" />} onClick={() => setDecide(a)} disabledReason={a.can_decide ? null : a.cannot_reason ?? "Bạn không phải người duyệt"}>{a.kind === "target_change" ? "Duyệt đổi mục tiêu" : "Duyệt scorecard"}</Button>
                      ))}
                      {sc.status === "reviewed" ? <Button size="sm" variant="primary" icon={<Play className="h-4 w-4" />} onClick={() => setOpenActivate(true)} disabledReason={canAny("scorecard.manage", "performance.manage") ? (!sc.weights_ok ? sc.weights_message : null) : "Bạn không có quyền kích hoạt"}>Kích hoạt</Button> : null}
                      {sc.status === "active" ? <Button size="sm" icon={<Lock className="h-4 w-4" />} onClick={() => setOpenFinalize("freeze")} disabledReason={!canAny("scorecard.manage", "performance.manage") ? "Bạn không có quyền" : !periodEnded ? "Kỳ chưa kết thúc" : null}>Chốt số liệu</Button> : null}
                      {sc.status === "frozen" ? <Button size="sm" icon={<Lock className="h-4 w-4" />} onClick={() => setOpenFinalize("finalize")} disabledReason={!can("performance.manage") ? "Chỉ HR hiệu suất chốt điểm cuối" : sc.score_status !== "final" ? "Chưa đủ dữ liệu hoặc còn KPI tạm tính; điểm cuối để trống" : null}>Chốt điểm cuối</Button> : null}
                    </div>
                  </Card>
                  <Card title="Cam kết của nhân sự" icon={<PenLine className="h-5 w-5" />}>
                    <p className="text-sm text-muted">Nhân sự xác nhận đã đọc và cam kết bộ mục tiêu. Xác nhận không làm mất quyền phản hồi hay khiếu nại.</p>
                    {sc.acknowledged_at ? (
                      <div className="mt-3 flex items-center gap-3 rounded-lg border border-success/30 bg-success-soft p-3"><CheckCircle2 className="h-6 w-6 text-success" aria-hidden /><div><p className="font-bold text-success">Đã cam kết</p><p className="text-xs text-muted">{sc.employee?.full_name} · {dateTime(sc.acknowledged_at)}</p></div></div>
                    ) : (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-subtle p-3">
                        <p className="text-sm font-semibold text-navy">{sc.acknowledgement_policy === "required" ? (sc.status === "active" ? "Chờ nhân sự xác nhận" : "Xác nhận sau khi kích hoạt") : "Không bắt buộc xác nhận"}</p>
                        {sc.is_self ? <Button size="sm" variant="primary" onClick={async () => { const r = await ack.run(sc); if (r) { toast.push({ tone: "success", title: "Đã xác nhận cam kết" }); reloadAll(); } }} loading={ack.pending} disabledReason={sc.status !== "active" ? "Chỉ xác nhận scorecard đang hiệu lực" : null}>Xác nhận cam kết</Button> : null}
                      </div>
                    )}
                  </Card>
                </div>
              </div>

              <TargetChangePanel sc={sc} onDone={reloadAll} onConflict={setConflict} />
            </>
          )}
        </ApiState>
      )}

      <Card title={`Scorecard trong phạm vi · ${periodLabel(f.period)}`} icon={<Scale className="h-5 w-5" />} actions={<>
        <LabeledSelect label="Dữ liệu" value={f.status} onChange={(v) => setF({ status: v || null })} options={[{ value: "", label: "Tất cả" }, { value: "final", label: "Đủ dữ liệu" }, { value: "incomplete", label: "Chưa đủ dữ liệu" }, { value: "provisional", label: "Tạm tính" }]} className="w-40" />
        <Button icon={<Gift className="h-4 w-4" />} onClick={() => setOpenBonus(true)} disabledReason={can("variable_pay.manage") ? null : "Chỉ C&B tạo đề xuất thưởng"}>Tạo đề xuất thưởng KPI</Button>
      </>}>
        <ApiState state={list}>
          {(l) => (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile label="Scorecard" value={number(l.summary.total)} />
                <StatTile label="Đủ dữ liệu (final)" value={number(l.summary.final_count)} hint={l.summary.complete_ratio === null ? "Chưa có scorecard" : `Tỷ lệ ${percent(Number(l.summary.complete_ratio), 0)}`} tone="good" />
                <StatTile label="Chưa đủ dữ liệu / tạm tính" value={`${l.summary.incomplete_count} / ${l.summary.provisional_count}`} hint="Không tạo đề xuất thưởng" tone={l.summary.incomplete_count + l.summary.provisional_count ? "warn" : "neutral"} />
                <StatTile label="Chưa xác nhận cam kết" value={number(l.summary.unacknowledged)} />
              </div>
              <DataTable columns={columns} rows={l.items} rowKey={(r) => r.id} onRowClick={(r) => setF({ id: r.id })} selected={selectedId ? [selectedId] : []} caption="Danh sách scorecard" footer={{ total: l.items.length, source: "Scorecard + quan sát nguồn", asOf: list.meta?.as_of ?? null }} mobileCard={(r) => <div className="flex items-start justify-between gap-2"><div><p className="font-semibold text-navy">{r.full_name}</p><p className="text-xs text-muted">{r.employee_code} · {r.unit_name}</p><div className="mt-1"><ScoreStatusBadge status={r.score_status} /></div></div><div className="text-right"><p className="text-xs text-muted">Điểm cuối</p><p className="font-bold">{r.final_score === null ? "Chưa đủ dữ liệu" : fmtScore(r.final_score)}</p></div></div>} />
            </div>
          )}
        </ApiState>
      </Card>
      <RuleNotice title="Lưu ý theo quy tắc hệ thống">Không đổi mục tiêu hồi tố để đổi thưởng; tổng trọng số bằng 100% trước khi kích hoạt; KPI thiếu dữ liệu giữ N/A, không tự chia lại trọng số.</RuleNotice>

      <CreateScorecard open={openCreate} onClose={() => setOpenCreate(false)} period={f.period} onDone={(id) => { setOpenCreate(false); setF({ id }); list.reload(); }} />
      {d ? <Simulate open={openSim} onClose={() => setOpenSim(false)} sc={d} /> : null}
      {d ? <SubmitDialog open={openSubmit} onClose={() => setOpenSubmit(false)} sc={d} pending={submit.pending} onSubmit={async (note) => { const r = await submit.run(d, note); setOpenSubmit(false); if (r) { toast.push({ tone: "success", title: "Đã gửi phê duyệt scorecard" }); reloadAll(); } }} /> : null}
      {d ? <ActivateDialog open={openActivate} onClose={() => setOpenActivate(false)} sc={d} onDone={() => { setOpenActivate(false); reloadAll(); }} onConflict={setConflict} /> : null}
      <ConfirmDialog
        open={Boolean(openFinalize && d)}
        onClose={() => setOpenFinalize(null)}
        title={openFinalize === "finalize" ? "Chốt điểm cuối scorecard" : "Chốt số liệu sau kỳ"}
        confirmLabel={openFinalize === "finalize" ? "Chốt điểm cuối" : "Chốt số liệu"}
        tone="warning"
        loading={freeze.pending}
        description={d ? <div className="space-y-1 text-sm"><p>{d.employee?.full_name} · {periodLabel(d.period)} · phiên bản v{d.version}</p><p>Điểm: {d.final_score === null ? "chưa đủ dữ liệu" : fmtScore(d.final_score)} · độ phủ {pctOf(d.coverage)}</p><p className="text-xs text-muted">Điểm cuối chỉ chốt khi đủ dữ liệu; đề xuất thưởng chỉ tạo từ scorecard đã chốt, không sửa lương hợp đồng.</p></div> : null}
        onConfirm={async (reason) => { if (!d || !openFinalize) return; const r = await freeze.run(d, openFinalize, reason); setOpenFinalize(null); if (r) { toast.push({ tone: "success", title: openFinalize === "finalize" ? "Đã chốt điểm cuối" : "Đã chốt số liệu" }); reloadAll(); } }}
      />
      {decide ? (
        <ApprovalDialog
          open={Boolean(decide)}
          onClose={() => setDecide(null)}
          pending={decideAct.pending}
          subject={{ title: decide.title, target: d?.employee ? `${d.employee.employee_code} · ${d.employee.full_name}` : decide.subject_id, version: d?.version ?? 1, hash: decide.subject_hash, before: decide.kind === "target_change" ? <span>{decide.summary}</span> : <ul className="text-sm">{d?.items.map((i) => <li key={i.scorecard_metric_id}>{i.name}: {fmtTarget(i)} · {pctOf(i.weight)}</li>)}</ul>, totals: d ? [{ label: "Tổng trọng số", value: pctOf(d.weights_total) }, { label: "Số KPI", value: String(d.items.length) }] : undefined, blockers: d && !d.weights_ok && decide.kind === "scorecard" ? [d.weights_message ?? "Tổng trọng số khác 100%"] : [] }}
          allowApprove={decide.can_decide}
          approveDisabledReason={decide.cannot_reason}
          onDecide={async (body) => { const r = await decideAct.run(decide, body); setDecide(null); if (r) { toast.push({ tone: "success", title: body.decision === "approved" ? "Đã phê duyệt" : "Đã từ chối" }); reloadAll(); } }}
        />
      ) : null}
      <BonusDialog open={openBonus} onClose={() => setOpenBonus(false)} period={f.period} onDone={() => list.reload()} />
    </div>
  );
}

function Step({ done, warn, title, sub }: { done?: boolean; warn?: boolean; title: React.ReactNode; sub: string }) {
  return (
    <li className={cn("flex items-start gap-3 rounded-lg p-2", done ? "bg-success-soft/60" : warn ? "bg-warning-soft/60" : "")}>
      {done ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-label="Đã xong" /> : <Circle className={cn("mt-0.5 h-5 w-5 shrink-0", warn ? "text-warning" : "text-muted")} aria-label="Chưa xong" />}
      <div className="min-w-0"><p className="text-sm font-semibold text-navy">{title}</p><p className="text-xs text-muted">{sub}</p></div>
    </li>
  );
}

function TargetChangePanel({ sc, onDone, onConflict }: { sc: Detail; onDone: () => void; onConflict: (e: ApiError) => void }) {
  const { can, session } = useSession();
  const toast = useToast();
  const changeable = sc.items.filter((i) => i.direction !== "range");
  const [metric, setMetric] = React.useState(changeable[0]?.scorecard_metric_id ?? "");
  const [proposed, setProposed] = React.useState("");
  const [eff, setEff] = React.useState("");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { setMetric(changeable[0]?.scorecard_metric_id ?? ""); setProposed(""); setReason(""); setEff(""); }, [sc.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const it: ScoreItem | undefined = sc.items.find((i) => i.scorecard_metric_id === metric);
  const diff = it && it.target !== null && proposed && !Number.isNaN(Number(proposed)) ? Number(proposed) - Number(it.target) : null;
  const today = (session?.now ?? new Date().toISOString()).slice(0, 10);
  const act = useAction(async (key: string) => {
    try {
      return await api.post<{ change_request_id: string }>(`/scorecards/${sc.id}/target-changes`, { scorecard_metric_id: metric, proposed_target: proposed, effective_from: eff, reason, expected_version: sc.version }, key);
    } catch (e) {
      if ((e as ApiError).code === "VERSION_CONFLICT") onConflict(e as ApiError);
      throw e;
    }
  });
  const disabled = !can("scorecard.manage") ? "Chỉ quản lý hoặc HR đề xuất đổi mục tiêu" : sc.is_self ? "Không tự đổi mục tiêu của chính mình" : !["active", "reviewed"].includes(sc.status) ? "Scorecard đã chốt số liệu hoặc chưa duyệt; giao mục tiêu ở kỳ sau" : !it ? "Chọn KPI" : !proposed || Number.isNaN(Number(proposed)) ? "Nhập mục tiêu đề xuất" : !eff ? "Chọn ngày hiệu lực" : eff < today ? "Ngày hiệu lực phải từ hôm nay trở đi (không hồi tố)" : reason.trim().length < 10 ? "Ghi lý do tối thiểu 10 ký tự" : null;
  return (
    <Card title="Đề xuất thay đổi giữa kỳ" icon={<ArrowLeftRight className="h-5 w-5" />} actions={<StatusBadge tone="info" icon={false}>Đề xuất · Hiệu lực tương lai</StatusBadge>}>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <div className="space-y-3">
          <Field label="KPI áp dụng" htmlFor="tc-metric"><Select id="tc-metric" value={metric} onChange={(e) => setMetric(e.target.value)}>{changeable.map((i) => <option key={i.scorecard_metric_id} value={i.scorecard_metric_id}>{i.name}</option>)}</Select></Field>
          <Field label="Mục tiêu hiện tại" htmlFor="tc-cur"><Input id="tc-cur" readOnly value={it ? fmtTarget(it) : "N/A"} /></Field>
          <Field label={`Mục tiêu đề xuất${it?.unit === "ratio" ? " (tỷ lệ, ví dụ 0.97)" : ""}`} htmlFor="tc-new"><Input id="tc-new" inputMode="decimal" value={proposed} onChange={(e) => setProposed(e.target.value.trim())} /></Field>
          <p className="text-sm">Chênh lệch: {diff === null ? <span className="text-muted">N/A</span> : <b className={diff >= 0 ? "text-success" : "text-danger"}>{diff >= 0 ? "+" : ""}{it ? fmtMetric(String(diff), it.unit) : diff}{it?.target && Number(it.target) !== 0 ? ` (${diff >= 0 ? "+" : ""}${number((diff / Number(it.target)) * 100, 1)}%)` : ""}</b>}</p>
          <Field label="Ngày hiệu lực (từ hôm nay trở đi)" htmlFor="tc-eff"><Input id="tc-eff" type="date" min={today} value={eff} onChange={(e) => setEff(e.target.value)} /></Field>
          <Field label="Lý do" htmlFor="tc-reason"><Textarea id="tc-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
          <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={act.pending} disabledReason={disabled} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo đề xuất đổi mục tiêu", detail: "Chờ phê duyệt; bản cũ giữ nguyên" }); onDone(); } }}>Gửi đề xuất thay đổi</Button>
        </div>
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><CalendarClock className="h-4 w-4 text-primary" aria-hidden />Lộ trình xử lý thay đổi</p>
          {sc.target_changes.length ? (
            <ol className="space-y-3">
              {sc.target_changes.map((t) => (
                <li key={t.id} className="rounded-lg border border-border p-3 text-sm">
                  <p className="font-semibold text-navy">{sc.items.find((i) => i.metric_definition_id === t.metric_definition_id)?.name ?? t.metric_definition_id}</p>
                  <p className="text-xs text-muted">Đề xuất {dateTime(t.created_at)} · bởi {t.requested_by_name}</p>
                  <p className="mt-1">{t.current_target ?? "N/A"} → <b>{t.proposed_target}</b> · hiệu lực {date(t.effective_from)}</p>
                  <div className="mt-1">{t.state === "pending" ? <StatusBadge tone="warning">Chờ phê duyệt</StatusBadge> : t.state === "applied" ? <StatusBadge tone="success">Đã áp dụng từ {date(t.effective_from)}</StatusBadge> : <StatusBadge tone="neutral">{t.state === "rejected" ? "Bị từ chối" : t.state}</StatusBadge>}</div>
                </li>
              ))}
            </ol>
          ) : (
            <EmptyState title="Chưa có đề xuất thay đổi" description="Thay đổi giữa kỳ chỉ có hiệu lực tương lai và cần phê duyệt." />
          )}
        </div>
        <div>
          <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-navy"><Scale className="h-4 w-4 text-primary" aria-hidden />So sánh mục tiêu {it ? `(KPI: ${it.name})` : ""}</p>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <caption className="sr-only">So sánh mục tiêu hiện tại và đề xuất</caption>
              <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">Hiệu lực</th><th className="px-3 py-2 text-right">Mục tiêu</th></tr></thead>
              <tbody>
                {sc.metric_history.filter((h) => !it || h.name === it.name).map((h) => (
                  <tr key={h.id} className="border-t border-border"><td className="px-3 py-2">{date(h.effective_from)}{h.effective_to ? ` đến ${date(h.effective_to)}` : " trở đi"}</td><td className="px-3 py-2 text-right tabular-nums">{it ? fmtMetric(h.target, it.unit) : h.target}</td></tr>
                ))}
                {it && proposed && eff ? <tr className="border-t border-border bg-primary-soft"><td className="px-3 py-2">Đề xuất từ {date(eff)}</td><td className="px-3 py-2 text-right font-bold tabular-nums">{fmtMetric(proposed, it.unit)}</td></tr> : null}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">Bản cũ giữ nguyên cho phần kỳ trước ngày hiệu lực.</p>
        </div>
      </div>
    </Card>
  );
}

function CreateScorecard({ open, onClose, period, onDone }: { open: boolean; onClose: () => void; period: string; onDone: (id: string) => void }) {
  const toast = useToast();
  const tpl = useApi<{ templates: Template[] }>(open ? "/scorecard-templates" : null);
  const dir = useApi<{ employment_id: string; employee_code: string; full_name: string; position_title: string | null }[]>(open ? "/directory" : null);
  const [code, setCode] = React.useState("TPL-SALES");
  const [emp, setEmp] = React.useState("");
  const [per, setPer] = React.useState(period);
  const [eff, setEff] = React.useState(`${period}-01`);
  const [weights, setWeights] = React.useState<Record<string, string>>({});
  const [targets, setTargets] = React.useState<Record<string, string>>({});
  const t = tpl.data?.templates.find((x) => x.code === code) ?? null;
  React.useEffect(() => { if (t) { setWeights(Object.fromEntries(t.items.map((i) => [i.metric_id, String(Number(i.weight) * 100)]))); setTargets(Object.fromEntries(t.items.map((i) => [i.metric_id, i.target ?? ""]))); } }, [t?.code]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { setPer(period); setEff(`${period}-01`); }, [period, open]);
  const total = Object.values(weights).reduce((s, w) => s + (Number(w) || 0), 0);
  const act = useAction(async (key: string) => api.post<{ id: string }>("/scorecards", { employment_id: emp, period: per, effective_from: eff, acknowledgement_policy: "required", template_code: code, metrics: t!.items.map((i) => ({ metric_definition_id: i.metric_id, weight: String(Number(weights[i.metric_id] || 0) / 100), target: i.metric?.direction === "range" ? null : targets[i.metric_id] || null, note: i.note })) }, key));
  return (
    <Modal open={open} onClose={onClose} title="Chọn bộ mẫu và giao scorecard" size="lg" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!emp ? "Chọn nhân sự" : !t ? "Chọn bộ mẫu" : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã tạo scorecard nháp", detail: Math.abs(total - 100) > 0.0001 ? "Tổng trọng số khác 100%: chưa gửi duyệt hoặc kích hoạt được" : "Gửi xác nhận để phê duyệt" }); onDone(r.data.id); } }}>Tạo scorecard nháp</Button></>}>
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Bộ mẫu" htmlFor="sc-tpl"><Select id="sc-tpl" value={code} onChange={(e) => setCode(e.target.value)}>{(tpl.data?.templates ?? []).map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</Select></Field>
          <Field label="Nhân sự (trong phạm vi)" htmlFor="sc-emp"><Select id="sc-emp" value={emp} onChange={(e) => setEmp(e.target.value)}><option value="">Chọn nhân sự</option>{(dir.data ?? []).map((p) => <option key={p.employment_id} value={p.employment_id}>{p.employee_code} · {p.full_name}{p.position_title ? ` · ${p.position_title}` : ""}</option>)}</Select></Field>
          <Field label="Kỳ" htmlFor="sc-per"><Select id="sc-per" value={per} onChange={(e) => { setPer(e.target.value); setEff(`${e.target.value}-01`); }}>{PERIOD_OPTIONS.map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}</Select></Field>
          <Field label="Ngày hiệu lực" htmlFor="sc-eff"><Input id="sc-eff" type="date" value={eff} onChange={(e) => setEff(e.target.value)} /></Field>
        </div>
        {t ? (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <caption className="sr-only">KPI trong bộ mẫu</caption>
              <thead className="bg-table-head text-left text-navy"><tr><th className="px-3 py-2">KPI</th><th className="px-3 py-2">Mục tiêu</th><th className="px-3 py-2">Trọng số (%)</th></tr></thead>
              <tbody>
                {t.items.map((i) => (
                  <tr key={i.metric_id} className="border-t border-border">
                    <td className="px-3 py-2"><span className="font-semibold text-navy">{i.metric?.name ?? i.metric_id}</span><span className="block text-xs text-muted">{i.note}</span></td>
                    <td className="px-3 py-2">{i.metric?.direction === "range" ? <span className="text-xs text-muted">Theo dải trong định nghĩa</span> : <label><span className="sr-only">Mục tiêu {i.metric?.name}</span><Input inputMode="decimal" value={targets[i.metric_id] ?? ""} onChange={(e) => setTargets((s) => ({ ...s, [i.metric_id]: e.target.value.trim() }))} /></label>}</td>
                    <td className="px-3 py-2"><label><span className="sr-only">Trọng số {i.metric?.name}</span><Input inputMode="decimal" value={weights[i.metric_id] ?? ""} onChange={(e) => setWeights((s) => ({ ...s, [i.metric_id]: e.target.value.trim() }))} /></label></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className={cn("border-t border-border font-bold", Math.abs(total - 100) < 0.0001 ? "bg-primary-soft text-navy" : "bg-danger-soft text-danger")}><td className="px-3 py-2" colSpan={2}>Tổng trọng số</td><td className="px-3 py-2">{number(total, 2)}%</td></tr></tfoot>
            </table>
          </div>
        ) : null}
        {Math.abs(total - 100) > 0.0001 ? <Notice tone="warning" title="Tổng trọng số khác 100%">Hệ thống không tự chia lại trọng số. Scorecard vẫn lưu nháp nhưng không gửi duyệt hoặc kích hoạt được tới khi đủ 100%.</Notice> : null}
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function Simulate({ open, onClose, sc }: { open: boolean; onClose: () => void; sc: Detail }) {
  const [actuals, setActuals] = React.useState<Record<string, string>>({});
  const [res, setRes] = React.useState<{ weights_total: string; weights_ok: boolean; weights_message: string | null; coverage: string; observed_subtotal: string | null; final_score: string | null; status: string; reason: string | null; items: { metric_definition_id: string; name: string; status: string; score: string | null; contribution: string | null; capped: boolean; reason: string | null }[] } | null>(null);
  React.useEffect(() => { if (open) { setRes(null); setActuals(Object.fromEntries(sc.items.map((i) => [i.metric_definition_id, i.observation?.value ?? ""]))); } }, [open, sc]);
  const act = useAction(async (key: string) => { void key; const r = await api.post<NonNullable<typeof res>>("/scorecards/simulate", { metrics: sc.items.map((i) => ({ metric_definition_id: i.metric_definition_id, weight: i.weight, target: i.target, actual: actuals[i.metric_definition_id] ? actuals[i.metric_definition_id] : null, sample_size: i.observation?.sample_size ?? null })) }); setRes(r.data); return r; });
  return (
    <Modal open={open} onClose={onClose} title="Mô phỏng điểm (không ghi dữ liệu)" size="lg" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<Play className="h-4 w-4" />} loading={act.pending} onClick={() => act.run()}>Mô phỏng</Button></>}>
      <p className="mb-3 text-sm text-muted">Để trống ô thực tế để giả định thiếu dữ liệu: hệ thống giữ N/A và độ phủ, không coi là 0.</p>
      <div className="space-y-2">
        {sc.items.map((i) => (
          <Field key={i.metric_definition_id} label={`${i.name} · mục tiêu ${fmtTarget(i)} · trọng số ${pctOf(i.weight)}`} htmlFor={`sim-${i.metric_definition_id}`}>
            <Input id={`sim-${i.metric_definition_id}`} inputMode="decimal" placeholder="Để trống = thiếu dữ liệu" value={actuals[i.metric_definition_id] ?? ""} onChange={(e) => setActuals((s) => ({ ...s, [i.metric_definition_id]: e.target.value.trim() }))} />
          </Field>
        ))}
      </div>
      {res ? (
        <div className="mt-4 space-y-2 rounded-lg border border-border p-3 text-sm">
          {res.items.map((x) => <p key={x.metric_definition_id}>{x.name}: <b>{x.score === null ? "N/A" : fmtScore(x.score)}</b> {x.status !== "scored" ? <span className="text-xs text-warning">({x.reason})</span> : null}</p>)}
          <p>Độ phủ: <b>{pctOf(res.coverage)}</b> · Tổng trọng số: <b>{pctOf(res.weights_total)}</b>{res.weights_message ? <span className="text-danger"> · {res.weights_message}</span> : null}</p>
          <p>Điểm cuối mô phỏng: <FinalScore value={res.final_score} status={res.status} subtotal={res.observed_subtotal} coverage={res.coverage} /></p>
        </div>
      ) : null}
    </Modal>
  );
}

function SubmitDialog({ open, onClose, sc, pending, onSubmit }: { open: boolean; onClose: () => void; sc: Detail; pending: boolean; onSubmit: (note: string) => void }) {
  const [note, setNote] = React.useState("");
  React.useEffect(() => { if (open) setNote(""); }, [open]);
  return (
    <Modal open={open} onClose={onClose} title="Gửi phê duyệt scorecard" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={pending} onClick={() => onSubmit(note)}>Gửi phê duyệt</Button></>}>
      <div className="space-y-3 text-sm">
        <p>{sc.employee?.full_name} · {periodLabel(sc.period)} · phiên bản v{sc.version}</p>
        <ul className="list-disc pl-5">{sc.items.map((i) => <li key={i.scorecard_metric_id}>{i.name}: {fmtTarget(i)} · {pctOf(i.weight)}</li>)}</ul>
        <p className="text-xs text-muted">Phê duyệt gắn mã phiên bản (hash) của bộ mục tiêu này. Người gửi không tự duyệt. Nhân viên xác nhận riêng sau khi kích hoạt.</p>
        <Field label="Ghi chú cho người duyệt" htmlFor="sub-note"><Textarea id="sub-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function ActivateDialog({ open, onClose, sc, onDone, onConflict }: { open: boolean; onClose: () => void; sc: Detail; onDone: () => void; onConflict: (e: ApiError) => void }) {
  const toast = useToast();
  const { session } = useSession();
  const today = (session?.now ?? new Date().toISOString()).slice(0, 10);
  const [eff, setEff] = React.useState(sc.effective_from);
  const [policy, setPolicy] = React.useState(sc.acknowledgement_policy);
  React.useEffect(() => { if (open) { setEff(sc.effective_from < today ? (`${sc.period}-01` === sc.effective_from ? sc.effective_from : today) : sc.effective_from); setPolicy(sc.acknowledgement_policy); } }, [open, sc, today]);
  const act = useAction(async (key: string) => {
    try {
      return await api.post(`/scorecards/${sc.id}/activate`, { expected_version: sc.version, effective_from: eff, acknowledgement_policy: policy }, key);
    } catch (e) {
      if ((e as ApiError).code === "VERSION_CONFLICT") { onConflict(e as ApiError); onClose(); }
      throw e;
    }
  });
  return (
    <Modal open={open} onClose={onClose} title="Kích hoạt scorecard" size="md" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={act.pending} disabledReason={!sc.weights_ok ? sc.weights_message : null} onClick={async () => { const r = await act.run(); if (r) { toast.push({ tone: "success", title: "Đã kích hoạt scorecard", detail: policy === "required" ? "Chờ nhân viên xác nhận" : undefined }); onDone(); } }}>Kích hoạt</Button></>}>
      <div className="space-y-3">
        <p className="text-sm">{sc.employee?.full_name} · {periodLabel(sc.period)} · phiên bản v{sc.version} · tổng trọng số {pctOf(sc.weights_total)}</p>
        <Field label="Ngày hiệu lực" htmlFor="act-eff" hint="Không kích hoạt hồi tố; ngày đầu kỳ chỉ dùng trong 5 ngày đầu kỳ"><Input id="act-eff" type="date" value={eff} onChange={(e) => setEff(e.target.value)} /></Field>
        <Field label="Xác nhận của nhân viên" htmlFor="act-pol"><Select id="act-pol" value={policy} onChange={(e) => setPolicy(e.target.value)}><option value="required">Bắt buộc nhân viên xác nhận</option><option value="optional">Không bắt buộc</option></Select></Field>
        {act.error ? <p className="text-sm text-danger" role="alert">{errorText(act.error)}</p> : null}
      </div>
    </Modal>
  );
}

function BonusDialog({ open, onClose, period, onDone }: { open: boolean; onClose: () => void; period: string; onDone: () => void }) {
  const [res, setRes] = React.useState<{ created: { employee_code: string; final_score: string; amount: string | null }[]; existing: { employee_code: string }[]; skipped: { employee_code: string; reason: string }[] } | null>(null);
  React.useEffect(() => { if (open) setRes(null); }, [open]);
  const act = useAction(async (key: string) => { const r = await api.post<NonNullable<typeof res>>("/kpi-bonus-proposals", { period }, key); setRes(r.data); onDone(); return r; });
  return (
    <Modal open={open} onClose={onClose} title={`Đề xuất thưởng KPI · ${periodLabel(period)}`} size="lg" footer={<><Button onClick={onClose}>Đóng</Button><Button variant="primary" icon={<Gift className="h-4 w-4" />} loading={act.pending} disabledReason={res ? "Đã tạo; mở lại để chạy lần nữa (không tạo trùng)" : null} onClick={() => act.run()}>Tạo đề xuất</Button></>}>
      <p className="text-sm text-muted">Chỉ scorecard đã chốt điểm cuối (đủ dữ liệu) và đạt ngưỡng quy chế mới tạo đề xuất (trạng thái earned, chờ duyệt ở màn Thưởng). Scorecard tạm tính hoặc thiếu nguồn không tạo đề xuất. Không sửa lương hợp đồng.</p>
      {res ? (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div><p className="mb-1 text-sm font-bold text-success">Đã tạo ({res.created.length})</p><ul className="space-y-1 text-sm">{res.created.map((c) => <li key={c.employee_code}>{c.employee_code} · điểm {fmtScore(c.final_score)} · {c.amount ? moneyFull(c.amount) : "số tiền ẩn theo quyền"}</li>)}</ul></div>
          <div><p className="mb-1 text-sm font-bold text-navy">Đã có từ trước ({res.existing.length})</p><ul className="space-y-1 text-sm">{res.existing.map((c) => <li key={c.employee_code}>{c.employee_code}</li>)}</ul></div>
          <div><p className="mb-1 text-sm font-bold text-warning">Bỏ qua ({res.skipped.length})</p><ul className="max-h-64 space-y-1 overflow-y-auto text-xs">{res.skipped.map((c) => <li key={c.employee_code}><b>{c.employee_code}</b>: {c.reason}</li>)}</ul></div>
        </div>
      ) : null}
    </Modal>
  );
}
