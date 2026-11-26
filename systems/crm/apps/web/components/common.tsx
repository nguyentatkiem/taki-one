"use client";
/**
 * Component dùng chung của TAKI CRM: ảnh đại diện, nhãn người, chọn người, trạng thái (luôn có chữ), tiền, điểm lead, SLA,
 * nguồn dữ liệu, xung đột phiên bản, xác thực lại.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Ban, Check, Clock, Database, Link2, RefreshCw, Search, ShieldCheck, X } from "lucide-react";
import { Button, Field, Input, Modal, Notice, StatusBadge, cn } from "@taki/design-system";
import { initials } from "@taki/domain";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { timeOf, dmy, money as fmtMoney } from "@/lib/format";

export interface MemberLite {
  id: string;
  display_name: string;
  full_name: string;
  title?: string | null;
  team_id?: string | null;
  team_name?: string | null;
  avatar_color?: string | null;
  avatar_url?: string | null;
  status?: string;
  accepts_leads?: boolean;
  lead_capacity?: number;
  open_leads?: number;
  on_leave?: boolean;
}

// ---------------------------------------------------------------- Người

export function Avatar({ member, size = 36, ring }: { member: Partial<MemberLite> & { display_name?: string; full_name?: string } | null | undefined; size?: number; ring?: boolean }) {
  const name = member?.full_name ?? member?.display_name ?? "?";
  const color = member?.avatar_color ?? "#5d6b82";
  const off = member?.status === "left" || member?.status === "locked";
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      {member?.avatar_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={member.avatar_url} alt="" className={cn("h-full w-full rounded-full object-cover", ring && "ring-2 ring-white")} />
      ) : (
        <span aria-hidden className={cn("grid h-full w-full place-items-center rounded-full font-bold text-white", ring && "ring-2 ring-white/80", off && "opacity-50")} style={{ background: color, fontSize: Math.max(10, Math.round(size * 0.38)) }}>
          {initials(name)}
        </span>
      )}
    </span>
  );
}

export function PersonLabel({ member, sub, size = 32, href }: { member: MemberLite | null | undefined; sub?: React.ReactNode; size?: number; href?: string }) {
  if (!member) return <span className="text-sm text-muted">Chưa xác định</span>;
  const body = (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar member={member} size={size} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-navy">
          {member.display_name}
          {member.status === "left" ? <span className="ml-1.5 rounded bg-subtle px-1.5 py-0.5 text-[10px] font-semibold text-muted">Đã nghỉ việc</span> : null}
          {member.status === "locked" ? <span className="ml-1.5 rounded bg-subtle px-1.5 py-0.5 text-[10px] font-semibold text-muted">Bị khoá</span> : null}
          {member.on_leave ? <span className="ml-1.5 rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-semibold text-warning">Nghỉ phép</span> : null}
        </span>
        {sub !== undefined ? <span className="block truncate text-xs text-muted">{sub}</span> : member.title ? <span className="block truncate text-xs text-muted">{member.title}</span> : null}
      </span>
    </span>
  );
  return href ? <Link href={href} className="min-w-0 hover:underline">{body}</Link> : body;
}

export function AvatarStack({ members, max = 4, size = 26 }: { members: (MemberLite | null)[]; max?: number; size?: number }) {
  const list = members.filter(Boolean) as MemberLite[];
  return (
    <span className="flex items-center">
      {list.slice(0, max).map((m, i) => (
        <span key={m.id} className={i ? "-ml-2" : ""}><Avatar member={m} size={size} ring /></span>
      ))}
      {list.length > max ? <span className="-ml-2 grid place-items-center rounded-full bg-subtle text-[11px] font-bold text-muted ring-2 ring-white" style={{ width: size, height: size }}>+{list.length - max}</span> : null}
    </span>
  );
}

/** Bộ chọn người: tìm theo tên có dấu/không dấu. team=<id> lọc theo đội; assignable chỉ người nhận lead (máy chủ vẫn kiểm tra lại). */
export function MemberPicker({ value, onChange, multiple, team, assignable, placeholder = "Tìm theo tên, email…", exclude = [], label, id, invalid }: { value: MemberLite[]; onChange: (v: MemberLite[]) => void; multiple?: boolean; team?: string; assignable?: boolean; placeholder?: string; exclude?: string[]; label?: string; id?: string; invalid?: boolean }) {
  const [q, setQ] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<MemberLite[]>([]);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      api.get<MemberLite[]>(`/members/picker?q=${encodeURIComponent(q)}${team ? `&team=${encodeURIComponent(team)}` : ""}${assignable ? "&assignable=1" : ""}`).then((r) => setItems(r.data)).catch(() => setItems([]));
    }, 180);
    return () => clearTimeout(t);
  }, [q, open, team, assignable]);
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const chosen = new Set(value.map((v) => v.id));
  const pick = (m: MemberLite) => {
    if (multiple) onChange(chosen.has(m.id) ? value.filter((v) => v.id !== m.id) : [...value, m]);
    else {
      onChange([m]);
      setOpen(false);
      setQ("");
    }
  };
  return (
    <div ref={ref} className="relative">
      <div className={cn("flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border bg-surface px-2 py-1.5", invalid ? "border-danger" : "border-border-strong", "focus-within:border-primary")}>
        {value.map((m) => (
          <span key={m.id} className="inline-flex items-center gap-1.5 rounded-full bg-primary-soft py-0.5 pl-0.5 pr-2 text-[13px] text-navy">
            <Avatar member={m} size={22} />
            {m.display_name}
            <button type="button" onClick={() => onChange(value.filter((v) => v.id !== m.id))} aria-label={`Bỏ ${m.display_name}`} className="rounded-full p-0.5 hover:bg-white"><X className="h-3 w-3" /></button>
          </span>
        ))}
        {multiple || !value.length ? (
          <input id={id} aria-label={label ?? placeholder} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} placeholder={value.length ? "" : placeholder} className="min-w-[120px] flex-1 bg-transparent px-1 text-sm outline-none" />
        ) : (
          <button type="button" onClick={() => { onChange([]); setOpen(true); }} className="ml-auto text-xs text-primary">Đổi</button>
        )}
      </div>
      {open ? (
        <ul role="listbox" className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-lg">
          {items.filter((m) => !exclude.includes(m.id)).length ? (
            items.filter((m) => !exclude.includes(m.id)).map((m) => (
              <li key={m.id} role="option" aria-selected={chosen.has(m.id)}>
                <button type="button" onClick={() => pick(m)} className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-subtle">
                  <PersonLabel member={m} sub={[m.title, m.team_name, m.open_leads !== undefined && m.lead_capacity ? `Lead mở ${m.open_leads}/${m.lead_capacity}` : null].filter(Boolean).join(" · ")} size={28} />
                  {chosen.has(m.id) ? <Check className="h-4 w-4 text-primary" aria-hidden /> : null}
                </button>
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

// ---------------------------------------------------------------- Trạng thái (màu luôn đi cùng chữ)

type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "pending";

const TONE_BY_STATUS: Record<string, Tone> = {
  // lead
  needs_info: "warning", new: "info", assigned: "info", verifying: "info", qualified: "success", converted: "success", unqualified: "neutral", nurturing: "pending", unreachable: "warning", merged: "neutral",
  // cơ hội
  open: "info", won: "success", lost: "danger",
  // báo giá, phê duyệt
  draft: "neutral", pending_approval: "warning", pending: "warning", approved: "success", rejected: "danger", changes_requested: "warning", issued: "info", accepted: "success", expired: "neutral", cancelled: "neutral", superseded: "neutral", invalidated: "neutral",
  // bàn giao, tin nhắn
  not_sent: "neutral", sent: "info", received: "success", completed: "success", sending: "pending", delivered: "success", read: "success", failed: "danger",
  // chung
  active: "success", paused: "warning", stopped: "neutral", queued: "pending", running: "info", succeeded: "success", blocked: "danger",
  connected: "success", not_connected: "neutral", error: "danger", evaluating: "pending", planned: "info", done: "success"
};

export function StatusPill({ status, label, tone }: { status: string; label: string; tone?: Tone }) {
  const t = tone ?? TONE_BY_STATUS[status] ?? "neutral";
  return <StatusBadge tone={t}>{label}</StatusBadge>;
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

// ---------------------------------------------------------------- Tiền, điểm, SLA

/** Tiền (chuỗi decimal đơn vị chính). null → "Chưa có dữ liệu" (không hiển thị 0 giả). */
export function Money({ value, currency = "VND", short, empty, className }: { value: string | number | null | undefined; currency?: string; short?: boolean; empty?: string; className?: string }) {
  const missing = value === null || value === undefined || value === "";
  return <span className={cn("tabular-nums", missing && "text-muted", className)}>{fmtMoney(value as any, currency, { short, empty })}</span>;
}

/** Điểm lead 0-100 = mức ưu tiên xử lý, KHÔNG phải xác suất mua. */
export function ScoreBadge({ score, title }: { score: number | null | undefined; title?: string }) {
  if (score === null || score === undefined) return <span className="text-xs text-muted" title="Chưa đủ dữ liệu để chấm điểm">Chưa chấm</span>;
  const tone = score >= 70 ? "bg-success-soft text-success" : score >= 40 ? "bg-primary-soft text-primary" : "bg-subtle text-muted";
  const label = score >= 70 ? "Ưu tiên cao" : score >= 40 ? "Trung bình" : "Thấp";
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold tabular-nums", tone)} title={title ?? `Điểm ưu tiên ${score}/100 (không phải xác suất mua)`}>
      {score}<span className="font-medium">· {label}</span>
    </span>
  );
}

export type SlaStateUi = "met" | "breached" | "pending" | "at_risk" | "not_applicable";
const SLA_UI: Record<SlaStateUi, { label: string; tone: Tone }> = {
  met: { label: "Đúng hạn", tone: "success" },
  breached: { label: "Quá hạn", tone: "danger" },
  pending: { label: "Còn trong hạn", tone: "info" },
  at_risk: { label: "Sắp đến hạn", tone: "warning" },
  not_applicable: { label: "Không áp dụng", tone: "neutral" }
};

export function SlaBadge({ state, due, prefix }: { state: SlaStateUi | string | null | undefined; due?: string | null; prefix?: string }) {
  const s = SLA_UI[(state as SlaStateUi) ?? "not_applicable"] ?? SLA_UI.not_applicable;
  return (
    <span className="inline-flex items-center gap-1.5">
      <StatusBadge tone={s.tone} icon={<Clock className="h-3 w-3" aria-hidden />}>{prefix ? `${prefix}: ` : ""}{s.label}</StatusBadge>
      {due ? <span className="text-xs text-muted">hạn {timeOf(due)} {dmy(due)}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------- Nguồn dữ liệu và xung đột

/** Liên kết bản ghi nguồn (drill-down, AI có nguồn): mã + nhãn, mở đúng màn chi tiết. */
export function SourceRef({ href, code, label, asOf }: { href?: string | null; code: string; label?: string; asOf?: string | null }) {
  const body = (
    <span className="inline-flex items-center gap-1 rounded-md border border-border bg-subtle px-1.5 py-0.5 text-xs text-navy">
      <Link2 className="h-3 w-3 text-muted" aria-hidden />
      <span className="font-mono font-semibold">{code}</span>
      {label ? <span className="max-w-[220px] truncate text-muted">{label}</span> : null}
      {asOf ? <span className="text-muted">· {dmy(asOf)} {timeOf(asOf)}</span> : null}
    </span>
  );
  return href ? <Link href={href} className="hover:opacity-80">{body}</Link> : body;
}

/** Nhãn "chưa kết nối" thay cho số liệu giả (đặc tả mục 1, 17). */
export function NotConnected({ what, lastSync, reason }: { what: string; lastSync?: string | null; reason?: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-subtle px-2 py-1 text-xs text-muted" role="status">
      <Database className="h-3.5 w-3.5" aria-hidden />
      {what}: chưa kết nối{lastSync ? ` · đồng bộ cuối ${dmy(lastSync)} ${timeOf(lastSync)}` : ""}{reason ? ` · ${reason}` : ""}
    </span>
  );
}

/** Xung đột phiên bản (409): hiển thị bản mới nhất trước khi người dùng xác nhận lại, không ghi đè im lặng (AC09, AC25). */
export function VersionConflict({ message, onReload }: { message?: string; onReload: () => void }) {
  return (
    <Notice tone="warning" title="Bản ghi đã thay đổi">
      <span className="flex flex-wrap items-center gap-2">
        {message ?? "Người khác vừa cập nhật bản ghi này. Tải bản mới nhất, xem lại rồi lưu lại thay đổi của bạn."}
        <Button size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={onReload}>Tải bản mới nhất</Button>
      </span>
    </Notice>
  );
}

/** Danh sách trường còn thiếu do máy chủ trả về (STAGE_GATE_FAILED, VALIDATION_FAILED). */
export function MissingList({ items }: { items: { key?: string; label: string }[] }) {
  if (!items.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-sm">
      {items.map((m) => (
        <li key={m.key ?? m.label} className="flex items-start gap-1.5 text-danger"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{m.label}</li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- Xác thực lại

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
        <p className="text-sm text-muted">Thao tác nhạy cảm cần xác thực lại trong 15 phút gần nhất.{demoCode ? ` Bản demo: nhập mã ${demoCode}.` : ""}</p>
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
  // Bản demo neo đồng hồ máy chủ: so hạn theo giờ máy chủ (độ lệch tính từ session.now lúc tải phiên)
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

// ---------------------------------------------------------------- Khác

export function TimeText({ iso, withDate }: { iso: string | null | undefined; withDate?: boolean }) {
  if (!iso) return null;
  return <time dateTime={iso}>{withDate ? `${timeOf(iso)}, ${dmy(iso)}` : timeOf(iso)}</time>;
}

export function SearchBox({ value, onChange, placeholder, label, className }: { value: string; onChange: (v: string) => void; placeholder: string; label?: string; className?: string }) {
  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <input aria-label={label ?? placeholder} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-10 w-full rounded-lg border border-border bg-surface pl-9 pr-3 text-sm outline-none focus:border-primary" />
    </div>
  );
}

/** Ô KPI nhỏ cho bảng điều khiển. */
export function StatTile({ label, value, hint, tone = "neutral", icon }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "neutral" | "good" | "bad" | "warn"; icon?: React.ReactNode }) {
  return (
    <div className="flex h-full gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
      {icon ? <span className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full", tone === "good" ? "bg-success-soft text-success" : tone === "bad" ? "bg-danger-soft text-danger" : tone === "warn" ? "bg-warning-soft text-warning" : "bg-primary-soft text-primary")}>{icon}</span> : null}
      <div className="min-w-0">
        <p className="text-sm text-muted">{label}</p>
        <p className="mt-0.5 text-2xl font-extrabold tabular-nums text-navy">{value}</p>
        {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
      </div>
    </div>
  );
}

export { Ban };
