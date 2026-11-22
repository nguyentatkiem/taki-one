import { ACTION_LABELS, ROLE_LABELS, ROLES, type Role } from '@tva/contracts';
import {
  Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, DataTable, DemoBadge, EmptyState, ErrorState, Field, FilterBar, formatDateTime, formatMoney, formatRelative, Input, LoadMore, LoadingState, Modal, PageHeader, PlatformBadge, ProgressBar, Select, StatusBadge, Tabs, Toggle, useToast, type Column,
} from '@tva/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Database, KeyRound, Link2, Plug, Power, RefreshCw, Settings, ShieldAlert, UserPlus, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, errorText, flatPages, useApi, useApiList, useApiMutation } from '../../lib/api';
import { useKeepGlobal, useUrlState } from '../../lib/filters';
import { useCan, useSession } from '../../lib/session';
import { CapabilityList, ConnectionBadge, fieldError } from './components';

const TABS = [
  { value: 'connections', label: 'Kết nối' },
  { value: 'members', label: 'Thành viên' },
  { value: 'budgets', label: 'Ngân sách' },
  { value: 'policies', label: 'Chính sách đăng' },
  { value: 'operations', label: 'Vận hành và sự cố' },
  { value: 'audit', label: 'Nhật ký' },
  { value: 'account', label: 'Tài khoản' },
] as const;
type Tab = (typeof TABS)[number]['value'];

/** S24 Cài đặt và vận hành. */
export default function SettingsPage() {
  const [u, set] = useUrlState({ tab: 'connections' });
  const { me } = useSession();
  const tab = (TABS.some((t) => t.value === u.tab) ? u.tab : 'connections') as Tab;
  return (
    <div>
      <PageHeader
        title="Cài đặt và vận hành"
        code="S24"
        icon={<Settings className="size-6" />}
        description="Kết nối hệ thống, thành viên, ngân sách, chính sách đăng và vận hành ổn định."
        extra={me.workspace?.is_demo ? <p className="flex items-center gap-2 text-[13px] text-muted"><DemoBadge label="Dữ liệu demo" /> Kết nối mô phỏng chỉ dùng để thử giao diện, không phải tài khoản thật.</p> : null}
      />
      <Card className="mb-4"><Tabs tabs={TABS.map((t) => ({ ...t }))} value={tab} onChange={(v) => set({ tab: v })} className="px-3" /></Card>
      {tab === 'connections' && <ConnectionsTab />}
      {tab === 'members' && <MembersTab />}
      {tab === 'budgets' && <BudgetsTab />}
      {tab === 'policies' && <PoliciesTab />}
      {tab === 'operations' && <OperationsTab />}
      {tab === 'audit' && <AuditTab />}
      {tab === 'account' && <AccountTab />}
    </div>
  );
}

