import { AGENT_TYPE_LABELS, PLATFORM_LABELS, STATUS_LABELS } from '@tva/contracts';
import {
  Badge, Button, Card, CardHeader, ConfirmDialog, DemoBadge, EmptyState, ErrorState, Field, formatCompact, formatDateTime, formatNumber, formatRelative, Input, KeyValue, LoadingState, MobileActionBar, NotImplemented, PageHeader, PlatformBadge, Select, StatusBadge, Tabs, Textarea, useToast,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Bot, CalendarDays, Link2, Plus, Save, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, errorText, useApi } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { BrandAvatar, CapabilityList, ConnectionBadge, fieldError, Sparkline, TIMEZONES } from './components';

type Pillar = { name: string; description?: string | null; share?: number | null; active: boolean };
type Plan = {
  pillars: Pillar[];
  funnel: { awareness: number; nurture: number; conversion: number };
  frequency_per_week: number;
  preferred_hours: string[];
  style_id?: string | null;
  goals: { followers_target?: number | null; views_target?: number | null; engagement_rate_target?: number | null; videos_target?: number | null; window_days: number };
};
type FormState = { name: string; handle: string; external_id: string; language: string; timezone: string; audience: string; goal: string; content_plan: Plan };

function toForm(c: any): FormState {
  return {
    name: c.name ?? '',
    handle: c.handle ?? '',
    external_id: c.external_id ?? '',
    language: c.language ?? 'vi',
    timezone: c.timezone ?? 'Asia/Ho_Chi_Minh',
    audience: c.audience ?? '',
    goal: c.goal ?? '',
    content_plan: { ...c.content_plan, goals: { window_days: 30, ...(c.content_plan?.goals ?? {}) } },
  };
}

const TABS = [
  { value: 'profile', label: 'Hồ sơ' },
  { value: 'goals', label: 'Mục tiêu' },
  { value: 'content', label: 'Nội dung' },
  { value: 'schedule', label: 'Lịch' },
  { value: 'agents', label: 'Agent' },
  { value: 'performance', label: 'Hiệu quả' },
  { value: 'connection', label: 'Kết nối' },
] as const;
type Tab = (typeof TABS)[number]['value'];

