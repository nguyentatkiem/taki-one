/**
 * Kiểm định câu trả lời (T55): mọi số liệu viện dẫn phải tồn tại trong kết quả tool đọc với cùng giá trị,
 * mọi nguồn phải có trong danh sách nguồn tool trả về, giả thuyết phải có nguồn và nhãn,
 * bản nháp hành động không được ở trạng thái đã thực thi, không có câu cam kết doanh thu.
 */
import type { AssistantAnswer, MetricRef, SourceRef, ValidationResult } from "./types";
import { DEMO_MODE_LABEL } from "./types";
import { containsCommitment } from "./text";

export interface Evidence {
  metrics: MetricRef[];
  sources: SourceRef[];
}

export function collectEvidence(outputs: { output: { metrics?: MetricRef[]; sources?: SourceRef[] } | null }[]): Evidence {
  const metrics: MetricRef[] = [];
  const sources: SourceRef[] = [];
  const seen = new Set<string>();
  for (const o of outputs) {
    if (!o.output) continue;
    for (const m of o.output.metrics ?? []) metrics.push(m);
    for (const s of o.output.sources ?? []) {
      if (seen.has(s.ref)) continue;
      seen.add(s.ref);
      sources.push(s);
    }
  }
  return { metrics, sources };
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (typeof a === "number" || typeof b === "number") return Math.abs(Number(a) - Number(b)) < 1e-9;
  return String(a) === String(b);
}

export function validateAnswer(answer: AssistantAnswer, ev: Evidence): ValidationResult {
  const errors: string[] = [];
  const srcRefs = new Set(ev.sources.map((s) => s.ref));
  const metricIdx = new Map(ev.metrics.map((m) => [`${m.key}@${m.scope}`, m]));
  const needMetric = (key: string, scope: string, value: unknown, where: string) => {
    const m = metricIdx.get(`${key}@${scope}`);
    if (!m) errors.push(`${where}: số liệu "${key}" (${scope}) không có trong kết quả tool`);
    else if (!sameValue(m.value, value)) errors.push(`${where}: giá trị "${key}" (${scope}) khác với dữ liệu nguồn`);
  };
  const needSource = (ref: string, where: string) => {
    if (!srcRefs.has(ref)) errors.push(`${where}: nguồn "${ref}" không có trong kết quả tool`);
  };

  if (answer.mode_label !== DEMO_MODE_LABEL) errors.push("Thiếu nhãn chế độ trợ lý");
  for (const m of answer.metric_refs) needMetric(m.key, m.scope, m.value, "metric_refs");
  for (const k of answer.kpis) {
    needMetric(k.metric_key, k.scope, k.value, `KPI ${k.label}`);
    if (k.previous_scope) needMetric(k.metric_key, k.previous_scope, k.previous, `KPI ${k.label} kỳ trước`);
    needSource(k.source_ref, `KPI ${k.label}`);
  }
  for (const c of answer.citations) needSource(c.ref, "Trích dẫn");
  for (const f of answer.facts) {
    if (!f.source_refs.length) errors.push(`Dữ kiện thiếu nguồn: "${f.text.slice(0, 60)}"`);
    f.source_refs.forEach((r) => needSource(r, "Dữ kiện"));
  }
  for (const h of answer.hypotheses) {
    if (h.label !== "gia_thuyet") errors.push("Giả thuyết phải gắn nhãn giả thuyết");
    if (!h.source_refs.length) errors.push(`Giả thuyết thiếu nguồn: "${h.text.slice(0, 60)}"`);
    h.source_refs.forEach((r) => needSource(r, "Giả thuyết"));
  }
  if (answer.hypotheses.length && !answer.hypothesis) errors.push("Câu trả lời có giả thuyết nhưng không gắn cờ giả thuyết");
  for (const a of answer.actions) a.source_refs.forEach((r) => needSource(r, "Hành động"));
  if (answer.series) needSource(answer.series.source_ref, "Biểu đồ");
  if (answer.table) needSource(answer.table.source_ref, "Bảng");
  if (answer.kind === "analysis" && answer.citations.length === 0) errors.push("Phân tích phải có ít nhất một nguồn");
  if (answer.action_draft) {
    const d = answer.action_draft as unknown as { status?: string; executed?: unknown };
    if (d.status !== "draft_not_executed" || d.executed !== false) errors.push("Bản nháp hành động không được ở trạng thái đã thực thi");
  }
  const texts = [answer.title, answer.summary, ...answer.facts.map((f) => f.text), ...answer.hypotheses.map((h) => h.text), ...answer.actions.map((a) => `${a.title} ${a.impact_vi}`)];
  if (texts.some((t) => containsCommitment(t))) errors.push("Câu trả lời chứa câu cam kết doanh thu hoặc thu nhập");
  return { ok: errors.length === 0, errors };
}
