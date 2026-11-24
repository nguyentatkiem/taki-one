"use client";
/**
 * Đăng nhập hai loại phiên TÁCH BIỆT (đặc tả mục 13):
 * - Nhân viên (SSO nhân viên ở bản thật): /api/v1/auth/session → phiên staff, MFA khi tài khoản bật, chọn doanh nghiệp nếu thuộc nhiều nơi.
 * - Đối tác: /api/v1/portal/auth/session → phiên partner, chỉ vào cổng /p.
 * Lỗi sai thông tin dùng cùng thông điệp (không lộ tài khoản tồn tại). return_to chỉ nhận đường dẫn nội bộ.
 * Không lưu mật khẩu hay định danh nhạy cảm vào bộ nhớ trình duyệt.
 */
import * as React from "react";
import { Eye, EyeOff, Handshake, KeyRound, ShieldCheck, Users } from "lucide-react";
import { Button, Field, Input, Notice, SegmentedControl, cn } from "@taki/design-system";
import { api } from "@/lib/api";

interface DemoUser { email: string; name: string; role: string; note: string }
interface DemoInfo { mode: string; users: DemoUser[]; partner_users: DemoUser[]; demo_password: string | null; mfa_demo_code: string | null; sso: { enabled: boolean; reason: string } }
interface Workspace { tenant_id: string; name: string; short_name: string; roles: string[] }

function safePath(v: string | null, fallback: string): string {
  if (!v || !v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /^\/(api|_next)\b/.test(v)) return fallback;
  return v;
}

