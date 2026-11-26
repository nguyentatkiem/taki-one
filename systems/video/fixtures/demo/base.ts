import type { ClientBase } from 'pg';

type PoolClient = ClientBase;
import { mockAdapter, manualAdapter } from '@tva/adapters';
import { AGENT_PRESETS, PRESET_WORKFLOWS } from '@tva/workflows';
import { BRANDS, CHANNELS, CONNECTIONS, USERS, WS_DEMO, WS_DEMO_NAME } from './ids';
import type { SeedEnv } from './types';

/** Preset agent hệ thống và workflow v1 cho một workspace (dùng cho cả workspace thật). */
export async function seedPresets(c: PoolClient, ws: string) {
  for (const p of AGENT_PRESETS) {
    await c.query(
      `insert into agent_types (workspace_id, key, name, description, required_capabilities, default_workflow_key, is_preset)
       values (null,$1,$2,$3,$4,$5,true)
       on conflict (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), key) do nothing`,
      [p.key, p.name, p.description, p.required_capabilities, p.workflow_key],
    );
  }
  for (const g of Object.values(PRESET_WORKFLOWS)) {
    await c.query(
      `insert into workflow_versions (workspace_id, workflow_key, version_number, graph, status) values ($1,$2,$3,$4,'released')
       on conflict (workspace_id, workflow_key, version_number) do nothing`,
      [ws, g.key, g.version, JSON.stringify(g)],
    );
  }
}

async function capsFrom(adapter: typeof mockAdapter) {
  const r = await adapter.test({ workspace_id: '' });
  const now = new Date().toISOString();
  return JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { ...v, checked_at: now }])));
}

