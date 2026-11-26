/**
 * Nạp bộ dữ liệu minh hoạ. Bảng nghiệp vụ được chèn trong tenantTx nên vẫn đi qua RLS
 * (không cần quyền owner, giống luồng ghi thật).
 */
import { buildFixtures, type FixtureSet } from "@taki/test-fixtures";
import type { Db, Queryable } from "./client";

const SYSTEM_TABLES = new Set(["tenants", "users"]);

function toParam(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "object" && v !== null && "__json" in (v as Record<string, unknown>)) {
    return JSON.stringify((v as { __json: unknown }).__json, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  }
  if (typeof v === "bigint") return v.toString();
  return v;
}

export async function insertRows(q: Queryable, table: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const batch = Math.max(1, Math.floor(30000 / cols.length));
  for (let i = 0; i < rows.length; i += batch) {
    const chunk = rows.slice(i, i + batch);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${cols.map((c) => { params.push(toParam(r[c])); return `$${params.length}`; }).join(",")})`);
    await q.query(`INSERT INTO ${table} (${cols.map((c) => `"${c}"`).join(",")}) VALUES ${values.join(",")}`, params);
  }
}

export async function seedFixtures(db: Db, fx: FixtureSet = buildFixtures()): Promise<{ tables: number; rows: number }> {
  let total = 0;
  const tables = Object.entries(fx.tables);
  await db.systemTx(async (q) => {
    for (const [table, rows] of tables) {
      if (!SYSTEM_TABLES.has(table)) continue;
      await insertRows(q, table, rows);
      total += rows.length;
    }
    await insertRows(q, "demo_platform_state", fx.demoPlatformState.map((d) => ({ provider: d.provider, external_id: d.external_id, state: { __json: d.state }, faults: { __json: d.faults } })));
  });
  const tenantIds = (fx.tables["tenants"] ?? []).map((r) => String(r.id));
  for (const tenantId of tenantIds) {
    await db.tenantTx(tenantId, async (q) => {
      for (const [table, rows] of tables) {
        if (SYSTEM_TABLES.has(table)) continue;
        const own = rows.filter((r) => r.tenant_id === tenantId);
        await insertRows(q, table, own);
        total += own.length;
      }
    });
  }
  return { tables: tables.length, rows: total };
}

export async function isSeeded(db: Db): Promise<boolean> {
  const r = await db.system.query<{ n: string | number | bigint }>("SELECT count(*) AS n FROM tenants");
  return Number(r.rows[0]?.n ?? 0) > 0;
}
