import {
  Badge, Button, Card, DataTable, DemoBadge, Drawer, EmptyState, ErrorState, formatCompact, formatNumber, formatRelative, Input, LoadMore, LoadingState, PageHeader, PlatformBadge, Select, StatusBadge, useToast, type Column,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { FileText, Layers, Plus, RefreshCw, Search, User, Video } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ApiError, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { BrandFields, emptyBrand, formToBody, type BrandFormValue } from './BrandForm';
import { BrandAvatar, ConnectionBadge } from './components';

export default function BrandsPage() {
  const [f, set] = useUrlState({ q: '', status: '', sel: '', create: '' });
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const deny = useDenyReason();
  const [search, setSearch] = useState(f.q);
  const list = useApiList<any>(['brands', f.q, f.status], `/brands?limit=24${f.q ? `&q=${encodeURIComponent(f.q)}` : ''}${f.status ? `&status=${f.status}` : ''}`);
  const brands = flatPages(list.data);
  const selectedId = f.sel || brands?.[0]?.id || '';
  const detail = useApi<any>(['brand', selectedId], selectedId ? `/brands/${selectedId}` : null);

  const columns: Column<any>[] = [
    {
      key: 'name',
      header: 'Kênh',
      cell: (c) => (
        <div className="flex items-center gap-3">
          <BrandAvatar name={c.name} size={36} />
          <div className="min-w-0">
            <Link to={keep(`/channels/${c.id}`)} className="font-medium text-ink hover:text-primary">{c.name}</Link>
            <p className="text-[12px] text-muted">{c.handle ?? 'Chưa có định danh'}</p>
          </div>
          {c.is_demo && <DemoBadge />}
        </div>
      ),
    },
    { key: 'platform', header: 'Nền tảng', cell: (c) => <PlatformBadge platform={c.platform} /> },
    { key: 'followers', header: 'Người theo dõi', align: 'right', cell: (c) => (c.followers == null ? <span className="text-[12px] text-muted">Chưa có dữ liệu</span> : formatNumber(Number(c.followers))) },
    { key: 'agents', header: 'Agent được gán', hideOnMobile: true, cell: (c) => (c.agents?.length ? <div className="flex flex-wrap gap-1">{c.agents.map((a: any) => <Badge key={a.id}>{a.name}</Badge>)}</div> : <span className="text-[12px] text-muted">Chưa gán</span>) },
    { key: 'sync', header: 'Lần đồng bộ cuối', hideOnMobile: true, cell: (c) => (c.last_synced_at ? formatRelative(c.last_synced_at) : <span className="text-[12px] text-muted">Chưa đồng bộ</span>) },
    { key: 'conn', header: 'Kết nối', cell: (c) => <ConnectionBadge status={c.status === 'disconnected' ? (c.connection_status === 'connected' ? 'disabled' : c.connection_status) : c.connection_status} /> },
  ];

  return (
    <div>
      <PageHeader
        title="Thương hiệu"
        code="S02"
        description="Quản lý thương hiệu, kênh phân phối và gán agent sản xuất nội dung."
        actions={
          <>
            <form className="relative" onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }); }}>
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
              <Input aria-label="Tìm thương hiệu, kênh" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Tìm thương hiệu, kênh…" className="w-64 pl-9" />
            </form>
            <Select aria-label="Trạng thái" className="w-auto" value={f.status} placeholder="Đang dùng" options={[{ value: 'active', label: 'Hoạt động' }, { value: 'draft', label: 'Bản nháp' }, { value: 'archived', label: 'Lưu trữ' }, { value: 'all', label: 'Tất cả' }]} onChange={(e) => set({ status: e.target.value, sel: '' })} />
            <Button icon={<Layers className="size-4" />} onClick={() => nav(keep('/channels'))}>Danh sách kênh</Button>
            <Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny('brands.manage')} onClick={() => set({ create: '1' })}>Tạo thương hiệu</Button>
          </>
        }
      />

      {list.isPending && !brands ? (
        <LoadingState rows={3} />
      ) : list.isError && !brands ? (
        <Card><ErrorState error={list.error} onRetry={() => list.refetch()} /></Card>
      ) : !brands?.length ? (
        <Card>
          <EmptyState
            title={f.q ? `Không có thương hiệu khớp “${f.q}”` : 'Chưa có thương hiệu'}
            description="Thương hiệu chứa hồ sơ, giọng văn, quy tắc nội dung và các kênh xuất bản."
            action={!f.q && <Button variant="primary" disabledReason={deny('brands.manage')} onClick={() => set({ create: '1' })}>Tạo thương hiệu đầu tiên</Button>}
          />
        </Card>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {brands.map((b) => (
              <div
                key={b.id}
                onClick={() => set({ sel: b.id })}
                className={`cursor-pointer rounded-card border bg-surface p-4 text-left transition-colors ${selectedId === b.id ? 'border-primary ring-1 ring-primary' : 'border-line hover:border-primary/40'}`}
              >
                <div className="flex items-start gap-3">
                  <BrandAvatar name={b.name} logo={b.logo_url} size={56} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" aria-pressed={selectedId === b.id} onClick={(e) => { e.stopPropagation(); set({ sel: b.id }); }} className="truncate text-left text-base font-semibold text-ink hover:text-primary focus-visible:outline-2 focus-visible:outline-primary" title="Xem kênh của thương hiệu">{b.name}</button>
                      {b.is_demo && <DemoBadge />}
                    </div>
                    <StatusBadge kind="brand" status={b.status} className="mt-1" />
                  </div>
                  <Link to={keep(`/brands/${b.id}`)} onClick={(e) => e.stopPropagation()} className="shrink-0 text-[13px] font-medium text-primary hover:underline">Chi tiết</Link>
                </div>
                <div className="mt-3 space-y-2 border-t border-line pt-3 text-[13px]">
                  <p className="flex gap-2"><User className="mt-0.5 size-4 shrink-0 text-muted" /><span className="line-clamp-2 text-ink">{b.audience || <span className="text-muted">Chưa khai báo đối tượng mục tiêu</span>}</span></p>
                  <p className="flex items-center gap-2"><Video className="size-4 text-muted" /> <span className="text-muted">Số kênh</span> <b className="ml-auto">{b.channel_count} kênh</b></p>
                  <p className="flex items-center gap-2"><FileText className="size-4 text-muted" /> <span className="text-muted">Người quản lý</span> <b className="ml-auto truncate">{b.manager_name ?? 'Chưa giao'}</b></p>
                </div>
                <div className="mt-3 grid grid-cols-2 divide-x divide-line rounded-input bg-slate-50 py-2 text-center">
                  <div><p className="font-bold">{formatNumber(b.published_count)}</p><p className="text-[11px] text-muted">Video đã xuất bản</p></div>
                  <div><p className="font-bold">{b.views_total == null ? <span className="text-[12px] font-normal text-muted">Chưa có dữ liệu</span> : formatCompact(Number(b.views_total))}</p><p className="text-[11px] text-muted">Tổng lượt xem</p></div>
                </div>
              </div>
            ))}
          </div>
          {list.hasNextPage && <LoadMore hasMore onClick={() => list.fetchNextPage()} loading={list.isFetchingNextPage} shown={brands.length} />}

          {selectedId && (
            <Card className="mt-5">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <h2 className="text-[15px] font-semibold">Kênh của thương hiệu: {detail.data?.name ?? '…'}</h2>
                <div className="flex gap-2">
                  <Button size="sm" icon={<RefreshCw className="size-4" />} onClick={() => detail.refetch()} loading={detail.isFetching}>Làm mới</Button>
                  <Button size="sm" variant="primary" icon={<Plus className="size-4" />} disabledReason={deny('brands.manage')} onClick={() => nav(keep(`/channels?create=1&brand_id=${selectedId}`))}>Thêm kênh</Button>
                </div>
              </div>
              <DataTable
                columns={columns}
                rows={detail.data?.channels}
                loading={detail.isPending}
                error={detail.error}
                onRetry={() => detail.refetch()}
                onRowClick={(c) => nav(keep(`/channels/${c.id}`))}
                mobileTitle={(c) => c.name}
                empty={<EmptyState title="Thương hiệu chưa có kênh" description="Thêm kênh TikTok hoặc Facebook để giao agent sản xuất." />}
              />
            </Card>
          )}
        </>
      )}

      <CreateBrandDrawer open={f.create === '1'} onClose={() => set({ create: '' })} onCreated={(id) => set({ create: '', sel: id })} />
    </div>
  );
}

