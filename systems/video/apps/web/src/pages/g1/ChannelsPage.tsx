import {
  Badge, Button, Card, DataTable, DemoBadge, EmptyState, Field, FilterBar, formatNumber, formatRelative, Input, LoadMore, Modal, PageHeader, PlatformBadge, Select, StatusBadge, useToast, type Column,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { BrandAvatar, ConnectionBadge, fieldError, TIMEZONES } from './components';

/** Danh sách kênh (đi kèm S02, S03): lọc theo thương hiệu, nền tảng, trạng thái; tạo kênh mới. */
export default function ChannelsPage() {
  const [f, set] = useUrlState({ q: '', brand_id: '', platform: '', status: '', create: '' });
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const deny = useDenyReason();
  const [search, setSearch] = useState(f.q);
  const brands = useApi<any[]>(['brands', 'all-lite'], '/brands?limit=100');
  const qs = new URLSearchParams({ limit: '50' });
  if (f.q) qs.set('q', f.q);
  if (f.brand_id) qs.set('brand_id', f.brand_id);
  if (f.platform) qs.set('platform', f.platform);
  if (f.status) qs.set('status', f.status);
  const list = useApiList<any>(['channels', qs.toString()], `/channels?${qs}`);
  const rows = flatPages(list.data);

  const columns: Column<any>[] = [
    {
      key: 'name',
      header: 'Kênh',
      cell: (c) => (
        <div className="flex items-center gap-3">
          <BrandAvatar name={c.name} size={36} />
          <div className="min-w-0">
            <p className="font-medium text-ink">{c.name}</p>
            <p className="text-[12px] text-muted">{c.handle ?? 'Chưa có định danh'}{c.external_id_source === 'manual' ? ' · nhập thủ công' : ''}</p>
          </div>
          {c.is_demo && <DemoBadge />}
        </div>
      ),
    },
    { key: 'brand', header: 'Thương hiệu', cell: (c) => c.brand_name },
    { key: 'platform', header: 'Nền tảng', cell: (c) => <PlatformBadge platform={c.platform} /> },
    { key: 'followers', header: 'Người theo dõi', align: 'right', cell: (c) => (c.followers == null ? <span className="text-[12px] text-muted">Chưa có dữ liệu</span> : formatNumber(Number(c.followers))) },
    { key: 'agents', header: 'Agent', hideOnMobile: true, cell: (c) => (c.agents?.length ? <div className="flex flex-wrap gap-1">{c.agents.map((a: any) => <Badge key={a.id}>{a.name}</Badge>)}</div> : <span className="text-[12px] text-muted">Chưa gán</span>) },
    { key: 'sync', header: 'Đồng bộ cuối', hideOnMobile: true, cell: (c) => (c.last_synced_at ? formatRelative(c.last_synced_at) : <span className="text-[12px] text-muted">Chưa đồng bộ</span>) },
    { key: 'status', header: 'Trạng thái', cell: (c) => <div className="flex flex-col items-start gap-1"><StatusBadge kind="channel" status={c.status} /><ConnectionBadge status={c.connection_status} /></div> },
  ];

  return (
    <div>
      <PageHeader
        title="Kênh"
        code="S03"
        description="Đích xuất bản TikTok và Facebook theo từng thương hiệu."
        actions={<Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny('brands.manage')} onClick={() => set({ create: '1' })}>Thêm kênh</Button>}
      />
      <Card>
        <div className="border-b border-line p-4">
          <FilterBar>
            <form className="relative" onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }); }}>
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
              <Input aria-label="Tìm kênh" placeholder="Tìm tên hoặc định danh…" value={search} onChange={(e) => setSearch(e.target.value)} className="w-60 pl-9" />
            </form>
            <Select aria-label="Thương hiệu" className="w-auto" value={f.brand_id} placeholder="Tất cả thương hiệu" options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} onChange={(e) => set({ brand_id: e.target.value })} />
            <Select aria-label="Nền tảng" className="w-auto" value={f.platform} placeholder="Mọi nền tảng" options={[{ value: 'tiktok', label: 'TikTok' }, { value: 'facebook', label: 'Facebook' }]} onChange={(e) => set({ platform: e.target.value })} />
            <Select aria-label="Trạng thái" className="w-auto" value={f.status} placeholder="Đang dùng" options={[{ value: 'active', label: 'Hoạt động' }, { value: 'disconnected', label: 'Mất kết nối' }, { value: 'archived', label: 'Lưu trữ' }, { value: 'all', label: 'Tất cả' }]} onChange={(e) => set({ status: e.target.value })} />
          </FilterBar>
        </div>
        <DataTable
          columns={columns}
          rows={rows}
          loading={list.isPending}
          error={list.error}
          onRetry={() => list.refetch()}
          onRowClick={(c) => nav(keep(`/channels/${c.id}`))}
          mobileTitle={(c) => c.name}
          empty={<EmptyState title="Chưa có kênh phù hợp" description="Đổi bộ lọc hoặc thêm kênh mới." />}
          footer={<LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={rows?.length} />}
        />
      </Card>
      <CreateChannelModal open={f.create === '1'} brands={brands.data ?? []} defaultBrand={f.brand_id} onClose={() => set({ create: '' })} onCreated={(id) => nav(keep(`/channels/${id}`))} />
    </div>
  );
}

