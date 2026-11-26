import { ANALYTICS_WINDOW_LABELS, type AnalyticsGroupRow, type AnalyticsVideoRow } from '@tva/contracts';
import {
  Badge, Button, Card, CostSummary, DataTable, DemoBadge, Drawer, EmptyState, Field, formatCompact, formatDateTime, formatMoney, formatNumber,
  formatPercent, formatRelative, Input, KeyValue, LoadMore, MetricCard, Modal, PageHeader, PlatformBadge, ProgressBar, QueryState, Section, Select, Tabs, Textarea, useToast, type Column,
} from '@tva/ui';
import { BarChart3, CheckCircle2, Coins, Download, Eye, FileUp, Handshake, PlayCircle, RefreshCw, Send } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, errorText, useApi, useApiList, useApiMutation } from '../../lib/api';
import { useGlobalFilters, useKeepGlobal, useUnsavedChanges, useUrlState } from '../../lib/filters';
import { useDenyReason, useSession } from '../../lib/session';
import { BarList, Cell, ImprovementNav, LineChart, PERIOD_LABEL, WINDOW_OPTIONS } from './_shared';

type TabKey = 'videos' | 'channels' | 'topics' | 'styles' | 'agents' | 'costs';

export default function AnalyticsPage() {
  const g = useGlobalFilters();
  const { me } = useSession();
  const deny = useDenyReason();
  const toast = useToast();
  const [s, set] = useUrlState({ tab: 'videos', window: '24h', q: '', sort: 'views' });
  const [importOpen, setImportOpen] = useState(false);
  const base = `window=${s.window}&${g.qs}`;
  const summary = useApi<any>(['analytics', 'summary', base], `/analytics/summary?${base}`);
  const sync = useApiMutation(() => api.post('/analytics/sync', {}), [['analytics']]);
  const tab = s.tab as TabKey;

  const doSync = async () => {
    try {
      const r = await sync.mutateAsync(undefined);
      if (r.reason && !r.enqueued) toast({ tone: 'warning', title: 'Chưa làm mới được', body: r.reason });
      else toast({ tone: 'success', title: `Đã xếp lịch đồng bộ ${r.enqueued} bản đăng`, body: 'Số liệu cập nhật sau khi worker lấy xong. Bấm tải lại sau ít phút.' });
    } catch (e) {
      toast({ tone: 'error', title: 'Không làm mới được', body: errorText(e) });
    }
  };

  const exportHref = `/api/v1/analytics/export.csv?tab=${tab === 'costs' ? 'videos' : tab}&${base}`;
  const sum = summary.data;
  const k = sum?.kpis;
  const pct = (a: number | null | undefined, b: number | null | undefined) => (a != null && b ? (a - b) / b : null);

  return (
    <div>
      <ImprovementNav />
      <PageHeader
        code="S21"
        title="Hiệu quả video"
        icon={<BarChart3 className="size-6" />}
        description="Đo lường hiệu quả sau khi đăng, so sánh theo kênh, chủ đề, phong cách và agent. Chỉ so video ở cùng cửa sổ tuổi sau đăng."
        actions={
          <>
            <Field label="Cửa sổ dữ liệu" htmlFor="win" className="min-w-[180px]">
              <Select id="win" value={s.window} onChange={(e) => set({ window: e.target.value })} options={WINDOW_OPTIONS} />
            </Field>
            <div className="flex flex-wrap gap-2 self-end">
              <Button icon={<RefreshCw className="size-4" />} loading={sync.isPending} disabledReason={deny('production.run')} onClick={doSync}>Làm mới dữ liệu</Button>
              <Button icon={<FileUp className="size-4" />} disabledReason={deny('production.run')} onClick={() => setImportOpen(true)}>Nhập chỉ số</Button>
              <a href={exportHref} className="inline-flex h-10 items-center gap-2 rounded-input border border-line bg-surface px-4 text-sm font-medium hover:bg-slate-50" download>
                <Download className="size-4" /> Xuất CSV
              </a>
            </div>
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px] text-muted">
        {me.workspace?.is_demo && <DemoBadge label="Dữ liệu demo" />}
        <span>Khoảng đăng: {PERIOD_LABEL[g.period] ?? g.period} · Đo tại {ANALYTICS_WINDOW_LABELS[s.window as '24h' | '7d']}</span>
        {sum && (
          <>
            <span>· Nguồn: {sum.sources.length ? sum.sources.join(', ') : 'chưa có'}</span>
            <span>· Đồng bộ cuối: {sum.synced_at ? formatRelative(sum.synced_at) : 'chưa có'}</span>
            <span>· {sum.counts.mature} video đủ tuổi, {sum.counts.young} chưa đủ tuổi</span>
          </>
        )}
      </div>

      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {summary.isError && !k ? (
          <Card className="col-span-full p-4 text-[13px] text-danger">{summary.error?.message}</Card>
        ) : (
          <>
            <MetricCard
              label={`Lượt xem (${ANALYTICS_WINDOW_LABELS[s.window as '24h' | '7d']})`}
              icon={<Eye className="size-4" />}
              value={k?.views.value != null ? formatNumber(k.views.value) : null}
              reason={k?.views.reason}
              coverage={k?.views.coverage}
              syncedAt={sum?.synced_at}
              delta={k?.views.comparable ? pct(k.views.value, k.views.previous) : null}
            />
            <MetricCard
              label="Tỷ lệ xem hết"
              icon={<PlayCircle className="size-4" />}
              value={k?.completion_rate.value != null ? formatPercent(k.completion_rate.value, 1) : k?.completion_rate.unsupported ? 'Không hỗ trợ' : null}
              reason={k?.completion_rate.reason}
            />
            <MetricCard
              label="Chi phí / video hoàn thành"
              icon={<Coins className="size-4" />}
              value={k?.cost_per_completed_video.per_video.length ? k.cost_per_completed_video.per_video.map((c: any) => `${formatMoney(c.amount_minor, c.currency)}${c.is_estimate ? '*' : ''}`).join(' · ') : null}
              reason={k?.cost_per_completed_video.reason ?? (k ? 'Chưa phát sinh chi phí ghi nhận' : null)}
              delta={k?.cost_per_completed_video.comparable ? pct(k.cost_per_completed_video.per_video[0]?.amount_minor, k.cost_per_completed_video.previous[0]?.amount_minor) : null}
              invertDelta
            />
            <MetricCard
              label="Tỷ lệ duyệt lần đầu"
              icon={<CheckCircle2 className="size-4" />}
              value={k?.first_pass_rate.value != null ? `${formatPercent(k.first_pass_rate.value, 1)} (${k.first_pass_rate.approved_first}/${k.first_pass_rate.decided})` : null}
              reason={k?.first_pass_rate.reason}
              delta={k?.first_pass_rate.comparable && k.first_pass_rate.previous != null ? k.first_pass_rate.value - k.first_pass_rate.previous : null}
              deltaLabel="điểm so với kỳ trước"
            />
            <MetricCard
              label="Xuất bản thành công"
              icon={<Send className="size-4" />}
              value={k?.publish_success_rate.value != null ? `${formatPercent(k.publish_success_rate.value, 1)} (${k.publish_success_rate.published}/${k.publish_success_rate.started})` : null}
              reason={k?.publish_success_rate.reason}
              delta={k?.publish_success_rate.comparable && k.publish_success_rate.previous != null ? k.publish_success_rate.value - k.publish_success_rate.previous : null}
              deltaLabel="điểm so với kỳ trước"
            />
            <MetricCard label="Hiệu quả kinh doanh" icon={<Handshake className="size-4" />} value={null} reason={k?.business.revenue.reason ?? 'Chưa kết nối CRM, đơn hàng, doanh thu'} />
          </>
        )}
      </div>
      {k?.cost_per_completed_video.per_video.some((c: any) => c.is_estimate) && (
        <p className="-mt-3 mb-4 text-[12px] text-warning">* Có khoản chi phí ghi theo ước tính vì nhà cung cấp không trả chi phí thực.</p>
      )}

      <Tabs<TabKey>
        className="mb-4"
        value={tab}
        onChange={(v) => set({ tab: v })}
        tabs={[
          { value: 'videos', label: 'Video' },
          { value: 'channels', label: 'Kênh' },
          { value: 'topics', label: 'Chủ đề' },
          { value: 'styles', label: 'Phong cách' },
          { value: 'agents', label: 'Agent' },
          { value: 'costs', label: 'Chi phí' },
        ]}
      />

      {tab === 'videos' && <VideosTab base={base} summary={summary} s={s} set={set} />}
      {['channels', 'topics', 'styles', 'agents'].includes(tab) && <GroupTab tab={tab as 'channels'} base={base} />}
      {tab === 'costs' && <CostsTab base={base} />}

      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}

function VideosTab({ base, summary, s, set }: { base: string; summary: ReturnType<typeof useApi<any>>; s: Record<string, string>; set: (p: Record<string, string>) => void }) {
  const [term, setTerm] = useState(s.q);
  const list = useApiList<any>(['analytics', 'videos', base, s.q, s.sort], `/analytics/videos?${base}&limit=25&sort=${s.sort}${s.q ? `&q=${encodeURIComponent(s.q)}` : ''}`);
  const first = list.data?.pages[0]?.data as any;
  const items: AnalyticsVideoRow[] | undefined = list.data ? list.data.pages.flatMap((p: any) => p.data.items) : undefined;
  const young: AnalyticsVideoRow[] = first?.young ?? [];
  const sum = summary.data;
  const trendPoints = (sum?.trend ?? []).map((d: any) => ({ label: d.date.slice(8, 10) + '/' + d.date.slice(5, 7), value: d.views, hint: `${d.published} video đăng, ${d.with_data} có số liệu` }));
  const columns = videoColumns();
  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-[3fr_2fr]">
        <Section title={`Xu hướng lượt xem (${s.window === '7d' ? '7 ngày' : '24 giờ'} sau đăng, theo ngày đăng)`}>
          <div className="p-4">
            <QueryState query={summary}>{() => <LineChart points={trendPoints} valueLabel="lượt xem" />}</QueryState>
          </div>
        </Section>
        <Section title="So sánh theo phong cách video">
          <div className="p-4">
            <QueryState query={summary}>
              {(d: any) => (
                <BarList
                  items={d.styles.map((g: AnalyticsGroupRow) => ({ id: g.id, label: g.name, value: g.views_avg }))}
                  format={formatCompact}
                  extra={(id) => {
                    const g = d.styles.find((x: AnalyticsGroupRow) => x.id === id);
                    return g ? `${g.with_data}/${g.mature} có dữ liệu` : null;
                  }}
                />
              )}
            </QueryState>
            <p className="mt-3 text-[12px] text-muted">Lượt xem trung bình mỗi video đủ tuổi có dữ liệu. So sánh mang tính quan sát, chưa phải nguyên nhân.</p>
          </div>
        </Section>
      </div>

      <Section
        title={`Hiệu quả từng video (${s.window === '7d' ? '7 ngày' : '24 giờ'} sau đăng)`}
        actions={
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); set({ q: term }); }}>
            <Input aria-label="Tìm video" placeholder="Tìm theo tiêu đề, mã, chủ đề…" value={term} onChange={(e) => setTerm(e.target.value)} className="h-9 w-48 md:w-64" />
            <Select aria-label="Sắp xếp" className="h-9 w-auto" value={s.sort} onChange={(e) => set({ sort: e.target.value })} options={[{ value: 'views', label: 'Lượt xem' }, { value: 'published_at', label: 'Mới đăng' }, { value: 'cost', label: 'Chi phí' }]} />
          </form>
        }
      >
        <DataTable
          columns={columns}
          rows={items}
          loading={list.isPending}
          error={list.error}
          onRetry={() => list.refetch()}
          mobileTitle={(r) => r.title}
          empty={<EmptyState title="Chưa có video đủ tuổi đánh giá" description="Video cần đủ thời gian sau đăng theo cửa sổ đã chọn và có mốc quan sát gần mốc đó. Xem danh sách chưa đủ tuổi bên dưới hoặc nhập chỉ số thủ công." />}
          footer={<LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={items?.length} total={first?.total_mature} />}
        />
      </Section>

      <Section title={`Video chưa đủ tuổi đánh giá (${young.length})`}>
        {young.length ? (
          <ul className="divide-y divide-line">
            {young.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-[13px]">
                <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
                {r.channel && <PlatformBadge platform={r.channel.platform} />}
                <span className="text-muted">Đăng {formatRelative(r.published_at)} · cần đủ {s.window === '7d' ? '7 ngày' : '24 giờ'} mới so sánh</span>
                {r.is_demo && <DemoBadge />}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-5 py-4 text-[13px] text-muted">Không có video nào đang chờ đủ tuổi.</p>
        )}
      </Section>
    </div>
  );
}