function CreateBrandDrawer({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [form, setForm] = useState<BrandFormValue>(emptyBrand);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<'' | 'draft' | 'active'>('');
  const qc = useQueryClient();
  const toast = useToast();
  const dirty = JSON.stringify(form) !== JSON.stringify(emptyBrand);
  const close = () => {
    if (dirty && !window.confirm('Bạn có thay đổi chưa lưu. Đóng sẽ mất nội dung đã nhập.')) return;
    setForm(emptyBrand);
    setErr(null);
    onClose();
  };
  const submit = async (status: 'draft' | 'active') => {
    if (busy) return;
    setBusy(status);
    setErr(null);
    try {
      const b = await api.post('/brands', { ...formToBody(form), status });
      toast({ tone: 'success', title: status === 'draft' ? 'Đã lưu nháp thương hiệu' : 'Đã tạo thương hiệu', body: b.name });
      qc.invalidateQueries({ queryKey: ['brands'] });
      qc.invalidateQueries({ queryKey: ['shell', 'brands'] });
      setForm(emptyBrand);
      onCreated(b.id);
    } catch (e) {
      setErr(e as ApiError);
      toast({ tone: 'error', title: 'Chưa tạo được thương hiệu', body: errorText(e) });
    } finally {
      setBusy('');
    }
  };
  return (
    <Drawer
      open={open}
      onClose={close}
      title="Tạo thương hiệu"
      width={480}
      footer={
        <>
          <Button onClick={() => submit('draft')} loading={busy === 'draft'} disabled={!!busy}>Lưu nháp</Button>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => submit('active')} loading={busy === 'active'} disabled={!!busy}>Tạo thương hiệu</Button>
        </>
      }
    >
      <p className="mb-4 text-[13px] text-muted">Thiết lập thông tin thương hiệu để quản lý kênh và sản xuất nội dung. Lưu nháp chỉ cần tên; kích hoạt cần đối tượng mục tiêu và giọng văn.</p>
      <BrandFields value={form} onChange={setForm} error={err} compact disabled={!!busy} />
    </Drawer>
  );
}
