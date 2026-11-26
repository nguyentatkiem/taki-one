"use client";
/**
 * Kiểu dữ liệu và thành phần nhỏ dùng chung của nhóm G2 (khách hàng 360, doanh nghiệp, phân khúc, tái mua, tìm kiếm).
 * Mọi số liệu lấy từ API; ở đây chỉ có nhãn hiển thị.
 */
import * as React from "react";
import { StatusBadge, type Tone } from "@taki/design-system";
import type { MemberLite } from "./common";

export const LIFECYCLE_TONE: Record<string, Tone> = { prospect: "info", customer: "success", former: "neutral" };
export const CONSENT_TONE: Record<string, Tone> = { granted: "success", denied: "danger", withdrawn: "danger", unknown: "neutral" };
export const CHANNELS = [
  { value: "phone", label: "Điện thoại" },
  { value: "email", label: "Email" },
  { value: "zalo", label: "Zalo" },
  { value: "sms", label: "SMS" },
  { value: "messenger", label: "Messenger" }
];
export const PURPOSES = [
  { value: "care", label: "Chăm sóc" },
  { value: "transactional", label: "Giao dịch" },
  { value: "marketing", label: "Tiếp thị" }
];
export const CONSENT_STATUSES = [
  { value: "granted", label: "Đồng ý" },
  { value: "denied", label: "Từ chối" },
  { value: "withdrawn", label: "Rút lại đồng ý" },
  { value: "unknown", label: "Chưa xác định" }
];
export const ROLE_OPTIONS = [
  { value: "decision_maker", label: "Người quyết định" },
  { value: "influencer", label: "Người ảnh hưởng" },
  { value: "champion", label: "Người ủng hộ" },
  { value: "accountant", label: "Kế toán" },
  { value: "technical", label: "Đầu mối kỹ thuật" },
  { value: "user", label: "Người dùng / đầu mối triển khai" },
  { value: "other", label: "Khác" }
];
export const label = (list: { value: string; label: string }[], v: string | null | undefined) => list.find((x) => x.value === v)?.label ?? v ?? "";

export interface ContactCheck { channel: string; purpose: string; label: string; allowed: boolean; reason: string | null; consent_status: string; suppressed: boolean }
export interface Relation { id: string; account_id: string; account_name: string; legal_name: string; customer_id: string; own: boolean; role: string; role_label: string; is_primary: boolean; valid_from: string | null; valid_to: string | null; state: "active" | "expired" | "upcoming"; note: string | null; version: number }
export interface Contact360 { id: string; display_name: string; title: string | null; email: string | null; phone: string | null; phone_shared: boolean; verified_at: string | null; city: string | null; version: number; contact_masked: boolean; is_primary: boolean; relations: Relation[]; other_organizations: number; contactability: ContactCheck[]; callable: boolean }
export interface QuoteBrief { id: string; code: string; version_id: string | null; version_no: number | null; status: string | null; net_before_tax: string | null; discount_pct: string | null; total: string | null; tax_state: string | null; currency: string; link: string }
export interface Opp360 { id: string; code: string; name: string; status: string; stage: { id: string; name: string; probability: string }; pipeline: { id: string; name: string }; product: { id: string; name: string } | null; need: string | null; amount: string | null; agreed_amount: string | null; currency: string; expected_close_date: string | null; next_action: string | null; next_action_due_at: string | null; owner: MemberLite | null; contact_id: string | null; closed_at: string | null; original_opportunity_id: string | null; renewal_reason: string | null; version: number; link: string; quotes: QuoteBrief[] }
export interface Customer360 {
  customer: { id: string; code: string; kind: string; kind_label: string; display_name: string; lifecycle: string; lifecycle_label: string; segment: string | null; region: string | null; tags: string[]; owner: MemberLite | null; team_id: string | null; is_test: boolean; created_at: string; updated_at: string; version: number; primary_contact_id: string | null; account_id: string | null };
  access: "read" | "edit";
  can: { edit: boolean; merge: boolean; manage_consent: boolean; create_opportunity: boolean; create_task: boolean; share: boolean; ask_ai: boolean; open_inbox: boolean; data_request: boolean; manage_data_request: boolean };
  source: { source: string; source_system: string; campaign: string | null; utm_source: string | null; lead: { id: string; code: string; link: string } | null } | null;
  contacts: Contact360[];
  accounts: { id: string; legal_name: string; short_name: string | null; tax_code: string | null; industry: string | null; size_band: string | null; website: string | null; address: string | null; parent_account_id: string | null; is_main: boolean; version: number; link: string }[];
  opportunities: Opp360[];
  totals: { open_count: number; open_amounts: { currency: string; amount: string }[]; won_count: number; won_amounts: { currency: string; amount: string }[]; definition: string };
  focus: (Opp360 & { pending_quote: QuoteBrief | null }) | null;
  orders: { id: string; opportunity_id: string; external_order_id: string | null; status: string; order_total: string | null; currency: string; source_system: string; gross_received: string | null; refunded: string | null; net_received: string | null; outstanding: string | null; as_of: string | null; cancelled: boolean; link: string }[] | null;
  orders_hidden_reason: string | null;
  handoffs: { id: string; opportunity_id: string; status: string; target_system: string; enrollment_state: string; receiver: MemberLite | null; sent_at: string | null; received_at: string | null; completed_at: string | null; link: string }[];
  consents: { id: string; contact_id: string | null; channel: string; purpose: string; status: string; source: string; text_version: string | null; recorded_at: string; recorded_by: MemberLite | null; revoked_at: string | null; superseded_at: string | null; current: boolean; note: string | null }[];
  suppressions: { id: string; contact_id: string | null; channel: string | null; purpose: string | null; reason: string; created_by: MemberLite | null; created_at: string }[];
  segments: { id: string; name: string; kind: string; link: string }[];
  entitlements: { id: string; product: { id: string; name: string }; opportunity_id: string | null; starts_on: string | null; ends_on: string | null; benefits: string[]; status: string; source_system: string }[];
  support_cases: { id: string; code: string; subject: string; severity: string; status: string; blocks_upsell: boolean; opened_at: string; resolved_at: string | null; source_system: string }[];
  upsell_blocked: boolean;
  data_requests: { id: string; kind: string; status: string; identity_verified: boolean; owner: MemberLite | null; requested_via: string | null; note: string | null; created_at: string; due_at: string | null; closed_at: string | null; version: number }[];
  duplicates: { id: string; object_type: string; match_on: string; confidence: string; shared_contact: boolean; note: string | null; other: { id: string; code: string; display_name: string; link: string } }[];
}
export interface TimelineItem { id: string; kind: string; source_type: string; source_id: string; sub_kind?: string; at: string | null; author: MemberLite | null; author_label?: string | null; source_label: string; title: string; summary: string | null; status: string | null; private?: boolean; flags?: boolean; amount?: string | null; currency?: string; opportunity: { id: string; code: string | null } | null; link: string | null }

