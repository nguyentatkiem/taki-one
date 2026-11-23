/**
 * Bộ fixtures minh hoạ (demo mode + test). Không phải dữ liệu thật của doanh nghiệp hay người lao động nào.
 * Xương sống (world.ts) + module nhóm (modules/gN.ts) bổ sung bảng của mình theo thứ tự extraOrder.
 */
import { worldTables, conversationTables, projectTables, settingsTables } from "./world";
import { CORE_ORDER } from "./order";
import { MODULES } from "./modules";
import type { Row } from "./util";

export * from "./util";
export * from "./ids";
export { DEMO_LOGINS, DEMO_PASSWORD, DEMO_MFA_CODE, PEOPLE, DEPARTMENTS, GUEST, CONVERSATIONS, PROJECTS, ALL_EMPLOYEES, deptMembers, hashPassword } from "./world";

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
  merge(conversationTables());
  merge(projectTables());
  merge(settingsTables());
  for (const m of MODULES) merge(m.tables(tables));
  const order = [...CORE_ORDER, ...MODULES.flatMap((m) => m.extraOrder)];
  const missing = Object.keys(tables).filter((t) => !order.includes(t));
  if (missing.length) throw new Error(`Fixtures có bảng không nằm trong thứ tự chèn: ${missing.join(", ")}`);
  for (const fin of MODULES) fin.finalize?.(tables);
  return { tables, order };
}
