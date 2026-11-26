"use client";
/**
 * Thành phần dùng chung nhóm G7 (Tổng quan, Phân tích, AI Agent, Quản trị): theo dõi job 202, nút xuất báo cáo
 * (job → URL ký ngắn hạn → tải), thẻ KPI có định nghĩa, biểu đồ cột + đường SVG có tóm tắt cho trình đọc màn hình,
 * nhãn AI tím nhỏ, định dạng tỷ đồng/phần trăm.
 */
import * as React from "react";
import { Download, HelpCircle, Lock, Sparkles } from "lucide-react";
import { Button, Modal, Notice, StatusBadge, cn, useToast } from "@taki/design-system";
import { api, useAction, type ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useStepUp } from "@/components/common";
import { periodLabel } from "@/lib/format";

export interface JobView { id: string; state: string; done: boolean; error: string | null; result: any }

/** Theo dõi job 202 tới khi kết thúc; không báo thành công khi job còn chạy. */
export function useG7Job(jobId: string | null, onDone?: (j: JobView) => void, intervalMs = 1200) {
  const [job, setJob] = React.useState<JobView | null>(null);
  const cb = React.useRef(onDone);
  cb.current = onDone;
  React.useEffect(() => {
    if (!jobId) {
      setJob(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const r = await api.get<JobView>(`/jobs/${jobId}`);
        if (!alive) return;
        setJob(r.data);
        if (r.data.done) {
          cb.current?.(r.data);
          return;
        }
      } catch {
        if (!alive) return;
      }
      timer = setTimeout(tick, intervalMs);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, intervalMs]);
  return job;
}

export const JOB_LABEL: Record<string, string> = { queued: "Trong hàng đợi", running: "Đang xử lý", done: "Xong", failed: "Thất bại", dead: "Lỗi, đã chuyển hàng chờ lỗi", cancelled: "Đã huỷ", invalid_scope: "Quyền đã thay đổi, không thực hiện", blocked: "Bị chặn (tự động hoá đang dừng)" };

export function JobBadge({ job }: { job: JobView | null }) {
  if (!job) return <StatusBadge tone="pending">Đang gửi</StatusBadge>;
  const tone = job.state === "done" ? "success" : job.state === "queued" || job.state === "running" ? "pending" : "danger";
  return <StatusBadge tone={tone}>{JOB_LABEL[job.state] ?? job.state}</StatusBadge>;
}

/**
 * Nút xuất báo cáo: tạo job (202) → theo dõi → cấp URL ký 5 phút (dùng một lần) → tải. Kèm watermark và hạn tệp.
 * Thiếu quyền → nút khoá kèm lý do. Báo cáo nhạy cảm (audit, kèm lương) cần xác thực lại.
 */
export function ExportButton({ kind, period, unitId, label = "Xuất báo cáo", disabledReason, sensitive, variant = "primary" }: { kind: "overview_summary" | "people_analytics" | "headcount_list" | "audit_events"; period?: string; unitId?: string | null; label?: string; disabledReason?: string | null; sensitive?: boolean; variant?: "primary" | "secondary" }) {
  const toast = useToast();
  const stepUp = useStepUp();
  const [state, setState] = React.useState<{ job_id: string; export_id: string } | null>(null);
  const [open, setOpen] = React.useState(false);
  const [dl, setDl] = React.useState<{ url: string; expires_at: string } | null>(null);
  const start = useAction(async (key: string) => api.post<{ job_id: string; export_id: string; expires_at: string }>("/report-jobs", { kind, ...(period ? { period } : {}), ...(unitId ? { unit_id: unitId } : {}) }, key));
  const link = useAction(async (key: string, exportId: string) => api.post<{ url: string; expires_at: string }>(`/report-exports/${exportId}/download-url`, {}, key));
  const job = useG7Job(state?.job_id ?? null, async (j) => {
    if (j.state !== "done" || !state) return;
    const r = await link.run(state.export_id);
    if (r) setDl(r.data);
  });
  const go = () => {
    const run = async () => {
      setDl(null);
      const r = await start.run();
      if (r) {
        setState({ job_id: r.data.job_id, export_id: r.data.export_id });
        setOpen(true);
      }
    };
    if (sensitive) stepUp.ensure(() => void run());
    else void run();
  };
  const download = () => {
    if (!dl) return;
    window.location.href = dl.url;
    toast.push({ tone: "info", title: "Đang tải tệp", detail: "Liên kết chỉ dùng một lần; cần tải lại thì cấp liên kết mới" });
    setDl(null);
  };
  return (
    <>
      <Button variant={variant} icon={<Download className="h-4 w-4" />} onClick={go} loading={start.pending} disabledReason={disabledReason ?? null}>{label}</Button>
      {stepUp.dialog}
      <Modal open={open} onClose={() => setOpen(false)} title="Xuất báo cáo" size="sm" footer={<>
        <Button onClick={() => setOpen(false)}>Đóng</Button>
        <Button variant="primary" icon={<Download className="h-4 w-4" />} onClick={download} disabledReason={!dl ? (job?.done ? "Liên kết đã dùng hoặc tệp chưa sẵn sàng" : "Đang tạo tệp, chưa thể tải") : null} loading={link.pending}>Tải tệp CSV</Button>
        {job?.done && job.state === "done" && !dl && state ? <Button onClick={async () => { const r = await link.run(state.export_id); if (r) setDl(r.data); }}>Cấp lại liên kết</Button> : null}
      </>}>
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2"><span className="text-muted">Trạng thái:</span><JobBadge job={job} /></div>
          {job && job.state !== "done" && job.done ? <Notice tone="danger" title="Không tạo được tệp">{job.error ?? "Quyền hoặc phạm vi đã thay đổi"}</Notice> : null}
          {job?.state === "done" ? <p className="text-muted">Tệp có watermark người xuất, gộp nhóm dưới ngưỡng riêng tư ({String(job.result?.suppressed_groups ?? 0)} nhóm), hết hạn sau 24 giờ. Liên kết tải có hiệu lực 5 phút, dùng một lần.</p> : <p className="text-muted">Máy chủ kiểm tra lại quyền và phạm vi khi tạo tệp; chưa xong thì chưa tải được.</p>}
          {dl ? <p className="text-xs text-muted">Liên kết hết hạn lúc {new Date(dl.expires_at).toLocaleTimeString("vi-VN")}.</p> : null}
        </div>
      </Modal>
    </>
  );
}

/** Thẻ KPI theo bố cục ảnh: biểu tượng, nhãn, số lớn, so sánh; nút định nghĩa (công thức, nguồn, khi nào N/A, as_of). */
export function KpiTile({ icon, iconClass, label, value, hint, hintTone = "neutral", definition, href, redacted }: { icon: React.ReactNode; iconClass?: string; label: React.ReactNode; value: React.ReactNode; hint?: React.ReactNode; hintTone?: "good" | "bad" | "neutral"; definition?: { formula: string; source?: string; na?: string; asOf?: string | null }; href?: string; redacted?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const body = (
    <div data-taki-kpi className={cn("flex h-full min-w-0 gap-3 rounded-lg border border-border bg-surface p-4 shadow-card", href && "hover:border-primary/50")}>
      <span data-taki-kpi-icon className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-lg", iconClass ?? "bg-primary-soft text-primary")}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {href ? <a href={href} data-taki-kpi-label className="truncate text-sm font-bold text-navy hover:text-primary hover:underline">{label}</a> : <p data-taki-kpi-label className="truncate text-sm font-bold text-navy">{label}</p>}
          {definition ? <button type="button" className="rounded text-muted hover:text-primary" aria-label={`Định nghĩa ${typeof label === "string" ? label : ""}`} onClick={() => setOpen(true)}><HelpCircle className="h-3.5 w-3.5" /></button> : null}
        </div>
        <p data-taki-kpi-value className="mt-0.5 truncate text-[28px] font-extrabold leading-tight tabular-nums text-navy">{redacted ? <span className="inline-flex items-center gap-1.5 text-base font-semibold text-muted"><Lock className="h-4 w-4" aria-hidden />Đã ẩn theo quyền</span> : value}</p>
        {hint ? <p className={cn("mt-0.5 text-[13px]", hintTone === "good" ? "text-success" : hintTone === "bad" ? "text-danger" : "text-muted")}>{hint}</p> : null}
      </div>
    </div>
  );
  return (
    <>
      {body}
      {definition ? (
        <Modal open={open} onClose={() => setOpen(false)} title={`Định nghĩa: ${typeof label === "string" ? label : "chỉ số"}`} size="sm">
          <dl className="space-y-3 text-sm">
            <div><dt className="font-semibold text-navy">Công thức</dt><dd>{definition.formula}</dd></div>
            {definition.source ? <div><dt className="font-semibold text-navy">Nguồn</dt><dd>{definition.source}</dd></div> : null}
            {definition.na ? <div><dt className="font-semibold text-navy">Khi nào là N/A</dt><dd>{definition.na}</dd></div> : null}
            <div><dt className="font-semibold text-navy">Dữ liệu tính đến</dt><dd>{definition.asOf ?? "chưa có"}</dd></div>
          </dl>
        </Modal>
      ) : null}
    </>
  );
}

/** Nhãn AI nhỏ màu tím (chỉ dùng cho nhãn/icon AI). */
export function AiTag({ children = "AI" }: { children?: React.ReactNode }) {
  return <span className="inline-flex items-center gap-1 rounded-full border border-ai/25 bg-ai-soft px-2 py-0.5 text-[11px] font-bold text-ai"><Sparkles className="h-3 w-3" aria-hidden />{children}</span>;
}

// ---------- Định dạng ----------

/** "2382213364" → "2,38 tỷ"; null → N/A. */
export function ty(v: string | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return "N/A";
  return `${(Number(v) / 1e9).toLocaleString("vi-VN", { minimumFractionDigits: digits, maximumFractionDigits: digits })} tỷ`;
}

export function trieu(v: string | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return "N/A";
  return `${(Number(v) / 1e6).toLocaleString("vi-VN", { minimumFractionDigits: digits, maximumFractionDigits: digits })} triệu`;
}

export function pct(v: string | number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || v === "") return "N/A";
  return `${(Number(v) * 100).toLocaleString("vi-VN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}

export function signedPct(v: string | number | null | undefined, digits = 1): string {
  if (v === null || v === undefined) return "";
  const n = Number(v) * 100;
  return `${n > 0 ? "+" : ""}${n.toLocaleString("vi-VN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}

export function num(v: string | number | null | undefined, digits = 1): string {
  if (v === null || v === undefined) return "N/A";
  return Number(v).toLocaleString("vi-VN", { maximumFractionDigits: digits });
}

export function monthShort(p: string): string {
  const [y, m] = p.split("-");
  return `${m}/${y}`;
}

export function dt(iso: string | null | undefined): string {
  if (!iso) return "N/A";
  return new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

/** Danh sách kỳ để chọn (12 tháng gần nhất tính từ tháng hiện tại theo đồng hồ demo). */
export function usePeriodOptions(count = 12): string[] {
  const { session } = useSession();
  return React.useMemo(() => {
    const now = session?.now ? new Date(session.now) : new Date();
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    }
    return out;
  }, [session?.now, count]);
}

export function defaultPeriodFromSession(nowIso: string | undefined): string {
  const now = nowIso ? new Date(nowIso) : new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function PeriodPicker({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: string[] }) {
  const id = React.useId();
  return (
    <label htmlFor={id} className="inline-flex items-center gap-2">
      <span className="sr-only">Kỳ báo cáo</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-10 rounded-md border border-border-strong bg-surface px-3 text-sm font-semibold text-navy focus:border-primary focus:outline-none">
        {options.map((o) => <option key={o} value={o}>{periodLabel(o)}</option>)}
      </select>
    </label>
  );
}

// ---------- Biểu đồ cột + đường ----------

export interface ComboPoint { label: string; bar: number | null; line: number | null; barLabel?: string; lineLabel?: string; neg?: number | null }

/**
 * Biểu đồ cột (trục trái) + đường (trục phải), SVG thuần. Cột có thể có phần âm (giảm) phía dưới cột chính.
 * Luôn kèm bảng ẩn cho trình đọc màn hình; giá trị null hiển thị "N/A" (không vẽ cột 0).
 */
export function ComboChart({ points, barName, lineName, barColor = "var(--color-primary)", negColor = "#b9a6ff", lineColor = "#18794e", barFormat, lineFormat, summary, height = 260, barMin }: { points: ComboPoint[]; barName: string; lineName?: string; barColor?: string; negColor?: string; lineColor?: string; barFormat: (v: number) => string; lineFormat?: (v: number) => string; summary: string; height?: number; barMin?: number }) {
  const W = 640;
  const H = height;
  const pad = { l: 46, r: lineName ? 46 : 12, t: 26, b: 30 };
  const bars = points.map((p) => p.bar).filter((v): v is number => v !== null);
  const lines = points.map((p) => p.line).filter((v): v is number => v !== null);
  const negs = points.map((p) => p.neg ?? 0);
  const bMax = Math.max(1, ...bars) * 1.15;
  const bMin = barMin ?? (negs.some((n) => n > 0) ? -Math.max(...negs) * 1.6 : 0);
  const lMax = lines.length ? Math.max(...lines) : 1;
  const lMin = lines.length ? Math.min(...lines) : 0;
  const lRange = Math.max(1e-9, lMax - lMin);
  const lLo = lMin - lRange * 0.6;
  const lHi = lMax + lRange * 0.4;
  const n = points.length;
  const slot = (W - pad.l - pad.r) / Math.max(1, n);
  const yb = (v: number) => H - pad.b - ((v - bMin) / (bMax - bMin)) * (H - pad.t - pad.b);
  const yl = (v: number) => H - pad.b - ((v - lLo) / Math.max(1e-9, lHi - lLo)) * (H - pad.t - pad.b);
  const cx = (i: number) => pad.l + slot * i + slot / 2;
  const bw = Math.min(64, slot * 0.62);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => bMin + t * (bMax - bMin));
  const linePts = points.map((p, i) => (p.line === null ? null : `${cx(i).toFixed(1)},${yl(p.line).toFixed(1)}`)).filter(Boolean);
  return (
    <figure className="w-full min-w-0">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={summary}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={pad.l} x2={W - pad.r} y1={yb(t)} y2={yb(t)} stroke="var(--color-border)" />
            <text x={pad.l - 6} y={yb(t) + 4} textAnchor="end" fontSize={10.5} fill="var(--color-muted)">{barFormat(t)}</text>
          </g>
        ))}
        {points.map((p, i) => (
          <g key={p.label}>
            {p.bar !== null ? (
              <>
                <rect x={cx(i) - bw / 2} y={yb(Math.max(0, p.bar))} width={bw} height={Math.max(1, yb(0) - yb(Math.max(0, p.bar)))} rx={3} fill={barColor} />
                <text x={cx(i)} y={yb(Math.max(0, p.bar)) + (yb(0) - yb(Math.max(0, p.bar)) > 26 ? 18 : -6)} textAnchor="middle" fontSize={12} fontWeight={700} fill={yb(0) - yb(Math.max(0, p.bar)) > 26 ? "#fff" : "var(--color-navy)"}>{p.barLabel ?? barFormat(p.bar)}</text>
              </>
            ) : (
              <text x={cx(i)} y={yb(0) - 6} textAnchor="middle" fontSize={11} fill="var(--color-muted)">N/A</text>
            )}
            {p.neg ? (
              <>
                <rect x={cx(i) - bw / 2} y={yb(0)} width={bw} height={Math.max(1, yb(-p.neg) - yb(0))} rx={3} fill={negColor} />
                <text x={cx(i)} y={yb(-p.neg) + 13} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--color-navy)">-{p.neg}</text>
              </>
            ) : null}
            <text x={cx(i)} y={H - 10} textAnchor="middle" fontSize={11} fill="var(--color-muted)">{p.label}</text>
          </g>
        ))}
        {lineName && linePts.length > 1 ? <polyline points={linePts.join(" ")} fill="none" stroke={lineColor} strokeWidth={2.5} strokeLinejoin="round" /> : null}
        {lineName ? points.map((p, i) => (p.line === null ? null : (
          <g key={`l${i}`}>
            <circle cx={cx(i)} cy={yl(p.line)} r={4} fill="#fff" stroke={lineColor} strokeWidth={2.5} />
            <rect x={cx(i) - 24} y={yl(p.line) - 26} width={48} height={17} rx={4} fill="#fff" stroke="var(--color-border)" />
            <text x={cx(i)} y={yl(p.line) - 14} textAnchor="middle" fontSize={10.5} fontWeight={700} fill={lineColor}>{p.lineLabel ?? (lineFormat ? lineFormat(p.line) : p.line)}</text>
          </g>
        ))) : null}
      </svg>
      <figcaption className="mt-1 flex flex-wrap items-center gap-4 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: barColor }} />{barName}</span>
        {points.some((p) => p.neg) ? <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: negColor }} />Giảm</span> : null}
        {lineName ? <span className="inline-flex items-center gap-1.5"><span className="inline-block h-0.5 w-5" style={{ background: lineColor }} />{lineName}</span> : null}
      </figcaption>
      <div className="sr-only">
        <table>
        <caption>{summary}</caption>
        <thead><tr><th>Kỳ</th><th>{barName}</th>{points.some((p) => p.neg) ? <th>Giảm</th> : null}{lineName ? <th>{lineName}</th> : null}</tr></thead>
        <tbody>{points.map((p) => <tr key={p.label}><td>{p.label}</td><td>{p.bar === null ? "N/A" : barFormat(p.bar)}</td>{points.some((x) => x.neg) ? <td>{p.neg ?? 0}</td> : null}{lineName ? <td>{p.line === null ? "N/A" : lineFormat ? lineFormat(p.line) : p.line}</td> : null}</tr>)}</tbody>
      </table>
      </div>
    </figure>
  );
}

export function errText(e: ApiError | null | undefined): string | null {
  if (!e) return null;
  return `${e.message}${e.code ? ` (${e.code})` : ""}`;
}
