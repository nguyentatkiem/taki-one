import { EXPERIMENT_METRIC_LABELS } from '@tva/contracts';
import {
  ActivityLog, Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, CostSummary, cx, EmptyState, Field, formatDateTime, formatMoney, formatNumber, formatPercent, KeyValue, Modal,
  MobileActionBar, PageHeader, QueryState, Select, StatusBadge, useToast,
} from '@tva/ui';
import { ArrowRight, CheckCircle2, FlaskConical, Pencil, Play, RotateCcw, Square, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, errorText, useApi, useApiMutation } from '../../lib/api';
import { useKeepGlobal } from '../../lib/filters';
import { useCan } from '../../lib/session';
import { ExperimentFormModal, VERDICT_LABEL } from './_experiment';
import { ImprovementNav } from './_shared';

const ACTION_LABEL: Record<string, string> = {
  'experiment.create': 'tạo thử nghiệm', 'experiment.update': 'sửa thử nghiệm', 'experiment.approve': 'duyệt thử nghiệm', 'experiment.reject': 'bác bỏ', 'experiment.start': 'bắt đầu chạy',
  'experiment.stop': 'dừng sớm', 'experiment.evaluate': 'đánh giá', 'experiment.adopt': 'chấp nhận, tạo bản nháp', 'experiment.rollout': 'rollout phiên bản', 'experiment.rollback': 'rollback',
};

