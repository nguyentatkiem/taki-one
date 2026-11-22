import {
  Badge, Button, Card, ConfirmDialog, DemoBadge, ErrorState, formatDateTime, formatMoney, LoadingState, MobileActionBar, PageHeader, ProgressBar, Select, StatusBadge, Tabs, useToast, VideoPlayer, type VideoPlayerHandle,
} from '@tva/ui';
import { Archive, Clapperboard, Play } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, errorText, useApi } from '../../lib/api';
import { useKeepGlobal, useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { AgentPickModal, mmss } from './components';
import { BriefTab } from './video/BriefTab';
import { AssetsTab, CostsTab, PublicationsTab, QaTab, ReviewTab, VersionsTab } from './video/OtherTabs';
import { ScenesTab } from './video/ScenesTab';
import { ScriptTab } from './video/ScriptTab';

type Tab = 'brief' | 'script' | 'scenes' | 'assets' | 'versions' | 'qa' | 'review' | 'publications' | 'costs';

export default function VideoDetailPage() {
  const { id } = useParams();
  const keep = useKeepGlobal();
  const toast = useToast();
  const deny = useDenyReason();
  const [s, set] = useUrlState({ tab: 'scenes', v: '' });
  const q = useApi<any>(['g4', 'video', id], id ? `/videos/${id}` : null, {
    refetchInterval: (d) => (d?.active_run || d?.video?.exec_state === 'running' ? 3000 : false),
  });
  const player = useRef<VideoPlayerHandle>(null);
  const [pick, setPick] = useState(false);
  const [archive, setArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const d = q.data;
  const version = useMemo(() => {
    if (!d) return null;
    return d.versions.find((x: any) => x.id === s.v) ?? d.versions.find((x: any) => x.is_current) ?? d.versions[0] ?? null;
  }, [d, s.v]);

  if (q.isPending && !d) return <LoadingState rows={8} />;
  if (q.isError && !d) return <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card>;
  const v = d.video;
  const running = !!d.active_run;
  const sceneCount = d.scenes.filter((x: any) => x.in_script).length;
  const duration = version?.duration_ms ?? d.scenes.filter((x: any) => x.in_script).reduce((a: number, x: any) => a + (x.current?.duration_ms ?? 0), 0);

  const start = async (agentId?: string) => {
    setBusy(true);
    try {
      await api.post(`/videos/${v.id}/runs`, { agent_id: agentId ?? d.agent?.id });
      toast({ tone: 'success', title: 'Đã xếp lần chạy sản xuất', body: 'Kết quả tạo phiên bản mới; phiên bản cũ giữ nguyên.' });
      setPick(false);
      q.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Không chạy được', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const doArchive = async () => {
    setBusy(true);
    try {
      await api.post(`/videos/${v.id}/archive`);
      toast({ tone: 'success', title: 'Đã lưu trữ video' });
      setArchive(false);
      q.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Không lưu trữ được', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const runReason = v.archived_at ? 'Video đã lưu trữ' : running ? 'Đang có lần chạy' : null;
  const tabs: { value: Tab; label: string; count?: number | null }[] = [
    { value: 'brief', label: 'Brief' },
    { value: 'script', label: 'Kịch bản', count: d.script.revisions.length || null },
    { value: 'scenes', label: 'Cảnh', count: sceneCount || null },
    { value: 'assets', label: 'Tài nguyên' },
    { value: 'versions', label: 'Phiên bản', count: d.versions.length || null },
    { value: 'qa', label: 'Kiểm tra' },
    { value: 'review', label: 'Duyệt', count: d.approvals.filter((a: any) => a.decision === 'pending').length || null },
    { value: 'publications', label: 'Bản đăng', count: d.publications.length || null },
    { value: 'costs', label: 'Chi phí' },
  ];
  const tab = (tabs.some((t) => t.value === s.tab) ? s.tab : 'scenes') as Tab;
  const playerEmpty = version ? (version.has_media ? 'Không mở được file' : version.status === 'rendering' ? 'Đang dựng video…' : v.is_demo ? 'Chưa có file video (Demo)' : 'Phiên bản chưa có file video') : 'Chưa có phiên bản video';

  return (
    <div className="pb-16 md:pb-0">
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{v.title}{v.is_demo && <DemoBadge />}{v.archived_at && <Badge tone="muted">Đã lưu trữ</Badge>}</span>}
        code="S17"
        icon={<Clapperboard className="size-6" />}
        crumbs={[{ label: 'Xưởng sản xuất', to: '/production' }, { label: 'S17 Hồ sơ video' }]}
        renderLink={(to, c) => <Link to={keep(to)} className="hover:underline">{c}</Link>}
        description={`${v.code} · Video dọc (9:16) · ${sceneCount} cảnh · Thời lượng ${mmss(duration)} · Cập nhật ${formatDateTime(v.updated_at)}`}
        actions={
          <>
            {d.versions.length > 0 && (
              <Select aria-label="Chọn phiên bản" className="h-10 w-32" value={version?.id ?? ''} onChange={(e) => set({ v: e.target.value })} options={d.versions.map((x: any) => ({ value: x.id, label: `v${x.version_number}${x.is_current ? ' (hiện hành)' : ''}` }))} />
            )}
            <Button icon={<Archive className="size-4" />} onClick={() => setArchive(true)} disabledReason={deny('production.run', v.archived_at ? 'Đã lưu trữ' : running ? 'Đang có lần chạy' : null)}>Lưu trữ</Button>
            <Button variant="primary" icon={<Play className="size-4" />} loading={busy} disabledReason={deny('production.run', runReason)} onClick={() => (d.agent ? start() : setPick(true))}>
              {d.versions.length ? 'Tạo phiên bản mới' : 'Chạy sản xuất'}
            </Button>
          </>
        }
        extra={
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <StatusBadge kind="video_stage" status={v.stage} />
            <StatusBadge kind="exec_state" status={v.exec_state} />
            {d.channel && <Badge tone="neutral">{d.channel.name}</Badge>}
            {d.agent && <Badge tone="neutral">Agent: {d.agent.name}</Badge>}
            {d.opportunity && <Link to={keep(`/opportunities/${d.opportunity.id}`)} className="text-primary hover:underline">Cơ hội: {d.opportunity.title}</Link>}
          </div>
        }
      />

      {d.active_run && (
        <Card className="mb-4 flex flex-wrap items-center gap-3 border-blue-200 bg-blue-50/50 p-3 text-sm">
          <span className="font-medium">{d.active_run.kind === 'scene_regenerate' ? 'Đang tạo lại cảnh' : 'Đang chạy sản xuất'}</span>
          <StatusBadge kind="run" status={d.active_run.status} />
          <div className="min-w-[160px] flex-1"><ProgressBar value={d.active_run.total_steps ? d.active_run.done_steps / d.active_run.total_steps : 0} label="Tiến độ lần chạy" /></div>
          <span className="text-muted">{d.active_run.done_steps}/{d.active_run.total_steps} bước · tự cập nhật</span>
          <Link to={`/agents/runs/${d.active_run.id}`} className="font-medium text-primary hover:underline">Chi tiết lần chạy</Link>
        </Card>
      )}
      {!d.active_run && v.exec_state === 'failed' && d.runs[0] && (
        <Card className="mb-4 border-red-200 bg-red-50 p-3 text-sm text-danger">
          Lần chạy gần nhất lỗi{d.runs[0].error?.error?.message ? `: ${d.runs[0].error.error.message}` : d.runs[0].error?.step_key ? ` ở bước ${d.runs[0].error.step_key}` : ''}.{' '}
          <Link to={`/agents/runs/${d.runs[0].id}`} className="font-medium underline">Xem và thử lại bước lỗi</Link> hoặc tạo lại cảnh lỗi ở tab Cảnh.
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(260px,340px)_1fr]">
        <div className="space-y-3">
          <VideoPlayer
            ref={player}
            src={version?.media_url}
            poster={version?.poster_url ?? v.thumbnail_url}
            emptyReason={playerEmpty}
            badge={version ? <><Badge tone="info">v{version.version_number}</Badge><StatusBadge kind="video_version" status={version.status} /></> : undefined}
          />
          {version && (
            <Card className="p-3 text-[13px]">
              <p className="font-medium">Caption</p>
              <p className="mt-1 whitespace-pre-wrap text-muted">{version.caption ?? 'Chưa có caption'}</p>
              <p className="mt-2 text-muted">QA: {version.qa_report ? `${version.qa_report.passed}/${version.qa_report.total} đạt · ${version.qa_report.blockers.length} lỗi chặn` : 'chưa kiểm tra'}</p>
            </Card>
          )}
        </div>
        <div className="min-w-0">
          <Tabs<Tab> tabs={tabs} value={tab} onChange={(t) => set({ tab: t })} className="mb-4 rounded-t-card bg-surface px-2" />
          {tab === 'brief' && <BriefTab d={d} onSaved={() => q.refetch()} />}
          {tab === 'script' && <ScriptTab d={d} running={running} onSaved={() => q.refetch()} />}
          {tab === 'scenes' && <ScenesTab d={d} running={running} onChanged={() => q.refetch()} />}
          {tab === 'assets' && <AssetsTab d={d} />}
          {tab === 'versions' && <VersionsTab d={d} selectedId={version?.id ?? null} onSelect={(x) => set({ v: x })} />}
          {tab === 'qa' && <QaTab version={version} />}
          {tab === 'review' && <ReviewTab d={d} version={version} getCurrentMs={() => player.current?.currentMs() ?? 0} onSeek={(ms) => player.current?.seek(ms)} />}
          {tab === 'publications' && <PublicationsTab d={d} />}
          {tab === 'costs' && <CostsTab d={d} />}
        </div>
      </div>

      <Card className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 text-[13px]">
        <span>Skill: <b>{d.skills?.length ? d.skills.map((x: any) => `${x.name} v${x.version_number}`).join(', ') : '-'}</b></span>
        <span>Phong cách: <b>{d.style ? `${d.style.name} v${d.style.version_label}` : 'Theo agent'}</b></span>
        <span>Phiên bản: <b>{version ? `v${version.version_number}` : '-'}</b></span>
        <span className="ml-auto">Tổng chi phí: <b className="text-primary">{d.costs.totals.length ? d.costs.totals.map((t: any) => formatMoney(t.actual, t.currency)).join(' + ') : '0đ'}</b>{d.costs.has_estimate ? ' (có ước tính)' : ''}</span>
      </Card>

      <MobileActionBar>
        <Button variant="primary" className="flex-1" icon={<Play className="size-4" />} loading={busy} disabledReason={deny('production.run', runReason)} onClick={() => (d.agent ? start() : setPick(true))}>
          {d.versions.length ? 'Tạo phiên bản mới' : 'Chạy sản xuất'}
        </Button>
      </MobileActionBar>

      <AgentPickModal open={pick} busy={busy} title="Chọn agent chạy sản xuất" onClose={() => setPick(false)} onPick={(a) => start(a)} />
      <ConfirmDialog
        open={archive}
        onClose={() => setArchive(false)}
        loading={busy}
        tone="danger"
        title="Lưu trữ video này?"
        description="Video không còn hiện trong pipeline; phiên bản, lịch sử duyệt và chi phí vẫn được giữ để truy nguyên."
        confirmLabel="Lưu trữ"
        onConfirm={doArchive}
      />
    </div>
  );
}
