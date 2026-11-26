/**
 * Bộ fixtures mô phỏng (demo mode + test). Không phải dữ liệu thật của khách hàng hay doanh nghiệp nào.
 * Xương sống (world.ts) + module nhóm (modules/gN.ts) bổ sung bảng của mình theo thứ tự extraOrder.
 */
import { worldTables, productTables, pipelineTables, customerTables, leadTables, opportunityTables, quoteTables, settingsTables } from "./world";
import { CORE_ORDER } from "./order";
import { MODULES } from "./modules";
import type { Row } from "./util";

export * from "./util";
export * from "./ids";
export { DEMO_LOGINS, DEMO_PASSWORD, DEMO_MFA_CODE, PEOPLE, OWNER, TEAMS, PRODUCTS, STAGES, LOSS_REASONS, CUSTOMERS, LEADS, OPPORTUNITIES, CALENDAR, hashPassword } from "./world";

export interface FixtureSet {
  tables: Record<string, Row[]>;
  order: string[];
}

/** Mã hiển thị tiếp theo theo tiền tố (LD-121, KH-015, OPP-206, Q-205…) tính từ dữ liệu đã có. */
function codeSequences(tables: Record<string, Row[]>): Row[] {
  const out = new Map<string, { tenant_id: string; prefix: string; next_value: number }>();
  const scan = (table: string) => {
    for (const r of tables[table] ?? []) {
      const m = /^([A-Z]+)-(\d+)$/.exec(String(r.code ?? ""));
      if (!m) continue;
      const key = `${r.tenant_id}:${m[1]}`;
      const n = Number(m[2]) + 1;
      const cur = out.get(key);
      if (!cur || cur.next_value < n) out.set(key, { tenant_id: String(r.tenant_id), prefix: m[1], next_value: n });
    }
  };
  for (const t of ["leads", "customers", "opportunities", "quotes", "support_cases"]) scan(t);
  return [...out.values()];
}

export function buildFixtures(): FixtureSet {
  const tables: Record<string, Row[]> = {};
  const merge = (src: Record<string, Row[]>) => {
    for (const [k, rows] of Object.entries(src)) (tables[k] ??= []).push(...rows);
  };
  merge(worldTables());
  merge(productTables());
  merge(pipelineTables());
  merge(customerTables());
  merge(leadTables());
  merge(opportunityTables());
  merge(quoteTables());
  merge(settingsTables());
  for (const m of MODULES) merge(m.tables(tables));
  for (const fin of MODULES) fin.finalize?.(tables);
  tables.code_sequences = codeSequences(tables);
  const order = [...CORE_ORDER, ...MODULES.flatMap((m) => m.extraOrder)];
  const missing = Object.keys(tables).filter((t) => !order.includes(t));
  if (missing.length) throw new Error(`Fixtures có bảng không nằm trong thứ tự chèn: ${missing.join(", ")}`);
  return { tables, order };
}
