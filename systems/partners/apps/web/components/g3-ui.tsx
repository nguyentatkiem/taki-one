"use client";
/**
 * Thành phần dùng chung của nhóm G3 (M14-M17, M36): kiểu dữ liệu theo response API G3, thẻ trắng có tiêu đề, danh sách chấm xanh,
 * thẻ bước đánh số (M16), hàng nhãn-giá trị có vạch, tiền rút gọn. Không chứa số liệu viết cứng.
 */
import * as React from "react";
import { StatusBadge, cn, type Tone } from "@taki/design-system";
import { vndShort } from "@taki/domain";
import type { MemberLite } from "@/components/common";

// ---------------------------------------------------------------- Kiểu dữ liệu

export interface PartnerLite { id: string; code: string; name: string; kind?: string; status?: string }
export type Commission = { gross_earned: string; earned_net: string; holding: string; available: string; reserved: string; paid: string; recoverable: string };

export interface OrderRow {
  order_id: string;
  partner: PartnerLite | null;
  program_code: string | null;
  period_code: string | null;
  confirmed_at: string | null;
  customer_code: string;
  order_status: string;
  eligible: string;
  collected: string;
  refunded: string;
  commission: Commission;
  category: string;
  category_label: string;
  attribution_state: string;
  attribution_label: string;
  lines_count: number;
  line_ids: string[];
}

export interface OrdersData {
  items: OrderRow[];
  counts: Record<string, number>;
  totals: { collected: string; refunded: string; earned_net: string; holding: string; currency: string; denominator: number };
  filter: { program: string | null; period: string | null; status: string; partner: string | null };
  category_labels: Record<string, string>;
}

export interface EvidenceView {
  id: string;
  kind: string;
  partner: PartnerLite | null;
  eligible: boolean | null;
  reason: string | null;
  winner: boolean;
  selected: boolean;
  late: boolean;
  source: string;
  occurred_at: string | null;
  received_at: string | null;
  protected_until: string | null;
}

export interface TimelineStep { no: string; key: string; rule: string; rule_label: string; title: string; status: "winner" | "tie" | "no_eligible" | "not_considered"; summary: string; window: string | null; evidence: EvidenceView[] }

export interface ReviewView {
  code: string;
  state: string;
  requested_partner: PartnerLite | null;
  reason: string;
  outcome: string | null;
  evidence: { id: string; kind: string; partner: PartnerLite | null; late: boolean; reason: string | null; occurred_at: string | null; received_at: string | null }[];
  created_by: MemberLite | null;
  created_at: string;
  decided_by: MemberLite | null;
  decided_at: string | null;
  version: number;
}

export interface AttributionData {
  order_id: string;
  line: { line_id: string; order_id: string; product_name: string; customer_code: string; confirmed_at: string | null; eligible: string; collected: string; refunded: string; order_status: string; commission: Commission; policy: { label: string } | null; partner_id: string | null };
  lines: { id: string; line_no: number; attribution_state: string }[];
  policy: { id: string; code: string; version: number; label: string; demo_only: boolean; lead_protection_days: number; click_window_days: number; priority: string[] } | null;
  current: { revision: number; state: string; state_label: string; rule: string; rule_label: string; winner: PartnerLite | null; window: string | null; decided_at: string | null; decided_by: MemberLite | null; reason_code: string; reason: string | null; locked: boolean; demo: boolean; policy_label: string | null; locked_at: string | null } | null;
  steps: TimelineStep[];
  revisions: { revision: number; state: string; state_label: string; rule: string; rule_label: string; winner: PartnerLite | null; winner_evidence_id: string | null; decided_at: string | null; decided_by: MemberLite | null; reason_code: string; reason: string | null; evidence_count: number; supersedes: number | null }[];
  reviews: ReviewView[];
  late_evidence: { id: string; kind: string; partner: PartnerLite | null; state: string | null; occurred_at: string | null; received_at: string | null; has_review: boolean }[];
  lead_case: { code: string; state: string; reviewer: MemberLite | null } | null;
  candidates: { partner: PartnerLite | null; evidence: { id: string; kind: string; eligible: boolean | null; reason: string | null; late: boolean }[] }[];
  conflicts: { member: MemberLite | { id: string }; reason: string }[];
  can: { decide: boolean; decide_reason: string | null; claim: boolean; expected_revision: number };
  note: string;
}

