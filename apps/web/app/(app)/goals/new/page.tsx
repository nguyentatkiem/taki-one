"use client";
/**
 * S25 Nhập và phân rã KPI (UI_25). Nhập tự nhiên chỉ tạo gợi ý (không lưu, không kích hoạt); form giả định có nguồn và độ chắc chắn;
 * tính ngược trực tiếp qua /goal-plans/preview; so sánh ba phương án; cảnh báo ràng buộc; lưu bản nháp kể cả khi chưa khả thi.
 * Nguồn doanh thu và cơ sở đo bắt buộc chọn tường minh cho từng KPI; phân biệt lead thô và lead đạt.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarDays, Calculator, CheckCircle2, FileText, Info, ListChecks, MessageSquareText, Plus, Save, ShieldCheck, SlidersHorizontal, Trash2, Wand2, XCircle } from "lucide-react";
import { Button, Card, Field, Input, LoadingBlock, MetricCard, Notice, Select, SegmentedControl, StatusBadge, Textarea, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { GoalScenarioTable, KpiTree, unitValue, type GoalDetail, type GoalOptions, type ParseResult, type PreviewResult } from "@/components/groupD";
import { ApiError, api, useAction, useApi, useUrlState } from "@/lib/api";
import { money, number, percent } from "@/lib/format";
import { useSession } from "@/lib/session";

interface MetricForm { metric_key: string; basis: string; source_id: string | null; priority: number }
interface FormState {
  period: string; name: string; scope: string; text: string;
  revenue: string; budget: string; aov: string; closePct: string; marginPct: string; retained: string; lag: string; newCustDef: string;
  meta: Record<string, { source: string; confidence: string }>;
  metrics: MetricForm[];
  varCr: string; varAov: string;
}

const SUGGESTIONS = ["Đặt mục tiêu doanh thu 720 triệu", "Thêm ngân sách 144 triệu", "Điều chỉnh tỷ lệ chốt 10%"];
const META_KEYS: { key: string; label: string }[] = [
  { key: "aov_minor", label: "AOV" },
  { key: "close_rate", label: "Tỷ lệ chốt" },
  { key: "contribution_margin", label: "Biên đóng góp" },
  { key: "conversion_lag_days", label: "Độ trễ chốt" }
];

const digits = (v: string) => v.replace(/\D/g, "");
const pctStr = (r: unknown) => (r === undefined || r === null || r === "" ? "" : String(Math.round(Number(r) * 10000) / 100));

function initForm(o: GoalOptions, plan: GoalDetail | null): FormState {
  const a = plan?.plan.assumptions ?? o.default_assumptions ?? {};
  const period = plan ? plan.plan.period_start.slice(0, 7) : o.today.slice(0, 7);
  const metrics: MetricForm[] = plan?.metrics.length
    ? plan.metrics.map((m) => ({ metric_key: m.metric_key, basis: m.basis, source_id: m.source_id, priority: m.priority }))
    : o.default_metrics.map((m) => ({ ...m }));
  const meta: FormState["meta"] = {};
  for (const k of META_KEYS) meta[k.key] = { source: a.meta?.[k.key]?.source ?? "", confidence: a.meta?.[k.key]?.confidence ?? "" };
  return {
    period,
    name: plan?.plan.name ?? "",
    scope: plan?.plan.scope_brand_id ?? "",
    text: plan?.plan.natural_input ?? "",
    revenue: a.revenue_target_minor ? String(a.revenue_target_minor) : "",
    budget: a.budget_ceiling_minor ? String(a.budget_ceiling_minor) : "",
    aov: a.aov_minor ? String(a.aov_minor) : "",
    closePct: pctStr(a.close_rate),
    marginPct: pctStr(a.contribution_margin),
    retained: a.retained_contribution_per_customer_minor !== undefined ? String(a.retained_contribution_per_customer_minor) : "0",
    lag: a.conversion_lag_days !== undefined ? String(a.conversion_lag_days) : "7",
    newCustDef: a.new_customer_definition ?? "",
    meta,
    metrics,
    varCr: "20",
    varAov: "5"
  };
}

function clientErrors(f: FormState): Record<string, string> {
  const e: Record<string, string> = {};
  const pos = (k: keyof FormState, label: string) => {
    const v = String(f[k]);
    if (!/^\d+$/.test(v) || BigInt(v) <= 0n) e[k] = `${label} phải là số dương (đồng)`;
  };
  pos("revenue", "Doanh thu mục tiêu");
  pos("budget", "Ngân sách");
  pos("aov", "AOV");
  const cr = Number(f.closePct.replace(",", "."));
  if (f.closePct.trim() === "" || !Number.isFinite(cr) || cr <= 0) e.closePct = "Tỷ lệ chốt phải lớn hơn 0";
  else if (cr > 100) e.closePct = "Tỷ lệ chốt không quá 100%";
  const m = Number(f.marginPct.replace(",", "."));
  if (f.marginPct.trim() === "" || !Number.isFinite(m) || m < 0 || m > 100) e.marginPct = "Biên đóng góp trong khoảng 0 đến 100%";
  if (!/^\d+$/.test(f.retained)) e.retained = "Phần giữ lại là số nguyên không âm (đồng)";
  const lag = Number(f.lag);
  if (!/^\d+$/.test(f.lag) || lag > 120) e.lag = "Độ trễ chốt là số ngày nguyên từ 0 đến 120";
  return e;
}

function toAssumptions(f: FormState) {
  const meta: Record<string, { source?: string; confidence?: string }> = {};
  for (const [k, v] of Object.entries(f.meta)) if (v.source.trim() || v.confidence) meta[k] = { ...(v.source.trim() ? { source: v.source.trim() } : {}), ...(v.confidence ? { confidence: v.confidence } : {}) };
  return {
    revenue_target_minor: f.revenue,
    budget_ceiling_minor: f.budget,
    aov_minor: f.aov,
    close_rate: Number((Number(f.closePct.replace(",", ".")) / 100).toFixed(6)),
    contribution_margin: Number((Number(f.marginPct.replace(",", ".")) / 100).toFixed(6)),
    retained_contribution_per_customer_minor: f.retained,
    conversion_lag_days: Number(f.lag),
    currency: "VND",
    ...(f.newCustDef.trim() ? { new_customer_definition: f.newCustDef.trim() } : {}),
    ...(Object.keys(meta).length ? { meta } : {})
  };
}

export default function GoalNewPage() {
  const [q] = useUrlState({ plan: "" });
  const options = useApi<GoalOptions>("/goal-plans/options");
  const existing = useApi<GoalDetail>(q.plan ? `/goal-plans/${q.plan}` : null);
  const ready = options.data && (!q.plan || existing.data || existing.error);
  return (
    <>
      <PageHeader title="Nhập và phân rã KPI" breadcrumb={[{ href: "/goals", label: "KPI và ngân sách" }, { href: "/goals/new", label: "Nhập và phân rã KPI" }]} />
      <MetaBar meta={options.meta} onRefresh={options.reload} />
      <div className="mt-3">
        {existing.error ? (
          <ApiState state={existing}>{() => null}</ApiState>
        ) : (
          <ApiState state={options} skeletonRows={10}>
            {(o) => (ready ? <GoalForm options={o} plan={existing.data} /> : <div className="rounded-lg border border-border bg-surface p-6"><LoadingBlock rows={8} label="Đang tải kế hoạch" /></div>)}
          </ApiState>
        )}
      </div>
    </>
  );
}

function GoalForm({ options, plan }: { options: GoalOptions; plan: GoalDetail | null }) {
  const router = useRouter();
  const toast = useToast();
  const { can } = useSession();
  const [f, setFState] = React.useState<FormState>(() => initForm(options, plan));
  const set = (patch: Partial<FormState>) => setFState((s) => ({ ...s, ...patch }));
  const [mode, setMode] = React.useState<"natural" | "advanced">("natural");
  const [parsed, setParsed] = React.useState<ParseResult | null>(null);
  const [preview, setPreview] = React.useState<PreviewResult | null>(null);
  const [previewErr, setPreviewErr] = React.useState<ApiError | null>(null);
  const [previewing, setPreviewing] = React.useState(false);
  const [checked, setChecked] = React.useState(false);
  const errs = clientErrors(f);
  const hasErr = Object.keys(errs).length > 0;
  const assumptionsKey = JSON.stringify([f.revenue, f.budget, f.aov, f.closePct, f.marginPct, f.retained, f.lag, f.period, f.varCr, f.varAov]);

  const runPreview = React.useCallback(async () => {
    if (Object.keys(clientErrors(f)).length) return;
    setPreviewing(true);
    try {
      const r = await api.post<PreviewResult>("/goal-plans/preview", { assumptions: toAssumptions(f), period: f.period, variation: { close_rate_pct: Math.min(0.9, Number(f.varCr) / 100 || 0), aov_pct: Math.min(0.9, Number(f.varAov) / 100 || 0) } });
      setPreview(r.data);
      setPreviewErr(null);
    } catch (e) {
      setPreviewErr(e as ApiError);
    } finally {
      setPreviewing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assumptionsKey]);
  React.useEffect(() => {
    const t = setTimeout(() => void runPreview(), 350);
    return () => clearTimeout(t);
  }, [runPreview]);

  const parse = useAction(async (key: string, text: string) => (await api.post<ParseResult>("/goal-plans/parse", { text }, key)).data);
  const validate = useAction(async (key: string, id: string, version: number) => (await api.post<{ state: string; passed: boolean }>(`/goal-plans/${id}/validate`, { version }, key)).data);
  const save = useAction(async (key: string) => {
    const body = { name: f.name.trim() || undefined, natural_input: f.text.trim() || undefined, assumptions: toAssumptions(f), metrics: f.metrics };
    if (plan) return (await api.patch<{ id: string; state: string; created_new_version: boolean; approvals_revoked: number }>(`/goal-plans/${plan.plan.id}`, { ...body, reason: "Cập nhật từ màn phân rã KPI", version: plan.plan.version }, key)).data;
    return (await api.post<{ id: string; state: string; feasibility: { feasible: boolean }; activation_reasons: string[] }>("/goal-plans", { ...body, period: f.period, scope_brand_id: f.scope || null }, key)).data;
  });

  const revenueMetric = f.metrics.find((m) => m.metric_key === "revenue_net");
  const custMetric = f.metrics.find((m) => m.metric_key === "new_customers");
  const srcName = (id: string | null) => options.sources.find((s) => s.id === id)?.name ?? null;
  const checks: { tone: "ok" | "warn" | "err"; text: string }[] = [];
  if (preview) {
    for (const i of preview.feasibility.issues) checks.push({ tone: i.severity === "error" ? "err" : "warn", text: i.message_vi });
    if (preview.feasibility.feasible && !preview.feasibility.issues.length) checks.push({ tone: "ok", text: "Cấu trúc mục tiêu khả thi với giả định hiện tại" });
    for (const w of preview.warnings) checks.push({ tone: "err", text: w });
  }
  if (!revenueMetric) checks.push({ tone: "err", text: "Chưa có KPI doanh thu thuần" });
  else if (!revenueMetric.source_id) checks.push({ tone: "err", text: "Chưa chọn nguồn doanh thu: lưu nháp được nhưng không kích hoạt" });
  else checks.push({ tone: "ok", text: `Nguồn doanh thu: ${srcName(revenueMetric.source_id)} (${revenueMetric.basis === "business" ? "doanh nghiệp" : "phân bổ nội bộ"})` });
  for (const m of f.metrics) if (m.metric_key !== "revenue_net" && !m.source_id) checks.push({ tone: "warn", text: `KPI ${options.metric_defs.find((d) => d.key === m.metric_key)?.label ?? m.metric_key} chưa có nguồn dữ liệu` });
  if (!custMetric?.source_id && !f.newCustDef.trim()) checks.push({ tone: "warn", text: "Chưa định nghĩa khách mới (chọn nguồn cho KPI khách mới hoặc nhập định nghĩa)" });
  const obs = preview?.observed ?? options.observed;
  const cr = Number(f.closePct.replace(",", ".")) / 100;
  if (obs.close_rate !== null && Number.isFinite(cr)) checks.push({ tone: Math.abs(cr - obs.close_rate) / obs.close_rate <= 0.1 ? "ok" : "warn", text: `Tỷ lệ chốt giả định ${percent(cr, 1)} so với quan sát ${percent(obs.close_rate, 1)} (lead đạt, ${obs.period.start} đến ${obs.period.end})` });
  if (obs.aov_minor) checks.push({ tone: Math.abs(Number(f.aov) - Number(obs.aov_minor)) / Number(obs.aov_minor) <= 0.1 ? "ok" : "warn", text: `AOV giả định ${money(f.aov || "0")} so với quan sát ${money(obs.aov_minor)}` });
  checks.push({ tone: "warn", text: `Phân biệt lead thô và lead đạt: kỳ quan sát có ${number(obs.raw_leads)} lead thô, ${number(obs.qualified_leads)} lead đạt; KPI dùng lead đạt.` });
  for (const u of parsed?.unclear ?? []) checks.push({ tone: "warn", text: `Chưa rõ từ yêu cầu: ${u}` });

  const saveReason = !can("goal.manage") ? "Bạn không có quyền quản lý KPI" : hasErr ? "Sửa các trường đang báo lỗi trước khi lưu" : plan && plan.action_reasons.edit ? plan.action_reasons.edit : f.metrics.length === 0 ? "Cần ít nhất một KPI" : null;
  const dec = preview?.decomposition;

  const doSave = async () => {
    const r = await save.run();
    if (r) {
      const created = "created_new_version" in r ? (r as { created_new_version: boolean }).created_new_version : false;
      toast.push({ tone: "success", title: created ? "Đã tạo phiên bản nháp mới" : "Đã lưu bản nháp", detail: "Chưa kích hoạt. Kiểm tra khả thi và duyệt ở màn KPI và ngân sách." });
      router.push(`/goals?plan=${r.id}`);
    } else if (save.error) toast.push({ tone: "danger", title: save.error.message, detail: save.error.fieldErrors ? Object.values(save.error.fieldErrors).join("; ") : undefined });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Kỳ đo" htmlFor="goal-period">
            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
              <Select id="goal-period" className="w-48 pl-9" value={f.period} disabled={Boolean(plan)} onChange={(e) => set({ period: e.target.value })}>
                {options.periods.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </Select>
            </div>
          </Field>
          <Field label="Phạm vi" htmlFor="goal-scope">
            <Select id="goal-scope" className="w-56" value={f.scope} disabled={Boolean(plan)} onChange={(e) => set({ scope: e.target.value })}>
              <option value="">Toàn doanh nghiệp</option>
              {options.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Tên kế hoạch" htmlFor="goal-name" hint="Để trống sẽ đặt theo kỳ">
            <Input id="goal-name" className="w-64" value={f.name} maxLength={160} onChange={(e) => set({ name: e.target.value })} />
          </Field>
        </div>
        <Button variant="primary" icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={saveReason} onClick={doSave}>{plan?.plan.state === "active" ? "Lưu thành phiên bản mới" : "Lưu bản nháp"}</Button>
      </div>
      {plan ? (
        <Notice tone={plan.plan.state === "active" ? "warning" : "info"} title={`Đang phân rã: ${plan.plan.name} (phiên bản ${plan.plan.plan_version}, ${plan.plan.state_label})`}>
          {plan.plan.state === "active" ? "Kế hoạch đang áp dụng không sửa trực tiếp. Lưu sẽ tạo phiên bản nháp mới; kế hoạch hiện tại vẫn áp dụng tới khi phiên bản mới được duyệt và kích hoạt." : "Lưu sẽ đưa kế hoạch về bản nháp; phê duyệt cũ (nếu có) mất hiệu lực."}
        </Notice>
      ) : options.default_from_plan ? <p className="text-xs text-muted">Giả định khởi tạo từ {options.default_from_plan.name}. Sửa tự do trước khi lưu.</p> : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Mục tiêu doanh thu" value={f.revenue && !errs.revenue ? money(f.revenue) : "N/A"} icon={<FileText className="h-6 w-6" />} />
        <MetricCard label="Khách hàng mới" value={dec ? `${number(dec.required_new_customers)} khách` : "N/A"} icon={<CheckCircle2 className="h-6 w-6" />} footnote={<p className="mt-1 text-[11px] text-muted">Tính ngược từ AOV</p>} />
        <MetricCard label="Ngân sách quảng cáo" value={f.budget && !errs.budget ? money(f.budget) : "N/A"} icon={<ShieldCheck className="h-6 w-6" />} />
        <MetricCard label="Giả định chính" value={<span className="text-base">AOV {f.aov && !errs.aov ? money(f.aov) : "N/A"} · chốt {errs.closePct ? "N/A" : `${f.closePct}%`}</span>} icon={<SlidersHorizontal className="h-6 w-6" />} />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title="Nhập yêu cầu KPI" icon={<MessageSquareText className="h-5 w-5" />} actions={<SegmentedControl label="Cách nhập" options={[{ key: "natural", label: "Nhập tự nhiên" }, { key: "advanced", label: "Nhập chi tiết (nâng cao)" }]} value={mode} onChange={setMode} />}>
          {mode === "natural" ? (
            <div className="space-y-3">
              <Field label="Yêu cầu bằng lời" htmlFor="goal-text" hint={`${f.text.length} / 300 ký tự`}>
                <Textarea id="goal-text" rows={3} maxLength={300} value={f.text} onChange={(e) => set({ text: e.target.value })} placeholder="Ví dụ: Tháng 11 đạt doanh thu 720 triệu, có 120 khách hàng mới, ngân sách quảng cáo 144 triệu." />
              </Field>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted">Gợi ý:</span>
                {SUGGESTIONS.map((s) => <button key={s} type="button" className="rounded-full border border-border px-2.5 py-1 hover:border-primary hover:text-primary" onClick={() => set({ text: f.text ? `${f.text.replace(/[.\s]+$/, "")}, ${s.toLowerCase()}` : s })}>{s}</button>)}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button icon={<Wand2 className="h-4 w-4" />} loading={parse.pending} disabledReason={f.text.trim().length < 5 ? "Nhập ít nhất 5 ký tự" : null} onClick={async () => {
                  const r = await parse.run(f.text);
                  if (r) setParsed(r);
                  else if (parse.error) toast.push({ tone: "danger", title: parse.error.message });
                }}>Phân tích yêu cầu</Button>
                <Button variant="primary" disabledReason={!parsed ? "Phân tích yêu cầu trước" : Object.keys(parsed.assumptions_draft).length === 0 ? "Không có trường nào hiểu được để áp dụng" : null} onClick={() => {
                  const dft = parsed!.assumptions_draft;
                  set({
                    revenue: dft.revenue_target_minor ? String(dft.revenue_target_minor) : f.revenue,
                    budget: dft.budget_ceiling_minor ? String(dft.budget_ceiling_minor) : f.budget,
                    aov: dft.aov_minor ? String(dft.aov_minor) : f.aov,
                    closePct: dft.close_rate !== undefined ? pctStr(dft.close_rate) : f.closePct,
                    period: !plan && parsed!.period && options.periods.some((p) => p.key === parsed!.period) ? parsed!.period : f.period
                  });
                  toast.push({ tone: "info", title: "Đã điền vào form", detail: "Chưa lưu. Kiểm tra lại giả định và chọn nguồn doanh thu." });
                }}>Áp dụng vào form</Button>
              </div>
              {parsed ? (
                <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
                  <p className="font-semibold text-navy">Trường đã hiểu</p>
                  {parsed.understood.length ? (
                    <ul className="flex flex-wrap gap-2">{parsed.understood.map((u) => <li key={u.key}><StatusBadge tone="success">{u.label}: {u.key.endsWith("_minor") ? money(u.value) : u.key === "close_rate" ? percent(Number(u.value), 1) : u.value}</StatusBadge></li>)}</ul>
                  ) : <p className="text-muted">Chưa hiểu được trường nào.</p>}
                  {parsed.derived.map((x) => <p key={x.key} className="text-xs text-muted"><b className="text-navy">{x.label}: {money(x.value)}</b> · {x.formula_vi}</p>)}
                  <p className="font-semibold text-navy">Trường chưa rõ</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-xs text-warning">{parsed.unclear.map((u) => <li key={u}>{u}</li>)}</ul>
                  <p className="text-[11px] text-muted">{parsed.note_vi}</p>
                </div>
              ) : null}
            </div>
          ) : (
            <MetricEditor options={options} metrics={f.metrics} onChange={(metrics) => set({ metrics })} newCustDef={f.newCustDef} onNewCustDef={(v) => set({ newCustDef: v })} />
          )}
        </Card>
        <Card title="Cây công thức phân rã KPI" icon={<Calculator className="h-5 w-5" />} subtitle={previewing ? "Đang tính ngược..." : "Tự tính lại khi đổi giả định"}>
          {hasErr ? <Notice tone="warning" title="Chưa tính được">{Object.values(errs).join("; ")}</Notice> : previewErr ? <Notice tone="danger" title={`Không tính được (${previewErr.code})`}>{previewErr.message}{previewErr.fieldErrors ? `: ${Object.values(previewErr.fieldErrors).join("; ")}` : ""}</Notice> : dec ? <KpiTree revenue={f.revenue} aov={f.aov} closeRate={cr} budget={f.budget} d={dec} /> : <p className="text-sm text-muted">Đang tính...</p>}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title="Giả định và tham số tính toán" icon={<SlidersHorizontal className="h-5 w-5" />}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Doanh thu mục tiêu (đồng)" htmlFor="a-rev" required error={errs.revenue} hint={f.revenue && !errs.revenue ? money(f.revenue) : undefined}><Input id="a-rev" inputMode="numeric" suffix="VND" value={f.revenue} invalid={Boolean(errs.revenue)} onChange={(e) => set({ revenue: digits(e.target.value) })} /></Field>
            <Field label="Ngân sách quảng cáo (đồng)" htmlFor="a-bud" required error={errs.budget} hint={f.budget && !errs.budget ? money(f.budget) : undefined}><Input id="a-bud" inputMode="numeric" suffix="VND" value={f.budget} invalid={Boolean(errs.budget)} onChange={(e) => set({ budget: digits(e.target.value) })} /></Field>
            <Field label="AOV (giá trị đơn trung bình)" htmlFor="a-aov" required error={errs.aov} hint={f.aov && !errs.aov ? money(f.aov) : undefined}><Input id="a-aov" inputMode="numeric" suffix="VND" value={f.aov} invalid={Boolean(errs.aov)} onChange={(e) => set({ aov: digits(e.target.value) })} /></Field>
            <Field label="Tỷ lệ chốt (lead đạt → khách)" htmlFor="a-cr" required error={errs.closePct} hint="Lớn hơn 0 và không quá 100%"><Input id="a-cr" inputMode="decimal" suffix="%" value={f.closePct} invalid={Boolean(errs.closePct)} onChange={(e) => set({ closePct: e.target.value.replace(/[^\d.,]/g, "") })} /></Field>
            <Field label="Biên đóng góp trước ads" htmlFor="a-mg" required error={errs.marginPct}><Input id="a-mg" inputMode="decimal" suffix="%" value={f.marginPct} invalid={Boolean(errs.marginPct)} onChange={(e) => set({ marginPct: e.target.value.replace(/[^\d.,]/g, "") })} /></Field>
            <Field label="Đóng góp muốn giữ lại mỗi khách" htmlFor="a-ret" error={errs.retained} hint="CPA trần = AOV × biên − phần giữ lại"><Input id="a-ret" inputMode="numeric" suffix="VND" value={f.retained} invalid={Boolean(errs.retained)} onChange={(e) => set({ retained: digits(e.target.value) })} /></Field>
            <Field label="Độ trễ chốt (ngày)" htmlFor="a-lag" error={errs.lag}><Input id="a-lag" inputMode="numeric" value={f.lag} invalid={Boolean(errs.lag)} onChange={(e) => set({ lag: digits(e.target.value) })} /></Field>
            <Field label="Định nghĩa khách mới" htmlFor="a-def" hint="Ví dụ: đơn thanh toán đầu tiên của khách trong CRM"><Input id="a-def" value={f.newCustDef} maxLength={300} onChange={(e) => set({ newCustDef: e.target.value })} /></Field>
          </div>
          <p className="mt-3 flex items-start gap-2 rounded-md bg-primary-soft px-3 py-2 text-xs text-navy"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span><b>Công thức:</b> Khách mới = Doanh thu ÷ AOV · Lead đạt = Khách mới ÷ tỷ lệ chốt · Chi phí lead đạt trần = Ngân sách ÷ lead đạt.</span></p>
          <details className="mt-3 rounded-md border border-border p-3">
            <summary className="cursor-pointer text-sm font-semibold text-navy">Nguồn và độ chắc chắn của giả định</summary>
            <div className="mt-3 space-y-3">
              {META_KEYS.map((m) => (
                <div key={m.key} className="grid grid-cols-1 gap-2 sm:grid-cols-[120px_minmax(0,1fr)_150px] sm:items-center">
                  <span className="text-sm font-medium text-navy">{m.label}</span>
                  <Input aria-label={`Nguồn của ${m.label}`} placeholder="Nguồn (ví dụ: CRM tháng 10, bảng giá 2026)" value={f.meta[m.key]?.source ?? ""} maxLength={200} onChange={(e) => set({ meta: { ...f.meta, [m.key]: { ...f.meta[m.key], source: e.target.value } } })} />
                  <Select aria-label={`Độ chắc chắn của ${m.label}`} value={f.meta[m.key]?.confidence ?? ""} onChange={(e) => set({ meta: { ...f.meta, [m.key]: { ...f.meta[m.key], confidence: e.target.value } } })}>
                    <option value="">Tự đối chiếu</option><option value="high">Cao</option><option value="medium">Trung bình</option><option value="low">Thấp</option>
                  </Select>
                </div>
              ))}
            </div>
          </details>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="primary" icon={<Calculator className="h-4 w-4" />} loading={previewing} disabledReason={hasErr ? "Sửa các trường đang báo lỗi" : null} onClick={() => void runPreview()}>Tính ngược</Button>
            <Button icon={<ListChecks className="h-4 w-4" />} loading={validate.pending} disabledReason={hasErr ? "Sửa các trường đang báo lỗi" : null} onClick={async () => {
              setChecked(true);
              await runPreview();
              if (plan && ["draft", "validated"].includes(plan.plan.state)) {
                const r = await validate.run(plan.plan.id, plan.plan.version);
                if (r) toast.push({ tone: r.passed ? "success" : "warning", title: r.passed ? "Phiên bản đã lưu đạt kiểm tra khả thi" : "Phiên bản đã lưu chưa đạt kiểm tra khả thi", detail: "Kết quả dựa trên giả định đã lưu, không gồm thay đổi chưa lưu." });
              }
              document.getElementById("goal-checks")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}>Kiểm tra</Button>
            <Button icon={<Save className="h-4 w-4" />} loading={save.pending} disabledReason={saveReason} onClick={doSave}>Lưu bản nháp</Button>
          </div>
        </Card>
        <Card title="Kịch bản theo giả định" icon={<SlidersHorizontal className="h-5 w-5" />} subtitle="Thận trọng / Cơ sở / Tích cực; dự báo theo chi phí lead đạt quan sát">
          <div className="mb-3 flex flex-wrap gap-3">
            <Field label="Lệch tỷ lệ chốt ±" htmlFor="v-cr"><Input id="v-cr" className="w-28" inputMode="numeric" suffix="%" value={f.varCr} onChange={(e) => set({ varCr: digits(e.target.value).slice(0, 2) })} /></Field>
            <Field label="Lệch AOV ±" htmlFor="v-aov"><Input id="v-aov" className="w-28" inputMode="numeric" suffix="%" value={f.varAov} onChange={(e) => set({ varAov: digits(e.target.value).slice(0, 2) })} /></Field>
          </div>
          {preview ? <GoalScenarioTable scenarios={preview.scenarios} targetMinor={f.revenue} /> : <p className="text-sm text-muted">Nhập giả định hợp lệ để so sánh.</p>}
          <p className="mt-2 text-xs italic text-muted">{preview?.note_vi ?? "Ước tính theo giả định; chưa phải kết quả thực tế."} Chi phí lead đạt quan sát: {money(preview?.observed.cost_per_qualified_lead_minor ?? null)}.</p>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title="Kết quả phân rã KPI" icon={<CheckCircle2 className="h-5 w-5" />} actions={preview ? <StatusBadge tone={preview.feasibility.feasible ? "success" : "danger"}>{preview.feasibility.feasible ? "Đã tính, khả thi" : "Đã tính, chưa khả thi"}</StatusBadge> : null}>
          {preview ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm">
                <caption className="sr-only">Kết quả phân rã KPI</caption>
                <thead><tr className="bg-table-head text-left text-xs text-navy"><th className="px-3 py-2">Chỉ tiêu</th><th className="px-3 py-2">Công thức</th><th className="px-3 py-2 text-right">Kết quả</th></tr></thead>
                <tbody className="divide-y divide-border">
                  <tr><td className="px-3 py-2 font-semibold text-navy">Doanh thu</td><td className="px-3 py-2 text-xs text-muted">Mục tiêu nhập</td><td className="px-3 py-2 text-right font-semibold">{money(f.revenue)}</td></tr>
                  {preview.steps.map((s) => (
                    <tr key={s.key}>
                      <td className="px-3 py-2 font-semibold text-navy">{s.label}</td>
                      <td className="px-3 py-2 text-xs text-muted">{s.formula_vi}</td>
                      <td className={`px-3 py-2 text-right font-semibold tabular-nums ${s.unit === "money" && s.value !== null && BigInt(String(s.value)) < 0n ? "text-danger" : ""}`}>{unitValue(s.value, s.unit)}{s.key === "cost_per_qualified_lead" ? "/lead" : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-sm text-muted">Chưa có kết quả.</p>}
          {preview && !preview.decomposition.budget_scale_allowed ? <Notice tone="danger" className="mt-3" title="Không dùng làm căn cứ tăng ngân sách">CPA trần không dương hoặc mục tiêu chưa khả thi. Bản nháp lưu được nhưng không kích hoạt điều phối danh mục.</Notice> : null}
        </Card>
        <Card id="goal-checks" title="Cảnh báo ràng buộc và giả định cần xác nhận" icon={<ShieldCheck className="h-5 w-5" />} subtitle={checked ? "Đã kiểm tra với giả định hiện tại" : "Cập nhật theo giả định đang nhập"}>
          <ul className="space-y-2">
            {checks.map((c, i) => (
              <li key={i} className="flex items-start gap-2 text-sm">
                {c.tone === "ok" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Đạt" /> : c.tone === "warn" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-label="Cần lưu ý" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-label="Chặn" />}
                <span>{c.text}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function MetricEditor({ options, metrics, onChange, newCustDef, onNewCustDef }: { options: GoalOptions; metrics: MetricForm[]; onChange: (m: MetricForm[]) => void; newCustDef: string; onNewCustDef: (v: string) => void }) {
  const missing = options.metric_defs.filter((d) => !metrics.some((m) => m.metric_key === d.key));
  const [adding, setAdding] = React.useState("");
  const upd = (i: number, patch: Partial<MetricForm>) => onChange(metrics.map((m, k) => (k === i ? { ...m, ...patch } : m)));
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">Mỗi KPI cần cơ sở đo và nguồn dữ liệu. Mục tiêu do hệ thống tính từ giả định, không nhập tay. Doanh thu thuần không lấy từ số nền tảng tự ghi nhận.</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <caption className="sr-only">Định nghĩa KPI</caption>
          <thead><tr className="bg-table-head text-left text-xs text-navy"><th className="px-2 py-2">KPI</th><th className="px-2 py-2">Cơ sở đo</th><th className="px-2 py-2">Nguồn</th><th className="px-2 py-2">Ưu tiên</th><th className="px-2 py-2"><span className="sr-only">Xoá</span></th></tr></thead>
          <tbody className="divide-y divide-border">
            {metrics.map((m, i) => {
              const def = options.metric_defs.find((d) => d.key === m.metric_key);
              return (
                <tr key={m.metric_key}>
                  <td className="px-2 py-2 font-semibold text-navy">{def?.label ?? m.metric_key}</td>
                  <td className="px-2 py-2">
                    <Select aria-label={`Cơ sở đo ${def?.label}`} value={m.basis} onChange={(e) => upd(i, { basis: e.target.value })}>
                      {options.basis_options.filter((b) => def?.allowed_basis.includes(b.key)).map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                    </Select>
                  </td>
                  <td className="px-2 py-2">
                    <Select aria-label={`Nguồn ${def?.label}`} value={m.source_id ?? ""} invalid={!m.source_id} onChange={(e) => upd(i, { source_id: e.target.value || null })}>
                      <option value="">Chưa chọn</option>
                      {options.sources.map((s) => <option key={s.id} value={s.id}>{s.name}{s.status !== "connected" ? ` (${s.status === "delayed" ? "đang trễ" : s.status === "needs_mapping" ? "chưa ánh xạ" : s.status})` : ""}</option>)}
                    </Select>
                  </td>
                  <td className="px-2 py-2"><Input aria-label={`Ưu tiên ${def?.label}`} className="w-16" inputMode="numeric" value={String(m.priority)} onChange={(e) => upd(i, { priority: Math.min(99, Math.max(1, Number(digits(e.target.value)) || 1)) })} /></td>
                  <td className="px-2 py-2"><button type="button" className="rounded p-1.5 text-muted hover:text-danger" aria-label={`Bỏ KPI ${def?.label}`} onClick={() => onChange(metrics.filter((_, k) => k !== i))}><Trash2 className="h-4 w-4" /></button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Thêm KPI" htmlFor="add-metric">
          <Select id="add-metric" className="w-64" value={adding} onChange={(e) => setAdding(e.target.value)}>
            <option value="">Chọn KPI</option>
            {missing.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
          </Select>
        </Field>
        <Button icon={<Plus className="h-4 w-4" />} disabledReason={!adding ? "Chọn KPI cần thêm" : null} onClick={() => {
          const d = options.metric_defs.find((x) => x.key === adding)!;
          onChange([...metrics, { metric_key: d.key, basis: d.basis, source_id: null, priority: d.priority }]);
          setAdding("");
        }}>Thêm</Button>
      </div>
      <Field label="Định nghĩa khách mới" htmlFor="m-def" hint="Bắt buộc nếu KPI khách mới chưa có nguồn">
        <Input id="m-def" value={newCustDef} maxLength={300} onChange={(e) => onNewCustDef(e.target.value)} />
      </Field>
    </div>
  );
}
