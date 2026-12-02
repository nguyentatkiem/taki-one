// Dịch vụ đồng bộ TAKI ONE NOTE (self-host). Node thuần, không phụ thuộc thư viện ngoài.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SyncServer } from '../src/core/sync';
import * as bridge from './bridge';
import { createAiHandler, aiConfigured, validateAiRequest, AI_MODEL, type AiRequest, type AiResult } from './ai';
import type { Entity, Op } from '../src/core/types';
import { createNotifier, type SmtpConfig } from './notify';

export interface ServerConfig {
  dataDir: string;
  /** token -> phạm vi ('read' | 'write' | 'sync'); rỗng = chế độ dev mở (chỉ nên chạy trên máy cá nhân). */
  tokens: Record<string, string[]>;
  webhooks: { url: string; secret: string }[];
  corsOrigin?: string;
  fetchImpl?: typeof fetch;
  /** Bộ xử lý AI (thay được khi kiểm thử). Không có → bật khi máy chủ có khóa Anthropic. */
  ai?: ((r: AiRequest) => Promise<AiResult>) | null;
  /** Cầu nối TAKI ONE: khóa HMAC chung (TAKI_ONE_SECRET). Thiếu/ngắn → các route /api/taki/v1/* trả 404. */
  takiSecret?: string;
  takiOrigins?: string[];
  knowledge?: { api: string; spaceId: string } | null;
  now?: () => number;
  /** Email (SMTP) + Web Push cho thông báo. Thiếu smtp → chỉ Web Push. */
  notify?: { smtp?: SmtpConfig | null; appUrl?: string; vapidSubject?: string; pushAgent?: unknown } | null;
}

export const RETRY_SCHEDULE_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];

interface Delivery { id: string; eventId: string; url: string; type: string; body: string; attempts: { at: number; status: number | string }[]; nextAt: number | null; done: boolean }