function LoginInner() {
  const [audience, setAudience] = React.useState<"staff" | "partner">("staff");
  const [step, setStep] = React.useState<"login" | "mfa" | "workspace">("login");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPw, setShowPw] = React.useState(false);
  const [challenge, setChallenge] = React.useState<string | null>(null);
  const [code, setCode] = React.useState("");
  const [workspaces, setWorkspaces] = React.useState<Workspace[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [demo, setDemo] = React.useState<DemoInfo | null>(null);
  const returnTo = React.useRef<string | null>(null);

  React.useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    if (sp.get("audience") === "partner") setAudience("partner");
    returnTo.current = sp.get("return_to");
    api.get<DemoInfo>("/auth/demo-info").then((x) => setDemo(x.data)).catch(() => undefined);
    if (sp.get("step") === "workspace") api.get<Workspace[]>("/me/workspaces").then((x) => { setWorkspaces(x.data); setStep("workspace"); }).catch(() => undefined);
  }, []);

  const go = (fallback: string) => {
    window.location.href = safePath(returnTo.current, fallback);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      if (audience === "partner") {
        await api.post("/portal/auth/session", { email, password });
        if (returnTo.current && !returnTo.current.startsWith("/p")) returnTo.current = null;
        go("/p");
        return;
      }
      const r = await api.post<{ mfa_required: boolean; challenge_id?: string; needs_workspace: boolean; workspaces: Workspace[] }>("/auth/session", { email, password });
      if (r.data.mfa_required) {
        setChallenge(r.data.challenge_id ?? null);
        setStep("mfa");
      } else if (r.data.needs_workspace) {
        setWorkspaces(r.data.workspaces);
        setStep("workspace");
      } else {
        if (returnTo.current?.startsWith("/p")) returnTo.current = null;
        go("/dashboard");
      }
    } catch (x) {
      setError((x as Error).message);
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
      if (r.data.needs_workspace) {
        setWorkspaces(r.data.workspaces);
        setStep("workspace");
      } else go("/dashboard");
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setPending(false);
    }
  };

  const pickWorkspace = async (id: string) => {
    setPending(true);
    try {
      await api.post("/auth/select-tenant", { tenant_id: id });
      go("/dashboard");
    } catch (x) {
      setError((x as Error).message);
      setPending(false);
    }
  };

  const list = audience === "partner" ? demo?.partner_users ?? [] : demo?.users ?? [];

  return (
    <div className="grid min-h-screen bg-bg lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden overflow-hidden bg-navy p-12 text-white lg:flex lg:flex-col">
        <p className="text-[40px] font-extrabold leading-none text-white">TAKI</p>
        <p className="mt-2 text-sm font-bold tracking-wide text-white/80">10 · PARTNER OS</p>
        <h1 className="mt-16 max-w-md text-[34px] font-extrabold leading-tight">Đối tác, cộng tác viên và affiliate trên một sổ hoa hồng có nguồn.</h1>
        <ul className="mt-8 space-y-4 text-[15px] text-white/85">
          <li className="flex gap-3"><Handshake className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />Ghi nhận người giới thiệu theo bằng chứng và phiên bản chính sách.</li>
          <li className="flex gap-3"><KeyRound className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />Hoa hồng tính từ tiền thu đã đối soát, sổ bút toán không sửa.</li>
          <li className="flex gap-3"><ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />Lệnh chi tách người lập và người duyệt, chỉ kết quả xác minh mới là đã chi.</li>
        </ul>
        <p className="mt-auto text-xs text-white/60">Nguồn rõ · Tính đúng · Chỉ có đối soát</p>
      </aside>
      <main className="flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-md">
          <p className="text-[34px] font-extrabold leading-none text-primary lg:hidden">TAKI</p>
          <h2 className="mt-4 text-[28px] font-extrabold text-navy">Đăng nhập</h2>
          {step === "login" ? (
            <>
              <div className="mt-5">
                <SegmentedControl label="Loại tài khoản" value={audience} onChange={(v) => { setAudience(v); setError(null); }} options={[{ key: "staff", label: "Nhân viên" }, { key: "partner", label: "Đối tác" }]} />
              </div>
              <p className="mt-3 text-sm text-muted">{audience === "partner" ? "Cổng đối tác: chỉ xem link, khách được ghi nhận, hoa hồng và bảng kê của chính bạn." : demo?.sso.enabled ? "Đăng nhập bằng SSO doanh nghiệp." : "Tài khoản nhân viên. SSO chưa kết nối ở bản demo."}</p>
              <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
                <Field label="Email" htmlFor="email">
                  <Input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className="h-12 text-base" required />
                </Field>
                <Field label="Mật khẩu" htmlFor="password">
                  <div className="relative">
                    <Input id="password" type={showPw ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="h-12 pr-12 text-base" required />
                    <button type="button" onClick={() => setShowPw((v) => !v)} className="absolute right-1 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-md text-muted hover:bg-subtle" aria-label={showPw ? "Ẩn mật khẩu" : "Hiện mật khẩu"}>
                      {showPw ? <EyeOff className="h-5 w-5" aria-hidden /> : <Eye className="h-5 w-5" aria-hidden />}
                    </button>
                  </div>
                </Field>
                {error ? <Notice tone="danger">{error}</Notice> : null}
                <Button type="submit" variant="primary" loading={pending} className="h-12 w-full text-base">{audience === "partner" ? "Vào cổng đối tác" : "Đăng nhập"}</Button>
              </form>
            </>
          ) : null}
          {step === "mfa" ? (
            <form onSubmit={submitMfa} className="mt-6 space-y-4">
              <p className="text-sm text-muted">Nhập mã xác thực hai bước.{demo?.mfa_demo_code ? ` Bản demo: ${demo.mfa_demo_code}.` : ""}</p>
              <Field label="Mã xác thực" htmlFor="mfa">
                <Input id="mfa" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className="h-12 text-base" />
              </Field>
              {error ? <Notice tone="danger">{error}</Notice> : null}
              <Button type="submit" variant="primary" loading={pending} className="h-12 w-full text-base">Xác thực</Button>
            </form>
          ) : null}
          {step === "workspace" ? (
            <div className="mt-6 space-y-3">
              <p className="text-sm text-muted">Chọn doanh nghiệp để làm việc.</p>
              {workspaces.map((w) => (
                <button key={w.tenant_id} type="button" disabled={pending} onClick={() => pickWorkspace(w.tenant_id)} className="flex min-h-14 w-full items-center justify-between rounded-xl border border-border bg-surface px-4 text-left hover:border-primary">
                  <span className="font-semibold text-navy">{w.name}</span>
                  <span className="text-xs text-muted">{w.roles.join(", ")}</span>
                </button>
              ))}
              {error ? <Notice tone="danger">{error}</Notice> : null}
            </div>
          ) : null}
          {step === "login" && demo?.mode === "demo" && list.length ? (
            <section className="mt-8 rounded-xl border border-border bg-surface p-4" aria-label="Tài khoản minh hoạ">
              <p className="flex items-center gap-2 text-sm font-semibold text-navy"><Users className="h-4 w-4" aria-hidden />Tài khoản minh hoạ · mật khẩu {demo.demo_password}{audience === "staff" && demo.mfa_demo_code ? ` · MFA ${demo.mfa_demo_code}` : ""}</p>
              <ul className="mt-3 max-h-72 space-y-1 overflow-y-auto">
                {list.map((u) => (
                  <li key={u.email}>
                    <button type="button" onClick={() => { setEmail(u.email); setPassword(demo.demo_password ?? ""); }} className={cn("w-full rounded-lg px-3 py-2 text-left hover:bg-subtle", email === u.email && "bg-primary-soft")}>
                      <span className="block text-sm font-semibold text-navy">{u.name} · <span className="font-normal text-muted">{u.role}</span></span>
                      <span className="block text-xs text-muted">{u.email} · {u.note}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return <LoginInner />;
}
