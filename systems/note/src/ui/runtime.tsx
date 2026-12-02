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

export interface Runtime {
  store: Store;
  blobs: BlobStore & { url?(id: ID): Promise<string | undefined> };
  userId: ID;
  workspaceId: ID;
  app: NoteApp;
  index: SearchIndex;
  transport?: Transport;
  online: boolean;
}

type Toast = { id: number; text: string; kind?: 'ok' | 'error' | 'warn'; action?: { label: string; run: () => void } };

const Ctx = createContext<{ rt: Runtime; setUser(u: ID): void; setWorkspace(w: ID): void; toast(t: Omit<Toast, 'id'>): void; reset(): Promise<void> } | null>(null);

const LS = (k: string, v?: string) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* bộ nhớ trình duyệt bị chặn */ } return null; };

export async function bootRuntime(): Promise<Runtime> {
  let persistence; let blobs: any;
  try { persistence = new IdbPersistence(); blobs = new IdbBlobStore(); await persistence.load(); }
  catch { persistence = new MemoryPersistence(); blobs = new MemoryBlobStore(); }
  const store = new Store(persistence);
  const loaded = await store.load().catch(() => false);
  if (!loaded) { seedDemo(store); await store.whenSaved(); }
  const userId = LS('taki:user') ?? DEMO.owner;
  const workspaceId = LS('taki:ws') ?? DEMO.ws;
  const app = new NoteApp(store, userId, store.get(workspaceId, 'workspace') ? workspaceId : DEMO.ws);
  const url = LS('taki:syncUrl');
  return { store, blobs, userId, workspaceId: app.workspaceId, app, index: new SearchIndex(app), transport: url ? new HttpTransport(url, LS('taki:syncToken') ?? undefined) : undefined, online: navigator.onLine };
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
  const api = useMemo(() => ({
    rt,
    setUser(u: ID) { LS('taki:user', u); const app = new NoteApp(rt.store, u, rt.workspaceId); setRt({ ...rt, userId: u, app, index: new SearchIndex(app) }); },
    setWorkspace(w: ID) { LS('taki:ws', w); const app = new NoteApp(rt.store, rt.userId, w); setRt({ ...rt, workspaceId: w, app, index: new SearchIndex(app) }); location.hash = '#/home'; },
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
  useEffect(() => { let off = false; if (assetId && rt.blobs.url) rt.blobs.url(assetId).then((u) => !off && setUrl(u)); return () => { off = true; }; }, [assetId, rt]);
  return url;
}

export function useForce() { return useReducer((x: number) => x + 1, 0)[1]; }

export function initials(name = '') { return name.replace(/\(.*\)/, '').trim().split(/\s+/).slice(-2).map((w) => w[0]).join('').toUpperCase() || '?'; }
