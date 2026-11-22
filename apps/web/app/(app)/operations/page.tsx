"use client";
/**
 * S31 Theo dõi thực thi và dừng khẩn cấp (UI_31). Timeline lệnh, hàng đợi, thành công một phần theo từng thao tác,
 * tự cập nhật bằng polling. Hai thao tác tách biệt: Dừng tự động (chặn lệnh tự động mới, generation mới) và
 * Tạm dừng quảng cáo (workflow riêng, phạm vi chọn tường minh, xác nhận bằng chữ). Retry an toàn chỉ đối soát, không gửi lại.
 */
import * as React from "react";
import { AlertTriangle, Ban, CheckCircle2, Clock3, Layers, OctagonPause, PauseCircle, PlayCircle, RefreshCw, RotateCcw, ShieldAlert, UserRound, XCircle } from "lucide-react";
import {
  Button, Card, Checkbox, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, Notice, OperationStateBadge, PlatformIcon, RingProgress, SegmentedControl, Select, StatusBadge, Textarea, useToast, type Column
} from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { useSession } from "@/lib/session";
import { PlanStateBadge, StatTile, pct, type OperationDTO, type PlanDTO } from "@/components/groupE";

interface OpsData {
  kpis: { total_plans: number; total_operations: number; verified: number; partial: number; in_queue: number; attention: number; verified_ratio: number | null; partial_ratio: number | null; attention_ratio: number | null };
  plans_by_state: Record<string, number>;
  ops_by_state: Record<string, number>;
  op_state_labels: Record<string, string>;
  plan_state_labels: Record<string, string>;
  items: PlanDTO[];
  queue: OperationDTO[];
  results: PlanDTO[];
  selected: PlanDTO | null;
  emergency: { automation_frozen: boolean; generation: number; frozen_by_name: string | null; frozen_at: string | null; reason: string | null; pending_automation_ops: number; stale_generation_ops: number; in_flight_ops: number };
  permissions: { can_freeze: boolean; can_resume: boolean; can_pause_ads: boolean; can_reconcile: boolean };
  pause_confirm_text: string;
}
interface EmergencyData {
  automation_frozen: boolean;
  generation: number;
  history: { id: string; action: string; summary: string; actor_name: string | null; occurred_at: string }[];
  resume_checks: { ok: boolean; warnings: { key: string; severity: string; label: string; detail: string }[]; info: { key: string; label: string; detail: string }[]; policy: { policy_version: number; autonomy: string } | null };
}
interface PauseTarget { id: string; name: string; entity_type: string; delivery_status: string; parent_name: string | null; account_name: string; provider: string; eligible: boolean; reason: string | null; experiment_lock_id: string | null }
interface PauseResult { plan_id: string; queued: number; not_paused: number; results: { target_id: string; name: string | null; status: string; reason: string | null; operation_id: string | null }[]; note_vi: string; contaminated_experiments: string[] }

const TIMELINE_LABEL: Record<string, string> = {
  "action.queued": "Tạo lệnh, vào hàng đợi",
  "action.submitted": "Đã gửi tới nền tảng",
  "action.verified": "Đối soát khớp, đã xác minh",
  "action.unknown": "Chưa rõ kết quả, chuyển đối soát",
  "action.blocked": "Bị chặn trước khi gửi",
  "action.failed": "Nền tảng từ chối",
  "action.partial": "Thành công một phần",
  "action.reconcile_requested": "Yêu cầu đối soát lại",
  "emergency.pause_ads": "Yêu cầu tạm dừng khẩn cấp",
  "automation_rule.acted": "Quy tắc tạo lệnh",
  "approval.granted": "Đã duyệt đề xuất"
};
const STATE_COLORS: Record<string, string> = { VERIFIED: "var(--color-success)", PENDING_REVIEW: "var(--color-warning)", QUEUED: "var(--color-border-strong)", SUBMITTED: "var(--color-primary)", RECONCILING: "var(--color-warning)", UNKNOWN: "var(--color-warning)", FAILED: "var(--color-danger)", BLOCKED: "var(--color-danger)", MANUAL_REVIEW: "var(--color-danger)", CANCELLED: "var(--color-muted)" };

function describeOp(o: OperationDTO): string {
  if (o.desired.daily_budget_minor !== undefined) return `${money(String(o.before.daily_budget_minor ?? ""))} → ${money(String(o.desired.daily_budget_minor))}/ngày`;
  if (o.desired.status !== undefined) return o.desired.status === "paused" ? "Tạm dừng" : `Trạng thái ${String(o.desired.status)}`;
  return o.op_kind_label;
}

