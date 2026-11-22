import { CAPABILITY_LABELS } from '@tva/contracts';
import { Badge, cx, formatCompact, formatDate, formatMoney, formatNumber } from '@tva/ui';
import { useMemo, useState } from 'react';
import { ApiError } from '../../lib/api';

/** Lỗi tại trường từ ApiError (key dạng "data.name" hoặc "name"). */
export function fieldError(err: unknown, field: string): string | null {
  if (!(err instanceof ApiError) || !err.field_errors) return null;
  return err.field_errors[field] ?? err.field_errors[`data.${field}`] ?? null;
}

export function BrandAvatar({ name, logo, size = 48, className }: { name: string; logo?: string | null; size?: number; className?: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
  const palette = ['bg-blue-700', 'bg-slate-900', 'bg-red-600', 'bg-emerald-700', 'bg-violet-700', 'bg-amber-600'];
  const color = palette[[...name].reduce((s, ch) => s + ch.charCodeAt(0), 0) % palette.length];
  if (logo) return <img src={logo} alt="" className={cx('shrink-0 rounded-lg object-cover', className)} style={{ width: size, height: size }} />;
  return (
    <div className={cx('flex shrink-0 items-center justify-center rounded-lg font-bold text-white', color, className)} style={{ width: size, height: size, fontSize: size * 0.34 }} aria-hidden>
      {initials || '?'}
    </div>
  );
}

export function MoneyList({ totals, empty = '0đ' }: { totals: { currency: string; amount_minor: number }[] | null | undefined; empty?: string }) {
  if (!totals?.length) return <>{empty}</>;
  return (
    <span className="flex flex-col">
      {totals.map((t) => (
        <span key={t.currency}>{formatMoney(t.amount_minor, t.currency)}</span>
      ))}
    </span>
  );
}

export function CapabilityList({ caps }: { caps: Record<string, { supported?: boolean; verified?: boolean; message?: string }> | null | undefined }) {
  const entries = Object.entries(caps ?? {});
  if (!entries.length) return <span className="text-[12px] text-muted">Chưa kiểm tra chức năng nào</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {entries.map(([k, v]) => (
        <span
          key={k}
          title={v.message}
          className={cx('inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[12px]', v.supported && v.verified ? 'border-green-200 bg-green-50 text-success' : v.supported ? 'border-amber-200 bg-amber-50 text-warning' : 'border-slate-200 bg-slate-50 text-muted')}
        >
          {v.supported && v.verified ? '✓' : v.supported ? '○' : '×'} {CAPABILITY_LABELS[k] ?? k}
          <span className="sr-only">{v.supported && v.verified ? 'đã xác minh' : v.supported ? 'chưa xác minh' : 'không hỗ trợ'}</span>
        </span>
      ))}
    </div>
  );
}

export function ConnectionBadge({ status }: { status: string | null | undefined }) {
  const map: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'muted' }> = {
    connected: { label: 'Đã kết nối', tone: 'success' },
    reconnect_required: { label: 'Cần kết nối lại', tone: 'warning' },
    error: { label: 'Lỗi kết nối', tone: 'danger' },
    disabled: { label: 'Đã ngắt', tone: 'muted' },
    not_connected: { label: 'Chưa kết nối', tone: 'muted' },
  };
  const m = map[status ?? 'not_connected'] ?? map.not_connected;
  return (
    <Badge tone={m.tone} dot>
      {m.label}
    </Badge>
  );
}

/**
 * Biểu đồ xu hướng tự vẽ SVG: cột = số video đăng, đường = lượt xem (bỏ trống khi không có dữ liệu).
 */
