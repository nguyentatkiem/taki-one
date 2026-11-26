import { CheckCircle2, CircleDashed, Clock, MessageSquare, Pause, Play, RotateCcw, XCircle, Ban, SkipForward } from 'lucide-react';
import { forwardRef, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { cx, formatDuration, formatMoney, formatRelative, msToTimecode } from './format';
import { Button, Textarea } from './primitives';
import { StatusBadge } from './data';
import { EmptyState } from './states';

export type VideoPlayerHandle = { currentMs: () => number; seek: (ms: number) => void };

/**
 * Trình phát giữ tỉ lệ 9:16 cho video dọc; không yêu cầu cuộn ngang khi duyệt trên điện thoại.
 * src null → hiển thị khung trống có lý do (chưa có media).
 */
export const VideoPlayer = forwardRef<VideoPlayerHandle, { src?: string | null; poster?: string | null; ratio?: '9:16' | '16:9' | '1:1'; emptyReason?: string; badge?: ReactNode; onTime?: (ms: number) => void; className?: string }>(
  function VideoPlayer({ src, poster, ratio = '9:16', emptyReason, badge, onTime, className }, ref) {
    const v = useRef<HTMLVideoElement>(null);
    useImperativeHandle(ref, () => ({
      currentMs: () => Math.round((v.current?.currentTime ?? 0) * 1000),
      seek: (ms: number) => {
        if (v.current) v.current.currentTime = ms / 1000;
      },
    }));
    const aspect = ratio === '9:16' ? 'aspect-[9/16]' : ratio === '16:9' ? 'aspect-video' : 'aspect-square';
    return (
      <div className={cx('relative mx-auto w-full overflow-hidden rounded-card bg-slate-900', aspect, ratio === '9:16' && 'max-w-[380px]', className)}>
        {badge && <div className="absolute top-3 left-3 z-10 flex gap-2">{badge}</div>}
        {src ? (
          <video ref={v} src={src} poster={poster ?? undefined} controls playsInline preload="metadata" className="size-full object-contain" onTimeUpdate={(e) => onTime?.(Math.round(e.currentTarget.currentTime * 1000))} />
        ) : poster ? (
          <img src={poster} alt="" className="size-full object-cover opacity-80" />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-2 p-6 text-center text-slate-300">
            <Play className="size-10 opacity-50" />
            <p className="text-[13px]">{emptyReason ?? 'Chưa có file video'}</p>
          </div>
        )}
      </div>
    );
  },
);

export type TimelineCommentItem = { id: string; timecode_ms: number | null; body: string; author_name?: string | null; created_at: string; version_label?: string };

/** Nhận xét theo giây gắn video_version_id + timecode_ms. */
export function TimelineComment({ comments, onAdd, getCurrentMs, onSeek, adding, disabledReason }: {
  comments: TimelineCommentItem[] | undefined;
  onAdd?: (body: string, timecode_ms: number) => void;
  getCurrentMs?: () => number;
  onSeek?: (ms: number) => void;
  adding?: boolean;
  disabledReason?: string | null;
}) {
  const [body, setBody] = useState('');
  return (
    <div className="flex flex-col gap-3">
      {comments?.length ? (
        <ul className="space-y-3">
          {comments.map((c) => (
            <li key={c.id} className="flex gap-2 text-[13px]">
              <MessageSquare className="mt-0.5 size-4 shrink-0 text-muted" />
              <div className="min-w-0">
                <p>
                  <span className="font-medium text-ink">{c.author_name ?? 'Người dùng'}</span>{' '}
                  {c.timecode_ms != null && (
                    <button type="button" className="rounded bg-blue-50 px-1.5 font-mono text-[12px] text-primary hover:underline" onClick={() => onSeek?.(c.timecode_ms!)}>
                      {msToTimecode(c.timecode_ms)}
                    </button>
                  )}{' '}
                  <span className="text-[12px] text-muted">· {formatRelative(c.created_at)}{c.version_label ? ` · ${c.version_label}` : ''}</span>
                </p>
                <p className="mt-0.5 whitespace-pre-wrap text-ink">{c.body}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted">Chưa có nhận xét.</p>
      )}
      {onAdd && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!body.trim()) return;
            onAdd(body.trim(), getCurrentMs?.() ?? 0);
            setBody('');
          }}
        >
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="Thêm nhận xét tại thời điểm đang phát…" className="min-h-[64px]" aria-label="Nhận xét" />
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1 font-mono text-[12px] text-muted"><Clock className="size-3.5" /> gắn mốc {msToTimecode(getCurrentMs?.() ?? 0)}</span>
            <Button size="sm" variant="primary" type="submit" loading={adding} disabledReason={disabledReason ?? (body.trim() ? null : 'Nhập nội dung nhận xét')}>
              Gửi nhận xét
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export type VersionOption = { id: string; version_number: number; label?: string | null; status: string; created_at?: string; is_current?: boolean };

export function VersionPicker({ versions, value, onChange }: { versions: VersionOption[]; value: string | null | undefined; onChange: (id: string) => void }) {
  if (!versions.length) return <p className="text-[13px] text-muted">Chưa có phiên bản.</p>;
  return (
    <div role="radiogroup" className="flex flex-col gap-2">
      {[...versions].sort((a, b) => b.version_number - a.version_number).map((v) => (
        <button
          key={v.id}
          type="button"
          role="radio"
          aria-checked={value === v.id}
          onClick={() => onChange(v.id)}
          className={cx('flex items-center gap-3 rounded-input border px-3 py-2 text-left text-sm', value === v.id ? 'border-primary bg-blue-50/60' : 'border-line hover:bg-slate-50')}
        >
          <span className={cx('size-4 shrink-0 rounded-full border-2', value === v.id ? 'border-primary bg-primary shadow-[inset_0_0_0_3px_white]' : 'border-slate-300')} />
          <span className="font-semibold">v{v.version_number}</span>
          <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{v.label ?? ''}{v.is_current ? ' · bản hiện hành' : ''}</span>
          <StatusBadge kind="video_version" status={v.status} />
        </button>
      ))}
    </div>
  );
}

/**
 * Bảng quyết định duyệt: từ chối và yêu cầu sửa bắt buộc có lý do.
 * Nút bị khoá kèm lý do khi người dùng không có quyền hoặc payload không hợp lệ.
 */
export function ApprovalPanel({ versionLabel, decision, onDecide, deciding, disabledReason }: {
  versionLabel: string;
  decision?: string | null;
  onDecide: (d: 'approved' | 'changes_requested' | 'rejected', reason?: string) => void;
  deciding?: boolean;
  disabledReason?: string | null;
}) {
  const [mode, setMode] = useState<null | 'changes_requested' | 'rejected'>(null);
  const [reason, setReason] = useState('');
  return (
    <div className="flex flex-col gap-3">
      {decision && decision !== 'pending' && (
        <div className="flex items-center gap-2 text-[13px] text-muted">
          Quyết định hiện tại: <StatusBadge kind="approval" status={decision} />
        </div>
      )}
      {mode ? (
        <div className="flex flex-col gap-2">
          <label className="text-[13px] font-medium" htmlFor="approval-reason">{mode === 'rejected' ? 'Lý do từ chối' : 'Nội dung cần sửa'} <span className="text-danger">*</span></label>
          <Textarea id="approval-reason" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setMode(null)}>Quay lại</Button>
            <Button variant={mode === 'rejected' ? 'danger' : 'primary'} loading={deciding} disabledReason={reason.trim().length < 3 ? 'Nhập lý do (ít nhất 3 ký tự)' : null} onClick={() => onDecide(mode, reason.trim())}>
              {mode === 'rejected' ? 'Xác nhận từ chối' : 'Gửi yêu cầu sửa'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="sticky bottom-0 flex flex-wrap gap-2 bg-surface md:static">
          <Button variant="primary" className="flex-1" icon={<CheckCircle2 className="size-4" />} loading={deciding} disabledReason={disabledReason} onClick={() => onDecide('approved')}>
            Duyệt bản này ({versionLabel})
          </Button>
          <Button className="flex-1" disabledReason={disabledReason} onClick={() => { setReason(''); setMode('changes_requested'); }}>
            Yêu cầu sửa
          </Button>
          <Button variant="danger" className="flex-1" disabledReason={disabledReason} onClick={() => { setReason(''); setMode('rejected'); }}>
            Từ chối
          </Button>
        </div>
      )}
    </div>
  );
}

export type StepItem = {
  id: string;
  step_key: string;
  label: string;
  attempt: number;
  status: string;
  started_at?: string | null;
  finished_at?: string | null;
  cost_minor?: number | null;
  currency?: string | null;
  error?: { code?: string; message?: string; needs_reconciliation?: boolean } | null;
  provider?: string | null;
  attempts_total?: number;
};

const STEP_ICON: Record<string, ReactNode> = {
  succeeded: <CheckCircle2 className="size-5 text-success" />,
  failed: <XCircle className="size-5 text-danger" />,
  running: <CircleDashed className="size-5 animate-spin text-primary" />,
  pending: <CircleDashed className="size-5 text-slate-300" />,
  skipped: <SkipForward className="size-5 text-slate-400" />,
  canceled: <Ban className="size-5 text-slate-400" />,
};

/** Dòng thời gian các bước của một lần chạy: trạng thái, thời gian, chi phí, lỗi, thử lại. */
export function AgentRunTimeline({ steps, onRetry, retrying, retryDisabledReason, onSelect, selectedId }: {
  steps: StepItem[] | undefined;
  onRetry?: (stepKey: string) => void;
  retrying?: string | null;
  retryDisabledReason?: string | null;
  onSelect?: (s: StepItem) => void;
  selectedId?: string | null;
}) {
  if (!steps?.length) return <EmptyState title="Chưa có bước nào" />;
  return (
    <ol className="relative space-y-1">
      {steps.map((s, i) => {
        const dur = s.started_at && s.finished_at ? new Date(s.finished_at).getTime() - new Date(s.started_at).getTime() : null;
        return (
          <li key={s.id} className={cx('relative flex gap-3 rounded-input px-2 py-2', onSelect && 'cursor-pointer hover:bg-slate-50', selectedId === s.id && 'bg-blue-50/60')} onClick={() => onSelect?.(s)}>
            {i < steps.length - 1 && <span className="absolute top-9 left-[19px] h-[calc(100%-24px)] w-px bg-line" aria-hidden />}
            <span className="relative z-10 bg-surface">{STEP_ICON[s.status] ?? STEP_ICON.pending}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-ink">{s.label}</span>
                <span className="font-mono text-[11px] text-muted">{s.step_key}</span>
                {s.attempt > 1 && <span className="rounded bg-slate-100 px-1.5 text-[11px] text-muted">lần {s.attempt}</span>}
                <StatusBadge kind="step_run" status={s.status} />
              </div>
              <p className="mt-0.5 text-[12px] text-muted">
                {dur != null ? formatDuration(dur) : s.status === 'running' ? 'đang chạy…' : ''}
                {s.cost_minor != null && ` · ${formatMoney(s.cost_minor, s.currency ?? 'VND')}`}
                {s.provider && ` · ${s.provider}`}
              </p>
              {s.error?.message && (
                <p className="mt-1 rounded bg-red-50 px-2 py-1 text-[12px] text-danger">
                  {s.error.message}
                  {s.error.needs_reconciliation && ' · cần đối soát với nhà cung cấp trước khi gửi lại'}
                </p>
              )}
            </div>
            {s.status === 'failed' && onRetry && (
              <Button size="sm" icon={<RotateCcw className="size-3.5" />} loading={retrying === s.step_key} disabledReason={retryDisabledReason} onClick={(e) => { e.stopPropagation(); onRetry(s.step_key); }}>
                Thử lại
              </Button>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export { Pause };
