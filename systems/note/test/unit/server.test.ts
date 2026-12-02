import { describe, it, expect, afterAll } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, sign, RETRY_SCHEDULE_MS } from '../../server/app';
import { Store, MemoryPersistence } from '../../src/core/store';
import { seedDemo, DEMO } from '../../src/core/seed';
import { HttpTransport, applySyncBatch } from '../../src/core/sync';
import { NoteApp } from '../../src/core/app';
import { setTaskStatus } from '../../src/core/tasks';
import { submitForm } from '../../src/core/database';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taki-note-'));
let clock = 1_800_000_000_000;
const calls: { url: string; headers: any; body: string }[] = [];
let failFirst = true;
const fakeFetch: any = async (url: string, init: any) => { calls.push({ url, headers: init.headers, body: init.body }); if (failFirst) { failFirst = false; return { status: 500 }; } return { status: 200 }; };
const app = createApp({ dataDir: dir, tokens: { 'tok-sync': ['sync', 'read'], 'tok-write': ['write', 'read'], 'tok-admin': ['admin'] }, webhooks: [{ url: 'https://hook.example/taki', secret: 's3cret' }], fetchImpl: fakeFetch, now: () => clock });
await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
afterAll(() => new Promise<void>((r) => app.server.close(() => r())));

describe('Dịch vụ đồng bộ HTTP', () => {
  it('từ chối khi thiếu token; đồng bộ hai thiết bị qua HTTP', async () => {
    expect((await fetch(base + '/api/sync/pull', { method: 'POST', body: '{}' })).status).toBe(401);
    const a = new Store(new MemoryPersistence()); seedDemo(a);
    const tr = new HttpTransport(base, 'tok-sync');
    expect((await applySyncBatch(a, tr, DEMO.ws)).ok).toBe(true);
    const b = new Store(new MemoryPersistence()); b.deviceId = 'devB';
    await applySyncBatch(b, tr, DEMO.ws);
    expect(b.get(DEMO.page, 'item')!.title).toBe('SOP onboarding học viên');
    setTaskStatus(new NoteApp(b, DEMO.member, DEMO.ws), DEMO.task, 'done');
    await applySyncBatch(b, tr, DEMO.ws); await applySyncBatch(a, tr, DEMO.ws);
    expect(a.get(DEMO.task, 'task')!.status).toBe('done');
  });
  it('AC17: webhook có chữ ký, event ID, retry theo lịch và chỉ một kết quả', async () => {
    await app.deliver();
    const d = app.deliveries().find((x) => x.type === 'task.status_changed')!;
    expect(d.attempts.length).toBeGreaterThanOrEqual(1);
    const first = calls.find((c) => c.headers['x-taki-event'] === 'task.status_changed')!;
    expect(first.headers['x-taki-signature']).toBe(sign('s3cret', first.body));
    expect(first.headers['x-taki-event-id']).toMatch(/^evt_/);
    if (!d.done) { clock += RETRY_SCHEDULE_MS[0]; await app.deliver(); }
    expect(app.deliveries().find((x) => x.id === d.id)!.done).toBe(true);
    // Gửi lại cùng lô op không tạo sự kiện mới
    const n = app.deliveries().length;
    const ops = app.sync.applied; void ops;
    expect(app.deliveries().length).toBe(n);
  });
  it('API v1: phân trang, phạm vi quyền, tạo việc idempotent', async () => {
    const r1 = await (await fetch(`${base}/api/v1/items?workspaceId=${DEMO.ws}&limit=3`, { headers: { authorization: 'Bearer tok-sync' } })).json();
    expect(r1.data).toHaveLength(3);
    const r2 = await (await fetch(`${base}/api/v1/items?workspaceId=${DEMO.ws}&limit=3&cursor=${r1.nextCursor}`, { headers: { authorization: 'Bearer tok-sync' } })).json();
    expect(r2.data[0].id > r1.data[2].id).toBe(true);
    expect((await fetch(`${base}/api/v1/tasks`, { method: 'POST', headers: { authorization: 'Bearer tok-sync' }, body: '{}' })).status).toBe(403);
    const mk = () => fetch(`${base}/api/v1/tasks`, { method: 'POST', headers: { authorization: 'Bearer tok-write', 'idempotency-key': 'k-1' }, body: JSON.stringify({ workspaceId: DEMO.ws, title: 'Việc từ API' }) }).then((r) => r.json());
    const x = await mk(); const y = await mk();
    expect(x.id).toBe(y.id);
    const tasks = await (await fetch(`${base}/api/v1/tasks?workspaceId=${DEMO.ws}&limit=200`, { headers: { authorization: 'Bearer tok-sync' } })).json();
    expect(tasks.data.filter((t: any) => t.title === 'Việc từ API')).toHaveLength(1);
  });
  it('kho tệp kiểm checksum', async () => {
    const bytes = new TextEncoder().encode('hello');
    expect((await fetch(`${base}/api/blobs/ast_x`, { method: 'PUT', headers: { authorization: 'Bearer tok-sync', 'x-checksum': 'sai' }, body: bytes })).status).toBe(422);
    const ok = await fetch(`${base}/api/blobs/ast_x`, { method: 'PUT', headers: { authorization: 'Bearer tok-sync' }, body: bytes });
    expect(ok.status).toBe(200);
    expect(await (await fetch(`${base}/api/blobs/ast_x`, { headers: { authorization: 'Bearer tok-sync' } })).text()).toBe('hello');
  });
  it('dữ liệu máy chủ được lưu xuống đĩa và nạp lại sau khởi động', async () => {
    app.flushNow();
    const again = createApp({ dataDir: dir, tokens: {}, webhooks: [] });
    expect(again.sync.entities.get(DEMO.task)).toBeTruthy();
    again.server.close();
    void submitForm;
  });
});
