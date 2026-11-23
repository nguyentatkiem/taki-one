"use client";
/**
 * Đăng nhập nhân viên: email + mật khẩu (SSO/People OS khi kết nối); MFA; phục hồi tài khoản; chọn doanh nghiệp khi thuộc nhiều nơi.
 * Lỗi sai thông tin không tiết lộ tài khoản có tồn tại. Khách hàng dùng cổng khách riêng (/portal), không đăng nhập ở đây.
 */
import * as React from "react";
import { Building2, Eye, EyeOff, FileCheck2, KeyRound, Lock, Mail, ShieldCheck, Users } from "lucide-react";
import { Button, Field, Input, Notice, ToastProvider, cn } from "@taki/design-system";
import { api, ApiError } from "@/lib/api";

interface Workspace { tenant_id: string; name: string; short_name: string; is_demo: boolean; kind: string; roles: string[] }
interface DemoInfo { mode: string; users: { email: string; name: string; role: string; note: string }[]; demo_password: string | null; mfa_demo_code: string | null; sso: { enabled: boolean; provider: string | null; reason: string } }

const REMEMBER_KEY = "taki_ocp_last_workspace";

function readRemembered(): { tenant_id: string; name: string } | null {
  try {
    const v = localStorage.getItem(REMEMBER_KEY);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

function Illustration() {
  return (
    <div aria-hidden className="relative mt-10 h-48 w-full max-w-sm">
      <div className="absolute left-0 top-6 h-24 w-48 rounded-2xl bg-white/90 p-4 shadow-xl">
        <div className="h-3 w-32 rounded-full bg-primary/70" />
        <div className="mt-3 h-3 w-24 rounded-full bg-primary/40" />
      </div>
      <div className="absolute left-36 top-0 flex h-20 w-32 items-center justify-center gap-2 rounded-2xl bg-[#3d8bff] shadow-xl">
        <span className="h-3 w-3 rounded-full bg-white" /><span className="h-3 w-3 rounded-full bg-white" /><span className="h-3 w-3 rounded-full bg-white" />
      </div>
      <div className="absolute left-16 top-28 grid h-20 w-24 place-items-center rounded-2xl bg-white/80 text-primary shadow-xl">
        <Users className="h-9 w-9" />
      </div>
    </div>
  );
}

function LoginInner() {
  const [step, setStep] = React.useState<"login" | "mfa" | "workspace" | "recover">("login");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPw, setShowPw] = React.useState(false);
  const [remember, setRemember] = React.useState(true);
  const [tenantHint, setTenantHint] = React.useState<string>("");
  const [remembered, setRemembered] = React.useState<{ tenant_id: string; name: string } | null>(null);
  const [challenge, setChallenge] = React.useState<string | null>(null);
  const [code, setCode] = React.useState("");
  const [workspaces, setWorkspaces] = React.useState<Workspace[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [info, setInfo] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [demo, setDemo] = React.useState<DemoInfo | null>(null);
  const returnTo = React.useRef("/dashboard");

  React.useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    returnTo.current = sp.get("return_to") || "/dashboard";
    const r = readRemembered();
    setRemembered(r);
    if (r) setTenantHint(r.tenant_id);
    api.get<DemoInfo>("/auth/demo-info").then((x) => setDemo(x.data)).catch(() => undefined);
    if (sp.get("step") === "workspace") {
      api.get<Workspace[]>("/me/workspaces").then((x) => { setWorkspaces(x.data); setStep("workspace"); }).catch(() => undefined);
    }
  }, []);

  const finish = (r: { needs_workspace: boolean; workspaces: Workspace[]; return_to?: string }) => {
    if (r.return_to) returnTo.current = r.return_to;
    if (r.needs_workspace) {
      setWorkspaces(r.workspaces);
      setStep("workspace");
      return;
    }
    const w = r.workspaces[0];
    if (w) try { localStorage.setItem(REMEMBER_KEY, JSON.stringify({ tenant_id: w.tenant_id, name: w.name })); } catch { /* bộ nhớ trình duyệt bị chặn */ }
    window.location.href = returnTo.current;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const r = await api.post<{ mfa_required: boolean; challenge_id?: string; needs_workspace: boolean; workspaces: Workspace[]; return_to: string }>("/auth/session", { email, password, remember, tenant_hint: tenantHint || undefined, return_to: returnTo.current });
      if (r.data.mfa_required) {
        setChallenge(r.data.challenge_id ?? null);
        returnTo.current = r.data.return_to;
        setStep("mfa");
      } else finish(r.data);
    } catch (x) {
      setError((x as ApiError).message);
    } finally {
      setPending(false);
    }
  };

  const submitMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const r = await api.post<{ needs_workspace: boolean; workspaces: Workspace[] }>("/auth/mfa", { challenge_id: challenge, code });
      finish(r.data);
    } catch (x) {
      const err = x as ApiError;
      setError(err.message);
      if (err.code === "AUTH_REQUIRED") setStep("login");
    } finally {
      setPending(false);
    }
  };

  const choose = async (w: Workspace) => {
    setPending(true);
    setError(null);
    try {
      await api.post("/auth/select-tenant", { tenant_id: w.tenant_id });
      try { localStorage.setItem(REMEMBER_KEY, JSON.stringify({ tenant_id: w.tenant_id, name: w.name })); } catch { /* bỏ qua */ }
      window.location.href = returnTo.current;
    } catch (x) {
      setError((x as ApiError).message);
      setPending(false);
    }
  };

  const recover = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const r = await api.post<{ message: string }>("/auth/recover", { email });
      setInfo(r.data.message);
    } catch (x) {
      setError((x as ApiError).message);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-bg lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <aside className="hidden flex-col justify-between bg-primary p-12 text-white lg:flex">
        <div>
          <div className="flex items-center gap-3">
            <span className="grid h-12 w-12 place-items-center rounded-xl bg-white/15"><FileCheck2 className="h-7 w-7" aria-hidden /></span>
            <span className="leading-none"><span className="block text-2xl font-extrabold">TAKI</span><span className="block text-sm font-bold tracking-[0.08em] text-white/85">GIAO DỊCH DOANH NGHIỆP</span></span>
          </div>
          <h2 className="mt-14 max-w-md text-[32px] font-extrabold leading-tight">Mỗi giao dịch một hồ sơ, mỗi khoản tiền một nguồn kiểm chứng</h2>
          <p className="mt-4 max-w-md text-[15px] text-white/85">Đơn hàng từ CRM, hợp đồng có phiên bản và ký, lịch thu, khoản thu đã xác nhận, phân bổ, đối soát, hoàn tiền và bàn giao. Bốn trạng thái độc lập; mỗi ngoại lệ có người xử lý.</p>
          <Illustration />
        </div>
        <p className="text-xs text-white/70">Dữ liệu tách biệt theo doanh nghiệp. Mã hoá khi truyền và khi lưu theo cấu hình triển khai.</p>
      </aside>

      <main className="flex items-center justify-center p-5 sm:p-10">
        <div className="w-full max-w-md">
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary text-white"><FileCheck2 className="h-6 w-6" aria-hidden /></span>
            <span className="leading-none text-navy"><span className="block text-xl font-extrabold">TAKI</span><span className="block text-xs font-bold tracking-[0.08em] text-muted">GIAO DỊCH DOANH NGHIỆP</span></span>
          </div>

          {step === "login" ? (
            <>
              <h1 className="text-[28px] font-extrabold leading-tight text-navy">Đăng nhập<br />TAKI Giao dịch</h1>
              <p className="mt-1 text-muted">Đơn hàng · Hợp đồng · Thanh toán</p>
              <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
                <Field label="Công ty" htmlFor="login-company" hint="Nếu bạn thuộc nhiều doanh nghiệp, hệ thống cho chọn không gian sau khi đăng nhập.">
                  <div className="relative">
                    <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                    <select id="login-company" value={tenantHint} onChange={(e) => setTenantHint(e.target.value)} className="h-11 w-full appearance-none rounded-md border border-border-strong bg-surface pl-9 pr-3 text-sm focus:border-primary focus:outline-none">
                      <option value="">Tự xác định theo tài khoản</option>
                      {remembered ? <option value={remembered.tenant_id}>{remembered.name}</option> : null}
                    </select>
                  </div>
                </Field>
                <Field label="Email công ty" htmlFor="login-email" required>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                    <Input id="login-email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-11 pl-9" placeholder="ten@congty.vn" />
                  </div>
                </Field>
                <Field label="Mật khẩu" htmlFor="login-password" required>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                    <Input id="login-password" type={showPw ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="h-11 pl-9 pr-11" />
                    <button type="button" onClick={() => setShowPw((v) => !v)} className="absolute right-1 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-md text-muted hover:bg-subtle" aria-label={showPw ? "Ẩn mật khẩu" : "Hiện mật khẩu"}>
                      {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </Field>
                <div className="flex items-center justify-between text-sm">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="h-4 w-4 accent-[var(--color-primary)]" />Ghi nhớ đăng nhập</label>
                  <button type="button" onClick={() => { setStep("recover"); setError(null); setInfo(null); }} className="font-semibold text-primary hover:underline">Quên mật khẩu?</button>
                </div>
                {error ? <Notice tone="danger">{error}</Notice> : null}
                <Button type="submit" variant="primary" size="lg" className="w-full" loading={pending} disabledReason={!email || !password ? "Nhập email và mật khẩu" : null}>Đăng nhập</Button>
                <div className="flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-border" />hoặc<span className="h-px flex-1 bg-border" /></div>
                <Button type="button" size="lg" className="w-full" icon={<Users className="h-4 w-4" />} disabledReason={demo && !demo.sso.enabled ? demo.sso.reason : null}>Đăng nhập bằng SSO</Button>
                <p className="text-center text-sm text-muted">Khách hàng xem hồ sơ và thanh toán tại <a href="/portal/login" className="font-semibold text-primary hover:underline">cổng khách hàng</a>.</p>
              </form>
            </>
          ) : null}

          {step === "mfa" ? (
            <>
              <span className="grid h-12 w-12 place-items-center rounded-xl bg-primary-soft text-primary"><ShieldCheck className="h-6 w-6" aria-hidden /></span>
              <h1 className="mt-4 text-2xl font-extrabold text-navy">Xác thực hai bước</h1>
              <p className="mt-1 text-sm text-muted">Nhập mã 6 số từ ứng dụng xác thực của bạn.{demo?.mfa_demo_code ? ` Bản demo: ${demo.mfa_demo_code}.` : ""}</p>
              <form onSubmit={submitMfa} className="mt-6 space-y-4">
                <Field label="Mã xác thực" htmlFor="mfa-code" required>
                  <Input id="mfa-code" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 8))} className="h-12 text-center text-xl tracking-[0.5em]" />
                </Field>
                {error ? <Notice tone="danger">{error}</Notice> : null}
                <Button type="submit" variant="primary" size="lg" className="w-full" loading={pending} disabledReason={code.length < 6 ? "Nhập đủ 6 số" : null}>Xác nhận</Button>
                <button type="button" onClick={() => setStep("login")} className="w-full text-sm text-primary hover:underline">Quay lại đăng nhập</button>
              </form>
            </>
          ) : null}

          {step === "workspace" ? (
            <>
              <h1 className="text-2xl font-extrabold text-navy">Chọn không gian làm việc</h1>
              <p className="mt-1 text-sm text-muted">Tài khoản của bạn tham gia nhiều doanh nghiệp. Dữ liệu mỗi doanh nghiệp tách biệt, không gộp chung.</p>
              <ul className="mt-6 space-y-3">
                {workspaces.map((w) => (
                  <li key={w.tenant_id}>
                    <button type="button" onClick={() => choose(w)} disabled={pending} className="flex w-full items-center gap-3 rounded-lg border border-border bg-surface p-4 text-left shadow-card hover:border-primary">
                      <span className="grid h-11 w-11 place-items-center rounded-lg bg-primary-soft text-primary"><Building2 className="h-5 w-5" aria-hidden /></span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold text-navy">{w.name}</span>
                        <span className="block text-xs text-muted">{w.kind === "guest" ? "Khách được mời" : "Thành viên"} · {w.roles.join(", ")}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {error ? <Notice tone="danger" className="mt-4">{error}</Notice> : null}
            </>
          ) : null}

          {step === "recover" ? (
            <>
              <span className="grid h-12 w-12 place-items-center rounded-xl bg-primary-soft text-primary"><KeyRound className="h-6 w-6" aria-hidden /></span>
              <h1 className="mt-4 text-2xl font-extrabold text-navy">Phục hồi tài khoản</h1>
              <p className="mt-1 text-sm text-muted">Nhập email công ty. Nếu email thuộc một tài khoản đang hoạt động, bạn sẽ nhận hướng dẫn đặt lại mật khẩu.</p>
              <form onSubmit={recover} className="mt-6 space-y-4">
                <Field label="Email công ty" htmlFor="rec-email" required>
                  <Input id="rec-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
                </Field>
                {info ? <Notice tone="info">{info}</Notice> : null}
                {error ? <Notice tone="danger">{error}</Notice> : null}
                <Button type="submit" variant="primary" size="lg" className="w-full" loading={pending} disabledReason={!email ? "Nhập email" : null}>Gửi hướng dẫn</Button>
                <button type="button" onClick={() => setStep("login")} className="w-full text-sm text-primary hover:underline">Quay lại đăng nhập</button>
              </form>
            </>
          ) : null}

          {demo?.mode === "demo" && step === "login" ? (
            <details className="mt-8 rounded-lg border border-dashed border-border-strong bg-surface p-4 text-sm">
              <summary className="cursor-pointer font-semibold text-navy">Tài khoản minh hoạ (bản demo)</summary>
              <p className="mt-2 text-muted">Mật khẩu chung: <code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-navy">{demo.demo_password}</code>{demo.mfa_demo_code ? <> · Mã xác thực: <code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-navy">{demo.mfa_demo_code}</code></> : null}</p>
              <ul className="mt-3 space-y-1.5">
                {demo.users.map((u) => (
                  <li key={u.email}>
                    <button type="button" onClick={() => { setEmail(u.email); setPassword(demo.demo_password ?? ""); }} className={cn("w-full rounded-md px-2 py-1.5 text-left hover:bg-subtle")}>
                      <span className="font-semibold text-navy">{u.name}</span> <span className="text-muted">· {u.role}</span>
                      <span className="block text-xs text-muted">{u.email}{u.note ? ` · ${u.note}` : ""}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <ToastProvider>
      <LoginInner />
    </ToastProvider>
  );
}
