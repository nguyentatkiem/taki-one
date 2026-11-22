import type { ProductionBoard, VideoCard } from '@tva/contracts';
import {
  Button, Card, Checkbox, ConfirmDialog, DataTable, DemoBadge, EmptyState, ErrorState, FilterBar, formatMoney, formatRelative, Input, LoadMore, LoadingState, MetricCard,
  MobileActionBar, PageHeader, Select, StatusBadge, useToast, type Column,
} from '@tva/ui';
import { AlertTriangle, CheckCircle2, Clapperboard, Clock, Coins, LayoutGrid, List, MoreVertical, Play, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { qs, useGlobalFilters, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { AgentPickModal, costText, CreateVideoModal, ExecChip, mmss, STAGE_META, Thumb, useLookups } from './components';

const NEXT_STAGE: Record<string, string> = { idea: 'script', script: 'assets', assets: 'generating', generating: 'editing', editing: 'checking' };
const PROTECTED = new Set(['checking', 'awaiting_review', 'done']);

function delta(cur: number, prev: number | null) {
  if (prev == null || prev === 0) return null;
  return (cur - prev) / prev;
}

function CardMenu({ card, onAction }: { card: VideoCard; onAction: (a: 'open' | 'run' | 'archive' | 'next') => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);
  const next = NEXT_STAGE[card.stage];
  const nextBlocked = !next || PROTECTED.has(next);
  return (
    <div className="relative" ref={ref}>
      <button type="button" aria-label="Thao tác" aria-haspopup="menu" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }} className="rounded p-1 text-muted hover:bg-slate-100">
        <MoreVertical className="size-4" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 bottom-7 z-20 w-56 rounded-card border border-line bg-surface p-1 text-sm shadow-lg" onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
          <button role="menuitem" type="button" className="w-full rounded px-3 py-2 text-left hover:bg-slate-50" onClick={() => { setOpen(false); onAction('open'); }}>Mở hồ sơ video</button>
          <button role="menuitem" type="button" className="w-full rounded px-3 py-2 text-left hover:bg-slate-50 disabled:opacity-50" disabled={card.exec_state === 'running'} onClick={() => { setOpen(false); onAction('run'); }}>Chạy sản xuất</button>
          <button role="menuitem" type="button" title={nextBlocked ? 'Giai đoạn Kiểm tra và Chờ duyệt chỉ do hệ thống chuyển sau QA' : undefined} className="w-full rounded px-3 py-2 text-left hover:bg-slate-50 disabled:opacity-50" disabled={nextBlocked} onClick={() => { setOpen(false); onAction('next'); }}>
            Chuyển sang {next ? STAGE_META[next]?.label : 'giai đoạn sau'}
          </button>
          <button role="menuitem" type="button" className="w-full rounded px-3 py-2 text-left text-danger hover:bg-red-50 disabled:opacity-50" disabled={card.exec_state === 'running'} onClick={() => { setOpen(false); onAction('archive'); }}>Lưu trữ</button>
        </div>
      )}
    </div>
  );
}

