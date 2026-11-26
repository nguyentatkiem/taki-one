import { AGENT_MODE_LABELS, GATE_LABELS } from '@tva/contracts';
import {
  Badge, Button, Card, CardHeader, Checkbox, cx, ErrorState, Field, formatMoney, Input, LoadingState, MobileActionBar, NotImplemented, PageHeader, PlatformBadge, Select, StatusBadge, Textarea, useToast,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, CheckCircle2, Play, Rocket, Save, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, ApiError, errorText, newIdempotencyKey, useApi } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { agentTypeLabel, CAPABILITY_LABELS, KLink, Stepper, StringList, useCrumbLink } from './_shared';

const STEPS = ['Nhiệm vụ', 'Kiến thức', 'Skill và workflow', 'Phong cách', 'Kênh', 'Lịch kích hoạt', 'Ngân sách và quyền', 'Chạy thử', 'Kích hoạt'];
const MODE_DESC: Record<string, string> = {
  guided: 'Chỉ chạy khi được giao; không tự xuất bản.',
  auto_production: 'Tự tìm việc và làm theo luật; luôn dừng tại cổng duyệt.',
  policy_publish: 'Chỉ đăng khi có chính sách bật rõ cho đúng kênh, hạn mức và điều kiện; có thể thu hồi.',
};
/** Trường cấu hình thuộc bước nào (để chuyển tới bước có lỗi). */
const FIELD_STEP: Record<string, number> = { name: 0, goal: 0, mode: 0, knowledge_refs: 1, skill_version_ids: 2, workflow_version_id: 2, style_version_id: 3, target_channels: 4, trigger: 5, timezone: 5, daily_budget: 6, per_task_budget: 6, concurrency_limit: 6, retry_policy: 6, escalation_owner: 6, approval_policy: 6 };

type Cfg = Record<string, any>;

function validate(c: Cfg): Record<string, string> {
  const e: Record<string, string> = {};
  if (!c.name || c.name.trim().length < 2) e.name = 'Tên 2 đến 100 ký tự';
  if (!c.goal || c.goal.trim().length < 5) e.goal = 'Mô tả mục tiêu ít nhất 5 ký tự';
  if (!c.workflow_version_id) e.workflow_version_id = 'Chọn workflow';
  if (!c.target_channels?.length) e.target_channels = 'Chọn ít nhất một kênh';
  if (!c.escalation_owner) e.escalation_owner = 'Chọn người nhận sự cố';
  if (c.trigger?.type === 'schedule' && (!c.trigger.cron || c.trigger.cron.trim().length < 5)) e.trigger = 'Nhập biểu thức lịch (cron)';
  if (c.concurrency_limit < 1) e.concurrency_limit = 'Tối thiểu 1';
  return e;
}

function Choice({ active, onClick, title, desc, disabled }: { active: boolean; onClick: () => void; title: ReactNode; desc: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} aria-pressed={active} className={cx('flex flex-col gap-1 rounded-card border p-4 text-left focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50', active ? 'border-primary bg-blue-50/60 ring-1 ring-primary' : 'border-line hover:bg-slate-50')}>
      <span className="flex items-center gap-2 font-semibold"><span className={cx('size-4 rounded-full border-2', active ? 'border-primary bg-primary shadow-[inset_0_0_0_3px_white]' : 'border-slate-300')} />{title}</span>
      <span className="text-[13px] text-muted">{desc}</span>
    </button>
  );
}

export default function AgentSetupPage() {
  const { id } = useParams();
  return id ? <EditAgent id={id} /> : <NewAgent />;
}

