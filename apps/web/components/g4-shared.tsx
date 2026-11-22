"use client";
/**
 * Thành phần dùng chung của nhóm G4 (S22-S28): chọn website theo URL, nhãn mức độ/trạng thái issue,
 * chip Core Web Vitals (N/A không tô đỏ), nhãn rủi ro, theo dõi job, thông báo changeset đã tạo (chưa áp dụng).
 */
import * as React from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { Notice, Select, StatusBadge, type Tone } from "@taki/design-system";
import { api, useUrlState } from "@/lib/api";
import { useSession } from "@/lib/session";

// ---------- Website ----------
/** Website đang chọn lưu trên URL (?site=). Rỗng = website đầu tiên của dự án (API tự chọn). */
export function useSiteParam(extra: Record<string, string> = {}) {
  const { session } = useSession();
  const [state, setState] = useUrlState({ site: "", ...extra });
  const sites = session?.current?.sites ?? [];
  const siteId = state.site || sites[0]?.id || "";
  return { state, setState, siteId, sites, qsSite: state.site ? `site_id=${encodeURIComponent(state.site)}` : siteId ? `site_id=${encodeURIComponent(siteId)}` : "" };
}

export function SiteSelect({ value, sites, onChange }: { value: string; sites: { id: string; domain: string }[]; onChange: (id: string) => void }) {
  if (sites.length <= 1) return sites[0] ? <span className="inline-flex h-10 items-center rounded-md border border-border-strong bg-surface px-3 text-sm text-navy">{sites[0].domain}</span> : null;
  return (
    <label className="inline-flex items-center gap-2 text-sm">
      <span className="sr-only">Website</span>
      <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Chọn website" className="h-10 min-w-[200px]">
        {sites.map((s) => (
          <option key={s.id} value={s.id}>{s.domain}</option>
        ))}
      </Select>
    </label>
  );
}

// ---------- Nhãn ----------
export const SEVERITY_LABEL: Record<string, string> = { critical: "Nghiêm trọng", high: "Cao", medium: "Trung bình", low: "Thấp", info: "Thông tin" };
export const SEVERITY_TONE: Record<string, Tone> = { critical: "danger", high: "danger", medium: "warning", low: "info", info: "neutral" };
export function SevBadge({ severity }: { severity: string }) {
  return <StatusBadge tone={SEVERITY_TONE[severity] ?? "neutral"}>{SEVERITY_LABEL[severity] ?? severity}</StatusBadge>;
}

export const ISSUE_STATUS_LABEL: Record<string, string> = { open: "Đang mở", in_progress: "Đang xử lý", resolved: "Đã sửa (có bằng chứng)", reopened: "Mở lại", accepted_risk: "Chấp nhận rủi ro" };
const ISSUE_STATUS_TONE: Record<string, Tone> = { open: "warning", in_progress: "pending", resolved: "success", reopened: "danger", accepted_risk: "neutral" };
export function IssueStatusBadge({ status }: { status: string }) {
  return <StatusBadge tone={ISSUE_STATUS_TONE[status] ?? "neutral"}>{ISSUE_STATUS_LABEL[status] ?? status}</StatusBadge>;
}

export const CATEGORY_LABEL: Record<string, string> = { status: "Mã phản hồi", redirect: "Redirect", canonical: "Canonical", robots: "Robots / noindex", title: "Tiêu đề", content_duplicate: "Nội dung", internal_links: "Liên kết nội bộ", structured_data: "Dữ liệu có cấu trúc", image: "Hình ảnh", hreflang: "Hreflang", render: "Render", performance: "Hiệu suất", sitemap: "Sitemap", index: "Index" };

export const RISK_LABEL: Record<string, string> = { low: "Thấp", medium: "Trung bình", high: "Cao", critical: "Nghiêm trọng" };
export function RiskBadge({ risk }: { risk: string }) {
  return <StatusBadge tone={risk === "critical" || risk === "high" ? "danger" : risk === "medium" ? "warning" : "info"}>Rủi ro {RISK_LABEL[risk]?.toLowerCase() ?? risk}</StatusBadge>;
}

