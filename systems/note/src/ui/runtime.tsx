import React, { createContext, useContext, useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { Store, MemoryPersistence } from '../core/store';
import { NoteApp } from '../core/app';
import { seedDemo, DEMO } from '../core/seed';
import { SearchIndex } from '../core/search';
import { IdbBlobStore, IdbPersistence } from './idb';
import { MemoryBlobStore } from '../core/assets';
import type { BlobStore } from '../core/assets';
import { HttpTransport, LocalTransport, SyncServer, applySyncBatch, type Transport } from '../core/sync';
import type { ID } from '../core/types';
import { MemoryBlobServer, HttpBlobTransport, syncBlobs, type BlobTransport } from '../core/blobsync';
import { CoEditHub } from '../core/coedit';
import { runReminders } from '../core/tasks';
import { PresenceHub, broadcastChannel, sseChannel, type PresenceChannel } from '../core/presence';

export interface Runtime {
  store: Store;
  blobs: BlobStore & { url?(id: ID, version?: string): Promise<string | undefined>; forget?(id: ID): void };
  userId: ID;
  workspaceId: ID;
  app: NoteApp;
  index: SearchIndex;
  transport?: Transport;
  online: boolean;
  presence: PresenceHub;
  /** Lớp lưu trên máy (để bật/tắt mã hóa). */
  persistence?: { rekey?(k: CryptoKey | undefined): Promise<void>; key?: CryptoKey };
}

const SESSION = Math.random().toString(36).slice(2);
function makePresence(store: Store, userId: ID, workspaceId: ID) {
  const m = store.list('member', (x) => x.userId === userId)[0];
  const url = LS('taki:syncUrl');
  const chans = [broadcastChannel(), url ? sseChannel(url, workspaceId, LS('taki:syncToken') ?? undefined) : null].filter(Boolean) as PresenceChannel[];
  const hub = new PresenceHub(chans, { sessionId: SESSION, userId, name: (m?.name ?? userId).replace(' (demo)', ''), workspaceId });
  hub.coedit = new CoEditHub(SESSION, (e) => hub.sendEdit(e));
  hub.onEdit((e) => hub.coedit!.receive(e));
  return hub;
}

type Toast = { id: number; text: string; kind?: 'ok' | 'error' | 'warn'; action?: { label: string; run: () => void } };

const Ctx = createContext<{ rt: Runtime; setUser(u: ID): void; setWorkspace(w: ID): void; toast(t: Omit<Toast, 'id'>): void; reset(): Promise<void> } | null>(null);

const LS = (k: string, v?: string) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* bộ nhớ trình duyệt bị chặn */ } return null; };

