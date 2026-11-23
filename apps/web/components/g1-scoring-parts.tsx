"use client";
/**
 * G1 · M08: bảng quy tắc điểm (phù hợp / tương tác) có thể sửa ở bản nháp, thêm quy tắc từ danh mục dữ kiện (không có thuộc tính nhạy cảm),
 * kết quả chạy thử một lead và bảng so sánh điểm. Kiểu dữ liệu bám response của apps/api/src/routes/modules/g1-scoring.ts.
 */
import * as React from "react";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import { Button, DataTable, EmptyState, Field, Input, KeyValue, Select, StatusBadge, type Column } from "@taki/design-system";
import { SOURCE_LABELS } from "@taki/contracts";
import { dmy, timeOf } from "@/lib/format";

export interface ScoreRuleV { key: string; label: string; category: "fit" | "engagement"; points: number; field: string; op: "eq" | "neq" | "in" | "present" | "gte" | "lte" | "contains"; value?: string | number | boolean | (string | number)[]; applies_to?: "b2b" | "b2c" | "both" }
export interface FactV { key: string; label: string; type: "enum" | "text" | "bool" | "number"; values?: string[] }
export interface ReasonV { key: string; label: string; category: "fit" | "engagement"; points: number; evidence: string }
export interface DryResultV {
  lead: { id: string; code: string; name: string | null; kind: string; status: string; status_label: string; product: string | null };
  stored: { score: number | null; version: number | null; scored_at: string | null };
  current: { score: number; fit: number; engagement: number; version: number } | null;
  proposed: { score: number; fit: number; engagement: number; version: number; reasons: ReasonV[]; missing: { field: string; label: string }[] } | null;
  delta: number | null;
}

const VALUE_LABELS: Record<string, string> = { b2b: "Doanh nghiệp", b2c: "Cá nhân", decision_maker: "Người quyết định", influencer: "Người ảnh hưởng", user: "Người sử dụng", true: "Có", false: "Không", ...SOURCE_LABELS };
const OP_LABELS: Record<ScoreRuleV["op"], string> = { present: "đã có dữ liệu", eq: "là", neq: "khác", in: "thuộc", gte: "từ", lte: "tối đa", contains: "chứa" };
export const APPLIES_LABELS: Record<string, string> = { b2b: "Lead doanh nghiệp", b2c: "Lead cá nhân", both: "Mọi lead" };

function valueText(v: ScoreRuleV["value"]): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map((x) => VALUE_LABELS[String(x)] ?? String(x)).join(", ");
  return VALUE_LABELS[String(v)] ?? String(v);
}

export function conditionText(r: ScoreRuleV, facts: FactV[]): string {
  const f = facts.find((x) => x.key === r.field)?.label ?? r.field;
  return r.op === "present" ? `${f} ${OP_LABELS.present}` : `${f} ${OP_LABELS[r.op]} ${valueText(r.value)}`;
}

