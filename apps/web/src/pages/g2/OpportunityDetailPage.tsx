import { AGE_BUCKET_LABELS_VI, CONFIDENCE } from './labels';
import { PLATFORM_LABELS } from '@tva/contracts';
import {
  ActivityLog, Badge, Button, Card, CardHeader, Checkbox, DemoBadge, ErrorState, Field, formatDateTime, formatMoney, formatNumber, formatRelative, Input, LoadingState, MobileActionBar, Modal, PageHeader, Select, StatusBadge, Textarea, useToast,
} from '@tva/ui';
import { CheckCircle2, ExternalLink, FileText, Gauge, RefreshCw, Send, ShieldCheck, TrendingUp, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError, errorText, newIdempotencyKey, useApi } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { ConfidenceBadge, LineChart, ScoreChip, Thumb, windowLabel } from './components';

type Brief = { title: string; angle: string; key_points: string; cta: string; deadline: string };

const toLocalInput = (iso?: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '');

export default function OpportunityDetailPage() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const keep = useKeepGlobal();
  const toast = useToast();
  const deny = useDenyReason()('production.run');
  const q = useApi<any>(['g2', 'opp', id], `/opportunities/${id}`);
  const o = q.data;
  const [brief, setBrief] = useState<Brief>({ title: '', angle: '', key_points: '', cta: '', deadline: '' });
  const [windowEnd, setWindowEnd] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [briefErr, setBriefErr] = useState<ApiError | null>(null);
  const [fitOpen, setFitOpen] = useState(false);
  const [statusBusy, setStatusBusy] = useState<string | null>(null);
  const assignRef = useRef<HTMLDivElement>(null);
  useUnsavedChanges(dirty);

  useEffect(() => {
    if (o && !dirty) {
      const b = o.brief ?? {};
      setBrief({ title: b.title ?? o.title, angle: b.angle ?? '', key_points: (b.key_points ?? []).join('\n'), cta: b.cta ?? '', deadline: toLocalInput(b.deadline) });
      setWindowEnd(toLocalInput(o.window_end));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o?.revision]);
  useEffect(() => {
    if (o && sp.get('assign')) assignRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [o, sp]);

  if (q.isPending) return <LoadingState />;
  if (q.isError || !o) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  const s = o.scores ?? {};
  const ev = s.evidence?.burst ?? {};
  const main = o.references?.[0];
  const snaps: any[] = o.main_snapshots ?? [];
  const valid = snaps.filter((x) => !x.error_code && x.metrics?.views != null);
  const growth = valid.length >= 2 && valid[0].metrics.views ? (valid[valid.length - 1].metrics.views - valid[0].metrics.views) / valid[0].metrics.views : null;
  const open = ['new', 'evaluating', 'selected'].includes(o.status);

  const saveBrief = async () => {
    if (saving) return;
    setSaving(true);
    setBriefErr(null);
    try {
      await api.patch(`/opportunities/${id}`, {
        expected_revision: o.revision,
        brief: { title: brief.title, angle: brief.angle || undefined, key_points: brief.key_points.split('\n').map((x) => x.trim()).filter(Boolean), cta: brief.cta || undefined, deadline: brief.deadline ? new Date(brief.deadline).toISOString() : null },
        ...(toLocalInput(o.window_end) !== windowEnd ? { window_end: windowEnd ? new Date(windowEnd).toISOString() : null } : {}),
      });
      setDirty(false);
      toast({ tone: 'success', title: 'Đã lưu brief' });
      q.refetch();
    } catch (e) {
      setBriefErr(e as ApiError);
      if ((e as ApiError).status === 409) toast({ tone: 'warning', title: 'Cơ hội vừa được người khác sửa', body: 'Nội dung bạn nhập vẫn giữ nguyên. Tải lại để so sánh trước khi lưu.' });
    } finally {
      setSaving(false);
    }
  };
  const setStatus = async (status: string) => {
    setStatusBusy(status);
    try {
      await api.patch(`/opportunities/${id}`, { expected_revision: o.revision, status });
      q.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Không đổi được trạng thái', body: errorText(e) });
    } finally {
      setStatusBusy(null);
    }
  };
  const rescore = async () => {
    setStatusBusy('score');
    try {
      await api.post(`/opportunities/${id}/score`, {});
      toast({ tone: 'success', title: 'Đã chấm lại điểm từ snapshot mới nhất' });
      q.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Không chấm lại được', body: errorText(e) });
    } finally {
      setStatusBusy(null);
    }
  };
  const ub = (k: keyof Brief, v: string) => {
    setBrief({ ...brief, [k]: v });
    setDirty(true);
  };

  return (
    <div>
      <PageHeader
        title={o.title}
        code="S08"
        description={<span className="flex flex-wrap items-center gap-2"><StatusBadge kind="opportunity" status={o.status} /> {o.topic ?? 'Chưa gắn chủ đề'}{o.brand_name ? ` · ${o.brand_name}` : ''} · {windowLabel(o.window_end, o.window_start)} {o.is_demo && <DemoBadge />}</span>}
        crumbs={[{ label: 'Cơ hội viral', to: '/opportunities' }, { label: 'Chi tiết cơ hội' }]}
        renderLink={(to, c) => <Link to={keep(to)} className="hover:text-primary">{c}</Link>}
        actions={
          <>
            <Button icon={<RefreshCw className="size-4" />} loading={statusBusy === 'score'} disabledReason={deny} onClick={rescore}>Chấm lại điểm</Button>
            {o.status === 'new' && <Button loading={statusBusy === 'evaluating'} disabledReason={deny} onClick={() => setStatus('evaluating')}>Đánh giá</Button>}
            {open && o.status !== 'selected' && <Button loading={statusBusy === 'selected'} disabledReason={deny} onClick={() => setStatus('selected')}>Chọn làm</Button>}
            {open && <Button variant="ghost" loading={statusBusy === 'skipped'} disabledReason={deny} onClick={() => setStatus('skipped')}>Bỏ qua</Button>}
            {o.status === 'skipped' && <Button loading={statusBusy === 'new'} disabledReason={deny} onClick={() => setStatus('new')}>Mở lại</Button>}
          </>
        }
      />
      <div className="grid gap-5 xl:grid-cols-[1fr_420px]">
        <div className="min-w-0 space-y-5">
          <Card>
            <div className="grid gap-5 p-5 md:grid-cols-[260px_1fr]">
              <div>
                <p className="mb-2 font-semibold">Video tham chiếu</p>
                {main ? (
                  <>
                    <Link to={keep(`/radar/references/${main.id}`)}><Thumb title={main.title} platform={main.platform} duration={main.duration_s} url={main.thumbnail_url} className="aspect-video h-auto w-full" /></Link>
                    <p className="mt-2 line-clamp-2 text-[13px] font-medium">{main.title ?? main.url}</p>
                    <p className="text-[12px] text-muted">{PLATFORM_LABELS[main.platform]} · {main.competitor_name ?? 'Nguồn lẻ'}</p>
                    <a href={main.url} target="_blank" rel="noreferrer noopener" className="mt-1 inline-flex items-center gap-1 text-[12px] text-primary hover:underline">Mở nguồn <ExternalLink className="size-3" /></a>
                    {o.references.length > 1 && <p className="mt-2 text-[12px] text-muted">+{o.references.length - 1} video tham chiếu khác</p>}
                  </>
                ) : <p className="text-[13px] text-muted">Không còn video tham chiếu.</p>}
              </div>
              <div className="min-w-0">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">Đà tăng trưởng quan sát</p>
                  {growth != null && <Badge tone={growth >= 0 ? 'success' : 'danger'}>{growth >= 0 ? '+' : ''}{(growth * 100).toFixed(0)}% so với mốc đầu</Badge>}
                </div>
                <LineChart points={snaps.map((x) => ({ t: x.observed_at, v: x.error_code ? null : x.metrics?.views ?? null }))} height={200} emptyText="Chưa có snapshot cho video tham chiếu chính" />
                {snaps.some((x) => ['demo', 'mock'].includes(x.collection_method)) && <p className="mt-1 text-[12px] text-violet-700">Số liệu demo hoặc mô phỏng, thời điểm giả lập.</p>}
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Bằng chứng và tín hiệu" icon={<FileText className="size-4" />} subtitle={`Tính lúc ${s.scored_at ? formatDateTime(s.scored_at) : 'chưa chấm'} · ${o.algorithm_version ?? 'chưa có thuật toán'}`} />
            <ul className="space-y-2 px-5 pb-5 text-[13px]">
              <Evidence ok={ev.velocity != null} text={ev.velocity != null ? `Tốc độ ${formatNumber(Math.round(ev.velocity))} lượt xem/giờ giữa hai mốc gần nhất cùng nguồn` : `Chưa tính được tốc độ: ${s.burst_reason ?? 'thiếu snapshot'}`} />
              <Evidence ok={ev.baseline_count >= 5} text={ev.baseline_median != null ? `Trung vị tốc độ ${ev.baseline_count} video nền cùng kênh, nhóm tuổi ${AGE_BUCKET_LABELS_VI[ev.age_bucket] ?? ev.age_bucket}: ${formatNumber(Math.round(ev.baseline_median))}/giờ (gấp ${ev.ratio?.toFixed(1)} lần)` : `Video nền cùng nhóm tuổi: ${ev.baseline_count ?? 0}/5 cần thiết`} />
              <Evidence ok={s.evidence?.latest_views != null} text={s.evidence?.latest_views != null ? `Lượt xem gần nhất: ${formatNumber(s.evidence.latest_views)} (${s.evidence.target_snapshot_count} mốc quan sát)` : 'Chưa có lượt xem quan sát'} />
              {(ev.flags ?? []).includes('count_decreased') && <Evidence ok={false} warn text="Nguồn điều chỉnh giảm số đếm giữa hai mốc: gắn cờ dữ liệu thay đổi, không coi là tốc độ âm" />}
              <li className="pt-1 text-[12px] text-muted">Phương pháp: {ev.method ?? 'Trung vị tốc độ video cùng kênh, cùng nhóm tuổi đăng'}. Đây là heuristic đề xuất, cần hiệu chỉnh bằng dữ liệu thật.</li>
            </ul>
          </Card>

          <Card>
            <CardHeader title="Điểm đánh giá cơ hội" icon={<Gauge className="size-4" />} actions={<Button size="sm" disabledReason={deny} onClick={() => setFitOpen(true)}>Chỉnh điểm phù hợp</Button>} />
            <div className="grid gap-3 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-5">
              <ScoreBox label="Bùng nổ (B)" value={s.burst} reason={s.burst_reason} />
              <ScoreBox label="Phù hợp (F)" value={s.fit} reason="40% khách hàng + 30% chủ đề + 30% mục tiêu" />
              <ScoreBox label="Kịp thời (T)" value={s.timeliness} reason={s.timeliness_reason} />
              <ScoreBox label="Ưu tiên (P)" value={s.priority} reason={s.priority_reason ?? '0,45B + 0,35F + 0,20T'} strong />
              <div className="flex flex-col items-center justify-center gap-1 rounded-card border border-line p-3 text-center">
                <span className="flex items-center gap-1 text-[12px] text-muted"><ShieldCheck className="size-3.5" /> Độ tin cậy</span>
                <ConfidenceBadge level={o.confidence} />
                <span className="text-[11px] text-muted">{CONFIDENCE[o.confidence ?? ''] ?? 'Không phải xác suất viral'}</span>
              </div>
            </div>
            {s.fit_components && (
              <ul className="grid gap-2 border-t border-line px-5 py-3 text-[12px] text-muted sm:grid-cols-3">
                <li>Khách hàng: <b className="text-ink">{s.fit_components.audience.score}</b> · {s.fit_components.audience.reason}</li>
                <li>Chủ đề: <b className="text-ink">{s.fit_components.topic.score}</b> · {s.fit_components.topic.reason}</li>
                <li>Mục tiêu: <b className="text-ink">{s.fit_components.goal.score}</b> · {s.fit_components.goal.reason}</li>
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Nhiệm vụ và video đã tạo" icon={<TrendingUp className="size-4" />} subtitle="Truy nguyên từ cơ hội tới nhiệm vụ, video" />
            <div className="space-y-3 px-5 pb-5 text-[13px]">
              {!o.tasks.length && <p className="text-muted">Chưa giao nhiệm vụ.</p>}
              {o.tasks.map((t: any) => (
                <div key={t.id} className="rounded-input border border-line p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{t.title}</p>
                    <StatusBadge kind="task" status={t.status} />
                  </div>
                  <p className="mt-1 text-muted">
                    {t.variant_of_task_id ? 'Biến thể · ' : ''}{t.variants} phiên bản · Agent: {t.agent_name ?? 'chưa chọn'} · Ngân sách {t.budget_minor != null ? formatMoney(t.budget_minor, t.currency ?? 'VND') : 'chưa đặt'} · giao {formatRelative(t.created_at)} bởi {t.created_by_name ?? 'hệ thống'}
                  </p>
                  <ul className="mt-2 space-y-1">
                    {o.videos.filter((v: any) => v.task_id === t.id).map((v: any) => (
                      <li key={v.id}><Link to={keep(`/production/videos/${v.id}`)} className="text-primary hover:underline">{v.code} · {v.title}</Link> <StatusBadge kind="video_stage" status={v.stage} /></li>
                    ))}
                  </ul>
                </div>
              ))}
              {o.videos.filter((v: any) => !v.task_id).map((v: any) => (
                <p key={v.id}><Link to={keep(`/production/videos/${v.id}`)} className="text-primary hover:underline">{v.code} · {v.title}</Link> <StatusBadge kind="video_stage" status={v.stage} /></p>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader title="Lịch sử" />
            <div className="px-5 pb-5"><ActivityLog items={o.history.map((h: any) => ({ ...h, summary: ({ 'opportunity.create': 'tạo cơ hội', 'opportunity.score': `chấm điểm (P ${h.after?.priority ?? 'chưa đủ dữ liệu'})`, 'opportunity.assign': 'giao nhiệm vụ', 'opportunity.variant': 'tạo biến thể', 'opportunity.update': 'sửa brief' } as Record<string, string>)[h.action] ?? h.action }))} /></div>
          </Card>
        </div>

        <aside className="space-y-5">
          <Card>
            <CardHeader title="Brief sản xuất video" icon={<FileText className="size-4" />} actions={<Button size="sm" loading={saving} disabledReason={deny ?? (dirty ? null : 'Chưa có thay đổi')} onClick={saveBrief}>Lưu nháp</Button>} />
            <div className="grid gap-3 px-5 pb-5">
              <Field label="Tiêu đề video" required error={briefErr?.field_errors?.['brief.title']}><Input value={brief.title} maxLength={200} onChange={(e) => ub('title', e.target.value)} /></Field>
              <Field label="Mô tả, góc triển khai" hint={`${brief.angle.length} / 2000`}><Textarea value={brief.angle} maxLength={2000} onChange={(e) => ub('angle', e.target.value)} /></Field>
              <Field label="Ý chính (mỗi dòng một ý)"><Textarea value={brief.key_points} onChange={(e) => ub('key_points', e.target.value)} /></Field>
              <Field label="Lời kêu gọi (CTA)"><Input value={brief.cta} onChange={(e) => ub('cta', e.target.value)} /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Hạn hoàn thành"><Input type="datetime-local" value={brief.deadline} onChange={(e) => ub('deadline', e.target.value)} /></Field>
                <Field label="Hết cửa sổ thời điểm" error={briefErr?.field_errors?.window_end}><Input type="datetime-local" value={windowEnd} onChange={(e) => { setWindowEnd(e.target.value); setDirty(true); }} /></Field>
              </div>
              {briefErr && !briefErr.field_errors && <p role="alert" className="text-[13px] text-danger">{errorText(briefErr)}</p>}
              {dirty && <p className="text-[12px] text-warning">Có thay đổi chưa lưu. Giao việc sẽ chụp brief đã lưu.</p>}
            </div>
          </Card>
          <div ref={assignRef}>
            <AssignCard opp={o} disabled={deny} dirtyBrief={dirty} onDone={() => q.refetch()} />
          </div>
        </aside>
      </div>
      <MobileActionBar>
        <Button className="flex-1" loading={saving} disabledReason={deny ?? (dirty ? null : 'Chưa có thay đổi')} onClick={saveBrief}>Lưu brief</Button>
        <Button className="flex-1" variant="primary" icon={<Send className="size-4" />} onClick={() => assignRef.current?.scrollIntoView({ behavior: 'smooth' })}>Giao nhiệm vụ</Button>
      </MobileActionBar>
      {fitOpen && <FitModal opp={o} onClose={() => setFitOpen(false)} onDone={() => { setFitOpen(false); q.refetch(); }} />}
    </div>
  );
}

function Evidence({ ok, text, warn }: { ok: boolean; text: string; warn?: boolean }) {
  return (
    <li className="flex items-start gap-2 rounded-input border border-line px-3 py-2">
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" /> : <TriangleAlert className={`mt-0.5 size-4 shrink-0 ${warn ? 'text-danger' : 'text-warning'}`} />}
      <span className="flex-1">{text}</span>
      <Badge tone={ok ? 'success' : 'warning'}>{ok ? 'Từ snapshot' : 'Thiếu dữ liệu'}</Badge>
    </li>
  );
}

function ScoreBox({ label, value, reason, strong }: { label: string; value: number | null | undefined; reason?: string | null; strong?: boolean }) {
  return (
    <div className={`flex flex-col items-center gap-1.5 rounded-card border p-3 text-center ${strong ? 'border-primary/40 bg-blue-50/40' : 'border-line'}`}>
      <span className="text-[12px] text-muted">{label}</span>
      <ScoreChip value={value} reason={reason} />
      {reason && <span className="line-clamp-2 text-[11px] text-muted" title={reason}>{reason}</span>}
    </div>
  );
}

function FitModal({ opp, onClose, onDone }: { opp: any; onClose: () => void; onDone: () => void }) {
  const cur = opp.scores?.fit_components ?? { audience: { score: 50, reason: '' }, topic: { score: 50, reason: '' }, goal: { score: 50, reason: '' } };
  const [fit, setFit] = useState(cur);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const row = (k: 'audience' | 'topic' | 'goal', label: string, weight: string) => (
    <div className="grid grid-cols-[1fr_90px] gap-2">
      <Field label={`${label} (${weight})`} error={err?.field_errors?.[`fit.${k}.reason`]}><Input value={fit[k].reason} onChange={(e) => setFit({ ...fit, [k]: { ...fit[k], reason: e.target.value } })} placeholder="Lý do" /></Field>
      <Field label="Điểm 0–100" error={err?.field_errors?.[`fit.${k}.score`]}><Input type="number" min={0} max={100} value={fit[k].score} onChange={(e) => setFit({ ...fit, [k]: { ...fit[k], score: Number(e.target.value) } })} /></Field>
    </div>
  );
  return (
    <Modal open onClose={onClose} title="Chỉnh điểm phù hợp" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy} onClick={async () => {
      if (busy) return;
      setBusy(true); setErr(null);
      try { await api.post(`/opportunities/${opp.id}/score`, { fit }); onDone(); } catch (e) { setErr(e as ApiError); } finally { setBusy(false); }
    }}>Lưu và chấm lại</Button></>}>
      <div className="space-y-3">
        {row('audience', 'Đúng khách hàng', '40%')}
        {row('topic', 'Đúng chủ đề', '30%')}
        {row('goal', 'Đúng mục tiêu', '30%')}
        <p className="text-[12px] text-muted">Điểm bùng nổ và kịp thời tính lại từ snapshot và cửa sổ thời điểm; kết quả lưu kèm phiên bản thuật toán.</p>
        {err && !err.field_errors && <p role="alert" className="text-[13px] text-danger">{errorText(err)}</p>}
      </div>
    </Modal>
  );
}

function AssignCard({ opp, disabled, dirtyBrief, onDone }: { opp: any; disabled: string | null; dirtyBrief: boolean; onDone: () => void }) {
  const toast = useToast();
  const channels = useApi<any[]>(['g2', 'assign-channels'], '/channels?limit=100');
  const agents = useApi<any[]>(['g2', 'assign-agents'], '/agents?limit=100');
  const assigned = opp.status === 'assigned';
  const [variantMode, setVariantMode] = useState(false);
  const [f, setF] = useState({ channel_ids: [] as string[], agent_id: '', variants: '1', budget: '', note: '', reason: '' });
  // Khoá chống gửi lặp: sinh một lần mỗi lần mở form; đổi khoá sau khi giao thành công
  const [key, setKey] = useState(() => newIdempotencyKey('assign'));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const blocked = ['skipped', 'expired'].includes(opp.status) ? `Cơ hội đang ở trạng thái ${opp.status === 'skipped' ? 'Bỏ qua' : 'Hết thời điểm'}` : null;
  const mode = assigned ? 'variant' : 'assign';
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const body = {
        channel_ids: f.channel_ids,
        agent_id: f.agent_id || null,
        variants: Number(f.variants),
        budget: f.budget ? { amount_minor: Number(f.budget.replace(/\D/g, '')), currency: 'VND' } : null,
        note: f.note || undefined,
        ...(mode === 'variant' ? { reason: f.reason } : {}),
      };
      const r = await api.post(`/opportunities/${opp.id}/${mode === 'variant' ? 'variants' : 'assign'}`, body, key);
      toast({ tone: 'success', title: mode === 'variant' ? 'Đã tạo biến thể nhiệm vụ' : 'Đã giao nhiệm vụ', body: r.title });
      setKey(newIdempotencyKey('assign'));
      setVariantMode(false);
      setF({ ...f, reason: '', note: '' });
      onDone();
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  if (assigned && !variantMode) {
    return (
      <Card className="p-5">
        <p className="flex items-center gap-2 font-semibold text-success"><CheckCircle2 className="size-5" /> Đã giao nhiệm vụ</p>
        <p className="mt-1 text-[13px] text-muted">Một lần nhấn chỉ tạo một nhiệm vụ. Muốn làm thêm có chủ đích, tạo biến thể riêng.</p>
        <Button className="mt-3 w-full" disabledReason={disabled} onClick={() => setVariantMode(true)}>Tạo thêm biến thể</Button>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader title={mode === 'variant' ? 'Tạo biến thể nhiệm vụ' : 'Giao nhiệm vụ'} icon={<Send className="size-4" />} />
      <div className="grid gap-3 px-5 pb-5">
        <Field label="Kênh đăng" required error={err?.field_errors?.channel_ids}>
          {channels.isError ? (
            <p className="text-[13px] text-danger">Không tải được danh sách kênh: {channels.error?.message}</p>
          ) : (
            <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-input border border-line p-2">
              {(channels.data ?? []).map((c) => (
                <Checkbox
                  key={c.id}
                  checked={f.channel_ids.includes(c.id)}
                  onChange={() => setF({ ...f, channel_ids: f.channel_ids.includes(c.id) ? f.channel_ids.filter((x) => x !== c.id) : [...f.channel_ids, c.id] })}
                  label={<span>{c.name} <span className="text-[12px] text-muted">· {PLATFORM_LABELS[c.platform] ?? c.platform}{c.status && c.status !== 'active' ? ' · mất kết nối' : ''}</span></span>}
                />
              ))}
              {channels.data && !channels.data.length && <p className="text-[13px] text-muted">Chưa có kênh trong phạm vi của bạn.</p>}
            </div>
          )}
        </Field>
        <Field label="Agent thực hiện" error={err?.field_errors?.agent_id} hint={agents.isError ? `Không tải được danh sách agent (${agents.error?.message}); vẫn giao được, chọn agent sau` : 'Có thể để trống và chọn sau'}>
          <Select value={f.agent_id} placeholder="Chưa chọn agent" options={(agents.data ?? []).filter((a) => a.status !== 'stopped').map((a) => ({ value: a.id, label: `${a.name}${a.status === 'paused' ? ' (tạm dừng)' : ''}` }))} onChange={(e) => setF({ ...f, agent_id: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Số phiên bản" error={err?.field_errors?.variants}>
            <Select value={f.variants} options={Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} phiên bản` }))} onChange={(e) => setF({ ...f, variants: e.target.value })} />
          </Field>
          <Field label="Ngân sách (đ)" error={err?.field_errors?.['budget.amount_minor']} hint="Trần chi phí cho nhiệm vụ">
            <Input inputMode="numeric" value={f.budget} onChange={(e) => setF({ ...f, budget: e.target.value })} placeholder="Ví dụ 150000" />
          </Field>
        </div>
        <p className="text-[12px] text-muted">Chi phí ước tính: chưa có; agent dự trù và giữ ngân sách trước mỗi bước trả phí.</p>
        {mode === 'variant' && (
          <Field label="Mục đích biến thể" required error={err?.field_errors?.reason}><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Ví dụ: thử hook khác cho Facebook" /></Field>
        )}
        <Field label="Ghi chú cho agent"><Textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} className="min-h-[60px]" /></Field>
        {err && !err.field_errors && <p role="alert" className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{errorText(err)}</p>}
        {dirtyBrief && <p className="text-[12px] text-warning">Brief có thay đổi chưa lưu; nhiệm vụ sẽ chụp bản brief đã lưu.</p>}
        <div className="flex gap-2">
          {mode === 'variant' && <Button onClick={() => setVariantMode(false)}>Huỷ</Button>}
          <Button variant="primary" size="lg" className="flex-1" icon={<Send className="size-4" />} loading={busy} disabledReason={disabled ?? blocked ?? (f.channel_ids.length ? null : 'Chọn ít nhất một kênh')} onClick={submit}>
            {mode === 'variant' ? 'Tạo biến thể' : 'Giao nhiệm vụ'}
          </Button>
        </div>
      </div>
    </Card>
  );
}
