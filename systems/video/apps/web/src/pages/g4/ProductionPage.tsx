import type { ProductionBoard, VideoCard } from '@tva/contracts';
import {
  Button, Card, Checkbox, ConfirmDialog, DataTable, DemoBadge, EmptyState, ErrorState, FilterBar, formatMoney, formatRelative, Input, LoadMore, LoadingState,
  MobileActionBar, Select, StatusBadge, useToast, type Column,
} from '@tva/ui';
import { MoreVertical, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { qs, useGlobalFilters, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { AgentPickModal, costText, CreateVideoModal, ExecChip, STAGE_META, useLookups } from './components';
import { K02Board, K02Detail, K02Hero, K02Kpis } from './k02-layout';

const NEXT_STAGE: Record<string, string> = { idea: 'script', script: 'assets', assets: 'generating', generating: 'editing', editing: 'checking' };
const PROTECTED = new Set(['checking', 'awaiting_review', 'done']);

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
  const [sel, setSel] = useState<string | null>(null);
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
      <K02Hero view={f.view === 'table' ? 'table' : 'kanban'} onView={(v) => set({ view: v })} onCreate={() => setCreateOpen(true)} createDeny={deny('production.run')} />

      {f.view === 'kanban' && <K02Kpis board={board.data} period={g.period} loading={board.isPending} />}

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
              (() => {
                const all = board.data!.columns.flatMap((c) => c.items);
                const fallback = board.data!.columns.find((c) => c.stage === 'awaiting_review')?.items[0] ?? all[0] ?? null;
                const current = all.find((c) => c.id === sel) ?? fallback;
                return (
                  <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px] 2xl:grid-cols-[minmax(0,1fr)_380px]">
                    <div className="min-w-0">
                      <K02Board
                        board={board.data!}
                        selected={current?.id ?? null}
                        onSelect={setSel}
                        renderMenu={(c) => <CardMenu card={c} onAction={(a) => act(c, a)} />}
                        onMore={(stage) => set({ view: 'table', stage })}
                        cost={k ? (k.cost.length ? k.cost.map((c) => formatMoney(c.amount_minor, c.currency)).join(' + ') : '0đ') : 'Chưa có'}
                      />
                    </div>
                    <div className="hidden min-w-0 lg:block"><K02Detail id={current?.id ?? null} /></div>
                  </div>
                );
              })()
            )}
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
