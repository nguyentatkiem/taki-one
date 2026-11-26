import type { PublicationItem } from '@tva/contracts';
import {
  Badge, Button, ConfirmDialog, DataTable, DemoBadge, Drawer, Field, Input, KeyValue, LoadingState, ErrorState, Modal, PageHeader, PlatformBadge, Select, StatusBadge, Textarea,
  cx, formatDateTime, formatRelative, useToast, type Column,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, Download, ExternalLink, Globe, Link2, List, Plus, RefreshCw, Rows3, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { qs, useGlobalFilters, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { CreatePublicationModal, fmtLocal, TIMEZONES, tzLabel, useBeforeUnload, utcToZoned, weekdayOf, zonedToUtc, type PubChannel } from './common';

const EDITABLE = ['draft', 'scheduled', 'blocked', 'failed'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const STATUS_FILTER = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'draft', label: 'Nháp' }, { value: 'scheduled', label: 'Đã lên lịch' }, { value: 'submitting,processing', label: 'Đang gửi, xử lý' },
  { value: 'published', label: 'Đã xuất bản' }, { value: 'unknown', label: 'Chưa rõ, cần đối soát' }, { value: 'blocked', label: 'Bị chặn' }, { value: 'failed', label: 'Lỗi đăng' }, { value: 'canceled', label: 'Đã huỷ' },
];

function addDays(ymd: string, n: number) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
function weekStart(ymd: string) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(ymd, -((dow + 6) % 7));
}
function monthStart(ymd: string) {
  return `${ymd.slice(0, 7)}-01`;
}
function dm(ymd: string) {
  return `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
}

function PubCard({ p, onOpen, draggable, compact }: { p: PublicationItem; onOpen: () => void; draggable: boolean; compact?: boolean }) {
  return (
    <button
      type="button"
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', p.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={onOpen}
      className={cx(
        'w-full rounded-input border bg-surface p-1.5 text-left shadow-sm transition-colors hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-primary',
        p.status === 'blocked' || p.status === 'failed' ? 'border-red-200' : p.status === 'unknown' ? 'border-violet-300' : 'border-line',
        draggable && 'cursor-grab active:cursor-grabbing',
      )}
      title={`${p.video.title} · ${p.channel.name}`}
    >
      <div className="flex items-center gap-1">
        <PlatformBadge platform={p.channel.platform} className="text-[10px]" />
        <span className="ml-auto text-[11px] font-semibold text-muted">{p.display_local?.slice(11, 16)}</span>
      </div>
      {!compact && <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-ink">{p.video.title}</p>}
      <div className="mt-1"><StatusBadge kind="publication" status={p.status} className="text-[11px]" /></div>
    </button>
  );
}

export default function CalendarPage() {
  const g = useGlobalFilters();
  const keep = useKeepGlobal();
  const toast = useToast();
  const qc = useQueryClient();
  const deny = useDenyReason();
  const scheduleDeny = deny('publications.schedule');
  const today = utcToZoned(new Date(), 'Asia/Ho_Chi_Minh').slice(0, 10);
  const [f, set] = useUrlState({ view: 'week', date: today, tz: 'Asia/Ho_Chi_Minh', status: '', chan: '', pub: '' });
  const tz = f.tz;
  const [createOpen, setCreateOpen] = useState(false);
  const [move, setMove] = useState<{ p: PublicationItem; local: string } | null>(null);
  const [moving, setMoving] = useState(false);
  const weekRef = useRef<HTMLDivElement>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);

  // khoảng thời gian theo múi giờ hiển thị → UTC
  const range = useMemo(() => {
    if (f.view === 'week') {
      const s = weekStart(f.date);
      return { start: s, days: Array.from({ length: 7 }, (_, i) => addDays(s, i)), end: addDays(s, 7) };
    }
    if (f.view === 'month') {
      const ms = monthStart(f.date);
      const gs = weekStart(ms);
      return { start: gs, days: Array.from({ length: 42 }, (_, i) => addDays(gs, i)), end: addDays(gs, 42) };
    }
    const s = f.date;
    return { start: s, days: [], end: addDays(s, 30) };
  }, [f.view, f.date]);
  const fromIso = zonedToUtc(`${range.start}T00:00`, tz).toISOString();
  const toIso = zonedToUtc(`${range.end}T00:00`, tz).toISOString();
  const path = `/publications${qs({ from: fromIso, to: toIso, tz, status: f.status, channel_id: f.chan || g.channel, brand_id: g.brand, limit: 100 })}`;
  const list = useApiList<PublicationItem>(['g5', 'publications', path], path, { refetchInterval: 30_000 });
  useEffect(() => {
    if (list.hasNextPage && !list.isFetchingNextPage) list.fetchNextPage();
  }, [list.hasNextPage, list.isFetchingNextPage, list]);
  const items = flatPages(list.data) ?? [];
  const meta = list.data?.pages[0]?.meta as { alerts?: { channel_id: string; message: string }[] } | undefined;
  const channels = useApi<PubChannel[]>(['g5', 'pub-channels'], '/publications/channels');
  const tzOptions = [...new Set([...TIMEZONES, ...(channels.data ?? []).map((c) => c.timezone)])].map((t) => ({ value: t, label: tzLabel(t) }));

  const byDayHour = useMemo(() => {
    const m = new Map<string, PublicationItem[]>();
    for (const p of items) {
      if (!p.display_local) continue;
      const k = f.view === 'week' ? `${p.display_local.slice(0, 10)}|${Number(p.display_local.slice(11, 13))}` : p.display_local.slice(0, 10);
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    return m;
  }, [items, f.view]);

  // Lưới tuần cuộn tới giờ của bản đăng sớm nhất (mặc định 07:00) để không phải kéo xuống
  useEffect(() => {
    if (f.view !== 'week' || !weekRef.current) return;
    const hours = [...byDayHour.keys()].map((k) => Number(k.split('|')[1])).filter((n) => !Number.isNaN(n));
    const target = Math.max(0, Math.min(7, ...(hours.length ? hours : [7])) - 1);
    const box = weekRef.current;
    const el = box.querySelector<HTMLElement>(`[data-hour="${target}"]`);
    if (el) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 56;
  }, [byDayHour, f.view]);

  const shift = (dir: number) => {
    if (f.view === 'week') set({ date: addDays(f.date, 7 * dir) });
    else if (f.view === 'month') {
      const [y, mo] = f.date.split('-').map(Number);
      const d = new Date(Date.UTC(y, mo - 1 + dir, 1));
      set({ date: d.toISOString().slice(0, 10) });
    } else set({ date: addDays(f.date, 30 * dir) });
  };
  const rangeLabel = f.view === 'month'
    ? `Tháng ${Number(f.date.slice(5, 7))}/${f.date.slice(0, 4)}`
    : `${dm(range.start)} đến ${dm(addDays(range.end, -1))}/${addDays(range.end, -1).slice(0, 4)}`;

  const onDrop = (day: string, hour: number | null, id: string) => {
    const p = items.find((x) => x.id === id);
    if (!p || !EDITABLE.includes(p.status) || !p.display_local) return;
    const time = hour == null ? p.display_local.slice(11, 16) : `${String(hour).padStart(2, '0')}:${p.display_local.slice(14, 16)}`;
    const local = `${day}T${time}`;
    if (local === p.display_local) return;
    setMove({ p, local });
  };

  const doMove = async () => {
    if (!move) return;
    setMoving(true);
    try {
      const at = zonedToUtc(move.local, tz);
      const r = await api.patch(`/publications/${move.p.id}`, { expected_revision: move.p.revision, scheduled_at: at.toISOString() });
      toast({
        tone: r.kept_approval === false || r.needs_approval ? 'warning' : 'success',
        title: 'Đã đổi lịch',
        body: r.kept_approval === false ? 'Ngoài khung đổi lịch cho phép: bản đăng chuyển về nháp và cần duyệt lại.' : r.kept_approval ? 'Trong khung cho phép: giữ nguyên phê duyệt (đã ghi nhật ký).' : undefined,
      });
      qc.invalidateQueries({ queryKey: ['g5'] });
    } catch (e) {
      toast({ tone: 'error', title: 'Chưa đổi được lịch', body: errorText(e) });
      if ((e as ApiError).status === 409) list.refetch();
    } finally {
      setMoving(false);
      setMove(null);
    }
  };

  const alerts = (meta?.alerts ?? []).filter((a) => !dismissed.includes(a.channel_id));
  const columns: Column<PublicationItem>[] = [
    { key: 'video', header: 'Video', cell: (p) => <div className="min-w-0"><p className="line-clamp-2 font-medium">{p.video.title}</p><p className="flex items-center gap-1 text-[12px] text-muted">{p.video.code} · v{p.version.version_number}{p.is_demo && <DemoBadge />}</p></div> },
    { key: 'channel', header: 'Kênh', cell: (p) => <span className="flex items-center gap-1.5"><PlatformBadge platform={p.channel.platform} /><span className="text-[13px]">{p.channel.name}</span></span> },
    { key: 'time', header: 'Giờ đăng (giờ kênh)', cell: (p) => <span className="text-[13px]">{fmtLocal(p.scheduled_local)}{p.channel.timezone !== tz && p.display_local ? <span className="block text-[11px] text-muted">{fmtLocal(p.display_local, false)} theo {tz}</span> : null}</span> },
    { key: 'mode', header: 'Cách đăng', hideOnMobile: true, cell: (p) => <Badge tone={p.mode === 'direct' ? 'info' : 'neutral'}>{p.mode === 'direct' ? 'Trực tiếp' : 'Thủ công'}</Badge> },
    { key: 'approval', header: 'Phê duyệt', cell: (p) => (p.approval.pending_id ? <Badge tone="warning" dot>Chờ duyệt bản đăng</Badge> : p.approval.effective ? <Badge tone="success" dot>Còn hiệu lực</Badge> : <StatusBadge kind="approval" status={p.approval.decision ?? undefined} />) },
    { key: 'status', header: 'Xuất bản', cell: (p) => <StatusBadge kind="publication" status={p.status} /> },
  ];

  return (
    <div>
      <PageHeader
        title="Lịch đăng"
        code="S20"
        icon={<CalendarDays className="size-6" />}
        description="Quản lý lịch đăng và theo dõi trạng thái xuất bản trên các kênh. Giờ lưu theo UTC, hiển thị theo múi giờ đã chọn."
        crumbs={[{ label: 'Duyệt & lịch đăng', to: keep('/approvals') }, { label: 'S20 Lịch đăng' }]}
        renderLink={(to, children) => <Link to={to} className="hover:text-primary">{children}</Link>}
        actions={
          <>
            <div role="radiogroup" aria-label="Chế độ xem" className="flex rounded-input border border-line bg-surface p-0.5">
              {([['week', 'Tuần', <CalendarDays key="w" className="size-4" />], ['month', 'Tháng', <Rows3 key="m" className="size-4" />], ['list', 'Danh sách', <List key="l" className="size-4" />]] as const).map(([v, label, icon]) => (
                <button key={v} type="button" role="radio" aria-checked={f.view === v} onClick={() => set({ view: v })} className={cx('flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium', f.view === v ? 'bg-primary text-white' : 'text-slate-600 hover:bg-slate-100')}>
                  {icon}{label}
                </button>
              ))}
            </div>
            <Button variant="primary" icon={<Plus className="size-4" />} disabledReason={scheduleDeny} onClick={() => setCreateOpen(true)}>Tạo bản đăng</Button>
          </>
        }
      />

      {alerts.map((a) => (
        <div key={a.channel_id} role="alert" className="mb-3 flex items-center gap-3 rounded-card border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-warning">
          <AlertTriangle className="size-5 shrink-0" />
          <span className="flex-1"><b>Cảnh báo kết nối:</b> {a.message}</span>
          <Link to={keep('/settings?tab=connections')}><Button size="sm" icon={<Link2 className="size-4" />}>Kết nối lại</Button></Link>
          <button type="button" aria-label="Ẩn cảnh báo" onClick={() => setDismissed((d) => [...d, a.channel_id])}><X className="size-4" /></button>
        </div>
      ))}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-input border border-line bg-surface">
          <button type="button" className="p-2 hover:bg-slate-50" aria-label="Kỳ trước" onClick={() => shift(-1)}><ChevronLeft className="size-4" /></button>
          <span className="min-w-[170px] px-2 text-center text-sm font-semibold">{rangeLabel}</span>
          <button type="button" className="p-2 hover:bg-slate-50" aria-label="Kỳ sau" onClick={() => shift(1)}><ChevronRight className="size-4" /></button>
        </div>
        <Button size="sm" onClick={() => set({ date: today })}>Hôm nay</Button>
        <div className="flex items-center gap-1.5">
          <Globe className="size-4 text-muted" aria-hidden />
          <Select aria-label="Múi giờ hiển thị" className="h-9 w-auto" value={tz} options={tzOptions} onChange={(e) => set({ tz: e.target.value })} />
        </div>
        <Select aria-label="Kênh" className="h-9 w-auto" value={f.chan} placeholder={g.channel ? 'Theo bộ lọc chung' : 'Tất cả kênh'} options={(channels.data ?? []).map((c) => ({ value: c.id, label: c.name }))} onChange={(e) => set({ chan: e.target.value })} />
        <Select aria-label="Trạng thái xuất bản" className="h-9 w-auto" value={f.status} options={STATUS_FILTER} onChange={(e) => set({ status: e.target.value })} />
        {list.isFetching && <span className="text-[12px] text-muted">Đang cập nhật…</span>}
      </div>

      {list.isPending ? (
        <LoadingState rows={8} />
      ) : list.error && !list.data ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : f.view === 'list' ? (
        <div className="rounded-card border border-line bg-surface">
          <DataTable
            columns={columns}
            rows={items}
            onRowClick={(p) => set({ pub: p.id })}
            mobileTitle={(p) => p.video.title}
            empty={<div className="px-6 py-12 text-center text-[13px] text-muted">Không có bản đăng trong 30 ngày từ {dm(range.start)}.</div>}
          />
        </div>
      ) : f.view === 'week' ? (
        <div ref={weekRef} className="max-h-[72vh] overflow-auto rounded-card border border-line bg-surface">
          <div className="grid min-w-[880px] grid-cols-[56px_repeat(7,minmax(110px,1fr))]">
            <div className="border-b border-line" />
            {range.days.map((d) => (
              <div key={d} className={cx('border-b border-l border-line px-2 py-2 text-center', d === today && 'bg-blue-50/60')}>
                <p className="text-[13px] font-semibold">{weekdayOf(d)}</p>
                <p className="text-[12px] text-muted">{dm(d)}/{d.slice(0, 4)}</p>
              </div>
            ))}
            {HOURS.map((h) => (
              <div key={h} className="contents">
                <div data-hour={h} className="border-b border-line pt-1 pr-2 text-right text-[11px] text-muted">{String(h).padStart(2, '0')}:00</div>
                {range.days.map((d) => {
                  const cell = byDayHour.get(`${d}|${h}`) ?? [];
                  return (
                    <div
                      key={d + h}
                      onDragOver={(e) => { if (!scheduleDeny) e.preventDefault(); }}
                      onDrop={(e) => { e.preventDefault(); onDrop(d, h, e.dataTransfer.getData('text/plain')); }}
                      className={cx('min-h-[44px] space-y-1 border-b border-l border-line p-1', d === today && 'bg-blue-50/30')}
                    >
                      {cell.map((p) => <PubCard key={p.id} p={p} onOpen={() => set({ pub: p.id })} draggable={!scheduleDeny && EDITABLE.includes(p.status)} />)}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {!items.length && <p className="border-t border-line px-4 py-3 text-center text-[13px] text-muted">Tuần này chưa có bản đăng. Bấm “Tạo bản đăng” để lên lịch phiên bản đã duyệt.</p>}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-card border border-line bg-surface">
          <div className="grid min-w-[760px] grid-cols-7">
            {['Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy', 'Chủ Nhật'].map((w) => <div key={w} className="border-b border-line px-2 py-2 text-center text-[13px] font-semibold">{w}</div>)}
            {range.days.map((d) => {
              const cell = byDayHour.get(d) ?? [];
              const inMonth = d.slice(0, 7) === f.date.slice(0, 7);
              return (
                <div
                  key={d}
                  onDragOver={(e) => { if (!scheduleDeny) e.preventDefault(); }}
                  onDrop={(e) => { e.preventDefault(); onDrop(d, null, e.dataTransfer.getData('text/plain')); }}
                  className={cx('min-h-[112px] space-y-1 border-b border-l border-line p-1.5', !inMonth && 'bg-slate-50/70', d === today && 'bg-blue-50/50')}
                >
                  <p className={cx('text-right text-[12px]', inMonth ? 'text-ink' : 'text-slate-400')}>{Number(d.slice(8, 10))}</p>
                  {cell.slice(0, 3).map((p) => <PubCard key={p.id} p={p} compact onOpen={() => set({ pub: p.id })} draggable={!scheduleDeny && EDITABLE.includes(p.status)} />)}
                  {cell.length > 3 && <button type="button" className="text-[12px] text-primary" onClick={() => set({ view: 'week', date: d })}>+{cell.length - 3} bản đăng</button>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <PublicationDrawer id={f.pub || null} tz={tz} onClose={() => set({ pub: '' })} />

      <ConfirmDialog
        open={!!move}
        onClose={() => setMove(null)}
        onConfirm={doMove}
        loading={moving}
        title="Xác nhận đổi lịch"
        confirmLabel="Đổi lịch"
        description={
          move && (
            <div className="space-y-2">
              <p><b>{move.p.video.title}</b> ({move.p.channel.name})</p>
              <p>Giờ cũ: {fmtLocal(move.p.display_local)} ({tz})</p>
              <p>Giờ mới: <b>{fmtLocal(move.local)}</b> ({tz})</p>
              {move.p.channel.timezone !== tz && <p>Theo giờ kênh {move.p.channel.timezone}: <b>{fmtLocal(utcToZoned(zonedToUtc(move.local, tz), move.p.channel.timezone))}</b></p>}
              <p className="text-[12px]">Đổi ngoài khung cho phép của kênh sẽ chuyển bản đăng về nháp và cần duyệt lại.</p>
            </div>
          )
        }
      />
      <CreatePublicationModal open={createOpen} onClose={() => setCreateOpen(false)} onCreated={(r) => set({ pub: r.id })} />
    </div>
  );
}

/** Chi tiết bản đăng: duyệt, xuất gói, xác nhận đăng tay, đối soát, huỷ, đổi lịch. */
function PublicationDrawer({ id, tz, onClose }: { id: string | null; tz: string; onClose: () => void }) {
  const keep = useKeepGlobal();
  const toast = useToast();
  const qc = useQueryClient();
  const deny = useDenyReason()('publications.schedule');
  const q = useApi<any>(['g5', 'publication', id, tz], id ? `/publications/${id}?tz=${encodeURIComponent(tz)}` : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pkg, setPkg] = useState<{ url: string | null; files: string[] } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [urlErr, setUrlErr] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [edit, setEdit] = useState<{ local: string; caption: string; mode: string } | null>(null);
  const [editErr, setEditErr] = useState<Record<string, string>>({});
  useBeforeUnload(!!edit || (confirmOpen && !!url));
  useEffect(() => {
    setPkg(null);
    setEdit(null);
    setUrl('');
  }, [id]);
  const p = q.data;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['g5'] });
  };
  const act = async (name: string, fn: () => Promise<any>, ok: (r: any) => void) => {
    if (busy) return;
    setBusy(name);
    try {
      ok(await fn());
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Thao tác chưa thành công', body: errorText(e) });
      if ((e as ApiError).status === 409) q.refetch();
    } finally {
      setBusy(null);
    }
  };
  const canEdit = p && EDITABLE.includes(p.status);
  const canConfirm = p && ['draft', 'scheduled', 'unknown', 'processing', 'failed'].includes(p.status) && (p.mode === 'manual' || ['unknown', 'processing', 'failed'].includes(p.status));

  return (
    <>
      <Drawer
        open={!!id}
        onClose={onClose}
        title="Chi tiết bản đăng"
        width={460}
        footer={
          p && (
            <div className="flex w-full flex-wrap gap-2">
              {p.approval?.pending_id && <Link to={keep(`/approvals/${p.approval.pending_id}`)} className="flex-1"><Button variant="primary" className="w-full">Xem và duyệt</Button></Link>}
              {canEdit && <Button className="flex-1" disabledReason={deny} onClick={() => { setEditErr({}); setEdit({ local: p.scheduled_local ?? '', caption: p.caption ?? '', mode: p.mode }); }}>Chỉnh sửa</Button>}
              {canEdit && <Button variant="danger" disabledReason={deny} onClick={() => setCancelOpen(true)}>Huỷ bản đăng</Button>}
            </div>
          )
        }
      >
        {q.isPending && id ? (
          <LoadingState rows={6} />
        ) : q.error && !p ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : p ? (
          <div className="space-y-4">
            <div className="mx-auto aspect-[9/16] max-h-[300px] overflow-hidden rounded-card bg-slate-900">
              {p.media_url ? <video src={p.media_url} controls playsInline preload="metadata" className="size-full object-contain" /> : p.video.thumbnail_url ? <img src={p.video.thumbnail_url} alt="" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center p-4 text-center text-[13px] text-slate-300">{p.is_demo ? 'Dữ liệu Demo: chưa có file video' : 'Chưa có file video'}</div>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {p.approval?.effective ? <Badge tone="success" dot>Đã phê duyệt (v{p.version.version_number})</Badge> : p.approval?.pending_id ? <Badge tone="warning" dot>Chờ duyệt bản đăng</Badge> : <StatusBadge kind="approval" status={p.approval?.decision ?? undefined} />}
              <StatusBadge kind="publication" status={p.status} />
              {p.is_demo && <DemoBadge />}
            </div>
            <KeyValue
              items={[
                { label: 'Tiêu đề', value: <Link to={keep(`/production/videos/${p.video.id}`)} className="text-primary hover:underline">{p.video.title}</Link> },
                { label: 'Phiên bản', value: <span>v{p.version.version_number}{!p.version.is_current && <span className="block text-[11px] text-warning">không còn là bản hiện hành</span>}</span> },
                { label: 'Kênh đăng', value: <span className="flex items-center gap-1.5"><PlatformBadge platform={p.channel.platform} />{p.channel.name}</span> },
                { label: 'Thời gian đăng', value: <span>{fmtLocal(p.scheduled_local)}<span className="block text-[11px] text-muted">giờ kênh {p.channel.timezone}{p.channel.timezone !== tz && p.display_local ? ` · ${fmtLocal(p.display_local, false)} theo ${tz}` : ''}</span><span className="block text-[11px] text-muted">UTC {p.scheduled_at ? new Date(p.scheduled_at).toISOString().slice(0, 16).replace('T', ' ') : '-'}</span></span> },
                { label: 'Cách đăng', value: p.mode === 'direct' ? 'Đăng trực tiếp qua kết nối' : 'Thủ công (xuất gói, xác nhận URL)' },
                { label: 'Caption', value: <span className="line-clamp-5 whitespace-pre-wrap">{p.effective_caption ?? '-'}</span> },
                ...(p.published_at ? [{ label: 'Đã xuất bản', value: <span>{formatDateTime(p.published_at)} · {p.confirmed_method === 'manual' ? 'xác nhận thủ công' : 'nền tảng xác nhận'}</span> }] : []),
                ...(p.external_url ? [{ label: 'Bài đăng', value: <a href={p.external_url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-primary hover:underline">Mở <ExternalLink className="size-3.5" /></a> }] : []),
              ]}
            />
            {p.blocked_reason && <p className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">Lý do chặn: {p.blocked_reason}</p>}
            {p.last_error?.message && <p className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{p.last_error.message}</p>}
            {p.blockers?.length > 0 && !['published', 'canceled'].includes(p.status) && (
              <div className="rounded-input border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-warning">
                <p className="font-medium">Điều kiện chưa đạt trước khi đăng:</p>
                <ul className="mt-1 list-disc pl-4">{p.blockers.map((b: any) => <li key={b.code}>{b.message}</li>)}</ul>
              </div>
            )}
            {p.status === 'unknown' && <p className="rounded-input bg-violet-50 px-3 py-2 text-[13px] text-violet-800">Chưa rõ nền tảng đã nhận bài hay chưa. Hệ thống không tự gửi lại để tránh đăng trùng; hãy đối soát hoặc kiểm tra trên nền tảng rồi xác nhận URL.</p>}

            <div className="flex flex-wrap gap-2">
              {['unknown', 'processing'].includes(p.status) && (
                <Button size="sm" icon={<RefreshCw className="size-4" />} loading={busy === 'reconcile'} disabledReason={deny} onClick={() => act('reconcile', () => api.post(`/publications/${p.id}/reconcile`), (r) => toast({ tone: r.result === 'published' ? 'success' : 'warning', title: r.result === 'published' ? 'Đối soát: nền tảng đã có bài, chuyển Đã xuất bản' : r.result === 'absent' ? 'Đối soát: nền tảng không có bài' : 'Nền tảng vẫn đang xử lý', body: r.result === 'absent' ? 'Bản đăng chuyển Lỗi đăng; có thể lên lịch gửi lại có chủ đích.' : undefined }))}>
                  Đối soát
                </Button>
              )}
              {!['published', 'canceled', 'submitting'].includes(p.status) && (
                <Button size="sm" icon={<Download className="size-4" />} loading={busy === 'export'} disabledReason={deny} onClick={() => act('export', () => api.post(`/publications/${p.id}/export`), (r) => { setPkg({ url: r.url, files: r.files }); toast({ tone: 'info', title: 'Đã tạo gói đăng thủ công', body: 'Tải gói chưa phải đã xuất bản.' }); })}>
                  Xuất gói thủ công
                </Button>
              )}
              {canConfirm && (
                <Button size="sm" icon={<Link2 className="size-4" />} disabledReason={deny} onClick={() => { setUrlErr(null); setConfirmOpen(true); }}>
                  Xác nhận đã đăng
                </Button>
              )}
            </div>
            {pkg && (
              <div className="rounded-input border border-line bg-slate-50 px-3 py-2 text-[13px]">
                <p>Gói gồm: {pkg.files.join(', ')}</p>
                {pkg.url && <a href={pkg.url} className="font-medium text-primary hover:underline" download>Tải gói</a>}
                <p className="mt-1 text-[12px] text-muted">Sau khi đăng, bấm “Xác nhận đã đăng” và nhập URL bài viết.</p>
              </div>
            )}

            {p.attempts?.length > 0 && (
              <div>
                <p className="mb-1 text-[13px] font-semibold">Lượt gửi</p>
                <ul className="space-y-1 text-[12px]">
                  {p.attempts.map((a: any) => (
                    <li key={a.id} className="flex flex-wrap items-center gap-2 rounded bg-slate-50 px-2 py-1">
                      <span className="font-mono text-muted">{a.idempotency_key}</span>
                      <Badge tone={a.response_state === 'confirmed' ? 'success' : a.response_state === 'unknown' ? 'warning' : a.response_state === 'failed' ? 'danger' : 'info'}>{a.response_state}</Badge>
                      <span className="text-muted">{formatRelative(a.created_at)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {p.history?.length > 0 && (
              <div>
                <p className="mb-1 text-[13px] font-semibold">Nhật ký</p>
                <ul className="space-y-1 text-[12px] text-muted">
                  {p.history.map((h: any) => <li key={h.id}>{formatRelative(h.created_at)} · {h.actor_name ?? (h.actor_type === 'worker' ? 'Worker' : 'Hệ thống')} · {h.action}</li>)}
                </ul>
              </div>
            )}
          </div>
        ) : null}
      </Drawer>

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Xác nhận đã đăng thủ công"
        size="sm"
        footer={
          <>
            <Button onClick={() => setConfirmOpen(false)}>Huỷ</Button>
            <Button variant="primary" loading={busy === 'confirm'} onClick={() => {
              if (!/^https?:\/\/\S+/i.test(url.trim())) { setUrlErr('Nhập đường dẫn http/https của bài đã đăng'); return; }
              act('confirm', () => api.post(`/publications/${p.id}/confirm-manual`, { url: url.trim() }), () => { toast({ tone: 'success', title: 'Đã xác nhận xuất bản thủ công' }); setConfirmOpen(false); setUrl(''); q.refetch(); });
            }}>Xác nhận</Button>
          </>
        }
      >
        <p className="mb-3 text-[13px] text-muted">Hệ thống lưu người xác nhận và thời điểm. Chỉ xác nhận khi bài đã thật sự hiển thị trên nền tảng.</p>
        <Field label="URL bài đã đăng" required htmlFor="pub-url" error={urlErr}>
          <Input id="pub-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" invalid={!!urlErr} />
        </Field>
      </Modal>

      <Modal
        open={!!edit}
        onClose={() => setEdit(null)}
        title="Chỉnh sửa bản đăng"
        footer={
          <>
            <Button onClick={() => setEdit(null)}>Huỷ</Button>
            <Button variant="primary" loading={busy === 'edit'} onClick={() => {
              if (!edit || !p) return;
              if (!edit.local) { setEditErr({ scheduled_local: 'Chọn giờ đăng' }); return; }
              act('edit', () => api.patch(`/publications/${p.id}`, { expected_revision: p.revision, scheduled_local: edit.local, caption: edit.caption.trim() ? edit.caption : null, mode: edit.mode }), (r) => {
                toast({ tone: r.needs_approval ? 'warning' : 'success', title: 'Đã lưu bản đăng', body: r.needs_approval ? 'Thay đổi cần duyệt lại bản đăng.' : r.kept_approval ? 'Giữ nguyên phê duyệt (đổi lịch trong khung cho phép).' : undefined });
                setEdit(null);
                q.refetch();
              }).catch(() => {});
            }}>Lưu</Button>
          </>
        }
      >
        {edit && p && (
          <div className="space-y-4">
            <Field label="Giờ đăng" required htmlFor="ed-time" error={editErr.scheduled_local} hint={`Theo giờ kênh ${tzLabel(p.channel.timezone)}`}>
              <Input id="ed-time" type="datetime-local" value={edit.local} onChange={(e) => setEdit({ ...edit, local: e.target.value })} />
            </Field>
            <Field label="Cách đăng" htmlFor="ed-mode">
              <Select id="ed-mode" value={edit.mode} options={[{ value: 'manual', label: 'Thủ công (xuất gói)' }, { value: 'direct', label: 'Đăng trực tiếp' }]} onChange={(e) => setEdit({ ...edit, mode: e.target.value })} />
            </Field>
            <Field label="Caption riêng (để trống dùng caption đã duyệt)" htmlFor="ed-cap" hint="Đổi caption làm mất hiệu lực phê duyệt bản đăng.">
              <Textarea id="ed-cap" value={edit.caption} onChange={(e) => setEdit({ ...edit, caption: e.target.value })} />
            </Field>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        tone="danger"
        title="Huỷ bản đăng"
        description="Bản đăng sẽ chuyển Đã huỷ và không được gửi. Phê duyệt riêng của bản đăng mất hiệu lực."
        confirmLabel="Huỷ bản đăng"
        loading={busy === 'cancel'}
        onConfirm={() => act('cancel', () => api.post(`/publications/${p.id}/cancel`), () => { toast({ tone: 'success', title: 'Đã huỷ bản đăng' }); setCancelOpen(false); })}
      />
    </>
  );
}
