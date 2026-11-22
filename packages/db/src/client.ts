/**
 * Lớp truy cập Postgres dùng chung cho PGlite (demo, nhúng) và node-postgres (production).
 * Mọi truy vấn nghiệp vụ chạy qua forTenant() để đặt app.tenant_id trong transaction,
 * RLS ở database chặn đọc ghi chéo tenant kể cả khi code quên điều kiện tenant_id.
 */
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { readdirSync, readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Row = Record<string, any>;
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
}

export interface Db {
  kind: "pglite" | "pg";
  /** Truy vấn hệ thống không gắn tenant (jobs, outbox, sessions, users). */
  system: Queryable;
  /** Transaction hệ thống. */
  systemTx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Transaction trong phạm vi tenant: đặt app.tenant_id, RLS có hiệu lực. */
  tenantTx<T>(tenantId: string, fn: (q: Queryable) => Promise<T>, opts?: { userId?: string }): Promise<T>;
  /** Truy vấn đơn trong phạm vi tenant. */
  tq<T extends Row = Row>(tenantId: string, sql: string, params?: unknown[]): Promise<T[]>;
  /** Truy vấn theo user (memberships của chính user qua mọi tenant). */
  userTx<T>(userId: string, fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

export function listMigrations(): { name: string; sql: string }[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name), "utf8") }));
}

async function setCtx(q: Queryable, tenantId: string | null, userId: string | null) {
  await q.query("select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? "", userId ?? ""]);
}

function wrapPglite(pgl: PGlite): Db {
  const asQ = (x: { query: PGlite["query"] }): Queryable => ({
    query: async (sql, params) => {
      const r = await x.query(sql, params as any[]);
      return { rows: r.rows as any[], affectedRows: r.affectedRows };
    }
  });
  const system = asQ(pgl);
  return {
    kind: "pglite",
    system,
    systemTx: (fn) => pgl.transaction(async (tx) => fn(asQ(tx))),
    tenantTx: (tenantId, fn, opts) =>
      pgl.transaction(async (tx) => {
        const q = asQ(tx);
        await setCtx(q, tenantId, opts?.userId ?? null);
        return fn(q);
      }),
    tq: async (tenantId, sql, params) =>
      pgl.transaction(async (tx) => {
        const q = asQ(tx);
        await setCtx(q, tenantId, null);
        return (await q.query(sql, params)).rows as any[];
      }),
    userTx: (userId, fn) =>
      pgl.transaction(async (tx) => {
        const q = asQ(tx);
        await setCtx(q, null, userId);
        return fn(q);
      }),
    close: () => pgl.close()
  };
}

function wrapPg(pool: pg.Pool): Db {
  const tx = async <T>(fn: (q: Queryable) => Promise<T>, ctx?: { tenantId?: string | null; userId?: string | null }): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const q: Queryable = { query: async (sql, params) => { const r = await client.query(sql, params as any[]); return { rows: r.rows, affectedRows: r.rowCount ?? 0 }; } };
      if (ctx) await setCtx(q, ctx.tenantId ?? null, ctx.userId ?? null);
      const out = await fn(q);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  };
  return {
    kind: "pg",
    system: { query: async (sql, params) => { const r = await pool.query(sql, params as any[]); return { rows: r.rows, affectedRows: r.rowCount ?? 0 }; } },
    systemTx: (fn) => tx(fn),
    tenantTx: (tenantId, fn, opts) => tx(fn, { tenantId, userId: opts?.userId ?? null }),
    tq: (tenantId, sql, params) => tx(async (q) => (await q.query(sql, params)).rows as any[], { tenantId }),
    userTx: (userId, fn) => tx(fn, { userId }),
    close: () => pool.end()
  };
}

async function migrate(q: Queryable & { exec?: (sql: string) => Promise<unknown> }, exec: (sql: string) => Promise<unknown>) {
  await exec("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const done = new Set((await q.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
  for (const m of listMigrations()) {
    if (done.has(m.name)) continue;
    await exec(m.sql);
    await q.query("INSERT INTO schema_migrations (name) VALUES ($1)", [m.name]);
  }
}

export interface OpenDbOptions {
  databaseUrl?: string | null;
  dataDir?: string | null; // PGlite: null = bộ nhớ
}

/**
 * Mở DB, chạy migration bằng role owner, rồi hạ quyền về taki_app để RLS có hiệu lực.
 */
export async function openDb(opts: OpenDbOptions = {}): Promise<Db> {
  if (opts.databaseUrl) {
    pg.types.setTypeParser(20, (v) => BigInt(v)); // int8 → bigint, không mất độ chính xác tiền
    const admin = new pg.Pool({ connectionString: opts.databaseUrl, max: 2 });
    const adminQ: Queryable = { query: async (sql, params) => { const r = await admin.query(sql, params as any[]); return { rows: r.rows }; } };
    await migrate(adminQ, (sql) => admin.query(sql));
    await admin.end();
    const pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 10 });
    pool.on("connect", (c) => { c.query("SET ROLE taki_app").catch(() => undefined); });
    return wrapPg(pool);
  }
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true });
  const pgl = opts.dataDir ? new PGlite(opts.dataDir) : new PGlite();
  await pgl.waitReady;
  await migrate({ query: async (sql, params) => ({ rows: (await pgl.query(sql, params as any[])).rows as any[] }) }, (sql) => pgl.exec(sql));
  await pgl.exec("SET ROLE taki_app");
  return wrapPglite(pgl);
}

export function ensureDir(p: string) {
  mkdirSync(p, { recursive: true });
}