export default function ExperimentDetailPage() {
  const { id } = useParams();
  const keep = useKeepGlobal();
  const can = useCan();
  const toast = useToast();
  const q = useApi<any>(['experiment', id], `/experiments/${id}`);
  const [confirm, setConfirm] = useState<null | 'reject' | 'stop' | 'evaluate' | 'adopt' | 'rollback'>(null);
  const [edit, setEdit] = useState(false);
  const [rollout, setRollout] = useState(false);
  const act = useApiMutation(({ path, body }: { path: string; body?: unknown }) => api.post(`/experiments/${id}/${path}`, body ?? {}), [['experiment', id], ['experiments']]);
  const run = async (path: string, body?: unknown, done?: string) => {
    try {
      const r = await act.mutateAsync({ path, body });
      if (done) toast({ tone: 'success', title: done });
      if (path === 'evaluate') toast({ tone: r.status === 'evaluated' ? 'success' : 'warning', title: r.status === 'evaluated' ? 'Đã đánh giá' : 'Chưa kết luận', body: r.conclusion?.reason });
      if (path === 'rollback') toast({ tone: r.failed ? 'warning' : 'success', title: `Rollback: thành công ${r.succeeded}, thất bại ${r.failed}` });
      setConfirm(null);
    } catch (e) {
      toast({ tone: 'error', title: 'Không thực hiện được', body: errorText(e) });
    }
  };

  return (
    <div className="pb-16 md:pb-0">
      <ImprovementNav />
      <QueryState query={q}>
        {(e) => {
          const v = e.conclusion?.verdict ? VERDICT_LABEL[e.conclusion.verdict] : null;
          const g = e.conclusion?.groups;
          const canRun = can('production.run');
          const actions = (
            <>
              {['proposed', 'approved'].includes(e.status) && <Button icon={<Pencil className="size-4" />} disabledReason={can('drafts.create') ? null : 'Vai trò của bạn không có quyền sửa'} onClick={() => setEdit(true)}>Sửa</Button>}
              {e.status === 'proposed' && <Button variant="primary" icon={<CheckCircle2 className="size-4" />} loading={act.isPending} disabledReason={e.can_approve ? null : 'Chỉ người duyệt được giao, quản lý hoặc chủ sở hữu'} onClick={() => run('approve', {}, 'Đã duyệt thử nghiệm')}>Duyệt</Button>}
              {['proposed', 'approved', 'running', 'evaluated'].includes(e.status) && <Button variant="danger" disabledReason={e.can_approve ? null : 'Chỉ người duyệt được giao, quản lý hoặc chủ sở hữu'} onClick={() => setConfirm('reject')}>Bác bỏ</Button>}
              {e.status === 'approved' && <Button variant="primary" icon={<Play className="size-4" />} loading={act.isPending} disabledReason={canRun ? null : 'Vai trò của bạn không chạy sản xuất'} onClick={() => run('start', {}, 'Thử nghiệm đã bắt đầu')}>Bắt đầu</Button>}
              {e.status === 'running' && (
                <>
                  <Button icon={<Square className="size-4" />} disabledReason={canRun ? null : 'Vai trò của bạn không chạy sản xuất'} onClick={() => setConfirm('stop')}>Dừng sớm</Button>
                  <Button variant="primary" loading={act.isPending} disabledReason={canRun ? null : 'Vai trò của bạn không chạy sản xuất'} onClick={() => setConfirm('evaluate')}>Đánh giá</Button>
                </>
              )}
              {e.status === 'evaluated' && <Button variant="primary" icon={<FlaskConical className="size-4" />} disabledReason={!e.target_id ? 'Thử nghiệm chưa gắn skill hoặc phong cách' : e.can_approve ? null : 'Chỉ người duyệt được giao, quản lý hoặc chủ sở hữu'} onClick={() => setConfirm('adopt')}>Chấp nhận, tạo bản nháp</Button>}
              {['adopted', 'evaluated'].includes(e.status) && e.target_id && <Button icon={<Upload className="size-4" />} disabledReason={can('versions.release') ? null : 'Chỉ quản lý hoặc chủ sở hữu'} onClick={() => setRollout(true)}>Rollout</Button>}
              {(e.conclusion?.rollouts ?? []).some((r: any) => !r.rolled_back_at) && <Button icon={<RotateCcw className="size-4" />} disabledReason={can('versions.release') ? null : 'Chỉ quản lý hoặc chủ sở hữu'} onClick={() => setConfirm('rollback')}>Rollback</Button>}
            </>
          );
          return (
            <>
              <PageHeader
                code="S22"
                title={<span className="flex flex-wrap items-center gap-2"><span className="text-primary">{e.code}</span> {e.title}</span>}
                crumbs={[{ label: 'Hiệu quả & cải tiến', to: keep('/analytics') }, { label: 'Học cải tiến', to: keep('/learning') }, { label: e.code ?? 'Thử nghiệm' }]}
                renderLink={(to, c) => <Link to={to} className="hover:text-primary">{c}</Link>}
                description={<span className="flex flex-wrap items-center gap-2"><StatusBadge kind="experiment" status={e.status} />{e.is_demo && <Badge tone="muted">Demo</Badge>}<span>Chỉ số chính: {EXPERIMENT_METRIC_LABELS[e.primary_metric as keyof typeof EXPERIMENT_METRIC_LABELS] ?? e.primary_metric} · đánh giá sau {e.eval_window_hours} giờ</span></span>}
                actions={<div className="hidden flex-wrap gap-2 md:flex">{actions}</div>}
              />
              <div className="grid gap-5 xl:grid-cols-[3fr_2fr]">
                <div className="space-y-5">
                  <Card>
                    <CardHeader title="Thiết kế thử nghiệm" subtitle={e.design?.randomized ? 'Nhóm phân ngẫu nhiên' : e.design?.note || 'Thử nghiệm quan sát (không ngẫu nhiên)'} />
                    <div className="grid gap-3 px-5 pb-5 md:grid-cols-2">
                      {(['control', 'treatment'] as const).map((k) => (
                        <div key={k} className={cx('rounded-card border p-4', k === 'treatment' ? 'border-primary/40 bg-blue-50/40' : 'border-line bg-slate-50')}>
                          <Badge tone={k === 'treatment' ? 'info' : 'neutral'}>{k === 'control' ? 'Kiểm chứng (A)' : 'Thử (B)'}</Badge>
                          <p className="mt-2 font-semibold">{e.design?.[k]?.label}</p>
                          {e.design?.[k]?.description && <p className="text-[13px] text-muted">{e.design[k].description}</p>}
                          {e.design?.[k]?.patch?.instructions && <p className="mt-1 text-[13px] italic">"{e.design[k].patch.instructions}"</p>}
                          {g?.[k] && <p className="mt-2 text-[13px]">Mẫu: <b>{g[k].n}</b> video có dữ liệu{g[k].mean != null && <> · trung bình <b>{fmtMetric(e.primary_metric, g[k].mean)}</b></>}</p>}
                        </div>
                      ))}
                    </div>
                  </Card>
                  <Card>
                    <CardHeader title="Kết luận" />
                    <div className="space-y-3 px-5 pb-5 text-[13px]">
                      {v ? <Badge tone={v.tone}>{v.label}</Badge> : <span className="text-muted">Chưa đánh giá</span>}
                      {e.conclusion?.reason && <p className={cx('rounded-input px-3 py-2', v?.tone === 'success' ? 'bg-green-50 text-success' : 'bg-amber-50 text-warning')}>{e.conclusion.reason}</p>}
                      {e.conclusion?.diff_abs != null && (
                        <KeyValue items={[
                          { label: 'Chênh lệch B so với A', value: `${e.conclusion.diff_abs > 0 ? '+' : ''}${fmtMetric(e.primary_metric, e.conclusion.diff_abs)}${e.conclusion.diff_rel != null ? ` (${e.conclusion.diff_rel > 0 ? '+' : ''}${formatPercent(e.conclusion.diff_rel, 1)} tương đối)` : ''}` },
                          { label: 'p (xấp xỉ)', value: String(e.conclusion.p_value).replace('.', ',') },
                          { label: 'Phương pháp', value: e.conclusion.p_method },
                        ]} />
                      )}
                      {e.conclusion?.method && <p className="text-muted">{e.conclusion.method}</p>}
                      {e.conclusion?.evaluated_at && <p className="text-[12px] text-muted">Đánh giá lúc {formatDateTime(e.conclusion.evaluated_at)}</p>}
                    </div>
                  </Card>
                  <Lineage e={e} />
                </div>
                <div className="space-y-5">
                  <Card>
                    <CardHeader title="Thông tin" />
                    <div className="px-5 pb-5">
                      <KeyValue items={[
                        { label: 'Quan sát', value: e.observation },
                        { label: 'Mẫu dữ liệu', value: e.sample?.description || 'Chưa mô tả' },
                        { label: 'Giả thuyết', value: e.hypothesis },
                        { label: 'Biến thay đổi', value: e.variable },
                        { label: 'Điều kiện dừng', value: e.stop_conditions },
                        { label: 'Người duyệt', value: e.reviewer?.name ?? '-' },
                        { label: 'Ngân sách riêng', value: e.budget_minor != null ? formatMoney(e.budget_minor, e.currency ?? 'VND') : 'Không đặt' },
                        { label: 'Đã chi', value: <CostSummary compact totals={(e.spend ?? []).map((s: any) => ({ currency: s.currency, actual: Number(s.actual) }))} /> },
                        { label: 'Bắt đầu', value: e.conclusion?.started_at ? formatDateTime(e.conclusion.started_at) : '-' },
                      ]} />
                    </div>
                  </Card>
                  <Card>
                    <CardHeader title="Lịch sử" />
                    <div className="px-5 pb-5">
                      <ActivityLog items={(e.history ?? []).map((h: any) => ({ ...h, summary: ACTION_LABEL[h.action] ?? h.action }))} />
                    </div>
                  </Card>
                </div>
              </div>
              <MobileActionBar>{actions}</MobileActionBar>

              <ConfirmDialog open={confirm === 'reject'} onClose={() => setConfirm(null)} title="Bác bỏ thử nghiệm" requireReason tone="danger" confirmLabel="Bác bỏ" loading={act.isPending} onConfirm={(reason) => run('reject', { reason }, 'Đã bác bỏ thử nghiệm')} />
              <ConfirmDialog open={confirm === 'stop'} onClose={() => setConfirm(null)} title="Dừng sớm thử nghiệm" description="Thử nghiệm sẽ kết thúc với kết luận Chưa kết luận. Nêu lý do (ví dụ vượt chi phí, lỗi chất lượng)." requireReason confirmLabel="Dừng" loading={act.isPending} onConfirm={(reason) => run('stop', { reason }, 'Đã dừng thử nghiệm')} />
              <ConfirmDialog open={confirm === 'evaluate'} onClose={() => setConfirm(null)} title="Đánh giá thử nghiệm" description={`So hai nhóm ở cùng cửa sổ ${e.eval_window_hours} giờ sau đăng. Thiếu mẫu (dưới ${e.conclusion?.min_sample ?? 5} video mỗi nhóm) sẽ kết luận Chưa kết luận. Đánh giá không thay đổi skill hay phong cách.`} confirmLabel="Đánh giá" loading={act.isPending} onConfirm={() => run('evaluate')} />
              <ConfirmDialog open={confirm === 'adopt'} onClose={() => setConfirm(null)} title="Chấp nhận kết quả" description="Hệ thống tạo một bản nháp mới của skill hoặc phong cách (không phát hành, không đổi agent). Bản nháp phải qua kiểm thử hồi quy và phát hành ở thư viện trước khi rollout." confirmLabel="Tạo bản nháp" loading={act.isPending} onConfirm={() => run('adopt', {}, 'Đã tạo bản nháp từ thử nghiệm')} />
              <ConfirmDialog open={confirm === 'rollback'} onClose={() => setConfirm(null)} title="Rollback phiên bản" description="Agent đã rollout sẽ quay về cấu hình trước đó cho các lần chạy sau. Video đã xuất bản không bị sửa." confirmLabel="Rollback" tone="danger" loading={act.isPending} onConfirm={() => run('rollback', {})} />
              <ExperimentFormModal open={edit} onClose={() => setEdit(false)} experiment={e} onSaved={() => { setEdit(false); q.refetch(); }} />
              <RolloutModal open={rollout} onClose={() => setRollout(false)} e={e} />
            </>
          );
        }}
      </QueryState>
    </div>
  );
}

