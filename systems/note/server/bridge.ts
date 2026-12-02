// Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md ở gốc repo) cho dịch vụ TAKI ONE NOTE:
// - SSO: vỏ ký assertion → NOTE tạo phiên (cookie taki_note_sid) cho thành viên có email đó.
// - summary / approvals: số liệu THẬT đếm từ dữ liệu đã đồng bộ lên dịch vụ.
// - Kết nối đi: dùng chính TAKI_ONE_SECRET để đăng nhập Knowledge OS thay người dùng và gửi SOP đã ban hành.
import crypto from 'node:crypto';
import type { SyncServer } from '../src/core/sync';

export const MODULE_ID = 'note';
export const COOKIE = 'taki_note_sid';

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const hmac = (key: string, data: string) => crypto.createHmac('sha256', key).update(data).digest();
const safeEq = (a: Buffer | string, b: Buffer | string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

export function signAssertion(secret: string, aud: string, email: string, now = Date.now(), ttl = 60) {
  const iat = Math.floor(now / 1000);
  const p = b64url(JSON.stringify({ v: 1, aud, email, iat, exp: iat + ttl, jti: crypto.randomBytes(16).toString('hex') }));
  return `${p}.${b64url(hmac(secret, p))}`;
}

const usedJti = new Map<string, number>();
export function verifyAssertion(secret: string, assertion: unknown, now = Date.now()): { email: string } | null {
  if (typeof assertion !== 'string' || !assertion.includes('.')) return null;
  const [p, s] = assertion.split('.');
  if (!safeEq(b64url(hmac(secret, p)), s ?? '')) return null;
  let pl: any; try { pl = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); } catch { return null; }
  const t = Math.floor(now / 1000);
  if (pl.v !== 1 || pl.aud !== MODULE_ID || typeof pl.email !== 'string' || !(pl.exp > t) || pl.exp - pl.iat > 120 || typeof pl.jti !== 'string') return null;
  for (const [j, exp] of usedJti) if (exp <= t) usedJti.delete(j);
  if (usedJti.has(pl.jti)) return null;
  usedJti.set(pl.jti, pl.exp);
  return { email: pl.email };
}

export const tokenFor = (secret: string, kind: 'summary' | 'approvals', id = MODULE_ID) => hmac(secret, `${kind}:${id}`).toString('hex');
export const checkBearer = (secret: string, kind: 'summary' | 'approvals', header: string | undefined) => safeEq((header ?? '').replace(/^Bearer\s+/i, ''), tokenFor(secret, kind));

