import { EXPERIMENT_METRIC_LABELS, STATUS_LABELS } from '@tva/contracts';
import {
  Badge, Button, Card, DataTable, DemoBadge, EmptyState, formatDate, formatMoney, formatRelative, KeyValue, LoadMore, PageHeader, QueryState, Section, Select, StatusBadge, Tabs, type Column,
} from '@tva/ui';
import { ArrowRight, FlaskConical, GitBranch, Lightbulb, Plus, RefreshCcw } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { flatPages, useApi, useApiList } from '../../lib/api';
import { useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason, useSession } from '../../lib/session';
import { ExperimentFormModal, VERDICT_LABEL, type Prefill } from './_experiment';
import { ImprovementNav } from './_shared';

type Exp = {
  id: string; code: string | null; title: string; hypothesis: string; variable: string; primary_metric: string; status: string; target_type: string | null; target_name: string | null;
  result_version_id: string | null; budget_minor: number | null; currency: string | null; is_demo: boolean; started_at: string | null; updated_at: string; verdict: string | null; conclusion_reason: string | null; reviewer_name: string | null;
};

const STATUS_CARDS = ['proposed', 'approved', 'running', 'evaluated', 'inconclusive', 'adopted'] as const;

export default function LearningPage() {
  const [s, set] = useUrlState({ tab: 'experiments', status: '', selected: '' });
  const deny = useDenyReason();
  const { me } = useSession();
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const [formOpen, setFormOpen] = useState(false);
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  const list = useApiList<Exp>(['experiments', s.status], `/experiments?limit=25${s.status ? `&status=${s.status}` : ''}`);
  const rows = flatPages(list.data);
  const counts: Record<string, number> = (list.data?.pages[0]?.meta?.counts as Record<string, number>) ?? {};
  const selected = rows?.find((r) => r.id === s.selected) ?? rows?.[0];

  const cols: Column<Exp>[] = [
    { key: 'code', header: 'Mã', cell: (r) => <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[12px] font-semibold text-primary">{r.code ?? '-'}</span> },
    { key: 'title', header: 'Thử nghiệm', hideOnMobile: true, cell: (r) => <span className="line-clamp-2 font-medium">{r.title} {r.is_demo && <DemoBadge className="ml-1" />}</span> },
    { key: 'target', header: 'Skill / thành phần', cell: (r) => (r.target_name ? <span>{r.target_name} <span className="text-[12px] text-muted">({r.target_type === 'skill' ? 'skill' : 'phong cách'})</span></span> : <span className="text-muted">Chưa gắn</span>) },
    { key: 'status', header: 'Trạng thái', cell: (r) => <StatusBadge kind="experiment" status={r.status} /> },
    { key: 'start', header: 'Bắt đầu', cell: (r) => (r.started_at ? formatDate(r.started_at) : <span className="text-muted">-</span>) },
    { key: 'upd', header: 'Cập nhật', cell: (r) => formatRelative(r.updated_at) },
  ];

  return (
    <div>
      <ImprovementNav />
      <PageHeader
        code="S22"
        title="Học cải tiến"
        icon={<RefreshCcw className="size-6" />}
        description="Vòng phản hồi: tạo giả thuyết, thử nghiệm, đánh giá, đề xuất cập nhật phiên bản có kiểm soát. Một video tăng view không tự động đổi skill."
        actions={<Button variant="primary" icon={<Plus className="size-4" />} disabledReason={deny('drafts.create')} onClick={() => { setPrefill(null); setFormOpen(true); }}>Tạo thử nghiệm</Button>}
      />
      <Tabs
        className="mb-4"
        value={s.tab}
        onChange={(v) => set({ tab: v })}
        tabs={[
          { value: 'hypotheses', label: <span className="flex items-center gap-1.5"><Lightbulb className="size-4" /> Giả thuyết</span> },
          { value: 'experiments', label: <span className="flex items-center gap-1.5"><FlaskConical className="size-4" /> Thử nghiệm</span> },
          { value: 'versions', label: <span className="flex items-center gap-1.5"><GitBranch className="size-4" /> Cập nhật phiên bản</span> },
        ]}
      />

      {s.tab === 'hypotheses' && <Hypotheses canCreate={!deny('drafts.create')} onUse={(p) => { setPrefill(p); setFormOpen(true); }} />}

      {s.tab === 'experiments' && (
        <div className="grid gap-5 xl:grid-cols-[3fr_2fr]">
          <Section
            title="Bảng thử nghiệm"
            actions={
              <Select aria-label="Lọc trạng thái" className="h-9 w-auto" value={s.status} placeholder="Tất cả trạng thái" onChange={(e) => set({ status: e.target.value, selected: '' })} options={Object.entries(STATUS_LABELS.experiment).map(([v, m]) => ({ value: v, label: m.label }))} />
            }
          >
            <div className="grid grid-cols-2 gap-2 p-4 sm:grid-cols-3 lg:grid-cols-6">
              {STATUS_CARDS.map((st) => (
                <button key={st} type="button" onClick={() => set({ status: s.status === st ? '' : st, selected: '' })} className={`rounded-input border px-3 py-2 text-left ${s.status === st ? 'border-primary bg-blue-50' : 'border-line bg-slate-50 hover:bg-slate-100'}`}>
                  <p className="text-[12px] text-muted">{STATUS_LABELS.experiment[st].label}</p>
                  <p className="text-lg font-bold">{counts[st] ?? 0}</p>
                </button>
              ))}
            </div>
            <DataTable
              columns={cols}
              rows={rows}
              loading={list.isPending}
              error={list.error}
              onRetry={() => list.refetch()}
              onRowClick={(r) => (window.matchMedia('(min-width: 1280px)').matches ? set({ selected: r.id }) : nav(keep(`/learning/${r.id}`)))}
              rowClassName={(r) => (selected?.id === r.id ? 'bg-blue-50/50' : undefined)}
              mobileTitle={(r) => r.title}
              empty={<EmptyState title="Chưa có thử nghiệm" description="Bắt đầu từ một quan sát trong dữ liệu hoặc từ tab Giả thuyết." />}
              footer={<LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()} shown={rows?.length} />}
            />
          </Section>
          <div className="hidden xl:block">{selected ? <ExperimentSummary e={selected} /> : <Card className="p-6 text-[13px] text-muted">Chọn một thử nghiệm để xem tóm tắt.</Card>}</div>
        </div>
      )}

      {s.tab === 'versions' && <VersionUpdates />}

      <ExperimentFormModal open={formOpen} onClose={() => setFormOpen(false)} prefill={prefill} onSaved={(e) => { setFormOpen(false); nav(keep(`/learning/${e.id}`)); }} />
      {me.workspace?.is_demo && <p className="mt-4 text-[12px] text-muted">Thử nghiệm và số liệu trong workspace demo là dữ liệu mô phỏng.</p>}
    </div>
  );
}

