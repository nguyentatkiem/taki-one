"use client";
/**
 * G1 · kiểu dữ liệu và thành phần dùng chung cho Danh sách lead (M04/M34) và Chi tiết lead (M05).
 * Kiểu bám đúng response của apps/api/src/routes/modules/g1-leads.ts, g1-lead-actions.ts, g1-shared.ts (leadRowDto).
 * Máy chủ luôn kiểm quyền, phiên bản và máy trạng thái; giao diện chỉ hiển thị và gửi lệnh.
 */
import * as React from "react";
import { Mail, Phone, EyeOff } from "lucide-react";
import { StatusBadge } from "@taki/design-system";
import { LEAD_STATUS_LABELS, SOURCE_LABELS } from "@taki/contracts";
import { SlaBadge, type MemberLite } from "@/components/common";
import { useApi, type ApiError } from "@/lib/api";
import { dateTime } from "@/lib/format";

// ---------------------------------------------------------------- Kiểu dữ liệu

export type MemberV = MemberLite;
export interface SlaPart { due_at: string | null; done_at: string | null; state: string; business_minutes: number | null }
export interface SlaInfo { state: string; kind: "accept" | "first_contact" | null; due_at: string | null; breached_at: string | null; accept: SlaPart; first_contact: SlaPart }

export interface LeadRow {
  id: string;
  code: string;
  kind: "b2b" | "b2c";
  full_name: string | null;
  org_name: string | null;
  title: string | null;
  display_name: string;
  phone: string | null;
  email: string | null;
  contact_masked: boolean;
  has_valid_contact: boolean;
  region: string | null;
  source: string;
  source_system: string | null;
  source_label: string;
  campaign: { id: string; name: string; code: string } | null;
  need: string | null;
  product: { id: string; name: string; sku: string } | null;
  owner: MemberV | null;
  team: { id: string; name: string; code: string; lead_member_id: string | null } | null;
  duty_member: MemberV | null;
  status: string;
  status_label: string;
  status_reason: string | null;
  queue_reason: string | null;
  score: number | null;
  score_version: number | null;
  scored_at: string | null;
  sla: SlaInfo;
  received_at: string | null;
  assigned_at: string | null;
  accepted_at: string | null;
  next_action: string | null;
  next_action_due_at: string | null;
  is_test: boolean;
  converted_opportunity_id: string | null;
  version: number;
  can: { edit: boolean; accept: boolean; assign: boolean };
}

export interface LeadSummary {
  total: number;
  period: string;
  new_in_period: { value: number; definition: string };
  qualified: number;
  unassigned: number;
  needs_info: number;
  sla_breached: number;
  to_accept_mine: number;
  by_status: { status: string; label: string; n: number }[];
  by_source: { source: string; label: string; n: number }[];
}

export interface LeadListData { items: LeadRow[]; summary: LeadSummary; sort: string }

export interface QualField { key: string; label: string; value: string | null; display: string | null; is_unknown: boolean; missing: boolean }
export interface ScoreReason { key: string; label: string; category: "fit" | "engagement"; points: number; evidence: string }

