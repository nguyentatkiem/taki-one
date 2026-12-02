// Hiện diện thời gian thực: ai đang xem/sửa, con trỏ trên canvas, chế độ theo người trình bày.
// Kênh có thể là BroadcastChannel (nhiều tab cùng máy) hoặc SSE của dịch vụ đồng bộ (nhiều thiết bị).
import type { ID } from './types';
import type { CoEditMsg, CoEditHub } from './coedit';

export interface PresenceMsg {
  sessionId: string; // mỗi tab/thiết bị một phiên
  userId: ID;
  name: string;
  color: string;
  workspaceId: ID;
  itemId?: ID;
  blockId?: ID;
  cursor?: { x: number; y: number };
  presenting?: { itemId: ID; step: number; view?: { x: number; y: number; z: number } };
  at: number;
  leave?: boolean;
  /** Tin cùng sửa (không lưu vào danh sách hiện diện). */
  coedit?: CoEditMsg;
}

export interface PresenceChannel { send(m: PresenceMsg): void; onMessage(cb: (m: PresenceMsg) => void): () => void; close(): void }

const COLORS = ['#e4572e', '#17bebb', '#ffc914', '#76b041', '#8064c0', '#2155d9', '#d62f7c'];
export const colorFor = (id: string) => COLORS[[...id].reduce((s, c) => s + c.charCodeAt(0), 0) % COLORS.length];

export class PresenceHub {
  peers = new Map<string, PresenceMsg>();
  private listeners = new Set<() => void>();
  private offs: (() => void)[] = [];
  me: PresenceMsg;
  /** Cùng sửa từng ký tự (gắn khi khởi tạo runtime). */
  coedit?: CoEditHub;
  ttl = 15000;
  now: () => number = () => Date.now();
  constructor(private channels: PresenceChannel[], me: Omit<PresenceMsg, 'at' | 'color'> & { color?: string }) {
    this.me = { ...me, color: me.color ?? colorFor(me.userId), at: 0 };
    for (const c of channels) this.offs.push(c.onMessage((m) => this.receive(m)));
  }
  private editListeners = new Set<(m: CoEditMsg) => void>();
  receive(m: PresenceMsg) {
    if (m.sessionId === this.me.sessionId || m.workspaceId !== this.me.workspaceId) return;
    if (m.coedit) { for (const l of this.editListeners) l(m.coedit); return; }
    if (m.leave) this.peers.delete(m.sessionId); else this.peers.set(m.sessionId, m);
    this.emit();
  }
  update(patch: Partial<PresenceMsg>) {
    this.me = { ...this.me, ...patch, at: this.now() };
    for (const c of this.channels) c.send(this.me);
  }
  heartbeat() { this.update({}); this.prune(); }
  prune() { const t = this.now(); let ch = false; for (const [k, p] of this.peers) if (t - p.at > this.ttl) { this.peers.delete(k); ch = true; } if (ch) this.emit(); }
  /** Người khác đang ở cùng mục (không tính phiên của mình). */
  on(itemId: ID) { return [...this.peers.values()].filter((p) => p.itemId === itemId && this.now() - p.at <= this.ttl); }
  presenters(itemId?: ID) { return [...this.peers.values()].filter((p) => p.presenting && (!itemId || p.presenting.itemId === itemId)); }
  /** Gửi tin cùng sửa qua cùng các kênh. */
  sendEdit(e: CoEditMsg) { for (const c of this.channels) c.send({ ...this.me, at: this.now(), coedit: e }); }
  onEdit(cb: (m: CoEditMsg) => void) { this.editListeners.add(cb); return () => this.editListeners.delete(cb); }
  subscribe(cb: () => void) { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  private emit() { for (const l of this.listeners) l(); }
  leave() { for (const c of this.channels) c.send({ ...this.me, leave: true, at: this.now() }); }
  close() { this.leave(); this.offs.forEach((o) => o()); this.channels.forEach((c) => c.close()); }
}

/** Kênh trong bộ nhớ (kiểm thử): mọi hub cùng bus nhận tin của nhau. */
export class MemoryBus { subs = new Set<(m: PresenceMsg) => void>(); channel(): PresenceChannel { const self = this; let cb: ((m: PresenceMsg) => void) | null = null; return { send(m) { for (const s of self.subs) if (s !== cb) s(structuredClone(m)); }, onMessage(f) { cb = f; self.subs.add(f); return () => self.subs.delete(f); }, close() { if (cb) self.subs.delete(cb); } }; } }

export function broadcastChannel(name = 'taki-presence'): PresenceChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  const bc = new BroadcastChannel(name);
  return { send: (m) => bc.postMessage(m), onMessage: (cb) => { const f = (e: MessageEvent) => cb(e.data); bc.addEventListener('message', f); return () => bc.removeEventListener('message', f); }, close: () => bc.close() };
}

/** Kênh SSE qua dịch vụ đồng bộ: POST /api/presence, GET /api/presence/stream. */
export function sseChannel(baseUrl: string, workspaceId: ID, token?: string): PresenceChannel | null {
  if (typeof EventSource === 'undefined') return null;
  const q = new URLSearchParams({ workspaceId, ...(token ? { token } : {}) });
  const es = new EventSource(`${baseUrl}/api/presence/stream?${q}`);
  let last = 0;
  return {
    send: (m) => { const t = Date.now(); if (!m.leave && !m.cursor && !m.coedit && t - last < 1000 && !m.presenting) return; if (!m.coedit) last = t; fetch(`${baseUrl}/api/presence`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(m), keepalive: true }).catch(() => {}); },
    onMessage: (cb) => { const f = (e: MessageEvent) => { try { cb(JSON.parse(e.data)); } catch { /* */ } }; es.addEventListener('message', f); return () => es.removeEventListener('message', f); },
    close: () => es.close(),
  };
}
