import React, { useEffect, useState } from 'react';
import { useRt, useCmd, go, itemHref, initials, demoServer, blobTransport } from '../runtime';
import { syncBlobs, retryUpload } from '../../core/blobsync';
import { Topbar, Icon, ICON, TYPE_LABEL, crumbsFor, roleLabel } from '../App';
import * as W from '../../core/workspace';
import { assetUsages, replaceAssetFile, assetVersions, restoreAssetVersion, readAssetVersionBytes } from '../../core/assets';
import { importPdf } from '../../core/pdfimport';
import { schemaConflictInfo, resolveSchemaConflict } from '../../core/database';
import { createVault, openVault } from '../../core/vault';
import { newTotpSecret, otpauthUri, verifyTotp } from '../../core/totp';
import { pdfExtractor } from '../pdfjs';
import { applySyncBatch, LocalTransport, HttpTransport, resolveConflict, syncState, SYNC_LABEL } from '../../core/sync';
import { createBackup, verifyBackup, restoreBackup, type BackupPackage } from '../../core/backup';
import { importFile, exportWorkspaceMarkdown, FORMAT_MATRIX, importDocx, importZipPackage, exportWorkspaceZip } from '../../core/io';
import { handleEvent } from '../../core/automation';
import { approvalsFor, overdueReviews } from '../../core/approvals';
import { effectiveRole } from '../../core/permissions';
import { uid, sha256 } from '../../core/util';
import type { Item, Role, Rule } from '../../core/types';
import { Thumb, AnnotateModal, hotkeyOf } from './Capture';
import { buildPublicHtml } from '../../core/publish';
import { t } from '../i18n';
import { hashPin, verifyPin, type LockConfig } from '../../core/applock';
import { OcrPanel } from './Page';

const Page = ({ title, sub, crumbs, children, actions }: { title: string; sub?: string; crumbs?: any[]; children: React.ReactNode; actions?: React.ReactNode }) => {
  const { rt } = useRt();
  return (<><Topbar crumbs={crumbs ?? [{ label: rt.app.workspace?.name ?? '' }, { label: title }]} />
    <main className="main tinted" id="main-content"><div className="body scroll">
      <div className="heading"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{actions && <div className="row wrap">{actions}</div>}</div>
      {children}
    </div></main></>);
};
const dl = (name: string, text: string, mime = 'application/json') => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name; a.click(); };
const fmtSize = (n: number) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1024).toFixed(1) + ' KB');

/** D55 — Thùng rác. */
export function TrashView() {
  const { rt } = useRt();
  const run = useCmd();
  const items = W.trashList(rt.app);
  const [target, setTarget] = useState<Record<string, string>>({});
  const containers = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && ['space', 'project', 'folder'].includes(i.itemType));
  return (
    <Page title="Thùng rác" sub="Xóa mục khác với gỡ tham chiếu: gỡ thẻ sống chỉ bỏ nơi hiển thị, nguồn vẫn còn. Khôi phục về chỗ cũ nếu còn, hoặc chọn đích mới.">
      <div className="card list">
        {items.map((i) => {
          const from = i.trashedFrom ? rt.store.get(i.trashedFrom, 'item') : undefined;
          return (
            <div key={i.id} className="listrow">
              <span className="symbol"><Icon c={ICON[i.itemType]} /></span>
              <div className="listcopy"><strong>{i.title}</strong><small>{TYPE_LABEL[i.itemType]} · xóa {new Date(i.trashedAt!).toLocaleString('vi-VN')} · từ {from ? from.title : i.trashedFrom ? '(chỗ cũ không còn)' : 'gốc'}</small></div>
              {!from && i.trashedFrom && <select className="field" value={target[i.id] ?? ''} onChange={(e) => setTarget({ ...target, [i.id]: e.target.value })}><option value="">Khôi phục về gốc</option>{containers.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>}
              <button className="btn" onClick={() => run(() => W.restoreItem(rt.app, i.id, target[i.id] !== undefined ? target[i.id] || null : undefined), 'Đã khôi phục')}>Khôi phục</button>
              <button className="btn danger" onClick={() => confirm(`Xóa vĩnh viễn "${i.title}"? Không thể hoàn tác.`) && run(() => W.purgeItem(rt.app, i.id), 'Đã xóa vĩnh viễn')}>Xóa vĩnh viễn</button>
            </div>
          );
        })}
        {!items.length && <div className="centerstate"><p>Thùng rác trống.</p></div>}
      </div>
    </Page>
  );
}

/** D23 — Kho tệp, D16 trình xem, D22 OCR, D24 duyệt ảnh đã che. */
export function FilesView() {
  const { rt } = useRt();
  const assets = rt.store.list('asset', (a) => a.workspaceId === rt.workspaceId).filter((a) => !a.ownerItemId || rt.app.role(a.ownerItemId) !== 'none' || a.createdBy === rt.userId);
  const [sel, setSel] = useState<string | null>(null);
  const [annot, setAnnot] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const a = sel ? rt.store.get(sel, 'asset') : undefined;
  const shown = assets.filter((x) => !q || x.name.toLowerCase().includes(q.toLowerCase()));
  const total = assets.reduce((s, x) => s + x.size, 0);
  return (
    <Page title="Tệp đính kèm" sub={`${assets.length} tệp · ${fmtSize(total)} · ảnh gốc và bản đã che có quyền riêng`}>
      <div className={a ? 'cols' : ''}>
        <div className="stack">
          <input className="field" placeholder="Lọc theo tên" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="tablewrap"><table><thead><tr><th>Tên</th><th>Loại</th><th>Kích thước</th><th>Trạng thái</th><th>OCR</th><th>Nơi dùng</th></tr></thead><tbody>
            {shown.map((x) => <tr key={x.id} className={sel === x.id ? 'selected' : ''} onClick={() => setSel(x.id)} style={{ cursor: 'pointer' }}><td>{x.redacted ? '🛡 ' : ''}{x.name}</td><td>{x.mime}</td><td>{fmtSize(x.size)}</td><td>{({ local: 'Trên máy', pending: 'Chờ tải', uploaded: 'Đã tải lên', failed: 'Lỗi' } as any)[x.uploadState]}</td><td>{({ none: '—', queued: 'Chờ', processing: 'Đang xử lý', done: 'Xong', failed: 'Lỗi' } as any)[x.ocrStatus]}</td><td>{assetUsages(rt.app, x.id).length || (x.ownerItemId ? 0 : 'Inbox')}</td></tr>)}
          </tbody></table></div>
        </div>
        {a && (
          <div className="card stack">
            <div className="row spread"><h2 className="ellipsis">{a.name}</h2><button className="btn ghost square" aria-label="Đóng" onClick={() => setSel(null)}>✕</button></div>
            {a.mime.startsWith('image/') && <Thumb id={a.id} big />}
            <small>{a.mime} · {fmtSize(a.size)} · {a.width ?? '?'}×{a.height ?? '?'} · SHA-256 {a.checksum.slice(0, 12)}…</small>
            {a.redacted && <div className="hint ok">Bản đã che: raster gộp lớp, không mang ảnh gốc hay metadata. Có thể chia sẻ.</div>}
            <h3>Đang dùng ở</h3>
            {assetUsages(rt.app, a.id).map((u, i) => <a key={i} className="listrow" href={itemHref(u.itemId)}>{u.where}: {u.title}</a>)}
            {a.mime.startsWith('image/') && <><button className="btn" onClick={() => setAnnot(a.id)}>✎ Chú thích / che thông tin</button><OcrPanel assetId={a.id} /></>}
            <AssetVersions assetId={a.id} />
          </div>
        )}
      </div>
      {annot && <AnnotateModal assetId={annot} onClose={() => setAnnot(null)} />}
    </Page>
  );
}

/** F05 — Phiên bản tệp: thay tệp giữ bản cũ, xem/tải/khôi phục. */
function AssetVersions({ assetId }: { assetId: string }) {
  const { rt, toast } = useRt();
  const a = rt.store.get(assetId, 'asset')!;
  const canEdit = !a.redacted && (a.ownerItemId ? ['edit', 'share', 'manage'].includes(rt.app.role(a.ownerItemId)) : a.createdBy === rt.userId);
  const vs = assetVersions(rt.app, assetId);
  const download = async (n: number) => {
    const r = await readAssetVersionBytes(rt.app, rt.blobs, assetId, n);
    if (r.state !== 'ok') return toast({ text: r.state === 'missing' ? 'Phiên bản chưa tải về máy — hãy đồng bộ' : 'Phiên bản bị hỏng (sai checksum)', kind: 'error' });
    const u = URL.createObjectURL(new Blob([r.bytes], { type: r.mime })); const el = document.createElement('a'); el.href = u; el.download = r.version.name; el.click(); setTimeout(() => URL.revokeObjectURL(u), 1000);
  };
  return (
    <div className="stack" data-testid="asset-versions">
      <div className="row spread"><h3>Phiên bản · bản {a.version ?? 1}</h3>
        {canEdit && <label className="btn" style={{ cursor: 'pointer' }}>⇪ Thay tệp…<input type="file" hidden data-testid="replace-file" onChange={async (e) => {
          const f = e.target.files?.[0]; if (!f) return;
          try {
            let dims: { width?: number; height?: number } = {};
            if (f.type.startsWith('image/')) { const bm = await createImageBitmap(f).catch(() => undefined); if (bm) dims = { width: bm.width, height: bm.height }; }
            await replaceAssetFile(rt.app, rt.blobs, assetId, { bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type, name: f.name, ...dims });
            rt.blobs.forget?.(assetId);
            toast({ text: 'Đã thay tệp — bản cũ giữ trong lịch sử', kind: 'ok' });
          } catch (er: any) { toast({ text: er.message, kind: 'error' }); }
          e.target.value = '';
        }} /></label>}
      </div>
      {!vs.length && <small>Chưa có phiên bản cũ. Thay tệp sẽ giữ bản hiện tại trong lịch sử (tối đa 20 bản).</small>}
      {vs.map((v) => <div key={v.n} className="listrow"><div className="listcopy"><strong>Bản {v.n} · {v.name}</strong><small>{fmtSize(v.size)} · {new Date(v.at).toLocaleString('vi-VN')} · {rt.store.list('member', (m) => m.userId === v.by)[0]?.name ?? v.by}{v.note ? ' · ' + v.note : ''}{v.uploaded ? '' : ' · chưa tải lên'}</small></div>
        <button className="btn ghost" onClick={() => download(v.n)}>Tải</button>
        {canEdit && <button className="btn" onClick={async () => { try { await restoreAssetVersion(rt.app, rt.blobs, assetId, v.n); rt.blobs.forget?.(assetId); toast({ text: `Đã khôi phục bản ${v.n} thành bản mới`, kind: 'ok' }); } catch (er: any) { toast({ text: er.message, kind: 'error' }); } }}>Khôi phục</button>}
      </div>)}
    </div>
  );
}

