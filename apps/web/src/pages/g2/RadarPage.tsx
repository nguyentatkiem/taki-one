import { PLATFORM_LABELS, SCHEDULE_LABELS } from '@tva/contracts';
import {
  Badge, Button, Card, CardHeader, DataTable, DemoBadge, EmptyState, ErrorState, FilterBar, formatNumber, formatRelative, formatDateTime, Input, LoadMore, MetricCard, MobileActionBar, PageHeader, PlatformBadge, Select, StatusBadge, useToast, type Column,
} from '@tva/ui';
import { AlertTriangle, CalendarClock, Compass, Plus, RefreshCw, Radar, Users, Video } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { errorText, flatPages, request, useApiList } from '../../lib/api';
import { qs, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { AddCompetitorModal, platformOptions, SourceStatus, Thumb } from './components';

type Competitor = {
  id: string;
  name: string | null;
  handle: string | null;
  url: string;
  platform: string;
  niche: string | null;
  group_name: string | null;
  tags: string[];
  schedule: string;
  status: string;
  source_status: string;
  last_collected_at: string | null;
  last_error: string | null;
  new_videos: number;
  video_count: number;
  latest_videos: { id: string; title: string | null; thumbnail_url: string | null; duration_s: number | null }[];
  is_demo: boolean;
  revision: number;
};

export default function RadarPage() {
  const [f, set] = useUrlState({ platform: '', niche: '', group: '', status: '', q: '' });
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const toast = useToast();
  const deny = useDenyReason();
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);
  const list = useApiList<Competitor>(['g2', 'competitors', f], `/radar/competitors${qs({ ...f, limit: 25 })}`);
  const rows = flatPages(list.data);
  const meta: any = list.data?.pages[0]?.meta ?? {};
  const s = meta.summary ?? {};
  const denyRun = deny('production.run');

  const bulk = async (action: 'collect' | 'pause' | 'resume', ids: string[]) => {
    if (bulkBusy) return;
    setBulkBusy(action);
    try {
      const r = await request<any[]>('/radar/competitors/bulk', { method: 'POST', body: { ids, action } });
      const label = { collect: 'Đã tạo tác vụ thu thập', pause: 'Đã tạm dừng theo dõi', resume: 'Đã bật lại theo dõi' }[action];
      toast({ tone: r.meta.failed ? 'warning' : 'success', title: label, body: `Thành công ${r.meta.succeeded}, thất bại ${r.meta.failed}${r.meta.failed ? `: ${(r.data as any[]).filter((x) => !x.ok).map((x) => x.error).join('; ')}` : ''}` });
      setSelected(new Set());
      list.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Thao tác hàng loạt lỗi', body: errorText(e) });
    } finally {
      setBulkBusy(null);
    }
  };

  const columns: Column<Competitor>[] = [
    {
      key: 'name',
      header: 'Kênh / Đối thủ',
      cell: (c) => (
        <div className="flex min-w-[200px] items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-blue-50 text-[13px] font-bold text-primary">{(c.name ?? c.handle ?? '?').replace('@', '').slice(0, 1).toUpperCase()}</span>
          <div className="min-w-0">
            <Link to={keep(`/radar/competitors/${c.id}`)} className="block truncate font-medium text-ink hover:text-primary" onClick={(e) => e.stopPropagation()}>
              {c.name ?? c.handle ?? c.url}
            </Link>
            <p className="flex items-center gap-1.5 truncate text-[12px] text-muted">
              {c.handle ?? c.url} {c.is_demo && <DemoBadge />}
            </p>
          </div>
        </div>
      ),
    },
    { key: 'platform', header: 'Nền tảng', cell: (c) => <PlatformBadge platform={c.platform} /> },
    { key: 'niche', header: 'Ngách', cell: (c) => (c.niche ? <Badge tone="info">{c.niche}</Badge> : <span className="text-muted">Chưa gắn</span>) },
    { key: 'group', header: 'Nhóm theo dõi', hideOnMobile: true, cell: (c) => c.group_name ?? <span className="text-muted">-</span> },
    {
      key: 'new',
      header: 'Video mới (7 ngày)',
      cell: (c) => (
        <div className="flex items-center gap-1.5">
          {c.latest_videos.slice(0, 3).map((v) => (
            <Thumb key={v.id} title={v.title} platform={c.platform} duration={v.duration_s} url={v.thumbnail_url} className="hidden h-10 w-14 lg:block" />
          ))}
          <span className="ml-1 font-semibold">{formatNumber(c.new_videos, '0')}</span>
          <span className="text-[12px] text-muted">/ {c.video_count} video</span>
        </div>
      ),
    },
    {
      key: 'last',
      header: 'Lần thu thập cuối',
      cell: (c) => (
        <span title={c.last_collected_at ? formatDateTime(c.last_collected_at) : undefined} className="text-[13px]">
          {c.last_collected_at ? formatRelative(c.last_collected_at) : <span className="text-muted">Chưa thu thập</span>}
          <span className="block text-[11px] text-muted">Lịch: {SCHEDULE_LABELS[c.schedule] ?? c.schedule}</span>
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Trạng thái',
      cell: (c) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge kind="competitor" status={c.status} />
          <SourceStatus status={c.source_status} error={c.last_error} />
        </div>
      ),
    },
    {
      key: 'actions',
      header: <span className="sr-only">Thao tác</span>,
      align: 'right',
      cell: (c) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} disabledReason={denyRun ?? (c.status === 'paused' ? 'Đang tạm dừng theo dõi' : null)} loading={bulkBusy === 'collect' && selected.has(c.id)} onClick={() => bulk('collect', [c.id])}>
            Quét
          </Button>
          <Button size="sm" variant="ghost" disabledReason={denyRun} onClick={() => bulk(c.status === 'paused' ? 'resume' : 'pause', [c.id])}>
            {c.status === 'paused' ? 'Tiếp tục' : 'Tạm dừng'}
          </Button>
        </div>
      ),
    },
  ];

  const latest = (rows ?? []).flatMap((c) => c.latest_videos.map((v) => ({ ...v, competitor: c }))).slice(0, 4);

  return (
    <div>
      <PageHeader
        title="Radar đối thủ"
        code="S04"
        description="Theo dõi hoạt động, video mới và xu hướng nội dung từ các kênh đối thủ trong ngách."
        crumbs={[{ label: 'Radar thị trường' }, { label: 'Radar đối thủ' }]}
        actions={
          <>
            <Link to={keep('/radar/discover')}><Button icon={<Compass className="size-4" />}>Khám phá</Button></Link>
            <Button icon={<Plus className="size-4" />} disabledReason={denyRun} onClick={() => setAdding(true)}>Thêm đối thủ</Button>
            <Button variant="primary" icon={<RefreshCw className="size-4" />} disabledReason={denyRun ?? (selected.size ? null : 'Chọn đối thủ trong bảng để quét')} loading={bulkBusy === 'collect'} onClick={() => bulk('collect', [...selected])}>
              Quét nguồn{selected.size ? ` (${selected.size})` : ''}
            </Button>
          </>
        }
      />
      <div className="grid gap-5 xl:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-5">
          <div className="grid gap-3 sm:grid-cols-3">
            <MetricCard label="Đang theo dõi" icon={<Users className="size-4" />} value={s.tracking != null ? formatNumber(s.tracking) : null} onClick={() => set({ status: '' })} />
            <MetricCard label="Video mới (7 ngày)" icon={<Video className="size-4" />} value={s.new_videos_7d != null ? formatNumber(s.new_videos_7d) : null} delta={s.new_videos_prev ? (s.new_videos_7d - s.new_videos_prev) / s.new_videos_prev : null} deltaLabel="so với 7 ngày trước" syncedAt={s.last_collected_at} />
            <MetricCard label="Nguồn cần kiểm tra" icon={<AlertTriangle className="size-4" />} value={s.attention != null ? formatNumber(s.attention) : null} onClick={() => set({ status: 'attention' })} />
          </div>
          <Card>
            <div className="border-b border-line p-4">
              <FilterBar>
                <Select aria-label="Nền tảng" className="w-40" value={f.platform} placeholder="Tất cả nền tảng" options={platformOptions} onChange={(e) => set({ platform: e.target.value })} />
                <Select aria-label="Ngách" className="w-48" value={f.niche} placeholder="Tất cả ngách" options={(s.niches ?? []).map((n: string) => ({ value: n, label: n }))} onChange={(e) => set({ niche: e.target.value })} />
                <Select aria-label="Nhóm" className="w-44" value={f.group} placeholder="Tất cả nhóm" options={(s.groups ?? []).map((n: string) => ({ value: n, label: n }))} onChange={(e) => set({ group: e.target.value })} />
                <Select aria-label="Trạng thái" className="w-44" value={f.status} placeholder="Mọi trạng thái" options={[{ value: 'active', label: 'Đang theo dõi' }, { value: 'pending', label: 'Chờ xác thực' }, { value: 'paused', label: 'Tạm dừng' }, { value: 'error', label: 'Lỗi nguồn' }, { value: 'attention', label: 'Cần kiểm tra' }]} onChange={(e) => set({ status: e.target.value })} />
                <Input aria-label="Tìm kênh đối thủ" className="w-56" placeholder="Tìm kênh đối thủ…" defaultValue={f.q} onKeyDown={(e) => e.key === 'Enter' && set({ q: (e.target as HTMLInputElement).value })} onBlur={(e) => e.target.value !== f.q && set({ q: e.target.value })} />
              </FilterBar>
              {selected.size > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-input bg-blue-50 px-3 py-2 text-[13px]">
                  <span>Đã chọn {selected.size}</span>
                  <Button size="sm" loading={bulkBusy === 'collect'} disabledReason={denyRun} onClick={() => bulk('collect', [...selected])}>Quét</Button>
                  <Button size="sm" loading={bulkBusy === 'pause'} disabledReason={denyRun} onClick={() => bulk('pause', [...selected])}>Tạm dừng</Button>
                  <Button size="sm" loading={bulkBusy === 'resume'} disabledReason={denyRun} onClick={() => bulk('resume', [...selected])}>Bật lại</Button>
                  <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Bỏ chọn</Button>
                </div>
              )}
            </div>
            <DataTable
              columns={columns}
              rows={rows}
              loading={list.isPending}
              error={list.error}
              onRetry={() => list.refetch()}
              selectable
              selected={selected}
              onSelectedChange={setSelected}
              onRowClick={(c) => nav(keep(`/radar/competitors/${c.id}`))}
              empty={
                <EmptyState
                  icon={<Radar className="size-6" />}
                  title={Object.values(f).some(Boolean) ? 'Không có đối thủ khớp bộ lọc' : 'Chưa theo dõi đối thủ nào'}
                  description="Thêm URL kênh TikTok, Facebook hoặc YouTube để bắt đầu. Số liệu chỉ có khi nguồn được kết nối hoặc nhập tay."
                  action={<Button variant="primary" icon={<Plus className="size-4" />} disabledReason={denyRun} onClick={() => setAdding(true)}>Thêm đối thủ</Button>}
                />
              }
              footer={<LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={rows?.length} />}
            />
            {list.isRefetchError && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
          </Card>
        </div>
        <aside className="space-y-5">
          <Card>
            <CardHeader title="Lịch quét & theo dõi" icon={<CalendarClock className="size-4" />} />
            <ul className="space-y-2.5 px-5 pb-4 text-[13px]">
              {(s.schedules ?? []).length === 0 && <li className="text-muted">Chưa có lịch thu thập.</li>}
              {(s.schedules ?? []).map((x: any) => (
                <li key={x.schedule} className="flex items-center justify-between">
                  <span>{SCHEDULE_LABELS[x.schedule] ?? x.schedule}</span>
                  <Badge tone={x.schedule === 'manual' ? 'muted' : 'info'}>{x.n} nguồn</Badge>
                </li>
              ))}
              <li className="flex justify-between border-t border-line pt-2.5"><span className="text-muted">Lần quét gần nhất</span><span>{s.last_collected_at ? formatRelative(s.last_collected_at) : 'Chưa có'}</span></li>
              <li className="flex justify-between"><span className="text-muted">Lần quét tiếp theo</span><span>{s.next_collect_at ? formatDateTime(s.next_collect_at) : 'Không có lịch'}</span></li>
            </ul>
          </Card>
          <Card>
            <CardHeader title="Video mới nhất từ đối thủ" icon={<Video className="size-4" />} actions={<Link to={keep('/radar/discover')} className="text-[13px] font-medium text-primary hover:underline">Xem tất cả</Link>} />
            <ul className="space-y-3 px-5 pb-4">
              {!latest.length && <li className="text-[13px] text-muted">Chưa có video.</li>}
              {latest.map((v) => (
                <li key={v.id}>
                  <Link to={keep(`/radar/references/${v.id}`)} className="flex gap-3 rounded-input hover:bg-slate-50">
                    <Thumb title={v.title} platform={v.competitor.platform} duration={v.duration_s} url={v.thumbnail_url} className="h-16 w-24" />
                    <div className="min-w-0 text-[13px]">
                      <p className="line-clamp-2 font-medium text-ink">{v.title ?? 'Không có tiêu đề'}</p>
                      <p className="mt-0.5 text-[12px] text-muted">{v.competitor.name} · {PLATFORM_LABELS[v.competitor.platform]}</p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </aside>
      </div>
      <MobileActionBar>
        <Button className="flex-1" icon={<Plus className="size-4" />} disabledReason={denyRun} onClick={() => setAdding(true)}>Thêm đối thủ</Button>
        <Button className="flex-1" variant="primary" disabledReason={denyRun ?? (selected.size ? null : 'Chọn đối thủ để quét')} onClick={() => bulk('collect', [...selected])}>Quét ({selected.size})</Button>
      </MobileActionBar>
      <AddCompetitorModal open={adding} onClose={() => setAdding(false)} onDone={() => list.refetch()} />
    </div>
  );
}
