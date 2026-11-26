"use client";
/**
 * Thành phần dùng chung của nhóm G6 (M01, M02, M12, M29-M33, M36): bộ lọc phạm vi, biểu đồ cột đôi theo đơn (SVG + bảng tương đương),
 * dòng việc, kết quả AI có nguồn, tab quản trị. Số liệu luôn lấy từ API; chuỗi tiền định dạng bằng lib/format (không qua số thực để tính).
 */
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle, ChevronRight, FileSearch, Flag, ShieldAlert, Sparkles } from "lucide-react";
import { Button, Field, Input, Select, StatusBadge, cn, type ButtonProps } from "@taki/design-system";
import type { Tone } from "@taki/contracts";
import { useSession } from "@/lib/session";
import { dmy, millions, money, moneyShort, timeOf } from "@/lib/format";
import { NoteBox, SourceRef, TimeText } from "./common";

// ---------------------------------------------------------------- Bộ lọc phạm vi

export const DATASET_OPTIONS = [
  { key: "DEMO-A", label: "DEMO-A · bộ minh hoạ" },
  { key: "SCENARIO", label: "Tình huống riêng (RF-205, GATE-001)" },
  { key: "LIVE", label: "Dữ liệu thật" }
];

export function ScopeFilters({ value, onChange, dateLabel = "Ngày chốt", showFrom, extra }: { value: Record<string, string>; onChange: (patch: Record<string, string | null>) => void; dateLabel?: string; showFrom?: boolean; extra?: React.ReactNode }) {
  const { session } = useSession();
  const les = session?.current?.legal_entities ?? [];
  return (
    <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
      <Field label="Bộ dữ liệu" htmlFor="g6-dataset" className="lg:w-64">
        <Select id="g6-dataset" value={value.dataset} onChange={(e) => onChange({ dataset: e.target.value })}>
          {DATASET_OPTIONS.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
        </Select>
      </Field>
      {showFrom ? (
        <Field label="Từ ngày" htmlFor="g6-from" className="lg:w-44">
          <Input id="g6-from" type="date" value={value.from ?? ""} onChange={(e) => onChange({ from: e.target.value || null })} />
        </Field>
      ) : null}
      <Field label={dateLabel} htmlFor="g6-asof" className="lg:w-44">
        <Input id="g6-asof" type="date" value={value.as_of ?? value.to ?? ""} onChange={(e) => onChange(value.to !== undefined ? { to: e.target.value || null } : { as_of: e.target.value || null })} />
      </Field>
      <Field label="Pháp nhân" htmlFor="g6-le" className="lg:w-64">
        <Select id="g6-le" value={value.legal_entity ?? ""} onChange={(e) => onChange({ legal_entity: e.target.value || null })}>
          <option value="">Tất cả pháp nhân trong quyền</option>
          {les.map((l) => <option key={l.id} value={l.id}>{l.short_name}</option>)}
        </Select>
      </Field>
      {extra}
    </div>
  );
}

/** Nhãn phạm vi dữ liệu dưới tiêu đề ("Phạm vi: Chỉ các đơn bạn phụ trách · DEMO-A · ngày chốt 23/11/2026"). */
export function ScopeLine({ scopeLabel, dataset, asOf, updatedAt }: { scopeLabel: string; dataset?: string; asOf?: string | null; updatedAt?: string | null }) {
  return (
    <p className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
      <span>Phạm vi: <span className="font-semibold text-navy">{scopeLabel}</span></span>
      {dataset ? <span>Bộ dữ liệu <span className="font-semibold text-navy">{dataset}</span></span> : null}
      {asOf ? <span>Ngày chốt <span className="font-semibold text-navy">{dmy(asOf)}</span></span> : null}
      {updatedAt ? <span>Cập nhật {dmy(updatedAt)} · {timeOf(updatedAt)}</span> : null}
    </p>
  );
}

// ---------------------------------------------------------------- Biểu đồ cột đôi theo đơn

export interface BarRow { code: string; label: string; a: string; b: string; href?: string }

/** Cột đôi (nghĩa vụ / thu ròng) theo đơn, đơn vị triệu VND, SVG co giãn + bảng dữ liệu tương đương (truy cập được). */
export function PairBarChart({ rows, aLabel, bLabel, unit = "triệu VND", summary }: { rows: BarRow[]; aLabel: string; bLabel: string; unit?: string; summary: string }) {
  const max = Math.max(1, ...rows.flatMap((r) => [millions(r.a), millions(r.b)]));
  const W = Math.max(360, rows.length * 150);
  const H = 250;
  const top = 26;
  const base = H - 38;
  const bw = 34;
  const scale = (v: number) => ((base - top) * v) / max;
  const fmt = (v: number) => new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(v);
  const [table, setTable] = React.useState(false);
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm bg-primary-soft ring-1 ring-primary/30" aria-hidden />{aLabel}</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm bg-primary" aria-hidden />{bLabel}</span>
        </span>
        <span className="rounded-md bg-primary-soft px-2 py-1 font-semibold text-primary">Đơn vị: {unit}</span>
      </div>
      {rows.length ? (
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="h-auto w-full max-w-full">
          <line x1={0} x2={W} y1={base} y2={base} stroke="var(--color-border)" />
          {rows.map((r, i) => {
            const cx = (W / rows.length) * (i + 0.5);
            const av = millions(r.a);
            const bv = millions(r.b);
            const ah = scale(av);
            const bh = scale(bv);
            return (
              <g key={r.code}>
                <rect x={cx - bw - 3} y={base - ah} width={bw} height={Math.max(ah, 1)} rx={3} fill="var(--color-primary-soft)" stroke="color-mix(in srgb, var(--color-primary) 30%, transparent)" />
                <rect x={cx + 3} y={base - bh} width={bw} height={Math.max(bh, 1)} rx={3} fill="var(--color-primary)" />
                <text x={cx - bw / 2 - 3} y={base - ah - 6} textAnchor="middle" fontSize={12} fill="var(--color-muted)">{fmt(av)}</text>
                <text x={cx + bw / 2 + 3} y={base - bh - 6} textAnchor="middle" fontSize={12} fill="var(--color-primary)">{fmt(bv)}</text>
                <text x={cx} y={H - 14} textAnchor="middle" fontSize={13} fill="var(--color-text)">{r.label}</text>
              </g>
            );
          })}
        </svg>
      ) : (
        <p className="py-10 text-center text-sm text-muted">Không có đơn trong phạm vi và ngày chốt đang chọn.</p>
      )}
      <button type="button" onClick={() => setTable((v) => !v)} aria-expanded={table} className="mt-2 text-sm font-semibold text-primary hover:underline">
        {table ? "Ẩn bảng dữ liệu" : "Xem bảng dữ liệu tương đương"}
      </button>
      {table ? (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[420px] text-left text-sm">
            <caption className="sr-only">{summary}</caption>
            <thead><tr className="bg-table-head text-muted"><th scope="col" className="px-3 py-2">Đơn</th><th scope="col" className="px-3 py-2 text-right">{aLabel}</th><th scope="col" className="px-3 py-2 text-right">{bLabel}</th></tr></thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.code}>
                  <td className="px-3 py-2 font-semibold text-navy">{r.href ? <Link href={r.href} className="hover:underline">{r.code}</Link> : r.code} · {r.label}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{money(r.a)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{money(r.b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- Việc

export const PRIORITY: Record<string, { label: string; tone: Tone }> = {
  urgent: { label: "Khẩn", tone: "danger" },
  high: { label: "Cao", tone: "warning" },
  normal: { label: "Thường", tone: "info" },
  low: { label: "Thấp", tone: "neutral" }
};

export interface WorkItem {
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  object_code: string | null;
  due_at: string | null;
  priority: string;
  assignee: { kind: string; label: string };
  status_label: string;
  status_tone: Tone;
  link: string;
  overdue: boolean;
  dataset: string | null;
  done_allowed: boolean;
}

export function WorkRow({ item, onDone, compact }: { item: WorkItem; onDone?: (i: WorkItem) => void; compact?: boolean }) {
  return (
    <li className={cn("flex items-start gap-3 py-4", compact && "py-3")}>
      <span aria-hidden className={cn("mt-2 h-2.5 w-2.5 shrink-0 rounded-full", item.overdue ? "bg-danger" : "bg-primary")} />
      <div className="min-w-0 flex-1">
        <Link href={item.link} className="block text-[15px] font-bold text-navy hover:text-primary md:text-[15px]">{item.title}</Link>
        <p className="mt-1 text-sm text-muted">{item.subtitle}</p>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
          <StatusBadge tone={PRIORITY[item.priority]?.tone ?? "neutral"}>Ưu tiên {PRIORITY[item.priority]?.label ?? item.priority}</StatusBadge>
          <span>Phụ trách: {item.assignee.label}</span>
          {item.dataset === "SCENARIO" ? <StatusBadge tone="warning">Tình huống riêng</StatusBadge> : null}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <StatusBadge tone={item.overdue ? "danger" : item.status_tone}>{item.overdue ? "Quá hạn" : item.status_label}</StatusBadge>
        {item.done_allowed && onDone ? <Button size="sm" variant="ghost" onClick={() => onDone(item)}>Đánh dấu xong</Button> : null}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------- AI

export interface AiSource { kind: string; id: string; code: string | null; label: string; as_of: string | null; link: string | null }
export interface AiProposal { kind: string; title: string; detail: string; record_ids: string[]; confirm_by: string; action_endpoint: string | null }
export interface AiOutput { schema_version: string; status: string; findings: { text: string; source_ids: string[]; severity: "info" | "warning" | "critical" }[]; unknowns: string[]; proposals: AiProposal[]; sources: AiSource[]; limits: string[]; flags: string[] }

/** Màn nghiệp vụ tương ứng với bản nháp (người có quyền tự làm ở đó; AI không thực thi). */
export function proposalScreen(p: AiProposal): { href: string; label: string } {
  const order = p.record_ids.find((x) => x.startsWith("ord_"));
  const receipt = p.record_ids.find((x) => x.startsWith("rcpt_"));
  const contract = p.record_ids.find((x) => x.startsWith("cv_") || x.startsWith("ctr_"));
  switch (p.kind) {
    case "reminder_draft":
      return { href: `/receivables/reminders${order ? `?order=${order}` : ""}`, label: "Mở màn nhắc thanh toán" };
    case "allocation_candidate":
    case "match_candidate":
      return { href: receipt ? `/payments/${receipt}/allocate` : "/payments", label: "Mở màn phân bổ" };
    case "checklist_item":
      return { href: `/handoff${order ? `?order=${order}` : ""}`, label: "Mở checklist bàn giao" };
    case "clause_note":
      return { href: contract ? "/contracts" : "/contracts", label: "Mở hợp đồng" };
    case "order_fix":
      return { href: order ? `/orders/${order}` : "/orders", label: "Mở đơn hàng" };
    default:
      return { href: "/my-work", label: "Mở bàn làm việc" };
  }
}

const SEV: Record<string, { tone: Tone; label: string }> = { info: { tone: "info", label: "Thông tin" }, warning: { tone: "warning", label: "Cần chú ý" }, critical: { tone: "danger", label: "Nghiêm trọng" } };

export function AiOutputView({ output, onOpenSource }: { output: AiOutput; onOpenSource?: (s: AiSource) => void }) {
  const byId = new Map(output.sources.map((s) => [s.id, s]));
  return (
    <div className="space-y-5">
      {output.flags.length ? (
        <div role="alert" className="flex items-start gap-3 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden />
          <div>
            <p className="font-semibold text-danger">Phát hiện chỉ dẫn lạ trong dữ liệu nguồn</p>
            <p className="text-navy">Nội dung hợp đồng, sao kê hoặc ghi chú khách là dữ liệu không tin cậy. AI đã bỏ qua chỉ dẫn, không đổi người thụ hưởng hay tài khoản nhận, không gọi công cụ ngoài danh sách.</p>
            <ul className="mt-1 flex flex-wrap gap-1.5">{output.flags.map((f) => <li key={f}><StatusBadge tone="danger" icon={<Flag className="h-3 w-3" />}>{f.replace(/^prompt_injection:/, "Chỉ dẫn lạ: ").replace("beneficiary_change_request_ignored", "Yêu cầu đổi người thụ hưởng đã bị bỏ qua")}</StatusBadge></li>)}</ul>
          </div>
        </div>
      ) : null}
      <section aria-label="Kết quả kiểm tra">
        <h3 className="text-xl font-extrabold text-navy">Kết quả kiểm tra</h3>
        {output.status === "insufficient_data" ? <p className="mt-1 text-sm text-warning">Chưa đủ dữ liệu trong phạm vi quyền của bạn để kết luận.</p> : null}
        <dl className="mt-3 divide-y divide-border">
          <div className="grid gap-1 py-3 sm:grid-cols-[180px_1fr]">
            <dt className="text-sm text-muted">Nguồn kiểm tra</dt>
            <dd className="flex flex-wrap gap-1.5">{output.sources.length ? output.sources.filter((s) => ["order", "refund", "contract_version", "receipt", "adjustment", "dispute"].includes(s.kind)).map((s) => <button key={s.id} type="button" onClick={() => onOpenSource?.(s)} className="text-left"><SourceRef code={s.code ?? s.id} /></button>) : <span className="text-sm text-muted">Không có nguồn trong quyền</span>}</dd>
          </div>
          {output.findings.map((f, i) => (
            <div key={i} className="grid gap-1 py-3 sm:grid-cols-[180px_1fr]">
              <dt><StatusBadge tone={SEV[f.severity].tone}>{SEV[f.severity].label}</StatusBadge></dt>
              <dd className="text-[15px] font-semibold leading-relaxed text-navy">
                {f.text}
                <span className="mt-1 flex flex-wrap gap-1 font-normal">{f.source_ids.map((id) => { const s = byId.get(id); return s ? <span key={id} className="text-xs text-muted">[{s.code ?? s.id}{s.as_of ? ` · ${dmy(s.as_of)}` : ""}]</span> : null; })}</span>
              </dd>
            </div>
          ))}
        </dl>
      </section>
      {output.unknowns.length ? (
        <section aria-label="Phần chưa biết" className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-warning"><AlertTriangle className="h-4 w-4" aria-hidden />Phần chưa biết</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-navy">{output.unknowns.map((u) => <li key={u}>{u}</li>)}</ul>
        </section>
      ) : null}
      {output.limits.length ? (
        <details className="text-sm text-muted">
          <summary className="cursor-pointer font-semibold text-navy">Giới hạn của câu trả lời ({output.limits.length})</summary>
          <ul className="mt-1 list-disc space-y-1 pl-5">{output.limits.map((l) => <li key={l}>{l}</li>)}</ul>
        </details>
      ) : null}
    </div>
  );
}

export function ProposalCard({ p, canAct }: { p: AiProposal; canAct: boolean }) {
  const scr = proposalScreen(p);
  return (
    <li className="rounded-lg border border-border bg-surface p-4">
      <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-ai"><Sparkles className="h-3.5 w-3.5" aria-hidden />Bản nháp đề xuất</p>
      <p className="mt-1 font-bold text-navy">{p.title}</p>
      <p className="mt-1 text-sm text-text">{p.detail}</p>
      <dl className="mt-2 grid gap-1 text-xs text-muted sm:grid-cols-2">
        <div><dt className="inline">Người xác nhận: </dt><dd className="inline font-semibold text-navy">{p.confirm_by}</dd></div>
        <div><dt className="inline">API nghiệp vụ (người dùng tự gọi): </dt><dd className="inline font-mono">{p.action_endpoint ?? "Chỉ để đọc"}</dd></div>
      </dl>
      <div className="mt-3">
        {canAct ? <Link href={scr.href} className="inline-flex h-10 items-center gap-1 rounded-md border border-border-strong bg-surface px-4 text-sm font-semibold text-navy hover:bg-subtle">{scr.label}<ChevronRight className="h-4 w-4" aria-hidden /></Link> : <span className="text-xs text-muted">Bạn không có quyền ở màn nghiệp vụ này</span>}
      </div>
    </li>
  );
}

export function SourceList({ sources, updatedAt }: { sources: AiSource[]; updatedAt?: string | null }) {
  return (
    <ul className="divide-y divide-border">
      {sources.map((s) => (
        <li key={s.id} className="flex items-start gap-3 py-3.5">
          <span aria-hidden className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" />
          <div className="min-w-0">
            <p className="font-bold text-navy">{s.link ? <Link href={s.link} className="hover:underline">{s.code ?? s.id}</Link> : s.code ?? s.id}</p>
            <p className="text-sm text-muted">{s.label}</p>
            {s.as_of ? <p className="text-xs text-muted">Thời điểm nguồn: <TimeText iso={s.as_of} /></p> : null}
          </div>
        </li>
      ))}
      {updatedAt ? (
        <li className="flex items-start gap-3 py-3.5">
          <span aria-hidden className="mt-2 h-2.5 w-2.5 shrink-0 rounded-full bg-primary" />
          <div><p className="font-bold text-navy">Cập nhật</p><p className="text-sm text-muted">{dmy(updatedAt)} · {timeOf(updatedAt)}</p></div>
        </li>
      ) : null}
    </ul>
  );
}

// ---------------------------------------------------------------- Quản trị

export function AdminTabs() {
  const path = usePathname();
  const { canAny } = useSession();
  const tabs = [
    { href: "/admin/policies", label: "Quy tắc và phân quyền", show: canAny("admin.policies", "admin.roles", "approval.decide", "audit.read") },
    { href: "/admin/integrations", label: "Kết nối và nhật ký", show: canAny("admin.integrations", "audit.read") }
  ].filter((t) => t.show);
  return (
    <nav aria-label="Mục quản trị" className="mb-5 flex max-w-full gap-1 overflow-x-auto border-b border-border">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} aria-current={path.startsWith(t.href) ? "page" : undefined} className={cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold", path.startsWith(t.href) ? "border-primary text-primary" : "border-transparent text-muted hover:text-navy")}>{t.label}</Link>
      ))}
    </nav>
  );
}

/** Nút điều hướng (không lồng button trong thẻ a). */
export function NavButton({ href, children, ...rest }: { href: string; children: React.ReactNode } & Omit<ButtonProps, "onClick">) {
  return (
    <Link href={href} className={cn("inline-flex h-11 items-center justify-center gap-2 rounded-md px-5 text-[15px] font-semibold md:h-10 md:text-sm", rest.variant === "primary" ? "bg-primary text-white hover:bg-primary-strong" : "border border-border-strong bg-surface text-navy hover:bg-subtle", rest.className)}>
      {children}
    </Link>
  );
}

export function MoneyCell({ v }: { v: string | null | undefined }) {
  return <span className="tabular-nums">{v === null || v === undefined ? <span className="text-muted">Chưa xác định</span> : money(v)}</span>;
}

export function Short({ v }: { v: string | null | undefined }) {
  return <>{moneyShort(v)}</>;
}

export function Explain({ children }: { children: React.ReactNode }) {
  return <NoteBox>{children}</NoteBox>;
}

export { FileSearch };