/** Bảng quy tắc theo nhóm điểm; khi có kết quả chạy thử thì hiện điểm đạt / tối đa và bằng chứng hoặc dữ liệu thiếu. */
export function RuleTable({ rules, facts, result, editable, onChange, onRemove }: { rules: ScoreRuleV[]; facts: FactV[]; result: DryResultV | null; editable: boolean; onChange: (key: string, points: number) => void; onRemove: (key: string) => void }) {
  const reasons = new Map((result?.proposed?.reasons ?? []).map((r) => [r.key, r]));
  const missing = new Set((result?.proposed?.missing ?? []).map((m) => m.field));
  const cols: Column<ScoreRuleV>[] = [
    { key: "label", header: "Điều kiện", cell: (r) => <span className="block max-w-[260px]"><span className="block font-semibold text-navy">{r.label}</span><span className="block text-xs text-muted">{conditionText(r, facts)}</span></span> },
    { key: "applies", header: "Áp dụng cho", cell: (r) => <span className="text-sm text-muted">{APPLIES_LABELS[r.applies_to ?? "both"]}</span> },
    {
      key: "points",
      header: result ? "Đạt / Tối đa" : "Điểm",
      align: "right",
      cell: (r) =>
        editable ? (
          <span className="inline-flex items-center gap-2">
            <label className="sr-only" htmlFor={`g1-pts-${r.key}`}>Điểm của quy tắc {r.label}</label>
            <Input id={`g1-pts-${r.key}`} type="number" min={-60} max={60} className="h-9 w-20 text-right" value={r.points} onChange={(e) => onChange(r.key, Math.max(-60, Math.min(60, Math.round(Number(e.target.value) || 0))))} />
            <button type="button" aria-label={`Bỏ quy tắc ${r.label}`} onClick={() => onRemove(r.key)} className="rounded-md p-1.5 text-muted hover:bg-danger-soft hover:text-danger"><Trash2 className="h-4 w-4" /></button>
          </span>
        ) : result ? (
          <span className="font-semibold tabular-nums">{reasons.has(r.key) ? r.points : 0} / {r.points}</span>
        ) : (
          <span className="font-semibold tabular-nums">{r.points > 0 ? `+${r.points}` : r.points}</span>
        )
    },
    {
      key: "evidence",
      header: "Nguồn",
      cell: (r) => {
        if (!result?.proposed) return <span className="text-sm text-muted">{facts.find((f) => f.key === r.field)?.label ?? r.field}</span>;
        const hit = reasons.get(r.key);
        if (hit) return <span className="text-sm text-text">{hit.evidence}</span>;
        if (missing.has(r.field)) return <span className="text-sm text-warning">Còn thiếu: {facts.find((f) => f.key === r.field)?.label ?? r.field}</span>;
        return <span className="text-sm text-muted">Không đạt hoặc không áp dụng</span>;
      }
    }
  ];
  return (
    <DataTable
      caption="Quy tắc chấm điểm"
      columns={cols}
      rows={rules}
      rowKey={(r) => r.key}
      empty={<EmptyState title="Chưa có quy tắc trong nhóm này" />}
      mobileCard={(r) => (
        <div className="space-y-1 text-[15px]">
          <p className="font-semibold text-navy">{r.label}</p>
          <p className="text-sm text-muted">{conditionText(r, facts)} · {APPLIES_LABELS[r.applies_to ?? "both"]}</p>
          {editable ? (
            <span className="flex items-center gap-2">
              <label className="text-sm text-muted" htmlFor={`g1-pts-m-${r.key}`}>Điểm</label>
              <Input id={`g1-pts-m-${r.key}`} type="number" min={-60} max={60} className="h-11 w-24" value={r.points} onChange={(e) => onChange(r.key, Math.max(-60, Math.min(60, Math.round(Number(e.target.value) || 0))))} />
              <Button size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4" />} onClick={() => onRemove(r.key)}>Bỏ</Button>
            </span>
          ) : (
            <p className="text-sm font-semibold tabular-nums">{result ? `${reasons.has(r.key) ? r.points : 0} / ${r.points}` : r.points}</p>
          )}
        </div>
      )}
    />
  );
}

