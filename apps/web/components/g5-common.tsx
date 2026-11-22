"use client";
/**
 * Thành phần dùng chung của nhóm màn G5 (S29-S34): chọn website theo URL, trạng thái module chưa bật,
 * dấu kiểm có/không/chưa kiểm, biểu đồ thứ hạng trục đảo (số nhỏ là tốt hơn, không nối qua khoảng thiếu).
 */
import * as React from "react";
import Link from "next/link";
import { Check, Minus, Power, X } from "lucide-react";
import { Card, Notice, Select, cn } from "@taki/design-system";
import { useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

export interface ModuleOff {
  module_enabled: false;
  module: string;
  module_label: string;
  how_to_enable: string[];
  site: { id: string; domain: string };
  message: string;
}

export function isModuleOff(d: unknown): d is ModuleOff {
  return Boolean(d && typeof d === "object" && (d as { module_enabled?: boolean }).module_enabled === false);
}

/** Website đang chọn (lưu trên URL ?site_id). Dự án chỉ có một website thì không hiện bộ chọn. */
export function useSiteSelection(): { siteId: string; setSiteId: (v: string) => void; sites: { id: string; domain: string; modules: string[] }[]; query: string } {
  const { session } = useSession();
  const [st, set] = useUrlState({ site_id: "" });
  const sites = session?.current?.sites ?? [];
  const siteId = st.site_id && sites.some((s) => s.id === st.site_id) ? st.site_id : "";
  return { siteId, setSiteId: (v) => set({ site_id: v || null }), sites, query: siteId ? `site_id=${encodeURIComponent(siteId)}` : "" };
}

export function SiteSelect({ value, onChange, sites }: { value: string; onChange: (v: string) => void; sites: { id: string; domain: string }[] }) {
  if (sites.length <= 1) return sites[0] ? <span className="inline-flex h-10 items-center rounded-md border border-border-strong bg-surface px-3 text-sm text-navy" title="Website của dự án">{sites[0].domain}</span> : null;
  return (
    <label className="inline-flex items-center gap-2 text-sm">
      <span className="sr-only">Website</span>
      <Select value={value || sites[0].id} onChange={(e) => onChange(e.target.value)} aria-label="Chọn website">
        {sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}
      </Select>
    </label>
  );
}

/** Module chưa bật cho website: nói rõ và chỉ cách bật, không hiển thị số giả. */
export function ModuleOffState({ data }: { data: ModuleOff }) {
  const { can } = useSession();
  return (
    <Card title={`Module chưa bật cho website này`} subtitle={`${data.module_label} · ${data.site.domain}`} icon={<Power className="h-5 w-5" aria-hidden />}>
      <p className="text-sm text-text">{data.message}. Màn này không hiển thị số liệu minh hoạ thay cho dữ liệu thật của website.</p>
      <p className="mt-4 text-sm font-semibold text-navy">Cách bật</p>
      <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-text">
        {data.how_to_enable.map((s) => <li key={s}>{s}</li>)}
      </ol>
      <div className="mt-4 flex flex-wrap gap-3 text-sm">
        <Link href="/projects" className="font-semibold text-primary hover:underline">Mở thiết lập dự án</Link>
        <Link href="/connections" className="font-semibold text-primary hover:underline">Mở kết nối</Link>
      </div>
      {!can("project.manage") ? <Notice tone="info" className="mt-4">Vai trò của bạn không bật được module; liên hệ Owner hoặc SEO Lead của dự án.</Notice> : null}
    </Card>
  );
}

/** Dấu kiểm ba trạng thái: đạt / chưa đạt / chưa kiểm (null không phải "không"). */
export function BoolMark({ value, yes = "Đạt", no = "Chưa đạt", unknown = "Chưa kiểm" }: { value: boolean | null | undefined; yes?: string; no?: string; unknown?: string }) {
  if (value === null || value === undefined) return <span className="inline-flex items-center gap-1 text-xs text-muted"><Minus className="h-3.5 w-3.5" aria-hidden />{unknown}</span>;
  return value ? (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-success"><Check className="h-3.5 w-3.5" aria-hidden />{yes}</span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-danger"><X className="h-3.5 w-3.5" aria-hidden />{no}</span>
  );
}

export function Stat({ label, value, hint, tone = "neutral", icon }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "neutral" | "good" | "bad" | "warn"; icon?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      {icon ? <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-md", tone === "good" ? "bg-success-soft text-success" : tone === "bad" ? "bg-danger-soft text-danger" : tone === "warn" ? "bg-warning-soft text-warning" : "bg-primary-soft text-primary")}>{icon}</span> : null}
      <div className="min-w-0">
        <p className="text-sm font-semibold text-navy">{label}</p>
        <p className="mt-1 text-2xl font-extrabold tabular-nums text-navy">{value}</p>
        {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
      </div>
    </div>
  );
}

export function shortUrl(u: string | null | undefined): string {
  if (!u) return "";
  try {
    const x = new URL(u);
    return `${x.hostname}${x.pathname}`;
  } catch {
    return u;
  }
}

export interface RankPoint { date: string; position: number | null; status: string }

/** Biểu đồ thứ hạng: trục dọc đảo (1 ở trên), điểm lỗi/ngoài top/chưa kiểm hiện ký hiệu riêng và cắt đường. */
export function RankChart({ points, topN, summary }: { points: RankPoint[]; topN: number; summary: string }) {
  const W = 560;
  const H = 220;
  const pad = { l: 40, r: 16, t: 14, b: 30 };
  const found = points.filter((p) => p.status === "found" && p.position !== null).map((p) => p.position as number);
  const maxPos = Math.max(10, ...found.map((v) => Math.ceil(v / 5) * 5 + 2));
  const x = (i: number) => pad.l + (points.length <= 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (points.length - 1));
  const y = (pos: number) => pad.t + ((pos - 1) / Math.max(1, maxPos - 1)) * (H - pad.t - pad.b);
  const ticks = [1, ...[0.25, 0.5, 0.75, 1].map((t) => Math.round(1 + t * (maxPos - 1)))];
  const segs: string[] = [];
  let cur = "";
  points.forEach((p, i) => {
    if (p.status === "found" && p.position !== null) cur += `${cur ? "L" : "M"}${x(i).toFixed(1)},${y(p.position).toFixed(1)}`;
    else {
      if (cur) segs.push(cur);
      cur = "";
    }
  });
  if (cur) segs.push(cur);
  return (
    <figure className="w-full">
      <p className="mb-1 text-xs text-muted">Thứ hạng (càng thấp càng tốt)</p>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={summary}>
        {[...new Set(ticks)].map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--color-border)" strokeWidth={1} />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-muted)">{t}</text>
          </g>
        ))}
        {segs.map((d, i) => <path key={i} d={d} fill="none" stroke="var(--color-primary)" strokeWidth={2.5} />)}
        {points.map((p, i) => (
          <g key={`${p.date}-${i}`}>
            <text x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--color-muted)">{p.date.slice(8, 10)}/{p.date.slice(5, 7)}</text>
            {p.status === "found" && p.position !== null ? (
              <circle cx={x(i)} cy={y(p.position)} r={4.5} fill="var(--color-primary)" stroke="white" strokeWidth={1.5}><title>{`${p.date}: #${p.position}`}</title></circle>
            ) : (
              <g>
                <rect x={x(i) - 18} y={H - pad.b - 18} width={36} height={16} rx={4} fill={p.status === "error" ? "var(--color-danger-soft, #fde8e8)" : "var(--color-subtle)"} />
                <text x={x(i)} y={H - pad.b - 6} textAnchor="middle" fontSize={9.5} fill={p.status === "error" ? "var(--color-danger)" : "var(--color-muted)"}>
                  {p.status === "error" ? "Lỗi" : p.status === "outside_top_n" ? `>${topN}` : "Chưa"}
                </text>
                <title>{`${p.date}: ${p.status === "error" ? "lỗi provider, không phải rớt hạng" : p.status === "outside_top_n" ? `ngoài top ${topN}` : "chưa kiểm tra"}`}</title>
              </g>
            )}
          </g>
        ))}
      </svg>
      <figcaption className="sr-only">{summary}</figcaption>
    </figure>
  );
}