export interface LeadDetail extends Omit<LeadRow, "can"> {
  can: { edit: boolean; accept: boolean; assign: boolean; convert: boolean; merge: boolean; transition: boolean };
  phone_raw: string | null;
  created_by: MemberV | null;
  import_batch_id: string | null;
  external_id: string | null;
  raw_source_ref: string | null;
  captured_at: string | null;
  qualification: QualField[];
  qualified_at: string | null;
  qualified_by: MemberV | null;
  qualified_missing: { key: string; label: string }[];
  transitions: { to: string; label: string }[];
  engagement: Record<string, unknown>;
  utm: Record<string, string>;
  utm_norm: Record<string, string>;
  first_touch: { campaign_id: string; source: string; medium: string | null; at: string } | null;
  last_touch: { campaign_id: string; source: string; medium: string | null; at: string } | null;
  touchpoints: { id: string; kind: string; campaign: { id: string; name: string; code: string } | null; utm: Record<string, string>; occurred_at: string | null; source_system: string }[];
  attribution_changes: { id: string; field: string; before: unknown; after: unknown; reason: string; changed_by: MemberV | null; changed_at: string | null }[];
  score_detail: { score: number | null; fit: number | null; engagement: number | null; version: number | null; active_version: number; is_current: boolean; scored_at: string | null; reasons: ScoreReason[]; missing: { field: string; label: string }[]; fit_max: number; engagement_max: number; meaning: string };
  calendar: { timezone: string; days: number[]; start: string; end: string; breaks: { start: string; end: string }[]; holidays: string[] };
  events: { id: string; source_system: string; external_id: string | null; outcome: string; payload: unknown; payload_expires_at: string | null; received_at: string | null; correlation_id: string | null }[];
  owner_history: { id: string; kind: string; from: MemberV | null; to: MemberV | null; reason: string | null; rule: { id: string; name: string } | null; changed_by: MemberV | null; by_system: boolean; changed_at: string | null }[];
  activities: { id: string; kind: string; subject: string; status: string; due_at: string | null; start_at: string | null; done_at: string | null; outcome: string | null; outcome_note: string | null; owner: MemberV | null; created_at: string | null }[];
  consents: { id: string; channel: string; purpose: string; status: string; source: string; text_version: string | null; recorded_at: string | null; revoked_at: string | null }[];
  suppressions: { channel: string | null; purpose: string | null; reason: string; created_at: string | null }[];
  contactability: { channel: string; purpose: string; allowed: boolean; reason: string | null; consent_status: string }[];
  duplicates: { id: string; match_on: string; confidence: string; shared_contact: boolean; note: string | null; created_at: string | null; other: { id: string; code: string; name: string | null; owner: MemberV | null; status: string; status_label: string } | null }[];
  merges: { id: string; primary_id: string; merged_id: string; reason: string; merged_by: MemberV | null; merged_at: string | null; field_choices: Record<string, string>; affected: Record<string, number> }[];
  merged_into_id: string | null;
  conversion: {
    converted_at: string | null;
    converted_by: MemberV | null;
    customer: { id: string | null; code: string | null; name: string | null; visible: boolean } | null;
    opportunity: { id: string | null; code: string | null; name: string | null; status?: string; visible: boolean } | null;
    account_id: string | null;
    contact_id: string | null;
  } | null;
}

export interface RefData {
  teams: { id: string; code: string; name: string; kind: string; lead_member_id: string | null }[];
  pipelines: { id: string; code: string; name: string; kind: string }[];
  products: { id: string; sku: string; name: string; kind: string; segment: string; price: string | null }[];
  campaigns: { id: string; code: string; name: string; channel: string }[];
  today: string;
  timezone: string;
  currency: string;
}

export interface DupCandidate { type: "lead" | "contact"; id: string; code: string | null; name: string; org_name?: string | null; owner: MemberV | null; status: string | null; match_on: string[]; shared_contact: boolean; customer_id?: string | null; phone?: string | null; email?: string | null; contact_masked?: boolean }

// ---------------------------------------------------------------- Hằng số nhãn

export const STATUS_OPTIONS = Object.entries(LEAD_STATUS_LABELS).map(([key, label]) => ({ key, label }));
export const SOURCE_OPTIONS = Object.entries(SOURCE_LABELS).map(([key, label]) => ({ key, label }));
export const SLA_OPTIONS = [
  { key: "open", label: "Đang chạy SLA" },
  { key: "breached", label: "Quá hạn" },
  { key: "at_risk", label: "Sắp đến hạn" },
  { key: "pending", label: "Còn trong hạn" },
  { key: "met", label: "Đúng hạn" }
];
export const KIND_LABELS: Record<string, string> = { b2b: "Khách doanh nghiệp", b2c: "Khách cá nhân" };
export const BULK_STATUS_TARGETS = [
  { key: "verifying", label: "Đang xác minh" },
  { key: "nurturing", label: "Nuôi dưỡng" },
  { key: "unqualified", label: "Chưa phù hợp" },
  { key: "unreachable", label: "Không liên hệ được" }
];
export const REASON_REQUIRED = new Set(["nurturing", "unqualified", "unreachable"]);
export const OWNER_KIND_LABELS: Record<string, string> = { routed: "Chia theo quy tắc", assigned: "Phân công", accepted: "Nhận lead", transferred: "Chuyển chủ", handover: "Bàn giao do nghỉ việc", queued: "Vào hàng chờ", released: "Trả lại hàng chờ" };
export const EVENT_OUTCOME_LABELS: Record<string, string> = { created: "Tạo lead mới", duplicate_event: "Gửi lại cùng sự kiện, không tạo lead mới", queued_needs_info: "Vào hàng chờ bổ sung liên hệ", rejected: "Từ chối" };

export const LEAD_FILTER_DEFAULTS: Record<string, string> = { q: "", status: "", source: "", kind: "", owner: "", team: "", sla: "", score_min: "", view: "all", sort: "-received_at" };
export const LEAD_FILTER_STORAGE = "taki_crm_filters:leads";

// ---------------------------------------------------------------- Tiện ích

/** Đọc ô datetime-local (giờ Việt Nam) thành ISO có offset +07:00 cho API. */
export function localInputToIso(v: string): string | null {
  if (!v) return null;
  return `${v.length === 16 ? `${v}:00` : v}+07:00`;
}

