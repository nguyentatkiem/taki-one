import { it, expect, afterAll } from 'vitest';
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';
import { createAiHandler, validateAiRequest } from '../../server/ai';
import { createApp } from '../../server/app';

// Bộ giả lập API: ghi lại tham số gửi đi, trả JSON theo đúng schema
function fake(reply: (p: any) => any) {
  const calls: any[] = [];
  return { calls, messages: { create: async (p: any) => { calls.push(p); return reply(p); } } as any };
}
const msg = (obj: unknown, stop = 'end_turn') => ({ model: 'claude-opus-5-5', stop_reason: stop, content: [{ type: 'text', text: JSON.stringify(obj) }] });

it('F15: gọi Claude với đầu ra có cấu trúc, effort, fallback phía máy chủ; giữ trích dẫn hợp lệ', async () => {
  const f = fake(() => msg({ status: 'ok', draft: 'Gửi email trước 9h [1] [7]', items: [], citations: [1, 7] }));
  const h = createAiHandler({ messages: f.messages });
  const r = await h({ task: 'ask', question: 'Gửi email lúc nào?', sources: [{ n: 1, title: 'SOP', text: 'Gửi email trước 9h' }] });
  expect(r).toMatchObject({ status: 'ok', citations: [1] });
  const p = f.calls[0];
  expect(p.model).toBe('claude-opus-5-5');
  expect(p.output_config.effort).toBe('medium');
  expect(p.output_config.format.type).toBe('json_schema');
  expect(p.fallbacks).toBe('default');
  expect(p.betas).toContain('server-side-fallback-2026-07-01');
  expect(p.thinking).toBeUndefined();
  expect(p.messages[0].content.at(-1).text).toContain('<nguon so="1"');
});
it('F15: không có nguồn → không gọi mô hình; từ chối và lỗi trả trạng thái rõ', async () => {
  const f = fake(() => msg({}, 'refusal'));
  const h = createAiHandler({ messages: f.messages });
  expect((await h({ task: 'ask', question: 'x', sources: [] })).status).toBe('insufficient');
  expect(f.calls).toHaveLength(0);
  expect((await h({ task: 'summarize', text: 'abc' })).status).toBe('refused');
  const bad = createAiHandler({ messages: { create: async () => ({ model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'không phải json' }] }) } as any });
  expect((await bad({ task: 'summarize', text: 'abc' })).status).toBe('error');
  expect(validateAiRequest({ task: 'xoa_het' })).toBeTruthy();
  expect(validateAiRequest({ task: 'image_steps', image: { mediaType: 'text/html', base64: 'x' } })).toBeTruthy();
});
it('F15: trích việc gửi danh sách thành viên và quy tắc để trống khi thiếu bằng chứng', async () => {
  const f = fake(() => msg({ status: 'ok', draft: '1 việc', items: [{ title: 'Cập nhật mẫu email', assignee: 'Hoàng Nam', due: '2026-12-15', evidence: '@HoàngNam cập nhật mẫu email hạn 15/12' }], citations: [] }));
  const r = await createAiHandler({ messages: f.messages })({ task: 'extract_tasks', text: '@HoàngNam cập nhật mẫu email hạn 15/12', members: ['Hoàng Nam'], today: '2026-12-02' });
  expect(r.items![0].assignee).toBe('Hoàng Nam');
  const prompt = f.calls[0].messages[0].content.at(-1).text;
  expect(prompt).toContain('["Hoàng Nam"]'); expect(prompt).toContain('để null');
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-'));
const srv = createApp({ dataDir: dir, tokens: { t: ['sync'] }, webhooks: [], ai: async () => ({ status: 'ok', draft: 'ok' }) });
const off = createApp({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ai2-')), tokens: {}, webhooks: [], ai: null });
await new Promise<void>((r) => srv.server.listen(0, '127.0.0.1', () => r()));
await new Promise<void>((r) => off.server.listen(0, '127.0.0.1', () => r()));
afterAll(async () => { await new Promise<void>((r) => srv.server.close(() => r())); await new Promise<void>((r) => off.server.close(() => r())); });
it('F15: endpoint /api/ai cần token, kiểm đầu vào, báo chưa cấu hình', async () => {
  const b = `http://127.0.0.1:${(srv.server.address() as any).port}`;
  expect((await fetch(b + '/api/ai', { method: 'POST', body: '{}' })).status).toBe(401);
  expect((await fetch(b + '/api/ai', { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{"task":"x"}' })).status).toBe(400);
  expect(await (await fetch(b + '/api/ai', { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{"task":"summarize","text":"a"}' })).json()).toEqual({ status: 'ok', draft: 'ok' });
  expect(await (await fetch(b + '/api/ai/status')).json()).toMatchObject({ enabled: true, model: 'claude-opus-5-5' });
  const o = `http://127.0.0.1:${(off.server.address() as any).port}`;
  expect((await fetch(o + '/api/ai', { method: 'POST', body: '{"task":"summarize","text":"a"}' })).status).toBe(503);
});
