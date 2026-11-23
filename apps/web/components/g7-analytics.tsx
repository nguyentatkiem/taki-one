"use client";
/**
 * S38 Phân tích nguồn lực và chi phí (bố cục PEOPLE_38): 5 thẻ (headcount, FTE, chi phí doanh nghiệp, quỹ gross phân biệt, tỷ lệ nghỉ việc)
 * có tooltip tử số/mẫu số/as_of; biến động nhân sự 6 tháng; chất lượng dữ liệu; chi phí theo đơn vị (nhóm nhỏ gộp/ẩn, không lương cá nhân);
 * mô phỏng định biên tách khỏi số thực tế; nhập chi phí lịch sử hai pha (hàng lỗi + thử lại phần lỗi).
 */
import * as React from "react";
import { Building2, Database, FileUp, Info, Layers, Play, RefreshCw, ShieldCheck, Target, TrendingUp, Users, Wallet } from "lucide-react";
import { Button, Card, EmptyState, Field, Input, Notice, Select, StatusBadge, Textarea, cn, useToast } from "@taki/design-system";
import { ApiState, MetaBar, PageHeader } from "@/components/page";
import { api, qs, useAction, useApi, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ComboChart, ExportButton, KpiTile, PeriodPicker, defaultPeriodFromSession, dt, monthShort, num, pct, signedPct, trieu, ty, usePeriodOptions } from "@/components/g7-common";

interface Group { key: string; label: string; count: number; suppressed: boolean }
interface UnitRow { key: string; label: string; headcount: number; fte: string | null; employer_cost: string | null; gross: string | null; cost_per_fte: string | null; suppressed: boolean }
interface Analytics {
  period: string;
  privacy_threshold: number;
  headcount: { value: number; prev: number; delta: number; change: string | null; as_of: string; definition: string };
  fte: { value: string; prev: string; delta: string; as_of: string; definition: string };
  average_headcount: { value: string; opening: number; closing: number };
  turnover: { exits: number; hires: number; average_headcount: string; value: string | null; reason_null: string | null; window: string; definition: string };
  labor_cost: { employer_cost: string | null; gross: string | null; net: string | null; prev_employer_cost: string | null; prev_gross: string | null; employer_cost_change: string | null; gross_change: string | null; source: string; final: boolean; definition: string } | null;
  revenue: { value: null; reason: string };
  trend: { period: string; headcount: number; fte: string; hires: number; exits: number; employer_cost: string | null; gross: string | null; cost_source: string | null }[];
  by_unit: { rows: UnitRow[]; total: { headcount: number; fte: string; employer_cost: string | null; cost_per_fte: string | null } };
  by_contract: Group[];
  by_tenure: Group[];
  data_quality: { key: string; label: string; value: string | null; numerator: number; denominator: number; definition: string }[];
  suppressed_groups: number;
  notes: string[];
  scenarios: { id: string; name: string; period: string; result: Scenario["result"]; assumptions: string[]; created_at: string }[];
}
interface Scenario { id: string; name: string; result: { baseline: { headcount: number; fte: string; employer_cost: string | null }; scenario: { headcount: number; fte: string; employer_cost: string | null }; delta: { headcount: number; fte: string; employer_cost: string | null }; lines: { unit_name: string; delta_headcount: number; delta_fte: string; cost_per_fte: string | null; delta_cost: string | null; basis: string }[] }; assumptions: string[] }
interface RefUnit { id: string; name: string; parent_id: string | null }

const MODELS = [
  { key: "unit", label: "Theo đơn vị" },
  { key: "contract", label: "Theo loại hợp đồng" },
  { key: "tenure", label: "Theo thâm niên" }
] as const;

