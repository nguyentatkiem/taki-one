import { cx, formatCompact, formatNumber, formatPercent, NO_DATA } from '@tva/ui';
import type { MetricCell } from '@tva/contracts';
import { Link, useLocation } from 'react-router';
import { useKeepGlobal } from '../../lib/filters';

/** Thanh điều hướng con của nhóm "Hiệu quả & cải tiến". */
export function ImprovementNav() {
  const keep = useKeepGlobal();
  const { pathname } = useLocation();
  const items = [
    { to: '/analytics', label: 'Hiệu quả video (S21)' },
    { to: '/learning', label: 'Học cải tiến (S22)' },
  ];
  return (
    <nav aria-label="Hiệu quả và cải tiến" className="mb-4 flex gap-1 rounded-card border border-line bg-surface p-1 text-sm">
      {items.map((i) => {
        const active = pathname === i.to || pathname.startsWith(i.to + '/');
        return (
          <Link key={i.to} to={keep(i.to)} className={cx('flex-1 rounded-input px-3 py-2 text-center font-medium sm:flex-none', active ? 'bg-primary text-white' : 'text-muted hover:bg-slate-100')}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Ô chỉ số: null có lý do, "Không hỗ trợ" khi nền tảng không cung cấp. */
export function Cell({ cell, kind = 'number' }: { cell: MetricCell | null | undefined; kind?: 'number' | 'percent' }) {
  if (!cell) return <span className="text-muted">-</span>;
  if (cell.value == null) {
    return (
      <span title={cell.reason} className={cx('inline-flex rounded px-1.5 py-0.5 text-[12px]', cell.unsupported ? 'bg-slate-100 text-muted' : 'text-muted')}>
        {cell.unsupported ? 'Không hỗ trợ' : 'Chưa có dữ liệu'}
      </span>
    );
  }
  return <span className="tabular-nums">{kind === 'percent' ? formatPercent(cell.value, 1) : formatNumber(cell.value)}</span>;
}

export type SeriesPoint = { label: string; value: number | null; hint?: string };

/** Biểu đồ đường tự vẽ SVG; điểm null là khoảng trống (không vẽ thành 0). */
export function LineChart({ points, height = 220, valueLabel = 'Giá trị', format = formatCompact }: { points: SeriesPoint[]; height?: number; valueLabel?: string; format?: (n: number) => string }) {
  const W = 640;
  const H = height;
  const pad = { l: 56, r: 16, t: 14, b: 30 };
  const vals = points.map((p) => p.value).filter((v): v is number => v != null);
  if (!vals.length) {
    return (
      <div className="flex items-center justify-center rounded-input bg-slate-50 text-[13px] text-muted" style={{ height }}>
        {NO_DATA} cho khoảng thời gian này
      </div>
    );
  }
  const max = niceMax(Math.max(...vals));
  const n = points.length;
  const x = (i: number) => pad.l + (n === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (n - 1));
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const segs: { line: string; area: string }[] = [];
  let cur: [number, number][] = [];
  const flush = () => {
    if (!cur.length) return;
    const line = cur.map(([px, py], k) => `${k ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('');
    const base = H - pad.b;
    const area = `M${cur[0][0].toFixed(1)},${base}` + cur.map(([px, py]) => `L${px.toFixed(1)},${py.toFixed(1)}`).join('') + `L${cur[cur.length - 1][0].toFixed(1)},${base}Z`;
    segs.push({ line, area });
    cur = [];
  };
  points.forEach((p, i) => {
    if (p.value == null) return flush();
    cur.push([x(i), y(p.value)]);
  });
  flush();
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const labelEvery = Math.max(1, Math.ceil(n / 8));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Biểu đồ ${valueLabel}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--color-line)" strokeDasharray={t ? '3 3' : undefined} />
          <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--color-muted)">{format(t)}</text>
        </g>
      ))}
      {segs.map((s, i) => (
        <g key={i}>
          <path d={s.area} fill="var(--color-primary)" opacity="0.08" />
          <path d={s.line} fill="none" stroke="var(--color-primary)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        </g>
      ))}
      {points.map((p, i) => (
        <g key={i}>
          {p.value != null && (
            <circle cx={x(i)} cy={y(p.value)} r="4" fill="white" stroke="var(--color-primary)" strokeWidth="2">
              <title>{`${p.label}: ${formatNumber(p.value)}${p.hint ? ` · ${p.hint}` : ''}`}</title>
            </circle>
          )}
          {i % labelEvery === 0 && (
            <text x={x(i)} y={H - 10} textAnchor="middle" fontSize="11" fill="var(--color-muted)">{p.label}</text>
          )}
        </g>
      ))}
    </svg>
  );
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Thanh ngang so sánh nhóm; giá trị null ghi "Chưa có dữ liệu". */
export function BarList({ items, format = formatNumber, extra }: { items: { id: string; label: string; value: number | null; sub?: string }[]; format?: (n: number) => string; extra?: (id: string) => React.ReactNode }) {
  const max = Math.max(1, ...items.map((i) => i.value ?? 0));
  if (!items.length) return <p className="py-6 text-center text-[13px] text-muted">{NO_DATA}</p>;
  return (
    <ul className="space-y-2.5">
      {items.map((i, idx) => (
        <li key={i.id} className="grid grid-cols-[minmax(0,140px)_1fr_auto] items-center gap-3 text-[13px] sm:grid-cols-[minmax(0,180px)_1fr_auto_auto]">
          <span className="truncate text-ink" title={i.label}>{i.label}</span>
          <div className="h-3 overflow-hidden rounded-full bg-slate-100">
            {i.value != null && <div className="h-full rounded-full bg-primary" style={{ width: `${(i.value / max) * 100}%`, opacity: 1 - idx * 0.1 }} />}
          </div>
          <span className="w-20 text-right tabular-nums">{i.value == null ? <span className="text-muted">Chưa có</span> : format(i.value)}</span>
          {extra && <span className="hidden w-16 text-right text-muted sm:inline">{extra(i.id)}</span>}
        </li>
      ))}
    </ul>
  );
}

export const WINDOW_OPTIONS = [
  { value: '24h', label: '24 giờ sau đăng' },
  { value: '7d', label: '7 ngày sau đăng' },
];

export const PERIOD_LABEL: Record<string, string> = { '24h': '24 giờ qua', '7d': '7 ngày qua', '30d': '30 ngày qua', '90d': '90 ngày qua' };
