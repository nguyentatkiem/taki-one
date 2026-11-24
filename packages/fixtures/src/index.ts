/**
 * Bộ fixtures minh hoạ DEMO-A (demo mode + test). Không phải dữ liệu thật của doanh nghiệp hay chính sách TAKI đã ban hành.
 * world.ts (tổ chức, nhân viên, tài khoản đối tác, chính sách duyệt, kết nối) + demo.ts (DEMO-A) + modules/gN.ts (bổ sung của nhóm).
 */
import { worldTables } from "./world";
import { demoTables } from "./demo";
import { CORE_ORDER } from "./order";
import { MODULES } from "./modules";
import type { Row } from "./util";

export * from "./util";
export * from "./ids";
export { DEMO_LOGINS, PARTNER_LOGINS, DEMO_PASSWORD, DEMO_MFA_CODE, PEOPLE, PARTNER_PEOPLE, hashPassword } from "./world";
export { DEMO_A_EXPECTED, ORDERS, POL1_RULE, POLICY } from "./demo";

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
