import { describe, expect, it } from "vitest";
import { NAV_CONFIG, navForShell } from "./nav";
import { ROLES, permissionsForRoles } from "./permissions";

describe("menu dùng chung web + TAKI ONE", () => {
  it("đầy đủ khi không có hàm quyền, khớp số mục menu web", () => {
    const nav = navForShell();
    expect(nav).toHaveLength(1);
    expect(nav[0].items).toHaveLength(NAV_CONFIG.length);
    for (const i of nav[0].items) expect(i.path.startsWith("/")).toBe(true);
  });
  it("lọc theo quyền và đổi đích mục Quản trị", () => {
    expect(navForShell(() => false)).toEqual([]);
    const only = navForShell((p) => p === "admin.integrations");
    expect(only[0].items).toEqual([{ label: "Quản trị", path: "/admin/integrations" }]);
    const aud = navForShell((p) => p === "audit.read");
    expect(aud[0].items[0].path).toBe("/admin/permissions");
    for (const r of Object.keys(ROLES)) {
      const perms = permissionsForRoles([r]);
      for (const g of navForShell((p) => perms.has(p))) expect(g.items.length).toBeLessThanOrEqual(NAV_CONFIG.length);
    }
  });
});