function NewAgent() {
  const opts = useApi<any>(['agent-options'], '/agents/options');
  const [name, setName] = useState('');
  const [type, setType] = useState('');
  const [goal, setGoal] = useState('');
  const [mode, setMode] = useState('guided');
  const [fe, setFe] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const toast = useToast();
  const deny = useDenyReason();
  const crumb = useCrumbLink();
  useUnsavedChanges(!!(name || goal) && !busy);
  const submit = async () => {
    if (busy) return;
    const e: Record<string, string> = {};
    if (name.trim().length < 2) e.name = 'Tên 2 đến 100 ký tự';
    if (!type) e.agent_type = 'Chọn loại agent';
    if (goal.trim().length < 5) e.goal = 'Mô tả mục tiêu ít nhất 5 ký tự';
    setFe(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const r = await api.post<any>('/agents', { name: name.trim(), agent_type: type, description: goal.trim(), config: { goal: goal.trim(), mode } });
      toast({ tone: 'success', title: 'Đã tạo agent ở trạng thái Bản nháp' });
      setTimeout(() => nav(keep(`/agents/${r.id}/setup?step=1`)), 0);
    } catch (err) {
      if (err instanceof ApiError && err.field_errors) setFe(err.field_errors);
      toast({ tone: 'error', title: 'Chưa tạo được agent', body: errorText(err) });
      setBusy(false);
    }
  };
  return (
    <div>
      <PageHeader title="Thiết lập agent" code="S14" description="Bước 1: nhiệm vụ. Các bước sau cấu hình kiến thức, skill, phong cách, kênh, lịch, ngân sách, chạy thử và kích hoạt." crumbs={[{ label: 'Quản lý agent', to: '/agents' }, { label: 'Agent mới' }]} renderLink={crumb} />
      <Card className="p-4">
        <Stepper steps={STEPS} current={0} />
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <Field label="Tên agent" required htmlFor="ag-name" error={fe.name}><Input id="ag-name" value={name} invalid={!!fe.name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
          <Field label="Loại agent (preset cấu hình trên cùng một engine)" required htmlFor="ag-type" error={fe.agent_type}>
            <Select id="ag-type" value={type} invalid={!!fe.agent_type} placeholder="Chọn loại" onChange={(e) => setType(e.target.value)} options={(opts.data?.types ?? []).map((t: any) => ({ value: t.key, label: `${t.name}${t.is_preset ? '' : ' (tuỳ chỉnh)'}` }))} />
          </Field>
          {type && <p className="text-[13px] text-muted md:col-span-2">{opts.data?.types.find((t: any) => t.key === type)?.description} · cần: {(opts.data?.types.find((t: any) => t.key === type)?.required_capabilities ?? []).map((c: string) => CAPABILITY_LABELS[c] ?? c).join(', ')}</p>}
          <Field label="Mục tiêu" required htmlFor="ag-goal" error={fe.goal} className="md:col-span-2"><Textarea id="ag-goal" value={goal} invalid={!!fe.goal} onChange={(e) => setGoal(e.target.value)} placeholder="Ví dụ: video 45 giây chia sẻ kinh nghiệm ứng dụng AI cho chủ doanh nghiệp" /></Field>
          <div className="grid gap-3 md:col-span-2 md:grid-cols-3">
            {Object.entries(AGENT_MODE_LABELS).map(([k, label]) => <Choice key={k} active={mode === k} onClick={() => setMode(k)} title={label} desc={MODE_DESC[k]} />)}
          </div>
        </div>
        <div className="mt-6 flex justify-end">
          <Button variant="primary" loading={busy} disabledReason={deny('drafts.create')} onClick={submit}>Tạo bản nháp và tiếp tục</Button>
        </div>
      </Card>
    </div>
  );
}

function EditAgent({ id }: { id: string }) {
  const [u, setU] = useUrlState({ step: '0' });
  const step = Math.min(STEPS.length - 1, Math.max(0, Number(u.step) || 0));
  const agent = useApi<any>(['agent', id], `/agents/${id}`);
  const opts = useApi<any>(['agent-options'], '/agents/options');
  const estimate = useApi<any>(['agent-estimate', id], step === 7 ? `/agents/${id}/estimate` : null);
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [note, setNote] = useState('');
  const [dirty, setDirty] = useState(false);
  const [serverErr, setServerErr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [testRun, setTestRun] = useState<string | null>(null);
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const toast = useToast();
  const deny = useDenyReason();
  const crumb = useCrumbLink();
  const qc = useQueryClient();
  useUnsavedChanges(dirty);

  useEffect(() => {
    if (agent.data && !dirty) setCfg({ ...agent.data.config });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.data?.revision]);

  const errs = useMemo(() => ({ ...(cfg ? validate(cfg) : {}), ...serverErr }), [cfg, serverErr]);
  if (agent.isPending || !cfg) return agent.error ? <ErrorState error={agent.error} onRetry={() => agent.refetch()} /> : <LoadingState />;
  const a = agent.data;
  const o = opts.data ?? { types: [], workflows: [], skills: [], styles: [], channels: [], members: [], available_capabilities: [] };
  const set = (p: Cfg) => { setCfg((s) => ({ ...s!, ...p })); setDirty(true); setServerErr({}); };
  const fe = (k: string) => (dirty || Object.keys(serverErr).length ? errs[k] : undefined);

  const save = async (draft: boolean) => {
    if (busy) return;
    if (!draft) {
      const e = validate(cfg);
      if (Object.keys(e).length) {
        setServerErr(e);
        const first = Math.min(...Object.keys(e).map((k) => FIELD_STEP[k] ?? 0));
        setU({ step: String(first) });
        toast({ tone: 'warning', title: 'Còn trường chưa hợp lệ', body: 'Dùng "Lưu nháp" nếu muốn lưu dở.' });
        return;
      }
    }
    setBusy(draft ? 'draft' : 'save');
    try {
      const r = await api.put<any>(`/agents/${id}/config`, { config: cfg, change_note: note || undefined, draft, expected_revision: a.revision });
      setDirty(false);
      setNote('');
      toast({ tone: 'success', title: r.unchanged ? 'Không có thay đổi' : `Đã lưu cấu hình v${r.config_version}`, body: r.valid === false ? 'Cấu hình còn thiếu, chưa thể kích hoạt.' : undefined });
      qc.invalidateQueries({ queryKey: ['agent', id] });
      qc.invalidateQueries({ queryKey: ['agents'] });
    } catch (e) {
      if (e instanceof ApiError && e.field_errors) {
        setServerErr(e.field_errors);
        const k = Object.keys(e.field_errors)[0]?.split('.')[0];
        if (k && FIELD_STEP[k] != null) setU({ step: String(FIELD_STEP[k]) });
      }
      toast({ tone: 'error', title: e instanceof ApiError && e.status === 409 ? 'Cấu hình đã được người khác thay đổi; tải lại trang để so sánh' : 'Chưa lưu được', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const runTest = async () => {
    setBusy('test');
    try {
      const r = await api.post<any>(`/agents/${id}/test-run`, {}, newIdempotencyKey('test'));
      setTestRun(r.run_id);
      toast({ tone: 'success', title: 'Đã tạo lần chạy thử', body: 'Theo dõi tiến độ ở trang chi tiết lần chạy.' });
    } catch (e) {
      toast({ tone: 'error', title: 'Không chạy thử được', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const activate = async () => {
    setBusy('activate');
    try {
      const r = await api.post<any>(`/agents/${id}/activate`);
      toast({ tone: 'success', title: 'Đã kích hoạt agent', body: r.warnings?.length ? r.warnings.join('; ') : undefined });
      qc.invalidateQueries({ queryKey: ['agent', id] });
      qc.invalidateQueries({ queryKey: ['agents'] });
    } catch (e) {
      toast({ tone: 'error', title: 'Chưa kích hoạt được', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  // skill: mỗi skill chọn một phiên bản
  const skillGroups = new Map<string, any[]>();
  for (const s of o.skills) skillGroups.set(s.name, [...(skillGroups.get(s.name) ?? []), s]);
  const selectedSkills: string[] = cfg.skill_version_ids ?? [];
  const pickSkill = (name: string, versionId: string) => {
    const ids = (skillGroups.get(name) ?? []).map((x) => x.id);
    set({ skill_version_ids: [...selectedSkills.filter((x) => !ids.includes(x)), ...(versionId ? [versionId] : [])] });
  };
  const money = (v: any) => (v?.amount_minor != null ? String(v.amount_minor) : '');
  const setMoney = (k: string, val: string) => set({ [k]: val === '' ? null : { amount_minor: Math.max(0, Math.round(Number(val))), currency: 'VND' } });
  const style = o.styles.find((s: any) => s.id === cfg.style_version_id);
  const wf = o.workflows.find((w: any) => w.id === cfg.workflow_version_id);
  const summaryRows: [string, ReactNode][] = [
    ['Tên agent', cfg.name],
    ['Loại', agentTypeLabel(a.agent_type, o.types)],
    ['Chế độ', AGENT_MODE_LABELS[cfg.mode as keyof typeof AGENT_MODE_LABELS] ?? cfg.mode],
    ['Kiến thức', `${cfg.knowledge_refs?.length ?? 0} nguồn`],
    ['Skill', selectedSkills.length ? o.skills.filter((s: any) => selectedSkills.includes(s.id)).map((s: any) => `${s.name} v${s.version_number}`).join(', ') : 'Chưa chọn'],
    ['Workflow', wf ? `${wf.label ?? wf.workflow_key} v${wf.version_number}` : 'Chưa chọn'],
    ['Phong cách', style ? `${style.name} v${style.version_label}` : 'Mặc định hệ thống'],
    ['Kênh', cfg.target_channels?.length ? o.channels.filter((c: any) => cfg.target_channels.includes(c.id)).map((c: any) => c.name).join(', ') : 'Chưa chọn'],
    ['Lịch', cfg.trigger?.type === 'schedule' ? (cfg.trigger.description || cfg.trigger.cron) : cfg.trigger?.type === 'opportunity' ? `Khi có cơ hội ưu tiên từ ${cfg.trigger.min_priority}` : 'Thủ công'],
    ['Ngân sách', `${cfg.daily_budget ? formatMoney(cfg.daily_budget.amount_minor, 'VND') + '/ngày' : 'Không giới hạn ngày'} · ${cfg.per_task_budget ? formatMoney(cfg.per_task_budget.amount_minor, 'VND') + '/tác vụ' : 'không giới hạn tác vụ'}`],
    ['Phụ trách sự cố', o.members.find((m: any) => m.id === cfg.escalation_owner)?.name ?? 'Chưa chọn'],
  ];
  const valid = !Object.keys(validate(cfg)).length;

  return (
    <div>
      <PageHeader
        title="Thiết lập agent"
        code="S14"
        description="Cấu hình agent video: nhiệm vụ, kiến thức, skill, phong cách, kênh, lịch chạy, quyền và ngân sách. Mỗi lần lưu tạo một phiên bản cấu hình."
        crumbs={[{ label: 'Quản lý agent', to: '/agents' }, { label: a.name, to: `/agents/${id}` }, { label: 'Thiết lập' }]}
        renderLink={crumb}
        extra={<div className="flex flex-wrap items-center gap-2"><StatusBadge kind="agent" status={a.status} />{a.config_version && <Badge tone="neutral">Cấu hình v{a.config_version}</Badge>}{a.is_demo && <Badge tone="muted">Demo</Badge>}</div>}
        actions={<Button icon={<ArrowLeft className="size-4" />} onClick={() => nav(keep(`/agents/${id}`))}>Về chi tiết agent</Button>}
      />
      <Card className="mb-5 p-3"><Stepper steps={STEPS} current={step} onSelect={(i) => setU({ step: String(i) })} done={(i) => i < step} /></Card>
      <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
        <Card className="min-w-0 p-5">
          {step === 0 && (
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Tên agent" required htmlFor="c-name" error={fe('name')}><Input id="c-name" value={cfg.name ?? ''} maxLength={100} onChange={(e) => set({ name: e.target.value })} /></Field>
              <Field label="Loại" htmlFor="c-type" hint="Loại agent cố định sau khi tạo"><Input id="c-type" value={agentTypeLabel(a.agent_type, o.types)} disabled /></Field>
              <Field label="Mục tiêu" required htmlFor="c-goal" error={fe('goal')} className="md:col-span-2"><Textarea id="c-goal" value={cfg.goal ?? ''} onChange={(e) => set({ goal: e.target.value })} /></Field>
              <div className="grid gap-3 md:col-span-2 md:grid-cols-3">{Object.entries(AGENT_MODE_LABELS).map(([k, label]) => <Choice key={k} active={cfg.mode === k} onClick={() => set({ mode: k })} title={label} desc={MODE_DESC[k]} />)}</div>
              {cfg.mode === 'policy_publish' && <p className="rounded-input bg-amber-50 px-3 py-2 text-[13px] text-warning md:col-span-2">Đăng tự động chỉ có hiệu lực khi kênh có chính sách đăng bật rõ (Cài đặt, Chính sách đăng). Mặc định tắt.</p>}
            </div>
          )}
          {step === 1 && (
            <Field label="Nguồn kiến thức (tài liệu, quy tắc, URL đã có quyền dùng)" htmlFor="c-kn"><StringList value={cfg.knowledge_refs ?? []} placeholder="Ví dụ: Quy tắc nội dung thương hiệu" onChange={(v) => set({ knowledge_refs: v })} /></Field>
          )}
          {step === 2 && (
            <div className="grid gap-5">
              <Field label="Workflow" required htmlFor="c-wf" error={fe('workflow_version_id')} hint="Đồ thị bước có phiên bản; mỗi lần chạy lưu bản chụp đồ thị">
                <Select id="c-wf" value={cfg.workflow_version_id ?? ''} placeholder="Chọn workflow" onChange={(e) => set({ workflow_version_id: e.target.value || null })} options={o.workflows.map((w: any) => ({ value: w.id, label: `${w.label ?? w.workflow_key} v${w.version_number}` }))} />
              </Field>
              <div>
                <p className="mb-2 text-[13px] font-medium">Skill (mỗi skill chọn một phiên bản; agent khoá phiên bản đã chọn)</p>
                {fe('skill_version_ids') && <p className="mb-2 text-[12px] text-danger">{fe('skill_version_ids')}</p>}
                <div className="divide-y divide-line rounded-card border border-line">
                  {[...skillGroups.entries()].map(([name, vers]) => {
                    const chosen = vers.find((x) => selectedSkills.includes(x.id));
                    const newest = vers.filter((x) => x.status === 'released').sort((x, y) => y.version_number - x.version_number)[0];
                    return (
                      <div key={name} className="grid gap-2 p-3 md:grid-cols-[1fr_240px] md:items-center">
                        <div>
                          <p className="text-sm font-medium">{name}</p>
                          {chosen && newest && newest.version_number > chosen.version_number && <p className="text-[12px] text-warning">Có bản phát hành mới v{newest.version_number}; agent giữ v{chosen.version_number} tới khi bạn chuyển (thao tác có log).</p>}
                        </div>
                        <Select aria-label={`Phiên bản ${name}`} value={chosen?.id ?? ''} placeholder="Không dùng" onChange={(e) => pickSkill(name, e.target.value)} options={vers.map((x: any) => ({ value: x.id, label: `v${x.version_number} · ${x.status === 'released' ? 'đã phát hành' : 'đang kiểm thử'}` }))} />
                      </div>
                    );
                  })}
                  {!skillGroups.size && <p className="p-3 text-[13px] text-muted">Chưa có skill đã phát hành. <KLink to="/skills" className="text-primary underline">Mở thư viện skill</KLink></p>}
                </div>
              </div>
            </div>
          )}
          {step === 3 && (
            <div className="grid gap-3">
              <Field label="Phiên bản phong cách" htmlFor="c-style" error={fe('style_version_id')} hint="Kích hoạt cần phong cách đã phát hành; bỏ trống dùng mặc định hệ thống">
                <Select id="c-style" value={cfg.style_version_id ?? ''} placeholder="Mặc định hệ thống" onChange={(e) => set({ style_version_id: e.target.value || null })} options={o.styles.map((s: any) => ({ value: s.id, label: `${s.name} v${s.version_label}${s.status === 'released' ? '' : ' (bản nháp)'}` }))} />
              </Field>
              <p className="text-[13px] text-muted">Giá trị cuối kế thừa theo thứ tự hệ thống → thương hiệu → kênh → phong cách → agent → nhiệm vụ. Trường đã khoá ở cấp trên không bị ghi đè.</p>
            </div>
          )}
          {step === 4 && (
            <fieldset>
              <legend className="mb-2 text-[13px] font-medium">Kênh đích <span className="text-danger">*</span></legend>
              {fe('target_channels') && <p className="mb-2 text-[12px] text-danger">{fe('target_channels')}</p>}
              <div className="grid gap-2 md:grid-cols-2">
                {o.channels.map((c: any) => (
                  <label key={c.id} className={cx('flex cursor-pointer items-center gap-3 rounded-input border p-3', cfg.target_channels?.includes(c.id) ? 'border-primary bg-blue-50/50' : 'border-line')}>
                    <input type="checkbox" className="size-4" checked={!!cfg.target_channels?.includes(c.id)} onChange={(e) => set({ target_channels: e.target.checked ? [...(cfg.target_channels ?? []), c.id] : (cfg.target_channels ?? []).filter((x: string) => x !== c.id) })} />
                    <PlatformBadge platform={c.platform} />
                    <span className="min-w-0 flex-1 text-sm"><span className="font-medium">{c.name}</span><br /><span className="text-[12px] text-muted">{c.brand_name}</span></span>
                    {c.status !== 'active' && <Badge tone="danger">{c.status === 'disconnected' ? 'Mất kết nối' : c.status}</Badge>}
                  </label>
                ))}
              </div>
              <p className="mt-2 text-[12px] text-muted">Tần suất của kênh không đồng nghĩa số bài được phép đăng khi chưa có quyền xuất bản.</p>
            </fieldset>
          )}
          {step === 5 && (
            <div className="grid gap-4">
              <div className="grid gap-3 md:grid-cols-3">
                <Choice active={cfg.trigger?.type === 'manual'} onClick={() => set({ trigger: { type: 'manual' } })} title="Thủ công" desc="Chỉ chạy khi được giao hoặc bấm chạy" />
                <Choice active={cfg.trigger?.type === 'schedule'} onClick={() => set({ trigger: { type: 'schedule', cron: cfg.trigger?.cron ?? '0 9 * * *', description: cfg.trigger?.description ?? 'Hằng ngày 09:00' } })} title="Theo lịch" desc="Biểu thức cron theo múi giờ agent" />
                <Choice active={cfg.trigger?.type === 'opportunity'} onClick={() => set({ trigger: { type: 'opportunity', min_priority: cfg.trigger?.min_priority ?? 60 } })} title="Theo cơ hội" desc="Nhận cơ hội có điểm ưu tiên từ ngưỡng" />
              </div>
              {cfg.trigger?.type === 'schedule' && (
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label="Biểu thức cron" required htmlFor="c-cron" error={fe('trigger')} hint="Ví dụ 0 9,19 * * * là 09:00 và 19:00 hằng ngày"><Input id="c-cron" className="font-mono" value={cfg.trigger.cron ?? ''} onChange={(e) => set({ trigger: { ...cfg.trigger, cron: e.target.value } })} /></Field>
                  <Field label="Mô tả" htmlFor="c-cron-d"><Input id="c-cron-d" value={cfg.trigger.description ?? ''} onChange={(e) => set({ trigger: { ...cfg.trigger, description: e.target.value } })} /></Field>
                  <NotImplemented className="md:col-span-2" reason="Bộ lập lịch tự tạo lần chạy theo cron chưa bật trong bản này; lịch được lưu vào cấu hình và chạy được bằng tay." />
                </div>
              )}
              {cfg.trigger?.type === 'opportunity' && (
                <Field label="Điểm ưu tiên tối thiểu (0 đến 100)" htmlFor="c-minp"><Input id="c-minp" type="number" min={0} max={100} value={cfg.trigger.min_priority ?? 60} onChange={(e) => set({ trigger: { ...cfg.trigger, min_priority: Number(e.target.value) } })} /></Field>
              )}
              <Field label="Múi giờ" htmlFor="c-tz"><Select id="c-tz" value={cfg.timezone ?? 'Asia/Ho_Chi_Minh'} onChange={(e) => set({ timezone: e.target.value })} options={['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'UTC'].map((v) => ({ value: v, label: v }))} /></Field>
            </div>
          )}
          {step === 6 && (
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Ngân sách tối đa mỗi ngày (VNĐ)" htmlFor="c-daily" hint="Bỏ trống: không đặt hạn mức ngày cho agent (vẫn áp dụng hạn mức workspace)"><Input id="c-daily" type="number" min={0} step={1000} value={money(cfg.daily_budget)} onChange={(e) => setMoney('daily_budget', e.target.value)} /></Field>
              <Field label="Ngân sách tối đa mỗi tác vụ (VNĐ)" htmlFor="c-task"><Input id="c-task" type="number" min={0} step={1000} value={money(cfg.per_task_budget)} onChange={(e) => setMoney('per_task_budget', e.target.value)} /></Field>
              <Field label="Số tác vụ chạy song song" required htmlFor="c-conc" error={fe('concurrency_limit')}><Select id="c-conc" value={String(cfg.concurrency_limit ?? 1)} onChange={(e) => set({ concurrency_limit: Number(e.target.value) })} options={[1, 2, 3, 4, 5, 8, 10].map((n) => ({ value: String(n), label: String(n) }))} /></Field>
              <Field label="Số lần thử lại khi lỗi tạm thời" htmlFor="c-retry"><Select id="c-retry" value={String(cfg.retry_policy?.max_retries ?? 2)} onChange={(e) => set({ retry_policy: { ...(cfg.retry_policy ?? {}), max_retries: Number(e.target.value), backoff: 'exponential' } })} options={[0, 1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))} /></Field>
              <Field label="Người phụ trách sự cố" required htmlFor="c-esc" error={fe('escalation_owner')}><Select id="c-esc" value={cfg.escalation_owner ?? ''} placeholder="Chọn người" onChange={(e) => set({ escalation_owner: e.target.value || null })} options={o.members.map((m: any) => ({ value: m.id, label: m.name }))} /></Field>
              <Field label="Hạn duyệt (giờ)" htmlFor="c-sla"><Input id="c-sla" type="number" min={1} max={168} value={cfg.approval_policy?.sla_hours ?? 24} onChange={(e) => set({ approval_policy: { ...cfg.approval_policy, sla_hours: Number(e.target.value) } })} /></Field>
              <fieldset className="md:col-span-2">
                <legend className="mb-2 text-[13px] font-medium">Cổng duyệt</legend>
                <div className="flex flex-wrap gap-4">{(['idea', 'video', 'publication'] as const).map((gk) => <Checkbox key={gk} label={GATE_LABELS[gk]} checked={!!cfg.approval_policy?.gates?.includes(gk)} disabled={gk === 'video'} onChange={(e) => set({ approval_policy: { ...cfg.approval_policy, gates: e.target.checked ? [...(cfg.approval_policy?.gates ?? []), gk] : (cfg.approval_policy?.gates ?? []).filter((x: string) => x !== gk) } })} />)}</div>
                <p className="mt-1 text-[12px] text-muted">Cổng duyệt video luôn bật; agent không tự xuất bản khi chưa duyệt.</p>
              </fieldset>
              <fieldset className="md:col-span-2">
                <legend className="mb-2 text-[13px] font-medium">Người duyệt</legend>
                <div className="flex flex-wrap gap-4">{o.members.filter((m: any) => ['owner', 'manager', 'reviewer'].includes(m.role)).map((m: any) => <Checkbox key={m.id} label={m.name} checked={!!cfg.approval_policy?.reviewer_ids?.includes(m.id)} onChange={(e) => set({ approval_policy: { ...cfg.approval_policy, reviewer_ids: e.target.checked ? [...(cfg.approval_policy?.reviewer_ids ?? []), m.id] : (cfg.approval_policy?.reviewer_ids ?? []).filter((x: string) => x !== m.id) } })} />)}</div>
              </fieldset>
            </div>
          )}
          {step === 7 && (
            <div className="grid gap-4">
              <p className="text-[13px] text-muted">Chạy thử tạo một lần chạy loại "Chạy thử" với cấu hình đã lưu, có chi phí thật theo nhà cung cấp và dừng tại cổng duyệt. Chi phí dưới đây là ước tính.</p>
              {estimate.data ? (
                <div className="rounded-card border border-line">
                  <ul className="divide-y divide-line text-[13px]">
                    {estimate.data.items.map((i: any) => <li key={i.step} className="flex justify-between gap-3 px-4 py-2"><span>{i.step} <span className="text-muted">({i.basis})</span></span><span className="font-medium">{formatMoney(i.amount_minor, i.currency)}</span></li>)}
                  </ul>
                  <div className="flex justify-between border-t border-line px-4 py-2 font-semibold"><span>Tổng ước tính</span><span>{estimate.data.totals.map((t: any) => formatMoney(t.amount_minor, t.currency)).join(' + ') || formatMoney(0, 'VND')}</span></div>
                  {estimate.data.missing_capabilities.length > 0 && <p className="border-t border-line px-4 py-2 text-[13px] text-danger">Chưa có kết nối cho: {estimate.data.missing_capabilities.map((c: string) => CAPABILITY_LABELS[c] ?? c).join(', ')}; bước tương ứng sẽ lỗi.</p>}
                </div>
              ) : estimate.error ? <ErrorState error={estimate.error} /> : <LoadingState rows={2} />}
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="primary" icon={<Play className="size-4" />} loading={busy === 'test'} disabledReason={deny('production.run', dirty ? 'Lưu cấu hình trước khi chạy thử' : !valid ? 'Cấu hình chưa đủ' : null)} onClick={runTest}>Chạy thử</Button>
                {testRun && <KLink to={`/agents/runs/${testRun}`} className="text-sm font-medium text-primary hover:underline">Xem lần chạy thử</KLink>}
              </div>
            </div>
          )}
          {step === 8 && (
            <div className="grid gap-4">
              {dirty && <p className="rounded-input bg-amber-50 px-3 py-2 text-[13px] text-warning">Có thay đổi chưa lưu; kiểm tra dưới đây theo cấu hình đã lưu.</p>}
              <div>
                <p className="mb-2 font-medium">Điều kiện kích hoạt</p>
                {a.activation.blockers.length ? (
                  <ul className="space-y-1.5 text-[13px]">{a.activation.blockers.map((b: string) => <li key={b} className="flex items-start gap-2 text-danger"><XCircle className="mt-0.5 size-4 shrink-0" />{b}</li>)}</ul>
                ) : <p className="flex items-center gap-2 text-[13px] text-success"><CheckCircle2 className="size-4" /> Đủ điều kiện kích hoạt</p>}
                {a.activation.warnings.length > 0 && <ul className="mt-2 space-y-1.5 text-[13px]">{a.activation.warnings.map((w: string) => <li key={w} className="flex items-start gap-2 text-warning"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{w}</li>)}</ul>}
              </div>
              <div className="text-[13px] text-muted">Công cụ cần: {a.activation.required.map((c: string) => CAPABILITY_LABELS[c] ?? c).join(', ') || 'không'} · có kết nối: {a.activation.available.map((c: string) => CAPABILITY_LABELS[c] ?? c).join(', ') || 'chưa có'}</div>
              <Button variant="primary" className="self-start" icon={<Rocket className="size-4" />} loading={busy === 'activate'} disabledReason={deny('versions.release', a.status === 'active' ? 'Agent đang hoạt động' : dirty ? 'Lưu cấu hình trước' : a.activation.blockers.length ? 'Còn điều kiện chưa đạt' : null)} onClick={activate}>Kích hoạt agent</Button>
            </div>
          )}
        </Card>
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader title="Tóm tắt cấu hình" actions={valid ? <Badge tone="success" dot>Hợp lệ</Badge> : <Badge tone="warning" dot>Chưa đủ</Badge>} />
            <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 px-5 pb-4 text-[13px]">
              {summaryRows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
            </dl>
          </Card>
          <Card className="p-4">
            <Field label="Ghi chú thay đổi" htmlFor="c-note"><Input id="c-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ví dụ: chuyển skill kịch bản sang v2" /></Field>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button icon={<Save className="size-4" />} loading={busy === 'draft'} disabledReason={deny('drafts.create', dirty ? null : 'Chưa có thay đổi')} onClick={() => save(true)}>Lưu nháp</Button>
              <Button variant="primary" loading={busy === 'save'} disabledReason={deny('drafts.create', dirty ? null : 'Chưa có thay đổi')} onClick={() => save(false)}>Lưu cấu hình</Button>
            </div>
            {dirty && <p className="mt-2 text-[12px] text-warning">Có thay đổi chưa lưu</p>}
          </Card>
        </div>
      </div>
      <div className="mt-4 hidden justify-between md:flex">
        <Button disabled={step === 0} onClick={() => setU({ step: String(step - 1) })}>Bước trước</Button>
        <Button disabled={step === STEPS.length - 1} onClick={() => setU({ step: String(step + 1) })}>Bước tiếp</Button>
      </div>
      <MobileActionBar>
        <Button className="flex-1" onClick={() => save(true)} loading={busy === 'draft'} disabledReason={dirty ? null : 'Chưa có thay đổi'}>Lưu nháp</Button>
        <Button variant="primary" className="flex-1" disabled={step === STEPS.length - 1} onClick={() => setU({ step: String(step + 1) })}>Tiếp</Button>
      </MobileActionBar>
    </div>
  );
}