export function TrendChart({ data, height = 220 }: { data: { date: string; views: number | null; published: number }[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const H = height;
  const pad = { l: 52, r: 36, t: 12, b: 28 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const maxV = Math.max(1, ...data.map((d) => d.views ?? 0));
  const maxP = Math.max(1, ...data.map((d) => d.published));
  const niceV = niceCeil(maxV);
  const niceP = Math.max(4, Math.ceil(maxP));
  const step = iw / Math.max(1, data.length);
  const x = (i: number) => pad.l + step * i + step / 2;
  const yV = (v: number) => pad.t + ih - (v / niceV) * ih;
  const yP = (v: number) => pad.t + ih - (v / niceP) * ih;
  const hasViews = data.some((d) => d.views != null);
  const segments = useMemo(() => {
    const segs: string[] = [];
    let cur = '';
    data.forEach((d, i) => {
      if (d.views == null) {
        if (cur) segs.push(cur);
        cur = '';
        return;
      }
      cur += `${cur ? 'L' : 'M'}${x(i).toFixed(1)},${yV(d.views).toFixed(1)}`;
    });
    if (cur) segs.push(cur);
    return segs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, niceV]);
  const labelEvery = Math.ceil(data.length / 8);
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Biểu đồ lượt xem và số video đã đăng theo thời gian">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={W - pad.r} y1={pad.t + ih * (1 - f)} y2={pad.t + ih * (1 - f)} stroke="#E2E8F0" strokeDasharray={f ? '3 3' : undefined} />
            <text x={pad.l - 8} y={pad.t + ih * (1 - f) + 4} textAnchor="end" fontSize="11" fill="#64748B">
              {hasViews ? formatCompact(Math.round(niceV * f), '0') : ''}
            </text>
            <text x={W - pad.r + 8} y={pad.t + ih * (1 - f) + 4} fontSize="11" fill="#94A3B8">
              {Math.round(niceP * f)}
            </text>
          </g>
        ))}
        {data.map((d, i) => (
          <g key={d.date} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <rect x={x(i) - Math.min(18, step * 0.32)} y={yP(d.published)} width={Math.min(36, step * 0.64)} height={pad.t + ih - yP(d.published)} rx="3" fill="#BFDBFE" opacity={hover === i ? 1 : 0.85} />
            <rect x={x(i) - step / 2} y={pad.t} width={step} height={ih} fill="transparent" />
            {i % labelEvery === 0 && (
              <text x={x(i)} y={H - 8} textAnchor="middle" fontSize="11" fill="#64748B">
                {shortDate(d.date)}
              </text>
            )}
          </g>
        ))}
        {segments.map((s, i) => (
          <path key={i} d={s} fill="none" stroke="#2563EB" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {data.map((d, i) => d.views != null && <circle key={`p${i}`} cx={x(i)} cy={yV(d.views)} r={hover === i ? 5 : 3.5} fill="#2563EB" stroke="#fff" strokeWidth="1.5" />)}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + ih} stroke="#94A3B8" strokeDasharray="3 3" />}
      </svg>
      {hover != null && data[hover] && (
        <div className="pointer-events-none absolute top-2 rounded-input border border-line bg-surface px-3 py-2 text-[12px] shadow-md" style={{ left: `${Math.min(70, (x(hover) / W) * 100)}%` }}>
          <p className="font-semibold">{formatDate(data[hover].date)}</p>
          <p className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-primary" /> Lượt xem: {data[hover].views == null ? 'Chưa có dữ liệu' : formatNumber(data[hover].views)}</p>
          <p className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-blue-200" /> Video đã đăng: {data[hover].published}</p>
        </div>
      )}
      {!hasViews && <p className="mt-1 text-center text-[12px] text-muted">Chưa có số liệu lượt xem trong kỳ; cột thể hiện số video đã đăng.</p>}
    </div>
  );
}

export function Sparkline({ points, height = 64 }: { points: { t: string; v: number }[]; height?: number }) {
  if (points.length < 2) return <p className="text-[12px] text-muted">Cần ít nhất 2 mốc để vẽ xu hướng</p>;
  const W = 320;
  const H = height;
  const vs = points.map((p) => p.v);
  const min = Math.min(...vs);
  const max = Math.max(...vs);
  const span = max - min || 1;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${((i / (points.length - 1)) * (W - 8) + 4).toFixed(1)},${(H - 6 - ((p.v - min) / span) * (H - 12)).toFixed(1)}`).join('');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Xu hướng từ ${formatNumber(vs[0])} đến ${formatNumber(vs[vs.length - 1])}`}>
      <path d={`${d}L${W - 4},${H}L4,${H}Z`} fill="#DBEAFE" opacity="0.6" />
      <path d={d} fill="none" stroke="#2563EB" strokeWidth="2" />
    </svg>
  );
}

function niceCeil(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

function shortDate(iso: string) {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export const TIMEZONES = ['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'Asia/Seoul', 'Australia/Sydney', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'UTC'];
