import { PLATFORM_LABELS } from '@tva/contracts';
import {
  Badge, Button, Card, CardHeader, DataTable, DemoBadge, ErrorState, Field, formatDateTime, formatNumber, formatRelative, Input, KeyValue, LoadingState, PageHeader, PlatformBadge, Select, StatusBadge, useToast, type Column,
} from '@tva/ui';
import { ExternalLink, Pause, Play, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, errorText, useApi } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { ConfidenceBadge, scheduleOptions, SourceStatus, Thumb } from './components';

export default function CompetitorDetailPage() {
  const { id } = useParams();
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const toast = useToast();
  const deny = useDenyReason()('production.run');
  const q = useApi<any>(['g2', 'competitor', id], `/radar/competitors/${id}`, {
    refetchInterval: (d: any) => (d?.collections?.some((j: any) => ['queued', 'running'].includes(j.status)) ? 3000 : false),
  });
  const c = q.data;
  const [form, setForm] = useState({ name: '', niche: '', group_name: '', tags: '', schedule: 'daily' });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const [newRef, setNewRef] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useUnsavedChanges(dirty);
  useEffect(() => {
    if (c && !dirty) setForm({ name: c.name ?? '', niche: c.niche ?? '', group_name: c.group_name ?? '', tags: (c.tags ?? []).join(', '), schedule: c.schedule });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c?.revision]);

  if (q.isPending) return <LoadingState />;
  if (q.isError || !c) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  const upd = (k: keyof typeof form, v: string) => {
    setForm({ ...form, [k]: v });
    setDirty(true);
  };
  const save = async (extra: Record<string, unknown> = {}) => {
    if (saving) return;
    setSaving(true);
    setErr(null);
    try {
      await api.patch(`/radar/competitors/${id}`, {
        expected_revision: c.revision,
        name: form.name || null,
        niche: form.niche || null,
        group_name: form.group_name || null,
        tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean),
        schedule: form.schedule,
        ...extra,
      });
      setDirty(false);
      toast({ tone: 'success', title: 'Đã lưu thay đổi' });
      q.refetch();
    } catch (e) {
      setErr(e as ApiError);
      if ((e as ApiError).status === 409) toast({ tone: 'warning', title: 'Bản ghi đã đổi', body: 'Người khác vừa sửa; tải lại để xem bản mới trước khi lưu.' });
    } finally {
      setSaving(false);
    }
  };
  const collect = async () => {
    setBusy('collect');
    try {
      const r = await api.post(`/radar/competitors/${id}/collect`);
      toast({ tone: 'info', title: r.deduped ? 'Đang có tác vụ thu thập chạy' : 'Đã tạo tác vụ thu thập', body: `Mã tác vụ ${String(r.job_id).slice(0, 8)}` });
      q.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Không thu thập được', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const addRef = async () => {
    setBusy('ref');
    try {
      const r = await api.post('/radar/references', { url: newRef, competitor_id: id, platform: c.platform });
      setNewRef('');
      nav(keep(`/radar/references/${r.id}`));
    } catch (e) {
      toast({ tone: 'error', title: 'Không thêm được video', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  const cols: Column<any>[] = [
    {
      key: 'title',
      header: 'Video',
      cell: (r) => (
        <div className="flex min-w-[220px] items-center gap-3">
          <Thumb title={r.title} platform={r.platform} duration={r.duration_s} url={r.thumbnail_url} className="h-11 w-16" />
          <div className="min-w-0">
            <p className="line-clamp-2 font-medium">{r.title ?? r.url}</p>
            <p className="text-[12px] text-muted">{r.published_at ? `Đăng ${formatRelative(r.published_at)}` : 'Chưa rõ ngày đăng'}</p>
          </div>
        </div>
      ),
    },
    { key: 'views', header: 'Lượt xem gần nhất', align: 'right', cell: (r) => (r.latest_snapshot?.error_code ? <Badge tone="warning">{r.latest_snapshot.error_code}</Badge> : formatNumber(r.latest_snapshot?.metrics?.views ?? null)) },
    { key: 'vel', header: 'Tốc độ (lượt/giờ)', align: 'right', cell: (r) => (r.velocity != null ? formatNumber(Math.round(r.velocity)) : <span className="text-[12px] text-muted">Chưa tính được</span>) },
    { key: 'conf', header: 'Độ tin cậy', cell: (r) => <span title={r.observation?.reason}><ConfidenceBadge level={r.observation?.level} /></span> },
    { key: 'avail', header: 'Trạng thái video', cell: (r) => <Badge tone={r.availability === 'available' ? 'success' : 'warning'}>{{ available: 'Công khai', private: 'Riêng tư', deleted: 'Đã xoá', unsupported: 'Không hỗ trợ' }[r.availability as string] ?? r.availability}</Badge> },
  ];

  return (
    <div>
      <PageHeader
        title={c.name ?? c.handle ?? c.url}
        code="S04"
        description={<span className="flex flex-wrap items-center gap-2"><PlatformBadge platform={c.platform} /> {c.url} {c.is_demo && <DemoBadge />}</span>}
        crumbs={[{ label: 'Radar thị trường', to: '/radar' }, { label: 'Chi tiết đối thủ' }]}
        renderLink={(to, ch) => <Link to={keep(to)} className="hover:text-primary">{ch}</Link>}
        actions={
          <>
            <a href={c.url} target="_blank" rel="noreferrer noopener"><Button icon={<ExternalLink className="size-4" />}>Mở nguồn</Button></a>
            <Button icon={c.status === 'paused' ? <Play className="size-4" /> : <Pause className="size-4" />} disabledReason={deny} loading={saving} onClick={() => save({ status: c.status === 'paused' ? 'active' : 'paused' })}>
              {c.status === 'paused' ? 'Tiếp tục theo dõi' : 'Tạm dừng theo dõi'}
            </Button>
            <Button variant="primary" icon={<RefreshCw className="size-4" />} loading={busy === 'collect'} disabledReason={deny ?? (c.status === 'paused' ? 'Đang tạm dừng theo dõi' : null)} onClick={collect}>Thu thập ngay</Button>
          </>
        }
      />
      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader title={`Video tham chiếu (${c.references.length})`} subtitle="Chỉ số lấy từ snapshot; tốc độ chỉ tính khi có hai mốc hợp lệ cùng nguồn cách nhau ít nhất 30 phút" />
            <div className="flex flex-wrap gap-2 px-5 pb-3">
              <Input aria-label="URL video" className="min-w-[240px] flex-1" placeholder="Dán URL video để lưu tham chiếu thủ công" value={newRef} onChange={(e) => setNewRef(e.target.value)} />
              <Button icon={<Plus className="size-4" />} loading={busy === 'ref'} disabledReason={deny ?? (newRef.trim().length > 5 ? null : 'Nhập URL video')} onClick={addRef}>Thêm video</Button>
            </div>
            <DataTable columns={cols} rows={c.references} onRowClick={(r) => nav(keep(`/radar/references/${r.id}`))} empty={<p className="px-5 pb-5 text-[13px] text-muted">Chưa có video nào. Thu thập cần kết nối nguồn; có thể thêm video thủ công.</p>} />
          </Card>
          <Card>
            <CardHeader title="Lịch sử thu thập" subtitle="Lần lỗi không ghi đè snapshot tốt trước đó" />
            <ul className="divide-y divide-line px-5 pb-3 text-[13px]">
              {!c.collections.length && <li className="py-3 text-muted">Chưa có lần thu thập nào.</li>}
              {c.collections.map((j: any) => (
                <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span>{formatDateTime(j.created_at)} · {j.trigger === 'schedule' ? 'theo lịch' : 'thủ công'}</span>
                  <span className="flex items-center gap-2">
                    <StatusBadge kind="run" status={j.status === 'succeeded' ? (j.result?.ok ? 'succeeded' : 'failed') : j.status === 'running' ? 'running' : j.status === 'queued' ? 'queued' : 'failed'} />
                    {j.result && <span className="text-muted">{j.result.ok ? `${j.result.collected} snapshot${j.result.mock ? ' (mô phỏng)' : ''}` : j.result.message}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <aside className="space-y-5">
          <Card>
            <CardHeader title="Trạng thái nguồn" />
            <div className="px-5 pb-4">
              <KeyValue items={[
                { label: 'Theo dõi', value: <StatusBadge kind="competitor" status={c.status} /> },
                { label: 'Nguồn', value: <SourceStatus status={c.source_status} error={c.last_error} /> },
                { label: 'Thu thập cuối', value: c.last_collected_at ? formatDateTime(c.last_collected_at) : 'Chưa thu thập' },
                { label: 'Định danh xác thực', value: c.external_id ?? 'Chưa xác thực bởi adapter' },
                { label: 'Lỗi gần nhất', value: c.last_error ?? 'Không có' },
                { label: 'Nền tảng', value: PLATFORM_LABELS[c.platform] },
              ]} />
            </div>
          </Card>
          <Card>
            <CardHeader title="Thiết lập theo dõi" />
            <form className="grid gap-3 px-5 pb-5" onSubmit={(e) => { e.preventDefault(); save(); }}>
              <Field label="Tên hiển thị" error={err?.field_errors?.name}><Input value={form.name} onChange={(e) => upd('name', e.target.value)} /></Field>
              <Field label="Ngách" error={err?.field_errors?.niche}><Input value={form.niche} onChange={(e) => upd('niche', e.target.value)} /></Field>
              <Field label="Nhóm theo dõi"><Input value={form.group_name} onChange={(e) => upd('group_name', e.target.value)} /></Field>
              <Field label="Nhãn" hint="Phân cách bằng dấu phẩy"><Input value={form.tags} onChange={(e) => upd('tags', e.target.value)} /></Field>
              <Field label="Lịch thu thập"><Select value={form.schedule} options={scheduleOptions} onChange={(e) => upd('schedule', e.target.value)} /></Field>
              {err && !err.field_errors && <p role="alert" className="text-[13px] text-danger">{errorText(err)}</p>}
              <Button type="submit" variant="primary" loading={saving} disabledReason={deny ?? (dirty ? null : 'Chưa có thay đổi')}>Lưu thay đổi</Button>
            </form>
          </Card>
        </aside>
      </div>
    </div>
  );
}
