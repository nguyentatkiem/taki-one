import React, { useEffect, useRef, useState } from 'react';
import { verifyPin, lockoutMs, type LockConfig } from '../../core/applock';
import { openVault } from '../../core/vault';
import { verifyTotp } from '../../core/totp';

const saveCfg = (c: LockConfig) => { try { localStorage.setItem('taki:lock', JSON.stringify(c)); } catch { /* */ } };

/** Bước 2 lớp: mã 6 số từ ứng dụng xác thực; ghi nhận bước đã dùng để chống dùng lại. */
async function checkTotp(cfg: LockConfig, code: string) {
  if (!cfg.totp) return true;
  const step = await verifyTotp(cfg.totp.secret, code, Date.now(), cfg.totp.lastStep ?? -1);
  if (step === null) return false;
  const cur = (() => { try { return JSON.parse(localStorage.getItem('taki:lock') ?? 'null'); } catch { return null; } })() ?? cfg;
  saveCfg({ ...cur, totp: { ...cur.totp, lastStep: step } });
  return true;
}

function UnlockForm({ cfg, onPin }: { cfg: LockConfig; onPin(pin: string): Promise<boolean> }) {
  const [pin, setPin] = useState('');
  const [code, setCode] = useState('');
  const [stage, setStage] = useState<'pin' | 'totp'>('pin');
  const [okPin, setOkPin] = useState('');
  const [fails, setFails] = useState(() => Number(sessionStorage.getItem('taki:lockFails') ?? 0));
  const [wait, setWait] = useState(() => lockoutMs(Number(sessionStorage.getItem('taki:lockFails') ?? 0)));
  const [err, setErr] = useState('');
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait(Math.max(0, wait - 1000)), 1000); return () => clearTimeout(t); }, [wait]);
  const fail = (msg: string) => { const f = fails + 1; setFails(f); sessionStorage.setItem('taki:lockFails', String(f)); setWait(lockoutMs(f)); setErr(msg); };
  const submit = async () => {
    if (wait > 0) return;
    if (stage === 'pin') {
      if (!(await verifyPin(pin, cfg))) { setPin(''); return fail('Sai PIN'); }
      if (cfg.totp) { setOkPin(pin); setPin(''); setStage('totp'); setErr(''); return; }
      if (!(await onPin(pin))) return fail('Không mở được dữ liệu');
    } else {
      if (!(await checkTotp(cfg, code))) { setCode(''); return fail('Mã xác thực không đúng hoặc đã dùng'); }
      if (!(await onPin(okPin))) return fail('Không mở được dữ liệu');
    }
    setFails(0); sessionStorage.removeItem('taki:lockFails'); setErr('');
  };
  return (
    <div className="card stack" style={{ width: 340, textAlign: 'center' }}>
      <div className="logo" style={{ margin: '0 auto' }} />
      <h2>TAKI ONE NOTE đang khóa</h2>
      {cfg.vault && <small className="muted">Dữ liệu trên máy được mã hóa — cần PIN để giải mã.</small>}
      {stage === 'pin'
        ? <input className="field" type="password" inputMode="numeric" autoFocus aria-label="Nhập PIN" placeholder="Nhập PIN" value={pin} disabled={wait > 0} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        : <input className="field" inputMode="numeric" autoComplete="one-time-code" autoFocus aria-label="Mã xác thực 2 lớp" placeholder="Mã 6 số từ ứng dụng xác thực" value={code} disabled={wait > 0} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} onKeyDown={(e) => e.key === 'Enter' && submit()} />}
      {fails > 0 && <small className="danger">{err || 'Sai PIN'} ({fails} lần){wait > 0 ? ` — thử lại sau ${Math.ceil(wait / 1000)} giây` : ''}</small>}
      <button className="btn primary" disabled={wait > 0 || (stage === 'pin' ? pin.length < 4 : code.length !== 6)} onClick={submit}>{stage === 'pin' ? 'Mở khóa' : 'Xác nhận'}</button>
      <small className="muted">Quên PIN: xóa dữ liệu trang web của ứng dụng trong trình duyệt (mất dữ liệu chưa đồng bộ{cfg.vault ? '; dữ liệu mã hóa không khôi phục được nếu không có PIN' : ''}).</small>
    </div>
  );
}

/** Màn mở khóa trước khi nạp dữ liệu (khi dữ liệu trên máy được mã hóa). */
export function PreUnlock({ cfg, onOpen }: { cfg: LockConfig; onOpen(key: CryptoKey): void }) {
  return <div className="lockscreen" role="dialog" aria-modal="true" aria-label="Ứng dụng đang khóa"><UnlockForm cfg={cfg} onPin={async (pin) => { const v = await openVault(pin, cfg.vault!); if (!v) return false; onOpen(v.key); return true; }} /></div>;
}

const read = (): LockConfig | null => { try { return JSON.parse(localStorage.getItem('taki:lock') ?? 'null'); } catch { return null; } };

/** F13 — Màn khóa ứng dụng: che nội dung, mở bằng PIN, tự khóa khi không thao tác. */
export function AppLock() {
  const [cfg, setCfg] = useState(read);
  const [locked, setLocked] = useState(() => !!read() && !(window as any).__takiUnlocked);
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
  if (!cfg || !locked) return null;
  return (
    <div className="lockscreen" role="dialog" aria-modal="true" aria-label="Ứng dụng đang khóa">
      <UnlockForm cfg={cfg} onPin={async () => { setLocked(false); last.current = Date.now(); return true; }} />
    </div>
  );
}
