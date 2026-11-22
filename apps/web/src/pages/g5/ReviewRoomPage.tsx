import {
  ApprovalPanel, Badge, Button, Card, CardHeader, DemoBadge, ErrorState, Field, KeyValue, LoadingState, MobileActionBar, Modal, PageHeader, PlatformBadge, StatusBadge, Textarea, TimelineComment, VersionPicker, VideoPlayer,
  cx, formatDateTime, formatDuration, formatRelative, useToast, type VideoPlayerHandle,
} from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CalendarDays, CheckCircle2, ChevronRight, CircleAlert, CircleHelp, Clapperboard, Layers, MessageSquare, Pencil, ShieldCheck, XCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, errorText, useApi } from '../../lib/api';
import { useKeepGlobal, useUnsavedChanges } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';
import { CreatePublicationModal, fmtLocal, GateBadge, utcToZoned, waitText } from './common';

const QA_ICON: Record<string, React.ReactNode> = {
  pass: <CheckCircle2 className="size-4 shrink-0 text-success" />,
  warn: <CircleAlert className="size-4 shrink-0 text-warning" />,
  fail: <XCircle className="size-4 shrink-0 text-danger" />,
  unknown: <CircleHelp className="size-4 shrink-0 text-slate-400" />,
};
const QA_TEXT: Record<string, string> = { pass: 'Đạt', warn: 'Cảnh báo', fail: 'Không đạt', unknown: 'Chưa đánh giá' };

function CaptionBlock({ caption }: { caption: string | null }) {
  const [more, setMore] = useState(false);
  if (!caption) return <p className="text-[13px] text-muted">Chưa có caption.</p>;
  const long = caption.length > 220;
  return (
    <div>
      <p className={cx('whitespace-pre-wrap text-[14px] leading-relaxed text-ink', !more && long && 'line-clamp-4')}>{caption}</p>
      {long && <button type="button" className="mt-1 text-[13px] font-medium text-primary" onClick={() => setMore((m) => !m)}>{more ? 'Thu gọn' : 'Xem thêm'}</button>}
    </div>
  );
}