export const SUPPORT_STATE: Record<string, { label: string; tone: Tone }> = { open: { label: "Đang mở", tone: "warning" }, pending: { label: "Đang chờ", tone: "pending" }, resolved: { label: "Đã xử lý", tone: "success" } };
export const ENT_STATE: Record<string, { label: string; tone: Tone }> = { active: { label: "Đang hiệu lực", tone: "success" }, expired: { label: "Đã hết hạn", tone: "neutral" }, cancelled: { label: "Đã huỷ", tone: "neutral" } };
export const REL_STATE: Record<string, { label: string; tone: Tone }> = { active: { label: "Đang hiệu lực", tone: "success" }, expired: { label: "Hết hiệu lực", tone: "neutral" }, upcoming: { label: "Chưa hiệu lực", tone: "pending" } };
export const DR_KIND: Record<string, string> = { export: "Xuất dữ liệu", correct: "Sửa dữ liệu", delete: "Xoá dữ liệu" };
export const DR_STATUS: Record<string, { label: string; tone: Tone }> = { open: { label: "Mới tiếp nhận", tone: "info" }, in_progress: { label: "Đang xử lý", tone: "pending" }, completed: { label: "Hoàn tất", tone: "success" }, rejected: { label: "Từ chối", tone: "neutral" } };
export const ORDER_STATUS: Record<string, string> = { requested: "Đã yêu cầu", linked: "Đã liên kết", failed: "Lỗi", needs_reconcile: "Cần đối soát", cancelled: "Đã huỷ" };
export const ELIG: Record<string, { label: string; tone: Tone }> = { allowed: { label: "Được liên hệ", tone: "success" }, needs_confirmation: { label: "Cần xác nhận", tone: "warning" }, blocked: { label: "Không liên hệ", tone: "danger" } };

export function LifecyclePill({ value, labelText }: { value: string; labelText: string }) {
  return <StatusBadge tone={LIFECYCLE_TONE[value] ?? "neutral"}>{labelText}</StatusBadge>;
}

export function ContactCheckPill({ c }: { c: Pick<ContactCheck, "allowed" | "reason" | "suppressed" | "consent_status"> }) {
  if (c.allowed) return <StatusBadge tone="success" title={c.consent_status === "unknown" ? "Chưa có xác nhận đồng ý; kiểm tra lại trước khi gửi" : undefined}>Được phép</StatusBadge>;
  return <StatusBadge tone={c.suppressed ? "danger" : "warning"} title={c.reason ?? undefined}>{c.suppressed ? "Đang chặn" : "Không được phép"}</StatusBadge>;
}

/** Nháp lưu cục bộ khi mất mạng (khoá taki_crm_draft:<...>); không giả đã gửi. */
export function useDraft<T>(key: string, initial: T): [T, (v: T | ((x: T) => T)) => void, () => void] {
  const storageKey = `taki_crm_draft:${key}`;
  const [v, setV] = React.useState<T>(() => {
    if (typeof window === "undefined") return initial;
    try {
      const raw = window.localStorage.getItem(storageKey);
      return raw ? { ...initial, ...JSON.parse(raw) } : initial;
    } catch {
      return initial;
    }
  });
  const set = React.useCallback((x: T | ((p: T) => T)) => {
    setV((prev) => {
      const next = typeof x === "function" ? (x as (p: T) => T)(prev) : x;
      try { window.localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* bỏ qua khi bộ nhớ đầy */ }
      return next;
    });
  }, [storageKey]);
  const clear = React.useCallback(() => {
    try { window.localStorage.removeItem(storageKey); } catch { /* bỏ qua */ }
  }, [storageKey]);
  return [v, set, clear];
}

/** ISO → giá trị cho input datetime-local theo giờ Việt Nam. */
export function toLocalInput(iso: string): string {
  const d = new Date(Date.parse(iso) + 7 * 3600_000);
  return d.toISOString().slice(0, 16);
}

/** Giá trị input datetime-local (giờ Việt Nam) → ISO UTC. */
export function fromLocalInput(v: string): string {
  return new Date(`${v}:00+07:00`).toISOString();
}

export function fieldErr(fe: Record<string, string> | undefined, ...keys: string[]): string | null {
  if (!fe) return null;
  for (const k of keys) if (fe[k]) return fe[k];
  return null;
}