function ExperimentSummary({ e }: { e: Exp }) {
  const keep = useKeepGlobal();
  const v = e.verdict ? VERDICT_LABEL[e.verdict] : null;
  return (
    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="rounded bg-blue-50 px-2 py-0.5 text-[12px] font-semibold text-primary">{e.code}</span>
        <h3 className="min-w-0 flex-1 font-semibold">{e.title}</h3>
        <StatusBadge kind="experiment" status={e.status} />
      </div>
      <KeyValue items={[
        { label: 'Giả thuyết', value: e.hypothesis },
        { label: 'Biến thay đổi', value: e.variable },
        { label: 'Chỉ số chính', value: EXPERIMENT_METRIC_LABELS[e.primary_metric as keyof typeof EXPERIMENT_METRIC_LABELS] ?? e.primary_metric },
        { label: 'Đối tượng', value: e.target_name ?? 'Chưa gắn' },
        { label: 'Người duyệt', value: e.reviewer_name ?? '-' },
        { label: 'Ngân sách', value: e.budget_minor != null ? formatMoney(e.budget_minor, e.currency ?? 'VND') : 'Không đặt' },
        { label: 'Kết luận', value: v ? <Badge tone={v.tone}>{v.label}</Badge> : <span className="text-muted">Chưa đánh giá</span> },
      ]} />
      {e.conclusion_reason && <p className="mt-3 rounded-input bg-amber-50 px-3 py-2 text-[13px] text-warning">{e.conclusion_reason}</p>}
      <Link to={keep(`/learning/${e.id}`)} className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
        Mở chi tiết <ArrowRight className="size-4" />
      </Link>
    </Card>
  );
}

