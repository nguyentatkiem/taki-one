/**
 * Bộ chạy migration SQL tuần tự. Mỗi file trong database/migrations chạy đúng một lần,
 * ghi vào bảng schema_migrations. Dùng: tsx database/migrate.ts [--reset]
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(here, 'migrations');

export async function migrate(databaseUrl: string, opts: { reset?: boolean; log?: boolean } = {}) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    if (opts.reset) {
      await client.query('drop schema if exists public cascade; create schema public;');
    }
    await client.query(`create table if not exists schema_migrations (
      name text primary key, applied_at timestamptz not null default now())`);
    const done = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name));
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into schema_migrations(name) values ($1)', [f]);
        await client.query('commit');
        if (opts.log) console.log(`✓ ${f}`);
      } catch (e) {
        await client.query('rollback');
        throw new Error(`Migration ${f} lỗi: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}

/** Tạo database nếu chưa có (dùng cho test DB riêng từng nhóm). */
export async function ensureDatabase(databaseUrl: string, opts: { recreate?: boolean } = {}) {
  const url = new URL(databaseUrl);
  const dbName = url.pathname.slice(1);
  url.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    if (opts.recreate) {
      await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`, [dbName]);
      await admin.query(`drop database if exists "${dbName}"`);
    }
    const exists = await admin.query('select 1 from pg_database where datname = $1', [dbName]);
    if (!exists.rowCount) await admin.query(`create database "${dbName}"`);
  } finally {
    await admin.end();
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Thiếu DATABASE_URL (xem .env.example)');
    process.exit(1);
  }
  const reset = process.argv.includes('--reset');
  await ensureDatabase(url);
  await migrate(url, { reset, log: true });
  console.log(reset ? 'Đã xoá và chạy lại toàn bộ migration.' : 'Migration xong.');
}
