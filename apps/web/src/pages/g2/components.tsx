import {
  ANALYSIS_KIND_LABELS, ANALYSIS_KINDS, CONFIDENCE_LABELS, COMPETITOR_SCHEDULES, normalizeSourceUrl, PLATFORM_LABELS, RADAR_PLATFORMS, SCHEDULE_LABELS, SOURCE_STATUS_LABELS,
} from '@tva/contracts';
import { Badge, Button, cx, Field, formatCompact, formatDateTime, formatMoney, Input, Modal, Select, Tabs, Textarea, useToast } from '@tva/ui';
import { Play } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, errorText, request, useApi } from '../../lib/api';

/* ===================== Hiển thị ===================== */

export function Thumb({ title, platform, duration, url, className }: { title?: string | null; platform?: string; duration?: number | null; url?: string | null; className?: string }) {
  const grad = platform === 'tiktok' ? 'from-slate-800 to-slate-600' : platform === 'facebook' ? 'from-blue-700 to-blue-500' : platform === 'youtube' ? 'from-red-700 to-red-500' : 'from-slate-600 to-slate-400';
  return (
    <div className={cx('relative shrink-0 overflow-hidden rounded-lg bg-gradient-to-br text-white', grad, className ?? 'h-12 w-20')} aria-hidden>
      {url ? <img src={url} alt="" className="size-full object-cover" /> : <div className="flex size-full items-center justify-center p-1 text-center text-[9px] leading-tight font-semibold opacity-90"><span className="line-clamp-3">{title ?? ''}</span></div>}
      {duration != null && (
        <span className="absolute right-1 bottom-1 flex items-center gap-0.5 rounded bg-black/70 px-1 text-[10px]">
          <Play className="size-2.5" /> {Math.floor(duration / 60)}:{String(duration % 60).padStart(2, '0')}
        </span>
      )}
    </div>
  );
}

export function SourceStatus({ status, error }: { status: string; error?: string | null }) {
  const m = SOURCE_STATUS_LABELS[status] ?? { label: status, tone: 'muted' as const };
  return (
    <span title={error ?? undefined}>
      <Badge tone={m.tone} dot>{m.label}</Badge>
    </span>
  );
}

/** Ô điểm 0–100; null hiển thị "Chưa đủ dữ liệu" kèm lý do. */
export function ScoreChip({ value, reason, label }: { value: number | null | undefined; reason?: string | null; label?: string }) {
  if (value == null) {
    return (
      <span title={reason ?? 'Chưa đủ dữ liệu'} className="inline-flex min-w-[52px] flex-col items-center rounded-md bg-slate-100 px-2 py-1 text-center text-[11px] leading-tight text-muted">
        Chưa đủ<br />dữ liệu
      </span>
    );
  }
  const tone = value >= 70 ? 'bg-green-50 text-success border-green-200' : value >= 50 ? 'bg-amber-50 text-warning border-amber-200' : 'bg-slate-50 text-slate-600 border-slate-200';
  return (
    <span title={reason ?? label} className={cx('inline-flex min-w-[44px] justify-center rounded-md border px-2 py-1 text-[15px] font-bold', tone)}>
      {Math.round(value)}
    </span>
  );
}

export function ConfidenceBadge({ level }: { level?: string | null }) {
  if (!level) return <Badge tone="muted">Chưa đánh giá</Badge>;
  const tone = level === 'high' ? 'success' : level === 'medium' ? 'warning' : 'muted';
  return <Badge tone={tone} dot>{CONFIDENCE_LABELS[level] ?? level}</Badge>;
}

export function windowLabel(end?: string | null, start?: string | null) {
  if (!end) return 'Chưa đặt cửa sổ';
  const ms = new Date(end).getTime() - Date.now();
  if (ms <= 0) return 'Hết thời điểm';
  const days = ms / 86_400_000;
  const startTxt = start && new Date(start).getTime() > Date.now() ? `từ ${formatDateTime(start)} ` : '';
  if (days < 1) return `${startTxt}còn ${Math.max(1, Math.round(ms / 3_600_000))} giờ`;
  return `${startTxt}trong ${Math.ceil(days)} ngày tới`;
}

export const platformOptions = RADAR_PLATFORMS.map((p) => ({ value: p, label: PLATFORM_LABELS[p] ?? p }));
export const scheduleOptions = COMPETITOR_SCHEDULES.map((s) => ({ value: s, label: SCHEDULE_LABELS[s] }));