export function sign(secret: string, body: string) { return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex'); }

export function createApp(cfg: ServerConfig) {
  const now = cfg.now ?? (() => Date.now());
  fs.mkdirSync(path.join(cfg.dataDir, 'blobs'), { recursive: true });
  const stateFile = path.join(cfg.dataDir, 'sync.json');
  const deliveriesFile = path.join(cfg.dataDir, 'webhooks.json');
  const sync = fs.existsSync(stateFile) ? SyncServer.fromJSON(JSON.parse(fs.readFileSync(stateFile, 'utf8'))) : new SyncServer();
  let deliveries: Delivery[] = fs.existsSync(deliveriesFile) ? JSON.parse(fs.readFileSync(deliveriesFile, 'utf8')) : [];
  const notifier = createNotifier({ dataDir: cfg.dataDir, now, smtp: cfg.notify?.smtp ?? null, appUrl: cfg.notify?.appUrl, vapidSubject: cfg.notify?.vapidSubject, pushAgent: cfg.notify?.pushAgent });
  let notifyRun: Promise<{ sent: number; failed: number }> | null = null;
  // Một lượt tại một thời điểm; lượt gọi khi đang chạy chờ xong rồi chạy tiếp (không bỏ sót thông báo mới)
  const notifyTick = async (): Promise<{ sent: number; failed: number }> => {
    while (notifyRun) await notifyRun.catch(() => {});
    notifyRun = notifier.tick(sync.entities.values()).finally(() => { notifyRun = null; });
    return notifyRun;
  };
  let saveTimer: NodeJS.Timeout | null = null;
  const atomicWrite = (file: string, data: string) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); };
  const persist = () => { if (saveTimer) return; saveTimer = setTimeout(() => { saveTimer = null; atomicWrite(stateFile, JSON.stringify(sync.toJSON())); atomicWrite(deliveriesFile, JSON.stringify(deliveries)); }, 50); };
  const flushNow = () => { if (saveTimer) clearTimeout(saveTimer); saveTimer = null; atomicWrite(stateFile, JSON.stringify(sync.toJSON())); atomicWrite(deliveriesFile, JSON.stringify(deliveries)); };

  const auth = (req: http.IncomingMessage, scope: string) => {
    if (!Object.keys(cfg.tokens).length) return true;
    const t = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const scopes = cfg.tokens[t];
    return !!scopes && (scopes.includes(scope) || scopes.includes('admin'));
  };

  const enqueue = (type: string, data: unknown, eventId: string) => {
    for (const h of cfg.webhooks) {
      if (deliveries.some((d) => d.eventId === eventId && d.url === h.url)) continue; // idempotent theo event ID
      const body = JSON.stringify({ id: eventId, type, createdAt: new Date(now()).toISOString(), data });
      deliveries.push({ id: crypto.randomUUID(), eventId, url: h.url, type, body, attempts: [], nextAt: now(), done: false });
    }
  };
  const deliver = async () => {
    const f = cfg.fetchImpl ?? fetch;
    for (const d of deliveries.filter((x) => !x.done && x.nextAt !== null && x.nextAt <= now())) {
      const h = cfg.webhooks.find((w) => w.url === d.url);
      if (!h) { d.done = true; continue; }
      let status: number | string;
      try {
        const r = await f(d.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-taki-event-id': d.eventId, 'x-taki-event': d.type, 'x-taki-signature': sign(h.secret, d.body) }, body: d.body });
        status = r.status;
      } catch (e: any) { status = 'network:' + (e?.code ?? e?.message ?? 'error'); }
      d.attempts.push({ at: now(), status });
      if (typeof status === 'number' && status >= 200 && status < 300) { d.done = true; d.nextAt = null; }
      else { const wait = RETRY_SCHEDULE_MS[d.attempts.length - 1]; d.nextAt = wait === undefined ? null : now() + wait; if (wait === undefined) d.done = true; }
    }
    persist();
  };

  /** Phát sự kiện nghiệp vụ từ thay đổi đã áp. */
  const emitFromOps = (ops: Op[], results: { opId: string; status: string }[]) => {
    for (const op of ops) {
      const r = results.find((x) => x.opId === op.opId);
      if (!r || (r.status !== 'applied' && r.status !== 'merged')) continue;
      if (op.entityKind === 'task' && 'status' in op.patch) enqueue('task.status_changed', { taskId: op.entityId, status: op.patch.status, workspaceId: op.workspaceId }, 'evt_' + op.opId);
      if (op.entityKind === 'item' && op.patch.docStatus === 'published') enqueue('doc.published', { itemId: op.entityId, workspaceId: op.workspaceId }, 'evt_' + op.opId);
    }
  };

  const readBody = (req: http.IncomingMessage, limit = 50 * 1024 * 1024) => new Promise<Buffer>((res, rej) => {
    const chunks: Buffer[] = []; let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > limit) { rej(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => res(Buffer.concat(chunks))); req.on('error', rej);
  });
  const send = (res: http.ServerResponse, code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
  const visible = (e: Entity | undefined) => e && !e.deletedAt;

  const takiSecret = (cfg.takiSecret ?? process.env.TAKI_ONE_SECRET ?? '').length >= 32 ? (cfg.takiSecret ?? process.env.TAKI_ONE_SECRET)! : null;
  // Origin của web NOTE được đọc phiên SSO (cookie) qua /api/taki/v1/me
  const takiOrigins = cfg.takiOrigins ?? (process.env.TAKI_NOTE_WEB_ORIGIN ?? 'http://127.0.0.1:3960,http://localhost:3960').split(',').map((x) => x.trim()).filter(Boolean);
  const sessionKey = process.env.TAKI_NOTE_SESSION_KEY ?? crypto.randomBytes(32).toString('hex');
  // Sổ phiên đăng nhập (F13): xem thiết bị đang đăng nhập, thu hồi từng phiên, tự thu hồi khi thành viên nghỉ việc
  interface SessionRec { sid: string; email: string; ua: string; ip: string; createdAt: number; lastSeen: number; revokedAt?: number }
  const sessionsFile = path.join(cfg.dataDir, 'sessions.json');
  let sessions: Record<string, SessionRec> = fs.existsSync(sessionsFile) ? JSON.parse(fs.readFileSync(sessionsFile, 'utf8')) : {};
  const saveSessions = () => { const t = now(); for (const [k, v] of Object.entries(sessions)) if (t - v.lastSeen > 30 * 86400_000) delete sessions[k]; atomicWrite(sessionsFile, JSON.stringify(sessions)); };
  const currentSession = (req: http.IncomingMessage) => {
    const info = bridge.readSessionInfo(sessionKey, req.headers.cookie, now());
    const rec = info ? sessions[info.sid] : undefined;
    if (!info || !rec || rec.revokedAt || rec.email !== info.email) return null;
    if (now() - rec.lastSeen > 60_000) { rec.lastSeen = now(); saveSessions(); }
    return rec;
  };
  const revokeEmail = (email: string) => { let n = 0; for (const r of Object.values(sessions)) if (r.email.toLowerCase() === email.toLowerCase() && !r.revokedAt) { r.revokedAt = now(); n++; } if (n) saveSessions(); return n; };
  const knowledge = cfg.knowledge !== undefined ? cfg.knowledge : process.env.TAKI_NOTE_KNOWLEDGE_API && process.env.TAKI_NOTE_KNOWLEDGE_SPACE ? { api: process.env.TAKI_NOTE_KNOWLEDGE_API, spaceId: process.env.TAKI_NOTE_KNOWLEDGE_SPACE } : null;
  const ssoHits = new Map<string, number[]>();
  const ai = cfg.ai === undefined ? (aiConfigured() ? createAiHandler() : null) : cfg.ai;
  const aiHits = new Map<string, number[]>();
  const presence = new Map<string, any>();
  const streams = new Set<{ ws: string; res: http.ServerResponse }>();
  const server = http.createServer(async (req, res) => {
    res.setHeader('access-control-allow-origin', cfg.corsOrigin ?? '*');
    res.setHeader('access-control-allow-headers', 'authorization, content-type, x-checksum');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    const url = new URL(req.url ?? '/', 'http://x');
    const p = url.pathname;
    try {
      if (p === '/health') return send(res, 200, { ok: true, seq: sync.seq, entities: sync.entities.size, pendingWebhooks: deliveries.filter((d) => !d.done).length });
      if (p === '/api/sync/push' && req.method === 'POST') {
        if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
        const { ops } = JSON.parse((await readBody(req)).toString('utf8')) as { ops: Op[] };
        if (!Array.isArray(ops)) return send(res, 400, { error: 'ops phải là mảng' });
        const results = sync.push(ops);
        emitFromOps(ops, results);
        persist();
        void deliver();
        if (ops.some((o) => o.entityKind === 'notification' || o.entityKind === 'member')) void notifyTick();
        // Thành viên bị vô hiệu (nghỉ việc) → thu hồi mọi phiên đăng nhập của email đó
        for (const o of ops) if (o.entityKind === 'member' && (o.patch as any)?.active === false) { const m = sync.entities.get(o.entityId) as any; if (m?.email) revokeEmail(m.email); }
        return send(res, 200, results);
      }
      if (p === '/api/sync/pull' && req.method === 'POST') {
        if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
        const { since, workspaceId } = JSON.parse((await readBody(req)).toString('utf8'));
        return send(res, 200, sync.pull(Number(since) || 0, workspaceId));
      }
      // ---- Thông báo ngoài ứng dụng: khóa công khai VAPID, đăng ký/hủy thông báo đẩy ----
      if (p === '/api/push/key' && req.method === 'GET') return send(res, 200, { publicKey: notifier.publicKey, email: notifier.configured.email });
      if (p === '/api/push/subscribe' && (req.method === 'POST' || req.method === 'DELETE')) {
        if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
        const { userId, subscription } = JSON.parse((await readBody(req, 16 * 1024)).toString('utf8'));
        if (typeof userId !== 'string' || !userId) return send(res, 400, { error: 'thiếu userId' });
        if (req.method === 'DELETE') { notifier.unsubscribe(userId, String(subscription?.endpoint ?? '')); return send(res, 200, { ok: true }); }
        try { notifier.subscribe(userId, subscription); } catch (e: any) { return send(res, 400, { error: e.message }); }
        return send(res, 201, { ok: true });
      }
      if (p === '/api/notify/deliveries' && req.method === 'GET') {
        if (!auth(req, 'admin')) return send(res, 401, { error: 'unauthorized' });
        return send(res, 200, notifier.deliveries());
      }
      // Kho tệp: tải lên có kiểm checksum, tải về theo ID.
      const bstat = p.match(/^\/api\/blobs\/([\w-]+)\/status$/);
      if (bstat && req.method === 'GET') {
        if (!auth(req, 'sync') && !auth(req, 'read')) return send(res, 401, { error: 'unauthorized' });
        const file = path.join(cfg.dataDir, 'blobs', bstat[1]);
        if (fs.existsSync(file)) return send(res, 200, { complete: true, uploaded: fs.statSync(file).size });
        return send(res, 200, { complete: false, uploaded: fs.existsSync(file + '.part') ? fs.statSync(file + '.part').size : 0 });
      }
      const blob = p.match(/^\/api\/blobs\/([\w-]+)$/);
      if (blob) {
        const file = path.join(cfg.dataDir, 'blobs', blob[1]);
        if (req.method === 'PUT' && url.searchParams.has('offset')) {
          // Tải lên theo đoạn, tiếp tục được: offset phải bằng số byte đã nhận.
          if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
          const part = file + '.part';
          if (fs.existsSync(file)) return send(res, 200, { complete: true });
          const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
          const offset = Number(url.searchParams.get('offset'));
          const total = Number(req.headers['x-total']);
          if (!Number.isFinite(total) || total <= 0) return send(res, 400, { error: 'thiếu x-total' });
          const buf = await readBody(req);
          if (offset !== have) return send(res, 409, { uploaded: have });
          fs.appendFileSync(part, buf);
          const now = have + buf.length;
          if (now < total) return send(res, 200, { uploaded: now });
          const sum = crypto.createHash('sha256').update(fs.readFileSync(part)).digest('hex');
          if (req.headers['x-checksum'] && req.headers['x-checksum'] !== sum) { fs.unlinkSync(part); return send(res, 422, { error: 'checksum không khớp' }); }
          fs.renameSync(part, file);
          return send(res, 200, { complete: true, checksum: sum });
        }
        if (req.method === 'PUT') {
          if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
          const buf = await readBody(req);
          const sum = crypto.createHash('sha256').update(buf).digest('hex');
          if (req.headers['x-checksum'] && req.headers['x-checksum'] !== sum) return send(res, 422, { error: 'checksum không khớp', expected: req.headers['x-checksum'], got: sum });
          atomicWrite(file, buf as any);
          return send(res, 200, { ok: true, checksum: sum, size: buf.length });
        }
        if (req.method === 'GET') {
          if (!auth(req, 'read') && !auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
          if (!fs.existsSync(file)) return send(res, 404, { error: 'không có tệp' });
          res.writeHead(200, { 'content-type': 'application/octet-stream' }); fs.createReadStream(file).pipe(res); return;
        }
      }
      // API v1 (đọc): phân trang bằng cursor.
      const v1 = p.match(/^\/api\/v1\/(items|tasks|blocks|boards|maps|records)(?:\/([\w-]+))?(?:\/(blocks))?$/);
      if (v1 && req.method === 'GET') {
        if (!auth(req, 'read')) return send(res, 401, { error: 'unauthorized' });
        const ws = url.searchParams.get('workspaceId');
        if (!ws) return send(res, 400, { error: 'thiếu workspaceId' });
        const [, coll, id, sub] = v1;
        if (id && !sub) { const e = sync.entities.get(id); return visible(e) && e!.workspaceId === ws ? send(res, 200, e) : send(res, 404, { error: 'không tìm thấy' }); }
        let list = [...sync.entities.values()].filter((e) => visible(e) && e.workspaceId === ws);
        if (id && sub === 'blocks') list = list.filter((e: any) => e.kind === 'block' && e.pageId === id).sort((a: any, b: any) => a.order - b.order);
        else list = list.filter((e: any) => ({ items: e.kind === 'item', tasks: e.kind === 'task', blocks: e.kind === 'block', boards: e.kind === 'item' && e.itemType === 'board', maps: e.kind === 'item' && e.itemType === 'map', records: e.kind === 'item' && e.itemType === 'record' } as any)[coll]);
        list.sort((a, b) => (a.id < b.id ? -1 : 1));
        const limit = Math.min(200, Number(url.searchParams.get('limit') ?? 50));
        const cursor = url.searchParams.get('cursor');
        const start = cursor ? list.findIndex((e) => e.id > cursor) : 0;
        const page = start < 0 ? [] : list.slice(start, start + limit);
        return send(res, 200, { version: 'v1', data: page, nextCursor: page.length === limit ? page[page.length - 1].id : null });
      }
      // API v1 (ghi): tạo việc bằng op idempotent.
      if (p === '/api/v1/tasks' && req.method === 'POST') {
        if (!auth(req, 'write')) return send(res, 403, { error: 'thiếu phạm vi write' });
        const body = JSON.parse((await readBody(req)).toString('utf8'));
        const key = String(req.headers['idempotency-key'] ?? body.idempotencyKey ?? crypto.randomUUID());
        if (!body.workspaceId || !body.title) return send(res, 400, { error: 'cần workspaceId và title' });
        const id = 'tsk_api_' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
        const t = now();
        const entity = { id, kind: 'task', workspaceId: body.workspaceId, rev: 1, createdAt: t, updatedAt: t, createdBy: 'api', title: body.title, status: 'todo', priority: body.priority ?? 'normal', dependsOn: [], reminders: [], due: body.due };
        const [r] = sync.push([{ opId: 'api:' + key, entityId: id, entityKind: 'task', workspaceId: body.workspaceId, type: 'create', baseRev: 0, patch: entity, before: {}, at: t, actorId: 'api', deviceId: 'api', txId: key, attempts: 0, status: 'pending' }]);
        persist();
        return send(res, r.status === 'applied' ? 201 : 200, { id, status: r.status });
      }
      // ---- Hiện diện thời gian thực (SSE). EventSource không gửi header nên token qua query. ----
      if (p === '/api/presence/stream' && req.method === 'GET') {
        const tok = url.searchParams.get('token') ?? '';
        if (Object.keys(cfg.tokens).length && !(cfg.tokens[tok] ?? []).some((x) => x === 'sync' || x === 'admin')) return send(res, 401, { error: 'unauthorized' });
        const ws = url.searchParams.get('workspaceId') ?? '';
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': ok\n\n');
        for (const m of presence.values()) if (m.workspaceId === ws && now() - m.at < 15000) res.write(`data: ${JSON.stringify(m)}\n\n`);
        const sub = { ws, res }; streams.add(sub);
        const ping = setInterval(() => res.write(': ping\n\n'), 20000);
        req.on('close', () => { clearInterval(ping); streams.delete(sub); });
        return;
      }
      if (p === '/api/presence' && req.method === 'POST') {
        if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
        const m = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8'));
        if (typeof m?.sessionId !== 'string' || typeof m?.workspaceId !== 'string') return send(res, 400, { error: 'thiếu sessionId/workspaceId' });
        // Tin cùng sửa: chuyển tiếp ngay tới các thiết bị cùng workspace, không lưu trên máy chủ
        // (cùng ranh giới tin cậy với /api/sync: chỉ thiết bị có token đồng bộ mới nhận)
        if (m.coedit) {
          const e = m.coedit;
          if (typeof e.blockId !== 'string' || typeof e.epoch !== 'string' || typeof e.from !== 'string' || !['ops', 'want', 'state', 'bye'].includes(e.kind) || (e.ops && !Array.isArray(e.ops))) return send(res, 400, { error: 'tin cùng sửa không hợp lệ' });
          const fwd = { sessionId: m.sessionId, userId: String(m.userId ?? ''), workspaceId: m.workspaceId, at: now(), coedit: { blockId: e.blockId, epoch: e.epoch, from: e.from, kind: e.kind, ops: e.ops, base: typeof e.base === 'string' ? e.base : undefined, at: e.at } };
          for (const s of streams) if (s.ws === m.workspaceId) s.res.write(`data: ${JSON.stringify(fwd)}\n\n`);
          return send(res, 200, { ok: true });
        }
        // Chỉ chuyển tiếp trường hiện diện, không nội dung tài liệu
        const clean = { sessionId: m.sessionId, userId: String(m.userId ?? ''), name: String(m.name ?? '').slice(0, 80), color: String(m.color ?? '').slice(0, 16), workspaceId: m.workspaceId, itemId: m.itemId, blockId: m.blockId, cursor: m.cursor, presenting: m.presenting, leave: !!m.leave, at: now() };
        if (clean.leave) presence.delete(clean.sessionId); else presence.set(clean.sessionId, clean);
        for (const s of streams) if (s.ws === clean.workspaceId) s.res.write(`data: ${JSON.stringify(clean)}\n\n`);
        return send(res, 200, { ok: true });
      }
      // ---- Trang xuất bản công khai ----
      if (p === '/api/publish' && req.method === 'POST') {
        if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
        const { itemId, workspaceId, html, slug: want } = JSON.parse((await readBody(req, 20 * 1024 * 1024)).toString('utf8'));
        if (!itemId || !workspaceId || typeof html !== 'string') return send(res, 400, { error: 'thiếu dữ liệu' });
        const slug = (typeof want === 'string' && /^[a-z0-9-]{8,64}$/.test(want)) ? want : crypto.randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, 'x');
        fs.mkdirSync(path.join(cfg.dataDir, 'published'), { recursive: true });
        atomicWrite(path.join(cfg.dataDir, 'published', slug + '.html'), html);
        atomicWrite(path.join(cfg.dataDir, 'published', slug + '.json'), JSON.stringify({ itemId, workspaceId, at: now() }));
        return send(res, 200, { slug, path: '/p/' + slug });
      }
      const pub = p.match(/^\/(?:api\/publish|p)\/([a-z0-9-]{8,64})$/);
      if (pub) {
        const file = path.join(cfg.dataDir, 'published', pub[1] + '.html');
        if (req.method === 'DELETE') { if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' }); for (const ext of ['.html', '.json']) fs.rmSync(file.replace(/\.html$/, ext), { force: true }); return send(res, 200, { ok: true }); }
        if (req.method === 'GET') {
          if (!fs.existsSync(file)) { res.writeHead(410, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><title>Không còn</title><p style="font-family:sans-serif;margin:40px">Trang đã ngừng xuất bản hoặc không tồn tại. Liên hệ người chia sẻ để được cấp lại.</p>'); return; }
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' });
          fs.createReadStream(file).pipe(res); return;
        }
      }
      // ---- Cầu nối TAKI ONE (docs/BRIDGE_CONTRACT.md) ----
      if (p.startsWith('/api/taki/v1/')) {
        if (!takiSecret) return send(res, 404, { error: 'NOT_FOUND' });
        const email = typeof req.headers['x-taki-one-email'] === 'string' ? req.headers['x-taki-one-email'] : undefined;
        if (p === '/api/taki/v1/sso' && req.method === 'POST') {
          const ip = req.socket.remoteAddress ?? '';
          const hits = (ssoHits.get(ip) ?? []).filter((t) => now() - t < 60_000);
          if (hits.length >= 30) return send(res, 429, { error: 'RATE_LIMITED' });
          ssoHits.set(ip, [...hits, now()]);
          const body = JSON.parse((await readBody(req, 8 * 1024)).toString('utf8') || '{}');
          const v = bridge.verifyAssertion(takiSecret, body.assertion, now());
          if (!v) return send(res, 401, { error: 'INVALID_ASSERTION' });
          const m = bridge.findMember(sync, v.email);
          if (!m) return send(res, 403, { error: 'SSO_USER_NOT_FOUND' });
          const sid = crypto.randomBytes(12).toString('base64url');
          sessions[sid] = { sid, email: m.email, ua: String(req.headers['user-agent'] ?? '').slice(0, 160), ip: ip, createdAt: now(), lastSeen: now() };
          saveSessions();
          res.setHeader('set-cookie', `${bridge.COOKIE}=${bridge.sessionToken(sessionKey, m.email, now(), 12 * 3600_000, sid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`);
          return send(res, 200, { data: { ok: true, user: { email: m.email, name: m.name }, tenant_id: m.workspaceId ?? null } });
        }
        if (p === '/api/taki/v1/summary' && req.method === 'GET') {
          if (!bridge.checkBearer(takiSecret, 'summary', req.headers.authorization)) return send(res, 401, { error: 'UNAUTHORIZED' });
          const out = bridge.summary(sync, email, now());
          return out ? send(res, 200, out) : send(res, 404, { error: 'NO_WORKSPACE' });
        }
        if (p === '/api/taki/v1/approvals' && req.method === 'GET') {
          if (!bridge.checkBearer(takiSecret, 'approvals', req.headers.authorization)) return send(res, 401, { error: 'UNAUTHORIZED' });
          const out = bridge.approvals(sync, email, now());
          return out ? send(res, 200, out) : send(res, 200, { schemaVersion: '1.0', moduleId: 'note', tenantId: null, total: 0, items: [] });
        }
        if (p === '/api/taki/v1/me' && req.method === 'GET') {
          // Web NOTE (cổng khác) hỏi người dùng của phiên SSO: chỉ trả lời origin được phép, kèm cookie.
          const origin = String(req.headers.origin ?? '');
          if (origin && takiOrigins.concat(cfg.corsOrigin ? [cfg.corsOrigin] : []).includes(origin)) { res.setHeader('access-control-allow-origin', origin); res.setHeader('access-control-allow-credentials', 'true'); res.setHeader('vary', 'origin'); }
          const e = currentSession(req)?.email;
          const m = e ? bridge.findMember(sync, e) : null;
          return m ? send(res, 200, { data: { email: m.email, userId: m.userId, workspaceId: m.workspaceId, name: m.name } }) : send(res, 401, { error: 'NO_SESSION' });
        }
        // Quản lý phiên của chính mình (cookie phiên, origin được phép)
        if (p === '/api/taki/v1/sessions' || p.startsWith('/api/taki/v1/sessions/') || p === '/api/taki/v1/logout') {
          const origin = String(req.headers.origin ?? '');
          if (origin && takiOrigins.concat(cfg.corsOrigin ? [cfg.corsOrigin] : []).includes(origin)) { res.setHeader('access-control-allow-origin', origin); res.setHeader('access-control-allow-credentials', 'true'); res.setHeader('vary', 'origin'); }
          const me = currentSession(req);
          if (!me) return send(res, 401, { error: 'NO_SESSION' });
          if (p === '/api/taki/v1/logout' && req.method === 'POST') { me.revokedAt = now(); saveSessions(); res.setHeader('set-cookie', `${bridge.COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`); return send(res, 200, { ok: true }); }
          if (p === '/api/taki/v1/sessions' && req.method === 'GET') return send(res, 200, { data: Object.values(sessions).filter((r) => r.email === me.email && !r.revokedAt).sort((a, b) => b.lastSeen - a.lastSeen).map((r) => ({ id: r.sid, current: r.sid === me.sid, userAgent: r.ua, ip: r.ip, createdAt: r.createdAt, lastSeen: r.lastSeen })) });
          if (p === '/api/taki/v1/sessions' && req.method === 'DELETE') { let n = 0; for (const r of Object.values(sessions)) if (r.email === me.email && r.sid !== me.sid && !r.revokedAt) { r.revokedAt = now(); n++; } saveSessions(); return send(res, 200, { revoked: n }); }
          const target = sessions[decodeURIComponent(p.slice('/api/taki/v1/sessions/'.length))];
          if (req.method === 'DELETE' && target && target.email === me.email) { target.revokedAt = now(); saveSessions(); return send(res, 200, { ok: true }); }
          return send(res, 404, { error: 'NOT_FOUND' });
        }
        return send(res, 404, { error: 'NOT_FOUND' });
      }
      if (p === '/api/connectors/status' && req.method === 'GET') return send(res, 200, { takiOne: !!takiSecret, knowledge: !!(takiSecret && knowledge), ai: !!ai });
      if (p === '/api/connectors/knowledge/sop' && req.method === 'POST') {
        if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
        if (!takiSecret || !knowledge) return send(res, 503, { error: 'Chưa cấu hình kết nối Knowledge OS (TAKI_ONE_SECRET, TAKI_NOTE_KNOWLEDGE_API, TAKI_NOTE_KNOWLEDGE_SPACE)' });
        const body = JSON.parse((await readBody(req, 8 * 1024)).toString('utf8') || '{}');
        if (typeof body.itemId !== 'string' || typeof body.email !== 'string') return send(res, 400, { error: 'cần itemId và email' });
        const r = await bridge.pushSopToKnowledge({ sync, itemId: body.itemId, email: body.email, secret: takiSecret, knowledgeApi: knowledge.api, spaceId: knowledge.spaceId, fetchImpl: cfg.fetchImpl });
        return send(res, r.ok ? 200 : 502, r);
      }
      // ---- AI qua dịch vụ ----
      if (p === '/api/ai/status' && req.method === 'GET') return send(res, 200, { enabled: !!ai, model: ai ? AI_MODEL : null });
      if (p === '/api/ai' && req.method === 'POST') {
        if (!auth(req, 'sync')) return send(res, 401, { error: 'unauthorized' });
        if (!ai) return send(res, 503, { error: 'Dịch vụ AI chưa được cấu hình trên máy chủ' });
        const ip = req.socket.remoteAddress ?? '';
        const hits = (aiHits.get(ip) ?? []).filter((t) => now() - t < 60_000);
        if (hits.length >= 20) return send(res, 429, { error: 'Quá nhiều yêu cầu AI, thử lại sau một phút' });
        aiHits.set(ip, [...hits, now()]);
        const body = JSON.parse((await readBody(req, 5 * 1024 * 1024)).toString('utf8'));
        const bad = validateAiRequest(body);
        if (bad) return send(res, 400, { error: bad });
        return send(res, 200, await ai(body));
      }
      if (p === '/api/webhooks/deliveries' && req.method === 'GET') {
        if (!auth(req, 'admin')) return send(res, 401, { error: 'unauthorized' });
        return send(res, 200, deliveries.map(({ body, ...d }) => d));
      }
      send(res, 404, { error: 'không có đường dẫn' });
    } catch (e: any) {
      send(res, e?.message === 'too large' ? 413 : 400, { error: 'yêu cầu không hợp lệ' });
    }
  });
  const timer = setInterval(() => void deliver(), 15_000);
  const ntimer = setInterval(() => void notifyTick(), 60_000);
  server.on('close', () => { clearInterval(timer); clearInterval(ntimer); for (const s of streams) s.res.end(); flushNow(); });
  return { server, sync, deliver, deliveries: () => deliveries, flushNow, notifyTick, notifier };
}
