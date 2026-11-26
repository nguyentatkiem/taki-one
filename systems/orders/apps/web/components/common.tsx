"use client";
/**
 * Component dùng chung của TAKI Đơn hàng · Hợp đồng · Thanh toán.
 * Người (Avatar, PersonLabel, MemberPicker), trạng thái (StatusPill, FourStatus), tiền (Money, MoneyRows), nguồn (SourceRef, DatasetBadge,
 * NotConnected), lỗi phiên bản (VersionConflict), điều kiện thiếu (MissingList), xác thực lại (useStepUp), xác nhận thao tác rủi ro cao
 * (RiskConfirm: xem trước đúng người nhận/số tiền/bản tài liệu), nháp ngoại tuyến (useOfflineDraft).
 * Màu trạng thái luôn kèm chữ; không dựa chỉ vào màu xanh để suy ra đã hoàn tất.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Ban, Check, Hash, PlugZap, Search, ShieldCheck, X } from "lucide-react";
import { Button, Field, Input, Modal, StatusBadge, Textarea, cn } from "@taki/design-system";
import { CONTRACT_STATUS, EFFECTIVE_STATUS, FULFILLMENT_STATUS, ORDER_STATUS, PAYMENT_STATUS, type Tone } from "@taki/contracts";
import { initials } from "@taki/domain";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { dmy, money, moneyShort, timeOf } from "@/lib/format";

export interface MemberLite {
  id: string;
  display_name: string;
  full_name: string;
  title?: string | null;
  team_id?: string | null;
  avatar_color?: string | null;
  status?: string;
}

// ---------------------------------------------------------------- Người

export function Avatar({ member, size = 36 }: { member: Partial<MemberLite> | null | undefined; size?: number }) {
  const name = member?.full_name ?? member?.display_name ?? "?";
  const short = member?.display_name ?? name;
  return (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-full bg-primary-soft font-bold text-primary" style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.36)) }} title={name}>
      {initials(short)}
    </span>
  );
}

export function PersonLabel({ member, sub, size = 32 }: { member: MemberLite | null | undefined; sub?: React.ReactNode; size?: number }) {
  if (!member) return <span className="text-sm text-muted">Chưa xác định</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar member={member} size={size} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-navy">{member.display_name}</span>
        {sub !== undefined ? <span className="block truncate text-xs text-muted">{sub}</span> : member.title ? <span className="block truncate text-xs text-muted">{member.title}</span> : null}
      </span>
    </span>
  );
}

/** Bộ chọn người (role= lọc theo vai trò, ví dụ "finance"). */
export function MemberPicker({ value, onChange, role, placeholder = "Tìm theo tên…", exclude = [], label, id, invalid }: { value: MemberLite | null; onChange: (v: MemberLite | null) => void; role?: string; placeholder?: string; exclude?: string[]; label?: string; id?: string; invalid?: boolean }) {
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<MemberLite[]>([]);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      api.get<MemberLite[]>(`/members/picker?q=${encodeURIComponent(q)}${role ? `&role=${encodeURIComponent(role)}` : ""}`).then((r) => setItems(r.data)).catch(() => setItems([]));
    }, 180);
    return () => clearTimeout(t);
  }, [q, open, role]);
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  return (
    <div ref={ref} className="relative">
      <div className={cn("flex min-h-11 items-center gap-2 rounded-lg border bg-surface px-2 py-1.5", invalid ? "border-danger" : "border-border-strong", "focus-within:border-primary")}>
        {value ? (
          <>
            <PersonLabel member={value} size={26} />
            <button type="button" onClick={() => onChange(null)} aria-label={`Bỏ ${value.display_name}`} className="ml-auto rounded-full p-1 hover:bg-subtle"><X className="h-4 w-4" /></button>
          </>
        ) : (
          <input id={id} aria-label={label ?? placeholder} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} placeholder={placeholder} className="min-w-[120px] flex-1 bg-transparent px-1 text-sm outline-none" />
        )}
      </div>
      {open && !value ? (
        <ul role="listbox" className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg">
          {items.filter((m) => !exclude.includes(m.id)).length ? (
            items.filter((m) => !exclude.includes(m.id)).map((m) => (
              <li key={m.id} role="option" aria-selected={false}>
                <button type="button" onClick={() => { onChange(m); setOpen(false); setQ(""); }} className="flex w-full items-center rounded-md px-2 py-1.5 text-left hover:bg-subtle"><PersonLabel member={m} size={28} /></button>
              </li>
            ))
          ) : (
            <li className="px-3 py-2 text-sm text-muted">Không tìm thấy người phù hợp trong phạm vi được phép</li>
          )}
        </ul>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Trạng thái

export function StatusPill({ label, tone = "neutral", title }: { status?: string; label: string; tone?: Tone; title?: string }) {
  return <StatusBadge tone={tone === "ai" ? "ai" : tone} title={title}>{label}</StatusBadge>;
}

/** Chip trạng thái theo bảng nhãn (ORDER_STATUS, PAYMENT_STATUS...). */
export function StateChip({ map, value, prefix }: { map: Record<string, { label: string; tone: Tone }>; value: string | null | undefined; prefix?: string }) {
  if (!value) return null;
  const d = map[value] ?? { label: value, tone: "neutral" as Tone };
  return <StatusPill label={prefix ? `${prefix}: ${d.label}` : d.label} tone={d.tone} />;
}

export interface FourAxes {
  status: string;
  contract_status: string | null;
  effective_status?: string | null;
  payment_status: string;
  fulfillment_status: string;
}

/** Bốn trục độc lập (thương mại, pháp lý, tài chính, thực hiện). KHÔNG rút gọn thành một nhãn "Hoàn tất" (M05, M35). */
export function FourStatus({ axes, compact }: { axes: FourAxes; compact?: boolean }) {
  const items: { axis: string; map: Record<string, { label: string; tone: Tone }>; v: string | null | undefined }[] = [
    { axis: "Đơn", map: ORDER_STATUS, v: axes.status },
    { axis: "Hợp đồng", map: CONTRACT_STATUS, v: axes.contract_status ?? "none" },
    { axis: "Thanh toán", map: PAYMENT_STATUS, v: axes.payment_status },
    { axis: "Bàn giao", map: FULFILLMENT_STATUS, v: axes.fulfillment_status }
  ];
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Bốn trạng thái độc lập của giao dịch">
      {items.map((i) => {
        const d = i.map[i.v ?? ""] ?? { label: i.v ?? "Chưa có", tone: "neutral" as Tone };
        return (
          <li key={i.axis}>
            <StatusBadge tone={d.tone} title={`${i.axis}: ${d.label}`}>
              {compact ? null : <span className="mr-1 font-normal opacity-80">{i.axis}:</span>}
              {d.label}
            </StatusBadge>
          </li>
        );
      })}
      {axes.effective_status && axes.contract_status === "signed" ? (
        <li><StateChip map={EFFECTIVE_STATUS} value={axes.effective_status} /></li>
      ) : null}
    </ul>
  );
}

// ---------------------------------------------------------------- Tiền

/** Số tiền từ API (chuỗi decimal). null → "Chưa xác định" (không thay bằng 0). */
export function Money({ value, currency = "VND", short, className, strong }: { value: string | null | undefined; currency?: string; short?: boolean; className?: string; strong?: boolean }) {
  const text = short ? moneyShort(value, currency) : money(value, currency);
  return <span className={cn("tabular-nums", strong && "font-bold text-navy", value === null || value === undefined ? "text-muted" : "", className)} title={value ? money(value, currency) : "Chưa xác định"}>{text}</span>;
}

/** Hàng "nhãn · số tiền" như khối Tình trạng tiền (M05, M35). */
export function MoneyRows({ rows, currency = "VND" }: { rows: { label: React.ReactNode; value: string | null; hint?: React.ReactNode; emphasis?: boolean }[]; currency?: string }) {
  return (
    <dl className="divide-y divide-border">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[1fr_auto] items-baseline gap-3 py-3">
          <dt className="text-[15px] text-muted">{r.label}{r.hint ? <span className="block text-xs">{r.hint}</span> : null}</dt>
          <dd className={cn("text-right text-[15px]", r.emphasis ? "font-extrabold text-navy" : "font-semibold text-navy")}><Money value={r.value} currency={currency} /></dd>
        </div>
      ))}
    </dl>
  );
}