function videoColumns(): Column<AnalyticsVideoRow>[] {
  return [
    {
      key: 'video',
      header: 'Video',
      hideOnMobile: true,
      cell: (r) => (
        <div className="flex min-w-[220px] items-center gap-3">
          <div className="h-12 w-9 shrink-0 overflow-hidden rounded bg-slate-200">{r.thumbnail_url && <img src={r.thumbnail_url} alt="" className="size-full object-cover" />}</div>
          <div className="min-w-0">
            <Link to={`/production/videos/${r.video_id}`} className="line-clamp-2 font-medium text-ink hover:text-primary">{r.title}</Link>
            <p className="text-[12px] text-muted">{r.video_code} {r.is_demo && <DemoBadge className="ml-1" />}</p>
          </div>
        </div>
      ),
    },
    { key: 'channel', header: 'Kênh', cell: (r) => (r.channel ? <span className="flex items-center gap-1.5"><PlatformBadge platform={r.channel.platform} /><span className="truncate">{r.channel.name}</span></span> : '-') },
    { key: 'style', header: 'Phong cách', cell: (r) => (r.style.name ? <Badge tone="info">{r.style.name}</Badge> : <span className="text-muted">Chưa gắn</span>) },
    { key: 'views', header: 'Lượt xem', align: 'right', cell: (r) => <Cell cell={r.views} /> },
    { key: 'completion', header: 'Xem hết', align: 'right', cell: (r) => <Cell cell={r.completion_rate} kind="percent" /> },
    { key: 'cost', header: 'Chi phí / video', align: 'right', cell: (r) => (r.cost.length ? r.cost.map((c) => `${formatMoney(c.amount_minor, c.currency)}${c.is_estimate ? '*' : ''}`).join(' · ') : <span className="text-muted">Chưa ghi nhận</span>) },
    { key: 'first', header: 'Duyệt lần đầu', align: 'center', cell: (r) => (r.first_pass == null ? <span className="text-muted">-</span> : r.first_pass ? <Badge tone="success">Có</Badge> : <Badge tone="warning">Không</Badge>) },
    { key: 'source', header: 'Nguồn dữ liệu', hideOnMobile: true, cell: (r) => <span className="text-[12px]">{sourceLabel(r.source, r.collection_method)}</span> },
    { key: 'synced', header: 'Đồng bộ cuối', hideOnMobile: true, cell: (r) => <span className="text-[12px] text-muted" title={formatDateTime(r.synced_at)}>{r.synced_at ? formatRelative(r.synced_at) : 'Chưa có'}</span> },
    { key: 'coverage', header: 'Độ phủ', cell: (r) => (r.coverage == null ? <span className="text-muted">-</span> : <div className="w-24"><ProgressBar value={r.coverage} tone={r.coverage >= 0.9 ? 'success' : r.coverage >= 0.5 ? 'warning' : 'danger'} label="Độ phủ dữ liệu" /></div>) },
  ];
}