/* ===================== Biểu đồ đường SVG ===================== */

export type Point = { t: string | Date; v: number | null; label?: string };

/**
 * Biểu đồ diễn biến theo thời gian. Điểm null (không có số liệu) bị bỏ qua, không vẽ thành 0.
 */
export function LineChart({ points, height = 220, emptyText = 'Chưa có số liệu quan sát', valueLabel = 'Lượt xem' }: { points: Point[]; height?: number; emptyText?: string; valueLabel?: string }) {
  const valid = points.filter((p) => p.v != null) as { t: string | Date; v: number; label?: string }[];
  const [hover, setHover] = useState<number | null>(null);
  if (!valid.length) return <div className="flex items-center justify-center rounded-input bg-slate-50 text-[13px] text-muted" style={{ height }}>{emptyText}</div>;
  const W = 640;
  const H = height;
  const pad = { l: 56, r: 16, t: 14, b: 28 };
  const xs = valid.map((p) => new Date(p.t).getTime());
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...valid.map((p) => p.v)) * 1.08 || 1;
  const sx = (x: number) => pad.l + (maxX === minX ? (W - pad.l - pad.r) / 2 : ((x - minX) / (maxX - minX)) * (W - pad.l - pad.r));
  const sy = (y: number) => H - pad.b - (y / maxY) * (H - pad.t - pad.b);
  const d = valid.map((p, i) => `${i ? 'L' : 'M'}${sx(xs[i]).toFixed(1)},${sy(p.v).toFixed(1)}`).join(' ');
  const area = `${d} L${sx(xs[xs.length - 1]).toFixed(1)},${H - pad.b} L${sx(xs[0]).toFixed(1)},${H - pad.b} Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => maxY * f);
  const xTicks = valid.length <= 6 ? valid.map((_, i) => i) : [0, Math.floor(valid.length / 3), Math.floor((2 * valid.length) / 3), valid.length - 1];
  const fmtX = (t: number) => new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
  return (
    <figure className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${valueLabel} theo thời gian, ${valid.length} mốc quan sát`}>
        {ticks.map((y, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={sy(y)} y2={sy(y)} stroke="#E2E8F0" strokeDasharray={i ? '3 3' : undefined} />
            <text x={pad.l - 8} y={sy(y) + 4} textAnchor="end" fontSize="11" fill="#64748B">{formatCompact(Math.round(y))}</text>
          </g>
        ))}
        {xTicks.map((i) => (
          <text key={i} x={sx(xs[i])} y={H - 8} textAnchor="middle" fontSize="11" fill="#64748B">{fmtX(xs[i])}</text>
        ))}
        <path d={area} fill="#2563EB" fillOpacity="0.08" />
        <path d={d} fill="none" stroke="#2563EB" strokeWidth="2.2" strokeLinejoin="round" />
        {valid.map((p, i) => (
          <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0}>
            <circle cx={sx(xs[i])} cy={sy(p.v)} r={hover === i ? 5 : 3.2} fill="#fff" stroke="#2563EB" strokeWidth="2" />
            <circle cx={sx(xs[i])} cy={sy(p.v)} r={12} fill="transparent" />
          </g>
        ))}
        {hover != null && (
          <g pointerEvents="none">
            <rect x={Math.min(W - 170, Math.max(pad.l, sx(xs[hover]) - 80))} y={Math.max(2, sy(valid[hover].v) - 52)} width="160" height="42" rx="6" fill="#fff" stroke="#E2E8F0" />
            <text x={Math.min(W - 160, Math.max(pad.l + 10, sx(xs[hover]) - 70))} y={Math.max(18, sy(valid[hover].v) - 34)} fontSize="11" fill="#64748B">{fmtX(xs[hover])}</text>
            <text x={Math.min(W - 160, Math.max(pad.l + 10, sx(xs[hover]) - 70))} y={Math.max(34, sy(valid[hover].v) - 18)} fontSize="12" fontWeight="600" fill="#111827">{valueLabel}: {valid[hover].v.toLocaleString('vi-VN')}</text>
          </g>
        )}
      </svg>
    </figure>
  );
}

/* ===================== Modal: thêm đối thủ ===================== */

