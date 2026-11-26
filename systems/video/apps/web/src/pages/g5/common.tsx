import { Badge, Button, Field, Input, Modal, PlatformBadge, Select, Textarea, useToast } from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, errorText, newIdempotencyKey, useApi } from '../../lib/api';
import { useDenyReason } from '../../lib/session';

/** Cảnh báo khi đóng tab lúc còn nội dung chưa lưu (dùng trong modal, tránh nhiều useBlocker cùng trang). */
export function useBeforeUnload(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [active]);
}

/* ============ Múi giờ trong trình duyệt (dữ liệu luôn UTC) ============ */
function parts(date: Date, timeZone: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

export function offsetMinutes(date: Date, tz: string) {
  const p = parts(date, tz);
  return Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
}

/** "YYYY-MM-DDTHH:mm" theo múi giờ tz → Date UTC */
export function zonedToUtc(local: string, tz: string): Date {
  const [d, t = '00:00'] = local.split('T');
  const [y, mo, da] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, da, h, mi);
  let utc = guess - offsetMinutes(new Date(guess), tz) * 60_000;
  utc = guess - offsetMinutes(new Date(utc), tz) * 60_000;
  return new Date(utc);
}

/** Date → "YYYY-MM-DDTHH:mm" theo múi giờ tz */
export function utcToZoned(date: Date | string, tz: string): string {
  const p = parts(new Date(date), tz);
  const z = (n: number) => String(n).padStart(2, '0');
  return `${p.y}-${z(p.m)}-${z(p.d)}T${z(p.h)}:${z(p.mi)}`;
}

const WEEKDAYS = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
export function weekdayOf(localDate: string) {
  const [y, m, d] = localDate.slice(0, 10).split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** "2026-11-25T20:00" → "Thứ Ba, 25/11/2026 20:00" */
export function fmtLocal(local: string | null | undefined, withWeekday = true) {
  if (!local) return 'Chưa đặt giờ';
  const [d, t] = local.split('T');
  const [y, m, da] = d.split('-');
  return `${withWeekday ? weekdayOf(local) + ', ' : ''}${da}/${m}/${y} ${t?.slice(0, 5) ?? ''}`.trim();
}

export function waitText(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} phút`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} giờ ${m % 60} phút`;
  return `${Math.floor(h / 24)} ngày ${h % 24} giờ`;
}

export const TIMEZONES = ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'UTC'];