function sourceLabel(source: string | null, method: string | null) {
  if (!source) return 'Chưa có';
  if (method === 'mock' || source === 'mock') return 'Mô phỏng (mock)';
  if (method === 'demo' || source === 'demo') return 'Demo';
  if (source.startsWith('manual')) return 'Nhập thủ công';
  if (source.startsWith('import')) return 'Nhập CSV';
  return source;
}

function GroupTab({ tab, base }: { tab: 'channels' | 'topics' | 'styles' | 'agents'; base: string }) {
  const q = useApi<AnalyticsGroupRow[]>(['analytics', tab, base], `/analytics/${tab}?${base}`);
  const title = { channels: 'Kênh', topics: 'Chủ đề', styles: 'Phong cách', agents: 'Agent' }[tab];
  const cols: Column<AnalyticsGroupRow>[] = [
    { key: 'name', header: title, hideOnMobile: true, cell: (g) => <span className="font-medium">{g.name}</span> },
    { key: 'pubs', header: 'Bản đăng', align: 'right', cell: (g) => formatNumber(g.publications) },
    { key: 'mature', header: 'Đủ tuổi / có dữ liệu', align: 'right', cell: (g) => `${g.mature} / ${g.with_data}` },
    { key: 'total', header: 'Tổng lượt xem', align: 'right', cell: (g) => (g.views_total == null ? <span className="text-muted">Chưa có dữ liệu</span> : formatNumber(g.views_total)) },
    { key: 'avg', header: 'TB mỗi video', align: 'right', cell: (g) => (g.views_avg == null ? <span className="text-muted">-</span> : formatNumber(g.views_avg)) },
    { key: 'comp', header: 'Xem hết', align: 'right', cell: (g) => <Cell cell={g.completion_rate} kind="percent" /> },
    { key: 'fp', header: 'Duyệt lần đầu', align: 'right', cell: (g) => (g.first_pass_rate == null ? <span className="text-muted">-</span> : formatPercent(g.first_pass_rate, 1)) },
    { key: 'cost', header: 'Chi phí / video', align: 'right', cell: (g) => (g.cost_per_video.length ? g.cost_per_video.map((c) => formatMoney(c.amount_minor, c.currency)).join(' · ') : <span className="text-muted">-</span>) },
    { key: 'cov', header: 'Độ phủ', cell: (g) => <div className="w-24"><ProgressBar value={g.coverage} tone={(g.coverage ?? 0) >= 0.9 ? 'success' : (g.coverage ?? 0) >= 0.5 ? 'warning' : 'danger'} label="Độ phủ" /></div> },
    { key: 'src', header: 'Nguồn · đồng bộ', hideOnMobile: true, cell: (g) => <span className="text-[12px] text-muted">{g.sources.join(', ') || 'Chưa có'}{g.synced_at ? ` · ${formatRelative(g.synced_at)}` : ''}</span> },
  ];
  return (
    <div className="space-y-5">
      <Section title={`So sánh lượt xem trung bình theo ${title.toLowerCase()}`}>
        <div className="p-4">
          <QueryState query={q} isEmpty={(d) => !d.length} empty={<EmptyState title="Chưa có bản đăng trong khoảng này" />}>
            {(d) => <BarList items={d.slice(0, 10).map((g) => ({ id: g.id, label: g.name, value: g.views_avg }))} format={formatCompact} />}
          </QueryState>
        </div>
      </Section>
      <Section title={`Chi tiết theo ${title.toLowerCase()}`}>
        <DataTable columns={cols} rows={q.data} loading={q.isPending} error={q.error} onRetry={() => q.refetch()} mobileTitle={(g) => g.name} empty={<EmptyState title="Chưa có dữ liệu để so sánh" />} />
      </Section>
    </div>
  );
}