/** D59 — Cài đặt cá nhân & tiếp cận; D18 — cài đặt chụp & quyền. */
export function SettingsView() {
  const { rt, reset, toast } = useRt();
  const run = useCmd();
  const prefs: any = rt.store.meta['prefs:' + rt.userId] ?? {};
  const [desk, setDesk] = useState<null | { platform: string; dataDir: string; hotkey: string; session: string | null }>(null);
  useEffect(() => { window.takiDesktop?.info().then(setDesk); }, []);
  const set = (p: any) => { rt.store.meta['prefs:' + rt.userId] = { ...prefs, ...p }; rt.store.flush(); };
  const ws = rt.app.workspace!;
  const [hk, setHk] = useState(hotkeyOf(prefs));
  const conflicts = /cmd\+shift\+[345]|ctrl\+shift\+esc|ctrl\+alt\+del/i.test(hk.replace('Ctrl', navigator.platform.includes('Mac') ? 'Cmd' : 'Ctrl')) ? 'Trùng phím chụp màn hình của macOS hoặc phím hệ thống' : '';
  return (
    <Page title="Cài đặt" sub="Cài đặt cá nhân lưu theo thiết bị; cài đặt workspace áp dụng cho mọi thành viên.">
      <div className="grid g2">
        <div className="card stack"><h2>Giao diện và tiếp cận</h2>
          <label className="row">{t('Ngôn ngữ')} <select className="field" value={prefs.lang ?? 'vi'} onChange={(e) => set({ lang: e.target.value })}><option value="vi">Tiếng Việt</option><option value="en">English (khung giao diện)</option></select></label>
          <label className="row">Chủ đề <select className="field" value={prefs.theme ?? 'system'} onChange={(e) => set({ theme: e.target.value })}><option value="system">Theo hệ thống</option><option value="light">Sáng</option><option value="dark">Tối</option></select></label>
          <label className="row">Cỡ chữ <input type="range" min={12} max={20} value={prefs.fontSize ?? 14} onChange={(e) => set({ fontSize: +e.target.value })} /> {prefs.fontSize ?? 14}px</label>
          <label className="row">Mật độ <select className="field" value={prefs.density ?? 'comfortable'} onChange={(e) => set({ density: e.target.value })}><option value="comfortable">Thoáng</option><option value="compact">Gọn</option></select></label>
          <label className="row"><input type="checkbox" checked={!!prefs.reduceMotion} onChange={(e) => set({ reduceMotion: e.target.checked })} />Giảm chuyển động</label>
          <label className="row">Múi giờ <select className="field" value={prefs.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone} onChange={(e) => set({ tz: e.target.value })}>{['Asia/Ho_Chi_Minh', 'Asia/Bangkok', 'Asia/Singapore', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'UTC'].map((z) => <option key={z}>{z}</option>)}</select></label>
          <label className="row">Định dạng ngày <select className="field" value={prefs.dateFmt ?? 'dd/mm/yyyy'} onChange={(e) => set({ dateFmt: e.target.value })}><option>dd/mm/yyyy</option><option>yyyy-mm-dd</option></select></label>
          <h3>Phím tắt chính</h3>
          <small>Ctrl/⌘+K menu lệnh · {hotkeyOf(prefs)} chụp · Ctrl/⌘+F tìm trong trang · Alt+↑/↓ di chuyển khối · Tab/Enter thêm node · Ctrl/⌘+Z hoàn tác</small>
        </div>
        <div className="card stack"><h2>Chụp màn hình và quyền</h2>
          <label className="row">Phím tắt chụp <input className={'field ' + (conflicts ? 'invalid' : '')} value={hk} onChange={(e) => setHk(e.target.value)} onKeyDown={(e) => { if (e.key.length === 1 || /^F\d+$/.test(e.key)) { e.preventDefault(); setHk([e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.shiftKey ? 'Shift' : '', e.altKey ? 'Alt' : '', e.key.toUpperCase()].filter(Boolean).join('+')); } }} /><button className="btn" disabled={!!conflicts} onClick={async () => { if (window.takiDesktop) { const r = await window.takiDesktop.setHotkey(hk); if (!r.ok) { toast({ text: `${r.accelerator} đang bị ứng dụng khác giữ — chọn tổ hợp khác`, kind: 'error' }); return; } } set({ captureHotkey: hk }); toast({ text: 'Đã lưu phím tắt chụp', kind: 'ok' }); }}>Lưu</button></label>
          {conflicts && <div className="hint warn">{conflicts}. Chọn tổ hợp khác.</div>}
          <div className="tablewrap"><table><thead><tr><th>Nền tảng</th><th>Vùng</th><th>Cửa sổ</th><th>Toàn màn hình</th><th>Hẹn giờ</th><th>Chụp cuộn</th><th>Phím toàn cục</th></tr></thead><tbody>
            <tr><td>Web (bản này)</td><td>✓ qua chọn nguồn</td><td>✓</td><td>✓</td><td>✓</td><td>✓ chọn vùng rồi cuộn</td><td>✗ chỉ khi tab đang mở</td></tr>
            <tr><td>Desktop (Electron){desk ? ' — đang dùng' : ''}</td><td>✓</td><td>✓ danh sách cửa sổ</td><td>✓ nhiều màn hình, theo DPI</td><td>✓</td><td>✓ chọn vùng rồi cuộn</td><td>✓ toàn cục, báo xung đột</td></tr>
            <tr><td>Mobile</td><td colSpan={6}>Camera scan qua trình duyệt di động (chọn ảnh/camera)</td></tr>
          </tbody></table></div>
          <small className="muted">Trình duyệt sẽ hỏi quyền ghi màn hình khi bạn chụp lần đầu. Từ chối → có hướng dẫn và phương án dán ảnh.</small>
          {rt.app.isAdmin && <><h2>Workspace</h2>
            <label className="row"><input type="checkbox" checked={ws.aiEnabled} onChange={(e) => run(() => rt.store.patch(ws.id, { aiEnabled: e.target.checked } as any))} />Bật AI trong workspace</label>
            <label className="row">Nơi xử lý AI <select className="field" value={ws.aiProvider} onChange={(e) => run(() => rt.store.patch(ws.id, { aiProvider: e.target.value } as any))}><option value="local">Mô hình local (offline)</option><option value="service">Claude qua dịch vụ đồng bộ (máy chủ cần ANTHROPIC_API_KEY)</option></select></label>
            <label className="row">Chế độ <select className="field" value={ws.mode} onChange={(e) => run(() => rt.store.patch(ws.id, { mode: e.target.value } as any))}><option value="personal">Cá nhân (local-only)</option><option value="team">Đội nhóm (đồng bộ)</option></select></label>
            <label className="row">Chu kỳ rà soát mặc định <input type="number" className="field" style={{ width: 80 }} value={ws.settings.reviewDays} onChange={(e) => run(() => rt.store.patch(ws.id, { settings: { ...ws.settings, reviewDays: +e.target.value } } as any))} /> ngày</label></>}
          <NotifySettings />
          <AppLockSettings />
          <h2>Dữ liệu trên máy</h2>
          {desk && <div className="stack"><small>Thư mục dữ liệu (desktop, {desk.platform}{desk.session ? ' · ' + desk.session : ''}): <code>{desk.dataDir}</code></small>
            <button className="btn" onClick={async () => { const r = await window.takiDesktop!.chooseDataDir(); if (r.error) toast({ text: r.error, kind: 'error' }); else if (r.ok && confirm('Đã chọn ' + r.dataDir + '. Khởi động lại để dùng thư mục mới? Dữ liệu cũ vẫn ở chỗ cũ.')) window.takiDesktop!.relaunch(); }}>Đổi thư mục dữ liệu…</button></div>}
          <small>Lưu trong IndexedDB của trình duyệt (thực thể + hàng đợi đồng bộ trong cùng giao dịch).</small>
          <button className="btn danger" onClick={() => confirm('Xóa toàn bộ dữ liệu trên máy và nạp lại workspace demo?') && reset()}>Đặt lại dữ liệu demo</button>
        </div>
      </div>
    </Page>
  );
}

