/**
 * Bộ fixtures minh hoạ (demo mode + test). Không phải dữ liệu thật của doanh nghiệp, khách hàng hay tài khoản nào.
 * world.ts (tổ chức, người, chính sách) + demo.ts (DEMO-A + fixture tình huống riêng) + modules/gN.ts (bổ sung của nhóm).
 */
import { worldTables } from "./world";
import { demoTables } from "./demo";
import { CORE_ORDER } from "./order";
import { MODULES } from "./modules";
import type { Row } from "./util";

export * from "./util";
export * from "./ids";
export { DEMO_LOGINS, DEMO_PASSWORD, DEMO_MFA_CODE, PEOPLE, PORTAL_LOGINS, hashPassword } from "./world";
export { DEMO_A_EXPECTED } from "./demo";

export interface FixtureSet {
  tables: Record<string, Row[]>;
  order: string[];
}

export function buildFixtures(): FixtureSet {
  const tables: Record<string, Row[]> = {};
  const merge = (src: Record<string, Row[]>) => {
    for (const [k, rows] of Object.entries(src)) (tables[k] ??= []).push(...rows);
  };
  merge(worldTables());
  merge(demoTables());
  for (const m of MODULES) merge(m.tables(tables));
  const order = [...CORE_ORDER, ...MODULES.flatMap((m) => m.extraOrder)];
  const missing = Object.keys(tables).filter((t) => !order.includes(t));
  if (missing.length) throw new Error(`Fixtures có bảng không nằm trong thứ tự chèn: ${missing.join(", ")}`);
  for (const fin of MODULES) fin.finalize?.(tables);
  return { tables, order };
}