// ---------- Core Web Vitals ----------
export function fmtMs(v: number | null | undefined): string {
  if (v === null || v === undefined) return "N/A";
  return v >= 1000 ? `${(v / 1000).toLocaleString("vi-VN", { maximumFractionDigits: 1, minimumFractionDigits: 1 })} s` : `${Math.round(v).toLocaleString("vi-VN")} ms`;
}
export function fmtCls(v: number | null | undefined): string {
  if (v === null || v === undefined) return "N/A";
  return v.toLocaleString("vi-VN", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
}
const RATING: Record<string, { tone: Tone; label: string }> = { good: { tone: "success", label: "Tốt" }, needs_improvement: { tone: "warning", label: "Cần cải thiện" }, poor: { tone: "danger", label: "Kém" } };
/** Chip giá trị CWV. Thiếu mẫu hiện N/A màu trung tính kèm lý do (không tô đỏ như lỗi tốc độ). */
export function CwvChip({ value, rating, reason, kind }: { value: number | null; rating: string | null; reason?: string | null; kind: "ms" | "cls" }) {
  if (value === null) return <span title={reason ?? "Không có dữ liệu"} className="inline-flex min-w-[64px] cursor-help justify-center rounded-md border border-dashed border-border-strong bg-subtle px-2 py-1 text-sm text-muted">N/A<span className="sr-only">: {reason}</span></span>;
  const r = rating ? RATING[rating] : null;
  const cls = r?.tone === "success" ? "bg-success-soft text-success" : r?.tone === "warning" ? "bg-warning-soft text-warning" : r?.tone === "danger" ? "bg-danger-soft text-danger" : "bg-subtle text-navy";
  return <span title={r?.label} className={`inline-flex min-w-[64px] justify-center rounded-md px-2 py-1 text-sm font-semibold tabular-nums ${cls}`}>{kind === "cls" ? fmtCls(value) : fmtMs(value)}<span className="sr-only"> ({r?.label ?? "chưa xếp loại"})</span></span>;
}

// ---------- Liên kết ----------
export function UrlLink({ id, path, url }: { id: string | null; path: string; url?: string }) {
  if (!id) return <span className="break-all text-text" title={url}>{path}</span>;
  return <Link href={`/technical/urls/${id}`} className="break-all font-medium text-primary hover:underline" title={url}>{path}</Link>;
}

export function ExternalSource({ href, label = "Mở nguồn" }: { href: string; label?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">
      {label} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
    </a>
  );
}

/** Thông báo sau khi tạo changeset: chỉ là bản nháp ở gateway, chưa áp dụng lên website. */
export function ChangesetNotice({ result, onClose }: { result: { changeset_id: string; risk: string; status: string; approval_requirement?: { approvers: number; roles: string[]; forbidSelf: boolean }; note?: string } | null; onClose?: () => void }) {
  if (!result) return null;
  const req = result.approval_requirement;
  return (
    <Notice tone="info" title={`Đã tạo changeset ${result.changeset_id} (chưa áp dụng)`}>
      <span className="block">{result.note ?? "Changeset cần preflight, duyệt và thực thi qua gateway."}</span>
      <span className="mt-1 flex flex-wrap items-center gap-2">
        <RiskBadge risk={result.risk} />
        {req ? <span className="text-xs text-muted">Cần {req.approvers} người duyệt ({req.roles.join(", ")}){req.forbidSelf ? ", khác người tạo" : ""}</span> : null}
        <Link href={`/publishing/${result.changeset_id}`} className="text-sm font-semibold text-primary hover:underline">Mở changeset</Link>
        {onClose ? <button type="button" onClick={onClose} className="text-xs text-muted hover:text-navy">Ẩn</button> : null}
      </span>
    </Notice>
  );
}

// ---------- Job ----------
/** Theo dõi job dài (crawl) tới khi xong; gọi onDone một lần. */
export function useJobWatch(onDone: () => void) {
  const [job, setJob] = React.useState<{ id: string; state: string; error: string | null } | null>(null);
  const done = React.useRef(onDone);
  done.current = onDone;
  React.useEffect(() => {
    if (!job || JOB_TERMINAL.includes(job.state)) return;
    const t = setTimeout(() => {
      api.get<{ id: string; state: string; last_error: string | null }>(`/jobs/${job.id}`)
        .then((r) => {
          setJob({ id: r.data.id, state: r.data.state, error: r.data.last_error });
          if (JOB_TERMINAL.includes(r.data.state)) done.current();
        })
        .catch(() => setJob((j) => (j ? { ...j, state: "failed", error: "Không đọc được trạng thái job" } : j)));
    }, 1500);
    return () => clearTimeout(t);
  }, [job]);
  return { job, watch: (id: string) => setJob({ id, state: "queued", error: null }), clear: () => setJob(null) };
}

const JOB_TERMINAL = ["done", "failed", "dead", "invalid_scope", "cancelled", "blocked"];
export const JOB_LABEL: Record<string, string> = { queued: "Trong hàng đợi", running: "Đang chạy", done: "Hoàn tất", failed: "Thất bại", dead: "Thất bại (dead letter)", invalid_scope: "Sai phạm vi", cancelled: "Đã huỷ", blocked: "Bị chặn" };
