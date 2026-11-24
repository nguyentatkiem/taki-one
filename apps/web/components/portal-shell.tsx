"use client";
/**
 * Khung cổng đối tác di động (ảnh M33-M40, 390px): đầu trang "TAKI ĐỐI TÁC" + ảnh đại diện, nội dung một cột (max-w-md),
 * thanh 5 tab dưới đáy: Trang chủ, Link, Hoa hồng, Hồ sơ, Hỗ trợ. Chữ ≥16px, vùng chạm ≥44px. Không có thanh bên.
 * PortalHeader: dòng "Mxx · DỮ LIỆU MÔ PHỎNG", tiêu đề lớn, dòng định danh "P-001 · Minh An · PRG-01" (từ phiên, không từ URL).
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, FileText, Home, LogOut, Mail, ShieldCheck, User, WifiOff } from "lucide-react";
import { Button, Field, Input, Modal, ToastProvider, cn } from "@taki/design-system";
import { initials } from "@taki/domain";
import { api } from "@/lib/api";
import { useOnline } from "@/lib/realtime";
import { PortalSessionProvider, usePortal } from "@/lib/portal-session";

export const PORTAL_TABS = [
  { href: "/p", label: "Trang chủ", icon: Home, match: /^\/p(\/join)?\/?$/ },
  { href: "/p/link", label: "Link", icon: FileText, match: /^\/p\/link/ },
  { href: "/p/commission", label: "Hoa hồng", icon: BarChart3, match: /^\/p\/(commission|referrals|statement)/ },
  { href: "/p/profile", label: "Hồ sơ", icon: User, match: /^\/p\/profile/ },
  { href: "/p/support", label: "Hỗ trợ", icon: Mail, match: /^\/p\/support/ }
];

function PortalAvatar({ name, color }: { name: string; color?: string | null }) {
  return (
    <span className="grid h-11 w-11 place-items-center rounded-full bg-primary-soft text-sm font-bold text-primary" style={color ? { color } : undefined} aria-hidden>
      {initials(name)}
    </span>
  );
}

/** Đầu nội dung màn cổng: mã màn + DỮ LIỆU MÔ PHỎNG, tiêu đề, định danh đối tác của phiên. */
export function PortalHeader({ code, title }: { code: string; title: React.ReactNode }) {
  const { me } = usePortal();
  const program = me?.programs.find((p) => p.state === "active") ?? me?.programs[0];
  return (
    <div className="mb-6">
      <p className="text-sm font-bold uppercase tracking-wide text-primary">{code} · {me?.tenant.is_demo ? "Dữ liệu mô phỏng" : "Cổng đối tác"}</p>
      <h1 className="mt-3 text-[30px] font-extrabold leading-tight text-navy">{title}</h1>
      {me ? <p className="mt-4 text-[17px] text-muted">{me.partner.code} · {me.partner.name}{program ? ` · ${program.code}` : ""}</p> : null}
    </div>
  );
}

/** Thẻ trắng nội dung cổng. */
export function PortalCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cn("rounded-2xl border border-border bg-surface p-5 shadow-card", className)}>{children}</section>;
}

/** Nút chính toàn chiều rộng ở đáy nội dung. */
export function PortalPrimary(props: React.ComponentProps<typeof Button>) {
  return <Button variant="primary" size="lg" {...props} className={cn("mt-6 h-14 w-full justify-start px-6 text-[17px]", props.className)} />;
}

