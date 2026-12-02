import { NoteApp, ValidationError, PermissionError } from './app';
import type { Entity, ID } from './types';
import type { BlobStore } from './assets';
import { sha256, stableStringify, uid } from './util';
import { createWorkspace } from './workspace';

export const SCHEMA_VERSION = 1;

export interface BackupPackage {
  manifest: {
    format: 'taki-one-note-backup';
    schemaVersion: number;
    workspaceId: ID;
    workspaceName: string;
    createdAt: number;
    createdBy: ID;
    counts: Record<string, number>;
    entitiesChecksum: string;
    blobs: { id: ID; mime: string; size: number; checksum: string }[];
  };
  entities: Entity[];
  blobs: Record<ID, string>; // base64
}

const b64 = (u: Uint8Array) => (typeof Buffer !== 'undefined' ? Buffer.from(u).toString('base64') : btoa(String.fromCharCode(...u)));
const unb64 = (s: string) => (typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(s, 'base64')) : Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

const SKIP_KINDS = new Set(['notification', 'conflict']);

export async function createBackup(app: NoteApp, blobs: BlobStore): Promise<BackupPackage> {
  if (!app.isAdmin) throw new PermissionError('Chỉ quản trị viên được sao lưu toàn workspace');
  const ws = app.workspace!;
  const entities = app.store.snapshot().filter((e) => (e.workspaceId === ws.id || e.id === ws.id) && !e.deletedAt && !SKIP_KINDS.has(e.kind)).map((e) => { const c: any = { ...e }; delete c.srev; return c as Entity; });
  const counts: Record<string, number> = {};
  for (const e of entities) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  const blobOut: Record<ID, string> = {};
  const blobMeta: BackupPackage['manifest']['blobs'] = [];
  for (const a of entities.filter((e) => e.kind === 'asset') as any[]) {
    const b = await blobs.get(a.id);
    if (!b) continue;
    blobOut[a.id] = b64(b.bytes);
    blobMeta.push({ id: a.id, mime: b.mime, size: b.bytes.length, checksum: await sha256(b.bytes) });
  }
  const pkg: BackupPackage = {
    manifest: { format: 'taki-one-note-backup', schemaVersion: SCHEMA_VERSION, workspaceId: ws.id, workspaceName: ws.name, createdAt: app.store.now(), createdBy: app.userId, counts, entitiesChecksum: await sha256(stableStringify(entities)), blobs: blobMeta },
    entities, blobs: blobOut,
  };
  app.audit('backup:create', ws.id, 'ok', `${entities.length} thực thể, ${blobMeta.length} tệp`);
  return pkg;
}

export async function verifyBackup(pkg: BackupPackage): Promise<{ ok: boolean; problems: string[]; summary: Record<string, number> }> {
  const problems: string[] = [];
  if (pkg?.manifest?.format !== 'taki-one-note-backup') return { ok: false, problems: ['Không phải gói sao lưu TAKI ONE NOTE'], summary: {} };
  if (pkg.manifest.schemaVersion > SCHEMA_VERSION) problems.push(`Gói dùng schema v${pkg.manifest.schemaVersion}, mới hơn bản ứng dụng (v${SCHEMA_VERSION})`);
  if ((await sha256(stableStringify(pkg.entities))) !== pkg.manifest.entitiesChecksum) problems.push('Checksum dữ liệu không khớp: gói bị sửa hoặc hỏng');
  for (const b of pkg.manifest.blobs) {
    const data = pkg.blobs[b.id];
    if (!data) { problems.push(`Thiếu tệp ${b.id}`); continue; }
    if ((await sha256(unb64(data))) !== b.checksum) problems.push(`Tệp ${b.id} hỏng (checksum)`);
  }
  return { ok: !problems.length, problems, summary: pkg.manifest.counts };
}

/**
 * Phục hồi vào workspace MỚI: đổi toàn bộ ID thực thể (tránh đụng dữ liệu đang có), giữ quan hệ nội bộ.
 * Người phục hồi trở thành chủ sở hữu; thành viên gốc được giữ lại nhưng ở trạng thái khóa để quản trị viên kích hoạt.
 */
export async function restoreBackup(app: NoteApp, blobs: BlobStore, pkg: BackupPackage, newName?: string) {
  const v = await verifyBackup(pkg);
  if (!v.ok) throw new ValidationError('Gói sao lưu không hợp lệ: ' + v.problems.join('; '));
  const idMap = new Map<string, string>();
  for (const e of pkg.entities) idMap.set(e.id, uid(e.kind.slice(0, 3)));
  const remap = (x: unknown): unknown => {
    if (typeof x === 'string') {
      if (idMap.has(x)) return idMap.get(x);
      return x.replace(/prop\("([^"]+)"\)/g, (m, id) => (idMap.has(id) ? `prop("${idMap.get(id)}")` : m)).replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (m, l, id) => (idMap.has(id) ? `[[${l}|${idMap.get(id)}]]` : m));
    }
    if (Array.isArray(x)) return x.map(remap);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [idMap.get(k) ?? k, remap(v)]));
    return x;
  };
  const store = app.store;
  const newWs = createWorkspace(store, { name: newName ?? pkg.manifest.workspaceName + ' (phục hồi)', mode: 'personal', userId: app.userId, userName: app.member?.name ?? 'Tôi' });
  const wsOld = pkg.manifest.workspaceId;
  store.tx('restore', () => {
    for (const e of pkg.entities) {
      if (e.kind === 'workspace') continue;
      if (e.kind === 'member' && (e as any).userId === app.userId) continue;
      const n: any = remap(e);
      n.workspaceId = newWs.id;
      if (e.kind === 'member') n.active = false;
      if (n.parentId === idMap.get(wsOld)) n.parentId = null;
      delete n.rev; delete n.createdAt; delete n.updatedAt;
      store.create(e.kind, newWs.id, { ...n, createdAt: e.createdAt });
    }
  });
  for (const b of pkg.manifest.blobs) {
    const bytes = unb64(pkg.blobs[b.id]);
    await blobs.put(idMap.get(b.id)!, bytes, b.mime);
  }
  new NoteApp(store, app.userId, newWs.id).audit('backup:restore', newWs.id, 'ok', `từ ${wsOld}`);
  return { workspaceId: newWs.id, idMap };
}