export default function ReviewRoomPage() {
  const { id = '' } = useParams();
  const keep = useKeepGlobal();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const deny = useDenyReason();
  const player = useRef<VideoPlayerHandle>(null);
  const [nowMs, setNowMs] = useState(0);
  const [deciding, setDeciding] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [caption, setCaption] = useState('');
  const [saving, setSaving] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  useUnsavedChanges(editOpen && caption !== '');

  const q = useApi<any>(['g5', 'approval', id], `/approvals/${id}`);
  const d = q.data;
  const versionId: string | undefined = d?.version?.id;
  const comments = useApi<any[]>(['g5', 'comments', versionId], versionId ? `/video-versions/${versionId}/comments` : null);
  const [posting, setPosting] = useState(false);

  if (q.isPending) return <LoadingState rows={8} />;
  if (q.error && !d) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const a = d.approval;
  const v = d.version;
  const ch = d.channel;
  const tz = ch?.timezone ?? 'Asia/Ho_Chi_Minh';

  const decide = async (decision: 'approved' | 'changes_requested' | 'rejected', reason?: string) => {
    if (deciding) return;
    setDeciding(true);
    try {
      await api.post(`/approvals/${id}/decide`, { decision, reason: reason ?? null, payload_hash: a.payload_hash });
      toast({
        tone: decision === 'approved' ? 'success' : 'warning',
        title: decision === 'approved' ? `Đã duyệt v${v?.version_number ?? ''}` : decision === 'rejected' ? 'Đã từ chối' : 'Đã gửi yêu cầu sửa',
        body: decision === 'approved' && a.subject_type === 'video_version' ? 'Có thể lên lịch đăng cho phiên bản này.' : undefined,
      });
      qc.invalidateQueries({ queryKey: ['g5'] });
    } catch (e) {
      const err = e as ApiError;
      toast({ tone: 'error', title: err.status === 409 ? 'Nội dung đã thay đổi, đã tải lại phòng duyệt' : 'Chưa ghi được quyết định', body: errorText(e) });
      if (err.status === 409) q.refetch();
    } finally {
      setDeciding(false);
    }
  };

  const saveCaption = async () => {
    if (!v || saving) return;
    setSaving(true);
    try {
      const r = await api.patch(`/video-versions/${v.id}/payload`, { caption });
      toast({ tone: 'warning', title: 'Đã lưu caption mới', body: r.invalidated ? `${r.invalidated} phê duyệt cũ đã mất hiệu lực; nội dung cần duyệt lại.` : undefined });
      setEditOpen(false);
      setCaption('');
      qc.invalidateQueries({ queryKey: ['g5'] });
      if (r.pending_approval_id && r.pending_approval_id !== id) nav(keep(`/approvals/${r.pending_approval_id}`), { replace: true });
      else q.refetch();
    } catch (e) {
      toast({ tone: 'error', title: 'Chưa lưu được caption', body: errorText(e) });
    } finally {
      setSaving(false);
    }
  };

  const pickVersion = (versionIdPicked: string) => {
    if (versionIdPicked === v?.id) return;
    const picked = d.versions.find((x: any) => x.id === versionIdPicked);
    const pending = d.history.find((h: any) => h.subject_type === 'video_version' && h.version_number === picked?.version_number && h.decision === 'pending');
    if (pending) nav(keep(`/approvals/${pending.id}`));
    else toast({ tone: 'info', title: `Phiên bản v${picked?.version_number} không có yêu cầu duyệt đang mở`, body: 'Phê duyệt luôn gắn với một phiên bản cụ thể.' });
  };

  const denyDecision = d.deny_reason ?? deny('content.review');
  const qaChecks: any[] = v?.qa_report?.checks ?? [];
  const qaStatus = v?.qa?.status ?? 'unknown';
  const topics: string[] = ch?.topics ?? [];
  const pubLocal = d.publication?.scheduled_at ? utcToZoned(d.publication.scheduled_at, tz) : null;
  const canSchedule = a.subject_type === 'video_version' && v?.status === 'approved' && v?.is_current;
  const commentsError = comments.error as ApiError | null;

  const panel = (
    <ApprovalPanel
      versionLabel={`v${v?.version_number ?? '?'}`}
      decision={a.decision}
      onDecide={decide}
      deciding={deciding}
      disabledReason={denyDecision}
    />
  );

  return (
    <div className="pb-28 md:pb-0">
      <PageHeader
        title="Phòng duyệt video"
        code="S19"
        icon={<Clapperboard className="size-6" />}
        description="Kiểm duyệt chất lượng, chọn phiên bản và lên lịch đăng cho video."
        crumbs={[{ label: 'Duyệt & lịch đăng', to: keep('/approvals') }, { label: 'S19 Phòng duyệt video' }]}
        renderLink={(to, children) => <Link to={to} className="hover:text-primary">{children}</Link>}
        actions={
          <div className="hidden items-center gap-4 rounded-card border border-line bg-surface px-4 py-2 lg:flex">
            <span className="flex items-center gap-2 text-[13px] text-muted"><CalendarClock className="size-5 text-muted" /><span>Video chờ duyệt<b className="block text-lg text-ink">{d.counts?.pending_video ?? 0}</b></span></span>
            <span className="h-8 w-px bg-line" />
            <span className="flex items-center gap-2 text-[13px] text-muted"><CalendarDays className="size-5 text-primary" /><span>Đã lên lịch<b className="block text-lg text-ink">{d.counts?.scheduled ?? 0}</b></span></span>
            <span className="h-8 w-px bg-line" />
            <span className="flex items-center gap-2 text-[13px] text-muted"><CheckCircle2 className="size-5 text-success" /><span>Đã duyệt<b className="block text-lg text-ink">{d.counts?.approved ?? 0}</b></span></span>
          </div>
        }
      />

      {!d.hash_matches && a.decision === 'pending' && (
        <div role="alert" className="mb-4 rounded-card border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-warning">
          Nội dung đã thay đổi sau khi gửi duyệt nên yêu cầu này không còn khớp. Cần gửi duyệt lại trên nội dung mới.
        </div>
      )}
      {a.decision === 'invalidated' && (
        <div role="alert" className="mb-4 rounded-card border border-line bg-slate-50 px-4 py-3 text-[13px] text-muted">Yêu cầu duyệt này đã mất hiệu lực.</div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(260px,380px)_minmax(0,1fr)] [&>*]:min-w-0">
        <div className="space-y-3">
          <VideoPlayer
            ref={player}
            src={v?.media_url}
            poster={v?.thumbnail_url ?? d.video?.thumbnail_url}
            emptyReason={v?.media_reason ?? 'Chưa có file video'}
            onTime={setNowMs}
            badge={
              <>
                <span className="rounded-md bg-primary px-2 py-0.5 text-[12px] font-bold text-white">v{v?.version_number}</span>
                {v?.status === 'review_required' && <span className="rounded-md bg-green-600/90 px-2 py-0.5 text-[12px] font-semibold text-white">Chờ duyệt</span>}
                {d.video?.is_demo && <DemoBadge />}
              </>
            }
          />
          <p className="text-center text-[12px] text-muted">
            {v?.duration_ms ? formatDuration(v.duration_ms) : 'Chưa rõ thời lượng'}
            {v?.width && v?.height ? ` · ${v.width}x${v.height}` : ''}
          </p>
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <div className="grid grid-cols-1 gap-4 p-5 xl:grid-cols-[minmax(0,1fr)_300px] [&>*]:min-w-0">
              <div className="min-w-0 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="text-lg leading-snug font-semibold text-ink">{d.video?.title ?? 'Không còn video'}</h2>
                  <GateBadge gate={a.gate} />
                </div>
                <p className="text-[13px] text-muted">{d.video?.code}{d.video?.goal ? ` · Mục tiêu: ${d.video.goal}` : ''}</p>
                {topics.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {topics.map((t) => <span key={t} className="rounded-md bg-slate-100 px-2 py-0.5 text-[12px] text-slate-700">{t}</span>)}
                  </div>
                )}
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <p className="text-[13px] font-semibold">Caption (mô tả video)</p>
                    {a.subject_type === 'video_version' && (
                      <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} disabledReason={deny('production.run')} onClick={() => { setCaption(v?.caption ?? ''); setEditOpen(true); }}>
                        Sửa
                      </Button>
                    )}
                  </div>
                  <CaptionBlock caption={v?.caption ?? null} />
                </div>
              </div>
              <KeyValue
                className="h-fit rounded-input bg-slate-50 p-3"
                items={[
                  { label: 'Kênh đăng', value: ch ? <span className="flex flex-wrap items-center gap-1.5"><PlatformBadge platform={ch.platform} /><span>{ch.name}</span></span> : 'Chưa gắn kênh' },
                  { label: 'Thời gian đăng', value: pubLocal ? <span>{fmtLocal(pubLocal)}<span className="block text-[11px] text-muted">giờ kênh {tz}</span></span> : 'Chưa lên lịch' },
                  { label: 'Phiên bản', value: <span>v{v?.version_number}{v?.label ? ` (${v.label})` : ''}{v?.is_current ? '' : <span className="block text-[11px] text-warning">không phải bản hiện hành</span>}</span> },
                  { label: 'QA chất lượng', value: <span className="flex items-center gap-1.5">{QA_ICON[qaStatus]}{QA_TEXT[qaStatus]}{qaChecks.length ? ` ${v.qa_report.passed ?? qaChecks.filter((c) => c.status === 'pass').length}/${qaChecks.length}` : ''}</span> },
                  { label: 'Người duyệt', value: a.reviewer?.name ?? 'Chưa giao' },
                  { label: 'Hạn duyệt', value: a.due_at ? formatDateTime(a.due_at) : '-' },
                ]}
              />
            </div>
          </Card>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2 [&>*]:min-w-0">
            <Card>
              <CardHeader title="Phiên bản & phê duyệt" icon={<Layers className="size-4" />} />
              <div className="space-y-3 px-5 pb-5">
                <VersionPicker versions={d.versions} value={v?.id} onChange={pickVersion} />
                <div className={cx('flex items-start gap-2 rounded-input px-3 py-2 text-[13px]', a.decision === 'approved' ? 'bg-green-50 text-success' : a.decision === 'pending' ? 'bg-blue-50 text-primary' : 'bg-slate-50 text-muted')}>
                  <ShieldCheck className="mt-0.5 size-4 shrink-0" />
                  <div>
                    <p className="font-medium">Trạng thái phê duyệt: <StatusBadge kind="approval" status={a.decision} /></p>
                    <p className="mt-0.5 text-[12px]">
                      {a.decision === 'pending' ? `Đang chờ người có thẩm quyền quyết định · đã chờ ${waitText(Date.now() - new Date(a.created_at).getTime())}` : a.decided_by ? `${a.decided_by.name} · ${formatRelative(a.decided_at)}` : ''}
                    </p>
                    {a.reason && <p className="mt-1 text-[12px] text-ink">Lý do: {a.reason}</p>}
                  </div>
                </div>
                {canSchedule && (
                  <Button variant="primary" className="w-full" icon={<CalendarDays className="size-4" />} disabledReason={deny('publications.schedule')} onClick={() => setScheduleOpen(true)}>
                    Lên lịch đăng
                  </Button>
                )}
                {d.publication && (
                  <p className="text-[12px] text-muted">
                    Bản đăng liên quan: <StatusBadge kind="publication" status={d.publication.status} />{' '}
                    <Link className="text-primary hover:underline" to={keep(`/calendar?view=list&pub=${d.publication.id}`)}>xem trên lịch</Link>
                  </p>
                )}
              </div>
            </Card>

            <Card>
              <CardHeader
                title={`Kết quả QA${qaChecks.length ? ` (${qaChecks.filter((c) => c.status === 'pass').length}/${qaChecks.length})` : ''}`}
                icon={<ShieldCheck className="size-4" />}
                actions={<Badge tone={qaStatus === 'pass' ? 'success' : qaStatus === 'fail' ? 'danger' : qaStatus === 'warn' ? 'warning' : 'muted'} dot>{qaStatus === 'pass' ? 'Đạt chuẩn' : QA_TEXT[qaStatus]}</Badge>}
              />
              <div className="px-5 pb-5">
                {qaChecks.length ? (
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {qaChecks.map((c) => (
                      <li key={c.key} className="flex items-start gap-2 text-[13px]" title={c.detail}>
                        {QA_ICON[c.status === 'fail' ? 'fail' : c.status === 'warn' ? 'warn' : c.status === 'pass' ? 'pass' : 'unknown']}
                        <span>
                          {c.label}
                          {c.detail && <span className="block text-[11px] text-muted">{c.detail}</span>}
                          <span className="sr-only">: {QA_TEXT[c.status] ?? c.status}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[13px] text-muted">Chưa có báo cáo kiểm tra chi tiết cho phiên bản này.</p>
                )}
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader title={`Bình luận & góp ý${comments.data ? ` (${comments.data.length})` : ''}`} icon={<MessageSquare className="size-4" />} subtitle="Nhận xét gắn phiên bản và mốc thời gian của video" />
            <div className="px-5 pb-5">
              {commentsError && !comments.data ? (
                <ErrorState error={commentsError.status === 404 ? { message: 'Chức năng nhận xét theo giây chưa sẵn sàng ở máy chủ', status: 404 } : commentsError} onRetry={() => comments.refetch()} className="py-4" />
              ) : (
                <TimelineComment
                  comments={(comments.data ?? []).map((c) => ({ id: c.id, timecode_ms: c.timecode_ms ?? null, body: c.body, author_name: c.author_name ?? c.author?.name ?? null, created_at: c.created_at }))}
                  getCurrentMs={() => player.current?.currentMs() ?? nowMs}
                  onSeek={(ms) => player.current?.seek(ms)}
                  adding={posting}
                  onAdd={async (body, timecode_ms) => {
                    if (!versionId) return;
                    setPosting(true);
                    try {
                      await api.post(`/video-versions/${versionId}/comments`, { body, timecode_ms });
                      comments.refetch();
                    } catch (e) {
                      toast({ tone: 'error', title: 'Chưa gửi được nhận xét', body: errorText(e) });
                    } finally {
                      setPosting(false);
                    }
                  }}
                />
              )}
            </div>
          </Card>

          <Card className="hidden md:block">
            <div className="p-4">{panel}</div>
          </Card>

          {d.history?.length > 0 && (
            <Card>
              <CardHeader title="Lịch sử duyệt của video" />
              <ol className="space-y-2 px-5 pb-5 text-[13px]">
                {d.history.map((h: any) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">v{h.version_number}</span>
                    <GateBadge gate={h.gate} />
                    <StatusBadge kind="approval" status={h.decision} />
                    <span className="text-muted">{h.decided_by_name ? `${h.decided_by_name} · ` : ''}{formatRelative(h.decided_at ?? h.created_at)}</span>
                    {(h.reason || h.invalidated_reason) && <span className="w-full text-[12px] text-muted">{h.reason ?? h.invalidated_reason}</span>}
                  </li>
                ))}
              </ol>
            </Card>
          )}

          {d.next_pending_id && (
            <div className="flex justify-end">
              <Link to={keep(`/approvals/${d.next_pending_id}`)}>
                <Button icon={<ChevronRight className="size-4" />}>Mục chờ duyệt tiếp theo</Button>
              </Link>
            </div>
          )}
        </div>
      </div>

      <MobileActionBar>
        <div className="w-full">{panel}</div>
      </MobileActionBar>

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={`Sửa caption v${v?.version_number}`}
        footer={
          <>
            <Button onClick={() => setEditOpen(false)} disabled={saving}>Huỷ</Button>
            <Button variant="primary" loading={saving} disabledReason={caption === (v?.caption ?? '') ? 'Chưa có thay đổi' : null} onClick={saveCaption}>Lưu caption</Button>
          </>
        }
      >
        <p className="mb-3 rounded-input bg-amber-50 px-3 py-2 text-[13px] text-warning">Đổi caption sau khi gửi duyệt làm mất hiệu lực phê duyệt hiện có; phiên bản phải được duyệt lại.</p>
        <Field label="Caption" htmlFor="cap-edit">
          <Textarea id="cap-edit" className="min-h-[160px]" value={caption} onChange={(e) => setCaption(e.target.value)} />
        </Field>
      </Modal>

      <CreatePublicationModal open={scheduleOpen} onClose={() => setScheduleOpen(false)} presetVersionId={v?.id} presetChannelId={ch?.id} onCreated={() => q.refetch()} />
    </div>
  );
}