export async function seedBase(c: PoolClient, env: SeedEnv, passwordHash: string) {
  const ws = WS_DEMO;
  await c.query(
    `insert into workspaces (id, name, is_demo, settings) values ($1,$2,true,$3)`,
    [ws, WS_DEMO_NAME, JSON.stringify({ timezone: 'Asia/Ho_Chi_Minh', display_currency: 'VND', demo_note: 'Dữ liệu mô phỏng để thử giao diện; không phải số liệu thật, không phải tài khoản đã kết nối', demo_seeded_at: env.now.toISOString() })],
  );
  // người dùng demo đăng nhập bằng cùng mật khẩu dev để thử phân quyền
  for (const u of [USERS.manager, USERS.operator, USERS.reviewer, USERS.viewer]) {
    await c.query(
      `insert into users (id, email, name, password_hash, is_demo) values ($1,$2,$3,$4,true)
       on conflict (id) do update set name = excluded.name, password_hash = excluded.password_hash`,
      [u.id, u.email, u.name, passwordHash],
    );
  }
  await c.query(`insert into memberships (workspace_id, user_id, role) values ($1,$2,'owner')`, [ws, env.ownerId]);
  await c.query(`insert into memberships (workspace_id, user_id, role) values ($1,$2,'manager')`, [ws, USERS.manager.id]);
  await c.query(`insert into memberships (workspace_id, user_id, role, channel_scope) values ($1,$2,'operator',$3)`, [ws, USERS.operator.id, [CHANNELS.taki_tt, CHANNELS.taki_fb]]);
  await c.query(`insert into memberships (workspace_id, user_id, role) values ($1,$2,'reviewer')`, [ws, USERS.reviewer.id]);
  await c.query(`insert into memberships (workspace_id, user_id, role) values ($1,$2,'viewer')`, [ws, USERS.viewer.id]);

  // Kết nối: mô phỏng (chỉ demo), thủ công, TikTok/Facebook chưa xác minh
  await c.query(
    `insert into connections (id, workspace_id, provider, account_label, capabilities, status, is_mock, is_demo, last_checked_at, manager_user_id)
     values ($1,$2,'mock','Mô phỏng (Demo), không phải tài khoản thật',$3,'connected',true,true,now(),$4)`,
    [CONNECTIONS.demo_mock, ws, await capsFrom(mockAdapter), env.ownerId],
  );
  await c.query(
    `insert into connections (id, workspace_id, provider, account_label, capabilities, status, is_mock, is_demo, last_checked_at, manager_user_id, expires_at)
     values ($1,$2,'mock','Mô phỏng REMIN Facebook (Demo), quyền đã hết hạn',$3,'reconnect_required',true,true,now() - interval '2 days',$4, now() - interval '1 day')`,
    [CONNECTIONS.demo_mock_expired, ws, await capsFrom(mockAdapter), env.ownerId],
  );
  await c.query(
    `insert into connections (id, workspace_id, provider, account_label, capabilities, status, is_demo, last_checked_at)
     values ($1,$2,'manual','Vận hành thủ công',$3,'connected',true,now())`,
    [CONNECTIONS.demo_manual, ws, await capsFrom(manualAdapter)],
  );
  for (const [id, provider] of [[CONNECTIONS.demo_tiktok, 'tiktok'], [CONNECTIONS.demo_facebook, 'facebook']] as const) {
    await c.query(
      `insert into connections (id, workspace_id, provider, account_label, capabilities, status, is_demo)
       values ($1,$2,$3,null,'{}','not_connected',true)`,
      [id, ws, provider],
    );
  }

  await c.query(
    `insert into brands (id, workspace_id, name, audience, positioning, products, voice, topics, cta, content_rules, manager_user_id, status, is_demo)
     values ($1,$2,'TAKI Academy','Chủ doanh nghiệp SME Việt Nam, chủ shop online, người xây hệ thống đại lý (không biết code)',
       'Đào tạo và coaching kinh doanh, ứng dụng AI cho doanh nghiệp','Khoá học ứng dụng AI cho chủ doanh nghiệp',
       'Thẳng thắn, thực chiến, không hứa thu nhập','{AI cho doanh nghiệp,Quy trình,Bán hàng,Marketing}','Nhắn tin để nhận tài liệu',
       'Không bịa số liệu; không hứa thu nhập; không chê đối thủ; không dùng gạch ngang dài', $3,'active',true)`,
    [BRANDS.taki, ws, USERS.manager.id],
  );
  await c.query(
    `insert into brands (id, workspace_id, name, audience, positioning, products, voice, topics, cta, content_rules, manager_user_id, status, is_demo)
     values ($1,$2,'REMIN','Chủ doanh nghiệp, trưởng phòng, người họp và tư vấn khách nhiều',
       'Ghi âm AI, chuyển lời nói thành biên bản và tri thức doanh nghiệp','Máy ghi âm AI Remin Note, App Remin',
       'Gần gũi, chứng minh bằng thử thực tế','{Ghi âm AI,Biên bản họp,Tri thức doanh nghiệp}','Xem thử bản ghi mẫu',
       'Chỉ nêu tính năng đã có trong tài liệu sản phẩm; không tự đặt thông số', $3,'active',true)`,
    [BRANDS.remin, ws, USERS.manager.id],
  );

  const plan = (pillars: string[], hours: string[]) =>
    JSON.stringify({ pillars, funnel: { awareness: 50, nurture: 30, conversion: 20 }, frequency_per_week: 5, preferred_hours: hours });
  const ch = [
    [CHANNELS.taki_tt, BRANDS.taki, 'tiktok', 'TAKI Academy TikTok (Demo)', '@takiacademy.demo', CONNECTIONS.demo_mock, 'active', plan(['AI cho chủ doanh nghiệp', 'Quy trình vận hành'], ['11:30', '20:00'])],
    [CHANNELS.taki_fb, BRANDS.taki, 'facebook', 'TAKI Academy Facebook (Demo)', 'takiacademy.demo', CONNECTIONS.demo_mock, 'active', plan(['Câu chuyện khách hàng', 'Tin AI'], ['12:00', '21:00'])],
    [CHANNELS.remin_tt, BRANDS.remin, 'tiktok', 'REMIN TikTok (Demo)', '@remin.demo', CONNECTIONS.demo_mock, 'active', plan(['Thử thực tế', 'Mẹo ghi âm'], ['19:30'])],
    [CHANNELS.remin_fb, BRANDS.remin, 'facebook', 'REMIN Facebook (Demo)', 'remin.demo', CONNECTIONS.demo_mock_expired, 'disconnected', plan(['Tri thức doanh nghiệp'], ['20:30'])],
  ] as const;
  for (const [id, brand, platform, name, handle, conn, status, cp] of ch) {
    await c.query(
      `insert into channels (id, workspace_id, brand_id, platform, name, handle, external_id, external_id_source, language, timezone, audience, goal, content_plan, connection_id, status, is_demo)
       values ($1,$2,$3,$4,$5,$6,null,'manual','vi','Asia/Ho_Chi_Minh','Chủ doanh nghiệp SME','Tăng nhận biết và thu lead',$7,$8,$9,true)`,
      [id, ws, brand, platform, name, handle, cp, conn, status],
    );
    await c.query(`insert into publish_policies (workspace_id, channel_id, enabled, daily_limit, reschedule_window_minutes) values ($1,$2,false,0,60)`, [ws, id]);
  }

  await c.query(`insert into budgets (workspace_id, scope_type, scope_id, period, limit_minor, currency, updated_by) values ($1,'workspace',null,'monthly',5000000,'VND',$2)`, [ws, env.ownerId]);
  await c.query(`insert into budgets (workspace_id, scope_type, scope_id, period, limit_minor, currency, updated_by) values ($1,'workspace',null,'daily',500000,'VND',$2)`, [ws, env.ownerId]);
  await seedPresets(c, ws);
}