function Hypotheses({ onUse, canCreate }: { onUse: (p: Prefill) => void; canCreate: boolean }) {
  const q = useApi<any>(['learning', 'proposals'], '/learning/proposals');
  return (
    <Section title="Giả thuyết gợi ý từ dữ liệu">
      <QueryState query={q} isEmpty={(d) => !d.items.length} empty={<EmptyState title="Chưa đủ dữ liệu để gợi ý" description={q.data?.note ?? 'Cần thêm bản đăng có số liệu đủ tuổi để so sánh. Gợi ý chỉ là quan sát, không tự cập nhật skill.'} />}>
        {(d) => (
          <ul className="divide-y divide-line">
            {d.items.map((p: any) => (
              <li key={p.id} className="flex flex-col gap-2 px-5 py-4 md:flex-row md:items-start">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="info">{p.label}</Badge>
                    <span className="text-[12px] text-muted">Độ tin cậy {p.confidence}</span>
                  </div>
                  <p className="mt-1 font-medium">{p.title}</p>
                  <p className="text-[13px] text-muted">{p.observation}</p>
                  <p className="mt-1 text-[12px] text-warning">{p.caveat}</p>
                </div>
                {p.suggested && (
                  <Button size="sm" disabledReason={canCreate ? null : 'Vai trò của bạn không có quyền thao tác này'} onClick={() => onUse({ title: p.suggested.title, observation: p.observation, hypothesis: p.suggested.hypothesis, variable: p.suggested.variable, primary_metric: p.suggested.primary_metric, target_type: p.suggested.target_type ?? '', target_id: p.suggested.target_id ?? '', sample_desc: JSON.stringify(p.sample) })}>
                    Tạo thử nghiệm từ gợi ý
                  </Button>
                )}
              </li>
            ))}
            <li className="px-5 py-3 text-[12px] text-muted">Cơ sở: {d.basis.published} bản đăng trong 90 ngày, {d.basis.mature} đủ tuổi (cửa sổ 24 giờ).</li>
          </ul>
        )}
      </QueryState>
    </Section>
  );
}

function VersionUpdates() {
  const q = useApi<Exp[]>(['experiments', 'adopted'], '/experiments?status=adopted,evaluated&limit=50');
  const keep = useKeepGlobal();
  return (
    <Section title="Đề xuất cập nhật phiên bản">
      <QueryState query={q} isEmpty={(d) => !d.length} empty={<EmptyState title="Chưa có kết quả được chấp nhận" description="Khi một thử nghiệm được đánh giá và chấp nhận, hệ thống tạo bản nháp skill hoặc phong cách mới. Bản nháp phải qua kiểm thử hồi quy và phát hành trước khi rollout." />}>
        {(d) => (
          <ul className="divide-y divide-line">
            {d.map((e) => (
              <li key={e.id} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-center">
                <div className="min-w-0 flex-1">
                  <p className="font-medium"><span className="mr-2 text-[12px] font-semibold text-primary">{e.code}</span>{e.title}</p>
                  <p className="text-[13px] text-muted">{e.target_name ?? 'Chưa gắn đối tượng'} · <StatusBadge kind="experiment" status={e.status} /></p>
                </div>
                <div className="flex items-center gap-2 text-[13px]">
                  {e.result_version_id ? <Badge tone="warning">Có bản nháp mới, chưa phát hành</Badge> : <Badge tone="muted">Chưa tạo bản nháp</Badge>}
                  <Link to={keep(`/learning/${e.id}`)} className="font-medium text-primary hover:underline">Xem dòng phiên bản</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </QueryState>
    </Section>
  );
}
