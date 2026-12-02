import { createApp } from './app';

const tokens: Record<string, string[]> = {};
for (const pair of (process.env.TAKI_NOTE_TOKENS ?? '').split(',').filter(Boolean)) {
  const [tok, ...scopes] = pair.split(':');
  tokens[tok] = scopes.length ? scopes.join(':').split('+') : ['sync', 'read'];
}
const webhooks = (process.env.TAKI_NOTE_WEBHOOKS ?? '').split(',').filter(Boolean).map((x) => { const [url, secret] = x.split('|'); return { url, secret }; });
const port = Number(process.env.PORT ?? 3961);
const host = process.env.HOST ?? '127.0.0.1';
const env = process.env;
const smtp = env.TAKI_NOTE_SMTP_HOST ? { host: env.TAKI_NOTE_SMTP_HOST, port: Number(env.TAKI_NOTE_SMTP_PORT ?? 587), secure: env.TAKI_NOTE_SMTP_SECURE === '1', user: env.TAKI_NOTE_SMTP_USER, pass: env.TAKI_NOTE_SMTP_PASS, from: env.TAKI_NOTE_SMTP_FROM ?? 'TAKI ONE NOTE <no-reply@localhost>' } : null;
const { server } = createApp({ dataDir: env.TAKI_NOTE_DATA ?? '.data/sync', tokens, webhooks, corsOrigin: env.TAKI_NOTE_CORS, notify: { smtp, appUrl: env.TAKI_NOTE_APP_URL, vapidSubject: env.TAKI_NOTE_VAPID_SUBJECT } });
if (!Object.keys(tokens).length) console.warn('[taki-note] Chưa cấu hình TAKI_NOTE_TOKENS: dịch vụ mở không xác thực — chỉ dùng trên máy cá nhân.');
server.listen(port, host, () => console.log(`[taki-note] Dịch vụ đồng bộ chạy tại http://${host}:${port}`));
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop); process.on('SIGTERM', stop);
