import {
  ActivityLog, Button, Card, CardHeader, ConfirmDialog, DemoBadge, EmptyState, ErrorState, formatDateTime, formatNumber, LoadingState, MobileActionBar, PageHeader, PlatformBadge, StatusBadge, useToast,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, Layers, Plus, Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, errorText, useApi } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { BrandFields, brandToForm, emptyBrand, formToBody, type BrandFormValue } from './BrandForm';
import { BrandAvatar, ConnectionBadge } from './components';

/** Chi tiết thương hiệu: sửa có kiểm tra revision (409 khi người khác đã sửa), lưu trữ, kênh, lịch sử. */
export default function BrandDetailPage() {
  const { id = '' } = useParams();
  const isNew = id === 'new';
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const deny = useDenyReason();
  const q = useApi<any>(['brand', id], isNew ? null : `/brands/${id}`);
  const audit = useApi<any[]>(['audit', 'brand', id], isNew ? null : `/audit?entity_type=brand&entity_id=${id}&limit=20`);
  const [form, setForm] = useState<BrandFormValue>(emptyBrand);
  const [base, setBase] = useState<BrandFormValue>(emptyBrand);
  const [err, setErr] = useState<ApiError | null>(null);
  const [conflict, setConflict] = useState<any | null>(null);
  const [busy, setBusy] = useState<'' | 'draft' | 'active' | 'save'>('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [revOverride, setRevOverride] = useState<number | null>(null);

  useEffect(() => {
    if (q.data && !conflict) {
      const f = brandToForm(q.data);
      setForm(f);
      setBase(f);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data?.revision]);

  const dirty = JSON.stringify(form) !== JSON.stringify(base);
  useUnsavedChanges(dirty && !busy);
  const readOnly = !!deny('brands.manage') || q.data?.status === 'archived';

  const save = async (status?: 'draft' | 'active') => {
    if (busy) return;
    setBusy(status ?? 'save');
    setErr(null);
    try {
      if (isNew) {
        const b = await api.post('/brands', { ...formToBody(form), status: status ?? 'draft' });
        setBase(form);
        qc.invalidateQueries({ queryKey: ['brands'] });
        toast({ tone: 'success', title: 'Đã tạo thương hiệu', body: b.name });
        nav(keep(`/brands/${b.id}`), { replace: true });
      } else {
        const b = await api.patch(`/brands/${id}`, { expected_revision: revOverride ?? q.data.revision, data: { ...formToBody(form), ...(status ? { status } : {}) } });
        setRevOverride(null);
        qc.setQueryData(['brand', id], (old: any) => ({ ...old, ...b }));
        setBase(brandToForm(b));
        setForm(brandToForm(b));
        qc.invalidateQueries({ queryKey: ['brands'] });
        qc.invalidateQueries({ queryKey: ['audit', 'brand', id] });
        toast({ tone: 'success', title: 'Đã lưu thương hiệu', body: 'Cấu hình mới áp dụng cho việc tạo sau; video đã có giữ nguyên.' });
      }
    } catch (e) {
      const ae = e as ApiError;
      if (ae.status === 409) setConflict(ae.details?.current ?? null);
      setErr(ae);
      toast({ tone: 'error', title: ae.status === 409 ? 'Thương hiệu đã được người khác sửa' : 'Chưa lưu được', body: errorText(e) });
    } finally {
      setBusy('');
    }
  };

  const archive = async () => {
    try {
      await api.post(`/brands/${id}/archive`);
      toast({ tone: 'success', title: 'Đã lưu trữ thương hiệu' });
      qc.invalidateQueries({ queryKey: ['brands'] });
      qc.invalidateQueries({ queryKey: ['brand', id] });
      setArchiveOpen(false);
    } catch (e) {
      toast({ tone: 'error', title: 'Không lưu trữ được', body: errorText(e) });
    }
  };

  if (!isNew && q.isPending) return <LoadingState rows={6} />;
  if (!isNew && q.isError) return <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>;
  const b = q.data;

  const actions = (
    <>
      {isNew ? (
        <>
          <Button onClick={() => save('draft')} loading={busy === 'draft'} disabled={!!busy} disabledReason={deny('brands.manage')}>Lưu nháp</Button>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => save('active')} loading={busy === 'active'} disabled={!!busy} disabledReason={deny('brands.manage')}>Tạo thương hiệu</Button>
        </>
      ) : (
        <>
          {b?.status === 'draft' && <Button onClick={() => save('active')} loading={busy === 'active'} disabled={!!busy} disabledReason={readOnly ? 'Không có quyền hoặc đã lưu trữ' : null}>Kích hoạt</Button>}
          <Button variant="primary" icon={<Save className="size-4" />} onClick={() => save()} loading={busy === 'save'} disabledReason={readOnly ? 'Không có quyền hoặc thương hiệu đã lưu trữ' : !dirty ? 'Chưa có thay đổi' : null}>Lưu thay đổi</Button>
        </>
      )}
    </>
  );

  return (
    <div>
      <PageHeader
        title={isNew ? 'Tạo thương hiệu' : b?.name}
        code="S02"
        crumbs={[{ label: 'Thương hiệu', to: keep('/brands') }, { label: isNew ? 'Tạo mới' : b?.name }]}
        renderLink={(to, children) => <Link to={to} className="hover:text-primary">{children}</Link>}
        description={isNew ? 'Hồ sơ thương hiệu: đối tượng, định vị, sản phẩm, giọng văn, chủ đề, CTA và quy tắc nội dung.' : (
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge kind="brand" status={b?.status} />
            {b?.is_demo && <DemoBadge />}
            <span>Cập nhật {formatDateTime(b?.updated_at)} · phiên bản bản ghi {b?.revision}</span>
          </span>
        )}
        actions={<div className="hidden flex-wrap gap-2 md:flex">{actions}</div>}
      />

      {conflict && (
        <Card className="mb-4 border-amber-300 bg-amber-50 p-4 text-[13px]">
          <p className="font-semibold text-warning">Bản trên máy chủ đã thay đổi (revision {conflict.revision}). Nội dung bạn đang nhập vẫn được giữ.</p>
          <div className="mt-2 grid gap-1 md:grid-cols-2">
            {(['name', 'audience', 'voice', 'cta', 'positioning'] as const).map((k) =>
              (conflict[k] ?? '') !== ((formToBody(form) as any)[k] ?? '') ? (
                <p key={k}><b>{k}</b>: máy chủ “{String(conflict[k] ?? '')}” · bạn “{String((formToBody(form) as any)[k] ?? '')}”</p>
              ) : null,
            )}
          </div>
          <div className="mt-3 flex gap-2">
            <Button size="sm" onClick={() => { setConflict(null); setErr(null); setRevOverride(null); q.refetch().then((r) => { if (r.data) { setForm(brandToForm(r.data)); setBase(brandToForm(r.data)); } }); }}>Tải bản máy chủ (bỏ thay đổi của tôi)</Button>
            <Button size="sm" variant="primary" onClick={() => { setRevOverride(conflict.revision); setConflict(null); setErr(null); }}>Giữ nội dung của tôi và lưu đè có chủ đích</Button>
          </div>
        </Card>
      )}

      <div className="grid gap-5 xl:grid-cols-3">
        <Card className="p-5 xl:col-span-2">
          <BrandFields value={form} onChange={setForm} error={err} disabled={!!busy || (!isNew && readOnly)} />
          {!isNew && b?.status === 'archived' && <p className="mt-3 text-[13px] text-muted">Thương hiệu đã lưu trữ: chỉ xem, không sửa.</p>}
        </Card>
        {!isNew && (
          <div className="space-y-5">
            <Card>
              <CardHeader title="Kênh" icon={<Layers className="size-4" />} actions={<Button size="sm" icon={<Plus className="size-4" />} disabledReason={readOnly ? 'Không có quyền hoặc đã lưu trữ' : null} onClick={() => nav(keep(`/channels?create=1&brand_id=${id}`))}>Thêm kênh</Button>} />
              {b?.channels?.length ? (
                <ul className="divide-y divide-line px-5 pb-3">
                  {b.channels.map((c: any) => (
                    <li key={c.id} className="flex items-center gap-3 py-2.5">
                      <BrandAvatar name={c.name} size={32} />
                      <div className="min-w-0 flex-1">
                        <Link to={keep(`/channels/${c.id}`)} className="block truncate font-medium hover:text-primary">{c.name}</Link>
                        <p className="flex items-center gap-2 text-[12px] text-muted"><PlatformBadge platform={c.platform} /> {c.followers == null ? 'Chưa có dữ liệu người theo dõi' : `${formatNumber(Number(c.followers))} người theo dõi`}</p>
                      </div>
                      <ConnectionBadge status={c.connection_status} />
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="Chưa có kênh" />
              )}
            </Card>
            <Card>
              <CardHeader title="Lịch sử thay đổi" />
              <div className="px-5 pb-5">
                <ActivityLog items={audit.data?.map((a) => ({ ...a, summary: AUDIT_TEXT[a.action] ?? a.action }))} empty={<p className="text-[13px] text-muted">{audit.error ? 'Vai trò của bạn không xem được lịch sử này.' : 'Chưa có thay đổi.'}</p>} />
              </div>
            </Card>
            {b?.status !== 'archived' && (
              <Button variant="danger" className="w-full" icon={<Archive className="size-4" />} disabledReason={deny('brands.manage')} onClick={() => setArchiveOpen(true)}>Lưu trữ thương hiệu</Button>
            )}
          </div>
        )}
      </div>

      <MobileActionBar>{actions}</MobileActionBar>
      <ConfirmDialog open={archiveOpen} onClose={() => setArchiveOpen(false)} onConfirm={archive} tone="danger" title="Lưu trữ thương hiệu?" confirmLabel="Lưu trữ" description="Thương hiệu lưu trữ không xoá lịch sử; chỉ lưu trữ được khi không còn kênh đang dùng." />
    </div>
  );
}

const AUDIT_TEXT: Record<string, string> = {
  'brand.create': 'tạo thương hiệu',
  'brand.update': 'cập nhật thương hiệu',
  'brand.archive': 'lưu trữ thương hiệu',
};
