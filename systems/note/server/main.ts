import { createApp } from './app';

const tokens: Record<string, string[]> = {};
for (const pair of (process.env.TAKI_NOTE_TOKENS ?? '').split(',').filter(Boolean)) {
  const [tok, ...scopes] = pair.split(':');
  tokens[tok] = scopes.length ? scopes.join(':').split('+') : ['sync', 'read'];
}
const webhooks = (process.env.TAKI_NOTE_WEBHOOKS ?? '').split(',').filter(Boolean).map((x) => { const [url, secret] = x.split('|'); return { url, secret }; });
const port = Number(process.env.PORT ?? 3961);
const host = process.env.HOST ?? '127.0.0.1';
const { server } = createApp({ dataDir: process.env.TAKI_NOTE_DATA ?? '.data/sync', tokens, webhooks, corsOrigin: process.env.TAKI_NOTE_CORS });
if (!Object.keys(tokens).length) console.warn('[taki-note] Chưa cấu hình TAKI_NOTE_TOKENS: dịch vụ mở không xác thực — chỉ dùng trên máy cá nhân.');
server.listen(port, host, () => console.log(`[taki-note] Dịch vụ đồng bộ chạy tại http://${host}:${port}`));
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop); process.on('SIGTERM', stop);
