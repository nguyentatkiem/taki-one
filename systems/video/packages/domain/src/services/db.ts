import pg from 'pg';

// bigint (int8) trả về number khi an toàn; tiền đơn vị nhỏ của VND không vượt 2^53
pg.types.setTypeParser(20, (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : v;
});
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric

export type Db = pg.Pool | pg.PoolClient;
export type Pool = pg.Pool;

export function createPool(connectionString: string, max = 10): pg.Pool {
  return new pg.Pool({ connectionString, max, idleTimeoutMillis: 30_000 });
}

export async function q<T = Record<string, any>>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db.query(sql, params as any[]);
  return r.rows as T[];
}

export async function one<T = Record<string, any>>(db: Db, sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(db, sql, params);
  return rows[0] ?? null;
}

/** Chạy trong giao dịch; tự rollback khi lỗi. Lồng giao dịch thì dùng lại client hiện tại. */
export async function tx<T>(db: Db, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  if (!(db instanceof pg.Pool)) return fn(db as pg.PoolClient);
  const c = await db.connect();
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Số thứ tự theo workspace (mã video TAKI-VD-0001...). */
export async function nextCounter(db: Db, workspaceId: string, key: string): Promise<number> {
  const r = await one<{ value: number }>(
    db,
    `insert into counters (workspace_id, key, value) values ($1, $2, 1)
     on conflict (workspace_id, key) do update set value = counters.value + 1 returning value`,
    [workspaceId, key],
  );
  return Number(r!.value);
}
