"use client";
/**
 * S15 Điều phối ngân sách (UI_15). Envelope 144 triệu / đã chi 120 triệu (BudgetGuard), ba kênh, phân bổ hiện tại và đề xuất,
 * phần dành thử nghiệm, dự báo theo khoảng (không phải cam kết), tiến độ saga gần nhất với từng operation.
 * Kéo tỷ lệ tạo phương án mới chưa áp dụng; mô phỏng ở S28; gửi duyệt sinh saga qua gateway.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, CalendarDays, ChartBar, CircleDollarSign, FlaskConical, GitCompare, Layers, Plus, Send, Share2, SlidersHorizontal, Target, TrendingUp, Users, Wallet } from "lucide-react";
import { BudgetGuard, Button, Card, EmptyState, HBarCompare, IntervalBar, MetricCard, Notice, PlatformIcon, StackedBar, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { AllocationSliders, CHANNELS, CHANNEL_COLOR, CHANNEL_LABEL, CapacityBadge, ForecastLine, SagaPanel, scenarioTone, signedMoney, toVnd, type AllocationOverview, type Channel, type Forecast, type SliderChannel } from "@/components/groupD";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { date, money, number, percent } from "@/lib/format";

export default function AllocationPage() {
  const [f, setF] = useUrlState({ proposed: "" });
  const state = useApi<AllocationOverview>(`/allocations${qs({ proposed: f.proposed })}`);
  return (
    <>
      <ApiState state={state} skeletonRows={10}>
        {(d) => <AllocationBody d={d} reload={state.reload} onPropose={(id) => setF({ proposed: id })} meta={<MetaBar meta={state.meta} onRefresh={state.reload} />} />}
      </ApiState>
    </>
  );
}

function AllocationBody({ d, reload, onPropose, meta }: { d: AllocationOverview; reload: () => void; onPropose: (id: string) => void; meta: React.ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const env = d.envelope;
  const base = d.baseline;
  const prop = d.proposed;
  const ref = prop ?? base;
  const limits: SliderChannel[] = CHANNELS.map((ch) => ({ key: ch, min: toVnd(ref?.constraints.min?.[ch] ?? "0"), max: toVnd(ref?.constraints.max?.[ch] ?? env?.ceiling_minor ?? "0") }));
  const initVec = React.useCallback((): Record<Channel, number> => Object.fromEntries(CHANNELS.map((ch) => [ch, toVnd(ref?.vector[ch] ?? "0")])) as Record<Channel, number>, [ref]);
  const [vec, setVec] = React.useState<Record<Channel, number>>(initVec);
  const [locked, setLocked] = React.useState<Channel[]>([]);
  const [keepTotal, setKeepTotal] = React.useState(true);
  React.useEffect(() => setVec(initVec()), [initVec]);
  const total = toVnd(ref?.constraints.total_minor ?? env?.ceiling_minor ?? "0");
  const baseVec = base ? (Object.fromEntries(CHANNELS.map((ch) => [ch, toVnd(base.vector[ch])])) as Record<Channel, number>) : null;
  const changed = CHANNELS.some((ch) => vec[ch] !== toVnd(ref?.vector[ch] ?? "0"));

  const create = useAction(async (key: string) => {
    const c = await api.post<{ id: string }>("/allocation-scenarios", { base_scenario_id: base?.id, vector: Object.fromEntries(CHANNELS.map((ch) => [ch, String(vec[ch])])), locked }, key);
    return c.data;
  });
  const simulate = useAction(async (key: string, id: string) => (await api.post(`/allocation-scenarios/${id}/simulate`, {}, key)).data);
  const submit = useAction(async (key: string) => (await api.post<{ payload_hash: string }>(`/allocation-scenarios/${prop!.id}/submit`, { version: prop!.version }, key)).data);

  if (!env) {
    return (
      <>
        <PageHeader title="Điều phối ngân sách" subtitle="Phân bổ, thử nghiệm và tối ưu ngân sách quảng cáo đa kênh." />
        <EmptyState title="Chưa có envelope ngân sách cho kỳ hiện tại" description="Cần envelope (trần ngân sách kỳ) trước khi điều phối. Lập kế hoạch KPI và ngân sách ở màn KPI và ngân sách." action={<Button onClick={() => router.push("/goals")}>Mở KPI và ngân sách</Button>} />
      </>
    );
  }
  const sumVec = CHANNELS.reduce((s, c) => s + vec[c], 0);
  const createReason = !d.can_manage ? "Bạn không có quyền điều phối ngân sách" : d.full_scope === false ? "Cần phạm vi toàn doanh nghiệp" : !base ? "Chưa có phương án hiện tại làm gốc" : !changed ? "Kéo thanh trượt để thay đổi phân bổ trước" : sumVec > total ? "Tổng phân bổ vượt ngân sách envelope" : null;
  const submitReason = !prop ? "Chưa có phương án đề xuất" : !d.can_manage ? "Bạn không có quyền điều phối ngân sách" : prop.state !== "evaluated" ? (prop.state === "draft" ? "Cần mô phỏng phương án ở màn mô phỏng trước" : `Phương án ở trạng thái ${prop.state_label}`) : prop.validation_errors.length ? prop.validation_errors.join("; ") : d.plan?.gate_reason ?? null;
  const testShare = d.test_reserve_share ?? null;

  return (
    <>
      <PageHeader
        title="Điều phối ngân sách"
        subtitle="Phân bổ, thử nghiệm và tối ưu ngân sách quảng cáo đa kênh."
        actions={
          <>
            <span className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-navy"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />{date(env.period_start)} đến {date(env.period_end)}</span>
            <Button icon={<GitCompare className="h-4 w-4" />} disabledReason={prop ? null : "Chưa có phương án đề xuất để so sánh"} onClick={() => prop && router.push(`/allocation/scenarios/${prop.id}`)}>So sánh kịch bản</Button>
            <Button variant="primary" icon={<Plus className="h-4 w-4" />} disabledReason={!d.can_manage ? "Bạn không có quyền điều phối ngân sách" : d.full_scope === false ? "Cần phạm vi toàn doanh nghiệp" : null} onClick={() => document.getElementById("alloc-adjust")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Tạo phương án</Button>
          </>
        }
      />
      {meta}
      <div className="mt-3 space-y-5">
        {d.plan?.gate_reason ? <Notice tone="warning" title="Chưa điều phối được danh mục">{d.plan.gate_reason}</Notice> : null}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <MetricCard label="Ngân sách kế hoạch" value={money(env.ceiling_minor)} icon={<Wallet className="h-6 w-6" />} source={env.name} />
          <MetricCard label="Đã chi" value={money(env.actual_spend_minor)} icon={<CircleDollarSign className="h-6 w-6" />} footnote={<p className="mt-1 text-[13px] text-muted">{percent(env.spent_ratio, 1)} kế hoạch</p>} />
          <MetricCard label="Còn lại" value={money(env.remaining_minor)} icon={<Target className="h-6 w-6" />} footnote={<p className="mt-1 text-[13px] text-muted">{percent(Number(env.ceiling_minor) ? Number(env.remaining_minor) / Number(env.ceiling_minor) : null, 1)} · khả dụng {money(env.available_minor)} · {env.remaining_days} ngày</p>} />
          <MetricCard label="Số kênh" value={`${d.channels.length} kênh`} icon={<Share2 className="h-6 w-6" />} footnote={<p className="mt-1 text-[13px] text-muted">{d.channels.map((c) => CHANNEL_LABEL[c.provider]).join(" · ")}</p>} />
          <MetricCard label="Hiệu quả ước tính" value={d.forecast_change_mid === null || d.forecast_change_mid === undefined ? "N/A" : `${d.forecast_change_mid >= 0 ? "+" : ""}${percent(d.forecast_change_mid, 1)}`} icon={<TrendingUp className="h-6 w-6" />} footnote={<p className="mt-1 text-[13px] text-muted">khách mới (trung bình) so với phân bổ hiện tại</p>} />
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
          <Card className="xl:col-span-3" title="Phân bổ ngân sách theo kênh" icon={<ChartBar className="h-5 w-5" />} subtitle={`Đã chi (thực tế) · Hiện tại (${base?.name ?? "chưa có"}) · Đề xuất (${prop?.name ?? "chưa có"})`}>
            <HBarCompare
              format={(v) => money(String(v))}
              summary={`So sánh đã chi, phân bổ hiện tại và đề xuất cho ${d.channels.length} kênh`}
              rows={d.channels.map((c) => ({
                label: <PlatformIcon provider={c.provider} withLabel size={16} />,
                values: [
                  { key: "spend", label: "Đã chi", value: toVnd(c.spend_minor), color: "var(--color-navy)" },
                  ...(c.current_minor ? [{ key: "cur", label: "Hiện tại", value: toVnd(c.current_minor), color: "var(--color-primary)" }] : []),
                  ...(c.proposed_minor ? [{ key: "prop", label: "Đề xuất", value: toVnd(c.proposed_minor), color: "#14B8C4" }] : [])
                ]
              }))}
            />
          </Card>
          <Card className="xl:col-span-2" title="Tổng quan phân bổ" icon={<Layers className="h-5 w-5" />}>
            {base ? (
              <div className="space-y-4">
                <div><p className="mb-1 text-xs font-semibold text-navy">Hiện tại: {money(base.total_minor)}</p><StackedBar format={(v) => money(String(v))} parts={CHANNELS.map((ch) => ({ key: ch, label: CHANNEL_LABEL[ch], value: toVnd(base.vector[ch]), color: CHANNEL_COLOR[ch] }))} /></div>
                {prop ? <div><p className="mb-1 text-xs font-semibold text-navy">Đề xuất: {money(prop.total_minor)}</p><StackedBar format={(v) => money(String(v))} parts={CHANNELS.map((ch) => ({ key: ch, label: CHANNEL_LABEL[ch], value: toVnd(prop.vector[ch]), color: CHANNEL_COLOR[ch] }))} /></div> : null}
                <div className="flex items-start gap-2 rounded-md bg-subtle px-3 py-2 text-xs"><FlaskConical className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /><span>Phần dành thử nghiệm: <b>{money(d.test_reserve_minor ?? null)}</b>{testShare !== null ? ` (${percent(testShare, 0)} envelope)` : ""}, nằm trong tổng phân bổ và không dùng để scale.</span></div>
              </div>
            ) : <p className="text-sm text-muted">Chưa có phương án đã duyệt.</p>}
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
          <Card className="xl:col-span-3" title="So sánh phân bổ chi tiết" icon={<GitCompare className="h-5 w-5" />} bodyClassName="p-0">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <caption className="sr-only">So sánh phân bổ hiện tại và đề xuất theo kênh</caption>
                <thead><tr className="bg-table-head text-left text-xs text-navy"><th className="px-3 py-2">Kênh</th><th className="px-3 py-2 text-right">Đã chi</th><th className="px-3 py-2 text-right">Hiện tại</th><th className="px-3 py-2 text-right">Đề xuất</th><th className="px-3 py-2 text-right">Chênh lệch</th><th className="px-3 py-2 text-right">Tối thiểu / tối đa</th><th className="px-3 py-2 text-right">Chi phí khách mới</th><th className="px-3 py-2 text-right">Khách mới ước tính</th></tr></thead>
                <tbody className="divide-y divide-border">
                  {d.channels.map((c) => (
                    <tr key={c.provider}>
                      <td className="px-3 py-2"><PlatformIcon provider={c.provider} withLabel size={16} /><span className="block text-[11px] text-muted">{c.active_campaigns} chiến dịch · {money(c.active_daily_budget_minor)}/ngày</span></td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(c.spend_minor)} <span className="block text-[11px] text-muted">{percent(c.spend_share, 1)}</span></td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(c.current_minor)}</td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums text-primary">{money(c.proposed_minor)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${c.delta_minor && BigInt(c.delta_minor) > 0n ? "text-success" : c.delta_minor && BigInt(c.delta_minor) < 0n ? "text-danger" : ""}`}>{signedMoney(c.delta_minor)}</td>
                      <td className="px-3 py-2 text-right text-xs tabular-nums">{money(c.min_minor)} / {money(c.max_minor)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(c.cost_per_new_customer_minor)}</td>
                      <td className="px-3 py-2 text-right text-xs tabular-nums">{c.forecast_proposed ? `${c.forecast_proposed.low} đến ${c.forecast_proposed.high}` : c.forecast_current ? `${c.forecast_current.low} đến ${c.forecast_current.high}` : "N/A"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="px-4 py-2 text-xs text-muted">Chi phí khách mới theo phân bổ nội bộ của kỳ. Khoảng ước tính, không phải cam kết.</p>
          </Card>
          <Card className="xl:col-span-2" title="Phương án phân bổ" icon={<SlidersHorizontal className="h-5 w-5" />}>
            {d.scenarios.length ? (
              <ul className="space-y-2">
                {d.scenarios.map((s) => (
                  <li key={s.id} className={`rounded-lg border px-3 py-2 ${s.id === prop?.id ? "border-primary/40 bg-primary-soft" : "border-border"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Link href={`/allocation/scenarios/${s.id}`} className="font-semibold text-navy hover:text-primary">{s.name}</Link>
                      <StatusBadge tone={scenarioTone(s.state)}>{s.state_label}</StatusBadge>
                    </div>
                    <p className="text-xs text-muted">{CHANNELS.map((ch) => `${CHANNEL_LABEL[ch]} ${percent(s.shares[ch], 0)}`).join(" · ")} · phiên bản {s.scenario_version}{s.id === base?.id ? " · đang là phân bổ hiện tại" : ""}</p>
                    {s.id !== prop?.id && s.id !== base?.id ? <button type="button" className="mt-1 text-xs font-semibold text-primary hover:underline" onClick={() => onPropose(s.id)}>Xem làm đề xuất</button> : null}
                  </li>
                ))}
              </ul>
            ) : <EmptyState title="Chưa có phương án" description="Kéo thanh trượt ở mục Điều chỉnh để tạo phương án đầu tiên." />}
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
          <Card id="alloc-adjust" className="xl:col-span-2" title="Điều chỉnh và kịch bản" icon={<SlidersHorizontal className="h-5 w-5" />} subtitle="Kéo tỷ lệ tạo phương án mới, chưa áp dụng">
            <AllocationSliders value={vec} onChange={setVec} limits={limits} locked={locked} onLockedChange={setLocked} total={total} keepTotal={keepTotal} onKeepTotalChange={setKeepTotal} base={baseVec} disabled={!d.can_manage} />
            <div className="mt-4 flex flex-wrap gap-2">
              <Button disabledReason={changed ? null : "Chưa thay đổi"} onClick={() => setVec(initVec())}>Đặt lại</Button>
              <Button variant="primary" loading={create.pending || simulate.pending} disabledReason={createReason} onClick={async () => {
                const c = await create.run();
                if (!c) {
                  if (create.error) toast.push({ tone: "danger", title: create.error.message });
                  return;
                }
                await simulate.run(c.id);
                toast.push({ tone: "info", title: "Đã tạo phương án mới (chưa áp dụng)", detail: "Mở màn mô phỏng để xem dự báo khoảng và gửi duyệt." });
                router.push(`/allocation/scenarios/${c.id}`);
              }}>Lưu phương án và mô phỏng</Button>
            </div>
          </Card>
          <Card className="xl:col-span-3" title="Dự báo kết quả theo khoảng" icon={<TrendingUp className="h-5 w-5" />} subtitle="Ước tính tuyến tính theo chi phí khách mới hiện tại của từng kênh. Không phải cam kết." actions={<CapacityBadge f={prop?.forecast ?? base?.forecast} />}>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <ForecastLine label={`Hiện tại: ${base?.name ?? "chưa có"}`} f={base?.forecast} />
              <ForecastLine label={`Đề xuất: ${prop?.name ?? "chưa có"}`} f={prop?.forecast} emphasize />
            </div>
            {(prop?.forecast ?? base?.forecast) ? (() => {
              const fs = [base?.forecast, prop?.forecast].filter((x): x is Forecast => Boolean(x));
              const lo = Math.min(...fs.map((x) => Number(x.revenue_minor.low)));
              const hi = Math.max(...fs.map((x) => Number(x.revenue_minor.high)));
              return (
                <div className="mt-4 space-y-3">
                  {base?.forecast ? <div><p className="text-xs text-muted">Doanh thu dự báo, hiện tại</p><IntervalBar low={Number(base.forecast.revenue_minor.low)} mid={Number(base.forecast.revenue_minor.mid)} high={Number(base.forecast.revenue_minor.high)} min={lo * 0.95} max={hi * 1.05} format={(v) => money(String(Math.round(v)))} label="Doanh thu dự báo phân bổ hiện tại" /></div> : null}
                  {prop?.forecast ? <div><p className="text-xs text-muted">Doanh thu dự báo, đề xuất</p><IntervalBar low={Number(prop.forecast.revenue_minor.low)} mid={Number(prop.forecast.revenue_minor.mid)} high={Number(prop.forecast.revenue_minor.high)} min={lo * 0.95} max={hi * 1.05} format={(v) => money(String(Math.round(v)))} label="Doanh thu dự báo phân bổ đề xuất" /></div> : null}
                  <p className="text-xs text-muted">{(prop?.forecast ?? base?.forecast)!.method_vi}</p>
                  <p className="text-xs"><Users className="mr-1 inline h-3.5 w-3.5" aria-hidden />{(prop?.forecast ?? base?.forecast)!.capacity.note_vi}{(prop?.forecast ?? base?.forecast)!.capacity.customers ? ` (năng lực ${number((prop?.forecast ?? base?.forecast)!.capacity.customers)} khách/kỳ)` : ""}</p>
                </div>
              );
            })() : null}
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
          <Card className="xl:col-span-3" title="Tiến độ điều phối gần nhất" icon={<Activity className="h-5 w-5" />} subtitle="Saga nhiều nền tảng: giảm trước, tăng sau; thành công một phần hiện rõ từng thao tác">
            {d.latest_saga ? <SagaPanel plan={d.latest_saga} /> : <EmptyState title="Chưa có lần điều phối nào" description="Khi một phương án được duyệt, các thao tác đổi ngân sách ngày hiện ở đây cho tới khi nền tảng xác minh." />}
          </Card>
          <Card className="xl:col-span-2" title="Ngân sách khả dụng" icon={<Wallet className="h-5 w-5" />} subtitle={env.name}>
            <BudgetGuard ceiling={env.ceiling_minor} spent={env.actual_spend_minor} committed={env.committed_forecast_minor} reserved={env.reserved_minor} buffer={env.safety_buffer_minor} available={env.available_minor} format={(v) => money(v)} />
            <p className="mt-3 text-xs text-muted">Khả dụng = trần − đã chi − nghĩa vụ dự báo − đang giữ chỗ − đệm an toàn. Tăng ngân sách được giữ chỗ trước khi gửi; nền tảng có thể chi khác ngân sách ngày.</p>
            {d.approvers?.length ? <p className="mt-3 text-sm"><b className="text-navy">Người duyệt phù hợp:</b> {d.approvers.map((a) => a.name).join(", ")}</p> : null}
          </Card>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 rounded-lg border border-border bg-surface px-4 py-3 shadow-card">
          {prop ? <p className="mr-auto text-sm text-muted">Đề xuất: <b className="text-navy">{prop.name}</b> · <StatusBadge tone={scenarioTone(prop.state)}>{prop.state_label}</StatusBadge></p> : <p className="mr-auto text-sm text-muted">Chưa có phương án đề xuất.</p>}
          <Button icon={<Activity className="h-4 w-4" />} disabledReason={d.latest_saga ? null : "Chưa có lệnh điều phối nào"} onClick={() => d.latest_saga && router.push(`/operations?plan=${d.latest_saga.id}`)}>Xem tiến độ</Button>
          <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={submitReason} onClick={async () => {
            const r = await submit.run();
            if (r) {
              toast.push({ tone: "success", title: "Đã gửi duyệt phương án", detail: "Người duyệt khác người tạo (bốn mắt). Chưa áp dụng cho tới khi duyệt và nền tảng xác minh." });
              reload();
            } else if (submit.error) toast.push({ tone: "danger", title: submit.error.message });
          }}>Gửi duyệt</Button>
        </div>
      </div>
    </>
  );
}
