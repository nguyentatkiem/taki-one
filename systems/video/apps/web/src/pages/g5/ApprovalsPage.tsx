import type { ApprovalListItem } from '@tva/contracts';
import {
  Badge, Button, ConfirmDialog, DataTable, DemoBadge, Drawer, FilterBar, Field, Input, KeyValue, LoadMore, PageHeader, PlatformBadge, Select, StatusBadge, cx, formatDateTime, useToast, type Column,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarCheck2, CheckCircle2, Clock, ExternalLink, Pencil, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorText, flatPages, useApi, useApiList } from '../../lib/api';
import { qs, useGlobalFilters, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { GATE_TEXT, GateBadge, QaBadge, waitText, type PubChannel } from './common';

function Thumb({ url, title }: { url: string | null; title: string }) {
  return url ? (
    <img src={url} alt="" className="h-14 w-10 shrink-0 rounded-md bg-slate-200 object-cover" />
  ) : (
    <div className="flex h-14 w-10 shrink-0 items-center justify-center rounded-md bg-gradient-to-b from-slate-700 to-slate-900 text-[10px] font-bold text-white" aria-hidden title={title}>
      9:16
    </div>
  );
}

function CountCard({ icon, value, label, tone, active, onClick }: { icon: React.ReactNode; value: number | null | undefined; label: string; tone: 'info' | 'warning' | 'danger'; active: boolean; onClick: () => void }) {
  const ring = tone === 'info' ? 'border-blue-300 bg-blue-50/60' : tone === 'warning' ? 'border-amber-300 bg-amber-50/60' : 'border-red-300 bg-red-50/60';
  const iconBg = tone === 'info' ? 'bg-blue-100 text-primary' : tone === 'warning' ? 'bg-amber-100 text-warning' : 'bg-red-100 text-danger';
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className={cx('flex items-center gap-4 rounded-card border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary', active ? ring : 'border-line bg-surface hover:bg-slate-50')}>
      <span className={cx('flex size-12 items-center justify-center rounded-full', iconBg)}>{icon}</span>
      <span>
        <span className="block text-2xl font-bold text-ink">{value ?? '-'}</span>
        <span className="text-[14px] text-muted">{label}</span>
      </span>
    </button>
  );
}

