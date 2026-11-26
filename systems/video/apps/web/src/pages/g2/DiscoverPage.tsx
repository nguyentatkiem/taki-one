import { PLATFORM_LABELS } from '@tva/contracts';
import { Badge, Button, Card, DemoBadge, EmptyState, FilterBar, formatNumber, formatRelative, Input, LoadingState, ErrorState, NotImplemented, PageHeader, PlatformBadge, Select, useToast } from '@tva/ui';
import { Bookmark, BookmarkCheck, Compass, Flame, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, ApiError, errorText, request, type Envelope } from '../../lib/api';
import { qs, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { ConfidenceBadge, CreateOpportunityModal, platformOptions, SourceStatus, Thumb } from './components';

type VideoCard = {
  type: 'video';
  id: string;
  title: string | null;
  url: string;
  platform: string;
  topic: string | null;
  thumbnail_url: string | null;
  published_at: string | null;
  competitor: { id: string; name: string } | null;
  saved: boolean;
  is_demo: boolean;
  reasons: string[];
  observed: { views: number; observed_at: string; source: string } | null;
  confidence: { level: string; velocity: number | null; reason: string };
};

export default function DiscoverPage() {
  const [f, set] = useUrlState({ topic: '', platform: '', since: '30d', language: '', confidence: '' });
  const [tab, setTab] = useState<'videos' | 'channels'>('videos');
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const toast = useToast();
  const deny = useDenyReason()('production.run');
  const [oppFor, setOppFor] = useState<VideoCard | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const env = useQuery<Envelope<{ videos: VideoCard[]; channels: any[] }>, ApiError>({
    queryKey: ['g2', 'discover', f],
    queryFn: ({ signal }) => request(`/radar/discover${qs(f)}`, { signal }),
    placeholderData: keepPreviousData,
  });
  const q = { ...env, data: env.data?.data, refetch: env.refetch };
  const capInfo: any = env.data?.meta?.discover_capability ?? null;

  const toggleSave = async (v: VideoCard) => {
    setBusy(v.id);
    try {
      await api.post(`/radar/references/${v.id}/save`, { saved: !v.saved });
      toast({ tone: 'success', title: v.saved ? 'Đã bỏ lưu tham chiếu' : 'Đã lưu làm video tham chiếu' });
      q.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Không lưu được', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Khám phá thị trường"
        code="S05"
        description="Kênh mới nổi và video theo chủ đề, kèm lý do xuất hiện và dữ liệu quan sát được."
        crumbs={[{ label: 'Radar thị trường', to: '/radar' }, { label: 'Khám phá' }]}
        renderLink={(to, c) => <Link to={keep(to)} className="hover:text-primary">{c}</Link>}
        actions={<Link to={keep('/radar')}><Button>Về Radar đối thủ</Button></Link>}
      />
      {capInfo && !capInfo.available && <NotImplemented className="mb-4" title="Chưa có nguồn khám phá thị trường" reason={`${capInfo.message}. Hệ thống không tự suy luận số người theo dõi hay doanh thu khi nguồn không cung cấp.`} />}
      <Card className="mb-5 p-4">
        <FilterBar>
          <Input aria-label="Chủ đề" className="w-60" placeholder="Chủ đề, ví dụ: AI, ghi âm…" defaultValue={f.topic} onKeyDown={(e) => e.key === 'Enter' && set({ topic: (e.target as HTMLInputElement).value })} onBlur={(e) => e.target.value !== f.topic && set({ topic: e.target.value })} />
          <Select aria-label="Nền tảng" className="w-40" value={f.platform} placeholder="Mọi nền tảng" options={platformOptions} onChange={(e) => set({ platform: e.target.value })} />
          <Select aria-label="Thời gian" className="w-40" value={f.since} options={[{ value: '24h', label: '24 giờ qua' }, { value: '7d', label: '7 ngày qua' }, { value: '30d', label: '30 ngày qua' }, { value: '90d', label: '90 ngày qua' }, { value: 'all', label: 'Mọi thời gian' }]} onChange={(e) => set({ since: e.target.value })} />
          <Select aria-label="Ngôn ngữ" className="w-36" value={f.language} placeholder="Mọi ngôn ngữ" options={[{ value: 'vi', label: 'Tiếng Việt' }, { value: 'en', label: 'Tiếng Anh' }]} onChange={(e) => set({ language: e.target.value })} />
          <Select aria-label="Độ tin cậy" className="w-44" value={f.confidence} placeholder="Mọi độ tin cậy" options={[{ value: 'high', label: 'Độ tin cậy cao' }, { value: 'medium', label: 'Trung bình' }, { value: 'low', label: 'Thấp' }]} onChange={(e) => set({ confidence: e.target.value })} />
        </FilterBar>
      </Card>
      <div className="mb-4 flex gap-2">
        <Button variant={tab === 'videos' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('videos')}>Video ({q.data?.videos?.length ?? 0})</Button>
        <Button variant={tab === 'channels' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('channels')}>Kênh ({q.data?.channels?.length ?? 0})</Button>
      </div>
      {q.isPending ? (
        <LoadingState />
      ) : q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : tab === 'videos' ? (
        !q.data?.videos.length ? (
          <Card><EmptyState icon={<Compass className="size-6" />} title="Không có video khớp bộ lọc" description="Thử nới khoảng thời gian hoặc bỏ bớt điều kiện. Dữ liệu khám phá lấy từ nguồn đang theo dõi." /></Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {q.data.videos.map((v) => (
              <Card key={v.id} className="flex flex-col p-4">
                <Link to={keep(`/radar/references/${v.id}`)} className="flex gap-3">
                  <Thumb title={v.title} platform={v.platform} url={v.thumbnail_url} className="h-20 w-32" />
                  <div className="min-w-0">
                    <p className="line-clamp-2 font-medium text-ink hover:text-primary">{v.title ?? v.url}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                      <PlatformBadge platform={v.platform} /> {v.competitor?.name ?? 'Nguồn lẻ'} {v.is_demo && <DemoBadge />}
                    </p>
                  </div>
                </Link>
                <ul className="mt-3 flex flex-wrap gap-1.5">
                  {v.reasons.map((r) => <li key={r}><Badge tone="neutral">{r}</Badge></li>)}
                </ul>
                <div className="mt-3 grid grid-cols-2 gap-2 rounded-input bg-slate-50 p-2.5 text-[12px]">
                  <div>
                    <p className="text-muted">Lượt xem quan sát</p>
                    <p className="font-semibold text-ink">{v.observed ? formatNumber(v.observed.views) : 'Chưa có dữ liệu'}</p>
                    {v.observed && <p className="text-muted">{formatRelative(v.observed.observed_at)} · nguồn {v.observed.source}</p>}
                  </div>
                  <div>
                    <p className="text-muted">Tốc độ</p>
                    <p className="font-semibold text-ink">{v.confidence.velocity != null ? `${formatNumber(Math.round(v.confidence.velocity))}/giờ` : 'Chưa tính được'}</p>
                    <div className="mt-0.5" title={v.confidence.reason}><ConfidenceBadge level={v.confidence.level} /></div>
                  </div>
                </div>
                <div className="mt-auto flex flex-wrap gap-2 pt-3">
                  <Button size="sm" icon={v.saved ? <BookmarkCheck className="size-3.5" /> : <Bookmark className="size-3.5" />} loading={busy === v.id} disabledReason={deny} onClick={() => toggleSave(v)}>
                    {v.saved ? 'Đã lưu' : 'Lưu tham chiếu'}
                  </Button>
                  <Button size="sm" variant="primary" icon={<Flame className="size-3.5" />} disabledReason={deny} onClick={() => setOppFor(v)}>Tạo cơ hội</Button>
                </div>
              </Card>
            ))}
          </div>
        )
      ) : !q.data?.channels.length ? (
        <Card><EmptyState title="Không có kênh khớp bộ lọc" action={<Link to={keep('/radar')}><Button icon={<Plus className="size-4" />}>Thêm đối thủ</Button></Link>} /></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {q.data.channels.map((c) => (
            <Card key={c.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link to={keep(`/radar/competitors/${c.id}`)} className="font-medium text-ink hover:text-primary">{c.name}</Link>
                  <p className="mt-1 flex items-center gap-1.5 text-[12px] text-muted"><PlatformBadge platform={c.platform} /> {c.niche ?? 'Chưa gắn ngách'} {c.is_demo && <DemoBadge />}</p>
                </div>
                <SourceStatus status={c.source_status} />
              </div>
              <ul className="mt-3 flex flex-wrap gap-1.5">{c.reasons.map((r: string) => <li key={r}><Badge>{r}</Badge></li>)}</ul>
              <p className="mt-3 text-[12px] text-muted">Người theo dõi: <b>Nguồn chưa cung cấp</b> · Thu thập {c.last_collected_at ? formatRelative(c.last_collected_at) : 'chưa có'}</p>
              <p className="mt-1 text-[12px] text-muted">{PLATFORM_LABELS[c.platform]} · đang được theo dõi</p>
            </Card>
          ))}
        </div>
      )}
      {oppFor && (
        <CreateOpportunityModal
          open
          onClose={() => setOppFor(null)}
          referenceIds={[oppFor.id]}
          defaultTitle={oppFor.title}
          onCreated={(id) => { setOppFor(null); nav(keep(`/opportunities/${id}`)); }}
        />
      )}
    </div>
  );
}
