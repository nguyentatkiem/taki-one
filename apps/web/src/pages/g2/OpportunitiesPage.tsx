import { PRIORITY_BUCKETS, STATUS_LABELS } from '@tva/contracts';
import {
  Button, Card, DataTable, DemoBadge, EmptyState, FilterBar, Input, LoadMore, MobileActionBar, PageHeader, Select, StatusBadge, type Column,
} from '@tva/ui';
import { CalendarDays, Flame, Info, Plus, RefreshCw, Search, Send, Zap } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { flatPages, useApiList } from '../../lib/api';
import { qs, useGlobalFilters, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { ConfidenceBadge, CreateOpportunityModal, platformOptions, ScoreChip, Thumb, windowLabel } from './components';

type Opp = {
  id: string;
  title: string;
  topic: string | null;
  brand_name: string | null;
  status: string;
  scores: any;
  confidence: string | null;
  algorithm_version: string | null;
  scored_at: string | null;
  window_start: string | null;
  window_end: string | null;
  main_reference: { id: string; title: string | null; platform: string; thumbnail_url: string | null; duration_s: number | null } | null;
  task_count: number;
  is_demo: boolean;
};

export default function OpportunitiesPage() {
  const [f, set] = useUrlState({ status: '', topic: '', priority: '', platform: '', q: '' });
  const g = useGlobalFilters();
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const deny = useDenyReason()('production.run');
  const [creating, setCreating] = useState(false);
  const brandId = g.brand;
  const list = useApiList<Opp>(['g2', 'opps', f, brandId], `/opportunities${qs({ ...f, brand_id: brandId, limit: 25 })}`);
  const rows = flatPages(list.data);
  const counts: any = (list.data?.pages[0]?.meta as any)?.counts ?? {};
  const totalOpen = (counts.ready_now ?? 0) + (counts.needs_review ?? 0);
  const readyPct = totalOpen ? Math.round(((counts.ready_now ?? 0) / totalOpen) * 100) : 0;

  const columns: Column<Opp>[] = [
    {
      key: 'title',
      header: 'Cơ hội / Chủ đề',
      cell: (o) => (
        <div className="flex min-w-0 items-center gap-3 md:min-w-[260px]">
          <Thumb title={o.main_reference?.title ?? o.title} platform={o.main_reference?.platform} duration={o.main_reference?.duration_s} url={o.main_reference?.thumbnail_url} className="h-14 w-24" />
          <div className="min-w-0">
            <Link to={keep(`/opportunities/${o.id}`)} onClick={(e) => e.stopPropagation()} className="line-clamp-2 font-medium text-ink hover:text-primary">{o.title}</Link>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">{o.topic ?? 'Chưa gắn chủ đề'}{o.brand_name ? ` · ${o.brand_name}` : ''} {o.is_demo && <DemoBadge />}</p>
          </div>
        </div>
      ),
    },
    { key: 'b', header: <span title="Điểm bùng nổ B: tốc độ so với trung vị video cùng kênh, cùng nhóm tuổi">Bùng nổ</span>, align: 'center', cell: (o) => <ScoreChip value={o.scores?.burst} reason={o.scores?.burst_reason} /> },
    { key: 'f', header: <span title="Điểm phù hợp F: 40% khách hàng, 30% chủ đề, 30% mục tiêu">Phù hợp</span>, align: 'center', cell: (o) => <ScoreChip value={o.scores?.fit} /> },
    { key: 't', header: <span title="Điểm kịp thời T theo cửa sổ thời điểm">Kịp thời</span>, align: 'center', hideOnMobile: true, cell: (o) => <ScoreChip value={o.scores?.timeliness} reason={o.scores?.timeliness_reason} /> },
    { key: 'p', header: <span title="P = 0,45B + 0,35F + 0,20T; thiếu B thì để trống">Ưu tiên</span>, align: 'center', cell: (o) => <ScoreChip value={o.scores?.priority} reason={o.scores?.priority_reason} /> },
    { key: 'c', header: <span title="Độ tin cậy của dữ liệu, không phải xác suất viral">Độ tin cậy</span>, cell: (o) => <ConfidenceBadge level={o.confidence} /> },
    { key: 'w', header: 'Cửa sổ thời gian', cell: (o) => <span className="flex items-center gap-1.5 text-[13px]"><CalendarDays className="size-3.5 text-muted" />{windowLabel(o.window_end, o.window_start)}</span> },
    { key: 's', header: 'Trạng thái', cell: (o) => <StatusBadge kind="opportunity" status={o.status} /> },
    {
      key: 'a',
      header: <span className="sr-only">Thao tác</span>,
      align: 'right',
      cell: (o) =>
        ['new', 'evaluating', 'selected'].includes(o.status) ? (
          <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} disabledReason={deny} onClick={(e) => { e.stopPropagation(); nav(keep(`/opportunities/${o.id}?assign=1`)); }}>Giao agent</Button>
        ) : o.status === 'assigned' ? (
          <span className="text-[12px] text-muted">{o.task_count} nhiệm vụ</span>
        ) : null,
    },
  ];

  return (
    <div>
      <PageHeader
        title="Cơ hội viral"
        code="S07"
        description="Phát hiện và chấm điểm chủ đề có tiềm năng tăng trưởng. Điểm là heuristic khởi tạo, không phải xác suất viral."
        crumbs={[{ label: 'Cơ hội viral' }]}
        actions={
          <>
            <Button icon={<RefreshCw className="size-4" />} loading={list.isRefetching} onClick={() => list.refetch()}>Làm mới</Button>
            <Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny} onClick={() => setCreating(true)}>Tạo cơ hội</Button>
          </>
        }
      />
      <div className="mb-5 grid gap-3 md:grid-cols-[1fr_1fr_1.3fr]">
        <button type="button" onClick={() => set({ priority: 'high', status: 'open' })} className="flex items-center gap-4 rounded-card border border-green-200 bg-green-50/60 p-4 text-left hover:border-success">
          <span className="rounded-full bg-green-100 p-3 text-success"><Zap className="size-5" /></span>
          <span>
            <span className="block text-2xl font-bold text-success">{counts.ready_now ?? 0}</span>
            <span className="block font-semibold text-ink">Đáng làm ngay</span>
            <span className="block text-[12px] text-muted">Ưu tiên từ 70, chưa giao</span>
          </span>
        </button>
        <button type="button" onClick={() => set({ priority: '', status: 'open' })} className="flex items-center gap-4 rounded-card border border-amber-200 bg-amber-50/60 p-4 text-left hover:border-warning">
          <span className="rounded-full bg-amber-100 p-3 text-warning"><Search className="size-5" /></span>
          <span>
            <span className="block text-2xl font-bold text-warning">{counts.needs_review ?? 0}</span>
            <span className="block font-semibold text-ink">Cần đánh giá</span>
            <span className="block text-[12px] text-muted">{counts.manual_review ?? 0} cơ hội thiếu dữ liệu, cần xem thủ công</span>
          </span>
        </button>
        <Card className="p-4">
          <p className="font-semibold">Tổng quan cơ hội đang mở ({totalOpen})</p>
          <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`Đáng làm ngay ${readyPct}%, cần đánh giá ${100 - readyPct}%`}>
            <div className="bg-success" style={{ width: `${readyPct}%` }} />
            <div className="bg-amber-400" style={{ width: `${totalOpen ? 100 - readyPct : 0}%` }} />
          </div>
          <p className="mt-2 flex flex-wrap gap-x-4 text-[12px] text-muted">
            <span>● Đáng làm ngay: {counts.ready_now ?? 0} ({readyPct}%)</span>
            <span>● Cần đánh giá: {counts.needs_review ?? 0}</span>
            <span>Đã giao: {counts.assigned ?? 0}</span>
          </p>
        </Card>
      </div>
      <Card>
        <div className="border-b border-line p-4">
          <FilterBar>
            <Select aria-label="Nền tảng" className="w-40" value={f.platform} placeholder="Tất cả nền tảng" options={platformOptions} onChange={(e) => set({ platform: e.target.value })} />
            <Select aria-label="Chủ đề" className="w-48" value={f.topic} placeholder="Tất cả chủ đề" options={(counts.topics ?? []).map((t: string) => ({ value: t, label: t }))} onChange={(e) => set({ topic: e.target.value })} />
            <Select aria-label="Điểm ưu tiên" className="w-44" value={f.priority} placeholder="Mọi điểm ưu tiên" options={PRIORITY_BUCKETS.map((p) => ({ value: p.value, label: p.label }))} onChange={(e) => set({ priority: e.target.value })} />
            <Select aria-label="Trạng thái" className="w-44" value={f.status} placeholder="Mọi trạng thái" options={[{ value: 'open', label: 'Đang mở' }, ...Object.entries(STATUS_LABELS.opportunity).map(([v, m]) => ({ value: v, label: m.label }))]} onChange={(e) => set({ status: e.target.value })} />
            <Input aria-label="Tìm cơ hội" className="w-56" placeholder="Tìm cơ hội…" defaultValue={f.q} onKeyDown={(e) => e.key === 'Enter' && set({ q: (e.target as HTMLInputElement).value })} onBlur={(e) => e.target.value !== f.q && set({ q: e.target.value })} />
          </FilterBar>
          <p className="mt-3 flex items-center gap-1.5 text-[12px] text-muted"><Info className="size-3.5" /> Ba điểm độc lập B, F, T thang 0 đến 100; độ tin cậy hiển thị riêng. Thuật toán ghi kèm từng cơ hội.</p>
        </div>
        <DataTable
          columns={columns}
          rows={rows}
          loading={list.isPending}
          error={list.error}
          onRetry={() => list.refetch()}
          onRowClick={(o) => nav(keep(`/opportunities/${o.id}`))}
          mobileTitle={(o) => o.title}
          empty={
            <EmptyState
              icon={<Flame className="size-6" />}
              title={Object.values(f).some(Boolean) ? 'Không có cơ hội khớp bộ lọc' : 'Chưa có cơ hội'}
              description="Tạo cơ hội từ video tham chiếu ở Radar hoặc Khám phá. Điểm chỉ tính khi có snapshot thật."
              action={<Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny} onClick={() => setCreating(true)}>Tạo cơ hội</Button>}
            />
          }
          footer={<LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={rows?.length} total={counts.total} />}
        />
      </Card>
      <MobileActionBar>
        <Button className="flex-1" variant="primary" icon={<Plus className="size-4" />} disabledReason={deny} onClick={() => setCreating(true)}>Tạo cơ hội</Button>
      </MobileActionBar>
      {creating && <CreateOpportunityModal open onClose={() => setCreating(false)} onCreated={(id) => nav(keep(`/opportunities/${id}`))} />}
    </div>
  );
}
