"use client";
/**
 * Biểu đồ SVG nhẹ, không phụ thuộc thư viện. Mỗi biểu đồ có tóm tắt văn bản và bảng ẩn cho trình đọc màn hình
 * (biểu đồ không là nguồn thông tin duy nhất).
 */
import * as React from "react";
import { cn } from "./core";

export interface Series {
  key: string;
  label: string;
  color: string;
  values: (number | null)[];
  dashed?: boolean;
  area?: boolean;
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return m * p;
}

export function LineChart({ labels, series, height = 240, yFormat = (v) => String(v), yLabel, summary, highlightLast }: { labels: string[]; series: Series[]; height?: number; yFormat?: (v: number) => string; yLabel?: string; summary: string; highlightLast?: boolean }) {
  const [hover, setHover] = React.useState<number | null>(null);
  const W = 640;
  const H = height;
  const pad = { l: 48, r: 16, t: 16, b: 28 };
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const max = niceMax(Math.max(0, ...all));
  const n = labels.length;
  const x = (i: number) => pad.l + (n <= 1 ? 0 : (i * (W - pad.l - pad.r)) / (n - 1));
  const y = (v: number) => H - pad.b - (v / max) * (H - pad.t - pad.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  const step = Math.max(1, Math.ceil(n / 8));
  return (
    <figure className="relative w-full min-w-0 overflow-hidden">
      {yLabel ? <p className="mb-1 text-xs text-muted">{yLabel}</p> : null}
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={summary} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--color-border)" strokeWidth={1} />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-muted)">
              {yFormat(t)}
            </text>
          </g>
        ))}
        {labels.map((l, i) =>
          i % step === 0 || i === n - 1 ? (
            <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--color-muted)">
              {l}
            </text>
          ) : null
        )}
        {series.map((s) => {
          const pts = s.values.map((v, i) => (v === null ? null : [x(i), y(v)] as const));
          const segs: string[] = [];
          let cur = "";
          pts.forEach((p) => {
            if (!p) {
              if (cur) segs.push(cur);
              cur = "";
            } else cur += `${cur ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`;
          });
          if (cur) segs.push(cur);
          const first = pts.findIndex(Boolean);
          const lastIdx = pts.length - 1 - [...pts].reverse().findIndex(Boolean);
          return (
            <g key={s.key}>
              {s.area && segs.length === 1 && first >= 0 ? <path d={`${segs[0]}L${x(lastIdx)},${y(0)}L${x(first)},${y(0)}Z`} fill={s.color} opacity={0.08} /> : null}
              {segs.map((d, i) => (
                <path key={i} d={d} fill="none" stroke={s.color} strokeWidth={2.5} strokeDasharray={s.dashed ? "6 4" : undefined} strokeLinejoin="round" strokeLinecap="round" />
              ))}
              {pts.map((p, i) => (p && (n <= 31) ? <circle key={i} cx={p[0]} cy={p[1]} r={hover === i ? 4.5 : 3} fill="#fff" stroke={s.color} strokeWidth={2} /> : null))}
              {highlightLast && lastIdx >= 0 && pts[lastIdx] ? (
                <g>
                  <rect x={pts[lastIdx]![0] - 22} y={pts[lastIdx]![1] - 30} width={44} height={20} rx={5} fill={s.color} />
                  <text x={pts[lastIdx]![0]} y={pts[lastIdx]![1] - 16} textAnchor="middle" fontSize={11} fontWeight={700} fill="#fff">
                    {yFormat(s.values[lastIdx] as number)}
                  </text>
                </g>
              ) : null}
            </g>
          );
        })}
        {labels.map((_, i) => (
          <rect key={i} x={x(i) - (W - pad.l - pad.r) / Math.max(1, n - 1) / 2} y={pad.t} width={(W - pad.l - pad.r) / Math.max(1, n - 1)} height={H - pad.t - pad.b} fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
        {hover !== null ? (
          <g pointerEvents="none">
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="var(--color-border-strong)" strokeDasharray="3 3" />
            <rect x={Math.min(x(hover) + 8, W - 170)} y={pad.t} width={160} height={22 + series.length * 18} rx={6} fill="#fff" stroke="var(--color-border)" />
            <text x={Math.min(x(hover) + 16, W - 162)} y={pad.t + 16} fontSize={11} fontWeight={700} fill="var(--color-navy)">
              {labels[hover]}
            </text>
            {series.map((s, k) => (
              <text key={s.key} x={Math.min(x(hover) + 16, W - 162)} y={pad.t + 34 + k * 18} fontSize={11} fill={s.color}>
                {s.label}: {s.values[hover] === null ? "N/A" : yFormat(s.values[hover] as number)}
              </text>
            ))}
          </g>
        ) : null}
      </svg>
      <figcaption className="mt-2 flex flex-wrap items-center gap-4 text-xs text-muted">
        {series.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-5 rounded" style={{ background: s.color, borderTop: s.dashed ? `2px dashed ${s.color}` : undefined }} />
            {s.label}
          </span>
        ))}
        <span className="sr-only">{summary}</span>
      </figcaption>
      <div className="sr-only">
        <table>
        <caption>{summary}</caption>
        <thead>
          <tr>
            <th>Ngày</th>
            {series.map((s) => (
              <th key={s.key}>{s.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {labels.map((l, i) => (
            <tr key={i}>
              <td>{l}</td>
              {series.map((s) => (
                <td key={s.key}>{s.values[i] === null ? "N/A" : yFormat(s.values[i] as number)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </figure>
  );
}

export function RingProgress({ value, size = 150, label, sublabel }: { value: number | null; size?: number; label?: string; sublabel?: string }) {
  const r = (size - 18) / 2;
  const c = 2 * Math.PI * r;
  const p = value === null ? 0 : Math.max(0, Math.min(1, value));
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }} role="img" aria-label={`${label ?? ""} ${value === null ? "N/A" : Math.round(p * 100) + "%"}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--color-subtle)" strokeWidth={14} fill="none" />
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--color-primary)" strokeWidth={14} fill="none" strokeDasharray={c} strokeDashoffset={c * (1 - p)} strokeLinecap="round" />
      </svg>
      <div className="absolute text-center">
        <p className="text-3xl font-bold text-navy">{value === null ? "N/A" : `${Math.round(p * 100)}%`}</p>
        {sublabel ? <p className="text-xs text-muted">{sublabel}</p> : null}
      </div>
    </div>
  );
}

/** Thanh ngang so sánh nhiều nhóm (ví dụ phân bổ ngân sách theo kênh). */
export function HBarCompare({ rows, format, max, summary }: { rows: { label: React.ReactNode; values: { key: string; value: number; color: string; label: string }[] }[]; format: (v: number) => string; max?: number; summary: string }) {
  const m = max ?? Math.max(1, ...rows.flatMap((r) => r.values.map((v) => v.value)));
  return (
    <div role="img" aria-label={summary} className="space-y-4">
      {rows.map((r, i) => (
        <div key={i}>
          <div className="mb-1.5 text-sm font-semibold text-navy">{r.label}</div>
          <div className="space-y-1.5">
            {r.values.map((v) => (
              <div key={v.key} className="flex items-center gap-2">
                <span className="w-20 shrink-0 text-xs text-muted">{v.label}</span>
                <div className="h-3 flex-1 overflow-hidden rounded bg-subtle">
                  <div className="h-full rounded" style={{ width: `${(v.value / m) * 100}%`, background: v.color }} />
                </div>
                <span className="w-24 shrink-0 text-right text-xs font-semibold tabular-nums text-navy">{format(v.value)}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
      <p className="sr-only">{summary}</p>
    </div>
  );
}

/** Biểu đồ cột dọc (ví dụ doanh số chốt theo tuần, ảnh M02). Luôn đặt kèm bảng dữ liệu tương đương ở trang gọi. */
export function ColumnChart({ bars, format, summary, height = 220, color = "var(--color-primary)" }: { bars: { key: string; label: string; value: number; onClick?: () => void }[]; format: (v: number) => string; summary: string; height?: number; color?: string }) {
  const m = Math.max(1, ...bars.map((b) => b.value));
  return (
    <div role="img" aria-label={summary} className="w-full">
      <div className="flex items-end justify-around gap-3 border-b border-border px-2" style={{ height }}>
        {bars.map((b) => {
          const h = Math.max(b.value > 0 ? 4 : 0, Math.round((b.value / m) * (height - 36)));
          const inner = (
            <span className="flex h-full flex-col items-center justify-end gap-1.5">
              <span className="text-xs font-bold tabular-nums text-navy">{format(b.value)}</span>
              <span className="block w-full max-w-[96px] rounded-t-md" style={{ height: h, background: color }} />
            </span>
          );
          return (
            <div key={b.key} className="flex h-full min-w-0 flex-1 justify-center">
              {b.onClick ? <button type="button" onClick={b.onClick} className="flex h-full w-full justify-center focus-visible:outline-2" aria-label={`${b.label}: ${format(b.value)}`}>{inner}</button> : inner}
            </div>
          );
        })}
      </div>
      <div className="flex justify-around gap-3 px-2 pt-2">
        {bars.map((b) => <span key={b.key} className="min-w-0 flex-1 truncate text-center text-xs text-muted">{b.label}</span>)}
      </div>
      <p className="sr-only">{summary}</p>
    </div>
  );
}

/** Thanh xếp chồng 100% (ví dụ cơ cấu ngân sách). */
export function StackedBar({ parts, format, className }: { parts: { key: string; label: string; value: number; color: string }[]; format: (v: number) => string; className?: string }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return (
    <div className={cn("w-full", className)}>
      <div className="flex h-4 w-full overflow-hidden rounded" role="img" aria-label={parts.map((p) => `${p.label} ${format(p.value)}`).join(", ")}>
        {parts.map((p) => (
          <div key={p.key} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} title={`${p.label}: ${format(p.value)}`} />
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-3 text-xs text-muted">
        {parts.map((p) => (
          <span key={p.key} className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />
            {p.label} {format(p.value)} ({Math.round((p.value / total) * 100)}%)
          </span>
        ))}
      </div>
    </div>
  );
}

/** Khoảng dự báo: hiển thị low–high và điểm giữa, nhấn mạnh không phải cam kết. */
export function IntervalBar({ low, mid, high, min, max, format, label }: { low: number; mid?: number; high: number; min: number; max: number; format: (v: number) => string; label: string }) {
  const pos = (v: number) => `${((v - min) / Math.max(1, max - min)) * 100}%`;
  return (
    <div className="w-full" aria-label={`${label}: từ ${format(low)} đến ${format(high)}`} role="img">
      <div className="relative h-6">
        <div className="absolute top-1/2 h-1 w-full -translate-y-1/2 rounded bg-subtle" />
        <div className="absolute top-1/2 h-2 -translate-y-1/2 rounded bg-primary/40" style={{ left: pos(low), width: `calc(${pos(high)} - ${pos(low)})` }} />
        {mid !== undefined ? <div className="absolute top-1/2 h-4 w-1 -translate-x-1/2 -translate-y-1/2 rounded bg-primary" style={{ left: pos(mid) }} /> : null}
      </div>
      <div className="flex justify-between text-[11px] text-muted">
        <span>{format(low)}</span>
        {mid !== undefined ? <span className="font-semibold text-navy">~{format(mid)}</span> : null}
        <span>{format(high)}</span>
      </div>
    </div>
  );
}