/* ---------------- Kết nối ---------------- */
function ConnectionsTab() {
  const q = useApi<any[]>(['connections'], '/connections');
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const [testing, setTesting] = useState<string | null>(null);
  const [disc, setDisc] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const manage = can('connections.manage');
  const test = async (id: string) => {
    setTesting(id);
    try {
      const r = await api.post(`/connections/${id}/test`);
      toast({ tone: r.status === 'connected' ? 'success' : 'warning', title: r.status === 'connected' ? 'Kết nối đã xác minh' : 'Kết nối chưa xác minh', body: r.status === 'connected' ? undefined : 'Xem kết quả từng chức năng trên thẻ.' });
      qc.invalidateQueries({ queryKey: ['connections'] });
    } catch (e) {
      toast({ tone: 'error', title: 'Kiểm tra lỗi', body: errorText(e) });
    } finally {
      setTesting(null);
    }
  };
  const disconnect = async () => {
    try {
      await api.post(`/connections/${disc.id}/disconnect`);
      toast({ tone: 'success', title: 'Đã ngắt kết nối', body: 'Dữ liệu lịch sử được giữ nguyên.' });
      setDisc(null);
      qc.invalidateQueries({ queryKey: ['connections'] });
    } catch (e) {
      toast({ tone: 'error', title: 'Không ngắt được', body: errorText(e) });
    }
  };
  return (
    <div className="grid gap-5 xl:grid-cols-12">
      <Card className="xl:col-span-8">
        <CardHeader title="Kết nối hệ thống" icon={<Plug className="size-4" />} subtitle="Nền tảng đăng, dịch vụ tạo video, giọng nói, dựng và sinh văn bản. Chỉ mở chức năng adapter xác nhận được." actions={<Button size="sm" variant="primary" disabledReason={manage ? null : 'Vai trò của bạn không quản lý kết nối'} onClick={() => setAdding(true)}>Thêm kết nối</Button>} />
        {q.isPending ? <LoadingState rows={3} /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? <EmptyState title="Chưa có kết nối" /> : (
          <div className="grid gap-3 px-5 pb-5 md:grid-cols-2">
            {q.data.map((c) => (
              <div key={c.id} className="flex flex-col gap-2 rounded-card border border-line p-4">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">{c.provider_label}{c.is_mock && <Badge tone="warning">Mô phỏng</Badge>}{c.is_demo && <DemoBadge />}</p>
                    <p className="text-[12px] text-muted">{c.account_label ?? 'Chưa có tài khoản'}</p>
                  </div>
                  <ConnectionBadge status={c.status} />
                </div>
                <CapabilityList caps={c.capabilities} />
                <p className="text-[12px] text-muted">
                  Kiểm tra cuối: {c.last_checked_at ? formatRelative(c.last_checked_at) : 'chưa kiểm tra'}
                  {c.expires_at && ` · Hết hạn: ${formatDateTime(c.expires_at)}`}
                  {c.manager_name && ` · Phụ trách: ${c.manager_name}`}
                  {c.has_secret ? ' · Bí mật lưu phía máy chủ' : ''}
                </p>
                {c.channels?.length > 0 && <p className="text-[12px] text-muted">Kênh dùng: {c.channels.map((x: any) => x.name).join(', ')}</p>}
                {c.guidance && <p className={`rounded-input px-2 py-1.5 text-[12px] ${c.status === 'reconnect_required' ? 'bg-red-50 text-danger' : 'bg-slate-50 text-muted'}`}>{c.guidance}</p>}
                <div className="mt-auto flex flex-wrap gap-2 pt-1">
                  <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={testing === c.id} disabledReason={manage ? null : 'Vai trò của bạn không quản lý kết nối'} onClick={() => test(c.id)}>{c.status === 'reconnect_required' || c.status === 'disabled' ? 'Kết nối lại (kiểm tra)' : 'Kiểm tra'}</Button>
                  {c.status !== 'disabled' && c.status !== 'not_connected' && <Button size="sm" variant="ghost" disabledReason={manage ? null : 'Vai trò của bạn không quản lý kết nối'} onClick={() => setDisc(c)}>Ngắt kết nối</Button>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
      <div className="space-y-5 xl:col-span-4">
        <IncidentsPanel compact />
        <EmergencyCard />
      </div>
      <Card className="xl:col-span-7"><FailedJobs /></Card>
      <Card className="xl:col-span-5"><BudgetSummary /></Card>
      <ConfirmDialog open={!!disc} onClose={() => setDisc(null)} onConfirm={disconnect} tone="danger" title="Ngắt kết nối?" confirmLabel="Ngắt kết nối" description={`Kênh dùng kết nối "${disc?.account_label ?? disc?.provider_label}" chuyển sang mất kết nối: chặn đăng trực tiếp và lấy chỉ số mới. Dữ liệu lịch sử không bị xoá.`} />
      <AddConnectionModal open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}

function AddConnectionModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const env = useQuery({ queryKey: ['connections', 'env'], queryFn: () => api.getEnv<any[]>('/connections'), enabled: open });
  const providers: any[] | null = env.data ? ((env.data.meta as any).providers ?? []) : null;
  const [form, setForm] = useState({ provider: '', account_label: '' });
  const [err, setErr] = useState<ApiError | null>(null);
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.post('/connections', { provider: form.provider, account_label: form.account_label || null });
      toast({ tone: 'success', title: 'Đã thêm kết nối', body: 'Bấm Kiểm tra để xác minh từng chức năng.' });
      qc.invalidateQueries({ queryKey: ['connections'] });
      setForm({ provider: '', account_label: '' });
      onClose();
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Thêm kết nối" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy} disabledReason={form.provider ? null : 'Chọn nhà cung cấp'} onClick={submit}>Thêm</Button></>}>
      <div className="space-y-3">
        <Field label="Nhà cung cấp" required htmlFor="cn-p" error={fieldError(err, 'provider') ?? (err && !err.field_errors ? err.message : null)}>
          <Select id="cn-p" value={form.provider} placeholder={providers ? 'Chọn' : 'Đang tải…'} options={(providers ?? []).map((p) => ({ value: p.id, label: `${p.label}${p.is_mock ? ' (mô phỏng)' : ''}` }))} onChange={(e) => setForm({ ...form, provider: e.target.value })} />
        </Field>
        <Field label="Tên tài khoản hiển thị" htmlFor="cn-l"><Input id="cn-l" value={form.account_label} onChange={(e) => setForm({ ...form, account_label: e.target.value })} /></Field>
        <p className="text-[12px] text-muted">Token và khoá bí mật không nhập ở đây: lưu trong kho bí mật phía máy chủ (biến môi trường), giao diện chỉ thấy tham chiếu. Adapter TikTok, Facebook hiện ở trạng thái chưa xác minh.</p>
      </div>
    </Modal>
  );
}

function EmergencyCard() {
  const s = useApi<any>(['system', 'status'], '/system/status');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const { refresh } = useSession();
  const active = !!s.data?.emergency_stop?.active;
  const toggle = async (reason?: string) => {
    setBusy(true);
    try {
      await api.post('/system/emergency-stop', { active: !active, reason });
      toast({ tone: active ? 'success' : 'warning', title: active ? 'Đã mở lại hệ thống' : 'Đã dừng khẩn toàn hệ thống' });
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['system'] });
      qc.invalidateQueries({ queryKey: ['incidents'] });
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Không thực hiện được', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className={active ? 'border-red-300' : ''}>
      <CardHeader title="Dừng khẩn" icon={<ShieldAlert className="size-4" />} subtitle="Chặn xuất bản, lịch chạy mới và bước trả phí. Không gỡ video đã đăng ngoài nền tảng." />
      <div className="space-y-3 px-5 pb-5 text-[13px]">
        {active ? (
          <p className="rounded-input bg-red-50 p-3 text-danger">Đang dừng từ {formatDateTime(s.data.emergency_stop.at)} bởi {s.data.emergency_stop.by_name ?? 'không rõ'}. Lý do: {s.data.emergency_stop.reason}</p>
        ) : (
          <p className="text-muted">Hệ thống đang chạy bình thường.</p>
        )}
        <Button variant={active ? 'primary' : 'danger'} className="w-full" icon={<Power className="size-4" />} disabledReason={s.data && !s.data.can_toggle ? 'Chỉ chủ sở hữu hoặc người được cấp quyền' : null} onClick={() => setOpen(true)}>
          {active ? 'Mở lại hệ thống' : 'Dừng hệ thống'}
        </Button>
      </div>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} onConfirm={toggle} loading={busy} requireReason tone={active ? 'primary' : 'danger'} title={active ? 'Mở lại hệ thống?' : 'Dừng khẩn toàn hệ thống?'} confirmLabel={active ? 'Mở lại' : 'Dừng hệ thống'} description={active ? 'Lịch chạy và xuất bản hoạt động lại; bản đăng bị chặn cần lên lịch lại.' : 'Mọi xuất bản và lần chạy mới bị chặn ngay. Bước đang chạy không có phí được kết thúc.'} />
    </Card>
  );
}

function IncidentsPanel({ compact }: { compact?: boolean }) {
  const [status, setStatus] = useState(compact ? 'active' : 'active');
  const q = useApi<any[]>(['incidents', status], `/incidents?status=${status}`);
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const allowed = can('production.run');
  const act = useApiMutation(({ id, action }: { id: string; action: 'ack' | 'resolve' }) => api.post(`/incidents/${id}/${action}`), [['incidents']]);
  return (
    <Card>
      <CardHeader
        title="Sự cố hệ thống"
        icon={<AlertTriangle className="size-4" />}
        actions={compact ? (q.data?.length ? <Badge tone="danger" dot>Đang có sự cố</Badge> : <Badge tone="success" dot>Ổn định</Badge>) : <Select aria-label="Trạng thái sự cố" className="h-8 w-auto" value={status} onChange={(e) => setStatus(e.target.value)} options={[{ value: 'active', label: 'Chưa xử lý xong' }, { value: 'resolved', label: 'Đã xử lý' }, { value: 'all', label: 'Tất cả' }]} />}
      />
      {q.isPending ? <LoadingState rows={2} /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? <EmptyState title="Không có sự cố" /> : (
        <ul className="space-y-3 px-5 pb-5">
          {q.data.slice(0, compact ? 3 : 100).map((i) => (
            <li key={i.id} className="rounded-input border border-line p-3 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <p className="flex-1 font-semibold">{i.title}</p>
                <StatusBadge kind="incident" status={i.status} />
                {i.is_demo && <DemoBadge />}
              </div>
              <p className="mt-1 text-muted">Nguồn: {i.source} · Mức độ: {SEVERITY[i.severity] ?? i.severity} · {formatRelative(i.created_at)}</p>
              <p className="text-muted">Người phụ trách: <b className="text-ink">{i.owner_name ?? 'Chưa giao'}</b></p>
              {Array.isArray(i.detail?.suggestion) && <ul className="mt-1 list-disc pl-5 text-muted">{i.detail.suggestion.map((s: string) => <li key={s}>{s}</li>)}</ul>}
              {i.status !== 'resolved' && (
                <div className="mt-2 flex gap-2">
                  {i.status === 'open' && <Button size="sm" disabledReason={allowed ? null : 'Vai trò của bạn không xử lý sự cố'} onClick={() => act.mutate({ id: i.id, action: 'ack' }, { onError: (e) => toast({ tone: 'error', title: 'Lỗi', body: errorText(e) }) })}>Nhận xử lý</Button>}
                  <Button size="sm" variant="primary" disabledReason={allowed ? null : 'Vai trò của bạn không xử lý sự cố'} onClick={() => act.mutate({ id: i.id, action: 'resolve' }, { onSuccess: () => qc.invalidateQueries({ queryKey: ['overview'] }), onError: (e) => toast({ tone: 'error', title: 'Lỗi', body: errorText(e) }) })}>Đánh dấu đã xử lý</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const SEVERITY: Record<string, string> = { info: 'Thông tin', warning: 'Cảnh báo', error: 'Cao', critical: 'Nghiêm trọng' };

function FailedJobs() {
  const q = useApi<any>(['operations', 'jobs'], '/operations/jobs', { refetchInterval: 30_000 });
  const keep = useKeepGlobal();
  const d = q.data;
  return (
    <>
      <CardHeader title="Job và lần chạy thất bại gần đây" icon={<AlertTriangle className="size-4" />} actions={<Link to={keep('/settings?tab=audit')} className="text-[13px] font-medium text-primary hover:underline">Xem nhật ký</Link>} />
      {q.isPending ? <LoadingState rows={3} /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <div className="px-5 pb-5">
          <div className="mb-3 flex flex-wrap gap-2 text-[12px]">
            {['queued', 'running', 'succeeded', 'failed', 'dead'].map((s) => <Badge key={s} tone={s === 'failed' || s === 'dead' ? 'danger' : s === 'running' ? 'info' : 'neutral'}>{JOB_STATUS[s]}: {d.counts[s] ?? 0}</Badge>)}
            <Badge tone={d.expired_leases ? 'warning' : 'neutral'}>Lease hết hạn: {d.expired_leases}</Badge>
            <Badge>Outbox chờ: {d.outbox_pending}</Badge>
            <Badge tone={d.last_worker_heartbeat ? 'neutral' : 'warning'}>Worker: {d.last_worker_heartbeat ? `nhịp ${formatRelative(d.last_worker_heartbeat)}` : 'chưa ghi nhận nhịp'}</Badge>
          </div>
          {!d.failed_runs.length && !d.failed_jobs.length ? <EmptyState title="Không có lỗi gần đây" /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead><tr className="border-b border-line text-left text-[12px] text-muted"><th className="py-2">Thời gian</th><th className="py-2">Loại</th><th className="py-2">Đối tượng</th><th className="py-2">Lý do thất bại</th></tr></thead>
                <tbody>
                  {d.failed_runs.map((r: any) => (
                    <tr key={r.id} className="border-b border-line last:border-0">
                      <td className="py-2 pr-3 text-[13px]">{formatDateTime(r.at)}</td>
                      <td className="py-2 pr-3"><Badge tone="danger">Lần chạy</Badge></td>
                      <td className="py-2 pr-3"><Link to={keep(`/agents/runs/${r.id}`)} className="text-primary hover:underline">{r.agent_name ?? r.kind}{r.failed_step ? ` · ${r.failed_step.step_key}` : ''}</Link></td>
                      <td className="py-2 text-[13px] text-danger">{r.failed_step?.error?.message ?? r.error?.error?.message ?? 'Không rõ'}</td>
                    </tr>
                  ))}
                  {d.failed_jobs.map((j: any) => (
                    <tr key={j.id} className="border-b border-line last:border-0">
                      <td className="py-2 pr-3 text-[13px]">{formatDateTime(j.updated_at)}</td>
                      <td className="py-2 pr-3"><Badge tone="danger">Job {j.kind}</Badge></td>
                      <td className="py-2 pr-3 font-mono text-[12px]">{j.ref ?? j.id.slice(0, 8)} · {j.attempts}/{j.max_attempts} lần</td>
                      <td className="py-2 text-[13px] text-danger">{j.last_error?.message ?? 'Không rõ'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}

const JOB_STATUS: Record<string, string> = { queued: 'Đang chờ', running: 'Đang chạy', succeeded: 'Xong', failed: 'Lỗi', dead: 'Hỏng hẳn' };

function BudgetSummary() {
  const r = useQuery({ queryKey: ['budgets', 'env'], queryFn: () => api.getEnv<any[]>('/budgets') });
  const keep = useKeepGlobal();
  const meta: any[] | null = r.data ? ((r.data.meta as any).breakdown_month ?? []) : null;
  const monthly = r.data?.data.find((b) => b.scope_type === 'workspace' && b.period === 'monthly');
  return (
    <>
      <CardHeader title="Ngân sách sử dụng tháng này" icon={<Wallet className="size-4" />} actions={<Link to={keep('/settings?tab=budgets')} className="text-[13px] font-medium text-primary hover:underline">Quản lý ngân sách</Link>} />
      <div className="px-5 pb-5">
        {r.isPending ? <LoadingState rows={2} /> : !monthly ? <p className="text-[13px] text-muted">Chưa đặt ngân sách tháng cho workspace.</p> : (
          <>
            <ProgressBar value={monthly.usage} tone={monthly.usage > 0.9 ? 'danger' : monthly.usage > 0.7 ? 'warning' : 'success'} label="Mức dùng ngân sách tháng" />
            <p className="mt-1 text-[13px]">Đã cam kết: <b>{formatMoney(monthly.committed_minor, monthly.currency)}</b> / {formatMoney(monthly.limit_minor, monthly.currency)} <span className="text-muted">(gồm {formatMoney(monthly.reserved_open_minor, monthly.currency)} đang giữ)</span></p>
          </>
        )}
        {meta?.length ? (
          <ul className="mt-3 space-y-1.5 text-[13px]">
            {meta.map((m) => <li key={m.provider + m.currency} className="flex justify-between gap-2"><span>{m.provider}{m.has_estimate ? ' (có ước tính)' : ''}</span><b>{formatMoney(Number(m.amount_minor), m.currency)}</b></li>)}
          </ul>
        ) : meta ? <p className="mt-3 text-[13px] text-muted">Chưa phát sinh chi phí trong tháng.</p> : null}
      </div>
    </>
  );
}

/* ---------------- Thành viên ---------------- */
function MembersTab() {
  const q = useApi<any[]>(['members'], '/members');
  const channels = useApi<any[]>(['channels', 'all-lite'], '/channels?limit=100&status=all');
  const can = useCan();
  const { me } = useSession();
  const manage = can('workspace.manage');
  const [edit, setEdit] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<any>(null);
  const [temp, setTemp] = useState<{ email: string; password: string } | null>(null);
  const toast = useToast();
  const qc = useQueryClient();
  const chName = (id: string) => channels.data?.find((c) => c.id === id)?.name ?? 'Kênh';
  const cols: Column<any>[] = [
    { key: 'name', header: 'Thành viên', cell: (m) => <div><p className="font-medium">{m.name}{m.user_id === me.user.id ? ' (bạn)' : ''}</p><p className="text-[12px] text-muted">{m.email}</p></div> },
    { key: 'role', header: 'Vai trò', cell: (m) => <Badge tone={m.role === 'owner' ? 'info' : 'neutral'}>{ROLE_LABELS[m.role as Role]}</Badge> },
    { key: 'scope', header: 'Phạm vi kênh', cell: (m) => (m.channel_scope == null ? 'Mọi kênh' : m.channel_scope.length ? m.channel_scope.map(chName).join(', ') : 'Không kênh nào') },
    { key: 'grants', header: 'Quyền theo cấp', hideOnMobile: true, cell: (m) => (m.grants?.length ? m.grants.map((g: string) => <Badge key={g} className="mr-1">{ACTION_LABELS[g as keyof typeof ACTION_LABELS] ?? g}</Badge>) : <span className="text-[12px] text-muted">Không</span>) },
    { key: 'login', header: 'Đăng nhập gần nhất', hideOnMobile: true, cell: (m) => (m.last_login_at ? formatRelative(m.last_login_at) : <span className="text-[12px] text-muted">Chưa đăng nhập</span>) },
    { key: 'act', header: '', cell: (m) => <div className="flex gap-1"><Button size="sm" disabledReason={manage ? null : 'Chỉ chủ sở hữu'} onClick={(e) => { e.stopPropagation(); setEdit(m); }}>Sửa</Button><Button size="sm" variant="ghost" disabledReason={manage ? null : 'Chỉ chủ sở hữu'} onClick={(e) => { e.stopPropagation(); setRemoving(m); }}>Xoá</Button></div> },
  ];
  return (
    <Card>
      <CardHeader title="Thành viên và vai trò" subtitle="Vai trò mặc định theo đặc tả; quyền 'theo cấp' phải cấp rõ. Nút ẩn chỉ là giao diện, máy chủ luôn kiểm tra." actions={<Button size="sm" variant="primary" icon={<UserPlus className="size-4" />} disabledReason={manage ? null : 'Chỉ chủ sở hữu thêm thành viên'} onClick={() => setAdding(true)}>Thêm thành viên</Button>} />
      <DataTable columns={cols} rows={q.data} loading={q.isPending} error={q.error} onRetry={() => q.refetch()} mobileTitle={(m) => m.name} />
      {temp && (
        <div className="m-5 rounded-input border border-amber-300 bg-amber-50 p-3 text-[13px]">
          <p className="font-semibold">Mật khẩu tạm cho {temp.email} (chỉ hiển thị một lần)</p>
          <p className="mt-1 font-mono">{temp.password}</p>
          <p className="mt-1 text-muted">Trao tận tay người dùng; họ đổi mật khẩu ở tab Tài khoản sau khi đăng nhập.</p>
          <Button size="sm" className="mt-2" onClick={() => setTemp(null)}>Đã lưu, ẩn đi</Button>
        </div>
      )}
      {(edit || adding) && <MemberModal member={edit} channels={channels.data ?? []} onClose={() => { setEdit(null); setAdding(false); }} onTemp={setTemp} />}
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        tone="danger"
        title="Xoá thành viên khỏi workspace?"
        confirmLabel="Xoá"
        description={`${removing?.name ?? ''} mất quyền truy cập ngay. Lịch sử thao tác vẫn giữ.`}
        onConfirm={async () => {
          try {
            await api.del(`/members/${removing.id}`);
            setRemoving(null);
            qc.invalidateQueries({ queryKey: ['members'] });
          } catch (e) {
            toast({ tone: 'error', title: 'Không xoá được', body: errorText(e) });
          }
        }}
      />
    </Card>
  );
}

function MemberModal({ member, channels, onClose, onTemp }: { member: any | null; channels: any[]; onClose: () => void; onTemp: (t: { email: string; password: string }) => void }) {
  const [form, setForm] = useState({
    email: member?.email ?? '',
    name: member?.name ?? '',
    role: (member?.role ?? 'viewer') as Role,
    allChannels: member ? member.channel_scope == null : true,
    channel_scope: (member?.channel_scope ?? []) as string[],
    grants: (member?.grants ?? []) as string[],
  });
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const GRANTS = ['brands.manage', 'autopublish.manage', 'connections.manage'];
  const grantable: Record<string, Role[]> = { 'brands.manage': ['operator'], 'autopublish.manage': ['manager'], 'connections.manage': ['manager'] };
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    const payload = { role: form.role, channel_scope: form.allChannels ? null : form.channel_scope, grants: form.grants.filter((g) => grantable[g]?.includes(form.role)) };
    try {
      if (member) await api.patch(`/members/${member.id}`, { expected_revision: member.revision, ...payload });
      else {
        const r = await api.post('/members', { email: form.email, name: form.name, ...payload });
        if (r.temp_password) onTemp({ email: form.email, password: r.temp_password });
      }
      toast({ tone: 'success', title: member ? 'Đã cập nhật quyền' : 'Đã thêm thành viên', body: 'Quyền mới có hiệu lực cho thao tác tiếp theo.' });
      qc.invalidateQueries({ queryKey: ['members'] });
      onClose();
    } catch (e) {
      setErr(e as ApiError);
      toast({ tone: 'error', title: 'Chưa lưu được', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={member ? `Sửa quyền: ${member.name}` : 'Thêm thành viên'} footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy} onClick={submit}>Lưu</Button></>}>
      <div className="space-y-4">
        {!member && (
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Email" required htmlFor="mb-email" error={fieldError(err, 'email')}><Input id="mb-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Họ tên" required htmlFor="mb-name" error={fieldError(err, 'name')}><Input id="mb-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          </div>
        )}
        <Field label="Vai trò" required htmlFor="mb-role" error={fieldError(err, 'role')}>
          <Select id="mb-role" value={form.role} options={ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))} onChange={(e) => setForm({ ...form, role: e.target.value as Role })} />
        </Field>
        <div>
          <Checkbox label="Mọi kênh trong workspace" checked={form.allChannels} onChange={(e) => setForm({ ...form, allChannels: e.target.checked })} />
          {!form.allChannels && (
            <div className="mt-2 grid gap-1.5 rounded-input border border-line p-3 md:grid-cols-2">
              {channels.map((c) => (
                <Checkbox key={c.id} label={<span className="flex items-center gap-1.5"><PlatformBadge platform={c.platform} /> {c.name}</span>} checked={form.channel_scope.includes(c.id)} onChange={(e) => setForm({ ...form, channel_scope: e.target.checked ? [...form.channel_scope, c.id] : form.channel_scope.filter((x) => x !== c.id) })} />
              ))}
              {fieldError(err, 'channel_scope') && <p className="text-[12px] text-danger">{fieldError(err, 'channel_scope')}</p>}
            </div>
          )}
        </div>
        <div>
          <p className="mb-1.5 text-[13px] font-medium">Quyền theo cấp (chỉ áp dụng cho vai trò được phép)</p>
          {GRANTS.map((g) => (
            <Checkbox key={g} className="mr-4" disabled={!grantable[g]?.includes(form.role)} label={`${ACTION_LABELS[g as keyof typeof ACTION_LABELS]} (${grantable[g].map((r) => ROLE_LABELS[r]).join(', ')})`} checked={form.grants.includes(g)} onChange={(e) => setForm({ ...form, grants: e.target.checked ? [...form.grants, g] : form.grants.filter((x) => x !== g) })} />
          ))}
        </div>
        {err && !err.field_errors && <p className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{err.message}</p>}
      </div>
    </Modal>
  );
}

/* ---------------- Ngân sách ---------------- */
function BudgetsTab() {
  const q = useApi<any[]>(['budgets'], '/budgets');
  const agents = useApi<any>(['agents', 'lite'], '/agents?limit=100');
  const can = useCan();
  const manage = can('versions.release'); // chủ sở hữu và quản lý
  const [edit, setEdit] = useState<any>(null);
  const toast = useToast();
  const qc = useQueryClient();
  const PERIOD: Record<string, string> = { daily: 'Ngày', monthly: 'Tháng', total: 'Tổng' };
  const cols: Column<any>[] = [
    { key: 'scope', header: 'Phạm vi', cell: (b) => (b.scope_type === 'workspace' ? 'Toàn workspace' : `Agent: ${b.agent_name ?? b.scope_id}`) },
    { key: 'period', header: 'Kỳ', cell: (b) => PERIOD[b.period] },
    { key: 'limit', header: 'Hạn mức', align: 'right', cell: (b) => formatMoney(b.limit_minor, b.currency) },
    { key: 'used', header: 'Đã cam kết', align: 'right', cell: (b) => <span title={`Đã chi ${formatMoney(b.spent_minor, b.currency)}, đang giữ ${formatMoney(b.reserved_open_minor, b.currency)}`}>{formatMoney(b.committed_minor, b.currency)}</span> },
    { key: 'usage', header: 'Mức dùng', className: 'w-48', cell: (b) => <ProgressBar value={b.usage} tone={b.usage > 0.9 ? 'danger' : b.usage > 0.7 ? 'warning' : 'success'} /> },
    { key: 'by', header: 'Cập nhật', hideOnMobile: true, cell: (b) => <span className="text-[12px] text-muted">{b.updated_by_name ?? '-'} · {formatRelative(b.updated_at)}</span> },
    { key: 'act', header: '', cell: (b) => <Button size="sm" disabledReason={manage ? null : 'Chỉ chủ sở hữu hoặc quản lý'} onClick={() => setEdit(b)}>Sửa</Button> },
  ];
  return (
    <div className="grid gap-5 xl:grid-cols-3">
      <Card className="xl:col-span-2">
        <CardHeader title="Ngân sách" icon={<Wallet className="size-4" />} subtitle="Vượt ngân sách chặn bước trả phí tiếp theo và báo người phụ trách. Mỗi loại tiền tính riêng." actions={<Button size="sm" variant="primary" disabledReason={manage ? null : 'Chỉ chủ sở hữu hoặc quản lý'} onClick={() => setEdit({})}>Thêm hạn mức</Button>} />
        <DataTable columns={cols} rows={q.data} loading={q.isPending} error={q.error} onRetry={() => q.refetch()} empty={<EmptyState title="Chưa đặt ngân sách" description="Không có hạn mức thì chỉ ngân sách từng nhiệm vụ được kiểm tra." />} />
      </Card>
      <Card><BudgetSummary /></Card>
      {edit && (
        <BudgetModal
          budget={edit}
          agents={Array.isArray(agents.data) ? agents.data : []}
          onClose={() => setEdit(null)}
          onSaved={() => { setEdit(null); qc.invalidateQueries({ queryKey: ['budgets'] }); toast({ tone: 'success', title: 'Đã lưu ngân sách' }); }}
        />
      )}
    </div>
  );
}

function BudgetModal({ budget, agents, onClose, onSaved }: { budget: any; agents: any[]; onClose: () => void; onSaved: () => void }) {
  const isNew = !budget.id;
  const [form, setForm] = useState({ scope_type: budget.scope_type ?? 'workspace', scope_id: budget.scope_id ?? '', period: budget.period ?? 'monthly', amount: budget.limit_minor != null ? String(budget.limit_minor) : '', currency: budget.currency ?? 'VND' });
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.put('/budgets', { scope_type: form.scope_type, scope_id: form.scope_type === 'agent' ? form.scope_id || null : null, period: form.period, limit_minor: Math.round(Number(form.amount)), currency: form.currency, expected_revision: budget.revision });
      onSaved();
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Thêm hạn mức ngân sách' : 'Sửa hạn mức'} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy} disabledReason={form.amount === '' || Number(form.amount) < 0 ? 'Nhập hạn mức' : null} onClick={submit}>Lưu</Button></>}>
      <div className="space-y-3">
        <Field label="Phạm vi" htmlFor="bg-scope"><Select id="bg-scope" disabled={!isNew} value={form.scope_type} options={[{ value: 'workspace', label: 'Toàn workspace' }, { value: 'agent', label: 'Một agent' }]} onChange={(e) => setForm({ ...form, scope_type: e.target.value })} /></Field>
        {form.scope_type === 'agent' && <Field label="Agent" required htmlFor="bg-agent" error={fieldError(err, 'scope_id')}><Select id="bg-agent" disabled={!isNew} value={form.scope_id} placeholder="Chọn agent" options={agents.map((a) => ({ value: a.id, label: a.name }))} onChange={(e) => setForm({ ...form, scope_id: e.target.value })} /></Field>}
        <Field label="Kỳ" htmlFor="bg-period"><Select id="bg-period" disabled={!isNew} value={form.period} options={[{ value: 'daily', label: 'Ngày' }, { value: 'monthly', label: 'Tháng' }, { value: 'total', label: 'Tổng' }]} onChange={(e) => setForm({ ...form, period: e.target.value })} /></Field>
        <Field label={`Hạn mức (${form.currency === 'VND' ? 'đồng' : 'đơn vị nhỏ nhất'})`} required htmlFor="bg-amount" error={fieldError(err, 'limit_minor')} hint={form.amount ? formatMoney(Number(form.amount), form.currency) : undefined}><Input id="bg-amount" type="number" min={0} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
        <Field label="Loại tiền" htmlFor="bg-cur"><Select id="bg-cur" disabled={!isNew} value={form.currency} options={[{ value: 'VND', label: 'VND' }, { value: 'USD', label: 'USD' }]} onChange={(e) => setForm({ ...form, currency: e.target.value })} /></Field>
        {err && !err.field_errors && <p className="text-[13px] text-danger">{err.message}</p>}
      </div>
    </Modal>
  );
}

/* ---------------- Chính sách đăng ---------------- */
function PoliciesTab() {
  const q = useApi<any[]>(['publish-policies'], '/publish-policies');
  const can = useCan();
  const manage = can('autopublish.manage');
  const [edit, setEdit] = useState<any>(null);
  const cols: Column<any>[] = [
    { key: 'ch', header: 'Kênh', cell: (p) => <span className="flex items-center gap-2"><PlatformBadge platform={p.platform} /> {p.channel_name}{p.is_demo && <DemoBadge />}</span> },
    { key: 'conn', header: 'Quyền đăng', cell: (p) => (p.publish_verified ? <Badge tone="success" dot>Đã xác minh</Badge> : <Badge tone="muted" dot>Chưa có</Badge>) },
    { key: 'en', header: 'Tự đăng', cell: (p) => (p.enabled ? <Badge tone="success">Đang bật</Badge> : <Badge tone="muted">Tắt</Badge>) },
    { key: 'lim', header: 'Hạn mức/ngày', align: 'right', cell: (p) => p.daily_limit ?? 0 },
    { key: 'win', header: 'Khung đổi lịch giữ duyệt', cell: (p) => `${p.reschedule_window_minutes ?? 60} phút` },
    { key: 'by', header: 'Bật bởi', hideOnMobile: true, cell: (p) => (p.enabled ? `${p.enabled_by_name ?? '-'} · ${formatRelative(p.enabled_at)}` : p.revoked_at ? `Thu hồi ${formatRelative(p.revoked_at)}` : '-') },
    { key: 'act', header: '', cell: (p) => <Button size="sm" disabledReason={manage ? null : 'Chỉ chủ sở hữu hoặc người được cấp quyền'} onClick={() => setEdit(p)}>Sửa</Button> },
  ];
  return (
    <Card>
      <CardHeader title="Chính sách đăng theo kênh" icon={<KeyRound className="size-4" />} subtitle="Đăng tự động mặc định tắt. Chỉ bật được cho kênh có quyền đăng đã xác minh, có hạn mức và điều kiện; có thể thu hồi bất cứ lúc nào." />
      <DataTable columns={cols} rows={q.data?.map((p) => ({ ...p, id: p.channel_id }))} loading={q.isPending} error={q.error} onRetry={() => q.refetch()} mobileTitle={(p) => p.channel_name} />
      {edit && <PolicyModal p={edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function PolicyModal({ p, onClose }: { p: any; onClose: () => void }) {
  const [form, setForm] = useState({ enabled: !!p.enabled, daily_limit: p.daily_limit ?? 0, reschedule_window_minutes: p.reschedule_window_minutes ?? 60, require_qa_pass: p.conditions?.require_qa_pass ?? true });
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.put(`/publish-policies/${p.channel_id}`, { enabled: form.enabled, daily_limit: Number(form.daily_limit), reschedule_window_minutes: Number(form.reschedule_window_minutes), conditions: { require_qa_pass: form.require_qa_pass, allowed_hours: [] }, expected_revision: p.revision ?? undefined });
      toast({ tone: 'success', title: 'Đã lưu chính sách đăng' });
      qc.invalidateQueries({ queryKey: ['publish-policies'] });
      onClose();
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Chính sách đăng: ${p.channel_name}`} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy} onClick={submit}>Lưu</Button></>}>
      <div className="space-y-4">
        <Toggle checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} label="Bật xuất bản tự động theo chính sách" disabledReason={!p.publish_verified && !form.enabled ? 'Kênh chưa có quyền đăng đã xác minh' : undefined} />
        <Field label="Hạn mức bài mỗi ngày" htmlFor="po-l" error={fieldError(err, 'daily_limit')}><Input id="po-l" type="number" min={0} max={50} value={form.daily_limit} onChange={(e) => setForm({ ...form, daily_limit: Number(e.target.value) })} /></Field>
        <Field label="Khung đổi lịch vẫn giữ duyệt (phút)" htmlFor="po-w" hint="Đổi lịch ngoài khung này phải duyệt lại" error={fieldError(err, 'reschedule_window_minutes')}><Input id="po-w" type="number" min={0} max={1440} value={form.reschedule_window_minutes} onChange={(e) => setForm({ ...form, reschedule_window_minutes: Number(e.target.value) })} /></Field>
        <Checkbox label="Chỉ đăng bản đạt kiểm tra chất lượng" checked={form.require_qa_pass} onChange={(e) => setForm({ ...form, require_qa_pass: e.target.checked })} />
        {err && <p className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{err.message}</p>}
      </div>
    </Modal>
  );
}

/* ---------------- Vận hành ---------------- */
function OperationsTab() {
  return (
    <div className="grid gap-5 xl:grid-cols-3">
      <div className="space-y-5"><EmergencyCard /><Card><BudgetSummary /></Card></div>
      <div className="space-y-5 xl:col-span-2">
        <IncidentsPanel />
        <Card><FailedJobs /></Card>
        <Card className="p-5 text-[13px] text-muted">
          <h3 className="mb-2 flex items-center gap-2 text-[15px] font-semibold text-ink"><Database className="size-4 text-primary" /> Sao lưu và khôi phục</h3>
          <p>Sao lưu và khôi phục cơ sở dữ liệu chạy bằng lệnh vận hành phía máy chủ (pg_dump, pg_restore). Giao diện chưa có nút sao lưu vì thao tác cần quyền máy chủ.</p>
        </Card>
      </div>
    </div>
  );
}

/* ---------------- Nhật ký ---------------- */
function AuditTab() {
  const [f, set] = useUrlState({ entity_type: '', action: '' });
  const qs = new URLSearchParams({ limit: '50' });
  if (f.entity_type) qs.set('entity_type', f.entity_type);
  if (f.action) qs.set('action', f.action);
  const q = useApiList<any>(['audit', qs.toString()], `/audit?${qs}`);
  const rows = flatPages(q.data);
  const [open, setOpen] = useState<string | null>(null);
  const cols: Column<any>[] = [
    { key: 'at', header: 'Thời gian', cell: (a) => formatDateTime(a.created_at) },
    { key: 'actor', header: 'Người thực hiện', cell: (a) => a.actor_name ?? (a.actor_type === 'worker' ? 'Worker' : 'Hệ thống') },
    { key: 'action', header: 'Hành động', cell: (a) => <code className="text-[12px]">{a.action}</code> },
    { key: 'entity', header: 'Đối tượng', cell: (a) => <span className="text-[12px]">{a.entity_type}{a.entity_id ? ` · ${a.entity_id.slice(0, 8)}` : ''}</span> },
    { key: 'req', header: 'Mã yêu cầu', hideOnMobile: true, cell: (a) => <span className="font-mono text-[11px] text-muted">{a.request_id ?? '-'}</span> },
    { key: 'd', header: '', cell: (a) => (a.before || a.after ? <Button size="sm" variant="ghost" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? 'Ẩn' : 'Chi tiết'}</Button> : null) },
  ];
  const detail = rows?.find((r) => r.id === open);
  return (
    <Card>
      <CardHeader title="Nhật ký thay đổi" subtitle="Chỉ đọc; không sửa được bằng giao diện. Dữ liệu nhạy cảm đã được che." />
      <div className="border-b border-line px-5 pb-4">
        <FilterBar>
          <Select aria-label="Loại đối tượng" className="w-auto" value={f.entity_type} placeholder="Mọi đối tượng" options={['brand', 'channel', 'connection', 'membership', 'budget', 'workspace', 'incident', 'run', 'approval', 'publication', 'video_version', 'skill_version', 'agent', 'user'].map((x) => ({ value: x, label: x }))} onChange={(e) => set({ entity_type: e.target.value })} />
          <Input aria-label="Lọc hành động" className="w-56" placeholder="Tiền tố hành động, ví dụ brand." defaultValue={f.action} onBlur={(e) => set({ action: e.target.value.trim() })} onKeyDown={(e) => e.key === 'Enter' && set({ action: (e.target as HTMLInputElement).value.trim() })} />
        </FilterBar>
      </div>
      <DataTable columns={cols} rows={rows} loading={q.isPending} error={q.error} onRetry={() => q.refetch()} mobileTitle={(a) => a.action} footer={<LoadMore hasMore={!!q.hasNextPage} loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()} shown={rows?.length} />} />
      {detail && (
        <div className="grid gap-3 border-t border-line p-5 md:grid-cols-2">
          <div><p className="mb-1 text-[12px] font-semibold text-muted">Trước</p><pre className="max-h-72 overflow-auto rounded-input bg-slate-50 p-3 text-[12px]">{JSON.stringify(detail.before, null, 2) ?? 'null'}</pre></div>
          <div><p className="mb-1 text-[12px] font-semibold text-muted">Sau</p><pre className="max-h-72 overflow-auto rounded-input bg-slate-50 p-3 text-[12px]">{JSON.stringify(detail.after, null, 2) ?? 'null'}</pre></div>
        </div>
      )}
    </Card>
  );
}

/* ---------------- Tài khoản ---------------- */
function AccountTab() {
  const { me } = useSession();
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const mismatch = form.confirm.length > 0 && form.confirm !== form.next;
  const submit = async () => {
    if (busy || mismatch) return;
    setBusy(true);
    setErr(null);
    try {
      await api.post('/me/password', { current: form.current, next: form.next });
      toast({ tone: 'success', title: 'Đã đổi mật khẩu', body: 'Các phiên đăng nhập khác đã bị thu hồi.' });
      setForm({ current: '', next: '', confirm: '' });
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-5 xl:grid-cols-3">
      <Card className="p-5">
        <h3 className="mb-3 flex items-center gap-2 text-[15px] font-semibold"><Link2 className="size-4 text-primary" /> Thông tin tài khoản</h3>
        <p className="text-sm font-medium">{me.user.name}</p>
        <p className="text-[13px] text-muted">{me.user.email}</p>
        <p className="mt-2 text-[13px]">Vai trò: <b>{me.membership ? ROLE_LABELS[me.membership.role] : '-'}</b> tại {me.workspace?.name}</p>
        <p className="text-[13px] text-muted">Phạm vi kênh: {me.membership?.channel_scope == null ? 'mọi kênh' : `${me.membership.channel_scope.length} kênh`}</p>
        <p className="mt-2 text-[12px] text-muted">Môi trường: {me.env}</p>
      </Card>
      <Card className="p-5 xl:col-span-2">
        <h3 className="mb-3 text-[15px] font-semibold">Đổi mật khẩu</h3>
        <form className="grid max-w-lg gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label="Mật khẩu hiện tại" required htmlFor="pw-cur" error={fieldError(err, 'current')}><Input id="pw-cur" type="password" autoComplete="current-password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} /></Field>
          <Field label="Mật khẩu mới" required htmlFor="pw-new" hint="Tối thiểu 10 ký tự" error={fieldError(err, 'next')}><Input id="pw-new" type="password" autoComplete="new-password" value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} /></Field>
          <Field label="Nhập lại mật khẩu mới" required htmlFor="pw-cf" error={mismatch ? 'Không khớp mật khẩu mới' : null}><Input id="pw-cf" type="password" autoComplete="new-password" value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} /></Field>
          {err && !err.field_errors && <p className="text-[13px] text-danger">{err.message}</p>}
          <div><Button type="submit" variant="primary" loading={busy} disabledReason={!form.current || form.next.length < 10 || mismatch ? 'Điền đủ và khớp mật khẩu' : null}>Đổi mật khẩu</Button></div>
        </form>
      </Card>
    </div>
  );
}

