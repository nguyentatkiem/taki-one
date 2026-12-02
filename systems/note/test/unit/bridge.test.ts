import { it, expect, afterAll } from 'vitest';
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http';
import { createApp } from '../../server/app';
import { signAssertion, tokenFor } from '../../server/bridge';
import { Store, MemoryPersistence } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { HttpTransport, applySyncBatch } from '../../src/core/sync';
import { submitApproval, approveAndPublish } from '../../src/core/approvals';

const SECRET = 'ab'.repeat(40);
// Knowledge OS giả lập đúng hợp đồng: SSO cấp cookie, POST /api/v1/documents bắt buộc Idempotency-Key
const kos: { docs: any[]; keys: Map<string, any> } = { docs: [], keys: new Map() };
const fakeKos = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const json = (s: number, o: any, h: any = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/taki/v1/sso') { const [p] = JSON.parse(body).assertion.split('.'); const pl = JSON.parse(Buffer.from(p, 'base64url').toString()); return pl.aud === 'knowledge' && pl.email === 'trung@taki.demo' ? json(200, { data: { ok: true } }, { 'set-cookie': 'taki_kos_sid=s1; Path=/; HttpOnly' }) : json(403, { error: 'SSO_USER_NOT_FOUND' }); }
  if (req.url === '/api/v1/documents' && req.method === 'POST') {
    if (req.headers.cookie !== 'taki_kos_sid=s1') return json(401, {});
    const k = req.headers['idempotency-key'] as string; if (!k) return json(400, { error: { message: 'cần Idempotency-Key' } });
    if (kos.keys.has(k)) return json(201, kos.keys.get(k));
    const out = { data: { document_id: 'doc_' + (kos.docs.length + 1), code: 'KB-' + (kos.docs.length + 1), link: '/documents/doc_' + (kos.docs.length + 1) } };
    kos.docs.push(JSON.parse(body)); kos.keys.set(k, out); return json(201, out);
  }
  json(404, {});
});
await new Promise<void>((r) => fakeKos.listen(0, '127.0.0.1', () => r()));
const kosUrl = `http://127.0.0.1:${(fakeKos.address() as any).port}`;
const srv = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'br-')), tokens: { t: ['sync', 'read'] }, webhooks: [], ai: null, takiSecret: SECRET, takiOrigins: ['http://127.0.0.1:3960'], knowledge: { api: kosUrl, spaceId: 'sp_cskh' } });
await new Promise<void>((r) => srv.server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(srv.server.address() as any).port}`;
afterAll(async () => { await new Promise<void>((r) => srv.server.close(() => r())); await new Promise<void>((r) => fakeKos.close(() => r())); });

// Đưa dữ liệu demo lên dịch vụ (có một SOP đã ban hành)
const store = new Store(new MemoryPersistence()); const owner = seedDemo(store);
const ap = submitApproval(owner.as(DEMO.member), DEMO.page, [DEMO.reviewer]);
approveAndPublish(owner.as(DEMO.reviewer), ap.id, 30);
submitApproval(owner.as(DEMO.member), DEMO.meeting, [DEMO.reviewer]);
await applySyncBatch(store, new HttpTransport(base, 't'), DEMO.ws);
const sso = (a: string) => fetch(base + '/api/taki/v1/sso', { method: 'POST', body: JSON.stringify({ assertion: a }) });

it('F16/BRIDGE §1: SSO hợp lệ cấp cookie phiên; sai chữ ký/aud/hết hạn/jti dùng lại/email không có đều bị từ chối', async () => {
  const good = signAssertion(SECRET, 'note', 'MINHANH@demo.taki');
  const r = await sso(good);
  expect(r.status).toBe(200);
  expect((await r.json()).data.user.email).toBe('minhanh@demo.taki');
  const cookie = r.headers.getSetCookie()[0].split(';')[0];
  expect(cookie.startsWith('taki_note_sid=')).toBe(true);
  const me = await fetch(base + '/api/taki/v1/me', { headers: { cookie, origin: 'http://127.0.0.1:3960' } });
  expect((await me.json()).data.userId).toBe(DEMO.owner);
  expect(me.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:3960');
  expect((await fetch(base + '/api/taki/v1/me', { headers: { cookie: 'taki_note_sid=gia.mao' } })).status).toBe(401);
  expect((await sso(good)).status).toBe(401); // jti dùng lại
  expect((await sso(signAssertion('cd'.repeat(40), 'note', 'minhanh@demo.taki'))).status).toBe(401);
  expect((await sso(signAssertion(SECRET, 'crm', 'minhanh@demo.taki'))).status).toBe(401);
  expect((await sso(signAssertion(SECRET, 'note', 'minhanh@demo.taki', Date.now() - 600_000))).status).toBe(401);
  expect((await sso(signAssertion(SECRET, 'note', 'nguoi.la@x.vn'))).status).toBe(403);
});

it('F16/BRIDGE §2,§5,§6: summary và approvals đếm số thật, đúng token, theo tenant của email', async () => {
  expect((await fetch(base + '/api/taki/v1/summary', { headers: { authorization: 'Bearer sai' } })).status).toBe(401);
  const s = await (await fetch(base + '/api/taki/v1/summary', { headers: { authorization: 'Bearer ' + tokenFor(SECRET, 'summary'), 'x-taki-one-email': 'phuong@demo.taki' } })).json();
  expect(s).toMatchObject({ schemaVersion: '1.0', moduleId: 'note', tenantId: DEMO.ws, tenantName: 'TAKI Academy' });
  const m = Object.fromEntries(s.metrics.map((x: any) => [x.key, x.value]));
  expect(m.published_sops).toBe(1);
  expect(m.pending_approvals).toBe(1);
  expect(m.open_tasks).toBe(store.list('task').filter((t) => t.status !== 'done').length);
  expect(s.metrics.length).toBeGreaterThanOrEqual(4); expect(s.metrics.length).toBeLessThanOrEqual(8);
  for (const l of s.links) expect(l.path.startsWith('/')).toBe(true);
  expect(s.access.roles[0].key).toBe('member');
  const a = await (await fetch(base + '/api/taki/v1/approvals', { headers: { authorization: 'Bearer ' + tokenFor(SECRET, 'approvals'), 'x-taki-one-email': 'phuong@demo.taki' } })).json();
  expect(a.total).toBe(1);
  expect(a.items[0]).toMatchObject({ kind: 'Ban hành SOP', requester: 'Hoàng Nam (demo)', path: `/#/item/${DEMO.meeting}` });
  expect((await fetch(base + '/api/taki/v1/approvals', { headers: { authorization: 'Bearer ' + tokenFor(SECRET, 'summary') } })).status).toBe(401);
});