/** F10 — Thông báo ngoài ứng dụng: email (SMTP của dịch vụ đồng bộ), đẩy (Web Push), thông báo hệ điều hành khi ứng dụng đang mở. */
function NotifySettings() {
  const { rt, toast } = useRt();
  const me = rt.store.list('member', (m) => m.userId === rt.userId && m.workspaceId === rt.workspaceId)[0];
  const pref = me?.notify ?? {};
  const types = pref.types ?? ['mention', 'assign', 'approval', 'due'];
  const url = (() => { try { return localStorage.getItem('taki:syncUrl'); } catch { return null; } })();
  const tok = (() => { try { return localStorage.getItem('taki:syncToken'); } catch { return null; } })();
  const [svc, setSvc] = useState<{ publicKey: string; email: boolean } | null>(null);
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const [osPerm, setOsPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'denied');
  useEffect(() => {
    if (url) fetch(url + '/api/push/key').then((r) => r.json()).then(setSvc).catch(() => setSvc(null));
    navigator.serviceWorker?.getRegistration('/').then((r) => r?.pushManager.getSubscription()).then((s) => setPushOn(!!s)).catch(() => setPushOn(false));
  }, [url]);
  const setPref = (p: Partial<NonNullable<typeof pref>>) => { if (me) { rt.store.patch<'member'>(me.id, { notify: { ...pref, ...p } }); } };
  const b64 = (s: string) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
  const enablePush = async () => {
    try {
      if (!url || !svc) throw new Error('Cần cấu hình dịch vụ đồng bộ (Đồng bộ → URL dịch vụ) để nhận thông báo đẩy');
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Trình duyệt này không hỗ trợ thông báo đẩy');
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Bạn đã từ chối quyền thông báo — bật lại trong cài đặt trang web của trình duyệt');
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(svc.publicKey) });
      const r = await fetch(url + '/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify({ userId: rt.userId, subscription: sub.toJSON() }) });
      if (!r.ok) throw new Error('Dịch vụ từ chối đăng ký (' + r.status + ')');
      setPushOn(true); setPref({ push: true }); toast({ text: 'Đã bật thông báo đẩy trên thiết bị này', kind: 'ok' });
    } catch (e: any) { toast({ text: e.message, kind: 'error' }); }
  };
  const disablePush = async () => {
    const reg = await navigator.serviceWorker?.getRegistration('/'); const sub = await reg?.pushManager.getSubscription();
    if (sub && url) await fetch(url + '/api/push/subscribe', { method: 'DELETE', headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify({ userId: rt.userId, subscription: { endpoint: sub.endpoint } }) }).catch(() => {});
    await sub?.unsubscribe(); setPushOn(false);
  };
  const LABEL: Record<string, string> = { mention: 'Nhắc tên', assign: 'Giao việc', approval: 'Duyệt tài liệu', due: 'Nhắc việc / đến hạn', reply: 'Trả lời bình luận' };
  return (
    <div className="stack" data-testid="notify-settings">
      <h2>Thông báo</h2>
      <small className="muted">{url ? (svc ? `Dịch vụ: ${svc.email ? 'có gửi email' : 'chưa cấu hình SMTP (chỉ đẩy)'}` : 'Không kết nối được dịch vụ') : 'Chưa kết nối dịch vụ đồng bộ — chỉ có thông báo trong ứng dụng.'}</small>
      <label className="row"><input type="checkbox" checked={pref.email !== false} onChange={(e) => setPref({ email: e.target.checked })} />Gửi email tới {me?.email}</label>
      <div className="row">{pushOn ? <><span className="chip green">Đẩy: đang bật trên thiết bị này</span><button className="btn ghost" onClick={disablePush}>Tắt</button></> : <button className="btn" onClick={enablePush}>Bật thông báo đẩy trên thiết bị này</button>}</div>
      <div className="row"><span>Thông báo hệ điều hành khi ứng dụng mở nền:</span>{osPerm === 'granted' ? <span className="chip green">Đã cho phép</span> : <button className="btn ghost" onClick={async () => setOsPerm(await Notification.requestPermission())}>Cho phép</button>}</div>
      <div className="row wrap">{Object.entries(LABEL).map(([k, v]) => <label key={k} className="row"><input type="checkbox" checked={types.includes(k as any)} onChange={(e) => setPref({ types: (e.target.checked ? [...types, k] : types.filter((x) => x !== k)) as any })} />{v}</label>)}</div>
    </div>
  );
}

/** F13 — Thiết bị và phiên đăng nhập (phiên SSO qua TAKI ONE do dịch vụ quản lý; thu hồi được từng phiên). */
function SessionsCard() {
  const { rt, toast } = useRt();
  const url = (() => { try { return localStorage.getItem('taki:syncUrl') ?? (document.documentElement.dataset.takiEmbed === '1' ? `${location.protocol}//${location.hostname}:3961` : null); } catch { return null; } })();
  const [list, setList] = useState<{ id: string; current: boolean; userAgent: string; ip: string; createdAt: number; lastSeen: number }[] | null>(null);
  const load = () => { if (url) fetch(url + '/api/taki/v1/sessions', { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).then((j) => setList(j?.data ?? null)).catch(() => setList(null)); };
  useEffect(load, [url]);
  const del = async (path: string, msg: string) => { const r = await fetch(url + path, { method: path.endsWith('logout') ? 'POST' : 'DELETE', credentials: 'include' }).catch(() => null); if (r?.ok) { toast({ text: msg, kind: 'ok' }); load(); } else toast({ text: 'Không thực hiện được', kind: 'error' }); };
  return (
    <div className="card stack" data-testid="sessions"><h2>Thiết bị và phiên đăng nhập</h2>
      <div className="listrow"><div className="listcopy"><strong>Trình duyệt này</strong><small>{navigator.userAgent.split(') ')[0].slice(0, 60)}) · {rt.store.deviceId.slice(0, 12)}</small></div><span className="chip green">Hiện tại</span></div>
      {list ? <>
        {list.filter((x) => !x.current).map((x) => <div key={x.id} className="listrow"><div className="listcopy"><strong>{x.userAgent.slice(0, 60) || 'Thiết bị'}</strong><small>{x.ip} · đăng nhập {new Date(x.createdAt).toLocaleString('vi-VN')} · hoạt động {new Date(x.lastSeen).toLocaleString('vi-VN')}</small></div><button className="btn ghost" onClick={() => del('/api/taki/v1/sessions/' + encodeURIComponent(x.id), 'Đã thu hồi phiên')}>Thu hồi</button></div>)}
        <div className="row">{list.some((x) => !x.current) && <button className="btn" onClick={() => del('/api/taki/v1/sessions', 'Đã đăng xuất mọi thiết bị khác')}>Đăng xuất thiết bị khác</button>}<button className="btn ghost" onClick={() => del('/api/taki/v1/logout', 'Đã đăng xuất')}>Đăng xuất</button></div>
      </> : <small className="muted">Phiên đăng nhập qua TAKI ONE (SSO) hiển thị ở đây khi dùng NOTE trong vỏ TAKI ONE. Thành viên nghỉ việc bị thu hồi mọi phiên tự động.</small>}
    </div>
  );
}

/** F13 — Mã hóa dữ liệu trên máy (IndexedDB: thực thể, hàng đợi đồng bộ, tệp) bằng khóa bọc theo PIN. */
function VaultSettings({ cfg, save }: { cfg: LockConfig; save(c: LockConfig | null): void }) {
  const { rt, toast } = useRt();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const p = rt.persistence; const b = rt.blobs as any;
  if (!p?.rekey) return <small className="muted">Mã hóa trên máy cần IndexedDB (không khả dụng ở chế độ này).</small>;
  const go = async () => {
    setBusy(true);
    try {
      if (!(await verifyPin(pin, cfg))) throw new Error('Sai PIN');
      if (cfg.vault) {
        const v = await openVault(pin, cfg.vault); if (!v) throw new Error('Không mở được khóa dữ liệu');
        await p.rekey!(undefined); await b.rekey?.(undefined);
        const { vault, ...rest } = cfg; void vault; save(rest);
        toast({ text: 'Đã tắt mã hóa — dữ liệu trên máy ở dạng thường', kind: 'ok' });
      } else {
        const v = await createVault(pin);
        await p.rekey!(v.key); await b.rekey?.(v.key);
        save({ ...cfg, vault: v.config });
        toast({ text: 'Đã mã hóa toàn bộ dữ liệu trên máy (AES-256-GCM)', kind: 'ok' });
      }
      setPin('');
    } catch (e: any) { toast({ text: e.message, kind: 'error' }); }
    setBusy(false);
  };
  return (
    <div className="stack" data-testid="vault-settings">
      <h3>Mã hóa dữ liệu trên máy</h3>
      {cfg.vault ? <div className="hint ok">Đang bật · nội dung, hàng đợi đồng bộ và tệp lưu ở dạng mã hóa AES-256-GCM; cần PIN để mở ứng dụng.</div> : <small className="muted">Mã hóa nội dung lưu trong trình duyệt/ứng dụng bằng khóa bọc theo PIN. Quên PIN = không khôi phục được dữ liệu chưa đồng bộ.</small>}
      <div className="row"><input className="field" type="password" inputMode="numeric" placeholder="Nhập PIN hiện tại" aria-label="PIN xác nhận mã hóa" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        <button className={'btn ' + (cfg.vault ? 'danger' : 'primary')} disabled={busy || pin.length < 4} onClick={go}>{busy ? 'Đang xử lý…' : cfg.vault ? 'Tắt mã hóa' : 'Bật mã hóa'}</button></div>
    </div>
  );
}

/** F13 — Xác thực 2 lớp khi mở khóa: mã TOTP từ ứng dụng xác thực. */
function TotpSettings({ cfg, save }: { cfg: LockConfig; save(c: LockConfig | null): void }) {
  const { rt, toast } = useRt();
  const [draft, setDraft] = useState<string | null>(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const me = rt.store.list('member', (m) => m.userId === rt.userId)[0];
  useEffect(() => { if (!draft) return; import('qrcode').then((q) => q.toString(otpauthUri(draft, me?.email ?? rt.userId), { type: 'svg', margin: 1 })).then(setQr).catch(() => setQr('')); }, [draft]);
  if (cfg.totp) return (
    <div className="stack" data-testid="totp-settings"><h3>Xác thực 2 lớp</h3><div className="hint ok">Đang bật · mở khóa cần PIN và mã 6 số.</div>
      <button className="btn danger" onClick={() => { const { totp, ...rest } = cfg; void totp; save(rest); toast({ text: 'Đã tắt xác thực 2 lớp', kind: 'ok' }); }}>Tắt xác thực 2 lớp</button></div>
  );
  return (
    <div className="stack" data-testid="totp-settings">
      <h3>Xác thực 2 lớp</h3>
      {!draft ? <button className="btn" onClick={() => setDraft(newTotpSecret())}>Thiết lập ứng dụng xác thực…</button> : <>
        <small>Quét mã bằng Google Authenticator / Authy / 1Password, hoặc nhập khóa: <code data-testid="totp-secret">{draft.match(/.{1,4}/g)!.join(' ')}</code></small>
        {qr && <div style={{ width: 160 }} dangerouslySetInnerHTML={{ __html: qr }} />}
        <div className="row"><input className="field" inputMode="numeric" autoComplete="one-time-code" placeholder="Mã 6 số để xác nhận" aria-label="Mã xác nhận 2 lớp" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
          <button className="btn primary" disabled={code.length !== 6} onClick={async () => { const st = await verifyTotp(draft, code); if (st === null) { toast({ text: 'Mã chưa đúng — kiểm tra giờ trên điện thoại', kind: 'error' }); return; } save({ ...cfg, totp: { secret: draft, lastStep: st } }); setDraft(null); setCode(''); toast({ text: 'Đã bật xác thực 2 lớp', kind: 'ok' }); }}>Xác nhận</button>
          <button className="btn ghost" onClick={() => setDraft(null)}>Hủy</button></div>
      </>}
    </div>
  );
}

function AppLockSettings() {
  const { toast } = useRt();
  const [cfg, setCfg] = useState<LockConfig | null>(() => { try { return JSON.parse(localStorage.getItem('taki:lock') ?? 'null'); } catch { return null; } });
  const [pin, setPin] = useState('');
  const save = (c: LockConfig | null) => { try { if (c) localStorage.setItem('taki:lock', JSON.stringify(c)); else localStorage.removeItem('taki:lock'); } catch { /* */ } setCfg(c); window.dispatchEvent(new CustomEvent('taki:lockcfg')); };
  return (
    <>
      <h2>Khóa ứng dụng</h2>
      <small className="muted">Theo thiết bị này. PIN được băm PBKDF2 có muối, không lưu PIN gốc. Khóa che toàn bộ nội dung khi rảnh tay.</small>
      {cfg ? (<>
        <div className="hint ok">Đang bật · tự khóa sau {cfg.idleMinutes} phút không thao tác</div>
        <label className="row">Tự khóa sau <select className="field" value={cfg.idleMinutes} onChange={(e) => save({ ...cfg, idleMinutes: +e.target.value })}>{[1, 5, 15, 30, 60].map((m) => <option key={m} value={m}>{m} phút</option>)}</select></label>
        <div className="row"><button className="btn" onClick={() => window.dispatchEvent(new CustomEvent('taki:lock'))}>Khóa ngay</button><button className="btn danger" disabled={!!cfg.vault} title={cfg.vault ? 'Tắt mã hóa dữ liệu trước' : undefined} onClick={() => save(null)}>Tắt khóa</button></div>
        <VaultSettings cfg={cfg} save={save} />
        <TotpSettings cfg={cfg} save={save} />
      </>) : (
        <div className="row"><input className="field" type="password" inputMode="numeric" autoComplete="new-password" placeholder="PIN 4–8 số" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} aria-label="PIN mới" /><button className="btn primary" disabled={pin.length < 4} onClick={async () => { try { save(await hashPin(pin)); setPin(''); toast({ text: 'Đã bật khóa ứng dụng', kind: 'ok' }); } catch (e: any) { toast({ text: e.message, kind: 'error' }); } }}>Bật khóa</button></div>
      )}
    </>
  );
}