function KanbanCard({ card, onAction }: { card: VideoCard; onAction: (c: VideoCard, a: 'open' | 'run' | 'archive' | 'next') => void }) {
  const keep = useKeepGlobal();
  return (
    <Link to={keep(`/production/videos/${card.id}`)} className={`block rounded-card border bg-surface p-2.5 shadow-xs transition hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary ${card.exec_state === 'failed' || card.version.qa_blockers ? 'border-red-300' : 'border-line'}`}>
      <div className="relative">
        <Thumb url={card.thumbnail_url} title={card.title} />
        {card.version.duration_ms != null && <span className="absolute right-1.5 bottom-1.5 rounded bg-black/70 px-1.5 text-[11px] font-medium text-white">{mmss(card.version.duration_ms)}</span>}
        {card.is_demo && <DemoBadge className="absolute top-1.5 left-1.5" />}
      </div>
      <p className="mt-2 line-clamp-2 text-[13px] leading-snug font-semibold text-ink">{card.title}</p>
      <dl className="mt-1.5 space-y-0.5 text-[12px] text-muted">
        <div className="truncate"><span className="font-mono">{card.code}</span>{card.version.number ? ` · v${card.version.number}` : ''}</div>
        <div className="truncate">Agent: {card.agent.name ?? 'Chưa gán'}</div>
        <div className="truncate">Kênh: {card.channel.name ?? '-'}</div>
        <div className="truncate">Chi phí: {costText(card.cost)}</div>
      </dl>
      <div className="mt-2 flex items-center justify-between gap-1">
        <div className="flex min-w-0 flex-wrap gap-1">
          <ExecChip card={card} />
          {card.version.status && <StatusBadge kind="video_version" status={card.version.status} />}
        </div>
        <CardMenu card={card} onAction={(a) => onAction(card, a)} />
      </div>
    </Link>
  );
}