/** Phiên NOTE: email.hạn.chữ-ký (HMAC bằng khóa phiên riêng của dịch vụ). */
export function sessionToken(key: string, email: string, now = Date.now(), ttlMs = 12 * 3600_000, sid = crypto.randomBytes(12).toString('base64url')) {
  const body = b64url(JSON.stringify({ email, exp: now + ttlMs, sid }));
  return `${body}.${b64url(hmac(key, 'sess:' + body))}`;
}
/** Đọc phiên từ cookie: chữ ký đúng, chưa hết hạn. Kiểm thu hồi do nơi gọi (sổ phiên). */
export function readSessionInfo(key: string, cookieHeader: string | undefined, now = Date.now()): { email: string; sid: string; exp: number } | null {
  const raw = (cookieHeader ?? '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  if (!raw) return null;
  const [body, sig] = raw.split('.');
  if (!body || !sig || !safeEq(b64url(hmac(key, 'sess:' + body)), sig)) return null;
  try { const v = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return v.exp > now && typeof v.sid === 'string' ? v : null; } catch { return null; }
}
export function readSession(key: string, cookieHeader: string | undefined, now = Date.now()): string | null { return readSessionInfo(key, cookieHeader, now)?.email ?? null; }

const live = (sync: SyncServer) => [...sync.entities.values()].filter((e: any) => !e.deletedAt && !e.trashedAt) as any[];

/** Chọn workspace (tenant) như hợp đồng: membership đang hoạt động đầu tiên (theo id) của email, không có → workspace đầu tiên. */
export function pickWorkspace(sync: SyncServer, email?: string): { id: string; name: string; member?: any } | null {
  const all = live(sync);
  const wss = all.filter((e) => e.kind === 'workspace').sort((a, b) => (a.id < b.id ? -1 : 1));
  if (email) {
    const ms = all.filter((e) => e.kind === 'member' && e.active && String(e.email).toLowerCase() === email.toLowerCase()).sort((a, b) => (a.workspaceId < b.workspaceId ? -1 : 1));
    for (const m of ms) { const w = wss.find((x) => x.id === m.workspaceId); if (w) return { id: w.id, name: w.name, member: m }; }
  }
  return wss[0] ? { id: wss[0].id, name: wss[0].name } : null;
}

export function findMember(sync: SyncServer, email: string) {
  return live(sync).find((e) => e.kind === 'member' && e.active && String(e.email).toLowerCase() === email.toLowerCase()) ?? null;
}

export function summary(sync: SyncServer, email: string | undefined, now = Date.now()) {
  const ws = pickWorkspace(sync, email);
  if (!ws) return null;
  const all = live(sync).filter((e) => e.workspaceId === ws.id);
  const items = all.filter((e) => e.kind === 'item');
  const tasks = all.filter((e) => e.kind === 'task');
  const open = tasks.filter((t) => t.status !== 'done');
  const role = ws.member?.role;
  const out: any = {
    schemaVersion: '1.0', moduleId: MODULE_ID, tenantId: ws.id, tenantName: ws.name, updatedAt: new Date(now).toISOString(),
    metrics: [
      { key: 'documents', label: 'Tài liệu (trang, board, map, CSDL)', value: items.filter((i) => ['page', 'board', 'map', 'database'].includes(i.itemType) && !i.isTemplate).length, unit: 'count' },
      { key: 'open_tasks', label: 'Việc đang mở', value: open.length, unit: 'count' },
      { key: 'overdue_tasks', label: 'Việc quá hạn', value: open.filter((t) => t.due && t.due < now).length, unit: 'count' },
      { key: 'pending_approvals', label: 'Tài liệu chờ duyệt', value: all.filter((e) => e.kind === 'approval' && e.status === 'pending').length, unit: 'count' },
      { key: 'published_sops', label: 'SOP đã ban hành', value: items.filter((i) => i.docStatus === 'published').length, unit: 'count' },
      { key: 'review_overdue', label: 'Tài liệu quá hạn rà soát', value: items.filter((i) => i.reviewDue && i.reviewDue < now && i.docStatus !== 'archived').length, unit: 'count' },
      { key: 'done_rate', label: 'Tỷ lệ việc hoàn thành', value: tasks.length ? Math.round((1000 * (tasks.length - open.length)) / tasks.length) / 10 : 0, unit: 'percent' },
    ],
    links: [{ label: 'Trang chủ', path: '/#/home' }, { label: 'Việc của tôi', path: '/#/tasks' }, { label: 'Duyệt tài liệu', path: '/#/approvals' }, { label: 'Tìm kiếm', path: '/#/search' }],
    nav: [
      { group: 'Làm việc', items: [{ label: 'Trang chủ', path: '/#/home' }, { label: 'Inbox', path: '/#/inbox' }, { label: 'Tìm kiếm', path: '/#/search' }, { label: 'Việc của tôi', path: '/#/tasks' }, { label: 'Thông báo', path: '/#/notifications' }] },
      { group: 'Tri thức', items: [{ label: 'Đồ thị tri thức', path: '/#/graph' }, { label: 'Duyệt tài liệu', path: '/#/approvals' }, { label: 'Thư viện mẫu', path: '/#/templates' }] },
      { group: 'Workspace', items: [{ label: 'Tệp đính kèm', path: '/#/files' }, { label: 'Thùng rác', path: '/#/trash' }, { label: 'Cài đặt', path: '/#/settings' }] },
    ],
  };
  if (ws.member) out.access = {
    account: ws.member.email,
    roles: [{ key: role, label: ({ owner: 'Chủ sở hữu', admin: 'Quản trị', member: 'Thành viên', guest: 'Khách' } as any)[role] ?? role }],
    // Ánh xạ quyền (src/core/permissions.ts): khách chỉ đọc mục được cấp; thành viên tạo/sửa; duyệt theo người được chỉ định; quản trị = owner/admin.
    can: { read: true, create: role !== 'guest', approve: role !== 'guest', export: role !== 'guest', admin: role === 'owner' || role === 'admin' },
    mfa: null, sensitive: role === 'guest' ? [] : ['Tài liệu nội bộ', 'Biên bản họp'], adminPath: role === 'owner' || role === 'admin' ? '/#/members' : null,
  };
  return out;
}

export function approvals(sync: SyncServer, email: string | undefined, now = Date.now()) {
  const ws = pickWorkspace(sync, email);
  if (!ws) return null;
  const all = live(sync).filter((e) => e.workspaceId === ws.id);
  const me = ws.member?.userId;
  const pend = all.filter((e) => e.kind === 'approval' && e.status === 'pending' && (!me || e.reviewerIds?.includes(me) || ws.member?.role === 'owner' || ws.member?.role === 'admin'))
    .sort((a, b) => b.createdAt - a.createdAt);
  const name = (u: string) => all.find((m) => m.kind === 'member' && m.userId === u)?.name ?? null;
  const items = pend.slice(0, 50).map((a) => {
    const it = all.find((i) => i.id === a.itemId);
    const ver = all.find((v) => v.id === a.versionId);
    const dueAt = it?.reviewDue ? new Date(it.reviewDue).toISOString() : null;
    return { id: a.id, title: `Duyệt "${it?.title ?? 'tài liệu'}" v${ver?.number ?? '?'}`, kind: 'Ban hành SOP', amountVnd: null, status: dueAt && Date.parse(dueAt) < now ? 'overdue' : 'pending', priority: null, requester: name(a.submittedBy), createdAt: new Date(a.createdAt).toISOString(), dueAt, path: `/#/item/${a.itemId}` };
  });
  return { schemaVersion: '1.0', moduleId: MODULE_ID, tenantId: ws.id, total: pend.length, items };
}

// ---------- Kết nối đi: Knowledge OS ----------
export function versionMarkdown(sync: SyncServer, itemId: string) {
  const it: any = sync.entities.get(itemId);
  if (!it || it.deletedAt || it.docStatus !== 'published' || !it.publishedVersionId) return null;
  const v: any = sync.entities.get(it.publishedVersionId);
  if (!v) return null;
  let n = 0;
  const lines = (v.snapshot.blocks as any[]).sort((a, b) => a.order - b.order).map((b) => {
    if (b.type !== 'numbered') n = 0;
    switch (b.type) {
      case 'heading1': return `## ${b.text}`; case 'heading2': return `## ${b.text}`; case 'heading3': return `### ${b.text}`;
      case 'bullet': return `- ${b.text}`; case 'numbered': return `${++n}. ${b.text}`; case 'todo': return `- [ ] ${b.text}`;
      case 'quote': case 'callout': return `> ${b.text}`; case 'code': return '```\n' + b.text + '\n```'; case 'divider': return '---';
      default: return b.text;
    }
  }).filter((l) => l.trim());
  const approver: any = [...sync.entities.values()].find((m: any) => m.kind === 'member' && m.userId === v.approvedBy);
  return { title: it.title, version: v.number, versionId: v.id, approvedBy: approver?.name ?? null, publishedAt: v.publishedAt, reviewDays: it.reviewDue && v.publishedAt ? Math.round((it.reviewDue - v.publishedAt) / 86400000) : null, markdown: `# ${it.title}\n\n${lines.join('\n\n')}\n` };
}

/**
 * Gửi SOP đã ban hành sang Knowledge OS thành tài liệu nháp loại "sop" (Knowledge OS tự duyệt theo quy trình của nó).
 * Idempotency-Key gắn với phiên bản đã ban hành → gửi lại không tạo trùng.
 */
export async function pushSopToKnowledge(opts: { sync: SyncServer; itemId: string; email: string; secret: string; knowledgeApi: string; spaceId: string; fetchImpl?: typeof fetch }) {
  const f = opts.fetchImpl ?? fetch;
  const doc = versionMarkdown(opts.sync, opts.itemId);
  if (!doc) return { ok: false as const, error: 'Tài liệu chưa được ban hành trên dịch vụ đồng bộ' };
  const sso = await f(`${opts.knowledgeApi}/api/taki/v1/sso`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ assertion: signAssertion(opts.secret, 'knowledge', opts.email) }) });
  if (sso.status !== 200) return { ok: false as const, error: sso.status === 403 ? 'Email không có tài khoản trong Knowledge OS' : `Đăng nhập Knowledge OS lỗi ${sso.status}` };
  const cookie = (sso.headers.getSetCookie?.() ?? [sso.headers.get('set-cookie') ?? '']).map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  const r = await f(`${opts.knowledgeApi}/api/v1/documents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'idempotency-key': `taki-note-${opts.itemId}-v${doc.version}` },
    body: JSON.stringify({
      title: doc.title.slice(0, 200), type: 'sop', space_id: opts.spaceId, classification: 'internal', language: 'vi', labels: ['taki-one-note'],
      origin: `TAKI ONE NOTE · v${doc.version}${doc.approvedBy ? ` · duyệt bởi ${doc.approvedBy}` : ''}`.slice(0, 200),
      review_cycle_days: doc.reviewDays && doc.reviewDays >= 7 ? Math.min(1095, doc.reviewDays) : null,
      content: doc.markdown.slice(0, 200_000), change_reason: 'Nhận SOP đã ban hành từ TAKI ONE NOTE',
    }),
  });
  const body: any = await r.json().catch(() => ({}));
  if (r.status !== 200 && r.status !== 201) return { ok: false as const, error: `Knowledge OS trả ${r.status}${body?.code ? ' ' + body.code : ''}${body?.detail ? ': ' + body.detail : body?.error?.message ? ': ' + body.error.message : ''}` };
  return { ok: true as const, documentId: body?.data?.document_id, code: body?.data?.code, link: body?.data?.link, version: doc.version };
}
