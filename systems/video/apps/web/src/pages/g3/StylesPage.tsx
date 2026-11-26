import { AGENT_TYPE_LABELS } from '@tva/contracts';
import { Badge, Button, Card, EmptyState, ErrorState, Field, FilterBar, Input, LoadingState, LoadMore, Modal, PageHeader, Select, StatusBadge, Textarea, useToast } from '@tva/ui';
import { Palette, Plus, Search, User2, Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { qs, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { KLink } from './_shared';

const TYPES = Object.entries(AGENT_TYPE_LABELS).map(([value, label]) => ({ value, label }));

function Swatches({ colors }: { colors?: string[] }) {
  const c = colors?.length ? colors : ['#E2E8F0'];
  return (
    <div className="flex h-24 overflow-hidden rounded-t-card" aria-hidden>
      {c.slice(0, 4).map((x, i) => <div key={i} className="flex-1" style={{ background: x }} />)}
    </div>
  );
}

function CreateStyleModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState('talking_head');
  const [brand, setBrand] = useState('');
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [fe, setFe] = useState<Record<string, string>>({});
  const brands = useApi<any[]>(['brands-options'], open ? '/brands?limit=100' : null);
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const toast = useToast();
  const submit = async () => {
    if (busy) return;
    if (name.trim().length < 2) { setFe({ name: 'Tên 2 đến 100 ký tự' }); return; }
    setBusy(true);
    try {
      const r = await api.post<any>('/styles', { name: name.trim(), video_type: type, brand_id: brand || null, description: desc || undefined });
      toast({ tone: 'success', title: 'Đã tạo phong cách, bản nháp v1.0' });
      onClose();
      nav(keep(`/styles/${r.id}?v=${r.version_id}`));
    } catch (e) {
      if (e instanceof ApiError && e.field_errors) setFe(e.field_errors);
      toast({ tone: 'error', title: 'Chưa tạo được phong cách', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Tạo phong cách video" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy} onClick={submit}>Tạo bản nháp</Button></>}>
      <div className="grid gap-4">
        <Field label="Tên phong cách" required htmlFor="st-name" error={fe.name}><Input id="st-name" value={name} invalid={!!fe.name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus /></Field>
        <Field label="Loại video" htmlFor="st-type"><Select id="st-type" value={type} onChange={(e) => setType(e.target.value)} options={TYPES} /></Field>
        <Field label="Thương hiệu (tuỳ chọn)" htmlFor="st-brand"><Select id="st-brand" value={brand} placeholder="Dùng chung" onChange={(e) => setBrand(e.target.value)} options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} /></Field>
        <Field label="Mô tả" htmlFor="st-desc"><Textarea id="st-desc" value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <p className="text-[12px] text-muted">Bản nháp khởi tạo từ cấu hình mặc định hệ thống; ảnh tham chiếu chỉ để mô tả phong cách, không tự gán quyền dùng hình, nhạc, khuôn mặt hay logo của nguồn.</p>
      </div>
    </Modal>
  );
}

export default function StylesPage() {
  const [f, set] = useUrlState({ q: '', video_type: '' });
  const [search, setSearch] = useState(f.q);
  const [open, setOpen] = useState(false);
  const deny = useDenyReason();
  const list = useApiList<any>(['styles', f.q, f.video_type], `/styles${qs({ q: f.q, video_type: f.video_type, limit: 24 })}`);
  const rows = flatPages(list.data);
  return (
    <div>
      <PageHeader
        title="Phong cách video"
        code="S11"
        description="Thư viện quy chuẩn nội dung và thể hiện; phiên bản hoá độc lập, kế thừa hệ thống → thương hiệu → kênh → agent → nhiệm vụ."
        actions={<Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny('drafts.create')} onClick={() => setOpen(true)}>Tạo phong cách</Button>}
      />
      <Card className="mb-5 p-4">
        <FilterBar>
          <form className="relative w-full sm:w-72" onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }); }}>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => set({ q: search.trim() })} placeholder="Tìm phong cách…" aria-label="Tìm phong cách" className="h-10 w-full rounded-input border border-line pr-3 pl-9 text-sm focus:border-primary focus:outline-none" />
          </form>
          <Select aria-label="Loại video" className="w-auto" value={f.video_type} placeholder="Tất cả loại video" onChange={(e) => set({ video_type: e.target.value })} options={TYPES} />
        </FilterBar>
      </Card>
      {list.isPending ? (
        <LoadingState />
      ) : list.error && !rows ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !rows?.length ? (
        <Card><EmptyState icon={<Palette className="size-6" />} title={f.q || f.video_type ? 'Không có phong cách khớp bộ lọc' : 'Chưa có phong cách nào'} description="Tạo agent mới có thể dùng phong cách đã có mà không cần viết thêm giao diện." /></Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {rows.map((s) => {
              const cfg = s.released_config ?? {};
              return (
                <KLink key={s.id} to={`/styles/${s.id}`} className="group block rounded-card border border-line bg-surface transition-shadow hover:shadow-md focus-visible:outline-2 focus-visible:outline-primary">
                  <Swatches colors={cfg.visual?.palette} />
                  <div className="space-y-2 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-ink group-hover:text-primary">{s.name}</p>
                      {s.is_demo && <Badge tone="muted">Demo</Badge>}
                    </div>
                    <p className="line-clamp-2 text-[13px] text-muted">{s.description ?? 'Chưa có mô tả'}</p>
                    <div className="flex flex-wrap gap-1.5 text-[12px]">
                      {s.video_type && <Badge tone="info">{AGENT_TYPE_LABELS[s.video_type] ?? s.video_type}</Badge>}
                      {s.brand_name && <Badge tone="neutral">{s.brand_name}</Badge>}
                    </div>
                    <dl className="grid grid-cols-2 gap-1 text-[12px] text-muted">
                      <dt>Bản phát hành</dt><dd className="text-right text-ink">{s.released_label ? `v${s.released_label}` : 'Chưa có'}</dd>
                      <dt>Bản mới nhất</dt><dd className="text-right"><StatusBadge kind="version" status={s.latest_status} /> v{s.latest_label}</dd>
                      <dt>Nhịp dựng</dt><dd className="text-right text-ink">{cfg.editing?.cut_pace_s ? `${cfg.editing.cut_pace_s} giây/cắt` : '-'}</dd>
                      <dt>Font chữ</dt><dd className="text-right text-ink">{cfg.text?.font ?? '-'}</dd>
                    </dl>
                    <div className="flex items-center justify-between border-t border-line pt-2 text-[12px] text-muted">
                      <span className="flex items-center gap-1"><User2 className="size-3.5" />{s.character_name ?? 'Chưa gắn nhân vật'}</span>
                      <span className="flex items-center gap-1"><Users className="size-3.5" />{s.agent_count} agent dùng</span>
                    </div>
                  </div>
                </KLink>
              );
            })}
          </div>
          <Card className="mt-4"><LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={rows.length} /></Card>
        </>
      )}
      <CreateStyleModal open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
