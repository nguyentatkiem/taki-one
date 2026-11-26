import { AGENT_TYPE_LABELS } from '@tva/contracts';
import { Badge, Button, Card, CardHeader, DataTable, EmptyState, FilterBar, formatMoney, formatRelative, MetricCard, PageHeader, PlatformBadge, Select, StatusBadge, useToast, type Column } from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Bot, Pause, Play, Plus, Search, Settings2, Zap } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { qs, useGlobalFilters, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { ModeBadge, shortId } from './_shared';

type AgentRow = {
  id: string; name: string; agent_type: string; status: string; mode: string; is_demo: boolean; description: string | null;
  channels: { id: string; name: string; platform: string }[]; task_count: number; video_count: number; active_runs: number;
  last_error: string | null; last_run_at: string | null; cost: { currency: string; actual: number }[]; config_version: number | null;
};

export default function AgentsPage() {
  const [f, set] = useUrlState({ q: '', status: '', agent_type: '' });
  const [search, setSearch] = useState(f.q);
  const g = useGlobalFilters();
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const deny = useDenyReason();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const list = useApi<AgentRow[]>(['agents', f, g.channel], `/agents${qs({ q: f.q, status: f.status, agent_type: f.agent_type, channel_id: g.channel })}`);
  const meta = useApi<any>(['agents-summary', g.channel], `/agents${qs({ channel_id: g.channel })}`);
  const runs = useApiList<any>(['runs', 'recent'], '/runs?limit=8');
  const summary = (meta.data ?? []).reduce((s: any, a: AgentRow) => ({ total: s.total + 1, active: s.active + (a.status === 'active' ? 1 : 0), paused: s.paused + (a.status === 'paused' ? 1 : 0), failing: s.failing + (a.last_error ? 1 : 0), running: s.running + a.active_runs }), { total: 0, active: 0, paused: 0, failing: 0, running: 0 });

  const toggle = async (a: AgentRow) => {
    const action = a.status === 'active' ? 'pause' : 'resume';
    setBusy(a.id);
    try {
      await api.post(`/agents/${a.id}/${action}`);
      toast({ tone: 'success', title: action === 'pause' ? `Đã tạm dừng ${a.name}` : `Đã tiếp tục ${a.name}`, body: action === 'pause' ? 'Agent ngừng nhận việc mới; bước đang chạy được kết thúc.' : undefined });
      qc.invalidateQueries({ queryKey: ['agents'] });
    } catch (e) {
      toast({ tone: 'error', title: 'Thao tác chưa thành công', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const columns: Column<AgentRow>[] = [
    { key: 'name', header: 'Agent', hideOnMobile: true, cell: (a) => (
      <div className="flex items-start gap-3">
        <span className="rounded-lg bg-blue-50 p-2 text-primary"><Bot className="size-4" /></span>
        <div className="min-w-0">
          <p className="font-medium text-ink">{a.name} {a.is_demo && <Badge tone="muted" className="ml-1">Demo</Badge>}</p>
          <p className="text-[12px] text-muted">{AGENT_TYPE_LABELS[a.agent_type] ?? a.agent_type}{a.config_version ? ` · cấu hình v${a.config_version}` : ''}</p>
        </div>
      </div>
    ) },
    { key: 'ch', header: 'Kênh áp dụng', cell: (a) => (a.channels.length ? <div className="flex flex-col gap-1">{a.channels.map((c) => <span key={c.id} className="flex items-center gap-1.5 text-[12px]"><PlatformBadge platform={c.platform} />{c.name}</span>)}</div> : <span className="text-[12px] text-muted">Chưa gắn kênh</span>) },
    { key: 'status', header: 'Trạng thái', cell: (a) => <StatusBadge kind="agent" status={a.status} /> },
    { key: 'mode', header: 'Chế độ', cell: (a) => <ModeBadge mode={a.mode} />, hideOnMobile: true },
    { key: 'out', header: 'Sản lượng', align: 'right', cell: (a) => <span title="Video đã tới chờ duyệt hoặc hoàn tất / nhiệm vụ">{a.video_count} video · {a.task_count} nhiệm vụ</span> },
    { key: 'run', header: 'Đang chạy', align: 'right', cell: (a) => (a.active_runs ? <Badge tone="info" dot>{a.active_runs}</Badge> : '0') },
    { key: 'err', header: 'Lỗi gần nhất', cell: (a) => (a.last_error ? <span className="flex max-w-[220px] items-start gap-1 text-[12px] text-danger"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /><span className="line-clamp-2">{a.last_error}</span></span> : <span className="text-[12px] text-muted">Không</span>) },
    { key: 'cost', header: 'Chi phí', align: 'right', cell: (a) => (a.cost.length ? a.cost.map((c) => <div key={c.currency}>{formatMoney(Number(c.actual), c.currency)}</div>) : <span className="text-[12px] text-muted">Chưa phát sinh</span>) },
    { key: 'last', header: 'Lần chạy cuối', cell: (a) => (a.last_run_at ? formatRelative(a.last_run_at) : 'Chưa chạy'), hideOnMobile: true },
    { key: 'act', header: '', cell: (a) => (
      <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="ghost" aria-label="Thiết lập" icon={<Settings2 className="size-4" />} onClick={() => nav(keep(`/agents/${a.id}/setup`))} />
        {['active', 'paused'].includes(a.status) && (
          <Button size="sm" variant="ghost" aria-label={a.status === 'active' ? 'Tạm dừng' : 'Tiếp tục'} loading={busy === a.id} disabledReason={deny('production.run')} icon={a.status === 'active' ? <Pause className="size-4" /> : <Play className="size-4" />} onClick={() => toggle(a)} />
        )}
      </div>
    ) },
  ];

  return (
    <div>
      <PageHeader
        title="Quản lý agent"
        code="S13"
        description="Trạng thái, sản lượng và chi phí của các agent video. Năm loại khởi tạo chạy trên cùng một engine bằng cấu hình."
        actions={<Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny('drafts.create')} onClick={() => nav(keep('/agents/new'))}>Tạo agent</Button>}
      />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <MetricCard label="Tổng agent" value={meta.data ? summary.total : null} icon={<Bot className="size-4" />} />
        <MetricCard label="Hoạt động" value={meta.data ? summary.active : null} icon={<Zap className="size-4" />} onClick={() => set({ status: 'active' })} />
        <MetricCard label="Tạm dừng" value={meta.data ? summary.paused : null} icon={<Pause className="size-4" />} onClick={() => set({ status: 'paused' })} />
        <MetricCard label="Có lỗi gần đây" value={meta.data ? summary.failing : null} icon={<AlertTriangle className="size-4" />} />
        <MetricCard label="Lần chạy đang mở" value={meta.data ? summary.running : null} icon={<Play className="size-4" />} />
      </div>
      <Card className="mb-5">
        <div className="border-b border-line p-4">
          <FilterBar>
            <form className="relative w-full sm:w-64" onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }); }}>
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => set({ q: search.trim() })} placeholder="Tìm agent…" aria-label="Tìm agent" className="h-10 w-full rounded-input border border-line pr-3 pl-9 text-sm focus:border-primary focus:outline-none" />
            </form>
            <Select aria-label="Trạng thái" className="w-auto" value={f.status} placeholder="Mọi trạng thái" onChange={(e) => set({ status: e.target.value })} options={[{ value: 'active', label: 'Hoạt động' }, { value: 'paused', label: 'Tạm dừng' }, { value: 'ready', label: 'Sẵn sàng' }, { value: 'draft', label: 'Bản nháp' }, { value: 'stopped', label: 'Đã dừng' }]} />
            <Select aria-label="Loại" className="w-auto" value={f.agent_type} placeholder="Mọi loại" onChange={(e) => set({ agent_type: e.target.value })} options={Object.entries(AGENT_TYPE_LABELS).map(([value, label]) => ({ value, label }))} />
          </FilterBar>
        </div>
        <DataTable
          columns={columns}
          rows={list.data}
          loading={list.isPending}
          error={list.error}
          onRetry={() => list.refetch()}
          onRowClick={(a) => nav(keep(`/agents/${a.id}`))}
          mobileTitle={(a) => <span>{a.name} <StatusBadge kind="agent" status={a.status} /></span>}
          empty={<EmptyState icon={<Bot className="size-6" />} title={f.q || f.status || f.agent_type || g.channel ? 'Không có agent khớp bộ lọc' : 'Chưa có agent nào'} description="Tạo agent từ năm loại khởi tạo: talking head, tin tức ngắn, phim ngắn, review sản phẩm, video hướng dẫn." />}
        />
      </Card>
      <Card>
        <CardHeader title="Lần chạy gần đây" />
        <DataTable
          rows={flatPages(runs.data)}
          loading={runs.isPending}
          error={runs.error}
          onRetry={() => runs.refetch()}
          onRowClick={(r) => nav(keep(`/agents/runs/${r.id}`))}
          empty={<EmptyState title="Chưa có lần chạy nào" />}
          columns={[
            { key: 'id', header: 'Lần chạy', cell: (r: any) => <span className="font-mono text-[12px]">{shortId(r.id)}</span> },
            { key: 'agent', header: 'Agent', cell: (r: any) => r.agent_name ?? '-' },
            { key: 'kind', header: 'Loại', cell: (r: any) => (r.kind === 'test' ? 'Chạy thử' : r.kind === 'scene_regenerate' ? 'Tạo lại cảnh' : 'Sản xuất') },
            { key: 'obj', header: 'Nhiệm vụ / video', cell: (r: any) => r.video_code ?? r.task_title ?? '-' },
            { key: 'st', header: 'Trạng thái', cell: (r: any) => <StatusBadge kind="run" status={r.status} /> },
            { key: 'cost', header: 'Chi phí', align: 'right', cell: (r: any) => (r.cost_minor != null ? formatMoney(Number(r.cost_minor), 'VND') : '-') },
            { key: 't', header: 'Thời điểm', cell: (r: any) => formatRelative(r.created_at) },
          ]}
        />
      </Card>
    </div>
  );
}