function CostsTab({ base }: { base: string }) {
  const q = useApi<any>(['analytics', 'costs', base], `/analytics/costs?${base}`);
  const [runId, setRunId] = useState<string | null>(null);
  return (
    <QueryState query={q}>
      {(d) => (
        <div className="space-y-5">
          <div className="grid gap-4 md:grid-cols-3">
            <Card className="p-4">
              <p className="mb-2 text-[13px] text-muted">Tổng chi phí thực trong khoảng</p>
              <CostSummary totals={d.totals} hasEstimate={d.has_estimate} />
            </Card>
            <Card className="p-4">
              <p className="mb-2 text-[13px] text-muted">Chi phí / video hoàn thành ({d.per_completed_video.completed} video)</p>
              {d.per_completed_video.per_video.length ? d.per_completed_video.per_video.map((c: any) => <p key={c.currency} className="text-lg font-semibold">{formatMoney(c.amount_minor, c.currency)}{c.is_estimate && <span className="ml-1 text-[12px] font-normal text-warning">có ước tính</span>}</p>) : <p className="text-muted">Chưa có video hoàn thành có chi phí</p>}
            </Card>
            <Card className="p-4 text-[13px] text-muted">{d.note} Mỗi khoản đối chiếu được về lần chạy và mã yêu cầu của nhà cung cấp.</Card>
          </div>
          <div className="grid gap-5 xl:grid-cols-2">
            <Section title="Theo nhà cung cấp">
              <DataTable
                rows={d.by_provider.map((r: any, i: number) => ({ ...r, id: `${r.provider}-${r.currency}-${i}` }))}
                columns={[
                  { key: 'p', header: 'Nhà cung cấp', cell: (r: any) => (r.provider === 'mock' ? 'Mô phỏng (mock)' : r.provider) },
                  { key: 'a', header: 'Chi phí thực', align: 'right', cell: (r: any) => formatMoney(Number(r.actual), r.currency) },
                  { key: 'e', header: 'Khoản ước tính', align: 'right', cell: (r: any) => r.estimated_entries },
                  { key: 'r', header: 'Số request', align: 'right', cell: (r: any) => r.requests },
                ]}
                empty={<EmptyState title="Chưa phát sinh chi phí" />}
              />
            </Section>
            <Section title="Theo agent">
              <DataTable
                rows={d.by_agent.map((r: any, i: number) => ({ ...r, id: `${r.agent_id}-${r.currency}-${i}` }))}
                columns={[
                  { key: 'n', header: 'Agent', cell: (r: any) => (r.agent_id ? <Link className="text-primary hover:underline" to={`/agents/${r.agent_id}`}>{r.agent_name}</Link> : r.agent_name) },
                  { key: 'a', header: 'Chi phí thực', align: 'right', cell: (r: any) => formatMoney(Number(r.actual), r.currency) },
                  { key: 'r', header: 'Lần chạy', align: 'right', cell: (r: any) => r.runs },
                ]}
                empty={<EmptyState title="Chưa phát sinh chi phí" />}
              />
            </Section>
          </div>
          <Section title="Lần chạy gần đây và chi phí">
            <DataTable
              rows={d.runs.map((r: any) => ({ ...r, id: `${r.run_id}-${r.currency}` }))}
              onRowClick={(r: any) => setRunId(r.run_id)}
              mobileTitle={(r: any) => r.video_title ?? r.run_id}
              columns={[
                { key: 'v', header: 'Video', hideOnMobile: true, cell: (r: any) => (r.video_title ? <span><b className="font-medium">{r.video_title}</b> <span className="text-[12px] text-muted">{r.video_code}</span></span> : <span className="text-muted">Không gắn video</span>) },
                { key: 'ag', header: 'Agent', cell: (r: any) => r.agent_name ?? '-' },
                { key: 'k', header: 'Loại', cell: (r: any) => r.run_kind },
                { key: 'a', header: 'Chi phí thực', align: 'right', cell: (r: any) => `${formatMoney(Number(r.actual), r.currency)}${r.has_estimate ? '*' : ''}` },
                { key: 'q', header: 'Mã request', hideOnMobile: true, cell: (r: any) => <span className="font-mono text-[11px] text-muted">{(r.request_ids ?? []).slice(0, 2).join(', ') || '-'}{(r.request_ids ?? []).length > 2 ? '…' : ''}</span> },
                { key: 't', header: 'Gần nhất', cell: (r: any) => formatRelative(r.last_at) },
              ]}
              empty={<EmptyState title="Chưa có lần chạy phát sinh chi phí" />}
            />
          </Section>
          <RunCostDrawer runId={runId} onClose={() => setRunId(null)} />
        </div>
      )}
    </QueryState>
  );
}