export function AddCompetitorModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [tab, setTab] = useState<'one' | 'many'>('one');
  const [f, setF] = useState({ url: '', platform: '', name: '', niche: '', group_name: '', tags: '', schedule: 'daily' });
  const [lines, setLines] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const toast = useToast();
  const preview = useMemo(() => (f.url.trim() ? normalizeSourceUrl(f.url, f.platform || null) : null), [f.url, f.platform]);
  const reset = () => {
    setF({ url: '', platform: '', name: '', niche: '', group_name: '', tags: '', schedule: 'daily' });
    setLines('');
    setErr(null);
    setResult(null);
  };
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      if (tab === 'one') {
        const res = await fetchPost('/radar/sources', {
          url: f.url, platform: f.platform || undefined, name: f.name || undefined, niche: f.niche || undefined, group_name: f.group_name || undefined,
          tags: f.tags ? f.tags.split(',').map((t) => t.trim()).filter(Boolean) : undefined, schedule: f.schedule,
        });
        toast({ tone: res.meta.already_tracked ? 'info' : 'success', title: String(res.meta.message ?? 'Đã lưu') });
        reset();
        onDone();
        onClose();
      } else {
        const res = await fetchPost('/radar/competitors/import', { lines: lines.split('\n').map((l) => l.trim()).filter(Boolean), niche: f.niche || undefined, group_name: f.group_name || undefined, schedule: f.schedule });
        setResult(`Thêm mới ${res.meta.created}, đã theo dõi từ trước ${res.meta.already_tracked}, lỗi ${res.meta.failed}`);
        const failed = (res.data as any[]).filter((x) => !x.ok);
        if (failed.length) setLines(failed.map((x) => x.line).join('\n'));
        else setLines('');
        onDone();
      }
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Thêm đối thủ để theo dõi" footer={<><Button onClick={onClose} disabled={busy}>Đóng</Button><Button variant="primary" loading={busy} onClick={submit} disabledReason={tab === 'one' ? (f.url.trim() ? null : 'Nhập URL hoặc @handle') : lines.trim() ? null : 'Nhập ít nhất một dòng'}>{tab === 'one' ? 'Thêm nguồn' : 'Nhập danh sách'}</Button></>}>
      <Tabs className="mb-4" value={tab} onChange={(v) => { setTab(v); setErr(null); setResult(null); }} tabs={[{ value: 'one', label: 'Một nguồn' }, { value: 'many', label: 'Nhập danh sách' }]} />
      <div className="grid gap-3 sm:grid-cols-2">
        {tab === 'one' ? (
          <>
            <Field label="URL kênh hoặc @handle" required className="sm:col-span-2" error={err?.field_errors?.url} hint={preview ? `Chuẩn hoá: ${preview.normalized_url} (${PLATFORM_LABELS[preview.platform] ?? preview.platform})` : 'Ví dụ: https://www.tiktok.com/@tenkenh'}>
              <Input value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} invalid={!!err?.field_errors?.url} autoFocus />
            </Field>
            <Field label="Nền tảng" error={err?.field_errors?.platform}>
              <Select value={f.platform} placeholder="Tự nhận theo URL" options={platformOptions} onChange={(e) => setF({ ...f, platform: e.target.value })} />
            </Field>
            <Field label="Tên hiển thị"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          </>
        ) : (
          <Field label="Mỗi dòng một URL hoặc @handle" required className="sm:col-span-2" hint="Tối đa 200 dòng; dòng lỗi được giữ lại để sửa">
            <Textarea value={lines} onChange={(e) => setLines(e.target.value)} className="min-h-[140px] font-mono text-[13px]" />
          </Field>
        )}
        <Field label="Ngách"><Input value={f.niche} onChange={(e) => setF({ ...f, niche: e.target.value })} /></Field>
        <Field label="Nhóm theo dõi"><Input value={f.group_name} onChange={(e) => setF({ ...f, group_name: e.target.value })} /></Field>
        {tab === 'one' && <Field label="Nhãn (phân cách dấu phẩy)"><Input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>}
        <Field label="Lịch thu thập"><Select value={f.schedule} options={scheduleOptions} onChange={(e) => setF({ ...f, schedule: e.target.value })} /></Field>
      </div>
      <p className="mt-3 text-[12px] text-muted">Nguồn mới ở trạng thái <b>Chờ xác thực</b> tới khi adapter thu thập thành công. Chưa có kết nối thì hệ thống không tự sinh số liệu.</p>
      {result && <p className="mt-3 rounded-input bg-blue-50 px-3 py-2 text-[13px] text-primary">{result}</p>}
      {err && !err.field_errors && <p role="alert" className="mt-3 rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{errorText(err)}</p>}
    </Modal>
  );
}