it('F16: gửi SOP đã ban hành sang Knowledge OS bằng SSO, idempotent theo phiên bản, từ chối bản chưa ban hành', async () => {
  const push = (itemId: string, email = 'trung@taki.demo') => fetch(base + '/api/connectors/knowledge/sop', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ itemId, email }) });
  const r1 = await (await push(DEMO.page)).json();
  expect(r1).toMatchObject({ ok: true, documentId: 'doc_1', version: 1 });
  const r2 = await (await push(DEMO.page)).json();
  expect(r2.documentId).toBe('doc_1');
  expect(kos.docs).toHaveLength(1);
  expect(kos.docs[0]).toMatchObject({ type: 'sop', space_id: 'sp_cskh', title: 'SOP onboarding học viên', review_cycle_days: 30 });
  expect(kos.docs[0].content).toContain('Gửi email chào mừng');
  expect(kos.docs[0].origin).toContain('duyệt bởi Lan Phương');
  expect((await push(DEMO.meeting)).status).toBe(502);
  expect((await (await push(DEMO.page, 'khong@co.vn')).json()).error).toContain('không có tài khoản');
  expect((await fetch(base + '/api/connectors/knowledge/sop', { method: 'POST', body: '{}' })).status).toBe(401);
});

it('F13: quản lý phiên — liệt kê thiết bị đăng nhập, thu hồi phiên khác, đăng xuất, tự thu hồi khi nghỉ việc', async () => {
  const login = async (ua: string) => { const r = await fetch(base + '/api/taki/v1/sso', { method: 'POST', headers: { 'user-agent': ua }, body: JSON.stringify({ assertion: signAssertion(SECRET, 'note', 'nam@demo.taki') }) }); expect(r.status).toBe(200); return r.headers.getSetCookie()[0].split(';')[0]; };
  const laptop = await login('Laptop Chrome'), phone = await login('Dien thoai Safari');
  const list = await (await fetch(base + '/api/taki/v1/sessions', { headers: { cookie: laptop } })).json();
  expect(list.data.length).toBe(2);
  expect(list.data.find((s: any) => s.current).userAgent).toBe('Laptop Chrome');
  const phoneId = list.data.find((s: any) => !s.current).id;
  expect((await fetch(base + '/api/taki/v1/sessions/' + phoneId, { method: 'DELETE', headers: { cookie: laptop } })).status).toBe(200);
  expect((await fetch(base + '/api/taki/v1/me', { headers: { cookie: phone } })).status).toBe(401); // phiên bị thu hồi
  expect((await fetch(base + '/api/taki/v1/me', { headers: { cookie: laptop } })).status).toBe(200);
  // Không thu hồi được phiên của người khác
  const other = await (async () => { const r = await fetch(base + '/api/taki/v1/sso', { method: 'POST', body: JSON.stringify({ assertion: signAssertion(SECRET, 'note', 'minhanh@demo.taki') }) }); return r.headers.getSetCookie()[0].split(';')[0]; })();
  const otherId = (await (await fetch(base + '/api/taki/v1/sessions', { headers: { cookie: other } })).json()).data.find((s: any) => s.current).id;
  expect((await fetch(base + '/api/taki/v1/sessions/' + otherId, { method: 'DELETE', headers: { cookie: laptop } })).status).toBe(404);
  // Đăng xuất
  expect((await fetch(base + '/api/taki/v1/logout', { method: 'POST', headers: { cookie: laptop } })).status).toBe(200);
  expect((await fetch(base + '/api/taki/v1/me', { headers: { cookie: laptop } })).status).toBe(401);
  // Nghỉ việc: quản trị vô hiệu thành viên → mọi phiên của email đó bị thu hồi
  const again = await login('May moi');
  const m = store.list('member', (x) => x.email === 'nam@demo.taki')[0];
  store.patch<'member'>(m.id, { active: false });
  await applySyncBatch(store, new HttpTransport(base, 't'), DEMO.ws);
  expect((await fetch(base + '/api/taki/v1/me', { headers: { cookie: again } })).status).toBe(401);
});
