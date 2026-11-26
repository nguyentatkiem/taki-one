"use client";
/**
 * S28 Mô phỏng phân bổ ngân sách (UI_28). So sánh Hiện tại / phương án này / phương án khác, thanh trượt tạo phương án mới (chưa áp dụng),
 * khoá kênh giữ giá trị, tổng không vượt envelope, min/max từng kênh, năng lực sales và giả định; gửi duyệt giữ phiên bản (payload hash);
 * duyệt tạo saga qua gateway. Sửa phương án sau khi duyệt làm duyệt cũ mất hiệu lực, cần mô phỏng và duyệt lại.
 */
import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { Activity, BarChart3, Calculator, CalendarDays, Check, ClipboardCheck, Crown, Info, ListChecks, Pencil, RefreshCw, Send, ShieldCheck, SlidersHorizontal, Target, Users, X } from "lucide-react";
import { AuditTimeline, Button, Card, ConfirmDialog, KeyValue, Notice, PlatformIcon, StackedBar, StatusBadge, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { AllocationSliders, CHANNELS, CHANNEL_COLOR, CHANNEL_LABEL, CapacityBadge, SagaPanel, scenarioTone, signedMoney, toVnd, type Channel, type Forecast, type ScenarioDetail, type ScenarioSummary, type SliderChannel } from "@/components/groupD";
import { api, useAction, useApi } from "@/lib/api";
import { date, dateTime, money, number, percent } from "@/lib/format";

type Col = ScenarioSummary & { forecast: Forecast };

export default function ScenarioPage() {
  const { id } = useParams<{ id: string }>();
  const state = useApi<ScenarioDetail>(`/allocation-scenarios/${id}`);
  return (
    <ApiState state={state} skeletonRows={12}>
      {(d) => <ScenarioBody d={d} reload={state.reload} meta={<MetaBar meta={state.meta} onRefresh={state.reload} />} />}
    </ApiState>
  );
}

function rangeText(f: Forecast) {
  return `${number(f.new_customers.low)} đến ${number(f.new_customers.high)}`;
}
function roasText(f: Forecast) {
  return f.roas_internal ? `${f.roas_internal.low.toFixed(2).replace(".", ",")} đến ${f.roas_internal.high.toFixed(2).replace(".", ",")}` : "N/A";
}

function ScenarioBody({ d, reload, meta }: { d: ScenarioDetail; reload: () => void; meta: React.ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const s = d.scenario;
  const base = d.baseline;
  const cols: { role: string; c: Col }[] = [...(base && base.id !== s.id ? [{ role: "Hiện tại", c: base }] : []), { role: "Phương án này", c: s }, ...d.compare.slice(0, base && base.id !== s.id ? 1 : 2).map((c) => ({ role: "So sánh", c }))];
  const limits: SliderChannel[] = CHANNELS.map((ch) => ({ key: ch, min: toVnd(s.constraints.min?.[ch] ?? "0"), max: toVnd(s.constraints.max?.[ch] ?? d.envelope.ceiling_minor) }));
  const initVec = React.useCallback(() => Object.fromEntries(CHANNELS.map((ch) => [ch, toVnd(s.vector[ch])])) as Record<Channel, number>, [s]);
  const [vec, setVec] = React.useState<Record<Channel, number>>(initVec);
  const [locked, setLocked] = React.useState<Channel[]>(() => Object.keys(s.constraints.locked ?? {}) as Channel[]);
  const [keepTotal, setKeepTotal] = React.useState(true);
  const [confirm, setConfirm] = React.useState<null | "approve" | "reject" | "edit">(null);
  React.useEffect(() => setVec(initVec()), [initVec]);
  const total = toVnd(s.constraints.total_minor ?? d.envelope.ceiling_minor);
  const baseVec = base ? (Object.fromEntries(CHANNELS.map((ch) => [ch, toVnd(base.vector[ch])])) as Record<Channel, number>) : null;
  const changed = CHANNELS.some((ch) => vec[ch] !== toVnd(s.vector[ch]));
  const lockedChanged = JSON.stringify([...locked].sort()) !== JSON.stringify(Object.keys(s.constraints.locked ?? {}).sort());
  const sum = CHANNELS.reduce((a, c) => a + vec[c], 0);
  const vectorBody = Object.fromEntries(CHANNELS.map((ch) => [ch, String(vec[ch])]));

  const create = useAction(async (key: string) => (await api.post<{ id: string }>("/allocation-scenarios", { base_scenario_id: base?.id ?? s.id, name: `${s.name} (điều chỉnh)`.slice(0, 120), vector: vectorBody, locked }, key)).data);
  const simulate = useAction(async (key: string, sid: string) => (await api.post<{ state: string; validation_errors: string[] }>(`/allocation-scenarios/${sid}/simulate`, {}, key)).data);
  const edit = useAction(async (key: string) => (await api.patch<{ approvals_revoked: number; operations_cancelled: number }>(`/allocation-scenarios/${s.id}`, { vector: vectorBody, locked, reason: "Điều chỉnh phân bổ ở màn mô phỏng", version: s.version }, key)).data);
  const submit = useAction(async (key: string) => (await api.post(`/allocation-scenarios/${s.id}/submit`, { version: s.version }, key)).data);
  const approve = useAction(async (key: string, reason: string) => (await api.post<{ operation_id: string; operations: unknown[] }>(`/allocation-scenarios/${s.id}/approve`, { payload_hash: s.payload_hash, reason: reason || undefined }, key)).data);
  const reject = useAction(async (key: string, reason: string) => (await api.post(`/allocation-scenarios/${s.id}/reject`, { payload_hash: s.payload_hash, reason }, key)).data);

  const R = d.action_reasons;
  const createReason = R.create ?? (!changed ? "Kéo thanh trượt để thay đổi phân bổ trước" : sum > total ? "Tổng phân bổ vượt ngân sách envelope" : null);
  const editReason = R.edit ?? (!changed && !lockedChanged ? "Chưa có thay đổi" : sum > total ? "Tổng phân bổ vượt ngân sách envelope" : null);
  const simReason = R.simulate ?? (!["draft", "evaluated"].includes(s.state) ? `Phương án ở trạng thái ${s.state_label}; dự báo đang hiển thị là tính lại tại thời điểm xem` : null);
  const pv = d.plan_preview;
  const approvedOnce = ["awaiting_approval", "approved", "executing"].includes(s.state);

  const after = (msg: string, detail?: string) => {
    toast.push({ tone: "success", title: msg, detail });
    reload();
  };
  const fail = (e: { message: string; fieldErrors?: Record<string, string> } | null) => e && toast.push({ tone: "danger", title: e.message, detail: e.fieldErrors ? Object.values(e.fieldErrors).join("; ") : undefined });

  return (
    <>
      <PageHeader
        title="Mô phỏng phân bổ ngân sách"
        breadcrumb={[{ href: "/allocation", label: "Điều phối ngân sách" }, { href: `/allocation/scenarios/${s.id}`, label: s.name }]}
        badges={<StatusBadge tone={scenarioTone(s.state)}>{s.state_label} · phiên bản {s.scenario_version}</StatusBadge>}
        actions={<span className="inline-flex h-10 items-center gap-2 rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-navy"><CalendarDays className="h-4 w-4 text-muted" aria-hidden />{date(d.envelope.period_start)} đến {date(d.envelope.period_end)}</span>}
      />
      {meta}
      <div className="mt-3 space-y-5">
        <div className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-surface p-4 shadow-card sm:grid-cols-2 xl:grid-cols-4">
          <Summary icon={<Target className="h-5 w-5" />} label="Tổng ngân sách (không đổi)" value={money(d.envelope.ceiling_minor)} note={`Phân bổ phương án: ${money(s.total_minor)}`} />
          <Summary icon={<BarChart3 className="h-5 w-5" />} label="Doanh thu dự báo (dải)" value={`${money(s.forecast.revenue_minor.low)} đến ${money(s.forecast.revenue_minor.high)}`} note="Khoảng, không phải cam kết" />
          <Summary icon={<Calculator className="h-5 w-5" />} label="ROAS nội bộ dự báo (dải)" value={roasText(s.forecast)} note="Doanh thu dự báo ÷ tổng phân bổ" />
          <Summary icon={<Users className="h-5 w-5" />} label="Năng lực sales" value={d.capacity.customers !== null ? `≤ ${number(d.capacity.customers)} khách/kỳ` : "Chưa khai báo"} note={<CapacityBadge f={s.forecast} />} />
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-4">
          <Card className="xl:col-span-3" title="So sánh phương án" icon={<ClipboardCheck className="h-5 w-5" />} bodyClassName="p-0">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <caption className="sr-only">So sánh phân bổ và dự báo giữa các phương án</caption>
                <thead>
                  <tr className="bg-table-head text-left text-xs text-navy">
                    <th className="px-3 py-2">Chỉ tiêu</th>
                    {cols.map(({ role, c }) => (
                      <th key={c.id} className={`px-3 py-2 ${c.id === s.id ? "bg-primary-soft text-primary" : ""}`}>
                        <span className="block text-[11px] font-normal text-muted">{role}</span>
                        {c.id === s.id ? c.name : <button type="button" className="font-semibold hover:underline" onClick={() => router.push(`/allocation/scenarios/${c.id}`)}>{c.name}</button>}
                        <span className="mt-0.5 block"><StatusBadge tone={scenarioTone(c.state)}>{c.state_label}</StatusBadge></span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {CHANNELS.map((ch) => (
                    <tr key={ch}>
                      <td className="px-3 py-2"><PlatformIcon provider={ch} withLabel size={16} /></td>
                      {cols.map(({ c }) => <td key={c.id} className={`px-3 py-2 tabular-nums ${c.id === s.id ? "bg-primary-soft/40 font-semibold" : ""}`}>{money(c.vector[ch])} <span className="text-xs text-muted">({percent(c.shares[ch], 1)})</span></td>)}
                    </tr>
                  ))}
                  <Row label="Chi phí quảng cáo (tổng phân bổ)" cols={cols} sid={s.id} cell={(c) => money(c.total_minor)} />
                  <Row label="Khách mới dự báo" cols={cols} sid={s.id} cell={(c) => `${rangeText(c.forecast)} (TB ${number(c.forecast.new_customers.mid)})`} />
                  <Row label="Doanh thu dự báo" cols={cols} sid={s.id} cell={(c) => `${money(c.forecast.revenue_minor.low)} đến ${money(c.forecast.revenue_minor.high)}`} />
                  <Row label="ROAS nội bộ dự báo" cols={cols} sid={s.id} cell={(c) => roasText(c.forecast)} />
                  <Row label="Kiểm tra năng lực sales" cols={cols} sid={s.id} cell={(c) => <CapacityBadge f={c.forecast} />} />
                </tbody>
              </table>
            </div>
            <p className="px-4 py-2 text-xs text-muted">{s.forecast.method_vi}</p>
          </Card>
          <Card title="Đánh giá kịch bản" icon={<Crown className="h-5 w-5" />}>
            <ul className="space-y-2 text-sm">
              {d.validation_errors.map((e) => <li key={e} className="flex gap-2 text-danger"><X className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{e}</li>)}
              {d.validation_errors.length === 0 ? <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />Tổng trong envelope, từng kênh trong tối thiểu/tối đa{Object.keys(s.constraints.locked ?? {}).length ? ", kênh khoá giữ giá trị" : ""}.</li> : null}
              {d.warnings.map((w) => <li key={w} className="flex gap-2 text-warning"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{w}</li>)}
              <li className="flex gap-2"><Users className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />{s.forecast.capacity.note_vi}</li>
              {d.plan.gate_reason ? <li className="flex gap-2 text-danger"><X className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{d.plan.gate_reason}</li> : <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />Kế hoạch KPI đang áp dụng: {d.plan.name}</li>}
            </ul>
            {d.capacity.verified_claims.length ? <p className="mt-3 text-xs text-muted">Tri thức đã xác minh: {d.capacity.verified_claims.map((c) => `${c.subject} ${c.value}`).join("; ")}.</p> : null}
            {d.capacity.products.length ? <p className="mt-1 text-xs text-muted">Tồn kho/năng lực sản phẩm: {d.capacity.products.map((p) => `${p.name}: ${p.capacity_daily ?? "N/A"}/ngày${p.inventory !== null ? `, tồn ${p.inventory}` : ", không giới hạn tồn kho"}`).join("; ")}.</p> : null}
            <Notice tone="info" className="mt-3">Dải dự báo có độ bất định, không đảm bảo kết quả thực tế.</Notice>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
          <Card title="Thiết lập mô phỏng" icon={<SlidersHorizontal className="h-5 w-5" />} subtitle="Thanh trượt tạo phương án mới, chưa áp dụng">
            <AllocationSliders value={vec} onChange={setVec} limits={limits} locked={locked} onLockedChange={setLocked} total={total} keepTotal={keepTotal} onKeepTotalChange={setKeepTotal} base={baseVec} disabled={Boolean(R.create)} />
            <div className="mt-4 flex flex-wrap gap-2">
              <Button disabledReason={changed || lockedChanged ? null : "Chưa thay đổi"} onClick={() => { setVec(initVec()); setLocked(Object.keys(s.constraints.locked ?? {}) as Channel[]); }}>Đặt lại</Button>
              <Button variant="primary" icon={<Calculator className="h-4 w-4" />} loading={create.pending || simulate.pending} disabledReason={createReason} onClick={async () => {
                const c = await create.run();
                if (!c) return fail(create.error);
                await simulate.run(c.id);
                toast.push({ tone: "info", title: "Đã tạo và mô phỏng phương án mới", detail: "Chưa áp dụng. Kiểm tra dự báo rồi gửi duyệt." });
                router.push(`/allocation/scenarios/${c.id}`);
              }}>Kiểm tra (phương án mới)</Button>
              <Button icon={<Pencil className="h-4 w-4" />} loading={edit.pending} disabledReason={editReason} onClick={() => (approvedOnce ? setConfirm("edit") : void doEdit())}>Cập nhật phương án này</Button>
            </div>
          </Card>
          <Card title="Phân bổ ngân sách" icon={<BarChart3 className="h-5 w-5" />}>
            <div className="space-y-4">
              {cols.map(({ role, c }) => (
                <div key={c.id}>
                  <p className="mb-1 text-xs font-semibold text-navy">{role}: {c.name} · {money(c.total_minor)}</p>
                  <StackedBar format={(v) => money(String(v))} parts={CHANNELS.map((ch) => ({ key: ch, label: CHANNEL_LABEL[ch], value: toVnd(c.vector[ch]), color: CHANNEL_COLOR[ch] }))} />
                </div>
              ))}
              {s.constraints.test_reserve_minor ? <p className="text-xs text-muted">Phần dành thử nghiệm {money(s.constraints.test_reserve_minor)} nằm trong tổng, không dùng để scale.</p> : null}
            </div>
          </Card>
          <Card title="Thông tin phê duyệt" icon={<ShieldCheck className="h-5 w-5" />}>
            <KeyValue items={[
              { label: "Người đề xuất", value: s.created_by_name ?? s.created_by ?? "N/A" },
              { label: "Tạo lúc", value: dateTime(s.created_at) },
              { label: "Phiên bản phương án", value: `v${s.scenario_version}` },
              { label: "Mã nội dung", value: <code className="text-xs">{s.payload_hash.slice(0, 16)}</code> },
              { label: "Người duyệt phù hợp", value: d.approvers.length ? d.approvers.map((a) => a.name).join(", ") : "Chưa có" }
            ]} />
            {d.four_eyes ? <p className="mt-2 text-xs text-muted">Chính sách bốn mắt: người duyệt phải khác người tạo phương án.</p> : null}
            {d.approvals.length ? <div className="mt-3"><AuditTimeline items={d.approvals.map((a) => ({ at: dateTime(a.created_at), actor: a.actor_name ?? undefined, title: a.decision === "approve" ? "Duyệt" : a.decision === "reject" ? "Từ chối" : "Yêu cầu sửa", detail: [a.reason, a.revoked ? "Đã mất hiệu lực do phương án thay đổi" : !a.matches_current ? "Không khớp nội dung hiện tại" : null].filter(Boolean).join(" · "), tone: a.revoked ? "warning" : a.decision === "approve" ? "success" : "danger" }))} /></div> : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" icon={<Check className="h-4 w-4" />} disabledReason={R.approve} onClick={() => setConfirm("approve")}>Duyệt</Button>
              <Button icon={<X className="h-4 w-4" />} disabledReason={R.reject} onClick={() => setConfirm("reject")}>Từ chối</Button>
            </div>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
          <Card className="xl:col-span-2" title="Xem trước thao tác khi duyệt" icon={<ListChecks className="h-5 w-5" />} subtitle="Giảm trước, tăng sau; chỉ chiến dịch đủ điều kiện; mỗi chiến dịch trong giới hạn chính sách">
            {pv ? (
              <div className="space-y-4">
                <p className="rounded-md bg-subtle px-3 py-2 text-xs text-text">{pv.assumption_vi}</p>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-sm">
                    <caption className="sr-only">Chênh lệch theo kênh: yêu cầu, áp dụng được và chưa áp dụng</caption>
                    <thead><tr className="bg-table-head text-left text-xs text-navy"><th className="px-3 py-2">Kênh</th><th className="px-3 py-2 text-right">Chênh lệch tháng</th><th className="px-3 py-2 text-right">Yêu cầu/ngày</th><th className="px-3 py-2 text-right">Áp dụng được/ngày</th><th className="px-3 py-2 text-right">Chưa áp dụng/ngày</th></tr></thead>
                    <tbody className="divide-y divide-border">
                      {pv.channels.map((c) => (
                        <tr key={c.channel}>
                          <td className="px-3 py-2"><PlatformIcon provider={c.channel} withLabel size={16} /><span className="block text-[11px] text-muted">{c.eligible_count} đủ điều kiện · {c.ineligible_count} không áp dụng</span></td>
                          <td className="px-3 py-2 text-right tabular-nums">{signedMoney(c.monthly_delta_minor)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{signedMoney(c.requested_daily_delta_minor)}</td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums">{signedMoney(c.applied_daily_delta_minor)}</td>
                          <td className={`px-3 py-2 text-right tabular-nums ${c.unapplied_daily_delta_minor !== "0" ? "text-warning" : ""}`}>{signedMoney(c.unapplied_daily_delta_minor)}{c.no_eligible ? " (không có chiến dịch đủ điều kiện)" : ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {pv.steps.length ? (
                  <ol className="space-y-1.5">
                    {pv.steps.map((st, i) => (
                      <li key={st.target_id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm">
                        <span className="flex min-w-0 items-center gap-2"><span className="text-xs text-muted">#{i + 1}</span><PlatformIcon provider={st.channel} size={16} /><span className="truncate font-semibold text-navy">{BigInt(st.delta_minor) < 0n ? "Giảm" : "Tăng"} {st.target_name}</span></span>
                        <span className="text-xs tabular-nums">{money(st.before_minor)}/ngày → <b>{money(st.after_minor)}/ngày</b> ({signedMoney(st.delta_minor)}){st.cap_reason ? <span className="text-warning"> · {st.cap_reason}</span> : null}</span>
                      </li>
                    ))}
                  </ol>
                ) : <Notice tone="warning">Không có thao tác nào áp dụng được với phân bổ này.</Notice>}
                {pv.ineligible.length ? (
                  <details className="rounded-md border border-border p-3">
                    <summary className="cursor-pointer text-sm font-semibold text-navy">Chiến dịch không áp dụng ({pv.ineligible.length})</summary>
                    <ul className="mt-2 space-y-1 text-xs">{pv.ineligible.map((x) => <li key={x.target_id}><b className="text-navy">{x.name}</b> ({x.account_name}): {x.reason}</li>)}</ul>
                  </details>
                ) : null}
              </div>
            ) : <p className="text-sm text-muted">Chưa xác định được phương án hiện tại để tính chênh lệch.</p>}
          </Card>
          <Card title="Tiến độ thực thi" icon={<Activity className="h-5 w-5" />} actions={<Button size="sm" variant="ghost" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={reload}>Tải lại</Button>}>
            {d.action_plan ? <SagaPanel plan={d.action_plan} compact={false} /> : <p className="text-sm text-muted">Chưa có lệnh. Khi phương án được duyệt, saga đổi ngân sách ngày hiện ở đây; chỉ &quot;Đã xác minh&quot; sau khi nền tảng đối soát.</p>}
            {d.audit.length ? <details className="mt-3"><summary className="cursor-pointer text-sm font-semibold text-navy">Nhật ký ({d.audit.length})</summary><div className="mt-2"><AuditTimeline items={d.audit.map((a) => ({ at: dateTime(a.at), actor: a.actor_name ?? undefined, title: a.summary }))} /></div></details> : null}
          </Card>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 rounded-lg border border-border bg-surface px-4 py-3 shadow-card">
          <p className="mr-auto flex items-start gap-2 text-xs text-muted"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Dải dự báo là ước tính theo mô hình tuyến tính, có độ bất định và không đảm bảo kết quả thực tế.</p>
          <Button icon={<RefreshCw className="h-4 w-4" />} loading={simulate.pending} disabledReason={simReason} onClick={async () => {
            const r = await simulate.run(s.id);
            if (r) after(r.validation_errors.length ? "Đã mô phỏng, còn ràng buộc chưa đạt" : "Đã mô phỏng lại", r.validation_errors.join("; ") || undefined);
            else fail(simulate.error);
          }}>Mô phỏng lại</Button>
          <Button variant="primary" icon={<Send className="h-4 w-4" />} loading={submit.pending} disabledReason={R.submit} onClick={async () => {
            const r = await submit.run();
            if (r) after("Đã gửi duyệt phương án", "Phê duyệt gắn với phiên bản và mã nội dung hiện tại.");
            else fail(submit.error);
          }}>Gửi duyệt</Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirm === "approve"}
        onClose={() => setConfirm(null)}
        title="Duyệt phương án phân bổ"
        confirmLabel="Duyệt và tạo lệnh"
        loading={approve.pending}
        description={
          <div className="space-y-2">
            <p><b>{s.name}</b> · phiên bản {s.scenario_version} · mã nội dung <code className="rounded bg-subtle px-1 text-xs">{s.payload_hash.slice(0, 16)}</code></p>
            <p>Hệ thống tạo saga {pv?.steps.length ?? 0} thao tác đổi ngân sách ngày (giảm trước, tăng sau). Mỗi thao tác được kiểm tra lại (cấu hình, capability, chính sách, ngân sách) ngay trước khi gửi. Trạng thái chỉ là &quot;Đã xác minh&quot; sau khi đối soát với nền tảng; nếu một phần thất bại sẽ hiện thành công một phần, không tự rollback.</p>
          </div>
        }
        onConfirm={async (reason) => {
          const r = await approve.run(reason);
          setConfirm(null);
          if (r) after("Đã duyệt, lệnh đang trong hàng đợi", "Chưa phải đã áp dụng. Theo dõi tiến độ ở mục Tiến độ thực thi.");
          else fail(approve.error);
        }}
      />
      <ConfirmDialog
        open={confirm === "reject"}
        onClose={() => setConfirm(null)}
        title="Từ chối phương án"
        tone="danger"
        requireReason
        confirmLabel="Từ chối"
        loading={reject.pending}
        description="Từ chối không thay đổi ngân sách nào. Lý do được lưu vào nhật ký kiểm toán."
        onConfirm={async (reason) => {
          const r = await reject.run(reason);
          setConfirm(null);
          if (r) after("Đã từ chối phương án");
          else fail(reject.error);
        }}
      />
      <ConfirmDialog
        open={confirm === "edit"}
        onClose={() => setConfirm(null)}
        title="Sửa phương án đã gửi hoặc đã duyệt"
        tone="warning"
        confirmLabel="Sửa và huỷ phê duyệt cũ"
        loading={edit.pending}
        description="Sửa phân bổ tạo mã nội dung mới: phê duyệt cũ mất hiệu lực, lệnh chưa gửi tới nền tảng bị huỷ, phương án quay về nháp và cần mô phỏng, gửi duyệt lại."
        onConfirm={async () => {
          setConfirm(null);
          await doEdit();
        }}
      />
    </>
  );

  async function doEdit() {
    const r = await edit.run();
    if (r) after("Đã cập nhật phương án, cần mô phỏng lại", r.approvals_revoked || r.operations_cancelled ? `${r.approvals_revoked} phê duyệt mất hiệu lực, huỷ ${r.operations_cancelled} lệnh chưa gửi.` : undefined);
    else fail(edit.error);
  }
}

function Summary({ icon, label, value, note }: { icon: React.ReactNode; label: string; value: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">{icon}</span>
      <div className="min-w-0">
        <p className="text-xs text-muted">{label}</p>
        <p className="text-lg font-bold text-navy tabular-nums">{value}</p>
        {note ? <div className="text-[11px] text-muted">{note}</div> : null}
      </div>
    </div>
  );
}

function Row({ label, cols, sid, cell }: { label: string; cols: { c: Col }[]; sid: string; cell: (c: Col) => React.ReactNode }) {
  return (
    <tr>
      <td className="px-3 py-2 text-muted">{label}</td>
      {cols.map(({ c }) => <td key={c.id} className={`px-3 py-2 tabular-nums ${c.id === sid ? "bg-primary-soft/40 font-semibold" : ""}`}>{cell(c)}</td>)}
    </tr>
  );
}
