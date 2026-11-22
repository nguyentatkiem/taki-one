import type { VideoCard } from '@tva/contracts';
import { Badge, Button, Checkbox, cx, Field, formatMoney, Input, Modal, Select, Textarea, useToast } from '@tva/ui';
import { AlertTriangle, CircleDashed, Loader2, PauseCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, errorText, newIdempotencyKey, useApi } from '../../lib/api';
import { useKeepGlobal } from '../../lib/filters';
import { useDenyReason } from '../../lib/session';

export const STAGE_META: Record<string, { label: string; color: string }> = {
  idea: { label: 'Ý tưởng', color: 'text-sky-700 bg-sky-50 border-sky-200' },
  script: { label: 'Kịch bản', color: 'text-violet-700 bg-violet-50 border-violet-200' },
  assets: { label: 'Tài nguyên', color: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  generating: { label: 'Tạo video', color: 'text-blue-700 bg-blue-50 border-blue-200' },
  editing: { label: 'Dựng', color: 'text-orange-700 bg-orange-50 border-orange-200' },
  checking: { label: 'Kiểm tra', color: 'text-indigo-700 bg-indigo-50 border-indigo-200' },
  awaiting_review: { label: 'Chờ duyệt', color: 'text-rose-700 bg-rose-50 border-rose-200' },
  done: { label: 'Hoàn tất', color: 'text-green-700 bg-green-50 border-green-200' },
};

/** Trạng thái thực thi hiển thị riêng với giai đoạn: đang chạy, lỗi, tạm dừng. */
export function ExecChip({ card }: { card: Pick<VideoCard, 'exec_state' | 'run' | 'version'> }) {
  if (card.exec_state === 'running') {
    const pct = card.run.total ? Math.round((card.run.done / card.run.total) * 100) : null;
    return (
      <Badge tone="info" className="gap-1">
        <Loader2 className="size-3 animate-spin" aria-hidden /> Đang chạy{pct != null ? ` (${pct}%)` : ''}
      </Badge>
    );
  }
  if (card.exec_state === 'failed') return <Badge tone="danger" className="gap-1"><AlertTriangle className="size-3" aria-hidden /> Lỗi cần xử lý</Badge>;
  if (card.exec_state === 'paused') return <Badge tone="warning" className="gap-1"><PauseCircle className="size-3" aria-hidden /> Tạm dừng</Badge>;
  if (card.version.qa_blockers > 0) return <Badge tone="danger">QA có lỗi chặn</Badge>;
  return <Badge tone="muted" className="gap-1"><CircleDashed className="size-3" aria-hidden /> Đứng yên</Badge>;
}

export function costText(cost: { currency: string; amount_minor: number }[] | undefined, empty = 'Chưa phát sinh') {
  if (!cost?.length) return empty;
  return cost.map((c) => formatMoney(c.amount_minor, c.currency)).join(' + ');
}

export function mmss(ms: number | null | undefined) {
  if (ms == null) return '--:--';
  const s = Math.round(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Danh sách tra cứu dùng trong form và bộ lọc (kênh, agent, thương hiệu, cơ hội). */
export function useLookups(opts: { opportunities?: boolean } = {}) {
  const channels = useApi<any[]>(['g4', 'lookup', 'channels'], '/channels?limit=100');
  const agents = useApi<any[]>(['g4', 'lookup', 'agents'], '/agents?limit=100');
  const brands = useApi<any[]>(['g4', 'lookup', 'brands'], '/brands?limit=100');
  const opps = useApi<any[]>(['g4', 'lookup', 'opps'], opts.opportunities ? '/opportunities?limit=100' : null);
  const arr = (x: unknown) => (Array.isArray(x) ? x : Array.isArray((x as any)?.items) ? (x as any).items : []);
  return {
    channels: arr(channels.data).map((c: any) => ({ value: c.id, label: c.name, platform: c.platform, status: c.status })),
    agents: arr(agents.data).filter((a: any) => !a.archived_at).map((a: any) => ({ value: a.id, label: a.name, status: a.status })),
    brands: arr(brands.data).map((b: any) => ({ value: b.id, label: b.name })),
    opportunities: arr(opps.data).map((o: any) => ({ value: o.id, label: o.title ?? o.topic ?? o.id })),
    loading: channels.isPending || agents.isPending,
  };
}

/** Form tạo video: thủ công hoặc từ cơ hội; ước tính chi phí trước khi chạy; khoá chống gửi lặp. */
export function CreateVideoModal({ open, onClose, initial }: { open: boolean; onClose: () => void; initial?: { opportunity_id?: string; title?: string; channel_id?: string } }) {
  const toast = useToast();
  const nav = useNavigate();
  const keep = useKeepGlobal();
  const deny = useDenyReason();
  const lk = useLookups({ opportunities: true });
  const empty = { title: '', channel_id: '', agent_id: '', opportunity_id: '', goal: '', topic: '', audience: '', cta: '', variants: '1', start: false };
  const [f, setF] = useState({ ...empty, ...initial });
  const [key, setKey] = useState(() => newIdempotencyKey('video'));
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setF({ ...empty, ...initial });
      setKey(newIdempotencyKey('video'));
      setErr(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const variants = Math.max(1, Math.min(10, Number(f.variants) || 1));
  const estimate = useApi<any>(['g4', 'estimate', f.agent_id, variants], f.agent_id ? `/videos/estimate?agent_id=${f.agent_id}&variants=${variants}` : null);
  const fe = err?.field_errors ?? {};
  const set = (patch: Partial<typeof f>) => setF((s) => ({ ...s, ...patch }));
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ videos: { id: string; code: string }[]; runs: string[] }>(
        '/videos',
        {
          title: f.title,
          channel_id: f.channel_id || undefined,
          agent_id: f.agent_id || null,
          opportunity_id: f.opportunity_id || null,
          goal: f.goal || null,
          brief: { topic: f.topic || undefined, audience: f.audience || undefined, cta: f.cta || undefined },
          variants,
          start: f.start && !!f.agent_id,
        },
        key,
      );
      toast({ tone: 'success', title: `Đã tạo ${r.videos.length} video`, body: r.runs.length ? `Đã xếp ${r.runs.length} lần chạy sản xuất vào hàng đợi` : 'Video ở giai đoạn Ý tưởng' });
      onClose();
      if (r.videos.length === 1) nav(keep(`/production/videos/${r.videos[0].id}`));
    } catch (e) {
      setErr(e as ApiError);
      if (!(e as ApiError).field_errors) toast({ tone: 'error', title: 'Chưa tạo được video', body: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const lines: any[] = estimate.data?.lines ?? [];
  const missing = lines.filter((l) => l.missing);
  return (
    <Modal
      open={open}
      onClose={() => !busy && onClose()}
      title="Tạo video"
      size="lg"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Huỷ</Button>
          <Button variant="primary" loading={busy} onClick={submit} disabledReason={deny('production.run', !f.title.trim() || !f.channel_id ? 'Nhập tiêu đề và chọn kênh' : null)}>
            {f.start && f.agent_id ? 'Tạo và chạy sản xuất' : 'Tạo video'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Tiêu đề" htmlFor="v-title" required error={fe.title} className="md:col-span-2">
          <Input id="v-title" value={f.title} onChange={(e) => set({ title: e.target.value })} maxLength={200} invalid={!!fe.title} />
        </Field>
        <Field label="Kênh đích" htmlFor="v-ch" required error={fe.channel_id} hint={!lk.channels.length ? 'Chưa có kênh nào trong phạm vi của bạn' : undefined}>
          <Select id="v-ch" value={f.channel_id} placeholder="Chọn kênh" options={lk.channels} onChange={(e) => set({ channel_id: e.target.value })} invalid={!!fe.channel_id} />
        </Field>
        <Field label="Agent sản xuất" htmlFor="v-ag" error={fe.agent_id} hint="Bỏ trống nếu chỉ tạo ý tưởng">
          <Select id="v-ag" value={f.agent_id} placeholder="Chưa chọn" options={lk.agents.map((a: any) => ({ ...a, label: a.status && a.status !== 'active' ? `${a.label} (${a.status})` : a.label }))} onChange={(e) => set({ agent_id: e.target.value })} />
        </Field>
        <Field label="Cơ hội nguồn" htmlFor="v-opp" error={fe.opportunity_id} hint="Brief của cơ hội được chép làm nền">
          <Select id="v-opp" value={f.opportunity_id} placeholder="Không có" options={lk.opportunities} onChange={(e) => set({ opportunity_id: e.target.value })} />
        </Field>
        <Field label="Số biến thể" htmlFor="v-var" error={fe.variants} hint="Mỗi biến thể là một video riêng">
          <Input id="v-var" type="number" min={1} max={10} value={f.variants} onChange={(e) => set({ variants: e.target.value })} />
        </Field>
        <Field label="Mục tiêu video" htmlFor="v-goal" error={fe.goal} className="md:col-span-2">
          <Textarea id="v-goal" value={f.goal} onChange={(e) => set({ goal: e.target.value })} className="min-h-[64px]" />
        </Field>
        <Field label="Chủ đề" htmlFor="v-topic" error={fe['brief.topic']}>
          <Input id="v-topic" value={f.topic} onChange={(e) => set({ topic: e.target.value })} />
        </Field>
        <Field label="Khán giả" htmlFor="v-aud" error={fe['brief.audience']}>
          <Input id="v-aud" value={f.audience} onChange={(e) => set({ audience: e.target.value })} />
        </Field>
        <Field label="Lời kêu gọi (CTA)" htmlFor="v-cta" error={fe['brief.cta']} className="md:col-span-2">
          <Input id="v-cta" value={f.cta} onChange={(e) => set({ cta: e.target.value })} />
        </Field>
      </div>
      <div className="mt-4 rounded-card border border-line bg-slate-50 p-3 text-[13px]">
        <Checkbox label="Chạy sản xuất ngay sau khi tạo" checked={f.start} disabled={!f.agent_id} onChange={(e) => set({ start: e.target.checked })} />
        {!f.agent_id && <p className="mt-1 text-muted">Chọn agent để chạy sản xuất và xem ước tính chi phí.</p>}
        {f.agent_id && (
          <div className="mt-2 space-y-1">
            {estimate.isPending ? (
              <p className="text-muted">Đang ước tính chi phí…</p>
            ) : estimate.error ? (
              <p className="text-danger">{estimate.error.message}</p>
            ) : (
              <>
                <p>
                  Ước tính trước khi chạy ({variants} biến thể, khoảng 4 cảnh mỗi video):{' '}
                  <b>{estimate.data?.totals?.length ? estimate.data.totals.map((t: any) => formatMoney(t.amount_minor, t.currency)).join(' + ') : '0đ'}</b>
                </p>
                {lines.some((l) => l.is_mock) && <p className="text-violet-700">Có bước dùng đơn giá mô phỏng (Demo).</p>}
                {missing.length > 0 && (
                  <p className="text-warning">Chưa có kết nối cho: {missing.map((m) => m.label).join(', ')}. Bước đó sẽ dừng nếu không có kịch bản viết tay.</p>
                )}
                <p className="text-muted">{estimate.data?.note}</p>
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Chọn agent cho thao tác chạy sản xuất (một hoặc hàng loạt). */
export function AgentPickModal({ open, onClose, onPick, title, busy }: { open: boolean; onClose: () => void; onPick: (agentId: string) => void; title: string; busy?: boolean }) {
  const lk = useLookups();
  const [agent, setAgent] = useState('');
  const active = useMemo(() => lk.agents.filter((a: any) => !a.status || a.status === 'active'), [lk.agents]);
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy} disabledReason={agent ? null : 'Chọn agent'} onClick={() => onPick(agent)}>Xác nhận</Button></>}>
      <Field label="Agent" htmlFor="pick-agent" hint={!active.length ? 'Chưa có agent đang hoạt động' : 'Chỉ agent đang hoạt động mới nhận việc mới'}>
        <Select id="pick-agent" value={agent} placeholder="Chọn agent" options={active} onChange={(e) => setAgent(e.target.value)} />
      </Field>
    </Modal>
  );
}

export function Thumb({ url, title, className, ratio = 'wide' }: { url: string | null | undefined; title: string; className?: string; ratio?: 'wide' | 'tall' }) {
  return (
    <div className={cx('relative overflow-hidden rounded-lg bg-gradient-to-br from-blue-600 to-slate-900', ratio === 'wide' ? 'aspect-[16/10]' : 'aspect-[9/16]', className)}>
      {url ? (
        <img src={url} alt="" loading="lazy" className="size-full object-cover" />
      ) : (
        <div className="flex size-full items-center justify-center p-2 text-center text-[11px] font-semibold text-white/80">{title}</div>
      )}
    </div>
  );
}