/** D60 — Quản trị workspace; D18 vận hành. */
export function AdminView() {
  const { rt } = useRt();
  if (!rt.app.isAdmin) return <Page title="Quản trị"><div className="hint error">Chỉ chủ sở hữu và quản trị viên.</div></Page>;
  const ws = rt.workspaceId;
  const assets = rt.store.list('asset', (a) => a.workspaceId === ws);
  const audit = rt.store.list('audit', (a) => a.workspaceId === ws).sort((a, b) => b.createdAt - a.createdAt);
  const items = rt.store.list('item', (i) => i.workspaceId === ws);
  const pending = rt.store.ops.filter((o) => o.workspaceId === ws && o.status !== 'synced');
  const conflicts = rt.store.list('conflict', (c) => c.workspaceId === ws && c.status === 'open');
  const jobs = rt.store.list('importJob', (j) => j.workspaceId === ws).sort((a, b) => b.createdAt - a.createdAt);
  const name = (u: string) => rt.store.list('member', (m) => m.userId === u)[0]?.name ?? u;
  const stats: [string, string | number][] = [['Dung lượng tệp', fmtSize(assets.reduce((s, a) => s + a.size, 0))], ['Tệp chờ tải lên', assets.filter((a) => a.uploadState === 'pending' || a.uploadState === 'failed').length], ['Mục nội dung', items.length], ['Thành viên', rt.store.list('member', (m) => m.workspaceId === ws && m.active).length], ['Thao tác chờ đồng bộ', pending.length], ['Xung đột cần xử lý', conflicts.length], ['Tài liệu quá hạn rà soát', overdueReviews(rt.app).length], ['Thiết bị này', rt.store.deviceId.slice(0, 10)]];
  return (
    <Page title="Quản trị workspace" sub="Số liệu tối thiểu phục vụ vận hành, lấy từ dữ liệu thật trên máy này." actions={<><a className="btn" href="#/members">Thành viên</a><a className="btn" href="#/sync">Đồng bộ</a><a className="btn" href="#/import">Sao lưu & phục hồi</a><a className="btn" href="#/automation">Tự động hóa</a><a className="btn" href="#/integrations">Tích hợp & API</a></>}>
      <div className="grid g4">{stats.map(([l, v]) => <div key={l} className="card"><small>{l}</small><div className="metric">{v}</div></div>)}</div>
      <div className="cols" style={{ marginTop: 18 }}>
        <div className="card"><h2>Nhật ký thao tác nhạy cảm</h2>
          <div className="tablewrap scroll" style={{ maxHeight: 420 }}><table><thead><tr><th>Lúc</th><th>Tác nhân</th><th>Hành động</th><th>Đối tượng</th><th>Kết quả</th></tr></thead><tbody>
            {audit.slice(0, 100).map((a) => <tr key={a.id}><td>{new Date(a.createdAt).toLocaleString('vi-VN')}</td><td>{name(a.actorId)}</td><td>{a.action}</td><td className="tiny">{(a.objectId && rt.store.get(a.objectId, 'item')?.title) || a.objectId?.slice(0, 14)}</td><td><span className={'chip ' + (a.result === 'ok' ? 'green' : 'red')}>{a.result}</span></td></tr>)}
          </tbody></table></div>
          <small className="muted">Nhật ký không ghi nội dung tài liệu, khóa hay token.</small>
        </div>
        <div className="stack">
          <div className="card"><h2>Nhập/xuất gần đây</h2>{jobs.slice(0, 8).map((j) => <div key={j.id} className="listrow"><div className="listcopy"><strong>{j.source}</strong><small>{new Date(j.createdAt).toLocaleString('vi-VN')} · {j.results.length} mục</small></div></div>)}{!jobs.length && <p className="muted">Chưa có.</p>}</div>
          <div className="card"><h2>Sao lưu</h2>{audit.filter((a) => a.action.startsWith('backup')).slice(0, 5).map((a) => <div key={a.id} className="tiny">{new Date(a.createdAt).toLocaleString('vi-VN')} · {a.action} · {a.detail}</div>)}<a className="btn" href="#/import" style={{ marginTop: 8 }}>Mở sao lưu</a></div>
        </div>
      </div>
    </Page>
  );
}

/** D56 — Thành viên, nhóm, thiết bị. */
export function MembersView() {
  const { rt } = useRt();
  const run = useCmd();
  const members = rt.store.list('member', (m) => m.workspaceId === rt.workspaceId);
  const groups = rt.store.list('group', (g) => g.workspaceId === rt.workspaceId);
  const [f, setF] = useState({ name: '', email: '', role: 'member' as any });
  const ws = rt.app.workspace!;
  return (
    <Page title="Thành viên, nhóm và thiết bị" sub="Chủ sở hữu, quản trị viên, thành viên, khách. Quyền kiểm theo workspace, nhóm, không gian, mục nội dung.">
      <div className="cols">
        <div className="card"><div className="tablewrap"><table><thead><tr><th>Thành viên</th><th>Vai trò</th><th>Nhóm</th><th>Trạng thái</th><th /></tr></thead><tbody>
          {members.map((m) => <tr key={m.id}><td><span className="avatar">{initials(m.name)}</span> {m.name}<div className="tiny">{m.email}</div></td>
            <td>{rt.app.isAdmin && m.role !== 'owner' ? <select className="field" value={m.role} onChange={(e) => run(() => rt.store.patch(m.id, { role: e.target.value } as any), 'Đã đổi vai trò')}><option value="admin">Quản trị</option><option value="member">Thành viên</option><option value="guest">Khách</option></select> : roleLabel(m.role)}</td>
            <td>{rt.app.isAdmin ? <select className="field" multiple value={m.groupIds} onChange={(e) => run(() => rt.store.patch(m.id, { groupIds: [...e.target.selectedOptions].map((o) => o.value) } as any))}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select> : m.groupIds.map((g) => rt.store.get(g, 'group')?.name).join(', ')}</td>
            <td><span className={'chip ' + (m.active ? 'green' : 'red')}>{m.active ? 'Hoạt động' : 'Đã khóa'}</span></td>
            <td>{rt.app.isAdmin && m.active && m.role !== 'owner' && <button className="btn ghost" onClick={() => { const to = prompt('Chuyển tài liệu cho (userId)', ws.createdBy) ?? ''; if (to && confirm(`Khóa ${m.name}, thu hồi thiết bị và chuyển tài liệu cho ${to}?`)) run(() => W.offboardMember(rt.app, m.userId, to), 'Đã xử lý nghỉ việc'); }}>Nghỉ việc…</button>}
              {rt.app.member?.role === 'owner' && m.role !== 'owner' && m.active && <button className="btn ghost" onClick={() => { const c = prompt(`Nhập đúng tên workspace "${ws.name}" để chuyển quyền chủ sở hữu cho ${m.name}`); if (c) run(() => W.transferOwnership(rt.app, m.userId, c), 'Đã chuyển giao'); }}>Chuyển chủ sở hữu</button>}</td></tr>)}
        </tbody></table></div></div>
        <div className="stack">
          {rt.app.isAdmin && <div className="card stack"><h2>Mời thành viên</h2>
            <input className="field" placeholder="Tên" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            <input className="field" placeholder="Email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
            <select className="field" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="member">Thành viên</option><option value="admin">Quản trị</option><option value="guest">Khách</option></select>
            <button className="btn primary" disabled={!f.name || !/@/.test(f.email)} onClick={() => { run(() => W.inviteMember(rt.app, { userId: 'u_' + uid('x').slice(2, 10), name: f.name, email: f.email, role: f.role }), 'Đã thêm (gửi lời mời cần dịch vụ email)'); setF({ name: '', email: '', role: 'member' }); }}>Mời</button></div>}
          <div className="card stack"><h2>Nhóm</h2>{groups.map((g) => <div key={g.id}>{g.name} · {members.filter((m) => m.groupIds.includes(g.id)).length} người</div>)}
            {rt.app.isAdmin && <button className="btn" onClick={() => { const n = prompt('Tên nhóm'); if (n) run(() => rt.store.create('group', rt.workspaceId, { name: n })); }}>＋ Nhóm</button>}</div>
          <SessionsCard />
        </div>
      </div>
    </Page>
  );
}