export default function OperationsPage() {
  const toast = useToast();
  const { session } = useSession();
  const [f, setF] = useUrlState({ plan: "", result: "" });
  const state = useApi<OpsData>(`/operations${qs({ plan: f.plan || null })}`, { pollMs: 5000 });
  const em = useApi<EmergencyData>("/emergency-stops", { pollMs: 15000 });
  const [freezeOpen, setFreezeOpen] = React.useState(false);
  const [resumeOpen, setResumeOpen] = React.useState(false);
  const [pauseOpen, setPauseOpen] = React.useState(false);
  const d = state.data;
  const reloadAll = React.useCallback(() => {
    state.reload();
    em.reload();
  }, [state, em]);

  const freeze = useAction(async (key: string, reason: string) => (await api.post<{ generation: number; already_frozen: boolean; blocked_pending?: number; still_tracking?: number; note_vi: string }>("/emergency-stops/freeze", { reason }, key)).data);
  const reconcile = useAction(async (key: string, id: string) => (await api.post<{ enqueued: string[]; note_vi: string }>(`/operations/${id}/reconcile`, {}, key)).data);
  const doReconcile = async (id: string) => {
    const r = await reconcile.run(id);
    if (r) {
      toast.push({ tone: "info", title: `Đã xếp đối soát ${r.enqueued.length} thao tác`, detail: r.note_vi });
      state.reload();
    } else if (reconcile.error) toast.push({ tone: "danger", title: "Chưa đối soát được", detail: reconcile.error.message });
  };
  const reconcileReason = (canRec: boolean, eligible: boolean) => (!canRec ? "Bạn không có quyền yêu cầu đối soát" : !eligible ? "Chỉ đối soát thao tác chưa rõ kết quả, đang đối soát hoặc cần kiểm tra thủ công" : null);

  const queueCols: Column<OperationDTO>[] = [
    { key: "plan", header: "Lệnh", sticky: true, cell: (o) => <button type="button" className="min-w-[180px] text-left font-semibold text-navy hover:text-primary" onClick={() => setF({ plan: o.plan_id })}>{o.plan_title ?? o.plan_id}<span className="block text-[11px] font-normal text-muted">{o.plan_id} · thao tác {o.seq}</span></button> },
    { key: "target", header: "Phạm vi", cell: (o) => <span className="flex items-center gap-1.5 text-xs"><PlatformIcon provider={o.provider} size={14} />{o.target_name ?? o.target_id} · {describeOp(o)}</span> },
    { key: "state", header: "Trạng thái", cell: (o) => <div className="space-y-0.5"><OperationStateBadge state={o.state} />{o.stale_generation ? <p className="text-[11px] text-danger">Generation cũ: sẽ không được gửi</p> : null}</div> },
    { key: "at", header: "Tạo lúc", cell: (o) => <span className="whitespace-nowrap text-xs">{dateTime(o.created_at)}</span> },
    { key: "act", header: "Thao tác", cell: (o) => <Button size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} disabledReason={reconcileReason(Boolean(d?.permissions.can_reconcile), o.can_reconcile)} loading={reconcile.pending} onClick={() => doReconcile(o.id)}>Retry an toàn</Button> }
  ];
  const results = (d?.results ?? []).filter((p) => !f.result || p.state === f.result);
  const resultCols: Column<PlanDTO>[] = [
    { key: "title", header: "Lệnh", sticky: true, cell: (p) => <button type="button" className="min-w-[200px] text-left font-semibold text-navy hover:text-primary" onClick={() => setF({ plan: p.id })}>{p.title}<span className="block text-[11px] font-normal text-muted">{p.actor_label} · {dateTime(p.created_at)}</span></button> },
    { key: "scope", header: "Phạm vi", cell: (p) => <span className="text-xs">{p.op_total} thao tác · {p.kind_label}</span> },
    { key: "state", header: "Kết quả", cell: (p) => <PlanStateBadge state={p.state} label={p.state_label} /> },
    { key: "budget", header: "Ngân sách đã đổi", align: "right", cell: (p) => (p.budget_delta_verified_minor === null ? <span className="text-xs text-muted">Không đổi ngân sách</span> : <span className="font-semibold">{BigInt(p.budget_delta_verified_minor) > 0n ? "+" : ""}{money(p.budget_delta_verified_minor)}/ngày</span>) },
    { key: "detail", header: "Chi tiết", align: "center", cell: (p) => <span className="text-xs font-semibold">{p.op_verified} / {p.op_total}</span> },
    { key: "act", header: "Thao tác", cell: (p) => p.can_reconcile ? <Button size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} disabledReason={reconcileReason(Boolean(d?.permissions.can_reconcile), true)} onClick={() => doReconcile(p.id)}>Retry an toàn</Button> : <Button size="sm" variant="link" onClick={() => setF({ plan: p.id })}>Xem</Button> }
  ];

  return (
    <>
      <PageHeader
        title="Theo dõi thực thi và dừng khẩn cấp"
        subtitle="Giám sát tiến trình thực thi, quản lý hàng đợi và xử lý khẩn cấp an toàn."
        actions={
          <>
            <span className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-muted"><UserRound className="h-4 w-4 text-primary" />Vai trò: {session?.current?.role_labels.join(", ") ?? "..."}</span>
            <Button variant="primary" icon={<RefreshCw className="h-4 w-4" />} onClick={reloadAll}>Đọc trạng thái</Button>
          </>
        }
      />
      <MetaBar meta={state.meta} onRefresh={reloadAll} label="Tự cập nhật mỗi 5 giây · dữ liệu tính đến" />
      <ApiState state={state}>
        {(data) => {
          const sel = data.selected;
          const totalOps = Object.values(data.ops_by_state).reduce((a, b) => a + b, 0);
          return (
            <div className="mt-3 space-y-5">
              {data.emergency.automation_frozen ? (
                <Notice tone="danger" title={`Tự động hoá đang dừng khẩn cấp (generation ${data.emergency.generation})`}>
                  Dừng bởi {data.emergency.frozen_by_name ?? "N/A"} lúc {dateTime(data.emergency.frozen_at)}. Lý do: {data.emergency.reason}. {data.emergency.pending_automation_ops} lệnh tự động đang chờ sẽ không được gửi; {data.emergency.in_flight_ops} lệnh đã gửi vẫn được đối soát.
                </Notice>
              ) : null}
              <section aria-label="Thống kê lệnh" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                <StatTile icon={<Layers className="h-5 w-5" />} label="Tổng lệnh" value={data.kpis.total_plans.toLocaleString("vi-VN")} note={`${data.kpis.total_operations} thao tác`} />
                <StatTile tone="success" icon={<CheckCircle2 className="h-5 w-5" />} label="Đã xác minh" value={data.kpis.verified} note={pct(data.kpis.verified_ratio, 1)} />
                <StatTile tone="warning" icon={<Layers className="h-5 w-5" />} label="Thành công một phần" value={data.kpis.partial} note={pct(data.kpis.partial_ratio, 1)} />
                <StatTile icon={<Clock3 className="h-5 w-5" />} label="Trong hàng đợi / đối soát" value={data.kpis.in_queue} note={`${data.queue.length} thao tác chưa kết thúc`} />
                <StatTile tone="danger" icon={<AlertTriangle className="h-5 w-5" />} label="Lỗi / cần xử lý lại" value={data.kpis.attention} note={pct(data.kpis.attention_ratio, 1)} />
              </section>
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <div className="space-y-5 xl:col-span-2">
                  <Card title="Timeline lệnh thực thi" subtitle={sel ? `${sel.title} · ${sel.id}` : "Chọn một lệnh để xem dòng thời gian"} icon={<Clock3 className="h-5 w-5" />} actions={sel ? <PlanStateBadge state={sel.state} label={sel.state_label} /> : null}>
                    {sel ? (
                      <div className="space-y-4">
                        <ol className="flex gap-0 overflow-x-auto pb-2" aria-label="Các bước của lệnh">
                          {(sel.timeline ?? []).map((t, i) => {
                            const bad = /blocked|failed/.test(t.action);
                            const warn = /unknown|partial|reconcile/.test(t.action);
                            const good = /verified/.test(t.action);
                            return (
                              <li key={i} className="relative flex min-w-[130px] flex-1 flex-col items-center px-1 text-center">
                                {i > 0 ? <span aria-hidden className="absolute left-0 top-4 h-0.5 w-1/2 bg-primary/40" /> : null}
                                {i < (sel.timeline?.length ?? 0) - 1 ? <span aria-hidden className="absolute right-0 top-4 h-0.5 w-1/2 bg-primary/40" /> : null}
                                <span className={`relative z-[1] flex h-8 w-8 items-center justify-center rounded-full text-white ${bad ? "bg-danger" : warn ? "bg-warning" : good ? "bg-success" : "bg-primary"}`}>{bad ? <XCircle className="h-4 w-4" /> : warn ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}</span>
                                <span className="mt-1 text-xs font-bold text-navy">{dateTime(t.occurred_at).slice(11)}</span>
                                <span className="text-xs text-text">{TIMELINE_LABEL[t.action] ?? t.action}</span>
                                <span className="line-clamp-2 text-[11px] text-muted" title={t.summary}>{t.summary}</span>
                              </li>
                            );
                          })}
                        </ol>
                        {!sel.timeline?.length ? <p className="text-xs text-muted">Chưa có sự kiện nhật ký cho lệnh này.</p> : null}
                        {sel.state === "partial" ? <Notice tone="warning" title="Thành công một phần">{sel.summary?.message ?? "Một số thao tác đã xác minh, một số chưa. Hệ thống giữ trạng thái thật, không tự rollback; cần đề xuất bù nếu phù hợp."}</Notice> : null}
                        {sel.stale_generation ? <Notice tone="danger" title="Lệnh tự động thuộc generation cũ">Lệnh được tạo trước lần dừng khẩn cấp gần nhất nên không được gửi thêm.</Notice> : null}
                        <ul className="divide-y divide-border rounded-lg border border-border">
                          {sel.operations.map((o) => (
                            <li key={o.id} className="flex flex-wrap items-start justify-between gap-3 px-3 py-2.5 text-sm">
                              <div className="min-w-0">
                                <p className="flex items-center gap-1.5 font-semibold text-navy"><PlatformIcon provider={o.provider} size={14} />{o.target_name ?? o.target_id}</p>
                                <p className="text-xs text-muted">{o.op_kind_label}: {describeOp(o)} · lần gửi {o.attempts}, đối soát {o.reconcile_attempts}{o.provider_receipt ? ` · biên nhận ${o.provider_receipt}` : ""}</p>
                                {o.error_message ? <p className="text-xs text-danger">{o.error_code ? `${o.error_code}: ` : ""}{o.error_message}</p> : null}
                                {o.verified_at ? <p className="text-[11px] text-success">Xác minh lúc {dateTime(o.verified_at)}</p> : null}
                              </div>
                              <div className="flex flex-col items-end gap-1.5">
                                <OperationStateBadge state={o.state} />
                                {o.can_reconcile ? <Button size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} disabledReason={reconcileReason(data.permissions.can_reconcile, true)} onClick={() => doReconcile(o.id)}>Retry an toàn</Button> : null}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : <EmptyState title="Chưa có lệnh nào" description="Lệnh xuất hiện khi đề xuất được duyệt, quy tắc chạy thật hoặc có yêu cầu tạm dừng." />}
                  </Card>
                  <Card title={`Hàng đợi thực thi (${data.queue.length})`} subtitle="Thao tác chưa kết thúc: trong hàng đợi, đã gửi, đang đối soát, chưa rõ kết quả, cần kiểm tra" icon={<Clock3 className="h-5 w-5" />}>
                    <DataTable columns={queueCols} rows={data.queue} rowKey={(o) => o.id} footer={{ total: data.queue.length, source: "action_operations", asOf: state.meta?.data_as_of ? dateTime(state.meta.data_as_of) : null }}
                      empty={<EmptyState title="Hàng đợi trống" description="Không có thao tác nào đang chờ gửi hoặc chờ đối soát." />}
                      mobileCard={(o) => <div className="space-y-1"><div className="flex items-center justify-between gap-2"><b className="text-navy">{o.plan_title}</b><OperationStateBadge state={o.state} /></div><p className="text-xs text-muted">{o.target_name} · {describeOp(o)}</p></div>} />
                  </Card>
                  <Card title="Kết quả thực thi gần nhất" icon={<CheckCircle2 className="h-5 w-5" />} actions={
                    <><label className="sr-only" htmlFor="flt-result">Lọc kết quả</label>
                    <Select id="flt-result" className="h-8 w-44 text-xs" value={f.result} onChange={(e) => setF({ result: e.target.value })}>
                      <option value="">Tất cả kết quả</option>
                      {["verified", "partial", "failed", "blocked", "pending_review"].map((s) => <option key={s} value={s}>{data.plan_state_labels[s]}</option>)}
                    </Select></>
                  }>
                    <DataTable columns={resultCols} rows={results} rowKey={(p) => p.id} footer={{ total: results.length, source: "action_plans" }} empty={<EmptyState title="Không có kết quả phù hợp bộ lọc" />}
                      mobileCard={(p) => <div className="space-y-1"><div className="flex items-center justify-between gap-2"><b className="text-navy">{p.title}</b><PlanStateBadge state={p.state} label={p.state_label} /></div><p className="text-xs text-muted">{p.op_verified}/{p.op_total} thao tác xác minh</p><Button size="sm" variant="link" onClick={() => setF({ plan: p.id })}>Xem</Button></div>} />
                  </Card>
                </div>
                <div className="space-y-5">
                  <Card title="Kết quả thực thi" subtitle="Theo trạng thái từng thao tác" icon={<Layers className="h-5 w-5" />}>
                    <div className="flex flex-wrap items-center gap-5">
                      <RingProgress value={totalOps ? (data.ops_by_state.VERIFIED ?? 0) / totalOps : null} label="Đã xác minh" sublabel="Đã xác minh" size={140} />
                      <ul className="min-w-[170px] flex-1 space-y-1.5 text-xs">
                        {Object.entries(data.ops_by_state).filter(([, n]) => n > 0).map(([s, n]) => (
                          <li key={s} className="flex items-center justify-between gap-2"><span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: STATE_COLORS[s] ?? "var(--color-muted)" }} />{data.op_state_labels[s] ?? s}</span><b className="tabular-nums text-navy">{n} ({pct(totalOps ? n / totalOps : null, 1)})</b></li>
                        ))}
                      </ul>
                    </div>
                    <p className="mt-2 text-[11px] text-muted">Chỉ Đã xác minh mới là áp dụng thành công; đã gửi hoặc trong hàng đợi chưa phải đã áp dụng.</p>
                  </Card>
                  <section aria-labelledby="em-title" className="rounded-lg border border-danger/30 bg-danger-soft/50 p-5 shadow-card">
                    <h2 id="em-title" className="flex items-center gap-2 text-base font-bold text-danger"><ShieldAlert className="h-5 w-5" />Điều khiển khẩn cấp</h2>
                    <p className="mt-0.5 text-[13px] text-muted">Áp dụng theo phạm vi bạn chọn, có xác nhận an toàn. Hai thao tác độc lập với nhau.</p>
                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                      <Button variant="warning" size="lg" icon={<OctagonPause className="h-5 w-5" />} disabledReason={!data.permissions.can_freeze ? "Bạn không có quyền dừng tự động" : data.emergency.automation_frozen ? "Tự động hoá đang dừng" : null} onClick={() => setFreezeOpen(true)}>Dừng tự động</Button>
                      <Button variant="danger" size="lg" icon={<PauseCircle className="h-5 w-5" />} disabledReason={!data.permissions.can_pause_ads ? "Bạn không có quyền tạm dừng quảng cáo" : null} onClick={() => setPauseOpen(true)}>Tạm dừng quảng cáo</Button>
                    </div>
                    <p className="mt-2 text-[11px] text-muted"><b>Dừng tự động</b>: chặn lệnh tự động mới và lệnh tự động đang chờ; không tạm dừng quảng cáo. <b>Tạm dừng quảng cáo</b>: gửi lệnh tạm dừng tới nền tảng cho đối tượng bạn chọn.</p>
                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
                      <Button icon={<RotateCcw className="h-4 w-4" />} disabledReason={reconcileReason(data.permissions.can_reconcile, Boolean(sel?.can_reconcile))} onClick={() => sel && doReconcile(sel.id)}>Retry an toàn</Button>
                      <Button icon={<PlayCircle className="h-4 w-4" />} disabledReason={!data.permissions.can_resume ? "Chỉ người có quyền mở lại tự động" : !data.emergency.automation_frozen ? "Tự động hoá đang chạy bình thường" : null} onClick={() => setResumeOpen(true)}>Mở lại tự động</Button>
                      <Button icon={<Ban className="h-4 w-4" />} disabledReason={!data.permissions.can_pause_ads ? "Bạn không có quyền tạm dừng quảng cáo" : null} onClick={() => setPauseOpen(true)}>Chuẩn bị pause theo phạm vi</Button>
                    </div>
                    <dl className="mt-4 grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded border border-border bg-surface p-2"><dt className="text-muted">Trạng thái tự động</dt><dd className="font-semibold text-navy">{data.emergency.automation_frozen ? "Đang dừng" : "Đang chạy"}</dd></div>
                      <div className="rounded border border-border bg-surface p-2"><dt className="text-muted">Generation</dt><dd className="font-semibold text-navy">{data.emergency.generation}</dd></div>
                      <div className="rounded border border-border bg-surface p-2"><dt className="text-muted">Lệnh tự động đang chờ</dt><dd className="font-semibold text-navy">{data.emergency.pending_automation_ops}</dd></div>
                      <div className="rounded border border-border bg-surface p-2"><dt className="text-muted">Lệnh đã gửi đang theo dõi</dt><dd className="font-semibold text-navy">{data.emergency.in_flight_ops}</dd></div>
                    </dl>
                    <h3 className="mt-4 text-sm font-bold text-navy">Lịch sử khẩn cấp</h3>
                    {em.data?.history.length ? (
                      <ul className="mt-1 max-h-48 space-y-1.5 overflow-y-auto text-xs">
                        {em.data.history.map((h) => <li key={h.id} className="rounded border border-border bg-surface p-2"><b className="text-navy">{dateTime(h.occurred_at)}</b> · {h.actor_name}: {h.summary}</li>)}
                      </ul>
                    ) : <p className="mt-1 text-xs text-muted">{em.error ? em.error.message : em.loading ? "Đang tải..." : "Chưa có thao tác khẩn cấp."}</p>}
                  </section>
                </div>
              </div>
            </div>
          );
        }}
      </ApiState>
      <ConfirmDialog
        open={freezeOpen}
        onClose={() => setFreezeOpen(false)}
        tone="warning"
        requireReason
        title="Dừng tự động khẩn cấp"
        confirmLabel="Dừng tự động"
        loading={freeze.pending}
        description={
          <div className="space-y-2">
            <p>Đặt cờ dừng và tăng generation. Lệnh tự động đang chờ ({d?.emergency.pending_automation_ops ?? 0}) sẽ không được gửi; quy tắc không tạo lệnh mới.</p>
            <p>Lệnh đã gửi ({d?.emergency.in_flight_ops ?? 0}) vẫn được đối soát tới khi có kết quả. Quảng cáo vẫn chạy; dùng Tạm dừng quảng cáo nếu cần dừng phân phối.</p>
          </div>
        }
        onConfirm={async (reason) => {
          const r = await freeze.run(reason);
          if (r) {
            toast.push({ tone: "warning", title: r.already_frozen ? "Tự động hoá đã ở trạng thái dừng" : `Đã dừng tự động (generation ${r.generation})`, detail: r.note_vi });
            setFreezeOpen(false);
            reloadAll();
          } else if (freeze.error) toast.push({ tone: "danger", title: "Chưa dừng được", detail: freeze.error.message });
        }}
      />
      <ResumeModal open={resumeOpen} onClose={() => setResumeOpen(false)} em={em.data} onDone={reloadAll} />
      <PauseModal open={pauseOpen} onClose={() => setPauseOpen(false)} confirmText={d?.pause_confirm_text ?? "TẠM DỪNG"} onDone={(planId) => { setF({ plan: planId }); reloadAll(); }} />
    </>
  );
}