export interface LeadCaseData {
  id: string;
  code: string;
  state: string;
  signal: string;
  protection_note: string | null;
  created_at: string;
  decision: string | null;
  decision_reason: string | null;
  decided_at: string | null;
  reviewer: MemberLite | null;
  assigned_by: MemberLite | null;
  assigned_at: string | null;
  winner_referral_code: string | null;
  attribution_revision: number | null;
  version: number;
  policy: { code: string; version: number; label: string; lead_protection_days: number | null } | null;
  order: { order_id: string; line_id: string; confirmed_at: string | null; attribution_state: string; attribution_revision: number | null; collected: string; earned_net: string; partner: PartnerLite | null } | null;
  claims: {
    label: string;
    referral: { id: string; code: string; state: string; state_label: string; occurred_at: string | null; received_at: string | null; protected_until: string | null; evidence_ref: string; consent_ref: string; need: string | null; channel: string | null; created_via: string | null; contact_masked: string | null; organization: string | null };
    partner: PartnerLite | null;
    comparison: string;
    priority_note: string;
    protected_at_confirmation: boolean | null;
    outcome: "pending" | "winner" | "not_selected";
  }[];
  conflicts: { member_id: string; reason: string }[];
  can: { assign: boolean; assign_reason: string | null; decide: boolean; decide_reason: string | null; view_contact: boolean };
  contact_note: string;
}

// ---------------------------------------------------------------- Trình bày

/** Thẻ trắng có tiêu đề như ảnh mẫu (M14-M17). */
export function G3Card({ title, actions, children, className, id }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; id?: string }) {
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

/** Danh sách chấm xanh có vạch ngăn (Kiểm tra trước khi gửi, Hướng xử lý). */
export function DotList({ items }: { items: { key: string; title: React.ReactNode; detail?: React.ReactNode; tone?: "info" | "success" | "warning" | "muted"; extra?: React.ReactNode }[] }) {
  const dot = { info: "bg-primary", success: "bg-success", warning: "bg-warning", muted: "bg-border-strong" } as const;
  return (
    <ul className="divide-y divide-border">
      {items.map((i) => (
        <li key={i.key} className="flex gap-3 py-4 first:pt-0">
          <span className={cn("mt-2 h-2 w-2 shrink-0 rounded-full", dot[i.tone ?? "info"])} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-navy">{i.title}</p>
            {i.detail ? <p className="mt-1 text-sm text-muted">{i.detail}</p> : null}
            {i.extra ? <div className="mt-3">{i.extra}</div> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Hàng nhãn-giá trị có vạch (M16 "Kết quả ghi nhận"). */
export function LabelRows({ rows }: { rows: { label: React.ReactNode; value: React.ReactNode }[] }) {
  return (
    <dl className="divide-y divide-border">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,140px)_1fr] gap-3 py-3.5 text-[15px]">
          <dt className="text-muted">{r.label}</dt>
          <dd className="min-w-0 font-semibold text-navy">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Tiền rút gọn như ảnh mẫu ("10 triệu / 0"); "0" giữ là 0. */
export function shortMoney(v: string | null | undefined): string {
  if (v === null || v === undefined) return "Chưa xác định";
  return v === "0" ? "0" : vndShort(v);
}

const STEP_TONE: Record<TimelineStep["status"], { tone: Tone; label: string }> = {
  winner: { tone: "success", label: "Được chọn" },
  tie: { tone: "warning", label: "Đồng hạng" },
  no_eligible: { tone: "neutral", label: "Không đủ điều kiện" },
  not_considered: { tone: "neutral", label: "Không xét" }
};

export function StepBadge({ status }: { status: TimelineStep["status"] }) {
  const t = STEP_TONE[status];
  return <StatusBadge tone={t.tone}>{t.label}</StatusBadge>;
}

/** Nhãn loại bằng chứng. */
export function kindLabel(kind: string): string {
  return ({ lead: "Lead", coupon: "Coupon", click: "Click", utm: "UTM" } as Record<string, string>)[kind] ?? kind;
}

export function EligibleBadge({ e }: { e: { eligible: boolean | null; winner?: boolean; late?: boolean } }) {
  if (e.winner) return <StatusBadge tone="success">Người hưởng</StatusBadge>;
  if (e.late && e.eligible === null) return <StatusBadge tone="warning">Đến muộn · chờ xét</StatusBadge>;
  if (e.eligible === true) return <StatusBadge tone="info">Hợp lệ · bị loại</StatusBadge>;
  if (e.eligible === false) return <StatusBadge tone="neutral">Không đủ điều kiện</StatusBadge>;
  return <StatusBadge tone="pending">Chờ xét</StatusBadge>;
}
