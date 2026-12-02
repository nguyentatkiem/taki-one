// Gửi thông báo ra ngoài ứng dụng (F10): email qua SMTP và thông báo đẩy Web Push (VAPID).
// Nguồn: các thực thể `notification` đã đồng bộ lên máy chủ (nhắc việc, giao việc, nhắc tên, duyệt).
// Mỗi thông báo gửi tối đa một lần cho mỗi kênh (theo dedupeKey), có thử lại giãn cách khi lỗi.
import fs from 'node:fs';
import path from 'node:path';
import * as nodemailerNs from 'nodemailer';
import * as webpushNs from 'web-push';
import type { Entity, Member, Notification } from '../src/core/types';

export interface SmtpConfig { host: string; port: number; secure?: boolean; user?: string; pass?: string; from: string; ignoreTLS?: boolean }
export interface PushSub { endpoint: string; keys: { p256dh: string; auth: string } }
export interface NotifyConfig { smtp?: SmtpConfig | null; vapidSubject?: string; appUrl?: string; dataDir: string; now?: () => number; /** https.Agent riêng (kiểm thử với chứng chỉ tự ký). */ pushAgent?: unknown }

interface Delivery { key: string; channel: 'email' | 'push'; to: string; status: 'sent' | 'failed' | 'gone'; attempts: number; nextAt: number; lastError?: string; at: number }

// Thư viện CommonJS: lấy export mặc định nếu có (tương thích ESM/Vite SSR)
const nodemailer: typeof import('nodemailer') = (nodemailerNs as any).default ?? nodemailerNs;
const webpush: typeof import('web-push') = (webpushNs as any).default ?? webpushNs;
const RETRY = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];
const TYPE_LABEL: Record<Notification['type'], string> = { mention: 'Nhắc tên', reply: 'Trả lời', assign: 'Giao việc', approval: 'Duyệt tài liệu', due: 'Nhắc việc', system: 'Hệ thống' };

export function createNotifier(cfg: NotifyConfig) {
  const now = cfg.now ?? (() => Date.now());
  const file = path.join(cfg.dataDir, 'notify.json');
  const vapidFile = path.join(cfg.dataDir, 'vapid.json');
  const state: { deliveries: Record<string, Delivery>; subs: Record<string, PushSub[]> } = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { deliveries: {}, subs: {} };
  // Khóa VAPID tạo một lần, lưu cùng dữ liệu dịch vụ (khóa riêng không bao giờ gửi cho trình duyệt)
  const vapid: { publicKey: string; privateKey: string } = fs.existsSync(vapidFile) ? JSON.parse(fs.readFileSync(vapidFile, 'utf8')) : (() => { const k = webpush.generateVAPIDKeys(); fs.writeFileSync(vapidFile, JSON.stringify(k), { mode: 0o600 }); return k; })();
  const save = () => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(state)); fs.renameSync(tmp, file); };
  const mailer = cfg.smtp ? nodemailer.createTransport({ host: cfg.smtp.host, port: cfg.smtp.port, secure: !!cfg.smtp.secure, ignoreTLS: cfg.smtp.ignoreTLS, auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: cfg.smtp.pass } : undefined }) : null;

  function subscribe(userId: string, sub: PushSub) {
    if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error('subscription không hợp lệ');
    const list = (state.subs[userId] ??= []);
    if (!list.some((s) => s.endpoint === sub.endpoint)) list.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
    save();
  }
  function unsubscribe(userId: string, endpoint: string) { state.subs[userId] = (state.subs[userId] ?? []).filter((s) => s.endpoint !== endpoint); save(); }

  const link = (n: Notification) => cfg.appUrl && n.targetId ? `${cfg.appUrl.replace(/\/$/, '')}/#/item/${encodeURIComponent(n.targetId)}` : cfg.appUrl;

  async function sendOne(d: Delivery, n: Notification, m: Member) {
    if (d.channel === 'email') {
      const url = link(n);
      await mailer!.sendMail({
        from: cfg.smtp!.from, to: m.email,
        subject: `[TAKI ONE NOTE] ${TYPE_LABEL[n.type]}: ${n.text}`.slice(0, 200),
        text: `${n.text}\n\n${url ? 'Mở: ' + url + '\n\n' : ''}Đổi cài đặt thông báo trong TAKI ONE NOTE → Cài đặt → Thông báo.`,
        headers: { 'X-Taki-Notification': n.dedupeKey },
      });
    } else {
      const sub = (state.subs[n.userId] ?? []).find((s) => s.endpoint === d.to);
      if (!sub) { d.status = 'gone'; return; }
      try {
        await webpush.sendNotification(sub, JSON.stringify({ title: TYPE_LABEL[n.type], body: n.text, url: link(n) ?? '/', tag: n.dedupeKey }), { vapidDetails: { subject: cfg.vapidSubject ?? 'mailto:admin@localhost', publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 3600, ...(cfg.pushAgent ? { agent: cfg.pushAgent as any } : {}) });
      } catch (e: any) {
        // 404/410: trình duyệt đã hủy đăng ký → bỏ subscription, không thử lại
        if (e?.statusCode === 404 || e?.statusCode === 410) { unsubscribe(n.userId, sub.endpoint); d.status = 'gone'; return; }
        throw e;
      }
    }
    d.status = 'sent';
  }

  /** Quét thông báo mới và gửi qua các kênh người nhận đã bật. Gọi định kỳ và sau mỗi lượt đồng bộ. */
  async function tick(entities: Iterable<Entity>) {
    const all = [...entities];
    const members = all.filter((e): e is Member => e.kind === 'member' && !e.deletedAt);
    const t = now();
    let sent = 0, failed = 0;
    for (const e of all) {
      if (e.kind !== 'notification' || e.deletedAt) continue;
      const n = e as Notification;
      if (n.read || t - n.createdAt > 7 * 86400_000) continue; // đã đọc trong ứng dụng hoặc quá cũ
      const m = members.filter((x) => x.userId === n.userId && x.workspaceId === n.workspaceId && x.active).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (!m) continue;
      const pref = m.notify ?? {};
      const types = pref.types ?? ['mention', 'assign', 'approval', 'due'];
      if (!types.includes(n.type)) continue;
      const targets: { channel: 'email' | 'push'; to: string }[] = [];
      if (mailer && pref.email !== false && m.email) targets.push({ channel: 'email', to: m.email });
      if (pref.push !== false) for (const s of state.subs[n.userId] ?? []) targets.push({ channel: 'push', to: s.endpoint });
      for (const tg of targets) {
        const k = `${n.dedupeKey}|${tg.channel}|${tg.to}`;
        const d = (state.deliveries[k] ??= { key: n.dedupeKey, channel: tg.channel, to: tg.to, status: 'failed', attempts: 0, nextAt: t, at: t });
        if (d.status !== 'failed' || d.nextAt > t || d.attempts > RETRY.length) continue;
        try { await sendOne(d, n, m); d.at = now(); if ((d.status as string) === 'sent') sent++; }
        catch (er: any) { d.attempts++; d.lastError = String(er?.message ?? er).slice(0, 200); d.nextAt = t + (RETRY[d.attempts - 1] ?? Infinity); failed++; }
      }
    }
    save();
    return { sent, failed };
  }

  return { tick, subscribe, unsubscribe, publicKey: vapid.publicKey, deliveries: () => Object.values(state.deliveries), configured: { email: !!mailer, push: true } };
}