function fmtMetric(metric: string, v: number) {
  if (metric === 'completion_rate' || metric === 'first_pass_rate') return formatPercent(v, 1);
  return formatNumber(Math.round(v));
}

function Lineage({ e }: { e: any }) {
  const keep = useKeepGlobal();
  if (!e.target) return (
    <Card>
      <CardHeader title="Dòng phát triển phiên bản" />
      <EmptyState title="Chưa gắn skill hoặc phong cách" description="Gắn đối tượng để theo dõi phiên bản và khả năng hoàn tác." />
    </Card>
  );
  const versions: any[] = e.target.versions ?? [];
  const released = [...versions].reverse().find((v) => v.status === 'released');
  const draft = versions.find((v) => v.id === e.result_version_id);
  const link = e.target_type === 'skill' ? `/skills/${e.target.id}` : `/styles/${e.target.id}`;
  return (
    <Card>
      <CardHeader title="Dòng phát triển phiên bản" subtitle={`${e.target_type === 'skill' ? 'Skill' : 'Phong cách'}: ${e.target.name}`} actions={<Link to={keep(link)} className="text-[13px] font-medium text-primary hover:underline">Mở thư viện</Link>} />
      <div className="flex flex-col items-stretch gap-3 px-5 pb-4 md:flex-row md:items-center">
        <div className="flex-1 rounded-card border border-line p-3">
          <p className="text-[12px] text-muted">Đang phục vụ sản xuất</p>
          <p className="font-semibold">{released ? `${released.label}` : 'Chưa có bản phát hành'}</p>
          {released && <Badge tone="success">Đã phát hành</Badge>}
        </div>
        <ArrowRight className="mx-auto size-5 rotate-90 text-muted md:rotate-0" />
        <div className={cx('flex-1 rounded-card border-2 border-dashed p-3', draft ? 'border-violet-300 bg-violet-50/40' : 'border-line')}>
          <p className="text-[12px] text-muted">Từ thử nghiệm này</p>
          <p className="font-semibold">{draft ? draft.label : 'Chưa tạo bản nháp'}</p>
          {draft && <StatusBadge kind="version" status={draft.status} />}
        </div>
      </div>
      {(e.conclusion?.rollouts ?? []).length > 0 && (
        <ul className="mx-5 mb-5 divide-y divide-line rounded-card border border-line text-[13px]">
          {e.conclusion.rollouts.map((r: any, i: number) => (
            <li key={i} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="font-medium">{(e.agents_using_target ?? []).find((a: any) => a.id === r.agent_id)?.name ?? 'Agent'}</span>
              <span className="text-muted">rollout {formatDateTime(r.at)}</span>
              {r.rolled_back_at ? <Badge tone="muted">Đã rollback {formatDateTime(r.rolled_back_at)}</Badge> : <Badge tone="info">Đang áp dụng cho lần chạy sau</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function RolloutModal({ open, onClose, e }: { open: boolean; onClose: () => void; e: any }) {
  const toast = useToast();
  const opts = useApi<any>(['experiments', 'options'], open ? '/experiments/options' : null);
  const released = (e.target?.versions ?? []).filter((v: any) => v.status === 'released');
  const [version, setVersion] = useState('');
  const [agents, setAgents] = useState<Set<string>>(new Set());
  const m = useApiMutation((body: any) => api.post(`/experiments/${e.id}/rollout`, body), [['experiment', e.id]]);
  const submit = async () => {
    try {
      const r = await m.mutateAsync({ version_id: version, agent_ids: [...agents] });
      toast({ tone: r.failed ? 'warning' : 'success', title: `Rollout: thành công ${r.succeeded}, thất bại ${r.failed}`, body: r.results.filter((x: any) => !x.ok).map((x: any) => x.message).join('; ') || undefined });
      onClose();
    } catch (err) {
      toast({ tone: 'error', title: 'Không rollout được', body: errorText(err) });
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Rollout phiên bản cho agent" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={m.isPending} disabledReason={!version ? 'Chọn phiên bản đã phát hành' : !agents.size ? 'Chọn ít nhất một agent' : null} onClick={submit}>Rollout</Button></>}>
      <p className="mb-3 text-[13px] text-muted">Chỉ phiên bản đã phát hành mới được rollout. Mỗi agent nhận một phiên bản cấu hình mới cho lần chạy sau; có ghi nhật ký và hoàn tác được.</p>
      <Field label="Phiên bản đã phát hành" htmlFor="ro-v" required hint={released.length ? undefined : 'Chưa có phiên bản phát hành. Phát hành bản nháp ở thư viện trước.'}>
        <Select id="ro-v" value={version} onChange={(ev) => setVersion(ev.target.value)} placeholder="Chọn" options={released.map((v: any) => ({ value: v.id, label: v.label }))} />
      </Field>
      <p className="mt-4 mb-2 text-[13px] font-medium">Agent áp dụng</p>
      <div className="max-h-60 space-y-2 overflow-y-auto">
        {(opts.data?.agents ?? []).map((a: any) => (
          <Checkbox key={a.id} checked={agents.has(a.id)} onChange={() => setAgents((s) => { const n = new Set(s); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); return n; })} label={`${a.name} · ${a.status}`} />
        ))}
        {opts.data && !opts.data.agents.length && <p className="text-[13px] text-muted">Chưa có agent.</p>}
      </div>
    </Modal>
  );
}
