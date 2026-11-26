"use client";
/**
 * Thành phần và nhãn dùng chung của nhóm màn G1 (S02-S07). Chỉ nhóm G1 sửa file này.
 */
import * as React from "react";
import { StatusBadge, type Tone } from "@taki/design-system";

export const FRESH_LABEL: Record<string, string> = { fresh: "Mới", delayed: "Trễ", stale: "Cũ", unknown: "Chưa rõ" };
export const FRESH_TONE: Record<string, Tone> = { fresh: "success", delayed: "warning", stale: "danger", unknown: "neutral" };

export const CONN_LABEL: Record<string, string> = { connected: "Đã kết nối", expired: "Token hết hạn", error: "Lỗi kết nối", not_connected: "Chưa kết nối", revoked: "Đã thu hồi", pending_auth: "Chờ cấp quyền", not_configured: "Chưa cấu hình" };
export const CONN_TONE: Record<string, Tone> = { connected: "success", expired: "danger", error: "danger", not_connected: "neutral", revoked: "danger", pending_auth: "warning", not_configured: "neutral" };

export const PROJECT_STATUS: Record<string, { label: string; tone: Tone }> = {
  active: { label: "Đang hoạt động", tone: "success" },
  setup: { label: "Đang khởi tạo", tone: "warning" },
  paused: { label: "Tạm dừng", tone: "neutral" },
  archived: { label: "Đã lưu trữ", tone: "neutral" }
};

export const AUTONOMY_LABEL: Record<string, string> = { observe: "Chỉ quan sát", suggest: "Đề xuất", draft: "Soạn nháp", reviewed_publish: "Đăng sau duyệt", bounded_auto: "Tự động có giới hạn" };
export const CMS_LABEL: Record<string, string> = { none: "Chưa có CMS", wordpress: "WordPress", shopify: "Shopify", webflow: "Webflow", headless: "Headless", static: "Tĩnh" };
export const MODULE_LABEL: Record<string, string> = { content: "Nội dung", technical: "Kỹ thuật", international: "Đa ngôn ngữ", ai_visibility: "Hiện diện AI", experiments: "Thử nghiệm", commerce: "Thương mại", local: "Địa phương" };
export const RIGHTS_LABEL: Record<string, string> = { public: "Công khai", internal_only: "Chỉ nội bộ", licensed: "Theo license", restricted: "Hạn chế" };
export const RIGHTS_TONE: Record<string, Tone> = { public: "success", internal_only: "warning", licensed: "info", restricted: "danger" };
export const TRUST_LABEL: Record<string, string> = { official: "Chính thức", expert_verified: "Chuyên gia xác minh", unverified: "Chưa kiểm chứng", third_party: "Bên thứ ba" };
export const KIND_LABEL: Record<string, string> = { product_doc: "Tài liệu sản phẩm", price_list: "Bảng giá", policy: "Chính sách", case_study: "Case study", expert_qa: "Hỏi đáp chuyên gia", faq: "FAQ", sales_script: "Kịch bản bán hàng", glossary: "Thuật ngữ", brand_guide: "Hướng dẫn thương hiệu", research: "Nghiên cứu", web_page: "Trang web", other: "Khác" };
export const ROLE_LABEL: Record<string, string> = { writer: "Writer", editor: "Editor", expert: "Chuyên gia", technical: "Technical SEO", developer: "Developer", publisher: "Publisher", analyst: "Analyst", strategist: "Strategist" };
export const CONFIRM_LABEL: Record<string, { label: string; tone: Tone }> = {
  missing: { label: "Chưa trả lời", tone: "neutral" },
  draft: { label: "Nháp", tone: "info" },
  confirmed: { label: "Đã xác nhận", tone: "success" },
  needs_expert: { label: "Cần chuyên gia", tone: "warning" }
};
export const EVAL_LABEL: Record<string, { label: string; tone: Tone }> = {
  pass: { label: "Đạt", tone: "success" },
  abstain_ok: { label: "Đạt (nói chưa biết đúng lúc)", tone: "success" },
  fail: { label: "Chưa đạt", tone: "danger" },
  not_run: { label: "Chưa chạy", tone: "neutral" }
};
export const GOAL_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Nháp", tone: "neutral" },
  pending_approval: { label: "Chờ duyệt", tone: "warning" },
  approved: { label: "Đã duyệt", tone: "success" },
  superseded: { label: "Bị thay thế", tone: "neutral" }
};

export function FreshBadge({ freshness, through }: { freshness: string; through?: string | null }) {
  return (
    <StatusBadge tone={FRESH_TONE[freshness] ?? "neutral"} title={through ? `Dữ liệu tới ${through}` : "Chưa có ngày dữ liệu"}>
      {FRESH_LABEL[freshness] ?? freshness}
      {through ? ` · ${through.split("-").reverse().join("/")}` : ""}
    </StatusBadge>
  );
}

export function ConnBadge({ status }: { status: string }) {
  return <StatusBadge tone={CONN_TONE[status] ?? "neutral"}>{CONN_LABEL[status] ?? status}</StatusBadge>;
}

export function DemoTag({ show = true }: { show?: boolean }) {
  if (!show) return null;
  return <span className="inline-flex items-center rounded border border-primary/30 bg-primary-soft px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-primary" title="Chế độ minh hoạ: không gọi API thật">Demo</span>;
}

/** Dòng nhãn + giá trị nhỏ gọn dùng trong panel. */
export function Line({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border py-2 text-sm last:border-0">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 text-right font-medium text-navy">{children}</span>
    </div>
  );
}

/** Ngày YYYY-MM-DD → DD/MM/YYYY; null → "N/A". */
export function vnDate(d: string | null | undefined): string {
  if (!d) return "N/A";
  const s = d.slice(0, 10).split("-");
  return s.length === 3 ? `${s[2]}/${s[1]}/${s[0]}` : d;
}

/** Thanh tiến độ nhỏ có nhãn số (không dùng màu làm thông tin duy nhất). */
export function MiniBar({ value, max, tone = "info", label }: { value: number; max: number; tone?: "info" | "success" | "warning" | "danger"; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  const color = tone === "success" ? "bg-success" : tone === "warning" ? "bg-warning" : tone === "danger" ? "bg-danger" : "bg-primary";
  return (
    <div className="w-full" role="img" aria-label={label}>
      <div className="h-2 w-full overflow-hidden rounded-full bg-subtle">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
