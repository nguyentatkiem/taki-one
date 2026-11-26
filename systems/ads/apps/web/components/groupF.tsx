"use client";
/**
 * Thành phần dùng chung nhóm F: Xưởng nội dung (S16), Soạn và duyệt mẫu (S29), Tạo chiến dịch (S17),
 * Kiểm tra trước khi xuất bản (S30), Trợ lý AI và báo cáo (S19).
 * Thumbnail dựng bằng CSS/SVG (không ảnh ngoài, không gradient). Xem trước không giống tuyệt đối mọi vị trí.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Check, CheckCircle2, ChevronRight, Clock3, ExternalLink, Heart, Image as ImageIcon, Info, MessageCircle, MoreHorizontal, Play, Share2, ThumbsUp, Type, Video, XCircle } from "lucide-react";
import { PlatformIcon, StatusBadge, cn, type Tone } from "@taki/design-system";

// ---------- Kiểu dữ liệu ----------
export interface ThumbStyle { kicker?: string; title?: string; sub?: string; tone?: string }
export interface CreativeItem {
  id: string; name: string; product_id: string | null; product_name: string | null; format: string; format_label: string; hook_tag: string | null; message_tag: string | null; tags: string[]; platforms: string[];
  status: string; status_label: string; current_version: number; approved_version: number | null; thumbnail_style: ThumbStyle; headline: string | null;
  metrics: { ctr: number | null; spend_minor: string | null; qualified_leads: number | null; cost_per_qualified_lead_minor: string | null; has_data: boolean };
  asset: null | { id: string; name: string; mime: string; width: number | null; height: number | null; duration_s: number | null; kind: string };
  created_at: string; updated_at: string; version: number;
}
export interface Check { key: string; group: string; label: string; ok: boolean; severity: "error" | "warning" | "info"; detail: string; refs: string[] }
export interface VersionContent { headline: string; body: string; cta: string; landing_url: string; description?: string }
export interface VersionRow {
  id: string; version_no: number; state: string; state_label: string; is_current: boolean; is_approved_version: boolean; content: VersionContent; asset_ids: string[]; claim_ids: string[]; offer_id: string | null;
  content_hash: string; approval_hash: string | null; approved_by_name: string | null; approved_at: string | null; created_by: string; created_by_name: string | null; created_at: string; changes: string[]; check_summary: { errors: number; warnings: number; ok: boolean };
}
export interface AssetRow { id: string; name: string; mime: string; kind: string; width: number | null; height: number | null; duration_s: number | null; license_scope: string; owner: string; expires_at: string | null; scan_state: string; rights_ok: boolean; rights_note: string; usable: boolean }
export interface CreativeDetail extends CreativeItem {
  versions: VersionRow[]; current_version_detail: VersionRow | null; checks: Check[]; check_summary: { errors: number; warnings: number; ok: boolean };
  limits: Record<string, { label: string; headline: number | null; body: number; description: number | null; headline_split?: boolean }>; limits_note: string;
  assets_catalog: AssetRow[];
  claims_catalog: { id: string; subject: string; value: string; verification: string; valid_until: string | null; conflict_id: string | null; usable: boolean; note: string }[];
  offers_catalog: { id: string; name: string; status: string; start_at: string; end_at: string; usable: boolean; note: string }[];
  usage: { id: string; name: string; delivery_status: string; campaign_id: string; campaign_name: string; account_name: string; provider: string }[];
  can: { edit_reason: string | null; submit_reason: string | null; approve_reason: string | null; reject_reason: string | null; variant_reason: string | null };
  four_eyes_note: string;
}

// ---------- Tiện ích ----------
export function fmtDuration(s: number | null | undefined): string {
  if (s === null || s === undefined) return "";
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}

export function hostOf(url: string | null | undefined): string {
  try {
    return new URL(url ?? "").hostname;
  } catch {
    return "trang-dich.example.com";
  }
}

export function charCount(s: string | null | undefined): number {
  return [...(s ?? "")].length;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error("Không đọc được file"));
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve(s.includes(",") ? s.slice(s.indexOf(",") + 1) : s);
    };
    r.readAsDataURL(file);
  });
}

export const CREATIVE_TONE: Record<string, Tone> = { approved: "success", in_review: "pending", draft: "warning", rejected: "danger", archived: "neutral" };

export function CreativeStatusBadge({ status, label }: { status: string; label: string }) {
  const icon = status === "approved" ? <Check className="h-3.5 w-3.5" aria-hidden /> : status === "in_review" ? <Clock3 className="h-3.5 w-3.5" aria-hidden /> : status === "rejected" ? <XCircle className="h-3.5 w-3.5" aria-hidden /> : undefined;
  return <StatusBadge tone={CREATIVE_TONE[status] ?? "neutral"} icon={icon}>{label}</StatusBadge>;
}

// ---------- Thumbnail CSS/SVG ----------
const TONES: Record<string, { bg: string; accent: string; ink: string; soft: string }> = {
  blue: { bg: "#DCEBFB", accent: "#0176D3", ink: "#032D60", soft: "#B9D8F6" },
  navy: { bg: "#DFE7F2", accent: "#032D60", ink: "#032D60", soft: "#B7C7DC" },
  orange: { bg: "#E3EEFB", accent: "#C2410C", ink: "#032D60", soft: "#F6D3B8" },
  purple: { bg: "#E6ECFA", accent: "#6F4BC3", ink: "#2E1F5E", soft: "#D3C6F1" },
  green: { bg: "#DDEFF0", accent: "#18794E", ink: "#0F3D33", soft: "#BFE1CF" },
  red: { bg: "#E8EEF8", accent: "#BA2532", ink: "#032D60", soft: "#F1C4C9" },
  gray: { bg: "#E9EDF2", accent: "#59677C", ink: "#1F2937", soft: "#CBD3DE" }
};

function Illustration({ tone, kind }: { tone: (typeof TONES)[string]; kind: string }) {
  // Minh hoạ phẳng: người + laptop + biểu đồ (không dùng ảnh ngoài)
  return (
    <svg viewBox="0 0 160 140" className="h-full w-full" aria-hidden>
      <circle cx="112" cy="56" r="44" fill={tone.soft} />
      <rect x="18" y="84" width="58" height="36" rx="4" fill="#fff" stroke={tone.soft} strokeWidth="2" />
      <rect x="26" y="104" width="7" height="10" rx="1" fill={tone.accent} opacity="0.55" />
      <rect x="37" y="98" width="7" height="16" rx="1" fill={tone.accent} opacity="0.75" />
      <rect x="48" y="92" width="7" height="22" rx="1" fill={tone.accent} />
      <rect x="59" y="96" width="7" height="18" rx="1" fill={tone.accent} opacity="0.65" />
      <circle cx="112" cy="44" r="15" fill="#F3D2B8" />
      <path d="M97 40c0-11 8-17 16-17s15 6 15 16c-4-5-10-7-16-7s-11 3-15 8z" fill={tone.ink} />
      <path d="M86 128c2-24 13-38 26-38s24 14 26 38z" fill={tone.accent} />
      <rect x="92" y="104" width="44" height="26" rx="3" fill="#E5E7EB" stroke="#CBD3DE" />
      <rect x="86" y="128" width="56" height="4" rx="2" fill="#CBD3DE" />
      {kind === "video" ? null : <path d="M138 18l10 5-10 5-10-5z" fill={tone.ink} opacity="0.85" />}
    </svg>
  );
}

export function CreativeThumb({ style, format, durationS, status, statusLabel, className, compact }: { style: ThumbStyle; format: string; durationS?: number | null; status?: string; statusLabel?: string; className?: string; compact?: boolean }) {
  const tone = TONES[style.tone ?? "blue"] ?? TONES.blue;
  return (
    <div className={cn("relative aspect-[1.91/1] w-full overflow-hidden rounded-md", className)} style={{ background: tone.bg }} role="img" aria-label={`Hình minh hoạ mẫu: ${style.title ?? ""}`}>
      <div className="absolute inset-y-0 right-0 w-[46%]">
        <Illustration tone={tone} kind={format} />
      </div>
      <div className={cn("relative flex h-full w-[60%] flex-col justify-center gap-1", compact ? "px-2.5" : "px-4")}>
        {style.kicker ? <span className={cn("w-max max-w-full truncate rounded px-1.5 py-0.5 font-bold uppercase tracking-wide text-white", compact ? "text-[8px]" : "text-[10px]")} style={{ background: tone.accent }}>{style.kicker}</span> : null}
        <p className={cn("line-clamp-3 font-extrabold leading-tight", compact ? "text-[12px]" : "text-[17px]")} style={{ color: tone.ink }}>{style.title}</p>
        {style.sub ? <p className={cn("line-clamp-2 leading-snug", compact ? "text-[9px]" : "text-[11px]")} style={{ color: tone.ink, opacity: 0.8 }}>{style.sub}</p> : null}
      </div>
      {status && statusLabel ? <span className="absolute left-2 top-2"><CreativeStatusBadge status={status} label={statusLabel} /></span> : null}
      {format === "video" ? (
        <>
          <span className="absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 shadow" aria-hidden>
            <Play className="h-5 w-5" style={{ color: tone.accent }} fill={tone.accent} />
          </span>
          {durationS ? <span className="absolute bottom-2 right-2 rounded bg-navy/80 px-1.5 py-0.5 text-[11px] font-semibold text-white">{fmtDuration(durationS)}</span> : null}
        </>
      ) : (
        <span className="absolute bottom-2 right-2 flex h-6 w-6 items-center justify-center rounded bg-white/80 text-navy" aria-hidden>
          {format === "text" ? <Type className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
        </span>
      )}
    </div>
  );
}

export function FormatIcon({ format, className }: { format: string; className?: string }) {
  if (format === "video") return <Video className={cn("h-3.5 w-3.5", className)} aria-hidden />;
  if (format === "text") return <Type className={cn("h-3.5 w-3.5", className)} aria-hidden />;
  return <ImageIcon className={cn("h-3.5 w-3.5", className)} aria-hidden />;
}

// ---------- Xem trước theo kênh ----------
export function AdPreview({ platform, content, style, format, durationS, brand }: { platform: string; content: VersionContent; style: ThumbStyle; format: string; durationS?: number | null; brand: string }) {
  const host = hostOf(content.landing_url);
  if (platform === "google") {
    const heads = content.headline.split("|").map((s) => s.trim()).filter(Boolean);
    return (
      <div className="rounded-lg border border-border bg-surface p-4" aria-label="Xem trước quảng cáo Google Search">
        <p className="text-xs text-text"><b>Được tài trợ</b></p>
        <div className="mt-1 flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-subtle text-xs font-bold text-navy">{brand.slice(0, 1)}</span>
          <div className="min-w-0">
            <p className="truncate text-sm text-text">{brand}</p>
            <p className="truncate text-xs text-muted">{host}</p>
          </div>
        </div>
        <p className="mt-2 text-[18px] leading-snug text-[#1a0dab]">{heads.join(" | ") || "Tiêu đề"}</p>
        <p className="mt-1 text-sm leading-relaxed text-text">{content.body}</p>
        <p className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary">{content.cta} <ChevronRight className="h-3 w-3" aria-hidden /></p>
      </div>
    );
  }
  if (platform === "tiktok") {
    return (
      <div className="mx-auto w-full max-w-[260px] overflow-hidden rounded-xl bg-[#111] text-white" aria-label="Xem trước quảng cáo TikTok">
        <div className="relative aspect-[9/14]">
          <div className="absolute inset-x-0 top-10">
            <CreativeThumb style={style} format={format} durationS={durationS} compact />
          </div>
          <div className="absolute right-2 top-1/2 flex -translate-y-1/2 flex-col items-center gap-3 text-[10px]" aria-hidden>
            <Heart className="h-5 w-5" /><MessageCircle className="h-5 w-5" /><Share2 className="h-5 w-5" />
          </div>
          <div className="absolute inset-x-0 bottom-0 space-y-1.5 p-3">
            <p className="text-xs font-bold">@{brand.toLowerCase().replace(/\s+/g, "")} · Được tài trợ</p>
            <p className="line-clamp-3 text-[12px] leading-snug">{content.body}</p>
            <span className="block rounded bg-[#FE2C55] py-1.5 text-center text-xs font-bold">{content.cta}</span>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface" aria-label="Xem trước quảng cáo Meta">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-sm font-black text-white">{brand.slice(0, 1)}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-navy">{brand}</p>
          <p className="text-[11px] text-muted">Được tài trợ</p>
        </div>
        <MoreHorizontal className="h-4 w-4 text-muted" aria-hidden />
      </div>
      <p className="line-clamp-3 px-3 pb-2 text-[13px] leading-snug text-text">{content.body}</p>
      <CreativeThumb style={style} format={format} durationS={durationS} className="rounded-none" />
      <div className="flex items-center justify-between gap-3 bg-subtle px-3 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-[11px] uppercase text-muted">{host}</p>
          <p className="line-clamp-2 text-sm font-semibold text-navy">{content.headline}</p>
          {content.description ? <p className="truncate text-xs text-muted">{content.description}</p> : null}
        </div>
        <span className="shrink-0 rounded-md border border-border-strong bg-surface px-3 py-1.5 text-xs font-semibold text-navy">{content.cta}</span>
      </div>
      <div className="flex justify-around border-t border-border py-2 text-xs text-muted" aria-hidden>
        <span className="inline-flex items-center gap-1"><ThumbsUp className="h-3.5 w-3.5" />Thích</span>
        <span className="inline-flex items-center gap-1"><MessageCircle className="h-3.5 w-3.5" />Bình luận</span>
        <span className="inline-flex items-center gap-1"><Share2 className="h-3.5 w-3.5" />Chia sẻ</span>
      </div>
    </div>
  );
}

// ---------- Checklist ----------
export function PreflightList({ checks, groups }: { checks: Check[]; groups?: string[] }) {
  const list = groups ? checks.filter((c) => groups.includes(c.group)) : checks;
  return (
    <ul className="divide-y divide-border">
      {list.map((c) => {
        const tone = c.ok ? "success" : c.severity === "warning" ? "warning" : c.severity === "info" ? "info" : "danger";
        const Icon = c.ok ? CheckCircle2 : c.severity === "warning" ? AlertTriangle : c.severity === "info" ? Info : XCircle;
        return (
          <li key={c.key} className="flex items-start gap-2.5 py-2.5 text-sm">
            <Icon className={cn("mt-0.5 h-5 w-5 shrink-0", c.ok ? "text-success" : c.severity === "warning" ? "text-warning" : "text-danger")} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className={cn("font-medium", c.ok ? "text-text" : c.severity === "warning" ? "text-warning" : "text-danger")}>{c.label}</p>
              <p className="text-xs text-muted">{c.detail}</p>
            </div>
            <StatusBadge tone={tone} icon={false}>{c.ok ? "Hợp lệ" : c.severity === "warning" ? "Cần xem" : "Chặn"}</StatusBadge>
          </li>
        );
      })}
    </ul>
  );
}

// ---------- Wizard ----------
export function BuilderStepper({ steps, current, done, onSelect }: { steps: { key: string; label: string }[]; current: string; done: string[]; onSelect: (k: string) => void }) {
  const idx = steps.findIndex((s) => s.key === current);
  return (
    <ol className="flex items-start overflow-x-auto px-2 py-3" aria-label="Các bước tạo chiến dịch">
      {steps.map((s, i) => {
        const active = s.key === current;
        const isDone = done.includes(s.key) && !active;
        return (
          <li key={s.key} className="flex min-w-[96px] flex-1 items-start">
            <button type="button" onClick={() => onSelect(s.key)} aria-current={active ? "step" : undefined} className="flex w-full flex-col items-center gap-1.5 rounded-md px-1 py-1 text-center focus-visible:outline-2 focus-visible:outline-primary">
              <span className={cn("flex h-8 w-8 items-center justify-center rounded-full border-2 text-sm font-bold", active ? "border-primary bg-primary text-white" : isDone ? "border-success bg-success-soft text-success" : "border-border-strong bg-surface text-muted")}>
                {isDone ? <Check className="h-4 w-4" aria-hidden /> : i + 1}
              </span>
              <span className={cn("text-[13px]", active ? "font-bold text-primary" : "text-text")}>{s.label}</span>
              {isDone ? <span className="sr-only">(đã lưu)</span> : null}
            </button>
            {i < steps.length - 1 ? <span className={cn("mt-4 h-0.5 min-w-[12px] flex-1", i < idx ? "bg-primary" : "bg-border")} aria-hidden /> : null}
          </li>
        );
      })}
    </ol>
  );
}

export function DonutAmount({ parts, center, sub, size = 150 }: { parts: { key: string; value: number; color: string; label: string }[]; center: string; sub?: string; size?: number }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  const r = (size - 22) / 2;
  const c = 2 * Math.PI * r;
  let off = 0;
  return (
    <div className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }} role="img" aria-label={`${center}${sub ? ` ${sub}` : ""}: ${parts.map((p) => `${p.label} ${Math.round((p.value / total) * 100)}%`).join(", ")}`}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--color-subtle)" strokeWidth={18} fill="none" />
        {parts.map((p) => {
          const len = (p.value / total) * c;
          const el = <circle key={p.key} cx={size / 2} cy={size / 2} r={r} stroke={p.color} strokeWidth={18} fill="none" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-off} />;
          off += len;
          return el;
        })}
      </svg>
      <div className="absolute text-center">
        <p className="text-xl font-extrabold text-navy">{center}</p>
        {sub ? <p className="text-[11px] text-muted">{sub}</p> : null}
      </div>
    </div>
  );
}

export function ProviderAccountCard({ provider, name, sub, selected, disabledReason, onSelect }: { provider: string; name: string; sub: string; selected: boolean; disabledReason: string | null; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={Boolean(disabledReason)}
      aria-pressed={selected}
      title={disabledReason ?? undefined}
      className={cn("flex w-full items-start gap-3 rounded-lg border-2 p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60", selected ? "border-primary bg-primary-soft" : "border-border bg-surface hover:border-border-strong")}
    >
      <span className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border", selected ? "border-primary bg-primary text-white" : "border-border-strong")} aria-hidden>{selected ? <Check className="h-3 w-3" /> : null}</span>
      <PlatformIcon provider={provider} size={22} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-navy">{name}</span>
        <span className="block text-xs text-muted">{sub}</span>
        {disabledReason ? <span className="mt-1 block text-xs text-danger">{disabledReason}</span> : null}
      </span>
    </button>
  );
}

export function SourceLink({ href, children }: { href?: string | null; children: React.ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-primary hover:underline">
      {children}
      <ExternalLink className="h-3 w-3" aria-hidden />
    </Link>
  );
}
