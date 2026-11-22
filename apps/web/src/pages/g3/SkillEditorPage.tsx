import { CAPABILITIES, SKILL_TYPES, STATUS_LABELS } from '@tva/contracts';
import {
  Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, cx, EmptyState, ErrorState, Field, formatDateTime, formatDuration, formatMoney, Input, LoadingState, MobileActionBar, NotImplemented, PageHeader, Select, StatusBadge, Textarea, useToast,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Copy, FlaskConical, GitBranchPlus, Plus, Rocket, Save, Trash2, Wand2, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, ApiError, errorText, useApi } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { CAPABILITY_LABELS, JsonField, SKILL_TYPE_LABELS, SkillTypeBadge, Stepper, StringList, useBackoffInterval, useCrumbLink } from './_shared';

const STEPS = ['Nguồn mẫu', 'Mục tiêu', 'Hợp đồng vào ra', 'Bước và quy tắc', 'Mẫu kiểm thử', 'Phát hành'];
const CHECK_TYPES = [
  { value: 'required_keys', label: 'Có đủ trường' },
  { value: 'contains', label: 'Chứa chuỗi' },
  { value: 'not_contains', label: 'Không chứa chuỗi' },
  { value: 'regex', label: 'Khớp regex' },
  { value: 'max_length', label: 'Độ dài tối đa' },
  { value: 'min_items', label: 'Số phần tử tối thiểu' },
];

type Check = { type: string; path?: string; value?: any };
type TestCase = { id: string; name: string; required: boolean; input: Record<string, unknown>; expected?: Record<string, unknown> | null; fixture_output?: Record<string, unknown> | null; checks: Check[] };
type Draft = {
  name: string;
  type: string;
  description: string;
  source_type: 'text' | 'url' | 'document';
  source_content: string;
  sources: { type: string; ref: string; note?: string }[];
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  instructions: string;
  decision_rules: { when: string; then: string; stop?: boolean }[];
  required_capabilities: string[];
  quality_rubric: { criteria: { key: string; label: string; weight: number }[]; blocking: string[]; pass_threshold: number };
  test_cases: TestCase[];
};

const EMPTY: Draft = {
  name: '', type: 'script', description: '', source_type: 'text', source_content: '', sources: [],
  input_schema: { type: 'object', properties: { topic: { type: 'string' }, audience: { type: 'string' } }, required: ['topic'] },
  output_schema: { type: 'object', properties: { hook: { type: 'string' }, script: { type: 'string' }, cta: { type: 'string' } }, required: ['hook', 'script'] },
  instructions: '', decision_rules: [], required_capabilities: ['generate_text'],
  quality_rubric: { criteria: [{ key: 'brief_fit', label: 'Đúng brief', weight: 2 }], blocking: [], pass_threshold: 70 },
  test_cases: [],
};

function fromVersion(v: any): Draft {
  return {
    name: v.skill_name, type: v.skill_type, description: v.skill_description ?? '', source_type: 'text', source_content: '', sources: v.sources ?? [],
    input_schema: v.input_schema ?? {}, output_schema: v.output_schema ?? {}, instructions: v.instructions ?? '', decision_rules: v.decision_rules ?? [],
    required_capabilities: v.required_capabilities ?? [], quality_rubric: { criteria: [], blocking: [], pass_threshold: 70, ...(v.quality_rubric ?? {}) }, test_cases: v.test_cases ?? [],
  };
}

function payload(d: Draft) {
  return {
    input_schema: d.input_schema, output_schema: d.output_schema, instructions: d.instructions, decision_rules: d.decision_rules.filter((r) => r.when.trim() || r.then.trim()),
    required_capabilities: d.required_capabilities, quality_rubric: d.quality_rubric, test_cases: d.test_cases, sources: d.sources,
  };
}