/** POST trả cả meta (thông báo "đã theo dõi", số thành công/thất bại). */
function fetchPost(path: string, body: unknown) {
  return request<any>(path, { method: 'POST', body });
}

/* ===================== Modal: nhập snapshot thủ công ===================== */

export function SnapshotModal({ open, onClose, referenceId, onDone }: { open: boolean; onClose: () => void; referenceId: string; onDone: () => void }) {
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const [f, setF] = useState({ observed_at: now, views: '', likes: '', comments: '', shares: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const toast = useToast();
  const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(/\D/g, '')));
  return (
    <Modal open={open} onClose={onClose} title="Nhập snapshot thủ công" size="sm" footer={<><Button onClick={onClose} disabled={busy}>Huỷ</Button><Button variant="primary" loading={busy} onClick={async () => {
      if (busy) return;
      setBusy(true); setErr(null);
      try {
        await api.post(`/radar/references/${referenceId}/snapshots`, { observed_at: new Date(f.observed_at).toISOString(), views: num(f.views), likes: num(f.likes), comments: num(f.comments), shares: num(f.shares), note: f.note || undefined });
        toast({ tone: 'success', title: 'Đã lưu snapshot (nguồn: nhập tay)' });
        onDone(); onClose();
      } catch (e) { setErr(e as ApiError); } finally { setBusy(false); }
    }}>Lưu snapshot</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Thời điểm quan sát" required className="col-span-2" error={err?.field_errors?.observed_at}><Input type="datetime-local" value={f.observed_at} onChange={(e) => setF({ ...f, observed_at: e.target.value })} /></Field>
        {(['views', 'likes', 'comments', 'shares'] as const).map((k) => (
          <Field key={k} label={{ views: 'Lượt xem', likes: 'Lượt thích', comments: 'Bình luận', shares: 'Chia sẻ' }[k]} error={err?.field_errors?.[k]} hint="Để trống nếu nguồn không có">
            <Input inputMode="numeric" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
          </Field>
        ))}
        <Field label="Ghi chú nguồn" className="col-span-2"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Ví dụ: chụp màn hình lúc 10:00" /></Field>
      </div>
      {err && !err.field_errors && <p role="alert" className="mt-3 text-[13px] text-danger">{errorText(err)}</p>}
    </Modal>
  );
}

/* ===================== Modal: yêu cầu phân tích ===================== */

export function AnalyzeModal({ open, onClose, referenceId, onDone }: { open: boolean; onClose: () => void; referenceId: string; onDone: () => void }) {
  const [kind, setKind] = useState<(typeof ANALYSIS_KINDS)[number]>('hook');
  const [estimate, setEstimate] = useState<any>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const getEstimate = async (k: string) => {
    setErr(null);
    setEstimate(null);
    try {
      const r = await api.post(`/radar/references/${referenceId}/analyze`, { kind: k, confirm: false });
      setEstimate(r.estimate);
    } catch (e) {
      setErr(e as ApiError);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Phân tích video tham chiếu" size="sm" footer={<><Button onClick={onClose}>Huỷ</Button><Button variant="primary" loading={busy} disabledReason={estimate ? null : 'Xem ước tính chi phí trước'} onClick={async () => {
      if (busy) return;
      setBusy(true);
      try {
        await api.post(`/radar/references/${referenceId}/analyze`, { kind, confirm: true });
        toast({ tone: 'success', title: 'Đã tạo tác vụ phân tích', body: 'Tiến độ cập nhật trong tab tương ứng' });
        onDone(); onClose();
      } catch (e) { setErr(e as ApiError); } finally { setBusy(false); }
    }}>Xác nhận phân tích</Button></>}>
      <Field label="Loại phân tích">
        <Select value={kind} options={ANALYSIS_KINDS.map((k) => ({ value: k, label: ANALYSIS_KIND_LABELS[k] }))} onChange={(e) => { setKind(e.target.value as any); setEstimate(null); }} />
      </Field>
      <div className="mt-3">
        <Button size="sm" onClick={() => getEstimate(kind)}>Ước tính chi phí</Button>
      </div>
      {estimate && (
        <div className="mt-3 rounded-input border border-line bg-slate-50 p-3 text-[13px]">
          <p>Chi phí ước tính: <b>{formatMoney(estimate.amount_minor, estimate.currency)}</b> ({estimate.basis})</p>
          <p className="mt-1 text-muted">Nhà cung cấp: {estimate.provider}{estimate.is_mock ? ' · kết quả mô phỏng, không phải phân tích thật' : ''}</p>
        </div>
      )}
      {err && <p role="alert" className="mt-3 rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{errorText(err)}{err.code === 'capability_missing' ? '. Bật bộ sinh văn bản ở Cài đặt › Kết nối.' : ''}</p>}
    </Modal>
  );
}