function CreateChannelModal({ open, onClose, onCreated, brands, defaultBrand }: { open: boolean; onClose: () => void; onCreated: (id: string) => void; brands: any[]; defaultBrand: string }) {
  const empty = { brand_id: defaultBrand, platform: 'tiktok', name: '', handle: '', external_id: '', language: 'vi', timezone: 'Asia/Ho_Chi_Minh', audience: '', goal: '' };
  const [form, setForm] = useState(empty);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  useEffect(() => {
    if (open) setForm((f) => ({ ...f, brand_id: f.brand_id || defaultBrand }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultBrand]);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const t = (s: string) => (s.trim() ? s.trim() : null);
      const ch = await api.post('/channels', { ...form, handle: t(form.handle), external_id: t(form.external_id), audience: t(form.audience), goal: t(form.goal) });
      toast({ tone: 'success', title: 'Đã thêm kênh', body: ch.name });
      qc.invalidateQueries({ queryKey: ['channels'] });
      qc.invalidateQueries({ queryKey: ['shell', 'channels'] });
      qc.invalidateQueries({ queryKey: ['brand'] });
      setForm(empty);
      onCreated(ch.id);
    } catch (e) {
      setErr(e as ApiError);
      toast({ tone: 'error', title: 'Chưa thêm được kênh', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title="Thêm kênh"
      footer={<><Button onClick={onClose} disabled={busy}>Huỷ</Button><Button variant="primary" onClick={submit} loading={busy}>Thêm kênh</Button></>}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Thương hiệu" required htmlFor="c-brand" error={fieldError(err, 'brand_id')}>
          <Select id="c-brand" value={form.brand_id} placeholder="Chọn thương hiệu" options={brands.filter((b) => b.status !== 'archived').map((b) => ({ value: b.id, label: b.name }))} onChange={set('brand_id')} />
        </Field>
        <Field label="Nền tảng" required htmlFor="c-platform" error={fieldError(err, 'platform')}>
          <Select id="c-platform" value={form.platform} options={[{ value: 'tiktok', label: 'TikTok' }, { value: 'facebook', label: 'Facebook' }]} onChange={set('platform')} />
        </Field>
        <Field label="Tên kênh" required htmlFor="c-name" error={fieldError(err, 'name')} className="md:col-span-2">
          <Input id="c-name" value={form.name} onChange={set('name')} maxLength={100} />
        </Field>
        <Field label="Định danh hiển thị" htmlFor="c-handle" hint="@tên hoặc tên trang">
          <Input id="c-handle" value={form.handle} onChange={set('handle')} />
        </Field>
        <Field label="ID tài khoản trên nền tảng" htmlFor="c-ext" hint="Nhập tay sẽ gắn nhãn thủ công; chỉ adapter mới xác nhận được">
          <Input id="c-ext" value={form.external_id} onChange={set('external_id')} />
        </Field>
        <Field label="Ngôn ngữ" htmlFor="c-lang" error={fieldError(err, 'language')}>
          <Select id="c-lang" value={form.language} options={[{ value: 'vi', label: 'Tiếng Việt' }, { value: 'en', label: 'Tiếng Anh' }]} onChange={set('language')} />
        </Field>
        <Field label="Múi giờ" htmlFor="c-tz" error={fieldError(err, 'timezone')}>
          <Select id="c-tz" value={form.timezone} options={TIMEZONES.map((t) => ({ value: t, label: t }))} onChange={set('timezone')} />
        </Field>
        <Field label="Khách hàng mục tiêu" htmlFor="c-aud" className="md:col-span-2">
          <Input id="c-aud" value={form.audience} onChange={set('audience')} />
        </Field>
        <Field label="Mục tiêu kênh" htmlFor="c-goal" className="md:col-span-2">
          <Input id="c-goal" value={form.goal} onChange={set('goal')} />
        </Field>
      </div>
      <p className="mt-3 text-[12px] text-muted">Kênh mới chưa có kết nối đăng trực tiếp; vẫn dùng được xuất gói thủ công. Kết nối trong Cài đặt.</p>
    </Modal>
  );
}
