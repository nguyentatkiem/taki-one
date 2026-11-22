import { SKILL_TYPES } from '@tva/contracts';
import { Badge, Button, Card, cx, DataTable, Drawer, EmptyState, formatDateTime, LoadMore, PageHeader, StatusBadge, Tabs, type Column } from '@tva/ui';
import { CheckCircle2, Plus, Search, Sparkles, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { flatPages, useApi, useApiList } from '../../lib/api';
import { qs, useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { KLink, SKILL_TYPE_LABELS, SkillTypeBadge, useIsWide } from './_shared';

type SkillRow = {
  id: string;
  name: string;
  type: string;
  description: string | null;
  is_demo: boolean;
  owner: { id: string | null; name: string | null };
  latest_version_id: string | null;
  latest_version: number | null;
  latest_status: string | null;
  released_version_id: string | null;
  released_version: number | null;
  agent_count: number;
  last_test: { status: string; summary: any } | null;
  updated_at: string;
};

function SkillQuickView({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useApi<any>(['skill', id], `/skills/${id}`);
  const [tab, setTab] = useState<'versions' | 'tests' | 'usage' | 'info'>('versions');
  const s = q.data;
  const current = s?.versions?.find((v: any) => v.status === 'released') ?? s?.versions?.[0];
  const last = current?.last_test;
  return (
    <div className="flex flex-col gap-4">
      {!s ? (
        <p className="text-[13px] text-muted">{q.error ? q.error.message : 'Đang tải…'}</p>
      ) : (
        <>
          <div>
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-base font-semibold">{s.name}</h3>
              {current && <StatusBadge kind="version" status={current.status} />}
            </div>
            <p className="mt-1 text-[13px] text-muted">{s.description ?? 'Chưa có mô tả'}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <SkillTypeBadge type={s.type} />
              {s.is_demo && <Badge tone="muted">Demo</Badge>}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-input border border-line p-3"><p className="text-[12px] text-muted">Phiên bản hiện tại</p><p className="text-lg font-bold">{current ? `v${current.version_number}` : '-'}</p></div>
            <div className="rounded-input border border-line p-3"><p className="text-[12px] text-muted">Agent sử dụng</p><p className="text-lg font-bold">{new Set(s.agents.map((a: any) => a.id)).size}</p></div>
            <div className="rounded-input border border-line p-3"><p className="text-[12px] text-muted">Kiểm thử gần nhất</p><p className={cx('text-lg font-bold', last?.status === 'passed' ? 'text-success' : last ? 'text-danger' : 'text-muted')}>{last?.summary ? `${last.summary.required_passed}/${last.summary.required_total}` : 'Chưa chạy'}</p></div>
          </div>
          <Tabs value={tab} onChange={setTab} tabs={[{ value: 'versions', label: 'Phiên bản' }, { value: 'tests', label: 'Kiểm thử' }, { value: 'usage', label: 'Sử dụng' }, { value: 'info', label: 'Thông tin' }]} />
          {tab === 'versions' && (
            <ol className="space-y-2">
              {s.versions.map((v: any) => (
                <li key={v.id} className="rounded-input border border-line p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">v{v.version_number}</span>
                    <StatusBadge kind="version" status={v.archived_at ? 'deprecated' : v.status} />
                  </div>
                  <p className="mt-1 text-[13px] text-muted">{v.change_note ?? 'Không có ghi chú'}</p>
                  <p className="mt-1 text-[12px] text-muted">{formatDateTime(v.released_at ?? v.created_at)} · {v.agents_pinned} agent đang khoá</p>
                </li>
              ))}
            </ol>
          )}
          {tab === 'tests' && (
            <ul className="space-y-2">
              {s.versions.filter((v: any) => v.last_test).map((v: any) => (
                <li key={v.id} className="flex items-center gap-2 text-[13px]">
                  {v.last_test.status === 'passed' ? <CheckCircle2 className="size-4 text-success" /> : <XCircle className="size-4 text-danger" />}
                  <span className="font-medium">v{v.version_number}</span>
                  <span className="text-muted">{v.last_test.summary ? `${v.last_test.summary.passed}/${v.last_test.summary.total} mẫu đạt` : v.last_test.status}{v.last_test.summary?.used_mock ? ' · có dùng mô phỏng' : ''}</span>
                </li>
              ))}
              {!s.versions.some((v: any) => v.last_test) && <p className="text-[13px] text-muted">Chưa có lần kiểm thử nào.</p>}
            </ul>
          )}
          {tab === 'usage' && (
            s.agents.length ? (
              <ul className="space-y-1.5 text-[13px]">
                {s.agents.map((a: any) => (
                  <li key={`${a.id}-${a.version_id}`} className="flex items-center justify-between gap-2">
                    <KLink to={`/agents/${a.id}`} className="font-medium text-primary hover:underline">{a.name}</KLink>
                    <span className="text-muted">khoá v{a.version_number}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[13px] text-muted">Chưa agent nào dùng skill này.</p>
          )}
          {tab === 'info' && (
            <dl className="grid grid-cols-[120px_1fr] gap-2 text-[13px]">
              <dt className="text-muted">Mã</dt><dd className="font-mono">{s.id.slice(0, 8)}</dd>
              <dt className="text-muted">Chủ sở hữu</dt><dd>{s.owner?.name ?? '-'}</dd>
              <dt className="text-muted">Tạo lúc</dt><dd>{formatDateTime(s.created_at)}</dd>
            </dl>
          )}
          <div className="flex gap-2">
            <KLink to={`/skills/${s.id}`} className="flex-1"><Button variant="primary" className="w-full">Mở trình soạn</Button></KLink>
            <Button onClick={onClose}>Đóng</Button>
          </div>
        </>
      )}
    </div>
  );
}

export default function SkillsPage() {
  const [f, set] = useUrlState({ type: '', q: '', sel: '' });
  const [search, setSearch] = useState(f.q);
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const deny = useDenyReason();
  const wide = useIsWide();
  const list = useApiList<SkillRow>(['skills', f.type, f.q], `/skills${qs({ type: f.type, q: f.q, limit: 25 })}`);
  const rows = flatPages(list.data);
  const total = list.data?.pages[0]?.meta?.total as number | undefined;
  const columns: Column<SkillRow>[] = [
    { key: 'name', header: 'Tên skill', cell: (r) => (
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 rounded-lg bg-blue-50 p-1.5 text-primary"><Sparkles className="size-4" /></span>
        <div className="min-w-0">
          <p className="font-medium text-ink">{r.name} {r.is_demo && <Badge tone="muted" className="ml-1">Demo</Badge>}</p>
          <p className="line-clamp-1 text-[12px] text-muted">{r.description ?? ''}</p>
        </div>
      </div>
    ), hideOnMobile: true },
    { key: 'type', header: 'Danh mục', cell: (r) => <SkillTypeBadge type={r.type} /> },
    { key: 'ver', header: 'Phiên bản', cell: (r) => (r.released_version ? <span>v{r.released_version}{r.latest_version !== r.released_version ? <span className="text-muted"> (nháp v{r.latest_version})</span> : null}</span> : r.latest_version ? <span className="text-muted">v{r.latest_version}</span> : '-') },
    { key: 'status', header: 'Trạng thái', cell: (r) => <StatusBadge kind="version" status={r.released_version ? 'released' : r.latest_status} /> },
    { key: 'agents', header: 'Agent sử dụng', cell: (r) => `${r.agent_count} agent`, align: 'right' },
    { key: 'owner', header: 'Chủ sở hữu', cell: (r) => r.owner?.name ?? '-', hideOnMobile: true },
  ];
  return (
    <div>
      <PageHeader
        title="Thư viện skill"
        code="S09"
        description="Quản lý, phiên bản hoá và kiểm thử các skill để các agent trong hệ thống sử dụng."
        actions={<Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny('drafts.create')} onClick={() => nav(keep('/skills/new'))}>Tạo skill</Button>}
      />
      <div className={cx('grid gap-5', f.sel && wide && 'grid-cols-[1fr_400px]')}>
        <Card>
          <div className="flex flex-col gap-3 border-b border-line p-4 lg:flex-row lg:items-center">
            <form className="relative w-full lg:max-w-xs" onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }); }}>
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} onBlur={() => set({ q: search.trim() })} placeholder="Tìm skill (tên, mô tả, chủ sở hữu)…" aria-label="Tìm skill" className="h-10 w-full rounded-input border border-line pr-3 pl-9 text-sm focus:border-primary focus:outline-none" />
            </form>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Danh mục">
              <span className="mr-1 text-[13px] text-muted">Danh mục:</span>
              {['', ...SKILL_TYPES].map((t) => (
                <button key={t || 'all'} type="button" aria-pressed={f.type === t} onClick={() => set({ type: t })} className={cx('rounded-input border px-3 py-1.5 text-[13px] font-medium', f.type === t ? 'border-primary bg-primary text-white' : 'border-line bg-surface hover:bg-slate-50')}>
                  {t ? SKILL_TYPE_LABELS[t] : 'Tất cả'}
                </button>
              ))}
            </div>
          </div>
          <DataTable
            columns={columns}
            rows={rows}
            loading={list.isPending}
            error={list.error}
            onRetry={() => list.refetch()}
            onRowClick={(r) => set({ sel: r.id })}
            rowClassName={(r) => (r.id === f.sel ? 'bg-blue-50/60' : undefined)}
            mobileTitle={(r) => r.name}
            empty={<EmptyState title={f.q || f.type ? 'Không có skill khớp bộ lọc' : 'Chưa có skill nào'} description="Skill là quy trình tái sử dụng: nguồn mẫu, hợp đồng đầu vào đầu ra, quy tắc và mẫu kiểm thử." action={!f.q && !f.type ? <Button variant="primary" onClick={() => nav(keep('/skills/new'))} disabledReason={deny('drafts.create')}>Tạo skill đầu tiên</Button> : undefined} />}
            footer={<LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={rows?.length} total={total} />}
          />
        </Card>
        {f.sel && wide && <Card className="self-start p-5"><SkillQuickView id={f.sel} onClose={() => set({ sel: '' })} /></Card>}
        {f.sel && !wide && <Drawer open onClose={() => set({ sel: '' })} title="Chi tiết skill"><SkillQuickView id={f.sel} onClose={() => set({ sel: '' })} /></Drawer>}
      </div>
    </div>
  );
}