/** ISO → giá trị ô datetime-local theo giờ Việt Nam. */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}`;
}

/** Thông điệp lỗi gọn kèm mã yêu cầu để hỗ trợ tra cứu. */
export function errorText(e: ApiError | null | undefined): string | null {
  if (!e) return null;
  return e.requestId ? `${e.message} (mã yêu cầu ${e.requestId})` : e.message;
}

export function useLeadReference() {
  return useApi<RefData>("/reference");
}

/** Bộ lọc lần gần nhất (giữ khi quay lại từ thanh điều hướng mà URL không còn tham số). */
export function readStoredFilters(): Record<string, string> | null {
  try {
    const raw = window.localStorage.getItem(LEAD_FILTER_STORAGE);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Record<string, string>) : null;
  } catch {
    return null;
  }
}

export function storeFilters(f: Record<string, string>) {
  try {
    window.localStorage.setItem(LEAD_FILTER_STORAGE, JSON.stringify(f));
  } catch {
    /* trình duyệt chặn lưu trữ: bỏ qua, URL vẫn giữ bộ lọc */
  }
}

// ---------------------------------------------------------------- Thành phần nhỏ

/** SLA của lead: đang chạy (nhận/liên hệ đầu) có hạn; đã xong hiển thị đúng hạn/quá hạn; không áp dụng khi ở hàng chờ. */
export function LeadSlaCell({ sla, compact }: { sla: SlaInfo; compact?: boolean }) {
  if (sla.kind) return <SlaBadge state={sla.state} due={compact ? null : sla.due_at} prefix={sla.kind === "accept" ? "Nhận" : "Liên hệ đầu"} />;
  if (sla.state === "not_applicable") return <span className="text-xs text-muted">Không áp dụng</span>;
  return <SlaBadge state={sla.state} />;
}

export function ContactCell({ phone, email, masked }: { phone: string | null; email: string | null; masked: boolean }) {
  if (!phone && !email) return <StatusBadge tone="warning">Chưa có liên hệ hợp lệ</StatusBadge>;
  return (
    <span className="block min-w-0 space-y-0.5 text-[13px]">
      {phone ? <span className="flex items-center gap-1 tabular-nums"><Phone className="h-3.5 w-3.5 text-muted" aria-hidden />{phone}</span> : null}
      {email ? <span className="flex min-w-0 items-center gap-1"><Mail className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden /><span className="truncate">{email}</span></span> : null}
      {masked ? <span className="flex items-center gap-1 text-[11px] text-muted"><EyeOff className="h-3 w-3" aria-hidden />Đã che theo quyền</span> : null}
    </span>
  );
}

export function WhenText({ iso, empty = "Chưa có" }: { iso: string | null | undefined; empty?: string }) {
  if (!iso) return <span className="text-muted">{empty}</span>;
  return <time dateTime={iso}>{dateTime(iso)}</time>;
}

/** Danh sách ứng viên trùng (chỉ bản ghi đọc được) + số bản ghi ngoài phạm vi (không lộ tên, mã). */
export function DuplicateList({ candidates, hidden }: { candidates: DupCandidate[]; hidden: number }) {
  return (
    <div className="space-y-2">
      {candidates.length ? (
        <ul className="space-y-1.5">
          {candidates.map((c) => (
            <li key={`${c.type}-${c.id}`} className="rounded-md border border-border bg-surface px-3 py-2 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-navy">{c.name}</span>
                {c.code ? <span className="font-mono text-xs text-muted">{c.code}</span> : null}
                <StatusBadge tone="neutral">{c.type === "lead" ? "Lead" : "Người liên hệ của khách"}</StatusBadge>
                {c.status ? <StatusBadge tone="info">{LEAD_STATUS_LABELS[c.status] ?? c.status}</StatusBadge> : null}
                {c.shared_contact ? <StatusBadge tone="warning">Có thể dùng chung số</StatusBadge> : null}
              </span>
              <span className="mt-0.5 block text-xs text-muted">
                Trùng {c.match_on.map((m) => (m === "phone" ? "điện thoại" : "email")).join(" và ")}
                {c.owner ? ` · phụ trách ${c.owner.display_name}` : ""}
                {c.type === "lead" ? " · " : ""}
                {c.type === "lead" ? <a className="text-primary hover:underline" href={`/leads/${c.id}`}>Mở lead</a> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? <p className="text-xs text-muted">Có {hidden} bản ghi khác trong doanh nghiệp dùng liên hệ này nhưng nằm ngoài phạm vi của bạn (không hiển thị chi tiết).</p> : null}
    </div>
  );
}
