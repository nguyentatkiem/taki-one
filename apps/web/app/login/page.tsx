"use client";
/**
 * Đăng nhập và chọn doanh nghiệp. Không sidebar. Bản demo đăng nhập bằng email người dùng minh hoạ;
 * SSO khoá kèm lý do; lỗi không tiết lộ tài khoản có tồn tại; người thuộc nhiều doanh nghiệp phải chọn rõ ràng.
 */
import * as React from "react";
import { Building2, ChevronRight, KeyRound, Mail, ShieldCheck } from "lucide-react";
import { Button, Field, Input, Notice } from "@taki/design-system";
import { api, ApiError } from "@/lib/api";

interface DemoUsers { mode: string; users: { email: string; label: string; name: string; tenant: string }[]; sso: { enabled: boolean; reason: string } }
interface Ws { tenant_id: string; name: string; is_demo: boolean; roles: string[] }

function safeReturn(v: string | null): string {
  if (!v || !v.startsWith("/") || v.startsWith("//") || v.startsWith("/api")) return "/overview";
  return v;
}

export default function LoginPage() {
  const [email, setEmail] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [demo, setDemo] = React.useState<DemoUsers | null>(null);
  const [ws, setWs] = React.useState<Ws[] | null>(null);
  const [returnTo, setReturnTo] = React.useState("/overview");

  React.useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    setReturnTo(safeReturn(sp.get("return_to")));
    api.get<DemoUsers>("/auth/demo-users").then((r) => setDemo(r.data)).catch(() => undefined);
    if (sp.get("step") === "workspace") api.get<Ws[]>("/me/workspaces").then((r) => setWs(r.data)).catch(() => undefined);
  }, []);

  const login = async (e?: React.FormEvent, override?: string) => {
    e?.preventDefault();
    const em = (override ?? email).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
      setErr("Email chưa đúng định dạng");
      return;
    }
    setPending(true);
    setErr(null);
    try {
      const r = await api.post<{ needs_workspace: boolean; workspaces: Ws[]; return_to: string }>("/auth/session", { email: em, return_to: returnTo });
      if (r.data.needs_workspace) setWs(r.data.workspaces);
      else window.location.href = r.data.return_to;
    } catch (x) {
      setErr((x as ApiError).message);
    } finally {
      setPending(false);
    }
  };

  const choose = async (id: string) => {
    setPending(true);
    try {
      await api.post("/auth/select-tenant", { tenant_id: id });
      window.location.href = returnTo;
    } catch (x) {
      setErr((x as ApiError).message);
      setPending(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-bg px-4 py-10">
      <div className="grid w-full max-w-5xl overflow-hidden rounded-2xl border border-border bg-surface shadow-xl md:grid-cols-2">
        <section className="relative hidden flex-col justify-between bg-primary-soft p-10 md:flex">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-primary text-xl font-black text-white">T</span>
            <span className="text-xl font-extrabold text-navy">TAKI PEOPLE OS</span>
          </div>
          <svg viewBox="0 0 320 220" className="my-8 w-full" aria-hidden>
            <rect x="20" y="30" width="120" height="80" rx="10" fill="#fff" stroke="#DDE5EF" />
            <rect x="160" y="10" width="140" height="110" rx="10" fill="#fff" stroke="#DDE5EF" />
            <rect x="60" y="130" width="200" height="70" rx="10" fill="#fff" stroke="#DDE5EF" />
            <polyline points="175,95 205,70 235,80 280,40" fill="none" stroke="#0176D3" strokeWidth="4" strokeLinecap="round" /><circle cx="280" cy="40" r="6" fill="#00B8D9" />
            <rect x="35" y="75" width="14" height="22" rx="2" fill="#0176D3" /><rect x="55" y="60" width="14" height="37" rx="2" fill="#032D60" /><rect x="75" y="68" width="14" height="29" rx="2" fill="#6F4BC3" />
            <circle cx="100" cy="165" r="16" fill="#EAF4FD" stroke="#0176D3" strokeWidth="3" /><rect x="130" y="155" width="110" height="8" rx="4" fill="#DDE5EF" /><rect x="130" y="170" width="80" height="8" rx="4" fill="#DDE5EF" />
          </svg>
          <div>
            <p className="text-2xl font-bold leading-snug text-navy">Từ log công tới phiếu lương: mỗi con số có nguồn, công thức, người kiểm tra và dấu vết phê duyệt.</p>
            <ul className="mt-4 space-y-2 text-sm text-text">
              <li className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" />Người lập, người kiểm tra, người duyệt tách biệt; duyệt gắn đúng phiên bản bảng lương</li>
              <li className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" />Nhân viên chỉ xem của mình; lương và định danh chỉ hiện với người có quyền</li>
            </ul>
          </div>
        </section>
        <section className="p-8 md:p-10">
          {!ws ? (
            <>
              <h1 className="text-2xl font-extrabold text-navy">Đăng nhập</h1>
              <p className="mt-1 text-sm text-muted">Dùng tài khoản doanh nghiệp được cấp.</p>
              <div className="mt-6">
                <Button className="w-full" icon={<KeyRound className="h-4 w-4" />} disabledReason={demo && !demo.sso.enabled ? demo.sso.reason : null}>Đăng nhập bằng SSO doanh nghiệp</Button>
              </div>
              <div className="my-5 flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-border" />hoặc email<span className="h-px flex-1 bg-border" /></div>
              <form onSubmit={login} className="space-y-4" noValidate>
                <Field label="Email công việc" htmlFor="email" error={err}>
                  <Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} invalid={Boolean(err)} placeholder="ten@congty.vn" />
                </Field>
                <Button type="submit" variant="primary" className="w-full" size="lg" loading={pending} icon={<Mail className="h-4 w-4" />}>Tiếp tục</Button>
                <p className="text-center text-xs text-muted">Quên quyền truy cập? Liên hệ quản trị doanh nghiệp để được cấp lại.</p>
              </form>
              {demo?.users.length ? (
                <div className="mt-8">
                  <Notice tone="info" title="Bản demo: chọn nhanh người dùng minh hoạ">Không cần mật khẩu. 120 nhân sự giả định; không kết nối máy chấm công, thuế, BH hay ngân hàng thật.</Notice>
                  <ul className="mt-3 grid gap-1.5">
                    {demo.users.map((u) => (
                      <li key={u.email}>
                        <button type="button" onClick={() => { setEmail(u.email); void login(undefined, u.email); }} className="flex w-full items-center justify-between rounded-md border border-border px-3 py-2 text-left text-sm hover:border-primary/50 hover:bg-primary-soft/40">
                          <span><span className="font-semibold text-navy">{u.name}</span><span className="block text-xs text-muted">{u.label} · {u.email}</span></span>
                          <ChevronRight className="h-4 w-4 text-muted" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <h1 className="text-2xl font-extrabold text-navy">Chọn doanh nghiệp</h1>
              <p className="mt-1 text-sm text-muted">Tài khoản của bạn thuộc nhiều doanh nghiệp. Dữ liệu từng doanh nghiệp được tách riêng, không gộp.</p>
              <ul className="mt-6 space-y-2">
                {ws.map((w) => (
                  <li key={w.tenant_id}>
                    <button type="button" disabled={pending} onClick={() => choose(w.tenant_id)} className="flex w-full items-center gap-3 rounded-lg border border-border px-4 py-3 text-left hover:border-primary/50 hover:bg-primary-soft/40 disabled:opacity-60">
                      <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-soft text-primary"><Building2 className="h-5 w-5" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-navy">{w.name}</span>
                        <span className="block text-xs text-muted">{w.roles.join(", ")}</span>
                      </span>
                      <ChevronRight className="h-4 w-4 text-muted" />
                    </button>
                  </li>
                ))}
              </ul>
              {err ? <p className="mt-3 text-sm text-danger">{err}</p> : null}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