/* ===================== Modal: tạo cơ hội ===================== */

export function CreateOpportunityModal({ open, onClose, referenceIds, defaultTitle, onCreated }: { open: boolean; onClose: () => void; referenceIds?: string[]; defaultTitle?: string | null; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState(defaultTitle ?? '');
  const [topic, setTopic] = useState('');
  const [brand, setBrand] = useState('');
  const [refSearch, setRefSearch] = useState('');
  const [picked, setPicked] = useState<string[]>(referenceIds ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const brands = useApi<any[]>(['g2', 'brands'], open ? '/brands?limit=100' : null);
  const refs = useApi<any[]>(['g2', 'refs-pick', refSearch], open && !referenceIds?.length ? `/radar/references?limit=20${refSearch ? `&q=${encodeURIComponent(refSearch)}` : ''}` : null);
  return (
    <Modal open={open} onClose={onClose} title="Tạo cơ hội từ video tham chiếu" footer={<><Button onClick={onClose} disabled={busy}>Huỷ</Button><Button variant="primary" loading={busy} disabledReason={title.trim().length < 2 ? 'Nhập tiêu đề' : picked.length ? null : 'Chọn video tham chiếu'} onClick={async () => {
      if (busy) return;
      setBusy(true); setErr(null);
      try {
        const o = await api.post('/opportunities', { title, topic: topic || undefined, brand_id: brand || undefined, reference_ids: picked });
        onCreated(o.id);
      } catch (e) { setErr(e as ApiError); } finally { setBusy(false); }
    }}>Tạo và chấm điểm</Button></>}>
      <div className="grid gap-3">
        <Field label="Tiêu đề cơ hội" required error={err?.field_errors?.title}><Input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Chủ đề"><Input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Lấy từ video nếu để trống" /></Field>
          <Field label="Thương hiệu"><Select value={brand} placeholder="Chưa gắn" options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} onChange={(e) => setBrand(e.target.value)} /></Field>
        </div>
        {!referenceIds?.length && (
          <Field label="Video tham chiếu" required error={err?.field_errors?.reference_ids}>
            <Input value={refSearch} onChange={(e) => setRefSearch(e.target.value)} placeholder="Tìm theo tiêu đề hoặc URL" />
            <ul className="mt-2 max-h-56 divide-y divide-line overflow-y-auto rounded-input border border-line">
              {(refs.data ?? []).map((r) => (
                <li key={r.id}>
                  <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-[13px] hover:bg-slate-50">
                    <input type="checkbox" checked={picked.includes(r.id)} onChange={() => setPicked((p) => (p.includes(r.id) ? p.filter((x) => x !== r.id) : [...p, r.id]))} />
                    <span className="min-w-0 flex-1 truncate">{r.title ?? r.url}</span>
                    <span className="text-muted">{PLATFORM_LABELS[r.platform]}</span>
                  </label>
                </li>
              ))}
              {refs.data && !refs.data.length && <li className="px-3 py-2 text-[13px] text-muted">Không có video phù hợp</li>}
            </ul>
          </Field>
        )}
        <p className="text-[12px] text-muted">Điểm tính ngay từ snapshot đã có. Thiếu dữ liệu thì điểm ưu tiên để trống và cơ hội vào danh sách đánh giá thủ công.</p>
        {err && !err.field_errors && <p role="alert" className="text-[13px] text-danger">{errorText(err)}</p>}
      </div>
    </Modal>
  );
}

export function SectionTitle({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 px-5 pt-4 pb-2">
      <h2 className="text-[15px] font-semibold text-ink">{children}</h2>
      {extra}
    </div>
  );
}

export function originBadge(kind: 'source' | 'extracted' | 'ai' | 'human' | 'mock') {
  const m = {
    source: { label: 'Dữ liệu nguồn', tone: 'info' as const },
    extracted: { label: 'Trích xuất', tone: 'neutral' as const },
    ai: { label: 'Suy luận AI', tone: 'warning' as const },
    human: { label: 'Người xác nhận', tone: 'success' as const },
    mock: { label: 'Mô phỏng', tone: 'muted' as const },
  }[kind];
  return <Badge tone={m.tone}>{m.label}</Badge>;
}
