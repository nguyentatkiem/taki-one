"use client";
/**
 * Đăng nhập cổng khách bằng magic link (đặc tả mục 11): nhập email nhận link (phản hồi giống nhau, không lộ email có quyền);
 * bản demo: chọn khách minh hoạ để lấy link (hiển thị thay cho email, không gửi email). Mở link ?token=... → tạo phiên khách.
 */
import * as React from "react";
import { KeyRound, Link2, Mail, ShieldCheck } from "lucide-react";
import { Button, Field, Input, Notice } from "@taki/design-system";
import { portalApi } from "@/components/g5-portal";
import { ApiError } from "@/lib/api";
import { timeOf } from "@/lib/format";

interface DemoPortalUser { email: string; name: string; customer: string; note: string }

function safeNext(v: string | null): string {
  if (!v || !v.startsWith("/portal") || v.startsWith("//") || v.includes("\\") || v.startsWith("/portal/login")) return "/portal";
  return v;
}

export default function PortalLoginPage() {
  const [stage, setStage] = React.useState<"form" | "verifying" | "invalid">("form");
  const [email, setEmail] = React.useState("");
  const [info, setInfo] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [demo, setDemo] = React.useState<DemoPortalUser[]>([]);
  const [link, setLink] = React.useState<{ path: string; url: string; expires_at: string; name: string } | null>(null);
  const [linkBusy, setLinkBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const next = React.useRef("/portal");

  React.useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    next.current = safeNext(sp.get("next"));
    const token = sp.get("token");
    fetch("/api/v1/auth/demo-info", { cache: "no-store" }).then((r) => r.json()).then((b) => setDemo(b?.data?.portal_users ?? [])).catch(() => undefined);
    if (token) {
      setStage("verifying");
      // Bỏ token khỏi thanh địa chỉ ngay (không lưu vào lịch sử)
      window.history.replaceState(null, "", "/portal/login");
      portalApi
        .post<{ next: string }>("/auth/magic", { token })
        .then(() => window.location.replace(next.current))
        .catch((e: ApiError) => {
          setStage("invalid");
          setError(e.message);
        });
    }
  }, []);

  const requestLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setInfo(null);
    try {
      const r = await portalApi.post<{ message: string }>("/auth/request-link", { email: email.trim() });
      setInfo(r.data.message);
    } catch (x) {
      setInfo((x as Error).message);
    } finally {
      setPending(false);
    }
  };

  const demoLink = async (u: DemoPortalUser) => {
    setLinkBusy(u.email);
    setError(null);
    try {
      const r = await portalApi.post<{ path: string; url: string; expires_at: string; display_name: string }>("/auth/demo-link", { email: u.email });
      setLink({ path: r.data.path, url: r.data.url, expires_at: r.data.expires_at, name: r.data.display_name });
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setLinkBusy(null);
    }
  };

  if (stage === "verifying") {
    return (
      <div role="status" className="mx-auto mt-10 max-w-md rounded-xl border border-border bg-surface p-6 text-center shadow-card">
        <ShieldCheck className="mx-auto h-8 w-8 text-primary" aria-hidden />
        <p className="mt-3 text-lg font-bold text-navy">Đang kiểm tra link đăng nhập…</p>
        <p className="mt-1 text-muted">Link chỉ dùng được một lần và hết hạn sau 30 phút.</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-[28px] font-extrabold leading-tight text-navy md:text-[36px]">Đăng nhập cổng khách</h1>
      <p className="mt-2 text-muted">Xem đơn hàng, hợp đồng, yêu cầu thanh toán và chứng từ được chia sẻ với bạn. Không dùng mật khẩu: hệ thống gửi link đăng nhập một lần.</p>

      {stage === "invalid" ? (
        <Notice tone="danger" title="Không đăng nhập được" className="mt-5">
          {error ?? "Link đăng nhập không hợp lệ, đã dùng hoặc đã hết hạn."} Hãy yêu cầu link mới bên dưới hoặc liên hệ đầu mối phụ trách.
        </Notice>
      ) : null}

      <section className="mt-6 rounded-xl border border-border bg-surface p-5 shadow-card md:p-6" aria-labelledby="lk-email">
        <h2 id="lk-email" className="flex items-center gap-2 text-lg font-bold text-navy"><Mail className="h-5 w-5 text-primary" aria-hidden />Nhận link qua email</h2>
        <form onSubmit={requestLink} className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field label="Email đã đăng ký với TAKI" htmlFor="portal-email" className="flex-1">
            <Input id="portal-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-12 text-base" placeholder="ten@congty.vn" />
          </Field>
          <Button type="submit" variant="primary" size="lg" loading={pending} disabledReason={email.includes("@") ? null : "Nhập email hợp lệ"}>Gửi link đăng nhập</Button>
        </form>
        {info ? <p role="status" className="mt-3 rounded-lg bg-primary-soft px-4 py-3 text-navy">{info}</p> : null}
      </section>

      {demo.length ? (
        <section className="mt-6 rounded-xl border border-border bg-surface p-5 shadow-card md:p-6" aria-labelledby="lk-demo">
          <h2 id="lk-demo" className="flex items-center gap-2 text-lg font-bold text-navy"><KeyRound className="h-5 w-5 text-primary" aria-hidden />Khách minh hoạ (bản demo)</h2>
          <p className="mt-1 text-sm text-muted">Bản demo chưa kết nối email: chọn khách để xem link đăng nhập mà khách sẽ nhận. Hệ thống KHÔNG gửi email.</p>
          {error && stage !== "invalid" ? <p role="alert" className="mt-3 text-sm text-danger">{error}</p> : null}
          <ul className="mt-4 divide-y divide-border rounded-lg border border-border">
            {demo.map((u) => (
              <li key={u.email} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-semibold text-navy">{u.name} · {u.customer}</p>
                  <p className="text-sm text-muted">{u.note}</p>
                </div>
                <Button size="lg" onClick={() => demoLink(u)} loading={linkBusy === u.email} icon={<Link2 className="h-4 w-4" />}>Lấy link đăng nhập</Button>
              </li>
            ))}
          </ul>
          {link ? (
            <div className="mt-4 rounded-lg border border-primary/30 bg-primary-soft p-4" role="status">
              <p className="font-semibold text-navy">Link đăng nhập cho {link.name}</p>
              <p className="mt-1 text-sm text-muted">Dùng một lần · hết hạn lúc {timeOf(link.expires_at)} · hiển thị thay cho email trong bản demo.</p>
              <p className="mt-2 break-all rounded-md bg-surface px-3 py-2 font-mono text-xs text-navy">{link.url}</p>
              <a href={link.path} className="mt-3 inline-flex min-h-[48px] items-center justify-center rounded-md bg-primary px-5 font-semibold text-white hover:bg-primary-strong">Mở link đăng nhập</a>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
