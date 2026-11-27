import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { can, ROLE_LABELS, takiOneNav, type Role } from '@tva/contracts';
import { audit, one, q, type Pool } from '@tva/domain';
import { newToken, SESSION_TTL_DAYS, setSessionCookie, tokenHash } from './context';

/**
 * Cầu nối TAKI ONE v1 (docs/BRIDGE_CONTRACT.md): SSO + summary. Chỉ bật khi có TAKI_ONE_SECRET (>= 32 ký tự),
 * nếu không mọi route /api/taki/v1/* trả 404 như chưa từng tồn tại.
 */
export const TAKI_ONE_ID = 'video';
export const TAKI_ONE_PREFIX = '/api/taki/v1/';

const secret = () => {
  const s = process.env.TAKI_ONE_SECRET;
  return s && s.length >= 32 ? s : null;
};

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const usedJti = new Map<string, number>();
const hits = new Map<string, { n: number; reset: number }>();

function rateLimited(ip: string) {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || h.reset < now) {
    hits.set(ip, { n: 1, reset: now + 60_000 });
    return false;
  }
  h.n += 1;
  return h.n > 30;
}

function verifyAssertion(assertion: unknown, key: string): { email: string } | null {
  if (typeof assertion !== 'string') return null;
  const parts = assertion.split('.');
  if (parts.length !== 2) return null;
  const [p, s] = parts;
  const expected = createHmac('sha256', key).update(p).digest('base64url');
  if (!safeEq(s, expected)) return null;
  let d: any;
  try {
    d = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  if (!d || d.v !== 1 || d.aud !== TAKI_ONE_ID) return null;
  if (!Number.isFinite(d.exp) || !Number.isFinite(d.iat) || d.exp <= now || d.exp - d.iat > 120) return null;
  if (typeof d.jti !== 'string' || !d.jti || typeof d.email !== 'string' || !d.email) return null;
  for (const [j, e] of usedJti) if (e <= now) usedJti.delete(j);
  if (usedJti.has(d.jti)) return null;
  usedJti.set(d.jti, d.exp);
  return { email: d.email };
}

export async function takiOneRoutes(app: FastifyInstance, { pool }: { pool: Pool }) {
  const notFound = (reply: FastifyReply) => reply.status(404).send({ error: 'NOT_FOUND' });

  app.post('/sso', async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    if (rateLimited(req.ip)) return reply.status(429).send({ error: 'RATE_LIMITED' });
    const a = verifyAssertion((req.body as any)?.assertion, key);
    if (!a) return reply.status(401).send({ error: 'SSO_INVALID' });
    const user = await one<any>(pool, `select id, email, name from users where lower(email) = $1 and disabled_at is null`, [a.email.toLowerCase()]);
    if (!user) return reply.status(403).send({ error: 'SSO_USER_NOT_FOUND' });
    // Giống đăng nhập mật khẩu: ưu tiên workspace thật, rồi tới demo.
    const m = await one<{ workspace_id: string }>(
      pool,
      `select m.workspace_id from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = $1 order by w.is_demo asc, m.created_at asc limit 1`,
      [user.id],
    );
    const token = newToken();
    await q(pool, `insert into sessions (user_id, workspace_id, token_hash, expires_at) values ($1,$2,$3, now() + make_interval(days => $4))`, [user.id, m?.workspace_id ?? null, tokenHash(token), SESSION_TTL_DAYS]);
    await audit(pool, { workspace_id: m?.workspace_id ?? null, actor_id: user.id, action: 'auth.login', entity_type: 'user', entity_id: user.id, after: { source: 'TAKI ONE SSO' }, request_id: req.id });
    setSessionCookie(reply, token);
    return reply.send({ data: { ok: true, user: { email: user.email, name: user.name }, tenant_id: m?.workspace_id ?? null } });
  });

  app.get('/summary', async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const want = createHmac('sha256', key).update(`summary:${TAKI_ONE_ID}`).digest('hex');
    if (!given || !safeEq(given, want)) return reply.status(401).send({ error: 'UNAUTHORIZED' });

    const email = String(req.headers['x-taki-one-email'] ?? '').trim().toLowerCase();
    let ws: { id: string; name: string } | null = null;
    if (email) {
      ws = await one<any>(
        pool,
        `select w.id, w.name from memberships m join users u on u.id = m.user_id join workspaces w on w.id = m.workspace_id
          where lower(u.email) = $1 and u.disabled_at is null order by w.id limit 1`,
        [email],
      );
    }
    ws ??= await one<any>(pool, `select id, name from workspaces order by id limit 1`);
    if (!ws) return reply.status(404).send({ error: 'NO_TENANT' });

    const n = async (sql: string) => Number((await one<any>(pool, sql, [ws!.id]))?.n ?? 0);
    const [channels, inProd, awaiting, approvals, scheduled, published7, views7, failedJobs] = await Promise.all([
      n(`select count(*)::int n from channels where workspace_id = $1 and status = 'active'`),
      n(`select count(*)::int n from videos where workspace_id = $1 and archived_at is null and stage not in ('done','awaiting_review')`),
      n(`select count(*)::int n from videos where workspace_id = $1 and archived_at is null and stage = 'awaiting_review'`),
      n(`select count(*)::int n from approvals where workspace_id = $1 and decision = 'pending'`),
      n(`select count(*)::int n from publications where workspace_id = $1 and status = 'scheduled'`),
      n(`select count(*)::int n from publications where workspace_id = $1 and status = 'published' and published_at >= now() - interval '7 days'`),
      n(
        `select coalesce(sum(v),0)::bigint n from (
           select distinct on (ms.publication_id) coalesce((ms.metrics->>'views')::numeric, 0) v
             from metric_snapshots ms join publications p on p.id = ms.publication_id and p.workspace_id = ms.workspace_id
            where ms.workspace_id = $1 and p.status = 'published' and p.published_at >= now() - interval '7 days'
            order by ms.publication_id, ms.observed_at desc) t`,
      ),
      n(`select count(*)::int n from jobs where workspace_id = $1 and status in ('failed','dead')`),
    ]);

    // BRIDGE_CONTRACT mục 6: quyền thật của tài khoản SSO trong workspace này, suy từ ma trận can() của app.
    // Ánh xạ: read = view; create = production.run hoặc drafts.create; approve = content.review;
    // export = view (GET /analytics/export.csv chỉ cần đăng nhập + phạm vi); admin = workspace.manage. App không có MFA.
    let access: Record<string, unknown> | undefined;
    if (email) {
      const m = await one<{ email: string; role: Role; grants: string[] | null }>(
        pool,
        `select u.email, m.role, m.grants from memberships m join users u on u.id = m.user_id
          where m.workspace_id = $1 and lower(u.email) = $2 and u.disabled_at is null limit 1`,
        [ws.id, email],
      );
      if (m) {
        const g = m.grants ?? [];
        const c = (a: Parameters<typeof can>[1]) => can(m.role, a, g);
        const sensitive = [
          c('view') ? 'Chi phí sản xuất và sổ chi phí AI' : null,
          c('view') ? 'Hiệu quả video theo kênh' : null,
          c('connections.manage') ? 'Kết nối và khoá nền tảng đăng' : null,
          c('budgets.manage') ? 'Ngân sách chi phí AI' : null,
        ].filter(Boolean);
        access = {
          account: m.email,
          roles: [{ key: m.role, label: ROLE_LABELS[m.role] ?? m.role }],
          can: { read: c('view'), create: c('production.run') || c('drafts.create'), approve: c('content.review'), export: c('view'), admin: c('workspace.manage') },
          mfa: null,
          sensitive,
          adminPath: c('workspace.manage') ? '/settings?tab=members' : null,
        };
      }
    }

    return reply.send({
      schemaVersion: '1.0',
      moduleId: TAKI_ONE_ID,
      tenantId: ws.id,
      tenantName: ws.name,
      updatedAt: new Date().toISOString(),
      metrics: [
        { key: 'active_channels', label: 'Kênh đang quản lý', value: channels, unit: 'count' },
        { key: 'videos_in_production', label: 'Video đang sản xuất', value: inProd, unit: 'count' },
        { key: 'videos_awaiting_review', label: 'Video chờ duyệt', value: awaiting, unit: 'count' },
        { key: 'approvals_pending', label: 'Yêu cầu duyệt đang chờ', value: approvals, unit: 'count' },
        { key: 'publications_scheduled', label: 'Bài đã lên lịch đăng', value: scheduled, unit: 'count' },
        { key: 'published_7d', label: 'Bài đã đăng 7 ngày qua', value: published7, unit: 'count' },
        { key: 'views_7d', label: 'Lượt xem 7 ngày qua (bài mới đăng)', value: views7, unit: 'count' },
        { key: 'failed_jobs', label: 'Tác vụ nền lỗi', value: failedJobs, unit: 'count' },
      ],
      // Menu trái đầy đủ cho vỏ; cùng nguồn với web (packages/contracts/src/nav.ts), menu web không lọc theo quyền.
      nav: takiOneNav(),
      links: [
        { label: 'Tổng quan', path: '/overview' },
        { label: 'Sản xuất video', path: '/production' },
        { label: 'Duyệt', path: '/approvals' },
        { label: 'Kênh', path: '/channels' },
        { label: 'Phân tích', path: '/analytics' },
        { label: 'Cơ hội nội dung', path: '/opportunities' },
        { label: 'Agent', path: '/agents' },
        { label: 'Nhật ký Agent', path: '/runs' },
      ],
      ...(access ? { access } : {}),
    });
  });

  // Yêu cầu chờ duyệt thật (BRIDGE_CONTRACT mục 5). Chỉ đọc; lọc theo phạm vi kênh của membership giống GET /approvals của app.
  app.get('/approvals', async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const want = createHmac('sha256', key).update(`approvals:${TAKI_ONE_ID}`).digest('hex');
    if (!given || !safeEq(given, want)) return reply.status(401).send({ error: 'UNAUTHORIZED' });

    const email = String(req.headers['x-taki-one-email'] ?? '').trim().toLowerCase();
    let ws: { id: string; channel_scope: string[] | null } | null = null;
    if (email) {
      ws = await one<any>(
        pool,
        `select w.id, m.channel_scope from memberships m join users u on u.id = m.user_id join workspaces w on w.id = m.workspace_id
          where lower(u.email) = $1 and u.disabled_at is null order by w.id limit 1`,
        [email],
      );
    }
    // Không có email (hoặc email không thuộc workspace nào): hàng chờ chung của tenant, giống summary.
    const tenant = ws ?? (await one<any>(pool, `select id, null::uuid[] as channel_scope from workspaces order by id limit 1`));
    if (!tenant) return reply.status(404).send({ error: 'NO_TENANT' });

    const params: unknown[] = [tenant.id];
    let scope = '';
    if (tenant.channel_scope != null) {
      params.push(tenant.channel_scope);
      scope = ` and (ch.id = any($2::uuid[]) or ch.id is null)`;
    }
    const from = `
      from approvals a
      left join publications p on a.subject_type = 'publication' and p.id = a.subject_id
      left join video_versions vv on vv.id = (case when a.subject_type = 'video_version' then a.subject_id when a.subject_type = 'publication' then p.video_version_id end)
      left join videos vid on vid.id = vv.video_id
      left join opportunities o on a.subject_type = 'opportunity' and o.id = a.subject_id
      left join channels ch on ch.id = coalesce(p.channel_id, vid.channel_id)
      left join users ru on ru.id = coalesce(p.created_by, vid.created_by)
     where a.workspace_id = $1 and a.decision = 'pending'${scope}`;
    const total = Number((await one<any>(pool, `select count(*)::int n ${from}`, params))?.n ?? 0);
    const rows = await q<any>(
      pool,
      `select a.id, a.gate, a.subject_type, a.created_at, a.due_at, vid.title as video_title, vid.code as video_code, o.title as opp_title, ru.name as requester
       ${from} order by a.created_at desc, a.id desc limit 50`,
      params,
    );
    const KIND: Record<string, string> = { idea: 'Duyệt ý tưởng', video: 'Duyệt video', publication: 'Duyệt bài đăng' };
    const now = Date.now();
    const items = rows.map((r) => {
      const subject = r.video_title ?? r.opp_title ?? 'nội dung';
      return {
        id: r.id as string,
        title: `${KIND[r.gate] ?? 'Duyệt'}: ${subject}`.slice(0, 200),
        kind: (KIND[r.gate] ?? 'Duyệt').slice(0, 40),
        amountVnd: null,
        status: r.due_at && new Date(r.due_at).getTime() < now ? 'overdue' : 'pending',
        priority: null,
        requester: (r.requester as string | null) ?? null,
        createdAt: new Date(r.created_at).toISOString(),
        dueAt: r.due_at ? new Date(r.due_at).toISOString() : null,
        path: `/approvals/${r.id}`,
      };
    });
    return reply.send({ schemaVersion: '1.0', moduleId: TAKI_ONE_ID, tenantId: tenant.id, total, items });
  });

  /**
   * Tìm kiếm xuyên hệ (BRIDGE_CONTRACT mục 9): video, kênh, agent, lượt chạy.
   * Workspace chọn giống SSO (workspace thật trước, demo sau) để kết quả khớp đúng trang người dùng sẽ mở.
   * Lọc đúng như các trang danh sách: thành viên workspace + quyền 'view' + channel_scope (video theo kênh, kênh, agent theo kênh đích, lượt chạy theo kênh trong cấu hình).
   */
  app.get('/search', async (req, reply) => {
    const key = secret();
    if (!key) return notFound(reply);
    const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const want = createHmac('sha256', key).update(`search:${TAKI_ONE_ID}`).digest('hex');
    if (!given || !safeEq(given, want)) return reply.status(401).send({ error: 'UNAUTHORIZED' });

    const email = String(req.headers['x-taki-one-email'] ?? '').trim().toLowerCase();
    const m = email
      ? await one<{ workspace_id: string; role: Role; grants: string[] | null; channel_scope: string[] | null }>(
          pool,
          `select m.workspace_id, m.role, m.grants, m.channel_scope from memberships m join users u on u.id = m.user_id join workspaces w on w.id = m.workspace_id
            where lower(u.email) = $1 and u.disabled_at is null order by w.is_demo asc, m.created_at asc limit 1`,
          [email],
        )
      : null;
    if (!m || !can(m.role, 'view', m.grants ?? [])) return reply.status(403).send({ error: 'FORBIDDEN' });
    const qs = req.query as { q?: string; limit?: string };
    const words = foldText(String(qs.q ?? '')).split(/\s+/).filter(Boolean);
    const limit = Math.min(20, Math.max(1, Number(qs.limit) || 8));
    if (words.join('').length < 2) return reply.send({ schemaVersion: '1.0', moduleId: TAKI_ONE_ID, items: [] });

    const ws = m.workspace_id;
    const scope = m.channel_scope;
    const inScope = (ch: string | null | undefined) => !ch || scope == null || scope.includes(ch);
    type Hit = { type: string; title: string; subtitle: string; path: string; score: number };
    const hits: Hit[] = [];
    const score = (...fields: (string | null | undefined)[]) => {
      const hay = foldText(fields.filter(Boolean).join(' '));
      if (!words.every((w) => hay.includes(w))) return 0;
      const title = foldText(fields[0] ?? ''), phrase = words.join(' ');
      return title === phrase ? 4 : title.startsWith(phrase) ? 3 : title.includes(phrase) ? 2 : 1;
    };
    const STAGE: Record<string, string> = { idea: 'Ý tưởng', script: 'Kịch bản', assets: 'Tài nguyên', generating: 'Tạo video', editing: 'Dựng', qa: 'Kiểm tra', awaiting_review: 'Chờ duyệt', done: 'Hoàn tất' };
    const RUN: Record<string, string> = { queued: 'Đang chờ', running: 'Đang chạy', succeeded: 'Hoàn thành', failed: 'Lỗi', cancel_requested: 'Đang yêu cầu dừng', canceled: 'Đã dừng' };

    const [videos, channels, agents, runs] = await Promise.all([
      q<any>(pool, `select v.id, v.code, v.title, v.stage, v.channel_id, c.name as channel_name from videos v left join channels c on c.id = v.channel_id where v.workspace_id = $1 and v.archived_at is null order by v.updated_at desc limit 2000`, [ws]),
      q<any>(pool, `select id, name, handle, platform, status from channels where workspace_id = $1 and archived_at is null`, [ws]),
      q<any>(pool, `select a.id, a.name, a.agent_type, a.status, acv.config from agents a left join agent_config_versions acv on acv.id = a.current_config_version_id where a.workspace_id = $1 and a.archived_at is null`, [ws]),
      q<any>(pool, `select r.id, r.kind, r.status, r.created_at, r.config_snapshot->'extra'->>'channel_id' as channel_id, a.name as agent_name, v.code as video_code, v.title as video_title, t.title as task_title
                      from runs r left join agents a on a.id = r.agent_id left join videos v on v.id = r.video_id left join tasks t on t.id = r.task_id
                     where r.workspace_id = $1 order by r.created_at desc limit 500`, [ws]),
    ]);
    for (const v of videos) {
      if (!inScope(v.channel_id)) continue;
      const sc = score(v.title, v.code);
      if (sc) hits.push({ type: 'Video', title: v.title ?? v.code, subtitle: `${v.code} · ${STAGE[v.stage] ?? v.stage}${v.channel_name ? ` · ${v.channel_name}` : ''}`, path: `/production/videos/${v.id}`, score: sc + 0.3 });
    }
    for (const c of channels) {
      if (scope != null && !scope.includes(c.id)) continue;
      const sc = score(c.name, c.handle);
      if (sc) hits.push({ type: 'Kênh', title: c.name, subtitle: `${c.platform}${c.handle ? ` · ${c.handle}` : ''} · ${c.status}`, path: `/channels/${c.id}`, score: sc + 0.2 });
    }
    for (const a of agents) {
      const targets: string[] = a.config?.target_channels ?? [];
      if (scope != null && targets.length && !targets.some((c) => scope.includes(c))) continue;
      const sc = score(a.name, a.agent_type);
      if (sc) hits.push({ type: 'Agent', title: a.name, subtitle: `${a.agent_type} · ${a.status}`, path: `/agents/${a.id}`, score: sc + 0.2 });
    }
    for (const r of runs) {
      if (!inScope(r.channel_id)) continue;
      const label = r.agent_name ?? r.task_title ?? r.video_title ?? 'Lượt chạy';
      const sc = score(label, r.video_code, r.video_title, r.task_title, String(r.id).slice(0, 8));
      if (sc) hits.push({ type: 'Lượt chạy agent', title: `${label} · ${String(r.id).slice(0, 8)}`, subtitle: `${RUN[r.status] ?? r.status}${r.video_code ? ` · ${r.video_code}` : ''} · ${new Date(r.created_at).toISOString().slice(0, 10)}`, path: `/runs/${r.id}`, score: sc });
    }
    hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'vi'));
    return reply.send({ schemaVersion: '1.0', moduleId: TAKI_ONE_ID, items: hits.slice(0, limit).map(({ score: _s, ...h }) => ({ ...h, title: h.title.slice(0, 200), subtitle: h.subtitle.slice(0, 200) })) });
  });
}

/** Thường hoá để so khớp không dấu, không phân biệt hoa thường. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase().trim();
}
