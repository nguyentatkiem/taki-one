import { Button, Field, Input } from '@tva/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError } from '../lib/api';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  return (
    <div className="flex min-h-dvh items-center justify-center bg-app p-4">
      <form
        className="w-full max-w-sm rounded-card border border-line bg-surface p-6 shadow-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setErr(null);
          try {
            await api.post('/auth/login', { email, password });
            await qc.invalidateQueries({ queryKey: ['me'] });
            nav('/overview', { replace: true });
          } catch (e2) {
            setErr(e2 as ApiError);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="mb-6 flex items-center gap-2">
          <span className="flex size-9 items-center justify-center rounded-lg bg-primary text-white">
            <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden><path d="M7 4.5v15l12-7.5z" /></svg>
          </span>
          <div>
            <p className="font-bold">TAKI VIDEO AGENT</p>
            <p className="text-[13px] text-muted">Hệ thống điều hành video AI</p>
          </div>
        </div>
        <div className="space-y-4">
          <Field label="Email" htmlFor="email" required error={err?.field_errors?.email}>
            <Input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <Field label="Mật khẩu" htmlFor="password" required error={err?.field_errors?.password}>
            <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          {err && !err.field_errors && <p role="alert" className="rounded-input bg-red-50 px-3 py-2 text-[13px] text-danger">{err.message}</p>}
          <Button type="submit" variant="primary" className="w-full" loading={busy}>Đăng nhập</Button>
        </div>
      </form>
    </div>
  );
}
