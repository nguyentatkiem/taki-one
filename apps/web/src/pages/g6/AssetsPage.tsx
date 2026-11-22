import { ASSET_TYPE_LABELS, ASSET_TYPES, PLATFORM_LABELS, STATUS_LABELS, USAGE_PLATFORMS, type AssetType } from '@tva/contracts';
import {
  ActivityLog, Badge, Button, Card, Checkbox, ConfirmDialog, cx, DataTable, DemoBadge, Drawer, EmptyState, ErrorState, Field, FilterBar, formatDate, formatDateTime, formatDuration, formatNumber,
  formatRelative, Input, KeyValue, LoadMore, LoadingState, MetricCard, Modal, PageHeader, PlatformBadge, ProgressBar, QueryState, Select, StatusBadge, Textarea, useToast, type Column,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import {
  Archive, ArchiveRestore, AudioLines, Box, ChevronDown, ChevronRight, Download, FileText, Folder, FolderOpen, Image as ImageIcon, LayoutGrid, LayoutTemplate, List, Mic, Pencil, Plus,
  Trash2, Type, Upload, User, Video,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, ApiError, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges, useUrlState } from '../../lib/filters';
import { useDenyReason, useSession } from '../../lib/session';

const TYPE_ICON: Record<string, ReactNode> = {
  video: <Video className="size-4" />, image: <ImageIcon className="size-4" />, audio: <AudioLines className="size-4" />, font: <Type className="size-4" />,
  character: <User className="size-4" />, voice: <Mic className="size-4" />, document: <FileText className="size-4" />, template: <LayoutTemplate className="size-4" />,
};

type Asset = {
  id: string; type: AssetType; name: string; category: string | null; tags: string[]; brand: { id: string; name: string } | null; source_url: string | null; source_note: string | null;
  license_note: string | null; consent_reference: string | null; permitted_channels: string[]; rights_status: string; expires_at: string | null; status: string; owner: { id: string; name: string } | null;
  is_demo: boolean; revision: number; archived_at: string | null; created_at: string; updated_at: string; has_file: boolean; thumbnail_url: string | null;
  current_version: { id: string; version_number: number; mime: string | null; size_bytes: number | null; status: string; duration_ms: number | null; width: number | null; height: number | null; error: string | null } | null;
};

function fmtSize(b: number | null | undefined) {
  if (b == null) return '-';
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} KB`;
  return `${(b / 1048576).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`;
}

function daysLeft(d: string | null) {
  if (!d) return null;
  return Math.ceil((new Date(d).getTime() - Date.now()) / 86_400_000);
}

export default function AssetsPage() {
  const [f, set] = useUrlState({ type: '', category: '', brand: '', rights: '', source: '', q: '', view: 'grid', archived: '0', asset: '' });
  const deny = useDenyReason();
  const { me } = useSession();
  const [term, setTerm] = useState(f.q);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const summary = useApi<any>(['assets', 'summary'], '/assets/summary');
  const brands = useApi<any[]>(['g6', 'brands'], '/brands?limit=100');
  const params = new URLSearchParams();
  if (f.type) params.set('type', f.type);
  if (f.category) params.set('category', f.category);
  if (f.brand) params.set('brand_id', f.brand);
  if (f.rights) params.set('rights_status', f.rights);
  if (f.source) params.set('source', f.source);
  if (f.q) params.set('q', f.q);
  params.set('archived', f.archived);
  params.set('limit', '24');
  const list = useApiList<Asset>(['assets', 'list', params.toString()], `/assets?${params}`);
  const rows = flatPages(list.data);
  const total = list.data?.pages[0]?.meta?.total as number | undefined;
  const s = summary.data;

  const kpis: { key: string; label: string; icon: ReactNode; n: number | undefined }[] = [
    { key: '', label: 'Tổng tài nguyên', icon: <Folder className="size-4" />, n: s?.total },
    ...(['video', 'image', 'audio', 'character', 'document', 'template'] as AssetType[]).map((t) => ({ key: t, label: ASSET_TYPE_LABELS[t], icon: TYPE_ICON[t], n: s?.by_type?.[t]?.total })),
  ];

  return (
    <div className="pb-16 md:pb-0">
      <PageHeader
        code="S23"
        title="Kho tài nguyên"
        icon={<FolderOpen className="size-6" />}
        description="Quản lý tập trung video, hình ảnh, âm thanh, nhân vật, tài liệu và template phục vụ sản xuất video đa kênh, kèm quyền sử dụng."
        actions={
          <>
            <Button icon={<Plus className="size-4" />} disabledReason={deny('production.run')} onClick={() => setCreateOpen(true)}>Thêm không có tệp</Button>
            <Button variant="primary" icon={<Upload className="size-4" />} disabledReason={deny('production.run')} onClick={() => setUploadOpen(true)}>Tải tài nguyên</Button>
          </>
        }
      />
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        {kpis.map((k) => (
          <MetricCard key={k.label} label={k.label} icon={k.icon} value={k.n != null ? formatNumber(k.n) : summary.isPending ? '…' : null} onClick={() => set({ type: k.key, category: '' })} className={cx(f.type === k.key && 'border-primary')} />
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-[240px_1fr]">
        <CategoryTree summary={s} type={f.type} category={f.category} onSelect={(type, category) => set({ type, category })} />
        <div className="min-w-0 rounded-card border border-line bg-surface">
          <div className="flex flex-col gap-3 border-b border-line p-4">
            <FilterBar>
              <Field label="Thương hiệu" htmlFor="af-brand" className="w-full sm:w-44">
                <Select id="af-brand" value={f.brand} placeholder="Tất cả thương hiệu" onChange={(e) => set({ brand: e.target.value })} options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} />
              </Field>
              <Field label="Loại" htmlFor="af-type" className="w-full sm:w-36">
                <Select id="af-type" value={f.type} placeholder="Tất cả loại" onChange={(e) => set({ type: e.target.value, category: '' })} options={ASSET_TYPES.map((t) => ({ value: t, label: ASSET_TYPE_LABELS[t] }))} />
              </Field>
              <Field label="Quyền sử dụng" htmlFor="af-rights" className="w-full sm:w-40">
                <Select id="af-rights" value={f.rights} placeholder="Tất cả" onChange={(e) => set({ rights: e.target.value })} options={Object.entries(STATUS_LABELS.rights).map(([v, m]) => ({ value: v, label: m.label }))} />
              </Field>
              <Field label="Nguồn" htmlFor="af-src" className="w-full sm:w-36">
                <Select id="af-src" value={f.source} placeholder="Tất cả" onChange={(e) => set({ source: e.target.value })} options={[{ value: 'upload', label: 'Tệp tải lên' }, { value: 'url', label: 'Liên kết URL' }, { value: 'none', label: 'Không có tệp' }, { value: 'demo', label: 'Demo' }]} />
              </Field>
              <form className="flex w-full items-end gap-2 sm:w-auto sm:flex-1" onSubmit={(e) => { e.preventDefault(); set({ q: term }); }}>
                <Field label="Tìm" htmlFor="af-q" className="flex-1"><Input id="af-q" placeholder="Tên, nhãn…" value={term} onChange={(e) => setTerm(e.target.value)} /></Field>
                <Button type="submit">Tìm</Button>
              </form>
            </FilterBar>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
              <Checkbox checked={f.archived === '1'} onChange={(e) => set({ archived: e.target.checked ? '1' : '0' })} label="Xem tài nguyên đã lưu trữ" />
              <div className="flex items-center gap-1" role="group" aria-label="Chế độ xem">
                <button type="button" aria-pressed={f.view === 'grid'} onClick={() => set({ view: 'grid' })} className={cx('rounded-input p-2', f.view === 'grid' ? 'bg-blue-50 text-primary' : 'text-muted hover:bg-slate-100')} aria-label="Lưới"><LayoutGrid className="size-4" /></button>
                <button type="button" aria-pressed={f.view === 'list'} onClick={() => set({ view: 'list' })} className={cx('rounded-input p-2', f.view === 'list' ? 'bg-blue-50 text-primary' : 'text-muted hover:bg-slate-100')} aria-label="Danh sách"><List className="size-4" /></button>
              </div>
            </div>
          </div>
          {f.view === 'grid' ? (
            list.isPending && !rows ? <LoadingState /> : list.isError && !rows ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !rows?.length ? (
              <EmptyState title={f.archived === '1' ? 'Không có tài nguyên đã lưu trữ' : 'Chưa có tài nguyên phù hợp'} description="Tải tệp lên hoặc đổi bộ lọc." />
            ) : (
              <ul className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 xl:grid-cols-4">
                {rows.map((a) => (
                  <li key={a.id}>
                    <button type="button" onClick={() => set({ asset: a.id })} className={cx('flex w-full flex-col overflow-hidden rounded-card border text-left transition-colors hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-primary', f.asset === a.id ? 'border-primary ring-2 ring-primary/20' : 'border-line')}>
                      <div className="relative aspect-video bg-slate-100">
                        {a.thumbnail_url ? <img src={a.thumbnail_url} alt="" className="size-full object-cover" loading="lazy" /> : <div className="flex size-full items-center justify-center text-slate-400">{TYPE_ICON[a.type] ?? <Box className="size-6" />}</div>}
                        <span className="absolute top-2 right-2"><StatusBadge kind="rights" status={a.rights_status} /></span>
                        {a.current_version?.duration_ms != null && <span className="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 text-[11px] text-white">{formatDuration(a.current_version.duration_ms)}</span>}
                        {a.status === 'processing' && <span className="absolute bottom-2 left-2"><StatusBadge kind="asset" status="processing" /></span>}
                        {a.status === 'failed' && <span className="absolute bottom-2 left-2"><StatusBadge kind="asset" status="failed" /></span>}
                      </div>
                      <div className="space-y-1 p-3">
                        <p className="line-clamp-2 text-[13px] font-medium text-ink">{a.name}</p>
                        <p className="flex items-center gap-1.5 text-[12px] text-muted">{TYPE_ICON[a.type]} {ASSET_TYPE_LABELS[a.type]}{a.current_version?.mime ? ` · ${a.current_version.mime.split('/')[1]?.toUpperCase()}` : ''}{a.current_version?.size_bytes ? ` · ${fmtSize(a.current_version.size_bytes)}` : ''}</p>
                        {a.is_demo && <DemoBadge />}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <DataTable
              rows={rows}
              loading={list.isPending}
              error={list.error}
              onRetry={() => list.refetch()}
              onRowClick={(a) => set({ asset: a.id })}
              mobileTitle={(a) => a.name}
              columns={listColumns()}
              empty={<EmptyState title="Chưa có tài nguyên phù hợp" />}
            />
          )}
          <LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={rows?.length} total={total} />
        </div>
      </div>
      {me.workspace?.is_demo && <p className="mt-3 text-[12px] text-muted">Tài nguyên gắn nhãn Demo là bản ghi mô phỏng, chưa có tệp thật.</p>}

      <AssetDrawer id={f.asset || null} onClose={() => set({ asset: '' })} />
      <UploadModal open={uploadOpen} onClose={() => setUploadOpen(false)} brands={brands.data ?? []} onDone={(id) => { setUploadOpen(false); set({ asset: id }); }} />
      <CreateModal open={createOpen} onClose={() => setCreateOpen(false)} brands={brands.data ?? []} onDone={(id) => { setCreateOpen(false); set({ asset: id }); }} />
    </div>
  );
}

function listColumns(): Column<Asset>[] {
  return [
    { key: 'name', header: 'Tài nguyên', hideOnMobile: true, cell: (a) => <span className="flex items-center gap-2"><span className="text-muted">{TYPE_ICON[a.type]}</span><span className="font-medium">{a.name}</span>{a.is_demo && <DemoBadge />}</span> },
    { key: 'type', header: 'Loại', cell: (a) => `${ASSET_TYPE_LABELS[a.type]}${a.category ? ` · ${a.category}` : ''}` },
    { key: 'brand', header: 'Thương hiệu', cell: (a) => a.brand?.name ?? <span className="text-muted">Dùng chung</span> },
    { key: 'rights', header: 'Quyền', cell: (a) => <StatusBadge kind="rights" status={a.rights_status} /> },
    { key: 'ch', header: 'Kênh được dùng', cell: (a) => (a.permitted_channels.length ? <span className="flex flex-wrap gap-1">{a.permitted_channels.map((p) => <PlatformBadge key={p} platform={p} />)}</span> : <span className="text-muted">Chưa khai báo</span>) },
    { key: 'exp', header: 'Hết hạn', cell: (a) => (a.expires_at ? <span className={cx((daysLeft(a.expires_at) ?? 1) < 0 && 'text-danger')}>{formatDate(a.expires_at)}</span> : <span className="text-muted">Không</span>) },
    { key: 'st', header: 'Trạng thái', cell: (a) => <StatusBadge kind="asset" status={a.status} /> },
    { key: 'upd', header: 'Cập nhật', hideOnMobile: true, cell: (a) => formatRelative(a.updated_at) },
  ];
}

function CategoryTree({ summary, type, category, onSelect }: { summary: any; type: string; category: string; onSelect: (type: string, category: string) => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set(['video', 'image']));
  if (!summary) return <Card className="hidden h-fit lg:block"><LoadingState rows={6} /></Card>;
  return (
    <Card className="h-fit p-3">
      <p className="px-2 pb-2 text-[13px] font-semibold">Danh mục</p>
      <button type="button" onClick={() => onSelect('', '')} className={cx('flex w-full items-center gap-2 rounded-input px-2 py-1.5 text-left text-[13px]', !type ? 'bg-blue-50 font-medium text-primary' : 'hover:bg-slate-50')}>
        <Folder className="size-4" /> Tất cả tài nguyên ({formatNumber(summary.total)})
      </button>
      <ul className="mt-1 space-y-0.5">
        {ASSET_TYPES.map((t) => {
          const node = summary.by_type?.[t] ?? { total: 0, categories: [] };
          const isOpen = open.has(t);
          return (
            <li key={t}>
              <div className="flex items-center">
                <button type="button" aria-label={isOpen ? 'Thu gọn' : 'Mở rộng'} onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(t)) n.delete(t); else n.add(t); return n; })} className="rounded p-1 text-muted hover:bg-slate-100" disabled={!node.categories.length}>
                  {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                </button>
                <button type="button" onClick={() => onSelect(t, '')} className={cx('flex flex-1 items-center gap-2 rounded-input px-1.5 py-1.5 text-left text-[13px]', type === t && !category ? 'bg-blue-50 font-medium text-primary' : 'hover:bg-slate-50')}>
                  {TYPE_ICON[t]} {ASSET_TYPE_LABELS[t]} <span className="text-muted">({node.total})</span>
                </button>
              </div>
              {isOpen && node.categories.length > 0 && (
                <ul className="ml-7 border-l border-line pl-2">
                  {node.categories.map((c: any) => (
                    <li key={c.name ?? 'none'}>
                      <button type="button" onClick={() => onSelect(t, c.name ?? '')} className={cx('w-full truncate rounded-input px-2 py-1 text-left text-[12px]', type === t && category === (c.name ?? '') && category ? 'bg-blue-50 font-medium text-primary' : 'text-slate-600 hover:bg-slate-50')}>
                        {c.name ?? 'Chưa phân loại'} ({c.n})
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {summary.archived > 0 && <p className="mt-2 px-2 text-[12px] text-muted">{summary.archived} tài nguyên đã lưu trữ</p>}
    </Card>
  );
}

/* ---------------- Chi tiết + sửa ---------------- */
function AssetDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useApi<any>(['asset', id], id ? `/assets/${id}` : null);
  const qc = useQueryClient();
  const toast = useToast();
  const deny = useDenyReason();
  const keep = useKeepGlobal();
  const [editing, setEditing] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [media, setMedia] = useState<string | null>(null);
  useEffect(() => {
    setEditing(false);
    setMedia(null);
  }, [id]);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['asset', id] });
    qc.invalidateQueries({ queryKey: ['assets'] });
  };
  const action = async (name: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(name);
    try {
      await fn();
      toast({ tone: 'success', title: done });
      refresh();
      return true;
    } catch (e) {
      toast({ tone: 'error', title: 'Không thực hiện được', body: errorText(e) });
      return false;
    } finally {
      setBusy(null);
    }
  };
  const download = async () => {
    const r = await api.get(`/assets/${id}/download`).catch((e) => {
      toast({ tone: 'error', title: 'Không tạo được liên kết tải', body: errorText(e) });
      return null;
    });
    if (r?.url) window.open(r.url, '_blank', 'noopener');
  };
  const play = async () => {
    const r = await api.get(`/assets/${id}/download`).catch(() => null);
    if (r?.url) setMedia(r.url);
  };
  const a = q.data;
  return (
    <Drawer
      open={!!id}
      onClose={() => {
        if (editing && !window.confirm('Bạn có thay đổi chưa lưu. Đóng sẽ mất các thay đổi này.')) return;
        onClose();
      }}
      title="Chi tiết tài nguyên"
      width={480}
      footer={a && !editing ? (
        <>
          {a.has_file && <Button variant="primary" icon={<Download className="size-4" />} onClick={download}>Tải tài nguyên</Button>}
          {!a.archived_at && <Button icon={<Pencil className="size-4" />} disabledReason={deny('production.run')} onClick={() => setEditing(true)}>Sửa</Button>}
          {a.archived_at
            ? <Button icon={<ArchiveRestore className="size-4" />} loading={busy === 'restore'} disabledReason={deny('production.run')} onClick={() => action('restore', () => api.post(`/assets/${id}/restore`), 'Đã khôi phục tài nguyên')}>Khôi phục</Button>
            : <Button icon={<Archive className="size-4" />} loading={busy === 'archive'} disabledReason={deny('production.run')} onClick={() => action('archive', () => api.post(`/assets/${id}/archive`), 'Đã lưu trữ: tài nguyên không dùng được cho nhiệm vụ mới')}>Lưu trữ</Button>}
          <Button variant="danger" icon={<Trash2 className="size-4" />} disabledReason={a.references?.total ? 'Đang được tham chiếu, chỉ có thể lưu trữ' : deny('versions.release')} onClick={() => setConfirmDel(true)}>Xoá</Button>
        </>
      ) : null}
    >
      <QueryState query={q}>
        {(a) =>
          editing ? (
            <AssetEditForm asset={a} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); refresh(); }} />
          ) : (
            <div className="space-y-5">
              <div className="overflow-hidden rounded-card bg-slate-100">
                {media && a.current_version?.mime?.startsWith('video/') ? (
                  <video src={media} controls playsInline className="max-h-80 w-full bg-black" />
                ) : media && a.current_version?.mime?.startsWith('audio/') ? (
                  <audio src={media} controls className="w-full p-3" />
                ) : a.thumbnail_url ? (
                  <img src={a.thumbnail_url} alt="" className="max-h-72 w-full object-contain" />
                ) : (
                  <div className="flex h-40 flex-col items-center justify-center gap-2 text-slate-400">{TYPE_ICON[a.type]}<span className="text-[12px]">{a.has_file ? 'Chưa có ảnh xem trước' : 'Không có tệp'}</span></div>
                )}
                {a.has_file && !media && /^(video|audio)\//.test(a.current_version?.mime ?? '') && (
                  <div className="p-2 text-center"><Button size="sm" onClick={play}>Phát thử</Button></div>
                )}
              </div>
              <div>
                <p className="font-semibold text-ink">{a.name}</p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <Badge tone="info">{ASSET_TYPE_LABELS[a.type as AssetType]}</Badge>
                  <StatusBadge kind="rights" status={a.rights_status} />
                  <StatusBadge kind="asset" status={a.status} />
                  {a.is_demo && <DemoBadge />}
                </div>
              </div>
              {(a.usage.blockers.length > 0 || a.usage.warnings.length > 0) && (
                <div className="space-y-1 rounded-input border border-amber-200 bg-amber-50 p-3 text-[13px]">
                  {a.usage.blockers.map((b: string) => <p key={b} className="text-danger">Chặn dùng: {b}</p>)}
                  {a.usage.warnings.map((w: string) => <p key={w} className="text-warning">Lưu ý: {w}</p>)}
                </div>
              )}
              <KeyValue items={[
                { label: 'Nguồn', value: a.source_url ? <a href={a.source_url} target="_blank" rel="noreferrer noopener" className="break-all text-primary hover:underline">{a.source_url}</a> : a.source_note ?? (a.has_file ? 'Tệp tải lên' : 'Chưa khai báo') },
                { label: 'Giấy phép', value: a.license_note ?? 'Chưa khai báo' },
                { label: 'Ngày hết hạn', value: a.expires_at ? <span className={cx((daysLeft(a.expires_at) ?? 1) < 0 ? 'text-danger' : 'text-success')}>{formatDate(a.expires_at)} ({(daysLeft(a.expires_at) ?? 0) < 0 ? `đã hết ${-daysLeft(a.expires_at)!} ngày` : `còn ${daysLeft(a.expires_at)} ngày`})</span> : 'Không giới hạn' },
                { label: 'Kênh sử dụng', value: a.permitted_channels.length ? <span className="flex flex-wrap gap-1">{a.permitted_channels.map((p: string) => <PlatformBadge key={p} platform={p} />)}</span> : 'Chưa khai báo' },
                { label: 'Tham chiếu đồng ý', value: a.consent_reference ?? (['character', 'voice'].includes(a.type) ? 'Chưa có' : 'Không áp dụng') },
                { label: 'Thương hiệu', value: a.brand?.name ?? 'Dùng chung' },
                { label: 'Danh mục · nhãn', value: [a.category, ...(a.tags ?? [])].filter(Boolean).join(', ') || '-' },
                { label: 'Phiên bản', value: a.current_version ? `v${a.current_version.version_number} (cập nhật ${formatDate(a.updated_at)})` : 'Không có tệp' },
                { label: 'Định dạng', value: a.current_version ? `${a.current_version.mime ?? '-'} · ${fmtSize(a.current_version.size_bytes)}${a.current_version.width ? ` · ${a.current_version.width}x${a.current_version.height}` : ''}${a.current_version.duration_ms ? ` · ${formatDuration(a.current_version.duration_ms)}` : ''}` : '-' },
                { label: 'Người sở hữu', value: a.owner?.name ?? '-' },
              ]} />
              {a.current_version?.error && <p className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">Xử lý lỗi: {a.current_version.error}</p>}
              <div>
                <p className="mb-2 text-[13px] font-semibold">Đang được dùng ({a.references.total})</p>
                {a.references.total ? (
                  <ul className="space-y-1 text-[13px]">
                    {a.references.video_versions.map((v: any) => <li key={v.id}><Link to={keep(`/production/videos/${v.video_id}`)} className="text-primary hover:underline">{v.code} · {v.title} (v{v.version_number})</Link></li>)}
                    {a.references.style_versions.map((v: any) => <li key={v.id}><Link to={keep(`/styles/${v.style_id}`)} className="text-primary hover:underline">Phong cách {v.name} v{v.version_label}</Link></li>)}
                    {a.references.scene_revisions.length > 0 && <li className="text-muted">{a.references.scene_revisions.length} cảnh video</li>}
                  </ul>
                ) : <p className="text-[13px] text-muted">Chưa được video, cảnh hay phong cách nào dùng.</p>}
              </div>
              {a.versions.length > 1 && (
                <div>
                  <p className="mb-2 text-[13px] font-semibold">Các phiên bản tệp</p>
                  <ul className="space-y-1 text-[13px]">{a.versions.map((v: any) => <li key={v.id}>v{v.version_number} · {v.mime} · {fmtSize(v.size_bytes)} · {formatDateTime(v.created_at)} · <StatusBadge kind="asset" status={v.status} /></li>)}</ul>
                </div>
              )}
              <div>
                <p className="mb-2 text-[13px] font-semibold">Lịch sử</p>
                <ActivityLog items={a.history.map((h: any) => ({ ...h, summary: h.action }))} />
              </div>
            </div>
          )
        }
      </QueryState>
      <ConfirmDialog
        open={confirmDel}
        onClose={() => setConfirmDel(false)}
        title="Xoá vĩnh viễn tài nguyên"
        tone="danger"
        description="Tài nguyên và tệp sẽ bị xoá, không khôi phục được. Tài nguyên đang được dùng chỉ có thể lưu trữ."
        confirmLabel="Xoá vĩnh viễn"
        loading={busy === 'delete'}
        onConfirm={async () => {
          const ok = await action('delete', () => api.del(`/assets/${id}`), 'Đã xoá tài nguyên');
          setConfirmDel(false);
          if (ok) onClose();
        }}
      />
    </Drawer>
  );
}

type EditState = { name: string; category: string; tags: string; source_url: string; license_note: string; consent_reference: string; rights_status: string; expires_at: string; permitted_channels: string[] };

function AssetEditForm({ asset, onCancel, onSaved }: { asset: any; onCancel: () => void; onSaved: () => void }) {
  const start: EditState = {
    name: asset.name, category: asset.category ?? '', tags: (asset.tags ?? []).join(', '), source_url: asset.source_url ?? '', license_note: asset.license_note ?? '',
    consent_reference: asset.consent_reference ?? '', rights_status: asset.rights_status, expires_at: asset.expires_at ? asset.expires_at.slice(0, 10) : '', permitted_channels: asset.permitted_channels ?? [],
  };
  const [f, setF] = useState(start);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const dirty = JSON.stringify(f) !== JSON.stringify(start);
  useUnsavedChanges(dirty);
  const fe = err?.field_errors ?? {};
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.patch(`/assets/${asset.id}`, {
        expected_revision: asset.revision, name: f.name, category: f.category || null, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean), source_url: f.source_url || null,
        license_note: f.license_note || null, consent_reference: f.consent_reference || null, rights_status: f.rights_status, permitted_channels: f.permitted_channels,
        expires_at: f.expires_at ? new Date(`${f.expires_at}T23:59:59+07:00`).toISOString() : null,
      });
      toast({ tone: 'success', title: 'Đã lưu tài nguyên' });
      onSaved();
    } catch (e) {
      setErr(e as ApiError);
      if ((e as ApiError).status === 409) toast({ tone: 'warning', title: 'Tài nguyên vừa được người khác sửa', body: 'Huỷ và mở lại để tải bản mới; nội dung bạn nhập vẫn còn.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
      {err && <p role="alert" className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{err.message}</p>}
      <AssetFields f={f} setF={setF} fe={fe} />
      <div className="flex justify-end gap-2">
        <Button onClick={() => { if (!dirty || window.confirm('Bỏ các thay đổi chưa lưu?')) onCancel(); }} disabled={busy}>Huỷ</Button>
        <Button type="submit" variant="primary" loading={busy} disabledReason={dirty ? null : 'Chưa có thay đổi'}>Lưu</Button>
      </div>
    </form>
  );
}

function AssetFields({ f, setF, fe }: { f: EditState; setF: (f: EditState) => void; fe: Record<string, string> }) {
  const set = (p: Partial<EditState>) => setF({ ...f, ...p });
  return (
    <>
      <Field label="Tên" required htmlFor="as-name" error={fe.name}><Input id="as-name" value={f.name} onChange={(e) => set({ name: e.target.value })} invalid={!!fe.name} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Danh mục" htmlFor="as-cat" error={fe.category}><Input id="as-cat" value={f.category} onChange={(e) => set({ category: e.target.value })} placeholder="Ví dụ: B-roll & stock" /></Field>
        <Field label="Nhãn (phẩy ngăn cách)" htmlFor="as-tags" error={fe.tags}><Input id="as-tags" value={f.tags} onChange={(e) => set({ tags: e.target.value })} /></Field>
      </div>
      <Field label="URL nguồn" htmlFor="as-src" error={fe.source_url}><Input id="as-src" type="url" value={f.source_url} onChange={(e) => set({ source_url: e.target.value })} invalid={!!fe.source_url} /></Field>
      <Field label="Giấy phép" htmlFor="as-lic" error={fe.license_note}><Textarea id="as-lic" className="min-h-[60px]" value={f.license_note} onChange={(e) => set({ license_note: e.target.value })} invalid={!!fe.license_note} /></Field>
      <Field label="Tham chiếu văn bản đồng ý (nhân vật, giọng, khuôn mặt)" htmlFor="as-cons" error={fe.consent_reference} hint="Chỉ ghi số hồ sơ hoặc nơi lưu; không ghi mật khẩu, token"><Input id="as-cons" value={f.consent_reference} onChange={(e) => set({ consent_reference: e.target.value })} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Quyền sử dụng" required htmlFor="as-rights" error={fe.rights_status}>
          <Select id="as-rights" value={f.rights_status} onChange={(e) => set({ rights_status: e.target.value })} options={Object.entries(STATUS_LABELS.rights).map(([v, m]) => ({ value: v, label: m.label }))} />
        </Field>
        <Field label="Ngày hết hạn" htmlFor="as-exp" error={fe.expires_at}><Input id="as-exp" type="date" value={f.expires_at} onChange={(e) => set({ expires_at: e.target.value })} /></Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium">Kênh được phép dùng</legend>
        <div className="flex flex-wrap gap-4">
          {USAGE_PLATFORMS.map((p) => (
            <Checkbox key={p} checked={f.permitted_channels.includes(p)} onChange={(e) => set({ permitted_channels: e.target.checked ? [...f.permitted_channels, p] : f.permitted_channels.filter((x) => x !== p) })} label={PLATFORM_LABELS[p] ?? p} />
          ))}
        </div>
        <p className="mt-1 text-[12px] text-muted">Tài nguyên "Hạn chế" chỉ dùng được trên kênh được chọn; không chọn kênh nào thì bị chặn.</p>
      </fieldset>
    </>
  );
}

/* ---------------- Tải lên có tiến độ ---------------- */
function uploadWithProgress(form: FormData, onProgress: (p: number) => void): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/v1/assets/upload');
    xhr.withCredentials = true;
    xhr.setRequestHeader('x-tva-client', 'web');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let json: any = null;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        json = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(json?.data);
      else reject(new ApiError(xhr.status, json));
    };
    xhr.onerror = () => reject(new ApiError(0, null, 'Không kết nối được máy chủ. Thông tin bạn nhập vẫn được giữ nguyên.'));
    xhr.send(form);
  });
}

const EMPTY_EDIT: EditState = { name: '', category: '', tags: '', source_url: '', license_note: '', consent_reference: '', rights_status: 'unconfirmed', expires_at: '', permitted_channels: [] };

function UploadModal({ open, onClose, brands, onDone }: { open: boolean; onClose: () => void; brands: any[]; onDone: (id: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [type, setType] = useState('');
  const [brand, setBrand] = useState('');
  const [f, setF] = useState<EditState>(EMPTY_EDIT);
  const [progress, setProgress] = useState<number | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const qc = useQueryClient();
  const dirty = open && (!!file || JSON.stringify(f) !== JSON.stringify(EMPTY_EDIT));
  useUnsavedChanges(dirty && progress == null);
  const reset = () => {
    setFile(null);
    setType('');
    setBrand('');
    setF(EMPTY_EDIT);
    setProgress(null);
    setErr(null);
  };
  const busy = progress != null;
  const submit = async () => {
    if (!file || busy) return;
    setErr(null);
    const form = new FormData();
    // trường đặt trước tệp để server đọc được khi nhận luồng
    if (type) form.append('type', type);
    if (brand) form.append('brand_id', brand);
    form.append('name', f.name || file.name);
    if (f.category) form.append('category', f.category);
    if (f.tags) form.append('tags', f.tags);
    if (f.source_url) form.append('source_url', f.source_url);
    if (f.license_note) form.append('license_note', f.license_note);
    if (f.consent_reference) form.append('consent_reference', f.consent_reference);
    form.append('rights_status', f.rights_status);
    if (f.permitted_channels.length) form.append('permitted_channels', f.permitted_channels.join(','));
    if (f.expires_at) form.append('expires_at', new Date(`${f.expires_at}T23:59:59+07:00`).toISOString());
    form.append('file', file);
    setProgress(0);
    try {
      const r = await uploadWithProgress(form, setProgress);
      qc.invalidateQueries({ queryKey: ['assets'] });
      toast(r.deduplicated ? { tone: 'info', title: 'Tệp đã có trong kho', body: 'Cùng nội dung (checksum) với tài nguyên sẵn có; mở bản đã có.' } : { tone: 'success', title: 'Đã tải lên', body: 'Đang xử lý metadata, trạng thái chuyển Sẵn sàng sau ít giây.' });
      reset();
      onDone(r.id);
    } catch (e) {
      setErr(e as ApiError);
      setProgress(null);
    }
  };
  const fe = err?.field_errors ?? {};
  return (
    <Modal
      open={open}
      onClose={() => { if (busy) return; if (dirty && !window.confirm('Huỷ tải lên? Thông tin đã nhập sẽ mất.')) return; reset(); onClose(); }}
      title="Tải tài nguyên"
      size="lg"
      footer={<><Button onClick={() => { reset(); onClose(); }} disabled={busy}>Huỷ</Button><Button variant="primary" loading={busy} disabledReason={file ? null : 'Chọn tệp'} onClick={submit}>Tải lên</Button></>}
    >
      {err && <p role="alert" className="mb-3 rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{err.message}</p>}
      <div className="space-y-4">
        <Field label="Tệp" required htmlFor="up-file" error={fe.file} hint="Máy chủ kiểm định dạng thật theo nội dung tệp và giới hạn dung lượng theo loại">
          <div
            className={cx('flex flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed p-6 text-center text-[13px]', fe.file ? 'border-danger' : 'border-line')}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); const fl = e.dataTransfer.files?.[0]; if (fl) setFile(fl); }}
          >
            <Upload className="size-6 text-muted" />
            {file ? <p className="font-medium">{file.name} · {fmtSize(file.size)}</p> : <p className="text-muted">Kéo thả tệp vào đây hoặc</p>}
            <input id="up-file" ref={inputRef} type="file" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <Button size="sm" onClick={() => inputRef.current?.click()}>{file ? 'Chọn tệp khác' : 'Chọn tệp'}</Button>
          </div>
        </Field>
        {progress != null && <ProgressBar value={progress} label="Tiến độ tải lên" />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Loại tài nguyên" htmlFor="up-type" error={fe.type} hint="Để trống: tự nhận diện theo nội dung">
            <Select id="up-type" value={type} placeholder="Tự nhận diện" onChange={(e) => setType(e.target.value)} options={ASSET_TYPES.map((t) => ({ value: t, label: ASSET_TYPE_LABELS[t] }))} />
          </Field>
          <Field label="Thương hiệu" htmlFor="up-brand" error={fe.brand_id}>
            <Select id="up-brand" value={brand} placeholder="Dùng chung" onChange={(e) => setBrand(e.target.value)} options={brands.map((b) => ({ value: b.id, label: b.name }))} />
          </Field>
        </div>
        <AssetFields f={f} setF={setF} fe={fe} />
      </div>
    </Modal>
  );
}

function CreateModal({ open, onClose, brands, onDone }: { open: boolean; onClose: () => void; brands: any[]; onDone: (id: string) => void }) {
  const [type, setType] = useState<AssetType>('character');
  const [brand, setBrand] = useState('');
  const [f, setF] = useState<EditState>(EMPTY_EDIT);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const dirty = open && JSON.stringify(f) !== JSON.stringify(EMPTY_EDIT);
  useUnsavedChanges(dirty);
  const fe = err?.field_errors ?? {};
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post('/assets', {
        type, brand_id: brand || null, name: f.name, category: f.category || null, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean), source_url: f.source_url || null,
        license_note: f.license_note || null, consent_reference: f.consent_reference || null, rights_status: f.rights_status, permitted_channels: f.permitted_channels,
        expires_at: f.expires_at ? new Date(`${f.expires_at}T23:59:59+07:00`).toISOString() : null,
      });
      qc.invalidateQueries({ queryKey: ['assets'] });
      toast({ tone: 'success', title: 'Đã thêm tài nguyên' });
      setF(EMPTY_EDIT);
      onDone(r.id);
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  const types = useMemo(() => ASSET_TYPES.map((t) => ({ value: t, label: ASSET_TYPE_LABELS[t] })), []);
  return (
    <Modal open={open} onClose={() => { if (dirty && !window.confirm('Bỏ thông tin đã nhập?')) return; setF(EMPTY_EDIT); onClose(); }} title="Thêm tài nguyên không có tệp" size="lg" footer={<><Button onClick={onClose} disabled={busy}>Huỷ</Button><Button variant="primary" loading={busy} onClick={submit}>Thêm</Button></>}>
      <p className="mb-3 text-[13px] text-muted">Dùng cho nhân vật, giọng đọc, tài liệu dạng liên kết. Không lưu mật khẩu hoặc token dịch vụ trong tài nguyên.</p>
      {err && <p role="alert" className="mb-3 rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{err.message}</p>}
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Loại" required htmlFor="cr-type" error={fe.type}><Select id="cr-type" value={type} onChange={(e) => setType(e.target.value as AssetType)} options={types} /></Field>
          <Field label="Thương hiệu" htmlFor="cr-brand"><Select id="cr-brand" value={brand} placeholder="Dùng chung" onChange={(e) => setBrand(e.target.value)} options={brands.map((b) => ({ value: b.id, label: b.name }))} /></Field>
        </div>
        <AssetFields f={f} setF={setF} fe={fe} />
      </div>
    </Modal>
  );
}
