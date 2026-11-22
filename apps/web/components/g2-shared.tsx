"use client";
/**
 * Thành phần dùng chung của nhóm màn G2 (S08-S13): nhãn intent/độ tin cậy/coverage, chọn website, hiển thị lỗi API
 * có mã + trace, ô chọn từ danh sách. Chỉ nhóm G2 dùng file này.
 */
import * as React from "react";
import { Notice, Select, StatusBadge, type Tone } from "@taki/design-system";
import type { ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";

export const INTENT_LABEL: Record<string, string> = { informational: "Tìm hiểu", commercial: "Thương mại", transactional: "Giao dịch", navigational: "Điều hướng", mixed: "Hỗn hợp" };
const INTENT_TONE: Record<string, Tone> = { informational: "info", commercial: "warning", transactional: "success", navigational: "neutral", mixed: "ai" };

export function IntentBadge({ intent }: { intent: string | null | undefined }) {
  if (!intent) return <StatusBadge tone="neutral" icon={false}>Chưa phân loại</StatusBadge>;
  return <StatusBadge tone={INTENT_TONE[intent] ?? "neutral"} icon={false}>{INTENT_LABEL[intent] ?? intent}</StatusBadge>;
}

export const CONF_LABEL: Record<string, string> = { high: "Cao", medium: "Trung bình", low: "Thấp, cần review", insufficient: "Không đủ dữ liệu, cần review" };
export function ConfidenceBadge({ value, label }: { value: string; label?: string }) {
  const tone: Tone = value === "high" ? "success" : value === "medium" ? "info" : "warning";
  return <StatusBadge tone={tone}>{label ?? CONF_LABEL[value] ?? value}</StatusBadge>;
}

export const COVERAGE_LABEL: Record<string, string> = { missing: "Còn thiếu", planned: "Đã lên kế hoạch", drafted: "Bản nháp", published: "Đã xuất bản" };
export const COVERAGE_TONE: Record<string, Tone> = { missing: "danger", planned: "neutral", drafted: "warning", published: "success" };
export const COVERAGE_COLOR: Record<string, string> = { missing: "#D92D20", planned: "#667085", drafted: "#F79009", published: "#12B76A" };
export function CoverageBadge({ state }: { state: string }) {
  return <StatusBadge tone={COVERAGE_TONE[state] ?? "neutral"}>{COVERAGE_LABEL[state] ?? state}</StatusBadge>;
}

export const KW_STATUS_LABEL: Record<string, string> = { active: "Đã chuẩn hoá", review: "Cần rà soát", excluded: "Đã loại" };
export const KW_STATUS_TONE: Record<string, Tone> = { active: "success", review: "warning", excluded: "neutral" };

export const ROLE_LABEL: Record<string, string> = { writer: "Writer", editor: "Editor", expert: "Chuyên gia", technical: "Technical SEO", developer: "Developer", publisher: "Publisher", analyst: "Analyst", strategist: "Strategist" };
export const WORK_STATE_LABEL: Record<string, string> = { backlog: "Backlog", planned: "Lên kế hoạch", in_progress: "Đang làm", blocked: "Bị chặn", done: "Hoàn tất", cancelled: "Đã huỷ" };
export const WORK_STATE_TONE: Record<string, Tone> = { backlog: "neutral", planned: "info", in_progress: "pending", blocked: "danger", done: "success", cancelled: "neutral" };
export const AGENT_NAME: Record<string, string> = { A01: "SEO Orchestrator", A02: "Industry Knowledge", A03: "Research & SERP", A04: "Strategy & Topic", A05: "Technical Auditor", A06: "Content Architect", A07: "Writer & Refresher", A08: "Editorial & Fact QA", A09: "Link & Schema", A10: "Publisher", A11: "Analyst & AI Visibility", A12: "Learning & Policy" };

/** Website đang chọn trong dự án; đổi website lưu vào URL qua callback. */
export function useSites() {
  const { session } = useSession();
  return session?.current?.sites ?? [];
}

export function SiteSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const sites = useSites();
  if (sites.length <= 1) return null;
  return (
    <label className="block min-w-[180px]">
      <span className="mb-1 block text-xs font-semibold text-navy">Website</span>
      <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Chọn website">
        <option value="">Website mặc định</option>
        {sites.map((s) => (
          <option key={s.id} value={s.id}>{s.domain}</option>
        ))}
      </Select>
    </label>
  );
}

/** Lỗi API hiển thị inline: thông điệp, mã, mã yêu cầu. */
export function ApiErrorNotice({ error, title }: { error: ApiError | null; title?: string }) {
  if (!error) return null;
  return (
    <Notice tone="danger" title={title ?? error.message}>
      {title ? <p>{error.message}</p> : null}
      <p className="text-xs">Mã {error.code}{error.correlationId ? ` · Trace ${error.correlationId}` : ""}{error.requestId ? ` · Yêu cầu ${error.requestId}` : ""}</p>
    </Notice>
  );
}

/** Ô lọc dạng select có nhãn (bộ lọc trên URL). */
export function FilterSelect({ label, value, onChange, options, allLabel = "Tất cả" }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; allLabel?: string }) {
  const id = React.useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-navy">{label}</label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
    </div>
  );
}

export function shortUrl(u: string | null | undefined): string {
  if (!u) return "";
  try {
    const x = new URL(u);
    return `${x.hostname}${x.pathname === "/" ? "" : x.pathname}`;
  } catch {
    return u;
  }
}

/** Số thập phân kiểu Việt (dấu phẩy). */
export function dec(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "N/A";
  return v.toLocaleString("vi-VN", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}
