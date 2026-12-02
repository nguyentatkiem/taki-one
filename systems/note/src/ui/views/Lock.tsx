import React, { useEffect, useRef, useState } from 'react';
import { verifyPin, lockoutMs, type LockConfig } from '../../core/applock';

const read = (): LockConfig | null => { try { return JSON.parse(localStorage.getItem('taki:lock') ?? 'null'); } catch { return null; } };

/** F13 — Màn khóa ứng dụng: che nội dung, mở bằng PIN, tự khóa khi không thao tác. */
export function AppLock() {
  const [cfg, setCfg] = useState(read);
  const [locked, setLocked] = useState(() => !!read());
  const [pin, setPin] = useState('');
  const [fails, setFails] = useState(() => Number(sessionStorage.getItem('taki:lockFails') ?? 0));
  const [wait, setWait] = useState(0);
  const last = useRef(Date.now());
  useEffect(() => {
    const re = () => setCfg(read());
    const lockNow = () => { if (read()) setLocked(true); };
    const act = () => { last.current = Date.now(); };
    window.addEventListener('taki:lockcfg', re); window.addEventListener('taki:lock', lockNow);
    for (const ev of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, act, { passive: true });
    const t = setInterval(() => { const c = read(); if (c && Date.now() - last.current > c.idleMinutes * 60000) setLocked(true); }, 15000);
    return () => { window.removeEventListener('taki:lockcfg', re); window.removeEventListener('taki:lock', lockNow); for (const ev of ['pointerdown', 'keydown', 'wheel']) window.removeEventListener(ev, act); clearInterval(t); };
  }, []);
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait(Math.max(0, wait - 1000)), 1000); return () => clearTimeout(t); }, [wait]);
  if (!cfg || !locked) return null;
  const submit = async () => {
    if (wait > 0) return;
    if (await verifyPin(pin, cfg)) { setLocked(false); setFails(0); sessionStorage.removeItem('taki:lockFails'); setPin(''); last.current = Date.now(); return; }
    const f = fails + 1; setFails(f); sessionStorage.setItem('taki:lockFails', String(f)); setPin(''); setWait(lockoutMs(f));
  };
  return (
    <div className="lockscreen" role="dialog" aria-modal="true" aria-label="Ứng dụng đang khóa">
      <div className="card stack" style={{ width: 340, textAlign: 'center' }}>
        <div className="logo" style={{ margin: '0 auto' }} />
        <h2>TAKI ONE NOTE đang khóa</h2>
        <input className="field" type="password" inputMode="numeric" autoFocus aria-label="Nhập PIN" placeholder="Nhập PIN" value={pin} disabled={wait > 0} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        {fails > 0 && <small className="danger">Sai PIN ({fails} lần){wait > 0 ? ` — thử lại sau ${Math.ceil(wait / 1000)} giây` : ''}</small>}
        <button className="btn primary" disabled={wait > 0 || pin.length < 4} onClick={submit}>Mở khóa</button>
        <small className="muted">Quên PIN: xóa dữ liệu trang web của ứng dụng trong trình duyệt (mất dữ liệu chưa đồng bộ).</small>
      </div>
    </div>
  );
}