export async function bootRuntime(key?: CryptoKey): Promise<Runtime> {
  let persistence: any; let blobs: any;
  try { persistence = new IdbPersistence(key); blobs = new IdbBlobStore(key); await persistence.load(); }
  catch (e: any) {
    if (/mã hóa/.test(String(e?.message))) throw e; // không bao giờ âm thầm thay dữ liệu mã hóa bằng bản demo
    persistence = new MemoryPersistence(); blobs = new MemoryBlobStore();
  }
  const store = new Store(persistence);
  const loaded = await store.load().catch(() => false);
  if (!loaded) { seedDemo(store); await store.whenSaved(); }
  let userId = LS('taki:user') ?? DEMO.owner;
  let workspaceId = LS('taki:ws') ?? DEMO.ws;
  // Đăng nhập một lần qua TAKI ONE: dịch vụ đã cấp cookie phiên NOTE → nhận đúng người dùng
  const surl = LS('taki:syncUrl') ?? (document.documentElement.dataset.takiEmbed === '1' ? `${location.protocol}//${location.hostname}:3961` : null);
  if (surl) {
    const me = await fetch(surl + '/api/taki/v1/me', { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (me?.data?.userId && store.list('member', (m) => m.userId === me.data.userId && m.workspaceId === me.data.workspaceId).length) { userId = me.data.userId; workspaceId = me.data.workspaceId; LS('taki:user', userId); LS('taki:ws', workspaceId); }
  }
  const app = new NoteApp(store, userId, store.get(workspaceId, 'workspace') ? workspaceId : DEMO.ws);
  const url = LS('taki:syncUrl');
  return { store, blobs, userId, workspaceId: app.workspaceId, app, index: new SearchIndex(app), transport: url ? new HttpTransport(url, LS('taki:syncToken') ?? undefined) : undefined, online: navigator.onLine, presence: makePresence(store, userId, app.workspaceId), persistence };
}

/** Máy chủ đồng bộ chạy cùng tab (chế độ demo đội nhóm khi chưa cấu hình dịch vụ). */
export const demoServer = new SyncServer();
export const demoBlobServer = new MemoryBlobServer();
export function blobTransport(): BlobTransport { const url = LS('taki:syncUrl'); return url ? new HttpBlobTransport(url, LS('taki:syncToken') ?? undefined) : demoBlobServer; }

export function RuntimeProvider({ initial, children }: { initial: Runtime; children: React.ReactNode }) {
  const [rt, setRt] = useState(initial);
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => {
    const on = () => setRt((r) => ({ ...r, online: navigator.onLine }));
    window.addEventListener('online', on); window.addEventListener('offline', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);
  // Đồng bộ nền khi có kết nối và workspace đội nhóm
  useEffect(() => {
    const t = setInterval(async () => {
      const ws = rt.store.get(rt.workspaceId, 'workspace');
      if (!ws || ws.mode !== 'team' || !navigator.onLine) return;
      const tr = rt.transport ?? new LocalTransport(demoServer);
      const r = await applySyncBatch(rt.store, tr, rt.workspaceId).catch(() => null);
      if (r?.ok) await syncBlobs(rt.store, rt.blobs, blobTransport(), rt.workspaceId).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [rt]);
  useEffect(() => {
    const hb = setInterval(() => { rt.presence.heartbeat(); rt.presence.coedit?.ping(); }, 5000);
    // Nhắc việc chạy nền mỗi phút (idempotent theo khóa nhắc); thông báo mới → thông báo hệ điều hành khi tab ở nền
    const seen = new Set(rt.store.list('notification', (n) => n.userId === rt.userId).map((n) => n.id));
    const rem = setInterval(() => {
      try { runReminders(rt.app); } catch { /* không có quyền/không thành viên */ }
      for (const n of rt.store.list('notification', (n) => n.userId === rt.userId && !n.read && n.workspaceId === rt.workspaceId)) {
        if (seen.has(n.id)) continue; seen.add(n.id);
        if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') { try { const x = new Notification('TAKI ONE NOTE', { body: n.text, tag: n.dedupeKey }); x.onclick = () => { window.focus(); if (n.targetId) location.hash = '#/item/' + n.targetId; }; } catch { /* */ } }
      }
    }, 60_000);
    const bye = () => rt.presence.leave();
    window.addEventListener('pagehide', bye);
    return () => { clearInterval(hb); clearInterval(rem); window.removeEventListener('pagehide', bye); };
  }, [rt.presence]);
  const api = useMemo(() => ({
    rt,
    setUser(u: ID) { LS('taki:user', u); rt.presence.close(); const app = new NoteApp(rt.store, u, rt.workspaceId); setRt({ ...rt, userId: u, app, index: new SearchIndex(app), presence: makePresence(rt.store, u, rt.workspaceId) }); },
    setWorkspace(w: ID) { LS('taki:ws', w); rt.presence.close(); const app = new NoteApp(rt.store, rt.userId, w); setRt({ ...rt, workspaceId: w, app, index: new SearchIndex(app), presence: makePresence(rt.store, rt.userId, w) }); location.hash = '#/home'; },
    toast(t: Omit<Toast, 'id'>) { const id = Date.now() + Math.random(); setToasts((x) => [...x, { ...t, id }]); setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), t.action ? 9000 : 4500); },
    async reset() { await rt.store.persistence.clear?.(); LS('taki:user', DEMO.owner); LS('taki:ws', DEMO.ws); location.hash = '#/home'; location.reload(); },
  }), [rt]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={'toast ' + (t.kind ?? '')}>
            <span>{t.text}</span>
            {t.action && <button className="btn soft" onClick={() => { t.action!.run(); setToasts((x) => x.filter((y) => y.id !== t.id)); }}>{t.action.label}</button>}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

/** Danh sách người khác đang ở cùng mục, cập nhật thời gian thực. */
export function usePeers(itemId?: ID) {
  const c = useContext(Ctx)!;
  const hub = c.rt.presence;
  useSyncExternalStore((cb) => hub.subscribe(cb), () => hub.peers.size + ':' + [...hub.peers.values()].map((p) => p.at).join(','));
  return itemId ? hub.on(itemId) : [];
}

export function useRt() {
  const c = useContext(Ctx)!;
  useSyncExternalStore((cb) => c.rt.store.subscribe(cb), () => c.rt.store.version);
  return c;
}

/** Chạy lệnh nghiệp vụ, báo lỗi rõ ràng. */
export function useCmd() {
  const { toast } = useRt();
  return function run<T>(fn: () => T, ok?: string): T | undefined {
    try { const r = fn(); if (ok) toast({ text: ok, kind: 'ok' }); return r; }
    catch (e: any) { toast({ text: e?.message ?? String(e), kind: 'error' }); return undefined; }
  };
}

// ---------- Router (hash) ----------
export function useRoute() {
  const [hash, setHash] = useState(location.hash || '#/home');
  useEffect(() => { const f = () => setHash(location.hash || '#/home'); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  const [path, qs] = hash.slice(1).split('?');
  const parts = path.split('/').filter(Boolean);
  return { parts, query: new URLSearchParams(qs ?? ''), hash };
}
export const go = (h: string) => { location.hash = h; };
export const itemHref = (id: ID, anchor?: string) => `#/item/${id}${anchor ? '?' + anchor : ''}`;

export function useAssetUrl(assetId?: ID) {
  const { rt } = useRt();
  const [url, setUrl] = useState<string>();
  const sum = assetId ? rt.store.get(assetId, 'asset')?.checksum : undefined;
  useEffect(() => { let off = false; if (assetId && rt.blobs.url) rt.blobs.url(assetId, sum).then((u) => !off && setUrl(u)); return () => { off = true; }; }, [assetId, sum, rt]);
  return url;
}

export function useForce() { return useReducer((x: number) => x + 1, 0)[1]; }

export function initials(name = '') { return name.replace(/\(.*\)/, '').trim().split(/\s+/).slice(-2).map((w) => w[0]).join('').toUpperCase() || '?'; }