/** D53 — Đồng bộ và giải quyết xung đột (D53-offline). */
export function SyncView() {
  const { rt, toast } = useRt();
  const run = useCmd();
  const ws = rt.app.workspace!;
  const st = syncState(rt.store, rt.workspaceId, ws.mode === 'team');
  const pending = rt.store.ops.filter((o) => o.workspaceId === rt.workspaceId && o.status !== 'synced');
  const conflicts = rt.store.list('conflict', (c) => c.workspaceId === rt.workspaceId && c.status === 'open');
  const [url, setUrl] = useState(localStorage.getItem('taki:syncUrl') ?? '');
  const [token, setToken] = useState(localStorage.getItem('taki:syncToken') ?? '');
  const [busy, setBusy] = useState(false);
  const local = rt.store.list('asset', (a) => a.workspaceId === rt.workspaceId);
  const sync = async () => {
    setBusy(true);
    const tr = url ? new HttpTransport(url, token || undefined) : new LocalTransport(demoServer);
    const r = await applySyncBatch(rt.store, tr, rt.workspaceId);
    const f = r.ok ? await syncBlobs(rt.store, rt.blobs, blobTransport(), rt.workspaceId).catch(() => null) : null;
    if (f && (f.uploaded || f.downloaded || f.failed)) toast({ text: `Tệp: lên ${f.uploaded}, về ${f.downloaded}${f.failed ? `, lỗi ${f.failed}` : ''}`, kind: f.failed ? 'warn' : 'ok' });
    setBusy(false);
    toast({ text: r.ok ? `Đã đồng bộ: gửi ${r.pushed}, nhận ${r.pulled}${r.conflicts ? `, ${r.conflicts} xung đột` : ''}` : 'Đồng bộ lỗi: ' + r.error + '. Dữ liệu vẫn an toàn trên máy, sẽ thử lại.', kind: r.ok ? (r.conflicts ? 'warn' : 'ok') : 'error' });
  };
  return (
    <Page title="Đồng bộ và xung đột" sub={`${SYNC_LABEL[st]} · ${rt.online ? 'Đang trực tuyến' : 'Đang offline'} · lần cuối ${rt.store.meta.lastSyncAt ? new Date(rt.store.meta.lastSyncAt as number).toLocaleString('vi-VN') : 'chưa'}`} actions={<button className="btn primary" disabled={busy || !rt.online || ws.mode !== 'team'} onClick={sync}>{busy ? 'Đang đồng bộ…' : 'Đồng bộ ngay'}</button>}>
      {ws.mode !== 'team' && <div className="hint">Workspace cá nhân: dữ liệu chỉ lưu trên máy. Chuyển sang Đội nhóm trong Cài đặt để đồng bộ.</div>}
      {!rt.online && <div className="hint warn">Đang offline. Bản chỉnh sửa đã lưu trên máy; {pending.length} thao tác chờ đồng bộ. Tệp chưa có trên máy sẽ tải khi có mạng.</div>}
      {!!rt.store.meta.syncError && <div className="hint error">Lỗi lần trước: {String(rt.store.meta.syncError)} — đã giữ tiến độ, sẽ thử lại.</div>}
      <div className="grid g3" style={{ marginTop: 12 }}>
        <div className="card"><small>Chờ đồng bộ</small><div className="metric">{pending.filter((o) => o.status === 'pending').length}</div></div>
        <div className="card"><small>Thử lại / lỗi</small><div className="metric">{pending.filter((o) => o.status === 'failed').length}</div></div>
        <div className="card"><small>Xung đột</small><div className="metric">{conflicts.length}</div></div>
      </div>
      <h2 className="section">Xung đột cần xử lý</h2>
      {conflicts.map((c) => {
        const ent: any = rt.store.get(c.entityId);
        const where = ent?.kind === 'block' ? rt.store.get(ent.pageId, 'item')?.title : ent?.title ?? ent?.label;
        const sc = schemaConflictInfo(rt.app, c.id);
        if (sc) return (
          <div key={c.id} className="card stack" data-testid="schema-conflict">
            <strong>Đổi kiểu thuộc tính “{sc.property.name}” bị xung đột</strong>
            <small>Hai thiết bị đổi cùng thuộc tính sang kiểu khác nhau. Chọn một kiểu: mọi giá trị sẽ được chuyển lại theo kiểu đó (giá trị không chuyển được giữ ở trường dự phòng, không mất dữ liệu).</small>
            <div className="cols equal">
              {([['theirs', 'Bản trên máy chủ', sc.theirs, sc.previewTheirs], ['mine', 'Bản của bạn', sc.mine, sc.previewMine]] as const).map(([k, label, ty, pv]) => (
                <div key={k} className="stack"><span className="label">{label}: {ty}</span><small>{pv.affected} bản ghi có giá trị · {pv.lossy} không chuyển được</small>
                  <button className={'btn ' + (k === 'mine' ? 'primary' : '')} onClick={() => run(() => resolveSchemaConflict(rt.app, c.id, k), 'Đã thống nhất kiểu ' + ty)}>Dùng kiểu {ty}</button></div>
              ))}
            </div>
          </div>
        );
        return (
          <div key={c.id} className="card stack">
            <strong>{where ?? c.entityId} · trường: {c.fields.join(', ')}</strong>
            <div className="cols equal">{c.fields.map((f) => <React.Fragment key={f}><div><span className="label">Bản trên máy chủ</span><div className="diff del" style={{ textDecoration: 'none' }}>{JSON.stringify(c.theirs[f])}</div></div><div><span className="label">Bản của bạn</span><div className="diff add">{JSON.stringify(c.mine[f])}</div></div></React.Fragment>)}</div>
            <div className="row wrap"><button className="btn" onClick={() => run(() => resolveConflict(rt.store, c.id, 'theirs'), 'Giữ bản máy chủ')}>Giữ bản máy chủ</button><button className="btn" onClick={() => run(() => resolveConflict(rt.store, c.id, 'mine'), 'Giữ bản của bạn')}>Giữ bản của bạn</button>
              {c.fields.length === 1 && typeof c.mine[c.fields[0]] === 'string' && <button className="btn primary" onClick={() => { const m = prompt('Bản hợp nhất', `${c.theirs[c.fields[0]]}\n${c.mine[c.fields[0]]}`); if (m !== null) run(() => resolveConflict(rt.store, c.id, { merged: { [c.fields[0]]: m } }), 'Đã hợp nhất'); }}>Hợp nhất…</button>}</div>
          </div>
        );
      })}
      {!conflicts.length && <p className="muted">Không có xung đột. Thay đổi độc lập ở cấp khối/đối tượng được gộp tự động.</p>}
      <h2 className="section">Hàng đợi thao tác</h2>
      <div className="tablewrap scroll" style={{ maxHeight: 300 }}><table><thead><tr><th>Lúc</th><th>Loại</th><th>Đối tượng</th><th>Trạng thái</th><th>Thử</th><th>Lỗi</th></tr></thead><tbody>
        {pending.slice(-80).reverse().map((o) => <tr key={o.opId}><td>{new Date(o.at).toLocaleTimeString('vi-VN')}</td><td>{o.type} {o.entityKind}</td><td className="tiny">{o.entityId.slice(0, 16)}</td><td>{o.status}</td><td>{o.attempts}</td><td className="tiny">{o.lastError}</td></tr>)}
      </tbody></table></div>
      <h2 className="section">Tệp</h2>
      <p>{local.length} tệp ({fmtSize(local.reduce((s, a) => s + a.size, 0))}). Tệp đồng bộ riêng với nội dung: tải lên theo đoạn 256 KB, đứt mạng thì lần sau tải tiếp từ đoạn đã nhận, kiểm SHA-256 khi xong.</p>
      <div className="grid g4">{(['local', 'pending', 'uploaded', 'failed'] as const).map((k) => <div key={k} className="card"><small>{({ local: 'Chỉ trên máy', pending: 'Đang tải lên', uploaded: 'Đã lên máy chủ', failed: 'Lỗi tải lên' })[k]}</small><div className="metric">{local.filter((a) => a.uploadState === k).length}</div></div>)}</div>
      {local.filter((a) => a.uploadState === 'failed' || a.uploadState === 'pending').map((a) => <div key={a.id} className="listrow"><div className="listcopy"><strong>{a.name}</strong><small>{fmtSize(a.size)} · đã gửi {fmtSize(Number(rt.store.meta['upload:' + a.id] ?? 0))} · thử {String(rt.store.meta['blobAttempts:' + a.id] ?? 0)} lần</small></div>{a.uploadState === 'failed' && <button className="btn" onClick={() => run(() => retryUpload(rt.store, a.id), 'Sẽ tải lại ở lượt đồng bộ sau')}>Thử lại</button>}</div>)}
      <h2 className="section">Dịch vụ đồng bộ</h2>
      <div className="card row wrap"><input className="field fill" placeholder="URL dịch vụ (vd http://127.0.0.1:3961). Để trống = máy chủ demo trong tab" value={url} onChange={(e) => setUrl(e.target.value)} /><input className="field" type="password" placeholder="Token" value={token} onChange={(e) => setToken(e.target.value)} aria-label="Token dịch vụ" /><button className="btn" onClick={() => { localStorage.setItem('taki:syncUrl', url); localStorage.setItem('taki:syncToken', token); toast({ text: 'Đã lưu. Tải lại trang để áp dụng.' }); }}>Lưu</button></div>
    </Page>
  );
}

