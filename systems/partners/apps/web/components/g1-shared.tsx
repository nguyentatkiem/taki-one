"use client";
/**
 * Thành phần dùng chung của nhóm G1 (M02-M06, M34): kiểu dữ liệu từ API, thẻ trắng có tiêu đề, ô thông tin dạng hộp (M03/M04),
 * danh sách chấm xanh (Kiểm tra trước khi gửi, Việc cần hoàn tất), hàng nhãn-giá trị có vạch (M05/M06). Không chứa số liệu viết cứng.
 */
import * as React from "react";
import Link from "next/link";
import { StatusBadge, cn, type Tone } from "@taki/design-system";
import type { MemberLite } from "@/components/common";

// ---------------------------------------------------------------- Kiểu dữ liệu (theo response của API G1)

export interface MembershipView {
  id: string;
  code: string;
  partner_id: string;
  program: { id: string; code: string; name: string; state: string };
  state: string;
  state_label: string;
  state_tone: Tone;
  agreement_code: string;
  agreement_version_required: number;
  agreement_version_accepted: number | null;
  needs_acceptance: boolean;
  usable: boolean;
  blocker: { code: string; message: string } | null;
  valid_from: string | null;
  valid_to: string | null;
  tier: string | null;
  state_reason: string | null;
  updated_at: string | null;
  version: number;
  actions: Record<"activate" | "suspend" | "reinstate" | "terminate", string | null>;
  owner?: MemberLite | null;
  policy?: { code: string; version: number; demo_only: boolean } | null;
}

export interface PartnerListItem {
  id: string;
  code: string;
  name: string;
  kind: string;
  kind_label: string;
  status: string;
  status_label: string;
  status_tone: Tone;
  owner: MemberLite | null;
  owner_name: string | null;
  programs: string[];
  memberships: { id: string; code: string; program_code: string; program_name: string; state: string; state_label: string; state_tone: Tone; needs_acceptance: boolean; agreement: string }[];
  created_at: string;
  version: number;
}

export interface PartnerListData {
  items: PartnerListItem[];
  summary: { total_in_scope: number; by_status: Record<string, number>; filtered: number };
  options: { programs: { id: string; code: string; name: string; state: string }[]; owners: { id: string; display_name: string }[]; statuses: { key: string; label: string }[]; kinds: { key: string; label: string }[] };
  can: { export: boolean; invite: boolean; create_application: boolean };
}

export interface Partner360 {
  partner: { id: string; code: string; name: string; kind: string; kind_label: string; kind_short: string; status: string; status_label: string; status_tone: Tone; legal_name: string | null; owner: MemberLite | null; channels: string[]; contact_masked: string | null; has_identity_profile: boolean; created_at: string; version: number };
  memberships: MembershipView[];
  acceptances: { code: string; version: number; content_hash: string; evidence_ref: string; accepted_at: string; actor: string | null }[];
  balances: { holding: string; available: string; reserved: string; paid: string; recoverable: string; gross_earned: string; reversed: string; recovered: string; net_earned: string; entry_count: number; updated_at: string | null; note?: string } | null;
  balances_reason: string | null;
  earn_orders: string[];
  orders: { id: string; order_id: string; customer_code: string; eligible: string; collected: string; refunded: string; order_status: string; attribution_state: string; attribution_label: string; confirmed_at: string; holding?: string | null; available?: string | null; reserved?: string | null; paid?: string | null; earned_net?: string | null }[];
  orders_reason: string | null;
  statements: { code: string; period_code: string; state: string; state_label: string; revision: number; available_minor: string; holding_minor: string; issued_at: string | null }[];
  payout_profile: { visible: boolean; label: string; state?: string; state_label?: string; masked?: string | null; bank_name?: string; profile_version?: number };
  disputes_open: number;
  risk_open: number;
  todos: { key: string; title: string; detail: string; href: string | null; tone: string }[];
  history: { at: string; kind: string; title: string; detail: string | null; actor: string | null }[];
  can: { manage_membership: boolean; invite: boolean; view_statements: boolean };
}

export interface ApplicationDetail {
  id: string;
  code: string;
  kind: string;
  partner_type: string;
  partner_type_label: string;
  applicant_name: string | null;
  contact_masked: string | null;
  has_contact: boolean;
  channel: string | null;
  channels: string[];
  purpose: string | null;
  program: { id: string; code: string; name: string; state: string } | null;
  consent: boolean;
  consent_at: string | null;
  state: string;
  state_label: string;
  state_tone: Tone;
  revision: number;
  sensitive: boolean;
  source: string;
  source_label: string;
  author: MemberLite | null;
  requester_label: string;
  reviewer: MemberLite | null;
  decision: string | null;
  decision_reason: string | null;
  decided_at: string | null;
  info_request: string | null;
  partner: { id: string; code: string; name: string; status: string } | null;
  created_at: string;
  updated_at: string;
  version: number;
  current_hash: string | null;
  revisions: { revision: number; content_hash: string; actor: MemberLite; created_at: string; snapshot: Record<string, unknown> }[];
  checks: { key?: string; label: string; ok: boolean; detail: string }[];
  duplicate_signals: { signal: string; detail: string; source?: string }[];
  missing: { field: string; label: string }[];
  allowed_decisions: Record<"approve" | "reject" | "request_info", string | null>;
  can_edit: boolean;
  can_submit: boolean;
  membership: { id: string; code: string; state: string; state_label: string; agreement_code: string; agreement_version_required: number; agreement_version_accepted: number | null } | null;
  history: { action: string; actor_name: string | null; summary: string; reason: string | null; outcome: string; occurred_at: string }[];
}