/** Thêm quy tắc mới vào bản nháp: chỉ chọn dữ kiện trong danh mục được phép (máy chủ chặn thuộc tính nhạy cảm). */
export function AddRuleForm({ facts, existingKeys, onAdd }: { facts: FactV[]; existingKeys: string[]; onAdd: (r: ScoreRuleV) => void }) {
  const [label, setLabel] = React.useState("");
  const [category, setCategory] = React.useState<"fit" | "engagement">("fit");
  const [field, setField] = React.useState(facts[0]?.key ?? "");
  const [op, setOp] = React.useState<ScoreRuleV["op"]>("present");
  const [value, setValue] = React.useState("");
  const [multi, setMulti] = React.useState<string[]>([]);
  const [points, setPoints] = React.useState("");
  const [applies, setApplies] = React.useState<"both" | "b2b" | "b2c">("both");
  const fact = facts.find((f) => f.key === field);
  const ops: ScoreRuleV["op"][] = fact?.type === "number" ? ["gte", "lte", "eq"] : fact?.type === "bool" ? ["eq"] : fact?.type === "enum" ? ["in", "eq", "neq", "present"] : ["present", "contains", "eq"];
  React.useEffect(() => {
    if (!ops.includes(op)) setOp(ops[0]);
    setValue("");
    setMulti([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field]);
  const pts = Number(points);
  const builtValue: ScoreRuleV["value"] | undefined = op === "present" ? undefined : op === "in" ? multi : fact?.type === "number" ? Number(value) : fact?.type === "bool" ? value === "true" : value;
  const valueOk = op === "present" || (op === "in" ? multi.length > 0 : value.trim() !== "" && (fact?.type !== "number" || Number.isFinite(Number(value))));
  const reason = label.trim().length < 2 ? "Nhập tên quy tắc" : !field ? "Chọn dữ kiện" : !valueOk ? "Nhập giá trị so sánh" : !points.trim() || !Number.isInteger(pts) || pts < -60 || pts > 60 ? "Điểm là số nguyên từ -60 đến 60" : null;
  const add = () => {
    let n = existingKeys.length + 1;
    while (existingKeys.includes(`custom_${n}`)) n++;
    onAdd({ key: `custom_${n}`, label: label.trim(), category, points: pts, field, op, ...(builtValue === undefined ? {} : { value: builtValue }), applies_to: applies });
    setLabel("");
    setPoints("");
    setValue("");
    setMulti([]);
  };
  return (
    <div className="rounded-lg border border-dashed border-border-strong p-4">
      <p className="mb-3 text-sm font-semibold text-navy">Thêm quy tắc vào bản nháp</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Field label="Tên quy tắc" htmlFor="g1-new-label"><Input id="g1-new-label" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        <Field label="Nhóm điểm" htmlFor="g1-new-cat">
          <Select id="g1-new-cat" value={category} onChange={(e) => setCategory(e.target.value as "fit" | "engagement")}>
            <option value="fit">Phù hợp</option>
            <option value="engagement">Tương tác</option>
          </Select>
        </Field>
        <Field label="Áp dụng cho" htmlFor="g1-new-applies">
          <Select id="g1-new-applies" value={applies} onChange={(e) => setApplies(e.target.value as "both" | "b2b" | "b2c")}>
            {Object.entries(APPLIES_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Dữ kiện" htmlFor="g1-new-field" hint="Danh mục dữ kiện được phép; không có thuộc tính nhạy cảm">
          <Select id="g1-new-field" value={field} onChange={(e) => setField(e.target.value)}>
            {facts.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </Select>
        </Field>
        <Field label="Phép so sánh" htmlFor="g1-new-op">
          <Select id="g1-new-op" value={op} onChange={(e) => setOp(e.target.value as ScoreRuleV["op"])}>
            {ops.map((o) => <option key={o} value={o}>{OP_LABELS[o]}</option>)}
          </Select>
        </Field>
        <Field label="Điểm" htmlFor="g1-new-points"><Input id="g1-new-points" type="number" min={-60} max={60} value={points} onChange={(e) => setPoints(e.target.value)} /></Field>
      </div>
      {op !== "present" ? (
        <div className="mt-3">
          {op === "in" && fact?.values ? (
            <fieldset>
              <legend className="mb-1 text-sm font-semibold text-navy">Giá trị</legend>
              <div className="flex flex-wrap gap-3">
                {fact.values.map((v) => (
                  <label key={v} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" className="h-4 w-4 accent-[var(--color-primary)]" checked={multi.includes(v)} onChange={() => setMulti((m) => (m.includes(v) ? m.filter((x) => x !== v) : [...m, v]))} />
                    {VALUE_LABELS[v] ?? v}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : fact?.type === "bool" ? (
            <Field label="Giá trị" htmlFor="g1-new-value">
              <Select id="g1-new-value" value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="">Chọn</option>
                <option value="true">Có</option>
                <option value="false">Không</option>
              </Select>
            </Field>
          ) : fact?.type === "enum" && fact.values ? (
            <Field label="Giá trị" htmlFor="g1-new-value">
              <Select id="g1-new-value" value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="">Chọn</option>
                {fact.values.map((v) => <option key={v} value={v}>{VALUE_LABELS[v] ?? v}</option>)}
              </Select>
            </Field>
          ) : (
            <Field label="Giá trị" htmlFor="g1-new-value"><Input id="g1-new-value" type={fact?.type === "number" ? "number" : "text"} value={value} onChange={(e) => setValue(e.target.value)} /></Field>
          )}
        </div>
      ) : null}
      <div className="mt-3 flex justify-end">
        <Button size="sm" icon={<Plus className="h-4 w-4" />} disabledReason={reason} onClick={add}>Thêm quy tắc</Button>
      </div>
    </div>
  );
}

/** Kết quả chạy thử một lead: điểm lớn, tách phù hợp/tương tác, phiên bản, dữ liệu thiếu, ý nghĩa. */
export function DryRunSummary({ r, versionLabel, max }: { r: DryResultV; versionLabel: string; max: number }) {
  const p = r.proposed;
  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div>
        {p ? (
          <>
            <p className="text-[48px] font-extrabold leading-none text-primary tabular-nums md:text-[56px]">{p.score} <span className="text-[32px] md:text-[40px]">/ {max}</span></p>
            <p className="mt-2 text-[15px] text-muted">{p.fit} phù hợp + {p.engagement} tương tác</p>
          </>
        ) : (
          <p className="text-sm text-muted">Lead thiếu liên hệ hợp lệ: chưa chấm điểm cho tới khi bổ sung.</p>
        )}
        <p className="mt-3 text-sm">
          <Link href={`/leads/${r.lead.id}`} className="font-semibold text-primary hover:underline">{r.lead.code}</Link>
          <span className="text-muted"> · {r.lead.name ?? "Chưa có tên"} · {r.lead.status_label}{r.lead.product ? ` · ${r.lead.product}` : ""}</span>
        </p>
      </div>
      <KeyValue
        items={[
          { label: "Phiên bản quy tắc", value: versionLabel },
          { label: "Điểm đang lưu", value: r.stored.score === null ? "Chưa chấm" : `${r.stored.score}${r.stored.version ? ` (phiên bản ${r.stored.version}${r.stored.scored_at ? `, ${timeOf(r.stored.scored_at)} ${dmy(r.stored.scored_at)}` : ""})` : ""}` },
          { label: "Dữ liệu còn thiếu", value: p?.missing.length ? p.missing.map((m) => m.label).join(", ") : "Không thiếu dữ liệu cho các quy tắc áp dụng" },
          { label: "Ý nghĩa", value: "Ưu tiên xử lý, không phải xác suất mua" }
        ]}
      />
    </div>
  );
}

export function CompareTable({ rows, selected, onSelect }: { rows: DryResultV[]; selected: string; onSelect: (id: string) => void }) {
  const cols: Column<DryResultV>[] = [
    { key: "lead", header: "Lead", cell: (r) => <button type="button" onClick={() => onSelect(r.lead.id)} className={`text-left ${r.lead.id === selected ? "font-bold text-primary" : "font-semibold text-navy"} hover:underline`}><span className="font-mono">{r.lead.code}</span> · {r.lead.name ?? "Chưa có tên"}</button> },
    { key: "stored", header: "Đang lưu", align: "right", cell: (r) => (r.stored.score === null ? <span className="text-muted">Chưa chấm</span> : `${r.stored.score}${r.stored.version ? ` · v${r.stored.version}` : ""}`) },
    { key: "current", header: "Hiện hành", align: "right", cell: (r) => (r.current ? r.current.score : <span className="text-muted">Chưa chấm</span>) },
    { key: "proposed", header: "Đề xuất", align: "right", cell: (r) => (r.proposed ? <span className="font-semibold">{r.proposed.score}</span> : <span className="text-muted">Chưa chấm</span>) },
    { key: "delta", header: "Chênh lệch", align: "right", cell: (r) => (r.delta === null ? <span className="text-muted">Không áp dụng</span> : <StatusBadge tone={r.delta > 0 ? "success" : r.delta < 0 ? "warning" : "neutral"} icon={false}>{r.delta > 0 ? `Tăng ${r.delta}` : r.delta < 0 ? `Giảm ${-r.delta}` : "Không đổi"}</StatusBadge>) }
  ];
  return (
    <DataTable
      caption="So sánh điểm đang lưu, hiện hành và đề xuất"
      columns={cols}
      rows={rows}
      rowKey={(r) => r.lead.id}
      dense
      empty={<EmptyState title="Chưa có lead mẫu trong phạm vi của bạn" />}
      mobileCard={(r) => (
        <div className="space-y-1 text-[15px]">
          <button type="button" onClick={() => onSelect(r.lead.id)} className="text-left font-semibold text-navy"><span className="font-mono">{r.lead.code}</span> · {r.lead.name ?? "Chưa có tên"}</button>
          <p className="text-sm text-muted">Đang lưu {r.stored.score ?? "chưa chấm"} · hiện hành {r.current?.score ?? "chưa chấm"} · đề xuất {r.proposed?.score ?? "chưa chấm"}</p>
        </div>
      )}
    />
  );
}
