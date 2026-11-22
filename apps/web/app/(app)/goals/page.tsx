"use client";
/**
 * S05 KPI và ngân sách (UI_05). Thẻ mục tiêu từ API, cây phân rã KPI, bảng mục tiêu và thực tế theo kỳ,
 * độ khả thi, thứ tự ưu tiên ràng buộc, giả định có nguồn và độ chắc chắn, lịch sử phiên bản.
 * Kế hoạch đang áp dụng chỉ đổi qua phiên bản mới được duyệt.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BadgeCheck, Calculator, Check, CirclePlus, Database, GitBranch, History, Layers, ListOrdered, Rocket, Target, Users } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, DataTable, EmptyState, KeyValue, MetricCard, Notice, PlatformIcon, ProgressBar, RingProgress, SegmentedControl, Select, SourceBadge, StatusBadge, useToast, type Column } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { CONFIDENCE_TONE, CONSTRAINT_LABEL, GoalScenarioTable, KpiTree, constraintTone, goalTone, metricTone, unitValue, type GoalDetail, type GoalMetricRow, type GoalPlanSummary } from "@/components/groupD";
import { api, useAction, useApi, useUrlState } from "@/lib/api";
import { date, dateTime, money, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface ListData { items: GoalPlanSummary[]; current_plan_id: string | null; can_create: boolean; can_approve: boolean }

export default function GoalsPage() {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const [f, setF] = useUrlState({ plan: "" });
  const list = useApi<ListData>("/goal-plans");
  const planId = f.plan || list.data?.current_plan_id || list.data?.items[0]?.id || null;
  const detail = useApi<GoalDetail>(planId ? `/goal-plans/${planId}` : null);
  const [view, setView] = React.useState<"tree" | "channel">("tree");
  const [confirm, setConfirm] = React.useState<null | "approve" | "activate">(null);
  const d = detail.data;

  const validate = useAction(async (key: string) => (await api.post<{ state: string; passed: boolean; feasibility: { activation_reasons: string[]; issues: { message_vi: string }[] } }>(`/goal-plans/${planId}/validate`, { version: d?.plan.version }, key)).data);
  const approve = useAction(async (key: string, reason: string) => (await api.post(`/goal-plans/${planId}/approve`, { version: d?.plan.version, reason: reason || undefined }, key)).data);
  const activate = useAction(async (key: string) => (await api.post<{ superseded_ids: string[]; effective_from: string }>(`/goal-plans/${planId}/activate`, { version: d?.plan.version }, key)).data);

  const reloadAll = () => {
    detail.reload();
    list.reload();
  };

  const metricCols: Column<GoalMetricRow>[] = [
    { key: "label", header: "KPI", sticky: true, cell: (r) => <div className="min-w-[150px]"><p className="font-semibold text-navy">{r.label}</p><p className="text-[11px] text-muted">Ưu tiên {r.priority} · {r.direction === "ceiling" ? "trần" : "mục tiêu"}</p></div> },
    { key: "target", header: "Mục tiêu", align: "right", cell: (r) => <span className="font-semibold tabular-nums">{unitValue(r.target, r.unit)}</span> },
    { key: "actual", header: "Thực hiện", align: "right", cell: (r) => <span className="tabular-nums">{unitValue(r.actual, r.unit)}</span> },
    { key: "attainment", header: "Đạt (%)", align: "right", cell: (r) => <StatusBadge tone={metricTone(r.status)} icon={false}>{percent(r.attainment, 0)}</StatusBadge> },
    { key: "progress", header: "Tiến độ", cell: (r) => (
      <div className="w-32">
        <ProgressBar value={r.attainment} max={1} tone={metricTone(r.status) === "danger" ? "danger" : metricTone(r.status) === "warning" ? "warning" : "info"} label={`${r.label} đạt ${percent(r.attainment, 0)}`} />
        {r.expected_pace !== null ? <p className="mt-0.5 text-[10px] text-muted">Nhịp kỳ {percent(r.expected_pace, 0)}</p> : null}
      </div>
    ) },
    { key: "status", header: "Trạng thái", cell: (r) => <StatusBadge tone={metricTone(r.status)}>{r.status_label}</StatusBadge> },
    { key: "source", header: "Nguồn và cơ sở", hideable: true, cell: (r) => <div className="space-y-0.5">{r.source_name ? <SourceBadge source={r.source_name} /> : <StatusBadge tone="danger">Chưa có nguồn</StatusBadge>}<p className="text-[11px] text-muted">{r.basis_label}</p></div> }
  ];

  const plans = list.data?.items ?? [];
  return (
    <>
      <PageHeader
        title="KPI và ngân sách"
        subtitle="Thiết lập, phân rã, theo dõi KPI và phân bổ ngân sách quảng cáo."
        actions={
          <>
            {plans.length ? (
              <>
                <label className="sr-only" htmlFor="goal-plan">Kế hoạch</label>
                <Select id="goal-plan" className="w-64" value={planId ?? ""} onChange={(e) => setF({ plan: e.target.value })}>
                  {plans.map((p) => <option key={p.id} value={p.id}>{p.name} · v{p.plan_version} · {p.state_label}</option>)}
                </Select>
              </>
            ) : null}
            <Button icon={<CirclePlus className="h-4 w-4" />} onClick={() => router.push("/goals/new")} disabledReason={can("goal.manage") ? null : "Bạn không có quyền tạo KPI"}>Tạo KPI</Button>
            <Button icon={<Layers className="h-4 w-4" />} onClick={() => router.push(`/goals/new?plan=${planId}`)} disabledReason={!d ? "Chưa chọn kế hoạch" : d.action_reasons.edit}>
              {d?.plan.state === "active" ? "Phân rã phiên bản mới" : "Phân rã mục tiêu"}
            </Button>
            <Button icon={<Calculator className="h-4 w-4" />} loading={validate.pending} disabledReason={!d ? "Chưa chọn kế hoạch" : d.action_reasons.validate} onClick={async () => {
              const r = await validate.run();
              if (r) toast.push({ tone: r.passed ? "success" : "warning", title: r.passed ? "Kiểm tra khả thi đạt, kế hoạch chuyển sang Đã kiểm tra" : "Kiểm tra khả thi chưa đạt, kế hoạch vẫn là bản nháp", detail: r.passed ? undefined : [...r.feasibility.issues.map((i) => i.message_vi), ...r.feasibility.activation_reasons].join("; ") });
              else if (validate.error) toast.push({ tone: "danger", title: validate.error.message });
              reloadAll();
            }}>Kiểm tra khả thi</Button>
            {d?.plan.state === "approved" ? (
              <Button variant="primary" icon={<Rocket className="h-4 w-4" />} disabledReason={d.action_reasons.activate} onClick={() => setConfirm("activate")}>Kích hoạt phiên bản</Button>
            ) : (
              <Button variant="primary" icon={<Check className="h-4 w-4" />} disabledReason={!d ? "Chưa chọn kế hoạch" : d.action_reasons.approve} onClick={() => setConfirm("approve")}>Duyệt phiên bản</Button>
            )}
          </>
        }
      />
      <MetaBar meta={detail.meta ?? list.meta} onRefresh={reloadAll} />
      <div className="mt-3">
        <ApiState state={list}>
          {(l) =>
            l.items.length === 0 ? (
              <EmptyState title="Chưa có kế hoạch KPI" description="Tạo kế hoạch đầu tiên: nhập mục tiêu doanh thu, ngân sách và giả định để hệ thống tính ngược ra khách mới, lead đạt và chi phí lead đạt trần." action={<Button variant="primary" onClick={() => router.push("/goals/new")} disabledReason={l.can_create ? null : "Bạn không có quyền tạo KPI"}>Tạo KPI</Button>} />
            ) : (
              <ApiState state={detail} skeletonRows={10}>
                {(d) => <GoalBody d={d} view={view} setView={setView} metricCols={metricCols} onSelect={(id) => setF({ plan: id })} />}
              </ApiState>
            )
          }
        </ApiState>
      </div>

      <ConfirmDialog
        open={confirm === "approve"}
        onClose={() => setConfirm(null)}
        title="Duyệt phiên bản kế hoạch KPI"
        confirmLabel="Duyệt phiên bản"
        loading={approve.pending}
        description={d ? (
          <div className="space-y-2">
            <p><b>{d.plan.name}</b> · phiên bản {d.plan.plan_version} · kỳ {date(d.plan.period_start)} đến {date(d.plan.period_end)}</p>
            <p>Phê duyệt gắn với mã nội dung <code className="rounded bg-subtle px-1 text-xs">{d.plan.payload_hash.slice(0, 16)}</code>. Sửa giả định hoặc KPI sau khi duyệt sẽ làm phê duyệt mất hiệu lực. Duyệt chưa kích hoạt kế hoạch.</p>
          </div>
        ) : null}
        onConfirm={async (reason) => {
          const r = await approve.run(reason);
          setConfirm(null);
          if (r) toast.push({ tone: "success", title: "Đã duyệt phiên bản", detail: "Kế hoạch chưa áp dụng cho tới khi kích hoạt." });
          else if (approve.error) toast.push({ tone: "danger", title: approve.error.message });
          reloadAll();
        }}
      />
      <ConfirmDialog
        open={confirm === "activate"}
        onClose={() => setConfirm(null)}
        title="Kích hoạt kế hoạch KPI"
        tone="warning"
        confirmLabel="Kích hoạt từ bây giờ"
        loading={activate.pending}
        description="Kế hoạch đang áp dụng cùng phạm vi và kỳ (nếu có) sẽ chuyển sang Đã thay thế. Báo cáo lịch sử vẫn giữ mục tiêu cũ; phiên bản mới có hiệu lực từ thời điểm kích hoạt."
        onConfirm={async () => {
          const r = await activate.run();
          setConfirm(null);
          if (r) toast.push({ tone: "success", title: "Đã kích hoạt kế hoạch", detail: `Hiệu lực từ ${dateTime(r.effective_from)}${r.superseded_ids.length ? `; thay thế ${r.superseded_ids.length} kế hoạch cũ` : ""}` });
          else if (activate.error) toast.push({ tone: "danger", title: activate.error.message });
          reloadAll();
        }}
      />
    </>
  );
}

function GoalBody({ d, view, setView, metricCols, onSelect }: { d: GoalDetail; view: "tree" | "channel"; setView: (v: "tree" | "channel") => void; metricCols: Column<GoalMetricRow>[]; onSelect: (id: string) => void }) {
  const a = d.plan.assumptions;
  const issuesErr = d.feasibility.issues.filter((i) => i.severity === "error");
  const ring = d.projection?.attainment ?? d.efficiency_forecast?.attainment ?? null;
  const conclusion = d.projection
    ? `Theo nhịp hiện tại, doanh thu thuần cuối kỳ ước tính ${money(d.projection.revenue_minor)} (${percent(d.projection.attainment, 0)} mục tiêu). Theo hiệu suất quan sát, ngân sách ${money(a.budget_ceiling_minor)} đủ cho ${percent(d.efficiency_forecast?.attainment ?? null, 0)} mục tiêu.`
    : d.efficiency_forecast
      ? `Kỳ chưa bắt đầu. Với chi phí lead đạt quan sát gần nhất, ngân sách ${money(a.budget_ceiling_minor)} ước đạt ${percent(d.efficiency_forecast.attainment, 0)} mục tiêu doanh thu.`
      : "Chưa đủ dữ liệu để ước tính.";
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={goalTone(d.plan.state)}>{d.plan.state_label}</StatusBadge>
        <span className="text-muted">Phiên bản {d.plan.plan_version} · kỳ {date(d.plan.period_start)} đến {date(d.plan.period_end)}{d.plan.effective_from ? ` · hiệu lực từ ${dateTime(d.plan.effective_from)}` : ""}{d.plan.owner_name ? ` · người lập ${d.plan.owner_name}` : ""}{d.plan.approved_by_name ? ` · duyệt bởi ${d.plan.approved_by_name}` : ""}</span>
      </div>
      {!d.assumptions_valid ? <Notice tone="danger" title="Giả định chưa hợp lệ">{Object.values(d.assumption_errors).join("; ")}</Notice> : null}
      {d.plan.state !== "active" && d.feasibility.activation_reasons.length ? (
        <Notice tone={issuesErr.length ? "danger" : "warning"} title="Chưa đủ điều kiện kích hoạt">
          <ul className="list-disc pl-4">{d.feasibility.activation_reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          <p className="mt-1">Bản nháp vẫn lưu được nhưng không kích hoạt điều phối ngân sách.</p>
        </Notice>
      ) : null}

      {d.cards ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <MetricCard label="Doanh thu mục tiêu" value={money(d.cards.revenue_target_minor)} icon={<Database className="h-6 w-6" />} change={d.cards.revenue_change_vs_prev_plan} tone="neutral" changeLabel="so với kế hoạch kỳ trước" source="Kế hoạch KPI" footnote={<StatusBadge tone={goalTone(d.plan.state)} className="mt-1.5">{d.plan.state_label}</StatusBadge>} definition={{ formula: "Doanh thu thuần doanh nghiệp (CRM) mục tiêu của kỳ", source: "Giả định kế hoạch", asOf: d.plan.updated_at ? dateTime(d.plan.updated_at) : null }} />
          <MetricCard label="Khách mới" value={number(d.cards.new_customers_target)} icon={<Users className="h-6 w-6" />} change={d.cards.new_customers_change_vs_prev_plan} tone="neutral" changeLabel="so với kế hoạch kỳ trước" source="Tính ngược từ AOV" definition={{ formula: "Doanh thu mục tiêu ÷ AOV", na: "AOV không dương" }} />
          <MetricCard label="Ngân sách" value={money(d.cards.budget_minor)} icon={<Layers className="h-6 w-6" />} change={d.cards.budget_change_vs_prev_plan} tone="neutral" changeLabel="so với kế hoạch kỳ trước" source="Trần ngân sách kỳ" />
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title="Cây phân rã KPI" icon={<GitBranch className="h-5 w-5" />} actions={<SegmentedControl label="Kiểu xem" options={[{ key: "tree", label: "Cây mục tiêu" }, { key: "channel", label: "Theo kênh" }]} value={view} onChange={setView} />}>
          {view === "tree" ? (
            d.decomposition ? <KpiTree revenue={String(a.revenue_target_minor)} aov={String(a.aov_minor)} closeRate={Number(a.close_rate)} budget={String(a.budget_ceiling_minor)} d={d.decomposition} /> : <p className="text-sm text-muted">Giả định chưa hợp lệ, chưa phân rã được.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <caption className="sr-only">Thực tế theo kênh và phân bổ kế hoạch</caption>
                <thead><tr className="bg-table-head text-left text-xs text-navy"><th className="px-3 py-2">Kênh</th><th className="px-3 py-2 text-right">Đã chi</th><th className="px-3 py-2 text-right">Phân bổ kế hoạch</th><th className="px-3 py-2 text-right">Lead đạt</th><th className="px-3 py-2 text-right">Khách mới</th><th className="px-3 py-2 text-right">Chi phí lead đạt</th></tr></thead>
                <tbody className="divide-y divide-border">
                  {d.by_channel.map((c) => (
                    <tr key={c.provider}>
                      <td className="px-3 py-2"><PlatformIcon provider={c.provider} withLabel size={16} /></td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(c.spend_minor)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{c.planned_minor ? money(c.planned_minor) : "N/A"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{number(c.qualified_leads)} <span className="text-[11px] text-muted">/ {number(c.raw_leads)} thô</span></td>
                      <td className="px-3 py-2 text-right tabular-nums">{number(c.new_customers)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(c.cost_per_qualified_lead_minor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-xs text-muted">Khách mới theo phân bổ nội bộ (internal_v1). Phân bổ kế hoạch từ {d.allocation_baseline ? <Link className="text-primary hover:underline" href={`/allocation/scenarios/${d.allocation_baseline.id}`}>{d.allocation_baseline.name}</Link> : "chưa có phương án đã duyệt"}.</p>
            </div>
          )}
        </Card>
        <Card title="KPI: mục tiêu và thực hiện" icon={<Target className="h-5 w-5" />} subtitle={d.period.started ? `Kỳ đã qua ${d.period.days_elapsed}/${d.period.days_total} ngày (${percent(d.period.pace, 0)}) · số liệu đến ${date(d.period.actual_end)}` : "Kỳ chưa bắt đầu, chưa có số thực hiện"} bodyClassName="p-0">
          <DataTable
            columns={metricCols}
            rows={d.metrics}
            rowKey={(r) => r.id}
            dense
            empty={<div className="p-6 text-center text-sm text-muted">Kế hoạch chưa có KPI. Thêm KPI ở màn phân rã.</div>}
            footer={{ total: d.metrics.length, source: "CRM + nền tảng (lib số liệu chung)", asOf: null }}
            mobileCard={(r) => (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2"><b className="text-navy">{r.label}</b><StatusBadge tone={metricTone(r.status)}>{r.status_label}</StatusBadge></div>
                <p className="text-sm">{unitValue(r.actual, r.unit)} / {unitValue(r.target, r.unit)} ({percent(r.attainment, 0)})</p>
                <ProgressBar value={r.attainment} max={1} label={r.label} />
              </div>
            )}
          />
          {d.raw_leads !== null ? <p className="px-5 pb-4 pt-2 text-xs text-muted">Lead thô trong kỳ: {number(d.raw_leads)} (không dùng thay lead đạt). Tỷ lệ tổng tính từ tổng tử và tổng mẫu; thiếu dữ liệu hiển thị N/A.</p> : null}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card title="Độ khả thi" icon={<BadgeCheck className="h-5 w-5" />}>
          <div className="flex flex-wrap items-center gap-5">
            <RingProgress value={ring} size={136} sublabel="ước đạt" label="Độ khả thi" />
            <div className="min-w-[180px] flex-1">
              <KeyValue items={[
                { label: "Doanh thu dự báo (nhịp hiện tại)", value: d.projection ? money(d.projection.revenue_minor) : "Chưa có" },
                { label: "So với mục tiêu", value: d.projection ? `${BigInt(d.projection.gap_minor) >= 0n ? "+" : "-"}${money(String(BigInt(d.projection.gap_minor) < 0n ? -BigInt(d.projection.gap_minor) : BigInt(d.projection.gap_minor)))}` : "N/A" },
                { label: "Theo hiệu suất quan sát", value: d.efficiency_forecast?.revenue_minor ? money(d.efficiency_forecast.revenue_minor) : "N/A" },
                { label: "Đánh giá cấu trúc", value: <StatusBadge tone={d.feasibility.feasible ? "success" : "danger"}>{d.feasibility.feasible ? "Khả thi" : "Không khả thi"}</StatusBadge> }
              ]} />
            </div>
          </div>
          {d.feasibility.issues.length ? (
            <ul className="mt-3 space-y-1 text-sm">
              {d.feasibility.issues.map((i) => <li key={i.code} className="flex gap-2"><StatusBadge tone={i.severity === "error" ? "danger" : "warning"} icon={false}>{i.severity === "error" ? "Lỗi" : "Lưu ý"}</StatusBadge><span>{i.message_vi}</span></li>)}
            </ul>
          ) : null}
          <Notice tone="info" title="Kết luận" className="mt-3">{conclusion} Ước tính, không phải cam kết.</Notice>
          {d.projection ? <p className="mt-2 text-[11px] text-muted">{d.projection.method_vi}</p> : null}
        </Card>
        <Card title="Thứ tự ưu tiên ràng buộc" icon={<ListOrdered className="h-5 w-5" />} subtitle="Mục tiêu mềm không vượt quyền hoặc ngân sách cứng">
          <ol className="space-y-3">
            {d.constraints.map((c) => (
              <li key={c.key} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-subtle text-xs font-bold text-navy">{c.rank}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold text-navy">{c.label}</p><StatusBadge tone={constraintTone(c.status)}>{CONSTRAINT_LABEL[c.status] ?? c.status}</StatusBadge></div>
                  <p className="text-xs text-text">{c.detail}</p>
                  <p className="text-[11px] text-muted">Nguồn: {c.source}</p>
                </div>
              </li>
            ))}
          </ol>
        </Card>
        <Card title="Giả định kịch bản" icon={<Calculator className="h-5 w-5" />} subtitle="Lệch tỷ lệ chốt ±20% và AOV ±5%; dự báo theo chi phí lead đạt quan sát">
          <GoalScenarioTable scenarios={d.scenarios} targetMinor={String(a.revenue_target_minor)} />
          <p className="mt-2 text-xs text-muted">Ước tính theo giả định; chưa phải kết quả thực tế.</p>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Giả định có nguồn và độ chắc chắn" icon={<Database className="h-5 w-5" />} subtitle={`Đối chiếu với số liệu quan sát ${date(d.period.reference.start)} đến ${date(d.period.reference.end)}`}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <caption className="sr-only">Giả định kế hoạch, nguồn và độ chắc chắn</caption>
              <thead><tr className="bg-table-head text-left text-xs text-navy"><th className="px-3 py-2">Giả định</th><th className="px-3 py-2 text-right">Giá trị</th><th className="px-3 py-2 text-right">Quan sát</th><th className="px-3 py-2">Nguồn</th><th className="px-3 py-2">Độ chắc chắn</th></tr></thead>
              <tbody className="divide-y divide-border">
                {d.assumptions.map((x) => (
                  <tr key={x.key}>
                    <td className="px-3 py-2 font-semibold text-navy">{x.label}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{unitValue(x.value, x.unit)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{x.observed === null ? "N/A" : unitValue(x.observed, x.unit)}</td>
                    <td className="px-3 py-2 text-xs text-muted">{x.source}{x.note ? ` · ${x.note}` : ""}</td>
                    <td className="px-3 py-2"><StatusBadge tone={CONFIDENCE_TONE[x.confidence] ?? "neutral"}>{x.confidence_label}</StatusBadge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">Độ chắc chắn dựa trên độ lệch giữa giả định và số quan sát (≤10% cao, ≤25% trung bình), không phải xác suất do AI tự chấm.</p>
        </Card>
        <Card title="Lịch sử phiên bản" icon={<History className="h-5 w-5" />}>
          <ul className="space-y-2">
            {d.versions.map((v) => (
              <li key={v.id}>
                <button type="button" onClick={() => onSelect(v.id)} className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm ${v.id === d.plan.id ? "border-primary/40 bg-primary-soft" : "border-border hover:bg-subtle"}`} aria-current={v.id === d.plan.id ? "true" : undefined}>
                  <span><b className="text-navy">v{v.plan_version}</b> · {v.name}<span className="block text-[11px] text-muted">{v.effective_from ? `Hiệu lực ${dateTime(v.effective_from)}` : `Tạo ${dateTime(v.created_at)}`}{v.supersedes_id ? ` · thay cho ${v.supersedes_id}` : ""}</span></span>
                  <StatusBadge tone={goalTone(v.state)}>{v.state_label}</StatusBadge>
                </button>
              </li>
            ))}
          </ul>
          {d.history.length ? <div className="mt-4"><AuditTimeline items={d.history.slice(0, 8).map((h) => ({ at: dateTime(h.at), actor: h.actor_name ?? undefined, title: h.summary, tone: h.action.endsWith("activated") ? "success" : h.action.endsWith("superseded") ? "warning" : undefined }))} /></div> : <p className="mt-3 text-xs text-muted">Chưa có nhật ký thay đổi.</p>}
        </Card>
      </div>
    </div>
  );
}
