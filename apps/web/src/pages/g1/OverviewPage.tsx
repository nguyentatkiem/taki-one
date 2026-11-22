import type { OverviewResponse } from '@tva/contracts';
import { AGENT_TYPE_LABELS, PERIOD_LABELS, STATUS_LABELS } from '@tva/contracts';
import {
  Button, Card, CardHeader, DemoBadge, EmptyState, ErrorState, formatCompact, formatNumber, formatPercent, formatRelative, LoadingState, MetricCard, PageHeader, PlatformBadge, ProgressBar, StatusBadge,
} from '@tva/ui';
import { AlertTriangle, Bot, CheckCircle2, ChevronRight, CircleDollarSign, Clapperboard, Clock3, Eye, Flag, Flame, Lightbulb, ListChecks, Plus, Tag, TrendingUp, Users } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { useApi } from '../../lib/api';
import { useGlobalFilters, useKeepGlobal } from '../../lib/filters';
import { MoneyList, TrendChart } from './components';

const PERIOD_TEXT: Record<string, string> = { '24h': '24 giờ trước', '7d': '7 ngày trước', '30d': '30 ngày trước', '90d': '90 ngày trước' };

export default function OverviewPage() {
  const { qs, period } = useGlobalFilters();
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const q = useApi<OverviewResponse>(['overview', qs], `/overview?${qs}`, { refetchInterval: 60_000 });
  const d = q.data;
  const deltaLabel = `so với ${PERIOD_TEXT[period] ?? 'kỳ trước'}`;

  return (
    <div>
      <PageHeader
        title="Tổng quan điều hành"
        code="S01"
        description="Theo dõi hiệu quả sản xuất video, vận hành agent và nắm bắt cơ hội nội dung."
        extra={d?.is_demo ? <p className="flex items-center gap-2 text-[13px] text-muted"><DemoBadge /> Số liệu mô phỏng của workspace demo, không phải số liệu thật.</p> : null}
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => nav(keep('/opportunities'))}>
            Tạo nhiệm vụ
          </Button>
        }
      />

      {q.isPending && !d ? (
        <LoadingState rows={6} />
      ) : q.isError && !d ? (
        <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>
      ) : d ? (
        <div className="space-y-5">
          <section aria-label="Chỉ số chính" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <MetricCard label="Video hoàn thành" icon={<Clapperboard className="size-4" />} value={formatNumber(d.kpis.completed_videos.value)} delta={d.kpis.completed_videos.delta} deltaLabel={deltaLabel} syncedAt={d.kpis.completed_videos.synced_at} />
            <MetricCard label="Đã đăng" icon={<CheckCircle2 className="size-4" />} value={formatNumber(d.kpis.published_videos.value)} delta={d.kpis.published_videos.delta} deltaLabel={deltaLabel} syncedAt={d.kpis.published_videos.synced_at} />
            <MetricCard label="Lượt xem" icon={<Eye className="size-4" />} value={d.kpis.views.value == null ? null : formatCompact(d.kpis.views.value)} reason={d.kpis.views.reason} delta={d.kpis.views.delta} deltaLabel={deltaLabel} syncedAt={d.kpis.views.synced_at} coverage={d.kpis.views.coverage} />
            <MetricCard label="Người theo dõi tăng" icon={<Users className="size-4" />} value={d.kpis.follower_growth.value == null ? null : `${d.kpis.follower_growth.value >= 0 ? '+' : ''}${formatNumber(d.kpis.follower_growth.value)}`} reason={d.kpis.follower_growth.reason} delta={d.kpis.follower_growth.delta} deltaLabel={deltaLabel} syncedAt={d.kpis.follower_growth.synced_at} coverage={d.kpis.follower_growth.coverage} />
            <MetricCard
              label="Chi phí thực tế"
              icon={<CircleDollarSign className="size-4" />}
              value={<MoneyList totals={d.kpis.cost.value} />}
              reason={d.kpis.cost.reason}
              delta={d.kpis.cost.delta}
              invertDelta
              deltaLabel={deltaLabel}
              syncedAt={d.kpis.cost.synced_at}
            />
            <MetricCard
              label="Chi phí trung bình / video"
              icon={<Tag className="size-4" />}
              value={d.kpis.cost_per_video.value ? <MoneyList totals={d.kpis.cost_per_video.value} /> : null}
              reason={d.kpis.cost_per_video.reason}
              delta={d.kpis.cost_per_video.delta}
              invertDelta
              deltaLabel={deltaLabel}
              syncedAt={d.kpis.cost_per_video.synced_at}
            />
          </section>
          {d.kpis.cost.has_estimate && <p className="-mt-2 text-[12px] text-warning">Chi phí có khoản ghi theo ước tính vì nhà cung cấp không trả chi phí thực.</p>}

          <div className="grid gap-5 xl:grid-cols-12">
            <Card className="xl:col-span-5">
              <CardHeader title={`Xu hướng hiệu quả ${PERIOD_LABELS[d.period as keyof typeof PERIOD_LABELS]?.toLowerCase() ?? ''}`} icon={<TrendingUp className="size-4" />} subtitle={<span className="flex gap-3"><span className="flex items-center gap-1"><span className="size-2 rounded-full bg-primary" /> Lượt xem</span><span className="flex items-center gap-1"><span className="size-2 rounded-full bg-blue-200" /> Video đã đăng</span></span>} />
              <div className="px-4 pb-4"><TrendChart data={d.trend} /></div>
            </Card>

            <Card className="xl:col-span-4">
              <CardHeader title="Tiến độ sản xuất video" icon={<ListChecks className="size-4" />} subtitle="Số video hiện có theo giai đoạn" />
              <ProductionList production={d.production} failed={d.production_failed} />
            </Card>

            <Card className="xl:col-span-3">
              <CardHeader title="Cần quyết định" icon={<Flag className="size-4" />} />
              <div className="space-y-3 px-5 pb-5">
                <DecisionLink to={keep('/approvals')} icon={<Clock3 className="size-5" />} value={d.decisions.pending_approvals} title="video chờ duyệt" body={d.decisions.overdue_approvals ? `${d.decisions.overdue_approvals} mục quá hạn duyệt` : 'Kiểm tra và duyệt để đăng theo lịch'} danger={d.decisions.overdue_approvals > 0} />
                <DecisionLink to={keep('/opportunities?status=new')} icon={<Lightbulb className="size-5" />} value={d.decisions.new_opportunities} title="cơ hội mới" body="Chủ đề đang tăng trưởng, chờ đánh giá" />
                {d.alerts.slice(0, 4).map((a, i) => (
                  <Link key={i} to={keep(a.link)} className="flex items-start gap-2 rounded-input border border-line p-3 text-[13px] hover:border-primary/50">
                    <AlertTriangle className={a.severity === 'error' || a.severity === 'critical' ? 'mt-0.5 size-4 shrink-0 text-danger' : 'mt-0.5 size-4 shrink-0 text-warning'} />
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-ink">{a.title}</p>
                      {a.body && <p className="line-clamp-2 text-muted">{a.body}</p>}
                      <p className="mt-0.5 text-[12px] text-muted">Phụ trách: {a.owner_name ?? 'Chưa giao'} · {formatRelative(a.at)}</p>
                    </div>
                    <span className="shrink-0 font-medium text-primary">Xử lý</span>
                  </Link>
                ))}
              </div>
            </Card>
          </div>

          <div className="grid gap-5 xl:grid-cols-12">
            <Card className="xl:col-span-7">
              <CardHeader title="Hiệu quả hoạt động của agent" icon={<Bot className="size-4" />} subtitle="Sản lượng và tỉ lệ chạy thành công trong kỳ" actions={<Link to={keep('/agents')} className="text-[13px] font-medium text-primary hover:underline">Quản lý agent</Link>} />
              <AgentTable agents={d.agents} />
            </Card>
            <Card className="xl:col-span-5">
              <CardHeader title="Cơ hội xu hướng nổi bật" icon={<Flame className="size-4" />} actions={<Link to={keep('/opportunities')} className="flex items-center gap-1 text-[13px] font-medium text-primary hover:underline">Xem tất cả <ChevronRight className="size-4" /></Link>} />
              {d.opportunities.length ? (
                <ul className="divide-y divide-line px-5 pb-3">
                  {d.opportunities.map((o) => (
                    <li key={o.id} className="flex items-center gap-3 py-3">
                      <div className="min-w-0 flex-1">
                        <Link to={keep(`/opportunities/${o.id}`)} className="line-clamp-2 font-medium text-ink hover:text-primary">{o.title}</Link>
                        <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                          <StatusBadge kind="opportunity" status={o.status} />
                          {o.topic && <span>{o.topic}</span>}
                          {o.is_demo && <DemoBadge />}
                        </p>
                      </div>
                      <div className="w-24 shrink-0 text-right">
                        <p className="text-[11px] text-muted">Điểm ưu tiên</p>
                        <p className="font-bold text-ink" title={o.priority == null ? 'Thiếu điểm bùng nổ, cần đánh giá thủ công' : undefined}>{o.priority == null ? 'Cần đánh giá' : o.priority.toLocaleString('vi-VN')}</p>
                      </div>
                      <Button size="sm" onClick={() => nav(keep(`/opportunities/${o.id}`))}>Tạo nhiệm vụ</Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="Chưa có cơ hội đang mở" description="Thêm đối thủ vào Radar để hệ thống đề xuất cơ hội." action={<Button size="sm" onClick={() => nav(keep('/radar'))}>Mở Radar</Button>} />
              )}
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function DecisionLink({ to, icon, value, title, body, danger }: { to: string; icon: React.ReactNode; value: number; title: string; body: string; danger?: boolean }) {
  return (
    <Link to={to} className="flex items-center gap-3 rounded-input border border-line p-3 hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-primary">
      <span className="rounded-lg bg-blue-50 p-2 text-primary">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm"><b className={danger ? 'text-danger' : 'text-primary'}>{value}</b> {title}</p>
        <p className="text-[12px] text-muted">{body}</p>
      </div>
      <ChevronRight className="size-4 text-muted" />
    </Link>
  );
}

function ProductionList({ production, failed }: { production: OverviewResponse['production']; failed: number }) {
  const keep = useKeepGlobal();
  const count = (stages: string[]) => production.filter((p) => stages.includes(p.stage)).reduce((s, p) => s + p.count, 0);
  const rows = [
    { label: 'Ý tưởng', n: count(['idea']), icon: <Lightbulb className="size-5 text-muted" /> },
    { label: 'Đang sản xuất', n: count(['script', 'assets', 'generating', 'editing', 'checking']), icon: <Clapperboard className="size-5 text-muted" /> },
    { label: 'Chờ duyệt', n: count(['awaiting_review']), icon: <Clock3 className="size-5 text-muted" /> },
    { label: 'Đã duyệt', n: count(['done']), icon: <CheckCircle2 className="size-5 text-success" /> },
  ];
  const total = rows.reduce((s, r) => s + r.n, 0);
  return (
    <div className="px-5 pb-5">
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-3 py-2.5">
            {r.icon}
            <span className="flex-1 text-sm">{r.label}</span>
            <span className="text-base font-bold">{formatNumber(r.n)}</span>
          </li>
        ))}
      </ul>
      {failed > 0 && (
        <Link to={keep('/production?exec=failed')} className="mt-2 flex items-center gap-2 rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">
          <AlertTriangle className="size-4" /> {failed} video đang lỗi khi chạy, cần xử lý
        </Link>
      )}
      <details className="mt-3 text-[12px] text-muted">
        <summary className="cursor-pointer">Chi tiết theo giai đoạn ({total} video)</summary>
        <ul className="mt-2 grid grid-cols-2 gap-1">
          {production.map((p) => (
            <li key={p.stage} className="flex justify-between gap-2"><span>{STATUS_LABELS.video_stage[p.stage]?.label ?? p.stage}</span><b className="text-ink">{p.count}</b></li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function AgentTable({ agents }: { agents: OverviewResponse['agents'] }) {
  const keep = useKeepGlobal();
  if (!agents.length) return <EmptyState title="Chưa có agent" description="Tạo agent để bắt đầu sản xuất video." action={<Link to={keep('/agents/new')} className="inline-flex h-8 items-center rounded-input bg-primary px-3 text-[13px] font-medium text-white hover:bg-primary-hover">Tạo agent</Link>} />;
  return (
    <div className="overflow-x-auto px-2 pb-3">
      <table className="w-full min-w-[620px] text-sm">
        <thead>
          <tr className="border-b border-line text-left text-[12px] text-muted">
            <th className="px-3 py-2 font-medium">Agent</th>
            <th className="px-3 py-2 font-medium">Kênh áp dụng</th>
            <th className="px-3 py-2 text-right font-medium">Video trong kỳ</th>
            <th className="w-36 px-3 py-2 font-medium">Chạy thành công</th>
            <th className="px-3 py-2 font-medium">Trạng thái</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((a) => (
            <tr key={a.id} className="border-b border-line last:border-0">
              <td className="px-3 py-2.5">
                <Link to={keep(`/agents/${a.id}`)} className="font-medium text-ink hover:text-primary">{a.name}</Link>
                <p className="text-[12px] text-muted">{AGENT_TYPE_LABELS[a.agent_type] ?? a.agent_type}{a.is_demo ? ' · Demo' : ''}</p>
              </td>
              <td className="px-3 py-2.5">
                <div className="flex flex-col gap-1">
                  {a.channels.length ? a.channels.slice(0, 3).map((c) => <span key={c.id} className="flex items-center gap-1.5 text-[13px]"><PlatformBadge platform={c.platform} />{c.name}</span>) : <span className="text-[12px] text-muted">Chưa gán kênh</span>}
                </div>
              </td>
              <td className="px-3 py-2.5 text-right font-medium">{a.videos_in_period}</td>
              <td className="px-3 py-2.5">
                {a.run_success_rate == null ? <span className="text-[12px] text-muted">Chưa chạy trong kỳ</span> : <ProgressBar value={a.run_success_rate} tone={a.run_success_rate >= 0.9 ? 'success' : a.run_success_rate >= 0.7 ? 'warning' : 'danger'} label={`Tỉ lệ thành công ${formatPercent(a.run_success_rate)}`} />}
              </td>
              <td className="px-3 py-2.5">
                <StatusBadge kind="agent" status={a.status} />
                {a.last_error && (
                  <Link to={keep(`/agents/runs/${a.last_error.run_id}`)} className="mt-1 block max-w-[220px] truncate text-[12px] text-danger hover:underline" title={a.last_error.message}>
                    Lỗi: {a.last_error.message}
                  </Link>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

