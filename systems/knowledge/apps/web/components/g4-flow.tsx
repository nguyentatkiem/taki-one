"use client";
/**
 * Sơ đồ luồng SOP vẽ bằng HTML + SVG (không dùng ảnh): xếp tầng từ điểm bắt đầu, nhánh mặc định (chưa đủ / còn lại) sang trái,
 * nhánh chính sang phải; cạnh quay lại (vòng lặp có giới hạn) ghi chú dưới nút. Đường chạy thử được tô đậm theo thứ tự.
 * Kèm mô tả dạng danh sách cho trình đọc màn hình và màn hình hẹp.
 */
import * as React from "react";
import { cn } from "@taki/design-system";
import type { StepView } from "./g4-common";

const NODE_W = 280;
const NODE_H = 92;
const COL = 240;
const LEVEL_H = 160;
const PAD_X = 24;
const PAD_Y = 36;

interface Placed {
  step: StepView;
  level: number;
  x: number;
}

interface Edge {
  from: string;
  to: string;
  label: string | null;
  tone: "success" | "warning" | "neutral";
  kind: "next" | "branch" | "limit";
}

function layout(steps: StepView[], start: string | null) {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const pos = new Map<string, Placed>();
  const used = new Set<string>();
  const edges: Edge[] = [];
  const back: { from: string; to: string; label: string | null }[] = [];
  const place = (id: string, level: number, x: number) => {
    let xx = x;
    while (used.has(`${level}:${xx}`)) xx += 2;
    used.add(`${level}:${xx}`);
    pos.set(id, { step: byId.get(id)!, level, x: xx });
  };
  const first = start && byId.has(start) ? start : steps[0]?.id;
  if (!first) return { nodes: [] as Placed[], edges, back, width: 0, height: 0 };
  place(first, 0, 0);
  const queue = [first];
  while (queue.length) {
    const id = queue.shift()!;
    const s = byId.get(id)!;
    const p = pos.get(id)!;
    const kids: Edge[] = [];
    if (s.branches.length) {
      for (const b of [...s.branches].sort((a, c) => Number(c.is_default) - Number(a.is_default))) kids.push({ from: id, to: b.next, label: b.label, tone: b.is_default ? "warning" : "success", kind: "branch" });
    } else if (s.next) kids.push({ from: id, to: s.next, label: null, tone: "neutral", kind: "next" });
    if (s.on_limit) kids.push({ from: id, to: s.on_limit, label: `Quá ${s.max_attempts ?? "?"} lần`, tone: "warning", kind: "limit" });
    const fresh = kids.filter((k) => byId.has(k.to) && !pos.has(k.to));
    const offsets = fresh.length === 1 ? [0] : fresh.length === 2 ? [-1, 1] : fresh.map((_, i) => (i - (fresh.length - 1) / 2) * 2);
    for (const k of kids) {
      if (!byId.has(k.to)) continue;
      const t = pos.get(k.to);
      if (t) {
        if (t.level <= p.level) back.push({ from: id, to: k.to, label: k.label });
        else edges.push(k);
        continue;
      }
      place(k.to, p.level + 1, p.x + offsets[fresh.indexOf(k)]);
      edges.push(k);
      queue.push(k.to);
    }
  }
  // Bước mồ côi (không tới được từ điểm bắt đầu): hàng cuối để lộ lỗi
  const maxLevel = Math.max(...[...pos.values()].map((n) => n.level));
  steps.filter((s) => !pos.has(s.id)).forEach((s, i) => place(s.id, maxLevel + 1, i * 2));
  const nodes = [...pos.values()];
  const minX = Math.min(...nodes.map((n) => n.x));
  for (const n of nodes) n.x -= minX;
  const maxX = Math.max(...nodes.map((n) => n.x));
  const levels = Math.max(...nodes.map((n) => n.level)) + 1;
  return { nodes, edges, back, width: maxX * COL + NODE_W + PAD_X * 2, height: levels * LEVEL_H - (LEVEL_H - NODE_H) + PAD_Y * 2 + 30 };
}

const px = (n: Placed) => PAD_X + n.x * COL;
const py = (n: Placed) => PAD_Y + n.level * LEVEL_H;

