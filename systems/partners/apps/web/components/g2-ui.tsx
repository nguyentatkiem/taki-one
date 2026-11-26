"use client";
/**
 * Thành phần dùng chung của nhóm G2 (M07-M13, M35): thẻ trắng có tiêu đề, ô thông tin dạng hộp (M08/M10/M12), hàng nhãn-giá trị có vạch
 * (thẻ phải M08/M12), danh sách chấm, hàng bộ lọc, tiện ích hiển thị tỷ lệ bps và kỳ. Không chứa số liệu viết cứng.
 */
import * as React from "react";
import { StatusBadge, cn, type Tone } from "@taki/design-system";
import type { ApiError } from "@/lib/api";

export function G2Card({ title, actions, children, className, id }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} data-taki-card className={cn("min-w-0 rounded-xl border border-border bg-surface p-5 shadow-card md:p-6", className)}>
      {title || actions ? (
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          {title ? <h2 className="text-lg font-bold text-navy md:text-xl">{title}</h2> : <span />}
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Ô thông tin chỉ đọc dạng hộp (M08 lưới 6 ô, M10, M12). */
export function FieldBox({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-sm text-muted">{label}</p>
      <div className="flex min-h-11 items-center break-words rounded-lg border border-border-strong bg-surface px-3 py-2 text-[15px] text-navy">{children}</div>
    </div>
  );
}

/** Hàng nhãn-giá trị có vạch ngăn (thẻ "Kết quả mô phỏng O-004", "Thông tin đường dẫn"). */
export function KVRows({ items }: { items: { label: React.ReactNode; value: React.ReactNode; key?: string }[] }) {
  return (
    <dl className="divide-y divide-border">
      {items.map((i, k) => (
        <div key={i.key ?? k} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3 py-4 text-[15px]">
          <dt className="text-muted">{i.label}</dt>
          <dd className="min-w-0 break-words font-bold text-navy">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Danh sách chấm có vạch ngăn (Tình trạng triển khai, Điều kiện mở chương trình). */
export function DotItems({ items }: { items: { key?: string; title: React.ReactNode; detail?: React.ReactNode; tone?: "info" | "warning" | "success" | "danger" }[] }) {
  const dot = { info: "bg-primary", warning: "bg-warning", success: "bg-success", danger: "bg-danger" };
  return (
    <ul className="divide-y divide-border">
      {items.map((i, k) => (
        <li key={i.key ?? k} className="flex gap-3 py-3.5">
          <span aria-hidden className={cn("mt-2 h-2 w-2 shrink-0 rounded-full", dot[i.tone ?? "info"])} />
          <div className="min-w-0">
            <p className="font-semibold text-navy">{i.title}</p>
            {i.detail ? <div className="mt-0.5 text-sm text-muted">{i.detail}</div> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function FilterRow({ children }: { children: React.ReactNode }) {
  return <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3 lg:flex lg:flex-wrap">{children}</div>;
}

export function Badge({ label, tone = "neutral" }: { label: string; tone?: Tone | string | null }) {
  const t = (["success", "warning", "danger", "info", "neutral", "ai", "pending"].includes(String(tone)) ? tone : "neutral") as Tone;
  return <StatusBadge tone={t} icon={false}>{label}</StatusBadge>;
}

/** "Tháng 11/2026" từ "2026-11". */
export function periodLabel(code: string): string {
  const [y, m] = code.split("-");
  return `Tháng ${Number(m)}/${y}`;
}

/** 1000 bps → "10%"; 1250 → "12,5%". Chỉ hiển thị (bps là số nguyên). */
export function bpsLabel(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return "Chưa cấu hình";
  const whole = Math.trunc(bps / 100);
  const frac = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return `${whole}${frac ? `,${frac}` : ""}%`;
}

/** "12" / "12,5" / "12.5" (%) → bps nguyên; null nếu không hợp lệ (tối đa 2 chữ số thập phân, không float). */
export function percentToBps(input: string): number | null {
  const s = input.trim().replace(",", ".");
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return bps >= 0 && bps <= 10000 ? bps : null;
}

/** Tiền nhập tay (đồng, có thể có dấu chấm ngăn nghìn) → số nguyên đồng; null nếu trống; "invalid" nếu không phải số nguyên. */
export function parseMoneyInput(input: string): number | null | "invalid" {
  const s = input.trim().replace(/[.\s]/g, "");
  if (!s) return null;
  if (!/^\d{1,15}$/.test(s)) return "invalid";
  return Number(s);
}

/** Lỗi trường từ API (422 field_errors) cho Field.error. */
export function fieldError(err: ApiError | null, key: string): string | null {
  return err?.fieldErrors?.[key] ?? null;
}

export function linesOf(text: string): string[] {
  return text.split(/\n|,/).map((s) => s.trim()).filter(Boolean);
}

/** datetime-local (giờ VN) → ISO có offset +07:00. */
export function vnLocalToIso(v: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  return `${v}:00+07:00`;
}

/** ISO → giá trị datetime-local theo giờ VN. */
export function isoToVnLocal(iso: string): string {
  const d = new Date(Date.parse(iso) + 7 * 3_600_000);
  return d.toISOString().slice(0, 16);
}

export function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true, () => false);
  } catch {
    // trình duyệt chặn clipboard
  }
  return Promise.resolve(false);
}

// ---------------------------------------------------------------- Kiểu dữ liệu API G2

export interface ReadinessItem { key: string; label: string; ok: boolean; detail: string }

export interface ProgramItem {
  id: string;
  code: string;
  name: string;
  products: string[];
  audience: string[];
  audience_labels: string[];
  regions: string;
  starts_on: string | null;
  ends_on: string | null;
  state: string;
  state_label: string;
  status_label: string;
  status_tone: string;
  landing_hosts: string[];
  restricted_channels: string[];
  eligibility: { requirements: string[]; documents: string[]; note?: string } | null;
  new_customer_rule: string | null;
  repurchase_rule: string | null;
  payout_condition: string | null;
  note: string | null;
  policy: { id: string; code: string; version: number; label: string; state: string; demo_only: boolean } | null;
  policy_label: string;
  latest_policy_code: string | null;
  products_label: string;
  active_memberships: number;
  readiness: ReadinessItem[];
  ready: boolean;
  version: number;
}

export interface PolicyRule {
  commission_type: string;
  rate_bps: number;
  base: string;
  rounding: string;
  snapshot_at: string;
  exclude: string[];
  attribution_priority: string[];
  lead_protection_days: number;
  click_window_days: number;
  max_recipients_per_line: number;
  tier_policy: string;
  hold_days: number | null;
  cap_per_order_minor: number | null;
  maturity_requires: string[];
  tax_configuration: null;
  payout_minimum: number | null;
  note?: string;
}

export interface MemberMini { id: string; display_name: string; full_name: string; title?: string | null }

export interface PolicyVersionView {
  id: string;
  policy_code: string;
  version: number;
  label: string;
  title: string;
  state: string;
  state_label: string;
  rule_json: PolicyRule;
  content_hash: string;
  effective_from: string | null;
  effective_to: string | null;
  effective_now: boolean;
  demo_only: boolean;
  change_note: string | null;
  row_version: number;
  pinned_lines: number;
  proposed_by: string | null;
  proposed_by_member: MemberMini | null;
  approved_by_member: MemberMini | null;
  approved_at: string | null;
  approval: { code: string; state: string; content_hash: string; maker: MemberMini | null; decided_by: MemberMini | null; decided_at: string | null; reason: string | null; created_at: string | null } | null;
}

export interface WorkedExample {
  line_id: string;
  order_id: string;
  policy: string | null;
  rate_bps: number | null;
  eligible_minor: string;
  collected_minor: string;
  collected_capped_minor: string;
  refunded_minor: string;
  basis_minor: string | null;
  target_minor: string | null;
  recorded_before_refund_minor: string;
  entry_needed_minor: string | null;
  ledger_net_minor: string;
  matches: boolean | null;
  blocked_reason: string | null;
  exception: string | null;
  entries: { code: string; type: string; amount_minor: string; source_ref: string | null }[];
}

export interface PolicyView {
  code: string;
  program: { id: string; code: string; name: string };
  scope_key: string;
  selected_id: string | null;
  current: PolicyVersionView | null;
  versions: PolicyVersionView[];
  approval_policy: { approver_roles: string[]; require_step_up: boolean; description: string } | null;
  example: WorkedExample | null;
  now: string;
}

export interface SimLine {
  line_id: string;
  order_id: string;
  partner_code: string | null;
  partner_name: string | null;
  pinned_policy: string | null;
  basis_minor: string | null;
  current_target_minor: string | null;
  simulated_target_minor: string | null;
  difference_minor: string | null;
  ledger_net_minor: string;
  status: string;
  note: string;
}

export interface SimResult {
  version: string;
  rate_bps: number;
  lines: SimLine[];
  totals: { lines: number; would_differ: number; blocked: number; current_target_minor: string; simulated_target_minor: string; difference_if_retroactive_minor: string; applied_to_ledger_minor: string };
  note: string;
}

export interface LinkOptions {
  memberships: { id: string; code: string; partner_id: string; partner_code: string; partner_name: string; program_id: string; program_code: string; program_name: string; usable: boolean; blocker: string | null }[];
  landings: { id: string; code: string; title: string; url: string; host: string; program_id: string; program_code: string }[];
  campaigns: { id: string; code: string; name: string; program_id: string; landing_id: string | null; state: string; usable: boolean }[];
  link_domain: string;
  simulated: boolean;
}

export interface LinkItem {
  id: string;
  code: string;
  url: string;
  state: string;
  state_label: string;
  state_reason: string | null;
  expires_at: string | null;
  partner_code: string;
  partner_name: string;
  membership_code: string;
  program_code: string;
  landing: { code: string; title: string; host: string; url: string };
  destination: string;
  campaign: { code: string; name: string } | null;
  channel_label: string | null;
  simulated: boolean;
  tracking: string;
  created_at: string | null;
  stats: { clicks_valid: number; clicks_invalid: number; tracking_gaps: number };
}

export const KIND_LABEL: Record<string, string> = { company: "Đối tác doanh nghiệp", collaborator: "Cộng tác viên", affiliate: "Affiliate" };
export const PRIORITY_LABEL: Record<string, string> = { accepted_protected_lead: "Lead được chấp nhận còn bảo vệ", valid_coupon: "Coupon hợp lệ", last_eligible_click: "Click cuối trong cửa sổ" };
export const POLICY_TONE: Record<string, Tone> = { draft: "neutral", review: "pending", scheduled: "info", active: "success", retired: "neutral", rejected: "danger" };