export default function ProductionPage() {
  const toast = useToast();
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const deny = useDenyReason();
  const g = useGlobalFilters();
  const [f, set] = useUrlState({ agent: '', q: '', done: '', view: 'kanban', stage: '', brand: '', channel: '' });
  const lk = useLookups();
  const [createOpen, setCreateOpen] = useState(false);
  const [pick, setPick] = useState<null | { ids: string[]; mode: 'run' | 'assign_agent' }>(null);
  const [archive, setArchive] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState(f.q);
  useEffect(() => {
    const t = setTimeout(() => search !== f.q && set({ q: search }), 300);
    return () => clearTimeout(t);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  const filterQs = qs({ brand_id: g.brand, channel_id: g.channel, period: g.period, agent_id: f.agent, q: f.q, include_done: f.done === '1' ? '1' : '' });
  const board = useApi<ProductionBoard>(['g4', 'board', filterQs], f.view === 'kanban' ? `/videos${filterQs}` : null, {
    refetchInterval: (d) => (d?.kpis.processing ? 5000 : 30_000),
  });
  const tableQs = qs({ view: 'table', brand_id: g.brand, channel_id: g.channel, agent_id: f.agent, q: f.q, stage: f.stage, include_done: f.done === '1' ? '1' : '', limit: 25 });
  const table = useApiList<VideoCard>(['g4', 'table', tableQs], f.view === 'table' ? `/videos${tableQs}` : null, { refetchInterval: 15_000 });
  const rows = flatPages(table.data);
  const total = (table.data?.pages[0]?.meta as any)?.total ?? null;

  const refresh = () => {
    board.refetch();
    table.refetch();
  };

  const act = async (card: VideoCard, a: 'open' | 'run' | 'archive' | 'next') => {
    if (a === 'open') return nav(keep(`/production/videos/${card.id}`));
    if (a === 'archive') return setArchive([card.id]);
    if (a === 'run') {
      if (card.agent.id) {
        try {
          await api.post(`/videos/${card.id}/runs`, { agent_id: card.agent.id });
          toast({ tone: 'success', title: 'Đã xếp lần chạy sản xuất', body: card.title });
          refresh();
        } catch (e) {
          toast({ tone: 'error', title: 'Không chạy được', body: errorText(e) });
        }
      } else setPick({ ids: [card.id], mode: 'run' });
      return;
    }
    if (a === 'next') {
      try {
        await api.post(`/videos/${card.id}/stage`, { to: NEXT_STAGE[card.stage] });
        refresh();
      } catch (e) {
        toast({ tone: 'error', title: 'Không chuyển được giai đoạn', body: errorText(e) });
      }
    }
  };

  const bulk = async (action: 'archive' | 'assign_agent' | 'run', ids: string[], agent_id?: string) => {
    setBusy(true);
    try {
      if (ids.length === 1 && action === 'run') {
        await api.post(`/videos/${ids[0]}/runs`, { agent_id });
        toast({ tone: 'success', title: 'Đã xếp lần chạy sản xuất' });
      } else {
        const r = await api.post<{ succeeded: number; failed: number; results: { id: string; ok: boolean; error?: string }[] }>('/videos/bulk', { ids, action, agent_id });
        const fails = r.results.filter((x) => !x.ok);
        toast({
          tone: r.failed ? (r.succeeded ? 'warning' : 'error') : 'success',
          title: `Thành công ${r.succeeded}, thất bại ${r.failed}`,
          body: fails.length ? fails.slice(0, 3).map((x) => x.error).join('; ') : undefined,
        });
      }
      setSelected(new Set());
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Thao tác không thành công', body: errorText(e) });
    } finally {
      setBusy(false);
      setPick(null);
      setArchive(null);
    }
  };

  const k = board.data?.kpis;
  const costVnd = k?.cost.find((c) => c.currency === 'VND');
  const columns: Column<VideoCard>[] = useMemo(
    () => [
      { key: 'code', header: 'Mã', cell: (r) => <span className="font-mono text-[12px]">{r.code}</span>, hideOnMobile: true },
      { key: 'title', header: 'Video', cell: (r) => <span className="font-medium">{r.title}{r.is_demo && <DemoBadge className="ml-1.5" />}</span>, hideOnMobile: true },
      { key: 'stage', header: 'Giai đoạn', cell: (r) => <StatusBadge kind="video_stage" status={r.stage} /> },
      { key: 'exec', header: 'Thực thi', cell: (r) => <ExecChip card={r} /> },
      { key: 'version', header: 'Phiên bản', cell: (r) => (r.version.id ? <span className="flex items-center gap-1.5">v{r.version.number} <StatusBadge kind="video_version" status={r.version.status} /></span> : <span className="text-muted">Chưa có</span>) },
      { key: 'channel', header: 'Kênh', cell: (r) => r.channel.name ?? '-' },
      { key: 'agent', header: 'Agent', cell: (r) => r.agent.name ?? 'Chưa gán' },
      { key: 'cost', header: 'Chi phí', cell: (r) => costText(r.cost), align: 'right' },
      { key: 'updated', header: 'Cập nhật', cell: (r) => formatRelative(r.updated_at), hideOnMobile: true },
    ],
    [],
  );

  return (
    <div>
      <PageHeader
        title="Xưởng sản xuất"
        code="S16"
        icon={<Clapperboard className="size-6" />}
        description="Theo dõi toàn bộ pipeline sản xuất video, từ ý tưởng đến chờ duyệt đăng."
        renderLink={(to, c) => <Link to={keep(to)} className="hover:underline">{c}</Link>}
        actions={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)} disabledReason={deny('production.run')}>Tạo video</Button>}
      />

      {f.view === 'kanban' && (
        <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <MetricCard label="Video trong sản xuất" icon={<Play className="size-4" />} value={k ? k.in_production.toLocaleString('vi-VN') : null} reason={board.isPending ? 'Đang tải' : undefined} />
          <MetricCard label={`Hoàn thành (${g.period === '24h' ? '24 giờ' : g.period.replace('d', ' ngày')})`} icon={<CheckCircle2 className="size-4" />} value={k ? k.completed.value.toLocaleString('vi-VN') : null} delta={k ? delta(k.completed.value, k.completed.previous) : null} />
          <MetricCard label="Đang xử lý" icon={<Clock className="size-4" />} value={k ? k.processing.toLocaleString('vi-VN') : null} />
          <MetricCard label="Lỗi / Cần xử lý" icon={<AlertTriangle className="size-4" />} value={k ? k.failing.toLocaleString('vi-VN') : null} onClick={k?.failing ? () => set({ view: 'table' }) : undefined} />
          <MetricCard
            label={`Chi phí (${g.period === '24h' ? '24 giờ' : g.period.replace('d', ' ngày')})`}
            icon={<Coins className="size-4" />}
            value={k ? (k.cost.length ? k.cost.map((c) => formatMoney(c.amount_minor, c.currency)).join(' + ') : '0đ') : null}
            delta={costVnd ? delta(costVnd.amount_minor, costVnd.previous) : null}
            invertDelta
          />
        </div>
      )}

      <Card className="mb-4 p-3">
        <FilterBar>
          <label className="flex flex-col gap-1 text-[12px] text-muted">Kênh
            <Select className="h-9 w-48" value={f.channel} placeholder="Tất cả kênh" options={lk.channels} onChange={(e) => set({ channel: e.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-muted">Agent
            <Select className="h-9 w-48" value={f.agent} placeholder="Tất cả agent" options={lk.agents} onChange={(e) => set({ agent: e.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-muted">Thương hiệu
            <Select className="h-9 w-48" value={f.brand} placeholder="Tất cả thương hiệu" options={lk.brands} onChange={(e) => set({ brand: e.target.value, channel: '' })} />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-muted">Tìm
            <Input className="h-9 w-56" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tiêu đề hoặc mã video" aria-label="Tìm video" />
          </label>
          {f.view === 'table' && (
            <label className="flex flex-col gap-1 text-[12px] text-muted">Giai đoạn
              <Select className="h-9 w-40" value={f.stage} placeholder="Tất cả" options={Object.entries(STAGE_META).map(([value, m]) => ({ value, label: m.label }))} onChange={(e) => set({ stage: e.target.value })} />
            </label>
          )}
          <Checkbox className="h-9" label="Hiện video đã xong" checked={f.done === '1'} onChange={(e) => set({ done: e.target.checked ? '1' : '' })} />
          <div className="ml-auto flex overflow-hidden rounded-input border border-line" role="group" aria-label="Chế độ xem">
            <button type="button" aria-pressed={f.view === 'kanban'} onClick={() => set({ view: 'kanban' })} className={`flex h-9 items-center gap-1.5 px-3 text-sm ${f.view === 'kanban' ? 'bg-primary text-white' : 'bg-surface text-ink hover:bg-slate-50'}`}><LayoutGrid className="size-4" /> Kanban</button>
            <button type="button" aria-pressed={f.view === 'table'} onClick={() => set({ view: 'table' })} className={`flex h-9 items-center gap-1.5 px-3 text-sm ${f.view === 'table' ? 'bg-primary text-white' : 'bg-surface text-ink hover:bg-slate-50'}`}><List className="size-4" /> Danh sách</button>
          </div>
        </FilterBar>
      </Card>

      {f.view === 'kanban' ? (
        board.isPending && !board.data ? (
          <LoadingState rows={6} />
        ) : board.isError && !board.data ? (
          <Card><ErrorState error={board.error} onRetry={() => board.refetch()} /></Card>
        ) : (
          <>
            {board.data!.columns.every((c) => c.count === 0) ? (
              <Card>
                <EmptyState
                  title="Chưa có video nào trong pipeline"
                  description="Tạo video thủ công hoặc giao việc từ một cơ hội viral để bắt đầu sản xuất."
                  action={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)} disabledReason={deny('production.run')}>Tạo video</Button>}
                />
              </Card>
            ) : (
              <div className="-mx-4 overflow-x-auto px-4 pb-3 md:mx-0 md:px-0">
                <div className="flex gap-3" style={{ minWidth: board.data!.columns.length * 248 }}>
                  {board.data!.columns.map((col) => (
                    <section key={col.stage} aria-label={col.label} className="flex w-[248px] shrink-0 flex-col rounded-card border border-line bg-slate-50/70">
                      <header className={`rounded-t-card border-b px-3 py-2.5 ${STAGE_META[col.stage]?.color ?? ''}`}>
                        <div className="flex items-center justify-between">
                          <h2 className="text-sm font-semibold">{col.label}</h2>
                          <span className="rounded-full bg-white/80 px-2 text-[12px] font-semibold">{col.count}</span>
                        </div>
                        <p className="mt-0.5 text-[11px] opacity-80">Chi phí đã ghi nhận: {costText(col.cost, '0đ')}</p>
                      </header>
                      <div className="flex flex-1 flex-col gap-2.5 p-2.5">
                        {col.items.length === 0 && <p className="py-6 text-center text-[12px] text-muted">Trống</p>}
                        {col.items.map((c) => <KanbanCard key={c.id} card={c} onAction={act} />)}
                        {col.count > col.items.length && (
                          <Button size="sm" variant="ghost" onClick={() => set({ view: 'table', stage: col.stage })}>+ {col.count - col.items.length} video khác</Button>
                        )}
                      </div>
                    </section>
                  ))}
                </div>
              </div>
            )}
            <p className="mt-2 text-[12px] text-muted">Không kéo thẻ để bỏ qua bước: giai đoạn Kiểm tra và Chờ duyệt chỉ do hệ thống chuyển sau QA và gửi duyệt.</p>
          </>
        )
      ) : (
        <Card>
          {selected.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-blue-50/60 px-4 py-2.5 text-sm">
              <span className="font-medium">Đã chọn {selected.size} video</span>
              <Button size="sm" variant="primary" loading={busy} disabledReason={deny('production.run')} onClick={() => setPick({ ids: [...selected], mode: 'run' })}>Chạy sản xuất</Button>
              <Button size="sm" disabledReason={deny('production.run')} onClick={() => setPick({ ids: [...selected], mode: 'assign_agent' })}>Gán agent</Button>
              <Button size="sm" variant="danger" disabledReason={deny('production.run')} onClick={() => setArchive([...selected])}>Lưu trữ</Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Bỏ chọn</Button>
            </div>
          )}
          <DataTable
            columns={columns}
            rows={rows}
            loading={table.isPending}
            error={table.error}
            onRetry={() => table.refetch()}
            selectable
            selected={selected}
            onSelectedChange={setSelected}
            onRowClick={(r) => nav(keep(`/production/videos/${r.id}`))}
            mobileTitle={(r) => <span>{r.title} <span className="font-mono text-[12px] text-muted">{r.code}</span></span>}
            empty={<EmptyState title="Không có video khớp bộ lọc" description="Đổi bộ lọc hoặc tạo video mới." />}
            footer={<LoadMore hasMore={!!table.hasNextPage} loading={table.isFetchingNextPage} onClick={() => table.fetchNextPage()} shown={rows?.length} total={total} />}
          />
        </Card>
      )}

      <MobileActionBar>
        <Button variant="primary" className="flex-1" icon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)} disabledReason={deny('production.run')}>Tạo video</Button>
      </MobileActionBar>

      <CreateVideoModal open={createOpen} onClose={() => { setCreateOpen(false); refresh(); }} />
      <AgentPickModal
        open={!!pick}
        busy={busy}
        title={pick?.mode === 'run' ? `Chạy sản xuất ${pick.ids.length} video` : `Gán agent cho ${pick?.ids.length ?? 0} video`}
        onClose={() => setPick(null)}
        onPick={(agent) => pick && bulk(pick.mode, pick.ids, agent)}
      />
      <ConfirmDialog
        open={!!archive}
        onClose={() => setArchive(null)}
        loading={busy}
        tone="danger"
        title={`Lưu trữ ${archive?.length ?? 0} video?`}
        description="Video lưu trữ không còn hiện trong pipeline; lịch sử, phiên bản và chi phí vẫn được giữ. Video đang chạy hoặc có bản đăng đã lên lịch sẽ không lưu trữ được."
        confirmLabel="Lưu trữ"
        onConfirm={() => archive && bulk('archive', archive)}
      />
    </div>
  );
}