export function FlowDiagram({ steps, start, path = [], selected, onSelect, orphanIds = [] }: { steps: StepView[]; start: string | null; path?: string[]; selected?: string | null; onSelect?: (id: string) => void; orphanIds?: string[] }) {
  const g = React.useMemo(() => layout(steps, start), [steps, start]);
  const byId = new Map(g.nodes.map((n) => [n.step.id, n]));
  const onPath = (a: string, b: string) => path.some((x, i) => x === a && path[i + 1] === b);
  const order = (id: string) => path.map((x, i) => (x === id ? i + 1 : null)).filter((x): x is number => x !== null);
  const firstId = g.nodes.find((n) => n.level === 0)?.step.id;
  return (
    <figure className="m-0">
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <div className="relative" style={{ width: Math.max(g.width, 320), height: g.height }}>
          <svg className="pointer-events-none absolute inset-0" width={g.width} height={g.height} aria-hidden>
            <defs>
              <marker id="g4-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--color-primary)" /></marker>
              <marker id="g4-arrow-hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--color-navy)" /></marker>
            </defs>
            {g.edges.map((e) => {
              const a = byId.get(e.from);
              const b = byId.get(e.to);
              if (!a || !b) return null;
              const hi = onPath(e.from, e.to);
              const stroke = hi ? "var(--color-navy)" : "var(--color-primary)";
              const bx = px(b) + NODE_W / 2;
              const by = py(b);
              let d: string;
              let lx: number;
              let ly: number;
              let anchor: "start" | "end" | "middle" = "middle";
              if (a.x === b.x) {
                d = `M${px(a) + NODE_W / 2},${py(a) + NODE_H} L${bx},${by - 2}`;
                lx = bx + 8;
                ly = py(a) + NODE_H + 22;
                anchor = "start";
              } else {
                const left = b.x < a.x;
                const sx = left ? px(a) : px(a) + NODE_W;
                const sy = py(a) + NODE_H / 2;
                d = `M${sx},${sy} L${bx},${sy} L${bx},${by - 2}`;
                lx = left ? sx - 12 : sx + 12;
                ly = sy - 8;
                anchor = left ? "end" : "start";
              }
              const color = e.tone === "warning" ? "var(--color-warning)" : e.tone === "success" ? "var(--color-success)" : "var(--color-muted)";
              return (
                <g key={`${e.from}-${e.to}-${e.kind}`}>
                  <path d={d} fill="none" stroke={stroke} strokeWidth={hi ? 2.5 : 1.4} strokeDasharray={e.kind === "limit" ? "5 4" : undefined} markerEnd={`url(#${hi ? "g4-arrow-hi" : "g4-arrow"})`} />
                  {e.label && !(e.kind === "limit" && g.back.some((x) => x.from === e.from)) ? <text x={lx} y={ly} textAnchor={anchor} fontSize="13" fontWeight="700" fill={color}>{e.label}</text> : null}
                </g>
              );
            })}
          </svg>
          {g.nodes.map((n) => {
            const s = n.step;
            const ord = order(s.id);
            const isStart = s.id === firstId;
            const backs = g.back.filter((b) => b.from === s.id);
            const orphan = orphanIds.includes(s.id);
            const tone = orphan ? "border-danger bg-danger-soft" : isStart ? "border-primary/30 bg-primary-soft" : s.terminal ? (s.outcome === "needs_human_resolution" ? "border-warning/40 bg-warning-soft" : "border-border-strong bg-surface") : s.wait_for || backs.length ? "border-warning/40 bg-warning-soft" : s.branches.length ? "border-border-strong bg-surface" : "border-primary/30 bg-primary-soft";
            const sub = s.branches.length ? `${s.branches.find((b) => !b.is_default)?.label ?? "Điều kiện"}?` : s.terminal ? `Kết thúc: ${s.outcome_label ?? "Hoàn tất"}` : s.wait_label ? `${s.role_label} · ${s.wait_label}` : `${s.role_label}${s.evidence[0] ? ` · ${s.evidence[0].label}` : ""}`;
            return (
              <div key={s.id} className="absolute" style={{ left: px(n), top: py(n), width: NODE_W }}>
                <button type="button" onClick={() => onSelect?.(s.id)} aria-pressed={selected === s.id} aria-label={`${s.title}. ${sub}${ord.length ? `. Thứ tự chạy thử ${ord.join(", ")}` : ""}`} className={cn("flex w-full flex-col items-start rounded-lg border px-4 py-3 text-left transition-shadow focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary", tone, ord.length > 0 && "ring-2 ring-navy", selected === s.id && "shadow-[0_0_0_3px_var(--color-primary)]")} style={{ minHeight: NODE_H }}>
                  <span className="flex w-full items-start justify-between gap-2">
                    <span className="text-[15px] font-bold leading-snug text-navy">{s.title}</span>
                    {ord.length ? <span className="shrink-0 rounded-full bg-navy px-2 text-xs font-bold leading-5 text-white">{ord.join(",")}</span> : isStart ? <span className="shrink-0 rounded-full bg-primary px-2 text-[11px] font-bold leading-5 text-white">Bắt đầu</span> : s.terminal ? <span className="shrink-0 rounded-full bg-navy/80 px-2 text-[11px] font-bold leading-5 text-white">Kết thúc</span> : null}
                  </span>
                  <span className="mt-1 text-[13px] text-muted">{sub}</span>
                </button>
                {backs.map((b) => {
                  const t = g.nodes.find((x) => x.step.id === b.to)?.step;
                  return <p key={b.to} className="relative mt-1.5 rounded bg-surface/95 px-1 text-[13px] font-semibold text-warning">Sau bước này → quay lại {t?.title ?? b.to}{s.max_attempts ? ` (tối đa ${s.max_attempts} lần${s.on_limit_title ? `, quá thì ${s.on_limit_title}` : ""})` : ""}</p>;
                })}
              </div>
            );
          })}
        </div>
      </div>
      <figcaption className="sr-only">Sơ đồ luồng gồm {g.nodes.length} bước; mô tả dạng danh sách ở dưới</figcaption>
    </figure>
  );
}

/** Mô tả luồng dạng danh sách (cho trình đọc màn hình và màn hình hẹp). */
export function FlowOutline({ steps }: { steps: StepView[] }) {
  return (
    <ol className="space-y-2 text-sm">
      {steps.map((s) => (
        <li key={s.id} className="rounded-lg border border-border bg-surface px-3 py-2">
          <p className="font-semibold text-navy">{s.title} <span className="font-normal text-muted">· {s.role_label}</span></p>
          {s.branches.length ? (
            <ul className="mt-1 space-y-0.5 text-muted">
              {s.branches.map((b) => <li key={b.condition}>Nếu {b.label.toLowerCase()} → {b.next_title}</li>)}
            </ul>
          ) : s.terminal ? <p className="text-muted">Kết thúc: {s.outcome_label}</p> : <p className="text-muted">Tiếp: {s.next_title ?? "Chưa có"}{s.on_limit ? ` · quá ${s.max_attempts} lần → ${s.on_limit_title}` : ""}</p>}
        </li>
      ))}
    </ol>
  );
}
