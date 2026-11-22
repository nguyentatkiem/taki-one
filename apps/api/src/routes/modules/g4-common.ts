/**
 * Tiện ích dùng chung của nhóm G4 (S22-S28): quyền "một trong các quyền", URL trong phạm vi site,
 * ngày theo timezone tenant, ngưỡng Core Web Vitals có version, vùng template bị loại trừ khi chèn link.
 */
import { DomainError, type Permission } from "@taki/contracts";
import type { Queryable, Row } from "@taki/db";
import { checkUrl, normalizeUrl } from "@taki/domain";
import type { Ctx, SiteInfo } from "../../context";
import { iso } from "../../http";

/** Queryable đọc theo RLS tenant (dùng cho hàm runtime chỉ đọc như activePolicy, changedToday). */
export function readQ(ctx: Ctx): Queryable {
  return { query: async <T extends Row = Row>(sql: string, params?: unknown[]) => ({ rows: await ctx.q<T>(sql, params) }) };
}

/** Cần ít nhất một quyền trong danh sách (server luôn kiểm, UI chỉ khoá nút). */
export function requireAny(ctx: Ctx, ...perms: Permission[]) {
  if (!perms.some((p) => ctx.has(p))) throw new DomainError("FORBIDDEN_SCOPE", "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: perms.join(" | ") } });
}

export function pathOf(u: string): string {
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
}

/** Đổi đường dẫn tương đối hoặc URL tuyệt đối về URL chuẩn hoá trong phạm vi host được phép (chặn SSRF/ngoài scope). */
export function scopedUrl(site: SiteInfo, input: string, extraHosts: string[] = []): string {
  const raw = input.trim();
  const abs = raw.startsWith("/") ? `https://${site.domain}${raw}` : raw;
  const hosts = [...site.allowed_hosts, ...extraHosts].map((h) => h.toLowerCase());
  const g = checkUrl(abs, { allowedHosts: hosts });
  if (!g.ok) throw new DomainError("SCOPE_UNSAFE", g.reason, { context: { url: raw } });
  return normalizeUrl(abs).normalized;
}

/** Ngày YYYY-MM-DD theo timezone tenant (không dùng giờ máy chủ). */
export function localDate(at: string | Date, timeZone: string): string {
  const d = typeof at === "string" ? new Date(at) : at;
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export const isoOrNull = iso;

export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const r = await ctx.db.system.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ANY($1)", [list]);
  return new Map(r.rows.map((u) => [u.id, u.name]));
}

/** Thành viên đang hoạt động có quyền vào dự án hiện tại (để giao sửa / chọn owner). */
export async function projectMembers(ctx: Ctx, roles?: string[]): Promise<{ id: string; name: string; roles: string[] }[]> {
  const p = ctx.requireProject();
  const mems = await ctx.q<{ user_id: string; roles: string[]; project_ids: string[] | null; project_roles: Record<string, string[]> | null }>("SELECT user_id, roles, project_ids, project_roles FROM memberships WHERE status = 'active'");
  const inScope = mems
    .filter((m) => !m.project_ids || m.project_ids.includes(p.id))
    .map((m) => ({ id: m.user_id, roles: m.project_roles?.[p.id]?.length ? m.project_roles[p.id] : m.roles }))
    .filter((m) => !roles || m.roles.some((r) => roles.includes(r)));
  const names = await userNames(ctx, inScope.map((m) => m.id));
  return inScope.map((m) => ({ ...m, name: names.get(m.id) ?? m.id })).filter((m) => !m.roles.includes("ai_service")).sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

// ---------- Core Web Vitals ----------
export const CWV_THRESHOLDS = {
  version: "cwv_2024",
  lcp_ms: { good: 2500, poor: 4000, label: "LCP" },
  inp_ms: { good: 200, poor: 500, label: "INP" },
  cls: { good: 0.1, poor: 0.25, label: "CLS" }
} as const;

export type CwvRating = "good" | "needs_improvement" | "poor";

export function rateCwv(metric: "lcp_ms" | "inp_ms" | "cls", value: number | null): CwvRating | null {
  if (value === null || value === undefined) return null;
  const t = CWV_THRESHOLDS[metric];
  return value <= t.good ? "good" : value > t.poor ? "poor" : "needs_improvement";
}

// ---------- Liên kết nội bộ ----------
/** Vùng template không chèn link ngữ cảnh (P06): menu, footer, header, sidebar, checkout, chính sách, tài khoản. */
export const LINK_EXCLUDED_BLOCKS = ["menu", "nav", "header", "footer", "sidebar", "breadcrumb"];
export const LINK_EXCLUDED_PATHS = ["/gio-hang", "/thanh-toan", "/checkout", "/tai-khoan", "/chinh-sach", "/dieu-khoan", "/bao-mat", "/wp-admin"];
export const LINK_MAX_PER_PAGE_CAP = 5;
export const LINK_GENERIC_ANCHORS = ["tại đây", "xem thêm", "click here", "bấm vào đây", "link", "đây"];

export function excludedZone(sourceUrl: string, blockId: string | null): string | null {
  const b = (blockId ?? "").toLowerCase();
  if (LINK_EXCLUDED_BLOCKS.some((x) => b === x || b.startsWith(`${x}-`) || b.startsWith(`${x}_`))) return `Vùng "${blockId}" là template điều hướng, không chèn link ngữ cảnh`;
  const p = pathOf(sourceUrl);
  const hit = LINK_EXCLUDED_PATHS.find((x) => p.startsWith(x));
  if (hit) return `Trang ${p} thuộc nhóm checkout/chính sách/tài khoản bị loại trừ`;
  return null;
}

// ---------- Index / quota ----------
/** Hạn mức minh hoạ theo ngày (timezone tenant). Live dùng quota thật của từng nhà cung cấp. */
export const INSPECTION_DAILY_QUOTA = 10;
export const INDEXNOW_DAILY_URL_QUOTA = 200;
export const INDEXING_API_ELIGIBLE_TYPES = ["job_posting", "broadcast_event"];

export function indexingApiEligibility(pageType: string | null): { eligible: boolean; reason: string } {
  if (pageType && INDEXING_API_ELIGIBLE_TYPES.includes(pageType)) return { eligible: true, reason: "Trang JobPosting/BroadcastEvent: đủ điều kiện Google Indexing API" };
  return { eligible: false, reason: "Google Indexing API chỉ dành cho trang JobPosting hoặc BroadcastEvent (livestream). Dùng sitemap và kiểm tra URL." };
}

// ---------- Audit score ----------
export const AUDIT_SCORE_VERSION = "audit_score_v1";
export const AUDIT_WEIGHTS: Record<string, number> = { critical: 10, high: 5, medium: 2, low: 0.5, info: 0 };
export const AUDIT_FORMULA = "100 − Σ trọng số mức độ × min(số URL bị ảnh hưởng, 5); trọng số: nghiêm trọng 10, cao 5, trung bình 2, thấp 0,5, thông tin 0. Chỉ tính issue open/in_progress/reopened; accepted_risk và resolved không tính. Chỉ số nội bộ, không phải điểm của Google.";

export function auditScore(issues: { severity: string; status: string; scope_count: number }[]): { value: number; penalty: number; counted: number } {
  const active = issues.filter((i) => ["open", "in_progress", "reopened"].includes(i.status));
  const penalty = active.reduce((s, i) => s + (AUDIT_WEIGHTS[i.severity] ?? 0) * Math.min(Math.max(1, Number(i.scope_count) || 1), 5), 0);
  return { value: Math.max(0, Math.round((100 - penalty) * 10) / 10), penalty: Math.round(penalty * 10) / 10, counted: active.length };
}