export default function ChannelDetailPage() {
  const { id = '' } = useParams();
  const [u, setU] = useUrlState({ tab: 'content' });
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const deny = useDenyReason();
  const q = useApi<any>(['channel', id], `/channels/${id}`);
  const [form, setForm] = useState<FormState | null>(null);
  const [base, setBase] = useState<FormState | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [revOverride, setRevOverride] = useState<number | null>(null);
  const [conflict, setConflict] = useState<any>(null);

  useEffect(() => {
    if (q.data) {
      const f = toForm(q.data);
      setForm(f);
      setBase(f);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data?.revision, q.data?.id]);

  const dirty = !!form && JSON.stringify(form) !== JSON.stringify(base);
  useUnsavedChanges(dirty && !busy);
  const c = q.data;
  const readOnly = !!deny('brands.manage') || c?.status === 'archived';

  const save = async () => {
    if (!form || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const t = (s: string) => (s.trim() ? s.trim() : null);
      const data: any = { ...form, handle: t(form.handle), external_id: t(form.external_id), audience: t(form.audience), goal: t(form.goal) };
      const res = await api.patch(`/channels/${id}`, { expected_revision: revOverride ?? c.revision, data });
      setRevOverride(null);
      setConflict(null);
      await qc.invalidateQueries({ queryKey: ['channel', id] });
      qc.invalidateQueries({ queryKey: ['channels'] });
      toast({ tone: 'success', title: 'Đã lưu thay đổi kênh', body: res.name });
    } catch (e) {
      const ae = e as ApiError;
      setErr(ae);
      if (ae.status === 409) setConflict(ae.details?.current ?? {});
      toast({ tone: 'error', title: ae.status === 409 ? 'Kênh đã được người khác sửa' : 'Chưa lưu được', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  if (q.isPending) return <LoadingState rows={6} />;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>;
  if (!form) return null;
  const tab = (TABS.some((t) => t.value === u.tab) ? u.tab : 'content') as Tab;
  const editableTab = tab === 'profile' || tab === 'goals' || tab === 'content';
  const saveBtn = (
    <Button variant="primary" icon={<Save className="size-4" />} onClick={save} loading={busy} disabledReason={readOnly ? 'Không có quyền hoặc kênh đã lưu trữ' : !dirty ? 'Chưa có thay đổi' : null}>
      Lưu thay đổi
    </Button>
  );

  return (
    <div>
      <PageHeader
        title="Chi tiết kênh"
        code="S03"
        crumbs={[{ label: 'Thương hiệu & kênh', to: keep('/brands') }, { label: c.brand?.name ?? 'Thương hiệu', to: keep(`/brands/${c.brand_id}`) }, { label: c.name }]}
        renderLink={(to, children) => <Link to={to} className="hover:text-primary">{children}</Link>}
        actions={
          <>
            <Button icon={<ArrowLeft className="size-4" />} onClick={() => nav(-1)}>Quay lại</Button>
            <div className="hidden md:block">{saveBtn}</div>
          </>
        }
      />

      <Card className="mb-4 flex flex-col gap-4 p-5 lg:flex-row lg:items-center">
        <div className="flex min-w-0 items-center gap-4">
          <BrandAvatar name={c.name} size={72} className="rounded-full" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold">{c.name}</h2>
              {c.is_demo && <DemoBadge />}
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted">
              <PlatformBadge platform={c.platform} /> {c.handle ?? 'Chưa có định danh'}
              {c.external_id_label && <span className="rounded bg-slate-100 px-1.5 text-[11px]">ID: {c.external_id_label}</span>}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
              <StatusBadge kind="channel" status={c.status} />
              <ConnectionBadge status={c.connection?.status} />
              <span className="text-muted">Đồng bộ cuối: {c.performance.synced_at ? formatDateTime(c.performance.synced_at, c.timezone) : 'chưa có'}</span>
            </div>
          </div>
        </div>
        <div className="grid flex-1 grid-cols-2 gap-3 lg:ml-auto lg:max-w-xl lg:grid-cols-3">
          <Stat label="Người theo dõi" value={c.performance.followers == null ? null : formatNumber(c.performance.followers)} reason={c.performance.followers_reason} />
          <Stat label="Tăng 30 ngày" value={c.performance.followers_growth_30d == null ? null : `${c.performance.followers_growth_30d >= 0 ? '+' : ''}${formatNumber(c.performance.followers_growth_30d)}`} />
          <Stat label="Tổng lượt xem bản đăng" value={c.performance.views_total == null ? null : formatCompact(Number(c.performance.views_total))} reason={c.performance.views_reason} />
        </div>
      </Card>

      {c.blocked_actions?.length > 0 && (
        <div role="alert" className="mb-4 flex gap-2 rounded-card border border-amber-200 bg-amber-50 p-3 text-[13px] text-warning">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div>{c.blocked_actions.map((b: string) => <p key={b}>{b}</p>)}</div>
        </div>
      )}
      {conflict && (
        <div className="mb-4 rounded-card border border-amber-300 bg-amber-50 p-3 text-[13px]">
          <p className="font-semibold text-warning">Kênh đã được cập nhật trên máy chủ (revision {conflict.revision}). Thay đổi của bạn vẫn còn trên form.</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => { setConflict(null); setRevOverride(null); q.refetch(); }}>Tải bản máy chủ</Button>
            <Button size="sm" variant="primary" onClick={() => { setRevOverride(conflict.revision); setConflict(null); }}>Giữ nội dung của tôi rồi lưu lại</Button>
          </div>
        </div>
      )}

      <Card className="mb-4">
        <Tabs tabs={TABS.map((t) => ({ ...t, count: t.value === 'agents' ? c.assignments.length : t.value === 'schedule' ? c.upcoming.length : undefined }))} value={tab} onChange={(v) => setU({ tab: v })} className="px-3" />
      </Card>

      <fieldset disabled={busy || (editableTab && readOnly)} className="min-w-0">
        {tab === 'profile' && <ProfileTab form={form} setForm={setForm} err={err} brand={c.brand} />}
        {tab === 'goals' && <GoalsTab form={form} setForm={setForm} err={err} />}
        {tab === 'content' && <ContentTab form={form} setForm={setForm} err={err} channel={c} />}
      </fieldset>
      {tab === 'schedule' && <ScheduleTab c={c} />}
      {tab === 'agents' && <AgentsTab c={c} readOnly={readOnly} />}
      {tab === 'performance' && <PerformanceTab c={c} />}
      {tab === 'connection' && <ConnectionTab c={c} />}
      {editableTab && readOnly && <p className="mt-3 text-[13px] text-muted">Bạn chỉ có quyền xem kênh này.</p>}

      {editableTab && <MobileActionBar>{saveBtn}</MobileActionBar>}
    </div>
  );
}

function Stat({ label, value, reason }: { label: string; value: string | null; reason?: string | null }) {
  return (
    <div className="rounded-input border border-line px-3 py-2">
      <p className="text-[12px] text-muted">{label}</p>
      <p className={value == null ? 'text-[13px] text-muted' : 'text-lg font-bold'} title={value == null ? reason ?? undefined : undefined}>{value ?? 'Chưa có dữ liệu'}</p>
    </div>
  );
}

type TabProps = { form: FormState; setForm: (f: FormState) => void; err: unknown };

function ProfileTab({ form, setForm, err, brand }: TabProps & { brand: any }) {
  const set = (k: keyof FormState) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <Card className="p-5">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Tên kênh" required htmlFor="ch-name" error={fieldError(err, 'name')}><Input id="ch-name" value={form.name} onChange={set('name')} maxLength={100} /></Field>
        <Field label="Thương hiệu" htmlFor="ch-brand"><Input id="ch-brand" value={brand?.name ?? ''} disabled /></Field>
        <Field label="Định danh hiển thị" htmlFor="ch-handle"><Input id="ch-handle" value={form.handle} onChange={set('handle')} /></Field>
        <Field label="ID tài khoản trên nền tảng" htmlFor="ch-ext" hint="Nhập tay luôn gắn nhãn thủ công, chưa xác minh. Chỉ adapter đã kết nối mới xác nhận được."><Input id="ch-ext" value={form.external_id} onChange={set('external_id')} /></Field>
        <Field label="Ngôn ngữ" htmlFor="ch-lang"><Select id="ch-lang" value={form.language} options={[{ value: 'vi', label: 'Tiếng Việt' }, { value: 'en', label: 'Tiếng Anh' }]} onChange={set('language')} /></Field>
        <Field label="Múi giờ" htmlFor="ch-tz" error={fieldError(err, 'timezone')} hint="Lịch hiển thị theo múi giờ kênh; hệ thống lưu UTC"><Select id="ch-tz" value={form.timezone} options={[...new Set([form.timezone, ...TIMEZONES])].map((t) => ({ value: t, label: t }))} onChange={set('timezone')} /></Field>
        <Field label="Khách hàng mục tiêu" htmlFor="ch-aud" className="md:col-span-2" error={fieldError(err, 'audience')}><Textarea id="ch-aud" value={form.audience} onChange={set('audience')} maxLength={500} /></Field>
      </div>
    </Card>
  );
}

function GoalsTab({ form, setForm, err }: TabProps) {
  const g = form.content_plan.goals;
  const setG = (k: keyof Plan['goals']) => (e: { target: { value: string } }) => setForm({ ...form, content_plan: { ...form.content_plan, goals: { ...g, [k]: e.target.value === '' ? null : Number(e.target.value) } } });
  return (
    <Card className="p-5">
      <Field label="Mục tiêu kênh (mô tả)" htmlFor="ch-goal" error={fieldError(err, 'goal')}><Textarea id="ch-goal" value={form.goal} onChange={(e) => setForm({ ...form, goal: e.target.value })} maxLength={1000} /></Field>
      <div className="mt-4 grid gap-4 md:grid-cols-5">
        <Field label="Chu kỳ (ngày)" htmlFor="g-win"><Input id="g-win" type="number" min={1} max={365} value={g.window_days ?? 30} onChange={(e) => setForm({ ...form, content_plan: { ...form.content_plan, goals: { ...g, window_days: Number(e.target.value) || 30 } } })} /></Field>
        <Field label="Tăng người theo dõi" htmlFor="g-f"><Input id="g-f" type="number" min={0} value={g.followers_target ?? ''} onChange={setG('followers_target')} /></Field>
        <Field label="Tổng lượt xem" htmlFor="g-v"><Input id="g-v" type="number" min={0} value={g.views_target ?? ''} onChange={setG('views_target')} /></Field>
        <Field label="Tỉ lệ tương tác (%)" htmlFor="g-e"><Input id="g-e" type="number" min={0} max={100} step="0.1" value={g.engagement_rate_target ?? ''} onChange={setG('engagement_rate_target')} /></Field>
        <Field label="Số video mục tiêu" htmlFor="g-n"><Input id="g-n" type="number" min={0} value={g.videos_target ?? ''} onChange={setG('videos_target')} /></Field>
      </div>
      {fieldError(err, 'content_plan.goals') && <p className="mt-2 text-[12px] text-danger">{fieldError(err, 'content_plan.goals')}</p>}
      <p className="mt-3 text-[12px] text-muted">Mục tiêu dùng để đối chiếu hiệu quả; không phải cam kết kết quả.</p>
    </Card>
  );
}

function ContentTab({ form, setForm, err, channel }: TabProps & { channel: any }) {
  const keep = useKeepGlobal();
  const plan = form.content_plan;
  const setPlan = (p: Partial<Plan>) => setForm({ ...form, content_plan: { ...plan, ...p } });
  const styles = useApi<any>(['styles', 'lite'], '/styles?limit=100');
  const styleRows: any[] = Array.isArray(styles.data) ? styles.data : [];
  const shareSum = plan.pillars.reduce((s, p) => s + (p.share ?? 0), 0);
  const funnelSum = plan.funnel.awareness + plan.funnel.nurture + plan.funnel.conversion;
  const [hour, setHour] = useState('');
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="space-y-4 xl:col-span-2">
        <Card>
          <CardHeader title="Trụ cột nội dung" subtitle="Chủ đề chính và tỉ lệ phân bổ" actions={<Button size="sm" icon={<Plus className="size-4" />} onClick={() => setPlan({ pillars: [...plan.pillars, { name: '', description: '', share: null, active: true }] })}>Thêm trụ cột</Button>} />
          <div className="overflow-x-auto px-5 pb-4">
            {plan.pillars.length ? (
              <table className="w-full min-w-[560px] text-sm">
                <thead><tr className="border-b border-line text-left text-[12px] text-muted"><th className="py-2">#</th><th className="py-2">Trụ cột</th><th className="py-2">Mô tả</th><th className="w-24 py-2">Tỉ lệ %</th><th className="py-2">Áp dụng</th><th /></tr></thead>
                <tbody>
                  {plan.pillars.map((p, i) => {
                    const upd = (patch: Partial<Pillar>) => setPlan({ pillars: plan.pillars.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                    return (
                      <tr key={i} className="border-b border-line last:border-0">
                        <td className="py-2 pr-2 text-muted">{i + 1}</td>
                        <td className="py-2 pr-2"><Input aria-label={`Tên trụ cột ${i + 1}`} value={p.name} onChange={(e) => upd({ name: e.target.value })} invalid={!p.name.trim()} /></td>
                        <td className="py-2 pr-2"><Input aria-label={`Mô tả trụ cột ${i + 1}`} value={p.description ?? ''} onChange={(e) => upd({ description: e.target.value })} /></td>
                        <td className="py-2 pr-2"><Input aria-label={`Tỉ lệ trụ cột ${i + 1}`} type="number" min={0} max={100} value={p.share ?? ''} onChange={(e) => upd({ share: e.target.value === '' ? null : Number(e.target.value) })} /></td>
                        <td className="py-2 pr-2"><input type="checkbox" aria-label="Đang áp dụng" checked={p.active} onChange={(e) => upd({ active: e.target.checked })} className="size-4 accent-[var(--color-primary)]" /></td>
                        <td className="py-2"><button type="button" aria-label="Xoá trụ cột" className="rounded p-1 text-muted hover:bg-red-50 hover:text-danger" onClick={() => setPlan({ pillars: plan.pillars.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></button></td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot><tr><td /><td className="py-2 font-semibold">Tổng</td><td /><td className={`py-2 font-semibold ${plan.pillars.some((p) => p.share != null) && shareSum !== 100 ? 'text-danger' : ''}`}>{shareSum}%</td><td colSpan={2} /></tr></tfoot>
              </table>
            ) : (
              <EmptyState title="Chưa có trụ cột nội dung" />
            )}
            {fieldError(err, 'content_plan.pillars') && <p className="mt-2 text-[12px] text-danger">{fieldError(err, 'content_plan.pillars')}</p>}
          </div>
        </Card>
        <Card>
          <CardHeader title="Nội dung gần đây" subtitle="Video sản xuất hoặc đã đăng của kênh" actions={<Link to={keep(`/production?channel=${channel.id}`)} className="text-[13px] font-medium text-primary hover:underline">Xem tất cả</Link>} />
          {channel.recent_videos.length ? (
            <div className="overflow-x-auto px-5 pb-4">
              <table className="w-full min-w-[560px] text-sm">
                <thead><tr className="border-b border-line text-left text-[12px] text-muted"><th className="py-2">Video</th><th className="py-2">Agent</th><th className="py-2">Giai đoạn</th><th className="py-2">Bản đăng</th><th className="py-2 text-right">Lượt xem</th></tr></thead>
                <tbody>
                  {channel.recent_videos.map((v: any) => (
                    <tr key={v.id} className="border-b border-line last:border-0">
                      <td className="py-2 pr-3"><Link to={keep(`/production/videos/${v.id}`)} className="font-medium hover:text-primary">{v.title}</Link><p className="text-[12px] text-muted">{v.code}{v.is_demo ? ' · Demo' : ''}</p></td>
                      <td className="py-2 pr-3 text-[13px]">{v.agent_name ?? '-'}</td>
                      <td className="py-2 pr-3"><StatusBadge kind="video_stage" status={v.stage} /></td>
                      <td className="py-2 pr-3">{v.publication ? <StatusBadge kind="publication" status={v.publication.status} /> : <span className="text-[12px] text-muted">Chưa có</span>}</td>
                      <td className="py-2 text-right">{v.views == null ? <span className="text-[12px] text-muted">Chưa có dữ liệu</span> : formatNumber(Number(v.views))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState title="Kênh chưa có video" />
          )}
        </Card>
      </div>
      <div className="space-y-4">
        <Card className="p-5">
          <h3 className="mb-3 text-[15px] font-semibold">Phễu nội dung</h3>
          {(['awareness', 'nurture', 'conversion'] as const).map((k) => (
            <Field key={k} label={{ awareness: 'Nhận biết (%)', nurture: 'Nuôi dưỡng (%)', conversion: 'Chuyển đổi (%)' }[k]} htmlFor={`f-${k}`} className="mb-3">
              <Input id={`f-${k}`} type="number" min={0} max={100} value={plan.funnel[k]} onChange={(e) => setPlan({ funnel: { ...plan.funnel, [k]: Number(e.target.value) || 0 } })} />
            </Field>
          ))}
          <p className={`text-[12px] ${funnelSum === 100 ? 'text-muted' : 'text-danger'}`}>Tổng {funnelSum}% {funnelSum === 100 ? '' : '(phải bằng 100%)'}</p>
          {fieldError(err, 'content_plan.funnel') && <p className="text-[12px] text-danger">{fieldError(err, 'content_plan.funnel')}</p>}
        </Card>
        <Card className="p-5">
          <h3 className="mb-3 flex items-center gap-2 text-[15px] font-semibold"><CalendarDays className="size-4 text-primary" /> Lịch sản xuất và đăng</h3>
          <KeyValue items={[{ label: 'Múi giờ', value: form.timezone }]} className="mb-3" />
          <Field label="Tần suất mục tiêu (video/tuần)" htmlFor="freq" hint="Là mục tiêu kế hoạch, không phải số bài được phép đăng khi chưa có quyền xuất bản">
            <Input id="freq" type="number" min={0} max={100} value={plan.frequency_per_week} onChange={(e) => setPlan({ frequency_per_week: Number(e.target.value) || 0 })} />
          </Field>
          <div className="mt-3">
            <p className="mb-1.5 text-[13px] font-medium">Giờ ưu tiên</p>
            <div className="flex flex-wrap gap-1.5">
              {plan.preferred_hours.map((h) => (
                <button key={h} type="button" onClick={() => setPlan({ preferred_hours: plan.preferred_hours.filter((x) => x !== h) })} className="rounded-md border border-line bg-slate-50 px-2 py-0.5 text-[13px] hover:border-danger hover:text-danger" aria-label={`Bỏ giờ ${h}`}>{h} ×</button>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <Input aria-label="Thêm giờ ưu tiên" type="time" value={hour} onChange={(e) => setHour(e.target.value)} className="w-32" />
              <Button size="sm" onClick={() => { if (/^\d{2}:\d{2}$/.test(hour) && !plan.preferred_hours.includes(hour)) setPlan({ preferred_hours: [...plan.preferred_hours, hour].sort() }); setHour(''); }}>Thêm giờ</Button>
            </div>
          </div>
        </Card>
        <Card className="p-5">
          <h3 className="mb-3 flex items-center gap-2 text-[15px] font-semibold"><Bot className="size-4 text-primary" /> Phong cách và agent</h3>
          <Field label="Phong cách mặc định" htmlFor="style">
            {styles.isError ? (
              <p className="text-[12px] text-muted">Chưa tải được thư viện phong cách.</p>
            ) : (
              <Select id="style" value={plan.style_id ?? ''} placeholder="Chưa chọn" options={styleRows.map((s) => ({ value: s.id, label: s.name }))} onChange={(e) => setPlan({ style_id: e.target.value || null })} />
            )}
          </Field>
          <p className="mt-3 text-[13px] text-muted">Agent phân công: {channel.assignments.length ? channel.assignments.map((a: any) => a.agent_name).join(', ') : 'chưa có'} (quản lý ở tab Agent).</p>
        </Card>
      </div>
    </div>
  );
}

function ScheduleTab({ c }: { c: any }) {
  const keep = useKeepGlobal();
  return (
    <Card>
      <CardHeader title="Lịch đăng sắp tới" subtitle={`Hiển thị theo múi giờ kênh ${c.timezone}; chỉ xem. Đổi lịch ở màn Lịch đăng.`} actions={<Link to={keep(`/calendar?channel=${c.id}`)} className="text-[13px] font-medium text-primary hover:underline">Mở lịch đăng</Link>} />
      {c.upcoming.length ? (
        <ul className="divide-y divide-line px-5 pb-4">
          {c.upcoming.map((p: any) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="w-40 shrink-0 text-[13px]">
                <p className="font-semibold">{p.scheduled_at ? formatDateTime(p.scheduled_at, c.timezone) : 'Chưa đặt giờ'}</p>
                <p className="text-muted">{p.mode === 'manual' ? 'Đăng thủ công' : 'Đăng trực tiếp'}</p>
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{p.video_title} <span className="text-[12px] text-muted">v{p.version_number}</span></p>
                <p className="line-clamp-1 text-[12px] text-muted">{p.caption ?? 'Chưa có caption'}</p>
              </div>
              <StatusBadge kind="publication" status={p.status} />
              {p.is_demo && <DemoBadge />}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title="Chưa có lịch đăng" description="Bản đăng được tạo từ video đã duyệt ở màn Duyệt & lịch đăng." />
      )}
    </Card>
  );
}

function AgentsTab({ c, readOnly }: { c: any; readOnly: boolean }) {
  const agents = useApi<any>(['agents', 'lite'], '/agents?limit=100');
  const agentRows: any[] = Array.isArray(agents.data) ? agents.data : [];
  const [form, setForm] = useState({ agent_id: '', task_type: '', topic: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const [remove, setRemove] = useState<any>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const keep = useKeepGlobal();
  const add = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post(`/channels/${c.id}/agents`, { agent_id: form.agent_id, task_type: form.task_type || null, topic: form.topic || null });
      setForm({ agent_id: '', task_type: '', topic: '' });
      await qc.invalidateQueries({ queryKey: ['channel', c.id] });
      toast({ tone: r.conflicts?.length ? 'warning' : 'success', title: 'Đã phân công agent', body: r.conflicts?.length ? `Cảnh báo trùng phạm vi: ${r.conflicts.map((x: any) => `${x.a} và ${x.b} (${x.reason})`).join('; ')}` : undefined });
    } catch (e) {
      setErr(e as ApiError);
      toast({ tone: 'error', title: 'Chưa phân công được', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const doRemove = async () => {
    try {
      await api.del(`/channels/${c.id}/agents/${remove.id}`);
      setRemove(null);
      qc.invalidateQueries({ queryKey: ['channel', c.id] });
    } catch (e) {
      toast({ tone: 'error', title: 'Không bỏ được phân công', body: errorText(e) });
    }
  };
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card className="xl:col-span-2">
        <CardHeader title="Agent được phân công" subtitle="Phân công theo loại nhiệm vụ hoặc chủ đề" />
        {c.assignment_conflicts?.length > 0 && (
          <div className="mx-5 mb-3 rounded-input border border-amber-200 bg-amber-50 p-3 text-[13px] text-warning">
            {c.assignment_conflicts.map((x: any, i: number) => <p key={i}>Trùng phạm vi: {x.a} và {x.b} ({x.reason})</p>)}
          </div>
        )}
        {c.assignments.length ? (
          <ul className="divide-y divide-line px-5 pb-4">
            {c.assignments.map((a: any) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                <Bot className="size-5 text-primary" />
                <div className="min-w-0 flex-1">
                  <Link to={keep(`/agents/${a.agent_id}`)} className="font-medium hover:text-primary">{a.agent_name}</Link>
                  <p className="text-[12px] text-muted">{AGENT_TYPE_LABELS[a.agent_type] ?? a.agent_type} · {a.task_type ? `Nhiệm vụ: ${a.task_type}` : 'Mọi nhiệm vụ'}{a.topic ? ` · Chủ đề: ${a.topic}` : ''}</p>
                </div>
                <StatusBadge kind="agent" status={a.agent_status} />
                <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} disabledReason={readOnly ? 'Không có quyền' : null} onClick={() => setRemove(a)}>Bỏ</Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="Chưa phân công agent" />
        )}
      </Card>
      <Card className="p-5">
        <h3 className="mb-3 text-[15px] font-semibold">Thêm phân công</h3>
        {agents.isError ? (
          <NotImplemented title="Chưa tải được danh sách agent" reason={agents.error?.message ?? 'Thử lại sau'} />
        ) : (
          <div className="space-y-3">
            <Field label="Agent" required htmlFor="as-agent" error={fieldError(err, 'agent_id')}>
              <Select id="as-agent" value={form.agent_id} placeholder="Chọn agent" options={agentRows.filter((a) => !a.archived_at).map((a) => ({ value: a.id, label: `${a.name} (${STATUS_LABELS.agent[a.status]?.label ?? a.status})` }))} onChange={(e) => setForm({ ...form, agent_id: e.target.value })} />
            </Field>
            <Field label="Loại nhiệm vụ" htmlFor="as-type" hint="Để trống: nhận mọi nhiệm vụ của kênh"><Input id="as-type" value={form.task_type} onChange={(e) => setForm({ ...form, task_type: e.target.value })} placeholder="ví dụ: tin tức, review" /></Field>
            <Field label="Chủ đề" htmlFor="as-topic"><Input id="as-topic" value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} /></Field>
            <Button variant="primary" className="w-full" onClick={add} loading={busy} disabledReason={readOnly ? 'Không có quyền' : !form.agent_id ? 'Chọn agent' : null}>Phân công</Button>
          </div>
        )}
      </Card>
      <ConfirmDialog open={!!remove} onClose={() => setRemove(null)} onConfirm={doRemove} title="Bỏ phân công agent?" description={`${remove?.agent_name ?? ''} sẽ không nhận việc mới của kênh này. Lần chạy đang dở không bị ảnh hưởng.`} confirmLabel="Bỏ phân công" tone="danger" />
    </div>
  );
}

function PerformanceTab({ c }: { c: any }) {
  const p = c.performance;
  const pts = useMemo(() => p.series.map((s: any) => ({ t: s.observed_at, v: s.followers })), [p.series]);
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card className="p-5 xl:col-span-2">
        <h3 className="text-[15px] font-semibold">Người theo dõi theo thời gian</h3>
        <p className="mb-3 text-[12px] text-muted">Nguồn: {p.source ?? 'chưa có'} · cập nhật {p.synced_at ? formatRelative(p.synced_at) : 'chưa có'}{p.series.some((s: any) => s.is_demo) ? ' · số liệu mô phỏng (Demo)' : ''}</p>
        {pts.length ? <Sparkline points={pts} height={120} /> : <EmptyState title="Chưa có dữ liệu" description="Kết nối lấy chỉ số hoặc nhập thủ công để theo dõi kênh." />}
      </Card>
      <Card className="p-5">
        <KeyValue
          items={[
            { label: 'Người theo dõi', value: p.followers == null ? 'Chưa có dữ liệu' : formatNumber(p.followers) },
            { label: 'Tăng 30 ngày', value: p.followers_growth_30d == null ? 'Chưa đủ mốc so sánh' : formatNumber(p.followers_growth_30d) },
            { label: 'Tổng lượt xem bản đăng', value: p.views_total == null ? 'Chưa có dữ liệu' : formatNumber(Number(p.views_total)) },
            { label: 'Số mốc quan sát', value: formatNumber(p.series.length) },
          ]}
        />
        <p className="mt-4 text-[12px] text-muted">Phân tích chi tiết theo video, chủ đề, chi phí ở màn Hiệu quả.</p>
      </Card>
    </div>
  );
}

function ConnectionTab({ c }: { c: any }) {
  const keep = useKeepGlobal();
  const conn = c.connection;
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card className="p-5 xl:col-span-2">
        <h3 className="mb-3 flex items-center gap-2 text-[15px] font-semibold"><Link2 className="size-4 text-primary" /> Kết nối của kênh</h3>
        {conn ? (
          <>
            <KeyValue
              items={[
                { label: 'Nhà cung cấp', value: <span className="flex items-center gap-2">{conn.provider}{conn.is_mock && <Badge tone="warning">Mô phỏng</Badge>}</span> },
                { label: 'Tài khoản', value: conn.account_label ?? 'Chưa xác định' },
                { label: 'Trạng thái', value: <ConnectionBadge status={conn.status} /> },
                { label: 'Hết hạn', value: conn.expires_at ? formatDateTime(conn.expires_at) : 'Không có thông tin' },
                { label: 'Kiểm tra cuối', value: conn.last_checked_at ? formatRelative(conn.last_checked_at) : 'Chưa kiểm tra' },
                { label: 'Đăng trực tiếp', value: conn.publish_verified ? 'Đã xác minh' : 'Chưa có quyền đăng đã xác minh: chỉ xuất gói thủ công' },
                { label: 'Lấy chỉ số', value: conn.metrics_verified ? 'Đã xác minh' : 'Chưa xác minh' },
              ]}
            />
            <div className="mt-4"><CapabilityList caps={conn.capabilities} /></div>
          </>
        ) : (
          <EmptyState title="Kênh chưa gắn kết nối" description="Không có kết nối thì không đăng trực tiếp và không lấy chỉ số tự động; vẫn dùng được xuất gói thủ công." />
        )}
        <Link to={keep('/settings?tab=connections')} className="mt-4 inline-block text-[13px] font-medium text-primary hover:underline">Quản lý kết nối trong Cài đặt</Link>
      </Card>
      <Card className="p-5">
        <h3 className="mb-3 text-[15px] font-semibold">Chính sách đăng tự động</h3>
        {c.policy ? (
          <KeyValue
            items={[
              { label: 'Tự đăng', value: c.policy.enabled ? <Badge tone="success">Đang bật</Badge> : <Badge tone="muted">Tắt</Badge> },
              { label: 'Hạn mức/ngày', value: c.policy.daily_limit },
              { label: 'Khung đổi lịch giữ duyệt', value: `${c.policy.reschedule_window_minutes} phút` },
            ]}
          />
        ) : (
          <p className="text-[13px] text-muted">Chưa có chính sách: tự đăng tắt.</p>
        )}
        <Link to={keep('/settings?tab=policies')} className="mt-3 inline-block text-[13px] font-medium text-primary hover:underline">Đổi chính sách</Link>
        <p className="mt-2 text-[12px] text-muted">Nền tảng: {PLATFORM_LABELS[c.platform]}</p>
      </Card>
    </div>
  );
}