/* ---------------- Các bước ---------------- */
function SourceStep({ d, set, readOnly }: { d: Draft; set: (p: Partial<Draft>) => void; readOnly: boolean }) {
  const toast = useToast();
  const deny = useDenyReason();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const extract = async () => {
    setBusy(true);
    setNote(null);
    try {
      const userDraft = { name: d.name || undefined, type: d.type || undefined, description: d.description || undefined, instructions: d.instructions || undefined };
      const r = await api.post<any>('/skills/extract', { source_type: d.source_type, content: d.source_content, url: d.source_type === 'url' ? d.source_content : undefined, goal: d.description || undefined, draft: userDraft });
      const x = r.draft ?? {};
      set({
        name: x.name ?? d.name, type: SKILL_TYPES.includes(x.type) ? x.type : d.type, description: x.description ?? d.description, instructions: x.instructions ?? d.instructions,
        decision_rules: Array.isArray(x.decision_rules) ? x.decision_rules : d.decision_rules,
        input_schema: x.input_schema && typeof x.input_schema === 'object' ? x.input_schema : d.input_schema,
        output_schema: x.output_schema && typeof x.output_schema === 'object' ? x.output_schema : d.output_schema,
        sources: [...d.sources, { type: d.source_type, ref: d.source_content.slice(0, 200), note: 'Đã bóc tách' }],
      });
      setNote(r.note);
      toast({ tone: 'success', title: 'Đã bóc tách thành bản nháp', body: 'Kiểm tra và chỉnh lại toàn bộ trước khi lưu.' });
    } catch (e) {
      toast({ tone: 'error', title: 'Bóc tách chưa thành công', body: `${errorText(e)}` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-4">
      <p className="text-[13px] text-muted">Dán văn bản quy trình, chọn tài liệu trong kho hoặc nhập thủ công. AI chỉ tạo bản nháp; bạn có thể chỉnh toàn bộ ở các bước sau. Nội dung đã chỉnh luôn được giữ khi bóc tách lỗi.</p>
      <Field label="Loại nguồn" htmlFor="src-type">
        <Select id="src-type" value={d.source_type} disabled={readOnly} onChange={(e) => set({ source_type: e.target.value as Draft['source_type'] })} options={[{ value: 'text', label: 'Văn bản' }, { value: 'url', label: 'URL' }, { value: 'document', label: 'Tài liệu trong kho' }]} />
      </Field>
      {d.source_type === 'document' ? (
        <NotImplemented reason="Chọn tài liệu trực tiếp từ Kho tài nguyên sẽ có khi kho được nối với trình soạn; hiện có thể dán nội dung tài liệu dạng văn bản." />
      ) : d.source_type === 'url' ? (
        <NotImplemented reason="Máy chủ không tự tải URL tuỳ ý (tránh truy cập địa chỉ nội bộ). Hãy mở trang và dán phần nội dung cần dùng vào ô Văn bản." />
      ) : (
        <Field label="Nội dung nguồn" htmlFor="src-content" hint={`${d.source_content.length} ký tự (tối thiểu 30 để bóc tách)`}>
          <Textarea id="src-content" rows={8} value={d.source_content} readOnly={readOnly} onChange={(e) => set({ source_content: e.target.value })} placeholder="Ví dụ: quy trình viết kịch bản bán hàng của đội…" />
        </Field>
      )}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <Button icon={<Wand2 className="size-4" />} loading={busy} onClick={extract} disabledReason={deny('drafts.create', d.source_type !== 'text' ? 'Chọn nguồn Văn bản để bóc tách' : d.source_content.trim().length < 30 ? 'Nội dung nguồn cần ít nhất 30 ký tự' : null)}>AI bóc tách thành bản nháp</Button>
          {note && <Badge tone="warning">{note}</Badge>}
        </div>
      )}
      {d.sources.length > 0 && (
        <div>
          <p className="mb-1 text-[13px] font-medium">Nguồn đã dùng</p>
          <ul className="space-y-1 text-[13px] text-muted">{d.sources.map((s, i) => <li key={i}>• {s.type}: {s.ref}{s.note ? ` (${s.note})` : ''}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function GoalStep({ d, set, readOnly, errors }: { d: Draft; set: (p: Partial<Draft>) => void; readOnly: boolean; errors: Record<string, string> }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Tên skill" required htmlFor="sk-name" error={errors.name}>
        <Input id="sk-name" value={d.name} readOnly={readOnly} invalid={!!errors.name} onChange={(e) => set({ name: e.target.value })} maxLength={100} />
      </Field>
      <Field label="Loại" required htmlFor="sk-type" error={errors.type}>
        <Select id="sk-type" value={d.type} disabled={readOnly} onChange={(e) => set({ type: e.target.value })} options={SKILL_TYPES.map((t) => ({ value: t, label: SKILL_TYPE_LABELS[t] }))} />
      </Field>
      <Field label="Mục tiêu và mô tả" htmlFor="sk-desc" className="md:col-span-2" error={errors.description}>
        <Textarea id="sk-desc" value={d.description} readOnly={readOnly} onChange={(e) => set({ description: e.target.value })} placeholder="Skill giải quyết việc gì, cho ai, đầu ra dùng ở bước nào" />
      </Field>
      <fieldset className="md:col-span-2">
        <legend className="mb-2 text-[13px] font-medium">Chức năng cần có (capability)</legend>
        <div className="flex flex-wrap gap-3">
          {CAPABILITIES.map((c) => (
            <Checkbox key={c} label={CAPABILITY_LABELS[c] ?? c} checked={d.required_capabilities.includes(c)} disabled={readOnly} onChange={(e) => set({ required_capabilities: e.target.checked ? [...d.required_capabilities, c] : d.required_capabilities.filter((x) => x !== c) })} />
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function ContractStep({ d, set, readOnly, onJsonError }: { d: Draft; set: (p: Partial<Draft>) => void; readOnly: boolean; onJsonError: (k: string, m: string | null) => void }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Field label="Hợp đồng đầu vào (input_schema, JSON Schema)" htmlFor="in-schema">
        <JsonField id="in-schema" value={d.input_schema} readOnly={readOnly} rows={14} onChange={(v) => set({ input_schema: v as any })} invalidMessage={(m) => onJsonError('input_schema', m)} />
      </Field>
      <Field label="Hợp đồng đầu ra (output_schema, JSON Schema)" htmlFor="out-schema">
        <JsonField id="out-schema" value={d.output_schema} readOnly={readOnly} rows={14} onChange={(v) => set({ output_schema: v as any })} invalidMessage={(m) => onJsonError('output_schema', m)} />
      </Field>
      <p className="text-[12px] text-muted lg:col-span-2">Hỗ trợ tập con JSON Schema: type, properties, required, items, enum, minLength, maxLength, minItems, maxItems, minimum, maximum. Schema được kiểm tra tương thích khi gắn vào workflow.</p>
    </div>
  );
}

function RulesStep({ d, set, readOnly, errors }: { d: Draft; set: (p: Partial<Draft>) => void; readOnly: boolean; errors: Record<string, string> }) {
  const r = d.quality_rubric;
  return (
    <div className="grid gap-5">
      <Field label="Chỉ dẫn" required htmlFor="sk-ins" error={errors.instructions}>
        <Textarea id="sk-ins" rows={8} value={d.instructions} readOnly={readOnly} onChange={(e) => set({ instructions: e.target.value })} placeholder="Từng bước skill phải làm, giọng văn, điều kiện dừng…" />
      </Field>
      <div>
        <p className="mb-2 text-[13px] font-medium">Nhánh điều kiện và điều kiện dừng</p>
        <div className="flex flex-col gap-2">
          {d.decision_rules.map((rule, i) => (
            <div key={i} className="grid gap-2 rounded-input border border-line p-3 md:grid-cols-[1fr_1fr_auto_auto] md:items-center">
              <Input aria-label="Khi" placeholder="Khi…" value={rule.when} readOnly={readOnly} onChange={(e) => set({ decision_rules: d.decision_rules.map((x, j) => (j === i ? { ...x, when: e.target.value } : x)) })} />
              <Input aria-label="Thì" placeholder="Thì…" value={rule.then} readOnly={readOnly} onChange={(e) => set({ decision_rules: d.decision_rules.map((x, j) => (j === i ? { ...x, then: e.target.value } : x)) })} />
              <Checkbox label="Dừng" checked={!!rule.stop} disabled={readOnly} onChange={(e) => set({ decision_rules: d.decision_rules.map((x, j) => (j === i ? { ...x, stop: e.target.checked } : x)) })} />
              {!readOnly && <Button size="sm" variant="ghost" aria-label="Xoá quy tắc" icon={<Trash2 className="size-4" />} onClick={() => set({ decision_rules: d.decision_rules.filter((_, j) => j !== i) })} />}
            </div>
          ))}
          {!readOnly && <Button size="sm" className="self-start" icon={<Plus className="size-4" />} onClick={() => set({ decision_rules: [...d.decision_rules, { when: '', then: '' }] })}>Thêm quy tắc</Button>}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-2 text-[13px] font-medium">Rubric chất lượng (tiêu chí, trọng số)</p>
          <div className="flex flex-col gap-2">
            {r.criteria.map((c, i) => (
              <div key={i} className="grid grid-cols-[1fr_2fr_80px_auto] items-center gap-2">
                <Input aria-label="Khoá" value={c.key} readOnly={readOnly} onChange={(e) => set({ quality_rubric: { ...r, criteria: r.criteria.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) } })} />
                <Input aria-label="Nhãn" value={c.label} readOnly={readOnly} onChange={(e) => set({ quality_rubric: { ...r, criteria: r.criteria.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) } })} />
                <Input aria-label="Trọng số" type="number" min={0} max={100} value={c.weight} readOnly={readOnly} onChange={(e) => set({ quality_rubric: { ...r, criteria: r.criteria.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)) } })} />
                {!readOnly && <Button size="sm" variant="ghost" aria-label="Xoá tiêu chí" icon={<Trash2 className="size-4" />} onClick={() => set({ quality_rubric: { ...r, criteria: r.criteria.filter((_, j) => j !== i) } })} />}
              </div>
            ))}
            {!readOnly && <Button size="sm" className="self-start" icon={<Plus className="size-4" />} onClick={() => set({ quality_rubric: { ...r, criteria: [...r.criteria, { key: `tieu_chi_${r.criteria.length + 1}`, label: '', weight: 1 }] } })}>Thêm tiêu chí</Button>}
          </div>
          <Field label="Ngưỡng đạt (0 đến 100)" htmlFor="thr" className="mt-3 max-w-[200px]">
            <Input id="thr" type="number" min={0} max={100} value={r.pass_threshold} readOnly={readOnly} onChange={(e) => set({ quality_rubric: { ...r, pass_threshold: Number(e.target.value) } })} />
          </Field>
        </div>
        <div>
          <p className="mb-2 text-[13px] font-medium">Lỗi chặn (gặp là không đạt)</p>
          <StringList value={r.blocking} readOnly={readOnly} placeholder="Ví dụ: có số liệu không nguồn" onChange={(v) => set({ quality_rubric: { ...r, blocking: v } })} />
          <p className="mt-2 text-[12px] text-muted">Rubric AI chỉ hỗ trợ đánh giá. Điều kiện máy kiểm tra được (schema, trường bắt buộc, chuỗi cấm) luôn kiểm tra xác định.</p>
        </div>
      </div>
    </div>
  );
}

function TestsStep({ d, set, readOnly, onJsonError }: { d: Draft; set: (p: Partial<Draft>) => void; readOnly: boolean; onJsonError: (k: string, m: string | null) => void }) {
  const upd = (i: number, p: Partial<TestCase>) => set({ test_cases: d.test_cases.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] text-muted">Mỗi mẫu có đầu vào, đầu ra mong đợi hoặc kiểm tra. "Đầu ra cố định" cho phép kiểm tra hợp đồng mà không gọi nhà cung cấp (không tốn phí). Mẫu bắt buộc phải đạt hết mới được phát hành.</p>
      {!d.test_cases.length && <EmptyState title="Chưa có mẫu kiểm thử" description="Thêm ít nhất một mẫu để chạy kiểm thử." />}
      {d.test_cases.map((t, i) => (
        <Card key={i} className="p-4">
          <div className="grid gap-3 md:grid-cols-[120px_1fr_auto_auto] md:items-end">
            <Field label="Mã" htmlFor={`tc-id-${i}`}><Input id={`tc-id-${i}`} value={t.id} readOnly={readOnly} onChange={(e) => upd(i, { id: e.target.value })} /></Field>
            <Field label="Tên mẫu" htmlFor={`tc-name-${i}`}><Input id={`tc-name-${i}`} value={t.name} readOnly={readOnly} onChange={(e) => upd(i, { name: e.target.value })} /></Field>
            <Checkbox label="Bắt buộc" checked={t.required !== false} disabled={readOnly} onChange={(e) => upd(i, { required: e.target.checked })} className="pb-2" />
            {!readOnly && <Button variant="danger" size="sm" icon={<Trash2 className="size-4" />} onClick={() => set({ test_cases: d.test_cases.filter((_, j) => j !== i) })}>Xoá</Button>}
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-3">
            <Field label="Đầu vào (JSON)" htmlFor={`tc-in-${i}`}><JsonField id={`tc-in-${i}`} rows={6} value={t.input} readOnly={readOnly} onChange={(v) => upd(i, { input: v as any })} invalidMessage={(m) => onJsonError(`tc${i}.input`, m)} /></Field>
            <Field label="Đầu ra mong đợi (JSON, tuỳ chọn)" htmlFor={`tc-exp-${i}`}><JsonField id={`tc-exp-${i}`} rows={6} value={t.expected ?? {}} readOnly={readOnly} onChange={(v) => upd(i, { expected: v && Object.keys(v as object).length ? (v as any) : null })} invalidMessage={(m) => onJsonError(`tc${i}.expected`, m)} /></Field>
            <Field label="Đầu ra cố định (JSON, tuỳ chọn)" htmlFor={`tc-fx-${i}`}><JsonField id={`tc-fx-${i}`} rows={6} value={t.fixture_output ?? {}} readOnly={readOnly} onChange={(v) => upd(i, { fixture_output: v && Object.keys(v as object).length ? (v as any) : null })} invalidMessage={(m) => onJsonError(`tc${i}.fixture`, m)} /></Field>
          </div>
          <div className="mt-3">
            <p className="mb-1.5 text-[13px] font-medium">Kiểm tra xác định</p>
            {(t.checks ?? []).map((c, k) => (
              <div key={k} className="mb-2 grid gap-2 md:grid-cols-[200px_1fr_1fr_auto]">
                <Select aria-label="Loại kiểm tra" value={c.type} disabled={readOnly} options={CHECK_TYPES} onChange={(e) => upd(i, { checks: t.checks.map((x, j) => (j === k ? { ...x, type: e.target.value } : x)) })} />
                <Input aria-label="Đường dẫn" placeholder="Đường dẫn (vd: cta)" value={c.path ?? ''} readOnly={readOnly} onChange={(e) => upd(i, { checks: t.checks.map((x, j) => (j === k ? { ...x, path: e.target.value || undefined } : x)) })} />
                <Input aria-label="Giá trị" placeholder="Giá trị" value={Array.isArray(c.value) ? c.value.join(',') : c.value ?? ''} readOnly={readOnly} onChange={(e) => upd(i, { checks: t.checks.map((x, j) => (j === k ? { ...x, value: c.type === 'required_keys' ? e.target.value.split(',').map((s) => s.trim()).filter(Boolean) : ['max_length', 'min_items'].includes(c.type) ? Number(e.target.value) : e.target.value } : x)) })} />
                {!readOnly && <Button size="sm" variant="ghost" aria-label="Xoá kiểm tra" icon={<Trash2 className="size-4" />} onClick={() => upd(i, { checks: t.checks.filter((_, j) => j !== k) })} />}
              </div>
            ))}
            {!readOnly && <Button size="sm" icon={<Plus className="size-4" />} onClick={() => upd(i, { checks: [...(t.checks ?? []), { type: 'contains', path: '', value: '' }] })}>Thêm kiểm tra</Button>}
          </div>
        </Card>
      ))}
      {!readOnly && <Button className="self-start" icon={<Plus className="size-4" />} onClick={() => set({ test_cases: [...d.test_cases, { id: `tc${d.test_cases.length + 1}`, name: `Mẫu ${d.test_cases.length + 1}`, required: true, input: { topic: '' }, expected: null, fixture_output: null, checks: [] }] })}>Thêm mẫu kiểm thử</Button>}
    </div>
  );
}

function TestResults({ run }: { run: any }) {
  if (!run) return null;
  const s = run.summary;
  const running = ['queued', 'running'].includes(run.status);
  return (
    <div className="rounded-card border border-line">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        {running ? <FlaskConical className="size-5 animate-pulse text-primary" /> : run.status === 'passed' ? <CheckCircle2 className="size-5 text-success" /> : <XCircle className="size-5 text-danger" />}
        <p className="font-semibold">{running ? 'Đang chạy kiểm thử…' : run.status === 'passed' ? `${s?.required_passed}/${s?.required_total} test bắt buộc đạt` : run.status === 'error' ? 'Không chạy được kiểm thử' : `Chưa đạt: ${s?.required_passed ?? 0}/${s?.required_total ?? 0} test bắt buộc`}</p>
        {s?.used_mock && <Badge tone="warning">Có dùng mô phỏng (Demo)</Badge>}
        {s && !s.schema_valid && <Badge tone="danger">Schema chưa hợp lệ</Badge>}
        <span className="ml-auto text-[12px] text-muted">{formatDateTime(run.finished_at ?? run.created_at)}</span>
      </div>
      {s?.schema_errors?.length > 0 && <ul className="border-b border-line px-4 py-2 text-[12px] text-danger">{s.schema_errors.map((e: string) => <li key={e}>• {e}</li>)}</ul>}
      <ul className="divide-y divide-line">
        {(run.results ?? []).map((r: any) => (
          <li key={r.case_id} className="px-4 py-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-2">
              {r.passed ? <CheckCircle2 className="size-4 text-success" /> : <XCircle className="size-4 text-danger" />}
              <span className="font-medium">{r.name}</span>
              {r.required && <Badge tone="neutral">Bắt buộc</Badge>}
              <Badge tone={r.source === 'mock' ? 'warning' : r.source === 'fixture' ? 'muted' : 'info'}>{r.source === 'mock' ? 'Mô phỏng' : r.source === 'fixture' ? 'Đầu ra cố định' : r.source === 'provider' ? 'Nhà cung cấp' : 'Không chạy'}</Badge>
              <span className="ml-auto text-muted">{r.score != null ? `${r.score} điểm` : ''} · {formatDuration(r.duration_ms)}{r.cost_minor != null ? ` · ${formatMoney(r.cost_minor, r.currency ?? 'VND')}` : ''}</span>
            </div>
            {r.errors?.length > 0 && <p className="mt-1 text-danger">{r.errors.join('; ')}</p>}
            {r.checks?.length > 0 && <ul className="mt-1 grid gap-0.5 text-[12px] text-muted md:grid-cols-2">{r.checks.map((c: any, i: number) => <li key={i} className={c.passed ? '' : 'text-danger'}>{c.passed ? '✓' : '✗'} {c.message}</li>)}</ul>}
            <p className="mt-1 text-[12px] text-muted">{r.rubric_ai?.note}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------- Trang ---------------- */
export default function SkillEditorPage() {
  const { id = 'new' } = useParams();
  return id === 'new' ? <NewSkill /> : <ExistingSkill id={id} />;
}

function useJsonErrors() {
  const [errs, setErrs] = useState<Record<string, string>>({});
  return { errs, report: (k: string, m: string | null) => setErrs((s) => { const n = { ...s }; if (m) n[k] = m; else delete n[k]; return n; }) };
}

function NewSkill() {
  const [d, setD] = useState<Draft>(EMPTY);
  const [step, setStep] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const json = useJsonErrors();
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const toast = useToast();
  const deny = useDenyReason();
  const crumb = useCrumbLink();
  const set = (p: Partial<Draft>) => { setD((s) => ({ ...s, ...p })); setDirty(true); };
  useUnsavedChanges(dirty && !busy);
  const localErr: Record<string, string> = { ...fieldErrors };
  if (d.name.trim().length < 2) localErr.name = 'Tên 2 đến 100 ký tự';
  const create = async () => {
    if (busy) return;
    if (localErr.name) { setStep(1); setFieldErrors(localErr); return; }
    setBusy(true);
    try {
      const r = await api.post<any>('/skills', { name: d.name.trim(), type: d.type, description: d.description || undefined, ...payload(d), change_note: 'Phiên bản đầu tiên' });
      setDirty(false);
      toast({ tone: 'success', title: 'Đã tạo bản nháp v1' });
      setTimeout(() => nav(keep(`/skills/${r.id}?v=${r.version_id}&step=4`)), 0);
    } catch (e) {
      if (e instanceof ApiError && e.field_errors) setFieldErrors(e.field_errors);
      toast({ tone: 'error', title: 'Chưa tạo được skill', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <PageHeader title="Tạo skill" code="S10" description="Nguồn mẫu → mục tiêu → hợp đồng đầu vào đầu ra → bước và quy tắc → mẫu kiểm thử → phát hành." crumbs={[{ label: 'Thư viện skill', to: '/skills' }, { label: 'Tạo skill' }]} renderLink={crumb} />
      <Card className="p-4">
        <Stepper steps={STEPS} current={step} onSelect={setStep} />
        <div className="mt-5">
          {step === 0 && <SourceStep d={d} set={set} readOnly={false} />}
          {step === 1 && <GoalStep d={d} set={set} readOnly={false} errors={localErr} />}
          {step === 2 && <ContractStep d={d} set={set} readOnly={false} onJsonError={json.report} />}
          {step === 3 && <RulesStep d={d} set={set} readOnly={false} errors={fieldErrors} />}
          {step === 4 && <TestsStep d={d} set={set} readOnly={false} onJsonError={json.report} />}
          {step === 5 && <NotImplemented title="Phát hành sau khi kiểm thử" reason="Lưu bản nháp trước, chạy kiểm thử; chỉ phát hành khi schema hợp lệ và mọi test bắt buộc đạt." />}
        </div>
      </Card>
      <div className="mt-4 hidden justify-end gap-2 md:flex">
        <Button disabled={step === 0} onClick={() => setStep((s) => s - 1)}>Quay lại</Button>
        {step < STEPS.length - 1 && <Button onClick={() => setStep((s) => s + 1)}>Tiếp</Button>}
        <Button variant="primary" icon={<Save className="size-4" />} loading={busy} onClick={create} disabledReason={deny('drafts.create', Object.keys(json.errs).length ? 'Sửa lỗi JSON trước khi lưu' : null)}>Lưu bản nháp v1</Button>
      </div>
      <MobileActionBar>
        <Button className="flex-1" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>Quay lại</Button>
        <Button variant="primary" className="flex-1" loading={busy} onClick={create} disabledReason={deny('drafts.create', Object.keys(json.errs).length ? 'Sửa lỗi JSON' : null)}>Lưu nháp</Button>
      </MobileActionBar>
    </div>
  );
}

function ExistingSkill({ id }: { id: string }) {
  const [u, setU] = useUrlState({ v: '', step: '0' });
  const step = Math.min(5, Math.max(0, Number(u.step) || 0));
  const skill = useApi<any>(['skill', id], `/skills/${id}`);
  const versionId = u.v || skill.data?.versions?.[0]?.id || '';
  const ver = useApi<any>(['skill-version', versionId], versionId ? `/skill-versions/${versionId}` : null);
  const [d, setD] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [testRunId, setTestRunId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'release' | 'deprecate' | 'delete'>(null);
  const json = useJsonErrors();
  const toast = useToast();
  const deny = useDenyReason();
  const crumb = useCrumbLink();
  const qc = useQueryClient();
  const nav = useNavigate();
  const keep = useKeepGlobal();
  useUnsavedChanges(dirty);

  useEffect(() => {
    if (ver.data && (!dirty || ver.data.id !== (d as any)?._vid)) {
      setD({ ...fromVersion(ver.data), _vid: ver.data.id } as any);
      setDirty(false);
      setConflict(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ver.data?.id, ver.data?.revision]);

  const backoff = useBackoffInterval((r: any) => ['queued', 'running'].includes(r?.status), (r: any) => `${r?.status}:${r?.results?.length ?? 0}`);
  const latestTestId = testRunId ?? ver.data?.tests?.[0]?.id ?? null;
  const testRun = useApi<any>(['skill-test', latestTestId], latestTestId ? `/skill-test-runs/${latestTestId}` : null, { refetchInterval: backoff });
  useEffect(() => {
    if (testRun.data && !['queued', 'running'].includes(testRun.data.status) && testRunId) {
      qc.invalidateQueries({ queryKey: ['skill-version', versionId] });
      qc.invalidateQueries({ queryKey: ['skill', id] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testRun.data?.status]);

  const v = ver.data;
  const editable = !!v && ['draft', 'testing'].includes(v.status) && !v.archived_at;
  const set = (p: Partial<Draft>) => { setD((s) => (s ? { ...s, ...p } : s)); setDirty(true); };
  const refresh = () => { qc.invalidateQueries({ queryKey: ['skill-version', versionId] }); qc.invalidateQueries({ queryKey: ['skill', id] }); qc.invalidateQueries({ queryKey: ['skills'] }); };

  const save = async () => {
    if (!d || !v || busy) return;
    setBusy('save');
    try {
      await api.patch(`/skill-versions/${v.id}`, { ...payload(d), name: d.name.trim(), description: d.description, expected_revision: v.revision });
      setDirty(false);
      toast({ tone: 'success', title: 'Đã lưu bản nháp', body: v.status === 'testing' ? 'Nội dung đổi nên phiên bản quay về Bản nháp; cần chạy lại kiểm thử.' : undefined });
      refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      toast({ tone: 'error', title: 'Chưa lưu được', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const runTest = async () => {
    if (!v) return;
    if (dirty) { toast({ tone: 'warning', title: 'Lưu thay đổi trước khi kiểm thử' }); return; }
    setBusy('test');
    try {
      const r = await api.post<any>(`/skill-versions/${v.id}/test`);
      setTestRunId(r.test_run_id);
      setU({ step: '4' });
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Không chạy được kiểm thử', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const act = async (kind: 'release' | 'deprecate' | 'delete' | 'new' | 'clone') => {
    if (!v) return;
    setBusy(kind);
    try {
      if (kind === 'release') { await api.post(`/skill-versions/${v.id}/release`); toast({ tone: 'success', title: `Đã phát hành v${v.version_number}`, body: 'Agent đang khoá phiên bản cũ không tự nâng; chuyển phiên bản trong thiết lập agent.' }); }
      if (kind === 'deprecate') { const r = await api.post<any>(`/skill-versions/${v.id}/deprecate`); toast({ tone: 'success', title: 'Đã chuyển Ngừng dùng', body: r.warning ?? undefined }); }
      if (kind === 'delete') { await api.del(`/skill-versions/${v.id}`); toast({ tone: 'success', title: 'Đã lưu trữ bản nháp' }); setU({ v: '' }); }
      if (kind === 'new') { const r = await api.post<any>(`/skills/${id}/versions`, { base_version_id: v.id }); toast({ tone: 'success', title: `Đã tạo bản nháp v${r.version_number}` }); setU({ v: r.id, step: '1' }); }
      if (kind === 'clone') { const r = await api.post<any>(`/skills/${id}/clone`, { version_id: v.id }); toast({ tone: 'success', title: 'Đã nhân bản thành skill mới' }); nav(keep(`/skills/${r.id}`)); }
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Thao tác chưa thành công', body: errorText(e) });
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  if (skill.isPending) return <LoadingState />;
  if (skill.error) return <ErrorState error={skill.error} onRetry={() => skill.refetch()} />;
  const s = skill.data;
  const lastTest = testRun.data ?? v?.tests?.[0];
  const testedOk = lastTest?.status === 'passed' && (!lastTest.summary?.tested_hash || lastTest.summary.tested_hash === v?.hash_current);
  const releaseReason = !v ? 'Chưa chọn phiên bản' : !['draft', 'testing'].includes(v.status) ? 'Chỉ phát hành bản nháp hoặc đang kiểm thử' : dirty ? 'Lưu thay đổi trước' : !lastTest ? 'Chưa chạy kiểm thử' : !testedOk ? 'Kiểm thử gần nhất chưa đạt hoặc nội dung đã đổi sau khi kiểm thử' : null;

  return (
    <div>
      <PageHeader
        title={s.name}
        code="S10"
        description="Soạn và kiểm thử skill. Chỉnh sửa tạo bản nháp mới; bản đang chạy giữ nguyên."
        crumbs={[{ label: 'Thư viện skill', to: '/skills' }, { label: s.name }]}
        renderLink={crumb}
        extra={<div className="flex flex-wrap items-center gap-2"><SkillTypeBadge type={s.type} />{s.is_demo && <Badge tone="muted">Demo</Badge>}{v && <StatusBadge kind="version" status={v.archived_at ? 'deprecated' : v.status} />}</div>}
        actions={
          <>
            <Button icon={<Copy className="size-4" />} loading={busy === 'clone'} disabledReason={deny('drafts.create')} onClick={() => act('clone')}>Nhân bản</Button>
            <Button icon={<GitBranchPlus className="size-4" />} loading={busy === 'new'} disabledReason={deny('drafts.create')} onClick={() => act('new')}>Bản nháp mới từ bản này</Button>
          </>
        }
      />
      {conflict && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-card border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-warning">
          <AlertTriangle className="size-4" /> Phiên bản đã được người khác thay đổi. Nội dung bạn đang sửa vẫn còn trên màn hình.
          <Button size="sm" onClick={() => { setDirty(false); setConflict(false); ver.refetch(); }}>Tải bản mới nhất (bỏ thay đổi của tôi)</Button>
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-[260px_1fr]">
        <Card className="self-start">
          <CardHeader title="Phiên bản" />
          <ul className="flex flex-col gap-1 px-3 pb-3">
            {s.versions.map((x: any) => (
              <li key={x.id}>
                <button type="button" onClick={() => { if (dirty && !window.confirm('Bỏ thay đổi chưa lưu?')) return; setDirty(false); setTestRunId(null); setU({ v: x.id }); }} className={cx('flex w-full items-center gap-2 rounded-input px-3 py-2 text-left text-sm', x.id === versionId ? 'bg-blue-50 ring-1 ring-primary/40' : 'hover:bg-slate-50')}>
                  <span className="font-semibold">v{x.version_number}</span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{x.change_note ?? ''}</span>
                  <StatusBadge kind="version" status={x.archived_at ? 'deprecated' : x.status} />
                </button>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="p-4">
          {!v || !d ? (
            ver.error ? <ErrorState error={ver.error} onRetry={() => ver.refetch()} /> : <LoadingState />
          ) : (
            <>
              {!editable && <NotImplemented title={`v${v.version_number} chỉ đọc`} reason="Phiên bản đã phát hành hoặc ngừng dùng không thay đổi ngầm. Bấm “Bản nháp mới từ bản này” để chỉnh." className="mb-4" />}
              <Stepper steps={STEPS} current={step} onSelect={(i) => setU({ step: String(i) })} done={(i) => (i === 4 ? lastTest?.status === 'passed' : i === 5 ? v.status === 'released' : i < step)} />
              <div className="mt-5">
                {step === 0 && <SourceStep d={d} set={set} readOnly={!editable} />}
                {step === 1 && <GoalStep d={d} set={set} readOnly={!editable} errors={{}} />}
                {step === 2 && <ContractStep d={d} set={set} readOnly={!editable} onJsonError={json.report} />}
                {step === 3 && <RulesStep d={d} set={set} readOnly={!editable} errors={{}} />}
                {step === 4 && (
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <Button variant="primary" icon={<FlaskConical className="size-4" />} loading={busy === 'test' || ['queued', 'running'].includes(testRun.data?.status)} disabledReason={deny('drafts.create', v.status === 'deprecated' ? 'Phiên bản đã ngừng dùng' : !d.test_cases.length ? 'Thêm mẫu kiểm thử trước' : null)} onClick={runTest}>Chạy kiểm thử</Button>
                      <span className="text-[13px] text-muted">Chạy bất đồng bộ; có thể rời trang và quay lại.</span>
                    </div>
                    {lastTest && <TestResults run={lastTest} />}
                    <TestsStep d={d} set={set} readOnly={!editable} onJsonError={json.report} />
                  </div>
                )}
                {step === 5 && (
                  <div className="flex flex-col gap-4">
                    <div className="grid gap-3 md:grid-cols-3">
                      <div className="rounded-input border border-line p-3"><p className="text-[12px] text-muted">Schema và cấu trúc</p><p className={cx('font-semibold', v.static_errors?.length ? 'text-danger' : 'text-success')}>{v.static_errors?.length ? `${v.static_errors.length} vấn đề` : 'Hợp lệ'}</p></div>
                      <div className="rounded-input border border-line p-3"><p className="text-[12px] text-muted">Kiểm thử gần nhất</p><p className={cx('font-semibold', testedOk ? 'text-success' : 'text-danger')}>{lastTest ? (testedOk ? 'Đạt' : 'Chưa đạt hoặc đã cũ') : 'Chưa chạy'}</p></div>
                      <div className="rounded-input border border-line p-3"><p className="text-[12px] text-muted">Đang được tham chiếu</p><p className="font-semibold">{v.references?.agent_configs ?? 0} cấu hình agent · {v.references?.runs ?? 0} lần chạy</p></div>
                    </div>
                    {v.static_errors?.length > 0 && <ul className="rounded-input bg-red-50 px-4 py-2 text-[13px] text-danger">{v.static_errors.map((e: string) => <li key={e}>• {e}</li>)}</ul>}
                    <p className="text-[13px] text-muted">Phát hành không tự nâng phiên bản cho agent đang khoá bản cũ. Không xoá cứng phiên bản đang được tham chiếu.</p>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary" icon={<Rocket className="size-4" />} loading={busy === 'release'} disabledReason={deny('versions.release', releaseReason)} onClick={() => setConfirm('release')}>Phát hành v{v.version_number}</Button>
                      {v.status === 'released' && <Button disabledReason={deny('versions.release')} loading={busy === 'deprecate'} onClick={() => setConfirm('deprecate')}>Chuyển Ngừng dùng</Button>}
                      {['draft', 'testing'].includes(v.status) && !v.archived_at && <Button variant="danger" icon={<Trash2 className="size-4" />} loading={busy === 'delete'} disabledReason={deny('drafts.create', v.references?.agent_configs || v.references?.runs ? 'Phiên bản đang được tham chiếu' : null)} onClick={() => setConfirm('delete')}>Lưu trữ bản nháp</Button>}
                    </div>
                    <p className="text-[12px] text-muted">Tạo lúc {formatDateTime(v.created_at)}{v.released_at ? ` · phát hành ${formatDateTime(v.released_at)}` : ''} · trạng thái: {STATUS_LABELS.version[v.status]?.label}</p>
                  </div>
                )}
              </div>
              {editable && (
                <div className="mt-6 hidden items-center justify-end gap-2 border-t border-line pt-4 md:flex">
                  {dirty && <span className="mr-auto text-[13px] text-warning">Có thay đổi chưa lưu</span>}
                  <Button disabled={step === 0} onClick={() => setU({ step: String(step - 1) })}>Quay lại</Button>
                  {step < 5 && <Button onClick={() => setU({ step: String(step + 1) })}>Tiếp</Button>}
                  <Button variant="primary" icon={<Save className="size-4" />} loading={busy === 'save'} disabledReason={deny('drafts.create', !dirty ? 'Chưa có thay đổi' : Object.keys(json.errs).length ? 'Sửa lỗi JSON trước khi lưu' : null)} onClick={save}>Lưu</Button>
                </div>
              )}
            </>
          )}
        </Card>
      </div>
      {editable && (
        <MobileActionBar>
          <Button className="flex-1" onClick={runTest} loading={busy === 'test'}>Kiểm thử</Button>
          <Button variant="primary" className="flex-1" loading={busy === 'save'} disabledReason={!dirty ? 'Chưa có thay đổi' : null} onClick={save}>Lưu</Button>
        </MobileActionBar>
      )}
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        loading={!!busy}
        tone={confirm === 'release' ? 'primary' : 'danger'}
        title={confirm === 'release' ? `Phát hành v${v?.version_number}?` : confirm === 'deprecate' ? 'Chuyển phiên bản sang Ngừng dùng?' : 'Lưu trữ bản nháp?'}
        description={confirm === 'release' ? 'Phiên bản sẽ khả dụng cho agent. Agent đang khoá bản cũ vẫn chạy bản cũ.' : confirm === 'deprecate' ? 'Agent đang khoá phiên bản này vẫn chạy tới khi được chuyển.' : 'Bản nháp được lưu trữ, không xoá cứng.'}
        confirmLabel={confirm === 'release' ? 'Phát hành' : 'Xác nhận'}
        onConfirm={() => confirm && act(confirm)}
      />
    </div>
  );
}