export interface ApplicationListItem {
  id: string;
  code: string;
  applicant_name: string | null;
  partner_code: string | null;
  partner_type: string;
  partner_type_label: string;
  channel: string | null;
  program_code: string | null;
  program_name: string | null;
  state: string;
  state_label: string;
  state_tone: Tone;
  revision: number;
  sensitive: boolean;
  source: string;
  consent: boolean;
  author: MemberLite | null;
  reviewer: MemberLite | null;
  updated_at: string;
}

export interface AgreementVersionView {
  id: string;
  code: string;
  version: number;
  title: string;
  body: string;
  sections: { title: string; text: string }[];
  content_hash: string;
  material_change: boolean;
  state: string;
  state_label: string;
  effective_from: string | null;
  source_ref: string | null;
  created_at: string;
}

export interface AgreementDetail {
  code: string;
  program: { id: string; code: string; name: string } | null;
  current: AgreementVersionView;
  viewing: AgreementVersionView;
  versions: { version: number; title: string; state: string; state_label: string; content_hash: string; material_change: boolean; effective_from: string | null; created_at: string }[];
  acceptances: { id: string; version: number; content_hash: string; partner: { id: string; code: string; name: string }; actor: MemberLite | null; evidence_ref: string; accepted_at: string }[];
  memberships: { id: string; code: string; state: string; partner: { id: string; code: string; name: string }; required: number; accepted: number | null; needs_acceptance: boolean }[];
  partners: { code: string; name: string }[];
  focus: { partner: { id: string; code: string; name: string }; accepted_version: number | null; accepted_hash: string | null; accepted_at: string | null; evidence_ref: string | null; accepted_hash_matches_version: boolean | null; memberships: { code: string; state: string; required: number; accepted: number | null; needs_acceptance: boolean }[] } | null;
  signature: { label: string; connected: boolean };
  document_source: string;
  is_template: boolean;
  can_publish: boolean;
}

// ---------------------------------------------------------------- Thành phần trình bày

/** Thẻ trắng có tiêu đề như ảnh mẫu (M02-M06). */
export function G1Card({ title, actions, children, className, id }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; id?: string }) {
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

/** Ô thông tin dạng hộp chỉ đọc (M04: Loại / Kênh / Chương trình / Trạng thái). */
export function FieldBox({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-sm text-muted">{label}</p>
      <div className="flex min-h-11 items-center break-words rounded-lg border border-border-strong bg-surface px-3 py-2 text-[15px] text-navy">{children}</div>
    </div>
  );
}

/** Danh sách chấm xanh có vạch ngăn (Kiểm tra trước khi gửi, Việc cần hoàn tất, mục kiểm tra M04). */
export function DotItems({ items, empty }: { items: { key?: string; title: React.ReactNode; detail?: React.ReactNode; href?: string | null; tone?: "info" | "warning" | "success" | "danger" }[]; empty?: React.ReactNode }) {
  if (!items.length) return <>{empty ?? <p className="text-sm text-muted">Không có mục nào.</p>}</>;
  const dot = { info: "bg-primary", warning: "bg-warning", success: "bg-success", danger: "bg-danger" };
  return (
    <ul className="divide-y divide-border">
      {items.map((i, k) => {
        const body = (
          <span className="flex gap-3 py-4">
            <span aria-hidden className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", dot[i.tone ?? "info"])} />
            <span className="min-w-0">
              <span className="block font-semibold text-navy">{i.title}</span>
              {i.detail ? <span className="mt-1 block text-sm text-muted">{i.detail}</span> : null}
            </span>
          </span>
        );
        return <li key={i.key ?? k}>{i.href ? <Link href={i.href} className="block rounded-md hover:bg-subtle">{body}</Link> : body}</li>;
      })}
    </ul>
  );
}

/** Hàng nhãn-giá trị có vạch (M05 Quan hệ hợp tác, M06 Phiên bản và bằng chứng). */
export function KVRows({ items }: { items: { label: React.ReactNode; value: React.ReactNode }[] }) {
  return (
    <dl className="divide-y divide-border border-b border-border">
      {items.map((i, k) => (
        <div key={k} className="grid grid-cols-1 gap-1 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] sm:gap-4">
          <dt className="text-sm text-muted">{i.label}</dt>
          <dd className="min-w-0 break-words font-semibold text-navy">{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LabelBadge({ label, tone }: { label: string; tone?: Tone | string | null }) {
  return <StatusBadge tone={(tone as Tone) ?? "neutral"}>{label}</StatusBadge>;
}

/** Hash rút gọn có title đầy đủ (bấm giữ để xem). */
export function ShortHash({ hash }: { hash: string | null | undefined }) {
  if (!hash) return <span className="text-muted">Chưa có</span>;
  return <span className="font-mono text-xs" title={hash}>{hash.replace(/^sha256:/, "").slice(0, 12)}…</span>;
}

/** Thông báo lỗi 409 dạng "tải lại bản mới" cho thao tác trên phiên bản cũ. */
export function isConflict(err: { status?: number; code?: string } | null | undefined): boolean {
  return Boolean(err && err.status === 409);
}
