import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getAdapter, listAdapters } from '@tva/adapters';
import { auditQuery, budgetBody, can, connectionCreate, emergencyBody, memberCreate, memberPatch, policyBody, RECONNECT_GUIDE } from '@tva/contracts';
import { audit, capabilityVerified, DomainError, emit, mockAllowed, notify, one, openIncident, q, testConnection, tx, type Pool } from '@tva/domain';
import { hashPassword, requireCtx, requirePermission } from '../../context';
import { keyset, ok, parse } from '../../http';
import { assertRevision } from '../../idempotency';
import { getChannelInScope, requireManagerial } from './common';

const idParam = z.object({ id: z.uuid({ message: 'Mã không hợp lệ' }) });

function publicConnection(c: any) {
  const adapter = getAdapter(c.provider);
  const { secret_ref, ...rest } = c;
  return {
    ...rest,
    has_secret: !!secret_ref,
    provider_label: adapter?.label ?? c.provider,
    declared: adapter?.declared ?? [],
    guidance: c.status === 'reconnect_required' ? RECONNECT_GUIDE : c.status === 'not_connected' ? 'Chưa kết nối. Chức năng phụ thuộc kết nối này bị khoá; có thể dùng nhập hoặc xuất thủ công.' : null,
  };
}

/** S24 Cài đặt và vận hành: kết nối, thành viên, ngân sách, chính sách đăng, dừng khẩn, sự cố, nhật ký, job. */
export async function settingsRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  /* ---------------- Kết nối ---------------- */
  app.get('/connections', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const rows = await q<any>(
      pool,
      `select c.*, u.name as manager_name,
              (select coalesce(json_agg(json_build_object('id', ch.id, 'name', ch.name, 'platform', ch.platform, 'status', ch.status)), '[]') from channels ch where ch.connection_id = c.id and ch.archived_at is null) as channels
         from connections c left join users u on u.id = c.manager_user_id where c.workspace_id = $1 order by c.is_mock, c.provider, c.created_at`,
      [ctx.ws],
    );
    const providers = listAdapters()
      .filter((a) => !a.is_mock || mockAllowed(ctx.wsIsDemo))
      .map((a) => ({ id: a.id, label: a.label, is_mock: a.is_mock, declared: a.declared }));
    return ok(req, reply, rows.map(publicConnection), { providers });
  });

  app.post('/connections', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'connections.manage');
    const body = parse(connectionCreate, req.body);
    const adapter = getAdapter(body.provider);
    if (!adapter) throw new DomainError('validation_failed', 'Nhà cung cấp không được hỗ trợ', { fieldErrors: { provider: 'Không có adapter' } });
    if (adapter.is_mock && !mockAllowed(ctx.wsIsDemo)) throw new DomainError('business_rule', 'Adapter mô phỏng chỉ dùng trong workspace demo');
    const row = await tx(pool, async (c) => {
      const r = await one<any>(
        c,
        `insert into connections (workspace_id, provider, account_label, capabilities, status, is_mock, manager_user_id) values ($1,$2,$3,'{}','not_connected',$4,$5) returning *`,
        [ctx.ws, adapter.id, body.account_label ?? adapter.label, adapter.is_mock, ctx.userId],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'connection.create', entity_type: 'connection', entity_id: r.id, after: { provider: adapter.id }, request_id: req.id });
      return r;
    });
    return ok(req, reply, publicConnection(row), {}, 201);
  });

  app.post('/connections/:id/test', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'connections.manage');
    const { id } = parse(idParam, req.params);
    const before = await one<any>(pool, `select status, capabilities from connections where id = $1 and workspace_id = $2`, [id, ctx.ws]);
    if (!before) throw new DomainError('not_found', 'Kết nối không tồn tại');
    const row = await testConnection(pool, ctx.ws, id);
    // kênh dùng kết nối: kết nối lại thì kênh hoạt động trở lại, không xác minh được thì giữ mất kết nối
    if (row!.status === 'connected') await q(pool, `update channels set status = 'active', updated_at = now() where connection_id = $1 and status = 'disconnected'`, [id]);
    await audit(pool, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'connection.test', entity_type: 'connection', entity_id: id, before: { status: before.status }, after: { status: row!.status, capabilities: row!.capabilities }, request_id: req.id });
    const full = await one<any>(pool, `select c.*, u.name as manager_name from connections c left join users u on u.id = c.manager_user_id where c.id = $1`, [id]);
    return ok(req, reply, publicConnection(full));
  });

  app.post('/connections/:id/disconnect', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'connections.manage');
    const { id } = parse(idParam, req.params);
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from connections where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Kết nối không tồn tại');
      // Ngắt kết nối không xoá dữ liệu lịch sử: chỉ đổi trạng thái, kênh liên quan chuyển mất kết nối
      const r = await one<any>(c, `update connections set status = 'disabled', revision = revision + 1, updated_at = now() where id = $1 returning *`, [id]);
      const chs = await q<{ id: string }>(c, `update channels set status = 'disconnected', updated_at = now() where connection_id = $1 and status = 'active' returning id`, [id]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'connection.disconnect', entity_type: 'connection', entity_id: id, before: { status: cur.status }, after: { status: 'disabled', channels: chs.map((x) => x.id) }, request_id: req.id });
      await emit(c, ctx.ws, 'connection.disconnected', { connection_id: id, channels: chs.map((x) => x.id) });
      return r;
    });
    return ok(req, reply, publicConnection(row));
  });

  /* ---------------- Thành viên và vai trò ---------------- */
  app.get('/members', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requireManagerial(ctx);
    const rows = await q<any>(
      pool,
      `select m.id, m.user_id, u.name, u.email, u.is_demo, (u.password_hash is not null) as has_password, m.role, m.channel_scope, m.grants, m.revision, m.created_at,
              (select max(s.created_at) from sessions s where s.user_id = u.id and s.workspace_id = m.workspace_id) as last_login_at
         from memberships m join users u on u.id = m.user_id where m.workspace_id = $1 order by case m.role when 'owner' then 0 when 'manager' then 1 when 'operator' then 2 when 'reviewer' then 3 else 4 end, u.name`,
      [ctx.ws],
    );
    return ok(req, reply, rows);
  });

  app.post('/members', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'workspace.manage');
    const body = parse(memberCreate, req.body);
    await assertScopeChannels(pool, ctx.ws, body.channel_scope);
    const result = await tx(pool, async (c) => {
      let user = await one<any>(c, `select id, password_hash from users where lower(email) = lower($1)`, [body.email]);
      let tempPassword: string | null = null;
      if (!user) {
        tempPassword = randomBytes(9).toString('base64url');
        user = await one<any>(c, `insert into users (email, name, password_hash) values ($1,$2,$3) returning id, password_hash`, [body.email.toLowerCase(), body.name, await hashPassword(tempPassword)]);
      }
      const exists = await one(c, `select 1 from memberships where workspace_id = $1 and user_id = $2`, [ctx.ws, user.id]);
      if (exists) throw new DomainError('conflict', 'Người này đã là thành viên workspace');
      const m = await one<any>(c, `insert into memberships (workspace_id, user_id, role, channel_scope, grants) values ($1,$2,$3,$4,$5) returning *`, [ctx.ws, user.id, body.role, body.channel_scope, body.grants]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'member.add', entity_type: 'membership', entity_id: m.id, after: { email: body.email, role: body.role, channel_scope: body.channel_scope, grants: body.grants }, request_id: req.id });
      return { membership: m, temp_password: tempPassword };
    });
    // Mật khẩu tạm chỉ trả một lần cho chủ sở hữu để trao tận tay; không ghi log
    return ok(req, reply, result, {}, 201);
  });

  app.patch('/members/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'workspace.manage');
    const { id } = parse(idParam, req.params);
    const body = parse(memberPatch, req.body);
    if (body.channel_scope !== undefined) await assertScopeChannels(pool, ctx.ws, body.channel_scope);
    const row = await tx(pool, async (c) => {
      await c.query(`select pg_advisory_xact_lock(hashtext('members:' || $1))`, [ctx.ws]);
      const cur = await one<any>(c, `select * from memberships where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Thành viên không tồn tại');
      assertRevision(cur, body.expected_revision);
      if (body.role && body.role !== 'owner' && cur.role === 'owner') {
        const owners = await one<{ n: number }>(c, `select count(*)::int n from memberships where workspace_id = $1 and role = 'owner'`, [ctx.ws]);
        if (owners!.n <= 1) throw new DomainError('business_rule', 'Không thể hạ vai trò chủ sở hữu cuối cùng');
      }
      const m = await one<any>(
        c,
        `update memberships set role = coalesce($3, role), channel_scope = case when $4::boolean then $5::uuid[] else channel_scope end, grants = coalesce($6, grants), revision = revision + 1, updated_at = now()
          where id = $1 and workspace_id = $2 returning *`,
        [id, ctx.ws, body.role ?? null, body.channel_scope !== undefined, body.channel_scope ?? null, body.grants ?? null],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'member.update', entity_type: 'membership', entity_id: id, before: { role: cur.role, channel_scope: cur.channel_scope, grants: cur.grants }, after: { role: m.role, channel_scope: m.channel_scope, grants: m.grants }, request_id: req.id });
      return m;
    });
    return ok(req, reply, row);
  });

  app.delete('/members/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'workspace.manage');
    const { id } = parse(idParam, req.params);
    const r = await tx(pool, async (c) => {
      await c.query(`select pg_advisory_xact_lock(hashtext('members:' || $1))`, [ctx.ws]);
      const cur = await one<any>(c, `select * from memberships where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
      if (!cur) throw new DomainError('not_found', 'Thành viên không tồn tại');
      if (cur.role === 'owner') {
        const owners = await one<{ n: number }>(c, `select count(*)::int n from memberships where workspace_id = $1 and role = 'owner'`, [ctx.ws]);
        if (owners!.n <= 1) throw new DomainError('business_rule', 'Không thể xoá chủ sở hữu cuối cùng');
      }
      await c.query(`delete from memberships where id = $1`, [id]);
      await c.query(`update sessions set workspace_id = null where user_id = $1 and workspace_id = $2`, [cur.user_id, ctx.ws]);
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'member.remove', entity_type: 'membership', entity_id: id, before: { user_id: cur.user_id, role: cur.role }, request_id: req.id });
      return { id };
    });
    return ok(req, reply, r);
  });

  /* ---------------- Ngân sách ---------------- */
  app.get('/budgets', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const budgets = await q<any>(
      pool,
      `select b.*, a.name as agent_name, u.name as updated_by_name from budgets b left join agents a on a.id = b.scope_id and b.scope_type = 'agent' left join users u on u.id = b.updated_by
        where b.workspace_id = $1 and b.scope_type in ('workspace','agent') order by b.scope_type desc, b.period`,
      [ctx.ws],
    );
    const out = [];
    for (const b of budgets) {
      const start = b.period === 'daily' ? `date_trunc('day', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh'` : b.period === 'monthly' ? `date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh'` : `'-infinity'::timestamptz`;
      const scope = b.scope_type === 'agent' ? ` and agent_id = '${b.scope_id}'` : '';
      const u = await one<{ spent: number; open: number }>(
        pool,
        `select coalesce(sum(case when entry_type = 'actual' and created_at >= ${start} then amount_minor when entry_type = 'refunded' and created_at >= ${start} then -amount_minor else 0 end),0)::bigint spent,
                coalesce((select sum(greatest(r.amount_minor - coalesce((select sum(x.amount_minor) from cost_ledger x where x.reservation_id = r.id and x.entry_type in ('actual','released')),0),0))
                            from cost_ledger r where r.workspace_id = $1 and r.entry_type = 'reserved' and r.currency = $2${scope.replace('agent_id', 'r.agent_id')}),0)::bigint open
           from cost_ledger where workspace_id = $1 and currency = $2${scope}`,
        [ctx.ws, b.currency],
      );
      const committed = Number(u!.spent) + Number(u!.open);
      out.push({ ...b, spent_minor: Number(u!.spent), reserved_open_minor: Number(u!.open), committed_minor: committed, usage: b.limit_minor > 0 ? committed / Number(b.limit_minor) : null });
    }
    const breakdown = await q<any>(
      pool,
      `select provider, currency, sum(case when entry_type = 'refunded' then -amount_minor else amount_minor end)::bigint amount_minor, bool_or(is_estimate) has_estimate
         from cost_ledger where workspace_id = $1 and entry_type in ('actual','refunded') and created_at >= date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh'
        group by provider, currency order by 3 desc`,
      [ctx.ws],
    );
    return ok(req, reply, out, { breakdown_month: breakdown });
  });

  app.put('/budgets', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requireManagerial(ctx);
    const body = parse(budgetBody, req.body);
    if (body.scope_type === 'agent') {
      if (!body.scope_id) throw new DomainError('validation_failed', 'Chọn agent', { fieldErrors: { scope_id: 'Bắt buộc' } });
      const a = await one(pool, `select 1 from agents where id = $1 and workspace_id = $2`, [body.scope_id, ctx.ws]);
      if (!a) throw new DomainError('validation_failed', 'Agent không tồn tại', { fieldErrors: { scope_id: 'Không tồn tại' } });
    }
    const scopeId = body.scope_type === 'workspace' ? null : body.scope_id;
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(
        c,
        `select * from budgets where workspace_id = $1 and scope_type = $2 and scope_id is not distinct from $3 and period = $4 and currency = $5 for update`,
        [ctx.ws, body.scope_type, scopeId, body.period, body.currency],
      );
      let r;
      if (cur) {
        if (body.expected_revision != null) assertRevision(cur, body.expected_revision);
        r = await one<any>(c, `update budgets set limit_minor = $2, updated_by = $3, revision = revision + 1, updated_at = now() where id = $1 returning *`, [cur.id, body.limit_minor, ctx.userId]);
      } else {
        r = await one<any>(c, `insert into budgets (workspace_id, scope_type, scope_id, period, limit_minor, currency, updated_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`, [ctx.ws, body.scope_type, scopeId, body.period, body.limit_minor, body.currency, ctx.userId]);
      }
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'budget.set', entity_type: 'budget', entity_id: r.id, before: cur ? { limit_minor: cur.limit_minor } : null, after: { limit_minor: body.limit_minor, period: body.period, scope_type: body.scope_type }, request_id: req.id });
      return r;
    });
    return ok(req, reply, row);
  });

  app.delete('/budgets/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requireManagerial(ctx);
    const { id } = parse(idParam, req.params);
    const r = await tx(pool, async (c) => {
      const del = await q<any>(c, `delete from budgets where id = $1 and workspace_id = $2 returning *`, [id, ctx.ws]);
      if (!del.length) throw new DomainError('not_found', 'Ngân sách không tồn tại');
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: 'budget.delete', entity_type: 'budget', entity_id: id, before: del[0], request_id: req.id });
      return { id };
    });
    return ok(req, reply, r);
  });

  /* ---------------- Chính sách đăng tự động ---------------- */
  app.get('/publish-policies', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const params: unknown[] = [ctx.ws];
    let scope = '';
    if (ctx.channelScope != null) {
      params.push(ctx.channelScope);
      scope = ' and ch.id = any($2::uuid[])';
    }
    const rows = await q<any>(
      pool,
      `select ch.id as channel_id, ch.name as channel_name, ch.platform, ch.status as channel_status, ch.is_demo,
              p.id, p.enabled, p.daily_limit, p.reschedule_window_minutes, p.conditions, p.enabled_at, p.revoked_at, p.revision, u.name as enabled_by_name,
              cn.status as connection_status, cn.capabilities as connection_capabilities
         from channels ch left join publish_policies p on p.channel_id = ch.id left join users u on u.id = p.enabled_by left join connections cn on cn.id = ch.connection_id
        where ch.workspace_id = $1 and ch.archived_at is null${scope} order by ch.name`,
      params,
    );
    return ok(req, reply, rows.map(({ connection_capabilities, connection_status, ...r }) => ({ ...r, connection_status, publish_verified: capabilityVerified({ status: connection_status, capabilities: connection_capabilities ?? {} }, 'publish') })));
  });

  app.put('/publish-policies/:id', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    requirePermission(ctx, 'autopublish.manage');
    const { id: channelId } = parse(idParam, req.params);
    const ch = await getChannelInScope<any>(pool, ctx, channelId);
    const body = parse(policyBody, req.body);
    if (body.enabled) {
      const reasons: string[] = [];
      if (ctx.emergencyStop) reasons.push('Hệ thống đang dừng khẩn');
      if (ch.status !== 'active') reasons.push('Kênh đang mất kết nối hoặc lưu trữ');
      const conn = ch.connection_id ? await one<any>(pool, `select status, capabilities from connections where id = $1`, [ch.connection_id]) : null;
      if (!capabilityVerified(conn, 'publish')) reasons.push('Kết nối của kênh chưa có quyền đăng (publish) đã xác minh');
      if (body.daily_limit < 1) reasons.push('Hạn mức mỗi ngày phải từ 1 khi bật tự đăng');
      if (reasons.length) throw new DomainError('business_rule', `Không thể bật tự đăng: ${reasons.join('; ')}`, { details: { reasons } });
    }
    const row = await tx(pool, async (c) => {
      const cur = await one<any>(c, `select * from publish_policies where channel_id = $1 and workspace_id = $2 for update`, [channelId, ctx.ws]);
      if (cur && body.expected_revision != null) assertRevision(cur, body.expected_revision);
      const r = await one<any>(
        c,
        `insert into publish_policies (workspace_id, channel_id, enabled, daily_limit, reschedule_window_minutes, conditions, enabled_by, enabled_at, revoked_at)
         values ($1,$2,$3,$4,$5,$6, case when $3 then $7::uuid end, case when $3 then now() end, null)
         on conflict (workspace_id, channel_id) do update set enabled = excluded.enabled, daily_limit = excluded.daily_limit,
           reschedule_window_minutes = excluded.reschedule_window_minutes, conditions = excluded.conditions,
           enabled_by = case when excluded.enabled and not publish_policies.enabled then excluded.enabled_by else publish_policies.enabled_by end,
           enabled_at = case when excluded.enabled and not publish_policies.enabled then now() else publish_policies.enabled_at end,
           revoked_at = case when not excluded.enabled and publish_policies.enabled then now() else publish_policies.revoked_at end,
           revision = publish_policies.revision + 1, updated_at = now()
         returning *`,
        [ctx.ws, channelId, body.enabled, body.daily_limit, body.reschedule_window_minutes, JSON.stringify(body.conditions), ctx.userId],
      );
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: body.enabled ? 'publish_policy.enable' : 'publish_policy.update', entity_type: 'channel', entity_id: channelId, before: cur ? { enabled: cur.enabled, daily_limit: cur.daily_limit, reschedule_window_minutes: cur.reschedule_window_minutes } : null, after: body, request_id: req.id });
      return r;
    });
    return ok(req, reply, row);
  });

  /* ---------------- Dừng khẩn ---------------- */
  app.get('/system/status', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const w = await one<any>(pool, `select settings from workspaces where id = $1`, [ctx.ws]);
    const es = w?.settings?.emergency_stop ?? { active: false };
    const by = es.by ? await one<{ name: string }>(pool, `select name from users where id = $1`, [es.by]) : null;
    return ok(req, reply, { emergency_stop: { ...es, by_name: by?.name ?? null }, can_toggle: can(ctx.role, 'autopublish.manage', ctx.grants) });
  });

  app.post('/system/emergency-stop', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    if (!can(ctx.role, 'autopublish.manage', ctx.grants)) throw new DomainError('forbidden', 'Chỉ chủ sở hữu hoặc người được cấp quyền mới bật, tắt dừng khẩn');
    const body = parse(emergencyBody, req.body);
    const result = await tx(pool, async (c) => {
      const w = await one<any>(c, `select settings from workspaces where id = $1 for update`, [ctx.ws]);
      const prev = w.settings?.emergency_stop ?? { active: false };
      const next = { active: body.active, by: ctx.userId, at: new Date().toISOString(), reason: body.reason };
      await c.query(`update workspaces set settings = jsonb_set(settings, '{emergency_stop}', $2::jsonb, true), revision = revision + 1, updated_at = now() where id = $1`, [ctx.ws, JSON.stringify(next)]);
      if (body.active) {
        // không giả định video ngoài nền tảng đã được gỡ; chỉ chặn xuất bản và lịch chạy mới
        await openIncident(c, { workspace_id: ctx.ws, title: 'Dừng khẩn toàn hệ thống', severity: 'critical', source: 'Người vận hành', owner_id: ctx.userId, detail: { reason: body.reason } });
        const owners = await q<{ user_id: string }>(c, `select user_id from memberships where workspace_id = $1 and role in ('owner','manager')`, [ctx.ws]);
        for (const o of owners) await notify(c, { workspace_id: ctx.ws, user_id: o.user_id, kind: 'emergency_stop', severity: 'critical', title: 'Hệ thống đã dừng khẩn', body: body.reason, link: '/settings?tab=operations' });
      }
      await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: body.active ? 'system.emergency_stop' : 'system.resume', entity_type: 'workspace', entity_id: ctx.ws, before: prev, after: next, request_id: req.id });
      await emit(c, ctx.ws, body.active ? 'system.stopped' : 'system.resumed', { reason: body.reason });
      return next;
    });
    return ok(req, reply, { emergency_stop: result });
  });

  /* ---------------- Sự cố ---------------- */
  app.get('/incidents', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const { status } = parse(z.object({ status: z.enum(['open', 'acknowledged', 'resolved', 'active', 'all']).default('active') }), req.query);
    const where = status === 'all' ? '' : status === 'active' ? ` and i.status <> 'resolved'` : ` and i.status = '${status}'`;
    const rows = await q<any>(pool, `select i.*, u.name as owner_name from incidents i left join users u on u.id = i.owner_id where i.workspace_id = $1${where} order by i.created_at desc limit 100`, [ctx.ws]);
    return ok(req, reply, rows);
  });

  for (const action of ['ack', 'resolve'] as const) {
    app.post(`/incidents/:id/${action}`, async (req, reply) => {
      const ctx = await requireCtx(pool, req);
      if (ctx.role === 'viewer' || ctx.role === 'reviewer') throw new DomainError('forbidden', 'Vai trò của bạn không xử lý được sự cố');
      const { id } = parse(idParam, req.params);
      const row = await tx(pool, async (c) => {
        const cur = await one<any>(c, `select * from incidents where id = $1 and workspace_id = $2 for update`, [id, ctx.ws]);
        if (!cur) throw new DomainError('not_found', 'Sự cố không tồn tại');
        if (cur.status === 'resolved') throw new DomainError('invalid_transition', 'Sự cố đã xử lý');
        const to = action === 'ack' ? 'acknowledged' : 'resolved';
        const r = await one<any>(c, `update incidents set status = $2, owner_id = coalesce(owner_id, $3), resolved_at = case when $2 = 'resolved' then now() else resolved_at end, updated_at = now() where id = $1 returning *`, [id, to, ctx.userId]);
        await audit(c, { workspace_id: ctx.ws, actor_id: ctx.userId, action: `incident.${action}`, entity_type: 'incident', entity_id: id, before: { status: cur.status }, after: { status: to }, request_id: req.id });
        return r;
      });
      return ok(req, reply, row);
    });
  }

  /* ---------------- Nhật ký audit (chỉ đọc) ---------------- */
  app.get('/audit', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const qy = parse(auditQuery, req.query);
    const managerial = ctx.role === 'owner' || ctx.role === 'manager';
    if (!managerial && !(qy.entity_type && qy.entity_id)) throw new DomainError('forbidden', 'Vai trò của bạn chỉ xem được lịch sử của một đối tượng cụ thể');
    const params: unknown[] = [ctx.ws];
    let where = 'a.workspace_id = $1';
    for (const [k, col] of [['entity_type', 'a.entity_type'], ['entity_id', 'a.entity_id'], ['actor_id', 'a.actor_id']] as const) {
      if (!qy[k]) continue;
      params.push(qy[k]);
      where += ` and ${col} = $${params.length}`;
    }
    if (qy.action) {
      params.push(`${qy.action.replace(/[%_]/g, (m) => '\\' + m)}%`);
      where += ` and a.action like $${params.length}`;
    }
    const ks = keyset(qy.cursor, qy.limit, params, 'a');
    const rows = await q<any>(pool, `select a.id, a.actor_id, a.actor_type, u.name as actor_name, a.action, a.entity_type, a.entity_id, a.before, a.after, a.request_id, a.created_at from audit_events a left join users u on u.id = a.actor_id where ${where}${ks.where}${ks.limitSql}`, ks.params);
    const page = ks.finish(rows);
    return ok(req, reply, page.rows, { next_cursor: page.next_cursor });
  });

  /* ---------------- Sức khoẻ hàng đợi ---------------- */
  app.get('/operations/jobs', async (req, reply) => {
    const ctx = await requireCtx(pool, req);
    const counts = await q<{ status: string; n: number }>(pool, `select status, count(*)::int n from jobs where workspace_id = $1 group by status`, [ctx.ws]);
    const expired = await one<{ n: number }>(pool, `select count(*)::int n from jobs where workspace_id = $1 and status = 'running' and lease_expires_at < now()`, [ctx.ws]);
    const failed = await q<any>(pool, `select id, kind, status, attempts, max_attempts, last_error, updated_at, payload from jobs where workspace_id = $1 and status in ('failed','dead') order by updated_at desc limit 20`, [ctx.ws]);
    const failedRuns = await q<any>(
      pool,
      `select r.id, r.kind, r.error, coalesce(r.finished_at, r.updated_at) as at, a.name as agent_name,
              (select json_build_object('step_key', s.step_key, 'error', s.error, 'provider', s.provider) from step_runs s where s.run_id = r.id and s.status = 'failed' order by s.updated_at desc limit 1) as failed_step
         from runs r left join agents a on a.id = r.agent_id where r.workspace_id = $1 and r.status = 'failed' order by r.created_at desc limit 20`,
      [ctx.ws],
    );
    const outbox = await one<{ n: number }>(pool, `select count(*)::int n from outbox_events where workspace_id = $1 and processed_at is null`, [ctx.ws]);
    const worker = await one<{ last: Date | null }>(pool, `select max(heartbeat_at) last from jobs`, []);
    return ok(req, reply, {
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      expired_leases: expired?.n ?? 0,
      outbox_pending: outbox?.n ?? 0,
      last_worker_heartbeat: worker?.last ?? null,
      failed_jobs: failed.map((j) => ({ ...j, payload: undefined, ref: j.payload?.run_id ?? j.payload?.publication_id ?? null })),
      failed_runs: failedRuns,
    });
  });
}

async function assertScopeChannels(db: Pool, ws: string, scope: string[] | null | undefined) {
  if (!scope?.length) return;
  const r = await q<{ id: string }>(db, `select id from channels where workspace_id = $1 and id = any($2::uuid[])`, [ws, scope]);
  if (r.length !== new Set(scope).size) throw new DomainError('validation_failed', 'Có kênh không thuộc workspace', { fieldErrors: { channel_scope: 'Kênh không hợp lệ' } });
}
