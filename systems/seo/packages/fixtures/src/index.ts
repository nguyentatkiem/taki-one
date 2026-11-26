/**
 * Bộ fixtures minh hoạ (demo mode + test). Không phải dữ liệu thật của doanh nghiệp nào.
 * Gộp lõi (core/content/growth) và phần bổ sung của 6 nhóm màn (modules/g1..g6).
 */
import { coreTables } from "./core";
import { contentTables } from "./content";
import { growthTables } from "./growth";
import { CORE_ORDER } from "./order";
import * as g1 from "./modules/g1";
import * as g2 from "./modules/g2";
import * as g3 from "./modules/g3";
import * as g4 from "./modules/g4";
import * as g5 from "./modules/g5";
import * as g6 from "./modules/g6";
import type { Row } from "./util";

export * from "./util";
export * from "./core";
export { BODY_AI_AGENT } from "./content";

export interface FixtureSet {
  tables: Record<string, Row[]>;
  order: string[];
}

const MODULES = [g1, g2, g3, g4, g5, g6];

export function buildFixtures(): FixtureSet {
  const tables: Record<string, Row[]> = {};
  const merge = (src: Record<string, Row[]>) => {
    for (const [k, rows] of Object.entries(src)) (tables[k] ??= []).push(...rows);
  };
  merge(coreTables());
  merge(contentTables());
  merge(growthTables());
  for (const m of MODULES) merge(m.tables());
  const order = [...CORE_ORDER, ...MODULES.flatMap((m) => m.extraOrder)];
  const missing = Object.keys(tables).filter((t) => !order.includes(t));
  if (missing.length) throw new Error(`Fixtures có bảng không nằm trong thứ tự chèn: ${missing.join(", ")}`);
  return { tables, order };
}