export function tzLabel(tz: string) {
  const off = offsetMinutes(new Date(), tz);
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${tz} (GMT${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')})`;
}

export const GATE_TEXT: Record<string, string> = { idea: 'Ý tưởng', video: 'Video', publication: 'Bản đăng' };

export function GateBadge({ gate }: { gate: string }) {
  const tone = gate === 'video' ? 'info' : gate === 'publication' ? 'success' : 'neutral';
  return <Badge tone={tone}>{GATE_TEXT[gate] ?? gate}</Badge>;
}

export function QaBadge({ qa }: { qa?: { status: string; blockers: number; warnings: number } | null }) {
  if (!qa) return <Badge tone="muted">Chưa kiểm tra</Badge>;
  if (qa.status === 'fail') return <Badge tone="danger" dot>Không đạt ({qa.blockers} lỗi chặn)</Badge>;
  if (qa.status === 'warn') return <Badge tone="warning" dot>Cần kiểm tra ({qa.warnings})</Badge>;
  if (qa.status === 'unknown') return <Badge tone="muted" dot>Chưa đủ dữ liệu</Badge>;
  return <Badge tone="success" dot>Đạt</Badge>;
}

export type PubChannel = {
  id: string;
  name: string;
  platform: string;
  timezone: string;
  status: string;
  can_direct: boolean;
  direct_reason: string | null;
  reschedule_window_minutes: number;
  connection: { id: string; provider: string; status: string; is_mock: boolean } | null;
};

/**
 * Tạo bản đăng cho phiên bản đã duyệt. Giờ nhập theo múi giờ kênh, server lưu UTC.
 * Không có quyền đăng trực tiếp thì chỉ cho chế độ thủ công (xuất gói).
 */
export function CreatePublicationModal({ open, onClose, presetVersionId, presetChannelId, onCreated }: {
  open: boolean;
  onClose: () => void;
  presetVersionId?: string | null;
  presetChannelId?: string | null;
  onCreated?: (r: { id: string; status: string; needs_approval: boolean }) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const deny = useDenyReason();
  const versions = useApi<any[]>(['g5', 'eligible-versions'], open ? '/publications/eligible-versions' : null);
  const channels = useApi<PubChannel[]>(['g5', 'pub-channels'], open ? '/publications/channels' : null);
  const [form, setForm] = useState({ version: '', channel: '', mode: 'manual' as 'manual' | 'direct', local: '', caption: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [idemKey, setIdemKey] = useState(() => newIdempotencyKey('pub'));
  const [dirty, setDirty] = useState(false);
  useBeforeUnload(open && dirty);
  const close = () => {
    if (dirty && !busy && !window.confirm('Bạn có thay đổi chưa lưu. Đóng sẽ mất nội dung đã nhập.')) return;
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setDirty(false);
    setIdemKey(newIdempotencyKey('pub'));
    setForm({ version: presetVersionId ?? '', channel: presetChannelId ?? '', mode: 'manual', local: '', caption: '' });
  }, [open, presetVersionId, presetChannelId]);

  const version = versions.data?.find((v) => v.version_id === form.version);
  useEffect(() => {
    if (version && !form.channel && version.channel_id) setForm((f) => ({ ...f, channel: version.channel_id }));
  }, [version, form.channel]);
  const channel = channels.data?.find((c) => c.id === form.channel);
  useEffect(() => {
    if (channel && form.mode === 'direct' && !channel.can_direct) setForm((f) => ({ ...f, mode: 'manual' }));
  }, [channel, form.mode]);

  const captionDiffers = form.caption.trim() !== '' && form.caption.trim() !== (version?.caption ?? '').trim();
  const channelDiffers = !!version && !!form.channel && version.channel_id && version.channel_id !== form.channel;
  const versionOptions = useMemo(() => (versions.data ?? []).map((v) => ({ value: v.version_id, label: `${v.code} · v${v.version_number} · ${v.title}` })), [versions.data]);

  const upd = (patch: Partial<typeof form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setDirty(true);
  };

  const submit = async () => {
    const fe: Record<string, string> = {};
    if (!form.version) fe.video_version_id = 'Chọn phiên bản đã duyệt';
    if (!form.channel) fe.channel_id = 'Chọn kênh đăng';
    if (!form.local) fe.scheduled_local = 'Chọn giờ đăng';
    setErrors(fe);
    if (Object.keys(fe).length || busy) return;
    setBusy(true);
    try {
      const r = await api.post(
        '/publications',
        { video_version_id: form.version, channel_id: form.channel, mode: form.mode, scheduled_local: form.local, caption: form.caption.trim() ? form.caption : null },
        idemKey,
      );
      toast({
        tone: r.needs_approval ? 'warning' : 'success',
        title: r.needs_approval ? 'Đã tạo bản đăng, chờ duyệt bản đăng' : r.status === 'scheduled' ? 'Đã lên lịch đăng' : 'Đã tạo bản đăng nháp',
        body: r.needs_approval ? 'Caption hoặc kênh khác nội dung đã duyệt nên cần duyệt riêng bản đăng.' : form.mode === 'manual' ? 'Chế độ thủ công: xuất gói và xác nhận URL sau khi đăng.' : undefined,
      });
      qc.invalidateQueries({ queryKey: ['g5'] });
      setDirty(false);
      onCreated?.(r);
      onClose();
    } catch (e) {
      const err = e as ApiError;
      if (err.field_errors) setErrors(err.field_errors);
      toast({ tone: 'error', title: 'Chưa tạo được bản đăng', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="Tạo bản đăng"
      size="md"
      footer={
        <>
          <Button onClick={close} disabled={busy}>Huỷ</Button>
          <Button variant="primary" loading={busy} disabledReason={deny('publications.schedule')} onClick={submit}>
            {form.mode === 'direct' ? 'Hẹn đăng trực tiếp' : 'Lên lịch đăng thủ công'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Phiên bản video đã duyệt" required htmlFor="pub-version" error={errors.video_version_id} hint={versions.data && !versions.data.length ? 'Chưa có phiên bản nào được duyệt và đang là bản hiện hành.' : undefined}>
          <Select id="pub-version" value={form.version} placeholder={versions.isLoading ? 'Đang tải…' : 'Chọn phiên bản'} options={versionOptions} onChange={(e) => upd({ version: e.target.value, channel: '' })} invalid={!!errors.video_version_id} />
        </Field>
        <Field label="Kênh đăng" required htmlFor="pub-channel" error={errors.channel_id} hint={channelDiffers ? 'Kênh khác kênh đích đã duyệt: bản đăng sẽ cần duyệt lại.' : undefined}>
          <Select id="pub-channel" value={form.channel} placeholder="Chọn kênh" options={(channels.data ?? []).map((c) => ({ value: c.id, label: `${c.name}${c.status !== 'active' ? ' (mất kết nối)' : ''}` }))} onChange={(e) => upd({ channel: e.target.value })} invalid={!!errors.channel_id} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-[13px] font-medium">Cách đăng</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" name="pub-mode" checked={form.mode === 'manual'} onChange={() => upd({ mode: 'manual' })} className="mt-1" />
            <span><b>Thủ công</b>: xuất gói video, caption, checklist; người vận hành đăng rồi nhập URL để xác nhận.</span>
          </label>
          <label className={`flex items-start gap-2 text-sm ${channel && !channel.can_direct ? 'opacity-60' : ''}`} title={channel?.direct_reason ?? undefined}>
            <input type="radio" name="pub-mode" disabled={!channel?.can_direct} checked={form.mode === 'direct'} onChange={() => upd({ mode: 'direct' })} className="mt-1" />
            <span>
              <b>Đăng trực tiếp</b> qua kết nối đã xác minh.
              {channel && !channel.can_direct && <span className="block text-[12px] text-warning">{channel.direct_reason}</span>}
              {channel?.connection?.is_mock && channel.can_direct && <span className="block text-[12px] text-violet-700">Kết nối mô phỏng (Demo): không đăng thật.</span>}
            </span>
          </label>
          {errors.mode && <p className="text-[12px] text-danger">{errors.mode}</p>}
        </fieldset>
        <Field label="Giờ đăng" required htmlFor="pub-time" error={errors.scheduled_local} hint={channel ? `Theo giờ kênh: ${tzLabel(channel.timezone)}` : 'Chọn kênh để biết múi giờ'}>
          <Input id="pub-time" type="datetime-local" value={form.local} onChange={(e) => upd({ local: e.target.value })} invalid={!!errors.scheduled_local} />
        </Field>
        <Field label="Caption riêng cho bản đăng (tuỳ chọn)" htmlFor="pub-caption" hint={captionDiffers ? 'Caption khác bản đã duyệt: bản đăng sẽ cần duyệt riêng.' : 'Để trống để dùng caption đã duyệt của phiên bản.'}>
          <Textarea id="pub-caption" value={form.caption} placeholder={version?.caption ?? ''} onChange={(e) => upd({ caption: e.target.value })} />
        </Field>
        {channel && (
          <p className="flex items-center gap-2 text-[12px] text-muted">
            <PlatformBadge platform={channel.platform} /> Khoảng cách tối thiểu giữa hai bài cùng kênh: 60 phút. Đổi lịch trong {channel.reschedule_window_minutes} phút giữ nguyên phê duyệt.
          </p>
        )}
      </div>
    </Modal>
  );
}
