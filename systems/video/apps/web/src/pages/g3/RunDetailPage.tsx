import {
  AgentRunTimeline, Badge, Button, Card, CardHeader, ConfirmDialog, CostSummary, cx, DataTable, ErrorState, formatDateTime, formatDuration, formatMoney, KeyValue, LoadingState, MobileActionBar, PageHeader, ProgressBar, StatusBadge, Tabs, useToast,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { api, errorText, useApi } from '../../lib/api';
import { useUrlState } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { JsonView, KLink, shortId, useBackoffInterval, useCrumbLink } from './_shared';

const ACTIVE = ['queued', 'running', 'cancel_requested'];
const KIND: Record<string, string> = { production: 'Sản xuất', test: 'Chạy thử', scene_regenerate: 'Tạo lại cảnh', preview: 'Bản thử', render: 'Dựng' };

export default function RunDetailPage() {
  const { runId = '' } = useParams();
  const [u, setU] = useUrlState({ step: '', tab: 'output', history: '' });
  const backoff = useBackoffInterval((d: any) => ACTIVE.includes(d?.status), (d: any) => `${d?.status}:${d?.steps?.map((s: any) => s.status + s.attempt).join(',')}`);
  const q = useApi<any>(['run', runId], `/runs/${runId}`, { refetchInterval: backoff });
  const toast = useToast();
  const deny = useDenyReason();
  const crumb = useCrumbLink();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);

  if (q.isPending) return <LoadingState />;
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const r = q.data;
  const latest = r.steps.filter((s: any) => s.is_latest);
  const shown = u.history ? r.steps : latest;
  const selected = r.steps.find((s: any) => s.id === u.step) ?? latest.find((s: any) => s.status === 'failed') ?? latest.find((s: any) => s.status === 'running') ?? latest[0];
  const dur = r.started_at ? (r.finished_at ? new Date(r.finished_at).getTime() : Date.now()) - new Date(r.started_at).getTime() : null;
  const refresh = () => { qc.invalidateQueries({ queryKey: ['run', runId] }); };
  const cancel = async () => {
    setBusy('cancel');
    try {
      const res = await api.post<any>(`/runs/${runId}/cancel`);
      toast({ tone: 'success', title: res.status === 'canceled' ? 'Đã huỷ' : 'Đã yêu cầu huỷ', body: res.note });
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Không huỷ được', body: errorText(e) });
    } finally {
      setBusy(null);
      setConfirmCancel(false);
    }
  };
  const retry = async (stepKey: string) => {
    setBusy(stepKey);
    try {
      const res = await api.post<any>(`/runs/${runId}/steps/${encodeURIComponent(stepKey)}/retry`);
      toast({ tone: 'success', title: `Đã xếp lịch thử lại ${stepKey} (lần ${res.attempt})`, body: 'Chỉ bước lỗi và các bước phía sau chạy lại.' });
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: 'Không thử lại được', body: errorText(e) });
    } finally {
      setBusy(null);
    }
  };
  const ledgerForStep = selected ? r.ledger.filter((l: any) => l.step_run_id === selected.id) : [];
  const attempts = selected ? r.steps.filter((s: any) => s.step_key === selected.step_key) : [];
  const snap = r.config_snapshot ?? {};

  return (
    <div>
      <PageHeader
        title={`Lần chạy ${shortId(r.id)}`}
        code="S15"
        description="Timeline bước có trạng thái, đầu vào đã che bí mật, đầu ra, lỗi, thời gian và chi phí."
        crumbs={[{ label: 'Quản lý agent', to: '/agents' }, ...(r.agent_id ? [{ label: r.agent_name ?? 'Agent', to: `/agents/${r.agent_id}` }] : []), { label: `Lần chạy ${shortId(r.id)}` }]}
        renderLink={crumb}
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge kind="run" status={r.status} />
            <Badge tone="neutral">{KIND[r.kind] ?? r.kind}</Badge>
            {r.config_version && <Badge tone="neutral">Cấu hình v{r.config_version}</Badge>}
            {r.is_demo && <Badge tone="muted">Demo</Badge>}
            {ACTIVE.includes(r.status) && <span className="flex items-center gap-1 text-[12px] text-muted"><RefreshCw className={cx('size-3.5', q.isFetching && 'animate-spin')} /> Tự cập nhật</span>}
          </div>
        }
        actions={<Button variant="danger" icon={<Ban className="size-4" />} loading={busy === 'cancel'} disabledReason={deny('production.run', !['queued', 'running'].includes(r.status) ? (r.status === 'cancel_requested' ? 'Đã yêu cầu huỷ, chờ bước đang chạy kết thúc' : 'Lần chạy đã kết thúc') : null)} onClick={() => setConfirmCancel(true)}>Huỷ lần chạy</Button>}
      />
      {r.status === 'cancel_requested' && <p role="status" className="mb-4 rounded-card border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-warning">Đã yêu cầu huỷ: nhà cung cấp có thể chưa dừng được bước đang chạy; mọi bước tiếp theo đã bị chặn.</p>}
      {r.error?.error?.message && r.status === 'failed' && <p role="alert" className="mb-4 rounded-card border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-danger">Lỗi tại bước {r.error.step_key ?? ''}: {r.error.error.message}</p>}
      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4"><p className="text-[12px] text-muted">Tiến độ</p><p className="text-lg font-bold">{r.counts.succeeded}/{r.counts.total} bước</p><ProgressBar value={r.counts.total ? r.counts.succeeded / r.counts.total : null} tone={r.status === 'failed' ? 'danger' : 'info'} /></Card>
        <Card className="p-4"><p className="text-[12px] text-muted">Thời gian</p><p className="text-lg font-bold">{formatDuration(dur)}</p><p className="text-[12px] text-muted">Bắt đầu {formatDateTime(r.started_at)}</p></Card>
        <Card className="p-4"><p className="text-[12px] text-muted">Chi phí (gồm mọi lần thử)</p><CostSummary totals={r.cost.totals} hasEstimate={r.cost.has_estimate} compact /></Card>
        <Card className="p-4"><p className="text-[12px] text-muted">Liên kết</p><div className="text-[13px]">
          {r.task_id ? <p>Nhiệm vụ: {r.opportunity_id ? <KLink to={`/opportunities/${r.opportunity_id}`} className="text-primary hover:underline">{r.task_title}</KLink> : r.task_title}</p> : <p className="text-muted">Không gắn nhiệm vụ</p>}
          {r.video_id ? <p>Video: <KLink to={`/production/videos/${r.video_id}`} className="text-primary hover:underline">{r.video_code}</KLink></p> : null}
          <p className="text-muted">Tạo bởi {r.created_by_name ?? 'hệ thống'} ({r.trigger})</p>
        </div></Card>
      </div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Các bước" actions={<label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={!!u.history} onChange={(e) => setU({ history: e.target.checked ? '1' : '' })} /> Hiện mọi lần thử</label>} />
          <div className="px-3 pb-3">
            <AgentRunTimeline
              steps={shown.map((s: any) => ({ ...s }))}
              onSelect={(s) => setU({ step: s.id })}
              selectedId={selected?.id}
              onRetry={(k) => retry(k)}
              retrying={busy}
              retryDisabledReason={deny('production.run', ['canceled', 'cancel_requested'].includes(r.status) ? 'Lần chạy đã huỷ; tạo lần chạy mới' : null)}
            />
          </div>
        </Card>
        <Card className="min-w-0">
          {selected ? (
            <>
              <CardHeader title={selected.label} subtitle={<span className="font-mono">{selected.step_key} · lần {selected.attempt}/{selected.attempts_total}</span>} actions={<StatusBadge kind="step_run" status={selected.status} />} />
              <div className="px-5">
                <KeyValue className="mb-3" items={[
                  { label: 'Chức năng', value: selected.capability ?? 'Nội bộ' },
                  { label: 'Nhà cung cấp', value: selected.provider ?? '-' },
                  { label: 'Mã yêu cầu', value: selected.provider_request_id ? <span className="font-mono text-[12px]">{selected.provider_request_id}</span> : '-' },
                  { label: 'Thời gian', value: selected.started_at ? `${formatDateTime(selected.started_at)} · ${formatDuration(selected.finished_at ? new Date(selected.finished_at).getTime() - new Date(selected.started_at).getTime() : null)}` : 'Chưa chạy' },
                  { label: 'Chi phí', value: selected.cost_minor != null ? formatMoney(selected.cost_minor, selected.currency ?? 'VND') : '-' },
                ]} />
                <Tabs value={u.tab} onChange={(t) => setU({ tab: t })} tabs={[{ value: 'output', label: 'Đầu ra' }, { value: 'input', label: 'Đầu vào' }, { value: 'error', label: 'Lỗi', count: selected.error ? 1 : null }, { value: 'cost', label: 'Chi phí', count: ledgerForStep.length || null }, { value: 'attempts', label: 'Lần thử', count: attempts.length }]} />
              </div>
              <div className="p-5">
                {u.tab === 'output' && <JsonView value={selected.output} empty="Chưa có đầu ra" />}
                {u.tab === 'input' && <><p className="mb-2 text-[12px] text-muted">Dữ liệu nhạy cảm (token, khoá, mật khẩu) đã được che.</p><JsonView value={selected.input} empty="Không có đầu vào ghi lại" /></>}
                {u.tab === 'error' && (selected.error ? <div className="space-y-2"><p className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{selected.error.message} <span className="font-mono text-[11px]">({selected.error.code})</span></p>{selected.error.needs_reconciliation && <p className="text-[13px] text-warning">Hết thời gian sau khi gửi: chưa kết luận nhà cung cấp chưa tạo media. Khoản dự trù được giữ để đối soát; chỉ thử lại khi đã kiểm tra.</p>}<JsonView value={selected.error} /></div> : <p className="text-[13px] text-muted">Không có lỗi</p>)}
                {u.tab === 'cost' && (ledgerForStep.length ? (
                  <DataTable rows={ledgerForStep} columns={[
                    { key: 't', header: 'Loại', cell: (l: any) => ({ reserved: 'Dự trù', actual: l.is_estimate ? 'Thực tế (ước tính)' : 'Thực tế', released: 'Giải phóng', refunded: 'Hoàn', estimated: 'Ước tính' } as Record<string, string>)[l.entry_type] ?? l.entry_type },
                    { key: 'a', header: 'Số tiền', align: 'right', cell: (l: any) => formatMoney(Number(l.amount_minor), l.currency) },
                    { key: 'p', header: 'Nhà cung cấp', cell: (l: any) => l.provider },
                    { key: 'n', header: 'Ghi chú', cell: (l: any) => <span className="text-[12px] text-muted">{l.note ?? ''}</span> },
                  ]} />
                ) : <p className="text-[13px] text-muted">Bước không phát sinh chi phí.</p>)}
                {u.tab === 'attempts' && (
                  <ul className="space-y-2 text-[13px]">
                    {attempts.map((s: any) => (
                      <li key={s.id} className={cx('flex items-center gap-2 rounded-input border px-3 py-2', s.id === selected.id ? 'border-primary' : 'border-line')}>
                        <button type="button" className="font-medium hover:underline" onClick={() => setU({ step: s.id })}>Lần {s.attempt}</button>
                        <StatusBadge kind="step_run" status={s.status} />
                        <span className="ml-auto text-[12px] text-muted">{formatDateTime(s.started_at ?? s.created_at)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : <p className="p-5 text-[13px] text-muted">Chọn một bước để xem chi tiết.</p>}
        </Card>
      </div>
      <Card className="mt-5">
        <CardHeader title="Cấu hình đã chụp" subtitle="Dùng để truy nguyên và tái tạo; đổi cấu hình agent không sửa bản chụp này" />
        <div className="grid gap-4 px-5 pb-5 md:grid-cols-3">
          <div><p className="mb-1 text-[13px] font-medium">Skill</p>{snap.skills?.length ? <ul className="space-y-1 text-[13px]">{snap.skills.map((s: any) => <li key={s.id}><KLink to={`/skills/${s.skill_id}?v=${s.id}`} className="text-primary hover:underline">{s.name} v{s.version_number}</KLink></li>)}</ul> : <p className="text-[13px] text-muted">Không có</p>}</div>
          <div><p className="mb-1 text-[13px] font-medium">Phong cách</p><p className="text-[13px] text-muted">{snap.style?.style_version_id ? `Phiên bản ${shortId(snap.style.style_version_id)} · ${Object.keys(snap.style.resolved ?? {}).length} trường đã resolve` : 'Mặc định hệ thống'}</p></div>
          <div><p className="mb-1 text-[13px] font-medium">Workflow</p><p className="text-[13px] text-muted">{r.graph?.label ?? r.graph?.key} v{r.graph?.version} · {r.graph?.steps?.length ?? 0} bước</p></div>
        </div>
      </Card>
      <MobileActionBar>
        <Button className="flex-1" variant="danger" disabledReason={!['queued', 'running'].includes(r.status) ? 'Không huỷ được' : null} onClick={() => setConfirmCancel(true)}>Huỷ</Button>
        <Button className="flex-1" onClick={() => q.refetch()} loading={q.isFetching}>Tải lại</Button>
      </MobileActionBar>
      <ConfirmDialog open={confirmCancel} onClose={() => setConfirmCancel(false)} loading={busy === 'cancel'} tone="danger" title="Huỷ lần chạy?" description="Hệ thống ghi yêu cầu huỷ và chặn mọi bước tiếp theo. Nếu nhà cung cấp không huỷ được bước đang chạy, kết quả của bước đó vẫn được ghi lại." confirmLabel="Yêu cầu huỷ" onConfirm={cancel} />
    </div>
  );
}
