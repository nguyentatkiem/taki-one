import { it, expect, afterAll } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { SMTPServer } from 'smtp-server';
// @ts-ignore — thư viện giải mã aes128gcm (RFC 8188) đi kèm web-push
import ece from 'http_ece';
import { Store, MemoryPersistence } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { createTask, runReminders } from '../../src/core/tasks';
import { HttpTransport, applySyncBatch } from '../../src/core/sync';
import { createApp } from '../../server/app';

const listen = (srv: { listen: (...a: any[]) => any }) => new Promise<number>((r) => { const s: any = srv.listen(0, '127.0.0.1', () => r((s.address?.() ?? (srv as any).server.address()).port)); });

// Máy chủ SMTP thật (giao thức SMTP) chạy cục bộ để nhận thư
const mails: { to: string; raw: string }[] = [];
const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], logger: false,
  onData(stream, session, cb) { let raw = ''; stream.on('data', (c) => (raw += c)); stream.on('end', () => { mails.push({ to: session.envelope.rcptTo.map((r) => r.address).join(','), raw }); cb(); }); } });
const smtpPort = await new Promise<number>((r) => smtp.listen(0, '127.0.0.1', () => r((smtp.server.address() as any).port)));

// Điểm nhận Web Push giả lập (vai trò dịch vụ đẩy của trình duyệt)
const pushes: { headers: http.IncomingHttpHeaders; body: Buffer }[] = [];
let pushStatus = 201;
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-push-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(certDir, 'k.pem'), '-out', path.join(certDir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
const pushSrv = https.createServer({ key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) }, (req, res) => { const ch: Buffer[] = []; req.on('data', (c) => ch.push(c)); req.on('end', () => { pushes.push({ headers: req.headers, body: Buffer.concat(ch) }); res.writeHead(pushStatus); res.end(); }); });
const pushPort = await listen(pushSrv);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-notify-'));
const app = createApp({ dataDir: dir, tokens: { t: ['sync', 'read'], adm: ['admin'] }, webhooks: [], notify: { smtp: { host: '127.0.0.1', port: smtpPort, ignoreTLS: true, from: 'TAKI ONE NOTE <no-reply@note.test>' }, appUrl: 'https://note.example', pushAgent: new https.Agent({ ca: fs.readFileSync(path.join(certDir, 'c.pem')), checkServerIdentity: () => undefined }) } });
const port = await new Promise<number>((r) => app.server.listen(0, '127.0.0.1', () => r((app.server.address() as any).port)));
const base = `http://127.0.0.1:${port}`;
afterAll(async () => { await new Promise((r) => app.server.close(r)); smtp.close(); pushSrv.close(); });

it('F10: nhắc việc → email qua SMTP và thông báo đẩy Web Push (mã hóa, VAPID), không gửi trùng', async () => {
  const s = new Store(new MemoryPersistence()); const note = seedDemo(s);
  const now = s.now();
  createTask(note, { title: 'Gọi điện học viên mới', assigneeId: DEMO.member, reminders: [{ at: now - 1000, key: 'r1' }] } as any);
  expect(runReminders(note)).toBeGreaterThanOrEqual(1);
  // Thiết bị của Hoàng Nam đăng ký nhận thông báo đẩy
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: `https://127.0.0.1:${pushPort}/push/abc`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
  const key = await (await fetch(base + '/api/push/key')).json();
  expect(key.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
  expect(key.email).toBe(true);
  expect((await fetch(base + '/api/push/subscribe', { method: 'POST', body: JSON.stringify({ userId: DEMO.member, subscription: sub }) })).status).toBe(401);
  expect((await fetch(base + '/api/push/subscribe', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ userId: DEMO.member, subscription: sub }) })).status).toBe(201);
  await applySyncBatch(s, new HttpTransport(base, 't'), DEMO.ws);
  const r = await app.notifyTick();
  expect(r.failed).toBe(0);
  // Email
  const mail = mails.find((m) => m.to === 'nam@demo.taki');
  expect(mail).toBeTruthy();
  expect(mail!.raw).toMatch(/Subject: =\?UTF-8\?|Subject: \[TAKI ONE NOTE\]/);
  expect(mail!.raw).toContain('https://note.example/#/item/');
  // Web Push: VAPID + nội dung mã hóa, chỉ thiết bị đăng ký giải mã được
  const enc = pushes.filter((x) => x.headers['content-encoding'] === 'aes128gcm');
  expect(enc.length).toBeGreaterThan(0);
  for (const p of enc) { expect(String(p.headers.authorization)).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/); expect(p.body.toString('utf8')).not.toContain('Gọi điện'); }
  const payloads = enc.map((p) => JSON.parse(ece.decrypt(p.body, { version: 'aes128gcm', privateKey: ecdh, authSecret: auth.toString('base64url') }).toString('utf8')));
  const payload = payloads.find((x) => x.title === 'Nhắc việc')!;
  expect(payload.title).toBe('Nhắc việc');
  expect(payload.body).toContain('Gọi điện học viên mới');
  // Chạy lại không gửi trùng
  const [m0, p0] = [mails.length, pushes.length];
  await app.notifyTick();
  expect([mails.length, pushes.length]).toEqual([m0, p0]);
});

it('F10: người dùng tắt email thì chỉ nhận đẩy; subscription hết hạn (410) bị gỡ', async () => {
  const s = new Store(new MemoryPersistence()); const note = seedDemo(s);
  const m = s.list('member', (x) => x.userId === DEMO.reviewer)[0];
  s.patch<'member'>(m.id, { notify: { email: false, push: true } });
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  await fetch(base + '/api/push/subscribe', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ userId: DEMO.reviewer, subscription: { endpoint: `https://127.0.0.1:${pushPort}/push/old`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } } }) });
  createTask(note, { title: 'Rà soát SOP', assigneeId: DEMO.reviewer, reminders: [{ at: s.now() - 1, key: 'x' }] } as any);
  runReminders(note);
  await applySyncBatch(s, new HttpTransport(base, 't'), DEMO.ws);
  const before = mails.length;
  pushStatus = 410;
  await app.notifyTick();
  pushStatus = 201;
  expect(mails.slice(before).some((x) => x.to.includes('phuong'))).toBe(false);
  const ds = await (await fetch(base + '/api/notify/deliveries', { headers: { authorization: 'Bearer adm' } })).json();
  expect(ds.some((d: any) => d.to.endsWith('/push/old') && d.status === 'gone')).toBe(true);
  // subscription đã bị gỡ: lượt sau không gửi nữa
  const n = pushes.length; await app.notifyTick(); expect(pushes.length).toBe(n);
});