/** D57 — Bộ tạo quy tắc tự động. */
export function AutomationView() {
  const { rt } = useRt();
  const run = useCmd();
  const rules = rt.store.list('rule', (r) => r.workspaceId === rt.workspaceId);
  const runs = rt.store.list('ruleRun', (r) => r.workspaceId === rt.workspaceId).sort((a, b) => b.createdAt - a.createdAt);
  const members = rt.store.list('member', (m) => m.workspaceId === rt.workspaceId && m.active);
  const [r, setR] = useState<{ name: string; trigger: Rule['trigger']['type']; to: string; action: 'createTask' | 'notify' | 'setField'; text: string; user: string; field: string; value: string }>({ name: '', trigger: 'statusChanged', to: 'done', action: 'notify', text: '', user: rt.userId, field: 'priority', value: 'high' });
  const [dry, setDry] = useState<string>('');
  const build = (): any => ({ name: r.name, enabled: true, trigger: { type: r.trigger, to: r.trigger === 'statusChanged' ? r.to : undefined }, conditions: [], actions: [r.action === 'createTask' ? { type: 'createTask', title: r.text } : r.action === 'notify' ? { type: 'notify', userId: r.user, text: r.text } : { type: 'setField', field: r.field, value: r.value }] });
  return (
    <Page title="Tự động hóa" sub="Trigger → điều kiện → hành động. Có chạy thử, nhật ký, idempotency theo sự kiện, chặn vòng lặp (tối đa 3 tầng), tạm dừng.">
      <div className="cols">
        <div className="stack">
          {rules.map((x) => <div key={x.id} className="card row"><div className="fill"><strong>{x.name}</strong><div className="tiny">Khi {({ statusChanged: 'đổi trạng thái', reviewDue: 'đến hạn rà soát', formSubmitted: 'gửi biểu mẫu', mention: 'được nhắc tên' } as any)[x.trigger.type]}{x.trigger.to ? ' → ' + x.trigger.to : ''} · {x.actions.length} hành động · {runs.filter((y) => y.ruleId === x.id).length} lần chạy</div></div>
            <label className="row"><input type="checkbox" checked={x.enabled} disabled={!rt.app.isAdmin} onChange={(e) => run(() => rt.store.patch(x.id, { enabled: e.target.checked } as any))} />{x.enabled ? 'Đang bật' : 'Tạm dừng'}</label></div>)}
          <div className="card"><h2>Nhật ký chạy</h2><div className="tablewrap scroll" style={{ maxHeight: 300 }}><table><thead><tr><th>Lúc</th><th>Quy tắc</th><th>Sự kiện</th><th>Kết quả</th><th>Ghi chú</th></tr></thead><tbody>
            {runs.slice(0, 60).map((x) => <tr key={x.id}><td>{new Date(x.createdAt).toLocaleString('vi-VN')}</td><td>{rt.store.get(x.ruleId, 'rule')?.name}</td><td className="tiny">{x.eventId}</td><td><span className={'chip ' + (x.status === 'ok' ? 'green' : x.status === 'error' ? 'red' : 'amber')}>{x.status}</span></td><td className="tiny">{x.log}</td></tr>)}
          </tbody></table></div></div>
        </div>
        {rt.app.isAdmin ? <div className="card stack"><h2>Quy tắc mới</h2>
          <input className="field" placeholder="Tên quy tắc" value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} />
          <label className="row">Khi <select className="field" value={r.trigger} onChange={(e) => setR({ ...r, trigger: e.target.value as any })}><option value="statusChanged">Đổi trạng thái</option><option value="reviewDue">Đến hạn rà soát</option><option value="formSubmitted">Gửi biểu mẫu</option><option value="mention">Được nhắc tên</option></select></label>
          {r.trigger === 'statusChanged' && <label className="row">thành <select className="field" value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })}>{['todo', 'doing', 'waiting', 'done', 'published'].map((s) => <option key={s}>{s}</option>)}</select></label>}
          <label className="row">Thì <select className="field" value={r.action} onChange={(e) => setR({ ...r, action: e.target.value as any })}><option value="notify">Gửi thông báo nội bộ</option><option value="createTask">Tạo việc</option><option value="setField">Cập nhật trường</option></select></label>
          {r.action === 'notify' && <select className="field" value={r.user} onChange={(e) => setR({ ...r, user: e.target.value })}>{members.map((m) => <option key={m.id} value={m.userId}>{m.name}</option>)}</select>}
          {r.action !== 'setField' ? <input className="field" placeholder={r.action === 'notify' ? 'Nội dung thông báo' : 'Tên việc'} value={r.text} onChange={(e) => setR({ ...r, text: e.target.value })} /> : <div className="row"><input className="field" value={r.field} onChange={(e) => setR({ ...r, field: e.target.value })} /><input className="field" value={r.value} onChange={(e) => setR({ ...r, value: e.target.value })} /></div>}
          <div className="row">
            <button className="btn" disabled={!r.name} onClick={() => { const tmp = rt.store.create('rule', rt.workspaceId, { ...build(), enabled: true }); const res = handleEvent(rt.app, { type: r.trigger, entityId: rt.store.list('task')[0]?.id ?? '', to: r.to, eventId: 'dry:' + Date.now() }, { dryRun: true }).filter((x) => x.ruleId === tmp.id); rt.store.destroy(tmp.id); setDry(res.map((x) => x.log).join('\n') || 'Không thỏa điều kiện'); }}>Chạy thử</button>
            <button className="btn primary" disabled={!r.name} onClick={() => { run(() => rt.store.create('rule', rt.workspaceId, build()), 'Đã tạo quy tắc'); setR({ ...r, name: '', text: '' }); setDry(''); }}>Lưu</button>
          </div>
          {dry && <pre className="hint" style={{ whiteSpace: 'pre-wrap' }}>{dry}</pre>}
        </div> : <div className="hint">Chỉ quản trị viên tạo quy tắc.</div>}
      </div>
    </Page>
  );
}

