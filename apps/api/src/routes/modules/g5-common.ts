/**
 * Tiện ích dùng chung của nhóm G5 (S29-S34): kiểm module theo website, quyền "một trong", tên người dùng.
 * Module chưa bật cho site đang chọn → trả trạng thái rõ ràng kèm cách bật (không giả dữ liệu).
 */
import { DomainError, type Permission } from "@taki/contracts";
import type { Ctx, SiteInfo } from "../../context";

export type G5Module = "international" | "commerce" | "local" | "ai_visibility";

export const MODULE_INFO: Record<G5Module, { label: string; how_to_enable: string[] }> = {
  international: {
    label: "Đa ngôn ngữ và thị trường",
    how_to_enable: ["Owner hoặc SEO Lead bật module 'Đa ngôn ngữ' cho website trong Thiết lập dự án (/projects)", "Khai báo locale, thị trường, tiền tệ và thư mục cho từng ngôn ngữ", "Chạy crawl để thu thẻ hreflang, canonical và HTTP status của từng cặp trang"]
  },
  commerce: {
    label: "Thương mại điện tử",
    how_to_enable: ["Owner hoặc SEO Lead bật module 'Thương mại điện tử' cho website trong Thiết lập dự án (/projects)", "Kết nối nguồn catalog chính thức (feed hoặc CMS) ở trang Kết nối (/connections)", "Đồng bộ lần đầu để có giá, tồn kho, biến thể kèm thời điểm nguồn"]
  },
  local: {
    label: "SEO địa phương",
    how_to_enable: ["Owner hoặc SEO Lead bật module 'Địa phương' cho website trong Thiết lập dự án (/projects)", "Khai báo chi nhánh thật với nguồn chuẩn (trang location đã duyệt)", "Kết nối hồ sơ doanh nghiệp địa phương ở trang Kết nối và kiểm tra capability từng thao tác"]
  },
  ai_visibility: {
    label: "Hiện diện AI",
    how_to_enable: ["Owner hoặc SEO Lead bật module 'Hiện diện AI' cho website trong Thiết lập dự án (/projects)", "Tạo và khoá bộ câu hỏi mẫu có phương pháp (locale, giai đoạn, số lần lặp)", "Đặt ngân sách nhóm 'ai_visibility' cho tháng trước khi chạy mẫu"]
  }
};

export function siteRef(site: SiteInfo) {
  return { id: site.id, domain: site.domain, modules: site.modules, default_locale: site.default_locale, cms_type: site.cms_type };
}

/** Trả payload "module chưa bật" hoặc null nếu module đã bật. */
export function moduleDisabled(site: SiteInfo, module: G5Module) {
  if (site.modules.includes(module)) return null;
  const info = MODULE_INFO[module];
  return { module_enabled: false as const, module, module_label: info.label, how_to_enable: info.how_to_enable, site: siteRef(site), message: `Module ${info.label} chưa bật cho website ${site.domain}` };
}

/** Mutation trên site có module tắt → CAPABILITY_UNAVAILABLE (không ghi dữ liệu giả). */
export function assertModule(site: SiteInfo, module: G5Module) {
  if (!site.modules.includes(module)) throw new DomainError("CAPABILITY_UNAVAILABLE", `Module ${MODULE_INFO[module].label} chưa bật cho website ${site.domain}`, { context: { module, how_to_enable: MODULE_INFO[module].how_to_enable } });
}

/** Cần ít nhất một trong các quyền. */
export function requireAny(ctx: Ctx, ...perms: Permission[]) {
  if (!perms.some((p) => ctx.has(p))) throw new DomainError("FORBIDDEN_SCOPE", "Bạn không có quyền thực hiện thao tác này", { context: { missing_permission: perms.join(" | ") } });
}

/** Tên người dùng trong tenant hiện tại (bảng users là bảng hệ thống, chỉ lấy id + tên của thành viên). */
export async function userNames(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const uniq = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!uniq.length) return {};
  const rows = await ctx.q<{ id: string; name: string }>("SELECT u.id, u.name FROM users u JOIN memberships m ON m.user_id = u.id AND m.tenant_id = $2 WHERE u.id = ANY($1)", [uniq, ctx.tenant.id]);
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

/** Thành viên có quyền vào dự án (để giao người duyệt). Không trả email. */
export async function projectMembers(ctx: Ctx, projectId: string, roles: string[]): Promise<{ id: string; name: string; roles: string[] }[]> {
  const rows = await ctx.q<{ id: string; name: string; roles: string[]; project_ids: string[] | null; project_roles: Record<string, string[]> }>(
    "SELECT u.id, u.name, m.roles, m.project_ids, m.project_roles FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.status = 'active' AND u.status = 'active' ORDER BY u.name",
    [ctx.tenant.id]
  );
  return rows
    .filter((r) => !r.project_ids || r.project_ids.includes(projectId))
    .map((r) => ({ id: r.id, name: r.name, roles: r.project_roles?.[projectId]?.length ? r.project_roles[projectId] : r.roles }))
    .filter((r) => r.roles.some((x) => roles.includes(x)));
}

export function hoursBetween(a: string | Date, b: string | Date): number {
  return Math.round(((new Date(b).getTime() - new Date(a).getTime()) / 3_600_000) * 10) / 10;
}
