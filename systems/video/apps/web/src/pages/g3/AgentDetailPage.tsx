import { AGENT_MODE_LABELS } from '@tva/contracts';
import {
  Badge, Button, Card, CardHeader, ConfirmDialog, CostSummary, DataTable, EmptyState, ErrorState, formatDateTime, formatMoney, formatRelative, KeyValue, LoadingState, MobileActionBar, PageHeader, PlatformBadge, Select, StatusBadge, useToast,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Pause, Play, Rocket, Settings2, Square, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, errorText, newIdempotencyKey, useApi } from '../../lib/api';
import { useKeepGlobal } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { agentTypeLabel, KLink, ModeBadge, shortId, useCrumbLink } from './_shared';

export default function AgentDetailPage() {
  const { id = '' } = useParams();
  const q = useApi<any>(['agent', id], `/agents/${id}`);
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const toast = useToast();
  const deny = useDenyReason();
  const crumb = useCrumbLink();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'stop' | 'run'>(null);
  const [runChannel, setRunChannel] = useState('');

  if (q.isPending) return <LoadingState />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const a = q.data;
  const refresh = () => { qc.invalidateQueries({ queryKey: ['agent', id] }); qc.invalidateQueries({ queryKey: ['agents'] }); };
  const act = async (kind: 'pause' | 'resume' | 'stop' | 'activate' | 'test' | 'run') => {
    setBusy(kind);
    try {
      if (kind === 'test' || kind === 'run') {
        const r = await api.post<any>(`/agents/${id}/${kind === 'test' ? 'test-run' : 'runs'}`, kind === 'run' && runChannel ? { channel_id: runChannel } : {}, newIdempotencyKey(kind));
        toast({ tone: 'success', title: kind === 'test' ? 'Đã tạo lần chạy thử' : 'Đã tạo lần chạy sản xuất' });
        nav(keep(`/agents/runs/${r.run_id}`));
        return;
      }
      const r = await api.post<any>(`/agents/${id}/${kind}`);
      toast({ tone: 'success', title: kind === 'stop' ? `Đã dừng agent; yêu cầu huỷ ${r.cancel_requested} lần chạy` : kind === 'pause' ? 'Đã tạm dừng' : kind === 'resume' ? 'Đã tiếp tục' : 'Đã kích hoạt', body: r.note });
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Thao tác chưa thành công', body: errorText(e) });
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };
  const blockers: string[] = a.activation?.blockers ?? [];
  const warnings: string[] = a.activation?.warnings ?? [];
  const actions = (
    <>
      <Button icon={<Settings2 className="size-4" />} onClick={() => nav(keep(`/agents/${id}/setup`))}>Thiết lập</Button>
      {['draft', 'ready'].includes(a.status) && <Button variant="primary" icon={<Rocket className="size-4" />} loading={busy === 'activate'} disabledReason={deny('versions.release', blockers.length ? 'Còn điều kiện chưa đạt' : null)} onClick={() => act('activate')}>Kích hoạt</Button>}
      {a.status === 'active' && <Button icon={<Pause className="size-4" />} loading={busy === 'pause'} disabledReason={deny('production.run')} onClick={() => act('pause')}>Tạm dừng</Button>}
      {a.status === 'paused' && <Button icon={<Play className="size-4" />} loading={busy === 'resume'} disabledReason={deny('production.run')} onClick={() => act('resume')}>Tiếp tục</Button>}
      {['draft', 'ready', 'active', 'paused'].includes(a.status) && <Button variant="danger" icon={<Square className="size-4" />} disabledReason={deny('production.run')} onClick={() => setConfirm('stop')}>Dừng</Button>}
      <Button loading={busy === 'test'} disabledReason={deny('production.run', ['stopped', 'paused'].includes(a.status) ? 'Agent đang tạm dừng hoặc đã dừng' : blockers.some((b) => b.startsWith('Cấu hình chưa hợp lệ')) ? 'Cấu hình chưa đủ' : null)} onClick={() => act('test')}>Chạy thử</Button>
      <Button variant="primary" icon={<Play className="size-4" />} disabledReason={deny('production.run', a.status !== 'active' ? 'Agent chưa hoạt động' : null)} onClick={() => setConfirm('run')}>Chạy sản xuất</Button>
    </>
  );
  return (
    <div>
      <PageHeader
        title={a.name}
        code="S13"
        description={a.config?.goal ?? a.description ?? ''}
        crumbs={[{ label: 'Quản lý agent', to: '/agents' }, { label: a.name }]}
        renderLink={crumb}
        extra={<div className="flex flex-wrap items-center gap-2"><StatusBadge kind="agent" status={a.status} /><ModeBadge mode={a.mode} /><Badge tone="neutral">{agentTypeLabel(a.agent_type)}</Badge>{a.config_version && <Badge tone="neutral">Cấu hình v{a.config_version}</Badge>}{a.is_demo && <Badge tone="muted">Demo</Badge>}</div>}
        actions={<div className="hidden flex-wrap gap-2 md:flex">{actions}</div>}
      />
      {(blockers.length > 0 || warnings.length > 0) && (
        <Card className="mb-5 p-4">
          {blockers.map((b) => <p key={b} className="flex items-start gap-2 text-[13px] text-danger"><XCircle className="mt-0.5 size-4 shrink-0" />{b}</p>)}
          {warnings.map((w) => <p key={w} className="flex items-start gap-2 text-[13px] text-warning"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{w}</p>)}
        </Card>
      )}
      <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Card>
            <CardHeader title="Lần chạy gần đây" subtitle="Mỗi lần chạy chụp đúng phiên bản cấu hình, skill, phong cách tại thời điểm tạo" />
            <DataTable
              rows={a.runs}
              onRowClick={(r: any) => nav(keep(`/agents/runs/${r.id}`))}
              empty={<EmptyState title="Chưa có lần chạy nào" description="Bấm Chạy thử để kiểm tra cấu hình." />}
              columns={[
                { key: 'id', header: 'Lần chạy', cell: (r: any) => <span className="font-mono text-[12px]">{shortId(r.id)}</span> },
                { key: 'k', header: 'Loại', cell: (r: any) => (r.kind === 'test' ? 'Chạy thử' : r.kind === 'scene_regenerate' ? 'Tạo lại cảnh' : 'Sản xuất') },
                { key: 'o', header: 'Nhiệm vụ / video', cell: (r: any) => r.video_code ?? r.task_title ?? '-' },
                { key: 's', header: 'Trạng thái', cell: (r: any) => <StatusBadge kind="run" status={r.status} /> },
                { key: 'v', header: 'Cấu hình', cell: (r: any) => { const v = a.versions.find((x: any) => x.id === r.agent_config_version_id); return v ? `v${v.version_number}` : '-'; } },
                { key: 'c', header: 'Chi phí', align: 'right', cell: (r: any) => (r.cost_minor != null ? formatMoney(Number(r.cost_minor), 'VND') : '-') },
                { key: 't', header: 'Thời điểm', cell: (r: any) => formatRelative(r.created_at) },
              ]}
            />
          </Card>
          <Card>
            <CardHeader title="Lịch sử phiên bản cấu hình" subtitle="Chạy lại sau khi đổi cấu hình tạo run mới; lịch sử run cũ không bị ghi đè" />
            <ol className="space-y-2 px-5 pb-4">
              {a.versions.map((v: any, i: number) => {
                const prev = a.versions[i + 1];
                const skillChanged = prev && JSON.stringify(v.skill_version_ids) !== JSON.stringify(prev.skill_version_ids);
                const styleChanged = prev && v.style_version_id !== prev.style_version_id;
                return (
                  <li key={v.id} className="rounded-input border border-line p-3 text-[13px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">v{v.version_number}</span>
                      {v.id === a.current_config_version_id && <Badge tone="success">Đang dùng</Badge>}
                      {skillChanged && <Badge tone="info">Đổi skill</Badge>}
                      {styleChanged && <Badge tone="info">Đổi phong cách</Badge>}
                      <span className="ml-auto text-[12px] text-muted">{formatDateTime(v.created_at)} · {v.created_by_name ?? 'Hệ thống'}</span>
                    </div>
                    <p className="mt-1 text-muted">{v.change_note ?? 'Không có ghi chú'}</p>
                    <p className="mt-1 font-mono text-[11px] text-muted">hash {String(v.hash).slice(0, 12)}</p>
                  </li>
                );
              })}
            </ol>
          </Card>
        </div>
        <div className="flex flex-col gap-5">
          <Card>
            <CardHeader title="Cấu hình đang dùng" />
            <div className="px-5 pb-4">
              <KeyValue items={[
                { label: 'Chế độ', value: AGENT_MODE_LABELS[a.mode as keyof typeof AGENT_MODE_LABELS] ?? a.mode },
                { label: 'Skill', value: a.skills.length ? <ul className="space-y-1">{a.skills.map((s: any) => <li key={s.id}><KLink to={`/skills/${s.skill_id}?v=${s.id}`} className="text-primary hover:underline">{s.name} v{s.version_number}</KLink>{s.latest_released > s.version_number && <span className="ml-1 text-[12px] text-warning">(có v{s.latest_released})</span>}</li>)}</ul> : 'Chưa gắn' },
                { label: 'Phong cách', value: a.style ? <KLink to={`/styles/${a.style.style_id}?v=${a.style.id}`} className="text-primary hover:underline">{a.style.name} v{a.style.version_label}</KLink> : 'Mặc định hệ thống' },
                { label: 'Kênh', value: a.channels.length ? <div className="flex flex-col gap-1">{a.channels.map((c: any) => <span key={c.id} className="flex items-center gap-1.5"><PlatformBadge platform={c.platform} />{c.name}</span>)}</div> : 'Chưa chọn' },
                { label: 'Lịch', value: a.config?.trigger?.type === 'schedule' ? a.config.trigger.description ?? a.config.trigger.cron : a.config?.trigger?.type === 'opportunity' ? `Theo cơ hội từ ${a.config.trigger.min_priority} điểm` : 'Thủ công' },
                { label: 'Song song', value: `${a.config?.concurrency_limit ?? 1} tác vụ · thử lại ${a.config?.retry_policy?.max_retries ?? 2} lần` },
                { label: 'Ngân sách', value: `${a.config?.daily_budget ? formatMoney(a.config.daily_budget.amount_minor, a.config.daily_budget.currency) + '/ngày' : 'Không hạn mức ngày'}${a.config?.per_task_budget ? ' · ' + formatMoney(a.config.per_task_budget.amount_minor, a.config.per_task_budget.currency) + '/tác vụ' : ''}` },
                { label: 'Phụ trách sự cố', value: a.escalation_owner_user?.name ?? <span className="text-danger">Chưa có</span> },
              ]} />
            </div>
          </Card>
          <Card>
            <CardHeader title="Chi phí thực tế" />
            <div className="px-5 pb-4"><CostSummary totals={a.cost.totals} hasEstimate={a.cost.has_estimate} /></div>
          </Card>
          <Card>
            <CardHeader title="Kiểm tra kích hoạt" />
            <div className="space-y-1 px-5 pb-4 text-[13px]">
              {blockers.length ? null : <p className="flex items-center gap-2 text-success"><CheckCircle2 className="size-4" /> Đủ điều kiện</p>}
              <p className="text-muted">Công cụ cần: {(a.activation?.required ?? []).join(', ') || 'không'}</p>
              <p className="text-muted">Có kết nối: {(a.activation?.available ?? []).join(', ') || 'chưa có'}</p>
            </div>
          </Card>
        </div>
      </div>
      <MobileActionBar>
        <Button className="flex-1" onClick={() => nav(keep(`/agents/${id}/setup`))}>Thiết lập</Button>
        {a.status === 'active' ? <Button className="flex-1" onClick={() => act('pause')} loading={busy === 'pause'}>Tạm dừng</Button> : a.status === 'paused' ? <Button className="flex-1" onClick={() => act('resume')} loading={busy === 'resume'}>Tiếp tục</Button> : <Button className="flex-1" variant="primary" onClick={() => act('activate')} disabledReason={blockers.length ? 'Còn điều kiện chưa đạt' : null}>Kích hoạt</Button>}
      </MobileActionBar>
      <ConfirmDialog open={confirm === 'stop'} onClose={() => setConfirm(null)} loading={busy === 'stop'} tone="danger" title="Dừng agent?" description="Agent ngừng nhận việc; các lần chạy đang hoạt động được yêu cầu huỷ (bước đang chạy kết thúc rồi mới chốt). Video đã đăng ngoài nền tảng không tự được gỡ." confirmLabel="Dừng agent" onConfirm={() => act('stop')} />
      <ConfirmDialog open={confirm === 'run'} onClose={() => setConfirm(null)} loading={busy === 'run'} title="Chạy sản xuất" description="Tạo một lần chạy với cấu hình hiện tại; các bước trả phí sẽ dự trù ngân sách trước khi gọi nhà cung cấp. Video luôn dừng tại cổng duyệt." confirmLabel="Tạo lần chạy" onConfirm={() => act('run')}>
        <label className="mt-3 block text-[13px] font-medium" htmlFor="run-ch">Kênh đích</label>
        <Select id="run-ch" className="mt-1" value={runChannel} placeholder="Kênh đầu tiên trong cấu hình" onChange={(e) => setRunChannel(e.target.value)} options={a.channels.map((c: any) => ({ value: c.id, label: c.name }))} />
      </ConfirmDialog>
    </div>
  );
}