/** D58 — Tích hợp và API. */
export function IntegrationsView() {
  const { rt, toast } = useRt();
  const run = useCmd();
  const tokens = (rt.store.meta['apiTokens:' + rt.workspaceId] as any[]) ?? [];
  const hooks = (rt.store.meta['webhooks:' + rt.workspaceId] as any[]) ?? [];
  const save = (k: string, v: any) => { rt.store.meta[k + rt.workspaceId] = v; rt.store.flush(); };
  const published = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && i.docStatus === 'published');
  const surl = localStorage.getItem('taki:syncUrl') ?? ''; const stok = localStorage.getItem('taki:syncToken') ?? '';
  const [conn, setConn] = useState<null | { takiOne: boolean; knowledge: boolean; ai: boolean }>(null);
  const [kEmail, setKEmail] = useState(rt.app.member?.email ?? '');
  useEffect(() => { if (surl) fetch(surl + '/api/connectors/status').then((r) => r.json()).then(setConn).catch(() => setConn(null)); }, [surl]);
  const svc = async (path: string, body: unknown) => { const r = await fetch(surl + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(stok ? { authorization: 'Bearer ' + stok } : {}) }, body: JSON.stringify(body) }).catch(() => null); return r ? r.json().catch(() => ({ ok: false, error: 'HTTP ' + r.status })) : { ok: false, error: 'Không kết nối được dịch vụ' }; };
  const exportForKnowledgeOS = () => {
    const out = published.map((p) => { const v = rt.store.get(p.publishedVersionId, 'version'); return { id: p.id, title: p.title, version: v?.number, publishedAt: v?.publishedAt, approvedBy: v?.approvedBy, reviewDue: p.reviewDue, blocks: v?.snapshot.blocks.map((b) => ({ type: b.type, text: b.text })) }; });
    dl('taki-knowledge-os-sop.json', JSON.stringify({ format: 'taki-sop-export', version: 1, workspace: rt.app.workspace?.name, items: out }, null, 2));
  };
  const connectors = [
    { name: 'TAKI Screen Studio', desc: 'Nhập ảnh chụp qua gói tệp (.zip/.png + manifest JSON) — xem trước và chọn đích trước khi ghi.', status: 'Chưa kết nối trực tiếp', action: <a className="btn" href="#/inbox">Nhập ảnh thủ công qua Inbox</a> },
    { name: 'TAKI Office Việt', desc: 'Nhận tài liệu xuất (HTML/Markdown).', status: 'Chưa kết nối', action: <a className="btn" href="#/import">Xuất thủ công</a> },
    { name: 'TAKI Knowledge OS', desc: 'Nhận SOP đã ban hành: dịch vụ đăng nhập Knowledge OS bằng SSO của TAKI ONE và tạo tài liệu loại SOP (Knowledge OS tự duyệt theo quy trình của nó). Gửi lại cùng phiên bản không tạo trùng.', status: conn?.knowledge ? 'Đã kết nối' : 'Chưa cấu hình trên dịch vụ', action: <div className="stack">{conn?.knowledge && <><input className="field" placeholder="Email tài khoản Knowledge OS" value={kEmail} onChange={(e) => setKEmail(e.target.value)} />{published.map((p) => <button key={p.id} className="btn primary" onClick={async () => { const r = await svc('/api/connectors/knowledge/sop', { itemId: p.id, email: kEmail }); toast({ text: r.ok ? `Đã gửi "${p.title}" → ${r.code}` : r.error, kind: r.ok ? 'ok' : 'error' }); if (r.ok) rt.app.audit('connector:knowledge', p.id, 'ok', r.code); }}>Gửi "{p.title}" sang Knowledge OS</button>)}</>}<button className="btn" onClick={exportForKnowledgeOS}>Xuất {published.length} SOP thủ công (.json)</button></div> },
    { name: 'Vỏ TAKI ONE', desc: 'Đăng nhập một lần, số liệu tổng quan, hàng chờ duyệt và mở NOTE trong khung của TAKI ONE (docs/BRIDGE_CONTRACT.md).', status: conn?.takiOne ? 'Đã kết nối' : 'Chưa cấu hình (thiếu TAKI_ONE_SECRET trên dịch vụ)', action: <small className="muted">Chạy qua launcher của TAKI ONE: <code>node scripts/up.mjs note</code></small> },
    { name: 'Lịch (Google/Outlook)', desc: 'Đồng bộ hạn việc sang lịch.', status: 'Chưa cấu hình', action: <button className="btn" onClick={() => { const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TAKI ONE NOTE//VI', ...rt.store.list('task', (t) => t.workspaceId === rt.workspaceId && !!t.due).flatMap((t) => ['BEGIN:VEVENT', 'UID:' + t.id, 'DTSTART:' + new Date(t.due!).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z', 'SUMMARY:' + t.title, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n'); dl('viec.ics', ics, 'text/calendar'); }}>Xuất .ics</button> },
  ];
  return (
    <Page title="Tích hợp và API" sub="Kết nối chưa có dịch vụ thật hiển thị đúng tình trạng và có phương án xuất/nhập thủ công.">
      <div className="grid g2">{connectors.map((c) => <div key={c.name} className="card stack"><div className="row spread"><h2>{c.name}</h2><span className="chip amber">{c.status}</span></div><p>{c.desc}</p>{c.action}</div>)}</div>
      <h2 className="section">API v1</h2>
      <div className="card stack">
        <p>Dịch vụ đồng bộ (server/sync-server.mjs) cung cấp REST <code>/api/v1</code> có phân trang, xác thực Bearer và phạm vi quyền (read/write). Xem docs/API.md.</p>
        {tokens.map((t: any) => <div key={t.id} className="row"><code className="fill">{t.prefix}… · phạm vi {t.scopes.join(', ')} · tạo {new Date(t.at).toLocaleDateString('vi-VN')}</code><button className="btn ghost" onClick={() => save('apiTokens:', tokens.filter((x: any) => x.id !== t.id))}>Thu hồi</button></div>)}
        {rt.app.isAdmin && <button className="btn" onClick={async () => { const raw = 'tk_' + uid('x') + uid('y'); const hash = await sha256(raw); save('apiTokens:', [...tokens, { id: uid('tok'), prefix: raw.slice(0, 10), hash, scopes: ['read'], at: Date.now() }]); prompt('Token chỉ hiện một lần. Lưu lại:', raw); run(() => rt.app.audit('api:token:create')); }}>＋ Tạo token (chỉ đọc)</button>}
      </div>
      <h2 className="section">Webhook</h2>
      <div className="card stack">
        <p>Mỗi lần gửi có chữ ký HMAC-SHA256 (header X-Taki-Signature), Event ID duy nhất, lịch thử lại 1m/5m/30m/2h và log theo lần gửi. Gửi đi do dịch vụ đồng bộ thực hiện.</p>
        {hooks.map((h: any) => <div key={h.id} className="row"><code className="fill">{h.url} · {h.events.join(', ')}</code><button className="btn ghost" onClick={() => save('webhooks:', hooks.filter((x: any) => x.id !== h.id))}>Xóa</button></div>)}
        {rt.app.isAdmin && <button className="btn" onClick={() => { const u = prompt('URL nhận webhook (https://)'); if (u && /^https:\/\//.test(u)) { save('webhooks:', [...hooks, { id: uid('wh'), url: u, events: ['task.status_changed', 'doc.published'], secret: uid('sec') }]); toast({ text: 'Đã thêm webhook' }); } }}>＋ Webhook</button>}
      </div>
      <h2 className="section">Cổng trình duyệt và chia sẻ từ mobile</h2>
      <div className="card"><p>Kéo nút này lên thanh dấu trang để lưu bài viết/vùng chọn vào Inbox:</p>
        <a className="btn soft" href={`javascript:(()=>{const s=getSelection().toString();open('${location.origin + location.pathname}#/inbox?add='+encodeURIComponent((s?s+'\\n':'')+location.href))})()`} onClick={(e) => e.preventDefault()}>⇲ Lưu vào TAKI Inbox</a>
        <p className="tiny">Mobile: cài ứng dụng web (PWA) rồi dùng “Chia sẻ” → TAKI ONE NOTE để gửi link/ảnh/tệp vào Inbox.</p></div>
    </Page>
  );
}

/** D54 — Nhập, xuất, sao lưu và phục hồi (D54-restore). */
export function ImportExportView() {
  const { rt, toast, setWorkspace } = useRt();
  const run = useCmd();
  const [log, setLog] = useState<string[]>([]);
  const [restore, setRestore] = useState<{ pkg: BackupPackage; check: Awaited<ReturnType<typeof verifyBackup>> } | null>(null);
  const [progress, setProgress] = useState<string>('');
  const parent = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && i.itemType === 'space')[0]?.id ?? null;
  return (
    <Page title="Nhập, xuất và phục hồi" sub="Mọi tác vụ dài có tiến độ, nhật ký chuyển đổi và kết quả từng mục.">
      <div className="grid g2">
        <div className="card stack"><h2>Nhập</h2>
          <p>Markdown, TXT, HTML, CSV, OPML, DOCX, PDF và tệp .md/.csv trong gói xuất Notion (đã giải nén, chọn nhiều tệp).</p>
          <input type="file" multiple accept=".md,.markdown,.txt,.html,.htm,.csv,.opml,.docx,.zip,.pdf" onChange={async (e) => {
            const files = [...(e.target.files ?? [])]; const out: string[] = [];
            for (const [i, f] of files.entries()) {
              setProgress(`Đang nhập ${i + 1}/${files.length}: ${f.name}`);
              try {
                if (/\.docx$/i.test(f.name)) { const r = await importDocx(rt.app, rt.blobs, parent, f.name, new Uint8Array(await f.arrayBuffer())); out.push(`✓ ${f.name} → ${r.item.title}: ${r.log.join('; ')}`); continue; }
                if (/\.pdf$/i.test(f.name)) { const r = await importPdf(rt.app, rt.blobs, parent, f.name, new Uint8Array(await f.arrayBuffer()), await pdfExtractor()); out.push(`✓ ${f.name} → ${r.item.title}: ${r.log.join('; ')}`); continue; }
                if (/\.zip$/i.test(f.name)) { const r = await importZipPackage(rt.app, rt.blobs, parent, new Uint8Array(await f.arrayBuffer())); out.push(`✓ ${f.name}: ${r.count} mục`, ...r.log); continue; }
                const r = await importFile(rt.app, parent, { name: f.name, text: await f.text() }); out.push(`✓ ${f.name} → ${r.item.title}: ${r.log.join('; ')}`); }
              catch (er: any) { out.push(`✗ ${f.name}: ${er.message}`); }
            }
            setProgress(''); setLog(out);
          }} />
          {progress && <div className="hint">{progress}</div>}
          {log.map((l, i) => <small key={i} className={l.startsWith('✗') ? 'danger' : ''}>{l}</small>)}
          <small className="muted">Gói Notion: chọn nguyên tệp .zip đã xuất (Markdown & CSV) — giữ cây trang và ảnh. PDF: chữ thành khối (tiêu đề, đoạn, danh sách), bản gốc đính kèm.</small>
        </div>
        <div className="card stack"><h2>Xuất</h2>
          <button className="btn" onClick={async () => { setProgress('Đang nén…'); const z = await exportWorkspaceZip(rt.app, rt.blobs); setProgress(''); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([z as any], { type: 'application/zip' })); a.download = `${rt.app.workspace?.name}.zip`; a.click(); }}>Toàn workspace → .zip (Markdown/CSV/OPML + tệp)</button>
          <button className="btn" onClick={() => { const files = exportWorkspaceMarkdown(rt.app); dl(`${rt.app.workspace?.name}-markdown.json`, JSON.stringify(files, null, 2)); toast({ text: `Đã xuất ${files.length} tệp (Markdown/CSV/OPML, giữ cấu trúc thư mục trong đường dẫn)` }); }}>Toàn workspace → Markdown/CSV/OPML</button>
          <button className="btn primary" disabled={!rt.app.isAdmin} onClick={async () => { setProgress('Đang tạo gói sao lưu…'); const pkg = await createBackup(rt.app, rt.blobs).catch((er) => { toast({ text: er.message, kind: 'error' }); return null; }); setProgress(''); if (pkg) { dl(`taki-backup-${rt.app.workspace?.name}-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(pkg)); toast({ text: `Đã sao lưu ${pkg.entities.length} thực thể, ${pkg.manifest.blobs.length} tệp`, kind: 'ok' }); } }}>Sao lưu đầy đủ (manifest + checksum)</button>
          <h3>Ma trận định dạng</h3>
          <div className="tablewrap"><table><thead><tr><th>Đối tượng</th><th>Định dạng</th><th>Mức</th><th>Ghi chú</th></tr></thead><tbody>{FORMAT_MATRIX.map((f, i) => <tr key={i}><td>{f.object}</td><td>{f.format}</td><td>{f.level}</td><td className="tiny">{f.note}</td></tr>)}</tbody></table></div>
        </div>
      </div>
      <h2 className="section">Phục hồi từ gói sao lưu</h2>
      <div className="card stack">
        <input type="file" accept=".json" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; try { const pkg = JSON.parse(await f.text()); setRestore({ pkg, check: await verifyBackup(pkg) }); } catch { toast({ text: 'Tệp không đọc được', kind: 'error' }); } }} />
        {restore && <>
          <div className={'hint ' + (restore.check.ok ? 'ok' : 'error')}>{restore.check.ok ? 'Gói hợp lệ: schema, checksum dữ liệu và từng tệp khớp.' : 'Gói không hợp lệ: ' + restore.check.problems.join('; ')}</div>
          <div className="tablewrap"><table><tbody>
            <tr><th>Workspace gốc</th><td>{restore.pkg.manifest.workspaceName}</td></tr>
            <tr><th>Tạo lúc</th><td>{new Date(restore.pkg.manifest.createdAt).toLocaleString('vi-VN')}</td></tr>
            <tr><th>Schema</th><td>v{restore.pkg.manifest.schemaVersion}</td></tr>
            {Object.entries(restore.check.summary).map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}
          </tbody></table></div>
          <p>Phục hồi vào <strong>workspace mới</strong> (không ghi đè dữ liệu đang có). ID được cấp mới, quan hệ nội bộ được giữ.</p>
          <button className="btn primary" disabled={!restore.check.ok} onClick={async () => { const r = await restoreBackup(rt.app, rt.blobs, restore.pkg).catch((er) => { toast({ text: er.message, kind: 'error' }); return null; }); if (r) { toast({ text: 'Đã phục hồi vào workspace mới', kind: 'ok' }); setRestore(null); setWorkspace(r.workspaceId); } }}>Phục hồi vào workspace mới</button>
        </>}
      </div>
    </Page>
  );
}

/** D48 — danh sách duyệt. */
export function ApprovalsView() {
  const { rt } = useRt();
  const list = approvalsFor(rt.app);
  const overdue = overdueReviews(rt.app);
  const docs = rt.store.list('item', (i) => i.workspaceId === rt.workspaceId && !!i.docStatus && i.itemType === 'page' && i.docStatus !== 'draft').filter((i) => rt.app.role(i.id) !== 'none');
  return (
    <Page title="Duyệt và ban hành" sub="Nháp → Chờ duyệt → Đã ban hành → Lưu trữ. Duyệt gắn với đúng phiên bản đã gửi.">
      <div className="cols">
        <div className="card list"><h2>Cần xử lý ({list.length})</h2>
          {list.map((a) => { const it = rt.store.get(a.itemId, 'item'); return <a key={a.id} className="listrow" href={itemHref(a.itemId)}><Icon c="✎" /><div className="listcopy"><strong>{it?.title}</strong><small>v{rt.store.get(a.versionId, 'version')?.number} · {a.reviewerIds.includes(rt.userId) ? 'Bạn là người duyệt' : 'Bạn đã gửi'}</small></div><span className="chip amber">Chờ duyệt</span></a>; })}
          {!list.length && <p className="muted">Không có yêu cầu.</p>}
        </div>
        <div className="stack">
          <div className="card"><h2>Quá hạn rà soát</h2>{overdue.map((i) => <a key={i.id} className="listrow" href={itemHref(i.id)}>{i.title}</a>)}{!overdue.length && <p className="muted">Không có.</p>}</div>
          <div className="card"><h2>Tài liệu theo trạng thái</h2>{docs.map((d) => <a key={d.id} className="listrow" href={itemHref(d.id)}><div className="listcopy"><strong>{d.title}</strong></div><span className="chip">{({ pending: 'Chờ duyệt', published: 'Đã ban hành', archived: 'Lưu trữ' } as any)[d.docStatus!]}</span></a>)}</div>
        </div>
      </div>
    </Page>
  );
}

/** F11 — Xuất bản trang công khai: chọn rõ ảnh và nội dung liên kết được công khai. */
function PublishPanel({ item }: { item: Item }) {
  const { rt, toast } = useRt();
  const [opt, setOpt] = useState({ images: true, refs: false });
  const [pv, setPv] = useState<null | { html: string; preview: any }>(null);
  const key = 'published:' + item.id;
  const pub = rt.store.meta[key] as { slug: string; url: string; at: number } | undefined;
  const url = localStorage.getItem('taki:syncUrl'); const token = localStorage.getItem('taki:syncToken') ?? '';
  const build = async () => { try { setPv(await buildPublicHtml(rt.app, rt.blobs, item.id, opt)); } catch (e: any) { toast({ text: e.message, kind: 'error' }); } };
  const publish = async () => {
    if (!pv) return;
    if (!url) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([pv.html], { type: 'text/html' })); a.download = item.title + '.html'; a.click(); toast({ text: 'Chưa cấu hình dịch vụ: đã tải trang HTML tĩnh để tự đăng.', kind: 'warn' }); return; }
    const r = await fetch(url + '/api/publish', { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ itemId: item.id, workspaceId: rt.workspaceId, html: pv.html, slug: pub?.slug }) }).catch(() => null);
    if (!r?.ok) { toast({ text: 'Xuất bản lỗi: ' + (r?.status ?? 'mất kết nối'), kind: 'error' }); return; }
    const j = await r.json(); rt.store.meta[key] = { slug: j.slug, url: url + j.path, at: Date.now() }; rt.store.flush(); rt.app.audit('publish', item.id);
    toast({ text: 'Đã xuất bản', kind: 'ok' });
  };
  const unpublish = async () => { if (!pub || !url) return; await fetch(`${url}/api/publish/${pub.slug}`, { method: 'DELETE', headers: token ? { authorization: 'Bearer ' + token } : {} }).catch(() => null); delete rt.store.meta[key]; rt.store.flush(); rt.app.audit('unpublish', item.id); toast({ text: 'Đã ngừng xuất bản — link trả "không còn"', kind: 'ok' }); };
  return (
    <div className="card stack" style={{ marginTop: 18 }}>
      <h2>Xuất bản trang công khai</h2>
      <p>Tạo một trang HTML tĩnh ai có link cũng xem được (không cần tài khoản, không chạy script). Chỉ những gì bạn chọn dưới đây được công khai.</p>
      <label className="row"><input type="checkbox" checked={opt.images} onChange={(e) => { setOpt({ ...opt, images: e.target.checked }); setPv(null); }} />Công khai ảnh trong trang</label>
      <label className="row"><input type="checkbox" checked={opt.refs} onChange={(e) => { setOpt({ ...opt, refs: e.target.checked }); setPv(null); }} />Công khai tiêu đề thẻ việc/nội dung nhúng (nguồn riêng tư luôn bị ẩn)</label>
      <div className="row"><button className="btn" onClick={build}>Xem trước nội dung công khai</button>{pv && <button className="btn primary" onClick={publish}>{url ? (pub ? 'Cập nhật bản xuất bản' : 'Xuất bản') : 'Tải trang HTML'}</button>}{pub && <button className="btn danger" onClick={unpublish}>Ngừng xuất bản</button>}</div>
      {pv && <div className="hint">Sẽ công khai: {pv.preview.blocks} khối, {pv.preview.images} ảnh, {pv.preview.refsPublic} nội dung liên kết. Bị ẩn: {pv.preview.refsHidden} nội dung liên kết.</div>}
      {pv && <iframe title="Xem trước trang công khai" sandbox="" srcDoc={pv.html} style={{ width: '100%', height: 320, border: '1px solid var(--line)', borderRadius: 8 }} />}
      {pub && <div className="hint ok">Đang xuất bản: <a href={pub.url} target="_blank" rel="noopener noreferrer">{pub.url}</a> · {new Date(pub.at).toLocaleString('vi-VN')}</div>}
    </div>
  );
}

/** D49 — Chia sẻ và quyền truy cập. */
export function ShareView({ item }: { item: Item }) {
  const { rt } = useRt();
  const run = useCmd();
  const canShare = ['share', 'manage'].includes(rt.app.role(item.id));
  const members = rt.store.list('member', (m) => m.workspaceId === rt.workspaceId && m.active);
  const groups = rt.store.list('group', (g) => g.workspaceId === rt.workspaceId);
  const grants = rt.store.list('grant', (g) => g.itemId === item.id);
  const links = rt.store.list('shareLink', (l) => l.itemId === item.id);
  const [who, setWho] = useState('');
  const [role, setRole] = useState<Role>('view');
  const [lk, setLk] = useState({ recipients: '', days: 7, isPublic: false, role: 'view' as Role });
  const [asGuest, setAsGuest] = useState(false);
  const R: [Role, string][] = [['view', 'Xem'], ['comment', 'Bình luận'], ['edit', 'Sửa'], ['share', 'Chia sẻ'], ['manage', 'Quản lý']];
  return (
    <Page title={'Chia sẻ: ' + item.title} crumbs={[...crumbsFor(rt.app, item.id), { label: 'Chia sẻ' }]} sub={`Phạm vi: ${item.visibility === 'private' ? 'Riêng tư (chỉ người được mời)' : 'Mọi thành viên workspace'}`} actions={<a className="btn" href={itemHref(item.id)}>← Quay lại</a>}>
      {!canShare && <div className="hint warn">Bạn cần quyền Chia sẻ để thay đổi.</div>}
      <div className="cols">
        <div className="card stack"><h2>Người có quyền</h2>
          <label className="row"><input type="checkbox" checked={item.visibility === 'private'} disabled={!canShare} onChange={(e) => run(() => W.setVisibility(rt.app, item.id, e.target.checked ? 'private' : 'workspace'))} />Riêng tư — chỉ người được mời</label>
          <div className="tablewrap"><table><thead><tr><th>Thành viên</th><th>Quyền hiệu lực</th><th>Cấp riêng</th></tr></thead><tbody>
            {members.map((m) => { const g = grants.find((x) => x.principalId === m.userId); return <tr key={m.id}><td>{m.name} <span className="tiny">({roleLabel(m.role)})</span></td><td>{R.find((r) => r[0] === effectiveRole(rt.store, m.userId, item.id))?.[1] ?? 'Không'}</td>
              <td>{canShare ? <select className="field" value={g?.role ?? 'none'} onChange={(e) => run(() => W.grant(rt.app, item.id, m.userId, e.target.value as Role))}><option value="none">—</option>{R.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select> : g?.role}</td></tr>; })}
            {groups.map((gr) => { const g = grants.find((x) => x.principalId === gr.id); return <tr key={gr.id}><td>Nhóm: {gr.name}</td><td /><td>{canShare && <select className="field" value={g?.role ?? 'none'} onChange={(e) => run(() => W.grant(rt.app, item.id, gr.id, e.target.value as Role))}><option value="none">—</option>{R.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}</td></tr>; })}
          </tbody></table></div>
          {canShare && <div className="row"><select className="field fill" value={who} onChange={(e) => setWho(e.target.value)}><option value="">Mời người hoặc nhóm…</option>{members.map((m) => <option key={m.id} value={m.userId}>{m.name}</option>)}{groups.map((g) => <option key={g.id} value={g.id}>Nhóm {g.name}</option>)}</select><select className="field" value={role} onChange={(e) => setRole(e.target.value as Role)}>{R.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><button className="btn primary" disabled={!who} onClick={() => run(() => W.grant(rt.app, item.id, who, role), 'Đã cấp quyền')}>Mời</button></div>}
          <button className="btn ghost" onClick={() => setAsGuest(!asGuest)}>{asGuest ? 'Ẩn' : 'Xem thử như khách'}</button>
          {asGuest && <div className="hint">Khách {members.filter((m) => m.role === 'guest').map((m) => `${m.name}: ${R.find((r) => r[0] === effectiveRole(rt.store, m.userId, item.id))?.[1] ?? 'không thấy tài liệu'}`).join('; ') || '(chưa có khách)'}</div>}
        </div>
        <div className="card stack"><h2>Link chia sẻ</h2>
          {links.map((l) => <div key={l.id} className="row"><div className="fill"><code className="tiny">{location.origin}{location.pathname}#/s/{l.token}</code><div className="tiny">{l.isPublic ? '🌐 Công khai' : l.recipients.length ? 'Chỉ: ' + l.recipients.join(', ') : 'Thành viên'} · {R.find((r) => r[0] === l.role)?.[1]} · {l.revokedAt ? 'ĐÃ THU HỒI' : l.expiresAt ? 'hết hạn ' + new Date(l.expiresAt).toLocaleDateString('vi-VN') : 'không hạn'}</div></div>{!l.revokedAt && canShare && <button className="btn danger" onClick={() => run(() => W.revokeShareLink(rt.app, l.id), 'Đã thu hồi — link ngừng hoạt động')}>Thu hồi</button>}</div>)}
          {canShare && <>
            <input className="field" placeholder="Người nhận (email, cách nhau dấu phẩy) — để trống = thành viên" value={lk.recipients} onChange={(e) => setLk({ ...lk, recipients: e.target.value })} />
            <div className="row"><label className="row">Hết hạn sau <input type="number" className="field" style={{ width: 70 }} value={lk.days} onChange={(e) => setLk({ ...lk, days: +e.target.value })} /> ngày</label><select className="field" value={lk.role} onChange={(e) => setLk({ ...lk, role: e.target.value as Role })}><option value="view">Xem</option><option value="comment">Bình luận</option></select></div>
            <label className="row"><input type="checkbox" checked={lk.isPublic} onChange={(e) => setLk({ ...lk, isPublic: e.target.checked })} />Công khai cho bất kỳ ai có link</label>
            {lk.isPublic && <div className="hint warn">Link công khai cho phép người ngoài xem nội dung trang, ảnh và nội dung nhúng mà bạn có quyền. Nội dung nhúng từ tài liệu riêng tư vẫn bị ẩn.</div>}
            <button className="btn primary" onClick={() => run(() => W.createShareLink(rt.app, item.id, { role: lk.role, recipients: lk.recipients.split(',').map((x) => x.trim()).filter(Boolean), isPublic: lk.isPublic, expiresAt: lk.days ? Date.now() + lk.days * 864e5 : undefined }), 'Đã tạo link')}>Tạo link</button>
          </>}
          <small className="muted">Thu hồi có hiệu lực ngay trên dịch vụ. Máy đang offline chỉ thực thi khi kết nối lại.</small>
        </div>
      </div>
      {item.itemType === 'page' && canShare && <PublishPanel item={item} />}
    </Page>
  );
}

export const _u = [go];
