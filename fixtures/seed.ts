/**
 * Seed: workspace thật "TAKI" (trống, có chủ sở hữu) + workspace "TAKI (Demo)" có nhãn Demo.
 * Dùng: tsx fixtures/seed.ts [--reset-demo] [--no-demo]
 */
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { manualAdapter, claudeCliAdapter } from '@tva/adapters';
import { hashPassword } from '../apps/api/src/context';
import { seedBase, seedPresets } from './demo/base';
import * as g1 from './demo/g1';
import * as g2 from './demo/g2';
import * as g3 from './demo/g3';
import * as g4 from './demo/g4';
import * as g5 from './demo/g5';
import * as g6 from './demo/g6';
import { USERS, WS_DEMO, WS_MAIN, WS_MAIN_NAME } from './demo/ids';
import type { SeedEnv } from './demo/types';

const GROUPS = [g1, g2, g3, g4, g5, g6];

export async function seedAll(databaseUrl: string, opts: { demo?: boolean; resetDemo?: boolean; ownerEmail: string; ownerPassword: string; log?: boolean; groups?: number[] }) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const log = (m: string) => opts.log && console.log(m);
  try {
    await client.query('begin');
    const pw = await hashPassword(opts.ownerPassword);
    const owner = await client.query(
      `insert into users (id, email, name, password_hash) values ($1,$2,$3,$4)
       on conflict (email) do update set password_hash = excluded.password_hash returning id`,
      [USERS.owner.id, opts.ownerEmail, USERS.owner.name, pw],
    );
    const ownerId: string = owner.rows[0].id;
    const env: SeedEnv = { ws: WS_DEMO, mainWs: WS_MAIN, ownerId, now: new Date() };

    const main = await client.query(`select id from workspaces where id = $1`, [WS_MAIN]);
    if (!main.rowCount) {
      await client.query(`insert into workspaces (id, name, is_demo, settings) values ($1,$2,false,$3)`, [WS_MAIN, WS_MAIN_NAME, JSON.stringify({ timezone: 'Asia/Ho_Chi_Minh', display_currency: 'VND' })]);
      await client.query(`insert into memberships (workspace_id, user_id, role) values ($1,$2,'owner')`, [WS_MAIN, ownerId]);
      const now = new Date().toISOString();
      for (const a of [manualAdapter, claudeCliAdapter]) {
        const r = a === manualAdapter ? await a.test({ workspace_id: WS_MAIN }) : { generate_text: { supported: true, verified: false, message: 'Chưa kiểm tra: bấm Kiểm tra kết nối' } };
        const caps = JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { ...v, checked_at: now }])));
        await client.query(`insert into connections (workspace_id, provider, account_label, capabilities, status, manager_user_id) values ($1,$2,$3,$4,$5,$6)`, [WS_MAIN, a.id, a.label, caps, a === manualAdapter ? 'connected' : 'not_connected', ownerId]);
      }
      for (const p of ['tiktok', 'facebook']) {
        await client.query(`insert into connections (workspace_id, provider, capabilities, status) values ($1,$2,'{}','not_connected')`, [WS_MAIN, p]);
      }
      await seedPresets(client, WS_MAIN);
      for (const g of GROUPS) await g.seedMain(client, env);
      log('✓ Workspace thật "TAKI" đã khởi tạo');
    }

    if (opts.demo !== false) {
      const exists = await client.query(`select id from workspaces where id = $1`, [WS_DEMO]);
      if (exists.rowCount && opts.resetDemo) {
        await client.query(`set local tva.allow_audit_purge = 'on'`);
        await client.query(`delete from sessions where workspace_id = $1`, [WS_DEMO]);
        await client.query(`delete from workspaces where id = $1`, [WS_DEMO]);
        log('… Đã xoá workspace demo cũ');
      }
      if (!exists.rowCount || opts.resetDemo) {
        await seedBase(client, env, pw);
        for (const [i, g] of GROUPS.entries()) {
          if (opts.groups && !opts.groups.includes(i + 1)) continue;
          await g.seed(client, env);
          log(`✓ Seed demo nhóm g${i + 1}`);
        }
        log('✓ Workspace "TAKI (Demo)" đã có dữ liệu mẫu gắn nhãn Demo');
      } else log('• Workspace demo đã có, bỏ qua (dùng --reset-demo để dựng lại)');
    }
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const url = process.env.DATABASE_URL!;
  const email = process.env.DEV_OWNER_EMAIL || 'owner@taki-video-agent.local';
  const password = process.env.DEV_OWNER_PASSWORD;
  if (!url || !password) {
    console.error('Thiếu DATABASE_URL hoặc DEV_OWNER_PASSWORD trong .env');
    process.exit(1);
  }
  await seedAll(url, {
    demo: !process.argv.includes('--no-demo') && process.env.SEED_DEMO !== '0',
    resetDemo: process.argv.includes('--reset-demo'),
    ownerEmail: email,
    ownerPassword: password,
    log: true,
  });
}