function ResumeModal({ open, onClose, em, onDone }: { open: boolean; onClose: () => void; em: EmergencyData | null; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = React.useState("");
  const [ack, setAck] = React.useState(false);
  React.useEffect(() => {
    if (open) {
      setReason("");
      setAck(false);
    }
  }, [open]);
  const resume = useAction(async (key: string) => (await api.post<{ generation: number; warnings: unknown[]; note_vi: string }>("/emergency-stops/resume", { reason: reason.trim(), acknowledge_warnings: ack }, key)).data);
  const checks = em?.resume_checks;
  const needAck = Boolean(checks?.warnings.length);
  return (
    <Modal open={open} onClose={onClose} title="Mở lại tự động sau dừng khẩn cấp" size="lg" footer={
      <>
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant="primary" loading={resume.pending} disabledReason={reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : needAck && !ack ? "Xác nhận đã xem các cảnh báo" : null} onClick={async () => {
          const r = await resume.run();
          if (r) {
            toast.push({ tone: "success", title: `Đã mở lại tự động (generation ${r.generation})`, detail: r.note_vi });
            onClose();
            onDone();
          } else if (resume.error) toast.push({ tone: "danger", title: "Chưa mở lại được", detail: resume.error.message });
        }}>Mở lại tự động</Button>
      </>
    }>
      <p className="text-sm">Hệ thống kiểm tra lại chính sách, capability và độ mới dữ liệu trước khi mở. Lệnh tự động thuộc generation cũ vẫn không được gửi; quy tắc cần chạy lại để có quyết định mới.</p>
      {checks ? (
        <div className="mt-3 space-y-2">
          <p className="text-sm">Chính sách đang áp dụng: {checks.policy ? `v${checks.policy.policy_version}` : "không có"}</p>
          {checks.warnings.length ? (
            <ul className="space-y-1.5">
              {checks.warnings.map((w) => <li key={w.key} className={`rounded-lg border p-2.5 text-xs ${w.severity === "high" ? "border-danger/30 bg-danger-soft" : "border-warning/30 bg-warning-soft"}`}><b className="text-navy">{w.label}</b><span className="block text-text">{w.detail}</span></li>)}
            </ul>
          ) : <Notice tone="success" title="Không có cảnh báo">Chính sách và dữ liệu đạt điều kiện.</Notice>}
          {checks.info.map((i) => <Notice key={i.key} tone="info" title={i.label}>{i.detail}</Notice>)}
          {needAck ? <Checkbox label="Tôi đã xem các cảnh báo; quyết định phụ thuộc nguồn chưa đạt sẽ bị chặn ở data gate" checked={ack} onChange={setAck} /> : null}
        </div>
      ) : <p className="mt-3 text-sm text-muted">Đang tải kết quả kiểm tra...</p>}
      <Field className="mt-3" label="Lý do mở lại" required htmlFor="resume-reason"><Textarea id="resume-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

function PauseModal({ open, onClose, confirmText, onDone }: { open: boolean; onClose: () => void; confirmText: string; onDone: (planId: string) => void }) {
  const toast = useToast();
  const [level, setLevel] = React.useState<"campaign" | "ad_set" | "ad">("campaign");
  const [provider, setProvider] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]);
  const [reason, setReason] = React.useState("");
  const [typed, setTyped] = React.useState("");
  const [result, setResult] = React.useState<PauseResult | null>(null);
  const list = useApi<{ items: PauseTarget[]; eligible: number }>(open ? `/emergency-stops/pause-targets${qs({ level, provider: provider || null, search: search.trim() || null })}` : null);
  // Đổi phạm vi xoá lựa chọn; không có lựa chọn mặc định tất cả
  React.useEffect(() => setSelected([]), [level, provider, search]);
  React.useEffect(() => {
    if (open) {
      setSelected([]);
      setReason("");
      setTyped("");
      setResult(null);
    }
  }, [open]);
  const pause = useAction(async (key: string) => (await api.post<PauseResult>("/emergency-stops/pause-ads", { target_ids: selected, reason: reason.trim(), confirm_text: typed }, key)).data);
  const items = list.data?.items ?? [];
  const chosen = items.filter((i) => selected.includes(i.id));
  const providers = [...new Set(chosen.map((c) => c.provider))];
  const reasonBlock = !selected.length ? "Chọn tường minh ít nhất một đối tượng" : reason.trim().length < 5 ? "Nhập lý do ít nhất 5 ký tự" : typed.trim() !== confirmText ? `Gõ "${confirmText}" để xác nhận` : null;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={result ? "Kết quả yêu cầu tạm dừng" : "Xác nhận phạm vi tạm dừng"} footer={result ? (
      <><Button onClick={onClose}>Đóng</Button><Button variant="primary" onClick={() => { onDone(result.plan_id); onClose(); }}>Theo dõi lệnh {result.plan_id}</Button></>
    ) : (
      <><Button onClick={onClose}>Huỷ</Button><span className="w-4" /><Button variant="danger" icon={<PauseCircle className="h-4 w-4" />} loading={pause.pending} disabledReason={reasonBlock} onClick={async () => {
        const r = await pause.run();
        if (r) {
          setResult(r);
          toast.push({ tone: r.not_paused ? "warning" : "info", title: `${r.queued} đối tượng vào hàng đợi tạm dừng, ${r.not_paused} chưa tạm dừng được`, detail: r.note_vi });
        } else if (pause.error) toast.push({ tone: "danger", title: "Chưa gửi được lệnh tạm dừng", detail: pause.error.message });
      }}>Gửi lệnh tạm dừng</Button></>
    )}>
      {result ? (
        <div className="space-y-3">
          <Notice tone="warning" title="Chưa phải đã tạm dừng">{result.note_vi}</Notice>
          {result.contaminated_experiments.length ? <Notice tone="info" title="Thử nghiệm bị đánh dấu can thiệp">{result.contaminated_experiments.join(", ")}</Notice> : null}
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {result.results.map((r) => (
              <li key={r.target_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span><b className="text-navy">{r.name ?? r.target_id}</b>{r.reason ? <span className="block text-xs text-muted">{r.reason}</span> : null}</span>
                {r.status === "queued" ? <StatusBadge tone="pending">Trong hàng đợi</StatusBadge> : <StatusBadge tone="danger">Chưa tạm dừng</StatusBadge>}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm">Bạn muốn tạm dừng quảng cáo trong phạm vi nào? Không có lựa chọn mặc định; đối tượng không đủ quyền hoặc capability được ghi rõ lý do.</p>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl label="Cấp đối tượng" value={level} onChange={setLevel} options={[{ key: "campaign", label: "Chiến dịch" }, { key: "ad_set", label: "Nhóm quảng cáo" }, { key: "ad", label: "Quảng cáo" }]} />
            <label className="sr-only" htmlFor="pause-provider">Nền tảng</label>
            <Select id="pause-provider" className="h-9 w-36" value={provider} onChange={(e) => setProvider(e.target.value)}><option value="">Mọi nền tảng</option><option value="meta">Meta</option><option value="tiktok">TikTok</option><option value="google">Google</option></Select>
            <Input aria-label="Tìm theo tên" className="h-9 w-48" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tìm theo tên..." />
          </div>
          <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
            {list.loading ? <p className="p-3 text-sm text-muted">Đang tải...</p> : list.error ? <p className="p-3 text-sm text-danger">{list.error.message}</p> : items.length ? items.map((t) => (
              <label key={t.id} className={`flex items-start gap-2 border-b border-border px-3 py-2 text-sm last:border-b-0 ${t.eligible ? "cursor-pointer hover:bg-subtle" : "opacity-70"}`} title={t.reason ?? undefined}>
                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]" disabled={!t.eligible} checked={selected.includes(t.id)} onChange={() => setSelected((s) => (s.includes(t.id) ? s.filter((x) => x !== t.id) : [...s, t.id]))} />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 font-medium text-navy"><PlatformIcon provider={t.provider} size={14} />{t.name}</span>
                  <span className="block text-[11px] text-muted">{t.account_name}{t.parent_name ? ` · ${t.parent_name}` : ""}{t.experiment_lock_id ? ` · đang thử nghiệm ${t.experiment_lock_id} (sẽ bị đánh dấu can thiệp)` : ""}</span>
                  {t.reason ? <span className="block text-[11px] text-danger">{t.reason}</span> : null}
                </span>
              </label>
            )) : <p className="p-3 text-sm text-muted">Không có đối tượng phù hợp.</p>}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Số đối tượng (dự kiến)</p><p className="text-lg font-bold text-navy">{selected.length} {level === "campaign" ? "chiến dịch" : level === "ad_set" ? "nhóm quảng cáo" : "quảng cáo"}</p></div>
            <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Phạm vi</p><p className="text-lg font-bold text-navy">{providers.length ? providers.map((p) => (p === "meta" ? "Meta" : p === "tiktok" ? "TikTok" : "Google")).join(" · ") : "Chưa chọn"}</p></div>
            <div className="rounded-lg border border-border p-3"><p className="text-xs text-muted">Trạng thái sau khi gửi</p><p className="text-lg font-bold text-navy">Chờ nền tảng xác nhận</p></div>
          </div>
          <Notice tone="info">Lệnh tạm dừng cần nền tảng xác nhận; chi phí có thể tiếp tục phát sinh trong lúc chờ.</Notice>
          <Field label="Lý do" required htmlFor="pause-reason"><Textarea id="pause-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Field label={<>Gõ <code className="rounded bg-subtle px-1">{confirmText}</code> để xác nhận</>} required htmlFor="pause-confirm"><Input id="pause-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
          <p className="text-[11px] text-muted">Dừng tự động là thao tác khác: chỉ chặn lệnh tự động, không tạm dừng quảng cáo.</p>
        </div>
      )}
    </Modal>
  );
}