/** Bảng đơn giản 2-4 cột như các khối "Nội dung / Số tiền / Trạng thái" trong ảnh mẫu. */
export function SimpleTable({ head, rows, caption }: { head: string[]; rows: React.ReactNode[][]; caption?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] text-left text-sm">
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        <thead>
          <tr className="bg-table-head text-muted">
            {head.map((h) => <th key={h} scope="col" className="px-4 py-3 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => <td key={j} className={cn("px-4 py-4 align-top", j === 0 && "font-semibold text-navy")}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Nguồn, phạm vi, kết nối

export function SourceRef({ href, code, label, asOf }: { href?: string | null; code: string; label?: string; asOf?: string | null }) {
  const body = (
    <span className="inline-flex items-center gap-1 rounded-md bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">
      {code}{label ? <span className="font-normal text-navy">· {label}</span> : null}{asOf ? <span className="font-normal text-muted">· {dmy(asOf)}</span> : null}
    </span>
  );
  return href ? <Link href={href} className="hover:underline">{body}</Link> : body;
}

/** Nhãn phạm vi dữ liệu: fixture tình huống riêng không cộng vào dashboard DEMO-A. */
export function DatasetBadge({ dataset }: { dataset: string | null | undefined }) {
  if (dataset === "SCENARIO") return <StatusBadge tone="warning" title="Fixture tình huống riêng (RF-205, GATE-001), không cộng vào dashboard DEMO-A">Tình huống riêng</StatusBadge>;
  if (dataset === "DEMO-A") return <StatusBadge tone="info">DEMO-A</StatusBadge>;
  return null;
}

/** Kết nối chưa có: hiển thị đúng trạng thái + thời điểm cập nhật cuối, không biến thành số 0. */
export function NotConnected({ what, lastSync, reason, sandbox }: { what: string; lastSync?: string | null; reason?: string | null; sandbox?: boolean }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border bg-subtle px-4 py-3 text-sm">
      <PlugZap className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
      <div>
        <p className="font-semibold text-navy">{what}: Chưa kết nối{sandbox ? " thật · đang dùng mô phỏng" : ""}</p>
        <p className="text-muted">{reason ?? "Chưa cấu hình nguồn có thẩm quyền."} {lastSync ? `Cập nhật cuối ${timeOf(lastSync)} ${dmy(lastSync)}.` : "Chưa từng đồng bộ."}</p>
      </div>
    </div>
  );
}

export function HashText({ hash, label = "Hash" }: { hash: string | null | undefined; label?: string }) {
  if (!hash) return <span className="text-muted">Chưa có</span>;
  const short = hash.replace(/^sha256:/, "").slice(0, 12);
  return <span className="inline-flex items-center gap-1 font-mono text-xs text-navy" title={hash}><Hash className="h-3 w-3" aria-hidden />{label} {short}…</span>;
}

// ---------------------------------------------------------------- Lỗi, điều kiện thiếu

/** 409 VERSION_CONFLICT / APPROVAL_STALE: không ghi đè; tải bản mới nhất và so sánh. */
export function VersionConflict({ onReload, message, children }: { onReload: () => void; message?: string; children?: React.ReactNode }) {
  return (
    <div role="alert" className="rounded-lg border border-warning bg-warning-soft px-4 py-3 text-sm text-warning">
      <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" aria-hidden />{message ?? "Bản ghi đã thay đổi sau khi bạn mở. Thay đổi của bạn chưa được lưu."}</p>
      {children}
      <Button size="sm" className="mt-2" onClick={onReload}>Tải bản mới nhất</Button>
    </div>
  );
}

/** Danh sách điều kiện chưa đạt (biến thiếu, cổng bàn giao, thuế chưa xác định...). */
export function MissingList({ items, title = "Chưa đủ điều kiện" }: { items: { key?: string; label: string; detail?: string | null }[]; title?: string }) {
  if (!items.length) return null;
  return (
    <div role="alert" className="rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
      <p className="font-semibold text-danger">{title}</p>
      <ul className="mt-1 space-y-1">
        {items.map((i, k) => (
          <li key={i.key ?? k} className="flex gap-2 text-navy"><Ban className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden /><span>{i.label}{i.detail ? <span className="text-muted"> · {i.detail}</span> : null}</span></li>
        ))}
      </ul>
    </div>
  );
}

export function EmptyHint({ icon, title, description, action }: { icon?: React.ReactNode; title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon ? <span className="grid h-12 w-12 place-items-center rounded-full bg-primary-soft text-primary">{icon}</span> : null}
      <p className="font-semibold text-navy">{title}</p>
      {description ? <p className="max-w-sm text-sm text-muted">{description}</p> : null}
      {action}
    </div>
  );
}

/** Ghi chú khung xanh nhạt / vàng như ảnh mẫu. */
export function NoteBox({ tone = "info", children }: { tone?: "info" | "warning"; children: React.ReactNode }) {
  return <div className={cn("rounded-lg border px-4 py-3 text-sm leading-relaxed", tone === "warning" ? "border-warning/40 bg-warning-soft text-warning" : "border-primary/20 bg-primary-soft text-navy")}>{children}</div>;
}

// ---------------------------------------------------------------- Xác thực lại, xác nhận rủi ro cao

export function StepUpDialog({ open, onClose, onVerified }: { open: boolean; onClose: () => void; onVerified: () => void }) {
  const [code, setCode] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [demoCode, setDemoCode] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (open) api.get<{ mfa_demo_code: string | null }>("/auth/demo-info").then((r) => setDemoCode(r.data.mfa_demo_code)).catch(() => undefined);
  }, [open]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    setErr(null);
    try {
      await api.post("/auth/step-up", { code });
      onVerified();
      onClose();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Xác thực lại để tiếp tục" size="sm">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Thao tác tiền, tài khoản nhận hoặc xuất dữ liệu cần xác thực lại trong 15 phút gần nhất.{demoCode ? ` Bản demo: nhập mã ${demoCode}.` : ""}</p>
        <Field label="Mã xác thực" htmlFor="step-up-code" error={err}>
          <Input id="step-up-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} invalid={Boolean(err)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Huỷ</Button>
          <Button type="submit" variant="primary" loading={pending} icon={<ShieldCheck className="h-4 w-4" />}>Xác thực</Button>
        </div>
      </form>
    </Modal>
  );
}