/** Xác thực tăng cường trong cổng (đổi tài khoản nhận tiền). */
export function usePortalStepUp() {
  const { me, reload } = usePortal();
  const [open, setOpen] = React.useState(false);
  const [code, setCode] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const after = React.useRef<(() => void) | null>(null);
  const offset = me?.now ? Date.parse(me.now) - Date.now() : 0;
  const valid = Boolean(me?.step_up_valid_until && Date.parse(me.step_up_valid_until) > Date.now() + offset);
  const ensure = (fn: () => void) => {
    if (valid) fn();
    else {
      after.current = fn;
      setOpen(true);
    }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setErr(null);
    try {
      await api.post("/portal/auth/step-up", { code });
      setOpen(false);
      reload();
      const f = after.current;
      after.current = null;
      f?.();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setPending(false);
    }
  };
  const dialog = (
    <Modal open={open} onClose={() => setOpen(false)} title="Xác thực tăng cường" size="sm">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Đổi tài khoản nhận tiền cần xác thực trong 15 phút gần nhất.{me?.mode === "demo" ? " Bản demo: nhập mã 246810." : ""}</p>
        <Field label="Mã xác thực" htmlFor="portal-step-up" error={err}>
          <Input id="portal-step-up" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} invalid={Boolean(err)} className="h-12 text-base" />
        </Field>
        <Button type="submit" variant="primary" loading={pending} className="h-12 w-full" icon={<ShieldCheck className="h-4 w-4" />}>Xác thực</Button>
      </form>
    </Modal>
  );
  return { ensure, dialog, valid };
}

function Inner({ children }: { children: React.ReactNode }) {
  const { me } = usePortal();
  const path = usePathname();
  const online = useOnline();
  const [menu, setMenu] = React.useState(false);
  if (!me) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg" aria-busy="true">
        <div className="flex items-center gap-3 text-muted"><span className="h-3 w-3 animate-pulse rounded-full bg-primary" />Đang tải cổng đối tác…</div>
      </div>
    );
  }
  const logout = async () => {
    await api.post("/portal/auth/logout", {});
    window.location.href = "/login?audience=partner";
  };
  return (
    <div className="min-h-screen bg-bg text-base">
      <header className="sticky top-0 z-30 border-b border-border bg-surface pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-[68px] max-w-md items-center justify-between px-5">
          <Link href="/p" className="flex items-baseline gap-3" aria-label="TAKI Đối tác, về Trang chủ">
            <span className="text-[34px] font-extrabold leading-none text-primary">TAKI</span>
            <span className="text-base font-bold text-navy">ĐỐI TÁC</span>
          </Link>
          <div className="relative">
            <button type="button" onClick={() => setMenu((v) => !v)} aria-expanded={menu} aria-haspopup="menu" aria-label={`Tài khoản ${me.member.display_name}`} className="rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
              <PortalAvatar name={me.member.display_name} color={me.member.avatar_color} />
            </button>
            {menu ? (
              <div role="menu" className="absolute right-0 top-full z-50 mt-2 w-60 rounded-lg border border-border bg-surface p-1.5 text-sm shadow-lg">
                <p className="border-b border-border px-3 py-2 font-semibold text-navy">{me.partner.code} · {me.partner.name}</p>
                <button role="menuitem" type="button" onClick={logout} className="flex min-h-11 w-full items-center gap-2 rounded-md px-3 py-2 text-left text-danger hover:bg-danger-soft"><LogOut className="h-4 w-4" aria-hidden />Đăng xuất</button>
              </div>
            ) : null}
          </div>
        </div>
      </header>
      {!online ? (
        <div role="status" className="mx-auto flex max-w-md items-center gap-2 bg-warning-soft px-5 py-2 text-sm text-warning">
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden />Đang ngoại tuyến: xác nhận bảng kê, đổi tài khoản và gửi yêu cầu cần có mạng; không xếp hàng gửi sau.
        </div>
      ) : null}
      <main id="main" className="mx-auto max-w-md px-5 pb-32 pt-7">{children}</main>
      <nav aria-label="Điều hướng cổng đối tác" className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)]">
        <ul className="mx-auto grid max-w-md grid-cols-5">
          {PORTAL_TABS.map((t) => {
            const active = t.match.test(path);
            const Icon = t.icon;
            return (
              <li key={t.href}>
                <Link href={t.href} aria-current={active ? "page" : undefined} className={cn("flex h-[68px] flex-col items-center justify-center gap-1.5 whitespace-nowrap px-0.5 text-[12px] leading-none min-[390px]:text-[13px]", active ? "font-semibold text-primary" : "text-muted")}>
                  <Icon className="h-6 w-6" aria-hidden />
                  {t.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

export function PortalShell({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <PortalSessionProvider>
        <Inner>{children}</Inner>
      </PortalSessionProvider>
    </ToastProvider>
  );
}
