import { EXPERIMENT_METRIC_LABELS, EXPERIMENT_METRICS } from '@tva/contracts';
import { Button, Checkbox, Field, Input, Modal, Select, Textarea, useToast } from '@tva/ui';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, useApi } from '../../lib/api';
import { useUnsavedChanges } from '../../lib/filters';

export type ExpOptions = {
  reviewers: { id: string; name: string; role: string }[];
  skills: { id: string; name: string; versions: { id: string; version_number: number; status: string }[] }[];
  styles: { id: string; name: string; versions: { id: string; version_number: number; version_label: string; status: string }[] }[];
  agents: { id: string; name: string; agent_type: string; status: string }[];
};

export const VERDICT_LABEL: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'muted' }> = {
  treatment_better: { label: 'Nhóm thử tốt hơn', tone: 'success' },
  treatment_worse: { label: 'Nhóm thử kém hơn', tone: 'danger' },
  not_significant: { label: 'Chưa đủ bằng chứng', tone: 'warning' },
  insufficient_sample: { label: 'Thiếu mẫu', tone: 'warning' },
  stopped: { label: 'Dừng sớm', tone: 'muted' },
};

type Form = {
  title: string; observation: string; hypothesis: string; variable: string; primary_metric: string; eval_window_hours: string; stop_conditions: string;
  reviewer_id: string; target_type: string; target_id: string; budget: string; randomized: boolean;
  control_label: string; control_version: string; control_desc: string;
  treatment_label: string; treatment_version: string; treatment_desc: string; treatment_patch: string;
  sample_desc: string;
};

const EMPTY: Form = {
  title: '', observation: '', hypothesis: '', variable: '', primary_metric: 'views', eval_window_hours: '24', stop_conditions: 'Dừng khi vượt ngân sách thử hoặc có lỗi chất lượng chặn',
  reviewer_id: '', target_type: '', target_id: '', budget: '', randomized: false,
  control_label: 'Nhóm A (hiện tại)', control_version: '', control_desc: '',
  treatment_label: 'Nhóm B (thay đổi)', treatment_version: '', treatment_desc: '', treatment_patch: '',
  sample_desc: '',
};

export type Prefill = Partial<{ title: string; observation: string; hypothesis: string; variable: string; primary_metric: string; target_type: string; target_id: string; sample_desc: string }>;

function fromExperiment(e: any): Form {
  const d = e.design ?? {};
  return {
    title: e.title ?? '', observation: e.observation ?? '', hypothesis: e.hypothesis ?? '', variable: e.variable ?? '', primary_metric: e.primary_metric ?? 'views',
    eval_window_hours: String(e.eval_window_hours ?? 24), stop_conditions: e.stop_conditions ?? '', reviewer_id: e.reviewer_id ?? '',
    target_type: e.target_type ?? '', target_id: e.target_id ?? '', budget: e.budget_minor != null ? String(e.budget_minor) : '', randomized: !!d.randomized,
    control_label: d.control?.label ?? '', control_version: d.control?.version_id ?? '', control_desc: d.control?.description ?? '',
    treatment_label: d.treatment?.label ?? '', treatment_version: d.treatment?.version_id ?? '', treatment_desc: d.treatment?.description ?? '',
    treatment_patch: typeof d.treatment?.patch?.instructions === 'string' ? d.treatment.patch.instructions : d.treatment?.patch ? JSON.stringify(d.treatment.patch) : '',
    sample_desc: e.sample?.description ?? '',
  };
}