export function useStepUp() {
  const { session, reload } = useSession();
  const [open, setOpen] = React.useState(false);
  const pending = React.useRef<(() => void) | null>(null);
  const offset = React.useMemo(() => (session?.now ? Date.parse(session.now) - Date.now() : 0), [session?.now]);
  const valid = Boolean(session?.current?.step_up_valid_until && Date.parse(session.current.step_up_valid_until) > Date.now() + offset);
  const ensure = React.useCallback((action: () => void) => {
    if (valid) action();
    else {
      pending.current = action;
      setOpen(true);
    }
  }, [valid]);
  const dialog = <StepUpDialog open={open} onClose={() => setOpen(false)} onVerified={() => { reload(); const a = pending.current; pending.current = null; a?.(); }} />;
  return { ensure, dialog, valid };
}

/**
 * Xác nhận thao tác rủi ro cao (đặc tả mục 16): hiển thị đúng người nhận / số tiền / bản tài liệu trước khi gửi;
 * tuỳ chọn bắt buộc lý do. Không tự động lặp lại khi lỗi mạng.
 */
export function RiskConfirm({ open, onClose, onConfirm, title, items, confirmLabel = "Xác nhận", requireReason, tone = "primary", loading, note }: { open: boolean; onClose: () => void; onConfirm: (reason: string) => void; title: string; items: { label: string; value: React.ReactNode }[]; confirmLabel?: string; requireReason?: boolean; tone?: "primary" | "danger"; loading?: boolean; note?: React.ReactNode }) {
  const [reason, setReason] = React.useState("");
  React.useEffect(() => { if (open) setReason(""); }, [open]);
  const blocked = requireReason && reason.trim().length < 5;
  return (
    <Modal open={open} onClose={onClose} title={title} size="md" footer={
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Huỷ</Button>
        <Button variant={tone === "danger" ? "danger" : "primary"} loading={loading} disabledReason={blocked ? "Cần ghi lý do tối thiểu 5 ký tự" : undefined} onClick={() => onConfirm(reason.trim())}>{confirmLabel}</Button>
      </div>
    }>
      <dl className="divide-y divide-border rounded-lg border border-border">
        {items.map((i) => (
          <div key={i.label} className="grid grid-cols-[150px_1fr] gap-3 px-4 py-2.5 text-sm">
            <dt className="text-muted">{i.label}</dt>
            <dd className="font-semibold text-navy">{i.value}</dd>
          </div>
        ))}
      </dl>
      {note ? <div className="mt-3">{note}</div> : null}
      {requireReason ? (
        <Field label="Lý do" htmlFor="risk-reason" className="mt-4" required>
          <Textarea id="risk-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      ) : null}
    </Modal>
  );
}

// ---------------------------------------------------------------- Nháp ngoại tuyến

/** Giữ ghi chú/nháp khi mất mạng (localStorage khoá taki_ocp_draft:<key>). KHÔNG dùng cho lệnh duyệt/ký/tiền. */
export function useOfflineDraft(key: string, initial = ""): [string, (v: string) => void, () => void] {
  const k = `taki_ocp_draft:${key}`;
  const [v, setV] = React.useState(initial);
  React.useEffect(() => {
    try {
      const s = window.localStorage.getItem(k);
      if (s !== null) setV(s);
    } catch {
      // bộ nhớ trình duyệt bị chặn: bỏ qua
    }
  }, [k]);
  const set = React.useCallback((x: string) => {
    setV(x);
    try { window.localStorage.setItem(k, x); } catch { /* bỏ qua */ }
  }, [k]);
  const clear = React.useCallback(() => {
    setV("");
    try { window.localStorage.removeItem(k); } catch { /* bỏ qua */ }
  }, [k]);
  return [v, set, clear];
}

// ---------------------------------------------------------------- Khác

export function TimeText({ iso, withDate = true }: { iso: string | null | undefined; withDate?: boolean }) {
  if (!iso) return <span className="text-muted">Chưa có</span>;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return <time dateTime={iso}>{dmy(iso)}</time>;
  return <time dateTime={iso}>{withDate ? `${dmy(iso)} · ${timeOf(iso)}` : timeOf(iso)}</time>;
}

export function SearchBox({ value, onChange, placeholder, label, className }: { value: string; onChange: (v: string) => void; placeholder: string; label?: string; className?: string }) {
  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <input aria-label={label ?? placeholder} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-11 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-[15px] outline-none focus:border-primary md:h-10 md:text-sm" />
    </div>
  );
}

/** Ô chỉ số lớn như M01 ("Nghĩa vụ hiện tại · 254 triệu · 4 đơn · DEMO-A"). Có liên kết drill-down. */
export function StatTile({ label, value, hint, href, tone = "neutral" }: { label: string; value: React.ReactNode; hint?: React.ReactNode; href?: string; tone?: "neutral" | "warn" | "bad" | "good" }) {
  const body = (
    <div data-taki-kpi className={cn("h-full rounded-xl border border-border bg-surface p-5 shadow-card", href && "transition-colors hover:border-primary")}>
      <span data-taki-kpi-icon data-letter={label.trim().charAt(0).toUpperCase()} aria-hidden />
      <div data-taki-kpi-body>
        <p className="text-[15px] text-muted">{label}</p>
        <p data-taki-kpi-value={tone} className={cn("mt-3 text-[30px] font-extrabold leading-none tabular-nums md:text-[34px]", tone === "bad" ? "text-danger" : tone === "warn" ? "text-warning" : tone === "good" ? "text-success" : "text-navy")}>{value}</p>
        {hint ? <p className="mt-3 text-sm text-muted">{hint}</p> : null}
      </div>
    </div>
  );
  return href ? <Link href={href} className="block h-full focus-visible:outline-none">{body}</Link> : body;
}

export { Check };