export function AnalyticsView() {
  const { session, can } = useSession();
  const periods = usePeriodOptions(12);
  const [f, setF] = useUrlState({ period: "", unit_id: "", employment_type: "", model: "unit" });
  const period = f.period || defaultPeriodFromSession(session?.now);
  const state = useApi<Analytics>(session ? `/people-analytics${qs({ period, unit_id: f.unit_id || null, employment_type: f.employment_type || null })}` : null);
  const ref = useApi<{ units: RefUnit[] }>(session ? "/reference" : null);
  const units = (ref.data?.units ?? []).filter((u) => u.parent_id);
  const scenarioRef = React.useRef<HTMLDivElement | null>(null);
  const exportReason = !can("report.export") ? "Bạn không có quyền xuất báo cáo" : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Phân tích nguồn lực và chi phí"
        subtitle="Phân tích headcount, FTE, biến động, chi phí và chất lượng dữ liệu theo kỳ."
        actions={<>
          <label className="inline-flex items-center gap-2"><span className="sr-only">Chọn mô hình phân tích</span>
            <Select aria-label="Chọn mô hình" value={f.model} onChange={(e) => setF({ model: e.target.value })} className="h-10">
              {MODELS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </Select>
          </label>
          <Button variant="secondary" icon={<Play className="h-4 w-4" />} onClick={() => { scenarioRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); scenarioRef.current?.querySelector("select")?.focus(); }}>Mô phỏng định biên</Button>
          <ExportButton kind="people_analytics" period={period} unitId={f.unit_id || null} disabledReason={exportReason} />
        </>}
      />
      <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface p-3 sm:grid-cols-2 xl:grid-cols-3">
        <PeriodPicker value={period} onChange={(v) => setF({ period: v })} options={periods} />
        <label className="flex items-center gap-2 text-sm text-muted"><span className="shrink-0">Đơn vị:</span>
          <Select aria-label="Đơn vị" value={f.unit_id} onChange={(e) => setF({ unit_id: e.target.value || null })} className="h-10 w-full">
            <option value="">Tất cả đơn vị</option>
            {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </Select>
        </label>
        <label className="flex items-center gap-2 text-sm text-muted"><span className="shrink-0">Loại nhân sự:</span>
          <Select aria-label="Loại nhân sự" value={f.employment_type} onChange={(e) => setF({ employment_type: e.target.value || null })} className="h-10 w-full">
            <option value="">Tất cả</option>
            <option value="full_time">Toàn thời gian</option>
            <option value="part_time">Bán thời gian</option>
            <option value="intern">Thực tập</option>
          </Select>
        </label>
      </div>
      <MetaBar meta={state.meta} onRefresh={state.reload} />
      <ApiState state={state}>
        {(d) => (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <KpiTile icon={<Users className="h-6 w-6" aria-hidden />} label="Headcount" value={d.headcount.value} hint={`${d.headcount.delta >= 0 ? "+" : ""}${d.headcount.delta} người${d.headcount.change ? ` (${signedPct(d.headcount.change)})` : ""} so với tháng trước`} hintTone={d.headcount.delta > 0 ? "good" : "neutral"} definition={{ formula: d.headcount.definition, source: "Hồ sơ nhân sự, hiệu lực tại ngày cuối kỳ", asOf: d.headcount.as_of }} />
              <KpiTile icon={<Layers className="h-6 w-6" aria-hidden />} iconClass="bg-cyan-soft text-navy" label="FTE" value={num(d.fte.value)} hint={`${Number(d.fte.delta) >= 0 ? "+" : ""}${num(d.fte.delta)} FTE so với tháng trước`} definition={{ formula: d.fte.definition, source: "Phân công (tỷ lệ phân bổ)", asOf: d.fte.as_of }} />
              <KpiTile icon={<Database className="h-6 w-6" aria-hidden />} iconClass="bg-success-soft text-success" label="Tổng chi phí NSDLĐ" redacted={!d.labor_cost && !can("analytics.cost")} value={ty(d.labor_cost?.employer_cost ?? null)} hint={d.labor_cost?.employer_cost_change ? `${signedPct(d.labor_cost.employer_cost_change)} so với tháng trước (${ty(d.labor_cost.prev_employer_cost)})` : d.labor_cost?.source} hintTone="neutral" definition={{ formula: d.labor_cost?.definition ?? "Gross + phần doanh nghiệp đóng + chi phí khác được định nghĩa", source: d.labor_cost?.source, na: "Không có quyền xem chi phí, chưa có bảng lương, hoặc nhóm dưới ngưỡng riêng tư", asOf: period }} />
              <KpiTile icon={<Wallet className="h-6 w-6" aria-hidden />} iconClass="bg-warning-soft text-warning" label="Quỹ lương gộp (phân biệt)" redacted={!d.labor_cost && !can("analytics.cost")} value={ty(d.labor_cost?.gross ?? null)} hint={d.labor_cost?.gross_change ? `${signedPct(d.labor_cost.gross_change)} so với tháng trước (${ty(d.labor_cost.prev_gross)})` : "Gross khác chi phí doanh nghiệp và khác thực nhận"} definition={{ formula: "Tổng gross (trước BH, thuế người lao động); không phải chi phí doanh nghiệp và không phải net", source: d.labor_cost?.source, asOf: period }} />
              <KpiTile icon={<RefreshCw className="h-6 w-6" aria-hidden />} label="Tỷ lệ nghỉ việc" value={pct(d.turnover.value, 2)} hint={d.turnover.value === null ? d.turnover.reason_null : `${d.turnover.exits} nghỉ việc / nhân sự bình quân ${num(d.turnover.average_headcount)}`} definition={{ formula: d.turnover.definition, source: `Tử số ${d.turnover.exits}, mẫu số ${num(d.turnover.average_headcount)} ((${d.average_headcount.opening} + ${d.average_headcount.closing}) / 2), cửa sổ ${d.turnover.window}`, na: "Headcount bình quân bằng 0", asOf: d.headcount.as_of }} />
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.75fr_1fr]">
              <Card title="Biến động nguồn lực (Headcount)" icon={<TrendingUp className="h-5 w-5" aria-hidden />}>
                <ComboChart
                  points={d.trend.map((t) => ({ label: monthShort(t.period), bar: t.hires, neg: t.exits, line: t.headcount, barLabel: `+${t.hires}`, lineLabel: String(t.headcount) }))}
                  barName="Tăng mới"
                  lineName="Headcount cuối kỳ"
                  barFormat={(v) => String(Math.round(v))}
                  lineFormat={(v) => String(v)}
                  summary={`Biến động 6 tháng: ${d.trend.map((t) => `${monthShort(t.period)} tăng ${t.hires}, giảm ${t.exits}, cuối kỳ ${t.headcount}`).join("; ")}`}
                  height={250}
                />
              </Card>
              <Card title="Chất lượng dữ liệu nhân sự" icon={<ShieldCheck className="h-5 w-5" aria-hidden />}>
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {d.data_quality.map((q) => (
                    <li key={q.key} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm" title={q.definition}>
                      <span>{q.label}<span className="block text-xs text-muted">{q.numerator}/{q.denominator} · {q.definition}</span></span>
                      <span className={cn("shrink-0 rounded-md px-2 py-0.5 font-bold tabular-nums", q.value !== null && Number(q.value) >= 0.95 ? "bg-success-soft text-success" : "bg-warning-soft text-warning")}>{pct(q.value)}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.2fr_1fr]">
              <Breakdown d={d} model={f.model as "unit" | "contract" | "tenure"} />
              <div ref={scenarioRef}><ScenarioPanel period={period} units={units} recent={d.scenarios} onDone={state.reload} /></div>
            </div>
            <ul className="space-y-1 text-sm italic text-muted">
              {d.notes.map((n) => <li key={n} className="flex items-center gap-2"><Info className="h-4 w-4 shrink-0" aria-hidden />{n}</li>)}
              <li className="flex items-center gap-2"><Info className="h-4 w-4 shrink-0" aria-hidden />Doanh thu: {d.revenue.reason}.</li>
            </ul>
            {can("analytics.cost") && (can("payroll.calculate") || can("employee.import")) ? <ImportPanel onDone={state.reload} /> : null}
          </>
        )}
      </ApiState>
    </div>
  );
}

function Breakdown({ d, model }: { d: Analytics; model: "unit" | "contract" | "tenure" }) {
  if (model !== "unit") {
    const rows = model === "contract" ? d.by_contract : d.by_tenure;
    const total = rows.reduce((a, r) => a + r.count, 0);
    return (
      <Card title={model === "contract" ? "Cơ cấu theo loại hợp đồng" : "Cơ cấu theo thâm niên"} icon={<Building2 className="h-5 w-5" aria-hidden />}>
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm"><caption className="sr-only">Cơ cấu nhân sự</caption>
            <thead className="bg-table-head"><tr><th scope="col" className="px-3 py-2.5 text-left">Nhóm</th><th scope="col" className="px-3 py-2.5 text-right">Headcount</th><th scope="col" className="px-3 py-2.5 text-right">Tỷ trọng</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.key} className="border-t border-border"><td className={cn("px-3 py-2.5", r.suppressed && "text-muted")}>{r.label}</td><td className="px-3 py-2.5 text-right tabular-nums">{r.count}</td><td className="px-3 py-2.5 text-right tabular-nums">{total ? pct(r.count / total) : "N/A"}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted">Nhóm dưới {d.privacy_threshold} người được gộp hoặc ẩn (cả khi xuất tệp).</p>
      </Card>
    );
  }
  return (
    <Card title="Chi phí nhân sự theo đơn vị" icon={<Building2 className="h-5 w-5" aria-hidden />}>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[520px] text-sm"><caption className="sr-only">Chi phí nhân sự tổng hợp theo đơn vị</caption>
          <thead className="bg-table-head"><tr><th scope="col" className="sticky left-0 bg-table-head px-3 py-2.5 text-left">Đơn vị</th><th scope="col" className="px-3 py-2.5 text-right">Headcount</th><th scope="col" className="px-3 py-2.5 text-right">FTE</th><th scope="col" className="px-3 py-2.5 text-right">Tổng chi phí NSDLĐ</th><th scope="col" className="px-3 py-2.5 text-right">Chi phí/FTE</th></tr></thead>
          <tbody>
            {d.by_unit.rows.map((r) => (
              <tr key={r.key} className="border-t border-border">
                <td className={cn("sticky left-0 bg-surface px-3 py-2.5", r.suppressed && "text-muted")}>{r.label}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{r.headcount}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{num(r.fte)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{d.labor_cost || r.employer_cost ? ty(r.employer_cost) : <span className="text-muted">Đã ẩn</span>}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{r.cost_per_fte ? trieu(r.cost_per_fte) : <span className="text-muted">{d.labor_cost ? "N/A" : "Đã ẩn"}</span>}</td>
              </tr>
            ))}
            {!d.by_unit.rows.length ? <tr><td colSpan={5} className="p-3"><EmptyState title="Không có nhóm đủ ngưỡng riêng tư" description={`Nhóm dưới ${d.privacy_threshold} người không hiển thị để tránh suy ra cá nhân.`} /></td></tr> : null}
            <tr className="border-t border-border bg-primary-soft font-bold text-navy"><td className="sticky left-0 bg-primary-soft px-3 py-2.5">Tổng cộng</td><td className="px-3 py-2.5 text-right tabular-nums">{d.by_unit.total.headcount}</td><td className="px-3 py-2.5 text-right tabular-nums">{num(d.by_unit.total.fte)}</td><td className="px-3 py-2.5 text-right tabular-nums">{ty(d.by_unit.total.employer_cost)}</td><td className="px-3 py-2.5 text-right tabular-nums">{trieu(d.by_unit.total.cost_per_fte)}</td></tr>
          </tbody>
        </table>
      </div>
      <Notice tone="info" className="mt-3">Chi phí/FTE là chi phí doanh nghiệp bình quân, không bao gồm lương của từng cá nhân. Nhóm dưới {d.privacy_threshold} người được gộp/ẩn.</Notice>
    </Card>
  );
}

function ScenarioPanel({ period, units, recent, onDone }: { period: string; units: RefUnit[]; recent: Analytics["scenarios"]; onDone: () => void }) {
  const [unit, setUnit] = React.useState("");
  const [delta, setDelta] = React.useState("5");
  const [fte, setFte] = React.useState("1");
  const [res, setRes] = React.useState<Scenario | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const act = useAction(async (key: string) => api.post<Scenario>("/workforce-scenarios", { period, changes: [{ unit_id: unit, delta_headcount: Number(delta), fte_each: fte }] }, key));
  const run = async () => {
    setErr(null);
    if (!unit) return setErr("Chọn đơn vị");
    if (!/^-?\d+$/.test(delta) || Number(delta) === 0) return setErr("Số người thay đổi là số nguyên khác 0");
    const r = await act.run();
    if (r) { setRes(r.data); onDone(); }
  };
  const shown = res ?? (recent[0] ? { id: recent[0].id, name: recent[0].name, result: recent[0].result, assumptions: recent[0].assumptions } : null);
  return (
    <Card title="Mô phỏng định biên (Kịch bản)" icon={<Target className="h-5 w-5" aria-hidden />} subtitle="Kịch bản tách khỏi số thực tế; chi phí ước tính theo giả định ghi rõ">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="space-y-3">
          <Field label="Đơn vị" htmlFor="sc-unit" required error={err && !unit ? err : null}>
            <Select id="sc-unit" value={unit} onChange={(e) => setUnit(e.target.value)}>
              <option value="">Chọn đơn vị</option>
              {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Thêm/bớt (người)" htmlFor="sc-delta" required error={err && unit ? err : null}><Input id="sc-delta" inputMode="numeric" value={delta} onChange={(e) => setDelta(e.target.value)} /></Field>
            <Field label="FTE mỗi người" htmlFor="sc-fte"><Select id="sc-fte" value={fte} onChange={(e) => setFte(e.target.value)}><option value="1">1,0</option><option value="0.5">0,5</option></Select></Field>
          </div>
          <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={run} loading={act.pending}>Chạy mô phỏng</Button>
        </div>
        <div className="rounded-lg border border-success/25 bg-success-soft/40 p-3">
          {shown ? (
            <>
              <p className="mb-2 text-sm font-bold text-primary">Kết quả ước tính ({shown.name})</p>
              <dl className="divide-y divide-border text-sm">
                <div className="flex justify-between py-1.5"><dt>Headcount</dt><dd className="font-bold">{shown.result.scenario.headcount}</dd></div>
                <div className="flex justify-between py-1.5"><dt>FTE</dt><dd className="font-bold">{num(shown.result.scenario.fte)}</dd></div>
                <div className="flex justify-between py-1.5"><dt>Tổng chi phí NSDLĐ</dt><dd className="font-bold">{shown.result.scenario.employer_cost ? ty(shown.result.scenario.employer_cost) : <span className="text-muted">Đã ẩn / N/A</span>}</dd></div>
                <div className="flex justify-between py-1.5 text-success"><dt>Mức tăng chi phí ước tính</dt><dd className="font-bold">{shown.result.delta.employer_cost ? `${Number(shown.result.delta.employer_cost) >= 0 ? "+" : ""}${ty(shown.result.delta.employer_cost)}` : <span className="text-muted">Đã ẩn / N/A</span>}</dd></div>
              </dl>
              <p className="mt-2 text-xs font-semibold text-navy">Giả định</p>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">{shown.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
            </>
          ) : <EmptyState title="Chưa có kịch bản" description="Chọn đơn vị và số người để mô phỏng." />}
        </div>
      </div>
    </Card>
  );
}

interface Batch { id: string; file_name: string; status: string; total_rows: number; ok_rows: number; error_rows: number; errors: { row_no: number; field: string; message: string }[]; created_at: string }

/** Nhập số liệu chi phí lịch sử (tổng hợp) từ hệ thống cũ: xem trước → ghi (một phần nếu có lỗi) → sửa và thử lại đúng các dòng lỗi. */
function ImportPanel({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const list = useApi<Batch[]>("/labor-cost-imports");
  const [content, setContent] = React.useState("");
  const [name, setName] = React.useState("chi-phi-lich-su.csv");
  const [batch, setBatch] = React.useState<Batch | null>(null);
  const [retry, setRetry] = React.useState("");
  const preview = useAction(async (key: string) => api.post<Batch>("/labor-cost-imports", { file_name: name, content }, key));
  const commit = useAction(async (key: string, id: string) => api.post<Batch>(`/labor-cost-imports/${id}/commit`, {}, key));
  const retryAct = useAction(async (key: string, id: string, rows: Record<string, unknown>[]) => api.post<Batch>(`/labor-cost-imports/${id}/retry`, { rows }, key));
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setName(file.name);
    setContent(await file.text());
  };
  const prefillRetry = (b: Batch) => setRetry(["row_no,period,unit_code,population,gross,employer_contributions,other_costs,net", ...[...new Set(b.errors.map((e) => e.row_no))].map((n) => `${n},,*,,,,0,`)].join("\n"));
  const parseRetry = () => {
    const [head, ...lines] = retry.trim().split(/\r?\n/);
    const cols = head.split(",").map((c) => c.trim());
    return lines.filter((l) => l.trim()).map((l) => { const cells = l.split(","); const o: Record<string, unknown> = {}; cols.forEach((c, i) => { o[c] = c === "row_no" ? Number(cells[i]) : (cells[i] ?? "").trim(); }); return o; });
  };
  const current = batch ?? null;
  return (
    <Card title="Nhập chi phí nhân sự lịch sử" icon={<FileUp className="h-5 w-5" aria-hidden />} subtitle="Số tổng hợp từ hệ thống cũ cho các kỳ chưa có bảng lương trong hệ thống. Hai bước: xem trước, rồi ghi. Không nhập chồng kỳ đã có bảng lương.">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <Field label="Tệp CSV (UTF-8)" htmlFor="imp-file" hint="Cột: period,unit_code,population,gross,employer_contributions,other_costs,net · kỳ dạng YYYY-MM · số không dấu phân cách">
            <input id="imp-file" type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} className="block w-full text-sm" />
          </Field>
          <Field label="Hoặc dán nội dung" htmlFor="imp-text"><Textarea id="imp-text" rows={5} value={content} onChange={(e) => setContent(e.target.value)} placeholder={"period,unit_code,population,gross,employer_contributions,other_costs,net\n2026-05,*,117,2160000000,418000000,0,1945000000"} /></Field>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={async () => { const r = await preview.run(); if (r) { setBatch(r.data); list.reload(); } }} loading={preview.pending} disabledReason={!content.trim() ? "Chọn tệp hoặc dán nội dung" : null}>Xem trước</Button>
            <Button variant="primary" onClick={async () => { if (!current) return; const r = await commit.run(current.id); if (r) { setBatch(r.data); list.reload(); onDone(); toast.push({ tone: r.data.error_rows ? "warning" : "success", title: r.data.error_rows ? `Đã ghi ${r.data.ok_rows} dòng, còn ${r.data.error_rows} dòng lỗi` : `Đã ghi ${r.data.ok_rows} dòng` }); if (r.data.error_rows) prefillRetry(r.data); } }} loading={commit.pending} disabledReason={!current ? "Cần xem trước" : current.status !== "preview" ? "Lô đã ghi" : current.ok_rows === 0 ? "Không có dòng hợp lệ" : null}>Ghi các dòng hợp lệ</Button>
          </div>
        </div>
        <div className="space-y-3">
          {current ? (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge tone={current.status === "committed" ? "success" : current.status === "partial" ? "warning" : "info"}>{current.status === "preview" ? "Xem trước" : current.status === "partial" ? "Ghi một phần" : current.status === "committed" ? "Đã ghi" : current.status}</StatusBadge><span>{current.total_rows} dòng · {current.ok_rows} hợp lệ · <b className={current.error_rows ? "text-danger" : ""}>{current.error_rows} lỗi</b></span></div>
              {current.errors.length ? (
                <div className="max-h-48 overflow-auto rounded-md border border-border">
                  <table className="w-full text-xs"><caption className="sr-only">Dòng lỗi</caption><thead className="bg-table-head"><tr><th className="px-2 py-1.5 text-left">Dòng</th><th className="px-2 py-1.5 text-left">Cột</th><th className="px-2 py-1.5 text-left">Lỗi</th></tr></thead>
                    <tbody>{current.errors.map((e, i) => <tr key={i} className="border-t border-border"><td className="px-2 py-1.5">{e.row_no}</td><td className="px-2 py-1.5">{e.field}</td><td className="px-2 py-1.5">{e.message}</td></tr>)}</tbody></table>
                </div>
              ) : null}
              {current.status === "partial" ? (
                <>
                  <Field label="Sửa và thử lại đúng các dòng lỗi" htmlFor="imp-retry" hint="Giữ số dòng (row_no) của dòng lỗi; dòng đã ghi không được nhập lại"><Textarea id="imp-retry" rows={4} value={retry} onChange={(e) => setRetry(e.target.value)} /></Field>
                  <Button variant="primary" onClick={async () => { const r = await retryAct.run(current.id, parseRetry()); if (r) { setBatch(r.data); list.reload(); onDone(); } }} loading={retryAct.pending} disabledReason={!retry.trim() ? "Nhập dòng đã sửa" : null}>Thử lại phần lỗi</Button>
                </>
              ) : null}
            </>
          ) : (
            <div className="text-sm text-muted">
              <p className="font-semibold text-navy">Lô gần đây</p>
              <ul className="mt-1 space-y-1">{(list.data ?? []).slice(0, 5).map((b) => <li key={b.id}><button type="button" className="hover:text-primary hover:underline" onClick={() => { setBatch(b); if (b.status === "partial") prefillRetry(b); }}>{b.file_name}</button> · {b.ok_rows}/{b.total_rows} dòng · {dt(b.created_at)}</li>)}</ul>
              {!list.data?.length ? <p>Chưa có lô nhập.</p> : null}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