export default function ApprovalsPage() {
  const g = useGlobalFilters();
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const deny = useDenyReason();
  const [f, set] = useUrlState({ decision: 'pending', gate: '', reviewer: '', chan: '', q: '', overdue: '', sort: 'oldest' });
  const [search, setSearch] = useState(f.q);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [quick, setQuick] = useState<ApprovalListItem | null>(null);
  const [bulk, setBulk] = useState<null | 'approved' | 'changes_requested'>(null);
  const [busy, setBusy] = useState(false);

  const path = `/approvals${qs({
    decision: f.decision, gate: f.gate, reviewer_id: f.reviewer, channel_id: f.chan || g.channel, brand_id: g.brand, q: f.q, overdue: f.overdue, sort: f.sort, limit: 25,
  })}`;
  const list = useApiList<ApprovalListItem>(['g5', 'approvals', path], path, { refetchInterval: 30_000 });
  const rows = flatPages(list.data);
  const counts = list.data?.pages[0]?.meta?.counts as { pending: number; overdue: number; changes_requested: number } | undefined;
  const reviewers = useApi<{ id: string; name: string }[]>(['g5', 'reviewers'], '/approvals/reviewers');
  const channels = useApi<PubChannel[]>(['g5', 'pub-channels'], '/publications/channels');
  const reviewDeny = deny('content.review');

  const selectedRows = useMemo(() => (rows ?? []).filter((r) => selected.has(r.id)), [rows, selected]);

  const runBulk = async (decision: 'approved' | 'changes_requested', reason?: string) => {
    const pending = selectedRows.filter((r) => r.decision === 'pending');
    const skipped = selectedRows.length - pending.length;
    if (!pending.length) {
      toast({ tone: 'warning', title: 'Không có mục nào đang chờ duyệt trong lựa chọn' });
      setBulk(null);
      return;
    }
    setBusy(true);
    try {
      const r = await api.post('/approvals/bulk-decide', { decision, reason: reason ?? null, items: pending.map((x) => ({ approval_id: x.id, payload_hash: x.payload_hash })) });
      const fail = r.failure_count + skipped;
      toast({
        tone: fail ? 'warning' : 'success',
        title: `${decision === 'approved' ? 'Duyệt' : 'Yêu cầu sửa'}: ${r.success_count} thành công, ${fail} thất bại`,
        body: [...r.failed.map((x: any) => x.message), skipped ? `${skipped} mục không ở trạng thái chờ duyệt` : ''].filter(Boolean).slice(0, 3).join('; ') || undefined,
      });
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ['g5'] });
    } catch (e) {
      toast({ tone: 'error', title: 'Thao tác hàng loạt lỗi', body: errorText(e) });
    } finally {
      setBusy(false);
      setBulk(null);
    }
  };

  const columns: Column<ApprovalListItem>[] = [
    {
      key: 'video',
      header: 'Video / Tiêu đề',
      cell: (r) => (
        <div className="flex min-w-0 items-center gap-3">
          <Thumb url={r.video?.thumbnail_url ?? null} title={r.video?.title ?? ''} />
          <div className="min-w-0">
            <p className="line-clamp-2 font-medium text-ink">{r.video?.title ?? 'Không còn video'}</p>
            <p className="flex items-center gap-1.5 text-[12px] text-muted">{r.video?.code}{r.is_demo && <DemoBadge />}</p>
          </div>
        </div>
      ),
    },
    { key: 'gate', header: 'Cổng duyệt', cell: (r) => <GateBadge gate={r.gate} /> },
    { key: 'version', header: 'Phiên bản', cell: (r) => (r.version ? <span className="rounded-md border border-line px-2 py-0.5 text-[12px] font-semibold">v{r.version.version_number}</span> : '-') },
    { key: 'channel', header: 'Kênh', hideOnMobile: true, cell: (r) => (r.channel ? <span className="flex items-center gap-1.5"><PlatformBadge platform={r.channel.platform} /><span className="truncate text-[13px]">{r.channel.name}</span></span> : '-') },
    { key: 'reviewer', header: 'Người duyệt', cell: (r) => <span className="text-[13px]">{r.decided_by?.name ?? r.reviewer?.name ?? <span className="text-muted">Chưa giao</span>}</span> },
    {
      key: 'wait',
      header: 'Thời gian chờ',
      cell: (r) => (
        <span className={cx('text-[13px]', r.overdue && 'font-semibold text-danger')} title={r.due_at ? `Hạn duyệt ${formatDateTime(r.due_at)}` : undefined}>
          {waitText(r.wait_ms)}
          {r.overdue && <span className="ml-1 text-[11px]">(quá hạn)</span>}
        </span>
      ),
    },
    { key: 'qa', header: 'Trạng thái QA', cell: (r) => <QaBadge qa={r.version?.qa} /> },
    ...(f.decision !== 'pending' ? [{ key: 'decision', header: 'Quyết định', cell: (r: ApprovalListItem) => <StatusBadge kind="approval" status={r.decision} /> }] : []),
    {
      key: 'open',
      header: '',
      align: 'right',
      cell: (r) => (
        <Link to={keep(`/approvals/${r.id}`)} onClick={(e) => e.stopPropagation()} className="text-[13px] font-medium text-primary hover:underline">
          Mở
        </Link>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Hàng đợi duyệt"
        code="S18"
        description="Duyệt ý tưởng, video và bản đăng trước khi xuất bản. Quản lý phiên bản, người duyệt và trạng thái QA."
        crumbs={[{ label: 'Duyệt & lịch đăng' }, { label: 'Hàng đợi duyệt' }]}
        actions={
          <Link to={keep('/calendar')}>
            <Button icon={<CalendarCheck2 className="size-4" />}>Lịch đăng</Button>
          </Link>
        }
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <CountCard icon={<Clock className="size-6" />} value={counts?.pending} label="Chờ duyệt" tone="info" active={f.decision === 'pending' && !f.overdue} onClick={() => set({ decision: 'pending', overdue: '' })} />
        <CountCard icon={<Pencil className="size-6" />} value={counts?.changes_requested} label="Cần sửa" tone="warning" active={f.decision === 'changes_requested'} onClick={() => set({ decision: 'changes_requested', overdue: '' })} />
        <CountCard icon={<AlertTriangle className="size-6" />} value={counts?.overdue} label="Quá hạn" tone="danger" active={f.overdue === '1'} onClick={() => set({ decision: 'pending', overdue: '1' })} />
      </div>

      <div className="rounded-card border border-line bg-surface">
        <div className="border-b border-line p-4">
          <FilterBar>
            <Field label="Cổng duyệt" htmlFor="f-gate" className="w-full sm:w-44">
              <Select id="f-gate" value={f.gate} placeholder="Tất cả" options={Object.entries(GATE_TEXT).map(([value, label]) => ({ value, label }))} onChange={(e) => set({ gate: e.target.value })} />
            </Field>
            <Field label="Người duyệt" htmlFor="f-reviewer" className="w-full sm:w-48">
              <Select id="f-reviewer" value={f.reviewer} placeholder="Tất cả" options={(reviewers.data ?? []).map((u) => ({ value: u.id, label: u.name }))} onChange={(e) => set({ reviewer: e.target.value })} />
            </Field>
            <Field label="Kênh đăng" htmlFor="f-chan" className="w-full sm:w-52">
              <Select id="f-chan" value={f.chan} placeholder={g.channel ? 'Theo bộ lọc chung' : 'Tất cả'} options={(channels.data ?? []).map((c) => ({ value: c.id, label: c.name }))} onChange={(e) => set({ chan: e.target.value })} />
            </Field>
            <Field label="Trạng thái" htmlFor="f-decision" className="w-full sm:w-40">
              <Select id="f-decision" value={f.decision} options={[
                { value: 'pending', label: 'Chờ duyệt' }, { value: 'changes_requested', label: 'Cần sửa' }, { value: 'approved', label: 'Đã duyệt' },
                { value: 'rejected', label: 'Từ chối' }, { value: 'invalidated', label: 'Mất hiệu lực' }, { value: 'all', label: 'Tất cả' },
              ]} onChange={(e) => set({ decision: e.target.value, overdue: '' })} />
            </Field>
            <form className="w-full flex-1 sm:min-w-[220px]" onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }); }}>
              <Field label="Tìm" htmlFor="f-q">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
                  <Input id="f-q" className="pl-9" value={search} placeholder="Tìm theo tiêu đề, mã video…" onChange={(e) => setSearch(e.target.value)} onBlur={() => set({ q: search.trim() })} />
                </div>
              </Field>
            </form>
          </FilterBar>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <span className="text-[13px] text-muted">{selected.size ? `Đã chọn ${selected.size} mục` : 'Chọn mục để thao tác hàng loạt'}</span>
          <Button size="sm" variant="primary" icon={<CheckCircle2 className="size-4" />} disabledReason={reviewDeny ?? (selected.size ? null : 'Chọn ít nhất một mục')} onClick={() => setBulk('approved')}>
            Duyệt hàng loạt ({selected.size})
          </Button>
          <Button size="sm" icon={<Pencil className="size-4" />} disabledReason={reviewDeny ?? (selected.size ? null : 'Chọn ít nhất một mục')} onClick={() => setBulk('changes_requested')}>
            Yêu cầu sửa ({selected.size})
          </Button>
          <div className="ml-auto flex items-center gap-2 text-[13px] text-muted">
            <label htmlFor="f-sort">Sắp xếp</label>
            <Select id="f-sort" className="h-8 w-auto" value={f.sort} options={[{ value: 'oldest', label: 'Chờ lâu nhất trước' }, { value: 'newest', label: 'Mới nhất trước' }]} onChange={(e) => set({ sort: e.target.value })} />
          </div>
        </div>

        <DataTable
          columns={columns}
          rows={rows}
          loading={list.isPending}
          error={list.error}
          onRetry={() => list.refetch()}
          selectable
          selected={selected}
          onSelectedChange={setSelected}
          onRowClick={(r) => setQuick(r)}
          rowClassName={(r) => (quick?.id === r.id ? 'bg-blue-50/50' : undefined)}
          mobileTitle={(r) => r.video?.title}
          empty={
            <div className="px-6 py-12 text-center">
              <p className="font-semibold">{f.decision === 'pending' ? 'Không có yêu cầu nào đang chờ duyệt' : 'Không có mục phù hợp bộ lọc'}</p>
              <p className="mt-1 text-[13px] text-muted">Video chỉ vào hàng đợi khi qua kiểm tra chất lượng và không còn lỗi chặn.</p>
            </div>
          }
          footer={<LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={rows?.length} />}
        />
      </div>

      <Drawer
        open={!!quick}
        onClose={() => setQuick(null)}
        title="Xem nhanh"
        footer={quick && <Button variant="primary" className="w-full" icon={<ExternalLink className="size-4" />} onClick={() => nav(keep(`/approvals/${quick.id}`))}>Mở phòng duyệt</Button>}
      >
        {quick && (
          <div className="space-y-4">
            <div className="mx-auto flex aspect-[9/16] max-h-[320px] items-center justify-center overflow-hidden rounded-card bg-slate-900 text-[13px] text-slate-300">
              {quick.video?.thumbnail_url ? <img src={quick.video.thumbnail_url} alt="" className="size-full object-cover" /> : 'Chưa có ảnh xem trước'}
            </div>
            <div>
              <p className="text-base font-semibold">{quick.video?.title}</p>
              <p className="text-[13px] text-muted">{quick.video?.code} · v{quick.version?.version_number}</p>
            </div>
            <KeyValue
              items={[
                { label: 'Cổng duyệt', value: <GateBadge gate={quick.gate} /> },
                { label: 'Kênh dự kiến', value: quick.channel ? <span className="flex items-center gap-1.5"><PlatformBadge platform={quick.channel.platform} />{quick.channel.name}</span> : '-' },
                { label: 'Người duyệt', value: quick.reviewer?.name ?? 'Chưa giao' },
                { label: 'Thời gian chờ', value: waitText(quick.wait_ms) },
                { label: 'Hạn duyệt', value: quick.due_at ? <span className={quick.overdue ? 'font-semibold text-danger' : ''}>{formatDateTime(quick.due_at)}</span> : '-' },
                { label: 'Quyết định', value: <StatusBadge kind="approval" status={quick.decision} /> },
                { label: 'QA tự động', value: <QaBadge qa={quick.version?.qa} /> },
              ]}
            />
            {quick.reason && <p className="rounded-input bg-amber-50 px-3 py-2 text-[13px] text-warning">Lý do: {quick.reason}</p>}
            {quick.is_demo && <Badge tone="muted">Dữ liệu Demo, không phải nội dung thật</Badge>}
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={bulk === 'approved'}
        onClose={() => setBulk(null)}
        onConfirm={() => runBulk('approved')}
        loading={busy}
        title={`Duyệt ${selectedRows.length} mục`}
        description="Mỗi mục được duyệt riêng trên đúng phiên bản và nội dung đang hiển thị. Mục đã đổi nội dung sẽ báo thất bại."
        confirmLabel="Duyệt"
      />
      <ConfirmDialog
        open={bulk === 'changes_requested'}
        onClose={() => setBulk(null)}
        onConfirm={(reason) => runBulk('changes_requested', reason)}
        loading={busy}
        requireReason
        reasonLabel="Nội dung cần sửa (áp dụng cho mọi mục đã chọn)"
        title={`Yêu cầu sửa ${selectedRows.length} mục`}
        confirmLabel="Gửi yêu cầu sửa"
      />
    </div>
  );
}
