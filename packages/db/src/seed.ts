/**
 * Nạp fixtures. Bảng nghiệp vụ được chèn trong tenantTx nên vẫn đi qua RLS (như luồng ghi thật).
 */
import { buildFixtures, type FixtureSet } from "@taki/fixtures";
import type { Db, Queryable } from "./client";

const SYSTEM_TABLES = new Set(["tenants", "users", "provider_accounts"]);

function toParam(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  return v;
}

export async function insertRows(q: Queryable, table: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const batch = Math.max(1, Math.floor(20000 / cols.length));
  for (let i = 0; i < rows.length; i += batch) {
    const chunk = rows.slice(i, i + batch);
    const params: unknown[] = [];
    // Dòng không có cột (nhóm khác thêm cột vào cùng bảng) dùng DEFAULT của schema thay vì NULL
    const values = chunk.map((r) => `(${cols.map((c) => { if (!(c in r) || r[c] === undefined) return "DEFAULT"; params.push(toParam(r[c])); return `$${params.length}`; }).join(",")})`);
    await q.query(`INSERT INTO ${table} (${cols.map((c) => `"${c}"`).join(",")}) VALUES ${values.join(",")}`, params);
  }
}

/** Thứ tự chèn theo fx.order (bảng cha trước bảng con). */
export async function seedFixtures(db: Db, fx: FixtureSet = buildFixtures()): Promise<{ tables: number; rows: number }> {
  let total = 0;
  const tables = fx.order.filter((t) => (fx.tables[t] ?? []).length);
  await db.systemTx(async (q) => {
    for (const t of tables) {
      if (!SYSTEM_TABLES.has(t)) continue;
      await insertRows(q, t, fx.tables[t]);
      total += fx.tables[t].length;
    }
  });
  const tenantIds = (fx.tables["tenants"] ?? []).map((r) => String(r.id));
  for (const tenantId of tenantIds) {
    await db.tenantTx(tenantId, async (q) => {
      for (const t of tables) {
        if (SYSTEM_TABLES.has(t)) continue;
        const own = fx.tables[t].filter((r) => r.tenant_id === tenantId);
        await insertRows(q, t, own);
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