function RunCostDrawer({ runId, onClose }: { runId: string | null; onClose: () => void }) {
  const q = useApi<any>(['analytics', 'run-cost', runId], runId ? `/analytics/costs/runs/${runId}` : null);
  const keep = useKeepGlobal();
  const label: Record<string, string> = { estimated: 'Dự trù', reserved: 'Giữ ngân sách', actual: 'Thực chi', refunded: 'Hoàn', released: 'Giải phóng' };
  return (
    <Drawer open={!!runId} onClose={onClose} title="Đối chiếu chi phí lần chạy" width={560} footer={runId ? <Link to={keep(`/agents/runs/${runId}`)}><Button variant="primary">Mở chi tiết lần chạy</Button></Link> : null}>
      <QueryState query={q}>
        {(d) => (
          <div className="space-y-4">
            <KeyValue items={[
              { label: 'Video', value: d.run.video_title ? `${d.run.video_title} (${d.run.video_code})` : 'Không gắn video' },
              { label: 'Agent', value: d.run.agent_name ?? '-' },
              { label: 'Loại · trạng thái', value: `${d.run.kind} · ${d.run.status}` },
              { label: 'Tạo lúc', value: formatDateTime(d.run.created_at) },
            ]} />
            <ul className="divide-y divide-line rounded-card border border-line text-[13px]">
              {d.entries.map((e: any) => (
                <li key={e.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <Badge tone={e.entry_type === 'actual' ? 'success' : e.entry_type === 'reserved' ? 'warning' : 'muted'}>{label[e.entry_type] ?? e.entry_type}</Badge>
                  <span className="font-medium tabular-nums">{formatMoney(Number(e.amount_minor), e.currency)}</span>
                  {e.is_estimate && <Badge tone="warning">Ước tính</Badge>}
                  <span className="text-muted">{e.provider}{e.step_key ? ` · ${e.step_key} lần ${e.attempt}` : ''}</span>
                  <span className="ml-auto font-mono text-[11px] text-muted">{e.request_id ?? 'không có request id'}</span>
                </li>
              ))}
              {!d.entries.length && <li className="px-3 py-3 text-muted">Lần chạy chưa ghi chi phí.</li>}
            </ul>
          </div>
        )}
      </QueryState>
    </Drawer>
  );
}

/* ---------------- Nhập chỉ số thủ công / CSV ---------------- */
function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<'manual' | 'csv'>('manual');
  const toast = useToast();
  const pubs = useApi<any[]>(['analytics', 'publications'], open ? '/analytics/publications' : null);
  const empty = { publication_id: '', observed_at: '', views: '', likes: '', comments: '', shares: '', completion: '' };
  const [f, setF] = useState(empty);
  const [csv, setCsv] = useState('');
  const [err, setErr] = useState<ApiError | null>(null);
  const [result, setResult] = useState<any>(null);
  const dirty = open && (Object.values(f).some(Boolean) || !!csv);
  useUnsavedChanges(dirty);
  const manual = useApiMutation((body: any) => api.post(`/publications/${f.publication_id}/metrics`, body), [['analytics']]);
  const imp = useApiMutation((body: any) => api.post('/analytics/import', body), [['analytics']]);
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(/\./g, '').replace(',', '.')));
  const close = () => {
    setF(empty);
    setCsv('');
    setErr(null);
    setResult(null);
    onClose();
  };
  const fe = err?.field_errors ?? {};
  const pubOptions = useMemo(() => (pubs.data ?? []).map((p) => ({ value: p.id, label: `${p.video_code} · ${p.title} · ${p.channel_name}${p.is_demo ? ' (Demo)' : ''}` })), [pubs.data]);

  const submit = async () => {
    setErr(null);
    try {
      if (mode === 'manual') {
        if (!f.publication_id) {
          setErr(new ApiError(400, { error: { code: 'validation_failed', message: 'Chọn bản đăng', field_errors: { publication_id: 'Chọn bản đăng' }, retryable: false }, request_id: '' }));
          return;
        }
        const comp = num(f.completion);
        await manual.mutateAsync({
          observed_at: f.observed_at ? new Date(f.observed_at).toISOString() : undefined,
          views: num(f.views), likes: num(f.likes), comments: num(f.comments), shares: num(f.shares),
          ...(f.completion.trim() ? { completion_rate: comp == null ? null : comp / 100 } : {}),
        });
        toast({ tone: 'success', title: 'Đã nhập chỉ số', body: 'Snapshot ghi nguồn "Nhập thủ công".' });
        close();
      } else {
        const r = await imp.mutateAsync({ csv });
        setResult(r);
        toast({ tone: r.failed ? 'warning' : 'success', title: `Thành công ${r.succeeded} dòng, thất bại ${r.failed} dòng` });
        if (!r.failed) setCsv('');
      }
    } catch (e) {
      setErr(e as ApiError);
    }
  };
  const busy = manual.isPending || imp.isPending;
  return (
    <Modal
      open={open}
      onClose={close}
      title="Nhập chỉ số bản đăng"
      size="lg"
      footer={
        <>
          <Button onClick={close} disabled={busy}>Đóng</Button>
          <Button variant="primary" loading={busy} onClick={submit} disabledReason={mode === 'csv' && !csv.trim() ? 'Dán nội dung CSV' : null}>{mode === 'manual' ? 'Lưu chỉ số' : 'Nhập CSV'}</Button>
        </>
      }
    >
      <Tabs className="mb-4" value={mode} onChange={setMode} tabs={[{ value: 'manual', label: 'Nhập thủ công' }, { value: 'csv', label: 'Nhập CSV' }]} />
      {err && !Object.keys(fe).length && <p role="alert" className="mb-3 rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{err.message}</p>}
      {mode === 'manual' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bản đăng đã xuất bản" required htmlFor="pub" error={fe.publication_id} className="sm:col-span-2">
            <Select id="pub" value={f.publication_id} onChange={(e) => setF({ ...f, publication_id: e.target.value })} placeholder={pubs.isPending ? 'Đang tải…' : 'Chọn bản đăng'} options={pubOptions} invalid={!!fe.publication_id} />
          </Field>
          <Field label="Thời điểm quan sát" htmlFor="obs" hint="Để trống là hiện tại" error={fe.observed_at}>
            <Input id="obs" type="datetime-local" value={f.observed_at} onChange={(e) => setF({ ...f, observed_at: e.target.value })} invalid={!!fe.observed_at} />
          </Field>
          <Field label="Lượt xem" htmlFor="views" error={fe.views}>
            <Input id="views" inputMode="numeric" value={f.views} onChange={(e) => setF({ ...f, views: e.target.value })} invalid={!!fe.views} />
          </Field>
          <Field label="Lượt thích" htmlFor="likes" error={fe.likes}><Input id="likes" inputMode="numeric" value={f.likes} onChange={(e) => setF({ ...f, likes: e.target.value })} /></Field>
          <Field label="Bình luận" htmlFor="comments" error={fe.comments}><Input id="comments" inputMode="numeric" value={f.comments} onChange={(e) => setF({ ...f, comments: e.target.value })} /></Field>
          <Field label="Chia sẻ" htmlFor="shares" error={fe.shares}><Input id="shares" inputMode="numeric" value={f.shares} onChange={(e) => setF({ ...f, shares: e.target.value })} /></Field>
          <Field label="Tỷ lệ xem hết (%)" htmlFor="comp" hint="Chỉ nhập khi nguồn có định nghĩa tương thích" error={fe.completion_rate}>
            <Input id="comp" inputMode="decimal" value={f.completion} onChange={(e) => setF({ ...f, completion: e.target.value })} />
          </Field>
          <p className="text-[12px] text-muted sm:col-span-2">Ô để trống được lưu là chưa có dữ liệu, không thay bằng 0.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <Field label="Nội dung CSV" htmlFor="csv" required error={fe.csv} hint="Cột: publication_id hoặc external_post_id, observed_at, views, likes, comments, shares, completion_rate (tuỳ chọn)">
            <Textarea id="csv" className="min-h-[180px] font-mono text-[12px]" value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'publication_id,observed_at,views,likes,comments,shares\n...'} invalid={!!fe.csv} />
          </Field>
          {result && (
            <div className="rounded-input border border-line p-3 text-[13px]">
              <p className="font-medium">Thành công {result.succeeded} dòng · Thất bại {result.failed} dòng</p>
              {result.errors?.length > 0 && (
                <ul className="mt-2 max-h-40 list-inside list-disc overflow-y-auto text-danger">
                  {result.errors.map((e: any) => <li key={e.line}>{e.message}</li>)}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