/** Form tạo hoặc sửa thử nghiệm: lỗi tại trường, cảnh báo chưa lưu, chống gửi lặp. */
export function ExperimentFormModal({ open, onClose, experiment, prefill, onSaved }: { open: boolean; onClose: () => void; experiment?: any; prefill?: Prefill | null; onSaved: (e: any) => void }) {
  const opts = useApi<ExpOptions>(['experiments', 'options'], open ? '/experiments/options' : null);
  const [f, setF] = useState<Form>(EMPTY);
  const [initial, setInitial] = useState<Form>(EMPTY);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!open) return;
    const start = experiment ? fromExperiment(experiment) : { ...EMPTY, ...(prefill ?? {}) };
    setF(start);
    setInitial(start);
    setErr(null);
  }, [open, experiment, prefill]);
  const dirty = open && JSON.stringify(f) !== JSON.stringify(initial);
  useUnsavedChanges(dirty);
  const fe = err?.field_errors ?? {};
  const set = (p: Partial<Form>) => setF((s) => ({ ...s, ...p }));
  const targets = f.target_type === 'skill' ? opts.data?.skills ?? [] : f.target_type === 'style' ? opts.data?.styles ?? [] : [];
  const versions = useMemo(() => {
    const t = targets.find((x) => x.id === f.target_id) as any;
    return (t?.versions ?? []).map((v: any) => ({ value: v.id, label: `v${v.version_label ?? v.version_number} · ${v.status === 'released' ? 'đã phát hành' : v.status === 'draft' ? 'bản nháp' : v.status}` }));
  }, [targets, f.target_id]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    let patch: Record<string, unknown> | undefined;
    if (f.treatment_patch.trim()) {
      if (f.target_type === 'style') {
        try {
          patch = JSON.parse(f.treatment_patch);
        } catch {
          setErr(new ApiError(400, { error: { code: 'validation_failed', message: 'Thay đổi phong cách phải là JSON, ví dụ {"output.target_duration_s": 30}', field_errors: { 'design.treatment.patch': 'JSON không hợp lệ' }, retryable: false }, request_id: '' }));
          setBusy(false);
          return;
        }
      } else patch = { instructions: f.treatment_patch };
    }
    const body: any = {
      title: f.title, observation: f.observation, hypothesis: f.hypothesis, variable: f.variable, primary_metric: f.primary_metric,
      eval_window_hours: Number(f.eval_window_hours) || 0, stop_conditions: f.stop_conditions, reviewer_id: f.reviewer_id || undefined,
      target_type: f.target_type || null, target_id: f.target_id || null,
      budget: f.budget.trim() ? { amount_minor: Number(f.budget.replace(/\D/g, '')), currency: 'VND' } : null,
      sample: { description: f.sample_desc, data_refs: [] },
      design: {
        randomized: f.randomized,
        control: { label: f.control_label, description: f.control_desc, version_id: f.control_version || null },
        treatment: { label: f.treatment_label, description: f.treatment_desc, version_id: f.treatment_version || null, ...(patch ? { patch } : {}) },
      },
    };
    try {
      const saved = experiment ? await api.patch(`/experiments/${experiment.id}`, { ...body, expected_revision: experiment.revision }) : await api.post('/experiments', body);
      toast({ tone: 'success', title: experiment ? 'Đã lưu thay đổi' : `Đã tạo ${saved.design?.code ?? 'thử nghiệm'}`, body: experiment?.status === 'approved' ? 'Thử nghiệm đã sửa cần duyệt lại.' : undefined });
      setInitial(f);
      onSaved(saved);
    } catch (e) {
      setErr(e as ApiError);
      if ((e as ApiError).status === 409) toast({ tone: 'warning', title: 'Thử nghiệm đã bị người khác sửa', body: 'Đóng và mở lại để tải bản mới; nội dung bạn nhập vẫn còn trong form.' });
    } finally {
      setBusy(false);
    }
  };

  const field = (k: string) => fe[k];
  const tryClose = () => {
    if (dirty && !window.confirm('Bạn có thay đổi chưa lưu. Đóng form sẽ mất các thay đổi này.')) return;
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={tryClose}
      title={experiment ? `Sửa ${experiment.code ?? 'thử nghiệm'}` : 'Tạo thử nghiệm'}
      size="lg"
      footer={
        <>
          <Button onClick={tryClose} disabled={busy}>Huỷ</Button>
          <Button variant="primary" loading={busy} onClick={submit}>{experiment ? 'Lưu thay đổi' : 'Tạo thử nghiệm'}</Button>
        </>
      }
    >
      {err && <p role="alert" className="mb-3 rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{err.message}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Tên thử nghiệm" required htmlFor="x-title" error={field('title')} className="sm:col-span-2">
          <Input id="x-title" value={f.title} onChange={(e) => set({ title: e.target.value })} invalid={!!field('title')} />
        </Field>
        <Field label="Quan sát" required htmlFor="x-obs" error={field('observation')} hint="Điều đã thấy trong dữ liệu" className="sm:col-span-2">
          <Textarea id="x-obs" value={f.observation} onChange={(e) => set({ observation: e.target.value })} invalid={!!field('observation')} />
        </Field>
        <Field label="Mẫu dữ liệu đã quan sát" htmlFor="x-sample" hint="Ví dụ: 12 video TikTok tháng 11, cửa sổ 24 giờ" className="sm:col-span-2">
          <Input id="x-sample" value={f.sample_desc} onChange={(e) => set({ sample_desc: e.target.value })} />
        </Field>
        <Field label="Giả thuyết" required htmlFor="x-hyp" error={field('hypothesis')} className="sm:col-span-2">
          <Textarea id="x-hyp" className="min-h-[64px]" value={f.hypothesis} onChange={(e) => set({ hypothesis: e.target.value })} invalid={!!field('hypothesis')} />
        </Field>
        <Field label="Một biến muốn thay" required htmlFor="x-var" error={field('variable')} hint="Chỉ thay một biến để kết luận rõ ràng">
          <Input id="x-var" value={f.variable} onChange={(e) => set({ variable: e.target.value })} invalid={!!field('variable')} />
        </Field>
        <Field label="Chỉ số chính" required htmlFor="x-metric" error={field('primary_metric')}>
          <Select id="x-metric" value={f.primary_metric} onChange={(e) => set({ primary_metric: e.target.value })} options={EXPERIMENT_METRICS.map((m) => ({ value: m, label: EXPERIMENT_METRIC_LABELS[m] }))} />
        </Field>
        <Field label="Thời gian đánh giá sau đăng" required htmlFor="x-win" error={field('eval_window_hours')}>
          <Select id="x-win" value={f.eval_window_hours} onChange={(e) => set({ eval_window_hours: e.target.value })} options={[{ value: '24', label: '24 giờ' }, { value: '72', label: '3 ngày' }, { value: '168', label: '7 ngày' }]} />
        </Field>
        <Field label="Người duyệt" required htmlFor="x-rev" error={field('reviewer_id')}>
          <Select id="x-rev" value={f.reviewer_id} onChange={(e) => set({ reviewer_id: e.target.value })} placeholder={opts.isPending ? 'Đang tải…' : 'Chọn người duyệt'} options={(opts.data?.reviewers ?? []).map((r) => ({ value: r.id, label: r.name }))} invalid={!!field('reviewer_id')} />
        </Field>
        <Field label="Điều kiện dừng" required htmlFor="x-stop" error={field('stop_conditions')} className="sm:col-span-2">
          <Input id="x-stop" value={f.stop_conditions} onChange={(e) => set({ stop_conditions: e.target.value })} invalid={!!field('stop_conditions')} />
        </Field>
        <Field label="Đối tượng thay đổi" htmlFor="x-tt" error={field('target_type')}>
          <Select id="x-tt" value={f.target_type} onChange={(e) => set({ target_type: e.target.value, target_id: '', control_version: '', treatment_version: '' })} placeholder="Chưa gắn" options={[{ value: 'skill', label: 'Skill' }, { value: 'style', label: 'Phong cách video' }]} />
        </Field>
        <Field label={f.target_type === 'style' ? 'Phong cách' : 'Skill'} htmlFor="x-tid" error={field('target_id')}>
          <Select id="x-tid" value={f.target_id} disabled={!f.target_type} onChange={(e) => set({ target_id: e.target.value, control_version: '', treatment_version: '' })} placeholder="Chọn" options={targets.map((t) => ({ value: t.id, label: t.name }))} invalid={!!field('target_id')} />
        </Field>
        <fieldset className="rounded-card border border-line p-3 sm:col-span-1">
          <legend className="px-1 text-[13px] font-semibold">Nhóm kiểm chứng (A)</legend>
          <div className="space-y-3">
            <Field label="Tên nhóm" required htmlFor="x-cl" error={field('design.control.label')}><Input id="x-cl" value={f.control_label} onChange={(e) => set({ control_label: e.target.value })} /></Field>
            <Field label="Phiên bản đang dùng" htmlFor="x-cv" error={field('design.control.version_id')}>
              <Select id="x-cv" value={f.control_version} disabled={!versions.length} onChange={(e) => set({ control_version: e.target.value })} placeholder="Không chọn" options={versions} />
            </Field>
            <Field label="Mô tả" htmlFor="x-cd"><Input id="x-cd" value={f.control_desc} onChange={(e) => set({ control_desc: e.target.value })} /></Field>
          </div>
        </fieldset>
        <fieldset className="rounded-card border border-primary/40 bg-blue-50/30 p-3 sm:col-span-1">
          <legend className="px-1 text-[13px] font-semibold text-primary">Nhóm thử (B)</legend>
          <div className="space-y-3">
            <Field label="Tên nhóm" required htmlFor="x-tl" error={field('design.treatment.label')}><Input id="x-tl" value={f.treatment_label} onChange={(e) => set({ treatment_label: e.target.value })} /></Field>
            <Field label="Phiên bản thử (nếu đã có)" htmlFor="x-tv" error={field('design.treatment.version_id')}>
              <Select id="x-tv" value={f.treatment_version} disabled={!versions.length} onChange={(e) => set({ treatment_version: e.target.value })} placeholder="Không chọn" options={versions} />
            </Field>
            <Field label={f.target_type === 'style' ? 'Thay đổi (JSON đường dẫn cấu hình)' : 'Chỉ dẫn mới cho bản nháp'} htmlFor="x-tp" error={field('design.treatment.patch')} hint="Áp vào bản nháp khi chấp nhận kết quả">
              <Textarea id="x-tp" className="min-h-[64px]" value={f.treatment_patch} onChange={(e) => set({ treatment_patch: e.target.value })} />
            </Field>
          </div>
        </fieldset>
        <Field label="Ngân sách riêng cho thử nghiệm (VNĐ)" htmlFor="x-bud" error={field('budget.amount_minor')} hint="Chi phí thử nằm trong ngân sách riêng">
          <Input id="x-bud" inputMode="numeric" value={f.budget} onChange={(e) => set({ budget: e.target.value })} />
        </Field>
        <div className="flex items-end pb-2">
          <Checkbox checked={f.randomized} onChange={(e) => set({ randomized: e.target.checked })} label="Hai nhóm được phân ngẫu nhiên" />
        </div>
        {!f.randomized && <p className="text-[12px] text-warning sm:col-span-2">Không ngẫu nhiên: hệ thống ghi đây là thử nghiệm quan sát và không khẳng định nguyên nhân từ tương quan.</p>}
      </div>
    </Modal>
  );
}
